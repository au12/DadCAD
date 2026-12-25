import Foundation

/// What someone typed for their server, made into its address. (apps/android's Address.kt is the same, and has the same tests.)
enum Address {
    struct Bad: LocalizedError { let why: String; var errorDescription: String? { why } }

    /// only these are spoken to in plain http: machines at home or on one's own network (Tailscale's are 100.64 to 100.127)
    static func atHome(_ host: String) -> Bool {
        let h = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if h == "localhost" || [".local", ".lan", ".home.arpa", ".internal"].contains(where: h.hasSuffix) { return true }
        if h.contains(":") { return h == "::1" || ["fe80:", "fc", "fd"].contains(where: h.hasPrefix) }
        if !h.contains(".") { return !h.isEmpty && h.contains { !$0.isNumber } }
        let n = h.split(separator: ".", omittingEmptySubsequences: false).map { Int($0) }
        guard n.count == 4, n.allSatisfy({ $0 != nil && (0...255).contains($0!) }) else { return false }
        let a = n[0]!, b = n[1]!
        return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) || (a == 169 && b == 254) || (a == 100 && (64...127).contains(b))
    }

    /// "192.168.1.20:3000", "cad.example.com/dad/" or a whole address → its base, ending in a slash
    static func of(_ typed: String) throws -> String {
        let t = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { throw Bad(why: "Type your server's address") }
        var scheme: String?
        if let r = t.range(of: "://") { scheme = t[..<r.lowerBound].lowercased(); if scheme != "http" && scheme != "https" { throw Bad(why: "That isn't a web address") } }
        guard let u = URLComponents(string: scheme == nil ? "http://" + t : t), let host = u.host, !host.isEmpty else { throw Bad(why: "That isn't an address: \(t)") }
        if u.user != nil || u.password != nil { throw Bad(why: "Leave the user name and password out of the address") }
        var path = u.percentEncodedPath
        if let r = path.range(of: "/api/") { path = String(path[..<r.lowerBound]) }
        if path.hasSuffix("/index.html") { path.removeLast(11) }
        while path.hasSuffix("/") { path.removeLast() }
        let s = atHome(host) ? scheme ?? "http" : "https"
        // (http's own port on an address that's made https would knock at the wrong door)
        let port = u.port == nil || (s == "https" && u.port == 80) ? "" : ":\(u.port!)"
        return "\(s)://\(host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host)\(port)\(path)/"
    }
}
