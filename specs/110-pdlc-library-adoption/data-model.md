# Data model: In step with pdlc 0.2.10's shared files

## LibraryFile (an entry of the published list)

| Field | Type | Rule |
| --- | --- | --- |
| `path` | string | Repository-relative, `/`-separated. One of the nine at BELAY `2c6082e2`. |
| `sha256` | 64 lowercase hex | The sha256 of the file's content after CRLF→LF normalisation. |

**Source**: `scripts/__tests__/fixtures/pdlc-contract/library-files.json` is a byte copy of BELAY's `mcp-servers/pdlc/contract/library-files.json`, in the shape `{ "files": [LibraryFile, …] }`.

**State** of each entry, as computed by the guard:

| State | When |
| --- | --- |
| `in_step` | The file exists and its normalised hash equals `sha256`. |
| `differs` | The file exists and its hash is different. |
| `missing` | There is no file at `path`. |

The guard passes only when all nine are `in_step`. Its failure message lists each other entry as `<state> <path>`.

## StageMove (one proposal, one target)

**Inputs**:
- `number`;
- `target`: `spec-in-progress` or `in-engineering`;
- `branch`;
- `spec`: `specs/NNN-slug`.

**Derived**:
- `ours`: the latest valid stage trailer has `stage === target` and `branch === branch`;
- `stageLabels`: the stage labels the issue carries.

The rows below are checked in order; the first match wins. The guards (a pull request, not a proposal, bot-managed, closed) come first and always refuse.

| `stageLabels` | `ours` | Result | Writes |
| --- | --- | --- | --- |
| exactly `target` | yes | `already` | none |
| one stage, a legal move to `target` | no | `moved` | comment, remove old, add new |
| one stage, a legal move to `target` | yes | `completed` (case A) | remove old, add new |
| none | yes | `completed` (case B) | add new |
| none | no | refused: `stage_ambiguous` | none |
| two or more | any | refused: `stage_ambiguous` | none |
| one stage, an illegal move | any | refused: `stage_transition_refused` | none |
| the repository lacks the old or the target label | any | refused: `the repository has no <label> label` | none |

A refusal maps to exit 2 with "nothing was written". A port error keeps exit 3, 4 or 5.

## SpecLookup (a branch to a spec folder)

**Inputs**:
- `branch`, which may carry a prefix;
- `folders`: the names under `specs/` that contain a `spec.md`.

**Result**, from `specForBranch`:
- `{ folder }`: the branch's last segment is a folder name, or exactly one folder shares the segment's key;
- `{ none: true }`;
- `{ ambiguous: [names] }`.

The key is the leading `YYYYMMDD-HHMMSS` timestamp, or else a leading number of three or more digits.

## TitleMarker (a merged PR's title)

| Title, lower-cased and right-trimmed, ends with | Marker | Close-on-merge | `forge-pr.mjs open` |
| --- | --- | --- | --- |
| `[full feature]` | `full` | closes the proposal | refused while `tasks.md` has open tasks |
| `[partial feature]` | `partial` | one partly merged comment; the proposal stays open | not checked |
| neither | `none` | one partly merged comment saying neither marker was present; the proposal stays open (MCM's rule) | not checked |

The partly merged comment ends `<!-- mcm-partial-merge: sha=<merge sha> -->`. The name is unchanged (FR-012).
