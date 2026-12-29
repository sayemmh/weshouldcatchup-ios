#!/usr/bin/env bash
# Run once, signed in as yourself. Easiest in the browser, where nothing needs installing:
# https://shell.cloud.google.com. A Mac works too. Turns on:
#   - tests on every change, with pictures of every screen, on GitHub's Macs
#   - sending the app to TestFlight from GitHub, once it also has a key from App Store Connect
#   - putting the server live when a change to it lands on main
# Safe to run again: anything already done is skipped. Creates no key files.
set -euo pipefail
cd "$(dirname "$0")/.."

BRANCH=claude/exciting-johnson-1li7ih
PROJECT_NUMBER=395053466295
REGION=us-east1
SERVICE=weshouldcatchup-api
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

say "1. Checking tools"
if ! command -v gh >/dev/null && [[ "${CLOUD_SHELL:-}" == true ]]; then
  mkdir -p ~/.cloudshell && touch ~/.cloudshell/no-apt-get-warning
  sudo apt-get update -qq && sudo apt-get install -y -qq gh >/dev/null
fi
for tool in gcloud gh git; do
  command -v $tool >/dev/null || { echo "Install $tool first: brew install $([[ $tool == gcloud ]] && echo '--cask gcloud-cli' || echo $tool)"; exit 1; }
done
gcloud auth print-access-token >/dev/null 2>&1 || gcloud auth login
gh auth status >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web --scopes workflow
gh auth setup-git
# GitHub asks for this separately before anyone may add automation.
SCOPES=$(gh api -i user 2>/dev/null | grep -i '^x-oauth-scopes:' || true)
[[ "$SCOPES" == *workflow* ]] || gh auth refresh -h github.com -s workflow
# A new Mac doesn't know who you are yet. GitHub's own address for you keeps your email private.
git config user.email >/dev/null || {
  git config user.name "$(gh api user -q .login)"
  git config user.email "$(gh api user -q '"\(.id)+\(.login)@users.noreply.github.com"')"
}
[[ -z "$(git status --porcelain)" ]] || { echo "You have unsaved changes here. Commit or set them aside first."; exit 1; }

REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
REPO_ID=$(gh api "repos/$REPO" -q .id)
PROJECT=$(gcloud projects list --filter="projectNumber=$PROJECT_NUMBER" --format='value(projectId)')
[[ -n "$PROJECT" ]] || { echo "This Google account can't see the app's project. Run: gcloud auth login"; exit 1; }
echo "GitHub: $REPO    Google Cloud: $PROJECT"
g() { gcloud "$@" --project "$PROJECT" --quiet; }

