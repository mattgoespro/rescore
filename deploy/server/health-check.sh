#!/usr/bin/env bash
# Restarts the catalogue API when /health has failed 6 checks in a row (3
# minutes at one check every 30 seconds). systemd restarts a process that
# exits; this catches one that stays alive but never answers, such as a
# blocked thread. The longest stall an IMDb import causes is about 16 s.
# rescore-health.timer runs it as root.
set -uo pipefail

limit=6
grace=120
counter=/run/rescore-health

# Only a running API is checked: one starting, restarting after a crash, or
# stopped on purpose is left alone.
if [[ "$(systemctl show rescore -p ActiveState --value)" != active ]]; then
  rm -f "$counter"
  exit 0
fi
started_us="$(systemctl show rescore -p ActiveEnterTimestampMonotonic --value)"
uptime_s="$(cut -d. -f1 /proc/uptime)"
if ((uptime_s - started_us / 1000000 < grace)); then
  rm -f "$counter"
  exit 0
fi

if curl -fs -m 10 -o /dev/null http://127.0.0.1:3847/health; then
  rm -f "$counter"
  exit 0
fi

failures=$(($(cat "$counter" 2>/dev/null || echo 0) + 1))
if ((failures < limit)); then
  echo "$failures" >"$counter"
  echo "API did not answer /health ($failures of $limit)"
  exit 0
fi
rm -f "$counter"
echo "Restarting the API: /health failed $limit checks in a row"
# A hung API cannot drain on SIGTERM, so kill it outright; Restart=always
# starts it again, WAL keeps the database whole, and the API reports the
# restart as unexpected because it never shut down cleanly.
systemctl kill -s KILL --kill-whom=main rescore.service
