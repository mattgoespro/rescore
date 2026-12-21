# Catalogue on a server

The catalogue API can run on a Linux server instead of the PC, so the phone and desktop reach it from any network with the PC off. This is the setup for one Ubuntu 24.04 server, such as an Alwyzon Virtual Server XS (2 vCPU, 2 GB, 40 GB NVMe). Plan and reasons: `docs/superpowers/plans/2026-12-05-alwyzon-deployment.md`.

## Shape

```
phone / desktop ─HTTPS 443─▶ Caddy ─▶ 127.0.0.1:3848  paired-device listener (device keys)
                                      127.0.0.1:3847  loopback listener (server-local only)
```

- **Caddy** holds a Let's Encrypt certificate for the server's name. The name is the IP on `sslip.io` (`203.0.113.7` becomes `203-0-113-7.sslip.io`) unless you pass `--host`.
- **systemd** runs the API as the `rescore` user from `/opt/rescore/current`. Data lives in `/var/lib/rescore`, and logs go to `journalctl -u rescore`.
- **Self-healing:**
  - systemd restarts the API 10 s after any exit but `systemctl stop`, a clean one included, and Caddy 5 s after any exit.
  - The health watchdog (`rescore-health.timer`) checks `/health` on loopback every 30 s and restarts the API after 6 failures in a row, which catches a process that is alive but never answers. It skips the first 2 minutes after a start. The longest stall an IMDb import causes is about 16 s. Its log is `journalctl -u rescore-health`.
  - When memory runs out, the kernel kills the API first (`OOMScoreAdjust=500`) rather than Caddy or sshd.
- **Device keys** gate every request that comes through Caddy, except the password sign-in that issues them. `/v1/devices` answers on loopback only, so devices connect with the password or a key from `sudo rescore-clients` over SSH.
- **ufw** allows 22, 80 and 443. SSH accepts keys only, and security updates install themselves.

The server files are in `deploy/server/`; `scripts/deploy-server.mjs` copies and runs them using Windows' own OpenSSH.

## First setup

