// The digest-bump PR (item #1311): one open PR, changing only the digest file, to the index digest the
// registry returns for the run's sha; updated, never duplicated; nothing off main.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DIGEST_PATH, PIN_BRANCH, botGit, main, propose, resolveIndexDigest, rewriteDigestFile, shouldPropose, forgeClient,
} from '../devcontainer-digest-pr.mjs';

const OLD = `sha256:${'1'.repeat(64)}`;
const NEW = `sha256:${'2'.repeat(64)}`;
const SHA = 'abcdef0123456789'.padEnd(40, '0');
const FILE = [
  '# The reviewed dev-container toolchain image (item #1308).',
  '#',
  '# Built from main @ fd43c52b (devcontainer-image, 2026-12-19).',
  OLD,
  '',
].join('\n');

test('only refs/heads/main proposes', () => {
  assert.equal(shouldPropose('refs/heads/main'), true);
  for (const ref of ['refs/heads/renovate/node', 'refs/heads/mainline', 'refs/tags/main', '', undefined]) {
    assert.equal(shouldPropose(ref), false, String(ref));
  }
});

test('rewrite changes only the digest line and the provenance comment', () => {
  const { text, previous } = rewriteDigestFile(FILE, { digest: NEW, sha: SHA, date: '2026-12-21' });
  assert.equal(previous, OLD);
  const a = FILE.split('\n');
  const b = text.split('\n');
  assert.equal(b.length, a.length);
  const changed = a.map((l, i) => (l === b[i] ? null : i)).filter((i) => i !== null);
  assert.deepEqual(changed, [2, 3]);
  assert.equal(b[2], '# Built from main @ abcdef01 (devcontainer-image, 2026-12-21).');
  assert.equal(b[3], NEW);
});

test('rewrite refuses a malformed file or digest', () => {
  assert.throws(() => rewriteDigestFile(`${FILE}${OLD}\n`, { digest: NEW, sha: SHA, date: 'd' }), /exactly one line/);
  assert.throws(() => rewriteDigestFile('# nothing\n', { digest: NEW, sha: SHA, date: 'd' }), /exactly one line/);
  assert.throws(() => rewriteDigestFile(FILE, { digest: 'sha256:abc', sha: SHA, date: 'd' }), /not an index digest/);
});

test('the digest comes from the manifests/<sha> docker-content-digest header, with the index Accept', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return { ok: true, headers: new Map([['docker-content-digest', NEW]]) };
  };
  const d = await resolveIndexDigest({ server: 'https://forge.example/', ns: 'me', tag: SHA, user: 'u', token: 't', fetchImpl });
  assert.equal(d, NEW);
  assert.equal(seen.url, `https://forge.example/v2/me/mcm-devcontainer/manifests/${SHA}`);
  assert.match(seen.init.headers.Accept, /oci\.image\.index/);
  assert.doesNotMatch(seen.url, /api\/v1\/packages/, 'never the packages API (its newest row is the attestation)');
  await assert.rejects(resolveIndexDigest({ server: 's', ns: 'n', tag: SHA, user: 'u', token: 't',
    fetchImpl: async () => ({ ok: true, headers: new Map() }) }), /no index digest/);
  await assert.rejects(resolveIndexDigest({ server: 's', ns: 'n', tag: SHA, user: 'u', token: 't',
    fetchImpl: async () => ({ ok: false, status: 404, headers: new Map() }) }), /404/);
});

test('the open PR is found by head branch and base main, across pages', async () => {
  const pages = [
    Array.from({ length: 50 }, (_, i) => ({ number: i, head: { ref: `x${i}` }, base: { ref: 'main' } })),
    [{ number: 99, head: { ref: PIN_BRANCH }, base: { ref: 'main' } }],
  ];
  const fetchImpl = async (url) => ({ ok: true, json: async () => pages[Number(/page=(\d+)/.exec(url)[1]) - 1] ?? [] });
  const forge = forgeClient({ server: 'https://f', repository: 'o/r', token: 't', fetchImpl });
  assert.equal((await forge.openPullFor(PIN_BRANCH)).number, 99);
});

test('the bot credential is in GIT_CONFIG_* env, resetting the persisted job header, never argv', () => {
  let call;
  const git = botGit({ cwd: '/w', server: 'https://forge.example/', user: 'mcm-renovate', token: 'SECRET',
    run: (cmd, args, opts) => { call = { cmd, args, opts }; return { status: 0, stdout: '' }; } });
  git('push', 'origin', 'HEAD:refs/heads/x');
  assert.doesNotMatch(call.args.join(' '), /SECRET|AUTHORIZATION/i);
  const e = call.opts.env;
  assert.equal(e.GIT_CONFIG_COUNT, '2');
  assert.equal(e.GIT_CONFIG_KEY_0, 'http.https://forge.example/.extraheader');
  assert.equal(e.GIT_CONFIG_VALUE_0, '', 'an empty value resets the header actions/checkout persisted');
  assert.equal(e.GIT_CONFIG_KEY_1, e.GIT_CONFIG_KEY_0);
  assert.equal(e.GIT_CONFIG_VALUE_1, `AUTHORIZATION: basic ${Buffer.from('mcm-renovate:SECRET').toString('base64')}`);
});

