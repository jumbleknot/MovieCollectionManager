# Contract: Renovate configuration for record-served pins

Pinned by `scripts/__tests__/matured-digest-config.guard.test.mjs` (research R8). **As built** (2026-12-21); where this
differs from the plan, the reason is in research R12.

## customManagers (one entry)

- `customType: regex`; `managerFilePatterns`: every Dockerfile spelling and `*compose*.ya?ml`, the inventory's files
- one `matchStrings`: the stamp line, then the pin line (`FROM`, `COPY --from=` or `image:`). Its groups `registry`, `namespace`,
  `repository` and `tag` feed the templates; `currentValue` is the stamp, `currentDigest` the digest
- `datasourceTemplate: custom.digest-record`; `versioningTemplate: regex:^(?<patch>\d{14})$`
- `packageNameTemplate`: the record's path, `<registry>/<repository>:<tag>` with `docker.io` and `library/` filled in
  (item #1336). `depNameTemplate` stays the image as written
- no URL (item #1336; it was a `registryUrlTemplate` reading `?ref=renovate-digest-record`, the branch by name). The URL
  is set in `renovate.yml`, the only place that knows the commit the recorder verified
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
- `RENOVATE_CUSTOM_DATASOURCES` (item #1336): `digest-record.defaultRegistryUrlTemplate` =
  `<server>/api/v1/repos/<repository>/raw/records/{{{replace ':' '/' packageName}}}.json?ref=<steps.digest-record.outputs.ref || unverified>`.
  and `format: "json"`: the WHOLE entry. renovate.json defines no `digest-record` (amended 2026-12-26): Renovate merges
  `customDatasources` one level deep, so a repository entry replaced this one, URL and all, and every lookup answered
  no-result. `check-matured-digest-coverage.mjs` refuses one

## Reading at a verified commit (item #1336)

- The recorder step (`id: digest-record`) outputs `ref`, the commit Renovate reads, only when every one of the
  branch's 50 newest commits is the bot's and every record file it read is valid JSON and passes `validateRecord`.
  The ref is the commit the run wrote, or else the head it checked. A failed write still serves the checked head.
- **No verified commit → Renovate reads no record that run.** The URL's ref is `unverified`, which names no commit,
  so every record lookup fails, no record-served digest is proposed, and the pins stay where they are. Lookup failures
  show on the Dependency Dashboard, and the recorder's log says why. The docker managers still move tags.
- **A failed protection check does not withhold the ref.** `/branch_protections` answers 403 to non-admins, and the
  recorder's token is the bot's, a Write collaborator. So the protection is checked weekly by
  `scripts/renovate-health.mjs` (admin token), in the digest's **Matured digests** section. A missing, loosened or
  unreadable protection is a ⚠️ there, and it marks the recorder as needing a look in the digest's header.
- Residual: the `restamp` post-upgrade task still reads the branch by name with git (it runs inside Renovate's
  clone, which is given no ref). It validates every record it reads and only writes the stamp of the digest Renovate
  already chose.
