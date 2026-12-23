# AI Agent Layer (features 012 + 014)

> Reference for the additive conversational assistant. **Read this + `agents/movie-assistant/README.md` + `specs/012-multi-agent-mvp/HANDOFF.md` before any agent work.** Loaded on demand — not part of the always-on AGENTS.md core.

## Overview (feature 012 — `agents/movie-assistant` + `mcp-servers/{movie-mcp,web-api-mcp}`)

Additive conversational assistant: a LangGraph supervisor graph served over AG-UI (the **Agent
Gateway**), reached only through the BFF; two stateless MCP servers (movie-mcp → mc-service,
web-api-mcp → TMDB). Python (`requires-python >=3.13`; the images build on `python:3.14-slim`) +
`uv`, run via Nx (`@nxlv/python`). The gateway and all three MCP servers are on the **MCP Python
SDK 2.x** (`mcp>=2,<3`).

> **Feature 014 — spreadsheet import/export** added a THIRD scoped MCP server
> **`mcp-servers/spreadsheet-mcp`** (file processing only: `parse_spreadsheet`/`build_workbook`
> over a transient, single-use Redis handle; token-free; `enable_dns_rebinding_protection=False`
> like the others) and two supervisor intents **`import`** + **`export`** → nodes
> `import_collection` (US2/US4: parse → pure-code column/article/dedup resolution + US4 button
> disambiguation → HITL `Proposal` batches; never blanks, idempotent) and `export_collection`
> (US3: multi-tab `.xlsx` → `download_export` UI-action). BFF routes `agent/import-upload`
> (multipart → transient store → `X-Import-File` header bridge) + `agent/export-download` (stream,
> ownership-scoped, single-use). Import/export are **web-first** (mobile is a documented scope
> exception); US1 made movie `language` optional end-to-end (import must pass an absent language
> through, never inject a default). The `import`/`export` intents are the ONLY golden surface —
> all mapping/normalization/dedup/pick logic is pure code. **Rebuild `spreadsheet-mcp:latest`
> alongside `agent-gateway:latest`+`mcm-bff:latest` before agent E2E** (the runner recreates, never
> rebuilds). **E2E lesson (T056): an agent-write E2E must POLL the resource until the write lands —
> never trust the streamed "done" message (it precedes the mc-service write, and afterEach teardown
> races the orphaned write into a correct-but-confusing 404).** See
> `specs/014-spreadsheet-import-export/`.
>
> **Implementation-review lessons (2026-06-14):** (1) **An MCP server must reuse ONE backend/Redis
> client** (movie-mcp pattern) — `spreadsheet-mcp/src/store.py` built a fresh `redis.from_url` per
> tool call (leaked pools); cache a process-shared lazy client. (2) **Export cells carry a
> formula-injection guard**: `builder._cell` escapes a leading `= + - @ \t \r` with an apostrophe
> and `parser._cell_to_str` strips exactly that guard, so the SC-004 round-trip stays symmetric and
> a legit leading apostrophe ("'71") survives. (3) **`language` is normalized empty/whitespace → None
> at the create/update command boundary** (absence ≠ empty string) — the filter-options empty-string
> exclusion is then defense-in-depth, not load-bearing. (4) **BFF file uploads reject by
> `Content-Length` BEFORE buffering** the body (the transient-store size guard runs only after
> `arrayBuffer()`). (5) **Editing a test fixture (`docs/test-data/sample-movies.xlsx`) MUST re-run
> the consuming projects' unit + lint** — the "updated sample data" commit bumped the sheet 200→204
> rows and left `spreadsheet-mcp` unit RED + two `E501`s in `test_import_flow.py` unfixed (the Final
> Validation Checklist wasn't run for that quick commit). Counts asserted in tests are
> fixture-derived; a data edit invalidates them.

```bash
pnpm nx test movie-assistant                              # unit (incl. the SC-004 token-leak scan)
pnpm nx test movie-assistant -- -m leak_scan              # token-leak scan in isolation
pnpm nx test:integration movie-assistant                  # vs REAL Keycloak/MCP/mc-service/Ollama (skips if absent)
LLM_CASSETTE_MODE=replay pnpm nx test:golden movie-assistant   # golden model-decision gate (keyless, CI)
LLM_CASSETTE_MODE=record pnpm nx test:golden movie-assistant   # re-record vs Claude (needs ANTHROPIC_API_KEY)
pnpm nx lint movie-assistant                              # ruff + mypy   (same targets for movie-mcp / web-api-mcp)
```

**Models are env-scoped (research R1): Ollama (`qwen2.5`/`qwen2.5:32b`) for dev/test/iterative
E2E; Anthropic Claude for the golden gate + production** (`MODEL_PROVIDER=anthropic`). The model ids
are **code defaults** in `select_model_config` (`agents/movie-assistant/src/models.py`) — on
Anthropic: supervisor `claude-haiku-4-5`, specialists `claude-sonnet-5`, escalation `claude-opus-5`
(always Claude, whatever the base provider). What an operator needs to hold (the reasoning and the
measurements are in [model-provider scoping](../../openwiki/invariants/model-provider-scoping.md)):

- **Production pins no model.** `compose.prod.yaml` sets neither `SUPERVISOR_MODEL` nor
  `SPECIALIST_MODEL`, so a code-default change ships with the image. Keep it that way.
- **CI's `app-e2e` job and the dev container pin a CACHED supervisor, production deliberately does
  not (feature 075).** Both set `ANTHROPIC_SUPERVISOR_MODEL=claude-sonnet-5`, and the supervisor
  marks its static classifier prefix `cache_control: ephemeral` (`nodes/supervisor.py`). In a burst
  of back-to-back classifications that prefix is read from cache; real user turns arrive too far
  apart to hit the 5-minute entry and would pay the cache write instead, so do not copy the pin
  into production.
- **A pin must name its provider.** Use `ANTHROPIC_SUPERVISOR_MODEL` / `ANTHROPIC_SPECIALIST_MODEL`
  (and `OLLAMA_*`), not the bare names: `_pin` resolves `<PROVIDER>_<NAME>` first, and a bare
  `SUPERVISOR_MODEL` follows whichever provider is active — a Claude id sent to Ollama.
- **A newer model id is not a drop-in.** Several current Claude models reject `temperature` with a
  hard 400; `anthropic_accepts_temperature` sends it only to ids known to accept it, and
  `tests/integration/test_model_invocability.py` calls every resolvable id once so a deprecation
  fails a test rather than production.

The host
gateway runs on the Metro loopback `127.0.0.1:8123` with production nodes when `WEB_API_MCP_URL`
+ `MOVIE_MCP_URL` are set (see HANDOFF "How to bring the agent stack up"); the full containerised
stack is `docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml --profile agents up -d` (needs the `movie-assistant-store-postgres-v19-data`
volume + **host Ollama** running with the models pulled — feature 019 removed the containerized
`ollama` service, so host Ollama is the only supported model-serving path). The gateway is
private-network only (the BFF is the sole caller).

**How the BFF finds the gateway.** `resolveGatewayUrl()` in
`frontend/mcm-app/src/bff-server/agent-gateway-client.ts` reads `AGENT_GATEWAY_URL` (set in `.env.docker`
for the container BFF and in the production stack). When it is unset or blank, the BFF **falls back to the
Metro loopback `http://127.0.0.1:8123`**, the host gateway above, rather than failing. So a container or
production BFF that is missing the variable does not fail at startup: it points at its own loopback, and
the failure shows up on the first assistant turn as a connection error.

## Conversation stages + generative-UI components (feature 040)

**Stage-continuation guards.** A multi-turn flow parks a `*_stage` on `GraphState` and `graph.py`
guards the NEXT turn back into the owning node — otherwise the follow-up (a bare collection name, a
bare "yes") re-classifies as something else and the flow silently derails. The guards:
`search_stage`, `organize_stage`, `import_stage` (`awaiting_import_choice`), **`navigate_stage`**
(`awaiting_collection`, 040 US1) and **`add_stage`** (`awaiting_ownership`, 040 US4; plus
`awaiting_media`, `awaiting_ripped`, `awaiting_rip_quality`, 047 US4; plus `awaiting_childrens`,
059 US2 — which is now the FIRST of them). Each has a
matching `_*_STATE_RESET` so a finished flow never leaks into a later turn. The ownership
guards deliberately **escape** on a clear new command (enrich/organize/navigate/import/export/query/
search) so the ownership question is never a trap; a bare yes/no stays in the add.

> **A control gated on a stage is unreachable from the TERMINAL step of the flow it exits (050 /
> item #149).** The mirror image of the guard above, and it shipped to a member. 047 gave the web
> search card a Cancel button that posts the canonical `exit search`; the search node honoured that
> control under `if stage and …`. But the card is the flow's *last* step, and `_web_card` returns
> `_SEARCH_RESET` **before** rendering it — so by the time the button is on screen there is no
> stage, the guard is false by construction, and the value fell through to the fresh-search branch
> as a movie **title**. The member who pressed Cancel was answered with *"I couldn't find "exit
> search" in your "Wish List" collection. Want to look elsewhere?"* — plus a real `list_movies`
> read, a `render_selection` that re-offered the search, and `search_stage` left at
> `awaiting_pick`. It did not fail neutrally: it put the member back INSIDE the flow they were
> leaving, capturing their next message too.
>
> The trap is that "universal control" is ambiguous — 047's comments (in `search.py`, in the test,
> and in `render-movie-card.tsx`) all asserted the node "already treats it as a universal control",
> which was true across *stages* and false at *no stage*. **Ask specifically: is this control
> offered anywhere the flow has already been cleared?** If yes, it cannot be stage-gated.
>
> Two rules fell out of the fix, both worth reusing:
>
> - **A cancel is routed BEFORE `classifier(messages)` in `graph.py`**, not after — mirroring
>   `is_cancel_import`. Not only because a model might classify it away (047's ownership guard
>   exists because prose-like replies classified differently on Ollama and on Anthropic), but
>   because a classifier *exception* returns `degraded` before any routing runs at all: a provider
>   outage would answer "get me out of here" with "Sorry — I couldn't complete that just now."
>   An escape hatch that needs a healthy LLM is not an escape hatch.
> - **A stage-free route matches EXACTLY** (whole message, trimmed, case-folded) — never a
>   substring, which would hijack a real title like *"How to Exit Search a Building"*, and never
>   the bare synonyms (`cancel`, `never mind`), which belong just as much to the import and
>   organize flows. Those stay scoped to a live stage, where the stage itself establishes intent.

> **The guard is only half of it — `curator.py` needs the stage too (047).** A stage-continuation
> guard keeps the turn in the ADD flow, but an add still routes through the curator first. The
> curator must PASS THROUGH for every ownership stage, because the reply is a bare value
> (`"yes"`, `"Selected: DVD, Blu-Ray"`) rather than a film title: running entity extraction on it
> finds no movie, clears `candidate`, and drops the member back to *"What movie would you like me
> to look up?"* mid-flow. 040 added that passthrough for `awaiting_ownership` only; 047 added
> three more stages and had to widen it; 059 added one at the FRONT, where missing the passthrough
> would reset the member on the very first answer of every add. **Adding a stage means updating
> BOTH `graph.py`'s guard and `curator.py`'s passthrough set** — missing the second produces a
> mid-flow reset on exactly the turn you forgot.

> **An ANSWER to a pending question is never a new command (047 PR A).** The escape hatch above —
> "a clear new command leaves the flow" — is only safe if the guard asks *"does this reply resolve
> against the question I just asked?"* **BEFORE** it consults the classified intent. `graph.py`'s
> ownership guard now does exactly that, using the same pure resolvers the node itself will use.
> Without that ordering a prose-like answer (`"Selected: none"`) classifies as `query`/`search` and
> the member's in-progress flow is silently discarded. **The bug is provider-dependent** — it
> passed on local Ollama and failed on Anthropic in CI, so a green local run proves nothing here;
> this is the one class of guard bug the golden/CI Claude surface catches and the dev container
> does not. The import guard already had this shape; **`navigate_stage` does NOT** — check it
> before extending the navigate flow.

- **US1 navigate (Item 4).** `navigator._clarify` posts **bare, stage-anchored** button values (a
  collection NAME, not `"open <name>"`), and `navigate_stage` keeps the tap in the navigator — the
  bug was the tap re-classifying as `search` (a bare name looks like a movie title) and mis-searching
  inside the on-screen collection. Note `_match_collection` matches a collection NAME as a **substring
  of the user's text** (not the reverse), so "my E2E collection" matches nothing when the collections
  are "E2E Browse"/"E2E Mutation" → 0 matches → `_clarify`. The classifier also routes
  `"navigate to <X> collection"` → `navigate` (a GOLDEN surface — re-record on change, FR-023).
- **US4 ownership (Item 2).** `organizer._ask_ownership` asks `Do you own "<title>"?` as Yes/No
  BEFORE building the add proposal; `to_movie_payload(owned=False)` **defaults to NOT owned**, and
  the answer threads `ProposalItem.owned` → `apply_proposal`. `approval_gate` captures the created
  movieId and emits `navigate_to_movie`. When the first ask resolves a target it persists
  `add_target`, so the bare yes/no resume can't re-resolve to the wrong collection.
  **047 extends this into a chain** — `awaiting_ownership` → `awaiting_media` → `awaiting_ripped`
  → `awaiting_rip_quality` → proposal — and the proposal is built only once every answer is in,
  so the member approves ONE complete change rather than an add followed by an edit.
- **US2 children's question (059, item #162).** `organizer._ask_childrens` asks
  `Is "<title>" a children's movie?` as Yes/No and is now the chain's FIRST question about the
  movie, so the full sequence is `awaiting_childrens` → `awaiting_ownership` → `awaiting_media` →
  `awaiting_ripped` → `awaiting_rip_quality` → proposal. It sits ahead of ownership deliberately:
  the 047 questions are conditional on owning the film, so any later placement would skip the
  answer for every not-owned add. The collection question keeps its place ahead of it. The answer
  rides on `ProposalItem.childrens` and is read from state when the proposal is built — the
  not-owned branch reaches that point WITHOUT passing through the later stages, which is where a
  value threaded stage-by-stage would be dropped.
- **US1 the real rating (059, item #163).** `to_movie_payload` previously hardcoded `"rated": "NR"`,
  so every assistant-added movie claimed to be not-rated. `web-api-mcp.get_movie_details` now
  requests `append_to_response=release_dates` on the call it already makes and returns the FIRST
  NON-EMPTY US certification, validated against `{G, PG, PG-13, R, NC-17, NR, Unrated}`; anything
  else is `null`, sent as a present key (`CreateMovieDto` 422s an omission). There is **no**
  `PG-13`→`PG13` rename at any boundary — `UsaRating` carries `#[serde(rename = "PG-13")]` and TMDB
  publishes the hyphenated form, so renaming would send a value mc-service rejects.
- **US2 import handle (Item 3).** The parsed spreadsheet is stashed **once** in the spreadsheet-mcp
  transient store (`import:parsed:<handle>`, `stash_parsed`/`fetch_parsed`) and only the small opaque
  `import_handle` is checkpointed across clarification turns — re-serialising the whole
  `{tabs, collections}` per turn was the checkpoint-bloat behind the "it timed out" large import. The
  TTL is **refreshed on every read**, so a multi-turn import never expires mid-session (FR-016); the
  upload store is **single-use** (`read_upload` deletes on first read) so a re-parse key is NOT an
  option. Fallbacks keep it reliable: a legacy inline `import_context`, and a graceful "please
  re-upload" if the handle is gone — never a silent stop.

**Two generative-UI components — pick the right one (E2E authors: this WILL bite you).**

| Tool | Component / testID | Used by |
|---|---|---|
| `render_selection` | **`selection-options`**; buttons `selection-option-pick-{i}` (kind `movie`/`collection`; `i` runs across all groups) or `selection-option-control-{i}` (everything else, e.g. **`ownership`**); collection headers `selection-group-{i}`, per-group overflow `selection-more-{i}` | navigator `_clarify`, import picks, search results grouped by collection (112), **the US4 ownership Yes/No** |
| `render_disambiguation` | `disambiguation-options`; buttons `disambig-option-{i}` | curator's ambiguous **movie candidates** |
| `render_multi_select` (047) | **`multi-select-options`**; toggles `multi-select-option-{i}`, `multi-select-confirm`, `multi-select-summary` | the US4 ownership **media-format / rip-quality** toggle lists |

So the US1 collection buttons and the US4 Yes/No are BOTH `selection-options` — `disambiguation-options`
is only the curator's movie-candidate list. Ownership is kind `ownership` ⇒ non-pickable ⇒ the
**`control`** group (Yes=0, No=1). The DS Button nests its label, so match by text/testID rather than an
accessible name.

### Whitespace is a resolution bug, not a cosmetic one (047 US2)

The reported defect: importing a sheet containing `"Three Billboards Outside Ebbing, Missouri "`
(note the trailing space) asked how to sort it and then **re-asked forever**, whatever the member
answered.

The mechanism is worth remembering because nothing about it looks like a whitespace problem:

1. `_article_prompt` used the RAW cell value as both the option label and the resolution key.
2. `resolve_option`'s title step matched with `title in low` — a **substring** test.
3. A label carrying a trailing space is **longer** than the trimmed reply, so the substring test
   is false *by construction*. Not flaky — impossible.
4. Nothing resolved ⇒ nothing was recorded ⇒ the same question re-fired, with no repeat counter
   and no way out.

Two rules came out of it:

- **Normalise in the shared resolver, not the caller.** `resolve_option` now does a trim+casefold
  equality check *before* the substring step. It is shared by search / organize / navigate /
  import, so the same class of failure is fixed in all four at once — and 047 US4's multi-select
  resolver inherits it rather than reimplementing it. A per-caller fix would have left the other
  three live.
- **Trim at the source, and check BOTH ends of every key.** There was a second, independent
  mismatch on the same axis: `build_row_payload` looks its `article_overrides` up by the
  **trimmed** title (because `_coerce_value` strips), so even a resolution recorded under the raw
  key would never have been applied. Fixing only the resolver would have left the decision
  remembered but not used. When a value is used as a dictionary key on one side of a boundary and
  produced by a different code path on the other, normalise at the source and assert it.

Also: `[]` and `None` are different answers. In the multi-select resolver an explicit "none" means
*no formats* (a valid answer) while an unrelated reply means *not answered* (re-ask). Collapsing
them records an ownership the member never gave.

### Publish domain values, don't copy them (047 US4 / RQ-4)

The assistant must offer exactly the media formats mc-service accepts, and the constitution
forbids the agent owning domain values. The resolution: mc-service publishes them at
`GET /api/v1/movie-metadata`, movie-mcp wraps it as a thin `get_movie_metadata` read tool, and the
organizer builds the toggle list from the response.

What makes it stay correct:

- **`MediaFormat::all()` is an exhaustive `match`, not an array.** Adding a variant fails to
  COMPILE until the new value is published, so a format can never exist in the domain while being
  invisible to the clients that offer it. (Verified by adding a variant locally and watching the
  build break.) A hand-maintained `const` array compiles happily and rots silently — it is the
  same failure as the agent-side hardcode, moved one crate over.
- **The failure path is "skip", never "guess".** If the metadata read fails, the assistant skips
  the format question and completes the add with none recorded. A fallback list would put domain
  values back in the agent while *looking* like resilience.
- **The process-wide cache is safe HERE ONLY because the response has no user data.** It is a
  domain enum, identical for every caller. Do not copy the pattern to `list_collections`,
  `list_movies` or any other read — those are user-scoped, and cross-serving them would hand one
  member another's library.

### The generic degrade reply has exactly two sources, and the breaker has exactly one input (047 T001)

`"Sorry — I couldn't complete that just now. Please try again."` is emitted from four places, and
reasoning about *which* one fired is what makes a member's report actionable. Two structural facts
settle it, and both are easy to get wrong:

- **`_degrade_node` is reachable only through the SUPERVISOR's model call** — the classifier raised
  (`classify_intent` wraps `model.invoke` in no try/except), or the breaker is already open. The
  other three sites (`curator`, `organizer`, `query`) are reached only if the turn was routed to
  *that node*, and they fail on the **specialist** model. So the message plus the node the turn
  should have reached tells you which model tier to look at.
- **`ErrorRateBreaker` is fed by exactly ONE signal: `circuit.record(...)` in the supervisor.** It
  is called nowhere else in the codebase. A tool failure, an MCP outage, a rate-limiter breach or a
  specialist-model 404 records **nothing** — those nodes catch and reply in place. **An open breaker
  therefore always means the supervisor's model call is failing**, never "the stack is under
  strain". Verified: 20 consecutive node-level degrades leave the breaker `closed`; six classifier
  raises open it, after which a *healthy* classifier still degrades for the 30 s cooldown.

Corollary for pure-code nodes: **the navigator can neither emit this message nor raise.** A failed
`list_collections` returns `[]` and a failed `list_movies` page breaks the pagination loop with a
partial list, so its worst case is a wrong-but-successful answer — see the empty-vs-failed read trap
below. A generic reply on a navigate turn is never the navigator's.

> **The trap this closes:** a slow/large-library symptom looks like it should open the breaker. It
> cannot. Chasing pagination for a generic-reply report is chasing a different bug — a real one,
> with its own distinct symptom (a **failed** collections read renders as *"Which collection would
> you like to open?"* with **no collections listed**, i.e. an empty library), but not that one.

## Per-user agent config (feature 018 — opt-in, bring-your-own credentials)

The assistant is **off by default** and shares **no** model or TMDB credentials. Each user opts in
from the Profile screen and supplies their own: a provider (Ollama base URL **or** an Anthropic
key) plus a TMDB key, validated live on save (≤5 s probes, per-field `422`). Secrets are stored
**AES-256-GCM-encrypted** in the BFF→Mongo `user_agent_config` collection (`_id = Keycloak userId`;
the BFF's first direct Mongo dependency) and are **never** returned to the client — only presence
flags (`hasAnthropicKey`/`hasTmdbKey`) and non-secret settings.

- **Routes** (all `requireAuth → requireMcUser`, userId from the session never the body, in
  `AGENT_ROUTES`): `GET/PUT/DELETE /bff-api/agent/config` (view / validate-on-save / clear) and
  `POST /bff-api/agent/config/test` (re-probe the stored, server-decrypted creds → per-credential
  status; `409` when nothing is on file). `PUT` omitting a secret keeps the stored one (FR-014);
  `DELETE` disables + wipes secrets but keeps the non-secret settings (R9).
- **Dock gating** (`(app)/_layout.tsx`): the CopilotKit dock mounts only for a *runnable* config
  (enabled + provider cred + TMDB key); a billable `POST /bff-api/agent/run` short-circuits with
  `{ type: "assistant_not_configured" }` (HTTP 200) before any gateway call or cost — an un-opted
  user costs nothing (SC-001/002).
- **Per-run injection** (decrypted in memory, never persisted/logged/traced — SC-004/006):
  `resolveForRun(userId)` decrypts and `run+api.ts` sends the credentials to the gateway as the
  `X-Agent-Config` header (`{provider, ollamaBaseUrl, anthropicKey, tmdbKey}`) → `AgentConfigMiddleware`
  → ContextVar → `config["configurable"]` → the model build sources per-run env (escalation degrades
  to base when no Anthropic key — R10). The TMDB key rides `X-TMDB-Key`, scoped to web-api-mcp calls
  only. A per-user `costLimitUsd` (BFF-only, **not** sent to the gateway) overrides the global cost
  ceiling via `enforceAgentCostCeiling(userId, override)`.
- **Env**: `AGENT_CONFIG_ENC_KEY` (required) + `MONGO_URL` → the BFF's **own dedicated `mcm-bff-store-mongo`**
  instance (`mcm-bff-store-mongo:27017` in-container / `localhost:27018` host — standalone, separate from
  mc-service's `mc-service-store-mongo`, no `directConnection`) — see [local-dev.md](local-dev.md#environment-variables). The shared
  `MODEL_PROVIDER`/`OLLAMA_BASE_URL`/`ANTHROPIC_API_KEY`/`TMDB_API_KEY` are removed from the
  user-facing runtime (kept only for the keyless golden gate). The committed-tree secret-scan guard
  (`scripts/secret-scan.mjs`, the `secret-scan` job in `.forgejo/workflows/guardrails.yml`) fails the build on any leaked key (SC-006).
- **The user-supplied Ollama base URL is SSRF-guarded in BOTH processes (item #542).** The BFF
  (`agent-config-ssrf.ts`) resolves the name, checks every answer, and probes over a socket pinned
  to those answers; the gateway re-resolves and re-checks before `ChatOllama` connects
  (`src/ollama_guard.py`, called from `models.py`), because the BFF's check was made in another
  process and possibly days earlier. Private/LAN addresses are allowed (that is the ordinary
  homelab Ollama); link-local, cloud-metadata, multicast/reserved and unspecified addresses are
  refused. Two operator knobs: `AGENT_OLLAMA_LOOPBACK_PORTS` (default `11434`; read by the BFF and
  the gateway alike) narrows loopback to Ollama's own port — inside a container loopback is *this
  server*, not the user's machine — and an empty value denies loopback outright;
  `AGENT_OLLAMA_ALLOWED_HOSTS` (BFF, default empty) restricts Ollama URLs to a named host list for a
  hardened multi-user deployment. The gateway validates but does not pin, which leaves a
  sub-second rebinding window — the residual risk and the policy table are in
  [the SSRF-guard gotcha](../../openwiki/gotchas/agent-config-ssrf-guard.md). This is **not** the
  backup-destination guard (feature 073), whose policy is the inverse.

## Conversation thread lifetime (spec 102 — items #973, #974, #975)

A conversation thread lives in two stores, and their lifetimes are tied on purpose:

- **The gateway checkpoint** (`BoundedInMemorySaver`, `src/checkpoint_retention.py`) is evicted once
  the thread has had no checkpoint write for `AGENT_THREAD_RETENTION_SECONDS` (default `86400`, the
  session's absolute window). When more than `AGENT_CHECKPOINT_MAX_THREADS` threads are held
  (default `1000`), the least recently written go first. Reads evict an expired thread too, so it
  is never served. The OpenTelemetry gauge `agent.checkpoint.threads` reports the retained count,
  and each eviction logs `checkpoint retention: evicted idle=N cap=N retained=N`. A gateway restart
  still drops every checkpoint: the store is in-process.
- **The BFF owner claim** (`agent-thread-owner:<threadId>` in Redis) is set on first use and
  refreshed on each of the owner's uses, in one Lua script (`claimAgentThreadOwner`). Its TTL is
  **2 × `AGENT_THREAD_RETENTION_SECONDS`**, which the BFF reads under the same name and default.
  The claim is refreshed before a run, the checkpoint is written during it, and nothing bounds a
  run's duration. So a whole extra window is the margin that keeps the claim alive for as long as
  the checkpoint exists. Another user presenting the id gets `403` throughout. An inconclusive Redis
  answer is a retryable `503`, never "treat as ours".

**Set the variable on BOTH services, or on neither.** If the gateway's window is raised and the
BFF's is not, the claim can lapse while the checkpoint survives. That is the takeover item #975
describes.

A HITL resume of a thread with no checkpoint (evicted, or lost to a restart) ends with `RUN_STARTED`
and a terminal `RUN_ERROR` whose `code` is `conversation_expired`. It is not a silent fresh run. The
dock shows *"This conversation has expired. Start a new conversation."*

The caller's bearer token and the import file handle reach the graph under `__mcm_`-prefixed
`configurable` keys (`SUBJECT_TOKEN_KEY`, `FILE_HANDLE_KEY` in `src/runtime_context.py`). LangGraph
copies every other scalar `configurable` value into each checkpoint's metadata, so a new
secret-bearing value MUST use that prefix too. `tests/unit/test_checkpoint_token_absence.py`
asserts that no checkpoint holds either.

## Containerized agent E2E

**Containerized agent E2E (automated, no Metro/host gateway) — `pnpm nx up-agents-prod
infrastructure-as-code` + `pnpm nx e2e:agents mcm-app`.** A committed light stack (host Ollama +
the in-memory checkpointer; `scripts/agent-stack.mjs` + `scripts/agent-e2e.mjs`) runs the agent flows against
the **dev-container BFF + containerized production gateway + containerized MCP**. `up-agents-prod`
builds the 4 images (gateway + 3 MCP), creates the `movie-assistant-mcp-network` (`docker network create movie-assistant-mcp-network` is now a
first-time-setup step), fetches the gateway client secret from Keycloak admin (`kc_admin`), and
verifies production nodes. Default provider is Ollama; **`MODEL_PROVIDER=anthropic node
scripts/agent-stack.mjs`** deploys the gateway against Claude instead (the `models.py` code
defaults, key from env or `.env.local`; don't pass the Ollama model IDs or they 404 at Anthropic —
an `ANTHROPIC_SUPERVISOR_MODEL` in the environment, as the dev container sets, is forwarded as the
supervisor pin).
**Three durable gotchas it codifies (all were real blockers — see
`specs/012-multi-agent-mvp/quickstart.md` "Containerized production-agent stack"):** (1) the MCP
SDK 421-rejects a Docker service-name `Host` (DNS-rebinding protection) — all three MCP servers
pass `transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False)`, **without
which the `--profile agents` stack never worked end-to-end**. On MCP SDK 2.x that setting is a
`streamable_http_app()` parameter, no longer an `MCPServer()` constructor kwarg, so `build_app()`
passes it explicitly — a bare `streamable_http_app()` silently re-enables the protection; (2) `production_nodes_enabled` needs
BOTH `WEB_API_MCP_URL` + `MOVIE_MCP_URL` or the gateway silently serves the tool-free graph — and
**rebuild `agent-gateway:latest` after any agent-source change** (a stale image runs old code,
e.g. without `runtime_nodes.py` → tool-free); (3) run agent specs **isolated per file**, not the
parallel suite — 10 workers + one test user trip the per-user rate-limit + ~5-min token-expiry
(`no_token`); `compose.agent-e2e.yaml` relaxes the cost-ceiling/rate-limit on the dev BFF (the
cost ceiling **works** and accrues per-user over the session window — SC-011 — it just must not
gate an agent-flow run).

## Observability (Control Tower, SC-008) — opt-in `--profile observability`

LangFuse v4 (feature 072 — with ClickHouse 25; the gateway's SDK ingestion over OTLP was
unchanged by the upgrade)
(per-turn cost/latency) and `grafana/otel-lgtm` (OTel → Tempo/Prometheus/Loki/Grafana) stand up
via `pnpm nx up-observability infrastructure-as-code` (LangFuse :3030, Grafana :3002, OTLP
:4317/:4318). A **dev-mode Vault** is NOT part of this profile: it lives in the `auth` stack under
`--profile vault`, and exists only to exercise the gateway's optional, fail-open Vault reader. It is
not the production secret store — Komodo Variables are, and production Vault is deployed dormant
([ADR-0001](../decisions/ADR-0001-prod-secrets-management.md)); per-user model/TMDB keys are never
centralized anywhere (see [PRD-Vault.md](../proposals/PRD-Vault.md)). **OPA** (agent authz — token-exchange + ui-action policies
in `infrastructure-as-code/opa/policies/`, served with `--watch`; env `OPA_URL`; unset = fall
back to allow / TS authorizer) and **Unleash** (feature flags `mcm.agent.kill-switch`,
`mcm.agent.frontier-escalation`, `mcm.agent.degrade`, all default-off; SDK URL =
`UNLEASH_URL` + `/api`, token `UNLEASH_API_TOKEN`; unset or unreachable = every flag takes the
declared default in its record under [`feature-flags/`](../../feature-flags/README.md), feature 122;
switching one in production: [feature-flags.md](feature-flags.md);
there are no env-var flags) also run under `--profile observability` (:8181 and :4242
respectively). All gateway instrumentation is **env-gated → no-op by default** (SC-005
additive): `LANGFUSE_*`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `VAULT_ADDR/TOKEN`, `OPA_URL`,
`UNLEASH_URL`/`UNLEASH_API_TOKEN`, the `AGENT_PER_TURN_COST_BUDGET_USD`/`AGENT_TURN_LATENCY_BUDGET_MS`
budgets, and `AGENT_ERROR_RATE_*` (the error-rate circuit breaker). Verify SC-008 live (needs the
profile + `ANTHROPIC_API_KEY`): `MODEL_PROVIDER=anthropic ANTHROPIC_API_KEY=… LANGFUSE_PUBLIC_KEY=pk-lf-mcm-dev-0000000000000000 LANGFUSE_SECRET_KEY=sk-lf-mcm-dev-0000000000000000 pnpm nx test:integration movie-assistant -- -k observability_sc008`.
See `agents/movie-assistant/.env.local.example` for all the vars.

## Audit (Control Tower) — separate `--profile audit`

OpenSearch (append-only agent audit sink,
index `mcm-agent-audit`) is **not** part of `--profile observability` — it runs under its own
profile: `pnpm nx up-audit infrastructure-as-code` (HTTPS `:9200`, self-signed). **Heap is pinned to
1 GB via `OPENSEARCH_JAVA_OPTS=-Xms1g -Xmx1g`** in
`infrastructure-as-code/docker/opensearch/compose.yaml` — required to prevent the 4 GB default
from OOM-killing the container on a dev box. First-time setup: `docker volume create
agent-audit-opensearch-v3-data` (and `agent-audit-opensearch-snapshots`) then `bash infrastructure-as-code/docker/opensearch/init-audit-user.sh`
(idempotent; creates the write-only `agent-audit` role + user: can index, cannot read/delete).
Env: `OPENSEARCH_URL`, `OPENSEARCH_USERNAME`, `OPENSEARCH_PASSWORD` — all env-gated; when unset,
the Python `src/audit_sink.py` and BFF `audit-sink.ts` log audit events only (no OpenSearch
write). `OPENSEARCH_INSECURE_TLS=true` — opt-in BFF flag (default OFF, never set in production):
when truthy + `OPENSEARCH_URL` is `https://`, the BFF uses `node:https` with
`rejectUnauthorized: false` for the audit POST (scoped to that one request, never touches
`NODE_TLS_REJECT_UNAUTHORIZED` globally) — required for the dev self-signed cert.
Not part of the normal dev stack — config-deployable only.

> **SC-004 + OTel spans — "name-only" is necessary but NOT sufficient.** `start_as_current_span(...)` defaults `record_exception=True` AND `set_status_on_exception=True`; **both embed `str(exc)`** into the exported span (an `exception` event message + the status description). An `httpx.HTTPStatusError` (from `raise_for_status` on a 4xx/5xx) stringifies the request URL — and web-api-mcp's TMDB key (now the **per-user** v3 key, forwarded per request as `X-TMDB-Key`) rides that URL as `?api_key=…`, so the credential reached the trace on any TMDB error. The static token-leak scan (T031) **cannot** see this (it's runtime exception recording, not a logged variable). The MCP `tool_span` wrappers therefore pass `record_exception=False, set_status_on_exception=False` (regression-tested via an in-memory span exporter). **Rule: any `start_as_current_span` around credential-bearing I/O MUST disable exception recording.** Likewise, any **Vault-backed** secret that survives (e.g. the gateway's `AGENT_GATEWAY_CLIENT_SECRET` — `hvac` is sync/blocking) MUST be resolved ONCE at startup and cached — never per async tool call (it stalls the event loop). (Note: web-api-mcp no longer resolves a Vault/shared TMDB key at all — the per-request `X-TMDB-Key` is the sole source; see [PRD-Vault.md](../proposals/PRD-Vault.md).) (implementation-review 2026-06-09.)

## Agent-layer testing gates (constitution §Evaluation + §Agent Security)

- The **golden-pair regression suite gates agent deployment** — `LLM_CASSETTE_MODE=replay
  pnpm nx test:golden movie-assistant` is the mergeable, keyless CI gate (replays recorded Claude
  responses; drift → `CassetteMissError`); a live-Claude record run is the pre-deploy gate.
- The **SC-004 token-leak scan** must pass — it runs inside `pnpm nx test movie-assistant`
  (AST-scans the agent + both MCP source trees for any logged token-named variable).
- Integration tests run against **real** MCP servers + real `mc-service` (never mock the
  dependency under integration); CI cassettes **only** the LLM dimension (T032).
- **E2E for agent flows must navigate IN-APP, never deep-load a collection before driving the
  dock** (a fresh deep-load of a non-home route resets the CopilotKit agent — research R15).
- CI: the `agent-gates` job in `.forgejo/workflows/guardrails.yml` runs lint + unit (leak-scan) +
  golden replay (keyless). The live-model golden gate is `pnpm nx test:golden-live movie-assistant`
  (`MCM_REQUIRE_LIVE_MODEL=1`, so a missing key fails rather than skips), run by
  `.forgejo/workflows/cd-deploy.yml` and blocking promotion.
- **Mobile agent E2E runs in CI, not locally** — see [android-emulator.md](android-emulator.md).
- **A node-level test passing does NOT mean the graph-level path works (047 PR A).** Calling a node
  function directly bypasses every supervisor guard and every stage-continuation check — the
  zero-rip-quality path was "verified" that way, passed, and still **failed through the full
  graph** because a guard escaped the turn before the node was ever reached. **If a change touches
  routing, a guard, or a `*_stage`, drive `build_graph(...)` — not the node.** Keep the node test
  for the node's own logic; it is not evidence about the path.
- **Writing a `build_runtime_graph(..., force=True)` test? Stub EVERY model seam, and assert the
  test reached its subject (047 FR-039).** `RuntimeNodeConfig` carries **three separate** extraction
  seams — `extract` (curator/search), `plan` (organizer) and `query_extract` (query). Stubbing only
  `extract` leaves the other two on their real model-backed defaults, which **raise**, which
  degrades the turn *before any tool call happens* — so the test passes while exercising nothing.
  Four of eight tests in `test_failed_reads.py` did exactly that on first run, and a fifth asserted
  against a tool name that does not exist (`write_spreadsheet`; the real one is `build_workbook`),
  so it could not fail either. The fix is structural and worth copying: a
  `_assert_reached_the_failing_read` guard that fails any test whose subject was never called. Also
  set `spreadsheet_mcp_url` — without it the import/export nodes answer *"isn't available right
  now"* and never read anything.
- **Watch the SKIP COUNT, not just the pass count.** The agent integration tier silently skips
  whatever MCP server is down, and a skipped test reads as a pass: `89 passed / 17 skipped` was
  reported as verification when the same suite with every server up is `95 passed / 11 skipped` —
  and one of those six was a genuine break that reached CI. Run with `MCM_REQUIRE_LIVE_STACK=1`,
  which escalates a non-allowlisted skip to a failure naming the unreachable server.

## Moving the checkpoint store to PostgreSQL 19 (feature 120, once)

`movie-assistant-store-postgres` moved to PostgreSQL 19 in feature 120 (proposal #1269), the second of the
five databases, one stack per pull request. 19 does **not** start on an 18 data directory, so the merge mounts
a **new** external volume, `movie-assistant-store-postgres-v19-data`; the 18 volume,
`movie-assistant-store-postgres-data`, stays untouched as the rollback. Shape and reasons:
[specs/120-postgres-19-upgrade/contracts/stack-move.md](../../specs/120-postgres-19-upgrade/contracts/stack-move.md);
the same steps moved the usage store ([dev-usage.md](dev-usage.md) §10).

**This database holds no application data.** The gateway checkpoints in memory (`BoundedInMemorySaver`, spec
102) and never opens `AGENT_DB_URL`; `backup.sh` says so too ("agent_db has no tables by design"). So no
writer is stopped and the assistant stays up until the redeploy. The procedure still dumps and pre-seeds, so
anything that IS there (a table nobody expected) moves with it, and pre-flight checks that nothing is
connected. The redeploy restarts the gateway, which drops in-flight conversations, as every agents deploy does.

**Merging the PR is the deploy, so the 19 volume is created and seeded BEFORE the merge.** Merging before step
3 fails the deploy safely (`external volume "movie-assistant-store-postgres-v19-data" not found`, 18 keeps
running). The pre-seed runs the official `postgres:19` image that `infrastructure-as-code/docker/postgres-19/Dockerfile`
is built `FROM`, by the same digest, because the host has no `mcm-postgres:19` until Komodo builds it.

Paste each block on its own and check its stated output. If a block opens a new shell, set `IMG`, `DIR`
and `Q` again first.

```sh
# Run on the prod host (`sudo machinectl shell prod@`) against the PROD rootless daemon; containers are
# Komodo-managed, so use their names, never a hand-run `docker compose`.
IMG='postgres:19.0-alpine3.25@sha256:5ff02674c0b20dbb699e58729e56619dec69c9f3f691f303b629c0326f552c89'
DIR=$HOME/120-agent-db-v19; mkdir -p "$DIR" && chmod 700 "$DIR"
# Every base table in every non-system schema with its row count (empty output = no tables).
Q="select table_schema||'.'||table_name, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %I.%I', table_schema, table_name), false, true, '')))[1]::text from information_schema.tables where table_schema not in ('pg_catalog','information_schema') and table_type = 'BASE TABLE' order by 1"

# ── 0. PRE-FLIGHT (read-only) ─────────────────────────────────────────────────────────────────────
docker ps --filter name=movie-assistant-store-postgres --format '{{.Names}}\t{{.Image}}\t{{.Status}}'   # healthy
docker exec movie-assistant-store-postgres psql -U agent -d agent_db -Atc 'show server_version'          # 18.x
docker volume ls --format '{{.Name}}' | grep '^movie-assistant-store-postgres'   # ONLY movie-assistant-store-postgres-data
docker exec movie-assistant-store-postgres psql -U agent -d agent_db -Atc \
  "select count(*) from pg_stat_activity where datname is not null and pid <> pg_backend_pid()"          # 0 (a 1 can be the health check: run it again)
docker exec movie-assistant-store-postgres psql -U agent -d agent_db -Atc "$Q" | tee "$DIR/counts-18.txt"; wc -l < "$DIR/counts-18.txt"   # expect 0 tables
docker pull -q "$IMG"
```

A non-zero connection count means something does use the database after all: stop and investigate before
going on (then also `docker stop movie-assistant-gateway` before step 2, and expect an assistant outage
until step 5).

```sh
# ── 2. DUMP the 18 instance ───────────────────────────────────────────────────────────────────────
docker exec movie-assistant-store-postgres pg_dumpall -U agent > "$DIR/agent-db-18.sql"
grep -c 'PostgreSQL database cluster dump complete' "$DIR/agent-db-18.sql"          # 1

# ── 3 + 4. CREATE the 19 volume and PRE-SEED it in a throwaway container ─────────────────────────
AGENT_DB_PASSWORD=$(docker exec movie-assistant-store-postgres printenv POSTGRES_PASSWORD)
echo "password length: ${#AGENT_DB_PASSWORD}"                                       # non-zero
docker volume create movie-assistant-store-postgres-v19-data
docker run -d --name agent-db-seed19 --network none \
  -e POSTGRES_USER=agent -e POSTGRES_PASSWORD="$AGENT_DB_PASSWORD" -e POSTGRES_DB=agent_db \
  -v movie-assistant-store-postgres-v19-data:/var/lib/postgresql "$IMG"
for i in $(seq 1 60); do
  docker exec agent-db-seed19 pg_isready -h 127.0.0.1 -U agent -d agent_db -q 2>/dev/null && { echo READY; break; }
  [ "$(docker inspect -f '{{.State.Running}}' agent-db-seed19)" = true ] || { echo EXITED; docker logs agent-db-seed19 2>&1 | tail -30; break; }
  sleep 2
done
```

```sh
# Only after READY.
docker exec agent-db-seed19 psql -U agent -d agent_db -Atc 'show server_version_num; show data_directory'   # 19xxxx, /var/lib/postgresql/19/docker
docker exec -i agent-db-seed19 psql -U agent -d postgres -q < "$DIR/agent-db-18.sql" > /dev/null 2> "$DIR/restore.err"
cat "$DIR/restore.err"     # EXACTLY: role "agent" already exists / database "agent_db" already exists
docker exec agent-db-seed19 psql -U agent -d agent_db -Atc "$Q" > "$DIR/counts-19.txt"
diff "$DIR/counts-18.txt" "$DIR/counts-19.txt" && echo COUNTS-EQUAL                 # MUST print COUNTS-EQUAL
docker stop agent-db-seed19 && docker rm agent-db-seed19                             # frees the volume
```

```sh
# ── 5. MERGE the PR, then redeploy `prod-movie-assistant` in Komodo EXPLICITLY ───────────────────

# ── 6. VERIFY (usually a new shell: set DIR and Q again) ──────────────────────────────────────────
docker ps --filter name=movie-assistant --format '{{.Names}}\t{{.Image}}\t{{.Status}}'   # store on mcm-postgres:19; all healthy
docker inspect movie-assistant-store-postgres --format '{{range .Mounts}}{{.Name}} -> {{.Destination}} {{end}}'
#                                     movie-assistant-store-postgres-v19-data -> /var/lib/postgresql  (nothing else)
docker exec movie-assistant-store-postgres psql -U agent -d agent_db -Atc 'show server_version'   # 19.x
docker exec movie-assistant-store-postgres psql -U agent -d agent_db -Atc "$Q" > "$DIR/counts-live19.txt"
diff "$DIR/counts-18.txt" "$DIR/counts-live19.txt" && echo LIVE-COUNTS-EQUAL        # MUST print LIVE-COUNTS-EQUAL
```

Then the app-level check: one assistant turn in the app answers normally.

**Rollback** (any time after step 5): *Closed 2026-12-20: the 18 volume was deleted after the soak (Afterwards
below), so this rollback is no longer possible; a restore now means a dump into a new 19 volume.* Revert the
merge in a pull request (`main` is protected), merge it, and redeploy `prod-movie-assistant`: 18 restarts on
`movie-assistant-store-postgres-data`, untouched. **Afterwards**: once 19 has run for a while, delete
`movie-assistant-store-postgres-data` and `$DIR`; neither is part of this procedure. **Done 2026-12-20**
([infra-image-scanning.md](infra-image-scanning.md)).