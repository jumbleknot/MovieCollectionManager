---
type: Gotcha
title: Expo Router server export and agent-transport traps
description: Four related runtime traps in the Expo/React Native app's server-side hosting and agent transport — the exported server bundle's missing import.meta.url registry, the express 5 catch-all and static-serving behaviours in server.js, the configured BFF_PUBLIC_ORIGIN that callbacks are built on behind the TLS-terminating proxy (server.js refuses to start without it there, after expo-server 58.1.2 undid the earlier absolute-URL rewrite), and the CopilotKit React Native streaming-fetch path that bypasses the axios token-refresh interceptor — plus the Jest environment override that silently broke both hosting suites.
resource: frontend/mcm-app/server.js
resource-sha256: 7e3ecb05aec772ba2835ba2952667f13c60b0b76bb2f559c84abe84dd44ffab9
tags: [expo-router, react-native, copilotkit, express, transport, jest, frontend]
generated: { by: "openwiki/0.7.1", at: "2026-10-25T18:33:06.357Z" }
timestamp: 2026-12-25T01:05:49.403Z
---

# Expo Router server export and agent-transport traps

`frontend/mcm-app/server.js` is the BFF's production entrypoint and the seam this page is about: a
small CommonJS Express adapter that `require`s `expo-server/adapter/express`, hands the exported
`dist/server` bundle to `createRequestHandler({ build: DIST_SERVER })`, and serves `dist/client` as
static assets. It runs *outside* the Metro bundle, so it cannot import anything from `src/` — every
trap below follows from that boundary. (The same boundary is why, since feature 123, it calls its own
`GET /bff-api/health` once over loopback after `listen`: the flag-token check lives in the bundle.)

Feature 087 moved this file off the unmaintained `@expo/server` package: `expo-server` is now a
direct dependency of the package (`~58.0.6`, pinned to the version `expo-router` already resolves)
and one of the two required prune roots the BFF image's dependency closure is walked from
(`STATIC_ROOTS = ['express', 'expo-server']`), and `@expo/server` appears in no manifest, prune root
or test stub. The adapter option `mode` is gone with it — the constructor now takes
`{ build, isDevelopment? }`. Any surviving mention of `@expo/server` is history, and reading
it as the current package name will send you to the wrong source.

Four traps live here, discovered the hard way (a hang, a silent 404 regression, a Keycloak
`redirect_uri` refusal, and a silent auth failure on the agent route) and each with a narrow,
load-bearing fix that looks removable if you don't know why it is there: the exported bundle's
missing `import.meta.url` registry, the express 5 behaviours that changed under the hosting layer,
the public origin behind the TLS-terminating proxy (now a configured `BFF_PUBLIC_ORIGIN` that
`server.js` requires at boot, after a patch release undid the earlier absolute-URL rewrite), and the CopilotKit React Native streaming-fetch path that
bypasses the app's axios token-refresh interceptor, so the agent run's 401 recovery had to be
reimplemented at the `fetch` level. A fifth, harness-shaped one sits alongside them: both suites
that boot this file in a child process must not carry a `@jest-environment node` override, because
that is what made them fail under Jest 30.4 rather than anything in `server.js`.

## `import.meta.url` crashes the exported server bundle

Metro rewrites `import.meta.url` in bundled dependencies to
`globalThis.__ExpoImportMetaRegistry.url`. The Metro *dev* server populates that registry
automatically; the exported `expo-server` runtime used in the Docker/production build does not.
Any bundled dependency that internally calls `createRequire(import.meta.url)` — this has bitten
`@copilotkit/runtime`'s lazily-required adapter on the `/bff-api/agent/run` path — crashes with
`TypeError: Cannot read properties of undefined (reading 'url')`, and the request simply hangs.

`frontend/mcm-app/server.js` pre-seeds `globalThis.__ExpoImportMetaRegistry = { url:
pathToFileURL(__filename).href }` before `createRequestHandler` loads the bundle. Metro uses one
shared registry object for every module, so pointing it at the server module itself is enough for
`createRequire` to resolve correctly against the deployed `node_modules`.

- **Do not remove this without understanding why it's there** — it looks like dead defensive code
  until a dependency that uses `import.meta.url` is bundled in, at which point removing it
  reintroduces a silent hang (not an obvious error) on a specific agent route in production only.

