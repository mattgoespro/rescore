# Fault drills for the catalogue server

## Goal

A repeatable command that injects a fault into the catalogue server, times its recovery, and passes or fails it against a limit, so resilience is measured rather than assumed, and re-measured after every change.

## How the server runs

- **Machine:** Alwyzon Virtual Server XS, Ubuntu 24.04, reached over the SSH config Host `rescore`.
- **Path:** `phone / desktop ─HTTPS─▶ Caddy ─▶ 127.0.0.1:3848` (paired-device listener). Without a device key, `https://<host>/health` answers `401` when everything is up. Loopback `http://127.0.0.1:3847/health` answers only on the server.
- **Units:** `rescore.service` (`Restart=on-failure`, `RestartSec=10`), `caddy.service`, `rescore-backup.timer`. Releases go through `deploy/server/release.sh`, which rolls back when `/health` does not answer within a minute.
- **Existing tooling:** `scripts/server.mjs` (`server:status`, `server:progress`, `server:logs`) already runs commands over that Host; the drill script reuses its SSH helper.

## Steps

1. **`scripts/server-drill.mjs`**, run as `npm run server:drill -- <scenario> [target]`. Each scenario:
   1. Refuses a server that is not answering, and runs a backup first unless a library dump is under an hour old.
   2. Records the time, then injects the fault.
   3. Polls loopback `/health` over SSH and the public address (expecting `401`) once a second.
   4. Prints time to recovery, and pass or fail against the scenario's limit; exits 1 on a fail.
   5. Undoes its own injection on every exit path, Ctrl+C included: firewall rules, runtime properties, stopped or frozen units.
   6. Appends the result, with date and release, to `/var/lib/rescore/drills.log` on the target.
2. **Scenarios.** Build `crash`, `hang` and `clean-exit` first; add the rest in any order.

   | Scenario         | Injection                                                                     | Pass when                                                                      |
   | ---------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
   | `crash`          | `systemctl kill -s KILL rescore`                                              | `/health` within 30 s; `PRAGMA integrity_check` ok                             |
   | `hang`           | `systemctl kill -s STOP rescore`                                              | Restarted within 4 minutes                                                     |
   | `clean-exit`     | `systemctl kill -s TERM --kill-whom=main rescore`: the API drains and exits 0 | Back within 45 s                                                               |
   | `oom`            | Runtime `MemorySwapMax=0` and `MemoryMax=64M`, lifted as soon as the API dies | An OOM kill in the journal; back within 45 s                                   |
   | `proxy`          | `systemctl kill -s KILL caddy`                                                | Public address within 15 s                                                     |
   | `reboot`         | `systemctl reboot`                                                            | Public address within 3 minutes; every timer active                            |
   | `bad-release`    | Release a build whose `index.js` throws at start                              | `release.sh` rolls back; the previous release serves                           |
   | `partition`      | `ufw deny 443` for 5 minutes (never 22)                                       | Public address back within 30 s of the rule's removal                          |
   | `crash-on-write` | Prompts you to rate titles on the desktop in a loop, then `kill -9` mid-loop  | Every write the client saw succeed is present; none duplicated                 |
   | `disk-full`      | `fallocate` the data disk to 98% for a minute                                 | **Staging only.** `integrity_check` ok and back within a minute once freed     |
   | `restore`        | `restore.sh --yes` from the newest backup                                     | **Staging only.** Library count and newest edit match production; time printed |

   `partition` and `crash-on-write` print what to check on the desktop and phone, since the script cannot see them.

3. **Expected failures today**, recorded so they are not mistaken for script bugs: `hang` and `clean-exit` fail (no watchdog, `Restart=on-failure`); `restore` has no off-host source. Each is fixed by its own plan (`2026-12-10-server-resilience-1-self-healing.md`, `2026-12-10-server-resilience-3-recovery.md`); the drill's limits do not change to match today's behaviour.
4. **Staging** for `disk-full` and `restore`:
   - WSL2 Ubuntu 24.04 with systemd enabled on this PC (Windows 11 Home has no Hyper-V), reached as SSH Host `rescore-staging`.
   - Set up by `setup.sh`, with Caddy on `tls internal` in place of a public certificate.
   - The script refuses those two scenarios unless the target is `rescore-staging`, and refuses `partition` unless 22 is allowed by a separate ufw rule.
5. **Baseline.** Run every scenario that is safe on production, and record the results in this plan.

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

   Still to run on production: `bad-release`, `partition` and `crash-on-write`.

   systemd 255 refuses to signal a unit's auxiliary processes, so every injection signals the main process only (`--kill-whom=main`).

6. **Docs:** a Drills section in `docs/server-deployment.md`: each scenario, what it risks, and the cadence below.

## Cadence

- `crash`, `hang`, `proxy` and `bad-release` after any change to the server files, and monthly.
- `restore` quarterly on staging, since an untested backup is not a backup.

## Safety

- Every injection is undone by the script, and the backup check runs first.
- Nothing destroys data on production; `disk-full` and `restore` are staging-only by target name.
- `partition` never touches port 22, so SSH stays open to undo it.

## Checks

- `node:test` beside the script for its pass and fail logic, limit parsing, target guards and undo on exit, with SSH stubbed.
- `npm run check`.

## Done when

`npm run server:drill -- <scenario>` runs every scenario, staging guards hold, and the baseline is recorded in this plan.
