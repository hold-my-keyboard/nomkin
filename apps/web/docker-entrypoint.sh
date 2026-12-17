#!/usr/bin/env sh
set -eu

if [ -r /run/secrets/homelab_ca ] && [ -w /usr/local/share/ca-certificates ]; then
  cp /run/secrets/homelab_ca /usr/local/share/ca-certificates/homelab-internal-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
fi

if [ "$(id -u)" = "0" ] && command -v gosu >/dev/null 2>&1; then
  exec gosu bun bun /app/apps/web/build/index.js
fi
exec bun /app/apps/web/build/index.js
