// DadCAD's solver against the one it replaced (FreeCAD's planegcs, kept in tests/ref as a reference), on randomly made
// sketches: lines, circles, arcs and loose points with random constraints of every kind (tests/ref/gen.ts). Every
// answer is checked by measuring the constraints straight from the geometry (tests/ref/checker.ts), and an answer that
// only "works" by squashing a line to a point or a circle to nothing doesn't count (planegcs gives those).
//   1. all at once: random constraints on random geometry (some clash, some can't be met)
//   2. one at a time, the sketcher's way: each added to the solved sketch, a refused one dropped
//   3. shaken: sketches with a known answer, solved again from points moved up to 1, 20 and 100 mm off it
//   4. big edits: one dimension of a solved sketch changed a long way (×0.3–0.8 or ×1.5–3)
// SOLVER_COMPARE_N=4 npm test solver-compare runs four times as many; SOLVER_COMPARE_DUMP=file writes the cases that
// come out worse than planegcs.
import { check } from "./lib";
import { fileURLToPath } from "url";
import { analyzeFreedom, solveSketch, type SolveResult } from "../src/core/solver";
import * as REF from "./ref/planegcs";
import { collapsed, worst } from "./ref/checker";
import { make } from "./ref/gen";
import type { SketchFeature } from "../src/core/types";

await REF.initSolver(fileURLToPath(new URL("../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm", import.meta.url)));

const K = +(process.env.SOLVER_COMPARE_N ?? 1);
const fails: string[] = [];
const note = (what: string, s: SketchFeature) => { if (fails.length < 12 || process.env.SOLVER_COMPARE_DUMP) fails.push(`${what} ${JSON.stringify(s)}`); };
const copy = <T,>(s: T): T => JSON.parse(JSON.stringify(s));
const time = <T,>(f: () => T): [T, number] => { const t = performance.now(); const r = f(); return [r, performance.now() - t]; };
/**
 * a sketch with a constraint that refers to itself, which planegcs counts wrong: a point mirrored about itself or about a
 * line it's an end of, a point put on (or in the middle of) its own line — or on a line kept collinear with its own.
 * tests/solver.test.ts checks the right counts for these; the freedom comparison leaves them out.
 */
function selfReferring(s: SketchFeature): boolean {
  const ent = new Map(s.entities.map((e) => [e.id, e]));
  const ends = (id: string): string[] => { const e = ent.get(id); return e?.kind === "line" ? [e.p1, e.p2] : e?.kind === "arc" ? [e.s, e.e, e.c] : e?.kind === "circle" ? [e.c] : []; };
  const lineOf = new Map<string, Set<string>>(); // a line and the lines kept collinear with it
  for (const c of s.constraints) if (c.type === "collinear") for (const [a, b] of [[c.refs[0], c.refs[1]], [c.refs[1], c.refs[0]]]) { if (!lineOf.has(a)) lineOf.set(a, new Set([a])); lineOf.get(a)!.add(b); }
  return s.constraints.some((c) => {
    const [a, b, x] = c.refs;
    if (c.type === "symmetric") return x === a || x === b || ends(x).includes(a) || ends(x).includes(b);
    if (c.type === "onEntity" || c.type === "midpoint") return [...(lineOf.get(b) ?? [b])].some((l) => ends(l).includes(a));
    return false;
  });
}
/** a good answer: solved, holds, and squashes nothing */
const good = (r: SolveResult, s: SketchFeature, start: SketchFeature, slack = 1e-6) => r.ok && !collapsed(s, start) && worst(s, start) <= slack;

