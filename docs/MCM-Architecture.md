# MovieCollectionManager (MCM)

Browse and manage your movie collection from a web browser or mobile app

## Purpose

- MCM is a multi-user application where each user can own multiple movie collections
- Manage information about your movie collections
- Add movies to a collection and specify details about the movie such as media formats, movie metadata, personal rating, and links to movie databases such as IMDB and TMDB for additional information
- View and search your collections
- Maintain a wishlist of movies you would like to upgrade or add to a collection

## Future Roadmap

- Web search for where to buy movies on wish list
- Update NFO files
- Scrape media format metadata from digital movie files (via ffprobe or ffmpeg)
- Scrape movie metadata from TMDB to create NFO files

## Architecture Description

### Core Components

#### Universal Frontend App and Backend Service

- `mcm-app` is the core Frontend App where users view and manage movie collections they have access to
- `mc-service` is the core Backend Service that implements all movie collection domain models and executes core movie collection logic
- `mc-service` stores movie collection data on a mongodb server named `mc-service-store-mongo` (`mc-db`) in a single mongodb database named `mc_db` with shared collections across all users
  - The `movie_collections` shared collection stores identifiers along with Access Control Lists (ACLs) for all movie collections
  - The `movies` shared collection stores data about the movies in the collections
- `mcm-app`'s BFF runs **per-user collection backups** (feature 073): scheduled and on-demand copies of a user's collections to S3-compatible or WebDAV storage the *user* owns, with keep-last-N retention and a restore that only ever creates new collections. The scheduler ticks in-process in the BFF (disabled when `BACKUP_TICK_SECRET` is unset); every read and restore write goes through `mc-service` as the user, so DAC applies unchanged, and an unattended run acts on a Keycloak offline token the user consented to. Destination secrets are AES-256-GCM-sealed under their own key (`BACKUP_CREDENTIAL_ENC_KEY`, separate from `AGENT_CONFIG_ENC_KEY`) in the BFF-owned store — see [runbooks/backups.md](runbooks/backups.md)
- This software is dependent on Keycloak, an external IAM service
  - This software expects Keycloak to be set up with a client named `movie-collection-manager` in a realm named `grumpyrobot`
  - This software expects Keycloak to have the following client roles: `mc-admin`, `mc-user`
  - Users are able to register themselves with Keycloak and are defaulted to `mc-user` client role in Keycloak

#### AI Agents Layer Components (AG-UI-Native)

The AI Agents layer is added per the constitution's *AI Agents Development Principles* using the AG-UI-native approach. It is additive — `mc-service` and the existing `mcm-app` screens are unchanged.

- `movie-assistant` is the Python LangGraph orchestration project (supervisor + specialist agents) that helps users manage collections conversationally (e.g., find and add movies, organise collections, build wishlists, enrich metadata).
- `movie-mcp` is an MCP Tool Server that wraps the existing `mc-service` REST API; it carries the user's JWT so `mc-service` applies its existing RBAC and DAC unchanged.
- `web-api-mcp` is an MCP Tool Server for outbound movie-metadata lookups (e.g., TMDB/IMDB); outbound-only, no internal network access.
- `agent-db` is a dedicated PostgreSQL instance holding LangGraph checkpoints (conversation threads), logically isolated from `mc-db`.
- `mcm-bff` is extended to act as a **secure proxy** that hosts the **CopilotKit runtime library bridge** (`CopilotRuntime` + the AG-UI `HttpAgent` from `@ag-ui/client` → the AG-UI-native gateway). The `@copilotkit/react-native` client speaks the CopilotKit-runtime protocol rather than raw AG-UI, so the bridge adapts the two protocols using the framework's standard vendored adapter (`ExperimentalEmptyAdapter` — **no LLM call, no orchestration in the BFF**). (The binding must be the AG-UI `HttpAgent`, **not** `LangGraphHttpAgent` — the latter speaks the LangGraph Platform REST protocol and 404s against an AG-UI-native gateway.) This is not the bespoke, hand-rolled per-event translation the constitution prohibits: the gateway still emits AG-UI natively and the BFF authors no event-shape transformation logic.
- `mcm-app` adds CopilotKit (`@copilotkit/react-native`) so the same universal Expo codebase renders the conversational UI, generative UI, and agent-driven UI actions on both web and mobile.

