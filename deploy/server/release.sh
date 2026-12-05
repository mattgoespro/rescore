#!/usr/bin/env bash
# Installs one API release and switches to it, or switches back if it does not
# start. Run as root by `npm run deploy:server -- release`.
#
#   /opt/rescore/release.sh <release.tgz>
set -euo pipefail

archive="${1:?release archive}"
root=/opt/rescore
dir="$root/releases/$(date -u +%Y%m%dT%H%M%SZ)"
previous="$(readlink -f "$root/current" 2>/dev/null || true)"

mkdir -p "$dir"
tar -xzf "$archive" -C "$dir"
# Installs the runtime packages; better-sqlite3 builds for this machine.
(cd "$dir" && npm install --omit=dev --no-audit --no-fund --no-package-lock --loglevel=error)

switch_to() {
  ln -sfn "$1" "$root/current.next"
  mv -T "$root/current.next" "$root/current"
  systemctl restart rescore.service
}

healthy() {
  for _ in $(seq 1 60); do
    if curl -fs -o /dev/null http://127.0.0.1:3847/health; then return 0; fi
    sleep 1
  done
  return 1
}

switch_to "$dir"
if ! healthy; then
  echo "The new release did not answer /health. Recent log:" >&2
  journalctl -u rescore.service -n 30 --no-pager >&2 || true
  if [[ -n "$previous" && -d "$previous" ]]; then
    echo "Switching back to $(basename "$previous")." >&2
    switch_to "$previous"
  fi
  exit 1
fi
echo "Released $(basename "$dir")."

# Keep the three newest releases.
ls -1dt "$root"/releases/*/ | tail -n +4 | xargs -r rm -rf
rm -f "$archive"
