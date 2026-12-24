// Item #1127 — scripts/refresh-pinned-sha256.mjs, offline: the publisher is a stub.
//
// What this pins: --check fails on a stale *_SHA256_FOR and on a pinned hash the publisher does not
// state; --write takes a checksum only when the DOWNLOAD hashes to what the publisher states, and
// rewrites nothing else in the installer; and the committed installers carry every pin it expects.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PINS, readPin, setVar, checksumFileEntry, checkPin, refreshPin, resolveCommand, decodeUtf16Aware } from '../refresh-pinned-sha256.mjs';
import * as refresh from '../refresh-pinned-sha256.mjs';
import { ArgvError } from '../lib/argv-contract.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const trivy = PINS.find((p) => p.name === 'trivy');
const rustup = PINS.find((p) => p.name === 'rustup-init');
const audit = PINS.find((p) => p.name === 'cargo-audit');
const compose = PINS.find((p) => p.name === 'docker-compose');
const maestro = PINS.find((p) => p.name === 'maestro');

const TRIVY_TEXT = (version, shaFor, a64, arm) =>
  `#!/usr/bin/env bash\nset -euo pipefail\n\nTRIVY_VERSION=${version}\nTRIVY_SHA256_FOR=${shaFor}\nTRIVY_SHA256_LINUX_64BIT=${a64}\nTRIVY_SHA256_LINUX_ARM64=${arm}\n\necho rest-of-script\n`;

/** A publisher whose artifacts are the given bytes, keyed by URL; checksums are derived unless overridden. */
function stubIo(artifacts, { checksumsOverride = {} } = {}) {
  return {
    async bytes(url) {
      if (!(url in artifacts)) throw new Error(`GET ${url} → 404`);
      return Buffer.from(artifacts[url]);
    },
    async text(url) {
      const m = /\/(v[\d.]+)\/trivy_([\d.]+)_checksums\.txt$/.exec(url);
      if (m) {
        return trivy
          .assets(m[1])
          .map((a) => `${checksumsOverride[a.name] ?? sha(artifacts[a.url] ?? '')}  ${a.name}`)
          .join('\n');
      }
      if (url.endsWith('rustup-init.sha256')) return `${sha(artifacts[url.slice(0, -'.sha256'.length)])}  *rustup-init\n`;
      const c = /\/docker\/compose\/releases\/download\/(v[\d.]+)\/checksums\.txt$/.exec(url);
      if (c) return compose.assets(c[1]).map((a) => `${checksumsOverride[a.name] ?? sha(artifacts[a.url] ?? '')} *${a.name}`).join('\n');
      const mz = /\/cli-([\d.]+)\/checksums_sha256\.txt$/.exec(url);
      if (mz) return maestro.assets(mz[1]).map((a) => `${checksumsOverride[a.name] ?? sha(artifacts[a.url] ?? '')}  ${a.name}`).join('\n');
      throw new Error(`GET ${url} → 404`);
    },
    async json(url) {
      const v = /cargo-audit%2Fv([\d.]+)$/.exec(url)?.[1];
      const [a] = audit.assets(v);
      return { assets: [{ name: a.name, digest: `sha256:${checksumsOverride[a.name] ?? sha(artifacts[a.url])}` }] };
    },
  };
}

const trivyArtifacts = (v) => Object.fromEntries(trivy.assets(v).map((a) => [a.url, `bytes of ${a.name}`]));

test('--check passes when every pinned hash is the one the publisher states', async () => {
  const art = trivyArtifacts('v1.2.3');
  const [a64, arm] = trivy.assets('v1.2.3').map((a) => sha(art[a.url]));
  assert.deepEqual(await checkPin(trivy, TRIVY_TEXT('v1.2.3', 'v1.2.3', a64, arm), stubIo(art)), []);
});

test('--check fails a version bumped without its checksums, and names the command that fixes it', async () => {
  const problems = await checkPin(trivy, TRIVY_TEXT('v1.2.4', 'v1.2.3', 'a'.repeat(64), 'b'.repeat(64)), stubIo({}));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /TRIVY_VERSION is v1\.2\.4 but its checksums were taken for v1\.2\.3 — run: node scripts\/refresh-pinned-sha256\.mjs --write/);
});

