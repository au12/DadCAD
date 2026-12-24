// How far one triangle mesh lies from another, point by point: a grid over the reference mesh's triangles, and the exact
// distance from each point to the nearest of them. Mesh import uses it to check a rebuilt part against the mesh it came
// from surface by surface (a volume check passes a part whose corners are wrong both ways), and to say where it's off.

export interface TriMesh { V: ArrayLike<number>; F: ArrayLike<number> }

/** distance from p to the triangle a b c */
function pointTri(p: number[], V: ArrayLike<number>, a: number, b: number, c: number): number {
  const ax = V[3 * a], ay = V[3 * a + 1], az = V[3 * a + 2];
  const abx = V[3 * b] - ax, aby = V[3 * b + 1] - ay, abz = V[3 * b + 2] - az;
  const acx = V[3 * c] - ax, acy = V[3 * c + 1] - ay, acz = V[3 * c + 2] - az;
  const apx = p[0] - ax, apy = p[1] - ay, apz = p[2] - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const at = (s: number, t: number) => Math.hypot(apx - s * abx - t * acx, apy - s * aby - t * acy, apz - s * abz - t * acz);
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bpx = p[0] - V[3 * b], bpy = p[1] - V[3 * b + 1], bpz = p[2] - V[3 * b + 2];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cpx = p[0] - V[3 * c], cpy = p[1] - V[3 * c + 1], cpz = p[2] - V[3 * c + 2];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return at(1 - w, w); }
  const den = 1 / (va + vb + vc);
  return at(vb * den, vc * den);
}

