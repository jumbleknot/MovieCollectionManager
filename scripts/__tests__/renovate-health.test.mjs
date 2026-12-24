// Item #311 — unit tests for the weekly Renovate health digest's pure logic.
//
// The digest exists because Renovate's failure mode on this forge is ABSENCE (a dead channel, a
// stale branch, a spent budget), and absence is unreadable — items #153/#218/#268/#290 were each
// discovered late for exactly that reason. These tests pin the classification logic; the I/O shell
// is deliberately thin: a verdict exits 0, an instrument failure or a missing window run exits 1 (items #1123, #1124).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  controllerPassesSection,
  CONTROLLER_GAP_HOURS,
  parseRepositoryProblems,
  classifyRenovateBranches,
  budget,
  stabilityRows,
  buildDigest,
  blockedRequiredRows,
  selectNewestScheduledRun,
  selectNewestMainSweepRun,
  sweepVerdict,
  windowRunVerdict,
} from '../renovate-health.mjs';
import { parseWindow } from '../lib/renovate-window.mjs';

// ── parseRepositoryProblems ──────────────────────────────────────────────────

test('repository problems are read from the dashboard section, warnings only', () => {
  const body = [
    '## Repository problems',
    '',
    'These problems occurred while renovating this repository.',
    '',
    ' - ⚠️ WARN: execa promise rejection suppressed',
    ' - ℹ️ INFO: something routine',
    '',
    '## Awaiting Schedule',
    ' - [ ] <!-- unschedule-branch=renovate/x -->chore',
  ].join('\n');
  assert.deepEqual(parseRepositoryProblems(body), ['⚠️ WARN: execa promise rejection suppressed']);
});

test('a dashboard without a problems section reports none — and does not misread other sections', () => {
  assert.deepEqual(parseRepositoryProblems('## Open\n - [ ] tick'), []);
  assert.deepEqual(parseRepositoryProblems(''), []);
  assert.deepEqual(parseRepositoryProblems(null), []);
});

// ── classifyRenovateBranches ─────────────────────────────────────────────────

const ancestryOf = (map) => (branch) => map[branch] ?? null;

test('an ancestor branch with an open PR is an EMPTY PR — the #288 shape', () => {
  const out = classifyRenovateBranches(
    ['renovate/js-patchminor', 'main'],
    new Set(['renovate/js-patchminor']),
    ancestryOf({ 'renovate/js-patchminor': true }),
  );
  assert.deepEqual(out.emptyPr, ['renovate/js-patchminor']);
  assert.deepEqual(out.stale, []);
  assert.deepEqual(out.active, []);
});

test('an ancestor branch with NO open PR is a stale ref — the #290 class the repo setting cannot fully close', () => {
  const out = classifyRenovateBranches(
    ['renovate/lock-file-maintenance'],
    new Set(),
    ancestryOf({ 'renovate/lock-file-maintenance': true }),
  );
  assert.deepEqual(out.stale, ['renovate/lock-file-maintenance']);
});

test('a non-ancestor branch is active pending work, and non-renovate branches are ignored', () => {
  const out = classifyRenovateBranches(
    ['renovate/nx-monorepo', 'feature/foo', 'main'],
    new Set(['renovate/nx-monorepo']),
    ancestryOf({ 'renovate/nx-monorepo': false }),
  );
  assert.deepEqual(out.active, ['renovate/nx-monorepo']);
  assert.deepEqual(out.emptyPr, []);
  assert.deepEqual(out.stale, []);
});

test('an unanswerable ancestry check is reported as unknown, never silently dropped', () => {
  const out = classifyRenovateBranches(['renovate/x'], new Set(), ancestryOf({}));
  assert.deepEqual(out.unknown, ['renovate/x']);
});

// ── budget ───────────────────────────────────────────────────────────────────

test('open Renovate PRs consume prConcurrentLimit headroom', () => {
  const b = budget({ prConcurrentLimit: 5 }, [{ number: 1 }, { number: 2 }]);
  assert.equal(b.limit, 5);
  assert.equal(b.open, 2);
  assert.equal(b.headroom, 3);
});

// ── stabilityRows ────────────────────────────────────────────────────────────

test('the stability-days context is read per PR, and its absence is reported as such', () => {
  const rows = stabilityRows(
    [
      { number: 263, title: 'js patch/minor', head: { sha: 'aaa' }, created_at: '2026-08-28T07:08:43Z' },
      { number: 999, title: 'docker base images', head: { sha: 'bbb' }, created_at: '2026-09-04T07:05:00Z' },
    ],
    { aaa: [{ context: 'renovate/stability-days', status: 'pending' }], bbb: [] },
  );
  assert.deepEqual(rows.map((r) => [r.number, r.stability]), [[263, 'pending'], [999, 'absent']]);
});

// ── buildDigest ──────────────────────────────────────────────────────────────

test('a fully healthy week renders the one-line heartbeat, so silence means the JOB died', () => {
  // UPDATED AT THE CAUSE, item #485 — not relaxed. This case used to pass WITHOUT stating the
  // weekly sweep or the required set, because "healthy" was decided by four branch/dashboard
  // counters alone. That is precisely the hole: on 2026-09-18 the real digest printed this same
  // ✅ line while `main` had been failing a required gate for five hours. A healthy week must now
  // SAY that the sweep is green and that protection was readable, so a caller that never looked
  // cannot reach this line by omission.
  const md = buildDigest({
    problems: [],
    branches: { emptyPr: [], stale: [], active: ['renovate/nx-monorepo'], unknown: [] },
    budgetInfo: { limit: 5, open: 1, headroom: 4 },
    rows: [{ number: 1, title: 't', stability: 'success', created_at: '2026-08-28T00:00:00Z' }],
    blocked: [],
    sweep: { state: 'success', text: 'run 3073 is success' },
    requiredGlobs: ['app-ci / *'],
  });
  assert.match(md, /✅/);
  assert.doesNotMatch(md, /⚠️|❌/);
});

test('(#485) omitting the sweep and protection reads is NOT a healthy week', () => {
  // The companion to the case above, and the reason it had to change. The old signature let a
  // caller that never performed either read still render ✅. Fail closed instead: unknown is not a
  // pass, at either layer.
  const md = buildDigest({
    problems: [],
    branches: { emptyPr: [], stale: [], active: [], unknown: [] },
    budgetInfo: { limit: 5, open: 0, headroom: 5 },
    rows: [],
  });
  assert.doesNotMatch(md, /✅/, 'a digest that looked at neither signal must not claim health');
});

test('every anomaly class is surfaced, with the runbook action it maps to', () => {
  // The two item #485 signals are held CLEAN here on purpose: this case is about the branch and
  // dashboard classes, and letting the new counters supply its anomalies would make it pass even if
  // every assertion below stopped being rendered.
  const md = buildDigest({
    problems: ['⚠️ WARN: execa promise rejection suppressed'],
    branches: { emptyPr: ['renovate/a'], stale: ['renovate/b'], active: [], unknown: ['renovate/c'] },
    budgetInfo: { limit: 5, open: 5, headroom: 0 },
    rows: [{ number: 7, title: 'x', stability: 'pending', created_at: '2026-08-01T00:00:00Z' }],
    blocked: [],
    sweep: { state: 'success', text: 'run 3073 is success' },
    requiredGlobs: ['app-ci / *'],
  });
  assert.match(md, /execa promise rejection suppressed/); // dead channel — §5
  assert.match(md, /renovate\/a/); // empty PR — §2
  assert.match(md, /renovate\/b/); // stale ref — §2
  assert.match(md, /renovate\/c/); // unknown ancestry — never silently dropped
  assert.match(md, /headroom.*0|0.*headroom/i); // budget exhausted — §1
  assert.match(md, /stability-days/);
});

