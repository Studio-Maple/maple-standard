# shellcheck shell=bash
# plugin/scripts/agent-wt/maple-queue.sh - the D066 landing QUEUE, sourced by maple-land.sh (after maple-lib.sh).
#
# Why: landings used to be one-at-a-time under a global lock, each paying a full gate, and the lock was STOLEN
# from a live holder once older than a TTL while gates took 11-95 minutes. Now every `maple-land` enqueues its
# branch and whoever finds the owner lock free becomes the QUEUE OWNER and lands everyone queued as ONE batch:
#
#   1. rebase each queued branch, FIFO, onto the target in a throwaway integration worktree
#      (<worktrees.root>/_land); a branch that conflicts is returned to its owner, the rest continue;
#   2. run ONE gate on the combined tip;
#   3. fast-forward push it, mark every branch landed;
#   4. on a red gate, BISECT (gate the first half, ...) to find the breaking branch, return it, rebuild the
#      batch without it and land the rest.
#
# State, all under <git-common-dir>/maple/land-queue/<remote>--<target>/ :
#   entries/<epoch-us>-<pid>-<slug>   one per waiting lander (key=value: slug, branch, wt, pid, mode, at)
#   results/<entry name>              the owner's verdict for it (status=landed|conflict|gate-failed|error)
# The owner lock is MAPLE_LOCK_DIR (<git-common-dir>/maple-land.lock, the same global lock /dev-burner takes).
# A lock is stale ONLY when its holder pid is dead - never because it is old (maple-lib.sh).

MAPLE_Q_DIR=""
MAPLE_Q_ENTRY=""
MAPLE_Q_POLL="${MAPLE_LAND_POLL:-3}"
MAPLE_Q_TIER="${MAPLE_Q_TIER:-gate}"        # set by maple-land.sh
MAPLE_Q_GATE_CMD="${MAPLE_Q_GATE_CMD:-}"    # set by maple-land.sh (ci.tiers.<tier>)

maple_q_init() {
  local key="${MAPLE_REMOTE}--${MAPLE_TARGET}"
  key="${key//[^A-Za-z0-9._-]/_}"
  MAPLE_Q_DIR="$MAPLE_COMMON_DIR/maple/land-queue/$key"
  mkdir -p "$MAPLE_Q_DIR/entries" "$MAPLE_Q_DIR/results"
}

# maple_q_get <file> <key> -> stdout (first match)
maple_q_get() {
  local k v
  while IFS='=' read -r k v; do
    if [ "$k" = "$2" ]; then printf '%s' "$v"; return 0; fi
  done <"$1" 2>/dev/null
  return 0
}

# maple_q_enqueue <slug> <branch> <wt> -> MAPLE_Q_ENTRY (the entry's name)
maple_q_enqueue() {
  local ts name tmp
  ts="${EPOCHREALTIME:-$(date +%s)}"; ts="${ts/[.,]/}"
  name="${ts}-$$-$1"
  tmp="$MAPLE_Q_DIR/.tmp-$name"
  printf 'slug=%s\nbranch=%s\nwt=%s\npid=%s\nat=%s\n' "$1" "$2" "$3" "$$" "$(date +%s)" >"$tmp"
  mv -f "$tmp" "$MAPLE_Q_DIR/entries/$name"
  export MAPLE_Q_ENTRY="$name"
}

maple_q_dequeue() { # <entry name>: drop the entry, its verdict and its failure log
  rm -f "$MAPLE_Q_DIR/entries/$1" "$MAPLE_Q_DIR/results/$1" "$MAPLE_Q_DIR/results/$1.log" 2>/dev/null || true
}

