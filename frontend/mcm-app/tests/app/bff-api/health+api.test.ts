/**
 * Feature 123 (T007) — GET /bff-api/health (contracts/flag-token-check.md, api-specs/bff-health-api.yaml).
 *
 * Always 200 with `status: ok`: a flag misconfiguration never fails health (FR-003). The flag-token
 * status is coarse on this public route — the token's environment never reaches the internet.
 */

jest.mock('@/bff-server/request-context', () => ({
  withRequestContext: (fn: () => Promise<unknown>) => fn(),
}));

jest.mock('@/bff-server/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), audit: jest.fn() },
}));

import { GET } from '@/app/bff-api/health+api';
import { resetFlagTokenCheckForTests } from '@/bff-server/flag-token-check';

const ORIGINAL = { ...process.env };

function setEnv(env: Record<string, string | undefined>): void {
  for (const key of ['UNLEASH_API_TOKEN', 'UNLEASH_EXPECTED_ENVIRONMENT']) delete process.env[key];
  Object.assign(process.env, env);
}

beforeEach(() => resetFlagTokenCheckForTests());
afterAll(() => {
  process.env = ORIGINAL;
});

async function get(): Promise<{ res: Response; body: string }> {
  const res = await GET(new Request('http://localhost/bff-api/health'));
  return { res, body: await res.text() };
}

describe('GET /bff-api/health', () => {
  it('answers not-checked with no expected environment, no-store and the security headers', async () => {
    setEnv({ UNLEASH_API_TOKEN: 'default:development.s3cr3t' });
    const { res, body } = await get();
    expect(res.status).toBe(200);
    expect(JSON.parse(body)).toEqual({ status: 'ok', flagToken: 'not-checked' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('answers ok for a production token where production is expected', async () => {
    setEnv({
      UNLEASH_API_TOKEN: 'default:production.s3cr3t',
      UNLEASH_EXPECTED_ENVIRONMENT: 'production',
    });
    expect(JSON.parse((await get()).body)).toEqual({ status: 'ok', flagToken: 'ok' });
  });

  it('stays 200 and says only "misconfigured" for a development token', async () => {
    setEnv({
      UNLEASH_API_TOKEN: 'default:development.s3cr3t',
      UNLEASH_EXPECTED_ENVIRONMENT: 'production',
    });
    const { res, body } = await get();
    expect(res.status).toBe(200);
    expect(JSON.parse(body)).toEqual({ status: 'ok', flagToken: 'misconfigured' });
    expect(body).not.toContain('development');
    expect(body).not.toContain('s3cr3t');
  });
});
