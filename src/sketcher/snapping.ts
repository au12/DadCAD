// Where a tap or drag lands in a sketch, and what it lines up with — a pure engine (no DOM, no three.js), so it can be
// tested on its own. The sketcher hands it the geometry (as plain points, lines and circles) and where the pointer is;
// it hands back the best snap: the spot, what it's on, and how it lines up — with the constraints that follow from it
// left to the sketcher to add.
//
// How it chooses, in order:
//  1. points — sketch endpoints, centres, the origin, intersections, midpoints, quadrants, tangent points and the foot
//     of a square-on line from where a line starts, and points of the part under the sketch. Nearest wins, with a
//     slight lean to the more definite kinds (an endpoint over an intersection over a midpoint…).
//  2. tracks — things the point could slide along: lines and curves, the axes, the part's edges, the directions a line
//     can leave its start (level, upright, 15° steps, parallel or square to another line, smooth off an arc), lines
//     through points passed over earlier (lined up level or upright with them) and the extensions of lines. Where two
//     tracks cross near the pointer, the crossing wins (a horizontal line ending exactly above a hole's centre); one
//     track alone, the point slides along it — with lengths rounded to the grid, or matched to another line's.
//  3. sizes and the grid — a circle's diameter rounded (or matched to another circle's), a rectangle's sides rounded,
//     otherwise the nearest grid point (counted from where the shape starts, so sizes come out round).
// What's snapped to stays snapped a little past where it would otherwise let go (no flicker at the edge).
import type { PlaneDef, V2, Vec3 } from "../core/types";
import { toLocal } from "../core/vec";
import { nearestInRange, splineAt, splinePoly, splineSub, type Bez } from "../core/spline";

export interface SnapConfig {
  enabled: boolean;       // master switch
  endpoints: boolean;     // line ends and loose points
  centers: boolean;       // circle / arc centres
  midpoints: boolean;
  intersections: boolean; // where lines and curves cross
  quadrants: boolean;     // a circle's top, bottom, left and right
  curves: boolean;        // anywhere on lines, circles and arcs
  origin: boolean;
  axes: boolean;          // the sketch's X and Y axes
  model: boolean;         // the part under the sketch: its corners, centres, edges
  grid: boolean;          // grid points, and lengths and sizes rounded to the grid step
  gridStep: number;       // mm; 0 = follow the zoom level
  hv: boolean;            // lines level / upright, and square to the line before
  angles: boolean;        // lines at 15° steps (45° first)
  parallel: boolean;      // lines parallel or square to other lines; the foot of a square-on line
  tangent: boolean;       // lines that touch circles and arcs, or leave an arc smoothly
  align: boolean;         // lined up level or upright with points passed over; lines' extensions
  equal: boolean;         // the same length as another line, the same size as another circle; squares
  angleStep: number;      // degrees, for turning handles in the 3D view
  splines: boolean;       // along splines (kept on the curve)
  bodies: boolean;        // moving a body or a placed shape lines it up with the other bodies' corners and centres
  loupe: boolean;         // on a phone, a magnifier above the finger while placing a point
}
export const DEFAULT_SNAP: SnapConfig = {
  enabled: true, endpoints: true, centers: true, midpoints: true, intersections: true, quadrants: true, curves: true, origin: true, axes: true,
  model: true, grid: true, gridStep: 0, hv: true, angles: true, parallel: true, tangent: true, align: true, equal: true, angleStep: 5,
  splines: true, bodies: true, loupe: true,
};

export type SnapKind = "point" | "model" | "int" | "mid" | "quad" | "tan" | "perp" | "on" | "ext" | "edge" | "dir" | "align" | "grid" | "free";

/** how the line being drawn leaves its start: which way, and what that follows from */
export interface Lineup {
  dir: "h" | "v" | "p" | "par" | "perp" | "tan" | "ang" | "square";
  /** the line it's parallel or square to, or the curve it's tangent to */
  ref?: string;
  /** the angle, for 15° steps */
  deg?: number;
  /** the ray, for drawing it: where it starts and which way */
  from: V2; u: V2;
}
export interface Guide { a: V2; b: V2 }

export interface Snap {
  p: V2; kind: SnapKind;
  /** the sketch point it's on (kind "point") */
  ref?: string;
  /** what it lies on (a line, a circle, an axis); `entity2` too where two cross */
  entity?: string; entity2?: string;
  /** words for model snaps ("Hole center"…) */
  name?: string;
  /** what kind of sketch point (for its name and glyph) */
  role?: SnapPoint["role"];
  /** a model point's kind (for its glyph) */
  mkind?: ModelPt["kind"];
  /** quadrant: the circle's centre point, and which way it lines up with it */
  center?: string; quad?: "h" | "v";
  /** how the line being drawn lines up from its start */
  line?: Lineup | null;
  /** the same length (line) or size (circle) as this one */
  equal?: string;
  /** the length or size was rounded to the grid step */
  rounded?: boolean;
  /** dashed lines to draw: from the point lined up with, or a line's end along its extension */
  guides?: Guide[];
  /** an edge of the part to light up */
  edge?: V2[];
  /** identity, so a snap can stay put a little past its reach */
  key?: string;
  /** snaps to choose between here: how many points are within reach (`overlap`), and which option this is of
   *  `alts` (the points, then "none of them") */
  overlap?: number; alt?: number; alts?: number;
}

export interface SnapPoint { id: string; p: V2; role: "origin" | "center" | "end" | "point" }
export interface SnapLine { id: string; a: V2; b: V2; axis?: "x" | "y" }
export interface SnapCircle { id: string; c: V2; r: number; cid: string; arc?: [number, number] }
export interface ModelPt { p: V2; kind: "corner" | "mid" | "center" | "face"; name: string }
export interface ModelSnaps { pts: ModelPt[]; edges: { pts: V2[]; lo: V2; hi: V2 }[] }
export interface SnapSpline { id: string; bs: Bez[]; range?: [number, number] }
export interface SnapGeom { points: SnapPoint[]; lines: SnapLine[]; circles: SnapCircle[]; splines?: SnapSpline[]; model?: ModelSnaps | null }

