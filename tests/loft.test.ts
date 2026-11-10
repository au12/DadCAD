// Lofts: sections matched up before they're skinned, as OpenCascade's ThruSections does — corner to corner when every
// section has as many, otherwise cut along rays from each section's centre through every section's corners — so a
// rectangle lofted to a circle comes out straight, not twisted (WASMLib skinned each loop from wherever it started,
// v0.17.4 and before). Checked by how far out the side reaches at a height, all the way round: mirror images either
// side, and the same as OpenCascade's.
import { build, check, K, near, polySketch, withOcct } from "./lib";

const pl = (z: number, normal = [0, 0, 1]) => ({ origin: [0, 0, z], xDir: [1, 0, 0], normal });
const circ = (id: string, r: number, plane: any, cx = 0, cy = 0) => ({ id, name: id, type: "sketch", plane, points: [{ id: id + "c", x: cx, y: cy }], entities: [{ id: id + "e", kind: "circle", c: id + "c", r }], constraints: [] });
const ngon = (n: number, r: number, rot = 0) => Array.from({ length: n }, (_, i) => [r * Math.cos(rot + 2 * Math.PI * i / n), r * Math.sin(rot + 2 * Math.PI * i / n)]);
const loft = (secs: string[], ruled = false) => ({ id: "lo", name: "lo", type: "loft", sections: secs, ruled, op: "new", targets: [] });
const rect = polySketch("a", [[-10, -7], [10, -7], [10, 7], [-10, 7]]);
function rrect(id: string, w: number, h: number, r: number, plane: any) {
  const x = w / 2, y = h / 2, P: any[] = [], E: any[] = [];
  const pt = (n: string, px: number, py: number) => P.push({ id: id + n, x: px, y: py });
  pt("a", -x + r, -y); pt("b", x - r, -y); pt("c", x, -y + r); pt("d", x, y - r); pt("e", x - r, y); pt("f", -x + r, y); pt("g", -x, y - r); pt("h", -x, -y + r);
  pt("1", x - r, -y + r); pt("2", x - r, y - r); pt("3", -x + r, y - r); pt("4", -x + r, -y + r);
  const L = (n: string, a: string, b: string) => E.push({ id: id + n, kind: "line", p1: id + a, p2: id + b });
  const A = (n: string, c: string, s: string, e: string) => E.push({ id: id + n, kind: "arc", c: id + c, s: id + s, e: id + e, r });
  L("L1", "a", "b"); A("A1", "1", "b", "c"); L("L2", "c", "d"); A("A2", "2", "d", "e"); L("L3", "e", "f"); A("A3", "3", "f", "g"); L("L4", "g", "h"); A("A4", "4", "h", "a");
  return { id, name: id, type: "sketch", plane, points: P, entities: E, constraints: [] };
}
/** how far out the side reaches at height z, every 30° */
const reach = (s: any, z: number) => Array.from({ length: 12 }, (_, d) => {
  const th = d * Math.PI / 6, h = K.segmentHits(s, [0, 0, z], [80 * Math.cos(th), 80 * Math.sin(th), z]);
  return h.length ? Math.hypot(h[h.length - 1][0], h[h.length - 1][1]) : NaN;
});
/** the reach at θ and at its mirror image across the x axis and the y axis */
const mirrored = (r: number[], tol: number) => r.every((x, d) => Math.abs(x - r[(12 - d) % 12]) < tol && Math.abs(x - r[(18 - d) % 12]) < tol);

const cases: [string, any[], number, number, boolean][] = [
  // what, features, height to look at, volume tolerance against OpenCascade, mirror-symmetric
  ["a rectangle to a circle", [rect, circ("b", 5, pl(10)), loft(["a", "b"])], 5, 1e-3, true],
  ["a rectangle to a circle, ruled", [rect, circ("b", 5, pl(10)), loft(["a", "b"], true)], 5, 1e-3, true],
  ["a rectangle to a circle sketched face down", [rect, circ("b", 5, pl(10, [0, 0, -1])), loft(["a", "b"])], 5, 1e-3, true],
  ["a square to a square turned 30° (corner to corner)", [polySketch("a", ngon(4, 10, Math.PI / 4)), polySketch("b", ngon(4, 8, Math.PI / 4 + Math.PI / 6), pl(10)), loft(["a", "b"])], 5, 1e-3, false],
  ["a square to a hexagon", [polySketch("a", ngon(4, 10, Math.PI / 4)), polySketch("b", ngon(6, 8), pl(10)), loft(["a", "b"])], 5, 1e-3, true],
  ["a rounded rectangle to a circle", [rrect("a", 30, 16, 4, pl(0)), circ("b", 6, pl(12)), loft(["a", "b"])], 6, 1e-3, true],
  ["a circle to a circle off to one side", [circ("a", 6, pl(0)), circ("b", 4, pl(12), 5, 3), loft(["a", "b"])], 6, 1e-3, false],
];
for (const [what, feats, z, vtol, sym] of cases) {
  const t = await build(feats), s = t.shape("lo");
  check(`loft, ${what}: builds`, !t.problems.length && !!s && s.isValid() && s.solids().length === 1, t.problems.join("; "));
  if (!s) continue;
  const r = reach(s, z);
  if (sym) check(`loft, ${what}: untwisted (mirror images either side)`, mirrored(r, 0.02), r.map((x) => x.toFixed(2)).join(" "));
  if (K.name === "occt") continue;
  const o = await withOcct(async () => { const t = await build(feats), s = t.shape("lo")!; return { v: s.volume(), r: reach(s, z) }; });
  check(`loft, ${what}: as OpenCascade's (volume)`, near(s.volume(), o.v, vtol), `${s.volume()} vs ${o.v}`);
  check(`loft, ${what}: as OpenCascade's (shape)`, r.every((x, i) => Math.abs(x - o.r[i]) < 0.02), `${r.map((x) => x.toFixed(2))} vs ${o.r.map((x) => x.toFixed(2))}`);
}
// three sections, smooth: untwisted; the bend between sections is SMLib's own (OpenCascade's bulges ~1% more)
{
  const t = await build([rect, circ("b", 5, pl(10)), polySketch("c", [[-8, -8], [8, -8], [8, 8], [-8, 8]], pl(20)), loft(["a", "b", "c"])]);
  const s = t.shape("lo");
  check("loft through three sections: builds", !t.problems.length && !!s && s.isValid());
  if (s) for (const z of [5, 15]) check(`loft through three sections: untwisted at ${z} mm`, mirrored(reach(s, z), 0.02), reach(s, z).map((x) => x.toFixed(2)).join(" "));
}
// a section that doubles back round its centre (a C): matched by the way round instead, and still a good solid
// (OpenCascade can't loft this one)
if (K.name !== "occt") {
  const t = await build([polySketch("a", [[-10, -10], [10, -10], [10, -6], [-6, -6], [-6, 6], [10, 6], [10, 10], [-10, 10]]), circ("b", 5, pl(10)), loft(["a", "b"])]);
  const s = t.shape("lo");
  check("loft from a C shape to a circle: builds", !t.problems.length && !!s && s.isValid() && s.solids().length === 1, t.problems.join("; "));
}
