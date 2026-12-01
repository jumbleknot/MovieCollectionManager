// `backlog.mjs stage` (feature 108; contracts/backlog-cli.md "stage", contracts/stages.md). The verb the stage hook
// runs after /speckit-specify (→ spec-in-progress) and /speckit-plan (→ in-engineering). Driven end to end through
// main() against a stubbed forge (backlog-forge-stub.mjs): the order of writes is the contract — the comment with its
// trailer FIRST, then the label swap — so a failure in between is completed by a re-run, never doubled.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runBacklog, issue } from './backlog-forge-stub.mjs';

const SPEC = 'specs/108-proposal-intake'; // a spec.md that exists in this working tree
const BRANCH = '108-proposal-intake';
const LABEL_IDS = {
  'status/proposal-draft': 11, 'status/needs-spec': 12, 'status/spec-in-progress': 13, 'status/ready-to-plan': 14,
  'status/in-engineering': 15, 'status/merged': 16, 'type/proposal': 17, 'priority/p2': 18, 'status/bot-managed': 19, 'type/bug': 20,
};
const nameOf = (id) => Object.keys(LABEL_IDS).find((n) => LABEL_IDS[n] === id);
const trailer = (stage, branch = BRANCH, spec = `${SPEC}/`) => `Text.\n\n<!-- pdlc-stage: stage=${stage} branch=${branch} spec=${spec} -->`;
const proposal = (stageLabel, extra = {}) => issue(42, ['type/proposal', stageLabel, 'priority/p2'], { title: 'Proposal: Import', ...extra });
const labelsOf = (f) => f.state.issue.labels.map((l) => l.name).sort();

/**
 * A forge holding one issue. `fail: 'remove'|'add'` makes that label write answer 500 once. `labelIds` replaces the
 * repository's label set (feature 110: a repository missing a stage label).
 */
function stageForge(start, { comments = [], fail = null, labelIds = LABEL_IDS } = {}) {
  const state = { issue: structuredClone(start), comments: comments.map((body) => ({ body })), order: [], fail };
  const route = (method, path, _u, body) => {
    if (method === 'GET' && /\/labels$/.test(path)) return { data: Object.entries(labelIds).map(([name, id]) => ({ id, name })) };
    if (method === 'GET' && /\/issues\/\d+$/.test(path)) return { data: state.issue };
    if (method === 'GET' && /\/issues\/\d+\/comments$/.test(path)) return { data: state.comments };
    if (method === 'POST' && /\/issues\/\d+\/comments$/.test(path)) {
      state.order.push('comment'); state.comments.push({ body: body.body }); return { status: 201, data: { id: 1 } };
    }
    if (method === 'DELETE' && /\/issues\/\d+\/labels\/\d+$/.test(path)) {
      if (state.fail === 'remove') { state.fail = null; return { status: 500, data: { message: 'boom' } }; }
      state.order.push('remove');
      const id = Number(path.split('/').pop());
      state.issue.labels = state.issue.labels.filter((l) => LABEL_IDS[l.name] !== id);
      return { status: 204, data: null };
    }
    if (method === 'POST' && /\/issues\/\d+\/labels$/.test(path)) {
      if (state.fail === 'add') { state.fail = null; return { status: 500, data: { message: 'boom' } }; }
      state.order.push('add');
      for (const id of body.labels) state.issue.labels.push({ name: nameOf(id) });
      return { data: state.issue.labels };
    }
    state.order.push(`${method} ${path}`);
    return { status: 500, data: {} };
  };
  return { state, route };
}

const stageArgs = (target, extra = []) => ['stage', '42', target, '--spec', SPEC, '--branch', BRANCH, ...extra];

