// feature-dir.mjs (feature 108; contracts/backlog-cli.md "The feature-dir hook"; research R4). Spec Kit finds the
// feature folder only from SPECIFY_FEATURE_DIRECTORY or .specify/feature.json. In MCM that file was tracked, so a
// branch cut from main (a spec published from Claude Desktop) carried main's pointer to the PREVIOUS feature, and
// /speckit-plan would plan the wrong spec. The resolver puts the branch's feature number ahead of feature.json.
//
// Order: env → the branch's leading NNN naming exactly one specs/NNN-*/spec.md → feature.json naming an existing
// spec → exit 2, writing nothing. Scratch git repositories; never this checkout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFeatureDir, main } from '../feature-dir.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function repo({ branch = '108-proposal-intake', specs = ['107-a', '108-proposal-intake'] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'feature-dir-'));
  git(root, 'init', '--quiet', '--initial-branch', 'main');
  mkdirSync(join(root, '.specify'), { recursive: true });
  writeFileSync(join(root, 'README.md'), 'x\n');
  for (const s of specs) {
    mkdirSync(join(root, 'specs', s), { recursive: true });
    writeFileSync(join(root, 'specs', s, 'spec.md'), `# ${s}\n`);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'init');
  if (branch !== 'main') git(root, 'checkout', '--quiet', '-b', branch);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const fj = (root) => join(root, '.specify', 'feature.json');
const capture = () => { const out = []; const err = []; return { out, err, log: (l) => out.push(l), error: (l) => err.push(l) }; };

test('SPECIFY_FEATURE_DIRECTORY wins over the branch and feature.json; nothing written', () => {
  const r = repo();
  try {
    writeFileSync(fj(r.root), '{"feature_directory":"specs/107-a"}');
    assert.deepEqual(resolveFeatureDir({ cwd: r.root, env: { SPECIFY_FEATURE_DIRECTORY: 'specs/107-a' } }), { featureDir: 'specs/107-a', source: 'env', wrote: false });
    assert.equal(readFileSync(fj(r.root), 'utf8'), '{"feature_directory":"specs/107-a"}');
  } finally { r.cleanup(); }
});

test('the branch\'s number beats a stale feature.json naming the previous feature (107), and rewrites it', () => {
  const r = repo();
  try {
    writeFileSync(fj(r.root), '{\n  "feature_directory": "specs/107-a"\n}\n');
    assert.deepEqual(resolveFeatureDir({ cwd: r.root, env: {} }), { featureDir: 'specs/108-proposal-intake', source: 'branch', wrote: true });
    assert.equal(readFileSync(fj(r.root), 'utf8'), '{"feature_directory":"specs/108-proposal-intake"}');
  } finally { r.cleanup(); }
});

test('a missing feature.json is written in Spec Kit\'s compact format', () => {
  const r = repo();
  try {
    assert.deepEqual(resolveFeatureDir({ cwd: r.root, env: {} }), { featureDir: 'specs/108-proposal-intake', source: 'branch', wrote: true });
    assert.equal(readFileSync(fj(r.root), 'utf8'), '{"feature_directory":"specs/108-proposal-intake"}');
  } finally { r.cleanup(); }
});

test('a feature.json already naming the branch\'s folder is left byte-for-byte alone', () => {
  const r = repo();
  try {
    writeFileSync(fj(r.root), '{\n  "feature_directory": "specs/108-proposal-intake"\n}\n');
    assert.deepEqual(resolveFeatureDir({ cwd: r.root, env: {} }), { featureDir: 'specs/108-proposal-intake', source: 'branch', wrote: false });
    assert.equal(readFileSync(fj(r.root), 'utf8'), '{\n  "feature_directory": "specs/108-proposal-intake"\n}\n');
  } finally { r.cleanup(); }
});

test('an item branch with a type prefix (chore/108-x) resolves by its number too', () => {
  const r = repo({ branch: 'chore/108-tidy' });
  try {
    assert.equal(resolveFeatureDir({ cwd: r.root, env: {} }).featureDir, 'specs/108-proposal-intake');
  } finally { r.cleanup(); }
});

test('two folders with the branch\'s number: exit 2, naming both, writing nothing', async () => {
  const r = repo({ specs: ['108-a', '108-b'] });
  try {
    const c = capture();
    assert.equal(await main([], { cwd: r.root, env: {}, ...c }), 2);
    assert.match(c.err.join('\n'), /specs\/108-a.*specs\/108-b/);
    assert.equal(existsSync(fj(r.root)), false);
  } finally { r.cleanup(); }
});

// FR-009 (feature 110): BELAY's spec-for-branch.mjs puts a folder named exactly like the branch ahead of the number.
test('a folder named exactly like the branch wins over another folder with its number', async () => {
  const r = repo({ branch: '108-a', specs: ['108-a', '108-b'] });
  try {
    const c = capture();
    assert.equal(await main([], { cwd: r.root, env: {}, ...c }), 0, c.err.join('\n'));
    assert.equal(JSON.parse(readFileSync(fj(r.root), 'utf8')).feature_directory, 'specs/108-a');
  } finally { r.cleanup(); }
});

test('no folder from any source: exit 2 with the reason and what to do, writing nothing', async () => {
  for (const branch of ['main', '109-nothing-here']) {
    const r = repo({ branch });
    try {
      const c = capture();
      assert.equal(await main([], { cwd: r.root, env: {}, ...c }), 2, branch);
      assert.match(c.err.join('\n'), /cannot tell which spec to plan/);
      assert.match(c.err.join('\n'), /SPECIFY_FEATURE_DIRECTORY/);
      assert.equal(existsSync(fj(r.root)), false, branch);
    } finally { r.cleanup(); }
  }
});

test('with no number on the branch, a feature.json naming an existing spec is used', () => {
  const r = repo({ branch: 'main' });
  try {
    writeFileSync(fj(r.root), '{"feature_directory":"specs/107-a"}');
    assert.deepEqual(resolveFeatureDir({ cwd: r.root, env: {} }), { featureDir: 'specs/107-a', source: 'feature.json', wrote: false });
  } finally { r.cleanup(); }
});

test('--print prints only the folder and writes nothing, even where a plain run would write', async () => {
  const r = repo();
  try {
    writeFileSync(fj(r.root), '{"feature_directory":"specs/107-a"}');
    const c = capture();
    assert.equal(await main(['--print'], { cwd: r.root, env: {}, ...c }), 0);
    assert.deepEqual(c.out, ['specs/108-proposal-intake']);
    assert.equal(readFileSync(fj(r.root), 'utf8'), '{"feature_directory":"specs/107-a"}');
  } finally { r.cleanup(); }
});

test('the plain CLI says where the folder came from; an unknown argument is exit 2', async () => {
  const r = repo();
  try {
    const c = capture();
    assert.equal(await main([], { cwd: r.root, env: {}, ...c }), 0);
    assert.match(c.out.join('\n'), /feature directory: specs\/108-proposal-intake \(from branch 108-proposal-intake; wrote \.specify\/feature\.json\)/);
    assert.equal(await main(['--bogus'], { cwd: r.root, env: {}, log: () => {}, error: () => {} }), 2);
  } finally { r.cleanup(); }
});
