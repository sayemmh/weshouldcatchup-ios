import Foundation
import Testing
@testable import WSCUCore

@MainActor @Suite struct SigningIn {
    @Test func someoneNewIsAskedForAName() async {
        let world = World()
        world.me(name: nil)
        await world.store.signedIn()
        #expect(world.store.phase == .needsName)
        #expect(await world.store.saveName("  ") == false)
        #expect(await world.store.saveName(" Alex "))
        #expect(world.store.phase == .ready)
        #expect(world.backend.body("POST /settings") == #"{"displayName":"Alex"}"#)
    }

    @Test func offlineAtLaunchCanBeRetried() async {
        let world = World()
        world.backend.isOffline = true
        await world.store.signedIn()
        #expect(world.store.phase == .unreachable)
        world.backend.isOffline = false
        await world.store.load()
        #expect(world.store.phase == .ready)
    }

    @Test func aDeviceTokenThatArrivesFirstIsSentAfterSignIn() async {
        let world = World()
        await world.store.gotDeviceToken("abc")
        #expect(world.backend.count("POST /device-token") == 0)
        await world.signIn()
        #expect(world.backend.body("POST /device-token") == #"{"token":"abc"}"#)
    }

    @Test func signingOutStopsBeingAroundAndDropsThisPhone() async {
        let world = World()
        world.me(around: world.aroundJSON())
        await world.signIn()
        await world.store.gotDeviceToken("abc")
        await world.store.prepareToSignOut()
        world.store.signedOut()
        #expect(world.backend.count("POST /around/stop") == 1)
        #expect(world.backend.count("POST /device-token/remove") == 1)
        #expect(world.store.around == nil && world.store.user == nil)
        #expect(world.status.current == nil)
    }

    @Test func aFreshTokenIsTriedOnceWhenSignInHasExpired() async {
        let world = World()
        world.backend.on("GET /me", 401, "{}")
        await #expect(throws: ServerError.self) { try await world.backend.server.me() }
        #expect(world.backend.count("GET /me") == 2)
    }
}

