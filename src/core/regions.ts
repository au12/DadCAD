// Profile (closed region) detection for sketches.
// Splits all curves at their intersections, builds a planar graph, removes bridges,
// traces faces and nests islands as holes. Works with lines, arcs and circles.

import type { SketchFeature, V2 } from "./types";
import { normAngle } from "./vec";
import { bezAt, curveBeziers, entityBeziers, inRange, spanBeziers, splineAt, splinePoly, splineSub, type Bez } from "./spline";
import { bezBez, bezCircle, bezLine, bezNearest, clear } from "./crossings";

export type Seg =
  | { kind: "line"; a: V2; b: V2 }
  | { kind: "arc"; a: V2; b: V2; c: V2; r: number; ccw: boolean; m: V2 } // a→b via m
  | { kind: "circle"; c: V2; r: number }
  | { kind: "bez"; a: V2; b: V2; ctrl: Bez[]; m: V2 }; // a piece of a spline: a→b along the Bézier pieces

export interface Loop { segs: Seg[]; poly: V2[]; area: number }
export interface Region { id: string; outer: Loop; holes: Loop[]; area: number; seed: V2; poly: V2[][] }

type Curve =
  | { kind: "line"; a: V2; b: V2 }
  | { kind: "arc"; c: V2; r: number; t0: number; sweep: number } // CCW from t0 by sweep
  | { kind: "circle"; c: V2; r: number }
  | { kind: "bez"; bs: Bez[]; closed: boolean };       // a whole spline, t in [0, 1]

type Round = Extract<Curve, { kind: "arc" | "circle" }>;
const ARC_STEPS = 48;

function curvesOf(sk: SketchFeature): Curve[] {
  // (the points looked up once for the whole sketch: a map per shape made this take the square of the sketch's size)
  const P = pointMap(sk);
  return sk.entities.filter((e) => !(e as any).construction).map((e) => curveOf(sk, e, P)).filter(Boolean) as Curve[];
}
const pointMap = (sk: SketchFeature) => new Map(sk.points.map((p) => [p.id, [p.x, p.y] as V2]));
/** one sketch entity as a curve (null for points and degenerate shapes) */
function curveOf(sk: SketchFeature, e: SketchFeature["entities"][number], P = pointMap(sk)): Curve | null {
  const out: Curve[] = [];
  {
    if (e.kind === "line") {
      const a = P.get(e.p1), b = P.get(e.p2);
      if (a && b && Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) out.push({ kind: "line", a, b });
    } else if (e.kind === "circle") {
      const c = P.get(e.c); if (c && e.r > 1e-9) out.push({ kind: "circle", c, r: e.r });
    } else if (e.kind === "arc") {
      const c = P.get(e.c), s = P.get(e.s), en = P.get(e.e);
      if (!c || !s || !en) return null;
      const t0 = Math.atan2(s[1] - c[1], s[0] - c[0]);
      const t1 = Math.atan2(en[1] - c[1], en[0] - c[0]);
      let sweep = normAngle(t1 - t0); if (sweep < 1e-9) sweep = 2 * Math.PI;
      const r = Math.hypot(s[0] - c[0], s[1] - c[1]);
      out.push({ kind: "arc", c, r, t0, sweep });
    } else if (e.kind === "spline") {
      const pts = e.pts.map((id) => P.get(id)).filter(Boolean) as V2[];
      const clean = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 1e-9);
      if (clean.length >= 2) {
        const closed = !!e.closed && clean.length >= 3;
        // (a trimmed spline is the stretch it keeps — an open curve even if the original was a loop)
        out.push({ kind: "bez", bs: clean.length === pts.length ? entityBeziers(clean, closed, e.range, e.cp) : spanBeziers(clean, closed, e.cp), closed: closed && !e.range });
      }
    } else if (e.kind === "ellipse") {
      const cb = curveBeziers(e, (id) => P.get(id));
      if (cb) out.push({ kind: "bez", bs: cb.bs, closed: cb.closed });
    }
  }
  return out[0] ?? null;
}

/**
 * Where the other (non-construction) curves of a sketch cross a spline: positions along it, 0…1 over the whole
 * spline (as splineAt), sorted. Used to trim a spline back to what it crosses.
 */
