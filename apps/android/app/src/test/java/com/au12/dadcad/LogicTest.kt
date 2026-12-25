package com.au12.dadcad

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.nio.file.Files

class LogicTest {
    @Test fun addresses() {
        mapOf(
            "192.168.1.20:3000" to "http://192.168.1.20:3000/", "http://tower:3000" to "http://tower:3000/", "tower.local" to "http://tower.local/", "https://10.0.0.5/dad/" to "https://10.0.0.5/dad/",
            "cad.example.com" to "https://cad.example.com/", "http://cad.example.com" to "https://cad.example.com/", "http://cad.example.com:80/" to "https://cad.example.com/", "http://cad.example.com:8443/x/index.html" to "https://cad.example.com:8443/x/",
            "100.90.1.2:3000" to "http://100.90.1.2:3000/", " https://cad.example.com/api/health " to "https://cad.example.com/", "[fd00::5]:3000" to "http://[fd00::5]:3000/",
        ).forEach { (typed, is_) -> assertEquals(typed, is_, Address.of(typed)) }
        listOf("", "   ", "ftp://x.y", "file:///etc/passwd", "http://", "http://me:pw@tower").forEach { assertThrows(it, Address.Bad::class.java) { Address.of(it) } }
    }
    @Test fun whatIsHome() {
        listOf("172.16.0.1", "172.31.255.1", "127.0.0.1", "100.127.0.1", "nas", "x.lan").forEach { assertTrue(it, Address.atHome(it)) }
        listOf("172.32.0.1", "100.128.0.1", "8.8.8.8", "192.169.0.1", "10.0.0.1.example.com", "example.com", "1234567", "").forEach { assertFalse(it, Address.atHome(it)) }
    }
    @Test fun nothingPersonalIsWrittenDown() {
        val s = Trace.clean("GET https://cad.example.com/api/x Authorization: Bearer abcDEF123._-x from 192.168.1.20:3000 me@example.com " + "k".repeat(43) + " Basic YWRhbTpwYXNz")
        listOf("cad.example", "abcDEF", "192.168", "me@", "kkkk", "YWRh").forEach { assertFalse("$it in $s", s.contains(it)) }
    }
    @Test fun partsAreKeptAndDropped() {
        val p = Parts(Files.createTempDirectory("parts").toFile())
        p.keep("a1", "{\"n\":1}"); p.keep("b-2", "{}"); p.keep("a1", "{\"n\":2}")
        assertEquals(setOf("a1", "b-2"), p.all().toSet()); assertEquals("{\"n\":2}", p.one("a1")); p.drop("a1"); assertEquals(listOf("b-2"), p.all())
        listOf("../x", "a/b", "", "x".repeat(81)).forEach { assertThrows(it, IllegalArgumentException::class.java) { p.keep(it, "{}") } }
    }
    /** the page going down: any number of times while it's away or long after it started, six in a row on screen and it's asked */
    @Test fun thePageStartsAgain() {
        val r = Restarts(); var now = 1_000_000L
        repeat(50) { r.started(now); r.away(); now += 5_000; assertTrue("away, $it", r.down(now)) }
        repeat(50) { r.started(now); now += 61_000; assertTrue("a minute on, $it", r.down(now)) }
        var soon = 0; do { r.started(now); now += 3_000; soon++ } while (r.down(now) && soon < 99); assertEquals(6, soon); assertEquals(106, r.all)
        r.asked(); r.started(now); now += 3_000; assertTrue("asked", r.down(now))
    }
    @Test fun fileNames() { assertEquals("a b c.stl", Bridge.safe("a/b:c.stl")); assertEquals("DadCAD", Bridge.safe("..")); assertEquals("etc passwd", Bridge.safe("../etc/passwd").trim()) }

    /** against the real server (the repository's own, started here), with and without a password */
    @Test fun againstTheRealServer() {
        val js = java.io.File("../../../server/server.mjs").canonicalFile; val dist = java.io.File("../../../dist/index.html"); assumeTrue(js.exists() && dist.exists())
        fun run(user: String, pass: String, f: (String) -> Unit) {
            val port = 4600 + (Math.random() * 900).toInt(); val data = Files.createTempDirectory("srv").toFile()
            val p = ProcessBuilder("node", js.path).redirectErrorStream(true).redirectOutput(java.io.File("/dev/null")).apply { environment().putAll(mapOf("PORT" to "$port", "DATA_DIR" to data.path, "BASIC_AUTH_USER" to user, "BASIC_AUTH_PASS" to pass)) }.start()
            try { val s = Server {}; for (k in 0..80) { if (runCatching { s.ask("http://127.0.0.1:$port/", "health").status }.getOrNull() == 200) break; Thread.sleep(50) }; f("127.0.0.1:$port") } finally { p.destroy(); data.deleteRecursively() }
        }
        val s = Server {}; val part = "{\"format\":\"dadcad\",\"id\":\"p1\",\"name\":\"Bracket\",\"modified\":5}"
        run("", "") { at ->
            val l = s.connect(at, "", "", "Test phone"); assertEquals("http://$at/", l.url); assertTrue(l.token!!.length > 40)
            assertEquals(200, s.ask(l.url, "projects/p1", "PUT", mapOf("Content-Type" to "application/json"), part, "Bearer ${l.token}").status)
            assertEquals(409, s.ask(l.url, "projects/p1", "PUT", mapOf("X-DadCAD-Base" to "1"), part.replace("5", "9"), "Bearer ${l.token}").status)
        }
        run("adam", "se:cret") { at ->
            assertThrows(NeedsPassword::class.java) { s.connect(at, "", "", "Test phone") }; assertThrows(NeedsPassword::class.java) { s.connect(at, "adam", "wrong", "Test phone") }
            val l = s.connect(at, "adam", "se:cret", "Test phone"); assertEquals(401, s.ask(l.url, "projects").status); assertEquals(200, s.ask(l.url, "projects", auth = "Bearer ${l.token}").status)
            assertEquals(200, s.ask(l.url, "devices/me", "DELETE", auth = "Bearer ${l.token}").status); assertEquals(401, s.ask(l.url, "projects", auth = "Bearer ${l.token}").status)
        }
        assertTrue(assertThrows(Exception::class.java) { s.connect("127.0.0.1:9", "", "", "x") }.message!!.contains("nothing answers"))
    }
}
