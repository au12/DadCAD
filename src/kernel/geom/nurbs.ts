// NURBS curves and surfaces as plain data: what WASMLib's brepFromFaces builds faces from. Shared by the STEP reader
// (wasmlib/step.ts), the reader for OpenCascade's old BRep files (io/brep.ts goes through STEP) and mesh import's
// rebuilt solids (mesh2solid/brep.ts). Kernel-free: nothing here calls a kernel.
//
// - Curves and surfaces are clamped (knots p + 1 times over at each end), control points flat [x, y, z, …], weights
//   null when every weight is 1.
// - A face is a surface reaching a little past it, and loops of curves on it: the outer loop first, each running
//   anticlockwise seen from the material's outside; a seam (where a closed surface meets itself) listed twice.
import type { V3 } from "./api";

export interface Curve {
  p: number; U: number[]; P: number[]; W: number[] | null;
  /** only the stretch of the curve from `from` to `to` (points on it), `along` its own direction or against it */
  from?: V3; to?: V3; along?: boolean;
  /** what it is, when it's a circular or elliptical arc: cut in two it's two of them, not two splines */
  arc?: { f: Frame; rx: number; ry: number; a0: number; a1: number };
}
export interface Surface {
  p: number; q: number; U: number[]; V: number[]; nu: number; nv: number; P: number[]; W: number[] | null;
  /** turned about this axis, u going all the way round it: the same surface starts at any angle */
  axis?: { o: V3; z: V3 };
  /** a whole ball: any line through its middle is an axis of it */
  ball?: { o: V3; r: number };
  /** a whole ring, closed round its tube too (which starts at the angle phi) */
  ring?: { f: Frame; R: number; r: number; phi: number };
}
/** `ids` (one per curve): which edge of the part each is — the same edge in two faces has the same id (see seams.ts) */
export interface FaceSpec { surface: Surface; reversed: boolean; loops: { curves: Curve[]; senses: number[]; ids?: (number | string)[] }[] }

// ---------------------------------------------------------------- vectors
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: V3): V3 => { const l = len(a); return l > 0 ? mul(a, 1 / l) : [0, 0, 1]; };
export const anyPerp = (z: V3): V3 => unit(cross(z, Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));

/** a place: origin and three axes (x, y in the plane; z its normal; right-handed) */
export interface Frame { o: V3; x: V3; y: V3; z: V3 }
export const frameOf = (o: V3, z: V3, x?: V3): Frame => {
  const zz = unit(z);
  let xx = x ? sub(x, mul(zz, dot(x, zz))) : anyPerp(zz);
  if (len(xx) < 1e-12) xx = anyPerp(zz);
  xx = unit(xx);
  return { o, x: xx, y: cross(zz, xx), z: zz };
};

// ---------------------------------------------------------------- curves
/** a straight line from a to b */
export const lineCurve = (a: V3, b: V3): Curve => ({ p: 1, U: [0, 0, 1, 1], P: [...a, ...b], W: null });

/** a circular (or elliptical) arc from angle a0 to a1 (a1 > a0) as a rational quadratic, in frame f, radii rx, ry */
export function arc(f: Frame, rx: number, ry: number, a0: number, a1: number): Curve {
  const segs = Math.max(1, Math.ceil((a1 - a0) / (Math.PI / 2) - 1e-9));
  const d = (a1 - a0) / segs, w = Math.cos(d / 2);
  const at = (a: number, k = 1): V3 => add(f.o, add(mul(f.x, rx * Math.cos(a) * k), mul(f.y, ry * Math.sin(a) * k)));
  const P: number[] = [], W: number[] = [], U = [0, 0, 0];
  for (let s = 0; s < segs; s++) {
    const a = a0 + s * d;
    if (s === 0) { P.push(...at(a)); W.push(1); }
    P.push(...at(a + d / 2, 1 / w)); W.push(w);
    P.push(...at(a + d)); W.push(1);
    if (s < segs - 1) U.push((s + 1) / segs, (s + 1) / segs);
  }
  U.push(1, 1, 1);
  return { p: 2, U, P, W, arc: { f, rx, ry, a0, a1 } };
}

