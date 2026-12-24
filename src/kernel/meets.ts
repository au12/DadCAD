// How a part's faces meet along its edges: which way each faces, which way each lies from the edge, and the angle through
// the material between them (a box's edge a quarter turn, an inside corner three, faces running on smoothly a half).
import { K, type Edge, type Face, type Frame, type Pen, type Profile, type Shape, type V2, type V3 } from "./geom";
import { add, cross, dot, len, norm, scale, sub } from "../core/vec";

const TAU = 2 * Math.PI;
export interface Side { /** the face, by its place in the shape's faces */ i: number; /** outward */ n: V3; /** into the face, square to the edge */ into: V3 }
export interface Meet { e: Edge; /** where this was looked at */ p: V3; a: Side; b: Side; /** the angle through the material, radians */ angle: number }

const sided = new WeakMap<Shape, { e: Edge; fs: number[] }[]>(), corners = new WeakMap<object[], Corners<{ e: Edge; fs: number[] }>>();
/** every edge with the faces either side of it (their places in `s.faces`); a seam has the same face twice. The same list each time: leave it as it is */
export function edgeSides(s: Shape): { e: Edge; fs: number[] }[] {
  const had = sided.get(s); if (had) return had;
  const by = new Map<number, { e: Edge; fs: number[] }[]>(), all: { e: Edge; fs: number[] }[] = []; sided.set(s, all);
  s.faces.forEach((f, i) => { for (const e of f.edges) { let l = by.get(e.hashCode); if (!l) by.set(e.hashCode, (l = [])); const had = l.find((x) => x.e.isSame(e)); if (had) had.fs.push(i); else { const x = { e, fs: [i] }; l.push(x); all.push(x); } } });
  return all;
}
/** things by the places they stand at (their edges' ends), found again within 1e-5: on a part of hundreds of edges going through them all for each is what takes the time */
export class Corners<T> {
  private at = new Map<string, { p: V3; x: T }[]>();
  put(p: V3, x: T): void { const k = p.map((c) => Math.floor(c * 1e3)).join(), l = this.at.get(k); if (l) l.push({ p, x }); else this.at.set(k, [{ p, x }]); }
  get(p: V3): T[] {
    const c = p.map((q) => [Math.floor((q - 1e-5) * 1e3), Math.floor((q + 1e-5) * 1e3)]), out = new Set<T>();
    for (const x of new Set(c[0])) for (const y of new Set(c[1])) for (const z of new Set(c[2])) for (const o of this.at.get(`${x},${y},${z}`) ?? []) if (Math.hypot(o.p[0] - p[0], o.p[1] - p[1], o.p[2] - p[2]) < 1e-5) out.add(o.x);
    return [...out];
  }
}
/** the edges of such a list (but those shrunk to a point) that end at a place */
export function endingAt<T extends { e: Edge }>(sides: T[], p: V3): T[] {
  let c = corners.get(sides) as unknown as Corners<T> | undefined; if (!c) { c = new Corners<T>(); for (const x of sides) if (!x.e.degenerated) { c.put(x.e.startPoint, x); c.put(x.e.endPoint, x); } corners.set(sides, c as any); }
  return c.get(p);
}
const met = new WeakMap<Shape, Map<string, Meet>>();
/** how two faces meet at a point of their shared edge, `at` along it (0 to 1); remembered, for the same places are asked about at every try */
export function meetAt(s: Shape, e: Edge, fs: number[], at = 0.5): Meet {
  let all = met.get(s); if (!all) met.set(s, (all = new Map())); const key = `${e.hashCode} ${fs} ${at}`, had = all.get(key); if (had && had.e.isSame(e)) return had;
  const m = meetNow(s, e, fs, at); all.set(key, m); return m;
}
/** A flat or round face seen along a straight edge that lies on it: a line (`c` null), or a circle about `c` */
export interface Seen { c: V3 | null; r: number; /** a hole's side: the material is round the outside */ hole: boolean; /** outward, where it's flat */ n: V3; /** somewhere on it, where it's flat */ at: V3 }
/** a face seen along `t`, as a line or a circle; null when it's neither, or doesn't run along `t` */
function seenAlong(f: Face, t: V3, p: V3): Seen | null {
  if (f.geomType === "PLANE") { const n = norm(f.normalAt(p)); return Math.abs(dot(n, t)) < 1e-3 ? { c: null, r: 0, hole: false, n: norm(sub(n, scale(t, dot(n, t)))), at: f.center } : null; }
  const q = f.surface(); if (q.type !== "CYLINDRE" || len(cross(q.axis, t)) > 1e-3) return null;
  // (its middle where the edge is looked at)
  const w = sub(p, q.origin), c = add(q.origin, scale(q.axis, dot(w, t) / dot(q.axis, t))); return { c, r: q.radius, hole: q.internal, n: [0, 0, 0], at: c };
}
/** outward from it at `p` */
export const outOf = (q: Seen, p: V3, t: V3): V3 => { if (!q.c) return q.n; const w = sub(p, q.c), u = norm(sub(w, scale(t, dot(w, t)))); return q.hole ? scale(u, -1) : u; };
/** where two of them cross, moved outward by `d` each (inward: less than nothing), all the places there are in the plane through `p` square to `t` */
export function crossingOf(a: Seen, b: Seen, p: V3, t: V3, da = 0, db = da): V3[] {
  const flat = (v: V3): V3 => sub(v, scale(t, dot(sub(v, p), t))), rad = (q: Seen, d: number) => q.r + (q.hole ? -d : d);
  if (!a.c && !b.c) { const c = dot(a.n, b.n), k = 1 - c * c; if (k < 2.5e-3) return []; const i = dot(sub(a.at, p), a.n) + da, j = dot(sub(b.at, p), b.n) + db; return [add(p, add(scale(a.n, (i - j * c) / k), scale(b.n, (j - i * c) / k)))]; }
  if (a.c && b.c) {
    const A = flat(a.c), B = flat(b.c), w = sub(B, A), d = len(w), R = rad(a, da), S = rad(b, db); if (d < 1e-6 || R <= 0 || S <= 0) return [];
    const x = (d * d + R * R - S * S) / (2 * d), h = R * R - x * x; if (h <= 0) return []; const u = scale(w, 1 / d), v = cross(t, u), m = add(A, scale(u, x)); return [1, -1].map((k) => add(m, scale(v, k * Math.sqrt(h))));
  }
  const [l, dl, o, dc] = a.c ? [b, db, a, da] : [a, da, b, db], C = flat(o.c!), R = rad(o, dc); if (R <= 0) return [];
  const h = dot(sub(l.at, C), l.n) + dl, w = R * R - h * h; if (w <= 0) return []; const m = add(C, scale(l.n, h)), v = cross(t, l.n); return [1, -1].map((k) => add(m, scale(v, k * Math.sqrt(w))));
}
/** Where two faces meet along a straight edge, as a line through `p` (or near it), the way `t` goes: an imported part's own edge can lie up to a few thousandths off
 *  the faces beside it (four that all but meet in one corner can't all be met), and what's made to touch both has to go by the faces. null: they aren't flat or
 *  round along it, or are all but level with one another there, or the edge is nowhere near */
