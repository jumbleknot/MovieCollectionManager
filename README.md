# MovieCollectionManager (MCM)

> Browse and manage your movie collections from the web or your phone — with an AI assistant that can add, organize, import, and export movies for you.

MCM is a multi-user, full-stack application for cataloging physical and digital movie collections. Each user owns one or more collections and can record media formats, movie metadata, and links to IMDB/TMDB; search and filter their library; and maintain a wishlist of titles to buy or upgrade. A built-in conversational assistant (LangGraph multi-agent) handles natural-language tasks like adding movies, retrieving TMDB metadata, and spreadsheet import/export.

The repository is also a working example of **spec-driven, AI-assisted development**: every feature flows through GitHub Spec Kit artifacts (spec → plan → tasks) governed by a repository [constitution](.specify/memory/constitution.md), with mandatory TDD and a fully self-hosted CI/CD pipeline. What that experiment has taught so far, with dated measurements, is in [docs/MCM-Learnings.md](docs/MCM-Learnings.md).

## Features

- **Collections & movies** — create and manage multiple collections per user; add movies with media formats, metadata, and external database links; case-insensitive duplicate protection
- **Search & filter** — full-text movie search, filterable browsing, cursor-paginated lists, per-user column visibility
- **Wishlist** — track movies you want to add or upgrade
- **AI assistant** — chat-driven add/organize/query/navigate, TMDB metadata retrieval, spreadsheet import/export, per-user model configuration (bring-your-own-Ollama or Claude)
- **Multi-user security** — Keycloak OAuth 2.0 + PKCE via a BFF (clients never see tokens), RBAC, collection-level ACLs, audit logging
- **Universal client** — one React Native/Expo codebase for web and Android

## Architecture

```mermaid
graph LR
    C[React Native / Expo app<br/>web + Android] -->|HttpOnly session cookie| B[BFF<br/>Expo Router API routes / Node]
    B --> K[Keycloak<br/>OAuth2 + PKCE, RBAC]
    B --> R[(Redis<br/>sessions)]
    B --> S[mc-service<br/>Rust / Axum, Clean Architecture]
    B --> G[Agent Gateway<br/>LangGraph + AG-UI]
    S --> M[(MongoDB)]
    K --> P[(PostgreSQL)]
    G --> MM[movie-mcp]
    G --> WM[web-api-mcp]
    G --> SM[spreadsheet-mcp]
    MM --> S
    WM --> T[TMDB]
    SM --> SR[(Redis<br/>scratch store)]
```

- **BFF pattern** — the client authenticates only with an opaque, `HttpOnly SameSite=Strict` session cookie; the BFF holds and refreshes all tokens and proxies every backend call.
- **mc-service** — Rust/Axum microservice in strict 4-layer Clean Architecture (Domain / Application / Adapters / API) with command/query handlers wired directly into Axum state and MongoDB persistence.
- **Agent layer** — a LangGraph supervisor served over AG-UI (reachable only through the BFF) drives three scoped MCP tool servers; models are environment-scoped (Ollama for dev/test, Claude for production).

See [docs/MCM-Architecture.md](docs/MCM-Architecture.md) for the full description and C4 diagrams.

## Tech Stack

| Area | Technology |
|---|---|
| Frontend | React Native 0.88, React 19.3, Expo SDK 58, Expo Router, Tamagui 3 (`@mcm/design-system`), CopilotKit 1.87 + AG-UI, TypeScript |
| BFF | Expo Router API routes (Node 26 container), Redis 8 sessions, Axios |
| Backend | Rust 1.100 (pinned), Axum 0.8, Tokio, CQRS-style command/query handlers, MongoDB 9 |
| AI agents | Python 3.14, LangGraph, FastAPI + AG-UI, MCP SDK 2.x, Langfuse / OpenTelemetry |
| Identity | Keycloak 26.8 on PostgreSQL 18 — OAuth 2.0 + PKCE, RBAC |
| Secrets | Komodo Variables in production ([ADR-0001](openwiki/decisions/adr-0001-prod-secrets-management.md)); Vault is deployed but dormant and agent-layer-scoped |
| Observability & audit | Langfuse 4 + ClickHouse 26 + RustFS (upstream, digest-pinned), Grafana `otel-lgtm`, OpenSearch 3 audit sink, OPA, Unleash |
| Monorepo & build | pnpm 12 workspaces + Nx 24 (JS/TS, Rust, and Python orchestrated through one task runner) |
| Testing | Jest, Playwright (web E2E), Maestro (mobile E2E), cargo test, pytest |
| CI/CD & security | Forgejo Actions (self-hosted), Renovate, Semgrep (SAST), OWASP ZAP (DAST), Trivy (twice-weekly image CVE sweep), secret-scanning gates |

