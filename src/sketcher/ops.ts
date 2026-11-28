// Sketch editing operations: fillet, offset, mirror, pattern and projected references.
// Pure functions on a SketchFeature so they can be previewed on a clone and unit-tested.
// Each operation throws an Error with a friendly message when it can't do what was asked;
// the sketcher's mutate() rolls the sketch back and shows that message.
import type { ConstructGeom, PlaneDef, SketchFeature, SkConstraint, SkConstraintType, SkEntity, V2, Vec3 } from "../core/types";
import { uid } from "../core/types";
import { isSystem } from "../core/solver";
import { cross, d2, dot, norm, normAngle, toLocal } from "../core/vec";
import { bezAt, bezDeriv, curveBeziers, spanBeziers, splineAt, splineBeziers, splinePoly, type Bez } from "../core/spline";
import { curveCrossings, curveParamNear, splineCrossings } from "../core/regions";

type Sk = SketchFeature;
const EPS = 1e-7;

// ------------------------------------------------------------------ helpers
export const ptOf = (sk: Sk, id: string): V2 => { const p = sk.points.find((q) => q.id === id); if (!p) throw new Error("missing point"); return [p.x, p.y]; };
const entOf = (sk: Sk, id: string) => sk.entities.find((e) => e.id === id);
function addPt(sk: Sk, p: V2, fixed = false): string { const id = uid("p"); sk.points.push({ id, x: p[0], y: p[1], ...(fixed ? { fixed: true } : {}) }); return id; }
function addEnt(sk: Sk, e: Omit<SkEntity, "id">): string { const id = uid("e"); sk.entities.push({ ...(e as any), id }); return id; }
function addCon(sk: Sk, type: SkConstraintType, refs: string[], extra: Partial<SkConstraint> = {}): string { const id = uid("c"); sk.constraints.push({ id, type, refs, ...extra }); return id; }
const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const addv = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: V2, s: number): V2 => [a[0] * s, a[1] * s];
const unit = (a: V2): V2 => { const l = Math.hypot(a[0], a[1]); return l < 1e-12 ? [0, 0] : [a[0] / l, a[1] / l]; };
const crossz = (a: V2, b: V2) => a[0] * b[1] - a[1] * b[0];
const dotv = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
const ends = (e: SkEntity): [string, string] | null => (e.kind === "line" ? [e.p1, e.p2] : e.kind === "arc" ? [e.s, e.e]
  : e.kind === "spline" && e.ends ? e.ends // a trimmed spline: its cut ends
  : e.kind === "spline" && !e.closed && e.pts.length >= 2 ? [e.pts[0], e.pts[e.pts.length - 1]]
  : e.kind === "ellipse" && e.s && e.e ? [e.s, e.e] : null);
const isCurve = (e: SkEntity) => e.kind === "line" || e.kind === "arc" || e.kind === "circle";

/** points that are the same location as `pid` through shared ids or coincident constraints */
function coincidentSet(sk: Sk, pid: string): Set<string> {
  const set = new Set([pid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of sk.constraints) {
      if (c.type !== "coincident") continue;
      const [a, b] = c.refs;
      if (set.has(a) && !set.has(b)) { set.add(b); grew = true; }
      if (set.has(b) && !set.has(a)) { set.add(a); grew = true; }
    }
  }
  return set;
}

// ------------------------------------------------------------------ fillet
export interface FilletPlan { l1: string; l2: string; k1: string; k2: string; corner: V2; t1: V2; t2: V2; c: V2; r: number }

/** the two lines meeting at a corner point (shared id or coincident), or null */
export function cornerLines(sk: Sk, pid: string): { l1: SkEntity & { kind: "line" }; k1: string; l2: SkEntity & { kind: "line" }; k2: string } | null {
  const same = coincidentSet(sk, pid);
  const hits: { l: SkEntity & { kind: "line" }; k: string }[] = [];
  for (const e of sk.entities) {
    if (e.kind !== "line" || isSystem(e.id)) continue;
    if (same.has(e.p1)) hits.push({ l: e, k: e.p1 });
    else if (same.has(e.p2)) hits.push({ l: e, k: e.p2 });
  }
  if (hits.length !== 2) return null;
  return { l1: hits[0].l, k1: hits[0].k, l2: hits[1].l, k2: hits[1].k };
}

export function planFillet(sk: Sk, pid: string, r: number): FilletPlan {
  const cl = cornerLines(sk, pid);
  if (!cl) throw new Error("Tap a corner where exactly two lines meet");
  if (!(r > 0)) throw new Error("The radius has to be more than zero");
  const P = ptOf(sk, cl.k1);
  const o1 = ptOf(sk, cl.l1.p1 === cl.k1 ? cl.l1.p2 : cl.l1.p1), o2 = ptOf(sk, cl.l2.p1 === cl.k2 ? cl.l2.p2 : cl.l2.p1);
  const L1 = d2(P, o1), L2 = d2(P, o2);
  const u1 = unit(sub(o1, P)), u2 = unit(sub(o2, P));
  const cosT = Math.max(-1, Math.min(1, dotv(u1, u2)));
  const th = Math.acos(cosT);
  if (th < (1 * Math.PI) / 180 || th > (179 * Math.PI) / 180) throw new Error("Those lines are (almost) in a straight line — nothing to round");
  const t = r / Math.tan(th / 2);
  if (t > L1 - 1e-6 || t > L2 - 1e-6) {
    const maxR = Math.min(L1, L2) * Math.tan(th / 2);
    throw new Error(`That radius is too big for these lines (max ≈ ${Math.floor(maxR * 100) / 100} mm)`);
  }
  const bis = unit(addv(u1, u2));
  return { l1: cl.l1.id, l2: cl.l2.id, k1: cl.k1, k2: cl.k2, corner: P, t1: addv(P, mul(u1, t)), t2: addv(P, mul(u2, t)), c: addv(P, mul(bis, r / Math.sin(th / 2))), r };
}

