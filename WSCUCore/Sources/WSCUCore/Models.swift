import Foundation

// Shapes shared with the backend. See docs/REBUILD.md, "Backend contract".

public struct Person: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String

    public init(id: String, name: String) {
        self.id = id
        self.name = name
    }

    enum CodingKeys: String, CodingKey { case id, name }

    /// Someone who deleted their account has a name to show in old calls, but no id.
    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decodeIfPresent(String.self, forKey: .id) ?? ""
        name = try values.decode(String.self, forKey: .name)
    }
}

/// A time of day when someone never wants notifications. Minutes count from local midnight.
/// A range may cross midnight and belongs to the day it starts on.
public struct QuietTime: Codable, Hashable, Sendable {
    public var startMinute: Int
    public var endMinute: Int
    /// 0 is Sunday, 6 is Saturday.
    public var days: [Int]

    public init(startMinute: Int, endMinute: Int, days: [Int] = Array(0...6)) {
        self.startMinute = startMinute
        self.endMinute = endMinute
        self.days = days
    }
}

public struct UserProfile: Codable, Hashable, Sendable {
    public var id: String
    public var displayName: String?
    public var dailyLimit: Int
    public var quietTimes: [QuietTime]
    public var timezone: String?
    public var lastDurationMinutes: Int?
    public var discoverable: Bool

    public init(
        id: String, displayName: String?, dailyLimit: Int = 4, quietTimes: [QuietTime] = [],
        timezone: String? = nil, lastDurationMinutes: Int? = nil, discoverable: Bool = true
    ) {
        self.id = id
        self.displayName = displayName
        self.dailyLimit = dailyLimit
        self.quietTimes = quietTimes
        self.timezone = timezone
        self.lastDurationMinutes = lastDurationMinutes
        self.discoverable = discoverable
    }

    public var hasName: Bool {
        !(displayName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// An offer going out to a friend while I'm around.
public struct OpenOffer: Codable, Hashable, Sendable, Identifiable {
    public var offerId: String
    public var user: Person
    public var sentAt: Date
    public var closesAt: Date
    public var id: String { offerId }

    public init(offerId: String, user: Person, sentAt: Date, closesAt: Date) {
        self.offerId = offerId
        self.user = user
        self.sentAt = sentAt
        self.closesAt = closesAt
    }

    /// How much of the offer's time has passed, from 0 to 1.
    public func progress(at now: Date) -> Double {
        let total = closesAt.timeIntervalSince(sentAt)
        guard total > 0 else { return 1 }
        return min(1, max(0, now.timeIntervalSince(sentAt) / total))
    }
}

/// An offer made to me: a friend is around right now.
public struct IncomingOffer: Codable, Hashable, Sendable, Identifiable {
    public var offerId: String
    public var from: Person
    public var sentAt: Date
    public var closesAt: Date
    public var aroundUntil: Date?
    public var id: String { offerId }

    public init(offerId: String, from: Person, sentAt: Date, closesAt: Date, aroundUntil: Date?) {
        self.offerId = offerId
        self.from = from
        self.sentAt = sentAt
        self.closesAt = closesAt
        self.aroundUntil = aroundUntil
    }
}

public struct Around: Codable, Hashable, Sendable {
    public var sessionId: String
    public var startedAt: Date
    public var endsAt: Date
    /// Set once time is up and we've asked "Still around?". Being around ends at this moment.
    public var checkInExpiresAt: Date?
    public var openOffers: [OpenOffer]

    public init(
        sessionId: String, startedAt: Date, endsAt: Date, checkInExpiresAt: Date? = nil,
        openOffers: [OpenOffer] = []
    ) {
        self.sessionId = sessionId
        self.startedAt = startedAt
        self.endsAt = endsAt
        self.checkInExpiresAt = checkInExpiresAt
        self.openOffers = openOffers
    }

    enum CodingKeys: String, CodingKey { case sessionId, startedAt, endsAt, checkInExpiresAt, openOffers }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try values.decode(String.self, forKey: .sessionId)
        startedAt = try values.decode(Date.self, forKey: .startedAt)
        endsAt = try values.decode(Date.self, forKey: .endsAt)
        checkInExpiresAt = try values.decodeIfPresent(Date.self, forKey: .checkInExpiresAt)
        openOffers = try values.decodeIfPresent([OpenOffer].self, forKey: .openOffers) ?? []
    }

    /// The moment nobody could still be around, even if the server's answer never arrives.
    public var latestEnd: Date { checkInExpiresAt ?? endsAt.addingTimeInterval(Self.checkInWindow) }

    public func isAsking(at now: Date) -> Bool { checkInExpiresAt != nil || now >= endsAt }

    public static let checkInWindow: TimeInterval = 60
}

public struct CallSummary: Codable, Hashable, Sendable {
    public var callId: String
    public var state: String
    public var otherUser: Person

    public init(callId: String, state: String, otherUser: Person) {
        self.callId = callId
        self.state = state
        self.otherUser = otherUser
    }
}

public struct Me: Codable, Hashable, Sendable {
    public var user: UserProfile
    public var around: Around?
    public var call: CallSummary?
    public var incomingOffers: [IncomingOffer]

    public init(user: UserProfile, around: Around? = nil, call: CallSummary? = nil, incomingOffers: [IncomingOffer] = []) {
        self.user = user
        self.around = around
        self.call = call
        self.incomingOffers = incomingOffers
    }

    enum CodingKeys: String, CodingKey { case user, around, call, incomingOffers }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        user = try values.decode(UserProfile.self, forKey: .user)
        around = try values.decodeIfPresent(Around.self, forKey: .around)
        call = try values.decodeIfPresent(CallSummary.self, forKey: .call)
        incomingOffers = try values.decodeIfPresent([IncomingOffer].self, forKey: .incomingOffers) ?? []
    }
}

public struct Friend: Codable, Hashable, Sendable, Identifiable {
    public var catchupId: String
    public var user: Person
    public var isAround: Bool
    public var aroundUntil: Date?
    public var lastTalkedAt: Date?
    public var callCount: Int
    public var rhythmDays: Int
    public var returnsAt: Date?
    public var id: String { catchupId }

