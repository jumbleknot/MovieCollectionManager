// Feature 121 (item #1313) — the digest recorder, with injected registry and forge.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACCEPTED_FLAGS, RECORD_BRANCH, USAGE, forgeClient, record, registryClient, resolveCommand, restamp, restampText, updateRecord, validateRecord, writeRefOutput, RUNS_PATH,
} from '../digest-recorder.mjs';
import { usageNamesEveryFlag } from '../lib/argv-contract.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BOT = JSON.parse(readFileSync(resolve(REPO_ROOT, '.forgejo/dependency-automerge-policy.json'), 'utf8')).accounts.dependencyBot;
const d = (c) => `sha256:${c.repeat(64)}`;
const NOW = new Date('2026-12-21T03:00:10.900Z');
const IMAGE = 'docker.io/library/node:26-bookworm';
const PATH = 'records/docker.io/library/node/26-bookworm.json';
const pin = (over = {}) => ({
  path: 'Dockerfile', line: 1, registry: 'docker.io', repository: 'library/node', tag: '26-bookworm', image: IMAGE, digest: d('a'), stamp: null, ...over,
});
const entry = (c, stamp, over = {}) => {
  const iso = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12)}Z`;
  return { version: stamp, digest: d(c), releaseTimestamp: iso, pushedAt: null, firstSeenAt: iso, source: 'registry', ...over };
};
const allServed = async () => true;

/** A forge holding `files` on the data branch; `commits` are the newest commits' author logins. */
function fakeForge({ files = {}, head = 'h1', authors = [BOT], commitError = null, written = 'c2' } = {}) {
  const calls = { commits: [], seeded: 0 };
  return {
    calls,
    head: async () => (calls.seeded && head === null ? 'seeded' : head),
    recentAuthors: async () => authors,
    readFile: async (path) => (files[path] ? { text: files[path], sha: `blob-${path}` } : null),
    commit: async (c) => {
      if (commitError) throw commitError;
      calls.commits.push(c);
      return written ? { commit: { sha: written } } : {};
    },
    seed: async () => { calls.seeded++; },
  };
}
const fakeRegistry = (tags, served = allServed) => ({
  resolveTag: async (p) => {
    const hit = tags[p.image];
    if (!hit) throw new Error('GET manifests → 503');
    return hit;
  },
  isServed: async (p, digest) => served(digest),
});
const run = (over) => {
  const lines = [];
  const refs = [];
  return record({ bot: BOT, now: NOW, log: (l) => lines.push(l), setRef: (r) => refs.push(r), ...over }).then((code) => ({ code, lines, refs }));
};

describe('the record model', () => {
  test('a new digest is appended with version = max(push, first-seen), and the file names the normalised image', async () => {
    const next = await updateRecord(null, { image: IMAGE, pins: [pin()], current: { digest: d('b'), pushedAt: '2026-12-19T17:39:41.654404Z' }, isServed: allServed, now: NOW });
    assert.equal(next.image, IMAGE);
    assert.deepEqual(next.history, [{
      version: '20261221030010', digest: d('b'), releaseTimestamp: '2026-12-21T03:00:10Z',
      pushedAt: '2026-12-19T17:39:41.654404Z', firstSeenAt: '2026-12-21T03:00:10Z', source: 'registry',
    }]);
    assert.deepEqual(next.releases, next.history);
    assert.deepEqual(validateRecord(next), []);
  });

  test('a push time later than first-seen wins (a digest is never treated as older than either proves)', async () => {
    const next = await updateRecord(null, { image: IMAGE, pins: [], current: { digest: d('b'), pushedAt: '2026-12-21T04:00:00Z' }, isServed: allServed, now: NOW });
    assert.equal(next.history[0].version, '20261221040000');
    assert.equal(next.history[0].releaseTimestamp, '2026-12-21T04:00:00Z');
  });

  test('an existing entry is never changed, removed or duplicated, including a rollback re-push', async () => {
    const before = { image: IMAGE, history: [entry('a', '20261201000000'), entry('b', '20261210000000')], releases: [] };
    const frozen = structuredClone(before.history);
    const next = await updateRecord(before, { image: IMAGE, pins: [pin()], current: { digest: d('a'), pushedAt: '2026-12-21T01:00:00Z' }, isServed: allServed, now: NOW });
    assert.deepEqual(next.history, frozen);
    assert.deepEqual(before.history, frozen, 'the input is not mutated');
  });

  test('a served pin whose digest is not recorded gets one config-created entry carrying its stamp', async () => {
    const pins = [pin({ stamp: '20261201101112' }), pin({ line: 9, stamp: '20261201101112' })];
    const next = await updateRecord(null, { image: IMAGE, pins, current: { digest: d('b'), pushedAt: null }, isServed: allServed, now: NOW });
    assert.deepEqual(next.history.map((e) => [e.digest, e.version, e.source]), [
      [d('a'), '20261201101112', 'config-created'],
      [d('b'), '20261221030010', 'registry'],
    ]);
    assert.equal(next.history[0].releaseTimestamp, '2026-12-01T10:11:12Z');
  });

  test('an unstamped pin adds no entry of its own: nothing yet proves an age for it', async () => {
    const next = await updateRecord(null, { image: IMAGE, pins: [pin()], current: { digest: d('b'), pushedAt: null }, isServed: allServed, now: NOW });
    assert.deepEqual(next.history.map((e) => e.digest), [d('b')]);
  });

  test('a digest the registry no longer serves leaves releases and stays in history (FR-004)', async () => {
    const before = { image: IMAGE, history: [entry('a', '20261201000000'), entry('b', '20261210000000')], releases: [entry('a', '20261201000000')] };
    const next = await updateRecord(before, { image: IMAGE, pins: [], current: { digest: d('b'), pushedAt: null }, isServed: async (x) => x !== d('a'), now: NOW });
    assert.deepEqual(next.history.map((e) => e.digest), [d('a'), d('b')]);
    assert.deepEqual(next.releases.map((e) => e.digest), [d('b')]);
  });

  test('validateRecord enforces the contract schema and the invariants', () => {
    const good = { image: IMAGE, history: [entry('a', '20261201000000')], releases: [entry('a', '20261201000000')] };
    assert.deepEqual(validateRecord(good), []);
    const bad = (mutate) => { const r = structuredClone(good); mutate(r); return validateRecord(r); };
    assert.notDeepEqual(bad((r) => { r.extra = 1; }), []);
    assert.notDeepEqual(bad((r) => { delete r.history; }), []);
    assert.notDeepEqual(bad((r) => { r.history[0].version = '2026'; }), []);
    assert.notDeepEqual(bad((r) => { r.history[0].digest = 'sha256:x'; }), []);
    assert.notDeepEqual(bad((r) => { r.history[0].source = 'other'; }), []);
    assert.notDeepEqual(bad((r) => { delete r.history[0].firstSeenAt; }), []);
    assert.notDeepEqual(bad((r) => { r.history[0].releaseTimestamp = '2026-12-02T00:00:00Z'; }), [], 'version and releaseTimestamp must agree');
    assert.notDeepEqual(bad((r) => { r.history.push(r.history[0]); }), [], 'digest is unique');
    assert.notDeepEqual(bad((r) => { r.releases = [entry('c', '20261201000000')]; }), [], 'releases ⊆ history');
    assert.notDeepEqual(validateRecord(null), []);
  });

  test('the validator and the contract schema name the same entry fields', () => {
    const schema = JSON.parse(readFileSync(resolve(REPO_ROOT, 'specs/121-matured-base-digests/contracts/digest-record.schema.json'), 'utf8'));
    const e = entry('a', '20261201000000');
    assert.deepEqual(Object.keys(e).sort(), Object.keys(schema.$defs.entry.properties).sort());
    for (const key of schema.$defs.entry.required) {
      const broken = { image: IMAGE, history: [{ ...e, [key]: undefined }], releases: [] };
      assert.notDeepEqual(validateRecord(broken), [], `${key} is required`);
    }
  });
});

describe('a run', () => {
  const uv = pin({ registry: 'ghcr.io', repository: 'astral-sh/uv', tag: '0.14.0', image: 'ghcr.io/astral-sh/uv:0.14.0' });

  test('a registry error for one image records the others and reports the failed one', async () => {
    const forge = fakeForge();
    const { code, lines } = await run({ pins: [pin(), uv], forge, registry: fakeRegistry({ [IMAGE]: { digest: d('b'), pushedAt: null } }) });
    assert.equal(code, 1);
    assert.deepEqual(forge.calls.commits[0].files.map((f) => f.path), [RUNS_PATH, PATH]);
    assert.ok(lines.some((l) => /^error ghcr\.io\/astral-sh\/uv:0\.14\.0/.test(l)));
    assert.ok(lines.some((l) => l.startsWith('::warning::') && l.includes('astral-sh/uv')));
  });

  test('nothing new: exit 0, and the commit holds the run log alone', async () => {
    const rec = { image: IMAGE, history: [entry('b', '20261210000000')], releases: [entry('b', '20261210000000')] };
    const forge = fakeForge({ files: { [PATH]: `${JSON.stringify(rec, null, 2)}\n` } });
    const { code, lines } = await run({ pins: [pin()], forge, registry: fakeRegistry({ [IMAGE]: { digest: d('b'), pushedAt: null } }) });
    assert.equal(code, 0);
    assert.deepEqual(forge.calls.commits.map((c) => c.files.map((f) => f.path)), [[RUNS_PATH]]);
    assert.ok(lines.some((l) => l.startsWith(`unchanged ${IMAGE}`)));
  });

  test('--dry-run resolves and prints but writes nothing, not even the branch', async () => {
    const forge = fakeForge({ head: null });
    const { code, lines } = await run({ pins: [pin()], forge, dryRun: true, registry: fakeRegistry({ [IMAGE]: { digest: d('b'), pushedAt: null } }) });
    assert.equal(code, 0);
    assert.deepEqual([forge.calls.commits.length, forge.calls.seeded], [0, 0]);
    assert.ok(lines.some((l) => l.startsWith(`recorded ${IMAGE}`)));
  });

  test('a missing data branch is seeded once, then written', async () => {
    const forge = fakeForge({ head: null });
    const { code } = await run({ pins: [pin()], forge, registry: fakeRegistry({ [IMAGE]: { digest: d('b'), pushedAt: null } }) });
    assert.equal(code, 0);
    assert.deepEqual([forge.calls.commits.length, forge.calls.seeded], [1, 1]);
  });

  test('a record file on the branch that breaks the contract is refused, never overwritten', async () => {
    const forge = fakeForge({ files: { [PATH]: '{"image":"x"}' } });
    const { code } = await run({ pins: [pin()], forge, registry: fakeRegistry({ [IMAGE]: { digest: d('b'), pushedAt: null } }) });
    assert.equal(code, 1);
    assert.deepEqual(forge.calls.commits.map((c) => c.files.map((f) => f.path)), [[RUNS_PATH]], 'only the run log, which reports it');
  });
});

describe('the run log, records/_runs.json', () => {
  const uv = pin({ registry: 'ghcr.io', repository: 'astral-sh/uv', tag: '0.14.0', image: 'ghcr.io/astral-sh/uv:0.14.0' });
  const good = { [IMAGE]: { digest: d('b'), pushedAt: null } };
  const logged = (forge) => {
    const file = forge.calls.commits[0]?.files.find((f) => f.path === RUNS_PATH);
    assert.ok(file, 'no run log written');
    return { ...JSON.parse(file.text), sha: file.sha };
  };

  test('_runs: an ok, a partial and a failed run are each logged, in the record files\' own commit', async () => {
    for (const [pins, tags, outcome, recorded, bad] of [
      [[pin()], good, 'ok', 1, []],
      [[pin(), uv], good, 'partial', 1, [uv.image]],
      [[uv], good, 'failed', 0, [uv.image]],
    ]) {
      const forge = fakeForge();
      await run({ pins, forge, registry: fakeRegistry(tags) });
      assert.equal(forge.calls.commits.length, 1);
      const [first] = logged(forge).runs;
      assert.deepEqual([first.at, first.outcome, first.recorded, first.errors.map((e) => e.image)], ['2026-12-21T03:00:10Z', outcome, recorded, bad]);
      for (const e of first.errors) assert.match(e.reason, /503/);
    }
  });

  test('_runs: newest first and at most 30, updated from the blob it was read from', async () => {
    const runs = Array.from({ length: 30 }, (_, i) => ({ at: `2026-12-0${(i % 9) + 1}T03:00:00Z`, outcome: 'ok', recorded: i, errors: [] }));
    const forge = fakeForge({ files: { [RUNS_PATH]: JSON.stringify({ runs }) } });
    await run({ pins: [pin()], forge, registry: fakeRegistry(good) });
    const log = logged(forge);
    assert.equal(log.runs.length, 30);
    assert.equal(log.runs[0].at, '2026-12-21T03:00:10Z');
    assert.deepEqual(log.runs.slice(1), runs.slice(0, 29));
    assert.equal(log.sha, `blob-${RUNS_PATH}`);
  });

  test('_runs: a log that cannot be parsed starts again; one that cannot be read costs the log, not the record', async () => {
    const broken = fakeForge({ files: { [RUNS_PATH]: 'not json' } });
    assert.equal((await run({ pins: [pin()], forge: broken, registry: fakeRegistry(good) })).code, 0);
    assert.equal(logged(broken).runs.length, 1);

    const forge = fakeForge();
    const { readFile } = forge;
    forge.readFile = async (path) => { if (path === RUNS_PATH) throw new Error('forge GET → 500'); return readFile(path); };
    const { code, lines } = await run({ pins: [pin()], forge, registry: fakeRegistry(good) });
    assert.equal(code, 1);
    assert.deepEqual(forge.calls.commits[0].files.map((f) => f.path), [PATH]);
    assert.ok(lines.some((l) => l.startsWith('::warning::') && l.includes(RUNS_PATH)));
  });
});

describe('trust', () => {
  const registry = fakeRegistry({ [IMAGE]: { digest: d('b'), pushedAt: null }, 'ghcr.io/astral-sh/uv:0.14.0': { digest: d('c'), pushedAt: null } });

  test('refuses to write when a commit on the data branch is not the dependency bot\'s', async () => {
    for (const authors of [['someone', BOT], [BOT, 'jumbleknot'], [null], []]) {
      const forge = fakeForge({ authors });
      const { code, lines } = await run({ pins: [pin()], forge, registry });
      assert.equal(code, 1, JSON.stringify(authors));
      assert.equal(forge.calls.commits.length, 0);
      assert.ok(lines.some((l) => l.startsWith('::warning::') && l.includes(RECORD_BRANCH)), 'the refusal is reported');
    }
  });

  test('writes every changed file in one commit, each update pinned to the blob it was computed from', async () => {
    const uv = pin({ registry: 'ghcr.io', repository: 'astral-sh/uv', tag: '0.14.0', image: 'ghcr.io/astral-sh/uv:0.14.0' });
    const old = { image: IMAGE, history: [entry('a', '20261201000000')], releases: [entry('a', '20261201000000')] };
    const forge = fakeForge({ files: { [PATH]: JSON.stringify(old) } });
    const { code } = await run({ pins: [pin(), uv], forge, registry });
    assert.equal(code, 0);
    assert.equal(forge.calls.commits.length, 1);
    const [, a, b] = forge.calls.commits[0].files;
    assert.deepEqual([a.path, a.sha], [PATH, `blob-${PATH}`]);
    assert.deepEqual([b.path, b.sha], ['records/ghcr.io/astral-sh/uv/0.14.0.json', null]);
  });

  test('a 409 or 422 from the forge is a reported failure, never a retry', async () => {
    for (const status of [409, 422]) {
      let posts = 0;
      const fetchImpl = async (url, { method = 'GET' } = {}) => {
        const u = new URL(url);
        if (method === 'POST') { posts++; return Response.json({}, { status }); }
        if (u.pathname.endsWith(`/branches/${RECORD_BRANCH}`)) return Response.json({ commit: { id: 'h1' } });
        if (u.pathname.endsWith('/commits')) return Response.json([{ author: { login: BOT } }]);
        return Response.json({}, { status: 404 });
      };
      const forge = forgeClient({ server: 'https://forge.example', repository: 'o/r', token: 'SECRET', fetchImpl });
      const { code, lines } = await run({ pins: [pin()], forge, registry });
      assert.equal(code, 1);
      assert.equal(posts, 1);
      assert.ok(lines.some((l) => l.startsWith('::warning::') && l.includes(String(status))));
      assert.ok(!lines.join('\n').includes('SECRET'));
    }
  });

  test('the forge client sends creates and updates in one multi-file call on the data branch', async () => {
    const sent = [];
    const fetchImpl = async (url, init) => { sent.push([url, init]); return Response.json({}, { status: 201 }); };
    const forge = forgeClient({ server: 'https://forge.example/', repository: 'o/r', token: 'T', fetchImpl });
    await forge.commit({ message: 'm', files: [{ path: 'a', text: 'x', sha: null }, { path: 'b', text: 'y', sha: 's' }] });
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], 'https://forge.example/api/v1/repos/o/r/contents');
    assert.deepEqual(JSON.parse(sent[0][1].body), {
      branch: RECORD_BRANCH, message: 'm',
      files: [{ operation: 'create', path: 'a', content: 'eA==' }, { operation: 'update', path: 'b', content: 'eQ==', sha: 's' }],
    });
  });
});

describe('the commit Renovate reads (item #1336)', () => {
  const registry = fakeRegistry({ [IMAGE]: { digest: d('b'), pushedAt: null }, 'ghcr.io/astral-sh/uv:0.14.0': { digest: d('c'), pushedAt: null } });
  const uv = pin({ registry: 'ghcr.io', repository: 'astral-sh/uv', tag: '0.14.0', image: 'ghcr.io/astral-sh/uv:0.14.0' });
  const UV_PATH = 'records/ghcr.io/astral-sh/uv/0.14.0.json';
  const good = (c) => JSON.stringify({ image: IMAGE, history: [entry(c, '20261201000000')], releases: [entry(c, '20261201000000')] });

  test('a run that writes serves the commit it wrote', async () => {
    const { code, refs } = await run({ pins: [pin()], forge: fakeForge({ files: { [PATH]: good('a') } }), registry });
    assert.equal(code, 0);
    assert.deepEqual(refs, ['c2']);
  });

  test('a run with nothing to write serves the head it verified', async () => {
    const files = { [PATH]: good('b') };
    const forge = fakeForge({ files: { ...files } });
    forge.commit = async () => ({ commit: { sha: 'c2' } }); // the run log alone would still be written
    const { refs } = await run({ pins: [pin()], forge, registry, dryRun: true });
    assert.deepEqual(refs, ['h1']);
  });

  test('a foreign commit on the branch serves nothing', async () => {
    const { code, refs, lines } = await run({ pins: [pin()], forge: fakeForge({ authors: [BOT, 'someone'] }), registry });
    assert.equal(code, 1);
    assert.deepEqual(refs, []);
    assert.match(lines.join('\n'), /Renovate reads no record this run/);
  });

  test('a stored file that is not JSON, or breaks the contract, serves nothing — not even the commit this run writes', async () => {
    for (const bad of ['{not json', JSON.stringify({ image: IMAGE, history: [{ version: '1' }], releases: [] })]) {
      const forge = fakeForge({ files: { [PATH]: bad } });
      const { code, refs, lines } = await run({ pins: [pin(), uv], forge, registry });
      assert.equal(code, 1);
      assert.equal(forge.calls.commits.length, 1, 'the good image is still recorded');
      assert.deepEqual(refs, [], bad);
      assert.match(lines.join('\n'), new RegExp(`${PATH.replace(/[.]/g, '\\.')} not valid`));
    }
  });

  test('a failed write still serves the verified head; a write the forge does not name serves nothing', async () => {
    const failed = await run({ pins: [pin()], forge: fakeForge({ files: { [PATH]: good('a') }, commitError: new Error('forge POST /contents → 409') }), registry });
    assert.deepEqual([failed.code, failed.refs], [1, ['h1']]);
    const unnamed = await run({ pins: [pin()], forge: fakeForge({ files: { [PATH]: good('a') }, written: null }), registry });
    assert.deepEqual(unnamed.refs, []);
  });

  test('the ref reaches the step output only through GITHUB_OUTPUT', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ref-'));
    try {
      writeRefOutput('abc', { GITHUB_OUTPUT: join(dir, 'out') });
      assert.equal(readFileSync(join(dir, 'out'), 'utf8'), 'ref=abc\n');
      writeRefOutput('abc', {}); // no GITHUB_OUTPUT: nothing to write, no throw
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('registries', () => {
  test('Docker Hub: digest and push time come from the tag API', async () => {
    const seen = [];
    const fetchImpl = async (url) => { seen.push(url); return Response.json({ digest: d('b'), tag_last_pushed: '2026-12-19T17:39:41.654404Z' }); };
    assert.deepEqual(await registryClient({ fetchImpl }).resolveTag(pin()), { digest: d('b'), pushedAt: '2026-12-19T17:39:41.654404Z' });
    assert.deepEqual(seen, ['https://hub.docker.com/v2/namespaces/library/repositories/node/tags/26-bookworm']);
  });

  test('a v2 registry: anonymous bearer token, then the index digest of manifests/<tag>, no push time', async () => {
    const seen = [];
    const fetchImpl = async (url, { headers = {} } = {}) => {
      seen.push([url, headers]);
      if (url.startsWith('https://ghcr.io/token')) return Response.json({ token: 'anon' });
      if (!headers.Authorization) return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:astral-sh/uv:pull"' } });
      return new Response(null, { headers: { 'docker-content-digest': d('c') } });
    };
    const uv = pin({ registry: 'ghcr.io', repository: 'astral-sh/uv', tag: '0.14.0', image: 'ghcr.io/astral-sh/uv:0.14.0' });
    const client = registryClient({ fetchImpl });
    assert.deepEqual(await client.resolveTag(uv), { digest: d('c'), pushedAt: null });
    assert.equal(seen[1][0], 'https://ghcr.io/token?service=ghcr.io&scope=repository%3Aastral-sh%2Fuv%3Apull');
    assert.equal(seen[2][0], 'https://ghcr.io/v2/astral-sh/uv/manifests/0.14.0');
    assert.match(seen[2][1].Accept, /application\/vnd\.oci\.image\.index\.v1\+json/);
    assert.equal(seen[2][1].Authorization, 'Bearer anon');
    await client.isServed(uv, d('c'));
    assert.equal(seen.filter(([u]) => u.includes('/token')).length, 1, 'the token is reused');
  });

  test('isServed: 200 yes, 404 no, anything else is an error, and Docker Hub is asked at registry-1', async () => {
    const at = (status) => registryClient({ fetchImpl: async (url) => { assert.match(url, /^https:\/\/registry-1\.docker\.io\/v2\/library\/node\/manifests\/sha256:/); return new Response(null, { status }); } });
    assert.equal(await at(200).isServed(pin(), d('a')), true);
    assert.equal(await at(404).isServed(pin(), d('a')), false);
    await assert.rejects(at(429).isServed(pin(), d('a')), /429/);
  });

  test('an answer without an index digest is an error, never a record', async () => {
    await assert.rejects(registryClient({ fetchImpl: async () => Response.json({ tag_last_pushed: 'x' }) }).resolveTag(pin()), /digest/);
    await assert.rejects(registryClient({ fetchImpl: async () => Response.json({}, { status: 404 }) }).resolveTag(pin()), /404/);
  });

  test('the command line rejects what it does not know, and never records by default', () => {
    for (const argv of [['record', '--dryrun'], ['record', 'x'], ['record', '--write'], ['frobnicate'], [], ['--dry-run'], ['restamp', '--wirte'], ['restamp', '--dry-run']]) {
      assert.throws(() => resolveCommand(argv), { name: 'ArgvError' }, JSON.stringify(argv));
    }
    assert.deepEqual(resolveCommand(['record']), { command: 'record', dryRun: false });
    assert.deepEqual(resolveCommand(['record', '--dry-run']), { command: 'record', dryRun: true });
    assert.deepEqual(resolveCommand(['restamp']), { command: 'restamp', write: false, files: [] });
    assert.deepEqual(resolveCommand(['restamp', '--write', 'a/Dockerfile', 'compose.yaml']), { command: 'restamp', write: true, files: ['a/Dockerfile', 'compose.yaml'] });
    assert.equal(resolveCommand(['record', '--help']).command, 'help');
    assert.deepEqual(usageNamesEveryFlag(USAGE, ACCEPTED_FLAGS), []);
  });
});

describe('restamp', () => {
  const FROM = `FROM node:26-bookworm@${d('a')} AS build`;
  const inRepo = async (files, over = {}) => {
    const root = mkdtempSync(join(tmpdir(), 'restamp-'));
    const lines = [];
    try {
      for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text);
      const code = await restamp({
        root, now: NOW, log: (l) => lines.push(l), excluded: new Map(),
        readRecord: async () => null, createdAt: async () => '2026-12-01T10:11:12.5Z', ...over,
      });
      return { code, lines, text: Object.fromEntries(Object.keys(files).map((f) => [f, readFileSync(join(root, f), 'utf8')])) };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test('the stamp is the record\'s version, byte for byte, when the digest is recorded', async () => {
    const rec = { image: IMAGE, history: [entry('a', '20261221030415')], releases: [] };
    const { code, text } = await inRepo({ Dockerfile: `${FROM}\n` }, { write: true, readRecord: async (path) => (path === PATH ? rec : null), createdAt: () => assert.fail('not asked') });
    assert.equal(code, 0);
    assert.equal(text.Dockerfile, `# renovate-matured: 20261221030415\n${FROM}\n`);
  });

  test('otherwise it is the image\'s build time, never later than now', async () => {
    const built = await inRepo({ Dockerfile: FROM }, { write: true });
    assert.equal(built.text.Dockerfile, `# renovate-matured: 20261201101112\n${FROM}`);
    const future = await inRepo({ Dockerfile: FROM }, { write: true, createdAt: async () => '2030-01-01T00:00:00Z' });
    assert.equal(future.text.Dockerfile, `# renovate-matured: 20261221030010\n${FROM}`);
  });

  test('without --write it prints the change, writes nothing and exits 1', async () => {
    const { code, lines, text } = await inRepo({ Dockerfile: FROM });
    assert.equal(code, 1);
    assert.equal(text.Dockerfile, FROM);
    assert.ok(lines.some((l) => l.includes('Dockerfile:1') && l.includes('20261201101112')));
    const clean = await inRepo({ Dockerfile: `# renovate-matured: 20261201101112\n${FROM}` });
    assert.equal(clean.code, 0, 'nothing to change');
  });

  test('only the stamp line changes: indentation, CRLF, a stale or malformed stamp, other comments', () => {
    const stampFor = () => '20261201101112';
    const compose = `services:\r\n  a:\r\n    # why this image\r\n    image: redis:8@${d('b')}\r\n`;
    assert.equal(restampText(compose, 'compose.yaml', stampFor), `services:\r\n  a:\r\n    # why this image\r\n    # renovate-matured: 20261201101112\r\n    image: redis:8@${d('b')}\r\n`);
    for (const stale of ['20250101000000', 'oops']) {
      assert.equal(restampText(`# renovate-matured: ${stale}\n${FROM}\nFROM alpine:3@${d('c')}`, 'Dockerfile', stampFor),
        `# renovate-matured: 20261201101112\n${FROM}\n# renovate-matured: 20261201101112\nFROM alpine:3@${d('c')}`);
    }
  });

  test('an excluded image is left alone', async () => {
    const { code, text } = await inRepo({ Dockerfile: FROM }, { write: true, excluded: new Map([[IMAGE, 'why']]) });
    assert.equal(code, 0);
    assert.equal(text.Dockerfile, FROM);
  });

  test('named files limit the work, and a file that is not in the inventory is refused', async () => {
    const both = { Dockerfile: FROM, 'compose.yaml': `image: redis:8@${d('b')}` };
    const { text } = await inRepo(both, { write: true, files: ['compose.yaml'] });
    assert.equal(text.Dockerfile, FROM);
    assert.match(text['compose.yaml'], /^# renovate-matured:/);
    const bad = await inRepo(both, { write: true, files: ['nope.yaml'] });
    assert.equal(bad.code, 1);
  });

  test('an unreadable record or registry changes no pin it cannot prove, and exits 1', async () => {
    const files = { Dockerfile: `# renovate-matured: 20250101000000\n${FROM}\n`, 'compose.yaml': `image: redis:8@${d('b')}` };
    const noRecord = await inRepo(files, { write: true, readRecord: async () => { throw new Error('no branch'); } });
    assert.equal(noRecord.code, 1);
    assert.deepEqual(noRecord.text, files);
    const oneDown = await inRepo(files, { write: true, createdAt: async (p) => { if (p.tag === '8') throw new Error('→ 503'); return '2026-12-01T10:11:12Z'; } });
    assert.equal(oneDown.code, 1);
    assert.equal(oneDown.text['compose.yaml'], files['compose.yaml']);
    assert.match(oneDown.text.Dockerfile, /20261201101112/);
  });

  test('createdAt walks index → linux/amd64 manifest → config blob', async () => {
    const seen = [];
    const fetchImpl = async (url) => {
      seen.push(url);
      if (url.endsWith(d('a'))) return Response.json({ manifests: [{ digest: d('1'), platform: { os: 'linux', architecture: 'arm64' } }, { digest: d('2'), platform: { os: 'linux', architecture: 'amd64' } }] });
      if (url.endsWith(`manifests/${d('2')}`)) return Response.json({ config: { digest: d('3') } });
      if (url.endsWith(`blobs/${d('3')}`)) return Response.json({ created: '2026-12-01T00:00:00Z' });
      return new Response(null, { status: 404 });
    };
    assert.equal(await registryClient({ fetchImpl }).createdAt(pin()), '2026-12-01T00:00:00Z');
    assert.equal(seen.length, 3);
  });
});

describe('a registry without push times (US2)', () => {
  test('a digest is never treated as older than either proves', async () => {
    const at = async (pushedAt) => (await updateRecord(null, { image: IMAGE, pins: [], current: { digest: d('b'), pushedAt }, isServed: allServed, now: NOW })).history[0];
    assert.deepEqual([(await at(null)).version, (await at(null)).pushedAt], ['20261221030010', null], 'no push time: first-seen');
    assert.equal((await at('2026-12-10T00:00:00Z')).version, '20261221030010', 'pushed long before it was seen: first-seen');
    assert.equal((await at('2026-12-21T09:00:00Z')).version, '20261221090000', 'a later push time wins');
  });
});
