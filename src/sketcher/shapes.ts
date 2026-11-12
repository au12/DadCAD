// The sketch's shape variants (3-point rectangle, 2-point circle, arc slots, ellipses…): how many taps each takes,
// what it looks like while it's being placed, the sizes it asks for, and the geometry and constraints it's built
// from — ordinary lines, arcs, circles and ellipses held by ordinary constraints, so everything else (dimensions,
// trimming, regions, the kernel) treats them like any other shape. The sketcher (./sketcher) does the tapping.
import type { SkConstraint, SkConstraintType, SkEntity, V2 } from "../core/types";
import { angleInArc, d2, normAngle } from "../core/vec";
import { ellipseBeziers, ellipseFrame, ellipseParam, ellipsePoint, splinePoly } from "../core/spline";
import type { Snap } from "./snapping";

/** the variants built here, and how many taps place each */
export const VARIANT_TAPS = {
  lineMid: 2, rect3: 3, rect3Center: 3, parallelogram: 3, circle2: 2, circle3: 3, circleTan2: 3, circleTan3: 3,
  arcCenter: 3, polyOut: 2, polyEdge: 2, slotOverall: 3, slotCenter: 3, slotArc3: 4, slotArcCenter: 4, ellipse: 3, ellipsePart: 5,
} as const;
export type VariantTool = keyof typeof VARIANT_TAPS;
export const isVariant = (t: string): t is VariantTool => t in VARIANT_TAPS;

/** taps that pick a line or curve rather than place a point (the tangent circles) */
export function picksCurve(t: string, n: number): boolean {
  return (t === "circleTan2" && n < 2) || t === "circleTan3";
}

/** what the sketcher hands over: the angle swept so far (signed, for centre arcs), polygon sides, picked curves */
export interface ShapeCtx {
  sides: number;
  sweep: number;
  picks: string[];
  /** how far a point is from a picked line or curve (lines as infinite) */
  distTo: (id: string, p: V2) => number;
}

const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
const dot = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
const unit = (a: V2): V2 => { const l = Math.hypot(a[0], a[1]) || 1; return [a[0] / l, a[1] / l]; };
const left = (a: V2): V2 => [-a[1], a[0]];
const mid = (a: V2, b: V2): V2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const at = (c: V2, r: number, a: number): V2 => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
const ang = (c: V2, p: V2) => Math.atan2(p[1] - c[1], p[0] - c[0]);

export function circumcenter(a: V2, b: V2, c: V2): V2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}

