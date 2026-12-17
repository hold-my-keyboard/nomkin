# syntax=docker/dockerfile:1.7
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gosu \
    chromium \
    fonts-liberation \
    fonts-noto-color-emoji \
    libnss3 \
    libgbm1 \
    libasound2 \
    libatk-bridge2.0-0 \
    libgtk-3-0 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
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

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN bun install --frozen-lockfile

COPY packages/crawler ./packages/crawler
COPY apps/browser ./apps/browser

RUN chmod +x /app/apps/browser/docker-entrypoint.sh && chown -R bun:bun /app

ENV HOME=/tmp
ENV NODE_ENV=production
ENV PORT=4200
ENV BROWSER_CHROMIUM_PATH=/usr/bin/chromium

EXPOSE 4200

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=6 \
  CMD curl -fsS http://127.0.0.1:4200/health >/dev/null || exit 1

ENTRYPOINT ["/app/apps/browser/docker-entrypoint.sh"]
