// Feature 114: scripts/coverage-gate.mjs — the `app-ci / coverage` check.
//
// Fixtures are generated into a temp directory per test rather than committed: the repository
// ignores `lcov.info` and `coverage/` (the real outputs), and the gate reads exactly those names.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const GATE = join(REPO_ROOT, 'scripts', 'coverage-gate.mjs');

const dirs = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true });
});

/** {file: {line: hits}} → LCOV text. */
function lcov(files) {
  const out = [];
  for (const [file, lines] of Object.entries(files)) {
    out.push(`SF:${file}`);
    for (const [ln, h] of Object.entries(lines)) out.push(`DA:${ln},${h}`);
    const lh = Object.values(lines).filter((h) => h > 0).length;
    out.push(`LF:${Object.keys(lines).length}`, `LH:${lh}`, 'end_of_record');
  }
  return `${out.join('\n')}\n`;
}

/** Write one tier result the way an artifact download lays it out: <artifact>/<project>/<tier>/… */
function result(root, artifact, { project, tier, outcome = 'passed', source = 'in-process', files }) {
  const dir = join(root, artifact, project, tier);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ project, tier, outcome, tool: 'fixture', source }));
  if (files) writeFileSync(join(dir, 'lcov.info'), lcov(files));
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'coverage-gate-'));
  dirs.push(root);
  // mcm-app: 8 non-shell lines (unit hits 4, the container half adds 2 more) and 2 shell lines (1 hit).
  result(root, 'coverage-affected', {
    project: 'mcm-app',
    tier: 'unit',
    files: {
      'frontend/mcm-app/src/bff-server/a.ts': { 1: 1, 2: 1, 3: 0, 4: 0 },
      'frontend/mcm-app/src/utils/b.ts': { 1: 1, 2: 1, 3: 0, 4: 0 },
      'frontend/mcm-app/src/app/index.tsx': { 1: 1, 2: 0 },
    },
  });
  result(root, 'coverage-app-e2e', {
    project: 'mcm-app',
    tier: 'integration-container',
    source: 'container',
    // Line 9 (an import V8 maps but Istanbul does not count) and c.ts (no in-process line set) must
    // NOT enter the denominator: the container half only marks lines the in-process tiers measure.
    files: {
      'frontend/mcm-app/src/bff-server/a.ts': { 1: 0, 2: 0, 3: 3, 4: 1, 9: 1 },
      'frontend/mcm-app/src/bff-server/c.ts': { 1: 1 },
    },
  });
  // movie-mcp: unit 2/4, integration 1/4 (overlapping line 1) → gated 2/4… plus line 3 from integration.
  result(root, 'coverage-affected', {
    project: 'movie-mcp',
    tier: 'unit',
    files: { 'mcp-servers/movie-mcp/src/server.py': { 1: 1, 2: 1, 3: 0, 4: 0 } },
  });
  result(root, 'coverage-app-e2e', {
    project: 'movie-mcp',
    tier: 'integration',
    files: { 'mcp-servers/movie-mcp/src/server.py': { 1: 1, 2: 0, 3: 1, 4: 0 } },
  });
  return root;
}

const run = (...args) => spawnSync(process.execPath, [GATE, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });

test('--report-only prints each project’s gated figure, mcm-app’s shell split, and tier contributions', () => {
  const r = run('--results', fixture(), '--base', 'HEAD', '--report-only');
  assert.equal(r.status, 0, r.stderr);
  const line = (name) => r.stdout.split('\n').find((l) => l.startsWith(`${name} `)) ?? '';

  // mcm-app gated = union of unit + the container half of integration: non-shell 6/8, shell 1/2.
  assert.match(line('mcm-app'), /gated 70\.0% \(7\/10\)/);
  assert.match(line('mcm-app'), /non-shell 75\.0% \(6\/8\)/);
  assert.match(line('mcm-app'), /shell 50\.0% \(1\/2\)/);
  // Contributions are each tier's covered lines over the project's gated denominator.
  assert.match(line('mcm-app'), /unit 50\.0%/);
  assert.match(line('mcm-app'), /integration 20\.0%/);

  assert.match(line('movie-mcp'), /gated 75\.0% \(3\/4\)/);
  assert.match(line('movie-mcp'), /unit 50\.0%, integration 50\.0%/);
  assert.doesNotMatch(line('movie-mcp'), /shell/, 'only mcm-app has a shell split');
});

test('--report-only still exits 0 with a project missing or a tier failed, and says so', () => {
  const root = fixture();
  result(root, 'coverage-mc-service-checks', { project: 'mc-service', tier: 'unit', outcome: 'failed' });
  const r = run('--results', root, '--base', 'HEAD', '--report-only');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^mc-service .*tests failed in tier unit/m);
  assert.match(r.stdout, /^web-api-mcp .*no coverage result/m);
});

test('an unknown flag is a usage error (exit 2), never ignored', () => {
  const r = run('--results', fixture(), '--base', 'HEAD', '--report-only', '--dry-run');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/i);
});

test('a missing --results is a usage error (exit 2)', () => {
  const r = run('--base', 'HEAD', '--report-only');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--results/);
});
