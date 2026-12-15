#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOBILE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_HOME
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$PATH"

# Prefer JDK 21 if sdkman is installed (Android Gradle Plugin 8.x requires JDK 17 or 21)
if [ -d "$HOME/.sdkman/candidates/java/current" ]; then
  export JAVA_HOME="${JAVA_HOME:-$HOME/.sdkman/candidates/java/current}"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

detect_lan_ip() {
  ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i=="src") {print $(i+1); exit}}' || true
}

ensure_sdk() {
  if [ ! -x "$ANDROID_HOME/platform-tools/adb" ] || [ ! -d "$ANDROID_HOME/platforms/android-35" ] || [ ! -d "$ANDROID_HOME/build-tools/35.0.0" ]; then
    echo "Android SDK not complete at $ANDROID_HOME — run: bun run android:setup" >&2
    exit 1
  fi
}

ensure_keystore() {
  local ks="$MOBILE_DIR/meal-plan-dev.keystore"
  if [ ! -f "$ks" ]; then
    echo "Generating persistent local dev keystore (so future APKs update in-place)..."
    keytool -genkeypair -v \
      -keystore "$ks" \
      -storepass "mealplan-dev-keystore" \
      -keypass "mealplan-dev-keystore" \
      -alias "mealplan" \
      -keyalg RSA \
      -keysize 2048 \
      -validity 10000 \
      -dname "CN=Meal Plan OS, OU=Homelab, O=MealPlan, L=Home, ST=VA, C=US" >/dev/null 2>&1
  fi
}

cmd_setup_sdk() {
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  if [ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]; then
    local zip_url="https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
    echo "Downloading Android command-line tools to $ANDROID_HOME..."
    curl -fL "$zip_url" -o /tmp/android-cmdline-tools.zip
    rm -rf /tmp/android-cmdline-extract "$ANDROID_HOME/cmdline-tools/latest"
    unzip -q /tmp/android-cmdline-tools.zip -d /tmp/android-cmdline-extract
    mv /tmp/android-cmdline-extract/cmdline-tools "$ANDROID_HOME/cmdline-tools/latest"
    rm -rf /tmp/android-cmdline-tools.zip /tmp/android-cmdline-extract
  fi

  echo "Installing platform-tools (adb), Android 35 platform, and build-tools 35.0.0..."
  yes | sdkmanager --licenses >/dev/null 2>&1 || true
  sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
  echo "Ready:"
  adb --version | head -n 2
}

cmd_apk() {
  ensure_sdk
  ensure_keystore

  printf 'sdk.dir=%s\n' "$ANDROID_HOME" > "$MOBILE_DIR/local.properties"

  echo "Building Meal Plan OS Android APK (first-run server setup — no hardcoded server URL)..."
  (
    cd "$MOBILE_DIR"
    if [ -x "./gradlew" ]; then
      ./gradlew assembleDebug
    else
      gradle assembleDebug
    fi
  )

  mkdir -p "$MOBILE_DIR/dist"
  local built="$MOBILE_DIR/app/build/outputs/apk/debug/app-debug.apk"
  local out="$MOBILE_DIR/dist/meal-plan.apk"
  cp -f "$built" "$out"

  local sha bytes built_at
  sha="$(sha256sum "$out" | awk '{print $1}')"
  bytes="$(stat -c '%s' "$out")"
  built_at="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
  bun -e '
    const fs = require("node:fs");
    const v = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const meta = {
      available: true,
      appId: "lab.home.mealplan",
      versionCode: Number(v.versionCode),
      versionName: String(v.versionName),
      notes: String(v.notes || ""),
      sha256: process.argv[2],
      sizeBytes: Number(process.argv[3]),
      builtAt: process.argv[4],
      downloadUrl: "/api/mobile/download",
    };
    fs.writeFileSync(process.argv[5], JSON.stringify(meta, null, 2) + "\n");
  ' "$MOBILE_DIR/version.json" "$sha" "$bytes" "$built_at" "$MOBILE_DIR/dist/latest.json"

  local size
  size="$(du -h "$out" | awk '{print $1}')"
  echo ""
  echo "APK ready: $out ($size, sha256=${sha:0:12}…)"
}

cmd_devices() {
  ensure_sdk
  adb devices -l
}

cmd_pair() {
  ensure_sdk
  if [ "$#" -lt 2 ]; then
    echo "Usage: bun run android:pair -- <phone-ip:pairing-port> <6-digit-code>" >&2
    exit 1
  fi
  adb pair "$1" "$2"
}

cmd_connect() {
  ensure_sdk
  if [ "$#" -lt 1 ]; then
    echo "Usage: bun run android:connect -- <phone-ip:debug-port>" >&2
    exit 1
  fi
  adb connect "$1"
  adb devices -l
}

cmd_push() {
  ensure_sdk
  local skip_build=0
  for arg in "$@"; do
    if [ "$arg" = "--no-build" ]; then
      skip_build=1
    fi
  done

  if [ "$skip_build" -eq 0 ] || [ ! -f "$MOBILE_DIR/dist/meal-plan.apk" ]; then
    cmd_apk
  fi

  local devices_count
  devices_count="$(adb devices | awk 'NR>1 && $2=="device" {count++} END {print count+0}')"
  if [ "$devices_count" -eq 0 ]; then
    echo "" >&2
    echo "No authorized Android phone detected by adb." >&2
    echo "  USB:   Plug in phone, enable USB Debugging, and tap 'Allow' on your phone." >&2
    echo "  Wi-Fi: Enable Wireless Debugging, then run:" >&2
    echo "         bun run android:pair -- <ip:pair-port> <code>" >&2
    echo "         bun run android:connect -- <ip:port>" >&2
    echo "         bun run android:push" >&2
    exit 1
  fi

  local apk="$MOBILE_DIR/dist/meal-plan.apk"
  echo "Pushing $apk to connected Android device..."
  adb install -r "$apk"
  echo "Launching Meal Plan OS on your phone..."
  adb shell am start -n lab.home.mealplan/.MainActivity >/dev/null
  echo "Done! Meal Plan OS is installed and open on your phone."
}

cmd_logs() {
  ensure_sdk
  adb logcat -s AndroidRuntime:E chromium:I MealPlan:D "*:S"
}

subcmd="${1:-help}"
shift || true

case "$subcmd" in
  setup-sdk) cmd_setup_sdk "$@" ;;
  apk)       cmd_apk "$@" ;;
  push)      cmd_push "$@" ;;
  devices)   cmd_devices "$@" ;;
  pair)      cmd_pair "$@" ;;
  connect)   cmd_connect "$@" ;;
  logs)      cmd_logs "$@" ;;
  *)
    echo "Usage: $0 {setup-sdk|apk|push|devices|pair|connect|logs}"
    exit 1
    ;;
esac
