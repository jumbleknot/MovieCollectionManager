# Research: Governed feature flags

Each entry records a decision, why it was made, and what else was considered. Facts about the current system were
read from the tree on 2026-12-22; anything still to confirm during implementation is marked **Verify**.

## What exists today

- `unleash-service` (Unleash 8.4.0, digest-pinned) and `unleash-postgres` run in `prod-observability`
  (`infrastructure-as-code/docker/observability/compose.prod.yaml`) and in the local observability compose, on
  `backend-network`. Neither publishes a port. Flag state was preserved across the Postgres 16 → 18 move (feature 081).
- `unleash-seed` creates three default-off flags: `mcm.agent.kill-switch`, `mcm.agent.frontier-escalation` and
  `mcm.agent.degrade`.
- Only the assistant reads flags: `agents/movie-assistant/src/flags.py` uses `UnleashClient` when `UNLEASH_URL` is set,
  otherwise `EnvFlags`, where only the kill switch has an env var, `AGENT_KILL_SWITCH`. The client token reaches
  `prod-movie-assistant` only; `prod-mcm-bff` deliberately does not have it (`openwiki/runbooks/prod-control-tower.md`).
- **Defect found**: `get_flag_provider(env)` builds a **new** `UnleashClient` and calls `initialize_client()` on **every**
  check: in `kill_switch.assistant_disabled`, `models.py` (frontier escalation) and `circuit_breaker.py` (degrade). Each
  call starts a fresh client, scheduler and fetch. When Unleash is slow, the initial fetch can delay the request. That
  breaks "nothing waits for the flag service" (FR-010) and leaks a polling thread per call. **Verify** the
  blocking behaviour of `initialize_client()` in unleashclient 7 against an unreachable URL in the integration tier.
  - **Measured 2026-12-23 (T003-a)**: with UnleashClient 7.0.1 and the constructor `src/flags.py` uses (`api_key`,
    `cache_directory`; 7.x has no `custom_headers`/`refresh_interval` and takes `mode=PollingOptions(interval=15)`),
    `initialize_client()` against a refused port returned after 2.35 s, and against a black-holed address after
    2.19 s. It never raised, `is_initialized` was `True`, and the first `is_enabled(..., fallback_function=...)` then
    answered the fallback in under 1 ms. So startup blocks about 2 s once. Today's construct-per-check therefore costs
    about 2 s **per flag check** while Unleash is down, which confirms the singleton decision (T026) and argues for
    creating the client at gateway start, off the request path.
- Prod and the CI runner share one host. Prod publishes only into 19000–19099 (tailnet-only); used today are 19002,
  19030, 19040 and 19099.

## R1 — Which flag service

**Decision**: Unleash, the existing `unleash-service`, for every part of MCM. One Unleash project (`default`), with the
`production` environment in prod and the `development` environment locally and in CI.

**Rationale**: it is already deployed, backed up as rebuildable, upgraded and known to operators. It has server SDKs for
all three languages that evaluate in process (no network per check), targeting by user id, gradual rollout with
stickiness, strategy variants, and an event log with actor and time. That covers FR-006 to FR-009 without building
anything.

**Alternatives**: flagd/OpenFeature with flags in git (a flag change would need a commit and a deploy, which defeats
FR-002). A home-grown Redis flag table (rebuilds targeting, stickiness and audit). GrowthBook or Flagsmith (a second
flag service beside one we already run).

## R2 — Evaluating flags in each part

**Decision**: in-process evaluation through each language's official server SDK, refreshing every **15 s**:

| Part | SDK | Placement |
|------|-----|-----------|
| BFF | `unleash-client` (Node) 6.x | one singleton in `src/bff-server/feature-flags.ts`, started with the server |
| mc-service | `unleash-api-client` 0.18 | adapter `src/adapters/feature_flags/`, behind an application-layer `FeatureFlags` trait; poll task spawned on Tokio at startup |
| assistant | `unleashclient` 7.x | module-level singleton in `src/flags.py`, created once at gateway start |

