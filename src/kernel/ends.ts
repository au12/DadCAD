// Where a round or bevel ends against the rest of the part: a lug that stands out of a plate, its bottom level with the plate's,
// and the plate's own edges rounded. The round along the lug's edge has to stop at the plate, and there the plate isn't one face
// but two or three: its rounded edge, which starts level with the lug's bottom, and its side above that. The kernel ends a
// round on the one face that meets its edge's corner, run on as far as it takes: up to a quarter too much came off the lug,
// or a bite out of the plate, and nothing said so (until v0.28).
//
// So the plate is looked at from the side: the faces there one after another are one outline, the same all along (a straight plate)
// or all the way round (a disc), and what lies in front of it is one solid to cut with.
import { K, type Edge, type Face, type Shape, type V2, type V3 } from "./geom";
import { add, cross, dot, len, norm, scale, sub } from "../core/vec";
import { about, endingAt, meetAt, turned, type Axis } from "./meets";

export type Sides = { e: Edge; fs: number[] };
export interface Wall {
  /** how far in front of it a point is, mm (less than 0: behind it) */
  off(p: V3): number;
  /** all that's in front of it, `far` each way */
  air(far: number): Shape;
  /** the wall itself, as deep (but for what stands behind it, or in it: just its outline carried on) */
  body(far: number): Shape;
  /** the edge comes to it level, and ends there: a rib's edge where its top has been rounded into the wall */
  runsOut?: boolean;
}
const gap = (a: V3, b: V3) => len(sub(a, b));
const near = (e: Edge, p: V3) => gap(e.startPoint, p) < 1e-5 || gap(e.endPoint, p) < 1e-5;
const minus = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]], plus = (a: V2, b: V2, k = 1): V2 => [a[0] + k * b[0], a[1] + k * b[1]], size = (a: V2) => Math.hypot(a[0], a[1]), unit = (a: V2): V2 => { const l = size(a) || 1; return [a[0] / l, a[1] / l]; }, by = (a: V2, b: V2) => a[0] * b[0] + a[1] * b[1], turn = (a: V2, b: V2) => a[0] * b[1] - a[1] * b[0];

/** do two faces lie on the same plane, cylinder, cone or ball? */
export function oneSurface(f: Face, g: Face): boolean {
  if (f.geomType !== g.geomType) return false; const a = f.surface(), b = g.surface(), line = (o: V3, d: V3, p: V3, e: V3) => len(cross(norm(d), norm(e))) < 1e-8 && len(cross(sub(p, o), norm(d))) < 1e-6;
  if (a.type === "PLANE" && b.type === "PLANE") return len(cross(norm(a.axis), norm(b.axis))) < 1e-8 && Math.abs(dot(sub(b.origin, a.origin), norm(a.axis))) < 1e-6;
  if (a.type === "CYLINDRE" && b.type === "CYLINDRE") return Math.abs(a.radius - b.radius) < 1e-6 && line(a.origin, a.axis, b.origin, b.axis);
  if (a.type === "SPHERE" && b.type === "SPHERE") return Math.abs(a.radius - b.radius) < 1e-6 && gap(a.center, b.center) < 1e-6;
  if (a.type === "CONE" && b.type === "CONE") {
    // (the width of both at two heights each: all on one line)
    if (!line(a.origin, a.axis, b.origin, b.axis)) return false; const [p, q, u, v] = [f, f, g, g].map((x, i) => { const at = about({ o: a.origin, d: norm(a.axis) }, x.pointOnSurface(i % 2 ? 0.8 : 0.2, i % 2 ? 0.8 : 0.2)); return [at.r, at.z] as V2; });
    return Math.abs(turn(unit(minus(q, p)), minus(u, p))) < 1e-5 && Math.abs(turn(unit(minus(q, p)), minus(v, p))) < 1e-5;
  }
  return false;
}
/** one face of it seen from the side: a line or part of a circle */
interface Trace { c: V2 | null; r: number; /** a line's: a point of it, and its way */ o: V2; w: V2; /** along it: distance, or angle × radius */ at: (p: V2) => number; point: (t: number) => V2; /** which way is out of the part (a line's; a circle's: 1 away from its middle, -1 towards it) */ n: V2; sign: number; lo: number; hi: number }

