// T039 — `decide()` and the CLI surface of scripts/feature-flag-housekeeping.mjs (feature 122, US3;
// contracts/flag-housekeeping-cli.md "Decisions"; data-model.md §2 production states, §4 backlog artefacts).
// Pure and offline: records, states and open issues are fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decide, parseArgs, run, TITLES } from '../feature-flag-housekeeping.mjs';

const TODAY = '2027-02-10';
const release = (name, extra = {}) => ({ name, kind: 'release', created: '2027-01-01', removal: '2027-01-31', ...extra });
const experiment = (name, extra = {}) => ({ name, kind: 'experiment', created: '2027-01-01', removal: '2027-01-31', variants: ['control', 'compact'], default: 'control', ...extra });
const killSwitch = (name) => ({ name, kind: 'kill-switch', created: '2025-01-01' });
const issue = (number, title, labels = ['feature-flag']) => ({ number, title, labels });
const opened = (actions, item) => actions.filter((a) => a.action === 'open' && a.item === item);

test('an overdue flag fully on opens one cleanup item; with it open, a re-run opens none (AC1, AC6)', () => {
  const r = release('mcm.shelf.new');
  const a = decide({ records: [r], states: { 'mcm.shelf.new': 'on-for-everyone' }, openIssues: [], today: TODAY });
  assert.equal(opened(a, 'cleanup').length, 1);
  const c = opened(a, 'cleanup')[0];
  assert.equal(c.title, '[flag:mcm.shelf.new] Remove released flag');
  assert.deepEqual(c.labels, ['feature-flag', 'type/chore']);
  assert.match(c.body, /feature-flags\/mcm\.shelf\.new\.yaml/);
  const again = decide({ records: [r], states: { 'mcm.shelf.new': 'on-for-everyone' }, openIssues: [issue(7, c.title, c.labels)], today: TODAY });
  assert.deepEqual(again, []);
});

for (const state of ['partial', 'off', 'absent']) {
  test(`an overdue flag that is ${state} opens one decision issue offering release, remove and extend (AC7)`, () => {
    const a = decide({ records: [release('mcm.shelf.new')], states: { 'mcm.shelf.new': state }, openIssues: [], today: TODAY });
    const d = opened(a, 'decision');
    assert.equal(d.length, 1);
    assert.equal(d[0].title, '[flag:mcm.shelf.new] Decide: release, remove or extend');
    assert.deepEqual(d[0].labels, ['feature-flag', 'flag/needs-decision']);
    assert.match(d[0].body, /\*\*Release\*\*/);
    assert.match(d[0].body, /\*\*Remove\*\*.*flag-decision\/remove/s);
    assert.match(d[0].body, /\*\*Extend\*\*/);
    assert.match(d[0].body, new RegExp(`production state: \`${state}\``));
    assert.equal(opened(a, 'cleanup').length, 0);
  });
}

test('an already extended flag is offered release or remove, never extend (AC10)', () => {
  const r = release('mcm.shelf.new', { removal: '2027-02-05', extension: { from: '2027-01-31', reason: 'mobile' } });
  const d = opened(decide({ records: [r], states: { 'mcm.shelf.new': 'partial' }, openIssues: [], today: TODAY }), 'decision')[0];
  assert.doesNotMatch(d.body, /\*\*Extend\*\*/);
  assert.match(d.body, /already extended/);
});

test('an open decision issue is not opened twice', () => {
  const a = decide({ records: [release('mcm.shelf.new')], states: { 'mcm.shelf.new': 'off' }, openIssues: [issue(9, TITLES.decision('mcm.shelf.new'), ['feature-flag', 'flag/needs-decision'])], today: TODAY });
  assert.deepEqual(a, []);
});

