# Contract: `scripts/digest-recorder.mjs`

Node built-ins only. Rejects unknown arguments (exit 2) through `scripts/lib/argv-contract.mjs`.

| Command | Effect | Exit |
|---|---|---|
| `record` (a bare invocation exits 2) | For every served pin: resolve the tag's current digest and push time; append new entries to `history` (and a `config-created` entry for a pin digest not yet recorded); rebuild `releases` from the `history` entries the registry still serves; write changed record files and `records/_runs.json` in one commit to `renovate-digest-record`. A run that is refused by the branch check, or whose commit the forge refuses, writes nothing, the run log included. Needs `RENOVATE_TOKEN`, `GITHUB_SERVER_URL`, `GITHUB_REPOSITORY`. | 0 recorded or nothing new; 1 an image, the run log or the commit failed (the workflow step is `continue-on-error`) |
| `record --dry-run` | Same resolution, prints what it would append; writes nothing. | 0 / 1 |
| `restamp [--write] [<file>…]` | Rewrite each served pin's `renovate-matured` stamp from its digest (record entry if present, read with git from origin, else config `created`, R5), in every inventory file or only the named ones. Without `--write`, prints the changes and exits 1 if there are any. If the record cannot be fetched it changes nothing and exits 1. | 0 / 1 |
| `--help` | Usage. | 0 |

Output: one line per image, `recorded|unchanged|error <image> <digest-short> <stamp>`; `::warning::` lines for errors.
`record` also appends `ref=<sha>` to `$GITHUB_OUTPUT` (item #1336): the commit Renovate may read. The ref is the commit
the run wrote, else the head it verified. There is no ref when the branch check refused the branch, when a record file
on the branch is not JSON or breaks the contract, or when the forge's reply named no commit. The log then says
`Renovate reads no record this run`.
Never prints a token.
