#!/usr/bin/env bash
# Prints go=true if this push raised the build number. BEFORE is the commit the branch was on; it is
# empty when somebody started the job by hand, and zeros when the branch is new.
set -euo pipefail
cd "$(dirname "$0")/.."

number() { git show "$1:project.yml" 2>/dev/null | sed -n 's/^ *CURRENT_PROJECT_VERSION: *\([0-9]*\).*/\1/p' | head -1; }

[[ -n "${BEFORE:-}" ]] || { echo go=true; exit 0; }
git cat-file -e "$BEFORE^{commit}" 2>/dev/null || BEFORE=origin/main
OLD=$(number "$BEFORE" || true)
NEW=$(number HEAD)
echo "Build number: ${OLD:-none} before, $NEW now" >&2
if ((NEW > ${OLD:-0})); then echo go=true; else echo go=false; fi