/** the angle to follow as the pointer goes round (centre arcs, part ellipses): where it started, where it is now */
export function trackAngle(t: string, pts: V2[], p: V2): { start: number; now: number } | null {
  if ((t === "arcCenter" || t === "slotArcCenter") && pts.length === 2) return { start: ang(pts[0], pts[1]), now: ang(pts[0], p) };
  if (t === "ellipsePart" && pts.length === 4) {
    const f = ellipseOf(pts); if (!f) return null;
    return { start: ellipseParam(f, pts[3]), now: ellipseParam(f, p) };
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ geometry

/** a rectangle from a corner, the next corner (its direction) and a point giving the depth */
function rect3Corners(p0: V2, p1: V2, p2: V2): V2[] {
  const u = unit(sub(p1, p0)), n = left(u), dep = dot(sub(p2, p0), n);
  return [p0, p1, add(p1, mul(n, dep)), add(p0, mul(n, dep))];
}
/** a rectangle from its middle, the middle of one side, and a corner */
function rect3CenterCorners(c: V2, m: V2, p2: V2): V2[] {
  const u = unit(sub(m, c)), v = left(u), hh = d2(c, m), wh = Math.abs(dot(sub(p2, c), v));
  return [add(add(c, mul(u, hh)), mul(v, -wh)), add(add(c, mul(u, hh)), mul(v, wh)), add(add(c, mul(u, -hh)), mul(v, wh)), add(add(c, mul(u, -hh)), mul(v, -wh))];
}
/** a regular polygon's corners: round its centre, the first at angle a0 */
function polyCorners(c: V2, R: number, a0: number, n: number): V2[] {
  return Array.from({ length: n }, (_, i) => at(c, R, a0 + (2 * Math.PI * i) / n));
}
/** the polygon on the left of one side p0 → p1 */
function polyEdgeCorners(p0: V2, p1: V2, n: number): { c: V2; R: number; pts: V2[] } {
  const s = d2(p0, p1), u = unit(sub(p1, p0));
  const ap = s / (2 * Math.tan(Math.PI / n)), R = s / (2 * Math.sin(Math.PI / n));
  const c = add(mid(p0, p1), mul(left(u), ap));
  return { c, R, pts: polyCorners(c, R, ang(c, p0), n) };
}
/** the ellipse from its centre, the end of one axis, and a point giving the other half-axis */
function ellipseOf(pts: V2[]) {
  const [c, a, p] = pts; if (!c || !a || !p) return null;
  const u = unit(sub(a, c)), B = Math.abs(dot(sub(p, c), left(u)));
  return ellipseFrame(c, a, add(c, mul(left(u), Math.max(B, 1e-9))));
}
/** a centre arc's span: anticlockwise from `a0` by `sw` (the way the pointer went round) */
function centreSpan(c: V2, s: V2, e: V2, sweep: number): { a0: number; sw: number } {
  const as = ang(c, s), ae = ang(c, e);
  return sweep >= 0 ? { a0: as, sw: normAngle(ae - as) || 2 * Math.PI } : { a0: ae, sw: normAngle(as - ae) || 2 * Math.PI };
}
/** a 3-point arc's span (start, end, a point on it) */
function threeSpan(p0: V2, p1: V2, p2: V2): { c: V2; r: number; a0: number; sw: number; flipped: boolean } | null {
  const c = circumcenter(p0, p1, p2); if (!c) return null;
  const a0 = ang(c, p0), a1 = ang(c, p1), am = ang(c, p2);
  const ccw = angleInArc(am, a0, a1);
  return ccw ? { c, r: d2(c, p0), a0, sw: normAngle(a1 - a0) || 2 * Math.PI, flipped: false } : { c, r: d2(c, p0), a0: a1, sw: normAngle(a0 - a1) || 2 * Math.PI, flipped: true };
}
function arcPoly(c: V2, r: number, a0: number, sw: number, n = 64): V2[] {
  const k = Math.max(8, Math.ceil((n * Math.abs(sw)) / (2 * Math.PI)));
  return Array.from({ length: k + 1 }, (_, i) => at(c, r, a0 + (sw * i) / k));
}
function slotPolys(c1: V2, c2: V2, r: number): V2[][] {
  const u = unit(sub(c2, c1)), n = left(u), a = ang([0, 0], n);
  return [[add(c1, mul(n, r)), add(c2, mul(n, r))], [add(c1, mul(n, -r)), add(c2, mul(n, -r))], arcPoly(c2, r, a - Math.PI, Math.PI), arcPoly(c1, r, a, Math.PI)];
}
function arcSlotPolys(c: V2, R: number, a0: number, sw: number, r: number): V2[][] {
  const A = at(c, R, a0), B = at(c, R, a0 + sw);
  return [arcPoly(c, R + r, a0, sw), arcPoly(c, Math.max(0, R - r), a0, sw), arcPoly(B, r, a0 + sw, Math.PI), arcPoly(A, r, a0 + Math.PI, Math.PI)];
}
const closedPoly = (q: V2[]) => [...q, q[0]];
/** a straight slot's ends from where the taps went */
function slotEnds(t: string, p0: V2, p1: V2, w: number): [V2, V2] {
  if (t === "slotCenter") return [sub(mul(p0, 2), p1), p1];
  if (t === "slotOverall") { const L = d2(p0, p1), u = unit(sub(p1, p0)), r = Math.min(w / 2, L / 2); return [add(p0, mul(u, r)), sub(p1, mul(u, r))]; }
  return [p0, p1];
}
const widthAcross = (p0: V2, p1: V2, p: V2) => 2 * Math.abs(dot(sub(p, p0), left(unit(sub(p1, p0)))));

/** what the shape looks like while it's placed: polylines (`pts` the taps so far, `p` where the pointer is) */
export function shapePreview(t: VariantTool, pts: V2[], p: V2, ctx: ShapeCtx): V2[][] {
  const n = pts.length, out: V2[][] = [];
  if (!n) return out;
  const [p0, p1, p2, p3] = pts;
  switch (t) {
    case "lineMid": out.push([sub(mul(p0, 2), p), p]); break;
    case "rect3": case "parallelogram":
      if (n === 1) out.push([p0, p]);
      else out.push(closedPoly(t === "rect3" ? rect3Corners(p0, p1, p) : [p0, p1, p, add(p0, sub(p, p1))]));
      break;
    case "rect3Center":
      if (n === 1) out.push([p0, p]);
      else out.push(closedPoly(rect3CenterCorners(p0, p1, p)));
      break;
    case "circle2": out.push(arcPoly(mid(p0, p), d2(p0, p) / 2, 0, 2 * Math.PI, 96)); break;
    case "circle3":
      if (n === 1) out.push([p0, p]);
      else { const c = circumcenter(p0, p1, p); if (c) out.push(arcPoly(c, d2(c, p0), 0, 2 * Math.PI, 96)); }
      break;
    case "circleTan2": case "circleTan3": {
      const r = tanRadius(p, ctx);
      if (r > 0 && ((t === "circleTan2" && ctx.picks.length >= 2) || (t === "circleTan3" && ctx.picks.length >= 2))) out.push(arcPoly(p, r, 0, 2 * Math.PI, 96));
      break;
    }
    case "arcCenter":
      if (n === 1) out.push([p0, p]);
      else { const r = d2(p0, p1), e = at(p0, r, ang(p0, p)), s = centreSpan(p0, p1, e, ctx.sweep); out.push(arcPoly(p0, r, s.a0, s.sw), [p0, p1], [p0, e]); }
      break;
    case "polyOut": {
      const ap = d2(p0, p), k = ctx.sides, R = ap / Math.cos(Math.PI / k);
      out.push(closedPoly(polyCorners(p0, R, ang(p0, p) + Math.PI / k, k)));
      break;
    }
    case "polyEdge": if (d2(p0, p) > 1e-9) out.push(closedPoly(polyEdgeCorners(p0, p, ctx.sides).pts)); break;
    case "slotOverall": case "slotCenter":
      if (n === 1) out.push(t === "slotCenter" ? [sub(mul(p0, 2), p), p] : [p0, p]);
      else { const w = widthAcross(...slotEnds(t, p0, p1, 0), p); const [c1, c2] = slotEnds(t, p0, p1, w); if (d2(c1, c2) > 1e-9) out.push(...slotPolys(c1, c2, w / 2)); }
      break;
    case "slotArc3": case "slotArcCenter": {
      if (n === 1) { out.push([p0, p]); break; }
      let sp: { c: V2; R: number; a0: number; sw: number } | null = null;
      if (t === "slotArc3") {
        if (n === 2) { const s = threeSpan(p0, p1, p); if (s) out.push(arcPoly(s.c, s.r, s.a0, s.sw)); break; }
        const s = threeSpan(p0, p1, p2); if (s) sp = { c: s.c, R: s.r, a0: s.a0, sw: s.sw };
      } else {
        const R = d2(p0, p1);
        if (n === 2) { const e = at(p0, R, ang(p0, p)), s = centreSpan(p0, p1, e, ctx.sweep); out.push(arcPoly(p0, R, s.a0, s.sw), [p0, p1], [p0, e]); break; }
        const s = centreSpan(p0, p1, p2, ctx.sweep); sp = { c: p0, R, a0: s.a0, sw: s.sw };
      }
      if (sp) { const r = Math.min(Math.abs(d2(sp.c, p) - sp.R), sp.R * 0.999); out.push(...arcSlotPolys(sp.c, sp.R, sp.a0, sp.sw, Math.max(r, 1e-6))); }
      break;
    }
    case "ellipse": case "ellipsePart": {
      if (n === 1) { out.push([sub(mul(p0, 2), p), p]); break; }
      const f = ellipseOf(n === 2 ? [p0, p1, p] : [p0, p1, p2]); if (!f) break;
      if (t === "ellipse" || n <= 3) { out.push(splinePoly(ellipseBeziers(f), 12)); out.push([sub(mul(p0, 2), p1), p1]); break; }
      // a part ellipse: the whole one faint (as the other lines), the part from the start round to the pointer
      const t0 = ellipseParam(f, p3), t1 = ellipseParam(f, p);
      const s = ctx.sweep >= 0 ? { a: t0, sw: normAngle(t1 - t0) || 2 * Math.PI } : { a: t1, sw: normAngle(t0 - t1) || 2 * Math.PI };
      out.push(splinePoly(ellipseBeziers(f, s.a, s.sw), 12), [p0, ellipsePoint(f, t0)], [p0, ellipsePoint(f, t1)]);
      break;
    }
  }
  return out;
}

/** the circle touching the picked curves, centred about here: its size, as the average gap to each */
function tanRadius(c: V2, ctx: ShapeCtx): number {
  if (!ctx.picks.length) return 0;
  return ctx.picks.reduce((s, id) => s + ctx.distTo(id, c), 0) / ctx.picks.length;
}

// ------------------------------------------------------------------------------------------------ sizes

/** the sizes the shape asks for once it's placed (none: it's made at the last tap) */
export function shapeFields(t: VariantTool, pts: V2[], f: (v: number) => string, sides: number, sweep: number): { key: string; label: string; value: string }[] {
  const [p0, p1, p2, p3] = pts;
  if (!p0 || !p1) return [];
  switch (t) {
    case "lineMid": return [{ key: "len", label: "Length", value: f(2 * d2(p0, p1)) }];
    case "rect3": { if (!p2) return []; const q = rect3Corners(p0, p1, p2); return [{ key: "w", label: "W", value: f(d2(q[0], q[1])) }, { key: "h", label: "H", value: f(d2(q[1], q[2])) }]; }
    case "rect3Center": { if (!p2) return []; const q = rect3CenterCorners(p0, p1, p2); return [{ key: "w", label: "W", value: f(d2(q[0], q[1])) }, { key: "h", label: "H", value: f(d2(q[1], q[2])) }]; }
    case "circle2": return [{ key: "d", label: "Ø", value: f(d2(p0, p1)) }];
    case "arcCenter": return [{ key: "r", label: "R", value: f(d2(p0, p1)) }];
    case "polyOut": return [{ key: "d", label: "Flats", value: f(2 * d2(p0, p1)) }, { key: "n", label: "Sides", value: String(sides) }];
    case "polyEdge": return [{ key: "l", label: "Side", value: f(d2(p0, p1)) }, { key: "n", label: "Sides", value: String(sides) }];
    case "slotOverall": case "slotCenter": {
      if (!p2) return [];
      const w = widthAcross(...slotEnds(t, p0, p1, 0), p2);
      return [{ key: "l", label: "L", value: f(t === "slotCenter" ? 2 * d2(p0, p1) : d2(p0, p1)) }, { key: "w", label: "W", value: f(w) }];
    }
    case "slotArc3": case "slotArcCenter": {
      if (!p3) return [];
      const c = t === "slotArc3" ? circumcenter(p0, p1, p2) : p0; if (!c) return [];
      const R = t === "slotArc3" ? d2(c, p0) : d2(p0, p1);
      return [{ key: "w", label: "W", value: f(2 * Math.abs(d2(c, p3) - R)) }];
    }
  }
  void sweep;
  return [];
}

// ------------------------------------------------------------------------------------------------ building

/** what the shapes are built with: the sketcher's own point, entity and constraint makers */
export interface ShapeBuilder {
  pt(p: V2, snap?: Snap): string;
  ent(e: Omit<SkEntity, "id"> | Record<string, unknown>): string;
  con(type: SkConstraintType, refs: string[], extra?: Partial<SkConstraint>): void;
  /** the suggested constraints (as snapped) are wanted: off on a second try when they clash */
  soft: boolean;
}
/** a size typed in: its value (mm) and what was typed */
export type Typed = Record<string, { v: number; expr: string } | undefined>;

const degenerate = () => { throw new Error("degenerate"); };

/** build a placed shape (`pts` every tap, `snaps` what each snapped to) */
export function buildShape(t: VariantTool, pts: V2[], snaps: (Snap | undefined)[], typed: Typed, b: ShapeBuilder, ctx: ShapeCtx): string[] {
  const [p0, p1, p2, p3, p4] = pts;
  const [s0, s1, s2] = snaps;
  const made: string[] = [];
  const E = (e: Record<string, unknown>) => { const id = b.ent(e); made.push(id); return id; };
  const loop = (ids: string[]) => ids.map((id, i) => E({ kind: "line", p1: id, p2: ids[(i + 1) % ids.length] }));
  const lvl = (s: Snap | undefined) => s?.line?.dir === "h" ? "horizontal" : s?.line?.dir === "v" ? "vertical" : null;
  switch (t) {
    case "lineMid": {
      let a = p1;
      if (typed.len) a = add(p0, mul(unit(sub(p1, p0)), typed.len.v / 2));
      if (d2(p0, a) < 1e-9) degenerate();
      const ia = b.pt(a, typed.len ? undefined : s1), ib = b.pt(sub(mul(p0, 2), a));
      const l = E({ kind: "line", p1: ib, p2: ia });
      const c = b.pt(p0, s0); E({ kind: "point", p: c, construction: true });
      b.con("midpoint", [c, l]);
      const dir = lvl(s1); if (dir) b.con(dir, [l]);
      if (typed.len) b.con("distance", [l], { expr: typed.len.expr, value: typed.len.v });
      break;
    }
    case "rect3": case "rect3Center": case "parallelogram": {
      let q = t === "rect3" ? rect3Corners(p0, p1, p2) : t === "rect3Center" ? rect3CenterCorners(p0, p1, p2) : [p0, p1, p2, add(p0, sub(p2, p1))];
      if (t !== "parallelogram" && (typed.w || typed.h)) {
        // a typed size: the same rectangle, resized (from the first corner; from the middle for the centre one)
        const u = unit(sub(q[1], q[0])), v = unit(sub(q[2], q[1]));
        const w = typed.w?.v ?? d2(q[0], q[1]), hh = typed.h?.v ?? d2(q[1], q[2]);
        const o = t === "rect3" ? q[0] : sub(sub(p0, mul(u, w / 2)), mul(v, hh / 2));
        q = [o, add(o, mul(u, w)), add(add(o, mul(u, w)), mul(v, hh)), add(o, mul(v, hh))];
      }
      if (d2(q[0], q[1]) < 1e-9 || d2(q[1], q[2]) < 1e-9 || Math.abs((q[1][0] - q[0][0]) * (q[2][1] - q[1][1]) - (q[1][1] - q[0][1]) * (q[2][0] - q[1][0])) < 1e-12) degenerate();
      const keep = t === "rect3Center" ? [undefined, undefined, undefined, undefined] : [s0, s1, t === "parallelogram" ? s2 : undefined, undefined];
      const ids = q.map((p, i) => b.pt(p, typed.w || typed.h ? (i === 0 && t === "rect3" ? s0 : undefined) : keep[i]));
      const [l1, l2, l3, l4] = loop(ids);
      b.con("parallel", [l1, l3]); b.con("parallel", [l2, l4]);
      if (t !== "parallelogram") b.con("perpendicular", [l1, l2]);
      const dir = t === "rect3Center" ? null : lvl(s1); if (dir) b.con(dir, [l1]);
      if (t === "rect3Center") { const c = b.pt(p0, s0); E({ kind: "point", p: c, construction: true }); b.con("symmetric", [ids[0], ids[2], c]); }
      if (typed.w) b.con("distance", [l1], { expr: typed.w.expr, value: typed.w.v });
      if (typed.h) b.con("distance", [l2], { expr: typed.h.expr, value: typed.h.v });
      break;
    }
    case "circle2": {
      const d = typed.d?.v ?? d2(p0, p1);
      if (d < 1e-9) degenerate();
      const c = add(p0, mul(unit(sub(p1, p0)), d / 2));
      const id = E({ kind: "circle", c: b.pt(c), r: d / 2 });
      for (const s of [s0, typed.d ? undefined : s1]) if (s?.kind === "point" && s.ref) b.con("onEntity", [s.ref, id]);
      if (typed.d) b.con("diameter", [id], { expr: typed.d.expr, value: typed.d.v });
      break;
    }
    case "circle3": {
      const c = circumcenter(p0, p1, p2);
      if (!c) throw new Error("Those three points are in a line — no circle goes through them");
      const id = E({ kind: "circle", c: b.pt(c), r: d2(c, p0) });
      for (const s of [s0, s1, s2]) if (s?.kind === "point" && s.ref) b.con("onEntity", [s.ref, id]);
      break;
    }
    case "circleTan2": case "circleTan3": {
      const c = t === "circleTan2" ? p2 : mid(mid(p0, p1), p2);
      const r = tanRadius(c, ctx);
      if (!(r > 1e-9)) degenerate();
      const id = E({ kind: "circle", c: b.pt(c), r });
      for (const e of ctx.picks) b.con("tangent", [e, id]);
      break;
    }
    case "arcCenter": {
      const r = typed.r?.v ?? d2(p0, p1);
      if (r < 1e-9) degenerate();
      const s = at(p0, r, ang(p0, p1)), e = at(p0, r, ang(p0, p2));
      const sp = centreSpan(p0, s, e, ctx.sweep);
      const c = b.pt(p0, s0);
      const a = b.pt(at(p0, r, sp.a0), ctx.sweep >= 0 && !typed.r ? s1 : undefined), z = b.pt(at(p0, r, sp.a0 + sp.sw));
      const id = E({ kind: "arc", c, s: a, e: z, r });
      if (typed.r) b.con("radius", [id], { expr: typed.r.expr, value: typed.r.v });
      break;
    }
    case "polyOut": case "polyEdge": {
      const k = ctx.sides;
      let c: V2, R: number, q: V2[];
      if (t === "polyOut") {
        const ap = typed.d ? typed.d.v / 2 : d2(p0, p1);
        if (ap < 1e-9) degenerate();
        c = p0; R = ap / Math.cos(Math.PI / k); q = polyCorners(c, R, ang(p0, p1) + Math.PI / k, k);
      } else {
        const e = typed.l ? add(p0, mul(unit(sub(p1, p0)), typed.l.v)) : p1;
        if (d2(p0, e) < 1e-9) degenerate();
        ({ c, R, pts: q } = polyEdgeCorners(p0, e, k));
      }
      const ids = q.map((p, i) => b.pt(p, t === "polyEdge" && !typed.l ? (i === 0 ? s0 : i === 1 ? s1 : undefined) : undefined));
      const lines = loop(ids);
      const ci = b.pt(c, t === "polyOut" ? s0 : undefined);
      // corners on a circle round it, sides all the same: regular. Across the flats, a circle inside touches the
      // sides too (as a nut's flats do) — its size is the one to dimension
      const circ = E({ kind: "circle", c: ci, r: R, construction: true });
      for (const id of ids) b.con("onEntity", [id, circ]);
      for (let i = 1; i < k; i++) b.con("equal", [lines[0], lines[i]]);
      if (t === "polyOut") {
        const inner = E({ kind: "circle", c: ci, r: R * Math.cos(Math.PI / k), construction: true });
        b.con("tangent", [lines[0], inner]);
        if (typed.d) b.con("diameter", [inner], { expr: typed.d.expr, value: typed.d.v });
      }
      if (t === "polyEdge") { const dir = lvl(s1); if (dir) b.con(dir, [lines[0]]); if (typed.l) b.con("distance", [lines[0]], { expr: typed.l.expr, value: typed.l.v }); }
      break;
    }
    case "slotOverall": case "slotCenter": {
      let w = typed.w?.v ?? widthAcross(...slotEnds(t, p0, p1, 0), p2);
      let [a, z] = [p0, p1];
      if (typed.l) {
        const u = unit(sub(p1, p0));
        z = t === "slotCenter" ? add(p0, mul(u, typed.l.v / 2)) : add(p0, mul(u, typed.l.v));
      }
      const L = d2(a, z);
      if (t === "slotOverall") w = Math.min(w, L * 0.999);
      const [c1, c2] = slotEnds(t, a, z, w);
      if (d2(c1, c2) < 1e-9 || w < 1e-9) degenerate();
      const ids = straightSlot(b, E, c1, c2, w / 2, undefined, t === "slotCenter" && !typed.l ? s1 : undefined);
      if (t === "slotCenter") { const m = b.pt(p0, s0); E({ kind: "point", p: m, construction: true }); b.con("midpoint", [m, ids.axis]); }
      if (typed.w) b.con("diameter", [ids.capA], { expr: typed.w.expr, value: typed.w.v });
      if (typed.l && t === "slotCenter") b.con("distance", [ids.c1, ids.c2], { expr: typed.l.expr, value: typed.l.v });
      const dir = lvl(s1); if (dir) b.con(dir, [ids.axis]);
      void a;
      break;
    }
    case "slotArc3": case "slotArcCenter": {
      let c: V2, R: number, a0: number, sw: number, flipped: boolean;
      if (t === "slotArc3") {
        const s = threeSpan(p0, p1, p2); if (!s) throw new Error("Those three points are in a line — no arc goes through them");
        ({ c, r: R, a0, sw, flipped } = s);
      } else {
        c = p0; R = d2(p0, p1);
        const s = centreSpan(p0, p1, p2, ctx.sweep); a0 = s.a0; sw = s.sw; flipped = ctx.sweep < 0;
      }
      const r = typed.w ? typed.w.v / 2 : Math.abs(d2(c, p3) - R);
      if (!(r > 1e-9) || r >= R) throw new Error(r >= R ? "That slot is wider than its curve allows — make it narrower" : "degenerate");
      const ci = b.pt(c, t === "slotArcCenter" ? s0 : undefined);
      const A = b.pt(at(c, R, a0), t === "slotArc3" ? (flipped ? s1 : s0) : flipped ? undefined : s1), B = b.pt(at(c, R, a0 + sw), t === "slotArc3" ? (flipped ? s0 : s1) : undefined);
      E({ kind: "arc", c: ci, s: A, e: B, r: R, construction: true });
      const oA = b.pt(at(c, R + r, a0)), iA = b.pt(at(c, R - r, a0)), oB = b.pt(at(c, R + r, a0 + sw)), iB = b.pt(at(c, R - r, a0 + sw));
      const outer = E({ kind: "arc", c: ci, s: oA, e: oB, r: R + r }), inner = E({ kind: "arc", c: ci, s: iA, e: iB, r: R - r });
      const capB = E({ kind: "arc", c: B, s: oB, e: iB, r }), capA = E({ kind: "arc", c: A, s: iA, e: oA, r });
      // (the ends come out the same size by themselves: each spans the gap between the two curves)
      b.con("tangent", [capA, outer]); b.con("tangent", [capA, inner]); b.con("tangent", [capB, outer]); b.con("tangent", [capB, inner]);
      if (typed.w) b.con("diameter", [capA], { expr: typed.w.expr, value: typed.w.v });
      break;
    }
    case "ellipse": case "ellipsePart": {
      const f = ellipseOf([p0, p1, p2]);
      if (!f || f.B < 1e-9) degenerate();
      const c = b.pt(p0, s0), a = b.pt(p1, s1), bb = b.pt(add(p0, mul(f!.v, f!.B)));
      const a2 = b.pt(sub(mul(p0, 2), p1)), b2 = b.pt(sub(p0, mul(f!.v, f!.B)));
      // its axes, as construction lines through the centre (to dimension the width and height)
      const ax = E({ kind: "line", p1: a2, p2: a, construction: true }), bx = E({ kind: "line", p1: b2, p2: bb, construction: true });
      b.con("midpoint", [c, ax]); b.con("midpoint", [c, bx]);
      const dir = lvl(s1); if (dir) b.con(dir, [ax]);
      if (t === "ellipse") { E({ kind: "ellipse", c, a, b: bb }); break; }
      const t0 = ellipseParam(f!, p3), t1 = ellipseParam(f!, p4);
      const [ta, tb] = ctx.sweep >= 0 ? [t0, t1] : [t1, t0];
      if (Math.abs(normAngle(tb - ta)) < 1e-6) degenerate();
      E({ kind: "ellipse", c, a, b: bb, s: b.pt(ellipsePoint(f!, ta)), e: b.pt(ellipsePoint(f!, tb)) });
      break;
    }
  }
  return made;
}

/** a straight slot round two centres (as the sketcher's own Slot builds it): two lines, two half-circle ends */
function straightSlot(b: ShapeBuilder, E: (e: Record<string, unknown>) => string, p0: V2, p1: V2, r: number, s0?: Snap, s1?: Snap) {
  const u = unit(sub(p1, p0)), nrm = left(u);
  const c1 = b.pt(p0, s0), c2 = b.pt(p1, s1);
  const a = b.pt(add(p0, mul(nrm, r))), bb = b.pt(add(p1, mul(nrm, r))), c = b.pt(sub(p1, mul(nrm, r))), d = b.pt(sub(p0, mul(nrm, r)));
  const la = E({ kind: "line", p1: d, p2: c });
  const arcB = E({ kind: "arc", c: c2, s: c, e: bb, r });
  const lb = E({ kind: "line", p1: bb, p2: a });
  const capA = E({ kind: "arc", c: c1, s: a, e: d, r });
  const axis = E({ kind: "line", p1: c1, p2: c2, construction: true });
  b.con("tangent", [la, arcB]); b.con("tangent", [lb, arcB]); b.con("tangent", [la, capA]); b.con("tangent", [lb, capA]);
  b.con("equal", [capA, arcB]);
  return { c1, c2, capA, axis };
}
