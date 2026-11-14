// Threads in exported files (STL / 3MF): the flank sampled on the same grid the view uses, sealed to the faces beside
// it point for point — no triangles folded back on themselves (SMLib's mesher folded a few percent of a thread's at
// export quality, by up to 0.03 mm), and the file still watertight (every edge shared by exactly two triangles).
import { K, build, check, cylinder } from "./lib";
import { meshBody } from "../src/kernel/engine";

const M8 = { standard: "ISO", label: "M8x1.25", clearance: "0.1" };
const top = (z: number) => ({ origin: [0, 0, z], xDir: [1, 0, 0], normal: [0, 0, 1] });
const nut = { id: "n", name: "n", type: "primitive", shape: "prism", params: { diameter: "15", sides: "6", height: "8" }, plane: top(0), offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] };
const tapped = { id: "h", name: "h", type: "hole", plane: top(8), points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "6.8", depth: "10", through: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: true, thread: M8, targets: [] };
const cases = [
  { name: "an M8 × 30 bolt", body: "b", feats: [cylinder("b", 8, 30), { id: "th", name: "th", type: "thread", face: { body: "b", p: [4, 0, 15] }, spec: M8, full: true, length: "30", offset: "0", chamfer: false }] },
  { name: "an M8 nut", body: "n", feats: [nut, tapped] },
];
const wasmlib = K.name === "wasmlib";
const W = wasmlib ? (await import("../src/kernel/geom/wasmlib")).wasmlibModule() as any : null;
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

for (const c of cases) {
  const r = await build(c.feats);
  if (r.problems.length) { check(`${c.name}: builds`, false, r.problems.join("; ")); continue; }
  const b = (r.eng as any).state.get(c.body);
  const shape = r.shape(c.body)!;
  for (const q of ["normal", "fine"] as const) {
    const m = meshBody(c.body, b, q, false);
    const V = m.vertices, T = m.triangles;
    // watertight: vertices welded by position, every edge used twice, once each way
    const key = (i: number) => `${V[3 * i].toFixed(5)},${V[3 * i + 1].toFixed(5)},${V[3 * i + 2].toFixed(5)}`;
    const id = new Map<string, number>(), w = new Int32Array(V.length / 3);
    for (let i = 0; i < V.length / 3; i++) { const k = key(i); let x = id.get(k); if (x === undefined) id.set(k, (x = id.size)); w[i] = x; }
    const he = new Map<string, number>();
    let degenerate = 0;
    for (let t = 0; t < T.length; t += 3) {
      const a = w[T[t]], bb = w[T[t + 1]], cc = w[T[t + 2]];
      if (a === bb || bb === cc || a === cc) { degenerate++; continue; }
      for (const [x, y] of [[a, bb], [bb, cc], [cc, a]]) he.set(`${x},${y}`, (he.get(`${x},${y}`) ?? 0) + 1);
    }
    let open = 0, over = 0;
    for (const [k, n] of he) { const [x, y] = k.split(","); const back = he.get(`${y},${x}`) ?? 0; if (!back) open++; if (n > 1) over++; }
    check(`${c.name} (${q}): the exported mesh is watertight`, open === 0 && over === 0, `${open} open, ${over} doubled, ${degenerate} degenerate of ${T.length / 3}`);
    if (!W) continue;
    // folded: a triangle facing against its face's surface there
    let folded = 0, seen = 0;
    for (let f = 0; f < m.faceGroups.length / 2; f++) {
      const s = m.faceGroups[f * 2], n = m.faceGroups[f * 2 + 1];
      if (n < 200) continue;
      const fp = (shape.faces[f] as any).fp;
      for (let t = s; t < s + n; t += Math.max(1, Math.floor(n / 800))) {
        const P = [0, 1, 2].map((k) => [V[T[t * 3 + k] * 3], V[T[t * 3 + k] * 3 + 1], V[T[t * 3 + k] * 3 + 2]]);
        const e1 = [0, 1, 2].map((j) => P[1][j] - P[0][j]), e2 = [0, 1, 2].map((j) => P[2][j] - P[0][j]);
        const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        if (Math.hypot(fn[0], fn[1], fn[2]) < 1e-12) continue;
        const cen = [0, 1, 2].map((j) => (P[0][j] + P[1][j] + P[2][j]) / 3);
        let qn; try { qn = W.faceNormal(fp, cen); } catch { continue; }
        // (the nearest-point search can land on the next turn of the screw: those say nothing)
        if (Math.hypot(cen[0] - qn.point[0], cen[1] - qn.point[1], cen[2] - qn.point[2]) > 0.1) continue;
        seen++; if (dot(fn, qn.normal) < 0) folded++;
      }
    }
    // (SMLib's mesher folded 6–32% of them; what's left is a cell or two a turn that straddles the crest's corner — the
    // view's grid has the same, and its test allows them too)
    check(`${c.name} (${q}): the thread's triangles face out (under 2% folded, against 6–32% from the mesher)`, seen > 300 && folded < seen / 50, `${folded} of ${seen}`);
  }
}
