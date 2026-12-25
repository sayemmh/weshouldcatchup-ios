import Foundation
import Observation

// MARK: - What the store needs from the phone

public enum VoiceEvent: Equatable, Sendable {
    case joined
    case friendJoined
    case friendLeft
    /// The voice pass runs out soon and needs replacing.
    case passExpiring
    case reconnecting
    case reconnected
    case failed
}

@MainActor public protocol Voice: AnyObject {
    /// Asks for the microphone if needed. False means the person said no.
    func requestMicrophone() async -> Bool
    /// Joins the channel. Events arrive on the returned stream until `leave`.
    func join(_ pass: VoicePass) -> AsyncStream<VoiceEvent>
    func renew(token: String)
    func leave()
    func setMuted(_ muted: Bool)
    func setSpeaker(_ on: Bool)
}

/// The Lock Screen status. Nil takes it away.
@MainActor public protocol StatusDisplay: AnyObject {
    func show(_ status: AroundStatus?)
}

/// Small facts kept on the phone between launches.
@MainActor public protocol LocalStore: AnyObject {
    func string(_ key: String) -> String?
    func set(_ value: String?, for key: String)
}

@MainActor public final class MemoryStore: LocalStore {
    private var values: [String: String]
    public init(_ values: [String: String] = [:]) { self.values = values }
    public func string(_ key: String) -> String? { values[key] }
    public func set(_ value: String?, for key: String) { values[key] = value }
}

/// Time, replaceable in tests.
public struct Ticker: Sendable {
    public var now: @Sendable () -> Date
    public var sleep: @Sendable (TimeInterval) async throws -> Void

    public init(now: @escaping @Sendable () -> Date, sleep: @escaping @Sendable (TimeInterval) async throws -> Void) {
        self.now = now
        self.sleep = sleep
    }

    public static let live = Ticker(now: { Date() }, sleep: { try await Task.sleep(for: .seconds($0)) })
}

// MARK: - The store

/// The one source of truth for what's on screen.
///
/// The backend owns the facts (am I around, who's been offered, is there a call) and the store
/// mirrors them. Pushes only say "look again"; losing one costs a few seconds, never a call.
@MainActor @Observable public final class AppStore {

    public enum Phase: Equatable, Sendable {
        case starting
        case signedOut
        /// Signed in, but the server couldn't be reached yet.
        case unreachable
        case needsName
        case ready
    }

    public struct Call: Equatable, Sendable {
        public enum Stage: Equatable, Sendable {
            case connecting
            /// I'm in, my friend isn't yet.
            case waiting
            case talking(since: Date)
            case microphoneOff
            case failed
        }
        public var id: String
        public var friend: Person
        public var stage: Stage
        public var isMuted = false
        public var isSpeakerOn = false
        public var isReconnecting = false

        public var isLive: Bool { if case .talking = stage { true } else { false } }
    }

    public struct Ended: Equatable, Sendable, Identifiable {
        public var callId: String
        public var friend: Person
        public var seconds: Int
        public var id: String { callId }
    }

    public struct Notice: Equatable, Sendable, Identifiable {
        public let id: UUID
        public let text: String
        public init(_ text: String) { id = UUID(); self.text = text }
    }

    public struct PendingInvite: Equatable, Sendable, Identifiable {
        public var token: String
        public var info: InviteInfo
        public var id: String { token }
    }

    public private(set) var phase: Phase = .starting
    public private(set) var user: UserProfile?
    public private(set) var around: Around?
    public private(set) var friendsList = FriendsList()
    public private(set) var hasLoadedFriends = false
    /// A friend is around and offering to talk. Shown until answered or gone.
    public private(set) var offer: IncomingOffer?
    public private(set) var call: Call?
    public private(set) var ended: Ended?
    public private(set) var pendingInvite: PendingInvite?
    public var notice: Notice?
    public private(set) var isChangingAround = false

    @ObservationIgnored private let server: any Server
    @ObservationIgnored private let voice: any Voice
    @ObservationIgnored private let status: any StatusDisplay
    @ObservationIgnored private let local: any LocalStore
    @ObservationIgnored private let ticker: Ticker
    @ObservationIgnored private let timezone: @Sendable () -> String

