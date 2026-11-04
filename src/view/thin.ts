// Thin walls and narrow gaps: how thick the part is under each triangle (a ray straight in, to the far side) and how
// far it is to whatever's in front of it (a ray straight out), measured on the meshes the view already has. A small
// bounding-volume tree over the triangles keeps it quick enough to run as you look.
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
/** nearest hit along a ray (origin o, unit direction d) beyond tMin, ignoring triangle `skip` of mesh `skipMesh` */
function cast(trees: Tree[], o: number[], d: number[], tMin: number, tMax: number, skipMesh: BodyMesh | null, skip: number): { t: number; back: boolean } | null {
  let best: { t: number; back: boolean } | null = null, limit = tMax;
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
            limit = tt; best = { t: tt, back: hn[0] * d[0] + hn[1] * d[1] + hn[2] * d[2] > 0 };
          }
        }
      } else { stack.push(n.left!, n.right!); }
    }
  }
  return best;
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

/** measure every shown body: `nozzle` sets how far to look (gaps further than a nozzle's width are fine) */
export function measureThin(meshes: BodyMesh[], nozzle: number): ThinResult {
  const trees = meshes.map(build);
  const thick = new Map<string, Float32Array>(), gap = new Map<string, Float32Array>();
  const area = { tooThin: 0, oneLine: 0, narrowGap: 0 };
  const worst: ThinResult["worst"] = { tooThin: null, oneLine: null, narrowGap: null };
  let wThin = Infinity, wOne = Infinity, wGap = Infinity;
  const far = nozzle * 2.5;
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
      // in: through the material to the far side (only surfaces seen from inside count)
      const hin = cast([tr], o, [-N[0], -N[1], -N[2]], 1e-4, far, m, t);
      if (hin && hin.back) th[t] = hin.t;
      // out: across the air to the next surface of anything (seen from outside)
      const hout = cast(trees, o, N, 1e-4, nozzle, m, t);
      if (hout && !hout.back) gp[t] = hout.t;
      if (th[t] < nozzle) { area.tooThin += ar; if (th[t] < wThin) { wThin = th[t]; worst.tooThin = o as [number, number, number]; } }
      else if (th[t] < nozzle * 2) { area.oneLine += ar; if (th[t] < wOne) { wOne = th[t]; worst.oneLine = o as [number, number, number]; } }
      if (gp[t] < nozzle) { area.narrowGap += ar; if (gp[t] < wGap) { wGap = gp[t]; worst.narrowGap = o as [number, number, number]; } }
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
  // worst wins at a shared corner
  const rank = new Uint8Array(m.vertices.length / 3);
  for (let t = 0; t < th.length; t++) {
    const k = th[t] < nozzle ? 3 : gp[t] < nozzle ? 2 : th[t] < nozzle * 2 ? 1 : 0;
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