test('--check fails a pinned hash the publisher does not state', async () => {
  const art = trivyArtifacts('v1.2.3');
  const [a64] = trivy.assets('v1.2.3').map((a) => sha(art[a.url]));
  const problems = await checkPin(trivy, TRIVY_TEXT('v1.2.3', 'v1.2.3', a64, 'c'.repeat(64)), stubIo(art));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /TRIVY_SHA256_LINUX_ARM64 is c{64} but the publisher states [0-9a-f]{64}/);
});

test('--write refreshes a stale pin from the download, and touches nothing else in the file', async () => {
  const art = trivyArtifacts('v1.2.4');
  const before = TRIVY_TEXT('v1.2.4', 'v1.2.3', 'a'.repeat(64), 'b'.repeat(64));
  const after = await refreshPin(trivy, before, stubIo(art));
  const [a64, arm] = trivy.assets('v1.2.4').map((a) => sha(art[a.url]));
  assert.equal(after, TRIVY_TEXT('v1.2.4', 'v1.2.4', a64, arm));
});

test('--write takes NOTHING when the download disagrees with the publisher', async () => {
  const art = trivyArtifacts('v1.2.4');
  const [first] = trivy.assets('v1.2.4');
  const io = stubIo(art, { checksumsOverride: { [first.name]: 'd'.repeat(64) } });
  await assert.rejects(
    refreshPin(trivy, TRIVY_TEXT('v1.2.4', 'v1.2.3', 'a'.repeat(64), 'b'.repeat(64)), io),
    /downloaded trivy_1\.2\.4_Linux-64bit\.tar\.gz hashes to [0-9a-f]{64}, but the publisher states d{64} — nothing written/,
  );
});

test('--write leaves an up-to-date pin alone unless --all', async () => {
  const art = trivyArtifacts('v1.2.3');
  const [a64, arm] = trivy.assets('v1.2.3').map((a) => sha(art[a.url]));
  const text = TRIVY_TEXT('v1.2.3', 'v1.2.3', a64, arm);
  assert.equal(await refreshPin(trivy, text, stubIo(art)), null);
  assert.equal(await refreshPin(trivy, text, stubIo(art), { all: true }), text);
});

test('rustup-init and cargo-audit refresh through their own publishers', async () => {
  const [r] = rustup.assets('1.30.0');
  const rText = 'RUSTUP_VERSION=1.30.0\nRUSTUP_INIT_SHA256_FOR=1.29.3\nRUSTUP_INIT_SHA256=' + '0'.repeat(64) + '\n';
  const rOut = await refreshPin(rustup, rText, stubIo({ [r.url]: 'rustup bytes' }));
  assert.equal(readPin(rustup, rOut).hashes.RUSTUP_INIT_SHA256, sha('rustup bytes'));
  assert.equal(readPin(rustup, rOut).shaFor, '1.30.0');

  const [c] = audit.assets('0.24.0');
  const cText = 'CARGO_AUDIT_VERSION=0.24.0\nCARGO_AUDIT_SHA256_FOR=0.23.0\nCARGO_AUDIT_SHA256=' + '0'.repeat(64) + '\n';
  const cOut = await refreshPin(audit, cText, stubIo({ [c.url]: 'audit bytes' }));
  assert.equal(readPin(audit, cOut).hashes.CARGO_AUDIT_SHA256, sha('audit bytes'));
});

