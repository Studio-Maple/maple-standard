# Feature map

One `## <feature>` entry per feature an agent may need to open and check. Grow it as features are
touched, never written up front. `drive <feature>` reads this file (docs/feature-map.md).

Keys (all bullets): `route:` page to open; `auth:` optional Playwright storage-state file of a TEST
account (gitignored); `steps:` nested `goto|click|fill|press|hover|wait: arg` (`fill: selector => value`,
`${ENV_NAME}` expands from the environment, test accounts only); `expect:` nested `visible|text|url: arg`
(these decide pass/fail); `mask:` nested selectors hidden in the screenshot and snapshot (inputs are masked already); `check:` one line saying what this verifies, used as the board summary.

## example-login
- route: /login
- steps:
  - fill: input[name=email] => ${TEST_EMAIL}
  - fill: input[name=password] => ${TEST_PASSWORD}
  - click: button[type=submit]
- expect:
  - url: /dashboard
  - visible: h1
- mask:
  - .account-name
- check: dashboard heading shows the test account's name
