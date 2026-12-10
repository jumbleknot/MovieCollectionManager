/**
 * The backups hooks show the reason a request was refused (item #523; feature 073 FR-004/FR-005):
 * each reason has a different fix, so losing it leaves the member with nothing to act on.
 */
import { act, renderHook } from '@testing-library/react-native';

import { apiClient } from '@/utils/api-client';
import { useBackupDestinations, type DestinationDraft } from '@/hooks/use-backup-destinations';
import { useBackupJobs, type JobDraft } from '@/hooks/use-backup-jobs';

jest.mock('@/utils/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));

const api = jest.mocked(apiClient);
const REASON = 'That address is not allowed.';
const refusal = {
  response: { data: { type: 'about:blank', title: 'Refused', status: 422, detail: REASON } },
};
const destination: DestinationDraft = { type: 's3', label: 'x', endpoint: 'http://e' };
const job: JobDraft = {
  destinationId: 'd1',
  label: 'x',
  collectionIds: [],
  keepLast: 1,
  enabled: true,
};

beforeEach(() => {
  jest.resetAllMocks();
  api.get.mockResolvedValue({ data: [] });
});

async function mount<T>(hook: () => T) {
  const { result } = await renderHook(hook);
  await act(async () => {});
  return result;
}

describe.each([
  ['useBackupDestinations', useBackupDestinations],
  ['useBackupJobs', useBackupJobs],
] as const)('%s — loading', (_name, hook) => {
  it('shows why the first load was refused', async () => {
    api.get.mockRejectedValueOnce(refusal);
    const result = await mount<{ error: string | null; loading: boolean }>(hook);
    expect(result.current.error).toBe(REASON);
    expect(result.current.loading).toBe(false);
  });

  it('shows why a reload was refused, and clears it once one succeeds', async () => {
    const result = await mount<{ error: string | null; reload: () => Promise<void> }>(hook);
    api.get.mockRejectedValueOnce(refusal);
    await act(() => result.current.reload());
    expect(result.current.error).toBe(REASON);
    await act(() => result.current.reload());
    expect(result.current.error).toBeNull();
  });
});

describe('useBackupDestinations — changes', () => {
  it.each([
    ['create', 'post', (h: Destinations) => h.create(destination), null],
    ['update', 'patch', (h: Destinations) => h.update('d1', { label: 'y' }), null],
    ['remove', 'delete', (h: Destinations) => h.remove('d1'), false],
  ] as const)('%s shows why it was refused', async (_name, method, call, returned) => {
    api[method].mockRejectedValueOnce(refusal);
    const result = await mount(useBackupDestinations);
    let value: unknown;
    await act(async () => {
      value = await call(result.current);
    });
    expect(value).toBe(returned);
    expect(result.current.error).toBe(REASON);
    expect(result.current.busy).toBe(false);
  });

  it('test returns why it was refused, without raising a page error', async () => {
    api.post.mockRejectedValueOnce(refusal);
    const result = await mount(useBackupDestinations);
    let value: unknown;
    await act(async () => {
      value = await result.current.test({ destinationId: 'd1' });
    });
    expect(value).toEqual({ ok: false, reason: REASON });
    expect(result.current.error).toBeNull();
  });
});

describe('useBackupJobs — changes', () => {
  it('shows why a change was refused', async () => {
    api.post.mockRejectedValueOnce(refusal);
    const result = await mount(useBackupJobs);
    let value: unknown;
    await act(async () => {
      value = await result.current.create(job);
    });
    expect(value).toBeNull();
    expect(result.current.error).toBe(REASON);
    expect(result.current.busy).toBe(false);
  });
});

type Destinations = ReturnType<typeof useBackupDestinations>;
