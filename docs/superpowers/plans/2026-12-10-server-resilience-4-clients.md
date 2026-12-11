# Desktop and phone through server outages

## Goal

When the catalogue server restarts or is unreachable, the desktop and the phone say so once, lose no edit, and recover by themselves when it is back.

## Today

- **Desktop** (`apps/desktop/src/main/catalog-client.ts`) retries reads and writes twice, with per-kind timeouts. A retried write keeps the time of the click, so `editedAt` ordering holds and a newer edit elsewhere wins with `409`.
- **Remote mode** sets the local Windows service aside (`catalog-connection.ts`). The desktop's library lives in the catalogue, so a remote outage leaves the desktop without its library.
- **Android** keeps the library and a queue of unsent edits locally (`SyncEngine.kt`, `SyncState.kt`). It browses and rates the library offline, and asks for a sync once a network is available; searches need the server. OkHttp timeouts: connect 6 s, read 30 s, 60 s for fills and event streams (`ApiClient.kt`).
- **Both** keep a `/v1/sync/events` stream open and catch up with `GET /v1/sync` (`docs/cataloguing.md`, Sync).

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

   Use `npm run server:drill -- <scenario>` if the fault-drill script exists (`2026-12-10-server-resilience-6-fault-drills.md`). Record the findings in this plan.

2. **Sync stream reconnect**, only if step 1 shows a client gives up or retries in a tight loop: jittered exponential backoff from 1 s, capped at 60 s, reset on success, with a catch-up `GET /v1/sync` after each reconnect. Desktop in main; Android in `SyncEngine.kt`. Reuse the existing retry helpers named in `docs/code-conventions.md` rather than writing a new one.
3. **Desktop with the remote down.** One clear "catalogue unreachable, retrying" state from main to the renderer, with no error per request, that clears by itself when `/health` answers. Requests made meanwhile fail fast with that state rather than each waiting out its timeout.
4. **Android offline edits.** Queued edits flush once the server is back. An edit superseded by a newer one from another device resolves through `409` without being lost or duplicated.
5. **Tests** for every fix: `node:test` beside the desktop module, JUnit beside the Android one (`SyncTest.kt` for sync).

## Proof

Re-run every fault from step 1:

- **Crash on write:** every write the client saw succeed is present on the server, the rest were retried, nothing is duplicated.
- **Outage:** the phone queues edits made meanwhile and flushes them after; both event streams reconnect within 60 s of the server answering; the desktop shows the unreachable state once and clears it.
- **Conflict:** the newer edit wins on all three, with no lost or duplicate row.
- **Restart:** an edit on the phone reaches the desktop within a few seconds, with no restart of either app.

## Out of scope

- **A local read-only fallback on the desktop.** It would need a second copy of the library on the PC with its own sync; the phone already covers offline use.
- **Automatic failover to the PC's catalogue service.** A different catalogue id means a different library.

## Checks

- `npm run check`, which includes the Android unit tests.
- If a wire schema changes, `npm run generate:android`.

## Done when

Every Proof item passes on both clients and the findings from step 1 are recorded here.
