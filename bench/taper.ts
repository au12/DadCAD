// Random parts with their side walls leaned (Draft), held to OpenCascade's own: outlines standing on a plate, cut into it or on
// their own (square, L, T, U, cross, hexagon, D, rounded, slot, round), some with a hole through a wall, a bevelled top, a
// slanting one or walls that lean already; any of the side faces picked, either way, about the base or the top.
//   N=200 SEED=1 node bench/run-ts.mjs bench/taper.ts        OUT=/tmp/x.json saves the ones that differ
import { box, build, cylinder, K as KK, occt, polySketch, withOcct, XY } from "../tests/lib";
import type { Face, Shape } from "../src/kernel/geom";
import { wallsWith } from "../src/kernel/taper";
import { meshVolume } from "../src/kernel/verify";
import { writeFileSync } from "node:fs";
const N = +(process.env.N ?? 200), SEED = +(process.env.SEED ?? 1), ONLY = process.env.ONLY?.split(",");
let seed = SEED * 7919 + 17;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
const at = (z: number) => ({ origin: [0, 0, z], normal: [0, 0, 1], xDir: [1, 0, 0] });
/** an outline about the origin, some 20 mm across, as a sketch's polygon; or what it's to be made of */
const OUTLINES: Record<string, () => number[][]> = {
  square: () => { const a = 6 + Math.round(rnd() * 5), b = 6 + Math.round(rnd() * 5); return [[-a, -b], [a, -b], [a, b], [-a, b]]; },
  L: () => { const a = 10, t = 4 + Math.round(rnd() * 5); return [[-a, -a], [a, -a], [a, -a + t], [-a + t, -a + t], [-a + t, a], [-a, a]]; },
  T: () => [[-10, 4], [-3, 4], [-3, -10], [4, -10], [4, 4], [10, 4], [10, 10], [-10, 10]],
  U: () => [[-10, -8], [10, -8], [10, 8], [5, 8], [5, -3], [-5, -3], [-5, 8], [-10, 8]],
  cross: () => [[-3, -10], [3, -10], [3, -3], [10, -3], [10, 3], [3, 3], [3, 10], [-3, 10], [-3, 3], [-10, 3], [-10, -3], [-3, -3]],
  hexagon: () => { const r = 9, t = pick([0, 0.2]); return Array.from({ length: 6 }, (_, i) => [r * Math.cos(t + (i * Math.PI) / 3), r * Math.sin(t + (i * Math.PI) / 3)]); },
  wedge: () => [[-10, -7], [10, -7], [4, 8], [-6, 5]],
  arrow: () => [[-9, -9], [0, -3], [9, -9], [0, 10]],
};
const profile = (sketch: string) => ({ sketch, seeds: "all" });
const rounded = (id: string, z: number, kind: string) => { // slot, D, round: arcs in a sketch
  const p = (k: string, x: number, y: number) => ({ id: `${id}${k}`, x, y }), pl = at(z), s = (points: any[], entities: any[]) => ({ id, name: id, type: "sketch", plane: pl, points, entities, constraints: [], dimensions: [] });
  if (kind === "round") return s([p("c", 0, 0)], [{ id: `${id}o`, kind: "circle", c: `${id}c`, r: 5 + Math.round(rnd() * 5) }]);
  if (kind === "slot") return s([p("a", -6, -4), p("b", 6, -4), p("c", 6, 4), p("d", -6, 4), p("m", 6, 0), p("n", -6, 0)], [{ id: `${id}1`, kind: "line", p1: `${id}a`, p2: `${id}b` }, { id: `${id}2`, kind: "arc", c: `${id}m`, s: `${id}b`, e: `${id}c`, r: 4 }, { id: `${id}3`, kind: "line", p1: `${id}c`, p2: `${id}d` }, { id: `${id}4`, kind: "arc", c: `${id}n`, s: `${id}d`, e: `${id}a`, r: 4 }]);
  const r = 8, x = pick([-3, 0, 4]), y = Math.sqrt(r * r - x * x); // D: a circle with a flat at x
  return s([p("a", x, -y), p("b", x, y), p("m", 0, 0)], [{ id: `${id}1`, kind: "arc", c: `${id}m`, s: `${id}a`, e: `${id}b`, r }, { id: `${id}2`, kind: "line", p1: `${id}b`, p2: `${id}a` }]);
};
/** a part's size from its own triangles, cut very fine (OpenCascade's sum for a cone is up to 0.2% out) */
const fine = (s: Shape) => meshVolume(s.mesh({ tolerance: 0.0005, angularTolerance: 0.01 }) as any);
const tally: Record<string, { n: number; right: number; ours: number; theirs: number; both: number; differ: number; ms: number }> = {}, why = new Map<string, number>(), cases: any[] = [];
for (let k = 0; k < N; k++) {
  const shape = pick([...Object.keys(OUTLINES), "slot", "D", "round", "corners"]), stands = pick(["on a plate", "on a plate", "in a plate", "in a plate", "alone"]), H = 6 + Math.round(rnd() * 10), extra = pick(["", "", "", "hole", "bevel", "slant", "leaning", "beside"]);
  if (ONLY && !ONLY.includes(shape) && !ONLY.includes(extra)) continue;
  const feats: any[] = [], z = stands === "alone" ? 0 : stands === "in a plate" ? 20 : 5, sk = shape === "slot" || shape === "D" || shape === "round" ? rounded("k", z, shape) : polySketch("k", (OUTLINES[shape] ?? OUTLINES.square)(), at(z) as any);
  if (stands !== "alone") feats.push({ ...box("b", 60, 50, stands === "in a plate" ? 20 : 5), centered: false });
  const id = stands === "alone" ? "b" : "e", top = stands === "in a plate" ? z - H : z + H;
  feats.push(sk, { id, name: id, type: "extrude", profile: profile("k"), mode: "one", distance: String(H), flip: stands === "in a plate", op: stands === "alone" ? "new" : stands === "in a plate" ? "cut" : "join", targets: ["b"], draft: "0" });
  /** a spot on a face to tap: its middle, unless there's a hole there */
  const tap = (f: Face) => { for (const [u, v] of [[0.5, 0.5], [0.5, 0.15], [0.12, 0.5], [0.5, 0.9], [0.9, 0.5], [0.08, 0.08]]) { const p = f.pointOnSurface(u, v); if (KK.distance(p, f) < 1e-7) return p; } return f.edges[0].pointAt(0.5); };
  const side = (s: Shape) => s.faces.filter((f) => { try { const c = f.center; return ["PLANE", "CYLINDRE", "CONE"].includes(f.geomType) && Math.abs(f.normalAt(f.pointOnSurface(0.5, 0.5))[2]) < 0.4 && Math.hypot(c[0], c[1]) < 14 && c[2] > Math.min(z, top) - 1e-6 && c[2] < Math.max(z, top) + 1e-6; } catch { return false; } });
  if (shape === "corners") { const t = await build(feats), es = (t.shape("b")?.edges ?? []).filter((e) => e.geomType === "LINE" && Math.abs(e.tangentAt(0.5)[2]) > 0.99 && Math.hypot(e.pointAt(0.5)[0], e.pointAt(0.5)[1]) < 20); feats.push({ id: "f", name: "f", type: "fillet", edges: es.map((e) => ({ body: "b", p: e.pointAt(0.5) })), radius: pick(["1", "2", "3"]) }); }
  if (extra === "hole") feats.push({ ...cylinder("h", 3, 60, { op: "cut", targets: ["b"] }), plane: { origin: [0, -30, (z + top) / 2], normal: [0, 1, 0], xDir: [1, 0, 0] } });
  if (extra === "beside") feats.push(box("bs", 6, 6, 5 + H, { op: "join", targets: ["b"], at: [20, 0, 0] }));
  if (extra === "slant" && stands !== "in a plate") { const s = 0.2; feats.push(polySketch("sl", [[-40, top - 1 - 40 * s], [40, top - 1 + 40 * s], [40, 60], [-40, 60]], { origin: [0, 40, 0], normal: [0, -1, 0], xDir: [1, 0, 0] } as any), { id: "sc", name: "sc", type: "extrude", profile: profile("sl"), mode: "one", distance: "80", flip: false, op: "cut", targets: ["b"], draft: "0" }); }
  if (extra === "bevel") { const t = await build(feats), es = (t.shape("b")?.edges ?? []).filter((e) => Math.abs(e.pointAt(0.3)[2] - (stands === "in a plate" ? z : top)) < 1e-6 && Math.abs(e.pointAt(0.7)[2] - (stands === "in a plate" ? z : top)) < 1e-6 && Math.hypot(e.pointAt(0.5)[0], e.pointAt(0.5)[1]) < 15); feats.push({ id: "ch", name: "ch", type: "chamfer", edges: es.map((e) => ({ body: "b", p: e.pointAt(0.5) })), distance: "1" }); }
  if (extra === "leaning") { const t = await build(feats); if (!t.shape("b")) continue; feats.push({ id: "d0", name: "d0", type: "draft", faces: side(t.shape("b")!).map((f) => ({ body: "b", p: tap(f) })), angle: pick(["2", "4"]), pull: "Z", flip: stands === "in a plate", neutral: "base" }); }
  const t = await build(feats); if (t.problems.length) { why.set(`(couldn't start: ${t.problems[0]})`, (why.get(`(couldn't start: ${t.problems[0]})`) ?? 0) + 1); continue; }
  const s = t.shape("b")!, all = side(s); if (!all.length) continue;
  const some = rnd() < 0.55 ? all : all.filter(() => rnd() < 0.4); if (!some.length) some.push(pick(all));
  const angle = pick([0.5, 1, 2, 3, 5, 8, 12]) * (rnd() < 0.3 ? -1 : 1), flip = rnd() < 0.35, neutral = pick(["base", "top"]), dr = { id: "dr", name: "dr", type: "draft", faces: some.map((f) => ({ body: "b", p: tap(f) })), angle: String(angle), pull: "Z", flip, neutral };
  const t0 = performance.now(), a = await build([...feats, dr]), ms = performance.now() - t0, ra = a.problems.length ? null : a.volume("b");
  // OpenCascade's own, straight on its own solid, with the same walls
  let rb: number | null = null, fb = 0, note = "";
  await withOcct(async () => {
    const o = await build(feats), q = o.shape("b"); if (o.problems.length || !q) { note = "theirs can't make the part"; return; }
    const near = (p: number[]) => q.faces.map((f) => ({ f, d: occt.distance(p as any, f) })).sort((x, y) => x.d - y.d)[0].f, faces = dr.faces.map((r) => near(r.p)), d: any = [0, 0, flip ? -1 : 1], bb = q.exactBbox(), lv = [bb[0][2] * d[2], bb[1][2] * d[2]], level = neutral === "top" ? Math.max(...lv) : Math.min(...lv);
    let walls: Face[] = faces; try { walls = wallsWith(q, faces, d).map((i) => q.faces[i]); } catch { /* (as picked) */ }
    try { const r = occt.draft(q, walls, d, angle, [0, 0, level * d[2]]); if (r.shape && r.shape.isValid() && r.shape.solids().length) { rb = r.shape.volume(); fb = fine(r.shape); } else note = r.rejected ? "theirs refuses" : "theirs is invalid"; } catch { note = "theirs fails"; }
  });
  const T = (tally[`${shape} ${stands}`] ??= { n: 0, right: 0, ours: 0, theirs: 0, both: 0, differ: 0, ms: 0 }); T.n++; T.ms += ms; let what = "";
  if (ra === null && rb === null) T.both++; else if (ra === null) { T.ours++; what = `refused: ${a.problems[0]} | theirs ${rb!.toFixed(3)}`; } else if (rb === null) T.theirs++; else if (Math.abs(ra - rb) > 1e-5 * rb && Math.abs(fine(a.shape("b")!) - fb) > 1e-5 * rb) { T.differ++; what = `ours ${ra.toFixed(3)} (${fine(a.shape("b")!).toFixed(3)} by its triangles), theirs ${rb.toFixed(3)} (${fb.toFixed(3)})`; } else T.right++;
  if (a.problems.length) why.set(a.problems[0], (why.get(a.problems[0]) ?? 0) + 1);
  if (what) { cases.push({ k, shape, stands, extra, what, feats: [...feats, dr] }); console.log(`#${k} ${shape} ${stands}${extra ? `, ${extra}` : ""}, ${some.length} of ${all.length} walls, ${angle}°${flip ? " flipped" : ""}, ${neutral}: ${what}${note ? ` (${note})` : ""}`); if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(cases)); }
}
for (const [k, t] of Object.entries(tally).sort()) console.log(`${k.padEnd(22)} ${String(t.n).padStart(3)}: the same ${t.right}, ours refused ${t.ours}, theirs ${t.theirs}, both ${t.both}, differ ${t.differ}; ${(t.ms / t.n).toFixed(0)} ms`);
const sum = Object.values(tally).reduce((a, t) => ({ n: a.n + t.n, right: a.right + t.right, ours: a.ours + t.ours, theirs: a.theirs + t.theirs, both: a.both + t.both, differ: a.differ + t.differ }), { n: 0, right: 0, ours: 0, theirs: 0, both: 0, differ: 0 });
console.log(JSON.stringify(sum)); for (const [m, n] of [...why].sort((a, b) => b[1] - a[1])) console.log(`${n} × ${m}`);
