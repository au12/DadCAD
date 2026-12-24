// Test prints: one spot of the part on its own — a hole, a peg, a clip, a thread — cut out with a little of what's round it,
// so a fit can be tried in minutes instead of hours; a hole, a round post or a thread in several sizes side by side, each
// with its size in front of it. The panel is ui/trial.ts; the prints that find out how a printer prints are gauge.ts.
import type { Face, Shape } from "./geom/api";
import { K } from "./geom";
import type { Vec3 } from "../core/types";
import { pushRound, roundOf, type Round } from "./round";
import { textSolid } from "./text";
import { trimNum } from "../core/expr";

/** the piece of the part to print: a box round what was tapped */
export interface Spot { lo: Vec3; hi: Vec3; what: "hole" | "post" | "thread" | "spot"; dia?: number; /** the hole, post or thread itself, to size it in the piece */ round?: Round; at: Vec3 }
/** a body's triangles, and which face each run of them is ([start, count] a face) */
interface Triangles { vertices: ArrayLike<number>; triangles: ArrayLike<number>; faceGroups: ArrayLike<number> }

/** the most of a hole's or post's length that's printed (mm): enough to feel the fit by */
const LONG = 10;
/** the most of anything else, across (mm) */
const WIDE = 40;
const box = (lo: Vec3, hi: Vec3) => K.boxBetween(lo, hi) as Shape;
/** (to the surface itself: a thread's quick box is a millimetre or two too big, and the piece would hang that far off the bed) */
const bounds = (s: Shape): [Vec3, Vec3] => s.exactBbox() as unknown as [Vec3, Vec3];
const V = (f: (i: number) => number): Vec3 => [f(0), f(1), f(2)];

/**
 * What a tapped face is part of: a boss, a hook, a clip's arm (every face you get to without crossing an inside corner), or a
 * pocket (…an outside one), whichever is less of the body. Null when it's all of it, or that face alone.
 */
export function featureRound(m: Triangles, face: number): [Vec3, Vec3] | null {
  const n = m.triangles.length / 3, faces = m.faceGroups.length / 2, of = new Int32Array(n), P = (v: number): Vec3 => [m.vertices[3 * v], m.vertices[3 * v + 1], m.vertices[3 * v + 2]];
  for (let f = 0; f < faces; f++) for (let t = m.faceGroups[2 * f]; t < m.faceGroups[2 * f] + m.faceGroups[2 * f + 1]; t++) of[t] = f;
  // corners by place: each face has its own
  const seen = new Map<string, number>(), id = Int32Array.from({ length: m.vertices.length / 3 }, (_, v) => { const k = P(v).map((x) => Math.round(x * 1e4)).join(); let i = seen.get(k); if (i === undefined) seen.set(k, (i = seen.size)); return i; });
  const N = (t: number): Vec3 => { const [a, b, c] = [0, 1, 2].map((k) => P(m.triangles[3 * t + k])), u = V((i) => b[i] - a[i]), w = V((i) => c[i] - a[i]), q: Vec3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...q) || 1; return V((i) => q[i] / l); };
  const first = new Map<number, [number, number]>(), bend = new Float64Array(faces), links = new Map<number, [number, number, number]>();
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) {
    const a = id[m.triangles[3 * t + k]], b = id[m.triangles[3 * t + ((k + 1) % 3)]], key = Math.min(a, b) * 0x4000000 + Math.max(a, b), had = first.get(key);
    if (!had) { first.set(key, [t, k]); continue; }
    // which way the surface turns over this edge: down (an outside corner), up (an inside one), or not at all
    const s = had[0], n0 = N(s), p = P(m.triangles[3 * t + k]), q = P(m.triangles[3 * t + ((k + 1) % 3)]), o = P(m.triangles[3 * t + ((k + 2) % 3)]), long = Math.hypot(...V((i) => q[i] - p[i])), n1 = N(t);
    const up = V((i) => o[i] - p[i]).reduce((x, v, i) => x + v * n0[i], 0) > 0, turn = Math.acos(Math.max(-1, Math.min(1, n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2])));
    const f = of[s], g = of[t];
    if (f === g) { bend[f] += (up ? -1 : 1) * turn * long; continue; }
    const pair = Math.min(f, g) * faces + Math.max(f, g), l = links.get(pair) ?? [0, 0, 0];
    l[turn < 0.12 ? 2 : up ? 1 : 0] += long; links.set(pair, l);
  }
  // (over a smooth join it's how the round face there bends that says it: a rounded edge belongs to the boss, the round at its foot doesn't)
  const kind = (pair: number): "out" | "in" | "level" => {
    const l = links.get(pair)!, f = Math.floor(pair / faces), g = pair % faces, i = l.indexOf(Math.max(...l));
    return i === 0 ? "out" : i === 1 ? "in" : bend[f] < -1e-3 || bend[g] < -1e-3 ? "in" : bend[f] > 1e-3 || bend[g] > 1e-3 ? "out" : "level";
  };
  const next: [number, "out" | "in" | "level"][][] = Array.from({ length: faces }, () => []);
  for (const pair of links.keys()) { const f = Math.floor(pair / faces), g = pair % faces, k = kind(pair); next[f].push([g, k]); next[g].push([f, k]); }
  const boxOf = (fs: Iterable<number>): [Vec3, Vec3] => { const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity]; for (const f of fs) for (let t = m.faceGroups[2 * f]; t < m.faceGroups[2 * f] + m.faceGroups[2 * f + 1]; t++) for (let k = 0; k < 3; k++) P(m.triangles[3 * t + k]).forEach((x, i) => { lo[i] = Math.min(lo[i], x); hi[i] = Math.max(hi[i], x); }); return [lo, hi]; };
  const across = ([lo, hi]: [Vec3, Vec3]) => Math.hypot(...V((i) => hi[i] - lo[i])), all = across(boxOf(Array.from({ length: faces }, (_, f) => f)));
  let best: [Vec3, Vec3] | null = null;
  for (const way of ["out", "in"] as const) {
    const got = new Set([face]);
    for (const todo = [face]; todo.length;) for (const [g, k] of next[todo.pop()!]) if ((k === way || k === "level") && !got.has(g)) { got.add(g); todo.push(g); }
    if (got.size < 2 || got.size === faces) continue;
    const b = boxOf(got); if (across(b) < 0.85 * all && (!best || across(b) < across(best))) best = b;
  }
  return best;
}

