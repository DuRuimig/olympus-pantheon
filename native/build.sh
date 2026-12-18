#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="${OLYMPUS_DIST_DIR:-$ROOT_DIR/dist}"
OLYMPUS_BUNDLE_ID="${OLYMPUS_BUNDLE_ID:-dev.olympus.pantheon}"

APP_DIR="$DIST_DIR/Olympus.app"
HERALD_APP_DIR="$DIST_DIR/OlympusHerald.app"
INSTALL_TO_APPLICATIONS=0

for arg in "$@"; do
  case "$arg" in
    --install-applications)
      INSTALL_TO_APPLICATIONS=1
      ;;
    *)
      echo "Unknown option: $arg (supported: --install-applications)" >&2
      exit 1
      ;;
  esac
done

MACOS_DIR="$APP_DIR/Contents/MacOS"
RES_DIR="$APP_DIR/Contents/Resources"
ZH_LPROJ="$RES_DIR/zh-Hans.lproj"

HERALD_MACOS_DIR="$HERALD_APP_DIR/Contents/MacOS"
HERALD_RES_DIR="$HERALD_APP_DIR/Contents/Resources"

rm -rf "$APP_DIR" "$HERALD_APP_DIR"
mkdir -p "$MACOS_DIR" "$RES_DIR" "$ZH_LPROJ" "$HERALD_MACOS_DIR" "$HERALD_RES_DIR"

sed \
  -e "s|dev.olympus.pantheon|$OLYMPUS_BUNDLE_ID|g" \
  "$ROOT_DIR/native/Info.plist" > "$APP_DIR/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :OlympusProjectRoot string $ROOT_DIR" "$APP_DIR/Contents/Info.plist" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Set :OlympusProjectRoot $ROOT_DIR" "$APP_DIR/Contents/Info.plist"

if [ -f "$ROOT_DIR/native/AppIcon.icns" ]; then
  cp "$ROOT_DIR/native/AppIcon.icns" "$RES_DIR/AppIcon.icns"
  cp "$ROOT_DIR/native/AppIcon.icns" "$HERALD_RES_DIR/AppIcon.icns"
fi

cat > "$ZH_LPROJ/InfoPlist.strings" <<'EOF'
"CFBundleDisplayName" = "OLYMPUS · 万神总殿";
"CFBundleName" = "OLYMPUS · 万神总殿";
EOF

cat > "$HERALD_APP_DIR/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDisplayName</key>
  <string>OLYMPUS Herald</string>
  <key>CFBundleExecutable</key>
  <string>OlympusHerald</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${OLYMPUS_BUNDLE_ID}.herald</string>
  <key>CFBundleName</key>
  <string>OlympusHerald</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>2.0.0</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
</dict>
</plist>
EOF

echo "[1/4] Compiling Hestia pure-Cocoa daemon (0 WebKit linkage)..."
swiftc -O \
  -framework Cocoa \
  -framework Carbon \
  -framework ApplicationServices \
  -framework UserNotifications \
  "$ROOT_DIR/native/OlympusDaemon.swift" \
  -o "$MACOS_DIR/Olympus"

echo "[2/4] Compiling transient borderless OlympusUI (Cocoa + WebKit + QuartzCore)..."
swiftc -O \
  -framework Cocoa \
  -framework WebKit \
  -framework QuartzCore \
  "$ROOT_DIR/native/OlympusUI.swift" \
  -o "$MACOS_DIR/OlympusUI"

echo "[3/4] Compiling zero-resident OlympusHerald notification micro-bundle..."
swiftc -O \
  -framework Cocoa \
  -framework UserNotifications \
  "$ROOT_DIR/native/OlympusHerald.swift" \
  -o "$HERALD_MACOS_DIR/OlympusHerald"

echo "[4/4] Verifying zero-WebKit linkage & signing bundles in $DIST_DIR..."
if otool -L "$MACOS_DIR/Olympus" | grep -qi "WebKit"; then
  echo "FATAL: Olympus daemon linked WebKit! Violates Hestia zero-WebKit iron law." >&2
  exit 1
fi

find "$DIST_DIR" -name $'Icon\r' -exec rm -f {} + 2>/dev/null || true
xattr -cr "$APP_DIR" "$HERALD_APP_DIR" 2>/dev/null || true

codesign --force --sign - --identifier "${OLYMPUS_BUNDLE_ID}.ui" "$MACOS_DIR/OlympusUI"
codesign --force --sign - --identifier "${OLYMPUS_BUNDLE_ID}" "$APP_DIR"
codesign --verify --deep --strict "$APP_DIR"

codesign --force --sign - --identifier "${OLYMPUS_BUNDLE_ID}.herald" "$HERALD_APP_DIR"
codesign --verify --deep --strict "$HERALD_APP_DIR"

if [ "$INSTALL_TO_APPLICATIONS" -eq 1 ]; then
  INSTALL_APP="/Applications/Olympus.app"
  LSREG="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  rm -rf "$INSTALL_APP"
  ditto --noextattr --norsrc "$APP_DIR" "$INSTALL_APP"
  xattr -cr "$INSTALL_APP" 2>/dev/null || true
  codesign --force --sign - --identifier "${OLYMPUS_BUNDLE_ID}.ui" "$INSTALL_APP/Contents/MacOS/OlympusUI"
  codesign --force --sign - --identifier "${OLYMPUS_BUNDLE_ID}" "$INSTALL_APP"
  codesign --verify --deep --strict "$INSTALL_APP"
  "$LSREG" -u "$APP_DIR" >/dev/null 2>&1 || true
  "$LSREG" -f "$INSTALL_APP" >/dev/null 2>&1 || true
  touch "$INSTALL_APP"
  echo "OK Installed $INSTALL_APP"
else
  echo "OK Built bundles into $DIST_DIR (pass --install-applications to copy Olympus.app into /Applications)"
fi

ls -lh "$MACOS_DIR/Olympus" "$MACOS_DIR/OlympusUI" "$HERALD_MACOS_DIR/OlympusHerald"
