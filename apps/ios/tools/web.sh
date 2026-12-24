#!/bin/bash
# The web app's own build (npm ci && npm run build, at the root) into the app: without what only a web server needs.
set -euo pipefail
cd "$(dirname "$0")/.."; dist=../../dist
[ -f "$dist/index.html" ] || { echo "Build the web app first: npm ci && npm run build" >&2; exit 1; }
rm -rf web; mkdir web; cp -R "$dist/." web/
find web \( -name '*.br' -o -name '*.gz' -o -name '*.map' -o -name '*.webmanifest' \) -delete
rm -f web/sw.js web/registerSW.js web/workbox-*
