# Homelab Server Setup Runbook — MCM CI/CD + Production

**Target host:** Beelink SER9 MAX (Ryzen 7 "H 255", 8C/16T, 64 GB DDR5, 1 TB NVMe), headless.
**Goal:** Ubuntu 26.04 LTS host running **two segregated rootless Docker daemons** — `ci` (Forgejo Actions build/test) and `prod` (production hosting) — with Forgejo as the source-of-truth forge (push-mirrored to GitHub), Forgejo's OCI registry, and Komodo handling CD to prod.
**Companion doc:** `PRD-CI.md`.

> Conventions: `$` = run as your normal sudo user; `ci$` / `prod$` = run as that service user (`sudo -iu ci` / `sudo -iu prod`). Replace `server.tailnet.ts.net`, passwords, and secrets with your own. Treat every secret here as a placeholder.

---

## Phase 0 — BIOS / firmware

1. Boot into BIOS (Del/F7 on Beelink).
2. Enable **AMD SVM Mode** (hardware virtualization) — required for KVM/the Android emulator.
3. Enable **IOMMU** (leave at Auto/Enabled).
4. Set power-on behavior to **"Always On"** (or "Last State") so the headless box recovers after a power blip.
5. Disable any "boot on lid/standby" sleep; confirm the NVMe is the first boot device.
6. Update BIOS to the latest Beelink release if your unit shipped older (newer AMD APUs benefit from AGESA fixes).

---

## Phase 1 — OS install (Ubuntu Server 26.04 LTS, headless)

1. Flash **Ubuntu Server 26.04 LTS** to USB (Rufus/balenaEtcher). Use *Server*, not Desktop.
2. Install with: minimized footprint, **OpenSSH server enabled**, no extra snaps, full-disk LVM (optionally LUKS — 26.04 supports TPM-backed FDE if you want headless unlock).
3. Create your admin user (e.g. `steve`) during install.
4. First boot, update:

```bash
$ sudo apt update && sudo apt full-upgrade -y
$ sudo apt install -y curl ca-certificates uidmap dbus-user-session \
    slirp4netns fuse-overlayfs cpu-checker qemu-system-x86 unattended-upgrades \
    fail2ban ufw git
# Note: on 24.04+/26.04 the old `qemu-kvm` transitional package is gone — the kvm
# binary now ships in `qemu-system-x86`. (The Android emulator bundles its own QEMU;
# the host only needs the kvm module + `kvm` group membership, verified by kvm-ok.)
$ sudo reboot
```

5. Verify kernel + virtualization:

```bash
$ uname -r            # expect 7.x
$ kvm-ok              # expect "KVM acceleration can be used"
```

6. **Disk wasn't fully allocated — extend the root LV.** Even with "use entire disk
   with LVM," Ubuntu's guided installer caps the root logical volume (~100 GB) and leaves
   the rest of the VG unallocated. Symptom: `df -h /` and Komodo report ~98 GB total on a
   1 TB drive. Check and fix (online, no downtime):

```bash
$ df -h /                  # if total is ~98G, not ~1T, you're affected
$ sudo vgs                 # VFree shows the unused space (~800-900G)
$ sudo lvs                 # confirm the root LV name/path
$ sudo lvextend -r -l +100%FREE /dev/ubuntu-vg/ubuntu-lv   # -r resizes the fs too (ext4)
# XFS instead of ext4: drop -r, then `sudo xfs_growfs /`
$ df -h /                  # now ~1T; Komodo clears on its next stats poll
```

---

## Phase 2 — Hardening & base security

1. **SSH key-only.** Goal: confirm key login works, then disable password logins.

   **a. Put your public key on the server** (skip if already done). If you imported your
   key from GitHub during the Ubuntu install, it's already in `~/.ssh/authorized_keys` —
   nothing to do. Otherwise, from your workstation: `ssh-copy-id steve@<server-ip>`.
   (Windows' built-in SSH client has no `ssh-copy-id`; import via GitHub or paste the key
   into `~/.ssh/authorized_keys` manually instead.)

   **b. From your workstation, verify key login works BEFORE locking down:**
   ```bash
   ssh steve@<server-ip>     # should log in without asking for your ACCOUNT password
                             # (a key passphrase prompt is fine — that's the key, not the account)
   ```

   **c. On the SERVER, disable password + root login and restart ssh:**
   ```bash
   $ sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
   $ sudo sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
   $ sudo systemctl restart ssh
   ```

   **d. Confirm the effective config** (Ubuntu's installer/cloud-init often drops an
   override that re-enables passwords):
   ```bash
   $ sudo sshd -T | grep -iE 'passwordauthentication|permitrootlogin'
   # want: passwordauthentication no / permitrootlogin no
   # if passwordauthentication is still 'yes', edit the offending file in
   # /etc/ssh/sshd_config.d/ (e.g. 50-cloud-init.conf), set it to no, restart ssh again.
   ```

   > Keep your current SSH session open and test a fresh connection in a second window
   > before closing it. The Beelink's own console (monitor + keyboard) is your fallback if
   > you ever lock yourself out.

2. **Firewall** — default-deny inbound; allow SSH only (more ports come in later via Tailscale, so they need not be public):

```bash
$ sudo ufw default deny incoming
$ sudo ufw default allow outgoing
$ sudo ufw allow OpenSSH
$ sudo ufw enable
```

3. **Automatic security updates** + **fail2ban** (already installed):

```bash
$ sudo dpkg-reconfigure -plow unattended-upgrades   # choose Yes
$ sudo systemctl enable --now fail2ban
```

---

## Phase 3 — Remote management

### 3.1 Tailscale (private access, no public ports)

```bash
$ curl -fsSL https://tailscale.com/install.sh | sh
$ sudo tailscale up --ssh
$ tailscale status        # note this host's REAL name + 100.x.y.z IP
$ tailscale ip -4
```

Find your real tailnet name/IP with the commands above — wherever this runbook shows
`server.tailnet.ts.net`, substitute your actual name (e.g. `beelink.<tailnet>.ts.net`) or
the `100.x` IP. **Also install Tailscale on any device you'll browse from** (your Windows
PC, phone) and sign into the same tailnet, or `.ts.net`/`100.x` addresses won't resolve.

**Disable key expiry for this host** (admin console → Machines → the server → ⋯ → *Disable key
expiry*). By default a node's key expires after 180 days and the node silently drops off the
tailnet: on 2026-12-17 it did, about six months after setup. The open SSH session was reset,
new ones timed out (`ssh: connect to host homelab port 22: Connection timed out`), and the runner,
Komodo and registry pulls by tailnet name all stopped together. Diagnose it from a client with
`tailscale ping homelab`: it answers `peer's node key has expired`. To recover, run
`sudo tailscale up` **at the console or over the LAN** (over Tailscale it would cut its own
session), open the login URL it prints, then disable key expiry.

**Open the firewall to the tailnet** (Phase 2's `default deny incoming` otherwise blocks
every admin UI — Cockpit, Forgejo, Komodo, Grafana — even over Tailscale):

```bash
$ sudo ufw allow in on tailscale0     # trusts the encrypted tailnet; nothing public is opened
$ sudo ufw status
```

From now on reach web UIs over Tailscale instead of opening public ports.

### 3.2 Cockpit (browser-based host admin)

```bash
$ sudo apt install -y cockpit
$ sudo systemctl enable --now cockpit.socket
```

Reach it at `https://server.tailnet.ts.net:9090`. Use it for host metrics, logs, storage, and updates. (Container management is handled by Komodo, below.)

---

## Phase 4 — KVM for the Android emulator

1. Add yourself and the future `ci` user to the `kvm` group; verify the device:

```bash
$ sudo usermod -aG kvm steve
$ ls -l /dev/kvm        # expect group "kvm"; this host shows crw-rw-rw- (666, measured 2026-10-12)
```

(The `ci` service user is added in Phase 5. The emulator job does not get KVM passed into a container: it runs on the host as `ci` through the `kvm:host` runner label, set up in 5.4 and Phase 7.)

---

## Phase 5 — Two segregated rootless Docker daemons

The core of the segregation: **two unprivileged users**, each running its **own rootless dockerd** with its own socket, data root, networks, and volumes. A breakout in CI cannot reach prod, and neither can touch the host as root.

### 5.1 Create the service users

```bash
$ sudo useradd -m -s /bin/bash ci
$ sudo useradd -m -s /bin/bash prod
$ sudo usermod -aG kvm ci                       # CI needs the emulator
$ sudo loginctl enable-linger ci                # daemons run without an active login
$ sudo loginctl enable-linger prod
```

Subordinate UID/GID ranges (rootless needs them). **`useradd -m` already assigns each new
user a clean, non-overlapping range — normally you do nothing here but verify.** Do NOT add
a second range with `usermod --add-subuids`; that creates an *overlap* and rootless Docker
fails with `newuidmap: write to uid_map failed: Invalid argument`.

```bash
$ grep -E '^(ci|prod):' /etc/subuid /etc/subgid
# Expect EXACTLY ONE line per user per file, non-overlapping, e.g.:
#   /etc/subuid:ci:165536:65536
#   /etc/subuid:prod:231072:65536
```

Only act if a user is **missing** a range (add a single one that collides with nothing),
or if you see **two lines / overlapping ranges** for a user (remove the extra):

```bash
# missing → add ONE range:
$ sudo usermod --add-subuids 165536-231071 --add-subgids 165536-231071 ci
# overlapping/duplicate → delete the offending extra range so one clean line remains:
$ sudo usermod --del-subuids 200000-265535 --del-subgids 200000-265535 ci
```

> If `usermod` says *"user ci is currently used by process …"*, linger has started ci's
> `systemd --user` manager. Stop it first, fix the range, then re-enable linger:
> `sudo loginctl terminate-user ci` → run the `usermod` → `sudo loginctl enable-linger ci`.

### 5.2 Install rootless Docker for each user

Install the Docker packages once (system), but run the **rootless setup per user**:

```bash
$ curl -fsSL https://get.docker.com | sh        # installs engine + CLI
$ sudo systemctl disable --now docker.service docker.socket   # we do NOT use the rootful daemon
```

Then set up rootless Docker for **each** service user. **Important:** enter the account with
`machinectl shell`, NOT `sudo -iu`/`su`. The setup tool needs a real `systemd --user` session
to install the unit that auto-starts the daemon; `sudo -iu` doesn't provide one and the tool
silently falls back to a "manual start" mode (tell-tale sign: it prints *"systemd not detected"*
and sets `XDG_RUNTIME_DIR=/home/<user>/.docker/run` instead of `/run/user/<uid>`).

```bash
# prerequisite (once): provides `machinectl shell`
$ sudo apt install -y systemd-container

# --- ci ---
$ sudo machinectl shell ci@           # NOT `sudo -iu ci`
ci$ echo $XDG_RUNTIME_DIR             # sanity: must be /run/user/<uid>, not /home/ci/.docker/run
ci$ dockerd-rootless-setuptool.sh install     # must NOT say "systemd not detected"
ci$ systemctl --user enable --now docker
ci$ echo 'export DOCKER_HOST=unix:///run/user/'"$(id -u)"'/docker.sock' >> ~/.bashrc
ci$ docker context use rootless 2>/dev/null; docker info | grep -i rootless
ci$ exit

# --- prod ---
$ sudo machinectl shell prod@
prod$ dockerd-rootless-setuptool.sh install
prod$ systemctl --user enable --now docker
prod$ echo 'export DOCKER_HOST=unix:///run/user/'"$(id -u)"'/docker.sock' >> ~/.bashrc
prod$ exit
```

