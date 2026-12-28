# We Should Catch Up (WSCU)

You say how long you're around, friends you've both agreed to catch up with hear about it a few at a
time, and the first one to tap is talking to you. Voice only, two people at a time, nothing to schedule.

What it does and why is in [docs/REBUILD.md](docs/REBUILD.md). App Store text is in
[docs/APP_STORE.md](docs/APP_STORE.md).

## What's here

| Folder | What it is |
|---|---|
| `WSCUCore/` | Everything the app decides, with no screens. Tested on any computer |
| `WeShouldCatchUp/` | The iPhone app: screens, voice, notifications, sign-in |
| `WSCUWidgets/` | Lock Screen status and the Control Center button |
| `Shared/` | Colours, type and the coffee cup, used by both of the above |
| `WSCUUITests/` | Walks every screen in the simulator and takes pictures |
| `backend/` | The server: matching, calls, invites, notifications |
| `test-friend/` | The voice of a test friend who answers calls, for trying the app with one phone |
| `ci/` | The automation, copied to `.github/workflows` by the setup script |

## On a new Mac

```bash
./scripts/new-mac.sh   # tools, website, Xcode's simulator, then opens the app
./scripts/run-ios.sh   # after that: build and open the app, with pretend friends
```

## Turn on the automation (once)

Nothing needs installing. Open [Google Cloud Shell](https://shell.cloud.google.com), signed in to Google as
the owner of the app's project, and paste:

```bash
git clone -b claude/exciting-johnson-1li7ih https://github.com/sayemmh/weshouldcatchup-ios && cd weshouldcatchup-ios && ./scripts/setup-automation.sh
```

It asks you to sign in to GitHub and for a key from App Store Connect. Then GitHub's Macs test every change,
the server goes live when a server change lands on `main`, and builds go to TestFlight. It deploys nothing
itself and is safe to run twice.

## Work on it

```bash
./scripts/check-ios.sh       # Mac with Xcode 26.2+: build, walk every screen, save pictures to build/check/screens
./scripts/check-backend.sh   # Node 22, Python 3 and Java 21: every server check
swift test --package-path WSCUCore
./scripts/design-lint.sh     # screens stay on the design system
```

To open the app in Xcode: `brew install xcodegen && xcodegen generate && open WeShouldCatchUp.xcodeproj`.
Without `GoogleService-Info.plist` a debug build runs against a pretend server with pretend friends, so
you can try every screen with no account. The Xcode project is generated from `project.yml`; change that
file, never the project.

## Put a build on TestFlight

Raise `CURRENT_PROJECT_VERSION` in `project.yml`, commit and push to a `claude/` branch. A Mac at GitHub builds,
signs and sends it. From `main`, start it by hand: Actions > TestFlight > Run workflow.

To do it on your own Mac instead, download `GoogleService-Info.plist` from the Firebase console into
`WeShouldCatchUp/` (Git ignores it) and run `./scripts/upload-testflight.sh`.

## If the server goes wrong

A deploy starts the new version without users, checks it answers, then switches. If you need to go back
afterwards, the end of the deploy log has the exact command. Everything that matters is stored in
Firestore, so restarting or switching versions never loses a call or a timer.
