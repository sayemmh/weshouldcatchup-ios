# We Should Catch Up — "Take It To The Next Level" Build Plan

> This document is both the plan and the brief for the long-running Fable build. On execution it should be committed to the repo as `FABLE_BUILD_PLAN.md`, and a new `CLAUDE.md` should be created (full contents in Appendix A).

---

## Context — What we're actually building (meta-level audit)

**The one-sentence product:** *"We should catch up" is the most-said, least-kept promise between friends. This app deletes the scheduling step entirely — you flip on "I'm around," go about your day, and when a friend you've been meaning to talk to is also around, we connect you on a voice call.*

The genuine insight is that the hard part of catching up is **coordination, not conversation**. Nobody schedules the call, so it never happens. WSCU replaces scheduling with **ambient availability + serendipitous matching**. The ideal usage moment is a low-attention window — folding laundry, driving, a walk — where you'd love a friend's voice but would never set up a calendar invite.

**The app is already remarkably built** (build 57, ~5,700 LOC Swift + a Fastify/Cloud Run/Firestore/FCM/Agora backend). The core loop works end-to-end: queue friends → tap "I'm Free" → server pings your queue one-by-one → Agora voice call when someone's also free. Onboarding, phone auth, invites (link + SMS + contacts + deep link + deferred clipboard), rotation matching, incoming ping, honest call-connection states, call history, caught-up/re-catch, report/block, and account deletion all exist and are wired.

**So why doesn't it feel finished?** Three meta-gaps, and they are what this plan fixes:

1. **The concept isn't taught.** There IS a 5-step onboarding, but it's all *mechanics* (phone → notifications → terms → name → invite) with **zero storytelling**. A first-time user opens to a queue + a button and has no idea what the app *does* or why they'd leave it on. This is why the user perceives "we don't even have an onboarding."
2. **The core behavior fights the vision.** "I'm Free" is a **10-minute session on a full-screen "searching" page you stare at.** That is the opposite of "leave it on during a 40-minute walk." The single highest-leverage change in this whole plan is turning availability into an **ambient, timed window that runs in the background** with the *home screen itself* as the calm live state.
3. **It's the empty-restaurant problem.** The app is only magic when someone you want is also around. That's a two-sided liquidity problem — but it's also the **best possible viral hook**, because the reason to invite someone is intrinsic: *you literally cannot catch up with them unless they're here, and the invite IS the catch-up request.* We lean into that instead of bolting on generic growth mechanics.

**Design maturity:** there's a real, tasteful foundation (Fraunces/Inter pairing, warm coffee palette, spring+haptic components) but it's **half-adopted** — two competing token systems, 95 raw font calls vs 14 semantic ones, 9 hand-rolled buttons without haptics, avatars re-implemented 5+ times. The polish gap is consistency, not taste.

**Intended outcome of this build:** a first-timer understands the app in 30 seconds, comfortably leaves it on in the background, gets connected with a real friend, and — at the peak of that moment — invites the next person. Everything below serves that sentence. **We add nothing that doesn't.**

---

## Decisions made (locked, per user direction)

