# Runbook: Android Emulator & APK Builds (Mobile E2E)

> Procedures for mobile E2E on the Windows 11 host and in the Docker Desktop dev container. Loaded on demand — referenced from AGENTS.md. For the flakiness-diagnosis protocol and the BFF-container E2E modes, see [e2e-testing.md](e2e-testing.md).

## Mobile E2E approach — CI for agent flows and native-layer changes; local emulator to iterate

**Decision rule (read this before running any mobile E2E):**

| Mobile flows | Where to run | Why |
|---|---|---|
| **Agent flows** (`agent-*.yaml`, `assistant-*.yaml` — anything that drives the dock → `/bff-api/agent/run`) | **CI: the `app-e2e` job of `.forgejo/workflows/app-ci.yml`** — runs by default whenever the mobile half runs | The local Windows path runs them against the **Metro dev server, which OOM-crashes after ~1–2 agent `/run` calls** (V8 heap dump in Metro's log → the app then shows a black screen / `status 0` "RN networking issue"). That instability — not the app — has burned entire sessions. The CI job removes Metro and Windows entirely. |
| **Non-agent flows, for a NATIVE-layer change** — an Expo / React Native SDK bump, a native module added/removed/upgraded, `app.json` / `android/` config | **CI, opt-in full suite**: label the PR **`mobile-e2e-full`**, or dispatch app-ci with `mobile_suite=full` | The change alters the binary *every* flow runs on, so every flow needs re-proving — on the standalone release APK the change actually ships as, not on a debug build against Metro. A local DinD emulator is the slow, flaky way to get that evidence. |
| **Non-agent flows, while iterating** on a JS/UI change (login, collection/movie CRUD, sort, browse — no `/run`) | **Local emulator** (the ritual below) | These don't hit the agent route, don't hammer Metro, and iterate fast locally (`pnpm nx e2e:mobile mcm-app`, or one flow via `scripts/maestro-run.sh`). |

**The `app-e2e` job of the Forgejo `app-ci` workflow is the supported harness for CI mobile E2E.**
It is **Metro-less**: it builds a **standalone embedded-bundle APK** (`APK_VARIANT=release`,
`APK_ABI=x86_64` → `pnpm nx run mcm-app:build-apk`, JS baked in, with
`EXPO_PUBLIC_BFF_NATIVE_URL=http://localhost:8082` and `EXPO_PUBLIC_KEYCLOAK_NATIVE_URL=http://localhost:8099`
inlined), runs it against the **containerized dev BFF (:8082) + containerized production gateway +
MCP** on a **KVM emulator on the `kvm` host runner**, `adb reverse`s 8082/8099 (Keycloak's issuer is
pinned to `localhost`, so `10.0.2.2` would break login — see
[below](#which-address-for-which-service--10022-for-metro-adb-reverse-for-keycloakbff)), and runs
the flows per-file in two halves.

The Maestro CLI it runs is pinned. `scripts/ci-install-maestro.sh` holds a (version, sha256) pair,
Renovate moves the version (item #224), and the script installs the release zip into the job-private
`${{ runner.temp }}/mcm-maestro`, removed when the job ends (item #1147). It replaced
`curl https://get.maestro.mobile.dev | bash`. That installer took `releases/latest` unless
`MAESTRO_VERSION` was set, installed into the `ci` user's shared `~/.maestro`, and appended a PATH line
to `~/.bashrc` and `~/.zshrc` on every run. Maestro's state (`tests/`, `deps/`, `sessions/`,
`analytics.json`) is job-private as well (item #1152). The CLI derives it from the JVM's `user.home`,
so the install step writes `MAESTRO_OPTS=-Duser.home=<dir>/home` and `MCM_MAESTRO_HOME=<dir>/home` to
`$GITHUB_ENV`, and the debug readers use `MCM_MAESTRO_HOME`. `<dir>/home/.android` links to the real
`~/.android`, so Maestro keeps the adb key adb already uses. Off CI, with neither variable set,
Maestro and the readers use `~/.maestro` as before.

1. **Agent half — always** (`MOBILE_SUITE=agents`, the default): `scripts/ci-mobile-agent-flows.sh` —
   gating → enable-anthropic → the agent flows → disable, then `admin-settings-access` last after a
   Chrome SSO reset (it logs in as the seeded mc-admin). Up to 3 attempts per flow, each capped at 420 s
   (`MCM_FLOW_TIMEOUT_SECONDS`): a hung Maestro is a failed attempt, retried, not a step-ceiling kill that
   bypasses the tier rule below (item #1270, main run 9950). After a timed-out attempt the script captures the
   diagnostics, then resets Maestro (`reset_maestro_after_timeout` in `scripts/ci-mobile-lib.sh`, item #1385): see
   [A flow fails in 3 seconds with "Connection refused"](#a-flow-fails-in-3-seconds-with-connection-refused). The list and each
   flow's tier live in `AGENT_FLOW_TIERS` in `scripts/mobile-flows.mjs` (`node scripts/mobile-flows.mjs
   ci-agent` prints them; feature 117). **Gate** flows fail the step, as every flow did before.
   **Model-decision** flows assert on what a live model or the movie database answers. They are skipped
   on `pull_request`, and they run on main pushes and dispatches: on a main push only when `app-e2e` runs
   at all (the `app` path filter), but then whatever the `mobile` filter says. A final failure is recorded with
   `tier=model-decision` and never fails the step: one varying answer (`agent-disambiguation`, main
   run 9004) used to turn main red and stop the deploy. The `Mobile agent flow results` step
   (`maestro-agent-results`) publishes the per-tier counts, green runs included. The tier rule is in
   [testing tiers](../../openwiki/invariants/testing-tiers.md).
2. **Full suite — opt-in only** (`MOBILE_SUITE=full`): `scripts/ci-mobile-full-flows.sh`, after the
   agent half, on a **second emulator with a phone-sized AVD (`profile: pixel_6`)**. The agent step
   boots the action's default 320x640 device; the non-agent flows were written against a Pixel 7, and
   on the 320x640 AVD 15 of 22 failed on geometry alone (app-ci run 5499: the profile screen's logout
   button below the fold, Gboard covering the registration fields, the card-centre tap in
   `_navigate-to-collection-helper.yaml` landing on the card's *Edit* button). Re-profiling the agent
   AVD would change every default run, so the second boot is paid only by the opt-in run. It runs every non-agent flow the local `e2e:mobile` suite
   runs — the selection is shared, in `scripts/mobile-flows.mjs` (`node scripts/mobile-flows.mjs
   ci-full` prints it), so the two cannot drift. Excluded: the agent flows (the agent half owns
   them), the Metro-restart-only `session-timeout*` flows (`MANUAL_FLOWS`), and `CI_FULL_EXCLUDED` in
   that file, each entry with its reason. Each flow gets a `pm clear`ed app (they `launchApp` with
   `clearState: false`, exactly as `maestro-e2e.mjs` prepares them locally), Chrome is reset (`pm
   clear` + First-Run skip) once before the batch, 2 attempts per flow, and the
   batch runs to the end and fails if ANY blocking flow failed. `CI_FULL_NON_BLOCKING` in the same file
   lists flows that run (one attempt) and are reported but cannot fail the step, each tagged
   **ENVIRONMENTAL** or **KNOWN DEFECT** with the run that measured it — today only `movie-sort`
   (KNOWN DEFECT: with the default visible columns, `sort-dir-toggle` is past the right edge of the
   sort row's horizontal ScrollView on a 411dp-wide phone). A listed flow that passes is reported
   `PASS-REMOVE-NONBLOCKING`. `login-invalid` was listed until item #985: its two `back` presses
   never closed the Custom Tab, because Keycloak autofocuses the username field on its error page, so
   the first `back` only dismissed the keyboard and the second went back in history to the
   pre-submission form. It now asserts Keycloak's `Invalid username or password.` and closes the tab
   with Chrome's own Close-tab button, and it blocks like any other flow. After the table, the results
   step also runs `scripts/maestro-failure-summary.mjs`, which prints, for every **failed attempt**,
   the failing step, Maestro's message, the elements on screen and the device-log lines about the app
   and Chrome (URL queries withheld). That covers a flow that passed on its retry too: on run 7815
   `auth-guard` read `PASS 2` and its failed first login was otherwise lost with the runner. So a
   **green** run's failure can be checked against its stated cause rather than taken on trust (the
   device capture itself is published only on a red run). That summary named item #986's mechanism on
   run 7820: Google Play services' persistent process died 0.6 s into `auth-guard`'s Custom Tab, and
   Android killed Chrome with it (`depends on provider …FontsProvider in dying proc
   com.google.android.gms.persistent`), so the tab vanished and the app saw a dismissed login — not a
   cold Chrome (a Keycloak warm-up after each reset was tried on run 7815 and did not help). The device
   log is enlarged and cleared per attempt, so a capture covers that attempt instead of the last second of
   Maestro's own polling. `E2E_COLLECTION_NAME` / `E2E_MOVIE_TITLE` are
   fixed non-secret fixture values (`E2E Browse` / `Alpha`, from the seeded base dataset). The
   per-flow table (`flow · result · attempts · seconds`) is the `maestro-full-results` step — in the
   counts bundle on a green run and the failure digest on a red one. **Cost, measured on app-ci run 5502:** the `maestro-full-flows` step took 1748 s (29 min, 24 flows, two of them failing through a retry), plus a second emulator boot (~2-3 min) — roughly **+30-35 min** on top of an agents-only run. The job
   ceiling is 110 min in full mode (75 otherwise).

- **When the mobile half runs:** every push to `main` and every `workflow_dispatch`. On a
  `pull_request` it runs only when the PR touches a path in the job's `mobile` filter (`frontend/**`,
  `agents/**`, `mcp-servers/**`, `backend/**`, `packages/**`, the workflow itself, or the Maestro
  runner scripts) **or** carries the `mobile-e2e` **or** `mobile-e2e-full` label; otherwise the PR
  gets the web E2E and integration tiers from the same job and skips the ~35-min emulator half. Only
  `mobile-e2e-full` / `mobile_suite=full` adds the full suite — `main` pushes stay agents-only.
  **Adding a label does not start a run.** `app-ci.yml`'s `pull_request:` trigger takes the default
  event types (opened, synchronize, reopened), not `labeled`, and the label is read from the event
  that started the run. A label applied after the PR was opened is ignored until the next push, or
  until the PR is closed and reopened; the new run then cancels the unlabelled one (`concurrency`
  is per ref). The labels endpoint needs an issue-scoped token: the `git credential fill`
  credential that opens PRs answers 403 `read:issue` (measured on PR #1057).
- **Trigger on a branch without a PR:** `POST …/actions/workflows/app-ci.yml/dispatches` with
  `{"ref":"<branch>","inputs":{"provider":"anthropic","mobile_suite":"full"}}` (omit `mobile_suite`
  for the agents-only default) and the `git credential fill` credential — the full recipe, and why a
  dispatched run posts **no commit status**, is in
  [ci-diagnostics.md](ci-diagnostics.md#verifying-a-branch-without-opening-a-pull-request). The runner
  has capacity 1: never fire a dispatch while another app-ci run is in flight.
- **Watch / diagnose:** for a PR or `main` push, `node scripts/ci-status.mjs watch --pr <n>` (or
  `--sha`), then `node scripts/ci-status.mjs failure … --job app-e2e` for the published failure
  digest; for a dispatched run read `/actions/tasks` as described in ci-diagnostics.md. A failed
  attempt's view hierarchy, screenshots and logcat land in the bundle under
  `_mobile-diagnostics/<flow>-attempt<n>/` (captured in-script by `ci-mobile-lib.sh`, because the
  emulator is gone before the collect step and this forge exposes no artifact API).

**If you must run an agent mobile flow locally (debugging the flow itself, not the app):** point the
app at the **dev-container BFF (:8082)** instead of Metro's BFF so the OOM-prone server is the
*container*, not Metro (Metro then only serves JS). And per the durable note below: **confirm Metro
`:8081`=200 AND restart Metro between agent-run batches** — a black screen or `status 0` almost
always means Metro died, not a code bug.

## Android emulator in the dev container (Linux KVM — feat devcontainer-android-emulator)

**Which dev container:** since feature 060 the daily dev container runs on a **Docker Sandbox
microVM**, which cannot provide `/dev/kvm` — so **the emulator does not run there**. The Docker
Desktop dev container (privileged Docker-in-Docker) is retained **solely for this emulator** — see
[devcontainer-sandbox.md](devcontainer-sandbox.md) and [devcontainer.md](devcontainer.md). Everything
in this section applies to that Docker Desktop container.

**That dev container runs the emulator natively — no Windows host needed.** The full Android SDK
+ an `android-34` `google_apis` `x86_64` system image are **baked into the toolchain image**
(`.devcontainer/toolchain.Dockerfile`), so nothing downloads per-open (build-time fetch, before the
egress firewall exists — no `dl.google.com` allowlist entry, same model as the Rust/uv toolchains).
The privileged Docker Desktop (DinD) dev container exposes the host `/dev/kvm`, so the emulator boots
with hardware accel. Proven live 2026-07-22 (headless, `boot_completed=1`, API 34).

```bash
scripts/devcontainer-android.sh boot     # grant /dev/kvm + ensure AVD + headless boot + adb-reverse 8082/8099
pnpm nx e2e:mobile mcm-app               # or: scripts/maestro-run.sh tests/e2e/mobile/<flow>.yaml
scripts/devcontainer-android.sh status   # adb devices
scripts/devcontainer-android.sh stop     # kill the emulator
```

`postStartCommand` runs `devcontainer-android.sh` (no arg = **prepare**: grants `/dev/kvm` access +
creates the AVD) on every start — cheap and idempotent. The ~4 GB **boot** is on-demand (the `boot`
subcommand), not automatic, so a normal session pays nothing. On a host without nested KVM the
script no-ops cleanly (the emulator would be unusably slow — use CI).

**`adb reverse`, not `10.0.2.2`, for the BFF and Keycloak:** `boot` tunnels the dev BFF (`:8082`) +
Keycloak (`:8099`) via `adb reverse` because Keycloak's issuer and cookies are pinned to `localhost`
(`KC_HOSTNAME=http://localhost:8099`), so login only completes when the app reaches both at
`localhost` — the same choice CI makes, and the same reason as on the Windows host
([below](#which-address-for-which-service--10022-for-metro-adb-reverse-for-keycloakbff)). Point
the app at the **containerized dev BFF (`:8082`)**, not Metro — see [e2e-testing.md](e2e-testing.md).

### ★ You can EMULATE in the dev container, but you cannot BUILD the APK there

Measured 2026-07-26. The baked SDK makes `adb`, `avdmanager` and a KVM emulator work — but a local
`pnpm nx run mcm-app:build-apk` still fails:

- **The Gradle distribution is baked.** `./gradlew` would otherwise download its own distribution
  from `services.gradle.org`, which the egress firewall blocks (`Downloading … gradle-9.4.1-bin.zip
  failed: timeout`), so `toolchain.Dockerfile` bakes it at image-build time (pre-firewall), and
  `verify-toolchain-present.sh` asserts it.
- **Gradle then resolves the Android/Maven plugin graph, and that is where the build dies** —
  `foojay-resolver`, Maven Central, Google's Maven, the Gradle Plugin Portal → `Plugin [id:
  'org.gradle.toolchains.foojay-resolver-convention'] was not found in any of the following
  sources`. **Not fixed, and not worth fixing this way:** pre-seeding that whole graph into the image
  is impractical, and the alternative is adding four build-artifact domains to the egress allowlist,
  which is the reflex this repo deliberately does not have.

**So the supported paths for a release APK are CI (`app-ci`'s `app-e2e`, `cd-deploy`'s `prod-apk`),
or a build container with its own egress.** Nested-container egress is NOT firewalled (the FORWARD
chain is dockerd's), which is the same escape hatch the Playwright runs use.

**The launch check runs in `app-e2e`** (feature 087). After `adb install` and before the agent flows,
[`scripts/android-launch-smoke.sh`](../../scripts/android-launch-smoke.sh) checks that the release
APK launches, that the login screen appears, and that the device log has no fatal error. It reports
the commit status `app-ci / android-launch`, for example `launch=ok login-screen=visible fatal=0`. Read
that before a Maestro failure: if launch failed, every flow fails for the same reason. Both release
builds (`app-e2e` and `prod-apk`) set a 4 GB Gradle heap with `-XX:+ExitOnOutOfMemoryError` in the
user-level `gradle.properties`, which `prod-apk-gradle-heap.guard.test.mjs` checks.

The dev-container image bakes **Gradle 9.4.1**, the version SDK 58's wrapper asks for. Until the image
is rebuilt (`node scripts/build-devcontainer-image.mjs`, or pull the CI-published one), an older image
still has 9.3.1, so the wrapper tries to download 9.4.1 and fails behind the firewall.

If you only need to unblock a single artifact rather than a whole build, fetch it through a
throwaway container into the cache — this is how the Gradle distribution was obtained before it was
baked (note `--user 0:0`; the default uid cannot write the bind mount, and you get a bare
`curl: (23)` if you forget):

```bash
D=~/.gradle/wrapper/dists/gradle-9.4.1-bin/<hash>
docker run --rm --user 0:0 -v "$D":/out curlimages/curl:latest \
  -sSL -o /out/gradle-9.4.1-bin.zip https://services.gradle.org/distributions/gradle-9.4.1-bin.zip
sudo chown -R coder:coder "$D"
```

> **The general lesson, which has now cost three sessions:** *asserting the tools exist is not
> asserting the workflow works.* `verify-toolchain-present.sh` passed on a container with no Android
> SDK, then on one whose Docker daemon was dead, then on one that could emulate but not build. Each
> time the fix was to assert the capability, not the binary.

**Agent flows still prefer CI.** The [decision rule](#mobile-e2e-approach--ci-for-agent-flows-and-native-layer-changes-local-emulator-to-iterate)
above holds: the local emulator is for ITERATING on **non-agent** flows + the rare local agent-flow debug;
agent flows run in the `app-ci.yml` `app-e2e` job (local Metro OOM-crashes after ~1-2 `/run` calls).

## Android (Emulator) — Windows host

Use Maestro CLI for all Android UI testing. **(For agent flows, prefer the CI job above — this
local ritual is for non-agent flows and for the rare local agent-flow debug.)**

### Which address for which service — `10.0.2.2` for Metro, `adb reverse` for Keycloak/BFF

**QEMU's `10.0.2.2` host alias works on this Windows 11/Hyper-V machine** (measured 2026-08-23). From
the emulator, `10.0.2.2` both pings the host and completes TCP connections to it. An older claim that
it was broken wasted a session; it was refuted with a negative control (a port with no listener
returns `rc=1` while real ports return `rc=0`), because "nothing answered" alone never distinguishes
a broken gateway from an empty port:

```text
adb shell 'nc -w 4 10.0.2.2 8082 </dev/null >/dev/null 2>&1; echo rc=$?'   # rc=0
adb shell 'nc -w 4 localhost 59999 </dev/null >/dev/null 2>&1; echo rc=$?' # rc=1  (control)
```

So `adb reverse` is not a workaround for a broken `10.0.2.2`. The two transports are not interchangeable, and each is required for a *different* reason.

**Metro → `10.0.2.2:8081`, and `adb reverse` cannot change that.** An RN 0.85 debug build resolves its
dev server to `10.0.2.2:8081` by default, **not** `localhost`, so a `adb reverse tcp:8081` tunnel is
simply not consulted for the bundle fetch. Proved by reading the app's own sockets:

```text
adb root; adb shell "ss -tnp | grep 8081"
ESTAB  [::ffff:10.0.2.15]:40178  [::ffff:10.0.2.2]:8081
```

So **Metro must be published on host port 8081**. If something else already holds that port, the app
hangs on the splash screen *forever with no redbox and no error* — the handshake succeeds and no
response ever comes. A stale VS Code dev-container forward does exactly this; see
[the shared-port-space section](devcontainer-sandbox.md) for how to identify the owner. Check the
owner, not the reachability:

```powershell
Get-NetTCPConnection -LocalPort 8081 -State Listen |
  ForEach-Object { (Get-Process -Id $_.OwningProcess).ProcessName }
```

**Keycloak and the BFF → `localhost` via `adb reverse`, because of cookies.** Keycloak is pinned with
`KC_HOSTNAME=http://localhost:8099`, so it issues its cookies for `localhost`. Reaching the *same*
server at `10.0.2.2:8099` loses them and login dies mid-flow with a Keycloak `error="cookie_not_found"`
and an app-side `[native-auth-callback] no code param — aborting`. Point the app at `localhost` and
tunnel it:

```powershell
adb reverse tcp:8082 tcp:8082    # BFF
adb reverse tcp:8099 tcp:8099    # Keycloak
```

Re-run those after every emulator restart. Set them via `EXPO_PUBLIC_BFF_NATIVE_URL` /
`EXPO_PUBLIC_KEYCLOAK_NATIVE_URL` **with `--reset-cache`** — Metro's transform cache does not key on
inlined `EXPO_PUBLIC_*` values, so without it you keep serving the old URLs. Verify rather than assume,
by grepping the bundle Metro actually serves:

```bash
curl -sS "http://localhost:8081/.expo/.virtual-metro-entry.bundle?platform=android&dev=true" -o /tmp/b.js
grep -c 'localhost:8082' /tmp/b.js     # expect 1
grep -c '10\.0\.2\.2:8082' /tmp/b.js   # expect 0
```

### Two emulator-state traps that look like app bugs

- **A second MCM build steals the OAuth redirect.** `app.json` sets `"scheme": "mcm-app"`, so *every*
  installed build claims `mcm-app://native-auth-callback` regardless of bundle id. With a pre-rebrand
  `com.jumbleknot.mcmapp` still installed alongside `com.grumpyrobot.mcmapp`, Android shows an
  "Open with" chooser mid-login that Maestro cannot answer, and the flow times out. Check with
  `adb shell pm list packages -3`; resolve by uninstalling the stale build, or once via the chooser's
  **Always**. CI never sees this — its emulator is fresh.
- **A live Chrome SSO session breaks the *next* login.** If Keycloak has already authenticated the
  browser, the helper still types credentials into the form and Keycloak rejects the submission with
  `error="already_logged_in"`, redirecting back with **no `code`**. The CI runners handle this with
  `reset_chrome_sso` in `scripts/ci-mobile-lib.sh` (shared by both mobile runners): `adb shell pm clear
  com.android.chrome`, then re-skip the FRE.

### Session startup ritual (mandatory order)

```powershell
# 1. Start emulator — -no-snapshot-load is critical; without it ADB sometimes
#    can't connect after a Windows reboot.
& "$env:LOCALAPPDATA\Android\Sdk\emulator\emulator.exe" -avd Pixel_7-35 -no-snapshot-load
# Wait for the emulator to fully boot (home screen visible before continuing).

# 2. Establish the ADB reverse tunnels for the BFF + Keycloak (repeat after every emulator start).
#    Metro needs none — the debug build reaches it at 10.0.2.2:8081 (see "Which address" above).
adb reverse tcp:8082 tcp:8082
adb reverse tcp:8099 tcp:8099

# 3. Start Metro from frontend/mcm-app — NOT from repo root.
#    Starting from the repo root produces doubled-path errors:
#    e:\E:\Programming\VSCode\... — always cd first.
cd frontend/mcm-app
pnpm exec expo start --port 8081
# Add --reset-cache when the bundle is stale or after code changes.

# 4. Launch the app (triggers first Metro bundle compilation ~1-2 min)
adb shell am start -n com.grumpyrobot.mcmapp/.MainActivity
```

### A flow fails in 3 seconds with "Connection refused"

`maestro.log` says `DeviceServerDiedException … UNAVAILABLE`, the device log says `adbd: failed to connect to socket
'tcp:<port>': Connection refused`, and no driver install appears in it. The device is fine: Maestro never started its
driver. It records each running session in `~/.maestro/sessions` (on CI under `MCM_MAESTRO_HOME`) and takes a record
with a heartbeat under 21 s old for a live session whose driver it can share. It registers the hook that deletes the
record only after its own driver has started, so a Maestro killed or failed during driver start leaves one behind, and
every run in the next 21 s is refused. Measured on main run 12939: one hang in driver start, then five attempts in
15 s, three of them a gate flow's, none of which ran a step.

Both CI runners delete the record before every attempt. After a timed-out attempt the agent runner also checks that the
device answers, removes the leftover driver and restores the `adb reverse` ports; if the device does not come back, the
step fails with `the emulator did not recover after <flow> timed out`. Locally: make sure no other Maestro is running,
then `rm ~/.maestro/sessions`, or wait 21 seconds.

### Rebuilding the Android APK after a native change (RN/SDK upgrade, new native module)

**FIRST — do you even need to rebuild? (feature 012 lesson.)** The APK only needs rebuilding when the **native layer** changes: a native dependency in `frontend/mcm-app/package.json` (a module with android/iOS code or an `expo-module.config.json`), anything under `frontend/mcm-app/android/`, `app.json`, or an `expo prebuild`. **Pure JS/Metro changes never need a rebuild** — Metro serves the new JS bundle to the *installed* APK (TS, React/RN components, BFF routes, even a new pure-JS dep). A JS-only dep can still be checked: if its package ships no `android/`/`ios/` dir and no `expo-module.config.json`, autolinking adds nothing native. (012's CopilotKit was pure-JS at the app's usage — the whole integration was Metro-config + polyfills, see `specs/012-multi-agent-mvp/HANDOFF.md`.)

So before rebuilding, check whether the **APK already installed is native-compatible with HEAD** — diff
the native layer against the commit that APK was built from:

```bash
git diff <apk-build-sha> HEAD -- frontend/mcm-app/package.json frontend/mcm-app/android frontend/mcm-app/app.json
#   EMPTY diff  → the installed APK is native-identical to HEAD; SKIP the rebuild.
#   NON-EMPTY (native deps / android / app.json changed) → rebuild via one of the paths below.
```

> **Want the PRODUCTION APK (public BFF/Keycloak hosts baked), not a dev build?** Don't rebuild — pull
> it. `cd-deploy`'s `prod-apk` job publishes every release APK to the forge's generic package registry
> as `mcm-app-android:<version>-<sha7>`, with a `sha256` sidecar, and it is fetchable by URL with a
> `read:package` token. Recipe: [Server-Setup-Runbook §6.7](Server-Setup-Runbook.md#67-the-generic-package-registry--where-the-prod-apk-lives).
> (An `upload-artifact` copy also exists on the run page, but this forge exposes **no** artifact API, so
> only a human clicking through the web UI can retrieve that one.)

**Supported build paths (feature 006) — when a rebuild IS needed:**

- **CI builds release APKs only — there is no CI debug (Metro-attached) APK.** Both Forgejo builds use
  `APK_VARIANT=release` (JS embedded): `app-ci`'s `app-e2e` builds an `x86_64` APK with `localhost`
  BFF/Keycloak URLs for its own emulator run and does not publish it; `cd-deploy`'s `prod-apk` bakes
  the public hosts and publishes to the package registry (above). To build **only** the prod APK,
  dispatch `cd-deploy.yml` with `{"ref":"main","inputs":{"build_apk":"true"}}` — the dispatch recipe
  is in [ci-diagnostics.md](ci-diagnostics.md#verifying-a-branch-without-opening-a-pull-request).
  (The GitHub-era `android-apk.yml` debug-APK workflow was ported into `prod-apk` and no longer exists.)
- **A Linux build container with its own egress** — the path the dev-container section above
  recommends for a local APK; a Linux build has no Windows `CMAKE_OBJECT_PATH_MAX` wall, so it needs
  none of the workarounds below.
- **Local (Nx target):** `pnpm nx run mcm-app:build-apk` wraps `expo prebuild --platform android --clean` + `gradlew :app:assembleDebug` (`:app:assembleRelease` with `APK_VARIANT=release`; cross-platform via `frontend/mcm-app/scripts/build-apk.mjs`; set `APK_ABI=x86_64` for an emulator-only build). On Windows this still hits the path wall below — use the wrapper next.
- **Local on Windows (path-wall wrapper — fragile fallback):** `scripts/build-apk-short-path.ps1` sets up the short-root + flat-`node_modules` recipe, invokes the Nx target, then **always reverts** (`-Install` also `adb install`s). This automates the manual recipe documented below. **Prefer a Linux build** — this local path is slow and has hung mid-run; if you do run it, capture output to a file (not a buffered `Select-Object`) so a failure is visible, and verify `.npmrc`/node_modules are restored afterward (`git status .npmrc`; `pnpm install`).

Maestro launches the **installed APK** via `am start` — it does NOT rebuild. After anything that changes the native layer (an Expo SDK / React Native bump, adding a native module, `expo prebuild`), you MUST rebuild and reinstall the APK, or the old native binary runs against the new JS bundle and crashes at startup (e.g. SDK 55→56 produced a RedBox `ReferenceError: Property 'MessageQueue' doesn't exist` — old RN 0.83 bridge vs new RN 0.85 bridgeless JS). `expo prebuild --clean` + `gradlew clean` regenerate/clean native *source* but do not build or install — the build+install step is separate.

**Windows `CMAKE_OBJECT_PATH_MAX` (250) wall** — building RN ≥0.85 C++ modules (`react-native-worklets` via reanimated 4, `react-native-screens`) fails here with `ninja: error: manifest 'build.ninja' still dirty after 100 tries`. The real cause (visible higher in the log) is `CMake Warning … object file directory has NNN characters; maximum full path is 250`. CMake replicates the **full absolute source path** under the object dir, and this repo's path (`E:\Programming\VSCode\MovieCollectionManager`) + the deep pnpm layout (`node_modules/.pnpm/<pkg>@<ver>_<32-char-hash>/node_modules/<pkg>/Common/cpp/…`) overflows 250 (worst measured: 381 chars). Windows `LongPathsEnabled=1` does NOT help — the 250 cap is internal to CMake. Things that do NOT work: Metro `--reset-cache`, deleting `.cxx`, `-PreactNativeArchitectures=x86_64`, `pnpm virtual-store-dir-max-length` (only trimmed to ~293, and shortened store names break Metro/jest resolution).

**The build-only recipe that works** (short root + flat node_modules → object path 381 → ~187):

```powershell
# 1. Short build root via junction (no copy, no admin)
cmd /c 'mklink /J C:\m "E:\Programming\VSCode\MovieCollectionManager"'

# 2. Flat node_modules (no .pnpm/<hash>/node_modules doubling) — BUILD ONLY.
#    Add to root .npmrc, then install from the short root:
#      node-linker=hoisted
cd C:\m
pnpm install

# 3. Prebuild + build x86_64 (emulator ABI). With hoisted, invoke the root-hoisted
#    expo CLI explicitly (the per-project .bin/expo shim mis-resolves under hoisting):
cd C:\m\frontend\mcm-app
node C:\m\node_modules\expo\bin\cli prebuild --platform android --clean
cd android
./gradlew :app:assembleDebug -PreactNativeArchitectures=x86_64

# 4. Install on the running emulator
adb install -r app/build/outputs/apk/debug/app-debug.apk

# 5. REVERT: remove `node-linker=hoisted` from .npmrc and reinstall from E:\ —
#    hoisted breaks Metro/jest module resolution (all unit suites fail to load).
cd E:\Programming\VSCode\MovieCollectionManager
pnpm install
```

After install, run Metro from `frontend/mcm-app` (default layout) and Maestro as usual. The `.npmrc` carries an abbreviated copy of this recipe.

> **`@expo/dom-webview` version pin (SDK 56):** a stale lockfile kept `@expo/dom-webview@55.0.6` even though `expo@56.0.8` declares `~56.0.5`. The SDK-55 native module crashes at launch under SDK-56 `expo-modules-core` with `java.lang.NoClassDefFoundError: expo/modules/kotlin/types/AnyTypeProvider` at `expo.modules.webview.DomWebViewModule`. Fix: a pnpm `overrides` entry `"@expo/dom-webview": "^56.0.5"` **plus deleting `pnpm-lock.yaml` and regenerating** (the override alone won't repropagate a poisoned transitive pin). This is harmless for web/JS (which is why web E2E stays green) but fatal for the native Android build.

> **The override moves with every SDK bump.** It is a floor on the SDK's own major, so leaving it behind re-creates exactly this crash one SDK later. Feature 081 US4 (SDK 56 → 57) moved it to `^57.0.1` (SDK 57's `bundledNativeModules.json` lists `~57.0.1`) in the same PR as `expo`. The SDK 58 move took it to `^58.0.2`.

### After `pm clear` / `clearState: true` in Maestro

`clearState: true` wipes the app's SharedPreferences, including the `debug_http_host` entry that tells React Native where Metro is. The app falls back to its default dev server, `10.0.2.2:8081` — which reaches Metro on the host as long as Metro holds host port 8081 (see [Which address for which service](#which-address-for-which-service--10022-for-metro-adb-reverse-for-keycloakbff)). If it instead shows "open debugger to view warnings", relaunch it:

```powershell
adb shell am force-stop com.grumpyrobot.mcmapp
adb shell am start -n com.grumpyrobot.mcmapp/.MainActivity
```

On the next launch RN reconnects to Metro — no Metro restart needed. The APK itself is unaffected; only SharedPreferences is cleared.

### Metro cache reset (if Metro was started from wrong directory)

```powershell
Get-Process -Name "node" | Stop-Process -Force
cd frontend/mcm-app
pnpm exec expo start --reset-cache --port 8081
```

Do **not** use `CI=1` with Expo CLI — `getenv.boolish()` requires `true`/`false`, not `1`/`0`.

### Running Maestro flows

- Flows live in `tests/e2e/mobile/` as `.yaml` files
- Run via Nx (preferred): `pnpm nx e2e:mobile mcm-app`
- Run a single flow: `scripts/maestro-run.sh tests/e2e/mobile/flow_name.yaml` (feature 027 — the wrapper hands the secrets to Maestro via `MAESTRO_`-prefixed env, sourced from `.env.e2e.local`, so no credential lands on the command line; add non-secret `--env COLLECTION_NAME=…` args after the flow path)
- Take a screenshot: `maestro screenshot`
- View device interactively: `maestro studio`
- Credentials for login flows: `frontend/mcm-app/.env.e2e.local` (gitignored)

Files prefixed with `_` (e.g., `_login-helper.yaml`) are reusable sub-flows. They are not standalone tests and will fail if run directly.

#### Two instances of the same generative-UI component are NOT addressable (047)

A multi-turn agent flow that asks two questions with the **same** component leaves two copies in the
transcript, and Maestro cannot tell them apart:

- `tapOn` takes the **first hierarchy match**, which is the *stale* earlier card, not the live one.
- `enabled:` does **not** disambiguate them. A component disabled via React state does not set the
  Android view's enabled flag — `accessibilityState` never reaches it — so the selector matches both.

This is why 047 US4's rip-quality toggle list is marked `N/A` on mobile in the feature's parity
table: the flow asks media-format and rip-quality with the same `render_multi_select`, and the
second question is unreachable. **The clean fix, if a flow needs it: give the component a
question-scoped `testID`** (the organizer already emits distinct tool ids to derive one from). It
changes the tool contract, so it needs a CI mobile run to verify — it cannot be proven locally.

Also: **both blocks of a flow file share one `${COLLECTION_NAME}`.** Adding the same film to the
same collection twice trips mc-service's `(title, year)` uniqueness, the write is skipped, no
`movieId` comes back, `navigate_to_movie` never fires — the approval card appears and the detail
screen never arrives. It reads as a navigation bug and is not one.

#### An agent flow never gates on the route the model chose (item #579)

`selection-options` and `disambiguation-options` render only when the classifier routed the turn to a node that offers a
choice. Mobile flows have no `@model-decision` tier, so the first turn waits on `_await-turn.yaml`, then on the choice
with `optional: true`, and the rest runs in a `runFlow: when: visible`. A wait that code really does guarantee says so in
a comment directly above it, starting `PROVABLE ROUTE:`.
`scripts/__tests__/mobile-agent-branch-tolerance.guard.test.mjs` enforces both forms.

**When one fails, read the view hierarchy, not the screenshot.** The hierarchy JSON names the elements that *were* on
screen, so it shows which route was taken (item #579's case: `assistant-ui-action-navigate` present, no
`selection-options`). The screenshot only shows that the expected one was missing.

### MANUAL_FLOWS (session-timeout)

**MANUAL_FLOWS** (`session-timeout.yaml`, `session-timeout-absolute.yaml`) are excluded from the normal `e2e:mobile` run because they require Metro to be started with a special env var (`EXPO_PUBLIC_DEV_IDLE_TIMEOUT_OVERRIDE_MS`). Use the dedicated target:

```powershell
# 1. Enable the override in .env.local (uncomment the line)
# 2. Restart Metro with the override active
cd frontend/mcm-app && pnpm exec expo start --port 8081
# 3. Run the isolated target (validates .env.local before executing)
pnpm nx e2e:mobile:session-timeout mcm-app
# 4. Re-comment the line in .env.local and restart Metro
```

The web session-timeout tests (`tests/e2e/web/session-timeout.spec.ts`) use Playwright's fake clock (`page.clock.fastForward`) and do **not** need the env override — they run in the normal `pnpm nx e2e mcm-app` suite.