test('docker-compose and maestro (item #1147) refresh through their own publishers, and a disagreeing download writes nothing', async () => {
  const cArt = Object.fromEntries(compose.assets('v9.9.9').map((a) => [a.url, `bytes of ${a.name}`]));
  const cText = `COMPOSE_VERSION=v9.9.9\nCOMPOSE_SHA256_FOR=v9.9.8\nCOMPOSE_SHA256_LINUX_X86_64=${'0'.repeat(64)}\nCOMPOSE_SHA256_LINUX_AARCH64=${'0'.repeat(64)}\n`;
  const cOut = await refreshPin(compose, cText, stubIo(cArt));
  assert.equal(readPin(compose, cOut).hashes.COMPOSE_SHA256_LINUX_X86_64, sha('bytes of docker-compose-linux-x86_64'));
  assert.equal(readPin(compose, cOut).hashes.COMPOSE_SHA256_LINUX_AARCH64, sha('bytes of docker-compose-linux-aarch64'));
  assert.deepEqual(await checkPin(compose, cOut, stubIo(cArt)), []);
  await assert.rejects(
    refreshPin(compose, cText, stubIo(cArt, { checksumsOverride: { 'docker-compose-linux-x86_64': 'e'.repeat(64) } })),
    /nothing written/,
  );

  const [m] = maestro.assets('9.9.9');
  const mText = `MAESTRO_VERSION=9.9.9\nMAESTRO_SHA256_FOR=9.9.8\nMAESTRO_SHA256=${'0'.repeat(64)}\n`;
  const mOut = await refreshPin(maestro, mText, stubIo({ [m.url]: 'maestro zip' }));
  assert.equal(readPin(maestro, mOut).hashes.MAESTRO_SHA256, sha('maestro zip'));
  assert.equal(readPin(maestro, mOut).shaFor, '9.9.9');
});

test('a checksums file with zero or two entries for the asset is refused, never guessed', () => {
  assert.throws(() => checksumFileEntry(`${'a'.repeat(64)}  other.tgz\n`, 'x.tgz'), /0 entries for x\.tgz/);
  assert.throws(() => checksumFileEntry(`${'a'.repeat(64)}  x.tgz\n${'b'.repeat(64)}  x.tgz\n`, 'x.tgz'), /2 entries/);
});

test('setVar refuses a variable that is absent or duplicated', () => {
  assert.throws(() => setVar('A=1\n', 'B', '2'), /exactly one B= line, found 0/);
  assert.throws(() => setVar('A=1\nA=2\n', 'A', '3'), /found 2/);
});

test('every committed installer carries the pin this script expects, with checksums taken for its version', () => {
  for (const pin of PINS) {
    const cur = readPin(pin, readFileSync(resolve(ROOT, pin.file), 'utf8'));
    assert.equal(cur.shaFor, cur.version, `${pin.file}: checksums taken for ${cur.shaFor}, version is ${cur.version}`);
    for (const [variable, value] of Object.entries(cur.hashes)) {
      assert.match(String(value), /^[0-9a-f]{64}$/, `${pin.file}: ${variable} is not a sha256`);
    }
  }
});

test('exactly one of --check / --write; --all only with --write; a bare call does nothing', () => {
  assert.deepEqual(resolveCommand(['--check']), { command: 'check', all: false });
  assert.deepEqual(resolveCommand(['--write', '--all']), { command: 'write', all: true });
  assert.equal(resolveCommand(['--help', '--write']).command, 'help');
  assert.throws(() => resolveCommand([]), ArgvError);
  assert.throws(() => resolveCommand(['--check', '--write']), ArgvError);
  assert.throws(() => resolveCommand(['--check', '--all']), ArgvError);
  assert.throws(() => resolveCommand(['--chek']), ArgvError);
});

// Feature 108: PowerShell's publisher file is hashes.sha256, UTF-16LE with a byte-order mark and CRLF lines.
const pwsh = PINS.find((p) => p.name === 'pwsh');

test('pwsh: the publisher\'s UTF-16LE hashes.sha256 is decoded, its hex case normalised, and only the linux-x64 line taken', async () => {
  const want = 'ab'.repeat(32);
  const file = `${'C'.repeat(64)} *powershell-7.6.5-linux-musl-x64.tar.gz\r\n${want.toUpperCase()} *powershell-7.6.5-linux-x64.tar.gz\r\n`;
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(file, 'utf16le')]);
  assert.equal(decodeUtf16Aware(bytes), file);
  const io = { bytes: async (url) => { assert.match(url, /\/v7\.6\.5\/hashes\.sha256$/); return bytes; } };
  assert.deepEqual(await pwsh.published('v7.6.5', io), { PWSH_SHA256_LINUX_X64: want });
});

test('pwsh: --check reports a pinned sha256 the publisher does not state', async () => {
  const file = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`${'d'.repeat(64)} *powershell-7.6.5-linux-x64.tar.gz\r\n`, 'utf16le')]);
  const text = `PWSH_VERSION=v7.6.5\nPWSH_SHA256_FOR=v7.6.5\nPWSH_SHA256_LINUX_X64=${'e'.repeat(64)}\n`;
  const problems = await checkPin(pwsh, text, { bytes: async () => file });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /the publisher states d{64}/);
});