/** a reference mesh, ready to measure points against */
export class Nearest {
  private cell: number;
  private lo: number[];
  private grid = new Map<number, number[]>();
  private n: number[];
  constructor(private m: TriMesh, cellSize?: number) {
    const V = m.V, F = m.F;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < V.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], V[i + k]); hi[k] = Math.max(hi[k], V[i + k]); }
    const ext = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    this.cell = cellSize ?? ext / 80;
    this.lo = lo.map((x) => x - this.cell);
    this.n = [0, 1, 2].map((k) => Math.floor((hi[k] - this.lo[k]) / this.cell) + 2);
    for (let t = 0; t < F.length / 3; t++) {
      const b0 = [Infinity, Infinity, Infinity], b1 = [-Infinity, -Infinity, -Infinity];
      for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) { const x = V[3 * F[3 * t + j] + k]; b0[k] = Math.min(b0[k], x); b1[k] = Math.max(b1[k], x); }
      const i0 = b0.map((x, k) => this.idx(x, k)), i1 = b1.map((x, k) => this.idx(x, k));
      for (let x = i0[0]; x <= i1[0]; x++) for (let y = i0[1]; y <= i1[1]; y++) for (let z = i0[2]; z <= i1[2]; z++) {
        const key = (x * this.n[1] + y) * this.n[2] + z;
        let l = this.grid.get(key); if (!l) this.grid.set(key, (l = [])); l.push(t);
      }
    }
  }
  private idx(x: number, k: number) { return Math.max(0, Math.min(this.n[k] - 1, Math.floor((x - this.lo[k]) / this.cell))); }
  /** is some triangle within `limit` of p? (only the cells round p are looked in, and the first one found will do) */
  within(p: number[], limit: number): boolean {
    const i0 = p.map((x, k) => this.idx(x - limit, k)), i1 = p.map((x, k) => this.idx(x + limit, k));
    const V = this.m.V, F = this.m.F;
    for (let x = i0[0]; x <= i1[0]; x++) for (let y = i0[1]; y <= i1[1]; y++) for (let z = i0[2]; z <= i1[2]; z++) {
      const l = this.grid.get((x * this.n[1] + y) * this.n[2] + z);
      if (l) for (const t of l) if (pointTri(p, V, F[3 * t], F[3 * t + 1], F[3 * t + 2]) <= limit) return true;
    }
    return false;
  }
  /** every triangle within `limit` of p, each once */
  around(p: number[], limit: number): number[] {
    const i0 = p.map((x, k) => this.idx(x - limit, k)), i1 = p.map((x, k) => this.idx(x + limit, k));
    const V = this.m.V, F = this.m.F, out: number[] = [], seen = new Set<number>();
    for (let x = i0[0]; x <= i1[0]; x++) for (let y = i0[1]; y <= i1[1]; y++) for (let z = i0[2]; z <= i1[2]; z++) {
      const l = this.grid.get((x * this.n[1] + y) * this.n[2] + z);
      if (l) for (const t of l) if (!seen.has(t)) { seen.add(t); if (pointTri(p, V, F[3 * t], F[3 * t + 1], F[3 * t + 2]) <= limit) out.push(t); }
    }
    return out;
  }
  /** distance from p to the mesh, exact up to `limit` (beyond it, just "more than limit") */
  distance(p: number[], limit = Infinity): number { return this.nearest(p, limit).d; }
  /** the nearest triangle to p and how far it is, exact up to `limit` (beyond it, t is -1 or the nearest seen) */
  nearest(p: number[], limit = Infinity): { d: number; t: number } {
    const c = p.map((x, k) => this.idx(x, k));
    let best = Infinity, bt = -1;
    const seen = new Set<number>();
    for (let r = 0; ; r++) {
      // (every cell r rings out: once the nearest found is within r cells, nothing farther can beat it)
      for (let x = c[0] - r; x <= c[0] + r; x++) for (let y = c[1] - r; y <= c[1] + r; y++) for (let z = c[2] - r; z <= c[2] + r; z++) {
        if (Math.max(Math.abs(x - c[0]), Math.abs(y - c[1]), Math.abs(z - c[2])) !== r) continue;
        if (x < 0 || y < 0 || z < 0 || x >= this.n[0] || y >= this.n[1] || z >= this.n[2]) continue;
        const l = this.grid.get((x * this.n[1] + y) * this.n[2] + z);
        if (l) for (const t of l) {
          if (seen.has(t)) continue; seen.add(t);
          const d = pointTri(p, this.m.V, this.m.F[3 * t], this.m.F[3 * t + 1], this.m.F[3 * t + 2]);
          if (d < best) { best = d; bt = t; }
        }
      }
      if (best <= r * this.cell || r * this.cell > limit || r > Math.max(...this.n)) return { d: best, t: bt };
    }
  }
}

/** points on a mesh to measure from: its corners and its triangles' middles, at most `max` of them */
export function samplePoints(m: TriMesh, max = 20000, corners = false): number[][] {
  const out: number[][] = [], V = m.V, F = m.F, nt = F.length / 3;
  const step = Math.max(1, Math.ceil((V.length / 3 + nt) / max));
  for (let i = 0; i < V.length / 3; i += step) out.push([V[3 * i], V[3 * i + 1], V[3 * i + 2]]);
  if (!corners) for (let t = 0; t < nt; t += step) {
    const p = [0, 0, 0];
    for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) p[k] += V[3 * F[3 * t + j] + k] / 3;
    out.push(p);
  }
  return out;
}

/** the points of `a` farther than `tol` from `b`, and the worst distance */
export function offPoints(a: TriMesh, b: Nearest, tol: number, max?: number, corners = false): { worst: number; off: number[][]; n: number } {
  const pts = samplePoints(a, max, corners);
  let worst = 0;
  const off: number[][] = [];
  for (const p of pts) { const d = b.distance(p, 50 * tol); worst = Math.max(worst, d); if (d > tol) off.push([...p, d]); }
  return { worst, off, n: pts.length };
}

/**
 * Do two closed pieces meet: come within `gap` of each other, cross, or lie one inside the other? By their triangles, in
 * milliseconds. (`a`, `b`: which triangles are whose; too many near one another to go through, and they're taken to.)
 */
