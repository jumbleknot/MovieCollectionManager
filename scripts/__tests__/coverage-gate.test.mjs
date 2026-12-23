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
  // Floors are not under test here (they are null in the real policy until T049): report them only.
  // The base policy is the real one too (no policy change under test), so no git history is read.
  const policy = join(REPO_ROOT, 'scripts', 'coverage-policy.json');
  return run('--results', root, '--base', 'HEAD', '--diff-file', diff, '--floors=report', '--base-policy-file', policy, ...extra);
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

// Feature 122 (PR #1331): cargo-llvm-cov emits only files holding a region (a function body), so a
// changed Rust file of declarations only is absent by construction. Real checkout files, since the
// gate reads the changed file to tell the two apart (tests run at the repository root).
const RS_MEASURED = 'backend/mc-service/src/config.rs';
function mcService(root) {
  result(root, 'coverage-affected', { project: 'mc-service', tier: 'unit', files: { [RS_MEASURED]: hits(10, [1, 2]) } });
  result(root, 'coverage-app-e2e', { project: 'mc-service', tier: 'integration', files: { [RS_MEASURED]: hits(10, [1]) } });
}

test('changed lines: an absent Rust file of declarations only (pub mod, a struct) is not a broken pipeline', () => {
  const root = tmp();
  mcService(root);
  const r = gate(root, { 'backend/mc-service/src/api/mod.rs': [1], 'backend/mc-service/src/api/state.rs': [2] });
  assert.doesNotMatch(r.stdout, /is not in any coverage result/);
  assert.match(r.stdout, /PASS mc-service changed lines/);
});

test('changed lines: an absent Rust file with a function still fails "not measured"', () => {
  const root = tmp();
  mcService(root);
  const r = gate(root, { 'backend/mc-service/src/application/feature_flags.rs': [1] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL mc-service: changed file backend\/mc-service\/src\/application\/feature_flags\.rs is not in any coverage result/);
});

test('rustHasNoRegions: a fn, a derive or a macro call can hold a region; one in a comment or string cannot', async () => {
  const { rustHasNoRegions } = await import('../lib/coverage/classify.mjs');
  assert.equal(rustHasNoRegions('pub mod a;\npub mod b;\n'), true);
  assert.equal(rustHasNoRegions('pub struct S {\n    pub x: u32,\n}\n'), true);
  assert.equal(rustHasNoRegions('// fn not_code() {}\n/* fn x() */\nconst S: &str = "fn y()";\npub mod a;\n'), true);
  assert.equal(rustHasNoRegions('pub fn f() {}\n'), false);
  assert.equal(rustHasNoRegions('#[derive(Debug)]\npub struct S;\n'), false);
  assert.equal(rustHasNoRegions('thread_local! { static X: u8 = 0; }\n'), false);
});

// ── US2: floors (T043) and policy changes (T044) ─────────────────────────────────────────────────
//
// A per-test policy derived from the real one, with the floors each case needs. No diff touches the
// projects here unless stated, so only the floor gate (and integrity) can fail.

import { readFileSync } from 'node:fs';

const REAL_POLICY = JSON.parse(readFileSync(join(REPO_ROOT, 'scripts', 'coverage-policy.json'), 'utf8'));

function policyFile(root, mutate, name = 'policy.json') {
  const pol = structuredClone(REAL_POLICY);
  mutate(pol);
  const file = join(root, name);
  writeFileSync(file, JSON.stringify(pol, null, 2));
  return file;
}

/** The gate over results + policy, with an empty diff unless `changes` is given. */
function judge(root, policy, { changes = {}, extra = [] } = {}) {
  const diff = join(root, 'pr.diff');
  writeFileSync(diff, diffText(changes));
  return run('--results', root, '--base', 'HEAD', '--diff-file', diff, '--policy', policy, '--base-policy-file', policy, ...extra);
}

const floorAt = (project, value) => (pol) => {
  pol.projects[project].floor = value;
};

test('floor: at or above the floor passes', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5] }); // 50%
  const r = judge(root, policyFile(root, floorAt('movie-mcp', 50)));
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /PASS movie-mcp floor: gated 50(\.0)?% ≥ floor 50%/);
});

test('floor: below fails stating the project, floor, figure and per-tier figures (FR-015)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4], integration: [1] }); // 40%
  const r = judge(root, policyFile(root, floorAt('movie-mcp', 48)));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL movie-mcp floor: gated 40(\.0)?% < floor 48% \(unit 40(\.0)?%, integration 10(\.0)?%\)/);
  assert.match(r.stdout, /lower the floor with a decisions\[\] entry/);
});

