// T047 — the weekly feature flag report (feature 122, US4; data-model.md §6; FR-031, FR-032). Pure and offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { renderReport, REPORT_TITLE } from '../lib/feature-flags/report.mjs';

const TODAY = '2027-02-15';
const records = [
  { name: 'mcm.agent.kill-switch', kind: 'kill-switch', created: '2026-12-23' },
  { name: 'mcm.shelf.new', kind: 'release', created: '2027-01-01', removal: '2027-02-12' },
  { name: 'mcm.shelf.layout', kind: 'experiment', created: '2027-01-20', removal: '2027-02-19' },
  { name: 'mcm.cart.v2', kind: 'release', created: '2026-12-20', removal: '2027-02-01', extension: { from: '2027-01-19', reason: 'waiting | on mobile' } },
];
const states = new Map([
  ['mcm.agent.kill-switch', 'off'],
  ['mcm.shelf.new', 'on-for-everyone'],
  ['mcm.shelf.layout', 'partial'],
  ['mcm.cart.v2', 'absent'],
]);
const issues = [
  { number: 41, title: '[flag:mcm.shelf.new] Remove released flag', labels: ['feature-flag', 'type/chore'] },
  { number: 42, title: '[flag:mcm.cart.v2] Decide: release, remove or extend', labels: ['feature-flag', 'flag/needs-decision'] },
];
const events = [
  { type: 'feature-environment-enabled', featureName: 'mcm.shelf.new', environment: 'production', createdBy: 'po', createdAt: '2027-02-14T09:30:00.000Z' },
];
const base = { records, states, issues, events, unleashNames: ['mcm.agent.kill-switch', 'mcm.shelf.new', 'mcm.shelf.layout', 'mcm.old.thing'], today: TODAY };
const row = (md, name) => md.split('\n').find((l) => l.startsWith(`| \`${name}\``));

test('the title is fixed', () => assert.equal(REPORT_TITLE, 'Feature flag report'));

test('one row per flag: kind, age, removal and production state (AC1)', () => {
  const md = renderReport(base);
  assert.match(row(md, 'mcm.agent.kill-switch'), /\| kill-switch \| 54 \| — \| — \| off \| no \|/);
  assert.match(row(md, 'mcm.shelf.layout'), /\| experiment \| 26 \| 2027-02-19 \| — \| partial \| no \|/);
});

test('overdue: grace until its last grace day, or BLOCKING, with the item linked (AC2)', () => {
  const md = renderReport(base);
  assert.match(row(md, 'mcm.shelf.new'), /\| 2027-02-12 \| — \| on-for-everyone \| grace until 2027-02-19 \| cleanup item #41 \|/);
  assert.match(row(md, 'mcm.cart.v2'), /\| BLOCKING \| decision issue #42 \|/);
});

test('an extension shows its date and reason, with a pipe in the reason escaped (AC3)', () => {
  assert.match(row(renderReport(base), 'mcm.cart.v2'), /\| 2027-01-19: waiting \\\| on mobile \|/);
});

test('mismatches in both directions', () => {
  const md = renderReport(base);
  const section = md.split('## Mismatches')[1].split('## ')[0];
  assert.match(section, /`mcm\.cart\.v2`.*no flag in Unleash/);
  assert.match(section, /`mcm\.old\.thing`.*no record/);
});

test('the event-log tail: last 7 days with actor and time', () => {
  const md = renderReport(base);
  assert.match(md, /2027-02-14 09:30 UTC · `feature-environment-enabled` · `mcm\.shelf\.new` \(production\) · po/);
  assert.match(renderReport({ ...base, events: [] }), /No changes in the last 7 days\./);
  assert.match(renderReport({ ...base, eventsTruncated: true }), /more changes than shown/);
});

test('the tail shows production and project-level changes, never development ones', () => {
  const md = renderReport({ ...base, events: [
    { type: 'feature-environment-enabled', featureName: 'mcm.shelf.new', environment: 'development', createdBy: 'dev', createdAt: '2027-02-14T08:00:00.000Z' },
    { type: 'feature-created', featureName: 'mcm.shelf.layout', environment: null, createdBy: 'po', createdAt: '2027-02-13T08:00:00.000Z' },
  ] });
  assert.doesNotMatch(md, /· dev$/m);
  assert.match(md, /`feature-created` · `mcm\.shelf\.layout` · po/);
});

test('with no records: "No feature flags exist." (AC4)', () => {
  const md = renderReport({ ...base, records: [], states: new Map(), issues: [], unleashNames: [] });
  assert.match(md, /No feature flags exist\./);
  assert.doesNotMatch(md, /^\| Flag/m);
});

test('Unleash unreadable: every state unknown, and said so', () => {
  const unknown = new Map(records.map((r) => [r.name, 'unknown']));
  const md = renderReport({ ...base, states: unknown, unleashError: 'Unleash answered 401', unleashNames: null, events: null });
  assert.match(md, /Unleash could not be read.*401/);
  assert.match(row(md, 'mcm.shelf.layout'), /\| unknown \|/);
  assert.doesNotMatch(md, /## Mismatches/);
  assert.match(md, /event log could not be read/);
});
