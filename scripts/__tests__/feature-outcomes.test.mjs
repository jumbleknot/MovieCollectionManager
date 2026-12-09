// feature-outcomes.mjs (feature 108; contracts/outcomes.md; data-model.md "Outcomes comment"). The last-but-one step
// of each in-scope CI job, on a push to main: read the reports THIS job's own run wrote (no test is added, re-run or
// re-selected, FR-024a) and post one comment per job per merge commit on the proposal the merge belongs to. It must
// never turn a job red, so it ALWAYS exits 0. Every effect is injected: a fake forge, a fake git, an in-memory folder.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFeatureOutcomes, parseArgs } from '../feature-outcomes.mjs';

const MERGE = '9'.repeat(40);
const BRANCH = '108-proposal-intake';
const REPO = '/repos/o/mcm';
const fixture = (name) => readFileSync(new URL(`./fixtures/test-results/${name}`, import.meta.url), 'utf8');
const spec = (input) => `# Spec\n\n**Input**: ${input}\n`;
const marker = (job) => `<!-- mcm-outcomes: sha=${MERGE} job=${job} -->`;

const CONFIG = {
  jobs: {
    'guardrails/naming': {
      targets: [
        { target: 'scripts', runner: 'node-test', report: 'scripts.jsonl', step: 'Script unit tests' },
        { target: 'dast-leak-scan', runner: 'shell', report: 'naming-dast-leak-scan-tests.log', step: 'DAST leak-scan guard' },
      ],
    },
    'app-ci/app-e2e': {
      targets: [
        { target: 'web-e2e', tier: 'gate', runner: 'playwright', report: 'web-gate.json', step: 'Web E2E (gate)' },
        { target: 'web-e2e', tier: 'model-decision', runner: 'playwright', report: 'web-model.json', step: 'Web E2E (model)' },
        { target: 'bff-integration', runner: 'jest', report: 'bff.json', step: 'BFF integration' },
      ],
    },
    'app-ci/affected': {
      targets: [{ target: 'nx-affected', runner: 'jest', report: 'affected.json', step: 'Affected', onMain: 'not-run' }],
    },
    'app-ci/coverage': {
      targets: [{ target: 'coverage', runner: 'coverage', report: 'coverage-verdict.json', step: 'Coverage check' }],
    },
  },
};

function world({
  files = { '/r/scripts.jsonl': fixture('node-test.jsonl'), '/logs/naming-dast-leak-scan-tests.log': fixture('shell-summary.log') },
  specText = spec('Proposal #42: Proposal: Intake'), issue = { number: 42, state: 'open', labels: [{ name: 'type/proposal' }, { name: 'status/in-engineering' }] },
  comments = [], title = 'feat: x [Partial Feature]', throwOn = null, auth = {},
} = {}) {
  const state = { comments: [...comments], writes: [], tokens: [] };
  const request = async (path, { method = 'GET', body, token } = {}) => {
    state.tokens.push(token);
    if (throwOn && throwOn(method, path)) throw new Error('connect ECONNREFUSED');
    if (auth[token] && method !== 'GET') { const e = new Error(`HTTP ${auth[token]}`); e.status = auth[token]; throw e; }
    if (method !== 'GET') state.writes.push({ method, path: path.replace(REPO, ''), body, token });
    if (path === `${REPO}/commits/${MERGE}/pull`) return { number: 77, title, head: { ref: BRANCH } };
    if (path === `${REPO}/issues/42`) return issue;
    if (path.startsWith(`${REPO}/issues/42/comments`) && method === 'GET') return state.comments;
    if (path.endsWith('/comments') && method === 'POST') { state.comments.push({ body: body.body }); return { id: 1 }; }
    const e = new Error(`no route ${method} ${path}`); e.status = 404; throw e;
  };
  const git = (args) => {
    const k = args.join(' ');
    if (k === `ls-tree -r --name-only ${MERGE} -- specs/`) return `specs/${BRANCH}/spec.md\n`;
    if (k === `show ${MERGE}:specs/${BRANCH}/spec.md`) return specText;
    if (k === `log -1 --format=%s ${MERGE}`) return `Merge pull request '${title}' (#77) from ${BRANCH} into main\n`;
    throw new Error(`fake git: ${k}`);
  };
  const log = [];
  const fo = createFeatureOutcomes({
    request, git, log: (l) => log.push(l), tokens: { GITHUB_TOKEN: 'run-token', CI_DIGEST_TOKEN: 'digest-token' },
    repoPath: REPO, config: CONFIG,
    readFile: (p) => { if (!(p in files)) { const e = new Error(`ENOENT: ${p}`); e.code = 'ENOENT'; throw e; } return files[p]; },
  });
  const post = (job, extra = {}) => fo.post({ sha: MERGE, job, reportsDir: '/r', logDir: '/logs', jobStatus: 'success', ...extra });
  return { post, state, log };
}