/** round the corner at `pid`; returns the new arc id */
export function applyFillet(sk: Sk, pid: string, r: number, radiusExpr?: string): string {
  const pl = planFillet(sk, pid, r);
  const l1 = entOf(sk, pl.l1) as SkEntity & { kind: "line" }, l2 = entOf(sk, pl.l2) as SkEntity & { kind: "line" };
  const gone = coincidentSet(sk, pid);
  // constraints tied to the sharp corner no longer make sense (it disappears)
  sk.constraints = sk.constraints.filter((c) => !c.refs.some((x) => gone.has(x)));
  const a = addPt(sk, pl.t1), b = addPt(sk, pl.t2), c = addPt(sk, pl.c);
  if (l1.p1 === pl.k1) l1.p1 = a; else l1.p2 = a;
  if (l2.p1 === pl.k2) l2.p1 = b; else l2.p2 = b;
  const ccw = crossz(sub(pl.t1, pl.c), sub(pl.t2, pl.c)) > 0;
  const arc = addEnt(sk, { kind: "arc", c, s: ccw ? a : b, e: ccw ? b : a, r, construction: !!(l1.construction && l2.construction) } as any);
  addCon(sk, "tangent", [l1.id, arc]);
  addCon(sk, "tangent", [l2.id, arc]);
  addCon(sk, "radius", [arc], { expr: radiusExpr ?? String(Math.round(r * 1e4) / 1e4), value: r });
  return arc;
}

/**
 * Cut a corner off at an angle: both lines pulled back `d` from the corner and joined by a new line. The corner stays
 * as a construction point, with construction lines back to the cut, so the cut's size is a dimension like any other.
 */
export function planChamfer(sk: Sk, pid: string, d: number) {
  const cl = cornerLines(sk, pid);
  if (!cl) throw new Error("Tap a corner where exactly two lines meet");
  if (!(d > 0)) throw new Error("The distance has to be more than zero");
  const P = ptOf(sk, cl.k1);
  const o1 = ptOf(sk, cl.l1.p1 === cl.k1 ? cl.l1.p2 : cl.l1.p1), o2 = ptOf(sk, cl.l2.p1 === cl.k2 ? cl.l2.p2 : cl.l2.p1);
  const L1 = d2(P, o1), L2 = d2(P, o2);
  const u1 = unit(sub(o1, P)), u2 = unit(sub(o2, P));
  const th = Math.acos(Math.max(-1, Math.min(1, dotv(u1, u2))));
  if (th < (1 * Math.PI) / 180 || th > (179 * Math.PI) / 180) throw new Error("Those lines are (almost) in a straight line — no corner to cut");
  if (d > L1 - 1e-6 || d > L2 - 1e-6) throw new Error(`That's more than these lines allow (max ≈ ${Math.floor(Math.min(L1, L2) * 100) / 100} mm)`);
  return { cl, corner: P, t1: addv(P, mul(u1, d)), t2: addv(P, mul(u2, d)) };
}
export function applyChamfer(sk: Sk, pid: string, d: number, expr?: string): string {
  const { cl, corner, t1, t2 } = planChamfer(sk, pid, d);
  const l1 = entOf(sk, cl.l1.id) as SkEntity & { kind: "line" }, l2 = entOf(sk, cl.l2.id) as SkEntity & { kind: "line" };
  const gone = coincidentSet(sk, pid);
  sk.constraints = sk.constraints.filter((c) => !c.refs.some((x) => gone.has(x)));
  const a = addPt(sk, t1), b = addPt(sk, t2);
  if (l1.p1 === cl.k1) l1.p1 = a; else l1.p2 = a;
  if (l2.p1 === cl.k2) l2.p1 = b; else l2.p2 = b;
  const ch = addEnt(sk, { kind: "line", p1: a, p2: b, construction: !!(l1.construction && l2.construction) } as any);
  const k = addPt(sk, corner);
  const c1 = addEnt(sk, { kind: "line", p1: a, p2: k, construction: true } as any), c2 = addEnt(sk, { kind: "line", p1: b, p2: k, construction: true } as any);
  addCon(sk, "parallel", [l1.id, c1]); addCon(sk, "parallel", [l2.id, c2]);
  addCon(sk, "equal", [c1, c2]);
  addCon(sk, "distance", [c1], { expr: expr ?? String(Math.round(d * 1e4) / 1e4), value: d });
  return ch;
}

// ------------------------------------------------------------------ chains
export interface Chain { items: { id: string; fwd: boolean }[]; closed: boolean }

/** walk outwards from an entity through points shared by exactly two curves of the same kind (normal/construction) */
/** `splines`: open splines join the chain too (sweep paths); otherwise only lines and arcs do */
export function chainFrom(sk: Sk, eid: string, opts: { splines?: boolean } = {}): Chain {
  const e0 = entOf(sk, eid);
  if (!e0 || !(isCurve(e0) || (opts.splines && (e0.kind === "spline" || e0.kind === "ellipse"))) || isSystem(e0.id)) throw new Error("Tap a line, arc or circle");
  if (e0.kind === "circle" || (e0.kind === "spline" && e0.closed && !e0.range) || (e0.kind === "ellipse" && !(e0.s && e0.e))) return { items: [{ id: e0.id, fwd: true }], closed: true };
  const constr = !!e0.construction;
  const pool = sk.entities.filter((e) => (e.kind === "line" || e.kind === "arc" || (opts.splines && ((e.kind === "spline" && (!e.closed || !!e.range)) || (e.kind === "ellipse" && !!e.s && !!e.e)))) && !isSystem(e.id) && !!e.construction === constr);
  // map every endpoint to a canonical id so coincident-constrained ends join
  const canon = new Map<string, string>();
  for (const e of pool) for (const p of ends(e)!) if (!canon.has(p)) { const set = coincidentSet(sk, p); for (const q of set) canon.set(q, p); }
  const cid = (p: string) => canon.get(p) ?? p;
  const at = new Map<string, SkEntity[]>();
  for (const e of pool) for (const p of ends(e)!) { const k = cid(p); at.set(k, [...(at.get(k) ?? []), e]); }
  const next = (node: string, from: SkEntity) => { const l = at.get(node) ?? []; return l.length === 2 ? l.find((x) => x !== from)! : null; };
  const startOf = (e: SkEntity, fwd: boolean) => cid(ends(e)![fwd ? 0 : 1]);
  const endOf = (e: SkEntity, fwd: boolean) => cid(ends(e)![fwd ? 1 : 0]);
  const items: { id: string; fwd: boolean }[] = [{ id: e0.id, fwd: true }];
  const used = new Set([e0.id]);
  // forwards
  let cur: SkEntity = e0, fwd = true, closed = false;
  for (;;) {
    const node = endOf(cur, fwd);
    const n = next(node, cur);
    if (!n) break;
    if (n.id === e0.id) { closed = true; break; }
    if (used.has(n.id)) break;
    const nf = startOf(n, true) === node;
    items.push({ id: n.id, fwd: nf }); used.add(n.id); cur = n; fwd = nf;
  }
  if (!closed) {
    cur = e0; fwd = true;
    for (;;) {
      const node = startOf(cur, fwd);
      const n = next(node, cur);
      if (!n || used.has(n.id)) break;
      const nf = endOf(n, true) === node;
      items.unshift({ id: n.id, fwd: nf }); used.add(n.id); cur = n; fwd = nf;
    }
  }
  return { items, closed };
}

