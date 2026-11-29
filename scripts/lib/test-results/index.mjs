// The outcome converters, by runner and report kind (feature 108; contracts/outcomes.md). Each reads a report a CI
// runner already writes and returns normalised rows; `tally` turns rows into one line per target (and tier). No
// dependency: JSON.parse, a small JUnit reader, and line patterns. A report that exists but cannot be read throws.
import * as jestJson from './jest-json.mjs';
import * as junit from './junit.mjs';
import * as libtestLog from './libtest-log.mjs';
import * as maestroTsv from './maestro-tsv.mjs';
import * as nodeSummaryLog from './node-summary-log.mjs';
import * as nodeTestJsonl from './node-test-jsonl.mjs';
import * as playwrightJson from './playwright-json.mjs';
import * as shellSummaryLog from './shell-summary-log.mjs';

const BY = {
  'node-test': { '.jsonl': nodeTestJsonl, '.log': nodeSummaryLog },
  pytest: { '.xml': junit },
  jest: { '.json': jestJson },
  playwright: { '.json': playwrightJson },
  cargo: { '.log': libtestLog },
  shell: { '.log': shellSummaryLog },
  maestro: { '.tsv': maestroTsv },
};

/** The converter module for a config target's `runner` and `report` file name. */
export function converterFor({ runner, report }) {
  const ext = (/\.[a-z]+$/i.exec(String(report)) ?? [''])[0].toLowerCase();
  const mod = BY[runner]?.[ext];
  if (!mod) throw new Error(`no converter for runner ${JSON.stringify(runner)} with a ${ext || 'no-extension'} report`);
  return mod;
}

/** Rows from one report's text. */
export function convertReport({ runner, report, text, target, tier = null, root }) {
  return converterFor({ runner, report }).convert(text, { target, tier, root });
}

/** One line per target and tier, in first-seen order: { target, tier, passed, failed, skipped, todo, flaky }. */
export function tally(rows) {
  const out = new Map();
  const KEY = { pass: 'passed', fail: 'failed', skip: 'skipped', todo: 'todo' };
  for (const r of rows) {
    const k = `${r.target}|${r.tier ?? ''}`;
    if (!out.has(k)) out.set(k, { target: r.target, tier: r.tier ?? null, passed: 0, failed: 0, skipped: 0, todo: 0, flaky: 0 });
    const t = out.get(k);
    if (r.totals) {
      for (const f of ['passed', 'failed', 'skipped', 'todo']) t[f] += r.totals[f] ?? 0;
    } else {
      t[KEY[r.outcome]] += 1;
      if (r.flaky) t.flaky += 1;
    }
  }
  return [...out.values()];
}
