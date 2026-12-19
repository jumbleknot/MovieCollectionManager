// Feature 117 (T038): the permanent batch helpers, one five-way exit contract
// (specs/117-dependency-update-reliability/contracts/dependency-batch-cli.md, data-model "Batch helper outcome").
// The forge, ci-status's structured verdict and forge-pr's merge are all injected: no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as batch from '../dependency-batch.mjs';

const HEAD = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);
const MERGE = 'c'.repeat(40);
const MAIN = 'd'.repeat(40);
const NEWER = 'e'.repeat(40);

const DASH = [
  '## Rate-Limited',
  ' - [ ] <!-- unlimit-branch=renovate/patch-and-minor -->update patch and minor',
  ' - [ ] <!-- unlimit-branch=renovate/docker-images -->update docker images',
  '## Awaiting Schedule',
  ' - [ ] <!-- unschedule-branch=renovate/lock-file-maintenance -->lock file maintenance',
  '## Pending Approval',
  ' - [ ] <!-- approve-branch=renovate/nx-major -->nx major',
  '## Open',
  ' - [ ] <!-- rebase-branch=renovate/ci-tooling -->[ci tooling](../pulls/7)',
].join('\n');

/**
 * A fake forge. `checks` is a list of successive checkSha answers (the last repeats); each sleep advances the clock.
 * `prs` maps a number to successive PR reads (the last repeats).
 */
function fakeIo({ prs = {}, checks = [{ code: 0, deploy: null }], mainHead = MAIN, body = DASH, mergeImpl } = {}) {
  let clock = 0;
  const reads = Object.fromEntries(Object.entries(prs).map(([k, v]) => [k, [...v]]));
  const answers = [...checks];
  const io = {
    calls: { merge: [], checkSha: [], writes: [] },
    body,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    async getPr(n) {
      const q = reads[n];
      if (!q) return null;
      return q.length > 1 ? q.shift() : q[0];
    },
    async checkSha(arg) {
      io.calls.checkSha.push(arg);
      return answers.length > 1 ? answers.shift() : answers[0];
    },
    async merge(arg) {
      io.calls.merge.push(arg);
      if (mergeImpl) return mergeImpl(arg);
      return { mergeCommit: MERGE };
    },
    async mainHead() { return mainHead; },
    async readBody() { return io.body; },
    async writeBody(b) { io.calls.writes.push(b); io.body = b; },
  };
  return io;
}

const openPr = (head = HEAD, extra = {}) => ({ number: 7, state: 'open', merged: false, head: { sha: head, ref: 'renovate/ci-tooling' }, mergeable: true, ...extra });
const mergedPr = (head = HEAD) => ({ number: 7, state: 'closed', merged: true, merge_commit_sha: MERGE, head: { sha: head, ref: 'renovate/ci-tooling' } });

// ── merge-when-green ─────────────────────────────────────────────────────────────────────────────

test('merge-when-green: a green head is merged with --expect-head equal to the head read, outcome achieved', async () => {
  const io = fakeIo({ prs: { 7: [openPr()] } });
  const r = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 60 }, io);
  assert.equal(r.outcome, 'achieved');
  assert.deepEqual(io.calls.merge, [{ pr: 7, expectHead: HEAD }]);
  assert.match(r.reason, new RegExp(`merged ${MERGE}`));
  assert.equal(io.calls.checkSha[0].sha, HEAD);
});

test('merge-when-green: nothing merged is a failure with reason "nothing merged: …", never a success', async () => {
  const red = fakeIo({ prs: { 7: [openPr()] }, checks: [{ code: 1, deploy: null }] });
  const r1 = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 60 }, red);
  assert.equal(r1.outcome, 'failed');
  assert.match(r1.reason, /^nothing merged: /);
  assert.equal(red.calls.merge.length, 0);

  const refused = fakeIo({ prs: { 7: [openPr()] }, mergeImpl: () => { throw new Error('the forge reports PR #7 as NOT mergeable'); } });
  const r2 = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 60 }, refused);
  assert.equal(r2.outcome, 'failed');
  assert.match(r2.reason, /^nothing merged: .*NOT mergeable/);

  const absent = await batch.mergeWhenGreen({ pr: 999999, timeoutSeconds: 60 }, fakeIo());
  assert.equal(absent.outcome, 'failed');
  assert.match(absent.reason, /^nothing merged: .*999999/);

  const dry = fakeIo({ prs: { 7: [openPr()] } });
  const r3 = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 60, dryRun: true }, dry);
  assert.equal(r3.outcome, 'failed', 'a dry run merged nothing, so it is not a success');
  assert.match(r3.reason, /^nothing merged: dry run/);
  assert.equal(dry.calls.merge.length, 0);
});