- **The throw is invisible to the route's own error handling.** It happens asynchronously inside
  the streaming `respond` pipeline, so the `/bff-api/agent/run` handler's `try`/`catch` never sees
  it — the client just hangs, with no 500 and no log line pointing at the cause. That is why
  "the agent route never answers, in the container only" is the symptom to pattern-match, not an
  ordinary server error.

- **The dependency is named as a bare string, which is a second, build-time consequence of the
  same mechanism.** Because `@copilotkit/runtime` reaches its provider adapters through
  `createRequire(globalThis.__ExpoImportMetaRegistry.url)`, a static closure walk cannot see the
  string. The BFF image build compensates with a bundle check that re-derives those specifiers
  from the freshly exported `dist/server` and fails if one is not accounted for — see
  [BFF](../projects/bff.md) for the image shape this sits in.

- **The `if (!globalThis.__ExpoImportMetaRegistry)` guard is intentional.** If a future
  `expo-server` version populates the registry itself, this becomes a harmless no-op rather than
  clobbering the real value.

## express 5 hosting traps in the same `server.js`

The express 4 → 5 major bump (path-to-regexp v8, serve-static 2, router 2) changed exactly the
behaviours `server.js` depends on, and none of the three is visible from the code alone — each
reads like a stylistic choice rather than a compatibility fix.

- **The catch-all must be the named, braced `'/{*splat}'`, not `'*'`.** path-to-regexp v8 rejects a
  bare wildcard at BOOT: `app.all('*', …)` throws `Missing parameter name at index 1: *` while the
  routes are being registered, so the process never reaches `app.listen` and the container will not
  start. The wildcard is therefore NAMED, and the braces make it optional so `/` itself still
  matches the Expo handler.

- **`app.all` rather than `app.use` is load-bearing, and so is the route form.** A route decodes its
  params, so a malformed percent-encoded path (`/bff-api/%E0%A4%A`) is answered `400` by express
  before the Expo handler ever sees it; a `app.use` mount would forward the raw path through. The
  same registration forwards every method (GET/POST/PUT/DELETE/PATCH) and the raw query string —
  bracket syntax included — which is what the `/bff-api/*` API surface and the SSR pages both need
  from one catch-all. The suite's raw `node:http` client is deliberate here: `fetch` would normalise
  the malformed path before it reached the server.

- **serve-static 2 changed the `dotfiles` default, and the fix is two `express.static` instances.**
  `expo export` writes every asset a dependency ships — the Outfit brand fonts, expo-router's icons,
  45 files — under `dist/client/assets/node_modules/.pnpm/…`, which is a DOT-DIRECTORY. express 4
  (serve-static 1) ignored only a path whose LAST segment is a dotfile and served files inside
  dot-directories; express 5 (serve-static 2) ignores both, which silently 404s all 45 assets. So
  `server.js` selects between a default (`ignore`) instance and an `allow` one on the last DECODED
  segment of the request path — decoded, because `/%2Eenv` must count as a dotfile (send decodes
  before it checks), and an undecodable path falls to the strict instance, which rejects it exactly
  as express 4 did. The regression is silent in the worst way: the page still renders, just in the
  fallback font.

- **`tests/unit/bff-server-adapter.test.ts` is the pin for all three, and one of only two suites
  below the web E2E tier that exercise this layer at all** (the web E2E run targets the dev-container
  BFF, which *is* the real `server.js`). It copies the real `server.js` and `web-security-headers.js`
  into a temp directory next to a fixture `dist/client`, then boots it in a child process with only
  `expo-server/adapter/express` replaced by a `node -r` preload
  (`tests/unit/fixtures/expo-adapter-stub.cjs`) whose stub handler echoes what express delivered to
  it. That stub is the right tool here and the wrong tool for the scheme trap below: it asserts the
  express layer *in front of* the handler, and it once also echoed an origin it computed itself,
  which is how a green suite hid a production refusal (see the scheme section).
  `tests/unit/bff-server-trust-proxy.test.ts` boots the same real `server.js` but against the REAL
  adapter — no stub at all. express itself resolves from the package's own `node_modules` via
  `NODE_PATH`, so the version under test is the declared one. The unit tier imports TS modules and
  the integration tier calls route handlers, and both bypass `server.js` — which is why the font
  case needs this test. No
  other test would catch it either: `tests/e2e/web/font-fallback.spec.ts` aborts every font request
  on purpose and asserts the app still renders on the system fallback, so it passes whether or not
  the real fonts are servable.

