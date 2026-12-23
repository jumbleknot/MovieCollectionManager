/**
 * The BFF's Unleash adapter, unit tier (feature 122, T021): settings, the start-once singleton,
 * and the answer mapping. The SDK is mocked here; the real-Unleash behaviour is the T014
 * integration suite (tests/integration/feature-flags.integration.test.ts).
 */

const mockClients: MockClient[] = [];

interface MockClient {
  options: Record<string, unknown>;
  listeners: Record<string, (arg: unknown) => void>;
  isEnabled: jest.Mock;
  getVariant: jest.Mock;
  isSynchronized: jest.Mock;
  destroy: jest.Mock;
  on: (event: string, fn: (arg: unknown) => void) => void;
}

jest.mock('unleash-client', () => ({
  Unleash: jest.fn().mockImplementation((options: Record<string, unknown>) => {
    const client: MockClient = {
      options,
      listeners: {},
      isEnabled: jest.fn(),
      getVariant: jest.fn().mockReturnValue({ name: 'disabled', enabled: false }),
      isSynchronized: jest.fn().mockReturnValue(true),
      destroy: jest.fn(),
      on(event, fn) {
        this.listeners[event] = fn;
      },
    };
    mockClients.push(client);
    return client;
  }),
}));

jest.mock('@/bff-server/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { currentFlagProvider, withFlag } from '@/bff-server/feature-flag-provider';
import {
  ensureFeatureFlags,
  isOn,
  REFRESH_INTERVAL_MS,
  resetFeatureFlagsForTests,
  settingsFromEnv,
  startUnleash,
  UnleashAnswers,
  variant,
} from '@/bff-server/feature-flags';
import { logger } from '@/bff-server/logger';
import {
  FLAG_TEST_LAYOUT,
  FLAG_TEST_SAMPLE,
} from '@/utils/unit-tests/feature-flags.test-support.generated';

const URL = 'http://unleash.example/api';

afterEach(() => {
  resetFeatureFlagsForTests();
  mockClients.length = 0;
  jest.clearAllMocks();
});

describe('settingsFromEnv', () => {
  it('is null without UNLEASH_URL, and reads the URL and token otherwise', () => {
    expect(settingsFromEnv({})).toBeNull();
    expect(settingsFromEnv({ UNLEASH_URL: '  ' })).toBeNull();
    expect(settingsFromEnv({ UNLEASH_URL: URL, UNLEASH_API_TOKEN: 'tok' })).toEqual({
      url: URL,
      apiToken: 'tok',
      appName: 'mcm-bff',
      refreshIntervalMs: REFRESH_INTERVAL_MS,
    });
    expect(settingsFromEnv({ UNLEASH_URL: URL, UNLEASH_API_TOKEN: ' ' })?.apiToken).toBeUndefined();
  });
});

describe('startUnleash', () => {
  it('sends the token as the Authorization header, refreshing every 15 s', () => {
    startUnleash({ url: URL, apiToken: 'tok', appName: 'mcm-bff', refreshIntervalMs: 15_000 });
    expect(mockClients[0].options).toMatchObject({
      url: URL,
      appName: 'mcm-bff',
      refreshInterval: 15_000,
      customHeaders: { Authorization: 'tok' },
    });
  });

  it('sends no header without a token', () => {
    startUnleash({ url: URL, appName: 'mcm-bff', refreshIntervalMs: 15_000 });
    expect(mockClients[0].options['customHeaders']).toBeUndefined();
  });

  it('routes SDK errors and warnings to the logger at WARN, without the token', () => {
    startUnleash({
      url: URL,
      apiToken: 'secret-tok',
      appName: 'mcm-bff',
      refreshIntervalMs: 15_000,
    });
    mockClients[0].listeners['error'](new Error('fetch failed'));
    mockClients[0].listeners['warn']('slow');
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Unleash error'), {
      error: 'fetch failed',
    });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Unleash warning'), {
      msg: 'slow',
    });
    expect(JSON.stringify((logger.warn as jest.Mock).mock.calls)).not.toContain('secret-tok');
  });
});

describe('UnleashAnswers.answer', () => {
  const answers = () => {
    const a = startUnleash({ url: URL, appName: 'mcm-bff', refreshIntervalMs: 15_000 });
    return { a, client: mockClients[0] };
  };

  it('is undefined for a flag the SDK does not know (its fallback ran)', () => {
    const { a, client } = answers();
    client.isEnabled.mockImplementation((_n: string, _c: unknown, fallback: () => boolean) =>
      fallback(),
    );
    expect(a.answer('mcm.test.sample', 'u-1')).toBeUndefined();
  });

  it('is the evaluation for a known flag, with the userId as context', () => {
    const { a, client } = answers();
    client.isEnabled.mockReturnValue(true);
    expect(a.answer('mcm.test.sample', 'u-1')).toBe(true);
    expect(client.isEnabled.mock.calls[0][1]).toEqual({ userId: 'u-1' });
    client.isEnabled.mockReturnValue(false);
    expect(a.answer('mcm.test.sample')).toBe(false);
    expect(client.isEnabled.mock.calls[1][1]).toEqual({});
  });

  it('is the variant name when the flag picks one', () => {
    const { a, client } = answers();
    client.isEnabled.mockReturnValue(true);
    client.getVariant.mockReturnValue({ name: 'compact', enabled: true });
    expect(a.answer('mcm.test.layout', 'u-1')).toBe('compact');
  });

  it('reports synchronisation and destroys the client', () => {
    const { a, client } = answers();
    expect(a.isSynchronized()).toBe(true);
    a.destroy();
    expect(client.destroy).toHaveBeenCalled();
  });
});

describe('ensureFeatureFlags and the isOn / variant wrappers', () => {
  it('without UNLEASH_URL starts nothing, and the wrappers give declared defaults', () => {
    ensureFeatureFlags({});
    expect(mockClients).toHaveLength(0);
    expect(currentFlagProvider()).toBeNull();
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(false);
    expect(variant(FLAG_TEST_LAYOUT)).toBe('control');
  });

  it('starts exactly one client however often it is called', () => {
    ensureFeatureFlags({ UNLEASH_URL: URL });
    ensureFeatureFlags({ UNLEASH_URL: URL });
    expect(mockClients).toHaveLength(1);
    expect(currentFlagProvider()).toBeInstanceOf(UnleashAnswers);
  });

  it('[flag:mcm.test.sample=on] the wrapper honours a fixed flag', () => {
    withFlag(FLAG_TEST_SAMPLE, 'on');
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(true);
  });

  it('[flag:mcm.test.layout=compact] the variant wrapper honours a fixed flag', () => {
    withFlag(FLAG_TEST_LAYOUT, { variant: 'compact' });
    expect(variant(FLAG_TEST_LAYOUT)).toBe('compact');
  });
});
