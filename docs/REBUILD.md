# WSCU rebuild: decisions and spec

This is the source of truth. Decisions marked **Owner** came
from the December 2026 product interview. Lines marked *Default* are engineering choices the
owner has not ruled on; change them freely.

## The product in one sentence

You say how long you're around, friends you've both agreed to catch up with hear about it a few
at a time, and the first one to tap is talking to you.

## Decisions

| Area | Decision |
|---|---|
| Path (Owner) | Rebuild, prove it with about 10 pairs of real friends, then submit to Apple |
| Ambition (Owner) | Prove people come back, then decide on a business. No payments now |
| Around (Owner) | You choose how long. A Lock Screen status shows it is on, and stopping is easy |
| Ending (Owner) | When time is up it asks whether to extend. No answer in about a minute turns it off. It never sits on unnoticed |
| Who hears (Owner) | One friend, then the next 15 seconds later, and onward. At most 3 offers open; each closes after 45 seconds |
| Choosing (Owner) | No "ask Maya" button. The app picks; the surprise is the point |
| Visibility (Owner) | Friends you've both agreed to can see that you're around and tap to talk |
| Nobody free (Owner) | Nothing happens. It ends quietly |
| After a call (Owner) | The friend returns by themselves on a rhythm, such as monthly |
| Ringing (Owner) | No CallKit, no slide-to-answer. Notifications you tap to join |
| Daily limit (Owner) | Starts at 4 "a friend is around" notifications a day, across all friends. Each person can change it |
| Quiet (Owner) | Respect Focus. No default quiet hours; people set any times they never want notifications |
| Follow-ups (Owner) | At most one "you two just missed each other" a week. No "Missed Maya" messages |
| Invites (Owner) | Friends must install the app. A personal link per friend, plus one reusable link where the owner approves each person |
| After the call (Owner) | Suggest the next friend to invite |
| Contacts (Owner) | Show which contacts are already here |
| First run (Owner) | Explain, then sign up. The explanation must be much better than today |
| Login (Owner) | Phone number only |
| Icon name (Owner) | WSCU |
| Look (Owner) | Quiet and minimal, in coffee colours: catching up over a cup of coffee. See Design |
| Platform (Owner) | iOS 18 and later |
| Test friend (Owner) | One iPhone available, so a server-side friend that answers calls. App Review uses it too |
| A friend taps (Owner) | If you're around with the app open, you're connected straight away, with a sound first. You already said you're free |
| Server (Owner) | One copy always awake, about $44 a month, so offers go out on time and the app always opens quickly |
| Late taps (*Default*) | Tapping an offer after it closed still connects if that friend is still around and free |
| Rhythm (*Default*) | 30 days. If the two people chose differently, the longer gap wins |
| Repeat pings (*Default*) | The same friend can notify you at most once a day unless you are around too |
| Durations (*Default*) | Turn the dial: 15 minutes to 2 hours in 15-minute steps, starting at 1 hour; the last choice is remembered |

## Matching rules

These are the invariants the tests assert.

1. While someone is around, a new offer goes out every 15 seconds while fewer than 3 are open.
   An offer closes 45 seconds after it was sent.
2. Order: friends who are around too, then never talked, then longest since you talked.
3. A friend is skipped when: blocked, removed or pending; resting (rhythm not elapsed); in a
   call; already holding an open offer from anyone; already offered in this session; or has no
   device token.
4. A friend who is not around is also skipped when: at their daily limit; inside their
   do-not-notify times; or already notified by this person today. "Today" is the recipient's
   local day.
5. A person is in at most one call. Accepting is a transaction; the loser of a race gets a clear
   "just missed" answer, never a second channel.
6. A pair counts as having talked only after **both** joined the voice channel.
7. When a call starts, every other open offer from either person closes.
8. After a call, anyone whose around time has not run out goes back to being around, with the
   list of already-offered friends kept.
9. A call that never connects within 60 seconds is `missed`; one with no heartbeat for 90 seconds
   is ended. Nobody can be stuck in a call.
