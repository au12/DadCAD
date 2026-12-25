import Foundation
#if canImport(DadCAD)
@testable import DadCAD
#endif

/// The checks of the parts with no screen: run by XCTest on a Mac, and as a plain program on Linux (tools/check-core.sh).
enum Core {
    static func wrong() -> [String] {
        var bad: [String] = []
        for (typed, want) in ["192.168.1.20:3000": "http://192.168.1.20:3000/", "http://tower:3000": "http://tower:3000/", "tower.local": "http://tower.local/", "https://10.0.0.5/dad/": "https://10.0.0.5/dad/",
                              "cad.example.com": "https://cad.example.com/", "http://cad.example.com": "https://cad.example.com/", "http://cad.example.com:80/": "https://cad.example.com/", "http://cad.example.com:8443/x/index.html": "https://cad.example.com:8443/x/",
                              "100.90.1.2:3000": "http://100.90.1.2:3000/", " https://cad.example.com/api/health ": "https://cad.example.com/", "[fd00::5]:3000": "http://[fd00::5]:3000/"] {
            let got = (try? Address.of(typed)) ?? "refused"; if got != want { bad.append("address \(typed): \(got)") }
        }
        for t in ["", "   ", "ftp://x.y", "file:///etc/passwd", "http://", "http://me:pw@tower"] where (try? Address.of(t)) != nil { bad.append("address \(t) taken") }
        for h in ["172.16.0.1", "172.31.255.1", "127.0.0.1", "100.127.0.1", "nas", "x.lan"] where !Address.atHome(h) { bad.append("\(h) isn't home") }
        for h in ["172.32.0.1", "100.128.0.1", "8.8.8.8", "192.169.0.1", "10.0.0.1.example.com", "example.com", "1234567", ""] where Address.atHome(h) { bad.append("\(h) is home") }
        let s = Trace.clean("GET https://cad.example.com/api/x Authorization: Bearer abcDEF123._-x from 192.168.1.20:3000 me@example.com " + String(repeating: "k", count: 43) + " Basic YWRhbTpwYXNz")
        for w in ["cad.example", "abcDEF", "192.168", "me@", "kkkk", "YWRh"] where s.contains(w) { bad.append("the record has \(w): \(s)") }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString), p = Parts(dir)
        do {
            try p.keep("a1", "{\"n\":1}"); try p.keep("b-2", "{}"); try p.keep("a1", "{\"n\":2}")
            let one = try p.one("a1"); if Set(p.all()) != ["a1", "b-2"] || one != "{\"n\":2}" { bad.append("parts kept: \(p.all())") }
            try p.drop("a1"); try p.drop("a1"); if p.all() != ["b-2"] { bad.append("parts dropped: \(p.all())") }
        } catch { bad.append("parts: \(error)") }
        for id in ["../x", "a/b", "", String(repeating: "x", count: 81)] where (try? p.keep(id, "{}")) != nil { bad.append("part \(id) kept") }
        // the page going down: any number of times while it's away or long after it started, six in a row on screen and it's asked
        var r = Restarts(), now = Date(timeIntervalSince1970: 1_800_000_000)
        for k in 1...50 { r.started(now); r.away(); now += 5; if !r.down(now) { bad.append("away, it isn't started again after \(k)"); break } }
        for k in 1...50 { r.started(now); now += 61; if !r.down(now) { bad.append("a minute on, it isn't started again after \(k)"); break } }
        var soon = 0; repeat { r.started(now); now += 3; soon += 1 } while r.down(now) && soon < 99; if soon != 6 || r.all != 106 { bad.append("in a row, it asks after \(soon) (of \(r.all))") }
        r.asked(); r.started(now); now += 3; if !r.down(now) { bad.append("asked, it isn't started again") }
        let t = Trace(dir); for k in 0..<6000 { t.line("line \(k) " + String(repeating: "x", count: 80)) }
        let l = t.lines(); if l.utf8.count > 300_000 || !l.contains("line 5999 ") { bad.append("the record holds \(l.utf8.count)") }
        try? FileManager.default.removeItem(at: dir); return bad
    }
}
