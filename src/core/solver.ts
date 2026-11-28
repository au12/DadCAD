// Bridge between DadCAD sketches and DadCAD's own constraint solver (src/core/solve): turns a sketch's points, curves
// and constraints into parameters and rules, and the solver's answers back into positions, sizes and explanations.
import { evaluate, type EvalCtx } from "./expr";
import type { SketchFeature, SkConstraint, SkEntity, SkPoint } from "./types";
import { nearestInRange, spanBeziers } from "./spline";
import { System, type Report } from "./solve/system";
import {
  Angle, ArcMidpoint, Distance, EqualLength, LineDistance, Linear, Link, MirrorMid, MirrorSquare, OnCircle, OnEllipse, OnSpline,
  Parallel, Perpendicular, Pin, TangentAt, TangentCircles, TangentLine, type Rule, type TangentDef,
} from "./solve/rules";

/** (kept for older callers: the solver is plain TypeScript now — nothing to load) */
export function initSolver(_locate?: string): Promise<void> { return Promise.resolve(); }
export const solverReady = () => true;

export interface SolveResult {
  ok: boolean;
  /** constraints in sets that can't all hold at once (each set in full: the one just added and those it clashes with) */
  conflicting: string[];
  /** constraints that only repeat others: deleting all of them leaves the sketch held exactly the same way */
  redundant: string[];
  /** for each redundant constraint, the constraints it repeats */
  redundantBy?: Record<string, string[]>;
  /** each set of constraints that can't all hold at once */
  conflictGroups?: string[][];
  /**
   * no contradiction proven, but no solution reached from here either (try another value or position); `conflicting`
   * then lists the constraints that pull against each other where it got stuck, if it could tell
   */
  stuck?: boolean;
  /** lines and circles (entity ids) that every answer found would have squashed to nothing: refused, not done */
  squashed?: string[];
  error?: string;
}

export interface DragTarget { point: string; x: number; y: number }

/** Built-in sketch geometry: origin + axes, always present and fixed. */
export const ORIGIN = "o", AX_X = "axX", AX_Y = "axY", AXP_X = "oX", AXP_Y = "oY";

export function ensureSystemGeometry(sk: SketchFeature) {
  const need: SkPoint[] = [
    { id: ORIGIN, x: 0, y: 0, fixed: true }, { id: AXP_X, x: 1, y: 0, fixed: true }, { id: AXP_Y, x: 0, y: 1, fixed: true },
  ];
  for (const p of need) if (!sk.points.find((q) => q.id === p.id)) sk.points.unshift(p);
  if (!sk.entities.find((e) => e.id === AX_X)) sk.entities.unshift({ id: AX_X, kind: "line", p1: ORIGIN, p2: AXP_X, construction: true });
  if (!sk.entities.find((e) => e.id === AX_Y)) sk.entities.unshift({ id: AX_Y, kind: "line", p1: ORIGIN, p2: AXP_Y, construction: true });
}
export const isSystem = (id: string) => id === ORIGIN || id === AX_X || id === AX_Y || id === AXP_X || id === AXP_Y;

export function evalConstraintValue(c: SkConstraint, ctx: EvalCtx): number | undefined {
  if (!c.expr) return c.value;
  try { return evaluate(c.expr, { ...ctx, angle: c.type === "angle" }); } catch { return c.value; }
}

// ---------------------------------------------------------------------------------------------- sketch → system

type P2 = [number, number];
interface Built {
  sys: System;
  pt: Map<string, P2>;          // point id → its x and y parameters
  rad: Map<string, number>;     // circle / arc id → its radius parameter
  /** constraint ids in the order they were added (rule tags are these ids) */
  ids: Set<string>;
  /** points kept on a spline: the constraint, and the parameter for where along the curve the point sits */
  along: { c: SkConstraint; t: number; span: number; range?: [number, number]; closed: boolean }[];
}

