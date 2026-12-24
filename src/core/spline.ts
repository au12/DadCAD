// Sketch splines: smooth curves through the points you tap.
// A centripetal Catmull–Rom spline (no loops or cusps on unevenly spaced points), stored as its through-points
// and turned into one cubic Bézier per span, which every consumer (drawing, region finding, the kernel) uses.
import type { V2 } from "./types";

export type Bez = [V2, V2, V2, V2];

/** cubic Bézier spans through `pts` (open: n-1 spans with natural ends; closed: n spans) */
export function splineBeziers(pts: V2[], closed = false): Bez[] {
  const n = pts.length;
  if (n < 2) return [];
  if (n === 2 && !closed) {
    const [a, b] = pts;
    return [[a, lerp(a, b, 1 / 3), lerp(a, b, 2 / 3), b]];
  }
  const at = (i: number): V2 => {
    if (closed) return pts[((i % n) + n) % n];
    if (i < 0) return sub(scale(pts[0], 2), pts[1]);            // mirror the first span for a natural start
    if (i >= n) return sub(scale(pts[n - 1], 2), pts[n - 2]);   // …and the last for a natural end
    return pts[i];
  };
  const spans = closed ? n : n - 1;
  const out: Bez[] = [];
  for (let i = 0; i < spans; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const d1 = Math.sqrt(dist(p0, p1)), d2 = Math.sqrt(dist(p1, p2)), d3 = Math.sqrt(dist(p2, p3));
    // Yuksel et al.: centripetal Catmull–Rom → Bézier control points (falls back gracefully on repeated points)
    const b1: V2 = d1 < 1e-9 || d2 < 1e-9 ? lerp(p1, p2, 1 / 3) : [
      (d1 * d1 * p2[0] - d2 * d2 * p0[0] + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1[0]) / (3 * d1 * (d1 + d2)),
      (d1 * d1 * p2[1] - d2 * d2 * p0[1] + (2 * d1 * d1 + 3 * d1 * d2 + d2 * d2) * p1[1]) / (3 * d1 * (d1 + d2)),
    ];
    const b2: V2 = d3 < 1e-9 || d2 < 1e-9 ? lerp(p1, p2, 2 / 3) : [
      (d3 * d3 * p1[0] - d2 * d2 * p3[0] + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2[0]) / (3 * d3 * (d3 + d2)),
      (d3 * d3 * p1[1] - d2 * d2 * p3[1] + (2 * d3 * d3 + 3 * d3 * d2 + d2 * d2) * p2[1]) / (3 * d3 * (d3 + d2)),
    ];
    out.push([p1, b1, b2, p2]);
  }
  return out;
}

export function bezAt(b: Bez, u: number): V2 {
  const v = 1 - u, a = v * v * v, c = 3 * v * v * u, d = 3 * v * u * u, e = u * u * u;
  return [a * b[0][0] + c * b[1][0] + d * b[2][0] + e * b[3][0], a * b[0][1] + c * b[1][1] + d * b[2][1] + e * b[3][1]];
}
/** is t inside a range (on a closed curve, `to` < `from` wraps round) */
export function inRange(t: number, r?: [number, number]): boolean {
  if (!r) return true;
  return r[1] >= r[0] ? t >= r[0] - 1e-9 && t <= r[1] + 1e-9 : t >= r[0] - 1e-9 || t <= r[1] + 1e-9;
}
/** the spans of a sketch spline as drawn: the whole curve through `pts` (or pulled by them, `cp`), or just its `range` */
export function entityBeziers(pts: V2[], closed: boolean, range?: [number, number], cp?: boolean): Bez[] {
  const full = spanBeziers(pts, closed, cp);
  if (!range || !full.length) return full;
  const [a, b] = range;
  return b > a ? splineSub(full, a, b) : [...splineSub(full, a, 1), ...splineSub(full, 0, b)];
}
/** the point of the curve nearest p, within its range */
export function nearestInRange(bs: Bez[], p: V2, range?: [number, number]): { t: number; d: number } {
  if (!range) return splineNearest(bs, p);
  const n = bs.length, N = n * 48;
  let bt = range[0], bd = Infinity;
  for (let k = 0; k <= N; k++) { const t = k / N; if (!inRange(t, range)) continue; const d = dist(splineAt(bs, t), p); if (d < bd) { bd = d; bt = t; } }
  let lo = bt - 1 / N, hi = bt + 1 / N;
  for (let it = 0; it < 40; it++) {
    const a = lo + (hi - lo) * 0.382, b = lo + (hi - lo) * 0.618;
    const da = inRange(((a % 1) + 1) % 1, range) ? dist(splineAt(bs, ((a % 1) + 1) % 1), p) : Infinity;
    const db = inRange(((b % 1) + 1) % 1, range) ? dist(splineAt(bs, ((b % 1) + 1) % 1), p) : Infinity;
    if (da < db) hi = b; else lo = a;
  }
  const t = (((lo + hi) / 2) % 1 + 1) % 1;
  return inRange(t, range) ? { t, d: dist(splineAt(bs, t), p) } : { t: bt, d: bd };
}
/** the direction a span heads at u (its derivative) */
export function bezDeriv(b: Bez, u: number): V2 {
  const v = 1 - u, a = 3 * v * v, c = 6 * v * u, d = 3 * u * u;
  return [a * (b[1][0] - b[0][0]) + c * (b[2][0] - b[1][0]) + d * (b[3][0] - b[2][0]), a * (b[1][1] - b[0][1]) + c * (b[2][1] - b[1][1]) + d * (b[3][1] - b[2][1])];
}
/**
 * Points for a new spline that follows an existing one (through `pts`) from t0 to t1, t over the whole spline as
 * splineAt; on a closed spline t1 < t0 runs on round past the start. Its own through-points in that stretch are kept
 * (`src` = their index), new ones are made exactly at t0 and t1, and extra ones from the original curve fill any
 * stretch longer than half a span, so the new spline keeps the original's shape closely.
 */