10. At the end time: send the check-in, stop sending offers, wait 60 seconds, then turn off. If a
    call is in progress, just end the around time when the call ends.
11. All limits and timers live in Firestore, so a restart or a second server instance changes
    nothing.

## Backend contract

All routes need a Firebase ID token except `GET /health`, `POST /waitlist-signup` and
`GET /public/invites/:token`. Errors are `{ "error": { "code": string, "message": string } }`.
Times are ISO 8601 in UTC with milliseconds.

**Me**
- `GET /me` → `{ user, around, call }`
  - `user`: `{ id, displayName, dailyLimit, quietTimes, timezone, lastDurationMinutes, discoverable }`
  - `around`: `null | { sessionId, startedAt, endsAt, checkInExpiresAt, openOffers }`
    - `openOffers`: `[{ offerId, user: { id, name }, sentAt, closesAt }]`, oldest first
  - `call`: `null | { callId, state, otherUser: { id, name } }`
- `GET /me` also returns `incomingOffers`: `[{ offerId, from: { id, name }, sentAt, closesAt, aroundUntil }]`, so opening
  the app from its icon never loses an offer
- `POST /settings` any of `{ displayName, dailyLimit (0-20), quietTimes, timezone, discoverable }`
  - `quietTimes`: `[{ startMinute, endMinute, days }]`, minutes after local midnight, days 0 (Sunday) to 6. A range may cross midnight and belongs to the day it starts
- `POST /device-token { token }`, `POST /device-token/remove`
- `POST /delete-account`

**Around**
- `POST /around/start { durationMinutes (15-240) }` → `{ around }`
- `POST /around/extend { minutes }` → `{ around }`
- `POST /around/stop` → `{ around: null }`
- `POST /around/activity-token { token }`: ActivityKit push token for the Lock Screen status

**Friends**
- `GET /friends` → `{ friends: [{ catchupId, user: { id, name }, isAround, aroundUntil, lastTalkedAt, callCount, rhythmDays, returnsAt }], invites, requests }`. `requests` are `{ catchupId, user, direction: "incoming" | "outgoing" }`
- `POST /friends/:catchupId/rhythm { days }` (0 means no rest)
- `POST /friends/:catchupId/remove`
- `POST /friends/:catchupId/talk` → `{ call }`, only while that friend is around
- `POST /friends/:catchupId/report { reason, details?, block }`
- `POST /blocks { userId }`, `GET /blocks` → `{ blocks: [{ id, name }] }`, `POST /blocks/:userId/remove`

**Offers and calls**
- `POST /offers/:offerId/accept` → `{ call }`, or 409 `just_missed`
- `POST /offers/:offerId/decline`
- `POST /calls/:callId/join` → `{ callId, agoraChannel, agoraToken, uid, expiresAt, otherUser }` (also renews the token)
- `POST /calls/:callId/joined`, `/heartbeat` (every 30 s), `/end`
- `GET /calls/history`, connected calls only

**Invites and contacts**
- `POST /invites { name?, phoneHash? }` → `{ token, url }`; `POST /invites/:token/cancel`
- `GET /public/invites/:token` → `{ inviterName, kind }`
- `POST /invites/:token/accept`: a personal link makes you friends; the reusable link sends a request
- `GET /my-link`, `POST /my-link/reset`
- `POST /requests/:catchupId/approve`, `/decline`
- `GET /invites/incoming` → `{ invites: [{ token, inviterName }] }`: invites addressed to my verified phone number
- `POST /contacts/match { hashes }` (1000 at a time, 20 times an hour) → `{ matches: [{ hash, userId, name }] }`
- `POST /friends/request { userId }`: one person at a time

`phoneHash` is SHA-256 of the E.164 number. The server stores only a keyed hash of that.
Invite tokens are random, separate from pair IDs, and personal ones expire after 60 days. A week later
Firestore deletes them, with the name and scrambled number in them.

## Notifications

