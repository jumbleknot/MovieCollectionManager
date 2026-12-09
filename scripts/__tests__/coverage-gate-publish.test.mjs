// Feature 114 (T052) — the coverage check's PR comment, its verdict package, and the merge lookup.
//
// contracts/coverage-check.md "PR comment" and "Proposal outcomes on merge". The forge is an injected
// `request` (as in feature-outcomes.test.mjs): every call is recorded, and the responses are scripted.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MARKER, commentBody, mergedVerdict, publishVerdict, upsertComment } from '../lib/coverage/publish.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = join(REPO_ROOT, 'scripts', 'coverage-gate.mjs');
const REPO = '/repos/o/mcm';

const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

/** A scripted forge: `routes` maps "METHOD path" to a response or a function of the body; unlisted → 404. */
function forge(routes = {}) {
  const calls = [];
  const call = async (path, opts = {}) => {
    const key = `${opts.method ?? 'GET'} ${path}`;
    calls.push({ key, body: opts.body });
    const r = routes[key];
    if (r === undefined) {
      const e = new Error(`${key}: HTTP 404`);
      e.status = 404;
      throw e;
    }
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(opts.body) : r;
  };
  return { call, calls };
}

const verdict = (over = {}) => ({
  sha: 'abc1234def',
  base: 'origin/main',
  result: 'fail',
  projects: [
    {
      name: 'movie-mcp',
      judged: 'both',
      gated: { all: 61.5, nonShell: null, shell: null, byTier: { unit: 50, integration: 30 } },
      floors: { floor: 60 },
      failures: [{ gate: 'changed-lines', message: 'movie-mcp changed lines (non-shell): 1 of 3 covered (33%) — bar 80%.' }],
      informational: [],
      changedLines: {
        nonShell: { covered: 1, total: 3, bar: 80, pass: false },
        uncovered: [
          { file: 'mcp-servers/movie-mcp/src/server.py', line: 4 },
          { file: 'mcp-servers/movie-mcp/src/server.py', line: 5 },
        ],
      },
    },
    {
      name: 'mcm-app',
      judged: 'floor-only',
      gated: { all: 70, nonShell: 72, shell: 40, byTier: { unit: 60, integration: 30 } },
      floors: { nonShell: 66, shell: 30 },
      failures: [],
      raiseDue: ['mcm-app: gated 72% ≥ floor 66% + 2 — raise due at close-out (to 72).'],
      informational: [
        { label: 'informational', tier: 'e2e-web-gate', state: 'measured', figure: { nonShell: 40, shell: 50 }, combined: { nonShell: 75, shell: 55 }, flaky: 0 },
      ],
    },
    {
      name: 'movie-assistant',
      judged: 'not-affected',
      gated: { all: null, byTier: {} },
      floors: { floor: null },
      failures: [],
      informational: [{ label: 'informational', tier: 'integration-live', state: 'not-measured', reason: 'job skipped' }],
    },
  ],
  policyErrors: [],
  ...over,
});