test('a decision issue labelled flag-decision/remove opens one removal item (AC8), and only one', () => {
  const dec = issue(9, TITLES.decision('mcm.shelf.new'), ['feature-flag', 'flag/needs-decision', 'flag-decision/remove']);
  const a = decide({ records: [release('mcm.shelf.new')], states: { 'mcm.shelf.new': 'off' }, openIssues: [dec], today: TODAY });
  const r = opened(a, 'removal');
  assert.equal(r.length, 1);
  assert.equal(r[0].title, '[flag:mcm.shelf.new] Remove unreleased feature');
  assert.deepEqual(r[0].labels, ['feature-flag', 'type/chore']);
  assert.match(r[0].body, /#9/);
  const again = decide({ records: [release('mcm.shelf.new')], states: { 'mcm.shelf.new': 'off' }, openIssues: [dec, issue(10, r[0].title)], today: TODAY });
  assert.deepEqual(again, []);
});

test('a flag turned fully on while its decision issue is open: a cleanup item, and the decision issue closed (AC9)', () => {
  const dec = issue(9, TITLES.decision('mcm.shelf.new'), ['feature-flag', 'flag/needs-decision']);
  const a = decide({ records: [release('mcm.shelf.new')], states: { 'mcm.shelf.new': 'on-for-everyone' }, openIssues: [dec], today: TODAY });
  assert.equal(opened(a, 'cleanup').length, 1);
  const close = a.filter((x) => x.action === 'close');
  assert.deepEqual(close.map((x) => x.issue), [9]);
  assert.match(close[0].comment, /on for everyone/);
});

test('a decision issue whose record was extended out of overdue is closed', () => {
  const r = release('mcm.shelf.new', { removal: '2027-02-20', extension: { from: '2027-01-31', reason: 'mobile' } });
  const a = decide({ records: [r], states: { 'mcm.shelf.new': 'partial' }, openIssues: [issue(9, TITLES.decision(r.name), ['feature-flag', 'flag/needs-decision'])], today: TODAY });
  assert.deepEqual(a.map((x) => [x.action, x.issue]), [['close', 9]]);
  assert.match(a[0].comment, /extended to 2027-02-20/);
});

test('a flag not yet overdue produces nothing, whatever its state', () => {
  const r = release('mcm.shelf.new', { removal: '2027-02-10' }); // due today: not overdue
  assert.deepEqual(decide({ records: [r], states: { 'mcm.shelf.new': 'on-for-everyone' }, openIssues: [], today: TODAY }), []);
});

test('a kill switch produces nothing, in any state (AC5)', () => {
  for (const state of ['on-for-everyone', 'partial', 'off', 'absent', 'unknown']) {
    assert.deepEqual(decide({ records: [killSwitch('mcm.agent.kill-switch')], states: { 'mcm.agent.kill-switch': state }, openIssues: [], today: TODAY }), []);
  }
});

test('an experiment follows the same rules', () => {
  const a = decide({ records: [experiment('mcm.shelf.layout')], states: { 'mcm.shelf.layout': 'partial' }, openIssues: [], today: TODAY });
  assert.equal(opened(a, 'decision').length, 1);
});

test('unknown: no action at all for that flag, and an unknown marker the run exits 1 on', () => {
  const a = decide({ records: [release('mcm.shelf.new')], states: { 'mcm.shelf.new': 'unknown' }, openIssues: [], today: TODAY });
  assert.deepEqual(a, [{ action: 'unknown', flag: 'mcm.shelf.new' }]);
});

test('a removed record with an item still open: a comment linking the removal, then the item closed', () => {
  const a = decide({ records: [], states: {}, openIssues: [issue(7, TITLES.cleanup('mcm.shelf.new'))], today: TODAY, removedIn: { 'mcm.shelf.new': 'abc1234def' } });
  assert.deepEqual(a.map((x) => [x.action, x.issue]), [['close', 7]]);
  assert.match(a[0].comment, /abc1234/);
});

test('the report issue and unrelated issues are never touched', () => {
  const a = decide({ records: [], states: {}, openIssues: [issue(3, 'Feature flag report', ['feature-flag', 'report']), issue(4, 'Something else', [])], today: TODAY });
  assert.deepEqual(a, []);
});

// ── CLI surface ─────────────────────────────────────────────────────────────────────────────────────────────────────
test('parseArgs: --dry-run, --report and --today; an unknown argument is refused', () => {
  assert.deepEqual(parseArgs(['--dry-run', '--report', '--today', '2027-02-10'], {}), { dryRun: true, report: true, today: '2027-02-10' });
  assert.throws(() => parseArgs(['--dryrun'], {}), /unknown argument/);
  assert.throws(() => parseArgs(['--today', '2027-13-40'], {}), /YYYY-MM-DD/);
  assert.throws(() => parseArgs(['--today', '2027-02-10'], { CI: 'true' }), /refused when CI=true/);
});

test('an unknown argument exits 2 before any credential is read', async () => {
  const lines = [];
  const reads = [];
  const env = new Proxy({}, { get: (_t, k) => { reads.push(k); return undefined; } });
  const code = await run({ argv: ['--nope'], env, log: (l) => lines.push(l) });
  assert.equal(code, 2);
  assert.ok(!reads.some((k) => /TOKEN/.test(String(k))), `read ${reads.join(', ')}`);
});

test('a missing Unleash or forge credential exits 2 and names the variable', async () => {
  const lines = [];
  assert.equal(await run({ argv: ['--dry-run'], env: { GITHUB_TOKEN: 't' }, log: (l) => lines.push(l) }), 2);
  assert.match(lines.join('\n'), /UNLEASH_HOUSEKEEPING_URL/);
  lines.length = 0;
  assert.equal(await run({ argv: ['--dry-run'], env: { UNLEASH_HOUSEKEEPING_URL: 'http://u', UNLEASH_HOUSEKEEPING_TOKEN: 'p' }, log: (l) => lines.push(l) }), 2);
  assert.match(lines.join('\n'), /GITHUB_TOKEN/);
});

// ── run(): the whole pass against a fake Unleash and a fake forge ───────────────────────────────────────────────────

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const UNLEASH = 'http://unleash.test:19050';

function tree(records) {
  const root = mkdtempSync(join(tmpdir(), 'ff-hk-'));
  mkdirSync(join(root, 'feature-flags'));
  copyFileSync(join(REPO, 'feature-flags', 'schema.json'), join(root, 'feature-flags', 'schema.json'));
  for (const [name, yaml] of Object.entries(records)) writeFileSync(join(root, 'feature-flags', `${name}.yaml`), yaml);
  return root;
}

const OVERDUE_RELEASE = `name: mcm.shelf.new
kind: release
reason:
  category: new-user-visible-feature
  summary: "The new shelf."
parts: [app]
default: "off"
created: 2027-01-01
removal: 2027-01-31
spec: specs/130-new-shelf
`;

const prodOn = { name: 'mcm.shelf.new', environments: [{ name: 'production', enabled: true, strategies: [{ name: 'default', constraints: [], segments: [], parameters: {}, disabled: false }] }] };

function world({ unleash = 'ok', issues = [], runTokenWrites = 'refused' } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const method = opts.method ?? 'GET';
    const auth = opts.headers?.Authorization;
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ url, method, auth, body });
    const json = (v, status = 200) => new Response(JSON.stringify(v), { status });
    if (url.startsWith(UNLEASH)) {
      if (unleash === 'refused') return json({}, 401);
      const p = new URL(url).pathname;
      if (p === '/api/admin/projects/default/features') return json({ features: [{ name: 'mcm.shelf.new' }] });
      if (p === '/api/admin/projects/default/features/mcm.shelf.new') return json(prodOn);
      if (p === '/api/admin/search/events') return json({ events: [], total: 0 });
      return json({}, 404);
    }
    if (method !== 'GET' && runTokenWrites === 'refused' && auth === 'token run-token') return json({}, 403);
    const p = new URL(url).pathname;
    if (method === 'GET' && p.endsWith('/issues')) return json(issues);
    if (method === 'GET' && p.endsWith('/labels')) return json([{ id: 1, name: 'feature-flag' }, { id: 2, name: 'type/chore' }, { id: 3, name: 'flag/needs-decision' }, { id: 4, name: 'report' }]);
    if (method === 'POST' && p.endsWith('/issues')) return json({ number: 100 + calls.length }, 201);
    return json({}, 201);
  };
  return { fetchImpl, calls };
}

