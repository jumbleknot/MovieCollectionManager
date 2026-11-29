// Playwright's built-in `json` reporter. Each test carries every attempt in results[] and a final status:
// expected → pass, unexpected → fail, flaky (failed, then passed on a retry) → pass with flaky: true, skipped → skip.
// One row per test, never one per attempt. The tier is the run's (E2E_TIER picks @gate or @model-decision tests),
// passed in by the caller, so the two runs' numbers never mix.
import { caseRow } from './common.mjs';

export const name = 'playwright-json';

const MAP = { expected: 'pass', unexpected: 'fail', flaky: 'pass', skipped: 'skip' };

export function convert(text, { target, tier = null }) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('the Playwright report is not JSON'); }
  if (!Array.isArray(doc?.suites)) throw new Error('not a Playwright json report: no suites');
  const rows = [];
  const walk = (suite, path) => {
    const here = suite.title && suite.title !== suite.file ? [...path, suite.title] : path;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const outcome = MAP[t.status];
        if (!outcome) throw new Error(`Playwright test status ${JSON.stringify(t.status)} is not one this reader knows`);
        rows.push(caseRow({ target, file: spec.file ?? suite.file ?? '', name: [...here, spec.title].join(' > '), outcome, flaky: t.status === 'flaky', tier }));
      }
    }
    for (const child of suite.suites ?? []) walk(child, here);
  };
  for (const s of doc.suites) walk(s, []);
  if ((doc.errors ?? []).length && rows.length === 0) throw new Error(`the Playwright run reported ${doc.errors.length} error(s) and no tests`);
  return rows;
}
