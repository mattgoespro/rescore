#!/usr/bin/env bash
# Prepares an Ubuntu 24.04 server for the Rescore catalogue API. Run as root
# or with sudo, from the folder holding the other files in deploy/server;
# repeat runs are safe. `scripts/deploy-server.ts setup` copies the files and runs it.
#
#   bash setup.sh <public host> <region>
#   bash setup.sh 203-0-113-7.sslip.io ZA
set -euo pipefail

host="${1:?public host name, such as 203-0-113-7.sslip.io}"
region="${2:?two-letter catalogue region, such as ZA}"
here="$(cd "$(dirname "$0")" && pwd)"
[[ "$host" =~ ^[A-Za-z0-9.-]+$ ]] || { echo "Invalid host: $host" >&2; exit 2; }
[[ "$region" =~ ^[A-Z]{2}$ ]] || { echo "Invalid region: $region" >&2; exit 2; }
[[ $EUID -eq 0 ]] || { echo "Run setup.sh as root, or with sudo." >&2; exit 2; }
# Password login is turned off below, so a key must already let you in: the
# key of the account that ran sudo, or root's.
admin="${SUDO_USER:-root}"
keys="$(getent passwd "$admin" | cut -d: -f6)/.ssh/authorized_keys"
if [[ ! -s "$keys" ]]; then
  echo "No SSH key in $keys. Add yours first, or you will be locked out." >&2
  exit 2
fi
# Root keeps key login only when it is the account you sign in with.
if [[ "$admin" == root ]]; then root_login=prohibit-password; else root_login=no; fi

export DEBIAN_FRONTEND=noninteractive
echo "== Packages"
apt-get update -q
apt-get upgrade -yq
apt-get install -yq ca-certificates curl gnupg unattended-upgrades ufw sqlite3 \
  build-essential python3 caddy
# Security updates install themselves.
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== Node 22"
if ! node --version 2>/dev/null | grep -q '^v22\.'; then
  install -d -m 755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
    gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
    >/etc/apt/sources.list.d/nodesource.list
  apt-get update -q
  apt-get install -yq nodejs
fi
node --version

echo "== Swap"
# The IMDb import may need more than the server's 2 GB of memory.
if ! swapon --show=NAME --noheadings | grep -qx /swapfile; then
  [[ -f /swapfile ]] || fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

echo "== Firewall"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null
ufw status

echo "== SSH: keys only"
cat >/etc/ssh/sshd_config.d/10-rescore.conf <<CONF
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin $root_login
CONF
sshd -t
systemctl reload ssh

echo "== User and folders"
id rescore >/dev/null 2>&1 ||
  useradd --system --home-dir /var/lib/rescore --shell /usr/sbin/nologin rescore
install -d -o rescore -g rescore -m 700 /var/lib/rescore /var/lib/rescore/backups
install -d -m 755 /opt/rescore /opt/rescore/releases /etc/rescore
cat >/etc/rescore/rescore.env <<ENV
NODE_ENV=production
IMDB_DATA_DIR=/var/lib/rescore
PORT=3847
RESCORE_REMOTE_PORT=3848
RESCORE_REMOTE_HOST=127.0.0.1
CATALOG_REGION=$region
RESCORE_PUBLIC_URL=https://$host
ENV
chmod 644 /etc/rescore/rescore.env

echo "== Services"
install -m 644 "$here/rescore.service" "$here/rescore-backup.service" \
  "$here/rescore-backup.timer" "$here/rescore-health.service" \
  "$here/rescore-health.timer" /etc/systemd/system/
install -D -m 644 "$here/caddy-restart.conf" \
  /etc/systemd/system/caddy.service.d/restart.conf
install -m 755 "$here/backup.sh" /opt/rescore/backup.sh
install -m 755 "$here/release.sh" /opt/rescore/release.sh
install -m 755 "$here/health-check.sh" /opt/rescore/health-check.sh
install -m 755 "$here/rescore-clients" /usr/local/bin/rescore-clients
systemctl daemon-reload
# A changed unit applies now if the API is already running.
systemctl try-restart rescore.service
systemctl enable rescore.service >/dev/null
systemctl enable --now rescore-backup.timer rescore-health.timer >/dev/null

echo "== Logs and reboots"
install -D -m 644 "$here/journald-rescore.conf" \
  /etc/systemd/journald.conf.d/rescore.conf
systemctl restart systemd-journald
# Updates that need a reboot (a new kernel) take effect at 04:30 UTC.
install -m 644 "$here/52rescore-reboot" /etc/apt/apt.conf.d/52rescore-reboot

echo "== HTTPS"
sed "s/^HOST /$host /" "$here/Caddyfile.template" >/etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy >/dev/null
systemctl reload-or-restart caddy

echo "Ready. Release the API with: npx tsx scripts/deploy-server.ts release <ssh target>"