describe('stage: the moves', () => {
  test('ready → spec-in-progress posts the comment with its trailer FIRST, then swaps only the stage label', async () => {
    const f = stageForge(proposal('status/needs-spec'));
    const r = await runBacklog(stageArgs('spec-in-progress'), f.route);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(f.state.order, ['comment', 'remove', 'add']);
    assert.equal(f.state.comments.at(-1).body,
      `Spec started on branch \`${BRANCH}\` in \`${SPEC}/\` (Claude Code).\n\n<!-- pdlc-stage: stage=spec-in-progress branch=${BRANCH} spec=${SPEC}/ -->`);
    assert.deepEqual(labelsOf(f), ['priority/p2', 'status/spec-in-progress', 'type/proposal']);
    assert.match(r.out, /proposal #42 moved to spec-in-progress/);
  });

  test('a re-run at the same stage on the same branch says "already spec-in-progress", exits 0 and writes nothing', async () => {
    const f = stageForge(proposal('status/spec-in-progress'), { comments: [trailer('spec-in-progress')] });
    const r = await runBacklog(stageArgs('spec-in-progress'), f.route);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /already spec-in-progress/);
    assert.deepEqual(r.writes, []);
  });

  test('--json reports the outcome as one object', async () => {
    const f = stageForge(proposal('status/needs-spec'));
    const r = await runBacklog(stageArgs('spec-in-progress', ['--json']), f.route);
    assert.deepEqual(JSON.parse(r.out), { number: 42, stage: 'spec-in-progress', branch: BRANCH, spec: `${SPEC}/`, status: 'moved to spec-in-progress' });
  });
});

describe('stage: a failure after the comment is completed by a re-run, with no second comment', () => {
  test('the label removal failed: the re-run swaps the label and posts nothing', async () => {
    const f = stageForge(proposal('status/needs-spec'), { fail: 'remove' });
    const first = await runBacklog(stageArgs('spec-in-progress'), f.route);
    assert.notEqual(first.code, 0, first.out);
    assert.equal(f.state.comments.length, 1);
    const again = await runBacklog(stageArgs('spec-in-progress'), f.route);
    assert.equal(again.code, 0, again.out);
    assert.equal(f.state.comments.length, 1, 'no second comment');
    assert.deepEqual(labelsOf(f), ['priority/p2', 'status/spec-in-progress', 'type/proposal']);
  });

  test('the label add failed (no stage label left): the re-run adds it and posts nothing', async () => {
    const f = stageForge(proposal('status/needs-spec'), { fail: 'add' });
    const first = await runBacklog(stageArgs('spec-in-progress'), f.route);
    assert.notEqual(first.code, 0, first.out);
    assert.deepEqual(labelsOf(f), ['priority/p2', 'type/proposal']);
    const again = await runBacklog(stageArgs('spec-in-progress'), f.route);
    assert.equal(again.code, 0, again.out);
    assert.equal(f.state.comments.length, 1, 'no second comment');
    assert.deepEqual(labelsOf(f), ['priority/p2', 'status/spec-in-progress', 'type/proposal']);
  });
});

