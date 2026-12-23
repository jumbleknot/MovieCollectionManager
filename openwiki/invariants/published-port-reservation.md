---
type: Convention
title: Published-port reservation convention
description: The prod-reserved 19000-19099 host-port range that keeps the five production publishes (Keycloak admin 19099, LangFuse 19030, Grafana/otel-lgtm 19002, the Claude Code usage store's PostgREST 19040, and the Unleash feature-flag UI 19050) disjoint from the CI runner's ports on the same shared host, plus the neighbouring range a second project holds there, the gate that enforces it, the self-referencing URL vars a port move must update, the outage that motivates it, and why a grep for the retired bind-prefix variables finds gate selftest fixtures instead of live config.
resource: docs/runbooks/prod-reboot-resilience.md
resource-sha256: 791fc2fda4b60ae0ad95d27e70cff85a8fef7b00e3316fad917affad06e889ca
tags: [ports, ci, production, collision, komodo, homelab]
generated: { by: "openwiki/0.9.0", at: "2026-12-12T13:50:01.028Z" }
timestamp: 2026-12-23T11:59:56.478Z
---

# Published-port reservation convention

Production stacks and the CI runner run as two separate rootless Docker daemons **on the same
homelab host**, publishing into the **same host port space**. A prod service binding `0.0.0.0:<port>`
collides with a CI/dev service binding the same port on `127.0.0.1` or `0.0.0.0` — and the collision
manifests as a crash-loop on the *losing* side, not a clean bind error most engineers would expect.

The convention: **every prod published port lives in the reserved range `19000–19099`** — the
admin/UI consoles (Keycloak admin `19099`, LangFuse `19030`, Grafana/otel-lgtm `19002`) and, since
feature 105, the Claude Code usage store's token-authenticated PostgREST (`19040`) and, since feature 122,
the Unleash feature-flag UI (`19050`) — all `0.0.0.0`,
tailnet-only via firewall rules. CI/dev keeps its own separate, lower port numbers — the dev/CI Keycloak still
publishes `127.0.0.1:8099`, the very number the prod admin console used until feature 029. The range
also sits below the Linux ephemeral port range (`32768+`), so a reserved prod port can never be
transiently grabbed by an outbound client connection. `scripts/check-prod-ci-port-collision.mjs` is the
CI gate that enforces disjointness between the two ranges.

```mermaid
flowchart TD
  Prod["prod rootless daemon"] --> Space["one host port space"]
  CI["CI rootless daemon"] --> Space
  Space --> Ok["disjoint port numbers: both binds succeed"]
  Space --> Clash["same port number: the losing side crash-loops"]
```

Two rootless daemons publishing into one host port space — the reason a reserved range exists.

Those five ports are the **only** published ports in production: every other service in the eight
`compose.prod.yaml` files is internal-only, reached by Docker DNS on a shared network
(`backend-network`, `edge-network`, `mcm-bff-network`, `agent-audit-network`, plus the intra-stack
`mc-service-network` and `movie-assistant-mcp-network` links; the intra-stack Keycloak↔Postgres
`keycloak-network` and the usage store's Postgres↔PostgREST `dev-usage-network` are compose-managed). A
**new** prod published port is assigned inside the same range, echoing the port it replaces
(`8099 → 19099`, `3030 → 19030`, `3002 → 19002`), or, for a port with no predecessor, a free number
in the range (`19040`, feature 105; `19050`, feature 122); the gate's failure message says exactly that.

**The range has a neighbour, because a second project shares the host.** A separate rootless daemon
does **not** separate ports — each user's `rootlesskit` binds on the host, so every daemon on the box
shares one port space. So the reservation is a three-owner table: MCM prod keeps `19000–19099`, MCM
CI/dev keeps the fixed ports its tracked non-prod composes publish, and the second project (BELAY),
which publishes nothing today, has **`19100–19199`** reserved. That third row is enforced by the other
project's own review — nothing here can see its repository — so an MCM publish inside `19100–19199`, or
a BELAY publish outside it, is a collision waiting for both projects' stacks to be up at once. The owner
table, with the per-owner enforcement and the measured runner split behind it, is
[Server-Setup-Runbook.md §7.5–7.6](../runbooks/server-setup.md).

Moving the admin/UI ports does **not** touch the public auth surface: the public issuer is the
Cloudflare-tunnel hostname reaching `keycloak-service:8080` internally, and
`KC_HOSTNAME_BACKCHANNEL_DYNAMIC` keeps the internal discovery document advertising that public
issuer. No client or backend reconfiguration follows from a reserved-range port move.

## What the gate checks

- **File split.** Prod = the compose files under `infrastructure-as-code/docker/**` whose basename
  ends `.prod.yaml` (the eight prod composes). CI/dev = everything else the gate discovers —
  `compose.yaml`, `compose.ci.yaml`, `compose.agent-e2e.yaml`, `stacks/*.compose.yaml`. Discovery is
  two globs (`infrastructure-as-code/docker/**/compose*.yaml` plus
  `infrastructure-as-code/docker/stacks/*.compose.yaml`) and classification is by basename only, so a
  compose file whose name does not start with `compose` falls outside the scan:
  `infrastructure-as-code/docker/dev-ollama.compose.yaml` publishes `0.0.0.0:11434` and is discovered
  by neither glob.
- **Only fixed host ports count.** A bare container port (random host port), a `${VAR}` host field and
  an unparseable entry are all skipped, and the comparison is over host **port numbers** rather than
  interfaces: in the three-field `IP:HOST:CONTAINER` form the IP is ignored, because a prod `0.0.0.0`
  bind collides with a CI bind on that port whatever interface the CI bind names; a two-field entry
  whose first field is an IP is read as `IP:CONTAINER` with a random host port, so it is skipped too.
  Numeric ranges (`8000-8001:9000-9001`) are expanded.
- **Exit codes** `0` clean / selftest passed · `1` collision / selftest broken · `2` bad args or an
  unparseable compose file. `--selftest` plants an overlap on `19099` and asserts the parser cases, so
  a gate that quietly stopped detecting cannot report green.
- **Required, not advisory.** The `naming` job in `.forgejo/workflows/guardrails.yml` runs selftest +
  scan as the "Prod↔CI port-collision gate" step on every PR and every push to `main`, and
  `scripts/preflight.mjs` runs the same pair locally.

## Secondary references a port move must also update

The gate only reads the `ports:` key of a compose file, so a port move is not finished when the
compose bind changes: the same port number usually appears again as a **self-referencing URL** that
must be updated in lockstep. Concretely, the two live secondary references today are:

- `KC_HOSTNAME_ADMIN` in the `prod-auth` `environment` block of
  `infrastructure-as-code/komodo/stacks.toml` — the `http://[[TAILNET_HOST]]:19099` admin-console URL,
  which the keycloak compose also requires as `${KC_HOSTNAME_ADMIN:?}` in its `environment:` block.
  Komodo interpolates the `[[TAILNET_HOST]]` token into the stack's gitignored `.env.prod` (the file
  the compose loads with `env_file:`), so the live admin URL is a stack-TOML value, not a compose
  literal — the port move edits `stacks.toml`, not the compose.
- `NEXTAUTH_URL` in `infrastructure-as-code/docker/observability/compose.prod.yaml` — LangFuse's own
  login/callback URL, pointing at the tailnet host on `:19030`. Its port is a literal in that compose;
  its host comes from `TAILNET_HOST`, which the `prod-observability` `environment` block of the same
  `stacks.toml` passes as `[[TAILNET_HOST]]` and the compose requires as `${TAILNET_HOST:?}`.

A third, outside the repository: the Sandbox VM's `~/.mcm-sandbox-env` (operator state, never
committed, so no gate can see it) carries three of the reserved ports as URLs — `MCM_USAGE_INGEST_URL`
(`19040`), `MCM_USAGE_TOKEN_URL` (`19099`, Keycloak's token endpoint) and `MCM_USAGE_GRAFANA_URL`
(`19002`, the report links `/usage` prints). Moving any of those ports means editing the file and
recreating the dev container ([dev-usage runbook](../runbooks/dev-usage.md)).

Miss any of them and the port binds cleanly while the service serves a URL that points at the old port —
a working bind with a broken redirect, which no port-scan gate can see.

That stack-TOML → compose coupling is **mechanically guarded**, which is what makes the port move
safe to do:
`scripts/__tests__/komodo-stack-env.guard.test.mjs` parses `stacks.toml` into one record per `[[stack]]`
(name, `run_directory`, `file_paths`, `additional_env_files`, and the keys in its `environment` block),
then asserts that every `${VAR:?}` a prod compose declares is supplied by that stack's `environment`
block or a committed `additional_env_files` entry. So `KC_HOSTNAME_ADMIN` and `TAILNET_HOST` cannot
quietly drop out of the stack TOML while the composes still require them — and the guard's own second
test proves it is not vacuously green by deleting a real Variable and asserting the gap is reported. It
also strips comment lines before scanning, so a `${VAR:?}` written in a `#` comment is not counted as a
requirement, and it deliberately gates **only** the fail-fast `${VAR:?}` form — an optional `${VAR}` or
`${VAR:-default}` reference is by definition allowed to be absent, so adding one to a prod compose is not
a change to that stack's declared inputs. The guard runs as part of the `naming` job's "Script unit
tests" step in `.forgejo/workflows/guardrails.yml` (which invokes `node --test … scripts/__tests__/*.test.mjs`)
and in `scripts/preflight.mjs`, so a broken stack↔compose input coupling fails CI, not a deploy. Note its
limit: it verifies a required Variable is **supplied**, not that the port inside its value is the
reserved one — a stale `:8099` in `KC_HOSTNAME_ADMIN` still passes it.

Two more places carry the same number as **documentation only** (no runtime effect, but they drift):
the committed template `infrastructure-as-code/docker/keycloak/.env.prod.example`, which records
`KC_HOSTNAME_ADMIN` on the reserved `19099` admin port, and the runbooks that spell out the admin
console URL. A port move that skips them leaves a correct deployment described wrongly.

The same stack config shows the mirror-image hazard: **a variable that outlives the code that read
it.** `KC_ADMIN_BIND_IP` was only ever the bind *prefix*. Feature 028 dropped it from the keycloak
compose bind, and `infrastructure-as-code/komodo/stacks.toml` stopped passing it to `prod-auth` on
2026-10-12 (item #727). Until then Komodo wrote it into `.env.prod` — the file the keycloak compose
loads with `env_file:` — so it reached the container as a `KC_*` variable that names no Keycloak
option: harmless, but proof that a `.env.prod` key can outlive its reader. The admin **URL** was
always the separate `KC_HOSTNAME_ADMIN`, and that URL var is the live one a port move must keep in
sync.

`TS_ADMIN_IP` is the same shape, and it has now run the same course to completion. It was only ever
the bind *prefix* for the two observability operator UIs; feature 028 made those binds `0.0.0.0`, so
no compose bind had read it since, and `komodo/stacks.toml` stopped passing it to `prod-observability`
on 2026-10-13 (item #727). **No stack or compose file reads `TS_ADMIN_IP` any more**, and the
operator checklist records the Komodo Variable itself as removed (item #727). Because nothing
references the name, a still-seeded leftover could not have failed a deploy — the only cost would
have been dead config.

## Gotchas

- **This rule exists because of a real outage, not preemptively.** Feature 028 first bound the prod
  Keycloak admin at `0.0.0.0:8099`, which overlapped the CI app-e2e Keycloak's `127.0.0.1:8099` — a
  prod `0.0.0.0` bind collides with *any* bind on that port number, whatever interface the other bind
  names. Whenever a CI Keycloak was up, prod Keycloak could not bind on redeploy and crash-looped; on
  2026-07-06 a leftover CI stack held the port for **6h**, so every prod recreate failed and prod auth
  stayed down until the three admin/UI publishes moved into the reserved range. The damage was not
  confined to a dead admin port: the failed bind rolled `keycloak-service`'s networking back
  entirely, so it came back **detached from all networks** and could not resolve its own Postgres
  (`UnknownHostException`). That is why `keycloak-network` is now compose-managed — created and
  attached atomically on every `up` — instead of `external: true`, and why the reservation is treated
  as an invariant rather than a preference.
- **Moving or adding a prod published port also requires updating that port's self-referencing URL
  var**, because the collision gate only scans the `ports:` compose key, not those secondary
  references. The current pair is listed under
  [Secondary references a port move must also update](#secondary-references-a-port-move-must-also-update):
  Keycloak's admin-hostname var (`KC_HOSTNAME_ADMIN`) and LangFuse's `NEXTAUTH_URL`.
- **The gate sees this repository only.** `check-prod-ci-port-collision.mjs` globs MCM's own compose
  tree, so a second project's publishes on the same host are invisible to it — the neighbouring range
  (`19100–19199`) is enforced by that project's own review, not by anything here. A green collision
  gate is therefore not proof that a port number is free on the host: check the reservation table in
  [Server-Setup-Runbook.md](../runbooks/server-setup.md) before assigning one.
- **A retired variable can linger in a Komodo-supplied `.env.prod`** long after its reader is gone —
  `KC_ADMIN_BIND_IP` is the worked example (compose bind dropped in feature 028, stack config stopped
  passing it 2026-10-12, item #727), and `TS_ADMIN_IP` has since followed it out the same way: the
  stack stopped passing it on 2026-10-13 and no stack or compose file reads it now, so the Komodo
  Variable has been retired. Retire the stack `environment` line and the Komodo Variable together;
  read the effective value from `.env.prod`, not from a historical comment.
- **A tree-wide grep for those retired names finds the gates that guarded them, not live config.**
  `scripts/check-komodo-sync.mjs` still carries `KC_ADMIN_BIND_IP=[[TS_ADMIN_IP]]` as its
  *clean-sample* fixture and assigns `KC_ADMIN_BIND_IP` a fake Tailscale address in its
  planted-literal fixture, and `scripts/check-prod-ci-port-collision.mjs` still parses
  `${TS_ADMIN_IP}:3030:3000` as one of its parser cases. Those are deliberately planted selftest
  inputs, not a stack or compose that reads the names. The remaining hits are historical records — the
  operator checklist's retired-Variable note, the retired entry's explanatory comment in
  `keycloak/.env.prod.example`, the proposal/spec history, and `#PROD` comments in the composes
  explaining why the binds no longer use them. So a grep hit is not evidence that a bind prefix is
  back: check whether the hit is a fixture or a comment before concluding the variable is live. The
  same trap applies in reverse — a *live* reference is what matters, and the way to find one is to
  read the stack `environment` blocks and the compose `ports:`/`environment:` keys, not to count grep
  hits.
- **CI now tears down its stacks on every run** specifically so a leftover CI stack can't hold a port
  indefinitely and starve a prod redeploy the way the original incident did. The `app-ci` `app-e2e`
  job's "Tear down CI stacks (always)" step runs under `if: ${{ always() }}` — success, failure and
  cancel alike — and its own comment calls this defense-in-depth now that prod ports sit in the
  reserved range, with the collision gate as the actual guard.
- **Port *numbers* as a design convention are fine to discuss; a real host paired with a real port is
  not** — this wiki (and any gate that scans it) treats a literal hostname/tailnet-address next to a
  port number as a topology leak. Discuss the reserved range abstractly, never alongside the
  production hostname. `scripts/check-topology-scrub.mjs` is the tree-wide gate; it allows sanitized
  placeholders (any host containing `tailnet` or `example`) and flags a real tailnet host.
- **The gate is required in CI** (part of the guardrails the operator checklist runs before/after a
  deploy) — a collision is meant to be caught before it reaches prod, not discovered via an outage.
- **A `0.0.0.0` prod bind is tailnet-only *solely* because of the host firewall's default-deny-inbound
  posture**, and that posture is now load-bearing — do not relax it. The broad bind is deliberate: the
  rootless daemon starts before `tailscaled` at boot, so a `<tailnet-ip>:host:container` publish
  silently fails (the container shows `Up` with an empty Ports column and nothing listening).
- **Don't confuse the range's low end with Expo's dev-server ports.** `19000`/`19001`/`19006` are
  Expo's legacy default dev-server ports; this project's Expo SDK does not use them and the dev
  container is explicitly told not to forward them. Those numbers are *not* prod reservations — only
  the ports a prod compose actually publishes are, and the reserved range as a whole is what keeps
  CI/dev out.

Full incident narrative, the reserved ports, the service/file/port bind table, and the
"Retired variables" record: [prod-reboot-resilience.md §2a](../../docs/runbooks/prod-reboot-resilience.md#2a-tailnet-ip-port-bind-race--bind-0000-us1).
Related pages: [Infrastructure stacks](../projects/infrastructure-stacks.md),
[Keycloak](../projects/keycloak.md),
[prod reboot resilience](../runbooks/prod-reboot-resilience.md),
[prod control tower](../runbooks/prod-control-tower.md),
[server setup](../runbooks/server-setup.md),
[local dev](../runbooks/local-dev.md),
[secrets management](secrets-management.md).
