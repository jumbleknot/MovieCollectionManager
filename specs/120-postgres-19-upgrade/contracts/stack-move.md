# Contract: moving one stack to 19 (US2-US5)

## The PR

- Changes the stack's services from `mcm-postgres:18` and `build: ../postgres` to `mcm-postgres:19` and
  `build: ../postgres-19`, in BOTH its local and its prod compose files.
- Mounts `/var/lib/postgresql` on the stack's NEW external volume (research R6). The 18 volume is not
  referenced.
- Updates any CI step that creates or removes that stack's volume by name.
- Adds the stack's section to the runbook it belongs to, in the shape below.
- Records the local rehearsal evidence in tasks.md: counts before and after, and the rollback.
- Its description says **DO NOT MERGE until the operator has pre-seeded `<volume>`**. CI green is necessary;
  it is not sufficient.

## The operator procedure (paste-safe blocks, each with its expected output)

0. **Pre-flight** (read-only): containers on `mcm-postgres:18`; only the 18 volume exists; per-table counts are
   saved to `$DIR/counts-18.txt`; the 19 image is built on the host (`docker build -t mcm-postgres:19 …`, so the
   outage does not wait on a build).
1. **Freeze**: stop the stack's writers. The database keeps running.
2. **Dump**: `pg_dumpall` to `$DIR`. The completion marker is present (`grep -c` = 1).
3. **Create** the 19 volume.
4. **Pre-seed**: the password is taken from the running 18 container (`printenv`, never typed). Start a
   throwaway `--network none` 19 container on the new volume, with a bounded wait that detects exit and is on
   TCP. Restore. The only errors are the role and database that already exist. `COUNTS-EQUAL`. Remove the
   throwaway container.
5. **Merge, then redeploy** the stack explicitly in Komodo.
6. **Verify**: version 19.x, the mount is the new volume only, `LIVE-COUNTS-EQUAL`, and the stack's app-level
   check.
7. **Rollback** (any time after step 5): revert the PR and redeploy. 18 restarts on its untouched volume.

Merging before step 3 fails the deploy safely (external volume not found). Merging after step 3 but before
step 4 would start an EMPTY database, so steps 3 and 4 sit in one block and step 5 says to check step 4's
output first.
