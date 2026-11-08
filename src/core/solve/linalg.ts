// Linear algebra for the sketch solver: small, allocation-light routines on plain typed arrays.
//
// - orderedQR: Householder QR of a set of row vectors taken strictly in the given order. A row that adds nothing new
//   (it lies in the span of the rows before it) is set aside as dependent, with the coefficients that express it in
//   terms of the earlier independent rows. Processing in order (rather than pivoting) is what lets the solver say
//   *which* constraint repeats or contradicts the others: the newer one.
// - SparseGram: the symmetric positive definite matrix A·Aᵀ + λI (or Aᵀ·A + λI) of a sparse matrix A, factored by
//   envelope ("skyline") Cholesky after a reverse Cuthill–McKee ordering. Sketch systems are long, thin chains of
//   small couplings, so the envelope stays narrow and a factorisation costs roughly O(n·b²) for bandwidth b.

/** a sparse matrix in compressed rows: row i's entries are cols/vals[ptr[i] .. ptr[i+1]) (no repeated column in a row) */
export interface CSR { m: number; n: number; ptr: Int32Array; cols: Int32Array; vals: Float64Array }

// ---------------------------------------------------------------------------------------------- ordered QR

export interface OrderedQR {
  /** how many rows are independent */
  rank: number;
  /** the independent rows, in order */
  indep: number[];
  /** each dependent row: `coef[k]` is the weight of indep[k] in it (row ≈ Σ coef[k]·indep row k) */
  dep: { row: number; coef: Float64Array }[];
  /** the Householder vectors and their scales (for projections onto the span of the independent rows) */
  hv: Float64Array[];
  hb: number[];
  n: number;
}

/**
 * QR of the rows of the dense row-major m×n matrix `A` taken in order (see the file comment). `tol`: a row whose part
 * outside the span of the earlier rows is shorter than `tol` × its own length counts as dependent (rows of zero length
 * are always dependent).
 */
export function orderedQR(A: Float64Array, m: number, n: number, tol = 1e-9): OrderedQR {
  const hv: Float64Array[] = [], hb: number[] = [];
  const R: Float64Array[] = []; // column k of R (length k+1), for independent row k
  const indep: number[] = [], dep: OrderedQR["dep"] = [];
  const w = new Float64Array(n);
  for (let i = 0; i < m; i++) {
    let norm0 = 0;
    for (let j = 0; j < n; j++) { const v = A[i * n + j]; w[j] = v; norm0 += v * v; }
    norm0 = Math.sqrt(norm0);
    const r = hv.length;
    // apply the reflectors found so far
    for (let k = 0; k < r; k++) {
      const v = hv[k]; let s = 0;
      for (let j = k; j < n; j++) s += v[j - k] * w[j];
      s *= hb[k];
      if (s !== 0) for (let j = k; j < n; j++) w[j] -= s * v[j - k];
    }
    let tail = 0;
    for (let j = r; j < n; j++) tail += w[j] * w[j];
    tail = Math.sqrt(tail);
    if (r >= n || norm0 === 0 || tail <= tol * norm0) {
      // dependent: R c = w[0..r)
      const c = new Float64Array(r);
      for (let k = r - 1; k >= 0; k--) {
        let s = w[k];
        for (let q = k + 1; q < r; q++) s -= R[q][k] * c[q];
        c[k] = s / R[k][k];
      }
      dep.push({ row: i, coef: c });
      continue;
    }
    // a new reflector that sends w[r..n) to (alpha, 0, …)
    const alpha = w[r] > 0 ? -tail : tail;
    const v = new Float64Array(n - r);
    for (let j = r; j < n; j++) v[j - r] = w[j];
    v[0] -= alpha;
    let vv = 0; for (let j = 0; j < v.length; j++) vv += v[j] * v[j];
    hv.push(v); hb.push(vv > 0 ? 2 / vv : 0);
    const col = new Float64Array(r + 1);
    for (let k = 0; k < r; k++) col[k] = w[k];
    col[r] = alpha;
    R.push(col);
    indep.push(i);
  }
  return { rank: hv.length, indep, dep, hv, hb, n };
}

/**
 * For each unknown j: the squared length of the projection of the unit vector e_j onto the span of the independent
 * rows (1 when that unknown is pinned down completely by the rows, less when it can still change).
 */