- **A SIGUSR2 handler exists only when `NODE_V8_COVERAGE` is set** (feature 114). CI's dev BFF runs
  with that variable so the integration tier can count lines it drives through the container, and
  V8 writes coverage only at a clean exit, which a stopped container never reaches — so `server.js`
  flushes on SIGUSR2 with `v8.takeCoverage()` and keeps serving. In production nothing registers
  it, and Node's default for SIGUSR2 is to terminate: never send that signal to a production BFF.
  Pinned by `tests/unit/bff-server-coverage-flush.test.ts`, which boots the real `server.js` both
  ways.

- **The same suite is also the pin for the header middleware**, which is the one place those three
  response classes are proven equal: two `app.use` layers above the static mount and the catch-all
  stamp the `X-BFF-Source` request-path marker (from the `BFF_SOURCE` env var, so E2E can prove the
  answer came from this container and not from Metro) plus `X-Frame-Options`, `X-Content-Type-Options`
  and `Referrer-Policy` on every response — the SSR page, a static asset, a `/bff-api` route and even
  a `400` rejection — while the web CSP is path-scoped to non-`/bff-api` requests so the API keeps its
  strict `default-src 'none'` handler CSP as the only CSP present, and `X-Powered-By` is disabled at
  boot so it is never sent. The assertions run against the fixture Keycloak origin injected through
  `EXPO_PUBLIC_KEYCLOAK_URL`, so the CSP's `connect-src` is proven to come from env rather than being
  hard-coded.

- **Neither suite may carry a `@jest-environment node` docblock, and the reason is invisible from
  either file.** Since Jest 30.4, `resetModules()` calls `clearMocksOnScope(global)`, which reads
  every enumerable global; Expo installs `fetch`, `structuredClone`, `URL` and friends as getters
  that `require()` their implementation on first read, and Jest refuses that require outside a test.
  `jest-expo`'s environment (a `jest-environment-node` subclass) patches `clearMocksOnScope` to skip
  accessor properties, so the override was what broke them: both suites failed with `You are trying
  to require a file outside of the scope of the test code`, `Tests: 0 total`, and an empty probe
  failed identically — a confusing error that points at Expo rather than at the docblock. They need
  only Node built-ins and a child process, so the preset's environment serves them; feature 087
  removed the override and left a note in each file so it is not added back. `globalsCleanup: off`
  does not help — that is a different mechanism.

## The public-origin trap in the same `server.js`

This one is a *hosting* trap that lives in the same file, not an express 5 regression. Behind the
TLS-terminating proxy, the URL a route receives says `http://`, so any callback built on it is
wrong in production. It has been "fixed" twice, and the first fix was undone by a patch release
of the hosting layer, which is the lesson worth keeping.

```mermaid
flowchart TD
    Boot["server.js boots"] --> Gate{"TRUSTED_PROXY is true?"}
    Gate -->|yes| Need{"BFF_PUBLIC_ORIGIN a bare http(s) origin?"}
    Need -->|no| Exit["exit non-zero - the deploy fails its probe and rolls back"]
    Need -->|yes| Run["serve"]
    Gate -->|no| Run
    Run --> Route["a route builds a callback or redirect"]
    Route --> Origin["publicOrigin(req) - the configured origin, else the request origin (dev only)"]
```

*Since item #1296 no callback depends on the URL the hosting layer hands a route.*

