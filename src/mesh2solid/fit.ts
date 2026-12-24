// Analytic primitive fitting and distance evaluation (ported from Unfacet's fit.py).
//   plane    {origin, normal}
//   cylinder {origin, axis, radius}
//   cone     {apex, axis, angle}            (axis points from the apex into the cone; angle = half-angle)
//   sphere   {center, radius}
//   torus    {center, axis, major, minor}
//   thread   a helical band, written to the solid as its crest cylinder
import {
  type Pts, type V3, add, addScaled, choose, cross, dot, eigh3, fitCircle2d, gather, len, lstsq, mean, perpBasis, ptpMax,
  scale, scatter, solve, sub, unit, hyp } from "./la";

export type Model =
  | { type: "plane"; origin: V3; normal: V3 }
  | { type: "cylinder"; origin: V3; axis: V3; radius: number }
  | { type: "cone"; apex: V3; axis: V3; angle: number }
  | { type: "sphere"; center: V3; radius: number }
  | { type: "torus"; center: V3; axis: V3; major: number; minor: number }
  | ThreadModel;
export interface ThreadModel {
  type: "thread"; origin: V3; axis: V3; major: number; minor: number; pitch: number; length: number;
  internal: boolean; rightHand: boolean; designation: string | null; radius: number;
}
export type Kind = Model["type"];
export const ORDER = ["plane", "cylinder", "cone", "sphere", "torus"] as const;
export type Analytic = (typeof ORDER)[number];

// ---------------------------------------------------------------- distances
/** signed distance of one point to the model surface (positive along the model's normal) */
export function distance1(m: Model, x: number, y: number, z: number): number {
  switch (m.type) {
    case "plane": return (x - m.origin[0]) * m.normal[0] + (y - m.origin[1]) * m.normal[1] + (z - m.origin[2]) * m.normal[2];
    case "sphere": return hyp(x - m.center[0], y - m.center[1], z - m.center[2]) - m.radius;
    case "cylinder": case "thread": {
      const a = m.axis, vx = x - m.origin[0], vy = y - m.origin[1], vz = z - m.origin[2];
      const h = vx * a[0] + vy * a[1] + vz * a[2];
      const rho = hyp(vx - h * a[0], vy - h * a[1], vz - h * a[2]);
      if (m.type === "cylinder") return rho - m.radius;
      const lo = m.minor / 2, hi = m.major / 2;
      return rho < lo ? rho - lo : rho > hi ? rho - hi : 0;
    }
    case "cone": {
      const a = m.axis, vx = x - m.apex[0], vy = y - m.apex[1], vz = z - m.apex[2];
      const h = vx * a[0] + vy * a[1] + vz * a[2];
      const rho = hyp(vx - h * a[0], vy - h * a[1], vz - h * a[2]);
      return rho * Math.cos(m.angle) - h * Math.sin(m.angle);
    }
    case "torus": {
      const a = m.axis, vx = x - m.center[0], vy = y - m.center[1], vz = z - m.center[2];
      const h = vx * a[0] + vy * a[1] + vz * a[2];
      const rho = hyp(vx - h * a[0], vy - h * a[1], vz - h * a[2]);
      return hyp(rho - m.major, h) - m.minor;
    }
  }
}
export const distanceP = (m: Model, p: ArrayLike<number>) => distance1(m, p[0], p[1], p[2]);
/** max |distance| over a point set */
export function maxDist(m: Model, P: Pts): number {
  let best = 0;
  for (let i = 0; i < P.length; i += 3) { const d = Math.abs(distance1(m, P[i], P[i + 1], P[i + 2])); if (d > best) best = d; }
  return best;
}

/** unit normal (direction of increasing signed distance) near a point */
export function normalAt(m: Model, p: ArrayLike<number>): V3 {
  switch (m.type) {
    case "plane": return m.normal;
    case "sphere": return unit(sub(p, m.center));
    case "cylinder": case "thread": {
      const v = sub(p, m.origin); return unit(addScaled(v, m.axis, -dot(v, m.axis)));
    }
    case "cone": {
      const v = sub(p, m.apex), h = dot(v, m.axis);
      const radial = unit(addScaled(v, m.axis, -h));
      return addScaled(scale(radial, Math.cos(m.angle)), m.axis, -Math.sin(m.angle));
    }
    case "torus": {
      const v = sub(p, m.center), h = dot(v, m.axis);
      const radial = unit(addScaled(v, m.axis, -h));
      const spine = addScaled(m.center, radial, m.major);
      return unit(sub(p, spine));
    }
  }
}

/** closest point on the surface */
export function project(m: Model, p: ArrayLike<number>): V3 {
  let q = addScaled(p, normalAt(m, p), -distanceP(m, p));
  if (m.type === "torus") q = addScaled(q, normalAt(m, q), -distanceP(m, q));
  return q;
}

// ---------------------------------------------------------------- Levenberg–Marquardt
const SPHERE = 0, CYLINDER = 1, CONE = 2, TORUS = 3;