export function creaseOf(a: Face, b: Face, p0: V3, t0: V3): { p: V3; t: V3; a: Seen; b: Seen } | null {
  // (which way it runs: the round side's axis, or where the flat ones cross)
  let t: V3 | null = null; for (const f of [a, b]) if (!t && f.geomType === "CYLINDRE") { const q = f.surface(); if (q.type === "CYLINDRE") t = norm(q.axis); }
  if (!t) { if (a.geomType !== "PLANE" || b.geomType !== "PLANE") return null; const x = cross(norm(a.normalAt(p0)), norm(b.normalAt(p0))); if (len(x) < 0.05) return null; t = norm(x); }
  if (dot(t, t0) < 0) t = scale(t, -1); if (dot(t, t0) < 0.9999) return null;
  const A = seenAlong(a, t, p0), B = seenAlong(b, t, p0); if (!A || !B) return null;
  const at = crossingOf(A, B, p0, t).sort((x, y) => len(sub(x, p0)) - len(sub(y, p0)))[0]; return at && len(sub(at, p0)) < 0.05 && len(cross(outOf(A, at, t), outOf(B, at, t))) > 0.05 ? { p: at, t, a: A, b: B } : null;
}
function meetNow(s: Shape, e: Edge, fs: number[], at: number): Meet {
  let p = e.pointAt(at), t = norm(e.tangentAt(at)); const crease = e.geomType === "LINE" ? creaseOf(s.faces[fs[0]], s.faces[fs[1]], p, t) : null; if (crease) ({ p, t } = crease);
  const side = (i: number): Side => {
    const f = s.faces[i], n = norm(f.normalAt(p)); let into = norm(cross(n, t));
    // which way the face lies from the edge: try a point each side of it
    const step = Math.max(1e-3, Math.min(0.05, e.length * 0.02));
    const off = (k: number) => { const v = K.vertex(add(p, scale(into, k * step))); const d = K.distance(v, f); v.delete(); return d; };
    if (off(-1) < off(1)) into = scale(into, -1);
    return { i, n, into };
  };
  const a = side(fs[0]), b = side(fs[1]), open = Math.acos(Math.max(-1, Math.min(1, dot(a.into, b.into))));
  // through the material from one face to the other: less than half a turn when the second face falls away below the first
  return { e, p, a, b, angle: dot(b.into, a.n) > 1e-9 ? TAU - open : open };
}
/** every edge with two different faces, looked at in its middle */
export function meetings(s: Shape): Meet[] {
  return edgeSides(s).filter(({ e, fs }) => !e.degenerated && fs.length === 2 && fs[0] !== fs[1]).map(({ e, fs }) => meetAt(s, e, fs));
}

