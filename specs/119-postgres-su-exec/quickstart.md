# Quickstart: validating the PostgreSQL variant

Run from the repository root of a worktree. Steps 1 to 4 need a Docker daemon (the dev container's
works). Step 5 happens after merge.

## 1. Build and inspect the variant

```bash
pnpm nx postgres-image infrastructure-as-code
docker run --rm --entrypoint sh mcm-postgres:18 -c \
  'test ! -e /usr/local/bin/gosu && readlink /usr/local/sbin/gosu && gosu postgres id -u'
```

Expected: `/sbin/su-exec`, then `70`. The build itself fails if either is wrong.

## 2. Scan it with the gate's own pipeline

```bash
node scripts/infra-image-scan.mjs --image mcm-postgres:18
node scripts/check-infra-image-findings.mjs
```

In the dev container, Trivy needs the ghcr DB mirrors and runs from its own image
(`docs/runbooks/infra-image-scanning.md`, "In the dev container"). Expected: 0 fixable Critical, no
CVE-2025-68121, gate exit 0.

## 3. Rehearse the data-volume move

For each production base (`postgres:18.7-alpine3.23@sha256:339a86bf…` and
`postgres:18-alpine@sha256:0115267a…`): create a volume with the base, write rows, remove the container,
start the same volume on `mcm-postgres:18`, and compare:

```bash
pnpm nx postgres-volume-rehearsal infrastructure-as-code --output-style=static
```

Expected: identical row count and checksum, and the variant's log says "Skipping initialization".

## 4. Run the tiers that start PostgreSQL

```bash
node --test scripts/__tests__/postgres-image.guard.test.mjs scripts/__tests__/langfuse-postgres-shared-pin.guard.test.mjs scripts/__tests__/infra-image-scan.test.mjs
node --test scripts/__tests__/*.test.mjs        # watch the skip count: it must not grow
pnpm nx dev-usage-integration infrastructure-as-code --output-style=static   # MCM_REQUIRE_LIVE_STACK=1
```

CI covers the Keycloak-backed app-ci jobs and the new `in-tree-image-scan` job.

## 5. After merge: production

Merging redeploys prod. Confirm:

- the cd-deploy run's post-deploy health probe passed (`node scripts/ci-status.mjs`): Keycloak issuer and app health;
- `node scripts/cc-usage.mjs doctor` reaches the production usage store (dev-usage);
- the assistant answers a turn (agent store);
- Langfuse and Unleash report healthy on their admin ports.

On any failure: revert the merge. The volumes were not migrated, so the official image starts on them
again (data-model.md, state transitions).
