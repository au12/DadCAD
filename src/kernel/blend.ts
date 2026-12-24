// Rounding and bevelling edges, and looking at what came back before believing it.
//
// The kernel is asked for all of them at once first, which is quick and nearly always right. What it gives is looked
// at: every picked edge has to be gone, at the depth its size makes it, with the part otherwise the size it was (SMLib
// has said "done" and handed the part back untouched, when an edge was shorter than the size asked for). When it
// refuses or that look fails, they're taken in groups that touch: inside corners before outside ones, and a straight
// edge between two flat faces — one that runs straight on into an inside corner, say, where a round has nothing to end
// on — by cutting its corner off, or filling it in, as a solid of its own. Anything put together that way is compared
// with the part it came from all over, so a round that spread to an edge nobody picked is found out too.
import { isPatient } from "./geom/patience";
import { K, within, type Box3, type Edge, type Face, type Shape, type V2, type V3 } from "./geom";
import { wallAt, type Sides, type Wall } from "./ends";
import { hangsOver, overNarrow } from "./narrow";
import { taper } from "./taper";
import { about, creaseOf, crossingOf, edgeSides, endingAt, meetAt, turned, type Axis, type Meet, type Seen, type Side } from "./meets";
import { meshVolume, Skin } from "./verify";
import { add, cross, dot, len, norm, scale, sub } from "../core/vec";

export type BlendKind = "fillet" | "chamfer";

/** how far along the faces from the edge it reaches, for faces `phi` apart */
export const legOf = (kind: BlendKind, size: number, phi: number) => (kind === "chamfer" ? size : size / Math.tan(phi / 2));
/** how deep under the old edge the new face lies */
const depthOf = (kind: BlendKind, size: number, phi: number) => (kind === "chamfer" ? size * Math.cos(phi / 2) : size * (1 / Math.sin(phi / 2) - 1));

/** a small distance meant for sizes of half a millimetre and up, less for a smaller round or bevel (a tenth as big, a part is to come out the same) */
const small = (d: number, size: number) => d * Math.min(1, size / 0.5);

/** what the kernel has said no to, part by part: sets, halves of sets and the search for a size come back to the same question */
const refused = new WeakMap<Shape, Set<string>>();
const raw = (s: Shape, l: Edge[], kind: BlendKind, size: number): Shape | null => {
  const at = l.map((e) => s.edges.findIndex((x) => x.isSame(e))).sort((a, b) => a - b), key = at.length && at[0] >= 0 ? `${kind} ${size} ${isPatient()} ${at}` : "";
  if (key && refused.get(s)?.has(key)) return null;
  spend(s); let r: Shape | null = null; try { r = kind === "fillet" ? s.fillet(l, size) : s.chamfer(l, size); } catch { /* no */ } if (r && r !== s) return r;
  if (key) { const no = refused.get(s); if (no) no.add(key); else refused.set(s, new Set([key])); }
  return null;
};
/**
 * How far one set of rounds is taken: the faces of the part, once for every try of the kernel's and every corner cut off
 * by itself. A part of fifty faces gets every way there is; one of three hundred, where a try takes a quarter of a second,
 * a dozen or so before it's told no. Counted, not timed, so a phone gives up where a desktop does. `careful.most` is what
 * those that did come off have taken (under 800 for every edge, pair and full set of tests/everyday.ts at any size).
 * `careful.look`: hold what's put together to the part it was made from, all over. On hundreds of faces that's a second's
 * work each time: mesh import, which holds the finished part to the mesh anyway, goes without.
 */
export const careful = { worth: 4000, most: 0, look: true };
class Enough extends Error {}
const FEW = 6; let spent = 0, tries = 0;
// (a few tries whatever its size: two bevels on an import of 1,400 faces, each by itself and each two ways, are six)
/** (`k`: how much of a try it is. One piece cut off or put in is a third of a round of the kernel's) */
const spend = (s: Shape, k = 1) => { spent += k * s.faces.length; if (++tries > FEW && spent > careful.worth) throw new Enough(); };
const gap = (a: V3, b: V3) => len(sub(a, b));
const whole = (s: Shape) => !s.isNull && s.faces.length > 0 && (s.hasMaterial ? s.hasMaterial() : s.volume() > 1e-9);

/** A place on a picked edge, and how far the finished part's skin should be from it. */
const spotted = new WeakMap<Shape, Map<string, Spot | null>>();
interface Spot { p: V3; least: number; most: number; /** halfway from the edge to the round, and whether that should be in the part now */ half?: { p: V3; in: boolean }; /** near an end: the old edge's own direction there and its faces', none of which may still stand */ old?: { way: V3; n: V3[] } }
/**
 * Places to look at along the edges, away from what happens at corners: their middles, and the quarters of longer ones;
 * of a short one that meets another picked edge at one end only, the quarter towards the other end (what's put in or
 * taken off along that one can come closer to the middle than this one's own new face: two 4.5 mm bevels that meet on a
 * 12 mm boss were refused for it).
 */
function spotsOf(s: Shape, picked: Sides[], kind: BlendKind, size: number, /** those of a bigger lot that's being done */ all = picked): Spot[] {
  // (each place worked out once, however many tries it's asked about in)
  let known = spotted.get(s); if (!known) spotted.set(s, (known = new Map())); const once = (key: string, f: () => Spot | null): Spot | null => { let x = known!.get(key); if (x === undefined) known!.set(key, (x = f())); return x; };
  const out: Spot[] = [], few = picked.length > 12, put2 = (x: Spot | null) => { if (x) out.push(x); };
  for (const [i, { e, fs }] of picked.entries()) {
    const length = e.length, flat = fs.every((i) => s.faces[i].geomType === "PLANE");
    const [m0, m1] = [e.startPoint, e.endPoint].map((p) => endingAt(all, p).some((x) => x.e !== e));
    const mid = m0 !== m1 && gap(e.startPoint, e.endPoint) > 1e-5 && length > 2 * size ? (m0 ? 0.75 : 0.25) : 0.5;
    const id = `${kind} ${size} ${e.hashCode} ${fs}`, put = (x: Spot | null) => { if (x) out.push(x); };
    for (const t of few || length < 8 * size ? [mid] : [0.25, 0.5, 0.75]) put(once(`${id} ${t}`, () => {
      const p = e.pointAt(t), phi = Math.PI - Math.acos(Math.max(-1, Math.min(1, dot(norm(s.faces[fs[0]].normalAt(p)), norm(s.faces[fs[1]].normalAt(p))))));
      if (!(phi > 0.05 && phi < Math.PI - 0.05)) return null; // faces that run on smoothly: nothing to round
      const d = depthOf(kind, size, phi);
      // (beside a hub on an arm as wide as itself there's hardly any top: no deeper than up to the hub)
      let room = Infinity;
      if (flat) { const m = meetAt(s, e, fs, t), leg = legOf(kind, size, phi); for (const k of [m.a, m.b]) { let hi = leg, lo = 0; if (away(add(p, scale(k.into, leg)), s.faces[k.i]) < 1e-3) continue; for (let i = 0; i < 6; i++) { const w = (lo + hi) / 2; if (away(add(p, scale(k.into, w)), s.faces[k.i]) < 1e-3) lo = w; else hi = w; } room = Math.min(room, lo); } }
      // (nor further from the part's skin than anything else of it that was close by to begin with: a wall a hundredth of a millimetre thick behind an
      // inside corner had its round refused, whoever made it)
      const full = Math.min(d * (flat ? 0.6 : 0.35), 0.6 * room); let least = full; s.faces.forEach((f, i) => { if (fs.includes(i) || !(least > 0)) return; const b = f.bbox(); if ([0, 1, 2].every((k) => p[k] > b[0][k] - least && p[k] < b[1][k] + least)) least = Math.min(least, 0.9 * away(p, f)); });
      // (where that leaves little to go by, a place halfway to the round as well: gone from an outside edge, filled in at an inside corner)
      const m = least < 0.95 * full && flat && room > 1e9 ? meetAt(s, e, fs, t) : null, half = m ? { p: add(p, scale(norm(add(m.a.n, m.b.n)), (m.angle > Math.PI ? 0.5 : -0.5) * d)), in: m.angle > Math.PI } : undefined;
      return { p, least, most: flat && length > 5 * legOf(kind, size, phi) ? d * 1.6 + 1e-3 : Infinity, ...(half ? { half } : {}) };
    }));
    // (and all of its width: where two rounds across a narrow face take more than the face between them, each would cut the other short.
    // Straight edges between flat faces, far enough from what happens at their ends)
    if (!few && flat && e.geomType === "LINE") for (const j of [0, 1]) put(once(`${id} width ${j}`, () => {
      const m = meetAt(s, e, fs), leg = legOf(kind, size, m.angle > Math.PI ? 2 * Math.PI - m.angle : m.angle), k = j ? m.b : m.a, p = add(m.p, scale(k.into, leg)); if (!(length > 2.2 * leg) || away(p, s.faces[k.i]) > 1e-4) return null;
      return { p, least: 0, most: 0.01 * leg + 1e-3 };
    }));
    // (and right up to its ends: two bevels that met beside an older one left the last quarter of a millimetre of an edge standing)
    if (length > 0.5 * size) for (const l of few ? [0.08 * size] : [0.08 * size, 0.22 * size]) for (const t of [l / length, 1 - l / length]) put(once(`${id} end ${t}`, () => {
      const p = e.pointAt(t), n = fs.map((i) => norm(s.faces[i].normalAt(p))); return Math.acos(Math.max(-1, Math.min(1, dot(n[0], n[1])))) > 0.2 ? { p, least: 0, most: Infinity, old: { way: norm(e.tangentAt(t)), n } } : null;
    }));
  }
  // (and the corner where two that are filled in meet round an outside edge nobody picked: filled in as well, not a notch between the two)
  // (and it depends on what else is picked there: never remembered for a lot that has that edge in it)
  if (!few) for (const { v, of } of cornersOf(picked)) if (of.length === 2 && !all.some((x) => !of.includes(x) && [x.e.startPoint, x.e.endPoint].some((q) => gap(q, v) < 1e-5))) put2(once(`${kind} ${size} corner ${of.map((x) => x.e.hashCode)} ${of.map((x) => x.fs)}`, () => {
    if (of.some((x) => meetAt(s, x.e, x.fs).angle < Math.PI)) return null; const there = endingAt(realOf(edgeSides(s)), v), y = there.length === 3 ? there.find((x) => !of.some((o) => o.e.isSame(x.e))) : undefined; if (!y || meetAt(s, y.e, y.fs).angle > Math.PI - 0.05) return null;
    let least = Infinity; for (const x of of) { const phi = Math.PI - Math.acos(Math.max(-1, Math.min(1, dot(norm(s.faces[x.fs[0]].normalAt(v)), norm(s.faces[x.fs[1]].normalAt(v)))))); if (!(phi > 0.05 && phi < Math.PI - 0.05)) return null; least = Math.min(least, 0.6 * depthOf(kind, size, phi)); }
    const own = new Set(there.flatMap((x) => x.fs)); s.faces.forEach((f, i) => { if (own.has(i)) return; const b = f.bbox(); if ([0, 1, 2].every((k) => v[k] > b[0][k] - least && v[k] < b[1][k] + least)) least = Math.min(least, 0.9 * away(v, f)); }); return { p: v, least, most: Infinity };
  }));
  return out;
}
const atDepth = (r: Shape, spots: Spot[]) => spots.every(({ p, least, most, old, half }) => { const v = K.vertex(p); try { const d = K.distance(v, r); return d >= least && d <= most && !(old && d < 1e-4 && standing(r, p, old)) && (!half || (r.contains?.(half.p) ?? half.in) === half.in); } catch (e: any) { return true; } finally { v.delete(); } });
/** does an edge run through `p` the way an old one did, between faces that lie as its own two did? */
function standing(r: Shape, p: V3, old: { way: V3; n: V3[] }): boolean {
  let sides: ReturnType<typeof edgeSides> | null = null;
  for (const x of r.edges) {
    if (x.degenerated) continue; const b = x.bbox(), slack = 2e-4 + (x.geomType === "LINE" ? 0 : 0.05 * x.length); if ([0, 1, 2].some((k) => p[k] < b[0][k] - slack || p[k] > b[1][k] + slack)) continue;
    // (the place on it nearest to p)
    let t = 0, step = 0.25, best = Infinity; for (let i = 0; i <= 16; i++) { const d = gap(x.pointAt(i / 16), p); if (d < best) { best = d; t = i / 16; } }
    for (step = 1 / 32; step > 1e-6 && best > 5e-5; step /= 2) for (const u of [t - step, t + step]) if (u >= 0 && u <= 1) { const d = gap(x.pointAt(u), p); if (d < best) { best = d; t = u; } }
    if (best > 2e-4 || Math.abs(dot(norm(x.tangentAt(t)), old.way)) < 1 - 1e-4) continue;
    const fs = (sides ??= edgeSides(r)).find((y) => y.e.isSame(x))?.fs ?? []; if (fs.length !== 2) continue; const n = fs.map((i) => norm(r.faces[i].normalAt(p)));
    // (or both the other way about: the corner left standing had its faces turned inside out)
    for (const k of [1, -1]) for (const [a, b] of [[0, 1], [1, 0]]) if (k * dot(n[a], old.n[0]) > 1 - 1e-4 && k * dot(n[b], old.n[1]) > 1 - 1e-4) return true;
  }
  return false;
}
/** no bigger than it was, in as many pieces */
export function sameExtent(s: Shape, r: Shape): boolean {
  if (r.solids().length !== s.solids().length) return false;
  const within = (a: Box3, b: Box3) => { const slack = 0.02 + 2e-3 * gap(a[0], a[1]); return [0, 1, 2].every((k) => b[0][k] > a[0][k] - slack && b[1][k] < a[1][k] + slack); };
  // (the quick boxes can be loose round curves: the exact ones have the last word)
  return within(s.bbox(), r.bbox()) || within(s.exactBbox(), r.exactBbox());
}

/** past this many faces (and on a part with a thread), only the ones a round or bevel changed are weighed (on a 928-face import weighing
 *  it all took 4 s, the round 0.4) */
const LOTS = 150;
/** the faces of `r` that `s` hasn't got: with another outline, or on another kind of surface */
function changed(s: Shape, r: Shape): Face[] {
  const at = (p: V3) => p.map((x) => Math.round(x * 1e4)).join(), key = (f: Face) => f.geomType + "|" + f.edges.filter((e) => !e.degenerated).map((e) => [at(e.startPoint), at(e.endPoint)].sort().join("~") + "~" + at(e.pointAt(0.5))).sort().join("|");
  const had = new Set(s.faces.map(key));
  return r.faces.filter((f) => !had.has(key(f)));
}
/** do the kernel and its own triangles make a sheet's faces the same size? (`tol`: how far the triangles may cut across a curve) */
function agree(sheet: Shape, tol: number): boolean {
  try {
    const m = sheet.displayMesh({ tolerance: tol, angularTolerance: 0.2 }), V = m.vertices, F = m.triangles, a = sheet.area(), round = sheet.edges.reduce((l, e) => l + (e.degenerated ? 0 : e.length), 0);
    let area = 0;
    for (let t = 0; t < F.length; t += 3) { const [p, q, w] = [F[t], F[t + 1], F[t + 2]].map((i): V3 => [V[3 * i], V[3 * i + 1], V[3 * i + 2]]); area += len(cross(sub(q, p), sub(w, p))) / 2; }
    return Math.abs(a - area) <= 0.01 * a + tol * round;
  } finally { sheet.delete(); }
}

