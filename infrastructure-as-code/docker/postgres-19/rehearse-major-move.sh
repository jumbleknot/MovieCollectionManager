#!/usr/bin/env bash
# Rehearse the 18 -> 19 major move every PostgreSQL stack makes in feature 120 (US1; the method of US2-US5).
#
# PostgreSQL 19 cannot start on a data directory written by 18, so each database moves by dump and restore
# into a NEW volume, and its 18 volume stays untouched as the rollback. On synthetic data, this proves:
#   1. 19 refuses the 18 volume (the reason the move needs a new volume at all),
#   2. a pg_dumpall of the 18 server is complete (its completion marker is present),
#   3. restored into a fresh 19 volume, initialised with the same superuser and database the stacks use,
#      the only restore errors are the role and database the entrypoint already created,
#   4. the restored rows (count + checksum) equal the 18 rows,
#   5. the rollback works: 18 starts again on its untouched volume with the same rows.
# Every container and volume it creates is removed, whatever happened.
#
# It never builds the images: run it through `pnpm nx postgres-major-rehearsal infrastructure-as-code`,
# which depends on `postgres-image` (builds mcm-postgres:18 and mcm-postgres:19). Exit 0 only when all hold.
set -euo pipefail

FROM_IMG=mcm-postgres:18
TO_IMG=mcm-postgres:19
RUN_ID="pgmajor-$$"
PW=rehearsal-only
APP=rehearsal # POSTGRES_USER and POSTGRES_DB, as each stack sets its own (unleash, keycloak, ...)

for img in "$FROM_IMG" "$TO_IMG"; do
  if ! docker image inspect "$img" >/dev/null 2>&1; then
    echo "rehearse: $img is not present. Build it first: pnpm nx postgres-image infrastructure-as-code" >&2
    exit 2
  fi
done

WORK=$(mktemp -d)
created_containers=()
created_volumes=()
cleanup() {
  for c in "${created_containers[@]}"; do docker rm -f "$c" >/dev/null 2>&1 || true; done
  for v in "${created_volumes[@]}"; do docker volume rm -f "$v" >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
}
trap cleanup EXIT

start() { # <name> <volume> <image>
  created_containers+=("$1")
  docker run -d --name "$1" --network none -e POSTGRES_USER="$APP" -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB="$APP" \
    -v "$2:/var/lib/postgresql" "$3" >/dev/null
}

# Bounded; on TCP (a socket check can pass against the entrypoint's temporary init server); detects an exit.
wait_ready() { # <container> -> 0 ready, 1 exited or timed out
  local c=$1 i
  for i in $(seq 1 90); do
    if docker exec "$c" pg_isready -h 127.0.0.1 -U "$APP" -d "$APP" -q 2>/dev/null; then return 0; fi
    [ "$(docker inspect -f '{{.State.Running}}' "$c")" = true ] || return 1
    sleep 1
  done
  return 1
}

snapshot() { # <container>: "<count>:<md5 of the ordered rows>"
  docker exec "$1" psql -U "$APP" -d "$APP" -tAc \
    "select count(*) || ':' || md5(string_agg(id || '/' || payload, ',' order by id)) from rehearsal"
}

fail() { echo "rehearse: FAILED — $*" >&2; exit 1; }

vol18="${RUN_ID}-v18"; vol19="${RUN_ID}-v19"
docker volume create "$vol18" >/dev/null; created_volumes+=("$vol18")
docker volume create "$vol19" >/dev/null; created_volumes+=("$vol19")

# 1. Seed the 18 server.
start "${RUN_ID}-18" "$vol18" "$FROM_IMG"
wait_ready "${RUN_ID}-18" || { docker logs "${RUN_ID}-18" 2>&1 | tail -20 >&2; fail "$FROM_IMG did not start"; }
docker exec "${RUN_ID}-18" psql -U "$APP" -d "$APP" -v ON_ERROR_STOP=1 -qc \
  "create table rehearsal(id int primary key, payload text);
   insert into rehearsal select g, md5(g::text) from generate_series(1, 1000) g;"
before=$(snapshot "${RUN_ID}-18")

# 2. Dump, and check the completion marker (grep: the marker is followed by `--` and a blank line).
docker exec "${RUN_ID}-18" pg_dumpall -U "$APP" > "$WORK/dump.sql"
[ "$(grep -c 'PostgreSQL database cluster dump complete' "$WORK/dump.sql")" = 1 ] || fail "the dump has no completion marker"
docker stop "${RUN_ID}-18" >/dev/null && docker rm "${RUN_ID}-18" >/dev/null

# 3. 19 must refuse the 18 volume.
start "${RUN_ID}-19-on-18" "$vol18" "$TO_IMG"
if wait_ready "${RUN_ID}-19-on-18"; then fail "$TO_IMG started on an 18 data volume; the new-volume premise is wrong"; fi
refused=yes
docker rm -f "${RUN_ID}-19-on-18" >/dev/null

# 4. Restore into a fresh 19 volume.
start "${RUN_ID}-19" "$vol19" "$TO_IMG"
wait_ready "${RUN_ID}-19" || { docker logs "${RUN_ID}-19" 2>&1 | tail -20 >&2; fail "$TO_IMG did not start on an empty volume"; }
docker exec -i "${RUN_ID}-19" psql -U "$APP" -d postgres -q < "$WORK/dump.sql" > /dev/null 2> "$WORK/restore.err" || true
unexpected=$(grep 'ERROR' "$WORK/restore.err" | grep -v -E "role \"$APP\" already exists|database \"$APP\" already exists" || true)
[ -z "$unexpected" ] || fail "unexpected restore errors: $unexpected"
after=$(snapshot "${RUN_ID}-19")
version=$(docker exec "${RUN_ID}-19" psql -U "$APP" -d "$APP" -tAc 'show server_version_num')
datadir=$(docker exec "${RUN_ID}-19" psql -U "$APP" -d "$APP" -tAc 'show data_directory')
docker rm -f "${RUN_ID}-19" >/dev/null

# 5. Rollback: 18 again on its untouched volume.
start "${RUN_ID}-18-back" "$vol18" "$FROM_IMG"
wait_ready "${RUN_ID}-18-back" || fail "$FROM_IMG did not restart on its own volume (rollback)"
rollback=$(snapshot "${RUN_ID}-18-back")
docker rm -f "${RUN_ID}-18-back" >/dev/null

echo "18=$before  19=$after  rollback=$rollback  19-refused-18-volume=$refused  19-version=$version  19-datadir=$datadir"
[ "$before" = "$after" ] || fail "restored rows differ from the 18 rows"
[ "$before" = "$rollback" ] || fail "the 18 volume changed (rollback rows differ)"
case "$version" in 19*) ;; *) fail "restored server is not 19 (server_version_num $version)";; esac
[ "$datadir" = /var/lib/postgresql/19/docker ] || fail "unexpected 19 data directory $datadir"
echo "rehearse: 18 -> dump -> 19 restore matched, and the 18 volume rolled back unchanged"