export function residuals(code: number, x: number[], P: Pts, out: Float64Array) {
  const n = P.length / 3;
  if (code === SPHERE) {
    for (let i = 0; i < n; i++) out[i] = hyp(P[3 * i] - x[0], P[3 * i + 1] - x[1], P[3 * i + 2] - x[2]) - x[3];
    return;
  }
  let ax = x[3], ay = x[4], az = x[5];
  const l = hyp(ax, ay, az) || 1; ax /= l; ay /= l; az /= l;
  const c6 = Math.cos(x[6]), s6 = Math.sin(x[6]);
  for (let i = 0; i < n; i++) {
    const vx = P[3 * i] - x[0], vy = P[3 * i + 1] - x[1], vz = P[3 * i + 2] - x[2];
    const h = vx * ax + vy * ay + vz * az;
    const rho = hyp(vx - h * ax, vy - h * ay, vz - h * az);
    if (code === CYLINDER) out[i] = rho - x[6];
    else if (code === CONE) out[i] = rho * c6 - h * s6;
    else out[i] = hyp(rho - x[6], h) - x[7];
  }
}

/**
 * JᵀJ and Jᵀr at x, with the residuals' exact derivatives (the axis is used normalised, so its derivative is projected
 * off the axis and divided by its length). One pass over the points instead of one per parameter.
 */
