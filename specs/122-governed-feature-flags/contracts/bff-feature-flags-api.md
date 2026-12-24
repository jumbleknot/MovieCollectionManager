# Contract: `GET /bff-api/feature-flags`

This is the source of truth for the new `api-specs/bff-feature-flags-api.yaml` (OpenAPI 3.0.3), which is written first.

- **Auth**: optional. With a valid session cookie, the user's Keycloak `sub` is the Unleash `userId`. Without one, the
  context is anonymous. The route never returns 401.
- **Scope**: only flags whose record lists `app` in `parts`. Server-only flags are never disclosed.
- **Caching**: `Cache-Control: no-store`. The app calls it on app load and after sign-in, and never polls (FR-003).

## 200 response (`application/json`)

```json
{
  "flags": {
    "mcm.app.new-shelf": { "on": true },
    "mcm.app.shelf-layout": { "on": true, "variant": "grid" }
  }
}
```

| Property | Type | Notes |
|----------|------|-------|
| `flags` | object, keyed by flag name | one entry for every `app` flag, even when the answer is the declared default |
| `flags.*.on` | boolean | release and kill-switch flags: on or off for this caller. Experiment flags: whether this caller is in the experiment (the flag service served a declared variant); `false` with no answer |
| `flags.*.variant` | string | experiment flags only; one of the record's two variants, the declared default when `on` is `false` |

## Failure

The route itself never fails because of Unleash: the SDK answers from its cache or with the declared default
(FR-011). If the BFF is unreachable, the `use-feature-flags` hook uses the generated defaults.
