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

// ── US1: the changed-lines gate (T039) ───────────────────────────────────────────────────────────
//
// Each case writes the PR's diff to a file (the gate's --diff-file seam, standing in for git diff)
// and the tier results the jobs would have uploaded. Bars come from the real policy: 80 / 50 (shell).

/** {file: [lines]} → unified diff text adding a non-comment statement on each line. */
function diffText(changes) {
  const out = [];
  for (const [file, lns] of Object.entries(changes)) {
    out.push(`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`);
    for (const ln of lns) out.push(`@@ -${ln},0 +${ln},1 @@`, `+statement_${ln}();`);
  }
  return `${out.join('\n')}\n`;
}

/** {line: hits} for lines 1..n with the listed lines hit. */
const hits = (n, hit) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, hit.includes(i + 1) ? 1 : 0]));

const PY = 'mcp-servers/movie-mcp/src/server.py';

/** movie-mcp with both gated tiers; `unit` / `integration` list the lines each hits in a 10-line file. */
function movieMcp(root, { unit = [], integration = [] }) {
  result(root, 'coverage-affected', { project: 'movie-mcp', tier: 'unit', files: { [PY]: hits(10, unit) } });
  result(root, 'coverage-app-e2e', { project: 'movie-mcp', tier: 'integration', files: { [PY]: hits(10, integration) } });
}

function gate(root, changes, ...extra) {
  const diff = join(root, 'pr.diff');
  writeFileSync(diff, diffText(changes));
  return run('--results', root, '--base', 'HEAD', '--diff-file', diff, ...extra);
}

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'coverage-gate-us1-'));
  dirs.push(d);
  return d;
};

test('changed lines: 4 of 5 covered (80%) passes', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4] });
  const r = gate(root, { [PY]: [1, 2, 3, 4, 5] });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /PASS movie-mcp changed lines \(non-shell\): 4 of 5 covered/);
});

test('changed lines: 3 of 5 fails and lists each uncovered file:line (SC-008)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3] });
  const r = gate(root, { [PY]: [1, 2, 3, 4, 5] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL movie-mcp changed lines \(non-shell\): 3 of 5 covered \(60(\.0)?%\) — bar 80%\. Uncovered:/);
  assert.match(r.stdout, new RegExp(`^  ${PY}:4$`, 'm'));
  assert.match(r.stdout, new RegExp(`^  ${PY}:5$`, 'm'));
  assert.match(r.stdout, /Add a unit or integration test that runs these lines\./);
});

test('changed lines: a line only the integration tier runs counts as covered', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3], integration: [4] });
  const r = gate(root, { [PY]: [1, 2, 3, 4, 5] });
  assert.equal(r.status, 0, r.stdout);
});

test('changed lines: a line only an informational tier runs counts as uncovered', () => {
  const root = tmp();
  const f = 'agents/movie-assistant/src/graph.py';
  result(root, 'coverage-affected', { project: 'movie-assistant', tier: 'unit', files: { [f]: hits(10, [1, 2, 3]) } });
  result(root, 'coverage-affected', { project: 'movie-assistant', tier: 'golden', files: { [f]: hits(10, []) } });
  result(root, 'coverage-app-e2e', { project: 'movie-assistant', tier: 'integration-live', files: { [f]: hits(10, [4, 5]) } });
  const r = gate(root, { [f]: [1, 2, 3, 4, 5] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL movie-assistant changed lines \(non-shell\): 3 of 5 covered/);
});

/** mcm-app with unit + in-process integration (gated). */
function mcmApp(root, files, integrationFiles = {}) {
  result(root, 'coverage-affected', { project: 'mcm-app', tier: 'unit', files });
  const zero = Object.fromEntries(Object.entries(files).map(([f, ls]) => [f, Object.fromEntries(Object.keys(ls).map((l) => [l, 0]))]));
  result(root, 'coverage-app-e2e', { project: 'mcm-app', tier: 'integration', files: { ...zero, ...integrationFiles } });
}
const SHELL = 'frontend/mcm-app/src/app/movies/index.tsx';
const LOGIC = 'frontend/mcm-app/src/utils/sort.ts';

test('changed lines: shell-only changes are judged at 50% (1 of 3 fails, 2 of 4 passes)', () => {
  const low = tmp();
  mcmApp(low, { [SHELL]: hits(10, [1]) });
  const r1 = gate(low, { [SHELL]: [1, 2, 3] });
  assert.equal(r1.status, 1);
  assert.match(r1.stdout, /FAIL mcm-app changed lines \(shell\): 1 of 3 covered .* — bar 50%/);

  const ok = tmp();
  mcmApp(ok, { [SHELL]: hits(10, [1, 2]) });
  const r2 = gate(ok, { [SHELL]: [1, 2, 3, 4] });
  assert.equal(r2.status, 0, r2.stdout);
});

test('changed lines: shell and non-shell are judged on their own bars, and both must pass', () => {
  const root = tmp();
  mcmApp(root, { [SHELL]: hits(10, [1]), [LOGIC]: hits(10, [1, 2, 3]) });
  const r = gate(root, { [SHELL]: [1, 2], [LOGIC]: [1, 2, 3, 4, 5] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /PASS mcm-app changed lines \(shell\): 1 of 2 covered/);
  assert.match(r.stdout, /FAIL mcm-app changed lines \(non-shell\): 3 of 5 covered/);
});

test('changed lines: no changed executable lines passes (FR-009)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1] });
  // Lines 40-41 are not in any tier's executable set (e.g. a docstring or blank lines).
  const r = gate(root, { [PY]: [40, 41] });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /PASS movie-mcp changed lines: no changed executable lines/);
});

test('changed lines: two changed lines with one uncovered fails and lists that one line', () => {
  const root = tmp();
  movieMcp(root, { unit: [1] });
  const r = gate(root, { [PY]: [1, 2] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, new RegExp(`^  ${PY}:2$`, 'm'));
  assert.doesNotMatch(r.stdout, new RegExp(`^  ${PY}:1$`, 'm'));
});

test('changed lines: one failing project fails the whole check', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5] });
  const f = 'mcp-servers/web-api-mcp/src/tools.py';
  result(root, 'coverage-affected', { project: 'web-api-mcp', tier: 'unit', files: { [f]: hits(10, []) } });
  result(root, 'coverage-app-e2e', { project: 'web-api-mcp', tier: 'integration', files: { [f]: hits(10, []) } });
  const r = gate(root, { [PY]: [1, 2, 3, 4, 5], [f]: [1, 2] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /PASS movie-mcp changed lines/);
  assert.match(r.stdout, /FAIL web-api-mcp changed lines/);
});

test('changed lines: a changed in-scope file absent from every coverage result fails "not measured"', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5] });
  const r = gate(root, { 'mcp-servers/movie-mcp/src/new_tool.py': [1, 2] });
  assert.equal(r.status, 1);
  assert.match(
    r.stdout,
    /FAIL movie-mcp: changed file mcp-servers\/movie-mcp\/src\/new_tool\.py is not in any coverage result/,
  );
});
