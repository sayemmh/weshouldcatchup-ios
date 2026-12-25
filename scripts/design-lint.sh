#!/usr/bin/env bash
# Keeps screens on the design system (Shared/Palette.swift, Design/Parts.swift).
# Exits 1 if anything slips past it.
set -euo pipefail
cd "$(dirname "$0")/.."

FOUND=0
check() {
  local hits
  hits=$(grep -rnE "$1" WeShouldCatchUp/Screens --include='*.swift' || true)
  [[ -z "$hits" ]] || { echo "$2"; echo "$hits" | sed 's/^/  /'; FOUND=1; }
}
check 'Color\((hex|red)|Color\.(red|black|white|blue|green|orange)|foregroundColor' "Use a colour from Palette:"
check '\.font\(\.(title|body|headline|caption|largeTitle)' "Use .type(...) for text:"
check '\.cornerRadius\(' "Use .background(_, in: .capsule or .rect(cornerRadius:)):"
[[ $FOUND -eq 0 ]] && echo "Screens follow the design system."
exit $FOUND
