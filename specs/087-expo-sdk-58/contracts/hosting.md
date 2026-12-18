# Contract: Hosting (PR A)

## The public origin (revised 2026-12-18, item #1296; supersedes the table below)

Callbacks no longer depend on the URL a route receives. `expo-server` 58.1.2 rebuilds that URL from the socket and drops
the scheme and host of an absolute `req.url`, so the first and third rows below stopped holding on a patch release (PR
#1288). What holds now:

| `TRUSTED_PROXY` | `BFF_PUBLIC_ORIGIN` | `server.js` | Origin of every callback and redirect a route builds |
|---|---|---|---|
| `true` | `https://mcm.example.test` | starts | `https://mcm.example.test`, whatever `Host`, the scheme or `X-Forwarded-*` say |
| `true` | unset | **exits non-zero** at boot | none |
| `true` or unset | not a bare `http(s)` origin (a path, query, fragment, credentials or another scheme) | **exits non-zero** at boot | none |
| unset | unset | starts | the request's own origin (dev, the E2E containers) |

The verification-email redirect (register, resend) uses the configured origin when set, and otherwise keeps its earlier
rule: the `Origin` header, then `http://localhost:8081`.

**Proof**: `bff-server-trust-proxy.test.ts` boots the real `server.js` for the boot rows. `public-origin.test.ts` pins the
origin rule, and its guard fails if any file under `src/app/bff-api` or `src/bff-server` takes `.origin` from the
request or reads its `Origin` header outside `public-origin.ts`.

## The URL a route receives (as of PR A; superseded above)

`server.js` is the only code that touches the adapter. For any request reaching the catch-all:

| `TRUSTED_PROXY` | `Host` | `X-Forwarded-Proto` | `X-Forwarded-Host` | URL a route receives |
|---|---|---|---|---|
| `true` | `mcm.example.test` | `https` | absent | `https://mcm.example.test/...` |
| `true` | `mcm.example.test` | absent | absent | `http://mcm.example.test/...` |
| `true` | `mcm.example.test` | `https` | `attacker.test` | `https://mcm.example.test/...` |
| unset | `mcm.example.test` | `https` | absent | `http://mcm.example.test/...` |

The path and query string arrive intact. A malformed percent-encoded path is still answered 400 before the handler, as
`bff-server-adapter.test.ts` pins today.

**Proof**: `bff-server-trust-proxy.test.ts`, through the real `expo-server` adapter, with no stub on this path. Removing
the fix must turn the first and third rows red.

## Fixture build

`tests/unit/fixtures/real-adapter-build/` is a minimal `dist/server`:

- `_expo/routes.json`, with `htmlRoutes: []`, `notFoundRoutes: []` and one API route.
- One function file for that route, returning `Response.json({ url: request.url })`.

It holds no app code. If an SDK changes the manifest shape, this test fails, which is the intended prompt.

## Runtime image

- `expo-server` is a direct dependency and a prune root, and `@expo/server` appears in no manifest, prune root or stub.
- A missing root fails the image build.
- `pnpm nx docker-build mcm-app` succeeds with `--check-bundle` clean, and the built image serves the web E2E suite.

## Healthcheck

Each BFF service in `compose.yaml` (two) and `compose.prod.yaml` (one) probes both surfaces:

| Pages | API routes | Result |
|---|---|---|
| 200 | 200 | healthy |
| **404** | **200** | **unhealthy** |
| 200 | failing | unhealthy |

**Guard**: `bff-healthcheck-pages.guard.test.mjs` parses both compose files, finds every service running the BFF image, and
requires a page path and a `/bff-api/` path in its test. It fails if it finds no such services, so it cannot pass by
reading the wrong file. A synthetic compose document with only an API probe must fail, as its lasting proof (FR-010).

**Runtime proof, once**: a copy of `dist` with `htmlRoutes` emptied, run in the real image. Bind mounts can arrive empty in
this sandbox, so use `docker create`, `docker cp`, then `docker start`. Quoted in `tasks.md`.