@MainActor @Suite struct BeingAround {
    @Test func startingShowsTheLockScreenStatus() async {
        let world = World()
        await world.signIn()
        world.backend.on("POST /around/start", 200, #"{"around":\#(world.aroundJSON())}"#)
        await world.store.goAround(minutes: 60)
        #expect(world.store.around?.openOffers.map(\.user.name) == ["Maya"])
        #expect(world.backend.body("POST /around/start") == #"{"durationMinutes":60}"#)
        #expect(world.status.current == AroundStatus(phase: .around, endsAt: world.time.now + 3600))
        #expect(world.store.user?.lastDurationMinutes == 60)
    }

    /// With notifications off, looking again is the only way to notice that someone answered.
    @Test func aCallThatStartsRightAfterGoingAroundIsNoticedInSeconds() async {
        let world = World()
        await world.signIn()
        let loop = Task { await world.store.keepFresh() }
        defer { loop.cancel() }
        await eventually("it has looked once") { world.backend.count("GET /me") >= 2 }
        await settle()
        world.time.advance(4)
        let idle = world.backend.count("GET /me")
        world.backend.on("POST /around/start", 200, #"{"around":\#(world.aroundJSON())}"#)
        await world.store.goAround(minutes: 60)
        await settle()
        world.time.advance(3)
        await eventually("it looks again") { world.backend.count("GET /me") > idle }
    }

    @Test func idleScreensLookOnlyNowAndThen() async {
        let world = World()
        await world.signIn()
        let loop = Task { await world.store.keepFresh() }
        defer { loop.cancel() }
        await eventually("it has looked once") { world.backend.count("GET /me") >= 2 }
        let before = world.backend.count("GET /me")
        for _ in 0..<6 {
            await settle()
            world.time.advance(3)
        }
        await settle()
        #expect(world.backend.count("GET /me") == before)
        await settle()
        world.time.advance(3)
        await eventually("about every 20 seconds") { world.backend.count("GET /me") > before }
    }

    @Test func stoppingNeverFailsSilently() async {
        let world = World()
        world.me(around: world.aroundJSON())
        await world.signIn()
        world.backend.on("POST /around/stop", 500, "{}")
        await world.store.stopAround()
        #expect(world.store.around != nil)
        #expect(world.store.notice?.text.contains("still showing as around") == true)
    }

    @Test func aSlowRefreshCannotUndoStopping() async {
        let world = World()
        world.me(around: world.aroundJSON())
        await world.signIn()
        world.backend.hold("GET /me")
        let slow = Task { await world.store.refresh() }
        await eventually("refresh is waiting") { world.backend.isWaiting("GET /me") }
        await world.store.stopAround()
        world.backend.release("GET /me")
        await slow.value
        #expect(world.store.around == nil)
    }

    @Test func timeUpAsksAndExtendingAnswers() async {
        let world = World()
        world.me(around: world.aroundJSON(endsIn: 0, checkIn: 60))
        await world.signIn()
        #expect(world.store.around?.isAsking(at: world.time.now) == true)
        #expect(world.status.current?.phase == .checkIn)
        #expect(world.status.current?.endDate == world.time.now + 60)
        world.backend.on("POST /around/extend", 200, #"{"around":\#(world.aroundJSON(endsIn: 1800))}"#)
        await world.store.stayLonger()
        #expect(world.backend.body("POST /around/extend") == #"{"minutes":30}"#)
        #expect(world.store.around?.isAsking(at: world.time.now) == false)
        #expect(world.status.current?.phase == .around)
    }

    @Test func extendingTooLateTurnsItOffHereToo() async {
        let world = World()
        world.me(around: world.aroundJSON(endsIn: 0, checkIn: 60))
        await world.signIn()
        world.backend.on("POST /around/extend", 409, #"{"error":{"code":"not_around","message":"Over"}}"#)
        await world.store.stayLonger()
        #expect(world.store.around == nil)
    }

    @Test func offlineItStillEndsOnTime() async {
        let world = World()
        world.me(around: world.aroundJSON(endsIn: 100))
        await world.signIn()
        world.backend.isOffline = true
        world.time.advance(150)
        await world.store.refresh()
        #expect(world.store.around != nil)
        world.time.advance(11)
        await world.store.refresh()
        #expect(world.store.around == nil)
        #expect(world.status.current == nil)
    }
}

@MainActor @Suite struct Offers {
    @Test func openingTheAppShowsAnOffer() async {
        let world = World()
        world.me(offers: world.offerJSON())
        await world.signIn()
        #expect(world.store.offer?.from.name == "Maya")
    }

    @Test func aClosedOfferStaysWhileTheyAreStillAround() async {
        let world = World()
        world.me(offers: world.offerJSON(aroundFor: 600))
        await world.signIn()
        world.me()
        world.time.advance(60)
        await world.store.refresh()
        #expect(world.store.offer != nil)
        world.time.advance(600)
        await world.store.refresh()
        #expect(world.store.offer == nil)
    }

    @Test func notNowDoesNotComeBack() async throws {
        let world = World()
        world.me(offers: world.offerJSON())
        await world.signIn()
        world.backend.on("POST /offers/o1/decline")
        await world.store.decline(try #require(world.store.offer))
        await world.store.refresh()
        #expect(world.store.offer == nil)
        #expect(world.backend.count("POST /offers/o1/decline") == 1)
    }

    @Test func losingTheRaceSaysSoAndLeavesNoCall() async throws {
        let world = World()
        world.me(offers: world.offerJSON())
        await world.signIn()
        world.backend.on("POST /offers/o1/accept", 409, #"{"error":{"code":"just_missed","message":"x"}}"#)
        await world.store.accept(try #require(world.store.offer))
        #expect(world.store.call == nil)
        #expect(world.store.notice?.text == "You just missed Maya.")
    }

    @Test func tappingANotificationWorksBeforeAnythingLoads() async {
        let world = World()
        world.allowCall("k1")
        world.backend.on("POST /offers/o1/accept", 200, world.callReply("k1"))
        await world.store.accept(offerId: "o1", friend: Person(id: "maya", name: "Maya"))
        #expect(world.store.call?.id == "k1")
        await eventually("joins the voice channel") { world.voice.joined.map(\.agoraChannel) == ["ch"] }
    }
}

@MainActor @Suite struct Calling {
    /// In a call with Maya, talking.
    private func talking(around: Bool = false) async -> World {
        let world = World()
        world.allowCall("k1")
        world.me(around: around ? world.aroundJSON() : "null", call: "k1")
        await world.signIn()
        await eventually("joins") { !world.voice.joined.isEmpty }
        world.voice.send(.joined)
        await eventually("waits") { world.store.call?.stage == .waiting }
        world.voice.send(.friendJoined)
        await eventually("talks") { world.store.call?.isLive == true }
        return world
    }

    @Test func aFriendTappingConnectsTheOneWhoIsAround() async {
        let world = await talking(around: true)
        await eventually("says it's in") { world.backend.count("POST /calls/k1/joined") == 1 }
        #expect(world.status.current?.phase == .talking)
        #expect(world.status.current?.friendName == "Maya")
    }

    @Test func hangingUpShowsHowLongItWasAndReturnsToAround() async {
        let world = await talking(around: true)
        world.time.advance(724)
        world.me(around: world.aroundJSON())
        await world.store.hangUp()
        #expect(world.store.ended?.seconds == 724)
        #expect(world.store.call == nil)
        #expect(world.store.around != nil)
        #expect(world.status.current?.phase == .around)
        #expect(world.voice.leaves == 1)
        #expect(world.backend.count("POST /calls/k1/end") == 1)
    }

    @Test func aStaleAnswerCannotPullMeBackIn() async {
        let world = await talking()
        await world.store.hangUp()
        await world.store.refresh()  // The server still lists the call.
        #expect(world.store.call == nil)
        #expect(world.voice.joined.count == 1)
    }

    @Test func theirHangUpEndsMineToo() async {
        let world = await talking()
        world.me()
        world.voice.send(.friendLeft)
        await eventually("notices") { world.store.call?.isReconnecting == true }
        for _ in 0..<5 where world.store.call != nil {
            try? await Task.sleep(for: .milliseconds(20))
            world.time.advance(2)
        }
        await eventually("ends") { world.store.ended != nil && world.store.call == nil }
    }

    @Test func aTunnelDoesNotEndTheCall() async {
        let world = await talking()
        world.voice.send(.friendLeft)
        await eventually("notices") { world.store.call?.isReconnecting == true }
        world.voice.send(.friendJoined)
        await eventually("recovers") { world.store.call?.isReconnecting == false }
        world.time.advance(20)
        try? await Task.sleep(for: .milliseconds(50))
        #expect(world.store.call?.isLive == true)
        #expect(world.store.ended == nil)
    }

    @Test func aFriendWhoNeverArrivesDoesNotTrapMe() async {
        let world = World()
        world.allowCall("k1")
        world.me(call: "k1")
        await world.signIn()
        await eventually("joins") { !world.voice.joined.isEmpty }
        world.voice.send(.joined)
        await eventually("waits") { world.store.call?.stage == .waiting }
        world.me()
        try? await Task.sleep(for: .milliseconds(50))
        world.time.advance(66)
        await eventually("gives up") { world.store.call == nil }
        #expect(world.store.ended == nil)
        #expect(world.store.notice?.text == "You just missed Maya.")
        await eventually("tells the server") { world.backend.count("POST /calls/k1/end") == 1 }
    }

    @Test func cancellingWhileConnectingEndsItQuietly() async {
        let world = World()
        world.allowCall("k1")
        world.me(offers: world.offerJSON())
        await world.signIn()
        world.backend.on("POST /offers/o1/accept", 200, world.callReply("k1"))
        world.backend.hold("POST /offers/o1/accept")
        let accepting = Task { await world.store.accept(world.store.offer!) }
        await eventually("asks") { world.backend.isWaiting("POST /offers/o1/accept") }
        await world.store.hangUp()
        world.backend.release("POST /offers/o1/accept")
        await accepting.value
        #expect(world.store.call == nil)
        #expect(world.store.notice == nil)
        #expect(world.voice.joined.isEmpty)
        await eventually("frees the friend") { world.backend.count("POST /calls/k1/end") == 1 }
    }

    @Test func noMicrophoneIsExplainedAndCanBeRetried() async {
        let world = World()
        world.allowCall("k1")
        world.voice.allowsMicrophone = false
        world.me(call: "k1")
        await world.signIn()
        await eventually("explains") { world.store.call?.stage == .microphoneOff }
        world.voice.allowsMicrophone = true
        world.store.retryCall()
        await eventually("joins") { world.voice.joined.count == 1 }
    }

    @Test func longCallsRenewTheirPass() async {
        let world = await talking()
        world.voice.send(.passExpiring)
        await eventually("renews") { world.voice.renewed == ["t1"] }
    }

    @Test func heartbeatsKeepTheCallAlive() async {
        let world = await talking()
        await eventually("says it's in") { world.backend.count("POST /calls/k1/joined") == 1 }
        #expect(world.backend.count("POST /calls/k1/heartbeat") == 0, "Both at once would collide on the server")
        for beat in 1...2 {
            await settle()
            world.time.advance(30)
            await eventually("beats") { world.backend.count("POST /calls/k1/heartbeat") == beat }
        }
    }

    @Test func aSlowServerDoesntHideThatMyFriendIsHere() async {
        let world = World()
        world.allowCall("k1")
        world.me(call: "k1")
        world.backend.hold("POST /calls/k1/joined")
        await world.signIn()
        await eventually("joins") { !world.voice.joined.isEmpty }
        world.voice.send(.joined)
        await eventually("asks the server") { world.backend.isWaiting("POST /calls/k1/joined") }
        world.voice.send(.friendJoined)
        await eventually("talks anyway") { world.store.call?.isLive == true }
        world.backend.release("POST /calls/k1/joined")
    }

    @Test func sayingImInIsRepeatedUntilTheServerHears() async {
        let world = World()
        world.allowCall("k1")
        world.me(call: "k1")
        world.backend.on("POST /calls/k1/joined", 503)
        await world.signIn()
        await eventually("joins") { !world.voice.joined.isEmpty }
        world.voice.send(.joined)
        await eventually("tries") { world.backend.count("POST /calls/k1/joined") == 1 }
        await settle()
        world.backend.on("POST /calls/k1/joined")
        world.time.advance(3)
        await eventually("tries again") { world.backend.count("POST /calls/k1/joined") == 2 }
        await settle()
        world.time.advance(3)
        await settle()
        #expect(world.backend.count("POST /calls/k1/joined") == 2)
    }

    @Test func muteAndSpeakerReachTheVoiceService() async {
        let world = await talking()
        world.store.toggleMute()
        world.store.toggleSpeaker()
        #expect(world.voice.muted && world.voice.speaker)
        #expect(world.store.call?.isMuted == true && world.store.call?.isSpeakerOn == true)
    }

    @Test func talkingToAFriendWhoJustStoppedSaysSo() async {
        let world = World()
        world.friends(mayaAround: true)
        await world.signIn()
        world.backend.on("POST /friends/c1/talk", 409, #"{"error":{"code":"just_missed","message":"x"}}"#)
        await world.store.talk(to: world.store.friendsList.friends[0])
        #expect(world.store.call == nil)
        #expect(world.store.notice?.text == "Maya isn't around any more.")
    }
}

@MainActor @Suite struct Inviting {
    @Test func aTappedLinkWaitsForSignUp() async {
        let world = World()
        world.me(name: nil)
        world.backend.on("GET /public/invites/tok123", 200, #"{"inviterName":"Maya","kind":"personal"}"#)
        await world.store.openInvite(token: "tok123")
        #expect(world.store.pendingInvite == nil)
        await world.store.signedIn()
        #expect(world.store.pendingInvite == nil)
        _ = await world.store.saveName("Alex")
        #expect(world.store.pendingInvite?.info.inviterName == "Maya")
        world.backend.on("POST /invites/tok123/accept")
        await world.store.answerInvite(yes: true)
        #expect(world.store.pendingInvite == nil)
        #expect(world.local.string("pendingInviteToken") == nil)
    }

    @Test func aFailedAcceptKeepsTheInvite() async {
        let world = World()
        await world.signIn()
        world.backend.on("GET /public/invites/tok123", 200, #"{"inviterName":"Maya","kind":"personal"}"#)
        await world.store.openInvite(token: "tok123")
        world.backend.isOffline = true
        await world.store.answerInvite(yes: true)
        #expect(world.store.pendingInvite != nil)
        #expect(world.store.notice?.text == ServerError.offline.message)
    }

    @Test func anExpiredLinkIsExplained() async {
        let world = World()
        await world.signIn()
        world.backend.on("GET /public/invites/tok123", 410, #"{"error":{"code":"expired","message":"x"}}"#)
        await world.store.openInvite(token: "tok123")
        #expect(world.store.pendingInvite == nil)
        #expect(world.store.notice?.text.contains("run out") == true)
    }

    @Test func contactsAreSentInBatchesAndFriendsLeftOut() async {
        let world = World()
        await world.signIn()
        world.backend.on("POST /contacts/match", 200, #"{"matches":[{"hash":"h1","userId":"maya","name":"Maya"},{"hash":"h2","userId":"noor","name":"N"}]}"#)
        var names = ["h1": "Maya M", "h2": "Noor from work"]
        for index in 0..<1200 { names["x\(index)"] = "Someone" }
        let people = await world.store.peopleAlreadyHere(names: names)
        #expect(people == [KnownPerson(userId: "noor", name: "Noor from work")])
        #expect(world.backend.count("POST /contacts/match") == 2)

        // The server only allows a few checks an hour, so looking again soon doesn't ask again.
        #expect(await world.store.peopleAlreadyHere(names: names) == people)
        #expect(world.backend.count("POST /contacts/match") == 2)
        world.time.advance(1801)
        _ = await world.store.peopleAlreadyHere(names: names)
        #expect(world.backend.count("POST /contacts/match") == 4)
    }

    @Test func aSettingThatFailsToSaveGoesBack() async {
        let world = World()
        await world.signIn()
        world.backend.on("POST /settings", 500, "{}")
        #expect(await world.store.setDailyLimit(9) == false)
        #expect(world.store.user?.dailyLimit == 4)
    }
}

@MainActor @Suite struct Demo {
    @Test func theWholeLoopRunsWithNoBackend() async {
        let time = ManualTime()
        let demo = DemoServer(now: { time.now })
        let store = AppStore(server: demo, voice: DemoVoice(delay: 0), status: FakeStatus(), local: MemoryStore(), ticker: time.ticker)
        await store.signedIn()
        await store.goAround(minutes: 30)
        #expect(store.around?.openOffers.count == 1)
        time.advance(16)
        await store.refresh()
        #expect(store.around?.openOffers.count == 2)
        time.advance(5)
        await store.refresh()
        await eventually("talks") { store.call?.isLive == true }
        time.advance(125)
        await store.hangUp()
        #expect(store.ended?.seconds == 125)
        #expect(store.around != nil)
        #expect(store.friend(for: DemoServer.maya)?.isResting(at: time.now) == true)
        time.advance(3600)
        await store.refresh()
        #expect(store.around == nil)
    }
}
