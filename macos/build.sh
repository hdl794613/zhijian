#!/usr/bin/env bash
set -euo pipefail

PROJECT_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BINARY="${NODE_BINARY:-$(command -v node)}"
APP="${APP_DESTINATION:-$PROJECT_ROOT/dist/纸间.app}"
if [[ -z "${APP_DESTINATION:-}" && -d "$APP" ]] && pgrep -f "$APP/Contents/MacOS/纸间" >/dev/null; then
  APP="$PROJECT_ROOT/dist/纸间-next.app"
  echo "The current app is running; building the update at $APP"
fi
if [[ -d "$APP" ]] && pgrep -f "$APP/Contents/MacOS/纸间" >/dev/null; then
  echo "Cannot replace an app while it is running: $APP" >&2
  exit 1
fi
CONTENTS="$APP/Contents"
RESOURCES="$CONTENTS/Resources"

if [[ ! -x "$NODE_BINARY" ]]; then
  echo "Node.js executable not found. Set NODE_BINARY to a Node.js 22+ binary." >&2
  exit 1
fi
if [[ "$("$NODE_BINARY" -p 'Number(process.versions.node.split(".")[0])')" -lt 22 ]]; then
  echo "This build requires Node.js version 22 or newer." >&2
  exit 1
fi
if [[ "$("$NODE_BINARY" -p 'process.arch')" != "arm64" ]]; then
  echo "This build requires an Apple Silicon (arm64) Node.js executable." >&2
  exit 1
fi

mkdir -p "$PROJECT_ROOT/dist"
if [[ -e "$APP" || -L "$APP" ]]; then
  if [[ "$APP" != *.app || -L "$APP" || "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP/Contents/Info.plist" 2>/dev/null)" != 'io.github.hdl794613.zhijian' ]]; then
    echo "Refusing to replace an unrelated destination: $APP" >&2
    exit 1
  fi
  rm -rf -- "$APP"
fi
mkdir -p "$CONTENTS/MacOS" "$RESOURCES/app" "$RESOURCES/runtime"

mkdir -p "$PROJECT_ROOT/.build/module-cache"

swiftc -O -module-cache-path "$PROJECT_ROOT/.build/module-cache" -target arm64-apple-macosx13.0 \
  -framework AppKit -framework WebKit -framework UniformTypeIdentifiers -framework Security \
  "$PROJECT_ROOT/macos/ZhijianApp.swift" -o "$CONTENTS/MacOS/纸间"
cp -L "$NODE_BINARY" "$RESOURCES/runtime/node"
cp "$PROJECT_ROOT/server.mjs" "$RESOURCES/app/server.mjs"
cp "$PROJECT_ROOT/ai-usage.mjs" "$RESOURCES/app/ai-usage.mjs"
cp "$PROJECT_ROOT/library.mjs" "$PROJECT_ROOT/agent-socket.mjs" "$RESOURCES/app/"
cp "$PROJECT_ROOT/scripts/zhijian.mjs" "$PROJECT_ROOT/docs/local-agent.md" "$RESOURCES/app/"
mkdir -p "$RESOURCES/app/public"
cp "$PROJECT_ROOT"/public/*.{html,css,js,svg} "$RESOURCES/app/public/"

cat > "$CONTENTS/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>CFBundleExecutable</key><string>纸间</string>
  <key>CFBundleIdentifier</key><string>io.github.hdl794613.zhijian</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>纸间</string>
  <key>CFBundleDisplayName</key><string>纸间</string>
  <key>CFBundleShortVersionString</key><string>1.6.0</string>
  <key>CFBundleVersion</key><string>10</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSDocumentsFolderUsageDescription</key><string>纸间将笔记保存在“文稿/Zhijian”中，方便您和 Agent 直接读写。</string>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
PLIST

ICON_TMP="$(mktemp -d)"
trap 'rm -rf -- "$ICON_TMP"' EXIT
swift -module-cache-path "$PROJECT_ROOT/.build/module-cache" "$PROJECT_ROOT/macos/icon-source.swift" "$ICON_TMP/AppIcon.png"
ICONSET="$ICON_TMP/icon.iconset"
mkdir "$ICONSET"
for SIZE in 16 32 128 256 512; do
  sips -z "$SIZE" "$SIZE" "$ICON_TMP/AppIcon.png" --out "$ICONSET/icon_${SIZE}x${SIZE}.png" >/dev/null
  sips -z "$((SIZE * 2))" "$((SIZE * 2))" "$ICON_TMP/AppIcon.png" --out "$ICONSET/icon_${SIZE}x${SIZE}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$RESOURCES/icon.icns"

codesign --force --deep --sign - "$APP" >/dev/null
codesign --verify --deep --strict "$APP"
echo "Built $APP"
