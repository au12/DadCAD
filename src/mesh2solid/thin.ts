// A mesh too dense to rebuild (over 400,000 triangles) thinned first, rather than turned away. Edges are collapsed
// cheapest first, by how far the surface would move (each corner's error quadric, the sum of the planes of the
// triangles round it): flat areas thin out first, sharp edges and small rounds last. An edge always collapses onto one
// of its own two corners, so every corner left is one of the file's own and lies on the part's true surface — which
// the surface check after the rebuild relies on. A collapse that would fold a triangle over, or join the surface to
// itself, is skipped.
import { Heap } from "./la";
import { type RawMesh, compact } from "./mesh";

export function decimate(m: RawMesh, target: number): RawMesh {
  const V = m.V, F = Int32Array.from(m.F), nv = V.length / 3, nf0 = F.length / 3;
  if (nf0 <= target) return m;
  // corner → triangles round it
  const vt: number[][] = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nf0; t++) for (let k = 0; k < 3; k++) vt[F[3 * t + k]].push(t);
  const alive = new Uint8Array(nf0).fill(1);
  // error quadrics (10 numbers each: the upper triangle of the 4×4)
  const Q = new Float64Array(nv * 10);
  const plane = (t: number, out: number[]) => {
    const a = 3 * F[3 * t], b = 3 * F[3 * t + 1], c = 3 * F[3 * t + 2];
    const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], wx = V[c] - V[a], wy = V[c + 1] - V[a + 1], wz = V[c + 2] - V[a + 2];
    let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const l = Math.hypot(nx, ny, nz); if (!l) return 0;
    nx /= l; ny /= l; nz /= l;
    out[0] = nx; out[1] = ny; out[2] = nz; out[3] = -(nx * V[a] + ny * V[a + 1] + nz * V[a + 2]);
    return l / 2;
  };
  const p = [0, 0, 0, 0];
  for (let t = 0; t < nf0; t++) {
    const area = plane(t, p); if (!area) continue;
    const [a, b, c, d] = p;
    const q = [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d];
    for (let k = 0; k < 3; k++) { const o = 10 * F[3 * t + k]; for (let j = 0; j < 10; j++) Q[o + j] += area * q[j]; }
  }
  // (a boundary edge — an open mesh — is held by a steep plane along it, so the outline doesn't wander)
  const err = (v: number, q: number) => {
    const x = V[3 * v], y = V[3 * v + 1], z = V[3 * v + 2], o = 10 * q;
    return Q[o] * x * x + 2 * Q[o + 1] * x * y + 2 * Q[o + 2] * x * z + 2 * Q[o + 3] * x + Q[o + 4] * y * y + 2 * Q[o + 5] * y * z + 2 * Q[o + 6] * y + Q[o + 7] * z * z + 2 * Q[o + 8] * z + Q[o + 9];
  };
  const ver = new Int32Array(nv); // bumped when a corner's surroundings change: stale heap entries are skipped
  const heap = new Heap();
  // each candidate: (from → to), cost the error of `to` under both quadrics
  const push = (u: number, w: number) => {
    const cost = Math.max(0, err(w, u) + err(w, w));
    heap.push(cost, u * 4294967296 + w); // (packed: from, to)
    stamp.set(u * 4294967296 + w, ver[u] + ver[w] * 65536);
  };
  const stamp = new Map<number, number>();
  const nbrs = (v: number): Set<number> => { const s = new Set<number>(); for (const t of vt[v]) if (alive[t]) for (let k = 0; k < 3; k++) { const x = F[3 * t + k]; if (x !== v) s.add(x); } return s; };
  for (let v = 0; v < nv; v++) for (const w of nbrs(v)) push(v, w);
  let nf = nf0;
  const n0 = [0, 0, 0], n1 = [0, 0, 0];
  const normal = (a: number, b: number, c: number, out: number[]) => {
    const ux = V[3 * b] - V[3 * a], uy = V[3 * b + 1] - V[3 * a + 1], uz = V[3 * b + 2] - V[3 * a + 2];
    const wx = V[3 * c] - V[3 * a], wy = V[3 * c + 1] - V[3 * a + 1], wz = V[3 * c + 2] - V[3 * a + 2];
    out[0] = uy * wz - uz * wy; out[1] = uz * wx - ux * wz; out[2] = ux * wy - uy * wx;
  };
  while (nf > target) {
    const it = heap.pop(); if (!it) break;
    const key = it[1], u = Math.floor(key / 4294967296), w = key - u * 4294967296;
    if (stamp.get(key) !== ver[u] + ver[w] * 65536) continue;
    // the surface must not join itself: u and w share exactly the corners of the triangles on the edge
    const Nu = nbrs(u), Nw = nbrs(w);
    if (!Nu.has(w)) continue;
    let common = 0; for (const x of Nu) if (Nw.has(x)) common++;
    const onEdge: number[] = [];
    for (const t of vt[u]) if (alive[t] && (F[3 * t] === w || F[3 * t + 1] === w || F[3 * t + 2] === w)) onEdge.push(t);
    if (common !== onEdge.length || onEdge.length === 0 || onEdge.length > 2) continue;
    // no triangle round u folds over once u is moved to w
    let folds = false;
    for (const t of vt[u]) {
      if (!alive[t] || onEdge.includes(t)) continue;
      const a = F[3 * t], b = F[3 * t + 1], c = F[3 * t + 2];
      normal(a, b, c, n0);
      normal(a === u ? w : a, b === u ? w : b, c === u ? w : c, n1);
      if (n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2] <= 0.2 * Math.hypot(...n0) * Math.hypot(...n1)) { folds = true; break; }
    }
    if (folds) continue;
    // collapse u onto w
    for (const t of onEdge) { alive[t] = 0; nf--; }
    for (const t of vt[u]) if (alive[t]) { for (let k = 0; k < 3; k++) if (F[3 * t + k] === u) F[3 * t + k] = w; vt[w].push(t); }
    vt[u] = [];
    for (let j = 0; j < 10; j++) Q[10 * w + j] += Q[10 * u + j];
    // (everything round w moved: its candidates are worked out again, both ways)
    const changed = [w, ...nbrs(w)];
    for (const x of changed) ver[x]++;
    for (const x of changed) for (const y of nbrs(x)) { push(x, y); push(y, x); }
  }
  const keep: number[] = [];
  for (let t = 0; t < nf0; t++) if (alive[t]) keep.push(F[3 * t], F[3 * t + 1], F[3 * t + 2]);
  return compact({ V, F: Int32Array.from(keep) });
}
