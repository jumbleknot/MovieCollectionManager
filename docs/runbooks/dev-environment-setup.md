# Runbook: Developer Environment Setup

> How to set up a **host** development machine for MovieCollectionManager and the day-to-day
> code workflows that aren't infrastructure operations. For the fully containerized alternative
> (everything below pre-provisioned in a disposable Linux container) see
> [devcontainer.md](devcontainer.md); to bring up the local stacks once the toolchain is
> installed, see [local-dev.md](local-dev.md).

The AI-assisted workflow relies on a standard toolchain. In the dev container it is all
pre-provisioned; on the host, install it once with the steps below.

## Prerequisites

| Tool | Version | Purpose |
|------|---------|---------|
| Node.js | 26 (LTS) — the major every image and CI `setup-node` pins (one major, enforced by `scripts/check-toolchain-consistency.mjs`); floor in root `package.json` `engines.node` | Frontend + BFF runtime |
| pnpm | installed with npm at exactly the version root `package.json` `packageManager` names (Node 26 bundles no Corepack) | JavaScript/TypeScript package manager |
| Nx | workspace (via `pnpm nx`) | Task runner (JS/TS + Rust + Python) |
| Rust | stable channel, exact release pinned by root `rust-toolchain.toml` (rustup applies it inside the repo) | mc-service |
| Python | 3.13 + `uv` | Agent layer, Specify CLI |
| Docker Desktop | 24+ | Infrastructure / test stacks |
| Open JDK | 17 | Android builds (mobile only) |
| Android Studio | SDK Platform 36 + Build Tools + Emulator (API 34 image) | Android builds/emulator (mobile only) |
| Keycloak | (containerized) | IAM — runs via the `auth` stack |

## Installation

### 1. Git + GitHub CLI

```bash
winget install --id GitHub.cli --source winget
gh auth login
```

