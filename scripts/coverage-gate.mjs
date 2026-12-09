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
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { judgeChangedLines } from './lib/coverage/classify.mjs';
import { changedLines, parseDiff } from './lib/coverage/diff.mjs';
import {
  PolicyError,
  compareWithBase,
  floorsOf,
  hasShellFloor,
  loadPolicy,
  parsePolicy,
  policyAtMergeBase,
  projectFor,
} from './lib/coverage/policy.mjs';
import { changedLinesLines, floorLines, projectLine, reportOnly } from './lib/coverage/report.mjs';
import { allFigures, loadResults } from './lib/coverage/results.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE =
  'usage: node scripts/coverage-gate.mjs --results <dir> --base <ref> [--head <ref>] [--policy <file>] ' +
  '[--out <dir>] [--report-only] [--floors=enforce|report] [--diff-file <file>] [--base-policy-file <file>]';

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
        // Test seam only: a saved `git diff --unified=0` instead of diffing --base…--head.
        'diff-file': { type: 'string' },
        // Test seam only: the base policy from a file (absent file = bootstrap) instead of git show.
        'base-policy-file': { type: 'string' },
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
  // ── Enforcement: the projects this PR touches (files under their root, or touchedBy) ──────────
  const changes = values['diff-file']
    ? parseDiff(readFileSync(values['diff-file'], 'utf8'))
    : changedLines({ base: values.base, head: values.head, cwd: REPO_ROOT });
  const touched = new Set();
  for (const file of changes.keys()) {
    const name = projectFor(pol, file);
    if (name) touched.add(name);
  }

  let failed = false;
  const out = [];

  // Policy changes against the merge-base (FR-004, FR-014, FR-018) and decisions[] append-only.
  let basePolicy;
  try {
    if (values['base-policy-file']) {
      const f = values['base-policy-file'];
      basePolicy = existsSync(f) ? parsePolicy(readFileSync(f, 'utf8'), f) : null;
    } else {
      basePolicy = policyAtMergeBase({ base: values.base, head: values.head, cwd: REPO_ROOT });
    }
  } catch (e) {
    out.push(`FAIL policy: the policy at the merge-base does not load: ${e.message}`);
    failed = true;
  }
  if (basePolicy !== undefined) {
    for (const p of compareWithBase(basePolicy, pol)) {
      out.push(`FAIL policy: ${p}`);
      failed = true;
    }
  }

  for (const fig of figures) {
    out.push(projectLine(fig));
    // Floors (US2): every project whose gated tiers ALL reported is judged, touched or not. An
    // untouched project with a partial result (mc-service-checks runs its unit tier on every PR, the
    // integration tier only on Rust changes) is not: its partial figure is not its gated figure.
    const complete = fig.gated.lines > 0 && fig.problems.length === 0;
    if (complete) {
      const floors = floorLines(fig, floorsOf(pol, fig.name), {
        shellSplit: hasShellFloor(pol, fig.name),
        margin: pol.raiseDueMargin,
        aspiration: pol.aspiration,
        enforce: values.floors === 'enforce',
      });
      out.push(...floors.lines);
      if (floors.failed) failed = true;
    } else if (fig.gated.lines > 0 && !touched.has(fig.name)) {
      out.push(`NOTE ${fig.name}: floor not judged — untouched, and its results are incomplete (${fig.problems.map((p) => p.text).join('; ')}).`);
    }
    if (!touched.has(fig.name)) continue;
    // A touched project is judged only on complete, passing results (integrity; US3 extends this).
    for (const p of fig.problems) {
      out.push(`FAIL ${fig.name}: ${p.text}. The check never passes on a missing or failed result.`);
      failed = true;
    }
    const verdict = judgeChangedLines(pol, fig.name, fig.report, changes);
    for (const p of verdict.problems) {
      out.push(`FAIL ${fig.name}: ${p}`);
      failed = true;
    }
    for (const line of changedLinesLines(fig.name, verdict)) out.push(line);
    if (verdict.verdicts.some((v) => !v.pass)) failed = true;
  }
  if (touched.size === 0) out.push('No measured project is touched by this change: nothing to judge.');
  console.log(out.join('\n'));
  process.exit(failed ? 1 : 0);
}

main();
