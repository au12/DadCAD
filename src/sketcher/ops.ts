// Sketch editing operations: fillet, offset, mirror, pattern and projected references.
// Pure functions on a SketchFeature so they can be previewed on a clone and unit-tested.
// Each operation throws an Error with a friendly message when it can't do what was asked;
// the sketcher's mutate() rolls the sketch back and shows that message.
import type { SketchFeature, SkConstraint, SkConstraintType, SkEntity, V2 } from "../core/types";
import { uid } from "../core/types";
import { isSystem } from "../core/solver";
import { d2, normAngle } from "../core/vec";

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
const ends = (e: SkEntity): [string, string] | null => (e.kind === "line" ? [e.p1, e.p2] : e.kind === "arc" ? [e.s, e.e] : null);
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

// ------------------------------------------------------------------ chains
export interface Chain { items: { id: string; fwd: boolean }[]; closed: boolean }

/** walk outwards from an entity through points shared by exactly two curves of the same kind (normal/construction) */
export function chainFrom(sk: Sk, eid: string): Chain {
  const e0 = entOf(sk, eid);
  if (!e0 || !isCurve(e0) || isSystem(e0.id)) throw new Error("Tap a line, arc or circle");
  if (e0.kind === "circle") return { items: [{ id: e0.id, fwd: true }], closed: true };
  const constr = !!e0.construction;
  const pool = sk.entities.filter((e) => (e.kind === "line" || e.kind === "arc") && !isSystem(e.id) && !!e.construction === constr);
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
export function applyOffset(sk: Sk, eid: string, dist: number, flip = false): string[] {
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
    else if (e.kind === "spline") made.push(addEnt(sk, { kind: "spline", pts: e.pts.map(mp), closed: !!e.closed, construction: cons } as any));
  }
  return made;
}

// ------------------------------------------------------------------ pattern
export interface PatternOpts { kind: "linear" | "circular"; count: number; spacing: number; angle: number; total: number; center: V2 }

const COPY_TYPES: SkConstraintType[] = ["coincident", "horizontal", "vertical", "parallel", "perpendicular", "equal", "tangent", "concentric", "midpoint", "onEntity", "symmetric"];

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
      for (const key of ["p1", "p2", "c", "s", "e", "p"]) if (ne[key]) ne[key] = map.get(ne[key]);
      if (Array.isArray(ne.pts)) ne.pts = ne.pts.map((q: string) => map.get(q));
      const id = addEnt(sk, ne);
      map.set(e.id, id); made.push(id);
      if ((e.kind === "circle" || e.kind === "arc") && !internal.some((c) => c.type === "equal" && c.refs.includes(e.id))) addCon(sk, "equal", [e.id, id]);
    }
    for (const c of internal) addCon(sk, c.type, c.refs.map((r) => map.get(r)!), c.neg ? { neg: true } : {});
  }
  return made;
}
export function entPoints(e: SkEntity): string[] {
  if (e.kind === "spline") return [...e.pts];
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
  | { kind: "poly"; pts: V2[]; closed: boolean };

/** a projection's shape, e.g. "line|arc|poly12c" — a linked projection only updates while this stays the same */
export const primSig = (ps: ProjPrim[]) => ps.map((p) => (p.kind === "poly" ? `poly${p.pts.length}${p.closed ? "c" : ""}` : p.kind)).join("|");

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
