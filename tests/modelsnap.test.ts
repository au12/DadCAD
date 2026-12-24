// Snapping a sketch to the part (src/sketcher/modelsnap.ts): every edge and corner of it, seen straight through the
// sketch's plane — in the plane, in front of it, behind it — as exact lines and circles; a round face's middle,
// centre line and sides; a face's middle whatever is cut out of it. Built from real bodies, as the app has them.
import { K, build, check, near, box, cylinder, polySketch, XY } from "./lib";
import { DEFAULT_SNAP, findSnap, modelSnapData, snapWords, type ModelSnaps, type SnapConfig, type SnapGeom, type SnapQuery } from "../src/sketcher/snapping";
import type { PlaneDef, V2 } from "../src/core/types";

const PX = 0.1;
const AXES = [{ id: "axX", a: [0, 0] as V2, b: [1, 0] as V2, axis: "x" as const }, { id: "axY", a: [0, 0] as V2, b: [0, 1] as V2, axis: "y" as const }];
const geom = (model: ModelSnaps, g: Partial<SnapGeom> = {}): SnapGeom => ({ points: [{ id: "o", p: [0, 0], role: "origin" }, ...(g.points ?? [])], lines: [...AXES, ...(g.lines ?? [])], circles: g.circles ?? [], model });
const q = (raw: V2, o: Partial<SnapQuery> = {}, cfg: Partial<SnapConfig> = {}): SnapQuery => ({ raw, px: PX, touch: false, cfg: { ...DEFAULT_SNAP, grid: false, ...cfg }, step: 1, tool: "point", ...o });
const at = (p: V2, x: number, y: number, tol = 1e-4) => Math.abs(p[0] - x) <= tol && Math.abs(p[1] - y) <= tol;
const look = { kindOf: () => "line" as const };
const has = (m: ModelSnaps, kind: string, x: number, y: number, name?: string) => m.pts.some((p) => p.kind === kind && at(p.p, x, y) && (name == null || p.name === name));
const ext = (id: string, sketch: string, d: number, op = "new", extra: any = {}) => ({ id, name: id, type: "extrude", profile: { sketch, seeds: "all" }, mode: "one", distance: String(d), distance2: "0", taper: "0", op, targets: [], ...extra });
const circleSk = (id: string, plane: PlaneDef, cx: number, cy: number, r: number) => ({ id, name: id, type: "sketch", plane, points: [{ id: id + "c", x: cx, y: cy }], entities: [{ id: id + "o", kind: "circle", c: id + "c", r }], constraints: [] });
const TOP: PlaneDef = { origin: [0, 0, 20], normal: [0, 0, 1], xDir: [1, 0, 0] };

// a 40 × 30 × 20 block (x −20…20, y −15…15), a Ø8 pocket 10 deep at (10, 5) in its top and a Ø10 boss 6 tall at (−10, −5)
const t = await build([
  polySketch("s1", [[-20, -15], [20, -15], [20, 15], [-20, 15]]), ext("e1", "s1", 20),
  circleSk("s2", TOP, 10, 5, 4), ext("e2", "s2", 10, "cut", { flip: true }),
  circleSk("s3", TOP, -10, -5, 5), ext("e3", "s3", 6, "join"),
]);
check("the test part builds", !t.problems.length && t.r.bodies.length === 1, t.problems.join("; "));
const meshes = t.r.bodies;

