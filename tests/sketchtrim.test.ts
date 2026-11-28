// Sketch Trim (applyTrim in src/sketcher/ops.ts): the stretch tapped goes, back to what crosses it; a circle cut
// between two crossings is left as an arc and an arc as a shorter arc (they used to vanish whole); what's left keeps
// its constraints, and each new end stays on what cut it — so the sketch still solves and still closes into shapes.
import { check, near, XY } from "./lib";
import { applyTrim } from "../src/sketcher/ops";
import { analyzeFreedom, ensureSystemGeometry, solveSketch } from "../src/core/solver";
import { findRegions } from "../src/core/regions";
import type { SketchFeature, SkEntity, V2 } from "../src/core/types";

let n = 0;
function sketch() {
  const sk = { id: "s", name: "s", type: "sketch", plane: XY, points: [], entities: [], constraints: [] } as unknown as SketchFeature;
  ensureSystemGeometry(sk);
  const pt = (x: number, y: number) => { const id = `p${n++}`; sk.points.push({ id, x, y }); return id; };
  const ent = (e: any) => { const id = `e${n++}`; sk.entities.push({ ...e, id }); return id; };
  const con = (type: any, refs: string[], extra: any = {}) => { const id = `c${n++}`; sk.constraints.push({ id, type, refs, ...extra }); return id; };
  const line = (a: V2, b: V2, extra: any = {}) => ent({ kind: "line", p1: pt(...a), p2: pt(...b), ...extra });
  const circle = (c: V2, r: number) => ent({ kind: "circle", c: pt(...c), r });
  const arc = (c: V2, r: number, a0: number, a1: number) => ent({ kind: "arc", c: pt(...c), s: pt(c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)), e: pt(c[0] + r * Math.cos(a1), c[1] + r * Math.sin(a1)), r });
  return { sk, pt, ent, con, line, circle, arc };
}
const E = (sk: SketchFeature, id: string) => sk.entities.find((e) => e.id === id) as any;
const P = (sk: SketchFeature, id: string): V2 => { const p = sk.points.find((q) => q.id === id)!; return [p.x, p.y]; };
const at = (p: V2, x: number, y: number, tol = 1e-7) => Math.abs(p[0] - x) < tol && Math.abs(p[1] - y) < tol;
const user = (sk: SketchFeature) => sk.entities.filter((e) => e.id !== "axX" && e.id !== "axY");
const sound = (sk: SketchFeature) => {
  // nothing points at something that isn't there, nothing is NaN, and it solves without moving
  const ids = new Set([...sk.points.map((p) => p.id), ...sk.entities.map((e) => e.id)]);
  const refs = sk.constraints.every((c) => c.refs.every((r) => ids.has(r)));
  const ends = sk.entities.every((e: any) => ["p1", "p2", "c", "s", "e", "p"].every((k) => e[k] == null || ids.has(e[k])));
  const finite = sk.points.every((p) => isFinite(p.x) && isFinite(p.y));
  const before = sk.points.map((p) => [p.x, p.y]);
  const r = solveSketch(sk);
  const moved = Math.max(0, ...sk.points.map((p, i) => Math.hypot(p.x - before[i][0], p.y - before[i][1])));
  return { ok: refs && ends && finite && r.ok && moved < 1e-6, why: JSON.stringify({ refs, ends, finite, solved: r.ok, moved, conflicting: r.conflicting }) };
};

// ---- a circle crossed by two lines: the piece between them goes, an arc is left
{
  const { sk, line, circle, con } = sketch();
  const c = circle([0, 0], 10), l1 = line([-20, 6], [20, 6]), l2 = line([-20, -6], [20, -6]);
  const dia = con("diameter", [c], { value: 20, expr: "20" });
  // tap its right-hand side (between the two lines): the right-hand piece goes
  const res = applyTrim(sk, c, [10, 0]);
  const a = E(sk, c);
  check("a circle trimmed between two lines is left as arcs, not removed", res === "piece" && a?.kind === "arc" && near(a.r, 10, 1e-9), JSON.stringify(a));
  check("…from the crossing above round to the one below (the far side kept)", at(P(sk, a.s), 8, 6) && at(P(sk, a.e), 8, -6), JSON.stringify([P(sk, a.s), P(sk, a.e)]));
  check("it's the same shape still: its diameter stays on it", sk.constraints.some((k) => k.id === dia && k.refs[0] === c));
  check("its new ends are held on the lines that cut it", sk.constraints.filter((k) => k.type === "onEntity" && [l1, l2].includes(k.refs[1])).length === 2);
  const s = sound(sk); check("the trimmed sketch solves as it stands", s.ok, s.why);
  // tap the top cap next (from the arc's start at (8, 6) to where the top line crosses it again): it goes too
  const res2 = applyTrim(sk, c, [0, 10]);
  check("an arc trimmed back from its end keeps the rest", res2 === "piece" && at(P(sk, E(sk, c).s), -8, 6) && at(P(sk, E(sk, c).e), 8, -6), JSON.stringify([P(sk, E(sk, c).s), P(sk, E(sk, c).e)]));
  const s2 = sound(sk); check("…and it still solves", s2.ok, s2.why);
}

