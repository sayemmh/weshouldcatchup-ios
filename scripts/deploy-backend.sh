#!/usr/bin/env bash
# Builds the server, starts it without sending it any users, checks it answers, then switches
# over. If the check fails, the old version simply keeps running.
#
#   PROJECT=<google cloud project id> ./scripts/deploy-backend.sh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${PROJECT:?Set PROJECT to the Google Cloud project id}"
REGION=us-east1
SERVICE=weshouldcatchup-api
TAG="${GITHUB_SHA:-$(git rev-parse HEAD)}"
IMAGE="$REGION-docker.pkg.dev/$PROJECT/wscu/backend:$TAG"
run() { gcloud run "$@" --project "$PROJECT" --region "$REGION" --quiet; }

gcloud auth configure-docker "$REGION-docker.pkg.dev" --quiet
docker build --platform linux/amd64 -t "$IMAGE" backend
docker push "$IMAGE"

# The database rules go first: they only ever close doors.
(cd backend && npx --yes firebase-tools@15 deploy --only firestore --project "$PROJECT" --non-interactive)

PREVIOUS=$(run services describe "$SERVICE" --format='value(status.traffic[0].revisionName)')
echo "Live now: $PREVIOUS"

# Reports of abuse are emailed to the address saved here by setup-automation.sh.
SECRETS=PHONE_HASH_KEY=wscu-phone-hash-key:latest
if gcloud secrets describe wscu-owner-email --project "$PROJECT" >/dev/null 2>&1; then
  SECRETS+=,OWNER_EMAIL=wscu-owner-email:latest
fi

# The test friend, if its voice is live (see deploy-test-friend.sh).
VARIABLES=()
FRIEND=$(run services describe wscu-test-friend --format='value(status.url)' 2>/dev/null || true)
if [[ -n "$FRIEND" ]] && gcloud secrets describe wscu-test-friend-link --project "$PROJECT" >/dev/null 2>&1; then
  SECRETS+=,TEST_FRIEND_LINK=wscu-test-friend-link:latest
  VARIABLES=(--update-env-vars "TEST_FRIEND_URL=$FRIEND")
fi

# One copy always running with its processor on: it sends the next offer every 15 seconds.
run deploy "$SERVICE" --image "$IMAGE" --no-traffic --tag candidate \
  --min-instances 1 --max-instances 3 --no-cpu-throttling \
  --update-secrets "$SECRETS" ${VARIABLES[@]+"${VARIABLES[@]}"}

CANDIDATE=$(run services describe "$SERVICE" --format=json | python3 -c '
import json, sys
print(next(t["url"] for t in json.load(sys.stdin)["status"]["traffic"] if t.get("tag") == "candidate"))')

for attempt in 1 2 3 4 5 6; do
  [[ "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$CANDIDATE/health")" == 200 ]] && break
  [[ $attempt == 6 ]] && { echo "The new version doesn't answer. Nothing was switched."; exit 1; }
  sleep 5
done
# A locked door has to be locked.
[[ "$(curl -s -o /dev/null -w '%{http_code}' -m 10 "$CANDIDATE/me")" == 401 ]] || { echo "Signed-out requests aren't refused. Nothing was switched."; exit 1; }

run services update-traffic "$SERVICE" --to-latest
echo "Live. To go back: gcloud run services update-traffic $SERVICE --region $REGION --project $PROJECT --to-revisions $PREVIOUS=100"
