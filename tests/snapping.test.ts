// Sketch snapping: points, crossings, quadrants, tangents, lining up, parallel and square lines, equal lengths and
// sizes, rounded lengths, the part under the sketch, and snaps that hold a little past their reach.
import { check, near } from "./lib";
import { DEFAULT_SNAP, findSnap, modelSnapData, snapWords, type SnapGeom, type SnapQuery, type SnapConfig } from "../src/sketcher/snapping";
import type { V2 } from "../src/core/types";

const PX = 0.1; // mm per pixel: points within 1.2 mm, lines within 0.9 mm
const AXES = [{ id: "axX", a: [0, 0] as V2, b: [1, 0] as V2, axis: "x" as const }, { id: "axY", a: [0, 0] as V2, b: [0, 1] as V2, axis: "y" as const }];
const geom = (g: Partial<SnapGeom>): SnapGeom => ({ points: [{ id: "o", p: [0, 0], role: "origin" }, ...(g.points ?? [])], lines: [...AXES, ...(g.lines ?? [])], circles: g.circles ?? [], splines: g.splines, model: g.model ?? null });
const q = (raw: V2, o: Partial<SnapQuery> = {}, cfg: Partial<SnapConfig> = {}): SnapQuery => ({ raw, px: PX, touch: false, cfg: { ...DEFAULT_SNAP, ...cfg }, step: 1, tool: "point", ...o });
const at = (p: V2, x: number, y: number, tol = 1e-6) => near(p[0], x, tol) && near(p[1], y, tol);
const look = { kindOf: (id: string) => (id === "axX" ? "axisX" as const : id === "axY" ? "axisY" as const : id.startsWith("c") ? "circle" as const : id.startsWith("a") ? "arc" as const : "line" as const) };

// a rectangle 20 × 10 at the origin, a circle r 5 at (40, 0), a line crossing the rectangle's top
const rectPts = [{ id: "p1", p: [0, 0] as V2, role: "end" as const }, { id: "p2", p: [20, 0] as V2, role: "end" as const }, { id: "p3", p: [20, 10] as V2, role: "end" as const }, { id: "p4", p: [0, 10] as V2, role: "end" as const }];
const rect = [{ id: "l1", a: [0, 0] as V2, b: [20, 0] as V2 }, { id: "l2", a: [20, 0] as V2, b: [20, 10] as V2 }, { id: "l3", a: [20, 10] as V2, b: [0, 10] as V2 }, { id: "l4", a: [0, 10] as V2, b: [0, 0] as V2 }];
const circ = { id: "c1", c: [40, 0] as V2, r: 5, cid: "pc" };
const G = geom({ points: [...rectPts, { id: "pc", p: [40, 0], role: "center" }], lines: [...rect, { id: "d1", a: [5, 5], b: [15, 15] }], circles: [circ] });

