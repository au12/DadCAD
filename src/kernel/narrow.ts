// A flat bit too narrow for a round to lie on, between a wall and a side that falls away from it. The top of a rib drawn from a boss's outline is one: the boss
// curves back from where the rib starts, so there's 0.16 mm of flat at the rib's sides, and none at all in its middle, before the slope begins. A round up the corner
// beside the rib ends partly on that and partly on the slope, and one along the rib's top has nowhere to go; no kernel does either. So the slope is carried on up to the
// wall first, as if the flat bit weren't there, the edges are done on that, and what was added is cut level again, unless a round has taken all of it in.
import { K, type Edge, type Shape, type V3 } from "./geom";
import { legOf, reachOf, sameElsewhere, sameExtent, type BlendKind } from "./blend";
import type { Sides } from "./ends";
import { edgeSides, endingAt, meetAt } from "./meets";
import { add, cross, dot, len, norm, scale, sub } from "../core/vec";

interface Narrow { /** its faces (one can be in two pieces) */ gs: number[]; wall: number; falls: number[]; /** its way out, and the falling side's */ n: V3; down: V3; /** the edge it falls away at: a place on it, its way, from where to where */ E: V3; t: V3; lo: number; hi: number; /** towards the wall */ into: V3; wide: number }

const away = (p: V3, s: Parameters<typeof K.distance>[1]): number => { const v = K.vertex(p); try { return K.distance(v, s); } finally { v.delete(); } };

/** those at the picked edges, or at their ends, that are narrower than the round (or bevel) goes along them */
function narrowOnes(s: Shape, picked: Sides[], sides: Sides[], kind: BlendKind, size: number): Narrow[] {
  const real = sides.filter((y) => !y.e.degenerated && y.fs.length === 2 && y.fs[0] !== y.fs[1]), near = new Set(picked.flatMap((x) => [...x.fs, ...[x.e.startPoint, x.e.endPoint].flatMap((v) => endingAt(real, v)).flatMap((y) => y.fs)])), out: Narrow[] = [];
  for (const g of near) {
    const f = s.faces[g]; if (f.geomType !== "PLANE" || f.wires.length !== 1) continue;
    const n = norm(f.normalAt()), other = (x: Sides) => (x.fs[0] === g ? x.fs[1] : x.fs[0]), mine = real.filter((x) => x.fs.includes(g)).map((x) => ({ x, m: meetAt(s, x.e, x.fs) }));
    const ins = mine.filter((q) => q.m.angle > Math.PI + 0.05), walls = new Set(ins.map((q) => other(q.x))); if (walls.size !== 1) continue; const wall = [...walls][0];
    const falling = mine.filter((q) => q.m.angle > Math.PI / 2 + 0.05 && q.m.angle < Math.PI - 0.01 && q.x.e.geomType === "LINE" && s.faces[other(q.x)].geomType === "PLANE"); if (falling.length !== 1) continue;
    const { x, m } = falling[0], E = x.e.startPoint, t = norm(sub(x.e.endPoint, E)), into = (m.a.i === g ? m.a : m.b).into, down = norm(s.faces[other(x)].normalAt());
    const wide = Math.max(...[0, 0.25, 0.5, 0.75, 1].map((k) => away(x.e.pointAt(k), s.faces[wall]))); if (wide > Math.max(...ins.map((q) => legOf(kind, size, 2 * Math.PI - q.m.angle)))) continue;
    // (the other sides run straight towards the wall)
    if (mine.some((q) => q !== falling[0] && !ins.includes(q) && (q.x.e.geomType !== "LINE" || Math.abs(dot(norm(q.x.e.tangentAt(0.5)), into)) < 1 - 1e-6))) continue;
    const at = [0, dot(sub(x.e.endPoint, E), t)], twin = out.find((o) => o.wall === wall && dot(o.n, n) > 1 - 1e-9 && dot(o.down, down) > 1 - 1e-9 && Math.abs(dot(sub(E, o.E), o.n)) < 1e-6 && len(cross(sub(E, o.E), o.t)) < 1e-6);
    if (twin) { const l = [dot(sub(x.e.startPoint, twin.E), twin.t), dot(sub(x.e.endPoint, twin.E), twin.t)]; if (Math.min(...l) > twin.hi + 1e-5 || Math.max(...l) < twin.lo - 1e-5) continue; twin.gs.push(g); twin.falls.push(other(x)); twin.lo = Math.min(twin.lo, ...l); twin.hi = Math.max(twin.hi, ...l); twin.wide = Math.max(twin.wide, wide); continue; }
    out.push({ gs: [g], wall, falls: [other(x)], n, down, E, t, lo: at[0], hi: at[1], into, wide });
  }
  return out;
}

