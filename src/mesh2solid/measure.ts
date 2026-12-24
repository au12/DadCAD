// A built solid measured from its own triangles. The mesh import checks every candidate against the mesh's surface,
// which means meshing it finely anyway; its volume and area come from those same triangles in milliseconds, where the
// kernel integrates them in seconds on a big imported solid (2 s for the volume of a 250-face solid, twice a round).
//
// The triangles' corners lie on the true surface and their middles cut across curves by at most the meshing
// tolerance, so the volume is a little short on rounded outsides and a little over on rounded insides — far inside the
// checks it's used for, and the same error both sides of a comparison of two solids meshed alike.
import type { Shape } from "../kernel/geom";

export interface Measured {
  /** the triangles (corners welded per face, as the kernel gives them), and which run of corners in `F` is each face */
  V: ArrayLike<number>; F: ArrayLike<number>; groups: { start: number; count: number }[];
  volume: number; area: number;
  /** the tolerance it was meshed to */
  mt: number;
}

const memo = new WeakMap<Shape, Map<number, Measured>>();

/** the solid meshed to `mt` (finely by angle too: a small face meshed coarsely is only its edges), measured once */
export function measure(shape: Shape, mt: number): Measured {
  let byTol = memo.get(shape);
  const hit = byTol?.get(mt);
  if (hit) return hit;
  const tm = shape.mesh({ tolerance: mt, angularTolerance: 0.15 });
  const V = tm.vertices, F = tm.triangles;
  let vol = 0, area = 0;
  for (let t = 0; t < F.length; t += 3) {
    const a = 3 * F[t], b = 3 * F[t + 1], c = 3 * F[t + 2];
    const ax = V[a], ay = V[a + 1], az = V[a + 2];
    const bx = V[b], by = V[b + 1], bz = V[b + 2];
    const cx = V[c], cy = V[c + 1], cz = V[c + 2];
    // (the signed volume of the tetrahedron to the origin; the cross product's length for the area)
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    area += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
  }
  vol /= 6; area /= 2;
  // (a mesh that came out empty or inside out says nothing: ask the kernel then)
  if (!(vol > 0) || !Number.isFinite(vol)) { try { vol = shape.volume(); } catch { vol = NaN; } }
  const out: Measured = { V, F, groups: tm.faceGroups, volume: vol, area, mt };
  if (!byTol) memo.set(shape, (byTol = new Map()));
  byTol.set(mt, out);
  return out;
}

/** how far two triangle volumes of solids with this much surface can differ when they're the same solid, meshed apart
 *  (each face's chords cut across its curve by up to `mt`, and two meshings of one face needn't cut alike) */
export function facetSlack(area: number, mt: number) { return 0.5 * area * mt; }