# maple_q_live -> array MAPLE_Q_LIVE of entry names (FIFO). Entries whose lander is dead are dropped.
maple_q_live() {
  local f name pid
  MAPLE_Q_LIVE=()
  for f in "$MAPLE_Q_DIR"/entries/*; do
    [ -f "$f" ] || continue
    name="${f##*/}"
    pid="$(maple_q_get "$f" pid)"
    if [ -n "$pid" ] && ! _maple_pid_alive "$pid"; then
      maple_warn "dropping queue entry '$name' - its lander (pid $pid) is gone"
      maple_q_dequeue "$name"
      continue
    fi
    MAPLE_Q_LIVE+=("$name")
  done
}

# maple_q_position <entry> -> 1-based place in the live queue (0 when absent)
maple_q_position() {
  local i=0 n
  maple_q_live
  for n in "${MAPLE_Q_LIVE[@]}"; do
    i=$((i + 1))
    if [ "$n" = "$1" ]; then printf '%s' "$i"; return 0; fi
  done
  printf '0'
}

maple_q_result() { # <entry> <status> <message> [sha]
  printf 'status=%s\nsha=%s\nmessage=%s\n' "$2" "${4:-}" "$3" >"$MAPLE_Q_DIR/results/$1.tmp"
  mv -f "$MAPLE_Q_DIR/results/$1.tmp" "$MAPLE_Q_DIR/results/$1"
}

# ── failure logs (v0.31.1) ───────────────────────────────────────────────────
# A red gate used to print only in the OWNER's terminal. Now the owner captures the gate output and writes
# results/<entry>.log (before the verdict, atomically) for the branch it returns; that lander prints it.
MAPLE_Q_LOG_TAIL="${MAPLE_LAND_LOG_TAIL:-80}"
MAPLE_Q_GATE_OUT=""     # capture of the gate run in progress
MAPLE_Q_GATE_FAIL=""    # copy of the LAST red gate run's output
MAPLE_Q_GATE_RC=0       # exit code of that red run
MAPLE_Q_GATE_SHA=""     # tip it ran on

# maple_q_scrub: stdin -> stdout. Strips colour codes and CRs, and replaces the owner's local paths (repo root,
# git dir, home) with <repo> / <git-dir> / <home> so the log carries nothing beyond the repo.
maple_q_scrub() {
  local text p
  text="$(cat)"
  text="$(printf '%s' "$text" | sed -e $'s/\x1b\[[0-9;]*[A-Za-z]//g' -e $'s/\r//g' -e 's/\(Bearer\) [A-Za-z0-9._-]\{10,\}/\1 [redacted-token]/g' -e 's/\b\(sk\|pk\|rk\|ghp\|gho\|ghu\|ghs\|ghr\)-[A-Za-z0-9_-]\{10,\}/[redacted-token]/g')"
  for p in "$MAPLE_COMMON_DIR" "$MAPLE_MAIN_ROOT" "${HOME:-}"; do
    [ -n "$p" ] || continue
    local label="<repo>"
    [ "$p" = "$MAPLE_COMMON_DIR" ] && label="<git-dir>"
    [ "$p" = "${HOME:-}" ] && [ "$p" != "$MAPLE_MAIN_ROOT" ] && label="<home>"
    text="${text//"$p"/$label}"
    if command -v cygpath >/dev/null 2>&1; then
      text="${text//"$(cygpath -m "$p" 2>/dev/null || printf '%s' "$p")"/$label}"
      text="${text//"$(cygpath -w "$p" 2>/dev/null || printf '%s' "$p")"/$label}"
    fi
  done
  printf '%s\n' "$text"
}

