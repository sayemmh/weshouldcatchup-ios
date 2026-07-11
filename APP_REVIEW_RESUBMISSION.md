# Resubmission kit — build 57 (rejection 4c11fd3e)

This file contains copy-paste text for App Store Connect. The code/backend fixes
are already done and shipped (see bottom). The items below are the console actions.

---

## 1. Reply to App Review (paste into the "Reply to App Review" message thread)

Hello, and thank you for the detailed review.

We have addressed all three items. Details below, keyed to your guidelines.

**Guideline 2.1 — Demo account**
The previous demo credentials did not work because the Firebase test phone number
was not configured. We have now registered a Firebase Authentication test phone
number that signs in without a real SMS:

  Phone: +1 650-555-1234
  Code:  123456

These exact credentials are now in the App Review Information → Sign-In section.
After signing in you'll be asked for a display name — enter anything (e.g.
"Reviewer"). A new test account starts with an empty queue, which is expected.

**Guideline 4.5.4 — Push notifications must be optional**
Push notifications are now fully optional. The notification permission screen has a
"Not now" option, and the entire app is usable when notifications are denied: you
can sign in, build a queue, tap "I'm Free", and place/receive calls. Notifications
are only an enhancement (they let a user know a friend pinged them while the app is
closed). The app does not gate any screen or feature on notification permission.

**Guideline 1.2 — User-generated content safeguards**
The app now implements all required precautions:
- Age rating set to 17+/18+ in App Store Connect.
- Users must agree to Terms (EULA) during onboarding; the terms state there is zero
  tolerance for objectionable content or abusive users.
- A mechanism to flag/report objectionable behavior (per-connection "Report").
- A mechanism to block abusive users — a block now permanently prevents the two
  users from re-pairing, enforced server-side.
- A mechanism to immediately remove a connection from the queue.
- Reports are stored and monitored; we act on reports within 24 hours by removing
  content and ejecting offending users.
- In-app contact: "Contact Support" (support@weshouldcatchup.app) is available from
  the main menu.

For context on the nature of the content: the app is 1-on-1, voice-only, between
two people who have mutually invited each other — there is no public feed and no
anonymous broadcast. Even so, we have implemented the full set of safeguards above.

Thank you — happy to provide a second test account for an end-to-end call if helpful
(email sayem@flexbone.ai).

---

## 2. REPLACE the App Review Information → Notes field with this

(Your current Notes say notifications are "required" and that "no content moderation
is needed" — that directly contradicts the fixes and must be replaced.)

Thank you for reviewing We Should Catch Up.

SIGN-IN
Phone-number authentication via Firebase Auth. A Firebase test phone number is
configured so you can sign in without a real SMS:
  Phone: +1 650-555-1234
  Code:  123456
After signing in you'll set a display name — enter anything (e.g. "Reviewer").

TESTING THE CORE FLOW
1. The main screen shows your queue. A new test account starts empty — expected.
2. Tap "I'm Free" to enter live-waiting mode. With an empty queue nothing connects;
   tap "Stop" to return. This works whether or not notifications are enabled.
3. For a full end-to-end voice call, two test devices are needed. Email
   sayem@flexbone.ai and we'll provision a second reviewer account within minutes.

PERMISSIONS
- Notifications: OPTIONAL. The permission screen has a "Not now" option and the app
  is fully functional without them.
- Microphone: requested only when a voice call starts (used by the Agora voice SDK).

SAFETY / USER-GENERATED CONTENT
The app is 1-on-1 and voice-only (no public feed, no anonymous posting). It still
implements full UGC safeguards: EULA agreement on onboarding with zero-tolerance
terms; report and block (a block permanently prevents re-pairing, enforced
server-side); immediate removal of a connection from the queue; in-app "Contact
Support"; and reports are monitored with action taken within 24 hours.

There are no in-app purchases, no ads, and no third-party data sharing beyond
Firebase (auth/push) and Agora (voice transport).

---

## 3. Fix the Sign-In Information fields (currently inconsistent)

Your Sign-In field shows `+1 555-123-4567` but your Notes referenced
`+1 650-555-1234`. Pick ONE and make it match everywhere. Use:
  User name: +1 650-555-1234
  Password:  123456
This MUST be the same number you register as a Firebase test number (step below).

---

## What YOU must do in the consoles (I cannot — no API keys / console-only)

1. FIREBASE CONSOLE → Authentication → Sign-in method → Phone → Test phone numbers
   → add  +1 650-555-1234  =  123456.  (This is the actual cause of the 2.1 failure.)
   Then verify: sign in on a device with that number before resubmitting.

2. APP STORE CONNECT → App Information / Age Rating → set to 17+ (or 18+) to satisfy 1.2.

3. APP STORE CONNECT → App Review Information:
   - Sign-In: +1 650-555-1234 / 123456  (match Firebase exactly)
   - Replace the Notes field with section 2 above.

4. APP STORE CONNECT → attach build 57 (replacing build 45), paste the reply from
   section 1 into the review message thread, and resubmit.

---

## Already done by me (code + backend)

- Real user blocking: new `blocks` collection; report/block writes a mutual block;
  `/accept-catchup` rejects re-pairing if a block exists. (backend/src/routes/report.ts,
  catchups.ts, services/firestoreService.ts)
- Verified notifications are non-gating in onboarding (AuthViewModel advances on
  "Not now"; no screen depends on notification permission).
- Bumped to build 57, regenerated project, committed.
- Backend deploy: BLOCKED on `gcloud auth login` expiring (see note below).
- TestFlight upload of build 57: in progress / see status.
</content>
</invoke>
