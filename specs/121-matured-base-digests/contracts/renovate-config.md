# Contract: Renovate configuration for record-served pins

Pinned by `scripts/__tests__/matured-digest-config.guard.test.mjs` (research R8). **As built** (2026-12-21); where this
differs from the plan, the reason is in research R12.

## customManagers (one entry)

- `customType: regex`; `managerFilePatterns`: every Dockerfile spelling and `*compose*.ya?ml`, the inventory's files
- one `matchStrings`: the stamp line, then the pin line (`FROM`, `COPY --from=` or `image:`). Its groups `registry`, `namespace`,
  `repository` and `tag` feed the templates; `currentValue` is the stamp, `currentDigest` the digest
- `datasourceTemplate: custom.digest-record`; `versioningTemplate: regex:^(?<patch>\d{14})$`
- `registryUrlTemplate`:
  `{{{endpoint}}}api/v1/repos/jumbleknot/mcm/raw/records/<registry>/<repository>/<tag>.json?ref=renovate-digest-record`
- no `autoReplaceStringTemplate`

## customDatasources

- `digest-record: { format: json }`. Renovate reads `releases`; its non-strict schema drops `image` and `history`

## packageRules

1. `matchDatasources: ["custom.digest-record"]` → `groupName: "digest pins"`, `prPriority: 2`, `automerge: false`,
   `minimumReleaseAge: "3 days"`, `internalChecksFilter: "strict"`, `commitMessageExtra: ""`, and `prBodyDefinitions` that show the
   digests with the update type `digest`. It sits with the other group rules, so a later hold wins.
2. `matchManagers: ["dockerfile", "docker-compose"]`, `matchUpdateTypes: ["digest"]` → `enabled: false`,
   `minimumReleaseAgeBehaviour: "timestamp-required"`, after the item #412 rule. An excluded image needs a later rule that enables it.
3. `matchManagers: ["dockerfile", "docker-compose"]` → `postUpgradeTasks`: `node scripts/digest-recorder.mjs restamp --write`, once per
   branch, committing Dockerfiles and compose files.

## renovate.yml (global settings)

- `RENOVATE_ALLOWED_COMMANDS`: exactly the two command lines
- `RENOVATE_HOST_RULES`: the bot's token for host type `custom`, on this repository's `/raw/` API path only