// ── Item #485 — the digest said "✅ Healthy" while `main` was five hours into a red required gate ─
//
// Run 3562 posted "✅ Healthy" to item #311 at 2026-09-18T11:57:15Z. At that moment the weekly sweep
// on `main` (run 3521) had been FAILURE since 07:02:22Z, and PR #478 — unmergeable on exactly that
// failure — was listed in a table whose only verdict column read `success`. The digest read the one
// ADVISORY check (`renovate/stability-days`) and never the required set.
//
// These tests pin both halves: the required-context read, and the sweep read.

const HEALTHY = { problems: [], branches: { emptyPr: [], stale: [], active: [], unknown: [] } };
const CLEAN = {
  ...HEALTHY,
  budgetInfo: { limit: 5, open: 0, headroom: 5 },
  rows: [],
  blocked: [],
  sweep: { state: 'success', text: 'run 3073 is success' },
  requiredGlobs: ['app-ci / *', 'infra-image-scan / infra-image-scan*'],
};

// ── blockedRequiredRows ──────────────────────────────────────────────────────

const PR = (number, sha, title = 'chore(deps): pin dependencies') => ({ number, title, head: { sha } });
const status = (context, state) => ({ context, status: state, created_at: '2026-09-18T07:43:44Z' });

test('(#485) a PR blocked by a REQUIRED context is reported, whatever stability-days says', () => {
  // The #478 shape exactly: the advisory check passed and the required sweep failed.
  const rows = blockedRequiredRows(
    [PR(478, 'aaa')],
    { aaa: [status('renovate/stability-days', 'success'), status('infra-image-scan / infra-image-scan', 'failure')] },
    ['infra-image-scan / infra-image-scan*'],
  );
  assert.equal(rows.length, 1, 'PR #478 is unmergeable on a required context and must be reported');
  assert.equal(rows[0].number, 478);
  assert.ok(rows[0].contexts.some((c) => c.includes('infra-image-scan')), 'the row must name the blocking context');
});

test('(#485) a failing ADVISORY context does not make a PR blocked — the control', () => {
  // Without this, the assertion above is satisfied by a function that flags every PR with any red
  // context, which would turn the digest into noise and retrain people to ignore it.
  const rows = blockedRequiredRows(
    [PR(479, 'bbb')],
    { bbb: [status('renovate/stability-days', 'failure'), status('infra-image-scan / infra-image-scan', 'success')] },
    ['infra-image-scan / infra-image-scan*'],
  );
  assert.deepEqual(rows, [], 'stability-days is advisory; a red one does not block a merge');
});

test('(#485) an unreadable protection payload yields no rows — and never a clean answer', () => {
  // null means "could not read". Manufacturing [] here would render "nothing is blocked", which is
  // the absence-reads-as-health fault this file exists to prevent. buildDigest counts it separately.
  assert.deepEqual(blockedRequiredRows([PR(1, 'ccc')], { ccc: [status('x / y', 'failure')] }, null), []);
  assert.deepEqual(blockedRequiredRows([PR(1, 'ccc')], { ccc: [status('x / y', 'failure')] }, []), []);
});

// ── selectNewestScheduledRun — the item #418 trap ────────────────────────────

test('(#485) the sweep is found by trigger_event, NOT by the `event` field', () => {
  // THE TRAP, measured over all 68 scheduled runs since 2026-07-31 and re-measured 2026-09-19: the
  // runs API reports `event` = "push" on EVERY scheduled run. `trigger_event` carries the truth.
  // A reader that filters on `event` finds nothing and concludes the sweep never ran — which is the
  // wrong conclusion item #418 nearly shipped.
  const runs = [
    { id: 3615, workflow_id: 'app-ci.yml', trigger_event: 'push', event: 'push', status: 'success', started: '2026-09-19T01:00:00Z' },
    { id: 3521, workflow_id: 'infra-image-scan.yml', trigger_event: 'schedule', event: 'push', status: 'failure', started: '2026-09-18T07:02:22Z' },
    { id: 3500, workflow_id: 'infra-image-scan.yml', trigger_event: 'pull_request', event: 'pull_request', status: 'success', started: '2026-09-18T09:00:00Z' },
  ];
  const run = selectNewestScheduledRun(runs, 'infra-image-scan.yml');
  assert.equal(run?.id, 3521, 'the scheduled sweep must be found despite event="push"');
});

test('(#485) another workflow’s scheduled run is not mistaken for the sweep', () => {
  const runs = [{ id: 1, workflow_id: 'wiki-maintain.yml', trigger_event: 'schedule', status: 'failure', started: '2026-09-18T07:00:00Z' }];
  assert.equal(selectNewestScheduledRun(runs, 'infra-image-scan.yml'), null);
});

test('(#485) the NEWEST scheduled run wins even if the page is out of order', () => {
  const runs = [
    { id: 1948, workflow_id: 'infra-image-scan.yml', trigger_event: 'schedule', status: 'failure', started: '2026-08-21T07:09:56Z' },
    { id: 3521, workflow_id: 'infra-image-scan.yml', trigger_event: 'schedule', status: 'failure', started: '2026-09-18T07:02:22Z' },
  ];
  assert.equal(selectNewestScheduledRun(runs, 'infra-image-scan.yml')?.id, 3521);
});

// ── selectNewestMainSweepRun — a STALE verdict is as wrong as an absent one ──
//
// The real 2026-09-25 page, which is the case this exists for: the 04:00 cron (3946) was red on one
// finding; it was allowlisted and merged, and the same gate passed on `main` at 12:33 (3975, push).
// Reading only the cron reports `❌ main is failure` for six days on a green `main`.
const PAGE_2026_09_25 = [
  { id: 3975, workflow_id: 'infra-image-scan.yml', trigger_event: 'push', prettyref: 'main', status: 'success', started: '2026-09-25T12:33:12Z', commit_sha: '09247f3da7' },
  { id: 3972, workflow_id: 'infra-image-scan.yml', trigger_event: 'pull_request', prettyref: '#553', status: 'success', started: '2026-09-25T11:34:24Z', commit_sha: '39ec964000' },
  { id: 3965, workflow_id: 'infra-image-scan.yml', trigger_event: 'push', prettyref: '076-account-deletion', status: 'success', started: '2026-09-25T10:33:34Z', commit_sha: 'a5c8f06300' },
  { id: 3959, workflow_id: 'infra-image-scan.yml', trigger_event: 'push', prettyref: 'renovate/docker-base-images', status: 'failure', started: '2026-09-25T07:36:38Z', commit_sha: 'd46747c400' },
  { id: 3946, workflow_id: 'infra-image-scan.yml', trigger_event: 'schedule', prettyref: 'main', status: 'failure', started: '2026-09-25T04:00:14Z', commit_sha: '174cbe5800' },
];

test('(#485b) `main`’s posture is the newest run ON main, cron or push — not the newest cron', () => {
  assert.equal(selectNewestMainSweepRun(PAGE_2026_09_25, 'infra-image-scan.yml')?.id, 3975);
  // The control: the old selector still answers the cron question, which the digest still reports.
  assert.equal(selectNewestScheduledRun(PAGE_2026_09_25, 'infra-image-scan.yml')?.id, 3946);
});

test('(#485b) a push run on ANOTHER BRANCH is never adopted as `main`’s posture', () => {
  // `prettyref` is the discriminator — `head_branch` is null on every run this build returns. Both
  // directions matter: 3959 is RED on a Renovate branch and 3965 is GREEN on a feature branch, and
  // adopting either would report some other branch's verdict as the one every PR inherits.
  const noMain = PAGE_2026_09_25.filter((r) => r.prettyref !== 'main');
  assert.equal(selectNewestMainSweepRun(noMain, 'infra-image-scan.yml'), null,
    'with no run on `main`, the answer must be null (→ UNKNOWN), never another branch’s run');
});

