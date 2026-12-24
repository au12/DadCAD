// @wasmlib
// Corners that came out wrong, or not at all, until v0.28: a round bigger than the corner it goes round (one corner of a box
// unlike the other three), a bevel that lies parallel to a slanted side, half the rim of a hole on a part read from a mesh
// (its edges lie a hair off its faces), a shell round a pocket that narrows, and what the sides of a loft are.
import { build, check, K, box, polySketch, cylinder } from "./lib";

const blend = (id: string, type: string, size: number, ...p: number[][]) => ({ id, name: id, type, edges: p.map((q) => ({ body: "b", p: q })), radius: String(size), distance: String(size) });
const angle = (a: number[], b: number[]) => (Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])) * 180) / Math.PI;

if (K.name === "wasmlib") {
  console.log("a round bigger than the corner it goes round");
  const W = 40, D = 30, H = 20, upright = [[20, 15, 10], [-20, 15, 10], [20, -15, 10], [-20, -15, 10]];
  for (const [R, r] of [[3, 5], [1, 2], [5, 6]]) {
    const t = await build([box("b", W, D, H), blend("f", "fillet", R, ...upright), blend("g", "fillet", r, [0, 15, H])]), s = t.shape("b")!, corners = s.faces.filter((f) => f.geomType === "BSPLINE_SURFACE" && Math.abs(f.center[0]) > W / 2 - 3 * r && Math.abs(f.center[1]) > D / 2 - 3 * r && f.edges.length === 3);
    const areas = corners.map((f) => f.area());
    check(`R${R} corners, ${r} mm round the top: the four are alike`, corners.length === 4 && Math.max(...areas) - Math.min(...areas) < 1e-3, `${corners.length}: ${areas.map((a) => a.toFixed(4)).join(" ")} ${t.problems.join("; ")}`);
    // (smooth along each edge, but for the last tenth, where the corner comes to a point)
    let worst = 0;
    for (const f of corners) for (const e of f.edges) { const o = s.faces.find((g) => !g.isSame(f) && g.edges.some((x) => x.isSame(e)))!; for (const x of [0.15, 0.3, 0.5, 0.7, 0.85]) { const p = e.pointAt(x); worst = Math.max(worst, angle(f.normalAt(p), o.normalAt(p))); } }
    check(`R${R} corners, ${r} mm: and run on smoothly`, corners.length === 4 && worst < 0.3, `${worst.toFixed(3)}° at the worst`);
  }
}
console.log("a bevel parallel to a slanted side");
{
  // a box with one upright corner cut off at 45°: a 45° bevel on the corner across from it lies parallel to the cut, and was taken for something gone wrong
  const base = [polySketch("k", [[0, 0], [40, 0], [40, 20], [30, 30], [0, 30]]), { id: "b", name: "b", type: "extrude", profile: { sketch: "k", seeds: [[10, 10]] }, mode: "one", distance: "10", distance2: "0", taper: "0", op: "new", targets: [] }], a = (await build(base)).volume("b");
  for (const [name, at, want] of [["the corner across from it", [[0, 0, 5]], 20], ["every upright edge", [[0, 0, 5], [40, 0, 5], [40, 20, 5], [30, 30, 5], [0, 30, 5]], 60 + 40 * Math.SQRT1_2], ["the corner across from it and the edge under the cut", [[0, 0, 5], [35, 25, 0]], null]] as [string, number[][], number | null][]) {
    const t = await build([...base, blend("c", "chamfer", 2, ...at)]); check(name, !t.problems.length && (want == null ? t.volume("b") < a - 20 : Math.abs(a - t.volume("b") - want) < 1e-6), `${(a - t.volume("b")).toFixed(6)} for ${want} ${t.problems.join("; ")}`);
  }
}
const up = (x: number, y: number, z: number) => ({ origin: [x, y, z], normal: [0, 0, 1], xDir: [1, 0, 0] }), sq = (id: string, w: number, d: number, pl: any) => polySketch(id, [[-w, -d], [w, -d], [w, d], [-w, d]], pl);
const loft = (id: string, a: string, b: string, o: any = {}) => ({ id, name: id, type: "loft", sections: [a, b], ruled: true, op: "new", targets: [], ...o });
{
  // and the same with a corner sliced off square to its diagonal: bevel the three edges of the corner across from it, and the facet they meet in lies parallel to the slice
  const n = 1 / Math.sqrt(3), d = Math.SQRT1_2, base = [box("b", 40, 30, 20), polySketch("k", [[-60, -60], [60, -60], [60, 60], [-60, 60]], { origin: [14, 9, 14], normal: [n, n, n], xDir: [d, -d, 0] }), { id: "e", name: "e", type: "extrude", profile: { sketch: "k", seeds: [[0, 0]] }, mode: "one", distance: "100", distance2: "0", taper: "0", op: "cut", targets: ["b"] }], a = (await build(base)).volume("b");
  for (const c of [1, 2]) { const t = await build([...base, blend("c", "chamfer", c, [-20, -15, 10], [-20, 0, 0], [0, -15, 0])]), want = 45 * c * c - (2 / 3) * c ** 3; check(`a corner's facet, ${c} mm`, !t.problems.length && Math.abs(a - t.volume("b") - want) < 1e-6, `${(a - t.volume("b")).toFixed(6)} for ${want.toFixed(6)} ${t.problems.join("; ")}`); }
}
console.log("a shell round a pocket that narrows");
for (const size of [1, 0.1]) {
  // a rod with a pocket in its underside that's wider inside than at its mouth: 3 mm² of the wall round it was missing, one size in three, without a word
  const z = (l: number) => l * size, base = [cylinder("b", z(25), z(25)), sq("k", z(5), z(3.5), up(z(-1.5), z(0.5), 0)), sq("l", z(8.5), z(7.5), up(z(-1.5), z(0.5), z(10))), loft("p", "k", "l", { op: "cut", targets: ["b"] })];
  const t = await build([...base, { id: "s", name: "s", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, z(25)] }], thickness: String(z(1)) }]), v = t.volume("b") / size ** 3;
  check(`Ø${z(25)} mm, a wall of ${z(1)}`, !t.problems.length && Math.abs(v - 3049.4608) < 0.02, `${v.toFixed(4)} for 3049.4608, ${t.shape("b")?.faces.length} faces ${t.problems.join("; ")}`);
}
console.log("the sides of a loft");
{
  const t = await build([sq("k", 5, 3.5, up(0, 0, 0)), sq("l", 8.5, 7.5, up(0, 0, 25)), loft("b", "k", "l")]), f = t.shape("b")!.faces.map((x) => x.geomType), want = (25 / 3) * (4 * 5 * 3.5 + 4 * 8.5 * 7.5 + 4 * ((5 * 7.5 + 8.5 * 3.5) / 2));
  check("between two rectangles they're flat, and it holds what it should", f.length === 6 && f.every((x) => x === "PLANE") && Math.abs(t.volume("b") - want) < 1e-5, `${f.join(" ")} ${t.volume("b").toFixed(6)} for ${want.toFixed(6)}`);
}
{
  const ring = (id: string, r: number, pl: any) => ({ id, name: id, type: "sketch", plane: pl, points: [{ id: `${id}c`, x: 0, y: 0 }], entities: [{ id: `${id}e`, kind: "circle", c: `${id}c`, r }], constraints: [] });
  const t = await build([ring("k", 5, up(0, 0, 0)), ring("l", 3, up(0, 0, 10)), loft("b", "k", "l")]), f = t.shape("b")!.faces.map((x) => x.geomType), want = ((Math.PI * 10) / 3) * (25 + 15 + 9);
  check("between two circles it's a cone", f.filter((x) => x === "CONE").length >= 1 && !f.includes("BSPLINE_SURFACE" as any) && Math.abs(t.volume("b") - want) < 1e-4, `${f.join(" ")} ${t.volume("b").toFixed(6)} for ${want.toFixed(6)}`);
}