**Monorepo locations** (per the constitution's directory layout): `movie-assistant` → `/agents/movie-assistant/` (one LangGraph orchestration project); `movie-mcp` → `/mcp-servers/movie-mcp/`; `web-api-mcp` → `/mcp-servers/web-api-mcp/`. `agent-db` and the agent services run in the `mcm` Compose stack (`infrastructure-as-code/docker/stacks/mcm.compose.yaml`) under the `agents` / `agents-metro` profiles, declared in their component compose files; the repo-root `compose.yaml` was retired to a pointer by feature 020.

### Data Classification

The data in this application is classified as internal.

### Access Control

#### Role-Based Access Control (RBAC)

- The `mcm-app` protected screens must require JWT token authentication and validate membership in one of the following client roles: `mc-admin`, `mc-user`
The `mc-service` API endpoints must require JWT token authentication and validate membership in one of the following client roles: `mc-admin`, `mc-user`
- `mc-admin` allows full administrator access to all capabilities in `mcm-app` and `mc-service`
- `mc-user` allows normal user access to `mcm-app` and `mc-service` including: create movie collection, view owned movie collection, update owned movie collection, delete owned movie collection

#### Discretionary Access Control (DAC)

Each movie collection has an owner (defaulted to the user who created the movie collection) and can have 0 or more contributors, and 0 or more viewers.  The owner of a movie collection decides who can access it and what permissions they have by granting or revoking either contributor or viewer rights.  The security logic must be implemented in `mc-service` based on the ACLs in the `movie_collections` mongodb shared collection.

- `mc-owner`: the movie collection owner has full rights to the owned movie collection including view, update, delete, grant permissions to another user, and revoke permissions from another user
- `mc-contributor`: a movie collection contributor has been granted rights by the owner and is able to view and update the movie collection
- `mc-viewer`: a movie collection viewer has been granted rights by the owner and is able to view the movie collection

## mc-service Architecture

`mc-service` is a Rust/Axum microservice that implements all movie collection domain logic. It follows **Clean Architecture** with strict 4-layer separation — outer layers may import from inner layers; inner layers must never import from outer layers.

| Layer | Directory | Responsibility |
|-------|-----------|----------------|
| **Domain** | `backend/mc-service/src/domain/` | Entities (`Collection`, `Movie`), value objects, domain errors, `Specification<T>` pattern for business rule validation |
| **Application** | `backend/mc-service/src/application/` | CQRS command/query handlers, DTOs, repository trait interfaces (ports) |
| **Adapters** | `backend/mc-service/src/adapters/mongodb/` | MongoDB implementations of repository traits, BSON ↔ domain mapping (DAOs) |
| **API** | `backend/mc-service/src/api/` | Axum handlers, middleware (auth, logging, error), router assembly, `AppState` |

### Key Design Decisions

- **CQRS without a mediator**: State-changing operations are command handlers; reads are query handlers. Handlers live in `application/commands/` and `application/queries/`. There is no mediator crate in the request path: `router::build()` constructs one handler per operation over `Arc<dyn Trait>` repositories, packs them into `AppState`, and Axum handlers call the matching handler's `handle()` directly. (The constitution still names `medi-rs` as the mediator library; that divergence is tracked as a backlog item.)
- **Repository pattern**: `application/ports/` defines trait interfaces (`CollectionRepository`, `MovieRepository`). `adapters/mongodb/` provides the implementations. Handlers depend only on the trait, never on the concrete adapter — enabling unit testing with `mockall`.
- **Specification pattern**: `domain/specifications/spec.rs` defines a generic `Specification<T>` trait (`is_satisfied_by(&T) -> bool`) with `AndSpec`, `OrSpec`, `NotSpec` combinators. Domain validation uses composed specifications, not ad-hoc `if` chains.
- **Centralized auth via layer**: `KeycloakAuthLayer<Role>` is applied as a tower layer on the `protected` sub-router. All `/api/v1/` routes are automatically protected — individual handlers never perform auth checks.
- **JWT validation**: `axum-keycloak-auth` runs OIDC discovery and fetches Keycloak's JWKS in a background task at startup, then validates every JWT locally — no per-request Keycloak round-trip. The service does not wait for that discovery: with Keycloak unreachable it starts and serves, and rejects every protected request with 401.
- **Cursor-based pagination**: Movie list uses compound keyset pagination that follows the displayed sort order (the last item's sort value, `year` as the secondary key for the title sort, and `_id` as the tiebreaker), not offset/skip. The `cursor` query param is an opaque base64-encoded payload, valid only for the `sortBy`/`sortDir` it was minted under. Batch size: 50.
- **RFC 9457 Problem Details**: All error responses use `application/problem+json`. The catch-all error handler in `src/api/middleware/error_handler.rs` maps domain errors to Problem Details.
- **MongoDB collation uniqueness**: Collection name uniqueness (per owner) and movie uniqueness (per collection) are enforced at the index level with `{ locale: "en", strength: 2 }` collation — case-insensitive without a derived lowercase field.
- **ownerId denormalization + DAC enforcement**: `movie_collections` stores both `ownerId` (fast ownership filter) and `acl: [{ userId, role }]`. **Per-collection DAC is enforced** (feature 011): every movie operation authorizes against the parent collection's ACL via a shared `authorize_collection_access` check in the Application-Layer handlers, using the role hierarchy `owner ⊇ contributor ⊇ viewer` (writes require contributor, reads require viewer); an unauthorized or missing collection returns `404` (no existence leak), and `movie.ownerId` is always stamped as the collection owner. What remains future is **granting/revoking** contributor/viewer entries (UI + endpoints): today the ACL is seeded only with `{ userId: ownerId, role: "owner" }`, so the seam is exercised but non-owner roles are added only in tests until the grant/revoke feature lands.
- **Atomic cascade delete**: `collection_repository.rs::delete()` removes a collection and all its movies inside a single MongoDB multi-document transaction. Ownership is verified first (`delete_one` filtered by `{ _id, ownerId }`); a zero match aborts before any movie is touched. This requires a **replica-set-enabled MongoDB** (a single-member replica set suffices).
- **Observability endpoints**: The router exposes unauthenticated `/health` (liveness probe) and `/metrics` (Prometheus scrape endpoint via `metrics-exporter-prometheus`) outside the `protected` sub-router.

### MongoDB Collections

mc-service owns its own MongoDB instance, `mc-db` (container `mc-service-store-mongo`; the BFF has a **separate** instance, `mcm-bff-db`, container `mcm-bff-store-mongo` — see [Per-User Agent Config Store](#per-user-agent-config-store-mcm-bff-db-bff-owned); no cross-boundary DB access, per constitution §Decoupling).

| Collection | Purpose |
|------------|---------|
| `movie_collections` | Stores collection metadata: `ownerId`, `name`, `description`, `isDefault`, `acl`, timestamps |
| `movies` | Stores movie records: `collectionId`, `ownerId` (denormalized), full movie metadata |

Indexes enforce uniqueness via collation (`strength: 2` for case-insensitive matching without extra fields).

mc-db runs as a **single-member replica set** (`mongod --replSet rs0`) so that the cascade-delete transaction works; the `rs-init` service initialises the set automatically on first start. mc-service connects with `directConnection=true` to bypass replica-set member discovery.

## AI Agents Layer (AG-UI-Native)

The agent layer follows the constitution's *AI Agents Development Principles*. The defining choice is **AG-UI-native interaction**: the LangGraph orchestration runtime emits AG-UI events natively, and `mcm-bff` is a thin **secure proxy** rather than a hand-rolled event-translation chokepoint. The `@copilotkit/react-native` client speaks the CopilotKit-runtime protocol, so the BFF hosts the **CopilotKit runtime library bridge** (`CopilotRuntime` + the AG-UI `HttpAgent` from `@ag-ui/client`, `ExperimentalEmptyAdapter`) that adapts the CopilotKit-runtime protocol to the gateway's native AG-UI stream — a vendored standard adapter, with no LLM inference or orchestration in the BFF. (Use the AG-UI `HttpAgent`, not `LangGraphHttpAgent`, which speaks the LangGraph Platform protocol and 404s against an AG-UI-native gateway.) Python is the language for `movie-assistant` and the MCP servers; `mc-service` remains Rust.

### Call Chain and Security Boundary

The user's identity flows end to end and the BFF stays the only OAuth2 client:

```
mcm-app (CopilotKit) → mcm-bff (secure proxy; supplies an ephemeral subject token per run/resume)
  → agent-gateway → supervisor → specialist agent (curator/organizer) → shared MCP client
  → [RFC 8693 token exchange → downscoped, aud=mc-service, short-TTL JWT]
  → movie-mcp → mc-service (validates JWT, applies RBAC + DAC) → mc-db
```

- The **specialist agents decide *what*; code decides *how*.** Domain tool calls are **code-orchestrated, not free-form LLM tool-calling**: a node's LLM only *extracts / plans* (typed, schema-validated) and *phrases* replies — deterministic code then drives the MCP tools, attaching idempotency keys and routing every write through the HITL `approval_gate`. This keeps the domain flows deterministic (and golden-gateable) and prevents the model from selecting or forging tool calls. The agents run as in-process nodes inside the Agent Gateway (a FastAPI app hosting the LangGraph graph over AG-UI) and reach MCP tools through the gateway's single **shared, in-process MCP client** (with per-agent allowlists). There is no network call *back* to the gateway, and agents do not each open their own MCP transports; the shared client owns the connections to the MCP server containers. The `supervisor` only routes (it calls no domain tools). (Generative-UI `render_*` / `request_import_file` and UI-action `navigate_*` / `prefill_*` / `download_export` calls are client-rendered — LLM-emitted for the conversational nodes and code-emitted by the deterministic import/export workflows; only domain/`mc-service` tools are code-orchestrated.)
- Agents never call `mc-service` directly — only through MCP tools carrying a **downscoped, audience-bound user token obtained by OAuth2 Token Exchange** (see *Token Custody & Propagation* below), so the existing `mc-owner`/`mc-contributor`/`mc-viewer` DAC and `mc-admin`/`mc-user` RBAC are enforced unchanged.
- The Agent Gateway and `agent-db` are private-network only; the client never reaches them.
- `mcm-bff` keeps token custody (opaque `HttpOnly` cookie), supplies the per-run subject token, sanitises readable UI state, authorises agent-driven UI actions against the user's roles, and maps `userId → threadId`. For feature 014 it also bridges an uploaded import file into the run (multipart `agent/import-upload` → transient single-use store → `X-Import-File` header) and streams the ownership-scoped, single-use export download (`agent/export-download`).
- **The Control Tower (LangFuse + OpenTelemetry/Grafana observability, OpenSearch audit, OPA + Unleash) is config-gated and additive (SC-005).** Every piece is **no-op when unconfigured** and falls back to a safe in-code default: OPA token-exchange/UI-action authz falls back to the in-code allowlist when `OPA_URL` is unset; Unleash flags fall back to env flags (kill-switch, frontier-escalation, degrade); the observability + policy services are opt-in (`--profile observability`); and the OpenSearch append-only audit sink is **config-deployable on its own `--profile audit`** (the audit always logs, and additionally writes to OpenSearch only when `OPENSEARCH_URL` is set). So the agent layer runs in dev without the Control Tower, and each control is enabled by configuration in the environments that need it.
- **Komodo Variables are the production operator-secret store** ([ADR-0001](decisions/ADR-0001-prod-secrets-management.md)). Shared *infrastructure* secrets — among them the gateway's Keycloak OAuth client secret (`AGENT_GATEWAY_CLIENT_SECRET`, RFC 8693 token exchange) and the BFF master encryption key (`AGENT_CONFIG_ENC_KEY`) — live in Komodo's masked variable store and are injected at deploy into each stack's gitignored `.env.prod` (`infrastructure-as-code/komodo/stacks.toml`). **No** user, model-provider, or TMDB credential is ever stored there: those are per-user and never shared (see [PRD-Vault.md](proposals/PRD-Vault.md) §3.3). HashiCorp Vault is deployed in production **dormant** (the `prod-vault` stack — uninitialized and sealed, feature 025) and is not a secret source for any core stack. The gateway keeps an optional, fail-open Vault reader (`agents/movie-assistant/src/secrets.py`) that is active only when `VAULT_ADDR` + `VAULT_TOKEN` are set; they are unset in production, so every agent secret resolves from the Komodo-injected environment. Locally, a dev-mode Vault ships in the `auth` stack under `--profile vault` for exercising that reader only.

### Token Custody & Propagation for Agent Runs

Identity is propagated by **OAuth2 Token Exchange (RFC 8693)** — the agent never receives or forwards the user's full session token to a backend. This preserves least-privilege and **decouples token lifetime from how long a run (or HITL pause) lasts**.

- **The BFF stays the sole token custodian.** On each run **invocation and each HITL resume** — both of which originate from an authenticated BFF request — the BFF supplies the Agent Gateway a **short-lived subject token** representing the user, passed as an **ephemeral, non-checkpointed run value**. Raw tokens (subject *or* exchanged) are **never** written to checkpointed agent state (`agent-db`), traces, or logs.
- **The member's own session tokens are server-held too (feature 085).** The access and refresh
  tokens Keycloak issues at sign-in never reach the client. They are sealed beside the Redis session
  (AES-256-GCM with `AGENT_CONFIG_ENC_KEY`, bound to the session id and its owner) and renewed by the
  BFF itself, at most once per session at a time, behind a short Redis lock. The client holds
  exactly one credential, the opaque `mcm_session_id` cookie. A bearer credential presented to the
  BFF is refused in every environment. The subject token below is minted from that server-held
  access token.
- **A refused subject-token mint fails closed (feature 085, item #844).** When Keycloak rejects the
  member's token at the BFF's exchange, the run or resume is refused with
  `401 AGENT_IDENTITY_REJECTED`: the client renews once, then sends the member to sign in.
  - **Measured:** Keycloak 26.5 answers `400 invalid_request "Invalid token"`, not the RFC's
    `invalid_token`.
  - When Keycloak is unreachable or errors, the turn is refused with a retryable
    `503 AGENT_IDENTITY_UNAVAILABLE`.
  - The gateway is never called identity-less.
- **Exchange happens at tool-call time.** When a specialist agent calls a tool, the gateway's shared MCP client exchanges the subject token at Keycloak for a **downscoped, audience-bound (`aud=mc-service`), short-TTL** access token, attached as `Authorization: Bearer` to the MCP server, which forwards it unchanged to the backend. OPA authorises the exchange ("may this agent act for this user against this audience?").
- **Robust across long HITL pauses (the reason for this design).** A paused run holds **no token** — only the checkpointed graph state plus the non-sensitive `userId`/`threadId`. A token need only remain valid for an **active run segment** (the initial turn, or a single resume), never the pause. Because every resume is an authenticated BFF request, the BFF always supplies a fresh subject token on resume — so pause length is irrelevant. If the user's session has lapsed by approval time, they re-authenticate at the BFF first.
- **Keycloak / gateway configuration.** The Agent Gateway is a confidential OAuth2 client permitted to perform token exchange in the `grumpyrobot` realm; exchanged tokens are short-TTL and audience-scoped; no token is persisted to disk, and any in-memory cache is keyed by `(user, audience, sha256(subject token))` and bounded by the token's TTL. Never key it by `user` alone: the gateway reads `sub` from the subject token without verifying its signature, and a cache hit skips OPA and the exchange, so a `sub`-only key would hand a cached token to any JWT naming that user (spec 094).
- **Subject token = a dedicated run-scoped delegation token, not the user's session token.** At handoff the BFF performs its own token exchange to mint a **run-scoped, audience-narrowed** delegation token (short TTL, carrying an agent-origin marker) and hands *that* to the gateway — never the user's full session access token. This keeps the most-exposed component (the model-driven gateway) holding only a minimized credential, decouples the handoff token's lifetime from the user's session, and gives `mc-service`/OPA a distinct "agent-originated" signal for the HITL-write policy. The gateway still re-exchanges per tool call to bind each token to a single backend audience (`aud=mc-service`). *(Rationale: Keycloak 26.5 standard token exchange downscopes via the `audience` filter, requires confidential requester clients, and has no impersonation — which is why downscoping, not impersonation, is the mechanism.)*
- **TTL guidance.** A "run segment" (handoff → completion or HITL pause) is bounded by model + tool latency, **not** by the run's wall-clock. Size the **subject-token TTL** to the p99 *active segment* with a hard ceiling (≈2–5 min) — a segment exceeding it fails closed and the BFF re-supplies a fresh token on resume; never lengthen it to span a pause. Keep the **exchanged-token TTL** as short as practical (≤60 s), set on the `mc-service` audience client (Keycloak governs exchanged-token lifespan via client/realm settings, not a per-request parameter); the in-memory `(user, audience, subject-token digest)` cache may reuse it within a single segment's burst of calls, bounded by that TTL. Exact second-values are deployment config, finalized in the agent feature's plan.

### Per-User Agent Config Store (`mcm-bff-db`, BFF-owned)

The assistant is **opt-in, bring-your-own-credentials**: each user supplies their own model provider (Ollama base URL **or** Anthropic key) and TMDB key, which the BFF stores **AES-256-GCM-encrypted at rest** (per-blob AAD-bound to `userId:field`) and decrypts only transiently, per run, in memory. These never appear in reads, logs, traces, checkpoints, or the gateway beyond the single run that uses them.

Custody of these credentials is a **BFF responsibility** (the BFF-Layer principle: "securely store sensitive information like API keys"), so the store is **BFF-owned and physically separate** from mc-service's `mc-db` — the BFF never opens a connection to a backend service's database (constitution §Decoupling). It mirrors the BFF's already-separate Redis cache.

| Instance | Owner | Collection | Purpose |
|---|---|---|---|
| `mcm-bff-db` | BFF | `user_agent_config` | Per-user assistant config (`_id = userId`): enabled flag, provider, Ollama base URL, **encrypted** Anthropic/TMDB credentials (`*Enc`), personal cost limit, `updatedAt` |

`mcm-bff-db` is a **plain standalone `mongod`** (no replica set, no `directConnection`) — the BFF store does single-document upserts only, so it needs neither (unlike `mc-db`, whose replica set exists for mc-service's cascade-delete transaction). The BFF connects via `MONGO_URL` (`mcm-bff-store-mongo:27017` in-container / `localhost:27018` from host), never mc-service's `MC_DB_URL`. The AES-256-GCM master key (`AGENT_CONFIG_ENC_KEY`) is held separately — injected into the BFF's environment (from Komodo Variables in production, from the file `scripts/gen-dev-env.mjs` generates in dev) — never alongside the data.

### Three Agent-UI Capabilities (MCM examples)

| Capability | Mechanism (AG-UI) | MCM example |
|---|---|---|
| Agent controls UI | Frontend action (allowlisted) | "Open the add-movie form for *Dune*" → pre-fills the add-movie form on the current collection |
| Agent reads/shares UI state | Sanitised structural snapshot | Knows the user is viewing collection `X` so "add this to my wishlist" resolves the target without asking |
| Agent renders generative UI | `useRenderTool` → RN component | `render_movie_card`, `render_collection_summary`, `render_wishlist` rendered inline in chat |

Generative-UI components are ordinary `mcm-app` Components-Layer components reused inline in the conversation. No React Server Components or `streamUI` are used, so rendering is identical on web and mobile.

### Orchestration (LangGraph Supervisor)

| Node | Role |
|------|------|
| `supervisor` | Classifies intent (the single model-driven routing decision) and routes to a specialist node or a degrade/decline responder |
| `curator` | Finds + enriches movie metadata via `web-api-mcp`; emits a preview card (enrich) or proposes an addition (add) |
| `organizer` | Changes existing collections/wishlists via `movie-mcp` — move/remove/update/tag (writes are HITL-gated, chunked into batches); resolves an op's title exact→substring and disambiguates several partial matches with buttons |
| `navigator` | Resolves an in-app navigation target and dispatches a UI-action (open a collection/movie, or the add form) |
| `query` | Read-only **count / list** questions about the user's own collections |
| `search` | Unified **find / look-up / open** workflow for a movie — incl. existence checks ("do I have X") — owned search + web fallback + disambiguation |
| `import_collection` | Imports movies from an uploaded spreadsheet (CSV/`.xlsx`) — parses the file via `spreadsheet-mcp`, resolves tab→collection / column-mapping / article-insensitive dedup in pure code, disambiguates ambiguous tabs with buttons, and routes batched additions through `approval_gate` (idempotent; never blanks an existing field) |
| `export_collection` | Builds a multi-tab `.xlsx` of the user's selected collections (all if unspecified) via `spreadsheet-mcp` and emits a `download_export` UI-action (read-only — no write gate) |
| `approval_gate` | HITL checkpoint for any write/delete to a collection; applies on approved resume |
| `decline` / `degrade` / `disabled` | Out-of-domain decline, graceful-degradation, and kill-switch responders |

Tools fall into three categories with fixed naming so the BFF routes results without inspecting orchestration internals: MCP tools (`get_collection`, `add_movie`, `parse_spreadsheet`, `build_workbook`, …), generative-UI tools (`render_*`, `request_import_file`), and UI-action tools (`navigate_*`, `prefill_*`, `download_export`). Any write to `mc-service` (add/update/delete movie or collection) routes through `approval_gate` and is recorded in the audit log; write tool calls carry an idempotency key.

### Intent Routing & Deterministic Workflows

**Design principle — one LLM decision routes; the workflows are deterministic.** The `supervisor`'s `classify_intent` (the model) picks an intent label; everything downstream is **code-orchestrated** — the LLM is used only for narrow, golden-gated extraction/phrasing where unavoidable, never to select tools or forge write payloads. This is why the golden-replay regression gate only needs to pin a handful of LLM touchpoints.

**Intent → node** (`supervisor._INTENT_TO_NODE`):

| Intent | Node | Triggered by (examples) |
|--------|------|-------------------------|
| `add` | `curator` → `organizer` → `approval_gate` | "add Coherence (2013) to my Sci-Fi collection" |
| `enrich` | `curator` | "tell me about Inception", "who directed Dune" |
| `organize` | `organizer` → `approval_gate` | "mark X as owned", "move/remove X", "add the tag classic to X" |
| `navigate` | `navigator` | "open my Favorites collection", "open the add-movie form" |
| `query` | `query` | "how many movies do I have", "what's in my Sci-Fi", "list my movies" (aggregate count/list) |
| `search` | `search` | "find/show/look up/open X", "do I have X", "is X in my collection" (locate one film) |
| `import` | `import_collection` → `approval_gate` | "import movies", "import my collection from this spreadsheet" |
| `export` | `export_collection` | "export my collections", "download my movies as a spreadsheet" |
| `out_of_domain` | `decline` | anything not about movies/collections |
| `degraded` / `disabled` | `degrade` / `disabled` | provider failure / kill-switch (set at the supervisor, not classified) |

**The deterministic workflows** (pure-code state machines / orchestration; the LLM touchpoint, if any, is noted):

| Workflow | Node(s) + state | Determinism boundary |
|----------|-----------------|----------------------|
| **Search** | `search` (`search_stage`: `""→awaiting_pick`); one movie-mcp `search_collections` read covers every collection (112) | LLM = only the `search` intent label; preferred-collection resolution, grouping (preferred → default → A–Z), disambiguation, web fallback, and picks are all pure code |
| **Add disambiguation** | `curator` (`add_stage`: `awaiting_pick` / `awaiting_collection`) | LLM = entity extraction + phrasing; the pick (`resolve_option`: year/title/ordinal/index) and target resolution are pure code |
| **Organize batch-approval** | `organizer` + `approval_gate` (`pending_batches`) | LLM = a typed `plan` (`plan_operations`); code resolves titles→movies (exact `(title,year)` → article-insensitive substring; a partial title matching several owned movies on a single-op request disambiguates with buttons via `organize_stage`/`resolve_option`, pure code), chunks into ≤50-item batches, drives a sequential HITL approval loop, and re-validates against drift on apply (missing → skipped, never guessed) |
| **Query resolution** | `query` | LLM = one extraction (`{collection_ref, filter}`); the count/list decision + filter mapping are pure code; read-only (never reaches the gate). Locating a specific film ("do I have X") is the **search** node's job |
| **Import** | `import_collection` + `approval_gate` (`import_stage`: `"" → awaiting_import_choice`; `pending_proposal`/`pending_batches`) | **No LLM** — `spreadsheet-mcp` parses the file; tab→collection match, column mapping, article-insensitive dedup, and disambiguation picks (`resolve_import_pick`) are all pure code; additions are chunked into HITL-approved batches, applied idempotently, and never blank an existing field |
| **Export** | `export_collection` | **No LLM** — pure-code collection selection (explicit ids → those, else all), reads every movie page, shapes pure `build_workbook` tabs, and emits the `download_export` UI-action; read-only (never reaches the gate) |
| **Navigate resolution** | `navigator` | **No LLM** — pure-code target resolution (named → current-screen → cross-collection movie), then dispatches the allowlisted `navigate_*` / `prefill_*` UI-actions; ambiguous/unfound → clarify |
| **HITL approval** | `approval_gate` | Deterministic interrupt → approve/reject → apply-on-resume, with a fresh run-scoped subject token minted per resume |
| **Supervisor continuation/escape** | `supervisor` (reads `add_stage` / `search_stage` / `organize_stage`) | Pure-code: keeps an in-progress add/search/organize flow alive across button-tap turns; escapes to a new action only when a reply is a genuine new command (e.g. a reply that `resolve_option`-matches an offered result stays in the workflow rather than re-routing) |

**LLM touchpoints (everything else is pure code, all golden-gated):** `classify_intent` (supervisor), curator entity-extraction + reply phrasing, `plan_operations` (organize), and `extract_query` (query). *(Import and export add no LLM touchpoint — they are fully code-orchestrated once the supervisor assigns the `import`/`export` intent.)*

### MCP Servers

| MCP Server | Wraps / Purpose | Identity |
|------------|-----------------|----------|
| `movie-mcp` | Thin wrapper over `mc-service` REST API (`/api/v1/...`) | Propagates the user's JWT |
| `web-api-mcp` | Outbound movie-metadata lookups (TMDB/IMDB), HTTP fetch | Outbound only; no internal network access |
| `spreadsheet-mcp` | File processing only — parses an uploaded CSV/`.xlsx` (`parse_spreadsheet`) and builds an export `.xlsx` (`build_workbook`) over a transient, single-use Redis handle | Token-free; no backend or internal-network access |

## Architecture Diagrams

### Container Diagram (no AI Agents Layer)

```mermaid
---
config:
  layout: elk
  theme: base
  themeVariables:
    primaryColor: '#cfe2f3'
    primaryTextColor: '#000000'
    primaryBorderColor: '#4a6a88'
    lineColor: '#0000ff'
    secondaryColor: '#85e2e2'
    edgeLabelBackground: '#ffffff'
    tertiaryTextColor: '#000000'
  look: neo
  htmlLabels: false
---
graph LR
  classDef style_background fill:#ECEFF1,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub1 fill:#C9F1F2,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub2 fill:#64B5C1,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub3 fill:#F29F5A,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub4 fill:#E2D7B0,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_node fill:#cfe2f3,stroke:#4a6a88,stroke-width:2px,color:#000000;

  subgraph c4_container_diagram["`**MCM Container Diagram - No Agentic Layer**`"]
    mcm_user["`**MCM User**<br/>Accesses MCM via web browser and mobile device`"]
    
    subgraph software_ecosystem["`**Software Ecosystem**`"]
        subgraph frontend["`**Frontend Apps**`"]
            subgraph mcm_app["`**MCM App**`"]
                subgraph mcm_client["`**MCM Client**`"]
                    mcm_web["`**Web App**<br/>*React Native Expo Client - Web*<br/>Handles web-based UI rendering and interactions`"]
                    mcm_mobile["`**Mobile App**<br/>*React Native Expo Client - Mobile*<br/>Handles mobile UI rendering and interactions`"]
                end
                subgraph mcm_bff["`**MCM BFF**`"]
                    mcm_bff_api["`**MCM BFF API**<br/>*React Native Expo Router API Routes in Node.js Docker Container*<br/>A thin, secure layer that must encapsulate server-side API routes using the Backend for Frontend pattern`"]
                    mcm_bff_cache[("`**MCM BFF Cache**<br/>*Redis in-memory database in Docker Container*<br/>Caches session state for MCM BFF`")]
                end
            end
        end
        
        subgraph backend["`**Backend Services**`"]
            subgraph mc_service["`**Movie Collection Service**`"]
                mc_service_api["`**Movie Collection Service API**<br/>*Rust + Axum Microservice in Docker Container*<br/>Handles Movie Collection Service use cases and logic`"]
                mc_service_db[("`**Movie Collection Service Database**<br/>*MongoDB Database in Docker Container*<br/>Stores Movie Collection Service data`")]
            end
        end
    end
    
    keycloak["`**Identity and Access Management (IAM)**<br/>*Keycloak*<br/>Manages user identities, authentication, SSO, and permissions`"]
    
    mcm_user -->|Uses| mcm_web
    mcm_user -->|Uses| mcm_mobile
    
    mcm_web -->|Calls REST| mcm_bff_api
    mcm_mobile -->|Calls REST| mcm_bff_api
    
    mcm_bff_api -->|Reads/Writes NoSQL| mcm_bff_cache
    
    mcm_bff_api -->|Routes to REST| mc_service_api
    
    mc_service_api -->|Reads/Writes NoSQL| mc_service_db
    
    mcm_bff_api -->|Authenticates REST| keycloak
    mc_service_api -->|Validates token REST| keycloak
  end

  class c4_container_diagram style_background;
  class software_ecosystem style_sub1;
  class frontend,backend style_sub2;
  class mcm_app,mc_service style_sub3;
  class mcm_client,mcm_bff style_sub4;
  class mcm_user,mcm_web,mcm_mobile,mcm_bff_api,mcm_bff_cache,mc_service_api,mc_service_db,keycloak style_node;

  linkStyle default stroke:blue,color:black;
```

### Container Diagram (with AI Agents Layer)

The Agent Gateway is a **single container/process**: the supervisor graph (supervisor + specialist agents + HITL gate) and the shared MCP client are components **inside** it. The specialist agents decide and call tools; the boundary-crossing MCP calls to the `movie-mcp` / `web-api-mcp` / `spreadsheet-mcp` containers are carried by the gateway's shared MCP client (writes pass through the HITL gate first). Showing *which* agent calls *which* tool is strictly a C4 component-level detail, included here for clarity within the gateway boundary.

```mermaid
---
config:
  layout: elk
  theme: base
  themeVariables:
    primaryColor: '#cfe2f3'
    primaryTextColor: '#000000'
    primaryBorderColor: '#4a6a88'
    lineColor: '#0000ff'
    secondaryColor: '#85e2e2'
    edgeLabelBackground: '#ffffff'
    tertiaryTextColor: '#000000'
  look: neo
  htmlLabels: false
---
graph LR
  classDef style_background fill:#ECEFF1,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub1 fill:#C9F1F2,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub2 fill:#64B5C1,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub3 fill:#F29F5A,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_sub4 fill:#E2D7B0,stroke:#28282B,stroke-width:4px,color:#000000;
  classDef style_node fill:#cfe2f3,stroke:#4a6a88,stroke-width:2px,color:#000000;

  subgraph c4_container_diagram["`**MCM Container Diagram - With Agentic Layer**`"]
    mcm_user["`**MCM User**<br/>Accesses MCM via web browser and mobile device`"]
    
    subgraph software_ecosystem["`**Software Ecosystem**`"]
        subgraph frontend["`**Frontend Apps**`"]
            subgraph mcm_app["`**MCM App**`"]
                subgraph mcm_client["`**MCM Client**`"]
                    mcm_web["`**Web App**<br/>*React Native Expo Client - Web*<br/>CopilotKit (@copilotkit/react-native):<br/>AG-UI client, generative UI,<br/>frontend actions, readable UI state`"]
                    mcm_mobile["`**Mobile App**<br/>*React Native Expo Client - Mobile*<br/>CopilotKit (@copilotkit/react-native):<br/>AG-UI client, generative UI,<br/>frontend actions, readable UI state`"]
                end
                subgraph mcm_bff["`**MCM BFF**`"]
                    mcm_bff_api["`**MCM BFF API**<br/>*React Native Expo Router API Routes in Node.js Docker Container*<br/>Sole OAuth2 client; proxies AG-UI;<br/>JWT propagation; UI-state sanitisation;<br/>UI-action authz; thread mapping;<br/>import-upload + export-download bridge`"]
                    mcm_bff_cache[("`**MCM BFF Cache**<br/>*Redis in-memory database in Docker Container*<br/>Session + userId→threadId`")]
                    mcm_bff_db[("`**MCM BFF Database**<br/>*MongoDB in Docker Container (mcm-bff-db)*<br/>Per-user agent config:<br/>AES-256-GCM-encrypted credentials`")]
                end
            end
        end

      subgraph agents["`**AI Agents Layer** *(Python)*`"]
        subgraph gateway["`**Agent Gateway** *(FastAPI + uvicorn — Python Docker)*<br/>One container/process hosting the graph`"]
          gw_runtime["`**Runtime / API**<br/>Runs the graph; emits AG-UI natively;<br/>NeMo Guardrails; OPA; checkpointer`"]
          subgraph lg_graph["`**LangGraph Supervisor Graph**`"]
            supervisor["`**Supervisor**<br/>routes only`"]
            curator["`**Curator Agent**`"]
            organizer["`**Organizer Agent**`"]
            navigator["`**Navigator Agent**<br/>in-app UI actions`"]
            query_agent["`**Query Agent**<br/>read-only count / list`"]
            search_agent["`**Search Agent**<br/>find / open one movie`"]
            import_agent["`**Import Agent**<br/>spreadsheet → collections`"]
            export_agent["`**Export Agent**<br/>collections → .xlsx`"]
            hitl["`**HITL Approval Gate**`"]
          end
          mcp_client["`**Shared MCP client**<br/>per-agent tool allowlists`"]
        end
        agent_db[("`**Agent State DB**<br/>*PostgreSQL*<br/>Checkpoints`")]
        subgraph mcp["`**MCP Tool Servers** *(separate Python Docker containers)*`"]
          movie_mcp["`**movie-mcp**<br/>Wraps mc-service API`"]
          web_mcp["`**web-api-mcp**<br/>TMDB/IMDB lookups`"]
          sheet_mcp["`**spreadsheet-mcp**<br/>Parse/build CSV & .xlsx<br/>(token-free, by handle)`"]
        end
      end

      subgraph backend["`**Backend Services**`"]
            subgraph mc_service["`**Movie Collection Service**`"]
                mc_service_api["`**Movie Collection Service API**<br/>*Rust + Axum Microservice in Docker Container*<br/>Handles Movie Collection Service use cases and logic`"]
                mc_service_db[("`**Movie Collection Service Database**<br/>*MongoDB Database in Docker Container*<br/>Stores Movie Collection Service data`")]
            end
        end

      subgraph control_tower["`**Control Tower** *(optional — profile-gated)*`"]
        observ["`**LangFuse + OpenTelemetry → Grafana**<br/>*per-turn cost/latency + OTel traces/metrics/logs<br/>(otel-lgtm: Tempo/Prometheus/Loki)*`"]
        audit["`**OpenSearch**<br/>Immutable audit log`"]
        policy["`**OPA + Unleash**`"]
      end
    end

    vault["`**Komodo Variables** *(production)*<br/>*Operator secrets ONLY, injected at deploy:<br/>gateway OAuth client secret,<br/>BFF master encryption key.<br/>NO user / model / TMDB keys.<br/>(HashiCorp Vault deployed dormant)*`"]
    keycloak["`**Identity and Access Management (IAM)**<br/>*Keycloak*<br/>Manages user identities, authentication, SSO, and permissions`"]
    llm["`**LLM Provider**<br/>*External model API*<br/>chat + tool-calling inference<br/>(per-user credentials — no shared key)*`"]

    mcm_user -->|Uses| mcm_web
    mcm_user -->|Uses| mcm_mobile
    mcm_web -->|"WebSocket/SSE (CopilotKit-runtime protocol)"| mcm_bff_api
    mcm_mobile -->|"WebSocket/SSE (CopilotKit-runtime protocol)"| mcm_bff_api

    mcm_bff_api -->|Reads/Writes| mcm_bff_cache
    mcm_bff_api -->|"Reads/Writes encrypted per-user agent config<br/>(user_agent_config) — BFF-owned store"| mcm_bff_db
    mcm_bff_api -->|"REST + AG-UI stream (server-side only)"| gw_runtime
    mcm_bff_api -->|Routes to REST| mc_service_api

    gw_runtime -->|Runs graph| supervisor
    supervisor --> curator
    supervisor --> organizer
    supervisor --> navigator
    supervisor --> query_agent
    supervisor --> search_agent
    supervisor --> import_agent
    supervisor --> export_agent
    curator -->|"Reads / metadata"| mcp_client
    organizer -->|"Write proposal"| hitl
    navigator -->|"Reads (target lookup)"| mcp_client
    query_agent -->|"Reads"| mcp_client
    search_agent -->|"Reads + web fallback"| mcp_client
    import_agent -->|"Reads + parse"| mcp_client
    import_agent -->|"Batched add proposals"| hitl
    export_agent -->|"Reads + build workbook"| mcp_client
    hitl -->|"Approved write"| mcp_client
    mcp_client -->|"RFC 8693 token exchange (subject → downscoped JWT)"| keycloak
    mcp_client -->|"MCP: movie tools (downscoped JWT)"| movie_mcp
    mcp_client -->|"MCP: web lookups"| web_mcp
    mcp_client -->|"MCP: spreadsheet parse/build (token-free)"| sheet_mcp
    gw_runtime -->|Checkpoints| agent_db
    gw_runtime -->|"LLM inference (chat + tool-calling)"| llm
    movie_mcp -->|JWT REST| mc_service_api
    mc_service_api -->|Reads/Writes NoSQL| mc_service_db

    mcm_bff -->|Authenticates| keycloak
    mc_service_api -->|Validates token| keycloak
    gw_runtime -->|Traces| observ
    gw_runtime -->|Audit events| audit
    gw_runtime -->|Policy + kill switch| policy
    gw_runtime -.->|"Gateway OAuth client secret<br/>(deploy-time injection)"| vault
    mcm_bff -.->|"Master encryption key<br/>(deploy-time injection)"| vault
  end

  class c4_container_diagram style_background;
  class software_ecosystem style_sub1;
  class frontend,backend,agents,control_tower style_sub2;
  class mcm_app,mc_service,mcp,gateway style_sub3;
  class mcm_client,mcm_bff,lg_graph style_sub4;
  class mcm_user,mcm_web,mcm_mobile,mcm_bff_api,mcm_bff_cache,mcm_bff_db,mc_service_api,mc_service_db,gw_runtime,supervisor,curator,organizer,navigator,query_agent,search_agent,import_agent,export_agent,mcp_client,agent_db,movie_mcp,web_mcp,sheet_mcp,observ,audit,policy,vault,llm,hitl,keycloak style_node;

  linkStyle default stroke:blue,color:black;
```

### Diagram for Auth Flow - Login

```mermaid
---
config:
  theme: redux-dark-color
  look: neo
---
sequenceDiagram
  actor User
  participant Client as MCM Client
  participant Browser as Browser / Custom Tab<br/>(IAM login page)
  participant BFF as MCM BFF API
  participant Cache as MCM BFF Cache<br/>(Redis)
  participant IAM as IAM (Keycloak)

  User->>Client: 1. user clicks the sign-in button
  Client->>Client: 2. client generates a PKCE code verifier, its S256 challenge,<br/>and a state value (expo-auth-session)
  Client->>Browser: 3. client opens the IAM authorization endpoint with client_id,<br/>redirect URI, code challenge and state
  Browser->>IAM: 4. browser requests the authorization endpoint
  IAM-->>Browser: 5. IAM serves its hosted login page
  User->>Browser: 6. user enters credentials
  Browser->>IAM: 7. browser posts the credentials to IAM (never to MCM)
  IAM-->>Client: 8. IAM redirects to the client's redirect URI with a one-time 'code'<br/>(web: the app's own /auth-callback route, Android: the mcm-app:// deep link<br/>rendered by the native-auth-callback screen), and the client checks state
  Client->>BFF: 9. POST /bff-api/auth/login {code, codeVerifier, redirectUri}
  activate BFF
  BFF->>IAM: 10. MCM BFF API redeems the code at the IAM token endpoint<br/>with the code verifier and the client secret
  IAM-->>BFF: 11. IAM returns ID token, access token, and refresh token
  BFF->>BFF: 12. validates the ID token (expiry, at_hash) and the access-token signature,<br/>requires mc-user or mc-admin, and checks the account is enabled
  BFF->>Cache: 13. creates the session (concurrent-session cap enforced), with the tokens<br/>sealed beside it (AES-256-GCM, bound to the session id and owner)
  BFF-->>Client: 14. returns the user profile and sets ONE cookie, mcm_session_id<br/>(HttpOnly, SameSite=Strict, Secure outside development) — no token leaves the BFF
  deactivate BFF
```

The client starts the flow and holds the PKCE verifier because the same code runs on Android, where
the IAM redirect lands in a browser tab: a cookie the BFF set there would never reach the app's own
HTTP client, so the authorization code must come back to the app. The code is redeemed only by the
BFF, with the client secret, so the client never sees a token. This differs from the constitution's
Login diagram, which shows the BFF-driven flow it recommends for web (the BFF holds the verifier and
is the redirect URI, so the code never reaches page script); moving MCM's web build to it is item
#1060. Android keeps the flow above either way.

### Diagram for Auth Flow - Access Backend Service Resources

```mermaid
---
config:
  theme: redux-dark-color
  look: neo
---
sequenceDiagram
  actor User
  participant Client as MCM Client
  participant BFF as MCM BFF API
  participant Cache as MCM BFF Cache<br/>(Redis)
  participant Backend as Movie Collection Service
  participant IAM as IAM (Keycloak)

  Backend->>IAM: 1. on startup, Movie Collection Service fetches the<br/>JWKS for JWT signature verification from IAM (background task)
  IAM-->>Backend: 2. IAM returns the signing keys
  Client->>BFF: 3. client makes an HTTP request to MCM BFF API carrying the<br/>mcm_session_id cookie — its only credential (a bearer token is refused)
  BFF->>Cache: 4. MCM BFF API looks up the session by its id
  Cache-->>BFF: 5. session record (timestamps) and its sealed tokens
  BFF->>BFF: 6. enforces the idle and absolute timeouts, then unseals the tokens<br/>(AES-256-GCM, the record only decrypts for this session and owner,<br/>otherwise the session is ended)
  opt access token due to expire
    BFF->>Cache: 7. takes the session's short-lived Redis renewal lock<br/>(a concurrent request waits for this renewal instead of renewing)
    BFF->>IAM: 8. renews with the refresh token
    IAM-->>BFF: 9. new access token and rotated refresh token
    BFF->>Cache: 10. re-seals and stores the new tokens, releases the lock
  end
  BFF->>Backend: 11. MCM BFF API sends the access token as Authorization: Bearer
  activate Backend
  Backend->>Backend: 12. Movie Collection Service validates the JWT locally<br/>using the cached signing keys
  Backend->>Backend: 13. reads the JWT's identity and role claims, then applies<br/>RBAC and the collection's ACL (DAC)
  Backend-->>BFF: 14. Movie Collection Service returns a response to MCM BFF API
  deactivate Backend
  BFF-->>Client: 15. MCM BFF API returns the response to the client
```

### Diagram for Auth Flow - Agent Auth Flow

The agent layer never holds the user's session token and never persists any token. On each
run (and each HITL resume) the MCM BFF API mints a short-lived, run-scoped **subject token**
via OAuth 2.0 Token Exchange (RFC 8693) and hands it to the Agent Gateway as an ephemeral,
non-checkpointed run value. At each backend tool call the gateway re-exchanges that subject
token for a further-downscoped, audience-bound token that `movie-mcp` forwards to the Movie
Collection Service — so the service validates the *user's* downscoped identity locally,
exactly as in the non-agent flow.

```mermaid
---
config:
  theme: redux-dark-color
  look: neo
---
sequenceDiagram
  actor User
  participant Client as MCM Client<br/>(Assistant Dock)
  participant BFF as MCM BFF API
  participant Gateway as Agent Gateway
  participant MCP as movie-mcp
  participant Backend as Movie Collection Service
  participant IAM as IAM (Keycloak)

  User->>Client: 1. user types a request into the assistant dock
  Client->>BFF: 2. POST /bff-api/agent/run (CopilotKit runtime)<br/>including the session cookie
  activate BFF
  BFF->>BFF: 3. validates session (requireAuth + requireMcUser),<br/>extracts the user's access token, then runs rate-limit,<br/>cost-ceiling, and thread-ownership checks
  BFF->>IAM: 4. RFC 8693 token exchange: user access token →<br/>run-scoped subject token (aud=agent-gateway, ≤ 3 min TTL)
  IAM-->>BFF: 5. ephemeral subject token (never logged or persisted)
  BFF->>Gateway: 6. starts the run over AG-UI, attaching the subject token<br/>as an ephemeral, non-checkpointed run value
  activate Gateway
  Gateway->>Gateway: 7. supervisor classifies intent and routes<br/>to a specialist node and plans tool calls
  loop per identity-bearing backend tool call
    Gateway->>Gateway: 8. authorizes the call (OPA, fail-closed)
    Gateway->>IAM: 9. RFC 8693 re-exchange: subject token →<br/>downscoped token (aud includes Movie Collection Service, ≤ 60 s TTL)
    IAM-->>Gateway: 10. downscoped backend token
    Gateway->>MCP: 11. call movie-mcp tool over streamable-HTTP,<br/>downscoped token as Authorization: Bearer (out-of-band, never an LLM arg)
    activate MCP
    MCP->>Backend: 12. forwards the request with the Bearer token
    activate Backend
    Backend->>Backend: 13. validates the JWT locally (JWKS cached on startup),<br/>reads identity + role/ACL claims for permission checks
    Backend-->>MCP: 14. response
    deactivate Backend
    MCP-->>Gateway: 15. tool result
    deactivate MCP
  end
  Note over Client,Gateway: A HITL approval pause holds NO token — the MCM BFF API<br/>re-mints a fresh subject token (steps 2-6) on resume.
  Gateway-->>BFF: 16. streams AG-UI events (assistant reply)
  deactivate Gateway
  BFF-->>Client: 17. streams the assistant response to the dock
```

## Docker Infrastructure

All local dev/test infrastructure is split (feature 020) into **four independently operable named Compose stacks** under `infrastructure-as-code/docker/stacks/`, each its own Compose project using `include:` + `profiles`:

| Stack (`-p`) | Default | Key profiles |
| --- | --- | --- |
| `auth` | `keycloak-service` + `keycloak-store-postgres` + `keycloak-mailpit` | `vault` → `vault-service` |
| `mcm` | `mc-service-store-mongo` (+ rs-init) + `mcm-bff-cache-redis` + `mcm-bff-store-mongo` | `app` → `mc-service`; `bff-nonsecure` → `mcm-bff-service-nonsecure` (:8082); `bff-secure` → `mcm-bff-service-secure` + `mcm-bff-tls-proxy` (:8443); `agents` / `agents-metro` |
| `audit` | — | `audit` → `agent-audit-opensearch` |
| `observability` | — | `observability` → LangFuse + otel-lgtm + `opa-service` + `unleash-service` |

```bash
# Full backend stack — bring up auth BEFORE the mcm app profile (no cross-project depends_on)
pnpm nx up-auth infrastructure-as-code
pnpm nx up-mcm infrastructure-as-code     # --profile app
# or both in order:  pnpm nx up-all infrastructure-as-code

# mc-service:        http://localhost:3001   (/health liveness, /metrics Prometheus)
# MongoDB:           mongodb://localhost:27017/mc_db
# Keycloak Admin UI: http://localhost:8099
# Mailpit:           http://localhost:8025
```

> `--profile` flags must come **before** `up`/`down` with Docker Compose v2.

**all components need Keycloak running to authenticate anything.** The cross-project `depends_on` is dropped (feature 020): bring the `auth` stack up before the `mcm` `app` profile manually. mc-service does **not** wait for Keycloak: `axum-keycloak-auth` runs OIDC discovery (and the JWKS fetch) in a background task at startup, and the service binds and serves immediately. If discovery fails — Keycloak down or unreachable — mc-service still starts and `/health` answers, but **every protected request is rejected with 401**, so the symptom is a working-looking backend that refuses every login, not a crash or a hang (pinned by `unauthenticated_401_is_returned_even_when_keycloak_is_unreachable` in `backend/mc-service/tests/integration/health_test.rs`).

### Agent Layer Infrastructure

| Component | Image / Runtime | Purpose |
|-----------|-----------------|---------|
| `movie-assistant-gateway` | Custom Python image (`agents/movie-assistant/Dockerfile` — `python:3.14-slim` + uvicorn) | FastAPI app that mounts the compiled LangGraph supervisor graph over AG-UI via `ag_ui_langgraph`; emits AG-UI natively (NOT the stock LangGraph Platform server) |
| `movie-assistant-gateway-metro` | Same image | Metro-dev only (`--profile agents-metro`): the same gateway with a loopback host port (`127.0.0.1:8123`) so a host-run BFF can reach it; never started under `--profile agents` |
| `movie-assistant-store-postgres` | `mcm-postgres:19`: built in the tree from the official alpine PostgreSQL image with gosu replaced by su-exec (feature 119, so CVE-2025-68121 is fixed rather than allowlisted). Every PostgreSQL service uses `mcm-postgres:19` since feature 120 (each stack moved from `:18` by dump and restore; the 18 image is retired). | LangGraph checkpoints (isolated from `mc-service-store-mongo`) |
| `movie-assistant-mcp-movie` | Custom Python Docker image | MCP wrapper over `mc-service` REST API |
| `movie-assistant-mcp-webapi` | Custom Python Docker image | TMDB/IMDB lookups + HTTP fetch |
| `movie-assistant-mcp-spreadsheet` | Custom Python Docker image | Token-free CSV/`.xlsx` parsing and export-workbook building over a transient, single-use Redis handle |
| `langfuse-*` + `otel-lgtm` (OpenTelemetry → Grafana/Tempo/Prometheus/Loki) | Official images | LLM per-turn cost/latency traces (LangFuse) + OTel traces/metrics/logs |
| `agent-audit-opensearch` | `opensearchproject/opensearch` | Immutable audit log (`audit` stack) |
| `opa-service` + `unleash-service` | Official images | Policy enforcement + kill switch |
| `vault-service` | `hashicorp/vault` | **Not a production secret source** — Komodo Variables are ([ADR-0001](decisions/ADR-0001-prod-secrets-management.md)). Locally a dev-mode Vault in the `auth` stack (feature 020), gated behind `--profile vault`, for exercising the gateway's optional fail-open Vault reader; in production the `prod-vault` stack runs it **dormant** (uninitialized + sealed, feature 025). It would never hold user/model/TMDB keys — those are per-user (see [PRD-Vault.md](proposals/PRD-Vault.md)). Every consumer falls back to the environment when it is absent. |

The Agent Gateway also requires Keycloak indirectly: `movie-assistant-mcp-movie` calls `mc-service` with the user's JWT, so the full chain (Keycloak → mc-service → movie-assistant-mcp-movie → movie-assistant-gateway → mcm-bff-service-*) must be running for end-to-end agent flows.

---

## Local Development Testing

### First-Time Setup

Before the first `docker compose up`, each machine needs the external Docker networks and named
volumes the compose files reference, and one generated secrets file per stack
(`node scripts/gen-dev-secrets.mjs`, which writes the gitignored
`infrastructure-as-code/docker/stacks/*.env` files from the tracked `*.env.example` templates). The
commands, including the agent and audit volumes, are in
[runbooks/local-dev.md](runbooks/local-dev.md), which is the one list kept current.

### Local IAM Testing

Local testing of IAM leverages the local Keycloak instance and local Mailpit instance running in Docker. The BFF requires a Redis instance for its session store and cache.

#### Start Infrastructure

```bash
# Keycloak stack (Keycloak + its Postgres + Mailpit) — bring up FIRST
pnpm nx up-auth infrastructure-as-code

# mcm test infra (MongoDB replica set + Redis) + mc-service
pnpm nx up-mcm infrastructure-as-code

# Verify Keycloak is healthy
curl -f http://localhost:8099/realms/master || echo "Keycloak not ready yet"
```

#### Access IAM

- Keycloak is accessible from the host on `http://localhost:8099` (admin console / API).
- Containers on the shared docker network (`keycloak-network`) reach Keycloak via `keycloak-service:8080` — port 8099 is the externally-exposed mapping.
- The Mailpit test mail client is accessible from the host on `http://localhost:8025/`.

#### Cleaning Up

```bash
# Stop a stack, keep all persistent volumes (each stack is independent)
pnpm nx down-mcm infrastructure-as-code
pnpm nx down-auth infrastructure-as-code
# or all four: pnpm nx down-all infrastructure-as-code
```