/** the corners some edges share, and which of them come to each */
function cornersOf(xs: Sides[]): { v: V3; of: Sides[] }[] {
  const out: { v: V3; of: Sides[] }[] = [];
  for (const x of xs) for (const v of [x.e.startPoint, x.e.endPoint]) { const c = out.find((y) => gap(y.v, v) < 1e-4); if (!c) out.push({ v, of: [x] }); else if (!c.of.includes(x)) c.of.push(x); }
  return out;
}
/**
 * Is there no step left, a flat face level with none of the part's but parallel to one beside a rounded edge? Where a corner is made of an edge that
 * stands out and one that doesn't, what's cut off along the one went into what was put in along the other, and left the tool's own flat sides in it, a
 * fifth of a millimetre off the wall. (A round that stops square, where its edge does, leaves a flat end: that isn't one; nor is a bevel's own flat,
 * which on a part with sides at 45° lies parallel to one of them.) `line`: the edges, and those they carry on into.
 */
function noSteps(s: Shape, r: Shape, line: Sides[], kind: BlendKind, size: number): boolean {
  // (along a line that bends in space a bevel is in short flat pieces of its own)
  if (!careful.look || line.some((x) => x.e.geomType !== "LINE" && x.e.geomType !== "CIRCLE")) return true;
  // (by the plane itself: an imported face's corners can lie a little off it, and a face hardly there has no middle the kernel can work out)
  const plane = (f: Face) => { const n = norm(f.normalAt()), q = f.surface(); return { n, at: dot(n, q.type === "PLANE" ? q.origin : f.center) }; }, had = s.faces.filter((f) => f.geomType === "PLANE").map(plane), along = (a: V3, b: V3) => Math.abs(dot(a, b)) > 1 - 1e-8;
  const added = r.faces.filter((f) => f.geomType === "PLANE").map(plane).filter((p) => !had.some((q) => along(p.n, q.n) && Math.abs(p.at * Math.sign(dot(p.n, q.n)) - q.at) < 1e-4)); if (!added.length) return true;
  const beside = [...new Set(line.flatMap((x) => x.fs))].filter((i) => s.faces[i].geomType === "PLANE").map((i) => norm(s.faces[i].normalAt()));
  const bevels = kind === "chamfer" ? line.filter((x) => x.fs.every((i) => s.faces[i].geomType === "PLANE")).map((x) => { const m = add(norm(s.faces[x.fs[0]].normalAt()), norm(s.faces[x.fs[1]].normalAt())), l = len(m); return { n: scale(m, 1 / l), v: x.e.startPoint, deep: size * Math.sqrt(Math.max(0, 1 - (l * l) / 4)) }; }) : [];
  // (and the facet where three of them meet, through the places where their lines cross on each of the three faces)
  if (kind === "chamfer") for (const { v, of } of cornersOf(line)) {
    const fs = [...new Set(of.flatMap((x) => x.fs))]; if (of.length !== 3 || fs.length !== 3 || !of.every((x) => x.e.geomType === "LINE")) continue;
    const on = fs.map((i) => { const [a, b] = of.filter((x) => x.fs.includes(i)).map((x) => norm(sub(gap(x.e.startPoint, v) < gap(x.e.endPoint, v) ? x.e.endPoint : x.e.startPoint, v))); return a && b ? add(v, scale(add(a, b), size / Math.max(1e-6, len(cross(a, b))))) : v; });
    const m = cross(sub(on[1], on[0]), sub(on[2], on[0])), l = len(m); if (l > 1e-9) bevels.push({ n: scale(m, 1 / l), v: on[0], deep: 0 });
  }
  const steps = added.filter((p) => beside.some((n) => along(p.n, n)) && !bevels.some((b) => along(p.n, b.n) && Math.abs(Math.abs(dot(p.n, b.v) - p.at) - b.deep) < 1e-3 * (1 + size))); if (!steps.length) return true;
  const ends = line.flatMap(({ e }) => [0, 1].map((t) => ({ v: t ? e.endPoint : e.startPoint, d: norm(e.tangentAt(t)) })));
  return steps.every((p) => ends.some((x) => along(p.n, x.d) && Math.abs(dot(p.n, x.v) - p.at) < 1e-4));
}
/** how far from the edges it's anything goes */
export function reachOf(s: Shape, xs: Sides[], kind: BlendKind, size: number): number {
  const phis = xs.map((x) => { const p = x.e.pointAt(0.5); return Math.PI - Math.acos(Math.max(-1, Math.min(1, dot(norm(s.faces[x.fs[0]].normalAt(p)), norm(s.faces[x.fs[1]].normalAt(p)))))); });
  return 2.3 * Math.max(size, ...phis.map((f) => legOf(kind, size, Math.max(0.2, f)))) + small(0.05, size);
}
/**
 * Is a face gone, or another shape, that the rounding doesn't come near? (The end of a rod lying over a plate's edge went with the round
 * beside it until v0.28: 386 mm³ less, all of it sound.) Then the two are compared all over.
 */
function strayed(s: Shape, r: Shape, picked: Sides[], reach: number): boolean {
  if (!careful.look) return false;
  const gone = changed(r, s); if (!gone.length) return false;
  const line = runningOn(s, picked.map((x) => x.e)), at = line.flatMap((e) => { const n = Math.max(2, Math.min(40, Math.ceil(e.length / reach) + 1)); return Array.from({ length: n }, (_, i) => e.pointAt(i / (n - 1))); });
  const mine = new Set(picked.flatMap((x) => x.fs)), beside = (f: Face) => f.edges.some((e) => !e.degenerated && [0, 0.5, 1].some((t) => { const p = e.pointAt(t); return at.some((q) => gap(p, q) < 1.6 * reach); }));
  return gone.some((f) => !beside(f) && ![...mine].some((i) => s.faces[i].isSame(f)) && at.every((p) => away(p, f) > reach));
}

/**
 * Places along the edges next to those being done that nobody picked, clear of what comes off or goes in along the others: they have to stay as they are. (Four sides of a
 * hexagon's top, and the upright edges between, rounded 2 mm: once the upright ones were round the rest ran on smoothly along the two sides nobody picked, 15 mm³ of them,
 * and the look at the rest of the part only starts further off than those are long.)
 */
function besides(s: Shape, line: Sides[], sides: Sides[], kind: BlendKind, size: number): { p: V3; near: number }[] {
  const real = realOf(sides), mine = new Set(line), seen = new Set<Sides>(), out: { p: V3; near: number }[] = [], legs = line.map((x) => { const a = meetAt(s, x.e, x.fs).angle, b = x.e.bbox(); return { x, b, leg: legOf(kind, size, a > Math.PI ? 2 * Math.PI - a : a) }; });
  for (const { v } of cornersOf(line)) for (const y of endingAt(real, v)) {
    if (mine.has(y) || seen.has(y) || seen.size > 200) continue; seen.add(y); const at = [y.e.startPoint, y.e.endPoint];
    // (where the two run on from one another nearly straight, what's cut off along the one goes on further along the other)
    const k = legs.map(({ x }) => { let c = 0; for (const j of [0, 1]) for (const i of [0, 1]) if (gap(i ? x.e.endPoint : x.e.startPoint, at[j]) < 1e-5) c = Math.min(c, dot(wayOutOf(x.e, i), wayOutOf(y.e, j))); return 1 / Math.max(0.25, Math.sqrt(1 - c * c)); });
    for (const t of [0.5, 0.25, 0.75]) {
      const p = y.e.pointAt(t); if (legs.some(({ x, b, leg }, i) => { const far = 1.15 * k[i] * leg + small(0.02, size); return [0, 1, 2].every((q) => p[q] > b[0][q] - far && p[q] < b[1][q] + far) && away(p, x.e) < far; })) continue;
      out.push({ p, near: 2e-4 + 3 * away(p, s) });
    }
  }
  return out;
}

/**
 * Did every face come out that should have? One for each edge, one for each corner where three or more come off, and
 * those the part had. There can be fewer (two that run on into one another are one, and a flat face can be used up), so
 * then the part is weighed both ways: by the kernel, and by its triangles, which a face covering the wrong part of its
 * surface puts apart. (Until v0.28 a T with every edge rounded to nearly half its thickness came out up to 3% light, all
 * its edges gone, no bigger than it was, and sound as far as the kernel knew.) A part that didn't add up to begin with —
 * an import with a face a little off its own edges — is held to being no further out than it was.
 */
function addsUp(s: Shape, r: Shape, picked: Sides[]): boolean {
  const at = new Map<string, number>(), key = (p: V3) => p.map((x) => Math.round(x * 1e4)).join(",");
  for (const { e } of picked) for (const p of [e.startPoint, e.endPoint]) at.set(key(p), (at.get(key(p)) ?? 0) + 1);
  if (!careful.look || r.faces.length >= s.faces.length + picked.length + [...at.values()].filter((n) => n > 2).length) return true;
  const tol = 0.005, some = heavy(r) && r.sheet ? changed(s, r) : [];
  if (some.length) { let part: Shape | null = null; try { part = r.sheet!(some); } catch { /* (then the whole of it) */ } if (part) return agree(part, tol); }
  const v = r.volume(), out = (x: Shape, v: number) => v - meshVolume(x.displayMesh({ tolerance: tol, angularTolerance: 0.2 }));
  const most = 0.7 * tol * r.area() + 1e-5 * v, now = out(r, v);
  return Math.abs(now) <= most || Math.abs(now - out(s, s.volume())) <= most;
}

/**
 * Is the part the same everywhere but near the rounded edges? Points on each skin, looked for on the other, and every
 * other edge still where it was (one more edge rounded than was picked is easily missed by points spread at random).
 * `edges` take in what runs on straight from them, where a round is meant to spread.
 */
export function sameElsewhere(s: Shape, r: Shape, edges: Edge[], reach: number, size: number): boolean {
  const tol = Math.max(0.005, Math.min(0.05, size * 0.05)), o = { tolerance: tol, angularTolerance: 0.2 };
  // (what's the same face on both is the same skin: on a part with a thread or hundreds of faces only the others are compared. A round
  // refused on a small plate with an M6 hole took 53 s, nearly all of it meshing the thread again for each try)
  const some = heavy(s) && s.sheet && r.sheet ? [changed(r, s), changed(s, r)] : null;
  if (some && !some[0].length && !some[1].length) return true;
  const made: Shape[] = [], only = (x: Shape, l: Face[]): Shape => { if (!l.length) return x; const p = x.sheet!(l); made.push(p); return p; };
  try { return some && some[0].length && some[1].length ? sameSkin(only(s, some[0]), only(r, some[1]), edges, reach, tol, o) : sameSkin(s, r, edges, reach, tol, o); } finally { for (const x of made) x.delete(); }
}
/** a part that takes long to mesh: hundreds of faces, or a thread's flank or another freeform face */
const heavies = new WeakMap<Shape, boolean>();
const heavy = (s: Shape): boolean => { let h = heavies.get(s); if (h === undefined) heavies.set(s, (h = s.faces.length > LOTS || s.faces.some((f) => f.geomType === "BSPLINE_SURFACE"))); return h; };
function sameSkin(s: Shape, r: Shape, edges: Edge[], reach: number, tol: number, o: { tolerance: number; angularTolerance: number }): boolean {
  const was = new Skin(s.displayMesh(o)), now = new Skin(r.displayMesh(o));
  const line = edges.flatMap((e) => { const n = Math.max(2, Math.min(60, Math.ceil(e.length / Math.max(0.5, reach / 2)) + 1)), step = e.length / (n - 1); return Array.from({ length: n }, (_, i) => ({ p: e.pointAt(i / (n - 1)), step })); });
  const near = (p: V3) => line.some((l) => gap(l.p, p) < reach + l.step / 2 + 2 * tol);
  const slack = 4 * tol; let looked = 0, wrong = 0;
  // (and the other way round: a round of an earlier step gone sharp again is an edge that wasn't there, and hardly shows
  // between points spread at random)
  for (const [on, other] of [[s, now], [r, was]] as [Shape, Skin][]) for (const e of on.edges) {
    if (e.degenerated || (on === s && edges.some((x) => x.isSame(e)))) continue; const n = Math.max(1, Math.min(12, Math.round(e.length / reach)));
    for (let i = 0; i < n; i++) { const p = e.pointAt((i + 0.5) / n); if (!near(p) && other.nearest(...p, slack * 4).d > slack) return false; }
  }
  for (const [from, to] of [[was, now], [now, was]]) for (const { p } of from.spread(260)) { if (near(p)) continue; looked++; if (to.nearest(...p, slack * 4).d > slack) wrong++; }
  return wrong <= Math.max(1, looked * 0.006);
}
/** the edges with those that run on straight from their ends (where a round may spread) */
function runningOn(s: Shape, picked: Edge[]): Edge[] {
  const key = (p: V3) => p.map((x) => Math.round(x * 1e4)).join(","), at = new Map<string, Edge[]>();
  for (const e of s.edges) { if (e.degenerated) continue; const a = key(e.startPoint), b = key(e.endPoint); for (const k of a === b ? [a] : [a, b]) { const l = at.get(k); if (l) l.push(e); else at.set(k, [e]); } }
  const out = [...picked], todo = [...picked];
  while (todo.length && out.length < 400) {
    const e = todo.pop()!;
    for (const t of [0, 1]) for (const o of at.get(key(t ? e.endPoint : e.startPoint)) ?? []) {
      if (out.some((x) => x.isSame(o))) continue;
      // (on the way the first one was going: one that turns straight back, as a rib's edge and the corner beside it do where the rib
      // comes level with the wall, isn't the same line)
      const from = t ? e.endPoint : e.startPoint, way = norm(e.tangentAt(t)).map((x) => (t ? x : -x)) as V3;
      if ([0, 1].some((u) => gap(u ? o.endPoint : o.startPoint, from) < 1e-3 && dot(way, norm(o.tangentAt(u))) * (u ? -1 : 1) > 0.9999)) { out.push(o); todo.push(o); }
    }
  }
  return out;
}

/**
 * Those of `edges` with an angle to round: not where the faces either side run on into one another (within 3°: rounds
 * that meet at a corner are joined by a patch that's only nearly level with them).
 */
export function notSmooth(s: Shape, edges: Edge[]): Edge[] {
  const sides = edgeSides(s);
  return edges.filter((e) => { const x = sides.find((y) => y.e.isSame(e)); if (!x || x.fs.length !== 2 || x.fs[0] === x.fs[1]) return true; const p = e.pointAt(0.5); return dot(norm(s.faces[x.fs[0]].normalAt(p)), norm(s.faces[x.fs[1]].normalAt(p))) < Math.cos(0.05); });
}

/** What's left of an edge on a part some of whose other edges have been rounded since. */
export function again(cur: Shape, e: Edge): Edge[] {
  // (an edge's box takes in more than the edge where it's bent, and not the same for a piece of it: only a quick look)
  const b = e.bbox(), slack = 1e-3 + (e.geomType === "LINE" ? 0 : 0.6 * e.length), out: Edge[] = [];
  for (const x of cur.edges) {
    if (x.degenerated || x.geomType !== e.geomType || x.length > e.length + 1e-3) continue; const c = x.bbox();
    if ([0, 1, 2].some((k) => c[0][k] < b[0][k] - slack || c[1][k] > b[1][k] + slack)) continue;
    if ([0.2, 0.5, 0.8].every((t) => { const v = K.vertex(x.pointAt(t)); try { return K.distance(v, e) < 1e-4; } catch { return false; } finally { v.delete(); } })) out.push(x);
  }
  return out;
}

