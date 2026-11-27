#!/bin/sh
# Nightly backup. Sleeps until BACKUP_TIME (HH:MM, container TZ), dumps the database in
# pg_dump custom format to /backups, deletes dumps older than BACKUP_KEEP_DAYS, and copies
# new receipt files to /backups/uploads. Receipts never change and are never deleted, so each
# is copied once and kept.
#
#   backup.sh                 run every night
#   backup.sh now             back up once
#   backup.sh restore FILE    replace the database with FILE (see the README)
set -eu

BACKUP_TIME="${BACKUP_TIME:-03:00}"
KEEP="${BACKUP_KEEP_DAYS:-30}"
BACKUPS="${BACKUP_DIR:-/backups}"
UPLOADS="${UPLOADS_DIR:-/uploads}"

case "$BACKUP_TIME" in
  [0-2][0-9]:[0-5][0-9]) ;;
  *) echo "BACKUP_TIME must be HH:MM, got '$BACKUP_TIME'" >&2; exit 1 ;;
esac

# Copies the receipt files not copied before. Under a temporary name first, so a copy that
# fails part way is not taken for a good one.
copy_uploads() {
  if [ ! -d "$UPLOADS" ]; then
    echo "backup: no $UPLOADS folder; receipts were not backed up" >&2
    return 0
  fi
  mkdir -p "$BACKUPS/uploads"
  copied=0
  failed=0
  list="$(mktemp)"
  (cd "$UPLOADS" && find . -type f ! -name '*.partial') > "$list"
  while IFS= read -r file; do
    target="$BACKUPS/uploads/${file#./}"
    [ -e "$target" ] && continue
    mkdir -p "$(dirname "$target")"
    if cp "$UPLOADS/${file#./}" "$target.partial" && mv "$target.partial" "$target"; then
      copied=$((copied + 1))
    else
      rm -f "$target.partial"
      failed=$((failed + 1))
    fi
  done < "$list"
  rm -f "$list"
  echo "backup: $copied new receipt files copied"
  [ "$failed" -eq 0 ] || { echo "backup: $failed receipt files could not be copied" >&2; return 1; }
}

# `|| return 1` throughout: `set -e` is off inside a function called from `||`.
run_backup() {
  stamp="$(date +%Y-%m-%d_%H%M)"
  file="$BACKUPS/household_${stamp}.dump"
  echo "backup: dumping to $file"
  pg_dump --format=custom --no-owner --file="$file.partial" || { rm -f "$file.partial"; return 1; }
  mv "$file.partial" "$file" || return 1
  find "$BACKUPS" -maxdepth 1 -name 'household_*.dump' -type f -mtime "+$KEEP" -print -delete
  echo "backup: done ($(du -h "$file" | cut -f1))"
  # After the dump: every receipt the dump mentions is already on disk.
  copy_uploads || return 1
}

# Replaces everything in the database with the dump, as its owner, in one transaction: if any
# part fails, the database is left as it was.
#
# The public schema is emptied first, so the same steps work on a new database and over an old
# one. Everything restored belongs to hha_owner, which the migrate and backup containers sign
# in as; the extension is created fresh rather than taken from the dump.
run_restore() {
  file="$1"
  [ -r "$file" ] || { echo "restore: no such backup: $file" >&2; exit 2; }
  work="$(mktemp -d)"
  pg_restore --list "$file" | grep -vE ' (EXTENSION|SCHEMA) - | COMMENT - EXTENSION ' > "$work/list"
  pg_restore --no-owner --use-list="$work/list" --file="$work/restore.sql" "$file"
  cat > "$work/empty.sql" <<'SQL'
SET client_min_messages = warning;
DROP SCHEMA IF EXISTS public CASCADE;
CREATE SCHEMA public AUTHORIZATION CURRENT_USER;
GRANT USAGE ON SCHEMA public TO hha_app;
CREATE EXTENSION citext;
SQL
  echo "restore: loading $file"
  psql --quiet --no-psqlrc --set=ON_ERROR_STOP=1 --single-transaction --output=/dev/null \
    --file="$work/empty.sql" --file="$work/restore.sql"
  rm -rf "$work"
  echo "restore: done"
}

case "${1:-}" in
  "") ;;
  now)
    run_backup
    exit 0
    ;;
  restore)
    run_restore "${2:?restore needs the backup file}"
    exit 0
    ;;
  *)
    echo "backup: unknown command \"$1\" (now, or restore FILE)" >&2
    exit 2
    ;;
esac

while true; do
  now=$(date +%s)
  target=$(date -d "$(date +%Y-%m-%d) $BACKUP_TIME" +%s 2>/dev/null || date -D '%Y-%m-%d %H:%M' -d "$(date +%Y-%m-%d) $BACKUP_TIME" +%s)
  [ "$target" -le "$now" ] && target=$((target + 86400))
  echo "backup: next run at $(date -d "@$target" 2>/dev/null || echo "$BACKUP_TIME")"
  sleep $((target - now))
  run_backup || echo "backup: FAILED" >&2
done