/**
 * Does what's put in along an inside corner hang in the air? Near each end the faces it lies on may stop short of it, at a slope: it stops there too. (Asked for
 * a 2 mm bevel up that corner beside a rib, SMLib ended it level with the flat bit all the way across: a fin 2.4 mm high over the slope, in a part called sound.)
 * Not where another of `all` that are being done meets it, or it runs on smoothly into the next: what's put in along that one is there as well.
 */
export function hangsOver(s: Shape, r: Shape, xs: Sides[], kind: BlendKind, size: number, all = xs): boolean {
  if (!r.contains) return false; const alone = (x: Sides, v: V3) => !all.some((y) => y !== x && !y.e.isSame(x.e) && (len(sub(y.e.startPoint, v)) < 1e-5 || len(sub(y.e.endPoint, v)) < 1e-5));
  return xs.some((x) => {
    const { e, fs } = x; if (e.degenerated || fs.length !== 2 || fs[0] === fs[1]) return false; const m0 = meetAt(s, e, fs); if (m0.angle < Math.PI + 0.05) return false; const L = e.length, leg = legOf(kind, size, 2 * Math.PI - m0.angle);
    const open = [alone(x, e.startPoint), alone(x, e.endPoint)]; return [0.06, 0.3, 0.8].map((k) => Math.min(0.45, (k * leg) / L)).flatMap((t) => [...(open[0] ? [t] : []), ...(open[1] ? [1 - t] : [])]).some((t) => { const m = meetAt(s, e, fs, t); return [[m.a, m.b], [m.b, m.a]].some(([a, b]) => [0.4, 0.7, 0.95].some((k) => { const p = add(m.p, scale(a.into, k * leg)); return away(p, s) > 0.1 * leg && s.contains!(p) === false && r.contains!(add(p, scale(b.into, 0.04 * leg))) === true; })); });
  });
}

/** the narrowest flat face one of the edges lies along that's too narrow for the size, to say which is in the way: how wide it is at most; 0: none */
export function stripBeside(s: Shape, edges: Edge[], kind: BlendKind, size: number): number {
  const sides = edgeSides(s), wide = edges.flatMap((e) => {
    const x = sides.find((y) => y.e.isSame(e)); if (!x || x.fs.length !== 2 || x.fs[0] === x.fs[1]) return []; const a = meetAt(s, x.e, x.fs).angle, leg = legOf(kind, size, a > Math.PI ? 2 * Math.PI - a : a);
    return x.fs.filter((f) => s.faces[f].geomType === "PLANE").map((f) => Math.max(...s.faces[f].edges.filter((k) => !k.degenerated).flatMap((k) => [0, 0.5, 1].map((t) => away(k.pointAt(t), x.e))))).filter((w) => w > 1e-4 && w < leg);
  });
  return wide.length ? Math.min(...wide) : 0;
}

