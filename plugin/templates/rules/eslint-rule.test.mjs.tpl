#!/usr/bin/env node
// Red/green proof for ESLint rule __NAME__: the bad example reports the fix, the good one is clean.
import { RuleTester } from "eslint";
import rule from "./__NAME__.mjs";

new RuleTester({ languageOptions: { ecmaVersion: "latest", sourceType: "module" } }).run("__NAME__", rule, {
  valid: [__GOOD__],
  invalid: [{ code: __BAD__, errors: [{ messageId: "violation" }] }],
});
console.log("ok - __NAME__ red/green");
