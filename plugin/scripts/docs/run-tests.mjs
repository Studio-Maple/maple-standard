#!/usr/bin/env node
/**
 * run-tests.mjs - runner for the docs-tooling tests (shared runner: ../gate/run-suite.mjs).
 * Run: node plugin/scripts/docs/run-tests.mjs   (pnpm test:plugin-docs)
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runSuite } from "../gate/run-suite.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
process.exit(runSuite({ dir: HERE, label: "docs", extra: [join(HERE, "lib", "preamble.test.mjs")] }));
