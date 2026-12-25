// scripts/renovate-catch-up.mjs — the decision whether a Renovate run is owed a catch-up, offline.
//
// The window run of 2026-12-25 (run 11829) aborted after 26 s with `external-host-error`: Adoptium's
// API answered 403 to the `java-version` lookup, and Renovate's Adoptium client turns any non-404 into
// an ExternalHostError, which stops the whole repository before any branch work. With one window an
// hour wide (item #1338), nothing else ran routine work that week. These tests hold the rules that let
// a catch-up run replace the window run without ever spending a second weekly budget.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  decideCatchUp,
  windowBounds,
  isCatchUpSlot,
  routinePrsSince,
  resolveCommand,
  CATCH_UP_CRON,
  CATCH_UP_SLOT_END_HOUR_UTC,
} from '../renovate-catch-up.mjs';
import { parseWindow } from '../lib/renovate-window.mjs';
import { ArgvError } from '../lib/argv-contract.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CONFIG = JSON.parse(readFileSync(resolve(ROOT, 'renovate.json'), 'utf8'));
const WINDOW = parseWindow(CONFIG);
const WORKFLOW = parseYaml(readFileSync(resolve(ROOT, '.forgejo/workflows/renovate.yml'), 'utf8'));
const BOT = 'mcm-renovate';

// Friday 2026-12-25: the window is 07:00-07:59 UTC.
const WINDOW_RUN = { id: 11829, created: '2026-12-25T07:00:55Z', status: 'failure' };
const CATCH_UP_AT = '2026-12-25T08:00:55Z';
const pr = (n, created, { login = BOT, labels = [] } = {}) => ({
  number: n, created_at: created, updated_at: created, user: { login }, labels: labels.map((name) => ({ name })),
});
const base = (over = {}) => ({
  event: 'schedule', now: CATCH_UP_AT, catchUpInput: false, window: WINDOW, hourlyLimit: CONFIG.prHourlyLimit,
  runs: [WINDOW_RUN], prs: [], bot: BOT, selfRunId: 11901, ...over,
});

test('windowBounds finds this week\'s window, the hour renovate.json permits', () => {
  assert.deepEqual(windowBounds(CATCH_UP_AT, WINDOW), { start: '2026-12-25T07:00:00.000Z', end: '2026-12-25T08:00:00.000Z' });
  assert.deepEqual(windowBounds('2026-12-28T10:00:00Z', WINDOW), { start: '2026-12-25T07:00:00.000Z', end: '2026-12-25T08:00:00.000Z' });
  assert.equal(windowBounds('2026-12-25T07:30:00Z', WINDOW).inside, true, 'a moment inside the window reports itself inside');
});

test('the catch-up slot is Friday from the catch-up cron to the 15:00 security run, never inside the window', () => {
  assert.equal(isCatchUpSlot('2026-12-25T08:00:55Z'), true);
  assert.equal(isCatchUpSlot('2026-12-25T14:59:00Z'), true);
  assert.equal(isCatchUpSlot('2026-12-25T15:00:55Z'), false, 'the 15:00 run is the security run');
  assert.equal(isCatchUpSlot('2026-12-25T07:00:55Z'), false, 'the window run itself');
  assert.equal(isCatchUpSlot('2026-12-25T03:00:55Z'), false, 'the 03:00 security run');
  assert.equal(isCatchUpSlot('2026-12-24T08:00:55Z'), false, 'Thursday');
});

test('the catch-up cron is in renovate.yml, starts the slot, and is outside the window', () => {
  const crons = (WORKFLOW?.on?.schedule ?? []).map((e) => e.cron);
  assert.ok(crons.includes(CATCH_UP_CRON), `renovate.yml has no '${CATCH_UP_CRON}' trigger: ${JSON.stringify(crons)}`);
  const [, hour] = CATCH_UP_CRON.split(/\s+/).map(Number);
  assert.equal(isCatchUpSlot(`2026-12-25T${String(hour).padStart(2, '0')}:00:55Z`), true);
  // The slot must end before the next renovate.yml cron of the day, which is a security run.
  const securityHours = crons.filter((c) => c.split(/\s+/)[4] === '*').flatMap((c) => c.split(/\s+/)[1].split(',').map(Number));
  const next = securityHours.filter((h) => h > hour).sort((a, b) => a - b)[0];
  assert.equal(CATCH_UP_SLOT_END_HOUR_UTC, next, `the catch-up slot must end at the next security cron (${next}:00 UTC)`);
});

