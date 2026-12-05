# Host the catalogue on an Alwyzon server

## Goal

The catalogue runs on an Alwyzon Virtual Server XS (2 vCPU, 2 GB, 40 GB NVMe, Austria, about €4.49 a month, billed monthly). Desktop and phone both use it over HTTPS from any network, with the PC on or off. Nothing new is installed on the PC or the phone.

## Shape

```
phone / desktop ──HTTPS 443──▶ Caddy (Let's Encrypt) ──▶ 127.0.0.1:3848  paired-device listener (device keys)
                                                         127.0.0.1:3847  loopback listener (service token, local only)
```

- **Node API:** the same build as the Windows service, run by systemd as an unprivileged `rescore` user.
- **Caddy:** terminates TLS with a free Let's Encrypt certificate and proxies to the paired-device listener. That listener binds `127.0.0.1` only, so nothing reaches the API except through Caddy.
- **Host name:** none to buy. `sslip.io` turns the server's IP into a name such as `203-0-113-7.sslip.io`, which Let's Encrypt accepts. A domain you buy later is a one-line Caddy change.
- **Certificates:** the desktop and Android already trust public certificates, so the pinning and address-fallback work in the port-forwarding plan is not needed.
- **Pairing:** `/v1/devices` stays loopback-only, which keeps the boundary in `AGENTS.md`. Devices are paired with the `clients` command over SSH.

The port-forwarding plan (`2026-12-05-remote-access-port-forwarding.md`) is superseded and not built.

## Steps

### 1. Undo the uncommitted Tailscale work

Revert only these edits; the files hold your other uncommitted work.

- `packages/core/src/devices.ts`: remove `isTailscaleUrl` and `preferredPairingUrl`. Rewrite `devices.test.ts` for `pairingUri` alone.
- `remote-access.tsx`: restore `urls[0]`, the plain address list, and the original firewall note.
- `manage-service.ps1` and `test-lifecycle.ps1`: remove the firewall functions and their test. The PC's own listener keeps the rule you added by hand.
- Docs: remove the Tailscale text from `apps/android/README.md` and `docs/cataloguing.md`.
- Delete the superseded port-forwarding plan.

### 2. Make the API deployable to Linux (code)

- **`clients` command in the build.** Move `apps/api/scripts/clients.ts` to `apps/api/src/cli/clients.ts`, so `npm run build` emits `dist/cli/clients.js`. The npm `clients` script points at the new path.
  - After `add`, the command prints the key and a `rescore://pair?url=…&key=…` link (from `pairingUri`) when `RESCORE_PUBLIC_URL` is set.
- **Opening the listener.** The paired-device listener opens only when a device exists at start-up or is paired through `/v1/devices`. A key added by the command, on an API with none, must also open it:
  - `ClientKeys` already reloads `clients.json` when the file changes. `index.ts` calls `remote.open()` when that reload finds at least one device.
  - Test: an API started with no keys opens the listener after the file gains one.
- **Behind a proxy.** New `RESCORE_TRUST_PROXY=1`: the request log and refused-key log read the client address from `X-Forwarded-For`, which Caddy sets. Without it, every request would log as `127.0.0.1`. Test both settings.
- **QR code on the PC.** New `scripts/pairing-qr.mjs`, run as `node scripts/pairing-qr.mjs "<rescore://pair…>"`, prints the link as a QR code in the terminal using `qrcode`, already a desktop dependency. The link never leaves your machines.
- **Deploy package.** New `scripts/deploy-server.mjs`, run as `npm run deploy:server -- <ssh-host>`:
  1. Runs `npm run build --workspace=@rescore/api`.
  2. Packs `apps/api/dist`, `apps/api/package.json` and the lockfile.
  3. Copies them over `scp` (OpenSSH ships with Windows).
  4. Runs a remote script that unpacks into `/opt/rescore/releases/<timestamp>`, runs `npm ci --omit=dev` (which compiles `better-sqlite3` for Linux), points `/opt/rescore/current` at the release, restarts the service, and polls `/health` on loopback.
  5. If health fails, it points `current` back at the previous release and restarts.

  It keeps the last three releases. The package contains the TMDb keys baked into `tmdb-keys.local.js`, so it goes only to your server; the script refuses non-SSH targets.

