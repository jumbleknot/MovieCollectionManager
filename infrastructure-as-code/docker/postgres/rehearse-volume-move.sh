#!/usr/bin/env bash
# Rehearse moving an existing PostgreSQL data volume onto mcm-postgres:18 (feature 119, US2 / FR-010).
#
# For each base image production volumes were created by, this:
#   1. initialises a throwaway volume with that base and writes 1000 rows,
#   2. records the row count and a checksum, then removes the container,
#   3. starts the SAME volume on mcm-postgres:18,
#   4. requires the same count and checksum, and "Skipping initialization" in the log
#      (the entrypoint saw an existing cluster and did not re-initialise it),
#   5. removes every container and volume it created, whatever happened.
#
# It never builds the variant itself: run it through `pnpm nx postgres-volume-rehearsal infrastructure-as-code`,
# which depends on the `postgres-image` target. Exit 0 only when every base matches.
set -euo pipefail

VARIANT=mcm-postgres:18
# The two bases in production before feature 119 (keycloak, agents and dev-usage; then Langfuse and Unleash).
BASES=(
  'postgres:18.7-alpine3.23@sha256:339a86bf416979bb4d3d2e30a1f9e096e7302564faff4151b804cf53463059d5'
  'postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71'
)
RUN_ID="pgrehearse-$$"
PW=rehearsal-only

if ! docker image inspect "$VARIANT" >/dev/null 2>&1; then
  echo "rehearse: $VARIANT is not present. Build it first: pnpm nx postgres-image infrastructure-as-code" >&2
  exit 2
fi

created_containers=()
created_volumes=()
cleanup() {
  for c in "${created_containers[@]}"; do docker rm -f "$c" >/dev/null 2>&1 || true; done
  for v in "${created_volumes[@]}"; do docker volume rm -f "$v" >/dev/null 2>&1 || true; done
}
trap cleanup EXIT

wait_ready() { # <container>: wait until the server accepts queries, bounded
  local c=$1 i
  for i in $(seq 1 90); do
    if docker exec "$c" psql -U postgres -tAc 'select 1' >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "rehearse: $c did not become ready in 90 s" >&2
  docker logs "$c" 2>&1 | tail -20 >&2
  return 1
}

snapshot() { # <container>: "<count>:<md5 of the ordered rows>"
  docker exec "$1" psql -U postgres -tAc \
    "select count(*) || ':' || md5(string_agg(id || '/' || payload, ',' order by id)) from rehearsal"
}

failed=0
for i in "${!BASES[@]}"; do
  base=${BASES[$i]}
  vol="${RUN_ID}-vol${i}"
  docker volume create "$vol" >/dev/null
  created_volumes+=("$vol")

  c1="${RUN_ID}-base${i}"
  created_containers+=("$c1")
  docker run -d --name "$c1" -e POSTGRES_PASSWORD="$PW" -v "$vol:/var/lib/postgresql" "$base" >/dev/null
  wait_ready "$c1"
  docker exec "$c1" psql -U postgres -v ON_ERROR_STOP=1 -qc \
    "create table rehearsal(id int primary key, payload text);
     insert into rehearsal select g, md5(g::text) from generate_series(1, 1000) g;"
  before=$(snapshot "$c1")
  docker stop "$c1" >/dev/null
  docker rm "$c1" >/dev/null

  c2="${RUN_ID}-variant${i}"
  created_containers+=("$c2")
  docker run -d --name "$c2" -e POSTGRES_PASSWORD="$PW" -v "$vol:/var/lib/postgresql" "$VARIANT" >/dev/null
  wait_ready "$c2"
  after=$(snapshot "$c2")
  skipped=no
  if docker logs "$c2" 2>&1 | grep -q 'Skipping initialization'; then skipped=yes; fi
  runs_as=$(docker exec "$c2" sh -c 'stat -c %U /proc/1')
  docker rm -f "$c2" >/dev/null

  same=no
  [ "$before" = "$after" ] && same=yes
  echo "base=${base%%@*}@${base##*@sha256:}" | cut -c1-80
  echo "  before=$before after=$after same=$same skipped-init=$skipped pid1-user=$runs_as"
  if [ "$same" != yes ] || [ "$skipped" != yes ] || [ "$runs_as" != postgres ]; then failed=1; fi
done

if [ "$failed" -ne 0 ]; then
  echo "rehearse: FAILED — a volume did not start unchanged on $VARIANT" >&2
  exit 1
fi
echo "rehearse: every base's volume started unchanged on $VARIANT"