1. **Key:** order the server with Ubuntu 24.04 and your SSH public key. The SSH user is root or an account with passwordless sudo, which cloud images create (Alwyzon's is `alwyzon`). Make one with `ssh-keygen -t ed25519` if `~/.ssh/id_ed25519.pub` doesn't exist. If the provider only gives a root password, add the key first:

   ```powershell
   type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh <user>@<address> "mkdir -p ~/.ssh && chmod 700 ~/.ssh && cat >> ~/.ssh/authorized_keys"
   ```

2. **Set up the server:**

   ```powershell
   npm run deploy:server -- setup <user>@<address>
   ```

   The region defaults to this PC's catalogue service (`C:\ProgramData\Rescore\config.json`). Override it with `--region ZA`; use `--host <name>` for a domain you own whose DNS points at the server. Setup can be repeated safely, and refuses to run if your account has no SSH key, because it turns password login off. Root login is turned off unless root is the account you use.

3. **Release the API:**

   ```powershell
   npm run deploy:server -- release <user>@<address>
   ```

   It builds the API, copies it over, installs its packages on the server, and switches `/opt/rescore/current` to it. If `/health` does not answer within a minute, it switches back. The last three releases are kept. A release contains the TMDb keys from `apps/api/src/tmdb-keys.local.ts`, so never copy it anywhere else.

4. **Bring your catalogue across,** or let the server build its own from IMDb (hours, and your library starts empty). From an elevated PowerShell on the PC:

   ```powershell
   Stop-Service RescoreCatalogue
   $data = (Get-Content C:\ProgramData\Rescore\config.json | ConvertFrom-Json).dataDir
   ssh <user>@<address> "sudo systemctl stop rescore"
   scp "$data\catalog.sqlite" <user>@<address>:catalog.sqlite
   ssh <user>@<address> "sudo rm -f /var/lib/rescore/catalog.sqlite-wal /var/lib/rescore/catalog.sqlite-shm && sudo install -o rescore -g rescore -m 600 catalog.sqlite /var/lib/rescore/catalog.sqlite && rm catalog.sqlite && sudo systemctl start rescore"
   ```

   The service stops cleanly first, so `catalog.sqlite` holds everything: titles, your library, sync history and preferences. Posters are not copied; the server downloads them again. The PC's copy stays as a fallback.

## Connecting devices

Set one password on the server:

```powershell
npm run server:password
```

Then, on each new install, enter the server's address (`<host>`, without `https://`) and that password: both apps ask on the Catalogue configuration page when first opened, and later in Settings (Catalogue connection on the desktop, Connection on the phone). The app trades the password for a key of its own (`POST /v1/sign-in`) and keeps only the key.

- Changing the password does not disconnect anything. Revoke a device to lock it out.
- An address gets 5 wrong passwords in 15 minutes, and all addresses together 50. Connected devices are not affected.
- `sudo rescore-clients password off` on the server turns password sign-in off.
- It needs an API release that has `/v1/sign-in`. Running `setup` again is not needed, because the installed `rescore-clients` passes its arguments on.

### By key

A key can also be issued by hand. On the server, `sudo rescore-clients add <name>` prints the address and a key:

```powershell
ssh <user>@<address> "sudo rescore-clients add Desktop"
ssh <user>@<address> "sudo rescore-clients add Laptop"
ssh <user>@<address> "sudo rescore-clients list"
ssh <user>@<address> "sudo rescore-clients revoke Desktop"
```

On the desktop, choose **Use a device key instead** where it asks for the password. The phone takes only the password.

The first device, or the password, opens the API's paired-device listener within a few seconds, with no restart.

## Checking on it

The `server:*` scripts reach the server through the SSH config Host `rescore`, or a target you name after `--`. Add the Host once to `%USERPROFILE%\.ssh\config`:

```
Host rescore
  HostName 83.138.55.176
  User alwyzon
```

| Command                   | What it shows                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run server:status`   | Service and Caddy state, the health watchdog and its last restart, the release, memory (and the API's peak), data disk, where cataloguing stands, the public address refusing a request without a key, the certificate's expiry, and the API's warnings (stale backup, disk over 85%, unexpected restarts in the last day). Exits 1 if anything needs attention. |
| `npm run server:progress` | The catalogue build and TMDb hydration, one line each time they move, until both finish. Ctrl+C stops it.                                                                                                                                                                                                                                                        |
| `npm run server:logs`     | The API's log, followed.                                                                                                                                                                                                                                                                                                                                         |
| `npm run server:password` | Asks for the password new devices sign in with, and sets it on the server.                                                                                                                                                                                                                                                                                       |
| `npm run server:drill`    | Injects one fault and times the recovery (see Drills).                                                                                                                                                                                                                                                                                                           |

`deploy:server` defaults to the same Host. `setup` then needs `--host`, because it cannot read the address from an alias.

## Drills

`npm run server:drill -- <scenario> [ssh target]` injects one fault, times how long the server takes to answer again on loopback and at the public address, and passes or fails against a limit. `npm run server:drill -- list` lists the scenarios. Before it starts, it checks that the server is answering and runs a backup unless one is under an hour old. It undoes its own fault on the way out, Ctrl+C included, and appends the result to `/var/lib/rescore/drills.log`.

| Scenario         | What it does to the server                                             | Risk                                                   |
| ---------------- | ---------------------------------------------------------------------- | ------------------------------------------------------ |
| `crash`          | Kills the API                                                          | Seconds offline                                        |
| `hang`           | Freezes the API until the watchdog restarts it, or 4 minutes pass      | Up to 4 minutes offline                                |
| `clean-exit`     | Stops the API with SIGTERM, so it exits cleanly                        | Seconds offline                                        |
| `oom`            | Lowers the API's memory limit until the kernel kills it, then lifts it | Seconds offline                                        |
| `proxy`          | Kills Caddy                                                            | Seconds offline                                        |
| `reboot`         | Reboots the server                                                     | A few minutes offline                                  |
| `bad-release`    | Releases a copy of the current release that throws at start            | About 2 minutes offline while `release.sh` rolls back  |
| `partition`      | Blocks HTTPS for 5 minutes; SSH stays open                             | 5 minutes offline; asks you to check the devices after |
| `crash-on-write` | Kills the API while you rate titles on the desktop                     | Seconds offline; asks you to check every saved rating  |
| `disk-full`      | Fills the data disk to 98% for a minute                                | Staging only                                           |
| `restore`        | Restores the server from the newest backup                             | Staging only; needs `restore.sh`                       |

Staging is the SSH Host `rescore-staging`; the script refuses `disk-full` and `restore` against any other. Run `crash`, `hang`, `clean-exit`, `proxy` and `bad-release` after changing the server files and monthly, and `restore` quarterly.

## Upkeep

- **Releases:** run `npm run deploy:server -- release <user>@<address>` after changing the API.
- **Status:** `ssh <user>@<address> "systemctl status rescore caddy; sudo journalctl -u rescore -n 50"`.
- **Backups:**
  - A daily timer writes the library, sync history, preferences, device keys and the hashed password to `/var/lib/rescore/backups`, and keeps 14 days.
  - Titles are not backed up, because the API rebuilds them from IMDb.
  - To restore into a built catalogue, stop the service and load a dump: `gunzip -c library-<date>.sql.gz | sqlite3 /var/lib/rescore/catalog.sqlite`.
  - Copy backups home now and then with `scp`.
- **Reboots:** updates that need one, such as a new kernel, reboot the server at 04:30 UTC. Every unit and timer starts by itself.
- **Journal:** capped at 500 MB.
- **Turning the watchdog off:** `sudo systemctl disable --now rescore-health.timer`.
- **A domain later:** point its DNS at the server and run `setup` again with `--host`. Then change the address in Settings on each device and enter the password again.

## Limits

- **Memory:** 2 GB is tight for an IMDb import. Node sizes its heap from the machine's memory, about 950 MB here, and the credits import ran out of it. The unit raises the heap to 1.5 GB (`--max-old-space-size=1536`), and setup adds 2 GB of swap to cover it. `npm run server:status` shows the API's memory peak.
- **sslip.io** is a free public DNS service. If it is down, devices cannot find the server; a domain of your own removes that dependency.
- **The loopback listener has no token on the server.** It binds `127.0.0.1` and Caddy never forwards to it, so only processes on the server reach it.
