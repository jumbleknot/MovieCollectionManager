/**
 * T016 — the BFF's feature-unavailable response (feature 122, US1-AC8, FR-005;
 * contracts/feature-unavailable-problem.md, data-model.md §5).
 *
 * A 503 RFC 9457 problem whose `type` ends `/errors/feature-unavailable`, with no flag name, user
 * id or internal detail in the body. The flag name and user id go to the structured log at INFO.
 */

const mockInfo = jest.fn();
jest.mock('@/bff-server/logger', () => ({
  logger: {
    warn: jest.fn(),
    error: jest.fn(),
    info: (...a: unknown[]) => mockInfo(...a),
    audit: jest.fn(),
  },
}));

import { FEATURE_UNAVAILABLE_TYPE, featureUnavailable } from '@/bff-server/feature-unavailable';
import { FLAG_TEST_SAMPLE } from '@/utils/unit-tests/feature-flags.test-support.generated';

describe('featureUnavailable', () => {
  it('is a 503 problem whose type ends /errors/feature-unavailable', async () => {
    const res = featureUnavailable(FLAG_TEST_SAMPLE, { userId: 'sub-123' });
    expect(res.status).toBe(503);
    expect(res.headers.get('Content-Type')).toBe('application/problem+json');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const body = await res.json();
    expect(body).toEqual({
      type: FEATURE_UNAVAILABLE_TYPE,
      title: 'Temporarily unavailable',
      status: 503,
      detail: 'This feature is temporarily unavailable.',
    });
    expect(body.type.endsWith('/errors/feature-unavailable')).toBe(true);
  });

  it('never puts the flag name or the user id in the body', async () => {
    const text = await featureUnavailable(FLAG_TEST_SAMPLE, { userId: 'sub-123' }).text();
    expect(text).not.toContain(FLAG_TEST_SAMPLE.name);
    expect(text).not.toContain('sub-123');
  });

  it('logs the flag name and user id at INFO instead', () => {
    featureUnavailable(FLAG_TEST_SAMPLE, { userId: 'sub-123' });
    expect(mockInfo).toHaveBeenCalledWith(
      'feature unavailable',
      expect.objectContaining({
        action: 'feature_unavailable',
        flag: FLAG_TEST_SAMPLE.name,
        userId: 'sub-123',
      }),
    );
  });

  it('logs an anonymous caller without a user id', () => {
    featureUnavailable(FLAG_TEST_SAMPLE);
    const fields = mockInfo.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(fields).not.toHaveProperty('userId');
  });
});
