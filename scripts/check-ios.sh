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

# Firebase needs Xcode 26.2 or later, and so does Apple for new uploads.
XCODE=$(xcodebuild -version 2>/dev/null | awk 'NR==1 {print $2}' || true)
[[ "$(printf '26.2\n%s\n' "${XCODE:-0}" | sort -V | head -1)" == 26.2 ]] || { echo "Update Xcode to 26.2 or later. This Mac has ${XCODE:-none}."; exit 1; }

command -v xcodegen >/dev/null || brew install xcodegen
xcodegen generate --quiet

# The newest iPhone simulator this Mac has.
DEVICE=$(xcrun simctl list devices available --json | python3 -c '
import json, re, sys
found = []
for runtime, devices in json.load(sys.stdin)["devices"].items():
    version = re.search(r"iOS-(\d+)-(\d+)", runtime)
    if not version or int(version[1]) < 18: continue
    for d in devices:
        model = re.fullmatch(r"iPhone (\d+)( Pro)?", d["name"])
        if model: found.append((int(version[1]), int(version[2]), int(model[1]), d["udid"]))
if not found: sys.exit("No iPhone simulator with iOS 18 or later. Add one in Xcode > Settings > Components.")
print(max(found)[3])')

COMMON=(-project WeShouldCatchUp.xcodeproj -scheme WeShouldCatchUp -destination "id=$DEVICE"
        -derivedDataPath build/derived -clonedSourcePackagesDirPath build/packages
        CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO)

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