export function splinePiece(pts: V2[], closed: boolean, t0: number, t1: number): { at: V2; src?: number }[] {
  const n = pts.length, spans = closed ? n : n - 1, bs = splineBeziers(pts, closed);
  const wrap = closed && t1 <= t0;
  const end = wrap ? t1 + 1 : t1;
  const tAt = (i: number) => i / spans;
  const params: { t: number; src?: number }[] = [{ t: t0 }];
  for (let k = 0; k < (wrap ? 2 : 1); k++) for (let i = 0; i < (closed ? n : n); i++) {
    const t = tAt(i) + k;
    if (t > t0 + 1e-9 && t < end - 1e-9) params.push({ t, src: i });
  }
  params.push({ t: end });
  params.sort((a, b) => a.t - b.t);
  const out: { at: V2; src?: number }[] = [];
  const half = 0.5 / spans;
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    out.push({ at: p.src != null ? pts[p.src] : splineAt(bs, p.t > 1 ? p.t - 1 : p.t), src: p.src });
    const nx = params[i + 1];
    if (nx && nx.t - p.t > half + 1e-9) {
      const k = Math.ceil((nx.t - p.t) / half);
      for (let j = 1; j < k; j++) { const t = p.t + ((nx.t - p.t) * j) / k; out.push({ at: splineAt(bs, t > 1 ? t - 1 : t) }); }
    }
  }
  return out;
}
/** the part of a span between u0 and u1 (de Casteljau) */
export function bezSub(b: Bez, u0: number, u1: number): Bez {
  if (u0 <= 0 && u1 >= 1) return b;
  const right = u0 > 0 ? split(b, u0)[1] : b;
  if (u1 >= 1) return right;
  const t = (u1 - u0) / (1 - u0);
  return split(right, t)[0];
}
function split(b: Bez, t: number): [Bez, Bez] {
  const p01 = lerp(b[0], b[1], t), p12 = lerp(b[1], b[2], t), p23 = lerp(b[2], b[3], t);
  const p012 = lerp(p01, p12, t), p123 = lerp(p12, p23, t), m = lerp(p012, p123, t);
  return [[b[0], p01, p012, m], [m, p123, p23, b[3]]];
}

/** a point on the whole spline, t in [0, 1] across all spans */
export function splineAt(bs: Bez[], t: number): V2 {
  const n = bs.length, x = Math.min(n, Math.max(0, t * n));
  const i = Math.min(n - 1, Math.floor(x));
  return bezAt(bs[i], x - i);
}
/** the spline between t0 and t1 as Bézier pieces */
export function splineSub(bs: Bez[], t0: number, t1: number): Bez[] {
  // (an end a hair past a point the spline runs through is at it: the scrap of the next span that came along was too short to
  // have a direction, and what a line through that point cut off wasn't found, until v0.28)
  const n = bs.length, out: Bez[] = [], whole = (x: number) => (Math.abs(x - Math.round(x)) < 1e-7 ? Math.round(x) : x);
  const x0 = Math.max(0, whole(t0 * n)), x1 = Math.min(n, whole(t1 * n));
  for (let i = Math.floor(x0); i < x1 && i < n; i++) {
    const u0 = Math.max(0, x0 - i), u1 = Math.min(1, x1 - i);
    if (u1 > u0) out.push(bezSub(bs[i], u0, u1));
  }
  return out;
}
/** polyline through the spline (for drawing and hit tests) */
export function splinePoly(bs: Bez[], perSpan = 24): V2[] {
  const out: V2[] = bs.length ? [bs[0][0]] : [];
  for (const b of bs) for (let k = 1; k <= perSpan; k++) out.push(bezAt(b, k / perSpan));
  return out;
}
/** parameter of the closest point on the spline, and how far away it is */
export function splineNearest(bs: Bez[], p: V2): { t: number; d: number } {
  const n = bs.length;
  if (!n) return { t: 0, d: Infinity };
  let bt = 0, bd = Infinity;
  const N = n * 32;
  for (let k = 0; k <= N; k++) { const t = k / N, d = dist(splineAt(bs, t), p); if (d < bd) { bd = d; bt = t; } }
  // refine by golden-section search either side of the best sample
  let lo = Math.max(0, bt - 1 / N), hi = Math.min(1, bt + 1 / N);
  for (let it = 0; it < 40; it++) {
    const a = lo + (hi - lo) * 0.382, b = lo + (hi - lo) * 0.618;
    if (dist(splineAt(bs, a), p) < dist(splineAt(bs, b), p)) hi = b; else lo = a;
  }
  const t = (lo + hi) / 2;
  return { t, d: dist(splineAt(bs, t), p) };
}

