#!/usr/bin/env bash
# Actualizare la ultima versiune din GitHub. Rulați ca root: bash /opt/client-mail/scripts/update.sh
set -euo pipefail
cd /opt/client-mail
git pull --ff-only
cd server && npm ci && npm run build
cd ../web && npm ci && npm run build
systemctl restart client-mail
echo "Actualizat la $(git -C /opt/client-mail log -1 --format='%h %s')"
