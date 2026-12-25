#!/bin/bash
# DadCAD in the simulator, on a Mac with Xcode and XcodeGen: first spoken to from inside (DadCADTests), then used touch by touch on an iPhone and an
# iPad (DadCADUITests). The screens first: npm ci && npm run build && apps/ios/tools/web.sh, then apps/ios/tools/generate.sh.
# A server with a password is started here for it to connect to. The pictures end up in shots/ios.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
root=$(cd ../.. && pwd); out="$root/shots/ios"; data=$(mktemp -d); V=${V:-0.0.0}
mkdir -p "$out"
BASIC_AUTH_USER=dad BASIC_AUTH_PASS=cad PORT=3456 DATA_DIR="$data" node "$root/server/server.mjs" > "$out/server.log" 2>&1 &
srv=$!
trap 'kill $srv' EXIT
export TEST_RUNNER_SERVER=127.0.0.1:3456

newest() { xcrun simctl list devices available -j | jq -r --arg n "$1" '[.devices | to_entries[] | select(.key | test("iOS")) | .value[] | select(.name | test($n))] | last | .udid'; }
phone=$(newest '^iPhone [0-9]+( Pro)?$')
pad=$(newest '^iPad (Air|Pro)')
# (a simulator that never gets going is given up, not waited for: macOS has no timeout command. Minutes first; an Intel Mac may take twice as long)
slow=1; [ "$(uname -m)" = x86_64 ] && slow=2
x() { local most=$(($1 * 60 * slow)); shift; perl -e 'alarm shift; exec @ARGV' "$most" xcodebuild "$@" -project DadCAD.xcodeproj -scheme DadCAD -derivedDataPath build CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO MARKETING_VERSION="$V" 2>&1; }
# (signed for this Mac alone: an app that isn't signed at all gets nothing kept in the keychain)
said='error:|Test Case|TIMES:|Executed|BUILD FAILED|TEST .*(SUCCEEDED|FAILED)'

if ! x 30 build-for-testing -destination "id=$phone" > "$out/build.log"; then grep -E "error:|FAILED" -A3 "$out/build.log" | head -60; exit 1; fi

bad=0
# what it's called, the device, and what to run; once more if it didn't go well (a simulator that's just started is slow)
try() {
  local name=$1 id=$2 n ok=1; shift 2
  for n in 1 2; do
    x 20 test-without-building -destination "id=$id" -resultBundlePath "$out/$name-$n.xcresult" "$@" > "$out/$name-$n.log"; ok=$?
    grep -E "$said" "$out/$name-$n.log"
    mkdir -p "$out/$name-$n"
    xcrun xcresulttool export attachments --path "$out/$name-$n.xcresult" --output-path "$out/$name-$n" > /dev/null 2>&1
    if [ -f "$out/$name-$n/manifest.json" ]; then
      jq -r '.[].attachments[] | [.exportedFileName, .suggestedHumanReadableName] | @tsv' "$out/$name-$n/manifest.json" |
        while IFS=$'\t' read -r file words; do mv "$out/$name-$n/$file" "$out/$name-$n/${words%%_*}.png" 2>/dev/null; done
    fi
    if [ "$ok" = 0 ]; then break; fi
    if [ "$n" = 1 ]; then echo "== once more ($name ended with $ok)"; xcrun simctl shutdown all || true; fi
  done
  if [ "$ok" != 0 ]; then bad=1; fi
}
try inside "$phone" -only-testing:DadCADTests
try iphone "$phone" -only-testing:DadCADUITests
try ipad "$pad" -only-testing:DadCADUITests

if curl -sf -u dad:cad http://127.0.0.1:3456/api/projects | grep -q '"name"'; then echo "a part reached the server"; else echo "error: no part reached the server"; bad=1; fi
exit $bad