/** the solver's picture of a sketch (`keep`: only these points — loose points don't count towards freedom) */
function build(sk: SketchFeature, ctx: EvalCtx, keep?: Set<string>, holdAlong?: Map<string, number>): Built {
  const sys = new System();
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const ent = new Map(sk.entities.map((e) => [e.id, e]));
  // the model's size: tolerances and the length that angle-like rules are measured in
  let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (const p of sk.points) if (!isSystem(p.id)) { lo = [Math.min(lo[0], p.x), Math.min(lo[1], p.y)]; hi = [Math.max(hi[0], p.x), Math.max(hi[1], p.y)]; }
  for (const e of sk.entities) if ((e.kind === "circle" || e.kind === "arc") && pts.get(e.c)) { const c = pts.get(e.c)!; lo = [Math.min(lo[0], c.x - e.r), Math.min(lo[1], c.y - e.r)]; hi = [Math.max(hi[0], c.x + e.r), Math.max(hi[1], c.y + e.r)]; }
  const S = isFinite(hi[0]) ? Math.max(1, Math.hypot(hi[0] - lo[0], hi[1] - lo[1])) : 10;
  sys.scale = S;
  const pt = new Map<string, P2>(), rad = new Map<string, number>();
  for (const p of sk.points) {
    if (keep && !keep.has(p.id)) continue;
    const fixed = !!p.fixed || isSystem(p.id);
    pt.set(p.id, [sys.addParam(p.x, fixed), sys.addParam(p.y, fixed)]);
  }
  const P = (id: string): P2 | null => pt.get(id) ?? null;
  for (const e of sk.entities) {
    if (e.kind !== "circle" && e.kind !== "arc") continue;
    // projected circles keep their size
    rad.set(e.id, sys.addParam(e.r, e.kind === "circle" && !!e.ref));
  }
  // an arc's own rules: its ends on its circle
  for (const e of sk.entities) {
    if (e.kind !== "arc") continue;
    const c = P(e.c), s = P(e.s), en = P(e.e), r = rad.get(e.id)!;
    if (!c || !s || !en) continue;
    sys.add(new OnCircle(`${e.id}#rules`, s, c, r), true);
    sys.add(new OnCircle(`${e.id}#rules`, en, c, r), true);
  }
  const len = (a: string, b: string) => { const p = pts.get(a), q = pts.get(b); return p && q ? Math.hypot(q.x - p.x, q.y - p.y) : 0; };
  // an ellipse's own rules: its second axis square to the first, and a part ellipse's ends on the curve
  for (const e of sk.entities) {
    if (e.kind !== "ellipse") continue;
    const c = P(e.c), a = P(e.a), b = P(e.b);
    if (!c || !a || !b) continue;
    sys.add(new Perpendicular(`${e.id}#rules`, c, a, c, b, Math.max(1e-3 * S, Math.min(S, Math.sqrt(len(e.c, e.a) * len(e.c, e.b))))), true);
    for (const q of [e.s, e.e]) { const pq = q ? P(q) : null; if (pq) sys.add(new OnEllipse(`${e.id}#rules`, pq, c, a, b), true); }
  }
  // a fixed length for angle-like rules: about the size of what they turn, so "how far off" reads as a distance
  // (the geometric mean of the sizes involved, kept between a thousandth of the sketch and the whole of it)
  const turnScale = (...ls: number[]) => {
    const lo = S * 1e-3, g = Math.exp(ls.reduce((a, l) => a + Math.log(Math.max(l, lo)), 0) / Math.max(1, ls.length));
    return Math.min(S, Math.max(lo, g));
  };
  const ids = new Set<string>(), along: Built["along"] = [];
  for (const c of sk.constraints) {
    const v = evalConstraintValue(c, ctx);
    if (v != null) c.value = v;
    ids.add(c.id);
    for (const rule of rulesFor(c, v, { ent, pts, P, rad, len, turnScale, sys, along, holdAlong })) sys.add(rule);
  }
  // how far a solve may move anything: a thousand times the sketch or its biggest size, whichever is more
  let biggest = S;
  for (const c of sk.constraints) if (c.value != null && c.type !== "angle") biggest = Math.max(biggest, Math.abs(c.value));
  sys.reach = 1e3 * biggest;
  // guards: no answer that squashes a line to a point or a circle to nothing (unless a size asks for about that)
  const min = 1e-6 * S, tiny = new Set<string>();
  for (const c of sk.constraints) {
    if (c.value == null || Math.abs(c.value) >= 2 * min) continue;
    if (c.type === "distance") tiny.add(c.refs.length === 1 ? c.refs[0] : [...c.refs].sort().join("|"));
    if (c.type === "radius" || c.type === "diameter") tiny.add(c.refs[0]);
  }
  for (const e of sk.entities) {
    if (tiny.has(e.id)) continue;
    if (e.kind === "line") {
      const a = P(e.p1), b = P(e.p2);
      if (a && b && !tiny.has([e.p1, e.p2].sort().join("|"))) sys.guard([a[0], a[1], b[0], b[1]], min, e.id);
    } else if (e.kind === "circle" || e.kind === "arc") sys.guard([rad.get(e.id)!], min, e.id);
    else if (e.kind === "ellipse") {
      const c = P(e.c), a = P(e.a), b = P(e.b);
      if (c && a && b) { sys.guard([c[0], c[1], a[0], a[1]], min, e.id); sys.guard([c[0], c[1], b[0], b[1]], min, e.id); }
    }
  }
  return { sys, pt, rad, ids, along };
}