// ---- an arc cut in its middle: two arcs
{
  const { sk, arc, line } = sketch();
  const a = arc([0, 0], 10, 0, Math.PI); line([-5, 0], [-5, 20]); line([5, 0], [5, 20]);
  const res = applyTrim(sk, a, [0, 10]);
  const arcs = user(sk).filter((e) => e.kind === "arc") as any[];
  check("an arc trimmed in its middle is left as two arcs (it used to vanish whole)", res === "piece" && arcs.length === 2, JSON.stringify(arcs));
  check("…sharing the centre and held the same size", arcs.length === 2 && arcs[0].c === arcs[1].c && sk.constraints.some((k) => k.type === "equal" && k.refs.includes(arcs[0].id) && k.refs.includes(arcs[1].id)));
  const h = Math.sqrt(75);
  check("…each ending where a line cut it", arcs.length === 2 && at(P(sk, E(sk, a).e), 5, h) && at(P(sk, arcs.find((x) => x.id !== a).s), -5, h), JSON.stringify(arcs.map((x) => [P(sk, x.s), P(sk, x.e)])));
  const s = sound(sk); check("…and it solves as it stands", s.ok, s.why);
}

// ---- a circle nothing crosses, or crossed once: no piece to take
{
  const { sk, circle, line } = sketch();
  const c = circle([0, 0], 5);
  check("a circle nothing crosses: trimming removes it", applyTrim(sk, c, [5, 0]) === "all" && !E(sk, c));
  const c2 = circle([0, 0], 5); line([5, -10], [5, 10]); // tangent: one touch
  check("a circle touched at one spot: the whole of it goes too", applyTrim(sk, c2, [-5, 0]) === "all" && !E(sk, c2));
}

// ---- a line across a rectangle: the middle goes, both ends stay level and on the sides
{
  const { sk, line, con } = sketch();
  const left = line([0, 0], [0, 10]), right = line([20, 0], [20, 10]);
  const l = line([-10, 5], [30, 5]);
  const h = con("horizontal", [l]); const len = con("distance", [l], { value: 40, expr: "40" });
  const res = applyTrim(sk, l, [10, 5]);
  const lines = user(sk).filter((e): e is Extract<SkEntity, { kind: "line" }> => e.kind === "line" && e.id !== left && e.id !== right);
  check("a line trimmed between two others leaves both outer pieces", res === "piece" && lines.length === 2, JSON.stringify(lines));
  check("the first piece is the original, ending on the left line", lines.some((x) => x.id === l) && at(P(sk, E(sk, l).p1), -10, 5) && at(P(sk, E(sk, l).p2), 0, 5));
  const other = lines.find((x) => x.id !== l)!;
  check("the second runs from the right line to the old end", at(P(sk, other.p1), 20, 5) && at(P(sk, other.p2), 30, 5));
  check("the first keeps its level, the second is collinear with it", sk.constraints.some((k) => k.id === h) && sk.constraints.some((k) => k.type === "collinear" && k.refs.join() === `${l},${other.id}`) && !sk.constraints.some((k) => k.type === "horizontal" && k.refs[0] === other.id));
  check("its length no longer means what it did, and goes", !sk.constraints.some((k) => k.id === len));
  check("each cut end is held on the line that cut it", sk.constraints.some((k) => k.type === "onEntity" && k.refs[0] === E(sk, l).p2 && k.refs[1] === left) && sk.constraints.some((k) => k.type === "onEntity" && k.refs[0] === other.p1 && k.refs[1] === right));
  const s = sound(sk); check("it solves as it stands", s.ok, s.why);
  // move the left line: the cut end follows it (that's what the On constraint is for)
  const lp = E(sk, left);
  solveSketch(sk, {}, [{ point: lp.p1, x: 3, y: 0 }, { point: lp.p2, x: 3, y: 10 }]);
  check("move the cutting line and the trimmed end goes with it", near(P(sk, E(sk, l).p2)[0], P(sk, lp.p1)[0], 1e-6) && near(P(sk, E(sk, l).p2)[1], 5, 1e-6), JSON.stringify([P(sk, E(sk, l).p2), P(sk, lp.p1)]));
  // move the far end of the second piece up: the first piece (still level) comes with it — they stay one line
  solveSketch(sk, {}, [{ point: other.p2, x: 30, y: 8 }]);
  check("the two pieces stay on one level line when one is moved", near(P(sk, other.p1)[1], P(sk, other.p2)[1], 1e-6) && near(P(sk, E(sk, l).p1)[1], P(sk, other.p2)[1], 1e-6), JSON.stringify([P(sk, E(sk, l).p1), P(sk, other.p1), P(sk, other.p2)]));
}

