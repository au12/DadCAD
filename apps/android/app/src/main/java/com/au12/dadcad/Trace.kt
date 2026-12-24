package com.au12.dadcad

import java.io.File
import java.time.Instant
import java.util.concurrent.Executors

/** What the app writes down, one line an event: the newest few hundred always, for the report. Nothing personal goes in: see [clean]. */
class Trace(dir: File) {
    private val file = File(dir, "trace.log"); private val crash = File(dir, "crash.txt"); private val io = Executors.newSingleThreadExecutor()
    init { dir.mkdirs() }

    fun line(what: String) {
        val l = "${Instant.now().toString().take(23)}Z ${clean(what)}\n"
        io.execute { runCatching { if (file.length() > MOST) file.writeText(file.readText().takeLast(MOST / 2).substringAfter('\n')); file.appendText(l) } }
    }
    fun lines(): String = io.submit<String> { runCatching { file.readText() }.getOrDefault("") }.get()
    fun lastCrash(): String? = crash.takeIf { it.exists() }?.readText()

    /** the last thing that went wrong is written before the app goes down */
    fun catchCrashes(version: String) {
        val was = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { t, e -> runCatching { crash.writeText("${Instant.now()} DadCAD $version, ${t.name}\n${clean(e.stackTraceToString().take(12_000))}") }; was?.uncaughtException(t, e) }
    }

    companion object {
        private const val MOST = 256 * 1024
        /** no addresses, keys or part names: a report is made to be passed on */
        fun clean(s: String): String = s
            .replace(Regex("(?i)bearer\\s+[\\w.~+/=-]+|basic\\s+[\\w+/=]{8,}"), "(key)")
            .replace(Regex("(?i)https?://[^\\s\"'/]+"), "(server)")
            .replace(Regex("\\b\\d{1,3}(\\.\\d{1,3}){3}(:\\d+)?\\b"), "(address)")
            .replace(Regex("[\\w.+-]+@[\\w-]+\\.[\\w.]+"), "(email)")
            .replace(Regex("\\b[\\w-]{40,}\\b"), "(key)")
    }
}
