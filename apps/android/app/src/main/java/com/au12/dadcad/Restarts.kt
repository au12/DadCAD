package com.au12.dadcad

/**
 * When the page's own process goes (the phone takes its memory back while DadCAD is away, or a part needed more than there is), the page starts again,
 * however often that is. Only one that keeps going down within a minute of starting, with DadCAD on screen all the while, isn't started for the sixth
 * time by itself: then it's asked. (Until 0.30.1 every time counted, and the fourth closed the app.) Times in milliseconds.
 */
class Restarts {
    var all = 0; private set
    var inARow = 0; private set
    private var began = Long.MIN_VALUE / 2; private var wasAway = false
    /** the page is being started */
    fun started(now: Long) { began = now; wasAway = false }
    /** DadCAD was put away */
    fun away() { wasAway = true }
    /** it went down: is it to start again by itself? */
    fun down(now: Long): Boolean { all++; inARow = if (wasAway || now - began > 60_000) 0 else inARow + 1; return inARow <= 5 }
    /** the person wants it started again */
    fun asked() { inARow = 0 }
}
