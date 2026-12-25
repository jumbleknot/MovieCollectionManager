// Item #1072: open, merge and dispatch through a script instead of a hand-typed credential recipe.
//
// THE INCIDENT THIS PINS (2026-11-19, merging PR #1070). A session re-typed `git credential fill`
// with `protocol=https` hard-coded. Origin is `http://`, and the forge on :3000 speaks only HTTP. The
// helper returned an empty password, the host's GCM reported a TLS handshake failure, and the
// session told the operator their credential helper was broken. The scheme it had typed was the
// actual fault. These tests make sure the scheme is always READ from origin, and that an empty
// password fails right away, naming what was asked for, instead of turning into a 401 three calls later.
//
// Pure-function tests: no network, no git, no forge. Every side effect is injected.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseOrigin,
  credentialQuery,
  forgeWriteToken,
  ForgeCredentialError,
} from '../lib/forge-credential.mjs';
import { resolveCommand, cmdMerge, cmdOpen, ForgePrError, USAGE } from '../forge-pr.mjs';
import { usageNamesEveryFlag, ArgvError } from '../lib/argv-contract.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

// ── the shared credential module ─────────────────────────────────────────────────────────────────

test('(#1072) parseOrigin reads scheme and host from an http:// origin, and never assumes https', () => {
  const o = parseOrigin('http://forge.example:3000/jumbleknot/mcm.git');
  assert.equal(o.scheme, 'http');
  assert.equal(o.host, 'forge.example:3000');
  assert.equal(o.apiBase, 'http://forge.example:3000/api/v1');
  assert.equal(o.owner, 'jumbleknot');
  assert.equal(o.repo, 'mcm');
  assert.match(credentialQuery(o), /^protocol=http\nhost=forge\.example:3000\n\n$/);
});

test('(#1072) parseOrigin reads an https:// origin as https', () => {
  const o = parseOrigin('https://git.example.org/owner/repo');
  assert.equal(o.scheme, 'https');
  assert.equal(o.host, 'git.example.org');
  assert.equal(o.apiBase, 'https://git.example.org/api/v1');
  assert.match(credentialQuery(o), /^protocol=https\nhost=git\.example\.org\n\n$/);
});

test('(#1072) parseOrigin drops embedded userinfo from the host it asks the helper about', () => {
  const o = parseOrigin('http://someone@forge.example:3000/owner/repo.git');
  assert.equal(o.host, 'forge.example:3000');
  assert.doesNotMatch(o.apiBase, /someone/);
});

test('(#1072) parseOrigin refuses an origin it cannot use rather than guessing a scheme', () => {
  for (const bad of ['git@forge.example:owner/repo.git', 'ssh://git@forge/owner/repo', 'forge/owner/repo', '']) {
    assert.throws(() => parseOrigin(bad), ForgeCredentialError, `accepted ${JSON.stringify(bad)}`);
  }
});

test('(#1072) forgeWriteToken returns the password the helper gives for the origin scheme', () => {
  const asked = [];
  const tok = forgeWriteToken({
    origin: 'http://forge.example:3000/owner/repo.git',
    fill: (input) => { asked.push(input); return 'protocol=http\nhost=forge.example:3000\nusername=u\npassword=s3cret\n'; },
  });
  assert.equal(tok, 's3cret');
  assert.deepEqual(asked, ['protocol=http\nhost=forge.example:3000\n\n']);
});

test('(#1072) an EMPTY password fails right away, naming the scheme and host it asked for', () => {
  for (const reply of ['', 'protocol=http\nhost=forge.example:3000\n', 'username=u\npassword=\n']) {
    assert.throws(
      () => forgeWriteToken({ origin: 'http://forge.example:3000/owner/repo.git', fill: () => reply }),
      (err) =>
        err instanceof ForgeCredentialError &&
        /protocol=http/.test(err.message) &&
        /forge\.example:3000/.test(err.message),
      `reply ${JSON.stringify(reply)} must fail naming protocol=http and the host`,
    );
  }
});

test('(#1072) a helper that EXITS non-zero is reported the same way, never as an empty token', () => {
  assert.throws(
    () => forgeWriteToken({
      origin: 'https://git.example.org/owner/repo',
      fill: () => { throw new Error('fatal: could not read Username: terminal prompts disabled'); },
    }),
    (err) => err instanceof ForgeCredentialError && /protocol=https/.test(err.message) && /git\.example\.org/.test(err.message),
  );
});

// ── argv: an unknown or mistyped flag never reaches a merge ─────────────────────────────────────

