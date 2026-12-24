import Foundation

/// A second copy of every part among the app's own files: the web view's storage is the phone's to clear, and this is what gets backed up.
final class Parts {
    private let dir: URL
    init(_ dir: URL) { self.dir = dir; try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
    private func of(_ id: String) throws -> URL {
        guard id.range(of: "^[A-Za-z0-9_-]{1,80}$", options: .regularExpression) != nil else { throw Address.Bad(why: "Bad id") }
        return dir.appendingPathComponent(id + ".dadcad")
    }
    func keep(_ id: String, _ json: String) throws { try Data(json.utf8).write(to: of(id), options: .atomic) }
    func drop(_ id: String) throws { let f = try of(id); if FileManager.default.fileExists(atPath: f.path) { try FileManager.default.removeItem(at: f) } }
    func all() -> [String] {
        let fs = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let at = { (u: URL) in (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        return fs.filter { $0.pathExtension == "dadcad" }.sorted { at($0) > at($1) }.map { $0.deletingPathExtension().lastPathComponent }
    }
    func one(_ id: String) throws -> String { try String(contentsOf: of(id), encoding: .utf8) }
}
