#!/usr/bin/env bash
# Rollback do backport PPPoE na VNT. Executar SOMENTE após publicação autorizada.
set -euo pipefail

PREVIOUS_RELEASE="${1:-/opt/GMJ-NetVision-releases/vnt-ssh-mikrotik-c0b56a5f}"
if [[ $# -ge 2 ]]; then
  NEW_DROPIN="$2"
else
  NEW_DROPIN="$(ls /etc/systemd/system/netvision-api.service.d/*pppoe-exclusao.conf 2>/dev/null | head -n 1 || true)"
fi

if [[ ! -f "$PREVIOUS_RELEASE/dist/server.cjs" ]]; then
  echo "release anterior não encontrada: $PREVIOUS_RELEASE" >&2
  exit 1
fi
if [[ -f "$NEW_DROPIN" ]]; then
  rm -f "$NEW_DROPIN"
  systemctl daemon-reload
  systemctl restart netvision-api
fi
systemctl show netvision-api -p ActiveState -p MainPID -p NRestarts
readlink -f "$(systemctl show netvision-api -p WorkingDirectory --value)" || true
sha256sum "$PREVIOUS_RELEASE/dist/server.cjs"
curl -fsS -o /dev/null -w 'health=%{http_code}\n' http://127.0.0.1:3001/health || true