test('floor: deleting covered code while staying at or above the floor passes', () => {
  const root = tmp();
  // 3 of 5 lines left after deletions, all covered → 60% ≥ 50%.
  result(root, 'coverage-affected', { project: 'movie-mcp', tier: 'unit', files: { [PY]: hits(5, [1, 2, 3]) } });
  result(root, 'coverage-app-e2e', { project: 'movie-mcp', tier: 'integration', files: { [PY]: hits(5, []) } });
  const r = judge(root, policyFile(root, floorAt('movie-mcp', 50)), { changes: {} });
  assert.equal(r.status, 0, r.stdout);
});

test('floor: a measured project with no recorded floor fails (FR-019)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5] });
  const r = judge(root, policyFile(root, floorAt('movie-mcp', null)));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL movie-mcp: no recorded floor in scripts\/coverage-policy\.json/);
});

test('floor: mcm-app’s shell and non-shell floors are judged separately (FR-011)', () => {
  const root = tmp();
  mcmApp(root, { [SHELL]: hits(10, [1]), [LOGIC]: hits(10, [1, 2, 3, 4, 5, 6, 7]) }); // shell 10%, non-shell 70%
  const pol = policyFile(root, (p) => {
    p.projects['mcm-app'].floors = { nonShell: 67, shell: 20 };
  });
  const r = judge(root, pol);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /PASS mcm-app floor \(non-shell\): gated 70(\.0)?% ≥ floor 67%/);
  assert.match(r.stdout, /FAIL mcm-app floor \(shell\): gated 10(\.0)?% < floor 20%/);
});

test('floor: floor + 2 passes and reports the raise due, rounded down (FR-016)', () => {
  const root = tmp();
  // 7 of 9 lines → 77.8%
  result(root, 'coverage-affected', { project: 'movie-mcp', tier: 'unit', files: { [PY]: hits(9, [1, 2, 3, 4, 5, 6, 7]) } });
  result(root, 'coverage-app-e2e', { project: 'movie-mcp', tier: 'integration', files: { [PY]: hits(9, []) } });
  const r = judge(root, policyFile(root, floorAt('movie-mcp', 75)));
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /NOTE movie-mcp: gated 77\.8% ≥ floor 75% \+ 2 — raise due at close-out \(to 77\)/);
});

test('floor: a measured but untouched project is judged on its floor only', () => {
  const root = tmp();
  movieMcp(root, { unit: [1] }); // 10%, and every changed-lines rule would also fail if it applied
  const r = judge(root, policyFile(root, floorAt('movie-mcp', 50)), { changes: { 'README.md': [1] } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL movie-mcp floor/);
  assert.doesNotMatch(r.stdout, /movie-mcp changed lines/);
});

test('floor: the 75% aspiration is a reference, never a failure (FR-026)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1] }); // 10%
  const r = judge(root, policyFile(root, floorAt('movie-mcp', 10)));
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /movie-mcp floor: .*aspiration 75%/);
});

test('floor: --floors=report prints floor verdicts but never fails on them', () => {
  const root = tmp();
  movieMcp(root, { unit: [1] });
  const r = judge(root, policyFile(root, floorAt('movie-mcp', null)), { extra: ['--floors=report'] });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /REPORT movie-mcp: no recorded floor/);
});

// Policy changes: head policy via --policy, base via --base-policy-file (an absent file = bootstrap).
function policyChange(baseMutate, headMutate) {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5, 6, 7, 8, 9], integration: [] }); // 90%
  const base = policyFile(root, baseMutate, 'base.json');
  const head = policyFile(root, headMutate, 'head.json');
  const diff = join(root, 'pr.diff');
  writeFileSync(diff, diffText({}));
  return run('--results', root, '--base', 'HEAD', '--diff-file', diff, '--policy', head, '--base-policy-file', base);
}
const decision = (over) => ({
  date: '2026-12-09',
  by: 'Architect (test)',
  project: 'movie-mcp',
  field: 'floor',
  from: 90,
  to: 88,
  reason: 'measured drop explained',
  ...over,
});

test('policy: a floor lowered with no decisions[] entry fails (FR-018)', () => {
  const r = policyChange(floorAt('movie-mcp', 90), floorAt('movie-mcp', 88));
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL policy: floor of movie-mcp lowered 90 → 88 with no decisions\[\] entry/);
});

test('policy: the same lowering with a matching decision passes', () => {
  const r = policyChange(floorAt('movie-mcp', 90), (p) => {
    p.projects['movie-mcp'].floor = 88;
    p.decisions.push(decision());
  });
  assert.equal(r.status, 0, r.stdout);
});

