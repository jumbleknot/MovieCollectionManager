# Quickstart: validating proposal intake

Run from a worktree on the feature branch with a real `CI=true pnpm install --frozen-lockfile`. Reads need
`MCM_FORGE_TOKEN`; writes need `MCM_FORGE_ISSUE_TOKEN`. Use a throwaway proposal for §4 onward, and close it at the end.

## 1. Offline checks (no forge)

```bash
node --test scripts/__tests__/*.test.mjs          # full script suite, as guardrails runs it; watch the fail AND skip counts
node scripts/check-speckit-overrides.mjs --selftest && node scripts/check-speckit-overrides.mjs
node scripts/check-ci-digest-coverage.mjs --selftest && node scripts/check-ci-digest-coverage.mjs
cmp .forgejo/issue_template/proposal.yaml scripts/__tests__/fixtures/pdlc-contract/proposal.yaml   # byte-identical
node scripts/count-repo-metrics.mjs --rev c514f05b --json | node -e 'const m=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(m.code.testCases.total, m.code.testCases.byKind)'
```

Expected: every suite passes with 0 skipped; both gates pass; `cmp` prints nothing; the counter prints `6231` and a
`byKind` whose maestro/rego/shell are 47/9/2 ([contracts/counting-rule.md](contracts/counting-rule.md)).

## 2. Feature numbering

```bash
bash .specify/extensions/git/scripts/bash/create-new-feature-branch.sh --json --dry-run --short-name probe "probe"
pwsh -NoProfile -File .specify/extensions/git/scripts/powershell/create-new-feature-branch.ps1 -Json -DryRun -ShortName probe "probe"
```

Expected: both propose the next number after the highest `specs/NNN-*` and unprefixed `NNN-*` branch, whatever
`chore/<item>-*` branches exist.

## 3. Non-proposal work is unchanged

```bash
node scripts/backlog.mjs ready --json > /tmp/ready-after.json   # compare with the same command on main
```

Expected: identical `ready` rows and order for items without `type/proposal`; `excluded` lists only proposals and
bot-managed. Run `/speckit-specify`, `/speckit-plan` and `/speckit-tasks` for a throwaway feature without
`Proposal #` (then delete its branch): the hooks each print "not from a proposal", no issue changes, and `tasks.md`
has no **Record the test baseline** task.

## 4. A proposal from the web form, with the server stopped (after PR A merges and `setup-labels` ran)

1. `node scripts/backlog.mjs setup-labels --dry-run`, then without `--dry-run`: the six labels are created; no other
   label changes.
2. `node scripts/backlog.mjs validate-form`: both forms in effect.
3. File a proposal through the web form; mark it ready (swap `status/proposal-draft` for `status/needs-spec`).
   `ready` lists it with its `/speckit-specify Proposal #<n>: …` line.
4. Run `/speckit-specify Proposal #<n>: <title>` and its body: the issue shows the stage comment and
   `status/spec-in-progress` only.
5. Run `/speckit-plan`: `status/in-engineering` only; a second `/speckit-plan` posts nothing.

## 5. A spec published from Claude Desktop (BELAY runbook "Confirm the hand-off")

In a fresh worktree of the published branch, with no `.specify/feature.json`: `node scripts/feature-dir.mjs --print`
names the branch's folder, and `/speckit-plan` runs without a fix-up and moves the issue to in engineering.

## 6. Close on merge

1. Merge a `[Partial Feature]` PR for the proposal: one "Partly merged" comment; the issue stays open at its stage.
2. `node scripts/forge-pr.mjs open … --title "… [Full Feature]"` with an unchecked task: refused, naming it.
3. Merge the `[Full Feature]` PR: closing comment with the created count by kind, `status/merged`, closed.
4. SC-006: `node scripts/count-repo-metrics.mjs --rev <merge> --json` minus `--rev <merge>^1` equals the comment's
   count; each in-scope job's outcomes comment matches its own step log on that commit, per target.
5. Re-dispatch `feature-merged.yml` with that sha: nothing is posted twice.