test('(#1072) an unknown or mistyped flag is REJECTED, so a typo never falls through to a merge', () => {
  for (const argv of [
    ['merge', '7', '--expect-head', SHA, '--force'],
    ['merge', '7', '--expect_head', SHA],
    ['merge', '7', '--expecthead', SHA],
    ['merge', '7', '-expect-head', SHA],
    ['open', '--head', 'b', '--title', 't', '--body-file', 'f', '--draft'],
  ]) {
    assert.throws(() => resolveCommand(argv), /unrecognised/, `accepted ${argv.join(' ')}`);
  }
});

test('(#1072) merge without --expect-head, or with a short sha, is refused before anything runs', () => {
  assert.throws(() => resolveCommand(['merge', '7']), /--expect-head/);
  assert.throws(() => resolveCommand(['merge', '7', '--expect-head', 'abc1234']), /40-hex|full/);
  assert.throws(() => resolveCommand(['merge', 'seven', '--expect-head', SHA]), /PR number/);
});

test('(#1072) --help and a bare invocation answer with usage and never act', () => {
  for (const argv of [[], ['--help'], ['-h'], ['merge', '--help'], ['open', '-h']]) {
    assert.equal(resolveCommand(argv).command, 'help', argv.join(' '));
  }
});

test('(#1072) the CONTROL: every documented invocation parses', () => {
  assert.deepEqual(resolveCommand(['merge', '7', '--expect-head', SHA]), { command: 'merge', pr: 7, expectHead: SHA });
  const open = resolveCommand(['open', '--head', 'feat/x', '--title', 'T', '--body-file', '/tmp/b.md']);
  assert.equal(open.command, 'open');
  assert.equal(open.head, 'feat/x');
  assert.equal(open.base, 'main');
  const d = resolveCommand(['dispatch', 'app-ci.yml', '--ref', 'feat/x', '--input', 'provider=anthropic']);
  assert.deepEqual(d, { command: 'dispatch', workflow: 'app-ci.yml', ref: 'feat/x', inputs: { provider: 'anthropic' } });
});

test('dispatch takes several --input pairs (renovate.yml needs dryRun AND catchUp), but never the same key twice', () => {
  const d = resolveCommand(['dispatch', 'renovate.yml', '--ref', 'main', '--input', 'dryRun=false', '--input=catchUp=true']);
  assert.deepEqual(d.inputs, { dryRun: 'false', catchUp: 'true' });
  // A repeated key would silently keep one value and drop the other: refused, as a repeat was before.
  assert.throws(() => resolveCommand(['dispatch', 'renovate.yml', '--ref', 'main', '--input', 'dryRun=false', '--input', 'dryRun=true']), /dryRun.*more than once/);
  assert.throws(() => resolveCommand(['dispatch', 'renovate.yml', '--ref', 'main', '--input']), ArgvError);
  assert.throws(() => resolveCommand(['dispatch', 'renovate.yml', '--ref', 'main', '--input', 'novalue']), /<key>=<value>/);
});

test('(#1072) the usage text names every flag the parser accepts', () => {
  assert.deepEqual(usageNamesEveryFlag(USAGE, ['--head', '--base', '--title', '--body-file', '--expect-head', '--ref', '--input']), []);
});

// ── merge: three independent conditions, each refused on its own ────────────────────────────────