// Feature 117 (US1, research R1): cargo-llvm-cov joins PINS, and --check fails on a pinned installer PINS does not list.
const llvmCov = () => {
  const pin = PINS.find((p) => p.name === 'cargo-llvm-cov');
  assert.ok(pin, 'no PINS entry named cargo-llvm-cov');
  return pin;
};

/** The GitHub releases API for taiki-e/cargo-llvm-cov, stating `digests[asset]` per asset. */
function llvmCovIo(artifacts, { digestOverride } = {}) {
  return {
    async json(url) {
      const v = /\/repos\/taiki-e\/cargo-llvm-cov\/releases\/tags\/v([\d.]+)$/.exec(url)?.[1];
      if (!v) throw new Error(`GET ${url} → 404`);
      const [a] = llvmCov().assets(v);
      return { assets: [{ name: 'other.tar.gz', digest: `sha256:${'f'.repeat(64)}` }, { name: a.name, digest: `sha256:${digestOverride ?? sha(artifacts[a.url] ?? '')}` }] };
    },
    async bytes(url) {
      if (!(url in artifacts)) throw new Error(`GET ${url} → 404`);
      return Buffer.from(artifacts[url]);
    },
  };
}

test('cargo-llvm-cov: a PINS entry for its installer, whose publisher is the GitHub release-asset digest', async () => {
  const pin = llvmCov();
  assert.equal(pin.file, 'scripts/ci-install-cargo-llvm-cov.sh');
  assert.equal(pin.version, 'CARGO_LLVM_COV_VERSION');
  assert.equal(pin.shaFor, 'CARGO_LLVM_COV_SHA256_FOR');
  const [a] = pin.assets('0.9.5');
  assert.equal(a.variable, 'CARGO_LLVM_COV_SHA256');
  assert.equal(a.url, 'https://github.com/taiki-e/cargo-llvm-cov/releases/download/v0.9.5/cargo-llvm-cov-x86_64-unknown-linux-musl.tar.gz');
  assert.deepEqual(await pin.published('0.9.5', llvmCovIo({ [a.url]: 'cov bytes' })), { CARGO_LLVM_COV_SHA256: sha('cov bytes') });
  await assert.rejects(pin.published('0.9.5', { json: async () => ({ assets: [] }) }), /states no sha256 digest/);
});

test('cargo-llvm-cov: --write refreshes a stale pin only when the download matches the publisher\'s digest', async () => {
  const pin = llvmCov();
  const [a] = pin.assets('0.9.5');
  const before = `CARGO_LLVM_COV_VERSION=0.9.5\nCARGO_LLVM_COV_SHA256_FOR=0.9.4\nCARGO_LLVM_COV_SHA256=${'0'.repeat(64)}\n`;
  const after = await refreshPin(pin, before, llvmCovIo({ [a.url]: 'cov bytes' }));
  assert.equal(after, `CARGO_LLVM_COV_VERSION=0.9.5\nCARGO_LLVM_COV_SHA256_FOR=0.9.5\nCARGO_LLVM_COV_SHA256=${sha('cov bytes')}\n`);
  await assert.rejects(refreshPin(pin, before, llvmCovIo({ [a.url]: 'cov bytes' }, { digestOverride: 'e'.repeat(64) })), /nothing written/);
});

