# We Should Catch Up (WSCU)

You say how long you're around, friends you've both agreed to catch up with hear about it a few at a
time, and the first one to tap is talking to you. 1:1 voice only.

**`docs/REBUILD.md` is the source of truth**: decisions, matching rules, API contract, notifications,
design. Lines marked Owner were decided by the owner: don't change them without asking. Update that file
in the same commit as any behaviour it describes.

## Architecture
- **App logic** (`WSCUCore/`): Swift package with no UI or Firebase. `AppStore` is the state machine;
  screens only read it and call it. Put decisions here, with a test, not in a view.
- **iOS** (`WeShouldCatchUp/`): SwiftUI, iOS 18+. `App/` startup and push, `Phone/` Firebase, Agora,
  contacts, Live Activity, `Design/` parts, `Screens/`. Bundle `com.sayem.WeShouldCatchUp`.
- **Widgets** (`WSCUWidgets/`): Live Activity and Control Center button. `Shared/` is compiled into both.
- **Backend** (`backend/`): Fastify + TypeScript on Cloud Run (`us-east1`), Firestore, FCM, Agora tokens,
  Resend. All timers and limits live in Firestore, never in memory.
- **Test friend** (`test-friend/`, `backend/src/engine/testFriend.ts`): always answers calls, for testing with
  one phone and for App Review.
- `project.yml` makes the Xcode project, Info.plists and entitlements. None of those are in git.
- `Config.agoraAppID` must match the backend's `AGORA_APP_ID` or voice tokens are refused.

## Design system
- Colours are `Palette.*` and text is `.type(.title)` and so on, both in `Shared/Palette.swift`. Buttons, rows and
  pages are in `Design/Parts.swift`. No raw colours or system fonts in `Screens/`;
  `scripts/design-lint.sh` fails if there are.
- Light screens are for choosing, dark ones mean something is live. One main button per screen, at the bottom.
- Words: short, plain, no guilt. Reuse `Phrases` in WSCUCore.
- Every screen has to work at the largest text size, with VoiceOver, and with motion reduced.

## Conventions
- Commits: imperative, ~70-char subject, **no co-author trailer**.
- Everything via CLI, no Xcode GUI steps.
- **Never** propose CallKit or slide-to-answer.
- Everything has to work with notifications off: Apple rejected the app over this.
- Never put the App Review test login, keys or `GoogleService-Info.plist` in git.

## Check, release, deploy
- `./scripts/check-ios.sh` (Mac), `./scripts/check-backend.sh`, `swift test --package-path WSCUCore`.
- Debug builds take `-demo -demoScreen intro|name|home|empty|offer -demoFast`: no account or network.
- TestFlight: raise `CURRENT_PROJECT_VERSION` in `project.yml` and push to a `claude/` branch. GitHub builds and
  sends it (`ci/testflight.yml`); the owner has no Xcode.
- The backend deploys from `main` through GitHub Actions (`ci/deploy.yml`, turned on by
  `scripts/setup-automation.sh`). Workflows are edited in `ci/`, then copied to `.github/workflows/`.
