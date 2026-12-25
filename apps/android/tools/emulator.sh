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
(cd apps/android && gradle --no-daemon -q :app:assembleDebug :app:assembleDebugAndroidTest :app:assembleRelease) || exit 1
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

# The one people get is squeezed (code and pictures that nothing seems to use are left out), and what's tested above isn't. So that one is installed
# and used as well, by what's on the screen: it starts, knows it's an app, builds a part, and hands a file to the share sheet.
Q=com.au12.dadcad
on() { dev shell uiautomator dump /sdcard/on.xml > /dev/null 2>&1; dev shell cat /sdcard/on.xml 2>/dev/null | sed 's/></>\n</g'; }
see() { local k; for k in $(seq 1 "${2:-20}"); do on | grep -qE "(text|content-desc)=\"[^\"]*$1" && return 0; sleep 2; done; echo "error: the released app doesn't show “$1”"; return 1; }
# (a finger on what says this; further down the page than the screen shows, it's scrolled to first)
tap() {
  local what=$1 k b; for k in $(seq 1 12); do
    b=$(on | grep -E "(text|content-desc)=\"$what" | head -1 | sed -E 's/.*bounds="\[([0-9]+),([0-9]+)\]\[([0-9]+),([0-9]+)\]".*/\1 \2 \3 \4/')
    if [ -n "$b" ]; then
      set -- $b; if [ $(($4 - $2)) -gt 80 ] && [ "$4" -le $((TALL * 985 / 1000)) ]; then dev shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2)); sleep 2; return 0; fi
      dev shell input swipe 500 $((TALL * 75 / 100)) 500 $((TALL * 50 / 100)) 300
    fi; sleep 2
  done; echo "error: the released app has nothing to tap that says “$what”"; return 1
}
look() { dev exec-out screencap -p > "$OUT/$1.png"; }
released() {
  T=300 dev install -r apps/android/app/build/outputs/apk/release/app-release.apk > /dev/null || return 1
  TALL=$(dev shell wm size | tail -1 | grep -oE '[0-9]+' | tail -1); dev logcat -c; dev shell am start -W -n $Q/.MainActivity | grep -E "Status|TotalTime"
  see "Make Sketch" 45 && look 21-released && tap "Settings" && see "Server" && tap "About" && tap "Check everything" && see "Builds a part right" 45 && look 22-released-checked && tap "Make a report" || return 1
  local k; for k in $(seq 1 15); do dev shell dumpsys window | grep mCurrentFocus | grep -qiE "chooser|resolver" && { look 23-released-shares; echo "the released app starts, builds a part and shares a file"; return 0; }; sleep 2; done
  echo "error: the released app's report didn't reach the share sheet"; return 1
}
if there; then released || { look 24-released-wrong; dev logcat -d -t 2000 > "$OUT/logcat-released.txt"; ok=1; }; fi
exit $ok
