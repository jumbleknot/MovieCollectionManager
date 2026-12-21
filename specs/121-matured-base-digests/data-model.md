# Data model: Matured base-image digests (feature 121)

## Digest record file — `records/<registry>/<repository>/<tag>.json` on branch `renovate-digest-record`

One file per image tag, with two lists: `history`, the append-only canonical record, and `releases`, the list Renovate
reads, **rebuilt each run** from the `history` entries whose digest the registry still serves (FR-004). Renovate's
custom-datasource schema is a non-strict `z.object`, so it reads `releases` and drops `history` and `image`
([contracts/digest-record.schema.json](contracts/digest-record.schema.json)). Each list item is a **digest record
entry** (spec Key Entities).

| Field | Type | Rule |
|---|---|---|
| `image` | string | `registry/repository:tag` as written in the pin, normalised (Docker Hub `library/` explicit) |
| `history[]` | array | append-only, in append order (not necessarily by `version`: a stamp is `max(push, first-seen)`, which missed runs can reorder); an entry is never changed or removed |
| `releases[]` | array | derived each run: the `history` entries whose digest the registry still serves (a `HEAD manifests/<digest>` answering 200), same fields; never edited by hand |
| `releases[].version` | string | the **stamp**, `^\d{14}$`, `YYYYMMDDHHMMSS` UTC = `max(pushedAt, firstSeenAt)` (research R5) |
| `releases[].digest` | string | `^sha256:[0-9a-f]{64}$`, the tag's index digest when recorded; unique within the file |
| `releases[].releaseTimestamp` | string | ISO-8601 of the same instant as `version` — what `minimumReleaseAge` ages |
| `releases[].pushedAt` | string \| null | registry push time; `null` when the registry gives none |
| `releases[].firstSeenAt` | string | when the recorder first saw this digest under this tag |
| `releases[].source` | `"registry"` \| `"config-created"` | `config-created` only for the entry the recorder appends when it first sees a served pin whose digest is not yet recorded; its `version` is the pin's stamp (R5) |

The `releases[].…` rows define the entry fields for both lists.

**Invariants** (unit-tested): an existing `history` entry is never changed or removed (FR-001); `digest` unique within
`history`; `version` and `releaseTimestamp` agree; `releases ⊆ history`; every served pin's digest has a `history`
entry once the recorder has run, so its stamp can be checked against that entry (a rollback upstream re-pushes an old
digest, which is already recorded and unchanged).

## Run log — `records/_runs.json` on the same branch

`runs[]`, newest first, at most 30: `{ at, outcome: "ok"|"partial"|"failed", recorded: n, errors: [{ image, reason }] }`.
`failed` means no image could be recorded; `recorded` counts changed record files. Text that is not a run log is replaced. Read by the
weekly digest (FR-007, FR-010).

## Served pin — in a Dockerfile or compose file on `main`

```
# renovate-matured: <stamp>
<FROM | image:> <registry/repository>:<tag>@sha256:<64 hex>
```

State: **served** (stamp line directly above; once the record holds the pin's digest, the stamp equals that entry's
`version`, research R2; `restamp` checks that, and the offline gate checks presence, format and agreement between pins) or
**excluded** (listed in `.forgejo/matured-digest-exclusions.json` with a reason). Anything else fails the gate (FR-008).

Transitions: Renovate's record-served update rewrites digest + stamp together; a docker-manager tag change triggers
`restamp` (R9); a human edit must restamp (`node scripts/digest-recorder.mjs restamp --write`) or the gate fails.

## Exclusion list — `.forgejo/matured-digest-exclusions.json`

`{ "exclusions": [{ "image": "registry/repository:tag", "reason": "…" }] }` — `reason` non-empty.
