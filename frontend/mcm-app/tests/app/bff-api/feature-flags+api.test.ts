/**
 * T015 — GET /bff-api/feature-flags (feature 122, US1-AC1/AC2, FR-003;
 * contracts/bff-feature-flags-api.md).
 *
 * The route answers for `app` flags only, with the session's Keycloak `sub` as the `userId` and an
 * anonymous context without a session, never a 401, and `Cache-Control: no-store`. Flags are fixed
 * with `withFlag` (one per test, FR-023); the registry is the fixture registry plus one
 * server-only flag the route must never disclose.
 */

import type { FlagDefinition } from '@/utils/feature-flags.generated';

const mockReadLiveSession = jest.fn();
jest.mock('@/bff-server/session-manager', () => ({
  readLiveSession: (...args: unknown[]) => mockReadLiveSession(...args),
}));

jest.mock('@/bff-server/request-context', () => ({
  withRequestContext: (fn: () => Promise<unknown>) => fn(),
}));

jest.mock('@/bff-server/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), audit: jest.fn() },
}));

// Defined inside the factory: a jest.mock factory runs before this module's own declarations.
jest.mock('@/utils/feature-flags.generated', () => {
  const fixtures = jest.requireActual('@/utils/unit-tests/feature-flags.test-support.generated');
  const serverOnly: FlagDefinition = {
    name: 'mcm.test.server-only',
    kind: 'release',
    parts: ['bff', 'mc-service'],
    default: 'on',
    variants: [],
  };
  return { FLAGS: [...fixtures.FLAGS, serverOnly] };
});
const SERVER_ONLY_NAME = 'mcm.test.server-only';

const mockAnswer = jest.fn();
jest.mock('@/bff-server/feature-flags', () => {
  const actual = jest.requireActual('@/bff-server/feature-flags');
  // No Unleash in a unit test: the seam answers from `withFlag` or the recorded provider below.
  return { ...actual, ensureFeatureFlags: () => {} };
});

import { GET } from '@/app/bff-api/feature-flags+api';
import { setFlagProvider, withFlag } from '@/bff-server/feature-flag-provider';
import {
  FLAG_TEST_LAYOUT,
  FLAG_TEST_SAMPLE,
} from '@/utils/unit-tests/feature-flags.test-support.generated';

function req(cookie?: string): Request {
  return new Request('http://localhost/bff-api/feature-flags', {
    headers: cookie ? { cookie } : {},
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAnswer.mockReturnValue(undefined);
  setFlagProvider({ answer: (name, userId) => mockAnswer(name, userId) });
});

afterEach(() => setFlagProvider(null));

describe('GET /bff-api/feature-flags', () => {
  it('returns every app flag, and never a server-only one', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body.flags).sort()).toEqual([FLAG_TEST_LAYOUT.name, FLAG_TEST_SAMPLE.name]);
    expect(body.flags[SERVER_ONLY_NAME]).toBeUndefined();
  });

  it('answers declared defaults when nothing answers, with a variant for experiments only', async () => {
    const body = await (await GET(req())).json();
    expect(body.flags[FLAG_TEST_SAMPLE.name]).toEqual({ on: false });
    expect(body.flags[FLAG_TEST_LAYOUT.name]).toEqual({ on: false, variant: 'control' });
  });

  it('[flag:mcm.test.sample=on] reports a release flag that is on', async () => {
    withFlag(FLAG_TEST_SAMPLE, 'on');
    const body = await (await GET(req())).json();
    expect(body.flags[FLAG_TEST_SAMPLE.name]).toEqual({ on: true });
  });

  it('[flag:mcm.test.sample=off] reports a release flag that is off', async () => {
    withFlag(FLAG_TEST_SAMPLE, 'off');
    const body = await (await GET(req())).json();
    expect(body.flags[FLAG_TEST_SAMPLE.name]).toEqual({ on: false });
  });

  it('[flag:mcm.test.layout=compact] carries the chosen variant', async () => {
    withFlag(FLAG_TEST_LAYOUT, { variant: 'compact' });
    const body = await (await GET(req())).json();
    expect(body.flags[FLAG_TEST_LAYOUT.name]).toEqual({ on: true, variant: 'compact' });
  });

  it("asks with the session's Keycloak sub as the userId", async () => {
    mockReadLiveSession.mockResolvedValue({
      session: {
        sessionId: 's-1',
        userId: 'sub-123',
        createdAt: 0,
        lastActivityAt: 0,
        expiresAt: 0,
      },
    });
    await GET(req('mcm_session_id=s-1'));
    expect(mockReadLiveSession).toHaveBeenCalledWith('s-1');
    expect(mockAnswer).toHaveBeenCalledWith(FLAG_TEST_SAMPLE.name, 'sub-123');
    expect(mockAnswer).not.toHaveBeenCalledWith(expect.anything(), undefined);
  });

  it('asks anonymously with no session cookie, and does not read the session store', async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(mockReadLiveSession).not.toHaveBeenCalled();
    expect(mockAnswer).toHaveBeenCalledWith(FLAG_TEST_SAMPLE.name, undefined);
  });

  it('is never a 401: an expired session is answered anonymously', async () => {
    mockReadLiveSession.mockResolvedValue({ expired: 'idle', userId: 'sub-123' });
    const res = await GET(req('mcm_session_id=s-old'));
    expect(res.status).toBe(200);
    expect(mockAnswer).toHaveBeenCalledWith(FLAG_TEST_SAMPLE.name, undefined);
  });

  it('is never a failure: a session store error is answered anonymously', async () => {
    mockReadLiveSession.mockRejectedValue(new Error('redis down'));
    const res = await GET(req('mcm_session_id=s-1'));
    expect(res.status).toBe(200);
    expect(mockAnswer).toHaveBeenCalledWith(FLAG_TEST_SAMPLE.name, undefined);
  });

  it('is never cached', async () => {
    const res = await GET(req());
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});
