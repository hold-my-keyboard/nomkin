# syntax=docker/dockerfile:1.7

# ---------------------------------------------------------------------------
# Stage 1: Cached Android SDK toolchain (downloaded once per Docker host)
# ---------------------------------------------------------------------------
FROM eclipse-temurin:21-jdk-jammy AS android-sdk

ENV ANDROID_HOME=/opt/android-sdk
ENV ANDROID_SDK_ROOT=/opt/android-sdk
ENV PATH="${ANDROID_HOME}/cmdline-tools/latest/bin:${ANDROID_HOME}/build-tools/35.0.0:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    jq \
    unzip \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p "${ANDROID_HOME}/cmdline-tools" \
    && curl -fsSL -o /tmp/cmdline-tools.zip \
      "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip" \
    && unzip -q /tmp/cmdline-tools.zip -d /tmp/cmdline-extract \
    && mv /tmp/cmdline-extract/cmdline-tools "${ANDROID_HOME}/cmdline-tools/latest" \
    && rm -rf /tmp/cmdline-tools.zip /tmp/cmdline-extract \
    && yes | sdkmanager --licenses >/dev/null 2>&1 || true \
    && sdkmanager "platforms;android-35" "build-tools;35.0.0"

# ---------------------------------------------------------------------------
# Stage 2: Build & sign Android APK (cached when apps/mobile/ is unchanged)
# ---------------------------------------------------------------------------
FROM android-sdk AS android-builder

WORKDIR /mobile

COPY apps/mobile/gradle ./gradle
COPY apps/mobile/gradlew apps/mobile/settings.gradle.kts apps/mobile/build.gradle.kts apps/mobile/gradle.properties apps/mobile/version.json ./
COPY apps/mobile/app/build.gradle.kts ./app/build.gradle.kts
COPY apps/mobile/app/src ./app/src

RUN --mount=type=cache,target=/root/.gradle/caches \
    --mount=type=cache,target=/root/.gradle/wrapper \
    --mount=type=secret,id=mealplan_android_keystore,target=/run/secrets/mealplan_android_keystore \
    --mount=type=secret,id=mealplan_android_keystore_pass,target=/run/secrets/mealplan_android_keystore_pass \
    set -eu; \
    chmod +x ./gradlew; \
    if [ -s /run/secrets/mealplan_android_keystore ] && [ -s /run/secrets/mealplan_android_keystore_pass ]; then \
      export ANDROID_KEYSTORE_PATH="/run/secrets/mealplan_android_keystore"; \
      export ANDROID_KEYSTORE_PASSWORD="$(tr -d '\r\n' < /run/secrets/mealplan_android_keystore_pass)"; \
      export ANDROID_KEY_ALIAS="mealplan"; \
      export ANDROID_KEY_PASSWORD="${ANDROID_KEYSTORE_PASSWORD}"; \
    else \
      keytool -genkeypair -noprompt \
        -keystore /tmp/standalone-release.jks \
        -storepass "mealplan-standalone-key" \
        -keypass "mealplan-standalone-key" \
        -alias "mealplan" \
        -keyalg RSA -keysize 2048 -validity 10000 \
        -dname "CN=Meal Plan OS, OU=Standalone, O=MealPlan, C=US" >/dev/null 2>&1; \
      export ANDROID_KEYSTORE_PATH="/tmp/standalone-release.jks"; \
      export ANDROID_KEYSTORE_PASSWORD="mealplan-standalone-key"; \
      export ANDROID_KEY_ALIAS="mealplan"; \
      export ANDROID_KEY_PASSWORD="mealplan-standalone-key"; \
    fi; \
    ./gradlew --no-daemon assembleRelease; \
    rm -f /tmp/standalone-release.jks; \
    mkdir -p /mobile-dist; \
    cp -f app/build/outputs/apk/release/app-release.apk /mobile-dist/meal-plan.apk; \
    apksigner verify --print-certs /mobile-dist/meal-plan.apk; \
    SHA="$(sha256sum /mobile-dist/meal-plan.apk | awk '{print $1}')"; \
    BYTES="$(stat -c '%s' /mobile-dist/meal-plan.apk)"; \
    BUILT_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"; \
    jq -n \
      --argjson versionCode "$(jq -r '.versionCode' version.json)" \
      --arg versionName "$(jq -r '.versionName' version.json)" \
      --arg notes "$(jq -r '.notes // ""' version.json)" \
      --arg sha256 "$SHA" \
      --argjson sizeBytes "$BYTES" \
      --arg builtAt "$BUILT_AT" \
      '{available:true, appId:"lab.home.mealplan", versionCode:$versionCode, versionName:$versionName, notes:$notes, sha256:$sha256, sizeBytes:$sizeBytes, builtAt:$builtAt, downloadUrl:"/api/mobile/download"}' \
      > /mobile-dist/latest.json

# ---------------------------------------------------------------------------
# Stage 3: Production SvelteKit web server + hosted signed APK
# ---------------------------------------------------------------------------
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS base

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    gosu \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy workspace manifests first for clean Docker layer caching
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

# Copy workspace packages & web app source
COPY packages ./packages
COPY apps/web ./apps/web
COPY apps/agents/docs ./apps/agents/docs

# Copy freshly built & signed Android APK + latest.json release metadata
COPY --from=android-builder /mobile-dist /app/apps/web/mobile-dist

# Production build of SvelteKit adapter-bun bundle
RUN cd apps/web && bun --bun run build && chmod +x /app/apps/web/docker-entrypoint.sh && chown -R bun:bun /app

ENV HOME=/tmp
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV CONNECTION_IDLE_TIMEOUT=180
ENV MOBILE_DIST_DIR=/app/apps/web/mobile-dist

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=6 \
  CMD curl -fsS http://127.0.0.1:3000/api/health >/dev/null || exit 1

ENTRYPOINT ["/app/apps/web/docker-entrypoint.sh"]