describe('stage: refusals exit 2 and write nothing', () => {
  const cases = [
    ['a target other than the two stages', proposal('status/needs-spec'), stageArgs('merged')],
    ['a --spec not shaped specs/NNN-slug', proposal('status/needs-spec'), ['stage', '42', 'spec-in-progress', '--spec', 'docs/x', '--branch', BRANCH]],
    ['a missing spec.md', proposal('status/needs-spec'), ['stage', '42', 'spec-in-progress', '--spec', 'specs/999-not-here', '--branch', '999-not-here']],
    ['a missing --branch', proposal('status/needs-spec'), ['stage', '42', 'spec-in-progress', '--spec', SPEC]],
    ['a branch the trailer grammar rejects', proposal('status/needs-spec'), ['stage', '42', 'spec-in-progress', '--spec', SPEC, '--branch', 'bad branch']],
    ['not a proposal', issue(42, ['type/bug', 'status/needs-spec']), stageArgs('spec-in-progress')],
    ['a pull request', proposal('status/needs-spec', { pull_request: { merged: false } }), stageArgs('spec-in-progress')],
    ['a closed proposal', proposal('status/needs-spec', { state: 'closed' }), stageArgs('spec-in-progress')],
    ['bot-managed', issue(42, ['type/proposal', 'status/needs-spec', 'status/bot-managed']), stageArgs('spec-in-progress')],
    ['two stage labels', issue(42, ['type/proposal', 'status/needs-spec', 'status/ready-to-plan']), stageArgs('spec-in-progress')],
    ['no stage label', issue(42, ['type/proposal']), stageArgs('spec-in-progress')],
    ['a move the table refuses: draft → spec-in-progress', proposal('status/proposal-draft'), stageArgs('spec-in-progress')],
    ['a move the table refuses: in-engineering → spec-in-progress', proposal('status/in-engineering'), stageArgs('spec-in-progress')],
  ];
  for (const [why, start, argv] of cases) {
    test(why, async () => {
      const f = stageForge(start);
      const r = await runBacklog(argv, f.route);
      assert.equal(r.code, 2, `${argv.join(' ')}: ${r.out}`);
      assert.deepEqual(r.writes, []);
      assert.match(r.out, /nothing was written/);
    });
  }

  // FR-006 (feature 110): the label ids are resolved BEFORE the first write (BELAY 021's fix, via proposal-stage.mjs).
  test('a repository missing the target stage label is refused before the comment', async () => {
    const { 'status/spec-in-progress': _gone, ...rest } = LABEL_IDS;
    const f = stageForge(proposal('status/needs-spec'), { labelIds: rest });
    const r = await runBacklog(stageArgs('spec-in-progress'), f.route);
    assert.equal(r.code, 2, r.out);
    assert.deepEqual(r.writes, []);
    assert.match(r.out, /the repository has no status\/spec-in-progress label; nothing was written/);
  });

  test('two stage labels names stage_ambiguous; a refused move names stage_transition_refused and both stages', async () => {
    const two = await runBacklog(stageArgs('spec-in-progress'), stageForge(issue(42, ['type/proposal', 'status/needs-spec', 'status/ready-to-plan'])).route);
    assert.match(two.out, /stage_ambiguous/);
    const refused = await runBacklog(stageArgs('spec-in-progress'), stageForge(proposal('status/in-engineering')).route);
    assert.match(refused.out, /stage_transition_refused/);
    assert.match(refused.out, /in-engineering/);
    assert.match(refused.out, /spec-in-progress/);
  });
});

describe('stage: credential, authorisation and transport keep exits 3, 4 and 5', () => {
  test('no write token → 3', async () => {
    const r = await runBacklog(stageArgs('spec-in-progress'), stageForge(proposal('status/needs-spec')).route, { env: { MCM_FORGE_ISSUE_TOKEN: undefined } });
    assert.equal(r.code, 3, r.out);
    assert.deepEqual(r.writes, []);
  });

  test('a 403 → 4', async () => {
    const r = await runBacklog(stageArgs('spec-in-progress'), () => ({ status: 403, data: {} }));
    assert.equal(r.code, 4, r.out);
  });

  test('an unreachable forge → 5', async () => {
    const r = await runBacklog(stageArgs('spec-in-progress'), () => ({ transport: true }));
    assert.equal(r.code, 5, r.out);
  });
});