interface Ctx {
  ent: Map<string, SkEntity>; pts: Map<string, SkPoint>;
  P: (id: string) => P2 | null; rad: Map<string, number>;
  len: (a: string, b: string) => number;
  turnScale: (...ls: number[]) => number;
  sys: System;
  along: Built["along"];
  /** points on splines held at these places along their curves (by constraint id) */
  holdAlong?: Map<string, number>;
}

/** the rules one constraint stands for (none if what it refers to is missing) */
function rulesFor(c: SkConstraint, val: number | undefined, X: Ctx): Rule[] {
  const { ent, pts, P, rad, len, turnScale, sys, along, holdAlong } = X;
  const id = c.id, [a, b, d] = c.refs;
  const ea = ent.get(a), eb = ent.get(b);
  const isPt = (s?: string) => !!s && pts.has(s);
  const lineEnds = (e?: SkEntity): [P2, P2] | null => (e?.kind === "line" && P(e.p1) && P(e.p2) ? [P(e.p1)!, P(e.p2)!] : null);
  const centre = (e?: SkEntity): string | null => (e && (e.kind === "circle" || e.kind === "arc") ? e.c : null);
  const radius = (e?: SkEntity) => (e && (e.kind === "circle" || e.kind === "arc") ? rad.get(e.id) ?? null : null);
  const lineLen = (e?: SkEntity) => (e?.kind === "line" ? len(e.p1, e.p2) : 0);
  const both = (p: P2 | null, q: P2 | null, f: (p: P2, q: P2) => Rule[]) => (p && q ? f(p, q) : []);
  const ok = (v: number | undefined): v is number => v != null && isFinite(v);
  switch (c.type) {
    case "coincident": {
      // a point onto a "point" entity, or two points
      const pa = P(ea?.kind === "point" ? ea.p : a), pb = P(eb?.kind === "point" ? eb.p : b);
      return both(pa, pb, (p, q) => [new Link(id, p[0], q[0]), new Link(id, p[1], q[1])]);
    }
    case "concentric": {
      const c1 = P(centre(ea) ?? a), c2 = P(centre(eb) ?? b);
      return both(c1, c2, (p, q) => [new Link(id, p[0], q[0]), new Link(id, p[1], q[1])]);
    }
    case "horizontal": case "vertical": {
      const k = c.type === "horizontal" ? 1 : 0;
      const ends = lineEnds(ea) ?? (P(a) && P(b) ? [P(a)!, P(b)!] as [P2, P2] : null);
      return ends ? [new Link(id, ends[0][k], ends[1][k])] : [];
    }
    case "parallel": case "perpendicular": {
      const l1 = lineEnds(ea), l2 = lineEnds(eb); if (!l1 || !l2) return [];
      const s = turnScale(lineLen(ea), lineLen(eb));
      return [c.type === "parallel" ? new Parallel(id, l1[0], l1[1], l2[0], l2[1], s) : new Perpendicular(id, l1[0], l1[1], l2[0], l2[1], s)];
    }
    case "collinear": {
      // two lines on one line: the second's ends on the first's line (an end they share is on it already)
      const l1 = lineEnds(ea); if (!l1 || ea?.kind !== "line" || eb?.kind !== "line") return [];
      return [eb.p1, eb.p2].filter((q) => q !== ea.p1 && q !== ea.p2).map((q) => P(q)).filter((q): q is P2 => !!q)
        .map((q) => new LineDistance(id, q, l1[0], l1[1], 0, true));
    }
    case "equal": {
      const l1 = lineEnds(ea), l2 = lineEnds(eb);
      if (l1 && l2) return [new EqualLength(id, l1[0], l1[1], l2[0], l2[1])];
      const r1 = radius(ea), r2 = radius(eb);
      return r1 != null && r2 != null ? [new Link(id, r1, r2)] : [];
    }
    case "tangent": {
      // curves that share an end point: tangent there (one equation, the way they meet now: on, or doubling back)
      const shared = sharedEnd(ea, eb);
      if (shared && ea && eb) {
        const t1 = tangentDef(ea, shared, P), t2 = tangentDef(eb, shared, P);
        const ang = tangentAngleAt(ea, eb, shared, pts);
        if (t1 && t2 && ang != null) {
          const size = (e: SkEntity) => (e.kind === "line" ? lineLen(e) : e.kind === "arc" ? e.r : 0);
          return [new TangentAt(id, t1, t2, ang, turnScale(size(ea), size(eb)))];
        }
      }
      let [x, y] = [ea, eb];
      if (y?.kind === "line") [x, y] = [y, x];
      if (!x || !y) return [];
      if (x.kind === "line" && (y.kind === "circle" || y.kind === "arc")) {
        const l = lineEnds(x), cc = P(y.c), r = radius(y);
        return l && cc && r != null ? [new TangentLine(id, l[0], l[1], cc, r)] : [];
      }
      if ((x.kind === "circle" || x.kind === "arc") && (y.kind === "circle" || y.kind === "arc")) {
        const c1 = P(x.c), c2 = P(y.c), r1 = radius(x), r2 = radius(y);
        if (!c1 || !c2 || r1 == null || r2 == null) return [];
        // inside or outside each other: as they are now
        const p1 = pts.get(x.c)!, p2 = pts.get(y.c)!;
        const internal = Math.hypot(p1.x - p2.x, p1.y - p2.y) < Math.max(x.r, y.r);
        return [new TangentCircles(id, c1, r1, c2, r2, internal)];
      }
      return [];
    }
    case "fix": {
      const p = P(a), q = pts.get(a); if (!p || !q) return [];
      const at = c.at ?? [q.x, q.y];
      return [new Pin(id, p[0], at[0]), new Pin(id, p[1], at[1])];
    }
    case "midpoint": {
      const p = P(a); if (!p) return [];
      const l = lineEnds(eb);
      if (l) return [new Linear(id, [p[0], l[0][0], l[1][0]], [1, -0.5, -0.5]), new Linear(id, [p[1], l[0][1], l[1][1]], [1, -0.5, -0.5])];
      if (eb?.kind === "arc") {
        const cc = P(eb.c), s = P(eb.s), e = P(eb.e), r = rad.get(eb.id);
        return cc && s && e && r != null ? [new ArcMidpoint(id, p, cc, s, e, r)] : [];
      }
      return [];
    }
    case "onEntity": {
      const p = P(a); if (!p || !eb) return [];
      if (eb.kind === "line") { const l = lineEnds(eb); return l ? [new LineDistance(id, p, l[0], l[1], 0, true)] : []; }
      if (eb.kind === "circle" || eb.kind === "arc") { const cc = P(eb.c), r = radius(eb); return cc && r != null ? [new OnCircle(id, p, cc, r)] : []; }
      if (eb.kind === "point") { const q = P(eb.p); return q ? [new Link(id, p[0], q[0]), new Link(id, p[1], q[1])] : []; }
      if (eb.kind === "ellipse") { const cc = P(eb.c), aa = P(eb.a), bb = P(eb.b); return cc && aa && bb ? [new OnEllipse(id, p, cc, aa, bb)] : []; }
      if (eb.kind === "spline") {
        const through = eb.pts.map((s) => P(s));
        if (through.some((t) => !t) || through.length < 2) return [];
        // where along the curve it sits: as remembered (so it doesn't hop to another nearest spot), else the nearest
        const here = pts.get(a)!, closed = !!eb.closed && eb.pts.length >= 3;
        const bs = spanBeziers(eb.pts.map((s) => [pts.get(s)!.x, pts.get(s)!.y] as [number, number]), closed, eb.cp);
        const held = holdAlong?.get(id), t0 = held ?? c.along ?? nearestInRange(bs, [here.x, here.y], eb.range).t;
        // (measured along the curve in about mm: see OnSpline)
        let span = 0; for (let i = 1; i < eb.pts.length; i++) span += len(eb.pts[i - 1], eb.pts[i]);
        if (closed) span += len(eb.pts[eb.pts.length - 1], eb.pts[0]);
        span = Math.max(span, 1e-6);
        const t = sys.addParam(t0 * span);
        along.push({ c, t, span, range: eb.range, closed });
        const rules: Rule[] = [new OnSpline(id, p, t, through as P2[], closed, span, !!eb.cp)];
        if (held != null) rules.push(new Pin(`${id}#end`, t, held * span));
        return rules;
      }
      return [];
    }
    case "symmetric": {
      const p1 = P(a), p2 = P(b); if (!p1 || !p2) return [];
      if (isPt(d)) {
        const m = P(d)!;
        return [new Linear(id, [p1[0], p2[0], m[0]], [0.5, 0.5, -1]), new Linear(id, [p1[1], p2[1], m[1]], [0.5, 0.5, -1])];
      }
      const l = lineEnds(ent.get(d)); if (!l) return [];
      // the midpoint on the line, and the two points square to it
      return [new MirrorMid(id, p1, p2, l[0], l[1]), new MirrorSquare(id, p1, p2, l[0], l[1])];
    }
    case "distance": {
      if (!ok(val)) return [];
      const la = lineEnds(ea);
      if (la && !b) return [new Distance(id, la[0], la[1], val)];
      if (isPt(a) && isPt(b)) return both(P(a), P(b), (p, q) => [new Distance(id, p, q, val)]);
      if (isPt(a) && eb?.kind === "line") { const l = lineEnds(eb), p = P(a); return l && p ? [new LineDistance(id, p, l[0], l[1], val, false)] : []; }
      if (isPt(b) && ea?.kind === "line") { const l = lineEnds(ea), p = P(b); return l && p ? [new LineDistance(id, p, l[0], l[1], val, false)] : []; }
      if (la && eb?.kind === "line") { const l = lineEnds(eb); return l ? [new LineDistance(id, la[0], l[0], l[1], val, false)] : []; }
      if (isPt(a) && (eb?.kind === "circle" || eb?.kind === "arc")) return both(P(a), P(eb.c), (p, q) => [new Distance(id, p, q, val)]);
      const ca = centre(ea), cb = centre(eb);
      if (ca && cb) return both(P(ca), P(cb), (p, q) => [new Distance(id, p, q, val)]);
      return [];
    }
    case "hdistance": case "vdistance": {
      if (!ok(val)) return [];
      const k = c.type === "hdistance" ? 0 : 1;
      let p1 = a, p2 = b;
      if (ea?.kind === "line") [p1, p2] = [ea.p1, ea.p2];
      if (!isPt(p1) && centre(ent.get(p1))) p1 = centre(ent.get(p1))!;
      if (!isPt(p2) && centre(ent.get(p2))) p2 = centre(ent.get(p2))!;
      const q1 = P(p1), q2 = P(p2);
      return q1 && q2 ? [new Link(id, q1[k], q2[k], c.neg ? -val : val)] : [];
    }
    case "radius": case "diameter": {
      if (!ok(val)) return [];
      const r = radius(ea); if (r == null) return [];
      return [new Pin(id, r, c.type === "radius" ? val : val / 2)];
    }
    case "angle": {
      if (!ok(val)) return [];
      const l1 = lineEnds(ea), l2 = lineEnds(eb); if (!l1 || !l2) return [];
      return [new Angle(id, l1[0], l1[1], l2[0], l2[1], ((c.neg ? -1 : 1) * val * Math.PI) / 180, turnScale(lineLen(ea), lineLen(eb)))];
    }
  }
  return [];
}

