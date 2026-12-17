#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
npm run build
if command -v systemd-inhibit >/dev/null 2>&1; then
  exec systemd-inhibit --what=sleep --mode=block --why="NightOps six-hour unattended maintenance run" node dist/overnight.js
fi
echo "WARNING: systemd-inhibit is unavailable; automatic suspend is not being blocked." >&2
exec node dist/overnight.js
