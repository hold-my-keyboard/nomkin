#!/usr/bin/env sh
set -eu

if [ -r /run/secrets/homelab_ca ] && [ -w /usr/local/share/ca-certificates ]; then
  cp /run/secrets/homelab_ca /usr/local/share/ca-certificates/homelab-internal-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
fi

if [ -n "${DATABASE_URL:-}" ] && [ "${SKIP_DB_PUSH:-false}" != "true" ]; then
  echo "[mealplan-agents] Waiting for PostgreSQL readiness..."
  attempt=0
  max_attempts=25
  until (cd /app/packages/db && bun -e "import postgres from 'postgres'; const s = postgres(process.env.DATABASE_URL!, { max: 1, connect_timeout: 5 }); try { await s\`SELECT 1\`; } finally { await s.end({ timeout: 2 }); }") >/dev/null 2>&1; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge "$max_attempts" ]; then
      echo "[mealplan-agents] ERROR: PostgreSQL did not become ready after ${max_attempts} attempts." >&2
      exit 1
    fi
    echo "[mealplan-agents] PostgreSQL not ready yet (attempt ${attempt}/${max_attempts}), retrying in 2s..."
    sleep 2
  done
  echo "[mealplan-agents] PostgreSQL is reachable."

  echo "[mealplan-agents] Phase A: Running pre-migration hygiene..."
  bun run --cwd /app/packages/db db:pre-migrate

  echo "[mealplan-agents] Phase B: Syncing PostgreSQL schema via drizzle-kit push..."
  DRIZZLE_BIN="/app/node_modules/.bin/drizzle-kit"
  if [ ! -x "$DRIZZLE_BIN" ]; then
    DRIZZLE_BIN="/app/packages/db/node_modules/.bin/drizzle-kit"
  fi
  (cd /app/packages/db && bun --bun "$DRIZZLE_BIN" push --force)

  echo "[mealplan-agents] Phase C: Running post-migration triggers, backfills & bounded Meilisearch sync..."
  bun run --cwd /app/packages/db db:post-migrate

  echo "[mealplan-agents] PostgreSQL schema and post-migrations are up to date."
fi

if [ "$(id -u)" = "0" ] && command -v gosu >/dev/null 2>&1; then
  exec gosu bun bun /app/apps/agents/src/index.ts
fi
exec bun /app/apps/agents/src/index.ts
