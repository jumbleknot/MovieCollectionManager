/**
 * Feature 123 (T006) — the BFF's flag client token must read the environment this deployment
 * expects (data-model.md FlagTokenStatus; Inputs.UNLEASH_EXPECTED_ENVIRONMENT).
 *
 * On 2026-12-24 production ran with a development-scoped token and every production flag change
 * was silently ignored. The check logs ONE error line, on the first health call after start, naming
 * the token's environment and never its secret; the public route only ever sees the coarse status.
 */

const mockError = jest.fn();
jest.mock('@/bff-server/logger', () => ({
  logger: { warn: jest.fn(), error: (...a: unknown[]) => mockError(...a), info: jest.fn() },
}));

import {
  checkFlagTokenOnce,
  classifyFlagToken,
  publicFlagTokenStatus,
  resetFlagTokenCheckForTests,
} from './flag-token-check';

const SECRET = 's3cr3t';

beforeEach(() => {
  mockError.mockClear();
  resetFlagTokenCheckForTests();
});

describe('classifyFlagToken', () => {
  it.each([
    ['default:development.s3cr3t', undefined, 'not-checked', undefined],
    ['default:development.s3cr3t', '  ', 'not-checked', undefined],
    ['default:production.s3cr3t', 'production', 'ok', 'production'],
    ['default:production.s3cr3t', ' production ', 'ok', 'production'],
    ['default:production.s3cr3t', 'Production', 'wrong-environment', 'production'],
    ['default:development.s3cr3t', 'production', 'wrong-environment', 'development'],
    ['*:*.s3cr3t', 'production', 'wrong-environment', '*'],
    ['user:abc123', 'production', 'unknown', undefined],
    [undefined, 'production', 'missing', undefined],
    ['', 'production', 'missing', undefined],
    ['   ', 'production', 'missing', undefined],
  ])('token %p expecting %p is %s', (token, expected, status, environment) => {
    const check = classifyFlagToken(token, expected);
    expect(check.status).toBe(status);
    expect(check.tokenEnvironment).toBe(environment);
  });

  it('never carries any part of the secret', () => {
    for (const token of ['default:development.s3cr3t', 'user:s3cr3t', 'a:dev.with.dots.s3cr3t']) {
      expect(JSON.stringify(classifyFlagToken(token, 'production'))).not.toContain(SECRET);
    }
  });
});

describe('checkFlagTokenOnce', () => {
  const expectProduction = { UNLEASH_EXPECTED_ENVIRONMENT: 'production' };

  it.each([
    [
      'wrong-environment',
      { UNLEASH_API_TOKEN: 'default:development.s3cr3t' },
      "feature flags: client token reads environment 'development' but this deployment expects " +
        "'production'; flag changes made in 'production' will not reach this part",
    ],
    [
      'unknown',
      { UNLEASH_API_TOKEN: 'user:s3cr3t' },
      'feature flags: client token environment cannot be read but this deployment expects ' +
        "'production'; replace the token",
    ],
    [
      'missing',
      {},
      "feature flags: client token missing but this deployment expects 'production'; every flag " +
        'uses its declared default',
    ],
  ])('logs one error for a %s token, on the first call only', (status, env, message) => {
    expect(checkFlagTokenOnce({ ...env, ...expectProduction })).toBe(status);
    expect(checkFlagTokenOnce({ ...env, ...expectProduction })).toBe(status);
    expect(mockError).toHaveBeenCalledTimes(1);
    const [logged, context] = mockError.mock.calls[0];
    expect(logged).toBe(message);
    expect(context).toMatchObject({ status, expectedEnvironment: 'production' });
    expect(JSON.stringify(mockError.mock.calls)).not.toContain(SECRET);
  });

  it.each([
    [{ UNLEASH_API_TOKEN: 'default:production.s3cr3t', ...expectProduction }, 'ok'],
    [{ UNLEASH_API_TOKEN: 'default:development.s3cr3t' }, 'not-checked'],
  ])('is silent for %p', (env, status) => {
    expect(checkFlagTokenOnce(env)).toBe(status);
    expect(mockError).not.toHaveBeenCalled();
  });
});

describe('publicFlagTokenStatus', () => {
  it.each([
    ['ok', 'ok'],
    ['not-checked', 'not-checked'],
    ['wrong-environment', 'misconfigured'],
    ['unknown', 'misconfigured'],
    ['missing', 'misconfigured'],
  ] as const)('%s is %s to the internet', (status, coarse) => {
    expect(publicFlagTokenStatus(status)).toBe(coarse);
  });
});