/** sampled polyline of an entity in traversal order */
function samples(sk: Sk, e: SkEntity, fwd: boolean, n = 16): V2[] {
  if (e.kind === "line") { const a = ptOf(sk, e.p1), b = ptOf(sk, e.p2); return fwd ? [a, b] : [b, a]; }
  if (e.kind === "circle") { const c = ptOf(sk, e.c); return Array.from({ length: n + 1 }, (_, i) => [c[0] + e.r * Math.cos((2 * Math.PI * i) / n), c[1] + e.r * Math.sin((2 * Math.PI * i) / n)] as V2); }
  if (e.kind === "arc") {
    const c = ptOf(sk, e.c), s = ptOf(sk, e.s), en = ptOf(sk, e.e);
    const a0 = Math.atan2(s[1] - c[1], s[0] - c[0]); const sw = normAngle(Math.atan2(en[1] - c[1], en[0] - c[0]) - a0) || 2 * Math.PI;
    const pts = Array.from({ length: n + 1 }, (_, i) => { const a = a0 + (sw * i) / n; return [c[0] + e.r * Math.cos(a), c[1] + e.r * Math.sin(a)] as V2; });
    return fwd ? pts : pts.reverse();
  }
  return [];
}
export function chainArea(sk: Sk, ch: Chain): number {
  const poly: V2[] = [];
  for (const it of ch.items) { const s = samples(sk, entOf(sk, it.id)!, it.fwd); poly.push(...(poly.length ? s.slice(1) : s)); }
  let a = 0;
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

// ------------------------------------------------------------------ offset
type OffCurve =
  | { kind: "line"; a: V2; b: V2; src: string }
  | { kind: "arc"; c: V2; cId: string; r: number; a: V2; b: V2; ccw: boolean; src: string } // a→b in traversal order
  | { kind: "circle"; cId: string; r: number; src: string };

function lineLine(a: V2, b: V2, c: V2, d: V2): V2 | null {
  const r = sub(b, a), s = sub(d, c); const den = crossz(r, s);
  if (Math.abs(den) < 1e-12) return null;
  const t = crossz(sub(c, a), s) / den;
  return addv(a, mul(r, t));
}
function lineCircle(a: V2, b: V2, c: V2, r: number): V2[] {
  const d = unit(sub(b, a)); const f = sub(a, c);
  const B = dotv(f, d), C = dotv(f, f) - r * r; const disc = B * B - C;
  if (disc < -1e-9) return [];
  const sq = Math.sqrt(Math.max(0, disc));
  return [addv(a, mul(d, -B - sq)), addv(a, mul(d, -B + sq))];
}
function circleCircle(c1: V2, r1: number, c2: V2, r2: number): V2[] {
  const d = d2(c1, c2); if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d); const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const m = addv(c1, mul(sub(c2, c1), a / d)); const n: V2 = [-(c2[1] - c1[1]) / d, (c2[0] - c1[0]) / d];
  return [addv(m, mul(n, h)), addv(m, mul(n, -h))];
}
function joinPoint(A: OffCurve, B: OffCurve, near: V2): V2 | null {
  const cands: V2[] = [];
  if (A.kind === "line" && B.kind === "line") { const p = lineLine(A.a, A.b, B.a, B.b); if (p) cands.push(p); }
  else if (A.kind === "line" && B.kind === "arc") cands.push(...lineCircle(A.a, A.b, B.c, B.r));
  else if (A.kind === "arc" && B.kind === "line") cands.push(...lineCircle(B.a, B.b, A.c, A.r));
  else if (A.kind === "arc" && B.kind === "arc") cands.push(...circleCircle(A.c, A.r, B.c, B.r));
  if (!cands.length) return null;
  cands.sort((p, q) => d2(p, near) - d2(q, near));
  return cands[0];
}

/**
 * Offset a chain by `dist` (positive = outward for closed loops, left of the chain for open ones; `flip` swaps).
 * Lines stay parallel to their originals, arcs share their original centre (concentric), corners are re-joined.
 */
/**
 * Offset a spline: a new spline through points pushed out sideways from it (at each of its own points and halfway
 * between), so it runs parallel. Open splines go to the left of their direction (flip: right); closed ones outwards
 * (flip: inwards).
 */
