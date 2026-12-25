package com.au12.dadcad

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Message
import android.os.SystemClock
import android.provider.MediaStore
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File

/** One screen: the web app's own, from the app's own files. What a page can't do goes through [Bridge]. */
class MainActivity : ComponentActivity() {
    private lateinit var root: FrameLayout; private var web: WebView? = null
    private lateinit var trace: Trace; private lateinit var bridge: Bridge
    lateinit var opened: Opened; private set
    private val restarts = Restarts(); private var gone = false

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        trace = Trace(File(filesDir, "record")); trace.catchCrashes(version()); trace.line("start ${version()}")
        opened = Opened(contentResolver); bridge = Bridge(this, Vault(this), Parts(File(filesDir, "parts")), trace)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        root = FrameLayout(this); setContentView(root); bars(true, "#1f2933") // (the splash's, until the page says)
        // the page stays clear of the bars, the camera's hole and the keyboard; what's round it takes the page's colour
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, i -> val s = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()); v.setPadding(s.left, s.top, s.right, s.bottom); WindowInsetsCompat.CONSUMED }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            // (as in a browser: back closes what's open, and only with nothing open is DadCAD put away)
            override fun handleOnBackPressed() { val w = web ?: return finish(); w.evaluateJavascript("!!(window.dadcad && window.dadcad.backStep())") { if (it != "true") moveTaskToBack(true) } }
        })
        if (saved == null) take(intent)
        side(); start()
    }
    override fun onConfigurationChanged(now: Configuration) { super.onConfigurationChanged(now); side() }
    /** a phone on its side has no height to spare: the clock goes, as it does on an iPhone (a swipe from the top brings it for a moment) */
    private fun side() {
        val c = resources.configuration; val bars = WindowCompat.getInsetsController(window, root); bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (c.orientation == Configuration.ORIENTATION_LANDSCAPE && c.screenHeightDp < 480) bars.hide(WindowInsetsCompat.Type.statusBars()) else bars.show(WindowInsetsCompat.Type.statusBars())
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); take(intent); web?.evaluateJavascript("window.dispatchEvent(new Event('dadcad-opened'))", null) }
    // (a page that went down while DadCAD was away starts again now that it's back)
    override fun onStart() { super.onStart(); if (gone) start() }
    override fun onStop() { super.onStop(); restarts.away() }
    override fun onPause() { super.onPause(); web?.onPause() }
    override fun onResume() { super.onResume(); web?.onResume() }
    override fun onDestroy() { web?.destroy(); web = null; super.onDestroy() }

    private fun take(i: Intent) {
        val u = when (i.action) { Intent.ACTION_VIEW -> i.data; Intent.ACTION_SEND -> IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java); else -> null } ?: return
        // (content: only: another app must not be able to have DadCAD read its own files by a path)
        if (u.scheme == "content" && u.authority != "$packageName.files") { trace.line("opened with a file"); opened.add(u) }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun start() {
        val pkg = WebViewCompat.getCurrentWebViewPackage(this)
        if ((pkg?.versionName?.substringBefore('.')?.toIntOrNull() ?: 999) < NEEDS || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return old(pkg?.versionName)
        // (a page that went down in the middle of a build had the screen kept on: the new one asks for that itself)
        val w = WebView(this); web = w; gone = false; restarts.started(SystemClock.elapsedRealtime()); awake(false)
        w.setBackgroundColor(Color.TRANSPARENT); w.overScrollMode = View.OVER_SCROLL_NEVER; w.isVerticalScrollBarEnabled = false; w.isHapticFeedbackEnabled = false
        w.settings.apply {
            javaScriptEnabled = true; domStorageEnabled = true; allowFileAccess = false; allowContentAccess = false; setSupportZoom(false); textZoom = 100
            cacheMode = WebSettings.LOAD_NO_CACHE; mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW; setSupportMultipleWindows(true); setGeolocationEnabled(false)
        }
        w.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        val here = setOf(HOME.trimEnd('/'))
        WebViewCompat.addWebMessageListener(w, "DadCADHost", here) { _, m, _, main, reply ->
            val said = m.data; if (main && said != null) bridge.on(said) { answer -> runOnUiThread { reply.postMessage(answer) } }
        }
        told = null; tell()
        w.webViewClient = Client(); w.webChromeClient = Chrome()
        root.addView(w, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        w.loadUrl(HOME)
    }
    private var told: ScriptHandler? = null
    /** what the page knows of the phone from its first line on. Said again when the server changes: a page that starts again goes by it */
    fun tell() {
        val w = web ?: return; told?.remove()
        val info = JSONObject().put("platform", "android").put("version", version()).put("device", "${Build.MANUFACTURER} ${Build.MODEL}").put("system", "Android ${Build.VERSION.RELEASE}, WebView ${WebViewCompat.getCurrentWebViewPackage(this)?.versionName}").put("server", bridge.serverJson() ?: JSONObject.NULL)
        told = WebViewCompat.addDocumentStartJavaScript(w, "window.__DADCAD_HOST__ = $info;", setOf(HOME.trimEnd('/')))
    }
    private fun old(version: String?) {
        trace.line("WebView $version is too old")
        root.addView(TextView(this).apply { text = "DadCAD needs a newer Android System WebView. Update it in the Play Store, then open DadCAD again."; textSize = 18f; setPadding(64, 200, 64, 64) })
    }

    private inner class Client : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, r: WebResourceRequest): WebResourceResponse {
            val u = r.url
            // (nothing is ever fetched from anywhere else: a part can't make the page call out)
            if (u.scheme != "https" || u.host != HOST) return none(403)
            val path = u.path!!.trimStart('/').ifEmpty { "index.html" }
            if (path.startsWith("_opened/")) return path.removePrefix("_opened/").toIntOrNull()?.let { opened.open(it) }?.let { WebResourceResponse("application/octet-stream", null, 200, "OK", mapOf("Cache-Control" to "no-store"), it) } ?: none(404)
            return try { WebResourceResponse(TYPES[path.substringAfterLast('.')] ?: "application/octet-stream", if (path.endsWith(".wasm")) null else "utf-8", 200, "OK", emptyMap(), assets.open("web/$path")) } catch (e: java.io.IOException) { none(404) }
        }
        private fun none(code: Int) = WebResourceResponse("text/plain", "utf-8", code, "No", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        override fun shouldOverrideUrlLoading(view: WebView, r: WebResourceRequest): Boolean { if (r.url.host == HOST) return false; outside(r.url); return true }
        override fun onRenderProcessGone(view: WebView, d: RenderProcessGoneDetail): Boolean {
            val again = restarts.down(SystemClock.elapsedRealtime())
            trace.line("the page went down (${if (d.didCrash()) "crashed" else "out of memory"}; ${restarts.all}, ${restarts.inARow} in a row)")
            root.removeAllViews(); web = null; view.destroy()
            // (every change is saved as it's made: it comes back where it was)
            if (!again) ask() else if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) start() else gone = true
            return true
        }
        private fun ask() {
            AlertDialog.Builder(this@MainActivity).setTitle("DadCAD keeps stopping").setMessage("It may need more memory than there is. Closing other apps can help.")
                .setPositiveButton("Start again") { _, _ -> restarts.asked(); start() }.setCancelable(false).show()
        }
    }
    private fun outside(u: Uri) { if (u.scheme == "https" || u.scheme == "http" || u.scheme == "mailto") runCatching { startActivity(Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }

    // ---- files and pictures picked for the page
    private var picking: ValueCallback<Array<Uri>>? = null; private var photo: Uri? = null
    private val pick = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val cb = picking; picking = null; val shot = photo; photo = null
        val got = if (r.resultCode != Activity.RESULT_OK) null else r.data?.data ?: r.data?.clipData?.getItemAt(0)?.uri ?: shot
        cb?.onReceiveValue(if (got == null) null else arrayOf(got))
    }
    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, cb: ValueCallback<Array<Uri>>, p: FileChooserParams): Boolean {
            picking?.onReceiveValue(null); picking = cb
            val pictures = p.acceptTypes.any { it.startsWith("image/") }
            val get = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType(if (pictures) "image/*" else "*/*")
            val ask = if (!pictures) get else Intent.createChooser(get, null).apply {
                val f = File(File(cacheDir, "photos").apply { mkdirs(); listFiles()?.forEach { it.delete() } }, "photo.jpg")
                val u = FileProvider.getUriForFile(this@MainActivity, "$packageName.files", f); photo = u
                val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, u).addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION); camera.clipData = ClipData.newRawUri(null, u)
                putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
            }
            return try { pick.launch(ask); true } catch (e: Exception) { picking = null; false }
        }
        // (a link that opens in a new window: to the browser)
        override fun onCreateWindow(view: WebView, dialog: Boolean, byTap: Boolean, result: Message): Boolean {
            val t = WebView(this@MainActivity); t.webViewClient = object : WebViewClient() { override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean { if (byTap) outside(r.url); v.destroy(); return true } }
            (result.obj as WebView.WebViewTransport).webView = t; result.sendToTarget(); return true
        }
        override fun onConsoleMessage(m: android.webkit.ConsoleMessage): Boolean { if (m.messageLevel() == android.webkit.ConsoleMessage.MessageLevel.ERROR) trace.line("console ${m.message().take(300)} (${m.sourceId().substringAfterLast('/')}:${m.lineNumber()})"); return !BuildConfig.DEBUG }
    }

    // ---- what the bridge asks for
    private var saving: Triple<File, String, (Any?) -> Unit>? = null
    private val save = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val (f, _, done) = saving ?: return@registerForActivityResult; saving = null; val u = r.data?.data
        if (r.resultCode != Activity.RESULT_OK || u == null) { done(false); return@registerForActivityResult }
        Thread { done(runCatching { contentResolver.openOutputStream(u, "wt")!!.use { o -> f.inputStream().use { it.copyTo(o) } }; true }.onFailure { trace.line("save: ${it.message}") }.getOrDefault(false)) }.start()
    }
    fun saveAs(f: File, type: String, done: (Any?) -> Unit) { saving?.third?.invoke(false); saving = Triple(f, type, done); save.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(type).putExtra(Intent.EXTRA_TITLE, f.name)) }
    fun share(f: File, type: String) {
        val u = FileProvider.getUriForFile(this, "$packageName.files", f)
        val i = Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, u).putExtra(Intent.EXTRA_TITLE, f.name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION); i.clipData = ClipData.newRawUri(f.name, u)
        // (slicers take a file to open more often than one that's sent: each app that would open it is offered as well, all but DadCAD)
        val open = Intent(Intent.ACTION_VIEW).setDataAndType(u, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val openers = packageManager.queryIntentActivities(open, PackageManager.MATCH_DEFAULT_ONLY).map { it.activityInfo }.filter { it.packageName != packageName }.map { Intent(open).setClassName(it.packageName, it.name) }
        startActivity(Intent.createChooser(i, null).putExtra(Intent.EXTRA_INITIAL_INTENTS, openers.toTypedArray()).putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, arrayOf(componentName)))
    }
    fun shareText(text: String, title: String) = startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text).putExtra(Intent.EXTRA_TITLE, title), null))
    fun copy(text: String) = getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("DadCAD", text))
    fun awake(on: Boolean) = if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    fun bars(dark: Boolean, color: String) { root.setBackgroundColor(Color.parseColor(color)); WindowCompat.getInsetsController(window, root).apply { isAppearanceLightStatusBars = !dark; isAppearanceLightNavigationBars = !dark } }
    fun phone(): String = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}".let { if (Build.MODEL.startsWith(Build.MANUFACTURER, true)) Build.MODEL else it }
    fun version(): String = BuildConfig.VERSION_NAME
    fun state(): JSONObject { val m = Runtime.getRuntime(); return JSONObject().put("version", version()).put("phone", phone()).put("android", Build.VERSION.RELEASE).put("webview", WebViewCompat.getCurrentWebViewPackage(this)?.versionName).put("restarts", restarts.all).put("memory_mb", (m.totalMemory() - m.freeMemory()) shr 20).put("free_mb", filesDir.usableSpace shr 20) }

    companion object {
        const val HOST = "appassets.androidplatform.net"; const val HOME = "https://$HOST/"
        /** the oldest web view the screens are right in (their colours are mixed with color-mix) */
        private const val NEEDS = 111
        private val TYPES = mapOf("html" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css", "json" to "application/json", "wasm" to "application/wasm", "png" to "image/png", "svg" to "image/svg+xml", "woff" to "font/woff", "woff2" to "font/woff2", "ttf" to "font/ttf", "ico" to "image/x-icon", "txt" to "text/plain")
    }
}
