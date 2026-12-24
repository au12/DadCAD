// Draft: side walls leaned over, so a part comes out of a mould, or a peg finds its hole. Each picked wall turns about the
// line where it meets the neutral plane, until it stands at the angle asked for; the faces round it stay where they are and
// run on to meet it.
//
// SMLib has nothing for this, and the one thing it has (a profile pushed up with leaning sides) only does a whole prism with
// all its sides picked. So a wall is leaned with plain cuts and joins: where it moves into the part, the wedge between
// where it stood and where it's going is taken off; where it moves out, that wedge is added. Beside each wall a strip goes
// with it, as far as its neighbours leave room for (an inside corner opens up in two directions at once). What comes out is
// held to what was asked for: nothing but the old surfaces and the leaned ones, every one of them there, nothing left
// standing where a leaned wall was. If it isn't that, it's refused.
import { K, type Edge, type Face, type Shape, type V2, type V3 } from "./geom";
import { add, cross, dot, len, norm, scale, sub } from "../core/vec";
import { about, edgeSides, meetAt, perp, rimPoints, sweepOf, turned, type Axis, type Meet } from "./meets";

/** a wall that can't be leaned, said in words for the person */
export class CantTaper extends Error {}

const ROOM = 0.5; // how far past where it's needed a tool reaches, where only air or its own wall is
const NEAR = 2e-5; // one corner: how far apart two edges that share it may end

type Trim = (t: Shape) => Shape | null;
/** a surface that ends the part: how far outside it a point is, a tool cut back to one side of it (1 outside, −1 in the part), and whether a face lies on it */
interface Skin { side(p: V3): number; keep(k: 1 | -1): Trim; same(f: Face): boolean }

const some = (t: Shape | null): Shape | null => (t && !t.isNull && t.faces.length ? t : null);
const planeSkin = (n: V3, c: V3): Skin => ({
  side: (p) => dot(sub(p, c), n),
  keep: (k) => (t) => {
    // (a flat-sided tool wholly on one side of it already isn't cut: a plane along its own side is what a cut gets wrong)
    if (t.faces.every((f) => f.geomType === "PLANE")) { const at = t.edges.flatMap((e) => [e.startPoint, e.endPoint]).map((p) => k * dot(sub(p, c), n)); if (at.every((x) => x > -1e-9)) return t; if (at.every((x) => x < 1e-9)) return null; }
    const r = t.split({ origin: c, xDir: perp(n), normal: n }); return some(k > 0 ? r.pos : r.neg);
  },
  same: (f) => f.geomType === "PLANE" && Math.abs(dot(norm(f.normalAt()), n)) > 1 - 1e-10 && Math.abs(dot(sub(f.center, c), n)) < 2e-5,
});
/** turned about `x`: `r0` out at its origin and `slope` more for each mm along it; `out`: 1 with the part inside it (a boss), −1 round it (a hole) */
const roundSkin = (x: Axis, r0: number, slope: number, out: 1 | -1): Skin => ({
  side: (p) => { const { r, z } = about(x, p); return (out * (r - (r0 + slope * z))) / Math.hypot(1, slope); },
  keep: (k) => (t) => {
    // what's inside it, as a solid longer than the tool (as far as its tip, if it has one)
    const [a, b] = t.bbox(), zs = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => about(x, [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]]).z); let z0 = Math.min(...zs) - 1, z1 = Math.max(...zs) + 1;
    const tip = slope ? -r0 / slope : NaN; if (slope > 0) z0 = Math.max(z0, tip + 1e-3); if (slope < 0) z1 = Math.min(z1, tip - 1e-3);
    const inside = k * out < 0; if (!(z1 > z0)) return inside ? null : t;
    const c = turned(x, (pen) => pen([0, z0]).lineTo([r0 + slope * z0, z0]).lineTo([r0 + slope * z1, z1]).lineTo([0, z1]).close(), perp(x.d), 2 * Math.PI);
    return some(inside ? t.intersect(c) : t.cut(c));
  },
  same: (f) => (f.geomType === "CYLINDRE" || f.geomType === "CONE") && [[0.2, 0.1], [0.5, 0.5], [0.8, 0.9]].every(([u, v]) => { const { r, z } = about(x, f.pointOnSurface(u, v)); return Math.abs(r - (r0 + slope * z)) < 5e-5 * (1 + r0 * 0.1); }),
});
/** the surface a face lies on; null for one that isn't flat, a cylinder or a cone */
function skinOf(f: Face): Skin | null {
  const s = f.surface(); if (s.type === "PLANE") return planeSkin(norm(f.normalAt()), f.center);
  if (s.type !== "CYLINDRE" && s.type !== "CONE") return null;
  const x = { o: s.origin, d: norm(s.axis) }, mid = f.pointOnSurface(0.5, 0.5), m = about(x, mid), n = norm(f.normalAt(mid)), nr = dot(n, m.u), slope = s.type === "CYLINDRE" ? 0 : -dot(n, x.d) / nr;
  return roundSkin(x, (s.type === "CYLINDRE" ? s.radius : m.r) - slope * m.z, slope, nr > 0 ? 1 : -1);
}