const extent = (w: Round): [Vec3, Vec3] => {
  const e = V((i) => w.base[i] + w.length * w.axis[i]), half = V((i) => w.r * Math.sqrt(Math.max(0, 1 - w.axis[i] ** 2)));
  return [V((i) => Math.min(w.base[i], e[i]) - half[i]), V((i) => Math.max(w.base[i], e[i]) + half[i])];
};
/** round a hole, a post or a thread, with walls to hold it (`room`: that much more, or less) */
export function spotRound(shape: Shape, w: Round, p: Vec3, room = 0, what: Spot["what"] = w.internal ? "hole" : "post"): Spot {
  const all = bounds(shape);
  // (a long one is cut short: at the end something goes in by, or on to, else the one nearer where it was tapped)
  const along = p.reduce((s, x, i) => s + (x - w.base[i]) * w.axis[i], 0), on = (k: number) => V((i) => w.base[i] + k * w.axis[i]);
  const free = (k: 0 | 1) => { const e = k * w.length, out = k ? 1 : -1; let hit = false; try { hit = K.segmentHits(shape, on(e - 0.3 * out), on(e + 0.3 * out)).length > 0; } catch { /* */ } return hit !== w.internal; };
  const low = free(0), high = free(1), first = low !== high ? low : along < w.length / 2, from = w.length <= LONG || first ? 0 : w.length - LONG;
  const seen: Round = { ...w, base: V((i) => w.base[i] + from * w.axis[i]), length: Math.min(LONG, w.length) }, [lo, hi] = extent(seen);
  // walls all round it, but nothing beyond an end that was cut short there; past an open end, a little of what it opens into
  const wall = Math.max(0.8, (w.internal ? Math.max(3, Math.min(5, 0.4 * w.r + 2.4)) : Math.max(3, 0.6 * w.r)) + room), short = (k: 0 | 1) => (k ? from + seen.length < w.length - 1e-6 : from > 1e-6);
  const grow = (i: number, side: 0 | 1) => (Math.abs(w.axis[i]) > 0.999 ? (short(w.axis[i] > 0 === (side === 1) ? 1 : 0) ? 0 : (w.internal ? 1.6 : 2) + Math.max(0, room)) : wall);
  return { lo: V((i) => Math.max(all[0][i], lo[i] - grow(i, 0))), hi: V((i) => Math.min(all[1][i], hi[i] + grow(i, 1))), what, dia: 2 * w.r, round: w, at: p };
}
/** what to cut out round a tapped face (`mesh`, `index`: the body's triangles and which face it is among them) */
export function spotOf(shape: Shape, f: Face, p: Vec3, o: { mesh?: Triangles; index?: number; room?: number } = {}): Spot {
  const w = roundOf(shape, f), room = o.room ?? 0;
  if (w && w.whole > 0.7) return spotRound(shape, w, p, room);
  const all = bounds(shape), part = o.mesh && o.index !== undefined ? featureRound(o.mesh, o.index) : null, clip = (lo: Vec3, hi: Vec3): Spot => ({ lo: V((i) => Math.max(all[0][i], lo[i])), hi: V((i) => Math.min(all[1][i], hi[i])), what: "spot", at: p });
  if (part && [0, 1, 2].every((i) => part[1][i] - part[0][i] <= WIDE)) { const g = Math.max(0.8, 3 + room); return clip(V((i) => part[0][i] - g), V((i) => part[1][i] + g)); }
  const g = Math.max(4, 12 + room); return clip(V((i) => p[i] - g), V((i) => p[i] + g));
}

