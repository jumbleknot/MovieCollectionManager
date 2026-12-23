/**
 * The BFF's flag seam (feature 122, T008): what code asks, and the one-flag test override.
 *
 * With no answer from the flag service every flag takes the DECLARED DEFAULT from its record
 * (FR-010). `withFlag` fixes exactly one flag for a test, and a second override in the same test
 * throws (FR-023); tests name the state they cover as [flag:<name>=<state>] (FR-022).
 */

import {
  clearFlagOverride,
  isOn,
  setFlagProvider,
  variant,
  withFlag,
  type FlagAnswers,
} from '@/bff-server/feature-flag-provider';
import {
  FLAG_TEST_LAYOUT,
  FLAG_TEST_SAMPLE,
} from '@/utils/unit-tests/feature-flags.test-support.generated';

const answers = (map: Record<string, boolean | string>): FlagAnswers => ({
  answer: (name) => map[name],
});

afterEach(() => {
  setFlagProvider(null);
  clearFlagOverride();
});

describe('declared defaults (FR-010)', () => {
  it('with no provider, a release flag is its default and an experiment its default variant', () => {
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(false);
    expect(variant(FLAG_TEST_LAYOUT)).toBe('control');
  });

  it('a provider with no answer gives the default', () => {
    setFlagProvider(answers({}));
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(false);
    expect(variant(FLAG_TEST_LAYOUT)).toBe('control');
  });

  it('a failing provider gives the default and never throws to the caller', () => {
    setFlagProvider({
      answer: () => {
        throw new Error('flag service down');
      },
    });
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(false);
    expect(variant(FLAG_TEST_LAYOUT)).toBe('control');
  });

  it('a variant the record does not declare falls back to the default variant', () => {
    setFlagProvider(answers({ 'mcm.test.layout': 'grid' }));
    expect(variant(FLAG_TEST_LAYOUT)).toBe('control');
  });
});

describe('provider answers', () => {
  it('an answer wins over the default, with the userId passed through', () => {
    const seen: (string | undefined)[] = [];
    setFlagProvider({
      answer: (name, userId) => {
        seen.push(userId);
        return name === 'mcm.test.sample' ? true : 'compact';
      },
    });
    expect(isOn(FLAG_TEST_SAMPLE, { userId: 'kc-1' })).toBe(true);
    expect(variant(FLAG_TEST_LAYOUT, { userId: 'kc-1' })).toBe('compact');
    expect(seen).toEqual(['kc-1', 'kc-1']);
  });
});

describe('withFlag: one override per test (FR-022, FR-023)', () => {
  it('[flag:mcm.test.sample=on]', () => {
    withFlag(FLAG_TEST_SAMPLE, 'on');
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(true);
  });

  it('[flag:mcm.test.sample=off]', () => {
    setFlagProvider(answers({ 'mcm.test.sample': true }));
    withFlag(FLAG_TEST_SAMPLE, 'off');
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(false);
  });

  it('[flag:mcm.test.layout=compact]', () => {
    withFlag(FLAG_TEST_LAYOUT, { variant: 'compact' });
    expect(variant(FLAG_TEST_LAYOUT)).toBe('compact');
  });

  it('a second override in the same test throws', () => {
    withFlag(FLAG_TEST_SAMPLE, 'on');
    expect(() => withFlag(FLAG_TEST_LAYOUT, { variant: 'compact' })).toThrow(/one flag/);
  });

  it('an unknown variant or state is refused', () => {
    expect(() => withFlag(FLAG_TEST_LAYOUT, { variant: 'grid' })).toThrow(/no variant 'grid'/);
    expect(() => withFlag(FLAG_TEST_SAMPLE, 'maybe' as 'on')).toThrow(/'on', 'off'/);
  });

  it('the override is cleared between tests', () => {
    expect(isOn(FLAG_TEST_SAMPLE)).toBe(false);
  });
});