// ---------------------------------------------------------------- the corner itself, cut off or filled in
/** the edges an edge runs on into smoothly, faces and all (a rounded corner's top edge between two straight ones) */
function outlineOf(s: Shape, xs: Sides[], sides: Sides[]): Sides[] {
  const two = realOf(sides), out = [...xs], todo = [...xs], have = new Set(xs);
  while (todo.length && out.length < 300) {
    const x = todo.pop()!;
    for (const t of [0, 1]) {
      const v = t ? x.e.endPoint : x.e.startPoint, there = endingAt(two, v).filter((y) => y !== x), next = there.filter((y) => !have.has(y) && carriesOn(s, x, t, y, v));
      // (where something else leaves in the same line — the foot of a hub just as wide as the bar it stands on — it ends there)
      const way = norm(x.e.tangentAt(t)), fork = there.filter((y) => Math.abs(dot(way, norm(y.e.tangentAt(gap(y.e.startPoint, v) < 1e-5 ? 0 : 1)))) > 1 - 4e-5).length > 1;
      if (next.length === 1 && !fork) { out.push(next[0]); have.add(next[0]); todo.push(next[0]); }
    }
  }
  return out;
}
/** does `y` go on from `x`'s end `t` in line with it, its faces those of `x` carried on, and the same kind of edge? */
function carriesOn(s: Shape, x: Sides, t: number, y: Sides, v: V3): boolean {
  const u = gap(y.e.startPoint, v) < 1e-5 ? 0 : 1; if (Math.abs(dot(norm(x.e.tangentAt(t)), norm(y.e.tangentAt(u)))) < 1 - 4e-5) return false;
  const a = meetAt(s, x.e, x.fs, t ? 0.99 : 0.01), b = meetAt(s, y.e, y.fs, u ? 0.99 : 0.01); if (Math.abs(a.angle - b.angle) > 0.05) return false;
  const [n1, n2] = x.fs.map((i) => norm(s.faces[i].normalAt(v))), [m1, m2] = y.fs.map((i) => norm(s.faces[i].normalAt(v))), same = (p: V3, q: V3) => dot(p, q) > 1 - 4e-4;
  return (same(n1, m1) && same(n2, m2)) || (same(n1, m2) && same(n2, m1));
}
/** does a line of edges go round a corner that stands out, tighter than the size? */
const tightCorners = (s: Shape, line: Sides[], size: number) => line.some((x) => { const c = x.e.circle(); if (!c || c.radius > size - 1e-3 || gap(x.e.startPoint, x.e.endPoint) < 1e-6) return false; const m = meetAt(s, x.e, x.fs), u = norm(sub(m.p, c.center)); return [m.a, m.b].some((k) => dot(k.into, u) < -0.9); });
/**
 * Round a corner exactly as big as itself a round comes to a ball (a bevel to the tip of a cone), the same all the way in from the old edge as it is along
 * the straight ones either side. A place halfway round each such corner: without the ball, where the rounds either side and the corner's own only run into
 * one another, the skin's a quarter nearer there than it should be.
 */
function ballsOf(s: Shape, line: Sides[], kind: BlendKind, size: number): Spot[] {
  let known = spotted.get(s); if (!known) spotted.set(s, (known = new Map())); const out: Spot[] = [];
  for (const x of line) {
    if (x.e.geomType !== "CIRCLE") continue; const key = `ball ${kind} ${size} ${x.e.hashCode} ${x.fs}`; let b = known.get(key);
    if (b === undefined) {
      b = null; const c = x.e.circle();
      if (c && Math.abs(c.radius - size) < 1e-3 && gap(x.e.startPoint, x.e.endPoint) > 0.1 * size) {
        const m = meetAt(s, x.e, x.fs), u = norm(sub(m.p, c.center)), d = depthOf(kind, size, m.angle > Math.PI ? 2 * Math.PI - m.angle : m.angle);
        if ([m.a, m.b].some((k) => dot(k.into, u) < -0.99) && [m.a, m.b].some((k) => Math.abs(dot(k.into, u)) < 0.01)) {
          let least = 0.9 * d; s.faces.forEach((f, i) => { if (x.fs.includes(i)) return; const w = f.bbox(); if ([0, 1, 2].every((k) => m.p[k] > w[0][k] - least && m.p[k] < w[1][k] + least)) least = Math.min(least, 0.9 * away(m.p, f)); }); b = { p: m.p, least, most: Infinity };
        }
      }
      known.set(key, b);
    }
    if (b) out.push(b);
  }
  return out;
}
/**
 * No scraps: faces next to nothing beside the round's size, that weren't there before. Where three bevels met in the corner a rib's sloping top makes with a
 * round boss, the kernel's own answer passed for right with a pit in it, and scraps down to a thousandth of the bevel's square: taken only if no other way does better.
 */
const clean = (s: Shape, r: Shape, size: number): boolean => changed(s, r).every((f) => f.area() > 0.02 * size * size);
/** edges done as one, and the two ends of them all */
interface RunEnd { x: Sides; v: V3; out: V3 }
interface Run { q: Even; qs: Even[]; ends: [RunEnd, RunEnd]; L: number; closed: boolean }
/** an outline across an edge: places, and the middle of the arc that ends there */
type Across = { p: V3; mid?: V3 }[];
const away = (p: V3, s: Shape | Face | Edge): number => { const v = K.vertex(p); try { return K.distance(v, s); } finally { v.delete(); } };
/** an edge the same all along: a straight one between flat faces, or a circle whose faces go round its own axis (flat, cylinder, cone) */
interface Even { x: Sides; m: Meet; /** null: straight */ turn: { c: V3; axis: V3; r: number } | null; phi: number; inside: boolean; A: V3; B: V3; /** flat faces that don't reach that far all along it */ short: Side[]; /** a straight one with a round side or two */ bent?: Bent }
/** the round along a straight edge with a round side or two, seen end on: its middle, and a place on it halfway (steps from the edge, as `A` and `B` are) */
interface Bent { t: V3; side: [Seen, Seen]; /** its middle (a bevel has none, nor a middle of its arc) */ Q?: V3; mid?: V3 }
/** a place on (or `h` out from) one of its sides, `f` of the way from the edge to where the round starts */
const onSide = (q: Even, j: 0 | 1, f: number, h = 0): V3 => {
  const to = j ? q.B : q.A, k = q.bent?.side[j]; if (!q.bent || !k?.c) return add(scale(to, f), scale(j ? q.m.b.n : q.m.a.n, h));
  const c = sub(k.c, q.m.p), a = scale(c, -1), b = sub(to, c), x = norm(a), y = cross(q.bent.t, x), w = f * Math.atan2(dot(b, y), dot(b, x)), r = k.r + (k.hole ? -h : h); return add(c, add(scale(x, r * Math.cos(w)), scale(y, r * Math.sin(w))));
};
/** such a round: as far from both sides as it's big. null: none that touches both on the way out from the edge */
function bentOf(s: Shape, x: Sides, m: Meet, size: number, inside: boolean): (Bent & { A: V3; B: V3 }) | null {
  const w = creaseOf(s.faces[x.fs[0]], s.faces[x.fs[1]], m.p, norm(x.e.tangentAt(0.5))); if (!w) return null; const k = inside ? size : -size; let best: (Bent & { A: V3; B: V3 }) | null = null, far = Infinity;
  for (const at of crossingOf(w.a, w.b, w.p, w.t, k)) {
    const foot = (q: Seen): V3 => sub(q.c ? add(q.c, scale(norm(sub(at, q.c)), q.r)) : sub(at, scale(q.n, k)), w.p), A = foot(w.a), B = foot(w.b); if (dot(A, m.a.into) < 1e-9 || dot(B, m.b.into) < 1e-9 || len(A) + len(B) > far) continue;
    const Q = sub(at, w.p); if ([A, B].some((c) => Math.abs(gap(c, Q) - size) > 1e-6 * size + 1e-9)) continue; far = len(A) + len(B); best = { t: w.t, side: [w.a, w.b], Q, mid: add(Q, scale(norm(add(sub(A, Q), sub(B, Q))), size)), A, B };
  }
  return best;
}
/** …and such a bevel: as far from the edge along both sides, in a straight line */
function bentBevel(s: Shape, x: Sides, m: Meet, size: number): (Bent & { A: V3; B: V3 }) | null {
  const w = creaseOf(s.faces[x.fs[0]], s.faces[x.fs[1]], m.p, norm(x.e.tangentAt(0.5))); if (!w) return null;
  const foot = (q: Seen, into: V3): V3 | null => { if (!q.c) return scale(into, size); if (size > 1.9 * q.r) return null; const u = scale(sub(w.p, q.c), 1 / q.r), g = 2 * Math.asin(size / (2 * q.r)); return sub(add(q.c, scale(add(scale(u, Math.cos(g)), scale(into, Math.sin(g))), q.r)), w.p); }, A = foot(w.a, m.a.into), B = foot(w.b, m.b.into);
  return A && B && { t: w.t, side: [w.a, w.b], A, B };
}
function evenEdge(s: Shape, x: Sides, kind: BlendKind, size: number, behind?: (p: V3) => boolean): Even | null {
  const { e, fs } = x, types = fs.map((i) => s.faces[i].geomType), m = meetAt(s, e, fs), phi = Math.acos(Math.max(-1, Math.min(1, dot(m.a.into, m.b.into))));
  if (!(phi > 0.15 && phi < Math.PI - 0.1)) return null;
  const inside = m.angle > Math.PI, leg = legOf(kind, size, phi); let A = scale(m.a.into, leg), B = scale(m.b.into, leg), turn: Even["turn"] = null, bent: Bent | undefined;
  if (e.geomType === "LINE") { if (types.some((t) => t !== "PLANE")) { const b = kind === "fillet" ? bentOf(s, x, m, size, inside) : bentBevel(s, x, m, size); if (!b) return null; ({ A, B } = b); bent = b; } }
  else {
    const c = e.circle(); if (!c || types.some((t) => t !== "PLANE" && t !== "CYLINDRE" && t !== "CONE")) return null;
    turn = { c: c.center, axis: norm(c.axis), r: c.radius };
    // the same across it wherever it's looked at?
    const across = (q: Meet) => { const u = norm(sub(q.p, turn!.c)); return [q.a, q.b].flatMap((k) => [dot(k.n, u), dot(k.n, turn!.axis)]); }, here = across(m);
    for (const t of [0.17, 0.83]) if (across(meetAt(s, e, fs, t)).some((q, i) => Math.abs(q - here[i]) > 1e-4)) return null;
  }
  // the faces have to reach that far, along a good part of it (a round on a hole near a side runs off that side; what's put
  // in is looked at on the finished piece). Where a flat one doesn't, what's cut off is only what lies under it: an arm's
  // top runs out to nothing where its side meets the hub it stands on at a tangent, and the hub isn't to be cut into
  const short: Side[] = [];
  for (const i of [0, 1]) {
    let on = 0; for (let k = 0; k < 15; k++) { const q = k === 7 ? m : meetAt(s, e, fs, (k + 0.5) / 15); const p = add(q.p, bent ? (i ? B : A) : scale(i ? q.b.into : q.a.into, leg)); if (away(p, s.faces[i ? q.b.i : q.a.i]) < 1e-3 || behind?.(p)) on++; }
    const flat = !inside && s.faces[fs[i]].geomType === "PLANE"; if (on < 5 && !flat) return null; if (flat && on < 15) short.push(i ? m.b : m.a);
  }
  return { x, m, turn, phi, inside, A, B, short, ...(bent ? { bent } : {}) };
}
/** a point `off` from the old edge (as `A` and `B` lie from it in its middle), `d` past one of its ends along its own line or circle */
const carried = ({ m, turn }: Even) => (v: V3, out: V3, off: V3, d: number): V3 => {
  // (from where the two faces meet, which an imported edge's own end can be a hair off)
  if (!turn) return add(add(m.p, off), scale(out, dot(sub(v, m.p), out) + d));
  const w = d / turn.r, u = norm(sub(v, turn.c)), h = dot(sub(v, turn.c), turn.axis), rad = turn.r + dot(off, norm(sub(m.p, turn.c))), up = h + dot(off, turn.axis); return add(add(turn.c, scale(turn.axis, up)), scale(add(scale(u, Math.cos(w)), scale(out, Math.sin(w))), rad));
};
/** the way out of an edge at its start (0) or end (1); a straight one's along where its two faces meet */
const wayOut = (e: Edge, j: number, q?: { m: Meet; turn: unknown } | null): V3 => { const o = wayOutOf(e, j); if (!q || q.turn) return o; const x = cross(q.m.a.n, q.m.b.n), k = dot(x, o) < 0 ? -1 : 1; return len(x) > 0.05 ? scale(norm(x), k) : o; };
const wayOutOf = (e: Edge, j: number): V3 => (j ? scale(norm(e.tangentAt(1)), dot(e.tangentAt(1), sub(e.endPoint, e.pointAt(0.98))) < 0 ? -1 : 1) : scale(norm(e.tangentAt(0)), dot(e.tangentAt(0), sub(e.pointAt(0.02), e.startPoint)) < 0 ? 1 : -1));
/** an end of a rounded edge that comes up against more than the kernel ends one on (ends.ts) */
interface Stop { x: Sides; q: Even | null; v: V3; out: V3; /** null: more than can be made out */ wall: Wall | null; /** the edges being rounded */ line: Sides[]; /** the picked ones that run into this end */ of?: Sides[] }
/** how far from its corner a round's end is looked at */
const endReach = (leg: number) => 2.5 * leg + small(0.05, leg);
const reals = new WeakMap<Sides[], Sides[]>();
/** a part's edges with two different faces: neither seams nor those shrunk to a point */
const realOf = (sides: Sides[]): Sides[] => { let l = reals.get(sides); if (!l) reals.set(sides, (l = sides.filter((y) => !y.e.degenerated && y.fs.length === 2 && y.fs[0] !== y.fs[1]))); return l; };
function stopsOf(s: Shape, picked: Sides[], sides: Sides[], kind: BlendKind, size: number): Stop[] {
  const real = realOf(sides), out: Stop[] = [], line = outlineOf(s, picked, sides);
  for (const x of line) for (const j of [0, 1]) {
    const v = j ? x.e.endPoint : x.e.startPoint; if (gap(x.e.startPoint, x.e.endPoint) < 1e-6 || endingAt(line, v).some((y) => y !== x)) continue;
    const m = meetAt(s, x.e, x.fs); if (m.angle > Math.PI) continue;
    const wall = wallAt(s, real, x, v, endReach(legOf(kind, size, m.angle))); if (!wall) continue; if (wall === "?") { out.push({ x, q: null, v, out: v, wall: null, line }); continue; }
    const q = evenEdge(s, x, kind, size, (p) => wall.off(p) < 1e-6); out.push({ x, q: q?.bent ? null : q, v, out: wayOut(x.e, j, q), wall, line });
  }
  return out;
}
/** what tells in from out, and how far off the skin is: a part's own triangles; past `LOTS` faces the kernel itself, a place at a time (0.3 ms each: a
 *  fine mesh of a 600-face part takes over two seconds, and six of them were most of what a small round on it cost) */
function lookAt(s: Shape, m: number): { inside(p: V3): boolean | null; near(p: V3): boolean } {
  if (s.faces.length > LOTS && s.contains) return { inside: (p) => s.contains!(p), near: (p) => { const v = K.vertex(p); try { return K.distance(v, s) < m; } finally { v.delete(); } } };
  const k = new Skin(s.displayMesh({ tolerance: m / 3, angularTolerance: 0.15 })); return { inside: (p) => k.inside(...p), near: (p) => k.nearest(...p, 2 * m).d < m };
}
/** places in the part in front of those walls, and which of them the round leaves: worked out once for all that's tried there */
const looks = new WeakMap<Stop[], [V3, boolean][]>();
function placesOf(s: Shape, stops: Stop[], kind: BlendKind, size: number, m: number): [V3, boolean][] {
  const had = looks.get(stops); if (had) return had;
  const all: [V3, boolean][] = []; looks.set(stops, all); let was: ReturnType<typeof lookAt> | null = null;
  for (const { q, v, out, wall, line } of stops) {
    if (!q || !wall) continue;
    const { A, B } = q, leg = len(A), at = carried(q), C = scale(add(A, B), 1 / (1 + Math.cos(q.phi))), deep = (a: number, b: number) => (kind === "chamfer" ? (1 - a - b) * leg * Math.cos(q.phi / 2) : gap(add(scale(A, a), scale(B, b)), C) - size);
    for (const d of [0.03, 0.1, 0.2, 0.35, 0.5, 0.7, 0.9, 1.2].flatMap((k) => [k * leg, -k * leg])) for (const [a, b] of d > 0 || line.some((y) => away(at(v, out, [0, 0, 0], d), y.e) < 1e-4) ? ENDS : []) {
      const p = at(v, out, add(scale(A, a), scale(B, b)), d), t = Math.min(a + b < 1 || kind === "chamfer" ? deep(a, b) : -1e9, wall.off(p)); if (Math.abs(t) < m) continue;
      was ??= lookAt(s, m); if (was.inside(p) && !was.near(p)) all.push([p, t <= 0]);
    }
  }
  return all;
}
/** At those ends: is what stood in front of the wall gone, as deep as the round goes, and the wall left as it was? */
function endsRight(s: Shape, r: Shape, stops: Stop[], kind: BlendKind, size: number): boolean {
  if (!stops.some((x) => x.q && x.wall)) return true;
  const m = Math.max(small(0.01, size), 0.01 * size), places = placesOf(s, stops, kind, size, m); if (!places.length) return true;
  const now = lookAt(r, m); return places.every(([p, stays]) => { const i = now.inside(p); return i === null || i === stays || now.near(p); });
}
/** places across an edge to look at: so far along the one face, so far along the other */
const ENDS: [number, number][] = [[0.06, 0.06], [0.15, 0.15], [0.25, 0.25], [0.35, 0.35], [0.5, 0.5], [0.06, 0.3], [0.3, 0.06], [0.06, 0.6], [0.6, 0.06], [0.2, 0.5], [0.5, 0.2], [0.03, 0.85], [0.85, 0.03], [0.1, 1], [1, 0.1]];

