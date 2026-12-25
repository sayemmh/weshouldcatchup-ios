import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Everything the app asks of the backend. The real one is `HTTPServer`; `DemoServer` pretends.
public protocol Server: Sendable {
    func me() async throws -> Me
    func updateSettings(_ change: SettingsChange) async throws
    func saveDeviceToken(_ token: String) async throws
    func removeDeviceToken(_ token: String) async throws
    func deleteAccount() async throws

    func startAround(minutes: Int) async throws -> Around
    func extendAround(minutes: Int) async throws -> Around
    func stopAround() async throws
    func saveActivityToken(_ token: String) async throws

    func friends() async throws -> FriendsList
    func setRhythm(catchupId: String, days: Int) async throws
    func removeFriend(catchupId: String) async throws
    func talk(catchupId: String) async throws -> CallSummary
    func report(catchupId: String, reason: ReportReason, details: String?, block: Bool) async throws
    func blockedPeople() async throws -> [Person]
    func block(userId: String) async throws
    func unblock(userId: String) async throws

    func acceptOffer(_ offerId: String) async throws -> CallSummary
    func declineOffer(_ offerId: String) async throws
    func joinCall(_ callId: String) async throws -> VoicePass
    func reportJoined(_ callId: String) async throws
    func heartbeat(_ callId: String) async throws
    func endCall(_ callId: String) async throws
    func callHistory() async throws -> [PastCall]

    func createInvite(name: String?, phoneHash: String?) async throws -> InviteLink
    func cancelInvite(_ token: String) async throws
    func inviteInfo(_ token: String) async throws -> InviteInfo
    func acceptInvite(_ token: String) async throws
    func myLink() async throws -> InviteLink
    func resetMyLink() async throws -> InviteLink
    func approveRequest(catchupId: String) async throws
    func declineRequest(catchupId: String) async throws
    func waitingInvites() async throws -> [WaitingInvite]
    func matchContacts(hashes: [String]) async throws -> [ContactMatch]
    func requestFriend(userId: String) async throws
}

public struct ServerError: Error, Equatable, Sendable {
    public var status: Int
    public var code: String
    public var message: String

    public init(status: Int, code: String, message: String) {
        self.status = status
        self.code = code
        self.message = message
    }

    public static let offline = ServerError(status: 0, code: "offline", message: "You're offline. Check your connection and try again.")
    public static let unreadable = ServerError(status: 0, code: "unreadable", message: "Something went wrong. Please try again.")

    public var isJustMissed: Bool { code == "just_missed" }
    public var isSignedOut: Bool { status == 401 }
}

