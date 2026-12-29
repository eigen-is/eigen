#!/usr/bin/env bash
# The soak's entry point. It exports one git ref, installs it as a stranger would with docker/probe-lib.sh (the static
# web server behind a host proxy, hosted mail, no relay), starts MinIO on the stack's network for the team's S3 drive,
# writes stack.env and runs run.ts, which works the stack for DURATION_MIN, checks it and writes the summary. A run that
# passed then backs the server up, loses data/, restores the archive and runs the final check again. Every Docker
# object the run made goes on success, failure and Ctrl-C, unless KEEP=1. Exits 0 only on a PASS.
#
# Usage: ./docker/soak/soak.sh                  a run (knobs in docker/soak/README.md)
#        ./docker/soak/soak.sh final <run dir>  the final check again, on a KEEP=1 stack
#        ./docker/soak/soak.sh down <run dir>   removes a KEEP=1 stack
# Needs: docker, git, bun.

set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd -P)
CHECKOUT=$(cd "$HERE/../.." && pwd -P)

# run_ts <run dir> [final]: run.ts from the checkout, its output in run.log; the summary on stdout. What an earlier pass
# found and summed up goes first, so a pass that dies early can't show it as its own.
run_ts() {
    local code=0
    rm -f "$1/final-check.json" "$1/summary.txt"
    echo "soak: run.ts is running; follow it with: tail -f $1/run.log"
    (cd "$CHECKOUT" && bun docker/soak/src/run.ts "$@") >>"$1/run.log" 2>&1 || code=$?
    if [ -f "$1/summary.txt" ]; then cat "$1/summary.txt"; fi
    return "$code"
}

# round_trip <run dir>: with the users idle after the final check, ./eigen backup, then Eigen stopped, data/ set aside
# as data.lost, and ./eigen restore of the archive into an empty data/. The restore must end on its last line and the
# stack come back up. restore.json gets the archive, its size and both times, and on failure the error.
round_trip() {
    local archive='' bytes=0 backup_s=0 restore_s=0 started owner last
    header "backup and restore"
    started=$SECONDS
    eigen backup
    backup_s=$((SECONDS - started))
    archive=$(saved_archive)
    if [ "$CODE" != 0 ] || [ -z "$archive" ]; then
        restore_json "$1" "$archive" 0 "$backup_s" 0 "./eigen backup exited $CODE"
        return 1
    fi
    bytes=$(scratch_run stat -c %s "$INSTALL/backups/$archive")
    ok "./eigen backup saved $archive, $((bytes / 1048576)) MB, in ${backup_s}s"
    eigen stop
    if [ "$CODE" != 0 ]; then
        restore_json "$1" "$archive" "$bytes" "$backup_s" 0 "./eigen stop exited $CODE"
        return 1
    fi
    owner=$(owner_mode "$INSTALL/data")
    OUT=$(scratch_run sh -c 'mv "$1/data" "$1/data.lost" && mkdir "$1/data" && chown "$2" "$1/data" && chmod "$3" "$1/data"' \
        sh "$INSTALL" "${owner% *}" "${owner#* }" 2>&1) || {
        restore_json "$1" "$archive" "$bytes" "$backup_s" 0 "could not set data/ aside"
        return 1
    }
    ok "data/ is set aside, and an empty one ($owner) takes its place"
    started=$SECONDS
    eigen restore "$archive" --yes
    restore_s=$((SECONDS - started))
    last=$(printf '%s\n' "$OUT" | tail -n 1)
    # Nothing is kept aside: the swap removes an empty data/ it replaced, and the archive's .env.production is this one.
    if [ "$CODE" != 0 ] || [ "$last" != '└  Check that all is well.' ]; then
        restore_json "$1" "$archive" "$bytes" "$backup_s" "$restore_s" "./eigen restore exited $CODE, its last line '$last'"
        return 1
    fi
    if ! stack_up; then
        OUT=$(dc ps -a 2>&1)
        restore_json "$1" "$archive" "$bytes" "$backup_s" "$restore_s" "the stack is not up after the restore"
        return 1
    fi
    ok "./eigen restore put $archive back in ${restore_s}s, and the stack is up"
    restore_json "$1" "$archive" "$bytes" "$backup_s" "$restore_s"
}

