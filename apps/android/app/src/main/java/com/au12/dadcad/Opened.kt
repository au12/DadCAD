package com.au12.dadcad

import android.content.ContentResolver
import android.net.Uri
import android.provider.OpenableColumns
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Files other apps opened with DadCAD: waiting until the page asks for them, then read once, straight from the app that has them. */
class Opened(private val files: ContentResolver) {
    private val next = AtomicInteger(); private val waiting = ArrayDeque<Pair<Int, String>>(); private val at = ConcurrentHashMap<Int, Uri>()
    @Synchronized fun add(u: Uri) {
        val name = runCatching { files.query(u, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } }.getOrNull() ?: u.lastPathSegment?.substringAfterLast('/') ?: "file"
        val id = next.incrementAndGet(); at[id] = u; waiting.addLast(id to name)
    }
    @Synchronized fun take(): List<Pair<Int, String>> = waiting.toList().also { waiting.clear() }
    fun open(id: Int): InputStream? = at.remove(id)?.let { runCatching { files.openInputStream(it) }.getOrNull() }
}
