// Chamfers of two distances — on straight and round edges, along smooth chains, where the faces meet at a changing angle
// — and chamfers in inside corners, which add material (as OpenCascade's do). Checked against exact volumes, or against
// OpenCascade's where there's no simple formula. On WASMLib, volumes are worked out tightly for this (its usual ones are
// good to a part in a thousand, too coarse to tell a 1 mm chamfer on a big part apart).
import { build, check, box, cylinder, K } from "./lib";
import type { Shape } from "../src/kernel/geom";

const exact = async (s: Shape) => {
  if (K.name !== "wasmlib" || !(s as any).p) return s.volume();
  const W = (await import("../src/kernel/geom/wasmlib")).wasmlibModule();
  return W.SmApiBrepComputeVolume((s as any).p, 1e-7);
};
const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const ch = (edge: number[], d: number, d2?: number, face?: { p: number[]; n: number[] }) =>
  ({ id: "c", name: "c", type: "chamfer", edges: [{ body: "b", p: edge }], distance: String(d), ...(d2 ? { unequal: true, distance2: String(d2), face: { body: "b", ...face } } : {}) });
const L = [box("b", 40, 20, 10), box("k", 20, 20, 10, { at: [-10, 0, 10], op: "join", targets: ["b"] })];
const rounded = [box("b", 60, 40, 15), { id: "v", name: "v", type: "fillet", edges: [[-30, -20, 7], [30, -20, 7], [30, 20, 7], [-30, 20, 7]].map((p) => ({ body: "b", p })), radius: "5" }];
const sphere = { id: "b", name: "b", type: "primitive", shape: "sphere", params: { diameter: "20" }, plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [] };
const tilted = { origin: [0, 0, 15], xDir: [0.9578262852211514, 0, -0.2873478855663454], normal: [0.2873478855663454, 0, 0.9578262852211514] };
const slab = (plane: any, op: string) => ({ id: "s", name: "s", type: "primitive", shape: "box", params: { width: "80", depth: "80", height: "30" }, plane, offset: ["0", "0", "0"], rotate: "0", centered: false, op, targets: ["b"] });
const sideways = { origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] };
const top = (z: number) => ({ p: [0, 0, z], n: [0, 0, 1] });
const ring = (r: number, a: number, h: number) => (Math.PI * 2) * (r) * a * h;   // Pappus: 2π · centroid radius · area

const cases: [string, any[], number, number][] = [
  // [what, features, expected volume, how close]
  ["inside corner, equal 2 (adds a 2 × 2 triangle along it)", [...L, ch([0, 0, 10], 2)], 12000 + 2 * 20, 0.01],
  ["inside corner, 1 along the floor and 3 up the wall", [...L, ch([0, 0, 10], 1, 3, { p: [10, 0, 10], n: [0, 0, 1] })], 12000 + 1.5 * 20, 0.01],
  ["outside edge, 1 and 3", [box("b", 40, 20, 10), ch([0, -10, 10], 1, 3, top(10))], 8000 - 1.5 * 40, 0.01],
  ["a cylinder's top edge, 1 across the top and 3 down the side", [cylinder("b", 20, 20), ch([10, 0, 20], 1, 3, top(20))], 2000 * Math.PI - ring(10 - 1 / 3, 1, 1.5), 0.02],
  ["a hole's edge, 1 across the top and 2 down the hole", [box("b", 40, 40, 10), cylinder("h", 10, 30, { at: [0, 0, -5], op: "cut", targets: ["b"] }), ch([5, 0, 10], 1, 2, top(10))], 16000 - 250 * Math.PI - ring(5 + 1 / 3, 1, 1), 0.02],
  ["round a boss's foot (an inside corner), 1 across the plate and 2 up the boss", [box("b", 40, 40, 5), cylinder("k", 10, 10, { at: [0, 0, 5], op: "join", targets: ["b"] }), ch([5, 0, 5], 1, 2, { p: [15, 0, 5], n: [0, 0, 1] })], 8000 + 250 * Math.PI + ring(5 + 1 / 3, 1, 1), 0.02],
  ["one edge of a rounded block's top: the whole outline (OpenCascade's 35 488.776)", [...rounded, ch([0, -20, 15], 1, 2, top(15))], 35488.776, 0.03],
  ["a dome's rim, 1 across the flat and 2 up the ball (OpenCascade's 2 030.211)", [sphere, box("k", 40, 40, 20, { at: [0, 0, -10], op: "cut", targets: ["b"] }), ch([10, 0, 10], 1, 2, { p: [0, 0, 10], n: [0, 0, -1] })], 2030.211, 0.02],
  ["a flat on a cylinder, its straight edge (OpenCascade's 5 035.245)", [cylinder("b", 20, 20), box("k", 20, 40, 30, { at: [15, 0, -5], op: "cut", targets: ["b"] }), ch([5, Math.sqrt(75), 10], 1, 2, { p: [5, 0, 10], n: [1, 0, 0] })], 5035.245, 0.02],
  ["a cylinder cut on a slant: the faces meet at a changing angle (OpenCascade's 4 651.383)", [cylinder("b", 20, 20), slab(tilted, "cut"), ch([0, 10, 15], 1, 2, { p: [0, 0, 15], n: tilted.normal })], 4651.383, 0.03],
  ["where two pipes meet, an inside corner all round (OpenCascade's 13 778.630)", [cylinder("b", 20, 40, { at: [0, 0, -20] }), { ...cylinder("k", 12, 20), plane: sideways, op: "join", targets: ["b"] }, ch([Math.sqrt(91), 3, Math.sqrt(27)], 1, 1.5, { p: [15, 0, 0], n: [1, 0, 0] })], 13778.630, 0.03],
];
for (const [what, feats, want, tol] of cases) {
  const t = await build(feats);
  const s = t.shape("b");
  if (!s || t.problems.length) { check(`chamfer, ${what}`, false, t.problems.join("; ")); continue; }
  const v = await exact(s);
  check(`chamfer, ${what}`, s.isValid() && Math.abs(v - want) <= tol, `${v} vs ${want}`);
}

