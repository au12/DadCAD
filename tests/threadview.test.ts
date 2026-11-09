// How threads are drawn: the flank sampled on a grid, every triangle facing out and on the surface, and no seam line
// down it. SMLib's general mesher folded a third of a thread's triangles (dark stripes along the thread) and took
// 700 ms over an M8 × 30 bolt (v0.16–v0.17.0).
import { K, build, check, cylinder } from "./lib";
import { meshBody } from "../src/kernel/engine";

const M8 = { standard: "ISO", label: "M8x1.25", clearance: "0.1" };
const M20 = { standard: "ISO", label: "M20x2.5", clearance: "0.1" };
const top = (z: number) => ({ origin: [0, 0, z], xDir: [1, 0, 0], normal: [0, 0, 1] });
const nut = { id: "n", name: "n", type: "primitive", shape: "prism", params: { diameter: "15", sides: "6", height: "8" }, plane: top(0), offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] };
const tapped = { id: "h", name: "h", type: "hole", plane: top(8), points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "6.8", depth: "10", through: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: true, thread: M8, targets: [] };
const cases = [
  { name: "an M8 × 30 bolt", body: "b", feats: [cylinder("b", 8, 30), { id: "th", name: "th", type: "thread", face: { body: "b", p: [4, 0, 15] }, spec: M8, full: true, length: "30", offset: "0", chamfer: false }] },
  { name: "an M20 thread", body: "b", feats: [cylinder("b", 20, 20), { id: "th", name: "th", type: "thread", face: { body: "b", p: [10, 0, 10] }, spec: M20, full: true, length: "20", offset: "0", chamfer: false }] },
  { name: "an M8 nut", body: "n", feats: [nut, tapped] },
];
const wasmlib = K.name === "wasmlib";
const W = wasmlib ? (await import("../src/kernel/geom/wasmlib")).wasmlibModule() as any : null;
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

for (const c of cases) {
  const r = await build(c.feats);
  if (r.problems.length) { check(`${c.name}: builds`, false, r.problems.join("; ")); continue; }
  const b = (r.eng as any).state.get(c.body);
  const shape = r.shape(c.body)!;
  const t0 = performance.now();
  const m = meshBody(c.body, b, "draft");
  const ms = performance.now() - t0;
  // the thread's flank: the face with the most triangles
  let fi = 0;
  for (let i = 0; i < m.faceGroups.length / 2; i++) if (m.faceGroups[i * 2 + 1] > m.faceGroups[fi * 2 + 1]) fi = i;
  const V = m.vertices, N = m.normals, T = m.triangles, s = m.faceGroups[fi * 2], n = m.faceGroups[fi * 2 + 1];
  let against = 0, folded = 0, off = 0, seen = 0;
  const fp = wasmlib ? (shape.faces[fi] as any).fp : 0;
  const step = Math.max(1, Math.floor(n / 1500));
  for (let t = s; t < s + n; t += step) {
    const ids = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]];
    const P = ids.map((i) => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]]);
    const e1 = [0, 1, 2].map((j) => P[1][j] - P[0][j]), e2 = [0, 1, 2].map((j) => P[2][j] - P[0][j]);
    const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (Math.hypot(fn[0], fn[1], fn[2]) < 1e-12) continue;
    seen++;
    // its winding against the normals drawn at its corners: shaded dark from the wrong side
    const avg = [0, 1, 2].map((j) => N[ids[0] * 3 + j] + N[ids[1] * 3 + j] + N[ids[2] * 3 + j]);
    if (dot(avg, fn) < 0) against++;
    if (W) {
      const cen = [0, 1, 2].map((j) => (P[0][j] + P[1][j] + P[2][j]) / 3);
      let q; try { q = W.faceNormal(fp, cen); } catch { continue; }
      if (dot(fn, q.normal) < 0) folded++;
      off = Math.max(off, Math.hypot(cen[0] - q.point[0], cen[1] - q.point[1], cen[2] - q.point[2]));
    }
  }
  if (W) {
    // (OpenCascade's grid, normals from the neighbouring samples, fails this: a third of an M20's sliver triangles)
    check(`${c.name}: every triangle of the thread is wound the way its normals face`, seen > 500 && against === 0, `${against} of ${seen}`);
    check(`${c.name}: the thread's triangles face out (under 1% folded) and lie within 0.05 mm of it`, folded < seen / 100 && off < 0.05, `${folded} of ${seen} folded, ${off.toFixed(3)} mm off`);
    check(`${c.name}: drawn in under half a second`, ms < 500, `${ms.toFixed(0)} ms`);
  }
  // no line down the flank: seams are left out of the drawn edges
  const seams = shape.edges.filter((e) => { const fs = shape.faces.filter((f) => f.edges.some((x) => x.isSame(e))); return fs.length === 1; });
  const drawn = seams.filter((e) => { const i = shape.edges.findIndex((x) => x.isSame(e)); return m.edgeGroups[i * 2 + 1] > 0; });
  check(`${c.name}: the seam down the thread isn't drawn as an edge`, seams.length > 0 && drawn.length === 0, `${drawn.length} of ${seams.length} seams drawn`);
}
