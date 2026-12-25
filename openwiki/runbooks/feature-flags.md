---
type: Runbook
title: Operating feature flags in production (Unleash)
description: How MCM's runtime feature flags are operated and kept from going stale (feature 122) — state in the production Unleash on 19050 under a personal account, records with a declared default and removal date under feature-flags/, the off → you only → everyone release path, choosing your own experiment variant, the append-only event log, the feature-unavailable answer users see, the overdue rule that warns for 7 days and then blocks pull requests (dependency PRs and main only warn), and the daily read-only housekeeping job that files cleanup, decision and removal items and rewrites the pinned weekly report.
resource: docs/runbooks/feature-flags.md
resource-sha256: 0b8739a316c4aa8b1663cd1fb098e244132e83e525d369c4d8510a2eaa485971
tags: [feature-flags, unleash, release, experiment, kill-switch, housekeeping, runbook]
timestamp: 2026-12-25T00:59:35.229Z
---

# Operating feature flags in production (Unleash)

Feature 122. A flag's **state** (on, off, for whom, which variant) lives in Unleash OSS 8.4 in `prod-observability`,
published on **19050** over the tailnet, and changes there with no deployment. Its **record** (kind, reason, declared
default, removal date) lives in `feature-flags/<name>.yaml` and changes only by pull request; the guide to adding,
testing, extending and removing a flag in code is `feature-flags/README.md`. When Unleash cannot answer, every part
uses the record's declared default.

- **Who reads it**: the BFF, mc-service and the assistant poll every 15 s with the client token, so a change lands
  within a minute; the app reads `GET /bff-api/feature-flags` at app load and sign-in only, and never polls.
- **The client token must be production-scoped** (`default:production.…`, made under **Admin → API access**): a
  token names one environment, and a `default:development.…` one (the local generator's format, which production
  first had) makes every production change invisible to the parts. `INIT_CLIENT_API_TOKENS` creates its token only on
  an empty database, so replacing the token means a new UI token, the Komodo Variable, and redeploying the three
  reading stacks.
- **A wrong token is reported, not silent** (feature 123): production declares `UNLEASH_EXPECTED_ENVIRONMENT=production`,
  and a part whose token reads another environment, or cannot be read, or is missing, logs one
  `feature flags: client token …` ERROR line at start (never the secret). Its health stays 200 with a `flagToken` detail
  (the BFF's public `GET /bff-api/health` says only `misconfigured`), and the post-deploy probe prints
  `::warning::flag token misconfigured` without failing the deploy. Local and CI set no expectation (`not-checked`).
- **Always a personal account** (Admin): the event log names the account behind each change, and the shared `admin`
  user names nobody. `admin` is break-glass only; its password lives in the Komodo Variable `UNLEASH_ADMIN_PASSWORD`,
  which no stack reads.
- **Release** in four steps in the **production** environment (the `development` one is read by nothing in
  production): off as merged → a `userId` constraint for yourself (your Keycloak subject) → everyone → off again if
  anything is wrong. `mcm.agent.kill-switch` is inverted: on means the assistant is stopped.
- **Experiments**: a constrained strategy serving only your chosen variant, above a 50/50 split for everyone else;
  variants are sticky per user id (measured within 45–55% over 1,000 ids). A variant the record does not declare is
  ignored.
- **The event log** (`search/events`; `from=IS:<date>`, a bare date is a 400) is append-only and kept indefinitely.
- **What users see**: a feature whose flag is off is absent; switched off mid-session, the next action gets "This
  feature is temporarily unavailable." from a 503 problem whose type ends `/errors/feature-unavailable`, matched by type
  and not status.
- **Overdue**: a release or experiment flag is removed by its date (at most 30 days after creation). The gate warns on
  pull requests for 7 days after it, then fails them; pushes to `main` and Renovate's dependency PRs only warn. An
  urgent fix is unblocked by extending first: once, with a reason, at most 30 days on and 60 from creation.
- **Housekeeping** (`feature-flag-housekeeping.yml`, 05:15 UTC daily, never a required check, no model): reads
  production state with a Viewer user's token, then keeps one open item per overdue flag — a **cleanup item** when it is
  on for everyone, a **decision issue** (release, remove, or extend if not yet extended) otherwise, and a **removal
  item** once the decision carries `flag-decision/remove` — deduplicated by the `[flag:<name>]` title marker. Mondays
  it rewrites the pinned **Feature flag report**. Unleash unreadable means every state `unknown`, nothing decided, and
  a failed run. Dispatch is a dry run unless `dry-run` is false; a dry run prints one summary line and each action,
plus the report when `report` is on. A run with both inputs changed is started from the web UI, as the dispatch script
takes one input.

The runbook also holds the one-time setup of the housekeeping Viewer account (the new-user form takes an email, which
is the sign-in, and the personal token keeps its `user:` prefix) and its Actions secret and variable, the `admin`
password rotation, and a troubleshooting table.