describe('stage: in engineering (US2; the after_plan hook)', () => {
  for (const from of ['status/spec-in-progress', 'status/ready-to-plan']) {
    test(`${from.slice(7)} → in-engineering is allowed, with the planning comment; the issue is never closed`, async () => {
      // A spec approved in Claude Desktop is at ready-to-plan, with Desktop's trailer naming the branch it published.
      const f = stageForge(proposal(from), { comments: [trailer(from.slice(7))] });
      const r = await runBacklog(stageArgs('in-engineering'), f.route);
      assert.equal(r.code, 0, r.out);
      assert.deepEqual(f.state.order, ['comment', 'remove', 'add']);
      assert.equal(f.state.comments.at(-1).body,
        `Planning started on branch \`${BRANCH}\`. The spec is locked from Claude Desktop.\n\n<!-- pdlc-stage: stage=in-engineering branch=${BRANCH} spec=${SPEC}/ -->`);
      assert.deepEqual(labelsOf(f), ['priority/p2', 'status/in-engineering', 'type/proposal']);
    });
  }

  test('ready → in-engineering is refused (a spec must exist first), and nothing is written', async () => {
    const f = stageForge(proposal('status/needs-spec'));
    const r = await runBacklog(stageArgs('in-engineering'), f.route);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /stage_transition_refused/);
    assert.deepEqual(r.writes, []);
  });
});

