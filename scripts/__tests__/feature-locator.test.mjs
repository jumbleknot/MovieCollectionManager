// The feature locator (feature 108, contracts/feature-merged.md "Locating the proposal" and "Full or partial"): from a
// merge commit to its pull request, from the PR's head branch to the feature number, from the number to the ONE spec
// folder at that commit, and from the PR title to full or partial. Injected `call` and `git`, so no forge and no repo.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  featureNumberOf, specFolderAt, mergedPull, titleSuffix,
} from '../lib/feature-locator.mjs';

const SHA = 'a'.repeat(40);
const REPO = '/repos/o/r';

describe('featureNumberOf: the branch\'s leading feature number', () => {
  for (const [branch, want] of [
    ['108-proposal-intake', '108'],
    ['108-proposal-intake-part1', '108'],
    ['108-proposal-intake-outcomes', '108'],
    ['chore/108-x', '108'],
    ['feat/042-y', '042'],
    ['main', null],
    ['chore/1129-security-cadence', null],
    ['1129-x', null],
    ['10-x', null],
    ['', null],
    [undefined, null],
  ]) {
    test(`${JSON.stringify(branch)} → ${want}`, () => assert.equal(featureNumberOf(branch), want));
  }
});

describe('specFolderAt: exactly one specs/NNN-*/spec.md at the commit', () => {
  const gitWith = (paths) => (args) => {
    assert.deepEqual(args.slice(0, 3), ['ls-tree', '-r', '--name-only']);
    assert.equal(args[3], SHA);
    return paths.join('\n') + '\n';
  };

  test('one folder → that folder, with a trailing slash', () => {
    const got = specFolderAt({ git: gitWith(['specs/107-a/spec.md', 'specs/108-x/spec.md', 'specs/108-x/plan.md']), sha: SHA, number: '108' });
    assert.deepEqual(got, { folder: 'specs/108-x/' });
  });

  test('none → a reason, no folder', () => {
    const got = specFolderAt({ git: gitWith(['specs/107-a/spec.md']), sha: SHA, number: '108' });
    assert.equal(got.folder, undefined);
    assert.match(got.reason, /no specs\/108-\*\/spec\.md/);
  });

  test('a folder without spec.md does not count', () => {
    const got = specFolderAt({ git: gitWith(['specs/108-x/plan.md']), sha: SHA, number: '108' });
    assert.equal(got.folder, undefined);
  });

  test('two folders with one number → a reason naming both', () => {
    const got = specFolderAt({ git: gitWith(['specs/108-x/spec.md', 'specs/108-y/spec.md']), sha: SHA, number: '108' });
    assert.equal(got.folder, undefined);
    assert.match(got.reason, /specs\/108-x\/.*specs\/108-y\//);
  });

  test('a number that is a prefix of a longer one does not match (108 vs 1080-x)', () => {
    const got = specFolderAt({ git: gitWith(['specs/1080-x/spec.md', 'specs/108-y/spec.md']), sha: SHA, number: '108' });
    assert.deepEqual(got, { folder: 'specs/108-y/' });
  });

  test('git failing (the commit is absent) → a reason, never a throw', () => {
    const got = specFolderAt({ git: () => { throw new Error('bad object'); }, sha: SHA, number: '108' });
    assert.match(got.reason, /could not be listed/);
  });
});

describe('mergedPull: the pull request a merge commit came from', () => {
  const noGit = () => { throw new Error('git must not be called'); };

  test('from /commits/{sha}/pull with head.ref', async () => {
    const call = async (path) => {
      assert.equal(path, `${REPO}/commits/${SHA}/pull`);
      return { number: 7, title: 'feat: x [Full Feature]', head: { ref: '108-x', label: '108-x' } };
    };
    assert.deepEqual(await mergedPull({ call, git: noGit, repoPath: REPO, sha: SHA }), { number: 7, title: 'feat: x [Full Feature]', branch: '108-x' });
  });

  test('after forge-pr.mjs deleted the branch: head.ref is refs/pull/…, the branch is in head.label', async () => {
    const call = async () => ({ number: 8, title: 't', head: { ref: 'refs/pull/8/head', label: 'owner:chore/108-y' } });
    assert.deepEqual(await mergedPull({ call, git: noGit, repoPath: REPO, sha: SHA }), { number: 8, title: 't', branch: 'chore/108-y' });
  });

  test('404 → falls back to the merge commit subject, title included', async () => {
    const call = async () => { const e = new Error('HTTP 404'); e.status = 404; throw e; };
    const git = (args) => {
      assert.deepEqual(args, ['log', '-1', '--format=%s', SHA]);
      return "Merge pull request 'feat(backlog): it's done [Partial Feature]' (#1165) from 108-proposal-intake into main\n";
    };
    assert.deepEqual(await mergedPull({ call, git, repoPath: REPO, sha: SHA }), {
      number: 1165, title: "feat(backlog): it's done [Partial Feature]", branch: '108-proposal-intake',
    });
  });

  test('404 and a subject that is not a PR merge → null', async () => {
    const call = async () => { const e = new Error('HTTP 404'); e.status = 404; throw e; };
    assert.equal(await mergedPull({ call, git: () => 'chore(cd): promote digests [skip ci]\n', repoPath: REPO, sha: SHA }), null);
  });

  test('a non-404 forge error propagates (the caller decides)', async () => {
    const call = async () => { const e = new Error('HTTP 500'); e.status = 500; throw e; };
    await assert.rejects(mergedPull({ call, git: noGit, repoPath: REPO, sha: SHA }), /HTTP 500/);
  });
});

describe('titleSuffix: full, partial or none', () => {
  for (const [title, want] of [
    ['feat(ci): suite outcomes [Full Feature]', 'full'],
    ['feat(ci): suite outcomes [Full Feature]  ', 'full'],
    ['feat(backlog): proposal intake [Partial Feature]', 'partial'],
    ['feat(backlog): proposal intake', 'none'],
    ['[Full Feature] at the start is not a suffix', 'none'],
    ['feat: x [full feature]', 'none'],
    ['', 'none'],
    [undefined, 'none'],
  ]) {
    test(`${JSON.stringify(title)} → ${want}`, () => assert.equal(titleSuffix(title), want));
  }
});
