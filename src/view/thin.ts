// Thin walls and narrow gaps: how thick the part is under each triangle (a ray straight in, to the far side) and how
// far it is to whatever's in front of it (a ray straight out), measured on the meshes the view already has. A small
// bounding-volume tree over the triangles keeps it quick enough to run as you look.
//
// What counts (checked against slicers' own rules, v0.26.1):
// - A wall is two faces roughly back to back. A sharp edge — a thread's crest, a chamfer's tip, a countersink meeting
//   the far face — narrows to nothing by its nature, prints with its tip rounded off, and isn't a thin wall.
// - A wall of exactly one or two lines is one or two lines: the facets of a round wall lie a hair inside it, so each
//   measurement is put back on the true surface (`bulge`) and a fiftieth of a line is allowed for what's left.
// - Gaps fuse at about half a line (`gapLimit`), not a whole one: print-in-place parts are made with 0.2–0.3 mm gaps
//   on a 0.4 mm nozzle every day.
import type { BodyMesh } from "../kernel/engine";

interface Node { min: [number, number, number]; max: [number, number, number]; left?: Node; right?: Node; tris?: number[] }
interface Tree { mesh: BodyMesh; root: Node }

function triBox(m: BodyMesh, t: number) {
  const v = m.vertices, i0 = m.triangles[t * 3] * 3, i1 = m.triangles[t * 3 + 1] * 3, i2 = m.triangles[t * 3 + 2] * 3;
  return {
    min: [Math.min(v[i0], v[i1], v[i2]), Math.min(v[i0 + 1], v[i1 + 1], v[i2 + 1]), Math.min(v[i0 + 2], v[i1 + 2], v[i2 + 2])] as [number, number, number],
    max: [Math.max(v[i0], v[i1], v[i2]), Math.max(v[i0 + 1], v[i1 + 1], v[i2 + 1]), Math.max(v[i0 + 2], v[i1 + 2], v[i2 + 2])] as [number, number, number],
    c: [(v[i0] + v[i1] + v[i2]) / 3, (v[i0 + 1] + v[i1 + 1] + v[i2 + 1]) / 3, (v[i0 + 2] + v[i1 + 2] + v[i2 + 2]) / 3] as [number, number, number],
  };
}
function build(m: BodyMesh): Tree {
  const n = m.triangles.length / 3;
  const boxes = Array.from({ length: n }, (_, t) => triBox(m, t));
  const make = (tris: number[]): Node => {
    const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const t of tris) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], boxes[t].min[k]); max[k] = Math.max(max[k], boxes[t].max[k]); }
    if (tris.length <= 8) return { min, max, tris };
    const ax = [0, 1, 2].reduce((a, k) => (max[k] - min[k] > max[a] - min[a] ? k : a), 0);
    tris.sort((a, b) => boxes[a].c[ax] - boxes[b].c[ax]);
    const h = tris.length >> 1;
    return { min, max, left: make(tris.slice(0, h)), right: make(tris.slice(h)) };
  };
  return { mesh: m, root: make(Array.from({ length: n }, (_, i) => i)) };
}
interface Hit { t: number; back: boolean; mesh: BodyMesh; tri: number; /** the hit point's weights on the triangle's 2nd and 3rd corners */ u: number; w: number }
/** nearest hit along a ray (origin o, unit direction d) beyond tMin, ignoring triangle `skip` of mesh `skipMesh` */
function cast(trees: Tree[], o: number[], d: number[], tMin: number, tMax: number, skipMesh: BodyMesh | null, skip: number): Hit | null {
  let best: Hit | null = null, limit = tMax;
  const inv = [1 / d[0], 1 / d[1], 1 / d[2]];
  const hitBox = (n: Node) => {
    let t0 = tMin, t1 = limit;
    for (let k = 0; k < 3; k++) {
      let a = (n.min[k] - o[k]) * inv[k], b = (n.max[k] - o[k]) * inv[k];
      if (a > b) { const s = a; a = b; b = s; }
      t0 = Math.max(t0, a); t1 = Math.min(t1, b);
      if (t0 > t1) return false;
    }
    return true;
  };
  for (const tr of trees) {
    const v = tr.mesh.vertices, ix = tr.mesh.triangles;
    const stack: Node[] = [tr.root];
    while (stack.length) {
      const n = stack.pop()!;
      if (!hitBox(n)) continue;
      if (n.tris) {
        for (const t of n.tris) {
          if (tr.mesh === skipMesh && t === skip) continue;
          const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
          const e1 = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]], e2 = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]];
          const p = [d[1] * e2[2] - d[2] * e2[1], d[2] * e2[0] - d[0] * e2[2], d[0] * e2[1] - d[1] * e2[0]];
          const det = e1[0] * p[0] + e1[1] * p[1] + e1[2] * p[2];
          if (Math.abs(det) < 1e-12) continue;
          const id = 1 / det, s = [o[0] - v[a], o[1] - v[a + 1], o[2] - v[a + 2]];
          const u = (s[0] * p[0] + s[1] * p[1] + s[2] * p[2]) * id; if (u < 0 || u > 1) continue;
          const q = [s[1] * e1[2] - s[2] * e1[1], s[2] * e1[0] - s[0] * e1[2], s[0] * e1[1] - s[1] * e1[0]];
          const w = (d[0] * q[0] + d[1] * q[1] + d[2] * q[2]) * id; if (w < 0 || u + w > 1) continue;
          const tt = (e2[0] * q[0] + e2[1] * q[1] + e2[2] * q[2]) * id;
          if (tt > tMin && tt < limit) {
            // which side it was hit from, by the surface's own normals (whatever way the triangle winds)
            const nn = tr.mesh.normals;
            const hn = [nn[a] + nn[b] + nn[c], nn[a + 1] + nn[b + 1] + nn[c + 1], nn[a + 2] + nn[b + 2] + nn[c + 2]];
            limit = tt; best = { t: tt, back: hn[0] * d[0] + hn[1] * d[1] + hn[2] * d[2] > 0, mesh: tr.mesh, tri: t, u, w };
          }
        }
      } else { stack.push(n.left!, n.right!); }
    }
  }
  return best;
}

