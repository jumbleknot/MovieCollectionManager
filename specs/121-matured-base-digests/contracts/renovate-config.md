# Contract: Renovate configuration for record-served pins

Pinned by `scripts/__tests__/renovate-workflow.guard.test.mjs` additions (research R8).

## customManagers (one entry)

- `customType: regex`; `managerFilePatterns`: the Dockerfiles and compose files of the inventory
- `matchStrings`: `# renovate-matured: (?<currentValue>\d{14})\n(?<indent>\s*)(?<prefix>FROM |image: )(?<packageName>(?<depName>[^:\s@]+):[^@\s]+)@(?<currentDigest>sha256:[0-9a-f]{64})`
  (group names other than Renovate's own are written through the template, not captured as fields — final form fixed in
  implementation and pinned by the guard)
- `datasourceTemplate: custom.digest-record`
- `versioningTemplate: regex:^(?<major>\d{8})(?<minor>\d{6})$`
- `autoReplaceStringTemplate`: rewrites the stamp line to `{{{newValue}}}` and the digest to `{{{newDigest}}}`, keeping
  prefix, image and tag

## customDatasources

- `digest-record.defaultRegistryUrlTemplate`:
  `{{endpoint}}/{owner}/{repo}/raw/branch/renovate-digest-record/records/{{registry}}/{{repository}}/{{tag}}.json`
  (path built from `packageName`; exact Handlebars fixed in implementation)
- format `json` (default): Renovate reads `releases`; the extra top-level `image` and `history` are dropped by its
  non-strict schema

## packageRules

1. `matchDatasources: ["custom.digest-record"]` → `groupName: "digest pins"`, `minimumReleaseAge: "3 days"`,
   `internalChecksFilter: "strict"`, no `minimumReleaseAgeBehaviour` override (FR-009).
2. `matchDatasources: ["docker"]`, `matchUpdateTypes: ["digest"]`, `matchPackageNames`: every served image → `enabled: false`.
3. docker-manager updates of served images → `postUpgradeTasks: node scripts/digest-recorder.mjs restamp --write`
   (and the command added to `RENOVATE_ALLOWED_COMMANDS` in renovate.yml).

## hostRules

The forge host with `allowInternal: true` (Renovate 45 warns that `internalHostAccess=block` will refuse it).