export type SnapTool = "line" | "rect" | "rectCenter" | "circle" | "polygon" | "arc" | "slot" | "spline" | "point" | "drag" | "pick";
export interface SnapQuery {
  raw: V2;
  /** mm per screen pixel */
  px: number;
  touch: boolean;
  cfg: SnapConfig;
  /** the grid step (mm) */
  step: number;
  tool: SnapTool;
  /** where the line or shape being drawn starts: lines line up from it, sizes count from it */
  anchor?: V2 | null;
  /** the chain's last line, ending at the anchor (a new one can be square to it) */
  prevLine?: string | null;
  /** a curve the anchor is on or ends: the new line can leave it smoothly */
  tangentFrom?: { id: string; c: V2 } | null;
  /** points to line up with (passed over a moment ago, the chain's start) */
  track?: V2[];
  /** lines passed over a moment ago: their extensions, and first pick for parallel */
  hotLines?: string[];
  /** last time's snap (it stays a little past its reach) */
  sticky?: Snap | null;
  /** which of the snaps within reach to take: 0 the best, 1 the next… (Tab, or holding still on a phone, steps it);
   *  one past the last is "none of these points" (what's under them: a line, the grid) */
  pick?: number;
}

// ------------------------------------------------------------------ small geometry
const sub = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: V2, b: V2, k = 1): V2 => [a[0] + b[0] * k, a[1] + b[1] * k];
const dot = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: V2, b: V2) => a[0] * b[1] - a[1] * b[0];
const len = (a: V2) => Math.hypot(a[0], a[1]);
const dist = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const unit = (a: V2): V2 => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const TAU = Math.PI * 2;
const normA = (a: number) => ((a % TAU) + TAU) % TAU;
/** is angle `a` within the arc from `s` CCW to `e`? */
export const inArc = (a: number, arc?: [number, number]) => !arc || normA(a - arc[0]) <= (normA(arc[1] - arc[0]) || TAU) + 1e-9;

function segDist(p: V2, a: V2, b: V2): { d: number; t: number } {
  const v = sub(b, a), l2 = dot(v, v) || 1e-12;
  const t = Math.max(0, Math.min(1, dot(sub(p, a), v) / l2));
  return { d: dist(p, add(a, v, t)), t };
}
/** where two lines (point + direction) cross, as the parameter along each */
function lineLine(o1: V2, u1: V2, o2: V2, u2: V2): { t1: number; t2: number } | null {
  const den = cross(u1, u2); if (Math.abs(den) < 1e-9) return null;
  const w = sub(o2, o1);
  return { t1: cross(w, u2) / den, t2: cross(w, u1) / den };
}
/** where a line (point + unit direction) meets a circle, as parameters along the line */
function lineCircle(o: V2, u: V2, c: V2, r: number): number[] {
  const f = sub(o, c), b = dot(f, u), cc = dot(f, f) - r * r, disc = b * b - cc;
  if (disc < -1e-12) return [];
  const s = Math.sqrt(Math.max(0, disc));
  return s < 1e-12 ? [-b] : [-b - s, -b + s];
}
function circleCircle(c1: V2, r1: number, c2: V2, r2: number): V2[] {
  const d = dist(c1, c2); if (d < 1e-12 || d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d), h = Math.sqrt(Math.max(0, r1 * r1 - a * a));
  const u = unit(sub(c2, c1)), m = add(c1, u, a), n: V2 = [-u[1], u[0]];
  return h < 1e-12 ? [m] : [add(m, n, h), add(m, n, -h)];
}
export function circumcenter(a: V2, b: V2, c: V2): V2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}
const roundTo = (v: number, s: number) => Math.round(v / s) * s;

// ------------------------------------------------------------------ tracks: what a point can slide along
interface TrackTag {
  /** a sketch line / curve / axis it lies on (`ext`: the line's extension, beyond its ends) */
  on?: string; ext?: boolean;
  /** a direction from the anchor */
  line?: Lineup;
  /** lined up with this point (a dashed guide from it) */
  from?: V2;
  /** an edge of the part */
  edge?: V2[];
  /** slides along a line of the sketch or an axis: round the position along it to the grid */
  gridAlong?: boolean;
}
type Track = ({ t: "line"; o: V2; u: V2; lo?: number; hi?: number } | { t: "circle"; c: V2; r: number; arc?: [number, number] }
  | { t: "poly"; pts: V2[]; lo: V2; hi: V2; exact?: (p: V2) => V2 })
  & { id: string; tol: number; prio: number; tag: TrackTag; d?: number; foot?: V2; group?: string };

