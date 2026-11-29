# Contract: the test-declaration counting rule (FR-030 to FR-039)

Implemented in `scripts/count-repo-metrics.mjs`. A STATIC count of declarations in the files committed at one
revision, read from git objects; never the number of tests a runner executes.

## Rules by kind

"Test file" is the existing `isTest(path)` (a `__tests__/`, `tests/` or `e2e/` path segment, a `.test.`/`.spec.`
basename, or `test_*.py`), extended with `*_test.rego`. Kinds are decided by path, in this order:

| Kind (JSON key) | Files | One declaration is |
| --- | --- | --- |
| `playwright` | test files under `frontend/mcm-app/tests/e2e/` ending `.spec.ts` | a line starting `test(`, `test.only(`; or `test.skip(`, `test.fixme(`, `test.fail(` **whose first argument is a string literal** (`'`, `"` or `` ` ``), looking past whitespace and line breaks. `test.describe*`, `test.step`, `test.beforeEach`/`afterEach`/`beforeAll`/`afterAll`, `test.use` never count |
| `nodeTest` | test files under `scripts/` or `infrastructure-as-code/` with a `.mjs`/`.cjs`/`.js` extension | a line starting `test(`, `it(`, `t.test(` or `await t.test(`, each with an optional `.skip`, `.todo` or `.only` |
| `jest` | every other JS/TS test file (`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`) | a line starting `it(` or `test(`, each with an optional `.skip`, `.only` or `.todo`; or a line starting `it.each` or `test.each` (once, whatever the table spans). `describe` and `describe.each` never count |
| `pytest` | test files ending `.py` | a line starting `def test_` or `async def test_`, at any indent; `parametrize` does not multiply |
| `rust` | every `.rs` file (inline `#[cfg(test)]` modules included) | a line starting `#[test]` or `#[<path>::test` (e.g. `#[tokio::test]`, `#[tokio::test(flavor = …)]`) |
| `maestro` | test files ending `.yaml`/`.yml` with a line starting `appId:` | the file, when its basename does not start with `_` (a `_` file is a sub-flow) |
| `rego` | files ending `_test.rego` | a line starting `test_` |
| `shell` | test files ending `.test.sh` | the file |

"A line starting X" means after leading whitespace. A declaration quoted inside a comment or string is not a line
start, so it is not counted.

## Output (no existing field changes meaning)

- `testCases.jsTs`, `testCases.pytest`, `testCases.rust` and `testCases.total` stay, with `jsTs` =
  `nodeTest + jest + playwright`.
- `testCases.byKind` is added: `{ nodeTest, jest, playwright, pytest, rust, maestro, rego, shell }`.
- `testCases.total` = the sum of `byKind`. The markdown column keeps its one `Test cases (static)` row.
- `code.test` and `code.production` line counts change only by the `*_test.rego` reclassification.
- New export `countTestDeclarations({ root, rev })` → `{ total, byKind }`, for `record-tests` and
  `feature-merged.mjs` (A12).

## Expected values at `c514f05b`

| Kind | Before | After | Why |
| --- | ---: | ---: | --- |
| JS/TS total | 4666 | 4674 | +28 multi-line `it.each`, −20 conditional `test.skip` |
| pytest | 1151 | 1151 | |
| Rust | 348 | 348 | |
| Maestro | 0 | 47 | new |
| Rego | 0 | 9 | new |
| Shell | 0 | 2 | new |
| **Total** | **6165** | **6231** | |

The per-kind split of the JS/TS total is measured in the first implementation task. Unit tests pin each rule on
fixtures; the `c514f05b` totals are checked by hand in [quickstart.md](../quickstart.md) §1, since CI's shallow
checkout does not carry that commit. `docs/MCM-Learnings.md` gets a one-line method note at the first column counted under this rule,
giving both totals for `c514f05b`.
