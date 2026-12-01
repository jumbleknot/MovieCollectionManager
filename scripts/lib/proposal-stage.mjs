// proposal-stage.mjs: move a proposal to `spec-in-progress` (the after_specify hook) or `in-engineering` (the
// after_plan hook), as a library (feature 021; contracts/libraries.md). `node scripts/backlog.mjs stage` is a thin
// wrapper over it, and an adopting repository imports it from its own backlog tool (docs/runbooks/pdlc.md, hand-off)
// instead of porting the logic (#116 item 7).
//
// The library owns every decision and the order of writes: the comment with its stage trailer FIRST, then the label
// swap; only the stage label changes and the issue is never closed or edited. Re-run at the same stage on the same
// branch, it is a no-op that says so. A move that stopped after its comment (a transport failure between the three
// writes) is FINISHED by a re-run: when the latest trailer already names the target stage, branch and spec, only the
// missing label writes are made and no second comment is posted (feature 023, backlog item #124). The CALLER owns access (credentials, the origin-repository guard, transport
// errors), the working tree (does spec.md exist?) and output. It reads no environment and no file, and prints nothing.
//
// The port: { getIssue(n), listComments(n) (all pages), listLabels(), comment(n, body), removeLabel(n, id),
// addLabel(n, id) }. A port error propagates unchanged; a refusal is a ProposalStageRefusal, and nothing was written.
import { STAGE_LABELS, StageError, TrailerError, checkTransition, readTrailers, renderTrailer, stageFromLabels } from './stage-trailer.mjs';

export const PROPOSAL_LABEL = 'type/proposal';
export const BOT_MANAGED_LABEL = 'status/bot-managed';
export const STAGE_TARGETS = Object.freeze(['spec-in-progress', 'in-engineering']);

export class ProposalStageRefusal extends Error {
  constructor(message) { super(`${message}; nothing was written`); this.name = 'ProposalStageRefusal'; }
}

/** Checks that need no forge: the target, the branch, and that the trailer can be rendered. Returns the trailer. */
export function checkStageRequest({ target, branch, spec }) {
  if (!STAGE_TARGETS.includes(target)) throw new ProposalStageRefusal(`stage moves a proposal to spec-in-progress or in-engineering only (got ${JSON.stringify(target ?? '')})`);
  if (!branch) throw new ProposalStageRefusal('stage needs --branch <feature branch>');
  try { return renderTrailer({ stage: target, branch, spec: `${spec}/` }); } catch (e) {
    if (e instanceof TrailerError) throw new ProposalStageRefusal(e.message);
    throw e;
  }
}

const labelNames = (issue) => (issue?.labels ?? []).map((l) => l?.name).filter(Boolean);

/**
 * @param {{getIssue: Function, listComments: Function, listLabels: Function, comment: Function, removeLabel: Function, addLabel: Function}} port
 * @param {{number: number, target: string, branch: string, spec: string}} request spec like `specs/NNN-slug`
 * @returns {Promise<{status: 'moved'|'already'|'resumed', from: string|null}>} `resumed`: an interrupted move was
 *   finished with its label writes only; `from` is null when the issue held no stage label.
 */
export async function moveProposalStage(port, { number: n, target, branch, spec }) {
  const trailer = checkStageRequest({ target, branch, spec });
  const item = await port.getIssue(n);
  const names = labelNames(item);
  if (item?.pull_request) throw new ProposalStageRefusal(`#${n} is a pull request, not a proposal`);
  if (!names.includes(PROPOSAL_LABEL)) throw new ProposalStageRefusal(`item #${n} is not labelled ${PROPOSAL_LABEL}; stage moves proposals only`);
  if (names.includes(BOT_MANAGED_LABEL)) throw new ProposalStageRefusal(`item #${n} carries ${BOT_MANAGED_LABEL}; it belongs to the dependency bot`);
  if (item?.state !== 'open') throw new ProposalStageRefusal(`proposal #${n} is closed; stage moves open proposals only`);

  let from;
  let resuming = false;
  try {
    const { latest } = readTrailers(await port.listComments(n));
    const ours = latest?.stage === target && latest.branch === branch && latest.spec === `${spec}/`;
    const held = Object.keys(STAGE_LABELS).filter((s) => names.includes(STAGE_LABELS[s]));
    if (ours && held.length === 0) { from = null; resuming = true; } else {
      from = stageFromLabels(names);
      if (from === target && latest?.stage === target && latest.branch === branch) return { status: 'already', from };
      checkTransition(from, target, 'backlog.mjs');
      resuming = ours;
    }
  } catch (e) {
    if (e instanceof StageError) throw new ProposalStageRefusal(e.message);
    throw e;
  }
  // Resolve both label ids BEFORE the first write, so a repository missing a stage label is refused cleanly.
  const labels = await port.listLabels();
  const idOf = (name) => {
    const l = labels.find((x) => x?.name === name);
    if (!l) throw new ProposalStageRefusal(`the repository has no ${name} label`);
    return l.id;
  };
  const oldId = from === null ? null : idOf(STAGE_LABELS[from]);
  const newId = idOf(STAGE_LABELS[target]);
  if (resuming) {
    if (oldId !== null) await port.removeLabel(n, oldId);
    await port.addLabel(n, newId);
    return { status: 'resumed', from };
  }
  const text = target === 'spec-in-progress'
    ? `Spec started on branch \`${branch}\` in \`${spec}/\` (Claude Code).`
    : `Planning started on branch \`${branch}\`. The spec is locked from Claude Desktop.`;
  await port.comment(n, `${text}\n\n${trailer}`);
  await port.removeLabel(n, oldId);
  await port.addLabel(n, newId);
  return { status: 'moved', from };
}
