// Feature 117 US2 (T014) — scripts/dependency-advisory-check.mjs, offline.
//
// The check scans main's dependencies with the existing SCA scanners and gate, posts a NON-required
// `dependency-advisories` status on the scanned sha, and files one backlog item per blocking advisory ID
// (none when an open item already carries the ID). Contract: specs/117-dependency-update-reliability/
// contracts/dependency-advisory-check.md. Every outside effect goes through an injected `io`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAdvisoryCheck, resolveCommand, advisoryItem, CONTEXT } from '../dependency-advisory-check.mjs';
import { loadAllowlist } from '../check-sast-findings.mjs';
import { ArgvError } from '../lib/argv-contract.mjs';

const SHA = 'a'.repeat(40);
const finding = (over = {}) => ({
  scanner: 'pnpm-audit',
  kind: 'sca',
  id: 'GHSA-aaaa-bbbb-cccc',
  title: 'Prototype pollution in left-pad',
  location: 'left-pad@1.2.3',
  ecosystem: 'npm',
  nativeSeverity: 'high',
  severity: 'High',
  scope: 'runtime',
  blocking: true,
  fixAvailable: '1.2.4',
  ...over,
});
const report = (findings, scanners = [{ scanner: 'pnpm-audit', ran: true, findingCount: findings.length, error: null }]) => ({
  schemaVersion: 1,
  generatedAtScope: 'full',
  scanners,
  findings,
});

/** An io double that records every outside effect. */
function fakeIo({ scan = { exitCode: 0, report: report([]) }, allowlist = [], open = {}, issueToken = true, statusToken = true, lockfiles = ['pnpm-lock.yaml'] } = {}) {
  const calls = { statuses: [], searches: [], created: [], lines: [] };
  let next = 900;
  return {
    calls,
    env: { sha: SHA, issueToken, statusToken, runUrl: 'http://forge/run/1' },
    scan: async () => scan,
    loadAllowlist: () => (typeof allowlist === 'function' ? allowlist() : allowlist),
    lockfilesFor: () => lockfiles,
    postStatus: async (s) => { calls.statuses.push(s); },
    listOpenItems: async (id) => { calls.searches.push(id); return open[id] ?? []; },
    createItem: async (item) => { calls.created.push(item); return { number: next++ }; },
    log: (line) => calls.lines.push(line),
  };
}

const lastLine = (io) => io.calls.lines.at(-1);

test('verdict success: a completed scan the gate passes posts success and exits 0', async () => {
  const io = fakeIo({ scan: { exitCode: 0, report: report([finding({ blocking: false, severity: 'Medium' })]) } });
  const r = await runAdvisoryCheck({ io });
  assert.equal(r.verdict, 'success');
  assert.equal(r.code, 0);
  assert.deepEqual(io.calls.statuses.map((s) => [s.sha, s.context, s.state]), [[SHA, 'dependency-advisories', 'success']]);
  assert.equal(io.calls.created.length, 0);
  assert.equal(lastLine(io), 'verdict=success findings=0 filed=0 existing=0');
});

test('verdict failure: an un-allowlisted blocking advisory posts failure, files one item, exits 1', async () => {
  const io = fakeIo({ scan: { exitCode: 0, report: report([finding()]) } });
  const r = await runAdvisoryCheck({ io });
  assert.equal(r.verdict, 'failure');
  assert.equal(r.code, 1);
  assert.equal(io.calls.statuses[0].state, 'failure');
  assert.match(io.calls.statuses[0].description, /1 blocking/);
  assert.deepEqual(io.calls.searches, ['GHSA-aaaa-bbbb-cccc']);
  assert.equal(io.calls.created.length, 1);
  const [item] = io.calls.created;
  assert.equal(item.title, 'Dependency advisory GHSA-aaaa-bbbb-cccc in left-pad (npm)');
  assert.deepEqual(item.labels, ['type/bug', 'priority/p1']);
  assert.match(lastLine(io), /^verdict=failure findings=1 filed=1 existing=0$/);
});

