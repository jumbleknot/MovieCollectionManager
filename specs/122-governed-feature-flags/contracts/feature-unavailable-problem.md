# Contract: the feature-unavailable response (FR-005)

This is returned by a BFF route or an mc-service endpoint whose guarding flag is off for the caller at request time.

```http
HTTP/1.1 503 Service Unavailable
Content-Type: application/problem+json

{
  "type": "https://mc-service.example/errors/feature-unavailable",
  "title": "Temporarily unavailable",
  "status": 503,
  "detail": "This feature is temporarily unavailable."
}
```

- The `type` **ends in** `/errors/feature-unavailable`. mc-service uses its existing base, and the BFF uses its own base
  with the same suffix. Clients match the suffix.
- There is no flag name, user id or internal detail in the body. The flag name and user id go to the structured server
  log at INFO, with the correlation id and no PII.
- The BFF passes an mc-service feature-unavailable problem through unchanged.
- The app maps the type (not the status) to the plain message "This feature is temporarily unavailable." through
  `utils/feature-unavailable-message.ts`, in the shared request-error path. It never shows a generic error for it.
- The assistant does not use HTTP for this: a disabled graph path or tool returns its existing graceful "unavailable"
  reply.
- It is added to `api-specs/mc-service-api.yaml` as a documented 503 `ProblemDetail` on every flag-guarded operation
  (none exist until the first real flag; the schema component is added now).