test('merge-when-green: the head moved while waiting gives failed "head moved" and the new commit is not chased', async () => {
  const io = fakeIo({ prs: { 7: [openPr(HEAD), openPr(MOVED)] }, checks: [{ code: 3 }, { code: 0 }] });
  const r = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 600 }, io);
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /head moved/);
  assert.equal(io.calls.merge.length, 0);
  assert.ok(io.calls.checkSha.every((c) => c.sha === HEAD), 'only the head read first is ever checked');
});

test('merge-when-green: a PR already merged at the same head gives achieved without a second merge (a re-run)', async () => {
  const io = fakeIo({ prs: { 7: [mergedPr(HEAD)] } });
  const r = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 60 }, io);
  assert.equal(r.outcome, 'achieved');
  assert.match(r.reason, new RegExp(`already merged ${MERGE}`));
  assert.equal(io.calls.merge.length, 0);
  // Merged by someone else at a head the caller never checked is not "achieved" for that caller.
  const other = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 60, expectHead: MOVED }, fakeIo({ prs: { 7: [mergedPr(HEAD)] } }));
  assert.equal(other.outcome, 'failed');
});

test('merge-when-green: the wait running out with nothing failed gives timed-out, not failed', async () => {
  const io = fakeIo({ prs: { 7: [openPr()] }, checks: [{ code: 3 }] });
  const r = await batch.mergeWhenGreen({ pr: 7, timeoutSeconds: 120 }, io);
  assert.equal(r.outcome, 'timed-out');
  assert.equal(io.calls.merge.length, 0);
});

// ── wait-for-deploy ──────────────────────────────────────────────────────────────────────────────

test('wait-for-deploy: deploy success gives achieved and names the run', async () => {
  const io = fakeIo({ checks: [{ code: 0, deploy: { state: 'waiting', runId: 41 } }, { code: 0, deploy: { state: 'passed', runId: 41 } }] });
  const r = await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 600 }, io);
  assert.equal(r.outcome, 'achieved');
  assert.match(r.reason, /run 41/);
});

test('wait-for-deploy: a failed deploy (ci-status exit 4) gives failed; a red main gives failed', async () => {
  const io = fakeIo({ checks: [{ code: 0, deploy: { state: 'failed', runId: 42 } }] });
  const r = await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 600 }, io);
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /deploy failed.*42/);
  const red = await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 600 }, fakeIo({ checks: [{ code: 1, deploy: null }] }));
  assert.equal(red.outcome, 'failed');
});

test('wait-for-deploy: still waiting at the timeout gives timed-out; no deploy run yet is waiting, not success', async () => {
  const io = fakeIo({ checks: [{ code: 0, deploy: null }] });
  const r = await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 120 }, io);
  assert.equal(r.outcome, 'timed-out');
});

test('wait-for-deploy: only the structured verdict is read, so formatting in the run output cannot flip it', async () => {
  const io = fakeIo({ checks: [{ code: 0, deploy: { state: 'passed', runId: 43 }, text: '✗ FAILED  failed  error: DEPLOY FAILED' }] });
  assert.equal((await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 60 }, io)).outcome, 'achieved');
});

test('wait-for-deploy: --pr resolves the merge sha, and a newer main head is named', async () => {
  const io = fakeIo({ prs: { 7: [mergedPr()] }, checks: [{ code: 0, deploy: { state: 'passed', runId: 44 } }], mainHead: NEWER });
  const r = await batch.waitForDeploy({ pr: 7, timeoutSeconds: 60 }, io);
  assert.equal(io.calls.checkSha[0].sha, MERGE);
  assert.equal(r.outcome, 'achieved');
  assert.match(r.reason, new RegExp(NEWER.slice(0, 12)), 'main has moved on: the newer head is named');
  const unmerged = await batch.waitForDeploy({ pr: 7, timeoutSeconds: 60 }, fakeIo({ prs: { 7: [openPr()] } }));
  assert.equal(unmerged.outcome, 'failed');
});

