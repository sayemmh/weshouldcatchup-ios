import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import Testing
@testable import WSCUCore

// Several phones running the app's real logic against the real server and a local database.
// Only the clock, the voice service and the way notifications travel are pretend.
//
// Skipped by a plain `swift test`. Run it with `npm run test:app` in backend/.

/// Linux's URLSession can deadlock when a request is cancelled just as it finishes, which these
/// tests do often. Apple's doesn't. So here a request always runs to its end.
@Sendable private func sendUncancelled(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
    try await withCheckedThrowingContinuation { done in
        URLSession.shared.dataTask(with: request) { data, response, error in
            if let data, let response = response as? HTTPURLResponse { done.resume(returning: (data, response)) }
            else { done.resume(throwing: error ?? URLError(.badServerResponse)) }
        }.resume()
    }
}

/// Carries voices between phones the way the voice service does.
@MainActor final class Exchange {
    fileprivate var channels: [String: [RoomVoice]] = [:]
}

@MainActor final class RoomVoice: Voice {
    private let exchange: Exchange
    private var channel: String?
    private var stream: AsyncStream<VoiceEvent>.Continuation?

    init(_ exchange: Exchange) { self.exchange = exchange }

    func requestMicrophone() async -> Bool { true }
    func join(_ pass: VoicePass) -> AsyncStream<VoiceEvent> {
        let (events, stream) = AsyncStream.makeStream(of: VoiceEvent.self)
        self.stream = stream
        channel = pass.agoraChannel
        let others = exchange.channels[pass.agoraChannel] ?? []
        exchange.channels[pass.agoraChannel] = others + [self]
        stream.yield(.joined)
        for other in others {
            other.stream?.yield(.friendJoined)
            stream.yield(.friendJoined)
        }
        return events
    }
    func renew(token: String) {}
    func leave() {
        guard let channel else { return }
        self.channel = nil
        stream?.finish()
        stream = nil
        exchange.channels[channel]?.removeAll { $0 === self }
        exchange.channels[channel]?.forEach { $0.stream?.yield(.friendLeft) }
    }
    func setMuted(_ muted: Bool) {}
    func setSpeaker(_ on: Bool) {}
}

@MainActor final class Phone {
    let id: String
    let number: String
    let store: AppStore
    let status = FakeStatus()
    /// Kinds of notification received, in order.
    var received: [String] = []
    /// What the server drew on the Lock Screen.
    var lockScreen: [AroundStatus] = []

    init(id: String, number: String, stage: Stage) {
        self.id = id
        self.number = number
        let server = HTTPServer(baseURL: stage.api, token: { _ in "\(id)\(number)" }, transport: sendUncancelled)
        store = AppStore(
            server: server, voice: RoomVoice(stage.exchange), status: status, local: MemoryStore(),
            ticker: stage.time.ticker, timezone: { "America/New_York" })
    }

    func signUp(name: String) async {
        await store.signedIn()
        #expect(store.phase == .needsName)
        #expect(await store.saveName(name))
        await store.gotDeviceToken("phone-\(id)")
        store.finishSetup()
        #expect(store.phase == .ready)
    }

    func friend(_ other: Phone) -> Friend? { store.friendsList.friends.first { $0.user.id == other.id } }
}

@MainActor final class Stage {
    nonisolated static var address: (api: URL, control: URL)? {
        let environment = ProcessInfo.processInfo.environment
        guard let api = environment["WSCU_TEST_API"].flatMap(URL.init(string:)),
              let control = environment["WSCU_TEST_CONTROL"].flatMap(URL.init(string:)) else { return nil }
        return (api, control)
    }

    private struct Delivered: Decodable {
        var to: String
        var type: String
        var data: [String: String]?
        var lockScreen: AroundStatus?
    }
    private struct Step: Decodable { var now: Date; var pushes: [Delivered] }

    let api: URL
    let exchange = Exchange()
    let time: ManualTime
    private let control: URL
    private var phones: [Phone] = []

    init() async throws {
        (api, control) = try #require(Self.address)
        time = ManualTime(try await Self.run(control, seconds: 0).now)
    }