export function normalEquations(code: number, x: number[], P: Pts, A: Float64Array, g: Float64Array) {
  const n = P.length / 3, m = x.length;
  A.fill(0); g.fill(0);
  if (code === SPHERE) {
    // (∂r/∂c = −(p−c)/|p−c|, ∂r/∂R = −1: the 4×4 sums written out)
    let a00 = 0, a01 = 0, a02 = 0, a11 = 0, a12 = 0, a22 = 0, s0 = 0, s1 = 0, s2 = 0, g0 = 0, g1 = 0, g2 = 0, g3 = 0;
    for (let i = 0; i < n; i++) {
      const dx = P[3 * i] - x[0], dy = P[3 * i + 1] - x[1], dz = P[3 * i + 2] - x[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-300, id = 1 / d;
      const j0 = -dx * id, j1 = -dy * id, j2 = -dz * id, r = d - x[3];
      a00 += j0 * j0; a01 += j0 * j1; a02 += j0 * j2; a11 += j1 * j1; a12 += j1 * j2; a22 += j2 * j2;
      s0 -= j0; s1 -= j1; s2 -= j2;
      g0 += j0 * r; g1 += j1 * r; g2 += j2 * r; g3 -= r;
    }
    A[0] = a00; A[1] = a01; A[2] = a02; A[3] = s0; A[5] = a11; A[6] = a12; A[7] = s1; A[10] = a22; A[11] = s2; A[15] = n;
    g[0] = g0; g[1] = g1; g[2] = g2; g[3] = g3;
  } else {
    const j = new Float64Array(m);
    let ax = x[3], ay = x[4], az = x[5];
    const l = hyp(ax, ay, az) || 1; ax /= l; ay /= l; az /= l;
    const il = 1 / l;
    const c6 = Math.cos(x[6]), s6 = Math.sin(x[6]);
    for (let i = 0; i < n; i++) {
      const vx = P[3 * i] - x[0], vy = P[3 * i + 1] - x[1], vz = P[3 * i + 2] - x[2];
      const h = vx * ax + vy * ay + vz * az;
      const wx = vx - h * ax, wy = vy - h * ay, wz = vz - h * az;
      const rho = Math.sqrt(wx * wx + wy * wy + wz * wz), ir = rho > 1e-300 ? 1 / rho : 0;
      let r: number, ko: number, ka: number, kw: number; // ∂r/∂o = ko·w/ρ + ka·a ; ∂r/∂A = kw·w/|A|
      if (code === CYLINDER) {
        r = rho - x[6]; ko = -1; ka = 0; kw = -h * ir; j[6] = -1;
      } else if (code === CONE) {
        r = rho * c6 - h * s6; ko = -c6; ka = s6; kw = -c6 * h * ir - s6; j[6] = -rho * s6 - h * c6;
      } else {
        const e = rho - x[6], q = Math.sqrt(e * e + h * h), iq = q > 1e-300 ? 1 / q : 0;
        r = q - x[7]; ko = -e * iq; ka = -h * iq; kw = h * x[6] * iq * ir; j[6] = -e * iq; j[7] = -1;
      }
      // (w/ρ is the unit radial direction; kw already carries the 1/ρ it needs)
      j[0] = ko * wx * ir + ka * ax; j[1] = ko * wy * ir + ka * ay; j[2] = ko * wz * ir + ka * az;
      j[3] = kw * wx * il; j[4] = kw * wy * il; j[5] = kw * wz * il;
      for (let p = 0; p < m; p++) {
        const jp = j[p];
        g[p] += jp * r;
        const row = p * m;
        for (let q = p; q < m; q++) A[row + q] += jp * j[q];
      }
    }
  }
  for (let p = 0; p < m; p++) for (let q = 0; q < p; q++) A[p * m + q] = A[q * m + p];
}

/**
 * The distance a fit has to come within to be any use (set by `bestFit` and `withGoal` around their fits): once the
 * root-mean-square distance is several times that and barely falling, the fit can't pass its check — the largest
 * distance is never below the mean — so it stops there instead of iterating on (most fits tried in segmenting are of
 * the wrong kind of surface, and those were most of its time).
 */
let goal = 0;
export function withGoal<T>(tol: number, f: () => T): T { const was = goal; goal = tol; try { return f(); } finally { goal = was; } }

function lm(code: number, x0: number[], P: Pts, iters = 25): number[] {
  const m = x0.length, n = P.length / 3;
  let x = x0.slice();
  let r = new Float64Array(n);
  residuals(code, x, P, r);
  let cost = 0; for (let i = 0; i < n; i++) cost += r[i] * r[i];
  let rn = new Float64Array(n);
  let lam = 1e-3;
  const A = new Float64Array(m * m), g = new Float64Array(m), M = new Array<number>(m * m), b = new Array<number>(m);
  const xn = new Array<number>(m);
  const g2 = goal * goal * n;
  for (let it = 0; it < iters; it++) {
    normalEquations(code, x, P, A, g);
    // (how long the axis's three numbers are means nothing to the residuals: left free, it took steps of half its length, which bent the turn that
    // came with them, and a fit of thirty corners crept: a bevel's cone 0.013 mm off after 25 steps, up to v0.27. Held, five steps are exact)
    if (code !== SPHERE) { const K = A[3 * m + 3] + A[4 * m + 4] + A[5 * m + 5] + 1e-12, l2 = x[3] * x[3] + x[4] * x[4] + x[5] * x[5] || 1; for (let p = 3; p < 6; p++) for (let q = 3; q < 6; q++) A[p * m + q] += (K * x[p] * x[q]) / l2; }
    let improved = false, done = false;
    const before = cost;
    for (let inner = 0; inner < 10; inner++) {
      for (let k = 0; k < m * m; k++) M[k] = A[k];
      for (let k = 0; k < m; k++) { M[k * m + k] += lam * (A[k * m + k] + 1e-12); b[k] = -g[k]; }
      const dx = solve(M, b, m);
      if (!dx) { lam *= 10; continue; }
      for (let k = 0; k < m; k++) xn[k] = x[k] + dx[k];
      residuals(code, xn, P, rn);
      let cn = 0; for (let i = 0; i < n; i++) cn += rn[i] * rn[i];
      if (Number.isFinite(cn) && cn < cost) {
        // (settled: the step bought next to nothing — a fit that won't pass stops here too, instead of creeping on)
        done = cost - cn < 1e-8 * cost + 1e-16;
        x = xn.slice(); const t = r; r = rn; rn = t; cost = cn;
        if (code !== SPHERE) { const l = hyp(x[3], x[4], x[5]) || 1; x[3] /= l; x[4] /= l; x[5] /= l; }
        lam = Math.max(lam / 5, 1e-12); improved = true; break;
      }
      lam *= 10;
    }
    if ((globalThis as any).LMDBG) console.log("  it", it, "cost", cost.toExponential(3), "lam", lam.toExponential(1), improved, done);
    if (!improved || done) break;
    // (hopeless: still far off on average after a few steps, and hardly moving)
    if ((globalThis as any).NOGOAL !== 1 && g2 > 0 && it >= 4 && ((cost > 25 * g2 && before - cost < 0.1 * before) || (it >= 8 && cost > 4 * g2 && before - cost < 0.02 * before))) break;
  }
  return x;
}

// ---------------------------------------------------------------- fitting
function subsample(P: Pts, n = 400): Pts {
  const k = P.length / 3; if (k <= n) return P;
  const idx = new Int32Array(n); for (let i = 0; i < n; i++) idx[i] = Math.floor((i * (k - 1)) / (n - 1));
  return gather(P, idx);
}

export function fitPlane(P: Pts): Model {
  const c = mean(P);
  const { V } = eigh3(scatter(P, c));
  return { type: "plane", origin: c, normal: V[0] };
}

export function fitSphere(P: Pts): Model | null {
  const n = P.length / 3; if (n < 4) return null;
  const c0 = mean(P);
  const sol = lstsq(n, 4, (i, r) => {
    const x = P[3 * i] - c0[0], y = P[3 * i + 1] - c0[1], z = P[3 * i + 2] - c0[2];
    r[0] = 2 * x; r[1] = 2 * y; r[2] = 2 * z; r[3] = 1; return x * x + y * y + z * z;
  });
  if (!sol) return null;
  const c: V3 = [sol[0] + c0[0], sol[1] + c0[1], sol[2] + c0[2]];
  const rr = Math.sqrt(Math.max(sol[3] + sol[0] * sol[0] + sol[1] * sol[1] + sol[2] * sol[2], 1e-18));
  if (n < 8) return { type: "sphere", center: c, radius: rr };
  const x = lm(SPHERE, [...c, rr], P);
  return { type: "sphere", center: [x[0], x[1], x[2]], radius: Math.abs(x[3]) };
}

function cylFromAxis(P: Pts, a: V3): { o: V3; r: number } | null {
  const [u, v] = perpBasis(a);
  const n = P.length / 3, X = new Float64Array(2 * n);
  let h = 0;
  for (let i = 0; i < n; i++) {
    const p = [P[3 * i], P[3 * i + 1], P[3 * i + 2]];
    X[2 * i] = dot(p, u); X[2 * i + 1] = dot(p, v); h += dot(p, a);
  }
  const c = fitCircle2d(X); if (!c) return null;
  return { o: addScaled(add(scale(u, c.c[0]), scale(v, c.c[1])), a, h / n), r: c.r };
}

/**
 * The same kind of surface turned onto axis `a` (a tiny turn, to line it up with the part's own directions), refitted
 * to the points V where that matters: a cylinder or thread keeps its height and finds its centre again.
 */
export function withAxis<T extends Model | ThreadModel>(m: T, a: V3, V: Pts): T {
  const o: any = { ...m };
  const flip = (x: V3): V3 => (dot(x, (m as any).axis) < 0 ? scale(x, -1) : x);
  const ax = flip(a);
  if (m.type === "cylinder" || m.type === "thread") {
    const g = cylFromAxis(V, ax); if (!g) return m;
    const h0 = dot(m.origin, ax), hg = dot(g.o, ax);
    o.origin = addScaled(g.o, ax, h0 - hg);
    o.axis = ax;
    if (m.type === "cylinder") o.radius = g.r;
    return o;
  }
  if (m.type === "cone" || m.type === "torus") { o.axis = ax; return o; }
  return m;
}

/** normals are perpendicular to the axis: the axis is the least eigenvector of NᵀN; the circle is fitted on `Pv` */
export function fitCylinder(C: Pts, N: Pts, Pv?: Pts): Model | null {
  const { V } = eigh3(scatter(N));
  const a = V[0];
  const P = Pv ?? C;
  const g = cylFromAxis(P, a); if (!g) return null;
  if (P.length / 3 < 12) return { type: "cylinder", origin: g.o, axis: a, radius: g.r };
  const x = lm(CYLINDER, [...g.o, ...a, g.r], subsample(P));
  const ax = unit([x[3], x[4], x[5]]);
  let o: V3 = [x[0], x[1], x[2]];
  o = addScaled(o, ax, meanAlong(P, o, ax));
  return { type: "cylinder", origin: o, axis: ax, radius: Math.abs(x[6]) };
}
function meanAlong(P: Pts, o: V3, a: V3) {
  let s = 0; const n = P.length / 3;
  for (let i = 0; i < n; i++) s += (P[3 * i] - o[0]) * a[0] + (P[3 * i + 1] - o[1]) * a[1] + (P[3 * i + 2] - o[2]) * a[2];
  return n ? s / n : 0;
}

const DEG = Math.PI / 180;
export function fitCone(P: Pts, N: Pts): Model | null {
  const n = P.length / 3; if (n < 3) return null;
  const nm = mean(N);
  let a = eigh3(scatter(N, nm)).V[0];
  let k = 0; for (let i = 0; i < n; i++) k += N[3 * i] * a[0] + N[3 * i + 1] * a[1] + N[3 * i + 2] * a[2];
  k /= n;
  if (Math.abs(k) < 0.02 || Math.abs(k) > 0.995) return null;
  // apex: every tangent plane passes through it
  const apex0 = lstsq(n, 3, (i, r) => { r[0] = N[3 * i]; r[1] = N[3 * i + 1]; r[2] = N[3 * i + 2]; return r[0] * P[3 * i] + r[1] * P[3 * i + 1] + r[2] * P[3 * i + 2]; });
  if (!apex0) return null;
  let apex = apex0 as V3;
  if (meanAlong(P, apex, a) < 0) a = scale(a, -1);
  let al = 0;
  for (let i = 0; i < n; i++) {
    const v = sub([P[3 * i], P[3 * i + 1], P[3 * i + 2]], apex), h = dot(v, a);
    al += Math.atan2(len(addScaled(v, a, -h)), h);
  }
  al /= n;
  if (n < 12) {
    al = Math.abs(al);
    if (!(0.5 * DEG < al && al < 89.5 * DEG)) return null;
    return { type: "cone", apex, axis: a, angle: al };
  }
  const x = lm(CONE, [...apex, ...a, al], subsample(P));
  let ax = unit([x[3], x[4], x[5]]); al = x[6];
  apex = [x[0], x[1], x[2]];
  if (meanAlong(P, apex, ax) < 0) { ax = scale(ax, -1); al = -al; }
  al = Math.abs(al) % Math.PI; if (al > Math.PI / 2) al = Math.PI - al;
  if (!(0.5 * DEG < al && al < 89.5 * DEG)) return null;
  return { type: "cone", apex, axis: ax, angle: al };
}

/** spine method: p − r·n lies on a circle for the right minor radius r */
function torusSpine(P: Pts, N: Pts, r: number): { score: number; c: V3; a: V3; R: number } {
  const n = P.length / 3, S = new Float64Array(P.length);
  for (let i = 0; i < P.length; i++) S[i] = P[i] - r * N[i];
  const c = mean(S);
  const { V } = eigh3(scatter(S, c));
  const a = V[0], v = V[1], u = V[2];
  const X = new Float64Array(2 * n);
  for (let i = 0; i < n; i++) {
    const d0 = S[3 * i] - c[0], d1 = S[3 * i + 1] - c[1], d2 = S[3 * i + 2] - c[2];
    X[2 * i] = d0 * u[0] + d1 * u[1] + d2 * u[2]; X[2 * i + 1] = d0 * v[0] + d1 * v[1] + d2 * v[2];
  }
  const cf = fitCircle2d(X);
  if (!cf) return { score: Infinity, c, a, R: 0 };
  let tot = 0;
  const cx = cf.c[0], cy = cf.c[1], cr = cf.r;
  for (let i = 0; i < n; i++) {
    const d0 = S[3 * i] - c[0], d1 = S[3 * i + 1] - c[1], d2 = S[3 * i + 2] - c[2];
    const rad = hyp(X[2 * i] - cx, X[2 * i + 1] - cy) - cr;
    tot += hyp(d0 * a[0] + d1 * a[1] + d2 * a[2], rad);
  }
  return { score: tot / n, c: add(add(c, scale(u, cf.c[0])), scale(v, cf.c[1])), a, R: cf.r };
}

/**
 * Spindle tori (the ring smaller than the tube: a big fillet round a thin post) are real, but a loose patch fits one
 * far too easily: they're only tried when gathering many pieces of one surface (see segment.ts mergeClusters).
 */
let spindle = false;
export function allowSpindle<T>(f: () => T): T { const was = spindle; spindle = true; try { return f(); } finally { spindle = was; } }

export function fitTorus(P0: Pts, N0: Pts, ext: number): Model | null {
  const n = P0.length / 3; if (n < 4) return null;
  // the tube's radius is searched for on a spread of the points (each try fits a circle through all it's given): the
  // rough search on a few dozen, the close one on up to 160; the fit that follows uses them all
  const spread = (k: number): [Pts, Pts] => {
    if (n <= k) return [P0, N0];
    const idx = new Int32Array(k); for (let i = 0; i < k; i++) idx[i] = Math.floor((i * (n - 1)) / (k - 1));
    return [gather(P0, idx), gather(N0, idx)];
  };
  const [Pc, Nc] = spread(48), [P, N] = spread(160);
  let best: [number, number] | null = null;
  for (const sgn of [1, -1]) for (let i = 0; i < 14; i++) {
    const r = sgn * ext * 1e-3 * Math.pow(2000, i / 13);
    const s = torusSpine(Pc, Nc, r).score;
    if (!best || s < best[0]) best = [s, r];
  }
  const r0 = best![1];
  let lo = Math.min(r0 * 0.75, r0 * 1.33), hi = Math.max(r0 * 0.75, r0 * 1.33);
  // golden-section search for the best minor radius
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo);
  let f1 = torusSpine(P, N, x1).score, f2 = torusSpine(P, N, x2).score;
  for (let it = 0; it < 40 && hi - lo > Math.abs(r0) * 1e-3; it++) {
    if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = torusSpine(P, N, x1).score; }
    else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = torusSpine(P, N, x2).score; }
  }
  const r = (lo + hi) / 2;
  const sp = torusSpine(P, N, r);
  const minor = Math.abs(r);
  if (n < 14) {
    if (sp.R <= minor * (spindle ? 0.15 : 1.0001)) return null;
    return { type: "torus", center: sp.c, axis: sp.a, major: sp.R, minor };
  }
  const x = lm(TORUS, [...sp.c, ...sp.a, sp.R, minor], subsample(P0));
  const R = Math.abs(x[6]), mi = Math.abs(x[7]);
  // (a "spindle" torus, its ring smaller than its tube, is real too: a fillet bigger than the round post it runs
  // round — only its outer part is ever used)
  if (R <= mi * (spindle ? 0.15 : 1.0001) || R < ext * 1e-4) return null;
  return { type: "torus", center: [x[0], x[1], x[2]], axis: unit([x[3], x[4], x[5]]), major: R, minor: mi };
}