test('policy: a tier status change gated → informational with no entry fails (FR-004)', () => {
  const r = policyChange(floorAt('movie-mcp', 80), (p) => {
    p.projects['movie-mcp'].floor = 80;
    p.projects['movie-mcp'].tiers.integration = 'informational';
  });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL policy: tiers\.integration of movie-mcp changed gated → informational with no decisions\[\] entry/);
});

test('policy: an edited or removed earlier decision fails (decisions[] is append-only)', () => {
  const edited = policyChange(floorAt('movie-mcp', 80), (p) => {
    p.projects['movie-mcp'].floor = 80;
    p.decisions[0].reason = 'rewritten';
  });
  assert.equal(edited.status, 1);
  assert.match(edited.stdout, /FAIL policy: decisions\[\] is append-only/);
  const removed = policyChange(floorAt('movie-mcp', 80), (p) => {
    p.projects['movie-mcp'].floor = 80;
    p.decisions.splice(0, 1);
  });
  assert.equal(removed.status, 1);
  assert.match(removed.stdout, /FAIL policy: decisions\[\] is append-only/);
});

test('policy: at bootstrap a floor below its FR-014 lower bound needs an initial-floor decision', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5] }); // 50%
  const head = policyFile(root, floorAt('movie-mcp', 45), 'head.json');
  const diff = join(root, 'pr.diff');
  writeFileSync(diff, diffText({}));
  const missing = join(root, 'no-base-policy.json'); // absent: main has no policy yet
  const r = run('--results', root, '--base', 'HEAD', '--diff-file', diff, '--policy', head, '--base-policy-file', missing);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL policy: initial floor of movie-mcp is 45, below its FR-014 lower bound 48, with no initial-floor decision/);

  const ok = policyFile(root, (p) => {
    p.projects['movie-mcp'].floor = 45;
    p.decisions.push(decision({ field: 'initial-floor', from: 48, to: 45 }));
  }, 'head-ok.json');
  const r2 = run('--results', root, '--base', 'HEAD', '--diff-file', diff, '--policy', ok, '--base-policy-file', missing);
  assert.equal(r2.status, 0, r2.stdout);
});

// ── US5: informational and combined figures (T071) ───────────────────────────────────────────────

const MA = 'agents/movie-assistant/src/graph.py';

/** movie-assistant: gated unit + golden, plus (optionally) the informational live-integration tier. */
function movieAssistant(root, { unit, golden = [], live, liveManifest = {} }) {
  result(root, 'coverage-affected', { project: 'movie-assistant', tier: 'unit', files: { [MA]: hits(10, unit) } });
  result(root, 'coverage-affected', { project: 'movie-assistant', tier: 'golden', files: { [MA]: hits(10, golden) } });
  if (live) {
    const dir = join(root, 'coverage-app-e2e', 'movie-assistant', 'integration-live');
    result(root, 'coverage-app-e2e', { project: 'movie-assistant', tier: 'integration-live', files: { [MA]: hits(10, live) } });
    if (Object.keys(liveManifest).length) {
      const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...m, ...liveManifest }));
    }
  }
}

function informational(root, changes = {}, extra = []) {
  const pol = policyFile(root, (p) => {
    p.projects['movie-assistant'].floor = 50;
    p.projects['mcm-app'].floors = { nonShell: 10, shell: 10 };
  });
  return judge(root, pol, { changes, extra });
}

test('informational: a tier at 1% does not change the verdict (FR-038, SC-012)', () => {
  const root = tmp();
  movieAssistant(root, { unit: [1, 2, 3, 4, 5, 6, 7, 8], live: [1] }); // live 10% (1 line), gated 80%
  const r = informational(root, { [MA]: [1, 2, 3, 4, 5] });
  assert.equal(r.status, 0, r.stdout);
});

test('informational: figures render under "Informational (no gate, no target)" with combined', () => {
  const root = tmp();
  movieAssistant(root, { unit: [1, 2, 3, 4, 5, 6], live: [7, 8] });
  const r = informational(root);
  assert.match(r.stdout, /^Informational \(no gate, no target\)$/m);
  assert.match(r.stdout, /^movie-assistant integration-live: informational 20(\.0)?% \(2\/10\), combined 80(\.0)?% \(8\/10\)$/m);
});

