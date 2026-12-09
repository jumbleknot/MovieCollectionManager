# Contract: `scripts/coverage-policy.json`

The single source the coverage check reads (FR-025). Field rules are in [data-model.md](../data-model.md#coverage-policy-scriptscoverage-policyjson).
Read with `JSON.parse` only (no dependency), like `scripts/feature-outcomes.config.json`.

## Shape (illustrative; floors are `null` until the bootstrap run, research R11)

```json
{
  "//": "Coverage policy (feature 114). The ONLY place floors, bars, shell files and tier status are set. Lowering a floor or changing a tier status needs a decisions[] entry in the same PR, or app-ci / coverage fails.",
  "bars": { "changedLines": 80, "changedLinesShell": 50 },
  "raiseDueMargin": 2,
  "aspiration": 75,
  "projects": {
    "mcm-app": {
      "root": "frontend/mcm-app",
      "measured": ["src/**/*.{ts,tsx}"],
      "exclude": ["src/**/*.d.ts", "src/**/__mocks__/**", "src/**/*.test.{ts,tsx}"],
      "shell": ["src/app/**/*.tsx", "src/assistant-polyfills*.ts"],
      "tiers": { "unit": "gated", "integration": "gated", "e2e-web-gate": "informational" },
      "floors": { "nonShell": null, "shell": null }
    },
    "design-system": { "root": "packages/design-system", "...": "...", "tiers": { "unit": "gated" }, "floor": 89 },
    "mc-service": {
      "root": "backend/mc-service",
      "measured": ["src/**/*.rs"],
      "exclude": [],
      "shell": ["src/main.rs"],
      "touchedBy": ["Cargo.lock", "**/Cargo.toml", "rust-toolchain.toml"],
      "tiers": { "unit": "gated", "integration": "gated" },
      "floor": null
    },
    "movie-assistant": { "root": "agents/movie-assistant", "tiers": { "unit": "gated", "golden": "gated", "integration-live": "informational" }, "floor": null },
    "movie-mcp": { "root": "mcp-servers/movie-mcp", "tiers": { "unit": "gated", "integration": "gated" }, "floor": null }
  },
  "decisions": []
}
```

`shell` on mcm-app deliberately does **not** match `src/app/bff-api/**/*+api.ts` (BFF routes are logic, held to 80%).

## Guards (`scripts/__tests__/coverage-policy.guard.test.mjs`, node:test, guardrails' scripts step)

1. Exactly the seven projects; each `root` is an Nx project root; each `root` is matched by `changes.app` in `app-ci.yml` (FR-021).
2. Every `gated` and `informational` tier has a producing step in `app-ci.yml` that runs the matching `…:coverage` target and an
   `upload-artifact` step for its job's `coverage-<job>` artifact; every `not-measured` tier has none.
3. Each project's `exclude` agrees with its tool config (Jest `collectCoverageFrom` negations, `[tool.coverage.run] omit`,
   llvm-cov `--ignore-filename-regex`).
4. No `src/**/*.rs` in mc-service has non-test code after its first `#[cfg(test)] mod` (R5's exclusion premise).
5. Every floor is `null` or an integer 0–100; `decisions[]` of the base is a prefix of head's (append-only).

A guard failing because the policy legitimately changed is updated at the cause (AGENTS.md), never deleted.