    public init(
        catchupId: String, user: Person, isAround: Bool = false, aroundUntil: Date? = nil,
        lastTalkedAt: Date? = nil, callCount: Int = 0, rhythmDays: Int = 30, returnsAt: Date? = nil
    ) {
        self.catchupId = catchupId
        self.user = user
        self.isAround = isAround
        self.aroundUntil = aroundUntil
        self.lastTalkedAt = lastTalkedAt
        self.callCount = callCount
        self.rhythmDays = rhythmDays
        self.returnsAt = returnsAt
    }

    /// Talked recently, so neither of us hears about the other until the rhythm comes round.
    public func isResting(at now: Date) -> Bool { (returnsAt ?? .distantPast) > now }
}

/// One of us asked the other to catch up, and the answer hasn't come yet.
public struct FriendRequest: Codable, Hashable, Sendable, Identifiable {
    public enum Direction: String, Codable, Sendable {
        /// They asked me.
        case incoming
        /// I asked them.
        case outgoing
    }
    public var catchupId: String
    public var user: Person
    public var direction: Direction
    public var id: String { catchupId }

    public init(catchupId: String, user: Person, direction: Direction = .incoming) {
        self.catchupId = catchupId
        self.user = user
        self.direction = direction
    }
}

/// An invite I sent that nobody has accepted yet.
public struct SentInvite: Codable, Hashable, Sendable, Identifiable {
    public var token: String
    public var name: String?
    public var url: URL?
    public var createdAt: Date?
    public var id: String { token }

    public init(token: String, name: String?, url: URL? = nil, createdAt: Date? = nil) {
        self.token = token
        self.name = name
        self.url = url
        self.createdAt = createdAt
    }
}

public struct FriendsList: Codable, Hashable, Sendable {
    public var friends: [Friend]
    public var invites: [SentInvite]
    public var requests: [FriendRequest]

    public init(friends: [Friend] = [], invites: [SentInvite] = [], requests: [FriendRequest] = []) {
        self.friends = friends
        self.invites = invites
        self.requests = requests
    }

    /// People waiting for my answer.
    public var asking: [FriendRequest] { requests.filter { $0.direction == .incoming } }
    /// People whose answer I'm waiting for.
    public var asked: [FriendRequest] { requests.filter { $0.direction == .outgoing } }