| # | Decision | Rationale |
|---|----------|-----------|
| D1 | **Availability = a simple on/off presence toggle** ("I'm around"). No duration to pick — flip it on, it stays on until *you* turn it off. **No hard expiry.** | User: "I don't know how long I'll be free." A single toggle matches the ambient vision and removes decision friction at the exact moment you just want to flip it on and go. |
| D2 | **Only the user turns it off.** Switching apps, playing music, locking the phone, or closing the app do **not** affect availability — it's a server flag, not a foreground process, so it survives everything except tapping off. Copy: *"You're around. Close the app and go about your day — tap to stop anytime."* An **optional** soft "still around?" check-in after a long idle stretch (~12h) nudges but **never** hard-disables. | Directly fixes the user's fear that using another app would shut it off, and the "I forgot it was on for days" case is handled softly, not with a surprise cutoff. |
| D2b | **Stay "around" after a call ends** (return to around, not idle). One toggle covers a whole walk with multiple possible catch-ups. | Matches "leave it on"; today the app resets to idle after every call. |
| D3 | **Rename "I'm Free" → "I'm around."** Warmer, ambient, less transactional. (Trivial to change if you dislike it.) | Matches the ambient mental model. |
| D4 | **Ping style = gentle-first.** Always try friends who are *also currently around* first (mutual-live). Then, one at a time with a per-friend cooldown, a single gentle ping to others — with a **frictionless, guilt-free "Not now."** A **"Only if a friend's already around"** toggle enables mutual-only (never interrupt). | User picked "gentle ping, easy not now." Protects against notification fatigue = uninstall. |
| D5 | **Home screen becomes the ambient live state.** Delete `LiveWaitingView`; `RootView` becomes the sole owner of ping/call overlays; delete the `LiveViewModel.isActive` global. | Removes a whole class of double-presentation bugs and matches the ambient vision. |
| D6 | **One design system.** `Theme.swift` owns `Typography / Space / Radius / Motion / Palette`; `Constants.swift` keeps only non-design config (URLs, Agora ID, timeouts). Colors move behind a `Palette` namespace backed by asset-catalog color sets (dark-mode-*ready*; actual dark mode deferred). | Kills the dual-token-system root cause; unlocks dark mode later with zero code churn. |
| D7 | **Backend reliability = pragmatic.** Cloud Run `min-instances=1, max-instances=1` + a `setInterval` self-healing sweeper. No full rearchitecture. | Long windows will span redeploys; this keeps it reliable without distributed-systems work on a tiny app. |
| D8 | **Scope = full, tiered.** Tier 1 ships first and is the non-negotiable core; Tier 2 is the viral engine; Tier 3 is polish/retention and is trim-able. | User picked "full plan, tiered." |

---

## The 15 items (tiered)

### TIER 1 — Make it understood + leave-it-on *(must ship; the product is incomplete without these)*

**1. Value-prop onboarding (3 welcome slides before phone auth).**
A Hinge-style pager teaching the loop, one idea per slide, big Fraunces headline + one line + subtle motion + progress dots:
- *"'We should catch up' — and then you never do."*
- *"Flip on 'I'm around' while you walk, drive, or do the dishes. Close the app — we keep looking."*
- *"When a friend's around too, we connect you. One tap, real voice."*
New `Views/Onboarding/WelcomeCarouselView.swift`; slots into `OnboardingFlow` (`App/WeShouldCatchUpApp.swift`) as the new first step for non-returning users, before `PhoneAuthView`. Uses only existing motion (`Motion.spring`, the new shared pulsing component) — no new art, SF Symbols only.

