import Foundation
import Security

/// Which server, and its key: in the keychain, on this device only.
final class Vault {
    private let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "com.au12.dadcad.server", kSecAttrAccount as String: "link"]
    var link: Link? {
        get {
            var g = q; g[kSecReturnData as String] = true; var out: CFTypeRef?
            guard SecItemCopyMatching(g as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
            return try? JSONDecoder().decode(Link.self, from: d)
        }
        set {
            SecItemDelete(q as CFDictionary)
            guard let newValue, let d = try? JSONEncoder().encode(newValue) else { return }
            var a = q; a[kSecValueData as String] = d; a[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(a as CFDictionary, nil)
        }
    }
}
