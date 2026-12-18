/**
 * BFF /register endpoint (T-049)
 * POST /bff-api/auth/register
 *
 * Creates a new user in Keycloak via the Admin API and triggers email verification.
 * Rate limited: 10 requests per email per day.
 */

import {
  checkRegisterRateLimit,
  checkRegisterIpRateLimit,
  extractClientIp,
} from '@/bff-server/rate-limiter';
import { getAppSettings } from '@/bff-server/app-settings-store';
import { createUser, assignMcUserRole, sendVerificationEmail } from '@/bff-server/keycloak';
import { cacheUserProfile } from '@/bff-server/cache-service';
import { logger } from '@/bff-server/logger';
import { verificationOrigin } from '@/bff-server/public-origin';
import { withRequestContext } from '@/bff-server/request-context';
import { securityHeaders } from '@/bff-server/security-headers';
import { AuthError, AuthErrorCode } from '@/types/errors';
import { isValidEmail, isValidUsername, isValidPassword } from '@/utils/validators';
import type { RegisterRequest, RegisterResponse, UserProfile } from '@/types/auth';

export async function POST(request: Request): Promise<Response> {
  return withRequestContext(() => _post(request));
}

async function _post(request: Request): Promise<Response> {
  const headers = Object.fromEntries(request.headers.entries());
  const ip = extractClientIp(headers);

  try {
    // ─── Self-registration gate (040 US3 / Item 1, FR-004) ───────────────────
    // Enforced server-side BEFORE any user creation. Registration flows through the Keycloak
    // Admin API (not Keycloak's self-service page), so this app-level toggle — not the realm
    // flag — is the effective control. Fail-closed: a store error throws → the catch returns an
    // error → registration is refused, never silently allowed.
    const appSettings = await getAppSettings();
    if (!appSettings.allowSelfRegistration) {
      logger.audit('registration_refused_disabled', { ip });
      throw new AuthError(AuthErrorCode.FORBIDDEN, 'Self-registration is currently disabled.', 403);
    }

    const body = (await request.json()) as Partial<RegisterRequest>;

    const { username, email, firstName, lastName, password } = body;

    // ─── Input validation ──────────────────────────────────────────────────

    if (!username || !email || !firstName || !lastName || !password) {
      throw new AuthError(AuthErrorCode.INVALID_INPUT, 'All fields are required', 400);
    }

    if (!isValidEmail(email)) {
      throw new AuthError(AuthErrorCode.INVALID_EMAIL, 'Invalid email format', 400);
    }

    if (!isValidUsername(username)) {
      throw new AuthError(
        AuthErrorCode.INVALID_INPUT,
        'Username must be 3–20 alphanumeric characters or underscores',
        400,
      );
    }

    if (!isValidPassword(password)) {
      throw new AuthError(AuthErrorCode.WEAK_PASSWORD, 'Password does not meet policy', 400);
    }

    // ─── Rate limit ────────────────────────────────────────────────────────
    // Per-email AND per-source IP (009 finding #8) — varying the email must not
    // grant unlimited registrations from one source.
    await checkRegisterRateLimit(email);
    await checkRegisterIpRateLimit(ip);

    // ─── Create user in Keycloak ───────────────────────────────────────────
    const userId = await createUser({ username, email, firstName, lastName, password });

    // ─── Assign mc-user role ───────────────────────────────────────────────
    await assignMcUserRole(userId);

    // ─── Send verification email ───────────────────────────────────────────
    // Pass redirect_uri so Keycloak sends the user back to the app login page
    // after they click the verification link.
    // Non-fatal: SMTP may not be configured in dev. User was created successfully.
    // Item #1296: the configured public origin when there is one (public-origin.ts).
    const verificationRedirectUri = `${verificationOrigin(request)}/login?verified=true`;
    try {
      await sendVerificationEmail(userId, verificationRedirectUri);
    } catch (emailErr) {
      logger.warn('register: verification email failed', {
        action: 'register_email_failed',
        error: emailErr,
      });
    }

    // ─── Cache user profile (10-min TTL) ──────────────────────────────────
    const profile: UserProfile = {
      id: userId,
      username,
      email,
      firstName,
      lastName,
      roles: ['mc-user'],
      emailVerified: false,
      accountStatus: 'active',
      createdAt: new Date().toISOString(),
    };
    // Non-fatal: cache miss is recoverable.
    try {
      await cacheUserProfile(profile);
    } catch (cacheErr) {
      logger.warn('register: profile cache failed', {
        action: 'register_cache_failed',
        error: cacheErr,
      });
    }

    logger.audit('register', { ip });

    const response: RegisterResponse = {
      success: true,
      message: 'Account created. Please check your email to verify your address.',
      userId,
    };

    return Response.json(response, { status: 201, headers: securityHeaders() });
  } catch (err) {
    // Adapt handleBffError to return Response
    const { code, message, status } = extractError(err);
    if (status >= 500) {
      logger.error('registration failed', { action: 'register_failed', ip, code, error: err });
    }
    return Response.json({ error: message, code }, { status, headers: securityHeaders() });
  }
}

function extractError(err: unknown): { code: string; message: string; status: number } {
  if (err instanceof AuthError) {
    return {
      code: err.code,
      message: getUserMessage(err.code),
      status: err.statusCode,
    };
  }
  return {
    code: AuthErrorCode.UNKNOWN,
    message: 'An unexpected error occurred. Please try again.',
    status: 500,
  };
}

function getUserMessage(code: string): string {
  const messages: Record<string, string> = {
    [AuthErrorCode.WEAK_PASSWORD]:
      'Password must be at least 12 characters and include uppercase, lowercase, numbers, and symbols.',
    [AuthErrorCode.DUPLICATE_USERNAME]: 'That username is already taken. Please choose another.',
    [AuthErrorCode.DUPLICATE_EMAIL]: 'An account with that email already exists.',
    [AuthErrorCode.INVALID_EMAIL]: 'Please enter a valid email address.',
    [AuthErrorCode.INVALID_INPUT]: 'The provided information is invalid. Please check your input.',
    [AuthErrorCode.RATE_LIMIT_EXCEEDED]: 'Too many requests. Please try again later.',
    [AuthErrorCode.KEYCLOAK_UNAVAILABLE]:
      'The authentication service is temporarily unavailable. Please try again later.',
    [AuthErrorCode.FORBIDDEN]: 'Self-registration is currently disabled.',
    [AuthErrorCode.UNKNOWN]: 'An unexpected error occurred. Please try again.',
  };
  return messages[code] ?? messages[AuthErrorCode.UNKNOWN]!;
}