test('comment: verdict line, a row per project, informational rows, uncovered lines, then the marker', () => {
  const body = commentBody(verdict());
  assert.match(body, /^### Coverage: \*\*fail\*\*/m);
  assert.match(body, /\| movie-mcp \|[^\n]*61\.5%[^\n]*unit 50%[^\n]*integration 30%[^\n]*60%/);
  assert.match(body, /\| mcm-app \|[^\n]*72%[^\n]*40%[^\n]*raise due/);
  assert.match(body, /Informational \(no gate, no target\)/);
  assert.match(body, /mcm-app[^\n]*e2e-web-gate[^\n]*40%[^\n]*combined[^\n]*75%/);
  assert.match(body, /movie-assistant[^\n]*integration-live[^\n]*not measured: job skipped/);
  assert.match(body, /mcp-servers\/movie-mcp\/src\/server\.py:4/);
  assert.match(body, /75%/, 'the aspiration is shown as a reference');
  assert.ok(body.trimEnd().endsWith(MARKER));
});

test('comment: uncovered lines are capped at 50 per project, with a count of the rest', () => {
  const v = verdict();
  v.projects[0].changedLines.uncovered = Array.from({ length: 73 }, (_, i) => ({ file: 'mcp-servers/movie-mcp/src/x.py', line: i + 1 }));
  const body = commentBody(v);
  assert.match(body, /x\.py:50\b/);
  assert.doesNotMatch(body, /x\.py:51\b/);
  assert.match(body, /…and 23 more/);
});

test('comment: the text is redacted for publication', () => {
  const v = verdict();
  v.projects[0].failures[0].message = 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789 leaked';
  assert.doesNotMatch(commentBody(v), /ghp_abcdefghijklmnopqrstuvwxyz0123456789/);
});

test('--comment creates one comment, and a second run edits it in place', async () => {
  const f1 = forge({ [`GET ${REPO}/issues/7/comments?limit=50&page=1`]: [{ id: 1, body: 'unrelated' }], [`POST ${REPO}/issues/7/comments`]: {} });
  assert.equal(await upsertComment({ call: f1.call, repoPath: REPO, pr: 7, body: `x\n${MARKER}` }), 'created');
  assert.deepEqual(f1.calls.map((c) => c.key), [`GET ${REPO}/issues/7/comments?limit=50&page=1`, `POST ${REPO}/issues/7/comments`]);

  const f2 = forge({
    [`GET ${REPO}/issues/7/comments?limit=50&page=1`]: [{ id: 1, body: 'unrelated' }, { id: 9, body: `old\n${MARKER}` }],
    [`PATCH ${REPO}/issues/comments/9`]: {},
  });
  assert.equal(await upsertComment({ call: f2.call, repoPath: REPO, pr: 7, body: `new\n${MARKER}` }), 'edited');
  assert.equal(f2.calls.at(-1).key, `PATCH ${REPO}/issues/comments/9`);
  assert.equal(f2.calls.at(-1).body.body, `new\n${MARKER}`);
});

test('upsertComment stops when the forge ignores ?page (Forgejo returns every comment on each page)', async () => {
  const sixty = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, body: 'unrelated' }));
  const routes = { [`POST ${REPO}/issues/7/comments`]: {} };
  for (let p = 1; p <= 20; p++) routes[`GET ${REPO}/issues/7/comments?limit=50&page=${p}`] = sixty;
  const f = forge(routes);
  assert.equal(await upsertComment({ call: f.call, repoPath: REPO, pr: 7, body: `x\n${MARKER}` }), 'created');
  assert.equal(f.calls.filter((c) => c.key.startsWith('GET')).length, 2, 'a repeated page ends the scan');
});

test('--publish PUTs coverage-verdict.json under packages/<owner>/generic/mcm-coverage/<sha>/', async () => {
  const f = forge({ 'PUT /o/generic/mcm-coverage/abc1234def/coverage-verdict.json': '' });
  await publishVerdict({ raw: f.call, owner: 'o', repo: 'mcm', sha: 'abc1234def', text: '{"result":"pass"}' });
  assert.deepEqual(f.calls.map((c) => c.key), ['PUT /o/generic/mcm-coverage/abc1234def/coverage-verdict.json']);
  assert.equal(f.calls[0].body, '{"result":"pass"}');
});

test('--publish replaces an existing version (a re-run of the same commit) rather than failing on 409', async () => {
  let puts = 0;
  const conflict = Object.assign(new Error('409'), { status: 409 });
  const path = '/o/generic/mcm-coverage/abc1234def/coverage-verdict.json';
  const f = forge({
    [`PUT ${path}`]: () => {
      puts += 1;
      if (puts === 1) throw conflict;
      return '';
    },
    [`DELETE ${path}`]: '',
  });
  await publishVerdict({ raw: f.call, owner: 'o', repo: 'mcm', sha: 'abc1234def', text: '{}' });
  assert.deepEqual(f.calls.map((c) => c.key), [`PUT ${path}`, `DELETE ${path}`, `PUT ${path}`]);
});