export function spanProjections(q: OrderedQR): Float64Array {
  const { n, hv, hb } = q, r = hv.length;
  const out = new Float64Array(n);
  if (!r) return out;
  // Qᵀ e_j = H_{r-1} … H_0 e_j; its first r entries are the coordinates in the span
  const w = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    w.fill(0); w[j] = 1;
    for (let k = 0; k < r; k++) {
      const v = hv[k]; let s = 0;
      for (let t = k; t < n; t++) s += v[t - k] * w[t];
      s *= hb[k];
      if (s !== 0) for (let t = k; t < n; t++) w[t] -= s * v[t - k];
    }
    let p = 0; for (let k = 0; k < r; k++) p += w[k] * w[k];
    out[j] = p;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- sparse Gram + Cholesky

/** reverse Cuthill–McKee: an ordering of a graph's nodes that keeps neighbours close (a narrow envelope) */
export function rcm(n: number, adj: number[][]): Int32Array {
  const deg = adj.map((a) => a.length);
  const seen = new Uint8Array(n), order: number[] = [];
  const byDeg = Array.from({ length: n }, (_, i) => i).sort((a, b) => deg[a] - deg[b]);
  for (const start0 of byDeg) {
    if (seen[start0]) continue;
    // a pseudo-peripheral start: walk to the far end of a breadth-first search twice
    let start = start0;
    for (let pass = 0; pass < 2; pass++) {
      const lvl = new Map<number, number>([[start, 0]]), q = [start];
      let far = start;
      for (let h = 0; h < q.length; h++) {
        const u = q[h];
        for (const v of adj[u]) if (!seen[v] && !lvl.has(v)) { lvl.set(v, lvl.get(u)! + 1); q.push(v); }
        if (lvl.get(u)! > lvl.get(far)! || (lvl.get(u) === lvl.get(far) && deg[u] < deg[far])) far = u;
      }
      start = far;
    }
    const q = [start]; seen[start] = 1;
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      const nb = adj[u].filter((v) => !seen[v]).sort((a, b) => deg[a] - deg[b]);
      for (const v of nb) { seen[v] = 1; q.push(v); }
    }
    order.push(...q);
  }
  order.reverse();
  return Int32Array.from(order);
}

/**
 * G = A·Aᵀ (`dual`, size m) or Aᵀ·A (size n) for a fixed sparsity pattern of A, rebuilt from new values of A and
 * factored as G + λI = L·Lᵀ in an envelope after a reverse Cuthill–McKee ordering. Build once per pattern; `solve`
 * as often as the values change.
 */
export class SparseGram {
  readonly size: number;
  private perm: Int32Array;      // new → old
  private inv: Int32Array;       // old → new
  private first: Int32Array;     // first column of each (new) row in the envelope
  private off: Int32Array;       // where each row starts in `env`
  private env: Float64Array;     // L, row by row
  /** for each product term: the two entries of A it multiplies and where it lands in `env` */
  private ta: Int32Array; private tb: Int32Array; private tp: Int32Array;
  private diag: Int32Array;      // where each row's diagonal is in `env`
  private tmp: Float64Array;

