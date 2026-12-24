// Draft: side walls leaned to an angle about the part's base or its top. Every part here is held to its exact size, worked
// out from its cross-section at each height, and to having no surface it shouldn't.
import { box, build, check, cylinder, K, near, polySketch } from "./lib";
import type { Shape } from "../src/kernel/geom";

const at = (z: number): any => ({ origin: [0, 0, z], normal: [0, 0, 1], xDir: [1, 0, 0] });
/** the sum of a cross-section's area over a height (exact for the flat ones, to eight figures for the rest) */
function over(area: (z: number) => number, z0: number, z1: number, n = 400): number { let s = 0; const h = (z1 - z0) / n; for (let i = 0; i < n; i++) s += (area(z0 + i * h) + 4 * area(z0 + (i + 0.5) * h) + area(z0 + (i + 1) * h)) * (h / 6); return s; }
const T = (deg: number) => Math.tan((deg * Math.PI) / 180);
/** an outline pushed up from a plate, or into one, or on its own */
const pushed = (sk: any, z: number, h: number, op: "join" | "cut" | "new") => [sk, { id: op === "new" ? "b" : "e", name: "e", type: "extrude", profile: { sketch: sk.id, seeds: "all" }, mode: "one", distance: String(h), flip: op === "cut", op, targets: ["b"], draft: "0" }];
const draft = (points: number[][], angle: number, o: any = {}) => ({ id: "d", name: "d", type: "draft", faces: points.map((p) => ({ body: "b", p })), angle: String(angle), pull: "Z", flip: false, neutral: "base", ...o });
const hexagon = (r: number) => Array.from({ length: 6 }, (_, i) => [r * Math.cos((i * Math.PI) / 3), r * Math.sin((i * Math.PI) / 3)]);
const sound = (s: Shape | undefined) => !!s && s.isValid() && !s.hasOpenShell() && s.solids().length === 1;
async function gives(name: string, features: any[], exact: number, faces?: number, tol = 1e-6) {
  const { problems, shape, volume } = await build(features), s = shape("b");
  check(name, !problems.length && sound(s) && near(volume("b"), exact, tol) && (faces === undefined || s!.faces.length === faces), `${problems.join("; ")} ${volume("b").toFixed(4)} for ${exact.toFixed(4)}, ${s?.faces.length} faces`);
}