function endIds(e?: SkEntity): string[] { return !e ? [] : e.kind === "line" ? [e.p1, e.p2] : e.kind === "arc" ? [e.s, e.e] : []; }
function sharedEnd(a?: SkEntity, b?: SkEntity): string | null { const eb = endIds(b); return endIds(a).find((p) => eb.includes(p)) ?? null; }
function tangentDef(e: SkEntity, at: string, P: (id: string) => P2 | null): TangentDef | null {
  if (e.kind === "line") { const a = P(e.p1), b = P(e.p2); return a && b ? { kind: "line", a, b } : null; }
  if (e.kind === "arc") { const c = P(e.c), p = P(at); return c && p ? { kind: "arc", c, p } : null; }
  return null;
}
/** 0 or π: whichever matches how the two curves currently meet at the shared point */
function tangentAngleAt(a: SkEntity, b: SkEntity, pid: string, pts: Map<string, SkPoint>): number | null {
  const dir = (e: SkEntity): [number, number] | null => {
    const P = pts.get(pid)!;
    if (e.kind === "line") { const p1 = pts.get(e.p1)!, p2 = pts.get(e.p2)!; return [p2.x - p1.x, p2.y - p1.y]; }
    if (e.kind === "arc") { const c = pts.get(e.c)!; return [-(P.y - c.y), P.x - c.x]; } // CCW tangent
    return null;
  };
  const u = dir(a), v = dir(b); if (!u || !v) return null;
  return u[0] * v[0] + u[1] * v[1] >= 0 ? 0 : Math.PI;
}

