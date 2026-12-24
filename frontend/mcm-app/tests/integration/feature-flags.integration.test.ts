/**
 * T014 — the BFF's Unleash adapter against the REAL local Unleash (feature 122, US1). No mocking.
 *
 * Setup creates its own `mcm.test.bff-*` flags through the admin API; teardown deletes them
 * (research R13). Covered:
 *   - off for everyone (US1-AC1);
 *   - on for one `userId` only (US1-AC2, FR-006);
 *   - off again within 60 s at the production refresh interval, with no restart (US1-AC3, AC7, FR-004);
 *   - an unreachable Unleash: start does not wait, and the first `isOn` is the declared default
 *     in under 200 ms (US1-AC5, FR-010, FR-011);
 *   - a flag with a record that Unleash does not know: its declared default (spec edge case);
 *   - T049, an experiment: a strategy for one `userId` gives that user the chosen variant (US5-AC1,
 *     FR-008); a 50/50 split over 1,000 ids lands within 45–55% and is sticky (US5-AC2, FR-007,
 *     SC-004); the route payload carries the variant (contracts/bff-feature-flags-api.md).
 *
 * Needs Unleash 8 at http://localhost:4242 (`--profile observability`) and UNLEASH_ADMIN_TOKEN +
 * UNLEASH_CLIENT_TOKEN exported (source infrastructure-as-code/docker/stacks/observability.env).
 * Without the tokens the suite skips locally; with MCM_REQUIRE_UNLEASH=1 (CI) the preflight probes
 * Unleash and a missing token throws, so it can never skip to green there.
 */

import {
  isOn as seamIsOn,
  setFlagProvider,
  variant as seamVariant,
} from '@/bff-server/feature-flag-provider';
import {
  appFlags,
  REFRESH_INTERVAL_MS,
  startUnleash,
  type UnleashAnswers,
} from '@/bff-server/feature-flags';
import type { FlagDefinition } from '@/utils/feature-flags.generated';
import {
  FLAG_TEST_LAYOUT,
  FLAG_TEST_SAMPLE,
} from '@/utils/unit-tests/feature-flags.test-support.generated';

const UNLEASH = (process.env['UNLEASH_TEST_URL'] ?? 'http://localhost:4242').replace(/\/$/, '');
const ADMIN_TOKEN = process.env['UNLEASH_ADMIN_TOKEN'] ?? '';
const CLIENT_TOKEN = process.env['UNLEASH_CLIENT_TOKEN'] ?? '';
const REQUIRED = process.env['MCM_REQUIRE_UNLEASH'] === '1';

if (REQUIRED && !(ADMIN_TOKEN && CLIENT_TOKEN)) {
  throw new Error(
    'MCM_REQUIRE_UNLEASH=1 but UNLEASH_ADMIN_TOKEN / UNLEASH_CLIENT_TOKEN are unset: source ' +
      'infrastructure-as-code/docker/stacks/observability.env',
  );
}
const live = ADMIN_TOKEN && CLIENT_TOKEN ? describe : describe.skip;

const FEATURES = `${UNLEASH}/api/admin/projects/default/features`;
const ENVIRONMENT = 'development';

/** A record-only flag whose declared default is ON, so "the default" cannot be mistaken for off. */
const DEFAULT_ON: FlagDefinition = {
  name: 'mcm.test.bff-default-on',
  kind: 'kill-switch',
  parts: ['bff'],
  default: 'on',
  variants: [],
};

const release = (name: string): FlagDefinition => ({
  name,
  kind: 'release',
  parts: ['bff'],
  default: 'off',
  variants: [],
});

