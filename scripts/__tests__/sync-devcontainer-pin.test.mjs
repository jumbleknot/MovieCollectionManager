// Item #1308 — .devcontainer/sync-devcontainer-pin.sh re-pins the gitignored MCM_DEVCONTAINER_IMAGE
// to the committed digest. Every case runs the real script against temp files; nothing touches HOME.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const SCRIPT = join(REPO_ROOT, '.devcontainer/sync-devcontainer-pin.sh');

const hex = (c) => c.repeat(64);
const OLD = `sha256:${hex('a')}`;
const NEW = `sha256:${hex('b')}`;
const HOST_REF = 'forge.example.invalid:3000/team/mcm-devcontainer';

function fixture({ env = `FORGE_REGISTRY_HOST='forge.example.invalid:3000'\nMCM_DEVCONTAINER_IMAGE='${HOST_REF}@${OLD}'\nOTHER=1\n`, digest = `# comment\n${NEW}\n` } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'devc-pin-'));
  const envFile = join(dir, 'sandbox-env');
  const digestFile = join(dir, 'devcontainer-image.digest');
  if (env !== null) writeFileSync(envFile, env);
  writeFileSync(digestFile, digest);
  const run = (...extra) => spawnSync('bash', [SCRIPT, '--env-file', envFile, '--digest-file', digestFile, ...extra], { encoding: 'utf8' });
  return { envFile, digestFile, run };
}

test('rewrites only the digest: host, namespace, quoting and other lines stay; a .bak is written', () => {
  const f = fixture();
  const before = readFileSync(f.envFile, 'utf8');
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /RE-PINNED/);
  assert.equal(readFileSync(f.envFile, 'utf8'), before.replace(OLD, NEW));
  assert.equal(readFileSync(`${f.envFile}.bak`, 'utf8'), before);
  assert.match(r.stdout, /set -a; \. .*; set \+a/, 'the next steps omit the load-bearing set -a');
});

test('already matching: PIN OK, exit 0, nothing written', () => {
  const f = fixture({ env: `MCM_DEVCONTAINER_IMAGE="${HOST_REF}@${NEW}"\n` });
  const r = f.run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PIN OK/);
  assert.ok(!existsSync(`${f.envFile}.bak`));
});

test('--check exits 1 on a difference and writes nothing', () => {
  const f = fixture();
  const before = readFileSync(f.envFile, 'utf8');
  const r = f.run('--check');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /PIN DIFFERS/);
  assert.equal(readFileSync(f.envFile, 'utf8'), before);
  assert.ok(!existsSync(`${f.envFile}.bak`));
});

test('refuses a tag-only pin rather than guessing the ref', () => {
  const f = fixture({ env: 'MCM_DEVCONTAINER_IMAGE=mcm-devcontainer\n' });
  const before = readFileSync(f.envFile, 'utf8');
  const r = f.run();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /not digest-pinned/);
  assert.equal(readFileSync(f.envFile, 'utf8'), before);
});

test('refuses a malformed committed digest file (short, two lines, empty)', () => {
  for (const digest of ['sha256:abc\n', `${OLD}\n${NEW}\n`, '# only a comment\n']) {
    const r = fixture({ digest }).run();
    assert.equal(r.status, 2, JSON.stringify(digest));
    assert.match(r.stderr, /exactly one line/);
  }
});

test('refuses a missing env file or a missing pin line', () => {
  assert.equal(fixture({ env: null }).run().status, 2);
  const r = fixture({ env: 'OTHER=1\n' }).run();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /no MCM_DEVCONTAINER_IMAGE= line/);
});

test('an unknown argument is refused, not ignored', () => {
  const r = fixture().run('--dry-run');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown argument/);
});

test('the committed digest file is accepted by the script', () => {
  const f = fixture({ env: `MCM_DEVCONTAINER_IMAGE='${HOST_REF}@${OLD}'\n` });
  const r = spawnSync('bash', [SCRIPT, '--env-file', f.envFile, '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr); // differs from the fixture's OLD, but parsed without refusal
  assert.match(r.stderr, /PIN DIFFERS/);
});