// ---------------------------------------------------------------------------------------------- answers

const toResult = (r: Report, ids: Set<string>): SolveResult => {
  // only the user's constraints are named (an arc's own rules aren't something to delete)
  const mine = (xs: string[]) => [...new Set(xs.filter((t) => ids.has(t)))];
  const by: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(r.redundantBy)) if (ids.has(k)) by[k] = mine(v);
  return { ok: r.ok, conflicting: mine(r.conflicting), redundant: mine(r.redundant), redundantBy: by, conflictGroups: r.conflictGroups.map(mine).filter((g) => g.length), stuck: r.stuck, ...(r.squashed?.length ? { squashed: r.squashed } : {}) };
};

/** write the solved parameters back into the sketch */
function apply(sk: SketchFeature, B: Built) {
  for (const p of sk.points) {
    if (p.fixed) continue;
    const q = B.pt.get(p.id); if (!q) continue;
    p.x = B.sys.value(q[0]); p.y = B.sys.value(q[1]);
  }
  for (const e of sk.entities) if (e.kind === "circle" || e.kind === "arc") { const r = B.rad.get(e.id); if (r != null) e.r = B.sys.value(r); }
  for (const a of B.along) a.c.along = alongOf(a, B.sys.value(a.t) / a.span);
}
/** a curve position as kept: 0…1 round a closed spline, and within an open one */
const alongOf = (a: Built["along"][number], t: number) => (a.closed ? t - Math.floor(t) : Math.min(1, Math.max(0, t)));
/** points that slid past the end of the part of a spline that's drawn (a trimmed one): where to hold them instead */
function pastTheEnd(B: Built): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of B.along) {
    if (a.closed || !a.range) continue;
    const t = alongOf(a, B.sys.value(a.t) / a.span), lo = Math.min(a.range[0], a.range[1]), hi = Math.max(a.range[0], a.range[1]);
    if (t < lo - 1e-9 || t > hi + 1e-9) out.set(a.c.id, Math.min(hi, Math.max(lo, t)));
  }
  return out;
}

