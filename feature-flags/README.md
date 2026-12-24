# Feature flag records

One YAML record per runtime feature flag, `feature-flags/<name>.yaml`, validated by [`schema.json`](schema.json) and
by the gate `scripts/check-feature-flags.mjs` (the required `guardrails / naming` job). Feature 122; the design is in
[`specs/122-governed-feature-flags/`](../specs/122-governed-feature-flags/).

A flag's **state** (on, off, for whom, which variant) lives in Unleash and changes there, with no deployment: see the
operator runbook [`docs/runbooks/feature-flags.md`](../docs/runbooks/feature-flags.md). Its **record** (kind, reason,
declared default, removal date) lives here and changes only by pull request. When Unleash cannot answer (down, not yet
fetched, or the flag missing there), every part uses the record's **declared default**.

## Kinds

| Kind | Use it for | `default` | `removal` | `variants` |
|---|---|---|---|---|
| `release` | a new user-visible feature or a risky change, shipped off and switched on later | `on` or `off` (normally `off`) | required | not allowed |
| `experiment` | comparing two variants of one behaviour | one of the two variants | required | exactly two, e.g. `[control, compact]` |
| `kill-switch` | an operational off switch that stays for good | `on` or `off` | not allowed | not allowed |

`reason.category` must match the kind: `new-user-visible-feature` or `risky-change` for a release (`risky-change`
also needs `reason.guards-against`), `experiment` for an experiment, `operational-kill-switch` for a kill switch.

## Add a flag

1. Answer the **Feature Flag Decision** section of the spec and plan (every spec after 122 has one; the gate's
   `flag-decision` rule).
2. Write the record. The name is `mcm.<area>.<name>` in lower case (`mcm.test.*` is reserved for fixtures):

   ```yaml
   name: mcm.shelf.new-layout
   kind: release
   reason:
     category: new-user-visible-feature
     summary: "The redesigned shelf, released to the Product Owner first."
   parts: [app, bff]          # every part whose code asks this flag
   default: "off"             # what every part uses when Unleash cannot answer
   created: 2027-01-04        # today: within 2 days of the commit that adds the record
   removal: 2027-02-03        # at most 30 days after created
   spec: specs/130-new-shelf
   ```

3. Generate the per-part registries and commit them with the record:

   ```bash
   node scripts/generate-feature-flags.mjs        # --check verifies without writing
   ```

   | Part | Generated constants | Ask with |
   |---|---|---|
   | app | `frontend/mcm-app/src/utils/feature-flags.generated.ts` | `useFeatureFlags().isOn(FLAG_…)` / `.variant(FLAG_…)` (`@/hooks/use-feature-flags`) |
   | BFF | the same module | `isOn(FLAG_…, { userId })` / `variant(…)` from `@/bff-server/feature-flags`; a guarded route returns `featureUnavailable(FLAG_…, ctx)` |
   | mc-service | `backend/mc-service/src/adapters/feature_flags/registry.rs` | `is_on(flags, &FLAG_…, &ctx)` / `variant(…)` from `application::feature_flags`; a guarded route answers `api::feature_unavailable` |
   | assistant | `agents/movie-assistant/src/flag_registry.py` | `flags.is_on(FLAG_…, user_id=…)` / `flags.variant(…)` |

   The constant is the name without `mcm.`, upper-cased, with dots and dashes as underscores: `mcm.shelf.new-layout`
   is `FLAG_SHELF_NEW_LAYOUT`. Never write a flag's name as a string in product code (`literal-flag-name`), and never
   use a constant in a part its record does not list (`unknown-constant`).

4. Once the PR merges, create the flag in Unleash (production: switched **off**); the runbook walks through releasing
   it.

The evaluation context is always the caller's Keycloak `sub` as `userId`, never an email or username.

## Test both states, one flag at a time

Each part that asks a flag needs tests of **both** states (for an experiment, of each variant), and each such test
names the state it fixes with a marker in its title: `[flag:<name>=on]`, `[flag:<name>=off]` or
`[flag:<name>=<variant>]`. The gate counts the markers per part (`both-states`) and fails a test carrying two
(`combination`): flags are tested one at a time, never in combinations.

| Part | Fix one flag for one test |
|---|---|
| app (components) | mock `useFeatureFlags` to return the state |
| BFF | `withFlag(FLAG_…, 'on' \| 'off' \| { variant })` from `@/bff-server/feature-flag-provider`; cleared after each test |
| mc-service | `FixedFlags::new(inner).fix(&FLAG_…, FlagState::On \| Off \| Variant(..))` |
| assistant | the `fixed_flag` pytest fixture: `fixed_flag(FLAG_…, "on" \| "off" \| {"variant": name})` |

Test code may use the fixture flags `mcm.test.sample` (release) and `mcm.test.layout` (experiment) from the
test-support registries; their records are in `scripts/__tests__/fixtures/feature-flags/`.

## Lifecycle and limits

- **Removal date**: a release or experiment record has a `removal` at most **30 days** after `created`
  (`removal-limit`). By then the flag is on for everyone and its code is removed, or the feature is removed.
- **Overdue**: from the day after `removal`, the gate warns on every PR for **7 days**, then **fails** PRs (`overdue`)
  until the flag is removed or extended. Pushes to `main` and Renovate's dependency PRs only ever warn.
- **Extend once**: when more time is genuinely needed, add an `extension` and move `removal` at most **30 days** past
  `extension.from`, and never more than **60 days** after `created` (`extension`). An urgent fix that meets a failing
  gate is unblocked the same way, with this change in the same PR:

  ```yaml
  removal: 2027-03-05
  extension:
    from: 2027-02-03
    reason: "The PO is still checking the new shelf on mobile; release decision on 2027-03-01."
  ```

- **Remove**: delete the record, regenerate, and delete every reference to its constant (a constant with no record
  fails `unknown-constant`). Keep the tests of the state that stays, without their markers. Then archive the flag in
  Unleash.
- `created` never changes once the record is added (`created-immutable`). Kill switches have no removal date.

The rule names in brackets are what the gate prints; `node scripts/check-feature-flags.mjs` runs it locally.
