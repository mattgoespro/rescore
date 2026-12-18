# Off-host backups and server recovery

## Goal

Losing the server, its disk or its database loses at most an hour of library edits, and a new server is serving within an hour, proved by a timed restore.

## Targets

| Measure                   | Target    | Today                                                     |
| ------------------------- | --------- | --------------------------------------------------------- |
| Library edits lost (RPO)  | 1 hour    | Everything, if the disk goes: backups sit on it           |
| Time to serve again (RTO) | 1 hour    | Hours: titles rebuild from IMDb, nothing off-host to load |
| Restore tested            | Quarterly | Never                                                     |

## Today

- **`catalog.sqlite`** in `/var/lib/rescore`, about 870 MB, holds titles, TMDb hydration, the library, sync revisions, preferences and the catalogue id. Device keys are in `clients.json` beside it.
- **`deploy/server/backup.sh`**, run daily by `rescore-backup.timer`, dumps `library_entries`, `library_tombstones`, `preferences` and `catalog_meta` and copies `clients.json` into `/var/lib/rescore/backups`, kept 14 days. Titles are not backed up because the API rebuilds them from IMDb, which takes hours.
- **Restore** is a documented manual command that loads a dump into a built catalogue (`docs/server-deployment.md`, Upkeep).
- **The PC's old copy** of the catalogue is a stale fallback, not a backup: it is a different catalogue id and misses every edit since the move.

A lost VPS, a deleted volume or a corrupt disk takes the library and every backup together.

## Your decision

Where backups go:

- **S3-compatible object storage, recommended.** Backblaze B2 or Hetzner Object Storage costs cents a month at this size. `rclone` uploads with a key that can write but not delete, so someone who breaks into the server cannot erase old backups; the bucket's lifecycle rules expire old copies.
- **Pull to the PC** with a Windows scheduled task running `scp`. Free, but it runs only while the PC is on, so the RPO is however long the PC was off.

The access key goes in `/etc/rescore/backup.env` (root only, mode `600`), never in the repo.

## Steps

1. **Hourly library dump.** `rescore-backup.timer` runs hourly. `backup.sh` keeps its dump and `clients.json` copy, and uploads both off-host after writing them locally.
2. **Nightly full snapshot.** New `rescore-snapshot.service` and `.timer`:
   - `sqlite3 catalog.sqlite ".backup /var/lib/rescore/backups/snapshot.sqlite"`, consistent while the API runs.
   - `PRAGMA integrity_check` on the snapshot. One that fails is not uploaded, and the run fails loudly in the journal.
   - Compressed with `zstd` and uploaded; 7 nightly snapshots kept off-host, only the newest kept locally (disk is shared with the database).
3. **Local copies** keep their 14 days, for a fast restore when the server itself is fine.
4. **`deploy/server/restore.sh`:**
   1. Fetches the newest snapshot and library dump from off-host, or ones you name, or takes local files.
   2. Stops the API.
   3. Moves the current database, WAL and SHM aside into `/var/lib/rescore/replaced-<time>/`; never deletes them.
   4. Loads the snapshot, then replays the newer library dump over it.
   5. Runs `PRAGMA integrity_check`, restores `clients.json`, starts the API and waits for `/health`.

   The catalogue id travels inside the database, so clients carry on with incremental sync. Restoring onto a running server asks for confirmation first; `--yes` skips it, as the fault drill does.

5. **Rebuild runbook** in `docs/server-deployment.md`:
   1. Order a new VPS with Ubuntu 24.04 and your SSH key.
   2. `npm run deploy:server -- setup`, then `release`.
   3. Put `backup.env` in place and run `restore.sh`.
   4. Point DNS at the new address. With your own domain, devices need no change; on sslip.io the address changes with the IP and every device must be re-paired.
6. **`server:status`** shows the age of the newest off-host library dump and snapshot, and needs attention when either is older than 2 hours or 2 days.
7. **Warnings:** the apps' `backup-stale` warning (`2026-12-10-server-resilience-4-clients.md`) counts a backup only once its off-host upload succeeds, so a failing upload warns too.

## Proof

Restore tests never run against the live server. Use a staging copy: WSL2 Ubuntu 24.04 with systemd on this PC (Windows 11 Home has no Hyper-V), set up by `setup.sh` with Caddy on `tls internal`.

| Test                | How                                                          | Pass when                                                                        |
| ------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Full restore        | Empty staging server, rebuild runbook from step 1            | Library count and newest edit match production; time under 1 hour, recorded here |
| Snapshot under load | Snapshot while the desktop rates titles in a loop            | Snapshot passes `integrity_check`                                                |
| Key cannot delete   | `rclone delete` with the server's key                        | Refused                                                                          |
| Bad snapshot        | Corrupt a copy and feed it to the snapshot check             | Not uploaded; the run fails                                                      |
| Partial loss        | On staging, delete a library row, restore the last dump only | Row back, titles untouched                                                       |

## Rollback

`restore.sh` keeps the replaced database in `replaced-<time>/`; move it back and start the API. The timers can be disabled independently.

## Out of scope

- **Continuous replication** (Litestream or LiteFS). It cuts RPO from an hour to seconds but adds a daemon that must own checkpoints; edits are rare and the phone keeps unsent edits locally, so an hour is enough.
- **The PC service as a failover.** It has a different catalogue id, so clients would treat it as a different library, and edits made there would not reach the server.

## Checks

- `bash -n` and `shellcheck` on `backup.sh`, `restore.sh` and `setup.sh`.
- `npm run check`.
- `npm run server:status` exits 0 and shows an off-host backup under an hour old.

## Done when

The full restore passes on staging within an hour and the time is recorded in this plan. Repeat it quarterly.
