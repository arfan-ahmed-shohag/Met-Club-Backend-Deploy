#!/bin/bash
# Met Club backups, run from sys-admin's crontab.
#   backup.sh db       PostgreSQL dump, keeps 14 days
#   backup.sh uploads  uploaded files as .tgz, keeps 5 weeks
# Files go to ~/Met_Club/backups (owner-only). Copy them off the server too:
# a dead disk takes the backups with it.
set -euo pipefail
dir="$HOME/Met_Club/backups"
mkdir -p "$dir"
chmod 700 "$dir"
umask 077
day=$(date -u +%F)
log() { echo "$(date -u +%FT%TZ) $*" >> "$dir/backup.log"; }

case "${1:-}" in
  db)
    out="$dir/db-$day.dump"
    cd "$HOME/Met_Club/deploy/backend"
    if docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' \
         < /dev/null > "$out.tmp" && [ -s "$out.tmp" ]; then
      mv "$out.tmp" "$out"; chmod 600 "$out"
    else
      rm -f "$out.tmp"; log "db FAILED"; exit 1
    fi
    find "$dir" -name 'db-*.dump' -mtime +14 -delete
    log "db ok $(du -h "$out" | cut -f1)"
    ;;
  uploads)
    out="$dir/uploads-$day.tgz"
    if docker run --rm --user "$(id -u):$(id -g)" \
         -v met-club-uploads:/from:ro -v "$dir":/to alpine:3 \
         tar czf "/to/uploads-$day.tgz.tmp" -C /from . && [ -s "$out.tmp" ]; then
      mv "$out.tmp" "$out"; chmod 600 "$out"
    else
      rm -f "$out.tmp"; log "uploads FAILED"; exit 1
    fi
    find "$dir" -name 'uploads-*.tgz' -mtime +35 -delete
    log "uploads ok $(du -h "$out" | cut -f1)"
    ;;
  *)
    echo "usage: $0 db|uploads" >&2; exit 2
    ;;
esac