    @ObservationIgnored private var callTasks: [Task<Void, Never>] = []
    /// Tells the server I'm on the call. Only ever one.
    @ObservationIgnored private var presence: Task<Void, Never>?
    /// Calls I've left, so a slow answer from the server can't pull me back in.
    @ObservationIgnored private var leftCalls: Set<String> = []
    @ObservationIgnored private var answeredOffers: Set<String> = []
    /// Bumped by every change I make, so a refresh that started earlier can't undo it.
    @ObservationIgnored private var revision = 0
    @ObservationIgnored private var isSignedIn = false
    @ObservationIgnored private var deviceToken: String?
    @ObservationIgnored private var contactCheck: (at: Date, hashes: [String], matches: [ContactMatch])?

    private enum Key {
        static let invite = "pendingInviteToken"
        static let setupDone = "setupDone"
    }

    public init(
        server: any Server, voice: any Voice, status: any StatusDisplay, local: any LocalStore,
        ticker: Ticker = .live, timezone: @escaping @Sendable () -> String = { TimeZone.current.identifier }
    ) {
        self.server = server
        self.voice = voice
        self.status = status
        self.local = local
        self.ticker = ticker
        self.timezone = timezone
    }

    public var now: Date { ticker.now() }

    // MARK: Signing in and out

    public func signedIn() async {
        guard !isSignedIn else { return }
        isSignedIn = true
        phase = .starting
        await load()
    }

    /// Fetches everything. Also the "Try again" button.
    public func load() async {
        guard isSignedIn else { return }
        do {
            let me = try await server.me()
            guard isSignedIn else { return }
            apply(me)
            phase = me.user.hasName ? .ready : .needsName
            await syncTimezone()
            await sendDeviceToken()
            await refreshFriends()
            await openSavedInvite()
        } catch {
            if case .starting = phase { phase = .unreachable }
        }
    }

    public func signedOut() {
        isSignedIn = false
        tearDownCall()
        phase = .signedOut
        user = nil
        around = nil
        friendsList = FriendsList()
        hasLoadedFriends = false
        offer = nil
        ended = nil
        pendingInvite = nil
        leftCalls = []
        answeredOffers = []
        contactCheck = nil
        local.set(nil, for: Key.setupDone)
        status.show(nil)
    }

    /// Everything that has to happen on the server before sign-out: nobody should still hear
    /// that I'm around, and this phone should stop getting my notifications.
    public func prepareToSignOut() async {
        await hangUp()
        if around != nil { try? await server.stopAround() }
        if let deviceToken { try? await server.removeDeviceToken(deviceToken) }
    }

    public func deleteAccount() async -> Bool {
        do {
            try await server.deleteAccount()
            return true
        } catch {
            tell(error)
            return false
        }
    }

    public func saveName(_ name: String) async -> Bool {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        guard await change({ try await self.server.updateSettings(SettingsChange(displayName: trimmed)) }) else { return false }
        user?.displayName = trimmed
        if phase == .needsName { phase = .ready }
        await openSavedInvite()
        return true
    }

    /// Whether the first-run steps after the name (first friend, notifications) are done.
    public var isSetupDone: Bool {
        access(keyPath: \.isSetupDone)
        return local.string(Key.setupDone) != nil
    }

    public func finishSetup() {
        withMutation(keyPath: \.isSetupDone) { local.set("yes", for: Key.setupDone) }
    }

    public func gotDeviceToken(_ token: String) async {
        deviceToken = token
        await sendDeviceToken()
    }

    private func sendDeviceToken() async {
        guard isSignedIn, let deviceToken else { return }
        try? await server.saveDeviceToken(deviceToken)
    }

    private func syncTimezone() async {
        let current = timezone()
        guard let user, user.timezone != current else { return }
        if (try? await server.updateSettings(SettingsChange(timezone: current))) != nil { self.user?.timezone = current }
    }

    // MARK: Staying up to date

    /// Runs while the app is on screen. Quick while something is happening, slow otherwise.
    public func keepFresh() async {
        while !Task.isCancelled {
            await refresh()
            // Look up often even while idle: tapping "I'm around" must not wait out a long sleep.
            var waited = 0.0
            repeat {
                do { try await ticker.sleep(3) } catch { return }
                waited += 3
            } while waited < 20 && around == nil && call == nil && offer == nil
        }
    }