test('unlisted pinned installer: --check fails, naming a scripts/*.sh that assigns *_SHA256_FOR= with no PINS entry', async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'refresh-pins-'));
  try {
    const errs = [];
    mkdirSync(resolve(root, 'scripts', '__tests__'), { recursive: true });
    writeFileSync(resolve(root, 'scripts', 'ci-install-zz.sh'), '#!/usr/bin/env bash\nZZ_VERSION=1.0.0\nZZ_SHA256_FOR=1.0.0\nZZ_SHA256=abc\n');
    writeFileSync(resolve(root, 'scripts', 'ci-install-plain.sh'), '#!/usr/bin/env bash\necho no pin here # ZZ_SHA256_FOR=1\n');
    writeFileSync(resolve(root, 'scripts', '__tests__', 'fixture.sh'), 'YY_SHA256_FOR=1.0.0\n');
    const code = await refresh.run?.('check', { root, pins: [], io: {}, out: () => {}, err: (m) => errs.push(m) });
    assert.equal(code, 1, 'expected exit 1 naming ci-install-zz.sh');
    const { unlistedPinnedInstallers } = refresh;
    assert.deepEqual(unlistedPinnedInstallers(root, []), ['scripts/ci-install-zz.sh']);
    assert.deepEqual(unlistedPinnedInstallers(root, [{ file: 'scripts/ci-install-zz.sh' }]), []);
    assert.match(errs.join('\n'), /scripts\/ci-install-zz\.sh assigns ZZ_SHA256_FOR= but has no PINS entry/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unlisted pinned installer: every committed scripts/*.sh that pins a sha256 is in PINS', () => {
  assert.equal(typeof refresh.unlistedPinnedInstallers, 'function', 'no unlistedPinnedInstallers export');
  assert.deepEqual(refresh.unlistedPinnedInstallers(ROOT, PINS), []);
});

// ── Item #1342: a GitHub rate limit is "not checked", never a checksum disagreement ──────────────

const fakeRes = (status, headers) => ({ status, headers: new Headers(headers) });

test('rate limit: a 403/429 with GitHub\'s exhausted-budget or retry-after signal is a RateLimitedError naming when to retry', () => {
  const { responseError, RateLimitedError } = refresh;
  const url = 'https://api.github.com/repos/o/r/releases/tags/v1';
  const anon = responseError(url, fakeRes(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1798538400' }));
  assert.ok(anon instanceof RateLimitedError);
  assert.match(anon.message, /rate-limited by GitHub \(the anonymous 60\/h budget.*resets at \d\d:\d\d UTC.*not a checksum disagreement/i);
  const authed = responseError(url, fakeRes(429, { 'retry-after': '60' }), { authenticated: true });
  assert.ok(authed.rateLimited);
  assert.match(authed.message, /GITHUB_COM_TOKEN budget.*retry after 60s/);
});

test('rate limit: a 403 or 404 without the rate-limit signal stays an ordinary failure', () => {
  const { responseError } = refresh;
  for (const res of [fakeRes(403, { 'x-ratelimit-remaining': '41' }), fakeRes(403, {}), fakeRes(404, { 'x-ratelimit-remaining': '0' })]) {
    const e = responseError('https://api.github.com/x', res);
    assert.equal(e.rateLimited, undefined, `status ${res.status} classified as rate-limited`);
    assert.match(e.message, new RegExp(`→ ${res.status}$`));
  }
});

test('rate limit: --check exits 3 (could not run, still a failure) when rate limits are the only failures, 1 when anything disagreed', async () => {
  const limited = () => { throw new refresh.RateLimitedError('GET x → 403 rate-limited by GitHub'); };
  const errs = [];
  const onlyLimited = await refresh.run('check', { pins: PINS, io: { text: limited, json: limited, bytes: limited }, out: () => {}, err: (m) => errs.push(m) });
  assert.equal(onlyLimited, 3);
  assert.match(errs.at(-1), /not checked: GitHub rate-limited.*no checksum disagreed/);
  const broken = () => { throw new Error('GET y → 500'); };
  const mixed = await refresh.run('check', { pins: PINS, io: { text: broken, json: limited, bytes: broken }, out: () => {}, err: () => {} });
  assert.equal(mixed, 1, 'a real failure beside a rate limit must stay exit 1');
});

test('rate limit: the guardrails step hands the read-only github.com token to --check', () => {
  const yml = readFileSync(resolve(ROOT, '.forgejo/workflows/guardrails.yml'), 'utf8');
  const step = /- name: Re-verify pinned sha256s against their publishers\n([\s\S]*?)(?=\n      - name:|\n      #)/.exec(yml)?.[1] ?? '';
  assert.match(step, /refresh-pinned-sha256\.mjs --check/);
  assert.match(step, /GITHUB_COM_TOKEN: \$\{\{ secrets\.RENOVATE_GITHUB_COM_TOKEN \}\}/);
  assert.doesNotMatch(yml, /deliberately not needed \(60\/h anonymous\)/);
});
