# A domain for the catalogue server

## Goal

The server's address depends on nothing you don't control, and a server rebuilt at a new IP needs no change on any device.

## Today

- The server's name is its IP on sslip.io (`203.0.113.7` becomes `203-0-113-7.sslip.io`), a free public DNS service. Caddy holds a Let's Encrypt certificate for that name.
- If sslip.io is down, no device finds the server.
- The name encodes the IP, so a server rebuilt at a new address means a new name, and every device must change its address or pair again.
- `setup.sh` already accepts `--host <name>` for a domain whose DNS points at the server (`docs/server-deployment.md`).

## Your decision

Buy a domain, about €10 a year, from a registrar whose DNS you trust. A subdomain such as `rescore.<domain>` is enough.

## Steps

1. **(you)** Buy the domain and add an `A` record for `rescore.<domain>` pointing at the server's IP, with a TTL of 300 s so a rebuild switches quickly.
2. Wait until `Resolve-DnsName rescore.<domain>` returns the server's IP.
3. Run `npm run deploy:server -- setup <user>@<address> --host rescore.<domain>`. Caddy obtains a certificate for the new name and `RESCORE_PUBLIC_URL` changes, so new pairing links use it.
4. **Desktop:** change the address in Settings to `https://rescore.<domain>`. The key stays.
5. **Phone:** `ssh rescore "sudo rescore-clients add '<phone name>'"`, then `node scripts/pairing-qr.mjs "<link>"` on the PC and scan it in the app's Settings. Then revoke the phone's old key with `rescore-clients revoke`.
6. **Update anything that names the old address:** the SSH config Host `rescore` if it uses the name, and an outside uptime check if one exists (`2026-12-10-server-resilience-2-alerting.md`).
7. **Docs:** in `docs/server-deployment.md`, the domain becomes the normal setup and sslip.io the no-domain fallback. Recovery after a rebuild says to update the `A` record instead of re-pairing.

## Proof

- `curl https://rescore.<domain>/health` returns `401` without a key.
- Desktop and phone load Discover and the library, and an edit on one reaches the other.
- The old sslip.io name no longer has a certificate, and the revoked key is refused.
- `npm run server:status` shows the new certificate's expiry.

## Rollback

Run `setup` again with no `--host` (back to sslip.io), and change the desktop address and re-pair the phone.

## Out of scope

- A second DNS provider or DNS-based failover: there is one server to point at.

## Checks

- `npm run server:status` exits 0.

## Done when

Both devices work through the new name and the docs describe it as the normal setup.
