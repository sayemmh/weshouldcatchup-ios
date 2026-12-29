import XCTest

/// Walks the app against the pretend server and keeps a picture of every screen.
/// Each test also runs Apple's accessibility audit where the screen holds still.
@MainActor final class WalkthroughTests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws { continueAfterFailure = false }

    private func launch(_ screen: String, extra: [String] = []) {
        app = XCUIApplication()
        app.launchArguments = ["-demo", "-demoFast", "-demoScreen", screen] + extra
        app.launch()
    }

    private func picture(_ name: String) {
        Thread.sleep(forTimeInterval: 0.6) // Let things stop moving.
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    @discardableResult private func tap(_ label: String, wait: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        let button = app.buttons[label].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: wait), "No button called \(label)", file: file, line: line)
        button.tap()
        return button
    }

    private func tapContaining(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 8), "No button containing \(text)", file: file, line: line)
        button.tap()
    }

    private func see(_ text: String, wait: TimeInterval = 8, file: StaticString = #filePath, line: UInt = #line) {
        let match = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: wait), "Never saw \(text)", file: file, line: line)
    }

    private func audit() throws {
        try app.performAccessibilityAudit(for: [.contrast, .hitRegion, .sufficientElementDescription, .trait]) { issue in
            // The page fades under the bottom buttons, which the contrast check can misread.
            issue.auditType == .contrast && issue.element == nil
        }
    }

    func testSigningUp() throws {
        launch("intro")
        see("How about now?")
        picture("01 Intro")
        try audit()
        tap("Get started")
        see("Say how long")
        picture("02 How it works")
        tap("Set it up")
        let phone = app.textFields["phone"]
        XCTAssertTrue(phone.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Text me a code"].isEnabled)
        phone.tap()
        phone.typeText("4045550142")
        wait(for: [expectation(for: NSPredicate(format: "value == %@", "(404) 555-0142"), evaluatedWith: phone)], timeout: 5)
        picture("03 Phone")
        XCTAssertTrue(app.buttons["Text me a code"].isEnabled)
        tap("Text me a code")
        see("We texted it to (404) 555-0142")
        let code = app.textFields["code"]
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        code.tap()
        code.typeText("000000")
        see("isn't right")
        picture("04 Wrong code")
        code.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + "123456")
        let name = app.textFields["name"]
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText("Alex")
        picture("05 Name")
        name.typeText("\n") // Not "Continue": a new simulator's keyboard has its own button called that.
        see("Who have you been meaning to call?")
        picture("06 First friend")
        tap("Later")
        see("Hear when a friend's around")
        picture("07 Notifications")
        try audit()
        tap("Not now")
        see("We should catch up.")
        XCTAssertTrue(app.buttons["Invite your first friend"].waitForExistence(timeout: 5))
        picture("08 Home, no friends")
    }

    func testBeingAroundLeadsToACall() throws {
        launch("home")
        see("Maya is around")
        picture("10 Home")
        try audit()
        let dial = app.descendants(matching: .any)["dial"].firstMatch
        XCTAssertTrue(dial.exists)
        XCTAssertTrue((dial.value as? String ?? "").contains("1 hour"))
        tap("I'm around")
        see("has just heard")
        picture("11 Around")
        // Someone taps a few seconds in, and the call starts by itself.
        XCTAssertTrue(app.buttons["Hang up"].waitForExistence(timeout: 30))
        Thread.sleep(forTimeInterval: 3)
        picture("12 Talking")
        tap("Mute")
        XCTAssertTrue(app.buttons["Mute"].isSelected)
        tap("Hang up")
        see("Who's next?")
        picture("13 After the call")
        try audit()
        tap("Done")
        // Time isn't up, so we're still around.
        tap("Stop")
        XCTAssertTrue(app.buttons["I'm around"].waitForExistence(timeout: 5))
    }

    func testAnsweringAnOffer() throws {
        launch("offer")
        see("Maya's around")
        picture("20 Offer")
        try audit()
        tap("Talk to Maya")
        XCTAssertTrue(app.buttons["Hang up"].waitForExistence(timeout: 8))
    }

    func testNotNowGoesHome() {
        launch("offer")
        tap("Not now")
        XCTAssertTrue(app.buttons["I'm around"].waitForExistence(timeout: 5))
    }

    func testFriends() throws {
        launch("home")
        tap("friends")
        see("Wants to catch up with you")
        picture("30 Friends")
        try audit()
        tap("Say yes to Omar")
        tapContaining("Jonah")
        let rhythm = app.buttons["How often to catch up with Jonah"].firstMatch
        XCTAssertTrue(rhythm.waitForExistence(timeout: 5))
        XCTAssertEqual(rhythm.value as? String, "Every month")
        picture("31 One friend")
        tap("Report a problem")
        see("What happened?")
        picture("32 Report")
        XCTAssertFalse(app.buttons["Send report"].isEnabled)
        tap("Spam")
        tap("Send report")
        XCTAssertTrue(app.buttons["Invite someone"].waitForExistence(timeout: 8))
    }

    func testInviting() throws {
        launch("home")
        tap("Invite")
        see("Your own link")
        tap("Look")
        see("Noor")
        picture("40 Invite")
        try audit()
        tap("Ask")
        XCTAssertTrue(app.buttons["Asked"].waitForExistence(timeout: 5))
    }

    func testSettings() throws {
        launch("home")
        tap("Settings")
        see("Up to 4 a day")
        picture("50 Settings")
        app.steppers.firstMatch.buttons["Increment"].tap()
        see("Up to 5 a day")
        tapContaining("Hours when you never want any")
        tap("Add hours")
        picture("51 Quiet hours")
    }

    /// The largest text and dark mode are where layouts break.
    func testLargeTextAndDark() {
        let huge = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXL"]
        XCUIDevice.shared.appearance = .dark
        launch("home", extra: huge)
        see("Maya is around")
        picture("60 Home, large text, dark")
        XCTAssertTrue(app.buttons["I'm around"].isHittable)
        tap("I'm around")
        XCTAssertTrue(app.buttons["Stop"].waitForExistence(timeout: 8))
        picture("63 Around, large text, dark")
        launch("offer", extra: huge)
        see("Maya's around")
        picture("61 Offer, large text, dark")
        XCTAssertTrue(app.buttons["Talk to Maya"].isHittable)
        launch("intro", extra: huge)
        picture("62 Intro, large text, dark")
        XCTAssertTrue(app.buttons["Get started"].isHittable)
        tap("Get started")
        tap("Set it up")
        let phone = app.textFields["phone"]
        XCTAssertTrue(phone.waitForExistence(timeout: 5))
        phone.tap()
        picture("64 Phone, large text, dark")
        XCTAssertTrue(phone.isHittable)
        XCUIDevice.shared.appearance = .light
    }
}
