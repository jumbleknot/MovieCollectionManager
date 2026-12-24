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
| Who reads it | `prod-mcm-bff`, `prod-mc-service` and `prod-movie-assistant`, by name (`unleash-service:4242`) with the client token `UNLEASH_CLIENT_TOKEN` |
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
that date. Extending the date is a one-line change to its record (see `feature-flags/README.md`).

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

## Troubleshooting

| Symptom | Check |
|---|---|
| A change does not take effect after 1 minute | You changed the **development** environment, not production. |
| The UI does not load | `docker ps --filter name=unleash-service` on the prod host shows it healthy; you are on the tailnet. |
| A part ignores every flag | Its `UNLEASH_API_TOKEN` is empty: the Komodo Variable `UNLEASH_CLIENT_TOKEN` is unset or the stack was not redeployed after setting it. The part logs `feature flags: …` warnings and uses declared defaults. |
| The event log shows `admin` or `admin-token` | Someone acted without a personal account; ask them to use theirs. |
