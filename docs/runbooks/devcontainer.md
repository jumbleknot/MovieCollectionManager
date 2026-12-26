# Runbook: Containerized Dev Environment (feature 037)

> **This runbook covers the Docker Desktop / Docker-in-Docker (DinD) dev container** — the
> privileged container with a nested Docker engine, opened from VS Code on the Windows host. It is
> **retained for one reason: the Android emulator**, which needs `/dev/kvm`. The primary AI-assisted
> development environment (feature 060) is a **dev container inside a Docker Sandbox microVM**, which
> provides no nested virtualization (gate R2, resolved negative) — so mobile E2E that must run locally
> runs on this path, and everything else (web E2E, integration, the agent stack, day-to-day assistant
> work) runs on the sandbox, which measured **0.43×** the wall-clock of this path across five stages
> (`docker-build` alone went 1024 s → 293 s). The sandbox's operating manual is
> **[devcontainer-sandbox.md](devcontainer-sandbox.md)** (lifecycle, egress triage, the engine seam,
> networking, the one-step launch) with **[devcontainer-sandbox-lifecycle.md](devcontainer-sandbox-lifecycle.md)**
> (templates, recreate, disk).
>
> **Applying to BOTH paths:**
>
> - **the credential rule** — [§ Host env vars](#host-env-vars-forwarded-via-localenv-mcm_devcontainer_image-forge_registry_host-mcm_anthropic_api_key-tmdb_api_key-mcm_forge_token-mcm_forge_issue_token)
>   below. AI-assisted coding runs on the **Claude Max subscription**; `MCM_ANTHROPIC_API_KEY` exists
>   only for the movie assistant and OpenWiki, and `ANTHROPIC_API_KEY` must never be set in *any*
>   environment. This is the first gate in `AGENTS.md`.
> - the toolchain image contents and the `${localEnv}` forwarding mechanics;
> - the worktree rule, the Playwright-in-a-container E2E recipe, and the Claude Code config/persistence
>   notes, each of which says where it was measured.
>
> **Specific to this path:** the in-container `init-firewall.sh` egress firewall (the sandbox does not
> run it — egress there is enforced host-side by sandbox policy, D-18), the nested engine and its
> `dind-var-lib-docker-*` volume, and the VS Code / Docker Desktop client tweaks. Do not apply a DinD
> remedy to a sandbox symptom — the triage order is inverted there (host policy first, see the sandbox
> runbook § 3).

## Local Ollama for free agent-flow churn (feat devcontainer-ollama)

> **Docker Desktop path.** On the sandbox, `host.docker.internal` behaves differently and the
> reasoning below does not transfer: Docker's *implicit* entry resolves to a link-local `fe80::1`
> and is unreachable, while the gateway's explicit `--add-host host.docker.internal:host-gateway`
> resolves to the bridge gateway and works. From the dev container itself, use **`localhost:11434`** —
> under `--network=host` a sibling's published port *is* localhost. See
> [devcontainer-sandbox.md § 6](devcontainer-sandbox.md).

Heavy agent-flow iteration on the Anthropic API is expensive, and an Ollama on the Windows host cannot
serve it: under nested DinD, `host.docker.internal` resolves to the dev container, not Windows (that
host Ollama was the free dev-model path before DinD broke the reach). **So Ollama runs in the dev
container.** `scripts/devcontainer-ollama.sh` runs at `postStartCommand` and:

- brings up `infrastructure-as-code/docker/dev-ollama.compose.yaml` — a `dev-ollama` container
  publishing `0.0.0.0:11434` (0.0.0.0, not loopback: a nested container reaches the bridge gateway);
- pulls `qwen2.5` once into the `dev-ollama-models` volume (backgrounded; ~4.7 GB one-time).

The agent gateway already targets `host.docker.internal:11434` (its compose default + an `extra_hosts:
host-gateway` mapping), which resolves to the dev container → it reaches `dev-ollama` with **no gateway
change, no image rebuild, and no firewall change** (the container's model pull rides dockerd's FORWARD
chain, which `init-firewall` leaves alone). Bring the agent stack up with the default
`MODEL_PROVIDER=ollama` and flows run locally.

**Verify:** `curl -s localhost:11434/api/version`; `docker exec dev-ollama ollama list`; and from the
gateway's vantage `docker run --rm --add-host=host.docker.internal:host-gateway curlimages/curl -s
http://host.docker.internal:11434/api/version`.

**Gotchas:** CPU inference (no GPU passthrough yet) — fine for `qwen2.5` (7b), slow for `qwen2.5:32b`
(pull by hand only if needed). A **Docker CDN blob timeout** on `docker compose up` is the CDN-IP-vs-
firewall-ipset drift — re-apply the firewall (`sudo env FORGE_REGISTRY_HOST=… bash
.devcontainer/init-firewall.sh`) to re-resolve the CDN IPs, then retry. GPU passthrough (WSL2 +
nvidia-container-toolkit) is a future optimization if CPU churn is too slow.

> Daily-use and operational reference for the disposable Linux **dev container** on its Docker
> Desktop / DinD path (the sandbox path has its own runbook, above). The portable asset is the
> committed [`.devcontainer/`](../../.devcontainer/) directory; this runbook is the how-to. Feature spec chain: [specs/037-containerized-dev-env/](../../specs/037-containerized-dev-env/).

## Why this exists (one line)

Give Claude Code a throwaway Linux container to run inside, so the agent's blast radius is the
container — **not** the Windows host's files, credentials, or SSH keys.

## Security posture — stated honestly (FR-011 / SC-008)

This section describes the Docker Desktop / DinD path. On the sandbox path the nested engine runs
inside the microVM rather than in a privileged container on Docker Desktop's WSL2 layer, and egress is
enforced host-side — see [devcontainer-sandbox.md](devcontainer-sandbox.md) § 3.

This environment provides **two different strengths** of isolation. Do not conflate them:

- **Host-filesystem / credential / SSH isolation: STRONG.** The container mounts no Windows user
  profile, no host `~/.ssh`, no host credential store, and no host Docker socket. On the
  **named-volume path** (recommended) source lives on a Linux volume with nothing from `E:\`
  reachable; on the **bind-mount path** (plain "Reopen in Container") only the project folder is
  exposed — never the rest of `E:\`, the user profile, or credentials. Either way a compromised
  dependency or errant agent command cannot read or write the host beyond (at most) the project it
  is already working on.
- **Container-engine isolation: MODERATE.** In-container Docker (the `docker-in-docker` feature)
  requires the container to run **`privileged`**. A privileged-container escape can reach the
  shared Docker Desktop WSL2 virtualization layer and thus the host engine. This is the true
  ceiling on Windows + Docker Desktop and is accepted deliberately.
- **Network egress: default-DENY with an allowlist.** [`init-firewall.sh`](../../.devcontainer/init-firewall.sh)
  drops all outbound traffic except DNS, the host/bridge subnet, and an allowlist (Anthropic API,
  GitHub, npm, and the container-image registries DinD pulls from). This shrinks the exfiltration
  blast radius even inside the container.

**This environment runs with elevated privileges (`privileged`, for DinD). We do not claim
otherwise.** Strong engine isolation (a rootless nested engine such as Sysbox) is Linux-host-only
and out of scope on this workstation; revisit only if the environment moves to the homelab Linux
host.

> Docker Desktop **Enhanced Container Isolation (ECI) must stay OFF** — it is incompatible with the
> `docker-in-docker` feature ([devcontainers/features#1319](https://github.com/devcontainers/features/issues/1319)):
> ECI + DinD fails with `mount: /sys/kernel/security: permission denied`.

## Prerequisites

- Windows 11 + **Docker Desktop must already be RUNNING with its Linux engine ready** (WSL2 backend),
  ECI off, **before** you Reopen/Rebuild in Container. If the engine isn't up, the open fails with
  `failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine … The system
  cannot find the file specified.` VS Code then auto-launches Docker Desktop, but that first attempt
  loses the race — wait for the whale icon to go steady ("Docker Desktop is running", ~30–60 s) and
  retry. Common trigger: the first open right after a reboot.
- VS Code + **Dev Containers** extension (`ms-vscode-remote.remote-containers`) — the daily driver.
- Host Node ≥ 18 to install the headless/portability runner: `npm install -g @devcontainers/cli`.
- A host-only sentinel for the isolation proof: `C:\Users\Steve\HOST-ONLY-MARKER.txt` (must NOT be
  readable inside the container).

### Two VS Code-client tweaks required on Docker Desktop + WSL2 (validated 2026-07-11)

The VS Code Dev Containers extension injects two host-side conveniences that **break a privileged
DinD container** on this setup. Neither shows up under the headless `@devcontainers/cli` (which is
why they only surfaced in VS Code). One is a user setting; the other is already fixed in the
committed config.

1. **Wayland socket mount → set `"dev.containers.mountWaylandSocket": false`** in VS Code **User**
   settings. VS Code otherwise bind-mounts the WSLg Wayland socket from the `Ubuntu` WSL distro
   (`\\wsl.localhost\Ubuntu\...`); if Docker Desktop's WSL integration for that distro is off, the
   `docker run` is refused with `accessing specified distro mount service: stat
   /run/guest-services/distro-services/ubuntu.sock: no such file or directory`, and the container
   never starts. (Alternative: enable Docker Desktop → Settings → Resources → WSL Integration →
   **Ubuntu**.) We don't need GUI forwarding, so disabling the mount is the clean fix.
2. **Docker credential helper (fixed in-config).** VS Code writes
   `"credsStore": "dev-containers-<id>"` into `~/.docker/config.json`, but that helper is a
   host-side binary absent in the container — so the **in-container** `docker pull` fails with
   `error getting credentials - err: exit status 255`. The committed config sets
   `containerEnv.DOCKER_CONFIG=/home/coder/.docker-dind` (a clean dir) so the inner DinD docker CLI
   ignores that helper. No action needed; just don't remove it.

### Host env vars forwarded via `${localEnv}` (MCM_DEVCONTAINER_IMAGE, FORGE_REGISTRY_HOST, MCM_ANTHROPIC_API_KEY, TMDB_API_KEY, MCM_FORGE_TOKEN, MCM_FORGE_ISSUE_TOKEN, MCM_USAGE_INGEST_URL, MCM_USAGE_TOKEN_URL, MCM_USAGE_GRAFANA_URL)

`devcontainer.json` forwards a few HOST env vars into the container (build arg + `containerEnv`) via
`${localEnv:VAR}` so no host-sensitive value enters git. **The extension reads them from the VS Code
process's environment** — so setting one is not enough; VS Code must be *relaunched with that value
already in its environment*, and the container recreated.

- **`MCM_ANTHROPIC_API_KEY`** — needed for the movie-assistant agent's Anthropic model backend and
  the **golden cassette RE-RECORD** path (golden's surface is Claude — the code defaults, `claude-haiku-4-5` for the
  supervisor and `claude-sonnet-5` for the specialists since feature 075; replay is keyless). One cassette
  (`topic-confinement.qwen2-5.json`) is keyed to **qwen2.5** and an Anthropic key CANNOT regenerate
  it — that one needs a local Ollama, and the keyless merge gate replays it because `guardrails`
  sets no `MODEL_PROVIDER` and so resolves the Ollama tier. The **Windows host's** Ollama is
  unreachable from the containerized gateway (the nested-DinD `host.docker.internal` resolves to the
  dev container, not the Windows host); the in-container `dev-ollama` is reachable — see
  [Local Ollama](#local-ollama-for-free-agent-flow-churn-feat-devcontainer-ollama) and the probe in
  [§ 1 of Running the stacks](#1-bring-up-the-stacks). Anthropic is the model path CI uses;
  `api.anthropic.com` is in the `init-firewall.sh` allowlist.
  Use a real `sk-ant-…` **API key** (pay-per-token) — this is NOT your Claude Code subscription login.

  > ### ★★★ SET `MCM_ANTHROPIC_API_KEY`, **NEVER** `ANTHROPIC_API_KEY` — on the host OR in here
  >
  > **Claude Code prefers `ANTHROPIC_API_KEY` over an existing subscription login whenever it finds
  > one in its environment.** There is no warning and nothing in the UI showing which is in use, so
  > an assistant session bills the pay-per-token API while a perfectly valid subscription sits
  > unused. **Measured 2026-08-16: ~$15 of unintended API spend in a single day**, on a workstation
  > where `oauthAccount` was present the whole time.
  >
  > This variable was called `ANTHROPIC_API_KEY` until feature 060 and was forwarded straight into
  > the container shell — so it hit *both* the host and the dev container. It is now carried under a
  > name Claude Code does not recognise and mapped back to `ANTHROPIC_API_KEY` **only at the point of
  > use**, each of which is a separate process or container running no assistant:
  >
  > | Consumer | How it gets the key |
  > | --- | --- |
  > | agent gateway | `scripts/agent-stack.mjs` sets it in the **docker child's environment** and passes bare `-e ANTHROPIC_API_KEY` |
  > | OpenWiki maintenance | `scripts/wiki-maintain.mjs` accepts either name |
  > | containerized web/agent E2E | the Playwright recipe exports it for one command and passes bare `-e ANTHROPIC_API_KEY` |
  >
  > **Never `-e NAME=$VALUE`.** The bare form is not a style choice: `docker run -e NAME=value` puts
  > the value on a command line that every user and every other agent session on this host can read
  > with `ps`. Measured here — a routine `ps -eo cmd` printed a live Anthropic key, a TMDB key and
  > the Keycloak service client secret in full, and the keys had to be rotated. `-e NAME` with no
  > `=` makes docker read NAME from its own environment, so the value is never an argument.
  >
  > **CI is unaffected** — it injects `ANTHROPIC_API_KEY` from repository secrets into jobs that run
  > no interactive assistant, and every consumer above still honours that name first.
  >
  > If you already have `ANTHROPIC_API_KEY` set on the host, move it:
  >
  > ```powershell
  > [Environment]::SetEnvironmentVariable('MCM_ANTHROPIC_API_KEY', [Environment]::GetEnvironmentVariable('ANTHROPIC_API_KEY','User'), 'User')
  > [Environment]::SetEnvironmentVariable('ANTHROPIC_API_KEY', $null, 'User')
  > ```
  >
  > Then **fully quit** VS Code and every terminal — the `setx` gotcha below applies here too.
- **`TMDB_API_KEY`** — a TMDB **v3** key for the agent's TMDB enrichment/search (web-api-mcp). The
  assistant dock only renders once the test user has a **runnable agent config**, and
  `agent-config-seed.ts` needs a TMDB key to seed one — so the agent web E2E (US1-navigate,
  US4-add-from-TMDB) requires it. **`api.themoviedb.org` is on the allowlist (feature 059) for the
  shell's TEST RUNNER only** — on this path the two firewall chains behave differently, which is the
  whole of this entry:
  - **Nested containers do not need it** (FORWARD chain, which `init-firewall.sh` leaves alone).
    **Measured 2026-07-16**, with TMDB *absent* from `ALLOWED_DOMAINS`: a nested container reached a
    non-allowlisted domain (`example.com` → 200) and the nested BFF reached TMDB (`401` = connected,
    key rejected). Every RUNTIME path that calls TMDB — the BFF's validate-on-save probe,
    web-api-mcp's curator enrichment — is nested, so an allowlist entry does nothing for the app.
    **If one of those probes times out, the ruleset is stale — re-apply `init-firewall.sh` to
    re-resolve the CDN IPs. Do not "fix" it by widening the allowlist; that is not what is wrong.**
  - **The dev-container SHELL (OUTPUT chain) needs it**, because feature 059 makes the TMDB
    certification a merge-relevant assertion whose proof is `nx test:integration web-api-mcp` —
    pytest, in the shell. **Measured 2026-08-14**: without the entry,
    `curl https://api.themoviedb.org/3/` from the shell timed out (`000`, exit 28) while
    `registry.npmjs.org` returned 200 in the same shell; with it, after re-applying the script, it
    returns `401` (connected) and `example.com` still times out, so default-deny is intact.

  So the rule is narrow: **do NOT add TMDB, or any other app API, to the allowlist to fix a runtime
  path** — that is a stale-ipset symptom, and widening egress does not fix it. The one entry exists
  for a test runner in the shell. *(The other shell-side TMDB consumer,
  `agent-config-probes.integration.test.ts`, runs its probes IN-PROCESS; see the test-status note
  below for its Ollama and TMDB cases.)*
  Free key from themoviedb.org → Settings → API. After rebuild, run
  `node scripts/gen-dev-env.mjs` inside the container to also write it into
  `mcp-servers/web-api-mcp/.env.local`. Unset → empty → the agent's TMDB flows no-op and the dock stays
  hidden, but the container still comes up.

- **`MCM_FORGE_TOKEN`** — the read-only forge token for CI self-serve diagnostics
  (`read:repository` + `read:issue` + `read:package`). `scripts/ci-status.mjs` needs it to answer "is
  this commit mergeable" and to read the failure digest. Unset → empty → the diagnostics tooling reports
  the missing scope and exits; the container still comes up. See
  [ci-diagnostics.md](ci-diagnostics.md).
- **`MCM_FORGE_ISSUE_TOKEN`** — the WRITE-scoped forge token for the agent-driven backlog
  (`write:issue` + `read:repository`, and nothing else — it cannot push code or administer anything).
  `scripts/backlog.mjs` needs it to create, update, close, comment on and link items. **Its reach is
  deliberately not restricted to this repository** (operator decision), so the tooling's
  same-repository write guard is the client-side bound — every write asserts its target against the
  origin remote and refuses a mismatch. Do NOT read `permissions` from the repo API as a scope check: it
  describes the owning *account*, not the token. Unset → empty → backlog **reads** continue via
  `MCM_FORGE_TOKEN` and **writes** are refused naming the missing variable (exit 3); the container still
  comes up. Provisioning, conventions and diagnosis: [backlog.md](backlog.md).
- **`MCM_FIREWORKS_API_KEY`**: the OpenWiki generator's Fireworks AI credential, for a **local** wiki
  run with `MCM_WIKI_PROVIDER=fireworks` (feature 078). It follows the same rule as
  `MCM_ANTHROPIC_API_KEY`: `scripts/wiki-provider.mjs` accepts it and maps it to `FIREWORKS_API_KEY` only
  at the point of use, so the raw name is never set in the shell. It is not a `${localEnv}` forward:
  `.devcontainer/gen-container-secrets-env.sh` writes it into the container's env file with the other
  credentials. Unset → empty → a local `wiki-maintain.mjs --pages` rebuild on the Fireworks provider
  exits 2 naming the missing credential. `--dry-run` needs no credential. CI uses its own secret,
  `FIREWORKS_API_WIKI_MAINTAIN`.
- **`MCM_USAGE_INGEST_URL`, `MCM_USAGE_TOKEN_URL`, `MCM_USAGE_CLIENT_SECRET`**: Claude Code token usage
  capture (feature 105). The two URLs are `${localEnv}` forwards: the usage store's PostgREST and
  Keycloak's realm token endpoint, both tailnet addresses, so topology that is never committed. The
  client secret of the Keycloak client `dev-usage-capture` is **not** a forward, and like
  `MCM_FIREWORKS_API_KEY` it exists only on the Sandbox path, where
  `.devcontainer/gen-container-secrets-env.sh` writes it into the `--env-file`. **On this DinD path
  capture therefore stays not configured**, by design. **Any of the three unset → capture is not
  configured**: the committed hooks capture and spool
  nothing, nothing fails, and the first sweep after all three are set catches up from the transcripts
  still on the volume. `node scripts/cc-usage.mjs doctor` reports which is missing. Operator steps:
  [dev-usage.md](dev-usage.md).
- **`MCM_USAGE_GRAFANA_URL`**: Grafana's base URL (feature 113), a `${localEnv}` forward like the two
  store URLs and, like them, topology that is never committed. Optional: unset, `now` says the report
  links are not configured and nothing else changes; `doctor` prints `grafana url: set` or `not set`.
  Operator step: [dev-usage.md §3.9](dev-usage.md).

**Setup (Windows) — the two gotchas that bite here** (identical for `MCM_ANTHROPIC_API_KEY`, `TMDB_API_KEY` and both `MCM_FORGE_*` tokens)**:**

1. **`setx` alone does not update running processes.** `setx MCM_ANTHROPIC_API_KEY "sk-ant-…"` writes
   the persistent User env, but VS Code (and whatever launched it) keeps its old environment. "Reload
   Window" / closing the window is NOT enough. **Reboot** (surest), or fully quit VS Code
   (`taskkill /F /IM Code.exe`) and relaunch it via `code <path>` from a *freshly opened* shell where
   `echo $env:MCM_ANTHROPIC_API_KEY` already shows the value. Verify the persistent value without a
   reboot: `[Environment]::GetEnvironmentVariable('MCM_ANTHROPIC_API_KEY','User')` (reads the registry
   directly).
2. **Clone-in-volume reads `devcontainer.json` from the IN-VOLUME clone's checked-out branch — Rebuild
   does NOT `git pull` it.** If you opened via *Clone Repository in Named Container Volume*, a
   `.devcontainer` change merged to `main` has **no effect** until the clone *inside the volume* has it.
   Bring it in from a terminal in the container (`git fetch origin && git merge origin/main`, or
   `git cherry-pick <sha>` for just that change) **then** *Dev Containers: Rebuild Container*. Symptom:
   `echo "${MCM_ANTHROPIC_API_KEY:0:7}"` prints nothing and `docker inspect <container> --format
   '{{.Config.Env}}'` shows the var **absent entirely** (vs present-but-empty, which instead means
   VS Code's env was stale — gotcha #1).

**Verify inside the container:** `echo "${MCM_ANTHROPIC_API_KEY:0:7}"` → `sk-ant-`, and
`echo "${ANTHROPIC_API_KEY:-unset}"` → `unset`. (Unset → empty → the agent falls back to ollama and
golden record is unavailable, but the container still comes up.)

## Daily use

### Open (interactive — the daily driver)

Two ways to open, with different speed/source trade-offs:

**A. Named-volume path (recommended — fast file watching, FR-003).** Command Palette →
**Dev Containers: Clone Repository in Named Container Volume** → this repo's forge URL, and pick
**Create a new volume**. VS Code clones the repo into a Linux **named volume** and opens it. The
config does **not** hardcode a `workspaceMount`, so VS Code manages the volume for this flow.
Reopen the *cloned-in-volume workspace* (not the local `E:\` folder) to stay on the volume.

> **On this path the named volume is the between-session source of truth** — your working copy is
> not on `E:\`; git runs inside the container; unpushed work lives in the volume. **`git push` is
> your durable backup**; a full teardown (removing the volume) discards unpushed work.

**B. Bind-mount path (works anywhere, incl. an unmerged branch — slower watch).** Open the local
folder → **Dev Containers: Reopen in Container**. This bind-mounts your existing checkout (so it
works even when `.devcontainer/` isn't on the forge's default branch yet). File watching over NTFS
is slower, and `verify-host-isolation.sh` will flag the mount — expected on this path.

> ⚠️ **node_modules caveat (bind mount only).** If you bind-mount your **main Windows working tree**
> (`E:\...\MovieCollectionManager`), the container sees the host's `node_modules` (Windows
> binaries). `postCreate`'s `pnpm install` will reconcile it to Linux binaries — which **breaks
> native Windows `pnpm`/builds** until you re-run `pnpm install` on the host, and is slow over
> NTFS. Without the `--config.confirmModulesPurge=false` flag it would instead hard-abort
> (`ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`). **Do not bind-mount your primary checkout.** For
> the bind-mount path, open a **separate, fresh `git clone`** of the branch (no `node_modules`) —
> or just use path A. The named-volume path has none of this (fresh clone, isolated store).

When it opens, the integrated terminal is **inside** the container.

### Confirm you are in-container BEFORE trusting isolation (FR-012)

Running the assistant on the host silently defeats the whole point. Verify at a glance:

```bash
echo "$MCM_DEVCONTAINER"   # -> 1   (set only inside the container)
whoami                     # -> coder (non-root)
claude --version           # Claude Code CLI present
```

If `$MCM_DEVCONTAINER` is empty, you are on the **host** — stop and reopen in the container.

### Run Claude Code in-container

Claude Code is installed onto `PATH` by `postCreateCommand` and the `anthropic.claude-code`
extension is present. Run `claude` from the in-container terminal. Its blast radius is the
container.

### ★★★ You are probably not the only agent in here — work in a worktree

**Several Claude sessions share this one container and this one checkout.** Measured 2026-09-18:
`/workspaces/mcm` was the working directory of five concurrent sessions. They share the filesystem,
the Docker daemon, the pnpm store and — the part that bites — **the git index and the checked-out
branch**. `git checkout -b`, `git add`, `git stash` and `git rebase` in `/workspaces/mcm` are not
private acts: they change what every other session is looking at, mid-edit.

The failure is silent and lands on the *other* agent. It sees files it did not write, a branch it
did not create, or a commit that sweeps up its half-finished work through `git add -A`.

**So: never commit or switch branches in `/workspaces/mcm` when another session may be active. Add
a worktree instead.**

```bash
git fetch -q origin main
git worktree add -b <branch> /home/coder/worktrees/<slug> origin/main
ln -sfn /workspaces/mcm/node_modules /home/coder/worktrees/<slug>/node_modules
```

Things that are not obvious, each of which cost a session:

- **`/home/coder/...`, never `/workspaces/.worktrees/...`.** `/workspaces` itself is not writable —
  only `/workspaces/mcm` is — so the latter fails on creating the leading directory, reported as a
  bare `Permission denied` that reads like a git problem rather than a path problem.
- **Symlink `node_modules` to start — but know exactly how far the symlink gets you.** A fresh
  worktree has none (the pnpm workspace root lives in the main checkout). The symlink is enough for
  `node --test`, the `scripts/*.mjs` gates, and therefore most of `preflight`.

  **It is not enough for any `pnpm nx <target>`, and the failure does not say so.** Measured
  2026-09-19 (items #499/#500): `preflight` reported **24 of 27** green while
  `nx lint|typecheck|test mcm-app` all died in pnpm's pre-run dependency check with

  ```
  ERR_PNPM_UNSAFE_MODULES_DIR  Refusing to remove the modules directory at
  "/workspaces/mcm/node_modules" because its resolved target is not a strict
  subdirectory of the project root at "/home/coder/worktrees/<slug>"
  ```

  That reads like a permissions or path bug in the target. It is not — pnpm verifies deps before
  running a script, decides the tree is foreign, and wants to purge and reinstall it. **Two
  plausible workarounds both fail**, so do not spend the time: `npm_config_verify_deps_before_run=false`
  does not suppress the check, and `cp -al` cannot hardlink the tree because `/workspaces` and
  `/home/coder` are **different devices** (`Invalid cross-device link`). A plain `cp -a` copy gets
  further but pnpm still rejects it and asks to purge.

  The only thing that works is a real install **in the worktree**:

  ```bash
  cd /home/coder/worktrees/<slug>
  rm -f node_modules            # the symlink, if you made one
  CI=true pnpm install --frozen-lockfile     # ~4 min, ~1.9 GB; CI=true answers the purge prompt
  ```

  This does **not** churn the other session's tree — it writes only inside the worktree, and the
  content-addressed store is shared by design. The symlink (no install) is the right default for a
  session that only runs `node --test` and the gate scripts. **Decide from the diff**: if what you
  changed is only reachable through an nx target, budget the four minutes rather than shipping that
  tier unproven.
- **nx and pnpm will hand you a STALE failure.** In the same session, three targets failed with a
  message naming a path that no longer existed — cached output. `--skip-nx-cache` produced a
  completely different, and real, error. **If an nx failure's message does not match the state on
  disk, re-run it with `--skip-nx-cache` before diagnosing it.** Same family as the superseded-run
  trap in [ci-diagnostics.md](ci-diagnostics.md): the tool answered a question you already stopped
  asking.
- **`.gitignore` says `node_modules` with NO trailing slash — keep it that way.** A **trailing slash
  matches only a directory**, so while `.gitignore` carried `node_modules/` the symlink was not
  ignored and `git add -A` committed it. `git diff --stat` does not list untracked files either, so
  reviewing the diff before committing does not catch it. CI then checks out a symlink where pnpm
  needs a directory and **every install-bearing job dies at once** with `ENOTDIR: not a directory,
  mkdir '.../node_modules'` — six required contexts on PR #488, which reads like a broken toolchain
  rather than like a stray file. If you add any other symlink-into-the-main-checkout, check
  `git status --porcelain` rather than `git diff` before committing.
- **A fresh worktree lacks gitignored artefacts**, which some gates read rather than generate.
  `security/infra-images/reports/findings.json` is one: without it
  `check-infra-image-findings.mjs --check-expiring` throws instead of passing, which reads as a
  code failure rather than a missing input. Copy it across from the main checkout if you need that
  gate. (This is the shape [local-dev.md](local-dev.md) warns about — a credential-or-artefact
  *absence* misread as a *capability* absence.)
- **Reads are safe and shared.** `git fetch`, `git log`, `git show`, and anything against the forge
  API — opening a PR, merging, commenting, `ci-status` — need no worktree at all. Only operations
  that move `HEAD` or touch the index do.

**A worktree does not survive a dev-container rebuild.** `/home/coder/worktrees/` is on the
container's own filesystem, so a rebuild takes the directory with it while `git worktree list` — read
from `/workspaces/mcm/.git`, which is on the mounted volume — still lists it, now marked `prunable`.
Measured 2026-09-19, when a sandbox upgrade rebuilt the container mid-session. **Push the branch
before any risky container operation**: a pushed branch and a merged PR survive, uncommitted worktree
state does not. Afterwards, `git worktree prune` in `/workspaces/mcm` clears the stale record.

Clean up when the branch merges, or the next session inherits a stale tree:

```bash
git worktree remove /home/coder/worktrees/<slug>
git worktree prune
```

**How to tell who else is here.** Other agents are not always visible from the shell; in Claude Code
the session list names them. Treat "another session may be active" as the default when you have not
checked — the worktree costs seconds and the collision costs someone else's work.

### Secrets (FR-010) — injected at runtime, never committed

No secret is baked into the image or the committed config. Inject per-session via environment:

- A **gitignored** `.devcontainer/devcontainer.env` (covered by the repo-wide `*.env` ignore) read
  via the runner, or `remoteEnv` / the runner's secret mechanism.
- `FORGE_REGISTRY_HOST` — set this to allowlist the project's forge registry in the firewall (the
  host literal is kept out of git per the topology-scrub rule; `init-firewall.sh` reads it from
  env and skips cleanly when unset).
- The host user profile is **never** mounted in.

### Dev server over the network (SC-007)

Ports `8081` (Metro / Expo Web / dev BFF), `8082` (containerized dev BFF), and `8099` (Keycloak
OAuth) are forwarded (`forwardPorts`). A browser or a **physical device on the LAN** reaches a dev
server running inside the container via the forwarded address. When LAN routing is inconvenient,
the **Expo tunnel** is the documented fallback (slower; acceptable for occasional use). The legacy
Expo `19000/19001/19006` ports are unused by this Expo SDK 58 project — do not forward them.

### Teardown

```bash
# finish work, git push  ← the volume is the source of truth
devcontainer down --workspace-folder .     # stop (retains volumes)
# Full teardown (discards unpushed work): also `docker volume rm mcm-source mcm-commandhistory`
```

## In-container Docker & compose stacks (US2)

On this path `docker build` / `docker run` and the project's compose stacks run on the
**in-container DinD engine**, separate from the host engine (nested containers never appear in the host's `docker ps`).
Bring up a stack the normal way, e.g. `pnpm nx up-auth infrastructure-as-code`.

### ★★★ Docker won't start after a rebuild? An OLD container still holds the DinD lock

**Symptom** (measured 2026-07-26): every `docker` command fails with `Cannot connect to the Docker
daemon`, and starting the daemon by hand dies with

```text
level=warning msg="waiting for response from boltdb open" plugin=bolt
failed to start containerd: timeout waiting for containerd to start
```

**Cause — and it is NOT corruption.** DinD's data-root is a **persistent named volume**
(`dind-var-lib-docker-<hash>`) whose hash is derived from the workspace, so a **rebuilt container
reuses the same volume**. If a *previous* dev-container instance is still running on the host — VS
Code's "Rebuild Container" creates a new container and **leaves the old one running** — its
`containerd` still holds an `flock` on the volume's `meta.db`, and the new container's daemon blocks
forever waiting for it. Seven stale containers had accumulated on the host this way.

**Diagnose before touching anything** — this distinguishes "locked" (recoverable, stop a container)
from "corrupt" (destructive, lose every image):

```bash
# 1. Is the lock actually held? EAGAIN = a live holder outside this container's PID namespace.
sudo python3 -c "
import fcntl
f=open('/var/lib/docker/containerd/daemon/io.containerd.metadata.v1.bolt/meta.db','rb+')
fcntl.flock(f, fcntl.LOCK_EX|fcntl.LOCK_NB); print('FREE')"

# 2. Is the engine itself healthy? A fresh data-root proves it is.
sudo dockerd --data-root /tmp/dind-probe --host unix:///tmp/dind-probe.sock
```

`pgrep containerd` finding nothing while the lock is held is the tell: the holder is in **another
container**, invisible from here.

**Fix (host side).** Identify this container (`hostname` = its ID prefix), then stop every *other*
dev container:

```powershell
docker ps --format "table {{.ID}}\t{{.Names}}\t{{.Status}}"
docker rm -f <every id that is NOT this container>
```

Then start the daemon in-container — everything comes back (27 images, 13 volumes and all 9 stack
containers survived intact in the measured case):

```bash
sudo nohup /usr/local/share/docker-init.sh >/tmp/dind-init.log 2>&1 &
```

> ⚠️ **Do NOT delete `meta.db`, and do NOT `docker volume rm` / `docker system prune --volumes`.**
> Deleting `meta.db` is the tempting quick "fix" and it destroys every image in the DinD engine. Worse,
> **`/workspaces` is itself a named volume (`vsc-remote-containers`), not a host bind mount** — the repo
> lives inside Docker, so a volume prune takes your working tree with it. Removing *containers* is safe
> (volumes survive); removing *volumes* is not.
>
> Do not use `pgrep -f <pattern>` to check for leftover daemons either — it matches its own command
> line and reports phantom processes. Use `pgrep -a dockerd` / `pgrep -a containerd`.

**Fresh-container auth just works (feature 039).** In a first-time container (a clean clone-in-volume, empty `keycloak-store-postgres-v19-data`), the standard bring-up seeds the dev realm automatically — no bespoke realm-import dance:

```bash
node scripts/gen-dev-secrets.mjs          # mint stacks/*.env (incl. the realm client secrets)
node scripts/gen-dev-env.mjs              # project them into frontend/mcm-app/.env.docker (realm == BFF)
pnpm nx up-auth infrastructure-as-code    # imports the grumpyrobot realm on the fresh volume
node verify/verify-fresh-realm-seed.mjs   # asserts login works (realm + e2e-test-user + clients seeded)
```

Then `pnpm nx docker-build mcm-app` → `up-mcm --profile app --profile bff-nonsecure` → `E2E_BFF_TARGET=dev-container pnpm nx e2e mcm-app` runs the web E2E on committed config alone. (Before feature 039 the realm lived only in a long-lived volume, so a fresh container hit an empty Keycloak.)

**The first pull is slow (cold registries) and REQUIRES the firewall allowlist.** If a `docker
pull` hangs or is refused, **check the firewall allowlist BEFORE suspecting Docker**. (This is the
`init-firewall.sh` side; on the sandbox the same `.devcontainer/egress-allowlist.json` is applied as
host-side policy, and its triage is in [devcontainer-sandbox.md](devcontainer-sandbox.md) § 4.)

- The image registries must be allowlisted: Docker Hub (`registry-1.docker.io`, `auth.docker.io`,
  `index.docker.io`, plus `hub.docker.com` — not a pull host but the tag-list API Renovate's docker
  datasource reads `tag_last_pushed` from, its only release timestamp; added 2026-09-05) **and its blob CDN hosts** (`production.cloudflare.docker.com`,
  **`production.cloudfront.docker.com`**), `ghcr.io` (+ `pkg-containers.githubusercontent.com`),
  and — for forge images — `FORGE_REGISTRY_HOST`. These are in `init-firewall.sh`.
  > **Load-bearing gotcha (validated 2026-07-11):** Docker Hub serves image *auth* from
  > `registry-1.docker.io` but the actual *blob layers* from `production.cloudfront.docker.com`.
  > Omitting that blob host makes `docker pull` fail **after** auth succeeds, with a misleading
  > `i/o timeout` on a `cloudfront` URL — check the allowlist, not Docker.
- **CDN IP rotation:** these CDN hosts round-robin across many IPs. The firewall allowlists by
  **domain** (re-resolved each apply) and is **re-runnable** — if a pull that worked earlier starts
  failing after an idle gap, re-apply to refresh the ipset (the script resets its own policy so a
  re-run never blocks its setup traffic):
  ```bash
  sudo /bin/bash .devcontainer/init-firewall.sh
  ```
  If pulls *still* fail intermittently on stale IPs, opt into the broader fallback — allowlist the
  whole AWS-CloudFront + Cloudflare CIDR ranges (a deliberate, wider egress opening):
  ```bash
  sudo FIREWALL_ALLOW_CDN_RANGES=1 /bin/bash .devcontainer/init-firewall.sh
  ```
  It is **off by default** to keep the default-deny meaningful.
- **`crates.io` IS allowlisted — `cargo` resolves online here, and `--offline` is a tool, not a
  requirement.** `crates.io`, `index.crates.io` and `static.crates.io` are in
  `.devcontainer/egress-allowlist.json` (group `packages`), so both the in-container firewall and
  the sandbox's host-side policy admit them. Same reflex as the registries above, though: a `cargo`
  fetch that stalls on a crate download is most likely a stale ipset on the CDN-rotating
  `static.crates.io` — re-run `init-firewall.sh` before suspecting cargo. Everything already in
  `Cargo.lock` and already in the `mcm-cargo-registry` volume also builds with `--offline`:

  ```bash
  cargo build   --offline --manifest-path backend/mc-service/Cargo.toml
  cargo clippy  --offline --manifest-path backend/mc-service/Cargo.toml
  cargo test    --offline --manifest-path backend/mc-service/Cargo.toml
  ```

  **The corollary is the useful half, and it is written down nowhere else: a *failing* `--offline`
  resolve is a real signal, not an obstacle to work around.** It means the change pulls a package
  that is **absent from the lock file** — so it is the lock-discipline check, for free, before CI
  runs it. Do not reach for `--online` to make it go away; find out what is being added and whether
  you meant to add it.

  Worked example (feature 046): adding `reqwest` as a dev-dependency failed `--offline` because
  enabling a TLS feature dragged in two transitive crates that were not in the lock file. The
  follow-up that names them:

  ```bash
  cargo tree -e features -i <crate> --manifest-path backend/mc-service/Cargo.toml
  ```

  Then confirm the intended outcome with `git diff Cargo.lock` — a dev-dependency edge appearing
  against an existing package is expected; a **new `[[package]]` block** is a new dependency and
  deserves a decision.

  Formatting has its own trap in this crate — `cargo fmt -- <file>` formats the **whole crate**. See
  [cargo fmt formats the WHOLE crate](../../openwiki/gotchas/rust-formatting-scope.md).

- **Nested-container egress is a documented residual.** The firewall controls the dev container's
  own egress *and* dockerd's image pulls (both traverse the `OUTPUT` chain), but it deliberately
  leaves the `FORWARD` chain to dockerd so nested-container networking is not broken. A malicious
  *nested* container's egress is not independently firewalled in the pilot — accepted, documented,
  not hidden. If stricter nested control is later required, scope a second firewall pass to the
  docker bridge or allowlist registry CIDRs on `FORWARD` (fallback recorded here per T015a).

### Reaching the app stack from the dev-container (DinD-host) shell

The app stacks run as **nested** containers inside the in-container DinD engine; your dev-container
shell is their DinD *host*. Reach them by their **published `127.0.0.1:PORT`** — nothing to configure.
It is the same path the dev-container web E2E uses (`E2E_BFF_TARGET=dev-container` →
`http://localhost:8082`):

| Service | From the dev-container shell |
|---|---|
| Dev BFF (nonsecure) | `http://localhost:8082` |
| Secure BFF · TLS proxy | `localhost:8081` · `https://localhost:8443` |
| Keycloak | `http://localhost:8099` |
| mc-service | `http://localhost:3001` |
| Redis · Mongo(s) | `localhost:6379` · `localhost:27017` · `localhost:27018` |

**Why it works (both rules are required — validated 2026-07-16).** `init-firewall.sh` ACCEPTs
loopback (`-A OUTPUT -o lo -j ACCEPT`) for the client→docker-proxy hop, **and** (feature 040 / PR #72)
allows egress over the dev container's own docker bridges (`docker0` + `br-*`) for docker-proxy's
*forward* hop to the container's real `172.1x` IP. Loopback ACCEPT **alone is not enough**: the app
stacks come up on user-defined bridges (`backend-network`, `mcm-bff-network`, …) whose subnets the
single default-route `HOST_CIDR` allow does NOT cover, so without the bridge rule `curl
127.0.0.1:8082` connects to docker-proxy and then **hangs** (its forward hop hits the default-DROP
OUTPUT chain). The bridge allow is **RFC1918-only**, so it opens **no** internet egress and does not
weaken the anti-exfiltration posture — it closes the gap without widening the pilot's default-deny.
Integration tests were never affected — container↔container is the FORWARD chain, left to dockerd.

> **First suspect when the published ports go unreachable: a STALE ruleset — RE-APPLY, don't
> allowlist.** `init-firewall.sh` is idempotent and re-runnable; app-stack bridges are created by
> `up-*` *after* it first runs, and CDN-backed allowlist IPs rotate. Re-apply with:
> ```bash
> sudo env FORGE_REGISTRY_HOST=$(git remote get-url origin | sed -E 's#.*://([^/:]+).*#\1#') \
>   bash .devcontainer/init-firewall.sh
> ```
> A 2026-07-16 session lost ~an hour to this: `localhost:8082/8099` and even *nested* containers'
> egress to TMDB appeared blocked; a plain re-apply fixed it. Adding an app API domain to
> `ALLOWED_DOMAINS` "to fix" it was **measured to be a no-op** (see the nested-egress note below) and
> was reverted — it only widens the posture.

**Two things that look "blocked" but are topology, not the firewall — do NOT touch `init-firewall.sh` for them:**

1. **Docker-internal DNS names don't resolve from the DinD-host shell** — `mc-service:3001`,
   `keycloak-service:8080`, `movie-assistant-gateway:8000` resolve only *inside* the nested containers
   (they're on `backend-network`); the host shell isn't a member of that network. This is topology, not
   the firewall. **→ Use `localhost:<port>` instead.**
2. **Internal-only services publish no host port** — the 3 MCP servers (`movie-mcp` / `web-api-mcp` /
   `spreadsheet-mcp`) and the `agents`-profile `movie-assistant-gateway` have no `ports:`. **→ Reach
   them from *on* the network:** `docker exec <container> curl …`, or a throwaway
   `docker run --rm --network backend-network curlimages/curl http://movie-assistant-gateway:8000/…`.

**Do NOT broaden the internet allow-list** for stack access — the local-bridge allow above is the only
change needed; adding real egress domains/CIDRs would weaken 037's posture (and may trip
`verify-host-isolation.sh`).

### Running the web / agent E2E in the dev container

Two in-container-specific requirements. Neither applies on the host, and both look like app bugs when missed.

**1. Playwright: use the official image, don't `playwright install`.** Installing Chromium in-container
fails — the Playwright CDN + apt egress are not in the firewall allow-list (and should not be). Run the
official image instead: browsers are baked in, and `--network host` shares the dev-container netns so
`localhost:8082/8099` resolve exactly as from your shell (needs the local-bridge allow above):

```bash
ANTHROPIC_API_KEY="$MCM_ANTHROPIC_API_KEY" \
docker run --rm --network host -v "$PWD":/work -w /work/frontend/mcm-app \
  -e E2E_BFF_TARGET=dev-container -e E2E_AGENT_PROVIDER=anthropic \
  -e E2E_TEST_USER -e E2E_TEST_PASSWORD -e ANTHROPIC_API_KEY -e TMDB_API_KEY -e CI=1 \
  -e EXPECTED_NODE_MAJOR=26 \
  mcr.microsoft.com/playwright:v1.65.1-noble \
  sh /work/scripts/run-playwright-in-image.sh
```

**2. Agent flows: set `E2E_AGENT_PROVIDER=anthropic`.** The dock only renders once
`agent-config-seed` can seed a **runnable** config. Its gate: a **TMDB key is mandatory**, then
**anthropic** needs only `ANTHROPIC_API_KEY`, whereas the default **ollama** path also needs
`E2E_AGENT_PRODUCTION=1` **and a reachable Ollama** at `host.docker.internal:11434` from the BFF and
gateway containers. The Windows host's Ollama is not reachable that way (the nested
`host.docker.internal` resolves to the dev container, not the Windows host); the in-container
`dev-ollama` is — see the probe under [§ 1 of Running the stacks](#1-bring-up-the-stacks) before
relying on it. Anthropic is the same provider CI uses:

```bash
export KEYCLOAK_SERVICE_CLIENT_SECRET=$(grep '^KEYCLOAK_SERVICE_CLIENT_SECRET=' infrastructure-as-code/docker/stacks/auth.env | cut -d= -f2-)
MODEL_PROVIDER=anthropic pnpm nx up-agents-prod infrastructure-as-code
```

**Tell:** global-setup logs `seeded runnable agent config for the E2E test user`. Without it the dock
never renders and every agent/dock spec fails on a missing `assistant-dock-toggle` — which reads as a UI
bug but is really the seed gate (missing TMDB or Anthropic key, or provider left at ollama).

### Mobile E2E (Android emulator) in the dev container

**Mobile E2E runs here — no Windows host needed — and this is why the DinD path is retained**: the
sandbox microVM has no `/dev/kvm`. The full Android SDK + an `android-34`
`google_apis` `x86_64` system image are **baked into the toolchain image**, and the privileged DinD
container already passes through the host `/dev/kvm`, so a headless emulator boots with hardware
accel. Same model as Rust/uv: the ~5 GB download happens at **image-build time**, before
the runtime egress firewall exists, so **no `dl.google.com` allowlist entry is needed** (and none
should be added — see the "do NOT broaden the allow-list" rule above).

```bash
scripts/devcontainer-android.sh boot     # grant /dev/kvm + ensure AVD + headless boot + adb-reverse 8082/8099
pnpm nx e2e:mobile mcm-app
scripts/devcontainer-android.sh status   # adb devices
scripts/devcontainer-android.sh stop
```

`postStartCommand` runs the script's default **`prepare`** (grant `/dev/kvm`, ensure the AVD) on
every start — cheap and idempotent. **`boot` is on-demand**, never automatic, so a normal session
pays nothing. Point the app at the **containerized dev BFF `:8082`**, not Metro; `boot` `adb
reverse`s `:8082`/`:8099` because `10.0.2.2` is unreliable under nested-DinD (the same choice CI
makes). **Agent** mobile flows still prefer CI (local Metro OOM-crashes after ~1-2 `/run` calls) —
the boot ritual, the decision rule, and APK rebuilds are in
[android-emulator.md](android-emulator.md#android-emulator-in-the-dev-container-linux-kvm--feat-devcontainer-android-emulator),
which is the authority; this section only covers what is dev-container-specific.

> **★★★ The SDK rides the BASE IMAGE — an older `MCM_DEVCONTAINER_IMAGE` silently has no Android.**
> The Android layer sits **late** in `toolchain.Dockerfile`, so a container rebuilt on a base image
> published **before** that layer landed comes up with every other tool green and the entire SDK
> absent. Nothing shouts: `devcontainer-android.sh` **no-ops cleanly by design** (it must, for hosts
> without KVM), so the rebuild looks successful. Measured 2026-07-25 — a rebuild lost mobile E2E and
> the only symptom was one skip line.
>
> **Diagnose** (`ANDROID_HOME` unset / `/opt/android-sdk` missing / no `adb`, `java`, `emulator`):
>
> ```bash
> bash .devcontainer/verify/verify-toolchain-present.sh   # the Android section FAILS loudly
> scripts/devcontainer-android.sh status                  # "…Skipping." = the no-op tell
> ```
>
> **Fix** — repin to a newer base image on the **host**, then Rebuild Container:
>
> ```powershell
> setx MCM_DEVCONTAINER_IMAGE "$env:FORGE_REGISTRY_HOST/<ns>/mcm-devcontainer@sha256:<digest>"
> ```
>
> **Resolve the digest from the REGISTRY, not from the run summary** — the workflow writes the
> pinned ref to `$GITHUB_STEP_SUMMARY` and this forge cannot read it back (item #268: no log
> endpoint, no summary endpoint, `/actions/runs/{id}/jobs` is `404`). The recipe, and the
> attestation-digest trap that makes the packages API the wrong source, are in
> [devcontainer-sandbox.md §7d](devcontainer-sandbox.md). Then fully quit and reopen VS Code
> (`setx` only affects **new** processes), and rebuild. Offline
> alternative: `node scripts/build-devcontainer-image.mjs` with `MCM_DEVCONTAINER_IMAGE` unset — but
> that recompiles the cargo-utility set (the SC-011 one-time cost). Full seam:
> [the two-Dockerfile image seam](#the-two-dockerfile-image-seam-and-the-forge-host-stays-out-of-git).
>
> **`/dev/kvm` is host-provided, not image content** — its absence is a capability note, not a
> broken image. `verify-toolchain-present.sh` reports it as a bullet, never a failure.

## Running the stacks + tests in THIS container (validated 2026-07-16)

Everything below was driven end-to-end in the DinD dev container (feature 040); the sandbox's
differences (the engine seam, `-v` mount sources, networking) are in
[devcontainer-sandbox.md](devcontainer-sandbox.md) §§ 5–6. The load-bearing
deltas vs. the normal workstation flow are called out — they are what cost a session to rediscover.

### 1. Bring up the stacks

```bash
# app stack (rebuild the BFF image whenever frontend/BFF source or .env.docker changed)
pnpm nx docker-build mcm-app
docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml \
  --env-file infrastructure-as-code/docker/stacks/mcm.env --profile app --profile bff-nonsecure up -d --wait

# agent stack — ON ANTHROPIC (see below); the secret comes from stacks/auth.env after a re-seed
export KEYCLOAK_SERVICE_CLIENT_SECRET=$(grep '^KEYCLOAK_SERVICE_CLIENT_SECRET=' \
  infrastructure-as-code/docker/stacks/auth.env | cut -d= -f2-)
MODEL_PROVIDER=anthropic pnpm nx up-agents-prod infrastructure-as-code
```

- **`MODEL_PROVIDER=anthropic`** deploys the gateway against Claude — `claude-sonnet-5` for both tiers
  here, because `devcontainer.json` pins `ANTHROPIC_SUPERVISOR_MODEL` and `agent-stack.mjs` passes
  it in (the code defaults are haiku-4-5 / sonnet-5) — the provider CI uses. Do NOT pass `SUPERVISOR_MODEL`/`SPECIALIST_MODEL` (the Ollama ids 404 at
  Anthropic). **`MODEL_PROVIDER=ollama` also works in here, via the in-container `dev-ollama`** —
  but this has flipped once, so **verify with the probe rather than trusting this line**:

  ```bash
  docker exec movie-assistant-gateway python -c "import urllib.request,json; \
    print([m['name'] for m in json.load(urllib.request.urlopen('http://host.docker.internal:11434/api/tags'))['models']])"
  # → ['qwen2.5:latest', 'qwen2.5:0.5b']
  ```

  Measured 2026-08-09 from inside the gateway container, as above. The 2026-07-16 measurement had
  been that `host.docker.internal:11434` was reachable from the **BFF** container but **not** from
  the gateway (`ConnectTimeout`, isolated `backend-network` / `movie-assistant-mcp-network`) — and the
  model call is made by the gateway; the nested `dev-ollama` container closed that gap. The **Windows
  host's** Ollama stays unreachable (nested-DinD `host.docker.internal` resolves to the dev container,
  not the Windows host).
- **A stale image is old code.** `node scripts/agent-stack.mjs` rebuilds the gateway/MCP images
  every time (feature 041), so an `agents/**` / `mcp-servers/**` change is picked up automatically;
  only `--no-build` reuses what is on the daemon. Still rebuild the BFF image after frontend/BFF
  changes — otherwise you test yesterday's bug.
- **`AGENT_CONFIG_ENC_KEY` must be base64 of 32 bytes** (`agent-config-crypto.ts` does
  `Buffer.from(key,'base64')`). `gen-dev-env.mjs` mints it correctly; a legacy **hex** key (64 chars)
  decodes to 48 bytes and every agent-config save 500s with *"must decode to 32 bytes (got 48)"* →
  the dock never renders. Re-mint by running `node scripts/gen-dev-env.mjs`, then recreate the BFF.
- **If BuildKit fails resolving a base image** (`DeadlineExceeded … failed to resolve source
  metadata`) on a slow/rotating CDN, `DOCKER_BUILDKIT=0` uses the legacy builder + the locally
  pulled image (the agent/BFF Dockerfiles use no BuildKit-only features).

### 2. Integration tests — plain Nx works from the shell

Container↔container is the FORWARD chain, so integration tests were never blocked. The env deltas:
the container BFF is on **:8082** (the harness defaults to Metro's :8081), the service-account secret
lives in `stacks/auth.env`, and — see the URL warning below — the host-reachable URLs must be named
explicitly.

```bash
export KEYCLOAK_SERVICE_CLIENT_SECRET=$(grep '^KEYCLOAK_SERVICE_CLIENT_SECRET=' \
  infrastructure-as-code/docker/stacks/auth.env | cut -d= -f2-)
export BFF_BASE_URL=http://localhost:8082
# The agent-config suites decrypt IN-PROCESS what the BFF stored, so the harness needs the SAME key
# the BFF container runs with. Without it: "AGENT_CONFIG_ENC_KEY is not set — cannot encrypt/decrypt".
export AGENT_CONFIG_ENC_KEY=$(grep '^AGENT_CONFIG_ENC_KEY=' frontend/mcm-app/.env.docker | cut -d= -f2-)
# Host-reachable URLs — see the .env.docker warning below. Without these the run collapses to
# `getaddrinfo ENOTFOUND keycloak-service` and reads as "this container cannot run the tier".
export KEYCLOAK_URL=http://localhost:8099
export MONGO_URL=mongodb://localhost:27018
export REDIS_TEST_URL=redis://localhost:6379/1
pnpm nx test:integration mcm-app          # → 115 collected / 114 pass / 1 fail / 0 skipped (2026-08-09)
```

> ### ⚠️ `getaddrinfo ENOTFOUND keycloak-service` is a missing *variable*, not a missing capability
>
> **Measured 2026-08-09: 84 failed / 31 passed without the three URL exports above; 114/115 with them.**
>
> `tests/integration/setup/env.ts` loads `.env.e2e.local`, then `.env.local`, then — added by feature
> 041 T024 for CI — **`.env.docker`**, whose URLs are Docker-internal by construction
> (`keycloak-service:8080`, `mcm-bff-store-mongo:27017`). `gen-dev-env.mjs` writes only three secret
> lines into `.env.local`, so on this path nothing overrides them and the host shell tries to resolve
> a Docker DNS name. The `app-e2e` job overrides exactly these four (`KEYCLOAK_URL`, `MC_SERVICE_URL`,
> `MONGO_URL`, `BFF_BASE_URL`) for the same reason; the recipe above mirrors it.
>
> This is the AGENTS.md gate *"It can't run in this environment" needs the same proof as "it passes"*
> in its natural habitat: 84 red suites look like a tier that cannot
> run here, and are three `export`s.

**Suites that look env-gated in here (NOT code failures — don't chase them):**

| Suite | What it needs in the dev container |
|---|---|
| `agent-config-probes.integration.test.ts` | Runs the provider probes **in-process from the shell**. The **Ollama** case self-skips (`SKIP: ollama not reachable`) when nothing answers at `OLLAMA_BASE_URL` (default `localhost:11434`); it **PASSES** with the nested `dev-ollama` container, which made `localhost:11434` real (measured 2026-08-09). The **TMDB** case asserts a non-empty `TMDB_API_KEY` and needs shell→TMDB egress, which the feature-059 allowlist entry provides (see `TMDB_API_KEY` above); it was the one env-gated case before that entry. Measured 2026-10-15 with `TMDB_API_KEY` set: `pnpm nx test:integration mcm-app -- --testPathPattern agent-config-probes` → **6 passed, 0 skipped**, the real-key TMDB case included. |
| `mc-service` integration binaries (`cargo test -p mc-service` runs them too) | Need `backend/mc-service/.env.local` (`MC_DB_URL`, `KEYCLOAK_*`); `node scripts/gen-dev-env.mjs` creates it when absent (item #227). Without it they panic with `Missing("MC_DB_URL")`. The **lib/unit** tests are unaffected: `cargo test --manifest-path backend/mc-service/Cargo.toml --lib` → 148/148. |

**Agent (python) integration** additionally needs the MCP servers, which publish **no host port** —
run it from *on* the network (a sidecar mounting the repo + `/home/coder/.local/share/uv` so
`agents/movie-assistant/.venv/bin/python` resolves), or run the MCP servers locally via `uv run`
per each test module's header.

### 3. Web + agent E2E — Playwright must run IN A CONTAINER

**`pnpm nx e2e mcm-app` does NOT work in here: chromium cannot be installed.** The Playwright
browser CDN (`cdn.playwright.dev`) and the Debian apt mirrors are both outside the egress allowlist,
so `playwright install [--with-deps]` times out and the baked-in chromium is missing system libs
(`libnspr4.so` …). **Do not try to install it — run Playwright in the official image instead**, with
`--network host` so it shares this container's netns (where `localhost:8082/8099` resolve):

```bash
cd frontend/mcm-app
# Secrets reach docker through a per-command ASSIGNMENT PREFIX plus the BARE `-e NAME` form.
# Two rules at once, and neither is a style choice:
#   * never `-e NAME="$VALUE"` — the value lands in argv, where `ps` shows it to every user and
#     every other agent session on this shared host (see the note above; this was measured here);
#   * never `export ANTHROPIC_API_KEY` — an exported key is inherited by any Claude Code session
#     started from that shell, which silently bills pay-per-token against an unused subscription.
# A `VAR=value cmd` prefix scopes the value to this one command: not in argv, not in your shell.
SVC_SECRET=$(grep '^KEYCLOAK_SERVICE_CLIENT_SECRET=' ../../infrastructure-as-code/docker/stacks/auth.env | cut -d= -f2-)
ANTHROPIC_API_KEY="$MCM_ANTHROPIC_API_KEY" \
KEYCLOAK_SERVICE_CLIENT_SECRET="$SVC_SECRET" \
docker run --rm --network host --env-file ./.env.e2e.local \
  --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v /workspaces/mcm:/workspaces/mcm \
  -e PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
  -e E2E_BFF_TARGET=dev-container -e CI=true \
  -e E2E_AGENT_PRODUCTION=1 -e E2E_AGENT_PROVIDER=anthropic \
  -e ANTHROPIC_API_KEY -e TMDB_API_KEY \
  -e KEYCLOAK_URL=http://localhost:8099 -e KEYCLOAK_REALM=grumpyrobot \
  -e KEYCLOAK_SERVICE_CLIENT_ID=mcm-bff-service -e KEYCLOAK_SERVICE_CLIENT_SECRET \
  -e KEYCLOAK_CLIENT_ID=movie-collection-manager \
  -w /workspaces/mcm/frontend/mcm-app mcr.microsoft.com/playwright:v1.65.1-noble \
  node_modules/.bin/playwright test tests/e2e/web/<spec>.spec.ts --project=chromium --workers=1 --reporter=line
```

Pin the image to the repo's Playwright version (`pnpm exec playwright --version`, currently
**v1.65.1** → `mcr.microsoft.com/playwright:v1.65.1-noble`) so the browser build matches.
This pin is NOT cosmetic and NOT independent of the lockfile: a lockfile refresh that moves
`@playwright/test` without moving this tag makes the browser launch fail outright
(`browserType.launch: Executable doesn't exist at /ms-playwright/chromium_headless_shell-…`),
so ZERO tests run and the e2e gate reports `no Playwright summary found` rather than a count.
Measured on PR #199, where the lockfile moved 1.60.0 → 1.62.1 and this tag did not follow.

> **From a WORKTREE, the `-v` in that recipe does not work, and it fails by going QUIET rather
> than erroring.** Only `/workspaces/mcm` is bind-mounted from the Docker host (confirm with
> `docker inspect -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' <this container>`);
> `/home/coder/worktrees/...` lives in this container's own overlay and the daemon cannot see
> it. Mounting it anyway **succeeds** and yields a near-empty directory — Docker auto-creates
> the path, plus any subdirectories earlier mounts happened to make — so the run reports
> `stat node_modules/.bin/playwright: no such file or directory`, or worse collects zero tests
> and looks like a code problem. Measured 2026-09-21 running the feature-073 `@gate` E2E:
> the mount produced **2 entries where the worktree has 31**.
>
> Do NOT copy the worktree into `/workspaces/mcm` to get around it — that is the shared
> checkout another session is working in. Stage it into a named volume instead, which touches
> nothing shared:
>
> ```bash
> docker volume create mcm-e2e-wt
> docker create --name e2e-stage -v mcm-e2e-wt:/work alpine:3 true
> tar -C /home/coder/worktrees/<slug> --exclude=./target --exclude=./.nx -cf - . \
>   | docker cp - e2e-stage:/work
> docker rm e2e-stage
> # then swap the bind for:  -v mcm-e2e-wt:/work  -w /work/frontend/mcm-app
> ```
>
> `node_modules` must be included if you stage it this way (the specs import `@playwright/test`
> from it), and `target/` — ~1 GB of Rust build output — is safe to leave out. **Better still,
> leave `node_modules` out entirely and let the container install its own**: source alone is
> ~39 MB against 1.9 GB, the install takes under a minute, and copying a host-built
> `node_modules` into a different base image is the wrong thing on its own terms. Then the
> command becomes `sh -c "sh /work/scripts/install-pnpm.sh /work/package.json && pnpm install
> --frozen-lockfile && pnpm exec playwright test <pattern> --reporter=line"` (Node 26 images carry no
> corepack, item #992; the script installs exactly the `packageManager` pnpm). Remove the volume when done.
>
> **PASS BOTH ENV FILES.** Playwright's own setup loads only `.env.e2e.local`. The feature-073
> specs need `BACKUP_TEST_*` and `BACKUP_TICK_SECRET`, and per-worker identities need
> `KEYCLOAK_SERVICE_CLIENT_SECRET` — all of which live in `.env.local`. Measured: run with only
> `.env.e2e.local`, the suite **exited 0 with "6 skipped"**, every spec having hit its own
> credential guard and asserted nothing. That is this repository's standing trap — a skip reads
> as a pass — reproduced in the harness rather than in the code, and it is the reason the
> scheduled-run spec THROWS naming the missing file instead of skipping.

**The tag here is the operator's copy; the AUTHORITATIVE one is `.forgejo/workflows/app-ci.yml`**
(two occurrences — CI runs the suite in that image). Changing only this runbook fixes your local
run and leaves CI broken. The full list of places the pin lives, and why the two halves must land
in the same change, is in [e2e-testing.md](./e2e-testing.md).

**This rule is ENFORCED, not merely stated** (feature 061, item #204).
`scripts/check-toolchain-consistency.mjs` compares the `@playwright/test` version `pnpm-lock.yaml`
resolves against **every** occurrence of the tag in the workflow, and fails the `naming` guardrails
job in ~0.4 s if any disagrees — including a partial bump where only one of the two moved. Run it
before you push:

```bash
node scripts/check-toolchain-consistency.mjs
```

Renovate also proposes both halves in a single PR (the `patch and minor` group in
`renovate.json`, or `playwright major` for a major; feature 117), so the drift should not arrive in the first place. Note that the gate covers the
**workflow** only: the operator copies in this file are not checked, because `specs/**` and the
runbooks carry old tags as point-in-time records. Keeping this recipe current is still manual.

> **`--user "$(id -u):$(id -g)"` is not optional — omit it and you break the NEXT run.** The
> container runs as **root** by default, and `/workspaces/mcm` is bind-mounted, so every artifact
> Playwright writes (`test-results/`, `playwright-report/`, `tests/e2e/web/setup/.auth/user.json`)
> lands in your working tree owned by `root`. The next invocation — containerized or not — then
> dies with `EACCES … test-results/.last-run.json`, and `coder` cannot delete the directory to
> recover. `-e HOME=/tmp` goes with it: the image's default `HOME` is root's, which a non-root uid
> cannot write.
>
> Measured 2026-08-03: a prior run left the whole of `frontend/mcm-app/test-results/` root-owned
> and blocked a plain `npx playwright test` until `sudo chown -R coder:coder` cleared it. The same
> failure mode had already been seen on `agents/movie-assistant/.venv`, where root-owned
> `__pycache__` directories made `uv sync` unable to recreate the venv. If you hit either, repair
> with:
>
> ```bash
> sudo chown -R coder:coder /workspaces/mcm
> ```
>
> `onCreateCommand` does this for the known artifact paths on container creation, so a rebuild
> self-heals — but a mid-session root-owned write still needs the command above.

**Three non-obvious requirements for AGENT specs:**

1. **`E2E_AGENT_PROVIDER=anthropic` is load-bearing** — `agent-config-seed.ts` seeds the test user's
   runnable config with it; the **dock only renders with a runnable config**, so without it (or
   without `TMDB_API_KEY`) the seed is skipped and every spec dies on `assistant-dock-toggle`.
   `E2E_AGENT_PRODUCTION=1` un-gates the specs themselves.
2. **Raise the BFF's agent limits first, or repeated runs get `429`** (`agent_run` → *mc-api client
   error 429*, and the dock silently renders no messages). `scripts/agent-e2e.mjs` does this for you;
   by hand:
   ```bash
   docker compose -p mcm -f infrastructure-as-code/docker/stacks/mcm.compose.yaml \
     -f infrastructure-as-code/docker/bff/compose.agent-e2e.yaml \
     --env-file infrastructure-as-code/docker/stacks/mcm.env --profile bff-nonsecure \
     up -d --force-recreate --no-deps mcm-bff-service-nonsecure --wait
   ```
3. **Run ONE spec file per invocation.** The shared session's access token lives ~5 min; a slow agent
   file crosses it and later API calls fail with BFF `auth_failed reason=no_token` (surfacing as
   `expect(res.ok()).toBeTruthy()` on a `seedCollection`). This is exactly why `agent-e2e.mjs`
   isolates per file — not a code bug.

## A runaway native compile (`node-gyp -j max`)

Item #1334. Some npm packages compile a native module when their prebuilt binary does not load. `re2`, a
dependency of Renovate, does this on this image: its binary for Node 26 needs glibc 2.38, and the image has
2.36. The fallback is `node-gyp -j max rebuild`, which starts one `cc1plus` per CPU the cgroup allows. With
20 CPUs that measured 5.2 GB. If the cap is reached, the kernel can kill the `npm` parent and leave the
compilers running. The container then crawls, though it has not crashed. Install Renovate with
`npm_config_ignore_scripts=true` ([renovate.md §5](renovate.md)) to avoid the build.

**Recover without restarting the container.** Other sessions share it, so kill only the build's process
groups and nothing else:

```bash
ps -eo pid,pgid,etimes,rss,args --sort=-rss | grep -E '[c]c1plus|[n]ode-gyp|[m]ake' | head -30   # look first
for pg in $(ps -eo pgid=,args= | awk '/[n]ode-gyp|[c]c1plus/ {print $1}' | sort -u); do
  kill -TERM -- "-$pg"
done
sleep 5; ps -eo pid,args | grep -E '[c]c1plus|[n]ode-gyp' || echo "no compilers left"
```

Each compiler is in the process group of the `node-gyp` that started it, so `kill -- -<pgid>` ends the
whole build, `make` included. If the first `ps` shows a `node-gyp` that another session started on
purpose, leave its group out. Then remove the half-built package directory (`node_modules/re2`) before
installing again.

## Verification harness

Behavior-named scripts under [`.devcontainer/verify/`](../../.devcontainer/verify/), run via
`devcontainer exec` (headless) or from the in-container terminal. Each asserts one success
criterion and **fails if the environment is genuinely broken** (no self-healing):

| Script | Asserts | Run |
|---|---|---|
| `verify-host-isolation.sh` | SC-001 host FS/creds/SSH unreachable; marker present | in-container |
| `verify-engine-isolation.sh` | SC-002 nested engine works, no host socket; **complete host side** with `--host-check` | in-container **+** host |
| `verify-reproducible-recreate.sh` | SC-005 delete + recreate, zero manual steps | host |
| `verify-portable-runner.sh` | SC-006 same config runs under `@devcontainers/cli` | host |

```bash
# Headless, from a host bash on a populated workspace volume:
devcontainer exec --workspace-folder . bash .devcontainer/verify/verify-host-isolation.sh
KEEP_PROBE=1 devcontainer exec --workspace-folder . bash .devcontainer/verify/verify-engine-isolation.sh
bash .devcontainer/verify/verify-engine-isolation.sh --host-check   # the host half of SC-002
```

`verify-engine-isolation.sh` is intentionally two-sided: a container cannot observe the host engine
(that IS the isolation), so the definitive "host engine omits it" check runs on the host.

## Toolchain scope

Pilot image = **Node 26 + pnpm (`scripts/install-pnpm.sh`) + DinD** on `node:26-bookworm`. Note: the
prod BFF deploys on **node:26** too, and the repo's Node floor stays at >= 22.13 (`engines` in `package.json`, set when pnpm 11 loaded `node:sqlite` at startup)
(Node ≥ 22 only) — on Node 20, `pnpm install` crashed with `ERR_UNKNOWN_BUILTIN_MODULE`. So the
dev container tracks the **dev toolchain's Node (26, same as the host)**; BFF runtime parity is a
SHOULD validated in CI, not here. **Rust stable + Python 3.13 + `uv` are PRESENT** — feature 038
delivered them as devcontainer features, and the rest of this runbook already describes working with
them (`cargo`, `uv sync`, the Python integration tiers). Compose stacks still build their own
Rust/Python images *inside* nested Docker builds, so the pilot image does not need those toolchains
for `pnpm nx build` / integration tests — it simply has them anyway.

**There is no watchman in the image (spec 097, item #963).** The prebuilt that used to be baked
(`v2024.01.22.00`) linked `libcrypto.so.1.1`, which bookworm does not ship, so every call failed with
`error while loading shared libraries: libcrypto.so.1.1`. A bare `npx jest <file>` then exited 1
printing only that error, which read as a test failure. No upstream Linux prebuilt fits bookworm
(measured 2026-11-08 across every release with a `linux.zip`): through `v2024.04.15.00` they link
OpenSSL 1.1, and from `v2025.03.03.00` they link OpenSSL 3 but need `GLIBC_2.38` against bookworm's
2.36. So it was removed rather than bumped. **Metro and jest use their Node crawler** when the binary
is absent, with no warning and no flag needed: `npx jest <file>` from `frontend/mcm-app` just runs.
File watching works; on a very large tree the first crawl is slower than watchman's, which this repo
has not measured as noticeable. `--no-watchman` is no longer needed, but is harmless.

**A broken binary on `PATH` is worse than none.** Jest only falls back when `watchman` is *absent*;
one that is present and crashes takes the run down with it. A container built before this change
still carries the broken binary until it is rebuilt; until then, keep `--no-watchman`.

## Spec Kit — `pwsh` is half of the SDD toolchain (item #221)

The Spec Kit lifecycle scripts ship as **PowerShell only** (`.specify/scripts/powershell/`), so
`specify` on its own is not enough: without `pwsh` the `/speckit-*` commands cannot run
`create-new-feature.ps1` & co. That failure is **silent** — nothing errors, the spec set simply gets
written by hand with `.specify/feature.json` edited directly, which is how every numbered feature in
`specs/` was produced before this landed. Since SDD is a hard gate for implementation work
(AGENTS.md), the tool that maintains its artifacts belongs in the shared image.

`pwsh` is therefore **baked into the toolchain image** as the self-contained linux-x64 binary
archive (`/opt/microsoft/powershell/7`, symlinked to `/usr/bin/pwsh`), pinned and Renovate-tracked
like the Compose plugin beside it. Being a build-time fetch it needs **no** egress-allowlist entry.

```bash
pwsh --version
pwsh -NoProfile -File .specify/scripts/powershell/create-new-feature.ps1 -DryRun -Json -ShortName 'probe' 'a probe'
```

The dry run is the honest check — it exercises the numbering logic (`{"BRANCH_NAME":"0NN-probe",…}`)
without creating a branch or a directory. `verify-toolchain-present.sh` asserts `pwsh` alongside
`specify`, because an image that silently loses this layer regresses to hand-written specs and
nothing else would report it.

## OpenWiki — the OKF knowledge wiki (feature 043)

`openwiki@0.11.0` is **baked into the toolchain image** (`.devcontainer/toolchain.Dockerfile`, beside
the Claude Code CLI), together with its optional `mermaid` + `jsdom` peer dependencies, so it is
present with no per-developer install. The two peers are installed because their absence is silent:
OpenWiki embeds Mermaid diagrams by default from 0.5.0 and validates every fence after a run, and
without the real parser it downgrades any diagram it cannot verify to a plain `text` fence while
still exiting 0. `scripts/__tests__/wiki-maintain.guard.test.mjs` asserts that CI and this image
install the same three packages, so the two environments cannot drift on what counts as a valid
diagram. Wiki maintenance is a repo
process, not a personal convenience, which is why it lives in the shared image rather than the
dotfiles/personal layer that RTK uses.

Regenerate or refresh the bundle, then gate it:

```bash
pnpm nx wiki-update infrastructure-as-code   # generate/refresh openwiki/
pnpm nx okf-lint  infrastructure-as-code     # OKF conformance gate (also runs in CI)
```

**Always go through the Nx target, never the bare `openwiki` CLI.** The target sets
`OPENWIKI_TELEMETRY_DISABLED=1` — the tool reports usage telemetry to a third-party analytics host by
**default**. In here the egress allowlist would block that anyway, but the Windows host has no such
protection, so the opt-out lives in the invocation path rather than in setup instructions. Per the
repo's standing rule, **do not add the analytics host to `ALLOWED_DOMAINS`** — disabling is by
configuration, never by widening egress. (`containerEnv` sets the same variable as defense in depth
for an ad-hoc call in here.)

**Generation needs a raised Node heap — this is not optional.** The `wiki-update` target sets
`NODE_OPTIONS=--max-old-space-size=8192`. Without it the run dies at Node's default ~4 GB old-space
cap with `FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory` and
aborts (exit 134) after several minutes of paid model work, having written almost nothing. Measured
on a first full generation of this repository, 2026-07-27.

**Diagnosing a run that looks hung:** this generator produces **no incremental stdout** and writes no
pages for many minutes — it plans first, then writes. "No output" is therefore not evidence of a
hang. Before concluding anything is wrong, check the process: zero CPU with an open socket means it
is waiting on the model API and is healthy. Also match liveness on `openwiki`, not on a resolved
script path — the process command line reads `/usr/local/bin/openwiki`, so a `pgrep -f dist/cli.js`
check misses it and can fool you into starting a second concurrent run against the same directory.

Two things that are easy to get wrong:

- **Never run `openwiki --init`.** `--update` creates the bundle when none exists, which is what
  keeps the interactive onboarding wizard — and the `~/.openwiki/.env` it would write — out of the
  picture entirely. No key material is stored in the container.
- **`~/.openwiki` is disposable.** It holds onboarding state, an install id, and a LangGraph SQLite
  checkpoint — **not** the wiki. In code mode the bundle lives in the repository, so a container
  rebuild costs nothing here and there is deliberately **no named volume** for it. Do not add one:
  it would persist an install id and a `.env` we do not want accumulating.

Scope and redaction rules are hand-authored in `openwiki/INSTRUCTIONS.md`, which the generator reads
but never rewrites. **When the gate or a leak scan rejects a generated page, fix that brief and
regenerate — never add an allowlist entry.**

## Startup budget (SC-004)

Warm start of an existing container: **< 15 s**. Cold build from scratch: **< 5 min** on the
workstation. Measure with `time devcontainer build --workspace-folder .` (cold) and a warm
`devcontainer up`.

**Observed during implementation (2026-07-11, this workstation):** image build with the Debian
base layer-cached ≈ **30 s**; a full `devcontainer up` including the docker-in-docker feature
install + firewall apply completed **well under the 5-min budget**. The authoritative from-scratch
cold measurement (empty Docker cache) and the warm-start number are confirmed during the pilot.

---

## Feature 038 — full developer toolchain + personal AI layer + fast startup

Feature 037 shipped a Node+pnpm+DinD pilot image. **038** makes an in-container AI session as
capable as native — the full team toolchain (Rust + cargo utilities, `uv` + Specify CLI,
Node 26 / pnpm / Nx, `gh`) plus the developer's **personal layer** (RTK, Claude plugins/skills,
logins) — **without** a multi-minute reinstall per open. Two levers keep startup fast: a
**prebuilt toolchain image** pulled per-open, and **persistent named-volume caches**.

### The two-Dockerfile image seam (and the forge host stays out of git)

The heavy toolchain lives in [`.devcontainer/toolchain.Dockerfile`](../../.devcontainer/toolchain.Dockerfile)
— built **once** (CI → forge registry `mcm-devcontainer`, or locally) and pulled per-open. The
committed [`.devcontainer/Dockerfile`](../../.devcontainer/Dockerfile) is a **thin** `FROM
${BASE_IMAGE}` whose only job is to let `devcontainer.json` parametrize the base via `build.args`:

```jsonc
"build": { "dockerfile": "Dockerfile",
           "args": { "BASE_IMAGE": "${localEnv:MCM_DEVCONTAINER_IMAGE:mcm-devcontainer}" } }
```

Top-level `image` is **not** substitution-eligible (it would prevent pre-building), but
`build.args` **is** — so the digest-pinned forge ref flows in from the env var
**`MCM_DEVCONTAINER_IMAGE`**, kept in a **gitignored** local env so the **forge host never enters
git** (topology-scrub; same rule as `FORGE_REGISTRY_HOST`).

> **★★ `${localEnv:VAR:default}` truncates a default at its first colon** (verified,
> `@devcontainers/cli` 0.87.0). So the local-fallback tag is **colon-free** — `mcm-devcontainer`
> (Docker reads it as `:latest`) — matched by the local build script. A colon-containing **env
> value** (the forge `…@sha256:…` digest) passes through intact; only the literal *default* is
> affected. Do not "fix" the default to `:local` — it silently becomes `mcm-devcontainer`.
>
> **★★★ Under VS Code, `MCM_DEVCONTAINER_IMAGE` is REQUIRED — the default is NOT applied.**
> The VS Code Dev Containers extension (verified, CLI 0.463.0) does **not** honor the
> `${localEnv:VAR:default}` default: with the var unset it passes `--build-arg BASE_IMAGE=`
> (empty), which overrides the Dockerfile ARG default and fails with **`base name (${BASE_IMAGE})
> should not be blank`**. (`@devcontainers/cli` *does* apply the default, so the headless path is
> zero-config; VS Code is not.) **Set the env var before opening in VS Code:**
>
> ```powershell
> # local image:
> setx MCM_DEVCONTAINER_IMAGE mcm-devcontainer
> # …or the forge fast path:
> setx MCM_DEVCONTAINER_IMAGE <host>/<ns>/mcm-devcontainer@sha256:<digest>
> ```
>
> Then **fully quit and reopen VS Code** (`setx` only affects new processes) and rebuild. To verify
> what the runner will use: `devcontainer read-configuration --workspace-folder .` →
> `.configuration.build.args.BASE_IMAGE` must be non-empty.

**Fast path (forge image):** put `…/mcm-devcontainer@` plus the digest committed in
`.devcontainer/devcontainer-image.digest` (item #1308: the reviewed pin, which registry retention
protects) into your gitignored `MCM_DEVCONTAINER_IMAGE`, then rebuild the container → a `docker pull`,
not a compile. `bash .devcontainer/sync-devcontainer-pin.sh` does the substitution for a `KEY='value'`
env file such as the sandbox's `~/.mcm-sandbox-env`; on Windows `setx` the same ref. Images are
published only from `main` (a push touching the image inputs), the Friday cron and `workflow_dispatch`
(item #1312); a push to any other branch publishes nothing. A run on `main` then opens, or updates, the
one PR that bumps the committed digest (branch `devcontainer-image-pin`, item #1311), which a person
merges. To resolve a digest by hand, **get it from the registry,
not from the run summary** — the workflow writes it to `$GITHUB_STEP_SUMMARY` and this forge exposes
no way to read it back (item #268). The `manifests/<sha>` recipe, and why the packages API returns
the wrong digest, are in [devcontainer-sandbox.md §7d](devcontainer-sandbox.md).

**Offline fallback:** `pnpm nx build-devcontainer-image infrastructure-as-code` (or `node
scripts/build-devcontainer-image.mjs`) builds `mcm-devcontainer` locally. Leave
`MCM_DEVCONTAINER_IMAGE` unset → the `build.args` default resolves to it. **This is the SC-011
one-time cost** — the cargo-utility set compiles from source (several minutes); it does not recur
on subsequent opens.

### Persistent caches (nothing re-downloads across recreation)

`devcontainer.json` mounts a named volume per **download** cache:
`mcm-cargo-registry` → `~/.cargo/registry`, `mcm-cargo-git` → `~/.cargo/git`,
`mcm-uv-cache` → `~/.cache/uv`, `mcm-pnpm-store` → `~/.local/share/pnpm/store`
(plus 037's `mcm-commandhistory` and 038's personal `mcm-claude` → `~/.claude`).

> **★★ Only DOWNLOAD caches are volumed — NOT `~/.rustup` or `~/.cargo/bin`.** The rustup toolchain
> and cargo utilities are **baked** into the image and must **track the image**: refreshing the
> prebuilt image (a new digest) is how you get updated tools (FR-013). A persistent volume over
> `~/.rustup` would let a **stale** volume shadow a refreshed toolchain (Docker copy-up populates a
> *fresh* volume from the baked dir, but an *existing* non-empty volume wins on the next image) — so
> `mcm-rustup` was deliberately **dropped**. The volumed caches are all dirs that are **empty in the
> image** and runtime-populated by your own builds, so there is no stale-shadow.
>
> **Ownership:** the image pre-creates + `chown coder:coder`s each cache-dir target so Docker's
> empty-volume **copy-up carries `coder`'s uid (1000)** into a fresh volume. A root `onCreateCommand`
> `chown -R coder:coder` repairs a volume that a prior aborted run left root-owned. If `cargo`/`pnpm`
> report permission errors writing the cache, re-run that chown (`sudo chown -R coder:coder ~/.cargo
> ~/.cache/uv ~/.local/share/pnpm ~/.claude`).

To force a toolchain refresh after a new image: `rustup update`, or `docker volume rm` the relevant
cache volume, then reopen.

### ★★ Editing a file under `node_modules/` writes into the pnpm STORE — every copy changes, and `pnpm install` will not undo it

Instrumenting a dependency is a legitimate move and sometimes the only one: item #242's root cause
was found by adding a single `appendFileSync` to Metro's `deriveAbsolutePathFromContext`, which
named the offending `require.context` in one build. What makes it dangerous here is not the edit —
it is **what else the edit touches**.

pnpm's store is content-addressed and `node_modules` entries are **hardlinks into it**, so files
with identical content share one inode **even across different package versions**. Measured
2026-09-07 on this container. Three paths that look like three copies:

```bash
$ stat -c '%i %h %n' node_modules/.pnpm/metro@0.84.{5_supports-color@8.1.1,6_supports-color@7.2.0,6_supports-color@8.1.1}/node_modules/metro/src/lib/contextModule.js
601279 4 …/metro@0.84.5_supports-color@8.1.1/…/contextModule.js
601279 4 …/metro@0.84.6_supports-color@7.2.0/…/contextModule.js
601279 4 …/metro@0.84.6_supports-color@8.1.1/…/contextModule.js
```

One inode, link count **4**. `contextModule.js` is byte-identical in metro 0.84.5 and 0.84.6, so the
version in the path is decoration — and the fourth link is the store entry itself
(`.pnpm-store/v11/files/fc/9a7b…`, whose **name is the hash of the ORIGINAL content**). Note the
store is the in-workspace `.pnpm-store/` (gitignored), not the `~/.local/share/pnpm/store` volume
named above, so the blast radius is this workspace rather than the machine.

Two consequences, both of which bit during #242:

- **A per-file backup-then-patch LOOP corrupts its own backups.** Backing up each of the three paths
  and then patching it yielded a file patched three times, and backups that were progressively
  dirtier — `bak1` clean, `bak2` one injected line, `bak3` two. "Restore each file from its own
  backup" therefore *reinstates* the corruption. Only the first backup was ever clean.
- **The store entry now disagrees with its own content hash**, and nothing re-verifies that on an
  ordinary `pnpm install` — the corruption outlives a reinstall and is inherited by anything else
  resolving that content.

So, when you must patch a dependency:

1. `stat -c '%h %i'` it first. A link count > 1 means other paths — and the store — change with it.
2. **Record the clean `md5sum` before the first write.** That single hash is the only thing that can
   prove the tree is back, and it is cheap.
3. Patch **one** path and expect the duplicates to follow. Do not loop over "each copy".
4. Restore, then verify: the md5 from step 2, **and** `pnpm store status`, which walks the store and
   answers `Packages in the store are untouched` (exit 0) or names what was modified. That is the
   independent check — run it before you commit or claim a clean tree.

Recovery when the backups are already dirty (as above): strip the injected lines **by content**
rather than restoring a file, then confirm against the clean md5 and `pnpm store status`.

### ★★ Claude Code's global config is `~/.claude.json` — a SIBLING of the volume, not inside it

`mcm-claude` mounts the `~/.claude` **directory**, so it is easy to assume all of Claude Code's
state persists. It does not. The global config file lives *beside* that directory in `$HOME`, on the
ephemeral overlay. Measured 2026-08-27 in the sandbox dev container:

```
/dev/vdd on /home/coder/.claude type ext4    ← the volume, the DIRECTORY
/home/coder/.claude.json                     ← plain file on the overlay, NOT a symlink
```

| File | Holds | Before item #257 |
| --- | --- | --- |
| `~/.claude/.credentials.json` | `claudeAiOauth` (access + refresh token), `mcpOAuth`, org uuid | persisted |
| `~/.claude.json` | `oauthAccount`, `userID`, `machineID`, per-project session history, `pluginUsage` | **lost on recreate** |

> **This is why 038's SC-007 ("0 re-login across a recreate") appeared to hold when it was not
> actually being kept.** The *credential* was on the volume, so the login genuinely survived; the
> account identity and every project's session history sitting next to it did not. A guarantee that
> holds by accident fails silently the moment the accident stops — and
> `verify-personal-layer.sh` said so in a comment ("Claude/Expo logins live in ~/.claude
> (persisted)"), which is the half-truth that kept anyone from looking.

**The fix is `CLAUDE_CONFIG_DIR=/home/coder/.claude` in `containerEnv`**, not a symlink. That
variable relocates the config *root*; from the shipped binary's own path builder (claude-code
2.1.224):

```js
globalConfig: path.join(e || os.homedir(), ".claude.json")
userSettings: path.join(e || path.join(os.homedir(), ".claude"), "settings.json")
```

— `e` being `CLAUDE_CONFIG_DIR`. Pointing it at `~/.claude` is therefore **a no-op for every path
except `.claude.json`**: settings, plugins, projects, sessions, backups and credentials already
resolve there and are unchanged; only the one orphaned file moves onto the volume. Verified
empirically — a run with the variable set to an empty temp dir created `.claude.json`, `backups/`,
`projects/`, `plugins/` and `sessions/` inside it.

> ⚠️ **Do not "fix" this with a symlink from `~/.claude.json` into the volume.** Claude Code
> *replaces* that file rather than editing it in place (hence its rolling `~/.claude/backups/`), so
> a write-then-rename swaps the symlink for a regular overlay file — restoring the bug silently,
> with the symlink you added still in the commit history to reassure you.

`.devcontainer/persist-claude-config.sh` (run once by `onCreateCommand`) seeds the new location so
the switch carries the existing identity across instead of starting blank beside a valid credential.
It is idempotent and never blocks the container (FR-014): target present → no-op; else `~/.claude.json`
→ copy it; else restore the newest parseable snapshot from `~/.claude/backups/` (the path that
recovers the identity *after* the recreate that destroyed the overlay copy); else do nothing and let
Claude Code create it on the volume.

> **Both config files carry it.** `.devcontainer/sandbox/devcontainer.json` is a *duplicate* of
> `.devcontainer/devcontainer.json`, not an extension of it (feature 060, until FR-032 collapses
> them), and it has its own `containerEnv` and its own `onCreateCommand`. A change made to only one
> of them applies to only one path — and since the sandbox is the path in daily use, editing the
> Docker Desktop file alone produces a fix that is real, committed, and inert.

`verify-personal-layer.sh` asserts this directly, by **device ID** rather than by path spelling
— `stat -c %d` on the config root must differ from `$HOME`, which proves it is really the mounted
volume and not an overlay directory that merely has the right name. An unset or misspelled
`CLAUDE_CONFIG_DIR` fails the harness instead of reading as healthy.

### Personal layer via an out-of-repo dotfiles repo (never committed here)

The committed `.devcontainer/` carries **zero** personal tools, plugins, or credentials (FR-009).
Your personal layer ships from a **separate dotfiles repo** whose root `install.sh` the Dev
Containers runner auto-runs as a post-create personalization pass. Wire it per-developer — this is
a **per-user setting**, never in the committed `devcontainer.json`:

- **VS Code:** User settings → `dotfiles.repository` = your dotfiles repo (optionally
  `dotfiles.installCommand`, `dotfiles.targetPath`).
- **Headless CLI:** `devcontainer up … --dotfiles-repository <url>`
  `[--dotfiles-install-command install.sh] [--dotfiles-target-path ~/dotfiles]`.

The `install.sh` (idempotent, login-preserving) should:
1. Build **RTK** into the **persisted** volume: `cargo install --git <rtk-url> --root ~/.claude/tools rtk`
   (NOT `~/.cargo/bin` — that is ephemeral and would be lost on recreate, and voluming it would
   shadow the baked cargo utilities — research D3/D7), add `~/.claude/tools/bin` to PATH, then
   `rtk init -g`.
2. Install your Claude plugins/skills, **guarded** to skip anything already present on the
   persisted `~/.claude` volume.
3. Leave logins (Claude / `gh` / Expo) to the `~/.claude` volume — authenticate once, then reused.
4. **Fail loud** on a blocked source, naming it (crates.io / GitHub / marketplace) — never silently
   half-configure (FR-015).

A worked, copy-ready template lives in the feature's implementation notes (drop it into your
dotfiles repo and set `RTK_GIT_URL`). **Absent personal layer = still fully team-capable** — the
container comes up with the whole toolchain; only the personal conveniences are missing (FR-014).

### Verify (038 additions)

```bash
# headless, from a host bash on a populated workspace volume:
devcontainer exec --workspace-folder . bash .devcontainer/verify/verify-toolchain-present.sh   # SC-001/002
devcontainer exec --workspace-folder . bash .devcontainer/verify/verify-caches-persist.sh      # SC-005
devcontainer exec --workspace-folder . bash .devcontainer/verify/verify-firewall-allowlist.sh  # SC-009
devcontainer exec --workspace-folder . bash .devcontainer/verify/verify-personal-layer.sh      # SC-006/007 (skips clean if absent)
devcontainer exec --workspace-folder . bash .devcontainer/verify/verify-committed-clean.sh     # SC-010
```

### Forge git/registry access from inside the container

On this path the default-deny `init-firewall.sh` egress firewall blocks git pull/push and image
pulls to the **tailnet forge** until its host is allowlisted (the sandbox path handles the forge in
its host-side policy instead — see [devcontainer-sandbox.md](devcontainer-sandbox.md) § 4). Wire it
like `MCM_DEVCONTAINER_IMAGE` — via the **host** env, so the topology-sensitive host literal never
enters git:

```powershell
setx FORGE_REGISTRY_HOST <forge-host>     # e.g. the host from `git remote get-url origin`
```

Then fully restart VS Code and rebuild. `devcontainer.json` `containerEnv` reads it via
`${localEnv:FORGE_REGISTRY_HOST}`, and `postStartCommand` forwards it **through sudo**
(`sudo env FORGE_REGISTRY_HOST=… bash init-firewall.sh`) — a plain `sudo` resets the environment,
so without the `env` pass the auto-firewall would silently skip the forge. Unset → the container
still comes up, just without forge egress. **One-off (no restart):** re-run in the container:
`sudo env FORGE_REGISTRY_HOST=$(git remote get-url origin | sed -E 's#.*://([^/:]+).*#\1#') bash .devcontainer/init-firewall.sh`.

> If the forge is a **tailnet** host, first confirm it is routable from the container
> (`getent hosts <host>` resolves *and* egress works with the firewall temporarily open) — a
> container has no tailnet route unless the host's networking provides one. On Docker Desktop +
> WSL2 it typically does; if not, push/pull from the **host** instead (the named volume is visible
> to host tooling too).

### 037 reminders that still apply (do not regress)

- `"dev.containers.mountWaylandSocket": false` (VS Code User settings) — else a privileged DinD
  container refuses to start on Docker Desktop + WSL2.
- `containerEnv.DOCKER_CONFIG=/home/coder/.docker-dind` (committed) — makes the in-container docker
  ignore the VS Code host-side `credsStore` helper (else nested `docker pull` fails exit 255).
- `init-firewall.sh` flushes only INPUT/OUTPUT — never `-X` / `-F FORWARD` (that deletes dockerd's
  chains and breaks nested networking).
- `workspaceFolder`/`workspaceMount` stay omitted (hardcoding breaks the clone-in-volume path → exit 127).
