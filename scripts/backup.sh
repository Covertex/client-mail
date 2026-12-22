#!/usr/bin/env bash
# Backup zilnic al bazei de date: copie comprimată, se păstrează ultimele 3 (BACKUP_KEEP).
#   bash /opt/client-mail/scripts/backup.sh            face un backup acum
#   bash /opt/client-mail/scripts/backup.sh --install  îl programează zilnic (install.sh, update.sh)
set -euo pipefail
if [[ "${1:-}" == "--install" ]]; then
  cat > /etc/cron.daily/client-mail-backup <<'CRON'
#!/bin/sh
bash /opt/client-mail/scripts/backup.sh 2>&1 | logger -t client-mail-backup
CRON
  chmod 755 /etc/cron.daily/client-mail-backup
  exit 0
fi
set -a; . /etc/client-mail.env; set +a
export BACKUP_DIR="${BACKUP_DIR:-/var/backups/client-mail}"
# Copiile conțin mailurile: doar utilizatorul serviciului (și root) le poate citi.
mkdir -p "$BACKUP_DIR"
chown -R clientmail:clientmail "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
cd /opt/client-mail/server
exec runuser -u clientmail -- node dist/backup.js
