# Desktop and phone through server outages

## Goal

When the catalogue server restarts or is unreachable, the desktop and the phone say so once, lose no edit, and recover by themselves when it is back. When the server keeps working but something on it is failing quietly, they warn about that too.

The apps are the alerting. Rescore has one user, who sees an app's warning and checks the server through SSH or the provider's control panel, so no outside monitor, email or push service is planned.

## Today

- **Desktop** (`apps/desktop/src/main/catalog-client.ts`) retries reads and writes twice, with per-kind timeouts. A retried write keeps the time of the click, so `editedAt` ordering holds and a newer edit elsewhere wins with `409`.
- **Remote mode** sets the local Windows service aside (`catalog-connection.ts`). The desktop's library lives in the catalogue, so a remote outage leaves the desktop without its library.
- **Android** keeps the library and a queue of unsent edits locally (`SyncEngine.kt`, `SyncState.kt`). It browses and rates the library offline, and asks for a sync once a network is available; searches need the server. OkHttp timeouts: connect 6 s, read 30 s, 60 s for fills and event streams (`ApiClient.kt`).
- **Both** keep a `/v1/sync/events` stream open and catch up with `GET /v1/sync` (`docs/cataloguing.md`, Sync).

- **Quiet server failures** show nowhere in the apps: backups that stopped, a filling disk, or the API restarting repeatedly. Each is visible only by reading the server (`npm run server:status`, which shows restarts but not backup age).

Untested: whether both reopen the event stream after a server restart, how fast and with what retry spacing, and what the desktop shows while the server is down.

## Approach

Observe first, then change only what the observation shows is broken. Read `docs/code-conventions.md` (async flows, polling, React effects, UI copy) before changing anything.

## Steps

1. **Observe.** With the desktop and the phone (Rescore Debug on an emulator via `npm run android:debug`, `ANDROID_SERIAL` set, or your phone) connected to the server, run each fault below and record per client: whether the event stream reopens, how fast, the retry spacing, whether it catches up, what the user sees, and whether any edit is lost, duplicated or applied out of order.

   | Fault          | Injection on the server                                                                                   |
   | -------------- | --------------------------------------------------------------------------------------------------------- |
   | Restart        | `sudo systemctl restart rescore`                                                                          |
   | Crash          | `sudo systemctl kill -s KILL rescore`                                                                     |
   | Crash on write | Rate titles on the desktop in a loop; `kill -9` the API mid-loop                                          |
   | Outage         | `sudo ufw deny 443` for 5 minutes (never 22), edits on both clients meanwhile, then `ufw delete deny 443` |
   | Conflict       | During the outage, edit one title on the phone, then the same title later on the desktop after it is back |

   Use `npm run server:drill -- <scenario>` (`scripts/server-drill.mjs`). Record the findings in this plan.

2. **Sync stream reconnect**, only if step 1 shows a client gives up or retries in a tight loop: jittered exponential backoff from 1 s, capped at 60 s, reset on success, with a catch-up `GET /v1/sync` after each reconnect. Desktop in main; Android in `SyncEngine.kt`. Reuse the existing retry helpers named in `docs/code-conventions.md` rather than writing a new one.
3. **Desktop with the remote down.** One clear "catalogue unreachable, retrying" state from main to the renderer, with no error per request, that clears by itself when `/health` answers. Requests made meanwhile fail fast with that state rather than each waiting out its timeout.
4. **Server warnings.** The apps show what the server cannot tell anyone itself.
   - **API:** `GET /health` gains an optional `serverWarnings` list in `catalogHealth` (`packages/core/src/wire.ts`), so both clients read the same shape. Each warning has a code and a sentence; the list is empty when all is well, and absent from an API that checks nothing, such as the PC's own service.
   - **Checks, from data the API can already read as the `rescore` user:**
     - `backup-stale`: the newest `library-*.sql.gz` in `/var/lib/rescore/backups` is more than 2 days old, or there is none. Only when the backups folder exists, so the PC's service never warns.
     - `disk-low`: the data folder's disk is over 85% full (`fs.statfs`).
     - `unexpected-restarts`: the API started after an exit it did not choose, in the last 24 hours. On a graceful shutdown the API writes a clean-exit marker in the data folder. At start, a missing marker means the last run crashed, ran out of memory or was killed by the health watchdog, and the API records the time. `deploy/server/health-check.sh` also writes the time of each watchdog restart to the data folder, since a watchdog restart of a frozen API can still exit gracefully.
   - **Desktop:** the connection status and Settings show each warning's sentence, beside the unreachable state from step 3, without an error per request. Renderer copy follows `docs/code-conventions.md`.
   - **Android:** the same warnings on the Settings screen and as one line on the connection status, from the generated wire classes.
   - **`npm run server:status`** shows the same three and exits 1 when any is present.
   - Warnings clear by themselves: a new backup, freed disk, or 24 hours without an unexpected restart.
5. **Android offline edits.** Queued edits flush once the server is back. An edit superseded by a newer one from another device resolves through `409` without being lost or duplicated.
6. **Tests** for every fix, and for each warning: its threshold, the PC's service never warning about backups, and the clean-exit marker after a graceful stop and after `kill -9`.: `node:test` beside the desktop module, JUnit beside the Android one (`SyncTest.kt` for sync).

## Findings

Step 1 was done by reading the code on 12 December 2026, before any live run; the live runs are the Proof below.