# restore_json <run dir> <archive> <bytes> <backup s> <restore s> [error]: restore.json for the summary; with an error,
# also the last lines of OUT, the output of the command that failed.
restore_json() {
    local output=''
    if [ -n "${6:-}" ]; then
        fail "backup and restore: $6"
        show
        output=$(printf '%s\n' "$OUT" | tail -n 12)
    fi
    FILE="$1/restore.json" ARCHIVE="$2" BYTES="$3" BACKUP_S="$4" RESTORE_S="$5" ERROR="${6:-}" OUTPUT="$output" bun -e '
        const env = process.env;
        const roundTrip = {
            archive: env.ARCHIVE,
            bytes: Number(env.BYTES),
            backupS: Number(env.BACKUP_S),
            restoreS: Number(env.RESTORE_S),
            ...(env.ERROR ? { error: env.ERROR, output: env.OUTPUT.split("\n").filter(Boolean) } : {}),
        };
        await Bun.write(env.FILE, JSON.stringify(roundTrip, null, 1));
    '
}

# cleanup_extra: what harness_cleanup does not know of: the export, and MinIO's image when this run pulled it.
cleanup_extra() {
    if [ "${HARNESS_KEEP:-0}" = 1 ]; then return; fi
    if [ "${MINIO_IMAGE_PREEXISTED:-1}" = 0 ]; then docker image rm "$MINIO_IMAGE" >/dev/null 2>&1 || true; fi
    case "${EXPORT:-}" in */eigentest-soaksrc.*) rm -rf "$EXPORT" ;; esac
}

if [ "${1:-}" = final ] || [ "${1:-}" = down ]; then
    DIR=${2:?"usage: $0 $1 <run dir>"}
    # shellcheck source=/dev/null
    . "$DIR/stack.env"
    if [ "$1" = final ]; then
        run_ts "$DIR" final
        exit $?
    fi
    case "$PROJECT" in eigentestsoak[0-9]*) ;; *) echo "soak: '$PROJECT' is not a soak project; refusing" >&2; exit 1 ;; esac
    if [ -f "$EXPORT/docker/probe-lib.sh" ]; then . "$EXPORT/docker/probe-lib.sh"; else . "$CHECKOUT/docker/probe-lib.sh"; fi
    HARNESS_PROJECTS=" $MINIO_PROJECT $PROJECT"
    for name in $IMAGES; do export "$(image_key "$name")=eigentest-$name:$RUN"; done
    HARNESS_KEEP=0
    harness_cleanup
    cleanup_extra
    echo "soak: removed $PROJECT and $MINIO_PROJECT"
    exit 0
fi

LOGS=${SOAK_LOGS:-/tmp/eigen-soak}
DIR="$LOGS/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$DIR"
case "$DIR/" in "$CHECKOUT"/*) echo "soak: SOAK_LOGS must lie outside the checkout" >&2; exit 1 ;; esac
exec > >(tee -a "$DIR/soak.log") 2>&1

others=$( (docker ps -a --format '{{.Label "com.docker.compose.project"}}'; docker network ls --format '{{.Name}}') |
    grep '^eigentestsoak' | sort -u || true)
if [ -n "$others" ]; then
    echo "soak: another soak's Docker objects exist ($(echo "$others" | tr '\n' ' ')); run './docker/soak/soak.sh down <its run dir>' first"
    exit 1
fi

REF=${REF:-HEAD}
SHA=$(git -C "$CHECKOUT" rev-parse --verify "$REF^{commit}")
git -C "$CHECKOUT" log --oneline -1 "$SHA" >"$DIR/build-info.txt"
# probe-lib builds the tracked files of the tree it is sourced from, so the ref goes into a fresh repo of its own.
EXPORT=$(mktemp -d "${TMPDIR:-/tmp}/eigentest-soaksrc.XXXXXX")
trap 'rm -rf "$EXPORT"' EXIT
git -C "$CHECKOUT" archive --format=tar "$SHA" | tar -xf - -C "$EXPORT"
git -C "$EXPORT" init -q
git -C "$EXPORT" add -A -f .
git -C "$EXPORT" -c user.name=soak -c user.email=soak@eigen.invalid commit -qm "soak $REF $SHA"
echo "soak: $REF = $(cat "$DIR/build-info.txt") → $DIR"

if [ "${KEEP:-0}" = 1 ]; then export HARNESS_KEEP=1; fi
# shellcheck source=/dev/null
. "$EXPORT/docker/probe-lib.sh"
scratch_init soak
# set +e: under set -e the (exit $code) of a failed run would end the trap before harness_cleanup.
trap 'code=$?; set +e; harness_cleanup; cleanup_extra; (exit $code)' EXIT
new_install "eigentestsoak$$"
write_override
MINIO_PROJECT="eigentestsoakminio$$"
# A network with a container on it can't be removed, so MinIO's project goes first.
HARNESS_PROJECTS=" $MINIO_PROJECT$HARNESS_PROJECTS"
MINIO_IMAGE=$(sed -n 's/^ *image: *//p' "$EXPORT/scripts/s3-local/docker-compose.yml" | head -n 1)
MINIO_IMAGE_PREEXISTED=0
if docker image inspect "$MINIO_IMAGE" >/dev/null 2>&1; then MINIO_IMAGE_PREEXISTED=1; fi
# The launcher runs as the host user, who set Eigen up, as an operator would.
OPERATOR="$(id -u):$(id -g)"
ADMIN_EMAIL=alice@eigen.test
ADMIN_PASSWORD="soak-$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
# What `down` needs, written before anything can fail.
cat >"$DIR/stack.env" <<ENV
RUN='$RUN'
SCRATCH='$SCRATCH'
SCRATCH_BOX='$SCRATCH_BOX'
CLI_IMAGE='$CLI_IMAGE'
PROJECT='$PROJECT'
MINIO_PROJECT='$MINIO_PROJECT'
MINIO_IMAGE='$MINIO_IMAGE'
MINIO_IMAGE_PREEXISTED='$MINIO_IMAGE_PREEXISTED'
EXPORT='$EXPORT'
ENV