/**
 * A wall to lean. `k`: how far in it moves for each mm above the neutral plane; `z`: how far up and down from there it reaches;
 * `to`: where it's going. A flat one faces `n`, `h` straight out of the part from it. A round one turns about `x` (its origin on
 * the neutral plane), `r0` out there and `slope` more for each mm up it, `lean` once it's leaned; `out` as in `roundSkin`.
 */
interface Any { f: Face; k: number; z: [number, number]; to: Skin }
interface Flat extends Any { kind: "flat"; n: V3; h: V3 }
interface Round extends Any { kind: "round"; x: Axis; r0: number; slope: number; lean: number; out: 1 | -1 }
type Wall = Flat | Round;

/** can this face be a leaned wall? (flat and not square to the pull, or round about it) */
function leans(f: Face, d: V3): boolean {
  const s = f.surface();
  if (s.type === "PLANE") return Math.abs(dot(norm(f.normalAt()), d)) < 0.999;
  return (s.type === "CYLINDRE" || s.type === "CONE") && Math.abs(dot(norm(s.axis), d)) > 1 - 1e-9;
}
/** the picked walls (their places in `s.faces`) and those that go with them: a rounded corner and the wall beyond it lean together, or they'd part */
export function wallsWith(s: Shape, picked: Face[], d: V3): number[] {
  const faces = s.faces, at = new Map<number, { e: Edge; fs: number[] }[]>();
  for (const x of edgeSides(s)) for (const i of new Set(x.fs)) { const l = at.get(i); if (l) l.push(x); else at.set(i, [x]); }
  const walls = new Set<number>(); faces.forEach((f, i) => { if (picked.some((p) => p.isSame(f))) walls.add(i); });
  const todo = [...walls];
  while (todo.length) {
    const i = todo.pop()!;
    for (const x of at.get(i) ?? []) {
      if (x.e.degenerated || x.fs.length !== 2 || x.fs[0] === x.fs[1]) continue;
      const j = x.fs[0] === i ? x.fs[1] : x.fs[0]; if (walls.has(j)) continue;
      const p = x.e.pointAt(0.5); if (dot(norm(faces[i].normalAt(p)), norm(faces[j].normalAt(p))) < 1 - 5e-7) continue;
      if (!leans(faces[j], d)) throw new CantTaper("That wall runs smoothly into a rounded edge. Taper it before the edge is rounded: drag Draft to before the Fillet in the timeline");
      walls.add(j); todo.push(j);
    }
  }
  return [...walls].sort((a, b) => a - b);
}
function wallOf(f: Face, d: V3, tan: number, N: number): Wall {
  const s = f.surface(), zs = rimPoints(f).map((p) => dot(p, d) - N), z: [number, number] = [Math.min(...zs), Math.max(...zs)];
  if (s.type === "PLANE") {
    const n = norm(f.normalAt()), up = dot(n, d), h = norm(sub(n, scale(d, up)));
    // a point of the wall on the neutral plane: up or down the wall from its middle
    const u = sub(d, scale(n, up)), c0 = f.center, c = add(c0, scale(u, (N - dot(c0, d)) / dot(u, d)));
    return { kind: "flat", f, n, h, k: tan - up / dot(n, h), z, to: planeSkin(norm(add(h, scale(d, tan))), c) };
  }
  if ((s.type === "CYLINDRE" || s.type === "CONE") && Math.abs(dot(norm(s.axis), d)) > 1 - 1e-9) {
    const o = add(s.origin, scale(d, N - dot(s.origin, d))), x: Axis = { o, d }, mid = f.pointOnSurface(0.5, 0.5), m = about(x, mid), n = norm(f.normalAt(mid)), nr = dot(n, m.u), out = nr > 0 ? 1 : -1;
    const slope = s.type === "CYLINDRE" ? 0 : -dot(n, d) / nr, r0 = (s.type === "CYLINDRE" ? s.radius : m.r) - slope * m.z, lean = -out * tan;
    if (r0 + lean * z[0] < 1e-6 || r0 + lean * z[1] < 1e-6) throw new CantTaper(out > 0 ? "A round corner or boss comes to a point before its end at that angle. Try a smaller one" : "A round hole closes up before its end at that angle. Try a smaller one");
    return { kind: "round", f, x, r0, slope, lean, out, k: out * (slope - lean), z, to: roundSkin(x, r0, lean, out) };
  }
  throw new CantTaper(s.type === "CYLINDRE" || s.type === "CONE" ? "A round face can only be tapered along its own axis: pick another pull direction" : "Only flat, round or conical faces can be tapered");
}
const moves = (w: Wall) => Math.max(Math.abs(w.k * w.z[0]), Math.abs(w.k * w.z[1])) > 1e-7;
/** how far a wall moves at most into the part (or out of it), over its height */
const reach = (w: Wall, inwards: boolean) => Math.max(0, ...w.z.map((z) => (inwards ? 1 : -1) * w.k * z));

