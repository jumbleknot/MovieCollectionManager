# Infra-Image CVE Scanning (feature 035)

Keyless, config-as-code vulnerability scanning of the **third-party server images the project pulls but does not build** — the coverage gap left by the other scanners. Complements, does not overlap, the existing gates.

## What it covers (and what it doesn't)

| Scanner | Layer | Scans |
|---|---|---|
| SAST/SCA (033) | at-rest source + **our** deps | Semgrep + cargo/pnpm/pip-audit over first-party code + our dependency graphs |
| DAST (031) | running app HTTP | OWASP ZAP against the live BFF / mc-service / gateway |
| `cd-deploy` Trivy (023) | **our built app images** | the 6 `jumbleknot/*` images cd-deploy builds + pushes |
| **Infra-image scan (035)** | **pulled third-party images** | Keycloak, Postgres, Redis, Mongo, Vault, OpenSearch, ClickHouse, LangFuse, Grafana, OPA, Unleash, **RustFS**, Caddy, Mailpit — everything in `infrastructure-as-code/**` **except** images scanned by their own builder and `${..}`-interpolated refs. **RustFS joined this set in feature 080**: it replaced feature 069's from-source object-store image (which its own workflow built and scanned) with an upstream Docker Hub pull, so it is scanned here like every other server image |

The 035 set and the `cd-deploy` set are **disjoint** (enforced by a unit test). Renovate keeps base images *current*; this scan detects a **published CVE against an already-pinned image**, which currency alone misses.

## How it runs

