/**
 * The app's message for the feature-unavailable problem (feature 122, FR-005;
 * contracts/feature-unavailable-problem.md).
 *
 * A BFF route or an mc-service endpoint whose flag is off for the caller answers an RFC 9457
 * problem whose `type` ends `/errors/feature-unavailable` (each with its own base). The app
 * matches that suffix — not the status, since other 503s mean other things — and shows one plain
 * sentence. `getErrorMessage` (`@/utils/errors`) checks it first, so the shared error path never
 * shows a generic error for it.
 */

export const FEATURE_UNAVAILABLE_MESSAGE = 'This feature is temporarily unavailable.';

const SUFFIX = '/errors/feature-unavailable';

export function isFeatureUnavailable(error: unknown): boolean {
  const data = (error as { response?: { data?: unknown } } | null | undefined)?.response?.data;
  if (!data || typeof data !== 'object') return false;
  const type = (data as { type?: unknown }).type;
  return typeof type === 'string' && type.endsWith(SUFFIX);
}

export function featureUnavailableMessage(error: unknown): string | undefined {
  return isFeatureUnavailable(error) ? FEATURE_UNAVAILABLE_MESSAGE : undefined;
}