- **Server files in the repo:** `deploy/server/rescore.service`, `deploy/server/Caddyfile.template` and `deploy/server/setup.sh`. The setup script is idempotent and run once over SSH. It holds every server command, so the server is rebuildable from the repo.

### 3. Server setup (`setup.sh`)

Runs on Ubuntu 24.04 LTS, the image chosen at order time.

1. **Updates:** `apt` upgrade, `unattended-upgrades` for security patches.
2. **Swap:** a 2 GB swap file, because the IMDb import may exceed 2 GB of RAM. The memory peak is not measured yet; step 7 checks it.
3. **Firewall:** `ufw` allows 22, 80 and 443 only.
4. **SSH:**
   - Key login only, no passwords; root login off.
   - Your PC's public key is copied first with `ssh-copy-id`-style commands, so you aren't locked out.
5. **Node:** Node 22 LTS from NodeSource's apt repository, plus `build-essential` and `python3` for `better-sqlite3`'s native build.
6. **User and folders:**
   - A `rescore` system user with no login shell.
   - `/opt/rescore` holds code, owned by root.
   - `/var/lib/rescore` holds data, owned by `rescore` with mode `700`.
7. **systemd unit `rescore.service`:**
   - Runs `node /opt/rescore/current/dist/index.js` as `rescore`, with `Restart=on-failure`, `NoNewPrivileges`, `ProtectSystem=strict` and `ReadWritePaths=/var/lib/rescore`.
   - Environment:
     - `IMDB_DATA_DIR=/var/lib/rescore`
     - `PORT=3847`, `RESCORE_REMOTE_PORT=3848`, `RESCORE_REMOTE_HOST=127.0.0.1`, `RESCORE_TRUST_PROXY=1`
     - `CATALOG_REGION` set to the region your PC service uses, read from `C:\ProgramData\Rescore\config.json`
     - `RESCORE_PUBLIC_URL=https://<ip-dashed>.sslip.io`

   The loopback listener has no token here, as in development. It binds `127.0.0.1` and Caddy never proxies to it, so only processes on the server reach it.

8. **Caddy:**
   - Installed from Caddy's apt repository.
   - Caddyfile: `<ip-dashed>.sslip.io { reverse_proxy 127.0.0.1:3848 { flush_interval -1 } }`.
   - `flush_interval -1` keeps the sync event stream (`/v1/sync/events`) streaming instead of buffering.
   - The response timeout is left unlimited for that stream.
9. **Backups:**
   - A systemd timer runs a daily `sqlite3 /var/lib/rescore/catalog.sqlite ".backup …"` into `/var/lib/rescore/backups`, keeping 7 days.
   - Alwyzon's own snapshot or backup option is extra. Decide at order time whether it's worth the cost; the catalogue can be rebuilt from IMDb, but your library cannot.

### 4. Move the catalogue and your library

The PC service's `catalog.sqlite` holds the titles, hydration, your library, sync revisions and preferences. Copying it moves everything at once, with no import.

1. **(you)** In an elevated PowerShell, stop the service: `Stop-Service RescoreCatalogue`.
2. Copy `catalog.sqlite` (and `catalog.sqlite-wal` if present) from `C:\ProgramData\Rescore\data-<id>\` to a staging folder. Reading that folder needs administrator rights, so you run this too.
3. Run `scp` to put it in `/var/lib/rescore/`, then `chown rescore`. Posters are not copied; the server downloads them again into its 1 GB cache.
4. Start `rescore.service`. Check that `/health` on loopback reports ready and that the library count matches the desktop.

The PC copy stays where it is as a fallback. Its catalogue ID stays the same in the copy, so clients carry on with incremental sync.

### 5. Connect the desktop

1. Over SSH: `node dist/cli/clients.js add "Desktop"` prints the key.
2. **(you)** In desktop Settings, choose the remote catalogue, with address `https://<ip-dashed>.sslip.io` and that key.

