// proposal-test-count.mjs: the tasks template's two count comments, as a library (feature 021;
// contracts/libraries.md). `node scripts/backlog.mjs record-tests` is a thin wrapper over it; an adopting repository
// imports it from its own backlog tool. The CALLER counts (BELAY with scripts/count-repo-metrics.mjs, an adopter with
// its own counter), reads the spec file and prints; this decides whether and where to comment, with BELAY's wording.
// No marker, two, or an issue that is not an open proposal is a result ({ skipped }), never an error, and posts
// nothing. A port error propagates unchanged. It never changes a label or a stage.
//
// The port: { getIssue(n), comment(n, body) } (a subset of proposal-stage.mjs's).
import { findProposalNumbers } from './proposal-marker.mjs';
import { BOT_MANAGED_LABEL, PROPOSAL_LABEL } from './proposal-stage.mjs';

const short = (sha) => String(sha).slice(0, 7);
const signed = (d) => `${d >= 0 ? '+' : ''}${d}`;

/**
 * The comment text for `baseline` or `close-out`. An optional `detail` (feature 023), for example an adopter's count
 * per test kind, ends the comment as its own paragraph; blank or absent leaves the text unchanged.
 */
export function testCountBody({ point, head, branch, count, base, delta, detail }) {
  const text = point === 'baseline'
    ? `Test baseline at ${short(head)} on branch \`${branch}\`: ${count} test declarations.`
    : `Test count at ${short(head)} on branch \`${branch}\`: ${count} test declarations (${signed(delta)} since the merge base ${short(base)}).`;
  const extra = String(detail ?? '').trim();
  return extra ? `${text}\n\n${extra}` : text;
}

/** @returns {Promise<{posted: number} | {skipped: string}>} */
export async function postTestCount(port, { specText, point, head, branch, count, base, delta, detail }) {
  const numbers = findProposalNumbers(String(specText ?? ''));
  if (numbers.length === 0) return { skipped: 'not from a proposal (no Proposal #<n> on the spec\'s Input line)' };
  if (numbers.length > 1) return { skipped: `the spec's Input line names more than one proposal (${numbers.map((x) => `#${x}`).join(', ')})` };
  const n = numbers[0];
  const item = await port.getIssue(n);
  const names = (item?.labels ?? []).map((l) => l?.name);
  if (item?.pull_request || !names.includes(PROPOSAL_LABEL)) return { skipped: `item #${n} is not a proposal` };
  if (names.includes(BOT_MANAGED_LABEL)) return { skipped: `item #${n} is bot-managed` };
  if (item.state !== 'open') return { skipped: `proposal #${n} is not open` };
  await port.comment(n, testCountBody({ point, head, branch, count, base, delta, detail }));
  return { posted: n };
}
