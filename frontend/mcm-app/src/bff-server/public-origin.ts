/**
 * The origin the outside world reaches this BFF at (item #1296; spec 087 FR-002 as revised).
 *
 * Every URL the server sends a browser or Keycloak BACK to (the backup-consent and account-deletion
 * callbacks, the consent completion redirect, the verification-email redirect) is built on this
 * origin, never on the origin of the request that happens to be in hand.
 *
 * WHY NOT THE REQUEST. In production Cloudflare terminates TLS and cloudflared reaches the BFF over
 * plain HTTP, so the request the route sees says `http://`. Feature 087 carried the public scheme
 * across by handing `expo-server` an absolute URL; `expo-server` 58.1.2 now drops the scheme and
 * host of an absolute URL and rebuilds it from the socket, which undid that fix in a patch release.
 * A configured origin depends on nothing the hosting layer does, and it also stops a forged `Host`
 * from shaping a redirect URI at all (Keycloak's registered-URI check was the only guard before).
 *
 * THE RULE:
 * - `BFF_PUBLIC_ORIGIN` set → that origin, whatever the scheme, `Host` or `X-Forwarded-*` say.
 *   Production sets it to `https://mcm.${BASE_DOMAIN}` in `bff/compose.prod.yaml`, the exact
 *   origin `prod-realm.json` registers the callbacks on.
 * - Unset behind a trusted proxy (`TRUSTED_PROXY=true`) → an error. `server.js` refuses to start in
 *   that state, so this is the second line, not the first: a callback built on the wrong origin is
 *   a broken sign-in round trip, never a working one.
 * - Unset with no proxy (dev, the E2E containers) → the request's origin. The same image serves the
 *   dev container on :8082 and the TLS proxy on :8443, and a fixed default would send the browser
 *   to a port with no BFF on it.
 *
 * `server.js` validates the same value at boot with the same rule (it cannot import this module:
 * it runs outside the Metro bundle). Keep the two in step; `tests/unit/bff-server-trust-proxy.test.ts`
 * boots the real `server.js` against both.
 */

export class PublicOriginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PublicOriginError';
  }
}

/** An absolute `http(s)` origin with nothing after it; returns it normalised (no trailing slash). */
export function parsePublicOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new PublicOriginError('BFF_PUBLIC_ORIGIN is not an absolute URL');
  }
  const bare =
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash;
  if (!bare) {
    throw new PublicOriginError(
      'BFF_PUBLIC_ORIGIN must be an http(s) origin only, such as https://mcm.example.com',
    );
  }
  return url.origin;
}

/** The configured public origin, or null when `BFF_PUBLIC_ORIGIN` is unset or empty. */
export function configuredPublicOrigin(): string | null {
  const raw = process.env.BFF_PUBLIC_ORIGIN;
  return raw ? parsePublicOrigin(raw) : null;
}

/** The origin to build a callback or redirect on, for a route handling `req`. */
export function publicOrigin(req: Request): string {
  const configured = configuredPublicOrigin();
  if (configured) return configured;
  if (process.env.TRUSTED_PROXY === 'true') {
    throw new PublicOriginError(
      'BFF_PUBLIC_ORIGIN is required behind a trusted proxy: the request origin is not the public one',
    );
  }
  return new URL(req.url).origin;
}

/**
 * The origin for the verification-email redirect (register, resend). Keycloak puts this link in
 * an email, so it runs in whatever browser opens the mail, not on this request's connection.
 *
 * Configured → that origin. Unset → the caller's `Origin` header, then the local default: the
 * dev-time behaviour from before item #1296, kept because a native client sends no `Origin` and
 * dev registers `http://localhost:8081/login?verified=true`. A native registration in production
 * used to fall through to that localhost default; with the origin configured it no longer can.
 */
export function verificationOrigin(req: Request): string {
  return configuredPublicOrigin() ?? req.headers.get('origin') ?? 'http://localhost:8081';
}