// ---- a sketch on the top face
{
  const m = modelSnapData(meshes, TOP);
  check("on the face: its four corners and the middles of its sides", [[20, 15], [-20, 15], [20, -15], [-20, -15]].every(([x, y]) => has(m, "corner", x, y, "Corner")) && has(m, "mid", 0, 15, "Edge midpoint") && has(m, "mid", 20, 0));
  check("the pocket's middle is a hole centre, the boss's a circle centre", has(m, "center", 10, 5, "Hole center") && has(m, "center", -10, -5, "Circle center"), JSON.stringify(m.pts.filter((p) => p.kind === "center")));
  // (before v0.25 this was the middle of what's left of the face — 0.26, 0.13 here — a hair off the true middle)
  check("the face's middle is the middle of its outline, whatever is cut out of it", has(m, "face", 0, 0, "Face center"), JSON.stringify(m.pts.filter((p) => p.kind === "face")));
  const rim = m.edges.find((e) => e.circle && at(e.circle.c, 10, 5) && near(e.circle.r, 4, 1e-6));
  check("the pocket's rim is an exact circle", !!rim && !rim.circle!.arc && rim.name === "On edge", JSON.stringify(m.edges.filter((e) => e.circle).map((e) => e.circle)));
  // all the way round the rim, just outside and just inside it: always on it, always exactly 4 from its middle
  let worst = 0, missed = 0;
  for (let i = 0; i < 720; i++) {
    const a = (i / 720) * Math.PI * 2, r = 4 + (i % 2 ? 0.35 : -0.35);
    const s = findSnap(geom(m), q([10 + r * Math.cos(a), 5 + r * Math.sin(a)]));
    if (s.kind !== "edge") { missed++; continue; }
    worst = Math.max(worst, Math.abs(Math.hypot(s.p[0] - 10, s.p[1] - 5) - 4));
  }
  check("a point on the rim lands on the true circle all the way round (it used to fall on the facets, and miss beside their corners)", missed === 0 && worst < 1e-9, `${missed} missed, ${worst} off`);
  const e = findSnap(geom(m), q([7.3, 15.2]));
  check("it slides along a straight edge", e.kind === "edge" && at(e.p, 7.3, 15, 1e-9) && snapWords(e, look) === "On edge", JSON.stringify(e));
  const x = findSnap(geom(m, { lines: [{ id: "l1", a: [7, -3], b: [7, 12] }] }), q([7.2, 7.5]));
  check("where a sketch line crosses the rim: an intersection, on the circle", x.kind === "int" && near(x.p[0], 7, 1e-9) && near(x.p[1], 5 + Math.sqrt(7), 1e-9), JSON.stringify(x));
  check("no edge twice (the block's bottom edges are its top edges, seen through)", new Set(m.edges.map((e2) => JSON.stringify([e2.pts[0], e2.pts[e2.pts.length - 1], e2.circle]))).size === m.edges.length);
}

// ---- a sketch on a plane above the part: everything below is still there to snap to
{
  const m = modelSnapData(meshes, { origin: [0, 0, 40], normal: [0, 0, 1], xDir: [1, 0, 0] });
  check("from above: corners, said to be projected", has(m, "corner", 20, 15, "Corner (projected)") && has(m, "center", 10, 5, "Circle center (projected)"));
  const s = findSnap(geom(m), q([20.2, 3.3]));
  check("…and edges to slide along, which there weren't before", s.kind === "edge" && at(s.p, 20, 3.3, 1e-9) && snapWords(s, look) === "On edge (projected)", JSON.stringify(s));
  const rim = findSnap(geom(m), q([-10 + 5.3 * Math.cos(1), -5 + 5.3 * Math.sin(1)]));
  check("the boss's rim below, as an exact circle", rim.kind === "edge" && near(Math.hypot(rim.p[0] + 10, rim.p[1] + 5), 5, 1e-9), JSON.stringify(rim));
}