function trackDist(tr: Track, p: V2): { d: number; foot: V2 } | null {
  if (tr.t === "poly") {
    // (a box check first: most curves are nowhere near)
    const m = tr.tol * 2 + 1e-9;
    if (p[0] < tr.lo[0] - m || p[0] > tr.hi[0] + m || p[1] < tr.lo[1] - m || p[1] > tr.hi[1] + m) return null;
    let bd = Infinity, bf: V2 = p;
    for (let i = 0; i + 1 < tr.pts.length; i++) { const r = segDist(p, tr.pts[i], tr.pts[i + 1]); if (r.d < bd) { bd = r.d; bf = add(tr.pts[i], sub(tr.pts[i + 1], tr.pts[i]), r.t); } }
    if (bd > m) return null;
    const foot = tr.exact ? tr.exact(p) : bf;
    return { d: dist(p, foot), foot };
  }
  if (tr.t === "line") {
    let t = dot(sub(p, tr.o), tr.u);
    if (tr.lo != null && t < tr.lo) return null;
    if (tr.hi != null && t > tr.hi) return null;
    const foot = add(tr.o, tr.u, t);
    return { d: dist(p, foot), foot };
  }
  const v = sub(p, tr.c), l = len(v);
  if (l < 1e-12) return null;
  const a = Math.atan2(v[1], v[0]);
  if (!inArc(a, tr.arc)) return null;
  return { d: Math.abs(l - tr.r), foot: add(tr.c, v, tr.r / l) };
}
/** where two tracks cross (within their bounds) */
function trackCross(a: Track, b: Track): V2[] {
  // a curve drawn as a polyline: each piece as a short line
  if (a.t === "poly" || b.t === "poly") {
    const [P, O] = a.t === "poly" ? [a, b] : [b as Extract<Track, { t: "poly" }>, a];
    const out: V2[] = [];
    for (let i = 0; i + 1 < P.pts.length && out.length < 8; i++) {
      const A = P.pts[i], B = P.pts[i + 1], L = dist(A, B); if (L < 1e-12) continue;
      const seg: Track = { t: "line", o: A, u: unit(sub(B, A)), lo: 0, hi: L, id: "", tol: 0, prio: 0, tag: {} };
      for (const p of trackCross(seg, O)) if (!out.some((q) => dist(q, p) < 1e-7)) out.push(P.exact ? P.exact(p) : p);
    }
    return out;
  }
  const okLine = (tr: Track, p: V2) => tr.t !== "line" || ((tr.lo == null || dot(sub(p, tr.o), tr.u) >= tr.lo - 1e-9) && (tr.hi == null || dot(sub(p, tr.o), tr.u) <= tr.hi + 1e-9));
  const okArc = (tr: Track, p: V2) => tr.t !== "circle" || inArc(Math.atan2(p[1] - tr.c[1], p[0] - tr.c[0]), tr.arc);
  let out: V2[] = [];
  if (a.t === "line" && b.t === "line") { const r = lineLine(a.o, a.u, b.o, b.u); if (r) out = [add(a.o, a.u, r.t1)]; }
  else if (a.t === "line" && b.t === "circle") out = lineCircle(a.o, a.u, b.c, b.r).map((t) => add(a.o, a.u, t));
  else if (a.t === "circle" && b.t === "line") out = lineCircle(b.o, b.u, a.c, a.r).map((t) => add(b.o, b.u, t));
  else if (a.t === "circle" && b.t === "circle") out = circleCircle(a.c, a.r, b.c, b.r);
  return out.filter((p) => okLine(a, p) && okLine(b, p) && okArc(a, p) && okArc(b, p));
}