export function applySplineOffset(sk: Sk, eid: string, dist: number, flip = false): string[] {
  if (!(Math.abs(dist) > 1e-9)) throw new Error("The offset distance can't be zero");
  const e = entOf(sk, eid);
  if (!e || (e.kind !== "spline" && e.kind !== "ellipse")) throw new Error("Tap a spline");
  // (an ellipse too: its offset isn't an ellipse, so it comes out as a spline that follows it)
  const cb = curveBeziers(e, (id) => ptOf(sk, id));
  const closed = !!cb?.closed; // a trimmed loop is an open stretch
  const bs = cb?.bs ?? [];
  if (!bs.length) throw new Error("That spline is too short to offset");
  let side = 1;
  if (closed) { const poly = splinePoly(bs, 16); let a = 0; for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; a += p[0] * q[1] - q[0] * p[1]; } side = a > 0 ? -1 : 1; }
  if (flip) side = -side;
  const off = dist * side;
  // the true offset curve, t over the whole stretch (0…1, as splineAt over its spans)
  const n = bs.length;
  const trueAt = (t: number): V2 => {
    const x = Math.min(n, Math.max(0, t * n)), i = Math.min(n - 1, Math.floor(x)), u = x - i;
    const p = bezAt(bs[i], u), d = bezDeriv(bs[i], u), l = Math.hypot(d[0], d[1]) || 1;
    return [p[0] - (d[1] / l) * off, p[1] + (d[0] / l) * off];
  };
  const truePoly: V2[] = []; for (let k = 0; k <= n * 64; k++) truePoly.push(trueAt(k / (n * 64)));
  // offsetting into a bend tighter than the distance folds the curve over itself: refuse rather than make a knot
  if (selfCrosses(truePoly, closed)) throw new Error(`That's further than the tightest bend allows on that side — try less than ${fmtMm(minRadius(bs))} or the other side`);
  const offTrue = (p: V2) => { let best = Infinity; for (let k = 0; k + 1 < truePoly.length; k++) best = Math.min(best, segDist(p, truePoly[k], truePoly[k + 1])); return best; };
  // fit a spline through samples of it, adding samples where the fit strays (> 0.02 mm, or 0.1% of the size)
  const size = Math.max(...truePoly.map((q) => Math.max(Math.abs(q[0]), Math.abs(q[1]))), 1);
  const tol = Math.max(0.02, size * 1e-3);
  let ts: number[] = []; for (let k = 0; k <= n * 2; k++) ts.push(k / (n * 2));
  if (closed) ts.pop(); // a loop's last sample is its first
  for (let pass = 0; pass < 8 && ts.length < n * 12; pass++) {
    const q = ts.map(trueAt), fb = splineBeziers(q, closed), add: number[] = [];
    fb.forEach((b, k) => {
      let worst = 0; for (const u of [0.25, 0.5, 0.75]) worst = Math.max(worst, offTrue(bezAt(b, u)));
      if (worst > tol) { const t0 = ts[k], t1 = k + 1 < ts.length ? ts[k + 1] : 1; add.push((t0 + t1) / 2); }
    });
    if (!add.length) break;
    ts = [...ts, ...add].sort((a, b) => a - b);
  }
  const out = ts.map(trueAt);
  const ids = out.map((p) => addPt(sk, p));
  return [addEnt(sk, { kind: "spline", pts: ids, closed, construction: !!e.construction } as any)];
}

export function applyOffset(sk: Sk, eid: string, dist: number, flip = false): string[] {
  if (entOf(sk, eid)?.kind === "spline" || entOf(sk, eid)?.kind === "ellipse") return applySplineOffset(sk, eid, dist, flip);
  if (!(Math.abs(dist) > 1e-9)) throw new Error("The offset distance can't be zero");
  const ch = chainFrom(sk, eid);
  const constr = !!entOf(sk, eid)!.construction;
  let side = 1; // +1 = left of travel direction
  if (ch.closed && !(ch.items.length === 1 && entOf(sk, ch.items[0].id)!.kind === "circle")) side = chainArea(sk, ch) > 0 ? -1 : 1; // outward
  if (flip) side = -side;
  const off = dist * side;
  const curves: OffCurve[] = ch.items.map(({ id, fwd }) => {
    const e = entOf(sk, id)!;
    if (e.kind === "circle") {
      const r = e.r + (flip ? -dist : dist);
      if (r <= 1e-6) throw new Error("That offset is bigger than the circle");
      return { kind: "circle", cId: e.c, r, src: id };
    }
    if (e.kind === "line") {
      let a = ptOf(sk, e.p1), b = ptOf(sk, e.p2); if (!fwd) [a, b] = [b, a];
      const n = unit([-(b[1] - a[1]), b[0] - a[0]]);
      return { kind: "line", a: addv(a, mul(n, off)), b: addv(b, mul(n, off)), src: id };
    }
    const arc = e as SkEntity & { kind: "arc" };
    const c = ptOf(sk, arc.c);
    const ccw = fwd; // stored arcs run CCW from s to e
    const r = arc.r + (ccw ? -off : off); // left of a CCW arc is towards its centre
    if (r <= 1e-6) throw new Error("That offset is bigger than an arc in this shape");
    let a = ptOf(sk, arc.s), b = ptOf(sk, arc.e); if (!fwd) [a, b] = [b, a];
    const ra = mul(unit(sub(a, c)), r), rb = mul(unit(sub(b, c)), r);
    return { kind: "arc", c, cId: arc.c, r, a: addv(c, ra), b: addv(c, rb), ccw, src: id };
  });
  if (curves.length === 1 && curves[0].kind === "circle") {
    const cv = curves[0];
    return [addEnt(sk, { kind: "circle", c: cv.cId, r: cv.r, construction: constr } as any)];
  }
  // joints: original shared corner between i and i+1
  const n = curves.length;
  const joints: V2[] = [];
  const corner = (i: number): V2 => { const it = ch.items[i]; const e = entOf(sk, it.id)!; const en = ends(e)!; return ptOf(sk, en[it.fwd ? 1 : 0]); };
  const jointCount = ch.closed ? n : n - 1;
  const extra: { at: number; a: V2; b: V2 }[] = []; // gap fillers
  for (let i = 0; i < jointCount; i++) {
    const A = curves[i], B = curves[(i + 1) % n];
    const ea = (A as any).b as V2, sb = (B as any).a as V2;
    if (d2(ea, sb) < 1e-6 * Math.max(1, Math.abs(dist))) { joints.push(mul(addv(ea, sb), 0.5)); continue; }
    const p = joinPoint(A, B, corner(i));
    if (p && d2(p, corner(i)) < Math.abs(dist) * 20 + 1e-6) joints.push(p);
    else { joints.push(ea); extra.push({ at: i, a: ea, b: sb }); }
  }
  // assemble endpoints
  const pts: { a: V2; b: V2 }[] = curves.map((cv) => ({ a: (cv as any).a, b: (cv as any).b }));
  for (let i = 0; i < jointCount; i++) {
    const filler = extra.find((x) => x.at === i);
    pts[i].b = joints[i];
    if (!filler) pts[(i + 1) % n].a = joints[i];
  }
  // sanity: lines must not flip, arcs must not wrap around
  curves.forEach((cv, i) => {
    if (cv.kind === "line" && dotv(sub(pts[i].b, pts[i].a), sub(cv.b, cv.a)) <= 1e-9) throw new Error("That offset is too big for this shape");
    if (cv.kind === "arc") {
      const sw = (p: V2, q: V2) => { const a0 = Math.atan2(p[1] - cv.c[1], p[0] - cv.c[0]), a1 = Math.atan2(q[1] - cv.c[1], q[0] - cv.c[0]); return cv.ccw ? normAngle(a1 - a0) : normAngle(a0 - a1); };
      const before = sw(cv.a, cv.b), after = sw(pts[i].a, pts[i].b);
      if (after < 1e-6 || Math.abs(after - before) > Math.PI) throw new Error("That offset is too big for this shape");
    }
  });
  // create points: one per joint, plus open-chain ends
  const jointIds = joints.map((p) => addPt(sk, p));
  const startId = ch.closed ? jointIds[n - 1] : addPt(sk, pts[0].a);
  const endId = ch.closed ? jointIds[n - 1] : addPt(sk, pts[n - 1].b);
  const made: string[] = [];
  const srcToNew = new Map<string, string>();
  for (let i = 0; i < n; i++) {
    const cv = curves[i];
    const filler = extra.find((x) => x.at === i - 1 || (ch.closed && i === 0 && x.at === n - 1));
    const aId = filler ? addPt(sk, pts[i].a) : i === 0 ? startId : jointIds[i - 1];
    const bId = i === n - 1 ? endId : jointIds[i];
    if (filler) made.push(addEnt(sk, { kind: "line", p1: jointIds[(i - 1 + n) % n], p2: aId, construction: constr } as any));
    if (cv.kind === "line") {
      const id = addEnt(sk, { kind: "line", p1: aId, p2: bId, construction: constr } as any);
      addCon(sk, "parallel", [id, cv.src]);
      made.push(id);
    } else if (cv.kind === "arc") {
      made.push(addEnt(sk, { kind: "arc", c: cv.cId, s: cv.ccw ? aId : bId, e: cv.ccw ? bId : aId, r: cv.r, construction: constr } as any));
    }
    srcToNew.set(cv.src, made[made.length - 1]);
  }
  // keep smooth joints smooth: tangencies between chain members carry over to the offset copy
  const tans = sk.constraints.filter((c) => c.type === "tangent" && srcToNew.has(c.refs[0]) && srcToNew.has(c.refs[1]));
  // a loop that's smooth all the way round would make the last tangency redundant — it follows from the others
  if (ch.closed && tans.length >= n) tans.pop();
  for (const c of tans) addCon(sk, "tangent", [srcToNew.get(c.refs[0])!, srcToNew.get(c.refs[1])!]);
  return made;
}