## Repository Structure

```text
├── frontend/mcm-app/          # Universal Expo app + BFF (src/app, src/bff-server)
├── backend/mc-service/        # Rust movie-collection service (Clean Architecture)
├── agents/movie-assistant/    # LangGraph supervisor + AG-UI gateway
├── mcp-servers/               # movie-mcp, web-api-mcp, spreadsheet-mcp
├── packages/design-system/    # Shared Tamagui component library and tokens
├── api-specs/                 # OpenAPI 3.0.3 contracts (API-first)
├── infrastructure-as-code/    # Docker Compose stacks, Keycloak, Vault, observability, Komodo
├── specs/                     # Spec Kit feature folders (spec/plan/tasks per feature)
├── docs/                      # Architecture, PRDs, runbooks, decisions, templates (human-owned)
├── openwiki/                  # OKF knowledge wiki for coding agents (summaries + gotchas + links), refreshed in the same PR as its sources
├── scripts/                   # CI gates and dev utilities
├── security/                  # SAST, DAST, and image-scan configuration
├── .forgejo/workflows/        # CI/CD pipelines
└── AGENTS.md                  # The one instruction file for every coding assistant (CLAUDE.md imports it)
```

## Getting Started

There are two supported environments. **The dev container on a Docker Sandbox microVM is the default** — it carries the entire toolchain and is what this project is developed in day to day. Install the native host toolchain only if you need the Android emulator or native mobile builds.

### Recommended — dev container on Docker Sandbox

```powershell
.\scripts\open-sandbox.ps1     # Windows PowerShell 5.1; pwsh is NOT required
```

This starts the microVM if it has idle-stopped (it stops ~30 s after the last session) and opens VS Code **directly inside the dev container** — replacing the four-step *Remote-SSH → Open Folder → Attach* route. Rust and its cargo tooling, Python via `uv`, Node 26 / pnpm / Nx, the Specify CLI, and `gh` are already baked into the prebuilt `mcm-devcontainer` image, so there is no toolchain to install and none to keep current by hand.