// ── record-tests (feature 108; contracts/backlog-cli.md "record-tests"; FR-027) ──────────────────────────────────────
//
// The tasks template's two count tasks, kept only for a proposal spec. Counts are printed BEFORE any forge call, so a
// forge failure still leaves the numbers in the task; nothing is posted unless the Input line names exactly one open
// proposal; a label is never touched. Run in scratch git repositories (a fake origin; the forge is stubbed).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const gitIn = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function countRepo(input) {
  const root = mkdtempSync(join(tmpdir(), 'record-tests-'));
  gitIn(root, 'init', '--quiet', '--initial-branch', 'main');
  gitIn(root, 'remote', 'add', 'origin', 'http://forge.example:3000/o/r.git');
  mkdirSync(join(root, 'scripts', '__tests__'), { recursive: true });
  writeFileSync(join(root, 'scripts', '__tests__', 'a.test.mjs'), "test('a', () => {});\ntest('b', () => {});\n");
  gitIn(root, 'add', '-A'); gitIn(root, 'commit', '--quiet', '-m', 'base');
  gitIn(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  gitIn(root, 'checkout', '--quiet', '-b', '108-x');
  mkdirSync(join(root, 'specs', '108-x'), { recursive: true });
  writeFileSync(join(root, 'specs', '108-x', 'spec.md'), `# Spec\n\n**Input**: ${input}\n`);
  writeFileSync(join(root, 'scripts', '__tests__', 'b.test.mjs'), "test('c', () => {});\n");
  gitIn(root, 'add', '-A'); gitIn(root, 'commit', '--quiet', '-m', 'feature');
  return { root, head: gitIn(root, 'rev-parse', 'HEAD'), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
async function inRepo(repo, argv, route, opts) {
  const was = process.cwd();
  process.chdir(repo.root);
  try { return await runBacklog(argv, route, opts); } finally { process.chdir(was); }
}
const recordForge = (issueAt = proposal('status/in-engineering')) => stageForge(issueAt).route;

describe('record-tests', () => {
  test('baseline: prints the count at HEAD, then posts it on the one open proposal; no label is touched', async () => {
    const repo = countRepo('Proposal #42: Proposal: Import');
    try {
      const f = stageForge(proposal('status/spec-in-progress'));
      const r = await inRepo(repo, ['record-tests', '--spec', 'specs/108-x', '--point', 'baseline'], f.route);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out.split('\n')[0], new RegExp(`^test declarations at ${repo.head.slice(0, 7)}: 3 \\(`));
      assert.deepEqual(r.writes.map((w) => `${w.method} ${w.path.replace(/^\/repos\/[^/]+\/[^/]+/, '')}`), ['POST /issues/42/comments']);
      // FR-008 named change (feature 111): BELAY's sentence, then the counts by kind as the library's `detail` paragraph,
      // the same breakdown as the printed first line.
      const kinds = /\(([^)]*)\)$/.exec(r.out.split('\n')[0])[1];
      assert.equal(f.state.comments.at(-1).body,
        `Test baseline at ${repo.head.slice(0, 7)} on branch \`108-x\`: 3 test declarations.\n\nTests by kind: ${kinds}; counted by \`scripts/count-repo-metrics.mjs\`.`);
    } finally { repo.cleanup(); }
  });

  test('close-out: also the count at the merge base with origin/main, and the delta', async () => {
    const repo = countRepo('Proposal #42: Proposal: Import');
    try {
      const f = stageForge(proposal('status/in-engineering'));
      const r = await inRepo(repo, ['record-tests', '--spec', 'specs/108-x', '--point', 'close-out'], f.route);
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /test declarations at the merge base [0-9a-f]{7} with origin\/main: 2 \(\+1\)/);
      assert.match(f.state.comments.at(-1).body, /: 3 test declarations \(\+1 since the merge base [0-9a-f]{7}/);
      // FR-008 (feature 111): the counts by kind end the close-out comment too.
      assert.match(f.state.comments.at(-1).body, /\.\n\nTests by kind: [^\n]+; counted by `scripts\/count-repo-metrics\.mjs`\.$/);
    } finally { repo.cleanup(); }
  });

  for (const [why, input, issueAt, re] of [
    ['not from a proposal', 'User description: "plain"', null, /not from a proposal/],
    ['two proposals', 'Proposal #42: a and Proposal #43: b', null, /more than one proposal/],
    ['not an open proposal', 'Proposal #42: a', proposal('status/in-engineering', { state: 'closed' }), /not open/],
    ['not a proposal at all', 'Proposal #42: a', issue(42, ['type/bug']), /not a proposal/],
  ]) {
    test(`${why}: the counts are printed, nothing is posted, exit 0`, async () => {
      const repo = countRepo(input);
      try {
        const r = await inRepo(repo, ['record-tests', '--spec', 'specs/108-x', '--point', 'baseline'], recordForge(issueAt ?? undefined));
        assert.equal(r.code, 0, r.out);
        assert.match(r.out, /test declarations at [0-9a-f]{7}: 3/);
        assert.match(r.out, re);
        assert.match(r.out, /nothing posted/);
        assert.deepEqual(r.writes, []);
      } finally { repo.cleanup(); }
    });
  }

  // Research R3 (feature 110): the port connects lazily, so a spec not from a proposal still needs no write token.
  test('not from a proposal needs no write token', async () => {
    const repo = countRepo('User description: "plain"');
    try {
      const r = await inRepo(repo, ['record-tests', '--spec', 'specs/108-x', '--point', 'baseline'], recordForge(), { env: { MCM_FORGE_ISSUE_TOKEN: undefined } });
      assert.equal(r.code, 0, r.out);
      assert.match(r.out, /test declarations at [0-9a-f]{7}: 3/);
      assert.match(r.out, /not from a proposal.*nothing posted/);
      assert.deepEqual(r.calls, []);
    } finally { repo.cleanup(); }
  });

  test('a forge failure keeps its exit code (5 transport, 4 authorisation), after the counts were printed', async () => {
    const repo = countRepo('Proposal #42: a');
    try {
      const down = await inRepo(repo, ['record-tests', '--spec', 'specs/108-x', '--point', 'baseline'], () => ({ transport: true }));
      assert.equal(down.code, 5, down.out);
      assert.match(down.out, /test declarations at [0-9a-f]{7}: 3/);
      const refused = await inRepo(repo, ['record-tests', '--spec', 'specs/108-x', '--point', 'baseline'], () => ({ status: 403 }));
      assert.equal(refused.code, 4, refused.out);
    } finally { repo.cleanup(); }
  });

  test('--point other than baseline or close-out, or a bad --spec, is exit 2', async () => {
    assert.equal((await runBacklog(['record-tests', '--spec', SPEC, '--point', 'middle'], recordForge())).code, 2);
    assert.equal((await runBacklog(['record-tests', '--spec', 'docs/x', '--point', 'baseline'], recordForge())).code, 2);
  });
});
