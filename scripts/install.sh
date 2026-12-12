#!/usr/bin/env bash
# Instalare client-mail pe un VPS Ubuntu proaspăt. Rulați ca root, din /opt/client-mail:
#   bash scripts/install.sh mail.domeniu.ro
# Toate parolele se introduc aici, în terminal. Nu se trimit nicăieri.
set -euo pipefail

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then read -rp "Adresa aplicației (ex. mail.covertex.ro): " DOMAIN; fi
APP_DIR=/opt/client-mail
DATA_DIR=/var/lib/client-mail
ENV_FILE=/etc/client-mail.env

echo "==> Pachete de sistem"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ca-certificates gnupg build-essential python3 ufw debian-keyring debian-archive-keyring apt-transport-https unattended-upgrades

if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]]; then
  echo "==> Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

if ! command -v caddy >/dev/null; then
  echo "==> Caddy (HTTPS automat)"
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

echo "==> Utilizator de sistem și foldere"
id -u clientmail >/dev/null 2>&1 || useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin clientmail
mkdir -p "$DATA_DIR" && chown clientmail:clientmail "$DATA_DIR" && chmod 700 "$DATA_DIR"
# Caddy servește interfața din $APP_DIR/web/dist, deci trebuie să poată citi folderul.
usermod -aG clientmail caddy

if [[ ! -f "$ENV_FILE" ]]; then
  echo "==> Chei secrete (generate local, rămân pe server)"
  umask 077
  cat > "$ENV_FILE" <<ENV
MAIL_SECRET_KEY=$(openssl rand -hex 32)
JWT_SECRET=$(openssl rand -hex 32)
DB_FILE=$DATA_DIR/mail.db
PORT=3000
HOST=127.0.0.1
NODE_ENV=production
ENV
  chown root:clientmail "$ENV_FILE" && chmod 640 "$ENV_FILE"
fi

echo "==> Drepturi de citire pentru serviciu"
# Unele imagini Ubuntu au umask restrictiv: serviciul (utilizatorul clientmail) trebuie să poată citi codul.
chown -R root:clientmail "$APP_DIR"
chmod -R u+rwX,g+rX,o-rwx "$APP_DIR"

echo "==> Construire aplicație"
cd "$APP_DIR/server" && npm ci && npm run build
cd "$APP_DIR/web" && npm ci && npm run build
chown -R root:clientmail "$APP_DIR" && chmod -R u+rwX,g+rX,o-rwx "$APP_DIR"

echo "==> Serviciu care pornește singur"
cat > /etc/systemd/system/client-mail.service <<UNIT
[Unit]
Description=client-mail server
After=network-online.target
Wants=network-online.target

[Service]
User=clientmail
EnvironmentFile=$ENV_FILE
WorkingDirectory=$APP_DIR/server
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA_DIR
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now client-mail

echo "==> HTTPS pentru $DOMAIN"
cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
  encode gzip
  handle /api/* {
    reverse_proxy 127.0.0.1:3000
  }
  handle {
    root * $APP_DIR/web/dist
    try_files {path} /index.html
    file_server
  }
  header {
    Strict-Transport-Security "max-age=31536000"
    X-Content-Type-Options nosniff
    Referrer-Policy no-referrer
  }
}
CADDY
systemctl restart caddy

echo "==> Firewall"
ufw allow OpenSSH >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && ufw --force enable

echo "==> Backup zilnic al bazei de date (păstrat 14 zile)"
cat > /etc/cron.daily/client-mail-backup <<'CRON'
#!/bin/sh
mkdir -p /var/backups/client-mail
sqlite_file=/var/lib/client-mail/mail.db
[ -f "$sqlite_file" ] && cp "$sqlite_file" "/var/backups/client-mail/mail-$(date +%F).db"
find /var/backups/client-mail -name 'mail-*.db' -mtime +14 -delete
CRON
chmod 755 /etc/cron.daily/client-mail-backup

run_admin() { sudo -u clientmail env $(grep -v '^#' "$ENV_FILE" | xargs) "$@" node "$APP_DIR/server/dist/admin.js" "${ADMIN_ARGS[@]}"; }
ADMIN_ARGS=(has-admin)
if ! run_admin; then
  echo "==> Primul administrator"
  read -rp "Utilizator (ex. marius): " ADMIN_USER
  read -rp "Nume afișat (ex. Marius): " ADMIN_NAME
  while true; do
    read -rsp "Parolă (minim 8 caractere): " ADMIN_PASS; echo
    read -rsp "Repetați parola: " ADMIN_PASS2; echo
    [[ "$ADMIN_PASS" == "$ADMIN_PASS2" && ${#ADMIN_PASS} -ge 8 ]] && break
    echo "Parolele nu coincid sau sunt prea scurte."
  done
  ADMIN_ARGS=(add-admin "$ADMIN_USER" "$ADMIN_NAME")
  run_admin ADMIN_PASSWORD="$ADMIN_PASS"
  unset ADMIN_PASS ADMIN_PASS2
fi

echo
echo "Gata. Deschideți https://$DOMAIN și intrați cu administratorul creat."
echo "Stare serviciu: systemctl status client-mail   |   Jurnal: journalctl -u client-mail -f"
