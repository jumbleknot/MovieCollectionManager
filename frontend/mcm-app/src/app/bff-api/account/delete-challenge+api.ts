/**
 * BFF POST /bff-api/account/delete-challenge (feature 076 — FR-001, FR-002, FR-005, FR-013).
 *
 * Begins the deletion round trip. DESTROYS NOTHING — it parks a short-lived request and returns
 * the URL to send the user to. The destructive endpoint is the callback, and the only way to
 * reach it is by completing an authentication at the identity provider.
 *
 * THE RESPONSE CARRIES ONLY THE URL. The PKCE verifier stays server-side: a verifier the browser
 * holds is one an attacker holding the authorization code can also use, which is the attack PKCE
 * exists to prevent.
 *
 * THE REDIRECT URI IS ON THE CONFIGURED PUBLIC ORIGIN (`BFF_PUBLIC_ORIGIN`, item #1296), never a
 * build-time base URL and, in production, never the request's own origin: behind cloudflared the
 * request says `http://`, and Keycloak refuses an unregistered `http://` callback. With no origin
 * configured and no proxy in front (dev), it falls back to the request origin, because the same
 * image serves the dev container on :8082 and the TLS proxy on :8443 while
 * `EXPO_PUBLIC_BFF_BASE_URL` is frequently unset and falls back to :8081. See `public-origin.ts`.
 */

import { requireAuth } from '@/bff-server/auth';
import { requireMcUser, isAdmin } from '@/bff-server/role-check';
import { countUsersInClientRole } from '@/bff-server/keycloak';
import { buildStepUpRequest, buildNativeStepUpRequest } from '@/bff-server/account-step-up';
import { setPendingAccountDeletion } from '@/bff-server/cache-service';
import { checkAccountDeletionRateLimit, extractClientIp } from '@/bff-server/rate-limiter';
import { logger } from '@/bff-server/logger';
import { withRequestContext } from '@/bff-server/request-context';
import { securityHeaders } from '@/bff-server/security-headers';
import {
  deletionCallbackUri,
  problemResponse,
  errorStatus,
} from '@/bff-server/account-route-support';

export async function POST(req: Request): Promise<Response> {
  return withRequestContext(() => handle(req));
}

async function handle(req: Request): Promise<Response> {
  const headers = Object.fromEntries(req.headers.entries());
  const ip = extractClientIp(headers);

  try {
    await checkAccountDeletionRateLimit(ip);

    const { user, payload } = await requireAuth(headers);
    requireMcUser(user);

    // FR-013. Counted only for an administrator, so an ordinary deletion costs no admin round
    // trip. A failure to count THROWS rather than returning 0 — see countUsersInClientRole.
    if (isAdmin(user) && (await countUsersInClientRole('mc-admin')) <= 1) {
      logger.audit('account_deletion_refused_last_admin', { userId: user.id, ip });
      return problemResponse(
        'You are the only administrator',
        409,
        'Give another account the administrator role before deleting this one.',
      );
    }

    // THE FLOOR IS THE SESSION'S OWN `auth_time`, NOT `Date.now()`.
    //
    // Both values then come from Keycloak, so the comparison is within one clock domain and one
    // granularity. Using a wall clock here is wrong twice over: it compares a BFF timestamp
    // against a Keycloak one, and `auth_time` has SECOND granularity — a step-up completed in
    // the same second as the challenge yields `auth_time === floor`, and a genuine
    // re-authentication is rejected as stale. Measured exactly that way: floor 1790259893,
    // step-up auth_time 1790259893, refused — while the same proof had correctly advanced past
    // the original login.
    //
    // It is also what FR-010 actually asks for: the proof must postdate the authentication the
    // SESSION was established with.
    // The validated server-held token's claims (feature 085). Keycloak carries the ORIGINAL
    // authentication's auth_time across refreshes, so a server-side renewal does not move the floor.
    const sessionAuthTime = (payload as { auth_time?: unknown }).auth_time;
    // Absent is possible in principle; the freshness window below still bounds the proof, so
    // fall back to a floor that cannot reject a valid step-up rather than one that might.
    const authTimeFloor = typeof sessionAuthTime === 'number' ? sessionAuthTime : 0;

    // NATIVE. The constitution is explicit that the BFF cannot redirect a native app, so the
    // device runs the OIDC flow itself and expo-auth-session mints the PKCE verifier there. All
    // this route can do is issue the `state` — which is still minted and parked server-side, so
    // it remains the CSRF binding and the single-use marker even though the verifier is not here.
    const body = await req.json().catch(() => ({}));
    const native = (body as { platform?: string })?.platform === 'native';

    if (native) {
      const { state, authorizationParams } = buildNativeStepUpRequest();
      await setPendingAccountDeletion(
        user.id,
        JSON.stringify({
          state,
          authTimeFloor,
          requestedAt: Math.floor(Date.now() / 1000),
          native: true,
        }),
      );
      logger.audit('account_deletion_requested', { userId: user.id, ip, platform: 'native' });
      // No authorizationUrl: the device builds its own request, because only it can bind the
      // request to a verifier it holds.
      return Response.json(
        { state, authorizationParams },
        { status: 200, headers: securityHeaders() },
      );
    }

    const redirectUri = deletionCallbackUri(req);
    const { authorizationUrl, state, codeVerifier } = await buildStepUpRequest(redirectUri);

    // `authTimeFloor` is what makes the step-up a step-up rather than a token minted off the
    // original login: the returned auth_time must be strictly greater than this.
    await setPendingAccountDeletion(
      // FR-002 — the ONLY identity this route ever uses. Nothing is read from the request.
      user.id,
      JSON.stringify({
        state,
        codeVerifier,
        redirectUri,
        authTimeFloor,
        requestedAt: Math.floor(Date.now() / 1000),
      }),
    );

    logger.audit('account_deletion_requested', { userId: user.id, ip });

    return Response.json({ authorizationUrl }, { status: 200, headers: securityHeaders() });
  } catch (err) {
    logger.error('account deletion challenge failed', {
      action: 'account_deletion_challenge_error',
      ip,
      error: err,
    });
    return problemResponse('Could not start account deletion', errorStatus(err));
  }
}
