// The TSV the mobile agent-flow script appends after its existing retry loop: `flow<TAB>result<TAB>attempts`, one row
// per flow, result PASS or FAIL. A PASS after more than one attempt is flaky. A header row starting `flow` is skipped.
import { caseRow } from './common.mjs';

export const name = 'maestro-tsv';

export function convert(text, { target, tier = null }) {
  const rows = [];
  for (const [i, line] of String(text).split('\n').entries()) {
    if (!line.trim() || /^flow\t/.test(line)) continue;
    const [flow, result, attempts] = line.split('\t');
    if (!['PASS', 'FAIL'].includes(result)) throw new Error(`TSV line ${i + 1}: result ${JSON.stringify(result)} is neither PASS nor FAIL`);
    const n = Number(attempts);
    if (!Number.isInteger(n) || n < 1) throw new Error(`TSV line ${i + 1}: attempts ${JSON.stringify(attempts)} is not a count`);
    rows.push(caseRow({ target, file: flow, name: flow, outcome: result === 'PASS' ? 'pass' : 'fail', flaky: result === 'PASS' && n > 1, tier }));
  }
  return rows;
}