/// Dates cross the wire as ISO 8601 with milliseconds, but older rows may not have them.
public enum WireFormat {
    public static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            guard let date = date(from: text) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Not a date: \(text)"))
            }
            return date
        }
        return decoder
    }

    public static func encoder() -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(text(from: date))
        }
        return encoder
    }

    public static func text(from date: Date) -> String {
        Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(date)
    }

    public static func date(from text: String) -> Date? {
        (try? Date(text, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
            ?? (try? Date(text, strategy: Date.ISO8601FormatStyle()))
    }
}

public struct HTTPServer: Server {
    /// Returns a sign-in token. Pass true to force a fresh one.
    public typealias TokenSource = @Sendable (_ refresh: Bool) async throws -> String
    public typealias Transport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    private let baseURL: URL
    private let token: TokenSource
    private let transport: Transport

    public init(baseURL: URL, token: @escaping TokenSource, transport: Transport? = nil) {
        self.baseURL = baseURL
        self.token = token
        self.transport = transport ?? Self.urlSessionTransport()
    }

    public static func urlSessionTransport() -> Transport {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 15
        let session = URLSession(configuration: configuration)
        return { request in
            let (data, response) = try await session.data(for: request)
            guard let response = response as? HTTPURLResponse else { throw ServerError.unreadable }
            return (data, response)
        }
    }

    // MARK: Requests

    private struct Nothing: Codable {}
    private struct ErrorBody: Decodable {
        struct Detail: Decodable { var code: String; var message: String }
        var error: Detail
    }

    private func send(_ method: String, _ path: String, body: Data?, signedIn: Bool) async throws -> Data {
        for attempt in 0...1 {
            var request = URLRequest(url: baseURL.appending(path: path))
            request.httpMethod = method
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            if method == "POST" {
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = body ?? Data("{}".utf8)
            }
            if signedIn {
                request.setValue("Bearer \(try await token(attempt > 0))", forHTTPHeaderField: "Authorization")
            }
            let data: Data, response: HTTPURLResponse
            do {
                (data, response) = try await transport(request)
            } catch let error as ServerError {
                throw error
            } catch is CancellationError {
                throw CancellationError()
            } catch let error as URLError where error.code == .cancelled {
                throw CancellationError()
            } catch {
                throw ServerError.offline
            }
            if response.statusCode == 401, signedIn, attempt == 0 { continue }
            guard (200..<300).contains(response.statusCode) else {
                if let detail = try? JSONDecoder().decode(ErrorBody.self, from: data).error {
                    throw ServerError(status: response.statusCode, code: detail.code, message: detail.message)
                }
                throw ServerError(status: response.statusCode, code: "http_\(response.statusCode)", message: ServerError.unreadable.message)
            }
            return data
        }
        throw ServerError.unreadable
    }

    private func get<Reply: Decodable>(_ path: String, signedIn: Bool = true) async throws -> Reply {
        try decode(await send("GET", path, body: nil, signedIn: signedIn))
    }

    private func post<Body: Encodable, Reply: Decodable>(_ path: String, _ body: Body) async throws -> Reply {
        try decode(await send("POST", path, body: WireFormat.encoder().encode(body), signedIn: true))
    }

    private func post<Body: Encodable>(_ path: String, _ body: Body) async throws {
        _ = try await send("POST", path, body: WireFormat.encoder().encode(body), signedIn: true)
    }

    private func post(_ path: String) async throws {
        _ = try await send("POST", path, body: nil, signedIn: true)
    }

    private func decode<Reply: Decodable>(_ data: Data) throws -> Reply {
        do { return try WireFormat.decoder().decode(Reply.self, from: data) } catch { throw ServerError.unreadable }
    }

    // MARK: Me

    public func me() async throws -> Me { try await get("me") }
    public func updateSettings(_ change: SettingsChange) async throws { try await post("settings", change) }
    public func saveDeviceToken(_ token: String) async throws { try await post("device-token", ["token": token]) }
    public func removeDeviceToken(_ token: String) async throws { try await post("device-token/remove", ["token": token]) }
    public func deleteAccount() async throws { try await post("delete-account") }

    // MARK: Around

    private struct AroundReply: Decodable { var around: Around }

    public func startAround(minutes: Int) async throws -> Around {
        let reply: AroundReply = try await post("around/start", ["durationMinutes": minutes])
        return reply.around
    }
    public func extendAround(minutes: Int) async throws -> Around {
        let reply: AroundReply = try await post("around/extend", ["minutes": minutes])
        return reply.around
    }
    public func stopAround() async throws { try await post("around/stop") }
    public func saveActivityToken(_ token: String) async throws { try await post("around/activity-token", ["token": token]) }

    // MARK: Friends

    private struct CallReply: Decodable { var call: CallSummary }
    private struct BlocksReply: Decodable {
        struct Block: Decodable { var user: Person }
        var blocks: [Block]
    }
    private struct ReportBody: Encodable { var reason: ReportReason; var details: String?; var block: Bool }

    public func friends() async throws -> FriendsList { try await get("friends") }
    public func setRhythm(catchupId: String, days: Int) async throws { try await post("friends/\(catchupId)/rhythm", ["days": days]) }
    public func removeFriend(catchupId: String) async throws { try await post("friends/\(catchupId)/remove") }
    public func talk(catchupId: String) async throws -> CallSummary {
        let reply: CallReply = try await post("friends/\(catchupId)/talk", Nothing())
        return reply.call
    }
    public func report(catchupId: String, reason: ReportReason, details: String?, block: Bool) async throws {
        try await post("friends/\(catchupId)/report", ReportBody(reason: reason, details: details, block: block))
    }
    public func blockedPeople() async throws -> [Person] {
        let reply: BlocksReply = try await get("blocks")
        return reply.blocks.map(\.user)
    }
    public func block(userId: String) async throws { try await post("blocks", ["userId": userId]) }
    public func unblock(userId: String) async throws { try await post("blocks/\(userId)/remove") }

    // MARK: Offers and calls

    private struct HistoryReply: Decodable { var calls: [PastCall] }

    public func acceptOffer(_ offerId: String) async throws -> CallSummary {
        let reply: CallReply = try await post("offers/\(offerId)/accept", Nothing())
        return reply.call
    }
    public func declineOffer(_ offerId: String) async throws { try await post("offers/\(offerId)/decline") }
    public func joinCall(_ callId: String) async throws -> VoicePass { try await post("calls/\(callId)/join", Nothing()) }
    public func reportJoined(_ callId: String) async throws { try await post("calls/\(callId)/joined") }
    public func heartbeat(_ callId: String) async throws { try await post("calls/\(callId)/heartbeat") }
    public func endCall(_ callId: String) async throws { try await post("calls/\(callId)/end") }
    public func callHistory() async throws -> [PastCall] {
        let reply: HistoryReply = try await get("calls/history")
        return reply.calls
    }

    // MARK: Invites and contacts

    private struct InviteBody: Encodable { var name: String?; var phoneHash: String? }
    private struct InvitesReply: Decodable { var invites: [WaitingInvite] }
    private struct MatchesReply: Decodable { var matches: [ContactMatch] }

    public func createInvite(name: String?, phoneHash: String?) async throws -> InviteLink {
        try await post("invites", InviteBody(name: name, phoneHash: phoneHash))
    }
    public func cancelInvite(_ token: String) async throws { try await post("invites/\(token)/cancel") }
    public func inviteInfo(_ token: String) async throws -> InviteInfo { try await get("public/invites/\(token)", signedIn: false) }
    public func acceptInvite(_ token: String) async throws { try await post("invites/\(token)/accept") }
    public func myLink() async throws -> InviteLink { try await get("my-link") }
    public func resetMyLink() async throws -> InviteLink { try await post("my-link/reset", Nothing()) }
    public func approveRequest(catchupId: String) async throws { try await post("requests/\(catchupId)/approve") }
    public func declineRequest(catchupId: String) async throws { try await post("requests/\(catchupId)/decline") }
    public func waitingInvites() async throws -> [WaitingInvite] {
        let reply: InvitesReply = try await get("invites/incoming")
        return reply.invites
    }
    public func matchContacts(hashes: [String]) async throws -> [ContactMatch] {
        let reply: MatchesReply = try await post("contacts/match", ["hashes": hashes])
        return reply.matches
    }
    public func requestFriend(userId: String) async throws { try await post("friends/request", ["userId": userId]) }
}