// ---- a sketch in front of the part, looking at its side: the boss and the pocket seen from the side
{
  const front: PlaneDef = { origin: [0, -30, 0], normal: [0, -1, 0], xDir: [1, 0, 0] };
  const m = modelSnapData(meshes, front);
  check("from the front: the block's corners", has(m, "corner", -20, 0) && has(m, "corner", 20, 20));
  const names = (x: number, y: number) => m.edges.filter((e) => e.line && [e.pts[0], e.pts[1]].some((p) => at(p, x, y))).map((e) => e.name);
  // the boss stands on x −15…−5, from 20 up to 26: its two sides and its centre line at x = −10
  const side = m.edges.find((e) => e.line && e.name === "On outline" && at(e.pts[0], -15, 20) && at(e.pts[1], -15, 26)) ?? m.edges.find((e) => e.line && e.name === "On outline" && at(e.pts[1], -15, 20) && at(e.pts[0], -15, 26));
  check("the boss's side, which is no edge of the part, is there to snap to", !!side, JSON.stringify(m.edges.filter((e) => e.name !== "On edge (projected)").map((e) => [e.name, e.pts])));
  const axis = m.edges.find((e) => e.name === "On centre line" && Math.abs(e.pts[0][0] + 10) < 1e-4 && Math.abs(e.pts[1][0] + 10) < 1e-4);
  check("…and its centre line", !!axis && Math.min(axis.pts[0][1], axis.pts[1][1]) < 20.01 && Math.max(axis.pts[0][1], axis.pts[1][1]) > 25.99, JSON.stringify(names(-10, 20)));
  const hole = m.edges.find((e) => e.name === "On centre line" && Math.abs(e.pts[0][0] - 10) < 1e-4);
  check("the pocket's centre line too (x = 10, from 10 up to 20)", !!hole && near(Math.min(hole.pts[0][1], hole.pts[1][1]), 10, 1e-3) && near(Math.max(hole.pts[0][1], hole.pts[1][1]), 20, 1e-3), JSON.stringify(hole?.pts));
  const top = m.edges.find((e) => e.line && [[-15, 26], [-5, 26]].every(([x, y]) => e.pts.some((p) => at(p, x, y))));
  check("the boss's top rim, seen edge-on, is a line from side to side", !!top || K.name !== "wasmlib", JSON.stringify(m.edges.filter((e) => e.pts.some((p) => Math.abs(p[1] - 26) < 1e-3)).map((e) => e.pts)));
  const s = findSnap(geom(m), q([-10.3, 23]));
  check("a point by the boss's middle goes onto its centre line", s.kind === "edge" && near(s.p[0], -10, 1e-9) && snapWords(s, look) === "On centre line", JSON.stringify(s));
  const o = findSnap(geom(m), q([-4.8, 22.4]));
  check("…and one by its side onto its outline", o.kind === "edge" && near(o.p[0], -5, 1e-6) && snapWords(o, look) === "On outline", JSON.stringify(o));
}

// ---- a tilted plane: round edges are no circles from there, but their middles and the corners are still found
{
  const c = Math.cos(Math.PI / 6), sn = Math.sin(Math.PI / 6);
  const m = modelSnapData(meshes, { origin: [0, 0, 0], normal: [0, -sn, c], xDir: [1, 0, 0] });
  // the pocket's rim's middle (10, 5, 20) seen along the plane's normal: x 10, y = 5·c + 20·sn
  check("tilted: the pocket rim's middle", has(m, "center", 10, 5 * c + 20 * sn, "Circle center (projected)"), JSON.stringify(m.pts.filter((p) => p.kind === "center")));
  const rim = m.edges.find((e) => !e.line && !e.circle && e.pts.length > 8 && Math.abs(e.pts[0][0] - 14) < 1.5);
  check("tilted: the rim is a curve to slide along, not called a circle", !!rim || m.edges.some((e) => !e.line && !e.circle), `${m.edges.filter((e) => !e.line && !e.circle).length} curves`);
  check("tilted: no outline or centre line is made up for a face seen askew", !m.edges.some((e) => e.name === "On outline" || e.name === "On centre line"));
  check("tilted: an edge running up the part is a line with its own middle", has(m, "mid", 20, 15 * c + 10 * sn), JSON.stringify(m.pts.filter((p) => p.kind === "mid").slice(0, 6)));
}