// ------------------------------------------------------------------ the engine
export function findSnap(g: SnapGeom, q: SnapQuery): Snap {
  const { raw, cfg } = q;
  if (!cfg.enabled) return { p: raw, kind: "free" };
  const k = q.touch ? 1.7 : 1;
  const tolPt = 12 * k * q.px, tolLn = 9 * k * q.px, tolAl = 7 * k * q.px;
  const tolA = ((q.touch ? 6 : 4) * Math.PI) / 180;
  const pick = Math.max(0, q.pick ?? 0);
  // (stepping through the choices: no lean towards the last one, so the order stays put)
  const stickyKey = pick ? undefined : q.sticky?.key;
  const anchor = q.anchor ?? null;
  const drawingLine = q.tool === "line" && !!anchor;
  const lines = new Map(g.lines.map((l) => [l.id, l]));

  // ---------------------------------------------------------------- 1. points
  const cands: { s: Snap; score: number }[] = [];
  const consider = (s: Snap, d: number, tol: number, prio: number) => {
    const sticky = !!stickyKey && s.key === stickyKey;
    if (d > (sticky ? tol * 1.6 : tol)) return;
    const score = d / tol + prio - (sticky ? 0.3 : 0);
    cands.push({ s, score });
  };
  for (const pt of g.points) {
    const ok = pt.role === "origin" ? cfg.origin : pt.role === "center" ? cfg.centers : cfg.endpoints;
    if (!ok) continue;
    consider({ p: pt.p, kind: "point", ref: pt.id, role: pt.role, key: "pt:" + pt.id }, dist(raw, pt.p), tolPt, pt.role === "origin" ? 0.04 : 0);
  }
  // what's near enough to cross under the pointer (for intersections)
  const nearLines = cfg.intersections ? g.lines.filter((l) => (l.axis ? cfg.axes && Math.abs(l.axis === "x" ? raw[1] : raw[0]) < tolPt : segDist(raw, l.a, l.b).d < tolPt)) : [];
  const nearCircles = cfg.intersections ? g.circles.filter((c) => Math.abs(dist(raw, c.c) - c.r) < tolPt && inArc(Math.atan2(raw[1] - c.c[1], raw[0] - c.c[0]), c.arc)) : [];
  if (cfg.intersections) {
    type X = { id?: string; tr: Track };
    const xs: X[] = [];
    for (const l of nearLines.slice(0, 12)) {
      const u = unit(sub(l.b, l.a));
      xs.push({ id: l.id, tr: l.axis ? { t: "line", o: l.a, u, id: l.id, tol: 0, prio: 0, tag: {} } : { t: "line", o: l.a, u, lo: 0, hi: dist(l.a, l.b), id: l.id, tol: 0, prio: 0, tag: {} } });
    }
    for (const c of nearCircles.slice(0, 8)) xs.push({ id: c.id, tr: { t: "circle", c: c.c, r: c.r, arc: c.arc, id: c.id, tol: 0, prio: 0, tag: {} } });
    if (cfg.splines) for (const sp of g.splines ?? []) {
      const tr = splineTrack(sp, sp.id, tolPt, 0, {});
      const r = trackDist(tr, raw); if (r && r.d < tolPt) xs.push({ id: sp.id, tr });
    }
    if (cfg.model && g.model) for (const e of nearEdges(g.model, raw, tolPt).slice(0, 6)) xs.push({ tr: { t: "line", o: e.a, u: unit(sub(e.b, e.a)), lo: 0, hi: dist(e.a, e.b), id: "edge", tol: 0, prio: 0, tag: {} } });
    for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
      if (!xs[i].id && !xs[j].id) continue; // (two of the part's own edges: those are its corners)
      for (const p of trackCross(xs[i].tr, xs[j].tr)) {
        const [a, b] = xs[i].id ? [xs[i].id, xs[j].id] : [xs[j].id, xs[i].id];
        consider({ p, kind: "int", entity: a, entity2: b, key: `int:${a}:${b ?? "edge"}:${Math.round(p[0] / q.px)}:${Math.round(p[1] / q.px)}` }, dist(raw, p), tolPt, 0.1);
      }
    }
  }
  if (cfg.model && g.model) for (const m of g.model.pts) {
    if (!(m.kind === "center" ? cfg.centers : m.kind === "mid" ? cfg.midpoints : cfg.endpoints)) continue;
    consider({ p: m.p, kind: "model", name: m.name, mkind: m.kind, key: `m:${m.p[0].toFixed(4)}:${m.p[1].toFixed(4)}` }, dist(raw, m.p), tolPt, m.kind === "face" ? 0.2 : 0.12);
  }
  if (cfg.midpoints) for (const l of g.lines) {
    if (l.axis) continue;
    const m: V2 = [(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2];
    consider({ p: m, kind: "mid", entity: l.id, key: "mid:" + l.id }, dist(raw, m), tolPt * 0.85, 0.2);
  }
  if (cfg.quadrants) for (const c of g.circles) {
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2; if (!inArc(a, c.arc)) continue;
      const p: V2 = [c.c[0] + c.r * Math.cos(a), c.c[1] + c.r * Math.sin(a)];
      consider({ p, kind: "quad", entity: c.id, center: c.cid, quad: i % 2 ? "v" : "h", key: `quad:${c.id}:${i}` }, dist(raw, p), tolPt * 0.85, 0.22);
    }
  }
  if (drawingLine && cfg.tangent) for (const c of g.circles) {
    // the two places a line from the start just touches the circle
    const v = sub(anchor!, c.c), d = len(v); if (d <= c.r * (1 + 1e-6)) continue;
    const base = Math.atan2(v[1], v[0]), off = Math.acos(c.r / d);
    for (const a of [base + off, base - off]) {
      if (!inArc(a, c.arc)) continue;
      const p: V2 = [c.c[0] + c.r * Math.cos(a), c.c[1] + c.r * Math.sin(a)];
      if (dist(p, anchor!) < q.px * 4) continue;
      consider({ p, kind: "tan", entity: c.id, line: { dir: "tan", ref: c.id, from: anchor!, u: unit(sub(p, anchor!)) }, key: `tan:${c.id}:${a > base ? 1 : 0}` }, dist(raw, p), tolPt, 0.18);
    }
  }
  if (drawingLine && cfg.parallel) for (const l of g.lines) {
    // where a line from the start meets this one square-on
    if (l.axis || l.id === q.prevLine) continue;
    const r = segDist(anchor!, l.a, l.b);
    if (r.t <= 0.02 || r.t >= 0.98 || r.d < q.px * 4) continue;
    const foot = add(l.a, sub(l.b, l.a), r.t);
    consider({ p: foot, kind: "perp", entity: l.id, line: { dir: "perp", ref: l.id, from: anchor!, u: unit(sub(foot, anchor!)) }, key: "foot:" + l.id }, dist(raw, foot), tolPt * 0.85, 0.25);
  }
  // the points within reach, best first (one of each), up to five to step through
  let choice: { overlap: number; alt: number; alts: number } | null = null;
  if (cands.length) {
    cands.sort((a, b) => a.score - b.score);
    const seen = new Set<string>(), list: Snap[] = [];
    // (a crossing exactly on a point is that point — lines meeting at a corner — not a choice of its own)
    const onPoint = (s: Snap) => s.kind === "int" && cands.some((c) => (c.s.kind === "point" || c.s.kind === "model") && dist(c.s.p, s.p) < q.px * 0.5);
    for (const c of cands) { const k = c.s.key ?? `${c.s.kind}:${c.s.p[0]}:${c.s.p[1]}`; if (!seen.has(k) && !onPoint(c.s)) { seen.add(k); list.push(c.s); } if (list.length >= 5) break; }
    const alts = list.length + 1, alt = pick % alts;
    if (alt < list.length) return { ...list[alt], overlap: list.length, alt, alts };
    choice = { overlap: list.length, alt, alts };
  }
  const s = afterPoints();
  return choice ? { ...s, ...choice } : s;

  function afterPoints(): Snap {

  // ---------------------------------------------------------------- 2. tracks
  // (a circle's or polygon's size point isn't kept: past the points, only its size matters)
  const sizing = !!anchor && (q.tool === "circle" || q.tool === "polygon");
  const tracks: Track[] = [];
  if (sizing) return sizeSnap(g, q, anchor!, tolPt, tolLn);
  if (cfg.curves) {
    for (const l of g.lines) {
      if (l.axis) continue;
      const L = dist(l.a, l.b); if (L < 1e-9) continue;
      tracks.push({ t: "line", o: l.a, u: unit(sub(l.b, l.a)), lo: L * 0.02, hi: L * 0.98, id: "on:" + l.id, tol: tolLn, prio: 0.1, tag: { on: l.id, gridAlong: true } });
    }
    for (const c of g.circles) tracks.push({ t: "circle", c: c.c, r: c.r, arc: c.arc, id: "on:" + c.id, tol: tolLn, prio: 0.1, tag: { on: c.id } });
    if (cfg.splines) for (const sp of g.splines ?? []) tracks.push(splineTrack(sp, "on:" + sp.id, tolLn, 0.12, { on: sp.id }));
    if (cfg.model && g.model) for (const e of nearEdges(g.model, raw, tolLn).slice(0, 4))
      tracks.push({ t: "line", o: e.a, u: unit(sub(e.b, e.a)), lo: 0, hi: dist(e.a, e.b), id: `edge:${e.a[0].toFixed(3)}:${e.a[1].toFixed(3)}`, tol: tolLn, prio: 0.25, tag: { edge: e.poly } });
  }
  if (cfg.axes) for (const l of g.lines) if (l.axis)
    tracks.push({ t: "line", o: [0, 0], u: l.axis === "x" ? [1, 0] : [0, 1], id: "on:" + l.id, tol: tolLn, prio: 0.3, tag: { on: l.id, gridAlong: true } });
  // the ways a line (or the side of a shape) can leave its start
  const reach = anchor ? dist(raw, anchor) : 0;
  const dirTool = q.tool === "line" || q.tool === "spline" || q.tool === "slot" || (q.tool === "arc");
  if (anchor && reach > q.px * 10) {
    const ang = Math.atan2(raw[1] - anchor[1], raw[0] - anchor[0]);
    const dirTrack = (id: string, a: number, prio: number, line: Omit<Lineup, "from" | "u">, tolMul = 1) => {
      // (either way along it: the nearer of a and a+180°)
      let da = normA(ang - a); if (da > Math.PI) da -= TAU;
      if (Math.abs(da) > Math.PI / 2) { a += Math.PI; da = da > 0 ? da - Math.PI : da + Math.PI; }
      const tol = reach * Math.sin(tolA * tolMul);
      const u: V2 = [Math.cos(a), Math.sin(a)];
      tracks.push({ t: "line", o: anchor, u, lo: 0, id, tol, prio, group: "dir", tag: { line: { ...line, from: anchor, u } } });
    };
    if (dirTool) {
      if (cfg.hv) { dirTrack("dir:h", 0, 0.02, { dir: "h" }); dirTrack("dir:v", Math.PI / 2, 0.02, { dir: "v" }); }
      if (q.tool === "line") {
        const prev = q.prevLine ? lines.get(q.prevLine) : undefined;
        if (cfg.hv && prev) {
          const pu = unit(sub(prev.b, prev.a));
          dirTrack("dir:p", Math.atan2(pu[0], -pu[1]), 0.05, { dir: "p", ref: prev.id });
        }
        if (cfg.tangent && q.tangentFrom) {
          const r = sub(anchor, q.tangentFrom.c);
          if (len(r) > 1e-9) dirTrack("dir:tan", Math.atan2(r[0], -r[1]), 0.03, { dir: "tan", ref: q.tangentFrom.id });
        }
        if (cfg.parallel) {
          const hot = new Set(q.hotLines ?? []);
          for (const l of g.lines) {
            if (l.axis || l.id === q.prevLine) continue;
            const L = dist(l.a, l.b); if (L < q.px * 12) continue;
            const a = Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]);
            // (a level or upright line says nothing Horizontal / Vertical doesn't)
            const lev = Math.abs(Math.sin(a)) < 1e-6 || Math.abs(Math.cos(a)) < 1e-6;
            if (lev && cfg.hv) continue;
            // nearer and recently passed-over lines first, where several run the same way
            const pr = (hot.has(l.id) ? 0.1 : 0.14) + 0.02 * Math.min(1, segDist(raw, l.a, l.b).d / (q.px * 300));
            dirTrack("par:" + l.id, a, pr, { dir: "par", ref: l.id }, 0.7);
            dirTrack("prp:" + l.id, a + Math.PI / 2, pr + 0.01, { dir: "perp", ref: l.id }, 0.7);
          }
        }
      }
      if (cfg.angles) for (let i = 1; i < 12; i++) {
        if (i === 6) continue; // (180°: level)
        const deg = i * 15; if (deg % 90 === 0) continue;
        const a = (deg * Math.PI) / 180, d45 = deg % 45 === 0;
        dirTrack("ang:" + deg, a, d45 ? 0.08 : 0.16, { dir: "ang", deg }, d45 ? 0.8 : 0.5);
      }
    }
    if ((q.tool === "rect" || q.tool === "rectCenter") && cfg.equal) {
      // the diagonals: a square
      dirTrack("sq:1", Math.PI / 4, 0.1, { dir: "square" }); dirTrack("sq:2", (3 * Math.PI) / 4, 0.1, { dir: "square" });
    }
  }
  if (cfg.align) {
    // lined up level or upright with points passed over
    const seen: V2[] = [];
    for (const t of q.track ?? []) {
      if (anchor && dist(t, anchor) < 1e-9) continue;
      if (seen.some((s) => dist(s, t) < 1e-9)) continue;
      seen.push(t);
      const id = `al:${t[0].toFixed(4)}:${t[1].toFixed(4)}`;
      tracks.push({ t: "line", o: t, u: [1, 0], id: id + ":h", tol: tolAl, prio: 0.3, group: id, tag: { from: t } });
      tracks.push({ t: "line", o: t, u: [0, 1], id: id + ":v", tol: tolAl, prio: 0.3, group: id, tag: { from: t } });
    }
    // lines' extensions, beyond their ends (the ones passed over)
    for (const id of q.hotLines ?? []) {
      const l = lines.get(id); if (!l || l.axis) continue;
      const L = dist(l.a, l.b); if (L < 1e-9) continue;
      const u = unit(sub(l.b, l.a)), gap = q.px * 3;
      tracks.push({ t: "line", o: l.b, u, lo: gap, id: "ext:" + id + ":b", tol: tolAl, prio: 0.32, tag: { on: id, ext: true, from: l.b } });
      tracks.push({ t: "line", o: l.a, u: [-u[0], -u[1]], lo: gap, id: "ext:" + id + ":a", tol: tolAl, prio: 0.32, tag: { on: id, ext: true, from: l.a } });
    }
  }
  // how near each is
  const live: Track[] = [];
  for (const tr of tracks) {
    const r = trackDist(tr, raw); if (!r) continue;
    const sticky = !!stickyKey && stickyKey.split("|").includes(tr.id);
    if (r.d > (sticky ? tr.tol * 1.6 : tr.tol)) continue;
    tr.d = r.d; tr.foot = r.foot;
    live.push(tr);
  }
  const tscore = (tr: Track) => tr.d! / tr.tol + tr.prio - (stickyKey?.split("|").includes(tr.id) ? 0.3 : 0);
  live.sort((a, b) => tscore(a) - tscore(b));
  // two at once: where they cross, if that's near
  let pair: { p: V2; a: Track; b: Track; score: number } | null = null;
  const top = live.slice(0, 10);
  for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) {
    const a = top[i], b = top[j];
    if (a.group && a.group === b.group) continue; // (both from the start, or both through the same point)
    if (a.tag.on && a.tag.on === b.tag.on) continue;
    for (const p of trackCross(a, b)) {
      const d = dist(raw, p);
      const sticky = !!stickyKey && stickyKey === [a.id, b.id].sort().join("|");
      if (d > (sticky ? tolPt * 1.6 : tolPt)) continue;
      if (anchor && dist(p, anchor) < q.px * 4) continue;
      const score = d / tolPt * 0.5 + (a.prio + b.prio) / 2 - 0.5 - (sticky ? 0.3 : 0);
      if (!pair || score < pair.score) pair = { p, a, b, score };
    }
  }
  if (pair) return compose(pair.p, [pair.a, pair.b], g, q);
  if (live.length) return along(live[0], g, q);

  // ---------------------------------------------------------------- 3. the grid
  if (cfg.grid) {
    const s = q.step;
    if (anchor) {
      // counted from where the shape starts, so its sizes come out round
      const half = q.tool === "rectCenter" ? 2 : 1;
      const p: V2 = [anchor[0] + roundTo((raw[0] - anchor[0]) * half, s) / half, anchor[1] + roundTo((raw[1] - anchor[1]) * half, s) / half];
      if (cfg.gridStep > 0 || dist(p, raw) < tolPt) return { p, kind: "grid", rounded: true };
    } else {
      const p: V2 = [roundTo(raw[0], s), roundTo(raw[1], s)];
      // the grid lines through 0 are the sketch axes — with axis snapping off, don't pull points onto them
      if (!cfg.axes) { if (p[0] === 0) p[0] = raw[0]; if (p[1] === 0) p[1] = raw[1]; }
      if (!cfg.origin && p[0] === 0 && p[1] === 0) return { p: raw, kind: "free" };
      if (cfg.gridStep > 0 || dist(p, raw) < tolPt) return { p, kind: "grid" };
    }
  }
  return { p: raw, kind: "free" };
  }
}

