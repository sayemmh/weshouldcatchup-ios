#!/usr/bin/env bash
# Puts the test friend's voice live, if it changed. It costs nothing while nobody is calling it.
#
#   PROJECT=<google cloud project id> ./scripts/deploy-test-friend.sh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PROJECT:?Set PROJECT to the Google Cloud project id}"
REGION=us-east1
SERVICE=wscu-test-friend
IMAGE="$REGION-docker.pkg.dev/$PROJECT/wscu/test-friend:$(git rev-parse HEAD:test-friend)"
run() { gcloud run "$@" --project "$PROJECT" --region "$REGION" --quiet; }

LIVE=$(run services describe "$SERVICE" --format='value(spec.template.spec.containers[0].image)' 2>/dev/null || true)
[[ "$LIVE" == "$IMAGE" ]] && { echo "The test friend hasn't changed."; exit 0; }

gcloud auth configure-docker "$REGION-docker.pkg.dev" --quiet
docker build --platform linux/amd64 -t "$IMAGE" test-friend # Also runs its tests.
docker push "$IMAGE"

# Only our own server may call it, and its account can't do anything, because it runs code from
# another company. A call lasts at most about four minutes.
run deploy "$SERVICE" --image "$IMAGE" --no-allow-unauthenticated \
  --service-account "wscu-test-friend@$PROJECT.iam.gserviceaccount.com" \
  --execution-environment gen2 --min-instances 0 --max-instances 1 --concurrency 4 \
  --cpu 1 --memory 1Gi --timeout 300
echo "The test friend is live."
