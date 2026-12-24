// Where splines cross lines, circles, arcs and one another, all of them, however close together. Until v0.28 they were
// looked for on a polyline of 32 steps a span, and two crossings inside one step (a spline's tip just poking through a
// line, or a crossing beside an end that lies on the line) went unseen: the shape between them wasn't there to click.
//
// Against a line, how far a cubic lies off it is a cubic in its parameter; against a circle, how far off the circle's a
// polynomial of the sixth degree. Those are solved outright: between the places where a polynomial turns it goes one way
// only, so it's zero once or not at all. Two splines are halved until each piece bends less than the angle they meet at,
// which leaves one crossing or none.
import { bezAt, bezDeriv, type Bez } from "./spline";
import type { V2 } from "./types";

const at = (c: readonly number[], u: number) => { let v = 0; for (let i = c.length - 1; i >= 0; i--) v = v * u + c[i]; return v; };
/**
 * Where a polynomial (c[0] + c[1]·u + c[2]·u² …) is zero on 0…1, smallest first. `near`: how close to zero counts where it
 * turns or ends without getting there (a curve that only touches another, or stops at it); two zeros with no more than that
 * between them are one touch.
 */
export function zeros(c: readonly number[], near = 0): number[] {
  let n = c.length - 1; while (n > 0 && c[n] === 0) n--;
  if (n < 1) return [];
  const stops = [0];
  if (n > 1) { const d: number[] = []; for (let i = 1; i <= n; i++) d.push(i * c[i]); for (const t of zeros(d)) if (t > stops[stops.length - 1] + 1e-14 && t < 1) stops.push(t); }
  stops.push(1);
  const f = stops.map((t) => at(c, t)), out: number[] = [];
  const close = f.map((v) => Math.abs(v) <= near);
  for (let i = 0; i < stops.length; i++) {
    if (close[i]) out.push(stops[i]);
    if (i + 1 === stops.length || close[i] || close[i + 1] || f[i] > 0 === f[i + 1] > 0) continue;
    // (halved, with a secant's step where it helps)
    let a = stops[i], b = stops[i + 1], fa = f[i], fb = f[i + 1], t = a;
    for (let k = 0; k < 100 && b - a > 1e-16 + 4e-16 * b; k++) {
      t = k % 3 === 2 ? (a + b) / 2 : a - (fa * (b - a)) / (fb - fa);
      if (!(t > a && t < b)) t = (a + b) / 2;
      if (!(t > a && t < b)) break;
      const v = at(c, t);
      if (v === 0) { a = b = t; break; }
      if (v > 0 === fa > 0) { a = t; fa = v; } else { b = t; fb = v; }
    }
    out.push(Math.abs(fa) < Math.abs(fb) ? a : b);
  }
  return out;
}

/** a span as polynomials: x = X[0] + X[1]·u + … */
function powers(b: Bez, o: V2): [number[], number[]] {
  const one = (k: 0 | 1) => { const p = b[0][k] - o[k], q = b[1][k] - o[k], r = b[2][k] - o[k], s = b[3][k] - o[k]; return [p, 3 * (q - p), 3 * (r - 2 * q + p), s - 3 * r + 3 * q - p]; };
  return [one(0), one(1)];
}
/** where along a span (0…1) it crosses or touches the endless line through a along d */
export function bezLine(b: Bez, a: V2, d: V2, near: number): number[] {
  const L = Math.hypot(d[0], d[1]); if (!(L > 0)) return [];
  const nx = -d[1] / L, ny = d[0] / L;
  // (a span lies between its points: all of them well to one side, and so is it)
  let lo = Infinity, hi = -Infinity;
  for (const q of b) { const h = (q[0] - a[0]) * nx + (q[1] - a[1]) * ny; if (h < lo) lo = h; if (h > hi) hi = h; }
  if (lo > near || hi < -near) return [];
  const [X, Y] = powers(b, a);
  return zeros(X.map((x, i) => x * nx + Y[i] * ny), near);
}
/** where along a span (0…1) it crosses or touches a circle */
export function bezCircle(b: Bez, c: V2, r: number, near: number): number[] {
  const [X, Y] = powers(b, c), k = 1 / (2 * r), p = [-r * r * k, 0, 0, 0, 0, 0, 0];
  // (x² + y² − r² is twice the radius times how far off the circle, near it)
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) p[i + j] += (X[i] * X[j] + Y[i] * Y[j]) * k;
  return zeros(p, near);
}
/** where along a span (0…1) it comes nearest to a point, and how near */
export function bezNearest(b: Bez, p: V2): { u: number; d: number } {
  const [X, Y] = powers(b, p), g = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 4; i++) for (let j = 1; j < 4; j++) g[i + j - 1] += j * (X[i] * X[j] + Y[i] * Y[j]);
  let u = 0, d = Infinity;
  for (const t of [0, 1, ...zeros(g)]) { const e = Math.hypot(at(X, t), at(Y, t)); if (e < d) { d = e; u = t; } }
  return { u, d };
}