console.log("a block on a plate");
{
  const plate = [box("b", 60, 20, 5), box("c", 12, 12, 12, { op: "join", targets: ["b"], at: [-18, 0, 5] })], sides = [[-12, 0, 12], [-24, 0, 12], [-18, 6, 12], [-18, -6, 12]];
  for (const a of [1, 3, 8, -3]) for (const k of [1, 2, 4]) for (const neutral of ["base", "top"]) {
    const d = (z: number) => (z - (neutral === "top" ? 17 : 0)) * T(a), area = (z: number) => (k === 1 ? (12 - d(z)) * 12 : k === 2 ? (12 - 2 * d(z)) * 12 : (12 - 2 * d(z)) ** 2);
    await gives(`${k} of its sides at ${a}°, keeping its size at the ${neutral}`, [...plate, draft(sides.slice(0, k), a, { neutral })], 6000 + over(area, 5, 17), 11);
  }
}
console.log("other outlines");
{
  const plate = box("b", 60, 50, 20), low = box("b", 60, 50, 5);
  // a hexagon's sides are its middle distance m off: 2√3 m² (a pocket's grow going up, a boss' shrink)
  const m = 9 * Math.cos(Math.PI / 6), hex = (x: number) => 2 * Math.sqrt(3) * x * x, mids = (z: number) => Array.from({ length: 6 }, (_, i) => { const t = ((i + 0.5) * Math.PI) / 3; return [m * Math.cos(t), m * Math.sin(t), z]; });
  await gives("a hexagonal pocket opens up at 2°", [plate, ...pushed(polySketch("k", hexagon(9), at(20)), 20, 9, "cut"), draft(mids(15), 2)], 60000 - over((z) => hex(m + z * T(2)), 11, 20), 13);
  await gives("and closes up at −2°", [plate, ...pushed(polySketch("k", hexagon(9), at(20)), 20, 9, "cut"), draft(mids(15), -2)], 60000 - over((z) => hex(m - z * T(2)), 11, 20), 13);
  await gives("a hexagonal boss, half its sides at 5°", [low, ...pushed(polySketch("k", hexagon(9), at(5)), 5, 9, "join"), draft([0, 2, 4].map((i) => mids(9)[i]), 5)],
    15000 + over((z) => { const d = z * T(5), s = 9, a = m; /* a triangle's three strips off */ return hex(a) - 3 * (d * s + (d * d) / Math.sqrt(3)); }, 5, 14));
  // an L: outside corners, and an inside one that opens in two directions at once
  const L = [[-10, -10], [10, -10], [10, -4], [-4, -4], [-4, 10], [-10, 10]], mid = L.map((p, i) => { const q = L[(i + 1) % 6]; return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 9]; });
  await gives("an L, every side at 4°", [low, ...pushed(polySketch("k", L, at(5)), 5, 9, "join"), draft(mid, 4)], 15000 + over((z) => { const d = z * T(4), t = 6 - 2 * d; return 2 * t * (20 - 2 * d) - t * t; }, 5, 14), 13);
  await gives("the same cut into a plate", [plate, ...pushed(polySketch("k", L, at(20)), 20, 9, "cut"), draft(mid.map(([x, y]) => [x, y, 15]), 4)], 60000 - over((z) => { const d = z * T(4), t = 6 + 2 * d; return 2 * t * (20 + 2 * d) - t * t; }, 11, 20), 13);
}
console.log("round walls and rounded corners");
{
  const low = box("b", 60, 50, 5), high = box("b", 60, 50, 20), cone = (r0: number, r1: number, h: number) => (Math.PI * h * (r0 * r0 + r0 * r1 + r1 * r1)) / 3;
  await gives("a round boss", [low, cylinder("c", 16, 7, { op: "join", targets: ["b"], at: [0, 0, 5] }), draft([[8, 0, 9]], 8)], 15000 + cone(8 - 5 * T(8), 8 - 12 * T(8), 7), 8);
  await gives("a round hole, about its top", [high, cylinder("c", 12, 14, { op: "cut", targets: ["b"], at: [0, 0, 6] }), draft([[6, 0, 12]], 12, { neutral: "top" })], 60000 - cone(6 - 14 * T(12), 6, 14), 8);
  // four walls and the rounds between them: one side picked, and the rest go with it
  const block = [low, box("c", 14, 18, 9, { op: "join", targets: ["b"], at: [0, 0, 5] })], t = await build(block), edges = t.shape("b")!.edges.filter((e) => Math.abs(e.tangentAt(0.5)[2]) > 0.99 && Math.abs(e.pointAt(0.5)[0]) < 8).map((e) => ({ body: "b", p: e.pointAt(0.5) }));
  const rounded = [...block, { id: "f", name: "f", type: "fillet", edges, radius: "3" }];
  await gives("rounded corners lean with the walls between them, from one tap", [...rounded, draft([[7, 0, 9]], 5)], 15000 + over((z) => { const d = z * T(5); return (14 - 2 * d) * (18 - 2 * d) - (4 - Math.PI) * (3 - d) ** 2; }, 5, 14), 15);
  // a rod with a flat on it: a flat wall and a round one that meet at a sharp edge
  const D = { id: "k", name: "k", type: "sketch", plane: at(5), points: [{ id: "a", x: 4, y: -Math.sqrt(48) }, { id: "c", x: 4, y: Math.sqrt(48) }, { id: "m", x: 0, y: 0 }], entities: [{ id: "k1", kind: "arc", c: "m", s: "c", e: "a", r: 8 }, { id: "k2", kind: "line", p1: "a", p2: "c" }], constraints: [], dimensions: [] };
  const cut = (r: number, x: number) => { const h = Math.acos(x / r); return Math.PI * r * r - (r * r * h - x * Math.sqrt(r * r - x * x)); };
  await gives("a rod with a flat, both walls", [low, ...pushed(D, 5, 9, "join"), draft([[4, 0, 9], [-8, 0, 9]], 4)], 15000 + over((z) => cut(8 - z * T(4), 4 - z * T(4)), 5, 14));
  await gives("a rod with a flat, outwards", [low, ...pushed(D, 5, 9, "join"), draft([[4, 0, 9], [-8, 0, 9]], -4)], 15000 + over((z) => cut(8 + z * T(4), 4 + z * T(4)), 5, 14));
}
console.log("tops and rims that aren't level");
{
  const low = box("b", 60, 50, 5), high = box("b", 60, 50, 20);
  const rim = async (fs: any[], z: number) => (await build(fs)).shape("b")!.edges.filter((e) => [0.3, 0.7].every((t) => Math.abs(e.pointAt(t)[2] - z) < 1e-6) && Math.hypot(e.pointAt(0.5)[0], e.pointAt(0.5)[1]) < 14).map((e) => ({ body: "b", p: e.pointAt(0.5) }));
  // a bevelled top: above the bevel's foot the section is the bevel's or the wall's, whichever is further in
  const block = [low, box("c", 16, 16, 9, { op: "join", targets: ["b"], at: [0, 0, 5] })], bevel = { id: "h", name: "h", type: "chamfer", edges: await rim(block, 14), distance: "2" }, four = [[8, 0, 8], [-8, 0, 8], [0, 8, 8], [0, -8, 8]];
  for (const a of [3, -6]) await gives(`a bevelled block at ${a}°`, [...block, bevel, draft(four, a)], 15000 + over((z) => (2 * Math.min(8 - z * T(a), z > 6 ? 8 + (12 - z) : 99)) ** 2, 5, 14, 36000), 15, 2e-6);
  const pocket = [high, box("c", 16, 16, 9, { op: "cut", targets: ["b"], at: [0, 0, 11] })], edge = { id: "h", name: "h", type: "chamfer", edges: await rim(pocket, 20), distance: "2" };
  for (const a of [3, -3]) await gives(`a pocket with a bevelled rim at ${a}°`, [...pocket, edge, draft(four.map(([x, y]) => [x, y, 14]), a)], 60000 - over((z) => (2 * Math.max(8 + z * T(a), 8 + (z - 18))) ** 2, 11, 20, 36000), 15, 2e-6);
  // a slanting top (0.2 up for each mm along X), its walls leaning out
  const slant = [...block, polySketch("s", [[-40, 5], [40, 21], [40, 60], [-40, 60]], { origin: [0, 40, 0], normal: [0, -1, 0], xDir: [1, 0, 0] }), { id: "sc", name: "sc", type: "extrude", profile: { sketch: "s", seeds: "all" }, mode: "one", distance: "80", flip: false, op: "cut", targets: ["b"], draft: "0" }];
  const top = (x: number) => Math.min(14, 13 + 0.2 * x);
  await gives("a slanting top, its walls leaning out", [...slant, draft(four, -5)], 15000 + over((z) => { const h = 8 + z * T(5), x0 = Math.max(-h, (z - 13) / 0.2); return top(h) < z ? 0 : (h - x0) * 2 * h; }, 5, 14, 36000), undefined, 2e-6);
  // a pin hole right through two of its walls
  await gives("a pin hole through two walls", [...block, { ...cylinder("p", 3, 60, { op: "cut", targets: ["b"] }), plane: { origin: [0, -30, 9.5], normal: [0, 1, 0], xDir: [1, 0, 0] } }, draft(four, 4)],
    15000 + over((z) => { const s = 16 - 2 * z * T(4), w = 1.5 * 1.5 - (z - 9.5) ** 2; return s * s - (w > 0 ? 2 * Math.sqrt(w) * s : 0); }, 5, 14, 90000), 12, 2e-6);
}
console.log("what it won't do, it says");
{
  const block = box("b", 20, 20, 10), says = async (fs: any[], what: RegExp) => { const { problems, volume } = await build(fs); return { ok: what.test(problems.join()), problems, volume: volume("b") }; };
  const round = { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [10, 0, 10] }], radius: "2" }, a = await says([block, round, draft([[10, 0, 4]], 3)], /before the edge is rounded/); check("a wall that runs into a rounded top: draft it first", a.ok, a.problems.join());
  const corner = { id: "f", name: "f", type: "fillet", edges: [[10, 10], [10, -10], [-10, 10], [-10, -10]].map(([x, y]) => ({ body: "b", p: [x, y, 5] })), radius: "1" }, b = await says([block, corner, draft([[10, 0, 4]], 12)], /round corner.*comes to a point/i); check("a rounded corner used up on the way", b.ok, b.problems.join());
  const c = await says([block, draft([[0, 0, 10]], 3)], /square to the pull/); check("the top itself isn't a wall", c.ok && Math.abs(c.volume - 4000) < 1e-6, c.problems.join());
}
