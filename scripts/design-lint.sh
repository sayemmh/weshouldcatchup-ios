#!/usr/bin/env bash
# Design-system lint: greps Views/ for patterns that bypass the tokens in
# Theme.swift. Advisory (exit 0 unless --strict). Wire into Xcode as a Run
# Script phase or run manually: bash scripts/design-lint.sh
#
# Rules (see Theme.swift header):
#   - No raw font sizes:        .fraunces(<n>) / .inter(<n>)   → Typography.*
#   - No .cornerRadius(:        use clipShape + Radius.*
#   - No raw white/red/black:   use Palette.*
#   - No deprecated namespace:  Constants.Colors.* → Palette.*

set -euo pipefail

VIEWS_DIR="$(cd "$(dirname "$0")/.." && pwd)/WeShouldCatchUp/Views"
STRICT=${1:-}
violations=0

check() {
  local pattern="$1" message="$2"
  local hits
  hits=$(grep -rnE "$pattern" "$VIEWS_DIR" --include="*.swift" || true)
  if [[ -n "$hits" ]]; then
    while IFS= read -r line; do
      echo "warning: [design-lint] $message → $line"
      violations=$((violations + 1))
    done <<< "$hits"
  fi
}

check '\.fraunces\([0-9]' "raw Fraunces size; use Typography.*"
check '\.inter\([0-9]'    "raw Inter size; use Typography.*"
check '\.cornerRadius\('  "use clipShape(RoundedRectangle(cornerRadius: Radius.*, style: .continuous))"
check 'Color\.white|Color\.red|Color\.black|foregroundColor\(\.red\)|foregroundColor\(\.white\)|foregroundColor\(\.black\)' "raw color; use Palette.*"
check 'Constants\.Colors\.' "deprecated namespace; use Palette.*"

echo "design-lint: $violations violation(s) in Views/"
if [[ "$STRICT" == "--strict" && $violations -gt 0 ]]; then
  exit 1
fi
exit 0