// ------------------------------------------------------------------ mirror
/** mirror entities across a line; copies are tied to the originals with symmetry constraints */
export function applyMirror(sk: Sk, ids: string[], lineId: string): string[] {
  const ln = entOf(sk, lineId);
  if (!ln || ln.kind !== "line") throw new Error("Pick a straight line (or an axis) to mirror across");
  const a = ptOf(sk, ln.p1), b = ptOf(sk, ln.p2);
  const dir = unit(sub(b, a));
  if (!dir[0] && !dir[1]) throw new Error("That mirror line has no length");
  const reflect = (p: V2): V2 => { const v = sub(p, a); const along = mul(dir, dotv(v, dir)); return addv(a, sub(mul(along, 2), v)); };
  const onLine = (p: V2) => Math.abs(crossz(sub(p, a), dir)) < 1e-6;
  const ents = ids.map((id) => entOf(sk, id)).filter((e): e is SkEntity => !!e && e.id !== lineId && !isSystem(e.id));
  if (!ents.length) throw new Error("Select the shapes to mirror first");
  const map = new Map<string, string>();
  const mp = (pid: string) => {
    if (map.has(pid)) return map.get(pid)!;
    const p = ptOf(sk, pid);
    if (onLine(p)) { map.set(pid, pid); return pid; }
    const nid = addPt(sk, reflect(p));
    addCon(sk, "symmetric", [pid, nid, lineId]);
    map.set(pid, nid);
    return nid;
  };
  const made: string[] = [];
  for (const e of ents) {
    const cons = !!e.construction;
    if (e.kind === "line") made.push(addEnt(sk, { kind: "line", p1: mp(e.p1), p2: mp(e.p2), construction: cons } as any));
    else if (e.kind === "point") made.push(addEnt(sk, { kind: "point", p: mp(e.p), construction: cons } as any));
    else if (e.kind === "circle") { const id = addEnt(sk, { kind: "circle", c: mp(e.c), r: e.r, construction: cons } as any); addCon(sk, "equal", [e.id, id]); made.push(id); }
    else if (e.kind === "arc") made.push(addEnt(sk, { kind: "arc", c: mp(e.c), s: mp(e.e), e: mp(e.s), r: e.r, construction: cons } as any)); // reflection flips the turning direction
    else if (e.kind === "spline") made.push(addEnt(sk, { kind: "spline", pts: e.pts.map(mp), closed: !!e.closed, range: e.range, ends: e.ends?.map(mp), cp: e.cp, construction: cons } as any));
    // (a reflected part ellipse runs the other way round: its ends swap)
    else if (e.kind === "ellipse") made.push(addEnt(sk, { kind: "ellipse", c: mp(e.c), a: mp(e.a), b: mp(e.b), ...(e.s && e.e ? { s: mp(e.e), e: mp(e.s) } : {}), construction: cons } as any));
  }
  return made;
}

// ------------------------------------------------------------------ pattern
export interface PatternOpts { kind: "linear" | "circular"; count: number; spacing: number; angle: number; total: number; center: V2 }

const COPY_TYPES: SkConstraintType[] = ["coincident", "horizontal", "vertical", "parallel", "perpendicular", "collinear", "equal", "tangent", "concentric", "midpoint", "onEntity", "symmetric"];