/**
 * `picked` walls of `s` leaned to `deg` degrees from the pull direction `d` (towards the part's middle going up it), each
 * about the plane through `neutral` square to `d`. Throws `CantTaper` when it can't be done, or doesn't come out right.
 */
export function taper(s: Shape, picked: Face[], d: V3, deg: number, neutral: V3): Shape {
  d = norm(d); const faces = s.faces, N = dot(neutral, d), tan = Math.tan((deg * Math.PI) / 180), ids = wallsWith(s, picked, d);
  const walls = new Map<number, Wall>(ids.map((i) => [i, wallOf(faces[i], d, tan, N)]));
  if (![...walls.values()].some(moves)) return s.clone() as Shape;
  // the kernel's own way first (a whole prism; everything, on OpenCascade), when it gives what was asked for
  try { const q = K.draft(s, ids.map((i) => faces[i]), d, deg, neutral).shape; if (q && !wrong(s, q, walls)) return q; } catch { /* wall by wall */ }
  const sides = edgeSides(s).filter((x) => !x.e.degenerated && x.fs.length === 2 && x.fs[0] !== x.fs[1]), cuts: Shape[] = [], adds: Shape[] = [];
  for (const [i, w] of walls) {
    if (!moves(w)) continue;
    const at = sides.filter((x) => x.fs.includes(i)).map((x) => meetAt(s, x.e, x.fs[0] === i ? x.fs : [x.fs[1], x.fs[0]]));
    // where every edge at a corner goes the same way, what's beside the wall there ends at all of its faces, not only the ones the
    // wall touches (the bevels either side of a bevelled corner)
    const corner = (inwards: boolean) => (p: V3): Trim[] => {
      const here = sides.filter((x) => [x.e.startPoint, x.e.endPoint].some((q) => len(sub(q, p)) < NEAR)), all = new Set(here.flatMap((x) => x.fs)); if (all.size < 4) return [];
      if (!here.every((x) => { const { angle } = meetAt(s, x.e, x.fs); return Math.abs(angle - Math.PI) < 1e-3 || angle > Math.PI === inwards; })) return [];
      return [...all].flatMap((j) => { const k = j === i ? null : walls.get(j)?.to ?? skinOf(faces[j]); return k ? [k.keep(inwards ? 1 : -1)] : []; });
    };
    for (const inwards of [true, false]) if (reach(w, inwards) > 1e-7) (inwards ? cuts : adds).push(...(w.kind === "flat" ? flatTools(w, at, walls, faces, d, N, inwards, corner(inwards)) : roundTools(w, at, walls, faces, inwards, corner(inwards))));
  }
  let r = s;
  for (const t of cuts) r = r.cut(t);
  for (const t of adds) r = r.fuse(t);
  const no = wrong(s, r, walls); if (no) throw new CantTaper(no);
  return r;
}

const CURVED = "That wall runs into a face Draft can't follow yet. Taper it before that face is made";
/**
 * What an edge of a leaning wall asks for. `h`: straight out of the part from the wall there; `d` and `N` give how far the wall
 * moves there. `past`: the wedge straight behind (or in front of) the wall reaches over the neighbour, so has to stop at it;
 * `wide`: how far the wedge goes on beside the wall (0: not at all); `stop`: where that has to end, if anywhere.
 */
