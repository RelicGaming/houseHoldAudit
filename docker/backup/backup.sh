#!/bin/sh
# Nightly logical backup. Sleeps until BACKUP_TIME (HH:MM, container TZ), dumps the database
# in pg_dump custom format to /backups, and deletes dumps older than BACKUP_KEEP_DAYS.
# Restore steps are in the README.
set -eu

BACKUP_TIME="${BACKUP_TIME:-03:00}"
KEEP="${BACKUP_KEEP_DAYS:-30}"

case "$BACKUP_TIME" in
  [0-2][0-9]:[0-5][0-9]) ;;
  *) echo "BACKUP_TIME must be HH:MM, got '$BACKUP_TIME'" >&2; exit 1 ;;
esac

run_backup() {
  stamp="$(date +%Y-%m-%d_%H%M)"
  file="/backups/household_${stamp}.dump"
  echo "backup: dumping to $file"
  pg_dump --format=custom --no-owner --file="$file.partial"
  mv "$file.partial" "$file"
  find /backups -name 'household_*.dump' -type f -mtime "+$KEEP" -print -delete
  echo "backup: done ($(du -h "$file" | cut -f1))"
}

if [ "${1:-}" = "now" ]; then
  run_backup
  exit 0
fi

while true; do
  now=$(date +%s)
  target=$(date -d "$(date +%Y-%m-%d) $BACKUP_TIME" +%s 2>/dev/null || date -D '%Y-%m-%d %H:%M' -d "$(date +%Y-%m-%d) $BACKUP_TIME" +%s)
  [ "$target" -le "$now" ] && target=$((target + 86400))
  echo "backup: next run at $(date -d "@$target" 2>/dev/null || echo "$BACKUP_TIME")"
  sleep $((target - now))
  run_backup || echo "backup: FAILED" >&2
done