export function fitType(t: Analytic, P: Pts, N: Pts, ext: number): Model | null {
  try {
    if (t === "plane") return fitPlane(P);
    if (t === "cylinder") return fitCylinder(P, N);
    if (t === "cone") return fitCone(P, N);
    if (t === "sphere") return fitSphere(P);
    return fitTorus(P, N, ext);
  } catch { return null; }
}

/**
 * How far a triangle's middle may sit off a curved surface. A CAD exporter cuts curved surfaces into flat facets
 * whose middles sag by its chord tolerance at most — so a curved model that needs more sag than that to pass
 * through some flat facets is really several flat faces. The mesh's own sag is measured before recognition
 * (see estimateSag); 0.3 mm stands in until then.
 */
let sagCap = 0.3;
/** how far a facet of a flat face may tilt from it */
let flatAngle = (1.5 * Math.PI) / 180;
export function setFlatAngle(deg: number) { flatAngle = (deg * Math.PI) / 180; }
export function setSagCap(v: number) { sagCap = v; }
export const centroidCap = (tol: number) => Math.max(2 * tol, sagCap);

/** how far off a rod's, cone's or ball's surface the middle of a facet 25° wide is, 0.3 mm at the most: past that they're flat sides */
function wideCap(m: Model, C: Pts, i: number): number {
  const r = m.type === "cylinder" || m.type === "sphere" ? m.radius : m.type === "cone" ? (() => { const v = sub([C[i], C[i + 1], C[i + 2]], m.apex); return len(addScaled(v, m.axis, -dot(v, m.axis))); })() : 0;
  return Math.min(0.3, 0.0237 * r);
}
/** does `m` explain a region's vertices V and triangle centroids / normals C, N? */
export function check(m: Model | null, V: Pts, C: Pts, N: Pts, tol: number, maxAngle: number, /** how far off a triangle's middle may be */ cap = centroidCap(tol)): boolean {
  if (!m) return false;
  let out = 0; for (let i = 0; i < V.length; i += 3) { const d = Math.abs(distance1(m, V[i], V[i + 1], V[i + 2])); if (d > tol) return false; if (d > out) out = d; }
  if (m.type === "plane" && C.length) {
    // a flat face's facets all face exactly its way; a gently bending strip next to it (the start of a fillet, say)
    // can stay within the distance tolerance, but never within this
    const cf = Math.cos(flatAngle);
    for (let i = 0; i < N.length; i += 3) if (Math.abs(m.normal[0] * N[i] + m.normal[1] * N[i + 1] + m.normal[2] * N[i + 2]) < cf) return false;
  }
  if (C.length) {
    const ca = Math.cos(maxAngle);
    for (let i = 0; i < C.length; i += 3) {
      const nm = normalAt(m, [C[i], C[i + 1], C[i + 2]]);
      if (Math.abs(nm[0] * N[i] + nm[1] * N[i + 1] + nm[2] * N[i + 2]) < ca) return false;
    }
    // triangle interiors must stay near the surface too: a curved model can pass through every vertex of a few long
    // flat facets, while real CAD tessellations keep their chord sag far below this
    if (m.type !== "plane") {
      let most = 0, at = 0, wide = false; const off = new Float64Array(C.length / 3);
      for (let i = 0; i < C.length; i += 3) { const d = (off[i / 3] = Math.abs(distance1(m, C[i], C[i + 1], C[i + 2]))); if (d > cap) { if (out > tol / 4 || d > wideCap(m, C, i)) return false; wide = true; } if (d > most) { most = d; at = i; } }
      const turned = (i: number, j: number, c: number) => Math.abs(N[i] * N[j] + N[i + 1] * N[j + 1] + N[i + 2] * N[j + 2]) < c;
      // (one wide flat face with a narrow strip either side, the first of the rounds along its edges, always fits inside some huge round: a round
      // face's widest facets don't all face one way)
      if (most > 4 * tol && C.length >= 9) {
        let some = false, any = false; for (let i = 0; i < C.length && !some; i += 3) if (turned(i, at, 0.99998)) { any = true; some = off[i / 3] > most / 3; }
        if (any && !some) return false;
      }
      // (a rod's side cut wide beside a rounded end cut fine: further off than most of the mesh, but four facets or more of it are, each facing its own way)
      if (wide) { const ways = [at]; for (let i = 0; i < C.length && ways.length < 4; i += 3) if (off[i / 3] > most / 3 && ways.every((j) => turned(i, j, 0.9986))) ways.push(i); if (ways.length < 4) return false; }
    }
  }
  return true;
}