/** a gap narrower than this fuses shut: about half a line, and never under 0.2 mm (what a well-tuned printer holds) */
export const gapLimit = (nozzle: number) => Math.max(0.2, nozzle / 2);
/** what a size may fall short of a limit by and still count as meeting it (float32 corners, what `bulge` leaves) */
const slack = (nozzle: number) => nozzle * 0.02;
/**
 * two faces back to back (a wall), or face to face (a gap): their normals within about 25° of opposite. A thread's
 * flanks are 60° apart, and where a thread runs out at the end of a bolt its flank meets the flat end at 30°.
 */
const OPPOSED = -0.9;

/**
 * How far the true surface lies outside a triangle at a point on it (weights b on its corners; negative: inside, as
 * on a hole's wall). A round face's facets are chords: by the corners' own normals, each corner's tangent plane stands
 * twice as far off the point as the surface does. Flat faces give 0. Kept within a quarter of the triangle's size, so
 * odd normals (an imported mesh) can't move a measurement far.
 */
function bulge(m: BodyMesh, t: number, b: [number, number, number]): { d: number; n: [number, number, number] } {
  const v = m.vertices, nn = m.normals, ix = m.triangles;
  const i = [ix[t * 3] * 3, ix[t * 3 + 1] * 3, ix[t * 3 + 2] * 3];
  const q = [0, 0, 0], n: [number, number, number] = [0, 0, 0];
  for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) { q[c] += b[k] * v[i[k] + c]; n[c] += b[k] * nn[i[k] + c]; }
  const nl = Math.hypot(n[0], n[1], n[2]) || 1; n[0] /= nl; n[1] /= nl; n[2] /= nl;
  let d = 0, size = 0;
  for (let k = 0; k < 3; k++) {
    const e = [v[i[k]] - q[0], v[i[k] + 1] - q[1], v[i[k] + 2] - q[2]];
    const l = Math.hypot(nn[i[k]], nn[i[k] + 1], nn[i[k] + 2]) || 1;
    d += b[k] * (e[0] * nn[i[k]] + e[1] * nn[i[k] + 1] + e[2] * nn[i[k] + 2]) / l;
    size = Math.max(size, Math.hypot(e[0], e[1], e[2]));
  }
  d /= 2;
  const cap = size / 4;
  return { d: Math.max(-cap, Math.min(cap, d)), n };
}

export interface ThinResult {
  /** per body: per triangle, the wall's thickness under it (Infinity: nothing found) and the gap in front of it */
  thick: Map<string, Float32Array>;
  gap: Map<string, Float32Array>;
  /** area of each finding, mm² */
  area: { tooThin: number; oneLine: number; narrowGap: number };
  /** a point on the worst spot of each kind (to look at) */
  worst: { tooThin: [number, number, number] | null; oneLine: [number, number, number] | null; narrowGap: [number, number, number] | null };
}

