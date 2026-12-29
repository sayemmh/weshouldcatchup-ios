import Foundation
import Testing
@testable import WSCUCore

@Suite struct Dial {
    @Test func followsAFingerInSteps() {
        var dial = TimeDial(minutes: 60)
        #expect(dial.fraction == 0.5)
        let moved = dial.drag(toAngle: 270)
        #expect(moved)
        #expect(dial.minutes == 90)
        let nudged = dial.drag(toAngle: 275)
        #expect(!nudged)
        #expect(dial.minutes == 90)
    }

    @Test func doesNotJumpPastTheTop() {
        var dial = TimeDial(minutes: 105)
        dial.drag(toAngle: 355)
        dial.drag(toAngle: 20)
        #expect(dial.minutes == 120)
        dial = TimeDial(minutes: 30)
        dial.drag(toAngle: 10)
        dial.drag(toAngle: 340)
        #expect(dial.minutes == 15)
    }

    @Test func stepsStayInRange() {
        var dial = TimeDial(minutes: 1000)
        #expect(dial.minutes == 120)
        let above = dial.adjust(bySteps: 1), below = dial.adjust(bySteps: -2)
        #expect(!above && below)
        #expect(dial.minutes == 90)
        #expect(TimeDial(minutes: 0).minutes == 15)
    }

    @Test(arguments: [(0.0, -1.0, 0.0), (1.0, 0.0, 90.0), (0.0, 1.0, 180.0), (-1.0, 0.0, 270.0)])
    func anglesRunClockwiseFromTheTop(x: Double, y: Double, degrees: Double) {
        #expect(abs(TimeDial.angle(x: x, y: y) - degrees) < 0.001)
    }

    @Test func remainingTimeLightsTheDial() {
        #expect(TimeDial.fraction(secondsLeft: 42 * 60) == 0.35)
        #expect(TimeDial.fraction(secondsLeft: -5) == 0)
        #expect(TimeDial.fraction(secondsLeft: 4 * 3600) == 1)
    }
}

@Suite struct Wire {
    @Test(arguments: ["2026-12-25T18:00:00.250Z", "2026-12-25T18:00:00Z"])
    func readsDatesWithAndWithoutMilliseconds(text: String) throws {
        let date = try WireFormat.decoder().decode([Date].self, from: Data("[\"\(text)\"]".utf8))[0]
        #expect(abs(date.timeIntervalSince1970 - 1_798_221_600) < 1)
    }

    @Test func writesMilliseconds() throws {
        let data = try WireFormat.encoder().encode([Date(timeIntervalSince1970: 1_798_221_600.25)])
        #expect(String(decoding: data, as: UTF8.self) == #"["2026-12-25T18:00:00.250Z"]"#)
    }

    @Test func leavesUnchangedSettingsOut() throws {
        let data = try WireFormat.encoder().encode(SettingsChange(dailyLimit: 2))
        #expect(String(decoding: data, as: UTF8.self) == #"{"dailyLimit":2}"#)
    }

    @Test func lockScreenStatusMatchesWhatTheBackendPushes() throws {
        let pushed = #"{"phase":"checkIn","endsAt":1798221600,"friendName":null}"#
        let status = try JSONDecoder().decode(AroundStatus.self, from: Data(pushed.utf8))
        #expect(status == AroundStatus(phase: .checkIn, endsAt: Date(timeIntervalSince1970: 1_798_221_600)))
    }
}

@Suite struct Phones {
    @Test(arguments: [
        ("(404) 555-0142", "US", "+14045550142"), ("1 404 555 0142", "US", "+14045550142"),
        ("404.555.0142 ext. 9", "US", "+14045550142"), ("011 44 7700 900123", "US", "+447700900123"),
        ("07700 900123", "GB", "+447700900123"),
        ("00 1 404 555 0142", "GB", "+14045550142"), ("06 12 34 56 78", "FR", "+33612345678"),
        ("02 1234 5678", "IT", "+390212345678"), ("8 912 345-67-89", "RU", "+79123456789"),
        ("01712-345678", "BD", "+8801712345678"),
    ])
    func readsHowPeopleWriteNumbers(raw: String, region: String, expected: String) {
        #expect(PhoneNumbers.normalize(raw, region: region) == expected)
    }