// ------------------------------------------------------------------------------------------------ 1. all at once
{
  const st = { both: 0, onlyNew: 0, onlyOld: 0, neither: 0, newBad: 0, oldBad: 0, newSquashed: 0, oldSquashed: 0, dofSame: 0, dofBoth: 0,
    bothNewMs: 0, bothOldMs: 0, failNewMs: 0, failOldMs: 0, freeNewMs: 0, freeOldMs: 0, clashNamed: 0, clashes: 0 };
  for (let i = 0; i < 400 * K; i++) {
    const s0 = make(), a = copy(s0), b = copy(s0);
    const [rn, tn] = time(() => solveSketch(a)), [ro, to] = time(() => REF.solveSketch(b));
    const oldOk = good(ro, b, s0, 1e-5), newOk = rn.ok && !collapsed(a, s0);
    if (ro.ok && collapsed(b, s0)) st.oldSquashed++;
    if (rn.ok && collapsed(a, s0)) { st.newSquashed++; note("SQUASH", s0); }
    if (rn.ok && worst(a, s0) > 1e-6) { st.newBad++; note("BAD", s0); }
    if (ro.ok && worst(b, s0) > 1e-5) st.oldBad++;
    if (newOk && oldOk) { st.both++; st.bothNewMs += tn; st.bothOldMs += to; } else { st.failNewMs += tn; st.failOldMs += to; }
    if (newOk && !oldOk) st.onlyNew++; else if (oldOk && !newOk) { st.onlyOld++; note("OLDONLY", s0); } else if (!newOk && !oldOk) st.neither++;
    if (!rn.ok) { st.clashes++; if (rn.conflicting.length) st.clashNamed++; }
    // freedom, on the solved sketch
    if (newOk && oldOk) {
      const [fn, fnt] = time(() => analyzeFreedom(copy(a))), [fo, fot] = time(() => REF.analyzeFreedom(copy(a), {}, 5000));
      st.freeNewMs += fnt; st.freeOldMs += fot;
      if (fn && fo && !selfReferring(a)) { st.dofBoth++; if (fn.dof === fo.dof) st.dofSame++; else note(`DOF ${fn.dof} ${fo.dof}`, a); }
    }
  }
  console.log(`    (all at once, ${400 * K} sketches — solved by both ${st.both}, only by the new ${st.onlyNew}, only by planegcs ${st.onlyOld}, neither ${st.neither};`
    + ` answers that don't hold: new ${st.newBad}, planegcs ${st.oldBad}; that squash a line or circle: new ${st.newSquashed}, planegcs ${st.oldSquashed};`
    + ` freedom counts agree ${st.dofSame}/${st.dofBoth}; unsolvable ones with the clash named: ${st.clashNamed}/${st.clashes};`
    + ` time: ${st.bothNewMs.toFixed(0)} vs ${st.bothOldMs.toFixed(0)} ms on what both solve, ${st.failNewMs.toFixed(0)} vs ${st.failOldMs.toFixed(0)} ms on the rest,`
    + ` ${st.freeNewMs.toFixed(0)} vs ${st.freeOldMs.toFixed(0)} ms for freedom)`);
  check("all at once: every answer holds (checked independently)", st.newBad === 0, `${st.newBad} bad`);
  check("all at once: it never squashes a line to a point or a circle to nothing", st.newSquashed === 0, `${st.newSquashed}`);
  check("all at once: it solves everything planegcs solves", st.onlyOld === 0, `${st.onlyOld} only planegcs solved`);
  // (planegcs miscounts constraints that refer to themselves, which the random sketches make now and then: those are left
  // out — `selfReferring` — and tests/solver.test.ts checks the right counts for them)
  check("all at once: freedom counts agree with planegcs", st.dofSame >= 0.98 * st.dofBoth, `${st.dofBoth - st.dofSame} of ${st.dofBoth} differ`);
  check("all at once: names the clash in nearly every one it can't solve", st.clashNamed >= 0.95 * st.clashes, `${st.clashNamed}/${st.clashes}`);
  check("all at once: faster on what both solve, and far faster at freedom", st.bothNewMs < st.bothOldMs && st.freeNewMs * 5 < st.freeOldMs,
    `${st.bothNewMs.toFixed(0)} vs ${st.bothOldMs.toFixed(0)} ms; ${st.freeNewMs.toFixed(0)} vs ${st.freeOldMs.toFixed(0)} ms`);
}

// ------------------------------------------------------------------------------------------------ 2. one at a time
{
  const st = { adds: 0, newHeld: 0, oldHeld: 0, newNamed: 0, oldNamed: 0, newStuck: 0, oldStuck: 0, newBad: 0, oldSquashed: 0, newMs: 0, oldMs: 0 };
  for (let i = 0; i < 150 * K; i++) {
    const s0 = make();
    for (const which of ["new", "old"] as const) {
      const s = copy(s0), all = s.constraints; s.constraints = [];
      for (const c of all) {
        s.constraints.push(c);
        const before = copy(s);
        const [r, ms] = time(() => (which === "new" ? solveSketch(s) : REF.solveSketch(s)));
        if (which === "new") { st.adds++; st.newMs += ms; } else st.oldMs += ms;
        if (good(r, s, before, which === "new" ? 1e-6 : 1e-5)) { if (which === "new") st.newHeld++; else st.oldHeld++; continue; }
        if (which === "new") { if (r.ok) { st.newBad++; note("FLOWBAD", before); } else if (r.conflicting.length) st.newNamed++; else { st.newStuck++; note("FLOWSTUCK", before); } }
        else if (r.ok && collapsed(s, before)) st.oldSquashed++; else if (r.conflicting.length) st.oldNamed++; else st.oldStuck++;
        // the sketcher puts it back as it was and drops the constraint
        Object.assign(s, before); s.constraints = s.constraints.filter((k) => k.id !== c.id);
      }
    }
  }
  console.log(`    (one at a time, ${st.adds} constraints added — held: new ${st.newHeld}, planegcs ${st.oldHeld}; refused with the clash named: ${st.newNamed} vs ${st.oldNamed};`
    + ` refused naming nothing: ${st.newStuck} vs ${st.oldStuck}; "held" by squashing something: 0 vs ${st.oldSquashed}; time ${st.newMs.toFixed(0)} vs ${st.oldMs.toFixed(0)} ms)`);
  check("one at a time: every answer holds and squashes nothing", st.newBad === 0, `${st.newBad}`);
  // (named clashes as a share of what each turns down: holding more leaves fewer to turn down, so a plain count of named
  // clashes would count against the solver for solving more — planegcs's "held" by squashing counts as turned down)
  const share = (named: number, rest: number) => named / Math.max(1, named + rest);
  check("one at a time: holds at least as many as planegcs, and names more clashes", st.newHeld >= st.oldHeld && share(st.newNamed, st.newStuck) >= share(st.oldNamed, st.oldStuck + st.oldSquashed) && st.newStuck <= st.oldStuck, JSON.stringify(st));
  check("one at a time: hardly ever refuses without naming a reason", st.newStuck <= 0.01 * st.adds, `${st.newStuck} of ${st.adds}`);
  check("one at a time: faster", st.newMs < st.oldMs, `${st.newMs.toFixed(0)} vs ${st.oldMs.toFixed(0)} ms`);
}

