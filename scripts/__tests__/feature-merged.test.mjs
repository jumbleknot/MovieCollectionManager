// feature-merged.mjs (feature 108; contracts/feature-merged.md; data-model.md "Partly merged comment"). The close on a
// push to main, every effect injected (a fake forge, a fake git, a fake counter): no network and no test run.
//   [Full Feature]     the closing comment (created count by kind + stage trailer) → status/merged → closed
//   [Partial Feature]  one "partly merged" comment; stage and state unchanged
//   no suffix          the partly merged comment with the missing-suffix sentence; treated as partial
// The spec is found by the branch's leading FEATURE NUMBER (MCM's several PR branches per feature map to one spec).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureMerged, parseArgs } from '../feature-merged.mjs';

const MERGE = '9'.repeat(40);
const PARENT = '8'.repeat(40);
const BRANCH = '108-proposal-intake';
const SPEC_FOLDER = 'specs/108-proposal-intake/';
const REPO = '/repos/o/mcm';
const spec = (input) => `# Feature Specification: Proposal intake\n\n**Feature Branch**: \`${BRANCH}\`\n\n**Input**: ${input}\n\n## Requirements\n`;
const LABELS = { 'type/proposal': 1, 'status/spec-in-progress': 2, 'status/ready-to-plan': 3, 'status/in-engineering': 4, 'status/merged': 5, 'status/needs-spec': 6, 'priority/p2': 7, 'status/bot-managed': 8 };
const KINDS = ['nodeTest', 'jest', 'playwright', 'pytest', 'rust', 'maestro', 'rego', 'shell'];
const count = (total, byKind) => ({ total, byKind: Object.fromEntries(KINDS.map((k) => [k, byKind[k] ?? 0])) });
const COUNTS = {
  [MERGE]: count(6240, { nodeTest: 1200, jest: 2000, playwright: 1480, pytest: 1153, rust: 349, maestro: 47, rego: 9, shell: 2 }),
  [PARENT]: count(6231, { nodeTest: 1194, jest: 2000, playwright: 1480, pytest: 1151, rust: 348, maestro: 47, rego: 9, shell: 2 }),
};
const proposalIssue = (stage = 'status/in-engineering', extra = {}) => ({
  number: 42, state: 'open', labels: [{ name: 'type/proposal' }, { name: stage }, { name: 'priority/p2' }], ...extra,
});

function world({
  title = 'feat(ci): suite outcomes [Full Feature]', pullApi = true, pullHead = { ref: BRANCH },
  specs = [`${SPEC_FOLDER}spec.md`, 'specs/107-a/spec.md'], specText = spec('Proposal #42: Proposal: Intake, and its body'),
  issue = proposalIssue(), comments = [], counts = COUNTS, parent = PARENT, auth = {}, failWrites = false,
} = {}) {
  const state = { issue: structuredClone(issue), comments: [...comments], writes: [], tokens: [] };
  const request = async (path, { method = 'GET', body, token } = {}) => {
    state.tokens.push({ method, token });
    if (auth[token] && (auth[token].on ?? 'all') !== 'reads' && (method !== 'GET' || auth[token].on !== 'writes')) {
      const e = new Error(`HTTP ${auth[token].status}`); e.status = auth[token].status; throw e;
    }
    if (method !== 'GET') {
      if (failWrites) { const e = new Error('connect ECONNREFUSED'); throw e; }
      state.writes.push({ method, path: path.replace(REPO, ''), body, token });
    }
    if (method === 'GET' && path === `${REPO}/commits/${MERGE}/pull`) {
      if (!pullApi) { const e = new Error('HTTP 404'); e.status = 404; throw e; }
      return { number: 77, title, merged: true, head: pullHead };
    }
    if (method === 'GET' && path === `${REPO}/issues/42`) return state.issue;
    if (method === 'GET' && path.startsWith(`${REPO}/issues/42/comments`)) return state.comments;
    if (method === 'GET' && path.startsWith(`${REPO}/labels`)) return Object.entries(LABELS).map(([name, id]) => ({ id, name }));
    if (method === 'POST' && path.endsWith('/comments')) { state.comments.push({ body: body.body }); return { id: 1 }; }
    if (method === 'DELETE' && /\/labels\/\d+$/.test(path)) { const id = Number(path.split('/').pop()); state.issue.labels = state.issue.labels.filter((l) => LABELS[l.name] !== id); return null; }
    if (method === 'POST' && path.endsWith('/labels')) { for (const id of body.labels) state.issue.labels.push({ name: Object.keys(LABELS).find((n) => LABELS[n] === id) }); return []; }
    if (method === 'PATCH') { state.issue.state = body.state; return state.issue; }
    const e = new Error(`no route ${method} ${path}`); e.status = 404; throw e;
  };
  const git = (args) => {
    const k = args.join(' ');
    if (k === `rev-parse ${MERGE}^1`) { if (!parent) throw new Error('unknown revision'); return `${parent}\n`; }
    if (k === `log -1 --format=%s ${MERGE}`) return `Merge pull request '${title}' (#77) from ${BRANCH} into main\n`;
    if (k === `ls-tree -r --name-only ${MERGE} -- specs/`) return `${specs.join('\n')}\n`;
    if (k === `show ${MERGE}:${SPEC_FOLDER}spec.md`) return specText;
    throw new Error(`fake git: ${k}`);
  };
  const measure = (rev) => { if (!(rev in counts)) throw new Error(`bad object ${rev}`); return counts[rev]; };
  const log = [];
  const fm = createFeatureMerged({
    request, git, measure, log: (l) => log.push(l),
    tokens: { GITHUB_TOKEN: 'run-token', CI_DIGEST_TOKEN: 'digest-token' },
    defaultBranch: 'main', repoPath: REPO, jobs: ['guardrails/naming', 'guardrails/agent-gates'],
  });
  return { fm, state, log };
}