const lerp = (a: V2, b: V2, t: number): V2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const scale = (a: V2, s: number): V2 => [a[0] * s, a[1] * s];
const dist = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---------------------------------------------------------------- control-point splines and ellipses

/** a spline's whole curve: through its points, or (`cp`) pulled by them as control points */
export function spanBeziers(pts: V2[], closed = false, cp = false): Bez[] {
  return cp ? bsplineBeziers(pts, closed) : splineBeziers(pts, closed);
}

/**
 * A uniform B-spline pulled by control points, as cubic Bézier spans. Open: clamped, so it starts on the first point
 * and ends on the last, heading towards the next one in (degree 3, or less with fewer than 4 points). Closed: a
 * periodic cubic round all of them.
 */
export function bsplineBeziers(cps: V2[], closed = false): Bez[] {
  const n = cps.length;
  if (n < 2) return [];
  if (closed && n >= 3) {
    const out: Bez[] = [];
    for (let i = 0; i < n; i++) {
      const q0 = cps[i], q1 = cps[(i + 1) % n], q2 = cps[(i + 2) % n], q3 = cps[(i + 3) % n];
      out.push([
        [(q0[0] + 4 * q1[0] + q2[0]) / 6, (q0[1] + 4 * q1[1] + q2[1]) / 6], lerp(q1, q2, 1 / 3), lerp(q1, q2, 2 / 3),
        [(q1[0] + 4 * q2[0] + q3[0]) / 6, (q1[1] + 4 * q2[1] + q3[1]) / 6],
      ]);
    }
    return out;
  }
  const p = Math.min(3, n - 1);
  // clamped uniform knots, then every inner knot inserted until the curve falls apart into Bézier pieces (Boehm)
  const U: number[] = [];
  for (let i = 0; i <= p; i++) U.push(0);
  for (let i = 1; i < n - p; i++) U.push(i);
  for (let i = 0; i <= p; i++) U.push(n - p);
  let P = cps.map((q) => [q[0], q[1]] as V2);
  for (let u = 1; u < n - p; u++) {
    for (let mult = 1; mult < p; mult++) {
      let k = 0; while (k + 1 < U.length && U[k + 1] <= u) k++;
      const sMul = U.filter((x) => x === u).length;
      const Q: V2[] = [];
      for (let i = 0; i <= P.length; i++) {
        if (i <= k - p) Q.push(P[i]);
        else if (i <= k - sMul) { const a = (u - U[i]) / (U[i + p] - U[i]); Q.push([(1 - a) * P[i - 1][0] + a * P[i][0], (1 - a) * P[i - 1][1] + a * P[i][1]]); }
        else Q.push(P[i - 1]);
      }
      P = Q; U.splice(k + 1, 0, u);
    }
  }
  const out: Bez[] = [];
  for (let j = 0; j + p < P.length; j += p) {
    const q = P.slice(j, j + p + 1);
    if (p === 3) out.push([q[0], q[1], q[2], q[3]]);
    else if (p === 2) out.push([q[0], lerp(q[0], q[1], 2 / 3), lerp(q[2], q[1], 2 / 3), q[2]]);
    else out.push([q[0], lerp(q[0], q[1], 1 / 3), lerp(q[0], q[1], 2 / 3), q[1]]);
  }
  return out;
}

