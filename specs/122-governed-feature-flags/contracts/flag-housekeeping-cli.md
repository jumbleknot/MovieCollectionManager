# Contract: `scripts/feature-flag-housekeeping.mjs` and its workflow

It is run by `.forgejo/workflows/feature-flag-housekeeping.yml` on `schedule: '15 5 * * *'` and on `workflow_dispatch`
(inputs: `report` boolean, `dry-run` boolean). It is **never** a required context. It runs no model and makes no paid
call.

## Invocation

```text
node scripts/feature-flag-housekeeping.mjs [--dry-run] [--report] [--today <YYYY-MM-DD>]
```

| Flag | Meaning |
|------|---------|
| `--dry-run` | compute and print every action, and write nothing. **Default on dispatch** (only `dry-run: false` writes) |
| `--report` | rewrite the pinned report even if today is not Monday |
| `--today` | for tests only; refused when `CI=true` |

An unknown argument exits 2 before any credential is read.

## Inputs (environment)

| Variable | Source | Use |
|----------|--------|-----|
| `UNLEASH_HOUSEKEEPING_URL` | Actions variable: `http://<prod-host>:19050` | the Unleash admin API, read-only |
| `UNLEASH_HOUSEKEEPING_TOKEN` | Actions secret: the Viewer user's personal access token | read flags and events |
| `GITHUB_TOKEN` | the Forgejo per-run token | issue search and writes |
| `CI_DIGEST_TOKEN` | Actions secret | retried only on 401 or 403, as in `feature-merged.yml` |

## Reads

- `GET /api/admin/projects/default/features?…`
- `GET /api/admin/projects/default/features/<name>` (production environment strategies)
- `GET /api/admin/search/events?from=<today-7>` (the event-log tail)

Exact paths are **verified against Unleash 8.4** in the first task.

## Decisions (pure function, unit-tested with fixtures)

`decide(records, productionStates, openIssues, today) → actions[]`:

| Condition (release or experiment, today > removal) | Action |
|---|---|
| `on-for-everyone`, no open cleanup item | `open cleanup-item` |
| `partial` \| `off` \| `absent`, no open decision issue | `open decision-issue` (choices: release · remove · extend, with extend only if there is no `extension`) |
| open decision issue labelled `flag-decision/remove`, no removal item | `open removal-item` |
| `unknown` | none; record `state unknown`, exit 1 at the end |
| kill switch, any state | none |
| record gone (flag removed) and an item still open | `comment` linking the merge; close only an item the merge did not close |
| Monday, or `--report` | `rewrite report` |

## Exit codes

`0` all actions applied (or printed with `--dry-run`) · `1` Unleash unreadable, or an issue write failed (whatever
did apply stays applied; actions are idempotent through the `[flag:<name>]` marker) · `2` bad usage or a missing
credential.
