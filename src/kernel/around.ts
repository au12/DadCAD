// What's round a round face, for the steps that go all the way round one (a thread, a knurl): whether the face does, and
// what else of the part stands beside it or grows out of it.
//
// They used to put a whole threaded (or knurled) rod in the place of whatever was there, and clear 2 mm all round first: teeth
// stood across a flat, a keyway or a cross hole, and a boss in a pocket had its thread cut a groove in the pocket's wall.
import { K, type Face, type Frame, type Shape, type V3 } from "./geom";
import { add, cross, dot, scale, sub } from "../core/vec";
import { rimPoints } from "./meets";

const TAU = 2 * Math.PI;
/** how near something stands before it's taken for part of the rod itself, mm */
const BESIDE = 0.02;
/** how far out the way is cleared where nothing stands in it, mm */
const REACH = 2;

/** a stretch of the turn and of the length: angles from the frame's x, heights along its z */
export interface Patch { from: number; to: number; z0: number; z1: number }
export interface Around {
  /** the face goes all the way round, end to end: no flat, keyway, slit, cross hole or slanted end in this stretch */
  whole: boolean;
  /** how much of a turn it goes, radians */
  turn: number;
  /** is the face there, at this angle and height? */
  on: (angle: number, z: number) => boolean;
  /** how far out from the face nothing else is met, mm */
  clear: number;
  /** where the part carries on outward from it: a plate a rod lies on, a rib along it, an arm */
  under: Patch[];
}

/** angle and height of a point about a frame's z */
const place = (f: Frame, p: V3): [number, number, number] => {
  const v = sub(p, f.origin), y = cross(f.normal, f.xDir), a = dot(v, f.xDir), b = dot(v, y);
  return [Math.atan2(b, a), dot(v, f.normal), Math.hypot(a, b)];
};

/**
 * Look round a round face. `f`: its axis is the frame's z, and the stretch asked about runs from z = 0 to `len`.
 * `beside`: look for what stands beside a rod too (a boolean; a hole has no need of it).
 */
export function around(s: Shape, face: Face, f: Frame, len: number, beside: boolean): Around {
  const own = face.surface(); if (own.type !== "CYLINDRE") throw new Error("Not a round face");
  // every face of the same cylinder that reaches into the stretch (a rod can be made of two halves)
  const mates = s.faces.filter((x) => {
    if (x.geomType !== "CYLINDRE") return false;
    const c = x.surface(); if (c.type !== "CYLINDRE" || c.internal !== own.internal || Math.abs(c.radius - own.radius) > 1e-4) return false;
    const [, , off] = place(f, c.origin); return off < 1e-4 && Math.abs(Math.abs(dot(c.axis, f.normal)) - 1) < 1e-8;
  });
  // their outline, unrolled: sides two of them share (and seams) aren't part of it
  const edges = mates.flatMap((x) => x.edges.filter((e) => !e.degenerated && !e.isSeamOf(x))), rim = edges.filter((e) => edges.filter((o) => o.hashCode === e.hashCode && o.isSame(e)).length === 1);
  let whole = true; const lines: [number, number][][] = [];
  for (const e of rim) {
    const pts: [number, number][] = []; let last = 0;
    for (let i = 0; i <= 72; i++) { const [a, z] = place(f, e.pointAt(i / 72)); last = i ? a + TAU * Math.round((last - a) / TAU) : a; pts.push([last, z]); }
    lines.push(pts);
    const zs = pts.map((p) => p[1]), lo = Math.min(...zs), hi = Math.max(...zs);
    if (hi > 1e-3 && lo < len - 1e-3) whole = false;
  }
  // straight up from a place on the face its outline is crossed an odd number of times
  const on = (angle: number, z: number): boolean => {
    let odd = false;
    for (const l of lines) for (let i = 1; i < l.length; i++) {
      const [a0, z0] = l[i - 1], [a1, z1] = l[i]; if (a0 === a1) continue;
      const a = angle + TAU * Math.ceil((Math.min(a0, a1) - angle) / TAU); // the first turn at or past the near end
      if (a < Math.max(a0, a1) && z0 + ((z1 - z0) * (a - a0)) / (a1 - a0) > z) odd = !odd;
    }
    return odd;
  };
  let turn = TAU;
  if (!whole) { let n = 0; for (let i = 0; i < 180; i++) if ([0.1, 0.3, 0.5, 0.7, 0.9].some((t) => on(((i + 0.5) * TAU) / 180, len * t))) n++; turn = (n / 180) * TAU; }

  let clear = REACH; const under: Patch[] = [];
  if (beside) {
    const r = own.radius, axis = K.line(f.origin, add(f.origin, scale(f.normal, len)));
    let near: Shape[]; try { near = s.intersect(K.circle2(r + REACH).cut(K.circle2(r + BESIDE)).extrude(f, len)).solids(); } catch { near = []; clear = BESIDE; }
    for (const l of near) {
      const gap = K.distance(l, axis) - r;
      if (gap > BESIDE + 1e-3) { clear = Math.min(clear, gap / 2); continue; }
      const at = l.faces.flatMap((x) => rimPoints(x, 49)).map((p) => place(f, p)), as = at.map((p) => p[0]).sort((p, q) => p - q), zs = at.map((p) => p[1]);
      // the widest stretch without any of its points is where it isn't
      let free = as[0] + TAU - as[as.length - 1], from = as[0], to = as[as.length - 1];
      for (let i = 1; i < as.length; i++) if (as[i] - as[i - 1] > free) { free = as[i] - as[i - 1]; from = as[i]; to = as[i - 1] + TAU; }
      if (free < 0.15) { from = 0; to = TAU; }
      under.push({ from, to, z0: Math.min(...zs), z1: Math.max(...zs) });
    }
  }
  return { whole, turn, on, clear, under };
}

/** the solid over a patch, from the axis out past `r` */
export function sector(p: Patch, f: Frame, r: number): Shape {
  const h = p.z1 - p.z0, base: Frame = { ...f, origin: add(f.origin, scale(f.normal, p.z0)) };
  if (p.to - p.from > TAU - 1e-6) return K.circle2(r + 1).extrude(base, h);
  const n = Math.max(1, Math.ceil((p.to - p.from) / 1)), R = (r + 1) / Math.cos((p.to - p.from) / n / 2);
  let pen = K.pen([0, 0]); for (let i = 0; i <= n; i++) { const a = p.from + ((p.to - p.from) * i) / n; pen = pen.lineTo([R * Math.cos(a), R * Math.sin(a)]); }
  return pen.close().extrude(base, h);
}
