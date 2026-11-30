// moveProposalStageResumable (feature 110; contracts/adapters.md §2, data-model.md StageMove, research R2): BELAY's
// moveProposalStage plus MCM's completion of a move interrupted after its comment was posted. Driven over an in-memory
// port, so every write is visible and in order.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { moveProposalStageResumable, ProposalStageRefusal } from '../lib/stage-completion.mjs';

const REPO_LABELS = [
  'status/proposal-draft', 'status/needs-spec', 'status/spec-in-progress', 'status/ready-to-plan', 'status/in-engineering',
  'status/merged', 'type/proposal', 'priority/p2', 'status/bot-managed',
].map((name, i) => ({ id: 11 + i, name }));
const BRANCH = '110-x';
const SPEC = 'specs/110-x';
const REQUEST = { number: 42, target: 'spec-in-progress', branch: BRANCH, spec: SPEC };
const trailer = (stage, branch = BRANCH) => `Text.\n\n<!-- pdlc-stage: stage=${stage} branch=${branch} spec=${SPEC}/ -->`;

function fakePort({ labels, comments = [], state = 'open', repoLabels = REPO_LABELS } = {}) {
  const issue = { number: 42, state, labels: labels.map((name) => ({ name })) };
  const writes = [];
  const nameOf = (id) => repoLabels.find((l) => l.id === id)?.name;
  const port = {
    getIssue: async () => structuredClone(issue),
    listComments: async () => comments.map((body) => ({ body })),
    listLabels: async () => repoLabels,
    comment: async (_n, body) => { writes.push('comment'); comments.push(body); },
    removeLabel: async (_n, id) => { writes.push(`remove ${nameOf(id)}`); issue.labels = issue.labels.filter((l) => l.name !== nameOf(id)); },
    addLabel: async (_n, id) => { writes.push(`add ${nameOf(id)}`); issue.labels.push({ name: nameOf(id) }); },
  };
  return { port, writes, issue, comments };
}

// FR-004–FR-007, SC-004
describe('moveProposalStageResumable', () => {
  test('a normal move: comment with trailer, then the label swap; status moved', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/needs-spec'] });
    assert.deepEqual(await moveProposalStageResumable(f.port, REQUEST), { status: 'moved', from: 'ready' });
    assert.deepEqual(f.writes, ['comment', 'remove status/needs-spec', 'add status/spec-in-progress']);
    assert.ok(f.comments.at(-1).endsWith('\n\n<!-- pdlc-stage: stage=spec-in-progress branch=110-x spec=specs/110-x/ -->'), f.comments.at(-1));
  });

  test('already at the stage on this branch: status already, nothing written', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/spec-in-progress'], comments: [trailer('spec-in-progress')] });
    assert.equal((await moveProposalStageResumable(f.port, REQUEST)).status, 'already');
    assert.deepEqual(f.writes, []);
  });

  test('case A: our trailer posted, old label still there: swap only, no second comment; status completed', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/needs-spec'], comments: [trailer('spec-in-progress')] });
    assert.deepEqual(await moveProposalStageResumable(f.port, REQUEST), { status: 'completed', from: 'ready' });
    assert.deepEqual(f.writes, ['remove status/needs-spec', 'add status/spec-in-progress']);
    assert.equal(f.comments.length, 1);
  });

  test('case B: our trailer posted, no stage label left: add only; status completed', async () => {
    const f = fakePort({ labels: ['type/proposal'], comments: [trailer('spec-in-progress')] });
    assert.deepEqual(await moveProposalStageResumable(f.port, REQUEST), { status: 'completed', from: null });
    assert.deepEqual(f.writes, ['add status/spec-in-progress']);
  });

  test('case B with the target label missing from the repository: refused before any write', async () => {
    const f = fakePort({ labels: ['type/proposal'], comments: [trailer('spec-in-progress')], repoLabels: REPO_LABELS.filter((l) => l.name !== 'status/spec-in-progress') });
    await assert.rejects(moveProposalStageResumable(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /no status\/spec-in-progress label/.test(e.message));
    assert.deepEqual(f.writes, []);
  });

  test('a normal move with a stage label missing from the repository: refused before any write (BELAY 021)', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/needs-spec'], repoLabels: REPO_LABELS.filter((l) => l.name !== 'status/spec-in-progress') });
    await assert.rejects(moveProposalStageResumable(f.port, REQUEST), ProposalStageRefusal);
    assert.deepEqual(f.writes, []);
  });

  test('no stage label and no trailer of ours: the library\'s stage_ambiguous refusal, nothing written', async () => {
    for (const comments of [[], [trailer('spec-in-progress', 'other-branch')]]) {
      const f = fakePort({ labels: ['type/proposal'], comments });
      await assert.rejects(moveProposalStageResumable(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /stage_ambiguous/.test(e.message));
      assert.deepEqual(f.writes, []);
    }
  });

  test('our trailer and no stage label, but the issue is closed: the closed refusal wins (the guards run first)', async () => {
    const f = fakePort({ labels: ['type/proposal'], comments: [trailer('spec-in-progress')], state: 'closed' });
    await assert.rejects(moveProposalStageResumable(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /is closed/.test(e.message));
    assert.deepEqual(f.writes, []);
  });

  test('a refused transition is refused even with our trailer (never completed into a state the table forbids)', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/in-engineering'], comments: [trailer('spec-in-progress')] });
    await assert.rejects(moveProposalStageResumable(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /stage_transition_refused/.test(e.message));
    assert.deepEqual(f.writes, []);
  });
});