# maple_q_write_log <entry> <culprit slug or ""> <members, space separated> <decision text>
maple_q_write_log() {
  local entry="$1" culprit="$2" members="$3" decision="$4" total tmp="$MAPLE_Q_DIR/results/$1.log.tmp" slug
  slug="$(maple_q_get "$MAPLE_Q_DIR/entries/$entry" slug)"
  total="$(wc -l <"$MAPLE_Q_GATE_FAIL" 2>/dev/null | tr -d ' ')"; total="${total:-0}"
  {
    printf 'land gate FAILED (tier %s) for %s -> %s/%s\n' "$MAPLE_Q_TIER" "$slug" "$MAPLE_REMOTE" "$MAPLE_TARGET"
    printf 'failing command: %s\n' "$MAPLE_Q_GATE_CMD"
    printf 'exit code: %s\n' "$MAPLE_Q_GATE_RC"
    printf 'tip gated: %s\n' "${MAPLE_Q_GATE_SHA:0:10}"
    printf 'batch members: %s\n' "$members"
    printf 'culprit: %s\n' "${culprit:-unknown}"
    printf 'decision: %s\n' "$decision"
    if [ "$total" -gt "$MAPLE_Q_LOG_TAIL" ]; then
      printf -- '--- last %s of %s gate output lines ---\n' "$MAPLE_Q_LOG_TAIL" "$total"
    else
      printf -- '--- gate output (%s lines) ---\n' "$total"
    fi
    tail -n "$MAPLE_Q_LOG_TAIL" "$MAPLE_Q_GATE_FAIL" 2>/dev/null | maple_q_scrub
    printf -- '--- end of gate output ---\n'
  } | maple_q_scrub >"$tmp"
  mv -f "$tmp" "$MAPLE_Q_DIR/results/$entry.log"
}

# ── push classification ──────────────────────────────────────────────────────
# The push runs with --porcelain, whose ref status lines are STRUCTURAL and never localised: "<flag>\t<from>:<to>\t
# <summary> (<reason>)" with flag "!" for a refused ref and summary "[rejected]" (the remote tip is not our ancestor:
# reason "fetch first" / "non-fast-forward") or "[remote rejected]" (the remote's receive side said no: protected
# branch, pre-receive hook). A local pre-push hook that exits non-zero aborts BEFORE the remote is contacted, so git
# prints no status line at all, only "error: failed to push some refs" and exit 1; network/auth/URL failures die with
# "fatal:" (exit 128). So: no status line + exit 1 + no "fatal:" = hook declined.

# maple_q_push_class <rc> <output file> -> nonff | remote | hook | other  (call only for a failed push)
maple_q_push_class() {
  local rc="$1" f="$2" bang
  bang="$(tr -d '\r' <"$f" | grep "^!$(printf '\t')" || true)"
  if [ -n "$bang" ]; then
    if printf '%s\n' "$bang" | grep -q '\[remote rejected\]'; then printf 'remote'; return 0; fi
    if printf '%s\n' "$bang" | grep -Eq '\[rejected\] \((fetch first|non-fast-forward)\)'; then printf 'nonff'; return 0; fi
    printf 'other'; return 0
  fi
  if [ "$rc" -eq 1 ] && ! tr -d '\r' <"$f" | grep -q '^fatal:'; then printf 'hook'; return 0; fi
  printf 'other'
}

# maple_q_push_reason <output file> -> one scrubbed line: the "remote:" lines, else the refusal status, else the last error line
maple_q_push_reason() {
  local f="$1" r
  r="$(tr -d '\r' <"$f" | sed -n 's/^remote: *//p' | sed 's/ *$//' | grep -v '^$' | head -3 | tr '\n' ';' | sed 's/;$//; s/;/; /g')"
  [ -n "$r" ] || r="$(tr -d '\r' <"$f" | grep "^!$(printf '\t')" | head -1 | cut -f3)"
  [ -n "$r" ] || r="$(tr -d '\r' <"$f" | grep -E '^(fatal|error):' | tail -1)"
  printf '%s' "${r:-no reason printed}" | maple_q_scrub | tr '\n' ' ' | sed 's/ *$//'
}