function beside(w: Wall, m: Meet, walls: Map<number, Wall>, faces: Face[], h: (p: V3) => V3, height: (p: V3) => number, inwards: boolean): { past: Trim | null; wide: number; stop: Trim | null; skin: Skin | null } | null {
  const j = m.b.i, g = walls.get(j), G = faces[j], convex = m.angle < Math.PI, sign = inwards ? 1 : -1;
  if (Math.abs(m.angle - Math.PI) < 1e-3) return null; // (they lean together, and part along the line between them)
  // how the neighbour runs from the wall: straight on behind it (0), under it, or away from it
  const gs = [0.08, 0.5, 0.83].map((t) => { const p = m.e.pointAt(t); return dot(norm(G.normalAt(p)), h(p)); }), gh = gs.reduce((a, b) => (Math.abs(b) > Math.abs(a) ? b : a)), shifts = !!g && moves(g);
  // (a round one that's square to the wall where they meet curves away behind it, unless it runs straight that way)
  const gs0 = G.surface(), h0 = h(m.p), straight = gs0.type === "PLANE" || (gs0.type === "CYLINDRE" && Math.abs(dot(norm(gs0.axis), h0)) > 1 - 1e-9);
  if (Math.abs(gh) < 1e-7 && !shifts && straight) return null;
  // inside corners aren't cut past the neighbour, outside ones not filled past it
  const need = inwards ? !convex : convex, skin = g ? g.to : skinOf(G); if (need && !skin) throw new CantTaper(CURVED);
  const stop = need ? skin!.keep(sign) : null, was = need ? skinOf(G) : null;
  let past: Trim | null = null;
  if (need && [0, 0.5, 1].some((t) => { const p = m.e.pointAt(t), by = w.k * height(p); return sign * by > 1e-9 && -sign * skin!.side(add(p, scale(h(p), -by))) > 1e-9; })) {
    if (rimPoints(w.f).some((p) => -sign * was!.side(p) > 1e-6)) throw new CantTaper("That wall runs round a slanting face, which Draft can't follow yet. Taper it before that face is made");
    past = stop;
  }
  const on = inwards ? (convex ? gh > 1e-9 : shifts || gh < -1e-9) : convex ? shifts || gh < -1e-9 : gh > 1e-9;
  let wide = 0;
  if (on) {
    const lateral = Math.abs(dot(m.b.n, m.a.into)); if (lateral < 1e-3) throw new CantTaper("Two of those faces are almost in line with one another, which Draft can't follow");
    wide = ((g ? reach(g, inwards) : 0) + 1.3 * reach(w, inwards) * Math.abs(gh)) / lateral + ROOM;
  }
  return { past, wide, stop, skin };
}

/**
 * The wedges between a flat wall and where it's going, on one side of it: under the wall itself, and in a strip beside each
 * edge where the part goes on past what's straight behind (or in front of) the wall.
 */
