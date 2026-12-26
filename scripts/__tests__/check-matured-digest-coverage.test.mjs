// Feature 121 (item #1313), FR-008 — every tag-and-digest pin is served from the record or excluded with a reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check } from '../check-matured-digest-coverage.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = resolve(REPO_ROOT, 'scripts/check-matured-digest-coverage.mjs');
const A = `sha256:${'a'.repeat(64)}`;
const FROM = `FROM node:26-bookworm@${A}\n`;
const STAMP = '# renovate-matured: 20261219173903\n';
const RENOVATE = JSON.parse(readFileSync(resolve(REPO_ROOT, 'renovate.json'), 'utf8'));

function problems(files, { exclusions = [], renovate = RENOVATE } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'matured-'));
  try {
    const all = { '.forgejo/matured-digest-exclusions.json': JSON.stringify({ exclusions }), 'renovate.json': JSON.stringify(renovate), ...files };
    for (const [f, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, f)), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    return check(root).problems;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('a stamped pin passes; an unstamped or malformed one fails with file and line', () => {
  assert.deepEqual(problems({ 'a/Dockerfile': STAMP + FROM }), []);
  assert.match(problems({ 'a/Dockerfile': `# x\n${FROM}` })[0], /^a\/Dockerfile:2 .*restamp --write/);
  assert.match(problems({ 'a/Dockerfile': `# renovate-matured: 2026\n${FROM}` })[0], /^a\/Dockerfile:2 /);
  assert.match(problems({ 'a/Dockerfile': `# renovate-matured: 20261399000000\n${FROM}` })[0], /not a time/);
});

test('an exclusion needs a reason, a pin to exclude, and a rule that keeps the pin refreshed', () => {
  const image = 'docker.io/library/node:26-bookworm';
  const files = { 'a/Dockerfile': FROM };
  const reenabled = structuredClone(RENOVATE);
  reenabled.packageRules.push({ matchManagers: ['dockerfile'], matchPackageNames: ['node'], matchUpdateTypes: ['digest'], enabled: true });
  assert.deepEqual(problems(files, { exclusions: [{ image, reason: 'no anonymous read' }], renovate: reenabled }), []);
  for (const reason of ['', '  ', undefined]) assert.match(problems(files, { exclusions: [{ image, reason }], renovate: reenabled })[0], /reason/);
  assert.match(problems(files, { exclusions: [{ image, reason: 'r' }] })[0], /never be refreshed/);
  assert.match(problems({ 'a/Dockerfile': STAMP + FROM }, { exclusions: [{ image: 'docker.io/library/gone:1', reason: 'r' }] })[0], /no pin/);
});

test('one digest of one tag has one stamp', () => {
  const found = problems({ 'a/Dockerfile': STAMP + FROM, 'b/Dockerfile': `# renovate-matured: 20261219173904\n${FROM}` });
  assert.match(found.join('\n'), /different stamps/);
});

test('a pin the Renovate manager would not extract fails, and so does a missing rule', () => {
  const without = (mutate) => { const r = structuredClone(RENOVATE); mutate(r); return problems({ 'a/Dockerfile': STAMP + FROM }, { renovate: r }); };
  assert.match(without((r) => { r.customManagers = r.customManagers.filter((m) => m.datasourceTemplate !== 'custom.digest-record'); })[0], /customManagers/);
  assert.match(without((r) => { r.customManagers.find((m) => m.datasourceTemplate === 'custom.digest-record').managerFilePatterns = ['/^x$/']; })[0], /would not read/);
  // The entry lives in renovate.yml; one here would replace it whole (Renovate merges one level deep).
  assert.match(without((r) => { r.customDatasources = { ...r.customDatasources, 'digest-record': { format: 'json' } }; })[0], /must not define digest-record/);
  assert.deepEqual(without((r) => { delete r.customDatasources; }), [], 'with no customDatasources at all nothing replaces renovate.yml\'s entry');
  assert.match(without((r) => { r.packageRules = r.packageRules.filter((p) => !p.matchDatasources?.includes('custom.digest-record')); })[0], /packageRules/);
});

test('the command: this repository passes, --selftest passes, an unknown argument exits 2', () => {
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  const real = run();
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /\d+ pin/);
  assert.equal(run('--selftest').status, 0);
  assert.equal(run('--self-test').status, 2);
});