/** measure every shown body: `nozzle` sets how far to look (walls over two lines and gaps over `gapLimit` are fine) */
export function measureThin(meshes: BodyMesh[], nozzle: number): ThinResult {
  const trees = meshes.map(build);
  const thick = new Map<string, Float32Array>(), gap = new Map<string, Float32Array>();
  const area = { tooThin: 0, oneLine: 0, narrowGap: 0 };
  const worst: ThinResult["worst"] = { tooThin: null, oneLine: null, narrowGap: null };
  let wThin = Infinity, wOne = Infinity, wGap = Infinity;
  const far = nozzle * 2.5, gapMax = gapLimit(nozzle), eps = slack(nozzle);
  const third: [number, number, number] = [1 / 3, 1 / 3, 1 / 3];
  for (const tr of trees) {
    const m = tr.mesh, v = m.vertices, ix = m.triangles, n = ix.length / 3;
    const th = new Float32Array(n).fill(Infinity), gp = new Float32Array(n).fill(Infinity);
    for (let t = 0; t < n; t++) {
      const a = ix[t * 3] * 3, b = ix[t * 3 + 1] * 3, c = ix[t * 3 + 2] * 3;
      const e1 = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]], e2 = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]];
      const cx = e1[1] * e2[2] - e1[2] * e2[1], cy = e1[2] * e2[0] - e1[0] * e2[2], cz = e1[0] * e2[1] - e1[1] * e2[0];
      const ar = Math.hypot(cx, cy, cz) / 2; if (ar < 1e-12) continue;
      // outward, from the surface's own normals
      const nn = m.normals, sx = nn[a] + nn[b] + nn[c], sy = nn[a + 1] + nn[b + 1] + nn[c + 1], sz = nn[a + 2] + nn[b + 2] + nn[c + 2];
      const sl = Math.hypot(sx, sy, sz); if (sl < 1e-9) continue;
      const N = [sx / sl, sy / sl, sz / sl];
      const o = [(v[a] + v[b] + v[c]) / 3, (v[a + 1] + v[b + 1] + v[c + 1]) / 3, (v[a + 2] + v[b + 2] + v[c + 2]) / 3];
      const here = bulge(m, t, third).d;
      // the face a ray reached: is it opposite this one (a wall's other side, a gap's far side), and how far its true
      // surface is from the triangle that was hit, along the ray
      const there = (h: Hit, dir: number[]) => {
        const f = bulge(h.mesh, h.tri, [1 - h.u - h.w, h.u, h.w]);
        return { opposed: f.n[0] * N[0] + f.n[1] * N[1] + f.n[2] * N[2] < OPPOSED, out: f.d * (f.n[0] * dir[0] + f.n[1] * dir[1] + f.n[2] * dir[2]) };
      };
      // in: through the material to the far side (only surfaces seen from inside count)
      const din = [-N[0], -N[1], -N[2]];
      const hin = cast([tr], o, din, 1e-4, far, m, t);
      if (hin && hin.back) { const f = there(hin, din); if (f.opposed) th[t] = Math.max(0, hin.t + here + f.out); }
      // out: across the air to the next surface of anything (seen from outside)
      const hout = cast(trees, o, N, 1e-4, gapMax * 1.5, m, t);
      if (hout && !hout.back) { const f = there(hout, N); if (f.opposed) gp[t] = Math.max(0, hout.t - here + f.out); }
      if (th[t] < nozzle - eps) { area.tooThin += ar; if (th[t] < wThin) { wThin = th[t]; worst.tooThin = o as [number, number, number]; } }
      else if (th[t] < nozzle * 2 - eps) { area.oneLine += ar; if (th[t] < wOne) { wOne = th[t]; worst.oneLine = o as [number, number, number]; } }
      if (gp[t] < gapMax - eps) { area.narrowGap += ar; if (gp[t] < wGap) { wGap = gp[t]; worst.narrowGap = o as [number, number, number]; } }
    }
    thick.set(m.id, th); gap.set(m.id, gp);
  }
  return { thick, gap, area, worst };
}

/** vertex colours for one body: red too thin to print, orange one line wide, magenta a gap that'll close up */
export function thinColors(m: BodyMesh, r: ThinResult, nozzle: number, base: [number, number, number]): Float32Array {
  const col = new Float32Array(m.vertices.length);
  for (let i = 0; i < col.length; i += 3) { col[i] = base[0]; col[i + 1] = base[1]; col[i + 2] = base[2]; }
  const lin = (c: number[]) => c.map((x) => x ** 2.2);
  const red = lin([0.89, 0.26, 0.22]), orange = lin([0.98, 0.62, 0.18]), magenta = lin([0.78, 0.3, 0.75]);
  const th = r.thick.get(m.id), gp = r.gap.get(m.id);
  if (!th || !gp) return col;
  const gapMax = gapLimit(nozzle), eps = slack(nozzle);
  // worst wins at a shared corner
  const rank = new Uint8Array(m.vertices.length / 3);
  for (let t = 0; t < th.length; t++) {
    const k = th[t] < nozzle - eps ? 3 : gp[t] < gapMax - eps ? 2 : th[t] < nozzle * 2 - eps ? 1 : 0;
    if (!k) continue;
    const c = k === 3 ? red : k === 2 ? magenta : orange;
    for (let j = 0; j < 3; j++) {
      const vi = m.triangles[t * 3 + j];
      if (rank[vi] >= k) continue;
      rank[vi] = k;
      for (let q = 0; q < 3; q++) col[vi * 3 + q] = base[q] * 0.15 + c[q] * 0.85;
    }
  }
  return col;
}
