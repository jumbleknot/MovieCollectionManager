// Feature 117 (T004): the safe one-character Dependency Dashboard checkbox edit, shared by the automerge controller
// and the batch helper. The renovate runbook §2 is the rule: re-read the body before writing, take the checkbox key
// FROM THE BODY (the keys drift: `approvePr-branch=` became `unpend-branch=`), refuse an absent, duplicated or
// already-ticked box, and write a body of the same length that differs by exactly one character.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import * as dash from '../lib/renovate-dashboard.mjs';

const BODY = [
  'This issue lists Renovate updates and detected dependencies.',
  '',
  '## Rate-Limited',
  '',
  'The following updates are currently rate-limited.',
  '',
  ' - [ ] <!-- unlimit-branch=renovate/patch-and-minor -->chore(deps): update patch and minor',
  ' - [ ] <!-- unlimit-branch=renovate/docker-images -->chore(deps): update docker images',
  '',
  '## Pending Status Checks',
  '',
  ' - [ ] <!-- unpend-branch=renovate/ci-tooling -->chore(deps): update ci tooling',
  '',
  '## Open',
  '',
  ' - [x] <!-- rebase-branch=renovate/digest-pins -->[chore(deps): update digest pins](../pulls/1)',
  '',
  '## Detected dependencies',
  '',
  '<details><summary>npm</summary>- [ ] not a checkbox marker</details>',
].join('\n');

const diffCount = (a, b) => [...a].reduce((n, ch, i) => n + (ch !== b[i] ? 1 : 0), 0);

test('parseCheckboxes reads every marker with its section, key, branch and state', () => {
  const boxes = dash.parseCheckboxes(BODY);
  assert.deepEqual(boxes.map((b) => [b.section, b.key, b.branch, b.checked]), [
    ['Rate-Limited', 'unlimit-branch', 'renovate/patch-and-minor', false],
    ['Rate-Limited', 'unlimit-branch', 'renovate/docker-images', false],
    ['Pending Status Checks', 'unpend-branch', 'renovate/ci-tooling', false],
    ['Open', 'rebase-branch', 'renovate/digest-pins', true],
  ]);
  assert.ok(dash.SECTIONS.includes('Awaiting Schedule') && dash.SECTIONS.includes('Pending Approval'));
});

test('markerFor takes the key from the body, never from a fixed table', () => {
  assert.equal(dash.markerFor(BODY, 'renovate/ci-tooling'), 'unpend-branch=renovate/ci-tooling');
  // The same branch under a drifted key is still found, because the key is read, not assumed.
  const drifted = BODY.replace('unpend-branch=renovate/ci-tooling', 'approvePr-branch=renovate/ci-tooling');
  assert.equal(dash.markerFor(drifted, 'renovate/ci-tooling'), 'approvePr-branch=renovate/ci-tooling');
  assert.equal(dash.markerFor(BODY, 'renovate/absent'), null);
  assert.equal(dash.markerFor(BODY, 'renovate/digest-pins'), null, 'an already-ticked box offers no marker to tick');
});

test('tickBody writes a body of the same length that differs by exactly one character', () => {
  const out = dash.tickBody(BODY, 'unlimit-branch=renovate/docker-images');
  assert.equal(out.length, BODY.length);
  assert.equal(diffCount(BODY, out), 1);
  assert.match(out, /- \[x\] <!-- unlimit-branch=renovate\/docker-images -->/);
  assert.match(out, /- \[ \] <!-- unlimit-branch=renovate\/patch-and-minor -->/, 'a neighbouring box changed');
});

test('tickBody refuses an absent, duplicated or already-ticked box', () => {
  assert.throws(() => dash.tickBody(BODY, 'unlimit-branch=renovate/absent'), (e) => e.code === 'absent');
  const twice = BODY.replace('chore(deps): update ci tooling', 'x\n - [ ] <!-- unpend-branch=renovate/ci-tooling -->again');
  assert.throws(() => dash.tickBody(twice, 'unpend-branch=renovate/ci-tooling'), (e) => e.code === 'ambiguous');
  assert.throws(() => dash.tickBody(BODY, 'rebase-branch=renovate/digest-pins'), (e) => e.code === 'already-ticked');
  // A marker is matched whole: a prefix of another branch name is not a match.
  assert.throws(() => dash.tickBody(BODY, 'unlimit-branch=renovate/docker'), (e) => e.code === 'absent');
});

/** An injected forge: `bodies` are returned by successive reads; writes are recorded. */
function fakeIo(bodies) {
  const reads = [...bodies];
  const io = { writes: [], reads: 0 };
  io.readBody = async () => { io.reads += 1; return reads.length > 1 ? reads.shift() : reads[0]; };
  io.writeBody = async (body) => { io.writes.push(body); };
  return io;
}

test('tickCheckbox re-reads the body before each write and writes once', async () => {
  const io = fakeIo([BODY]);
  const r1 = await dash.tickCheckbox(io, 'renovate/patch-and-minor');
  assert.deepEqual(r1, { status: 'ticked', marker: 'unlimit-branch=renovate/patch-and-minor' });
  assert.equal(io.writes.length, 1);
  const r2 = await dash.tickCheckbox(io, 'renovate/docker-images');
  assert.equal(r2.status, 'ticked');
  assert.equal(io.reads, 2, 'each tick reads the live body first');
});

test('tickCheckbox builds on the latest body, so a concurrent bot rewrite is not clobbered', async () => {
  const rewritten = BODY.replace('## Detected dependencies', '## Detected dependencies\n\nA line the bot added.');
  const io = fakeIo([rewritten]);
  await dash.tickCheckbox(io, 'renovate/ci-tooling');
  assert.match(io.writes[0], /A line the bot added\./);
  assert.equal(io.writes[0].length, rewritten.length);
});

test('a re-run does not double-tick, and nothing to tick is a failure, not a success', async () => {
  const ticked = dash.tickBody(BODY, 'unpend-branch=renovate/ci-tooling');
  const io = fakeIo([ticked]);
  assert.deepEqual(await dash.tickCheckbox(io, 'renovate/ci-tooling'), { status: 'already-ticked', marker: null });
  assert.equal(io.writes.length, 0);
  assert.deepEqual(await dash.tickCheckbox(fakeIo([BODY]), 'renovate/absent'), { status: 'absent', marker: null });
});

test('tickCheckbox with a key ticks only that key\'s box for the branch (feature 117 recovery: rebase-branch=)', async () => {
  const body = `${BODY}\n## Open\n - [ ] <!-- rebase-branch=renovate/docker-images -->open docker images`;
  const io = fakeIo([body]);
  const r = await dash.tickCheckbox(io, 'renovate/docker-images', { key: 'rebase-branch' });
  assert.deepEqual(r, { status: 'ticked', marker: 'rebase-branch=renovate/docker-images' });
  assert.match(io.writes[0], /- \[ \] <!-- unlimit-branch=renovate\/docker-images -->/);
  assert.deepEqual(await dash.tickCheckbox(fakeIo([BODY]), 'renovate/ci-tooling', { key: 'rebase-branch' }), { status: 'absent', marker: null });
});