Desktop main already sends the key and uses system TLS trust. Remote mode leaves the local service stopped.

### 6. Connect the phone

1. Over SSH: `add "Matt Vivo V27e (server)"` prints the pairing link.
2. On the PC: `node scripts/pairing-qr.mjs "<link>"`.
3. **(you)** Scan the code in the phone app's Settings.

No app release is needed: the app accepts any `https` address with a key.

### 7. Proof

- **Server:**
  - `curl https://<host>/health` without a key returns `401`; with a key it returns ready.
  - `ss -tlnp` shows 3847 and 3848 on `127.0.0.1` only.
  - `ufw status` shows 22, 80 and 443.
- **IMDb import:** trigger one rebuild and watch peak memory (`systemd-cgtop` or `journalctl`). If it swaps heavily or is OOM-killed, the choices are the next Alwyzon size up or a lower-memory ingest; I'd decide with you then.
- **Desktop:** Discover, For You and the library load from the server. A rating made on the desktop reaches the phone within a second.
- **Phone, over wireless adb on Wi-Fi:** it connects, and edits sync both ways.
- **Mobile data (you):** with Wi-Fi off, pull to refresh, rate a title, and see it on the desktop.
- **PC off:** the phone still works.

### 8. Docs and checks

- New `docs/server-deployment.md` covers:
  - ordering and the image to pick
  - `setup.sh`, `deploy:server`, and pairing
  - backups, restore, and moving to a bought domain
- Short pointers in `README.md` and `apps/android/README.md`, and a line in `AGENTS.md` under Reach.
- Run `npm run check`, and `bash -n` on the shell scripts.

## What you do and when

1. Order the Alwyzon Virtual Server XS with Ubuntu 24.04, and add your PC's SSH public key if the order form offers it. I can generate one with `ssh-keygen` first.
2. Give me the server's IP address. I write and test the code, then run `setup.sh` over SSH.
3. Stop the PC service and copy the database (step 4), because both need administrator rights.
4. Enter the address and key in desktop Settings, and scan the phone code.
5. Do the mobile-data test.

## Risks and limits

- **Memory during IMDb imports** is the main unknown. The 2 GB swap file is the cushion, and step 7 measures the peak.
- **Distance:** about 160–180 ms per request from South Africa. Discover prefetches the next page, which hides most of it.
- **The server is on the internet.** Guards:
  - only Caddy on 443, which keeps TLS current
  - device keys on every request, admin routes on loopback only
  - SSH by key only, and automatic security updates

  Node and Caddy updates come from apt.

- **TMDb keys live on the server** inside the build. Treat the server as private, and never publish `dist`.
- **sslip.io** is a free public DNS service. If it is down, new connections fail until it's back; a bought domain removes that dependency. If Let's Encrypt refuses to issue for `sslip.io` because of rate limits, a domain also fixes it.
- **Cost:** about €4.49 a month, plus Alwyzon backups if you add them.

## Out of scope

The failed-key limit and certificate pinning (the CA certificate and keys cover them for now), multiple users, high availability, and Docker.

## As built

Changes from the steps above, made during implementation:

- **No `RESCORE_TRUST_PROXY`.** The API never logs or checks client addresses, so there was nothing for it to correct.
- **Root keeps SSH access, by key only** (`PermitRootLogin prohibit-password`). Releases and `rescore-clients` run as root over SSH, and passwords are off.
- **Caddy comes from Ubuntu's own repository,** not Caddy's.
- **Backups hold only what can't be rebuilt.** That means the library, tombstones, preferences, `catalog_meta` and `clients.json`, as a SQL dump kept 14 days. A daily copy of the whole catalogue would not fit on 40 GB.
- **`rescore-clients`** (`/usr/local/bin`) runs the clients command as the API's user, with its environment.
- **`scripts/pairing-qr.mjs` reads the link from input.** The `&` in a link breaks Volta's Node shim on the command line.
- **The listener opens through `openWhenPaired`** in `remote-access.ts`, which watches `clients.json`.