# maple_q_write_push_log <entry> <class> <rc> <output file>: results/<entry>.log for the lander to print
maple_q_write_push_log() {
  local entry="$1" class="$2" rc="$3" f="$4" tmp="$MAPLE_Q_DIR/results/$1.log.tmp" slug total
  slug="$(maple_q_get "$MAPLE_Q_DIR/entries/$entry" slug)"
  total="$(wc -l <"$f" 2>/dev/null | tr -d ' ')"; total="${total:-0}"
  {
    printf 'land push FAILED (%s) for %s -> %s/%s\n' "$class" "$slug" "$MAPLE_REMOTE" "$MAPLE_TARGET"
    printf 'git push exit code: %s\n' "$rc"
    if [ "$total" -gt "$MAPLE_Q_LOG_TAIL" ]; then
      printf -- '--- last %s of %s push output lines ---\n' "$MAPLE_Q_LOG_TAIL" "$total"
    else
      printf -- '--- push output (%s lines) ---\n' "$total"
    fi
    tail -n "$MAPLE_Q_LOG_TAIL" "$f" 2>/dev/null
    printf -- '--- end of push output ---\n'
  } | maple_q_scrub >"$tmp"
  mv -f "$tmp" "$MAPLE_Q_DIR/results/$entry.log"
}

# ── the owner lock ───────────────────────────────────────────────────────────
MAPLE_Q_OWNER=false

# maple_q_try_owner -> 0 when this process now holds the owner lock. Never takes it from a live holder.
maple_q_try_owner() {
  local stale_pid mutex="$MAPLE_LOCK_DIR.reclaim" got=1 mt now
  if mkdir "$MAPLE_LOCK_DIR" 2>/dev/null; then _maple_lock_meta "land-queue"; MAPLE_Q_OWNER=true; return 0; fi
  _maple_lock_is_stale || return 1
  # Reclaiming a dead owner's lock is a check-then-act sequence (judge stale, remove, mkdir). Two contenders doing
  # it at once could each remove the OTHER's fresh lock and both believe they own the queue (two integration
  # worktrees on one path), so the reclaim itself is serialised by a second mkdir mutex and the staleness
  # judgement is repeated inside it.
  if mkdir "$mutex" 2>/dev/null; then
    if _maple_lock_is_stale; then
      stale_pid="$(_maple_lock_pid)"
      maple_warn "reclaiming the land lock (holder pid ${stale_pid:-?} is gone)"
      rm -rf "$MAPLE_LOCK_DIR"
    fi
    if mkdir "$MAPLE_LOCK_DIR" 2>/dev/null; then _maple_lock_meta "land-queue"; MAPLE_Q_OWNER=true; got=0; fi
    rmdir "$mutex" 2>/dev/null || true
    return "$got"
  fi
  # someone else is reclaiming right now; a mutex left behind by a reclaimer that died is cleared after 60 s
  mt="$(_maple_dir_mtime "$mutex")"; now="$(_maple_now)"
  if [ $((now - mt)) -gt 60 ]; then rmdir "$mutex" 2>/dev/null || true; fi
  return 1
}

maple_q_release_owner() {
  if $MAPLE_Q_OWNER; then maple_lock_release; MAPLE_Q_OWNER=false; fi
}

# ── the integration worktree + batch ────────────────────────────────────────
MAPLE_Q_INTEG=""

maple_q_integ_new() { # <base sha>
  MAPLE_Q_INTEG="$MAPLE_WT_ROOT/_land"
  maple_ensure_gitignored '.worktrees/' >/dev/null 2>&1 || true
  if [ -e "$MAPLE_Q_INTEG" ] || git worktree list --porcelain | grep -q "^worktree .*/_land\$"; then
    maple_remove_worktree "$MAPLE_Q_INTEG"       || maple_die "could not safely remove the stale integration worktree $MAPLE_Q_INTEG (links not proven stripped, D069). Nothing was deleted; clear it by hand."
  fi
  mkdir -p "$MAPLE_WT_ROOT"
  git worktree add --detach "$MAPLE_Q_INTEG" "$1" >&2
  maple_prepare_land_deps "$MAPLE_Q_INTEG"
  maple_link_env_files "$MAPLE_Q_INTEG"
  if [ -d "$MAPLE_Q_INTEG/.husky" ]; then
    ( cd "$MAPLE_Q_INTEG" && node "${CLAUDE_PLUGIN_ROOT:-$(dirname "${BASH_SOURCE[0]}")/../..}/scripts/prepush/install-hooks.mjs" --quiet ) \
      || maple_die "git hooks are not fail-closed in this clone, so the push would run no gate. Nothing pushed."
  fi
}

