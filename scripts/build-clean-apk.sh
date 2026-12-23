#!/usr/bin/env bash
set -euo pipefail

# Clean build script: removes all old build outputs, caches, and demo artifacts
# before regenerating the Android project and building a clean release APK.
cd "$(dirname "$0")/.."

echo "[1/5] Cleaning caches and previous build artifacts..."
rm -rf .expo dist StaffFlow-*.apk android/app/build android/.gradle/buildOutputCleanup

echo "[2/5] Type-checking TypeScript..."
npx tsc --noEmit

echo "[3/5] Running Expo prebuild for Android (clean)..."
CI=1 npx expo prebuild --platform android --clean --no-install

echo "[4/5] Enabling usesCleartextTraffic for universal Wi-Fi compatibility..."
MANIFEST="android/app/src/main/AndroidManifest.xml"
if ! grep -q "usesCleartextTraffic" "$MANIFEST"; then
  sed -i 's/<application /<application android:usesCleartextTraffic="true" /' "$MANIFEST"
fi

echo "[5/5] Building release APK..."
cd android
./gradlew assembleRelease --no-daemon

VERSION=$(node -p "require('../app.json').expo.version")
cp app/build/outputs/apk/release/app-release.apk "../StaffFlow-v${VERSION}.apk"
echo "Done: StaffFlow-v${VERSION}.apk"
