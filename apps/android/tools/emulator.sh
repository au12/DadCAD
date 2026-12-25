#!/usr/bin/env bash
# Puts DadCAD on the emulator that's running (or a phone that's plugged in) and uses it, touch by touch: see RunsTest.kt.
# The screens first: npm ci && npm run build. A server with a password is started here for it to connect to; from an emulator this machine is
# 10.0.2.2, from a phone its own address (SERVER=192.168.1.20:3456). A picture of each step ends up in shots/android.
set -uo pipefail; cd "$(dirname "$0")/../../.." || exit 1
P=com.au12.dadcad.debug; SERVER=${SERVER:-10.0.2.2:3456}; D=$(mktemp -d); OUT=shots/android; mkdir -p "$OUT"
BASIC_AUTH_USER=dad BASIC_AUTH_PASS=cad PORT=${SERVER##*:} DATA_DIR="$D" node server/server.mjs > "$OUT/server.log" 2>&1 & SRV=$!
trap 'kill $SRV' EXIT
# (an emulator can go down half-way, and adb then waits for it for ever)
dev() { timeout "${T:-90}" adb "$@"; }
# (an emulator is slow to begin with, more so while the app is built beside it, and then puts "Pixel Launcher isn't responding" over
#  everything, where it catches the touches. The setting is only looked at when something about the screen changes, so something does)
dev shell settings put global hide_error_dialogs 1; dev shell cmd uimode night yes > /dev/null; sleep 2; dev shell cmd uimode night no > /dev/null
(cd apps/android && gradle --no-daemon -q :app:assembleDebug :app:assembleDebugAndroidTest) || exit 1
T=300 dev install -r apps/android/app/build/outputs/apk/debug/app-debug.apk && T=300 dev install -r apps/android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk || exit 1
dev shell settings put secure show_ime_with_hard_keyboard 1
# (a box that came up before that goes with what it's about)
dev shell am force-stop com.google.android.apps.nexuslauncher; sleep 5
echo "draws with: $(dev shell dumpsys SurfaceFlinger | grep -m1 GLES)"
run() { T=900 dev shell am instrument -w -e server "$SERVER" $P.test/androidx.test.runner.AndroidJUnitRunner | tee "$OUT/said.txt"; grep -q "^OK (" "$OUT/said.txt"; }
there() { T=20 dev shell true > /dev/null 2>&1 || { echo "error: the emulator itself went down"; return 1; }; }
run; ok=$?
# (once more if it didn't go well: one that's just started is slow)
if [ $ok != 0 ] && there; then dev logcat -d -t 4000 > "$OUT/logcat-1.txt"; dev pull "/sdcard/Android/data/$P/files/." "$OUT/first-try" > /dev/null; echo "== once more"; run; ok=$?; fi
if there; then dev logcat -d -t 4000 > "$OUT/logcat.txt"; dev pull "/sdcard/Android/data/$P/files/." "$OUT" > /dev/null; else ok=1; fi
exit $ok
