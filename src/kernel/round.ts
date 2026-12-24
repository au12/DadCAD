// A hole or a round post made wider or narrower where it is, along exactly its own length: floors, counterbore steps and
// whatever opens into it stay where they are. Push/Pull on a round face, and the sizes of a test print (trial.ts).
import type { Face, Shape, Surface } from "./geom/api";
import { K } from "./geom";
import type { Vec3 } from "../core/types";

type Cylinder = Extract<Surface, { type: "CYLINDRE" }>;
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** all of one hole or post: its middle line from end to end, whatever the number of faces it's in */
export interface Round { base: Vec3; axis: Vec3; r: number; length: number; internal: boolean; /** how much of the way round it goes, along all of it (1: all) */ whole: number }

/** the hole or post a round face is (part) of; null for any other face */
export function roundOf(shape: Shape, face: Face): Round | null {
  const s = face.surface(); if (s.type !== "CYLINDRE") return null;
  const l = Math.hypot(...(s.axis as Vec3)), a = (s.axis as Vec3).map((x) => x / l) as Vec3, o = s.origin as Vec3;
  // every round face on the same line, the same size and the same way out
  const on: { from: number; to: number; area: number; mine: boolean }[] = [];
  for (const f of shape.faces) {
    if (f.geomType !== "CYLINDRE") continue;
    const c = f.surface() as Cylinder, d = sub(c.origin as Vec3, o), k = dot(d, a), way = dot(c.axis as Vec3, a) / Math.hypot(...(c.axis as Vec3));
    if (Math.abs(c.radius - s.radius) > 1e-6 || c.internal !== s.internal || Math.abs(Math.abs(way) - 1) > 1e-9 || Math.hypot(d[0] - k * a[0], d[1] - k * a[1], d[2] - k * a[2]) > 1e-6) continue;
    const ends = [k + way * c.axialMin, k + way * c.axialMax];
    on.push({ from: Math.min(...ends), to: Math.max(...ends), area: f.area(), mine: f.isSame(face) });
  }
  if (!on.some((x) => x.mine)) on.push({ from: s.axialMin, to: s.axialMax, area: face.area(), mine: true });
  // the run of them this one is in: further along the same line, past a gap, is another hole
  on.sort((x, y) => x.from - y.from);
  let run: typeof on = [], end = -Infinity;
  for (const x of on) {
    if (x.from > end + 1e-6) { if (run.some((y) => y.mine)) break; run = []; end = -Infinity; }
    run.push(x); end = Math.max(end, x.to);
  }
  const lo = run[0].from, area = run.reduce((t, x) => t + x.area, 0), length = end - lo;
  return { base: o.map((x, i) => x + lo * a[i]) as Vec3, axis: a, r: s.radius, length, internal: s.internal, whole: area / (2 * Math.PI * s.radius * length) };
}

/** its surface moved out of the material by `d` (negative: into it): a hole narrower, a post thicker */
export function pushRound(shape: Shape, w: Round, d: number): Shape {
  const r = w.internal ? w.r - d : w.r + d, rod = (x: number) => K.cylinder(x, w.length, w.base, w.axis) as Shape;
  if (!(r > 0.01)) throw new Error(w.internal ? "That closes the hole up" : "That leaves nothing of it");
  if (w.whole < 0.6) throw new Error("That's a rounded edge, not a hole or a round post. Change the fillet's radius instead");
  if (d < 0) return (w.internal ? shape.cut(rod(r)) : shape.cut(rod(w.r + 1).cut(rod(r)) as Shape)) as Shape;
  // material put on is a ring, and would wall up whatever opens into the side
  if (w.whole < 0.985) throw new Error(`Something else opens into the side of this ${w.internal ? "hole" : "post"}. Change its size in the step that made it`);
  return shape.fuse((w.internal ? rod(w.r).cut(rod(r)) : rod(r).cut(rod(w.r))) as Shape) as Shape;
}