    public func refresh() async {
        guard isSignedIn, phase == .ready || phase == .needsName else { return }
        let started = revision
        guard let me = try? await server.me(), isSignedIn else {
            expireAroundIfOver()
            return
        }
        guard started == revision else { return }
        apply(me)
        if phase == .ready { await refreshFriends() }
    }

    public func refreshFriends() async {
        guard let list = try? await server.friends(), isSignedIn else { return }
        friendsList = list
        hasLoadedFriends = true
    }

    private func apply(_ me: Me) {
        user = me.user
        setAround(me.around)

        if let live = me.incomingOffers.first(where: { !answeredOffers.contains($0.offerId) }) {
            offer = live
        } else if let shown = offer, !me.incomingOffers.contains(where: { $0.offerId == shown.offerId }) {
            // It closed on the server. A late tap still works while they're around, so keep it
            // until they aren't.
            if (shown.aroundUntil ?? shown.closesAt) <= now { offer = nil }
        }

        if let summary = me.call, !leftCalls.contains(summary.callId) {
            if call == nil { enter(summary) }
        } else if let current = call, me.call == nil, current.stage != .connecting {
            finishCall(tellServer: false)
        }
    }

    private func setAround(_ next: Around?) {
        around = next
        guard let next else {
            status.show(nil)
            return
        }
        if let call, call.isLive {
            status.show(AroundStatus(phase: .talking, endsAt: next.endsAt, friendName: call.friend.name))
        } else if let deadline = next.checkInExpiresAt {
            status.show(AroundStatus(phase: .checkIn, endsAt: deadline))
        } else {
            status.show(AroundStatus(phase: .around, endsAt: next.endsAt))
        }
    }

    /// Offline is not a reason to look available forever.
    private func expireAroundIfOver() {
        if let around, call == nil, now >= around.latestEnd { setAround(nil) }
    }

    public func handle(_ event: PushEvent) async {
        switch event {
        case .offer, .callReady, .checkIn, .stateChanged, .justMissed:
            await refresh()
        case .offerClosed(let offerId):
            if offer?.offerId == offerId, (offer?.aroundUntil ?? .distantPast) <= now { offer = nil }
            await refresh()
        case .friendsChanged:
            await refreshFriends()
        }
    }

    // MARK: Being around

    public func goAround(minutes: Int) async {
        await changeAround("Couldn't let your friends know. Try again.") {
            let around = try await self.server.startAround(minutes: minutes)
            self.user?.lastDurationMinutes = minutes
            return around
        }
    }

    public func stayLonger(minutes: Int = PushEvent.extendMinutes) async {
        await changeAround("Couldn't add time. Try again.") { try await self.server.extendAround(minutes: minutes) }
    }

    public func stopAround() async {
        await changeAround("You're still showing as around. Check your connection and try again.") {
            try await self.server.stopAround()
            return nil
        }
    }

    private func changeAround(_ failure: String, _ work: @MainActor () async throws -> Around?) async {
        guard !isChangingAround else { return }
        isChangingAround = true
        defer { isChangingAround = false }
        revision += 1
        do {
            let next = try await work()
            revision += 1
            setAround(next)
        } catch let error as ServerError where error.code == "not_around" {
            setAround(nil)
        } catch {
            notice = Notice(failure)
        }
    }

    public func gotActivityToken(_ token: String) async {
        guard around != nil else { return }
        try? await server.saveActivityToken(token)
    }

    // MARK: Offers

    public func accept(_ offer: IncomingOffer) async { await accept(offerId: offer.offerId, friend: offer.from) }

    /// Also used straight from a tapped notification, before the app has loaded anything.
    public func accept(offerId: String, friend: Person) async {
        guard call == nil else { return }
        answeredOffers.insert(offerId)
        offer = nil
        call = Call(id: "", friend: friend, stage: .connecting)
        do {
            begin(try await server.acceptOffer(offerId))
        } catch {
            abandonStart(error, missed: "You just missed \(friend.name).")
        }
    }

    public func decline(_ offer: IncomingOffer) async {
        self.offer = nil
        await decline(offerId: offer.offerId)
    }

