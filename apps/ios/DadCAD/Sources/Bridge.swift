import UIKit
import WebKit

/// What the screens ask of the phone (src/native/host.ts): a name and its arguments in, an answer or an error's words back.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    private weak var app: WebViewController?
    private let vault: Vault, parts: Parts, trace: Trace, pages: Pages, server: Server
    private let disk = DispatchQueue(label: "disk"), out = FileManager.default.temporaryDirectory.appendingPathComponent("out", isDirectory: true)
    private var writing: [String: (URL, FileHandle)] = [:], next = 0 // (on `disk`)

    init(app: WebViewController, vault: Vault, parts: Parts, trace: Trace, pages: Pages) {
        self.app = app; self.vault = vault; self.parts = parts; self.trace = trace; self.pages = pages; server = Server(asking: { await MainActor.run { UIApplication.shared.applicationState != .active } }) { trace.line($0) }
    }
    var serverJson: Any { vault.link.map { ["url": $0.url, "name": $0.name, "device": $0.device ?? NSNull()] as [String: Any] } ?? NSNull() }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard m.frameInfo.isMainFrame, m.frameInfo.securityOrigin.protocol == Pages.scheme, let b = m.body as? [String: Any], let name = b["name"] as? String else { return replyHandler(nil, "Not from DadCAD's own page") }
        let a = b["args"] as? [String: Any] ?? [:]
        let no = { (e: Error) in if !(e is NeedsPassword) { self.trace.line("\(name): \(e.localizedDescription)") }; DispatchQueue.main.async { replyHandler(nil, e.localizedDescription) } }
        let yes = { (v: Any?) in DispatchQueue.main.async { replyHandler(v ?? NSNull(), nil) } }
        switch name {
        case "http", "connect", "disconnect": Task { do { yes(try await self.net(name, a)) } catch { no(error) } }
        case "awake": UIApplication.shared.isIdleTimerDisabled = a["on"] as? Bool ?? false; yes(nil)
        case "bars": app?.bars(dark: a["dark"] as? Bool ?? false, color: a["color"] as? String ?? "#f2f4f1"); yes(nil)
        case "copy": UIPasteboard.general.string = a["text"] as? String; yes(nil)
        case "shareText": app?.share([URL(string: a["text"] as? String ?? "") ?? (a["text"] ?? "")]); yes(nil)
        case "opened": yes(pages.take())
        case "record":
            var state = app?.state() ?? [:]; state["kept"] = parts.all().count; state["server"] = vault.link == nil ? "none" : vault.link?.token != nil ? "connected" : "connected without a key"
            yes(["lines": trace.lines(), "crash": trace.lastCrash() ?? NSNull(), "state": state])
        case "fileEnd":
            disk.async {
                guard let id = a["id"] as? String, let (f, h) = self.writing.removeValue(forKey: id) else { return no(Address.Bad(why: "No such file")) }
                do { try h.close() } catch { return no(error) }
                DispatchQueue.main.async { if a["how"] as? String == "save" { self.app?.save(f) { yes($0) } } else { self.app?.share([f]); yes(true) } }
            }
        default: disk.async { do { yes(try self.files(name, a)) } catch { no(error) } }
        }
    }

    private func net(_ name: String, _ a: [String: Any]) async throws -> Any? {
        switch name {
        case "connect":
            let phone = await MainActor.run { UIDevice.current.model }
            vault.link = try await server.connect(a["address"] as? String ?? "", user: a["user"] as? String ?? "", password: a["password"] as? String ?? "", phone: phone)
            trace.line("connected to a server"); await app?.tell(); return serverJson
        case "disconnect":
            if let l = vault.link, let t = l.token { _ = try? await server.ask(l.url, "devices/me", method: "DELETE", auth: "Bearer \(t)", wait: 4) }
            vault.link = nil; await app?.tell(); return nil
        default:
            guard let l = vault.link else { throw Address.Bad(why: "no server") }
            guard let path = a["path"] as? String, !path.contains(".."), !path.hasPrefix("/") else { throw Address.Bad(why: "Bad path") }
            // (a save on the way when the app is put away is finished)
            let hold = await MainActor.run { UIApplication.shared.beginBackgroundTask() }
            defer { Task { @MainActor in UIApplication.shared.endBackgroundTask(hold) } }
            let r = try await server.ask(l.url, path, method: a["method"] as? String ?? "GET", headers: a["headers"] as? [String: String] ?? [:], body: a["body"] as? String, auth: l.token.map { "Bearer \($0)" }, wait: path == "health" ? 5 : 30)
            return ["status": r.status, "body": r.body]
        }
    }
    private func files(_ name: String, _ a: [String: Any]) throws -> Any? {
        let id = a["id"] as? String ?? ""
        switch name {
        case "keep": try parts.keep(id, a["json"] as? String ?? ""); return nil
        case "drop": try parts.drop(id); return nil
        case "kept": return parts.all()
        case "keptOne": return try parts.one(id)
        case "log": trace.line("page " + String((a["line"] as? String ?? "").prefix(500))); return nil
        case "fileBegin":
            next += 1; let id = "f\(next)", fm = FileManager.default
            // (each in a folder of its own, so it can keep its name; yesterday's go)
            for d in (try? fm.contentsOfDirectory(at: out, includingPropertiesForKeys: [.creationDateKey])) ?? [] where ((try? d.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast) < Date(timeIntervalSinceNow: -86400) { try? fm.removeItem(at: d) }
            let dir = out.appendingPathComponent(UUID().uuidString, isDirectory: true); try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            let f = dir.appendingPathComponent(Bridge.safe(a["name"] as? String ?? "")); fm.createFile(atPath: f.path, contents: nil); writing[id] = (f, try FileHandle(forWritingTo: f)); return id
        case "filePart":
            guard let w = writing[id], let d = Data(base64Encoded: a["data"] as? String ?? "") else { throw Address.Bad(why: "No such file") }
            try w.1.write(contentsOf: d); return nil
        default: throw Address.Bad(why: "Unknown: \(name)")
        }
    }
    /// a name any file system takes
    static func safe(_ n: String) -> String {
        var s = n.replacingOccurrences(of: "[\\\\/:*?\"<>|\\x00-\\x1f]", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        while s.hasPrefix(".") { s.removeFirst() }
        s = String(s.prefix(120)); return s.isEmpty ? "DadCAD" : s
    }
}
