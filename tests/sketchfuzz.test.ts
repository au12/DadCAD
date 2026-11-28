// Random sketches put through the sketch tools (trim, fillet, chamfer, offset, mirror, pattern), the solver and the
// shape finder: whatever is thrown at them, a tool either does its job or says why not in plain words — it never
// crashes, never leaves the sketch pointing at something that isn't there, never leaves a NaN, never hangs.
// The same every run (seeded). SKETCH_FUZZ_N=5000 npm test sketchfuzz digs deeper; SKETCH_FUZZ_SEED picks the start.
import { check, XY } from "./lib";
import { applyChamfer, applyFillet, applyMirror, applyOffset, applyPattern, applyTrim, cornerLines } from "../src/sketcher/ops";
import { analyzeFreedom, ensureSystemGeometry, solveSketch } from "../src/core/solver";
import { findRegions } from "../src/core/regions";
import type { SketchFeature, SkConstraintType, V2 } from "../src/core/types";

const N = Number(process.env.SKETCH_FUZZ_N ?? 300), SEED = Number(process.env.SKETCH_FUZZ_SEED ?? 1);
let seed = SEED >>> 0;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)];
/** coordinates people draw: mostly on a grid (so things really do meet, touch and line up), sometimes anywhere */
const coord = () => (rnd() < 0.8 ? Math.round((rnd() - 0.5) * 12) * 5 : (rnd() - 0.5) * 60);

let uidN = 0;
function randomSketch(): SketchFeature {
  const sk = { id: "s", name: "s", type: "sketch", plane: XY, points: [], entities: [], constraints: [] } as unknown as SketchFeature;
  ensureSystemGeometry(sk);
  const pt = (x: number, y: number) => { const id = `fp${uidN++}`; sk.points.push({ id, x, y }); return id; };
  const ent = (e: any) => { const id = `fe${uidN++}`; sk.entities.push({ ...e, id }); return id; };
  const con = (type: SkConstraintType, refs: string[], extra: any = {}) => sk.constraints.push({ id: `fc${uidN++}`, type, refs, ...extra });
  const count = 2 + Math.floor(rnd() * 7);
  for (let i = 0; i < count; i++) {
    const r = rnd(), cons = rnd() < 0.15;
    if (r < 0.2) {
      // a rectangle, held level and upright as the tool draws it
      const x0 = coord(), y0 = coord(), w = 5 + Math.floor(rnd() * 6) * 5, h = 5 + Math.floor(rnd() * 6) * 5;
      const a = pt(x0, y0), b = pt(x0 + w, y0), c = pt(x0 + w, y0 + h), d = pt(x0, y0 + h);
      const l = [ent({ kind: "line", p1: a, p2: b }), ent({ kind: "line", p1: b, p2: c }), ent({ kind: "line", p1: c, p2: d }), ent({ kind: "line", p1: d, p2: a })];
      con("horizontal", [l[0]]); con("horizontal", [l[2]]); con("vertical", [l[1]]); con("vertical", [l[3]]);
      if (rnd() < 0.4) con("hdistance", [a, b], { value: w, expr: String(w) });
    } else if (r < 0.5) {
      const a: V2 = [coord(), coord()], b: V2 = [coord(), coord()];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) continue;
      // sometimes starting from a point already there (a chain)
      const from = rnd() < 0.3 && sk.points.length > 3 ? pick(sk.points.filter((p) => p.id.startsWith("fp"))) : null;
      const id = ent({ kind: "line", p1: from ? from.id : pt(a[0], a[1]), p2: pt(b[0], b[1]), ...(cons ? { construction: true } : {}) });
      if (!from && Math.abs(a[1] - b[1]) < 1e-9 && rnd() < 0.5) con("horizontal", [id]);
      if (!from && Math.abs(a[0] - b[0]) < 1e-9 && rnd() < 0.5) con("vertical", [id]);
    } else if (r < 0.75) {
      const id = ent({ kind: "circle", c: pt(coord(), coord()), r: 2.5 + Math.floor(rnd() * 6) * 2.5, ...(cons ? { construction: true } : {}) });
      if (rnd() < 0.3) { const e = sk.entities.find((x) => x.id === id) as any; con("diameter", [id], { value: e.r * 2, expr: String(e.r * 2) }); }
    } else {
      const c: V2 = [coord(), coord()], rr = 5 + Math.floor(rnd() * 4) * 5, a0 = Math.floor(rnd() * 8) * (Math.PI / 4), sw = (1 + Math.floor(rnd() * 6)) * (Math.PI / 4);
      ent({ kind: "arc", c: pt(c[0], c[1]), s: pt(c[0] + rr * Math.cos(a0), c[1] + rr * Math.sin(a0)), e: pt(c[0] + rr * Math.cos(a0 + sw), c[1] + rr * Math.sin(a0 + sw)), r: rr });
    }
  }
  return sk;
}

