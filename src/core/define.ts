// A sketch fully defined from how it's drawn: the constraints its shape already obeys (straight up and across, smooth
// joins, shared centres, equal sizes, symmetry), and the dimensions that fix the rest — in round numbers where the
// drawing allows (40, not 39.9987). The solver confirms the result is fully fixed and still the same shape; a
// constraint or dimension that would clash or only repeat another is left out.
//
// Mesh import gives every recovered sketch this (a sketch with no constraints pulls out of shape at the first drag, and
// has no "40" to change to "45"); the same workings can propose the last few constraints of a sketch drawn by hand.
import type { SketchFeature, SkConstraint, SkEntity, SkPoint } from "./types";
import type { Units } from "./expr";
import { analyzeFreedom, AX_X, AX_Y, ensureSystemGeometry, isSystem, ORIGIN, solveSketch } from "./solver";

export interface DefineOptions {
  units: Units;
  /** how far the drawing's points may move for a round number, mm (the import's tolerance) */
  tol: number;
  /** where the sketch's origin may move to (somewhere meaningful): along both axes, along x only (a revolve's axis is
   *  the sketch's x axis), or not at all */
  originFree?: "xy" | "x" | "none";
  /** move the origin by exactly this (sketches drawn in one frame — a part's layers — share one origin, so their
   *  edges stay where they were relative to each other) */
  shift?: [number, number];
  /** every coordinate and radius rounded first, the same value always to the same round number, so edges that meet
   *  (in this sketch or another in the same frame) still meet once rounded */
  snap?: boolean;
}
export interface DefineResult {
  sk: SketchFeature;
  /** how many ways it can still move (0: fully defined) */
  dof: number;
  constraints: number; dimensions: number;
  /** how far the origin moved, in the sketch's own axes (points and anything placed in sketch coordinates shift by
   *  minus this) */
  shift: [number, number];
}