/**
 * Edges rounded or bevelled by solids of their own: along each, the piece of corner outside the round is cut off (an
 * outside edge) or put in (an inside corner). null when they aren't all edges that are the same all along (`evenEdge`)
 * or more than two meet at a corner. At each end of one:
 * - where it runs on smoothly into the next, they join; past a corner tighter than the size, straight on through it, so
 *   the two straight pieces meet in a mitre;
 * - where it runs straight on as another kind (an outside edge becoming an inside one), it ends square there;
 * - where the part stops, the piece runs on until it's clear (cut off), or is trimmed to the end face (put in);
 * - where a wall stands in the way, the other way about; one of several faces, or that starts level with one of the edge's
 *   own, is seen from the side (`wallAt`).
 */
export function corners(s: Shape, asked: Sides[], kind: BlendKind, size: number, /** the part as it is by now, others of its edges done: the pieces are made for `s`, and put in or cut off here */ onto = s): Shape | null {
  // (where two that are put in meet round an outside edge either can go on past it: the other one, where the kernel can't join them so)
  // (and where a rib's sloping top meets a round boss, with the block that goes there made a little deeper and at another size: one of four alike round a boss,
  // at one size in five, was a few hundred-thousandths of a millimetre too rough for the kernel to join)
  const met = { some: false, slant: false }; let no: unknown = null, first: Shape | null = null; for (const [swap, again] of [[false, 0], [true, 0], [false, 1], [false, 2]] as [boolean, number][]) {
    if ((swap && !met.some) || (again && !met.slant) || (first && !again)) continue; try { const r = cornersBy(s, asked, kind, size, swap, met, again, onto); if (r && (!met.slant || clean(onto, r, size))) return r; first ??= r; if (!met.some && !met.slant) return null; } catch (e) { if (e instanceof Enough) { if (first) return first; throw e; } no ??= e; if (!met.some && !met.slant) throw e; }
  }
  if (!first && no) throw no; return first;
}
function cornersBy(s: Shape, asked: Sides[], kind: BlendKind, size: number, swap: boolean, met: { some: boolean; slant: boolean }, again = 0, onto = s): Shape | null {
  const sides = edgeSides(s), picked = asked.map((x) => sides.find((y) => y.e.isSame(x.e))!);
  const line = outlineOf(s, picked, sides), even: Even[] = [], stops = stopsOf(s, picked, sides, kind, size); if (stops.some((w) => !w.wall)) return null;
  /** those a rib's sloping top makes with the boss it stands against: the kernel rounds them by itself, up to the rib's sides */
  const slants: Slant[] = [];
  for (const x of line) { const w = slantOf(s, x, kind, size); if (w) { slants.push(w); continue; } const q = evenEdge(s, x, kind, size, (p) => stops.some((w) => w.wall!.off(p) < 1e-6 && gap(w.v, x.e.pointAt(0.5)) < endReach(size) + x.e.length)); if (!q) { if (x.e.geomType !== "CIRCLE") return null; const c = x.e.circle(); if (!c || c.radius > legOf(kind, size, Math.PI / 2) * 3) return null; } else even.push(q); }
  // (one of those in two pieces, where the boss's surface starts, is one)
  for (let i = 0; i < slants.length; i++) for (let k = i + 1; k < slants.length; k++) { const w = joined(slants[i], slants[k]); if (w) { slants[i] = w; slants.splice(k, 1); k = i; } }
  // a rounded corner tighter than the round: nothing of it is left between the pieces either side
  // (a bevel exactly as big as the round it follows comes to a point there: the tip of a cone)
  const least = (q: Even) => (q.turn ? Math.min(...[q.A, q.B].map((c) => q.turn!.r + dot(c, norm(sub(q.m.p, q.turn!.c))))) : Infinity);
  const tight = (q: Even) => least(q) < (kind === "chamfer" || q.inside ? -1e-3 : 1e-3); // (in a corner as round as itself it's a ball's patch, from pole to rim)
  const gone = new Set<Sides>([...line.filter((x) => !even.some((q) => q.x === x) && !slants.some((w) => w.xs.includes(x))), ...even.filter(tight).map((q) => q.x)]), done = even.filter((q) => !gone.has(q.x)); if (!done.length) return null;
  const at = (v: V3) => endingAt(sides, v);
  // edges that go on from one another along one line or round one circle are done as one (a rod's rim is in two where its surface starts)
  const far = (x: Sides, v: V3): Sides | undefined => at(v).find((y) => y !== x && line.includes(y) && carriesOn(s, x, gap(x.e.endPoint, v) < 1e-5 ? 1 : 0, y, v)), runs: Run[] = [], used = new Set<Even>();
  const alike = (p: Even, q: Even) => !p.short.length && !q.short.length && p.inside === q.inside && !p.bent === !q.bent && (!p.bent || (gap(p.A, q.A) < 1e-6 && gap(p.B, q.B) < 1e-6) || (gap(p.A, q.B) < 1e-6 && gap(p.B, q.A) < 1e-6)) && (p.turn ? !!q.turn && gap(p.turn.c, q.turn.c) < 1e-6 && Math.abs(p.turn.r - q.turn.r) < 1e-6 && Math.abs(dot(p.turn.axis, q.turn.axis)) > 1 - 1e-10 : !q.turn && len(cross(norm(sub(p.x.e.endPoint, p.x.e.startPoint)), sub(q.m.p, p.m.p))) < 1e-6);
  for (const q of done) {
    if (used.has(q)) continue; used.add(q); const run: Run = { q, qs: [q], ends: [0, 1].map((j) => ({ x: q.x, v: j ? q.x.e.endPoint : q.x.e.startPoint, out: wayOut(q.x.e, j, q) })) as Run["ends"], L: q.x.e.length, closed: gap(q.x.e.startPoint, q.x.e.endPoint) < 1e-6 }; runs.push(run);
    if (!run.closed) for (const j of [0, 1]) for (;;) {
      const { x, v } = run.ends[j], y = far(x, v), k = y && done.find((o) => o.x === y); if (!k || used.has(k) || !alike(q, k)) break;
      const u = gap(k.x.e.startPoint, v) < 1e-5 ? 1 : 0; used.add(k); run.qs.push(k); run.L += k.x.e.length; run.ends[j] = { x: k.x, v: u ? k.x.e.endPoint : k.x.e.startPoint, out: wayOut(k.x.e, u, k) };
      if (gap(run.ends[0].v, run.ends[1].v) < 1e-6) { run.closed = true; break; }
    }
  }
  // (three at a corner, one of them standing out: not here. Said before any of the work's done)
  for (const { of } of cornersOf(line)) { const l = [...new Set(of)]; if (l.length > 2 && l.some((x) => meetAt(s, x.e, x.fs).angle < Math.PI)) return null; }
  /** a cross-section (places from the old edge, as `A` and `B` are; with the middle of an arc that ends there) carried along a run, so far on past its ends; null: right round and into itself */
  const sweep = ({ q, ends: [e0, e1], L }: Run, closed: boolean, l: Across, on0: number, on1: number): Shape | null => {
    const { m, turn } = q, past = carried(q), ax = turn?.axis, r = turn?.r ?? 0;
    const O = closed ? m.p : past(e0.v, e0.out, [0, 0, 0], on0);
    const turnBy = (off: V3): V3 => { if (!turn) return off; const u0 = norm(sub(m.p, turn.c)), u = norm(sub(sub(O, turn.c), scale(ax!, dot(sub(O, turn.c), ax!)))); return add(scale(ax!, dot(off, ax!)), scale(u, dot(off, u0))); }, ps = l.map(({ p, mid }) => ({ p: add(O, turnBy(p)), mid: mid && add(O, turnBy(mid)) }));
    if (!turn) {
      const es = ps.map(({ p, mid }, i) => { const q = ps[(i + ps.length - 1) % ps.length].p; return mid ? K.arc(q, mid, p) : K.line(q, p); });
      return (ps.some((x) => x.mid) ? K.planarFace(K.wire([...es.slice(1), es[0]])) : K.polygon(ps.map((x) => x.p))).extrude(scale(e1.out, L + on0 + on1));
    }
    const w = closed ? 2 * Math.PI : (L + on0 + on1) / r; if (w > 2 * Math.PI + 1e-9) return null;
    // turned the way the edge runs
    const u = norm(sub(e0.v, add(turn.c, scale(ax!, dot(sub(e0.v, turn.c), ax!))))), axis: Axis = { o: turn.c, d: closed || dot(cross(ax!, u), e0.out) < 0 ? ax! : scale(ax!, -1) };
    // (only as far as the axis: a bevel hardly smaller than the corner's round goes past it where it's carried on up into the air, and the outline would
    // come back on itself: 0.07 mm³ too little cut from each corner of a block with 0.6 mm rounds, bevelled 0.6)
    const g0 = about(axis, O).u, flat = (p: V3): V2 => { const g = about(axis, p); return [g.r < 1e-3 ? 0 : dot(g.u, g0) < 0 ? -g.r : g.r, g.z]; };
    let pts = ps.map(({ p, mid }): { p: V2; mid?: V2 } => ({ p: flat(p), ...(mid ? { mid: flat(mid) } : {}) })); if (pts.some((x) => x.p[0] < 0)) {
      const cut: typeof pts = []; for (const [i, b] of pts.entries()) { const a = pts[(i + pts.length - 1) % pts.length]; if (a.p[0] < 0 !== b.p[0] < 0) { if (b.mid) return null; cut.push({ p: [0, a.p[1] + ((b.p[1] - a.p[1]) * a.p[0]) / (a.p[0] - b.p[0])] }); } if (b.p[0] >= 0) cut.push(b); }
      pts = cut.filter((x, i) => { const y = cut[(i + cut.length - 1) % cut.length]; return Math.hypot(x.p[0] - y.p[0], x.p[1] - y.p[1]) > 1e-9; }); if (pts.length < 3) return null;
    }
    return turned(axis, (pen) => { let k = pen(pts[0].p); for (const { p, mid } of pts.slice(1)) k = mid ? k.arcTo(p, mid) : k.lineTo(p); return k.close(); }, g0, w);
  };
  // Two that are put in meet round an outside edge that comes down there: round the foot of a boss, or of a rib. One of them ends square, with its own
  // side, and the other goes on past it as far as the first one's round, carried on. (Each ended with its own side only, and where the two sides
  // stand at different angles to the floor, as a rib's side and its sloping top do to the wall, there was a notch, 2 × 0.65 mm on a 2 mm round.)
  const reaches = (q: Even) => Math.max(len(q.A), len(q.B)), mitres = new Map<Run, { j: number; by: Run | null; l: number; on: number }[]>(), put = runs.filter((r) => r.q.inside && !r.closed);
  for (const [i, p] of put.entries()) for (const q of put.slice(i + 1)) for (const [j, a] of p.ends.entries()) for (const [l, b] of q.ends.entries()) {
    const floor = gap(a.v, b.v) < 1e-5 ? a.x.fs.find((f) => b.x.fs.includes(f)) : undefined; if (floor === undefined) continue;
    const y = at(a.v).find((o) => o.fs.length === 2 && o.fs[0] !== o.fs[1] && [a.x, b.x].every((x) => o.fs.some((f) => f !== floor && x.fs.includes(f)))); if (!y || meetAt(s, y.e, y.fs).angle > Math.PI - 0.05) continue;
    const sin = len(cross(a.out, b.out)); if (sin < 0.2 || (p.q.bent && q.q.bent)) continue; const on = (2.5 * (reaches(p.q) + reaches(q.q))) / sin, much = (r: Run) => mitres.get(r)?.length ?? 0;
    // (the one in the sharper corner, whose round is the bigger: a shallow one's comes to next to nothing there. Whatever order they're asked for in)
    // (and one up a round side always: what's in front of it isn't as easily said)
    const mine = q.q.bent ? false : p.q.bent ? true : Math.abs(p.q.phi - q.q.phi) > 1e-6 ? p.q.phi < q.q.phi !== swap : (much(p) <= much(q)) !== swap, first = mine ? p : q; if (!p.q.bent && !q.q.bent) met.some = true;
    mitres.set(first, [...(mitres.get(first) ?? []), first === p ? { j, by: q, l, on } : { j: l, by: p, l: j, on }]);
  }
  const blocks: { t: Shape; inside: true }[] = [];
  if (slants.length) met.slant = true; for (const w of slants) { const made = slantBlock(s, w, slants, put, at, kind, size, again); if (!made) return null; blocks.push({ t: made.t, inside: true }); for (const { p, j, drop } of made.sides) mitres.set(p, [...(mitres.get(p) ?? []), { j, by: null, l: 0, on: -drop }]); }
  // Three that meet in a corner (a rib's foot, its side against the wall, and the wall's own foot): a ball's patch between them, the kernel's again
  for (const [i, p] of put.entries()) for (const [j, a] of p.ends.entries()) {
    const there = put.flatMap((q, k) => q.ends.map((e, l) => ({ q, k, l, e }))).filter((o) => gap(o.e.v, a.v) < 1e-5); if (there.length < 3 || there[0].k !== i || there[0].l !== j) continue;
    if (there.length > 3 || new Set(there.flatMap((o) => o.e.x.fs)).size !== 3 || !at(a.v).every((y) => there.some((o) => o.e.x === y))) return null;
    const made = cornerBlock(s, a.v, there.map((o) => ({ x: o.e.x, out: scale(o.e.out, -1), turn: o.q.q.turn })), size, kind); if (!made) return null; blocks.push({ t: made.t, inside: true }); for (const [n, o] of there.entries()) mitres.set(o.q, [...(mitres.get(o.q) ?? []), { j: o.l, by: null, l: 0, on: -made.drops[n] }]);
  }
  for (const [p, l] of mitres) if (p.L + l.reduce((a, w) => a + Math.min(0, w.on), 0) < 0.05 * size) return null;
  /** what's in front of a run's two faces and of its round, near its end `l` and on past it (and so far in behind one of the two, the face `behind`, above the round).
   * As far back along it as past it: round a blunt corner the other one's goes on over it */
  const airOver = (r: Run, l: number, far: number, behind?: { f: Face; by: number }): Shape | null => {
    const { q: { m, turn, A, B, phi } } = r, deep = (1.2 * far + reaches(r.q)) / Math.sin(phi), back = Math.min(r.L, far + reaches(r.q), turn ? 2 * Math.PI * turn.r - far - 0.01 : Infinity) - r.L;
    // (no further than towards the middle of what it goes round)
    const [a, b] = [m.a.into, m.b.into].map((w) => scale(w, turn && dot(w, norm(sub(m.p, turn.c))) < -1e-6 ? Math.min(deep, 0.45 * turn.r) : deep));
    const e = r.ends[l], on = (c: V3) => { const p = carried(r.q)(e.v, e.out, c, 0), w = behind!.f.surface(); if (w?.type === "CYLINDRE") { const d = norm(w.axis), o = sub(p, w.origin); return Math.abs(len(sub(o, scale(d, dot(o, d)))) - w.radius) < 1e-3; } return Math.abs(dot(sub(p, e.v), norm(behind!.f.normalAt(e.v)))) < 1e-3; };
    const A2 = behind && on(A) ? add(A, scale(m.a.n, -behind.by)) : null, B2 = behind && !A2 && on(B) ? add(B, scale(m.b.n, -behind.by)) : null; if (behind && !A2 && !B2) return null;
    return sweep(r, false, [{ p: add(A2 ?? A, a) }, ...(A2 ? [{ p: A2 }] : []), { p: A }, { p: B, ...(kind === "chamfer" ? {} : { mid: scale(norm(add(m.a.into, m.b.into)), depthOf(kind, size, phi)) }) }, ...(B2 ? [{ p: B2 }] : []), { p: add(B2 ?? B, b) }, { p: add(a, b) }], l ? back : far, l ? far : back);
  };
  const tools: { t: Shape; inside: boolean; /** another way to the same, where the wall it ends at starts level with the part's own face */ other?: (r: Shape) => Shape | null }[] = [];
  for (const run of runs) {
    const { q, qs, ends: [e0, e1], L, closed: loop } = run;
    let closed = loop; const { m, turn, inside, A, B, bent } = q, C = bent ? [A, B, onSide(q, 0, 0.5), onSide(q, 1, 0.5)] : [A, B], ax = turn?.axis, r = turn?.r ?? 0, reach = Math.max(len(A), len(B));
    /** a point of the piece's outline, `d` past an end (along the edge's own line or circle) */
    const past = carried(q), none: { on: number; trim: V3[]; round?: number[] } = { on: 0, trim: [] };
    // (a flat side in two pieces, a line between them where there's nothing to see: one face. A part put together from sketches and imported pieces has
    // them, their planes a hair apart. A bevel along one that ran on as such a line stopped short of the wall beside it, and took a bite of that)
    const flush = (i: number, k: number) => i !== k && s.faces[i].geomType === "PLANE" && s.faces[k].geomType === "PLANE" && len(sub(norm(s.faces[i].normalAt()), norm(s.faces[k].normalAt()))) < 2e-4;
    const end = ({ x, v, out }: RunEnd): { on: number; trim: V3[]; /** round faces of the part it stops at */ round?: number[] } | null => {
      const here = at(v).filter((y) => y !== x && !(y.fs.length === 2 && flush(y.fs[0], y.fs[1]))), next = here.find((y) => line.includes(y) && carriesOn(s, x, gap(x.e.endPoint, v) < 1e-5 ? 1 : 0, y, v));
      if (next) { if (!gone.has(next)) return { on: 0, trim: [] }; const c = next.e.circle(); return c ? { on: Math.min(3 * reach, 1.05 * reach * Math.tan(Math.min(1.3, next.e.length / c.radius / 2)) + small(0.05, size)), trim: [] } : null; }
      if (here.filter((y) => picked.includes(y) || line.includes(y)).length > 1) return null;
      const straight = here.find((y) => { const u = gap(y.e.startPoint, v) < 1e-5 ? 0 : 1, w = sub(y.e.pointAt(u ? 0.98 : 0.02), v), t = norm(y.e.tangentAt(u)); return dot(scale(t, dot(t, w) < 0 ? -1 : 1), out) > 0.9999; });
      if (straight) return { on: 0, trim: [] };
      const wall = stops.find((w) => w.x === x && gap(w.v, v) < 1e-9)?.wall;
      if (wall?.runsOut) return { on: 0, trim: [] };
      if (wall) {
        // (on until all of the piece is behind it)
        const offs: V3[] = [[0, 0, 0], A, B, scale(A, 0.5), scale(B, 0.5), scale(add(A, B), 0.3)]; let on = 0; if (wall.off(m.p) <= 0) return null;
        while (offs.some((c) => wall.off(past(v, out, c, on)) > -1e-6)) { on += 0.05 * reach; if (turn && on > (2 * Math.PI * r - L) / 2) { closed = true; return none; } if (on > 8 * reach) return null; } return { on: on + 0.1 * reach, trim: [] };
      }
      let on = 0, curved = false; const trim: V3[] = [], round: number[] = [];
      const ends = new Set(here.flatMap((y) => y.fs)); for (const i of x.fs) { ends.delete(i); for (const k of ends) if (flush(i, k)) ends.delete(k); }
      for (const i of ends) {
        const f = s.faces[i], n = norm(f.normalAt(v)), k = dot(n, out);
        // a side the edge ends level with: what's put in mustn't stick out past it
        if (Math.abs(k) < 1e-6) { if (inside && C.some((c) => dot(sub(past(v, out, c, 0), v), n) > 1e-6)) { if (f.geomType !== "PLANE") return null; trim.push(n); } continue; }
        // (what's put in ends at a round side as that goes: the top of a round post, where it meets the wall it stands against)
        if (inside && k > 0 && f.geomType === "CYLINDRE") {
          const w = f.surface() as Extract<ReturnType<Face["surface"]>, { type: "CYLINDRE" }>, ax1 = norm(w.axis), rad = (p: V3) => { const u = sub(p, w.origin); return len(sub(u, scale(ax1, dot(u, ax1)))); }, hole = dot(n, sub(v, add(w.origin, scale(ax1, dot(sub(v, w.origin), ax1))))) < 0;
          let last = 0; for (let d = 0; d <= 6 * reach; d += 0.05 * reach) if (C.some((c) => (rad(past(v, out, c, d)) - w.radius) * (hole ? -1 : 1) < 1e-6)) last = d; if (last > 5.5 * reach) return null; on = Math.max(on, last + 0.15 * reach); round.push(i); continue;
        }
        // how far on each corner of the piece meets that face's plane
        const far = C.map((c) => { if (!turn) return -dot(c, n) / k; const f0 = dot(sub(past(v, out, c, 0), v), n) * Math.sign(k); if (f0 > -1e-9) return -1e-9; for (let d = 0.1 * reach; d < Math.min(6 * reach, 0.8 * r); d += 0.1 * reach) if (dot(sub(past(v, out, c, d), v), n) * Math.sign(k) > 0) return d; return Infinity; });
        const most = Math.max(...far), square = most < 1e-6 && C.every((c) => Math.abs(dot(sub(past(v, out, c, 0), v), n)) < 1e-6);
        if (!Number.isFinite(most)) return null;
        // a part that stops here: what's cut off may run on into thin air, what's put in may not. A wall: the reverse
        const trimmed = !square && (k > 0) === inside; if (trimmed && f.geomType !== "PLANE") return null;
        on = Math.max(on, f.geomType === "PLANE" ? most : most * 1.5 + 0.1 * reach); if (f.geomType !== "PLANE" && !square) curved = true;
        if (trimmed) trim.push(n);
      }
      // (a round side bends away from where it's flat to at the corner: on until all of the piece is in thin air, or in the wall)
      if (curved) {
        const offs: V3[] = [[0, 0, 0], A, B, scale(A, 0.5), scale(B, 0.5), kind === "chamfer" ? scale(add(A, B), 0.5) : scale(norm(add(m.a.into, m.b.into)), depthOf(kind, size, q.phi))];
        for (let d = 0; d < 4 * reach; d += 0.1 * reach) if (offs.every((c) => { const w = away(past(v, out, c, on + d), s); return inside ? w < 1e-6 : w > 0.01 * reach; })) { on += d; break; }
      }
      return on > 40 * size ? null : { on, trim, round };
    };
    // (a round that never gets behind the wall all of it goes right round)
    const mitred = mitres.get(run) ?? [], stop = (e: RunEnd, j: number) => { const w = mitred.find((x) => x.j === j); return w ? { on: w.by && turn ? Math.min(w.on, 0.4 * (2 * Math.PI * r - L)) : w.on, trim: [] } : end(e); };
    const a = closed ? none : stop(e0, 0), b = closed ? none : stop(e1, 1); if (!a || !b) return null; if (closed) a.on = b.on = 0;
    const swept = (l: Across, on0: number, on1: number) => sweep(run, closed, l, on0, on1);
    // the outline across it: from the old edge to where the new face starts, along that, and back
    const arc = kind === "chamfer" ? {} : { mid: scale(norm(add(m.a.into, m.b.into)), depthOf(kind, size, q.phi)) }, up = 0.1 * reach + small(0.01, size), na = m.a.n, nb = m.b.n;
    // (what's cut off starts a little out in the air: its flat sides would lie on the part's own faces otherwise, and where another round ends
    // on one of those too all three touch, which the kernel can't tell apart: a rounded rim with a rounded countersink breaking through it.
    // Those that end at a wall have a way of their own, below)
    // (a bevel's own side goes on up into the air as it is: where the face beside it rises just past the bevel, into another round, it's cut on the
    // slant there too, as a chamfer cutter would, and there's no lip a few thousandths high left standing)
    const air = scale(add(na, nb), up / (1 + dot(na, nb))), on = (p: V3, q: V3, n: V3) => { const w = norm(sub(p, q)), k = dot(w, n); return k > 0.05 ? add(p, scale(w, up / k)) : null; }, A1 = kind === "chamfer" ? on(A, B, na) : null, B1 = kind === "chamfer" ? on(B, A, nb) : null;
    // (beside a round side the piece follows it, a little out in the air; what's put in, a little way into the part, so as not to lie on a round face all along)
    const h = inside ? -up : up; if (bent && ((stops.length && !inside) || bent.side.some((k) => k.c && k.r + (k.hole ? -h : h) < 0.05 * k.r))) return null;
    const along = (j: 0 | 1): { p: V3; mid?: V3 }[] => (bent!.side[j].c ? [{ p: onSide(q, j, 0, h) }, { p: onSide(q, j, 1, h), mid: onSide(q, j, 0.5, h) }] : [{ p: onSide(q, j, 1, h) }]), back = (l: { p: V3; mid?: V3 }[]) => l.map((_, i) => ({ p: l[l.length - 1 - i].p, ...(i && l[l.length - i].mid ? { mid: l[l.length - i].mid } : {}) }));
    const whole0 = bent ? swept([{ p: scale(add(na, nb), h / (1 + dot(na, nb))) }, ...along(0), { p: A }, { p: B, ...(bent.mid ? { mid: bent.mid } : {}) }, ...back(along(1))], a.on, b.on) : swept(inside || stops.length ? [{ p: [0, 0, 0] }, { p: A }, { p: B, ...arc }] : A1 && B1 ? [{ p: air }, { p: A1 }, { p: B1 }] : [{ p: air }, { p: add(A, scale(na, up)) }, { p: A }, { p: B, ...arc }, { p: add(B, scale(nb, up)) }], a.on, b.on); if (!whole0) return null; let piece: Shape = whole0;
    for (const [v, t] of [...a.trim.map((t) => [e0.v, t]), ...b.trim.map((t) => [e1.v, t])] as [V3, V3][]) {
      // (keep the side the piece's own middle is on)
      const x0 = Math.abs(t[0]) < 0.9 ? [1, 0, 0] as V3 : [0, 1, 0] as V3, sp = piece.split({ origin: v, normal: t, xDir: norm(cross(t, x0)) });
      const keep = dot(sub(m.p, v), t) > 0 ? sp.pos : sp.neg; if (!keep) return null; piece = keep;
    }
    for (const [v, i] of [...(a.round ?? []).map((i) => [e0.v, i]), ...(b.round ?? []).map((i) => [e1.v, i])] as [V3, number][]) { const behind = behindOf(s.faces[i], v, 10 * reach + 3 * (s.faces[i].surface() as { radius: number }).radius + L); if (!behind) return null; const cut: Shape = piece.intersect(behind); if (cut.isNull || !cut.faces.length) return null; piece = cut; }
    for (const w of mitred) {
      if (!w.by) continue; const e = w.j ? e1 : e0;
      // (beside a round side it goes a little way into the part, and that bit as far as it was carried on: what's cut off goes a little further in)
      const air = airOver(w.by, w.l, w.on, bent ? { f: s.faces[e.x.fs.find((i) => w.by!.ends[w.l].x.fs.includes(i))!], by: 0.3 * reach + small(0.03, size) } : undefined); if (!air) return null; const cut: Shape = piece.cut(air); if (cut.isNull || !cut.faces.length) return null;
      if (bent ? cut.solids().length > 1 || cut.edges.some((k) => !k.degenerated && [0, 0.25, 0.5, 0.75, 1].some((t) => dot(sub(k.pointAt(t), e.v), e.out) > w.on - 1e-3)) : [scale(add(A, B), 0.3), A, B].some((c) => away(past(e.v, e.out, c, (w.j ? b : a).on), cut) < 1e-3)) return null;
      piece = cut;
    }
    // (what lies under a face that stops short, from a little above it: level with the piece, now and then the two were taken
    // for a hair out of line)
    if (a.on < 1e-6 && b.on < 1e-6) for (const k of q.short) {
      const under = (up: number) => piece.intersect((s.faces[k.i].clone().translate(scale(k.n, up * reach)) as Face).extrude(scale(k.n, -(1.01 + up) * reach)));
      try { piece = under(0.2); } catch { piece = under(0.45); } if (piece.isNull || !piece.faces.length) return null;
    }
    // Over a hole in the floor (or the wall) there's nothing for it to rest on: the hole goes on up through it. (A screw hole nearer a pocket's wall than the
    // round is big: refused until v0.28, "0.95 mm is about the most")
    if (inside) for (const i of new Set(qs.flatMap((k) => k.x.fs))) {
      const f = s.faces[i]; if (f.geomType !== "PLANE" || f.wires.length < 2) continue; const rim = f.outerWire();
      for (const w of f.wires) {
        // (what stands on the floor there, a boss or this very rib, has an outline in it too: no hole)
        const down = w.edges.filter((e) => { const k = sides.find((y) => y.e.isSame(e)); return !!k && k.fs.length === 2 && k.fs[0] !== k.fs[1] && meetAt(s, k.e, k.fs).angle < Math.PI; }); if (!down.length) continue;
        if (w.isSame(rim) || !down.some((e) => { const k = Math.max(8, Math.ceil((6 * e.length) / reach)); return Array.from({ length: k }, (_, j) => e.pointAt((j + 0.5) / k)).some((p) => away(p, piece) < 1e-4); })) continue;
        if (down.length < w.edges.length) return null;
        const bored: Shape = piece.cut(carriedOn(s, sides, f, w, 1.3 * reach)); if (bored.isNull || !bored.faces.length) return null; piece = bored;
      }
    }
    // what's put in rests on the part all along both sides: over a hole or past the side it would hang in the air (or, round an outside edge, on the other round)
    if (inside) for (const { x } of qs) for (let k = 0; k < 24; k++) { const w = meetAt(s, x.e, x.fs, (k + 0.5) / 24); for (const c of [w.a, w.b]) for (const d of [0.35, 0.7, 0.96]) { const p = add(w.p, bent ? onSide(q, c === w.a ? 0 : 1, d) : scale(c.into, reach * d)); if (away(p, s) > 1e-3 && away(p, piece) < 1e-4 && !mitred.some((k) => gap(p, (k.j ? e1 : e0).v) < 0.5 * k.on) && s.contains?.(p) !== true) return null; } }
    // what stands behind a wall stays: of every piece that comes near it
    const walls = inside ? [] : stops.filter((w) => away(w.v, piece) < endReach(size)), tool: (typeof tools)[number] = { t: piece, inside }, wide = (w: V3) => { const b = piece.bbox(); return gap(b[0], b[1]) + 4 * gap(scale(add(b[0], b[1]), 0.5), w) + 4 * size; };
    for (const { wall, v } of walls) {
      // (the same plate at both ends: it's done)
      if (piece.edges.every((e) => [0, 0.26, 0.5, 0.74, 1].every((t) => wall!.off(e.pointAt(t)) > -1e-5))) continue;
      // (now and then the kernel can't, for no more than how far the wall is carried on)
      let c: Shape | null = null, no: unknown = null; for (const k of [1, 1.7, 0.6]) { try { c = piece.intersect(wall!.air(k * wide(v))); break; } catch (e) { no = e; } } if (!c) throw no; if (c.isNull || !c.faces.length) return null; piece = c;
    }
    if (walls.length) {
      tool.t = piece; const V = piece.volume(), extra = [a, b].reduce((l, w, i) => l + (walls.some((y) => gap(y.v, (i ? e1 : e0).v) < 1e-6) ? 0 : w.on), 0) * reach * reach;
      const right = (was: Shape, now: Shape) => { const d = was.volume() - now.volume(), slack = 1e-3 * V + 1e-6 * was.volume(); return d < V + slack && d > V - extra - slack; };
      // Where the wall starts level with the part's own face what's cut off there comes to nothing, its two sides level with one another, and that
      // the kernel can't cut with. So: a flat-bottomed groove as wide as the round, on into the wall, what it took of the wall put
      // back, and what's left between the groove and the round as a piece of its own
      const groove = (was: Shape): Shape | null => {
        const h = 0.15 * reach + small(0.05, size), u = norm(sub(A, B)), on = (x: typeof a) => (x.on ? x.on + 0.25 * reach : 0);
        const cut = swept([{ p: add(A, scale(u, h)) }, { p: scale(norm(add(m.a.into, m.b.into)), -h) }, { p: add(B, scale(u, -h)) }], on(a), on(b)), rim = kind === "fillet" ? swept([{ p: A }, { p: B, ...arc }], a.on, b.on) : null; if (!cut || (kind === "fillet" && !rim)) return null;
        // (the same plate can be at both ends. As much of it isn't enough to tell: a rib as wide as it's high has a wall at one end and the base at the
        // other, and what was taken of the second stayed gone)
        let now = was.cut(cut); const had: { much: number; at: Box3 }[] = [];
        for (const { wall, v } of walls) { const back = cut.intersect(wall!.body(wide(v))), much = back.isNull ? 0 : back.volume(); if (much < 1e-9) continue; const at = back.bbox(); if (had.some((h) => Math.abs(much - h.much) < 1e-6 * much && gap(h.at[0], at[0]) + gap(h.at[1], at[1]) < 0.2 * size)) continue; had.push({ much, at }); now = now.fuse(back); }
        return rim ? now.fuse(rim) : now;
      };
      const plain = (x: Shape): Shape => x.cut(piece);
      tool.other = (was) => { for (const way of walls.every((w) => w.wall!.runsOut) ? [plain, groove] : [groove, plain]) { let now: Shape | null = null; try { now = way(was); } catch { /* not that way */ } if (now && right(was, now) && now.faces.every((f) => f.area() > 1e-6)) return now; } return null; };
    }
    tools.push(tool);
  }
  tools.push(...blocks);
  // Round a corner tighter than the size the pieces either side meet in a mitre, and above that what's taken off (or put in) comes to a point at the
  // corner's middle: the outline moved in by as much all the way round, the corner's round smaller and smaller until it's gone. (SMLib put a cushion
  // there: a 4 mm bevel round 3 mm corners left 6.5 mm³ too much on each.)
  const tips = even.filter((q) => q.turn && q.x.e.circle() && tight(q)).map((q) => { try { return { t: tipOf(q, kind, size), inside: q.inside }; } catch { return null; } });
  // (what's put in, then those that end at a wall, each with a piece put back that the next one along cuts across, then the rest)
  const turn = (t: (typeof tools)[number]) => (t.inside ? 0 : t.other ? 1 : 2);
  let r: Shape = onto; for (const { t, inside, other } of [...tools].sort((a, b) => turn(a) - turn(b))) { spend(r, 1 / 3); const now: Shape | null = other ? other(r) : inside ? r.fuse(t) : r.cut(t); if (!now) return null; r = now; }
  for (const x of tips) if (x?.t) { spend(r, 1 / 3); try { const now = x.inside ? r.fuse(x.t) : r.cut(x.t), d = (r.volume() - now.volume()) * (x.inside ? -1 : 1); if (whole(now) && d > -1e-6 && d < x.t.volume()) r = now; } catch { /* (just the mitre, then) */ } }
  r = K.unify(r) ?? r; return slants.length ? K.slim?.(r, Math.max(1e-3, Math.min(2.5e-3, 0.01 * size))) ?? r : r;
}
/** an inside corner between a flat side and a round wall it comes to at a slant: a rib's sloping top, and the boss it stands against */
interface Slant { xs: Sides[]; ends: [V3, V3]; m: Meet; /** its flat side's way out */ n: V3; /** the round wall: a place on its axis, its way, how big, and whether it's a hole's */ o: V3; d: V3; r: number; hole: boolean; reach: number }
function slantOf(s: Shape, x: Sides, kind: BlendKind, size: number): Slant | null {
  const { e, fs } = x; if (e.geomType === "LINE" || e.circle() || gap(e.startPoint, e.endPoint) < 1e-5) return null; const i = fs.findIndex((f) => s.faces[f].geomType === "PLANE"), w = i < 0 ? null : s.faces[fs[1 - i]].surface(); if (w?.type !== "CYLINDRE") return null;
  const m = meetAt(s, e, fs); if (m.angle < Math.PI) return null; const d = norm(w.axis), o = add(w.origin, scale(d, dot(sub(m.p, w.origin), d)));
  return { xs: [x], ends: [e.startPoint, e.endPoint], m, n: norm(s.faces[fs[i]].normalAt()), o, d, r: w.radius, hole: dot(norm(s.faces[fs[1 - i]].normalAt(m.p)), sub(m.p, o)) < 0, reach: Math.max(...[0.02, 0.25, 0.5, 0.75, 0.98].map((t) => legOf(kind, size, 2 * Math.PI - meetAt(s, e, fs, t).angle))) };
}
/** all that's behind a face of the part, carried on: a flat one's half of everything (`X` each way), a round one's rod, or what's round its hole */
export function behindOf(f: Face, p: V3, X: number): Shape | null {
  const q = f.surface(), n = norm(f.normalAt(p)); if (q.type === "PLANE") { const c = norm(cross(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), u = cross(n, c), at = (i: number, k: number): V3 => add(p, add(scale(c, i * X), scale(u, k * X))); return K.polygon([at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)]).extrude(scale(n, -X)); }
  if (q.type !== "CYLINDRE") return null; const d = norm(q.axis), o = add(q.origin, scale(d, dot(sub(p, q.origin), d))), rod = (r: number) => K.cylinder(r, 4 * X, add(o, scale(d, -2 * X)), d); return dot(n, sub(p, o)) < 0 ? rod(q.radius + 2 * X).cut(rod(q.radius)) : rod(q.radius);
}
/** What goes in where three rounds meet in a corner `v` (`out`: the way each edge leaves it), as far along each edge as the ball there reaches, and a little (`drops`). */
function cornerBlock(s: Shape, v: V3, es: { x: Sides; out: V3; turn: Even["turn"] }[], size: number, kind: BlendKind): { t: Shape; drops: number[] } | null {
  const fs = [...new Set(es.flatMap((e) => e.x.fs))]; if (es.some((e, i) => es.slice(i + 1).some((o) => Math.abs(dot(e.out, o.out)) > 0.8))) return null;
  // the ball's middle: `size` from all three
  const off = (i: number, p: V3): { d: number; n: V3 } | null => { const f = s.faces[i], q = f.surface(), n = norm(f.normalAt(v)); if (q.type === "PLANE") return { d: dot(sub(p, v), n), n }; if (q.type !== "CYLINDRE") return null; const d = norm(q.axis), rad = (x: V3) => sub(sub(x, q.origin), scale(d, dot(sub(x, q.origin), d))), k = dot(n, rad(v)) < 0 ? -1 : 1; return { d: k * (len(rad(p)) - q.radius), n: scale(norm(rad(p)), k) }; };
  let c = v; for (let k = 0; k < 12; k++) { const l = fs.map((i) => off(i, c)); if (l.some((q) => !q)) return null; const [a, b, g] = l as { d: number; n: V3 }[], det = dot(a.n, cross(b.n, g.n)); if (Math.abs(det) < 0.2) return null; const w = [a, b, g].map((q) => size - q.d); if (Math.max(...w.map(Math.abs)) < 1e-9) break; c = add(c, scale(add(add(scale(cross(b.n, g.n), w[0]), scale(cross(g.n, a.n), w[1])), scale(cross(a.n, b.n), w[2])), 1 / det)); }
  // (a bevel's as far as where its line along a face crosses the next one's there)
  const more = 0.15 * size, crossing = (o: V3) => Math.max(...es.filter((e) => e.out !== o).map((e) => size / Math.tan(Math.acos(Math.max(-1, Math.min(1, dot(e.out, o)))) / 2))), ends = es.map(({ x, out, turn }) => {
    if (kind === "chamfer" && !turn) { const d = crossing(out) + more; return { d, p: add(v, scale(out, d)), way: out, x }; }
    if (!turn) { const d = dot(sub(c, v), out) + more; return { d, p: add(v, scale(out, d)), way: out, x }; }
    const flat = (p: V3) => { const q = sub(p, turn.c); return norm(sub(q, scale(turn.axis, dot(q, turn.axis)))); }, w = (kind === "chamfer" ? crossing(out) / turn.r : Math.acos(Math.max(-1, Math.min(1, dot(flat(v), flat(c)))))) + more / turn.r, u = flat(v), at = (g: number) => add(scale(u, Math.cos(g)), scale(out, Math.sin(g))); return { d: w * turn.r, p: add(v, scale(sub(at(w), u), turn.r)), way: add(scale(u, -Math.sin(w)), scale(out, Math.cos(w))), x };
  });
  if (ends.some((e) => !(e.d > 0.3 * size) || e.d > 6 * size)) return null; const X = 12 * size + Math.max(0, ...fs.map((i) => { const q = s.faces[i].surface(); return q.type === "CYLINDRE" ? 3 * q.radius : 0; })), sides = fs.map((i) => behindOf(s.faces[i], v, X)); if (sides.some((q) => !q)) return null;
  const all = (sides as Shape[]).slice(1).reduce((a, b) => a.fuse(b), sides[0]!), edges = ends.map(({ p }) => { let best: Edge | null = null, near = 1e-4; for (const e of all.edges) if (!e.degenerated) { const g = away(p, e); if (g < near) { near = g; best = e; } } return best; }); if (edges.some((e) => !e)) return null;
  const round = standIn(all, edges as Edge[], kind, size); if (!round) return null;
  // as far as those ends, and a little way into each side
  let t: Shape = round; const deep = 0.1 * size + small(0.01, size), keep = (p: V3, n: V3): boolean => { const k = t.split({ origin: p, normal: n, xDir: norm(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])) }).neg; if (k) t = k; return !!k; };
  for (const e of ends) if (!keep(e.p, e.way)) return null;
  for (const i of fs) { const f = s.faces[i], q = f.surface(), n = norm(f.normalAt(v)); if (q.type === "PLANE") { if (!keep(add(v, scale(n, -deep)), scale(n, -1))) return null; } else if (q.type === "CYLINDRE") { const d = norm(q.axis), o = add(q.origin, scale(d, dot(sub(v, q.origin), d))), hole = dot(n, sub(v, o)) < 0, rod = K.cylinder(q.radius + (hole ? deep : -deep), 4 * X, add(o, scale(d, -2 * X)), d); t = hole ? t.intersect(rod) : t.cut(rod); } }
  const here = t.solids(); if (here.length > 1) { const k = here.find((q) => q.contains?.(v) || away(v, q) < 1e-4); if (!k) return null; t = k; } return t.isNull || !t.faces.length ? null : { t, drops: ends.map((e) => e.d) };
}
/** two pieces of one such corner, end to end between the same two faces; null: they aren't */
function joined(a: Slant, b: Slant): Slant | null {
  if (!a.xs[0].fs.every((f) => b.xs[0].fs.includes(f))) return null; for (const i of [0, 1]) for (const k of [0, 1]) if (gap(a.ends[i], b.ends[k]) < 1e-5 && gap(a.ends[1 - i], b.ends[1 - k]) > 1e-5) return { ...a, xs: [...a.xs, ...b.xs], ends: [a.ends[1 - i], b.ends[1 - k]], reach: Math.max(a.reach, b.reach) }; return null;
}
/**
 * What goes in there: all that's under its round, from one of the rib's own sides to the other, and past those as far as the rounds up the sides go
 * where they're put in as well (`sides`: those, and how far short of their ends they stop for it). The round is the kernel's, on a part made of nothing
 * but the two faces, carried on: on the rib itself it ends at the rib's sides, and the rounds up those with a notch below it.
 */
