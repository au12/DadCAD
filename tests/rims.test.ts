// @wasmlib
// Rounds and bevels where they meet one another, or run out beside something that's staying: a pocket's rim, a boss' top, the
// foot of a step, an arm that's just as wide as its hub. Each is held to its exact size, from the part's cross-section at every
// height, and to having no more faces than it should.
import { box, build, check, cylinder, near, polySketch } from "./lib";
import type { Shape } from "../src/kernel/geom";

const at = (z: number): any => ({ origin: [0, 0, z], normal: [0, 0, 1], xDir: [1, 0, 0] });
/** how far in (or out) the new face is, `s` down from the top of a round or bevel `r` high */
const inset = (kind: string, r: number) => (s: number) => (kind === "chamfer" ? r - s : r - Math.sqrt(Math.max(0, r * r - (r - s) ** 2)));
/** ∫ f(inset(s)) ds from 0 to r (with s = r·t² so the round's steep start is followed) */
const through = (kind: string, r: number, f: (e: number) => number, n = 2000) => { const e = inset(kind, r), g = (t: number) => f(e(r * t * t)) * 2 * r * t; let s = 0; for (let i = 0; i < n; i++) s += (g(i / n) + 4 * g((i + 0.5) / n) + g((i + 1) / n)) / (6 * n); return s; };
const sound = (s: Shape | undefined) => !!s && s.isValid() && !s.hasOpenShell() && s.solids().length === 1;
const blend = (kind: string, edges: number[][], size: number) => ({ id: "x", name: "x", type: kind, edges: edges.map((p) => ({ body: "b", p })), [kind === "chamfer" ? "distance" : "radius"]: String(size) });
async function gives(name: string, features: any[], exact: number, faces?: number, tol = 1e-6) {
  const { problems, shape, volume } = await build(features), s = shape("b");
  check(name, !problems.length && sound(s) && near(volume("b"), exact, tol) && (faces === undefined || s!.faces.length === faces), `${problems.join("; ")} ${volume("b").toFixed(4)} for ${exact.toFixed(4)}, ${s?.faces.length} faces`);
  return s;
}

const regular = (n: number, r: number) => Array.from({ length: n }, (_, i) => [r * Math.cos((i * 2 * Math.PI) / n), r * Math.sin((i * 2 * Math.PI) / n)]);
const outlines: Record<string, number[][]> = { square: [[-8, -8], [8, -8], [8, 8], [-8, 8]], triangle: regular(3, 9), hexagon: regular(6, 9), L: [[-10, -10], [10, -10], [10, -4], [-4, -4], [-4, 10], [-10, 10]], arrowhead: [[-9, -9], [0, -3], [9, -9], [0, 10]] };
/** an outline's size moved out by `e` (in, below nought), its sides running on until they meet */
const grown = (p: number[][]) => {
  const n = p.length, side = p.map((a, i) => { const b = p[(i + 1) % n]; return [b[0] - a[0], b[1] - a[1]]; }), area = p.reduce((s, a, i) => { const b = p[(i + 1) % n]; return s + (a[0] * b[1] - b[0] * a[1]) / 2; }, 0), round = side.reduce((s, v) => s + Math.hypot(v[0], v[1]), 0);
  const k = side.reduce((s, v, i) => { const u = side[(i + n - 1) % n]; return s + Math.tan(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]) / 2); }, 0); return (e: number) => area + round * e + k * e * e;
};
console.log("all round a rim, the sides meet in a mitre (inside corners too)");
for (const [name, p] of Object.entries(outlines)) for (const kind of ["chamfer", "fillet"]) {
  const mids = (z: number) => p.map((a, i) => { const b = p[(i + 1) % p.length]; return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, z]; }), A = grown(p), n = p.length;
  const push = (z: number, op: string) => [polySketch("k", p, at(z)), { id: "e", name: "e", type: "extrude", profile: { sketch: "k", seeds: "all" }, mode: "one", distance: "9", flip: op === "cut", op, targets: ["b"], draft: "0" }];
  await gives(`a ${name} pocket's rim, ${kind}`, [box("b", 60, 50, 20), ...push(20, "cut"), blend(kind, mids(20), 1)], 60000 - 9 * A(0) - through(kind, 1, (e) => A(e) - A(0)), 7 + 2 * n);
  await gives(`a ${name} boss' top, ${kind}`, [box("b", 60, 50, 5), ...push(5, "join"), blend(kind, mids(14), 1)], 15000 + 9 * A(0) + through(kind, 1, (e) => A(-e) - A(0)), 7 + 2 * n);
}
{
  const step = [box("b", 40, 40, 5), box("c", 14, 14, 15, { op: "join", targets: ["b"], at: [0, 0, 5] })];
  for (const kind of ["chamfer", "fillet"]) for (const r of [1, 3]) await gives(`the foot of a block, two sides that meet, ${kind} ${r}`, [...step, blend(kind, [[7, 0, 5], [0, 7, 5]], r)], 8000 + 2940 + through(kind, r, (e) => 28 * e + e * e), 13);
}

