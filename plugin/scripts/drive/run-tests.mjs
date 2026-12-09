#!/usr/bin/env node
/** run-tests.mjs - runner for the drive tests. Run: node plugin/scripts/drive/run-tests.mjs (pnpm test:plugin-drive) */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runSuite } from "../gate/run-suite.mjs";

process.exit(runSuite({ dir: dirname(fileURLToPath(import.meta.url)), label: "drive" }));
