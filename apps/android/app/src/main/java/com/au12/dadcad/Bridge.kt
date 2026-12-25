package com.au12.dadcad

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/** What the screens ask of the phone (src/native/host.ts): a name and its arguments in, an answer or an error's words back. */
class Bridge(private val app: MainActivity, private val vault: Vault, private val parts: Parts, private val trace: Trace) {
    private val server = Server { trace.line(it) }
    private val net = Executors.newFixedThreadPool(3); private val disk = Executors.newSingleThreadExecutor()
    private val out = File(app.cacheDir, "out"); private val writing = ConcurrentHashMap<String, Pair<File, FileOutputStream>>(); private val types = ConcurrentHashMap<String, String>()
    private val next = AtomicInteger()

    fun serverJson(): JSONObject? = vault.link?.let { JSONObject().put("url", it.url).put("name", it.name).put("device", it.device ?: JSONObject.NULL) }

    /** answers on whatever thread the work was done on */
    fun on(message: String, reply: (String) -> Unit) {
        val m = JSONObject(message); val id = m.getInt("id"); val name = m.getString("name"); val a = m.optJSONObject("args") ?: JSONObject()
        val done = { v: Any? -> reply(JSONObject().put("id", id).put("value", v ?: JSONObject.NULL).toString()) }
        val work = Runnable {
            try { run(name, a, done) } catch (e: Throwable) { if (e !is NeedsPassword) trace.line("$name: ${e.message}"); reply(JSONObject().put("id", id).put("error", e.message ?: e.javaClass.simpleName).toString()) }
        }
        when (name) { "http", "connect", "disconnect" -> net.execute(work); "awake", "bars", "shareText", "copy" -> app.runOnUiThread(work); else -> disk.execute(work) }
    }

    private fun run(name: String, a: JSONObject, done: (Any?) -> Unit) { when (name) {
        "http" -> {
            val l = vault.link ?: throw Exception("no server"); val h = a.optJSONObject("headers") ?: JSONObject()
            val path = a.getString("path"); require(!path.contains("..") && !path.startsWith("/")) { "Bad path" }
            val r = server.ask(l.url, path, a.optString("method", "GET"), h.keys().asSequence().associateWith { h.getString(it) }, if (a.isNull("body")) null else a.getString("body"), l.token?.let { "Bearer $it" }, if (path == "health") 5_000 else 30_000)
            done(JSONObject().put("status", r.status).put("body", r.body))
        }
        "connect" -> { vault.link = server.connect(a.getString("address"), a.optString("user"), a.optString("password"), app.phone()); trace.line("connected to a server"); app.runOnUiThread { app.tell(); done(serverJson()) } }
        "disconnect" -> { vault.link?.let { l -> if (l.token != null) runCatching { server.ask(l.url, "devices/me", "DELETE", auth = "Bearer ${l.token}", wait = 4_000) } }; vault.link = null; app.runOnUiThread { app.tell(); done(null) } }
        "keep" -> { parts.keep(a.getString("id"), a.getString("json")); done(null) }
        "drop" -> { parts.drop(a.getString("id")); done(null) }
        "kept" -> done(JSONArray(parts.all()))
        "keptOne" -> done(parts.one(a.getString("id")))
        "fileBegin" -> {
            val id = "f${next.incrementAndGet()}"
            // (each in a folder of its own, so it can keep its name; yesterday's go)
            out.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86_400_000 }?.forEach { it.deleteRecursively() }
            val dir = File(out, "${System.currentTimeMillis()}-$id").apply { mkdirs() }; val f = File(dir, safe(a.getString("name")))
            writing[id] = f to FileOutputStream(f); types[id] = a.optString("type").ifEmpty { "application/octet-stream" }; done(id)
        }
        "filePart" -> { writing.getValue(a.getString("id")).second.write(Base64.decode(a.getString("data"), Base64.NO_WRAP)); done(null) }
        "fileEnd" -> { val id = a.getString("id"); val (f, s) = writing.remove(id)!!; s.close(); val type = types.remove(id)!!; app.runOnUiThread { if (a.getString("how") == "save") app.saveAs(f, type, done) else { app.share(f, type); done(true) } } }
        "shareText" -> { app.shareText(a.getString("text"), a.optString("title")); done(null) }
        "copy" -> { app.copy(a.getString("text")); done(null) }
        "awake" -> { app.awake(a.getBoolean("on")); done(null) }
        "bars" -> { app.bars(a.getBoolean("dark"), a.getString("color")); done(null) }
        "opened" -> done(JSONArray(app.opened.take().map { (id, name) -> JSONObject().put("url", "${MainActivity.HOME}_opened/$id").put("name", name) }))
        "log" -> { trace.line("page " + a.getString("line").take(500)); done(null) }
        "record" -> done(JSONObject().put("lines", trace.lines()).put("crash", trace.lastCrash() ?: JSONObject.NULL).put("state", app.state().put("kept", parts.all().size).put("server", if (vault.link == null) "none" else if (vault.link?.token != null) "connected" else "connected without a key")))
        else -> throw Exception("Unknown: $name")
    } }

    companion object { /** a name any file system takes */ fun safe(n: String) = n.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), " ").trim().trimStart('.').take(120).ifEmpty { "DadCAD" } }
}