/** reject numerically silly models, judged against the size of the region being fitted */
export function sanity(m: Model | null, ext: number, centre?: V3): boolean {
  if (!m) return false;
  ext = Math.max(ext, 1e-9);
  if (m.type === "cylinder" || m.type === "sphere") return m.radius < ext * 50;
  if (m.type === "torus") return m.major < ext * 5 && m.minor < ext * 5 && (m.major > m.minor * 1.0001 || (spindle && m.major > m.minor * 0.15 && m.minor < ext * 2));
  if (m.type === "cone") return len(sub(m.apex, centre ?? [0, 0, 0])) < ext * 200;
  return true;
}

/** fit the simplest primitive (in `types` order) that explains the data */
export function bestFit(V: Pts, C: Pts, N: Pts, tol: number, maxAngle: number, types: readonly Analytic[] = ORDER, sample = 800): Model | null {
  if (V.length / 3 < 3) return null;
  return withGoal(tol, () => bestFitIn(V, C, N, tol, maxAngle, types, sample));
}
function bestFitIn(V: Pts, C: Pts, N: Pts, tol: number, maxAngle: number, types: readonly Analytic[], sample: number): Model | null {
  const ext = ptpMax(V);
  const centre = mean(V);
  const nv = V.length / 3, nc = C.length / 3;
  const Vs = nv <= sample ? V : gather(V, choose(nv, sample, 0));
  let Cs = C, Ns = N;
  if (nc > sample) { const i = choose(nc, sample, 1); Cs = gather(C, i); Ns = gather(N, i); }
  for (const t of ORDER) {
    if (!types.includes(t)) continue;
    let m: Model | null = null;
    if (t === "plane") m = fitPlane(Vs);
    else if (t === "cylinder") {
      if (Cs.length / 3 < 2) continue;
      const m0 = fitCylinder(Cs, Ns, Vs); if (!m0) continue;
      // (fitCylinder has fitted it to these very points already)
      m = m0;
    } else if (t === "cone" || t === "torus") {
      if (Cs.length / 3 < 3) continue;
      const m0 = fitType(t, Cs, Ns, ext); if (!m0) continue;
      m = refine(m0, Vs);
    } else m = fitType(t, Vs, Ns, ext);
    if (sanity(m, ext, centre) && check(m, V, C, N, tol, maxAngle)) return clean(m!);
  }
  return null;
}