test('every run that is not a catch-up runs normally, without reading anything', () => {
  for (const over of [
    { event: 'schedule', now: '2026-12-25T03:00:55Z' },
    { event: 'schedule', now: '2026-12-25T07:00:55Z' },
    { event: 'schedule', now: '2026-12-25T15:00:55Z' },
    { event: 'workflow_dispatch', catchUpInput: false },
  ]) {
    const d = decideCatchUp(base({ ...over, runs: null, prs: null }));
    assert.deepEqual([d.run, d.catchUp, d.force], [true, false, ''], JSON.stringify(over));
  }
});

test('a failed window run with no routine PRs gets a catch-up with the WHOLE weekly budget and the schedule forced', () => {
  const d = decideCatchUp(base());
  assert.equal(d.run, true);
  assert.equal(d.catchUp, true);
  assert.deepEqual(JSON.parse(d.force), { schedule: ['at any time'], prHourlyLimit: CONFIG.prHourlyLimit });
  assert.match(d.reason, /11829/);
});

test('a successful window run needs no catch-up', () => {
  const d = decideCatchUp(base({ runs: [{ ...WINDOW_RUN, status: 'success' }] }));
  assert.deepEqual([d.run, d.catchUp], [false, false]);
  assert.match(d.reason, /succeeded/);
});

test('a window run still in progress is not raced', () => {
  for (const status of ['running', 'waiting', 'blocked']) {
    const d = decideCatchUp(base({ runs: [{ ...WINDOW_RUN, status }] }));
    assert.equal(d.run, false, status);
  }
});

test('the run itself is never mistaken for the window run', () => {
  const d = decideCatchUp(base({ runs: [{ id: 11901, created: '2026-12-25T07:59:59Z', status: 'running' }, WINDOW_RUN] }));
  assert.equal(d.run, true);
});

test('no window run at all (the cron never fired) is owed a catch-up too', () => {
  const d = decideCatchUp(base({ runs: [] }));
  assert.equal(d.run, true);
  assert.match(d.reason, /no renovate\.yml run started inside/);
});

test('the budget is the window\'s: routine PRs created since it opened are subtracted, security PRs are not', () => {
  const prs = [
    pr(1, '2026-12-25T07:02:00Z'),
    pr(2, '2026-12-25T07:03:00Z'),
    pr(3, '2026-12-25T07:04:00Z', { labels: ['security'] }),
    pr(4, '2026-12-25T07:05:00Z', { login: 'jumbleknot' }),
    pr(5, '2026-12-24T07:05:00Z'),
  ];
  assert.equal(routinePrsSince(prs, BOT, '2026-12-25T07:00:00.000Z').length, 2);
  const d = decideCatchUp(base({ prs }));
  assert.equal(JSON.parse(d.force).prHourlyLimit, CONFIG.prHourlyLimit - 2);
});

test('a spent budget skips the catch-up — and NEVER passes prHourlyLimit 0, which Renovate reads as unlimited', () => {
  const prs = Array.from({ length: CONFIG.prHourlyLimit }, (_, i) => pr(i + 1, '2026-12-25T07:0' + (i % 10) + ':00Z'));
  const d = decideCatchUp(base({ prs }));
  assert.equal(d.run, false);
  assert.equal(d.force, '');
  assert.match(d.reason, /budget/);
  const over = decideCatchUp(base({ prs: [...prs, pr(99, '2026-12-25T08:30:00Z')] }));
  assert.equal(over.run, false);
});

test('a dispatched catch-up gets the same gate and the same budget', () => {
  const d = decideCatchUp(base({ event: 'workflow_dispatch', catchUpInput: true, now: '2026-12-25T18:00:00Z' }));
  assert.deepEqual([d.run, d.catchUp], [true, true]);
  const ok = decideCatchUp(base({ event: 'workflow_dispatch', catchUpInput: true, runs: [{ ...WINDOW_RUN, status: 'success' }] }));
  assert.equal(ok.run, false);
});

test('a dispatched catch-up INSIDE the window is just a window run', () => {
  const d = decideCatchUp(base({ event: 'workflow_dispatch', catchUpInput: true, now: '2026-12-25T07:30:00Z' }));
  assert.deepEqual([d.run, d.catchUp, d.force], [true, false, '']);
});

test('a catch-up that cannot read the runs or the PRs does not guess', () => {
  assert.throws(() => decideCatchUp(base({ runs: null })), /runs/);
  assert.throws(() => decideCatchUp(base({ prs: null })), /pull requests/);
});

test('the argument contract', () => {
  assert.deepEqual(resolveCommand(['decide']), { command: 'decide' });
  assert.deepEqual(resolveCommand(['--help']), { command: 'help' });
  assert.throws(() => resolveCommand([]), ArgvError);
  assert.throws(() => resolveCommand(['decide', '--dry-run']), ArgvError);
});
