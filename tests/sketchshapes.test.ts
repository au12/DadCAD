// The sketch's shape variants (src/sketcher/shapes.ts), ellipses and control-point splines: each variant builds the
// shape it says, held by its constraints (solving it changes nothing), closing into the regions it should; ellipses
// and control-point splines extrude to the right volume; sketch chamfer cuts the corner it says.
import { build, check, near, XY } from "./lib";
import { buildShape, VARIANT_TAPS, type ShapeCtx, type VariantTool } from "../src/sketcher/shapes";
import { analyzeFreedom, ensureSystemGeometry, solveSketch } from "../src/core/solver";
import { findRegions } from "../src/core/regions";
import { bsplineBeziers, ellipseBeziers, ellipseFrame, ellipseNearest, splineAt } from "../src/core/spline";
import { applyChamfer } from "../src/sketcher/ops";
import type { SketchFeature, V2 } from "../src/core/types";

let n = 0;
const fresh = (): SketchFeature => {
  const sk = { id: "s", name: "s", type: "sketch", plane: XY, points: [], entities: [], constraints: [] } as unknown as SketchFeature;
  ensureSystemGeometry(sk);
  return sk;
};
const builder = (sk: SketchFeature) => ({
  pt: (p: V2) => { const id = `p${n++}`; sk.points.push({ id, x: p[0], y: p[1] }); return id; },
  ent: (e: any) => { const id = `e${n++}`; sk.entities.push({ ...e, id }); return id; },
  con: (type: any, refs: string[], extra: any = {}) => { sk.constraints.push({ id: `c${n++}`, type, refs, ...extra }); },
  soft: true,
});
const ctx = (o: Partial<ShapeCtx> = {}): ShapeCtx => ({ sides: 6, sweep: 1, picks: [], distTo: () => 0, ...o });
const areas = (sk: SketchFeature) => findRegions(sk).map((r) => r.area).sort((a, b) => b - a);
const snapshot = (sk: SketchFeature) => sk.points.map((p) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`).join(" ");

/** build a variant from its taps, solve it, and say whether solving moved anything (it shouldn't: it's drawn as held) */
const repeats: string[] = [];
function make(t: VariantTool, pts: V2[], typed: any = {}, c: Partial<ShapeCtx> = {}, sk = fresh()) {
  buildShape(t, pts, pts.map(() => undefined), typed, builder(sk), ctx(c));
  const before = snapshot(sk);
  const r = solveSketch(sk);
  // a shape's own constraints never repeat each other (the sketch would read "1 repeated" as soon as it's drawn)
  if (analyzeFreedom(sk)?.redundant.length) repeats.push(t);
  return { sk, ok: r.ok, still: snapshot(sk) === before, areas: areas(sk) };
}

check("every variant has its tap count", Object.values(VARIANT_TAPS).every((k) => k >= 2 && k <= 5));

{
  const r = make("rect3", [[0, 0], [30, 10], [20, 40]]);
  const w = Math.hypot(30, 10), dep = Math.abs(((20 * -10) + 40 * 30) / w);
  check("3-point rectangle: solves as drawn", r.ok && r.still);
  check("3-point rectangle: one region of width × depth", r.areas.length === 1 && near(r.areas[0], w * dep, 1e-6), `${r.areas}`);
  const f = analyzeFreedom(r.sk);
  check("3-point rectangle: 5 ways to move (place, turn, two sizes)", f?.dof === 5, `${f?.dof}`);
}
{
  const r = make("rect3", [[0, 0], [30, 10], [20, 40]], { w: { v: 25, expr: "25" }, h: { v: 12, expr: "12" } });
  check("3-point rectangle with sizes typed: 25 × 12", r.ok && r.areas.length === 1 && near(r.areas[0], 300, 1e-6), `${r.areas}`);
}
{
  const r = make("rect3Center", [[10, 10], [10, 20], [25, 15]]);
  check("3-point centre rectangle: 30 × 20 round (10, 10)", r.ok && r.still && near(r.areas[0], 600, 1e-6), `${r.areas}`);
}
{
  const r = make("parallelogram", [[0, 0], [20, 0], [30, 10]]);
  check("parallelogram: base × height", r.ok && r.still && near(r.areas[0], 200, 1e-6), `${r.areas}`);
}
{
  const r = make("circle2", [[0, 0], [10, 0]]);
  check("2-point circle: Ø10 between the taps", r.ok && near(r.areas[0], Math.PI * 25, 1e-3), `${r.areas}`);
  const r3 = make("circle3", [[10, 0], [0, 10], [-10, 0]]);
  check("3-point circle: through all three", r3.ok && near(r3.areas[0], Math.PI * 100, 1e-3), `${r3.areas}`);
}
{
  // a circle touching two lines (the x axis and x = 20) — tangent, found by the solver from about where it's tapped
  const sk = fresh();
  const b = builder(sk);
  const a = b.pt([20, -5]), z = b.pt([20, 40]);
  const wall = b.ent({ kind: "line", p1: a, p2: z });
  for (const p of sk.points) if (p.id === a || p.id === z) p.fixed = true;
  const dist = (id: string, p: V2) => (id === "axX" ? Math.abs(p[1]) : Math.abs(p[0] - 20));
  buildShape("circleTan2", [[5, 0], [20, 5], [14, 7]], [], {}, b, ctx({ picks: ["axX", wall], distTo: dist }));
  const ok = solveSketch(sk).ok;
  const circ = sk.entities.find((e) => e.kind === "circle") as any, c = sk.points.find((p) => p.id === circ.c)!;
  check("2-tangent circle: touches both lines", ok && near(Math.abs(c.y), circ.r, 1e-6) && near(Math.abs(20 - c.x), circ.r, 1e-6), `${c.x} ${c.y} r${circ.r}`);
}
{
  const r = make("arcCenter", [[0, 0], [10, 0], [0, 10]], {}, { sweep: Math.PI / 2 });
  const arc = r.sk.entities.find((e) => e.kind === "arc") as any;
  const s = r.sk.points.find((p) => p.id === arc.s)!, e = r.sk.points.find((p) => p.id === arc.e)!;
  check("centre arc, anticlockwise: from the start round to the end", r.ok && near(s.x, 10) && near(e.y, 10), `${s.x},${s.y} → ${e.x},${e.y}`);
  const r2 = make("arcCenter", [[0, 0], [10, 0], [0, 10]], {}, { sweep: -3 * Math.PI / 2 });
  const arc2 = r2.sk.entities.find((x) => x.kind === "arc") as any;
  const s2 = r2.sk.points.find((p) => p.id === arc2.s)!;
  check("centre arc, clockwise: the long way round", r2.ok && near(s2.y, 10), `${s2.x},${s2.y}`);
}
{
  const r = make("polyOut", [[0, 0], [10, 0]], {}, { sides: 6 });
  // across flats 20: a hexagon's area is 2√3·a² for the apothem a
  check("polygon by its flats: a 20 mm hexagon across the flats", r.ok && r.still && near(r.areas[0], 2 * Math.sqrt(3) * 100, 1e-6), `${r.areas}`);
  const r2 = make("polyEdge", [[0, 0], [10, 0]], {}, { sides: 4 });
  check("polygon by one side: a 10 mm square above it", r2.ok && r2.still && near(r2.areas[0], 100, 1e-6), `${r2.areas}`);
  const f = analyzeFreedom(r.sk);
  check("polygon by its flats: 4 ways to move (place, turn, size)", f?.dof === 4, `${f?.dof}`);
}
{
  const r = make("slotCenter", [[0, 0], [10, 0], [10, 3]]);
  // centre to centre 20, width 6: 20·6 + π·3²
  check("slot from its middle: 20 apart, 6 wide", r.ok && r.still && near(r.areas[0], 120 + Math.PI * 9, 1e-3), `${r.areas}`);
  const r2 = make("slotOverall", [[0, 0], [26, 0], [10, 3]]);
  check("slot by overall length: 26 long, 6 wide", r2.ok && near(r2.areas[0], 120 + Math.PI * 9, 1e-3), `${r2.areas}`);
}
{
  const r = make("slotArc3", [[20, 0], [0, 20], [20 * Math.SQRT1_2, 20 * Math.SQRT1_2], [22, 0]]);
  // a quarter ring 20 ± 2, with half-circle ends: π/2·((22² − 18²)/2)… plus a whole circle of r 2
  const want = (Math.PI / 4) * (22 * 22 - 18 * 18) + Math.PI * 4;
  check("3-point arc slot: solves as drawn", r.ok && r.still);
  check("3-point arc slot: its area", r.areas.length === 1 && near(r.areas[0], want, 5e-3), `${r.areas} vs ${want}`);
  const r2 = make("slotArcCenter", [[0, 0], [20, 0], [0, 20], [22, 0]], {}, { sweep: Math.PI / 2 });
  check("centre arc slot: the same", r2.ok && r2.areas.length === 1 && near(r2.areas[0], want, 5e-3), `${r2.areas}`);
}
{
  const r = make("ellipse", [[0, 0], [20, 0], [3, 8]]);
  check("ellipse: solves as drawn", r.ok && r.still);
  check("ellipse: area π·20·8", r.areas.length >= 1 && near(r.areas[0], Math.PI * 160, 2e-3), `${r.areas}`);
  const f = analyzeFreedom(r.sk);
  check("ellipse: 5 ways to move (place, turn, two sizes)", f?.dof === 5, `${f?.dof}`);
  // dimensioning its axis lines sizes it
  const axes = r.sk.entities.filter((e) => e.kind === "line" && e.construction && !["axX", "axY"].includes(e.id));
  r.sk.constraints.push({ id: "d1", type: "distance", refs: [axes[0].id], value: 30, expr: "30" }, { id: "d2", type: "distance", refs: [axes[1].id], value: 10, expr: "10" });
  check("ellipse: sized by its axes (30 × 10)", solveSketch(r.sk).ok && near(areas(r.sk)[0], Math.PI * 15 * 5, 2e-3), `${areas(r.sk)}`);
  const lmid = make("lineMid", [[5, 5], [10, 5]]);
  check("midpoint line: grows both ways", lmid.ok && lmid.still && lmid.sk.points.some((p) => near(p.x, 0) && near(p.y, 5)));
}
{
  const r = make("ellipsePart", [[0, 0], [20, 0], [0, 10], [20, 0.001], [-20, 0.001]], {}, { sweep: Math.PI });
  const el = r.sk.entities.find((e) => e.kind === "ellipse") as any;
  check("part ellipse: its ends on the curve, held there", r.ok && !!el?.s && !!el?.e);
  // closed off along its axis: half the ellipse
  r.sk.entities.push({ id: "cut", kind: "line", p1: el.e, p2: el.s } as any);
  check("part ellipse: half of it, closed by a line", near(areas(r.sk)[0], Math.PI * 100, 1e-3), `${areas(r.sk)}`);
}

check("no shape's own constraints repeat each other", !repeats.length, repeats.join(", "));

// ---- the curves themselves
{
  const f = ellipseFrame([1, 2], [11, 2], [1, 6])!;
  let worst = 0;
  for (const b of ellipseBeziers(f)) for (let k = 0; k <= 20; k++) {
    const u = k / 20, v = 1 - u;
    const p: V2 = [v ** 3 * b[0][0] + 3 * v * v * u * b[1][0] + 3 * v * u * u * b[2][0] + u ** 3 * b[3][0], v ** 3 * b[0][1] + 3 * v * v * u * b[1][1] + 3 * v * u * u * b[2][1] + u ** 3 * b[3][1]];
    worst = Math.max(worst, Math.abs(Math.hypot((p[0] - 1) / 10, (p[1] - 2) / 4) - 1));
  }
  check("ellipse spans stay within a few millionths of the true curve", worst < 1e-5, `${worst}`);
  const q = ellipseNearest(f, [11, 9]);
  check("nearest point on an ellipse lies on it", near(Math.hypot((q.p[0] - 1) / 10, (q.p[1] - 2) / 4), 1, 1e-9));
}
{
  const cps: V2[] = [[0, 0], [10, 20], [30, 20], [40, 0], [50, 10]];
  const bs = bsplineBeziers(cps);
  check("control-point spline: starts and ends on its end points", near(bs[0][0][0], 0) && near(splineAt(bs, 1)[0], 50) && near(splineAt(bs, 1)[1], 10));
  check("control-point spline: leaves towards the next point", near(Math.atan2(bs[0][1][1], bs[0][1][0]), Math.atan2(20, 10), 1e-9));
  check("control-point spline: spans join up", bs.every((b, i) => i === 0 || (near(b[0][0], bs[i - 1][3][0]) && near(b[0][1], bs[i - 1][3][1]))));
  const tri = bsplineBeziers([[0, 0], [10, 10], [20, 0]]);
  check("control-point spline from 3 points: one smooth span", tri.length === 1 && near(tri[0][3][0], 20));
}

// ---- in the model: an extruded ellipse and a closed control-point spline
{
  const sk = { id: "sk", name: "sk", type: "sketch", plane: XY, points: [{ id: "c", x: 0, y: 0 }, { id: "a", x: 20, y: 0 }, { id: "b", x: 0, y: 8 }], entities: [{ id: "el", kind: "ellipse", c: "c", a: "a", b: "b" }], constraints: [] };
  const t = await build([sk, { id: "x", name: "x", type: "extrude", profile: { sketch: "sk", seeds: [[0, 0]] }, mode: "one", distance: "5", distance2: "0", taper: "0", op: "new", targets: [] }]);
  check("extruded ellipse: π·20·8·5", !t.problems.length && near(t.volume("x"), Math.PI * 160 * 5, 2e-3), `${t.problems} ${t.volume("x")}`);
}
{
  const pts = [[0, 0], [30, 0], [30, 20], [0, 20]];
  const sk = { id: "sk", name: "sk", type: "sketch", plane: XY, points: pts.map(([x, y], i) => ({ id: "q" + i, x, y })), entities: [{ id: "sp", kind: "spline", pts: ["q0", "q1", "q2", "q3"], closed: true, cp: true }], constraints: [] };
  const t = await build([sk, { id: "x", name: "x", type: "extrude", profile: { sketch: "sk", seeds: [[15, 10]] }, mode: "one", distance: "2", distance2: "0", taper: "0", op: "new", targets: [] }]);
  const a = findRegions(sk as any)[0]?.area ?? 0;
  check("closed control-point spline: builds, inside its control points", !t.problems.length && t.volume("x") > 0 && near(t.volume("x"), a * 2, 5e-3) && a < 600, `${t.problems} ${t.volume("x")} ${a}`);
}

// ---- sketch chamfer
{
  const sk = fresh();
  const b = builder(sk);
  const o = b.pt([0, 0]), x = b.pt([20, 0]), y = b.pt([0, 20]);
  b.ent({ kind: "line", p1: x, p2: o }); b.ent({ kind: "line", p1: o, p2: y }); b.ent({ kind: "line", p1: y, p2: x });
  const before = areas(sk)[0];
  applyChamfer(sk, o, 4, "4");
  const ok = solveSketch(sk).ok;
  check("sketch chamfer: cuts 4 × 4 off the corner", ok && near(areas(sk)[0], before - 8, 1e-6), `${before} → ${areas(sk)}`);
  const dim = sk.constraints.find((c) => c.type === "distance")!;
  dim.value = 6; dim.expr = "6";
  const cut = sk.entities.find((e) => e.id === dim.refs[0]) as any, P = (id: string) => sk.points.find((p) => p.id === id)!;
  const len = (l: any) => Math.hypot(P(l.p1).x - P(l.p2).x, P(l.p1).y - P(l.p2).y);
  check("sketch chamfer: its size is a dimension (now 6)", solveSketch(sk).ok && near(len(cut), 6, 1e-9), `${len(cut)}`);
}
