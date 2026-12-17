# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gosu \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json bun.lock bunfig.toml tsconfig.base.json ./
COPY packages/domain/package.json ./packages/domain/
COPY packages/ai/package.json ./packages/ai/
COPY packages/db/package.json ./packages/db/
COPY packages/crawler/package.json ./packages/crawler/
COPY packages/nutrition/package.json ./packages/nutrition/
COPY packages/stores/package.json ./packages/stores/
COPY packages/ui/package.json ./packages/ui/
COPY apps/web/package.json ./apps/web/
COPY apps/agents/package.json ./apps/agents/
COPY apps/browser/package.json ./apps/browser/
COPY apps/extension/package.json ./apps/extension/

RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 bun install --frozen-lockfile

COPY packages ./packages
COPY apps/agents ./apps/agents

RUN chmod +x /app/apps/agents/docker-entrypoint.sh && chown -R bun:bun /app

ENV HOME=/tmp
ENV NODE_ENV=production
ENV PORT=4100

EXPOSE 4100

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=8 \
  CMD curl -fsS http://127.0.0.1:4100/health >/dev/null || exit 1

ENTRYPOINT ["/app/apps/agents/docker-entrypoint.sh"]
