#!/usr/bin/env node
// Feature 114: the `app-ci / coverage` check (specs/114-test-coverage-gates/contracts/coverage-check.md).
//
//   node scripts/coverage-gate.mjs --results <dir> --base <ref> [--head <ref>] [--policy <file>]
//        [--out <dir>] [--report-only] [--floors=enforce|report]
//
// Reads every tier result (`<…>/<project>/<tier>/{manifest.json,lcov.info}`, written by
// scripts/coverage-run.mjs and downloaded from each job's coverage artifact), unions each project's
// gated tiers and prints the figures. Exit 0 = pass, 1 = a gate or integrity failure, 2 = usage.
// An unrecognised argument is a usage error, never ignored (AGENTS.md instrument rule).
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { PolicyError, loadPolicy } from './lib/coverage/policy.mjs';
import { reportOnly } from './lib/coverage/report.mjs';
import { allFigures, loadResults } from './lib/coverage/results.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE =
  'usage: node scripts/coverage-gate.mjs --results <dir> --base <ref> [--head <ref>] [--policy <file>] ' +
  '[--out <dir>] [--report-only] [--floors=enforce|report]';

function usage(message) {
  console.error(`coverage-gate: ${message}\n${USAGE}`);
  process.exit(2);
}

function parse(argv) {
  try {
    return parseArgs({
      args: argv,
      options: {
        results: { type: 'string' },
        base: { type: 'string' },
        head: { type: 'string', default: 'HEAD' },
        policy: { type: 'string', default: join(REPO_ROOT, 'scripts', 'coverage-policy.json') },
        out: { type: 'string' },
        'report-only': { type: 'boolean', default: false },
        floors: { type: 'string', default: 'enforce' },
      },
      strict: true,
      allowPositionals: false,
    }).values;
  } catch (e) {
    return usage(e.message);
  }
}

function main() {
  const values = parse(process.argv.slice(2));
  if (!values.results) usage('--results is required');
  if (!values.base) usage('--base is required');
  if (!['enforce', 'report'].includes(values.floors)) usage('--floors must be enforce or report');
  if (!existsSync(values.results)) usage(`--results ${values.results} does not exist`);

  let pol;
  try {
    pol = loadPolicy(values.policy);
  } catch (e) {
    if (e instanceof PolicyError) {
      console.error(`FAIL policy: ${e.message}`);
      process.exit(1);
    }
    throw e;
  }

  const results = loadResults(values.results);
  for (const r of results.filter((x) => x.problem)) console.log(`NOTE ${r.problem}`);
  const figures = allFigures(
    pol,
    results.filter((x) => !x.problem),
  );

  if (values['report-only']) {
    console.log(reportOnly(figures));
    process.exit(0);
  }
  // The changed-lines gate (US1), floors (US2) and integrity (US3) build on these figures.
  usage('only --report-only is implemented in this phase');
}

main();
