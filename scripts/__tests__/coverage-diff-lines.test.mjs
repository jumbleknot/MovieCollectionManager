// Feature 114 (T038): changed-line extraction, scripts/lib/coverage/diff.mjs (research R7).
// Runs against a throwaway git repository built in a temp directory, so real `git diff` behaviour
// (renames, deletions, the merge-base) is what is tested, not a parser over hand-written text.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';

import { changedLines, parseDiff } from '../lib/coverage/diff.mjs';

let repo;
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const write = (file, text) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const lines = (n, prefix = 'line') => Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';
const asObject = (m) => Object.fromEntries([...m].map(([f, s]) => [f, [...s].sort((a, b) => a - b)]));

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'coverage-diff-lines-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  write('src/keep.ts', lines(10));
  write('src/moved.ts', lines(20, 'moved'));
  write('src/shrink.ts', lines(6));
  write('src/edit.py', lines(5));
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  // main moves on after the branch point: its change must NOT appear (the base is the merge-base).
  git('checkout', '-q', '-b', 'feature');
  git('checkout', '-q', 'main');
  write('src/main-only.ts', lines(3));
  git('add', '-A');
  git('commit', '-q', '-m', 'main moves on');
  git('checkout', '-q', 'feature');

  // modified line 3, added lines after 10
  write('src/keep.ts', lines(10).replace('line 3\n', 'line three\n') + 'added a\nadded b\n');
  // pure rename
  renameSync(join(repo, 'src/moved.ts'), join(repo, 'src/renamed.ts'));
  // deletion only
  write('src/shrink.ts', lines(6).replace('line 2\n', '').replace('line 5\n', ''));
  // a new TS file with blank and comment-only lines
  write(
    'src/new.ts',
    ['// a line comment', '', 'export const a = 1;', '/* block', ' * middle', ' */', 'export const b = 2; // trailing', ''].join('\n'),
  );
  // Python: no comment filter (the LCOV decides executability)
  write('src/edit.py', lines(5).replace('line 4\n', '# now a comment\n'));
  git('add', '-A');
  git('commit', '-q', '-m', 'feature');
});

after(() => rmSync(repo, { recursive: true, force: true }));

test('added and modified lines are reported per file, against the merge-base', () => {
  const got = asObject(changedLines({ base: 'main', head: 'HEAD', cwd: repo }));
  assert.deepEqual(got['src/keep.ts'], [3, 11, 12]);
  assert.equal(got['src/main-only.ts'], undefined, 'a change on main after the branch point is not this PR’s');
});

test('a pure rename reports no lines', () => {
  const got = asObject(changedLines({ base: 'main', head: 'HEAD', cwd: repo }));
  assert.equal(got['src/renamed.ts'], undefined);
  assert.equal(got['src/moved.ts'], undefined);
});

test('a deletion-only change reports none', () => {
  const got = asObject(changedLines({ base: 'main', head: 'HEAD', cwd: repo }));
  assert.equal(got['src/shrink.ts'], undefined);
});

test('JS/TS blank and comment-only lines are dropped; other languages are left to the LCOV', () => {
  const got = asObject(changedLines({ base: 'main', head: 'HEAD', cwd: repo }));
  assert.deepEqual(got['src/new.ts'], [3, 7]);
  assert.deepEqual(got['src/edit.py'], [4]);
});

test('parseDiff reads a saved unified diff (the gate’s --diff-file seam)', () => {
  const text = [
    'diff --git a/x.ts b/x.ts',
    '--- a/x.ts',
    '+++ b/x.ts',
    '@@ -1,0 +2,2 @@',
    '+const a = 1;',
    '+',
    'diff --git a/gone.ts b/gone.ts',
    'deleted file mode 100644',
    '--- a/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-x',
  ].join('\n');
  assert.deepEqual(asObject(parseDiff(text)), { 'x.ts': [2] });
});