/** a cone whose tip is one of the corners: that says where it is, and the others' directions from it lie in a plane square to its axis.
 *  (Close to the tip a corner's distance from the cone has a kink in it, which the usual fit gets stuck on, 0.005 mm short.) */
function fromTip(m: Extract<Model, { type: "cone" }>, P: Pts): Model | null {
  const off = (i: number) => hyp(P[i] - m.apex[0], P[i + 1] - m.apex[1], P[i + 2] - m.apex[2]); let at = -1, near = Infinity, far = 0;
  for (let i = 0; i < P.length; i += 3) { const d = off(i); if (d < near) { near = d; at = i; } far = Math.max(far, d); }
  if (!(near < 0.02 * far)) return null;
  const o: V3 = [P[at], P[at + 1], P[at + 2]], D: number[] = [];
  for (let i = 0; i < P.length; i += 3) { const v = sub([P[i], P[i + 1], P[i + 2]], o), l = len(v); if (l > 0.02 * far) D.push(v[0] / l, v[1] / l, v[2] / l); }
  if (D.length < 12) return null;
  let a = (fitPlane(Float64Array.from(D)) as Extract<Model, { type: "plane" }>).normal, k = 0; for (let i = 0; i < D.length; i += 3) k += dot([D[i], D[i + 1], D[i + 2]], a); k /= D.length / 3;
  if (k < 0) { a = scale(a, -1); k = -k; }
  const al = Math.acos(Math.min(1, k)); return 0.5 * DEG < al && al < 89.5 * DEG ? { type: "cone", apex: o, axis: a, angle: al } : null;
}
/** least-squares refine an existing model on surface points P */
export function refine(m: Model, P0: Pts): Model {
  // (a quarter of a cone cut into eight facets has ten corners, its tip one of them: enough for its six numbers and four to spare)
  if (P0.length / 3 < (m.type === "cone" ? 9 : 12)) return m;
  const P = subsample(P0);
  try {
    if (m.type === "cylinder") {
      const x = lm(CYLINDER, [...m.origin, ...m.axis, m.radius], P);
      const ax = unit([x[3], x[4], x[5]]); const o: V3 = [x[0], x[1], x[2]];
      return { type: "cylinder", origin: addScaled(o, ax, meanAlong(P, o, ax)), axis: ax, radius: Math.abs(x[6]) };
    }
    if (m.type === "cone") {
      const tip = fromTip(m, P0), x = lm(CONE, [...m.apex, ...m.axis, m.angle], P);
      const c: Model = 0.5 * DEG < x[6] && x[6] < 89.5 * DEG ? { type: "cone", apex: [x[0], x[1], x[2]], axis: unit([x[3], x[4], x[5]]), angle: x[6] } : m;
      return tip && maxDist(tip, P0) <= maxDist(c, P0) ? tip : c;
    }
    if (m.type === "torus") {
      const x = lm(TORUS, [...m.center, ...m.axis, m.major, m.minor], P);
      // (a spindle torus stays one, an ordinary one stays ordinary)
      if (Math.abs(x[6]) <= (m.major > m.minor ? 1.0001 : 0.15) * Math.abs(x[7])) return m;
      return { type: "torus", center: [x[0], x[1], x[2]], axis: unit([x[3], x[4], x[5]]), major: Math.abs(x[6]), minor: Math.abs(x[7]) };
    }
    if (m.type === "sphere") return fitSphere(P) ?? m;
    if (m.type === "plane") return fitPlane(P);
  } catch { return m; }
  return m;
}