export function splineCuts(sk: SketchFeature, eid: string): number[] { return splineCrossings(sk, eid).map((c) => c.t); }
/** …and which curve crosses at each */
export function splineCrossings(sk: SketchFeature, eid: string, only?: string): { t: number; by: string }[] {
  const e = sk.entities.find((x) => x.id === eid);
  if (!e || e.kind !== "spline") return [];
  // positions along the whole curve through its points (a trimmed spline: only those within the stretch it keeps)
  const c = curveOf(sk, { ...e, range: undefined });
  if (!c || c.kind !== "bez") return [];
  const size = Math.max(1, ...c.bs.flatMap((b) => b.map((q) => Math.max(Math.abs(q[0]), Math.abs(q[1])))));
  const eps = 1e-6 * size;
  const ts: { t: number; by: string }[] = [];
  const P = pointMap(sk);
  for (const o of sk.entities) {
    if (o.id === eid || (o as any).construction || o.id === "axX" || o.id === "axY") continue;
    if (only && o.id !== only) continue;
    const oc = curveOf(sk, o, P); if (!oc) continue;
    for (const { t1: t } of crossings(c, oc, eps)) {
      if (t != null && t > 1e-6 && t < 1 - 1e-6 && (only || inRange(t, e.range))) ts.push({ t, by: o.id });
    }
  }
  ts.sort((a, b) => a.t - b.t);
  return ts.filter((x, i) => i === 0 || x.t - ts[i - 1].t > 1e-6);
}

/**
 * Where the other (non-construction) curves of a sketch cross or touch a line, an arc or a circle: how far along it
 * (a line or arc: 0…1 from its start, its own ends left out; a circle: the angle, 0…2π), where, and which curve.
 * Sorted along it. Used to trim it back to what it crosses.
 */
export function curveCrossings(sk: SketchFeature, eid: string): { t: number; p: V2; by: string }[] {
  const e = sk.entities.find((x) => x.id === eid);
  if (!e || (e.kind !== "line" && e.kind !== "arc" && e.kind !== "circle")) return [];
  const c = curveOf(sk, e); if (!c || c.kind === "bez") return [];
  const size = Math.max(1, ...sk.points.map((q) => Math.max(Math.abs(q.x), Math.abs(q.y))));
  const eps = 1e-7 * size;
  const out: { t: number; p: V2; by: string }[] = [];
  const P = pointMap(sk);
  for (const o of sk.entities) {
    if (o.id === eid || o.kind === "point" || (o as any).construction || o.id === "axX" || o.id === "axY") continue;
    const oc = curveOf(sk, o, P); if (!oc) continue;
    for (const { t1: t } of crossings(c, oc, eps)) {
      if (t == null) continue;
      if (c.kind !== "circle" && (t < 1e-7 || t > 1 - 1e-7)) continue;
      out.push({ t, p: evalC(c, t), by: o.id });
    }
  }
  out.sort((a, b) => a.t - b.t);
  const span = c.kind === "circle" ? 2 * Math.PI : 1;
  // the same place twice (two curves crossing it at one spot, a tangent touch found from both sides): once
  const once = out.filter((x, i) => i === 0 || x.t - out[i - 1].t > 1e-7 * span);
  if (c.kind === "circle" && once.length > 1 && once[once.length - 1].t - once[0].t > span * (1 - 1e-7)) once.pop();
  return once;
}
/** how far along a line, arc or circle the point nearest `p` is (as curveCrossings measures); null if it isn't one */
export function curveParamNear(sk: SketchFeature, eid: string, p: V2): number | null {
  const e = sk.entities.find((x) => x.id === eid); if (!e) return null;
  const c = curveOf(sk, e); if (!c || c.kind === "bez") return null;
  if (c.kind === "line") { const vx = c.b[0] - c.a[0], vy = c.b[1] - c.a[1]; return Math.max(0, Math.min(1, ((p[0] - c.a[0]) * vx + (p[1] - c.a[1]) * vy) / (vx * vx + vy * vy))); }
  const ang = Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
  if (c.kind === "circle") return normAngle(ang);
  // an arc: past either end, the nearer end
  const da = normAngle(ang - c.t0);
  if (da <= c.sweep) return da / c.sweep;
  return da - c.sweep < 2 * Math.PI - da ? 1 : 0;
}

// --- parametric evaluation: param in [0,1] for line/arc, angle in [0,2π) for circle ---
function evalC(c: Curve, t: number): V2 {
  if (c.kind === "bez") return splineAt(c.bs, t);
  if (c.kind === "line") return [c.a[0] + (c.b[0] - c.a[0]) * t, c.a[1] + (c.b[1] - c.a[1]) * t];
  const ang = c.kind === "arc" ? c.t0 + c.sweep * t : t;
  return [c.c[0] + c.r * Math.cos(ang), c.c[1] + c.r * Math.sin(ang)];
}
function paramOf(c: Exclude<Curve, { kind: "bez" }>, p: V2): number | null {
  const tol = 1e-6;
  if (c.kind === "line") {
    const vx = c.b[0] - c.a[0], vy = c.b[1] - c.a[1]; const l2 = vx * vx + vy * vy;
    const t = ((p[0] - c.a[0]) * vx + (p[1] - c.a[1]) * vy) / l2;
    if (t < -tol || t > 1 + tol) return null;
    return Math.min(1, Math.max(0, t));
  }
  const ang = Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
  if (c.kind === "circle") return normAngle(ang);
  const da = normAngle(ang - c.t0);
  const t = da / c.sweep;
  if (t > 1 + tol / Math.max(c.r, 1e-6)) {
    // maybe just before start
    if (Math.abs(da - 2 * Math.PI) * c.r < 1e-6) return 0;
    return null;
  }
  return Math.min(1, t);
}