Each wrapper exposes `is_on(flag, context)` and `variant(flag, context)` and always passes the **generated declared
default** as the SDK fallback. SDK initialisation is never awaited on the request path. Until the first fetch succeeds,
and whenever Unleash is down, the SDK either serves its last cached toggles or, with no cache, the declared default.
Propagation is at most the refresh interval plus one request (well under FR-004's 1 minute).

**Verify**:

- whether `unleash-api-client` 0.18's HTTP feature can reuse mc-service's `reqwest` 0.12 with no default features
  (the comment in `backend/mc-service/Cargo.toml` explains why TLS features matter there);
- that it compiles under the musl build (gotcha: `mc-service-musl-openssl`).

The fallback if it does not compile cleanly is `unleash-yggdrasil` (the official evaluation engine), fed by a small
`reqwest` poller of `/api/client/features`.

- **Measured 2026-12-23 (T003-b)**: `unleash-api-client = { version = "0.18", default-features = false,
  features = ["reqwest"] }` compiles in mc-service with no lock change to `reqwest`: the `reqwest` feature reuses the
  `reqwest` 0.12.28 already in `Cargo.lock` and names no TLS feature (`reqwest-client` would add `default-tls`, and
  `reqwest-client-rustls` `rustls-tls`; neither is needed, for the reason in `backend/mc-service/Cargo.toml`). The
  lock gains the crate, `unleash-types`, `unleash-yggdrasil` (the official evaluation engine, so the evaluation is the
  one the fallback would have used) and their pure-Rust dependencies (`pest`, `murmur3`, `ipnetwork`, `dashmap`, …),
  plus `psm`/`stacker` (through `pest_stack_guard`), which the build log shows are not compiled. Under musl, the dependency layer of `backend/mc-service/Dockerfile` (the
  pinned `rust:alpine3.21` image, `musl-dev perl make`, vendored OpenSSL) built every dependency in release mode:
  `Finished release in 10m 54s`, exit 0. The `unleash-yggdrasil` + `reqwest` poller fallback is not needed. Decision
  unchanged.
- **Measured 2026-12-23 (T003-e)**: `unleash-client` 6.12.2 (released 2026-09-28; no install script; Node `>=20`)
  against a refused port (`http://127.0.0.1:9/api`):
  - `new Unleash({...})` returns in about 10 ms and starts fetching by itself (`disableAutoStart` defaults to false).
    Nothing needs awaiting: `start()` is the promise form, for callers who want to wait.
  - The first `isEnabled(name, context, fallback)` answered in under 1 ms (0.4 ms warm, 8.7 ms cold), with
    `isSynchronized()` false.
  - A flag the client does not know returns the fallback, both the function form
    (`isEnabled(name, ctx, () => x)`) and the value form. `getVariant(name, ctx, fallbackVariant)` returns the
    fallback variant (`feature_enabled: false`). So the declared default goes in as the fallback, with no other
    "unknown flag" check needed.
  - The fetch failure arrives as an `error` event about 3.2 s after construction. With no listener the SDK prints it to
    stderr and the process keeps running (measured: exit 0). So the adapter attaches `error` and `warn` listeners,
    which are its bridge to `@/bff-server/logger` (constitution: Third-Party Log Integration).
  - `bootstrap: { data | url }` and `bootstrapOverride` exist, but they are not needed: until the first fetch the
    declared default answers, which is FR-010's rule anyway. Decision unchanged.

**Alternatives**: the BFF evaluates every flag and forwards decisions to mc-service in a header. mc-service is also
called by `movie-mcp` on the assistant's behalf, so that header would be missing or spoofable on one path, and it
couples the services. Unleash Edge as a sidecar: one more service for no gain at this scale.

## R3 — Flags in the app

**Decision**: the app never contacts Unleash. A new BFF route, `GET /bff-api/feature-flags`, evaluates every flag
whose record lists `app` among its parts, for the session's user (or an anonymous context before sign-in). It returns
`{ flags: { "<name>": { on, variant? } } }`. The `use-feature-flags` hook fetches it on app load and after sign-in, and
holds it for the life of the screen, with no polling (FR-003 says "no later than next app load or sign-in"). If the
call fails, the hook uses the generated declared defaults (FR-011).

**Rationale**: the Client Auth Model and the BFF layer rule keep credentials and backend detail server-side. Unleash's
frontend API would put a token on the device and expose another endpoint publicly.

**Alternatives**: the Unleash Frontend API or Edge with a frontend token, rejected as above. Embedding flags in a
session payload such as `auth/user`: that couples flags to an auth route, and an anonymous user before sign-in could
not get them.

## R4 — The evaluation context and targeting

**Decision**: `userId` = the Keycloak `sub` (UUID) in every part: the BFF from the session, mc-service from the
validated JWT, the assistant from the subject token. No email or username is ever sent to Unleash (logging rule:
userId only).

- **Named user (FR-006)**: a `flexibleRollout` strategy at 100% with a constraint `userId IN [<uuid>]`.
- **Percentage (FR-007)**: `flexibleRollout` at N% with `stickiness: userId`. This is deterministic per user while N is
  unchanged.
- **Variants (FR-008)**: strategy variants on an experiment flag, with `stickiness: userId`. The PO picks a variant for
  themselves with a strategy constrained to their `userId` that carries a single fixed variant.

The same `userId` everywhere means a flag spanning several parts gives one user the same answer in each part.

## R5 — Operating flags and the audit trail (FR-002, FR-009)

**Decision**:

- Publish `unleash-service` on host port **19050** (reserved range, tailnet-only, like LangFuse 19030).
- The Product Owner gets a **personal Unleash account** with the Admin role and acts only under it. The default
  `admin` user's password is rotated and stored as a Komodo Variable, for break-glass use.
- Unleash's event log is the record of who changed what and when.

**Verify** (T003-d): the constitution's audit-log properties all hold for the Unleash event log:

- it is append-only;
- it is written in the same transaction as the change (synchronous delivery);
- MCM application code cannot write to it;
- it keeps at least 90 days.

If any of these fails, Unleash events are mirrored into the existing append-only `prod-audit` sink instead (an added
US1 task).

**Measured 2026-12-23 (T003-d)**, read from the server code in the pinned image
`unleashorg/unleash-server:8.4.0@sha256:f618b247…` (`/unleash/dist/lib`, not run). All four properties hold, so no
mirror task is added:

- **Append-only**: the events admin routes (`routes/admin-api/event.js`, `/events` and `/events/:featureName`) only
  read. `EventStore.delete` and `deleteAll` exist on the store interface but are called only from tests. No
  scheduled job deletes events: the 22 jobs in `features/scheduler/schedule-services.js` include
  `integrationEventsService.cleanUpEvents`, which prunes the separate `integration_events` table (webhook delivery
  logs), not `events`. One job, `eventService.setEventCreatedByUserId`, back-fills the `created_by_user_id` column
  where it is null. That is a system-only fill of a derived column, which leaves the recorded change and actor
  untouched.
- **Same transaction**: every flag-changing route (create, update and patch, enable and disable, strategy create,
  update and delete, archive and revive) runs through `transactionalFeatureToggleService.transactional(...)`, and the
  service calls `eventService.storeEvent` inside it (`features/feature-toggle/feature-toggle-controller.js`,
  `feature-toggle-service.js`).
- **Not writable by MCM code**: `unleash-postgres` publishes no port, and its credentials appear only in the Unleash
  services' environment (`unleash-service`, `unleash-seed`). No MCM part's code or configuration names it. Caveat:
  it shares the external `backend-network` with the application containers, so the isolation rests on the
  credentials rather than the network. A dedicated internal network for the Unleash pair would harden it, and is
  optional.
- **Retention ≥ 90 days**: Unleash 8.4 OSS has no event retention or cleanup job, so events are kept indefinitely.

**Rationale**: no port is published today, so operating a flag now means `docker exec` and curl with the admin token,
and changes are attributed to "admin-token". A personal login attributes each change to a person.

**Alternatives**: Keycloak SSO for Unleash, which is Enterprise-only. A Grafana panel over the Unleash DB, which is
read-only and so does not cover operating flags.

## R6 — Tokens and where they go

**Decision**:

- `UNLEASH_CLIENT_TOKEN` (the existing read-only client token, environment `production`) is added to `prod-mcm-bff`
  and `prod-mc-service`, which reverses the earlier "never `prod-mcm-bff`" choice for this purpose. It is
  configuration read only, and cannot change flags.
- A new **Viewer** user `flag-housekeeping`, with a personal access token stored in the Actions secret
  `UNLEASH_HOUSEKEEPING_TOKEN`, is used only by the daily workflow to read flag state and recent events.
- The admin token never leaves `prod-observability`.
- Compose uses optional `${VAR}`, never `${VAR:?}`, so a missing token means "declared defaults", not a failed deploy
  (precedent: SC-008 of feature 025).

## R7 — The flag record

**Decision**: one YAML file per flag at `feature-flags/<name>.yaml`, validated by `feature-flags/schema.json` (see
[contracts/flag-record.schema.json](contracts/flag-record.schema.json) and [data-model.md](data-model.md)). Names
follow `mcm.<area>.<slug>`. The three existing names keep their persisted Unleash keys.

**Rationale**: one file per flag means a cleanup PR deletes a file (FR-025), two PRs adding flags never conflict, and
the git history of one file is the flag's history. That history is what the extension rule needs.

**Alternatives**: one `feature-flags.yaml` listing every flag, a merge-conflict hotspot where a cleanup edits a shared
file. Records inside each spec folder: a flag outlives its spec's PR and can span parts.

## R8 — How code refers to a flag, and declared defaults

**Decision**: `scripts/generate-feature-flags.mjs` generates, for each part a record lists, a typed constant and its
declared default:

- `frontend/mcm-app/src/utils/feature-flags.generated.ts`
- `backend/mc-service/src/adapters/feature_flags/registry.rs`
- `agents/movie-assistant/src/flag_registry.py`

Generated files are checked in, with a header naming the generator. The gate regenerates them in memory and fails on
any drift. Code may refer to a flag **only** through its generated constant. A string literal matching
`mcm\.[a-z0-9-]+\.[a-z0-9-]+` outside generated files, records and test fixtures fails the gate. This makes "used in
code" detectable and makes a flag with no record unusable (FR-016, FR-020).

**Alternatives**: hand-written constants cross-checked by the gate. That works, but each part re-types the default,
the drift is the error, and the generator is about 150 lines.

## R9 — Both-state tests and no combinations (FR-022, FR-023)

**Decision**: each language has a test seam, an in-memory provider, that overrides **one** flag for one test:
`withFlag(FLAG, "on" | "off" | {variant})` in TS, `FeatureFlags::fixed(FLAG, state)` in Rust, and a
`fixed_flag(FLAG, state)` fixture in Python. Each seam refuses a second override in the same test. A test that sets a
flag carries a marker in its name: `[flag:<name>=on]` or `[flag:<name>=off]`. The gate scans test files and requires,
for every flag used in non-test code, at least one `=on` test and one `=off` test, in each part that uses it. It fails
on any test name with two flag markers.

**Rationale**: a static marker scan is fast, cannot be skipped by a test run that never happened, and needs no
coverage data. The runtime refusal in the seam catches a combination the scan cannot see.

**Alternatives**: deriving states from coverage traces, which is slow, language-specific and needs a test run in the
gate.

## R10 — Dates and extensions (FR-017, FR-018)

**Decision**: a record carries `created`, `removal` and, at most, one `extension: { from, reason }` (see the data
model). The gate checks:

- `removal ≤ created + 30` when there is no extension;
- with an extension: `extension.from` is the previous removal date, `removal ≤ extension.from + 30`,
  `removal ≤ created + 60`, and `reason` is non-empty;
- against the **base branch's** copy of the same record: `created` never changes, an extension never disappears, and a
  record that already had an extension never changes `removal` again (a second extension);
- for a newly added record, `created` is within 2 days of the **committer date of the commit that adds the file**
  (`git log --diff-filter=A`), so a back-dated or forward-dated creation is caught, while a PR left open for weeks
  does not start failing.

## R11 — The assistant's existing flags (FR-033)

**Decision**: records for all three, as **kill switches** (operational controls with no removal date):

- `mcm.agent.kill-switch`: the assistant is disabled when on.
- `mcm.agent.degrade`: forces the circuit breaker open.
- `mcm.agent.frontier-escalation`: an operational cost and quality control.

Each has the declared default `off`, today's value. `flags.py` becomes the singleton from R2 and reads its defaults
from `flag_registry.py`. `EnvFlags` and the `AGENT_KILL_SWITCH` variable are **retired**: with no Unleash, every flag
takes its declared default (FR-010). With the Unleash UI published (R5), switching the assistant off is a toggle, not
an env change and a redeploy. A doc-impact sweep for `AGENT_KILL_SWITCH` is required; it is named in
`docs/runbooks/agent-layer.md` and `agents/movie-assistant/README.md`, and in historical specs that are left as they are.

**Alternative**: keep `AGENT_KILL_SWITCH` as a local-dev override. That gives a second default path, which FR-010
forbids, so it is rejected.

## R12 — The overdue-flag check (FR-034, FR-035)

**Decision**: one rule in `check-feature-flags.mjs`, run in the **guardrails** workflow as a step of the required
`guardrails / naming` job, which already hosts the repository gates such as the Spec Kit override gate. It runs on
every PR and every push to `main`. The base ref is `origin/<base_ref>` on a PR and `github.event.before` on a push. Its result depends only on the records in the checked
tree and today's UTC date. For each release or experiment flag:

- `today ≤ removal`: nothing.
- `removal < today ≤ removal + 7`: a **warning**. The check passes, prints a `WARN overdue` line with the flag, its
  backlog item or decision issue (looked up by the record's name in the item title, read-only, best-effort), and how
  to clear it, and adds the same to the step summary.
- `today > removal + 7`: **failure**, with the same text, saying it is now blocking.

A PR that deletes the record (cleanup) or validly extends it (R10) changes the checked tree, so its own run passes.
The check does **not** call Unleash: whether the flag is fully on decides which **fix** is right (cleanup or decision),
not whether it is overdue.

**Rationale**: being a required context is what makes it block. A separate advisory context would turn PRs red during
the grace period anyway (AGENTS.md "mergeable is not green"), so the warning is a passing check with a visible message.

**When it may only warn, never fail**:

- **Dependency-update PRs.** A PR whose author is the dependency bot (`accounts.dependencyBot` in
  `.forgejo/dependency-automerge-policy.json`, `mcm-renovate`) **and** whose head branch matches `renovate/*` only
  warns, whether it merges automatically or by hand. The author is the trusted half: anyone can name a branch
  `renovate/…`, but only the bot's account authors as the bot. Both values come from the `pull_request` event
  (`github.event.pull_request.user.login`, `github.head_ref`) as the env vars `FLAG_GATE_PR_AUTHOR` and
  `FLAG_GATE_PR_HEAD`, and the bot login is read from the policy file, never hard-coded.
- **Pushes to `main`.** Blocking happens at the PR. A dependency update merged during the blocking period must not
  turn `main` red or hold up `cd-deploy`, so on a `push` event the rule warns only.

**Urgent fixes**: the path is to extend the overdue flag in a one-file PR, then merge the fix. A flag that has already
been extended cannot be extended again (FR-018), so for it the path is the cleanup or removal PR. The failure message
says which path applies.

## R13 — Testing the mechanism before any real flag exists

**Decision**: the namespace `mcm.test.*` is reserved for fixture flags. Their records live in
`scripts/__tests__/fixtures/feature-flags/` and in each part's test fixtures, never in `feature-flags/`. The generator
emits them only into test-support modules, and the gate rejects any `mcm.test.*` reference in non-test source. The
integration tiers create these flags in the local or CI Unleash through the admin API in setup, and delete them in
teardown. With them, the integration tiers prove on, off, named user, percentage stickiness, variants, an unreachable
Unleash, and the feature-unavailable response in the BFF, mc-service and the assistant, without a production flag.

Screen-level E2E (Playwright and Maestro) of a flagged feature arrives with the first real flag. That flag's both-state
rule then forces those tests to exist.

## R14 — Daily housekeeping and the weekly report (FR-024, FR-029 to FR-032)

**Decision**: a new workflow, `.forgejo/workflows/feature-flag-housekeeping.yml`, runs daily at **05:15 UTC**, a free
slot among the existing crons, and on dispatch. It runs `node scripts/feature-flag-housekeeping.mjs`, which:

1. loads the records on `main`, and reads production state and the last 7 days of events from
   `http://<prod-host>:19050/api/admin/…` with the Viewer token;
2. classifies each flag: `on-for-everyone` (a single enabled strategy at 100%, no constraints, environment enabled),
   `partial`, `off` or `absent`;
3. for each overdue release or experiment flag:
   - if it is `on-for-everyone`, ensures one open **cleanup item**;
   - otherwise, ensures one open **decision issue**, offering "set a new date" only when the record has no extension;
4. for each open decision issue labelled `flag-decision/remove`, ensures one **removal item**;
5. on Mondays (or with `--report`), rewrites the body of the one pinned issue titled `Feature flag report`.

Cleanup, removal and decision items are filed through `scripts/backlog.mjs`'s library functions, deduplicated by a
title marker `[flag:<name>]` plus a `feature-flag` label. They are **not** `bot-managed`, so `backlog.mjs ready` lists
them for engineers. Writes use the Forgejo per-run token, falling back to `CI_DIGEST_TOKEN` on 401 or 403, the pattern
`feature-merged.yml` uses. No model and no paid API.

**Measured 2026-12-23 (T003-c)**, against the local Unleash OSS 8.4.0 (`/api/admin/ui-config` reports
`oss: 8.4.0`), with a throwaway local Viewer user (root role 3) and a personal access token it minted through
`POST /api/admin/user/tokens` after signing in, then deleted:

| Path | Admin token | Viewer PAT |
|------|-------------|------------|
| `GET /api/admin/projects/default/features` (each flag, with `environments[].enabled`) | 200 | 200 |
| `GET /api/admin/projects/default/features/<name>` (per-environment `strategies`) | 200 | 200 |
| `GET /api/admin/projects/default/features/<name>/environments/production/strategies` | 200 | 200 |
| `GET /api/admin/search/events?limit=N` (`events[]`: `type`, `createdBy`, `createdAt`, `featureName`) | 200 | 200 |
| `GET /api/admin/search/features?project=IS:default` | 200 | 200 |
| `POST /api/admin/projects/default/features/<name>/environments/development/on` | 200 | **403** |

So a Viewer PAT reads everything housekeeping needs and cannot change a flag; housekeeping's token is a Viewer PAT.
The deprecated `GET /api/admin/events` still answers 200; use `search/events`. The local environments are
`development` and `production`. Decision unchanged.

If Unleash is unreachable, the run still files nothing wrong. It marks the production state "unknown", writes the
report with that state, and exits 1 so the failure is visible on the workflow. It never decides "cleanup" without
seeing the flag on for everyone.

**Alternatives**: a Grafana dashboard for the report, which the Scrum Master does not watch; the backlog is where both
roles already work. Running housekeeping inside the guardrails job, which would put a prod network call and a prod
token into PR CI.

## R15 — The flag question in specs and plans (FR-014, FR-015)

**Decision**:

- Project-owned overrides `.specify/templates/overrides/spec-template.md` and `plan-template.md` add a mandatory
  `## Feature Flag Decision` section (contract:
  [contracts/flag-decision-section.md](contracts/flag-decision-section.md)).
- The local edits to `.claude/skills/speckit-specify/SKILL.md` and `speckit-plan/SKILL.md` make each command ask the
  question and refuse to finish with it unanswered.
- Claude Desktop's `proposal-intake` skill follows the repository's own `speckit-specify` prompt and template from the
  clone, so the question reaches Desktop specs with no BELAY change. This confirms the spec's assumption.
- The gate fails a PR that adds a `specs/NNN-*/spec.md` or `plan.md` with NNN > 122 when the section is missing or
  unanswered.
- The overrides and skill edits are registered in `scripts/check-speckit-overrides.mjs` (its `LOCAL_EDITS` and
  override lists) and in the table in `docs/runbooks/spec-kit.md`, so a Spec Kit upgrade cannot silently drop them.

## R16 — "Temporarily unavailable" (FR-005)

**Decision**: a route or tool whose flag is off returns RFC 9457 Problem Details with
`type` ending in `/errors/feature-unavailable`. mc-service's error handler builds
`https://mc-service.example/errors/<error_type>`, and the BFF uses its own base with the same suffix, `status: 503`, `title: "Temporarily unavailable"` and no detail naming the flag
([contracts/feature-unavailable-problem.md](contracts/feature-unavailable-problem.md)). The BFF passes mc-service's
problem through unchanged. The app maps the **type**, not the status, to the plain message, via
`utils/feature-unavailable-message.ts` in the shared error path, so no generic error appears. The assistant returns its
existing graceful "unavailable" reply for a disabled tool or graph path.

**Alternative**: 404, which hides the route but collides with the app's not-found handling and would show the wrong
message.
