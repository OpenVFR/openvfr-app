#!/usr/bin/env bash
# Starts the app on the connected emulator or device and fails when it crashes or the map never loads.
#
#   crash-check.sh <apk> <out-dir>
#
# The APK must be built with EXPO_PUBLIC_CRASH_CHECK=1 (src/utils/crashCheck.ts): "it did not crash" says nothing while a login or
# "update required" screen is in front, so the app itself reports that the map style loaded and the app stayed up after it.
# It then goes to dense places at zooms on both sides of the layers' limits, opens a very long route, and starts once more with the data
# and that route already there (a stored route that crashes the app does so at every start).
# Used by .github/workflows/crash-check.yml. ANDROID_SERIAL picks the device.
set -euo pipefail

apk="$1" out="$2"
pkg=org.openvfr.app
healthy_timeout="${HEALTHY_TIMEOUT:-180}" settle="${SETTLE:-10}"
# lat,lng,zoom: wind farms, a city, an airport, high mountains, open sea next to a coast, a whole country
# shellcheck disable=SC2054  # the commas are inside the elements
places=(51.45,8.75,8.4 51.45,8.75,10 51.45,8.75,11 53.6,7.44,12.5 52.5,13.4,10 52.366,13.503,14.2 52.366,13.503,16.5 47.26,11.35,11 59.65,17.95,12 57.7,11.6,9 60,15,5)
mkdir -p "$out"

summary() { echo "$1"; [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "$1" >> "$GITHUB_STEP_SUMMARY"; }
crash_log() {
  # the crash buffer: Java exceptions and native signals. ANRs are in the events buffer.
  adb logcat -d -b crash 2>/dev/null | grep -E 'AndroidRuntime|F DEBUG|libc' || true
  adb logcat -d -b events 2>/dev/null | grep -E "am_anr.*$pkg|am_crash.*$pkg" || true
}
app_log() { adb logcat -d -s ReactNativeJS 2>/dev/null | grep -F '[crash-check]' || true; }
pid() { adb shell pidof "$pkg" 2>/dev/null | tr -d '\r' || true; }
fail() {
  adb exec-out screencap -p > "$out/failed.png" || true
  crash_log > "$out/crash.txt"
  echo "::error::crash check: $1"
  summary "### Crash check failed"
  summary "$1"
  summary '```'; summary "$( { app_log; cut -c1-220 "$out/crash.txt"; } | head -40)"; summary '```'
  exit 1
}
# Runs a command; when it fails, so does the check, with what was being done and what the command said (on one
# line: an annotation shows only the first).
must() {   # $1 = what, rest = the command
  local what="$1" said; shift
  said="$("$@" 2>&1)" || fail "could not $what: $(tail -n 3 <<< "$said" | tr '\r\n' '  ' | cut -c1-400)"
}
check() {   # $1 = what was being done, $2 = the process it must still be
  local log; log="$(app_log)"
  case "$log" in *'render error'*) fail "the app showed its error screen $1" ;; esac
  [ "$(pid)" = "$2" ] || fail "the app crashed $1"
  case "$(crash_log)" in *am_anr*) fail "the app stopped responding $1" ;; esac
}
start() {   # $1 = which start
  adb logcat -c -b all 2>/dev/null || must "clear the log" adb logcat -c
  must "stop the app" adb shell am force-stop "$pkg"
  must "launch the app at the $1 start" adb shell monkey -p "$pkg" -c android.intent.category.LAUNCHER 1
  local i p=""
  for i in $(seq "$healthy_timeout"); do
    sleep 1
    case "$(app_log)" in *'map healthy'*) running="$(pid)"; check "at the $1 start" "$running"; [ -n "$running" ] || fail "the app crashed at the $1 start"; return ;; esac
    [ -n "$p" ] || p="$(pid)"
    # it was there and is gone (or is another process now): crashed
    if [ -n "$p" ]; then check "at the $1 start" "$p"; fi
  done
  fail "the map did not load within ${healthy_timeout} s at the $1 start"
}

# The chart of the long route is there (the app says so), and the app is still up after it was drawn with its terrain and symbols.
profile() {   # $1 = when
  local i line
  for i in $(seq 60); do
    check "with a long route $1" "$running"
    line="$(app_log | grep -F 'profile shown' | tail -n 1 || true)"
    if [ -n "$line" ]; then
      sleep "$((settle * 2))"
      check "with a long route $1" "$running"
      adb exec-out screencap -p > "$out/route-${1// /-}.png" || true
      echo "long route $1: ${line#*profile shown: }"
      return
    fi
    sleep 1
  done
  fail "the profile of the long route did not show within 60 s $1"
}

for i in $(seq 60); do
  # not `| grep -q`: it stops reading at the first match, and with pipefail the cut-off adb then counts as a failure
  net="$(adb shell dumpsys connectivity | grep -c 'Capabilities:.*INTERNET.*VALIDATED' || true)"
  if [ "${net:-0}" -gt 0 ]; then break; fi
  if [ "$i" = 60 ]; then fail "the emulator has no internet connection"; fi
  sleep 2
done
must "change a system setting" adb shell settings put global hide_error_dialogs 1
adb uninstall "$pkg" >/dev/null 2>&1 || true
must "install the app" adb install -g "$apk"

running=""
start first
n=0
for place in "${places[@]}"; do
  IFS=, read -r lat lng zoom <<< "$place"
  must "open the map at $lat,$lng zoom $zoom" adb shell "am start -a android.intent.action.VIEW -d 'openvfr://map?c=$lat,$lng&z=$zoom' $pkg"
  sleep "$settle"
  n=$((n + 1))
  adb exec-out screencap -p > "$out/$(printf %02d "$n")-z$zoom.png" || true
  check "at $lat,$lng zoom $zoom" "$running"
done
must "open the long route" adb shell "am start -a android.intent.action.VIEW -d 'openvfr://map?crash-check=route' $pkg"
profile "after opening it"
start second
profile "at the second start"
summary "### Crash check passed"
summary "Two starts with the map loaded, and ${#places[@]} places in between, and a very long route, without a crash."
