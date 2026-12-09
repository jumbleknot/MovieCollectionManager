// Feature 114 (T013): the collection wrapper every `coverage` Nx configuration runs its tier through.
//   node scripts/coverage-run.mjs --project <p> --tier <t> --tool <name> [--source in-process|container]
//                                 [--out-root <dir>] -- <test command…>
// It runs the tier's own test command unchanged (FR-005), exits with that command's exit code, then turns the
// tool's LCOV into a repository-relative, filtered one and writes the manifest the coverage check reads
// (data-model.md "Coverage result"). A missing or unreadable LCOV is never a passing manifest (FR-027).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { singleOutputFile } from '../coverage-run.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'coverage-run.mjs');

function run(args, command) {
  const out = mkdtempSync(join(tmpdir(), 'cov-run-'));
  try {
    const r = spawnSync(process.execPath, [SCRIPT, '--out-root', out, ...args, '--', process.execPath, '-e', command], { encoding: 'utf8' });
    const dir = join(out, args[args.indexOf('--project') + 1] ?? 'x', args[args.indexOf('--tier') + 1] ?? 'x');
    const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, lcov: read('lcov.info'), manifest: read('manifest.json') && JSON.parse(read('manifest.json')), dir, out };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// The fixture command writes its LCOV to the directory coverage-run hands it in COVERAGE_RUN_DIR.
const writes = (lcov, exit = 0) =>
  `require('fs').mkdirSync(process.env.COVERAGE_RUN_DIR,{recursive:true});require('fs').writeFileSync(process.env.COVERAGE_RUN_DIR+'/lcov.info',${JSON.stringify(lcov)});process.exit(${exit})`;

const PY = 'SF:src/tools.py\nDA:1,1\nDA:2,0\nend_of_record\nSF:tests/test_x.py\nDA:1,1\nend_of_record\n';

test('a passing tier: exit 0, LCOV made repository-relative and filtered, manifest passed', () => {
  const r = run(['--project', 'movie-mcp', '--tier', 'unit', '--tool', 'coverage.py'], writes(PY));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.lcov, /^SF:mcp-servers\/movie-mcp\/src\/tools\.py$/m);
  assert.doesNotMatch(r.lcov, /tests\/test_x\.py/, 'test files are excluded (FR-022)');
  assert.deepEqual(r.manifest, { project: 'movie-mcp', tier: 'unit', outcome: 'passed', tool: 'coverage.py', source: 'in-process' });
});

test('a failing test command: its exit code is kept and the manifest says failed', () => {
  const r = run(['--project', 'movie-mcp', '--tier', 'unit', '--tool', 'coverage.py'], writes(PY, 3));
  assert.equal(r.status, 3);
  assert.equal(r.manifest.outcome, 'failed');
});

test('a passing command that wrote no LCOV is errored and exits 1: never a passing manifest', () => {
  const r = run(['--project', 'movie-mcp', '--tier', 'unit', '--tool', 'coverage.py'], 'process.exit(0)');
  assert.equal(r.status, 1);
  assert.equal(r.manifest.outcome, 'errored');
  assert.match(r.manifest.reason, /no LCOV/);
});

test('a command that dies before writing its LCOV: the reason carries its exit code and last stderr line', () => {
  const r = run(['--project', 'movie-mcp', '--tier', 'unit', '--tool', 'coverage.py'],
    "process.stderr.write('noise\\nconvert: ENOENT browser dir\\n');process.exit(4)");
  assert.equal(r.status, 4);
  assert.equal(r.manifest.outcome, 'failed');
  assert.match(r.manifest.reason, /no LCOV .* \(exit 4: convert: ENOENT browser dir\)$/);
  assert.match(r.stderr, /noise/, 'the command stderr still reaches the log');
});

test('an unreadable LCOV is errored', () => {
  const r = run(['--project', 'movie-mcp', '--tier', 'unit', '--tool', 'coverage.py'], writes('DA:1,1\n'));
  assert.equal(r.status, 1);
  assert.equal(r.manifest.outcome, 'errored');
  assert.match(r.manifest.reason, /DA before SF/);
});

test('Jest: suite counts come from the last --outputFile, and a runtime-error suite is errored (R13)', () => {
  const cmd = (errors) =>
    `${writes('SF:components/a.tsx\nDA:1,1\nend_of_record\n')};`.replace('process.exit(0);', '') +
    `require('fs').writeFileSync(process.env.COVERAGE_RUN_DIR+'/r.json',JSON.stringify({numTotalTestSuites:5,numRuntimeErrorTestSuites:${errors}}))`;
  // the jest report path is taken from the command's own args, so CI's outcomes report and ours can coexist
  const out = mkdtempSync(join(tmpdir(), 'cov-run-'));
  try {
    const dir = join(out, 'design-system', 'unit');
    const go = (errors) =>
      spawnSync(process.execPath, [SCRIPT, '--out-root', out, '--project', 'design-system', '--tier', 'unit', '--tool', 'jest-v8', '--',
        process.execPath, '-e', cmd(errors), '--', '--json', `--outputFile=${join(dir, 'ignored.json')}`, `--outputFile=${join(dir, 'r.json')}`], { encoding: 'utf8' });
    let r = go(0);
    assert.equal(r.status, 0, r.stderr);
    let m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.deepEqual(m.suites, { total: 5, runtimeErrors: 0 });
    assert.equal(m.outcome, 'passed');
    r = go(2);
    assert.equal(r.status, 1);
    m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    assert.equal(m.outcome, 'errored');
    assert.match(m.reason, /2 suite\(s\) failed to load/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('--source container is recorded (mcm-app container half, research R4)', () => {
  const r = run(['--project', 'mcm-app', '--tier', 'integration-container', '--tool', 'mcr', '--source', 'container'], writes('SF:src/bff-server/a.ts\nDA:3,1\nend_of_record\n'));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.manifest.source, 'container');
  assert.match(r.lcov, /^SF:frontend\/mcm-app\/src\/bff-server\/a\.ts$/m);
});

test('an unknown flag, an unknown project or tier, or no command is a usage error (exit 2)', () => {
  assert.equal(run(['--project', 'movie-mcp', '--tier', 'unit', '--tool', 'x', '--verbose'], 'process.exit(0)').status, 2);
  assert.equal(run(['--project', 'nope', '--tier', 'unit', '--tool', 'x'], 'process.exit(0)').status, 2);
  assert.equal(run(['--project', 'movie-mcp', '--tier', 'e2e', '--tool', 'x'], 'process.exit(0)').status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--project', 'movie-mcp', '--tier', 'unit', '--tool', 'x'], { encoding: 'utf8' }).status, 2);
});

// Run 9290: the Nx coverage configuration writes `--outputFile={coverageDir}/jest-results.json`, and the
// CI step appends its own `--outputFile=<runner.temp>/…`. Jest parsed the two as an ARRAY and crashed in
// processResults AFTER all 425 tests passed. The last one (the caller's) wins; earlier ones are dropped.
test('a repeated --outputFile is collapsed to the last one, in both spellings', () => {
  assert.deepEqual(
    singleOutputFile(['--json', '--outputFile=/a.json', '--ci', '--json', '--outputFile', '/b.json']),
    ['--json', '--ci', '--json', '--outputFile', '/b.json'],
  );
  assert.deepEqual(singleOutputFile(['--outputFile', '/a.json', '--outputFile=/b.json']), ['--outputFile=/b.json']);
  assert.deepEqual(singleOutputFile(['--json', '--outputFile=/only.json']), ['--json', '--outputFile=/only.json']);
});