header "setup: static behind a host proxy, hosted mail"
run_setup "$SCRATCH/setup.log" --user "$OPERATOR" --yes --domain localhost --mail --mail-domain eigen.test \
    --contact-email admin@eigen.test --proxy "127.0.0.1:$PORT_STATIC" --no-relay
cp "$SCRATCH/setup.log" "$DIR/setup.log"
stack_up || abort "the stack is not up: $(dc ps -a 2>&1)"
BASE="http://localhost:$PORT_STATIC/eigen"
JAR="$SCRATCH/admin-session"
create_admin "$SCRATCH/setup.log" "$ADMIN_PASSWORD" || abort "no admin from the setup link"
ok "admin $ADMIN_EMAIL ($ADMIN_ID)"

container() {
    docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$1" \
        --format '{{.Names}}' | head -n 1
}
API=$(container eigen-api)
NETWORK=$(docker network ls --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Name}}' | grep '_eigen$' | head -n 1)

header "MinIO on $NETWORK"
# The repo's own MinIO, without its host ports (9000 may be the owner's), on the stack's network as soakminio.
cat >"$SCRATCH/minio.override.yml" <<YML
services:
  minio:
    ports: !reset []
    networks:
      eigen:
        aliases: [soakminio]
networks:
  eigen:
    external: true
    name: $NETWORK
YML
docker compose -p "$MINIO_PROJECT" -f "$EXPORT/scripts/s3-local/docker-compose.yml" -f "$SCRATCH/minio.override.yml" \
    up -d --quiet-pull
MINIO=$(docker ps --filter "label=com.docker.compose.project=$MINIO_PROJECT" --format '{{.Names}}' | head -n 1)
for _ in $(seq 1 30); do
    if docker exec "$API" curl -sf -o /dev/null http://soakminio:9000/minio/health/live; then break; fi
    sleep 1
done
docker exec "$API" curl -sf -o /dev/null http://soakminio:9000/minio/health/live || abort "eigen-api cannot reach MinIO"
ok "eigen-api reaches http://soakminio:9000"

cat >>"$DIR/stack.env" <<ENV
BASE='$BASE'
ORIGIN='https://localhost'
API_CONTAINER='$API'
POSTFIX_CONTAINER='$(container postfix)'
DOVECOT_CONTAINER='$(container dovecot)'
PORT_IMAPS='$PORT_IMAPS'
MINIO_CONTAINER='$MINIO'
ADMIN_EMAIL='$ADMIN_EMAIL'
ADMIN_PASSWORD='$ADMIN_PASSWORD'
S3_ENDPOINT='http://soakminio:9000'
S3_BUCKET='eigen'
S3_PREFIX='soak-$RUN'
S3_KEY='minioadmin'
S3_SECRET='minioadmin'
S3_REGION='eu-west-1'
ENV

header "run"
code=0
run_ts "$DIR" || code=$?
# A failed run's beliefs are no state an archive must match, so only a passing run does the round trip.
if [ "$code" = 0 ]; then
    # The first pass's PASS is not the run's.
    rm -f "$DIR/summary.txt"
    if round_trip "$DIR"; then
        header "the final check again, on the restored server"
        run_ts "$DIR" final || code=$?
    else
        (cd "$CHECKOUT" && bun docker/soak/src/summary.ts "$DIR") || true
        code=1
    fi
fi
if [ "${KEEP:-0}" = 1 ]; then echo "soak: KEEP=1, the stack stays; './docker/soak/soak.sh down $DIR' removes it"; fi
echo "soak: logs in $DIR"
exit "$code"