const ANG = (0.05 * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** a round value close enough to `v` (mm), or `v` itself */
export function roundLen(v: number, slack: number, units: Units, signed = false): number {
  if (signed && v < 0) return -roundLen(-v, slack, units);
  if (units === "in") {
    for (const step of [1 / 8, 1 / 16, 1 / 32, 1 / 64, 0.01, 0.005, 0.001]) { const r = Math.round(v / 25.4 / step) * step * 25.4; if (Math.abs(r - v) <= slack) return r; }
    return v;
  }
  for (const step of [5, 1, 0.5, 0.1, 0.05, 0.01]) { const r = Math.round(v / step) * step; if (Math.abs(r - v) <= slack) return +r.toFixed(4); }
  return v;
}
function roundAngle(a: number): number {
  for (const step of [15, 5, 1, 0.5]) { const r = Math.round(a / step) * step; if (Math.abs(r - a) <= 0.05) return r; }
  return +a.toFixed(3);
}
const lenExpr = (mm: number, units: Units) => (units === "in" ? `${+(mm / 25.4).toFixed(4)}` : `${+mm.toFixed(4)}`);

export function defineSketch(sk0: SketchFeature, o: DefineOptions): DefineResult | null {
  const sk: SketchFeature = JSON.parse(JSON.stringify(sk0));
  ensureSystemGeometry(sk);
  o = { ...o, originFree: o.originFree ?? "xy" };
  const tol = Math.max(o.tol, 1e-5);
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const drawn = sk.entities.filter((e) => !isSystem(e.id) && !e.construction);
  const ents = new Map(sk.entities.map((e) => [e.id, e]));
  const before = new Map(sk.points.map((p) => [p.id, [p.x, p.y]]));
  let seq = 0;
  const cid = () => `${sk.id}k${(seq++).toString(36)}`;
  const add = (type: SkConstraint["type"], refs: string[], extra: Partial<SkConstraint> = {}): SkConstraint => { const c: SkConstraint = { id: cid(), type, refs, ...extra }; sk.constraints.push(c); return c; };
  const P = (id: string) => pts.get(id)!;

  // ---- one point where two lie together (a shared centre: concentric by construction)
  {
    const centres = drawn.filter((e) => e.kind === "circle" || e.kind === "arc") as Extract<SkEntity, { c: string }>[];
    for (let i = 0; i < centres.length; i++) for (let j = 0; j < i; j++) {
      const a = P(centres[i].c), b = P(centres[j].c);
      if (a.id !== b.id && Math.hypot(a.x - b.x, a.y - b.y) <= tol) centres[i].c = b.id;
    }
  }

  // ---- the origin somewhere meaningful: the centre of symmetry, else the middle of the biggest circle
  const used = new Set<string>();
  for (const e of drawn) for (const id of refsOf(e)) used.add(id);
  const usedPts = [...used].map(P).filter(Boolean);
  let shift: [number, number] = [0, 0];
  if (o.shift) {
    shift = o.shift;
    if (shift[0] || shift[1]) for (const p of sk.points) if (!isSystem(p.id)) { p.x -= shift[0]; p.y -= shift[1]; }
  } else if (o.originFree !== "none" && usedPts.length) {
    const xs = usedPts.map((p) => p.x), ys = usedPts.map((p) => p.y);
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const symX = mirrored(usedPts, "x", cx, tol), symY = o.originFree === "xy" && mirrored(usedPts, "y", cy, tol);
    let ox = 0, oy = 0;
    // (already on a meaningful spot — the origin on the part's own corner or axis — it stays)
    const onOrigin = usedPts.some((p) => Math.hypot(p.x, p.y) <= tol);
    if (symX) ox = cx;
    if (symY) oy = cy;
    if (!symX && !symY && !onOrigin) {
      const circles = drawn.filter((e) => e.kind === "circle") as Extract<SkEntity, { kind: "circle" }>[];
      const big = circles.sort((a, b) => b.r - a.r)[0];
      if (big) { ox = P(big.c).x; if (o.originFree === "xy") oy = P(big.c).y; }
      else { ox = Math.min(...xs); if (o.originFree === "xy") oy = Math.min(...ys); }
    }
    if (o.originFree === "x") oy = 0;
    if (Math.abs(ox) > tol || Math.abs(oy) > tol) {
      shift = [ox, oy];
      for (const p of sk.points) if (!isSystem(p.id)) { p.x -= ox; p.y -= oy; }
    }
  }

  // ---- round numbers first, if asked: a coordinate the same in two places rounds the same in both
  if (o.snap) {
    const sl = 2 * tol;
    for (const p of sk.points) if (!isSystem(p.id)) { p.x = roundLen(p.x, sl, o.units, true); p.y = roundLen(p.y, sl, o.units, true); }
    for (const e of sk.entities) if ((e.kind === "circle" || e.kind === "arc") && !isSystem(e.id)) e.r = roundLen(e.r, sl, o.units);
  }

  // ---- the constraints its shape already obeys
  const lines = drawn.filter((e) => e.kind === "line") as Extract<SkEntity, { kind: "line" }>[];
  const dir = (l: Extract<SkEntity, { kind: "line" }>) => { const a = P(l.p1), b = P(l.p2); const L = Math.hypot(b.x - a.x, b.y - a.y) || 1; return [(b.x - a.x) / L, (b.y - a.y) / L, L] as const; };
  const hv = new Map<string, "h" | "v">();
  for (const l of lines) {
    const [dx, dy, L] = dir(l), a = P(l.p1), b = P(l.p2);
    if (Math.abs(b.y - a.y) <= Math.max(tol * 0.5, L * Math.sin(ANG))) { add("horizontal", [l.id]); hv.set(l.id, "h"); }
    else if (Math.abs(b.x - a.x) <= Math.max(tol * 0.5, L * Math.sin(ANG))) { add("vertical", [l.id]); hv.set(l.id, "v"); }
    void dx; void dy;
  }
  // slanted lines: parallel to the first of their direction, square to a slanted one they meet
  const slanted = lines.filter((l) => !hv.has(l.id));
  for (let i = 0; i < slanted.length; i++) for (let j = 0; j < i; j++) {
    const [ax, ay] = dir(slanted[i]), [bx, by] = dir(slanted[j]);
    const cr = Math.abs(ax * by - ay * bx), dt = Math.abs(ax * bx + ay * by);
    if (cr < Math.sin(ANG)) { add("parallel", [slanted[j].id, slanted[i].id]); break; }
    if (dt < Math.sin(ANG) && shares(slanted[i], slanted[j])) { add("perpendicular", [slanted[j].id, slanted[i].id]); break; }
  }
  // smooth joins: two curves meeting at a point, heading the same way there
  const atPoint = new Map<string, SkEntity[]>();
  for (const e of drawn) if (e.kind === "line" || e.kind === "arc") for (const id of e.kind === "line" ? [e.p1, e.p2] : [e.s, e.e]) (atPoint.get(id) ?? atPoint.set(id, []).get(id)!).push(e);
  for (const [pid, es] of atPoint) {
    if (es.length !== 2 || (es[0].kind === "line" && es[1].kind === "line")) continue;
    const t = es.map((e) => tangentAt(e, pid, P));
    if (!t[0] || !t[1]) continue;
    if (Math.abs(t[0][0] * t[1][1] - t[0][1] * t[1][0]) < Math.sin(0.3 * Math.PI / 180)) add("tangent", [es[0].id, es[1].id]);
  }
  // equal sizes: circles and arcs of one radius (the first of each size is the one dimensioned)
  const rounds = drawn.filter((e) => e.kind === "circle" || e.kind === "arc") as Extract<SkEntity, { r: number }>[];
  const sizeLead = new Map<string, string>();
  for (let i = 0; i < rounds.length; i++) {
    const lead = rounds.slice(0, i).find((r) => Math.abs(r.r - rounds[i].r) <= tol && r.kind === rounds[i].kind && !sizeLead.has(r.id));
    if (lead) { add("equal", [lead.id, rounds[i].id]); sizeLead.set(rounds[i].id, lead.id); }
  }
  // on the axes (a turned profile's points on its axis, a corner on the origin)
  for (const id of used) {
    const p = P(id);
    if (Math.hypot(p.x, p.y) <= tol) { add("coincident", [id, ORIGIN]); continue; }
    if (Math.abs(p.y) <= tol) add("onEntity", [id, AX_X]);
    else if (Math.abs(p.x) <= tol) add("onEntity", [id, AX_Y]);
  }
  // symmetry about the axes, point by point
  for (const [axis, line] of [["x", AX_Y], ["y", AX_X]] as const) {
    const pairs = mirrorPairs(usedPts.filter((p) => used.has(p.id)), axis, tol);
    if (pairs.length < 2) continue;
    for (const [a, b] of pairs) add("symmetric", [a, b, line]);
  }
  // a spline's shape is its points: held where they are (its ends are dimensioned like any other point)
  for (const e of drawn) if (e.kind === "spline") e.pts.forEach((id, i) => { if (i > 0 && i < e.pts.length - 1) add("fix", [id], { at: [P(id).x, P(id).y] }); });
  // what only repeats or clashes goes again
  const prune = () => {
    const f = analyzeFreedom(sk, { units: o.units });
    if (!f) return null;
    const drop = new Set([...(f.redundant ?? []), ...(f.conflicting ?? [])].filter((id) => sk.constraints.some((c) => c.id === id && c.id.startsWith(`${sk.id}k`))));
    if (drop.size) { sk.constraints = sk.constraints.filter((c) => !drop.has(c.id)); return analyzeFreedom(sk, { units: o.units }); }
    return f;
  };
  let f = prune();
  if (!f) return null;
  const geometric = sk.constraints.length - (sk0.constraints?.length ?? 0);

  // ---- dimensions, most telling first, each kept only if it takes a way of moving away
  const slack = 2 * tol;
  const cands: (() => SkConstraint | null)[] = [];
  const dist = (a: SkPoint, b: SkPoint) => Math.hypot(a.x - b.x, a.y - b.y);
  // sizes: each size of round once, then the straight edges, longest first — all but a taper drawn by its ends (see
  // the end)
  for (const r of rounds) if (!sizeLead.has(r.id)) cands.push(() => { const v = roundLen(r.kind === "circle" ? 2 * r.r : r.r, slack, o.units); return add(r.kind === "circle" ? "diameter" : "radius", [r.id], { expr: lenExpr(v, o.units), value: v }); });
  const lengthOf = (l: Extract<SkEntity, { kind: "line" }>) => () => { const v = roundLen(dir(l)[2], slack, o.units); return add("distance", [l.id], { expr: lenExpr(v, o.units), value: v }); };
  // (roundAngle snaps to a multiple of half a degree when it's that close, else keeps three decimals)
  const roundAng = (l: Extract<SkEntity, { kind: "line" }>) => { const [dx, dy] = dir(l), r = roundAngle(deg(Math.atan2(dy, dx))); return Math.abs(2 * r - Math.round(2 * r)) < 1e-9; };
  // (a taper: a slanted line at an odd angle. One whose length as drawn — before anything was rounded — isn't nearly
  // round already is drawn by its ends)
  const drawnLen = (l: Extract<SkEntity, { kind: "line" }>) => { const a = before.get(l.p1)!, b = before.get(l.p2)!; return Math.hypot(b[0] - a[0], b[1] - a[1]); };
  const taper = new Set(slanted.filter((l) => !roundAng(l) && Math.abs(roundLen(drawnLen(l), slack, o.units) - drawnLen(l)) > slack / 4).map((l) => l.id));
  for (const l of [...lines].sort((a, b) => dir(b)[2] - dir(a)[2])) if (!taper.has(l.id)) cands.push(lengthOf(l));
  // angles of slanted lines, against the x axis
  const angleOf = (l: Extract<SkEntity, { kind: "line" }>) => () => {
    const [dx, dy] = dir(l), a = roundAngle(deg(Math.atan2(dy, dx)));
    return add("angle", [AX_X, l.id], { expr: `${Math.abs(a)}`, value: Math.abs(a), neg: a < 0 });
  };
  for (const l of slanted) if (!taper.has(l.id)) cands.push(angleOf(l));
  // where things are: centres, then corners, from the origin across and up
  const placed = (id: string) => {
    const p = P(id);
    return [
      () => (Math.abs(p.x) > tol ? (() => { const v = roundLen(Math.abs(p.x), slack, o.units); return add("hdistance", p.x >= 0 ? [ORIGIN, id] : [id, ORIGIN], { expr: lenExpr(v, o.units), value: v }); })() : null),
      () => (Math.abs(p.y) > tol ? (() => { const v = roundLen(Math.abs(p.y), slack, o.units); return add("vdistance", p.y >= 0 ? [ORIGIN, id] : [id, ORIGIN], { expr: lenExpr(v, o.units), value: v }); })() : null),
    ];
  };
  for (const r of rounds) cands.push(...placed(r.c));
  const corners = [...used].filter((id) => !rounds.some((r) => r.c === id)).sort((a, b) => dist(P(a), { id: "", x: 0, y: 0 }) - dist(P(b), { id: "", x: 0, y: 0 }));
  for (const id of corners) cands.push(...placed(id));
  // last, such a taper's angle and length: it's drawn by where it starts and stops and how big it is there — its
  // slant's length rounded would move its far end (a 2.9 mm-tall cone came out 2.889 mm tall when its 2.911 mm side
  // was made 2.9), and its angle is whatever those make it
  for (const l of slanted) if (taper.has(l.id)) cands.push(angleOf(l), lengthOf(l));
  let dims = 0;
  // (what a constraint moves: its points, a line's ends, a round's centre and size. One that moves only what's pinned
  // already can't take a freedom away — dropped without working it out, which a sketch of many openings needs: once an
  // opening's first corner is placed, the rest of its corners are)
  const byEnt = new Map(sk.entities.map((e) => [e.id, e]));
  const moves = (c: SkConstraint) => c.refs.flatMap((r) => {
    const e = byEnt.get(r);
    if (!e) return [r];
    if (e.kind === "line") return [e.p1, e.p2];
    if (e.kind === "circle" || e.kind === "arc") return [e.c, e.id];
    return [r];
  }).filter((id) => !isSystem(id));
  for (const make of cands) {
    if (f.dof <= 0) break;
    const c = make();
    if (!c) continue;
    if (f.free && !moves(c).some((id) => f!.free.has(id))) { sk.constraints = sk.constraints.filter((x) => x !== c); continue; }
    const g = analyzeFreedom(sk, { units: o.units });
    if (!g || g.dof >= f.dof || g.redundant.includes(c.id) || g.conflicting?.includes(c.id)) { sk.constraints = sk.constraints.filter((x) => x !== c); continue; }
    f = g; dims++;
  }

  // ---- the solver has the last word: it solves, and the shape is the drawing's (rounded sizes move points a little)
  const r = solveSketch(sk, { units: o.units });
  if (!r.ok) return null;
  let moved = 0;
  for (const p of sk.points) {
    const b = before.get(p.id); if (!b || isSystem(p.id)) continue;
    moved = Math.max(moved, Math.hypot(p.x - (b[0] - shift[0]), p.y - (b[1] - shift[1])));
  }
  // (a rounded size can only move a corner by a few times its own slack, carried round the sketch)
  if (moved > Math.max(10 * slack, 0.02)) return null;
  return { sk, dof: f.dof, constraints: geometric, dimensions: dims, shift };
}

/** where a sketch's origin would best go (see defineSketch): its centre of symmetry, else its biggest circle's middle,
 *  else its lower left — or where it is, if a point already sits on it */
export function originFor(sk: SketchFeature, free: "xy" | "x", tol: number): [number, number] {
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const drawn = sk.entities.filter((e) => !isSystem(e.id) && !e.construction);
  const usedPts = [...new Set(drawn.flatMap(refsOf))].map((id) => pts.get(id)!).filter(Boolean);
  if (!usedPts.length) return [0, 0];
  const xs = usedPts.map((p) => p.x), ys = usedPts.map((p) => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const symX = mirrored(usedPts, "x", cx, tol), symY = free === "xy" && mirrored(usedPts, "y", cy, tol);
  if (symX || symY) return [symX ? cx : 0, symY ? cy : 0];
  if (usedPts.some((p) => Math.hypot(p.x, p.y) <= tol)) return [0, 0];
  const big = (drawn.filter((e) => e.kind === "circle") as Extract<SkEntity, { kind: "circle" }>[]).sort((a, b) => b.r - a.r)[0];
  if (big) { const c = pts.get(big.c)!; return [c.x, free === "xy" ? c.y : 0]; }
  return [Math.min(...xs), free === "xy" ? Math.min(...ys) : 0];
}

function refsOf(e: SkEntity): string[] {
  switch (e.kind) {
    case "line": return [e.p1, e.p2];
    case "circle": return [e.c];
    case "arc": return [e.c, e.s, e.e];
    case "point": return [e.p];
    case "spline": return [e.pts[0], e.pts[e.pts.length - 1]];
    default: return [];
  }
}
function shares(a: SkEntity, b: SkEntity) { const r = refsOf(b); return refsOf(a).some((x) => r.includes(x)); }
/** the direction a line or arc runs at one of its end points */
function tangentAt(e: SkEntity, pid: string, P: (id: string) => SkPoint): [number, number] | null {
  if (e.kind === "line") { const a = P(e.p1), b = P(e.p2), L = Math.hypot(b.x - a.x, b.y - a.y); return L ? [(b.x - a.x) / L, (b.y - a.y) / L] : null; }
  if (e.kind === "arc") { const c = P(e.c), p = P(pid), L = Math.hypot(p.x - c.x, p.y - c.y); return L ? [-(p.y - c.y) / L, (p.x - c.x) / L] : null; }
  return null;
}
/** do the points mirror about x = at (or y = at): nearly every point with a partner across, or on the line? */
function mirrored(ps: SkPoint[], axis: "x" | "y", at: number, tol: number): boolean {
  if (ps.length < 3) return false;
  let ok = 0;
  for (const p of ps) {
    const mx = axis === "x" ? 2 * at - p.x : p.x, my = axis === "y" ? 2 * at - p.y : p.y;
    if (ps.some((q) => Math.hypot(q.x - mx, q.y - my) <= tol)) ok++;
  }
  return ok >= 0.9 * ps.length;
}
/** the pairs of points mirrored across the y axis ("x") or the x axis ("y"), each once */
function mirrorPairs(ps: SkPoint[], axis: "x" | "y", tol: number): [string, string][] {
  const out: [string, string][] = [], taken = new Set<string>();
  for (const p of ps) {
    if (taken.has(p.id)) continue;
    const v = axis === "x" ? p.x : p.y;
    if (v <= tol) continue;
    const q = ps.find((q) => !taken.has(q.id) && q.id !== p.id && (axis === "x" ? Math.abs(q.x + p.x) <= tol && Math.abs(q.y - p.y) <= tol : Math.abs(q.y + p.y) <= tol && Math.abs(q.x - p.x) <= tol));
    if (q) { out.push([p.id, q.id]); taken.add(p.id); taken.add(q.id); }
  }
  return out;
}