/**
 * Solve in place. Geometry is only updated when the solve succeeds. While dragging (`drag` given) the dragged points
 * are pulled towards their targets as far as the constraints allow, everything else moving as little as it can.
 */
/**
 * What should stay as it is, if the constraints allow, while a change is solved: these points where they are, these
 * circles' and arcs' sizes, these lines' lengths. Wishes, not rules — where they can't all be met the solver gets as
 * near as it can, and the answer still holds every constraint exactly. Used when a constraint is added between two
 * things: the one picked first stays put and the other comes to it, keeping its own size, instead of both meeting
 * half-way and a circle growing to reach a line.
 */
export interface Keep { points?: string[]; radii?: string[]; lengths?: string[] }

export function solveSketch(sk: SketchFeature, ctx: EvalCtx = {}, drag: DragTarget[] = [], keep?: Keep): SolveResult {
  try {
    ensureSystemGeometry(sk);
    const once = (hold?: Map<string, number>) => {
      const B = build(sk, ctx, undefined, hold);
      const goals: Rule[] = [];
      for (const d of drag) {
        const q = B.pt.get(d.point); if (!q) continue;
        goals.push(new Pin("drag", q[0], d.x), new Pin("drag", q[1], d.y));
      }
      if (keep) {
        const at = new Map(sk.points.map((p) => [p.id, p]));
        for (const id of keep.points ?? []) { const q = B.pt.get(id), p = at.get(id); if (q && p) goals.push(new Pin("keep", q[0], p.x), new Pin("keep", q[1], p.y)); }
        for (const id of keep.radii ?? []) { const a = B.rad.get(id), e = sk.entities.find((x) => x.id === id); if (a != null && e && (e.kind === "circle" || e.kind === "arc")) goals.push(new Pin("keep", a, e.r)); }
        for (const id of keep.lengths ?? []) {
          const e = sk.entities.find((x) => x.id === id); if (!e || e.kind !== "line") continue;
          const a = B.pt.get(e.p1), b = B.pt.get(e.p2), pa = at.get(e.p1), pb = at.get(e.p2);
          if (a && b && pa && pb) goals.push(new Distance("keep", a, b, Math.hypot(pa.x - pb.x, pa.y - pb.y)));
        }
      }
      // a point on a spline keeps its place along the curve as the spline is reshaped — a goal, so other constraints
      // (a line it's also on) can still slide it; dragging it slides it along freely
      for (const a of B.along) if (a.c.along != null && !hold?.has(a.c.id) && !drag.some((d) => d.point === a.c.refs[0])) goals.push(new Pin("along", a.t, a.c.along * a.span));
      return { B, r: B.sys.solve({ goals, diagnose: drag.length === 0 }) };
    };
    let { B, r } = once();
    // a point on a trimmed spline that slid past the end of the part that's drawn: held at that end instead
    const past = r.ok ? pastTheEnd(B) : new Map<string, number>();
    if (past.size) { const again = once(past); if (again.r.ok) ({ B, r } = again); }
    if (r.ok) apply(sk, B);
    return toResult(r, B.ids);
  } catch (err: any) {
    return { ok: false, conflicting: [], redundant: [], error: String(err?.message ?? err) };
  }
}