type Plain = Exclude<Curve, { kind: "bez" }>;
/** where two curves cross or touch, and how far along each (as evalC takes it; null: past its end, by a hair) */
function crossings(c1: Curve, c2: Curve, eps: number): { p: V2; t1: number | null; t2: number | null }[] {
  if (c1.kind === "bez") return splineHits(c1.bs, c2, eps);
  if (c2.kind === "bez") return splineHits(c2.bs, c1, eps).map((h) => ({ p: h.p, t1: h.t2, t2: h.t1 }));
  return intersect(c1, c2, eps).map((p) => ({ p, t1: paramOf(c1, p), t2: paramOf(c2, p) }));
}
/** where a spline crosses or touches another curve (core/crossings.ts), `t1` along the whole spline */
function splineHits(bs: Bez[], o: Curve, eps: number): { p: V2; t1: number; t2: number | null }[] {
  const out: { p: V2; t1: number; t2: number | null }[] = [], n = bs.length, box = curveBox(o, 2 * eps);
  // (where one span runs into the next it's found on both: once)
  const add = (t1: number, t2: number | null, p: V2) => { if (!out.some((h) => Math.abs(h.t1 - t1) * n < 1e-3 && Math.hypot(h.p[0] - p[0], h.p[1] - p[1]) < 3 * eps)) out.push({ p, t1, t2 }); };
  bs.forEach((b, i) => {
    if (Math.min(b[0][0], b[1][0], b[2][0], b[3][0]) > box[2] || Math.max(b[0][0], b[1][0], b[2][0], b[3][0]) < box[0] || Math.min(b[0][1], b[1][1], b[2][1], b[3][1]) > box[3] || Math.max(b[0][1], b[1][1], b[2][1], b[3][1]) < box[1]) return;
    if (o.kind === "bez") { o.bs.forEach((q, j) => { for (const [s, t] of bezBez(b, q, eps)) add((i + s) / n, (j + t) / o.bs.length, bezAt(b, s)); }); return; }
    // (its own ends on the spline first: one that stops there, or a hair short)
    if (o.kind !== "circle") for (const t of [0, 1]) { const e = evalC(o, t); if (clear(b, e, eps)) continue; const w = bezNearest(b, e); if (w.d <= eps) add((i + w.u) / n, t, bezAt(b, w.u)); }
    const us = o.kind === "line" ? bezLine(b, o.a, [o.b[0] - o.a[0], o.b[1] - o.a[1]], eps) : bezCircle(b, o.c, o.r, eps);
    for (const u of us) { const p = bezAt(b, u); if (onCurve(o, p, 1.5 * eps)) add((i + u) / n, paramOf(o, p), p); }
  });
  return out;
}
/** where along a spline (0…1) it crosses itself: both times it passes each spot */
function selfCrossings(bs: Bez[], closed: boolean, eps: number): number[] {
  const n = bs.length, out: number[] = [];
  // (how far each span turns, and where it runs into the next: a curve that turns less than half way round can't meet itself)
  const way = (p: V2, q: V2) => (Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-9 ? Math.atan2(q[1] - p[1], q[0] - p[0]) : null);
  const bends = bs.map((b) => [way(b[0], b[1]), way(b[1], b[2]), way(b[2], b[3])].filter((x) => x != null) as number[]);
  const by = (x: number, y: number) => { const d = Math.abs(x - y) % (2 * Math.PI); return d > Math.PI ? 2 * Math.PI - d : d; };
  const turns = bends.map((a) => a.slice(1).reduce((t, x, k) => t + by(x, a[k]), 0)), joins = bends.map((a, i) => { const c = bends[(i + 1) % n]; return a.length && c.length ? by(a[a.length - 1], c[0]) : 0; });
  bs.forEach((b, i) => {
    let bend = turns[i];
    // one span: B(s) = B(t) with s + t and s² + st + t² the unknowns, two straight equations
    const k = ([0, 1] as const).map((c) => [3 * (b[1][c] - b[0][c]), 3 * (b[2][c] - 2 * b[1][c] + b[0][c]), b[3][c] - 3 * b[2][c] + 3 * b[1][c] - b[0][c]]), det = k[0][2] * k[1][1] - k[0][1] * k[1][2];
    if (turns[i] >= Math.PI - 1e-9 && Math.abs(det) > 1e-12) {
      const w = (-k[0][0] * k[1][1] + k[0][1] * k[1][0]) / det, p = (-k[0][2] * k[1][0] + k[0][0] * k[1][2]) / det, d = p * p - 4 * (p * p - w);
      if (d > 1e-12) { const s = (p - Math.sqrt(d)) / 2, t = (p + Math.sqrt(d)) / 2; if (s >= 0 && t <= 1) out.push((i + s) / n, (i + t) / n); }
    }
    for (let j = i + 1; j < n; j++) {
      bend += joins[j - 1] + turns[j];
      if (bend < Math.PI - 1e-9) continue;
      for (const [s, t] of bezBez(b, bs[j], eps)) {
        // (the end one starts from the other isn't a crossing)
        if ((j === i + 1 && s > 1 - 1e-6 && t < 1e-6) || (closed && i === 0 && j === n - 1 && s < 1e-6 && t > 1 - 1e-6)) continue;
        out.push((i + s) / n, (j + t) / n);
      }
    }
  });
  return out;
}
/** where lines, circles and arcs cross or touch */
function intersect(c1: Plain, c2: Plain, eps: number): V2[] {
  if (c1.kind === "line" && c2.kind === "line") {
    const [p, r] = [c1.a, [c1.b[0] - c1.a[0], c1.b[1] - c1.a[1]]];
    const [q, s] = [c2.a, [c2.b[0] - c2.a[0], c2.b[1] - c2.a[1]]];
    const rxs = r[0] * s[1] - r[1] * s[0];
    const res: V2[] = [];
    if (Math.abs(rxs) < 1e-12) {
      // parallel/collinear: endpoints lying on the other segment (T / overlap)
      for (const pt of [c1.a, c1.b]) if (onCurve(c2, pt, eps)) res.push(pt);
      for (const pt of [c2.a, c2.b]) if (onCurve(c1, pt, eps)) res.push(pt);
      return res;
    }
    const qp = [q[0] - p[0], q[1] - p[1]];
    const t = (qp[0] * s[1] - qp[1] * s[0]) / rxs;
    const u = (qp[0] * r[1] - qp[1] * r[0]) / rxs;
    const lr = Math.hypot(r[0], r[1]), ls = Math.hypot(s[0], s[1]);
    if (t >= -eps / lr && t <= 1 + eps / lr && u >= -eps / ls && u <= 1 + eps / ls) res.push([p[0] + r[0] * t, p[1] + r[1] * t]);
    return res;
  }
  if (c1.kind === "line") return circleLine(c2 as Round, c1, eps);
  if (c2.kind === "line") return circleLine(c1, c2, eps);
  // circle/arc vs circle/arc
  const a = c1, b = c2;
  const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1]; const d = Math.hypot(dx, dy);
  if (d < 1e-12) return [];
  if (d > a.r + b.r + eps || d < Math.abs(a.r - b.r) - eps) return [];
  const l = (a.r * a.r - b.r * b.r + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, a.r * a.r - l * l));
  const mx = a.c[0] + (dx * l) / d, my = a.c[1] + (dy * l) / d;
  const pts: V2[] = h < eps ? [[mx, my]] : [[mx + (h * dy) / d, my - (h * dx) / d], [mx - (h * dy) / d, my + (h * dx) / d]];
  return pts.filter((p) => onCurve(a, p, eps) && onCurve(b, p, eps));
}
function circleLine(c: Round, l: { a: V2; b: V2 }, eps: number): V2[] {
  const dx = l.b[0] - l.a[0], dy = l.b[1] - l.a[1];
  const fx = l.a[0] - c.c[0], fy = l.a[1] - c.c[1];
  const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), C = fx * fx + fy * fy - c.r * c.r;
  let disc = B * B - 4 * A * C;
  const out: V2[] = [];
  const tolDisc = 4 * A * (2 * c.r * eps);
  if (disc < -tolDisc) return out;
  disc = Math.max(0, disc);
  const sq = Math.sqrt(disc);
  const ts = disc < 1e-18 ? [-B / (2 * A)] : [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  const lt = Math.sqrt(A);
  for (const t of ts) {
    if (t < -eps / lt || t > 1 + eps / lt) continue;
    const p: V2 = [l.a[0] + dx * t, l.a[1] + dy * t];
    if (onCurve(c, p, eps * 4)) out.push(p);
  }
  return out;
}
/** a curve's box [x0, y0, x1, y1], grown by `pad` */
function curveBox(c: Curve, pad: number): number[] {
  if (c.kind === "line") return [Math.min(c.a[0], c.b[0]) - pad, Math.min(c.a[1], c.b[1]) - pad, Math.max(c.a[0], c.b[0]) + pad, Math.max(c.a[1], c.b[1]) + pad];
  // (an arc: its whole circle's box — never too small)
  if (c.kind === "circle" || c.kind === "arc") return [c.c[0] - c.r - pad, c.c[1] - c.r - pad, c.c[0] + c.r + pad, c.c[1] + c.r + pad];
  // a spline lies inside the hull of its Bézier pieces' points
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of c.bs) for (const q of b) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
function onCurve(c: Plain, p: V2, eps: number): boolean {
  if (c.kind === "line") {
    const vx = c.b[0] - c.a[0], vy = c.b[1] - c.a[1]; const l2 = vx * vx + vy * vy;
    let t = ((p[0] - c.a[0]) * vx + (p[1] - c.a[1]) * vy) / l2;
    if (t < -1e-9 - eps / Math.sqrt(l2) || t > 1 + 1e-9 + eps / Math.sqrt(l2)) return false;
    t = Math.min(1, Math.max(0, t));
    return Math.hypot(c.a[0] + vx * t - p[0], c.a[1] + vy * t - p[1]) <= eps;
  }
  const dr = Math.abs(Math.hypot(p[0] - c.c[0], p[1] - c.c[1]) - c.r);
  if (dr > eps) return false;
  if (c.kind === "circle") return true;
  const da = normAngle(Math.atan2(p[1] - c.c[1], p[0] - c.c[0]) - c.t0);
  return da <= c.sweep + eps / c.r || 2 * Math.PI - da <= eps / c.r;
}