/** a circle's or polygon's size: the same as another circle's, or a round diameter */
function sizeSnap(g: SnapGeom, q: SnapQuery, anchor: V2, tolPt: number, tolLn: number): Snap {
  const { raw, cfg } = q, reach = dist(raw, anchor);
  if (reach < 1e-9) return { p: raw, kind: "free" };
  const u = unit(sub(raw, anchor));
  if (cfg.equal && q.tool === "circle") {
    let eq: SnapCircle | null = null, bd = tolLn;
    for (const c of g.circles) { const d = Math.abs(c.r - reach); if (d < bd) { bd = d; eq = c; } }
    if (eq) return { p: add(anchor, u, eq.r), kind: "free", equal: eq.id, key: "eqr:" + eq.id };
  }
  if (cfg.grid && q.step > 0) {
    const r = Math.max(q.step / 2, roundTo(reach * 2, q.step) / 2);
    if (cfg.gridStep > 0 || Math.abs(r - reach) < tolPt) return { p: add(anchor, u, r), kind: "grid", rounded: true };
  }
  return { p: raw, kind: "free" };
}

/** a spline as a track: a fine polyline to find it, then the exact nearest point on the curve */
function splineTrack(sp: SnapSpline, id: string, tol: number, prio: number, tag: TrackTag): Track {
  const lo = sp.range?.[0] ?? 0, hi = sp.range?.[1] ?? 1;
  const part = lo <= 1e-9 && hi >= 1 - 1e-9 ? sp.bs : splineSub(sp.bs, Math.min(lo, hi), Math.max(lo, hi));
  const pts = splinePoly(part, 32);
  let a: V2 = [Infinity, Infinity], b: V2 = [-Infinity, -Infinity];
  for (const p of pts) { a = [Math.min(a[0], p[0]), Math.min(a[1], p[1])]; b = [Math.max(b[0], p[0]), Math.max(b[1], p[1])]; }
  return { t: "poly", pts, lo: a, hi: b, exact: (p) => splineAt(sp.bs, nearestInRange(sp.bs, p, sp.range).t), id, tol, prio, tag };
}

