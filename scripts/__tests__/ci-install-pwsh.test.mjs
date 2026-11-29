// scripts/ci-install-pwsh.sh — the pinned PowerShell for guardrails' naming job (feature 108; user decision
// 2026-11-29), so scripts/__tests__/feature-numbering.test.mjs can run Spec Kit's PowerShell branch script in CI.
//
// What this pins: success means the PINNED version is in <dir>; bytes that differ from the committed sha256 — or that
// the release's own hashes.sha256 disagrees with — install nothing; every failure names its cause on stderr. And the
// CI pin and the dev container's pin are the same version, so a Renovate bump that moves one without the other fails.
// Runs offline: the release is served from a temp dir over file://, and the installer runs as a COPY with its pin
// lines rewritten (the real script has no environment override for the pin, by design; ci-install-trivy.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = 'scripts/ci-install-pwsh.sh';

/** A release dir laid out like GitHub's: <root>/<tag>/{tarball, hashes.sha256 (UTF-16LE, CRLF, `<sha> *<asset>`)}. */
function release({ tag = 'v9.9.9', reports = '9.9.9', publisherSays = null, omitTarball = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'pwsh-release-'));
  const version = tag.slice(1);
  const dir = join(root, tag);
  mkdirSync(dir);
  const stage = mkdtempSync(join(tmpdir(), 'pwsh-stage-'));
  writeFileSync(join(stage, 'pwsh'), `#!/bin/sh\necho "PowerShell ${reports}"\n`, { mode: 0o755 });
  writeFileSync(join(stage, 'pwsh.dll'), 'x');
  const tarball = `powershell-${version}-linux-x64.tar.gz`;
  const r = spawnSync('tar', ['-czf', tarball, '-C', stage, 'pwsh', 'pwsh.dll'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, `fixture tar failed: ${r.stderr}`);
  const sha = createHash('sha256').update(readFileSync(join(dir, tarball))).digest('hex');
  const hashes = `${'a'.repeat(64)} *powershell-${version}-linux-musl-x64.tar.gz\r\n${(publisherSays ?? sha).toUpperCase()} *${tarball}\r\n`;
  writeFileSync(join(dir, 'hashes.sha256'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(hashes, 'utf16le')]));
  if (omitTarball) rmSync(join(dir, tarball));
  return { base: pathToFileURL(root).href, sha };
}

/** The real installer with its pin lines rewritten; everything else byte-for-byte as committed. */
function pinnedCopy({ version, shaFor = version, sha }) {
  const text = readFileSync(resolve(REPO_ROOT, SCRIPT), 'utf8');
  const out = text
    .replace(/^PWSH_VERSION=.*$/m, `PWSH_VERSION=${version}`)
    .replace(/^PWSH_SHA256_FOR=.*$/m, `PWSH_SHA256_FOR=${shaFor}`)
    .replace(/^PWSH_SHA256_LINUX_X64=.*$/m, `PWSH_SHA256_LINUX_X64=${sha}`);
  assert.notEqual(out, text, 'the pin lines were not found in the installer');
  const file = join(mkdtempSync(join(tmpdir(), 'pwsh-script-')), 'ci-install-pwsh.sh');
  writeFileSync(file, out);
  return file;
}

function install(base, pin, { dest } = {}) {
  const dir = dest ?? join(mkdtempSync(join(tmpdir(), 'pwsh-dest-')), 'pwsh');
  const r = spawnSync('bash', [pinnedCopy({ version: 'v9.9.9', ...pin }), dir], {
    cwd: REPO_ROOT, encoding: 'utf8', env: { ...process.env, MCM_PWSH_BASE_URL: base, MCM_PWSH_RETRY_DELAY: '1' },
  });
  return { ...r, dir, out: `${r.stdout}${r.stderr}` };
}

test('a good release installs the pinned version, the whole folder, into <dir>', () => {
  const { base, sha } = release();
  const r = install(base, { sha });
  assert.equal(r.status, 0, r.out);
  assert.ok(existsSync(join(r.dir, 'pwsh')) && existsSync(join(r.dir, 'pwsh.dll')), 'the folder was not unpacked whole');
  assert.match(r.stdout, /sha256 verified for powershell-9\.9\.9-linux-x64\.tar\.gz \(pinned, and matching the release's hashes\.sha256\)/);
  assert.match(r.stdout, /installed PowerShell 9\.9\.9 at /);
});

test('bytes that do not match the COMMITTED pin fail, even when the release\'s hashes.sha256 agrees with them', () => {
  const { base } = release();
  const r = install(base, { sha: '0'.repeat(64) });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /does not match the pinned 0{64} — refusing to install it/);
  assert.ok(!existsSync(join(r.dir, 'pwsh')), 'nothing may be installed');
});

test('a release whose hashes.sha256 disagrees with the pin fails — the release changed under it', () => {
  const { base, sha } = release({ publisherSays: 'b'.repeat(64) });
  const r = install(base, { sha });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /hashes\.sha256 says 'b{64}', not the pinned/);
  assert.ok(!existsSync(join(r.dir, 'pwsh')));
});

test('a version bumped without its checksum is refused before anything is fetched', () => {
  const r = install('file:///nonexistent', { shaFor: 'v9.9.8', sha: 'c'.repeat(64) });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /taken for v9\.9\.8 — run: node scripts\/refresh-pinned-sha256\.mjs --write/);
});

test('a failed download names the URL instead of exiting silently', () => {
  const { base, sha } = release({ omitTarball: true });
  const r = install(base, { sha });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /download failed: file:.*powershell-9\.9\.9-linux-x64\.tar\.gz/);
});

test('a pwsh reporting a different version fails, so a green step means the PINNED version', () => {
  const { base, sha } = release({ reports: '9.9.0' });
  const r = install(base, { sha });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /reports version '9\.9\.0', expected 9\.9\.9/);
});

test('a non-empty <dir> is refused, so two installs never mix', () => {
  const { base, sha } = release();
  const dest = mkdtempSync(join(tmpdir(), 'pwsh-busy-'));
  writeFileSync(join(dest, 'other'), 'x');
  const r = install(base, { sha }, { dest });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /is not empty/);
});

test('a version that is not vX.Y.Z, or a wrong call shape, is refused', () => {
  assert.match(install('file:///x', { version: '7.6.5', sha: 'd'.repeat(64) }).stderr, /is not a vX\.Y\.Z tag/);
  const r = spawnSync('bash', [resolve(REPO_ROOT, SCRIPT)], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: .* <dir>/);
});

test('the CI pin and the dev container\'s POWERSHELL_VERSION are the same version', () => {
  const ci = /^PWSH_VERSION=v(\S+)$/m.exec(readFileSync(resolve(REPO_ROOT, SCRIPT), 'utf8'))?.[1];
  const dev = /^ARG POWERSHELL_VERSION=(\S+)$/m.exec(readFileSync(resolve(REPO_ROOT, '.devcontainer/toolchain.Dockerfile'), 'utf8'))?.[1];
  assert.ok(ci && dev, `ci=${ci} dev=${dev}`);
  assert.equal(ci, dev);
});