interface Edge { u: number; v: number; seg: Seg; poly: V2[] } // poly from u to v

function segPoly(s: Seg): V2[] {
  if (s.kind === "line") return [s.a, s.b];
  if (s.kind === "bez") { const p = splinePoly(s.ctrl, 16); p[0] = s.a; p[p.length - 1] = s.b; return p; }
  if (s.kind === "circle") {
    const out: V2[] = [];
    for (let i = 0; i <= ARC_STEPS; i++) { const t = (2 * Math.PI * i) / ARC_STEPS; out.push([s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t)]); }
    return out;
  }
  const t0 = Math.atan2(s.a[1] - s.c[1], s.a[0] - s.c[0]);
  const t1 = Math.atan2(s.b[1] - s.c[1], s.b[0] - s.c[0]);
  let sw = s.ccw ? normAngle(t1 - t0) : -normAngle(t0 - t1);
  if (Math.abs(sw) < 1e-9) sw = s.ccw ? 2 * Math.PI : -2 * Math.PI;
  const n = Math.max(2, Math.ceil((Math.abs(sw) / (2 * Math.PI)) * ARC_STEPS));
  const out: V2[] = [];
  for (let i = 0; i <= n; i++) { const t = t0 + (sw * i) / n; out.push([s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t)]); }
  out[0] = s.a; out[n] = s.b;
  return out;
}
export const loopPoly = (segs: Seg[]): V2[] => {
  const out: V2[] = [];
  for (const s of segs) { const p = segPoly(s); out.push(...(out.length ? p.slice(1) : p)); }
  return out;
};
// (these run for every shape on every move of a drag: plain indexing, nothing taken apart into new arrays)
export function polyArea(p: V2[]): number {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i++) { const u = p[i], v = p[i + 1 === n ? 0 : i + 1]; a += u[0] * v[1] - v[0] * u[1]; }
  return a / 2;
}
export function pointInPoly(pt: V2, poly: V2[]): boolean {
  let inside = false;
  const x = pt[0], y = pt[1];
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j], yi = a[1], yj = b[1];
    if ((yi > y) !== (yj > y) && x < ((b[0] - a[0]) * (y - yi)) / (yj - yi) + a[0]) inside = !inside;
  }
  return inside;
}
export const pointInRegion = (pt: V2, r: Region) => pointInPoly(pt, r.outer.poly) && !r.holes.some((h) => pointInPoly(pt, h.poly));