say "2. Turning on the tests"
START=$(git symbolic-ref --short HEAD 2>/dev/null || git rev-parse HEAD)
git fetch --quiet origin "$BRANCH"
git switch --quiet "$BRANCH" 2>/dev/null || git switch --quiet --track "origin/$BRANCH"
git merge --quiet --ff-only "origin/$BRANCH"
mkdir -p .github/workflows
cp ci/*.yml .github/workflows/
git add .github/workflows
if git diff --cached --quiet; then
  echo "Already on."
else
  git commit --quiet -m "Turn on tests and deploys"
  git push --quiet origin "$BRANCH"
fi
[[ "$START" == "$BRANCH" ]] || git switch --quiet "$START"

say "3. Turning on Google Cloud services"
g services enable run.googleapis.com artifactregistry.googleapis.com iamcredentials.googleapis.com \
  sts.googleapis.com secretmanager.googleapis.com firestore.googleapis.com firebaserules.googleapis.com \
  iam.googleapis.com cloudresourcemanager.googleapis.com firebase.googleapis.com serviceusage.googleapis.com

say "4. A place for server builds"
g artifacts repositories describe wscu --location $REGION >/dev/null 2>&1 ||
  g artifacts repositories create wscu --location $REGION --repository-format docker --description "WSCU server"

say "5. The secret that scrambles phone numbers"
RUNTIME=$(g run services describe $SERVICE --region $REGION --format='value(spec.template.spec.serviceAccountName)')
RUNTIME=${RUNTIME:-$PROJECT_NUMBER-compute@developer.gserviceaccount.com}
# Made here and never shown. Changing it later would unmatch everyone, so it's only made once.
g secrets describe wscu-phone-hash-key >/dev/null 2>&1 ||
  openssl rand -base64 48 | tr -d '\n' | g secrets create wscu-phone-hash-key --data-file=- --replication-policy automatic
g secrets add-iam-policy-binding wscu-phone-hash-key --member "serviceAccount:$RUNTIME" \
  --role roles/secretmanager.secretAccessor >/dev/null

say "6. Where reports of abuse go"
# Apple requires someone to read these. Kept as a secret so it never shows up in logs.
SETTINGS=$(g run services describe $SERVICE --region $REGION --format=json |
  python3 -c 'import json,sys; print(*[e["name"] for e in json.load(sys.stdin)["spec"]["template"]["spec"]["containers"][0].get("env", [])])')
SECRET_NAMES=(wscu-phone-hash-key)
if [[ " $SETTINGS " == *" OWNER_EMAIL "* ]]; then
  echo "Already set on the server."
else
  if ! g secrets describe wscu-owner-email >/dev/null 2>&1; then
    # Ask again rather than stop: an extra Enter pressed earlier arrives here as an empty answer.
    until [[ "${EMAIL:-}" == *@*.* ]]; do read -rp "Email address for reports: " EMAIL; done
    printf '%s' "$EMAIL" | g secrets create wscu-owner-email --data-file=- --replication-policy automatic
  fi
  g secrets add-iam-policy-binding wscu-owner-email --member "serviceAccount:$RUNTIME" \
    --role roles/secretmanager.secretAccessor >/dev/null
  SECRET_NAMES+=(wscu-owner-email)
fi
[[ " $SETTINGS " == *" RESEND_API_KEY "* ]] ||
  echo "Note: the server has no RESEND_API_KEY, so reports are saved but not emailed until you add one in Cloud Run."
for name in AGORA_APP_ID AGORA_APP_CERTIFICATE; do
  [[ " $SETTINGS " == *" $name "* ]] || echo "Note: the server has no $name. The new version won't start without it."
done

say "7. A test friend who answers calls"
FRIEND="wscu-test-friend@$PROJECT.iam.gserviceaccount.com"
g iam service-accounts describe "$FRIEND" >/dev/null 2>&1 ||
  g iam service-accounts create wscu-test-friend --display-name "The test friend's voice. Needs no access"
g secrets describe wscu-test-friend-link >/dev/null 2>&1 ||
  openssl rand -hex 11 | tr -d '\n' | g secrets create wscu-test-friend-link --data-file=- --replication-policy automatic
g secrets add-iam-policy-binding wscu-test-friend-link --member "serviceAccount:$RUNTIME" \
  --role roles/secretmanager.secretAccessor >/dev/null
SECRET_NAMES+=(wscu-test-friend-link)
# So the server can ask it to join a call.
g projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$RUNTIME" --role roles/run.invoker --condition None >/dev/null

say "8. Letting GitHub deploy, from the main branch of this repository only"
ACCOUNT="github-deploy@$PROJECT.iam.gserviceaccount.com"
g iam service-accounts describe "$ACCOUNT" >/dev/null 2>&1 ||
  g iam service-accounts create github-deploy --display-name "Deploys the server from GitHub"
for role in roles/run.developer roles/datastore.indexAdmin roles/firebaserules.admin roles/firebase.viewer roles/serviceusage.serviceUsageConsumer; do
  for attempt in 1 2 3 4 5; do  # A new account takes a few seconds to exist everywhere.
    g projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$ACCOUNT" --role $role --condition None >/dev/null 2>&1 && break
    [[ $attempt == 5 ]] && { echo "Couldn't grant $role"; exit 1; }
    sleep 5
  done
done
# So a deploy can see that a secret exists. It can't read it.
for name in "${SECRET_NAMES[@]}"; do
  g secrets add-iam-policy-binding "$name" --member "serviceAccount:$ACCOUNT" --role roles/secretmanager.viewer >/dev/null
done
g artifacts repositories add-iam-policy-binding wscu --location $REGION \
  --member "serviceAccount:$ACCOUNT" --role roles/artifactregistry.writer >/dev/null
for runs_as in "$RUNTIME" "$FRIEND"; do
  for attempt in 1 2 3 4 5; do
    g iam service-accounts add-iam-policy-binding "$runs_as" \
      --member "serviceAccount:$ACCOUNT" --role roles/iam.serviceAccountUser >/dev/null 2>&1 && break
    [[ $attempt == 5 ]] && { echo "Couldn't let GitHub deploy as $runs_as"; exit 1; }
    sleep 5
  done
done

g iam workload-identity-pools describe github --location global >/dev/null 2>&1 ||
  g iam workload-identity-pools create github --location global --display-name GitHub
CONDITION="assertion.repository_id=='$REPO_ID' && assertion.ref=='refs/heads/main'"
MAPPING="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id"
if g iam workload-identity-pools providers describe wscu --workload-identity-pool github --location global >/dev/null 2>&1; then
  g iam workload-identity-pools providers update-oidc wscu --workload-identity-pool github --location global \
    --attribute-mapping "$MAPPING" --attribute-condition "$CONDITION" >/dev/null
else
  g iam workload-identity-pools providers create-oidc wscu --workload-identity-pool github --location global \
    --issuer-uri https://token.actions.githubusercontent.com \
    --attribute-mapping "$MAPPING" --attribute-condition "$CONDITION"
fi
POOL="projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github"
g iam service-accounts add-iam-policy-binding "$ACCOUNT" --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/$POOL/attribute.repository_id/$REPO_ID" >/dev/null

say "9. Telling GitHub where to deploy"
gh variable set GCP_PROJECT --body "$PROJECT"
gh variable set GCP_DEPLOY_ACCOUNT --body "$ACCOUNT"
gh variable set GCP_IDENTITY_PROVIDER --body "$POOL/providers/wscu"
# The app needs this file to sign people in. It goes straight from Firebase to GitHub's secrets.
IOS_APP=$(sed -n 's/.*"app-\(1-[0-9]*-ios-[0-9a-f]*\)".*/\1/p' project.yml | tr - :)
SETTINGS_FILE=$(curl -sf -H "Authorization: Bearer $(gcloud auth print-access-token)" -H "x-goog-user-project: $PROJECT" \
  "https://firebase.googleapis.com/v1beta1/projects/-/iosApps/$IOS_APP/config" |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["configFileContents"])' 2>/dev/null || true)
