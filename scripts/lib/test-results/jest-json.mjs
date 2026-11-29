// Jest's `--json --outputFile` report: testResults[].assertionResults[] with status passed | failed | pending |
// skipped | disabled | todo. An it.each row is its own assertion result, so it counts once per row executed.
import { caseRow, repoPath } from './common.mjs';

export const name = 'jest-json';

const MAP = { passed: 'pass', failed: 'fail', pending: 'skip', skipped: 'skip', disabled: 'skip', todo: 'todo', focused: 'pass' };

export function convert(text, { target, tier = null, root }) {
  let doc;
  try { doc = JSON.parse(text); } catch { throw new Error('the Jest report is not JSON'); }
  if (!Array.isArray(doc?.testResults)) throw new Error('not a Jest --json report: no testResults');
  const rows = [];
  for (const file of doc.testResults) {
    // A suite that failed to run (a syntax error) has no assertion results: one failed row, so it is never 0.
    if (!(file.assertionResults ?? []).length && file.status === 'failed') {
      rows.push(caseRow({ target, file: repoPath(file.name, root), name: '(test file failed to run)', outcome: 'fail', tier }));
    }
    for (const a of file.assertionResults ?? []) {
      const outcome = MAP[a.status];
      if (!outcome) throw new Error(`Jest assertion status ${JSON.stringify(a.status)} is not one this reader knows`);
      rows.push(caseRow({ target, file: repoPath(file.name, root), name: [...(a.ancestorTitles ?? []), a.title].join(' > '), outcome, tier }));
    }
  }
  return rows;
}