function snapDir(v: V3): V3 {
  const u = unit(v);
  // CAD parts are full of axis-aligned features: kill float noise so later booleans stay exact
  for (let i = 0; i < 3; i++) if (Math.abs(Math.abs(u[i]) - 1) < 1e-10) { const o: V3 = [0, 0, 0]; o[i] = Math.sign(u[i]); return o; }
  return unit(u.map((x) => (Math.abs(x) < 1e-10 ? 0 : x)) as V3);
}
/** snap direction noise */
export function clean<T extends Model>(m: T): T {
  const o: any = { ...m };
  if (o.axis) o.axis = snapDir(o.axis);
  if (o.normal) o.normal = snapDir(o.normal);
  return o;
}

/** are two models the same surface (within tol)? */
export function sameSurface(a: Model | null, b: Model | null, tol: number): boolean {
  if (!a || !b || a.type !== b.type) return false;
  const ang = (u: V3, v: V3) => Math.abs(dot(u, v));
  if (a.type === "plane" && b.type === "plane") return ang(a.normal, b.normal) > 0.9999 && Math.abs(dot(sub(b.origin, a.origin), a.normal)) < tol;
  if (a.type === "cylinder" && b.type === "cylinder") {
    if (ang(a.axis, b.axis) < 0.9999 || Math.abs(a.radius - b.radius) > tol) return false;
    const d = sub(b.origin, a.origin);
    return len(addScaled(d, a.axis, -dot(d, a.axis))) < tol;
  }
  if (a.type === "sphere" && b.type === "sphere") return Math.abs(a.radius - b.radius) < tol && len(sub(a.center, b.center)) < tol;
  if (a.type === "cone" && b.type === "cone") return dot(a.axis, b.axis) > 0.9999 && Math.abs(a.angle - b.angle) < 1e-3 && len(sub(a.apex, b.apex)) < tol * 5;
  if (a.type === "torus" && b.type === "torus")
    return ang(a.axis, b.axis) > 0.9999 && Math.abs(a.major - b.major) < tol && Math.abs(a.minor - b.minor) < tol && len(sub(a.center, b.center)) < tol;
  return false;
}

