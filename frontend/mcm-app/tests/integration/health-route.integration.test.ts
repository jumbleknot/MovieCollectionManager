/**
 * GET /bff-api/health against the RUNNING BFF (feature 123, contracts/flag-token-check.md,
 * api-specs/bff-health-api.yaml). HTTP-level, no mocking, no auth.
 *
 * Local development and CI declare no expected flag environment (FR-005), so the route answers
 * `not-checked` here, always with 200 and `Cache-Control: no-store` (US2-AC1: nothing changes
 * outside production). The other statuses are unit-tested in tests/app/bff-api/health+api.test.ts.
 */
import { createBffClient } from './helpers/bff-test-server';

const bff = createBffClient();

describe('GET /bff-api/health — integration (real BFF)', () => {
  it('answers 200 with flagToken not-checked and no-store, without a session', async () => {
    const res = await bff.get('/bff-api/health');
    expect(res.status).toBe(200);
    expect(String(res.headers['cache-control'])).toBe('no-store');
    expect(res.data).toEqual({ status: 'ok', flagToken: 'not-checked' });
  });
});
