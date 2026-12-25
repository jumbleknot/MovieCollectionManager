# Runbook — Operating feature flags in production (Unleash)

Feature **122**. This runbook is for the person who switches flags in production. To add, extend or remove a flag in
code, see [`feature-flags/README.md`](../../feature-flags/README.md). The decisions behind this runbook are in
[research R5](../../specs/122-governed-feature-flags/research.md) (operating flags and the audit trail).

A flag's **state** (on, off, for whom) lives in Unleash. Its **record** (kind, reason, declared default, removal date)
lives in the repository under `feature-flags/` and changes only by pull request. When Unleash cannot answer, every part
uses the declared default. Switching a flag here needs no deployment.

## Where Unleash is

| What | Value |
|---|---|
| UI | `http://<prod-host>:19050`, over the tailnet only (reserved port range, see [prod-reboot-resilience.md](prod-reboot-resilience.md)) |
| Stack | `prod-observability`, service `unleash-service` (compose: `infrastructure-as-code/docker/observability/compose.prod.yaml`) |
| Environment to change | **production**. The `development` environment is not read by any production part. |
| Who reads it | `prod-mcm-bff`, `prod-mc-service` and `prod-movie-assistant`, by name (`unleash-service:4242`) with the client token `UNLEASH_CLIENT_TOKEN`, which must be scoped to **production** ([below](#the-parts-client-token-must-be-a-production-token)) |
| How fast a change lands | within 1 minute in the BFF, mc-service and the assistant (they poll every 15 s); in the app, at the user's next app load or sign-in |

## Sign in with your personal account

Always act under your **personal** Unleash account (Admin role). Unleash's event log names the account that made each
change; a change made with the shared `admin` user or the admin API token names no person (FR-009).

1. Open `http://<prod-host>:19050` from a tailnet device.
2. Sign in with your personal username and password.
3. First time only: there is no personal account yet. Sign in as `admin` (password: the Komodo Variable
   `UNLEASH_ADMIN_PASSWORD`, see [below](#rotate-the-admin-password)), go to **Admin → Users → New user**, give it
   your name and the **Admin** root role, set its password, sign out, and sign back in as yourself. Do not use `admin`
   again except to recover access.

## Release a flagged feature

A release flag ships switched off. Turn it on in four steps, checking the feature at each one.

1. **Off** (as merged). Open the flag (**Projects → Default → the flag's name**, e.g. `mcm.feature.x`). In the
   **production** environment its toggle is off. Users see the feature as before it existed.
2. **On for you only**. In production, **Add strategy → Standard / Gradual rollout**, set rollout to 100%, and add a
   **constraint** `userId` `IN` your user ID. Your user ID is your Keycloak subject: Keycloak admin console → realm
   `grumpyrobot` → **Users** → your user → **ID**. Save, then switch the production toggle **on**. Reload the app and
   check the feature; nobody else sees it.
3. **On for everyone**. Edit the strategy: remove the `userId` constraint (or set a percentage first, for a gradual
   rollout: a user keeps the same result while the percentage is unchanged). Save.
4. **Off again** (if anything is wrong). Switch the production toggle **off**. Within 1 minute the BFF, mc-service and
   the assistant stop serving it; open screens show the "temporarily unavailable" message on the user's next action
   (see [what users see](#what-users-see-when-a-flag-is-off)).

When the feature is fully released, the flag is removed in code by its removal date; the CI gate reports a flag past
that date, and the daily housekeeping files a cleanup item (see [Clear an overdue flag](#clear-an-overdue-flag)).
Extending the date is a one-line change to its record (see `feature-flags/README.md`).

### The assistant's kill switch

`mcm.agent.kill-switch` is a kill switch: on means the assistant is **stopped**. Switch it on in production and within
1 minute the assistant answers with its "unavailable" reply; switch it off and it answers normally. It never has a
removal date.

## Run an experiment, and choose your own variant

An experiment flag serves one of its record's two variants (for example `control` and `compact`); each user keeps the
same variant while its strategy is unchanged. The record's declared default is what everyone gets while the experiment
is off, and while Unleash cannot answer.

1. **See it yourself first**. In production, **Add strategy → Gradual rollout** at 100%, add the constraint `userId`
   `IN` your user ID (as in [Release a flagged feature](#release-a-flagged-feature)), and open the strategy's
   **Variants** tab: add **only** the variant you want to see, with weight 100%. Save and switch the production toggle
   **on**. Reload the app: you see that variant, and everyone else still sees the declared default. To look at the
   other variant, edit the strategy's variant and reload.
2. **Split it**. Add a second strategy, with no constraint, rollout 100%, and **both** variants at 50% each, stickiness
   `default` (the user ID). Keep your own strategy **above** it, so you still get your chosen variant. A user's variant
   is decided from their user ID, so it does not change from one visit to the next (measured: a 50/50 split over 1,000
   ids lands within 45% to 55%).
3. **Stop it**. Switch the production toggle **off**: everyone is back on the declared default within 1 minute in
   the servers, and at the next app load in the app.

The variant names are the record's; a name the record does not declare is ignored, and the user gets the declared
default. The experiment ends with its removal date like a release flag (see `feature-flags/README.md`).

## Read the event log (who changed what, and when)

**Admin → Event log** (or the flag's **Event log** tab) lists every change: the type (for example
`feature-environment-enabled`, `feature-strategy-update`), the flag, the account that made it, and the time. The log
is append-only and Unleash 8.4 keeps it indefinitely (research R5, measured). The same data is at
`GET http://<prod-host>:19050/api/admin/search/events?limit=50` with a personal access token, read-only if the token is
a Viewer's (the deprecated `/api/admin/events` still answers; use `search/events`).

## Rotate the `admin` password

The built-in `admin` user is the break-glass account. Its first-start password is Unleash's published default, so it
must be rotated once, and again whenever it may have been seen.

1. Generate a password: `openssl rand -base64 24`.
2. Sign in to `http://<prod-host>:19050` as `admin` with the current password.
3. **Profile (top right) → Change password**: enter the new password and save.
4. In Komodo, set the Variable `UNLEASH_ADMIN_PASSWORD` (secret) to the new value. No stack reads it: it is where the
   break-glass password is kept ([ADR-0001](../decisions/ADR-0001-prod-secrets-management.md)).
5. Sign out, sign in as `admin` with the new password to confirm, sign out again.

This is not the admin **API token** (`UNLEASH_ADMIN_TOKEN`), which stays in the observability stack only and is not
used to operate flags.

## The parts' client token must be a production token

An Unleash client token reads **one environment**, named in its prefix: `default:production.<secret>` reads production,
`default:development.<secret>` reads development. The parts read whatever environment their token names, so a
development token makes every production change silently do nothing: the toggle moves, the event log records it, and
no part sees it. Measured on 2026-12-24: production started with a development-scoped token (the local generator's
format), and the kill switch had no effect until the token was replaced.

`INIT_CLIENT_API_TOKENS` in the observability compose does **not** fix this. Unleash creates that token only on an
empty database (measured on 8.4: a restart with a new value creates nothing), so changing the Komodo Variable alone
changes the parts' token to one Unleash does not know. To set or replace the token:

1. Signed in as yourself: **Admin → API access → New API token**. Name `mcm-apps-production`, **Backend SDK**, project
   **default**, environment **production**. Copy the token; it starts `default:production.`
2. In Komodo, set the Variable `UNLEASH_CLIENT_TOKEN` (secret) to it.
3. Redeploy `prod-mcm-bff`, `prod-mc-service` and `prod-movie-assistant`. `prod-observability` needs no redeploy.
4. Check: switch `mcm.agent.kill-switch` on in production, and within a minute the assistant answers "The movie
   assistant is temporarily unavailable."; switch it off again.
5. **Admin → API access**: delete the token it replaced.

To check which environment the current token reads without exposing it, read its **Environment** column under
**Admin → API access**, or only the part of the Komodo Variable before the first dot.

Since feature 123 each part reports a wrong, unreadable or missing token at start. Each production compose file sets
`UNLEASH_EXPECTED_ENVIRONMENT=production`, and a part whose token reads anything else:

- logs one ERROR line, `feature flags: client token reads environment '<env>' but this deployment expects
  'production'; …` (or `… environment cannot be read …`, or `… client token missing …`). The line never holds the
  secret;
- says so in its health answer, which stays 200, so the part keeps serving. mc-service and the assistant answer `/health`
  with `"flagToken":"wrong-environment"` (or `unknown`, `missing`), and the BFF's public `GET /bff-api/health` answers
  `"flagToken":"misconfigured"`;
- and the deploy's post-deploy probe prints `::warning::flag token misconfigured: …`. The deploy still succeeds:
  rolling back would restore an image without the check and hide the problem.

Local development and CI set no expectation, so they report `not-checked`.

## What users see when a flag is off

- **In the app**: the app reads its flags (`GET /bff-api/feature-flags`) at app load and sign-in, and never polls. A
  feature whose flag is off is not shown; its route and controls are absent, as if the feature did not exist.
- **After a flag is switched off while a screen is open**: the user's next action on that feature gets a plain
  "This feature is temporarily unavailable." message, never a generic error (FR-005). Behind it, the BFF and
  mc-service answer `503` with the RFC 9457 problem type `feature-unavailable`.
- **In the assistant**: a flagged tool or behaviour is not offered; with the kill switch on, the assistant replies that
  it is unavailable.
- **If Unleash itself is down**: nothing changes for users who already had answers (each part keeps its last-fetched
  flags), and a part that starts without Unleash uses each flag's declared default.

## Clear an overdue flag

A release or experiment flag has a removal date at most 30 days after it was created. The flag gate
(`guardrails / naming`, `scripts/check-feature-flags.mjs`) and the daily housekeeping job keep it from being forgotten.

- **Grace period**: from the day after the removal date, every pull request shows a warning for **7 days**. From the
  8th day the gate **fails** pull requests until the flag is cleared. The message says which day blocking starts.
- **Exempt**: pushes to `main` and Renovate's dependency PRs (the dependency bot's account, on a `renovate/` branch)
  only ever warn, so neither automerge nor a manual dependency merge is blocked. Every other gate rule still applies.
- **Urgent fix while blocked**: extend first. Add the extension to the record in the same PR as the fix (or a one-line
  PR before it); the gate passes as soon as the record is no longer overdue.
- **Extend**: once, with a reason. Add `extension: { from: <the old removal date>, reason: "…" }` and move `removal` at
  most 30 days past `from`, and never more than 60 days after `created` (`feature-flags/README.md`). A record that is
  already extended cannot be extended again: release it or remove it.
- **Release, then clean up**: switch it on for everyone in production. The next daily run opens a **cleanup item**,
  `[flag:<name>] Remove released flag`. Its PR says `Closes #<item>` and:
  - deletes `feature-flags/<name>.yaml` and regenerates (`node scripts/generate-feature-flags.mjs`);
  - deletes every use of the generated constant and the code path that is now dead;
  - deletes the tests of the off state, and keeps the tests of the on state with their `[flag:…]` marker removed;
  - after the merge, archive the flag in Unleash (**Archive** on the flag's page).
- **Not released**: when an overdue flag is partly on, off, or missing from Unleash, the daily run opens a **decision
  issue**, `[flag:<name>] Decide: release, remove or extend`, labelled `flag/needs-decision`. Choose:
  - **release**: switch it on for everyone; the next run closes the decision issue and opens a cleanup item;
  - **remove**: add the label `flag-decision/remove`; the next run opens a **removal item**,
    `[flag:<name>] Remove unreleased feature`, whose PR deletes the record, the feature's code path and the tests of
    the on state, keeping the tests of the off state without their marker;
  - **extend** (offered only when it has no extension yet): merge the extension; the next run closes the issue.

Each item exists at most once per flag: the `[flag:<name>]` title marker is how housekeeping finds it. An item whose
record is deleted without closing it is closed by the next run, with a comment naming the commit that deleted it.

## Housekeeping and the weekly report

`.forgejo/workflows/feature-flag-housekeeping.yml` runs `node scripts/feature-flag-housekeeping.mjs` at 05:15 UTC
every day. It reads the records on `main` and each flag's **production** state (read-only), files and closes the items
above, and on Mondays rewrites the pinned issue **Feature flag report**: every flag with its kind, age, removal date,
extension, production state, overdue status and open item; **Mismatches** (a record with no flag in Unleash, a flag in
Unleash with no record); and the production changes of the last 7 days with who made them. It runs no model and costs
nothing. It is not a required check.

- **Run it now**: Actions → `feature-flag-housekeeping` → **Run workflow**. With `dry-run` left on (the default) it
  prints one summary line (`N records · N open flag items · N actions`) and each action, and writes nothing; it also
  prints the report when `report` is on or it is Monday. Set `dry-run` to false to apply, and `report` to true to
  rewrite the report on a day that is not Monday. A run with both inputs changed is started from the web UI:
  `node scripts/forge-pr.mjs dispatch` takes one `--input`.
- **When Unleash cannot be read**, it decides nothing for any flag (it never files a cleanup item without seeing the
  flag on for everyone), writes the report with every state `unknown`, and the run fails so the problem shows.

### Set up the housekeeping account (once)

Housekeeping reads Unleash as its own **Viewer** user, so its token can read flags and events and cannot change one.

1. Signed in as yourself: **Admin → Users → New user**, name `flag-housekeeping`, root role **Viewer**, a generated
   password (`openssl rand -base64 24`; it is not kept, only the token is). The form requires an **email**, with no
   username field, and you sign in with that email: use an address you control (a `+flag-housekeeping` subaddress
   works). Unleash rejects reserved domains such as `.invalid`.
2. Sign out, sign in as that email, **Profile → Personal API tokens → New token**, name it `housekeeping`, with the
   longest expiry offered. Copy the **whole** token, including its `user:` prefix, then sign out.
3. In the forge: **Settings → Actions → Secrets**, add `UNLEASH_HOUSEKEEPING_TOKEN` with the token (pasted, never on a
   command line). **Settings → Actions → Variables**, add `UNLEASH_HOUSEKEEPING_URL` = `http://<prod-host>:19050`.
4. Dispatch the workflow with `dry-run` on: the run succeeds and logs `3 records · 0 open flag items · 0 actions (dry
   run: nothing written)` (the count is the number of records). Then dispatch with `report` true and `dry-run` false:
   the pinned **Feature flag report** issue appears, with every flag's production state.

Rotate the token the same way before it expires; a run with an expired token fails with `Unleash answered 401`.

## Troubleshooting

| Symptom | Check |
|---|---|
| A change does not take effect after 1 minute | You changed the **development** environment, not production. Or the parts' client token reads development: the deploy's probe warned `flag token misconfigured` and each part logged `feature flags: client token reads environment …`; [replace the token](#the-parts-client-token-must-be-a-production-token). |
| The deploy warns `::warning::flag token misconfigured`, or a part logs `feature flags: client token reads environment '<env>' but this deployment expects 'production'` (or `… cannot be read …`, `… client token missing …`) | The parts' token is not a production token. `curl -s https://mcm.<domain>/bff-api/health` shows `"flagToken":"misconfigured"`. [Replace it](#the-parts-client-token-must-be-a-production-token), then redeploy; the next probe prints `probe: flag token ok`. |
| The UI does not load | `docker ps --filter name=unleash-service` on the prod host shows it healthy; you are on the tailnet. |
| A part ignores every flag | Its `UNLEASH_API_TOKEN` is empty: the Komodo Variable `UNLEASH_CLIENT_TOKEN` is unset or the stack was not redeployed after setting it. The part logs `feature flags: …` warnings and uses declared defaults. |
| The event log shows `admin` or `admin-token` | Someone acted without a personal account; ask them to use theirs. |
| The housekeeping run fails with `Unleash answered 401` | The `flag-housekeeping` token expired or was revoked: [mint a new one](#set-up-the-housekeeping-account-once) and replace the secret. |
| The housekeeping run fails with `the label … does not exist on the forge` | Run `node scripts/backlog.mjs setup-labels` (it creates the missing labels and touches nothing else). |
