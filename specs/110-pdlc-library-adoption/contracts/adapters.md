# Contract: MCM's adapters over pdlc 0.2.10's shared libraries

The shared libraries' own contract is BELAY's (`contracts/libraries.md` in BELAY feature 021). This file covers only what MCM adds around them.

## 1. `forgePort(connectFn)` (in `scripts/backlog.mjs`)

| Port function | Forge call (through `connect()`'s `call`) |
| --- | --- |
| `getIssue(n)` | `GET /repos/{o}/{r}/issues/{n}` → `.data` |
| `listComments(n)` | `allComments(c, n)` (every page) |
| `listLabels()` | `fetchLabels(c)` |
| `comment(n, body)` | `POST /repos/{o}/{r}/issues/{n}/comments` `{ body }` |
| `removeLabel(n, id)` | `DELETE /repos/{o}/{r}/issues/{n}/labels/{id}` |
| `addLabel(n, id)` | `POST /repos/{o}/{r}/issues/{n}/labels` `{ labels: [id] }` |

- `connectFn` runs on the first port call only.
- No forge call means no token is needed.
- Errors are `BacklogError`s with their existing exit codes.

## 2. `moveProposalStageResumable(port, request)` (in `scripts/lib/stage-completion.mjs`)

- **Request**: `{ number, target, branch, spec }`, the same shape as the library's `moveProposalStage`.
- **Returns**: `{ status: 'moved' | 'already' | 'completed', from: string | null }`.
- **Throws**: `ProposalStageRefusal` (re-exported from the library) or a port error.
- **Behaviour**: as in data-model.md's StageMove table. The wrapper makes no decision the library makes. It adds two things only:
  - the comment is suppressed when `ours`;
  - in case B, the target label is added after the library's `stage_ambiguous` refusal for an issue with no stage label.
- **Imports**: only `./proposal-stage.mjs` and `./stage-trailer.mjs`. It reads no environment and no file, and prints nothing.

## 3. CLI outputs (unchanged unless marked)

**`stage <n> <target> --spec specs/NNN-slug --branch <b> [--json]`**:

| Outcome | Text line | `--json` `status` | Exit |
| --- | --- | --- | --- |
| moved | `proposal #n moved to <target> (branch b, spec/)` | `moved to <target>` | 0 |
| already | `proposal #n already <target> (…)` | `already <target>` | 0 |
| completed | `proposal #n move to <target> completed (the stage comment was already posted) (…)` | same | 0 |
| refusal | `<message>; nothing was written` | n/a | 2 |
| missing label (**new**) | `the repository has no <label> label; nothing was written` | n/a | 2 |
| forge failure | as today | n/a | 3, 4 or 5 |

**`record-tests --spec specs/NNN-slug --point baseline|close-out`**:

| Step | Output |
| --- | --- |
| always, first | `test declarations at <sha7>: <total> (<kind> <n>, …)`, plus at close-out `test declarations at the merge base <sha7> with <upstream>: <total> (<±delta>)` |
| no spec.md | `<path> does not exist in this working tree; nothing posted` |
| skipped | `<library reason>; nothing posted`, exit 0 |
| posted | `posted on proposal #<n>`, exit 0 |

**Posted body (changed: BELAY's wording)**:
- Baseline: `Test baseline at <sha7> on branch \`<b>\`: <total> test declarations.`
- Close-out: `Test count at <sha7> on branch \`<b>\`: <total> test declarations (<±delta> since the merge base <sha7>).`

## 4. Spec lookup

`specForBranch(branch, folders)` is the only rule. Each caller's response to `none` and `ambiguous` is in research R5.

The exported `specFolderAt` in `feature-locator.mjs` becomes `specFolderAt({ git, sha, branch })` → `{ folder: 'specs/<name>/' } | { reason }`.

## 5. Title markers

`titleSuffix(title)` → `'full' | 'partial' | 'none'`. The match ignores case and trailing whitespace, and counts only at the end of the title.

## 6. The library-files guard

`scripts/__tests__/pdlc-library-files.guard.test.mjs` exports `compareLibraryFiles(root, manifest)` → `[{ path, state }]`. The test:
- asserts that every state is `in_step` for the real tree;
- asserts on two temporary trees that `differs` and `missing` are reported for the right path.

## 7. The pick-up paragraph (User Story 4)

The paragraph that begins `**Proposal pick-up: the Input line names the proposal only.**`, in both `.claude/skills/speckit-specify/SKILL.md` and `.github/agents/speckit.specify.agent.md`:
- contains no `$ARGUMENTS`;
- names the template's **Input** line instead.

The heading is unchanged, and so is the gate's registration (5 local edits).