/** the circular arc from a through m to b (null when the three points lie on a line) */
export function arc3(a: V3, m: V3, b: V3): Curve | null {
  const ab = sub(b, a), am = sub(m, a), n = cross(ab, am), nn = dot(n, n);
  if (nn < 1e-24 * Math.max(1, dot(ab, ab) ** 2)) return null;
  const t = add(mul(cross(n, ab), dot(am, am)), mul(cross(am, n), dot(ab, ab)));
  const c = add(a, mul(t, 1 / (2 * nn)));
  const r = len(sub(a, c));
  // (a, m, b run anticlockwise about am × ab — the other way round from n — and so does the arc through them)
  const f = frameOf(c, mul(n, -1), sub(a, c));
  const ang = (q: V3) => { const d = sub(q, c); let x = Math.atan2(dot(d, f.y), dot(d, f.x)); if (x < 0) x += 2 * Math.PI; return x; };
  const am2 = ang(m), ab2 = ang(b);
  const end = ab2 > am2 ? ab2 : ab2 + 2 * Math.PI;
  return arc(f, r, r, 0, end);
}

/** the unit circle's rational control net (9 points, weights) and knots, for surfaces turned about an axis */
export const CIRCLE = (() => {
  const c = arc({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, 1, 1, 0, 2 * Math.PI);
  return { U: c.U, xy: Array.from({ length: c.W!.length }, (_, i) => [c.P[3 * i], c.P[3 * i + 1]]), W: c.W! };
})();

/** a curve run the other way */
export function reverse(c: Curve): Curve {
  const n = c.P.length / 3, P: number[] = [];
  for (let i = n - 1; i >= 0; i--) P.push(c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]);
  const a = c.U[0], b = c.U[c.U.length - 1];
  const out: Curve = { ...c, P, W: c.W ? c.W.slice().reverse() : null, U: c.U.map((k) => a + b - k).reverse() };
  if (c.from) { out.from = c.to; out.to = c.from; }
  // (an arc run the other way: the same circle seen from behind)
  if (c.arc) { const { f, rx, ry, a0, a1 } = c.arc; out.arc = { f: { o: f.o, x: f.x, y: mul(f.y, -1), z: mul(f.z, -1) }, rx, ry, a0: -a1, a1: -a0 }; }
  return out;
}

// ---------------------------------------------------------------- unclamped (periodic) B-splines
// A closed B-spline is often written with knots that don't start and end p + 1 times over. SMLib's NURBS are clamped,
// so the same shape is made clamped: the knots at the two ends of its domain inserted until they're there p times,
// and the control points beyond them dropped (The NURBS Book, A5.1).

/** knots that start and end p + 1 times over */
export function isClamped(U: number[], p: number) {
  const m = U.length - 1;
  for (let i = 1; i <= p; i++) if (U[i] !== U[0] || U[m - i] !== U[m]) return false;
  return true;
}
export const homogeneous = (P: number[], W: number[] | null) =>
  Array.from({ length: P.length / 3 }, (_, i) => { const w = W ? W[i] : 1; return W ? [P[3 * i] * w, P[3 * i + 1] * w, P[3 * i + 2] * w, w] : [P[3 * i], P[3 * i + 1], P[3 * i + 2]]; });