/** what's wrong with a sketch's bookkeeping ("" when nothing is) */
function unsound(sk: SketchFeature): string {
  const pts = new Set(sk.points.map((p) => p.id)), ents = new Set(sk.entities.map((e) => e.id));
  if (pts.size !== sk.points.length) return "two points share an id";
  if (ents.size !== sk.entities.length) return "two shapes share an id";
  for (const p of sk.points) if (!isFinite(p.x) || !isFinite(p.y)) return `point ${p.id} is ${p.x}, ${p.y}`;
  for (const e of sk.entities as any[]) {
    for (const k of ["p1", "p2", "c", "s", "e", "p", "a", "b"]) if (typeof e[k] === "string" && !pts.has(e[k])) return `${e.kind} ${e.id} uses a point that's gone (${k})`;
    for (const q of e.pts ?? []) if (!pts.has(q)) return `spline ${e.id} uses a point that's gone`;
    if ((e.kind === "circle" || e.kind === "arc") && !(e.r > 0 && isFinite(e.r))) return `${e.kind} ${e.id} has radius ${e.r}`;
    if (e.kind === "line" && e.p1 === e.p2) return `line ${e.id} starts and ends on one point`;
    if (e.kind === "arc" && (e.s === e.c || e.e === e.c)) return `arc ${e.id} ends on its own centre`;
  }
  for (const c of sk.constraints) for (const r of c.refs) if (!pts.has(r) && !ents.has(r)) return `${c.type} ${c.id} refers to something that's gone`;
  return "";
}
const friendly = (e: any) => e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError) && !(e instanceof ReferenceError) && !!e.message && !/undefined|null|NaN|not a function|not iterable/.test(e.message);

const problems: string[] = [];
let done = 0, refused = 0, slowest = 0;
const t0 = Date.now();
for (let i = 0; i < N && problems.length < 12; i++) {
  const start = seed;
  const sk = randomSketch();
  const where = `seed ${SEED} sketch ${i} (state ${start})`;
  try {
    const before = unsound(sk); if (before) { problems.push(`${where}: the test's own sketch is unsound — ${before}`); continue; }
    solveSketch(sk);
    for (let step = 0; step < 4; step++) {
      const ents = sk.entities.filter((e) => e.id.startsWith("fe") || !["axX", "axY"].includes(e.id)).filter((e) => e.id !== "axX" && e.id !== "axY");
      if (!ents.length) break;
      const e = pick(ents) as any, op = pick(["trim", "trim", "trim", "fillet", "chamfer", "offset", "mirror", "pattern"]);
      const snap = JSON.stringify(sk);
      const t1 = Date.now();
      let what = op;
      try {
        if (op === "trim") {
          if (e.kind !== "line" && e.kind !== "arc" && e.kind !== "circle") continue;
          // somewhere on it
          const P = (id: string): V2 => { const p = sk.points.find((q) => q.id === id)!; return [p.x, p.y]; };
          let at: V2;
          if (e.kind === "line") { const a = P(e.p1), b = P(e.p2), t = rnd(); at = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; }
          else { const c = P(e.c), a = rnd() * Math.PI * 2; at = [c[0] + e.r * Math.cos(a), c[1] + e.r * Math.sin(a)]; }
          what = `trim ${e.kind} at ${at.map((v) => v.toFixed(2))}`;
          applyTrim(sk, e.id, at, rnd() < 0.8);
        } else if (op === "fillet" || op === "chamfer") {
          const corners = sk.points.filter((p) => { try { return !!cornerLines(sk, p.id); } catch { return false; } });
          if (!corners.length) continue;
          const c = pick(corners), size = pick([0.5, 1, 2, 5, 50, 0, -1]);
          what = `${op} ${size}`;
          if (op === "fillet") applyFillet(sk, c.id, size); else applyChamfer(sk, c.id, size);
        } else if (op === "offset") { const d = pick([1, 2, 5, 30, 0, -2]); what = `offset ${e.kind} by ${d}`; applyOffset(sk, e.id, d, rnd() < 0.5); }
        else if (op === "mirror") {
          const lines = sk.entities.filter((x) => x.kind === "line");
          what = "mirror"; applyMirror(sk, [e.id], pick(lines).id);
        } else { const k = rnd() < 0.5; what = `pattern ${k ? "row" : "ring"}`; applyPattern(sk, [e.id], k ? { kind: "linear", count: pick([2, 3, 1, 0, 40]), spacing: pick([5, 10, 0]), angle: pick([0, 30, 90]), total: 0, center: [0, 0] } : { kind: "circular", count: pick([2, 4, 6, 1]), spacing: 0, angle: 0, total: pick([360, 90, 0]), center: [coord(), coord()] }); }
        done++;
      } catch (err: any) {
        if (!friendly(err)) problems.push(`${where}: ${what} crashed — ${String(err?.stack ?? err).split("\n").slice(0, 3).join(" | ")}`);
        refused++;
        // a tool that says no must leave the sketch as it was (the app rolls back anyway; the tools shouldn't need it)
        Object.assign(sk, JSON.parse(snap));
        continue;
      }
      const bad = unsound(sk);
      if (bad) { problems.push(`${where}: after ${what}: ${bad}`); break; }
      // then solve it, as the app does after every change: finished, finite, and (if it says it solved) sound
      const r = solveSketch(sk);
      const bad2 = unsound(sk);
      if (bad2) { problems.push(`${where}: after ${what} and a solve (${r.ok ? "ok" : "not ok"}): ${bad2}`); break; }
      if (!r.ok) Object.assign(sk, JSON.parse(snap)); // (the app would have turned the change down)
      findRegions(sk); analyzeFreedom(sk);
      slowest = Math.max(slowest, Date.now() - t1);
      if (Date.now() - t1 > 4000) { problems.push(`${where}: ${what} took ${Date.now() - t1} ms`); break; }
    }
  } catch (err: any) {
    problems.push(`${where}: crashed — ${String(err?.stack ?? err).split("\n").slice(0, 4).join(" | ")}`);
  }
}
console.log(`  (${N} sketches: ${done} tool uses went in, ${refused} were turned down; slowest step ${slowest} ms; ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
for (const p of problems) console.log("    " + p);
check(`${N} random sketches through the sketch tools: nothing crashes, nothing is left dangling`, problems.length === 0, `${problems.length} problem(s)`);
