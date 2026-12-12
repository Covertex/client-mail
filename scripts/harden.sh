#!/usr/bin/env bash
# Securizare server. Rulează singur la fiecare actualizare (update.sh) și se poate rula oricând:
#   bash /opt/client-mail/scripts/harden.sh            (HTTPS + antete, fail2ban, actualizări automate, backup)
#   bash /opt/client-mail/scripts/harden.sh ssh        (în plus: SSH doar cu cheie, fără parolă)
# Se poate rula de mai multe ori: nu strică nimic dacă e deja făcut.
set -euo pipefail
APP_DIR=/opt/client-mail
DOMAIN="${DOMAIN:-}"
if [[ -z "$DOMAIN" && -f /etc/caddy/Caddyfile ]]; then DOMAIN=$(sed -n -E '/^[^#[:space:]{][^{]*\{[[:space:]]*$/{s/[[:space:]]*\{[[:space:]]*$//;p;q}' /etc/caddy/Caddyfile); fi
if [[ -z "$DOMAIN" ]]; then echo "Nu știu adresa aplicației. Rulați: DOMAIN=mailapp.domeniu.ro bash $0"; exit 1; fi

echo "==> Pachete de securitate"
need=()
for p in fail2ban unattended-upgrades sqlite3 ufw; do dpkg -s "$p" >/dev/null 2>&1 || need+=("$p"); done
if (( ${#need[@]} )); then DEBIAN_FRONTEND=noninteractive apt-get update -y >/dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y "${need[@]}" >/dev/null; fi

echo "==> Actualizări de securitate automate (zilnic)"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'APT'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
APT

echo "==> HTTPS și antete de securitate pentru $DOMAIN"
# CSP: aplicația încarcă doar propriile fișiere; pozele din mailuri (https) sunt permise,
# scripturile din mailuri niciodată. Aplicația nu poate fi pusă în interiorul altui site.
CSP="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: cid: https: http:; font-src 'self' data: https:; media-src 'self' data: blob: https:; connect-src 'self'; frame-src 'self' blob:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
NEW=$(mktemp)
cat > "$NEW" <<CADDY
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
    X-Frame-Options DENY
    Referrer-Policy no-referrer
    Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=()"
    Content-Security-Policy "$CSP"
    -Server
  }
  # Pagina principală și service worker-ul se verifică la fiecare deschidere (actualizări rapide).
  @fresh path / /index.html /sw.js /registerSW.js /manifest.webmanifest
  header @fresh Cache-Control "no-cache"
}
CADDY
if ! cmp -s "$NEW" /etc/caddy/Caddyfile; then
  if caddy validate --adapter caddyfile --config "$NEW" >/dev/null 2>&1; then
    cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date +%F-%H%M%S)" 2>/dev/null || true
    install -m 644 "$NEW" /etc/caddy/Caddyfile && systemctl reload caddy
  else
    echo "ATENȚIE: configurația nouă Caddy nu e validă; o păstrez pe cea veche."
  fi
fi
rm -f "$NEW"

echo "==> fail2ban: blochează adresele care ghicesc parole (SSH și aplicația)"
cat > /etc/fail2ban/filter.d/client-mail.conf <<'F2B'
[Definition]
failregex = login esuat: .* ip=<HOST>$
journalmatch = _SYSTEMD_UNIT=client-mail.service
F2B
cat > /etc/fail2ban/jail.d/client-mail.local <<'F2B'
[DEFAULT]
backend = systemd
banaction = ufw

[sshd]
enabled = true
maxretry = 5
findtime = 10m
bantime = 1h

[client-mail]
enabled = true
filter = client-mail
maxretry = 20
findtime = 1h
bantime = 6h
F2B
systemctl enable --now fail2ban >/dev/null 2>&1 || true
systemctl restart fail2ban || echo "ATENȚIE: fail2ban nu a pornit (vedeți: journalctl -u fail2ban)"

echo "==> Firewall"
ufw allow OpenSSH >/dev/null && ufw allow 80/tcp >/dev/null && ufw allow 443/tcp >/dev/null && ufw --force enable >/dev/null

echo "==> Backup zilnic consistent al bazei de date (păstrat 14 zile, doar root îl poate citi)"
cat > /etc/cron.daily/client-mail-backup <<'CRON'
#!/bin/sh
set -e
umask 077
mkdir -p /var/backups/client-mail && chmod 700 /var/backups/client-mail
db=/var/lib/client-mail/mail.db
out=/var/backups/client-mail/mail-$(date +%F).db
[ -f "$db" ] && sqlite3 "$db" ".backup '$out'" && gzip -f "$out"
find /var/backups/client-mail -name 'mail-*.db*' -mtime +14 -delete
CRON
chmod 755 /etc/cron.daily/client-mail-backup
[[ -d /var/backups/client-mail ]] && chmod 700 /var/backups/client-mail && chmod 600 /var/backups/client-mail/* 2>/dev/null || true

if [[ "${1:-}" == "ssh" ]]; then
  echo "==> SSH: doar cu cheie, fără parolă"
  if [[ ! -s /root/.ssh/authorized_keys ]]; then
    echo "OPRIT: nu există nicio cheie în /root/.ssh/authorized_keys. Nu dezactivez parola, ca să nu pierdeți accesul."
    exit 1
  fi
  cat > /etc/ssh/sshd_config.d/00-client-mail-hardening.conf <<'SSH'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
MaxAuthTries 4
SSH
  if sshd -t; then systemctl reload ssh 2>/dev/null || systemctl reload sshd; echo "SSH: parola dezactivată. Intrarea merge doar cu cheia."
  else rm -f /etc/ssh/sshd_config.d/00-client-mail-hardening.conf; echo "ATENȚIE: setarea SSH nu e validă; am anulat-o."; fi
fi
echo "Securizare: gata."