test('wait-for-deploy: the gate deciding nothing deployable changed is settled (achieved, no deploy needed), not a wait', async () => {
  const io = fakeIo({ checks: [{ code: 0, deploy: null, cd: 'nothing-to-deploy' }] });
  const r = await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 600 }, io);
  assert.equal(r.outcome, 'achieved');
  assert.match(r.reason, /no deploy needed/);
  assert.equal(r.deploy, 'not-needed');
});

test('wait-for-deploy: a superseded commit follows the tip that carries its deploy, and names it', async () => {
  const io = fakeIo({
    checks: [{ code: 0, deploy: null, cd: 'superseded' }, { code: 0, deploy: { state: 'passed', runId: 45 }, cd: 'dispatch' }],
    mainHead: NEWER,
  });
  const r = await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 600 }, io);
  assert.equal(r.outcome, 'achieved');
  assert.equal(io.calls.checkSha[1].sha, NEWER, 'the second check is on the tip that carries the deploy');
  assert.match(r.reason, /run 45/);
  assert.match(r.reason, new RegExp(NEWER.slice(0, 12)));
});

test('wait-for-deploy: the gate refusing to deploy is a failure', async () => {
  const r = await batch.waitForDeploy({ sha: MAIN, timeoutSeconds: 600 }, fakeIo({ checks: [{ code: 0, deploy: null, cd: 'refused' }] }));
  assert.equal(r.outcome, 'failed');
  assert.match(r.reason, /refused/);
});

// ── select-waiting ───────────────────────────────────────────────────────────────────────────────

test('select-waiting: ticks the default waiting sections (rate-limited, awaiting-schedule) from the body, one edit each', async () => {
  const io = fakeIo();
  const r = await batch.selectWaiting({}, io);
  assert.equal(r.outcome, 'achieved');
  assert.equal(io.calls.writes.length, 3);
  assert.match(io.body, /\[x\] <!-- unlimit-branch=renovate\/patch-and-minor/);
  assert.match(io.body, /\[x\] <!-- unschedule-branch=renovate\/lock-file-maintenance/);
  assert.match(io.body, /\[ \] <!-- approve-branch=renovate\/nx-major/, 'a major approval is never a default');
  assert.equal(io.body.length, DASH.length);
});

test('select-waiting: a named section and branch are read from the body; none ticked gives failed', async () => {
  const io = fakeIo();
  const r = await batch.selectWaiting({ sections: ['open-rebase'], branches: ['renovate/ci-tooling'] }, io);
  assert.equal(r.outcome, 'achieved');
  assert.match(io.body, /\[x\] <!-- rebase-branch=renovate\/ci-tooling/);
  const again = await batch.selectWaiting({ sections: ['open-rebase'], branches: ['renovate/ci-tooling'] }, io);
  assert.equal(again.outcome, 'failed', 'a re-run does not double-tick and does not claim success');
  assert.equal(io.calls.writes.length, 1);
  const dry = fakeIo();
  const d = await batch.selectWaiting({ dryRun: true }, dry);
  assert.equal(d.outcome, 'failed');
  assert.equal(dry.calls.writes.length, 0);
  assert.ok(d.lines.some((l) => /would tick unlimit-branch=renovate\/docker-images/.test(l)));
});

test('select-waiting: a Renovate group branch with parentheses is accepted; whitespace and non-renovate names are refused (item #1272)', async () => {
  const branch = 'renovate/cargo-0.x-breaking-(review-individually)';
  const cmd = batch.resolveCommand(['select-waiting', '--section', 'pending-approval', '--branch', branch, '--dry-run']);
  assert.deepEqual(cmd.branches, [branch]);
  const body = DASH.replace('## Open', ` - [ ] <!-- approve-branch=${branch} -->cargo 0.x breaking\n## Open`);
  const io = fakeIo({ body });
  const r = await batch.selectWaiting(cmd, io);
  assert.equal(io.calls.writes.length, 0, 'a dry run writes nothing');
  assert.ok(r.lines.some((l) => l.includes(`would tick approve-branch=${branch}`)), r.lines.join('\n'));
  for (const bad of ['main', 'feature/(x)', 'renovate/a b', 'renovate/a\tb', 'renovate/']) {
    assert.throws(() => batch.resolveCommand(['select-waiting', '--branch', bad]), /is not a renovate\/ branch/, bad);
  }
});

