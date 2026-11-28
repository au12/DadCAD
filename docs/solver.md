# The sketch solver

DadCAD solves sketches with its own constraint solver (MIT, plain TypeScript, no WebAssembly). It replaced FreeCAD's
*planegcs* (LGPL), which is kept only as a reference in the tests. This note is for whoever works on it next: how it's
put together, what it promises, and how to add to it.

## Where things are

| File | What it does |
|---|---|
| `src/core/solver.ts` | The bridge. Turns a sketch (points, lines, circles, arcs, splines, constraints) into parameters and rules, and the answer back into positions, sizes and plain explanations. Same API the app always used: `solveSketch`, `analyzeFreedom`, `dragBlockers`. |
| `src/core/solve/rules.ts` | The equations. One class per kind of rule (distance, on a circle, parallel, tangent…), each giving residuals and exact derivatives. |
| `src/core/solve/system.ts` | The solver: elimination, splitting, Levenberg–Marquardt and its fallbacks, guards, and the diagnosis. |
| `src/core/solve/linalg.ts` | Sparse factorisation (envelope Cholesky in a bandwidth-reducing order) and the ordered QR the diagnosis uses. |
| `tests/solver.test.ts` | Every rule's derivatives against finite differences, every constraint the sketcher makes, the diagnosis, dragging, speed. |
| `tests/solverkeep.test.ts` | A new constraint leaves what was picked first where it is, and what moves the size it was. |
| `tests/solver-compare.test.ts` | Thousands of random sketches through both this solver and planegcs, every answer checked independently (`tests/ref/checker.ts`). |

## How a solve goes

1. **Elimination.** Rules that say "this equals that plus a constant" or "this is a number" (Join, Horizontal,
   Vertical, Concentric, equal radii, horizontal and vertical distances, Lock, a radius) are solved exactly by merging
   parameters into classes (union–find with offsets) or pinning them. A link that would close a loop or re-pin a
   pinned value adds nothing new, or contradicts what's there, so it stays an ordinary equation and the rank test
   finds it.
2. **Splitting.** What's left falls into independent groups (no shared parameter), each solved on its own. A big
   sketch is many small problems.
3. **Solving**, per group, stopping at the first that works:
   - Levenberg–Marquardt with minimum-norm steps (geometry that doesn't have to move doesn't), factored sparsely;
   - Powell's dogleg (a different path round some dips);
   - *keeping shapes*: every line's length and radius held as goals as firm as the rules, then the rules alone from
     there — connected geometry moves together instead of one end being dragged through the other;
   - a small nudge off a singular start.
   If a group still fails, it's tried once more without merging first (every parameter from exactly where it is).
   A drag pulls towards the pointer as a soft goal, then polishes to the rules alone, halving the pull if needed.
   A new constraint can say what should stay (`Keep`, the fourth argument of `solveSketch`: points to stay put, radii
   and line lengths to stay the size they are) — soft goals of the same kind, so what was picked first stays and what
   was picked second comes to it. The sketcher first tries with them held hard (`settleKeeping`), so what stays is
   exact; if that can't be solved it falls back to the soft goals, and a constraint is never refused because of them.
4. **Guards.** An answer that squashes a line to a point or a circle to nothing (a zero-length line points every way
   at once, so it meets almost anything), or runs off towards infinity (a line parallel to a horizontal one that also
   has to rise "meets" both a hundred million mm out), isn't an answer. Lines whose ends the user joined on purpose are
   exempt; rules that need a direction from such a line are reported as clashing with what joined it.
5. **Diagnosis.** The rules' derivatives at the answer, oldest first, give the rank: degrees of freedom, which
   points are still free, which rules only repeat others (newest first, with what they repeat) and which sets can't
   all hold. When a solve fails without a contradiction in sight, it looks again: at what every answer squashed, then
   at the start (a solved sketch with one rule added shows exactly what that rule clashes with), and finally names the
   rules still pulling against each other where it got stuck (then `stuck` stays set: not proven impossible).

Residuals are lengths in mm. Angle-like rules multiply by a fixed length (about the size of what they turn), so "how
far off" means the same for every rule; the tolerance is 1e-9 × the sketch's size.

## What it promises (and the tests hold it to)

- Every answer it calls solved holds, measured straight from the geometry by code that shares nothing with it.
- It never solves by squashing a line or circle, or by running away.
- It solves everything planegcs solves, and more (shaken 100 mm off a known answer: 600/600 against planegcs's
  441); it names a clash in about 19 of 20 sketches it can't solve.
- It's faster where it counts: solving what both solve, ~1.6×; freedom analysis, ~11×; big dimension edits, ~2.8×.
- It stays deterministic: the same sketch always gives the same answer.

What it doesn't do yet: when the only answer is the mirror image of part of the sketch (circles touching inside
instead of outside, an angle that needs a line flipped over), it stays on the side it's on and says it can't. Inside
or outside tangency is picked from how the circles sit when the constraint is made.

## Adding a kind of constraint

1. **A rule** in `rules.ts`: list the parameters it reads in `vars`, how many equations in `size`, and write `eval`
   (residuals in mm; derivatives into `J` if asked). Exact derivatives are best; a rule that would rather not can
   extend `NumericRule` and only compute residuals. If it's simply "this equals that + c" or "this is a number", give
   it a `link` and it'll be eliminated. If it takes a direction from a line, list that line's ends in `needs`.
2. **Map it** in `solver.ts` → `rulesFor()`: which rules a constraint of that type stands for. Internal rules (an
   arc's own) get an internal tag so they're never offered as the one to delete.
3. **Test it** in `tests/solver.test.ts`: add it to the derivative cases, solve it from an off start, and check what
   the diagnosis says when it repeats or clashes with something.
4. **Measure it** in `tests/ref/checker.ts` (how far off it is, from the geometry alone) and let `tests/ref/gen.ts`
   make it, so the comparison runs it thousands of times.

Run `npm test solver` while working, and `SOLVER_COMPARE_N=4 npm test solver-compare` before merging.
