#!/usr/bin/env bash
# For a Mac that has never seen this project: installs the tools, downloads the website next to
# this folder, gets Xcode ready and opens the app in the simulator.
# Safe to run again: anything already there is skipped.
set -euo pipefail
cd "$(dirname "$0")/.."

XCODE_APP=${XCODE_APP:-/Applications/Xcode.app}
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "1. Tools"
command -v brew >/dev/null || { echo "Install Homebrew first: https://brew.sh"; exit 1; }
NODE=$(node -v 2>/dev/null | tr -d v || true)
# The website's tools need this version.
if [[ "$(printf '22.19.0\n%s\n' "${NODE:-0}" | sort -V | head -1)" != 22.19.0 ]]; then
  if brew list node >/dev/null 2>&1; then brew upgrade node; else brew install node; fi
fi
command -v gh >/dev/null || brew install gh
command -v xcodegen >/dev/null || brew install xcodegen
command -v gcloud >/dev/null || brew install --cask gcloud-cli
echo "Ready."

say "2. The website"
[[ -d ../weshouldcatchup ]] || gh repo clone sayemmh/weshouldcatchup ../weshouldcatchup
[[ -d ../weshouldcatchup/node_modules ]] || (cd ../weshouldcatchup && npm ci --no-audit --no-fund)
echo "It's in $(cd ../weshouldcatchup && pwd)"

say "3. Xcode"
if [[ ! -d "$XCODE_APP" ]]; then
  echo "Xcode isn't installed yet. Get it from the App Store, then run this again:"
  echo "  ./scripts/new-mac.sh"
  open "macappstore://apps.apple.com/app/id497799835" || true
  exit 0
fi
if [[ "$(xcode-select -p 2>/dev/null)" != "$XCODE_APP"/* ]]; then
  echo "Your Mac's password is needed to start using Xcode."
  sudo xcode-select -s "$XCODE_APP"
fi
if ! xcodebuild -checkFirstLaunchStatus >/dev/null 2>&1; then
  echo "This accepts Apple's Xcode licence and finishes installing it."
  sudo xcodebuild -license accept
  sudo xcodebuild -runFirstLaunch
fi
SIMULATORS=$(xcrun simctl list runtimes)
if [[ "$SIMULATORS" != *"iOS "* ]]; then
  echo "Downloading the iPhone simulator. It's several gigabytes."
  xcodebuild -downloadPlatform iOS
fi
echo "Ready."

say "4. The app"
./scripts/run-ios.sh