/** copies of the entities in a row or around a centre; copies keep the originals' internal shape relations */
export function applyPattern(sk: Sk, ids: string[], o: PatternOpts): string[] {
  const ents = ids.map((id) => entOf(sk, id)).filter((e): e is SkEntity => !!e && !isSystem(e.id));
  if (!ents.length) throw new Error("Select the shapes to pattern first");
  const count = Math.round(o.count);
  if (!(count >= 2)) throw new Error("A pattern needs at least 2 copies");
  if (count > 200) throw new Error("That's a lot of copies — 200 is the limit");
  if (o.kind === "linear" && !(Math.abs(o.spacing) > 1e-9)) throw new Error("The spacing can't be zero");
  const step = o.kind === "circular" ? ((Math.abs(Math.abs(o.total) - 360) < 1e-9 ? o.total / count : o.total / (count - 1)) * Math.PI) / 180 : 0;
  if (o.kind === "circular" && !(Math.abs(step) > 1e-9)) throw new Error("The pattern angle can't be zero");
  const pointIds = new Set<string>(); for (const e of ents) for (const p of entPoints(e)) pointIds.add(p);
  const inSel = new Set<string>([...pointIds, ...ents.map((e) => e.id)]);
  const internal = sk.constraints.filter((c) => COPY_TYPES.includes(c.type) && c.refs.every((r) => inSel.has(r)) && !(o.kind === "circular" && (c.type === "horizontal" || c.type === "vertical")));
  const made: string[] = [];
  for (let k = 1; k < count; k++) {
    const tf = (p: V2): V2 => {
      if (o.kind === "linear") { const a = (o.angle * Math.PI) / 180; return [p[0] + Math.cos(a) * o.spacing * k, p[1] + Math.sin(a) * o.spacing * k]; }
      const t = step * k, v = sub(p, o.center);
      return addv(o.center, [v[0] * Math.cos(t) - v[1] * Math.sin(t), v[0] * Math.sin(t) + v[1] * Math.cos(t)]);
    };
    const map = new Map<string, string>();
    for (const pid of pointIds) map.set(pid, addPt(sk, tf(ptOf(sk, pid))));
    for (const e of ents) {
      const ne: any = { ...e, id: undefined, construction: !!e.construction };
      delete ne.id; delete ne.ref; delete ne.link;
      for (const key of ["p1", "p2", "c", "s", "e", "p", "a", "b"]) if (ne[key]) ne[key] = map.get(ne[key]);
      if (Array.isArray(ne.pts)) ne.pts = ne.pts.map((q: string) => map.get(q));
      if (Array.isArray(ne.ends)) ne.ends = ne.ends.map((q: string) => map.get(q));
      const id = addEnt(sk, ne);
      map.set(e.id, id); made.push(id);
      if ((e.kind === "circle" || e.kind === "arc") && !internal.some((c) => c.type === "equal" && c.refs.includes(e.id))) addCon(sk, "equal", [e.id, id]);
    }
    for (const c of internal) addCon(sk, c.type, c.refs.map((r) => map.get(r)!), c.neg ? { neg: true } : {});
  }
  return made;
}
export function entPoints(e: SkEntity): string[] {
  if (e.kind === "spline") return [...e.pts, ...(e.ends ?? [])];
  if (e.kind === "ellipse") return [e.c, e.a, e.b, ...(e.s && e.e ? [e.s, e.e] : [])];
  if (e.kind === "line") return [e.p1, e.p2];
  if (e.kind === "circle") return [e.c];
  if (e.kind === "arc") return [e.c, e.s, e.e];
  return [e.p];
}

// ------------------------------------------------------------------ projection
export type ProjPrim =
  | { kind: "line"; a: V2; b: V2 }
  | { kind: "circle"; c: V2; r: number }
  | { kind: "arc"; c: V2; r: number; s: V2; e: V2 } // CCW s → e
  | { kind: "poly"; pts: V2[]; closed: boolean }
  | { kind: "point"; p: V2 };

/** a projection's shape, e.g. "line|arc|poly12c" — a linked projection only updates while this stays the same */
export const primSig = (ps: ProjPrim[]) => ps.map((p) => (p.kind === "poly" ? `poly${p.pts.length}${p.closed ? "c" : ""}` : p.kind)).join("|");
/** points of a primitive in slot order */
export const primPts = (p: ProjPrim): V2[] => (p.kind === "line" ? [p.a, p.b] : p.kind === "circle" ? [p.c] : p.kind === "arc" ? [p.c, p.s, p.e] : p.kind === "point" ? [p.p] : p.pts);

/**
 * add projected (fixed reference) geometry; endpoints that land on existing reference points are shared.
 * `slots` record, per primitive, the points (line a,b · circle c · arc c,s,e · polyline points) and entities made.
 */
export function addProjected(sk: Sk, prims: ProjPrim[], construction: boolean): { made: string[]; slots: { pts: string[]; ents: (string | null)[] }[] } {
  const made: string[] = [];
  const slots: { pts: string[]; ents: (string | null)[] }[] = [];
  const refPts = () => sk.points.filter((p) => p.fixed && !isSystem(p.id));
  const pointAt = (p: V2): string => {
    const hit = refPts().find((q) => Math.hypot(q.x - p[0], q.y - p[1]) < 1e-5);
    return hit ? hit.id : addPt(sk, p, true);
  };
  const dupLine = (a: string, b: string) => sk.entities.some((e) => e.kind === "line" && ((e.p1 === a && e.p2 === b) || (e.p1 === b && e.p2 === a)));
  for (const pr of prims) {
    if (pr.kind === "line") {
      const a = pointAt(pr.a), b = pointAt(pr.b);
      const ok = d2(pr.a, pr.b) >= 1e-6 && !dupLine(a, b);
      const id = ok ? addEnt(sk, { kind: "line", p1: a, p2: b, construction, ref: true } as any) : null;
      if (id) made.push(id);
      slots.push({ pts: [a, b], ents: [id] });
    } else if (pr.kind === "circle") {
      const c = pointAt(pr.c);
      const ok = pr.r >= 1e-6 && !sk.entities.some((e) => e.kind === "circle" && e.c === c && Math.abs(e.r - pr.r) < 1e-6);
      const id = ok ? addEnt(sk, { kind: "circle", c, r: pr.r, construction, ref: true } as any) : null;
      if (id) made.push(id);
      slots.push({ pts: [c], ents: [id] });
    } else if (pr.kind === "arc") {
      const c = pointAt(pr.c), s = pointAt(pr.s), e = pointAt(pr.e);
      const ok = !sk.entities.some((x) => x.kind === "arc" && x.c === c && x.s === s && x.e === e);
      const id = ok ? addEnt(sk, { kind: "arc", c, s, e, r: pr.r, construction, ref: true } as any) : null;
      if (id) made.push(id);
      slots.push({ pts: [c, s, e], ents: [id] });
    } else if (pr.kind === "point") {
      const p = pointAt(pr.p);
      const id = sk.entities.some((e) => e.kind === "point" && e.p === p) ? null : addEnt(sk, { kind: "point", p, construction, ref: true } as any);
      if (id) made.push(id);
      slots.push({ pts: [p], ents: [id] });
    } else {
      const ids = pr.pts.map(pointAt);
      const n = pr.closed ? ids.length : ids.length - 1;
      const ents: (string | null)[] = [];
      for (let i = 0; i < n; i++) {
        const a = ids[i], b = ids[(i + 1) % ids.length];
        const id = a === b || dupLine(a, b) ? null : addEnt(sk, { kind: "line", p1: a, p2: b, construction, ref: true } as any);
        if (id) made.push(id);
        ents.push(id);
      }
      slots.push({ pts: ids, ents });
    }
  }
  if (!made.length) throw new Error("That's already projected");
  return { made, slots };
}