    /// Around now, then ready, then resting. Within each, whoever you've gone longest without.
    public func sorted(at now: Date) -> [Friend] {
        func rank(_ friend: Friend) -> Int { friend.isAround ? 0 : (friend.isResting(at: now) ? 2 : 1) }
        return friends.sorted { left, right in
            if rank(left) != rank(right) { return rank(left) < rank(right) }
            if rank(left) == 2 { return (left.returnsAt ?? now) < (right.returnsAt ?? now) }
            let leftTalked = left.lastTalkedAt ?? .distantPast, rightTalked = right.lastTalkedAt ?? .distantPast
            if leftTalked != rightTalked { return leftTalked < rightTalked }
            return left.user.name.localizedCaseInsensitiveCompare(right.user.name) == .orderedAscending
        }
    }
}

/// What the voice service needs to join a call.
public struct VoicePass: Codable, Hashable, Sendable {
    public var callId: String
    public var agoraChannel: String
    public var agoraToken: String
    public var uid: UInt32
    public var expiresAt: Date?
    public var otherUser: Person

    public init(callId: String, agoraChannel: String, agoraToken: String, uid: UInt32, expiresAt: Date?, otherUser: Person) {
        self.callId = callId
        self.agoraChannel = agoraChannel
        self.agoraToken = agoraToken
        self.uid = uid
        self.expiresAt = expiresAt
        self.otherUser = otherUser
    }
}

public struct InviteLink: Codable, Hashable, Sendable {
    public var token: String
    public var url: URL

    public init(token: String, url: URL) {
        self.token = token
        self.url = url
    }
}

/// What anyone holding a link can see about it.
public struct InviteInfo: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable { case personal, reusable }
    public var inviterName: String
    public var kind: Kind

    public init(inviterName: String, kind: Kind) {
        self.inviterName = inviterName
        self.kind = kind
    }
}

/// An invite sent to my phone number before I joined.
public struct WaitingInvite: Codable, Hashable, Sendable, Identifiable {
    public var token: String
    public var inviter: Person
    public var id: String { token }

    public init(token: String, inviter: Person) {
        self.token = token
        self.inviter = inviter
    }
}

public struct ContactMatch: Codable, Hashable, Sendable, Identifiable {
    public var hash: String
    public var userId: String
    public var name: String
    public var id: String { userId }

    public init(hash: String, userId: String, name: String) {
        self.hash = hash
        self.userId = userId
        self.name = name
    }
}

public struct PastCall: Codable, Hashable, Sendable, Identifiable {
    public var callId: String
    public var otherUser: Person
    public var startedAt: Date
    public var durationSeconds: Int
    public var id: String { callId }

    public init(callId: String, otherUser: Person, startedAt: Date, durationSeconds: Int) {
        self.callId = callId
        self.otherUser = otherUser
        self.startedAt = startedAt
        self.durationSeconds = durationSeconds
    }
}

public struct SettingsChange: Codable, Hashable, Sendable {
    public var displayName: String?
    public var dailyLimit: Int?
    public var quietTimes: [QuietTime]?
    public var timezone: String?
    public var discoverable: Bool?

    public init(
        displayName: String? = nil, dailyLimit: Int? = nil, quietTimes: [QuietTime]? = nil,
        timezone: String? = nil, discoverable: Bool? = nil
    ) {
        self.displayName = displayName
        self.dailyLimit = dailyLimit
        self.quietTimes = quietTimes
        self.timezone = timezone
        self.discoverable = discoverable
    }
}

public enum ReportReason: String, Codable, CaseIterable, Sendable {
    case harassment, inappropriate, impersonation, spam, other

    public var label: String {
        switch self {
        case .harassment: "Harassing or threatening"
        case .inappropriate: "Inappropriate on a call"
        case .impersonation: "Pretending to be someone else"
        case .spam: "Spam"
        case .other: "Something else"
        }
    }
}

/// What the Lock Screen status shows. The backend pushes exactly this shape.
public struct AroundStatus: Codable, Hashable, Sendable {
    public enum Phase: String, Codable, Sendable { case around, checkIn, talking }
    public var phase: Phase
    /// Unix seconds, because pushed dates have no agreed format.
    public var endsAt: Double
    public var friendName: String?

    public init(phase: Phase, endsAt: Date, friendName: String? = nil) {
        self.phase = phase
        self.endsAt = endsAt.timeIntervalSince1970
        self.friendName = friendName
    }

    public var endDate: Date { Date(timeIntervalSince1970: endsAt) }
}
