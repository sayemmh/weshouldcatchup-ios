import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import WSCUCore

/// A clock that only moves when told to.
final class ManualTime: @unchecked Sendable {
    private struct Sleeper { var id: UUID; var wake: Date; var resume: CheckedContinuation<Void, any Error> }
    private let lock = NSLock()
    private var current: Date
    private var sleepers: [Sleeper] = []
    private var cancelled: Set<UUID> = []

    init(_ start: Date = Date(timeIntervalSince1970: 1_800_000_000)) { current = start }

    var now: Date { lock.withLock { current } }

    func sleep(_ seconds: TimeInterval) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (resume: CheckedContinuation<Void, any Error>) in
                let stopped = lock.withLock { () -> Bool in
                    if cancelled.remove(id) != nil { return true }
                    sleepers.append(Sleeper(id: id, wake: current + seconds, resume: resume))
                    return false
                }
                if stopped { resume.resume(throwing: CancellationError()) }
            }
        } onCancel: {
            let sleeper = lock.withLock { () -> Sleeper? in
                guard let index = sleepers.firstIndex(where: { $0.id == id }) else { cancelled.insert(id); return nil }
                return sleepers.remove(at: index)
            }
            sleeper?.resume.resume(throwing: CancellationError())
        }
    }

    func advance(_ seconds: TimeInterval) {
        let due = lock.withLock { () -> [Sleeper] in
            current += seconds
            let due = sleepers.filter { $0.wake <= current }
            sleepers.removeAll { $0.wake <= current }
            return due
        }
        due.forEach { $0.resume.resume() }
    }

    var ticker: Ticker { Ticker(now: { self.now }, sleep: { try await self.sleep($0) }) }
}

@MainActor final class FakeVoice: Voice {
    var allowsMicrophone = true
    var joined: [VoicePass] = []
    var renewed: [String] = []
    var leaves = 0
    var muted = false
    var speaker = false
    private var stream: AsyncStream<VoiceEvent>.Continuation?

    func requestMicrophone() async -> Bool { allowsMicrophone }
    func join(_ pass: VoicePass) -> AsyncStream<VoiceEvent> {
        joined.append(pass)
        let (events, stream) = AsyncStream.makeStream(of: VoiceEvent.self)
        self.stream = stream
        return events
    }
    func renew(token: String) { renewed.append(token) }
    func leave() { leaves += 1; stream?.finish(); stream = nil }
    func setMuted(_ muted: Bool) { self.muted = muted }
    func setSpeaker(_ on: Bool) { speaker = on }
    func send(_ event: VoiceEvent) { stream?.yield(event) }
}

@MainActor final class FakeStatus: StatusDisplay {
    var shown: [AroundStatus?] = []
    var current: AroundStatus? { shown.last ?? nil }
    func show(_ status: AroundStatus?) { if shown.isEmpty || current != status { shown.append(status) } }
}

/// Answers over HTTP the way the backend does, so the real client is part of every test.
final class FakeBackend: @unchecked Sendable {
    typealias Reply = (status: Int, body: String)
    private let lock = NSLock()
    private var routes: [String: Reply] = [:]
    private var holds: [String: CheckedContinuation<Void, Never>] = [:]
    private var held: Set<String> = []
    private(set) var requests: [(route: String, body: String)] = []
    var isOffline = false

    func on(_ route: String, _ status: Int = 200, _ body: String = "{}") { lock.withLock { routes[route] = (status, body) } }
    /// Makes the next request to a route wait until `release`.
    func hold(_ route: String) { _ = lock.withLock { held.insert(route) } }
    func release(_ route: String) {
        let waiting = lock.withLock { () -> CheckedContinuation<Void, Never>? in held.remove(route); return holds.removeValue(forKey: route) }
        waiting?.resume()
    }
    func isWaiting(_ route: String) -> Bool { lock.withLock { holds[route] != nil } }
    func count(_ route: String) -> Int { lock.withLock { requests.filter { $0.route == route }.count } }
    func body(_ route: String) -> String? { lock.withLock { requests.last { $0.route == route }?.body } }