/** the edges done as if those weren't there; null: there are none, or it won't go that way either */
export function overNarrow(s: Shape, edges: Edge[], kind: BlendKind, size: number, blend: (s: Shape, edges: Edge[]) => Shape | null): Shape | null {
  const sides = edgeSides(s), picked = edges.map((e) => sides.find((x) => x.e.isSame(e))).filter((x): x is Sides => !!x && x.fs.length === 2 && x.fs[0] !== x.fs[1]); if (picked.length !== edges.length) return null;
  const all = narrowOnes(s, picked, sides, kind, size); if (!all.length) return null;
  /** the slope carried on over one, so far towards the wall, `more` past its ends and `up` above it as well */
  const over = (w: Narrow, d: number, more = 0, up = 0): Shape => {
    const E = add(w.E, scale(w.t, w.lo - more)), a = add(E, scale(w.into, d)), h = (-d * dot(w.into, w.down)) / dot(w.n, w.down);
    return K.polygon(up ? [E, a, add(a, scale(w.n, h + up)), add(E, scale(w.n, h + up))] : [E, a, add(a, scale(w.n, h))]).extrude(scale(w.t, w.hi - w.lo + 2 * more));
  };
  let full = s; for (const w of all) {
    if (!(dot(w.n, w.down) > 0.05) || !(dot(w.into, w.down) < -0.05)) return null;
    // (a little way into the wall, but not out at its back)
    let t: Shape | null = null; for (const k of [0.25, 0.05]) { const d = w.wide + k * size, q = over(w, d), h = (-d * dot(w.into, w.down)) / dot(w.n, w.down), ends = [w.lo, (w.lo + w.hi) / 2, w.hi].flatMap((l) => [0.02, 0.98].map((u) => add(add(w.E, scale(w.t, l)), add(scale(w.into, d), scale(w.n, u * h))))); if (ends.every((p) => { const i = s.contains?.(p); return i === true || (i === null && away(p, s) < 1e-6); })) { t = q; break; } }
    if (!t) return null; full = full.fuse(t);
  }
  full = K.unify(full) ?? full;
  // the picked edges on that: longer now, some of them; those of the flat bit itself are gone, and the one along the wall is where the slope meets it
  const there = edgeSides(full).filter((y) => !y.e.degenerated && y.fs.length === 2 && y.fs[0] !== y.fs[1]), on = new Set<Edge>(), whole = new Set<Narrow>(), lies = (e: Edge, x: Edge) => [0.3, 0.5, 0.7].every((k) => away(e.pointAt(k), x) < 1e-5);
  const own = (x: Sides) => all.find((w) => x.fs.some((f) => w.gs.includes(f)));
  for (const x of picked) { const w = own(x); if (w && x.fs.includes(w.wall)) whole.add(w); }
  for (const w of whole) {
    const l = there.filter((y) => { const p = y.e.pointAt(0.5); return Math.abs(dot(sub(p, w.E), w.down)) < 1e-5 && away(p, s.faces[w.wall]) < 1e-4 && meetAt(full, y.e, y.fs).angle > Math.PI && dot(sub(p, w.E), w.t) > w.lo - 1e-6 && dot(sub(p, w.E), w.t) < w.hi + 1e-6; }); if (!l.length) return null;
    // (it has to reach past the flat bit all along: a smaller one would stand on nothing)
    const m = meetAt(full, l[0].e, l[0].fs), lean = Math.abs(dot(w.into, w.down)) / Math.hypot(dot(w.into, w.down), dot(w.n, w.down)); if (legOf(kind, size, 2 * Math.PI - m.angle) < w.wide / Math.sqrt(1 - lean * lean) + 1e-6) return null;
    for (const y of l) on.add(y.e);
  }
  for (const x of picked) {
    const w = own(x); if (!w) { const l = there.filter((y) => lies(x.e, y.e)); if (l.length !== 1) return null; on.add(l[0].e); continue; }
    if (x.fs.includes(w.wall)) continue; if (x.fs.some((f) => w.falls.includes(f))) { if (!whole.has(w)) return null; continue; }
    // (its own side: the slope's edge there goes on along it)
    const side = x.fs.find((f) => !w.gs.includes(f))!; if (!picked.some((y) => y !== x && y.fs.includes(side) && y.fs.some((f) => w.falls.includes(f)))) return null;
  }
  let r = on.size ? blend(full, [...on]) : null; if (!r) return null;
  const reach = reachOf(s, picked, kind, size);
  for (const w of all) if (!whole.has(w)) {
    const d = w.wide + 4 * reach, box = over(w, d, 2 * reach, 0.2 * size), bare = box.cut(s); if (bare.isNull || !bare.faces.length) continue; const now: Shape = r!.cut(bare); if (now.isNull || !now.faces.length) return null; r = now;
  }
  r = K.unify(r!) ?? r!;
  const mine = [...edges, ...sides.filter((x) => all.some((w) => x.fs.some((f) => w.gs.includes(f)))).map((x) => x.e)];
  return r.isValid() && r.solids().length === s.solids().length && sameExtent(s, r) && sameElsewhere(s, r, mine, reach + Math.max(...all.map((w) => w.wide)), size) ? r : null;
}
