// Feature 114 (T023): the integration guard's `--coverage` mode.
//
// The guard decides its cargo commands in a pure `plan(argv, {binaries, env})`, so these cases
// record the commands without invoking cargo. The executed-count rule (a binary that runs 0 tests
// fails) lives in `verdict()`, which is shared by both modes, so coverage cannot weaken it.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { plan, verdict } from '../mc-service-integration-guard.mjs';

const BINARIES = ['auth_it', 'movies_it'];
const MANIFEST = 'backend/mc-service/Cargo.toml';

test('without --coverage the cargo command is byte-identical to the pre-114 guard (FR-005)', () => {
  const p = plan([], { binaries: BINARIES, env: {} });
  assert.equal(p.coverage, false);
  assert.equal(p.targeted, false);
  assert.deepEqual(p.commands, [
    {
      cmd: 'cargo',
      args: ['test', '--manifest-path', MANIFEST, '--test', 'auth_it', '--test', 'movies_it', '--', '--test-threads=1'],
      parse: true,
    },
  ]);
});

test('passthrough args still mark a targeted run and reach libtest after the separator', () => {
  const p = plan(['some_test'], { binaries: BINARIES, env: {} });
  assert.equal(p.targeted, true);
  assert.deepEqual(p.commands[0].args.slice(-2), ['--test-threads=1', 'some_test']);
});

test('--coverage runs the binaries under cargo llvm-cov --no-report, still serial', () => {
  const p = plan(['--coverage'], { binaries: BINARIES, env: {} });
  assert.equal(p.coverage, true);
  assert.equal(p.targeted, false, '--coverage is the guard’s own flag, not a test filter');
  const [run] = p.commands;
  assert.deepEqual(run.args, [
    'llvm-cov',
    '--no-report',
    '--remap-path-prefix',
    '--manifest-path',
    MANIFEST,
    '--test',
    'auth_it',
    '--test',
    'movies_it',
    '--',
    '--test-threads=1',
  ]);
  assert.equal(run.parse, true, 'the executed-count rule applies to the coverage run too');
});

test('--coverage then writes one LCOV report into the coverage-run directory', () => {
  const p = plan(['--coverage'], { binaries: BINARIES, env: {} });
  assert.equal(p.commands.length, 2);
  assert.deepEqual(p.commands[1], {
    cmd: 'cargo',
    args: [
      'llvm-cov',
      'report',
      '--manifest-path',
      MANIFEST,
      '--lcov',
      '--output-path',
      'coverage/mc-service/integration/lcov.info',
      '--ignore-filename-regex',
      '(/tests/|/adapters/feature_flags/registry[.]rs$)',
      // Workspace-relative SF paths: the guard runs in a container that mounts the repo at /work,
      // so absolute paths would not lie inside the host checkout coverage-run.mjs normalizes against.
      '--remap-path-prefix',
    ],
    parse: false,
  });
  const viaRun = plan(['--coverage'], { binaries: BINARIES, env: { COVERAGE_RUN_DIR: '/abs/out/mc-service/integration' } });
  assert.equal(viaRun.commands[1].args[6], '/abs/out/mc-service/integration/lcov.info');
});

test('a binary that executes 0 tests still fails, in either mode', () => {
  const ok = 'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out;\n'.repeat(2);
  const oneEmpty =
    'test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out;\n' +
    'test result: ok. 0 passed; 0 failed; 4 ignored; 0 measured; 0 filtered out;\n';
  assert.equal(verdict(ok, BINARIES.length).ok, true);
  assert.equal(verdict(oneEmpty, BINARIES.length).ok, false);
  assert.equal(verdict('', BINARIES.length).ok, false);
});
