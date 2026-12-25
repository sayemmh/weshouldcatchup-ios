import Foundation

/// A pretend backend that lives in memory: for the simulator, screenshots, previews and tests.
/// Friends answer by themselves, so every screen can be reached with no network and no account.
public actor DemoServer: Server {
    public struct Options: Sendable {
        /// Seconds between one friend hearing and the next.
        public var offerGap: TimeInterval = 15
        public var offerLength: TimeInterval = 45
        /// Seconds after I'm around until Maya taps. Nil means nobody answers.
        public var answerAfter: TimeInterval? = 20
        public var hasName = true
        public var hasFriends = true
        /// Maya is around and offering when the app opens.
        public var mayaOffers = false
        public init() {}
    }

    private let options: Options
    private let now: @Sendable () -> Date
    private var user: UserProfile
    private var around: Around?
    private var call: CallSummary?
    private var list = FriendsList()
    private var blocked: [Person] = []
    private var offer: IncomingOffer?
    private var lastAnswered: Date?
    private var linkNumber = 1

    public static let maya = Person(id: "maya", name: "Maya")

    public init(options: Options = Options(), now: @escaping @Sendable () -> Date = { Date() }) {
        self.options = options
        self.now = now
        user = UserProfile(id: "me", displayName: options.hasName ? "Alex" : nil, lastDurationMinutes: 60)
        let start = now(), day: TimeInterval = 86_400
        if options.hasFriends {
            list = FriendsList(
                friends: [
                    Friend(catchupId: "c-maya", user: Self.maya, isAround: true, aroundUntil: start + 42 * 60, lastTalkedAt: start - 280 * day, callCount: 3),
                    Friend(catchupId: "c-jonah", user: Person(id: "jonah", name: "Jonah"), lastTalkedAt: start - 70 * day, callCount: 5),
                    Friend(catchupId: "c-priya", user: Person(id: "priya", name: "Priya")),
                    Friend(catchupId: "c-theo", user: Person(id: "theo", name: "Theo"), lastTalkedAt: start - 61 * day, callCount: 1),
                    Friend(catchupId: "c-sam", user: Person(id: "sam", name: "Sam"), lastTalkedAt: start - 21 * day, callCount: 2, returnsAt: start + 9 * day),
                ],
                invites: [SentInvite(token: "demo-noor", name: "Noor", url: URL(string: "https://weshouldcatchup.app/invite/demo-noor"), createdAt: start - 2 * day)],
                requests: [FriendRequest(catchupId: "c-omar", user: Person(id: "omar", name: "Omar"))]
            )
        }
        if options.mayaOffers {
            offer = IncomingOffer(offerId: "o-maya", from: Self.maya, sentAt: start, closesAt: start + 45, aroundUntil: start + 42 * 60)
        }
    }

    /// Moves the pretend world forward to now.
    private func tick() {
        let now = now()
        guard var current = around, call == nil else { return }
        if now >= current.latestEnd { around = nil; return }
        if now >= current.endsAt {
            current.checkInExpiresAt = current.endsAt + Around.checkInWindow
            current.openOffers = []
            around = current
            return
        }
        let ready = list.friends.filter { !$0.isResting(at: now) }
        current.openOffers = ready.enumerated().compactMap { index, friend in
            let sent = current.startedAt + Double(index) * options.offerGap
            guard sent <= now, now < sent + options.offerLength else { return nil }
            return OpenOffer(offerId: "o-\(friend.user.id)", user: friend.user, sentAt: sent, closesAt: sent + options.offerLength)
        }
        around = current
        if let delay = options.answerAfter, lastAnswered != current.startedAt, now >= current.startedAt + delay, let first = ready.first {
            lastAnswered = current.startedAt
            call = CallSummary(callId: "call-\(Int(now.timeIntervalSince1970))", state: "connecting", otherUser: first.user)
        }
    }

    public func me() -> Me {
        tick()
        return Me(user: user, around: around, call: call, incomingOffers: offer.map { [$0] } ?? [])
    }
    public func updateSettings(_ change: SettingsChange) {
        if let name = change.displayName { user.displayName = name }
        if let limit = change.dailyLimit { user.dailyLimit = limit }
        if let times = change.quietTimes { user.quietTimes = times }
        if let timezone = change.timezone { user.timezone = timezone }
        if let discoverable = change.discoverable { user.discoverable = discoverable }
    }
    public func saveDeviceToken(_ token: String) {}
    public func removeDeviceToken(_ token: String) {}
    public func deleteAccount() {}
    public func saveActivityToken(_ token: String) {}

    public func startAround(minutes: Int) -> Around {
        let start = now()
        around = Around(sessionId: "s", startedAt: start, endsAt: start + Double(minutes * 60))
        user.lastDurationMinutes = minutes
        tick()
        return around!
    }
    public func extendAround(minutes: Int) throws -> Around {
        guard var current = around else { throw ServerError(status: 409, code: "not_around", message: "You're not around any more.") }
        current.endsAt = max(current.endsAt, now()) + Double(minutes * 60)
        current.checkInExpiresAt = nil
        around = current
        return current
    }
    public func stopAround() { around = nil }

    public func friends() -> FriendsList { list }
    private func edit(_ catchupId: String, _ change: (inout Friend) -> Void) throws {
        guard let index = list.friends.firstIndex(where: { $0.catchupId == catchupId }) else {
            throw ServerError(status: 404, code: "not_found", message: "That friend isn't on your list.")
        }
        change(&list.friends[index])
    }
    public func setRhythm(catchupId: String, days: Int) throws {
        try edit(catchupId) { friend in
            friend.rhythmDays = days
            friend.returnsAt = days == 0 ? nil : friend.lastTalkedAt.map { $0 + Double(days) * 86_400 }
        }
    }
    public func removeFriend(catchupId: String) { list.friends.removeAll { $0.catchupId == catchupId } }
    public func talk(catchupId: String) throws -> CallSummary {
        guard let friend = list.friends.first(where: { $0.catchupId == catchupId }), friend.isAround else {
            throw ServerError(status: 409, code: "just_missed", message: "You just missed them.")
        }
        let summary = CallSummary(callId: "call-\(Int(now().timeIntervalSince1970))", state: "connecting", otherUser: friend.user)
        call = summary
        return summary
    }
    public func report(catchupId: String, reason: ReportReason, details: String?, block: Bool) {
        guard block, let friend = list.friends.first(where: { $0.catchupId == catchupId }) else { return }
        self.block(userId: friend.user.id)
    }
    public func blockedPeople() -> [Person] { blocked }
    public func block(userId: String) {
        if let friend = list.friends.first(where: { $0.user.id == userId }) { blocked.append(friend.user) }
        list.friends.removeAll { $0.user.id == userId }
    }
    public func unblock(userId: String) { blocked.removeAll { $0.id == userId } }

    public func acceptOffer(_ offerId: String) throws -> CallSummary {
        guard let offer, offer.offerId == offerId else { throw ServerError(status: 409, code: "just_missed", message: "You just missed them.") }
        self.offer = nil
        let summary = CallSummary(callId: "call-\(offerId)", state: "connecting", otherUser: offer.from)
        call = summary
        return summary
    }
    public func declineOffer(_ offerId: String) { if offer?.offerId == offerId { offer = nil } }
    public func joinCall(_ callId: String) throws -> VoicePass {
        guard let call, call.callId == callId else { throw ServerError(status: 410, code: "call_over", message: "That call is over.") }
        return VoicePass(callId: callId, agoraChannel: "demo", agoraToken: "demo", uid: 1, expiresAt: now() + 3600, otherUser: call.otherUser)
    }
    public func reportJoined(_ callId: String) {}
    public func heartbeat(_ callId: String) {}
    public func endCall(_ callId: String) {
        guard let ending = call, ending.callId == callId else { return }
        call = nil
        try? edit("c-\(ending.otherUser.id)") { friend in
            friend.lastTalkedAt = now()
            friend.callCount += 1
            friend.returnsAt = now() + Double(friend.rhythmDays) * 86_400
            friend.isAround = false
        }
    }
    public func callHistory() -> [PastCall] {
        list.friends.compactMap { friend in
            friend.lastTalkedAt.map { PastCall(callId: friend.catchupId, otherUser: friend.user, startedAt: $0, durationSeconds: 1260) }
        }
    }

    public func createInvite(name: String?, phoneHash: String?) -> InviteLink {
        linkNumber += 1
        let link = InviteLink(token: "demo-\(linkNumber)", url: URL(string: "https://weshouldcatchup.app/invite/demo-\(linkNumber)")!)
        list.invites.append(SentInvite(token: link.token, name: name, url: link.url, createdAt: now()))
        return link
    }
    public func cancelInvite(_ token: String) { list.invites.removeAll { $0.token == token } }
    public func inviteInfo(_ token: String) -> InviteInfo { InviteInfo(inviterName: "Maya", kind: .personal) }
    public func acceptInvite(_ token: String) {
        guard !list.friends.contains(where: { $0.user == Self.maya }) else { return }
        list.friends.append(Friend(catchupId: "c-maya", user: Self.maya))
    }
    public func myLink() -> InviteLink { InviteLink(token: "demo-alex-\(linkNumber)", url: URL(string: "https://weshouldcatchup.app/invite/demo-alex-\(linkNumber)")!) }
    public func resetMyLink() -> InviteLink { linkNumber += 1; return myLink() }
    public func approveRequest(catchupId: String) {
        guard let request = list.requests.first(where: { $0.catchupId == catchupId }) else { return }
        list.requests.removeAll { $0.catchupId == catchupId }
        list.friends.append(Friend(catchupId: catchupId, user: request.user))
    }
    public func declineRequest(catchupId: String) { list.requests.removeAll { $0.catchupId == catchupId } }
    public func waitingInvites() -> [WaitingInvite] { [] }
    public func matchContacts(hashes: [String]) -> [ContactMatch] {
        hashes.prefix(2).enumerated().map { ContactMatch(hash: $1, userId: "contact-\($0)", name: "") }
    }
    public func requestFriend(userId: String) {}
}

/// A pretend voice service: the friend arrives after a moment and stays.
@MainActor public final class DemoVoice: Voice {
    private var stream: AsyncStream<VoiceEvent>.Continuation?
    private let allowsMicrophone: Bool
    private let delay: TimeInterval

    public init(allowsMicrophone: Bool = true, delay: TimeInterval = 1) {
        self.allowsMicrophone = allowsMicrophone
        self.delay = delay
    }

    public func requestMicrophone() async -> Bool { allowsMicrophone }
    public func join(_ pass: VoicePass) -> AsyncStream<VoiceEvent> {
        let (events, stream) = AsyncStream.makeStream(of: VoiceEvent.self)
        self.stream = stream
        stream.yield(.joined)
        Task {
            try? await Task.sleep(for: .seconds(delay))
            stream.yield(.friendJoined)
        }
        return events
    }
    public func renew(token: String) {}
    public func leave() { stream?.finish(); stream = nil }
    public func setMuted(_ muted: Bool) {}
    public func setSpeaker(_ on: Bool) {}
}

@MainActor public final class NoStatusDisplay: StatusDisplay {
    public init() {}
    public func show(_ status: AroundStatus?) {}
}