// ------------------------------------------------------------------------------------------------ 3. shaken
{
  let seed = 7; const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647 - 0.5; };
  const sizes = [1, 20, 100], st = sizes.map(() => ({ n: 0, newOk: 0, oldOk: 0, newMs: 0, oldMs: 0 }));
  for (let made = 0; made < 150 * K;) {
    // a known answer: the new solver's, or planegcs's when only it found one (so the pick favours neither)
    const s0 = make(); let a = copy(s0);
    if (!good(solveSketch(a), a, s0)) { a = copy(s0); if (!good(REF.solveSketch(a), a, s0, 1e-5)) continue; }
    made++;
    sizes.forEach((size, k) => {
      // (a Lock without a position holds a point where it is: moving it would change the question)
      const shaken = copy(a), held = new Set(a.constraints.filter((c) => c.type === "fix" && !c.at).map((c) => c.refs[0]));
      for (const p of shaken.points) if (!p.fixed && !held.has(p.id)) { p.x += size * rnd(); p.y += size * rnd(); }
      const x = copy(shaken), y = copy(shaken);
      const [rn, tn] = time(() => solveSketch(x)), [ro, to] = time(() => REF.solveSketch(y));
      st[k].n++; st[k].newMs += tn; st[k].oldMs += to;
      if (good(rn, x, shaken)) st[k].newOk++; else note(`SHAKEN${size}`, shaken);
      if (good(ro, y, shaken, 1e-5)) st[k].oldOk++;
    });
  }
  console.log("    (shaken off a known answer — " + sizes.map((s, k) => `up to ${s} mm: new ${st[k].newOk}/${st[k].n}, planegcs ${st[k].oldOk} (${st[k].newMs.toFixed(0)} vs ${st[k].oldMs.toFixed(0)} ms)`).join("; ") + ")");
  sizes.forEach((s, k) => check(`shaken up to ${s} mm: solves at least as many as planegcs`, st[k].newOk >= st[k].oldOk, `${st[k].newOk} vs ${st[k].oldOk}`));
}

// ------------------------------------------------------------------------------------------------ 4. big edits
{
  let seed = 11; const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const st = { n: 0, newOk: 0, oldOk: 0, newNamed: 0, newMs: 0, oldMs: 0 };
  for (let i = 0; i < 300 * K; i++) {
    const s0 = make(), a = copy(s0);
    if (!good(solveSketch(a), a, s0)) continue;
    const dims = a.constraints.filter((c) => ["distance", "radius", "diameter", "angle", "hdistance", "vdistance"].includes(c.type));
    if (!dims.length) continue;
    const d = dims[Math.floor(rnd() * dims.length)], f = rnd() < 0.5 ? 0.3 + rnd() * 0.5 : 1.5 + rnd() * 1.5;
    d.expr = String(+(d.type === "angle" ? Math.min(179, +d.expr! * f) : +d.expr! * f).toFixed(3)); delete d.value;
    const x = copy(a), y = copy(a);
    const [rn, tn] = time(() => solveSketch(x)), [ro, to] = time(() => REF.solveSketch(y));
    st.n++; st.newMs += tn; st.oldMs += to;
    if (good(rn, x, a)) st.newOk++; else if (rn.conflicting.length) st.newNamed++; else note("EDIT", a);
    if (good(ro, y, a, 1e-5)) st.oldOk++;
  }
  console.log(`    (big edits, ${st.n} dimensions changed a long way — solved: new ${st.newOk}, planegcs ${st.oldOk}; the new names a clash in ${st.newNamed} of the rest; time ${st.newMs.toFixed(0)} vs ${st.oldMs.toFixed(0)} ms)`);
  check("big edits: solves at least as many as planegcs, faster", st.newOk >= st.oldOk && st.newMs < st.oldMs, JSON.stringify(st));
}

for (const f of fails) console.log("      " + f.slice(0, 300));
if (process.env.SOLVER_COMPARE_DUMP) (await import("fs")).writeFileSync(process.env.SOLVER_COMPARE_DUMP, JSON.stringify(fails));
