// Guards scripts/lib/feature-flags/records.mjs — loading and validating feature-flags/*.yaml, and the
// date maths every later rule stands on (feature 122: FR-016 record shape, FR-028 a kill switch is
// never overdue, FR-034 the 7-day grace period).
//
// Every case writes its records into a throwaway directory; nothing here reads the real feature-flags/.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  loadRecords,
  validateRecord,
  addDays,
  daysBetween,
  overdueStatus,
  GRACE_DAYS,
} from '../lib/feature-flags/records.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');

const RELEASE = {
  name: 'mcm.app.new-shelf',
  kind: 'release',
  reason: { category: 'new-user-visible-feature', summary: 'A new shelf view.' },
  parts: ['app', 'bff'],
  default: 'off',
  created: '2027-01-01',
  removal: '2027-01-31',
  spec: 'specs/130-new-shelf',
};
const KILL = {
  name: 'mcm.agent.kill-switch',
  kind: 'kill-switch',
  reason: { category: 'operational-kill-switch', summary: 'Disable the assistant.' },
  parts: ['assistant'],
  default: 'off',
  created: '2026-12-23',
  spec: 'specs/012-multi-agent-mvp',
};

function toYaml(o) {
  return JSON.stringify(o, null, 2); // JSON is valid YAML
}

function repoWith(files) {
  const root = mkdtempSync(join(tmpdir(), 'ff-records-'));
  mkdirSync(join(root, 'feature-flags'));
  copyFileSync(join(REPO, 'feature-flags', 'schema.json'), join(root, 'feature-flags', 'schema.json'));
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(root, 'feature-flags', name), typeof body === 'string' ? body : toYaml(body));
  }
  return root;
}

test('loads every record and ignores schema.json and README.md', () => {
  const root = repoWith({ 'mcm.app.new-shelf.yaml': RELEASE, 'mcm.agent.kill-switch.yaml': KILL, 'README.md': '# x' });
  const { records, errors } = loadRecords(root);
  assert.deepEqual(errors, []);
  assert.deepEqual(records.map((r) => r.record.name).sort(), ['mcm.agent.kill-switch', 'mcm.app.new-shelf']);
  assert.equal(records[0].file.startsWith('feature-flags/'), true);
});

test('an empty registry loads with no records and no errors', () => {
  const { records, errors } = loadRecords(repoWith({}));
  assert.deepEqual(records, []);
  assert.deepEqual(errors, []);
});

test('unparseable YAML is an error naming the file, not a crash', () => {
  const { errors } = loadRecords(repoWith({ 'mcm.app.bad.yaml': 'name: [unclosed' }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].file, 'feature-flags/mcm.app.bad.yaml');
  assert.match(errors[0].message, /YAML/i);
});

test('a complete release record validates', () => {
  assert.deepEqual(validateRecord(RELEASE), []);
});

for (const field of ['kind', 'reason', 'default', 'removal']) {
  test(`a release record missing ${field} fails and names it (FR-016, FR-020)`, () => {
    const r = structuredClone(RELEASE);
    delete r[field];
    const errs = validateRecord(r);
    assert.ok(errs.length > 0, 'expected a validation error');
    assert.ok(errs.some((e) => e.includes(field)), `no error names "${field}": ${errs.join(' | ')}`);
  });
}

test('a kill switch with a removal date fails (kill switches are permanent)', () => {
  const errs = validateRecord({ ...KILL, removal: '2027-01-01' });
  assert.ok(errs.length > 0);
});

test('a risky-change reason without guards-against fails (FR-019)', () => {
  const r = structuredClone(RELEASE);
  r.reason = { category: 'risky-change', summary: 'New ranking.' };
  assert.ok(validateRecord(r).some((e) => e.includes('guards-against')));
});

test('a mcm.test.* name is refused in the registry (reserved for fixtures)', () => {
  assert.ok(validateRecord({ ...RELEASE, name: 'mcm.test.thing' }).length > 0);
});

test('an impossible calendar date fails', () => {
  assert.ok(validateRecord({ ...RELEASE, removal: '2027-02-30' }).some((e) => e.includes('removal')));
});

test('date maths is UTC calendar days', () => {
  assert.equal(addDays('2027-01-31', 1), '2027-02-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(daysBetween('2027-01-01', '2027-01-31'), 30);
  assert.equal(daysBetween('2027-01-31', '2027-01-01'), -30);
});

test('the grace period is 7 days (FR-034)', () => {
  assert.equal(GRACE_DAYS, 7);
});

test('overdueStatus: on or before the removal date is not overdue', () => {
  assert.equal(overdueStatus(RELEASE, '2027-01-31').state, 'none');
});

test('overdueStatus: 1 to 7 days past removal is grace, with the blocking date', () => {
  const s1 = overdueStatus(RELEASE, '2027-02-01');
  assert.equal(s1.state, 'grace');
  assert.equal(s1.daysOverdue, 1);
  assert.equal(s1.blockingFrom, '2027-02-08');
  assert.equal(overdueStatus(RELEASE, '2027-02-07').state, 'grace');
});

test('overdueStatus: more than 7 days past removal is blocking', () => {
  const s = overdueStatus(RELEASE, '2027-02-08');
  assert.equal(s.state, 'blocking');
  assert.equal(s.daysOverdue, 8);
});

test('overdueStatus: a kill switch is never overdue, however old (FR-028)', () => {
  assert.equal(overdueStatus(KILL, '2030-01-01').state, 'none');
});