    /// A new person with a number nobody else has.
    func phone(_ name: String, signUp: Bool = true) async -> Phone {
        let number = "+1404\(Int.random(in: 2_000_000...9_999_999))"
        let phone = Phone(id: "\(name.lowercased())-\(UUID().uuidString.prefix(8))", number: number, stage: self)
        phones.append(phone)
        if signUp { await phone.signUp(name: name) }
        return phone
    }

    /// Two people who have already said yes to each other.
    func friends(_ a: Phone, _ b: Phone) async throws {
        let link = try #require(await a.store.createInvite(name: nil, phoneHash: nil))
        await b.store.openInvite(token: link.token)
        await b.store.answerInvite(yes: true)
        try await pass(3)
        #expect(a.friend(b) != nil)
        #expect(b.friend(a) != nil)
    }

    /// Time passes for the server and every phone, and notifications arrive.
    func pass(_ seconds: TimeInterval, step: TimeInterval = 3) async throws {
        var left = seconds
        while left > 0 {
            let part = min(step, left)
            left -= part
            let result = try await Self.run(control, seconds: part)
            time.advance(part)
            for push in result.pushes {
                guard let phone = phones.first(where: { $0.id == push.to }) else { continue }
                phone.received.append(push.type)
                if let shown = push.lockScreen { phone.lockScreen.append(shown) }
                if let data = push.data {
                    let event = try #require(PushEvent(payload: data), "The app can't read \(data)")
                    await phone.store.handle(event)
                }
            }
            // Lets background work, such as heartbeats, reach the server before time moves on.
            try await Task.sleep(for: .milliseconds(25))
        }
    }

    private static func run(_ control: URL, seconds: TimeInterval) async throws -> Step {
        var request = URLRequest(url: control.appending(path: "run/\(Int(seconds * 1000))"))
        request.httpMethod = "POST"
        request.timeoutInterval = 60
        let (data, response) = try await sendUncancelled(request)
        try #require(response.statusCode == 200, "\(String(decoding: data, as: UTF8.self))")
        return try WireFormat.decoder().decode(Step.self, from: data)
    }
}

@Suite("The app and the server together", .enabled(if: Stage.address != nil), .serialized)
@MainActor struct WholeSystemTests {

    @Test("An invite, then being around, then a call, then back to being around")
    func wholeLoop() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya")
        let link = try #require(await maya.store.createInvite(name: "Jo", phoneHash: nil))
        #expect(InviteURL.token(from: link.url) == link.token)
        await maya.store.refreshFriends()
        #expect(maya.store.friendsList.invites.map(\.name) == ["Jo"])

        // Jonah taps the link before having an account.
        let jonah = await stage.phone("Jonah", signUp: false)
        await jonah.store.openInvite(token: link.token)
        await jonah.signUp(name: "Jonah")
        #expect(jonah.store.pendingInvite?.info.inviterName == "Maya")
        await jonah.store.answerInvite(yes: true)
        #expect(jonah.friend(maya)?.user.name == "Maya")
        try await stage.pass(3)
        #expect(maya.received == ["invite_accepted"])
        #expect(maya.friend(jonah)?.user.name == "Jonah")
        #expect(maya.store.friendsList.invites.isEmpty)

        await maya.store.goAround(minutes: 60)
        #expect(maya.status.current?.phase == .around)
        await maya.store.gotActivityToken("lock-\(maya.id)")
        try await stage.pass(3)
        #expect(jonah.received == ["offer"])
        let offer = try #require(jonah.store.offer)
        #expect(offer.from.name == "Maya")
        #expect(jonah.friend(maya)?.isAround == true)

        await jonah.store.accept(offer)
        try await stage.pass(3)
        #expect(maya.received.contains("call_ready"))
        await eventually("Both are talking") { maya.store.call?.isLive == true && jonah.store.call?.isLive == true }
        #expect(maya.store.call?.friend.name == "Jonah")

        // Longer than the server waits for a heartbeat, so this fails if they don't arrive.
        try await stage.pass(150)
        #expect(maya.store.call?.isLive == true)
        #expect(maya.lockScreen.last?.phase == .talking)

