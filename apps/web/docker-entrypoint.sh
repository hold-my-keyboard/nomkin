#!/usr/bin/env sh
set -eu

if [ -r /run/secrets/homelab_ca ] && [ -w /usr/local/share/ca-certificates ]; then
  cp /run/secrets/homelab_ca /usr/local/share/ca-certificates/homelab-internal-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
fi

exec bun /app/apps/web/build/index.js
