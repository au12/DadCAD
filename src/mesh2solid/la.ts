// Small dense linear algebra for the mesh → solid engine: 3-vectors, 3×3 symmetric eigen-decomposition, little
// linear solves and least squares. Point sets are flat Float64Arrays (x0,y0,z0,x1,…) so thousands of tiny fits stay cheap.
export type V3 = [number, number, number];
export type Pts = Float64Array;

export const v3 = (P: ArrayLike<number>, i: number): V3 => [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
export const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const scale = (a: ArrayLike<number>, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const addScaled = (a: ArrayLike<number>, b: ArrayLike<number>, s: number): V3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
export const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** √(x² + y² + z²): Math.hypot guards against overflow, which costs several times as much in the hot loops */
export const hyp = (x: number, y: number, z = 0) => Math.sqrt(x * x + y * y + z * z);
export const len = (a: ArrayLike<number>) => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => hyp(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
export function unit(a: ArrayLike<number>): V3 { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

/** two unit vectors completing `a` to a right-handed frame */
export function perpBasis(a0: ArrayLike<number>): [V3, V3] {
  const a = unit(a0);
  const t: V3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(a, t));
  return [u, cross(a, u)];
}

export function count(P: Pts) { return P.length / 3; }
export function mean(P: Pts): V3 {
  const n = P.length / 3; let x = 0, y = 0, z = 0;
  for (let i = 0; i < P.length; i += 3) { x += P[i]; y += P[i + 1]; z += P[i + 2]; }
  return n ? [x / n, y / n, z / n] : [0, 0, 0];
}
/** largest extent of the bounding box */
export function ptpMax(P: Pts): number {
  if (!P.length) return 0;
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity, e = Infinity, f = -Infinity;
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    if (x < a) a = x; if (x > b) b = x; if (y < c) c = y; if (y > d) d = y; if (z < e) e = z; if (z > f) f = z;
  }
  return Math.max(b - a, d - c, f - e);
}
/** Σ (p-c)(p-c)ᵀ, row-major 3×3 */
export function scatter(P: Pts, c: ArrayLike<number> = [0, 0, 0]): number[] {
  const S = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i] - c[0], y = P[i + 1] - c[1], z = P[i + 2] - c[2];
    S[0] += x * x; S[1] += x * y; S[2] += x * z; S[4] += y * y; S[5] += y * z; S[8] += z * z;
  }
  S[3] = S[1]; S[6] = S[2]; S[7] = S[5];
  return S;
}

/** eigen-decomposition of a symmetric 3×3 (Jacobi): eigenvalues ascending, eigenvectors as unit columns */
export function eigh3(A: number[]): { w: V3; V: [V3, V3, V3] } {
  const a = A.slice();
  const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[1] * a[1] + a[2] * a[2] + a[5] * a[5];
    if (off < 1e-30 * (a[0] * a[0] + a[4] * a[4] + a[8] * a[8] + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apq = a[3 * p + q];
      if (Math.abs(apq) < 1e-300) continue;
      const app = a[4 * p], aqq = a[4 * q];
      const theta = (aqq - app) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = a[3 * k + p], akq = a[3 * k + q];
        a[3 * k + p] = c * akp - s * akq; a[3 * k + q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k++) {
        const apk = a[3 * p + k], aqk = a[3 * q + k];
        a[3 * p + k] = c * apk - s * aqk; a[3 * q + k] = s * apk + c * aqk;
      }
      for (let k = 0; k < 3; k++) {
        const vkp = v[3 * k + p], vkq = v[3 * k + q];
        v[3 * k + p] = c * vkp - s * vkq; v[3 * k + q] = s * vkp + c * vkq;
      }
    }
  }
  const idx = [0, 1, 2].sort((i, j) => a[4 * i] - a[4 * j]);
  const w = idx.map((i) => a[4 * i]) as V3;
  const V = idx.map((i) => unit([v[i], v[3 + i], v[6 + i]])) as [V3, V3, V3];
  return { w, V };
}