/** an ellipse's frame: centre, unit direction of its first axis, the square one (anticlockwise of it), half-axes */
export interface EllipseFrame { c: V2; u: V2; v: V2; A: number; B: number }
export function ellipseFrame(c: V2, a: V2, b: V2): EllipseFrame | null {
  const A = dist(c, a), B = dist(c, b);
  if (!(A > 1e-9) || !(B > 1e-9)) return null;
  const u: V2 = [(a[0] - c[0]) / A, (a[1] - c[1]) / A];
  return { c, u, v: [-u[1], u[0]], A, B };
}
/** where on the ellipse: c + A·cos t·u + B·sin t·v */
export function ellipsePoint(f: EllipseFrame, t: number): V2 {
  const x = f.A * Math.cos(t), y = f.B * Math.sin(t);
  return [f.c[0] + x * f.u[0] + y * f.v[0], f.c[1] + x * f.u[1] + y * f.v[1]];
}
/** the curve parameter t of the point of the ellipse in line with p from the centre (scaled to a circle) */
export function ellipseParam(f: EllipseFrame, p: V2): number {
  const dx = p[0] - f.c[0], dy = p[1] - f.c[1];
  return Math.atan2((dx * f.v[0] + dy * f.v[1]) / f.B, (dx * f.u[0] + dy * f.u[1]) / f.A);
}
/** the point on the ellipse nearest p (and t), by Newton from the scaled guess */
export function ellipseNearest(f: EllipseFrame, p: V2): { t: number; p: V2 } {
  const dx = p[0] - f.c[0], dy = p[1] - f.c[1];
  const x = dx * f.u[0] + dy * f.u[1], y = dx * f.v[0] + dy * f.v[1];
  let t = Math.atan2(y * f.A, x * f.B);
  for (let i = 0; i < 20; i++) {
    const ct = Math.cos(t), st = Math.sin(t);
    const g = (f.B * f.B - f.A * f.A) * ct * st + x * f.A * st - y * f.B * ct;
    const dg = (f.B * f.B - f.A * f.A) * (ct * ct - st * st) + x * f.A * ct + y * f.B * st;
    if (Math.abs(dg) < 1e-14) break;
    const step = g / dg; t -= step;
    if (Math.abs(step) < 1e-13) break;
  }
  return { t, p: ellipsePoint(f, t) };
}
/**
 * An ellipse (or the part from t0 anticlockwise by `sweep`) as cubic Bézier spans: a circle's quarter-turn spans,
 * stretched — eight to the full turn, within a few millionths of the size of the true curve.
 */
export function ellipseBeziers(f: EllipseFrame, t0 = 0, sweep = 2 * Math.PI): Bez[] {
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 4) - 1e-9));
  const h = sweep / n, k = (4 / 3) * Math.tan(h / 4);
  const map = (x: number, y: number): V2 => [f.c[0] + f.A * x * f.u[0] + f.B * y * f.v[0], f.c[1] + f.A * x * f.u[1] + f.B * y * f.v[1]];
  const out: Bez[] = [];
  for (let i = 0; i < n; i++) {
    const a = t0 + h * i, b = a + h;
    const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    out.push([map(ca, sa), map(ca - k * sa, sa + k * ca), map(cb + k * sb, sb - k * cb), map(cb, sb)]);
  }
  return out;
}
/** where a (partial) ellipse starts on its curve and how far round it goes */
export function ellipseSpan(f: EllipseFrame, s?: V2, e?: V2): { t0: number; sweep: number } {
  if (!s || !e) return { t0: 0, sweep: 2 * Math.PI };
  const t0 = ellipseParam(f, s);
  let sw = ellipseParam(f, e) - t0;
  while (sw <= 1e-9) sw += 2 * Math.PI;
  while (sw > 2 * Math.PI) sw -= 2 * Math.PI;
  return { t0, sweep: sw };
}
/**
 * A sketch curve that's drawn as Bézier spans (a spline or an ellipse), as those spans: the same ones every consumer
 * uses (drawing, regions, the kernel, export). `closed`: a whole loop. Null for anything else, or a degenerate one.
 */
export function curveBeziers(e: { kind: string; [k: string]: any }, P: (id: string) => V2 | undefined): { bs: Bez[]; closed: boolean } | null {
  if (e.kind === "spline") {
    const pts = (e.pts as string[]).map(P);
    if (pts.some((q) => !q) || pts.length < 2) return null;
    const closed = !!e.closed && pts.length >= 3;
    return { bs: entityBeziers(pts as V2[], closed, e.range, e.cp), closed: closed && !e.range };
  }
  if (e.kind === "ellipse") {
    const c = P(e.c), a = P(e.a), b = P(e.b);
    if (!c || !a || !b) return null;
    const f = ellipseFrame(c, a, b); if (!f) return null;
    const s = e.s ? P(e.s) : undefined, en = e.e ? P(e.e) : undefined;
    const sp = ellipseSpan(f, s, en);
    return { bs: ellipseBeziers(f, sp.t0, sp.sweep), closed: !(s && en) };
  }
  return null;
}
