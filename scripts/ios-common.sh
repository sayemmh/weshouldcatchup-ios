# shellcheck shell=bash
# Used by check-ios.sh and run-ios.sh, from the top folder. Checks Xcode, makes the Xcode project
# and picks a simulator: sets DEVICE and COMMON.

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

# shellcheck disable=SC2034 # The scripts that read this file use it.
COMMON=(-project WeShouldCatchUp.xcodeproj -scheme WeShouldCatchUp -destination "id=$DEVICE"
        -derivedDataPath build/derived -clonedSourcePackagesDirPath build/packages
        CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO)