Install [git](https://git-scm.com/downloads).

### 2. VS Code + AI assistant

1. Install [Visual Studio Code](https://code.visualstudio.com/download).
2. Install the [Claude Code for VS Code](https://marketplace.visualstudio.com/items?itemName=anthropic.claude-code) extension (preferred), and/or [GitHub Copilot Chat](https://marketplace.visualstudio.com/items?itemName=GitHub.copilot-chat).

### 3. Python toolchain (uv + Specify CLI)

1. Install [uv](https://docs.astral.sh/uv/getting-started/installation/) (Python package manager).
2. Install the Specify CLI (GitHub Spec Kit) in a new terminal:

   ```bash
   uv tool install specify-cli --from git+https://github.com/github/spec-kit.git@v1.4.2
   ```

   Install the release in `.specify/init-options.json` (`speckit_version`), which is also the
   `SPECKIT_VERSION` pin in `.devcontainer/toolchain.Dockerfile`. Add `--force` to replace an older
   install.

   [Spec Kit install details](https://github.com/github/spec-kit/blob/main/README.md#1-install-specify-cli).

3. Make PyYAML importable by the system `python3` (`python3 -m pip install --user pyyaml`, or the OS package
   `python3-yaml`). Spec Kit's agent-context hook reads its config with it, and without it the hook skips with
   exit 0 and leaves the plan pointer in `AGENTS.md` stale (item #1326). Check with `python3 -c "import yaml"`.

### 4. Docker Desktop

Install [Docker Desktop](https://docs.docker.com/get-started/get-docker/) and make sure it is running.

### 5. Rust

1. Install [Rust](https://www.rust-lang.org/tools/install) (`rustup`).
2. **Windows only** — install the C++ build toolchain that native crates link against:
   1. Download [Build Tools for Visual Studio](https://visualstudio.microsoft.com/visual-cpp-build-tools/).
   2. Run the installer and select the **"Desktop development with C++"** workload.
   3. Complete the install (~5–8 GB), then restart your terminal.
3. Set the stable toolchain, add the language server, and install the cargo utilities used across the workflow (supply-chain + code-quality helpers):

   ```bash
   rustup default stable
   rustup component add rust-analyzer
   cargo install cargo-audit cargo-deny cargo-outdated cargo-machete cargo-semver-checks cargo-geiger cargo-expand cargo-bloat cargo-mutants
   ```

   Coverage uses `cargo-llvm-cov` (CI installs a pinned release with `scripts/ci-install-cargo-llvm-cov.sh`; locally,
   `cargo install cargo-llvm-cov --locked` and `rustup component add llvm-tools-preview`).
4. Install the Rust Claude Code plugins from a Claude Code session:

   ```text
   /plugin install rust-analyzer-lsp@claude-plugins-official
   /plugin marketplace add actionbook/rust-skills
   /plugin install rust-skills@rust-skills
   /reload-plugins
   ```

5. Install the [rust-analyzer](https://code.visualstudio.com/docs/languages/rust) VS Code extension.

### 6. RTK (Rust Token Killer)

A transparent CLI proxy that intercepts, filters, and compresses terminal command output before
it reaches the assistant's context (~89% token savings — **mandatory** for AI-assisted sessions):

```bash
cargo install --git https://github.com/rtk-ai/rtk
rtk init -g
```

Verify with `rtk gain` (> 80% compression expected after the first test run).

### 6a. OpenWiki (OKF knowledge wiki generator — feature 043)

Generates and maintains the agent-facing knowledge wiki at `openwiki/`. Needed on the host only if
you intend to regenerate the wiki from this workspace; the dev container has it baked into the
toolchain image.

**Pin the same version the container image installs** (`.devcontainer/toolchain.Dockerfile`) — a
version skew between the two workspaces can produce structurally different bundles:

```powershell
pnpm add -g openwiki@0.11.0 mermaid jsdom
```

`mermaid` and `jsdom` are the generator's **optional** peer dependencies, and leaving them out fails
silently rather than loudly: from 0.5.0 OpenWiki embeds Mermaid diagrams by default and validates
every fence after a run, but without the real parser it falls back to a weaker built-in check and
rewrites any diagram it cannot verify into a plain `text` fence. The run still exits 0 and every gate
still passes — the only symptom is a diagram quietly downgraded to preformatted text. Install them
here for the same reason CI and the container image do.

Requires Node ≥ 22.22 (OpenWiki 0.5.x raised its own floor; the container is on Node 26). Configuration lives in `%USERPROFILE%\.openwiki\.env` — outside the repository,
so it cannot enter git.

> **Always invoke it through the Nx target, never the bare CLI:**
>
> ```powershell
> pnpm nx wiki-update infrastructure-as-code
> ```
>
> The target sets `OPENWIKI_TELEMETRY_DISABLED=1`. **OpenWiki reports usage telemetry to a
> third-party analytics host by default**, and unlike the dev container, the Windows host has no
> egress firewall to fall back on — so on this machine the Nx target is the only thing standing
> between a bare `openwiki` call and an outbound report. It also sets the provider and pinned model,
> so a direct call would silently use different settings.

**No new host environment variable is required by this feature.** The only host value it consumes is
`MCM_ANTHROPIC_API_KEY`, which you have already set for the dev container. If you want belt-and-braces
protection against an accidental bare invocation, you can additionally set
`setx OPENWIKI_TELEMETRY_DISABLED 1` — optional, not required.

Never run `openwiki --init`: `--update` creates the bundle when none exists, which is what avoids the
interactive onboarding wizard and the `~/.openwiki/.env` it would otherwise write.

Gate any regenerated bundle before committing it:

```powershell
pnpm nx okf-lint infrastructure-as-code
```

### 7. React Native / Expo (mobile toolchain)

Follow the [React Native environment setup](https://reactnative.dev/docs/set-up-your-environment). This project uses:

- Node.js **26** (LTS). CI and every Dockerfile pin a 26.x release; the root `package.json`
  `engines.node` floor is what `scripts/check-toolchain-consistency.mjs` enforces them against
- Open **JDK 17**
- Android Studio with **Android SDK Platform 36** (the `compileSdk` React Native's Gradle version
  catalog sets for the pinned `react-native`), SDK Build Tools, and Android Emulator with an
  **API 34** system image — the one the dev container bakes (`ANDROID_API` in
  `.devcontainer/toolchain.Dockerfile`)

Then:

1. **pnpm, at the `packageManager` version.** Node 26 no longer bundles Corepack, so install pnpm
   with npm — at exactly the version `packageManager` in the root `package.json` names, never
   `pnpm@latest`. This is the same thing every image and CI job does via `scripts/install-pnpm.sh`.
   Run it from the repository root:

   ```bash
   sh scripts/install-pnpm.sh   # bash/zsh; in PowerShell: npm install -g (node -p "require('./package.json').packageManager")
   node scripts/check-pnpm-version.mjs   # must pass: the pnpm on PATH is the packageManager version
   pnpm setup              # sets the global bin directory
   ```

   Do not check with `pnpm --version` inside the repository. There pnpm switches itself to the
   `packageManager` version and prints the pin, whatever is installed. Nested workspaces such as
   `tools/openwiki-generator` declare no `packageManager`, so `pnpm --dir <ws> …` (the sast audit, the
   openwiki generator install) runs on the **installed** pnpm. `scripts/check-pnpm-version.mjs` asks
   pnpm from an empty temp directory, and fails with both versions named when they differ. It also
   runs after every `install-pnpm.sh` install, and as its own step after that install in CI
   (item #1025). Re-run it after any global pnpm change on the host. On the shared `kvm` CI host,
   jobs install pnpm into a job-private `PNPM_PREFIX` and never globally, because another
   project's runner shares the `ci` user's tool cache (item #1144).

2. **EAS (Expo Application Services):**

   ```bash
   pnpm add -g eas-cli
   ```

   [Create an Expo account and log in](https://docs.expo.dev/get-started/set-up-your-environment/?mode=development-build#create-an-expo-account-and-login).

3. **React Native / Expo Claude Code plugins:**

   ```text
   /plugin marketplace add callstackincubator/agent-skills
   /plugin install react-native-best-practices@callstack-agent-skills
   /plugin install upgrading-react-native@callstack-agent-skills
   /plugin install expo/skills
   /reload-plugins
   ```

### 8. Other Claude Code plugins

Frontend Design, Superpowers, Context7, Code Review, Security Guidance, `pyright-lsp`,
`ai` (Pydantic AI, claude-plugins-official), `langsmith-tracing` (langchain-ai),
`langchain-community` (Codeblockz).

### 9. Clone + Nx

```bash
git clone https://github.com/jumbleknot/MovieCollectionManager.git
cd MovieCollectionManager
pnpm install                                  # installs Nx + all workspace deps
pnpm dlx skills add nrwl/nx-ai-agents-config  # configure Nx for AI assistants
```

The Nx plugins (`@nx/expo`, `@monodon/rust`, `@nx/playwright`, `@nxlv/python`) are already
declared in the workspace `package.json`, so `pnpm install` provisions them — no per-plugin
`nx add` needed. Install the [Nx Console](https://marketplace.visualstudio.com/items?itemName=nrwl.angular-console) VS Code extension for target discovery.

### 10. Docker networks, volumes, and Keycloak

Create the shared external networks and named volumes the stacks expect, then generate
per-machine secrets — the authoritative, full list lives in
[local-dev.md](local-dev.md#local-dev-infrastructure):

```bash
docker network create backend-network
docker network create keycloak-network
docker network create movie-assistant-mcp-network
# + the named volumes and `node scripts/gen-dev-secrets.mjs` — see local-dev.md
```

Bring up Keycloak with `pnpm nx up-auth infrastructure-as-code`; the dev realm (with clients,
roles, and test users) is **auto-imported** on first start — there is no separate realm-seed
script to run. Compose details: [keycloak/README.md](../../infrastructure-as-code/docker/keycloak/README.md).

Then start the app: `cd frontend/mcm-app && pnpm start` (press `w` for web, `a` for Android).
Full bring-up ordering, profiles, and env-var tables: [local-dev.md](local-dev.md).

## Working in the codebase

### Adding a new mc-service endpoint

mc-service is strict 4-layer Clean Architecture (Domain → Application → Adapters → API); outer
layers import inner, never the reverse. Full layer reference:
[MCM-Architecture.md](../MCM-Architecture.md). To add an endpoint, touch the layers inside-out:

1. **Domain** (`src/domain/`) — add entity fields or a validation `Specification<T>`.
2. **Application** (`src/application/`) — add the `Command`/`Query` struct + handler in
   `commands/` or `queries/`; add the method to the repository port in `ports/`.
3. **Adapters** (`src/adapters/mongodb/`) — implement the new port method (BSON ↔ domain).
4. **API** (`src/api/`) — add the Axum handler, register the route in `router.rs`, and wire the
   handler into `AppState` in `state.rs`.

Unit tests live **inline** in the same source file (`#[cfg(test)] mod tests { ... }`);
integration tests live in `backend/mc-service/tests/integration/`.

### Coverage

Coverage is judged by the required `app-ci / coverage` check against
[`scripts/coverage-policy.json`](../../scripts/coverage-policy.json), the one place its bars, floors and
tier statuses are set: 80% of the lines a PR changes in a project (50% for shell files) must be run by
the project's gated tiers, and each project's gated figure must stay at or above its floor. Informational
tiers are measured and shown but carry no target. Each tier writes `coverage/<project>/<tier>/lcov.info`
through its Nx `coverage` configuration:

```bash
pnpm nx run design-system:test:coverage --output-style=static
pnpm nx run mcm-app:test:coverage --output-style=static -- --maxWorkers=1
pnpm nx run movie-mcp:test:coverage --output-style=static          # likewise spreadsheet-mcp, web-api-mcp
pnpm nx run mc-service:test:unit:coverage --output-style=static
LLM_CASSETTE_MODE=replay pnpm nx run movie-assistant:test:golden:coverage --output-style=static
node scripts/coverage-gate.mjs --results coverage --base origin/main   # the check itself, over what you measured
```

Lint is separate: `pnpm nx lint mcm-app` (zero errors), `pnpm nx lint mc-service` (clippy, zero warnings).

> **mc-service unit-test coverage alone is ~29%** — by design. Clean Architecture pushes the
> MongoDB adapter and Axum API layers behind integration tests, so mc-service's gated figure combines
> unit **and** integration (a line counts when either ran it). Don't read the unit-only number as a
> regression.

## See also

- [local-dev.md](local-dev.md) — bring up the four Compose stacks, profiles, env-var tables
- [devcontainer.md](devcontainer.md) — the containerized alternative to this whole setup
- [e2e-testing.md](e2e-testing.md) / [android-emulator.md](android-emulator.md) — test harnesses
- [MCM-Architecture.md](../MCM-Architecture.md) — full architecture + C4 diagrams
