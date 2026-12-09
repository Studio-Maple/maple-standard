#!/usr/bin/env node
// Red/green proof for gate rule no-service-role-in-src: the bad example is flagged, the good one is not, an exemption needs a reason.
import assert from "node:assert/strict";
import { scanText } from "./no-service-role-in-src.mjs";

const BAD = "const k = process.env.SUPABASE_SERVICE_ROLE_KEY";
const GOOD = "const k = process.env.NEXT_PUBLIC_SUPABASE_URL";

assert.ok(scanText(BAD).length > 0, "bad example must be flagged");
assert.equal(scanText(GOOD).length, 0, "good example must pass");
assert.equal(scanText("// maple-allow(no-service-role-in-src): reviewed\n" + BAD).length, 0, "an exemption with a reason is honoured");
assert.ok(scanText("// maple-allow(no-service-role-in-src):\n" + BAD).length > 0, "an exemption without a reason is not");
console.log("ok - no-service-role-in-src red/green");
