package com.au12.dadcad

import android.app.Instrumentation
import android.app.UiAutomation
import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PointF
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.provider.MediaStore
import android.view.InputDevice
import android.view.MotionEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.webkit.WebStorage
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.FixMethodOrder
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs
import kotlin.math.hypot

/**
 * The whole app on a phone or an emulator, used the way it's used: real touches, the back gesture, turned on its side, a file sent out and
 * one opened, a real DadCAD server, the page's process gone and its storage cleared. A picture of each is kept (see .github/workflows/android.yml).
 * The server: -e server 10.0.2.2:3456 (user dad, password cad); without it that test is left out.
 */
@RunWith(AndroidJUnit4::class) @FixMethodOrder(MethodSorters.NAME_ASCENDING)
class RunsTest {
    private val at = InstrumentationRegistry.getInstrumentation(); private val ui: UiAutomation = at.uiAutomation; private val app = at.targetContext
    private val server: String? = InstrumentationRegistry.getArguments().getString("server")

    // ---- hands and eyes
    private fun say(s: String) = at.sendStatus(0, Bundle().apply { putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n    $s") })
    private fun shell(c: String) = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand(c)).use { it.readBytes().decodeToString() }
    private fun until(what: String, wait: Long = 30, f: () -> Boolean) { val end = SystemClock.uptimeMillis() + wait * 1000; while (SystemClock.uptimeMillis() < end) { if (runCatching(f).getOrDefault(false)) return; SystemClock.sleep(200) }; picture("wrong"); throw AssertionError(what) }
    /** the phone's own "… isn't responding" lies over everything and catches the touches: told to wait, it goes */
    private fun clear() {
        val r = ui.rootInActiveWindow ?: return; if (r.packageName != "android" || r.findAccessibilityNodeInfosByText("responding").isEmpty()) return
        var n: AccessibilityNodeInfo? = r.findAccessibilityNodeInfosByText("Wait").firstOrNull(); while (n != null && !n.isClickable) n = n.parent
        n?.performAction(AccessibilityNodeInfo.ACTION_CLICK); say("(put a “… isn't responding” away)"); SystemClock.sleep(800)
    }
    private var shots = 0
    private fun picture(name: String) { clear(); at.waitForIdleSync(); val f = File(app.getExternalFilesDir(null), "$name.png"); f.outputStream().use { ui.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it) }; shots++ }
    private fun page(s: ActivityScenario<MainActivity>): WebView { var w: WebView? = null; until("no page") { s.onActivity { w = (it.findViewById<FrameLayout>(android.R.id.content).getChildAt(0) as FrameLayout).getChildAt(0) as? WebView }; w != null }; return w!! }
    /** what some JavaScript comes to; a promise is waited for */
    private fun js(w: WebView, code: String, wait: Long = 60): String {
        fun one(c: String): String { val l = CountDownLatch(1); var r = "null"; w.post { w.evaluateJavascript(c) { r = it; l.countDown() } }; assertTrue("the page doesn't answer", l.await(wait, TimeUnit.SECONDS)); return JSONTokener(r).nextValue().toString() }
        one("window.__r = undefined; (async () => { $code })().then((v) => { window.__r = 'V' + v; }, (e) => { window.__r = 'E' + (e && e.message || e); }); 0")
        for (k in 0 until wait * 10) { val r = one("window.__r === undefined ? '' : window.__r"); if (r.isNotEmpty()) { assertTrue(r.drop(1), r[0] == 'V'); return r.drop(1) }; SystemClock.sleep(100) }
        throw AssertionError("still waiting after $wait s: ${code.take(80)}")
    }
    private fun yes(w: WebView, code: String) = js(w, "return !!($code)") == "true"
    private fun up(w: WebView) = until("the app never came up", 120) { yes(w, "window.dadcad && window.dadcad.kernel && !document.querySelector('.splash')") }
    private fun quiet(w: WebView) = js(w, "for (let k = 0, q = 0; k < 900 && q < 4; k++) { await new Promise((r) => setTimeout(r, 100)); q = window.dadcad.kernel.busy === 0 ? q + 1 : 0; } if (window.dadcad.kernel.busy) throw new Error('the kernel never finished'); return 0", 100)

