# We Should Catch Up (WSCU)

Ambient catch-up app: queue the friends you've been meaning to talk to, flip on
"I'm around," and when a friend is also around we connect you on a 1:1 voice call.
The whole point is that you can leave it on in the background while you walk / drive /
do chores — availability lives on the server, delivery is via push.

## Architecture
- **iOS**: SwiftUI, iOS 16+, XcodeGen (`project.yml`), no `.xcodeproj` in git — run
  `xcodegen generate` after editing `project.yml`. Bundle `com.sayem.WeShouldCatchUp`.
- **Backend**: Fastify 5 + TypeScript (ESM) on Cloud Run (`us-east1`). Firebase Admin
  (Firestore + Auth + FCM). Agora voice tokens. Resend for email.
- **Realtime**: FCM push → `AppDelegate` → `NotificationCenter` → view models.
- **Voice**: Agora RTC (voice profile). App ID in `Constants.swift` MUST match the
  backend's `AGORA_APP_ID` or tokens are rejected.

## The core loop (ambient availability)
- Availability is a simple **on/off presence toggle** — no duration. Tap "I'm around" →
  `POST /go-live {interruptionMode}` sets Firestore `users/{id}.status="live"` (no hard
  `liveTTL`) and starts the server rotation. It stays on until `/cancel-live`.
- Availability is a **server flag, not a foreground process** — switching apps, playing
  music, locking the phone, or closing the app do NOT turn it off. Only tapping Stop does.
- `rotationEngine.ts` runs a repeating cycle: Pass A pings friends who are also `live`
  (mutual); Pass B (normal mode) sends one gentle cold ping per friend with a cooldown.
  Gentle mode = Pass A only.
- The **home screen** is the live state (pulsing indicator + "You're around" + Stop). No
  separate "searching" screen. `RootView` owns all ping/call overlays.
- After a call ends, return to **around** (not idle) if the user was around before.
- Optional soft "still around?" check-in after ~12h idle-live; never a surprise cutoff.

## Key files
- iOS: `App/WeShouldCatchUpApp.swift` (RootView + OnboardingFlow + global overlays),
  `Views/Main/MainView.swift` (home + ambient live), `ViewModels/LiveViewModel.swift`,
  `Services/{APIService,AgoraService,PushNotificationService,DeepLinkService}.swift`,
  `Utilities/Theme.swift` (design tokens — see below).
- Backend: `src/routes/{live,calls,catchups,queue,recatch,profile,report}.ts`,
  `src/services/{rotationEngine,firestoreService,pushService,agoraTokenService}.ts`,
  `src/types/index.ts`.

## Design system — USE THE TOKENS
- Source of truth: `Utilities/Theme.swift` — `Typography`, `Space`, `Radius`, `Motion`,
  `Palette`. `Constants.swift` is config only (URLs, Agora ID, timings).
- NEVER in `Views/`: raw `.fraunces(<number>)` / `.inter(<number>)`, `.cornerRadius(n)`,
  `Color.white/.red/.black`, or `Constants.Colors.*`. Use `Typography.*`, `Radius.*`,
  `Palette.*`. `Scripts/design-lint.sh` enforces this (non-blocking warnings).
- Reuse components: `PrimaryButton`, `SecondaryButton`, `TextButton`, `Card`,
  `AvatarView`, `SheetHeader`, `AppTextField`, `Banner`, `PulsingPresence`. Don't
  hand-roll buttons/avatars/cards.
- Motion: `Motion.spring/press/pulse`; `Haptics.light/medium/success/warning`.
  Fonts Fraunces + Inter are bundled in `Resources/Fonts/` and registered — use them.

## Conventions
- Commits: imperative, ~70-char subject, **no co-author trailer**.
- Everything via CLI — no Xcode GUI steps.
- **Never** propose CallKit / slide-to-answer; notifications-on is assumed.
- Simulator uses anonymous-auth bypass (phone auth only works on device).

## Build / test / release
- iOS build: `xcodegen generate && xcodebuild -scheme WeShouldCatchUp \
  -destination 'platform=iOS Simulator,name=iPhone 15' build`
- Backend: `cd backend && npm run build`; e2e: `node backend/scripts/e2e-test.mjs`.
- Release: bump `CURRENT_PROJECT_VERSION` in `project.yml` → `xcodegen generate` →
  commit → `./scripts/upload-testflight.sh`.
- Backend deploy: `gcloud run deploy` to `us-east1`, `min-instances=1 max-instances=1`,
  env: `AGORA_APP_ID`, `AGORA_APP_CERTIFICATE`, Firebase creds.

## Current initiative
See `FABLE_BUILD_PLAN.md` — the "take it to the next level" build: value-prop onboarding,
ambient timed-window availability (home-as-live-state), design-system unification, and the
viral invite loop. Tiered; Tier 1 is the non-negotiable core.

## Security debt (address opportunistically)
- `backend/service-account.json` and `backend/.env` are committed — rotate + gitignore.
- CORS is `origin:true` — lock down for production.