const CLOSING = `Merged into \`main\` in 9999999 by pull request #77 from branch \`${BRANCH}\` [Full Feature].

Tests created by this feature: 9 test declarations (6231 at 8888888 → 6240 at 9999999; by kind: nodeTest +6, jest +0, playwright +0, pytest +2, rust +1, maestro +0, rego +0, shell +0; counted by \`scripts/count-repo-metrics.mjs\`).

Each CI test job posts its own outcomes for this commit below (in scope: \`guardrails/naming\`, \`guardrails/agent-gates\`). A job that posts none was cancelled or did not run.

<!-- pdlc-stage: stage=merged branch=${BRANCH} spec=${SPEC_FOLDER} -->`;

const paths = (w) => w.state.writes.map((x) => `${x.method} ${x.path}`);

describe('close on a [Full Feature] merge', () => {
  test('comment → label swap → close, with the contract text and the created count by kind', async () => {
    const w = world();
    assert.equal(await w.fm.close({ sha: MERGE }), 0, w.log.join('\n'));
    assert.deepEqual(paths(w), ['POST /issues/42/comments', 'DELETE /issues/42/labels/4', 'POST /issues/42/labels', 'PATCH /issues/42']);
    assert.equal(w.state.comments.at(-1).body, CLOSING);
    assert.deepEqual(w.state.writes[2].body, { labels: [5] });
    assert.equal(w.state.issue.state, 'closed');
    assert.deepEqual(w.state.issue.labels.map((l) => l.name).sort(), ['priority/p2', 'status/merged', 'type/proposal']);
  });

  // FR-010 (feature 110): markers match in any letter case and ignore trailing spaces, as BELAY's do.
  test('a title ending [full feature] in lower case with trailing spaces closes the proposal', async () => {
    const w = world({ title: 'feat(ci): suite outcomes [full feature]  ' });
    assert.equal(await w.fm.close({ sha: MERGE }), 0, w.log.join('\n'));
    assert.deepEqual(paths(w), ['POST /issues/42/comments', 'DELETE /issues/42/labels/4', 'POST /issues/42/labels', 'PATCH /issues/42']);
    assert.equal(w.state.issue.state, 'closed');
  });

  test('the PR title and branch from the merge subject when the API 404s', async () => {
    const w = world({ pullApi: false });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.equal(w.state.comments.at(-1).body, CLOSING);
  });

  test('the branch from head.label after forge-pr.mjs deleted it', async () => {
    const w = world({ pullHead: { ref: 'refs/pull/77/head', label: `o:${BRANCH}` } });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.equal(w.state.comments.at(-1).body, CLOSING);
  });

  test('a later PR branch of the same feature (108-x-outcomes) finds the same spec by its number', async () => {
    const w = world({ pullHead: { ref: '108-proposal-intake-outcomes' } });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.match(w.state.comments.at(-1).body, /spec=specs\/108-proposal-intake\/ -->$/);
    assert.match(w.state.comments.at(-1).body, /branch=108-proposal-intake-outcomes /);
  });

  test('a skipped stage (straight from spec in progress) still closes', async () => {
    const w = world({ issue: proposalIssue('status/spec-in-progress') });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.equal(w.state.issue.state, 'closed');
  });

  test('a re-run after a full close posts nothing twice', async () => {
    const w = world();
    await w.fm.close({ sha: MERGE });
    const before = w.state.writes.length;
    const again = await w.fm.close({ sha: MERGE });
    assert.equal(again, 0);
    assert.equal(w.state.writes.length, before, 'the closed proposal is left alone');
    assert.equal(w.state.comments.length, 1);
  });

  test('a re-run after the comment but before the close completes the swap and the close, with no second comment', async () => {
    const w = world({ comments: [{ body: CLOSING }] });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.deepEqual(paths(w), ['DELETE /issues/42/labels/4', 'POST /issues/42/labels', 'PATCH /issues/42']);
    assert.equal(w.state.comments.length, 1);
  });

  test('a second [Full Feature] merge after the proposal closed writes nothing (one line, exit 0)', async () => {
    const w = world({ issue: proposalIssue('status/merged', { state: 'closed' }) });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.deepEqual(w.state.writes, []);
    assert.match(w.log.join('\n'), /already closed/);
  });
});