// ── the CLI contract, every subcommand ───────────────────────────────────────────────────────────

async function runCli(argv, env = { MCM_FORGE_TOKEN: 'r', MCM_FORGE_ISSUE_TOKEN: 'i', DEP_AUTOMERGE_TOKEN: '' }, io = fakeIo({ prs: { 7: [openPr()] } })) {
  const out = [];
  let made = 0;
  const code = await batch.run(argv, { env, log: (l) => out.push(l), makeIo: () => { made += 1; return io; } });
  return { code, out, made, last: out.at(-1) };
}

test('CLI: a bad flag gives 2 and nothing is done', async () => {
  for (const argv of [['merge-when-green', '7', '--dryrun'], ['select-waiting', '--section', 'bogus'], ['wait-for-deploy'], ['wait-for-deploy', '--sha', 'abc'], ['merge-when-green', 'x'], ['frobnicate']]) {
    const r = await runCli(argv);
    assert.equal(r.code, 2, argv.join(' '));
    assert.equal(r.made, 0, `${argv.join(' ')} must not touch the forge`);
    assert.match(r.last, /^outcome=usage reason=/);
  }
});

test('CLI: a missing token gives 3', async () => {
  for (const argv of [['merge-when-green', '7', '--dry-run'], ['select-waiting'], ['wait-for-deploy', '--sha', MAIN]]) {
    const r = await runCli(argv, {});
    assert.equal(r.code, 3, argv.join(' '));
    assert.equal(r.made, 0);
    assert.match(r.last, /^outcome=auth reason=/);
  }
});

test('CLI: the last line is always outcome=… reason=…, with the contract exit code', async () => {
  const merged = await runCli(['merge-when-green', '7']);
  assert.equal(merged.code, 0);
  assert.match(merged.last, /^outcome=achieved reason=merged /);
  const failed = await runCli(['merge-when-green', '7'], undefined, fakeIo({ prs: { 7: [openPr()] }, checks: [{ code: 1 }] }));
  assert.equal(failed.code, 1);
  assert.match(failed.last, /^outcome=failed reason=nothing merged: /);
  const timed = await runCli(['wait-for-deploy', '--sha', MAIN, '--timeout', '30'], undefined, fakeIo({ checks: [{ code: 3 }] }));
  assert.equal(timed.code, 4);
  assert.match(timed.last, /^outcome=timed-out reason=/);
  assert.equal(batch.EXIT_CODES.achieved, 0);
  assert.deepEqual(Object.values(batch.EXIT_CODES), [0, 1, 2, 3, 4]);
});

// Item #1283: /branch_protections is admin-only, and the merging account is a Write collaborator.
test('resolveTokens: the branch-protection read uses CI_DIGEST_TOKEN when set, else the read token', () => {
  assert.equal(batch.resolveTokens({ command: 'merge-when-green' }, { DEP_AUTOMERGE_TOKEN: 'am', CI_DIGEST_TOKEN: 'owner' }).protection, 'owner');
  const byHand = batch.resolveTokens({ command: 'merge-when-green' }, { MCM_FORGE_TOKEN: 'r' });
  assert.equal(byHand.protection, 'r');
  assert.equal(byHand.read, 'r', 'the protection token never replaces the read token');
});

test('CLI: a required set that could not be read from branch protection merges nothing (failed, not unexpected)', async () => {
  const io = fakeIo({ prs: { 7: [openPr()] } });
  io.checkSha = async () => { throw new batch.ProtectionUnreadableError('required checks unknown: could not read branch protection (403)'); };
  const r = await runCli(['merge-when-green', '7'], undefined, io);
  assert.equal(r.code, 1);
  assert.equal(io.calls.merge.length, 0);
  assert.match(r.last, /^outcome=failed reason=nothing done: required checks unknown/);
});

test('CLI: --help and a bare call print usage, exit 0 and touch nothing', async () => {
  for (const argv of [['--help'], [], ['merge-when-green', '-h']]) {
    const r = await runCli(argv);
    assert.equal(r.code, 0);
    assert.equal(r.made, 0);
  }
});