First-time setup of the sandbox itself: [docs/runbooks/devcontainer-sandbox.md](docs/runbooks/devcontainer-sandbox.md). What the container covers, what it deliberately does not, and the headless and Docker Desktop entry points: [Development environments](#development-environments) below.

### Alternative — native host toolchain

Needed only for the Android emulator and native mobile builds, which the microVM cannot host.

**Prerequisites**

- Node.js 26, pnpm (at the `packageManager` version, via `scripts/install-pnpm.sh`), Nx
- Rust — pinned to **1.100.0** by [rust-toolchain.toml](rust-toolchain.toml); `rustup` reads that file automatically for every `cargo`/`rustc` call in the repo, so there is no channel to choose
- Python 3.14 + uv (agent layer)
- Docker Desktop
- Android Studio + JDK 17 (mobile development only)

**Setup**

```bash
git clone <repo-url> && cd MovieCollectionManager
pnpm install

# One-time per machine: shared Docker networks, named volumes, and dev secrets.
# (Full list — including the agents/audit/observability profiles — in the local-dev runbook.)
docker network create backend-network
docker network create keycloak-network
docker network create movie-assistant-mcp-network

docker volume create keycloak-store-postgres-v19-data
docker volume create mc-service-store-mongo-data
docker volume create mcm-bff-cache-redis-data
docker volume create mcm-bff-store-mongo-data

node scripts/gen-dev-secrets.mjs
```

Full step-by-step host setup: [docs/runbooks/dev-environment-setup.md](docs/runbooks/dev-environment-setup.md).

### Run locally (either environment)

```bash
# 1. Bring up auth (Keycloak + Postgres) — required first
pnpm nx up-auth infrastructure-as-code

# 2. Optionally bring up the backend stack (mc-service + MongoDB + Redis)
pnpm nx up-mcm infrastructure-as-code

# 3. Start the app (press w for web, a for Android)
cd frontend/mcm-app && pnpm start
```

Full environment details, profiles, and endpoints: [docs/runbooks/local-dev.md](docs/runbooks/local-dev.md).

## Development environments

The repo ships a [Dev Containers](https://containers.dev/) definition (`.devcontainer/`, features 037/038/060) that runs the entire workshop — including the AI coding assistant — inside a disposable, isolated Linux container. **As of feature 060 that container is hosted on a Docker Sandbox microVM** rather than Docker-in-Docker:

- **Isolation first** — the assistant runs as a non-root user with no path to the host filesystem, SSH keys, or credential stores. Containers and test stacks build on the **microVM's own engine as siblings** (`docker-outside-of-docker`), behind a **deny-by-default egress policy enforced outside the VM** — which is what makes it cover sibling containers too, closing the gap the in-container firewall never could.
- **No credentials in the image** — the container's credentials are written to a runtime env file by `.devcontainer/gen-container-secrets-env.sh` rather than declared in `containerEnv`. The devcontainer CLI turns every `containerEnv` entry into an `ENV` instruction in the generated image, which is a permanent leak: measured on the derived image on 2026-09-19, all four values were present in `Config.Env` and in **three history layers**, readable by anyone who can read the image.
- **Faster, measurably** — the same five-stage bring-up takes **0.43×** the Docker-in-Docker wall-clock; `docker-build` alone went **1024 s → 293 s**, because a nesting level and the Windows filesystem are both out of the path.
- **Full toolchain, pre-provisioned** — Rust + cargo tooling, Python via `uv`, Specify CLI, Node 26/pnpm/Nx, and `gh` are baked into a prebuilt `mcm-devcontainer` image (pulled from the forge registry by digest, or built locally via `node scripts/build-devcontainer-image.mjs`), so nothing is reinstalled per session.
- **Fast** — budgets: cold first build < 5 min, warm recreate < 90 s, stop→start < 15 s; `cargo`/`pnpm`/`uv` caches persist across recreates on named volumes.
- **Shared by more than one session** — several assistant sessions can share one container, and they share its git index and checked-out branch. Commit from a `git worktree`, never from the shared checkout: a `git checkout -b`, `git add -A`, or `git stash` there rewrites what another session is mid-edit on. Procedure and the traps: [docs/runbooks/devcontainer.md](docs/runbooks/devcontainer.md).
- **Personal AI layer (optional)** — point the Dev Containers `dotfiles.repository` setting at your personal dotfiles repo to restore your Claude Code plugins/skills, RTK (built once from source in-container), and service logins; these persist on a personal-config volume, and the container is fully team-capable without them.

**Headless (run inside the VM, where the engine and the workspace clone live):**

```bash
ssh mcm.sbx
devcontainer up --workspace-folder /workspaces/mcm --config .devcontainer/sandbox/devcontainer.json
```

**Retained Docker Desktop path** (needed only for the Android emulator): VS Code → Command Palette → *Dev Containers: Clone Repository in Named Container Volume* → this repo's URL, using `.devcontainer/devcontainer.json`.

### Expo/Metro limitation — native mobile stays on the host

The dev container covers backend/API development, compose-based test stacks, the **web target**, and the **Metro bundler** (Node file crawler, hot reload). It never runs the **iOS Simulator** (macOS-only), and whether it can run the **Android emulator** depends on the path:

| Path | Android emulator |
|---|---|
| **Docker Sandbox microVM** (default) | ❌ **never** — no nested virtualization, so `/dev/kvm` cannot exist |
| Docker Desktop / DinD (retained) | ✅ headless with hardware accel, via the host's `/dev/kvm` |
| CI | ✅ and the **recommended** route for agent flows |

How to develop the Expo app from inside the container:

- **Web** — run `pnpm start` in-container and open the forwarded `localhost:8081` in a host browser (ports `8081` Metro/web/dev-BFF, `8082` containerized BFF, and `8099` Keycloak are forwarded; the legacy Expo `19000/19001/19006` ports are unused by SDK 58).
- **Physical device** — point Expo Go / a dev build at the in-container Metro server over LAN; if LAN routing to the container isn't available, use the documented **Expo tunnel fallback** (`pnpm start --tunnel`).
- **Emulator / native builds** — switch to the host for `expo run:android`, APK builds, and `pnpm nx e2e:mobile`; mobile agent E2E flows run in CI regardless (see [docs/runbooks/android-emulator.md](docs/runbooks/android-emulator.md)).

The **Android emulator is the one documented exception** and the sole reason the Docker Desktop path is retained: the microVM offers no nested virtualization, so `/dev/kvm` cannot appear there however the container is configured. `scripts/devcontainer-android.sh` refuses legibly and names both remaining routes (CI, or the retained Docker Desktop container) rather than failing as if broken.

Verification scripts under `.devcontainer/verify/` prove host isolation, the engine seam, cache persistence, and toolchain completeness. Full procedure: **[docs/runbooks/devcontainer-sandbox.md](docs/runbooks/devcontainer-sandbox.md)** (the sandbox path) and [docs/runbooks/devcontainer.md](docs/runbooks/devcontainer.md) (the retained Docker Desktop path).

## Development

All tasks run through Nx from the repo root — never npm/yarn, and never the underlying tools directly:

```bash
pnpm nx test mcm-app                   # frontend unit tests
pnpm nx test mc-service                # Rust unit + integration tests
pnpm nx lint mcm-app                   # ESLint
pnpm nx lint mc-service                # clippy
pnpm nx e2e mcm-app                    # web E2E (Playwright)
pnpm nx e2e:mobile mcm-app             # mobile E2E (Maestro, emulator required)
pnpm nx run-many --targets=test,lint   # everything cacheable
```

Contributions follow spec-driven development: a feature starts as a `specs/NNN-name/` spec and plan, tests are written and verified failing before implementation (TDD is non-negotiable), and all work must comply with the [constitution](.specify/memory/constitution.md).

## Developer Tools

The AI-assisted workflow relies on a standard set of tooling (all pre-provisioned in the dev container; install natively per the steps below if working on the host). Full step-by-step host setup: [docs/runbooks/dev-environment-setup.md](docs/runbooks/dev-environment-setup.md).

### Core

- **Claude Code** + the [Claude Code for VS Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code) extension — the AI coding assistant this project is built with
- **Specify CLI** (GitHub Spec Kit) — drives the spec → plan → tasks workflow: `uv tool install specify-cli --from git+https://github.com/github/spec-kit.git`
- **RTK (Rust Token Killer)** — mandatory transparent CLI proxy that compresses command output before it reaches the assistant's context (~89% token savings): `cargo install --git https://github.com/rtk-ai/rtk && rtk init -g`; verify with `rtk gain` (> 80% required)
- **gh** (GitHub CLI) and **EAS CLI** (`pnpm add -g eas-cli`) for forge/mirror and Expo builds

### VS Code extensions

- [rust-analyzer](https://code.visualstudio.com/docs/languages/rust) — Rust language support
- [Nx Console](https://marketplace.visualstudio.com/items?itemName=nrwl.angular-console) — Nx target discovery and running
- [Dev Containers](https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-containers) — containerized development (see above)

### Claude Code plugins & skills

| Area | Plugin / skill |
|---|---|
| Rust | `rust-analyzer-lsp` (claude-plugins-official), `rust-skills` (actionbook/rust-skills) |
| React Native / Expo | `react-native-best-practices`, `upgrading-react-native` (callstackincubator/agent-skills), `expo/skills` |
| Nx | `nx-ai-agents-config` skill (`pnpm dlx skills add nrwl/nx-ai-agents-config`) |
| Python / AI | `pyright-lsp`, `ai` (Pydantic AI, claude-plugins-official), `langsmith-tracing` (langchain-ai), `langchain-community` (Codeblockz) |
| General dev | Frontend Design, Superpowers, Context7, Code Review, Security Guidance |

### Cargo utilities

Supply-chain and code-quality helpers used across the workflow: `cargo-audit`, `cargo-deny`, `cargo-outdated`, `cargo-machete`, `cargo-semver-checks`, `cargo-geiger`, `cargo-expand`, `cargo-bloat`, `cargo-mutants`, and `cargo-llvm-cov` for coverage.

## Testing & Quality

- **Coverage is a required check, `app-ci / coverage`**, judged against [`scripts/coverage-policy.json`](scripts/coverage-policy.json): at least 80% of the lines a PR adds or changes in a project (50% for shell files — routes, layouts, entry points) must be run by that project's gated tiers, and no project's gated figure may fall below its floor, which ratchets up as coverage rises. Informational tiers (live-model, web E2E) are measured and shown but carry no target.
- Unit, integration (real dependencies — no mocks), and E2E suites repeated across web and mobile clients
- **The agent E2E suite is split by tier.** Tests tagged `@gate` block a merge; tests tagged `@model-decision` — whose assertions turn on what the model chose to do — run non-blocking on `main` and on dispatch, publishing their own counts. The selection is `E2E_TIER` in `playwright.config.ts` (deliberately in the config, not a CLI flag), and a separate guard — `scripts/__tests__/agent-test-classification.test.mjs` — fails on any agent test carrying neither tag, so an unclassified test is a failure rather than a silent default and nothing leaves the gate without a tier that runs it.
- CI gates on every push/PR: secret scan, naming conventions, SAST + dependency SCA, and DAST (when the app or its scan config changes) — plus a twice-weekly (Tue/Fri) third-party image CVE sweep whose risk-allowlist entries can carry expiry dates and are re-triaged on schedule.

## Security

Highlights: BFF token custody (no tokens in the client), deny-by-default centralized authorization, structured logging with PII redaction and append-only audit streams (OpenSearch 3), externalized secrets (no credentials in git — CI-enforced, with Komodo Variables as the sanctioned production mechanism per [ADR-0001](openwiki/decisions/adr-0001-prod-secrets-management.md)), and RFC 9457 error responses. See the constitution's Security section for the complete policy.

## Roadmap

- Web search for where to buy wishlist movies
- NFO file creation and updates
- Media-format scraping from digital movie files (ffprobe/ffmpeg)

## License

See [LICENSE](LICENSE).
