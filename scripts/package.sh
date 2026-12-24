#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

mkdir -p dist
archive=Browser-X-Ray.zip
# Always start fresh so removed files cannot survive in a previous build.
rm -f "dist/$archive" "dist/$archive.sha256"
zip -q -X "dist/$archive" \
  manifest.json panel.html panel.css panel.js i18n.js \
  _locales/en/messages.json _locales/zh_CN/messages.json _locales/zh_TW/messages.json \
  worker.js network.js trace.js session.js recall.js snapshots.js trails.js rum.js rum-debug.js \
  errors-bridge.js errors-main.js responses.js responses-main.js trail-content.js \
  icons/ui.svg icons/xray-16.png icons/xray-32.png icons/xray-48.png icons/xray-128.png

cd dist
unzip -tq "$archive"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$archive" > "$archive.sha256"
else
  shasum -a 256 "$archive" > "$archive.sha256"
fi
cat "$archive.sha256"
