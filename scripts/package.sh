#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

mkdir -p dist
archive=Browser-X-Ray.zip
if [ "$#" -ne 0 ]; then
  if [ "$#" -ne 2 ] || [ "$1" != "--cloud" ]; then
    echo 'Usage: ./scripts/package.sh [--cloud registrations.json]' >&2
    exit 2
  fi
  archive=Browser-X-Ray-cloud.zip
  stage=$(mktemp -d)
  trap 'rm -rf "$stage"' EXIT
  node scripts/register-cloud.mjs "$2" "$stage"
fi
# Always start fresh so removed files cannot survive in a previous build.
rm -f "dist/$archive" "dist/$archive.sha256"
zip -q -X "dist/$archive" \
  manifest.json panel.html panel.css panel.js i18n.js \
  analysis.js analysis-panel.js analysis-report.js analysis.css vitals.js \
  rum-health.js health-panel.js health.css \
  _locales/en/messages.json _locales/zh_CN/messages.json _locales/zh_TW/messages.json \
  worker.js cloud-sites.js cloud-worker.js cloud-panel.js network.js trace.js session.js recall.js snapshots.js trails.js rum.js rum-debug.js \
  errors-bridge.js errors-main.js responses.js responses-main.js trail-content.js console-presence.js \
  icons/ui.svg icons/xray-16.png icons/xray-32.png icons/xray-48.png icons/xray-128.png

if [ "$#" -ne 0 ]; then
  zip -q -X -j "dist/$archive" "$stage/manifest.json" "$stage/cloud-sites.js" \
    cloud-host.html cloud-host.js cloud-memory.js
fi
cd dist
unzip -tq "$archive"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$archive" > "$archive.sha256"
else
  shasum -a 256 "$archive" > "$archive.sha256"
fi
cat "$archive.sha256"