| Gap                                                                                                                                            | Client  | Change                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A remote API down behind Caddy left the port open, so the desktop never noticed and each request failed alone                                  | Desktop | Two missed health checks against a remote catalogue are an outage, whatever the port says (`catalog-lifecycle.ts`, state `unreachable`)                               |
| A detected remote outage showed the red "Catalogue failed" page, telling you to check the address                                              | Desktop | One "Reconnecting" page and top-bar label that clear when `/health` answers; nothing tries to start a remote catalogue                                                |
| A rating in flight when the server went down failed and was lost                                                                               | Desktop | Library writes are sent again every 3 s while the catalogue is unreachable, until it answers or you switch catalogues (`retryWhileUnreachable`)                       |
| A held edit was stamped when sent, so it could beat a newer edit from the phone                                                                | Desktop | `editedAt` is taken when the IPC call arrives, before it waits                                                                                                        |
| The event stream reconnected every second and never noticed a silent connection                                                                | Desktop | Back-off from 1 s to 30 s, reset on data; a stream silent for 45 s is dropped (the API pings every 15 s)                                                              |
| A failed library refresh after a sync announcement was never retried                                                                           | Desktop | The revision stays unhandled, so the next announcement retries                                                                                                        |
| "Offline" while the network worked and only the server was down                                                                                | Android | "Cannot reach the catalogue server"                                                                                                                                   |
| Queued edits waited on an exponential WorkManager back-off for minutes after an outage                                                         | Android | Linear back-off from 30 s                                                                                                                                             |
| An edit refused with 400 was dropped silently                                                                                                  | Android | Named in Settings beside titles missing from the catalogue                                                                                                            |
| A proxy's non-JSON page could crash the sync loop                                                                                              | Android | Caught and shown as an unreadable answer; the edit stays queued                                                                                                       |
| A 502 from Caddy was not read as an outage: library titles would not open or take edits, and errors showed the bare code                       | Android | 502 to 504 without the API's own error message count as unreachable (`ApiClient.kt`); found by the live run                                                           |
| After the review: a refused key looked like an outage forever, the outage flag outlived the outage, and an early edit gave up after 10 minutes | Desktop | A probe error leaves the outage state with its reason; any other error or a catalogue switch clears the flag; retries stop only when the catalogue answers or changes |
| Settings said "Up to date" in an outage, and read warnings once per launch                                                                     | Android | Shows when it last synced; reads health when Settings opens and when sync fails or recovers; found by the live run                                                    |
| A start on a full disk could fail while noting the start                                                                                       | API     | `noteStart` failures are ignored; the disk warning still says why                                                                                                     |

Left as they are: a title that is not in the library cannot be opened on Android during an outage; the desktop does not keep unsent edits across an app restart (a persistent queue like the phone's is a larger change), and Discover, For You and Title on Android keep their own per-screen errors.

## Proof

Re-run every fault from step 1:

- **Crash on write:** every write the client saw succeed is present on the server, the rest were retried, nothing is duplicated.
- **Outage:** the phone queues edits made meanwhile and flushes them after; both event streams reconnect within 60 s of the server answering; the desktop shows the unreachable state once and clears it.
- **Conflict:** the newer edit wins on all three, with no lost or duplicate row.
- **Restart:** an edit on the phone reaches the desktop within a few seconds, with no restart of either app.
- **Warnings:** on the server, each warning appears on both clients and in `server:status` when caused, and clears when fixed:
  - `backup-stale`: move the backups aside for a check, then put them back.
  - `disk-low`: `npm run server:drill -- disk-full` on staging.
  - `unexpected-restarts`: `npm run server:drill -- crash`; a `systemctl restart rescore` or a release adds none.

### Results

The server run was on 12 December 2026 against the live server. The local run was on 16 December with both real apps (Rescore Debug on an emulator) against the same API on the PC: a 300-title catalogue and a proxy answering 502 in Caddy's place, so no key or test edit touched the live server.

| Proof                 | Where                                     | Result                                                                                              |
| --------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Crash on write        | Local                                     | 61 desktop writes across a kill: 1 confirmed before it, 60 retried; none missing, none duplicated   |
| Outage                | Server, desktop                           | Page shown once after 8 s; an edit made meanwhile saved 6.5 s after the start, with its click time  |
| Outage                | Local, both                               | Over 2 minutes down: desktop edits landed 2.7 s after the API answered, the phone caught up in 27 s |
| Conflict              | Local, both                               | Two titles edited on both apps during an outage: the newer edit won each time, on all three         |
| Restart               | Local, both                               | A phone edit reached the desktop in 0.3 s after an API restart (1.2 s before it)                    |
| `unexpected-restarts` | Server, `server:status`; local, both apps | Appears after a kill, not after a graceful restart; clears                                          |
| `backup-stale`        | Local, both apps                          | Appears with no backup and with a 5-day-old one; clears                                             |
| `disk-low`            | Not run                                   | Needs the staging server                                                                            |

`backup-stale` was not seen in `server:status`, which prints every warning from `/health` the same way.

## Out of scope

- **A local read-only fallback on the desktop.** It would need a second copy of the library on the PC with its own sync; the phone already covers offline use.
- **Automatic failover to the PC's catalogue service.** A different catalogue id means a different library.
- **Alerts sent from outside the apps** (email, push, an outside uptime monitor). The apps show an outage and the warnings above, and the one user checks the server from there. Revisit if the server ever has other users.

## Checks

- `npm run check`, which includes the Android unit tests.
- `npm run generate:android` after adding `serverWarnings` to the wire schema.

## Done when

Every Proof item passes on both clients and the findings from step 1 are recorded here.
