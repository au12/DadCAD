package com.au12.dadcad

import android.graphics.Bitmap
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** The whole app, on a device or an emulator: the page starts from the app's files, the kernel builds a part, it's kept, and it's there after a restart. */
@RunWith(AndroidJUnit4::class)
class RunsTest {
    private val at = InstrumentationRegistry.getInstrumentation()
    private fun web(s: ActivityScenario<MainActivity>): WebView { lateinit var w: WebView; s.onActivity { w = ((it.findViewById<FrameLayout>(android.R.id.content)).getChildAt(0) as FrameLayout).getChildAt(0) as WebView }; return w }
    /** what some JavaScript comes to; a promise is waited for */
    private fun js(w: WebView, code: String, wait: Long = 90): String {
        fun one(c: String): String { val l = CountDownLatch(1); var r = "null"; w.post { w.evaluateJavascript(c) { r = it; l.countDown() } }; assertTrue("no answer", l.await(wait, TimeUnit.SECONDS)); return JSONTokener(r).nextValue().toString() }
        one("window.__r = undefined; (async () => { $code })().then((v) => { window.__r = 'V' + v; }, (e) => { window.__r = 'E' + (e && e.message || e); }); 0")
        for (k in 0 until wait * 5) { val r = one("window.__r === undefined ? '' : window.__r"); if (r.isNotEmpty()) { assertTrue(r, r[0] == 'V'); return r.drop(1) }; Thread.sleep(200) }
        throw AssertionError("still waiting after $wait s: ${code.take(80)}")
    }
    private fun up(w: WebView) { for (k in 0 until 120) { if (js(w, "return !!(window.dadcad && window.dadcad.kernel && !document.querySelector('.splash'))") == "true") return; Thread.sleep(1000) }; throw AssertionError("the app never came up") }
    private fun picture(name: String) { val f = File(at.targetContext.getExternalFilesDir(null), "$name.png"); f.outputStream().use { at.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it) } }

    @Test fun itRuns() {
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            val w = web(s); up(w); picture("1-start")
            val record = "JSON.parse(localStorage.getItem('dadcad-record') || '[]').slice(-10).join(' | ')"
            val made = js(w, """const a = window.dadcad; a.newProject(); a.doc.name = 'Emulator'; a.doc.features.push({ id: 'b', name: 'b', type: 'primitive', shape: 'box', params: { width: '40', depth: '30', height: '20' }, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ['0', '0', '0'], rotate: '0', centered: false, op: 'new', targets: [] });
                a.commit('box'); for (let k = 0; k < 600; k++) { await new Promise((r) => setTimeout(r, 100)); if (a.lastResult && a.lastResult.bodies.length && a.kernel.busy === 0) return (await a.kernel.call('selftest', {})) + ''; } return $record;""", 120)
            assertEquals("24000", made.toDouble().let { Math.round(it) }.toString()); js(w, "await new Promise((r) => setTimeout(r, 2500)); return 0"); picture("2-part")
            assertTrue("it wasn't kept", js(w, "return (await new Promise((r) => { setTimeout(() => r(0), 500); })) || 1") == "1" && File(at.targetContext.filesDir, "parts").listFiles()!!.any { it.readText().contains("Emulator") })
            js(w, "window.dadcad.settingsDialog(); [...document.querySelectorAll('.set-tab')].find((b) => b.textContent === 'Server').click(); return 0"); Thread.sleep(800); picture("3-server")
        }
        ActivityScenario.launch(MainActivity::class.java).use { s -> val w = web(s); up(w); assertEquals("Emulator", js(w, "for (let k = 0; k < 50 && window.dadcad.doc.name !== 'Emulator'; k++) await new Promise((r) => setTimeout(r, 200)); return window.dadcad.doc.name")) }
    }
}