| Type | Copy | Level | Limit |
|---|---|---|---|
| `offer` | "{name}'s around. Got a few minutes?" | Active, sound. Focus can silence it | Daily limit, quiet times |
| `offer_closed` | Silent: removes the offer from the Lock Screen | Background | |
| `call_ready` | "{name}'s in. Tap to talk." | Time-sensitive: the person asked for this minutes ago | |
| `check_in` | "Still around? Answer in a minute or we'll turn it off." | Time-sensitive, Extend and Stop buttons | One per end time |
| `invite_accepted`, `friend_request` | "{name} is in. You'll hear when they're around." / "{name} wants to catch up with you." | Active | |
| `just_missed` | "You and {name} were both around but missed each other." | Passive | One a week, quiet times |
| `state_changed` | Silent refresh | Background | |

## Lock Screen status

A Live Activity shows the time left, with Stop and 30 more minutes. The server updates it through
FCM when the time is extended, the check-in starts, a call starts or ends, and it ends the activity
when around time is over. Its content state is
`{ "phase": "around" | "checkIn" | "talking", "endsAt": <unix seconds>, "friendName": string | null }`.
If a push never arrives, the activity goes stale at the end time and asks the question by itself.

## Design

- The hero is a coffee cup seen from above, inside a 60-mark dial. Turning the dial fills the cup's
  hour. A full cup means there is time; empty cups mean you have talked, or a seat kept for you on an
  invite. Two cups always sit at an angle and in different sizes: side by side, they look like eyes.
- Light screens are for choosing (milk). Dark screens mean something is live: around or talking
  (espresso). One warm accent, caramel, marks people and time.
- Type is Inter Tight, large and tight, medium weight. One idea and one main button per screen, at the
  bottom where a thumb is.
- No photos of friends, no badges, no red dots, no cards.
- Colours: milk `FAF6F1`, espresso `22130C`, coffee `43261A`, crema `C98A4F`, caramel `E0A15E`, line
  `DCCBB9`, muted text on milk `75604F`, muted text on espresso `CDB9A6`.
- App icon: the cup from above, with a handle that reads as a speech-bubble tail.

## Test friend

Someone called "Test friend" who always answers, so one person with one phone can try everything.
Added by opening its private link; the setup script prints it.

- It approves everyone who opens its link, and is ready to talk again right after a call.
- When you're around, it answers your offer after 3 seconds, joins the call, greets you, and plays back
  what you say. It leaves when you do, or after about 3 minutes.
- A minute after such a call it is around for 2 minutes, only for you, so you get a real "friend is
  around" notification to answer. Answering that one does not lead to another.
- Its notifications don't count toward your daily limit, and it can notify you more than once a day.
  Quiet times and a limit of 0 still hold. Its own limits never stop it from hearing about you.
- It takes one call at a time, like anyone.
- `backend/src/engine/testFriend.ts` plays the phone. `test-friend/` is its voice: a separate service
  with no secrets and no access, which gets a token for one call at a time. If the server restarts during
  a call with it, that call ends.
- It is off unless `TEST_FRIEND_URL` and `TEST_FRIEND_LINK` are both set.

## Code layout

- `WSCUCore/`: Swift package with no Apple UI or Firebase. Models, API client, the app's state
  machine and a pretend server. Tests run on Linux and macOS with `swift test`.
- `WeShouldCatchUp/`: SwiftUI screens, voice, push and sign-in.
- `WSCUWidgets/`: Lock Screen status and the Control Center button.

## Phases

1. Matching, calls and notifications on the server, with simulated-day tests
2. Design direction chosen from three mockups (done: quiet, with coffee)
3. iOS app: explanation and sign-up, home, call, after-call, settings, Lock Screen status and controls
4. Invites, contacts, reusable link, invite web page
5. Test friend that answers calls; device tests; accessibility pass
6. TestFlight with 10 pairs; measure calls per pair per week and week-4 return
7. App Store submission with accurate notes and a working demo
