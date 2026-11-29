// cargo test's libtest summary lines, from the step log ci-log-step.sh already writes: one
// `test result: ok|FAILED. N passed; M failed; K ignored; …` per test binary (unit, each integration file, doc-tests).
// They are summed; ignored counts as skipped. A cache replay (nx) prints the same lines.
import { stripAnsi, totalsRow } from './common.mjs';

export const name = 'libtest-log';

export function convert(text, { target, tier = null }) {
  const t = { passed: 0, failed: 0, skipped: 0, todo: 0 };
  let seen = 0;
  for (const line of stripAnsi(text).split('\n')) {
    const m = /test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;/.exec(line);
    if (!m) continue;
    seen += 1;
    t.passed += Number(m[1]);
    t.failed += Number(m[2]);
    t.skipped += Number(m[3]);
  }
  if (!seen) throw new Error('no `test result:` line in the log (the step did not reach the tests)');
  return [totalsRow({ target, tier, ...t })];
}
