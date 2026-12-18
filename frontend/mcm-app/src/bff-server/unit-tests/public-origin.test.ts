/**
 * Item #1296 (spec 087 FR-002 as revised): callbacks are built on the configured public origin.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import {
  PublicOriginError,
  configuredPublicOrigin,
  parsePublicOrigin,
  publicOrigin,
} from '@/bff-server/public-origin';
import { deletionCallbackUri } from '@/bff-server/account-route-support';

const SAVED = { ...process.env };

function req(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { headers });
}

afterEach(() => {
  process.env = { ...SAVED };
});

describe('parsePublicOrigin', () => {
  it.each([
    ['https://mcm.example.test', 'https://mcm.example.test'],
    ['https://mcm.example.test/', 'https://mcm.example.test'],
    ['http://localhost:8443', 'http://localhost:8443'],
  ])('accepts %s as %s', (value, origin) => {
    expect(parsePublicOrigin(value)).toBe(origin);
  });

  it.each([
    'mcm.example.test',
    'https://mcm.example.test/app',
    'https://mcm.example.test/?x=1',
    'https://mcm.example.test/#frag',
    'https://user:pw@mcm.example.test',
    'ftp://mcm.example.test',
    'javascript:alert(1)',
  ])('refuses %s', (value) => {
    expect(() => parsePublicOrigin(value)).toThrow(PublicOriginError);
  });
});

describe('publicOrigin', () => {
  it('uses BFF_PUBLIC_ORIGIN whatever the request says, behind the proxy', () => {
    process.env['BFF_PUBLIC_ORIGIN'] = 'https://mcm.example.test';
    process.env['TRUSTED_PROXY'] = 'true';
    // What the hosting layer hands a route behind cloudflared since expo-server 58.1.2: http,
    // whatever X-Forwarded-Proto said. A forged Host and X-Forwarded-Host change nothing either.
    const seen = req('http://attacker.test/bff-api/backups/consent?start', {
      'x-forwarded-proto': 'http',
      'x-forwarded-host': 'evil.test',
    });
    expect(publicOrigin(seen)).toBe('https://mcm.example.test');
  });

  it('uses BFF_PUBLIC_ORIGIN without a proxy too', () => {
    process.env['BFF_PUBLIC_ORIGIN'] = 'https://mcm.example.test/';
    delete process.env['TRUSTED_PROXY'];
    expect(publicOrigin(req('http://localhost:8082/bff-api/x'))).toBe('https://mcm.example.test');
  });

  it('refuses to guess behind a trusted proxy when it is unset', () => {
    delete process.env['BFF_PUBLIC_ORIGIN'];
    process.env['TRUSTED_PROXY'] = 'true';
    expect(() => publicOrigin(req('http://mcm.example.test/bff-api/x'))).toThrow(PublicOriginError);
  });

  it('falls back to the request origin with no proxy and no setting (dev, E2E containers)', () => {
    delete process.env['BFF_PUBLIC_ORIGIN'];
    delete process.env['TRUSTED_PROXY'];
    expect(publicOrigin(req('http://localhost:8443/bff-api/x?y=1'))).toBe('http://localhost:8443');
  });

  it('treats an empty value as unset', () => {
    process.env['BFF_PUBLIC_ORIGIN'] = '';
    expect(configuredPublicOrigin()).toBeNull();
  });

  it('refuses an invalid configured value rather than falling back', () => {
    process.env['BFF_PUBLIC_ORIGIN'] = 'mcm.example.test';
    delete process.env['TRUSTED_PROXY'];
    expect(() => publicOrigin(req('http://localhost:8082/x'))).toThrow(PublicOriginError);
  });
});

describe('the account-deletion callback', () => {
  it('is on the configured origin, not the http:// request behind the proxy', () => {
    process.env['BFF_PUBLIC_ORIGIN'] = 'https://mcm.example.test';
    process.env['TRUSTED_PROXY'] = 'true';
    expect(
      deletionCallbackUri(req('http://mcm.example.test/bff-api/account/delete-challenge')),
    ).toBe('https://mcm.example.test/bff-api/account/delete');
  });
});

/**
 * The guard: no route builds a URL it sends a browser or Keycloak back to from the request's own
 * origin or its Origin header. Each of those once looked right in dev and broke behind the proxy.
 * Reading a query string from `new URL(req.url)` is fine; taking `.origin` from it is not.
 */
describe('no route derives a callback origin from the request', () => {
  const APP = resolve(__dirname, '..', '..', '..');
  const ROOTS = ['src/app/bff-api', 'src/bff-server'].map((r) => join(APP, r));
  const PATTERNS = [
    /new URL\((req|request)\.url\)\.origin/,
    /new URL\([^)]*\)\.origin\}?\/(settings|bff-api|login)/,
    /headers\.get\(['"]origin['"]\)/,
  ];

  function files(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === 'unit-tests' ? [] : files(path);
      return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
    });
  }

  it('finds none outside public-origin.ts', () => {
    const offenders = ROOTS.flatMap(files)
      .filter((f) => !f.endsWith('public-origin.ts'))
      .flatMap((f) =>
        readFileSync(f, 'utf8')
          .split('\n')
          .map((line, i) => ({ line, at: `${relative(APP, f)}:${i + 1}` }))
          .filter(({ line }) => !line.trim().startsWith('*') && !line.trim().startsWith('//'))
          .filter(({ line }) => PATTERNS.some((p) => p.test(line)))
          .map(({ at, line }) => `${at}: ${line.trim()}`),
      );
    expect(offenders).toEqual([]);
  });
});