function flatTools(w: Flat, at: Meet[], walls: Map<number, Wall>, faces: Face[], d: V3, N: number, inwards: boolean, corner: (p: V3) => Trim[]): Shape[] {
  const far = reach(w, inwards) + ROOM, go = scale(w.h, inwards ? -far : far), split = w.to.keep(inwards ? 1 : -1), out: Shape[] = [];
  const make = (base: Face, trims: (Trim | null)[]) => { let t: Shape | null = split(base.extrude(go)); for (const cut of trims) if (cut) t = t && cut(t); if (t) out.push(t); };
  const main: Trim[] = [], strips: { a: V3; b: V3; mout: V3; wide: number; /** how far inside the edge it starts */ back: number; stop: Trim | null }[] = [], fill = new Set<number>(), wires = w.f.wires, outer = w.f.outerWire(), stops = new Map<Meet, Trim>();
  for (const m of at) {
    const b = beside(w, m, walls, faces, () => w.h, (p) => dot(p, d) - N, inwards); if (!b) continue; if (b.stop) stops.set(m, b.stop);
    const loop = outer.edges.some((e) => e.isSame(m.e)) ? -1 : wires.findIndex((x) => x.edges.some((e) => e.isSame(m.e)));
    // round a hole's rim, or something standing on the wall: filled in, and cut back to the face there
    if (loop >= 0 && (m.e.geomType !== "LINE" || faces[m.b.i].geomType !== "PLANE")) { if (b.wide || b.past) fill.add(loop); if (b.stop) main.push(b.stop); continue; }
    if (b.past) main.push(b.past);
    if (!b.wide) continue;
    // (a curved edge that's nearly straight — a leaning wall beside a cone — from a little inside its chord)
    const p = m.e.startPoint, q = m.e.endPoint, bow = m.e.geomType === "LINE" ? 0 : Math.max(...[0.1, 0.3, 0.5, 0.7, 0.9].map((t) => { const v = sub(m.e.pointAt(t), p), u = norm(sub(q, p)); return len(sub(v, scale(u, dot(v, u)))); }));
    if (bow > 0.1 * len(sub(q, p)) || len(sub(q, p)) < 1e-6) throw new CantTaper(CURVED);
    strips.push({ a: p, b: q, mout: scale(m.a.into, -1), wide: b.wide + bow, back: bow ? 1.2 * bow + 0.02 : 0, stop: b.stop });
  }
  const inner = wires.filter((x) => !x.edges.some((e) => outer.edges.some((o) => o.isSame(e))));
  make(!fill.size ? w.f : fill.size === inner.length ? w.f.filled() : K.planarFace(outer, inner.filter((x) => !fill.has(wires.indexOf(x)))), main);
  // a strip's ends run on with the wall's next edge, so they lie in the face beyond it; where that leans, it's cut back to it
  const end = (p: V3, st: { a: V3; b: V3; mout: V3; wide: number }): { run: V3; stop: Trim | null } => {
    const has = (e: Edge, q: V3) => [e.startPoint, e.endPoint].some((x) => len(sub(x, q)) < NEAR);
    for (const m of at) {
      if (!has(m.e, p) || (m.e.geomType === "LINE" && has(m.e, st.a) && has(m.e, st.b)) || faces[m.b.i].geomType !== "PLANE") continue;
      const v = norm(cross(w.n, m.b.n)), k = dot(v, st.mout); if (Math.abs(k) > 1e-3) return { run: scale(v, st.wide / k), stop: stops.get(m) ?? null };
    }
    return { run: scale(st.mout, st.wide), stop: null };
  };
  const ends = strips.map((st) => { const a = end(st.a, st), b = end(st.b, st); return { st, ea: a.run, eb: b.run, stops: [st.stop, a.stop, b.stop, ...corner(st.a), ...corner(st.b)] }; });
  for (const { st, ea, eb, stops } of ends) {
    // (ends that lean towards one another may meet before it's that wide)
    const k = -st.back / st.wide, along = sub(st.b, st.a), L = len(along), shut = dot(sub(ea, eb), along) / L, meet = shut > L * (1 - 1e-9) ? L / shut : 0, foot = [add(st.a, scale(ea, k)), add(st.b, scale(eb, k))];
    make(K.polygon(meet ? [...foot, add(st.a, scale(ea, meet))] : [...foot, add(st.b, eb), add(st.a, ea)]), stops);
  }
  // two strips at one corner leave the piece beyond both
  ends.forEach((A, i) => ends.slice(i + 1).forEach((B) => {
    for (const [p, x] of [[A.st.a, A.ea], [A.st.b, A.eb]]) for (const [q, y] of [[B.st.a, B.ea], [B.st.b, B.eb]])
      if (len(sub(p, q)) < NEAR && len(cross(x, y)) > 1e-6) make(K.polygon([p, add(p, x), add(add(p, x), y), add(p, y)]), [A.st.stop, B.st.stop]);
  }));
  return out;
}