/**
 * How constrained a sketch is. `dof`: how many independent ways it can still move (0 is fully defined). `free`:
 * which points can still move, and which circles and arcs can still change size. `redundant`: constraints that only
 * repeat what others already say (deleting all of them leaves it held the same way). Worked out exactly from the
 * constraints' derivatives at the solved shape, so it's instant even on big sketches. Leaves the sketch untouched.
 */
export interface Freedom { dof: number; free: Set<string>; redundant: string[]; redundantBy?: Record<string, string[]>; conflicting?: string[] }
export function analyzeFreedom(sk: SketchFeature, ctx: EvalCtx = {}, _budgetMs = 250): Freedom | null {
  ensureSystemGeometry(sk);
  // only points something uses: a spline's trimmed ends follow the curve on their own, so they count only when
  // something is constrained to them
  const used = new Set<string>();
  for (const e of sk.entities) {
    if (e.kind === "spline") e.pts.forEach((p) => used.add(p));
    else if (e.kind === "line") { used.add(e.p1); used.add(e.p2); }
    else if (e.kind === "circle") used.add(e.c);
    else if (e.kind === "arc") { used.add(e.c); used.add(e.s); used.add(e.e); }
    else if (e.kind === "ellipse") { for (const q of [e.c, e.a, e.b, e.s, e.e]) if (q) used.add(q); }
    else used.add(e.p);
  }
  for (const c of sk.constraints) for (const r of c.refs) used.add(r);
  for (const p of sk.points) if (p.fixed) used.add(p.id);
  try {
    const B = build(sk, ctx, used);
    const an = B.sys.analyze();
    if (!an.ok) return null;
    const free = new Set<string>();
    for (const [id, q] of B.pt) if (!isSystem(id) && (!an.pinned[q[0]] || !an.pinned[q[1]])) free.add(id);
    for (const [id, r] of B.rad) if (!an.pinned[r]) free.add(id);
    const res = toResult(an, B.ids);
    return { dof: an.dof, free, redundant: res.redundant, redundantBy: res.redundantBy, conflicting: res.conflicting };
  } catch { return null; }
}

