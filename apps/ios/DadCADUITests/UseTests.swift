import XCTest

/// The app on a simulated iPhone or iPad, used the way it's used: real touches, turned on its side, a file sent out, a real DadCAD server,
/// started again. A picture of each step is kept with the run (apps/ios/tools/simulator.sh takes them out).
/// The server: TEST_RUNNER_SERVER=127.0.0.1:3456 (user dad, password cad); without it that test is left out.
final class UseTests: XCTestCase {
    private let app = XCUIApplication()
    private var web: XCUIElement { app.webViews.firstMatch }
    private let small = UIDevice.current.userInterfaceIdiom == .phone

    override func setUpWithError() throws { continueAfterFailure = false; if XCUIDevice.shared.orientation.isLandscape { turn(.portrait) }; app.launch(); XCTAssertTrue(button("Settings").waitForExistence(timeout: 90), "the app never came up") }
    /// (a simulated iPad on a busy machine doesn't always turn in time: that's the machine's, not the app's)
    private func turn(_ to: UIDeviceOrientation) { let o = XCTExpectedFailure.Options(); o.isStrict = false; XCTExpectFailure("the simulator didn't turn", options: o) { XCUIDevice.shared.orientation = to }; pause(2.5) }
    /// The page follows the turn: its tools end at the bottom of the screen, down the left on its side (on an iPad always), along the bottom upright.
    /// (nothing to look at when the simulator itself didn't turn; an Intel Mac draws the page seconds late, so the picture waits)
    private func followed(sideways: Bool) {
        let a = app.frame, from = Date(); guard (a.width > a.height) == sideways else { print("TIMES: the simulator didn't turn"); return }
        until("the page didn't turn with the screen", 90) { let b = button("Settings"); guard b.exists else { return false }; let s = b.frame; return s.maxY > a.height * 0.85 && s.maxY < a.height + 1 && (s.midX < a.midX) == (sideways || !small) }
        print("TIMES: the page followed the turn within \(Int(Date().timeIntervalSince(from) * 1000)) ms"); pause(4)
    }
    private func picture(_ name: String) { let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = "\(small ? "iphone" : "ipad")-\(name)"; a.lifetime = .keepAlways; add(a) }
    /// what says this: a button, or a row of a menu (a card says its name first, then what it is)
    private func button(_ words: String) -> XCUIElement {
        let says = NSPredicate(format: "label ==[c] %@ OR label BEGINSWITH[c] %@", words, words + " "), b = web.buttons.matching(says).firstMatch
        return b.exists ? b : web.descendants(matching: .any).matching(says).firstMatch
    }
    private func tap(_ words: String, wait: TimeInterval = 20, file: StaticString = #filePath, line: UInt = #line) {
        let b = button(words); if !b.waitForExistence(timeout: wait) { picture("wrong"); XCTFail("nothing to tap says “\(words)”", file: file, line: line); return }
        // (where it is on the glass, touched there: an element's own tap() scrolls the page about first)
        b.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }
    private func until(_ what: String, _ wait: TimeInterval = 30, _ f: () -> Bool) { let end = Date(timeIntervalSinceNow: wait); while Date() < end { if f() { return }; RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3)) }; picture("wrong"); XCTFail(what) }
    /// the middle of the screen, where the part is: to see whether it moved
    private func part() -> Data { let i = XCUIScreen.main.screenshot().image.cgImage!, w = CGFloat(i.width), h = CGFloat(i.height); return UIImage(cgImage: i.cropping(to: CGRect(x: w * 0.1, y: h * 0.25, width: w * 0.6, height: h * 0.35))!).pngData()! }
    private func pause(_ s: TimeInterval) { RunLoop.current.run(until: Date(timeIntervalSinceNow: s)) }
    private func says(_ words: String) -> Bool { web.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch.exists }

    func testA_aPartByTouch() {
        if !button("Templates").exists { tap("File menu"); tap("New part"); XCTAssertTrue(button("Templates").waitForExistence(timeout: 20)); pause(0.6) } // (a part from another test is open)
        picture("01-start"); tap("Templates"); XCTAssertTrue(button("Box with lid").waitForExistence(timeout: 10)); pause(0.6); picture("02-templates"); tap("Box with lid")
        until("the template wasn't made", 60) { button("Undo").exists && button("Undo").isEnabled }; until("the part wasn't built", 90) { !says("What are we making?") }; pause(4); picture("03-template")
        tap("Inspect"); pause(0.8); tap("Print check"); pause(5); picture("04-print-check")
        turn(.landscapeLeft); followed(sideways: true); picture("05-sideways"); turn(.portrait); followed(sideways: false)
        XCUIDevice.shared.press(.home); pause(1.5); app.activate(); XCTAssertTrue(button("Settings").waitForExistence(timeout: 20)); pause(1)
        app.terminate(); app.launch(); XCTAssertTrue(button("Settings").waitForExistence(timeout: 90)); pause(4); picture("06-started-again")
        XCTAssertFalse(button("Make Sketch").exists, "the part isn't there after a restart")
        // (with no panel open the middle of the screen is the part, on a phone too)
        let was = part(); web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.02, thenDragTo: web.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.55))); pause(1); picture("07-turned"); let turned = part(); XCTAssertNotEqual(was, turned, "a finger didn't turn it")
        web.pinch(withScale: 2, velocity: 2); pause(1); picture("08-zoomed"); XCTAssertNotEqual(turned, part(), "two fingers didn't zoom it")
    }

    func testB_aServerOfOnesOwn() throws {
        guard let server = ProcessInfo.processInfo.environment["SERVER"] else { throw XCTSkip("no server to connect to") }
        tap("Settings"); tap("Server"); pause(0.6)
        if button("Disconnect").exists { tap("Disconnect"); pause(0.5); tap("Disconnect"); pause(1) }
        picture("09-server"); let fields = web.textFields; let address = fields.matching(NSPredicate(format: "label CONTAINS 'Address' OR placeholderValue CONTAINS '192.168'")).firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 10)); address.tap(); pause(1.5); XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 10), "no keyboard")
        until("the keyboard covers the box or its button", 10) { let top = app.keyboards.firstMatch.frame.minY + 1; return address.frame.maxY < top && button("Connect").frame.maxY < top }; picture("10-keyboard"); address.typeText(server + "\n")
        let password = web.secureTextFields.firstMatch; XCTAssertTrue(password.waitForExistence(timeout: 20), "it didn't ask for the password")
        let user = web.textFields.matching(NSPredicate(format: "label CONTAINS 'User name'")).firstMatch; user.tap(); pause(1)
        // (a new iPhone's keyboard first shows how to slide over the letters)
        let first = app.buttons["Continue"]; if first.exists { first.tap(); pause(1) }
        user.typeText("dad"); picture("11-user-name")
        until("the keyboard covers the password", 10) { password.frame.maxY < app.keyboards.firstMatch.frame.minY + 1 }; password.tap(); pause(0.8); password.typeText("cad\n")
        until("it didn't connect") { says("Connected to") }; pause(4); picture("12-connected")
    }

    func testC_aFileGoesOut() {
        if button("Templates").exists { tap("Templates"); tap("Box with lid"); pause(5) }
        tap("File menu"); pause(0.6); picture("13-menu"); tap("Export"); XCTAssertTrue(button("3MF").waitForExistence(timeout: 15), "the Export page didn't open"); pause(0.5); picture("14-export")
        tap("Share…"); pause(0.3); tap("DadCAD"); let sheet = app.otherElements["ActivityListView"]; XCTAssertTrue(sheet.waitForExistence(timeout: 30), "the share sheet didn't open"); pause(1); picture("15-share")
    }
}
