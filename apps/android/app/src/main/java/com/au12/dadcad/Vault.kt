package com.au12.dadcad

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Which server, and its key, locked with one the phone's own keystore holds and never gives out. */
class Vault(context: Context) {
    private val p = context.getSharedPreferences("server", Context.MODE_PRIVATE)
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey("server", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder("server", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()); generateKey()
        }
    }
    var link: Link?
        get() {
            val url = p.getString("url", null) ?: return null
            val token = p.getString("token", null)?.let { s -> runCatching { val b = Base64.decode(s, Base64.NO_WRAP); Cipher.getInstance("AES/GCM/NoPadding").run { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)); String(doFinal(b, 12, b.size - 12)) } }.getOrNull() }
            return Link(url, p.getString("name", "")!!, p.getString("device", null), token)
        }
        set(v) = p.edit().run {
            clear()
            if (v != null) {
                putString("url", v.url); putString("name", v.name); putString("device", v.device)
                if (v.token != null) { val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }; putString("token", Base64.encodeToString(c.iv + c.doFinal(v.token.toByteArray()), Base64.NO_WRAP)) }
            }
            apply()
        }
}