/** the surface actually written for a model (threads become their crest cylinder) */
export function exportModel(m: Model | null): Exclude<Model, ThreadModel> | null {
  if (!m) return null;
  if (m.type === "thread") return { type: "cylinder", origin: m.origin, axis: m.axis, radius: m.radius };
  return m;
}

/** move a point onto the common intersection of several surfaces (damped Gauss–Newton) */
/** two surfaces whose normals are within ~8° of each other are taken as meeting tangentially */
const TANGENT_COS = Math.cos((8 * Math.PI) / 180);
export function projectMulti(models: Model[], p0: ArrayLike<number>, iters = 30): V3 {
  let p: V3 = [p0[0], p0[1], p0[2]];
  if (!models.length) return p;
  if (models.length === 1) return project(models[0], p);
  // surfaces that meet tangentially (a fillet running into the next one) have no crossing to solve for — the
  // solve would shoot off along the seam. Keep one of each tangent bunch, then split the difference with the others
  const n0 = models.map((m) => normalAt(m, p));
  const keep: Model[] = [], tangent: Model[] = [];
  models.forEach((m, i) => { if (keep.some((_, j) => Math.abs(dot(n0[models.indexOf(keep[j])], n0[i])) > TANGENT_COS)) tangent.push(m); else keep.push(m); });
  if (tangent.length) {
    let q = projectMulti(keep, p, iters);
    if (!q.every(Number.isFinite)) return q;
    for (const m of tangent) { const r = project(m, q); q = [(q[0] + r[0]) / 2, (q[1] + r[1]) / 2, (q[2] + r[2]) / 2]; }
    return q;
  }
  const k = models.length;
  for (let it = 0; it < iters; it++) {
    const f = models.map((m) => distanceP(m, p));
    const J = models.map((m) => normalAt(m, p));
    const JJt = new Array(k * k);
    for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) JJt[a * k + b] = dot(J[a], J[b]) + (a === b ? 1e-9 : 0);
    const lam = solve(JJt, f, k);
    if (!lam) return [NaN, NaN, NaN];
    let dP: V3 = [0, 0, 0];
    for (let a = 0; a < k; a++) dP = addScaled(dP, J[a], -lam[a]);
    p = add(p, dP);
    if (Math.max(Math.abs(dP[0]), Math.abs(dP[1]), Math.abs(dP[2])) < 1e-10) break;
  }
  return p;
}

/** do two surfaces run into one another smoothly at `p`? */
export const smoothAt = (a: Model, b: Model, p: ArrayLike<number>) => Math.abs(dot(normalAt(a, p), normalAt(b, p))) > TANGENT_COS;
/**
 * The place near `p0` that's on all the surfaces, where those that run into one another smoothly touch (a wall and the
 * round it goes over into: sideways of the line they touch along, a point can be on neither and still look near enough).
 * null when there's no such place, or none of them run into one another.
 */
export function touchPoint(models: Model[], p0: ArrayLike<number>): V3 | null {
  const pairs: [Model, Model][] = []; models.forEach((a, i) => models.slice(0, i).forEach((b) => { if (smoothAt(a, b, p0)) pairs.push([a, b]); })); if (!pairs.length) return null;
  const F = (p: V3) => [...models.map((m) => distanceP(m, p)), ...pairs.flatMap(([a, b]) => cross(normalAt(a, p), normalAt(b, p)))]; let p: V3 = [p0[0], p0[1], p0[2]], f = F(p);
  for (let it = 0; it < 40; it++) {
    const h = 1e-6, J = [0, 1, 2].map((k) => { const a: V3 = [...p], b: V3 = [...p]; a[k] += h; b[k] -= h; const x = F(a), y = F(b); return x.map((v, i) => (v - y[i]) / (2 * h)); });
    const M = new Array(9), g = J.map((c) => c.reduce((s, v, i) => s + v * f[i], 0)); let tr = 0; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { M[3 * i + j] = J[i].reduce((s, v, q) => s + v * J[j][q], 0); if (i === j) tr += M[3 * i + j]; } for (let i = 0; i < 3; i++) M[4 * i] += 1e-12 * tr + 1e-30;
    const d = solve(M, g, 3); if (!d) return null; p = [p[0] - d[0], p[1] - d[1], p[2] - d[2]]; if (!p.every(Number.isFinite)) return null; f = F(p); if (Math.max(Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])) < 1e-12) break;
  }
  return f.every((v, i) => Math.abs(v) < (i < models.length ? 1e-8 : 1e-6)) ? p : null;
}

export { cross };