  constructor(private A: CSR, readonly dual: boolean) {
    const { m, n, ptr, cols } = A;
    const size = (this.size = dual ? m : n);
    // groups whose members pair up: for A·Aᵀ the rows sharing a column, for Aᵀ·A the columns sharing a row
    const groups: number[][] = []; // each: entry indices into A (vals)
    if (dual) {
      const byCol: number[][] = Array.from({ length: n }, () => []);
      for (let i = 0; i < m; i++) for (let k = ptr[i]; k < ptr[i + 1]; k++) byCol[cols[k]].push(k);
      for (const g of byCol) if (g.length) groups.push(g);
    } else {
      for (let i = 0; i < m; i++) { const g: number[] = []; for (let k = ptr[i]; k < ptr[i + 1]; k++) g.push(k); if (g.length) groups.push(g); }
    }
    // which index of G each entry stands for
    const rowOf = new Int32Array(ptr[m]);
    for (let i = 0; i < m; i++) for (let k = ptr[i]; k < ptr[i + 1]; k++) rowOf[k] = i;
    const idx = (k: number) => (dual ? rowOf[k] : cols[k]);
    const adjSet: Set<number>[] = Array.from({ length: size }, () => new Set());
    for (const g of groups) for (let a = 0; a < g.length; a++) for (let b = a + 1; b < g.length; b++) {
      const i = idx(g[a]), j = idx(g[b]);
      if (i !== j) { adjSet[i].add(j); adjSet[j].add(i); }
    }
    const adj = adjSet.map((s) => [...s]);
    this.perm = rcm(size, adj);
    this.inv = new Int32Array(size);
    for (let i = 0; i < size; i++) this.inv[this.perm[i]] = i;
    this.first = new Int32Array(size);
    for (let i = 0; i < size; i++) {
      let f = i;
      for (const j of adj[this.perm[i]]) { const nj = this.inv[j]; if (nj < f) f = nj; }
      this.first[i] = f;
    }
    this.off = new Int32Array(size + 1);
    for (let i = 0; i < size; i++) this.off[i + 1] = this.off[i] + (i - this.first[i] + 1);
    this.env = new Float64Array(this.off[size]);
    this.diag = new Int32Array(size);
    for (let i = 0; i < size; i++) this.diag[i] = this.off[i] + (i - this.first[i]);
    const ta: number[] = [], tb: number[] = [], tp: number[] = [];
    for (const g of groups) for (let a = 0; a < g.length; a++) for (let b = a; b < g.length; b++) {
      let i = this.inv[idx(g[a])], j = this.inv[idx(g[b])];
      if (i < j) [i, j] = [j, i];
      // (within a group every entry stands for a different index of G: a row of A never repeats a column)
      ta.push(g[a]); tb.push(g[b]);
      tp.push(this.off[i] + (j - this.first[i]));
    }
    this.ta = Int32Array.from(ta); this.tb = Int32Array.from(tb); this.tp = Int32Array.from(tp);
    this.tmp = new Float64Array(size);
  }

  /** G's diagonal (before damping), for choosing the damping's scale */
  diagonal(): Float64Array {
    const d = new Float64Array(this.size), v = this.A.vals;
    this.fill(v, 0);
    for (let i = 0; i < this.size; i++) d[this.perm[i]] = this.env[this.diag[i]];
    return d;
  }

  private fill(v: Float64Array, lambda: number) {
    const env = this.env; env.fill(0);
    const { ta, tb, tp } = this;
    for (let t = 0; t < ta.length; t++) env[tp[t]] += v[ta[t]] * v[tb[t]];
    if (lambda) for (let i = 0; i < this.size; i++) env[this.diag[i]] += lambda;
  }

  /** factor G + λI with A's current values; false if it isn't positive definite (raise λ and try again) */
  factor(lambda: number): boolean {
    this.fill(this.A.vals, lambda);
    const { env, off, first, size } = this;
    for (let i = 0; i < size; i++) {
      const fi = first[i], oi = off[i];
      for (let j = fi; j <= i; j++) {
        const fj = first[j], oj = off[j];
        let s = env[oi + (j - fi)];
        const k0 = fi > fj ? fi : fj;
        for (let k = k0; k < j; k++) s -= env[oi + (k - fi)] * env[oj + (k - fj)];
        if (j < i) env[oi + (j - fi)] = s / env[oj + (j - fj)];
        else {
          if (!(s > 0) || !isFinite(s)) return false;
          env[oi + (j - fi)] = Math.sqrt(s);
        }
      }
    }
    return true;
  }

  /** x = (G + λI)⁻¹ b, with the last factorisation (b and x in the original numbering; x may be b) */
  solve(b: Float64Array, x: Float64Array) {
    const { env, off, first, size, perm, tmp } = this;
    for (let i = 0; i < size; i++) tmp[i] = b[perm[i]];
    // L y = b
    for (let i = 0; i < size; i++) {
      const fi = first[i], oi = off[i];
      let s = tmp[i];
      for (let k = fi; k < i; k++) s -= env[oi + (k - fi)] * tmp[k];
      tmp[i] = s / env[oi + (i - fi)];
    }
    // Lᵀ x = y
    for (let i = size - 1; i >= 0; i--) {
      const fi = first[i], oi = off[i];
      tmp[i] /= env[oi + (i - fi)];
      const xi = tmp[i];
      for (let k = fi; k < i; k++) tmp[k] -= env[oi + (k - fi)] * xi;
    }
    for (let i = 0; i < size; i++) x[perm[i]] = tmp[i];
  }
}
