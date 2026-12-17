#!/usr/bin/env bash
# Comenzi de administrare pe server, cu setările serviciului (fără a le afișa).
# Exemplu: bash /opt/client-mail/scripts/admin.sh folder-diag 7
set -euo pipefail
set -a; . /etc/client-mail.env; set +a
cd /opt/client-mail/server
# runuser păstrează variabilele încărcate mai sus (sudo -E e ignorat pe Ubuntu 26.04).
exec runuser -u clientmail -- node dist/admin.js "$@"
