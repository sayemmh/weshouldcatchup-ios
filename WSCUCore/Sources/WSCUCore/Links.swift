import Foundation

public enum InviteURL {
    public static let host = "weshouldcatchup.app"

    /// The token in https://weshouldcatchup.app/invite/<token>, or nil for anything else.
    public static func token(from url: URL) -> String? {
        guard url.scheme?.lowercased() == "https",
              let urlHost = url.host()?.lowercased(), urlHost == host || urlHost == "www.\(host)" else { return nil }
        let parts = url.path().split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count == 2, parts[0] == "invite" else { return nil }
        let token = String(parts[1])
        guard (6...128).contains(token.count), token.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        return token
    }

    /// Finds an invite in pasted text, which may be a whole message.
    public static func token(inText text: String) -> String? {
        for word in text.split(whereSeparator: \.isWhitespace) {
            let cleaned = word.trimmingCharacters(in: CharacterSet(charactersIn: ".,!?()<>\"'"))
            if let url = URL(string: cleaned), let token = token(from: url) { return token }
        }
        return nil
    }
}

/// A notification from the backend, reduced to what the app acts on.
public enum PushEvent: Equatable, Sendable {
    case offer(offerId: String, from: Person)
    case offerClosed(offerId: String)
    case callReady(callId: String, from: Person)
    case checkIn
    case friendsChanged
    case justMissed
    case stateChanged

    /// Notification buttons and the category each kind uses.
    public enum Action: String, Sendable { case talk = "TALK", notNow = "NOT_NOW", extend = "EXTEND", stop = "STOP" }
    public static let extendMinutes = 30

    public init?(payload: [String: String]) {
        switch payload["type"] {
        case "offer":
            guard let id = payload["offerId"] else { return nil }
            self = .offer(offerId: id, from: Person(id: payload["fromUserId"] ?? "", name: payload["fromName"] ?? "A friend"))
        case "offer_closed":
            guard let id = payload["offerId"] else { return nil }
            self = .offerClosed(offerId: id)
        case "call_ready":
            guard let id = payload["callId"] else { return nil }
            self = .callReady(callId: id, from: Person(id: payload["fromUserId"] ?? "", name: payload["fromName"] ?? "A friend"))
        case "check_in": self = .checkIn
        case "invite_accepted", "friend_request": self = .friendsChanged
        case "just_missed": self = .justMissed
        case "state_changed": self = .stateChanged
        default: return nil
        }
    }
}