/** A fake forge for merge. `pull` is what GET /pulls/N answers; `merged` is set by the POST. */
function fakeForge({ pull, mergeStatus = 200, after = { merged: true, merge_commit_sha: 'c'.repeat(40) } }) {
  const calls = [];
  return {
    calls,
    async request(method, path, body) {
      calls.push({ method, path, body });
      if (method === 'GET' && /\/pulls\/\d+$/.test(path)) {
        const merged = calls.some((c) => c.method === 'POST');
        return { status: 200, data: merged ? { ...pull, ...after } : pull };
      }
      if (method === 'POST' && /\/pulls\/\d+\/merge$/.test(path)) return { status: mergeStatus, data: null };
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
}

const OPEN_PULL = { number: 7, state: 'open', mergeable: true, merged: false, head: { sha: SHA, ref: 'feat/x' } };

test('(#1072) merge is REFUSED when the PR head is not --expect-head, and nothing is posted', async () => {
  const forge = fakeForge({ pull: { ...OPEN_PULL, head: { sha: OTHER, ref: 'feat/x' } } });
  let ciRan = false;
  await assert.rejects(
    cmdMerge({ pr: 7, expectHead: SHA }, { forge, ciStatus: () => { ciRan = true; return 0; }, log: () => {} }),
    (err) => err instanceof ForgePrError && /head/.test(err.message) && err.message.includes(OTHER),
  );
  assert.equal(forge.calls.filter((c) => c.method === 'POST').length, 0, 'a mismatched head must never be merged');
  assert.equal(ciRan, false, 'no point asking CI about a sha we are not going to merge');
});

test('(#1072) merge is REFUSED when ci-status does not report mergeable for that head', async () => {
  for (const code of [1, 2, 3, 4]) {
    const forge = fakeForge({ pull: OPEN_PULL });
    const asked = [];
    await assert.rejects(
      cmdMerge({ pr: 7, expectHead: SHA }, { forge, ciStatus: (sha) => { asked.push(sha); return code; }, log: () => {} }),
      (err) => err instanceof ForgePrError && /ci-status/.test(err.message),
      `ci-status exit ${code} must refuse the merge`,
    );
    assert.deepEqual(asked, [SHA], 'ci-status must be asked about the EXPECTED head');
    assert.equal(forge.calls.filter((c) => c.method === 'POST').length, 0);
  }
});

test('(#1072) merge is REFUSED when the forge says the PR is not mergeable', async () => {
  for (const pull of [{ ...OPEN_PULL, mergeable: false }, { ...OPEN_PULL, state: 'closed' }, { ...OPEN_PULL, merged: true }]) {
    const forge = fakeForge({ pull });
    await assert.rejects(
      cmdMerge({ pr: 7, expectHead: SHA }, { forge, ciStatus: () => 0, log: () => {} }),
      ForgePrError,
    );
    assert.equal(forge.calls.filter((c) => c.method === 'POST').length, 0);
  }
});

test('(#1072) merge is REFUSED for a detached (AGit) head even when everything else is green', async () => {
  const forge = fakeForge({ pull: { ...OPEN_PULL, head: { sha: SHA, ref: 'refs/pull/7/head' } } });
  await assert.rejects(cmdMerge({ pr: 7, expectHead: SHA }, { forge, ciStatus: () => 0, log: () => {} }), /AGit|branch/);
});

test('(#1072) the CONTROL: all three hold → one merge POST with the pinned head, and the merge sha printed', async () => {
  const forge = fakeForge({ pull: OPEN_PULL });
  const out = [];
  const res = await cmdMerge({ pr: 7, expectHead: SHA }, { forge, ciStatus: () => 0, log: (l) => out.push(l) });
  const posts = forge.calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].body, { Do: 'merge', delete_branch_after_merge: true, head_commit_id: SHA });
  assert.equal(res.mergeCommit, 'c'.repeat(40));
  assert.ok(out.join('\n').includes('c'.repeat(40)));
});

test('(#1072) a merge POST the forge rejects is an error, never a reported success', async () => {
  const forge = fakeForge({ pull: OPEN_PULL, mergeStatus: 409 });
  await assert.rejects(cmdMerge({ pr: 7, expectHead: SHA }, { forge, ciStatus: () => 0, log: () => {} }), /409/);
});

// ── open: the head must be a real branch ─────────────────────────────────────────────────────────

