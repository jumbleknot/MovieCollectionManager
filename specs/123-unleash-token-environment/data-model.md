# Data model: Detect a wrong-environment flag token in production

No stored data. Two inputs and one derived value, identical in every part.

## Inputs

| Setting | Where | Meaning |
|---|---|---|
| `UNLEASH_API_TOKEN` | Existing. In production it comes from the Komodo Variable `UNLEASH_CLIENT_TOKEN` | The flag client token, `<project>:<environment>.<secret>`. Never logged; only its environment segment is read. |
| `UNLEASH_EXPECTED_ENVIRONMENT` | New. A literal `production` in each `compose.prod.yaml`; unset everywhere else | The environment this deployment must read. Unset or blank means no check. Trimmed; compared case-sensitively, as Unleash names are. |

## FlagTokenStatus (derived once at start)

| Value | When | Logged at start | `flagToken` (mc-service, assistant) | `flagToken` (public BFF route) |
|---|---|---|---|---|
| `not-checked` | No expected environment set | nothing | `not-checked` | `not-checked` |
| `ok` | Token environment equals the expectation | nothing | `ok` | `ok` |
| `wrong-environment` | Token readable, environment differs (including `*`) | ERROR | `wrong-environment` | `misconfigured` |
| `unknown` | Token present but not in `<project>:<environment>.<secret>` form | ERROR | `unknown` | `misconfigured` |
| `missing` | Expected environment set, token unset or blank | ERROR | `missing` | `misconfigured` |

Rules:
- The classifier is pure: (token, expected) gives (status, tokenEnvironment or none). There is no I/O.
- `tokenEnvironment` is only ever the regex's environment group. Nothing after the first `.` leaves the function.
- The status never changes at run time; a token change needs a redeploy, which re-runs the check.

## Log line (same wording in every part)

One ERROR event, message prefix `feature flags: client token`, with structured fields `status`, `tokenEnvironment`
(omitted when unknown or missing) and `expectedEnvironment`.

| Status | Message |
|---|---|
| `wrong-environment` | `feature flags: client token reads environment '<env>' but this deployment expects '<expected>'; flag changes made in '<expected>' will not reach this part` |
| `unknown` | `feature flags: client token environment cannot be read but this deployment expects '<expected>'; replace the token` |
| `missing` | `feature flags: client token missing but this deployment expects '<expected>'; every flag uses its declared default` |
