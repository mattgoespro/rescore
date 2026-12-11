# Alerting for the catalogue server

## Goal

You hear about an outage within 5 minutes, on your phone, whether the API, Caddy, DNS, the server's timers, its disk or its backups failed.

## Today

- `npm run server:status` reports service state, memory, disk, cataloguing and certificate expiry, and exits 1 if something needs attention. It only runs when you run it.
- Nothing watches the server from outside, and nothing notices a timer or backup that silently stopped. An outage is found when the app fails.

## How the server is reached

`phone / desktop ─HTTPS 443─▶ Caddy ─▶ 127.0.0.1:3848`, the paired-device listener. Every request through Caddy needs a device key, so `GET https://<host>/health` without one answers `401` when DNS, TLS, Caddy and the API are all up, `502` when the API is down, and times out when the API is hung.

## Your decision

The alert services. Recommended, all free:

- **UptimeRobot** for the outside HTTP check.
- **Healthchecks.io** for heartbeats (dead man's switches).
- Both notify the **ntfy** app on the phone, and email as a fallback.

You create the accounts. The heartbeat URLs go in `/etc/rescore/alerts.env` (root only, mode `600`) on the server, never in the repo.

## Steps

1. **Outside uptime check** of `https://<host>/health` every minute, **expecting `401`**.
   - A 401 proves the whole path answered without putting a device key in a third-party service.
   - It alerts after 2 consecutive failures, and again when it recovers.
2. **Health heartbeat.** New `rescore-heartbeat.timer` (every 5 minutes) running `deploy/server/heartbeat.sh`, which pings the health heartbeat URL only when:
   - `curl -fs -m 10 http://127.0.0.1:3847/health` answers, and
   - the data disk (`/var/lib/rescore`) is under 85% full.

   Healthchecks.io alerts when 10 minutes pass without a ping. This catches what the outside check cannot: a full disk coming, or the server's own timers stopped.

   If a health watchdog timer exists on the server (`2026-12-10-server-resilience-1-self-healing.md`), fold this into it instead of adding a second timer.

3. **Backup heartbeat.** `deploy/server/backup.sh` pings its own heartbeat URL as its last step, so a backup that fails or stops running alerts within a day. If off-host backups exist (`2026-12-10-server-resilience-3-recovery.md`), it pings only after the off-host copy is written.
4. **Pings never fail their caller:** `curl -fsS -m 10 --retry 3 "$url" || true`, and a missing URL in the env file skips the ping with a journal line.
5. **`setup.sh`** installs the timer and creates an empty `alerts.env` if none exists, so the server works before the accounts do.
6. **`server:status`** shows whether each heartbeat URL is configured, and the time of the last successful ping.
7. **Docs:** in `docs/server-deployment.md` (Checking on it): what each alert means, where it goes, and how to pause the uptime check and heartbeats before planned work.

## Proof

| Fault               | Injection                                                                | Pass when                                           |
| ------------------- | ------------------------------------------------------------------------ | --------------------------------------------------- |
| Public address down | `sudo ufw deny 443` for 5 minutes (never 22), then `ufw delete deny 443` | Phone alert within 5 minutes; recovery notice after |
| API down            | `sudo systemctl stop rescore` for 12 minutes                             | Uptime alert and heartbeat alert both arrive        |
| Timers stopped      | `sudo systemctl stop rescore-heartbeat.timer` for 12 minutes             | Heartbeat alert arrives                             |
| Backup missing      | Disable `rescore-backup.timer` past its grace period                     | Backup heartbeat alert arrives                      |
| Disk filling        | Lower the threshold to the current use for one run                       | Heartbeat withheld and alert arrives                |

Restore every injection afterwards and confirm each check returns to up.

## Rollback

`sudo systemctl disable --now rescore-heartbeat.timer`, and pause the checks in the services' dashboards.

## Out of scope

- Metrics dashboards (Prometheus, Grafana): one user and one process do not need them; `server:status` covers inspection.
- Alerting on response times; revisit if slow answers become the complaint rather than outages.

## Checks

- `bash -n` and `shellcheck` on `heartbeat.sh`, `backup.sh` and `setup.sh`.
- `npm run check`.
- `npm run server:status` exits 0.

## Done when

Every row in Proof alerted on the phone within its time, and every check reads up afterwards.
