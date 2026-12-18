# Self-healing catalogue server

## Goal

The catalogue API on the Alwyzon server recovers by itself, within 2 minutes, from every fault one machine can recover from: a crash, a clean exit, an out-of-memory kill, a hung API, a Caddy crash and a reboot.

## Targets

| Fault                   | Target                     | Today                              |
| ----------------------- | -------------------------- | ---------------------------------- |
| Crash or OOM kill       | Serving again within 30 s  | About 10 s                         |
| Clean exit (code 0)     | Serving again within 45 s  | Stays down until you restart it    |
| Hung API (blocked loop) | Serving again within 4 min | Stays down until you notice        |
| Caddy crash             | Serving again within 15 s  | Depends on Caddy's packaged unit   |
| Reboot                  | Serving again within 3 min | Units are enabled; not measured    |
| OOM victim              | Always the API             | Whichever process the kernel picks |

## How the server runs today

- **Machine:** Alwyzon Virtual Server XS, Ubuntu 24.04, 2 vCPU, 2 GB RAM plus 2 GB swap, 40 GB disk.
- **Path:** `phone / desktop ─HTTPS─▶ Caddy ─▶ 127.0.0.1:3848` (paired-device listener). The loopback listener on `127.0.0.1:3847` has no token and only processes on the server reach it.
- **`deploy/server/rescore.service`:** runs `node --max-old-space-size=1536 dist/index.js` as `rescore` from `/opt/rescore/current`, with `Restart=on-failure`, `RestartSec=10` and `TimeoutStopSec=35`. On SIGTERM the API drains its work queues and closes SQLite within 29 s (`apps/api/src/index.ts`).
- **SQLite** runs in WAL mode with a 15 s busy timeout, so a `kill -9` loses no committed write.
- **The stall watch** (`apps/api/src/log/stall.ts`) logs, with `phase: "stall"`, anything that holds the API's one thread for a second or more.
- **`setup.sh`** is idempotent and installs every server file; `unattended-upgrades` installs security updates but never reboots.

## Gaps this closes

1. **A hung API is never restarted.** systemd only sees the process exit. An event loop blocked by SQLite, or a deadlocked await, keeps the process alive while every request times out.
2. **A clean exit stays down.** `Restart=on-failure` does not restart after exit code 0, which the loopback stop route (`apps/api/src/app.ts`) and an unexpected `process.exit(0)` both produce.
3. **The kernel's OOM killer picks its victim.** With a 1.5 GB heap on 2 GB, it may kill Caddy or sshd instead of Node.
4. **Unbounded growth.** The journal has no cap; the poster cache, swap and backups share the disk with the database.
5. **Kernel updates never take effect** without a reboot.

## Before starting

1. **Baseline.** Record how the server behaves today, so the change is measured:
   - Crash: `sudo systemctl kill -s KILL rescore`, then time until `curl -fs http://127.0.0.1:3847/health` answers.
   - Clean exit: `sudo systemctl kill -s TERM --kill-whom=main rescore`, then check `systemctl is-active rescore`. Expected: inactive.
   - Hang: `sudo systemctl kill -s STOP rescore`, wait 5 minutes, then `sudo systemctl kill -s CONT rescore`. Expected: never restarted.

   Use `npm run server:drill -- <scenario>`` instead (`scripts/server-drill.mjs`; scenarios in `docs/server-deployment.md`, Drills).

2. **Measure the longest legitimate stall.** During or after an IMDb import, read `journalctl -u rescore | grep '"stall"'`. The watchdog threshold in step 2 must sit well above the longest one, or it will kill imports. If an import blocks the thread for minutes, fix that stall first, since it already blocks every client request, rather than raising the threshold.
3. **Back up** with `sudo /opt/rescore/backup.sh` before changing the units.

## Steps

All in `deploy/server/`, applied by re-running `npm run deploy:server -- setup`.

1. **`rescore.service`**
   - `Restart=always`. `systemctl stop` still stops it; any other exit restarts it.
   - `OOMScoreAdjust=500`, so the kernel kills the API before Caddy or sshd, and systemd brings it back.
   - No `MemoryHigh` or `MemoryMax`. `MemoryHigh=1700M` was tried and removed: near the API's 1.5 GB heap it pushed the credits import into swap until health checks failed.
   - Leave start limits at the default. At `RestartSec=10` the burst limit never trips, so a crash loop keeps retrying rather than giving up.
2. **Health watchdog.** New `rescore-health.service` (oneshot) and `rescore-health.timer` (every 30 s) running `deploy/server/health-check.sh`:
   - `curl -fs -m 10 http://127.0.0.1:3847/health`. On success it clears a failure counter in `/run/rescore-health`.
   - After **6 consecutive failures (3 minutes)**, or the threshold the stall measurement supports, it logs why to the journal and kills the API with `systemctl kill -s KILL --kill-whom=main rescore`; `Restart=always` starts it again. A blocked thread cannot drain on SIGTERM anyway, WAL keeps the database consistent, and the API then reports the restart as unexpected (`2026-12-10-server-resilience-4-clients.md`). It first ran `systemctl restart rescore`, which waited out `TimeoutStopSec=35` on a blocked thread.
   - It skips while the unit is `activating`, inactive by `systemctl stop`, or within 2 minutes of a start, so a slow start or planned stop is never restarted.
   - Why not systemd `WatchdogSec`: it needs `sd_notify` from Node, a native dependency, and a ping from inside the process proves less than an HTTP answer does.