export const cartesian = (pts: number[][], rational: boolean) => ({
  P: pts.flatMap((q) => rational ? [q[0] / q[3], q[1] / q[3], q[2] / q[3]] : [q[0], q[1], q[2]]),
  W: rational ? pts.map((q) => q[3]) : null,
});
/** knot u put in once more (Boehm) */
function insertKnot(p: number, U: number[], pts: number[][], u: number) {
  let k = p;
  while (k < U.length - p - 2 && U[k + 1] <= u) k++;
  const out: number[][] = [];
  for (let i = 0; i <= pts.length; i++) {
    if (i <= k - p) out.push(pts[i]);
    else if (i > k) out.push(pts[i - 1]);
    else {
      const a = (u - U[i]) / (U[i + p] - U[i]);
      out.push(pts[i].map((x, d) => a * x + (1 - a) * pts[i - 1][d]));
    }
  }
  return { U: [...U.slice(0, k + 1), u, ...U.slice(k + 1)], pts: out };
}
/** clamped at its start: the domain's first knot p times, then the curve starts at the control point before them */
function clampStart(p: number, U: number[], pts: number[][]) {
  const a = U[p];
  let c = { U, pts };
  while (c.U.filter((k) => k === a).length < p) c = insertKnot(p, c.U, c.pts, a);
  const j = c.U.indexOf(a), s = c.U.filter((k) => k === a).length;
  const from = j + s - p - 1;
  return { U: [a, ...c.U.slice(from + 1)], pts: c.pts.slice(from) };
}
const flipped = (U: number[], pts: number[][]) => { const a = U[0], b = U[U.length - 1]; return { U: U.map((k) => a + b - k).reverse(), pts: pts.slice().reverse() }; };
/** the same curve with clamped knots */
export function clamp(p: number, U: number[], pts: number[][]) {
  let c = clampStart(p, U, pts);
  c = flipped(c.U, c.pts);
  c = clampStart(p, c.U, c.pts);
  return flipped(c.U, c.pts);
}

// ---------------------------------------------------------------- surfaces turned about an axis
/** a surface turned about frame f's z axis: profile points (distance from the axis, height) with weights, degree q
 *  and knots along the profile; u goes round the axis (from f.x), v along the profile */
export function turned(f: Frame, prof: [number, number][], wv: number[], q: number, V: number[]): Surface {
  const P: number[] = [], W: number[] = [];
  for (let i = 0; i < CIRCLE.xy.length; i++) {
    const [cx, cy] = CIRCLE.xy[i];
    for (let j = 0; j < prof.length; j++) {
      const [rho, h] = prof[j];
      P.push(...add(f.o, add(add(mul(f.x, rho * cx), mul(f.y, rho * cy)), mul(f.z, h))));
      W.push(CIRCLE.W[i] * wv[j]);
    }
  }
  const rational = W.some((w) => w !== 1);
  return { p: 2, q, U: CIRCLE.U, V, nu: CIRCLE.xy.length, nv: prof.length, P, W: rational ? W : null, axis: { o: f.o, z: f.z } };
}
/** a curve turned a full turn about the axis through o along z (u round the axis, v along the curve), starting
 *  `start` radians round from where the curve is */
export function revolve(c: Curve, o: V3, z: V3, start = 0): Surface {
  const n = c.P.length / 3, P: number[] = [], W: number[] = [];
  const cs = Math.cos(start), sn = Math.sin(start);
  for (let i = 0; i < CIRCLE.xy.length; i++) {
    const [cx0, cy0] = CIRCLE.xy[i];
    const cx = cx0 * cs - cy0 * sn, cy = cx0 * sn + cy0 * cs;
    for (let j = 0; j < n; j++) {
      const q: V3 = [c.P[3 * j], c.P[3 * j + 1], c.P[3 * j + 2]];
      const h = dot(sub(q, o), z), d = sub(sub(q, o), mul(z, h));
      P.push(...add(add(o, mul(z, h)), add(mul(d, cx), mul(cross(z, d), cy))));
      W.push(CIRCLE.W[i] * (c.W ? c.W[j] : 1));
    }
  }
  return { p: 2, q: c.p, U: CIRCLE.U, V: c.U, nu: CIRCLE.xy.length, nv: n, P, W, axis: { o, z } };
}

/**
 * Where a closed surface turned about frame f's axis should have its seam (the angle round the axis, from f.x) for a
 * face through `pts`: at the face's own seam when it has one (it goes all the way round), otherwise in the middle of
 * the widest stretch of angle the face doesn't reach — never through the face, which SMLib's trimming can't take.
 */
