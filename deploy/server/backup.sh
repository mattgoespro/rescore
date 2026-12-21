#!/usr/bin/env bash
# Daily library backup, kept 14 days. The titles are not backed up: the API
# rebuilds them from IMDb. Restore by loading a dump into a built catalogue:
#   gunzip -c library-<date>.sql.gz | sqlite3 /var/lib/rescore/catalog.sqlite
# Its rows list values by position, so load it into a catalogue with the same
# library_entries columns; an update that adds one makes older dumps fail.
set -euo pipefail
data=/var/lib/rescore
out="$data/backups"
stamp=$(date -u +%F)
mkdir -p "$out"
sqlite3 -readonly "$data/catalog.sqlite" \
  ".dump library_entries library_tombstones preferences catalog_meta" |
  gzip >"$out/library-$stamp.sql.gz.tmp"
mv "$out/library-$stamp.sql.gz.tmp" "$out/library-$stamp.sql.gz"
for name in clients password; do
  if [[ -f "$data/$name.json" ]]; then
    cp "$data/$name.json" "$out/$name-$stamp.json"
  fi
done
find "$out" -type f \( -name 'library-*.sql.gz' -o -name 'clients-*.json' -o -name 'password-*.json' \) -mtime +13 -delete