// round the top of an extruded closed spline: the same triangle carried all round a curve that lies flat — Pappus on
// the outline's length (OpenCascade's own comes out 3.5% short of it, so it's held to the exact answer on WASMLib only)
{
  const blob = [{ id: "sk", name: "sk", type: "sketch", plane: XY, points: [[0, 0], [12, -4], [22, 2], [18, 12], [6, 11]].map(([x, y], i) => ({ id: "p" + i, x, y })), entities: [{ id: "sp", kind: "spline", pts: ["p0", "p1", "p2", "p3", "p4"], closed: true }], constraints: [] },
    { id: "b", name: "b", type: "extrude", profile: { sketch: "sk", seeds: [[11, 4]] }, mode: "one", distance: "10", distance2: "0", taper: "0", op: "new", targets: [] }];
  const base = await build(blob);
  const b0 = base.shape("b")!, outline = b0.edges.filter((e) => Math.abs(e.pointAt(0.5)[2] - 10) < 1e-6);
  const perimeter = outline.reduce((a, e) => a + e.length, 0), at = outline[2].pointAt(0.5);
  const t = await build([...blob, ch(at, 1, 2, { p: [11, 4, 10], n: [0, 0, 1] })]);
  const s = t.shape("b");
  const want = (await exact(b0)) - 1 * (perimeter - (2 * Math.PI) / 3);   // a 1 × 2 triangle, its middle a third in
  const v = s && !t.problems.length ? await exact(s) : NaN;
  check("chamfer round an extruded spline: builds, the whole outline", !t.problems.length && !!s && s.isValid() && v < (await exact(b0)) - 50, `${t.problems.join("; ")} ${v}`);
  if (K.name === "wasmlib") check("chamfer round an extruded spline: exactly the triangle carried round", Math.abs(v - want) < 0.05, `${v} vs ${want}`);
}
// two that meet beside an older one: every face flat, so the volume is that of the planes' own shape. The kernel left the last
// quarter of a millimetre of one edge standing in the corner, turned inside out, and now and then the whole part with it (-8 729 mm³)
{
  const two = (id: string, distance: number, ...p: number[][]) => ({ id, name: id, type: "chamfer", edges: p.map((q) => ({ body: "b", p: q })), distance: String(distance) });
  const old = [box("b", 30.5, 25, 11.5, { at: [-2, 0, 0] }), two("a", 0.75, [-2, -12.5, 11.5], [-2, 12.5, 11.5])], t = await build([...old, two("c", 1, [-2, 12.5, 10.75], [13.25, 0, 11.5])]), s = t.shape("b"), v = s ? await exact(s) : NaN;
  check("two bevels that meet beside an older one", !t.problems.length && !!s && s.isValid() && Math.abs(v - (8751.59375 - 22.778508)) < 1e-3, `${t.problems.join("; ")} ${v}`);
}
