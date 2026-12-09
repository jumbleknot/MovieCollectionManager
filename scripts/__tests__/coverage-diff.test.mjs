// Feature 114 (T010, research R12): the determinism probe. A tier counts toward the gates only if the same commit
// always executes the same lines (FR-003); this compares the covered-line sets of two LCOV runs and exits 1 on any
// difference, so a tier's determinism is measured rather than assumed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'coverage-diff.mjs');

function run(a, b, extra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'cov-diff-'));
  try {
    writeFileSync(join(dir, 'a.lcov'), a);
    writeFileSync(join(dir, 'b.lcov'), b);
    return spawnSync(process.execPath, [SCRIPT, ...extra, join(dir, 'a.lcov'), join(dir, 'b.lcov')], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('identical covered-line sets exit 0, even when hit counts differ', () => {
  const r = run('SF:f\nDA:1,1\nDA:2,0\nend_of_record\n', 'SF:f\nDA:1,7\nDA:2,0\nend_of_record\n');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DA sets identical/);
});

test('a line covered in one run and not the other exits 1 and names it', () => {
  const r = run('SF:f\nDA:1,1\nDA:2,0\nend_of_record\n', 'SF:f\nDA:1,1\nDA:2,3\nend_of_record\n');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /f:2 covered in b only/);
});

test('a line executable in one run only is a difference', () => {
  const r = run('SF:f\nDA:1,1\nend_of_record\n', 'SF:f\nDA:1,1\nDA:9,0\nend_of_record\n');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /f:9 executable in b only/);
});

test('an unknown flag or a missing argument is a usage error (exit 2), never a comparison', () => {
  assert.equal(run('SF:f\nDA:1,1\nend_of_record\n', 'SF:f\nDA:1,1\nend_of_record\n', ['--quiet']).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'only-one.lcov'], { encoding: 'utf8' }).status, 2);
});

test('an unreadable report exits 2 rather than comparing empty sets', () => {
  const r = run('', 'SF:f\nDA:1,1\nend_of_record\n');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /empty/);
});
