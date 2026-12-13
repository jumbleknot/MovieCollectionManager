// The TSV the mobile agent-flow script appends after its existing retry loop: `flow<TAB>result<TAB>attempts`, one row
// per flow, result PASS or FAIL. A PASS after more than one attempt is flaky. A header row starting `flow` is skipped.
//
// Feature 117 US4 added an optional fourth column, `tier=gate` or `tier=model-decision` (scripts/mobile-flows.mjs,
// AGENT_FLOW_TIERS). A row carrying one takes that tier; a target that names a tier reads only the rows of that tier,
// so a non-blocking model-decision failure is never counted in the gate tier's numbers. A row without the column
// keeps the target's tier, as before.
import { caseRow } from './common.mjs';

export const name = 'maestro-tsv';
const TIERS = ['gate', 'model-decision'];

export function convert(text, { target, tier = null }) {
  const rows = [];
  for (const [i, line] of String(text).split('\n').entries()) {
    if (!line.trim() || /^flow\t/.test(line)) continue;
    const [flow, result, attempts, tierCol] = line.split('\t');
    if (!['PASS', 'FAIL'].includes(result)) throw new Error(`TSV line ${i + 1}: result ${JSON.stringify(result)} is neither PASS nor FAIL`);
    const n = Number(attempts);
    if (!Number.isInteger(n) || n < 1) throw new Error(`TSV line ${i + 1}: attempts ${JSON.stringify(attempts)} is not a count`);
    let rowTier = tier;
    if (tierCol !== undefined) {
      rowTier = tierCol.replace(/^tier=/, '');
      if (!tierCol.startsWith('tier=') || !TIERS.includes(rowTier)) {
        throw new Error(`TSV line ${i + 1}: tier column ${JSON.stringify(tierCol)} is neither tier=gate nor tier=model-decision`);
      }
      if (tier && rowTier !== tier) continue;
    }
    rows.push(caseRow({ target, file: flow, name: flow, outcome: result === 'PASS' ? 'pass' : 'fail', flaky: result === 'PASS' && n > 1, tier: rowTier }));
  }
  return rows;
}
