// Stand it square: a part saved tilted (turned to print without supports, or just exported at an angle) set back with
// its main faces on the axes. Read from the flat faces found: the biggest direction they share goes to the nearest
// axis, and the biggest one square to it to the next — one turn that leaves the part as it was drawn.
import type { Prepared } from "./convert";
import { type V3, cross, dot, unit } from "./la";

/** the turn that stands the part square (3×3, row-major: p' = R p), and how far it turns it */
export interface Square { R: number[]; degrees: number }

const AXES: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

/** null when the part is square already (to half a degree), or has too few flat faces to say */
export function squareUp(p: Prepared): Square | null { return squareTurn(p, 0.5); }
/**
 * A part a hair off square — under half a degree, as one exported where it sat in an assembly is (a Voron hinge at
 * 0.065°) — and the turn that sets it exactly square. Nobody means such a tilt, and everything after it goes wrong by
 * microns: walls that should line up layer to layer sit 0.005 mm apart, and the kernel's joins of those fail. Null when
 * it's square to a few millionths, or tilted for real (`squareUp`'s, offered in the review).
 */
export function hairOff(p: Prepared): Square | null { const s = squareTurn(p, 0.003); return s && s.degrees < 0.5 ? s : null; }
/** the turn that stands the part's main flat faces on the axes, when it's at least `min` degrees */
function squareTurn(p: Prepared, min: number): Square | null {
  const { topo, regions } = p;
  let total = 0;
  for (let t = 0; t < topo.nf; t++) total += topo.TA[t];
  if (!(total > 0)) return null;
  // flat faces' directions (either way along a line is the same direction here), by how much of the part they make
  const dirs: { n: V3; area: number }[] = [];
  for (const r of regions) {
    if (r.model?.type !== "plane") continue;
    let a = 0;
    for (const t of r.tris) a += topo.TA[t];
    if (a < total * 0.005) continue;
    const n = unit(r.model.normal);
    const g = dirs.find((d) => Math.abs(dot(d.n, n)) > Math.cos(Math.PI / 180));
    if (g) {
      // (an average weighted by area, both pointing the same way)
      const s = dot(g.n, n) < 0 ? -1 : 1;
      g.n = unit([g.n[0] * g.area + s * n[0] * a, g.n[1] * g.area + s * n[1] * a, g.n[2] * g.area + s * n[2] * a]);
      g.area += a;
    } else dirs.push({ n, area: a });
  }
  dirs.sort((x, y) => y.area - x.area);
  const main = dirs[0];
  if (!main || main.area < total * 0.1) return null;
  // the second: the biggest square to the first
  const second = dirs.find((d) => d !== main && Math.abs(dot(d.n, main.n)) < Math.sin(Math.PI / 180));
  // where they go: the nearest axis (the bed's up when it's a near thing), then the nearest of the other two
  const n1 = main.n;
  const near = (n: V3, skip = -1) => {
    let best = -1, bd = -1;
    AXES.forEach((e, i) => {
      if (i === skip) return;
      const d = Math.abs(dot(n, e)) + (i === 2 ? Math.sin((2 * Math.PI) / 180) : 0);
      if (d > bd) { bd = d; best = i; }
    });
    return best;
  };
  const i1 = near(n1);
  const e1 = AXES[i1].map((x) => x * Math.sign(dot(n1, AXES[i1]) || 1)) as V3;
  let R: number[];
  if (second) {
    let n2 = second.n;
    n2 = unit([n2[0] - n1[0] * dot(n2, n1), n2[1] - n1[1] * dot(n2, n1), n2[2] - n1[2] * dot(n2, n1)]);
    const i2 = near(n2, i1);
    const e2 = AXES[i2].map((x) => x * Math.sign(dot(n2, AXES[i2]) || 1)) as V3;
    const n3 = cross(n1, n2), e3 = cross(e1, e2);
    // R = [e1 e2 e3] · [n1 n2 n3]ᵀ
    R = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) R.push(e1[r] * n1[c] + e2[r] * n2[c] + e3[r] * n3[c]);
  } else {
    // the least turn that takes the main faces' direction to the axis
    const k = cross(n1, e1), s = Math.hypot(...k), cth = dot(n1, e1);
    if (s < 1e-12) return null;
    const u = k.map((x) => x / s) as V3, C = 1 - cth;
    R = [
      cth + u[0] * u[0] * C, u[0] * u[1] * C - u[2] * s, u[0] * u[2] * C + u[1] * s,
      u[1] * u[0] * C + u[2] * s, cth + u[1] * u[1] * C, u[1] * u[2] * C - u[0] * s,
      u[2] * u[0] * C - u[1] * s, u[2] * u[1] * C + u[0] * s, cth + u[2] * u[2] * C,
    ];
  }
  const degrees = (Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))) * 180) / Math.PI;
  if (degrees < min) return null;
  return { R, degrees };
}