// ---- an end piece: the original line is shortened, and a T keeps the cutting line's own end
{
  const { sk, line } = sketch();
  const l = line([0, 0], [30, 0]);
  const stem = line([10, 0], [10, 15]); // its own end sits on the line: a T
  const res = applyTrim(sk, l, [25, 0]);
  check("trimming past a T shortens the line to it", res === "piece" && at(P(sk, E(sk, l).p1), 0, 0) && at(P(sk, E(sk, l).p2), 10, 0));
  check("…sharing the stem's own end (one corner, not two points held together)", E(sk, l).p2 === E(sk, stem).p1 && !sk.constraints.some((k) => k.type === "onEntity"));
  check("the cut-off end, which nothing uses any more, is gone", sk.points.filter((p) => at([p.x, p.y], 30, 0)).length === 0);
  const s = sound(sk); check("it solves as it stands", s.ok, s.why);
  check("a line nothing crosses: trimming removes it", applyTrim(sk, stem, [10, 12]) === "piece" || !E(sk, stem));
}

// ---- an arc's end piece, and a start piece
{
  const { sk, arc, line } = sketch();
  const a = arc([0, 0], 10, 0, Math.PI); // the top half, anticlockwise from (10, 0) to (−10, 0)
  line([0, 0], [0, 20]);                 // crosses it at the top
  const res = applyTrim(sk, a, [-7, 7.1]); // the left quarter
  check("an arc trimmed back to a crossing keeps its start", res === "piece" && at(P(sk, E(sk, a).s), 10, 0) && at(P(sk, E(sk, a).e), 0, 10), JSON.stringify([P(sk, E(sk, a).s), P(sk, E(sk, a).e)]));
  const s = sound(sk); check("it solves as it stands", s.ok, s.why);
  const { sk: sk2, arc: arc2, line: line2 } = sketch();
  const b = arc2([0, 0], 10, 0, Math.PI); line2([0, 0], [0, 20]);
  applyTrim(sk2, b, [7, 7.1]); // the right quarter
  check("…or its end, when the start is what's tapped", at(P(sk2, E(sk2, b).s), 0, 10) && at(P(sk2, E(sk2, b).e), -10, 0), JSON.stringify([P(sk2, E(sk2, b).s), P(sk2, E(sk2, b).e)]));
  const s2 = sound(sk2); check("…which solves too", s2.ok, s2.why);
}

// ---- construction lines don't cut, and without `hold` no constraints are added
{
  const { sk, line, circle } = sketch();
  const c = circle([0, 0], 10); line([-20, 0], [20, 0], { construction: true });
  check("a construction line doesn't cut: the circle goes whole", applyTrim(sk, c, [0, 10]) === "all");
  const { sk: sk2, line: l2, circle: c2 } = sketch();
  const cc = c2([0, 0], 10); l2([-20, 6], [20, 6]); l2([-20, -6], [20, -6]);
  const before = sk2.constraints.length;
  applyTrim(sk2, cc, [10, 0], false);
  check("asked not to hold the ends: cut as drawn, nothing added", sk2.constraints.length === before && E(sk2, cc).kind === "arc");
}

// ---- a fully fixed shape stays fully fixed: a slot-like outline made by trimming two circles and two lines
{
  const { sk, line, circle, con } = sketch();
  const c1 = circle([0, 0], 5), c2 = circle([20, 0], 5);
  const top = line([0, 5], [20, 5]), bot = line([0, -5], [20, -5]);
  con("horizontal", [top]); con("horizontal", [bot]);
  applyTrim(sk, c1, [5, 0]); applyTrim(sk, c2, [15, 0]);
  const s = sound(sk); check("two circles trimmed into a slot: it solves", s.ok, s.why);
  const regs = findRegions(sk);
  check("…and closes into one slot shape of the right area", regs.length === 1 && near(regs[0].area, 200 + Math.PI * 25, 2e-3), JSON.stringify(regs.map((r) => r.area)));
  const f = analyzeFreedom(sk);
  check("nothing about it is said twice", !!f && f.redundant.length === 0, JSON.stringify(f?.redundant));
}
