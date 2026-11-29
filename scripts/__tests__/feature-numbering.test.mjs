// Spec Kit's feature numbering ignores item branches (feature 108; contracts/feature-numbering.md; FR-040).
//
// The git extension's branch scripts number a new feature after the highest `specs/NNN-*` and EVERY branch name,
// reduced to its last path segment. MCM names item branches `<type>/<item>-<slug>`, so `chore/1129-security-cadence`
// read as feature 1129 and this feature was proposed as 1130 (measured 2026-11-29). BELAY's pdlc server runs the same
// script (dry run) to name a spec started from Claude Desktop, so the wrong number would also name that folder.
//
// The fix (an MCM local edit in both scripts, registered in check-speckit-overrides.mjs EXTENSION_EDITS): with no scope
// prefix configured, a name containing `/` does not count. With a prefix (`branch_prefix: team`), upstream behaviour is
// kept. Each case runs the REAL scripts — copied with the whole .specify/ tree into a scratch repository — in their
// dry-run JSON mode. PowerShell is required: a missing pwsh FAILS this test, never skips it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASH = '.specify/extensions/git/scripts/bash/create-new-feature-branch.sh';
const PWSH = '.specify/extensions/git/scripts/powershell/create-new-feature-branch.ps1';
const CONFIG = '.specify/extensions/git/git-config.yml';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function scratch({ branches, prefix = null }) {
  const root = mkdtempSync(join(tmpdir(), 'feature-numbering-'));
  git(root, 'init', '--quiet', '--initial-branch', 'main');
  cpSync(join(ROOT, '.specify'), join(root, '.specify'), { recursive: true, filter: (src) => !src.endsWith('feature.json') });
  if (prefix) appendFileSync(join(root, CONFIG), `\nbranch_prefix: ${prefix}\n`);
  mkdirSync(join(root, 'specs', '107-a'), { recursive: true });
  writeFileSync(join(root, 'specs', '107-a', 'spec.md'), '# spec\n');
  git(root, 'add', '-A');
  git(root, 'commit', '--quiet', '-m', 'init');
  for (const b of branches) git(root, 'branch', b);
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
delete env.SPECIFY_FEATURE;
delete env.SPECIFY_FEATURE_DIRECTORY;

function propose(shell, root) {
  const r = shell === 'bash'
    ? spawnSync('bash', [BASH, '--json', '--dry-run', '--short-name', 'probe', 'probe'], { cwd: root, encoding: 'utf8', env })
    : spawnSync('pwsh', ['-NoProfile', '-File', PWSH, '-Json', '-DryRun', '-ShortName', 'probe', 'probe'], { cwd: root, encoding: 'utf8', env });
  assert.ok(!r.error, `${shell} could not be started (${r.error?.code}): this test requires it and never skips`);
  assert.equal(r.status, 0, `${shell} exited ${r.status}: ${r.stderr}`);
  const line = r.stdout.trim().split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, `${shell} printed no JSON: ${r.stdout}`);
  return JSON.parse(line);
}

for (const shell of ['bash', 'pwsh']) {
  test(`${shell}: item branches (chore/1129-x, feat/042-y) do not count; the next feature after 107 is 108`, () => {
    const s = scratch({ branches: ['107-a', 'chore/1129-x', 'feat/042-y'] });
    try {
      const got = propose(shell, s.root);
      assert.equal(got.FEATURE_NUM, '108', JSON.stringify(got));
      assert.equal(got.BRANCH_NAME, '108-probe');
    } finally { s.cleanup(); }
  });

  test(`${shell}: with branch_prefix: team, a team/1129-x branch still counts (upstream behaviour kept)`, () => {
    const s = scratch({ branches: ['107-a', 'team/1129-x'], prefix: 'team' });
    try {
      const got = propose(shell, s.root);
      assert.equal(got.FEATURE_NUM, '1130', JSON.stringify(got));
      assert.equal(got.BRANCH_NAME, 'team/1130-probe');
    } finally { s.cleanup(); }
  });
}