/** solve the n×n system M x = b (Gaussian elimination, partial pivoting); null when singular */
export function solve(M: number[], b: number[], n: number): number[] | null {
  const A = M.slice(), x = b.slice();
  for (let c = 0; c < n; c++) {
    let p = c, big = Math.abs(A[c * n + c]);
    for (let r = c + 1; r < n; r++) { const v = Math.abs(A[r * n + c]); if (v > big) { big = v; p = r; } }
    if (!(big > 1e-300)) return null;
    if (p !== c) {
      for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[p * n + k]; A[p * n + k] = t; }
      const t = x[c]; x[c] = x[p]; x[p] = t;
    }
    const d = A[c * n + c];
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / d;
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      x[r] -= f * x[c];
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    let s = x[c];
    for (let k = c + 1; k < n; k++) s -= A[c * n + k] * x[k];
    x[c] = s / A[c * n + c];
    if (!Number.isFinite(x[c])) return null;
  }
  return x;
}

/** least squares via normal equations, rows of `k` columns given by a callback */
export function lstsq(n: number, k: number, row: (i: number, out: number[]) => number): number[] | null {
  const AtA = new Array(k * k).fill(0), Atb = new Array(k).fill(0), r = new Array(k).fill(0);
  for (let i = 0; i < n; i++) {
    const b = row(i, r);
    for (let p = 0; p < k; p++) { Atb[p] += r[p] * b; for (let q = p; q < k; q++) AtA[p * k + q] += r[p] * r[q]; }
  }
  for (let p = 0; p < k; p++) for (let q = 0; q < p; q++) AtA[p * k + q] = AtA[q * k + p];
  // a whisper of regularisation keeps nearly-degenerate sets from blowing up
  let tr = 0; for (let p = 0; p < k; p++) tr += AtA[p * k + p];
  for (let p = 0; p < k; p++) AtA[p * k + p] += 1e-14 * (tr / k + 1e-300);
  return solve(AtA, Atb, k);
}

/** best circle through 2-D points (algebraic fit on centred data) */
export function fitCircle2d(X: Float64Array): { c: [number, number]; r: number } | null {
  const n = X.length / 2; if (n < 3) return null;
  let mx = 0, my = 0; for (let i = 0; i < n; i++) { mx += X[2 * i]; my += X[2 * i + 1]; }
  mx /= n; my /= n;
  const sol = lstsq(n, 3, (i, r) => { const x = X[2 * i] - mx, y = X[2 * i + 1] - my; r[0] = 2 * x; r[1] = 2 * y; r[2] = 1; return x * x + y * y; });
  if (!sol) return null;
  const r2 = sol[2] + sol[0] * sol[0] + sol[1] * sol[1];
  return { c: [sol[0] + mx, sol[1] + my], r: Math.sqrt(Math.max(r2, 1e-18)) };
}

/** a deterministic pseudo-random generator (mulberry32) so recognition gives the same answer every time */
export function rng(seed = 1) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** k distinct indices out of n, deterministic */
export function choose(n: number, k: number, seed = 0): Int32Array {
  const r = rng(seed + 12345);
  const a = new Int32Array(n); for (let i = 0; i < n; i++) a[i] = i;
  for (let i = 0; i < k; i++) { const j = i + Math.floor(r() * (n - i)); const t = a[i]; a[i] = a[j]; a[j] = t; }
  return a.slice(0, k).sort();
}
export function gather(P: Pts, idx: ArrayLike<number>): Pts {
  const out = new Float64Array(idx.length * 3);
  for (let i = 0; i < idx.length; i++) { const j = idx[i] * 3; out[3 * i] = P[j]; out[3 * i + 1] = P[j + 1]; out[3 * i + 2] = P[j + 2]; }
  return out;
}

export function percentile(values: ArrayLike<number>, p: number): number {
  const a = Float64Array.from(values).sort();
  if (!a.length) return 0;
  const x = (p / 100) * (a.length - 1), lo = Math.floor(x), hi = Math.ceil(x);
  return a[lo] + (a[hi] - a[lo]) * (x - lo);
}