export function piecesMeet(m: TriMesh, a: number[], b: number[], gap: number): boolean {
  const V = m.V, F = m.F, P = (v: number) => [V[3 * v], V[3 * v + 1], V[3 * v + 2]];
  const box = (ts: number[]) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const t of ts) for (let k = 0; k < 3; k++) for (let q = 0; q < 3; q++) { const x = V[3 * F[3 * t + k] + q]; lo[q] = Math.min(lo[q], x); hi[q] = Math.max(hi[q], x); } return { lo, hi }; };
  const A = box(a), B = box(b), lo = A.lo.map((x, k) => Math.max(x, B.lo[k]) - gap), hi = A.hi.map((x, k) => Math.min(x, B.hi[k]) + gap);
  if (lo.some((x, k) => x > hi[k])) return false;
  // (only what lies where both boxes do can meet)
  const near = (ts: number[]) => ts.filter((t) => [0, 1, 2].every((q) => { const x = V[3 * F[3 * t] + q], y = V[3 * F[3 * t + 1] + q], z = V[3 * F[3 * t + 2] + q]; return Math.min(x, y, z) <= hi[q] && Math.max(x, y, z) >= lo[q]; }));
  const na = near(a), nb = near(b);
  if (na.length * nb.length > 3e7) return true;
  // does the stretch p → q go through triangle t?
  const through = (p: number[], q: number[], t: number, ray = false): boolean => {
    const o = P(F[3 * t]), x = P(F[3 * t + 1]), y = P(F[3 * t + 2]), d = q.map((v, k) => v - p[k]), e1 = x.map((v, k) => v - o[k]), e2 = y.map((v, k) => v - o[k]);
    const h = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]], det = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
    if (Math.abs(det) < 1e-300) return false;
    const s = p.map((v, k) => v - o[k]), u = (s[0] * h[0] + s[1] * h[1] + s[2] * h[2]) / det; if (u < 0 || u > 1) return false;
    const c = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]], v = (d[0] * c[0] + d[1] * c[1] + d[2] * c[2]) / det; if (v < 0 || u + v > 1) return false;
    const w = (e2[0] * c[0] + e2[1] * c[1] + e2[2] * c[2]) / det; return w >= 0 && (ray || w <= 1);
  };
  if (na.length && nb.length) for (const [x, y] of [[na, nb], [nb, na]]) {
    const n = new Nearest({ V, F: x.flatMap((t) => [F[3 * t], F[3 * t + 1], F[3 * t + 2]]) }), seen = new Set<number>();
    for (const t of y) for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; if (!seen.has(v)) { seen.add(v); if (n.within(P(v), gap)) return true; } }
    const at = x.map((t) => { const c = [0, 1, 2].map((k) => P(F[3 * t + k])); return { t, lo: [0, 1, 2].map((q) => Math.min(c[0][q], c[1][q], c[2][q])), hi: [0, 1, 2].map((q) => Math.max(c[0][q], c[1][q], c[2][q])) }; });
    for (const t of y) for (let k = 0; k < 3; k++) {
      const u = F[3 * t + k], w = F[3 * t + ((k + 1) % 3)]; if (u > w) continue;   // (each side once: the pieces are closed)
      const p = P(u), q = P(w);
      for (const s of at) if ([0, 1, 2].every((i) => Math.min(p[i], q[i]) <= s.hi[i] && Math.max(p[i], q[i]) >= s.lo[i]) && through(p, q, s.t)) return true;
    }
  }
  // …or one inside the other: a line from it out through the other's skin, an odd number of times
  const within = (from: number[], ts: number[]) => { const p = P(F[3 * from[0]]), q = [p[0] + 0.5377, p[1] + 0.6231, p[2] + 0.5683]; let n = 0; for (const t of ts) if (through(p, q, t, true)) n++; return n % 2 === 1; };
  return within(a, b) || within(b, a);
}