    /** each finger along its own path, as a hand would */
    private fun fingers(vararg paths: Pair<PointF, PointF>, steps: Int = 12, hold: Long = 0) {
        clear(); val down = SystemClock.uptimeMillis(); val n = paths.size
        val props = Array(n) { i -> MotionEvent.PointerProperties().apply { id = i; toolType = MotionEvent.TOOL_TYPE_FINGER } }
        fun send(action: Int, k: Int, count: Int) {
            val c = Array(count) { i -> MotionEvent.PointerCoords().apply { val (a, b) = paths[i]; x = a.x + (b.x - a.x) * k / steps; y = a.y + (b.y - a.y) * k / steps; pressure = 1f; size = 1f } }
            val e = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, count, props, c, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0); ui.injectInputEvent(e, true); e.recycle()
        }
        send(MotionEvent.ACTION_DOWN, 0, 1); for (i in 1 until n) send(MotionEvent.ACTION_POINTER_DOWN or (i shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), 0, i + 1)
        if (paths.any { (a, b) -> a != b }) for (k in 1..steps) { send(MotionEvent.ACTION_MOVE, k, n); SystemClock.sleep(16) } else SystemClock.sleep(40 + hold)
        for (i in n - 1 downTo 1) send(MotionEvent.ACTION_POINTER_UP or (i shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), steps, i + 1); send(MotionEvent.ACTION_UP, steps, 1)
    }
    /** a place on the page (in its own pixels) as a place on the screen */
    private fun screen(w: WebView, x: Float, y: Float): PointF { val p = IntArray(2); at.runOnMainSync { w.getLocationOnScreen(p) }; val k = w.width / js(w, "return innerWidth").toFloat(); return PointF(p[0] + x * k, p[1] + y * k) }
    /** a finger on what says these words: found on the page, looked at (nothing may lie over it), and touched on the glass */
    private fun tap(w: WebView, words: String) {
        var where = ""
        until("nothing to tap says “$words”") {
            where = js(w, """const say = (x) => (x.innerText || '').trim() || x.title || x.getAttribute('aria-label') || x.placeholder || '';
                const all = [...document.querySelectorAll('button, a, input, strong, [role=button]')].filter((x) => x.getClientRects().length && say(x) === ${JSONObject.quote(words)}); const b = all.pop(); if (!b) return '';
                const e = b.closest('button, a') ?? b; e.scrollIntoView({ block: 'nearest' }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
                const q = e.getBoundingClientRect(), x = q.x + q.width / 2, y = q.y + q.height / 2, top = document.elementFromPoint(x, y); return e.contains(top) || top?.contains(e) ? x + ',' + y : '';"""); where.isNotEmpty()
        }
        val (x, y) = where.split(',').map { it.toFloat() }; val p = screen(w, x, y); fingers(p to p); SystemClock.sleep(250)
    }
    private fun back() { ui.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK); SystemClock.sleep(700) }
    /** which app is in front, by what's on the screen */
    private fun front() = ui.rootInActiveWindow?.packageName?.toString() ?: ""
    private fun node(words: String): AccessibilityNodeInfo? = ui.rootInActiveWindow?.findAccessibilityNodeInfosByText(words)?.firstOrNull { it.text?.toString().equals(words, true) && it.isEnabled }

    // ---- parts to work on
    private val box = "{ id: 'b', name: 'b', type: 'primitive', shape: 'box', params: { width: '40', depth: '30', height: '20' }, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ['0', '0', '0'], rotate: '0', centered: false, op: 'new', targets: [] }"
    private fun newPart(w: WebView, name: String, features: String = "") { js(w, "const a = window.dadcad; a.closeModal(); await a.newProject(); a.doc.name = '$name'; ${if (features.isEmpty()) "" else "a.doc.features.push($features); a.commit('box');"} return 0"); quiet(w) }
    private val size = "(() => { const v = window.dadcad.lastResult.bodies.map((b) => [0, 1, 2].map((k) => (b.bbox[1][k] - b.bbox[0][k]).toFixed(2)).join(' × ')); return v.join(', '); })()"
    private fun kept() = File(app.filesDir, "parts").listFiles().orEmpty().filter { it.name.endsWith(".dadcad") }.map { JSONObject(it.readText()).getString("name") }

    @Test fun a_startsAndBuildsAPart() {
        val t0 = SystemClock.uptimeMillis()
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            val w = page(s); up(w); val t1 = SystemClock.uptimeMillis(); picture("01-start")
            assertEquals("24000", js(w, "return Math.round(await window.dadcad.kernel.call('selftest', {}))", 120)); say("on the screen after ${t1 - t0} ms, first part built after ${SystemClock.uptimeMillis() - t0} ms")
            newPart(w, "Emulator", box); assertEquals("40.00 × 30.00 × 20.00", js(w, "return $size")); picture("02-part")
            until("it wasn't kept among the app's files") { "Emulator" in kept() }
            say(js(w, "return performance.getEntriesByType('resource').filter((r) => r.duration > 50).map((r) => r.name.split('/').pop() + ' ' + Math.round(r.duration) + ' ms').join(', ')"))
            say(js(w, "return JSON.parse(localStorage.getItem('dadcad-record') || '[]').slice(-8).join('\\n    ')"))
        }
        ActivityScenario.launch(MainActivity::class.java).use { s -> val w = page(s); up(w); until("the part isn't there after a restart") { yes(w, "window.dadcad.doc.name === 'Emulator' && window.dadcad.lastResult?.bodies.length === 1") } }
    }

    @Test fun b_realTouches() = ActivityScenario.launch(MainActivity::class.java).use { s ->
        val w = page(s); up(w); newPart(w, "Touched")
        tap(w, "Templates"); until("no templates") { yes(w, "document.querySelector('.make-grid')") }; picture("03-templates")
        tap(w, "Box with lid"); until("the template wasn't built", 90) { yes(w, "window.dadcad.lastResult?.bodies.length === 2") }; quiet(w); SystemClock.sleep(900); picture("04-template")
        val cam = { js(w, "const c = window.dadcad.vp.camera; return [...c.position.toArray(), ...c.quaternion.toArray(), c.zoom].map((v) => v.toFixed(3)).join()").split(',').map { it.toFloat() } }
        // (in the part of the view the template's sizes leave uncovered)
        val mid = js(w, "const r = document.querySelector('.vp-canvas').getBoundingClientRect(), q = document.querySelector('.panel.open')?.getBoundingClientRect(); return [r.x + r.width / 2, (r.y + (q ? q.top : r.bottom)) / 2].join()").split(',').map { it.toFloat() }; val c = screen(w, mid[0], mid[1])
        val before = cam(); fingers(PointF(c.x - 200, c.y) to PointF(c.x + 200, c.y + 60)); SystemClock.sleep(500); val turned = cam()
        assertTrue("one finger didn't turn the view: $before → $turned", (3..6).sumOf { abs(turned[it] - before[it]).toDouble() } > 0.1); picture("05-turned")
        fingers(PointF(c.x - 100, c.y) to PointF(c.x - 330, c.y), PointF(c.x + 100, c.y) to PointF(c.x + 330, c.y)); SystemClock.sleep(500); val near = cam()
        assertTrue("two fingers apart didn't zoom in: $turned → $near", abs(near[7] - turned[7]) > 0.05 || hypot(hypot(near[0] - turned[0], near[1] - turned[1]), near[2] - turned[2]) > 5)
        assertTrue("the page itself was zoomed or scrolled", yes(w, "visualViewport.scale === 1 && scrollX === 0 && scrollY === 0")); picture("06-zoomed")
        assertTrue("touches changed the part", yes(w, "window.dadcad.lastResult.bodies.length === 2"))
    }

    @Test fun c_backAndTheBars() {
        val s = ActivityScenario.launch(MainActivity::class.java); val w = page(s); up(w)
        val (top, bottom) = js(w, "return [document.querySelector('.topbar').getBoundingClientRect().top, innerHeight - document.querySelector('.dock').getBoundingClientRect().bottom].join()").split(',').map { it.toFloat() }
        assertTrue("the page isn't fitted between the bars: $top above, $bottom below", abs(top) < 1 && abs(bottom) < 1)
        s.onActivity { a -> val r = a.findViewById<FrameLayout>(android.R.id.content).getChildAt(0); assertTrue("the page runs under the clock", r.paddingTop > 0) }
        tap(w, "Settings"); until("Settings didn't open") { yes(w, "document.querySelector('.set-tab')") }; picture("07-settings")
        back(); assertFalse("back didn't close Settings", yes(w, "document.querySelector('.set-tab')")); assertEquals("back left the app with something open", Lifecycle.State.RESUMED, s.state)
        back(); until("back didn't put the app away") { s.state != Lifecycle.State.RESUMED }
        shell("am start -n ${app.packageName}/com.au12.dadcad.MainActivity"); until("it didn't come back") { s.state == Lifecycle.State.RESUMED }; assertTrue(yes(w, "window.dadcad")); s.close()
    }

    @Test fun d_onItsSideAndInTheDark() = ActivityScenario.launch(MainActivity::class.java).use { s ->
        val w = page(s); up(w); newPart(w, "Sideways", box); js(w, "window.__same = 1; return 0")
        try {
            ui.setRotation(UiAutomation.ROTATION_FREEZE_90); until("it didn't turn") { yes(w, "innerWidth > innerHeight") }; SystemClock.sleep(1200); picture("08-sideways")
            assertTrue("it started over when it was turned", yes(w, "window.__same === 1 && window.dadcad.lastResult.bodies.length === 1"))
            assertTrue("something's outside the screen", yes(w, "[...document.querySelectorAll('.topbar, .dock, canvas')].every((e) => { const r = e.getBoundingClientRect(); return r.left > -1 && r.top > -1 && r.right < innerWidth + 1 && r.bottom < innerHeight + 1; })"))
        } finally { ui.setRotation(UiAutomation.ROTATION_FREEZE_0) }
        until("it didn't turn back") { yes(w, "innerWidth < innerHeight") }
        try { shell("cmd uimode night yes"); until("the page didn't hear that it's dark") { yes(w, "matchMedia('(prefers-color-scheme: dark)').matches") }; SystemClock.sleep(900); picture("09-dark"); assertTrue("it started over in the dark", yes(w, "window.__same === 1")) } finally { shell("cmd uimode night no") }
    }

    @Test fun e_aFileGoesOut() = ActivityScenario.launch(MainActivity::class.java).use { s ->
        val w = page(s); up(w); newPart(w, "Sent", box)
        js(w, "void window.dadcad.exportDialog(); return 0"); tap(w, "Share…"); picture("10-export"); tap(w, "3MF")
        until("the share sheet didn't open", 60) { front().let { it.isNotEmpty() && it != app.packageName } }; SystemClock.sleep(1500); picture("11-share"); say("shared through ${front()}"); assertTrue("DadCAD offers to send it to itself", node("DadCAD") == null)
        val sent = File(app.cacheDir, "out").walk().filter { it.name == "Sent.3mf" }.toList(); assertTrue("no whole file", sent.any { it.length() > 500 && it.inputStream().use { i -> i.read() == 'P'.code && i.read() == 'K'.code } })
        back(); until("it didn't come back from the share sheet") { front() == app.packageName }; quiet(w)
        js(w, "window.dadcad.closeModal(); void window.dadcad.exportDialog(); return 0"); tap(w, "Save it"); tap(w, "STEP"); until("nowhere to save it was offered", 60) { front().let { it.isNotEmpty() && it != app.packageName } }; SystemClock.sleep(1500); picture("12-save")
        until("no Save button") { node("Save")?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true }; until("it didn't come back after saving") { front() == app.packageName }
        until("the file isn't in Downloads: ${shell("ls -la /sdcard/Download")}") { shell("head -c 12 /sdcard/Download/Sent.step") == "ISO-10303-21" }
    }

    /** a 20 mm cube */
    private fun cube(): ByteArray {
        val v = Array(8) { i -> floatArrayOf(if (i and 1 != 0) 20f else 0f, if (i and 2 != 0) 20f else 0f, if (i and 4 != 0) 20f else 0f) }
        val f = listOf(0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5)
        return ByteBuffer.allocate(84 + 50 * 12).order(ByteOrder.LITTLE_ENDIAN).apply { position(80); putInt(12); for (t in 0 until 12) { repeat(3) { putFloat(0f) }; for (k in 0 until 3) v[f[3 * t + k]].forEach { putFloat(it) }; putShort(0) } }.array()
    }
    @Test fun f_aFileComesIn() = ActivityScenario.launch(MainActivity::class.java).use { s ->
        val w = page(s); up(w); newPart(w, "Untitled part")
        val u = app.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, "Cube ${SystemClock.uptimeMillis()}.stl"); put(MediaStore.MediaColumns.MIME_TYPE, "model/stl") })!!
        app.contentResolver.openOutputStream(u)!!.use { it.write(cube()) }
        // (through the app's own list of what it opens, as Files does it)
        app.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(u, "model/stl").setPackage(app.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
        until("the import didn't open", 60) { yes(w, "window.dadcad.mode === 'import'") }; until("nothing to confirm", 90) { yes(w, "(() => { const b = document.querySelector('.confirm'); return b && !b.disabled && b.getClientRects().length; })()") }; SystemClock.sleep(1500); picture("13-import")
        val c = js(w, "const r = document.querySelector('.confirm').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2].join()").split(',').map { it.toFloat() }; val p = screen(w, c[0], c[1]); fingers(p to p)
        until("the cube isn't in the part", 60) { yes(w, "window.dadcad.mode === 'model' && window.dadcad.lastResult?.bodies.length === 1") }; assertEquals("20.00 × 20.00 × 20.00", js(w, "return $size")); picture("14-imported")
    }

    private fun ask(path: String, auth: String): Pair<Int, String> { val c = URL("http://$server/api/$path").openConnection() as HttpURLConnection; c.setRequestProperty("Authorization", auth); c.setRequestProperty("X-DadCAD-App", "1"); return c.responseCode to (if (c.responseCode < 400) c.inputStream.use { it.readBytes().decodeToString() } else "") }
    @Test fun g_aServerOfOnesOwn() {
        assumeTrue("no server to connect to", server != null); val me = "Basic " + Base64.getEncoder().encodeToString("dad:cad".toByteArray())
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            val w = page(s); up(w); newPart(w, "For the server", box); js(w, "window.dadcad.settingsDialog(); return 0"); tap(w, "Server"); picture("15-server")
            tap(w, "192.168.1.20:3000 or cad.example.com"); until("the box wasn't tapped") { yes(w, "document.activeElement?.tagName === 'INPUT'") }; SystemClock.sleep(1500)
            until("the keyboard covers the box or its button") { yes(w, "[document.activeElement, [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Connect')].every((e) => { const r = e.getBoundingClientRect(); return r.top > 0 && r.bottom <= innerHeight; }) && innerHeight < screen.height * 0.75") }; picture("16-keyboard")
            at.sendStringSync(server!!); until("the address isn't all there") { js(w, "return document.activeElement.value") == server }; js(w, "document.activeElement.blur(); return 0"); SystemClock.sleep(600); tap(w, "Connect")
            until("it didn't ask for the password") { yes(w, "document.querySelector('.modal input[type=password]')") }
            val box = { k: Int, t: String -> val r = js(w, "const r = document.querySelectorAll('.modal input')[$k]; r.scrollIntoView({ block: 'center' }); const q = r.getBoundingClientRect(); return [q.x + q.width / 2, q.y + q.height / 2].join()").split(',').map { it.toFloat() }; val p = screen(w, r[0], r[1]); fingers(p to p); SystemClock.sleep(900); at.sendStringSync(t); until("it isn't all typed") { js(w, "return document.querySelectorAll('.modal input')[$k].value") == t }; SystemClock.sleep(200); js(w, "document.activeElement.blur(); return 0"); SystemClock.sleep(600) }
            box(1, "dad"); box(2, "cad"); picture("17-password"); tap(w, "Connect"); until("it didn't connect") { yes(w, "/Connected to/.test(document.querySelector('.modal').innerText)") }; SystemClock.sleep(600); picture("18-connected")
            until("the part didn't reach the server") { ask("projects", me).second.contains("For the server") }
            // (the page starts again by itself, as when the phone has taken its memory back: it still knows)
            js(w, "window.__same = 1; setTimeout(() => location.reload(), 50); return 0"); until("the page didn't start again", 60) { yes(w, "!window.__same") }; up(w); until("the page has forgotten its server") { yes(w, "window.__DADCAD_HOST__.server && window.dadcad.store.serverOk") }
            val l = Vault(app).link!!; assertEquals(200, ask("projects", "Bearer ${l.token}").first); say("connected as ${l.device?.take(4)}…; ${ask("devices", me).second.take(120)}")
        }
        // (after a restart it's still connected, and what's done on the server comes over)
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            val w = page(s); up(w); until("it's not connected after a restart") { yes(w, "window.dadcad.store.serverOk") }; val key = "Bearer ${Vault(app).link!!.token}"
            js(w, "window.dadcad.settingsDialog(); return 0"); tap(w, "Server"); tap(w, "Disconnect"); SystemClock.sleep(300); tap(w, "Disconnect"); until("it's still connected") { yes(w, "/works by itself/.test(document.querySelector('.modal').innerText)") }; assertEquals("its key still works", 401, ask("projects", key).first)
        }
    }

    @Test fun h_thePagesProcessGoes() = ActivityScenario.launch(MainActivity::class.java).use { s ->
        val w = page(s); up(w); newPart(w, "Still here", box); until("it wasn't kept") { "Still here" in kept() }
        w.post { w.loadUrl("chrome://crash") }; until("no new page") { page(s) !== w }; val again = page(s); up(again)
        until("the part isn't back") { yes(again, "window.dadcad.doc.name === 'Still here' && window.dadcad.lastResult?.bodies.length === 1") }; SystemClock.sleep(1200); picture("19-after-a-crash")
    }

    /** a part that needs more memory than there is: the page goes in the middle of a step, and starts again without that step, saying which. It did it again at every start before 0.30.1 */
    @Test fun h2_aStepTakesThePageDown() = ActivityScenario.launch(MainActivity::class.java).use { s ->
        val w = page(s); up(w); newPart(w, "Too much", box)
        js(w, "const a = window.dadcad; a.doc.features.push({ id: 'h', name: 'Bore', type: 'primitive', shape: 'cylinder', params: { diameter: '6', height: '40' }, plane: { origin: [20, 15, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ['0', '0', '-5'], rotate: '0', centered: false, op: 'cut', targets: ['b'] }); a.commit('bore'); return 0"); quiet(w)
        js(w, "const a = window.dadcad; void a.kernel.call('hang', { at: 'h' }).catch(() => {}); a.doc.features[0].params.height = '12'; a.commit('lower'); return 0")
        until("nothing was written down") { yes(w, "(localStorage.getItem('dadcad-building') ?? '').includes('\"at\":\"h\"') && (await window.dadcad.store.here(window.dadcad.doc.id))?.features[0].params.height === '12'") }
        fun lit(): Boolean { var on = false; s.onActivity { on = it.window.attributes.flags and android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON != 0 }; return on }
        until("a long build doesn't keep the screen on") { lit() }
        w.post { w.loadUrl("chrome://crash") }; until("no new page") { page(s) !== w }; val again = page(s); up(again)
        until("the part isn't there without the step") { yes(again, "window.dadcad.doc.name === 'Too much' && window.dadcad.lastResult?.bodies.length === 1 && window.dadcad.status.get('h')?.out === true") }
        val said = js(again, "return document.querySelector('.toasts')?.innerText"); assertTrue(said, said.contains("“Bore” brought DadCAD down")); until("the screen is kept on for good") { !lit() }; SystemClock.sleep(1200); picture("19b-without-that-step")
    }

    @Test fun i_itsStorageIsCleared() {
        val had = kept(); assertTrue("nothing kept so far", had.isNotEmpty()); at.runOnMainSync { WebStorage.getInstance().deleteAllData() }; SystemClock.sleep(1500)
        ActivityScenario.launch(MainActivity::class.java).use { s -> val w = page(s); up(w); val has = js(w, "return (await window.dadcad.store.list()).map((p) => p.name).join('|')").split('|'); assertTrue("gone: ${had - has.toSet()}", has.containsAll(had)); say("${has.size} parts back from the app's own files") }
    }
}
