// A shell harness's closing `passed=N failed=M` line (scripts/__tests__/dast-leak-scan.test.sh), from its step log.
// The last such line counts; colour codes are stripped.
import { stripAnsi, totalsRow } from './common.mjs';

export const name = 'shell-summary-log';

export function convert(text, { target, tier = null }) {
  let hit = null;
  for (const line of stripAnsi(text).split('\n')) {
    const m = /\bpassed=(\d+)\s+failed=(\d+)\b/.exec(line);
    if (m) hit = m;
  }
  if (!hit) throw new Error('no `passed=N failed=M` line in the log');
  return [totalsRow({ target, tier, passed: Number(hit[1]), failed: Number(hit[2]) })];
}