/** a tiny binary min-heap of [key, value] */
export class Heap {
  private k: number[] = []; private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v; let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= key) break; k[i] = k[p]; v[i] = v[p]; i = p; }
    k[i] = key; v[i] = val;
  }
  pop(): [number, number] | null {
    const k = this.k, v = this.v; if (!k.length) return null;
    const top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      let i = 0; const n = k.length;
      for (;;) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

/** union-find */
export class UF {
  p: Int32Array;
  constructor(n: number) { this.p = new Int32Array(n); for (let i = 0; i < n; i++) this.p[i] = i; }
  find(a: number): number { const p = this.p; while (p[a] !== a) { p[a] = p[p[a]]; a = p[a]; } return a; }
  union(a: number, b: number) { a = this.find(a); b = this.find(b); if (a !== b) this.p[b] = a; }
}

/** eigen-decomposition of a symmetric n×n matrix (cyclic Jacobi); eigenvalues ascending, eigenvectors as rows */
export function eighN(A0: number[], n: number): { w: number[]; V: number[][] } {
  const a = A0.slice(), v = new Array(n * n).fill(0);
  for (let i = 0; i < n; i++) v[i * n + i] = 1;
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0; for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      const apq = a[p * n + q]; if (Math.abs(apq) < 1e-300) continue;
      const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < n; k++) { const akp = a[k * n + p], akq = a[k * n + q]; a[k * n + p] = c * akp - s * akq; a[k * n + q] = s * akp + c * akq; }
      for (let k = 0; k < n; k++) { const apk = a[p * n + k], aqk = a[q * n + k]; a[p * n + k] = c * apk - s * aqk; a[q * n + k] = s * apk + c * aqk; }
      for (let k = 0; k < n; k++) { const vkp = v[k * n + p], vkq = v[k * n + q]; v[k * n + p] = c * vkp - s * vkq; v[k * n + q] = s * vkp + c * vkq; }
    }
  }
  const idx = [...Array(n).keys()].sort((i, j) => a[i * n + i] - a[j * n + j]);
  return { w: idx.map((i) => a[i * n + i]), V: idx.map((i) => [...Array(n).keys()].map((k) => v[k * n + i])) };
}

/**
 * A hash map from three numbers (compared exactly, as the string "x,y,z" would be) to a non-negative int: a few times
 * quicker than string keys on meshes of hundreds of thousands of points.
 */
export class TripleMap {
  private keys: Float64Array; private vals: Int32Array; private mask: number; size = 0;
  constructor(expected = 1024) {
    let cap = 16; while (cap < expected * 2) cap <<= 1;
    this.keys = new Float64Array(cap * 3); this.vals = new Int32Array(cap).fill(-1); this.mask = cap - 1;
  }
  private static h(x: number, y: number, z: number) {
    // mix the integer parts (keys here are whole numbers; anything else still hashes, just less evenly)
    let a = (x | 0) ^ Math.imul((x / 4294967296) | 0, 0x27d4eb2d);
    a = Math.imul(a ^ (a >>> 15), 0x85ebca6b) ^ ((y | 0) + Math.imul((y / 4294967296) | 0, 0x165667b1));
    a = Math.imul(a ^ (a >>> 13), 0xc2b2ae35) ^ ((z | 0) + Math.imul((z / 4294967296) | 0, 0x9e3779b1));
    a ^= a >>> 16; a = Math.imul(a, 0x7feb352d); a ^= a >>> 15;
    return a >>> 0;
  }
  get(x: number, y: number, z: number): number {
    const K = this.keys, Vv = this.vals, m = this.mask;
    for (let i = TripleMap.h(x, y, z) & m; ; i = (i + 1) & m) {
      const v = Vv[i]; if (v < 0) return -1;
      if (K[3 * i] === x && K[3 * i + 1] === y && K[3 * i + 2] === z) return v;
    }
  }
  /** the value already there, or `val` newly stored (returns -1 then) */
  getOrSet(x: number, y: number, z: number, val: number): number {
    if (this.size * 2 >= this.vals.length) this.grow();
    const K = this.keys, Vv = this.vals, m = this.mask;
    for (let i = TripleMap.h(x, y, z) & m; ; i = (i + 1) & m) {
      const v = Vv[i];
      if (v < 0) { K[3 * i] = x; K[3 * i + 1] = y; K[3 * i + 2] = z; Vv[i] = val; this.size++; return -1; }
      if (K[3 * i] === x && K[3 * i + 1] === y && K[3 * i + 2] === z) return v;
    }
  }
  private grow() {
    const oK = this.keys, oV = this.vals, cap = oV.length * 2;
    this.keys = new Float64Array(cap * 3); this.vals = new Int32Array(cap).fill(-1); this.mask = cap - 1; this.size = 0;
    for (let i = 0; i < oV.length; i++) if (oV[i] >= 0) this.getOrSet(oK[3 * i], oK[3 * i + 1], oK[3 * i + 2], oV[i]);
  }
}