if [[ -n "$SETTINGS_FILE" ]]; then
  printf '%s' "$SETTINGS_FILE" | gh secret set GOOGLE_SERVICE_INFO
  echo "The app's Firebase settings are in place."
else
  echo "Note: couldn't copy the app's Firebase settings. Tell Claude: TestFlight needs them."
fi

say "10. Sending the app to TestFlight"
if [[ " $(gh secret list | awk '{print $1}' | tr '\n' ' ')" == *" APP_STORE_KEY "* ]]; then
  echo "Already set up."
else
  # Apple lets a key be downloaded once, as AuthKey_<its id>.p8.
  find_key() { find ~ ~/Downloads -maxdepth 1 -name 'AuthKey_*.p8' 2>/dev/null | head -1 || true; }
  KEY_FILE=$(find_key)
  if [[ -z "$KEY_FILE" ]]; then
    echo "1. Open https://appstoreconnect.apple.com/access/integrations/api"
    echo "2. Make a team key called WSCU with Admin access, and download it."
    [[ "${CLOUD_SHELL:-}" == true ]] && echo "3. Upload that file here: the three dots at the top right of this window, then Upload."
    read -rp "Press Enter when that's done, or type later to skip: " ANSWER
    [[ -n "$ANSWER" ]] || KEY_FILE=$(find_key)
  fi
  if [[ -z "$KEY_FILE" ]]; then
    echo "Skipped. Run this script again when you have the key."
  else
    grep -q 'BEGIN PRIVATE KEY' "$KEY_FILE" || { echo "$KEY_FILE isn't a key from App Store Connect."; exit 1; }
    until [[ "${ISSUER:-}" =~ ^[0-9a-fA-F-]{36}$ ]]; do
      read -rp "Issuer ID, shown above the list of keys on that page: " ISSUER
      ISSUER=${ISSUER//[[:space:]]/}
    done
    KEY_ID=$(basename "$KEY_FILE" .p8)
    gh secret set APP_STORE_KEY_ID --body "${KEY_ID#AuthKey_}"
    gh secret set APP_STORE_ISSUER_ID --body "$ISSUER"
    gh secret set APP_STORE_KEY < "$KEY_FILE" # Last, because it marks the set as complete.
    # The original is still in your downloads. Don't leave a copy lying in the cloud.
    [[ "${CLOUD_SHELL:-}" != true ]] || rm "$KEY_FILE"
    echo "Ready."
  fi
fi

say "Done. Nothing has been deployed: that happens when a server change lands on main."
echo "Once it is live, open this on your iPhone to add the test friend. Keep the link to yourself:"
echo "  https://weshouldcatchup.app/invite/$(g secrets versions access latest --secret wscu-test-friend-link)"
echo "Watch the tests: https://github.com/$REPO/actions"