- **What it cost in production: an unregistered `http://` redirect_uri.** TLS terminates at the edge
  proxy (Cloudflare) and a tunnel reaches this process over plain HTTP. The routes that derived an
  OAuth callback from `new URL(req.url).origin` (the backup consent callback and the
  account-deletion re-authentication callback, feature 076) sent Keycloak an `http://` redirect_uri,
  which it refused with `Invalid parameter: redirect_uri` (measured in production 2026-10-25, item
  843). Only production could show it: `prod-realm.json` registers the callbacks only as
  `https://mcm.${BASE_DOMAIN}/…`, while the dev and CI realms also carry `http://localhost:8081` and
  `:8082` variants, and the secure target (`https://localhost:8443`) is HTTPS at the edge anyway.
  That is why the boot rule is pinned by a unit suite that boots the real `server.js`, not by the
  web E2E run. The measured record is
  [spec 083 T010](../../specs/083-backup-consent-session-isolation/tasks.md#t010--the-bff-must-see-the-public-scheme-behind-the-tls-terminating-proxy-item-843-added-2026-10-25).

- **The first fix lived inside the hosting layer, and a patch release removed it.** Feature 087
  (research R1) set `trust proxy` and handed `expo-server` an absolute `req.url` built from
  `req.protocol`, because the adapter builds each request URL from `socket.encrypted` and the `Host`
  header and offers no other hook. `expo-server` 58.1.2 changed `createRequestUrl` to keep only the
  path and query of an absolute `req.url`, so the scheme fell back to `http` behind the tunnel. The
  real-adapter suite caught it on the 2026-12-18 lockfile refresh (PR #1288), before anything
  merged. Treat any fix that depends on what the adapter does with its input as one release away
  from being undone.

- **The fix now: a configured origin (`BFF_PUBLIC_ORIGIN`).** `src/bff-server/public-origin.ts`
  gives every route one rule: the configured origin when set, whatever the scheme, `Host` or
  `X-Forwarded-*` say; an error if unset behind a trusted proxy; the request's own origin otherwise
  (dev and the E2E containers, where one image serves :8082 and :8443 and a fixed default would
  point at a port with no BFF). The consent callback and its completion redirect, the deletion
  callback and the verification-email redirect (register, resend) all go through it. Production
  sets `BFF_PUBLIC_ORIGIN: "https://mcm.${BASE_DOMAIN}"` in `bff/compose.prod.yaml`, from the
  same Komodo variable that builds the registered URIs, so no new operator step exists. A forged
  `Host` no longer shapes any redirect URI; before, Keycloak's registered-URI check was the only
  guard.

- **`server.js` refuses to start behind the proxy without it.** With `TRUSTED_PROXY=true`, a missing
  `BFF_PUBLIC_ORIGIN`, or any value that is not a bare `http(s)` origin (a path, query, fragment,
  credentials, another scheme), exits non-zero at boot. That turns a forgotten setting into a failed
  deploy probe and a rollback, rather than sign-in round trips that cannot finish. The check
  duplicates `parsePublicOrigin`, because `server.js` runs outside the Metro bundle and cannot
  import it; keep the two in step. The absolute-URL rewrite and `app.set('trust proxy', 1)` are
  gone: nothing in `server.js` reads `req.protocol` any more.

- **`TRUSTED_PROXY` still means two things, and both read the same flag.** Inside the bundle it is
  the rate-limit client-identity flag (feature 009, finding #4): `extractClientIp` takes the
  right-most `X-Forwarded-For` hop, see [BFF](../projects/bff.md). In `server.js` it now means
  "a public origin is required". It defaults to `false` (`src/config/env.ts`); only production sets
  it.

- **A guard keeps the request out of callback origins.** `public-origin.test.ts` fails if any
  non-test file under `src/app/bff-api` or `src/bff-server` takes `.origin` from the request URL or
  reads its `Origin` header outside `public-origin.ts`. Reading a query string from
  `new URL(req.url)` stays fine.

- **A stand-in that mirrors the production logic can hide the very defect it guards.** Until feature
  087 the scheme was "pinned" by a suite against a stub that computed and echoed the origin itself,
  so it tested the stub's belief about the adapter: green throughout, while production refused the
  callback. Feature 087 moved the assertion onto the real adapter, which is exactly what caught
  58.1.2. Treat any harness that re-implements the thing it is checking as unpinned.

- **Pinned by `tests/unit/bff-server-trust-proxy.test.ts`, which boots the real `server.js`** against
  `fixtures/real-adapter-build/` (a minimal `_expo/routes.json` and one API route returning
  `Response.json({ url: request.url })`). Behind the proxy: no origin, and four invalid ones, each
  exit non-zero; a valid one starts and routes. Without the proxy: it starts with no origin, a
  client-supplied `X-Forwarded-Proto` changes nothing, and an invalid origin still refuses. If an SDK
  changes the manifest shape the fixture stops loading and the suite fails: that is the intended
  prompt, not flakiness. The decision is [spec 087 research R16](../../specs/087-expo-sdk-58/research.md);
  the rows are in [the hosting contract](../../specs/087-expo-sdk-58/contracts/hosting.md).

## CopilotKit's RN streaming-fetch bypasses the axios refresh interceptor

The agent chat's client-side network layer normally goes through an axios instance whose response
interceptor turns a 401 into a silent refresh plus one retry (`utils/api-client.ts` →
`utils/token-refresh`). But CopilotKit's React Native runtime issues its `/bff-api/agent/run`
request through its own streaming-fetch polyfill (built on `XMLHttpRequest`), which never passes
through that interceptor. Cookie auth still works — RN's `XMLHttpRequest` defaults
`withCredentials` to `true`, so the credential cookie rides along automatically — but a 401 on the
run route has no interceptor to catch it, which is why this recovery has to live at the `fetch`
level.

What that 401 *means* changed with feature 085, and the change is worth stating because the
surrounding comments did not all follow it. The member's tokens are now held by the BFF inside the
session, so `requireAuth` renews a nearly expired access token on the very request that needs it: an
access-token expiry mid-session no longer reaches the client at all, and the only cookie the client
holds is the opaque `mcm_session_id` (`mcm_access_token` / `mcm_refresh_token` are retired, never
read, and only ever cleared). A `/run` 401 now means the session or its identity was refused — in
practice a refused run-scoped subject-token mint, `401 AGENT_IDENTITY_REJECTED`. The wrapper answers
it the way it always has: `silentRefresh()` (`POST /bff-api/auth/refresh`, which renews the
server-held tokens and re-sets only the session cookie) and one retry; if that still fails, the
member is sent to sign in.

`frontend/mcm-app/src/utils/agent-fetch-refresh.ts` wraps `globalThis.fetch` (installed by the
assistant polyfill loader, the very first import in `app/_layout.tsx` — on native
`assistant-polyfills.native.ts`, after the crypto/streaming polyfills; on web
`assistant-polyfills.ts`, which installs only the wrapper — and before CopilotKit issues any run) to
detect a 401 on the agent run route specifically, call `silentRefresh()`, and retry the run once. The
401 retry is immediate; the 250 ms settle delay applies only to a *thrown* transport error.

```mermaid
flowchart TD
    Call["wrapped fetch(input, init)"] --> IsAgent{"URL contains /bff-api/agent/run?"}
    IsAgent -->|no| Plain["baseFetch once, errors propagate unchanged"]
    IsAgent -->|yes| Attempt["baseFetch"]
    Attempt -->|throws| Drop["wait RUN_RETRY_DELAY_MS, retry exactly once"]
    Attempt -->|401| Refresh["silentRefresh()"]
    Attempt -->|503 or any other status| Pass["return the response unchanged"]
    Refresh -->|refreshed| Retry["retry exactly once"]
    Refresh -->|not refreshed| Original["return the original 401"]
```

*The two bounded recoveries in `createRefreshingFetch` — a status-code path and a thrown-transport
path — both scoped to the agent route and both capped at one retry. A 503, the identity provider
being unreachable, is deliberately neither of them.*

- **The cookie is carried by RN's *default* behavior, not an explicit flag.** CopilotKit's polyfill
  itself does not set `init.credentials`; if a future React Native or CopilotKit upgrade changes
  that default, the cookie stops riding along automatically and this breaks silently — there is no
  compile-time or type-level signal that would catch it. The Android E2E flow is the intended
  regression net for this.

- **A 503 must not refresh, and that is a pinned behavior rather than an oversight.** The BFF's
  refusal vocabulary distinguishes the two: `401 AGENT_IDENTITY_REJECTED` (Keycloak rejected the
  member's credential — renew once, then sign in) versus a retryable `503
  AGENT_IDENTITY_UNAVAILABLE` (Keycloak unreachable or erroring, including a misconfigured exchange
  client's `403 access_denied`). An outage is not a reason to touch the member's session, so the
  wrapper passes a 503 straight through. The unit suite carries the mutation test for it: making the
  wrapper refresh on 503 turns that case red.

- **The member-facing half of the refusal lives in a different module.** CopilotKit reports a
  refused `/run` through its `onError` subscription — never as a rejected promise — and for a
  non-2xx response the error's message *is* the response body, so the BFF's `code` decides the text.
  `src/components/agent/assistant-run-failure.ts` maps the session-ending codes
  (`AGENT_IDENTITY_REJECTED`, `REFRESH_FAILED`, `SESSION_NOT_FOUND`, `SESSION_EXPIRED`,
  `SESSION_IDLE_TIMEOUT`, `SESSION_ABSOLUTE_TIMEOUT`, `UNAUTHORIZED`) to "Your session has expired.
  Please sign in again." and the retryable set (`AGENT_IDENTITY_UNAVAILABLE`, `KEYCLOAK_UNAVAILABLE`,
  `SESSION_RENEWAL_PENDING`) to "The assistant is temporarily unavailable. Please try again.",
  falling back to a generic message that names no internals. Before 085 a failed turn showed the
  member nothing at all.

- **Install order matters.** The refresh wrapper must be installed after the streaming-fetch
  polyfill but before any CopilotKit run — `assistant-polyfills.native.ts` is structured specifically
  to guarantee that ordering (crypto, then the polyfills, then the wrapper); don't reorder its
  `require()` calls. (`app/_layout.tsx`'s comment still points at `assistant-polyfills.ts`, which since
  feature 077 is the web variant.)

- **A *second*, distinct recovery lives in the same wrapper: the transport-drop retry.** A dropped
  connection mid-stream (a reset adb-reverse tunnel; server-side it surfaces as `Cannot pipe to a
  closed or destroyed stream`) rejects RN's XHR streaming polyfill as a **thrown** fetch error, not
  a 4xx. Without handling it the run silently produces no `render_selection` /
  `render_disambiguation` tool call and the dock panel never renders. `createRefreshingFetch` catches
  a throw on the agent route only, waits `RUN_RETRY_DELAY_MS` (250 ms) for the tunnel to
  re-establish, and retries **exactly once**. The retry is justified in the source comment by a
  dropped connection aborting the upstream gateway turn through the adapter's `AbortController`,
  making the cut turn idempotent-on-failure — but treat that justification as asserted rather than
  measured. Feature 087's research sharpens why: the express entry does **not** pass the abort
  `signal` that the plain `http` entry does (measured from the installed source), so the abort the
  adapter constructs never reaches the express response pipeline, and the new `respond` also guards
  `writableEnded` / `destroyed` — so whether this failure still surfaces in the same shape is an open
  reading to take from current counts rather than assume. What is not open is the bound: one retry,
  in code and in tests. Non-agent throws propagate unchanged, and a real 4xx returns a `Response`
  (never throws), so it is never retried. This is the one behavior on this page whose trigger is a
  *thrown* error rather than a status code — do not "simplify" it into the 401 branch.

- **Neither recovery loops.** A still-401 response after a successful refresh is returned as-is
  (one retry maximum), a failed refresh returns the original 401 with no retry, and a second
  consecutive throw is propagated. `createRefreshingFetch` is a pure factory taking an injected
  `baseFetch` + `refresh`, so both paths are unit-tested without any global in
  `src/utils/unit-tests/agent-fetch-refresh.test.ts`.

- **The client-side orchestration of the 401 → refresh → retry is still not proven end to end over
  a real refused run.** What *has* been proven is the server half of the chain, and it has been
  re-scoped by feature 085: `tests/e2e/web/agent-session-refresh.spec.ts` no longer drops an access
  cookie (there is none). It ages the session's **server-held** access token to expired in the dev
  BFF's Redis store through `tests/e2e/web/setup/bff-session-store.ts` — the expiry times sit in
  clear beside the sealed tokens precisely so a test can do this without the encryption key — and
  then asserts the renewal is *transparent*: the protected route still answers `200` with no 401 and
  no token cookie set, the expiry moved forward, and `POST /bff-api/auth/refresh` (the client's
  fallback) succeeds on the session cookie alone and re-sets only `mcm_session_id`. The client-side
  orchestration over a real refused run, and the RN-default cookie delivery, still rest on the
  Android harness.

- **The web and native loaders are deliberately split, and the split is load-bearing for bundle
  size.** `assistant-polyfills.ts` (the default/web variant) installs *only* the refresh wrapper —
  on web the crypto/streaming globals are native. `assistant-polyfills.native.ts` loads the
  CopilotKit crypto and streaming polyfills and *then* the wrapper. Static `require`s meant the
  polyfill libraries landed in the entry chunk for every web user even though they could never
  execute there, so the platform boundary is where they are dropped. See
  [Expo/React Native app](../projects/expo-app.md) for the surrounding app shape.

See [Expo/React Native app](../projects/expo-app.md) for the broader client-side app shape
this hosting/transport layer sits in, [BFF](../projects/bff.md) for the server-side surface
`server.js` serves, and [AI Agents layer architecture](../architecture/agent-layer.md) for the
call chain the agent transport feeds. This page is about the *build and transport* surfaces;
for the router-shape gotcha (`collections/[collectionId]/` as a directory route rather than a file
route) see [Directory-based collection routing in Expo Router](expo-router-collection-routing.md),
and for the auth chain the cookie on this transport ultimately satisfies see
[Authentication and authorization chain](../invariants/auth-chain.md). The harnesses the
verification split above rests on are described in the
[E2E testing runbook](../../docs/runbooks/e2e-testing.md).
