# Data model: Matured base-image digests (feature 121)

## Digest record file — `records/<registry>/<repository>/<tag>.json` on branch `renovate-digest-record`

One file per image tag. Served verbatim to Renovate as a custom-datasource release list
([contracts/digest-record.schema.json](contracts/digest-record.schema.json)).

| Field | Type | Rule |
|---|---|---|
| `image` | string | `registry/repository:tag` as written in the pin, normalised (Docker Hub `library/` explicit) |
| `releases[]` | array | append-only; ordered by `version` ascending |
| `releases[].version` | string | the **stamp**, `^\d{14}$`, `YYYYMMDDHHMMSS` UTC = `max(pushedAt, firstSeenAt)` (research R5) |
| `releases[].digest` | string | `^sha256:[0-9a-f]{64}$`, the tag's index digest when recorded; unique within the file |
| `releases[].releaseTimestamp` | string | ISO-8601 of the same instant as `version` — what `minimumReleaseAge` ages |
| `releases[].pushedAt` | string \| null | registry push time; `null` when the registry gives none |
| `releases[].firstSeenAt` | string | when the recorder first saw this digest under this tag |
| `releases[].source` | `"registry"` \| `"config-created"` | `config-created` only for a bootstrap pin entry (R5) |

**Invariants** (unit-tested): an existing entry is never changed or removed (FR-001); `digest` unique; `version` and
`releaseTimestamp` agree; `version ≥` every earlier entry's `version` is NOT required (a rollback upstream re-pushes an
old digest, which is already recorded and unchanged).

## Run log — `records/_runs.json` on the same branch

`runs[]`, newest first, at most 30: `{ at, outcome: "ok"|"partial"|"failed", recorded: n, errors: [{ image, reason }] }`.
Read by the weekly digest (FR-007, FR-010).

## Served pin — in a Dockerfile or compose file on `main`

```
# renovate-matured: <stamp>
<FROM | image:> <registry/repository>:<tag>@sha256:<64 hex>
```

State: **served** (stamp line directly above, stamp equals the record's version for that digest, research R2) or
**excluded** (listed in `.forgejo/matured-digest-exclusions.json` with a reason). Anything else fails the gate (FR-008).

Transitions: Renovate's record-served update rewrites digest + stamp together; a docker-manager tag change triggers
`restamp` (R9); a human edit must restamp (`node scripts/digest-recorder.mjs restamp --write`) or the gate fails.

## Exclusion list — `.forgejo/matured-digest-exclusions.json`

`{ "exclusions": [{ "image": "registry/repository:tag", "reason": "…" }] }` — `reason` non-empty.
