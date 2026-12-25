import WebKit

/// The screens, from the app's own files, and the files other apps opened with DadCAD. Nothing here goes to a network.
final class Pages: NSObject, WKURLSchemeHandler {
    static let scheme = "dadcad", home = URL(string: "dadcad://app/")!
    private let web = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true).standardizedFileURL
    private let io = DispatchQueue(label: "pages", qos: .userInitiated, attributes: .concurrent)
    private var live = Set<ObjectIdentifier>() // (asked for and not answered or called off yet; main thread only)
    private static let types = ["html": "text/html; charset=utf-8", "js": "text/javascript; charset=utf-8", "mjs": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8", "json": "application/json",
                                "wasm": "application/wasm", "png": "image/png", "svg": "image/svg+xml", "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "ico": "image/x-icon", "txt": "text/plain; charset=utf-8"]

    // ---- files opened with DadCAD: waiting until the page asks for them, then read once
    private var next = 1, waiting: [(id: Int, name: String)] = [], at: [Int: URL] = [:]
    func opened(_ copy: URL) { let id = next; next += 1; at[id] = copy; waiting.append((id, copy.lastPathComponent)) }
    func take() -> [[String: Any]] { defer { waiting = [] }; return waiting.map { ["url": "\(Pages.home)_opened/\($0.id)", "name": $0.name] } }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let key = ObjectIdentifier(task as AnyObject), u = task.request.url!; live.insert(key)
        var path = u.path; while path.hasPrefix("/") { path.removeFirst() }
        var file = path.isEmpty ? web.appendingPathComponent("index.html") : web.appendingPathComponent(path).standardizedFileURL, once = false
        if path.hasPrefix("_opened/"), let id = Int(path.dropFirst(8)), let f = at.removeValue(forKey: id) { file = f; once = true }
        else if !file.path.hasPrefix(web.path + "/") { file = URL(fileURLWithPath: "/dev/null/none") }
        io.async {
            let data = try? Data(contentsOf: file, options: once ? [] : .mappedIfSafe); if once { try? FileManager.default.removeItem(at: file) }
            DispatchQueue.main.async {
                guard self.live.remove(key) != nil else { return }
                let type = Pages.types[file.pathExtension.lowercased()] ?? "application/octet-stream"
                let head = HTTPURLResponse(url: u, statusCode: data == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": type, "Content-Length": "\(data?.count ?? 0)", "Cache-Control": "no-store"])!
                task.didReceive(head); task.didReceive(data ?? Data()); task.didFinish()
            }
        }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) { live.remove(ObjectIdentifier(task as AnyObject)) }
}
