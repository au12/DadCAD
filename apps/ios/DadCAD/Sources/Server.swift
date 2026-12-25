import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct Link: Codable, Equatable { let url: String, name: String, device: String?, token: String? }
struct Answer { let status: Int, body: String }
/// the server asks for a user name and password (or those given were wrong)
struct NeedsPassword: LocalizedError { var errorDescription: String? { "password" } }

/// Talking to a DadCAD server. A phone gives the password once and gets a key of its own, which can be taken back without touching the rest.
final class Server: NSObject, URLSessionTaskDelegate {
    private let trace: (String) -> Void
    private lazy var session: URLSession = {
        let c = URLSessionConfiguration.ephemeral; c.requestCachePolicy = .reloadIgnoringLocalCacheData; c.httpShouldSetCookies = false
        return URLSession(configuration: c, delegate: self, delegateQueue: nil)
    }()
    /// is the phone asking something, with DadCAD behind it?
    private let asking: () async -> Bool
    init(asking: @escaping () async -> Bool = { false }, trace: @escaping (String) -> Void) { self.asking = asking; self.trace = trace }
    // (a key is never carried on to wherever else an answer points)
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }

    func ask(_ base: String, _ path: String, method: String = "GET", headers: [String: String] = [:], body: String? = nil, auth: String? = nil, wait: TimeInterval = 15) async throws -> Answer {
        guard let u = URL(string: base + "api/" + path) else { throw Address.Bad(why: "Bad path") }
        var r = URLRequest(url: u, timeoutInterval: wait); r.httpMethod = method
        // (so a server that wants a password says so, and doesn't ask the system to put up a box for it)
        r.setValue("1", forHTTPHeaderField: "X-DadCAD-App")
        for (k, v) in headers where k.lowercased() == "content-type" || k.lowercased().hasPrefix("x-dadcad-") { r.setValue(v, forHTTPHeaderField: k) }
        if let auth { r.setValue(auth, forHTTPHeaderField: "Authorization") }
        if let body { r.httpBody = Data(body.utf8) }
        let t0 = Date(); var said = "failed"
        let short = path.split(separator: "?")[0].replacingOccurrences(of: "/[\\w-]{8,}", with: "/…", options: .regularExpression)
        defer { trace("api \(method) \(short) \(said) \(Int(Date().timeIntervalSince(t0) * 1000)) ms") }
        do {
            let (d, a) = try await session.data(for: r); let code = (a as? HTTPURLResponse)?.statusCode ?? 0; said = "\(code)"
            return Answer(status: code, body: String(decoding: d, as: UTF8.self))
        } catch { said = "\((error as? URLError)?.code.rawValue ?? -1)"; throw error }
    }

    /// The first word to a machine at home makes an iPhone ask whether DadCAD may, and until that's answered every word fails: it's said again then
    private func hello(_ base: String) async throws -> Answer {
        var left = 3; let end = Date(timeIntervalSinceNow: 120)
        while true {
            do { return try await ask(base, "health") } catch let e as URLError {
                let off = e.code == .notConnectedToInternet, second: UInt64 = 1_000_000_000
                if off { try await Task.sleep(nanoseconds: second) } // (the question takes a moment to come up)
                if await asking(), Date() < end { if !off { try await Task.sleep(nanoseconds: second) }; continue }
                guard off, left > 0 else { throw e }; left -= 1
            }
        }
    }

    func connect(_ typed: String, user: String, password: String, phone: String) async throws -> Link {
        let base = try Address.of(typed), host = URL(string: base)?.host ?? base
        let hello: Answer
        do { hello = try await self.hello(base) } catch { throw Address.Bad(why: Server.why(error, host)) }
        if (300...399).contains(hello.status) { throw Address.Bad(why: "\(host) sends this somewhere else. Try its address with https:// in front.") }
        if hello.status == 401 { throw Address.Bad(why: "Something in front of \(host) asks for a password of its own (a proxy?). DadCAD can't get past that.") }
        guard (json(hello.body)?["ok"] as? Bool) == true else { throw Address.Bad(why: "There's something at \(host), but it isn't DadCAD.") }
        let auth = user.isEmpty && password.isEmpty ? nil : "Basic " + Data("\(user):\(password)".utf8).base64EncodedString()
        let name = String(decoding: try JSONSerialization.data(withJSONObject: ["name": phone]), as: UTF8.self)
        let r = try await ask(base, "devices", method: "POST", headers: ["Content-Type": "application/json"], body: name, auth: auth)
        switch r.status {
        case 200:
            guard let j = json(r.body), let id = j["id"] as? String, let token = j["token"] as? String else { throw Address.Bad(why: "The server's answer made no sense") }
            return Link(url: base, name: host, device: id, token: token)
        case 401: throw NeedsPassword()
        case 404:
            // (a server from before v0.30 knows no phones: without a password it's open to them all the same)
            if try await ask(base, "projects").status == 200 { return Link(url: base, name: host, device: nil, token: nil) }
            throw Address.Bad(why: "This server has a password, and needs DadCAD 0.30 or newer to let an app in. Update it first.")
        default: throw Address.Bad(why: (json(r.body)?["error"] as? String) ?? "The server answered \(r.status)")
        }
    }
    private func json(_ s: String) -> [String: Any]? { (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any] }

    static func why(_ e: Error, _ host: String) -> String {
        switch (e as? URLError)?.code {
        case .cannotFindHost?, .dnsLookupFailed?: return "There's no \(host). Check the address, and that this device is on the same network."
        case .timedOut?: return "\(host) doesn't answer. Is the server running, and this device on the same network?"
        case .cannotConnectToHost?: return "\(host) is there, but nothing answers at that port."
        case .serverCertificateUntrusted?, .serverCertificateHasBadDate?, .serverCertificateHasUnknownRoot?, .serverCertificateNotYetValid?, .secureConnectionFailed?: return "\(host) has no certificate this device trusts."
        case .notConnectedToInternet?: return "This device isn't on a network, or DadCAD may not look for things on it: Settings → Privacy → Local Network."
        default: return "Couldn't reach \(host)."
        }
    }
}
