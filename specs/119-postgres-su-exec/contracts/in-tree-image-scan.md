# Contract: scanning an image built in the tree

## Scanner partition (feature 069's invariant: every image is scanned by exactly one scanner)

| Image | Who scans it |
| --- | --- |
| Third-party `image:` refs | the sweep (`infra-image-scan` job, `ubuntu-latest`) |
| cd-deploy's six images (`BUILT_IMAGE_NAMES`) | cd-deploy |
| `mcm-postgres` (`IN_TREE_IMAGE_NAMES`) | the `in-tree-image-scan` job (`kvm`) |

`enumerateImages` skips both name lists. A unit test asserts that `image: mcm-postgres:18` is not
enumerated, and that a different local-looking name still is (the list is by name, not by shape).

## The `in-tree-image-scan` job

- Runs when the sweep runs: infra paths changed on a pull request, or any push/schedule/dispatch.
- Builds through `pnpm nx postgres-image infrastructure-as-code` (`docker build -t mcm-postgres:18
  infrastructure-as-code/docker/postgres`).
- Judges with `node scripts/infra-image-scan.mjs --image mcm-postgres:18` and then
  `node scripts/check-infra-image-findings.mjs`: the same Trivy pin, severity map and allowlist as the sweep.
- Host-runner rules: job-private `DOCKER_CONFIG`, Trivy binary and `TRIVY_CACHE_DIR` under `runner.temp`,
  job-private pnpm, all removed in `always()` steps. Nothing written under `$HOME`.
- Removes the image it built at the end, so the shared daemon does not accumulate copies.

## The required `infra-image-scan` job

- `needs: [changes, in-tree-image-scan]` and `if: always()`.
- First step: fail unless `needs.in-tree-image-scan.result` is `success`, or `skipped` while
  `RUN_SCAN` is false. A cancelled, failed or skipped-when-it-should-have-run in-tree job fails the
  required context, so the context's name and meaning are unchanged for branch protection.