function reverseSeg(s: Seg): Seg {
  if (s.kind === "line") return { kind: "line", a: s.b, b: s.a };
  if (s.kind === "arc") return { ...s, a: s.b, b: s.a, ccw: !s.ccw };
  if (s.kind === "bez") return { kind: "bez", a: s.b, b: s.a, m: s.m, ctrl: [...s.ctrl].reverse().map((q) => [q[3], q[2], q[1], q[0]] as Bez) };
  return s;
}

export function findRegions(sk: SketchFeature): Region[] {
  const curves = curvesOf(sk);
  if (!curves.length) return [];
  // scale-aware tolerance
  let ext = 1;
  for (const c of curves) {
    if (c.kind === "line") ext = Math.max(ext, Math.abs(c.a[0]), Math.abs(c.a[1]), Math.abs(c.b[0]), Math.abs(c.b[1]));
    else if (c.kind === "bez") for (const b of c.bs) for (const q of b) ext = Math.max(ext, Math.abs(q[0]), Math.abs(q[1]));
    else ext = Math.max(ext, Math.abs(c.c[0]) + c.r, Math.abs(c.c[1]) + c.r);
  }
  const eps = ext * 1e-7 + 1e-7;

  // 1. split parameters (only curves whose boxes meet can cross: most pairs in a big sketch are nowhere near each other)
  const splits: number[][] = curves.map((c) => (c.kind === "circle" ? [] : [0, 1]));
  const boxes = curves.map((c) => curveBox(c, eps * 20));
  // (taken left to right, so a curve is only tried against those that start before it ends: the rest are skipped
  // without being looked at. The splits are sorted afterwards, so the order pairs are found in doesn't matter.)
  const order = curves.map((_, i) => i).sort((x, y) => boxes[x][0] - boxes[y][0]);
  for (let oi = 0; oi < order.length; oi++) {
    const a = boxes[order[oi]];
    for (let oj = oi + 1; oj < order.length; oj++) {
      const b = boxes[order[oj]];
      if (b[0] > a[2]) break;
      if (a[1] > b[3] || b[1] > a[3]) continue;
      const i = Math.min(order[oi], order[oj]), j = Math.max(order[oi], order[oj]);
      for (const { t1, t2 } of crossings(curves[i], curves[j], eps * 10)) {
        if (t1 != null) splits[i].push(t1);
        if (t2 != null) splits[j].push(t2);
      }
    }
  }

  // (a spline can cross itself: a figure of eight is two shapes)
  curves.forEach((c, i) => { if (c.kind === "bez") splits[i].push(...selfCrossings(c.bs, c.closed, eps * 10)); });

  // 2. vertices (merged by tolerance)
  const verts: V2[] = [];
  // (squares numbered rather than named: a vertex is never more than 1e5 squares from the origin, since a square is a
  // hundred-thousandth of the sketch's extent — and the distance is checked anyway)
  const vkey = new Map<number, number>();
  const sq = (x: number, y: number) => (x + 1048576) * 2097152 + (y + 1048576);
  const q = eps * 100;
  const vid = (p: V2): number => {
    const kx = Math.round(p[0] / q), ky = Math.round(p[1] / q);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      const k = vkey.get(sq(kx + dx, ky + dy));
      if (k != null && Math.hypot(verts[k][0] - p[0], verts[k][1] - p[1]) < q * 1.5) return k;
    }
    verts.push(p); vkey.set(sq(kx, ky), verts.length - 1); return verts.length - 1;
  };

  const edges: Edge[] = [];
  const looseLoops: Loop[] = [];
  curves.forEach((c, i) => {
    let ts = [...new Set(splits[i].map((t) => +t.toFixed(10)))].sort((a, b) => a - b);
    if (c.kind === "circle") {
      if (ts.length === 0) {
        const seg: Seg = { kind: "circle", c: c.c, r: c.r };
        const poly = segPoly(seg).slice(0, -1);
        looseLoops.push({ segs: [seg], poly, area: Math.PI * c.r * c.r });
        return;
      }
      if (ts.length === 1) ts.push(ts[0] + Math.PI);
      ts = ts.sort((a, b) => a - b);
      const n = ts.length;
      for (let k = 0; k < n; k++) {
        const a0 = ts[k], a1 = k + 1 < n ? ts[k + 1] : ts[0] + 2 * Math.PI;
        // (a line that touches it is found twice, a hair apart; the scrap between isn't an arc. Its two ends are one corner,
        // and it was taken for the whole circle: a circle inside a square was there twice until v0.28)
        if ((a1 - a0) * c.r < q * 2) continue;
        const pa = evalC(c, a0), pb = evalC(c, a1), pm = evalC(c, (a0 + a1) / 2);
        const seg: Seg = { kind: "arc", a: pa, b: pb, c: c.c, r: c.r, ccw: true, m: pm };
        addEdge(seg);
      }
      return;
    }
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k], t1 = ts[k + 1];
      const pa = evalC(c, t0), pb = evalC(c, t1);
      if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < q * 2 && c.kind === "line") continue;
      if (c.kind === "line") addEdge({ kind: "line", a: pa, b: pb });
      else if (c.kind === "bez") {
        const ctrl = splineSub(c.bs, t0, t1);
        const m = evalC(c, (t0 + t1) / 2);
        if (!ctrl.length || (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < q * 2 && Math.hypot(pa[0] - m[0], pa[1] - m[1]) < q * 2)) continue;
        addEdge({ kind: "bez", a: pa, b: pb, ctrl, m });
      } else {
        if ((t1 - t0) * c.sweep * c.r < q * 2) continue;
        addEdge({ kind: "arc", a: pa, b: pb, c: c.c, r: c.r, ccw: true, m: evalC(c, (t0 + t1) / 2) });
      }
    }
  });
  function addEdge(seg: Exclude<Seg, { kind: "circle" }>) {
    const u = vid(seg.a), v = vid(seg.b);
    seg.a = verts[u]; seg.b = verts[v];
    if (seg.kind === "bez") {
      // the pieces start and end exactly on the shared corners, so the kernel sees a closed outline
      const c0 = seg.ctrl[0], cl = seg.ctrl[seg.ctrl.length - 1];
      seg.ctrl[0] = [seg.a, c0[1], c0[2], c0[3]]; seg.ctrl[seg.ctrl.length - 1] = [cl[0], cl[1], cl[2], seg.b];
    }
    if (u === v) {
      // closed single arc (full circle split once) – treat as loose loop
      // (or a spline's own loop; anticlockwise, as every outline is)
      const poly = segPoly(seg).slice(0, -1), area = polyArea(poly);
      looseLoops.push(area < 0 ? { segs: [reverseSeg(seg)], poly: poly.reverse(), area: -area } : { segs: [seg], poly, area });
      return;
    }
    // drop duplicate edges (overlapping lines)
    for (const e of edges) {
      if (((e.u === u && e.v === v) || (e.u === v && e.v === u)) && e.seg.kind === seg.kind) {
        if (seg.kind === "line") return;
        if (seg.kind === "bez" && u === v) continue;
        const em = (e.seg as any).m as V2;
        if (Math.hypot(em[0] - seg.m[0], em[1] - seg.m[1]) < q * 10) return;
      }
    }
    edges.push({ u, v, seg, poly: segPoly(seg) });
  }

  // 3. remove bridges (dangling lines, connectors) — Tarjan
  const adj: number[][] = verts.map(() => []);
  edges.forEach((e, i) => { adj[e.u].push(i); adj[e.v].push(i); });
  const disc = new Array(verts.length).fill(-1), low = new Array(verts.length).fill(0);
  const isBridge = new Array(edges.length).fill(false);
  let time = 0;
  for (let s = 0; s < verts.length; s++) {
    if (disc[s] !== -1) continue;
    // iterative DFS
    const stack: { v: number; pe: number; i: number }[] = [{ v: s, pe: -1, i: 0 }];
    disc[s] = low[s] = time++;
    while (stack.length) {
      const top = stack[stack.length - 1];
      if (top.i < adj[top.v].length) {
        const ei = adj[top.v][top.i++];
        if (ei === top.pe) continue;
        const w = edges[ei].u === top.v ? edges[ei].v : edges[ei].u;
        if (disc[w] === -1) { disc[w] = low[w] = time++; stack.push({ v: w, pe: ei, i: 0 }); }
        else low[top.v] = Math.min(low[top.v], disc[w]);
      } else {
        stack.pop();
        if (stack.length) {
          const par = stack[stack.length - 1];
          low[par.v] = Math.min(low[par.v], low[top.v]);
          if (low[top.v] > disc[par.v]) isBridge[top.pe] = true;
        }
      }
    }
  }
  const E = edges.filter((_, i) => !isBridge[i]);

  // 4. half-edges and face tracing
  type HE = { e: Edge; fwd: boolean; from: number; to: number; ang: number; used?: boolean };
  const hes: HE[] = [];
  const out: HE[][] = verts.map(() => []);
  for (const e of E) {
    const mk = (fwd: boolean): HE => {
      const poly = fwd ? e.poly : [...e.poly].reverse();
      const from = fwd ? e.u : e.v, to = fwd ? e.v : e.u;
      const p0 = poly[0], p1 = poly[1];
      return { e, fwd, from, to, ang: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) };
    };
    const h1 = mk(true), h2 = mk(false);
    hes.push(h1, h2); out[h1.from].push(h1); out[h2.from].push(h2);
  }
  for (const o of out) o.sort((a, b) => a.ang - b.ang);
  const twin = (h: HE) => out[h.to].find((x) => x.e === h.e && x.fwd !== h.fwd)!;

  // which corners hang together: the outside of the pieces a shape is made of isn't a hole in it
  const root = verts.map((_, i) => i), find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  for (const e of E) root[find(e.u)] = find(e.v);
  const piece = new Map<Loop, number>();

  const faces: Loop[] = [];
  const outerLoops: Loop[] = [];
  for (const h0 of hes) {
    if (h0.used) continue;
    const seq: HE[] = [];
    let h: HE | undefined = h0; let guard = 0;
    while (h && !h.used && guard++ < 100000) {
      h.used = true; seq.push(h);
      const t = twin(h);
      const ring: HE[] = out[h.to];
      const idx = ring.indexOf(t);
      h = ring[(idx - 1 + ring.length) % ring.length]; // next clockwise from twin => face on the left
    }
    const segs = seq.map((x) => (x.fwd ? x.e.seg : reverseSeg(x.e.seg)));
    const poly = loopPoly(segs);
    const area = polyArea(poly);
    const l: Loop | null = area > eps ? { segs, poly, area } : area < -eps ? { segs: segs.reverse().map(reverseSeg), poly: [...poly].reverse(), area: -area } : null;
    if (l) { (area > 0 ? faces : outerLoops).push(l); piece.set(l, find(h0.from)); }
  }
  for (const l of looseLoops) { faces.push(l); outerLoops.push(l); }

  // 5. nesting: for each face, holes = outer boundaries directly inside it
  const regions: Region[] = [];
  // (each loop's box and a point just inside it, worked out once: asking afresh for every pair of loops made a sketch
  // of a hundred separate shapes take a tenth of a second to read — on every move of a drag)
  const info = new Map<Loop, { bb: number[]; probe: V2 }>();
  const of = (l: Loop) => { let i = info.get(l); if (!i) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const p of l.poly) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); } i = { bb: [x0, y0, x1, y1], probe: interiorProbe(l) }; info.set(l, i); } return i; };
  const inBox = (p: V2, bb: number[]) => p[0] >= bb[0] && p[0] <= bb[2] && p[1] >= bb[1] && p[1] <= bb[3];
  const contains = (big: Loop, small: Loop) => big !== small && big.area > small.area && inBox(of(small).probe, of(big).bb) && pointInPoly(of(small).probe, big.poly);
  const allFaces = faces;
  for (const f of allFaces) {
    const inside = outerLoops.filter((o) => o !== f && contains(f, o) && !sameLoop(o, f));
    // keep only direct children (not inside another face that is inside f)
    const within = inside.length ? allFaces.filter((g) => g !== f && contains(f, g)) : [];
    const direct = inside.filter((o) => !within.some((g) => !sameLoop(g, o) && contains(g, o)));
    // (a loop on its own, `piece` unset, is a hole even where it touches the outline: a spline's own loop hangs on it by a point)
    const holes = direct.filter((o) => !piece.has(o) || piece.get(o) !== piece.get(f));
    const area = f.area - holes.reduce((s, hh) => s + hh.area, 0);
    if (area <= eps) continue;
    const r: Region = { id: "", outer: f, holes, area, seed: [0, 0], poly: [f.poly, ...holes.map((h) => h.poly)] };
    r.seed = findSeed(r);
    r.id = `r${Math.round(r.seed[0] * 1000)}_${Math.round(r.seed[1] * 1000)}`;
    regions.push(r);
  }
  return regions.sort((a, b) => b.area - a.area);

  function sameLoop(a: Loop, b: Loop) { return a === b || (Math.abs(a.area - b.area) < eps * 10 && a.poly.length === b.poly.length && pointInPoly(of(a).probe, b.poly) && pointInPoly(of(b).probe, a.poly)); }
}

