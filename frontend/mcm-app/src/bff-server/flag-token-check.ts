/**
 * Feature 123 — does the BFF's flag client token read the environment this deployment expects?
 *
 * An Unleash client token is `<project>:<environment>.<secret>` and reads only the environment in
 * its prefix. On 2026-12-24 production ran with a development-scoped token, so every production
 * flag change was silently ignored. `classifyFlagToken` reads the environment segment (never the
 * secret) and compares it with UNLEASH_EXPECTED_ENVIRONMENT, set to `production` only in production
 * (data-model.md Inputs.UNLEASH_EXPECTED_ENVIRONMENT: trimmed, blank means unset, case-sensitive).
 *
 * `server.js` runs outside this bundle and cannot import it, so it calls `GET /bff-api/health`
 * once, over loopback, just after it listens; that first call runs `checkFlagTokenOnce`, which logs
 * the ERROR line (data-model.md "Log line"). The public route answers only the coarse status.
 */

import { logger } from '@/bff-server/logger';

/** data-model.md FlagTokenStatus. */
export type FlagTokenStatus = 'not-checked' | 'ok' | 'wrong-environment' | 'unknown' | 'missing';
/** What the public health route may say: the token's environment never reaches the internet. */
export type PublicFlagTokenStatus = 'ok' | 'not-checked' | 'misconfigured';

export interface FlagTokenCheck {
  status: FlagTokenStatus;
  tokenEnvironment?: string;
  expectedEnvironment?: string;
}

// Project and environment: non-empty, no ':', '.' or whitespace. Only the environment group is used.
const TOKEN = /^([^:.\s]+):([^:.\s]+)\.(.+)$/;

export function classifyFlagToken(
  token: string | undefined,
  expected: string | undefined,
): FlagTokenCheck {
  const expectedEnvironment = expected?.trim() || undefined;
  if (!expectedEnvironment) return { status: 'not-checked' };
  const trimmed = token?.trim();
  if (!trimmed) return { status: 'missing', expectedEnvironment };
  const environment = TOKEN.exec(trimmed)?.[2];
  if (environment === undefined) return { status: 'unknown', expectedEnvironment };
  return {
    status: environment === expectedEnvironment ? 'ok' : 'wrong-environment',
    tokenEnvironment: environment,
    expectedEnvironment,
  };
}

function logMessage(check: FlagTokenCheck): string | undefined {
  const expected = check.expectedEnvironment;
  switch (check.status) {
    case 'wrong-environment':
      return (
        `feature flags: client token reads environment '${check.tokenEnvironment}' but this ` +
        `deployment expects '${expected}'; flag changes made in '${expected}' will not reach this part`
      );
    case 'unknown':
      return (
        `feature flags: client token environment cannot be read but this deployment expects ` +
        `'${expected}'; replace the token`
      );
    case 'missing':
      return (
        `feature flags: client token missing but this deployment expects '${expected}'; every ` +
        `flag uses its declared default`
      );
    default:
      return undefined;
  }
}

let checked: FlagTokenStatus | undefined;

/** Classify once per process and log the ERROR line on the first call only; the status is fixed. */
export function checkFlagTokenOnce(
  env: Record<string, string | undefined> = process.env,
): FlagTokenStatus {
  if (checked !== undefined) return checked;
  const check = classifyFlagToken(env.UNLEASH_API_TOKEN, env.UNLEASH_EXPECTED_ENVIRONMENT);
  checked = check.status;
  const message = logMessage(check);
  if (message) {
    logger.error(message, {
      action: 'feature_flags_token_check',
      status: check.status,
      ...(check.tokenEnvironment !== undefined && { tokenEnvironment: check.tokenEnvironment }),
      expectedEnvironment: check.expectedEnvironment,
    });
  }
  return checked;
}

export function publicFlagTokenStatus(status: FlagTokenStatus): PublicFlagTokenStatus {
  return status === 'ok' || status === 'not-checked' ? status : 'misconfigured';
}

/** Tests only: forget the memoised status. */
export function resetFlagTokenCheckForTests(): void {
  checked = undefined;
}