function slantBlock(s: Shape, w: Slant, all: Slant[], put: Run[], at: (v: V3) => Sides[], kind: BlendKind, size: number, again = 0): { t: Shape; sides: { p: Run; j: number; drop: number }[] } | null {
  const { xs, m, n, r, hole } = w, x = xs[0], d = dot(w.n, w.d) < 0 ? scale(w.d, -1) : w.d, rise = dot(n, d); if (rise < 0.05) return null; const flatten = (v: V3): V3 => sub(v, scale(d, dot(v, d)));
  const f = norm(flatten(m.a.i === x.fs.find((k) => s.faces[k].geomType === "PLANE") ? m.a.into : m.b.into)), into = (p: V3) => scale(norm(flatten(sub(p, w.o))), hole ? 1 : -1), deep = [1, 1.4, 1.9][again] * (0.1 * size + small(0.01, size)), sides: { p: Run; j: number; drop: number }[] = [], half: Across[] = [];
  // (out past where the round starts on the slope, all along it: a round wall bulges out between the rib's sides)
  const flatOne = x.fs.find((k) => s.faces[k].geomType === "PLANE")!, furthest = 0.2 * size + Math.max(...xs.flatMap((y) => [0.01, 0.13, 0.25, 0.37, 0.5, 0.63, 0.75, 0.87, 0.99].map((t) => meetAt(s, y.e, y.fs, t))).map((k) => { const into = k.a.i === flatOne ? k.a.into : k.b.into; return dot(add(k.p, scale(into, legOf(kind, size, 2 * Math.PI - k.angle))), f); }));
  for (const v of w.ends) {
    const front = furthest - dot(v, f);
    // (the rib's side there: flat, and straight up the wall)
    const there = [...new Set(at(v).filter((y) => !xs.includes(y)).flatMap((y) => y.fs))].filter((k) => !x.fs.includes(k)); if (there.length !== 1) return null; const side = s.faces[there[0]], ns = norm(side.normalAt(v)); if (side.geomType !== "PLANE" || Math.abs(dot(ns, d)) > 1e-6) return null;
    if (all.some((o) => o !== w && o.ends.some((q) => gap(q, v) < 1e-5))) return null;
    const along = cross(ns, d), out = dot(along, f) < 0 ? scale(along, -1) : along; if (dot(out, f) < 0.3) return null;
    let p: Run | null = null, j = 0; for (const q of put) for (const k of [0, 1]) if (gap(q.ends[k].v, v) < 1e-5 && q.ends[k].x.fs.includes(there[0])) { p = q; j = k; }
    if (!p) { half.push([{ p: add(v, scale(out, front / dot(out, f))) }, { p: v }, { p: add(v, scale(out, -2 * deep)) }]); continue; }
    const bent = p.q.bent, k = bent ? bent.side.findIndex((q) => q.c) : -1; if (!bent || k < 0 || p.closed || dot(p.ends[j].out, d) < 1 - 1e-6) return null;
    const A = add(v, k ? p.q.A : p.q.B), B = add(v, k ? p.q.B : p.q.A), far = Math.max(front, 1.1 * dot(sub(A, v), f)); half.push([{ p: add(v, scale(out, far / dot(out, f))) }, { p: A }, { p: B, ...(bent.mid ? { mid: add(v, bent.mid) } : {}) }, { p: add(B, scale(into(B), deep)) }]); sides.push({ p, j, drop: 0 });
  }
  const [a, b] = half, back = b.map((_, i) => ({ p: b[b.length - 1 - i].p, ...(i && b[b.length - i].mid ? { mid: b[b.length - i].mid } : {}) })), line = [...a, { ...back[0], mid: add(m.p, scale(into(m.p), deep)) }, ...back.slice(1)];
  // (its foot below the sloping top all over, its head clear of the round)
  const level = dot(m.p, d), low = Math.min(...line.map(({ p }) => dot(p, d) - (dot(sub(p, m.p), n) + 0.1 * size) / rise)) - 0, high = Math.max(...line.map(({ p }) => dot(p, d) - dot(sub(p, m.p), n) / rise)) + 3 * w.reach, to = (p: V3): V3 => add(flatten(p), scale(d, low)); void level;
  for (const q of sides) q.drop = dot(q.p.ends[q.j].v, d) - low;
  const ps = line.map(({ p, mid }) => ({ p: to(p), mid: mid && to(mid) })), es = ps.map(({ p, mid }, i) => { const q = ps[(i + ps.length - 1) % ps.length].p; return mid ? K.arc(q, mid, p) : K.line(q, p); }), block = K.planarFace(K.wire([...es.slice(1), es[0]])).extrude(scale(d, high - low));
  // the round itself, as on a part made of nothing but the two: the sloping side wider than the round one, so it goes all the way about
  const X = 3 * (high - low + r + Math.max(...line.map(({ p }) => gap(p, m.p)))), c = norm(cross(n, d)), up = cross(c, n), o = add(flatten(w.o), scale(d, level));
  // (made much bigger and brought back to size: the kernel's round is as near to true as an edge's tolerance, 0.0004 mm, and by that much it goes in
  // and out of the round wall it should just touch, which left strips a thousandth of a millimetre wide)
  const made = (z: number): Shape | null => {
    const rod = (k: number) => K.cylinder(k * z, 4 * X * z, scale(add(o, scale(d, -2 * X)), z), d), q = (i: number, k: number): V3 => scale(add(m.p, add(scale(c, i * X), scale(up, k * X))), z), mid = scale(m.p, z);
    const slope = K.polygon([q(-1, -1), q(1, -1), q(1, 1), q(-1, 1)]).extrude(scale(n, -X * z)), both: Shape = (hole ? rod(r + 2 * X).cut(rod(r)) : rod(r)).fuse(slope); let edge: Edge | null = null, near = 1e-3; for (const k of both.edges) if (!k.degenerated) { const g = away(mid, k); if (g < near) { near = g; edge = k; } }
    const round = edge && standIn(both, [edge], kind, size * z); if (!round) return null; const back = z === 1 ? round : (round.clone() as Shape).scale(1 / z, [0, 0, 0]), under: Shape = block.intersect(back); return under.isNull || !under.faces.length ? null : under;
  };
  let under: Shape | null = null; for (const z of [[64, 8, 1], [32, 4, 1], [16, 128, 2]][again]) { try { under = made(z); } catch { /* not so big */ } if (under) break; } if (!under) return null;
  // (what goes a little way into the wall no higher than what's in front of it)
  const top = Math.max(...under.edges.filter((k) => !k.degenerated).flatMap((k) => [0, 0.25, 0.5, 0.75, 1].map((t) => k.pointAt(t))).filter((p) => (len(flatten(sub(p, w.o))) - r) * (hole ? -1 : 1) > -1e-4).map((p) => dot(p, d))) + 0.02 * size;
  const t = under.split({ origin: add(o, scale(d, top - level)), normal: d, xDir: c }).neg; return t && { t, sides };
}
/** the hole whose rim `w` lies in a flat face `f`, carried on `h` out of it: as wide as it is there, its sides leaning as they do below (a countersink goes on opening) */
function carriedOn(s: Shape, sides: Sides[], f: Face, w: { edges: Edge[] } & Parameters<typeof K.planarFace>[0], h: number): Shape {
  const n = norm(f.normalAt()), leans = new Map<number, V3[]>(); let bore: Shape = (K.planarFace(w).clone().translate(scale(n, -0.15 * h)) as Face).extrude(scale(n, 1.15 * h));
  for (const e of w.edges) {
    const k = sides.find((y) => y.e.isSame(e))?.fs.find((i) => !s.faces[i].isSame(f)); if (k === undefined) continue;
    const p = e.pointAt(0.5), lean = Math.round((Math.asin(Math.max(-1, Math.min(1, dot(norm(s.faces[k].normalAt(p)), n)))) * 180e4) / Math.PI) / 1e4; if (lean > 0.01) leans.set(lean, [...(leans.get(lean) ?? []), p]);
  }
  for (const [lean, ps] of leans) { const walls = bore.faces.filter((g) => ps.some((p) => away(p, g) < 1e-5)); try { bore = taper(bore, walls, n, -lean, w.edges[0].startPoint); } catch { /* (straight up, then) */ } }
  return bore;
}
/** what's taken off (or put in) round a corner tighter than the size: the same outline as along a straight edge, as far as the corner's middle; null: none */
function tipOf(q: Even, kind: BlendKind, size: number): Shape | null {
  const { m, inside, A, B, x } = q, t = q.turn!, u0 = norm(sub(m.p, t.c)), v = x.e.startPoint, out = wayOut(x.e, 0), h0 = dot(sub(v, t.c), t.axis), u = norm(sub(sub(v, t.c), scale(t.axis, h0)));
  const axis: Axis = { o: t.c, d: dot(cross(t.axis, u), out) > 0 ? scale(t.axis, -1) : t.axis }, flat = (off: V3): V2 => [t.r + dot(off, u0), dot(add(sub(m.p, t.c), off), axis.d)];
  const up = 0.1 * Math.max(len(A), len(B)) + small(0.01, size), na = m.a.n, nb = m.b.n, a = flat(A), b = flat(B);
  // (the one that goes past the middle first: or just to it, a round exactly as big as the corner's. That's 0 but for the last digit, one way or the other, and
  // told by its sign two corners in four came out as three creases that meet in a point where a ball should be)
  if (Math.min(a[0], b[0]) > 1e-3 || Math.max(a[0], b[0]) < 1e-3) return null; const [P, Q, np, nq] = a[0] < b[0] ? [A, B, na, nb] : [B, A, nb, na], p = flat(P), g = flat(Q), c = flat(scale(add(A, B), 1 / (1 + Math.cos(q.phi))));
  /** where the line from one place to another comes to the middle */
  const at0 = (i: V2, j: V2): V2 => [0, i[1] + ((j[1] - i[1]) * i[0]) / (i[0] - j[0])], near = inside ? flat([0, 0, 0]) : flat(scale(add(na, nb), up / (1 + dot(na, nb)))), p1 = inside ? p : flat(add(P, scale(np, up)));
  let start = at0(g, p), mid: V2 | null = null;
  if (kind === "fillet") { const w = size * size - c[0] * c[0]; if (!(w > 0)) return null; const z = Math.sqrt(w), old = flat([0, 0, 0]); start = [0, Math.abs(c[1] + z - old[1]) < Math.abs(c[1] - z - old[1]) ? c[1] + z : c[1] - z]; const e = [(start[0] + g[0]) / 2 - c[0], (start[1] + g[1]) / 2 - c[1]], l = Math.hypot(e[0], e[1]); mid = [c[0] + (e[0] / l) * size, c[1] + (e[1] / l) * size]; }
  return turned(axis, (pen) => { let k = pen(near).lineTo(at0(near, p1)).lineTo(start); k = mid ? k.arcTo(g, mid) : k.lineTo(g); if (!inside) k = k.lineTo(flat(add(Q, scale(nq, up)))); return k.close(); }, u, x.e.length / t.r);
}

