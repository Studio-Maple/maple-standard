#!/usr/bin/env node
// Red/green proof for gate rule __NAME__: the bad example is flagged, the good one is not, an exemption needs a reason.
import assert from "node:assert/strict";
import { scanText } from "./__NAME__.mjs";

const BAD = __BAD__;
const GOOD = __GOOD__;

assert.ok(scanText(BAD).length > 0, "bad example must be flagged");
assert.equal(scanText(GOOD).length, 0, "good example must pass");
assert.equal(scanText("// maple-allow(__NAME__): reviewed\n" + BAD).length, 0, "an exemption with a reason is honoured");
assert.ok(scanText("// maple-allow(__NAME__):\n" + BAD).length > 0, "an exemption without a reason is not");
console.log("ok - __NAME__ red/green");
