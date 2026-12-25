import Foundation
import Security

/// Which server, and its key: in the keychain, on this device only.
final class Vault {
    private let trace: (String) -> Void
    /// (kept here as well: a phone whose keychain won't have it stays connected until the app is started again, and the report says so)
    private var held: Link?, lock = NSLock()
    init(trace: @escaping (String) -> Void) { self.trace = trace }
    private let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.au12.dadcad.server", kSecAttrAccount as String: "link"]
    var link: Link? {
        get {
            lock.lock(); defer { lock.unlock() }
            var g = q; g[kSecReturnData as String] = true; var out: CFTypeRef?
            guard SecItemCopyMatching(g as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return held }
            return try? JSONDecoder().decode(Link.self, from: d)
        }
        set {
            lock.lock(); defer { lock.unlock() }
            held = newValue; SecItemDelete(q as CFDictionary)
            guard let newValue, let d = try? JSONEncoder().encode(newValue) else { return }
            var a = q; a[kSecValueData as String] = d; a[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let s = SecItemAdd(a as CFDictionary, nil); if s != errSecSuccess { trace("the keychain didn't take the server's key (\(s)): connected until the app is started again") }
        }
    }
}