console.log("a bevel round a circle is a cone, exactly");
{
  const s = await gives("a rod's end", [cylinder("b", 20, 12), blend("chamfer", [[10, 0, 12]], 1)], Math.PI * (1100 + (100 + 90 + 81) / 3), 4, 1e-10);
  const f = s?.faces.find((g) => Math.abs(g.center[2] - 11.5) < 0.1); check("and says so", f?.geomType === "CONE", f?.geomType);
  await gives("a hole's mouth", [box("b", 40, 40, 10), cylinder("h", 6, 30, { at: [0, 0, -5], op: "cut", targets: ["b"] }), blend("chamfer", [[3, 0, 10]], 1.5)], 16000 - Math.PI * (9 * 8.5 + (1.5 * (9 + 13.5 + 20.25)) / 3), 8, 1e-10);
}

console.log("beside a hub that's staying");
{
  /** the part of a circle past a line `x` from its middle */
  const past = (r: number, x: number) => r * r * Math.acos(x / r) - x * Math.sqrt(r * r - x * x);
  // an arm as wide as the hub it runs off, 40 long to a round end: its top runs out to nothing where its sides meet the hub
  const arm = { id: "k", name: "k", type: "sketch", plane: at(0), points: [{ id: "a", x: 0, y: 10 }, { id: "c", x: 40, y: 10 }, { id: "d", x: 40, y: -10 }, { id: "e", x: 0, y: -10 }, { id: "m", x: 40, y: 0 }],
    entities: [{ id: "k1", kind: "line", p1: "a", p2: "c" }, { id: "k2", kind: "arc", c: "m", s: "d", e: "c", r: 10 }, { id: "k3", kind: "line", p1: "d", p2: "e" }, { id: "k4", kind: "line", p1: "e", p2: "a" }], constraints: [], dimensions: [] };
  const lever = [cylinder("b", 20, 15), arm, { id: "l", name: "l", type: "extrude", profile: { sketch: "k", seeds: "all" }, mode: "one", distance: "6", flip: false, op: "join", targets: ["b"], draft: "0" }];
  // the arm at `e` in, and what of the hub stands past it
  const section = (e: number) => { const h = 10 - e; return 40 * 2 * h + (Math.PI * h * h) / 2 + Math.PI * 50 + 2 * (past(10, h) / 2); };
  for (const kind of ["chamfer", "fillet"]) for (const r of [0.3, 1, 2]) await gives(`a lever's arm, as wide as its hub, ${kind} ${r}`, [...lever, blend(kind, [[20, 10, 6], [50, 0, 6], [20, -10, 6]], r)], Math.PI * 100 * 9 + section(0) * (6 - r) + through(kind, r, section), 10);
  // a bar with a hub in its middle, just as wide
  const bar = [box("b", 60, 22, 4), cylinder("h", 22, 12, { op: "join", targets: ["b"] })], across = (e: number) => 60 * (22 - 2 * e) + 2 * past(11, 11 - e);
  for (const kind of ["chamfer", "fillet"]) for (const r of [0.5, 2]) await gives(`a bar's long edges, its hub as wide as it, ${kind} ${r}`, [...bar, blend(kind, [[-20, 11, 4], [20, 11, 4], [-20, -11, 4], [20, -11, 4]], r)], Math.PI * 121 * 8 + across(0) * (4 - r) + through(kind, r, across), undefined, 1e-5);
}

console.log("a wall whose edges stand out at one end and are inside corners at the other");
{
  // a window's wall picked: its two rims are rounded and its two upright corners filled, and nothing else: the rims don't go on along the walls either side, that nobody
  // picked. (While this was being put right they did, 4 mm of each at one size and none at another.) What a ball leaves that rolls up a corner and on round the rim's
  // round as far as the top, worked out: 0.047072 R³ more than the corner's round straight up, and the same at every size
  for (const [H, R] of [[5, 2], [9, 2.5], [9, 1], [9, 0.5]]) {
    const A = (1 - Math.PI / 4) * R * R, base = [box("b", 40, 30, H), box("p", 6, 7, H + 10, { op: "cut", targets: ["b"], at: [9.5, 2, -5] })], want = H * (1200 - 42) + 2 * A * H - 2 * A * 7 + 4 * 0.047072 * R ** 3;
    const s = await gives(`a window ${H} deep, ${R} mm`, [...base, { id: "x", name: "x", type: "fillet", edges: [], faces: [{ body: "b", p: [6.5, 1.5, H / 2 - 0.2] }], bodies: [], pickMode: "faces", radius: String(R) }], want, 18, 1e-6);
    check("no step in it", !!s && s.faces.filter((f) => f.geomType === "PLANE").length === 10);
  }
}
