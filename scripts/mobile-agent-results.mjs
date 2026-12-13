#!/usr/bin/env node
// The mobile agent flows' counts, per tier — printed by app-ci's `maestro-agent-results` step (feature 117 US4).
//
// scripts/ci-mobile-agent-flows.sh writes one `flow<TAB>result<TAB>attempts<TAB>tier=<tier>` row per flow. A
// model-decision failure never fails that step, so without this report it would leave a green job and no trace: the
// forge exposes no job log, and the failure digest publishes only red runs' device captures. This step's output is a
// counts source (ci-failure-digest.mjs COUNTS_SOURCES), so a green run publishes it too (US4-AC3).
//
// The counts are READ, not merely printed, the way the web model tier's are: a missing or empty results file, or a
// row the parser rejects, exits 1, because "no counts" must never read as good counts. The workflow step is
// `continue-on-error`, so this reports on the tiers and never gates on them.
//
//   node scripts/mobile-agent-results.mjs <results.tsv>

import { existsSync, readFileSync } from 'node:fs';
import { ArgvError, partitionArgs, wantsHelp } from './lib/argv-contract.mjs';
import { isMain } from './lib/is-main.mjs';
import { convert } from './lib/test-results/maestro-tsv.mjs';

const USAGE = 'usage: node scripts/mobile-agent-results.mjs <results.tsv>';

/** The report text and its exit code, for the results file's text (null when the file is absent). */
export function report(text, { event = '' } = {}) {
  if (text === null) return { code: 1, text: 'no mobile agent results: scripts/ci-mobile-agent-flows.sh wrote none (it did not run, or stopped before its first flow)' };
  let rows;
  try {
    rows = convert(text, { target: 'maestro-agent-flows' });
  } catch (e) {
    return { code: 1, text: `mobile agent results cannot be read: ${e.message}` };
  }
  if (rows.length === 0) return { code: 1, text: 'no mobile agent results: the results file holds no rows' };
  const lines = [];
  for (const tier of ['gate', 'model-decision']) {
    const mine = rows.filter((r) => (r.tier ?? 'gate') === tier);
    const label = tier === 'model-decision' ? 'model-decision (non-blocking)' : 'gate';
    if (mine.length === 0) {
      const why = tier === 'model-decision' && event === 'pull_request' ? 'not run on a pull_request' : 'no rows';
      lines.push(`${label}: ${why}`);
      continue;
    }
    const failed = mine.filter((r) => r.outcome === 'fail').map((r) => r.name);
    const flaky = mine.filter((r) => r.flaky).map((r) => r.name);
    lines.push(`${label}: passed=${mine.length - failed.length} failed=${failed.length} flaky=${flaky.length}` +
      (failed.length ? ` — failed: ${failed.join(', ')}` : ''));
  }
  const table = String(text).trim().split('\n').filter((l) => l.trim() && !/^flow\t/.test(l));
  return { code: 0, text: [...lines, '', 'flow\tresult\tattempts\ttier', ...table].join('\n') };
}

function main(argv) {
  if (wantsHelp(argv)) {
    console.log(USAGE);
    return 0;
  }
  const { positionals } = partitionArgs(argv, { accepted: [], maxPositionals: 1, usage: USAGE });
  if (positionals.length !== 1) throw new ArgvError(USAGE);
  const path = positionals[0];
  const r = report(existsSync(path) ? readFileSync(path, 'utf8') : null, { event: process.env.GITHUB_EVENT_NAME ?? '' });
  console.log(r.text);
  return r.code;
}

if (isMain(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    if (err instanceof ArgvError) {
      console.error(err.message);
      process.exit(2);
    }
    throw err;
  }
}
