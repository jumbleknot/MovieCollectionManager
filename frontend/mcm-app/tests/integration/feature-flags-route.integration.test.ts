/**
 * GET /bff-api/feature-flags against the RUNNING BFF + real Keycloak (feature 122, US1, FR-003;
 * contracts/bff-feature-flags-api.md). HTTP-level, no mocking.
 *
 * The route is auth-optional and never a 401: anonymous, signed in, and with a session cookie the
 * store does not know, it answers 200 with `Cache-Control: no-store` and one entry for every flag
 * whose record lists `app` (none until the first real app flag, so `{ flags: {} }` today). Its
 * per-flag logic, against the real Unleash, is in feature-flags.integration.test.ts.
 */
import { FLAGS } from '@/utils/feature-flags.generated';

import { loginSession } from './helpers/bff-session';
import { createBffClient } from './helpers/bff-test-server';
import {
  assignRole,
  createTestUser,
  deleteTestUser,
  ensureRopcAudienceMapper,
  type TestUser,
} from './helpers/keycloak-test-client';

const bff = createBffClient();
const APP_FLAGS = FLAGS.filter((f) => f.parts.includes('app'))
  .map((f) => f.name)
  .sort();

function expectFlagsPayload(res: {
  status: number;
  headers: Record<string, unknown>;
  data: unknown;
}) {
  expect(res.status).toBe(200);
  expect(String(res.headers['cache-control'])).toBe('no-store');
  const body = res.data as { flags: Record<string, { on: unknown; variant?: unknown }> };
  expect(Object.keys(body.flags).sort()).toEqual(APP_FLAGS);
  for (const v of Object.values(body.flags)) expect(typeof v.on).toBe('boolean');
}

describe('GET /bff-api/feature-flags — integration (real BFF + Keycloak)', () => {
  let user: TestUser;
  let cookie: string;

  beforeAll(async () => {
    await ensureRopcAudienceMapper();
    user = await createTestUser('int-flags');
    await assignRole(user.userId, 'mc-user');
    cookie = (await loginSession(user.username, user.password)).cookie;
  });

  afterAll(async () => {
    await deleteTestUser(user?.userId);
  });

  it('answers an anonymous caller with every app flag, never a 401', async () => {
    expectFlagsPayload(await bff.get('/bff-api/feature-flags'));
  });

  it('answers a signed-in member the same way', async () => {
    expectFlagsPayload(await bff.get('/bff-api/feature-flags', { headers: { Cookie: cookie } }));
  });

  it('answers a session cookie the store does not know anonymously, never a 401', async () => {
    const res = await bff.get('/bff-api/feature-flags', {
      headers: { Cookie: 'mcm_session_id=00000000-0000-4000-8000-000000000000' },
    });
    expectFlagsPayload(res);
  });
});