maple_q_integ_drop() {
  if [ -n "$MAPLE_Q_INTEG" ] && [ -e "$MAPLE_Q_INTEG" ]; then
    ( cd "$MAPLE_MAIN_ROOT" && maple_remove_worktree "$MAPLE_Q_INTEG" ) \
      || maple_warn "KEPT integration worktree $MAPLE_Q_INTEG - removal refused (D069); the next land retries it or remove it by hand"
  fi
  MAPLE_Q_INTEG=""
  [ -z "$MAPLE_Q_GATE_OUT" ] || rm -f "$MAPLE_Q_GATE_OUT" "$MAPLE_Q_GATE_OUT.fail" 2>/dev/null || true
}

# maple_q_gate <tip sha> -> exit status of the configured gate command on that tip (run inside the integration worktree)
# The output is teed to MAPLE_Q_GATE_OUT (still shown live); a red run is kept in MAPLE_Q_GATE_FAIL with its exit code.
maple_q_gate() {
  local rc=0
  git -C "$MAPLE_Q_INTEG" checkout -q --detach "$1" || return 99
  [ -n "$MAPLE_Q_GATE_OUT" ] || MAPLE_Q_GATE_OUT="$MAPLE_Q_DIR/.gate-out-$$"
  : >"$MAPLE_Q_GATE_OUT"
  { ( cd "$MAPLE_Q_INTEG" && maple_run_gate "land batch of ${MAPLE_Q_BATCH_N:-1}" "$MAPLE_Q_GATE_CMD" ) 2>&1; } | tee "$MAPLE_Q_GATE_OUT" || rc=$?
  if [ "$rc" -ne 0 ]; then
    MAPLE_Q_GATE_FAIL="$MAPLE_Q_GATE_OUT.fail"; MAPLE_Q_GATE_RC="$rc"; MAPLE_Q_GATE_SHA="$1"
    cp -f "$MAPLE_Q_GATE_OUT" "$MAPLE_Q_GATE_FAIL"
  fi
  return "$rc"
}