test('--from-merge finds the merged PR and downloads its head commit’s verdict', async () => {
  const api = forge({
    [`GET ${REPO}/commits/m3rge/pull`]: { number: 7, title: 't', head: { ref: 'feat', sha: 'h3ad' } },
    [`GET ${REPO}/pulls/7`]: { number: 7, head: { sha: 'h3ad' } },
  });
  const raw = forge({ 'GET /o/generic/mcm-coverage/h3ad/coverage-verdict.json': '{"result":"pass","sha":"h3ad"}' });
  const r = await mergedVerdict({ call: api.call, raw: raw.call, git: () => '', repoPath: REPO, owner: 'o', repo: 'mcm', sha: 'm3rge' });
  assert.equal(r.pr, 7);
  assert.equal(r.head, 'h3ad');
  assert.deepEqual(JSON.parse(r.text), { result: 'pass', sha: 'h3ad' });
});

test('--from-merge on a commit that is not a PR merge is a skip with a reason, not an error', async () => {
  const api = forge({});
  const r = await mergedVerdict({ call: api.call, raw: forge().call, git: () => 'chore: direct push', repoPath: REPO, owner: 'o', repo: 'mcm', sha: 'd1rect' });
  assert.ok(r.skip);
  assert.match(r.skip, /not a pull-request merge/);
});

test('--from-merge when the head’s verdict was never published is a skip naming the head', async () => {
  const api = forge({ [`GET ${REPO}/commits/m3rge/pull`]: { number: 7, title: 't', head: { ref: 'feat' } }, [`GET ${REPO}/pulls/7`]: { head: { sha: 'h3ad' } } });
  const r = await mergedVerdict({ call: api.call, raw: forge().call, git: () => '', repoPath: REPO, owner: 'o', repo: 'mcm', sha: 'm3rge' });
  assert.match(r.skip, /no coverage verdict published for h3ad/);
});

// ── The CLI: reporting never changes the exit code ───────────────────────────────────────────────

function results() {
  const root = mkdtempSync(join(tmpdir(), 'coverage-publish-'));
  dirs.push(root);
  const dir = join(root, 'coverage-affected', 'movie-mcp', 'unit');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ project: 'movie-mcp', tier: 'unit', outcome: 'passed', tool: 'fixture', source: 'in-process' }));
  writeFileSync(join(dir, 'lcov.info'), 'SF:mcp-servers/movie-mcp/src/server.py\nDA:1,1\nend_of_record\n');
  writeFileSync(join(root, 'pr.diff'), '');
  return root;
}

const noTokens = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !['GITHUB_TOKEN', 'CI_DIGEST_TOKEN'].includes(k)));

test('CLI: --comment and --publish with no usable token print one warning each and keep the gate’s exit code', () => {
  const root = results();
  const policy = join(REPO_ROOT, 'scripts', 'coverage-policy.json');
  const args = ['--results', root, '--base', 'HEAD', '--diff-file', join(root, 'pr.diff'), '--floors=report', '--base-policy-file', policy, '--out', root];
  const plain = spawnSync(process.execPath, [GATE, ...args], { cwd: REPO_ROOT, encoding: 'utf8', env: noTokens() });
  const r = spawnSync(process.execPath, [GATE, ...args, '--comment', '--pr', '7', '--publish', '--sha', 'abc1234def'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: noTokens(),
  });
  assert.notEqual(r.status, 2, r.stderr);
  assert.equal(r.status, plain.status, r.stdout + r.stderr);
  assert.equal((r.stdout.match(/^coverage-gate: warning: .*comment/gm) ?? []).length, 1, r.stdout);
  assert.equal((r.stdout.match(/^coverage-gate: warning: .*publish/gm) ?? []).length, 1, r.stdout);
  assert.equal(JSON.parse(readFileSync(join(root, 'coverage-verdict.json'), 'utf8')).sha, 'abc1234def');
});

test('CLI: --comment without --pr is a usage error (exit 2)', () => {
  const root = results();
  const r = spawnSync(process.execPath, [GATE, '--results', root, '--base', 'HEAD', '--comment'], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('CLI: --from-merge without --sha or --out is a usage error (exit 2)', () => {
  const r = spawnSync(process.execPath, [GATE, '--from-merge', '--out', tmpdir()], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(r.status, 2);
});