/**
 * The edges rounded (or bevelled), every one of them as asked; null if that can't be done. `size`: the size they came
 * out at, a hair under what was asked where that would come to a point (a bevel exactly as big as the round it follows).
 */
export function blend(s: Shape, edges: Edge[], kind: BlendKind, size: number): { shape: Shape; size: number } | null {
  // (what's tried on the way is freed as soon as each try is over: a big part's rounds can take dozens)
  const at = (z: number, simple: boolean) => within(() => blendAt(s, edges, kind, z, simple), (r) => [r]);
  if (!isPatient()) { const q = at(size, true); return q && { shape: q, size }; }
  const r = at(size, false); if (r) return { shape: r, size };
  // (what's in the way may be a flat bit too narrow for it, beside a wall: done as if that weren't there)
  const past = within(() => overNarrow(s, edges, kind, size, (full, es) => blendAt(full, es, kind, size)), (q) => [q]); if (past) return { shape: past, size };
  // (a round that ends at a wall can just touch it where a hair less doesn't: there the careful way too)
  const sides = edgeSides(s), walled = stopsOf(s, edges.map((e) => sides.find((x) => x.e.isSame(e))).filter((x): x is Sides => !!x && x.fs.length === 2 && x.fs[0] !== x.fs[1]), sides, kind, size).length > 0;
  for (const k of [0.999, 0.994]) { const q = at(size * k, !walled); if (q) return { shape: q, size: size * k }; }
  return null;
}
/** `simple`: only the kernel's own way */
function blendAt(s: Shape, edges: Edge[], kind: BlendKind, size: number, simple = false): Shape | null {
  const had = [spent, tries]; spent = 0; tries = 0;
  try { const r = blendBy(s, edges, kind, size, simple); if (r) careful.most = Math.max(careful.most, spent); return r; } catch (e) { if (e instanceof Enough) return null; throw e; } finally { [spent, tries] = had; }
}
/** On a part made up of nothing but the faces round a corner. Turned down there, it isn't tried by way of another such part: that would be the same one over again, for ever. */
let inStandIn = false;
function standIn(s: Shape, edges: Edge[], kind: BlendKind, size: number): Shape | null {
  if (inStandIn) return null; inStandIn = true; try { return blend(s, edges, kind, size)?.shape ?? null; } finally { inStandIn = false; }
}
/**
 * Some edges in the order they're best done in, at corners where one that stands out and an inside one meet: null where there are none, or no such order.
 * `loose`: those that meet none of the other kind. They can go at any time, and where they can't go along with the ones they meet they come last, by themselves.
 */