/** the nearest bit of each of the part's edges near a point */
function nearEdges(m: ModelSnaps, p: V2, tol: number): { a: V2; b: V2; poly: V2[]; d: number }[] {
  const out: { a: V2; b: V2; poly: V2[]; d: number }[] = [];
  for (const e of m.edges) {
    if (p[0] < e.lo[0] - tol || p[0] > e.hi[0] + tol || p[1] < e.lo[1] - tol || p[1] > e.hi[1] + tol) continue;
    let bd = tol, bi = -1;
    for (let i = 0; i + 1 < e.pts.length; i++) { const d = segDist(p, e.pts[i], e.pts[i + 1]).d; if (d < bd) { bd = d; bi = i; } }
    if (bi >= 0) out.push({ a: e.pts[bi], b: e.pts[bi + 1], poly: e.pts, d: bd });
  }
  return out.sort((a, b) => a.d - b.d);
}

/** one track: slide along it — rounding the length (from the start) or the position (along a line) to the grid */
function along(tr: Track, g: SnapGeom, q: SnapQuery): Snap {
  let p = tr.foot!;
  const { cfg } = q, tag = tr.tag;
  let equal: string | undefined, rounded = false;
  if (tag.line && tr.t === "line") {
    const a = tag.line.from, u = tag.line.u;
    let t = dot(sub(p, a), u);
    if (tag.line.dir === "square") {
      // the side, rounded
      const side = t / Math.SQRT2;
      if (cfg.grid && q.step > 0) { const r = roundTo(side * (q.tool === "rectCenter" ? 2 : 1), q.step) / (q.tool === "rectCenter" ? 2 : 1); if (r > 0) { t = r * Math.SQRT2; rounded = true; } }
    } else {
      // as long as another line (the one before first), else a round length
      const tolLn = 9 * (q.touch ? 1.7 : 1) * q.px;
      if (cfg.equal && q.tool === "line") {
        let bd = tolLn;
        const cands = [...g.lines].filter((l) => !l.axis).sort((x, y) => Number(y.id === q.prevLine) - Number(x.id === q.prevLine));
        for (const l of cands) { const L = dist(l.a, l.b); const d = Math.abs(L - t); if (d < bd - 1e-12) { bd = d; equal = l.id; } }
        if (equal) { const l = lineById(g, equal); t = dist(l.a, l.b); }
      }
      if (!equal && cfg.grid && q.step > 0) { const r = roundTo(t, q.step); if (r > 0) { t = r; rounded = true; } }
    }
    p = add(a, u, t);
  } else if (tag.gridAlong && tr.t === "line" && cfg.grid && q.step > 0) {
    // along a line of the sketch or an axis: level → X on the grid, upright → Y, sloped → steps from its start
    const u = tr.u;
    if (Math.abs(u[1]) < 1e-9) p = [roundTo(p[0], q.step), p[1]];
    else if (Math.abs(u[0]) < 1e-9) p = [p[0], roundTo(p[1], q.step)];
    else {
      const t = roundTo(dot(sub(p, tr.o), u), q.step);
      if ((tr.lo == null || t >= tr.lo) && (tr.hi == null || t <= tr.hi)) p = add(tr.o, u, t);
    }
  } else if (tag.from && !tag.ext && cfg.grid && q.step > 0) {
    // lined up with a point: the other coordinate on the grid (from the start, if there is one)
    const o = q.anchor ?? [0, 0];
    if (Math.abs(tr.t === "line" ? tr.u[1] : 1) < 1e-9) p = [o[0] + roundTo(p[0] - o[0], q.step), p[1]];
    else p = [p[0], o[1] + roundTo(p[1] - o[1], q.step)];
  }
  const s = compose(p, [tr], g, q);
  if (equal) s.equal = equal;
  if (rounded) s.rounded = true;
  return s;
}
const lineById = (g: SnapGeom, id: string) => g.lines.find((l) => l.id === id)!;

