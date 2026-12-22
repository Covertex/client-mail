#!/usr/bin/env bash
# Actualizare la ultima versiune din GitHub. Rulați ca root: bash /opt/client-mail/scripts/update.sh
set -euo pipefail
cd /opt/client-mail
git pull --ff-only
cd server && npm ci && npm run build
cd ../web && npm ci && npm run build
chown -R root:clientmail /opt/client-mail && chmod -R u+rwX,g+rX,o-rwx /opt/client-mail
systemctl restart client-mail
bash /opt/client-mail/scripts/backup.sh --install
echo "Actualizat la $(git -C /opt/client-mail log -1 --format='%h %s')"