describe('the outcomes comment', () => {
  test('one comment for the job, with the table, the header and the marker', async () => {
    const w = world();
    assert.equal(await w.post('guardrails/naming'), 0);
    assert.equal(w.state.writes.length, 1);
    assert.equal(w.state.comments.at(-1).body, `Suite outcomes from \`guardrails / naming\` at 9999999 (from this job's own run; no test was re-run):

| Target | Tier | Passed | Failed | Skipped | Todo | Flaky |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| scripts |  | 1 | 1 | 1 | 1 | 0 |
| dast-leak-scan |  | 5 | 1 | 0 | 0 | 0 |

${marker('guardrails/naming')}`);
  });

  test('gate and model-decision rows are separate, and the model row is labelled non-blocking', async () => {
    const w = world({ files: { '/r/web-gate.json': fixture('playwright.json'), '/r/web-model.json': fixture('playwright.json'), '/r/bff.json': fixture('jest.json') } });
    await w.post('app-ci/app-e2e');
    const body = w.state.comments.at(-1).body;
    assert.match(body, /^\| web-e2e \| gate \| 2 \| 1 \| 2 \| 0 \| 1 \|$/m);
    assert.match(body, /^\| web-e2e \| model-decision \(non-blocking\) \| 2 \| 1 \| 2 \| 0 \| 1 \|$/m);
    assert.match(body, /^\| bff-integration \|  \| 3 \| 1 \| 1 \| 1 \| 0 \|$/m);
  });

  test('a missing report is `not run (…)`, with its reason below the table', async () => {
    const w = world({ files: { '/r/scripts.jsonl': fixture('node-test.jsonl') } });
    await w.post('guardrails/naming');
    const body = w.state.comments.at(-1).body;
    assert.match(body, /^\| dast-leak-scan \|  \| not run \|$/m);
    assert.match(body, /^dast-leak-scan: not run \(no report: its step "DAST leak-scan guard" did not run, or wrote nothing\)$/m);
  });

  test('onMain "not-run" is `not run on main: tested in PR #<n>\'s checks`, even when a report exists', async () => {
    const w = world({ files: { '/r/affected.json': fixture('jest.json') } });
    await w.post('app-ci/affected');
    assert.match(w.state.comments.at(-1).body, /^\| nx-affected \|  \| not run on main: tested in PR #77's checks \|$/m);
  });

  test('an unreadable report is `unknown (…)`, never 0', async () => {
    const w = world({ files: { '/r/scripts.jsonl': 'not json\n', '/logs/naming-dast-leak-scan-tests.log': fixture('shell-summary.log') } });
    await w.post('guardrails/naming');
    const body = w.state.comments.at(-1).body;
    assert.match(body, /^\| scripts \|  \| unknown \|$/m);
    assert.match(body, /^scripts: unknown \(the report cannot be read: collector report line 1 is unparsable\)$/m);
  });

  test('a cancelled job says the counts may be partial', async () => {
    const w = world();
    await w.post('guardrails/naming', { jobStatus: 'cancelled' });
    assert.match(w.state.comments.at(-1).body, /^Run cancelled by a later push; counts may be partial\.$/m);
  });

  test('the proposal is closed already (the close ran first on a [Full Feature] merge): the outcomes are still posted', async () => {
    const w = world({ issue: { number: 42, state: 'closed', labels: [{ name: 'type/proposal' }, { name: 'status/merged' }] } });
    await w.post('guardrails/naming');
    assert.equal(w.state.writes.length, 1);
  });

  test('a re-run for the same job and sha posts nothing', async () => {
    const w = world({ comments: [{ body: `x\n\n${marker('guardrails/naming')}` }] });
    assert.equal(await w.post('guardrails/naming'), 0);
    assert.deepEqual(w.state.writes, []);
  });

  test('another job\'s comment for the same sha does not count as this job\'s', async () => {
    const w = world({ comments: [{ body: `x\n\n${marker('guardrails/agent-gates')}` }] });
    await w.post('guardrails/naming');
    assert.equal(w.state.writes.length, 1);
  });
});

describe('nothing to post: one line, exit 0', () => {
  for (const [why, opts, re] of [
    ['not from a proposal', { specText: spec('User description: "plain"') }, /not from a proposal/],
    ['two proposals', { specText: spec('Proposal #42: a, Proposal #43: b') }, /more than one proposal/],
    ['not a proposal issue', { issue: { number: 42, state: 'open', labels: [{ name: 'type/bug' }] } }, /not a proposal/],
    ['bot-managed', { issue: { number: 42, state: 'open', labels: [{ name: 'type/proposal' }, { name: 'status/bot-managed' }] } }, /bot-managed/],
  ]) {
    test(why, async () => {
      const w = world(opts);
      assert.equal(await w.post('guardrails/naming'), 0);
      assert.deepEqual(w.state.writes, []);
      assert.equal(w.log.length, 1, w.log.join('\n'));
      assert.match(w.log[0], re);
    });
  }

  test('a job that is not in the config: one line, nothing read or written', async () => {
    const w = world();
    assert.equal(await w.post('guardrails/sast'), 0);
    assert.deepEqual(w.state.writes, []);
    assert.match(w.log.join('\n'), /no targets configured for guardrails\/sast/);
  });
});

describe('ALWAYS exit 0', () => {
  test('the forge throwing on every call is a warning and exit 0', async () => {
    const w = world({ throwOn: () => true });
    assert.equal(await w.post('guardrails/naming'), 0);
    assert.match(w.log.join('\n'), /warning: the outcomes comment was not posted/);
  });

  test('the forge throwing on the write is a warning and exit 0', async () => {
    const w = world({ throwOn: (m) => m === 'POST' });
    assert.equal(await w.post('guardrails/naming'), 0);
    assert.match(w.log.join('\n'), /warning/);
  });

  test('the run token refused on the write: retried with CI_DIGEST_TOKEN', async () => {
    const w = world({ auth: { 'run-token': 403 } });
    assert.equal(await w.post('guardrails/naming'), 0);
    assert.equal(w.state.writes.length, 1);
    assert.equal(w.state.writes[0].token, 'digest-token');
  });
});

test('parseArgs: --job, --reports and --sha are required, in both forms', () => {
  assert.deepEqual(parseArgs(['--job', 'guardrails/naming', '--reports=/tmp/r', '--sha', MERGE]), { job: 'guardrails/naming', reports: '/tmp/r', sha: MERGE });
  assert.throws(() => parseArgs(['--job', 'x']), /--reports/);
  assert.throws(() => parseArgs(['--nope']), /unknown argument/);
});

// Feature 114 (T053): the coverage job posts its verdict, fetched from the merged PR's head, as rows per project.
describe('the coverage runner (feature 114)', () => {
  const VERDICT = JSON.stringify({
    sha: 'h3ad',
    result: 'pass',
    projects: [
      { name: 'movie-mcp', judged: 'both', gated: { all: 61.5, byTier: { unit: 50 } }, floors: { floor: 60 }, failures: [], informational: [] },
      {
        name: 'mcm-app', judged: 'floor-only', gated: { all: 70, nonShell: 72, shell: 40, byTier: {} }, floors: { nonShell: 66, shell: 30 }, failures: [],
        informational: [{ label: 'informational', tier: 'e2e-web-gate', state: 'measured', figure: { nonShell: 40 }, combined: { nonShell: 75 }, flaky: 0 }],
      },
      { name: 'mc-service', judged: 'both', gated: { all: 55, byTier: {} }, floors: { floor: 60 }, failures: [{ gate: 'floor', message: 'x' }], informational: [] },
    ],
    policyErrors: [],
  });

  test('a row per project: gated figure, floor, result; informational rows labelled informational', async () => {
    const w = world({ files: { '/r/coverage-verdict.json': VERDICT } });
    assert.equal(await w.post('app-ci/coverage'), 0);
    const body = w.state.comments.at(-1).body;
    assert.match(body, /\| Project \| Gated \| Floor \| Result \|/);
    assert.match(body, /\| movie-mcp \| 61\.5% \| 60% \| pass \|/);
    assert.match(body, /\| mcm-app \| 72% \/ shell 40% \| 66% \/ shell 30% \| pass \|/);
    assert.match(body, /\| mc-service \| 55% \| 60% \| fail \|/);
    assert.match(body, /informational[^\n]*mcm-app[^\n]*e2e-web-gate[^\n]*40%[^\n]*combined[^\n]*75%/i);
    assert.doesNotMatch(body, /\| Passed \|/, 'no empty test-count table');
    assert.ok(body.endsWith(marker('app-ci/coverage')));
  });

  test('a missing verdict is "not run" with the reason, never 0', async () => {
    const w = world({ files: {} });
    await w.post('app-ci/coverage');
    const body = w.state.comments.at(-1).body;
    assert.match(body, /coverage: not run \(no report/);
    assert.doesNotMatch(body, /\b0%/);
  });
});
