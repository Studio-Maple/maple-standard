#!/usr/bin/env node
/**
 * run-tests.mjs - runner for the correction-to-lint rule tooling tests (shared runner: ../gate/run-suite.mjs).
 * Run: node plugin/scripts/rules/run-tests.mjs   (pnpm test:plugin-rules)
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runSuite } from "../gate/run-suite.mjs";

process.exit(runSuite({ dir: dirname(fileURLToPath(import.meta.url)), label: "rules" }));