    @Test func dropsTheOptionalZeroInInternationalNumbers() {
        #expect(PhoneNumbers.normalize("+44 (0)7700 900123", region: "US") == "+447700900123")
    }

    @Test(arguments: ["", "Mum", "911", "555-0142", "+1 404 555"])
    func refusesWhatIsNotAFullNumber(raw: String) {
        #expect(PhoneNumbers.normalize(raw, region: "US") == nil)
    }

    @Test func groupsDigitsWhileTyping() {
        #expect(PhoneNumbers.display("4045550142", region: "US") == "(404) 555-0142")
        #expect(PhoneNumbers.display("4045", region: "US") == "(404) 5")
        #expect(PhoneNumbers.display("7700900123", region: "GB") == "7700900123")
    }

    /// The field can report the same text twice, so tidying it again must never lose a digit.
    @Test(arguments: ["US", "GB"], ["4", "404", "4045", "404555", "4045550", "4045550142", "+447700900123"])
    func tidyingANumberTwiceChangesNothing(region: String, typed: String) {
        let once = PhoneNumbers.display(typed, region: region)
        #expect(PhoneNumbers.display(once, region: region) == once)
        #expect(once.filter(\.isNumber) == typed.filter(\.isNumber))
    }

    @Test(arguments: ["4045550142", "(404) 555-0142", "+1 (404) 555-0142", "14045550142", "404.555.0142"])
    func readsAFilledInNumber(raw: String) {
        let shown = PhoneNumbers.display(raw, region: "US")
        #expect(shown == "(404) 555-0142")
        #expect(PhoneNumbers.normalize(shown, region: "US") == "+14045550142")
    }

    @Test func deletingTheLastDigitDeletesOneDigit() {
        #expect(PhoneNumbers.display("(404) ", region: "US") == "404")
        #expect(PhoneNumbers.display("(404) 555-", region: "US") == "(404) 555")
    }

    @Test func aNumberFromAnotherCountryKeepsItsCode() {
        let shown = PhoneNumbers.display("+44 7700 900123", region: "US")
        #expect(shown == "+447700900123")
        #expect(PhoneNumbers.normalize(shown, region: "US") == "+447700900123")
    }

    @Test func contactsKeepMyNameForThem() {
        let names = ContactMatching.index(
            [PhoneContact(name: "Mum", numbers: ["404 555 0142"]), PhoneContact(name: "Nobody", numbers: ["12"])],
            region: "US", hash: { "h" + $0 })
        #expect(names == ["h+14045550142": "Mum"])
    }

    #if canImport(CryptoKit)
    @Test func hashesTheSameWayAsTheBackend() {
        #expect(PhoneNumbers.hash("+14045550142").count == 64)
    }
    #endif
}

@Suite struct Links {
    @Test func readsInviteLinksOnly() {
        #expect(InviteURL.token(from: URL(string: "https://weshouldcatchup.app/invite/abc_123-X")!) == "abc_123-X")
        #expect(InviteURL.token(from: URL(string: "https://www.weshouldcatchup.app/invite/abc123/")!) == "abc123")
        for bad in ["http://weshouldcatchup.app/invite/abc123", "https://evil.app/invite/abc123", "https://weshouldcatchup.app/invite/",
                    "https://weshouldcatchup.app/invite/a/b", "https://weshouldcatchup.app/terms/abc123", "https://weshouldcatchup.app/invite/ab%2Fcd123"] {
            #expect(InviteURL.token(from: URL(string: bad)!) == nil, "\(bad)")
        }
    }

    @Test func findsALinkInsideAMessage() {
        #expect(InviteURL.token(inText: "Hey! We should catch up: https://weshouldcatchup.app/invite/abc123.") == "abc123")
        #expect(InviteURL.token(inText: "no link here") == nil)
    }