/** a snap from what it's on: one track, or the two that cross there */
function compose(p: V2, trs: Track[], g: SnapGeom, q: SnapQuery): Snap {
  const s: Snap = { p, kind: "free", key: trs.map((t) => t.id).sort().join("|") };
  const ons = trs.filter((t) => t.tag.on);
  if (ons.length) {
    s.entity = ons[0].tag.on; if (ons[1]) s.entity2 = ons[1].tag.on;
    s.kind = ons.length > 1 ? "int" : ons[0].tag.ext ? "ext" : "on";
  }
  const edge = trs.find((t) => t.tag.edge);
  if (edge) { s.edge = edge.tag.edge; if (s.kind === "free") s.kind = "edge"; }
  const ln = trs.find((t) => t.tag.line);
  if (ln) { s.line = { ...ln.tag.line!, u: unit(sub(p, ln.tag.line!.from)) }; if (s.kind === "free") s.kind = "dir"; }
  const guides = trs.filter((t) => t.tag.from).map((t) => ({ a: t.tag.from!, b: p }));
  if (guides.length) { s.guides = guides; if (s.kind === "free") s.kind = "align"; }
  void g; void q;
  return s;
}

// ------------------------------------------------------------------ words
export interface NameLookup { kindOf: (id: string) => "line" | "circle" | "arc" | "spline" | "axisX" | "axisY" | undefined }
/** a snap in words, for the tag by the finger ("Endpoint", "Horizontal · On circle", "Parallel · Equal length"…) */
export function snapWords(s: Snap | null, look: NameLookup): string {
  if (!s) return "";
  const parts: string[] = [];
  const on = (id?: string) => {
    const k = id ? look.kindOf(id) : undefined;
    return k === "axisX" ? "On X axis" : k === "axisY" ? "On Y axis" : k === "circle" ? "On circle" : k === "arc" ? "On arc" : k === "spline" ? "On curve" : "On line";
  };
  switch (s.kind) {
    case "point": parts.push(s.role === "origin" ? "Origin" : s.role === "center" ? "Center" : s.role === "point" ? "Point" : "Endpoint"); break;
    case "model": parts.push(s.name ?? "Model"); break;
    case "int": parts.push("Intersection"); break;
    case "mid": parts.push("Midpoint"); break;
    case "quad": parts.push("Quadrant"); break;
    case "tan": parts.push("Tangent"); break;
    case "perp": parts.push("Perpendicular"); break;
    case "ext": parts.push("Extension"); break;
    case "edge": parts.push("On edge"); break;
    case "on": parts.push(on(s.entity)); break;
  }
  const L = s.line;
  if (L && s.kind !== "tan" && s.kind !== "perp") parts.unshift(
    L.dir === "h" ? "Horizontal" : L.dir === "v" ? "Vertical" : L.dir === "p" || L.dir === "perp" ? "Perpendicular" : L.dir === "par" ? "Parallel"
      : L.dir === "tan" ? "Tangent" : L.dir === "square" ? "Square" : `${L.deg}°`);
  if (s.kind === "edge" || s.kind === "on" || s.kind === "ext" || s.kind === "dir" || s.kind === "free" || s.kind === "align") {
    if (s.guides?.length && s.kind !== "ext") parts.push("Lined up");
  }
  if (s.equal) parts.push(look.kindOf(s.equal) === "line" ? "Equal length" : "Same size");
  return parts.join(" · ");
}

// ------------------------------------------------------------------ the part under the sketch
export interface MeshLike { vertices: Float32Array; triangles: Uint32Array; faceGroups: Int32Array; edges: Float32Array; edgeGroups: Int32Array }
/**
 * Points of the model that matter to a sketch on this plane: in the plane itself (the face it's drawn on, and edges
 * lying in it) — hole and arc centres, corners, edge middles, face centres, and the edges themselves to slide along;
 * and, seen straight through the plane, the corners and centres of edges running parallel to it elsewhere on the part
 * (the top of a boss below, the holes in a face above).
 */
