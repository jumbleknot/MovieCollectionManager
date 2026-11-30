# Research: In step with pdlc 0.2.10's shared files

All inputs were read on 2026-11-30:
- BELAY `main` at `2c6082e2`, through the forge API (raw reads);
- MCM `main` at `d7436e31`.

No NEEDS CLARIFICATION remained after the spec.

## R1. The nine files: copy, never edit, and guard them with BELAY's own list

**Decision**:
- Make each file on BELAY's `library-files.json` byte-identical at the same path.
- Keep a copy of the list at `scripts/__tests__/fixtures/pdlc-contract/library-files.json`.
- Add `scripts/__tests__/pdlc-library-files.guard.test.mjs`. For every entry, it reads the file, normalises CRLF to LF, and compares its sha256. It fails naming each file that is `missing` or that `differs`.
- Record provenance in `SOURCE.md` (BELAY `2c6082e2`, pdlc 0.2.10), never inside the files.

**Measured**:
- 3 of 9 are in step today: the three `stage-trailer` fixtures.
- 3 differ only by MCM's header comment: 3, 2 and 4 lines respectively. The diff against BELAY's bytes shows nothing else.
- 3 are missing.
- BELAY's `proposal.yaml` and `proposal-labels.json` at `2c6082e2` hash the same as MCM's fixtures, so moving `SOURCE.md` to `2c6082e2` is accurate for every file it lists.

**Rationale**:
- pdlc's `check_setup` uses the same comparison, so the local guard and the operator's check cannot disagree.
- A header is enough to put a file out of step, so provenance has to live outside the files.

**Alternatives considered**:
- Keep the headers and accept `out_of_step`. Rejected: T081 needs `in_step`.
- Fetch BELAY's list live in the test. Rejected: the repository is private and the test would need the network.

**The guard's own check**: the test also runs its compare function on a temporary copy with one byte changed, and with one file deleted. It must report `differs` and `missing` for the right path (SC-002). The existing form guard (`proposal-form.guard.test.mjs`) is unchanged.

