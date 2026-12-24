import WebKit
import XCTest
@testable import DadCAD

final class CoreTests: XCTestCase {
    func testPartsWithNoScreen() { XCTAssertEqual(Core.wrong(), []) }
    func testFileNames() { XCTAssertEqual(Bridge.safe("a/b:c.stl"), "a b c.stl"); XCTAssertEqual(Bridge.safe(".."), "DadCAD") }

    /// the whole app, in the simulator: the page starts, the kernel builds a part, a file goes out and one comes in
    @MainActor func testItRuns() async throws {
        let c = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first?.rootViewController as? WebViewController }.first)
        let web = try XCTUnwrap(c.view.subviews.compactMap { $0 as? WKWebView }.first)
        func js(_ s: String) async throws -> Any? { try await web.callAsyncJavaScript(s, contentWorld: .page) }
        var up = false
        for _ in 0..<120 { up = ((try? await js("return !!(window.dadcad && window.dadcad.kernel && !document.querySelector('.splash'))")) as? Bool) ?? false; if up { break }; try await Task.sleep(nanoseconds: 1_000_000_000) }
        XCTAssertTrue(up, "the app never came up")
        let how = try await js("""
          const out = {}, w = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('nothing after ' + ms + ' ms'), ms))]), t = async (k, f) => { try { out[k] = await w(f(), 20000); } catch (e) { out[k] = 'ERR ' + (e && e.message || e); } };
          out.secure = window.isSecureContext; out.isolated = !!window.crossOriginIsolated; out.busy = window.dadcad.kernel.busy; out.origin = location.origin;
          await t('index', async () => { const r = await fetch('index.html'); return r.status + ' ' + r.headers.get('content-type'); });
          await t('blobWorker', () => new Promise((ok) => { const x = new Worker(URL.createObjectURL(new Blob(['postMessage(1 + 1)'], { type: 'text/javascript' }))); x.onmessage = (e) => ok('says ' + e.data); x.onerror = (e) => ok('error ' + e.message); }));
          await t('selftest', () => window.dadcad.kernel.call('selftest', {}));
          out.files = performance.getEntriesByType('resource').map((r) => r.name.split('/').pop() + ' ' + Math.round(r.duration)).slice(0, 40);
          out.record = JSON.parse(localStorage.getItem('dadcad-record') || '[]').slice(-12); return JSON.stringify(out);
        """) as? String
        let vol = try await js("""
          const a = window.dadcad; a.newProject(); const xy = { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] };
          a.doc.features.push({ id: 'b', name: 'b', type: 'primitive', shape: 'box', params: { width: '40', depth: '30', height: '20' }, plane: xy, offset: ['0', '0', '0'], rotate: '0', centered: false, op: 'new', targets: [] });
          a.commit('box'); for (let k = 0; k < 600; k++) { await new Promise((r) => setTimeout(r, 100)); if (a.lastResult && a.lastResult.bodies.length && a.kernel.busy === 0) break; }
          const b = a.lastResult && a.lastResult.bodies[0]; if (!b) return 0; return b.volume ?? (b.bbox[1][0] - b.bbox[0][0]) * (b.bbox[1][1] - b.bbox[0][1]) * (b.bbox[1][2] - b.bbox[0][2]);
        """) as? Double
        XCTAssertEqual(vol ?? 0, 24000, accuracy: 1, how ?? "it said nothing")
    }
}
