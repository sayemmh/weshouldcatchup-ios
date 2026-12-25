# App Store kit

Text to paste into App Store Connect. Check every claim against the build you send.

## Why the last one was rejected

| Guideline | What Apple said | What answers it now |
|---|---|---|
| 2.1 | The demo login didn't work | A test login that is checked on a device the same day, plus a test friend who answers, so one reviewer can have a whole call |
| 4.5.4 | The app needed notifications | Asked after sign-up with "Not now". Everything works without them |
| 1.2 | Not enough protection from abuse | Terms at sign-up, report, block, remove, and reports emailed to the owner |

## Name and text

**Name:** We Should Catch Up
**Subtitle (30):** Talk to a friend right now
**Keywords (100):** `voice call,friends,catch up,keep in touch,reconnect,talk,phone call,long distance,calling`

**Promotional text (170):** You keep saying "we should catch up." Say when you're around, and a friend who is too can be talking to you in seconds.

**Description:**

> For the friends you keep meaning to call.
>
> Say how long you're around: fifteen minutes on a walk, an hour of dishes. Friends you've both agreed to
> catch up with hear about it a few at a time, and the first one to tap is talking to you.
>
> • Nothing to schedule. No calendars, no "does Thursday work?"
> • It turns itself off. Your time runs out, or you tap Stop on the Lock Screen.
> • It stays quiet. Four notifications a day at most to start with, none while a Focus is on, and none in
>   hours you choose.
> • Only people you both said yes to. No feed, no strangers, no photos, no follower counts.
> • You'll meet again. After a call, that friend comes back around in a month, or whenever you two like.
>
> Invite one person you've been meaning to call. That's all it takes to start.

**Support:** https://weshouldcatchup.app/support
**Privacy:** https://weshouldcatchup.app/privacy

## Notes for the reviewer

> Sign in with the test number and code in the Sign-In fields. No real text message is sent. Enter any name.
>
> The account already has a friend called "Test friend", a test service that answers calls. Choose a time and
> tap "I'm around." Within about 15 seconds it answers and a voice call starts. Allow the microphone when
> asked. It greets you and plays back what you say.
>
> A minute after you hang up, it is around for you, so you can see that notification too.
>
> Notifications and contacts are optional. Tap "Not now" and everything still works.
>
> Calls are only possible between two people who have both agreed. To report, block or remove someone: Friends, then
> tap their name. To delete the account: Settings, Delete your account.
>
> Background audio is used only during a voice call.

Put the test number and code only in App Store Connect, never in this repository.

## Privacy answers

Collected and linked to the person, never used for tracking: phone number (sign-in), name (shown to
friends), contacts (scrambled numbers, checked and not kept), user and device identifiers (sign-in and
notifications), product interaction (calls: who, when, how long; never the audio), and other user content
(what someone writes in a report).
These must match `WeShouldCatchUp/Resources/PrivacyInfo.xcprivacy`.

## Before sending

- [ ] The test account has opened the test friend's link, and its limit is the usual 4
- [ ] The test login works on a real iPhone today, all the way through a call with the test friend
- [ ] Someone reads the report emails, within a day
- [ ] The Terms page says abuse isn't tolerated, and all three pages open
- [ ] Age rating questionnaire answered
- [ ] Screenshots are of this build (`scripts/check-ios.sh` makes them)
- [ ] Release set to manual
