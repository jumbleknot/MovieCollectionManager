/**
 * T016 — the app's mapping of the feature-unavailable problem (feature 122, US1-AC8, FR-005;
 * contracts/feature-unavailable-problem.md).
 *
 * The app matches the problem TYPE's suffix, not the status, and shows the plain sentence for a
 * BFF problem and for an mc-service problem the BFF passed through, in the shared error path.
 */

import { getErrorMessage } from '@/utils/errors';
import {
  FEATURE_UNAVAILABLE_MESSAGE,
  featureUnavailableMessage,
  isFeatureUnavailable,
} from '@/utils/feature-unavailable-message';

const axiosError = (status: number, data: unknown) => ({ response: { status, data } });

const BFF = { type: 'https://mcm-bff.example/errors/feature-unavailable', status: 503 };
const MC = {
  type: 'https://mc-service.example/errors/feature-unavailable',
  title: 'Temporarily unavailable',
  status: 503,
  detail: 'Some other wording from upstream.',
};

describe('feature-unavailable message', () => {
  it('maps the BFF problem to the plain sentence', () => {
    expect(FEATURE_UNAVAILABLE_MESSAGE).toBe('This feature is temporarily unavailable.');
    expect(featureUnavailableMessage(axiosError(503, BFF))).toBe(FEATURE_UNAVAILABLE_MESSAGE);
  });

  it('maps an mc-service problem passed through the same way', () => {
    expect(isFeatureUnavailable(axiosError(503, MC))).toBe(true);
    expect(featureUnavailableMessage(axiosError(503, MC))).toBe(FEATURE_UNAVAILABLE_MESSAGE);
  });

  it('goes by the type, not the status', () => {
    // Another 503 is not this problem…
    expect(
      isFeatureUnavailable(axiosError(503, { type: 'https://mc-service.example/errors/internal' })),
    ).toBe(false);
    // …and the type is matched whatever the status.
    expect(isFeatureUnavailable(axiosError(500, BFF))).toBe(true);
  });

  it('is nothing for a non-problem or a missing response', () => {
    expect(featureUnavailableMessage(new Error('network'))).toBeUndefined();
    expect(featureUnavailableMessage(axiosError(503, 'Service Unavailable'))).toBeUndefined();
    expect(featureUnavailableMessage(null)).toBeUndefined();
  });

  it('is what the shared error path shows, never a generic error', () => {
    expect(getErrorMessage(axiosError(503, MC))).toBe(FEATURE_UNAVAILABLE_MESSAGE);
    expect(getErrorMessage(axiosError(503, BFF))).toBe(FEATURE_UNAVAILABLE_MESSAGE);
  });
});
