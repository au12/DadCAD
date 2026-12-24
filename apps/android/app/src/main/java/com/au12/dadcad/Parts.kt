package com.au12.dadcad

import java.io.File

/** A second copy of every part among the app's own files: the web view's storage is the phone's to clear, and this is what gets backed up. */
class Parts(private val dir: File) {
    init { dir.mkdirs() }
    private fun of(id: String): File { require(ID.matches(id)) { "Bad id" }; return File(dir, "$id.dadcad") }
    @Synchronized fun keep(id: String, json: String) { val f = of(id); val t = File(dir, "$id.tmp"); t.writeText(json); if (!t.renameTo(f)) { f.delete(); check(t.renameTo(f)) { "Couldn't keep it" } } }
    @Synchronized fun drop(id: String) { of(id).delete() }
    fun all(): List<String> = (dir.listFiles() ?: emptyArray()).filter { it.name.endsWith(".dadcad") }.sortedByDescending { it.lastModified() }.map { it.name.removeSuffix(".dadcad") }
    fun one(id: String): String = of(id).readText()
    companion object { private val ID = Regex("^[\\w-]{1,80}$") }
}
