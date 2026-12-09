#!/usr/bin/env node
// Red/green proof for gate rule no-blanket-eslint-disable: the bad example is flagged, the good one is not, an exemption needs a reason.
import assert from "node:assert/strict";
import { scanText } from "./no-blanket-eslint-disable.mjs";

const BAD = "/* eslint-disable */";
const GOOD = "/ eslint-disable-next-line no-console -- boot banner";

assert.ok(scanText(BAD).length > 0, "bad example must be flagged");
assert.equal(scanText(GOOD).length, 0, "good example must pass");
assert.equal(scanText("// maple-allow(no-blanket-eslint-disable): reviewed\n" + BAD).length, 0, "an exemption with a reason is honoured");
assert.ok(scanText("// maple-allow(no-blanket-eslint-disable):\n" + BAD).length > 0, "an exemption without a reason is not");
console.log("ok - no-blanket-eslint-disable red/green");