// ---- a wedge: corners on slanting edges, none of which lies level with the sketch
{
  const p = await build([{ id: "w", name: "w", type: "primitive", shape: "wedge", params: { width: "20", depth: "20", height: "15" }, plane: XY, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] }]);
  check("a wedge builds", !p.problems.length && p.r.bodies.length === 1, p.problems.join("; "));
  const bb = p.r.bodies[0].bbox;
  // seen from the side its slope shows on: a plane square to Y (and to X, for a wedge sloping the other way)
  let slants = 0, cornersUp = 0;
  for (const pl of [{ origin: [0, -40, 0], normal: [0, -1, 0], xDir: [1, 0, 0] }, { origin: [-40, 0, 0], normal: [-1, 0, 0], xDir: [0, 1, 0] }] as PlaneDef[]) {
    const m = modelSnapData(p.r.bodies, pl);
    slants += m.edges.filter((e) => e.line && Math.abs(e.pts[0][0] - e.pts[1][0]) > 1 && Math.abs(e.pts[0][1] - e.pts[1][1]) > 1).length;
    cornersUp += m.pts.filter((x) => x.kind === "corner" && near(Math.abs(x.p[1]), bb[1][2], 1e-4)).length;
  }
  check("its slanting edge is a line to slide along, from the side", slants >= 1, String(slants));
  check("…and its top corners are found", cornersUp >= 3, String(cornersUp));
}

// ---- a ball: its middle and its outline
{
  const b = await build([{ id: "b", name: "b", type: "primitive", shape: "sphere", params: { diameter: "20" }, plane: XY, offset: ["5", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] }]);
  if (!b.problems.length && b.r.bodies.length) {
    const bb = b.r.bodies[0].bbox, cx = (bb[0][0] + bb[1][0]) / 2, cy = (bb[0][1] + bb[1][1]) / 2;
    const m = modelSnapData(b.r.bodies, { origin: [0, 0, 50], normal: [0, 0, 1], xDir: [1, 0, 0] });
    check("a ball seen from above: its middle", m.pts.some((x) => x.kind === "center" && at(x.p, cx, cy, 1e-3)), JSON.stringify(m.pts));
    check("…and its outline, a circle of its own size", m.edges.some((e) => e.name === "On outline" && !!e.circle && near(e.circle.r, 10, 1e-3) && at(e.circle.c, cx, cy, 1e-3)), JSON.stringify(m.edges.map((e) => [e.name, e.circle])));
  } else check("a ball builds", false, b.problems.join("; "));
}

// ---- a shaft lying on its side, seen from above: sides and centre line; a fillet's strip gives no centre line
{
  const yz: PlaneDef = { origin: [0, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] };
  const s = await build([circleSk("s1", yz, 0, 8, 6), ext("e1", "s1", 30), box("bx", 20, 20, 10, { at: [50, 0, 0] }),
    { id: "f1", name: "f1", type: "fillet", edges: [{ body: "bx", p: [60, 10, 5] }], radius: "3" }]);
  check("a shaft and a rounded block build", !s.problems.length, s.problems.join("; "));
  const m = modelSnapData(s.r.bodies, { origin: [0, 0, 30], normal: [0, 0, 1], xDir: [1, 0, 0] });
  const lines = (name: string) => m.edges.filter((e) => e.name === name && e.line);
  const cl = lines("On centre line");
  check("a shaft on its side: one centre line along it (and none for the fillet)", cl.length === 1 && cl[0].pts.every((p) => Math.abs(p[1]) < 1e-3) && near(Math.abs(cl[0].pts[0][0] - cl[0].pts[1][0]), 30, 1e-3), JSON.stringify(cl.map((e) => e.pts)));
  const ol = lines("On outline").filter((e) => e.pts.every((p) => p[0] < 31));
  check("…and its two sides, 6 either side of it", ol.length === 2 && ol.every((e) => e.pts.every((p) => near(Math.abs(p[1]), 6, 1e-3))), JSON.stringify(ol.map((e) => e.pts)));
}
void cylinder;

// ---- one place, one snap: the face's middle sitting on the origin isn't a second choice there
{
  const m = modelSnapData(meshes, TOP);
  const s = findSnap(geom(m), q([0.2, 0.1]));
  check("the origin, with the face's middle on the same spot: just the origin, nothing to step through", s.kind === "point" && s.ref === "o" && (s.overlap ?? 1) === 1, JSON.stringify(s));
}
