// Item #1304: the lockfile moves a red lock-file refresh is posted with. Pure parsing and ranking; the controller's
// once-per-head posting is tested in dependency-automerge.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePnpmLock, parseTomlLock, parserFor, diffLocks, moveClass, renderReport, reportMarker, postLockfileReport } from '../lib/lockfile-diff.mjs';
import * as ledger from '../lib/automerge-ledger.mjs';

const PNPM = (pkgs, directs = []) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
${directs.map((d) => `      ${d.startsWith('@') ? `'${d}'` : d}:\n        specifier: ^1\n        version: 1.0.0`).join('\n')}

packages:

${pkgs.map((k) => `  '${k}':\n    resolution: {integrity: sha512-x}\n`).join('\n')}
snapshots:

${pkgs.map((k) => `  '${k}(react@19.0.0)':\n    dependencies:\n      react: 19.0.0\n`).join('\n')}`;

const UV = (pkgs, own = 'agent', deps = [], dev = []) => `version = 1

[[package]]
name = "${own}"
version = "0.1.0"
source = { editable = "." }
dependencies = [
${deps.map((d) => `    { name = "${d}", marker = "sys_platform == 'linux'" },`).join('\n')}
]

[package.dev-dependencies]
dev = [
${dev.map((d) => `    { name = "${d}" },`).join('\n')}
]
${pkgs.map(([n, v]) => `
[[package]]
name = "${n}"
version = "${v}"
source = { registry = "https://pypi.org/simple" }
dependencies = [
    { name = "pydantic" },
]
`).join('')}`;

const CARGO = (pkgs, deps = []) => `version = 4

