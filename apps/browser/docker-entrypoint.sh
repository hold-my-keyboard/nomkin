#!/usr/bin/env sh
set -eu

if [ "$(id -u)" = "0" ] && command -v gosu >/dev/null 2>&1; then
  exec gosu bun bun /app/apps/browser/src/index.ts "$@"
fi
exec bun /app/apps/browser/src/index.ts "$@"