/**
 * Construction geometry flattened onto a sketch plane: a point as a point; an axis as a line (or, standing straight
 * up out of the sketch, the point where it goes through); a plane as the line where it cuts the sketch. The lines
 * run as far as the axis / plane is drawn in the view. Throws (with a friendly message) when there's nothing to show.
 */
export function projectConstruct(g: ConstructGeom, pl: PlaneDef): ProjPrim[] {
  const n = norm(pl.normal);
  const L = (p: Vec3): V2 => { const l = toLocal(pl, p); return [l[0], l[1]]; };
  const along = (a: Vec3, d: Vec3, k: number): Vec3 => [a[0] + d[0] * k, a[1] + d[1] * k, a[2] + d[2] * k];
  if (g.kind === "point") return [{ kind: "point", p: L(g.p) }];
  if (g.kind === "axis") {
    const d = norm(g.dir);
    if (Math.abs(dot(d, n)) > 0.9999) {
      // straight through the sketch: where it crosses it
      const t = dot([pl.origin[0] - g.origin[0], pl.origin[1] - g.origin[1], pl.origin[2] - g.origin[2]], n) / dot(d, n);
      return [{ kind: "point", p: L(along(g.origin, d, t)) }];
    }
    const a = L(along(g.at, d, -g.size / 2)), b = L(along(g.at, d, g.size / 2));
    return [{ kind: "line", a, b }];
  }
  const m = norm(g.plane.normal);
  const u = cross(m, n);
  const uu = dot(u, u);
  if (uu < 1e-8) throw new Error("That plane lies flat to the sketch, so it doesn't cross it");
  // a point on both planes, nearest the plane's drawn middle; the line runs along both
  const d1 = dot(m, g.plane.origin), d2_ = dot(n, pl.origin);
  const q0 = cross(n, u), q1 = cross(u, m);
  const p0: Vec3 = [(q0[0] * d1 + q1[0] * d2_) / uu, (q0[1] * d1 + q1[1] * d2_) / uu, (q0[2] * d1 + q1[2] * d2_) / uu];
  const ud = norm(u), c = along(p0, ud, dot([g.at[0] - p0[0], g.at[1] - p0[1], g.at[2] - p0[2]], ud));
  return [{ kind: "line", a: L(along(c, ud, -g.size / 2)), b: L(along(c, ud, g.size / 2)) }];
}

/** forget links whose geometry has all been deleted; deleted entities leave a gap in their link's slots */
export function pruneLinks(sk: Sk) {
  if (!sk.links?.length) return;
  const have = new Set(sk.entities.map((e) => e.id));
  for (const l of sk.links) for (const sl of l.slots) sl.ents = sl.ents.map((id) => (id && have.has(id) ? id : null));
  sk.links = sk.links.filter((l) => l.slots.some((sl) => sl.ents.some(Boolean)));
  for (const e of sk.entities) if ((e as any).link && !sk.links.some((l) => l.id === (e as any).link)) delete (e as any).link;
  if (!sk.links.length) delete sk.links;
}

export { EPS };

/**
 * After a trimmed spline's points (or the curves it was cut by) moved: each cut end slides to where its cutting
 * curve now crosses the spline (the crossing nearest where it was), and the end points go back exactly onto the
 * ends of the stretch.
 */
export function syncSplineEnds(sk: Sk) {
  for (const e of sk.entities) {
    if (e.kind !== "spline" || !e.range || !e.ends) continue;
    const pts = e.pts.map((id) => sk.points.find((q) => q.id === id)).filter(Boolean) as { x: number; y: number }[];
    if (pts.length !== e.pts.length || pts.length < 2) continue;
    const loop = !!e.closed && pts.length >= 3;
    const full = spanBeziers(pts.map((p) => [p.x, p.y] as V2), loop, e.cp);
    const next: [number, number] = [e.range[0], e.range[1]];
    for (const i of [0, 1] as const) {
      const by = e.cutBy?.[i];
      if (!by || !entOf(sk, by)) continue;
      const gap = (a: number, b: number) => (loop ? Math.min(Math.abs(a - b), 1 - Math.abs(a - b)) : Math.abs(a - b));
      const xs = splineCrossings(sk, e.id, by).map((c) => c.t).sort((a, b) => gap(a, e.range![i]) - gap(b, e.range![i]));
      if (xs.length && gap(xs[0], e.range[i]) < 0.25) next[i] = xs[0];
    }
    // (an open stretch has to keep running forwards; if the crossings swapped round, leave it as it was)
    if (loop || next[1] > next[0] + 1e-6) e.range = next;
    e.ends.forEach((pid, i) => {
      const p = sk.points.find((q) => q.id === pid); if (!p) return;
      const at = splineAt(full, e.range![i]);
      p.x = at[0]; p.y = at[1];
    });
  }
}
function segDist(p: V2, a: V2, b: V2): number {
  const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2));
  return Math.hypot(p[0] - a[0] - vx * t, p[1] - a[1] - vy * t);
}
function selfCrosses(poly: V2[], closed: boolean): boolean {
  const n = poly.length - 1;
  const hit = (a: V2, b: V2, c: V2, d: V2) => {
    const d1 = crossz(sub(b, a), sub(c, a)), d2_ = crossz(sub(b, a), sub(d, a)), d3 = crossz(sub(d, c), sub(a, c)), d4 = crossz(sub(d, c), sub(b, c));
    return d1 * d2_ < 0 && d3 * d4 < 0;
  };
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    if (closed && i === 0 && j === n - 1) continue;
    if (hit(poly[i], poly[i + 1], poly[j], poly[j + 1])) return true;
  }
  return false;
}
/** the tightest radius of curvature along some spans (sampled) */
function minRadius(bs: Bez[]): number {
  let r = Infinity;
  for (const b of bs) for (let k = 0; k <= 16; k++) {
    const u = k / 16, d = bezDeriv(b, u);
    const v = 1 - u, dd: V2 = [6 * v * (b[2][0] - 2 * b[1][0] + b[0][0]) + 6 * u * (b[3][0] - 2 * b[2][0] + b[1][0]), 6 * v * (b[2][1] - 2 * b[1][1] + b[0][1]) + 6 * u * (b[3][1] - 2 * b[2][1] + b[1][1])];
    const c = Math.abs(crossz(d, dd)) / Math.pow(Math.hypot(d[0], d[1]) || 1e-9, 3);
    if (c > 1e-12) r = Math.min(r, 1 / c);
  }
  return r;
}
const fmtMm = (v: number) => (isFinite(v) ? `${Math.max(0, v).toFixed(v < 1 ? 2 : 1)} mm` : "that");