async function admin(method: string, url: string, body?: unknown): Promise<Response> {
  return fetch(url, {
    method,
    headers: { Authorization: ADMIN_TOKEN, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function adminOk(method: string, url: string, body?: unknown): Promise<void> {
  const res = await admin(method, url, body);
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
}

async function removeFlag(name: string): Promise<void> {
  await admin('DELETE', `${FEATURES}/${name}`); // archive
  await admin('DELETE', `${UNLEASH}/api/admin/archive/${name}`);
}

async function createFlag(name: string): Promise<void> {
  await removeFlag(name); // a crashed earlier run may have left it behind
  await adminOk('POST', FEATURES, { name, type: 'release' });
}

async function setFlag(name: string, on: boolean): Promise<void> {
  await adminOk('POST', `${FEATURES}/${name}/environments/${ENVIRONMENT}/${on ? 'on' : 'off'}`);
}

async function onForUserOnly(name: string, userId: string): Promise<void> {
  await adminOk('POST', `${FEATURES}/${name}/environments/${ENVIRONMENT}/strategies`, {
    name: 'flexibleRollout',
    parameters: { rollout: '100', stickiness: 'default', groupId: name },
    constraints: [{ contextName: 'userId', operator: 'IN', values: [userId] }],
  });
  await setFlag(name, true);
}

/** A fixture experiment whose two variants follow data-model.md `FlagRecord.variants`. */
const experiment = (name: string): FlagDefinition => ({
  name,
  kind: 'experiment',
  parts: ['app', 'bff'],
  default: 'control',
  variants: ['control', 'compact'],
});

async function createExperiment(name: string): Promise<void> {
  await removeFlag(name);
  await adminOk('POST', FEATURES, { name, type: 'experiment' });
}

/** One strategy serving `variants` (weights out of 1000), optionally for one `userId` only. */
async function variantStrategy(
  name: string,
  variants: readonly { name: string; weight: number }[],
  userId?: string,
): Promise<void> {
  await adminOk('POST', `${FEATURES}/${name}/environments/${ENVIRONMENT}/strategies`, {
    name: 'flexibleRollout',
    parameters: { rollout: '100', stickiness: 'default', groupId: name },
    constraints: userId ? [{ contextName: 'userId', operator: 'IN', values: [userId] }] : [],
    variants: variants.map((v) => ({
      name: v.name,
      weight: v.weight,
      weightType: 'variable',
      stickiness: 'default',
    })),
  });
  await setFlag(name, true);
}

async function eventually(limitMs: number, what: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what}: not within ${limitMs} ms`);
}

const started: UnleashAnswers[] = [];
function adapter(refreshIntervalMs: number, url = `${UNLEASH}/api`): UnleashAnswers {
  const a = startUnleash({ url, apiToken: CLIENT_TOKEN, appName: 'mcm-bff-it', refreshIntervalMs });
  started.push(a);
  return a;
}

afterEach(() => {
  setFlagProvider(null);
  while (started.length) started.pop()?.destroy();
});

live('BFF feature flags against the real Unleash', () => {
  jest.setTimeout(120_000);

  const created: string[] = [];
  async function flag(name: string): Promise<FlagDefinition> {
    await createFlag(name);
    created.push(name);
    return release(name);
  }
  afterAll(async () => {
    for (const name of created) await removeFlag(name);
  });

  it('a flag that is off is off for everyone', async () => {
    const def = await flag('mcm.test.bff-off');
    const a = adapter(1000);
    setFlagProvider(a);
    await eventually(30_000, 'the flag is known', () => a.answer(def.name) !== undefined);
    expect(seamIsOn(def, { userId: 'u-1' })).toBe(false);
    expect(seamIsOn(def)).toBe(false);
  });

  it('a flag on for one user is off for everyone else', async () => {
    const def = await flag('mcm.test.bff-one-user');
    await onForUserOnly(def.name, 'u-1');
    const a = adapter(1000);
    setFlagProvider(a);
    await eventually(30_000, 'on for u-1', () => seamIsOn(def, { userId: 'u-1' }));
    expect(seamIsOn(def, { userId: 'u-2' })).toBe(false);
    expect(seamIsOn(def)).toBe(false);
  });

  it('a change is seen within 60 s at the production interval, with no restart', async () => {
    const def = await flag('mcm.test.bff-release');
    const a = adapter(REFRESH_INTERVAL_MS);
    setFlagProvider(a);
    await eventually(60_000, 'known and off', () => a.answer(def.name) === false);
    await setFlag(def.name, true);
    await eventually(60_000, 'switched on', () => seamIsOn(def, { userId: 'u-1' }));
    await setFlag(def.name, false);
    await eventually(60_000, 'switched off again', () => !seamIsOn(def, { userId: 'u-1' }));
  });

  it('a flag Unleash does not know gives its declared default', async () => {
    const known = await flag('mcm.test.bff-known');
    const a = adapter(1000);
    setFlagProvider(a);
    await eventually(30_000, 'state fetched', () => a.answer(known.name) !== undefined);
    expect(a.answer(DEFAULT_ON.name, 'u-1')).toBeUndefined();
    expect(seamIsOn(DEFAULT_ON, { userId: 'u-1' })).toBe(true);
    expect(seamIsOn(FLAG_TEST_SAMPLE, { userId: 'u-1' })).toBe(false);
    expect(seamVariant(FLAG_TEST_LAYOUT, { userId: 'u-1' })).toBe('control');
  });

  describe('an experiment (T049, US5)', () => {
    async function exp(name: string): Promise<FlagDefinition> {
      await createExperiment(name);
      created.push(name);
      return experiment(name);
    }

    it('a variant strategy for one userId gives that user the chosen variant, in the route payload too', async () => {
      const def = await exp('mcm.test.bff-experiment-po');
      await variantStrategy(def.name, [{ name: 'compact', weight: 1000 }], 'po-1');
      const a = adapter(1000);
      setFlagProvider(a);
      await eventually(
        30_000,
        'compact for po-1',
        () => seamVariant(def, { userId: 'po-1' }) === 'compact',
      );
      expect(seamVariant(def, { userId: 'someone-else' })).toBe('control');
      expect(appFlags([def], { userId: 'po-1' })).toEqual({
        [def.name]: { on: true, variant: 'compact' },
      });
      expect(appFlags([def], { userId: 'someone-else' })).toEqual({
        [def.name]: { on: false, variant: 'control' },
      });
    });

    it('a 50/50 split over 1,000 ids lands within 45–55%, the same variant per id on repeat', async () => {
      const def = await exp('mcm.test.bff-experiment-split');
      await variantStrategy(def.name, [
        { name: 'control', weight: 500 },
        { name: 'compact', weight: 500 },
      ]);
      const a = adapter(1000);
      setFlagProvider(a);
      // "Known" is not enough: the client can see the flag before its strategy's variants.
      await eventually(
        30_000,
        'a variant is served',
        () => typeof a.answer(def.name, 'id-0') === 'string',
      );
      const ids = Array.from({ length: 1000 }, (_, i) => `synthetic-${i}`);
      const first = ids.map((id) => seamVariant(def, { userId: id }));
      const compact = first.filter((v) => v === 'compact').length;
      expect(compact).toBeGreaterThanOrEqual(450);
      expect(compact).toBeLessThanOrEqual(550);
      expect(ids.map((id) => seamVariant(def, { userId: id }))).toEqual(first);
    });
  });
});

describe('BFF feature flags with Unleash unreachable', () => {
  it('start does not wait, and the first isOn is the declared default in under 200 ms', () => {
    const t0 = performance.now();
    // A black-holed address: a connect there hangs for seconds, so any wait on it shows.
    const a = adapter(REFRESH_INTERVAL_MS, 'http://10.255.255.1:4242/api');
    const startMs = performance.now() - t0;
    setFlagProvider(a);
    const t1 = performance.now();
    const on = seamIsOn(DEFAULT_ON, { userId: 'u-1' });
    const layout = seamVariant(FLAG_TEST_LAYOUT, { userId: 'u-1' });
    const firstCheckMs = performance.now() - t1;
    expect(on).toBe(true);
    expect(layout).toBe('control');
    expect(firstCheckMs).toBeLessThan(200);
    expect(startMs).toBeLessThan(1000);
  });
});
