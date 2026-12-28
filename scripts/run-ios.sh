#!/usr/bin/env bash
# Builds the app and opens it in the simulator, with a pretend server and pretend friends.
# Needs a Mac with Xcode. Needs no account.
#
#   ./scripts/run-ios.sh                      # from the first screen
#   ./scripts/run-ios.sh -demoScreen home     # or start at intro, name, home, empty or offer
set -euo pipefail
cd "$(dirname "$0")/.."

echo "Building. The first time takes several minutes."
source scripts/ios-common.sh
LOG=build/run.log
mkdir -p build
if ! xcodebuild build "${COMMON[@]}" > "$LOG" 2>&1; then
  echo; echo "It didn't build. Paste this to Claude:"; echo
  grep -E "error:" "$LOG" | sort -u | head -40 || true
  # Some failures, such as a download that stopped, have no line that says "error:".
  tail -15 "$LOG"
  exit 1
fi

xcrun simctl bootstatus "$DEVICE" -b > /dev/null
open -a Simulator --args -CurrentDeviceUDID "$DEVICE"
xcrun simctl install "$DEVICE" build/derived/Build/Products/Debug-iphonesimulator/WeShouldCatchUp.app
xcrun simctl launch --terminate-running-process "$DEVICE" com.sayem.WeShouldCatchUp -demo "$@" > /dev/null
echo "It's open in the simulator."
