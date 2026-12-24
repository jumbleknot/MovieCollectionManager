// T041 — housekeeping's Unleash reads against the REAL local Unleash (feature 122, US3; US1-AC6, FR-009).
//
// Creates `mcm.test.hk-*` flags in each production state through the admin API, asserts the classifier's reading of
// them, and toggles one to assert the event-log tail returns that change with its actor and time. Deletes its flags.
//
// Skipped unless MCM_REQUIRE_LIVE_STACK=1; with it set, a missing token or server FAILS (never a silent skip). Needs
// Unleash 8 at http://localhost:4242 (`--profile observability`) and UNLEASH_ADMIN_TOKEN (source
// infrastructure-as-code/docker/stacks/observability.env). CI runs it in app-e2e beside the BFF flag tests.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

import { readProductionStates, readRecentEvents } from '../lib/feature-flags/unleash-state.mjs';

const REQUIRED = process.env.MCM_REQUIRE_LIVE_STACK === '1';
const BASE = (process.env.UNLEASH_TEST_URL ?? 'http://localhost:4242').replace(/\/$/, '');
const TOKEN = process.env.UNLEASH_ADMIN_TOKEN ?? '';
if (REQUIRED && !TOKEN) {
  throw new Error('MCM_REQUIRE_LIVE_STACK=1 but UNLEASH_ADMIN_TOKEN is unset: source infrastructure-as-code/docker/stacks/observability.env');
}
const skip = REQUIRED ? false : 'set MCM_REQUIRE_LIVE_STACK=1 (and UNLEASH_ADMIN_TOKEN) to run against the local Unleash';

const FEATURES = `${BASE}/api/admin/projects/default/features`;
async function admin(method, url, body) {
  const res = await fetch(url, { method, headers: { Authorization: TOKEN, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok && method !== 'DELETE') throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
}
const remove = async (n) => { await admin('DELETE', `${FEATURES}/${n}`); await admin('DELETE', `${BASE}/api/admin/archive/${n}`); };
const strategy = (n, extra = {}) => admin('POST', `${FEATURES}/${n}/environments/production/strategies`, {
  name: 'flexibleRollout', parameters: { rollout: '100', stickiness: 'default', groupId: n }, constraints: [], ...extra,
});
const enable = (n, on = true) => admin('POST', `${FEATURES}/${n}/environments/production/${on ? 'on' : 'off'}`);

const SETUPS = {
  'mcm.test.hk-everyone': async (n) => { await strategy(n); await enable(n); },
  'mcm.test.hk-one-user': async (n) => { await strategy(n, { constraints: [{ contextName: 'userId', operator: 'IN', values: ['po-1'] }] }); await enable(n); },
  'mcm.test.hk-off': async (n) => { await strategy(n); },
};
const EXPECTED = { 'mcm.test.hk-everyone': 'on-for-everyone', 'mcm.test.hk-one-user': 'partial', 'mcm.test.hk-off': 'off', 'mcm.test.hk-absent': 'absent' };

after(async () => { if (!skip) for (const n of Object.keys(SETUPS)) await remove(n); });

test('each production state is read and classified from the live admin API', { skip }, async () => {
  for (const [n, setup] of Object.entries(SETUPS)) {
    await remove(n);
    await admin('POST', FEATURES, { name: n, type: 'release' });
    await setup(n);
  }
  const { states, unleashNames } = await readProductionStates({ base: BASE, token: TOKEN, names: Object.keys(EXPECTED) });
  assert.deepEqual(Object.fromEntries(states), EXPECTED);
  for (const n of Object.keys(SETUPS)) assert.ok(unleashNames.includes(n), `${n} listed`);
});

test('a toggle appears in the event-log tail with its actor and time', { skip }, async () => {
  const n = 'mcm.test.hk-off';
  const before = Date.now() - 1000;
  await enable(n, true);
  await enable(n, false);
  const today = new Date().toISOString().slice(0, 10);
  const { events } = await readRecentEvents({ base: BASE, token: TOKEN, since: today });
  const mine = events.filter((e) => e.featureName === n && e.environment === 'production');
  const disabled = mine.find((e) => e.type === 'feature-environment-disabled');
  assert.ok(disabled, `a feature-environment-disabled event for ${n}: ${JSON.stringify(mine.slice(0, 3))}`);
  assert.equal(typeof disabled.createdBy, 'string');
  assert.ok(disabled.createdBy.length > 0);
  assert.ok(Date.parse(disabled.createdAt) >= before, 'recent');
});