// A fake world: a workspace holding the digest file, a git that records calls, a forge with PRs.
function world({ committed = OLD, openPr = null } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'digest-pr-'));
  mkdirSync(join(cwd, '.devcontainer'));
  writeFileSync(join(cwd, DIGEST_PATH), FILE.replace(OLD, committed));
  const gitCalls = [];
  const prs = openPr ? [openPr] : [];
  const forgeCalls = [];
  const forge = {
    openPullFor: async (head) => prs.find((p) => p.head.ref === head) ?? null,
    createPull: async (p) => { forgeCalls.push(['create', p]); const pr = { number: 7, head: { ref: p.head }, ...p }; prs.push(pr); return pr; },
    updatePull: async (n, p) => { forgeCalls.push(['update', n, p]); Object.assign(prs.find((x) => x.number === n), p); return { number: n }; },
  };
  const args = {
    ref: 'refs/heads/main', sha: SHA, server: 'https://f', repository: 'o/r', date: '2026-12-21', cwd,
    resolveDigest: async () => NEW, git: (...a) => { gitCalls.push(a); return ''; }, forge, log: () => {},
  };
  return { cwd, args, gitCalls, forgeCalls, prs, done: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('a main build opens exactly one PR changing only the digest file, as one commit on the newest main', async () => {
  const w = world();
  try {
    const r = await propose(w.args);
    assert.equal(r.outcome, 'created');
    assert.deepEqual(w.forgeCalls.map((c) => c[0]), ['create']);
    assert.equal(w.forgeCalls[0][1].head, PIN_BRANCH);
    assert.match(w.forgeCalls[0][1].body, new RegExp(`to:   \`${NEW}\``));
    assert.match(w.forgeCalls[0][1].body, /A person merges this/);
    const [fetch, checkout, commit, push] = w.gitCalls;
    assert.deepEqual(fetch.slice(0, 3), ['fetch', '--quiet', 'origin']);
    assert.deepEqual(checkout, ['checkout', '--quiet', '-B', PIN_BRANCH, 'refs/remotes/origin/main']);
    assert.deepEqual(commit.slice(-2), ['--', DIGEST_PATH], 'the commit is restricted to the digest file');
    assert.deepEqual(push, ['push', '--quiet', '--force', 'origin', `HEAD:refs/heads/${PIN_BRANCH}`]);
    assert.equal(readFileSync(join(w.cwd, DIGEST_PATH), 'utf8').trim().split('\n').pop(), NEW);
  } finally { w.done(); }
});

test('a later build updates the open PR instead of opening a second', async () => {
  const w = world({ openPr: { number: 5, head: { ref: PIN_BRANCH }, title: 'old', body: `to:   \`sha256:${'3'.repeat(64)}\`` } });
  try {
    const r = await propose(w.args);
    assert.equal(r.outcome, 'updated');
    assert.deepEqual(w.forgeCalls.map((c) => c.slice(0, 2)), [['update', 5]]);
    assert.ok(w.gitCalls.some((c) => c[0] === 'push'));
  } finally { w.done(); }
});

test('a rerun that resolves the digest already proposed changes nothing', async () => {
  const w = world({ openPr: { number: 5, head: { ref: PIN_BRANCH }, title: 't', body: `- to:   \`${NEW}\`` } });
  try {
    assert.equal((await propose(w.args)).outcome, 'unchanged');
    assert.deepEqual(w.forgeCalls, []);
    assert.ok(!w.gitCalls.some((c) => c[0] === 'push' || c[0] === 'commit'));
  } finally { w.done(); }
});

test('a build whose digest main already pins proposes nothing', async () => {
  const w = world({ committed: NEW });
  try {
    assert.equal((await propose(w.args)).outcome, 'current');
    assert.deepEqual(w.forgeCalls, []);
    assert.ok(!w.gitCalls.some((c) => c[0] === 'push'));
  } finally { w.done(); }
});

test('a run on any other branch touches nothing: no registry, no git, no forge', async () => {
  const w = world();
  const boom = () => { throw new Error('must not be called'); };
  try {
    const r = await propose({ ...w.args, ref: 'refs/heads/renovate/node', resolveDigest: boom, git: boom,
      forge: { openPullFor: boom, createPull: boom, updatePull: boom } });
    assert.equal(r.outcome, 'skipped');
    assert.equal(await main([], { GITHUB_REF: 'refs/heads/feature' }), 0, 'the CLI exits 0 off main with no credential');
  } finally { w.done(); }
});

test('on main, a missing credential fails loudly rather than skipping', async () => {
  assert.equal(await main([], { GITHUB_REF: 'refs/heads/main', GITHUB_SHA: SHA }), 1);
});

test('nothing in the module merges a pull request', () => {
  const src = readFileSync(new URL('../devcontainer-digest-pr.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\/merge\b|merge_when_checks_succeed|automerge['"]?\s*:/i);
});