test('(#485b) a pull_request run is never `main`’s posture, even on a page full of them', () => {
  const prsOnly = [
    { id: 3958, workflow_id: 'infra-image-scan.yml', trigger_event: 'pull_request', prettyref: 'main', status: 'success', started: '2026-09-25T07:36:34Z' },
  ];
  assert.equal(selectNewestMainSweepRun(prsOnly, 'infra-image-scan.yml'), null);
});

test('(#485b) another workflow’s run on main is not mistaken for the sweep', () => {
  const other = [{ id: 1, workflow_id: 'wiki-maintain.yml', trigger_event: 'push', prettyref: 'main', status: 'failure', started: '2026-09-25T13:00:00Z' }];
  assert.equal(selectNewestMainSweepRun(other, 'infra-image-scan.yml'), null);
});

// ── sweepVerdict ─────────────────────────────────────────────────────────────

test('(#485) `status` carries the verdict on this forge, and a missing run is UNKNOWN not a pass', () => {
  assert.equal(sweepVerdict({ id: 3521, status: 'failure', started: 'x', commit_sha: '3cbe637e00' }).state, 'failure');
  assert.equal(sweepVerdict({ id: 3073, status: 'success', started: 'x', commit_sha: '1c1bd5b500' }).state, 'success');
  // The load-bearing one. "I could not find the sweep" must never render as green.
  assert.equal(sweepVerdict(null).state, 'unknown');
  assert.equal(sweepVerdict({ id: 1, status: 'running' }).state, 'unknown');
});

test('(#485b) a superseding run NAMES the verdict it replaces, and the event of both', () => {
  // Dropping the superseded red silently is how a digest starts hiding things again — item #485's own
  // fault. "green now, red at 04:00, a fix landed" is the sentence worth having.
  const v = sweepVerdict(
    { id: 3975, trigger_event: 'push', status: 'success', started: '2026-09-25T12:33:12Z', commit_sha: '09247f3da7' },
    { id: 3946, trigger_event: 'schedule', status: 'failure', started: '2026-09-25T04:00:14Z' },
  );
  assert.equal(v.state, 'success');
  assert.match(v.text, /push run/, 'the reader must be able to tell a push run from the weekly cron');
  assert.match(v.text, /supersedes the weekly cron run 3946/);
  assert.match(v.text, /FAILURE/, 'the superseded verdict must be stated, not dropped');
  // And with nothing superseded, no such clause is invented.
  const plain = sweepVerdict({ id: 3946, trigger_event: 'schedule', status: 'failure', started: 'x', commit_sha: 'ab' });
  assert.match(plain.text, /weekly cron/);
  assert.doesNotMatch(plain.text, /supersedes/);
});

// ── buildDigest — the ✅ Healthy line ────────────────────────────────────────

