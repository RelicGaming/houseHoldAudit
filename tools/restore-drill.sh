#!/usr/bin/env bash
# Backup and restore, for real: build a throwaway stack, put something in it, back it up,
# destroy it, restore onto an empty one with the README's commands, and check that everything
# came back and still works. CI runs this. It never touches a stack it did not create.
#
#   tools/restore-drill.sh            # needs Docker with Compose
set -euo pipefail

cd "$(dirname "$0")/.."
project="hha-drill-$$"
work="$(mktemp -d)"
env_file="$work/env"
offsite="$work/offsite"
mkdir -p "$offsite"
secret() { head -c 32 /dev/urandom | base64 | tr -d '\n'; }
password() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
{
  echo "APP_PORT=${DRILL_PORT:-18099}"
  echo "POSTGRES_PASSWORD=$(password)"
  echo "DB_OWNER_PASSWORD=$(password)"
  echo "DB_APP_PASSWORD=$(password)"
  echo "APP_ENCRYPTION_KEY=$(secret)"
} > "$env_file"

compose() { docker compose -p "$project" --env-file "$env_file" "$@"; }
cleanup() {
  # One-off containers (compose run) that were cut off are not removed by `down`.
  docker ps -aq --filter "label=com.docker.compose.project=$project" | xargs -r docker rm -f > /dev/null 2>&1 || true
  compose down -v --remove-orphans > /dev/null 2>&1 || true
  # Files copied out of containers may belong to root.
  docker run --rm -v "$work:/work:Z" postgres:18-alpine rm -rf /work/offsite /work/folder > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

step() { echo; echo "== $*"; }
fail() { echo "DRILL FAILED: $*" >&2; exit 1; }
sql() { compose exec -T db psql -U postgres -d household -v ON_ERROR_STOP=1 -Atc "$1"; }
head_of_chain() { sql "SELECT seq || ' ' || entry_hash FROM audit_head"; }
receipt=ab/cd/abcd-drill-receipt

step "a stack with a household and a receipt"
compose up -d --build --wait db app > /dev/null
compose exec -T -e NODE_ENV=development -e DEV_CREDENTIALS_FILE=/tmp/logins app node dist/seed.js
compose exec -T app sh -c "mkdir -p /data/uploads/ab/cd && echo 'a receipt' > /data/uploads/$receipt"
before="$(head_of_chain)"

step "back up and copy it somewhere else"
compose run --rm backup now
docker run --rm -v "${project}_hha_backups:/backups:ro" -v "$offsite:/out:Z" postgres:18-alpine \
  sh -c 'cp -a /backups/. /out/ && chmod -R a+rX /out'
dump="$(basename "$(ls "$offsite"/household_*.dump)")"

step "lose everything"
compose down -v > /dev/null

step "restore onto an empty stack"
compose up -d --wait db > /dev/null
timeout 300 docker compose -p "$project" --env-file "$env_file" \
  run --rm --no-deps -v "$offsite:/offsite:ro,Z" backup restore "/offsite/$dump"
compose create app > /dev/null
docker run --rm -v "$offsite:/offsite:ro,Z" -v "${project}_hha_uploads:/uploads" postgres:18-alpine \
  sh -c 'cp -a /offsite/uploads/. /uploads/ && chown -R 1000:1000 /uploads'
compose up -d --wait app > /dev/null || fail "the app did not start on the restored database"

step "check what came back"
[ "$(head_of_chain)" = "$before" ] || fail "the audit chain head differs"
compose exec -T app verify-audit --db || fail "the restored audit chain does not verify"
[ "$(compose exec -T app cat "/data/uploads/$receipt")" = 'a receipt' ] || fail "the receipt is missing"
strays="$(sql "SELECT count(*) FROM pg_tables WHERE schemaname = 'public' AND tableowner <> 'hha_owner'")"
[ "$strays" = 0 ] || fail "$strays tables are not owned by hha_owner"

step "check it still works"
compose run --rm migrate || fail "migrations no longer run"
compose run --rm backup now || fail "the next backup fails"
compose exec -T db sh -c 'PGPASSWORD="$DB_OWNER_PASSWORD" psql -h 127.0.0.1 -U hha_owner -d household -v ON_ERROR_STOP=1 -qc "BEGIN; ALTER TABLE notifications ADD COLUMN drill int; ROLLBACK;"' \
  || fail "a later upgrade could not change the schema"
if compose exec -T db sh -c 'PGPASSWORD="$DB_APP_PASSWORD" psql -h 127.0.0.1 -U hha_app -d household -v ON_ERROR_STOP=1 -qc "DELETE FROM audit_log"' 2> /dev/null; then
  fail "the app could delete audit history"
fi

step "backups into a folder on the host (BACKUP_PATH)"
folder="$work/folder"
mkdir -p "$folder"
# SELinux hosts only let containers into labelled folders.
chcon -t container_file_t "$folder" 2> /dev/null || true
BACKUP_PATH="$folder" compose run --rm backup now
ls "$folder"/household_*.dump > /dev/null 2>&1 || fail "no backup arrived in the host folder"
[ -e "$folder/uploads/${receipt}" ] || fail "no receipt arrived in the host folder"

step "restoring again, over a database that has data"
compose stop app > /dev/null
compose run --rm --no-deps -v "$offsite:/offsite:ro,Z" backup restore "/offsite/$dump"
compose up -d --wait app > /dev/null || fail "the app did not start after restoring over data"
[ "$(head_of_chain)" = "$before" ] || fail "the audit chain head differs after the second restore"

echo; echo "DRILL PASSED"