# maple_q_batch <entry names...> -> processes one batch. Returns 0 when the batch ended with every entry
# decided (landed or returned), 3 when the push lost a race (caller retries the remaining entries).
maple_q_batch() {
  local -a entries=("$@") acc=() tips=()
  local base tip name branch slug files i n lo hi mid land_env culprit rc rb_ok rb_out trail members probes push_out push_rc pclass pmsg

  maple_log "land queue: ${#entries[@]} branch(es) -> $MAPLE_REMOTE/$MAPLE_TARGET"
  git fetch "$MAPLE_REMOTE" "$MAPLE_TARGET" --quiet || { for name in "${entries[@]}"; do maple_q_result "$name" error "fetch of $MAPLE_REMOTE/$MAPLE_TARGET failed"; done; return 0; }
  base="$(git rev-parse "$MAPLE_REMOTE/$MAPLE_TARGET")"
  maple_q_integ_new "$base"
  tip="$base"

  # 1. rebase FIFO onto the moving combined tip; conflicts go back to their owners
  for name in "${entries[@]}"; do
    branch="$(maple_q_get "$MAPLE_Q_DIR/entries/$name" branch)"
    slug="$(maple_q_get "$MAPLE_Q_DIR/entries/$name" slug)"
    if ! git show-ref --verify --quiet "refs/heads/$branch"; then
      maple_q_result "$name" error "branch '$branch' no longer exists"; continue
    fi
    rb_ok=false; rb_out=""; files=""
    for _ in 1 2; do
      git -C "$MAPLE_Q_INTEG" checkout -q -f -B _land-work "refs/heads/$branch" 2>/dev/null || true
      if rb_out="$(git -C "$MAPLE_Q_INTEG" rebase "$tip" 2>&1)"; then rb_ok=true; break; fi
      files="$(git -C "$MAPLE_Q_INTEG" diff --name-only --diff-filter=U 2>/dev/null | tr '\n' ' ')"
      git -C "$MAPLE_Q_INTEG" rebase --abort >/dev/null 2>&1 || true
      # real conflicts name their files; a failure that names none is a transient git/filesystem hiccup: retry once
      [ -n "$files" ] && break
      maple_warn "  (rebase of $slug failed without conflicts - retrying once: ${rb_out##*$'\n'})"
      maple_sleep 1
    done
    if $rb_ok; then
      tip="$(git -C "$MAPLE_Q_INTEG" rev-parse HEAD)"
      acc+=("$name"); tips+=("$tip")
      maple_log "  + $slug rebased (combined tip ${tip:0:10})"
    else
      maple_q_result "$name" conflict "rebase onto $MAPLE_REMOTE/$MAPLE_TARGET (with the branches queued ahead of it) failed: ${files:+conflicts in: $files}${files:-${rb_out##*$'\n'}}"
      maple_warn "  - $slug returned: rebase failed (${files:-${rb_out##*$'\n'}})"
    fi
    git -C "$MAPLE_Q_INTEG" checkout -q --detach "$tip"
    git -C "$MAPLE_Q_INTEG" branch -D _land-work >/dev/null 2>&1 || true
  done
  n="${#acc[@]}"
  if [ "$n" -eq 0 ]; then maple_q_integ_drop; return 0; fi

  # the per-branch landing lock (the same one the pre-push hook takes) for the whole gate + push
  land_env="$(bash "$MAPLE_LAND_LOCK_SH" acquire --remote "$MAPLE_REMOTE" --ref "refs/heads/$MAPLE_TARGET" --sha "$tip" --pid $$ --no-fresh)" \
    || { for name in "${acc[@]}"; do maple_q_result "$name" error "could not take the landing lock on $MAPLE_TARGET"; done; maple_q_integ_drop; return 0; }
  eval "$land_env"
  _maple_q_unlock() { bash "$MAPLE_LAND_LOCK_SH" release --remote "$MAPLE_REMOTE" --ref "refs/heads/$MAPLE_TARGET" --id "${PP_LAND_HOLDER_ID:-}" 2>/dev/null || true; }

  # 2. ONE gate on the combined tip
  maple_log "running ONE gate ($MAPLE_Q_TIER) on the combined tip of $n branch(es): $MAPLE_Q_GATE_CMD"
  MAPLE_Q_BATCH_N="$n"
  rc=0; maple_q_gate "$tip" || rc=$?
  if [ "$rc" -eq 75 ] && grep -q "NOT running unlocked" "$MAPLE_Q_GATE_OUT" 2>/dev/null; then
    # the machine-wide gate lock gave no slot in time: the gate never ran, so no branch is to blame (no bisect)
    maple_warn "no machine-wide gate slot (MAPLE_GATE_LOCK_WAIT_SECONDS): the gate did not run"
    for name in "${acc[@]}"; do maple_q_result "$name" error "no machine-wide gate slot within MAPLE_GATE_LOCK_WAIT_SECONDS; the gate did NOT run - re-run maple-land"; done
    _maple_q_unlock; maple_q_integ_drop; return 0
  fi
  if [ "$rc" -ne 0 ]; then
    maple_warn "gate FAILED on the combined tip"
    if [ "$n" -eq 1 ]; then
      slug="$(maple_q_get "$MAPLE_Q_DIR/entries/${acc[0]}" slug)"
      maple_q_write_log "${acc[0]}" "$slug" "$slug" "single-member batch: no bisect needed"
      maple_q_result "${acc[0]}" gate-failed "gate ($MAPLE_Q_TIER) failed on this branch rebased onto $MAPLE_REMOTE/$MAPLE_TARGET"
      _maple_q_unlock; maple_q_integ_drop; return 0
    fi
    # 4. bisect: smallest k such that the first k branches are red (0 = the bare target, green by assumption)
    lo=0; hi="$n"; trail="full batch ($n): red"; probes=0
    while [ $((hi - lo)) -gt 1 ]; do
      mid=$(((lo + hi) / 2)); probes=$((probes + 1))
      maple_log "bisect: gating the first $mid of $n branch(es) (tip ${tips[$((mid - 1))]:0:10})"
      MAPLE_Q_BATCH_N="$mid"
      if maple_q_gate "${tips[$((mid - 1))]}"; then lo="$mid"; trail="$trail; first $mid: green"; else hi="$mid"; trail="$trail; first $mid: red"; fi
    done
    culprit="${acc[$((hi - 1))]}"
    slug="$(maple_q_get "$MAPLE_Q_DIR/entries/$culprit" slug)"
    maple_warn "bisect: '$slug' breaks the gate - returned to its owner; re-batching the rest"
    members=""; for name in "${acc[@]}"; do members="$members $(maple_q_get "$MAPLE_Q_DIR/entries/$name" slug)"; done
    maple_q_write_log "$culprit" "$slug" "${members# }" "bisected over $n branches in $probes probe(s) after the red full batch (stops at the first red prefix; at most ceil(log2 n) runs): $trail. The other members pass without it and are re-batched."
    maple_q_result "$culprit" gate-failed "the gate went red when this branch joined the batch (bisected over $n branches); fix it and re-run maple-land"
    _maple_q_unlock; maple_q_integ_drop
    return 4   # re-batch the rest
  fi
  maple_ok "gate passed on the combined tip"

  # 3. fast-forward push from the integration worktree (its pre-push hook finds the tree already gated).
  # The output is captured (still shown live) and CLASSIFIED: only a confirmed non-fast-forward retries the batch.
  push_out="$MAPLE_Q_DIR/.push-out-$$"; : >"$push_out"
  push_rc=0
  { git -C "$MAPLE_Q_INTEG" push --porcelain "$MAPLE_REMOTE" "$tip:refs/heads/$MAPLE_TARGET" 2>&1 | tee "$push_out"; } || push_rc=$?
  if [ "$push_rc" -ne 0 ]; then
    pclass="$(maple_q_push_class "$push_rc" "$push_out")"
    if [ "$pclass" = "nonff" ]; then
      # trust it only if the target really moved since this batch was built
      if git fetch "$MAPLE_REMOTE" "$MAPLE_TARGET" --quiet 2>/dev/null && [ "$(git rev-parse "$MAPLE_REMOTE/$MAPLE_TARGET")" != "$base" ]; then
        maple_warn "push of the combined tip was rejected (non-ff: $MAPLE_TARGET moved) - retrying the batch"
        rm -f "$push_out"; _maple_q_unlock; maple_q_integ_drop
        return 3
      fi
      pclass="other"
    fi
    case "$pclass" in
      hook)   pmsg="push declined by the pre-push hook ($MAPLE_TARGET did not move) - fix the hook failure and re-run maple-land" ;;
      remote) pmsg="the remote refused the push ($(maple_q_push_reason "$push_out")) - $MAPLE_TARGET did not move; fix what the remote objects to and re-run maple-land" ;;
      *)      pmsg="the push failed and $MAPLE_TARGET did not move (not a non-fast-forward): $(maple_q_push_reason "$push_out") - fix it and re-run maple-land" ;;
    esac
    maple_warn "$pmsg"
    for name in "${acc[@]}"; do maple_q_write_push_log "$name" "$pclass" "$push_rc" "$push_out"; maple_q_result "$name" error "$pmsg"; done
    rm -f "$push_out"; _maple_q_unlock; maple_q_integ_drop
    return 0
  fi
  rm -f "$push_out"
  for i in "${!acc[@]}"; do maple_q_result "${acc[$i]}" landed "landed in a batch of $n" "${tips[$i]}"; done
  maple_ok "landed $n branch(es) as one batch -> $MAPLE_REMOTE/$MAPLE_TARGET (${tip:0:10})"
  _maple_q_unlock; maple_q_integ_drop
  return 0
}

