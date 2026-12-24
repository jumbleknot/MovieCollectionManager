/**
 * useFeatureFlags — the app's runtime feature flags (feature 122, US1, FR-003, FR-011).
 *
 * The app never talks to Unleash. `FeatureFlagsProvider` reads GET /bff-api/feature-flags once on
 * app load and again whenever the signed-in user changes (sign-in, sign-out), and never polls: a
 * flag switched off reaches a screen on its next load, and an open session through the server's
 * feature-unavailable answer (FR-005). Until the first answer, when the request fails, outside the
 * provider, and for a flag the payload lacks, every flag answers the declared default in its
 * generated definition, so a BFF outage changes nothing a member sees.
 *
 * Ask with a generated constant from `@/utils/feature-flags.generated`, never a name literal:
 *   const { isOn } = useFeatureFlags();
 *   if (isOn(FLAG_…)) …
 */

import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

import { useAuth } from '@/hooks/use-auth';
import { apiClient } from '@/utils/api-client';
import type { FlagDefinition } from '@/utils/feature-flags.generated';

interface FlagValue {
  readonly on: boolean;
  readonly variant?: string;
}

type FlagValues = Readonly<Record<string, FlagValue>>;

export interface FeatureFlagsValue {
  /** True once the BFF has answered at least once. */
  readonly loaded: boolean;
  isOn(flag: FlagDefinition): boolean;
  variant(flag: FlagDefinition): string;
}

function accessors(values: FlagValues, loaded: boolean): FeatureFlagsValue {
  return {
    loaded,
    isOn: (flag) => {
      const v = values[flag.name];
      return v ? v.on : flag.default === 'on';
    },
    variant: (flag) => {
      const v = values[flag.name]?.variant;
      return v !== undefined && flag.variants.includes(v) ? v : flag.default;
    },
  };
}

const DEFAULTS = accessors({}, false);

const FeatureFlagsContext = createContext<FeatureFlagsValue | null>(null);

export function FeatureFlagsProvider({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [values, setValues] = useState<FlagValues>({});
  const [loaded, setLoaded] = useState(false);

  // Once on mount, then once per change of signed-in user; an older answer never overwrites a newer.
  useEffect(() => {
    let current = true;
    apiClient.get<{ flags?: FlagValues }>('/bff-api/feature-flags').then(
      (res) => {
        if (!current) return;
        setValues(res.data?.flags ?? {});
        setLoaded(true);
      },
      () => {
        // Keep what we have (declared defaults at first): a flag outage is never a visible error.
      },
    );
    return () => {
      current = false;
    };
  }, [userId]);

  const value = useMemo(() => accessors(values, loaded), [values, loaded]);
  return <FeatureFlagsContext.Provider value={value}>{children}</FeatureFlagsContext.Provider>;
}

export function useFeatureFlags(): FeatureFlagsValue {
  return useContext(FeatureFlagsContext) ?? DEFAULTS;
}