export const perp = (n: V3): V3 => norm(cross(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
/** An axis, and a frame to turn things about it in: x out from the axis, y along it. */
export interface Axis { o: V3; d: V3 }
export const about = (x: Axis, p: V3): { r: number; z: number; u: V3 } => { const v = sub(p, x.o), z = dot(v, x.d), q = sub(v, scale(x.d, z)), r = len(q); return { r, z, u: r > 1e-9 ? scale(q, 1 / r) : perp(x.d) }; };
/** a closed outline in the half-plane beside an axis (x out, y along it), turned about it */
export function turned(x: Axis, draw: (pen: (p: V2) => Pen) => Profile, from: V3, angle: number): Shape {
  // the plane holding the axis and `from`: its own up is the axis
  const f: Frame = { origin: x.o, xDir: from, normal: norm(cross(from, x.d)) };
  const s = draw((p) => K.pen(p)).revolve(f, x.d, { origin: x.o, angle: (angle * 180) / Math.PI });
  return s;
}

/** points all along a face's edges */
export const rimPoints = (f: Face, k = 25): V3[] => f.edges.filter((e) => !e.degenerated).flatMap((e) => Array.from({ length: k }, (_, i) => e.pointAt(i / (k - 1))));
/** the part of a turn some points take up: where it starts and how far it goes, holding `inside`; all the way round if there's no gap */
export function sweepOf(x: Axis, pts: V3[], inside: V3, least = 0.3): { from: V3; angle: number } {
  const x0 = perp(x.d), y0 = cross(x.d, x0), ang = (p: V3) => { const { u } = about(x, p), a = Math.atan2(dot(u, y0), dot(u, x0)); return a < 0 ? a + TAU : a; };
  const as = pts.filter((p) => about(x, p).r > 1e-6).map(ang).sort((p, q) => p - q);
  let gap = as.length ? as[0] + TAU - as[as.length - 1] : TAU, start = as[0] ?? 0;
  for (let i = 1; i < as.length; i++) if (as[i] - as[i - 1] > gap) { gap = as[i] - as[i - 1]; start = as[i]; }
  const dir = (a: number): V3 => add(scale(x0, Math.cos(a)), scale(y0, Math.sin(a)));
  // (edges are sampled every few degrees: a gap no wider than that, `least`, is no gap)
  if (gap < least) return { from: dir(0), angle: TAU };
  let span = TAU - gap; const at = (ang(inside) - start + TAU) % TAU;
  if (at > span + 1e-6) { start += span; span = gap; } // the face is on the other side of its own edges
  return { from: dir(start), angle: span };
}
