/**
 * The BFF's Unleash adapter (feature 122, research R2).
 *
 * One `unleash-client` per server process, created on the first flag check (about 10 ms of
 * synchronous construction, measured, research T003-e) and never awaited: it fetches in the
 * background and refreshes every 15 s, and evaluation is in process. Until the first fetch, while
 * Unleash is down, and for a flag Unleash does not know, the adapter has NO answer and the seam
 * returns the record's declared default (FR-010).
 *
 * The context is the session's Keycloak `sub` only, never an email (research R4). The SDK's
 * `error` and `warn` events go to `@/bff-server/logger` at WARN; the client token travels only as
 * the Authorization header and is never logged (constitution: Third-Party Log Integration).
 *
 * Route code imports `isOn` / `variant` from HERE (they start the client), with the generated
 * constants from `@/utils/feature-flags.generated`; tests fix a flag with `withFlag` from
 * `@/bff-server/feature-flag-provider`.
 */

import { Unleash } from 'unleash-client';

import {
  currentFlagProvider,
  isOn as seamIsOn,
  setFlagProvider,
  valueOf,
  variant as seamVariant,
  type FlagAnswer,
  type FlagAnswers,
  type FlagContext,
  type FlagValue,
} from '@/bff-server/feature-flag-provider';
import { logger } from '@/bff-server/logger';
import type { FlagDefinition } from '@/utils/feature-flags.generated';

/** research R2: every part refreshes every 15 s, well inside FR-004's minute. */
export const REFRESH_INTERVAL_MS = 15_000;

export interface UnleashSettings {
  /** The client API base, `UNLEASH_URL`, e.g. `http://unleash-service:4242/api`. */
  readonly url: string;
  /** The client token, `UNLEASH_API_TOKEN`; never logged. */
  readonly apiToken?: string;
  readonly appName: string;
  readonly refreshIntervalMs: number;
}

/** The settings in the environment, or `null` without `UNLEASH_URL` (declared defaults only). */
/** The two variables this module reads; `process.env` satisfies it. */
export type FlagEnv = Readonly<Record<string, string | undefined>>;

export function settingsFromEnv(env: FlagEnv = process.env): UnleashSettings | null {
  const url = (env['UNLEASH_URL'] ?? '').trim();
  if (!url) return null;
  const apiToken = (env['UNLEASH_API_TOKEN'] ?? '').trim() || undefined;
  return { url, apiToken, appName: 'mcm-bff', refreshIntervalMs: REFRESH_INTERVAL_MS };
}

export class UnleashAnswers implements FlagAnswers {
  constructor(private readonly client: Unleash) {}

  answer(name: string, userId?: string): FlagAnswer {
    const context = userId ? { userId } : {};
    let unknown = false;
    const on = this.client.isEnabled(name, context, () => {
      unknown = true;
      return false;
    });
    if (unknown) return undefined;
    const picked = this.client.getVariant(name, context);
    if (picked.enabled && picked.name !== 'disabled') return picked.name;
    return on;
  }

  isSynchronized(): boolean {
    return this.client.isSynchronized();
  }

  destroy(): void {
    this.client.destroy();
  }
}

/** Builds and starts a client; returns at once, reachable or not. */
export function startUnleash(settings: UnleashSettings): UnleashAnswers {
  const client = new Unleash({
    url: settings.url,
    appName: settings.appName,
    refreshInterval: settings.refreshIntervalMs,
    ...(settings.apiToken ? { customHeaders: { Authorization: settings.apiToken } } : {}),
  });
  // Without listeners the SDK prints these to stderr (measured); route them through the logger.
  // The messages carry the URL and the failure, never the token.
  client.on('error', (err: Error) =>
    logger.warn('feature flags: Unleash error; declared defaults apply', { error: err.message }),
  );
  client.on('warn', (msg: string) => logger.warn('feature flags: Unleash warning', { msg }));
  return new UnleashAnswers(client);
}

let started = false;

/** Start the process's one client, once, if UNLEASH_URL is set and no provider is installed. */
export function ensureFeatureFlags(env: FlagEnv = process.env): void {
  if (started || currentFlagProvider()) return;
  started = true;
  const settings = settingsFromEnv(env);
  if (!settings) {
    logger.info('feature flags: UNLEASH_URL unset; declared defaults apply');
    return;
  }
  setFlagProvider(startUnleash(settings));
  logger.info('feature flags: Unleash client started');
}

/** Whether a release flag or kill switch is on for this caller; the declared default otherwise. */
export function isOn(flag: FlagDefinition, context?: FlagContext): boolean {
  ensureFeatureFlags();
  return seamIsOn(flag, context);
}

/** An experiment's variant for this caller; the declared default otherwise. */
export function variant(flag: FlagDefinition, context?: FlagContext): string {
  ensureFeatureFlags();
  return seamVariant(flag, context);
}

/**
 * Every `app` flag's value for this caller: what GET /bff-api/feature-flags returns (FR-003).
 * A flag whose record does not list `app` is never included, so server-only flags stay private.
 */
export function appFlags(
  flags: readonly FlagDefinition[],
  context?: FlagContext,
): Record<string, FlagValue> {
  ensureFeatureFlags();
  const out: Record<string, FlagValue> = {};
  for (const flag of flags) if (flag.parts.includes('app')) out[flag.name] = valueOf(flag, context);
  return out;
}

/** Test seam: forget the started client (unit tests of `ensureFeatureFlags`). */
export function resetFeatureFlagsForTests(): void {
  const provider = currentFlagProvider();
  if (provider instanceof UnleashAnswers) provider.destroy();
  setFlagProvider(null);
  started = false;
}