        await jonah.store.hangUp()
        try await stage.pass(6)
        await eventually("The call is over for both") { maya.store.call == nil && jonah.store.call == nil }
        #expect(maya.store.ended?.friend.name == "Jonah")
        #expect(jonah.store.ended?.friend.name == "Maya")
        #expect(maya.store.around != nil, "Time isn't up, so still around")
        #expect(maya.lockScreen.last?.phase == .around)
        #expect(jonah.store.around == nil)

        await maya.store.refreshFriends()
        let after = try #require(maya.friend(jonah))
        #expect(after.callCount == 1)
        #expect(after.isResting(at: stage.time.now))
        #expect(after.rhythmDays == 30)

        // Resting friends aren't bothered again.
        try await stage.pass(60)
        #expect(jonah.received.filter { $0 == "offer" }.count == 1)

        let calls = try #require(await maya.store.callHistory())
        #expect(calls.map(\.otherUser.name) == ["Jonah"])
        #expect((150...160).contains(calls.first?.durationSeconds ?? 0))

        await maya.store.stopAround()
        #expect(maya.store.around == nil)
        #expect(maya.status.current == nil)

        // A friend who leaves stays in the history without breaking it.
        #expect(await jonah.store.deleteAccount())
        #expect(await maya.store.callHistory()?.count == 1)
        await maya.store.refreshFriends()
        #expect(maya.store.friendsList.friends.isEmpty)
    }

    @Test("The slower of two friends hears that they just missed it")
    func race() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya"), jonah = await stage.phone("Jonah"), priya = await stage.phone("Priya")
        try await stage.friends(maya, jonah)
        try await stage.friends(maya, priya)
        await maya.store.goAround(minutes: 30)
        try await stage.pass(3)
        #expect((jonah.store.offer == nil) != (priya.store.offer == nil), "One friend at a time")
        try await stage.pass(15)
        let first = try #require(jonah.store.offer), second = try #require(priya.store.offer)
        await maya.store.refresh()
        #expect(maya.store.around?.openOffers.count == 2)

        await jonah.store.accept(first)
        await priya.store.accept(second)
        #expect(jonah.store.call != nil)
        #expect(priya.store.call == nil)
        #expect(priya.store.notice?.text == "You just missed Maya.")
        await jonah.store.hangUp()
    }

    @Test("Seeing that a friend is around and tapping to talk")
    func tapToTalk() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya"), jonah = await stage.phone("Jonah")
        try await stage.friends(maya, jonah)
        await jonah.store.setDailyLimit(0)
        await maya.store.goAround(minutes: 30)
        try await stage.pass(6)
        #expect(!jonah.received.contains("offer"), "A limit of none means none")
        await jonah.store.refresh()
        let friend = try #require(jonah.friend(maya))
        #expect(friend.isAround)
        await jonah.store.talk(to: friend)
        try await stage.pass(3)
        await eventually("Both are talking") { maya.store.call?.isLive == true && jonah.store.call?.isLive == true }
        await maya.store.hangUp()
        try await stage.pass(3)
        #expect(jonah.store.call == nil)
    }

    @Test("When time runs out it asks, and silence turns it off")
    func runningOut() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya")
        await maya.store.goAround(minutes: 15)
        try await stage.pass(15 * 60, step: 60)
        try await stage.pass(3)
        #expect(maya.received == ["check_in"])
        #expect(maya.status.current?.phase == .checkIn)

        await maya.store.stayLonger()
        #expect(maya.status.current?.phase == .around)
        try await stage.pass(30 * 60, step: 60)
        try await stage.pass(6)
        #expect(maya.received.filter { $0 == "check_in" }.count == 2)
        #expect(maya.store.around != nil)
        try await stage.pass(63)
        #expect(maya.store.around == nil)
        #expect(maya.status.current == nil)
    }

    @Test("An invite sent to my number is waiting when I join")
    func waitingInvite() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya"), priya = await stage.phone("Priya", signUp: false)
        _ = try #require(await maya.store.createInvite(name: "Priya", phoneHash: PhoneNumbers.hash(priya.number)))
        await priya.signUp(name: "Priya")
        let waiting = await priya.store.waitingInvites()
        #expect(waiting.map(\.inviter.name) == ["Maya"])
        await priya.store.openInvite(token: try #require(waiting.first).token)
        await priya.store.answerInvite(yes: true)
        #expect(priya.friend(maya) != nil)
        #expect(await priya.store.waitingInvites().isEmpty)
    }

    @Test("My own link asks me about each person")
    func ownLink() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya"), omar = await stage.phone("Omar")
        let link = try #require(await maya.store.myLink())
        #expect(await maya.store.myLink() == link, "It stays the same until it's replaced")
        await omar.store.openInvite(token: link.token)
        #expect(omar.store.pendingInvite?.info.kind == .reusable)
        await omar.store.answerInvite(yes: true)
        #expect(omar.store.friendsList.asked.map(\.user.name) == ["Maya"])
        #expect(omar.store.friendsList.asking.isEmpty, "I asked them, so there's nothing for me to answer")
        try await stage.pass(3)
        #expect(maya.received == ["friend_request"])
        await maya.store.answer(try #require(maya.store.friendsList.asking.first), yes: true)
        #expect(maya.friend(omar) != nil)
        await omar.store.refreshFriends()
        #expect(omar.friend(maya) != nil)

        let new = try #require(await maya.store.myLink(reset: true))
        #expect(new.token != link.token)
        await omar.store.openInvite(token: link.token)
        #expect(omar.store.pendingInvite == nil, "The old link stopped working")
    }

    @Test("Finding people from my contacts, only if they allow it")
    func contacts() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya"), noor = await stage.phone("Noor"), sam = await stage.phone("Sam")
        await sam.store.setDiscoverable(false)
        let names = [PhoneNumbers.hash(noor.number): "Noor K", PhoneNumbers.hash(sam.number): "Sam", PhoneNumbers.hash(maya.number): "Me"]
        let found = try #require(await maya.store.peopleAlreadyHere(names: names))
        #expect(found.map(\.name) == ["Noor K"])
        #expect(await maya.store.ask(try #require(found.first)))
        #expect(maya.store.friendsList.asked.map(\.user.name) == ["Noor"])
        #expect(await maya.store.peopleAlreadyHere(names: names)?.isEmpty == true)
    }

    @Test("Reporting and blocking someone")
    func blocking() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya"), jonah = await stage.phone("Jonah")
        try await stage.friends(maya, jonah)
        #expect(await maya.store.report(try #require(maya.friend(jonah)), reason: .harassment, details: "Shouted", block: true))
        await maya.store.refreshFriends()
        await jonah.store.refreshFriends()
        #expect(maya.friend(jonah) == nil)
        #expect(jonah.friend(maya) == nil)
        #expect(await maya.store.blockedPeople()?.map(\.name) == ["Jonah"])
        #expect(await jonah.store.blockedPeople()?.isEmpty == true, "They can't tell")
        #expect(await maya.store.unblock(Person(id: jonah.id, name: "Jonah")))
        #expect(await maya.store.blockedPeople()?.isEmpty == true)
    }

    @Test("Settings and choices are still there after signing in again")
    func settings() async throws {
        let stage = try await Stage()
        let maya = await stage.phone("Maya"), jonah = await stage.phone("Jonah")
        try await stage.friends(maya, jonah)
        let nights = QuietTime(startMinute: 22 * 60, endMinute: 8 * 60, days: [0, 6])
        #expect(await maya.store.setDailyLimit(7))
        #expect(await maya.store.setQuietTimes([nights]))
        #expect(await maya.store.setRhythm(try #require(maya.friend(jonah)), days: 90))
        await maya.store.goAround(minutes: 45)
        await maya.store.prepareToSignOut()
        maya.store.signedOut()
        await maya.store.signedIn()
        #expect(maya.store.phase == .ready)
        let user = try #require(maya.store.user)
        #expect(user.displayName == "Maya")
        #expect(user.dailyLimit == 7)
        #expect(user.quietTimes == [nights])
        #expect(user.timezone == "America/New_York")
        #expect(user.lastDurationMinutes == 45)
        #expect(maya.store.around == nil, "Signing out stops being around")
        #expect(maya.friend(jonah)?.rhythmDays == 90)
        #expect(await maya.store.remove(try #require(maya.friend(jonah))))
        await jonah.store.refreshFriends()
        #expect(jonah.friend(maya) == nil)
    }
}
