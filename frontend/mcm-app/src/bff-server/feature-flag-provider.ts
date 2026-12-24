/**
 * The BFF's feature-flag seam (feature 122).
 *
 * Code asks with a generated constant (`@/utils/feature-flags.generated`), never a flag-name
 * literal. The process's provider (the Unleash adapter in `feature-flags.ts`) answers in process;
 * with no answer — no provider, the flag service down, or a flag it does not know — every flag
 * takes the DECLARED DEFAULT from its record (FR-010). Nothing here waits or throws.
 *
 * Tests fix ONE flag with `withFlag` (FR-023) and name the state they cover in the test title as
 * `[flag:<name>=<state>]`, which the feature-flag gate's both-states rule counts (FR-022).
 */

import type { FlagDefinition } from '@/utils/feature-flags.generated';

/** What answers for a flag: on/off, a variant name, or `undefined` when it has no answer. */
export type FlagAnswer = boolean | string | undefined;

export interface FlagAnswers {
  answer(name: string, userId?: string): FlagAnswer;
}

/** The evaluation context: the Keycloak `sub` only, never an email or username (research R4). */
export interface FlagContext {
  readonly userId?: string;
}

export type FlagState = 'on' | 'off' | { readonly variant: string };

let provider: FlagAnswers | null = null;
let override: { readonly name: string; readonly value: boolean | string } | null = null;

/** Install the process's provider (at server start); `null` means declared defaults only. */
export function setFlagProvider(next: FlagAnswers | null): void {
  provider = next;
}

export function currentFlagProvider(): FlagAnswers | null {
  return provider;
}

function answerFor(flag: FlagDefinition, context: FlagContext | undefined): FlagAnswer {
  if (override?.name === flag.name) return override.value;
  if (!provider) return undefined;
  try {
    return provider.answer(flag.name, context?.userId);
  } catch {
    return undefined; // a failing flag service never fails the request (FR-010)
  }
}

/** Whether a release flag or kill switch is on; the declared default with no answer. */
export function isOn(flag: FlagDefinition, context?: FlagContext): boolean {
  const a = answerFor(flag, context);
  return typeof a === 'boolean' ? a : flag.default === 'on';
}

/** An experiment's variant; the declared default when there is no answer or an undeclared one. */
export function variant(flag: FlagDefinition, context?: FlagContext): string {
  const a = answerFor(flag, context);
  return typeof a === 'string' && flag.variants.includes(a) ? a : flag.default;
}

/** A flag's value as the app receives it (contracts/bff-feature-flags-api.md). */
export interface FlagValue {
  readonly on: boolean;
  /** Experiment flags only. */
  readonly variant?: string;
}

/**
 * One flag's value for this caller. For an experiment, `on` says whether the caller is IN it (the
 * flag service served a declared variant); with no answer it is off, on the declared default.
 */
export function valueOf(flag: FlagDefinition, context?: FlagContext): FlagValue {
  if (flag.kind !== 'experiment') return { on: isOn(flag, context) };
  const a = answerFor(flag, context);
  return typeof a === 'string' && flag.variants.includes(a)
    ? { on: true, variant: a }
    : { on: false, variant: flag.default };
}

/** Test seam: fix exactly one flag for this test (FR-023). Cleared after each test. */
export function withFlag(flag: FlagDefinition, state: FlagState): void {
  if (override) {
    throw new Error(
      `one flag override per test: ${override.name} is already fixed, so ${flag.name} cannot be ` +
        '(test one flag at a time, FR-023)',
    );
  }
  if (typeof state === 'object') {
    if (!flag.variants.includes(state.variant)) {
      throw new Error(
        `${flag.name} has no variant '${state.variant}' (variants: ${flag.variants.join(', ')})`,
      );
    }
    override = { name: flag.name, value: state.variant };
    return;
  }
  if (state !== 'on' && state !== 'off') {
    throw new Error(`a flag state is 'on', 'off' or { variant }, not '${String(state)}'`);
  }
  override = { name: flag.name, value: state === 'on' };
}

export function clearFlagOverride(): void {
  override = null;
}
