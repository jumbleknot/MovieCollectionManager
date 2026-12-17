# Quickstart: validating feature 120

## US1: the 19 image, with no database moved

As of US1. Since US6 the target builds `mcm-postgres:19` alone, and `postgres-major-rehearsal` is retired (its
result is research R8); the rest of this block still holds.

```bash
pnpm nx postgres-image infrastructure-as-code            # builds mcm-postgres:18 and mcm-postgres:19 (US1); :19 only (US6)
docker run --rm --entrypoint sh mcm-postgres:19 -c \
  'postgres --version; ls /usr/local/bin/gosu; command -v gosu; gosu postgres id -u'
# → PostgreSQL 19.x · "No such file" · /usr/local/sbin/gosu · 70
node scripts/infra-image-scan.mjs --image mcm-postgres:19 && node scripts/check-infra-image-findings.mjs
# → 0 blocking · "Infra-image gate passed"   (Trivy from PATH; docs/runbooks/infra-image-scanning.md shim)
pnpm nx postgres-major-rehearsal infrastructure-as-code
# → "rehearse: 18 -> dump -> 19 restore matched, and the 18 volume rolled back unchanged"
node --test scripts/__tests__/postgres-image.guard.test.mjs scripts/__tests__/in-tree-image-scan.guard.test.mjs \
  scripts/__tests__/renovate-workflow.guard.test.mjs
git grep -n 'mcm-postgres:19' -- 'infrastructure-as-code/**/compose*.yaml'   # → nothing in US1
docker image rm mcm-postgres:19
```

## US2-US5: one stack

Follow that stack's runbook section locally, against a local copy of the stack seeded with representative
data. The shape is contracts/stack-move.md. Then run the CI tier that starts that database:

| Stack | Local check | CI tier |
| --- | --- | --- |
| dev-usage | `pnpm nx dev-usage-integration infrastructure-as-code` | `app-ci / dev-usage-integration` |
| agents | an assistant turn on an existing thread | `app-ci / app-e2e` |
| observability | Unleash flags and counts; a Langfuse trace | none (operator check) |
| auth | sign-in; realm counts | `app-ci / app-e2e` |

## US6: retire 18

```bash
git grep -n 'mcm-postgres:18\|docker/postgres/' -- ':!specs/' ':!**/CHANGELOG*'   # → nothing current
```

"Nothing current" means no hit states present procedure: guard history comments, the retired-name assertions,
the pre-flight lines of the finished one-time move sections, and the 19 Dockerfile's header (left untouched so the
retirement PR changes no stack's build context) are history.