test('(#485b) the Healthy line names the run it read, and carries a superseded red', () => {
  // "the WEEKLY sweep is green" is a claim only the cron supports. When the verdict came from a push
  // run the line must not promise it, and a green push run that superseded a RED cron is the week's
  // CVE event — reported even though nothing is wrong now.
  const healthyFromPush = {
    ...CLEAN,
    sweep: sweepVerdict(
      { id: 3975, trigger_event: 'push', status: 'success', started: '2026-09-25T12:33:12Z', commit_sha: '09247f3da7' },
      { id: 3946, trigger_event: 'schedule', status: 'failure', started: '2026-09-25T04:00:14Z' },
    ),
  };
  const out = buildDigest(healthyFromPush);
  assert.match(out, /✅ \*\*Healthy/, 'a green sweep is still healthy');
  assert.doesNotMatch(out, /the weekly CVE sweep on `main` is green/,
    'the Healthy line must not promise a WEEKLY verdict it read from a push run');
  assert.match(out, /Read from run 3975 \(push run/);
  assert.match(out, /supersedes the weekly cron run 3946/, 'the superseded red must survive into the digest');
  assert.match(out, /FAILURE/);
});

test('(#485) ✅ Healthy still appears when everything really is healthy', () => {
  // The control for every assertion below: without it they all pass against a digest that has
  // simply stopped saying Healthy at all, which would be a different broken instrument.
  assert.match(buildDigest(CLEAN), /✅ \*\*Healthy/);
});

test('(#485) NO ✅ Healthy while the weekly sweep on main is failing', () => {
  const body = buildDigest({ ...CLEAN, sweep: { state: 'failure', text: 'run 3521 (2026-09-18T07:02:22Z) is FAILURE' } });
  assert.doesNotMatch(body, /✅ \*\*Healthy/, 'this is the 2026-09-18 11:57Z digest, verbatim');
  assert.match(body, /3521/, 'the digest must name the run so the operator can go and look');
});

test('(#485) NO ✅ Healthy while an UNKNOWN sweep verdict is all we have', () => {
  const body = buildDigest({ ...CLEAN, sweep: { state: 'unknown', text: 'no scheduled run found' } });
  assert.doesNotMatch(body, /✅ \*\*Healthy/, 'an unreadable sweep is the silence this digest exists to break');
});

test('(#485) NO ✅ Healthy while an open PR is blocked by a required context', () => {
  const body = buildDigest({
    ...CLEAN,
    blocked: [{ number: 478, title: 'chore(deps): pin dependencies', contexts: ['infra-image-scan / infra-image-scan'] }],
  });
  assert.doesNotMatch(body, /✅ \*\*Healthy/);
  assert.match(body, /#478/, 'the blocked PR must be named');
  assert.match(body, /infra-image-scan/, 'the blocking context must be named');
});

test('(#485) NO ✅ Healthy when branch protection could not be read at all', () => {
  // A missing scope must not present as "nothing is blocked" — that is the same class of fault as
  // the sweep being invisible, one layer up.
  assert.doesNotMatch(buildDigest({ ...CLEAN, requiredGlobs: null }), /✅ \*\*Healthy/);
  assert.doesNotMatch(buildDigest({ ...CLEAN, requiredGlobs: [] }), /✅ \*\*Healthy/);
});

test('(#485) the stability-days table no longer reads as a verdict on mergeability', () => {
  const body = buildDigest({ ...CLEAN, rows: [{ number: 478, title: 'pin deps', created_at: '2026-09-18T07:02:16Z', stability: 'success' }] });
  assert.match(body, /ADVISORY/, 'the column that said `success` for an unmergeable PR must say what it is');
});

// ── Item #1124: the weekly window run, whose ABSENCE only this digest can see ───────────────────

const WINDOW = parseWindow({ timezone: 'America/New_York', lockFileMaintenance: { schedule: ['* 2-4 * * 5'] } });
const NOW_FRI = new Date('2026-11-20T11:00:30Z'); // the digest's own Friday 11:00 UTC slot
const rrun = (over) => ({ id: 1, workflow_id: 'renovate.yml', trigger_event: 'schedule', prettyref: 'main', started: '2026-11-20T07:00:12Z', status: 'success', ...over });

test("this week's successful in-window run is success", () => {
  const v = windowRunVerdict([rrun({ id: 9 })], WINDOW, NOW_FRI);
  assert.equal(v.state, 'success');
  assert.equal(v.run.id, 9);
});

test('a FAILED window run is reported as failure (its verdict step already went red) — not absent', () => {
  assert.equal(windowRunVerdict([rrun({ status: 'failure' })], WINDOW, NOW_FRI).state, 'failure');
});

test('only nightly runs this week (outside the window) is ABSENT — the weekly run did not happen', () => {
  const v = windowRunVerdict([rrun({ started: '2026-11-20T03:00:09Z' }), rrun({ started: '2026-11-19T03:00:09Z' })], WINDOW, NOW_FRI);
  assert.equal(v.state, 'absent');
  assert.match(v.text, /did not happen/);
});

test("LAST week's window run does not certify this week", () => {
  assert.equal(windowRunVerdict([rrun({ started: '2026-11-11T07:00:12Z' })], WINDOW, NOW_FRI).state, 'absent');
});

test('a dispatched or branch run inside the window does not count — only the scheduled run on main', () => {
  assert.equal(windowRunVerdict([rrun({ trigger_event: 'workflow_dispatch' }), rrun({ prettyref: 'fix/x' })], WINDOW, NOW_FRI).state, 'absent');
});

test('the newest in-window run wins when there are two', () => {
  const v = windowRunVerdict([rrun({ id: 1, status: 'failure', started: '2026-11-20T07:00:12Z' }), rrun({ id: 2, started: '2026-11-20T08:30:00Z' })], WINDOW, NOW_FRI);
  assert.equal(v.run.id, 2);
});

test('an absent or failed window run is an anomaly in the digest — never "Healthy"', () => {
  for (const state of ['absent', 'failure']) {
    const body = buildDigest({ ...CLEAN, windowRun: { state, text: 'x' } });
    assert.doesNotMatch(body, /Healthy/);
    assert.match(body, new RegExp(`Renovate's weekly window run: ${state}`));
  }
  assert.match(buildDigest({ ...CLEAN, windowRun: { state: 'success', text: 'run 9 succeeded', run: {} } }), /Healthy[\s\S]*window run: run 9 succeeded/);
});

// ── Feature 117 US2 (T016, research R3): judge the `renovate` JOB, not the run ──────────────────────
//
// renovate.yml gained an `advisory-check` job before `renovate`. A known advisory turns that job, and so
// the RUN, red while Renovate itself ran fine. The window check must read the `renovate` job's outcome
// (an /actions/tasks row: same workflow, run_number = the run's index_in_repo, name `renovate`), or a
// known advisory reads as "Renovate's weekly window run FAILED".

const task = (over) => ({ id: 500, name: 'renovate', workflow_id: 'renovate.yml', run_number: 77, status: 'success', ...over });

test('advisory-check failed, renovate succeeded: the window run is judged success, and the advisory job is named', () => {
  const run = rrun({ id: 9, index_in_repo: 77, status: 'failure' });
  const jobs = [task({ name: 'advisory-check', status: 'failure' }), task({ name: 'renovate', status: 'success' })];
  const v = windowRunVerdict([run], WINDOW, NOW_FRI, undefined, jobs);
  assert.equal(v.state, 'success', `reported no successful window run: ${v.text}`);
  assert.match(v.text, /advisory-check/);
});

test('advisory-check failed and the renovate job failed too: failure', () => {
  const run = rrun({ id: 9, index_in_repo: 77, status: 'failure' });
  const jobs = [task({ name: 'advisory-check', status: 'failure' }), task({ name: 'renovate', status: 'failure' })];
  assert.equal(windowRunVerdict([run], WINDOW, NOW_FRI, undefined, jobs).state, 'failure');
});

test('a job row from another run or workflow is never read as this run\'s renovate job', () => {
  const run = rrun({ id: 9, index_in_repo: 77, status: 'failure' });
  const jobs = [task({ run_number: 78, status: 'success' }), task({ workflow_id: 'guardrails.yml', status: 'success' })];
  assert.equal(windowRunVerdict([run], WINDOW, NOW_FRI, undefined, jobs).state, 'failure', 'with no matching job row the run status stands');
});

// ── Item #1300 gap 1: the digest lists open eligible PRs carrying a `failed` record for their current head ──

test('item #1300: automergeSection lists an open PR whose current head has a failed record; an old head or another author does not count', async () => {
  const ledgerLib = await import('../lib/automerge-ledger.mjs');
  const at = '2026-12-18T10:00:00Z';
  const rec = (head, login = 'mcm-automerge') => ({ created_at: at, user: { login }, body: ledgerLib.formatRecord('failed', { pr: 1288, branch: 'renovate/lock-file-maintenance', head, cause: 'app-ci/affected,app-ci/app-e2e' }, 'red') });
  const pr = (head) => ({ number: 1288, head: { ref: 'renovate/lock-file-maintenance', sha: head } });
  const issue = { number: 1253, state: 'open', labels: [] };
  const now = new Date('2026-12-18T11:00:00Z');
  const lines = rh.automergeSection({ issue, comments: [rec('a'.repeat(40))], now, author: 'mcm-automerge', openPrs: [pr('a'.repeat(40))] });
  assert.match(lines.join('\n'), /red on their own change\*\*: 1/);
  assert.match(lines.join('\n'), /#1288 `renovate\/lock-file-maintenance` at `aaaaaaaaaaaa`: fails `app-ci\/affected`, `app-ci\/app-e2e`/);
  const moved = rh.automergeSection({ issue, comments: [rec('a'.repeat(40))], now, author: 'mcm-automerge', openPrs: [pr('b'.repeat(40))] });
  assert.doesNotMatch(moved.join('\n'), /red on their own change/, 'a record for an older head is history, not a red PR');
  const foreign = rh.automergeSection({ issue, comments: [rec('a'.repeat(40), 'jumbleknot')], now, author: 'mcm-automerge', openPrs: [pr('a'.repeat(40))] });
  assert.doesNotMatch(foreign.join('\n'), /red on their own change/, 'only the automerge account\'s records count');
});

// ── Item #1295: the job rows are paged; one page of /actions/tasks missed the window run after a busy window ──

function pagedTasks(pages, failAt = null) {
  const calls = [];
  const call = async (method, path) => {
    calls.push(path);
    const page = Number(/[?&]page=(\d+)/.exec(path)[1]);
    if (page === failAt) throw new Error('HTTP 500');
    return { workflow_runs: pages[page - 1] ?? [] };
  };
  return { call, calls };
}
const fill = (n, runNumber) => Array.from({ length: n }, (_, i) => task({ id: 9000 - i, name: 'app-e2e', workflow_id: 'app-ci.yml', run_number: runNumber }));

test('item #1295: the window run\'s jobs on page 3 are found, so the advisory verdict and the renovate-job judgement are real', async () => {
  const { readWindowRunJobs } = await import('../renovate-health.mjs');
  const run = rrun({ id: 10573, index_in_repo: 77, status: 'failure' });
  const pages = [fill(50, 90), fill(50, 80), [...fill(10, 78), task({ name: 'advisory-check', status: 'success' }), task({ name: 'renovate', status: 'success' }), ...fill(38, 76)], fill(50, 70)];
  const { call, calls } = pagedTasks(pages);
  const jobs = await readWindowRunJobs(call, '/repos/o/r', run);
  assert.equal(calls.length, 3, 'stops at the first page that reaches a row older than the run');
  assert.deepEqual(jobs.map((j) => j.name).sort(), ['advisory-check', 'renovate']);
  const v = windowRunVerdict([run], WINDOW, NOW_FRI, undefined, jobs);
  assert.equal(v.state, 'success', 'judged by its renovate job, not the red run status');
  assert.match(v.text, /judged by its renovate job/);
  const { preWindowAdvisory } = await import('../renovate-health.mjs');
  assert.equal(preWindowAdvisory({ job: v.advisoryJob, status: 'success' }).state, 'success');
});

test('item #1295: a job page that cannot be read gives null, so the advisory line stays "not available", never a pass', async () => {
  const { readWindowRunJobs, preWindowAdvisory } = await import('../renovate-health.mjs');
  const run = rrun({ id: 10573, index_in_repo: 77, status: 'success' });
  const { call } = pagedTasks([fill(50, 90), fill(50, 80)], 2);
  const jobs = await readWindowRunJobs(call, '/repos/o/r', run);
  assert.equal(jobs, null);
  const v = windowRunVerdict([run], WINDOW, NOW_FRI, undefined, jobs);
  assert.doesNotMatch(v.text, /judged by its renovate job/);
  assert.equal(preWindowAdvisory({ job: v.advisoryJob ?? null, status: 'success' }).state, 'not available');
});

test('item #1295: paging is bounded — a short page or maxPages ends it', async () => {
  const { readWindowRunJobs } = await import('../renovate-health.mjs');
  const run = rrun({ id: 1, index_in_repo: 77 });
  const short = pagedTasks([fill(50, 90), fill(3, 89)]);
  assert.deepEqual(await readWindowRunJobs(short.call, '/repos/o/r', run), []);
  assert.equal(short.calls.length, 2);
  const many = pagedTasks(Array.from({ length: 40 }, () => fill(50, 90)));
  await readWindowRunJobs(many.call, '/repos/o/r', run, 5);
  assert.equal(many.calls.length, 5);
});

// ── Feature 117 (T058): the six new digest sections and the trailer (research R9, R11; data-model "Weekly digest
// additions"). Pure functions; the names carry the Verify RED pattern. ──────────────────────────────────────────

const rh = await import('../renovate-health.mjs');
const DAY = 864e5;
const NOW = new Date('2026-12-18T11:00:00Z');
const ACCOUNTS = { dependencyBot: 'mcm-renovate', automerge: 'mcm-automerge', ciDigest: 'jumbleknot' };

test('shared failure: >=2 PRs and more than half on one required context is named FIRST in the digest; absent otherwise', () => {
  const checks = [
    { number: 1, code: 1, failed: ['guardrails / sast'] },
    { number: 2, code: 1, failed: ['guardrails / sast'] },
    { number: 3, code: 0, failed: [] },
  ];
  const lines = rh.sharedFailureSection(checks);
  assert.match(lines.join('\n'), /Shared failure.*guardrails\/sast.*2 of 3/s);
  assert.deepEqual(rh.sharedFailureSection([checks[0], checks[2]]), [], 'exactly half is not more than half');
  assert.deepEqual(rh.sharedFailureSection([checks[0]]), [], 'one PR is not shared');
  const digest = rh.buildDigest({ problems: [], branches: { emptyPr: [], stale: [], unknown: [], active: [] }, budgetInfo: { open: 3, limit: 7, headroom: 4 }, rows: [], requiredGlobs: ['x'], sharedFailure: lines });
  const body = digest.split('\n').filter(Boolean);
  assert.match(body[1], /Shared failure/, 'named first, right under the heading');
});

test('waiting delta: the four sections are counted, with the change since the previous digest\'s trailer', () => {
  const dash = [
    '## Rate-Limited', ' - [ ] <!-- unlimit-branch=renovate/a -->a', ' - [x] <!-- unlimit-branch=renovate/b -->b',
    '## Awaiting Schedule', ' - [ ] <!-- unschedule-branch=renovate/c -->c',
    '## Pending Approval', ' - [ ] <!-- approve-branch=renovate/d -->d',
    '## Pending Status Checks', ' - [ ] <!-- unpend-branch=renovate/e -->e',
    '## Open', ' - [ ] <!-- rebase-branch=renovate/f -->f',
  ].join('\n');
  assert.equal(rh.waitingCount(dash), 4, 'unticked boxes in the four waiting sections; Open is not waiting');
  const prev = [{ body: 'older\n<!-- renovate-health: waiting=9 routine=2 -->' }, { body: 'newer\n<!-- renovate-health: waiting=6 routine=5 -->' }, { body: 'a person' }];
  assert.deepEqual(rh.parseHealthTrailer(prev), { waiting: 6, routine: 5 }, 'the newest trailer');
  assert.match(rh.waitingSection(4, { waiting: 6 }), /4 waiting.*−2|4 waiting.*-2/);
  assert.match(rh.waitingSection(8, { waiting: 6 }), /\+2/);
  assert.match(rh.waitingSection(4, null), /first count/i, 'the first digest has no previous trailer');
  assert.equal(rh.healthTrailer({ waiting: 4, routine: 3 }), '<!-- renovate-health: waiting=4 routine=3 -->');
});

test('pre-window: the Friday run\'s advisory-check result is success, failure or error; never shown as a pass when unavailable', () => {
  assert.equal(rh.preWindowAdvisory({ job: { status: 'success' }, status: 'success' }).state, 'success');
  assert.equal(rh.preWindowAdvisory({ job: { status: 'failure' }, status: 'failure' }).state, 'failure');
  assert.equal(rh.preWindowAdvisory({ job: { status: 'failure' }, status: 'error' }).state, 'error');
  for (const missing of [{ job: null, status: null }, { job: { status: 'running' }, status: null }, { job: { status: 'success' }, status: null }]) {
    const v = rh.preWindowAdvisory(missing);
    assert.equal(v.state, 'not available');
    assert.doesNotMatch(v.text, /pass|success|green/i);
  }
});

test('automerge section: the week\'s merged and deploy records, and a paused or stopped line for as long as it lasts', () => {
  const rec = (kind, fields, at) => ({ created_at: at, user: { login: ACCOUNTS.automerge }, body: `x\n\n<!-- dep-automerge: kind=${kind} pr=${fields.pr ?? '-'} branch=${fields.branch ?? '-'} head=- updates=- cause=- merge=${fields.merge ?? '-'} outcome=${fields.outcome ?? '-'} run=${fields.run ?? '-'} -->` });
  const comments = [
    rec('merged', { pr: 5, branch: 'renovate/ci-tooling', merge: 'a'.repeat(40) }, new Date(NOW - 10 * DAY).toISOString()),
    rec('merged', { pr: 7, branch: 'renovate/patch-and-minor', merge: 'b'.repeat(40) }, new Date(NOW - 2 * DAY).toISOString()),
    rec('deploy', { merge: 'b'.repeat(40), outcome: 'success', run: 44 }, new Date(NOW - 2 * DAY).toISOString()),
  ];
  const text = rh.automergeSection({ issue: { number: 1253, state: 'open', labels: [] }, comments, now: NOW, author: ACCOUNTS.automerge }).join('\n');
  assert.match(text, /#7/);
  assert.doesNotMatch(text, /#5\b/, 'last week\'s merge is not this week\'s');
  assert.match(text, /success/);
  const paused = rh.automergeSection({ issue: { number: 1253, state: 'open', labels: [{ name: 'automerge/paused' }] }, comments: [], now: NOW, author: ACCOUNTS.automerge }).join('\n');
  assert.match(paused, /paused/i);
  const stopped = rh.automergeSection({ issue: { number: 1253, state: 'open', labels: [{ name: 'automerge/stopped' }] }, comments: [], now: NOW, author: ACCOUNTS.automerge }).join('\n');
  assert.match(stopped, /stopped/i);
  const off = rh.automergeSection({ issue: { number: 1253, state: 'closed', labels: [] }, comments: [], now: NOW, author: ACCOUNTS.automerge }).join('\n');
  assert.match(off, /off|closed/i);
});

test('routine count: the window\'s bot PRs against the cap of 5, with the reason when exceeded', () => {
  const window = { timezone: 'UTC', hours: new Set([7]), dow: new Set([5]) };
  const now = new Date('2026-12-25T11:00:00Z');
  const accounts = { dependencyBot: 'mcm-renovate' };
  const at = '2026-12-25T07:05:00Z';
  const pr = (branch, extra = {}) => ({ number: extra.number ?? 1, head: { ref: branch }, user: { login: 'mcm-renovate' }, created_at: at, state: 'closed', merged: true, ...extra });
  const five = ['renovate/ci-tooling', 'renovate/docker-images', 'renovate/digest-pins', 'renovate/patch-and-minor', 'renovate/lock-file-maintenance'].map((b, i) => pr(b, { number: i + 1 }));
  const count = (prs) => rh.routineCount(prs, { accounts, window, now });

  const ok = count([...five, pr('renovate/nx-major', { number: 9 })]);
  assert.deepEqual([ok.count, ok.cap, ok.exceeded], [5, 5, false], 'a major is not routine');
  const over = count([...five, pr('renovate/lock-file-maintenance-cargo-deps', { number: 9 })]);
  assert.equal(over.exceeded, true);
  assert.match(over.reason, /lock-file-maintenance-cargo-deps/);

  // Item #1338: a merged PR whose branch was deleted reports refs/pull/<n>/head; head.label keeps the name.
  const deleted = five.map((p) => ({ ...p, head: { ref: `refs/pull/${p.number}/head`, label: p.head.ref } }));
  assert.equal(count(deleted).count, 5, 'merged PRs with deleted branches are counted from head.label');
  assert.equal(rh.prBranch({ head: { ref: 'refs/pull/7/head', label: 'renovate/ci-tooling' } }), 'renovate/ci-tooling');

  // Any bot branch spends the window's budget, not only the five named groups.
  const outside = count([...five, pr('renovate/keycloak', { number: 9 })]);
  assert.equal(outside.count, 6);
  assert.match(outside.reason, /renovate\/keycloak/);

  // A person's PR on a bot branch, a security fix, and a PR from outside the window do not count.
  assert.equal(count([...five, pr('renovate/ci-tooling', { number: 9, user: { login: 'someone' } })]).count, 5);
  assert.equal(count([...five, pr('renovate/npm-lodash-vulnerability', { number: 9, labels: [{ name: 'security' }] })]).count, 5);
  assert.equal(count([...five, pr('renovate/ci-tooling', { number: 9, created_at: '2026-12-25T03:00:00Z' })]).count, 5);
  assert.equal(count([...five, pr('renovate/ci-tooling', { number: 9, created_at: '2026-12-18T07:05:00Z' })]).count, 5, 'last week\'s window is not this week\'s');
});

test('item #1338: the report says the window is still draining, names the open PRs, and never calls an open lock-file refresh starved', () => {
  const window = { timezone: 'UTC', hours: new Set([7]), dow: new Set([5]) };
  const now = new Date('2026-12-25T11:00:00Z');
  const base = { user: { login: 'mcm-renovate' }, created_at: '2026-12-25T07:05:00Z' };
  const prs = [
    { ...base, number: 11, head: { ref: 'refs/pull/11/head', label: 'renovate/ci-tooling' }, state: 'closed', merged: true },
    { ...base, number: 12, head: { ref: 'renovate/lock-file-maintenance' }, state: 'open', merged: false },
    { ...base, number: 13, head: { ref: 'renovate/docker-images' }, state: 'open', merged: false },
  ];
  const routine = rh.routineCount(prs, { accounts: { dependencyBot: 'mcm-renovate' }, window, now });
  assert.deepEqual(routine.draining.map((d) => d.number), [12, 13]);
  const line = rh.drainingLine(routine);
  assert.match(line, /still draining/);
  assert.match(line, /#12 `renovate\/lock-file-maintenance`/);
  assert.match(line, /#13/);
  assert.match(line, /not starved/);
  assert.match(line, /not final/);
  assert.match(rh.drainingLine(rh.routineCount(prs.slice(0, 1), { accounts: { dependencyBot: 'mcm-renovate' }, window, now })), /finished/);
});

test('mobile freshness: the newest main run with mobile model-decision results, flagged after 14 days', () => {
  assert.equal(rh.mobileFreshness({ date: new Date(NOW - 3 * DAY).toISOString(), runId: 9300 }, NOW).state, 'fresh');
  const stale = rh.mobileFreshness({ date: new Date(NOW - 15 * DAY).toISOString(), runId: 9000 }, NOW);
  assert.equal(stale.state, 'stale');
  assert.match(stale.text, /15 days/);
  assert.equal(rh.mobileFreshness(null, NOW).state, 'unknown', 'none found is not fresh');
});

// ── Feature 118 (US2-AC5, US2-AC7, US2-AC8; FR-012, FR-014): what was ignored, and for whom ───────

const trailer = (kind, pr = 7) => `x\n\n<!-- dep-automerge: kind=${kind} pr=${pr} branch=renovate/ci-tooling head=${'a'.repeat(40)} updates=- cause=- merge=${'m'.repeat(40)} outcome=- run=- -->`;
const said = (body, login, daysAgo, n) => ({ body, user: { login }, created_at: new Date(NOW - daysAgo * DAY).toISOString(), html_url: `https://forge/c/${n}` });
const ciDigestBody = (job) => `<!-- ci-digest:job=${job} -->\n| **Commit** | \`abcdef12\` |\n| **Failing step** | sast-static-scan |`;

test('automergeSection: counts only the automerge account\'s records, so a forged merged record is not counted', () => {
  const comments = [said(trailer('merged', 7), ACCOUNTS.automerge, 1, 1), said(trailer('merged', 8), 'someone', 1, 2)];
  const text = rh.automergeSection({ issue: { number: 1253, state: 'open', labels: [] }, comments, now: NOW, author: ACCOUNTS.automerge }).join('\n');
  assert.match(text, /Automatic merges this week\*\*: 1/);
  assert.doesNotMatch(text, /#8\b/, 'the forged merge is not counted');
});

test('ignoredForWeek: foreign ledger trailers and foreign ci-digest comments on renovate/* PRs, from this week only', () => {
  const ledgerComments = [
    said(trailer('merged'), ACCOUNTS.automerge, 1, 1),
    said(trailer('merged'), 'someone', 2, 2),
    said(trailer('deploy'), 'someone', 9, 3), // last week
    said('a person talking', 'someone', 1, 4),
  ];
  const prComments = [
    { number: 1301, ref: 'renovate/ci-tooling', comments: [said(ciDigestBody('sast'), 'someone', 1, 5), said(ciDigestBody('sast'), ACCOUNTS.ciDigest, 1, 6), said(ciDigestBody('sast'), 'someone', 10, 7)] },
    { number: 1400, ref: 'feature/x', comments: [said(ciDigestBody('sast'), 'someone', 1, 8)] },
  ];
  const ignored = rh.ignoredForWeek({ ledgerComments, prComments, accounts: ACCOUNTS, now: NOW });
  assert.deepEqual(ignored, [
    { source: 'ledger', kind: 'merged', author: 'someone', url: 'https://forge/c/2', at: new Date(NOW - 2 * DAY).toISOString() },
    { source: 'ci-digest', kind: 'sast', author: 'someone', url: 'https://forge/c/5', at: new Date(NOW - 1 * DAY).toISOString(), pr: 1301 },
  ]);
});

test('ignoredSection: a count by source and one linked line each, or exactly "none"; buildDigest always carries it', () => {
  const ignored = [
    { source: 'ledger', kind: 'merged', author: 'someone', url: 'https://forge/c/2', at: 'x' },
    { source: 'ci-digest', kind: 'sast', author: 'someone', url: 'https://forge/c/5', at: 'x', pr: 1301 },
  ];
  const text = rh.ignoredSection(ignored).join('\n');
  assert.match(text, /^Ignored for who posted them this week: 2 \(1 ledger record, 1 CI failure digest\)$/m);
  assert.match(text, /^- ledger record `merged` by @someone: https:\/\/forge\/c\/2$/m);
  assert.match(text, /^- CI failure digest `sast` on #1301 by @someone: https:\/\/forge\/c\/5$/m);
  assert.ok(rh.ignoredSection([]).includes('Ignored for who posted them this week: none'));
  const base = { problems: [], branches: { emptyPr: [], stale: [], unknown: [], active: [] }, budgetInfo: { open: 0, limit: 7, headroom: 7 }, rows: [], requiredGlobs: ['x'] };
  assert.match(rh.buildDigest(base), /^Ignored for who posted them this week: none$/m, 'present even when nothing was ignored');
  assert.match(rh.buildDigest({ ...base, ignored }), /Ignored for who posted them this week: 2/);
  assert.match(rh.buildDigest({ ...base, ignored: null }), /Ignored for who posted them this week: UNKNOWN/, 'an unreadable source is never "none"');
});

test('nonBotWorkSection: open bot PRs carrying automerge/non-bot-work, listed by number and branch, or exactly "none"', () => {
  const p = (number, ref, login, labels, state = 'open') => ({ number, state, head: { ref }, user: { login }, labels: labels.map((name) => ({ name })) });
  const prs = [
    p(1302, 'renovate/patch-and-minor', ACCOUNTS.dependencyBot, ['automerge/non-bot-work']),
    p(1303, 'renovate/ci-tooling', 'jumbleknot', ['automerge/non-bot-work']), // labelled, but not a bot PR
    p(1304, 'renovate/docker-images', ACCOUNTS.dependencyBot, ['automerge/non-bot-work'], 'closed'),
    p(1305, 'renovate/digest-pins', ACCOUNTS.dependencyBot, []),
  ];
  const text = rh.nonBotWorkSection(prs, ACCOUNTS).join('\n');
  assert.match(text, /^- #1302 renovate\/patch-and-minor$/m);
  assert.doesNotMatch(text, /#1303|#1304|#1305/);
  assert.ok(rh.nonBotWorkSection([], ACCOUNTS).includes('Bot pull requests carrying non-bot work: none'));
  const base = { problems: [], branches: { emptyPr: [], stale: [], unknown: [], active: [] }, budgetInfo: { open: 0, limit: 7, headroom: 7 }, rows: [], requiredGlobs: ['x'] };
  assert.match(rh.buildDigest(base), /^Bot pull requests carrying non-bot work: none$/m, 'always present');
  assert.match(rh.buildDigest({ ...base, nonBotWork: rh.nonBotWorkSection(prs, ACCOUNTS) }), /^- #1302 renovate\/patch-and-minor$/m);
});

// ── item #1283: a controller that fails every pass is reported where someone looks ───────────────

const WEEK_END = new Date('2026-12-18T12:00:00Z');
const ctrlPass = (id, started, status = 'success', extra = {}) => ({ id, workflow_id: 'dependency-automerge.yml', prettyref: 'main', trigger_event: 'schedule', started, status, ...extra });
const halfHourly = (n, status = 'success', from = Date.parse('2026-12-18T11:30:00Z')) =>
  Array.from({ length: n }, (_, i) => ctrlPass(1000 - i, new Date(from - i * 18e5).toISOString(), status));

test('(1283) a week of green passes is ok and names the count', () => {
  const r = controllerPassesSection(halfHourly(10), WEEK_END);
  assert.equal(r.state, 'ok');
  assert.match(r.lines.join('\n'), /10 this week, none failed/);
});

test('(1283) failed passes are counted with the longest run of failures, and the digest is not healthy', () => {
  const runs = [...halfHourly(3, 'failure'), ...halfHourly(2, 'success', Date.parse('2026-12-18T10:00:00Z')), ctrlPass(1, '2026-12-18T09:00:00Z', 'failure')];
  const r = controllerPassesSection(runs, WEEK_END);
  assert.equal(r.state, 'failing');
  assert.match(r.lines[0], /4 of 6 FAILED this week \(longest run of failures: 3; newest pass: run 1000, failure\)/);
  assert.match(r.lines[0], /protection-unreadable/);
  const md = buildDigest({ ...CLEAN, controller: r });
  assert.doesNotMatch(md, /✅ \*\*Healthy/);
  assert.match(md, /❌ \*\*Automerge controller passes\*\*: 4 of 6 FAILED/);
});

test('(1321) one failed pass that a later pass recovered from is a warning naming the run, and the digest stays healthy', () => {
  const runs = halfHourly(10);
  runs[4] = { ...runs[4], status: 'failure' };
  const r = controllerPassesSection(runs, WEEK_END);
  assert.equal(r.state, 'warning');
  assert.match(r.lines[0], /^⚠️ .*1 of 10 failed this week.*recovered.*newest pass: run 1000, success.*Failed: run 996/);
  const md = buildDigest({ ...CLEAN, controller: r });
  assert.match(md, /✅ \*\*Healthy/);
  assert.match(md, /1 of 10 failed this week/, 'a warning is still shown, weekly section or not');
  assert.equal(md.split('1 of 10 failed this week').length, 2, 'and shown once');
});

test('(1321) two failures in a row, or a failed newest pass, are still failing', () => {
  const row = halfHourly(10);
  for (const i of [4, 5]) row[i] = { ...row[i], status: 'failure' };
  const newest = halfHourly(10);
  newest[0] = { ...newest[0], status: 'failure' };
  for (const runs of [row, newest]) {
    const r = controllerPassesSection(runs, WEEK_END);
    assert.equal(r.state, 'failing');
    assert.match(r.lines[0], /^❌ /);
    assert.doesNotMatch(buildDigest({ ...CLEAN, controller: r }), /✅ \*\*Healthy/);
  }
});

test('(1321) a recovered failure does not soften a schedule gap', () => {
  const runs = [...halfHourly(3), ctrlPass(2, '2026-12-17T20:00:00Z', 'failure'), ctrlPass(1, '2026-12-17T19:30:00Z')];
  const r = controllerPassesSection(runs, WEEK_END);
  assert.equal(r.state, 'failing');
  assert.match(r.lines.join('\n'), /hours without a pass after run 2/);
});

test('(1321) a pass killed at the job limit is said to have no failure digest; any other failure points to its digest', () => {
  const failedAfter = (seconds) => {
    const runs = halfHourly(10);
    runs[4] = { ...runs[4], status: 'failure', stopped: new Date(Date.parse(runs[4].started) + seconds * 1000).toISOString() };
    return controllerPassesSection(runs, WEEK_END).lines[0];
  };
  assert.match(failedAfter(901), /run 996 \(killed at the 15-minute job limit, so it has no failure digest\)/); // run 10715, 2026-12-19
  assert.doesNotMatch(failedAfter(901), /failure digest names why/);
  assert.match(failedAfter(330), /failure digest names why/);
  assert.doesNotMatch(failedAfter(330), /job limit/);
});

test('(1283) a scheduler gap longer than the threshold is reported; a run off main, or older than a week, is not counted', () => {
  const runs = [
    ctrlPass(3, '2026-12-18T11:30:00Z'),
    ctrlPass(2, '2026-12-17T20:00:00Z'), // 15.5 h before the next pass
    ctrlPass(9, '2026-12-18T11:00:00Z', 'failure', { prettyref: 'renovate/x' }),
    ctrlPass(8, '2026-12-01T00:00:00Z', 'failure'),
  ];
  const r = controllerPassesSection(runs, WEEK_END);
  assert.equal(r.state, 'failing');
  assert.match(r.lines.join('\n'), /2 this week, none failed/);
  assert.match(r.lines.join('\n'), /15\.5 hours without a pass after run 2/);
  assert.match(r.lines.join('\n'), /the forge was down or its scheduler skipped runs/, 'the digest cannot know which, so it names both');
  assert.ok(CONTROLLER_GAP_HOURS < 15.5);
});

test('(1283) no pass this week is absent, unreadable runs are unknown — neither is healthy', () => {
  assert.equal(controllerPassesSection([], WEEK_END).state, 'absent');
  assert.equal(controllerPassesSection(null, WEEK_END).state, 'unknown');
  assert.doesNotMatch(buildDigest({ ...CLEAN, controller: controllerPassesSection(null, WEEK_END) }), /✅ \*\*Healthy/);
  assert.match(buildDigest({ ...CLEAN, controller: controllerPassesSection(halfHourly(2), WEEK_END) }), /✅ \*\*Healthy/);
});

// ── Feature 121 (US3; FR-007, FR-010, SC-004): the digest record and what it holds for each pin ───────────────

const HEX = (c) => `sha256:${c.repeat(64)}`;
const at = (days) => new Date(NOW - days * DAY).toISOString().slice(0, 19) + 'Z';
const stampAt = (days) => at(days).replace(/\D/g, '');
const release = (c, days) => ({ version: stampAt(days), digest: HEX(c), releaseTimestamp: at(days) });
const pinned = (c, days, image = 'docker.io/library/node:26-bookworm') => ({ image, digest: HEX(c), stamp: stampAt(days) });
const okRuns = (fromDays = 7) => Array.from({ length: fromDays * 2 }, (_, i) => ({ at: at(i / 2), outcome: 'ok', recorded: 0, errors: [] }));
const matured = (over) => rh.maturedDigestsSection({ pins: [], records: new Map(), runs: okRuns(), excluded: new Map(), now: NOW, ...over });

test('Matured digests: a normal week shows each pin, its age, the newest recorded digest and the newest one aged 3 days', () => {
  const image = 'docker.io/library/node:26-bookworm';
  const { state, lines } = matured({
    pins: [pinned('a', 6), pinned('a', 6)],
    records: new Map([[image, { releases: [release('a', 6), release('b', 4), release('c', 1)] }]]),
  });
  const text = lines.join('\n');
  assert.equal(state, 'ok');
  assert.match(text, /Matured digests/);
  const row = lines.filter((l) => l.includes('node:26-bookworm'));
  assert.equal(row.length, 1, 'the same pin in two files is one row');
  assert.match(row[0], /aaaaaaa.*6 d.*ccccccc.*1 d.*bbbbbbb.*4 d/);
  assert.doesNotMatch(text, /⚠️/);
});

test('Matured digests: a pin over 10 days old with a newer matured digest is flagged; an old pin with nothing newer is not', () => {
  const image = 'docker.io/library/node:26-bookworm';
  const behind = matured({ pins: [pinned('a', 12)], records: new Map([[image, { releases: [release('a', 12), release('b', 4)] }]]) });
  assert.match(behind.lines.find((l) => l.includes('node:26')), /⚠️/);
  for (const releases of [[release('a', 12)], [release('a', 12), release('b', 1)]]) {
    const { lines } = matured({ pins: [pinned('a', 12)], records: new Map([[image, { releases }]]) });
    assert.doesNotMatch(lines.join('\n'), /⚠️/);
  }
});

test('Matured digests: a failed or partial run this week is reported with its images and reasons; an older one is not', () => {
  const runs = okRuns();
  runs[3] = { ...runs[3], outcome: 'partial', errors: [{ image: 'ghcr.io/astral-sh/uv:0.14.0', reason: 'ghcr.io manifests/0.14.0 → 503' }] };
  runs.push({ at: at(9), outcome: 'failed', recorded: 0, errors: [{ image: 'quay.io/old/one:1', reason: 'x' }] });
  const { state, lines } = matured({ runs });
  assert.equal(state, 'failing');
  const text = lines.join('\n');
  assert.match(text, /⚠️.*partial.*ghcr\.io\/astral-sh\/uv:0\.14\.0.*503/);
  assert.doesNotMatch(text, /quay\.io\/old/);
});

test('Matured digests: one missed run, a recorder that stopped, and an empty log are each reported', () => {
  const missedOne = okRuns();
  missedOne.splice(4, 1); // a 24 h hole in a 12-hourly schedule
  assert.equal(matured({ runs: missedOne }).state, 'failing');
  assert.match(matured({ runs: missedOne }).lines.join('\n'), /⚠️.*no run for 24 h/);
  const stopped = matured({ runs: okRuns().slice(6) });
  assert.match(stopped.lines.join('\n'), /⚠️.*no run for 72 h/);
  assert.match(matured({ runs: [] }).lines.join('\n'), /⚠️.*no run/);
});

test('Matured digests: a hole that began before this week still counts when it ended in it, and jitter does not', () => {
  const hole = [...okRuns(6), { at: at(8), outcome: 'ok', recorded: 0, errors: [] }];
  assert.match(matured({ runs: hole }).lines.join('\n'), /⚠️.*no run for/);
  const late = okRuns().map((r, i) => (i === 5 ? { ...r, at: at(5 / 2 - 0.2) } : r));
  assert.equal(matured({ runs: late }).state, 'ok', 'a run started five hours late is not a missed one');
});

test('Matured digests: an unreadable branch is UNKNOWN, never hidden, and an unreadable or missing record names its image', () => {
  const unknown = matured({ runs: null });
  assert.equal(unknown.state, 'unknown');
  assert.match(unknown.lines.join('\n'), /⚠️.*could not/i);
  const one = matured({ pins: [pinned('a', 6), pinned('b', 6, 'quay.io/x/y:1')], records: new Map([['quay.io/x/y:1', null]]) });
  assert.match(one.lines.find((l) => l.includes('node:26')), /no record/);
  assert.match(one.lines.find((l) => l.includes('quay.io/x/y')), /no record/);
});

test('Matured digests: an excluded image is listed with its reason instead of ages', () => {
  const { lines } = matured({ pins: [pinned('a', 40)], excluded: new Map([['docker.io/library/node:26-bookworm', 'needs a login']]) });
  assert.match(lines.find((l) => l.includes('node:26')), /excluded: needs a login/);
});

test('Matured digests: buildDigest always carries the section, and a failing or unknown recorder is not Healthy', () => {
  const healthy = rh.buildDigest({ ...CLEAN, matured: matured({}) });
  assert.match(healthy, /Healthy/);
  assert.match(healthy, /Matured digests/);
  for (const runs of [null, []]) {
    const body = rh.buildDigest({ ...CLEAN, matured: matured({ runs }) });
    assert.doesNotMatch(body, /✅ \*\*Healthy/);
    assert.match(body, /Matured digests/);
  }
  assert.match(rh.buildDigest(CLEAN), /Matured digests.*not read/s, 'a caller that never read the record says so');
});

test('item #1336: the data branch\'s protection is checked, and anything but "the bot alone, admins included" is a warning', () => {
  const BOT = 'mcm-renovate';
  const rule = (over = {}) => ({
    rule_name: 'renovate-digest-record', enable_push: true, enable_push_whitelist: true, push_whitelist_usernames: [BOT],
    push_whitelist_teams: [], push_whitelist_deploy_keys: false, apply_to_admins: true, ...over,
  });
  const main = { rule_name: 'main', enable_push: true, enable_push_whitelist: true, push_whitelist_usernames: ['jumbleknot'] };
  const ok = rh.recordProtectionLines([main, rule()], BOT);
  assert.equal(ok.length, 1);
  assert.doesNotMatch(ok[0], /⚠️/);
  const warned = (over) => rh.recordProtectionLines([main, rule(over)], BOT).join('\n');
  assert.match(warned({ enable_push_whitelist: false }), /⚠️.*not restricted/);
  assert.match(warned({ push_whitelist_usernames: [BOT, 'someone'] }), /⚠️.*other accounts may push: someone/);
  assert.match(warned({ push_whitelist_teams: ['Owners'] }), /⚠️.*teams may push/);
  assert.match(warned({ push_whitelist_deploy_keys: true }), /⚠️.*deploy keys/);
  assert.match(warned({ apply_to_admins: false }), /⚠️.*admins are exempt/);
  assert.match(warned({ enable_force_push: true }), /⚠️.*force push/);
  assert.match(warned({ push_whitelist_usernames: ['someone'] }), /⚠️.*mcm-renovate is not allowed to push/);
  assert.match(rh.recordProtectionLines([main], BOT).join(''), /⚠️.*NO branch protection/);
  assert.match(rh.recordProtectionLines(null, BOT).join(''), /⚠️.*could not be read.*NOT verified/);

  // A warning there marks the section failing, so the digest's header says the recorder needs a look.
  const now = new Date('2026-12-25T11:00:00Z');
  const runs = [{ at: '2026-12-25T07:00:00Z', outcome: 'ok', recorded: 0, errors: [] }];
  const section = (protection) => rh.maturedDigestsSection({ pins: [], records: new Map(), runs, excluded: new Map(), now, protection });
  assert.equal(section(ok).state, 'ok', 'a healthy recorder with a verified protection');
  assert.equal(section(rh.recordProtectionLines(null, BOT)).state, 'failing');
});