const ENV = { UNLEASH_HOUSEKEEPING_URL: UNLEASH, UNLEASH_HOUSEKEEPING_TOKEN: 'viewer-pat', GITHUB_TOKEN: 'run-token', CI_DIGEST_TOKEN: 'digest-token' };
const writes = (calls) => calls.filter((c) => c.method !== 'GET' && !c.url.startsWith(UNLEASH));

test('run: a Monday pass opens the cleanup item and creates and pins the report, falling back to CI_DIGEST_TOKEN on a 403', async () => {
  const w = world();
  const lines = [];
  const code = await run({ argv: ['--today', '2027-02-15'], env: ENV, root: tree({ 'mcm.shelf.new': OVERDUE_RELEASE }), fetchImpl: w.fetchImpl, git: () => '', log: (l) => lines.push(l) });
  assert.equal(code, 0, lines.join('\n'));
  const ok = writes(w.calls).filter((c) => c.auth === 'token digest-token');
  const opened = ok.find((c) => c.method === 'POST' && c.body?.title === TITLES.cleanup('mcm.shelf.new'));
  assert.ok(opened, 'cleanup item opened');
  assert.deepEqual(opened.body.labels, [1, 2]);
  const report = ok.find((c) => c.method === 'POST' && c.body?.title === 'Feature flag report');
  assert.ok(report, 'report created');
  assert.deepEqual(report.body.labels, [1, 4]);
  assert.ok(ok.some((c) => c.url.endsWith('/pin')), 'report pinned');
  assert.ok(w.calls.filter((c) => c.url.startsWith(UNLEASH)).every((c) => c.method === 'GET' && c.auth === 'viewer-pat'));
  assert.match(lines.join('\n'), /writes used CI_DIGEST_TOKEN/);
  assert.doesNotMatch(lines.join('\n'), /viewer-pat|run-token|digest-token/);
});