/** a point outside the box a span lies in, by more than `pad`: nothing to work out */
export const clear = (b: Bez, p: V2, pad: number): boolean =>
  p[0] < Math.min(b[0][0], b[1][0], b[2][0], b[3][0]) - pad || p[0] > Math.max(b[0][0], b[1][0], b[2][0], b[3][0]) + pad ||
  p[1] < Math.min(b[0][1], b[1][1], b[2][1], b[3][1]) - pad || p[1] > Math.max(b[0][1], b[1][1], b[2][1], b[3][1]) + pad;
const apart = (a: Bez, b: Bez, pad: number) => {
  for (const k of [0, 1] as const) {
    if (Math.max(a[0][k], a[1][k], a[2][k], a[3][k]) + pad < Math.min(b[0][k], b[1][k], b[2][k], b[3][k])) return true;
    if (Math.max(b[0][k], b[1][k], b[2][k], b[3][k]) + pad < Math.min(a[0][k], a[1][k], a[2][k], a[3][k])) return true;
  }
  return false;
};
const mid = (a: V2, b: V2): V2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const halves = (b: Bez): [Bez, Bez] => { const p = mid(b[0], b[1]), q = mid(b[1], b[2]), r = mid(b[2], b[3]), s = mid(p, q), t = mid(q, r), m = mid(s, t); return [[b[0], p, s, m], [m, t, r, b[3]]]; };
/** the way a piece goes from end to end, how long that is, and how far (radians) it ever turns from it */
function course(b: Bez): { d: V2; L: number; turn: number } {
  const d: V2 = [b[3][0] - b[0][0], b[3][1] - b[0][1]], L = Math.hypot(d[0], d[1]);
  let turn = 0;
  for (let i = 0; i < 3; i++) { const x = b[i + 1][0] - b[i][0], y = b[i + 1][1] - b[i][1]; if (Math.hypot(x, y) > 1e-9 * L) turn = Math.max(turn, Math.abs(Math.atan2(d[0] * y - d[1] * x, d[0] * x + d[1] * y))); }
  return { d, L, turn: L > 0 ? turn : Math.PI };
}
/** the nearest point of a span to p, by a few of Newton's steps from u */
function nearestFrom(b: Bez, p: V2, u: number): number {
  for (let k = 0; k < 4; k++) { const q = bezAt(b, u), d = bezDeriv(b, u), L2 = d[0] * d[0] + d[1] * d[1]; if (!L2) break; const du = ((p[0] - q[0]) * d[0] + (p[1] - q[1]) * d[1]) / L2; u = Math.min(1, Math.max(0, u + du)); if (Math.abs(du) < 1e-13) break; }
  return u;
}
/** where two spans cross or touch: how far along each. Two that lie along one another: only where one of them ends */
export function bezBez(A: Bez, B: Bez, near: number): [number, number][] {
  if (apart(A, B, near)) return [];
  const out: [number, number][] = [];
  const add = (s: number, t: number, gap: number) => { const p = bezAt(A, s); if (!out.some(([q]) => { const w = bezAt(A, q); return Math.hypot(w[0] - p[0], w[1] - p[1]) < gap; })) out.push([s, t]); };
  // an end of one on the other
  for (const s of [0, 1]) if (!clear(B, A[s ? 3 : 0], near)) { const n = bezNearest(B, A[s ? 3 : 0]); if (n.d <= near) add(s, n.u, 2 * near); }
  for (const t of [0, 1]) if (!clear(A, B[t ? 3 : 0], near)) { const n = bezNearest(A, B[t ? 3 : 0]); if (n.d <= near) add(n.u, t, 2 * near); }
  const ends = out.length, size = Math.max(...A.concat(B).map((q) => Math.max(Math.abs(q[0] - A[0][0]), Math.abs(q[1] - A[0][1]))), 1e-9), least = Math.max(1e-4 * size, 20 * near);
  const todo: [Bez, number, number, Bez, number, number][] = [[A, 0, 1, B, 0, 1]];
  for (let steps = 0; todo.length; steps++) {
    if (steps > 6000) return out.slice(0, ends);
    const [a, s0, s1, b, t0, t1] = todo.pop()!;
    if (apart(a, b, near)) continue;
    const p = course(a), q = course(b), x = p.d[0] * q.d[1] - p.d[1] * q.d[0], meet = Math.abs(Math.atan2(x, p.d[0] * q.d[0] + p.d[1] * q.d[1])), angle = Math.min(meet, Math.PI - meet);
    if (angle > 1.05 * (p.turn + q.turn) && angle > 1e-6) {
      // they cross once at most: from where their straight lines do, step to where the curves do
      const ex = b[0][0] - a[0][0], ey = b[0][1] - a[0][1];
      let s = s0 + ((ex * q.d[1] - ey * q.d[0]) / x) * (s1 - s0), t = t0 + ((ex * p.d[1] - ey * p.d[0]) / x) * (t1 - t0);
      for (let k = 0; k < 20; k++) {
        s = Math.min(1, Math.max(0, s)); t = Math.min(1, Math.max(0, t));
        const P = bezAt(A, s), Q = bezAt(B, t), u = bezDeriv(A, s), v = bezDeriv(B, t), fx = Q[0] - P[0], fy = Q[1] - P[1], det = u[0] * v[1] - u[1] * v[0];
        if (!det) break;
        const ds = (fx * v[1] - fy * v[0]) / det, dt = (fx * u[1] - fy * u[0]) / det;
        s += ds; t += dt;
        if (Math.abs(ds) + Math.abs(dt) < 1e-15) break;
      }
      const wa = 1e-9 + 1e-6 * (s1 - s0), wb = 1e-9 + 1e-6 * (t1 - t0);
      if (s > s0 - wa && s < s1 + wa && t > t0 - wb && t < t1 + wb) { s = Math.min(1, Math.max(0, s)); t = Math.min(1, Math.max(0, t)); const P = bezAt(A, s), Q = bezAt(B, t); if (Math.hypot(P[0] - Q[0], P[1] - Q[1]) <= near) add(s, t, 2 * near); }
      continue;
    }
    if (Math.max(p.L, q.L) < least) {
      // side by side as far as can be told: a touch, where they come nearest (one that's known already isn't looked for again)
      const o = bezAt(A, (s0 + s1) / 2);
      if (out.some(([q]) => { const w = bezAt(A, q); return Math.hypot(w[0] - o[0], w[1] - o[1]) < 20 * least; })) continue;
      let s = (s0 + s1) / 2, t = (t0 + t1) / 2;
      for (let k = 0; k < 12; k++) {
        // (the way from one to the other square to both; steps kept short, the two run nearly the same way)
        const P = bezAt(A, s), u = bezDeriv(A, s), n = nearestFrom(B, P, t); t = n;
        const Q = bezAt(B, t), L2 = u[0] * u[0] + u[1] * u[1] || 1, m = nearestFrom(A, Q, s), step = Math.max(-0.05, Math.min(0.05, m - s));
        if (Math.abs(step) * Math.sqrt(L2) < 1e-10) break;
        s = Math.min(1, Math.max(0, s + step));
      }
      const w = bezNearest(B, bezAt(A, s));
      if (w.d <= near) add(s, w.u, 20 * least);
      continue;
    }
    if (p.L * (1 + p.turn) >= q.L * (1 + q.turn)) { const [u, v] = halves(a), m = (s0 + s1) / 2; todo.push([u, s0, m, b, t0, t1], [v, m, s1, b, t0, t1]); }
    else { const [u, v] = halves(b), m = (t0 + t1) / 2; todo.push([a, s0, s1, u, t0, m], [a, s0, s1, v, m, t1]); }
  }
  return out;
}
