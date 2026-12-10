/**
 * Unit tests for error message mapping (T-037)
 */

import {
  getAuthErrorMessage,
  extractErrorCode,
  getErrorMessage,
  problemMessage,
} from '@/utils/errors';
import { AuthErrorCode } from '@/types/errors';

// ─── Error code map completeness ──────────────────────────────────────────────
// Every AuthErrorCode value must have an entry in AUTH_ERROR_MESSAGES so that
// BFF errors always produce a meaningful user-facing string rather than the
// generic fallback. Missing entries are the cause of "An unexpected error
// occurred" appearing for errors that should have a specific message.

import { AUTH_ERROR_MESSAGES } from '@/utils/errors';

describe('getAuthErrorMessage', () => {
  it('returns message for known error code', () => {
    expect(getAuthErrorMessage(AuthErrorCode.INVALID_CREDENTIALS)).toBe(
      'Authentication failed. Please check your credentials and try again.',
    );
  });

  it('returns message for RATE_LIMIT_EXCEEDED', () => {
    expect(getAuthErrorMessage(AuthErrorCode.RATE_LIMIT_EXCEEDED)).toBe(
      'Too many requests. Please try again later.',
    );
  });

  it('returns fallback message for undefined code', () => {
    expect(getAuthErrorMessage(undefined)).toBe('An unexpected error occurred. Please try again.');
  });

  it('returns fallback message for unknown code', () => {
    expect(getAuthErrorMessage('UNKNOWN_CODE_XYZ')).toBe(
      'An unexpected error occurred. Please try again.',
    );
  });

  it('returns distinct idle vs absolute session timeout messages', () => {
    const idleMsg = getAuthErrorMessage(AuthErrorCode.SESSION_IDLE_TIMEOUT);
    const absoluteMsg = getAuthErrorMessage(AuthErrorCode.SESSION_ABSOLUTE_TIMEOUT);
    expect(idleMsg).toContain('inactivity');
    expect(absoluteMsg).toContain('security purposes');
    expect(idleMsg).not.toBe(absoluteMsg);
  });
});

describe('extractErrorCode', () => {
  it('extracts code from Axios error response', () => {
    const error = {
      response: {
        data: {
          code: AuthErrorCode.DUPLICATE_EMAIL,
          error: 'An account with that email already exists.',
        },
        status: 409,
      },
    };
    expect(extractErrorCode(error)).toBe(AuthErrorCode.DUPLICATE_EMAIL);
  });

  it('returns undefined for non-Axios error', () => {
    expect(extractErrorCode(new Error('plain error'))).toBeUndefined();
  });

  it('returns undefined for null', () => {
    expect(extractErrorCode(null)).toBeUndefined();
  });

  it('returns undefined when code is not a string', () => {
    const error = { response: { data: { code: 42 } } };
    expect(extractErrorCode(error)).toBeUndefined();
  });
});

describe('getErrorMessage', () => {
  it('returns user-facing message from Axios error', () => {
    const error = {
      response: {
        data: { code: AuthErrorCode.WEAK_PASSWORD },
        status: 400,
      },
    };
    expect(getErrorMessage(error)).toContain('12 characters');
  });

  it('returns fallback for plain error', () => {
    expect(getErrorMessage(new Error())).toBe('An unexpected error occurred. Please try again.');
  });

  // Item #523: an RFC 9457 refusal carries its reason; it must not collapse to the generic sentence.
  const problem = (data: object) => ({ response: { data, status: 409 } });

  it("returns a problem's detail, then its title", () => {
    const body = { type: 'about:blank', title: 'Conflict', status: 409, detail: 'Already exists.' };
    expect(getErrorMessage(problem(body))).toBe('Already exists.');
    expect(getErrorMessage(problem({ ...body, detail: ' ' }))).toBe('Conflict');
  });

  it('prefers a recognised error code over a problem description', () => {
    const body = { code: AuthErrorCode.WEAK_PASSWORD, status: 400, detail: 'raw upstream words' };
    expect(getErrorMessage(problem(body))).toContain('12 characters');
  });

  it('uses the problem description when the code is not recognised', () => {
    const body = { code: 'SOMETHING_ELSE', status: 400, detail: 'The reason.' };
    expect(getErrorMessage(problem(body))).toBe('The reason.');
  });
});

describe('problemMessage', () => {
  it.each([
    ['a plain error', new Error('x')],
    ['null', null],
    ['an HTML body', { response: { data: '<html>502</html>' } }],
    ['a body that is not a problem', { response: { data: { detail: 'FastAPI says' } } }],
    ['a problem with no words', { response: { data: { status: 500 } } }],
    ['a non-string detail', { response: { data: { status: 422, detail: [{ loc: [] }] } } }],
  ])('returns undefined for %s', (_name, error) => {
    expect(problemMessage(error)).toBeUndefined();
  });
});

describe('AUTH_ERROR_MESSAGES completeness', () => {
  const allCodes = Object.values(AuthErrorCode);

  it.each(allCodes)('has a message for AuthErrorCode.%s', (code) => {
    expect(AUTH_ERROR_MESSAGES[code]).toBeDefined();
    expect(typeof AUTH_ERROR_MESSAGES[code]).toBe('string');
    expect(AUTH_ERROR_MESSAGES[code]!.length).toBeGreaterThan(0);
  });
});
