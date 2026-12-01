// moveProposalStage, BELAY pdlc 0.2.11's shared stage library (scripts/lib/proposal-stage.mjs, copied unchanged), as
// MCM relies on it (feature 111, FR-003, FR-005). Since BELAY feature 023 the library itself finishes a move interrupted
// after its comment was posted, so MCM's feature 110 wrapper (stage-completion.mjs) is gone; these are its tests, moved
// here, with `completed` → `resumed`. Driven over an in-memory port, so every write is visible and in order.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { moveProposalStage, ProposalStageRefusal } from '../lib/proposal-stage.mjs';

const REPO_LABELS = [
  'status/proposal-draft', 'status/needs-spec', 'status/spec-in-progress', 'status/ready-to-plan', 'status/in-engineering',
  'status/merged', 'type/proposal', 'priority/p2', 'status/bot-managed',
].map((name, i) => ({ id: 11 + i, name }));
const BRANCH = '110-x';
const SPEC = 'specs/110-x';
const REQUEST = { number: 42, target: 'spec-in-progress', branch: BRANCH, spec: SPEC };
const trailer = (stage, branch = BRANCH, spec = SPEC) => `Text.\n\n<!-- pdlc-stage: stage=${stage} branch=${branch} spec=${spec}/ -->`;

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

// FR-003, FR-005 (feature 111): the cases feature 110's wrapper covered, now the library's own behaviour
describe('moveProposalStage (shared): moves, resumes and refusals', () => {
  test('a normal move: comment with trailer, then the label swap; status moved', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/needs-spec'] });
    assert.deepEqual(await moveProposalStage(f.port, REQUEST), { status: 'moved', from: 'ready' });
    assert.deepEqual(f.writes, ['comment', 'remove status/needs-spec', 'add status/spec-in-progress']);
    assert.ok(f.comments.at(-1).endsWith('\n\n<!-- pdlc-stage: stage=spec-in-progress branch=110-x spec=specs/110-x/ -->'), f.comments.at(-1));
  });

  test('already at the stage on this branch: status already, nothing written', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/spec-in-progress'], comments: [trailer('spec-in-progress')] });
    assert.equal((await moveProposalStage(f.port, REQUEST)).status, 'already');
    assert.deepEqual(f.writes, []);
  });

  test('case A: our trailer posted, old label still there: swap only, no second comment; status resumed', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/needs-spec'], comments: [trailer('spec-in-progress')] });
    assert.deepEqual(await moveProposalStage(f.port, REQUEST), { status: 'resumed', from: 'ready' });
    assert.deepEqual(f.writes, ['remove status/needs-spec', 'add status/spec-in-progress']);
    assert.equal(f.comments.length, 1);
  });

  test('case B: our trailer posted, no stage label left: add only; status resumed', async () => {
    const f = fakePort({ labels: ['type/proposal'], comments: [trailer('spec-in-progress')] });
    assert.deepEqual(await moveProposalStage(f.port, REQUEST), { status: 'resumed', from: null });
    assert.deepEqual(f.writes, ['add status/spec-in-progress']);
  });

  test('case B with the target label missing from the repository: refused before any write', async () => {
    const f = fakePort({ labels: ['type/proposal'], comments: [trailer('spec-in-progress')], repoLabels: REPO_LABELS.filter((l) => l.name !== 'status/spec-in-progress') });
    await assert.rejects(moveProposalStage(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /no status\/spec-in-progress label/.test(e.message));
    assert.deepEqual(f.writes, []);
  });

  test('a normal move with a stage label missing from the repository: refused before any write (BELAY 021)', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/needs-spec'], repoLabels: REPO_LABELS.filter((l) => l.name !== 'status/spec-in-progress') });
    await assert.rejects(moveProposalStage(f.port, REQUEST), ProposalStageRefusal);
    assert.deepEqual(f.writes, []);
  });

  test('no stage label and no trailer of ours: the library\'s stage_ambiguous refusal, nothing written', async () => {
    for (const comments of [[], [trailer('spec-in-progress', 'other-branch')]]) {
      const f = fakePort({ labels: ['type/proposal'], comments });
      await assert.rejects(moveProposalStage(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /stage_ambiguous/.test(e.message));
      assert.deepEqual(f.writes, []);
    }
  });

  test('our trailer and no stage label, but the issue is closed: the closed refusal wins (the guards run first)', async () => {
    const f = fakePort({ labels: ['type/proposal'], comments: [trailer('spec-in-progress')], state: 'closed' });
    await assert.rejects(moveProposalStage(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /is closed/.test(e.message));
    assert.deepEqual(f.writes, []);
  });

  test('a refused transition is refused even with our trailer (never completed into a state the table forbids)', async () => {
    const f = fakePort({ labels: ['type/proposal', 'status/in-engineering'], comments: [trailer('spec-in-progress')] });
    await assert.rejects(moveProposalStage(f.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /stage_transition_refused/.test(e.message));
    assert.deepEqual(f.writes, []);
  });

  // US2-AC4 (feature 111): BELAY's resume also needs the trailer's spec folder to match; feature 110's wrapper did not.
  test('a trailer naming another spec folder is not ours: a fresh move with the old label, a refusal without one', async () => {
    const other = [trailer('spec-in-progress', BRANCH, 'specs/110-other')];
    const fresh = fakePort({ labels: ['type/proposal', 'status/needs-spec'], comments: [...other] });
    assert.equal((await moveProposalStage(fresh.port, REQUEST)).status, 'moved');
    assert.deepEqual(fresh.writes, ['comment', 'remove status/needs-spec', 'add status/spec-in-progress']);
    const bare = fakePort({ labels: ['type/proposal'], comments: [...other] });
    await assert.rejects(moveProposalStage(bare.port, REQUEST), (e) => e instanceof ProposalStageRefusal && /stage_ambiguous/.test(e.message));
    assert.deepEqual(bare.writes, []);
  });
});