export function modelSnapData(ms: MeshLike[], pl: PlaneDef): ModelSnaps {
  const pts: ModelPt[] = [], edges: ModelSnaps["edges"] = [];
  const addPt = (p: V2, kind: ModelPt["kind"], name: string) => { if (!pts.some((q) => dist(q.p, p) < 1e-4)) pts.push({ p, kind, name }); };
  const n0 = pl.normal, nl = Math.hypot(...n0) || 1, nrm: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
  const L = (a: Float32Array, i: number): [number, number, number] => {
    const v: Vec3 = [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]; const l = toLocal(pl, v);
    return [l[0], l[1], (v[0] - pl.origin[0]) * nrm[0] + (v[1] - pl.origin[1]) * nrm[1] + (v[2] - pl.origin[2]) * nrm[2]];
  };
  const later: { p: V2; kind: ModelPt["kind"]; name: string }[] = [];
  for (const m of ms) {
    // how flat counts as on the plane: a little, for the mesh's rounding
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < m.vertices.length; i++) { lo = Math.min(lo, m.vertices[i]); hi = Math.max(hi, m.vertices[i]); }
    const tz = Math.max(1e-3, (hi - lo) * 1e-5);
    // faces lying in the plane (their centres, and which way round the holes in them are)
    const onFaces: [V2, V2, V2][] = [];
    for (let g = 0; g < m.faceGroups.length; g += 2) {
      const s = m.faceGroups[g], n = m.faceGroups[g + 1];
      let flat = n > 0, A = 0, cx = 0, cy = 0; const tris: [V2, V2, V2][] = [];
      for (let t = s; t < s + n && flat; t++) {
        const a = L(m.vertices, m.triangles[t * 3]), b = L(m.vertices, m.triangles[t * 3 + 1]), c = L(m.vertices, m.triangles[t * 3 + 2]);
        if (Math.abs(a[2]) > tz || Math.abs(b[2]) > tz || Math.abs(c[2]) > tz) { flat = false; break; }
        const ar = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
        A += ar; cx += ar * (a[0] + b[0] + c[0]) / 3; cy += ar * (a[1] + b[1] + c[1]) / 3;
        tris.push([[a[0], a[1]], [b[0], b[1]], [c[0], c[1]]]);
      }
      if (flat && A > 1e-9) { addPt([cx / A, cy / A], "face", "Face center"); onFaces.push(...tris); }
    }
    const covered = (p: V2) => onFaces.some(([a, b, c]) => { const s1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]), s2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]), s3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]); return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0); });
    for (let g = 0; g < m.edgeGroups.length; g += 2) {
      const s = m.edgeGroups[g], n = m.edgeGroups[g + 1]; if (n < 2) continue;
      // edges lying in the plane, or parallel to it (all at one height above or below)
      const pts2: V2[] = []; let z0 = NaN, level = true;
      for (let k = s; k < s + n; k++) {
        const q = L(m.edges, k);
        if (Number.isNaN(z0)) z0 = q[2]; else if (Math.abs(q[2] - z0) > tz) { level = false; break; }
        const p: V2 = [q[0], q[1]]; if (!pts2.length || dist(pts2[pts2.length - 1], p) > 1e-7) pts2.push(p);
      }
      if (!level || pts2.length < 2) continue;
      const inPlane = Math.abs(z0) <= tz;
      const put = (p: V2, kind: ModelPt["kind"], name: string) => (inPlane ? addPt(p, kind, name) : later.push({ p, kind, name: name + " (projected)" }));
      const closed = dist(pts2[0], pts2[pts2.length - 1]) < Math.max(1e-4, tz);
      if (inPlane) {
        let lo2: V2 = [Infinity, Infinity], hi2: V2 = [-Infinity, -Infinity];
        for (const p of pts2) { lo2 = [Math.min(lo2[0], p[0]), Math.min(lo2[1], p[1])]; hi2 = [Math.max(hi2[0], p[0]), Math.max(hi2[1], p[1])]; }
        edges.push({ pts: pts2, lo: lo2, hi: hi2 });
      }
      if (closed && pts2.length >= 8) {
        const ring = pts2.slice(0, -1); // (the last point is the first again)
        let cx = 0, cy = 0; for (const p of ring) { cx += p[0]; cy += p[1]; } cx /= ring.length; cy /= ring.length;
        const rs = pts2.map((p) => dist(p, [cx, cy])), mr = rs.reduce((a, b) => a + b, 0) / rs.length;
        if (mr > 1e-6 && Math.max(...rs) - Math.min(...rs) < mr * 0.03) put([cx, cy], "center", inPlane ? (covered([cx, cy]) ? "Circle center" : "Hole center") : "Circle center");
        continue;
      }
      if (closed) continue;
      const a = pts2[0], b = pts2[pts2.length - 1];
      put(a, "corner", "Corner"); put(b, "corner", "Corner");
      // the middle by length along it
      let total = 0; for (let i = 1; i < pts2.length; i++) total += dist(pts2[i - 1], pts2[i]);
      let acc = 0, mid: V2 = a;
      for (let i = 1; i < pts2.length; i++) { const l = dist(pts2[i - 1], pts2[i]); if (acc + l >= total / 2) { const t = (total / 2 - acc) / (l || 1); mid = [pts2[i - 1][0] + (pts2[i][0] - pts2[i - 1][0]) * t, pts2[i - 1][1] + (pts2[i][1] - pts2[i - 1][1]) * t]; break; } acc += l; }
      put(mid, "mid", "Edge midpoint");
      // an arc: its centre too
      if (pts2.length > 3 && segDist(mid, a, b).d > total * 0.02) { const c = circumcenter(a, mid, b); if (c) put(c, "center", "Arc center"); }
    }
  }
  // what's in the plane wins where both land on one spot; a few hundred of the rest at most
  for (const l of later.slice(0, 600)) addPt(l.p, l.kind, l.name);
  return { pts, edges };
}