/**
 * The wall that the end `v` of an edge comes up against, `x.fs` being the edge's own faces: null where that's one plain face, as
 * wide as the round needs there (the kernel's own end is right), "?" where it's more than this can make out. `reach`: how far
 * from the corner anything of the round's end can lie. `real`: the part's edges, but seams and those shrunk to a point.
 */
export function wallAt(s: Shape, real: Sides[], x: Sides, v: V3, reach: number): Wall | "?" | null {
  const here = endingAt(real, v).filter((y) => y !== x), ends = new Set(here.flatMap((y) => y.fs)), own = new Set(x.fs), out = (i: number, p: V3) => norm(s.faces[i].normalAt(p));
  // (a round face can be in two where its surface starts)
  for (const i of own) for (const y of real) if (y.fs.includes(i)) { const k = y.fs[0] === i ? y.fs[1] : y.fs[0]; if (!own.has(k) && oneSurface(s.faces[i], s.faces[k])) own.add(k); }
  for (const i of own) ends.delete(i); if (ends.size !== 1) return null; const first = [...ends][0];
  /** the lines between a face of the wall and the next one (or one of the edge's own) that stop at the lug: carried on, they'd go into it */
  const hidden = (i: number) => real.filter((y) => y !== x && y.fs.includes(i)).filter((y) => [0, 1].some((j) => {
    const w = j ? y.e.endPoint : y.e.startPoint; if (gap(w, v) > reach) return false;
    const t = norm(y.e.tangentAt(j)), on = dot(t, sub(w, y.e.pointAt(j ? 1 - 1e-3 : 1e-3))) >= 0 ? t : scale(t, -1);
    return [...own].some((k) => !y.fs.includes(k) && endingAt(real, w).some((z) => z.fs.includes(k)) && dot(on, out(k, w)) < -0.05);
  }));
  const lines = hidden(first), level = lines.some((y) => y.fs.some((k) => own.has(k)) && dot(out(y.fs[0], y.e.pointAt(0.5)), out(y.fs[1], y.e.pointAt(0.5))) > 1 - 1e-6);
  // (where one of the edge's own faces goes over into the wall smoothly the edge runs out to nothing there, and so does the round, less and less of it in
  // front of the wall: a rib whose top was rounded into the wall, an arm with a round between it and a taller hub. Nobody's kernel makes that by itself,
  // and "0.45 mm is about the most it can take" was all that was said)
  // (a plate's own rounded edge, level with a lug's bottom, is an outline of several faces: that way, below)
  const more = level || lines.some((y) => !y.fs.some((k) => own.has(k))), n0 = out(first, v), j0 = gap(x.e.endPoint, v) < 1e-5 ? 1 : 0, runsOut = !more && x.e.geomType !== "LINE" && (s.faces[first].geomType === "PLANE" || s.faces[first].geomType === "CYLINDRE") && Math.abs(dot(n0, norm(x.e.tangentAt(j0)))) < 1e-4 && x.fs.some((i) => dot(out(i, v), n0) > 1 - 1e-7) && x.fs.some((i) => dot(out(i, v), n0) < 0.99);
  if (!runsOut && !more) return null;
  // (a side the part stops at isn't a wall, whatever else is on it: the end of a bar with a step along it, whose edges below the step run up to it.
  // Held to be one, a 0.3 mm round along a 0.6 mm step was refused)
  if (!level && !runsOut) { const j = gap(x.e.endPoint, v) < 1e-5 ? 1 : 0, t = norm(x.e.tangentAt(j)), on = dot(t, sub(v, x.e.pointAt(j ? 1 - 1e-3 : 1e-3))) >= 0 ? t : scale(t, -1); if (dot(out(first, v), on) > 0.05) return null; }

  // ---- seen from the side: along the plate's own lines, or round its axis
  const l0 = lines[0]?.e, w0 = s.faces[first].surface(), c0 = l0 ? l0.circle() : w0.type === "CYLINDRE" ? { center: w0.origin, axis: w0.axis } : null; if (l0 && l0.geomType !== "LINE" && !c0) return "?";
  const way = c0 ? norm(c0.axis) : l0 ? norm(sub(l0.endPoint, l0.startPoint)) : norm(cross(n0, norm(x.e.tangentAt(j0)))), axis: Axis | null = c0 && { o: add(c0.center, scale(way, dot(sub(v, c0.center), way))), d: way };
  const e1 = norm(cross(way, Math.abs(way[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), e2 = cross(way, e1), flat = (p: V3): V2 => { if (axis) { const g = about(axis, p); return [g.r, g.z]; } const q = sub(p, v); return [dot(q, e1), dot(q, e2)]; };
  const along = (y: Sides) => { const c = y.e.circle(); return c0 ? !!c && Math.abs(dot(norm(c.axis), way)) > 1 - 1e-8 && len(cross(sub(c.center, c0.center), way)) < 1e-5 : y.e.geomType === "LINE" && Math.abs(dot(norm(sub(y.e.endPoint, y.e.startPoint)), way)) > 1 - 1e-8; };
  /** a direction at `p`, seen from the side; null: it isn't square to the lines */
  const flatWay = (n: V3, p: V3): V2 | null => { if (!axis) return Math.abs(dot(n, way)) > 1e-5 ? null : [dot(n, e1), dot(n, e2)]; const { u } = about(axis, p); return Math.abs(dot(n, cross(way, u))) > 1e-5 ? null : [dot(n, u), dot(n, way)]; };
  const traceOf = (i: number): Trace | null => {
    const f = s.faces[i], at3: V3[] = f.edges.filter((e) => !e.degenerated).flatMap((e) => [0, 0.21, 0.4, 0.63, 0.82, 1].map((t) => e.pointAt(t))), ps = at3.map(flat);
    // the two of its points furthest apart, and the one furthest from the line between them
    let a = ps[0], b = ps[0]; for (let k = 0; k < 3; k++) { a = ps.reduce((m, p) => (size(minus(p, b)) > size(minus(m, b)) ? p : m), a); b = ps.reduce((m, p) => (size(minus(p, a)) > size(minus(m, a)) ? p : m), b); }
    const L = size(minus(b, a)); if (L < 1e-6) return null; const w = unit(minus(b, a)), side = (p: V2) => turn(w, minus(p, a)), m = ps.reduce((q, p) => (Math.abs(side(p)) > Math.abs(side(q)) ? p : q), a), p0 = at3[0], n = flatWay(out(i, p0), p0); if (!n) return null;
    if (Math.abs(side(m)) < 1e-5) { if (f.geomType === "BSPLINE_SURFACE") return null; const at = (p: V2) => by(minus(p, a), w), ts = ps.map(at); return { c: null, r: 0, o: a, w, at, point: (t) => plus(a, w, t), n, sign: 1, lo: Math.min(...ts), hi: Math.max(...ts) }; }
    // (the circle through three of them, and all the rest on it)
    const ab = minus(b, a), am = minus(m, a), d = 2 * turn(ab, am), c: V2 = plus(a, [(am[1] * by(ab, ab) - ab[1] * by(am, am)) / d, (ab[0] * by(am, am) - am[0] * by(ab, ab)) / d]), r = size(minus(a, c));
    if (ps.some((p) => Math.abs(size(minus(p, c)) - r) > 1e-5 * (1 + r))) return null;
    const mid = unit(minus(m, c)), at = (p: V2) => { const u = minus(p, c); return r * Math.atan2(turn(mid, u), by(mid, u)); }, ts = ps.map(at), sign = by(n, minus(ps[0], c)) > 0 ? 1 : -1;
    return { c, r, o: c, w: mid, at, point: (t) => { const g = t / r, k = Math.cos(g), z = Math.sin(g); return plus(c, [mid[0] * k - mid[1] * z, mid[1] * k + mid[0] * z], r); }, n, sign, lo: Math.min(...ts), hi: Math.max(...ts) };
  };
  const outAt = (t: Trace, p: V2): V2 => (t.c ? scale2(unit(minus(p, t.c)), t.sign) : t.n);
  type Leg = { t: Trace; from: number; to: number; /** which way along it */ d: number };
  /** which way a face goes from an edge of it (a side that's a bent bar's all the way along goes on both ways from the line where the bend is) */
  const awayFrom = (y: Sides, i: number, t: Trace): number => {
    const m = meetAt(s, y.e, y.fs), k = m.a.i === i ? m.a : m.b, { u } = axis ? about(axis, m.p) : { u: e1 }, dir: V2 = axis ? [dot(k.into, u), dot(k.into, way)] : [dot(k.into, e1), dot(k.into, e2)], at = t.at(flat(m.p)), h = 1e-4 * (1 + t.r);
    return by(dir, minus(t.point(at + h), t.point(at - h))) >= 0 ? 1 : -1;
  };
  /** from a place on one face away along the wall, one way: the faces passed, and the way out of the part at the end of it (`open`: it goes on for ever) */
  const walk = (i: number, t0: number, dir: number): { legs: Leg[]; n: V2; open: boolean } | null => {
    const legs: Leg[] = []; let face = i, from = t0, came: Sides | null = null, d = dir;
    for (let k = 0; k < 9; k++) {
      const t = traceOf(face); if (!t) return null; if (came) { from = t.at(flat(came.e.pointAt(0.5))); d = awayFrom(came, face, t); }
      const next = hidden(face).filter((y) => y !== came).map((y) => ({ y, at: t.at(flat(y.e.pointAt(0.5))) })).filter(({ at }) => (at - from) * d > 1e-6).sort((p, q) => (p.at - q.at) * d)[0];
      if (!next) { const to = t.c ? (d > 0 ? t.hi : t.lo) : from; legs.push({ t, from, to, d }); return { legs, n: outAt(t, t.point(to)), open: !t.c }; }
      if (!along(next.y)) return null; legs.push({ t, from, to: next.at, d });
      const mine = next.y.fs.find((q) => own.has(q)), on = next.y.fs.find((q) => q !== face)!; if (mine != null) { const p = next.y.e.pointAt(0.5), n = flatWay(out(mine, p), p); return n && { legs, n, open: false }; }
      came = next.y; face = on;
    }
    return null;
  };
  if (!lines.every(along)) return "?"; const t0 = traceOf(first); if (!t0) return "?"; const V = flat(v), tv = t0.at(V), mine = lines.find((y) => y.fs.some((k) => own.has(k)) && near(y.e, v));
  let A: ReturnType<typeof walk>, B: ReturnType<typeof walk>;
  if (mine) { const p = mine.e.pointAt(0.5), n = flatWay(out(mine.fs.find((k) => own.has(k))!, p), p); if (!n) return "?"; A = { legs: [], n, open: false }; B = walk(first, tv, awayFrom(mine, first, t0)); } else { A = walk(first, tv, -1); B = walk(first, tv, 1); }
  if (!A || !B) return "?"; const a = A, b = B, facing = (P: V2, p1: V2) => Math.sign(turn(minus(p1, P), a.n)) || 1;

  /** the outline with its open ends `L` long, and then round the front of it: as places with the middle of each arc between */
  const outline = (L: number, behind = false): { pts: { p: V2; mid?: V2 }[]; wall: number } | null => {
    const end = (w: typeof a) => w.legs.map((g, i) => (w.open && i === w.legs.length - 1 ? { ...g, to: g.from + g.d * L } : g));
    const pts: { p: V2; mid?: V2 }[] = [], la = end(a), lb = end(b);
    for (const g of [...la].reverse()) { if (!pts.length) pts.push({ p: g.t.point(g.to) }); pts.push({ p: g.t.point(g.from), ...(g.t.c ? { mid: g.t.point((g.from + g.to) / 2) } : {}) }); }
    if (!pts.length) pts.push({ p: V }); for (const g of lb) pts.push({ p: g.t.point(g.to), ...(g.t.c ? { mid: g.t.point((g.from + g.to) / 2) } : {}) });
    const wall = pts.length, P = pts[0].p, Q = pts[wall - 1].p, p1 = pts[1].mid ?? pts[1].p, side = facing(P, p1);
    // how far the way out turns from one end to the other: apart (round the outside of an edge) or towards each other (into a corner)
    const th = -side * Math.atan2(turn(a.n, b.n), by(a.n, b.n)); if (th <= -0.05 && !(a.open && b.open)) return null;
    if (behind) {
      // (along the edge's own face there, where that's what it starts from)
      const p0: V2 = a.legs.length ? P : plus(P, [side * a.n[1], -side * a.n[0]], -L), q0: V2 = b.open || !b.legs.length ? Q : plus(Q, [side * b.n[1], -side * b.n[0]], L);
      if (size(minus(q0, Q)) > 1e-9) pts.push({ p: q0 }); if (th < 0.3) pts.push({ p: plus(q0, b.n, -L) }, { p: plus(p0, a.n, -L) }); if (size(minus(p0, P)) > 1e-9) pts.push({ p: p0 });
      return { pts, wall };
    }
    if (th > -0.05) { pts.push({ p: plus(Q, b.n, L) }); const m = Math.floor(th / 0.8); for (let k = m; k >= 1; k--) { const g = (-side * th * k) / (m + 1), c = Math.cos(g), z = Math.sin(g); pts.push({ p: plus(V, [a.n[0] * c - a.n[1] * z, a.n[1] * c + a.n[0] * z], 3 * L) }); } pts.push({ p: plus(P, a.n, L) }); }
    return { pts, wall };
  };
  // (as short straight lines, to measure from)
  const o = outline(4 * reach + 1); if (!o) return "?"; const line: V2[] = [o.pts[0].p];
  for (let i = 1; i < o.pts.length; i++) {
    const { p, mid } = o.pts[i], q = line[line.length - 1];
    if (mid) { const ab = minus(p, q), am = minus(mid, q), d = 2 * turn(ab, am), c = plus(q, [(am[1] * by(ab, ab) - ab[1] * by(am, am)) / d, (ab[0] * by(am, am) - am[0] * by(ab, ab)) / d]), u = minus(q, c), full = 2 * Math.atan2(turn(u, minus(mid, c)), by(u, minus(mid, c))); for (let k = 1; k < 48; k++) { const g = (full * k) / 48, x = Math.cos(g), z = Math.sin(g); line.push(plus(c, [u[0] * x - u[1] * z, u[1] * x + u[0] * z])); } }
    line.push(p);
  }
  // its faces themselves, to be exact beside a round one
  const parts = [...a.legs, ...b.legs].map((g, i) => ({ t: g.t, lo: Math.min(g.from, g.to), hi: Math.max(g.from, g.to), open: i < a.legs.length ? a.open && i === a.legs.length - 1 : b.open && i === a.legs.length + b.legs.length - 1, up: g.d > 0 }));
  const off = (p: V3): number => {
    const q = flat(p); let d = Infinity, odd = false, side = 0;
    for (const { t, lo, hi, open, up } of parts) {
      const at = t.at(q), l = open && !up ? -Infinity : lo, h = open && up ? Infinity : hi, k = Math.max(l, Math.min(h, at)), far = size(minus(q, t.point(k)));
      // (level with an end of a face, which side of it is told by all of them together)
      if (far < d - 1e-12) { d = far; side = at > l + 1e-9 && at < h - 1e-9 ? (t.c ? t.sign * (size(minus(q, t.c)) - t.r) : by(minus(q, t.o), t.n)) : 0; }
    }
    if (side) return side > 0 ? d : -d;
    for (let i = 0; i < line.length; i++) { const g = line[i], h = line[(i + 1) % line.length]; if ((g[1] > q[1]) !== (h[1] > q[1]) && q[0] < g[0] + ((h[0] - g[0]) * (q[1] - g[1])) / (h[1] - g[1])) odd = !odd; }
    return odd ? d : -d;
  };
  const solid = (far: number, behind: boolean): Shape => {
    const { pts } = outline(far, behind)!;
    if (axis) { const w = Math.min(Math.PI, far / Math.max(1e-3, flat(v)[0])), low = pts.map(({ p, mid }) => ({ p: [Math.max(0, p[0]), p[1]] as V2, mid })); const u = about(axis, v).u, from = add(scale(u, Math.cos(w)), scale(cross(way, u), -Math.sin(w))); return turned(axis, (pen) => { let k = pen(low[0].p); for (const { p, mid } of low.slice(1)) k = mid ? k.arcTo(p, mid) : k.lineTo(p); return k.close(); }, w >= Math.PI - 1e-9 ? u : from, w >= Math.PI - 1e-9 ? 2 * Math.PI : 2 * w); }
    const at = (p: V2) => add(add(add(v, scale(way, -far)), scale(e1, p[0])), scale(e2, p[1])), es: Edge[] = pts.map(({ p }, i) => { const q = pts[(i + 1) % pts.length]; return q.mid && i + 1 < pts.length ? K.arc(at(p), at(q.mid), at(q.p)) : K.line(at(p), at(q.p)); });
    return K.planarFace(K.wire(es)).extrude(scale(way, 2 * far));
  };
  // (it has to come from in front of the wall)
  if (runsOut && !(off(x.e.pointAt(j0 ? 0.8 : 0.2)) > 1e-6)) return null;
  return { off, air: (far) => solid(far, false), body: (far) => solid(far, true), runsOut };
}
const scale2 = (a: V2, k: number): V2 => [a[0] * k, a[1] * k];