- **Twice-weekly full sweep** (`schedule:` `cron '0 4 * * 5'`, Friday 04:00 UTC, before Renovate's Friday window; and `cron '0 4 * * 2'`, Tuesday 04:00 UTC, added for item #642) — the authoritative runs. Tuesday's exists because an advisory published early in the week first surfaced at Friday 04:00 on 2026-10-02 (GHSA-vcvr-r3jv-pc5j on the unchanged `langfuse:4` pins), leaving three hours to triage before the window. Both run the same steps. A new advisory can hit an **unchanged** pinned image, so the sweep is **not path-gated** (same rule as the 033 SCA scan).
- **On-change PR/push check** — `.forgejo/workflows/infra-image-scan.yml` also triggers when `infrastructure-as-code/**`, the scanner scripts, or `security/infra-images/**` change, for fast feedback on a newly-introduced vulnerable image.
- **Keyless** (public images, Trivy fetches advisory data with no account — no `${{ secrets }}`) and **fail-closed** (a Trivy/pull/parse failure fails the job — never a clean report on failure).

### Which scanner owns an image — by coverage, not by namespace

**An image is scanned by whoever builds it; everything else is scanned here.** `cd-deploy`'s Trivy
step covers its six; this scan covers everything else referenced under `infrastructure-as-code/**`.
(From feature 069 until feature 080 a third builder — the object-store image workflow — scanned its
own image and gated its publish.) The invariant is that every image is
examined by **exactly one** of them — not zero, not two.

**Why a builder scans its own image rather than sending it here.** This scan is *keyless* by design —
no `${{ secrets }}` — and our images live in a **private** registry, so Trivy here cannot pull them.
Feature 069 tried it and CI proved the point (run 3121: `unable to find the specified image`). A
builder already holds the image locally and is already authenticated, so it needs no new credential
and blocks the **publish** instead of auditing after the fact.

Disjointness was always asserted. **Completeness was not**, and the exclusion rule quietly broke it.
Until feature 069 it read:

```js
if (ref.includes('jumbleknot/')) continue;   // our built images (cd-deploy owns them)
```

The comment names the right property. The code implements a different one — *"anything named like
ours"* rather than *"anything cd-deploy already scans"*. The two coincided only while every
`jumbleknot/*` image happened to be a cd-deploy image.

Feature 069 broke that coincidence by adding an image built by a **different workflow**. Under the old
rule it was excluded here and absent from cd-deploy's set — published and examined by neither gate,
with no error anywhere and a zero-finding report that was truthful and meaningless.

The rule is now membership of `BUILT_IMAGE_NAMES`, which means *images scanned by their own builder*
rather than *images cd-deploy builds*. The `bareName` extraction already handled both shapes, so the
fix was to **delete** the prefix line rather than add to it.

**This generalises.** Any future image built outside cd-deploy is covered by the same question — does
its builder scan it? If yes it belongs in `BUILT_IMAGE_NAMES`; if no it must be enumerated here. The
fix was to the rule, not to feature 069's case.

Guarded by `scripts/__tests__/infra-image-scan.test.mjs`, which asserts the completeness case against
a **fixture** rather than the live tree. A live-tree assertion would have stopped testing anything the
day the only such image was removed — which feature 080 then did.

### Images built in the tree — `mcm-postgres:19` (features 119, 120)

There is one in-tree PostgreSQL image per server major **in use**, and since feature 120 that is one:

| Tag | Built from | Used by |
| --- | --- | --- |
| `mcm-postgres:19` | `infrastructure-as-code/docker/postgres-19/Dockerfile` | every PostgreSQL service |

Feature 120 moved every database from 18 to 19, one production stack at a time (dump, then restore into a new
volume: `specs/120-postgres-19-upgrade`), and US6 then deleted `mcm-postgres:18` and its directory,
`infrastructure-as-code/docker/postgres`. The tag always states the major of the base image it is built from, and
`scripts/__tests__/postgres-image.guard.test.mjs` fails when the two disagree, or when the retired 18 directory
comes back. **The next major is a new directory and a new tag** (`postgres-20`, `mcm-postgres:20`), added beside
19 while the stacks move, then 19 is retired the same way. The Renovate dashboard's `postgres v20` row would
instead bump this Dockerfile under the 19 name, so a postgres major stays approval-gated (the stateful-datastore
rule) and is never ticked. Compose builds the image where it runs (`build: ../postgres-19`, `pull_policy: build`;
Komodo's `compose pull` skips it), so it is not published to a registry. The image is
the official alpine PostgreSQL image with `gosu` deleted and Alpine's `su-exec` linked in its place. Every
official PostgreSQL tag ships a gosu built with a Go stdlib carrying CVE-2025-68121 (Critical, fixable), and
no upstream tag fixes it (19.0 included, measured 2026-12-16). The two allowlist entries that used to accept it were deleted, not re-keyed.

That makes a third scanner, and the partition is by exact name in `scripts/infra-image-scan.mjs`:

| Image | Scanned by |
| --- | --- |
| Third-party `image:` refs | this sweep (`infra-image-scan` job, `ubuntu-latest`) |
| cd-deploy's six (`BUILT_IMAGE_NAMES`) | cd-deploy |
| `mcm-postgres` (`IN_TREE_IMAGE_NAMES`) | the `in-tree-image-scan` job (`kvm`) |

The sweep cannot scan the in-tree image: it only pulls, its runner has no Docker daemon, and the image exists
only where it is built. `in-tree-image-scan` runs whenever the sweep does. It builds the image with
`pnpm nx postgres-image infrastructure-as-code` on the host runner, runs `infra-image-scan.mjs --image
mcm-postgres:19` and the same gate, so it uses the same Trivy pin, severity map and allowlist, and removes the image
afterwards. During a future major's move it scans both tags, gating each before the next scan, because the
scanner rewrites `findings.json` on every run. The required `infra-image-scan` job needs it and fails unless it succeeded, or was skipped
on a PR with no infra change. Guarded by `scripts/__tests__/in-tree-image-scan.guard.test.mjs` and
`scripts/__tests__/postgres-image.guard.test.mjs`.

**Why the replacement helper is at `/usr/local/sbin/gosu`, not the old path.** Trivy kept reporting the
deleted Go binary's CVE whenever anything was re-created at `/usr/local/bin/gosu` in a later layer:
a symlink, a hardlink and a wrapper script all kept the finding. The entrypoint calls `gosu` through
`PATH`, and `/usr/local/sbin` comes before `/usr/local/bin` there, so the link moved instead. The build
asserts that `command -v gosu` resolves there and that `gosu postgres id -u` prints 70.

The two rehearsal scripts that served the moves (feature 119's volume move onto the variant, and feature 120's
18 → 19 dump, restore and rollback on synthetic data) were retired with the 18 image. Their method and results
are in `specs/119-postgres-su-exec` and `specs/120-postgres-19-upgrade` (research R8 and
`contracts/stack-move.md`), and each stack's runbook section carries the paste-safe production steps.

**Retiring the 18 volumes, after the soak.** Each stack kept its 18 volume untouched as the rollback:
`dev-usage-postgres-data`, `movie-assistant-store-postgres-data`, `observability-{unleash,langfuse}-postgres-v18-data`
and `keycloak-store-postgres-data` (plus the 16 `observability-*-postgres-data` ones, if still there). Once 19 has run
for a while without a rollback, the operator removes them on the prod host with `docker volume rm <name>`, one at
a time, after `docker ps -a --filter volume=<name>` shows no container using it, and removes the dump folders
under `$HOME/120-*`. Nothing deletes them automatically, and **no rollback is possible afterwards**: from then on,
a restore means restoring a dump into a new 19 volume.

**Done 2026-12-20.** The operator first confirmed each of the five postgres containers ran `PostgreSQL 19.0` on its
`…-v19-data` volume and that `docker ps -a --filter volume=` listed no container for any old volume, then removed
all seven (the five 18 volumes and the two 16 `observability-{langfuse,unleash}-postgres-data`) and the four
`$HOME/120-*` dump folders. Every feature 120 rollback section now reads closed.

### A Trivy DB-download blip is bounded-retried — item #495

Trivy fetches its vulnerability DB over the network on **every** run here, and this scanner is
deliberately fail-closed. So an upstream blip redded `infra-image-scan / infra-image-scan` — a
**required** context — and made an unrelated PR unmergeable.

**Measured, PR #494, 2026-09-19.** Four runs inside 32 minutes, across three commits:

| run | started | commit | trigger | result |
|---|---|---|---|---|
| 3619 | 01:38:04 | `3d72e67e` | push | ✅ 2m39s |
| 3622 | 01:47:32 | `3d72e67e` | pull_request | ❌ DB fetch |
| 3625 | 01:56:50 | `10137f71` | pull_request | ✅ full 212s scan |
| 3628 | 02:10:46 | `dbb3d25d` | pull_request | ❌ DB fetch |

Roughly a coin flip, **interleaved** — a success sits between the two failures and one commit produced
both. Intermittent, not an outage. Both failures were byte-identical, on the same blob, and killed the
run before a single image was scanned:

```
INFO  [vulndb] Downloading artifact...  repo="mirror.gcr.io/aquasec/trivy-db:2"
ERROR [vulndb] Failed to download artifact  repo="mirror.gcr.io/aquasec/trivy-db:2"
      err="oci download error: failed to fetch the layer: GET https://mirror.gcr.io/v2/…"
```

It costs a full CI cycle per blip, not a button: `/actions/runs/{id}/rerun` **and**
`/rerun-failed-jobs` are both **404** on this Forgejo build (measured 2026-09-19), so the only recovery
from a flaked required job is a new commit.

`scanImage()` now runs each Trivy invocation through the **shared** retry driver in
`scripts/lib/scanner-retry.mjs` — the same one `sast-scan.mjs` has used since item #449, extracted
rather than copied. Three attempts, exponential backoff (2s, 4s). What you see when it fires:

```
[infra-image-scan] [trivy axllent/mailpit:v1.31.1@sha256:…] transient transport/service failure on
                   attempt 1/3 — retrying in 2000ms. This is NOT a security finding. Cause: …
```

The same two properties as the SAST retry are deliberate and must not be "simplified" away —
**fail-closed is preserved** (exhausting the attempts still exits non-zero) and **the classification is
narrow** (only a measured transport signature retries; Trivy absent, an image that cannot be found, or
unparseable output all fail on the first attempt). `scripts/__tests__/infra-image-scan-retry.guard.test.mjs`
pins both directions, and its CONTROL tests are the ones that matter: a retry firing on a real finding
would be worse than no retry at all.

> **The classifier is handed STDERR only.** Trivy writes the vulnerability report to **stdout**, so
> classifying on stdout would let a CVE's own title decide whether a scan is retried. This is not
> hypothetical: writing those control tests caught the signature list — inherited from #449 — matching
> the advisory title *"net/http: HTTP/2 server does not limit **Service Unavailable** responses"*. The
> HTTP-status signatures now require the **status code**, not just the phrase. Every failure #449
> measured carries the code, so nothing was lost.

#### Why the stderr in the failure message is the TAIL, not the head

`scanImage()` truncated Trivy's stderr with `.slice(0, 500)` — the **head**. Trivy opens with several
`INFO` lines, so run 3622's captured failure ended **mid-URL**, cut off exactly where the HTTP status
would have been. A 403, a 429 and a 500 imply three different remedies and the digest could name none
of them. It now carries the last 2000 characters and says how much it dropped. Truncate the boring end,
never the verdict — and note that this also means run 3622's log **cannot** tell us whether Trivy fell
back to its second DB registry, because those lines would have been past the cut too.

#### Decided: no DB cache, no extra mirror (item #495 AC6)

The question was whether retry treats a symptom and the real fix is to stop fetching the DB fresh per
run. Both alternatives were checked and **neither is available or needed here**:

- **A second registry is already configured.** Trivy's *default* `--db-repository` is a fallback list —
  `mirror.gcr.io/aquasec/trivy-db:2` **then** `ghcr.io/aquasecurity/trivy-db:2` — and Trivy documents
  fallback across it "in case of transient errors". Pinning a mirror by hand would **narrow** that, not
  widen it. A private pull-through mirror would also hand a credential to a scanner whose whole design
  is keyless.
- **Cross-run caching is not on offer.** `actions/cache` is not mirrored on this forge (see the
  `guardrails.yml` cargo-audit step, which installs fresh for the same reason), and each job runs in a
  fresh container, so `~/.cache/trivy` starts empty every time. The two **host-runner** scans
  (`app-ci / app-image-scan`, `cd-deploy / build-deploy`) start empty too, by design (item #1146).
  They install Trivy and point `TRIVY_CACHE_DIR` at `${{ runner.temp }}/mcm-trivy`, and an `always()`
  step removes it, because that host's `~/.local/bin` and `~/.cache/trivy` are shared with another
  project's runner (same `ci` user). A fresh database cost 5 s, and the Java database 24 s more,
  measured on the host on 2026-11-25. `host-runner-shared-state.guard.test.mjs` holds this.

So a bounded retry is the whole of the available fix, not a stopgap. Revisit if `actions/cache` is ever
mirrored.

#### `cd-deploy`'s built-image scan had the same exposure — item #495 AC7, fixed in item #499

`scripts/cd/scan-push.sh` used to run a bare
`trivy image --exit-code 1 --severity CRITICAL --ignore-unfixed`, fetching the same DB from the same
registry — so a blip hit it too, and **worse**: `--exit-code 1` is also what Trivy returns for a
*finding*, so a DB-download failure was indistinguishable from "a fixable Critical blocked the
deploy".

**The fix was to delete the flag, not to grow one.** A bigger exit code cannot separate two meanings
that share one integer; two commands can. The deploy path now runs what feature 069's object-store
image workflow ran (that workflow was deleted by feature 080), once per image and before the push —
since spec 084 US3 through the shared `scripts/cd/scan-app-image.sh`, which app-ci's `app-image-scan`
job also calls:

```bash
node scripts/infra-image-scan.mjs --image "$local_tag"   # --format json, NO --exit-code
node scripts/check-infra-image-findings.mjs              # the verdict, from the normalized report
```

Trivy is invoked with `--format json` and no `--exit-code`, so a non-zero status from the first
command can **only** mean the scanner could not run — and it has already bounded-retried a transport
blip through `scripts/lib/scanner-retry.mjs`, reporting each retry to stderr so the failure digest
carries it. The second command carries the verdict. Each branch prints which of the two happened, in
words, rather than leaving an operator to infer it from an integer.

| what happened | which command fails | what the step prints |
|---|---|---|
| vulnerability-DB blip, survived retries | the scan | `✗ SCANNER ERROR … This is NOT a vulnerability verdict` |
| un-allowlisted fixable CRITICAL | the gate | `✗ BLOCKING FINDING … This IS a vulnerability verdict` |

**The policy bar is unchanged** and that was the deciding fact. `normalizeTrivy()` marks
`blocking = Critical AND a fix exists upstream`, which is exactly what
`--severity CRITICAL --ignore-unfixed` meant — item #499's body predicted a widening to "fixable
High/Critical", but that is only the wording in `summary.txt`, not the code. So the change buys the
retry, the error/finding split and a reviewed allowlist without moving the gate. What *is* new is
that an accepted finding on the deploy path now has somewhere to live
(`security/infra-images/allowlist.yaml`) that the weekly expiry check reads — instead of a
`.trivyignore` nobody reviews.

Pinned by `scripts/__tests__/cd-scan-push-gate.guard.test.mjs`, which asserts the gate runs **before**
`docker push` (a gate after the push gates nothing), that both commands sit inside the per-image loop
(one `findings.json` per invocation, so a single scan outside it would silently gate only the last
image), and that a fixable CRITICAL still blocks and is never classified transient.

### A green `infra-image-scan` usually proves nothing — check the DURATION

The required context `infra-image-scan / infra-image-scan` posts `success` on **every** PR, including
the ones where Trivy never ran. That is deliberate (feature 039 Gap 3: a job-level `if:` skip posts no
status at all, and the required pattern then blocks the PR for ever) — but it means the green tick
answers "did this PR touch an infra path", not "are these images clean".

The tell is the **job duration**, and it must be read from the **commit status description** — the
`Successful in …` string the forge writes for the `infra-image-scan / infra-image-scan` context:

| | status description | what it means |
|---|---|---|
| real sweep | `Successful in 2m30s`-`3m` | Trivy pulled and scanned every image |
| Trivy skipped | `Successful in 2s`-`14s` | the PR touched no infra path; the tick means nothing |

```bash
# Did THIS sha actually sweep? Read the job's own duration, per event.
API=…/api/v1/repos/jumbleknot/mcm
curl -sS -H "Authorization: token $MCM_FORGE_TOKEN" "$API/commits/<sha>/statuses?page=1&limit=100" \
  | jq -r '.[] | select(.context|test("infra-image-scan / infra-image-scan")) | "\(.context)  \(.description)"'
```

> ⚠️ **Do NOT compute this from `/actions/runs` as `stopped - started`.** Those timestamps are
> **workflow-level** and include inter-job queueing, which on this capacity-1 runner dwarfs the signal.
> Measured 2026-09-10 on one busy afternoon: PR #409 (docs-only, **Trivy skipped**) read **534 s** by
> that arithmetic while its job status said `Successful in 2s`; PR #410 (a **real** sweep) read 2339 s
> against a true `2m43s`. A "> 60 s ⇒ real sweep" rule built on it calls a skipped run a real one —
> a false green in the very check written to detect false greens. The 10-14 s figure quoted for a
> skipped run only holds when the runner is idle; the job duration holds always.

This is the mechanism behind a whole class of silent staleness. Measured 2026-09-10: two advisories
landed in Trivy's DB on 2026-09-09 and blocked 11 findings on images `main` already carried, yet
**nine consecutive `infra-image-scan` runs reported `success`** over the following day — every one of
them reporting a 2-14 s job duration. The last real sweep had been PR #362's. The scheduled sweep is the
safety net, but it fires only twice a week (Tuesday and Friday) and attributes the failure to whatever branch it lands on.

Two consequences worth internalising:

- **A PR's green infra-image tick can be a stale green.** PR #360 was fully green from a 2026-09-08
  sweep and stayed "mergeable" for two days *after* the images it pins went dirty. Regenerate or
  rebase such a branch and the next real sweep reds it, for reasons that predate its diff.
- **To force a real sweep, touch an infra path.** Editing `security/infra-images/allowlist.yaml` is
  itself enough — which is why an allowlist change is self-confirming, per the note in the
  allowlist's own header.

### Did the weekly ALLOWLIST-EXPIRY step run? Read its status, not its absence (item #418)

The expiry check over both allowlists is the only thing that ever reports an expired, expiring or
unmatched suppression, and it runs on the **scheduled sweeps only** (`if: ${{ always() && github.event_name == 'schedule' }}`)
— it must never run on a PR, or a dated entry would block every pull request a fortnight later. The `always()` is
item #484: a bare `if: github.event_name == 'schedule'` was skipped whenever the CVE gate before it failed, so the
expiry warning went missing in exactly the weeks the gate was red (caught on run 3521, the 2026-09-18 sweep).

That gate is invisible from the job's tick, and for three weeks it was believed to have never fired
(see item #418, resolved). Since then the job publishes the measurement directly:

```bash
API=…/api/v1/repos/jumbleknot/mcm
curl -sS -H "Authorization: token $MCM_FORGE_TOKEN" "$API/commits/<sha>/statuses?page=1&limit=100" \
  | jq -r '.[] | select(.context == "infra-image-scan/expiry") | .description'
# event_name=schedule gate=<x>     expiry_step=success   <- the cron ran it, and both checks passed
# event_name=schedule gate=<x>     expiry_step=failure   <- it ran and a check failed: read the log
# event_name=schedule gate=failure expiry_step=skipped   <- an earlier step failed (item #484)
# event_name=push     gate=success expiry_step=skipped   <- a push-triggered sweep; correctly skipped
# event_name=<unset>  expiry_step=<unset>                <- the runner returned no value: a real fault
```

`expiry_step=failure` covers two different causes, and the status cannot separate them:

- **An entry needs action.** It is expiring within 14 days, already expired, matches nothing
  (`UNMATCHED ENTRIES`: its image was scanned and no finding fits it), or is stale (`STALE ENTRIES`:
  its image regex matches no image the repository references any more — usually a digest bump left it
  behind). The step log names it.

  **Stale vs unmatched, and why both exist (item #1136).** Unmatched-entry detection is scoped to the
  images the run *scanned* (item #423), so a single-image run (`--image`, `scan-app-image.sh`) does not
  flag every other image's entries. That scoping alone made a digest-keyed entry whose digest left the
  repository silent for ever — it targets an image no run scans. So on the full sweep, and on the weekly
  `--check-expiring` run even when the scan report is absent, the checker also enumerates the
  repository's images in-process (the same `enumerateImages` that `infra-image-scan.mjs --list` prints)
  and reports any entry matching none of them as STALE. It reads the run kind from the report's `scope`
  field (`sweep` / `image`, written by `infra-image-scan.mjs`); a report without it is a gate error
  (exit 2), as is an enumeration with an unresolved `${REGISTRY_HOST}` ref. A single-image run never
  reports STALE.
- **The checker itself crashed.** Item #562: from 2026-09-12 until 2026-10-02 both checkers threw on
  the absent report they announce as legitimate. Because the step runs `cmd1 && cmd2` under `bash -e`,
  the infra-image half never ran at all.

Look for a `GateError` stack trace in the step log before treating the failure as an allowlist
problem.
The first scheduled run after the fix (2026-10-02) read `gate=failure expiry_step=success`.

Both halves are **raw measurements** interpolated from the run context, never a restatement of what
the `if:` is believed to do. The status is always `success` and never gates anything — it is a record,
and a red status on `main`'s tip is not something an observability step has standing to raise. It is
posted on every non-`pull_request` run; if the POST itself fails, the status is simply **absent**,
which is its own tell rather than a job failure for a bookkeeping call.

> The `event_name` value here is also the standing answer to a forge trap that has cost a session
> once already: `/actions/runs` reports `event: push` for a cron run, and only `trigger_event` says
> `schedule`. See "A scheduled run reports `event: push`" in `docs/runbooks/ci-diagnostics.md`.

## Local use (where Trivy is available)

Trivy is **not** on the Windows dev box — the authoritative scan is the Linux/CI job. On a Linux/WSL/macOS host with Trivy + Docker:

```bash
# Enumerate only (works ANYWHERE, no Trivy — confirm coverage)
node scripts/infra-image-scan.mjs --list
#   equivalently: pnpm nx infra-scan infrastructure-as-code -- --list

# Full scan → security/infra-images/reports/{findings.json,summary.txt,trivy-*.json}
node scripts/infra-image-scan.mjs            # add --emit-allowlist to also write allowlist.proposed.yaml
pnpm nx infra-scan infrastructure-as-code

# Gate: fail on any un-allowlisted FIXABLE Critical
node scripts/check-infra-image-findings.mjs
node scripts/check-infra-image-findings.mjs --selftest   # prove fail/suppress/expiry without Trivy

# Unit tests (pure enumeration + normalization — Windows-friendly)
node --test scripts/__tests__/infra-image-scan.test.mjs
```

### In the dev container: two silent blocks, and the way round both

Measured 2026-08-30 while diagnosing PR #289. The devcontainer *can* run this scan — it just cannot
run it the way CI does, and **both** obstacles fail silently rather than erroring:

1. **Trivy's own install script produced no binary.** `contrib/install.sh` resolved the version from
   GitHub (`found version: 0.74.0`) and then downloaded nothing: the tarball comes from
   `get.trivy.dev`, and a non-200 is logged only at debug level. CI hit the same silence on PR #929
   (2026-11-04, twice, transient). CI now installs through `scripts/ci-install-trivy.sh`, which
   downloads the GitHub release assets directly, verifies the tarball against the sha256 **pinned in
   the script** and against the publisher's checksums file (item #1127 — the script is the ONE place the
   Trivy version and its checksums live; the workflows pass only a `<bindir>`), and names the URL and
   curl's error when a download fails — so in the dev container a blocked download is an error, not a
   missing binary.
2. **Trivy's default DB mirror does not resolve.** `mirror.gcr.io` is not in the egress policy, so a
   scan dies with `dial tcp: lookup mirror.gcr.io ... no such host`. `ghcr.io` *is* reachable (a `401`
   from `/v2/` is the normal auth challenge, not a block).

So run Trivy from its own image and point **both** databases at ghcr. The Java DB is a separate
download with its own default mirror — omit `--java-db-repository` and JVM images
(`opensearchproject/opensearch`, Keycloak) fail *after* pulling, deep in layer analysis, which reads
like a scan failure rather than a config gap:

```bash
docker volume create trivy-cache
docker run --rm -v trivy-cache:/root/.cache/trivy aquasec/trivy:0.76.2 image --quiet \
  --scanners vuln \
  --db-repository ghcr.io/aquasecurity/trivy-db:2 \
  --java-db-repository ghcr.io/aquasecurity/trivy-java-db:1 \
  --severity CRITICAL --ignore-unfixed --format json \
  'hashicorp/vault:1.21@sha256:4e33...'
```

`--severity CRITICAL --ignore-unfixed` is deliberately the **gate's own** criterion (see below), so a
count from this command answers "would the gate block this image" rather than "how many CVEs does it
have". Keep the cache volume — the DB download dominates the runtime of a single-image scan.

This is the recipe that diagnosed PR #289 when the job published **no failure digest** despite its
digest step being `if: always()`.

#### The FULL sweep, here, with the real orchestrator (added 2026-09-14)

The single-image command above answers "would the gate block this image". To re-triage an allowlist
you want the whole thing: `scripts/infra-image-scan.mjs` enumerates every pulled image, scans it,
and writes `findings.json` — which is what `check-infra-image-findings.mjs` then reads. The
orchestrator spawns `trivy` **from PATH**, so give it a shim that is the container invocation, with
both DB mirrors passed as environment rather than flags:

```bash
mkdir -p /tmp/trivy-shim/bin
cat > /tmp/trivy-shim/bin/trivy <<'EOF'
#!/usr/bin/env bash
exec docker run --rm -v trivy-cache:/root/.cache/trivy \
  -e TRIVY_DB_REPOSITORY=ghcr.io/aquasecurity/trivy-db:2 \
  -e TRIVY_JAVA_DB_REPOSITORY=ghcr.io/aquasecurity/trivy-java-db:1 \
  aquasec/trivy:0.76.2 "$@"
EOF
chmod +x /tmp/trivy-shim/bin/trivy
PATH="/tmp/trivy-shim/bin:$PATH" node scripts/infra-image-scan.mjs
```

Budget ~20 minutes and a few GB the first time; the 1.5 GB Java DB dominates, and the cache volume
is what stops you paying for it twice. Then run the gate and the expiry check against the fresh
report as CI does.

**Check the report you are about to trust.** `security/infra-images/reports/` is gitignored, so a
working tree can hold a sweep from weeks ago describing images the repository no longer references —
and a re-triage against that is worthless while looking authoritative. Before believing it:

```bash
node -e "const r=require('./security/infra-images/reports/findings.json');
  console.log(r.generatedForImages.join('\n'))"   # do these match the compose files?
```

Two instrument checks worth making on any result, local or CI:

- **Is the advisory still the severity you triaged it at?** This gate blocks on fixable **Critical**
  only. An advisory re-rated Critical→High stops blocking without anything upstream changing, and in
  the gate's output that is indistinguishable from remediation. Read the installed package version
  before writing "remediated" — `CVE-2026-56854` was re-rated on 2026-09-14 while caddy still
  shipped the vulnerable `x/crypto v0.52.0`.
- **Did Trivy actually run?** A CI `infra-image-scan` lasting 10–14 s means the path filter skipped
  it; a real sweep is minutes. A skipped job still reports success.

## Version pins, and the two `[floating tag]` lines that are correct (feature 063 / item #297)

Every third-party infra image is referenced by a **version tag plus a digest** (`repo:tag@sha256:…`).
The digest comes from `docker:pinDigests` and gives reproducibility; the **tag** is what gives an
update a *type*. Without it Renovate files every change as `updateType: digest`, and two things break:
a rebuild that crosses a major is indistinguishable from a security patch at review time, and an
allowlist entry keyed to a floating ref can never be discharged (see below).

Eight references were floating until feature 063 and are now pinned. Each was pinned to the version
tag whose manifest digest **already equalled** the digest in the compose file, so the change was
notational — CI ran the same images afterwards that it ran before:

| reference | pinned to |
|---|---|
| `axllent/mailpit` | `v1.31.0` |
| `curlimages/curl` | `8.21.0` |
| `grafana/otel-lgtm` | `0.32.0` |
| `openpolicyagent/opa` | `1.20.1` and `1.20.1-debug` |
| `unleashorg/unleash-server` | `8.1.0` |
| *(two date-tagged object-store images)* | *no longer pulled — see the history below* |

### The from-source object store (features 069/070, item #577) — retired by feature 080

Feature 080 (item #560) replaced it with upstream `rustfs/rustfs`, digest-pinned and scanned by this
sweep. The build, its workflow, its promoter, its Renovate rule and its four allowlist entries were
deleted in that change; nothing below describes a mechanism that still runs. It is kept because the
lessons — publishing is not promoting, resolve the manifest LIST, count refs from the tree, the
`imagetools` scheme trap — are about the shape, not the image.

<!-- history:begin -->
#### No longer pulled at all — feature 069 (item #420)

**Superseding the two sections that stood here.** They explained why `minio/minio` and `minio/mc` were
pinned to 2025 dates (MinIO stopped publishing community releases after 2025-09) and why both still
reported `[floating tag]` by design.

On **2026-09-11** MinIO deleted both repositories from Docker Hub — they return `404` while the org
keeps its other 20 repos — having already moved the community edition to source-only distribution in
October 2025. The copies on quay.io are frozen at the same point, so switching registry only relocates
the problem; the proof is that the newest **source** tag, `RELEASE.2025-10-15T17-29-55Z` (titled
"Security/CVE"), reached no registry at all.

This project now **builds MinIO from source** — `infrastructure-as-code/docker/minio/Dockerfile`,
published by `.forgejo/workflows/minio-image.yml`, which scans it and gates its own publish. Three
consequences for this document:

- **Neither image is a pulled dependency any more**, so neither appears in this scan's set.
- **The floating-tag exception set is now EMPTY**, and that is correct. The old rule here —
  *"a floating count of 0 is a FAILURE"* — was written to stop someone widening `isFloatingTag` to
  hide the exceptions. It still guards that, but it must now distinguish two situations that produce
  the same count: **0 because the unorderable references were removed** (correct), versus **0 because
  the classifier was widened to stop noticing them** (the failure). The guard asserts set equality
  against the declared list, which holds at zero; `(fd1)`-`(fd4)` assert the classifier's behaviour
  directly and do not depend on the count at all.
- **Our own image is deliberately tagged `2025.09.07-161309`, not `RELEASE.2025-09-07T16-13-09Z`.** We
  control this artifact, and an orderable tag needs no exception; mirroring upstream's unorderable
  format would have imported a problem we do not have to have.

Full reasoning, measured rather than asserted: `specs/069-minio-from-source/research.md`.

#### Publishing is not promoting — how the built image reaches the stacks (item #577)

`minio-image.yml` publishes; **promotion is a separate, deliberately triggered act.** Until
2026-09-26 it was a *manual* act with no owner, no trigger and no signal, and it degraded exactly as
that shape always does: PR #559 bumped the builder `golang:1.25-alpine → 1.27-alpine` as a security
bump, the image rebuilt and published, and every compose ref still pinned the pre-#559 digest three
weeks later.

That gap matters more here than it would elsewhere, because feature 069's central claim — that
choosing our own builder makes a Go stdlib CVE *a build input, not a suppression* — is a claim about
the image **as built**. Between publish and promotion it says nothing about the image **as
deployed**.

**The model now:** a build triggered by a **Dockerfile change** (or a dispatch with `promote` ticked)
runs `scripts/promote-minio-digest.mjs`, which repoints every pinned ref it finds in the tree and
opens — or updates — one always-current pull request. The **weekly canary never promotes**.

| trigger | publishes | promotes | why |
|---|---|---|---|
| `push` (Dockerfile) | yes | **yes** | the image's INPUTS moved — a Renovate base bump or a `MINIO_TAG` bump. This publish has to reach the stacks or the bump bought nothing. |
| `schedule` (weekly) | yes | **no** | the canary. Its digest changes every Friday regardless, because the `apk` installs resolve against Alpine's live index. |
| `workflow_dispatch` | yes | only if `promote` is ticked | dispatch is also how the build is *proven* still working, which must stay a read-only act. |

**Why the trigger is the right discriminator.** Drift between the published digest and the pinned one
is *expected* — the build is deliberately not bit-reproducible (runs 3115 and 3117 built identical
source and produced two different digests). So "published ≠ pinned" is true most weeks and is not by
itself a defect; a check reporting it would cry wolf every Friday. The trigger is the one signal that
separates float from a real input change, and the workflow already has it.

**Two alternatives were considered and rejected:**

- *Promote on every successful publish, canary included.* Simplest rule, and wrong: a pull request a
  week whose only content is float, ~35 minutes of `app-e2e` each time, and — the part that actually
  costs something — it trains a reader to merge these unread, so the next real bump goes through
  unexamined too.
- *Keep promotion manual and add a drift check that reports a stale pin.* Cheapest, and it changes no
  deploy behaviour, but it needs a second input to tell benign drift from meaningful drift, and it
  leaves the remembering exactly where it already failed. An unmerged promotion PR reports the same
  fact in a place an operator already looks, and fixes it in the same gesture.

**The stale-pin signal is the open pull request itself.** There is deliberately no second mechanism:
a weekly digest reporting "promotion PR #N is still open" would be another thing to keep alive,
reporting something already visible.

**Two traps the promoter is built around**, both of which have bitten by hand:

- **The digest must be the manifest LIST.** A build exports both a manifest and a manifest list and
  `buildx` logs them adjacently; the first does not pull. The promoter resolves the digest *from the
  per-run tag* by asking the registry directly — `GET /v2/<ns>/minio/manifests/<tag>` with the index
  media types offered **before** the single-manifest ones, reading `Docker-Content-Digest` — and then
  re-fetches **by digest** to prove the exact ref it is about to write is addressable.

  > ⚠️ **Do NOT resolve this with `docker buildx imagetools inspect`.** That was the first
  > implementation and it failed on run 4093:
  >
  > ```
  > ERROR: failed to do request: Head "https://<forge>:3000/v2/jumbleknot/minio/manifests/…":
  >        http: server gave HTTP response to HTTPS client
  > ```
  >
  > `imagetools` is a **client-side** operation: it talks to the registry itself and does **not** read
  > the daemon's `insecure-registries`. That is why `docker push` to this registry succeeds over plain
  > HTTP in the *same job* while `imagetools` fails — the push goes through the daemon, which knows.
  > The same applies to `docker manifest inspect` without `--insecure`.
  >
  > The deeper lesson, worth more than the flag: **`imagetools` was chosen precisely so that no
  > scheme decision had to be made.** Choosing a tool to avoid a decision does not remove the
  > decision — it removes your control over it, and the tool then makes it wrong somewhere you are not
  > looking. `scripts/promote-minio-digest.mjs`'s `registryBase()` now takes the scheme from
  > `REGISTRY_SCHEME` or the forge origin and **fails rather than defaulting**, with a regression test
  > that pins exactly that.
- **The ref count comes from the tree, never from a note.** `specs/070-minio-non-root/tasks.md`
  records "all **four** refs repointed", correct when written; feature 073 added the backups stack's
  two, making six, and the note went stale with nothing noticing. `findRefs()` scans on every run and
  treats an empty result as a hard failure — a promoter that silently matches zero refs is
  indistinguishable from one that worked.

The promotion PR carries no `[skip ci]`, unlike cd-deploy's promote commit: `app-e2e` running on the
ref change is what makes proposing it automatically safe, and
`scripts/__tests__/minio-promote.guard.test.mjs` fails if `infrastructure-as-code/docker/**` ever
leaves app-ci's `app` paths filter (the item #535 hazard, arriving through a new door).

#### The minio update types are calendar arithmetic, not semantics

The regex versioning maps year→major, month→minor, day→patch. A January release will report **major**
because the year advanced, not because anything broke. Order these correctly; do not read the label
as a risk signal the way you would for `opa` or `unleash`. (`loose` was preferred and cannot parse
these tags at all — measured against renovate@44's own dist, its `_parse` returns null for anything
beginning `RELEASE.`, which is invisible rather than unordered.)
<!-- history:end -->

## The gate

`blocking = FIXABLE Critical` (a `FixedVersion` exists upstream). Unfixable Critical and all Medium/Low are **report-only warnings** — a bump can't clear an unfixable CVE, so it must not wedge the gate (same intent as the `--ignore-unfixed` `cd-deploy` used to pass — it now runs this same gate). The gate fails on any blocking finding not covered by a **live** (non-expired) allowlist entry.

## Allowlist-as-baseline (`security/infra-images/allowlist.yaml`)

The allowlist **is** the accepted baseline — suppression is gate-only; findings stay visible in `findings.json`. Entry shape:

```yaml
- image: '^quay\.io/keycloak/keycloak:26\.7\.3@sha256:0123456789ab'   # regex vs the scanned repo:tag@sha256:…
  id: 'CVE-2026-1234'             # regex vs advisory id
  justification: 'awaiting Renovate bump to keycloak:26.6.0'
  addedBy: 'steve'
  expiry: '2026-09-01'           # optional; past-expiry stops suppressing (forces re-triage)
```

All four of `image`/`id`/`justification`/`addedBy` are required; a blank field or invalid regex is a gate error.

**Since item #1130 the `image` key must be anchored and digest-pinned** — it must start with `^` and
contain `@sha256:<at least 12 hex>`, or the gate refuses the whole allowlist as a gate error. Unanchored,
a key also matches any image whose *name* contains it; tag-only, it carries an acceptance made for one
set of bytes over to every rebuild of that tag. A digest key is re-evaluated by every digest bump, which
is the point: the acceptance is about the bytes someone triaged. The three entries that did not meet it
were re-keyed mechanically on 2026-11-24 to the digest pulled that day (behaviour unchanged until the
next bump). The section below predates the rule; its version-keying argument still holds, and the
digest is now required on top of it.

### Key a suppression to a VERSION, so an upgrade can discharge it

`image` is matched as an **unanchored** regex against the full scanned reference. That one property
decides whether a suppression can ever end:

- `hashicorp/vault:1\.18` still matches `hashicorp/vault:1.18@sha256:…` — appending a digest does
  **not** break a key — but stops matching `1.21`. When PR #289 bumped vault, five Criticals
  surfaced: a dischargeable key doing its job, loudly.
- A bare repository name (one object-store image's entry was keyed that way) matched **every tag of
  that image that will ever exist**. It could not stop matching, so it suppressed the advisory it was written for *and every future one in
  the same image*, silently and permanently.

The second shape is not an accepted risk with a review date, it is a permanent hole. Feature 063
re-keyed the three such entries (`grafana/otel-lgtm` and the two object-store images) to their pinned
versions, and `infra-image-scan.test.mjs` now asserts both directions for them: each key still
matches the reference in the compose files today, **and** stops matching a later version.

**Re-keying is required whenever a pinned tag changes**, not optional tidy-up. An entry keyed to the
old tag matches nothing after the bump, the finding it covered becomes un-allowlisted, and the gate
blocks — while reporting the entry only as a `STALE ENTRIES` line (its old ref is no longer in the
repository; an `UNMATCHED ENTRIES` line before item #1136), which reads like housekeeping rather than
like the cause. Check that line before assuming a new CVE appeared.

### A "later version" fixture must be DERIVED from the pin (item #561)

The second direction above needs a reference that is *not* today's pin. That reference was once a
hand-written map of "next versions", and the 2026-09-25 base-image bump silently broke it:

- `unleash-server` moved 8.1.0 → 8.2.0, which was the map's own "next" value, so the fixture now
  equalled the pin.
- `otel-lgtm` moved past the map's value, so the fixture now pointed at an *older* version.

Nothing failed. That branch of the test runs only for repositories that carry an allowlist entry, and
neither did at the time. The first correctly keyed unleash entry would then have been accused of
being a floating key that no upgrade could discharge. The obvious way to make that test green is to
widen the key into a span, which is exactly what the guard exists to prevent.

`nextRefFor` in `infra-image-scan.test.mjs` now increments the last number of the **actual pin**, and
asserts that the derived reference differs from the pin. That second assertion is what makes it
impossible for the conditional branch to pass vacuously. Two rules generalise from this:

- A fixture describing "a later version of what we pin" is derived from the pin, never written beside
  it. A bump invalidates a literal without failing anything.
- A conditionally reached assertion needs a self-check on its own fixture, because green does not
  mean the assertion ran.

A tag with no number in it (the `rust:alpine3.21` shape) cannot be bumped this way. The helper fails
loudly for it with a message asking for a declared exception, and none of today's version-keyed
repositories has that shape.

### A version-keyed entry cannot be re-keyed on `main` and in the bump PR at once

The rule above has a corollary that is easy to walk into, and it cost PR #362 ten findings on
2026-09-09. A version-keyed entry names **one** version, but during a bump two are live: `main` still
references the old tag, the Renovate branch references the new one. Whichever single version the key
names, **the other side blocks** — key it to the old one and the bump PR is red; key it to the new one
and `main` is red, including every unrelated PR, because `infra-image-scan / infra-image-scan*` is
required by a glob that matches the push-event context too.

The two obvious escapes are both wrong. Landing the re-key inside the Renovate branch does not
survive: Renovate force-pushes the branch when it regenerates, and with `rebaseWhen: conflicted` a
hand commit is either clobbered or blocks the regeneration. Widening the key to `0\.32\..*` re-creates
the permanent hole the section above exists to prevent.

What works is an **enumeration spanning the transition**, narrowed on merge:

```yaml
- image: 'grafana/otel-lgtm:0\.32\.[01]'   # 0.32.0 on main, 0.32.1 in PR #362
- image: 'postgres:18\.[36]-alpine3\.23'   # 18.3 on main, 18.6 in PR #362
```

Both sides go green, and the entry is still discharged by an upgrade (`0.33.0` stops matching), which
is the property `scripts/__tests__/infra-image-scan.test.mjs` asserts. Write the narrowing into the
justification — an enumeration left to grow one version at a time becomes the wildcard by instalments.

Do this only when the bump is **not** the remediation. Where the new version actually clears the
advisory, the entry is deleted rather than widened, and it is deleted *when the bump lands* — opa
1.20.2 clears CVE-2026-56854, so its entry stays keyed to `1\.20\.1` and is removed with PR #362.

### Triaging an advisory you cannot scan

**Scan it first — this section is the fallback, not the default.** The claim this section used to
open with ("Trivy is absent from the dev container, so an image can rarely be re-checked here") was
wrong, and contradicted the recipe two sections above. Trivy runs here from its own image; what is
absent is the *binary on PATH*, which is not the same thing. Corrected 2026-09-14 after a full local
sweep of all 19 pulled images re-triaged both expiring cohorts (items #406/#329) — including
Keycloak 26.7.3, the very image the worked example below had been unable to measure.

That correction matters because the wrong version of this claim propagated: several allowlist
justifications cited "Trivy is absent from this dev container" as the reason a finding was *inferred*
rather than measured, and one of those inferences (26.7.2) stood for four days when a scan was
available the whole time. **An inference is owed only when a measurement is genuinely unavailable**,
and the bar for "unavailable" is a pull that fails, not a missing binary.

The genuine cases remain, and they are narrower than they look:

- the image is **not pullable** — a private registry the keyless scanner has no credential for
  (our own built images, scanned by cd-deploy instead), or a tag upstream has deleted;
- **disk headroom** will not take a multi-GB pull. This is the constraint ADR-0002 and feature 071
  actually recorded, alongside the PATH observation — the host was at 92% with 7.9 GB free. Check
  before assuming it still binds;
- you want a verdict on a *sibling* version: the scan covers what the Renovate branch references,
  while `main` runs the version before it. Note this one is usually **not** a real block — a sibling
  release tag is normally pullable and can simply be scanned, as 26.7.3 was.

When one of those does apply, read the version from the **build definition of the release**, not from
the image. Keycloak
26.7.2-vs-26.7.3 (netty, CVE-2026-75595) resolved in one request: netty is not declared in Keycloak's
own POM — Quarkus pins it — and both release tags' root `pom.xml` declare `<quarkus.version>3.33.3.1`,
so the two carry the same netty and the un-scanned 26.7.2 is affected identically.

Two constraints on that move, both measured 2026-09-10:

- **Maven Central is not on the egress allowlist** (`repo1.maven.org` and `search.maven.org` both fail
  to connect, curl exit 000 — not a 403). `raw.githubusercontent.com` **is** reachable, so read the
  release tag's POM from the project's own repository instead.
- Say which it was. This is an inference from the build definition, **not** a scan of the image, and
  the justification must record that distinction — the whole class of wrong turns this repository
  keeps paying for is a description standing in for a measurement.

Prefer the direction that fails safe. An allowlist key covering a ref that turns out clean suppresses
nothing extra (it still counts as matched via the version that *did* produce the finding); a key that
omits an affected ref blocks the board.

### Seeding the baseline (first landing — on CI)

Trivy isn't local, so seed from the **first Linux/CI scan** (feature-033 platform lesson):

1. Land with an **empty** allowlist. The CI job runs `--emit-allowlist`, writing `security/infra-images/reports/allowlist.proposed.yaml` (every current blocking finding as a ready-to-paste entry).
2. Retrieve the report from the CI run (the reports dir is gitignored; pull it from the runner — the artifact is uploaded as `infra-image-scan-report`, or read it from the runner workspace over SSH).
3. Triage each blocking finding into `security/infra-images/allowlist.yaml` (justification referencing the responsible base-image bump; `expiry` where a bump is imminent).
4. Re-run the gate → green. Every entry maps to a real, still-visible finding (no phantom suppressions).

## Remediation (Renovate owns it)

A finding is fixed by a **Renovate base-image bump** (bump the pinned tag/digest). After the bump lands and the scan re-runs, **delete** the finding's allowlist entry — the gate stays green and a regression re-blocks. The scan does not bump anything itself.

## It is a required check

The `infra-image-scan / infra-image-scan` context is required on `main` by branch protection, through a glob that
also matches the push-event context (see "A green `infra-image-scan` usually proves nothing" above). The
**scheduled** sweeps are not a PR gate: a sweep's verdict is posted as the `infra-image-scan/weekly` commit status
(item #485), and its failure also shows on the Actions list. Branch protection is configured by an operator in Forgejo (repo →
Settings → Branches); the agent cannot change it.
