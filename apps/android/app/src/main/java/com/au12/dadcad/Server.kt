package com.au12.dadcad

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64

data class Link(val url: String, val name: String, val device: String?, val token: String?)
class Answer(val status: Int, val body: String)
/** the server asks for a user name and password (or those given were wrong) */
class NeedsPassword : Exception("password")

/** Talking to a DadCAD server. A phone gives the password once and gets a key of its own, which can be taken back without touching the rest. */
class Server(private val trace: (String) -> Unit) {
    fun ask(base: String, path: String, method: String = "GET", headers: Map<String, String> = emptyMap(), body: String? = null, auth: String? = null, wait: Int = 15_000): Answer {
        val t0 = System.nanoTime(); var said = "failed"
        try {
            val c = URL(base + "api/" + path).openConnection() as HttpURLConnection
            // (a key is never carried on to wherever else an answer points)
            c.instanceFollowRedirects = false; c.connectTimeout = minOf(wait, 8_000); c.readTimeout = wait; c.requestMethod = method; c.useCaches = false
            c.setRequestProperty("X-DadCAD-App", "1")
            headers.forEach { (k, v) -> if (k.equals("Content-Type", true) || k.startsWith("X-DadCAD-", true)) c.setRequestProperty(k, v) }
            if (auth != null) c.setRequestProperty("Authorization", auth)
            if (body != null) { val b = body.toByteArray(); c.doOutput = true; c.setFixedLengthStreamingMode(b.size); c.outputStream.use { it.write(b) } }
            val code = c.responseCode; said = "$code"
            return Answer(code, (if (code >= 400) c.errorStream else c.inputStream)?.use { it.readBytes().toString(Charsets.UTF_8) } ?: "")
        } catch (e: IOException) { said = e.javaClass.simpleName; throw e } finally { trace("api $method ${path.substringBefore('?').replace(Regex("/[\\w-]{8,}"), "/…")} $said ${(System.nanoTime() - t0) / 1_000_000} ms") }
    }

    fun connect(typed: String, user: String, password: String, phone: String): Link {
        val base = Address.of(typed); val host = URL(base).host
        val hello = try { ask(base, "health") } catch (e: Exception) { throw Exception(why(e, host)) }
        if (hello.status in 300..399) throw Exception("$host sends this somewhere else. Try its address with https:// in front.")
        val ok = runCatching { JSONObject(hello.body).optBoolean("ok") }.getOrDefault(false)
        if (hello.status == 401) throw Exception("Something in front of $host asks for a password of its own (a proxy?). DadCAD can't get past that.")
        if (!ok) throw Exception("There's something at $host, but it isn't DadCAD.")
        val auth = if (user.isEmpty() && password.isEmpty()) null else "Basic " + Base64.getEncoder().encodeToString("$user:$password".toByteArray())
        val r = ask(base, "devices", "POST", mapOf("Content-Type" to "application/json"), JSONObject().put("name", phone).toString(), auth)
        return when (r.status) {
            200 -> JSONObject(r.body).let { Link(base, host, it.getString("id"), it.getString("token")) }
            401 -> throw NeedsPassword()
            // (a server from before v0.30 knows no phones: without a password it's open to them all the same)
            404 -> if (ask(base, "projects").status == 200) Link(base, host, null, null) else throw Exception("This server has a password, and needs DadCAD 0.30 or newer to let an app in. Update it first.")
            else -> throw Exception(runCatching { JSONObject(r.body).getString("error") }.getOrDefault("The server answered ${r.status}"))
        }
    }

    companion object {
        fun why(e: Exception, host: String): String = when (e) {
            is java.net.UnknownHostException -> "There's no $host. Check the address, and that this phone is on the same network."
            is java.net.SocketTimeoutException -> "$host doesn't answer. Is the server running, and this phone on the same network?"
            is java.net.ConnectException -> "$host is there, but nothing answers at that port."
            is javax.net.ssl.SSLException -> "$host has no certificate this phone trusts."
            else -> "Couldn't reach $host."
        }
    }
}