{
  const s = findSnap(G, q([20.5, 10.4]));
  check("endpoint wins near a corner", s.kind === "point" && s.ref === "p3", JSON.stringify(s));
  const m = findSnap(G, q([10.3, -0.4]));
  check("midpoint of a line", m.kind === "mid" && m.entity === "l1" && at(m.p, 10, 0), JSON.stringify(m));
  const x = findSnap(G, q([10.4, 10.3]));
  check("intersection of a diagonal and the top", x.kind === "int" && at(x.p, 10, 10) && [x.entity, x.entity2].sort().join() === "d1,l3", JSON.stringify(x));
  const qd = findSnap(G, q([40.2, 5.4]));
  check("circle quadrant (top) lines up upright with the centre", qd.kind === "quad" && at(qd.p, 40, 5) && qd.quad === "v" && qd.center === "pc", JSON.stringify(qd));
  const ax = findSnap(geom({ circles: [{ id: "c9", c: [30, 3], r: 5, cid: "pz" }] }), q([26.3, 0.2]));
  check("where a circle crosses the X axis", ax.kind === "int" && at(ax.p, 26, 0) && ax.entity2 === "axX" || (ax.kind === "int" && ax.entity === "axX" && at(ax.p, 26, 0)), JSON.stringify(ax));
  const on = findSnap(G, q([7.2, 10.5]));
  check("on a line, along it on the grid", on.kind === "on" && on.entity === "l3" && at(on.p, 7, 10), JSON.stringify(on));
  check("words: on a line", snapWords(on, look) === "On line");
}
{
  // tangent from where a line starts
  const s = findSnap(G, q([35.4, 1.5], { tool: "line", anchor: [40, 20] }));
  const t = s.kind === "tan" ? Math.abs((s.p[0] - 40) * (s.p[0] - 40) + (s.p[1] - 0) * (s.p[1] - 20)) : -1; // (radius ⟂ to the line: (p−c)·(p−a) = 0)
  check("tangent point from the line's start", s.kind === "tan" && s.entity === "c1" && near((s.p[0] - 40) * (s.p[0] - 40) + s.p[1] * (s.p[1] - 20), 0, 1e-6) && near(Math.hypot(s.p[0] - 40, s.p[1]), 5, 1e-9), JSON.stringify(s) + " " + t);
  check("words: tangent", snapWords(s, look) === "Tangent");
  // the foot of a square-on line
  const f = findSnap(G, q([15.3, -0.2], { tool: "line", anchor: [15.3, -20] }, { grid: false }));
  check("perpendicular foot onto a line", f.kind === "perp" && f.entity === "l1" && at(f.p, 15.3, 0, 1e-9), JSON.stringify(f));
}
{
  // directions from the start
  const h = findSnap(geom({}), q([30.37, 51.2], { tool: "line", anchor: [10, 50] }));
  check("horizontal, length rounded", h.kind === "dir" && h.line?.dir === "h" && at(h.p, 30, 50) && !!h.rounded, JSON.stringify(h));
  check("words: horizontal", snapWords(h, look) === "Horizontal");
  const v = findSnap(geom({}), q([11, 80.2], { tool: "line", anchor: [10, 50] }));
  check("vertical", v.line?.dir === "v" && at(v.p, 10, 80), JSON.stringify(v));
  const d = findSnap(geom({}), q([30.4, 70.9], { tool: "line", anchor: [10, 50] }, { grid: false }));
  check("45°", d.line?.dir === "ang" && d.line.deg === 45 && near(d.p[0] - 10, d.p[1] - 50, 1e-9), JSON.stringify(d));
  const off = findSnap(geom({}), q([30.4, 65.4], { tool: "line", anchor: [10, 50] }, { grid: false }));
  check("no direction where none is near", off.kind === "free" && at(off.p, 30.4, 65.4), JSON.stringify(off));
  // parallel and square to another line (sloped, so it isn't Horizontal / Vertical)
  const g2 = geom({ lines: [{ id: "s1", a: [0, 0], b: [40, 10] }] });
  const par = findSnap(g2, q([60.1, 64.9], { tool: "line", anchor: [20, 55] }, { grid: false, angles: false }));
  check("parallel to another line", par.line?.dir === "par" && par.line.ref === "s1" && near((par.p[1] - 55) / (par.p[0] - 20), 0.25, 1e-9), JSON.stringify(par));
  const prp = findSnap(g2, q([15.2, 75.1], { tool: "line", anchor: [20, 55] }, { grid: false, angles: false }));
  check("square to another line", prp.line?.dir === "perp" && prp.line.ref === "s1" && near((prp.p[0] - 20) * 40 + (prp.p[1] - 55) * 10, 0, 1e-9), JSON.stringify(prp));
  // square to the line before, in a chain
  const g3 = geom({ lines: [{ id: "k1", a: [0, 0], b: [30, 20] }] });
  const sq = findSnap(g3, q([18.2, 38.1], { tool: "line", anchor: [30, 20], prevLine: "k1" }, { grid: false, angles: false }));
  check("square to the line before", sq.line?.dir === "p" && near((sq.p[0] - 30) * 30 + (sq.p[1] - 20) * 20, 0, 1e-9), JSON.stringify(sq));
  // leaving an arc smoothly
  const tf = findSnap(geom({}), q([10.2, 30.3], { tool: "line", anchor: [10, 0], tangentFrom: { id: "a1", c: [0, 0] } }, { grid: false, hv: false, angles: false }));
  check("leaves an arc's end tangent", tf.line?.dir === "tan" && near(tf.p[0], 10, 1e-9), JSON.stringify(tf));
}
{
  // equal length: a line as long as the one before it
  const g4 = geom({ lines: [{ id: "e1", a: [0, 0], b: [0, 23.37] }] });
  const eq = findSnap(g4, q([23.1, 0.5], { tool: "line", anchor: [0, 0], prevLine: "e1" }));
  check("equal length to the line before (wins over rounding)", eq.line?.dir === "h" && eq.equal === "e1" && at(eq.p, 23.37, 0, 1e-9), JSON.stringify(eq));
  check("words: equal", snapWords(eq, look) === "Horizontal · Equal length", snapWords(eq, look));
  // a circle the same size as another
  const g5 = geom({ circles: [{ id: "c2", c: [100, 100], r: 7.3, cid: "pq" }] });
  const cs = findSnap(g5, q([7.5, 0.3], { tool: "circle", anchor: [0, 0] }));
  check("circle the same size as another", cs.equal === "c2" && near(Math.hypot(cs.p[0], cs.p[1]), 7.3, 1e-9), JSON.stringify(cs));
  const cr = findSnap(geom({}), q([6.2, 1.1], { tool: "circle", anchor: [0, 0] }));
  check("circle diameter rounded to the step", near(Math.hypot(cr.p[0], cr.p[1]) * 2, 13, 1e-9) && !!cr.rounded, JSON.stringify(cr));
  // a square
  const sqr = findSnap(geom({}), q([12.3, 12.6], { tool: "rect", anchor: [0.4, 0.4] }));
  check("rectangle: a square, side rounded", sqr.line?.dir === "square" && near(sqr.p[0] - 0.4, 12, 1e-9) && near(sqr.p[1] - 0.4, 12, 1e-9), JSON.stringify(sqr));
  // sizes count from the start, not the grid's 0
  const rr = findSnap(geom({}), q([15.33, 9.84], { tool: "rect", anchor: [0.4, 0.4] }));
  check("rectangle sides rounded from its corner", near(rr.p[0] - 0.4, 15, 1e-9) && near(rr.p[1] - 0.4, 9, 1e-9), JSON.stringify(rr));
}
{
  // lining up with points passed over
  const al = findSnap(geom({}), q([20.4, 30.3], { tool: "line", anchor: [0, 0], track: [[50, 30.1]] }, { grid: false, angles: false }));
  check("lined up level with a point", al.kind === "align" && near(al.p[1], 30.1, 1e-9) && !!al.guides?.length, JSON.stringify(al));
  // horizontal from the start AND upright with a point: where they cross
  const x = findSnap(geom({}), q([37.4, 10.6], { tool: "line", anchor: [0, 10], track: [[37, 60]] }));
  check("horizontal that ends right below a point", x.line?.dir === "h" && at(x.p, 37, 10) && !!x.guides?.length, JSON.stringify(x));
  check("words: horizontal, lined up", snapWords(x, look) === "Horizontal · Lined up", snapWords(x, look));
  // two points, one each way
  const two = findSnap(geom({}), q([12.3, 41.4], { tool: "point", track: [[12, 0], [80, 41]] }));
  check("lined up with two points at once", at(two.p, 12, 41) && two.guides?.length === 2, JSON.stringify(two));
  // a line's extension
  const g6 = geom({ lines: [{ id: "x1", a: [0, 0], b: [10, 10] }] });
  const ex = findSnap(g6, q([20.3, 19.8], { tool: "point", hotLines: ["x1"] }, { grid: false }));
  check("along a line's extension", ex.kind === "ext" && ex.entity === "x1" && near(ex.p[0], ex.p[1], 1e-9), JSON.stringify(ex));
}
{
  // holding on: a snap stays a little past its reach, then lets go
  const first = findSnap(G, q([20.5, 10.4]));
  const held = findSnap(G, q([21.5, 10.6], { sticky: first }));
  check("a snap holds a little past its reach", held.kind === "point" && held.ref === "p3", JSON.stringify(held));
  const gone = findSnap(G, q([22.5, 10.6], { sticky: first }));
  check("…and lets go further out", !(gone.kind === "point" && gone.ref === "p3"), JSON.stringify(gone));
  // switched off: exactly where it was put
  const off = findSnap(G, q([20.5, 10.4], {}, { enabled: false }));
  check("snapping off: no snap", off.kind === "free" && at(off.p, 20.5, 10.4));
  const noEnds = findSnap(G, q([20.5, 10.4], {}, { endpoints: false, intersections: false, grid: false }));
  check("endpoints off: corner isn't taken", noEnds.kind !== "point", JSON.stringify(noEnds));
}
{
  // the part under the sketch: a 20 × 10 face lying in the plane with a hole (r 2) at (5, 5); a parallel edge 8 below
  const ring = (cx: number, cy: number, r: number, z: number) => { const out: number[] = []; for (let i = 0; i <= 24; i++) out.push(cx + r * Math.cos((i / 24) * Math.PI * 2), cy + r * Math.sin((i / 24) * Math.PI * 2), z); return out; };
  const edges = [0, 0, 0, 20, 0, 0, /**/ 20, 0, 0, 20, 10, 0, /**/ ...ring(5, 5, 2, 0), /**/ 30, 0, -8, 30, 10, -8];
  const groups = [0, 2, 2, 2, 4, 25, 29, 2];
  const mesh = { vertices: new Float32Array([0, 0, 0, 20, 0, 0, 20, 10, 0]), triangles: new Uint32Array([0, 1, 2]), faceGroups: new Int32Array([0, 1]), edges: new Float32Array(edges), edgeGroups: new Int32Array(groups) };
  const md = modelSnapData([mesh], { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] });
  const hole = md.pts.find((p) => p.kind === "center");
  check("model: hole centre in the plane", !!hole && at(hole.p, 5, 5, 1e-4), JSON.stringify(md.pts));
  check("model: edge midpoint", md.pts.some((p) => p.kind === "mid" && at(p.p, 10, 0, 1e-4)));
  check("model: a parallel edge below, projected", md.pts.some((p) => p.name.includes("projected") && at(p.p, 30, 5, 1e-4)));
  const gm = geom({ model: md });
  const s = findSnap(gm, q([5.4, 5.3], {}, {}));
  check("snaps to the hole centre", s.kind === "model" && at(s.p, 5, 5, 1e-4), JSON.stringify(s));
  const e = findSnap(gm, q([20.3, 3.2], {}, { grid: false }));
  check("slides along the part's edge", e.kind === "edge" && near(e.p[0], 20, 1e-6) && near(e.p[1], 3.2, 1e-6), JSON.stringify(e));
  check("words: on edge", snapWords(e, look) === "On edge");
}
{
  // touch: a finger reaches further
  const s = findSnap(G, q([21.5, 11.2], { touch: true }));
  check("touch reach is wider", s.kind === "point" && s.ref === "p3", JSON.stringify(s));
}
{
  // a big imported drawing: still quick enough to follow the pointer
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 400;
  const lines = Array.from({ length: 3000 }, (_, i) => ({ id: "L" + i, a: [rnd(), rnd()] as V2, b: [rnd(), rnd()] as V2 }));
  const circles = Array.from({ length: 400 }, (_, i) => ({ id: "c" + i, c: [rnd(), rnd()] as V2, r: 2 + rnd() / 40, cid: "pc" + i }));
  const points = lines.flatMap((l) => [{ id: l.id + "a", p: l.a, role: "end" as const }, { id: l.id + "b", p: l.b, role: "end" as const }]);
  const big = geom({ points, lines, circles });
  const t0 = performance.now();
  for (let i = 0; i < 60; i++) findSnap(big, q([rnd(), rnd()], { tool: "line", anchor: [200, 200], track: [[10, 10], [300, 50]], hotLines: ["L1", "L2"] }));
  const ms = (performance.now() - t0) / 60;
  check(`3000 lines + 400 circles: ${ms.toFixed(1)} ms a move`, ms < 25);
}
{
  // splines: snapping along one, and a point kept on it as it's reshaped or dragged
  const { splineBeziers, splineAt, splineNearest } = await import("../src/core/spline");
  const { solveSketch } = await import("../src/core/solver");
  const thru: V2[] = [[0, 0], [10, 8], [20, 0], [30, 8]];
  const bs = splineBeziers(thru);
  const gs = geom({ points: thru.map((p, i) => ({ id: "s" + i, p, role: "end" as const })), splines: [{ id: "sp1", bs }] });
  const mid = splineAt(bs, 0.42);
  const on = findSnap(gs, q([mid[0] + 0.3, mid[1] - 0.4], {}, { grid: false }));
  check("on a spline", on.kind === "on" && on.entity === "sp1" && splineNearest(bs, on.p).d < 1e-6, JSON.stringify(on));
  check("words: on a spline", snapWords(on, { kindOf: (id) => (id === "sp1" ? "spline" : "line") }) === "On curve");
  const noSp = findSnap(gs, q([mid[0] + 0.3, mid[1] - 0.4], {}, { grid: false, splines: false }));
  check("splines off: not on it", noSp.kind !== "on", JSON.stringify(noSp));
  // a horizontal line crossing the spline at y = 4: the crossing
  const gx = geom({ points: thru.map((p, i) => ({ id: "s" + i, p, role: "end" as const })), lines: [{ id: "h1", a: [-5, 4], b: [35, 4] }], splines: [{ id: "sp1", bs }] });
  const cr = splineAt(bs, splineNearest(bs, [4.5, 4]).t);
  const x = findSnap(gx, q([cr[0] + 0.3, 4.2]));
  check("where a line crosses a spline", x.kind === "int" && near(x.p[1], 4, 1e-3) && splineNearest(bs, x.p).d < 1e-3, JSON.stringify(x));
  // the solver: a point on the spline follows it when a through-point moves
  const sk: any = { id: "k", name: "k", type: "sketch", plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] },
    points: [...thru.map((p, i) => ({ id: "s" + i, x: p[0], y: p[1] })), { id: "q", x: 0, y: 0 }],
    entities: [{ id: "sp1", kind: "spline", pts: ["s0", "s1", "s2", "s3"] }, { id: "pq", kind: "point", p: "q" }],
    constraints: [{ id: "c1", type: "onEntity", refs: ["q", "sp1"], along: 0.42 }] };
  for (let i = 0; i < 4; i++) sk.constraints.push({ id: "f" + i, type: "fix", refs: ["s" + i], at: thru[i] });
  let r = solveSketch(sk);
  const at0 = splineAt(bs, 0.42), qp = () => sk.points.find((p: any) => p.id === "q");
  check("solver: point held on the spline", r.ok && near(qp().x, at0[0], 1e-6) && near(qp().y, at0[1], 1e-6), JSON.stringify(qp()));
  // reshape: move the second through-point up
  sk.constraints = sk.constraints.filter((c: any) => c.id !== "f1"); sk.points.find((p: any) => p.id === "s1").y = 14;
  sk.constraints.push({ id: "f1", type: "fix", refs: ["s1"], at: [10, 14] });
  r = solveSketch(sk);
  const bs2 = splineBeziers([[0, 0], [10, 14], [20, 0], [30, 8]]), at1 = splineAt(bs2, 0.42);
  check("solver: it follows the curve when it's reshaped", r.ok && near(qp().x, at1[0], 1e-6) && near(qp().y, at1[1], 1e-6), JSON.stringify(qp()));
  // drag it: it slides along the curve to the nearest place, and remembers it
  const want = splineAt(bs2, 0.7);
  r = solveSketch(sk, {}, [{ point: "q", x: want[0] + 1, y: want[1] + 1 }]);
  check("solver: dragged, it slides along the curve", r.ok && splineNearest(bs2, [qp().x, qp().y]).d < 1e-6 && Math.abs(sk.constraints[0].along - 0.7) < 0.05, `${qp().x},${qp().y} along ${sk.constraints[0].along}`);
  // a line ending on it follows too
  sk.points.push({ id: "l0", x: -10, y: -10 }); sk.entities.push({ id: "L", kind: "line", p1: "l0", p2: "q" });
  r = solveSketch(sk);
  check("solver: a line's end on it goes along", r.ok && splineNearest(bs2, [qp().x, qp().y]).d < 1e-6);
}
{
  // overlapping snaps: step through them (Tab / holding still), then "none of them"
  const gO = geom({ points: [{ id: "e1", p: [10, 20], role: "end" }, { id: "e2", p: [40, 20], role: "end" }, { id: "f1", p: [10.4, 20.8], role: "end" }, { id: "f2", p: [10.4, 30], role: "end" }],
    lines: [{ id: "a1", a: [10, 20], b: [40, 20] }, { id: "m1", a: [10.4, 20.8], b: [10.4, 30] }] });
  const at: V2 = [10.2, 20.3];
  const s0 = findSnap(gO, q(at, {}, { grid: false }));
  check("overlap: best first, with the count", s0.kind === "point" && s0.ref === "e1" && (s0.overlap ?? 0) >= 2 && s0.alt === 0, JSON.stringify(s0));
  const s1 = findSnap(gO, q(at, { pick: 1 }, { grid: false }));
  check("overlap: the next one", s1.alt === 1 && !(s1.kind === "point" && s1.ref === "e1"), JSON.stringify(s1));
  const last = findSnap(gO, q(at, { pick: (s0.alts ?? 1) - 1 }, { grid: false }));
  check("overlap: last is none of the points", last.kind !== "point" && last.kind !== "mid" && last.kind !== "int" && last.alt === (s0.alts ?? 0) - 1, JSON.stringify(last));
  const wrap = findSnap(gO, q(at, { pick: s0.alts }, { grid: false }));
  check("overlap: and round again", wrap.kind === "point" && wrap.ref === "e1");
  check("words: which of them", snapWords(s1, look).length > 0);
}
{
  // moving bodies: line up with another body's corners and centres
  const { alignMove, bodyKeyPoints, circumcenter3 } = await import("../src/view/movesnap");
  const box = (x0: number, y0: number, z0: number, w: number, d: number, h: number) => {
    const c = [[x0, y0, z0], [x0 + w, y0, z0], [x0 + w, y0 + d, z0], [x0, y0 + d, z0]];
    const e: number[] = [], g: number[] = []; let k = 0;
    for (const z of [z0, z0 + h]) for (let i = 0; i < 4; i++) { const a = c[i], b = c[(i + 1) % 4]; e.push(a[0], a[1], z, b[0], b[1], z); g.push(k, 2); k += 2; }
    for (let i = 0; i < 4; i++) { e.push(c[i][0], c[i][1], z0, c[i][0], c[i][1], z0 + h); g.push(k, 2); k += 2; }
    return { edges: new Float32Array(e), edgeGroups: new Int32Array(g), bbox: [[x0, y0, z0], [x0 + w, y0 + d, z0 + h]] as [any, any] };
  };
  const A = bodyKeyPoints(box(0, 0, 0, 20, 20, 10)), B = bodyKeyPoints(box(40, 3, 0, 10, 10, 10));
  check("key points: corners, edge middles, the middle", A.some((p) => p.name === "Corner") && A.some((p) => p.name === "Edge midpoint") && A.some((p) => p.name === "Middle"));
  // drag B along X towards A: its left face lands flush with A's right (x = 20)
  const r = alignMove([{ key: "translate.0", dir: [1, 0, 0], v0: 0, raw: -19.6 }], B, A, 1);
  check("along X: flush with the other body's side", !!r && Math.abs(r.vals["translate.0"] + 20) < 1e-6, JSON.stringify(r?.vals));
  // drag B along Y: its middle level with A's middle (y = 10, B's middle y = 8)
  const r2 = alignMove([{ key: "translate.1", dir: [0, 1, 0], v0: 0, raw: 2.3 }], B, A, 0.5);
  check("along Y: level with something on the other body", !!r2 && [2, 12 - 8, 0 - 3, 20 - 13, 10 - 13 + 3].some((v) => Math.abs(r2.vals["translate.1"] - v) < 1e-6), JSON.stringify(r2?.vals));
  // the dot (two at once): a corner right onto a corner
  const r3 = alignMove([{ key: "translate.0", dir: [1, 0, 0], v0: 0, raw: -20.4 }, { key: "translate.1", dir: [0, 1, 0], v0: 0, raw: 16.6 }], B, A, 1);
  check("the dot: right onto a point", !!r3 && r3.onto && Math.abs(r3.vals["translate.0"] + 20) < 1e-6 && Math.abs(r3.vals["translate.1"] - 17) < 1e-6, JSON.stringify(r3));
  check("nothing near: no line-up", alignMove([{ key: "translate.0", dir: [1, 0, 0], v0: 0, raw: -7.3 }], B, A, 0.2) === null);
  const cc = circumcenter3([5, 0, 2], [0, 5, 2], [-5, 0, 2]);
  check("circle centre through three points in space", !!cc && Math.abs(cc[0]) < 1e-9 && Math.abs(cc[1]) < 1e-9 && Math.abs(cc[2] - 2) < 1e-9, JSON.stringify(cc));
}