    public func decline(offerId: String) async {
        answeredOffers.insert(offerId)
        if offer?.offerId == offerId { offer = nil }
        try? await server.declineOffer(offerId)
    }

    public func talk(to friend: Friend) async {
        guard call == nil else { return }
        call = Call(id: "", friend: friend.user, stage: .connecting)
        do {
            begin(try await server.talk(catchupId: friend.catchupId))
        } catch {
            abandonStart(error, missed: "\(friend.user.name) isn't around any more.")
        }
    }

    private func begin(_ summary: CallSummary) {
        revision += 1
        // Hung up while the server was still answering.
        guard let current = call, current.id.isEmpty else {
            leftCalls.insert(summary.callId)
            Task { try? await server.endCall(summary.callId) }
            return
        }
        call = nil
        enter(summary)
    }

    private func abandonStart(_ error: any Error, missed: String) {
        guard call?.id.isEmpty == true else { return }
        call = nil
        guard let error = error as? ServerError else { return }
        notice = Notice([409, 404, 410].contains(error.status) ? missed : error.message)
    }

    // MARK: Calls

    private func enter(_ summary: CallSummary) {
        guard call == nil, !leftCalls.contains(summary.callId) else { return }
        offer = nil
        ended = nil
        call = Call(id: summary.callId, friend: summary.otherUser, stage: .connecting)
        callTasks.append(Task { await connect(summary.callId) })
    }

    private func isCurrent(_ callId: String) -> Bool { call?.id == callId && !Task.isCancelled }

    private func connect(_ callId: String) async {
        guard await voice.requestMicrophone() else {
            if isCurrent(callId) { call?.stage = .microphoneOff }
            return
        }
        guard isCurrent(callId) else { return }
        let pass: VoicePass
        do {
            pass = try await server.joinCall(callId)
        } catch {
            guard isCurrent(callId) else { return }
            if let error = error as? ServerError, [404, 409, 410].contains(error.status) {
                finishCall(tellServer: false)
            } else {
                call?.stage = .failed
            }
            return
        }
        guard isCurrent(callId) else { return }
        for await event in voice.join(pass) {
            guard isCurrent(callId) else { return }
            handle(event, callId: callId)
        }
    }

    /// Never waits for the server: what I hear is the truth, however slow the connection is.
    private func handle(_ event: VoiceEvent, callId: String) {
        switch event {
        case .joined:
            if call?.stage == .connecting {
                call?.stage = .waiting
                callTasks.append(Task { await giveUpWaiting(callId) })
            }
            voice.setSpeaker(call?.isSpeakerOn ?? false)
            presence?.cancel()
            presence = Task { await reportPresence(callId) }
        case .friendJoined:
            call?.isReconnecting = false
            if call?.isLive == false { call?.stage = .talking(since: now) }
            if let around { setAround(around) }
        case .friendLeft:
            // They hung up, or walked through a tunnel. The server knows which.
            call?.isReconnecting = true
            callTasks.append(Task { await waitForReturn(callId) })
        case .passExpiring:
            callTasks.append(Task {
                if let pass = try? await server.joinCall(callId), isCurrent(callId) { voice.renew(token: pass.agoraToken) }
            })
        case .reconnecting:
            call?.isReconnecting = true
        case .reconnected:
            call?.isReconnecting = false
        case .failed:
            if call?.isLive == true { finishCall(tellServer: true) } else { call?.stage = .failed }
        }
    }

    /// Says I'm in until the server has heard, or it would call this a missed call. After that,
    /// says I'm still here. One at a time, because they change the same record.
    private func reportPresence(_ callId: String) async {
        while isCurrent(callId) {
            do {
                try await server.reportJoined(callId)
                break
            } catch let error as ServerError where (400..<500).contains(error.status) {
                break
            } catch {
                do { try await ticker.sleep(3) } catch { return }
            }
        }
        while isCurrent(callId) {
            do { try await ticker.sleep(30) } catch { return }
            if isCurrent(callId) { try? await server.heartbeat(callId) }
        }
    }

    /// The server marks a call missed after 60 seconds; this covers being offline too.
    private func giveUpWaiting(_ callId: String) async {
        do { try await ticker.sleep(65) } catch { return }
        if isCurrent(callId), call?.stage == .waiting { finishCall(tellServer: true) }
    }

