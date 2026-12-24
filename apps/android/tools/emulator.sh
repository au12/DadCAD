#!/usr/bin/env bash
# Puts DadCAD on the emulator that's running (or a phone that's plugged in) and uses it, touch by touch: see RunsTest.kt.
# The screens first: npm ci && npm run build. A server with a password is started here for it to connect to; from an emulator this machine is
# 10.0.2.2, from a phone its own address (SERVER=192.168.1.20:3456). A picture of each step ends up in shots/android.
set -uo pipefail; cd "$(dirname "$0")/../../.."
P=com.au12.dadcad.debug; SERVER=${SERVER:-10.0.2.2:3456}; D=$(mktemp -d); OUT=shots/android; mkdir -p "$OUT"
BASIC_AUTH_USER=dad BASIC_AUTH_PASS=cad PORT=${SERVER##*:} DATA_DIR="$D" node server/server.mjs > "$OUT/server.log" 2>&1 & SRV=$!
trap 'kill $SRV' EXIT
(cd apps/android && gradle --no-daemon -q :app:assembleDebug :app:assembleDebugAndroidTest) || exit 1
adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk && adb install -r apps/android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk || exit 1
adb shell settings put secure show_ime_with_hard_keyboard 1
# (an emulator is slow to begin with, and then puts "Pixel Launcher isn't responding" over everything, where it catches the touches)
adb shell settings put global hide_error_dialogs 1
run() { adb shell am instrument -w -e server "$SERVER" $P.test/androidx.test.runner.AndroidJUnitRunner | tee "$OUT/said.txt"; grep -q "^OK (" "$OUT/said.txt"; }
run; ok=$?
# (once more if it didn't: an emulator that's just started is slow, and now and then puts a box of its own in the way)
if [ $ok != 0 ]; then adb logcat -d -t 400 > "$OUT/logcat-1.txt"; adb pull "/sdcard/Android/data/$P/files/." "$OUT/first-try" > /dev/null; echo "== once more"; run; ok=$?; fi
adb logcat -d -t 4000 > "$OUT/logcat.txt"; adb pull "/sdcard/Android/data/$P/files/." "$OUT" > /dev/null
exit $ok