[[package]]
name = "mc-service"
version = "0.1.0"
dependencies = [
${deps.map((d) => ` "${d}",`).join('\n')}
]
${pkgs.map(([n, v]) => `
[[package]]
name = "${n}"
version = "${v}"
source = "registry+https://github.com/rust-lang/crates.io-index"
dependencies = [
 "libc",
]
`).join('')}`;

test('item #1304: pnpm v9 — package keys of every packages: section, snapshots ignored, importers are direct', () => {
  const { versions, direct } = parsePnpmLock(PNPM(['@scope/a@1.2.3', 'b@2.0.0', 'b@3.1.0', 'c@0.4.0(peer@1.0.0)'], ['@scope/a', 'b']));
  assert.deepEqual([...versions.get('@scope/a')], ['1.2.3']);
  assert.deepEqual([...versions.get('b')].sort(), ['2.0.0', '3.1.0']);
  assert.deepEqual([...versions.get('c')], ['0.4.0']);
  assert.equal(versions.has('react'), false, 'a snapshot dependency is not a package key');
  assert.deepEqual([...direct].sort(), ['@scope/a', 'b']);
});

test('item #1304: uv.lock — the editable package is not an update; its deps, dev group included, are direct; a marker is not a name', () => {
  const { versions, direct } = parseTomlLock(UV([['langchain-core', '1.9.5'], ['pydantic', '2.13.0']], 'agent', ['langchain-core'], ['ruff']));
  assert.equal(versions.has('agent'), false);
  assert.deepEqual([...versions.get('langchain-core')], ['1.9.5']);
  assert.deepEqual([...direct].sort(), ['langchain-core', 'ruff']);
});

test('item #1304: Cargo.lock — a package without source is the workspace; its bare-string deps are direct', () => {
  const { versions, direct } = parseTomlLock(CARGO([['openssl', '0.10.83'], ['libc', '0.2.180']], ['openssl', 'tokio 1.50.0']));
  assert.equal(versions.has('mc-service'), false);
  assert.deepEqual([...direct].sort(), ['openssl', 'tokio']);
  assert.deepEqual([...versions.get('libc')], ['0.2.180']);
});

test('item #1304: parserFor picks by file name and refuses anything else', () => {
  assert.equal(parserFor('pnpm-lock.yaml'), parsePnpmLock);
  assert.equal(parserFor('tools/openwiki-generator/pnpm-lock.yaml'), parsePnpmLock);
  assert.equal(parserFor('agents/movie-assistant/uv.lock'), parseTomlLock);
  assert.equal(parserFor('Cargo.lock'), parseTomlLock);
  assert.equal(parserFor('package.json'), null);
  assert.equal(parserFor('my-pnpm-lock.yaml.bak'), null);
});

test('item #1304: moveClass — a 0.x minor and a 0.0.x patch are majors', () => {
  assert.equal(moveClass('1.2.3', '2.0.0'), 'major');
  assert.equal(moveClass('1.2.3', '1.3.0'), 'minor');
  assert.equal(moveClass('1.2.3', '1.2.4'), 'patch');
  assert.equal(moveClass('0.14.6', '0.15.0'), 'major');
  assert.equal(moveClass('0.0.6', '0.0.7'), 'major');
  assert.equal(moveClass('300.6.1+3.6.3', '400.1.0+4.1.0'), 'major');
  assert.equal(moveClass('25.12.19', '25.12.19'), 'other');
  assert.equal(moveClass('git', '1.0.0'), 'other');
});

test('item #1304: diffLocks — direct first, then by move size; a dropped or added duplicate is not a major', () => {
  const before = parsePnpmLock(PNPM(['expo-server@58.1.1', 'leftpad@1.0.0', 'win@0.62.2', 'win@0.100.0', 'big@1.0.0', 'gone@1.0.0', 'same@1.0.0'], ['expo-server']));
  const after = parsePnpmLock(PNPM(['expo-server@58.1.2', 'leftpad@1.1.0', 'win@0.62.2', 'big@2.0.0', 'new@1.0.0', 'same@1.0.0'], ['expo-server']));
  const rows = diffLocks(before, after);
  assert.deepEqual(rows.map((r) => [r.name, r.cls, r.direct]), [
    ['expo-server', 'patch', true],
    ['big', 'major', false],
    ['leftpad', 'minor', false],
    ['new', 'added', false],
    ['gone', 'removed', false],
    ['win', 'removed', false],
  ]);
  assert.deepEqual(rows[0].from, ['58.1.1']);
  assert.deepEqual(rows[0].to, ['58.1.2']);
});

test('item #1304: the report caps rows per file, bolds directs, names a file it could not read, and is not a ledger record', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ name: `p${i}`, from: ['1.0.0'], to: ['1.0.1'], cls: 'patch', direct: i === 0 }));
  const body = renderReport({ pr: 7, head: 'a'.repeat(40), contexts: ['app-ci/affected'], files: [{ path: 'pnpm-lock.yaml', rows }, { path: 'Cargo.lock', rows: [] }, { path: 'uv.lock', error: 'GET raw/uv.lock answered 500' }], cap: 25 });
  assert.ok(body.startsWith(reportMarker(7, 'a'.repeat(40))));
  assert.match(body, /\*\*pnpm-lock\.yaml\*\* \(30 moved\)/);
  assert.match(body, /\| \*\*p0\*\* \| `1\.0\.0` \| `1\.0\.1` \| patch, direct \|/);
  assert.match(body, /\| p24 \|/);
  assert.doesNotMatch(body, /\| p25 \|/);
  assert.match(body, /… 5 more/);
  assert.match(body, /\*\*Cargo\.lock\*\*: no package changed version/);
  assert.match(body, /\*\*uv\.lock\*\*: not read \(GET raw\/uv\.lock answered 500\)/);
  assert.match(body, /`app-ci\/affected`/);
  const { records } = ledger.readRecords([{ body, user: { login: 'mcm-automerge' } }], { author: 'mcm-automerge' });
  assert.deepEqual(records, [], 'the marker is not the ledger trailer');
});

test('item #1304: postLockfileReport reads each lockfile at the merge base and the head, and never throws', async () => {
  const files = {
    'B:pnpm-lock.yaml': PNPM(['expo-server@58.1.1'], ['expo-server']),
    'H:pnpm-lock.yaml': PNPM(['expo-server@58.1.2'], ['expo-server']),
  };
  const posted = [];
  const reads = [];
  const io = {
    prFiles: async () => ['pnpm-lock.yaml', 'uv.lock', 'package.json'],
    readFileAt: async (path, ref) => {
      reads.push(`${ref}:${path}`);
      if (path === 'uv.lock') throw new Error('GET raw/uv.lock answered 500');
      return files[`${ref}:${path}`] ?? null;
    },
    postComment: async (n, body) => posted.push([n, body]),
  };
  const p = { number: 7, head: { sha: 'H' }, merge_base: 'B' };
  assert.equal(await postLockfileReport({ io }, { p, contexts: ['app-ci/affected'] }), true);
  assert.deepEqual(reads, ['B:pnpm-lock.yaml', 'H:pnpm-lock.yaml', 'B:uv.lock'], 'package.json is not a lockfile');
  assert.equal(posted[0][0], 7);
  assert.match(posted[0][1], /\| \*\*expo-server\*\* \| `58\.1\.1` \| `58\.1\.2` \| patch, direct \|/);
  assert.match(posted[0][1], /\*\*uv\.lock\*\*: not read/);

  const lines = [];
  const broken = { ...io, prFiles: async () => { throw new Error('GET pulls/7/files answered 502'); } };
  assert.equal(await postLockfileReport({ io: broken, log: (l) => lines.push(l) }, { p, contexts: [] }), false);
  assert.match(lines.join('\n'), /lockfile moves not posted: GET pulls\/7\/files answered 502/);

  posted.length = 0;
  lines.length = 0;
  assert.equal(await postLockfileReport({ io, dryRun: true, log: (l) => lines.push(l) }, { p, contexts: [] }), false);
  assert.deepEqual(posted, []);
  assert.match(lines.join('\n'), /\[dry-run\] would post the lockfile moves on #7: 1 package\(s\) across 2 lockfile\(s\)/);

  assert.equal(await postLockfileReport({ io, log: (l) => lines.push(l) }, { p: { ...p, merge_base: undefined }, contexts: [] }), false);
  assert.match(lines.at(-1), /no merge base/);
});
