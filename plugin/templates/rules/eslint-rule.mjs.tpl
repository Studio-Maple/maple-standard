/**
 * ESLint rule __NAME__ (maple-standard correction-to-lint loop, D099).
 * Wire it: import it in eslint.config.mjs, add { plugins: { local: { rules: { "__NAME__": rule } } },
 * rules: { "local/__NAME__": "error" } }, then run the sweep to list old violations.
 */

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: { description: __DESCRIPTION__ },
    schema: [],
    messages: {
      // Rule id first (so the agent can find docs/correction-to-lint.md and the rule file), then the fix in one line.
      violation: __MESSAGE__,
    },
  },
  create(context) {
    return {
      // esquery selector for the bad shape; narrow it in the handler if the selector alone is too broad.
      [__SELECTOR__](node) {
        context.report({ node, messageId: "violation" });
      },
    };
  },
};

export default rule;