/**
 * What stops a drag: the constraints that, taken away one at a time, let the dragged points get (much) closer to
 * where they're being pulled. `order`: the constraints to try, likeliest first — it stops after `budgetMs`.
 * `lag`: how far short of the targets the points stay with everything in place. Leaves the sketch untouched.
 */
export function dragBlockers(sk: SketchFeature, ctx: EvalCtx, drag: DragTarget[], order: string[], budgetMs = 45): { lag: number; blockers: string[] } {
  const t0 = performance.now();
  if (!drag.length) return { lag: 0, blockers: [] };
  const src = JSON.stringify(sk);
  const lagOf = (s: SketchFeature) => {
    let l = 0;
    for (const d of drag) { const p = s.points.find((q) => q.id === d.point); if (p) l = Math.max(l, Math.hypot(p.x - d.x, p.y - d.y)); }
    return l;
  };
  const base = JSON.parse(src) as SketchFeature;
  const r0 = solveSketch(base, ctx, drag);
  const lag = r0.ok ? lagOf(base) : lagOf(sk);
  const found: { id: string; gain: number }[] = [];
  for (const id of order) {
    if (performance.now() - t0 > budgetMs) break;
    const s = JSON.parse(src) as SketchFeature;
    s.constraints = s.constraints.filter((c) => c.id !== id);
    const r = solveSketch(s, ctx, drag);
    if (!r.ok) continue;
    const l = lagOf(s);
    if (l < lag * 0.5) found.push({ id, gain: lag - l });
  }
  found.sort((a, b) => b.gain - a.gain);
  return { lag, blockers: found.map((f) => f.id) };
}