test('run: an existing report is rewritten in place, and an open cleanup item is not opened twice', async () => {
  const w = world({ runTokenWrites: 'allowed', issues: [
    { number: 7, title: TITLES.cleanup('mcm.shelf.new'), labels: [{ name: 'feature-flag' }] },
    { number: 3, title: 'Feature flag report', labels: [{ name: 'feature-flag' }, { name: 'report' }] },
  ] });
  const code = await run({ argv: ['--report', '--today', '2027-02-10'], env: ENV, root: tree({ 'mcm.shelf.new': OVERDUE_RELEASE }), fetchImpl: w.fetchImpl, git: () => '', log: () => {} });
  assert.equal(code, 0);
  const wr = writes(w.calls);
  assert.deepEqual(wr.map((c) => [c.method, new URL(c.url).pathname.split('/').slice(-2).join('/')]), [['PATCH', 'issues/3']]);
  assert.match(wr[0].body.body, /cleanup item #7/);
});

test('run --dry-run writes nothing and prints the actions', async () => {
  const w = world();
  const lines = [];
  const code = await run({ argv: ['--dry-run', '--report', '--today', '2027-02-10'], env: ENV, root: tree({ 'mcm.shelf.new': OVERDUE_RELEASE }), fetchImpl: w.fetchImpl, git: () => '', log: (l) => lines.push(l) });
  assert.equal(code, 0);
  assert.deepEqual(writes(w.calls), []);
  assert.match(lines.join('\n'), /open {2}\[flag:mcm\.shelf\.new\] Remove released flag/);
  assert.match(lines.join('\n'), /# Feature flag report/);
});

test('run: Unleash unreadable decides nothing, still writes the report with unknown states, and exits 1', async () => {
  const w = world({ unleash: 'refused', runTokenWrites: 'allowed' });
  const code = await run({ argv: ['--report', '--today', '2027-02-10'], env: ENV, root: tree({ 'mcm.shelf.new': OVERDUE_RELEASE }), fetchImpl: w.fetchImpl, git: () => '', log: () => {} });
  assert.equal(code, 1);
  const wr = writes(w.calls);
  assert.ok(!wr.some((c) => c.body?.title?.startsWith('[flag:')), 'no item opened');
  const report = wr.find((c) => c.body?.title === 'Feature flag report');
  assert.match(report.body.body, /Unleash could not be read/);
  assert.match(report.body.body, /\| unknown \|/);
});
