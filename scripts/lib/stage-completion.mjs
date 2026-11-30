// stage-completion.mjs: BELAY's moveProposalStage (proposal-stage.mjs, copied unchanged) plus MCM's completion of a move
// that stopped after its comment was posted (feature 110; contracts/adapters.md §2, research R2). MCM-owned.
//
// WHY. A move writes three times: the comment with its stage trailer, then remove the old label, then add the new one.
// A failure between them leaves the trailer posted and the labels behind. BELAY's library (pdlc 0.2.10) cannot finish
// that: with the old label still on the issue it posts a SECOND comment, and with no stage label left it refuses.
// MCM's `stage` (feature 108) finished both, and keeps doing so here. proposal-stage.mjs is a shared file and must stay
// byte-identical (fixtures/pdlc-contract/SOURCE.md), so the completion lives in this wrapper.
// DELETE THIS FILE when BELAY's library handles both cases itself (asked in BELAY #124, item 4), and call
// moveProposalStage directly from backlog.mjs.
//
// HOW. "Ours" means the latest stage trailer already names this target and this branch. Then:
//   case A, a stage label is still there: the library runs with the port's `comment` as a no-op, so it makes every
//     decision (guards, already, transition, label ids) and writes only the label swap;
//   case B, no stage label: the library refuses with stage_ambiguous "no stage label". It reaches that check only
//     after its four issue guards (pull request, proposal label, bot-managed, open) have passed. The wrapper then
//     resolves the target label's id, refusing before any write if the repository lacks it, and adds it.
// Nothing else is decided here. It reads no environment and no file, and prints nothing.
import { moveProposalStage, ProposalStageRefusal } from './proposal-stage.mjs';
import { STAGE_LABELS, readTrailers } from './stage-trailer.mjs';

export { ProposalStageRefusal };

const NO_STAGE_LABEL = /^stage_ambiguous: the issue carries no stage label/;

/**
 * @param {{getIssue: Function, listComments: Function, listLabels: Function, comment: Function, removeLabel: Function, addLabel: Function}} port
 * @param {{number: number, target: string, branch: string, spec: string}} request
 * @returns {Promise<{status: 'moved'|'already'|'completed', from: string|null}>}
 */
export async function moveProposalStageResumable(port, request) {
  // One snapshot of the issue and its comments, shared by this wrapper and the library.
  const memo = new Map();
  const once = (key, fn) => { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key); };
  const read = {
    ...port,
    getIssue: (n) => once(`issue ${n}`, () => port.getIssue(n)),
    listComments: (n) => once(`comments ${n}`, () => port.listComments(n)),
  };
  const { number: n, target, branch } = request;
  const { latest } = readTrailers(await read.listComments(n));
  const ours = latest?.stage === target && latest.branch === branch;
  const library = ours ? { ...read, comment: async () => {} } : read;

  try {
    const r = await moveProposalStage(library, request);
    return { status: ours && r.status === 'moved' ? 'completed' : r.status, from: r.from };
  } catch (e) {
    if (!(e instanceof ProposalStageRefusal) || !ours || !NO_STAGE_LABEL.test(e.message)) throw e;
    const names = ((await read.getIssue(n))?.labels ?? []).map((l) => l?.name);
    if (Object.values(STAGE_LABELS).some((l) => names.includes(l))) throw e;
    const label = (await port.listLabels()).find((l) => l?.name === STAGE_LABELS[target]);
    if (!label) throw new ProposalStageRefusal(`the repository has no ${STAGE_LABELS[target]} label`);
    await port.addLabel(n, label.id);
    return { status: 'completed', from: null };
  }
}
