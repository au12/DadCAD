// How close two bodies come, told from their triangles: for bodies of thousands of facets (an STL kept as a mesh), where
// the kernel would take minutes over what it answers exactly for an ordinary part. Points spread over the skin of each,
// where the other is near, are held to the skin of the other.
import { Skin } from "./verify";
import type { BodyMesh } from "./engine";
import type { Vec3 } from "../core/types";

export interface Near {
  /** the least distance found, and where (0 when they overlap) */
  d: number; pa: Vec3; pb: Vec3; overlap: boolean;
  /** faces of each within `gap` of the other */
  facesA: number[]; facesB: number[];
}

type Box = [Vec3, Vec3];
const faceOf = (m: BodyMesh): Int32Array => { const g = m.faceGroups, out = new Int32Array(m.triangles.length / 3).fill(-1); for (let f = 0; f < g.length; f += 2) out.fill(f / 2, g[f], g[f] + g[f + 1]); return out; };

export function nearByMesh(a: BodyMesh, b: BodyMesh, gap: number): Near | null {
  const grow = (x: Box): Box => [x[0].map((v) => v - gap) as Vec3, x[1].map((v) => v + gap) as Vec3], ba = grow(a.bbox), bb = grow(b.bbox);
  if ([0, 1, 2].some((k) => ba[1][k] < bb[0][k] + gap || bb[1][k] < ba[0][k] + gap)) return null;
  // the triangles of each that reach into the other's box, and points over them no more than a few gaps apart
  const part = (m: BodyMesh, box: Box) => {
    const v = m.vertices, t = m.triangles, keep = new Uint8Array(t.length / 3); let n = 0;
    for (let i = 0; i < keep.length; i++) {
      const p = [0, 1, 2].map((j) => t[3 * i + j] * 3); let on = true;
      for (let k = 0; k < 3 && on; k++) { const x = v[p[0] + k], y = v[p[1] + k], z = v[p[2] + k]; on = Math.min(x, y, z) <= box[1][k] && Math.max(x, y, z) >= box[0][k]; }
      if (on) { keep[i] = 1; n++; }
    }
    return { keep, n };
  };
  const ka = part(a, bb), kb = part(b, ba); if (!ka.n || !kb.n) return wholeInside(a, b) ?? wholeInside(b, a);
  const sa = new Skin(a), sb = new Skin(b);
  const best = { d: Infinity, pa: [0, 0, 0] as Vec3, pb: [0, 0, 0] as Vec3 }; let deep = false, at: Vec3 = [0, 0, 0];
  const run = (m: BodyMesh, keep: Uint8Array, count: number, other: Skin, box: Box, flip: boolean): Set<number> => {
    const near = new Set<number>(), v = m.vertices, t = m.triangles, face = faceOf(m), step = Math.max(4 * gap, 1), most = Math.max(1, Math.min(8, Math.floor(Math.sqrt(120_000 / count)))); let looked = 0;
    for (let i = 0; i < keep.length; i++) {
      if (!keep[i]) continue;
      const [p, q, r] = [0, 1, 2].map((j) => { const o = t[3 * i + j] * 3; return [v[o], v[o + 1], v[o + 2]]; });
      const e = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], g = [r[0] - p[0], r[1] - p[1], r[2] - p[2]], x0 = [e[1] * g[2] - e[2] * g[1], e[2] * g[0] - e[0] * g[2], e[0] * g[1] - e[1] * g[0]], l = Math.hypot(x0[0], x0[1], x0[2]) || 1, N = [x0[0] / l, x0[1] / l, x0[2] / l];
      const long = Math.max(Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]), Math.hypot(p[0] - r[0], p[1] - r[1], p[2] - r[2])), n = Math.max(1, Math.min(most, Math.ceil(long / step)));
      for (let x = 0; x <= n; x++) for (let y = 0; x + y <= n; y++) {
        const w = [x / n, y / n, 1 - (x + y) / n], c = [0, 1, 2].map((k) => w[0] * p[k] + w[1] * q[k] + w[2] * r[k]) as Vec3;
        if ([0, 1, 2].some((k) => c[k] < box[0][k] || c[k] > box[1][k])) continue;
        const hit = other.nearest(c[0], c[1], c[2], gap);
        if (hit.tri >= 0) {
          if (face[i] >= 0) near.add(face[i]);
          if (hit.d < best.d) { best.d = hit.d; best.pa = flip ? hit.q : c; best.pb = flip ? c : hit.q; }
        }
        // is what's just under this skin in the other one too? (asked of a share of the points: it's the dearer question)
        if (!deep && looked++ % 3 === 0 && other.inside(c[0] - 0.05 * N[0], c[1] - 0.05 * N[1], c[2] - 0.05 * N[2])) { deep = true; at = c; }
      }
    }
    return near;
  };
  const fa = run(a, ka.keep, ka.n, sb, bb, false), fb = run(b, kb.keep, kb.n, sa, ba, true);
  if (deep) return { d: 0, pa: at, pb: at, overlap: true, facesA: [...fa], facesB: [...fb] };
  return best.d < gap - 1e-6 ? { d: best.d, pa: best.pa, pb: best.pb, overlap: false, facesA: [...fa], facesB: [...fb] } : null;
}

/** one lies altogether inside the other */
function wholeInside(a: BodyMesh, b: BodyMesh): Near | null {
  const p = [a.vertices[0], a.vertices[1], a.vertices[2]] as Vec3;
  return new Skin(b).inside(...p) ? { d: 0, pa: p, pb: p, overlap: true, facesA: [], facesB: [] } : null;
}
