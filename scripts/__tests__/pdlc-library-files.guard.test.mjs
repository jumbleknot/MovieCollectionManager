// The nine files MCM shares with BELAY's pdlc (0.2.11 since feature 111; feature 110, contracts/adapters.md §6). BELAY publishes their
// paths and hashes in mcp-servers/pdlc/contract/library-files.json; MCM keeps a byte copy of that list in
// fixtures/pdlc-contract/library-files.json (provenance in fixtures/pdlc-contract/SOURCE.md). pdlc's check_setup
// compares the same way: sha256 after CRLF→LF. A shared file is never edited here, not even by a comment line: MCM's
// own behaviour lives in its own files (e.g. scripts/backlog.mjs's forge port). To move to a new BELAY release, copy
// the list and the files across unchanged in one change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MANIFEST = join(ROOT, 'scripts', '__tests__', 'fixtures', 'pdlc-contract', 'library-files.json');

const hashOf = (text) => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

/** Each listed file's state under `root`: in_step, differs or missing. */
export function compareLibraryFiles(root, manifest) {
  return manifest.files.map(({ path, sha256 }) => {
    const file = join(root, path);
    if (!existsSync(file)) return { path, state: 'missing' };
    return { path, state: hashOf(readFileSync(file, 'utf8')) === sha256 ? 'in_step' : 'differs' };
  });
}

// FR-001, FR-003, SC-001, SC-002
test('every shared pdlc file is byte-identical to BELAY\'s list', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));
  assert.equal(manifest.files.length, 9, 'BELAY pdlc 0.2.11 lists nine files');
  const off = compareLibraryFiles(ROOT, manifest).filter((r) => r.state !== 'in_step');
  assert.deepEqual(off, [], `out of step with BELAY's list (copy BELAY's file unchanged; never edit it here):\n${off.map((r) => `  ${r.state} ${r.path}`).join('\n')}`);
});

// FR-003, SC-002
test('compareLibraryFiles names a changed file and a missing file', () => {
  const root = mkdtempSync(join(tmpdir(), 'pdlc-library-files-'));
  try {
    const files = { 'scripts/lib/a.mjs': 'export const a = 1;\n', 'scripts/lib/b.mjs': 'export const b = 2;\r\n', 'x/c.json': '{}\n' };
    for (const [p, text] of Object.entries(files)) { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); }
    const manifest = { files: Object.entries(files).map(([path, text]) => ({ path, sha256: hashOf(text) })) };
    assert.deepEqual(compareLibraryFiles(root, manifest).map((r) => r.state), ['in_step', 'in_step', 'in_step'], 'CRLF is normalised');
    appendFileSync(join(root, 'scripts/lib/a.mjs'), ' ');
    unlinkSync(join(root, 'x/c.json'));
    assert.deepEqual(compareLibraryFiles(root, manifest), [
      { path: 'scripts/lib/a.mjs', state: 'differs' },
      { path: 'scripts/lib/b.mjs', state: 'in_step' },
      { path: 'x/c.json', state: 'missing' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// FR-007 (feature 111): pdlc 0.2.11's check_setup stops warning numbered_branches_unscoped when the git extension's
// config declares MCM's feature 108 numbering patch. A reinstall of the extension re-copies that file, so this fails if
// the key is lost; and the declaration is only true while both patched scripts still carry their edit.
test('the git extension config declares MCM\'s numbering patch to pdlc', () => {
  const config = readFileSync(join(ROOT, '.specify', 'extensions', 'git', 'git-config.yml'), 'utf8');
  assert.match(config, /^pdlc_numbering_patched: true\s*$/m, 'git-config.yml lacks pdlc_numbering_patched: true');
  for (const script of ['bash/create-new-feature-branch.sh', 'powershell/create-new-feature-branch.ps1']) {
    const text = readFileSync(join(ROOT, '.specify', 'extensions', 'git', 'scripts', script), 'utf8');
    assert.ok(text.includes('MCM local edit (feature 108)'), `${script} lost its numbering patch, so the declaration is false`);
  }
});