describe('the created count is never a false 0 (FR-039)', () => {
  test('a negative delta is written as it is', async () => {
    const w = world({ counts: { [MERGE]: count(6200, { jest: 1969 }), [PARENT]: count(6231, { jest: 2000 }) } });
    await w.fm.close({ sha: MERGE });
    assert.match(w.state.comments.at(-1).body, /Tests created by this feature: -31 test declarations \(6231 at 8888888 → 6200 at 9999999; by kind: nodeTest \+0, jest -31,/);
  });

  test('an uncountable parent, an absent parent, or an uncountable merge is "unknown (<reason>)", and the proposal still closes', async () => {
    for (const [why, opts, re] of [
      ['parent uncountable', { counts: { [MERGE]: COUNTS[MERGE] } }, /unknown \(the parent commit 8888888 could not be counted: /],
      ['parent absent', { parent: null }, /unknown \(the merge commit's parent is not available in this checkout\)/],
      ['merge uncountable', { counts: {} }, /unknown \(the merge commit 9999999 could not be counted: /],
    ]) {
      const w = world(opts);
      assert.equal(await w.fm.close({ sha: MERGE }), 0, why);
      assert.match(w.state.comments.at(-1).body, new RegExp(`Tests created by this feature: ${re.source}`), why);
      assert.equal(w.state.issue.state, 'closed', why);
    }
  });
});

describe('a [Partial Feature] merge, or no suffix, is reported as partly merged', () => {
  const PARTIAL = `Partly merged: pull request #77 from branch \`${BRANCH}\` merged into \`main\` in 9999999 [Partial Feature]. The proposal stays open at in-engineering until a pull request titled "… [Full Feature]" merges.

<!-- mcm-partial-merge: sha=${MERGE} -->`;

  test('[Partial Feature]: one partly merged comment; stage and state unchanged', async () => {
    const w = world({ title: 'feat(backlog): proposal intake [Partial Feature]' });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.deepEqual(paths(w), ['POST /issues/42/comments']);
    assert.equal(w.state.comments.at(-1).body, PARTIAL);
    assert.equal(w.state.issue.state, 'open');
    assert.ok(w.state.issue.labels.some((l) => l.name === 'status/in-engineering'));
  });

  test('no suffix: the partly merged comment carries the missing-suffix sentence', async () => {
    const w = world({ title: 'feat(backlog): proposal intake' });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.equal(w.state.comments.at(-1).body, `Partly merged: pull request #77 from branch \`${BRANCH}\` merged into \`main\` in 9999999, with neither [Partial Feature] nor [Full Feature] in its title, so it is treated as partial. The proposal stays open at in-engineering until a pull request titled "… [Full Feature]" merges.

<!-- mcm-partial-merge: sha=${MERGE} -->`);
    assert.equal(w.state.issue.state, 'open');
  });

  test('a re-run for the same sha posts nothing', async () => {
    const w = world({ title: 'x [Partial Feature]', comments: [{ body: PARTIAL }] });
    assert.equal(await w.fm.close({ sha: MERGE }), 0);
    assert.deepEqual(w.state.writes, []);
  });
});

describe('nothing to do: one log line, exit 0, nothing written', () => {
  const cases = [
    ['not from a proposal (no Proposal # on the Input line)', { specText: spec('User description: "plain"') }, /not from a proposal/],
    ['no spec folder for the branch\'s number', { specs: ['specs/107-a/spec.md'] }, /no specs\/108-\*\/spec\.md/],
    // FR-013 named change (feature 110): a branch named exactly like a folder now picks it, so the ambiguous case needs a
    // branch with no exact-name folder.
    ['two spec folders with the number', { specs: [`${SPEC_FOLDER}spec.md`, 'specs/108-other/spec.md'], pullHead: { ref: '108-proposal-intake-outcomes' } }, /more than one spec folder/],
    // FR-013 named change (feature 110): BELAY's spec-for-branch reads 1129 as a feature number, with no folder.
    ['an item branch whose number has no spec folder', { pullHead: { ref: 'chore/1129-security-cadence' } }, /no specs\/1129-\*\/spec\.md/],
    ['a branch with no feature number', { pullHead: { ref: 'renovate/node-24' } }, /no feature number/],
    ['two proposals on the Input line', { specText: spec('Proposal #42: a, and Proposal #43: b') }, /more than one proposal/],
    ['not a proposal', { issue: { number: 42, state: 'open', labels: [{ name: 'type/feature' }] } }, /not a proposal/],
    ['closed', { issue: proposalIssue('status/in-engineering', { state: 'closed' }) }, /already closed/],
    ['bot-managed', { issue: { number: 42, state: 'open', labels: [{ name: 'type/proposal' }, { name: 'status/in-engineering' }, { name: 'status/bot-managed' }] } }, /bot-managed/],
    ['two stage labels', { issue: { number: 42, state: 'open', labels: [{ name: 'type/proposal' }, { name: 'status/in-engineering' }, { name: 'status/ready-to-plan' }] } }, /stage_ambiguous/],
  ];
  for (const [why, opts, re] of cases) {
    test(why, async () => {
      const w = world(opts);
      assert.equal(await w.fm.close({ sha: MERGE }), 0);
      assert.deepEqual(w.state.writes, []);
      assert.equal(w.log.length, 1, w.log.join('\n'));
      assert.match(w.log[0], re);
    });
  }

  test('a commit that is not a pull-request merge', async () => {
    const log = [];
    const fm = createFeatureMerged({
      request: async () => { const e = new Error('HTTP 404'); e.status = 404; throw e; },
      git: () => 'chore(cd): promote digests [skip ci]\n', measure: () => count(0, {}), log: (l) => log.push(l),
      tokens: { GITHUB_TOKEN: 't' }, defaultBranch: 'main', repoPath: REPO, jobs: [],
    });
    assert.equal(await fm.close({ sha: MERGE }), 0);
    assert.equal(log.length, 1);
    assert.match(log[0], /not a pull request merge/);
  });
});

describe('credentials: the run token first, CI_DIGEST_TOKEN only on 401/403 (A4)', () => {
  test('the run token works: every call uses it, and the log names it', async () => {
    const w = world();
    await w.fm.close({ sha: MERGE });
    assert.ok(w.state.tokens.every((t) => t.token === 'run-token'));
    assert.match(w.log.join('\n'), /writes used GITHUB_TOKEN/);
  });

  test('the run token refused (403) on writes: each write is repeated with CI_DIGEST_TOKEN, and the log says so', async () => {
    const w = world({ auth: { 'run-token': { status: 403, on: 'writes' } } });
    assert.equal(await w.fm.close({ sha: MERGE }), 0, w.log.join('\n'));
    assert.ok(w.state.writes.length === 4 && w.state.writes.every((x) => x.token === 'digest-token'));
    assert.equal(w.state.issue.state, 'closed');
    assert.match(w.log.join('\n'), /writes used CI_DIGEST_TOKEN; GITHUB_TOKEN was refused: 403\)/);
  });

  test('a non-auth failure is not retried with the other token, and a failed write exits 1 saying a re-run is safe', async () => {
    const w = world({ failWrites: true });
    assert.equal(await w.fm.close({ sha: MERGE }), 1);
    assert.ok(!w.state.tokens.some((t) => t.token === 'digest-token'));
    assert.match(w.log.join('\n'), /a re-run is safe/);
  });

  test('no token at all: exit 1 naming both variables, nothing written', async () => {
    const fm = createFeatureMerged({
      request: async () => ({}), git: () => '', measure: () => count(0, {}), log: () => {},
      tokens: {}, defaultBranch: 'main', repoPath: REPO, jobs: [],
    });
    assert.equal(await fm.close({ sha: MERGE }), 1);
  });
});

describe('--dry-run and arguments', () => {
  test('--dry-run prints the comment and the planned writes, and writes nothing', async () => {
    const w = world();
    assert.equal(await w.fm.close({ sha: MERGE, dryRun: true }), 0);
    assert.deepEqual(w.state.writes, []);
    assert.ok(w.log.join('\n').includes(CLOSING));
    assert.match(w.log.join('\n'), /dry run: nothing written/);
  });

  test('parseArgs takes --sha in both forms and --dry-run; rejects anything else', () => {
    assert.deepEqual(parseArgs(['--sha', MERGE]), { sha: MERGE });
    assert.deepEqual(parseArgs([`--sha=${MERGE}`, '--dry-run']), { sha: MERGE, dryRun: true });
    assert.throws(() => parseArgs(['--sha']), /needs a value/);
    assert.throws(() => parseArgs(['--bogus']), /unknown argument --bogus/);
  });
});
