import Foundation

/// When the page's own process goes (the phone takes its memory back while DadCAD is away, or a part needed more than there is), the page starts again,
/// however often that is. Only one that keeps going down within a minute of starting, with DadCAD on screen all the while, isn't started for the sixth
/// time by itself: then it's asked. (Until 0.30.1 every time counted: after the sixth, days later perhaps, the screen stayed empty.)
struct Restarts {
    private(set) var all = 0, inARow = 0
    private var began = Date.distantPast, wasAway = false
    /// the page is being started
    mutating func started(_ now: Date = Date()) { began = now; wasAway = false }
    /// DadCAD was put away
    mutating func away() { wasAway = true }
    /// it went down: is it to start again by itself?
    mutating func down(_ now: Date = Date()) -> Bool { all += 1; inARow = wasAway || now.timeIntervalSince(began) > 60 ? 0 : inARow + 1; return inARow <= 5 }
    /// the person wants it started again
    mutating func asked() { inARow = 0 }
}
