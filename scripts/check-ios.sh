#!/usr/bin/env bash
# Builds the app, walks every screen in the simulator and saves the pictures.
# Needs a Mac with Xcode. Needs no account, Firebase file or network beyond package downloads.
#
#   ./scripts/check-ios.sh            # everything
#   ./scripts/check-ios.sh --build    # only check that it compiles
set -euo pipefail
cd "$(dirname "$0")/.."

OUT="$PWD/build/check"
rm -rf "$OUT" && mkdir -p "$OUT"

source scripts/ios-common.sh

explain() {
  echo; echo "== Errors =="
  grep -E "error:|Testing failed|XCTAssert|Never saw|No button" "$1" | sort -u | head -60 || true
  exit 1
}

swift test --package-path WSCUCore > "$OUT/core.log" 2>&1 || explain "$OUT/core.log"
echo "App logic tests passed."

xcodebuild build-for-testing "${COMMON[@]}" > "$OUT/build.log" 2>&1 || explain "$OUT/build.log"
echo "Build passed."
[[ "${1:-}" == "--build" ]] && exit 0

# A simulator that has just started can take over a minute to open its first app, and the tests would
# count that as a failure. So open it once first.
xcrun simctl bootstatus "$DEVICE" -b >/dev/null
xcrun simctl install "$DEVICE" build/derived/Build/Products/Debug-iphonesimulator/WeShouldCatchUp.app
xcrun simctl launch "$DEVICE" com.sayem.WeShouldCatchUp -demo >/dev/null || true
sleep 5
xcrun simctl terminate "$DEVICE" com.sayem.WeShouldCatchUp >/dev/null 2>&1 || true

STATUS=0
xcodebuild test-without-building "${COMMON[@]}" -resultBundlePath "$OUT/result.xcresult" > "$OUT/test.log" 2>&1 || STATUS=$?

# Pictures, named by screen.
xcrun xcresulttool export attachments --path "$OUT/result.xcresult" --output-path "$OUT/raw" >/dev/null 2>&1 || true
if [[ -f "$OUT/raw/manifest.json" ]]; then
  mkdir -p "$OUT/screens"
  python3 - "$OUT" <<'PY'
import json, os, re, shutil, sys
out = sys.argv[1]
for test in json.load(open(f"{out}/raw/manifest.json")):
    for a in test.get("attachments", []):
        name = re.sub(r"_\d+_[0-9A-F-]{36}(?=\.\w+$)", "", a.get("suggestedHumanReadableName", a["exportedFileName"]))
        if re.match(r"\d\d ", name): shutil.copy(f"{out}/raw/{a['exportedFileName']}", f"{out}/screens/{name}")
print("Pictures saved:", len(os.listdir(f"{out}/screens")))
PY
  rm -rf "$OUT/raw"
fi
[[ $STATUS -eq 0 ]] || explain "$OUT/test.log"
echo "Every screen test passed. Pictures: build/check/screens"
