#!/usr/bin/env bash
# Creates or updates everything on Google Cloud. Safe to run again after any change.
# Needs gcloud signed in as an owner of the project, and settings in .env (see .env.example). Never prompts.
set -euo pipefail
cd "$(dirname "$0")"

[[ -f .env ]] || { echo "Copy .env.example to .env and fill it in first" >&2; exit 1; }
# shellcheck disable=SC1091
source .env
for var in PROJECT_ID REGION ALLOWED_EMAILS OAUTH_CLIENT_ID; do
  [[ -n "${!var:-}" && "${!var}" != YOUR_* ]] || { echo "$var is not set in .env" >&2; exit 1; }
done

# Signs the dashboard's sign-in cookies. Made once and kept in .env. Changing it signs everyone out.
if [[ -z "${SESSION_SECRET:-}" ]]; then
  SESSION_SECRET="$(openssl rand -hex 32)"
  printf '\nSESSION_SECRET=%s\n' "$SESSION_SECRET" >> .env
fi

BUCKET="$PROJECT_ID-site-metrics"
email() { echo "site-metrics-$1@$PROJECT_ID.iam.gserviceaccount.com"; }
g() { gcloud --project "$PROJECT_ID" --quiet "$@"; }
# New accounts and permissions can take a minute to be usable
retry() {
  for _ in $(seq "${TRIES:-6}"); do "$@" >/dev/null && return; echo "   not ready yet, trying again"; sleep 15; done
  echo "Failed: $*" >&2
  return 1
}

echo "== Services"
g services enable cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  storage.googleapis.com iam.googleapis.com cloudresourcemanager.googleapis.com

echo "== Bucket"
g storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 ||
  g storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention

# Everything is deleted after 13 months. Merged files are dated by the day they hold.
mkdir -p dist
cat > dist/lifecycle.json <<'END'
{"rule": [
  {"action": {"type": "Delete"}, "condition": {"age": 395, "matchesPrefix": ["raw/"]}},
  {"action": {"type": "Delete"}, "condition": {"daysSinceCustomTime": 395, "matchesPrefix": ["daily/"]}}
]}
END
g storage buckets update "gs://$BUCKET" --lifecycle-file=dist/lifecycle.json

echo "== Accounts"
for name in collect admin build; do
  g iam service-accounts describe "$(email $name)" >/dev/null 2>&1 || g iam service-accounts create "site-metrics-$name"
done
# The public function can add files, but not read, change or delete them
retry g storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$(email collect)" --role=roles/storage.objectCreator
retry g storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$(email admin)" --role=roles/storage.objectUser
retry g projects add-iam-policy-binding "$PROJECT_ID" --member="serviceAccount:$(email build)" --role=roles/cloudbuild.builds.builder --condition=None

echo "== Functions (a few minutes)"
# --max-instances and --concurrency are half of the flood protection. functions/limit.js is the other half.
deploy() {
  TRIES=2 retry g functions deploy "site-metrics-$1" --gen2 --region="$REGION" --runtime=nodejs24 --source=functions --entry-point="$1" \
    --trigger-http --allow-unauthenticated --service-account="$(email "$1")" \
    --build-service-account="projects/$PROJECT_ID/serviceAccounts/$(email build)" --cpu=1 --concurrency=80 "${@:2}"
}
deploy collect --memory=512Mi --max-instances=2 --timeout=30s --set-env-vars="BUCKET=$BUCKET"
# ^##^ makes ## the separator, because ALLOWED_EMAILS can contain commas
deploy admin --memory=2Gi --max-instances=1 --timeout=540s \
  --set-env-vars="^##^BUCKET=$BUCKET##OAUTH_CLIENT_ID=$OAUTH_CLIENT_ID##ALLOWED_EMAILS=$ALLOWED_EMAILS##SESSION_SECRET=$SESSION_SECRET##NODE_OPTIONS=--max-old-space-size=1700"

url_of() { g functions describe "site-metrics-$1" --gen2 --region="$REGION" --format='value(serviceConfig.uri)'; }
COLLECT_URL="$(url_of collect)"
ADMIN_URL="$(url_of admin)"
[[ "$COLLECT_URL" == https://* && "$ADMIN_URL" == https://* ]] || { echo "Couldn't find the functions' URLs" >&2; exit 1; }

grep -qF "\"$COLLECT_URL\"" docs/m.js ||
  echo "WARNING: docs/m.js sends to another address. Set its ENDPOINT to $COLLECT_URL and push, or nothing will be collected." >&2

cat <<END

Done.
  Dashboard:    $ADMIN_URL
  COLLECT_URL:  $COLLECT_URL

First time only: add $ADMIN_URL to "Authorized JavaScript origins" on the OAuth client
that images.endlesswips.com uses, at https://console.cloud.google.com/apis/credentials?project=$PROJECT_ID
END