function inTurns(s: Shape, picked: Sides[], sides: Sides[]): { turns: Sides[][]; loose: Set<Sides> } | null {
  const real = realOf(sides), inside = (x: Sides) => meetAt(s, x.e, x.fs).angle > Math.PI, at = cornersOf(picked), all: { of: Sides[]; first: Sides }[] = [], two: { of: Sides[]; first: Sides }[] = [];
  for (const { v, of } of at) {
    if (of.length < 2 || of.every((x) => inside(x) === inside(of[0]))) continue; const there = endingAt(real, v), l = there.length === 3 ? there.filter((x) => inside(x)) : [], odd = l.length === 1 ? l[0] : l.length === 2 ? there.find((x) => !l.includes(x)) : undefined;
    const lone = odd && of.find((x) => x.e.isSame(odd.e)); if (!lone) continue;
    // (all three picked: the odd one, and the two others run on round what it made of the corner. Only one of the two picked: that one, before the odd one,
    // or it would run on round the corner and all along the other, that nobody asked for: one side of a pocket's rim and the upright corner at its end
    // rounded the next side as well, 54 mm of it)
    if (of.length < 3) two.push({ of, first: of.find((x) => x !== lone)! }); else all.push({ of, first: lone });
  }
  /** the turns, given which lot each is in: a lot goes together. null: one would have to come before itself */
  const turns = (lot: Map<Sides, number>, before: Map<Sides, Sides[]>): Sides[][] | null => {
    if (!before.size) return null; const level = new Map<number, number>([...lot.values()].map((k) => [k, 0])), waits = [...before].flatMap(([x, l]) => l.map((y) => [lot.get(x)!, lot.get(y)!]));
    for (let i = 0, more = true; more; i++) { if (i > level.size + 1) return null; more = false; for (const [x, y] of waits) if (level.get(y)! >= level.get(x)!) { level.set(x, level.get(y)! + 1); more = true; } }
    // (all that nothing waits for go together at the end: split up they'd meet at corners half done)
    const last = Math.max(...level.values()), waited = new Set(waits.map(([, y]) => y)); for (const k of level.keys()) if (!waited.has(k)) level.set(k, last);
    return [...new Set(level.values())].sort((a, b) => a - b).map((k) => picked.filter((x) => level.get(lot.get(x)!) === k));
  };
  // (those of a kind that meet at a corner go together, if there's a way: the edge along the top of a rib's slope with the two up its sides. After them
  // it had only half a corner left at each end, and was refused. If there isn't, those that meet round an edge of the other kind still do: what's put in
  // along them meets in a mitre there. The rest just run into one another, and it's the same whichever comes first)
  const lotsOf = (some: (v: V3, l: Sides[]) => boolean) => { const lots = new Map(picked.map((x, i) => [x, i])); for (const { v, of } of at) for (const kind of [true, false]) { const l = of.filter((x) => inside(x) === kind); if (l.length > 1 && some(v, l)) for (const x of l.slice(1)) { const from = lots.get(x)!, to = lots.get(l[0])!; if (from !== to) for (const [y, k] of lots) if (k === from) lots.set(y, to); } } return lots; };
  const ways = [lotsOf(() => true), lotsOf((v, l) => endingAt(real, v).some((y) => inside(y) !== inside(l[0]))), lotsOf(() => false)];
  const waiting = (rules: typeof all) => { const m = new Map<Sides, Sides[]>(); for (const { of, first } of rules) for (const x of of) if (x !== first) m.set(x, [...(m.get(x) ?? []), first]); return m; }, alone = new Set(two.flatMap((c) => c.of.filter((x) => x !== c.first)));
  // (where they can't all be kept to, those with all three picked, but for an odd one that has another end where only one of the two is)
  const loose = new Set(picked.filter((x) => ![...all, ...two].some((c) => c.of.includes(x))));
  for (const rules of [[...all, ...two], all.filter((c) => !alone.has(c.first))]) {
    for (const [n, lots] of ways.entries()) {
      const l = turns(lots, waiting(rules)); if (!l) continue; if (!n) return { turns: l, loose };
      const free = (x: Sides) => loose.has(x) && [...lots].every(([y, k]) => k !== lots.get(x) || loose.has(y)); 
      // (those that touch one another together, each lot of them a turn of its own)
      const lone: Sides[][] = []; for (const x of picked.filter(free)) { const mine = lone.filter((g) => at.some((c) => c.of.includes(x) && c.of.some((y) => g.includes(y)))); for (const g of mine) lone.splice(lone.indexOf(g), 1); lone.push([...mine.flat(), x]); }
      return { turns: [...l.map((q) => q.filter((x) => !free(x))).filter((q) => q.length), ...lone], loose };
    }
  }
  return null;
}
/**
 * Where bevels of both kinds meet, two in inside corners and one along an outside edge (a rib's foot) or the other way about (the end of an L), the kernel
 * puts a flat side across the corner, as other CAD programs do. Put in and cut off one after the other, as a bigger lot has to be, there was a shelf
 * there instead, as wide as the bevel, or the tip of a wedge: what's too much is taken off. How much that is, is made out on a block of nothing but the
 * three faces, both ways.
 */