# maple_q_drain: as owner, land everything queued (and whatever arrives meanwhile) until the queue is empty.
maple_q_drain() {
  local -a batch=()
  local name tries=0 rc
  while :; do
    maple_q_live
    batch=()
    for name in "${MAPLE_Q_LIVE[@]}"; do
      [ -f "$MAPLE_Q_DIR/results/$name" ] && continue   # already decided, its lander has not picked it up yet
      batch+=("$name")
    done
    [ "${#batch[@]}" -gt 0 ] || return 0
    rc=0; maple_q_batch "${batch[@]}" || rc=$?
    case "$rc" in
      0) tries=0 ;;
      4) : ;;   # bisect returned one branch; the rest go round again
      3) tries=$((tries + 1))
         if [ "$tries" -ge 3 ]; then
           for name in "${batch[@]}"; do
             [ -f "$MAPLE_Q_DIR/results/$name" ] || maple_q_result "$name" error "push rejected 3 times - $MAPLE_TARGET keeps moving; re-run maple-land"
           done
           tries=0
         fi ;;
    esac
  done
}

# maple_q_await <entry> -> prints the verdict file's path when it appears; also tries to become the owner.
# Never returns until a verdict exists or MAPLE_LAND_WAIT passes (then exit 1 via maple_die).
maple_q_await() {
  local entry="$1" waited=0 wait="${MAPLE_LAND_WAIT:-14400}" next_progress=0 pos
  while :; do
    [ -f "$MAPLE_Q_DIR/results/$entry" ] && return 0
    if maple_q_try_owner; then
      maple_q_drain
      maple_q_release_owner
      [ -f "$MAPLE_Q_DIR/results/$entry" ] && return 0
      maple_die "internal: the queue drained without a verdict for '$entry'"
    fi
    if [ "$waited" -ge "$wait" ]; then
      maple_q_dequeue "$entry"
      maple_die "gave up after ${waited}s waiting in the land queue (owner: slug=$(_maple_lock_slug) pid=$(_maple_lock_pid))."
    fi
    if [ "$waited" -ge "$next_progress" ]; then
      pos="$(maple_q_position "$entry")"
      maple_log "queued (#$pos); the queue owner (slug=$(_maple_lock_slug) pid=$(_maple_lock_pid)) lands everyone as one batch - waited ${waited}s"
      next_progress=$((waited + 30))
    fi
    maple_sleep "$MAPLE_Q_POLL"
    waited=$((waited + MAPLE_Q_POLL))
  done
}

# maple_q_wait_owner: block until THIS process holds the owner lock (used by --no-push: serialised, never queued).
maple_q_wait_owner() {
  local waited=0 wait="${MAPLE_LAND_WAIT:-14400}" next_progress=0
  while ! maple_q_try_owner; do
    if [ "$waited" -ge "$wait" ]; then maple_die "gave up after ${waited}s waiting for the land lock (slug=$(_maple_lock_slug) pid=$(_maple_lock_pid))."; fi
    if [ "$waited" -ge "$next_progress" ]; then
      maple_log "land lock held by slug=$(_maple_lock_slug) pid=$(_maple_lock_pid) - waiting (${waited}s)"
      next_progress=$((waited + 30))
    fi
    maple_sleep "$MAPLE_Q_POLL"
    waited=$((waited + MAPLE_Q_POLL))
  done
}
