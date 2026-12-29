#!/usr/bin/env bash
# Builds the app and sends it to TestFlight. Usually runs on GitHub's Macs (see ci/testflight.yml),
# signed in with a key from App Store Connect. On your own Mac it uses the account in Xcode instead.
#
#   ./scripts/upload-testflight.sh          # build and send
#   ./scripts/upload-testflight.sh --dry    # build and check, send nothing
set -euo pipefail
cd "$(dirname "$0")/.."

ARCHIVE=build/WeShouldCatchUp.xcarchive
APP=$ARCHIVE/Products/Applications/WeShouldCatchUp.app
PERMISSIONS=WeShouldCatchUp/WeShouldCatchUp.entitlements

# Firebase needs Xcode 26.2 or later, and so does Apple for new uploads.
XCODE=$(xcodebuild -version 2>/dev/null | awk 'NR==1 {print $2}' || true)
[[ "$(printf '26.2\n%s\n' "${XCODE:-0}" | sort -V | head -1)" == 26.2 ]] || { echo "Update Xcode to 26.2 or later. This Mac has ${XCODE:-none}."; exit 1; }

PRIVATE=$(mktemp -d)
trap 'rm -rf "$PRIVATE"' EXIT
SIGN_IN=()
if [[ -n "${APP_STORE_KEY:-}" ]]; then
  printf '%s\n' "$APP_STORE_KEY" > "$PRIVATE/key.p8"
  SIGN_IN=(-authenticationKeyPath "$PRIVATE/key.p8" -authenticationKeyID "$APP_STORE_KEY_ID" -authenticationKeyIssuerID "$APP_STORE_ISSUER_ID")
elif [[ "${CI:-}" == true ]]; then
  echo "There is no App Store Connect key yet. Run ./scripts/setup-automation.sh again to add it."; exit 1
fi

# Without this file the app can't sign anyone in. It has to be there before the project is made.
FIREBASE=WeShouldCatchUp/GoogleService-Info.plist
[[ -z "${GOOGLE_SERVICE_INFO:-}" ]] || printf '%s' "$GOOGLE_SERVICE_INFO" | base64 -d > "$FIREBASE"
[[ -s "$FIREBASE" ]] || { echo "Missing $FIREBASE (Firebase console > Project settings > iOS app)."; exit 1; }

command -v xcodegen >/dev/null || brew install xcodegen
xcodegen generate --quiet
mkdir -p build
rm -rf "$ARCHIVE" build/export build/look

run() { # Shows only what matters, and keeps the rest in build/<name>.log.
  local name=$1; shift
  "$@" > "build/$name.log" 2>&1 && return
  echo "Failed at: $name"
  if grep -q "PLA Update available" "build/$name.log"; then
    echo "Apple has a new agreement waiting. The account holder has to accept it at https://developer.apple.com/account"
    exit 1
  fi
  grep -E "error:|error |Error" "build/$name.log" | sort -u | head -40 || true
  tail -20 "build/$name.log"
  exit 1
}

echo "Building."
# Not signed yet: signing here would need a registered iPhone and a new certificate on every fresh Mac.
run archive xcodebuild archive -project WeShouldCatchUp.xcodeproj -scheme WeShouldCatchUp -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$ARCHIVE" -clonedSourcePackagesDirPath build/packages \
  CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO

# Apple's signature keeps the permissions the app already claims, so write them in first.
for part in "$APP"/Frameworks/* "$APP"/PlugIns/*; do
  [[ ! -e "$part" ]] || codesign --force --sign - "$part"
done
codesign --force --sign - --entitlements "$PERMISSIONS" "$APP"

echo "Signing."
sed 's|<string>upload</string>|<string>export</string>|' scripts/ExportOptions.plist > "$PRIVATE/look.plist"
run sign xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath build/export \
  -exportOptionsPlist "$PRIVATE/look.plist" -allowProvisioningUpdates ${SIGN_IN[@]+"${SIGN_IN[@]}"}

# An app without these installs fine, and then never gets a notification or opens an invite.
unzip -q build/export/*.ipa -d build/look
SIGNED=$(codesign -d --entitlements - --xml build/look/Payload/WeShouldCatchUp.app 2>/dev/null)
for permission in aps-environment com.apple.developer.usernotifications.time-sensitive applinks:weshouldcatchup.app; do
  [[ "$SIGNED" == *"$permission"* ]] || { echo "The signed app has lost a permission: $permission"; exit 1; }
done
[[ -f build/look/Payload/WeShouldCatchUp.app/GoogleService-Info.plist ]] || { echo "The Firebase file isn't in the app."; exit 1; }
echo "Signed, with every permission it needs."
[[ "${1:-}" != --dry ]] || exit 0

echo "Sending."
run send xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath build/export-sent \
  -exportOptionsPlist scripts/ExportOptions.plist -allowProvisioningUpdates ${SIGN_IN[@]+"${SIGN_IN[@]}"}
echo "Sent. It shows up in TestFlight in 5 to 15 minutes."