/** that spot of the body, the piece that was tapped if the box cuts more than one off */
export function pieceOf(shape: Shape, s: Spot): Shape {
  let q = shape.intersect(box(s.lo, s.hi)) as Shape;
  const parts = q.solids();
  if (parts.length > 1) { const v = K.vertex(s.at), d = (x: Shape) => { try { return K.distance(v, x); } catch { return Infinity; } }; q = parts.map((x) => ({ x, d: d(x) })).sort((a, b) => a.d - b.d)[0].x; }
  if (!q.faces.length) throw new Error("There's nothing of the part there");
  return q;
}
/** the spot in this size (mm on the diameter; 0: as it is) */
export const sized = (shape: Shape, s: Spot, d: number): Shape => pieceOf(Math.abs(d) < 1e-9 || !s.round ? shape : pushRound(shape, s.round, ((s.round.internal ? -1 : 1) * d) / 2), s);
/** what's written in front of each size */
export const sizeLabel = (s: Spot, d: number): string => (s.what === "thread" ? (d ? `+${trimNum(d, 2).replace(/^0/, "")}` : "+0") : trimNum((s.dia ?? 0) + d, 2));

const down = (q: Shape, x: number, y: number): Shape => { const [lo] = bounds(q); return q.translate([x - lo[0], y - lo[1], -lo[2]]) as Shape; };
/**
 * Pieces side by side, each one's label on a thin strip in front of it: one strip for them all, or (`apart`, for what
 * something goes over: a post, a bolt) one each, to be taken apart. One piece alone just stands there.
 */
export function inARow(pieces: Shape[], labels: string[], apart = false): Shape {
  if (pieces.length === 1) return down(pieces[0], 0, 0);
  const T = 1.2, H = 4, gap = 3, strip = H + 4, made: Shape[] = [];
  let x = 0;
  pieces.forEach((q, i) => {
    const tag = textSolid({ text: labels[i], size: H, spacing: 0, lineHeight: 1.2, align: "center" }, 0.6 + 0.2), [lo, hi] = bounds(q), own = hi[0] - lo[0], w = Math.max(own, tag.width + 3);
    // (the strip runs half a millimetre in under the piece, so they're one)
    const front = box([x, 0, 0], [x + w + (apart || i === pieces.length - 1 ? 0 : gap), strip, T]);
    made.push([...tag.parts.map((p) => p.translate([x + w / 2, strip / 2 - 0.25, T - 0.2]) as Shape), down(q, x + (w - own) / 2, strip - 0.5)].reduce((a, b) => a.fuse(b) as Shape, front));
    x += w + gap;
  });
  return apart ? (K.compound(made) as Shape) : made.reduce((a, b) => a.fuse(b) as Shape);
}
/** the spot in each of these sizes, in a row */
export function trialPieces(shape: Shape, s: Spot, steps: number[]): { shape: Shape; labels: string[] } {
  const labels = steps.map((d) => sizeLabel(s, d));
  return { shape: inARow(steps.map((d) => sized(shape, s, d)), labels, !!s.round && !s.round.internal), labels: steps.length > 1 ? labels : [] };
}