/** the ring between a round wall and where it's going, on one side of it: as much of a turn as the wall takes up, and a little on past an edge where the part goes on */
function roundTools(w: Round, at: Meet[], walls: Map<number, Wall>, faces: Face[], inwards: boolean, corner: (p: V3) => Trim[]): Shape[] {
  const sign = inwards ? 1 : -1, { x } = w, all: Trim[] = [], more: { from: V3; angle: number; stops: (Trim | null)[] }[] = []; let [z0, z1] = w.z;
  const h = (p: V3) => scale(about(x, p).u, w.out), height = (p: V3) => about(x, p).z, rim = rimPoints(w.f, 241), arc = sweepOf(x, rim, w.f.pointOnSurface(0.5, 0.5), 0.05);
  for (const m of at) {
    if (Math.abs(m.angle - Math.PI) < 1e-3 || Math.abs(Math.abs(dot(m.b.n, x.d)) - 1) < 1e-9) continue; // (a wall or a corner that leans with it; a flat top or foot, where the ring just ends)
    const b = beside(w, m, walls, faces, h, height, inwards); if (!b) continue;
    const [e0, e1] = [m.e.startPoint, m.e.endPoint], g0 = about(x, e0), g1 = about(x, e1);
    if (Math.abs(g1.z - g0.z) > 2 * len(sub(scale(g1.u, g1.r), scale(g0.u, g0.r)))) {
      // an edge up its side (a flat cut into it): on past it from whichever of its ends is further round
      const straight = m.e.geomType === "LINE"; if (b.past || (!straight && b.stop)) all.push(b.stop!);
      if (b.wide) {
        const t = cross(x.d, g0.u), way = dot(m.a.into, cross(x.d, about(x, m.p).u)) < 0 ? 1 : -1, u = Math.sign(dot(g1.u, t)) === way ? g0.u : g1.u, angle = Math.min(1.2, b.wide / Math.max(1e-3, Math.min(g0.r, g1.r)) + Math.abs(dot(g1.u, t)) * 1.1), c = Math.cos(angle), s = Math.sin(angle);
        more.push({ from: way > 0 ? u : add(scale(u, c), scale(cross(x.d, u), -s)), angle, stops: [b.stop, ...corner(e0), ...corner(e1)] });
      }
      continue;
    }
    // a slanting or bevelled end: the ring runs on past it, and stops at it where it has to
    const nz = Math.abs(dot(m.b.n, x.d)), on = nz > 1e-3 ? Math.min(reach(w, inwards) * Math.sqrt(1 - nz * nz) / nz, 50) + ROOM : ROOM;
    const zs = Array.from({ length: 9 }, (_, i) => height(m.e.pointAt(i / 8)));
    if (Math.max(...zs) > w.z[1] - 1e-6) z1 = Math.max(z1, w.z[1] + on); if (Math.min(...zs) < w.z[0] + 1e-6) z0 = Math.min(z0, w.z[0] - on);
    if (b.stop) all.push(b.stop);
  }
  // only where it moves this way: from the neutral plane up, or down
  const a = w.k * sign > 0 ? Math.max(0, z0) : z0, b = w.k * sign > 0 ? z1 : Math.min(0, z1); if (!(b - a > 1e-7)) return [];
  const p = (slope: number, z: number): V2 => [w.r0 + slope * z, z], q = [p(w.slope, a), p(w.slope, b), p(w.lean, b), p(w.lean, a)].filter((v, i, l) => { const o = l[(i + 1) % 4]; return Math.hypot(v[0] - o[0], v[1] - o[1]) > 1e-9; });
  if (q.length < 3) return []; if (q.some((v) => v[0] < 1e-6)) throw new CantTaper("A round wall comes to a point just past its end at that angle. Try a smaller one");
  const out: Shape[] = [];
  for (const { from, angle, stops } of [{ ...arc, stops: [] as (Trim | null)[] }, ...more]) {
    let t: Shape | null = turned(x, (pen) => { let k = pen(q[0]); for (const v of q.slice(1)) k = k.lineTo(v); return k.close(); }, from, angle);
    for (const cut of [...all, ...stops]) if (cut) t = t && cut(t);
    if (t) out.push(t);
  }
  return out;
}

/** what's wrong with a leaned part, in words for the person; null when it's what was asked for */
function wrong(s: Shape, r: Shape, walls: Map<number, Wall>): string | null {
  const bad = "Draft couldn't make that cleanly. Try a smaller angle, or fewer faces at once";
  if (r.isNull || !r.faces.length || r.hasOpenShell() || !r.isValid() || r.solids().length !== s.solids().length) return bad;
  const old = s.faces.flatMap((f, i): { same: (f: Face) => boolean }[] => { const w = walls.get(i); return w && moves(w) ? [] : [skinOf(f) ?? { same: (g) => g.geomType === f.geomType }]; });
  const to = [...walls.values()].filter(moves).map((w) => w.to), seen = new Set<unknown>();
  for (const f of r.faces) { const on = [...old, ...to].filter((k) => k.same(f)); if (!on.length) return bad; for (const k of on) seen.add(k); }
  if (to.some((k) => !seen.has(k))) return "A wall is gone at that angle. Try a smaller one";
  if (old.some((k) => !seen.has(k))) return "At that angle a wall runs right over one of the faces beside it. Try a smaller one";
  return null;
}