    var server: HTTPServer {
        HTTPServer(baseURL: URL(string: "https://api.test")!, token: { $0 ? "fresh" : "token" }) { request in
            let route = "\(request.httpMethod ?? "GET") \(request.url!.path)"
            let body = request.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? ""
            self.lock.withLock { self.requests.append((route, body)) }
            if self.isOffline { throw URLError(.notConnectedToInternet) }
            // The reply is decided when the request arrives, even if it takes a while to come back.
            let reply: Reply = self.lock.withLock { self.routes[route] } ?? (404, #"{"error":{"code":"no_route","message":"No route"}}"#)
            if self.lock.withLock({ self.held.contains(route) }) {
                await withCheckedContinuation { resume in self.lock.withLock { self.holds[route] = resume } }
            }
            return (Data(reply.body.utf8), HTTPURLResponse(url: request.url!, statusCode: reply.status, httpVersion: nil, headerFields: nil)!)
        }
    }
}

@MainActor struct World {
    let time = ManualTime()
    let backend = FakeBackend()
    let voice = FakeVoice()
    let status = FakeStatus()
    let local = MemoryStore()
    let store: AppStore

    init() {
        store = AppStore(server: backend.server, voice: voice, status: status, local: local, ticker: time.ticker, timezone: { "America/New_York" })
        me()
        friends()
        for route in ["settings", "device-token", "device-token/remove", "around/stop", "around/activity-token"] { backend.on("POST /\(route)") }
    }

    func stamp(_ offset: TimeInterval) -> String {
        WireFormat.text(from: time.now + offset)
    }

    static let maya = #"{"id":"maya","name":"Maya"}"#

    func aroundJSON(endsIn seconds: TimeInterval = 3600, checkIn: TimeInterval? = nil) -> String {
        #"{"sessionId":"s1","startedAt":"\#(stamp(0))","endsAt":"\#(stamp(seconds))","checkInExpiresAt":\#(checkIn.map { "\"\(stamp($0))\"" } ?? "null"),"openOffers":[{"offerId":"o9","user":\#(Self.maya),"sentAt":"\#(stamp(0))","closesAt":"\#(stamp(45))"}]}"#
    }

    func me(name: String? = "Alex", around: String = "null", call: String? = nil, offers: String = "[]") {
        let callJSON = call.map { #"{"callId":"\#($0)","state":"connecting","otherUser":\#(Self.maya)}"# } ?? "null"
        backend.on("GET /me", 200, #"{"user":{"id":"me","displayName":\#(name.map { "\"\($0)\"" } ?? "null"),"dailyLimit":4,"quietTimes":[],"timezone":"America/New_York","lastDurationMinutes":null,"discoverable":true},"around":\#(around),"call":\#(callJSON),"incomingOffers":\#(offers)}"#)
    }

    func friends(mayaAround: Bool = false) {
        backend.on("GET /friends", 200, #"{"friends":[{"catchupId":"c1","user":\#(Self.maya),"isAround":\#(mayaAround),"aroundUntil":null,"lastTalkedAt":null,"callCount":0,"rhythmDays":30,"returnsAt":null}],"invites":[],"requests":[]}"#)
    }

    func offerJSON(aroundFor seconds: TimeInterval = 1800) -> String {
        #"[{"offerId":"o1","from":\#(Self.maya),"sentAt":"\#(stamp(0))","closesAt":"\#(stamp(45))","aroundUntil":"\#(stamp(seconds))"}]"#
    }

    /// The routes a call needs, for a call with this id.
    func allowCall(_ id: String) {
        backend.on("POST /calls/\(id)/join", 200, #"{"callId":"\#(id)","agoraChannel":"ch","agoraToken":"t1","uid":7,"expiresAt":"\#(stamp(3600))","otherUser":\#(Self.maya)}"#)
        for step in ["joined", "heartbeat", "end"] { backend.on("POST /calls/\(id)/\(step)") }
    }

    func callReply(_ id: String) -> String { #"{"call":{"callId":"\#(id)","state":"connecting","otherUser":\#(Self.maya)}}"# }

    func signIn() async {
        await store.signedIn()
        #expect(store.phase == .ready)
    }
}

/// Waits for something that happens a few task hops later.
@MainActor func eventually(_ what: Comment, _ condition: @MainActor () -> Bool, at location: SourceLocation = #_sourceLocation) async {
    for _ in 0..<400 {
        if condition() { return }
        try? await Task.sleep(for: .milliseconds(5))
    }
    Issue.record(what, sourceLocation: location)
}

/// Gives background work a moment to reach its next wait.
func settle() async { try? await Task.sleep(for: .milliseconds(30)) }