    @Test func readsNotifications() {
        #expect(PushEvent(payload: ["type": "offer", "offerId": "o1", "fromId": "m", "fromName": "Maya"]) == .offer(offerId: "o1", from: Person(id: "m", name: "Maya")))
        #expect(PushEvent(payload: ["type": "offer"]) == nil)
        #expect(PushEvent(payload: ["type": "check_in"]) == .checkIn)
        #expect(PushEvent(payload: ["type": "something_new"]) == nil)
    }
}

@Suite struct Wording {
    private let phrases: Phrases = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York")!
        return Phrases(calendar: calendar, locale: Locale(identifier: "en_US"))
    }()
    private let now = Date(timeIntervalSince1970: 1_798_221_600)  // Fri Dec 25 2026, 1:00 pm in New York

    @Test func durations() {
        #expect([15, 60, 75, 120].map(phrases.duration) == ["15 min", "1 hour", "1 hr 15", "2 hours"])
        #expect(phrases.spokenDuration(minutes: 75) == "1 hour 15 minutes")
        #expect(phrases.callTitle(seconds: 724, name: "Maya") == "12 minutes with Maya")
        #expect(phrases.callTitle(seconds: 61, name: "Maya") == "1 minute with Maya")
        #expect(phrases.callTitle(seconds: 20, name: "Maya") == "A quick hello with Maya")
        #expect([5, 724, 3729].map(phrases.clock) == ["0:05", "12:04", "1:02:09"])
    }

    @Test func howLongAgo() {
        let day = 86_400.0
        let expected = [(0.1, "today"), (1, "yesterday"), (5, "5 days ago"), (21, "3 weeks ago"), (70, "in October"), (400, "in November 2025")]
        for (days, text) in expected { #expect(phrases.ago(now - days * day, now: now) == text) }
    }

    @Test func friendLines() {
        let maya = Person(id: "m", name: "Maya")
        func line(_ change: (inout Friend) -> Void) -> String {
            var friend = Friend(catchupId: "c", user: maya)
            change(&friend)
            return phrases.friendLine(friend, now: now)
        }
        #expect(line { _ in } == "Haven't talked yet")
        #expect(line { $0.isAround = true; $0.aroundUntil = now + 5 * 3600 + 40 * 60 } == "Around until 6:40")
        #expect(line { $0.lastTalkedAt = now - 86_400; $0.returnsAt = now + 9 * 86_400 } == "Back on your list in 9 days")
        #expect(line { $0.lastTalkedAt = now - 70 * 86_400; $0.returnsAt = now - 86_400 } == "Talked in October")
    }

    @Test func quietTimes() {
        let night = QuietTime(startMinute: 22 * 60, endMinute: 7 * 60)
        #expect(phrases.quietTime(night).replacingOccurrences(of: "\u{202F}", with: " ") == "10:00 PM to 7:00 AM")
        #expect(phrases.quietDays(night) == "Every day")
        #expect(phrases.quietDays(QuietTime(startMinute: 0, endMinute: 60, days: [1, 2, 3, 4, 5])) == "Weekdays")
        #expect(phrases.quietDays(QuietTime(startMinute: 0, endMinute: 60, days: [3, 1])) == "Mon, Wed")
    }

    @Test func friendsAreListedByWhoToCallNext() {
        func friend(_ name: String, around: Bool = false, talked: Double? = nil, returns: Double? = nil) -> Friend {
            Friend(catchupId: name, user: Person(id: name, name: name), isAround: around, lastTalkedAt: talked.map { now - $0 * 86_400 }, returnsAt: returns.map { now + $0 * 86_400 })
        }
        let list = FriendsList(friends: [
            friend("Resting", talked: 5, returns: 25), friend("Recent", talked: 40), friend("Long ago", talked: 300),
            friend("Never"), friend("Around", around: true, talked: 60),
        ])
        #expect(list.sorted(at: now).map(\.id) == ["Around", "Never", "Long ago", "Recent", "Resting"])
    }
}

@Test func aPhoneNumberIsScrambledTheWayTheServerExpects() {
    #expect(PhoneNumbers.hash("+14045550142") == "8e8d64e084f13cb79bbb4615653e950bef9d4c39021c85e6e80b10e70fb10bb4")
}