function interiorProbe(l: Loop): V2 {
  // a point just inside the boundary: midpoint of first edge nudged inward
  const p = l.poly;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-9) continue;
    const m: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len; // left normal (inside for CCW)
    const d = Math.min(len * 0.01, 1e-3 + Math.sqrt(l.area) * 1e-4);
    const cand: V2 = [m[0] + nx * d, m[1] + ny * d];
    if (pointInPoly(cand, p)) return cand;
  }
  return p[0];
}

function findSeed(r: Region): V2 {
  // horizontal scan lines; choose the widest inside interval
  let minY = Infinity, maxY = -Infinity;
  const op = r.outer.poly;
  for (let i = 0; i < op.length; i++) { const y = op[i][1]; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  let best: { w: number; p: V2 } = { w: -1, p: r.outer.poly[0] };
  for (let k = 1; k < 12; k++) {
    const y = minY + ((maxY - minY) * k) / 12 + (maxY - minY) * 1e-4;
    const xs: number[] = [];
    for (const poly of r.poly)
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j], yi = a[1], yj = b[1];
        if ((yi > y) !== (yj > y)) xs.push(((b[0] - a[0]) * (y - yi)) / (yj - yi) + a[0]);
      }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const w = Math.min(xs[i + 1] - xs[i], (maxY - minY) - 2 * Math.abs(y - (minY + maxY) / 2));
      const p: V2 = [(xs[i] + xs[i + 1]) / 2, y];
      if (w > best.w && pointInRegion(p, r)) best = { w, p };
    }
  }
  return best.p;
}

export function regionsForSeeds(regions: Region[], seeds: V2[] | "all"): Region[] {
  if (seeds === "all") return regions;
  const out: Region[] = [];
  for (const s of seeds) {
    let hit = regions.filter((r) => pointInRegion(s, r)).sort((a, b) => a.area - b.area)[0];
    // the picked spot can end up just outside its shape when the sketch moves (a linked projection or a
    // parameter shrinking it): take the nearest shape if it's close, rather than losing the profile
    if (!hit) {
      let best: Region | undefined, bd = Infinity;
      for (const r of regions) { const d = distToPoly(s, r.outer.poly); if (d < bd) { bd = d; best = r; } }
      if (best && (regions.length === 1 || bd <= Math.max(5, 0.5 * Math.sqrt(best.area)))) hit = best;
    }
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}
function distToPoly(p: V2, poly: V2[]): number {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy || 1e-12;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2));
    d = Math.min(d, Math.hypot(a[0] + vx * t - p[0], a[1] + vy * t - p[1]));
  }
  return d;
}
