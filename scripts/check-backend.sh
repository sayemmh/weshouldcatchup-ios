#!/usr/bin/env bash
# Every check the server has to pass. Needs Node 22, Python 3 and Java 21 (for the pretend database).
set -euo pipefail
cd "$(dirname "$0")/../backend"

[[ "${1:-}" == "--no-install" ]] || npm ci --no-audit --no-fund
npm run lint
npm run build
npm run typecheck
npm test
(cd ../test-friend && python3 -m unittest)
npm audit --omit=dev --audit-level=high
