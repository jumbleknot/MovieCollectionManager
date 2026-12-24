/**
 * T017 — the app's `use-feature-flags` hook (feature 122, US1, FR-003, FR-011).
 *
 * One fetch of GET /bff-api/feature-flags on mount and one after sign-in, and no polling. When
 * the request fails, every flag answers its generated declared default. `isOn` and `variant` read
 * the payload, and a flag missing from it answers its default.
 */
import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react-native';

const mockGet = jest.fn();
jest.mock('@/utils/api-client', () => ({
  apiClient: { get: (...args: unknown[]) => mockGet(...args) },
}));

let mockUser: { id: string } | null = null;
jest.mock('@/hooks/use-auth', () => ({
  useAuth: () => ({ user: mockUser }),
}));

import { FeatureFlagsProvider, useFeatureFlags } from './use-feature-flags';
import {
  FLAG_TEST_LAYOUT,
  FLAG_TEST_SAMPLE,
} from '@/utils/unit-tests/feature-flags.test-support.generated';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <FeatureFlagsProvider>{children}</FeatureFlagsProvider>
);

function payload(flags: Record<string, { on: boolean; variant?: string }>) {
  return { data: { flags } };
}

beforeEach(() => {
  mockGet.mockReset();
  mockUser = null;
});

describe('use-feature-flags', () => {
  it('fetches once on mount, and never polls', async () => {
    jest.useFakeTimers();
    mockGet.mockResolvedValue(payload({}));
    await renderHook(() => useFeatureFlags(), { wrapper });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    expect(mockGet).toHaveBeenCalledWith('/bff-api/feature-flags');
    await act(async () => {
      jest.advanceTimersByTime(10 * 60_000);
    });
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it('fetches again after sign-in, and only then', async () => {
    mockGet.mockResolvedValue(payload({}));
    const { rerender } = await renderHook(() => useFeatureFlags(), { wrapper });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    mockUser = { id: 'sub-123' };
    await rerender({});
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    await rerender({}); // the same user again: no fetch
    expect(mockGet).toHaveBeenCalledTimes(2);
  });

  it('[flag:mcm.test.sample=on] reads a release flag that is on', async () => {
    mockGet.mockResolvedValue(payload({ [FLAG_TEST_SAMPLE.name]: { on: true } }));
    const { result } = await renderHook(() => useFeatureFlags(), { wrapper });
    await waitFor(() => expect(result.current.isOn(FLAG_TEST_SAMPLE)).toBe(true));
  });

  it('[flag:mcm.test.sample=off] reads a release flag that is off', async () => {
    mockGet.mockResolvedValue(payload({ [FLAG_TEST_SAMPLE.name]: { on: false } }));
    const { result } = await renderHook(() => useFeatureFlags(), { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.isOn(FLAG_TEST_SAMPLE)).toBe(false);
  });

  it('[flag:mcm.test.layout=compact] reads the chosen variant', async () => {
    mockGet.mockResolvedValue(
      payload({ [FLAG_TEST_LAYOUT.name]: { on: true, variant: 'compact' } }),
    );
    const { result } = await renderHook(() => useFeatureFlags(), { wrapper });
    await waitFor(() => expect(result.current.variant(FLAG_TEST_LAYOUT)).toBe('compact'));
  });

  it('[flag:mcm.test.layout=control] ignores a variant the record does not declare', async () => {
    mockGet.mockResolvedValue(payload({ [FLAG_TEST_LAYOUT.name]: { on: true, variant: 'grid' } }));
    const { result } = await renderHook(() => useFeatureFlags(), { wrapper });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.variant(FLAG_TEST_LAYOUT)).toBe('control');
  });

  it('answers the declared defaults when the request fails', async () => {
    mockGet.mockRejectedValue(new Error('BFF unreachable'));
    const { result } = await renderHook(() => useFeatureFlags(), { wrapper });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    expect(result.current.isOn(FLAG_TEST_SAMPLE)).toBe(false);
    expect(result.current.variant(FLAG_TEST_LAYOUT)).toBe('control');
  });

  it('answers the declared defaults before the first answer, and for a flag not in the payload', async () => {
    let resolve: (v: unknown) => void = () => {};
    mockGet.mockReturnValue(new Promise((r) => (resolve = r)));
    const { result } = await renderHook(() => useFeatureFlags(), { wrapper });
    expect(result.current.loaded).toBe(false);
    expect(result.current.isOn(FLAG_TEST_SAMPLE)).toBe(false);
    await act(async () => resolve(payload({})));
    expect(result.current.variant(FLAG_TEST_LAYOUT)).toBe('control');
  });

  it('answers the declared defaults outside the provider', async () => {
    const { result } = await renderHook(() => useFeatureFlags());
    expect(result.current.isOn(FLAG_TEST_SAMPLE)).toBe(false);
    expect(result.current.variant(FLAG_TEST_LAYOUT)).toBe('control');
    expect(mockGet).not.toHaveBeenCalled();
  });
});
