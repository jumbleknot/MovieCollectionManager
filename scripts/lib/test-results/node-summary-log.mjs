// node --test's closing `ℹ tests / pass / fail / cancelled / skipped / todo` block, from a step log. A job that retries
// appends each attempt to the same log (ci-log-step.sh tees with -a), so only the LAST block counts: the attempt whose
// result the job reported. A cancelled test counts as failed.
import { stripAnsi, totalsRow } from './common.mjs';

export const name = 'node-summary-log';

export function convert(text, { target, tier = null }) {
  const lines = stripAnsi(text).split('\n');
  let start = -1;
  lines.forEach((l, i) => { if (/(^|\s)ℹ tests \d+\s*$/.test(l)) start = i; });
  if (start === -1) throw new Error('no `ℹ tests` summary in the log (the run did not finish)');
  const field = {};
  for (const l of lines.slice(start, start + 12)) {
    const m = /(?:^|\s)ℹ (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)\s*$/.exec(l);
    if (m) field[m[1]] = Number(m[2]);
  }
  for (const k of ['pass', 'fail', 'skipped', 'todo']) {
    if (!(k in field)) throw new Error(`the last \`ℹ\` summary has no \`${k}\` line`);
  }
  return [totalsRow({ target, tier, passed: field.pass, failed: field.fail + (field.cancelled ?? 0), skipped: field.skipped, todo: field.todo })];
}
