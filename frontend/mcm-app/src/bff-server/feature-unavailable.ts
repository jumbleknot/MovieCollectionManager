/**
 * The BFF's feature-unavailable response (feature 122, FR-005;
 * contracts/feature-unavailable-problem.md).
 *
 * A flag-guarded BFF route returns this while its flag is off for the caller at request time:
 * an RFC 9457 503 whose `type` ends `/errors/feature-unavailable`, the suffix the app matches
 * (`@/utils/feature-unavailable-message`). The body names no flag, user or internal detail; the
 * flag name and the caller's `sub` go to the structured log at INFO, beside the request id.
 * An mc-service feature-unavailable problem is passed through unchanged by `handleMcApiError`.
 */

import type { FlagContext } from '@/bff-server/feature-flag-provider';
import { logger } from '@/bff-server/logger';
import { securityHeaders } from '@/bff-server/security-headers';
import type { FlagDefinition } from '@/utils/feature-flags.generated';

/** The BFF's problem base mirrors mc-service's reserved `.example` namespace (api-specs). */
export const FEATURE_UNAVAILABLE_TYPE = 'https://mcm-bff.example/errors/feature-unavailable';

export function featureUnavailable(flag: FlagDefinition, context?: FlagContext): Response {
  logger.info('feature unavailable', {
    action: 'feature_unavailable',
    flag: flag.name,
    ...(context?.userId ? { userId: context.userId } : {}),
  });
  return new Response(
    JSON.stringify({
      type: FEATURE_UNAVAILABLE_TYPE,
      title: 'Temporarily unavailable',
      status: 503,
      detail: 'This feature is temporarily unavailable.',
    }),
    { status: 503, headers: securityHeaders({ 'Content-Type': 'application/problem+json' }) },
  );
}
