# Rollback plan (build 58 / ambient presence release)

If build 58 is badly broken, three independent levers. Use only what you need.

## 1. Backend (fastest, no code changes)
Route traffic back to the pre-release revision:
```bash
gcloud run services update-traffic weshouldcatchup-api \
  --region us-east1 --to-revisions weshouldcatchup-api-00031-4bd=100
```
- `00031-4bd` = last revision before this release. `00032-ddc` = this release.
- Old backend + new app: app still works. Go-live falls back to the old 10-min
  window behavior; no crashes (all new response fields are optional in the client).
- To roll forward again: `--to-latest`.

## 2. iOS (TestFlight)
Build 57 is still in TestFlight. Testers: TestFlight app > We Should Catch Up >
Previous Builds > install 57. Build 57 + new backend also works: the new backend
accepts the old client (go-live body is optional, old fields still returned).

## 3. Git
The entire release is ONE merge commit on main: `d772026`.
```bash
# Undo the whole release but keep history:
git revert -m 1 d772026

# Or hard reset to the pre-release state (d67a879 was the old origin/main tip;
# 6b76be4 the local pre-release commit):
git reset --hard 6b76be4
```
Branch `next-level` (pushed) preserves the release commits either way.

## Firestore
No migration ran. New user-doc fields (interruptionMode, lastActiveAt,
stillAroundSentAt, resumeAroundAfterCall, lastLiveAt, lastMissedNudgeAt) and
catchup field (lastMissedOverlapAt) are optional; the old backend ignores them.
Nothing to clean up on rollback.
