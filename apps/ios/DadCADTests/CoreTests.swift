import WebKit
import XCTest
@testable import DadCAD

final class CoreTests: XCTestCase {
    func testPartsWithNoScreen() { XCTAssertEqual(Core.wrong(), []) }
    /// (an opacity written as "1" in the file is one out of 255: the app started black)
    func testTheLaunchScreen() throws {
        XCTAssertNotNil(UIImage(named: "Mark")); let c = try XCTUnwrap(UIColor(named: "Splash")); var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0; XCTAssertTrue(c.getRed(&r, green: &g, blue: &b, alpha: &a))
        XCTAssertEqual([r, g, b, a].map { Int(($0 * 255).rounded()) }, [31, 41, 51, 255])
    }
    func testFileNames() { XCTAssertEqual(Bridge.safe("a/b:c.stl"), "a b c.stl"); XCTAssertEqual(Bridge.safe(".."), "DadCAD") }

    // ---- the whole app, in the simulator, spoken to from inside (its touches are tried in DadCADUITests)
    @MainActor private func app() async throws -> (WebViewController, WKWebView) {
        let c = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first?.rootViewController as? WebViewController }.first)
        let web = try XCTUnwrap(c.view.subviews.compactMap { $0 as? WKWebView }.first)
        try await until("the app never came up", 120) { try await self.js(web, "return !!(window.dadcad && window.dadcad.kernel && !document.querySelector('.splash'))") as? Bool == true }
        return (c, web)
    }
    @MainActor @discardableResult private func js(_ w: WKWebView, _ s: String) async throws -> Any? { try await w.callAsyncJavaScript(s, contentWorld: .page) }
    @MainActor private func until(_ what: String, _ wait: Int = 30, _ f: @MainActor () async throws -> Bool) async throws {
        for _ in 0..<(wait * 4) { if (try? await f()) == true { return }; try await Task.sleep(nanoseconds: 250_000_000) }
        XCTFail(what); throw Address.Bad(why: what)
    }
    @MainActor private func box(_ w: WKWebView, _ name: String) async throws {
        try await js(w, """
          const a = window.dadcad; a.closeModal(); await a.newProject(); a.doc.name = '\(name)'; a.doc.features.push({ id: 'b', name: 'b', type: 'primitive', shape: 'box', params: { width: '40', depth: '30', height: '20' }, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ['0', '0', '0'], rotate: '0', centered: false, op: 'new', targets: [] });
          a.commit('box'); for (let k = 0; k < 600; k++) { await new Promise((r) => setTimeout(r, 100)); if (a.lastResult && a.lastResult.bodies.length && a.kernel.busy === 0) break; }
          return 0;
        """)
    }
    /// (saved in the page and among the app's own files: on an Intel Mac that took longer than the two seconds this waited before)
    @MainActor private func saved(_ w: WKWebView) async throws {
        try await until("the part wasn't saved", 60) { try await js(w, """
          const a = window.dadcad, s = a.store, d = await s.load(a.doc.id); if (!d || d.name !== a.doc.name || d.features.length !== a.doc.features.length || (await s.lastOpen()) !== a.doc.id) return false;
          return (await window.webkit.messageHandlers.dadcad.postMessage({ name: 'kept', args: {} })).includes(a.doc.id);
        """) as? Bool == true }
    }
    private let size = "return window.dadcad.lastResult.bodies.map((b) => [0, 1, 2].map((k) => (b.bbox[1][k] - b.bbox[0][k]).toFixed(2)).join(' × ')).join(', ')"

    @MainActor func testItBuildsAPart() async throws {
        let (_, w) = try await app(); let v = try await js(w, "return await window.dadcad.kernel.call('selftest', {})") as? Double; XCTAssertEqual(v ?? 0, 24000, accuracy: 1)
        try await box(w, "Simulator"); let s = try await js(w, size) as? String; XCTAssertEqual(s, "40.00 × 30.00 × 20.00")
        print("TIMES:", try await js(w, "return JSON.parse(localStorage.getItem('dadcad-record') || '[]').filter((l) => /kernel|start/.test(l)).slice(-6).join(' | ')") as? String ?? "")
    }
    @MainActor func testAFileComesIn() async throws {
        let (c, w) = try await app(); try await js(w, "window.dadcad.closeModal(); await window.dadcad.newProject(); return 0")
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("Cube.stl"); try cube().write(to: f); c.pages.opened(f); try await js(w, "window.dispatchEvent(new Event('dadcad-opened')); return 0")
        try await until("the import didn't open", 60) { try await js(w, "return window.dadcad.mode === 'import'") as? Bool == true }
        try await until("nothing to confirm", 90) { try await js(w, "const b = document.querySelector('.confirm'); return !!(b && !b.disabled && b.getClientRects().length)") as? Bool == true }
        try await js(w, "document.querySelector('.confirm').click(); return 0")
        try await until("the cube isn't in the part", 60) { try await js(w, "return window.dadcad.mode === 'model' && window.dadcad.lastResult?.bodies.length === 1") as? Bool == true }
        let s = try await js(w, size) as? String; XCTAssertEqual(s, "20.00 × 20.00 × 20.00"); XCTAssertFalse(FileManager.default.fileExists(atPath: f.path), "the copy is left behind")
    }
    @MainActor func testAFileGoesOut() async throws {
        let (c, w) = try await app(); try await js(w, "await window.dadcad.deliver(new Uint8Array(1500000).map((_, i) => (i * 7) & 255), 'Spacer.stl', 'model/stl', 'share'); return 0")
        try await until("no share sheet") { c.presentedViewController is UIActivityViewController }
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("out"), f = try XCTUnwrap(FileManager.default.enumerator(at: out, includingPropertiesForKeys: nil)?.compactMap { $0 as? URL }.first { $0.lastPathComponent == "Spacer.stl" })
        let d = try Data(contentsOf: f); XCTAssertEqual(d.count, 1_500_000); XCTAssertEqual(d[1_234_567], UInt8((1_234_567 * 7) & 255)); c.dismiss(animated: false)
    }
    /// (the phone takes the page's memory back while the app is away: it comes back where it was)
    @MainActor func testThePagesProcessGoes() async throws {
        let (_, w) = try await app(); try await box(w, "Still here"); try await saved(w)
        try await js(w, "window.__same = 1; return 0"); let kill = Selector(("_killWebContentProcessAndResetState")); try XCTSkipUnless(w.responds(to: kill)); w.perform(kill)
        try await until("the page didn't start again", 120) { try await js(w, "return !window.__same && !!(window.dadcad && window.dadcad.kernel && !document.querySelector('.splash'))") as? Bool == true }
        do { try await until("the part isn't back", 60) { try await js(w, "return window.dadcad.doc.name === 'Still here' && window.dadcad.lastResult?.bodies.length === 1") as? Bool == true } } catch {
            print("TIMES: what's open instead:", try await js(w, "const a = window.dadcad; return [a.doc.name, a.lastResult?.bodies.length, a.kernel.busy, (await a.store.list()).map((p) => p.name).join('|'), localStorage.getItem('dadcad-record')?.slice(-900)].join(', ')") as? String ?? "nothing"); throw error
        }
    }
    /// (a part that needs more memory than there is: the page goes in the middle of a step, and starts again without that step, saying which. It did it again at every start before 0.30.1)
    @MainActor func testAStepTakesThePageDown() async throws {
        let (_, w) = try await app(); let kill = Selector(("_killWebContentProcessAndResetState")); try XCTSkipUnless(w.responds(to: kill))
        try await box(w, "Too much"); try await js(w, """
          const a = window.dadcad; a.doc.features.push({ id: 'h', name: 'Bore', type: 'primitive', shape: 'cylinder', params: { diameter: '6', height: '40' }, plane: { origin: [20, 15, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ['0', '0', '-5'], rotate: '0', centered: false, op: 'cut', targets: ['b'] });
          a.commit('bore'); for (let k = 0; k < 600; k++) { await new Promise((r) => setTimeout(r, 100)); if (a.status.get('h') && a.kernel.busy === 0) break; }
          window.__same = 1; void a.kernel.call('hang', { at: 'h' }).catch(() => {}); a.doc.features[0].params.height = '12'; a.commit('lower'); return 0;
        """)
        try await until("nothing was written down") { try await js(w, "const a = window.dadcad, d = await a.store.here(a.doc.id); return (localStorage.getItem('dadcad-building') ?? '').includes('\"at\":\"h\"') && d?.features[0].params.height === '12'") as? Bool == true }
        try await until("a long build doesn't keep the screen on") { UIApplication.shared.isIdleTimerDisabled }; w.perform(kill)
        try await until("the page didn't start again", 120) { try await js(w, "return !window.__same && !!(window.dadcad && window.dadcad.kernel && !document.querySelector('.splash'))") as? Bool == true }
        do { try await until("the part isn't there without the step", 60) { try await js(w, "const a = window.dadcad; return a.doc.name === 'Too much' && a.lastResult?.bodies.length === 1 && a.status.get('h')?.out === true && !a.status.get('b')?.error") as? Bool == true } } catch {
            print("TIMES: instead:", try await js(w, "const a = window.dadcad; return [a.doc.name, a.lastResult?.bodies.length, JSON.stringify([...a.status]), localStorage.getItem('dadcad-record')?.slice(-900)].join(', ')") as? String ?? "nothing"); throw error
        }
        let said = try await js(w, "return document.querySelector('.toasts')?.innerText.replace(/\\s+/g, ' ')") as? String ?? ""; XCTAssertTrue(said.contains("“Bore” brought DadCAD down"), said)
        try await until("the screen is kept on for good") { !UIApplication.shared.isIdleTimerDisabled }
    }
    /// (connected, then the page starts again: it still knows its server, and the key is in the keychain)
    @MainActor func testItKnowsItsServer() async throws {
        guard let server = ProcessInfo.processInfo.environment["SERVER"] else { throw XCTSkip("no server to connect to") }
        let (_, w) = try await app(); let ask = "window.webkit.messageHandlers.dadcad.postMessage"
        func again() async throws {
            try await js(w, "window.__same = 1; setTimeout(() => location.reload(), 50); return 0")
            try await until("the page didn't start again", 120) { try await js(w, "return !window.__same && !!(window.dadcad && window.dadcad.kernel && !document.querySelector('.splash'))") as? Bool == true }
        }
        // (a simulator that's just been started can take longer over its first word to the server than the app waits)
        try await until("it didn't connect", 60) { try await js(w, "return !!(await \(ask)({ name: 'connect', args: { address: '\(server)', user: 'dad', password: 'cad' } }))") as? Bool == true }; try await again()
        try await until("the page has forgotten its server") { try await js(w, "return !!window.__DADCAD_HOST__.server && window.dadcad.store.serverOk") as? Bool == true }
        XCTAssertNotNil(Vault { _ in }.link?.token, "the keychain didn't keep the key")
        try await js(w, "await \(ask)({ name: 'disconnect', args: {} }); return 0"); try await again(); let s = try await js(w, "return window.__DADCAD_HOST__.server === null") as? Bool; XCTAssertEqual(s, true, "it still thinks it's connected")
    }
    @MainActor func testZItsStorageIsCleared() async throws {
        let (_, w) = try await app(); try await box(w, "From the files"); try await saved(w)
        try await js(w, "window.__same = 1; return 0"); w.load(URLRequest(url: URL(string: "about:blank")!)); try await until("the page didn't go") { w.url?.absoluteString == "about:blank" && !w.isLoading }
        await WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast); w.load(URLRequest(url: Pages.home))
        try await until("the page didn't start again", 120) { try await js(w, "return !window.__same && !!(window.dadcad && window.dadcad.kernel && !document.querySelector('.splash'))") as? Bool == true }
        let names = try await js(w, "return (await window.dadcad.store.list()).map((p) => p.name).join('|')") as? String ?? ""; XCTAssertTrue(names.contains("From the files"), names)
    }
    /// a 20 mm cube
    private func cube() -> Data {
        var d = Data(count: 80); func put<T>(_ v: T) { withUnsafeBytes(of: v) { d.append(contentsOf: $0) } }
        let v = (0..<8).map { i in [Float32(i & 1 != 0 ? 20 : 0), Float32(i & 2 != 0 ? 20 : 0), Float32(i & 4 != 0 ? 20 : 0)] }, f = [0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5]
        put(UInt32(12)); for t in 0..<12 { for _ in 0..<3 { put(Float32(0)) }; for k in 0..<3 { for x in v[f[3 * t + k]] { put(x) } }; put(UInt16(0)) }; return d
    }
}
