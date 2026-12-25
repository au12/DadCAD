package com.au12.dadcad

import java.net.URI

/** What someone typed for their server, made into its address. */
object Address {
    class Bad(message: String) : Exception(message)

    /** only these are spoken to in plain http: machines at home or on one's own network (Tailscale's are 100.64 to 100.127) */
    fun atHome(host: String): Boolean {
        val h = host.lowercase().trim('[', ']')
        if (h == "localhost" || h.endsWith(".local") || h.endsWith(".lan") || h.endsWith(".home.arpa") || h.endsWith(".internal")) return true
        if (h.contains(':')) return h == "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")
        if (!h.contains('.')) return h.isNotEmpty() && h.any { !it.isDigit() }
        val n = h.split('.').map { it.toIntOrNull() ?: return false }
        if (n.size != 4 || n.any { it !in 0..255 }) return false
        return n[0] == 10 || n[0] == 127 || (n[0] == 192 && n[1] == 168) || (n[0] == 172 && n[1] in 16..31) || (n[0] == 169 && n[1] == 254) || (n[0] == 100 && n[1] in 64..127)
    }

    /** "192.168.1.20:3000", "cad.example.com/dad/" or a whole address → its base, ending in a slash */
    fun of(typed: String): String {
        val t = typed.trim(); if (t.isEmpty()) throw Bad("Type your server's address")
        val scheme = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*)://").find(t)?.groupValues?.get(1)?.lowercase()
        if (scheme != null && scheme != "http" && scheme != "https") throw Bad("That isn't a web address")
        val u = try { URI(if (scheme == null) "http://$t" else t) } catch (e: Exception) { throw Bad("That isn't an address: $t") }
        val host = u.host ?: throw Bad("That isn't an address: $t")
        if (u.userInfo != null) throw Bad("Leave the user name and password out of the address")
        val path = (u.rawPath ?: "").substringBefore("/api/").replace(Regex("/(index\\.html)?$"), "")
        val s = if (atHome(host)) scheme ?: "http" else "https"
        // (http's own port on an address that's made https would knock at the wrong door)
        val port = if (u.port == -1 || (s == "https" && u.port == 80)) "" else ":${u.port}"
        return "$s://$host$port$path/"
    }
}
