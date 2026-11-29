// The node:test collector's report (scripts/lib/collect-test-results.mjs): one `{ file, name, outcome }` per line.
import { caseRow, OUTCOMES } from './common.mjs';

export const name = 'node-test-jsonl';

export function convert(text, { target, tier = null }) {
  const rows = [];
  for (const [i, line] of String(text).split('\n').entries()) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`collector report line ${i + 1} is unparsable`); }
    if (!OUTCOMES.has(row?.outcome)) throw new Error(`collector report line ${i + 1} is unparsable: outcome ${JSON.stringify(row?.outcome)}`);
    rows.push(caseRow({ target, file: row.file ?? '', name: String(row.name ?? ''), outcome: row.outcome, tier }));
  }
  return rows;
}