**2. Ambient availability — on/off presence toggle, home-as-live-state.**
- Tapping **"I'm around"** turns availability **on immediately** — no duration prompt. A single **"Only if a friend's already around"** setting (D4 gentle mode) lives in a small options affordance (long-press or a settings row), not a modal blocking the toggle. Default = normal (gentle-first) mode.
- The **home screen** renders the live state inline: pulsing presence indicator, *"You're around"* (no countdown — it's on until you stop), the reassuring *"Close the app and go about your day — tap to stop anytime"* line, an optional single *"Reaching out to {name}…"* line (server-driven only), and a clear **Stop / "I'm around" toggle**. The queue stays visible beneath — ambient, not modal.
- **Delete `Views/Live/LiveWaitingView.swift`**; remove `navigateToLive`/`.navigationDestination` from `MainView`.
- Client state collapses to `idle ⇄ around` (see design spec below). After a call ends, return to `around` (not `idle`) if the user was around before the call — see D2b.

**3. Backend rotation rework — continuous re-scan, mutual-first, self-healing.**
`rotationEngine.ts` becomes a repeating cycle over the whole window (not one-shot-then-idle):
- **Pass A (both modes):** ping any queued friend currently `status=="live"` (mutual-around), dedupe by their `liveSince`.
- **Pass B (normal mode only):** one gentle cold ping per remaining friend, gated by a per-friend `COLD_PING_COOLDOWN` (~20 min) so a 3-hr window never spams.
- Re-fetch pingable catchups each cycle (new friends / accepted re-catches surface); `interruptibleSleep(~45–60s)` between cycles; the loop runs as long as the user is `live` (no TTL expiry — only `/cancel-live` or the soft check-in stops it).
- `POST /go-live` accepts `{ interruptionMode: "normal"|"gentle" }` only — **no duration**. Sets `status="live"` with **no `liveTTL`** (or a far-future soft check-in timestamp, never a hard cutoff). `/cancel-live` resets to `idle`.
- **Soft check-in (optional, safeguard for "forgot it was on"):** after ~12h continuously live with no activity, send a gentle "still around?" push; if ignored for another long stretch, *may* auto-pause. Never a surprise mid-use cutoff.
- Reliability: `min=max=1` instance + a `setInterval` sweeper that reconstructs dropped rotation loops from Firestore for any `live` user (params read from the user doc). No TTL-expiry duty anymore; the sweeper's job is loop-liveness + firing soft check-ins. (Lease fields optional, only if `max` is ever raised.)

**4. Timing honesty.**
Delete the client-side ping *simulation* in the old live flow (the 15s `startClientPingTimer`/`clientPingIndex` that drifts from the server's 20s). Server `rotation_update` is the only source of "who's being pinged." There is no window countdown to show (availability is on until stopped). If no update has arrived, show a calm generic line, never a fabricated name/countdown.

**5. Design-system unification + enforcement.** *(See full spec below.)*
One token source; replace the 9 inline buttons with `PrimaryButton` (haptics everywhere); migrate 95 raw font calls to `Typography.*`; adopt `AvatarView` in the 5 hand-rolled spots; add `Card` / `SheetHeader` / `AppTextField` / `Banner` shared components; replace raw `.red/.white/.black`; add a non-blocking `design-lint.sh` grep guard.

**6. Primed first-run empty state.**
Reframe the empty queue from a dead-end into a guided first action: *"Add the first person you've been meaning to catch up with"* with one prominent invite CTA. This is the moment that seeds the user's first real match.

### TIER 2 — The viral / invite engine *(intrinsic to the product working)*

**7. Invite-as-catch-up, sharpened.** Make the outbound invite feel like a warm, flattering gift, not a growth ping. Rewrite the SMS/link copy (*"{name} has been meaning to catch up with you"*), and make `AcceptInviteView` a genuine moment with a celebratory confirmation for both people. The invite already lands both users in each other's queue — polish the emotional beats.

**8. Post-call "who else?" nudge.** On `CallEndedView`, at the peak of a good catch-up, gently prompt *"Who else have you been meaning to catch up with?"* → one-tap invite. Catches people at maximum warmth. Dismissible, never nagging.

**9. Missed-connection re-engagement.** Track availability overlaps server-side; push a gentle, low-frequency nudge like *"You and Alex were both around this week but never connected — want to try now?"* Rate-limited hard (at most ~1–2/week) to avoid spam.

**10. Ambient presence / liquidity signal.** Give honest, privacy-safe signs of life so pressing the button feels worth it: e.g. an aggregate *"3 friends were around this week"* or *"Sunday mornings are your circle's busy time."* Aggregate only, never exposing a specific person's live status without a match. Directly counters the empty-restaurant feeling.

**11. Contacts-on-app seeding.** During the invite-friends step, surface which of the user's contacts are *already on WSCU* (phone-hash match, privacy-preserving) so the very first window has a real chance of a mutual match. Falls back gracefully to plain invites.

### TIER 3 — Polish & retention *(trim-able if time runs short)*

**12. Signature motion.** `matchedGeometryEffect` avatar hero across the ping→call transition (within the single `fullScreenCover` context — do **not** re-architect the overlay system); one shared `PulsingPresence` component replacing the 3 ad-hoc pulse animations; standardized haptics at the key beats (go-around = medium, match/incoming = success, call-connect = success, end = medium, "too late" = warning).

**13. Relationship cadence hints (non-gamey).** Quiet, meaningful signals like *"You and Mom catch up about monthly — it's been 3 weeks."* No points, no streaks-as-pressure. Purely a relationship-maintenance nudge. Keep it subtle; cut if it reads as gamified.

**14. Notification quality pass.** Ensure every user-facing push is `time-sensitive` + collapsible (already partly true); make a missed ping feel fine (*"they moved on, no big deal"*). **Prune stale FCM tokens** (today they're logged but never deleted — `pushService.ts`).

**15. Asset-catalog color sets + dark-mode foundation.** Move the palette into `Assets.xcassets` color sets behind `Palette` (data-only). Ship light-only; populating dark appearances + dropping `.preferredColorScheme(.light)` becomes a trivial follow-up. (Foundation only — full dark mode is out of scope for this run.)

---

## Design-system spec (the enforced standard)

**Single source of truth = `Utilities/Theme.swift`.** `Constants.swift` keeps ONLY: `backendBaseURL`, `agoraAppID`, deep-link host/prefix, and timing constants. Everything visual moves to / stays in `Theme.swift`.

**Phase 0 (compile-clean, pixel-identical — do first):**
- Add a `Palette` enum in `Theme.swift` as the canonical color API: `canvas, surface, hairline, ink, inkSecondary, inkTertiary, accent, accentPressed, accentSoft, onAccent, destructive, success, callBackground`. Initially forwards to today's hex values (zero visual change). Collapse the `primary`==`accent` duplication to just `accent`; rename `textPrimary/Secondary/Tertiary` → `ink/inkSecondary/inkTertiary`.
- Re-point `Constants.Colors.*` to `Palette.*` and mark deprecated, so the ~200 existing references keep compiling and rendering identically during migration. Delete the unused, stale `Constants.Fonts` (its "Fraunces isn't bundled" comment is a lie — fonts ARE registered in `Info.plist` + `Resources/Fonts/`).
- Add missing Typography tokens so the sweep never leaves a magic number:
  `titleSmall = fraunces(22,.semiBold)`, `footnote = inter(13,.regular)`, `bodyLarge = inter(17,.regular)`.
- Add `Motion.pulse = easeInOut(1.4).repeatForever(autoreverses:true)` and `Haptics.warning()`.

**Phase 1 — new shared components** (`Views/Components/`): `Card` (surface + `Radius.md` + hairline + `cardElevation`), `AppTextField` (padded surface field with accent focus stroke), `SheetHeader` (icon + Fraunces title + Inter subtitle — 7 screens repeat this), `Banner` (`.info/.success/.error`). Reuse existing `PrimaryButton`, `SecondaryButton`, `TextButton`, `AvatarView`, `Pill`, `SectionHeader`, `EmptyStateView`, `SkeletonRow` — do **not** recreate.

**Phase 2 — mechanical sweep, screen-by-screen, least-risky first:**
`CallHistoryView → InviteView → AcceptInviteView → TermsAgreementView → NotificationPermissionView → DisplayNameView → PhoneAuthView → InviteFriendsOnboardingView → CallEndedView → MainView/QueueRowView → (LiveWaitingView is deleted) → IncomingPingView → VoiceCallView (last; call-critical + dark surface).`
Per screen: replace inline pill buttons → `PrimaryButton`/`TextButton`; raw fonts → `Typography.*` (mapping table below); hand-rolled avatars → `AvatarView`; `Color.white/.red/.black` → `Palette.*`; `.cornerRadius(n)` → `Radius.*`/`Card`. Each screen is its own commit, verified against a screenshot before moving on.

**Font mapping (raw size → token):** Fraunces 18→`headline`, 19→`headline`, 20/22→`titleSmall`, 24/26→`title`, 28/30→`display`; Inter 10/11→`overline`/`caption`, 12→`caption`, 13→`footnote`, 14→`callout`, 15→`body`, 16→`button`/`body`, 17→`bodyLarge`. Avatar font calls (fraunces 16/28/34) vanish via `AvatarView`.

**Phase 5 — guardrail:** `Scripts/design-lint.sh` (non-blocking Run Script phase) greps `Views/` for `\.fraunces\([0-9]`, `\.inter\([0-9]`, `\.cornerRadius\(`, `Color\.(white|red|black)\b`, `Constants\.Colors\.` and emits `warning:` lines. Baseline the count; drive to zero as Phase 2 lands. Document the rule at the top of `Theme.swift`.

---

## Fable orchestration — how to run this as a long task

Run as **six workstreams** with sub-agents. Respect dependencies; parallelize where marked. **Conventions (non-negotiable, from repo memory):** commits are imperative ~70-char subjects with **NO co-author trailer**; **everything via CLI, no Xcode GUI**; regenerate the project with `xcodegen generate`; bump `CURRENT_PROJECT_VERSION` in `project.yml` per TestFlight build; **never propose CallKit**. Work on a branch, not `main`.

```
Dependency graph:
  WS-A (Design foundation, Phase 0)  ──►  everything visual
        │
        ├──►  WS-A (Phases 1–2 screen sweep)  ──►  WS-E (motion)
        │
  WS-B (Ambient availability: backend first, then client) ──► WS-E, WS-F
        │
  WS-C (Onboarding value-prop)   depends on WS-A Phase 0/1
  WS-D (Viral loops)             depends on WS-A + some backend
  WS-F (Notif quality + reliability)  backend, mostly independent
  WS-G (CLAUDE.md, docs, lint, release)  cross-cutting, finishes last
```

**WS-A — Design foundation & enforcement** *(Tier 1 #5, #15 foundation).* One agent does Phase 0 shims (must merge before other visual work); then fan out the Phase-2 screen sweep to parallel agents (one screen each, low-risk order), each screenshot-verified. Finish with the `design-lint.sh` guard + asset-catalog color sets (light values only).

**WS-B — Ambient availability** *(Tier 1 #2, #3, #4).* Agent 1: backend (`rotationEngine.ts` cyclic loop, `live.ts` duration/mode, `types/index.ts` fields, sweeper in `index.ts`, `min=max=1` deploy note). Agent 2 (after backend API shape is fixed): client (`MainView` ambient state + duration picker, `LiveViewModel` collapse to idle/live, `RootView` sole overlay owner + delete `isActive`, delete `LiveWaitingView`, `APIService` new params). Backend and client must agree on the `go-live` body + `/me` shape — write that contract first.

**WS-C — Onboarding value-prop** *(Tier 1 #1, #6).* `WelcomeCarouselView` + `OnboardingFlow` wiring + primed empty state. Depends on WS-A tokens + the `PulsingPresence` component from WS-E (or a temporary local pulse, reconciled later).

**WS-D — Viral loops** *(Tier 2 #7–#11).* Invite copy + `AcceptInviteView` moment; `CallEndedView` "who else?" nudge; backend availability-overlap tracking + missed-connection push; aggregate presence signal; contacts-on-app phone-hash match. Each is a self-contained sub-agent; ship independently.

**WS-E — Motion & polish** *(Tier 3 #12, #13).* `PulsingPresence` shared component (unifies `LiveDot`/`PingingDot`/rings); `matchedGeometryEffect` avatar hero within the ping→call cover; standardized haptics; cadence hints. Depends on WS-A + WS-B landed.

**WS-F — Notification quality & reliability** *(Tier 3 #14).* Time-sensitive/collapsible audit; stale-FCM-token pruning in `pushService.ts`; verify the sweeper + background-delivery promise.

**WS-G — Docs, CLAUDE.md, release.** Create `CLAUDE.md` (Appendix A), commit this plan as `FABLE_BUILD_PLAN.md`, update `README.md` (new endpoints, ambient model, corrected region `us-east1`, corrected ping timing), bump build number, deploy backend, upload TestFlight.

---

## Acceptance criteria (what "done and it works" means)

**Tier 1 — Comprehension & leave-it-on**
- [ ] Fresh install → 3 welcome slides appear before phone auth, with progress dots and spring transitions; "Skip" works; returning users skip welcome.
- [ ] A first-timer who has never seen the app can state, after onboarding, what it does and that they can close the app while around. (Test with the copy verbatim.)
- [ ] Tapping "I'm around" turns availability **on immediately** — no duration prompt. Gentle-mode setting reachable but not blocking.
- [ ] While around, the **home screen** shows the ambient state with *"You're around"* (no countdown), the "close the app — tap to stop anytime" reassurance, and the on/off toggle. There is **no** separate full-screen searching view (`LiveWaitingView` is gone).
- [ ] **Switching to another app / playing music / locking the phone / closing the app does NOT turn availability off** — verify `status=="live"` persists in Firestore through all of these.
- [ ] **Close the app while around → a friend going live triggers a real notification** that opens the incoming-ping screen. (Core promise.)
- [ ] Force-quit while around → you remain pingable indefinitely; nothing auto-expires you (only Stop or the ~12h soft check-in). Verify in Firestore.
- [ ] Stop is the only thing that ends availability; after a call ends you return to **around** (not idle) if you were around before.
- [ ] "Who's being pinged" text only ever reflects real server state — no fabricated names or drifting countdowns.
- [ ] Design lint reports **zero** banned patterns in `Views/`; every CTA has press animation + haptic; no `LiveWaitingView`, no `LiveViewModel.isActive`, no dual color namespaces in new code.
- [ ] Empty queue shows the guided "add your first person" state, not a dead end.

**Tier 2 — Virality**
- [ ] Sending an invite produces warm, personal copy; accepting shows a celebratory moment for both users and lands them in each other's queues.
- [ ] After a call, `CallEndedView` offers a dismissible "who else?" invite prompt.
- [ ] A missed-overlap nudge fires at most ~1–2×/week and deep-links back into going around.
- [ ] Home shows an honest aggregate presence hint (no individual live-status leaks).
- [ ] Invite-friends step flags contacts already on WSCU; plain invite still works if none.

**Tier 3 — Polish**
- [ ] Avatar animates continuously from incoming-ping into the call (single cover context); no visual pop.
- [ ] One `PulsingPresence` component is used for all live/pulse indicators; the 3 ad-hoc versions are deleted.
- [ ] Haptics fire at go-around / match / connect / end / too-late.
- [ ] Stale FCM tokens are deleted from Firestore on send failure.
- [ ] Palette is asset-catalog-backed (light); no visual regression.

---

## Verification (end-to-end, CLI-driven)

**Backend**
- `cd backend && npm run build` (tsc) must pass.
- Extend and run `node backend/scripts/e2e-test.mjs` to cover: go-live with each duration/mode; cyclic re-scan surfacing a newly-live friend; cooldown suppressing repeat cold pings; sweeper flipping an expired live user to idle; `/cancel-live` clearing new fields.
- Deploy to Cloud Run with `min-instances=1 max-instances=1` and the Agora/Firebase env vars; confirm `GET /health`.

**iOS (no Xcode GUI)**
- `xcodegen generate` then `xcodebuild -scheme WeShouldCatchUp -destination 'platform=iOS Simulator,name=iPhone 15' build` must succeed.
- Boot a simulator, install, and drive every flow (simulator uses anonymous-auth bypass, so onboarding/queue/live are all testable without a real phone number): welcome → onboarding → add friend → go around (each duration) → home ambient state → Stop. Capture a screenshot of **every** state listed in the design spec's verification list and diff against the current `/screenshots` for regressions.
- **Two-device pass (real hardware, required for audio):** one device goes around, the other accepts a ping → confirm Agora two-way audio, honest connecting/connected states, call-ended, and auto-archive to Caught Up. (Agora audio cannot be verified in the simulator.)
- Background-delivery pass (real hardware): device A goes around and is backgrounded/closed; device B goes live; confirm A gets the time-sensitive push and it opens the incoming-ping screen.

**Guardrail**
- `bash Scripts/design-lint.sh` prints zero violations for `Views/`.

**Release (only when the above pass, and only when the user asks to ship)**
- Bump `CURRENT_PROJECT_VERSION` in `project.yml`; `xcodegen generate`; commit (no co-author trailer); `./scripts/upload-testflight.sh`.

---

## Risks & mitigations
- **Longer windows → more pushes → fatigue.** Mitigated by mutual-first ordering, per-friend cold-ping cooldown, gentle mode, and the missed-connection rate limit. Monitor.
- **In-memory rotation across redeploys.** `min=max=1` + sweeper; Firestore liveness means a user stays discoverable via peers even if their own loop dies.
- **Removing `isActive` overlay guard.** `RootView` already handles the `!isActive` path (it's the well-tested one) — but regression-test the full ping→call→ended sequence.
- **Font/color sweep visual drift.** Phase 0 is pixel-identical; every swept screen is screenshot-diffed. Intentional changes (e.g. onboarding 28→30 hero scale) are noted, not accidental.
- **Scope.** Tier 1 is the contract. If time runs short, Tier 3 (then Tier 2's softer items) is trimmed — never Tier 1.

---

## Appendix A — `CLAUDE.md` to create at repo root

```markdown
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

## Security debt (address opportunistically)
- `backend/service-account.json` and `backend/.env` are committed — rotate + gitignore.
- CORS is `origin:true` — lock down for production.
```

## Appendix B — Out of scope (explicitly not doing)
Full dark mode (foundation only), CallKit/PushKit native call UI, group calls, video,
multi-device FCM, distributed rotation state, and any feature not tied to the core
"understand it → leave it on → get connected → invite the next person" sentence.
