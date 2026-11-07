// Sketch snapping: points, crossings, quadrants, tangents, lining up, parallel and square lines, equal lengths and
// sizes, rounded lengths, the part under the sketch, and snaps that hold a little past their reach.
import { check, near } from "./lib";
import { DEFAULT_SNAP, findSnap, modelSnapData, snapWords, type SnapGeom, type SnapQuery, type SnapConfig } from "../src/sketcher/snapping";
import type { V2 } from "../src/core/types";

const PX = 0.1; // mm per pixel: points within 1.2 mm, lines within 0.9 mm
const AXES = [{ id: "axX", a: [0, 0] as V2, b: [1, 0] as V2, axis: "x" as const }, { id: "axY", a: [0, 0] as V2, b: [0, 1] as V2, axis: "y" as const }];
const geom = (g: Partial<SnapGeom>): SnapGeom => ({ points: [{ id: "o", p: [0, 0], role: "origin" }, ...(g.points ?? [])], lines: [...AXES, ...(g.lines ?? [])], circles: g.circles ?? [], model: g.model ?? null });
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