test('informational: mcm-app’s informational figures are split into shell and non-shell', () => {
  const root = tmp();
  mcmApp(root, { [SHELL]: hits(10, [1]), [LOGIC]: hits(10, [1, 2]) });
  result(root, 'coverage-app-e2e', {
    project: 'mcm-app',
    tier: 'e2e-web-gate',
    source: 'container',
    files: { [SHELL]: hits(10, [1, 2, 3]), [LOGIC]: hits(10, [3]) },
  });
  const r = informational(root);
  assert.match(
    r.stdout,
    /^mcm-app e2e-web-gate: informational non-shell 10(\.0)?% \(1\/10\), shell 30(\.0)?% \(3\/10\); combined non-shell 30(\.0)?% \(3\/10\), shell 30(\.0)?% \(3\/10\)$/m,
  );
});

test('informational: an absent tier is "not measured: <reason>", never 0% (FR-039)', () => {
  const root = tmp();
  movieAssistant(root, { unit: [1, 2, 3, 4, 5, 6] });
  const r = informational(root);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^movie-assistant integration-live: not measured: no result from tier integration-live$/m);
  assert.doesNotMatch(r.stdout, /integration-live: informational 0/);
});

test('informational: a run with failures or flaky tests says so beside the figure', () => {
  const root = tmp();
  movieAssistant(root, { unit: [1, 2, 3, 4, 5, 6], live: [7], liveManifest: { outcome: 'failed', flaky: 2 } });
  const r = informational(root);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /^movie-assistant integration-live: informational .* \(run had 2 failures\/flaky\)$/m);
});

test('informational: the verdict file labels these rows informational (FR-041)', () => {
  const root = tmp();
  movieAssistant(root, { unit: [1, 2, 3, 4, 5, 6], live: [7, 8] });
  const out = join(root, 'out');
  const r = informational(root, {}, ['--out', out]);
  assert.equal(r.status, 0, r.stdout);
  const verdict = JSON.parse(readFileSync(join(out, 'coverage-verdict.json'), 'utf8'));
  assert.equal(verdict.result, 'pass');
  const ma = verdict.projects.find((p) => p.name === 'movie-assistant');
  assert.equal(ma.informational.length, 1);
  assert.equal(ma.informational[0].label, 'informational');
  assert.equal(ma.informational[0].tier, 'integration-live');
  assert.equal(ma.informational[0].state, 'measured');
});

// ── US3: integrity (T051) — a missing or broken result is a failure, never a smaller figure ──────────

test('integrity: a touched project missing one gated tier fails naming the project and tier (US3-AC2)', () => {
  const root = tmp();
  result(root, 'coverage-affected', { project: 'movie-mcp', tier: 'unit', files: { [PY]: hits(10, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) } });
  const r = gate(root, { [PY]: [1] });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /movie-mcp[^\n]*no coverage result from tier integration/);
});

test('integrity: an unreadable LCOV fails the same way', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], integration: [1] });
  writeFileSync(join(root, 'coverage-app-e2e', 'movie-mcp', 'integration', 'lcov.info'), 'DA:not-a-record\n');
  const r = gate(root, { [PY]: [1] });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /movie-mcp[^\n]*(no coverage result from tier integration|unreadable LCOV)/);
});

test('integrity: outcome failed fails "tests failed in tier <t>"', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], integration: [1] });
  result(root, 'coverage-app-e2e', { project: 'movie-mcp', tier: 'integration', outcome: 'failed', files: { [PY]: hits(10, [1]) } });
  const r = gate(root, { [PY]: [1] });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /movie-mcp[^\n]*tests failed in tier integration/);
});

test('integrity: runtime-error suites count as errored even when the manifest says passed (R13)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], integration: [1] });
  const m = join(root, 'coverage-affected', 'movie-mcp', 'unit', 'manifest.json');
  writeFileSync(m, JSON.stringify({ project: 'movie-mcp', tier: 'unit', outcome: 'passed', tool: 'fixture', source: 'in-process', suites: { total: 5, runtimeErrors: 2 } }));
  const r = gate(root, { [PY]: [1] });
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stdout, /movie-mcp[^\n]*tests errored in tier unit/);
});

test('integrity: a missing informational tier does not fail (FR-038)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], integration: [1] });
  const r = gate(root, { [PY]: [1] });
  assert.equal(r.status, 0, r.stdout);
});

test('integrity: every gated tier present → a per-tier contribution row (US3-AC1, FR-032)', () => {
  const root = tmp();
  movieMcp(root, { unit: [1, 2, 3, 4, 5, 6, 7, 8], integration: [1, 9] });
  const r = gate(root, { [PY]: [1] });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /movie-mcp[^\n]*unit 80(\.0)?%/);
  assert.match(r.stdout, /movie-mcp[^\n]*integration 20(\.0)?%/);
});