    private func waitForReturn(_ callId: String) async {
        for _ in 0..<5 {
            do { try await ticker.sleep(2) } catch { return }
            guard isCurrent(callId), call?.isReconnecting == true else { return }
            await refresh()
        }
        if isCurrent(callId), call?.isReconnecting == true { finishCall(tellServer: true) }
    }

    public func retryCall() {
        guard let current = call, !current.id.isEmpty, current.stage == .failed || current.stage == .microphoneOff else { return }
        voice.leave()
        call?.stage = .connecting
        callTasks.append(Task { await connect(current.id) })
    }

    public func toggleMute() {
        guard let muted = call?.isMuted else { return }
        call?.isMuted = !muted
        voice.setMuted(!muted)
    }

    public func toggleSpeaker() {
        guard let on = call?.isSpeakerOn else { return }
        call?.isSpeakerOn = !on
        voice.setSpeaker(!on)
    }

    public func hangUp() async {
        guard let current = call else { return }
        finishCall(tellServer: false, byMe: true)
        if !current.id.isEmpty { try? await server.endCall(current.id) }
        await refresh()
    }

    private func finishCall(tellServer: Bool, byMe: Bool = false) {
        guard let current = call else { return }
        revision += 1
        if !current.id.isEmpty { leftCalls.insert(current.id) }
        tearDownCall()
        if case .talking(let since) = current.stage {
            ended = Ended(callId: current.id, friend: current.friend, seconds: Int(now.timeIntervalSince(since)))
        } else if !byMe, !current.id.isEmpty, current.stage == .waiting || current.stage == .connecting {
            notice = Notice("You just missed \(current.friend.name).")
        }
        if let around { setAround(around) }
        if tellServer, !current.id.isEmpty {
            Task {
                try? await server.endCall(current.id)
                await refresh()
            }
        } else {
            Task { await refreshFriends() }
        }
    }

    private func tearDownCall() {
        callTasks.forEach { $0.cancel() }
        callTasks = []
        presence?.cancel()
        presence = nil
        if call != nil { voice.leave() }
        call = nil
    }

    public func closeEnded() { ended = nil }

    public func friend(for person: Person) -> Friend? { friendsList.friends.first { $0.user.id == person.id } }

    // MARK: Friends

    /// Runs a change and refreshes the list. Says what went wrong and returns false if it failed.
    @discardableResult
    private func change(_ work: @MainActor () async throws -> Void) async -> Bool {
        do {
            try await work()
            return true
        } catch {
            tell(error)
            return false
        }
    }

    private func tell(_ error: any Error) {
        guard !(error is CancellationError) else { return }
        notice = Notice((error as? ServerError)?.message ?? ServerError.unreadable.message)
    }

    @discardableResult public func setRhythm(_ friend: Friend, days: Int) async -> Bool {
        let done = await change { try await self.server.setRhythm(catchupId: friend.catchupId, days: days) }
        await refreshFriends()
        return done
    }

    @discardableResult public func remove(_ friend: Friend) async -> Bool {
        let done = await change { try await self.server.removeFriend(catchupId: friend.catchupId) }
        await refreshFriends()
        return done
    }

    @discardableResult public func report(_ friend: Friend, reason: ReportReason, details: String?, block: Bool) async -> Bool {
        let done = await change {
            try await self.server.report(catchupId: friend.catchupId, reason: reason, details: details, block: block)
        }
        if done { notice = Notice(block ? "Reported and blocked. They won't be told." : "Reported. Thank you for telling us.") }
        await refreshFriends()
        return done
    }

    @discardableResult public func block(_ person: Person) async -> Bool {
        let done = await change { try await self.server.block(userId: person.id) }
        await refreshFriends()
        return done
    }

    @discardableResult public func unblock(_ person: Person) async -> Bool {
        await change { try await self.server.unblock(userId: person.id) }
    }

    public func blockedPeople() async -> [Person]? { try? await server.blockedPeople() }

    public func answer(_ request: FriendRequest, yes: Bool) async {
        await change {
            if yes { try await self.server.approveRequest(catchupId: request.catchupId) }
            else { try await self.server.declineRequest(catchupId: request.catchupId) }
        }
        await refreshFriends()
    }