> If `machinectl shell <user>@` errors, the fallback is to set the session env manually before
> re-running: `export XDG_RUNTIME_DIR=/run/user/$(id -u); export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus`
> (requires linger enabled so the user manager is running).
>
> If a *prior failed run* left a stale `rootless` context pointing at
> `/home/<user>/.docker/run/docker.sock` (symptom: `docker info` → "failed to connect ... no
> such file or directory"), repoint it at the real systemd socket:
> `docker context update rootless --docker host=unix:///run/user/$(id -u)/docker.sock`.

Each user now has an independent daemon at `/run/user/<uid>/docker.sock` with data under `~/.local/share/docker`. They share nothing.

> **Enable cgroup delegation** so container CPU/IO limits actually work (rootless Docker
> otherwise warns `No cpuset support` / `No io.* support`, and only memory/pids limits are
> enforced). This is required for the CI-vs-prod resource isolation in Phase 12. Run once as
> your sudo user, then reboot:
> ```bash
> $ sudo mkdir -p /etc/systemd/system/user@.service.d
> $ sudo tee /etc/systemd/system/user@.service.d/delegate.conf >/dev/null <<'EOF'
> [Service]
> Delegate=cpu cpuset io memory pids
> EOF
> $ sudo systemctl daemon-reload && sudo reboot
> ```
> After reboot, `docker info` (in a `machinectl shell <user>@` session) should no longer print
> the "No cpuset/io support" warnings.

### 5.3 Per-daemon `daemon.json` (log rotation, live-restore)

For each user, create `~/.config/docker/daemon.json`:

```json
{
  "live-restore": true,
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
```

Then `systemctl --user restart docker` as that user. (Note: `live-restore` + `userns-remap` don't combine; rootless already provides the user-namespace isolation, so omit `userns-remap`.)

### 5.4 KVM for the emulator job (the one rootless caveat)

The Maestro emulator job must get `/dev/kvm`, and it can't get a working setup from a rootless job
container: besides KVM, the E2E job needs `localhost:8082` (web E2E → dev BFF) and `10.0.2.2:8082`
(emulator → host) to resolve like a single host, plus the `ci` Docker daemon. So the emulator job
(`app-ci`'s `app-e2e`, and the other Docker-building jobs) runs **directly on the host** as the
unprivileged `ci` user through a host-type runner label (`kvm:host`, Phase 7) — which is why `ci` is
in the `kvm` group (5.1). Passing `--device /dev/kvm --group-add kvm` into a job container was the
setup until commit `235f2f4c` (feature 023). Every other CI workload stays in rootless containers on
the `ci` daemon. Prod is never affected.

### 5.5 Create the app's external networks/volumes (per the repo's first-time setup) on the **prod** daemon

`MCM-Architecture.md` / `docs/runbooks/local-dev.md` expect these to pre-exist. The names below
are the **feature-019/020 canonical** resource names (one role id per resource, no `mcm_`/`localdev-`
project prefix). Create them under the daemon that will run the stack (prod for production; the CI
daemon creates its own throwaway copies during the workflow):

```bash
prod$ docker network create backend-network
prod$ docker network create mcm-bff-network
prod$ docker network create mc-service-network
prod$ docker network create movie-assistant-mcp-network
prod$ docker volume create mc-service-store-mongo-data          # mc-service domain DB (was mc-service_mc-db-data)
prod$ docker volume create keycloak-store-postgres-v19-data         # Keycloak DB (was localdev-auth_keycloak-db-data)
prod$ docker volume create mcm-bff-cache-redis-data             # BFF session store (was mcm-redis-data)
prod$ docker volume create mcm-bff-store-mongo-data             # BFF agent-config store (feature 018)
prod$ docker volume create movie-assistant-store-postgres-v19-data  # agents profile (LangGraph checkpointer, PostgreSQL 19)
prod$ docker volume create agent-audit-opensearch-v3-data       # audit stack only
```

---

## Phase 6 — Forgejo (source of truth) + registry + GitHub mirror

Run Forgejo on the **prod** daemon (it's a long-lived service, not a build artifact). Use a dedicated compose project.

### 6.1 Deploy Forgejo + database

`/home/prod/forgejo/compose.yaml`:

```yaml
services:
  forgejo:
    image: codeberg.org/forgejo/forgejo:15      # LTS line (EOL 2027-07-15); `:15` floats to the newest 15.0.x — running 15.0.14 since 2026-12-17; no `latest` tag exists
    restart: always
    environment:
      - FORGEJO__database__DB_TYPE=postgres
      - FORGEJO__database__HOST=forgejo-db:5432
      - FORGEJO__database__NAME=forgejo
      - FORGEJO__database__USER=forgejo
      - FORGEJO__database__PASSWD=CHANGE_ME_DB
      - FORGEJO__server__DOMAIN=server.tailnet.ts.net
      - FORGEJO__server__ROOT_URL=http://server.tailnet.ts.net:3000/
      - FORGEJO__packages__ENABLED=true          # enables the OCI registry
      - FORGEJO__actions__ENABLED=true           # enables Forgejo Actions
      # Backstop for any upload without retention-days (default 90); this repo's set 14 or 7 (spec 084 FR-019c), which Forgejo 15 honours (verified 2026-10-31)
      - FORGEJO__actions__ARTIFACT_RETENTION_DAYS=30
    volumes:
      - forgejo-data:/data
    ports:
      - "3000:3000"      # web/API (reach over Tailscale)
      - "2222:22"        # git over ssh
    depends_on: [forgejo-db]
  forgejo-db:
    image: postgres:18-alpine
    restart: always
    environment:
      - POSTGRES_USER=forgejo
      - POSTGRES_PASSWORD=CHANGE_ME_DB
      - POSTGRES_DB=forgejo
    volumes:
      # NOTE: Postgres 18+ stores data under /var/lib/postgresql (version subdir),
      # NOT /var/lib/postgresql/data — using the old path makes PG18 refuse to start.
      - forgejo-db-data:/var/lib/postgresql
volumes:
  forgejo-data:
  forgejo-db-data:
```

```bash
prod$ cd ~/forgejo && docker compose up -d
```

Open `http://server.tailnet.ts.net:3000`, complete the install wizard, create your admin user, and **disable open registration** (Site Admin → Settings) since this is single-tenant.

#### Upgrading Forgejo

**A patch within the LTS line** (e.g. 15.0.3 → 15.0.14, done 2026-12-17): `:15` already names the
newest 15.0.x, so pull the image while the old one still runs, then swap. Downtime is seconds.

```bash
prod$ cd ~/forgejo
prod$ docker compose pull forgejo && docker compose up -d forgejo
prod$ for i in $(seq 1 45); do curl -sf http://localhost:3000/api/v1/version && break; sleep 2; done; echo
prod$ docker compose exec -T -u git forgejo forgejo doctor check --all
```

On 2026-12-17 doctor reported every check `OK`, with one harmless warning (`Found 514 Action
entries without existing user`: old activity-feed rows of deleted users).

**A major version is one-way.** The database migrates and Forgejo refuses to start on an older
version afterwards, so the only rollback is restoring a backup. Prefer LTS → LTS (15 → 19, released
April 2027); the releases in between are supported for about three months each. Before going past 15,
check one change made in 16.0: *"Skipped checks are marked as skipped"*, where earlier versions reported
them as succeeded. `main`'s required globs (`app-ci*`, `infra-image-scan*`) match jobs that a
`changes` gate skips on purpose, so a docs-only PR could stop merging.

**Back up by running the nightly backup now, not with a hand-made tarball.** The nightly backup
(Phase 14) already takes what an upgrade needs: `forge-db` (a `pg_dump`) and `forge-data` (the
repositories and config, leaving out the registry, which CI rebuilds; release APKs are kept
separately as `release-apks`). On 2026-12-17 a `tar czf` of the whole `forgejo_forgejo-data` volume
came to 158 GB, because doctor counted 12,289 package blobs (146 GiB). It took about 70 minutes with
Forgejo stopped, and none of it was needed. Run the backup on demand as `prod`, wait for it to
finish, and check that it worked, before you pull:

```bash
prod$ cd ~/forgejo && docker compose exec -T -u git forgejo forgejo manager flush-queues
prod$ systemctl --user start homelab-backup.service     # returns when the run ends (about a minute)
prod$ journalctl --user -u homelab-backup --since '15 min ago' --no-pager | grep -E ' [a-z-]+: [0-9]+ bytes, |Added to the repository'
```

If you ever do copy the raw volume, measure it and the free disk first
(`docker run --rm -v forgejo_forgejo-data:/data:ro alpine du -sh /data` and `df -h ~`), and write the
copy to another disk.

### 6.2 Create the repo as SSOT and push your monorepo

Create the `mcm` repo in Forgejo, then from your workstation:

```bash
# your existing clone
$ git remote rename origin github            # keep GitHub reachable as a named remote
$ git remote add origin http://server.tailnet.ts.net:3000/jumbleknot/mcm.git
$ git push -u origin --all && git push origin --tags
```

### 6.3 Push-mirror to GitHub (broadcast)

In Forgejo: **Repo → Settings → Mirror Settings → Push Mirror**. Add the GitHub URL with a GitHub PAT (repo scope), set the interval (e.g. 8h) and enable "sync on push". Forgejo is now SSOT; GitHub is a downstream mirror.

### 6.4 The OCI registry

Already enabled via `FORGEJO__packages__ENABLED=true`. Images push to `server.tailnet.ts.net:3000/jumbleknot/<image>` (the `jumbleknot` owner namespace, matching the `jumbleknot/mcm` repo). Create a Forgejo access token (Settings → Applications) for registry login from CI and Komodo:

```bash
# test from any daemon
$ echo "<forgejo-token>" | docker login server.tailnet.ts.net:3000 -u steve --password-stdin
```

> If you keep the registry on plain HTTP over Tailscale, add `"insecure-registries": ["server.tailnet.ts.net:3000"]` to the `ci` and `prod` `daemon.json`, or front Forgejo with TLS (Caddy/Tailscale serve) and skip that.

#### Retention — what the registry keeps (spec 084 US5)

Until spec 084 nothing deleted from the registry: on 2026-10-31 it held 3,739 versions, every CI push
of the six app images and of the dev-container image since June. Retention is
[`scripts/registry-retention.mjs`](../../scripts/registry-retention.mjs), configured by
[`infrastructure-as-code/forgejo/registry-retention.yaml`](../../infrastructure-as-code/forgejo/registry-retention.yaml)
and run weekly by `.forgejo/workflows/registry-retention.yml` (Sundays 06:00 UTC). The forge's
built-in cleanup rules are **not** used: they match names by regex, so they cannot protect a digest a
git file names, they live only in the web UI, and they have no report-only run.

**The rule.** Each version is kept by its first reason, else deleted:

| Reason | What it keeps |
|---|---|
| `keep:protected` | every digest pinned in an `infrastructure-as-code/docker/*/.env.deploy` at the newest promotion **and the 5 before it** (the deployed set plus the rollback targets: a rollback is a `git revert` of a promotion), plus the committed dev-container digest and its 5 previous versions (`.devcontainer/devcontainer-image.digest`, item #1308), read from git **before** any API call |
| `keep:newest` / `keep:recent` | the newest `keepNewest` tags, and anything younger than `keepDays` (app images 40 / 30 days, `mcm-devcontainer` 4 / 21 days) |
| `keep:referenced` | a `sha256:` child that a kept index points at, **whatever its age** |
| `keep:all` | `mcm-app-android` (not rebuildable) |
| `keep:unconfigured` | any package not in the config: reported, never deleted |

**Why children are kept by reference, not age (measured 2026-10-31).** One push creates two kinds of
version: the tag `<sha>`, whose `manifest.json` *is* the digest `.env.deploy` pins (an OCI image
**index**), and its `sha256:` children (the platform manifest, which owns the layers, plus an
attestation). An unchanged image **reuses** the previous push's platform manifest. On `mc-service`, the
07:48 deployed index pointed at a platform manifest created at 03:14 by an earlier push. So
"delete what is old" would delete the layers of the image that is running. If any kept index cannot be
read, no child of that package is deleted (`keep:unverified`).

**Protections the script enforces.**
- It refuses a shallow clone, so the workflow checks out with `fetch-depth: 0`.
- When a protected digest is missing from the registry, it **exits 5** and deletes nothing. That is a
  real alarm: a deployed or rollback image is gone, or the pin is wrong.
- Indexes are deleted before their children.

Evidence bundles are pruned by `ci-failure-digest.mjs` itself (30 days), in the repo-scoped
`mcm-ci-failures` and, while it drains, the legacy `ci-failures` (feature 106). The config lists both
and only enforces the floor that `ci-status durations` needs: 25 runs × every bundle-publishing job,
for every evidence package (`ci-failures` or `*-ci-failures`). Another repository's `<repo>-ci-failures`
is not listed, so it is never deleted.

The dev-container digest is committed in `.devcontainer/devcontainer-image.digest` (item #1308), and the
script protects it like a promotion: the digest at HEAD and its previous 5 versions are
`keep:protected`, source `.devcontainer/devcontainer-image.digest@<sha>`. Each developer's gitignored
`MCM_DEVCONTAINER_IMAGE` is protected only while it matches; re-pin with
`.devcontainer/sync-devcontainer-pin.sh` (devcontainer-sandbox.md §7d). A pin that matches no committed
version is deleted by the Sunday run once it is older than 21 days, and the next rebuild of that dev
container then fails to pull it.

**Report → review → apply, then weekly apply.** Since 2026-12-20 the **Sunday run deletes**: the
schedule passes `--apply`, and the committed config's `mode: apply` is the switch (set it back to
`mode: report` and the schedule fails loudly instead of deleting). Why: FR-023 asked only that the
*first* production run be reviewed. After that one apply (2026-10-31, 109 GB → 31.6 GB), seven weeks
of report-only Sundays let the registry regrow to ~147 GB of deletable versions (1,779), because an
apply needed someone to dispatch it. A dispatch without `apply: true` is still a report. The steps
below are how the switch was first turned, and how to turn it again after `mode: report`:
1. A dispatch without `apply: true` is a **report**. The job summary lists the `delete` rows and the
   totals per package. Locally: `MCM_FORGE_URL=<forge> MCM_FORGE_TOKEN=… node scripts/registry-retention.mjs --json`.
   The first report (2026-10-31): 2,496 of 3,739 versions to delete, up to 138.6 GB. That is an upper
   bound, since a blob shared with a kept version is not freed. 0 pinned digests were among the deletes,
   and all 72 children of the 36 protected indexes were kept.
2. Review it. No `delete` row's `digest` may appear in any `.env.deploy` of the last 6 promotions.
3. Open a one-line PR flipping `mode: report` → `mode: apply`, and link the report. After it merges,
   dispatch `registry-retention` with `apply: true`. (Done: the config reads `mode: apply` since the
   first report, run 6350, reviewed on item #863.) The script refuses `--apply` while the config
   says `report`, on the schedule as on a dispatch.
4. Storage is freed only by the forge's own package-cleanup cron, which removes unreferenced blobs. Check
   `du -sh` of the package store after it has run.

### 6.5 Forgejo access-token inventory (least-privilege)

Every automated consumer authenticates to Forgejo with a **named personal access token**. Keep them
**one-token-per-consumer, minimally scoped** so a leak/rotation is contained. Token *names* are not
secrets (this table is fine to commit); the token *values* live only in the consumer (Komodo Provider
config, a daemon `docker login`, a `~/.mcm/*` file, or the workstation credential manager) — never in git.

Current inventory (rotated + split to least-privilege 2026-07-01; `actions-cd-push` added 2026-07-03):

| Token name | Scope | Consumer | Purpose |
|---|---|---|---|
| `actions-ci-push` | `write:package` | Forgejo Actions CI — repo → Settings → Actions → secret `REGISTRY_TOKEN` | Push images (CI `docker push` in `cd-deploy`) |
| `actions-cd-push` | `write:repository` | Forgejo Actions CD — repo → Settings → Actions → secret `CD_PUSH_TOKEN` | Digest-promote push to **protected** `main` + `app-ci`→`cd-deploy` dispatch (owner `jumbleknot`, on `main`'s push allowlist) |
| `komodo-git-read` | `read:repository` | Komodo (Settings → Providers → Git) | Clone the repo on every Stack/ResourceSync deploy |
| `komodo-registry-read` | `read:package` | prod daemon `docker login` that Komodo's `compose up` pulls with | Pull images from the registry to deploy to prod |
| `registry-cleanup` | `write:package` | Forgejo Actions — repo → Settings → Actions → secret `REGISTRY_CLEANUP_TOKEN` | `registry-retention` reads the registry weekly and, on an apply dispatch, deletes versions (spec 084 US5). Separate from `actions-ci-push`, so rotating either cannot break the other |
| `workstation-git` | `write:repository` | The workstation's git credential manager (`origin` remote) | Local `git push`/`pull` — used by **all** git on the box, incl. Claude Code's pushes, not just interactive use |
| `claude-ci-monitor` | `read:repository` | Claude Code (read-only), `~/.mcm/forgejo-ci-token` | Poll `/actions/tasks` for CI status |
| `claude-cicd-debug` | `write:repository` | Claude Code (debug), not stored on the box by default | POST `workflow_dispatch` to trigger `cd-deploy`; standing full-write → **revoke when not actively debugging** (if Claude needs it, drop it in `~/.mcm/forgejo-write-token` for the session, then revoke) |
| the dependency bot's token, held by **`mcm-renovate`** | `read:user` + `read:organization` + `write:repository` + `write:issue` | Forgejo Actions — secret `RENOVATE_TOKEN` (CI secret only, never in the dev container) | Renovate (`renovate.yml`) opens and rebuilds `renovate/*` PRs and rewrites item #29. `mcm-renovate` is a **restricted** account, Write on `jumbleknot/mcm` only, **not** on `main`'s push allowlist; the preflight refuses any other account's token (feature 118, [renovate.md](renovate.md) §11 for rotation) |
| the automerge controller's token, held by **`mcm-automerge`** | repository + issue read/write | Forgejo Actions — secret `DEP_AUTOMERGE_TOKEN` (CI secret only) | `dependency-automerge.yml`: merges eligible dependency PRs, writes the ledger item #1253, ticks item #29, dispatches `renovate.yml`. Write collaborator, **not** on the push allowlist (feature 117) |
| `CI_DIGEST_TOKEN`, held by the owner `jumbleknot` today | `write:issue` + `write:package` + `read:repository` | Forgejo Actions — secret `CI_DIGEST_TOKEN` (CI secret only) | CI failure digests and evidence bundles ([ci-diagnostics.md](ci-diagnostics.md)) and the weekly Renovate health digest. The automerge controller counts a digest only from this account (`accounts.ciDigest`); a dedicated account is item #1260 |

**Least-privilege properties (maintained):**

1. **Registry push and pull are split.** `actions-ci-push` (`write:package`) is used **only** as the CI
   push secret; `komodo-registry-read` (`read:package`) is used **only** for the prod daemon's pull. So a
   compromised prod box can't push images, and rotating the CI push token can't break prod pulls.
2. **CD's git-write is its own token, NOT the auto `GITHUB_TOKEN`** (`actions-cd-push`, added 2026-07-03).
   `cd-deploy`'s digest-by-git promote pushes a `[skip ci]` commit straight to **protected** `main`. The
   runner's auto `GITHUB_TOKEN` is **not** a user on `main`'s push allowlist, so Forgejo's pre-receive
   hook **declines** it (`Internal Server Error … pre-receive hook declined`). `actions-cd-push` is a
   `write:repository` PAT owned by `jumbleknot` (who **is** on the push allowlist), so its direct push is
   accepted — while PR merges stay gated by required status checks (Forgejo enforces status checks on
   *merges*, not on a whitelisted user's *direct* push). The same token authorizes `app-ci`'s `trigger-cd`
   job to dispatch `cd-deploy`. Scoped to CD only; rotate with the others (§6.6).
3. **`claude-cicd-debug` is revoked when idle.** It's a full repo-write token whose *only* job is to POST
   the manual `workflow_dispatch` (operator-triggered deploys/mints). Automatic deploys do **not** use it —
   `app-ci`→`trigger-cd` dispatches `cd-deploy` with `actions-cd-push`. Mint on demand, revoke after (§6.6 B).
4. **The two `read:repository` tokens stay distinct** (`komodo-git-read` for Komodo, `claude-ci-monitor`
   for CI polling) — one per consumer.
5. **Nothing Komodo does needs write** — it only reads the repo (`komodo-git-read`), pulls images
   (`komodo-registry-read`), and receives the signed webhook (HMAC, not a token).
6. **`renovate-digest-record` is protected for `mcm-renovate` alone** (feature 121). This data branch holds the digest
   record Renovate reads, so whoever can write it can choose which base-image digest is proposed. Repository Settings →
   Branches → Add new rule, as the owner: pattern `renovate-digest-record`; push restricted to the allowlist, with
   `mcm-renovate` as its only user and no deploy keys; everything else at its default. A protected branch refuses
   force pushes and deletion. The rule can be made before the branch exists. What the branch is:
   [renovate.md](renovate.md) §5, "Matured digests".

### 6.6 Token remediation — split the registry token + revoke the dispatch token

> ✅ **Completed 2026-07-01** — all tokens rotated and the registry token split (`actions-ci-push` /
> `komodo-registry-read`), per the §6.5 inventory. Kept here as the **repeatable rotation procedure**.

Two least-privilege changes from §6.5. Do them in a maintenance window; neither disrupts running
containers (they only affect future *pulls*/*pushes*/*dispatches*). Forgejo user is `steve`; registry
host is `<tailnet-host>:3000`.

**A. Split the registry token → `actions-ci-push` (write:package, CI push) + `komodo-registry-read` (read:package, prod pull)**

1. **Create the read token (Forgejo UI).** Log in → avatar → **Settings → Applications → Manage Access
   Tokens → Generate New Token**. Name `komodo-registry-read`; set **package = Read** (every other scope
   = *No Access*). Generate and **copy the value** (shown once).
2. **Point the prod pull at it** — whichever your setup uses:
   - **Komodo Registry Account:** Komodo UI → **Settings → Providers → Registry Accounts** → edit the
     account for `<tailnet-host>:3000` (user `steve`) → replace the token with the `komodo-registry-read`
     value → Save.
   - **prod daemon `docker login` (rootless):** on the prod host —
     ```bash
     ssh prod@<host>                                    # or: sudo -iu prod
     export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
     REG=<tailnet-host>:3000
     printf '%s' '<komodo-registry-read value>' | docker login "$REG" -u steve --password-stdin
     ```
     (overwrites the stored cred in `~/.config/docker/config.json`).
3. **Verify pull still works** with the read token (use a current digest from `bff/.env.deploy`):
   ```bash
   docker pull "$REG/jumbleknot/mcm-bff@sha256:<current MCM_BFF_DIGEST>"
   ```
4. **Confirm the write token is now CI-only.** Forgejo → repo `jumbleknot/mcm` → **Settings → Actions →
   Secrets** → `REGISTRY_TOKEN` holds the `write:package` token (used by `cd-deploy`'s `docker push`).
   It must no longer appear in Komodo / the prod daemon (step 2 replaced it there).
5. **Rotate the write token** (do this whenever it may have been shared/exposed): Forgejo → Settings →
   Applications → regenerate **`actions-ci-push`** (package = *Read and Write*), then update the Actions
   secret `REGISTRY_TOKEN` with the new value. The old value is then dead.
6. **Verify CI push** still works: dispatch `cd-deploy` (`deploy=false`) and confirm the push step is green.

**B. Revoke `claude-cicd-debug` (write:repository) when not debugging**

Nothing automated uses it — it exists only to POST an operator's manual `workflow_dispatch`.
Automatic deploys don't need it: `cd-deploy` is `workflow_dispatch`-only, and `app-ci`'s `trigger-cd`
job dispatches it (`deploy=true`) with `actions-cd-push` once `main` is green (Phase 15), so manual
dispatch is rare.

1. If you still need a manual `cd-deploy` run now (e.g. a `deploy=false` mint or a `build_apk=true`
   APK), do that first.
2. Forgejo → **Settings → Applications → Manage Access Tokens** → `claude-cicd-debug` → **Delete**.
3. Re-mint on demand later (fresh `write:repository` token → drop in `~/.mcm/forgejo-write-token` → use →
   delete).

### 6.7 The generic package registry — where the prod APK lives

**Why the APK is here and not in an artifact.** This forge build (`15.0.3+gitea-1.22.0`) exposes **no
Actions-artifact API**: `GET /api/v1/repos/jumbleknot/mcm/actions/artifacts` answers `404 page not
found` — a **missing route**, not an empty result. So an `upload-artifact` APK is reachable only by a
human clicking through the run page, and only until it expires; nothing scriptable can fetch it. The
**generic** registry (Forgejo has no Android/APK package type) is the channel that *is* readable by API,
the same one CI failure bundles use. `cd-deploy`'s `prod-apk` job publishes to it on every
`deploy=true` or `build_apk=true` run, via `scripts/cd/publish-apk.mjs`, **and** keeps the
`upload-artifact` step as the in-UI convenience path.

| | |
|---|---|
| Package | `mcm-app-android` (owner `jumbleknot`, type `generic`) |
| Version | `<app.json expo.version>-<sha7>`, e.g. `1.0.0-a1b2c3d` — unique per commit |
| Files | `MovieCollectionManager-<version>-release-<sha7>.apk` + a `.apk.sha256` sidecar |
| Credential to publish | the existing `actions-ci-push` / `REGISTRY_TOKEN` (`write:package`) — **no new token, no widened scope** (§6.5 is unchanged by this) |
| Credential to download | any `read:package` token — e.g. `claude-ci-monitor` if you grant it that scope, or a fresh read-only one |

**Signing:** the release APK is signed with the **debug keystore** Expo's prebuild points the release
`signingConfig` at. Good enough for internal distribution; it is **not** a Play-Store upload key.

**List what is published:**

```bash
FORGE=http://<tailnet-host>:3000
curl -fsS -H "Authorization: token $READ_PACKAGE_TOKEN" \
  "$FORGE/api/v1/packages/jumbleknot?type=generic&q=mcm-app-android&limit=50" \
  | jq -r '.[] | "\(.version)  \(.created_at)"' | sort -k2 -r
```

**Pull a specific version and verify it (this is the whole AC2 recipe — download, then prove the
bytes):**

```bash
VER=1.0.0-a1b2c3d
FILE=MovieCollectionManager-1.0.0-release-a1b2c3d.apk
BASE="$FORGE/api/packages/jumbleknot/generic/mcm-app-android/$VER"   # NOTE: /api/packages, NOT /api/v1
curl -fsSL -H "Authorization: token $READ_PACKAGE_TOKEN" "$BASE/$FILE"         -o "$FILE"
curl -fsSL -H "Authorization: token $READ_PACKAGE_TOKEN" "$BASE/$FILE.sha256"  -o "$FILE.sha256"
sha256sum -c "$FILE.sha256"     # -> "$FILE: OK"
adb install -r "$FILE"
```

The sidecar is written in `sha256sum -c` format precisely so the check is the stock tool and not a
by-eye comparison of two hex strings.

**Retention — and why it is not optional.** **Measured on run #6036:** the universal release APK is
**114,365,972 bytes (109 MB)** — more than twenty times a `ci-failures` digest bundle's 5 MB cap — and
**every deploy produces one**. Unbounded accumulation is a disk-exhaustion path on this host, not
untidiness. `publish-apk.mjs` therefore prunes at publish time, opportunistically (there is no
scheduled job for it):

- keep the newest **5** versions by `created_at` — a **count**, not the 30-day window `ci-failures`
  uses, because a quiet month would delete every installable APK and a busy week would keep far more
  than the disk affords. At the measured size that caps the shelf at **≈ 550 MB**; `RETAIN_VERSIONS`
  in `scripts/cd/publish-apk.mjs` is the one knob;
- **plus** anything pinned: a version whose name ends in **`-keep`** is never pruned *and* does not
  consume one of the 5 slots. To pin a build, re-upload it under `<version>-keep` — that, not a bigger
  shelf, is how a build outlives the window;
- a version whose `created_at` will not parse is kept — deleting on a parse failure is the destructive
  direction;
- a prune failure is logged and swallowed. `prod-apk` is non-blocking (nothing `needs:` it) and a
  registry hiccup must never turn a deploy red — the publish step is `continue-on-error` *and* the
  script always exits 0, printing `::error::` on every failure path so it stays visible in the job log.

**Upload limits — measured, not assumed.** Nothing in §6.1's compose sets
`FORGEJO__packages__LIMIT_SIZE_GENERIC` or `LIMIT_TOTAL_OWNER_SIZE`, so both sit at the Forgejo default
(unlimited); and run **#6036 proved it end-to-end** by pushing the full 109 MB APK and reading it back
byte-identical (`sha256sum -c` → `OK`). Each run logs the exact APK size next to the upload, so if a
limit is ever introduced the refused size is recorded beside the error. **If a limit does block it,
that is a host-config change and belongs here — not silently in a workflow file.**

---

## Phase 7 — Forgejo Actions runner (on the CI daemon)

Run the **Forgejo Runner v12** (`forgejo-runner`) as a **binary under the `ci` user's systemd-user
manager**, executing jobs on the `ci` rootless daemon. The binary approach (vs a container) avoids
container→Forgejo networking issues, since it uses the host's Tailscale DNS directly.

> **Forgejo 15 / runner v12 changed the registration flow.** The old `forgejo-runner register`
> + registration-token path is **deprecated** ("registration token not found" if you try it).
> Instead you create the runner in the **web UI**, which gives you a **UUID + secret**, and the
> daemon authenticates with those.

**1. Download the runner binary (as `ci`):**
```bash
$ sudo machinectl shell ci@
ci$ mkdir -p ~/runner && cd ~/runner
# get the latest linux-amd64 download URL from the release API, then fetch it:
ci$ curl -s https://code.forgejo.org/api/v1/repos/forgejo/runner/releases/latest \
     | grep -oP '"browser_download_url":\s*"\K[^"]+' | grep 'linux-amd64'
ci$ curl -L -o forgejo-runner "<paste the linux-amd64 URL>"
ci$ chmod +x forgejo-runner && ./forgejo-runner --version
```

**2. Create the runner in Forgejo:** Site Administration → Actions → Runners → **Create new
Runner** → name (`ci-homelab`) + optional description. Forgejo shows a setup screen with the
**`--url`, `--uuid`, and a secret** — that screen is authoritative for your version.

**3. Save the secret and test in the foreground:**
```bash
ci$ echo -n "<SECRET_FROM_UI>" > ~/runner/runner-token && chmod 600 ~/runner/runner-token
ci$ export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
ci$ ./forgejo-runner daemon \
    --url http://server.tailnet.ts.net:3000/ \
    --uuid <UUID_FROM_UI> \
    --token-url file://$HOME/runner/runner-token \
    --label ubuntu-latest:docker://node:22-bookworm \
    --label kvm:host
```
The runner should flip to **Idle/Online** in the Runners list. `Ctrl-C` once confirmed.

> **`ubuntu-latest` here is `node:22-bookworm`, so GitHub-hosted-runner recipes do not transfer**
> (item #457). The label above maps `ubuntu-latest` to a plain Node image — **not** a
> GitHub-hosted Ubuntu runner. Three consequences bite copied workflow snippets:
>
> * **There is no `sudo`.** The container process is already root, so `sudo` is both absent and
>   unnecessary. A copied `sudo …` line dies on its first word with `sudo: command not found`, and
>   if it carries the customary `|| true` the step goes **green** having done nothing. That is
>   exactly what `cd-deploy`'s `prod-apk` "Free disk space" step did on every run it ever made,
>   for as long as it existed. (The `kvm` runner is the same story for a different reason: it
>   executes on the host as the unprivileged `ci` user, which also has no sudo.)
> * **The GitHub-hosted payloads are not there to delete.** Measured 2026-09-15 with
>   `docker run --rm node:22-bookworm`: `/usr/share/dotnet`, `/opt/ghc`, `/usr/local/.ghcup`,
>   `/usr/share/swift` and `/usr/local/share/powershell` do not exist. The one sizeable removable
>   directory, `/usr/local/lib/node_modules` (19 MB), holds `corepack` and `npm` — and the job's
>   pnpm install step (`scripts/install-pnpm.sh`) runs that npm and installs pnpm into it — so
>   "just drop the `sudo`" turns a harmless no-op into a broken job.
>   To free real disk from a job, prune the **daemon** (`docker image prune -af`), which needs no
>   privileges and is what `app-e2e`, `dast` and `build-deploy` all do.
>
> * **Its Node is 22, not the repo's.** A job with no `actions/setup-node` runs the image's Node 22
>   while every pin says 26 — measured 2026-11-22 on five `guardrails` jobs (`node --test
>   scripts/__tests__` among them), `wiki-maintain` and three more, all green on the wrong major. The
>   `kvm` host's own Node is just as implicit. Every Node-running job therefore pins setup-node
>   before its first Node use; only `scripts/install-pnpm.sh` may precede it (setup-node's
>   `cache: pnpm` needs pnpm on PATH).
>
> `scripts/__tests__/prod-apk-disk-step.guard.test.mjs` fails any workflow step that invokes `sudo`;
> `scripts/check-toolchain-consistency.mjs` (rule 4) fails a Node-running job with no pinned setup-node.

> **The `kvm` label — host execution for the emulator and image-building jobs (feature 023 `app-ci`).**
> Besides `ubuntu-latest`, the runner must also register a **host-type** label defined as
> **`kvm:host`** (`runs-on: kvm` uses the label *name*). Jobs on it execute **directly on the `ci`
> host** as the `ci` user, with no job container: `app-ci`'s `mc-service-checks-integration`, `app-e2e`, `dast` and `app-image-scan`,
> `cd-deploy`'s `build-deploy` (every `nx build` there is a Docker *image* build plus a `docker push`,
> which the `node:22-bookworm` container can't do — it has no Docker CLI/daemon), and
> `devcontainer-image`'s `build-publish`. Why the emulator job can't run
> in a container is in Phase 5.4. Requirements on the host: (a) `ci` in the `kvm` group
> (`sudo usermod -aG kvm ci`; `/dev/kvm` is group `kvm`, and on this host mode 666, measured 2026-10-12 as `crw-rw-rw- root kvm`, so 660 via a udev rule is the tighter option and the group membership is what keeps the job working if it is applied); (b) `ci`'s rootless daemon
> reachable at `DOCKER_HOST=unix:///run/user/1001/docker.sock` (the jobs set it; adjust `1001` if
> `id -u ci` differs). The jobs install the Docker CLI themselves if the host lacks one. The `app-ci`
> workflow **fails loud** if `/dev/kvm` is absent — it never silently skips the mobile suite.
>
> Verify on the host, **as `ci`** (the job's own identity, not your admin user):
> `sudo -u ci sh -c 'id -nG | tr " " "\n" | grep -x kvm; ls -l /dev/kvm; test -r /dev/kvm -a -w /dev/kvm && echo kvm-ok'`.
> Expect `kvm`, then `crw-rw-rw- … root kvm …` (or `crw-rw----` with a udev rule), then `kvm-ok`.
>
> Until commit `235f2f4c` the emulator job ran on `ubuntu-latest` with `/dev/kvm` passed into the job
> *container* via a runner `config.yaml` (`./forgejo-runner generate-config > config.yaml`, then
> `options: "--device /dev/kvm"` under `container:`, plus `--config /home/ci/runner/config.yaml` on the
> daemon `ExecStart=`; its check was a `docker run --device`, which no longer applies). A
> runner provisioned that way still has that config, which is harmless — but it must also carry the
> `kvm:host` label.

> **Host jobs keep their tools and Docker state job-private (items #1144, #1146, #1147).** Another
> project's runner (`~ci/runner-belay`) runs as the same `ci` user, so `$HOME` is shared: `~/.local/bin`,
> `~/.cache/*`, `~/.cache/act/tool_cache`, `~/.docker`, `~/.bashrc`. On 2026-11-25 that project's global
> pnpm install landed in the shared tool cache and broke `main` here. So every `runs-on: kvm` job
> installs what it needs under `${{ runner.temp }}` (a per-job dir under `~/.cache/act/<id>/tmp`) and
> removes it in an `if: always()` step at the end of the job:
>
> | Tool | Installer (pin + sha256, Renovate-managed) | Job-private location |
> |---|---|---|
> | pnpm | `scripts/install-pnpm.sh` (`PNPM_PREFIX`; version from `packageManager`) | `${{ runner.temp }}/mcm-pnpm` |
> | Trivy + its DB | `scripts/ci-install-trivy.sh "$MCM_TRIVY_DIR/bin"`, `TRIVY_CACHE_DIR` | `${{ runner.temp }}/mcm-trivy` |
> | Docker config: Compose plugin + registry logins | `scripts/ci-install-compose.sh "$MCM_DOCKER_CONFIG"`, then `DOCKER_CONFIG` via `$GITHUB_ENV` | `${{ runner.temp }}/mcm-docker` |
> | Maestro | `scripts/ci-install-maestro.sh "$MCM_MAESTRO_DIR"` | `${{ runner.temp }}/mcm-maestro` |
>
> Every host job that runs the Docker CLI points `DOCKER_CONFIG` at its own dir **before its first
> docker call**. Docker reads CLI plugins and logins from there, so the four Compose jobs
> (`mc-service-checks-integration`, `dev-usage-integration`, `app-e2e`, `dast`) get the pinned plugin,
> and the two `docker login` jobs (`build-deploy` via `scripts/cd/scan-push.sh`, `build-publish`) leave
> no token in `~/.docker/config.json`. Docker still searches the system plugin dir
> `/usr/libexec/docker/cli-plugins` (buildx, an older Compose), whatever `DOCKER_CONFIG` is. The shared
> config's `currentContext: rootless` is not needed, because every host job sets `DOCKER_HOST`.
> Maestro's vendor installer is not used: it installs into `~/.maestro` and appends a PATH line to
> `~/.bashrc` and `~/.zshrc` on every run. Maestro's state is job-private too (item #1152). The CLI
> takes `tests/`, `deps/`, `sessions/` and `analytics.json` from the JVM's `user.home`, so the install
> step writes `MAESTRO_OPTS=-Duser.home=${{ runner.temp }}/mcm-maestro/home` (read by `bin/maestro`
> only) and `MCM_MAESTRO_HOME` (read by `scripts/ci-maestro-debug.sh`, `ci-mobile-lib.sh` and the
> failure digest) to `$GITHUB_ENV`. That home's `.android` is a symlink to the real `~/.android`,
> because Maestro's adb client reads its key from `user.home` and generates a new one when it's missing.
> The shared `~ci/.maestro` had reached 7.2G of run output.
>
> `scripts/__tests__/host-runner-shared-state.guard.test.mjs` fails each wrong shape: a `$HOME` dir on
> PATH, a write into `~/.local/bin` or `~/.docker`, the vendor Maestro installer, a Maestro run whose
> state would land in `$HOME` (no private `MAESTRO_OPTS`, or one overridden), a docker call against
> the shared config, and a job-private dir with no `always()` cleanup or one removed too early.
> `pnpmInstallFindings` in `renovate-workflow.guard.test.mjs` holds the pnpm half. To add a host-job
> tool, install it after setup-node into a `runner.temp` path, put it on PATH via `$GITHUB_PATH`, set
> env via `$GITHUB_ENV`, and remove it in an `always()` step wrapped in `bash scripts/ci-log-step.sh`.
> The digest-coverage gate requires that wrapper. Leftovers from a cancelled job:
> `ls -d ~/.cache/act/*/tmp/mcm-*`.

**4. Make it a persistent systemd-user service:**
```bash
ci$ mkdir -p ~/.config/systemd/user
ci$ cat > ~/.config/systemd/user/forgejo-runner.service <<'EOF'
[Unit]
Description=Forgejo Actions runner
Wants=docker.service
After=docker.service

[Service]
Environment=DOCKER_HOST=unix:///run/user/1001/docker.sock
WorkingDirectory=/home/ci/runner
ExecStart=/home/ci/runner/forgejo-runner daemon --url http://server.tailnet.ts.net:3000/ --uuid <UUID_FROM_UI> --token-url file:///home/ci/runner/runner-token --label ubuntu-latest:docker://node:22-bookworm --label ci-mcm:docker://node:22-bookworm --label kvm:host
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
ci$ systemctl --user daemon-reload
ci$ systemctl --user enable --now forgejo-runner
ci$ systemctl --user status forgejo-runner --no-pager       # active (running)
```
Logs: `journalctl --user -u forgejo-runner -f`. Linger (Phase 5.1) keeps it running headless
and across reboots. Replace `1001` with `id -u ci` if different.

### 7.5 A second project's runner gets its own Unix user, never `ci` (item #1142)

**The rule.** A runner for any other repository runs as its **own Unix user**, with its own `$HOME`
and its own rootless Docker daemon (Phase 5). It never runs as `ci`. MCM's runner is also registered
**to the `mcm` repository**, not instance-wide, so another repository's `runs-on: kvm` cannot land on it.

**Why.** Everything a `ci` process can reach is shared by every job that runs as `ci`:

- `$HOME`, including `~/.cache/act/tool_cache`, `~/.npm`, `~/.docker` and `~/.bashrc`;
- the rootless daemon at `/run/user/1001/docker.sock`, with its images, build cache, containers,
  networks and volumes, and MCM's `docker image prune -af` / `builder prune`;
- MCM's capacity-1 runner slot.

On 2026-11-25 a global pnpm installed by BELAY's host job landed in the shared tool cache. 22 s later
MCM's `check-pnpm-version` failed, and main was not deployed (item #1144). Job-private installs under
`${{ runner.temp }}` (pnpm, Trivy, the Docker config with Compose, and Maestro; items #1144, #1146 and
#1147) remove the *tool* sharing. They cannot remove the
shared daemon, `$HOME` or the runner slot. Only a separate user and a repo-scoped runner do that.

**As measured 2026-11-26** (before the switch):

| | MCM | BELAY |
|---|---|---|
| Runner | `~ci/runner`, **instance-wide**, labels `ubuntu-latest:docker://node:22-bookworm`, `kvm:host`, capacity 1 | `~ci/runner-belay` (Forgejo name `ci-belay`), **repo-scoped** to BELAY, label `belay:docker://node:26-bookworm`, capacity 1 |
| Host job | seven `runs-on: kvm` jobs | `devcontainer-image › build-publish`, `runs-on: kvm`. That label exists only on **MCM's** runner, so it runs there, as `ci`, in MCM's runner slot (tasks 29136, 29179 and 29253 on 2026-11-25). Cron Friday 06:00 UTC, plus pushes to main. |
| Daemon | `/run/user/1001` | the same: its container jobs and its host job's `docker build` |
| Docker housekeeping | prunes images and build cache, `compose down -v` per project | none: no prune, no compose |
| Published host ports | the fixed CI ports below | none |

**Host-port reservations.** A separate rootless daemon does **not** separate ports. Each user's
`rootlesskit` binds on the host, so all daemons share one port space. This follows the
published-port convention in [prod-reboot-resilience.md](prod-reboot-resilience.md):

| Owner | Host ports | Enforced by |
|---|---|---|
| MCM prod | 19000–19099 (today 19002, 19030, 19040, 19050, 19099) | `check-prod-ci-port-collision.mjs` |
| MCM CI/dev | the fixed ports in the tracked non-prod compose files: 1025, 3001, 3002, 3030, 4242, 4317, 4318, 5432, 6379, 8025, 8081, 8082, 8099, 8123, 8181, 8200, 8443, 9100, 9102, 9200, 27017, 27018 | the same gate; `node scripts/check-prod-ci-port-collision.mjs` lists them |
| BELAY | **none published today** (no `-p`/`--publish` in its workflows, no compose file). Reserved for it: **19100–19199** | BELAY's own review; MCM's gate cannot see BELAY's repository |

A BELAY publish outside 19100–19199, or an MCM publish inside it, is a collision waiting for both
projects' stacks to be up at once.

**Two BELAY runners, not one with two labels.** BELAY keeps `ci-belay` with its container label
only, and its host job gets a **separate** runner, `ci-belay-host` (label `belay-host:host`). BELAY
asked for this on 2026-11-26, for two reasons:

- **Security.** BELAY's rule is that PR code runs only in a throwaway container, because the
  runner registers no host label. Adding `belay-host:host` to `ci-belay` would let a PR that writes
  `runs-on: belay-host` run on the host with `ci-belay`'s registration secret. No guard can stop
  it: the PR's own workflow runs before any guard could fail it.
- **Queueing.** `ci-belay` has `capacity: 1`. The weekly image build (up to 60 min) would queue
  BELAY's guardrails behind it.

**Two runners, two Unix users** (BELAY's decision, 2026-11-26):

| Runner | Unix user | Label | Daemon |
|---|---|---|---|
| `ci-belay` (moved, same UUID and secret) | `belay-ci` | `belay:docker://node:26-bookworm` | `belay-ci`'s own |
| `ci-belay-host` (new, scoped to BELAY) | `belay-host-ci` | `belay-host:host` | `belay-host-ci`'s own |

**What this does and does not do.** A PR can still write `runs-on: belay-host` and reach the host.
Because that job runs as a separate user, it cannot reach the daemon that runs BELAY's container
jobs, nor read `ci-belay`'s `runner-token`, nor take `ci-belay`'s job slot. Under one shared user it
could do all three. What remains is that the PR gets the host as `belay-host-ci`, with that
user's daemon and `ci-belay-host`'s own secret. BELAY's push restriction (only the maintainer and the
bot can push) covers that. The cost of the second user is a separate build cache: host builds
start cold and share no layers with container jobs.

MCM's own runner mixes `ubuntu-latest:docker://…` and `kvm:host` in one runner on purpose: MCM's PR
jobs (`app-e2e`, `dast`, …) need the host, so splitting the runner would not change what PR code can
reach. A second MCM runner added later for *capacity*, not security, carries the container label
only: §7.6.

**The switch (operator; needs root).** Tell BELAY first. Their workflow change lands in the middle of
the procedure (step 5), and they re-check their image build afterwards. The agreed slot is
**Saturday 10:00–13:00 UTC** (confirmed with BELAY for 2026-11-28), with **Sunday 10:00–13:00 UTC** as the fallback for a retry or
rollback. Nothing either project schedules runs then:

- MCM's weekend crons are `branch-reaper` (02:30 daily), the Renovate security run (03:00 daily)
  and `registry-retention` (Sunday 06:00). Every other MCM schedule is on a weekday.
- BELAY reports the weekend slot clear. Its daily 13:17 UTC Renovate security run is why the
  window closes at 13:00.

Re-check MCM's crons first (`grep -h 'cron:' .forgejo/workflows/*.yml`) if the date moves.

**Both projects hold merges and pushes for the duration.** BELAY's CI runs on every PR push. MCM's
runner restarts in step 6, and a merge in that gap leaves its jobs queued. Start only when no job
is queued or running: `node scripts/ci-status.mjs status --branch main` is clear, and the forge's
`GET /repos/{owner}/mcm/actions/runners/jobs` returns `[]`.

1. **Two users, linger, sub-IDs.** Use Phase 5.1's commands for **both** `belay-ci` and
   `belay-host-ci`. Then verify that their `/etc/subuid` and `/etc/subgid` lines overlap neither each
   other nor `ci`'s or `prod`'s. Neither user needs the `kvm` group.
   ```bash
   $ for u in belay-ci belay-host-ci; do sudo useradd -m -s /bin/bash "$u" && sudo loginctl enable-linger "$u"; done
   $ grep -E '^(ci|prod|belay-ci|belay-host-ci):' /etc/subuid /etc/subgid   # one line each, non-overlapping
   ```
2. **A rootless daemon and socket for each user** (Phase 5.2 and 5.3, once as each user). Do not
   copy `ci`'s `~/.config/docker/daemon.json`: it holds only `insecure-registries` (no log rotation,
   no `live-restore`). Write the Phase 5.3 file **plus** that entry, which BELAY's image push to the
   forge registry over HTTP needs.
   ```bash
   $ sudo machinectl shell belay-ci@          # then again as belay-host-ci@
   belay-ci$ echo $XDG_RUNTIME_DIR            # /run/user/<uid>, not ~/.docker/run
   belay-ci$ dockerd-rootless-setuptool.sh install
   belay-ci$ mkdir -p ~/.config/docker && cat > ~/.config/docker/daemon.json <<'EOF'
   {
     "insecure-registries": ["<forge host>:3000"],
     "live-restore": true,
     "log-driver": "json-file",
     "log-opts": { "max-size": "10m", "max-file": "3" }
   }
   EOF
   belay-ci$ systemctl --user enable --now docker && systemctl --user restart docker
   belay-ci$ export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
   belay-ci$ docker context use rootless; docker info | grep -i -E 'rootless|Docker Root Dir|Live Restore|Insecure' -A2
   belay-ci$ id -u            # → <uid>; the socket is unix:///run/user/<uid>/docker.sock
   ```
   `<forge host>:3000` is the entry in `ci`'s `daemon.json`. The `Deleting nftables ... No such
   file or directory` lines on a daemon's first start are info-level and harmless.
   BELAY needs no uid from us. Its build derives the socket from `id -u` at run time (BELAY PR #93).
3. **Stop BELAY's runner under `ci`.** Keep its files: they are the rollback.
   ```bash
   ci$ systemctl --user disable --now forgejo-runner-belay
   ```
4. **Move `ci-belay`: binary, `config.yaml`, registration token and unit.** The runner's identity is
   its UUID plus the secret in `runner-token`. Moving them keeps the same Forgejo runner `ci-belay`,
   still scoped to BELAY, so no re-registration is needed. Its labels are unchanged: the container
   label only, and **no host label** (see "Two BELAY runners" above).
   ```bash
   $ sudo install -d -o belay-ci -g belay-ci -m 0750 /home/belay-ci/runner
   $ sudo install -o belay-ci -g belay-ci -m 0755 /home/ci/runner-belay/forgejo-runner /home/belay-ci/runner/
   $ sudo install -o belay-ci -g belay-ci -m 0644 /home/ci/runner-belay/config.yaml   /home/belay-ci/runner/
   $ sudo install -o belay-ci -g belay-ci -m 0600 /home/ci/runner-belay/runner-token  /home/belay-ci/runner/
   $ sudo machinectl shell belay-ci@
   belay-ci$ mkdir -p ~/.config/systemd/user && cat > ~/.config/systemd/user/forgejo-runner.service <<EOF
   [Unit]
   Description=Forgejo Actions runner (BELAY)
   Wants=docker.service
   After=docker.service

   [Service]
   Environment=DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
   WorkingDirectory=/home/belay-ci/runner
   ExecStart=/home/belay-ci/runner/forgejo-runner daemon --config /home/belay-ci/runner/config.yaml --url http://server.tailnet.ts.net:3000/ --uuid <ci-belay UUID, as in ~ci/.config/systemd/user/forgejo-runner-belay.service> --token-url file:///home/belay-ci/runner/runner-token --label belay:docker://node:26-bookworm
   Restart=always
   RestartSec=5

   [Install]
   WantedBy=default.target
   EOF
   belay-ci$ systemctl --user daemon-reload && systemctl --user enable --now forgejo-runner
   belay-ci$ journalctl --user -u forgejo-runner -n 20 --no-pager     # "runner: ci-belay ... declared successfully"
   ```
   The `--url` above is the placeholder used throughout this runbook. Copy the real `--url` and
   `--uuid` from the `ExecStart` line in `~ci/.config/systemd/user/forgejo-runner-belay.service`.
   The `Missing env file ".env" is ignored` warning is expected, because `config.yaml` names an
   `env_file` that none of the runners has. The BELAY repository's runner list (or
   `GET /repos/{owner}/BELAY/actions/runners`) should show `ci-belay` idle with the label `belay`.
4b. **Register `ci-belay-host`, a new runner, as `belay-host-ci`.** In the BELAY repository (the
   repository's own Settings tab, not Site Administration): Settings → Actions → Runners → **Create
   new runner**. The setup screen shows a `--uuid` and a 40-character secret. Keep it open until the
   secret is written, because it may not be shown again. Install the same `forgejo-runner` binary and a
   copy of `config.yaml` (`capacity: 1`) into `/home/belay-host-ci/runner/`, owned by `belay-host-ci`.
   Put the secret in `runner-token` there, mode 0600, with no trailing newline. Read it without
   echo, so it reaches neither the shell history nor a terminal transcript:
   ```bash
   belay-host-ci$ install -m 600 /dev/null ~/runner/runner-token
   belay-host-ci$ read -rsp 'secret: ' S; printf '%s' "$S" > ~/runner/runner-token; unset S; echo
   belay-host-ci$ wc -c < ~/runner/runner-token     # 40
   ```
   Then write the unit as in step 4, as `belay-host-ci`:
   `Description=Forgejo Actions runner (BELAY host jobs)`,
   paths under `/home/belay-host-ci/runner`, the new UUID, and **only** `--label belay-host:host`.
   Its `DOCKER_HOST` is `belay-host-ci`'s own socket.
   ```bash
   belay-host-ci$ systemctl --user daemon-reload && systemctl --user enable --now forgejo-runner
   belay-host-ci$ journalctl --user -u forgejo-runner -n 20 --no-pager   # "runner: ci-belay-host ... declared successfully"
   ```
   The runner list should show it online, scoped to BELAY, with only `belay-host`. No file of either
   BELAY user may be readable by the other: `ls -ld /home/belay-ci /home/belay-host-ci` should show
   mode `0750` or tighter.
5. **BELAY's PR #93 (in BELAY's repository; merged only after steps 4 and 4b show both runners
   online).** Tell BELAY when both are online. BELAY checks that the PR is unchanged and merges it.
   The PR covers:
   - `devcontainer-image.yml › build-publish`: `runs-on: kvm` → `runs-on: belay-host`, and a
     `DOCKER_HOST` derived from `id -u` at run time instead of the hard-coded `/run/user/1001`. Two
     new BELAY guards fail a workflow still on `kvm` and a hard-coded uid in the socket path;
   - `scripts/lib/host-runner-rules.mjs`, which checks only `kvm` jobs. Without this change the
     build job would quietly stop being checked. `host-runner-shared-state.guard.test.mjs` catches
     that, and changes in the same PR;
   - `devcontainer-image-workflow.guard.test.mjs`, which asserts `runs-on: kvm`;
   - the "never `kvm`" rules for the Renovate and image-scan workflows, which must also exclude
     `belay-host`;
   - `RUNNER_IMPLICIT_NODE` in `check-toolchain-consistency.mjs`, which needs an entry for the new label;
   - BELAY's `docs/runbooks/ci.md` (the Runner section and how to recreate the runner) and its wiki page.

   It is still a single revert. **Merging it starts the image build by itself**, with no separate
   dispatch: BELAY watches it run on `ci-belay-host` and confirms the image pushed. The new daemon
   starts with an empty build cache, so that build is a cold one. CI on the merge commit is the
   check that container jobs work on the moved `ci-belay`. Together the build and that CI run are
   the host job and the container job the measurement (step 7) needs.
6. **Scope MCM's runner to `mcm`.** Until this step, any repository's `runs-on: kvm` still runs as
   `ci`. In the `mcm` repository: Settings → Actions → Runners → **Create new runner**. Then replace the
   UUID in `~ci/.config/systemd/user/forgejo-runner.service` and the secret in `~ci/runner/runner-token`
   (`chmod 600`; write it with `read -rsp` as in step 4b), and run `systemctl --user restart
   forgejo-runner`. Confirm in the journal that it declared itself with the same labels, and that the
   new runner shows online under the repo. First save the old UUID and secret: copy the unit to
   `~ci/runner/forgejo-runner.service.instance-wide` and the token to
   `~ci/runner/runner-token.instance-wide`, mode 600.

   **Forgejo 15.0.3 has no "disabled" state for a runner**: the edit page has no such option. Leave
   the old instance-wide runner registered but **offline**. Once no process runs with its UUID, it
   takes no job, and a stray `runs-on: kvm` from another repository queues instead of landing on
   `ci`. The restart starts the runner's built-in cache server again, which deletes old `node-cache-*`
   entries (`deleted cache: …` in the journal). That costs one cache miss and nothing else. Delete the
   old runner only after the measurement passes, because deleting it cannot be undone.
7. **Measure** (below). If it passes after BELAY's next host job, remove BELAY's old files from `ci`:
   `rm -r ~ci/runner-belay ~ci/.config/systemd/user/forgejo-runner-belay.service`, then
   `systemctl --user daemon-reload` as `ci`. Delete the old instance-wide runner (Site
   Administration), then `~ci/runner/runner-token.instance-wide` and
   `~ci/runner/forgejo-runner.service.instance-wide`.

**The measurement.** `scripts/host-runner-isolation-check.sh` runs on the host as `ci`, read-only:

```bash
ssh ci@<ci-host> 'bash -s -- --since <switch time, e.g. 2026-12-01T10:00:00Z>' < scripts/host-runner-isolation-check.sh
```

It reports six PASS/FAIL lines and exits 0 only when all pass:

1. MCM's runner took no BELAY task.
2. The tool-cache Node holds only npm and corepack.
3. Every job container on MCM's daemon belongs to a task MCM's runner ran.
4. MCM's daemon holds no image named `*belay*`.
5. BELAY's runner process, unit and directory are gone from `ci`.
6. No `belay-*` job dir is under `~ci/.cache/act/*/tmp`.

Run it within a few hours of a BELAY job (both a host job and a container job), because the daemon
keeps only a bounded recent event history. The **baseline** run, before the switch with
`--since 2026-11-25T00:00:00Z`, reported **NOT ISOLATED** with checks 1, 3 and 5 failing (BELAY tasks
29136, 29179 and 29253 on MCM's runner, a BELAY job container on MCM's daemon, `runner-belay` under
`ci`). So each check can see what it looks for. The positive control is on the new users' side:
`journalctl --user -u forgejo-runner` shows BELAY's container task as `belay-ci`, and its host task
as `belay-host-ci`, whose daemon holds the built image. Run it as root, with no shell for either user:

```bash
$ sudo journalctl _UID=$(id -u belay-ci) _SYSTEMD_USER_UNIT=forgejo-runner.service --since <switch> -o cat | grep -E 'task [0-9]+'
$ sudo journalctl _UID=$(id -u belay-host-ci) _SYSTEMD_USER_UNIT=forgejo-runner.service --since <switch> -o cat | grep -E 'task [0-9]+'
$ sudo -u belay-host-ci DOCKER_HOST=unix:///run/user/$(id -u belay-host-ci)/docker.sock docker images --digests
```

**Result of the switch on 2026-11-28** (start 11:31Z, `ci-mcm` re-scoped 12:18Z):

- **BELAY's tasks ran as the new users.** Container tasks 29852–29854 ran on `ci-belay` as
  `belay-ci`. The host build, task 29851 (`devcontainer-image` #199), ran on `ci-belay-host` as
  `belay-host-ci`. That daemon holds the pushed digest and a 4.3 GB build cache.
- **The host build took 1 min 59 s.** That is fast for a cold cache, but the daemon was created
  empty at 11:40Z. Over the same window `ci`'s daemon recorded no event, so nothing came from MCM's
  cache.
- **MCM's runner, re-registered as `ci-mcm`,** ran a dispatched `app-ci` with both container and
  `kvm` jobs (tasks 29855–29863).
- **The check reported ISOLATED (6/6 PASS)** with `--since 2026-11-28T11:31:00Z`, after the
  step 7 cleanup.

**Rollback** (any step fails, or BELAY's build breaks):

- **After step 4, 4b or 5:** run `systemctl --user disable --now forgejo-runner` as `belay-ci`, and
  again as `belay-host-ci`. As `ci`, run `systemctl --user enable --now forgejo-runner-belay`. The
  files are still there (step 3 kept them). Both copies hold the same UUID and secret, so only one
  may run at a time. BELAY reverts its PR (one revert) and deletes `ci-belay-host` from its runner
  list. Forgejo 15.0.3 cannot disable a runner, but `ci-belay-host` is new, so deleting it loses
  nothing.
- **After step 6:** this also needs `kvm` back on an instance-wide runner, or BELAY's reverted host job
  queues for ever. Copy `forgejo-runner.service.instance-wide` back over the `ci` unit and
  `runner-token.instance-wide` over `runner-token`, then `daemon-reload` and restart. The old
  registration comes back online, because it was only offline. Leave the repo-scoped one offline. If
  the old runner has already been deleted (step 7), create a new runner in Site Administration instead.
- **Leave alone:** `belay-ci`'s and `belay-host-ci`'s users, daemons and data can stay until a retry. They hold nothing of MCM's.

**What stays shared after the switch:** the host's disk (both daemons' data roots are on `/`, so
MCM's `--reserved-space 50GB` builder prune frees only MCM's cache) and the port space (reserved
above). The Forgejo instance is shared too, but that is not host state.

### 7.6 A second MCM runner for container jobs (item #1197)

**Why.** Item #925 measured the queue on Fridays, when the Renovate window lands a ladder of PRs
on one capacity-1 runner, and found it over both thresholds. A host job (`app-e2e`, ~35 min) held the
only slot while every container job of every other PR (`changes`, `affected`, the guardrails,
`mc-service-checks`) waited behind it. Host jobs cannot run two at a time on this host, because they
use fixed compose project names, container names and published ports (the table in §7.5), and
`--network host`. So the second slot takes **container jobs only**.

**Shape** (decided on item #1197, live 2026-12-05):

| Runner | Unix user | Labels | Capacity | Daemon |
|---|---|---|---|---|
| `ci-mcm` | `ci` | `ubuntu-latest:docker://node:22-bookworm`, `ci-mcm:docker://node:22-bookworm` (added 2026-12-06, see below), `kvm:host` | 1 | `ci`'s |
| `ci-mcm-containers` (new, scoped to `mcm`) | `ci-containers` | `ubuntu-latest:docker://node:22-bookworm` | 1 | `ci-containers`'s own |

- **It never takes a host job,** because it has no `kvm` label. A container job goes to whichever of
  the two runners is free, so `ci-mcm` still runs container jobs when it is idle.
- **Its own user and daemon, not a second runner under `ci`.** `app-e2e`, `app-image-scan` and
  `cd-deploy` run `docker image prune -af` on `ci`'s daemon. On a shared daemon that could delete a
  container job's image while the job was running. A separate user also gets its own cgroup cap.
- **What it costs:** a separate image store and actions cache, so the runner starts cold, and
  `node:22-bookworm` is pulled once more.

**Setup (operator; needs root).** Each step names its expected output; stop at the first mismatch.

1. **User, linger, sub-IDs.**
   ```bash
   $ sudo useradd -m -s /bin/bash ci-containers && sudo loginctl enable-linger ci-containers
   $ sudo chmod 0750 /home/ci-containers
   $ grep -E '^(ci|prod|belay-ci|belay-host-ci|ci-containers):' /etc/subuid /etc/subgid
   ```
   One `ci-containers` line in each file, overlapping no other range (on 2026-12-05:
   `427680:65536`). It does not join the `kvm` group.
2. **Rootless daemon** (Phase 5), from `sudo machinectl shell ci-containers@`:
   ```bash
   ci-containers$ echo $XDG_RUNTIME_DIR            # /run/user/<uid>
   ci-containers$ dockerd-rootless-setuptool.sh install
   ci-containers$ mkdir -p ~/.config/docker && cat > ~/.config/docker/daemon.json <<'EOF'
   {
     "live-restore": true,
     "log-driver": "json-file",
     "log-opts": { "max-size": "10m", "max-file": "3" }
   }
   EOF
   ci-containers$ systemctl --user enable docker && systemctl --user restart docker
   ci-containers$ echo "export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock" >> ~/.bashrc
   ci-containers$ export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
   ci-containers$ docker info | grep -iE 'rootless|Live Restore|Docker Root Dir'
   ```
   No `insecure-registries`: container jobs pull from Docker Hub and push nothing to the forge.
3. **Can a job container reach the forge?** Test on a **user-defined network**, as the runner creates
   one per job:
   ```bash
   ci-containers$ docker network create dnstest && \
     docker run --rm --network dnstest node:22-bookworm getent hosts <forge host>; \
     docker network rm dnstest
   ```
   It prints the forge's `100.x` address.
   > **Trap — a plain `docker run` fails this test under every CI user, `ci` included.** On the
   > default bridge the container's resolver is the LAN router (the host's `/etc/resolv.conf` is the
   > `127.0.0.53` stub, which a rootless container cannot reach), and the router does not know tailnet
   > names: `getaddrinfo ENOTFOUND`. On a user-defined network Docker's embedded DNS (`127.0.0.11`)
   > answers, and it resolves the name. Measured 2026-12-05. Do not "fix" this with a `dns` entry in
   > `daemon.json`: the jobs never needed one. If one ever does, `--dns 100.100.100.100` (MagicDNS)
   > also works.
4. **cgroup cap** (Phase 12). Sized on a 16-core, 57 GB host next to `ci`'s 10 cores and 24/30 GB;
   MemoryHigh 8G rather than 6G so that linking `mc-service` is not throttled:
   ```bash
   $ U=$(id -u ci-containers)
   $ sudo systemctl set-property "user-$U.slice" CPUQuota=400% MemoryHigh=8G MemoryMax=10G CPUWeight=50 IOWeight=50
   $ systemctl show "user-$U.slice" -p CPUQuotaPerSecUSec -p MemoryHigh -p MemoryMax -p CPUWeight
   ```
   Expect `4s`, `8589934592`, `10737418240`, `50`.
5. **Create the runner** in the **mcm repository** (Settings → Actions → Runners → Create new
   runner, not Site Administration), named `ci-mcm-containers`. Keep the screen with the UUID and the
   40-character secret open until step 6 is done.
6. **Binary, config, secret.**
   ```bash
   $ sudo install -d -o ci-containers -g ci-containers -m 0750 /home/ci-containers/runner
   $ sudo install -o ci-containers -g ci-containers -m 0755 /home/ci/runner/forgejo-runner /home/ci-containers/runner/
   $ sudo install -o ci-containers -g ci-containers -m 0644 /home/ci/runner/config.yaml   /home/ci-containers/runner/
   ```
   `config.yaml` keeps `capacity: 1`; its cache server uses a random port (`port: 0`), so the two
   runners do not clash. Write the secret from `sudo machinectl shell ci-containers@`, each line a
   separate paste so the secret is never echoed:
   ```bash
   ci-containers$ install -m 600 /dev/null ~/runner/runner-token
   ci-containers$ stty -echo; cat > ~/runner/runner-token; stty echo      # paste, Enter, Ctrl-D
   ci-containers$ t=$(cat ~/runner/runner-token); printf '%s' "$t" > ~/runner/runner-token; unset t; wc -c < ~/runner/runner-token
   ```
   Expect `40`.
7. **The user unit,** in the same shell (`UUID=` from the step 5 screen):
   ```bash
   ci-containers$ mkdir -p ~/.config/systemd/user && cat > ~/.config/systemd/user/forgejo-runner.service <<EOF
   [Unit]
   Description=Forgejo Actions runner (MCM container jobs)
   Wants=docker.service
   After=docker.service

   [Service]
   Environment=DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
   WorkingDirectory=/home/ci-containers/runner
   ExecStart=/home/ci-containers/runner/forgejo-runner daemon --config /home/ci-containers/runner/config.yaml --url http://<forge host>:3000/ --uuid $UUID --token-url file:///home/ci-containers/runner/runner-token --label ubuntu-latest:docker://node:22-bookworm
   Restart=always
   RestartSec=5

   [Install]
   WantedBy=default.target
   EOF
   ci-containers$ grep -c kvm ~/.config/systemd/user/forgejo-runner.service     # 0, or stop
   ci-containers$ systemctl --user daemon-reload && systemctl --user enable --now forgejo-runner
   ci-containers$ journalctl --user -u forgejo-runner --no-pager | grep 'declared successfully'
   ```
   The repository's runner list then shows both runners, `ci-mcm-containers` with `ubuntu-latest`
   only. The `Missing env file ".env" is ignored` warning is expected.

**Verify it takes jobs** (as root, after the next PR or main push):

```bash
$ sudo journalctl _UID=$(id -u ci-containers) --since <start> -o cat | grep -E 'task [0-9]+ repo is'
```

The journal mixes the runner's lines with the daemon's. An empty result before the first job is
normal: check with `tail` that the runner logged `declared successfully` and `[poller] launched`.
The daemon's `failed to restore thread's network namespace` and `stp_state` warnings are rootless
noise; the jobs that logged them passed.

**Result on 2026-12-05:** the runner was declared at 17:12:38Z (forge runner id 5, `v12.12.0`). The
first PR after it (#1199) put two container jobs in flight at once for the first time: `affected`
(task 31036) and `mc-service-checks` (task 31037) started 7 s apart. `naming` and `sast` (task 31042)
ran on `ci-containers`. `sast` took 2 min 23 s and peaked at **6 GB** of memory, so MemoryHigh 8G
is not loose; raise it before adding work to this runner.

**A container job that needs more than 8 GB runs on `runs-on: ci-mcm` (item #933, 2026-12-06).**
`cd-deploy`'s `prod-apk` hung twice on the day after this runner went live (runs 9203 and 9218), each
time to its 60-minute job kill with no failure digest. Both times it had landed on `ci-containers`:
in a deploy, `build-deploy` (a host job) holds `ci-mcm`, so the container job takes the free slot.
The release Gradle build peaked at **8.69 GB** there. Above `MemoryHigh` the kernel throttles rather
than kills, so the slice logged **43,237,022 `high` events and no OOM**, and the build crawled. The
throttle covers the whole user slice, so `ci-containers`' rootless dockerd stalled too: the runner's
own Docker API calls ended in `context deadline exceeded`, which is why no bound inside the job
(the step's `timeout-minutes`, `ci-log-step.sh`'s `timeout`, the `always()` digest) could act.
Read it from the host:

```bash
$ cat /sys/fs/cgroup/user.slice/user-$(id -u ci-containers).slice/memory.events   # `high` climbing, `oom 0`
$ cat /sys/fs/cgroup/user.slice/user-$(id -u ci-containers).slice/memory.peak     # bytes
```

The fix is a label only `ci-mcm` carries, `ci-mcm:docker://node:22-bookworm`: the same image, on
`ci`'s 24/30 GB slice. A job on it waits for `ci-mcm` rather than taking the 8 GB slot.
`prod-apk-gradle-heap.guard.test.mjs` pins `prod-apk` to it. To add the label, as `ci`
(`sudo machinectl shell ci@`), **while `ci-mcm` is idle** in the runner list, because a restart
kills the job it is running:

```bash
ci$ sed -i '/^ExecStart=.*forgejo-runner daemon/{/--label ci-mcm:/!s|$| --label ci-mcm:docker://node:22-bookworm|}' ~/.config/systemd/user/forgejo-runner.service
ci$ grep -c -- '--label ci-mcm:docker://node:22-bookworm' ~/.config/systemd/user/forgejo-runner.service   # 1
ci$ systemctl --user daemon-reload && systemctl --user restart forgejo-runner
ci$ journalctl --user -u forgejo-runner --since '-2 min' --no-pager | grep -E 'declared successfully|labels'
```

The runner list then shows `ci-mcm` with three labels. Add the label before any workflow uses it: a
job whose `runs-on` no runner declares waits in the queue indefinitely.

**Rollback.** As `ci-containers`, `systemctl --user disable --now forgejo-runner`, then delete
`ci-mcm-containers` from the repository's runner list. `ci-mcm` keeps its extra `ci-mcm` label, which
is harmless without the second runner, so nothing else needs restoring. To remove the rest: `sudo loginctl disable-linger ci-containers && sudo userdel -r
ci-containers`.

**Still to measure:** the Friday window of 2026-12-11 against item #925's thresholds, with
`node scripts/ci-status.mjs queue --from <Fri>T06:00:00Z --to <Fri>T16:00:00Z` (item #1197).

---

## Phase 8 — Self-hosted Nx remote cache (RustFS + custom cache server)

Speeds polyglot affected-builds across runs without Nx Cloud.

> **Do NOT use `@nx/s3-cache` / `@nx/shared-fs-cache` etc.** — Nx's first-party self-hosted
> cache packages were **deprecated 2026-05-21** over an unpatchable CVE (CVE-2025-36852).
> The current method is Nx's built-in **custom remote cache server** (OpenAPI spec, Nx ≥ 20.8):
> the client needs only two env vars pointing at a server that implements the spec. We run the
> open-source Rust [`nx-cache-server`](https://github.com/nxcite/nx-cache-server) (<4 MB RAM, zero
> telemetry) backed by an S3 object store — **RustFS** since feature 080. All on the **prod** daemon.

**Stage 1 — RustFS + auto-created bucket** (`/home/prod/rustfs/`):

The same pinned image every git-tracked RustFS instance uses
(`infrastructure-as-code/docker/observability/compose.prod.yaml` carries the pin; Renovate does not see
this host-managed file, so copy the digest from there when it moves). It runs as the image's own uid
(10001) with **no `user:`**, logs to stdout, has its **console disabled**, and publishes **only** the S3
port — the old store's `0.0.0.0:9001` console publish is gone (contract S1–S8 of feature 080).

```bash
prod$ mkdir -p ~/rustfs && cd ~/rustfs
prod$ printf 'RUSTFS_ACCESS_KEY=nxcache\nRUSTFS_SECRET_KEY=%s\n' "$(openssl rand -hex 24)" > .env
prod$ chmod 600 .env
```

```yaml
# compose.yaml
services:
  rustfs:
    image: rustfs/rustfs:1.0.5@sha256:b81d16a90ee25bd9511280127ca1471788c6e874cf0f0da759645f46b2dc1d74
    restart: always
    environment:
      RUSTFS_ACCESS_KEY: ${RUSTFS_ACCESS_KEY:?set in .env}
      RUSTFS_SECRET_KEY: ${RUSTFS_SECRET_KEY:?set in .env}
      RUSTFS_OBS_LOG_DIRECTORY: ""
      RUSTFS_CONSOLE_ENABLE: "false"
    ports: ["9000:9000"]
    volumes: [data:/data]
    healthcheck:
      test: ["CMD", "curl", "-fsS", "-o", "/dev/null", "http://localhost:9000/health/ready"]
      interval: 10s
      timeout: 5s
      retries: 10
      start_period: 20s
  createbucket:                      # same image (it ships curl); PUT of an existing bucket is 200
    image: rustfs/rustfs:1.0.5@sha256:b81d16a90ee25bd9511280127ca1471788c6e874cf0f0da759645f46b2dc1d74
    depends_on:
      rustfs: {condition: service_healthy}
    restart: "no"
    environment:
      S3_ACCESS_KEY: ${RUSTFS_ACCESS_KEY:?set in .env}
      S3_SECRET_KEY: ${RUSTFS_SECRET_KEY:?set in .env}
    entrypoint:
      - /bin/sh
      - -c
      - |
        printf 'user = "%s:%s"\n' "$$S3_ACCESS_KEY" "$$S3_SECRET_KEY" \
          | curl -fsS -K - --aws-sigv4 "aws:amz:us-east-1:s3" -o /dev/null -X PUT http://rustfs:9000/nx-cache \
          && echo bucket ready
volumes:
  data:
    external: true                   # created by the migration tool's copy (below), or empty on a new host
    name: nx-cache-rustfs-data
```
```bash
# NEW host only (no previous cache store): create the volume empty. Otherwise see "Migrating" below.
prod$ docker volume create nx-cache-rustfs-data
prod$ docker compose up -d
prod$ docker compose logs createbucket     # ends with "bucket ready"
```

<!-- history:begin -->
**Completed 2026-10-21; the old store and its directory were removed on 2026-10-24 (item #826), and the migration
tool was deleted by spec 080 T048. Kept as the record of how it was done.**

**Migrating the existing store (feature 080, contract M8).** Until this is done the host still runs
the previous store from `/home/prod/minio/` on the volume `minio_minio-data`. The data is rebuildable
(a cold cache costs time, not correctness), so recreating empty is an accepted alternative — but the
default is the same in-place, verified copy as Langfuse. From a checkout of this repository, with the
wrapper described in [prod-control-tower.md](prod-control-tower.md):

```bash
prod$ export MIGRATION_DIR=$HOME/080-nx-cache
prod$ systemctl --user stop nx-cache                             # M1 — the only writer
prod$ read -rs S3_SECRET_KEY && export S3_SECRET_KEY S3_ACCESS_KEY=nxcache   # the OLD store's secret, from /home/prod/minio/.env
prod$ scripts/object-store-migration.sh manifest --endpoint <old store service URL, port 9000> \
        --network <the old compose project's network> --out manifest.json                 # M2
prod$ (cd /home/prod/minio/ && docker compose stop)                                      # M3
prod$ scripts/object-store-migration.sh inventory --volume minio_minio-data --out inventory.json
prod$ scripts/object-store-migration.sh copy --from minio_minio-data --to nx-cache-rustfs-data --out copy.json --apply
prod$ cd ~/rustfs && docker compose up -d                                                # Stage 1, on the copy
# update the two credential lines in ~/nx-cache/nx-cache.env to the NEW pair (Stage 2), then:
prod$ systemctl --user start nx-cache
prod$ read -rs S3_SECRET_KEY && export S3_SECRET_KEY S3_ACCESS_KEY=nxcache   # the NEW store's secret, from ~/rustfs/.env
prod$ scripts/object-store-migration.sh verify --endpoint http://rustfs:9000 --network rustfs_default \
        --manifest manifest.json --out parity.json                                       # M5
```

Read the old store's service name and network with `docker ps` / `docker network ls` first (they are
host state, not in git): confirm the volume by ownership **and** contents (feature 070 trap 1). Then
run one CI build twice and look for `Nx read the output from the remote cache` (SC-010). Rollback:
`systemctl --user stop nx-cache`, `docker compose up -d` in `/home/prod/minio/`, restore the old
credential lines, start `nx-cache`. `backup.sh` captures each store's **config directory** (never its
data volume) in its `restic backup` path list, so add `"$HOME/rustfs"` to that list. The previous store's
directory, `/home/prod/minio/`, stays on the list until the deferred cleanup (spec 080 T047) deletes it;
take it off the list in that same step. Take each store's secret from its own `.env` with `sed -n
's/^<KEY>=//p' <file>` rather than typing it into a `read -rs` inside a pasted block, which consumes the
next pasted line as its input; and list env-file keys with `^[A-Z0-9_]+=`, not `^[A-Z_]+=`, which silently
skips every `S3_…` line.

**Done on prod 2026-10-21** (spec 080 T044): copy, not recreate; `verify` pass 1360 → 1360 objects. Host
facts that are not in git: the old store was the compose project `minio` (container `minio-minio-1`,
network `minio_default`, service `minio`, S3 on `0.0.0.0:9000`, console on `0.0.0.0:9001`) on the volume
`minio_minio-data`, its secret `MINIO_ROOT_PASSWORD` in `/home/prod/minio/.env`, access key `nxcache`.
`~/nx-cache/nx-cache.env` already carried `S3_ENDPOINT_URL=http://127.0.0.1:9000` and
`S3_BUCKET_NAME=nx-cache`, so only the two `AWS_*` credential lines changed. `backup.sh` line 47 became
`"$HOME/forgejo" "$HOME/komodo" "$HOME/minio" "$HOME/rustfs" "$HOME/nx-cache"`.
<!-- history:end -->

**Stage 2 — the cache server** (binary + systemd-user, like the runner):

```bash
prod$ mkdir -p ~/nx-cache && cd ~/nx-cache
# latest linux-x86_64 binary:
prod$ curl -s https://api.github.com/repos/nxcite/nx-cache-server/releases/latest \
     | grep -oP '"browser_download_url":\s*"\K[^"]+' | grep 'linux-x86_64'
prod$ curl -L -o nx-cache-aws "<paste the linux-x86_64 url>" && chmod +x nx-cache-aws

# token clients will use, + env file (pulls the store's creds from rustfs/.env):
prod$ source ~/rustfs/.env
prod$ TOKEN=$(openssl rand -hex 32); echo "SAVE THIS ACCESS TOKEN: $TOKEN"
prod$ cat > ~/nx-cache/nx-cache.env <<EOF
S3_BUCKET_NAME=nx-cache
SERVICE_ACCESS_TOKEN=$TOKEN
AWS_ACCESS_KEY_ID=$RUSTFS_ACCESS_KEY
AWS_SECRET_ACCESS_KEY=$RUSTFS_SECRET_KEY
AWS_REGION=us-east-1
S3_ENDPOINT_URL=http://127.0.0.1:9000
PORT=3010
BIND_ADDRESS=0.0.0.0
EOF
prod$ chmod 600 ~/nx-cache/nx-cache.env
```
```bash
prod$ mkdir -p ~/.config/systemd/user
prod$ cat > ~/.config/systemd/user/nx-cache.service <<'EOF'
[Unit]
Description=Nx remote cache server
After=default.target
[Service]
EnvironmentFile=/home/prod/nx-cache/nx-cache.env
ExecStart=/home/prod/nx-cache/nx-cache-aws
Restart=always
RestartSec=5
[Install]
WantedBy=default.target
EOF
prod$ systemctl --user daemon-reload && systemctl --user enable --now nx-cache
prod$ curl http://127.0.0.1:3010/health      # expect: OK
```

**Client wiring (done, env-driven — feature 023).** The Nx cache client is wired entirely via
environment variables; there is **no `nx.json` literal**. The CI workflow sets:
- `NX_SELF_HOSTED_REMOTE_CACHE_SERVER=http://server.tailnet.ts.net:3010`  (a **Forgejo variable**)
- `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN=<TOKEN>`  (a **Forgejo secret**)

Because it is env-driven, **local runs without the token fall back to the local cache** — no
remote-cache config leaks into the repo. Requires Nx ≥ 20.8 in the repo. The pnpm store is cached
separately via the workflow's cache step.

---

## Phase 9 — Komodo (CD to the prod daemon)

Komodo (v2.x, GPL-3.0) gives a web UI to pull images and redeploy prod compose stacks. It's
**Core + a Periphery agent + a database**; deploy from Komodo's official compose files on the
**prod** daemon, with two adaptations: the rootless Docker socket, and **FerretDB instead of
MongoDB**.

> **Use the FerretDB variant, not MongoDB.** On a new kernel (7.x) + rootless, the unpinned
> `mongo` image (MongoDB 8) crash-loops (repeated "Unclean … shutdown detected", 100s of
> restarts). Komodo's docs flag this exact case. FerretDB gives the Mongo wire protocol on top
> of **Postgres** — no loop, lighter RAM, and aligns with the Postgres you already run.

```bash
prod$ mkdir -p ~/komodo && cd ~/komodo
prod$ wget -O ferretdb.compose.yaml https://raw.githubusercontent.com/moghtech/komodo/main/compose/ferretdb.compose.yaml
prod$ wget https://raw.githubusercontent.com/moghtech/komodo/main/compose/compose.env
```

**Edit `compose.env`** (generate hex secrets to avoid shell-special chars):
```bash
prod$ DBPASS=$(openssl rand -hex 24); ADMINPASS=$(openssl rand -hex 16)
prod$ WEBHOOK=$(openssl rand -hex 32); JWT=$(openssl rand -hex 32)
prod$ sed -i \
  -e "s|^KOMODO_DATABASE_PASSWORD=.*|KOMODO_DATABASE_PASSWORD=$DBPASS|" \
  -e "s|^KOMODO_HOST=.*|KOMODO_HOST=http://server.tailnet.ts.net:9120|" \
  -e "s|^KOMODO_INIT_ADMIN_PASSWORD=.*|KOMODO_INIT_ADMIN_PASSWORD=$ADMINPASS|" \
  -e "s|^KOMODO_WEBHOOK_SECRET=.*|KOMODO_WEBHOOK_SECRET=$WEBHOOK|" \
  -e "s|^KOMODO_JWT_SECRET=.*|KOMODO_JWT_SECRET=$JWT|" \
  -e "s|^KOMODO_DISABLE_USER_REGISTRATION=.*|KOMODO_DISABLE_USER_REGISTRATION=true|" \
  -e "s|^COMPOSE_KOMODO_BACKUPS_PATH=.*|COMPOSE_KOMODO_BACKUPS_PATH=/home/prod/komodo/backups|" \
  -e "s|^PERIPHERY_ROOT_DIRECTORY=.*|PERIPHERY_ROOT_DIRECTORY=/home/prod/komodo/periphery-root|" \
  compose.env
prod$ echo "KOMODO LOGIN: admin / $ADMINPASS"   # save it
prod$ mkdir -p /home/prod/komodo/backups /home/prod/komodo/periphery-root
prod$ cp compose.env .env && chmod 600 .env     # so `${...}` interpolation works without --env-file on every command
```

**Repoint Periphery at the rootless socket**, then deploy:
```bash
prod$ sed -i 's|/var/run/docker.sock:/var/run/docker.sock|/run/user/1002/docker.sock:/var/run/docker.sock|' ferretdb.compose.yaml
prod$ docker compose -p komodo -f ferretdb.compose.yaml up -d
prod$ docker compose -p komodo -f ferretdb.compose.yaml ps        # all Up, ferretdb healthy
prod$ docker compose -p komodo -f ferretdb.compose.yaml logs core --tail 20
```
> Core may log one `connection refused` on first boot (it races Postgres) and auto-restart —
> the next attempt connects and logs "Successfully created init admin user" + "Server starting".

Open `http://server.tailnet.ts.net:9120`, log in as `admin`, and confirm the **`Local`**
server shows connected (Periphery driving the prod rootless daemon).

**Wiring for CD (Phase 15):** in Komodo, log into the Forgejo registry (the `komodo-registry-read`
token, §6.5) and register the `komodo-git-read` token as the Git provider. The prod stacks are not
defined by hand: a **ResourceSync** reconciles them from `infrastructure-as-code/komodo/stacks.toml`
(`branch = main`) — `prod-auth`, `prod-mc-service`, `prod-mcm-bff`, `prod-movie-assistant`,
`prod-audit`, `prod-observability`, `prod-vault`, `prod-dev-usage` (feature 105, the Claude Code usage
store; its one-time steps are in [dev-usage.md](dev-usage.md)). Note the sync's **"Execute Sync" webhook** URL; it
is the Forgejo Actions variable `KOMODO_WEBHOOK_URL`.

> **Komodo's webhook is a git-style redeploy, not a digest body.** It validates the branch in a
> GitHub-shaped payload + `X-Hub-Signature-256` (HMAC with the **global** `KOMODO_WEBHOOK_SECRET`
> already in `compose.env` — that value is the CI `KOMODO_WEBHOOK_AUTH`), then redeploys the
> branch's compose. It will **not** consume a posted image digest. So promote by digest through
> **git**: CI resolves the immutable `…@sha256:` digest, writes it to a tracked env var
> (`MCM_BFF_DIGEST` in the committed `infrastructure-as-code/docker/bff/.env.deploy`, separate from
> gitignored `.env.prod`), pushes, then fires the signed webhook. There is no rollback endpoint —
> rollback = redeploy the prior digest: on a failed health probe `cd-deploy` reverts the promotion
> commit and re-fires the webhook (`scripts/cd/rollback.sh`). Known bug: Stack env vars set in the
> **UI** aren't always injected on webhook deploys (#1209), which is the other reason to carry the
> digest in git.

> **Operational gotcha — `systemctl --user restart docker` bounces every rootless container.**
> A daemon restart (e.g. to apply an `insecure-registries` change) restarts all containers on
> that daemon at once and can leave some in `Exited (128)` if a `docker compose` command races
> the daemon bringing them back. Let the daemon settle (~15s) before running compose; recover a
> stuck container with `docker rm -f <name>` (volumes are untouched) then `… up -d`.

---

## Phase 10 — Public ingress, TLS & DNS

Goal: reach production from the Android app **outside the LAN**, with real TLS, on your `${BASE_DOMAIN}` domain, despite having **no static IP** (and possibly CGNAT). Pick one ingress model.

> **Confirmed model (Phase 11 Work Order):** **direct edge-TLS** — Cloudflare terminates TLS at the
> edge and `cloudflared` dials the containers over plain HTTP on the shared external `edge-network`,
> **no Caddy** (cloudflared → `keycloak-service:8080` / `mcm-bff-service:3000` by name). That is 10.A below.
> 10.C (Caddy) is the **optional alternative** if you'd rather own certs internally — don't run both
> cert owners (see the note at the end of 10.C). Whichever you pick, attach `cloudflared` and the two
> public services to `edge-network` (`docker network create edge-network`).

### 10.A Cloudflare Tunnel (recommended for public / multi-user access)

No port-forwarding, CGNAT-proof, real auto-renewing certs, DDoS protection. `cloudflared` runs on the **prod** daemon and dials out to Cloudflare's edge.

1. Move `${BASE_DOMAIN}`'s DNS to Cloudflare (free plan). No A record will point at your home IP.
2. Create a tunnel and route hostnames to internal services:

```yaml
# /home/prod/cloudflared/compose.yaml
services:
  cloudflared:
    image: cloudflare/cloudflared:latest
    restart: always
    command: tunnel run
    environment:
      - TUNNEL_TOKEN=CHANGE_ME_TUNNEL_TOKEN   # from Cloudflare Zero Trust dashboard
    networks:
      - edge-network            # shared external net so cloudflared resolves the services by name
networks:
  edge-network:
    external: true              # docker network create edge-network
```

3. In the Cloudflare Zero Trust dashboard, map public hostnames **directly to the services** over
   `edge-network` (the confirmed direct edge-TLS model):
   - `mcm.${BASE_DOMAIN}`  → `http://mcm-bff-service:3000` (BFF)
   - `auth.${BASE_DOMAIN}` → `http://keycloak-service:8080` (Keycloak)
   (If you instead chose the optional 10.C Caddy path, point both at `http://caddy:80`.)
4. **Expose only `mcm.` and `auth.`** Everything else (Forgejo, Komodo, Grafana, Cockpit, the entire CI daemon) stays private — reachable only over Tailscale or behind **Cloudflare Access** (email/SSO gate).

> CopilotKit uses WebSocket/SSE — Cloudflare passes both; no extra config needed.

### 10.B Tailscale only (recommended if the app is just for you / trusted users)

Install the **Tailscale app on the Android device**; production is reachable over the tailnet from anywhere with **zero public attack surface**. Use `tailscale cert` for TLS on the `*.ts.net` name, or front with Caddy (10.C). Simpler and more private than a public tunnel, but every user needs Tailscale installed. (Tailscale *Funnel* can publish publicly but is HTTPS-only and bandwidth-limited — prefer Cloudflare Tunnel for genuine public hosting.)

### 10.C Reverse proxy + TLS (use with either of the above, or standalone)

Run **one** reverse proxy as the sole ingress on the prod daemon; it terminates TLS and routes by hostname. Caddy with the **Cloudflare DNS-01 challenge** issues Let's Encrypt certs with no inbound port 80 (works behind CGNAT and for internal/tailnet access too).

```caddyfile
# /home/prod/caddy/Caddyfile  (needs the cloudflare DNS plugin build)
{
  acme_dns cloudflare {env.CF_API_TOKEN}
}
mcm.${BASE_DOMAIN} {
  reverse_proxy mcm-bff-service:3000
}
auth.${BASE_DOMAIN} {
  reverse_proxy keycloak-service:8080
}
```

Keep databases, agent-gateway, MCP servers on internal Docker networks with **no published ports**. Internal service-to-service traffic stays plain HTTP on the Docker network; only ingress needs TLS.

> If Cloudflare Tunnel terminates TLS at the edge, Caddy can serve plain HTTP internally and you skip the DNS-01 cert. Choose one place to own certs, not both.

---

## Phase 11 — Keycloak & BFF production config for the public hostname

**This is the step that makes external mobile login actually work.** Because the APK bakes the BFF URL at build time and auth is OAuth, the public origin must be wired through Keycloak and the BFF — otherwise the login redirect loops or JWT validation fails. Shipped as **config-as-code in `jumbleknot/mcm`, deployed through Komodo** — not hand-run compose on prod.

### 11.A Keycloak prod — `auth.${BASE_DOMAIN}` (DONE 2026-06-28)

Keycloak `quay.io/keycloak/keycloak:26.5.5`, deployed as Komodo Stack **`prod-auth`** from `infrastructure-as-code/docker/keycloak/compose.prod.yaml`. What actually worked:

- **Komodo Stack in Git Repo mode.** Put the git config on the Stack itself (provider/account/repo/branch) — a separate Repo resource isn't needed. Run directory `infrastructure-as-code/docker/keycloak`, file `compose.prod.yaml`, Server `Local` (prod rootless daemon). Register the Forgejo PAT under **Settings → Providers → Git** for `server.tailnet.ts.net:3000` (repo is private) and add `"insecure-registries": ["server.tailnet.ts.net:3000"]` to the prod (and ci) rootless `~/.config/docker/daemon.json` for plain-HTTP image pulls.
- **Secrets via the Stack's Environment field, not files.** Komodo clones into its own run dir each deploy, so gitignored files (`.env.prod`) aren't present. Put `KC_DB_PASSWORD` (+ initial `KC_BOOTSTRAP_ADMIN_PASSWORD`) in the Stack **Environment** field (mask via Komodo secret variables) and set **Env File Path = `.env.prod`** so Komodo materializes them where `env_file: - .env.prod` expects. The Docker-secret file was dropped — DB password lives in `.env.prod` only, and Postgres reads `POSTGRES_PASSWORD: ${KC_DB_PASSWORD}`.
- **Hostname (v2 semantics).** `KC_HOSTNAME=https://auth.${BASE_DOMAIN}`, `KC_HOSTNAME_BACKCHANNEL_DYNAMIC=true`, `KC_HTTP_ENABLED=true`, `KC_PROXY_HEADERS=xforwarded`, `command: start`. Admin isolated to the tailnet: `KC_HOSTNAME_ADMIN=http://server.tailnet.ts.net:19099` (set in `.env.prod`), host port `"19099:8080"` bound `0.0.0.0` and kept tailnet-only by ufw default-deny — the prod-reserved 19000–19099 range (features 028/029, Phase 17). Until then it was `:8099`, bound to the tailscale IP only (`<ts-ip>:8099:8080`); 8099 collided with the CI `app-e2e` Keycloak's `127.0.0.1:8099`, and a tailnet-IP bind does not survive a reboot. Attach `keycloak-service` to **`edge-network`** so cloudflared resolves it by name.
- **Realm import.** The `grumpyrobot` realm is committed as `prod-realm.json` (carrying the `${BASE_DOMAIN}` placeholder), rendered at deploy to the gitignored `prod-realm.rendered.json` that `--import-realm` mounts (kept separate from the throwaway `ci-realm.json`; `PROD_REALM_FILE` points at the rendered file). Sanitize before committing: strip dev redirect URIs (`localhost:*`, `10.0.2.2`, the old `app.` host), real client secrets, dev SMTP, **all users**, and the embedded signing keys (`components."org.keycloak.keys.KeyProvider"` — so prod mints fresh keys).
  > **Gotcha — `${BASE_DOMAIN}` is rendered by hand right now** on the host: `sed 's|${BASE_DOMAIN}|<domain>|g' prod-realm.json > prod-realm.rendered.json` (sed, not envsubst — it touches ONLY the literal `${BASE_DOMAIN}` and leaves Keycloak's `${role_*}`/`${client_*}` i18n placeholders intact).
  > **Gotcha — removing a client means removing ALL its references.** Dropping a client from the export (e.g. the test-only `mcm-bff-test`) requires deleting its `roles.client[<id>]` entry (and any `scopeMappings`) too — not just the client object. A dangling reference makes `--import-realm` abort in production mode with `App doesn't exist in role definitions: <id>` and crash-loop `keycloak-service`.
- **Cloudflare route.** Add a published application on the `homelab-prod` tunnel: `auth.${BASE_DOMAIN}` → `http://keycloak-service:8080` (scheme **http**, container port **8080** — not the 19099 admin binding). This auto-creates the proxied CNAME. Verify end-to-end: `curl https://auth.${BASE_DOMAIN}/realms/grumpyrobot/.well-known/openid-configuration` → issuer `https://auth.${BASE_DOMAIN}/realms/grumpyrobot`.
  > **Gotcha — the admin console needs the public auth route reachable.** The console served on the tailnet still sends its OIDC + session-check ("3rd party check") iframe to `KC_HOSTNAME` (`auth.${BASE_DOMAIN}`). Until that route resolves, opening `http://homelab…:19099` fails with *"Timeout when waiting for 3rd party check iframe message."* If Chrome third-party-cookie blocking keeps it flaky after the route is up (console on http-tailnet, iframe on https-public), serve admin over HTTPS on the tailnet (`tailscale serve --bg http://localhost:19099`) and set `KC_HOSTNAME_ADMIN=https://server.tailnet.ts.net`.
- **Admin hardening.** `KC_BOOTSTRAP_ADMIN_*` is first-boot only. Log in once, create a named admin with **2FA**, and delete the bootstrap `admin` user. After that the bootstrap creds are **inert** (Keycloak only consults them when no admin exists) — but **keep them** in the committed compose + Komodo env: they're a managed secret (never in git), the `${…:?}` fail-fast form requires the value on every redeploy, and a **fresh DB deploy needs them to create the first admin** (removing the lines would lock you out of a rebuilt Keycloak). For extra hygiene, *rotate* the Komodo value to a fresh random string rather than removing the mechanism. SMTP stays stubbed (Mailpit removed) — wire a real provider before opening registration.

### 11.B BFF prod — `mcm.${BASE_DOMAIN}` (DONE — shipped in Phase 15)

The BFF is a CI-built image (`mcm-bff`), deployed by Komodo ResourceSync as stack **`prod-mcm-bff`** from `infrastructure-as-code/docker/bff/compose.prod.yaml`, pinned by the digest `cd-deploy` promotes into `bff/.env.deploy`. The prod container `mcm-bff-service` listens on **3000** with no published port (the dev `:8082` is a host port). What the bring-up required:

1. **Build the prod APK against the public host.** The production `build-apk.mjs` run must bake `mcm.${BASE_DOMAIN}` (HTTPS) as the BFF URL — not an IP, not `:8082`.
2. **BFF config.** Set the BFF `ROOT_URL`/issuer to the public `auth.` origin, and the session-cookie domain to `mcm.${BASE_DOMAIN}` with `Secure`+`HttpOnly`. CORS allows the app origin only. Wire the Redis session store; attach to `edge-network` (cloudflared reaches `mcm-bff-service:3000` by name); no public port mapping.
3. **Client redirect URIs.** On the `movie-collection-manager` client, the production **valid redirect URIs** must be the six listed in `infrastructure-as-code/docker/keycloak/prod-realm.json`, which a guard keeps equal to what `/bff-api/auth/init` registers. That route cannot add them in production, because the service account deliberately has no `manage-clients`. An address left out is refused with `Invalid parameter: redirect_uri`: without the mobile entry, on-device login fails after the browser redirect, and without `/bff-api/account/delete`, account deletion never reaches sign-in. The service account needs `view-users`, `view-clients` and `manage-users` ([why](../../infrastructure-as-code/docker/keycloak/README.md)).
4. **Cloudflare route.** Add the second published application: `mcm.${BASE_DOMAIN}` → `http://mcm-bff-service:3000`. These two (`auth.` + `mcm.`) are the **only** public hostnames; everything else stays tailnet / Cloudflare Access.
5. **Off-network device login test**, then **re-export the final realm** and park client secrets as masked **Komodo Variables** ([ADR-0001](../decisions/ADR-0001-prod-secrets-management.md)), never git.

---

## Phase 12 — Extended hardening

Beyond Phases 2–5. Status as of the 2026-07-05 hardening pass:

- ✅ **Public SSH closed.** With Tailscale (`--ssh`), the ufw `OpenSSH` rule is removed (v4+v6); only `tailscale0 ALLOW IN` remains, so administration is tailnet-only and the sole public inbound path is the Cloudflare tunnel.
- ✅ **Gate admin UIs.** Forgejo, Komodo, Grafana, Cockpit → tailnet-only (or behind **Cloudflare Access**). Never expose Keycloak admin or **any** CI-daemon service publicly — only `mcm.` and `auth.` face the internet.
- ✅ **2FA** on Forgejo + Cloudflare + Komodo (Komodo has native TOTP/passkey since v2.0.0).
- ✅ **CrowdSec's goal, met at the edge.** CrowdSec (modern fail2ban with shared blocklists) would need a reverse proxy's access log to auto-ban scanners on the public hostnames; with no reverse proxy (direct edge-TLS, 10.C skipped) there's no access log to parse, so protection lives where the traffic actually enters: Cloudflare free **Managed Ruleset** (auto-on), **Bot Fight Mode**, and one per-IP **rate-limit rule** (URI-Path `*`, ~300 req/10s → block 1 min; note the free plan's rate-limit builder can't match the Hostname field). Plus **Keycloak realm brute-force detection** for credential-stuffing on the IdP itself.
- ✅ **Image hygiene.** Pin images by digest; **Trivy** scans images in CI (an un-allowlisted fixable CRITICAL blocks the push); **Renovate** (Forgejo-compatible) keeps base images patched — `.forgejo/workflows/renovate.yml` + `renovate.json`, authenticating as its own restricted account `mcm-renovate`, whose four-scope token is the `RENOVATE_TOKEN` secret (Phase 17; its own account since feature 118, [renovate.md](renovate.md)), never the owner's.
- ✅ **NTP** confirmed (systemd-timesyncd; chrony optional). Keep the clock tight — JWT `exp`/`nbf` validation breaks on clock skew.
- ✅ **Performance isolation** via host cgroup caps on the CI user slice: `systemctl set-property user-<ci-uid>.slice CPUQuota=1000% MemoryHigh=24G MemoryMax=30G CPUWeight=50 IOWeight=50`, and `user-<ci-containers-uid>.slice CPUQuota=400% MemoryHigh=8G MemoryMax=10G CPUWeight=50 IOWeight=50` (the container-job runner, §7.6), and `user-<prod-uid>.slice CPUWeight=200 IOWeight=200` so prod wins under contention — a runaway build (especially the KVM Android emulator) can't starve prod. (Rootless daemons isolate *security*; cgroup limits isolate *performance*.)
- ✅ **UPS + NUT** — Phase 14.
- **Secrets in Komodo Variables, not Vault.** Prod secrets are masked **Komodo Variables** (`[[NAME]]` in `infrastructure-as-code/komodo/stacks.toml`), materialized into each stack's gitignored `.env.prod` at deploy — the sanctioned mechanism per [ADR-0001](../decisions/ADR-0001-prod-secrets-management.md); the `prod-vault` stack stays deployed **dormant** and agent-layer-scoped only. CI secrets live in Forgejo Actions secrets. No clear-text secret reaches git — EVER (features 021/022/023): tracked-compose credentials are fail-fast `${VAR:?}` refs (no inline literal, no `:-literal` default), real dev values minted by `node scripts/gen-dev-secrets.mjs` into gitignored `stacks/*.env`, and the rule extends to scripts/tests/docs (read env, skip-if-unset). Two jobs of `.forgejo/workflows/guardrails.yml` enforce it on every push/PR: `naming` (`check-no-inline-secrets.mjs`) and `secret-scan` (`secret-scan.mjs`, whole tree) — ported from the GitHub-era `naming-gate.yml` / `secret-scan.yml`.
- ⚠️ **Deferred (accepted risk) — docker-socket-proxy.** Komodo (and anything mounting `docker.sock`) effectively has root over that daemon; a **docker-socket-proxy** (Tecnativa) allowing only the API calls it needs would narrow that. Deferred because Komodo is tailnet-only + registration-disabled, and Periphery needs broad write access anyway. Never mount the prod socket into an internet-exposed container.
- ⚠️ **Deferred (accepted risk) — Vault** as the secrets store: secrets are already out-of-git, masked Komodo Variables, behind 2FA-tailnet Komodo, in encrypted restore-verified backups — deemed adequate for single-tenant; Vault's unseal-on-reboot burden isn't worth the marginal gain.

---

## Phase 13 — Monitoring & alerting (prod daemon)

The architecture's `otel-lgtm` (Grafana/Prometheus/Loki/Tempo), LangFuse, and OpenSearch are agent-layer/Control-Tower and profile-gated; `otel-lgtm` already runs for app/agent telemetry. On top of it sits a lean **infra** monitoring set, deployed 2026-07-05 — all on the prod rootless daemon as standalone composes (`/home/prod/{uptime-kuma,dozzle,beszel}/compose.yaml`), published on `0.0.0.0` and kept tailnet-only by ufw (a `<ts-ip>:port` bind does not survive a reboot — Phase 17):

- **Uptime Kuma** (`:3011`) — black-box HTTP-keyword probes of the public BFF health path (`ok`) and the Keycloak well-known (`issuer`); **Gmail app-password SMTP** alerts. This is the pager — the one that actually tells you (Telegram/Discord/email) when the public app or `/health` goes down. (Port 3011 because the `otel-lgtm` Grafana held the host's 3002 at the time; Grafana is now on **19002** — see the appendix.)
- **Beszel** hub + agent (`:8090`) — host + container metrics + built-in threshold alerting, chosen over the planned node-exporter (host CPU/RAM/disk/temp) / cAdvisor (per-container usage) / Prometheus / Grafana assembly: rootless-friendly and lighter. Hub↔agent communicate over a shared **unix socket** (`/beszel_socket/beszel.sock`), so there's no host-networking friction under rootless.
- **Dozzle** (`:8081`) — real-time per-container log viewer for quick triage.
- **Disk SMART → host-level `smartd`, NOT a container.** SMART health on the single NVMe matters most (your biggest hardware SPOF), but raw NVMe SMART needs root device access that rootless containers can't get, so Scrutiny doesn't fit. Instead `smartmontools` runs on the **host** with `msmtp-mta` + `bsd-mailx` routing failure alerts through Gmail (`DEVICESCAN -a -m <you> -M exec /usr/share/smartmontools/smartd-runner`). Enable the unit as `smartmontools.service` (Ubuntu ships `smartd.service` only as a linked alias, which `systemctl enable` refuses).

---

## Phase 14 — Backups, disaster recovery & UPS

**The most important phase — one 1 TB SSD is a single point of failure.**

> **Not the same thing as the in-app backups.** This phase is the **operator's host-level disaster
> recovery**: a restic snapshot of every service's data (Forgejo, Komodo, Keycloak, agent-db, the
> Claude Code usage store and both Mongos) to a remote the operator controls. Feature 073's **per-user collection backups**
> ([backups.md](backups.md)) are an application feature: each user exports their own collections to
> S3-compatible or WebDAV storage *they* own, scheduled by the BFF and restorable only as new
> collections. Neither replaces the other — a user's own backup does not protect the host, and the
> host snapshot cannot be restored per user.

- **Backups (restic or Borg), scheduled + encrypted + offsite (3-2-1):**
  - `mongodump` the replica set; `pg_dump` each Postgres (Forgejo, Keycloak, agent-db, dev-usage, Komodo).
  - Snapshot Forgejo's data (repos, DB, config; the registry is rebuildable and excluded, see As-built below), Komodo config, and the **prod Keycloak realm export**.
  - Push at least one copy offsite (Backblaze B2 / S3 — cheap).
  - **Test restores on a schedule** — a backup you haven't restored isn't a backup.
- **UPS + NUT.** A small UPS with **NUT** triggers a clean shutdown on power loss (prevents Mongo/Postgres corruption) and pairs with the BIOS "always on" so the box self-recovers.
- **Retention/disk-fill guards.** Set Loki/OpenSearch retention and a scheduled `docker image prune` on the CI daemon, or Android builds + image layers will fill the SSD.

> **As-built — the source of truth is [`infrastructure-as-code/backup/`](../../infrastructure-as-code/backup/)** (moved into the repository by spec 084 on 2026-10-27; before that it lived only on the host). Install, update and verify it with that directory's [README](../../infrastructure-as-code/backup/README.md). The operator's one-line check that the host runs what the repo says is `cd ~ && sha256sum -c <checkout>/infrastructure-as-code/backup/INSTALLED.sha256`.
>
> **Backups.** `restic` → rclone remote (`rclone:nas:homelab/restic`), run by `~/backup/backup.sh` from the `prod`-user `homelab-backup.timer` (nightly 03:30, `Persistent=true`). A whole run takes about 65 s (2026-10-29), against 8–10 min with the old `forgejo dump` (2026-10-22..26).
> - **Staging is on disk**, in `~/backup/stage.XXXXXX`, removed on exit. `/tmp` on this host is a 29 G **tmpfs** (RAM): the forge dump outgrew it, which started the outage below. The script refuses tmpfs staging, and `backup.sh --check-staging` shows the filesystem without backing anything up.
> - **Dumps.** Each runs through `run_dump`. A failure leaves a `DUMP-FAILED-<name>` marker, **the remaining dumps and the upload still run**, and the run exits 1.
>
>   | Dump | How | Format check | Minimum |
>   |---|---|---|---|
>   | `forge-db` | `docker exec forgejo-forgejo-db-1 … pg_dump -Fc` (custom format: dependency-ordered, restored with `pg_restore`) | starts with the `PGDMP` magic | 1 MiB |
>   | `forge-data` | `docker exec forgejo-forgejo-1 tar -cf - -C /data … gitea git`, **uncompressed**, with the eight `--exclude`s listed below | `tar -tf` must list `git/repositories/`, `gitea/conf/app.ini` and `gitea/jwt/` | 10 MiB |
>   | `komodo` | `pg_dumpall --globals-only` (roles), then `pg_dump --exclude-table-data=cron.job_run_details` for each database `psql` lists (only `postgres` on 2026-10-28). Credentials come from `~/komodo/compose.env`; the password reaches `docker exec` by name, never in argv | ends `-- PostgreSQL database dump complete` | 1 MiB; **maximum 500 MB**, above which it alerts `komodo-oversize` and still uploads |
>   | `keycloak` | `docker exec … pg_dump` over the container socket | ends `-- PostgreSQL database dump complete` | 50 KiB |
>   | `agent-db` | the same | the same | **1 byte** — `agent_db` has no tables by design (the gateway checkpoints in memory) |
>   | `dev-usage` | `docker exec dev-usage-postgres … pg_dump -Fc` (feature 105: the Claude Code usage store; restore in [dev-usage.md](dev-usage.md) §7) | starts with the `PGDMP` magic | 1 KiB — an empty schema already dumps to more |
>   | `mc-service-mongo` | `docker exec … mongodump --archive --gzip`, URI read live from the app container | `gzip -t` | 100 KiB |
>   | `bff-mongo` | the same | `gzip -t` | 1 KiB |
>   | `release-apks` | every file of every `mcm-app-android` version, read from the forge's generic-package API with `~/backup/forge-package-token` (mode 600, **`read:package` only**), as an uncompressed tar of `release-apks/<version>/<file>` | `tar -tf` | 10 MiB |
>
> - **`dump-manifest.tsv`** (name, file, bytes, minimum, maximum, format, previous bytes, verdict) is written into the staging dir, so it travels **inside** the snapshot. A copy becomes `~/backup/state/last-good.tsv` after a fully good run.
> - **Shrink check.** A dump under **50 %** of its size in the last good run raises a `shrink` alert naming both sizes; the snapshot is still uploaded. When a shrink is expected (data deliberately deleted, a new exclusion), acknowledge it **before** the next run with `~/backup/backup.sh --ack-shrink <dump>`. An acknowledgement covers one run, and the threshold is never raised instead.
> - **Config directories, not data:** the `restic backup` line also takes `$HOME/forgejo`, `$HOME/komodo`, `$HOME/rustfs` and `$HOME/nx-cache` — compose files and `.env`s, about 120 M in total (measured 2026-10-27), enough to stand each service back up.
> - **What the forge backup keeps and excludes (spec 084 R7), and what a restore loses.** Every directory under `/data` is classified; `forge-data`'s `--exclude` set is pinned by `scripts/__tests__/backup-script.test.mjs`, so adding a path is a deliberate decision.
>
>   | Path under `/data` | Size (2026-10-26) | | What a restore loses |
>   |---|---|---|---|
>   | `gitea/actions_artifacts` | 21.8 G | **excluded** | CI diagnostic uploads (they expire in 14 days anyway, FR-019c). Release APKs are kept separately, as `release-apks`. |
>   | `gitea/packages` | 109.1 G | **excluded** | The six app images and the dev-container image, rebuilt from git by `cd-deploy` and `devcontainer-image`. After a restore, re-run `cd-deploy` (deploy=false) once, then redeploy. Rollback to a digest older than the restore is not available until it has been rebuilt. |
>   | `gitea/repo-archive` | — | **excluded** | Nothing: the forge regenerates archives on demand. |
>   | `gitea/indexers`, `gitea/queues` | ≈ 15 M with sessions | **excluded** | Nothing lasting: rebuilt on start (code search re-indexes). |
>   | `gitea/tmp`, `gitea/log`, `gitea/sessions` | small | **excluded** | Scratch, the forge's own log files, and web sessions (users sign in again). |
>   | `git/repositories` | 138 M | kept | — the source of truth. |
>   | `gitea/actions_log` | 447 M | kept | — run history in the UI; immutable once written, so it de-duplicates after the first night. |
>   | `gitea/jwt`, `gitea/actions_id_token` | small | kept | — signing keys: without them every issued token and the Actions OIDC identity change. |
>   | `gitea/conf`, `home`, `f3`, `avatars`, `repo-avatars`, `attachments`, `git/lfs` | small | kept | — needed to restore. |
>
>   The forge database's Actions tables (652 MB) stay in `forge-db`: they shrink as artifacts expire, and a restore needs run and job rows for the UI to stay consistent. The repositories are copied while the forge is live, so a push mid-copy can leave a ref ahead of its objects in the archive; `git fsck` reports it on restore. This is the same exposure `forgejo dump` had.
>   - Also not backed up: langfuse / unleash / audit-opensearch (telemetry), redis caches, the RustFS nx-cache store's **data volume** — all rebuildable.
> - **Why uncompressed.** restic chunks content-defined and compresses on its own (repository v2, restic 0.18.1). A gzip stream changes after its first changed byte, so the old `forgejo dump --type tar.gz` de-duplicated nothing: **19.8–21.1 GiB added every night**. An uncompressed tar of mostly-unchanged files adds roughly the day's real change.
> - **Komodo's scheduler history.** pg_cron logs every job run into `cron.job_run_details`, and nothing purged it (11.9 M rows, 2,147 MB on 2026-10-27; ~89,000 rows a day from DocumentDB's own jobs, two of which run every 2 s). The dump excludes the table's rows, and [`komodo-cron-retention.sql`](../../infrastructure-as-code/backup/komodo-cron-retention.sql) installs an hourly pg_cron job, `purge-cron-run-history`, that deletes runs older than 3 days. The table is a vendored extension's bookkeeping, not a service or audit log, so neither log-retention minimum applies (operator decision, 2026-10-27).
> - **Size, before and after (FR-017, SC-008).** Before: the last old-format run (the induced run of 2026-10-27, 3 min 27 s, peak memory 10.4 GB). After: the first night after install (2026-10-29, T034). The per-night figure is the second and third nights' (2026-10-30/31, T035), because the first had nothing in the new formats to de-duplicate against.
>
>   | Component | Before (bytes) | After (bytes, 2026-10-29) |
>   |---|---|---|
>   | forge (`forgejo dump`, tar.gz) → `forge-db` + `forge-data` | 22,495,835,451 | **774,210,710** (188,797,590 + 585,413,120) |
>   | `komodo` | 2,069,604,185 | **84,853,276** |
>   | `keycloak` | 381,023 | 381,023 |
>   | `agent-db` | 670 | 670 |
>   | `mc-service-mongo` | 813,102 | 813,102 |
>   | `bff-mongo` | 3,022 | 3,092 |
>   | `release-apks` | — (not backed up) | 639,047,680 (5 versions) |
>   | `cron.job_run_details` in Komodo's database | 2,147 MB (2,180 MB, 12,083,559 rows, on 2026-10-29 before the purge) | **46 MB**, 267,135 rows. The one-off `DELETE` took 8.9 s and `VACUUM FULL` 1.7 s. Steady state (2026-10-31): **58 MB**, 269,749 rows spanning 3 days 45 min, since the hourly purge frees space that new runs reuse |
>   | `Added to the repository` per night | 19.8–21.1 GiB | first night 937.5 MiB (793.9 MiB stored); then **389.6 MiB** (339.2 stored) and **412.1 MiB** (326.4 stored) on 2026-10-30/31, against a 2 GiB target. Most of it is `forge-db`: `pg_dump -Fc` compresses, so it barely de-duplicates between nights |
>
>   **To measure again**, in a prod session: the dump sizes and verdicts are in each night's journal, and the forge's and Komodo's sources can be sized directly:
>   ```bash
>   journalctl --user -u homelab-backup --since yesterday --no-pager | grep -E ' [a-z-]+: [0-9]+ bytes, |Added to the repository'
>   docker exec forgejo-forgejo-1 sh -c 'du -sh /data/gitea/* /data/git/*' 2>&1 | sort -h | tail -8
>   KU=$(grep -E '^KOMODO_DATABASE_USERNAME=' ~/komodo/compose.env | cut -d= -f2-)
>   export PGPASSWORD=$(grep -E '^KOMODO_DATABASE_PASSWORD=' ~/komodo/compose.env | cut -d= -f2-); echo "password length: ${#PGPASSWORD}"
>   docker exec -e PGPASSWORD komodo-postgres-1 psql -U "$KU" -d postgres -Atc "select pg_size_pretty(pg_total_relation_size('cron.job_run_details')), count(*), min(end_time) from cron.job_run_details"
>   unset PGPASSWORD
>   ```
>   Expected: one `<dump>: <bytes> bytes, <verdict>` line per dump, the largest `/data` directories, and the table's size, row count and oldest run (within 3 days once the purge job runs).
> - **Retention:** `restic forget --prune --tag homelab --group-by host,tags --keep-daily 7 --keep-weekly 4 --keep-monthly 6`. **Group by tag, never by path:** the staging dir's name is random, so restic's default `host,paths` grouping put every snapshot in a group of one and pruned nothing (41 snapshots on 2026-10-22, 11 after the fix).
> - ⚠️ **Gotcha that bit us (2026-07):** the *original* `backup.sh` dumped only Forgejo + Komodo + the object-store/nx-cache **dirs** — it did **not** dump the app databases. A reboot corrupted Forgejo's Postgres and Forgejo happened to be the only thing with a real backup. **Whenever a stateful service is added, add its dump to `backup.sh`** — with a minimum and a format check.
>
> **Alerting (spec 084).** Every backup problem lands on **one** backlog item, titled `Prod backup: failed or stale` (`type/bug`, `priority/p1`). It is opened the first time; every later event comments on it, and only a human closes it.
> - **A failed run** exits 1, and `OnFailure=homelab-backup-alert@%n.service` runs `backup-alert.sh failed homelab-backup.service`, attaching the journal tail with credentials redacted.
> - **A hung run** hits `TimeoutStartSec=2h`, which systemd treats as a failure; it is reported as `hung`.
> - **A run that never happens**, or an upload that silently did nothing, fires no `OnFailure`. `homelab-backup-staleness.timer` (every 6 h, `Persistent=true`) runs `backup-staleness.sh`. It reads the newest `homelab` snapshot **from the repository itself** and alerts `stale` past **36 h**, or `staleness-unreadable` if it cannot tell. "Could not tell" is never "fresh".
> - **A fully good run** comments `recovered` on the open item, if there is one.
> - The alert needs `~/backup/forge-issue-token` (mode 600, an **issues-only** token for this host alone) and `MCM_FORGE_URL` in `~/backup/alert.env`. An undeliverable alert exits 3 (not configured) or 4 (forge API failed) and says `alert NOT delivered` in the journal. The staleness check is the independent second path.
> - **Accepted gap:** if the whole host, or the `prod` user's systemd manager, is down, both timers stop. That also stops the forge, the app and CI, so it is not silent.
>
> **Case study — the backup failed every night for ~3 months (2026-07-27 → 2026-10-22).** Dumps were staged in a temp dir on the RAM-backed `/tmp`. The forge dump, then still including the 100 G+ registry, outgrew it (`write /dev/stdout: no space left on device`). The forge dump was the **only** step with no fallback, so under `set -e` it took every database dump and the off-site upload down with it. Every night the journal recorded `Failed with result 'exit-code'`, and nothing read it. The last good snapshot was 2026-07-26 03:31; the failure was found by chance on 2026-10-22. On 2026-10-22/23 the host was fixed (on-disk staging, registry and archives skipped, tag-grouped retention). Spec 084 then brought the script into the repository and added what would have caught it on night one: per-dump isolation, format, minimum and shrink checks, the `OnFailure` alert, the hang timeout and the independent staleness check.
>
> **Restore the forge (the format since spec 084 US4).** *Proven by the restore drill of 2026-10-31 (FR-006); the drill log below records each run.* In a prod session, with the same three exports `backup.sh` sets (`DOCKER_HOST`, `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE`):
> 1. Find the two dumps: `restic ls --tag homelab latest | grep -E '/(forge-db\.dump|forge-data\.tar)$'`.
> 2. Stop the forge (not its database): `docker compose -p forgejo -f ~/forgejo/compose.yaml stop forgejo`.
> 3. Database: `restic dump --tag homelab latest <path>/forge-db.dump | docker exec -i forgejo-forgejo-db-1 sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner'`. The custom format is dependency-ordered, so one pass suffices (unlike the old xorm SQL below).
> 4. Data: `restic dump --tag homelab latest <path>/forge-data.tar | docker run --rm -i -v forgejo_forgejo-data:/data alpine tar -xf - -C /data`.
> 5. Start the forge: `docker compose -p forgejo -f ~/forgejo/compose.yaml start forgejo`. It rebuilds the indexes and queues on start (code search re-indexes), users sign in again, and CI artifacts from before the restore show as missing.
>
> **Restore drill (spec 084 FR-006). Run it after any change to what the backup carries, and at least quarterly.** It restores the three dumps that matter most into scratch containers and a scratch directory, and checks each one. It never touches a live service: the scratch containers run with `--network none`, and every block reads the live containers only to copy their image or count their rows. Run it in a prod session, **not between 03:00 and 04:00**: restic's `forget --prune` needs an exclusive lock, so a drill still reading at 03:30 fails that night's run (loudly, through the alert). It needs about 2 GB free under `~/backup` and downloads about 1.5 GB from the NAS. Each block sets its own variables, so a new shell is fine.
>
> 1. Pick the newest snapshot and find the three dumps in it. Expected: the free space, then `<short id> <time>`, then three paths under the same `stage.XXXXXX`.
>    ```bash
>    export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock RESTIC_REPOSITORY=rclone:nas:homelab/restic RESTIC_PASSWORD_FILE=$HOME/.config/restic-password
>    D=~/backup/restore-drill; mkdir -p "$D"; df -h "$D" | tail -1
>    restic snapshots --tag homelab --json | python3 -c 'import json,sys; s=max(json.load(sys.stdin), key=lambda x: x["time"]); print(s["short_id"], s["time"][:19])' | tee "$D/snapshot"
>    restic ls "$(cut -d' ' -f1 "$D/snapshot")" | grep -E '/stage\.[^/]+/(forge-db\.dump|forge-data\.tar|mc-service-mongo\.archive\.gz)$' | tee "$D/paths"
>    ```
>    (`--latest 1` is no help here: it picks the newest snapshot per path, and the staging dir's name is random.)
> 2. Start a scratch Postgres from the forge database's own image. The wait gives up after 2 minutes, and if the container exits it prints the container's log. It checks over TCP because the image's first-boot server listens only on the socket and then restarts. Expected: `image …`, then `127.0.0.1:5432 - accepting connections`.
>    ```bash
>    export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
>    IMG=$(docker inspect -f '{{.Config.Image}}' forgejo-forgejo-db-1); echo "image $IMG"
>    docker run -d --name drill-pg --network none -e POSTGRES_HOST_AUTH_METHOD=trust "$IMG" >/dev/null
>    for i in $(seq 60); do docker exec drill-pg pg_isready -h 127.0.0.1 -U postgres -q 2>/dev/null && break; [ "$(docker inspect -f '{{.State.Running}}' drill-pg)" = true ] || { docker logs --tail 20 drill-pg; break; }; sleep 2; done; docker exec drill-pg pg_isready -h 127.0.0.1 -U postgres
>    ```
> 3. Restore `forge-db`, then compare its counts with the live forge. Expected:
>    - `rc=0 0 secs=… errors=0`;
>    - two `repositories|users|action runs` lines. `restored` equals `live`, except where something was created since the snapshot (action runs almost always are).
>    ```bash
>    export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock RESTIC_REPOSITORY=rclone:nas:homelab/restic RESTIC_PASSWORD_FILE=$HOME/.config/restic-password
>    D=~/backup/restore-drill; SNAP=$(cut -d' ' -f1 "$D/snapshot"); P=$(grep '/forge-db\.dump$' "$D/paths")
>    docker exec drill-pg createdb -h 127.0.0.1 -U postgres forgejo
>    t=$SECONDS; restic dump "$SNAP" "$P" | docker exec -i drill-pg pg_restore -h 127.0.0.1 -U postgres -d forgejo --no-owner --no-acl 2> "$D/pg_restore.err"; echo "rc=${PIPESTATUS[*]} secs=$((SECONDS-t)) errors=$(grep -c . "$D/pg_restore.err")"; head -5 "$D/pg_restore.err"
>    Q='select (select count(*) from repository), (select count(*) from "user"), (select count(*) from action_run)'
>    echo "restored: $(docker exec drill-pg psql -h 127.0.0.1 -U postgres -d forgejo -Atc "$Q")"
>    echo "live:     $(docker exec forgejo-forgejo-db-1 sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$1"' sh "$Q")"
>    ```
> 4. Untar `forge-data`, then check every repository's history is complete. Expected:
>    - `rc=0 0 secs=…`;
>    - the three paths listed: `app.ini`, `jwt`, `mcm.git`;
>    - `fsck ok=<n> bad=0`, where `<n>` is the restored repository count plus any wikis.
>
>    A `FAILED` line names a repository whose refs point past its objects. That is a push during the copy (the R7 exposure); a run on the next night's snapshot tells it from damage.
>    ```bash
>    export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock RESTIC_REPOSITORY=rclone:nas:homelab/restic RESTIC_PASSWORD_FILE=$HOME/.config/restic-password
>    D=~/backup/restore-drill; SNAP=$(cut -d' ' -f1 "$D/snapshot"); P=$(grep '/forge-data\.tar$' "$D/paths"); F="$D/forge-data"; mkdir -p "$F"
>    t=$SECONDS; restic dump "$SNAP" "$P" | tar -xf - -C "$F"; echo "rc=${PIPESTATUS[*]} secs=$((SECONDS-t))"
>    ls -d "$F"/gitea/conf/app.ini "$F"/gitea/jwt "$F"/git/repositories/jumbleknot/mcm.git
>    ok=0; bad=0; t=$SECONDS; for r in $(find "$F/git/repositories" -mindepth 2 -maxdepth 2 -type d -name '*.git'); do if git -C "$r" fsck --connectivity-only --no-progress >/dev/null 2>>"$D/fsck.err"; then ok=$((ok+1)); else bad=$((bad+1)); echo "FSCK FAILED: ${r#"$F"/}"; fi; done; echo "fsck ok=$ok bad=$bad secs=$((SECONDS-t))"
>    ```
> 5. Start a scratch Mongo from mc-service's own image. The wait is bounded the same way as step 2. Expected: `image …`, then `1`.
>    ```bash
>    export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
>    IMG=$(docker inspect -f '{{.Config.Image}}' mc-service-store-mongo); echo "image $IMG"
>    docker run -d --name drill-mongo --network none "$IMG" >/dev/null
>    for i in $(seq 60); do [ "$(docker exec drill-mongo mongosh --quiet --eval 'db.runCommand({ping:1}).ok' 2>/dev/null)" = 1 ] && break; [ "$(docker inspect -f '{{.State.Running}}' drill-mongo)" = true ] || { docker logs --tail 20 drill-mongo; break; }; sleep 2; done; docker exec drill-mongo mongosh --quiet --eval 'db.runCommand({ping:1}).ok'
>    ```
> 6. Restore `mc-service-mongo`, then count. Expected:
>    - `rc=0 0 secs=…`;
>    - `… document(s) restored successfully. 0 document(s) failed to restore.`;
>    - one `<db>.<collection>: <documents>` line per collection, then `collections <n>` with `<n>` above 0.
>    ```bash
>    export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock RESTIC_REPOSITORY=rclone:nas:homelab/restic RESTIC_PASSWORD_FILE=$HOME/.config/restic-password
>    D=~/backup/restore-drill; SNAP=$(cut -d' ' -f1 "$D/snapshot"); P=$(grep '/mc-service-mongo\.archive\.gz$' "$D/paths")
>    t=$SECONDS; restic dump "$SNAP" "$P" | docker exec -i drill-mongo mongorestore --archive --gzip 2> "$D/mongorestore.err"; echo "rc=${PIPESTATUS[*]} secs=$((SECONDS-t))"; tail -1 "$D/mongorestore.err"
>    docker exec drill-mongo mongosh --quiet --eval 'let n = 0; db.adminCommand({listDatabases: 1}).databases.filter(d => !["admin", "local", "config"].includes(d.name)).forEach(d => { const s = db.getSiblingDB(d.name); s.getCollectionNames().forEach(c => { n++; print(d.name + "." + c + ": " + s.getCollection(c).countDocuments()); }); }); print("collections " + n)'
>    ```
> 7. Clean up, but only after the output above is recorded. Expected: no container names, `No such file or directory`, then `cleanup done`.
>    ```bash
>    export DOCKER_HOST=unix:///run/user/$(id -u)/docker.sock
>    docker rm -f drill-pg drill-mongo >/dev/null; rm -rf ~/backup/restore-drill
>    docker ps -a --filter name=drill- --format '{{.Names}}'; ls -d ~/backup/restore-drill 2>&1; echo "cleanup done"
>    ```
>
> **Drill log.** Add one row per drill. A drill passes when the forge database restores with no errors, `fsck` reports `bad=0`, and Mongo has more than 0 collections.
>
> | Date | Snapshot | forge-db: secs, repos/users | forge-data: secs, fsck ok/bad | mc-service-mongo: secs, collections | Result |
> |---|---|---|---|---|---|
> | 2026-10-31 | `443ebb58` (2026-10-31 03:30) | 14 s, 0 errors; 2 repos / 1 user, matching live (action runs 6,252 against 6,274 live, created since) | 23 s; fsck ok=2 bad=0 | 2 s, 2,315 documents, 0 failed; 2 collections (`mc_db.movie_collections` 2, `mc_db.movies` 2,313) | **pass** |
>
> **Restore (Forgejo Postgres from an old `forgejo dump` snapshot, before spec 084 US4 — proven 2026-07-05).** Only the PG volume was corrupt; repos/registry live on a separate, intact volume. Extract `forgejo-db.sql` from the `forgejo dump` archive in restic, reset the DB (`DROP SCHEMA public CASCADE; CREATE SCHEMA public;` on a fresh volume), then **load the SQL twice, ignoring errors** — the `forgejo dump` SQL is xorm-generated and **not dependency-ordered**, so pass 1 creates tables + data with some index/`setval`-before-table errors, and pass 2 fills the missing indexes/sequences while re-`INSERT`s bounce off primary keys (no duplicate data). Forgejo runs migrations on boot and self-heals.
>
> **Graceful shutdown (root-cause fix for the corruption).** On reboot the rootless containers were **SIGKILL'd** (the user-manager teardown races the container processes), so DBs never flushed. Fix: a per-user drain unit `~/.config/systemd/user/docker-drain.service` — `Type=oneshot`, `RemainAfterExit=yes`, `After=docker.service`, `BindsTo=docker.service`, with `ExecStop=/bin/sh -c 'cids=$(docker ps -q); [ -n "$cids" ] && docker stop -t 30 $cids'`. On shutdown it stops **before** `docker.service`, so every container gets a clean SIGTERM + flush while the daemon is still up. Keeps `live-restore=true` (daemon restarts still don't bounce containers). Enable through the user bus: `machinectl shell prod@ /usr/bin/systemctl --user enable --now docker-drain.service` (plain `sudo -iu prod systemctl --user` can't reach the bus).
>
> **UPS + NUT (APC Smart-UPS, USB).** `apt install nut`; `nut-scanner -U` auto-detects (driver **`usbhid-ups`**, `port=auto`). Standalone config: `MODE=standalone` in `nut.conf`; `[apcups] driver=usbhid-ups port=auto` in `ups.conf`; a monitor user `[upsmon] password=<gen> upsmon primary` in `upsd.users` (chmod **640 root:nut**); `MONITOR apcups@localhost 1 upsmon <pw> primary` + `SHUTDOWNCMD "/sbin/shutdown -h +0"` in `upsmon.conf`. **NUT 2.8.4 uses `nut-driver-enumerator`, not `nut-driver-enabler`** — after editing `ups.conf`, `systemctl restart nut-driver-enumerator.service`, then start `nut-driver.target nut-server.service nut-monitor.service`; verify `upsc apcups` → `ups.status: OL`. If the driver won't attach right after install, `udevadm control --reload-rules && udevadm trigger` re-applies USB perms to the already-plugged UPS. On low battery: `upsmon` → `shutdown -h` → the **drain unit** → clean flush (same path as a manual reboot). *(Optional future tuning: shut down after N minutes on battery rather than near-empty; have the UPS cut its own output so mains-return auto-power-cycles the box.)*

---

## Phase 15 — Wire the pipeline

> **✅ CD architecture — final hardened state (2026-07-03).** Phase 15 is complete; the pipeline below
> was hardened during bring-up. The current shape (authoritative — see also
> [openwiki/projects/ci-cd-pipeline.md](../../openwiki/projects/ci-cd-pipeline.md)):
>
> - **Trigger is event-driven, not polled.** `cd-deploy.yml` is **`workflow_dispatch`-only** (no `push`
>   trigger, no `ci-gate`). `app-ci.yml`'s **`trigger-cd`** job `needs:` its CI jobs and dispatches
>   `cd-deploy(deploy=true)` once green on `main`. (The original `ci-gate` polled commit statuses with an
>   80-min wall clock and timed out while `app-e2e` sat queued on the single kvm runner — ordering is now
>   a dependency edge.)
> - **Promote pushes to protected `main` via a whitelisted-user PAT.** The digest-by-git `[skip ci]`
>   promote uses **`secrets.CD_PUSH_TOKEN`** (token `actions-cd-push`, §6.5). The auto `GITHUB_TOKEN` is
>   not push-whitelisted → the pre-receive hook declines it. (Forgejo enforces required status checks on
>   **merges**, not on a whitelisted user's **direct push**.)
> - **Prod deploy = Komodo ResourceSync** (config-as-code from `infrastructure-as-code/komodo/stacks.toml`,
>   `branch = main`). `cd-deploy` fires the **single "Execute Sync" webhook** (`KOMODO_WEBHOOK_URL`) →
>   reconcile + redeploy every affected stack in `after` order. This replaced the per-stack redeploy
>   webhooks (which left mc-service/agents on stale images = drift).
> - **`app-e2e` is path-gated** (a `changes` dorny/paths-filter job) so Komodo/deploy-config-only changes
>   skip the ~23-min suite; `trigger-cd` tolerates a *skipped* app-e2e but blocks on a *failed* one.
> - Branch protection on `main`: required checks `guardrails*` + `app-ci*` (globs). Operator runbook +
>   Step A–E history (a completed historical log): [Phase-15-Operator-Checklist.md](Phase-15-Operator-Checklist.md).
>
> The subsections below (15.1–15.4) are what a rebuild of the pipeline needs: the CI realm, the jobs,
> the secrets, and the known first-run failure points.

### 15.1 Provision the Keycloak realm (unblocks the stack — PRD §4.3)

1. From your working local stack, export the realm with users + secrets:

```bash
# feature 020 unified the container_name to the role id; it's `keycloak-service` (not mcm-keycloak-service-1)
docker exec keycloak-service /opt/keycloak/bin/kc.sh \
  export --realm grumpyrobot --users realm_file --file /tmp/realm.json
```

2. Copy it out, sanitize anything you don't want committed, and commit as `infrastructure-as-code/docker/keycloak/ci-realm.json` (throwaway CI secrets are fine to commit; **not** prod secrets). The whole-tree `secret-scan` job of `guardrails.yml` will fail the build if a real credential is left in it.
3. Keycloak boots with `--import-realm` + a mount of it in the CI bring-up, and `app-e2e`'s "provision env" steps materialize the secrets (features 021/022/023): `node scripts/gen-dev-secrets.mjs` mints the gitignored per-stack `stacks/*.env` files (`auth.env` — incl. `KC_DB_PASSWORD`, the single source for both Postgres + Keycloak since feature 022 retired `keycloak_db_password.txt`/`.env.local`; `mcm.env`, plus `audit.env`/`observability.env` if those stacks run) from the committed `*.env.example` templates, and `node scripts/gen-ci-env.mjs` writes `frontend/mcm-app/.env.docker` from the Forgejo Actions secrets. Do **not** commit any of these generated files.

### 15.2 The E2E and APK jobs (ported from `android-e2e.yml`)

The GitHub-era `.github/workflows/android-e2e.yml` was ported in feature 023 and `.github/` no longer
exists. Its emulator + web E2E work is the **`app-e2e`** job of `.forgejo/workflows/app-ci.yml`; the
prod APK build is `cd-deploy.yml`'s **`prod-apk`** job (§6.7). What the port changed, and what still
holds for any job added later:

- `runs-on:` → this runner's labels: `ubuntu-latest` (a `node:22-bookworm` container — Phase 7) or
  `kvm` (host execution, `kvm:host`) for the emulator and Docker-image-building jobs.
- GitHub-marketplace `uses:` steps → `act_runner`-compatible equivalents (most `actions/checkout`,
  `actions/cache`, `setup-*` work; verify niche ones — e.g. `upload-artifact@v4`/`download-artifact@v4`
  fail with `GHESNotSupportedError`).
- Registry login/push → `server.tailnet.ts.net:3000/jumbleknot/...` with the `REGISTRY_TOKEN` secret.
- Prod redeploy is not a per-stack `curl -XPOST <komodo-stack-webhook>`: `cd-deploy` builds + pushes
  the images, promotes the digest by git, then fires the signed Komodo "Execute Sync" webhook (above).
- `app-ci` runs on `push` to `main` (merges) and on `pull_request` for feature branches.

### 15.3 Secrets

Set in **Forgejo → repo → Settings → Actions → Secrets** (one per consumer; names are not secret):
`E2E_TEST_USER`, `E2E_TEST_PASSWORD`, `REGISTRY_TOKEN` (`actions-ci-push`), `CD_PUSH_TOKEN`
(`actions-cd-push`), `REGISTRY_CLEANUP_TOKEN` (`registry-cleanup`), `KOMODO_WEBHOOK_AUTH`, `NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN`,
`KEYCLOAK_CLIENT_SECRET` / `KEYCLOAK_SERVICE_CLIENT_SECRET` / `AGENT_SUBJECT_TOKEN_CLIENT_SECRET`,
`COOKIE_SECRET`, `AGENT_CONFIG_ENC_KEY`, `TMDB_API_KEY`, `CI_DIGEST_TOKEN`, `RENOVATE_TOKEN` /
`RENOVATE_GITHUB_COM_TOKEN`, and the per-job Anthropic keys `ANTHROPIC_API_CI_E2E`,
`ANTHROPIC_API_CI_DAST`, `ANTHROPIC_API_CD_GOLDEN`, `ANTHROPIC_API_WIKI_MAINTAIN` (each job maps its
own to `ANTHROPIC_API_KEY` at the point of use) plus `FIREWORKS_API_WIKI_MAINTAIN`. Non-secret topology goes in Actions **variables**:
`REGISTRY`, `REGISTRY_USER`, `NS`, `BASE_DOMAIN`, `KOMODO_WEBHOOK_URL`,
`NX_SELF_HOSTED_REMOTE_CACHE_SERVER`, `MODEL_PROVIDER`. Prod-only secrets live in **Komodo**, not git.

### 15.4 First run + expected iteration

On a freshly built pipeline, open a PR and watch the run in Forgejo. Expect to clear the known
first-time failure points in order (each a few minutes apart): `assembleRelease` signing/bundle,
fixture-seeding via `global-setup` at `:8082`, then the first Maestro agent flow on the KVM emulator.
Once `main` is green, confirm `trigger-cd` dispatches `cd-deploy` (`deploy=true`) and Komodo
redeploys prod.

---

## Phase 16 — Verification checklist

> **Verified 2026-07-05** except where noted (`[~]` = partial/deferred, `[ ]` = open).

- [x] `kvm-ok` passes; `/dev/kvm` accessible; `ci` is in `kvm`. *(Nit: `/dev/kvm` is mode 666, not 660 — tighten via a udev rule if desired.)*
- [x] `sudo -iu ci docker info` and `sudo -iu prod docker info` both report **rootless**, distinct data roots (`/home/ci` vs `/home/prod`).
- [x] The rootful `docker.service` is **disabled** and inactive.
- [x] Firewall: **no** public inbound except the Cloudflare tunnel — SSH is tailnet-only (`ufw` shows only `tailscale0 ALLOW IN`); all UIs over Tailscale.
- [x] Forgejo reachable; repo pushed; **push-mirror to GitHub** sync confirmed.
- [x] `docker login server.tailnet.ts.net:3000` works from both daemons; images push/pull (exercised by every deploy).
- [x] Forgejo runner shows **Idle**; workflows run green.
- [x] Nx remote cache in use (env-driven; second run hits cache).
- [x] Keycloak imports the realm; the stack stands up; **web E2E** green in CI.
- [x] Android agent Maestro flows run on the KVM emulator and pass.
- [x] On green, images push and **Komodo (ResourceSync) redeploys prod**; the two daemons remain isolated.
- [x] `mcm.${BASE_DOMAIN}` and `auth.${BASE_DOMAIN}` resolve, serve valid TLS, and **only those two** are public. *(`curl -I` returns 405 on the BFF health path because HEAD is unsupported; a GET returns 200.)*
- [x] On-device Android login works **off-network** end to end.
- [~] Public SSH closed ✅ and admin UIs tailnet-only ✅; **Docker socket proxy — consciously deferred** (Komodo tailnet-only mitigates).
- [x] Uptime Kuma probes the public app + auth and pages your phone (Gmail) on failure.
- [x] A backup runs on schedule **and a test restore succeeds** ✅ (Phase 14 — including the app DBs); **UPS/NUT** ✅ (APC Smart-UPS + graceful-shutdown drain unit, 2026-07-05).

---

## Phase 17 — Reboot resilience & as-built fixes (2026-07-05)

A kernel-upgrade reboot on 2026-07-05 hard-killed the rootless containers and exposed several issues. Root causes + fixes below. The graceful-shutdown and backup fixes are in **Phase 14**; the items under "Repo / Komodo-side fixes" are **config-as-code** (features 028–030) so they persist across deploys, and [prod-reboot-resilience.md](prod-reboot-resilience.md) is the current reboot runbook.

### Fixed on the host

- **DB corruption on reboot** → the drain unit (Phase 14, *Graceful shutdown*).
- **App-DB backup gap** → `backup.sh` dumps every app DB (Phase 14, *Backups*).
- **Monitoring UIs unreachable after reboot (tailnet-IP bind race).** ROOT CAUSE: the rootless Docker daemon starts at boot **before `tailscaled`**, so rootlesskit never learns the tailnet IP and cannot bind published ports to it (`docker ps` shows the container `Up` but with an **empty Ports** column; `ss` shows nothing listening). `0.0.0.0` binds work — that's why Forgejo (`0.0.0.0:3000`) stayed reachable but every `<ts-ip>:port`-bound UI did not. A container restart does **not** fix it (the daemon's host-IP view is stale); only `0.0.0.0` or a full rootless-daemon restart. **Fixed** on the host by rebinding the three standalone monitoring composes (`/home/prod/{uptime-kuma,dozzle,beszel}/compose.yaml`) to `0.0.0.0` (ufw still keeps them tailnet-only). The durable, box-wide fix is under *Repo / Komodo-side fixes*.

### Reboot-recovery playbook (if a future reboot leaves services down)

- **Forgejo Postgres crash-loop** (`could not locate a valid checkpoint record`) = WAL corruption → restore from backup (Phase 14 restore procedure). The repos/registry volume is unaffected.
- **mc-service Mongo crash-loop** (`/tmp/mongo-keyfile: Permission denied`) — only on a container from before feature 028, whose entrypoint can't overwrite the `0400` replica-set keyfile left in the container's `/tmp` across a *restart* (the current entrypoint removes it first — *Repo / Komodo-side fixes* item 3). Fix = **recreate**, not restart: `docker rm -f mc-service mc-service-store-mongo` then Komodo redeploy.
- **Keycloak lost its `backend-network` attachment** → mc-service can't resolve `keycloak-service` for OIDC (`dns error … Try again`) → the app shows *"failed to load collections."* Fix = Komodo `prod-auth` redeploy (the compose declares the network — *Repo / Komodo-side fixes* item 4); in a pinch, `docker network connect backend-network keycloak-service` then `docker restart mc-service`.
- **Services that depend on Keycloak** (BFF / agents / mc-service) may crash-loop until Keycloak is healthy; they self-heal via their restart policy once it is.

### Repo / Komodo-side fixes

These live in the repo (config-as-code) or are applied by a Komodo redeploy, so they survive future deploys:

1. ✅ **Tailnet-IP bind survivability, box-wide** (feature 028, ports moved by feature 029). Every published prod port in `infrastructure-as-code/docker/*/compose.prod.yaml` binds `0.0.0.0` (plain `HOST:CONTAINER`, tailnet-only via ufw default-deny) and sits in the prod-reserved 19000–19099 range: Keycloak admin **19099** (was 8099), LangFuse **19030**, Grafana **19002**, and (feature 105) the usage store's PostgREST **19040**, which refuses any request without a Keycloak token. Ordering the rootless user manager after `tailscaled` is optional defense-in-depth only — see [prod-reboot-resilience.md](prod-reboot-resilience.md) Part 1.
2. ✅ **Grafana / otel-lgtm** — `infrastructure-as-code/docker/observability/compose.prod.yaml` binds `"19002:3000"` (Komodo `prod-observability`).
3. ✅ **mc-service Mongo keyfile idempotency** — `infrastructure-as-code/docker/mc-service/mongo-entrypoint.sh` runs `rm -f "$KEYFILE_PATH"` before writing the keyfile (feature 028), covered by `mongo-entrypoint.test.sh`.
4. ✅ **Keycloak `backend-network` durability** — the `prod-auth` compose declares `backend-network` (and `edge-network`) on `keycloak-service`; the re-attach is a Komodo `prod-auth` redeploy, not a manual `docker network connect` ([prod-reboot-resilience.md](prod-reboot-resilience.md) Part 3).
5. ✅ **Renovate** — `.forgejo/workflows/renovate.yml` + `renovate.json` are live, authenticating as the restricted `mcm-renovate` account, whose token is stored as the `RENOVATE_TOKEN` Actions secret (feature 118: the preflight refuses any other account's token); operated per [renovate.md](renovate.md).

The first **validation reboot** (2026-07-08) did not come back clean and exposed two further root causes, fixed by feature 030 (`restart: always` on every prod service, a parallel drain unit). The validation-reboot checklist and both rounds of fixes are in [prod-reboot-resilience.md](prod-reboot-resilience.md) Parts 4–5.

---

## Appendix — quick reference

| Service | Daemon | URL (over Tailscale) |
|---|---|---|
| Cockpit (host admin) | host | `https://server.tailnet.ts.net:9090` |
| Forgejo (SSOT + registry) | prod | `http://server.tailnet.ts.net:3000` |
| Komodo (CD) | prod | `http://server.tailnet.ts.net:9120` |
| RustFS (Nx cache) | prod | no UI — console disabled; S3 API on `:9000`, consumed on loopback by `nx-cache` (feature 080) |
| CI Forgejo runner | ci | (no UI — status in Forgejo) |
| MCM production stack | prod | Komodo ResourceSync stacks from `infrastructure-as-code/komodo/stacks.toml`: `prod-auth` → `prod-mc-service` → `prod-mcm-bff` → `prod-movie-assistant` (+ `prod-audit`/`prod-observability`/`prod-vault`/`prod-dev-usage`); local-dev equivalent: named stacks under `stacks/` (feature 020), `auth` + `mcm` (+ `audit`/`observability`), `up-auth` → `up-mcm` |
| Public app (BFF) | prod | `https://mcm.${BASE_DOMAIN}` (Cloudflare Tunnel) |
| Public auth (Keycloak) | prod | `https://auth.${BASE_DOMAIN}` (Cloudflare Tunnel) |
| Caddy (reverse proxy/TLS) | — | not deployed: cloudflared reaches the services directly (10.A; 10.C is the optional alternative) |
| otel-lgtm (Grafana/Prom/Loki/Tempo) | prod | `http://server.tailnet.ts.net:19002` (app telemetry; prod-reserved range, feature 029) |
| Beszel (host + container metrics) | prod | `http://server.tailnet.ts.net:8090` |
| Uptime Kuma (alerts) | prod | `http://server.tailnet.ts.net:3011` |
| Dozzle (container logs) | prod | `http://server.tailnet.ts.net:8081` |
| Disk SMART alerts | host | `smartd` (smartmontools) → Gmail via msmtp; no UI |

> Pin every image to a specific tag/digest in production compose files; let Komodo manage promotion. Keep CI's throwaway stack on the `ci` daemon so a failed/poisoned build can never reach prod data.
