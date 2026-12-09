// Feature 114 (T008): the LCOV library every coverage step and the coverage check share (research R1).
// LCOV is the one format all four toolchains emit; these tests pin how it is read, made repository-relative,
// merged across tiers (a line is covered when ANY tier hit it, FR-002), filtered to what a project measures
// (FR-022), and stripped of mc-service's inline test modules (R5). A malformed report must raise, never read
// as an empty one: an empty report would let the check see "nothing executable" where the pipeline broke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  LcovError,
  dropRustTestModules,
  filter,
  normalize,
  parse,
  serialize,
  summarize,
  union,
} from '../lib/coverage/lcov.mjs';

const A = `TN:
SF:src/a.ts
DA:1,1
DA:2,0
DA:3,4
LF:3
LH:2
end_of_record
SF:src/b.ts
DA:10,0
end_of_record
`;

test('parse reads SF/DA records into per-file line hits', () => {
  const r = parse(A);
  assert.deepEqual([...r.keys()], ['src/a.ts', 'src/b.ts']);
  assert.deepEqual([...r.get('src/a.ts')], [[1, 1], [2, 0], [3, 4]]);
  assert.deepEqual([...r.get('src/b.ts')], [[10, 0]]);
});

test('parse tolerates CRLF, blank lines and the optional FN/BRDA records', () => {
  const r = parse('SF:x.py\r\nFN:1,f\r\nDA:1,2\r\nBRDA:1,0,0,1\r\n\r\nend_of_record\r\n');
  assert.deepEqual([...r.get('x.py')], [[1, 2]]);
});

test('a malformed report raises LcovError naming the problem', () => {
  assert.throws(() => parse('DA:1,1\nend_of_record\n'), (e) => e instanceof LcovError && /DA before SF/.test(e.message));
  assert.throws(() => parse('SF:a\nDA:x,1\nend_of_record\n'), (e) => e instanceof LcovError && /line 2/.test(e.message));
  assert.throws(() => parse('SF:a\nDA:1,1\n'), (e) => e instanceof LcovError && /end_of_record/.test(e.message));
});

test('an empty report raises: absence of data is never "nothing executable"', () => {
  assert.throws(() => parse(''), (e) => e instanceof LcovError && /no SF record/.test(e.message));
});

test('normalize makes absolute and project-relative paths repository-relative', () => {
  const r = parse(`SF:/repo/frontend/mcm-app/src/a.ts\nDA:1,1\nend_of_record\nSF:src/b.py\nDA:1,0\nend_of_record\nSF:frontend/mcm-app/src/c.ts\nDA:1,1\nend_of_record\n`);
  const n = normalize(r, { repoRoot: '/repo', projectRoot: 'frontend/mcm-app' });
  assert.deepEqual([...n.keys()], ['frontend/mcm-app/src/a.ts', 'frontend/mcm-app/src/b.py', 'frontend/mcm-app/src/c.ts']);
});

test('normalize rejects an absolute path outside the repository', () => {
  const r = parse('SF:/elsewhere/x.ts\nDA:1,1\nend_of_record\n');
  assert.throws(() => normalize(r, { repoRoot: '/repo', projectRoot: 'p' }), (e) => e instanceof LcovError && /outside the repository/.test(e.message));
});

test('union: a line is covered when any report hit it, and executable when any report has it (FR-002)', () => {
  const u = union(parse('SF:f\nDA:1,0\nDA:2,0\nend_of_record\n'), parse('SF:f\nDA:2,3\nDA:5,0\nend_of_record\nSF:g\nDA:1,1\nend_of_record\n'));
  assert.deepEqual([...u.get('f')], [[1, 0], [2, 3], [5, 0]]);
  assert.deepEqual([...u.get('g')], [[1, 1]]);
});

test('filter keeps measured files minus exclusions, with globs relative to the project root (FR-022)', () => {
  const r = parse(
    ['p/src/a.ts', 'p/src/a.test.ts', 'p/src/t.d.ts', 'p/src/__mocks__/m.ts', 'p/tests/x.ts', 'q/src/z.ts']
      .map((f) => `SF:${f}\nDA:1,1\nend_of_record\n`).join(''),
  );
  const f = filter(r, { root: 'p', measured: ['src/**/*.{ts,tsx}'], exclude: ['src/**/*.d.ts', 'src/**/__mocks__/**', 'src/**/*.test.{ts,tsx}'] });
  assert.deepEqual([...f.keys()], ['p/src/a.ts']);
});

test('dropRustTestModules removes lines from the first #[cfg(test)] mod to end of file (R5)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cov-rs-'));
  try {
    mkdirSync(join(dir, 'b/src'), { recursive: true });
    writeFileSync(join(dir, 'b/src/lib.rs'), ['pub fn f() {}', '', '#[cfg(test)]', 'mod tests {', '    #[test]', '    fn t() {}', '}'].join('\n'));
    writeFileSync(join(dir, 'b/src/attr.rs'), ['pub fn g() {}', '#[cfg(test)]', '#[allow(unused)]', 'mod tests {', '}'].join('\n'));
    writeFileSync(join(dir, 'b/src/plain.rs'), ['pub fn h() {}', '#[cfg(test)]', 'use x::y;'].join('\n'));
    const r = parse(
      'SF:b/src/lib.rs\nDA:1,1\nDA:4,1\nDA:6,1\nend_of_record\n' +
        'SF:b/src/attr.rs\nDA:1,0\nDA:4,1\nend_of_record\n' +
        'SF:b/src/plain.rs\nDA:1,1\nDA:3,1\nend_of_record\n',
    );
    const d = dropRustTestModules(r, { repoRoot: dir });
    assert.deepEqual([...d.get('b/src/lib.rs')], [[1, 1]]);
    assert.deepEqual([...d.get('b/src/attr.rs')], [[1, 0]], 'an attribute between #[cfg(test)] and mod still opens a test module');
    assert.deepEqual([...d.get('b/src/plain.rs')], [[1, 1], [3, 1]], 'a #[cfg(test)] on a non-mod item is not a test module');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('summarize counts executable and hit lines under an optional file predicate', () => {
  const r = parse(A);
  assert.deepEqual(summarize(r), { lines: 4, hit: 2 });
  assert.deepEqual(summarize(r, (f) => f === 'src/b.ts'), { lines: 1, hit: 0 });
});

test('serialize round-trips through parse with LF/LH totals', () => {
  const text = serialize(parse(A));
  assert.match(text, /SF:src\/a\.ts\nDA:1,1\nDA:2,0\nDA:3,4\nLF:3\nLH:2\nend_of_record/);
  assert.deepEqual(parse(text), parse(A));
});
