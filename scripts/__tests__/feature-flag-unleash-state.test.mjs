// T040 — the Unleash production-state classifier (feature 122, US3; data-model.md §2).
//
// The fixtures are real `GET /api/admin/projects/default/features/<name>` responses, captured from the local Unleash
// OSS 8.4.0 on 2026-12-24 (scripts/__tests__/fixtures/feature-flags-unleash/; research T003-c). No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { classifyFeature, readProductionStates, readRecentEvents } from '../lib/feature-flags/unleash-state.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'feature-flags-unleash');
const fixture = (name) => JSON.parse(readFileSync(join(DIR, `${name}.json`), 'utf8'));

test('one enabled strategy at 100% with no constraints, environment on: on-for-everyone', () => {
  assert.equal(classifyFeature(fixture('feature-everyone')), 'on-for-everyone');
  assert.equal(classifyFeature(fixture('feature-default')), 'on-for-everyone'); // the "standard" strategy
});

test('Unleash 8 adds a 100% strategy when a flag with none is enabled: on-for-everyone', () => {
  assert.equal(classifyFeature(fixture('feature-no-strategy')), 'on-for-everyone');
});

test('for named users or a percentage: partial', () => {
  assert.equal(classifyFeature(fixture('feature-one-user')), 'partial');
  assert.equal(classifyFeature(fixture('feature-percent')), 'partial');
});

test('the environment switched off: off', () => {
  assert.equal(classifyFeature(fixture('feature-off')), 'off');
});

test('a disabled strategy is ignored, beside an enabled unconditional one', () => {
  assert.equal(classifyFeature(fixture('feature-disabled-strategy')), 'on-for-everyone');
});

test('no enabled strategy, or no production environment: off', () => {
  const f = fixture('feature-everyone');
  const prod = f.environments.find((e) => e.name === 'production');
  assert.equal(classifyFeature({ ...f, environments: [{ ...prod, strategies: prod.strategies.map((s) => ({ ...s, disabled: true })) }] }), 'off');
  assert.equal(classifyFeature({ ...f, environments: f.environments.filter((e) => e.name !== 'production') }), 'off');
});

test('a segment on the strategy makes it partial', () => {
  const f = fixture('feature-everyone');
  const environments = f.environments.map((e) => (e.name === 'production' ? { ...e, strategies: e.strategies.map((s) => ({ ...s, segments: [3] })) } : e));
  assert.equal(classifyFeature({ ...f, environments }), 'partial');
});

test('an experiment split between two variants is partial; one variant served to everyone is on-for-everyone', () => {
  assert.equal(classifyFeature(fixture('feature-split')), 'partial');
  assert.equal(classifyFeature(fixture('feature-one-variant')), 'on-for-everyone');
});

// ── the admin client (read-only; fetch injected) ────────────────────────────────────────────────────────────────────
function fakeFetch(routes) {
  const seen = [];
  const impl = async (url, opts = {}) => {
    seen.push({ url, method: opts.method ?? 'GET', auth: opts.headers?.Authorization });
    const path = new URL(url).pathname + new URL(url).search;
    const hit = Object.entries(routes).find(([p]) => path === p);
    if (!hit) return new Response('{"message":"not found"}', { status: 404 });
    const [, v] = hit;
    if (typeof v === 'number') return new Response('{}', { status: v });
    return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { impl, seen };
}

const BASE = 'http://unleash.test:19050';
const FEATURES = '/api/admin/projects/default/features';

test('readProductionStates: each record name to its state, absent when Unleash has no such flag, and the unrecorded flags', async () => {
  const { impl, seen } = fakeFetch({
    [FEATURES]: { version: 2, features: [{ name: 'mcm.a.on' }, { name: 'mcm.a.part' }, { name: 'mcm.a.extra' }] },
    [`${FEATURES}/mcm.a.on`]: { ...fixture('feature-everyone'), name: 'mcm.a.on' },
    [`${FEATURES}/mcm.a.part`]: { ...fixture('feature-one-user'), name: 'mcm.a.part' },
  });
  const out = await readProductionStates({ base: BASE, token: 'pat', names: ['mcm.a.on', 'mcm.a.part', 'mcm.a.gone'], fetchImpl: impl });
  assert.deepEqual(Object.fromEntries(out.states), { 'mcm.a.on': 'on-for-everyone', 'mcm.a.part': 'partial', 'mcm.a.gone': 'absent' });
  assert.deepEqual(out.unleashNames, ['mcm.a.on', 'mcm.a.part', 'mcm.a.extra']);
  assert.ok(seen.every((s) => s.method === 'GET'), 'read-only');
  assert.ok(seen.every((s) => s.auth === 'pat'));
  assert.ok(!seen.some((s) => s.url.endsWith('/mcm.a.gone')), 'an absent flag is not fetched');
});

test('readProductionStates throws when Unleash refuses or is down, naming the status but never the token', async () => {
  const { impl } = fakeFetch({ [FEATURES]: 401 });
  await assert.rejects(readProductionStates({ base: BASE, token: 'secret-pat', names: ['mcm.a.on'], fetchImpl: impl }), (e) => {
    assert.match(e.message, /401/);
    assert.doesNotMatch(e.message, /secret-pat/);
    return true;
  });
  const down = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(readProductionStates({ base: BASE, token: 'pat', names: ['mcm.a.on'], fetchImpl: down }), /unreachable/);
});

test('readRecentEvents: the last 7 days through search/events with from=IS:<date>, newest first', async () => {
  const since = '2026-12-17';
  const { impl, seen } = fakeFetch({ [`/api/admin/search/events?from=IS%3A${since}&limit=100`]: fixture('search-events') });
  const out = await readRecentEvents({ base: BASE, token: 'pat', since, fetchImpl: impl });
  assert.equal(out.events.length, 3);
  assert.deepEqual(Object.keys(out.events[0]).sort(), ['createdAt', 'createdBy', 'environment', 'featureName', 'type']);
  assert.equal(out.truncated, true); // the fixture's total is larger than what came back
  assert.equal(seen.length, 1);
});