export function seamAngle(f: Frame, pts: V3[], seam?: V3 | null): number {
  const ang = (q: V3) => { const d = sub(q, f.o); return Math.atan2(dot(d, f.y), dot(d, f.x)); };
  if (seam) return ang(seam);
  return widestGap(pts.filter((q) => { const d = sub(q, f.o); return Math.hypot(dot(d, f.x), dot(d, f.y)) > 1e-9; }).map(ang));
}
/** the middle of the widest gap between angles round a circle (0 when there are none) */
export function widestGap(as: number[]): number {
  if (!as.length) return 0;
  const s = as.map((a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)).sort((a, b) => a - b);
  let best = -1, at = 0;
  for (let i = 0; i < s.length; i++) {
    const a = s[i], b = i + 1 < s.length ? s[i + 1] : s[0] + 2 * Math.PI;
    if (b - a > best) { best = b - a; at = (a + b) / 2; }
  }
  return at;
}
/** frame f turned `a` radians about its own z */
export const turnFrame = (f: Frame, a: number): Frame => {
  const x = add(mul(f.x, Math.cos(a)), mul(f.y, Math.sin(a)));
  return { o: f.o, x, y: cross(f.z, x), z: f.z };
};

/** a cylinder or cone (`tan`: of its half-angle, 0 for a cylinder) of radius r at f.o, from height v0 to v1 along f.z */
export function coneSurface(f: Frame, r: number, tan: number, v0: number, v1: number): Surface {
  return turned(f, [[r + v0 * tan, v0], [r + v1 * tan, v1]], [1, 1], 1, [0, 0, 1, 1]);
}
/** a ball of radius r round f.o (poles on f.z) between latitudes lat0 and lat1 (radians, −π/2…π/2) */
export function sphereSurface(f: Frame, r: number, lat0 = -Math.PI / 2, lat1 = Math.PI / 2): Surface {
  const h = arc({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, r, r, lat0, lat1);
  const prof: [number, number][] = [];
  for (let i = 0; i < h.W!.length; i++) prof.push([h.P[3 * i], h.P[3 * i + 1]]);
  const s = turned(f, prof, h.W!, 2, h.U);
  if (lat1 - lat0 > Math.PI - 1e-9) s.ball = { o: f.o, r };
  return s;
}
/** a torus round f.z (tube radius r, its middle R from the axis), the tube's angle from phi0 to phi1 (from its outside) */
export function torusSurface(f: Frame, R: number, r: number, phi0 = 0, phi1 = 2 * Math.PI): Surface {
  const c = arc({ o: [R, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, r, r, phi0, phi1);
  const prof: [number, number][] = [];
  for (let i = 0; i < c.W!.length; i++) prof.push([c.P[3 * i], c.P[3 * i + 1]]);
  const s = turned(f, prof, c.W!, 2, c.U);
  if (phi1 - phi0 > 2 * Math.PI - 1e-9) s.ring = { f, R, r, phi: phi0 };
  return s;
}
/** the angle round a torus's tube of a point (0 on the outside, π/2 on top) */
export function tubeAngle(f: Frame, R: number, q: V3): number {
  const d = sub(q, f.o), h = dot(d, f.z), rho = Math.hypot(dot(d, f.x), dot(d, f.y));
  return Math.atan2(h, rho - R);
}

/** a flat rectangle in frame f covering (u0…u1) × (v0…v1) */
export function planeSurface(f: Frame, u0: number, u1: number, v0: number, v1: number): Surface {
  const at = (u: number, v: number) => add(f.o, add(mul(f.x, u), mul(f.y, v)));
  return { p: 1, q: 1, U: [0, 0, 1, 1], V: [0, 0, 1, 1], nu: 2, nv: 2, P: [...at(u0, v0), ...at(u0, v1), ...at(u1, v0), ...at(u1, v1)], W: null };
}
/** a little room round a range (a tenth of it, and 1 mm) */
export const room = (lo: number, hi: number): [number, number] => { const m = 0.1 * (hi - lo) + 1; return [lo - m, hi + m]; };

// ---------------------------------------------------------------- evaluating
/** the knot span holding t (The NURBS Book A2.1) */
function span(U: number[], p: number, n: number, t: number) {
  if (t >= U[n + 1]) return n;
  if (t <= U[p]) return p;
  let lo = p, hi = n + 1, mid = (lo + hi) >> 1;
  while (t < U[mid] || t >= U[mid + 1]) { if (t < U[mid]) hi = mid; else lo = mid; mid = (lo + hi) >> 1; }
  return mid;
}
/** the non-zero basis functions at t (A2.2) */
function basis(U: number[], p: number, s: number, t: number): number[] {
  const N = [1], left = [0], right = [0];
  for (let j = 1; j <= p; j++) {
    left[j] = t - U[s + 1 - j]; right[j] = U[s + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) { const tmp = N[r] / (right[r + 1] + left[j - r]); N[r] = saved + right[r + 1] * tmp; saved = left[j - r] * tmp; }
    N[j] = saved;
  }
  return N;
}
/** the point on a curve at parameter t */
export function curveAt(c: Curve, t: number): V3 {
  const n = c.P.length / 3 - 1, s = span(c.U, c.p, n, t), N = basis(c.U, c.p, s, t);
  let x = 0, y = 0, z = 0, w = 0;
  for (let k = 0; k <= c.p; k++) {
    const i = s - c.p + k, wi = c.W ? c.W[i] : 1, b = N[k] * wi;
    x += b * c.P[3 * i]; y += b * c.P[3 * i + 1]; z += b * c.P[3 * i + 2]; w += b;
  }
  return [x / w, y / w, z / w];
}
/** the point on a surface at (u, v) */
export function surfaceAt(s: Surface, u: number, v: number): V3 {
  const su = span(s.U, s.p, s.nu - 1, u), sv = span(s.V, s.q, s.nv - 1, v);
  const Nu = basis(s.U, s.p, su, u), Nv = basis(s.V, s.q, sv, v);
  let x = 0, y = 0, z = 0, w = 0;
  for (let a = 0; a <= s.p; a++) for (let b = 0; b <= s.q; b++) {
    const i = su - s.p + a, j = sv - s.q + b, k = i * s.nv + j, wk = s.W ? s.W[k] : 1, f = Nu[a] * Nv[b] * wk;
    x += f * s.P[3 * k]; y += f * s.P[3 * k + 1]; z += f * s.P[3 * k + 2]; w += f;
  }
  return [x / w, y / w, z / w];
}

// ---------------------------------------------------------------- a curve cut into pieces
/** the parameter of the point on a curve closest to q (`about`: near this parameter only) */
export function closestOn(c: Curve, q: V3, about?: number): number {
  const a = c.U[0], b = c.U[c.U.length - 1], spans = new Set(c.U).size - 1, n = Math.max(16, Math.min(400, 8 * spans * c.p));
  let t = about ?? a, best = Infinity;
  if (about === undefined) for (let i = 0; i <= n; i++) { const x = a + ((b - a) * i) / n, d = len(sub(curveAt(c, x), q)); if (d < best) { best = d; t = x; } }
  // (between the samples either side of it: golden section, then as near as its slope says)
  let lo = Math.max(a, t - (b - a) / n), hi = Math.min(b, t + (b - a) / n);
  const g = (Math.sqrt(5) - 1) / 2, D = (x: number) => { const d = sub(curveAt(c, x), q); return dot(d, d); };
  let x1 = hi - g * (hi - lo), x2 = lo + g * (hi - lo), f1 = D(x1), f2 = D(x2);
  for (let i = 0; i < 40 && hi - lo > 1e-9 * (b - a); i++) {
    if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - g * (hi - lo); f1 = D(x1); } else { lo = x1; x1 = x2; f1 = f2; x2 = lo + g * (hi - lo); f2 = D(x2); }
  }
  t = (lo + hi) / 2;
  for (let i = 0; i < 4; i++) {
    const h = 1e-5 * (b - a), ta = Math.max(a, t - h), tb = Math.min(b, t + h), p = curveAt(c, t);
    const d1 = mul(sub(curveAt(c, tb), curveAt(c, ta)), 1 / (tb - ta)), k = dot(d1, d1);
    if (!(k > 0)) break;
    const to = Math.min(b, Math.max(a, t - dot(sub(p, q), d1) / k));
    if (D(to) > D(t)) break;
    t = to;
  }
  // (an end counts when it's as near)
  for (const e of [a, b]) if (D(e) <= D(t) * (1 + 1e-9) + 1e-24) t = e;
  return t;
}
/** the stretch of a curve between two of its parameters, as a curve of its own (an arc's is an arc) */
export function stretch(c: Curve, a: number, b: number): Curve {
  const lo = c.U[0], hi = c.U[c.U.length - 1], eps = 1e-12 * (hi - lo);
  if (a <= lo + 1e4 * eps) a = lo; if (b >= hi - 1e4 * eps) b = hi;
  if (a <= lo + eps && b >= hi - eps) return c;
  if (c.arc) {
    const { f, rx, ry, a0, a1 } = c.arc;
    const ang = (t: number, near: number) => { if (t <= lo + eps) return a0; if (t >= hi - eps) return a1; const d = sub(curveAt(c, t), f.o); const x = Math.atan2(dot(d, f.y) / ry, dot(d, f.x) / rx); return x + 2 * Math.PI * Math.round((near - x) / (2 * Math.PI)); };
    const guess = (t: number) => a0 + ((a1 - a0) * (t - lo)) / (hi - lo);
    return arc(f, rx, ry, ang(a, guess(a)), ang(b, guess(b)));
  }
  let U = c.U, pts = homogeneous(c.P, c.W);
  for (const t of [a, b]) {
    if (t <= lo + eps || t >= hi - eps) continue;
    // (a knot already there, or a hair off it)
    const at = U.find((k) => Math.abs(k - t) <= 1e4 * eps) ?? t;
    while (U.filter((k) => k === at).length < c.p) ({ U, pts } = insertKnot(c.p, U, pts, at));
    if (t === a) a = at; else b = at;
  }
  const s = (t: number) => U.filter((k) => k < t).length;
  const i0 = a <= lo + eps ? 0 : s(a) - 1, i1 = b >= hi - eps ? pts.length - 1 : s(b) - 1;
  const ka = a <= lo + eps ? lo : a, kb = b >= hi - eps ? hi : b;
  const inner = U.filter((k) => k > ka && k < kb);
  const ends = (k: number) => Array(c.p + 1).fill(k);
  return { p: c.p, U: [...ends(ka), ...inner, ...ends(kb)], ...cartesian(pts.slice(i0, i1 + 1), !!c.W) };
}
/** two curves of one degree, end to end, as one */
export function joined(a: Curve, b: Curve): Curve {
  if (a.arc && b.arc && len(sub(a.arc.f.o, b.arc.f.o)) < 1e-9 && a.arc.rx === b.arc.rx && a.arc.ry === b.arc.ry && dot(a.arc.f.z, b.arc.f.z) > 1 - 1e-12 && (a.arc.rx === a.arc.ry || dot(a.arc.f.x, b.arc.f.x) > 1 - 1e-12))
    return arc(a.arc.f, a.arc.rx, a.arc.ry, a.arc.a0, a.arc.a1 + (b.arc.a1 - b.arc.a0));
  const A = homogeneous(a.P, a.W ?? (b.W ? Array(a.P.length / 3).fill(1) : null)), B = homogeneous(b.P, b.W ?? (a.W ? Array(b.P.length / 3).fill(1) : null));
  const rational = !!(a.W || b.W), k = rational ? A[A.length - 1][3] / B[0][3] : 1;
  const ae = a.U[a.U.length - 1], b0 = b.U[0];
  return { p: a.p, U: [...a.U.slice(0, -1), ...b.U.slice(b.p + 1).map((t) => t - b0 + ae)], ...cartesian([...A, ...B.slice(1).map((q) => q.map((x) => x * k))], rational) };
}
/** the curve along a surface's edge u = its start (or v = its start, for `v`) */
export function rimOf(s: Surface, v = false): Curve {
  const at = Array.from({ length: v ? s.nu : s.nv }, (_, i) => (v ? i * s.nv : i));
  return { p: v ? s.p : s.q, U: v ? s.U : s.V, P: at.flatMap((k) => [s.P[3 * k], s.P[3 * k + 1], s.P[3 * k + 2]]), W: s.W ? at.map((k) => s.W![k]) : null };
}
/** a surface with u and v changed round (its normal the other way) */
export function transposed(s: Surface): Surface {
  const P: number[] = [], W: number[] = [];
  for (let j = 0; j < s.nv; j++) for (let i = 0; i < s.nu; i++) { const k = i * s.nv + j; P.push(s.P[3 * k], s.P[3 * k + 1], s.P[3 * k + 2]); if (s.W) W.push(s.W[k]); }
  return { p: s.q, q: s.p, U: s.V, V: s.U, nu: s.nv, nv: s.nu, P, W: s.W ? W : null };
}
/** a surface closed in u, starting at the parameter t instead */
export function startingAt(s: Surface, t: number): Surface {
  // (each line of points along u is a closed curve, cut at t and put together the other way round)
  const T = transposed(s);
  let U: number[] = [], out: Curve[] = [];
  for (let j = 0; j < T.nu; j++) {
    const c: Curve = { p: s.p, U: s.U, P: T.P.slice(3 * j * T.nv, 3 * (j + 1) * T.nv), W: T.W ? T.W.slice(j * T.nv, (j + 1) * T.nv) : null };
    // (cut in homogeneous points, all the lines at once: the weights stay as they are)
    const a = stretch(c, t, s.U[s.U.length - 1]), b = stretch(c, s.U[0], t), m = joined(a, b);
    U = m.U; out.push(m);
  }
  return transposed({ p: s.q, q: s.p, U: s.V, V: U, nu: s.nv, nv: out[0].P.length / 3, P: out.flatMap((c) => c.P), W: s.W ? out.flatMap((c) => c.W!) : null });
}

// ---------------------------------------------------------------- fitting
/**
 * A clamped cubic B-spline through the points, in order (chord-length parameters, knots by averaging: The NURBS Book
 * A9.1). Two points make a line, three a quadratic.
 */
export function interpolate(pts: V3[]): Curve {
  const n = pts.length - 1;
  if (n < 1) throw new Error("interpolate: too few points");
  if (n === 1) return lineCurve(pts[0], pts[1]);
  const p = Math.min(3, n);
  const d: number[] = [0];
  for (let i = 1; i <= n; i++) d.push(d[i - 1] + Math.max(len(sub(pts[i], pts[i - 1])), 1e-12));
  const t = d.map((x) => x / d[n]);
  const U: number[] = [];
  for (let i = 0; i <= p; i++) U.push(0);
  for (let j = 1; j <= n - p; j++) { let s = 0; for (let i = j; i < j + p; i++) s += t[i]; U.push(s / p); }
  for (let i = 0; i <= p; i++) U.push(1);
  // banded system: row k holds the basis functions at t[k], non-zero on columns span-p…span
  const A: number[][] = [], cols: number[] = [];
  for (let k = 0; k <= n; k++) { const s = span(U, p, n, t[k]); cols.push(s - p); A.push(basis(U, p, s, t[k])); }
  const P = solveBanded(A, cols, pts, p);
  return { p, U, P: P.flatMap((q) => q), W: null };
}
/** solve Σ_j A[k][j] X[cols[k] + j] = B[k] for X (each row's p + 1 entries start at cols[k]); Gaussian elimination
 *  with partial pivoting on the dense matrix — the systems here are small */
function solveBanded(A: number[][], cols: number[], B: V3[], p: number): V3[] {
  const n = B.length;
  const M: number[][] = Array.from({ length: n }, (_, k) => { const r = new Array(n).fill(0); for (let j = 0; j <= p; j++) if (cols[k] + j < n) r[cols[k] + j] = A[k][j]; return r; });
  const X = B.map((b) => [...b] as V3);
  for (let c = 0; c < n; c++) {
    let piv = c; for (let r = c + 1; r < Math.min(n, c + 2 * p + 2); r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (piv !== c) { [M[c], M[piv]] = [M[piv], M[c]]; [X[c], X[piv]] = [X[piv], X[c]]; }
    const d = M[c][c];
    if (Math.abs(d) < 1e-300) throw new Error("interpolate: singular");
    for (let r = c + 1; r < Math.min(n, c + 2 * p + 2); r++) {
      const f = M[r][c] / d; if (!f) continue;
      for (let k = c; k < Math.min(n, c + 2 * p + 2); k++) M[r][k] -= f * M[c][k];
      X[r] = sub(X[r], mul(X[c], f));
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    let s = X[c];
    for (let k = c + 1; k < Math.min(n, c + 2 * p + 2); k++) if (M[c][k]) s = sub(s, mul(X[k], M[c][k]));
    X[c] = mul(s, 1 / M[c][c]);
  }
  return X;
}

/**
 * A smooth bicubic surface over a frame's plane, as a height above it: least squares through points given as
 * (u, v, point) with weights, held smooth by a small penalty on how much its control net bends. `nc` control points
 * each way over (u0…u1) × (v0…v1).
 */
export function fitSurface(samples: { u: number; v: number; p: V3; w: number }[], u0: number, u1: number, v0: number, v1: number, nc: number, smooth: number): Surface {
  const p = 3, n = nc;
  const knots = (a: number, b: number) => { const U = [a, a, a, a]; for (let i = 1; i < n - p; i++) U.push(a + ((b - a) * i) / (n - p)); U.push(b, b, b, b); return U; };
  const U = knots(u0, u1), V = knots(v0, v1);
  const m = n * n;
  const AtA = new Float64Array(m * m), AtB = [new Float64Array(m), new Float64Array(m), new Float64Array(m)];
  for (const s of samples) {
    const su = span(U, p, n - 1, s.u), sv = span(V, p, n - 1, s.v), Nu = basis(U, p, su, s.u), Nv = basis(V, p, sv, s.v);
    const idx: number[] = [], val: number[] = [];
    for (let a = 0; a <= p; a++) for (let b = 0; b <= p; b++) { idx.push((su - p + a) * n + (sv - p + b)); val.push(Nu[a] * Nv[b]); }
    for (let x = 0; x < idx.length; x++) {
      const wx = s.w * val[x];
      for (let y = 0; y < idx.length; y++) AtA[idx[x] * m + idx[y]] += wx * val[y];
      for (let d = 0; d < 3; d++) AtB[d][idx[x]] += wx * s.p[d];
    }
  }
  // bending: second differences of the net along u and v, and the cross term
  const add2 = (terms: [number, number][], k: number) => {
    for (const [i, a] of terms) for (const [j, b] of terms) AtA[i * m + j] += k * a * b;
  };
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    if (i + 2 < n) add2([[i * n + j, 1], [(i + 1) * n + j, -2], [(i + 2) * n + j, 1]], smooth);
    if (j + 2 < n) add2([[i * n + j, 1], [i * n + j + 1, -2], [i * n + j + 2, 1]], smooth);
    if (i + 1 < n && j + 1 < n) add2([[i * n + j, 1], [(i + 1) * n + j, -1], [i * n + j + 1, -1], [(i + 1) * n + j + 1, 1]], 2 * smooth);
  }
  const X = cholesky(AtA, m, AtB);
  const P: number[] = [];
  for (let k = 0; k < m; k++) P.push(X[0][k], X[1][k], X[2][k]);
  return { p, q: p, U, V, nu: n, nv: n, P, W: null };
}
/** solve the symmetric positive definite system A x = b for each right-hand side */
function cholesky(A: Float64Array, m: number, bs: Float64Array[]): Float64Array[] {
  const L = new Float64Array(m * m);
  for (let i = 0; i < m; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * m + j];
      for (let k = 0; k < j; k++) s -= L[i * m + k] * L[j * m + k];
      if (i === j) { if (!(s > 0)) throw new Error("fitSurface: not enough points to fit"); L[i * m + i] = Math.sqrt(s); }
      else L[i * m + j] = s / L[j * m + j];
    }
  }
  return bs.map((b) => {
    const y = new Float64Array(m);
    for (let i = 0; i < m; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i * m + k] * y[k]; y[i] = s / L[i * m + i]; }
    const x = new Float64Array(m);
    for (let i = m - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < m; k++) s -= L[k * m + i] * x[k]; x[i] = s / L[i * m + i]; }
    return x;
  });
}
