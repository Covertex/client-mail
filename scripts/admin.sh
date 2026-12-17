#!/usr/bin/env bash
# Comenzi de administrare pe server, cu setările serviciului (fără a le afișa).
# Exemplu: bash /opt/client-mail/scripts/admin.sh folder-diag 7
set -euo pipefail
set -a; . /etc/client-mail.env; set +a
cd /opt/client-mail/server
exec sudo -E -u clientmail node dist/admin.js "$@"
