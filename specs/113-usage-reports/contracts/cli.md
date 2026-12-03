# Contract: report links from `scripts/cc-usage.mjs`

## Configuration

`MCM_USAGE_GRAFANA_URL`: Grafana's base URL, for example `http://<host>:<port>`. It comes from the host
env through both devcontainer files and is never committed. A trailing `/` is ignored. It is optional:
capture and every other command work without it.

## `now --session <id>` (changed)

After the existing output, a block:

```text
reports
  session   <base>/d/claude-code-usage-session/session?var-session=<id>
  feature   <feature_id>  <share>%  <base>/d/claude-code-usage-feature/feature?var-feature=<enc id>&var-session=<id>
  …         (one line per feature the session worked on, largest weighted share first)
  reports show the store as of the last sync (up to 15 minutes behind)
```

- A session with no feature work: only the `session` line and the note.
- Store unreachable, or the session not yet in the store: only the `session` line, and the note
  `feature links appear once this session has synced`.
- `MCM_USAGE_GRAFANA_URL` unset: one line instead of the block:
  `reports: Grafana address not configured (MCM_USAGE_GRAFANA_URL; docs/runbooks/dev-usage.md)`.
- `--json`: a `reports` object `{ session_url, features: [{ feature_id, share, url }], note }`, or
  `{ configured: false }`.
- **Redaction**: the link lines are printed as-is (the developer's decision: a host in the chat is
  fine; only the repository must never hold one). Every other line keeps feature 105's redaction.

## `sessions … --json` (changed)

Each row gains `session_report_url` (string, or null when unconfigured). The table form is unchanged.

## `doctor` (changed)

One more line, never printing the value: `grafana url: set` | `grafana url: not set`.

## The `usage` skill (changed)

When answering about a session's usage, pass on the `reports` links from `now` verbatim; when the
address is not configured, say so once.
