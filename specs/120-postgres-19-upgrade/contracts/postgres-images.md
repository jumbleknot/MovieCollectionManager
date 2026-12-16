# Contract: the in-tree PostgreSQL images

- **Name ↔ major.** `mcm-postgres:<M>` is built only from a Dockerfile whose single `FROM` is
  `postgres:<M>[.x]-alpine<y>@sha256:<64 hex>`. The guard `scripts/__tests__/postgres-image.guard.test.mjs` holds
  the tag → directory table and fails on any mismatch, on a tag in compose that the table lacks, and on a
  service that builds from another tag's directory.
- **Hardening (from feature 119), per Dockerfile.** gosu is deleted from `/usr/local/bin`, and nothing is written
  back there. su-exec is linked at `/usr/local/sbin/gosu`. The build asserts that it resolves and drops to uid
  70. There is no USER, ENTRYPOINT, CMD, VOLUME or PGDATA override.
- **Build.** `pnpm nx postgres-image infrastructure-as-code` builds every tag in the table. Compose builds the tag
  its services name (`build:` + `pull_policy: build`).
- **Scan.** The `in-tree-image-scan` job (kvm) runs, for each tag: the build, then
  `node scripts/infra-image-scan.mjs --image mcm-postgres:<M>`, then `node scripts/check-infra-image-findings.mjs`.
  An `always()` step runs `docker image rm -f` on every tag. The required `infra-image-scan` context depends on
  the job, as in feature 119. `IN_TREE_IMAGE_NAMES` stays `['mcm-postgres']`: the name, not the tag.
- **Renovate.** `infrastructure-as-code/docker/postgres/Dockerfile` is held at `<19` by a rule scoped to that file.
  All other postgres refs keep the stateful-datastore major-approval gate.