3. **Caddy:** a drop-in `/etc/systemd/system/caddy.service.d/restart.conf` with `Restart=always` and `RestartSec=5`.
4. **Disk and logs:**
   - journald `SystemMaxUse=500M`, in a drop-in under `/etc/systemd/journald.conf.d/`.
   - Confirm the poster cache's cap holds on the server, and that backups keep their 14-day rotation.
5. **Planned reboots:** `Unattended-Upgrade::Automatic-Reboot "true"` and `Automatic-Reboot-Time "04:30"`, so kernel fixes apply. Every unit and timer is enabled, so each reboot must recover by itself.
6. **`server:status`** (`scripts/server.mjs`) shows the restart count since boot (`systemctl show -p NRestarts rescore`) and the watchdog's last restart with its reason.
7. **Docs:** the restart policy, the watchdog, its threshold and the reboot window in `docs/server-deployment.md` (Shape, Upkeep and Limits).

## Proof

Each against the server, timed from the injection to `/health` answering on loopback and `401` on the public address:

| Fault       | Injection                                                               | Pass when                                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Crash       | `systemctl kill -s KILL rescore`                                        | Back within 30 s; `PRAGMA integrity_check` ok                                                                                                                           |
| Clean exit  | `systemctl kill -s TERM --kill-whom=main rescore`                       | Back within 45 s                                                                                                                                                        |
| Hang        | `systemctl kill -s STOP rescore`                                        | The watchdog restarts it within 4 minutes                                                                                                                               |
| OOM         | Runtime `MemorySwapMax=0` and `MemoryMax=64M`, lifted once the API dies | An OOM kill in the journal; back within 45 s. `OOMScoreAdjust` is checked by reading `/proc/<pid>/oom_score_adj`, since a drill cannot safely exhaust the whole machine |
| Caddy crash | `systemctl kill -s KILL caddy`                                          | Public address answers within 15 s                                                                                                                                      |
| Reboot      | `systemctl reboot`                                                      | Public address answers within 3 minutes; timers are active                                                                                                              |
| Long import | A full IMDb rebuild                                                     | Finishes with no watchdog restart                                                                                                                                       |

## Status

Applied 11 December 2026. The longest stall in the journal, which covers the first full IMDb import, was 13 s, so the watchdog keeps 6 failures (3 minutes). Crash, clean exit, hang, Caddy crash, OOM and reboot pass (`npm run server:drill`; results below), and `oom_score_adj` reads 500. The forced IMDb rebuild on 11 December failed this proof. Titles reconciled (486,488 to 490,375), then the credits write ran Node out of its 1.5 GB heap in `creditSignatures()` (`apps/api/src/catalog/rebuild.ts`), which loads every `title_people` row while the dump's credits are still in memory. systemd restarted the API 10 s later, the old credits stayed, and the health check never restarted it. Before the crash, `MemoryHigh=1700M` throttled the API into swap: 24 s garbage collections, stalls up to 14.7 s and 4 of 6 failed health checks. It was lifted at runtime, then removed from the unit. The credits write now compares and builds credits one title at a time (`creditSignatureReader` in `apps/api/src/catalog/rebuild.ts`); it also stopped rewriting every title with both cast and directors, whose stored and fresh signatures listed the roles in different orders. A second forced rebuild on release `20261211T181917Z` passed: titles ready in 1 minute, credits ready 10 minutes later, no exit, one failed health check of 6, longest stall 15.7 s, API peak 1,622 MB. Every row in Proof passes. `shellcheck` is not installed locally or on the server, so only `bash -n` ran.

### Drill results

First run, 11 December 2026, release `20261205T193255Z`:

| Scenario     | Result | Detail                                                                                    |
| ------------ | ------ | ----------------------------------------------------------------------------------------- |
| `crash`      | Pass   | Back in 19 s (limit 30 s); `integrity_check` ok                                           |
| `hang`       | Fail   | Not back within 240 s; nothing noticed the frozen API until the drill unfroze it          |
| `clean-exit` | Fail   | The API stopped cleanly in under a second, and systemd left it stopped (`Result=success`) |

After the self-healing plan, 11 December 2026, same release:

| Scenario     | Result | Detail                                                                       |
| ------------ | ------ | ---------------------------------------------------------------------------- |
| `crash`      | Pass   | Back in 16 s (limit 30 s); integrity_check ok                                |
| `clean-exit` | Pass   | Back in 17 s (limit 45 s)                                                    |
| `hang`       | Pass   | Back in 201 s (limit 240 s); the watchdog restarted it after 6 failed checks |
| `proxy`      | Pass   | Public address back in 8 s (limit 15 s)                                      |
| `oom`        | Pass   | Back in 19 s (limit 45 s)                                                    |
| `reboot`     | Pass   | Back in 38 s (limit 180 s); both timers active after boot                    |

## Rollback

- Watchdog: `sudo systemctl disable --now rescore-health.timer`.
- Unit changes: re-run `setup` from the previous commit.
- Reboots: set `Automatic-Reboot "false"` in `/etc/apt/apt.conf.d/`.

## Out of scope

- **A second server, hot standby or load balancer.** The API's state is one SQLite file with a single writer and monotonic sync revisions; replicating it live would double the cost and rewrite storage for one user. One VPS tops out around 99.5% availability, counting the provider's outages and reboots.
- **Containers or Kubernetes.** systemd already supervises, restarts, limits and sandboxes the one process.
- Off-host backups and client behaviour each have their own plan. Client behaviour includes the apps' warnings about quiet server failures; there is no separate alerting.

## Checks

- `bash -n` and `shellcheck` on `health-check.sh` and `setup.sh`; `systemd-analyze verify` on the new units, run on the server.
- `npm run check`.
- `npm run server:status` exits 0.

## Done when

Every row in Proof passes, and `server:status` shows the restart count and watchdog state.
