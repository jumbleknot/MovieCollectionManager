/**
 * BFF /feature-flags endpoint (feature 122, US1, FR-003; contracts/bff-feature-flags-api.md).
 * GET /bff-api/feature-flags — auth OPTIONAL, never a 401.
 *
 * The app never talks to Unleash: it reads its flags here on app load and after sign-in, and
 * never polls. Only flags whose record lists `app` are returned. With a live session the caller's
 * Keycloak `sub` (the session's owner) is the Unleash `userId`; with none — no cookie, an expired
 * session, or a session store that cannot answer — the context is anonymous. Nothing here waits
 * on Unleash: each flag is the adapter's last answer or its declared default (FR-011).
 *
 * The session is READ, not touched: fetching flags must not slide a member's idle window, and the
 * answer depends only on who owns the session, so no token is opened or renewed for it.
 */

import { extractSessionId } from '@/bff-server/auth';
import type { FlagContext } from '@/bff-server/feature-flag-provider';
import { appFlags } from '@/bff-server/feature-flags';
import { logger } from '@/bff-server/logger';
import { withRequestContext } from '@/bff-server/request-context';
import { securityHeaders } from '@/bff-server/security-headers';
import { readLiveSession } from '@/bff-server/session-manager';
import { FLAGS } from '@/utils/feature-flags.generated';

export async function GET(req: Request): Promise<Response> {
  return withRequestContext(() => _get(req));
}

async function callerContext(req: Request): Promise<FlagContext> {
  const sessionId = extractSessionId(Object.fromEntries(req.headers.entries()));
  if (!sessionId) return {};
  try {
    const live = await readLiveSession(sessionId);
    return 'session' in live ? { userId: live.session.userId } : {};
  } catch (err) {
    logger.warn('feature flags: session read failed; answering anonymously', {
      action: 'feature_flags_session_error',
      error: err,
    });
    return {};
  }
}

async function _get(req: Request): Promise<Response> {
  const flags = appFlags(FLAGS, await callerContext(req));
  return Response.json(
    { flags },
    { status: 200, headers: securityHeaders({ 'Cache-Control': 'no-store' }) },
  );
}