test('an allowlisted (time-boxed accepted) advisory does not fail the check — the existing gate decides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'adv-allow-'));
  try {
    const path = join(dir, 'allowlist.yaml');
    writeFileSync(path, `entries:\n  - scanner: pnpm-audit\n    id: GHSA-aaaa-bbbb-cccc\n    locationPattern: '^left-pad@'\n    justification: accepted until the fix ships\n    addedBy: owner\n    expiry: '2999-01-01'\n`);
    const io = fakeIo({ scan: { exitCode: 0, report: report([finding()]) }, allowlist: () => loadAllowlist(path) });
    const r = await runAdvisoryCheck({ io });
    assert.equal(r.verdict, 'success', JSON.stringify(io.calls.lines));
    assert.equal(io.calls.created.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unreachable advisory source gives error ("unable to check"), never success, and files nothing', async () => {
  const scanners = [{ scanner: 'cargo-audit', ran: false, findingCount: 0, error: '[cargo-audit] failed (exit 1) — advisory DB may be unreachable (fail-closed)' }];
  const io = fakeIo({ scan: { exitCode: 1, report: report([], scanners) } });
  const r = await runAdvisoryCheck({ io });
  assert.equal(r.verdict, 'error');
  assert.equal(r.code, 1);
  assert.equal(io.calls.statuses[0].state, 'error');
  assert.match(io.calls.statuses[0].description, /unable to check.*cargo-audit/i);
  assert.equal(io.calls.created.length, 0);
  assert.equal(io.calls.searches.length, 0);
  assert.match(lastLine(io), /^verdict=error findings=0 filed=0 existing=0/);
});

test('a scan that left no readable report, or an invalid allowlist, is error too', async () => {
  const noReport = fakeIo({ scan: { exitCode: 1, report: null } });
  assert.equal((await runAdvisoryCheck({ io: noReport })).verdict, 'error');

  const badAllow = fakeIo({ scan: { exitCode: 0, report: report([finding()]) }, allowlist: () => { throw new Error('allowlist entry #1 has a missing/blank "id"'); } });
  const r = await runAdvisoryCheck({ io: badAllow });
  assert.equal(r.verdict, 'error');
  assert.equal(badAllow.calls.created.length, 0);
});

test('one item per advisory ID: a second lockfile with the same ID files no second item', async () => {
  const io = fakeIo({ scan: { exitCode: 0, report: report([finding(), finding({ location: 'left-pad@1.2.2' }), finding({ id: 'RUSTSEC-2026-0001', scanner: 'cargo-audit', ecosystem: 'cargo', location: 'time@0.3.1', fixAvailable: null })]) } });
  const r = await runAdvisoryCheck({ io });
  assert.equal(r.findings, 3);
  assert.deepEqual(io.calls.created.map((i) => i.title), [
    'Dependency advisory GHSA-aaaa-bbbb-cccc in left-pad (npm)',
    'Dependency advisory RUSTSEC-2026-0001 in time (cargo)',
  ]);
  assert.match(io.calls.created[0].body, /1\.2\.3/);
  assert.match(io.calls.created[0].body, /1\.2\.2/);
});

test('no duplicate: an open item already carrying the ID means nothing is filed (same advisory on consecutive days)', async () => {
  const io = fakeIo({ scan: { exitCode: 0, report: report([finding()]) }, open: { 'GHSA-aaaa-bbbb-cccc': [{ number: 77, title: 'Dependency advisory GHSA-aaaa-bbbb-cccc in left-pad (npm)' }] } });
  const r = await runAdvisoryCheck({ io });
  assert.equal(r.verdict, 'failure');
  assert.equal(io.calls.created.length, 0);
  assert.equal(lastLine(io), 'verdict=failure findings=1 filed=0 existing=1');
});

test('the item body names package, installed version, fixed version or "none", the lockfiles and the run', () => {
  const item = advisoryItem([finding({ fixAvailable: null })], { lockfiles: ['pnpm-lock.yaml', 'tools/openwiki-generator/pnpm-lock.yaml'], runUrl: 'http://forge/run/7' });
  assert.equal(item.title, 'Dependency advisory GHSA-aaaa-bbbb-cccc in left-pad (npm)');
  for (const want of ['left-pad', '1.2.3', 'none', 'pnpm-lock.yaml', 'tools/openwiki-generator/pnpm-lock.yaml', 'http://forge/run/7']) {
    assert.ok(item.body.includes(want), `body lacks ${want}:\n${item.body}`);
  }
});

test('no issue token: the status is still posted, nothing is filed, and the exit code follows the verdict alone', async () => {
  const failing = fakeIo({ scan: { exitCode: 0, report: report([finding()]) }, issueToken: false });
  const r = await runAdvisoryCheck({ io: failing });
  assert.equal(r.code, 1, 'a failing scan stays red without a token');
  assert.equal(failing.calls.statuses[0].state, 'failure');
  assert.equal(failing.calls.created.length, 0);
  assert.equal(failing.calls.searches.length, 0);
  assert.match(lastLine(failing), /filed=0 reason=no issue token$/);

  const clean = fakeIo({ issueToken: false });
  assert.equal((await runAdvisoryCheck({ io: clean })).code, 0, 'a clean scan stays green without a token');
});

test('--dry-run writes nothing: no status, no item, and says what it would have written', async () => {
  const io = fakeIo({ scan: { exitCode: 0, report: report([finding()]) } });
  const r = await runAdvisoryCheck({ io, dryRun: true });
  assert.equal(r.verdict, 'failure');
  assert.equal(io.calls.statuses.length, 0);
  assert.equal(io.calls.created.length, 0);
  assert.ok(io.calls.lines.some((l) => /would post .*dependency-advisories.*failure/.test(l)), io.calls.lines.join('\n'));
  assert.ok(io.calls.lines.some((l) => /would file .*GHSA-aaaa-bbbb-cccc/.test(l)), io.calls.lines.join('\n'));
});

test('the status context is dependency-advisories', () => {
  assert.equal(CONTEXT, 'dependency-advisories');
});

test('arguments: --dry-run and --out are accepted; an unknown flag is a usage error that does nothing', () => {
  assert.deepEqual(resolveCommand([]), { command: 'run', dryRun: false, out: 'security/sast/reports/advisory-check' });
  assert.deepEqual(resolveCommand(['--dry-run', '--out', 'x']), { command: 'run', dryRun: true, out: 'x' });
  assert.equal(resolveCommand(['--help']).command, 'help');
  for (const bad of ['--dryrun', '--dry', '-n', '--out']) {
    assert.throws(() => resolveCommand([bad]), ArgvError, bad);
  }
});