**Independence guard**: the six libraries contain no `mcp-servers/pdlc` path, `mcp__pdlc__` call or presence check (grep of BELAY's files). `pdlc-independence.guard.test.mjs` still passes once they land in `scripts/lib/`.

## R2. `stage` through `moveProposalStage`, with MCM's completion in a wrapper

**Decision**: a new MCM library, `scripts/lib/stage-completion.mjs`, exports `moveProposalStageResumable(port, request)`. It returns `{ status: 'moved' | 'already' | 'completed', from }`:

1. Read the issue and its comments once. A memoising port gives the library the same snapshot. Compute `ours`: the latest trailer (`readTrailers`) has `stage === target` and `branch === request.branch`.
2. Call `moveProposalStage` with the port. When `ours`, the port's `comment` is a no-op.
   - **Case A** (old label still there): the library makes every decision — guards, `already`, transition, label ids — then removes the old label and adds the new one. A `moved` result with `ours` is reported as `completed`.
3. **Case B**: the library refuses with a `ProposalStageRefusal` whose message starts `stage_ambiguous: the issue carries no stage label`, while `ours` and the issue has no stage label. This happens only after the library's four issue guards have passed, because its order is fixed: pull request, proposal label, bot-managed, open, then `stageFromLabels`. The file is pinned by hash, and a unit test pins the order too. The wrapper then:
   - resolves the target label's id from `listLabels()`, and refuses before writing if it is missing (FR-006);
   - calls `addLabel`;
   - returns `completed`.
4. Every other refusal propagates.

**`backlog.mjs stage`** keeps:
- `normalizeSpecDir`;
- `checkStageRequest`, called before any forge call (target, branch, trailer grammar);
- the `spec.md` exists check;
- `connect({ write: true, intendedRepo })`.

It maps `ProposalStageRefusal` to `BacklogError(message, EXIT.usage)`, and prints the same three outcomes as today:
- `moved to <stage>`;
- `already <stage>`;
- `move to <stage> completed (the stage comment was already posted)`.

**Rationale**:
- The library owns every decision in the normal path (SC-005).
- MCM adds only what the library lacks, and in the smallest form: one suppressed call, and one add after a refusal it can recognise exactly.
- BELAY's fix of resolving label ids before the first write comes with the library. MCM's current code resolves them after the comment.

**Alternatives considered**:
- Run the completion check before calling the library. That re-implements the four issue guards in MCM. Rejected, because it duplicates logic.
- Show the library a "virtual" previous-stage label in case B. Rejected: the previous stage (`ready`, `spec-in-progress` or `ready-to-plan`) cannot be told reliably, and it would make the library remove a label that is not there.
- Patch `proposal-stage.mjs`. Not allowed: the file must stay byte-identical. The library fix has been asked of BELAY (BELAY #124 item 4). When BELAY ships it, the wrapper can go.

## R3. The port, and connecting lazily

**Decision**: `forgePort(connectFn)` in `backlog.mjs` returns:
- `getIssue(n)` → `GET {R}/issues/n`;
- `listComments(n)` → MCM's existing `allComments(c, n)`, which reads all pages;
- `listLabels()` → `fetchLabels(c)`;
- `comment(n, body)` → `POST {R}/issues/n/comments`;
- `removeLabel(n, id)` → `DELETE {R}/issues/n/labels/id`;
- `addLabel(n, id)` → `POST {R}/issues/n/labels` with `{ labels: [id] }`.

`connectFn` runs on the first port call and is cached. Port errors are MCM's `BacklogError`s with exit 3, 4 or 5, and propagate unchanged.

**Rationale**:
- `postTestCount` returns `skipped` before any port call when the spec names no proposal. With a lazy connection, `record-tests` still needs no write token in that case, as today.
- Access stays in `connect()`: the token, the origin-repository guard and the write-path assertion.

## R4. `record-tests` through `postTestCount`

**Decision**: the CLI keeps:
- argument checks;
- `countTestDeclarations` at HEAD and at the merge base;
- printing the total and the counts by kind before any forge call;
- the "spec.md does not exist" line.

It then calls `postTestCount(forgePort(...), { specText, point, head, branch, count: at.total, base, delta })`. The result prints as:
- `{ skipped: why }` → `<why>; nothing posted`;
- `{ posted: n }` → `posted on proposal #n`.

The posted text is BELAY's (`testCountBody`), without the counts by kind. That is the user's decision, and BELAY #124 asks for an optional detail field.

## R5. One spec lookup: `specForBranch`

**Decision**: every place MCM asks "which spec folder is this branch's?" passes the names of the folders under `specs/` that hold a `spec.md` to `specForBranch(branch, names)`:

| Caller | Folder names from | `none` | `ambiguous` |
| --- | --- | --- | --- |
| `feature-locator.mjs` `specFolderAt({ git, sha, branch })` (close-on-merge, outcomes) | `git ls-tree -r --name-only <sha> -- specs/`, entries `specs/<name>/spec.md` | skip: `no specs/<key>-*/spec.md at <sha7>`, or `has no feature number in its branch` when `featureKey` is null | skip: `more than one spec folder for feature <key>: …` (wording kept) |
| `feature-dir.mjs` (before-plan hook) | `readdirSync(specs)` with `spec.md` present | fall through to `.specify/feature.json` (as today) | refuse, exit 2, naming the folders (as today) |
| `forge-pr.mjs` `fullFeatureRefusal` | same as feature-dir | not checked (as today) | refuse, naming the folders (as today) |

`featureNumberOf` is removed, since it has no callers left. Its tests move to `specFolderAt`'s new signature, with the same branch cases.

**Measured**:
- Every MCM branch shape gives the same folder as today:
  - `108-proposal-intake-outcomes` → key `108` → `108-proposal-intake`;
  - `chore/108-x` → `108`;
  - `110-pdlc-library-adoption` → exact-name match.
- `chore/1129-x` used to give "no feature number". It now gives key `1129` with no folder. The result is the same, nothing to do, but the skip line now reads `no specs/1129-*/spec.md`. That is one named test change (R9).
- No MCM folder uses four digits or a timestamp.

## R6. Title markers: ignore case, keep MCM's unmarked rule

**Decision**:
- `titleSuffix(title)` lower-cases the trimmed title, then tests `endsWith('[full feature]')` and `endsWith('[partial feature]')`.
- `forge-pr.mjs` already calls `titleSuffix`, so the `[Full Feature]` refusal follows with no other change.
- `feature-merged.mjs` keeps its three outcomes:
  - `full` closes the proposal;
  - `partial` posts the partly merged comment;
  - `none` posts the partly merged comment saying neither marker was present.

**Rationale**: this matches BELAY's matching (BELAY 020). An unmarked title closing the proposal is the one rule that differs, kept on purpose (spec FR-011). BELAY was told in #124 item 1.

## R7. The partly merged comment's marker stays `mcm-partial-merge`

**Decision**: no change (FR-012). BELAY #124 item 2 asks whether pdlc reads `pdlc-partial`. If it does, the rename is a follow-up, keeping the old name readable so that re-runs of older merges stay idempotent.

## R8. The pick-up paragraph without the literal placeholder

**Decision**: in both entry points, the sentence "fill the spec template's `$ARGUMENTS` on the **Input** line with that first line alone" becomes "fill the spec template's **Input** line (the quoted text after `User description:`) with that first line alone". The heading, which is the gate's marker, and the rest of the paragraph are unchanged.

**Test, RED first**: a new test in `check-speckit-overrides.test.mjs` takes the pick-up paragraph from each entry point (heading to blank line) and asserts it does not contain `$ARGUMENTS`.

**Rationale**:
- Claude Code substitutes `$ARGUMENTS` everywhere in a skill when it loads. This session's loaded skill showed the whole description inside the rule.
- Spec Kit's own sentences that mention the placeholder are upstream text, and are left alone (FR-015).
- Row 2d in `docs/runbooks/spec-kit.md` gains one clause saying the paragraph avoids the placeholder (feature 110).

## R9. Existing tests that change, and why (FR-013)

| Test | Change | Behaviour that changed |
| --- | --- | --- |
| `backlog-stage.test.mjs` "baseline: prints the count…" (line 222) | The posted body ends `: 3 test declarations.`, not `… (` | Count comment wording (R4) |
| `feature-locator.test.mjs` `titleSuffix` case `'feat: x [full feature]'` | `none` → `full`. Lower-case `[partial feature]` and trailing-space cases are added | Marker case (R6) |
| `feature-locator.test.mjs` `featureNumberOf` and `specFolderAt` blocks | Rewritten for `specFolderAt({ git, sha, branch })`, with the same cases plus exact-name precedence | Lookup signature (R5) |
| `feature-merged.test.mjs` "a branch with no feature number" (`chore/1129-…`) | Expects `no specs/1129-*/spec.md`; still one line, exit 0, nothing written | Lookup key rule (R5) |
| `backlog-stage.test.mjs` refusal table | One row added: a repository missing a stage label (FR-006); nothing written | New refusal |

Every other existing test in these files passes unchanged, including both interrupted-move tests (lines 79–99).

## R10. Documents and wiki

**Edited**:
- `docs/runbooks/backlog.md`: `stage` and `record-tests` through the libraries, the count wording, and marker case;
- `docs/runbooks/ci-diagnostics.md`: close-on-merge lookup and markers;
- `docs/runbooks/spec-kit.md`: row 2d, and the feature-dir hook's lookup;
- `scripts/__tests__/fixtures/pdlc-contract/SOURCE.md`;
- `.claude/skills/speckit-mcm-feature-dir/SKILL.md`, which describes "the branch's feature number", if the sweep finds the wording stale.

**Wiki**: refresh what `node scripts/wiki-refresh.mjs --stale` lists. Expected: `openwiki/runbooks/{backlog,ci-diagnostics,spec-kit}.md`. The doc-impact sweep greps for `featureNumberOf`, `leading feature number`, `cdaf325`, `counted by` and `[Full Feature]`.