// ------------------------------------------------------------------ trim
/**
 * Trim a line, an arc or a circle: the stretch under `at`, between the nearest things crossing it on either side (or
 * its own end), goes; the rest stays what it was.
 *  - What's left keeps the original's constraints where they still mean the same (level, upright, parallel, square,
 *    tangent, its radius); a second piece of a line is held in line with the first the way it was held (level /
 *    upright, else parallel), a second piece of an arc keeps the centre and the size. A line's own length, "equal"
 *    and "midpoint" no longer mean what they did, and go.
 *  - Each new end sits on what cut it: it shares the cutting curve's own end when that's exactly there (a T), else —
 *    with `hold` — it's kept on the curve by an On constraint, so the corner stays a corner when things move.
 *  - A circle cut between two crossings becomes the arc that's left (the same shape, with its constraints); with
 *    nothing crossing a shape (or a circle crossed once), there's no piece to take: the whole of it goes.
 * Returns "piece" or "all" (the whole shape was removed).
 */
export function applyTrim(sk: Sk, eid: string, at: V2, hold = true): "piece" | "all" {
  const e = entOf(sk, eid);
  if (!e || (e.kind !== "line" && e.kind !== "arc" && e.kind !== "circle")) throw new Error("Trim works on lines, arcs, circles and splines");
  const removeAll = (): "all" => {
    sk.entities = sk.entities.filter((x) => x.id !== eid);
    sk.constraints = sk.constraints.filter((c) => !c.refs.includes(eid));
    return "all";
  };
  const xs = curveCrossings(sk, eid), tap = curveParamNear(sk, eid, at);
  if (tap == null || !xs.length) return removeAll();
  /** the point for a cut: the cutting curve's own end if it's right there, else a new one (held on the cutter) */
  const cutPoint = (x: { p: V2; by: string }): string => {
    const by = entOf(sk, x.by);
    if (by) for (const id of entPoints(by)) { const q = sk.points.find((k) => k.id === id); if (q && Math.hypot(q.x - x.p[0], q.y - x.p[1]) < 1e-7 && !(by.kind === "circle" || (by.kind === "arc" && id === by.c))) return id; }
    const id = addPt(sk, x.p);
    if (hold && by && (by.kind === "line" || by.kind === "arc" || by.kind === "circle")) addCon(sk, "onEntity", [id, x.by]);
    return id;
  };
  /** an end that nothing draws to any more goes, with what was said about it */
  const dropLoose = (ids: string[]) => {
    for (const id of ids) {
      if (isSystem(id) || sk.entities.some((x) => entPoints(x).includes(id))) continue;
      sk.constraints = sk.constraints.filter((c) => !c.refs.includes(id));
      sk.points = sk.points.filter((q) => q.id !== id);
    }
  };
  if (e.kind === "circle") {
    if (xs.length < 2) return removeAll();
    // the crossing after the tap (going round anticlockwise) and the one before it: the arc from the first on round to the second stays
    const after = xs.find((x) => x.t > tap) ?? xs[0], before = [...xs].reverse().find((x) => x.t < tap) ?? xs[xs.length - 1];
    if (after === before) return removeAll();
    const sId = cutPoint(after), eId = cutPoint(before);
    const i = sk.entities.indexOf(e);
    sk.entities[i] = { id: e.id, kind: "arc", c: e.c, s: sId, e: eId, r: e.r, ...(e.construction ? { construction: true } : {}) } as SkEntity;
    return "piece";
  }
  const lo = [...xs].reverse().find((x) => x.t < tap - 1e-9), hi = xs.find((x) => x.t > tap + 1e-9);
  if (!lo && !hi) return removeAll();
  if (e.kind === "line") {
    const [p1, p2] = [e.p1, e.p2];
    // its length and its middle aren't what they were
    sk.constraints = sk.constraints.filter((c) => !(c.refs.includes(eid) && ((c.type === "distance" && c.refs.length === 1) || c.type === "equal" || c.type === "midpoint")));
    if (lo && hi) {
      const a = cutPoint(lo), b = cutPoint(hi);
      e.p2 = a;
      const l2 = addEnt(sk, { kind: "line", p1: b, p2, ...(e.construction ? { construction: true } : {}) } as any);
      // the two pieces stay one straight line — level or upright with the first, if it was (one constraint, not two)
      if (hold) addCon(sk, "collinear", [eid, l2]);
      else for (const c of sk.constraints.filter((c) => c.refs.length === 1 && c.refs[0] === eid && (c.type === "horizontal" || c.type === "vertical"))) addCon(sk, c.type, [l2]);
    } else if (lo) { e.p2 = cutPoint(lo); dropLoose([p2]); }
    else { e.p1 = cutPoint(hi!); dropLoose([p1]); }
    return "piece";
  }
  const [s0, e0] = [e.s, e.e];
  if (lo && hi) {
    const a = cutPoint(lo), b = cutPoint(hi);
    e.e = a;
    const a2 = addEnt(sk, { kind: "arc", c: e.c, s: b, e: e0, r: e.r, ...(e.construction ? { construction: true } : {}) } as any);
    if (hold) addCon(sk, "equal", [eid, a2]);
  } else if (lo) { e.e = cutPoint(lo); dropLoose([e0]); }
  else { e.s = cutPoint(hi!); dropLoose([s0]); }
  return "piece";
}