    // MARK: Invites

    /// A tapped link. Kept until there's an account to use it with.
    public func openInvite(token: String) async {
        local.set(token, for: Key.invite)
        await openSavedInvite()
    }

    private func openSavedInvite() async {
        guard phase == .ready, let token = local.string(Key.invite) else { return }
        do {
            let info = try await server.inviteInfo(token)
            pendingInvite = PendingInvite(token: token, info: info)
        } catch let error as ServerError where error.status == 404 || error.status == 410 {
            local.set(nil, for: Key.invite)
            notice = Notice("That invite has run out. Ask your friend for a new one.")
        } catch {}  // Offline: it stays saved for next time.
    }

    public func answerInvite(yes: Bool) async {
        guard let invite = pendingInvite else { return }
        if yes {
            guard await change({ try await self.server.acceptInvite(invite.token) }) else { return }
            if invite.info.kind == .reusable { notice = Notice("We've let \(invite.info.inviterName) know. They'll say yes from their side.") }
            await refreshFriends()
        }
        local.set(nil, for: Key.invite)
        pendingInvite = nil
    }

    public func waitingInvites() async -> [WaitingInvite] { (try? await server.waitingInvites()) ?? [] }

    public func createInvite(name: String?, phoneHash: String?) async -> InviteLink? {
        do {
            let link = try await server.createInvite(name: name, phoneHash: phoneHash)
            Task { await refreshFriends() }
            return link
        } catch {
            tell(error)
            return nil
        }
    }

    public func cancel(_ invite: SentInvite) async {
        await change { try await self.server.cancelInvite(invite.token) }
        await refreshFriends()
    }

    public func myLink(reset: Bool = false) async -> InviteLink? {
        do { return reset ? try await server.resetMyLink() : try await server.myLink() } catch {
            tell(error)
            return nil
        }
    }

    /// Which of my contacts are already here and not yet friends. Nil means it couldn't check.
    /// The server only allows a few checks an hour, so an answer is good for a while.
    public func peopleAlreadyHere(names: [String: String]) async -> [KnownPerson]? {
        let hashes = names.keys.sorted()
        var matches: [ContactMatch] = []
        if let last = contactCheck, last.hashes == hashes, now < last.at + 1800 {
            matches = last.matches
        } else {
            for start in stride(from: 0, to: hashes.count, by: ContactMatching.batchSize) {
                let batch = Array(hashes[start..<min(start + ContactMatching.batchSize, hashes.count)])
                guard let found = try? await server.matchContacts(hashes: batch) else { return nil }
                matches += found
            }
            contactCheck = (now, hashes, matches)
        }
        var known = Set(friendsList.friends.map(\.user.id) + friendsList.requests.map(\.user.id))
        if let user { known.insert(user.id) }
        return ContactMatching.people(from: matches, names: names, excluding: known)
    }

    @discardableResult public func ask(_ person: KnownPerson) async -> Bool {
        let done = await change { try await self.server.requestFriend(userId: person.userId) }
        if done { await refreshFriends() }
        return done
    }

    // MARK: Settings

    @discardableResult public func setDailyLimit(_ limit: Int) async -> Bool {
        let before = user?.dailyLimit
        user?.dailyLimit = limit
        let done = await change { try await self.server.updateSettings(SettingsChange(dailyLimit: limit)) }
        if !done, let before { user?.dailyLimit = before }
        return done
    }

    @discardableResult public func setQuietTimes(_ times: [QuietTime]) async -> Bool {
        let before = user?.quietTimes
        user?.quietTimes = times
        let done = await change { try await self.server.updateSettings(SettingsChange(quietTimes: times)) }
        if !done, let before { user?.quietTimes = before }
        return done
    }

    @discardableResult public func setDiscoverable(_ on: Bool) async -> Bool {
        let before = user?.discoverable
        user?.discoverable = on
        let done = await change { try await self.server.updateSettings(SettingsChange(discoverable: on)) }
        if !done, let before { user?.discoverable = before }
        return done
    }

    public func callHistory() async -> [PastCall]? { try? await server.callHistory() }
}
