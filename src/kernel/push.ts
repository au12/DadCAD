// Push/Pull, pushed in. Where the sides stand square to the face, its outline cut straight in is all there is to it. Where
// one leans or winds (a cone, a wall with draft on it, a thread), the sides carry on down, as in SolidWorks and Fusion: a
// cone's top comes down to a wider one, a threaded rod just gets shorter. Cut straight in instead, as it was until v0.28,
// whatever reaches past the outline lower down was left standing round it: a rim round the cone's new top, and slivers of
// the thread, which the kernel spent two minutes on before it refused.
import { K, within, type Face, type Shape, type V3 } from "./geom";
import { add, cross, dot, norm, scale, sub } from "../core/vec";

/** does all of this side run straight along `n`? */
function upright(g: Face, n: V3): boolean {
  for (const u of [0.04, 0.35, 0.65, 0.96]) for (const v of [0.04, 0.35, 0.65, 0.96]) if (Math.abs(dot(g.normalAt(g.pointOnSurface(u, v)), n)) > 1e-6) return false;
  return true;
}
/** a frame's box round a shape: how far it reaches along x, y and n (its corners' and edges' reach, so not beyond it) */
function reach(s: Shape, axes: V3[], from: V3): [V3, V3] {
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  const m = s.displayMesh({ tolerance: 0.05, angularTolerance: 0.3 }).vertices;
  for (let i = 0; i < m.length; i += 3) for (let k = 0; k < 3; k++) { const c = dot(sub([m[i], m[i + 1], m[i + 2]], from), axes[k]); lo[k] = Math.min(lo[k], c); hi[k] = Math.max(hi[k], c); }
  return [lo, hi];
}
/**
 * `s` with its flat face `f` (outward normal `n`) pushed `h` in along its own sides. null where the outline cut straight in is
 * what's meant: every side is upright, or the sides don't make a piece of their own down to there (the part goes on beside the
 * face, or one of them ends before).
 */
export function pushedAlong(s: Shape, f: Face, n: V3, h: number): Shape | null {
  const mine = new Set(f.edges.map((e) => e.hashCode)), sides = s.faces.filter((g) => !g.isSame(f) && g.edges.some((e) => mine.has(e.hashCode)));
  if (!sides.length || sides.every((g) => upright(g, n))) return null;
  const x = norm(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)), axes = [x, cross(n, x), n], top = f.center, to = add(top, scale(n, -h));
  const up = (p: V3) => dot(sub(p, top), n), flat = (g: Face, at: number) => g.geomType === "PLANE" && Math.abs(Math.abs(dot(g.normalAt(), n)) - 1) < 1e-9 && Math.abs(up(g.center) - at) < 1e-6;
  return within(() => {
    const { pos, neg } = s.split({ origin: to, xDir: x, normal: n });
    if (!pos || !neg || pos.isNull || neg.isNull) return null;
    const pieces = pos.solids(), size = f.area();
    // the piece under the face: nothing on it but the face, its sides and the cut
    const under = pieces.filter((p) => p.faces.some((g) => flat(g, 0) && Math.abs(g.area() - size) < 1e-6 * size && dist(g.center, top) < 1e-6 * (1 + h)));
    if (under.length !== 1) return null;
    const own = under[0].faces.filter((g) => !flat(g, -h));
    if (own.filter((g) => flat(g, 0)).length !== 1 || own.length > sides.length + 1) return null;
    const [lo, hi] = reach(under[0], axes, top); if (hi[2] > 1e-6) return null;
    if (pieces.length === 1) return neg;
    // something else reaches as high: only what's under the face is taken off
    const room = 1, box: [V3, V3] = [[lo[0] - room, lo[1] - room, -h], [hi[0] + room, hi[1] + room, room]];
    for (const p of pieces) if (p !== under[0]) { const [a, b] = reach(p, axes, top); if ([0, 1, 2].every((k) => a[k] < box[1][k] && b[k] > box[0][k])) return null; }
    const [X, Y] = axes, tool = K.boxBetween(box[0], box[1]).transform([[X[0], Y[0], n[0]], [X[1], Y[1], n[1]], [X[2], Y[2], n[2]]], top);
    return s.cut(tool);
  }, (r) => [r]);
}
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