test('(#1072) open refuses a head that is not a branch on the forge, and points at git push', async () => {
  const forge = {
    calls: [],
    async request(method, path) {
      this.calls.push({ method, path });
      if (method === 'GET' && path.includes('/branches/')) return { status: 404, data: null };
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
  await assert.rejects(
    cmdOpen({ head: 'feat/x', base: 'main', title: 'T', body: 'B' }, { forge, log: () => {} }),
    /git push origin HEAD:feat\/x/,
  );
  assert.equal(forge.calls.filter((c) => c.method === 'POST').length, 0);
});

test('(#1072) open refuses an AGit-shaped head outright', async () => {
  await assert.rejects(
    cmdOpen({ head: 'refs/for/main', base: 'main', title: 'T', body: 'B' }, { forge: { request: async () => { throw new Error('no'); } }, log: () => {} }),
    /AGit|branch/,
  );
});

test('(#1072) open: the CONTROL — an existing branch gets a PR, and its number and URL are printed', async () => {
  const forge = {
    calls: [],
    async request(method, path, body) {
      this.calls.push({ method, path, body });
      if (method === 'GET') return { status: 200, data: { name: 'feat/x' } };
      return { status: 201, data: { number: 1099, html_url: 'http://forge/o/r/pulls/1099' } };
    },
  };
  const out = [];
  const res = await cmdOpen({ head: 'feat/x', base: 'main', title: 'T', body: 'B' }, { forge, log: (l) => out.push(l) });
  assert.equal(res.number, 1099);
  assert.deepEqual(forge.calls.at(-1).body, { head: 'feat/x', base: 'main', title: 'T', body: 'B' });
  assert.match(out.join('\n'), /1099/);
  assert.match(out.join('\n'), /pulls\/1099/);
});

// ── Feature 108 (FR-016b; contracts/feature-merged.md "[Full Feature] is only opened when every task is done") ──────
//
// A merged `[Full Feature]` PR closes the proposal, so open refuses that title while the branch's spec still has an
// unchecked task. Two kinds of unchecked task are allowed, because they cannot be done before the PR exists: the task
// that opens the PR (`**Open the PR**`) and any `(after merge)` task. Read from the local working tree, before any call.

import { mkdtempSync as mkdtemp108, mkdirSync as mkdir108, writeFileSync as write108, rmSync as rm108 } from 'node:fs';
import { tmpdir as tmpdir108 } from 'node:os';
import { join as join108 } from 'node:path';

function specTree(tasks, { folder = '108-proposal-intake' } = {}) {
  const root = mkdtemp108(join108(tmpdir108(), 'forge-pr-full-'));
  mkdir108(join108(root, 'specs', folder), { recursive: true });
  write108(join108(root, 'specs', folder, 'spec.md'), '# spec\n');
  if (tasks !== null) write108(join108(root, 'specs', folder, 'tasks.md'), tasks);
  return { root, cleanup: () => rm108(root, { recursive: true, force: true }) };
}
const openForge = () => ({
  calls: [],
  async request(method, path, body) {
    this.calls.push({ method, path, body });
    if (method === 'GET') return { status: 200, data: { name: 'x' } };
    return { status: 201, data: { number: 1200, html_url: 'http://forge/o/r/pulls/1200' } };
  },
});
const TASKS = (lines) => `# Tasks\n\n## Phase 1\n\n${lines.join('\n')}\n`;
const fullOpen = (root, forge, title = 'feat(ci): suite outcomes [Full Feature]', head = '108-proposal-intake-outcomes') =>
  cmdOpen({ head, base: 'main', title, body: 'B' }, { forge, log: () => {}, root });

test('Full Feature: refused with the first unchecked task named, and nothing POSTed', async () => {
  const t = specTree(TASKS(['- [x] T001 Done', '- [ ] T002 [P] [US1] Not done yet', '- [ ] T003 Also not done']));
  try {
    const forge = openForge();
    await assert.rejects(fullOpen(t.root, forge), (e) => e instanceof ForgePrError && /T002 \[P\] \[US1\] Not done yet/.test(e.message) && /\[Full Feature\]/.test(e.message));
    assert.equal(forge.calls.length, 0, 'refused before any forge call');
  } finally { t.cleanup(); }
});

// FR-010 (feature 110): the marker matches in any letter case, so a lower-case title is held to the same rule.
test('Full Feature: a lower-case [full feature] title is refused while a task is open, as [Full Feature] is', async () => {
  const t = specTree(TASKS(['- [x] T001 Done', '- [ ] T002 Not done yet']));
  try {
    const forge = openForge();
    await assert.rejects(fullOpen(t.root, forge, 'feat(ci): suite outcomes [full feature]  '), (e) => e instanceof ForgePrError && /T002 Not done yet/.test(e.message));
    assert.equal(forge.calls.length, 0, 'refused before any forge call');
  } finally { t.cleanup(); }
});

test('Full Feature: allowed when every task is [x] (either case)', async () => {
  const t = specTree(TASKS(['- [x] T001 Done', '- [X] T002 Done too']));
  try {
    const forge = openForge();
    assert.equal((await fullOpen(t.root, forge)).number, 1200);
  } finally { t.cleanup(); }
});

test('Full Feature: allowed when the only unchecked tasks are the **Open the PR** task and (after merge) tasks', async () => {
  const t = specTree(TASKS([
    '- [x] T001 Done',
    '- [ ] T080 **Open the PR** (PR B): commit, push, open it',
    '- [ ] T081 (after merge) After PR B merges, hand over',
    '- [ ] T082 [P] Clean up worktrees (after merge)',
  ]));
  try {
    assert.equal((await fullOpen(t.root, openForge())).number, 1200);
  } finally { t.cleanup(); }
});

test('Full Feature: an "Open the PR" task WITHOUT the bold marker is not exempt', async () => {
  const t = specTree(TASKS(['- [ ] T080 Open the PR (PR B)']));
  try {
    await assert.rejects(fullOpen(t.root, openForge()), /T080 Open the PR/);
  } finally { t.cleanup(); }
});

test('[Partial Feature], no suffix, and a branch with no spec are not checked', async () => {
  const t = specTree(TASKS(['- [ ] T002 Not done']));
  try {
    assert.equal((await fullOpen(t.root, openForge(), 'feat: x [Partial Feature]')).number, 1200);
    assert.equal((await fullOpen(t.root, openForge(), 'feat: x')).number, 1200);
    assert.equal((await fullOpen(t.root, openForge(), 'feat: x [Full Feature]', 'chore/1129-security-cadence')).number, 1200);
    assert.equal((await fullOpen(t.root, openForge(), 'feat: x [Full Feature]', '109-no-such-spec')).number, 1200);
  } finally { t.cleanup(); }
});

test('Full Feature: a spec folder with no tasks.md is refused (there is nothing to prove the feature complete)', async () => {
  const t = specTree(null);
  try {
    await assert.rejects(fullOpen(t.root, openForge()), /no tasks\.md/);
  } finally { t.cleanup(); }
});