function facetAt(s: Shape, v: V3, three: Sides[], size: number): Shape | null {
  const ins = three.filter((x) => meetAt(s, x.e, x.fs).angle > Math.PI), lone = ins.length === 1 ? ins[0] : three.find((x) => !ins.includes(x)); if (!ins.length || !lone || ins.length === 3) return null;
  const third = [...new Set(three.flatMap((x) => x.fs))].filter((i) => !lone.fs.includes(i)); if (third.length !== 1 || [...lone.fs, third[0]].some((i) => s.faces[i].geomType !== "PLANE")) return null;
  const [a, b, g] = [...lone.fs, third[0]].map((i) => behindOf(s.faces[i], v, 12 * size)!), block = ins.length === 1 ? a.fuse(b).intersect(g) : a.intersect(b).fuse(g);
  const es = block.edges.filter((e) => !e.degenerated && (gap(e.startPoint, v) < 1e-6 || gap(e.endPoint, v) < 1e-6)); if (es.length !== 3) return null;
  const way = (e: Edge) => wayOutOf(e, gap(e.startPoint, v) < 1e-5 ? 0 : 1), same = (x: Sides) => es.find((e) => dot(way(e), way(x.e)) > 0.9999), into = ins.map(same), out = three.filter((x) => !ins.includes(x)).map(same); if ([...into, ...out].some((e) => !e)) return null;
  const once = raw(block, es, "chamfer", size), put = once && raw(block, into as Edge[], "chamfer", size), left = put && (out as Edge[]).flatMap((e) => again(put, e)), both = put && left?.length ? raw(put, left, "chamfer", size) : null; if (!once || !both) return null;
  const t = both.cut(once); return whole(t) && t.volume() > 1e-3 * size ** 3 && t.solids().length === 1 && Math.abs(both.volume() - once.volume() - t.volume()) < 1e-6 * size ** 3 + 1e-9 * both.volume() ? t : null;
}
function facetsOf(s: Shape, r: Shape, picked: Sides[], sides: Sides[], size: number): Shape {
  const real = realOf(sides); let now = r;
  for (const { v, of } of cornersOf(picked)) {
    if (of.length !== 3 || endingAt(real, v).length !== 3) continue; let t: Shape | null = null; try { t = facetAt(s, v, of, size); } catch { /* as it is, then */ } if (!t) continue;
    try { spend(now); const q: Shape = now.cut(t); if (whole(q) && Math.abs(now.volume() - q.volume() - t.volume()) < 1e-4 * size ** 3 + 1e-8 * now.volume()) now = q; } catch (e) { if (e instanceof Enough) throw e; }
  }
  return now === r ? r : K.unify(now) ?? now;
}
function blendBy(s: Shape, edges: Edge[], kind: BlendKind, size: number, simple: boolean): Shape | null {
  const sides = edgeSides(s), picked = edges.map((e) => sides.find((x) => x.e.isSame(e))).filter((x): x is Sides => !!x && x.fs.length === 2 && x.fs[0] !== x.fs[1]);
  if (!picked.length) { const r = raw(s, edges, kind, size); return r && whole(r) ? r : null; }
  const stops = stopsOf(s, picked, sides, kind, size), line = outlineOf(s, picked, sides), kept = isPatient() ? besides(s, line, sides, kind, size) : [], right = (r: Shape | null, of = picked) => (r && whole(r) && kept.every(({ p, near }) => away(p, r) < near) && sameExtent(s, r) && noSteps(s, r, line, kind, size) && atDepth(r, spotsOf(s, of, kind, size, picked)) && atDepth(r, ballsOf(s, of === picked ? line : outlineOf(s, of, sides), kind, size)) && endsRight(s, r, stops.filter((y) => { const l = (y.of ??= picked.includes(y.x) ? [y.x] : picked.filter((x) => outlineOf(s, [x], sides).includes(y.x))); return of.some((x) => l.includes(x)); }), kind, size) && !hangsOver(s, r, of, kind, size, line) ? r : null);
  // Where edges that stand out and inside corners meet, the odd one goes first and the two others run on round what it made of the corner: a rib's slanted
  // edge, that comes down between two inside corners, before those; the inside corner of a T before the two edges along its top. Asked for them all at
  // once the kernel puts a patch of its own there, another shape at another size: a lump of up to 0.4 R³ at a rib's foot
  const order = kind === "fillet" && isPatient() ? inTurns(s, picked, sides) : null, turns = order?.turns, mixed = !!turns;
  let direct = right(raw(s, edges, kind, size)); if (direct && isPatient() && !(addsUp(s, direct, picked) && (!strayed(s, direct, picked, reachOf(s, picked, kind, size)) || elsewhere(s, direct, picked)))) direct = null;
  const scraps = !!direct && !simple && isPatient() && !clean(s, direct, size);
  if (direct && (simple || (!mixed && !scraps))) {
    // (but where a bevel goes round a corner tighter than itself the kernel puts a cushion, and where it can't go on along a smooth line it runs out
    // somewhere along it: only if there's no better)
    if (simple || !isPatient() || !((kind === "chamfer" && tightCorners(s, line, size)) || !allAlong(s, direct, picked, line))) return direct;
    let own: Shape | null = null; try { own = right(corners(s, picked, kind, size)); } catch { /* not that way */ } return own && elsewhere(s, own, picked) ? own : direct;
  }
  if (simple) return null; const last = direct;
  // ---- in groups of edges that touch
  // (or that a line which runs on smoothly joins: up the side of a rib, round the corner the bracket's own round makes there, and along its foot.
  // The two ends of that done one after another, the second found its edges gone)
  const ends = (x: Sides) => [x.e.startPoint, x.e.endPoint], groups: Sides[][] = [], extra = line.filter((x) => !picked.includes(x));
  for (const x of [...picked, ...extra]) {
    const mine = groups.filter((g) => g.some((y) => ends(x).some((p) => ends(y).some((q) => gap(p, q) < 1e-5)))); if (extra.includes(x) && mine.length < 2) { if (mine.length) mine[0].push(x); else groups.push([x]); continue; }
    for (const g of mine) groups.splice(groups.indexOf(g), 1); groups.push([...mine.flat(), x]);
  }
  if (extra.length) groups.splice(0, groups.length, ...groups.map((g) => g.filter((x) => picked.includes(x))).filter((g) => g.length));
  /** are the edges the picked ones carry on into done too? */
  function allAlong(was: Shape, r: Shape, xs: Sides[], line: Sides[]): boolean { const more = line.filter((x) => !xs.includes(x)); return !more.length || atDepth(r, spotsOf(was, more, kind, size)); }
  let cur = s; const alike = new Map<Shape, Shape>();
  /** some edges (as they're left on `at`): the kernel's way, by the corner itself, or (`apart`) one at a time */
  const step = (at: Shape, xs: Sides[], apart: boolean): Shape | null => {
    const left = at === s ? xs.map((x) => x.e) : xs.flatMap((x) => again(at, x.e)); if (!left.length) return at;
    // (all of them on the part as it was: that's what was refused to begin with)
    const all = at === s && xs.length === picked.length ? null : right(raw(at, left, kind, size), xs);
    const now = at === s ? xs : edgeSides(at).filter((x) => left.some((e) => e.isSame(x.e)) && x.fs.length === 2 && x.fs[0] !== x.fs[1]);
    // (looked at all over here too: with several edges at once the kernel makes one of all flat neighbours, and on an import whose lettering was folded over
    // itself some came out wrong, far from any bevel. Then it's done the other way, which leaves the rest alone)
    if (all && clean(at, all, size) && allAlong(at, all, now, outlineOf(at, now, edgeSides(at))) && elsewhere(at, all, xs)) { alike.set(all, at); return all; }
    const said = refused.get(at) ?? new Set<string>(), key = `own ${kind} ${size} ${now.map((x) => at.edges.findIndex((e) => e.isSame(x.e))).sort((a, b) => a - b)}`; refused.set(at, said);
    let own: Shape | null = null; if (!said.has(key)) try { own = now.length ? right(corners(at, now, kind, size), xs) : null; } catch (e) { if (e instanceof Enough) throw e; /* else not that way */ } if (!own) said.add(key);
    // (it runs on, round a corner an earlier turn made, along an edge nobody picked: then what goes in there, or comes off, as it is on the part before any of it)
    if (at !== s && xs.every((x) => order?.loose.has(x)) && !(own && elsewhere(at, own, xs))) { let first: Shape | null = null; try { first = right(corners(s, xs, kind, size, at), xs); } catch (e) { if (e instanceof Enough) throw e; } if (first && elsewhere(at, first, xs)) own = first; }
    if (own ?? all) return own ?? all;
    if (xs.length === 1 || !apart) return null;
    let r: Shape | null = at; for (const x of xs) { r = step(r, [x], true); if (!r) return null; } return r;
  };
  for (const g of groups) {
    if (cur !== s && atDepth(cur, spotsOf(s, g, kind, size))) continue; // (done already, as part of an earlier group's run)
    const inner = g.filter((x) => meetAt(s, x.e, x.fs).angle > Math.PI), outer = g.filter((x) => !inner.includes(x));
    let done: Shape | null = null;
    // (the wrong way about it's another shape, and so are corners done an edge at a time: before those, the kernel's own)
    // (one at a time only when they won't go together: the last one done has the say at a corner, and the others end there as they can)
    const mine = turns?.map((l) => l.filter((x) => g.includes(x))).filter((l) => l.length) ?? [], rest = mine[mine.length - 1] ?? [], split = [rest.filter((x) => inner.includes(x)), rest.filter((x) => outer.includes(x))].filter((l) => l.length), first = mine.slice(0, -1);
    const orders = inner.length && outer.length ? [...(mine.length > 1 ? [mine, ...(split.length > 1 ? [[...first, ...split], [...first, ...[...split].reverse()]] : [])] : []), ...(mine.length > 1 && last ? [] : [[g], [inner, outer], [outer, inner]])] : [[g]];
    for (const [order, apart] of [...orders.map((o) => [o, false] as const), ...(mine.length > 1 && last ? [] : orders.map((o) => [o, true] as const))]) {
      let r: Shape | null = cur; for (const part of order) { r = step(r, part, apart); if (!r) break; }
      if (r && right(r, g) && (alike.get(r) === cur || elsewhere(cur, r, g))) { done = r; break; }
    }
    if (!done) return last; cur = done;
  }
  function elsewhere(a: Shape, b: Shape, xs: Sides[]): boolean { return !careful.look || sameElsewhere(a, b, runningOn(s, xs.map((x) => x.e)), reachOf(s, xs, kind, size), size); }
  if (kind === "chamfer") { const flat = facetsOf(s, cur, picked, sides, size); if (flat !== cur && right(flat)) cur = flat; }
  return right(cur) && addsUp(s, cur, picked) && elsewhere(s, cur, picked) && (!last || !scraps || clean(s, cur, size)) ? cur : last;
}

/**
 * As many of `rest` as will go along with `must` (every edge round a picked face or body, where one that won't take the
 * size is left out and said so). null when `must` itself won't. `size`: the size they came out at (`blend`).
 */
export function blendMany(s: Shape, must: Edge[], rest: Edge[], kind: BlendKind, size: number): { shape: Shape; skipped: number; size: number } | null {
  return within(() => blendedMany(s, must, rest, kind, size), (r) => [r?.shape]);
}
function blendedMany(s: Shape, must: Edge[], rest: Edge[], kind: BlendKind, size: number): { shape: Shape; skipped: number; size: number } | null {
  const sides = edgeSides(s), free = (e: Edge) => sides.some((x) => x.e.isSame(e) && x.fs.some((i) => s.faces[i].geomType === "BSPLINE_SURFACE"));
  // (an edge on a freeform face — a thread's mouth, on a top that's being rounded — takes as long to be told no as twenty
  // others, and takes every set it's in down with it: those are asked by themselves first)
  const odd = rest.filter(free);
  if (odd.length && rest.length > 1) {
    const quick = within(() => blendAt(s, [...must, ...rest], kind, size, true), (r) => [r]); if (quick) return { shape: quick, skipped: 0, size };
    const out = odd.filter((e) => !within(() => !!blendAt(s, [e], kind, size, true)));
    if (out.length) { const kept = rest.filter((e) => !out.includes(e)); if (!kept.length && !must.length) return null; const r = blendedMany(s, must, kept, kind, size); return r && { ...r, skipped: r.skipped + out.length }; }
  }
  const all = blend(s, [...must, ...rest], kind, size); if (all) return { ...all, skipped: 0 };
  const inner = (e: Edge) => { const x = sides.find((y) => y.e.isSame(e)); return !!x && x.fs.length === 2 && x.fs[0] !== x.fs[1] && meetAt(s, e, x.fs).angle > Math.PI; };
  const keep = [...must]; let best = must.length ? blend(s, must, kind, size)?.shape ?? null : s, skipped = 0; if (!best) return null;
  /** take them along if they'll go; as few tries as it needs: all, the outside edges, the inside corners, halves */
  const take = (l: Edge[]) => {
    if (!l.length) return; const r = keep.length + l.length === must.length + rest.length ? null : blend(s, [...keep, ...l], kind, size); if (r) { keep.push(...l); best = r.shape; return; }
    if (l.length === 1) { skipped++; return; }
    const ins = l.filter(inner), outs = l.filter((e) => !ins.includes(e)), h = l.length >> 1;
    for (const part of ins.length && outs.length ? [outs, ins] : [l.slice(0, h), l.slice(h)]) take(part);
  };
  const groups: Edge[][] = [], ends = (e: Edge) => [e.startPoint, e.endPoint];
  for (const e of rest) { const mine = groups.filter((g) => g.some((y) => ends(e).some((p) => ends(y).some((q) => gap(p, q) < 1e-5)))); for (const g of mine) groups.splice(groups.indexOf(g), 1); groups.push([...mine.flat(), e]); }
  for (const g of groups) take(g);
  return keep.length ? { shape: best, skipped, size } : null;
}

const sidesPicked = (s: Shape, edges: Edge[]): Sides[] => { const sides = edgeSides(s); return edges.map((e) => sides.find((x) => x.e.isSame(e))).filter((x): x is Sides => !!x && x.fs.length === 2 && x.fs[0] !== x.fs[1]); };
/** Did it work, for a size that isn't one number (a radius that changes, two distances)? Every edge gone, by `least` or more, and nothing else (`most`: as far as it reaches). */
export function edgesGone(s: Shape, r: Shape, edges: Edge[], kind: BlendKind, least: number, most = least): boolean {
  const picked = sidesPicked(s, edges); if (!whole(r) || !sameExtent(s, r) || !atDepth(r, spotsOf(s, picked, kind, least).map((x) => ({ ...x, least: x.least * 0.5, most: Infinity })))) return false;
  return !picked.length || !strayed(s, r, picked, reachOf(s, picked, kind, most)) || sameElsewhere(s, r, runningOn(s, edges), reachOf(s, picked, kind, most), most);
}
/** The part after a rounding done some other way round (earlier steps put off till after it), against the part before it. */
export function roundedOnly(s: Shape, r: Shape, edges: Edge[], kind: BlendKind, size: number): boolean {
  return edgesGone(s, r, edges, kind, size) && sameElsewhere(s, r, runningOn(s, edges), reachOf(s, sidesPicked(s, edges), kind, size), size);
}

/**
 * The biggest size those edges do take, rounded down, to say when one asked for is too big; 0 if none. A few quick
 * tries of the kernel's own way; where only the careful way works at all, a rougher answer from fewer.
 */
export function mostFor(s: Shape, edges: Edge[], kind: BlendKind, size: number): number {
  let lo = 0; const down = (z: number) => { const unit = z > 5 ? 0.5 : z > 1 ? 0.1 : z > 0.2 ? 0.05 : 0.01; return +(Math.floor(z / unit + 1e-6) * unit).toFixed(3); };
  const takes = (z: number, simple = false) => within(() => !!blendAt(s, edges, kind, z, simple));
  if (takes(size * 0.05, true)) {
    lo = size * 0.05; let hi = size; for (let i = 0; i < 6; i++) { const m = (lo + hi) / 2; if (takes(m, true)) lo = m; else hi = m; }
  }
  // (what the quick way stops short of, the careful way may still do; on a thread's flank or another freeform face there's
  // only the quick one, a second and more each time)
  if (edgeSides(s).some((x) => x.fs.some((i) => s.faces[i].geomType === "BSPLINE_SURFACE") && edges.some((e) => e.isSame(x.e)))) return down(lo);
  for (const k of [0.9, 0.6, 0.3, 0.1]) if (size * k > lo * 1.15 && takes(size * k)) return down(size * k);
  return down(lo);
}
