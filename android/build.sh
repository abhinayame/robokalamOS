#!/usr/bin/env bash
# Builds the Robokalam Staff APK without Gradle: javac -> d8 -> aapt2 -> zipalign -> apksigner.
#
# Needs JDK 17+ and Google's Android tools (downloaded once into android/.tools from dl.google.com):
#   platform android-34 (android.jar) and build-tools 36.0.0 (aapt2, d8, zipalign, apksigner).
#
# Usage:
#   KEYSTORE=/safe/place/robokalam-staff.jks KEYSTORE_PASS=... ./build.sh
#   BASE_URL=https://os.example.in ./build.sh      # another Robokalam OS address (default: res/values/strings.xml)
# Output: android/out/robokalam-staff.apk
set -euo pipefail
cd "$(dirname "$0")"
TOOLS="${ANDROID_TOOLS:-$PWD/.tools}"
PLATFORM_ZIP=platform-34-ext7_r03.zip
BUILD_TOOLS_ZIP=build-tools_r36_linux.zip

mkdir -p "$TOOLS"
if [ ! -f "$TOOLS/android.jar" ]; then
  echo "Downloading Android platform 34 ..."
  curl -fSL --retry 3 -o "$TOOLS/$PLATFORM_ZIP" "https://dl.google.com/android/repository/$PLATFORM_ZIP"
  unzip -q -o -j "$TOOLS/$PLATFORM_ZIP" '*/android.jar' -d "$TOOLS" && rm "$TOOLS/$PLATFORM_ZIP"
fi
if [ ! -x "$TOOLS/bt/aapt2" ] || ! grep -q "Revision=36" "$TOOLS/bt/source.properties" 2>/dev/null; then
  echo "Downloading Android build-tools 36.0.0 ..."
  curl -fSL --retry 3 -o "$TOOLS/$BUILD_TOOLS_ZIP" "https://dl.google.com/android/repository/$BUILD_TOOLS_ZIP"
  rm -rf "$TOOLS/bt" && mkdir -p "$TOOLS/bt-tmp" && unzip -q -o "$TOOLS/$BUILD_TOOLS_ZIP" -d "$TOOLS/bt-tmp"
  mv "$TOOLS/bt-tmp"/* "$TOOLS/bt" && rmdir "$TOOLS/bt-tmp" && rm "$TOOLS/$BUILD_TOOLS_ZIP"
fi
BT="$TOOLS/bt"; JAR="$TOOLS/android.jar"

rm -rf build out && mkdir -p build/res build/classes build/dex build/gen out
cp -r res build/res-src
if [ -n "${BASE_URL:-}" ]; then
  case "$BASE_URL" in https://*) ;; *) echo "BASE_URL must start with https://" >&2; exit 1 ;; esac
  sed -i "s#<string name=\"base_url\" translatable=\"false\">[^<]*</string>#<string name=\"base_url\" translatable=\"false\">${BASE_URL%/}</string>#" build/res-src/values/strings.xml
fi

echo "Resources ..."
"$BT/aapt2" compile --dir build/res-src -o build/res/compiled.zip
"$BT/aapt2" link -o build/unsigned.apk -I "$JAR" --manifest AndroidManifest.xml --java build/gen build/res/compiled.zip \
  --min-sdk-version 26 --target-sdk-version 34 --auto-add-overlay

echo "Java ..."
javac --release 11 -nowarn -classpath "$JAR" -d build/classes $(find src build/gen -name '*.java')
(cd build/classes && jar cf ../classes.jar .)
"$BT/d8" --release --min-api 26 --lib "$JAR" --output build/dex build/classes.jar
(cd build/dex && zip -q -X ../unsigned.apk classes.dex)

echo "Align and sign ..."
"$BT/zipalign" -f -p 4 build/unsigned.apk build/aligned.apk
: "${KEYSTORE:?Set KEYSTORE to the signing keystore (.jks). Keep it safe: every update must be signed with the same key.}"
: "${KEYSTORE_PASS:?Set KEYSTORE_PASS}"
"$BT/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --ks-key-alias "${KEY_ALIAS:-robokalam-staff}" \
  --out out/robokalam-staff.apk build/aligned.apk
"$BT/apksigner" verify --print-certs out/robokalam-staff.apk | head -3
echo "Built android/out/robokalam-staff.apk"
