import Foundation
#if canImport(Glibc)
import Glibc
#endif

var bad = Core.wrong()
/// the repository's real server, on a spare port, with and without a password
func serve(_ user: String, _ pass: String, _ f: (String) async throws -> Void) async throws {
    let port = Int.random(in: 4600...5400), data = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString), p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/env"); p.arguments = ["node", "../../server/server.mjs"]; p.standardOutput = FileHandle.nullDevice; p.standardError = FileHandle.nullDevice
    p.environment = ProcessInfo.processInfo.environment.merging(["PORT": "\(port)", "DATA_DIR": data.path, "BASIC_AUTH_USER": user, "BASIC_AUTH_PASS": pass]) { $1 }
    try p.run(); defer { p.terminate(); try? FileManager.default.removeItem(at: data) }
    let s = Server { _ in }; for _ in 0..<80 { if (try? await s.ask("http://127.0.0.1:\(port)/", "health"))?.status == 200 { break }; try await Task.sleep(nanoseconds: 50_000_000) }
    try await f("127.0.0.1:\(port)")
}
func want(_ what: String, _ ok: Bool) { if !ok { bad.append(what) } }
let s = Server { _ in }, part = "{\"format\":\"dadcad\",\"id\":\"p1\",\"name\":\"Bracket\",\"modified\":5}"
do {
    try await serve("", "") { at in
        let l = try await s.connect(at, user: "", password: "", phone: "Test"); want("a key", (l.token ?? "").count > 40 && l.url == "http://\(at)/")
        let put = try await s.ask(l.url, "projects/p1", method: "PUT", headers: ["Content-Type": "application/json"], body: part, auth: "Bearer \(l.token!)"); want("a part saved", put.status == 200)
        let clash = try await s.ask(l.url, "projects/p1", method: "PUT", headers: ["X-DadCAD-Base": "1"], body: part.replacingOccurrences(of: "5", with: "9"), auth: "Bearer \(l.token!)"); want("a clash told", clash.status == 409)
    }
    try await serve("adam", "se:cret") { at in
        do { _ = try await s.connect(at, user: "", password: "", phone: "Test"); bad.append("let in without a password") } catch is NeedsPassword {}
        do { _ = try await s.connect(at, user: "adam", password: "wrong", phone: "Test"); bad.append("let in with a wrong one") } catch is NeedsPassword {}
        let l = try await s.connect(at, user: "adam", password: "se:cret", phone: "Test"), a = "Bearer \(l.token!)"
        let none = try await s.ask(l.url, "projects").status, with = try await s.ask(l.url, "projects", auth: a).status, off = try await s.ask(l.url, "devices/me", method: "DELETE", auth: a).status, after = try await s.ask(l.url, "projects", auth: a).status
        want("the key opens it, and not once it's taken back: \(none) \(with) \(off) \(after)", none == 401 && with == 200 && off == 200 && after == 401)
    }
    do { _ = try await s.connect("127.0.0.1:9", user: "", password: "", phone: "x"); bad.append("connected to nothing") } catch { want("says nothing answers: \(error.localizedDescription)", error.localizedDescription.contains("nothing answers")) }
} catch { bad.append("the server: \(error)") }
print(bad.isEmpty ? "all right" : bad.joined(separator: "\n")); exit(bad.isEmpty ? 0 : 1)
