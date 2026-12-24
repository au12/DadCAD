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

const treeOf = new WeakMap<BodyMesh, Tree>();
/**
 * Where a straight line from inside a body first comes out of it, and by which face; `any`: the first thing in its way,
 * whichever side of it the line comes from. null when it meets nothing.
 */
export function exitFrom(mesh: BodyMesh, o: number[], d: number[], any = false): { t: number; face: number } | null {
  let tree = treeOf.get(mesh); if (!tree) treeOf.set(mesh, (tree = build(mesh)));
  let from = 1e-4;
  for (let i = 0; i < 64; i++) {
    const hit = cast([tree], o, d, from, Infinity, null, -1); if (!hit) return null;
    if (any || hit.back) {
      const g = mesh.faceGroups; let lo = 0, hi = g.length / 2 - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (g[2 * m] <= hit.tri) lo = m; else hi = m - 1; }
      return { t: hit.t, face: lo };
    }
    from = hit.t + 1e-6;
  }
  return null;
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
  /** …and the triangle of the same body found there (-1: none, or another body's) */
  thickAt: Map<string, Int32Array>;
  gapAt: Map<string, Int32Array>;
  /** area of each finding, mm² */
  area: { tooThin: number; oneLine: number; narrowGap: number };
}

/** measure every shown body: `nozzle` and the layer height set how far to look (thicker walls and wider gaps are fine) */
export function measureThin(meshes: BodyMesh[], nozzle: number, layer = 0.2): ThinResult {
  const trees = meshes.map(build);
  const thick = new Map<string, Float32Array>(), gap = new Map<string, Float32Array>(), thickAt = new Map<string, Int32Array>(), gapAt = new Map<string, Int32Array>();
  const area = { tooThin: 0, oneLine: 0, narrowGap: 0 };
  const far = Math.max(nozzle * 2.5, layer * 3.5), gapMax = gapLimit(nozzle), eps = slack(nozzle);
  const third: [number, number, number] = [1 / 3, 1 / 3, 1 / 3];
  for (const tr of trees) {
    const m = tr.mesh, v = m.vertices, ix = m.triangles, n = ix.length / 3;
    const th = new Float32Array(n).fill(Infinity), gp = new Float32Array(n).fill(Infinity), ta = new Int32Array(n).fill(-1), ga = new Int32Array(n).fill(-1);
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
      if (hin && hin.back) { const f = there(hin, din); if (f.opposed) { th[t] = Math.max(0, hin.t + here + f.out); ta[t] = hin.tri; } }
      // out: across the air to the next surface of anything (seen from outside)
      const hout = cast(trees, o, N, 1e-4, gapMax * 1.5, m, t);
      if (hout && !hout.back) { const f = there(hout, N); if (f.opposed) { gp[t] = Math.max(0, hout.t - here + f.out); if (hout.mesh === m) ga[t] = hout.tri; } }
      if (th[t] < nozzle - eps) area.tooThin += ar;
      else if (th[t] < nozzle * 2 - eps) area.oneLine += ar;
      if (gp[t] < gapMax - eps) area.narrowGap += ar;
    }
    thick.set(m.id, th); gap.set(m.id, gp); thickAt.set(m.id, ta); gapAt.set(m.id, ga);
  }
  return { thick, gap, thickAt, gapAt, area };
}

/** one thin wall, one thin floor or roof, or one narrow gap: a place on the part, not a triangle */
export interface ThinSpot {
  /** wall: upright, drawn as lines side by side · sheet: lying flat, made of layers · gap: between two sides of one body */
  kind: "wall" | "sheet" | "gap";
  body: string;
  /** how thick it is at its thinnest (how wide, a gap), mm */
  size: number;
  /** the same as the printer meets it: across a layer for a wall that leans, straight up for a floor that slopes */
  across: number;
  at: [number, number, number];
  /** outward there */
  normal: [number, number, number];
  /** one side of it, mm² */
  area: number;
  tris: number[];
  /** the face most of its nearer side is on */
  face: number;
}

/**
 * The places a part is thin or tight, thinnest first. Triangles belong together when they share a corner, and when they
 * are the two sides of one wall. An upright wall is judged by lines (under two), a flat floor or roof by layers (under
 * three): 0.6 mm lying down is three layers and sound, 0.6 mm standing up is a single line.
 */
export function thinSpots(meshes: BodyMesh[], r: ThinResult, nozzle: number, layer: number): ThinSpot[] {
  const out: ThinSpot[] = [], eps = slack(nozzle), gapMax = gapLimit(nozzle);
  for (const m of meshes) {
    const th = r.thick.get(m.id), gp = r.gap.get(m.id), ta = r.thickAt.get(m.id), ga = r.gapAt.get(m.id); if (!th || !gp || !ta || !ga) continue;
    const v = m.vertices, ix = m.triangles, nn = m.normals, n = ix.length / 3;
    const kind = new Uint8Array(n), wide = new Float32Array(n), area = new Float32Array(n), norm = new Float32Array(3 * n);
    for (let t = 0; t < n; t++) {
      if (th[t] === Infinity && gp[t] === Infinity) continue;
      const i = [ix[t * 3] * 3, ix[t * 3 + 1] * 3, ix[t * 3 + 2] * 3], q = [0, 1, 2].map((k) => nn[i[0] + k] + nn[i[1] + k] + nn[i[2] + k]), L = Math.hypot(q[0], q[1], q[2]) || 1;
      for (let k = 0; k < 3; k++) norm[3 * t + k] = q[k] / L;
      const a = [0, 1, 2].map((k) => v[i[1] + k] - v[i[0] + k]), b = [0, 1, 2].map((k) => v[i[2] + k] - v[i[0] + k]);
      area[t] = Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]) / 2;
      const up = Math.abs(q[2] / L), flat = up > 0.7071;
      if (th[t] < Infinity) {
        const w = flat ? th[t] / up : th[t] / Math.sqrt(1 - up * up);
        if (w < (flat ? 3 * layer : 2 * nozzle) - eps) { kind[t] = flat ? 2 : 1; wide[t] = w; }
      }
      if (gp[t] < gapMax - eps && ga[t] >= 0 && !kind[t]) { kind[t] = 3; wide[t] = gp[t]; }
    }
    // the triangles of one place, gathered
    const up = new Int32Array(n).map((_, i) => i), root = (i: number) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    const join = (a: number, b: number) => { if (kind[a] && kind[a] === kind[b]) { const x = root(a), y = root(b); if (x !== y) up[x] = y; } };
    const at = new Map<string, number>();
    for (let t = 0; t < n; t++) {
      if (!kind[t]) continue;
      const o = kind[t] === 3 ? ga[t] : ta[t]; if (o >= 0) join(t, o);
      for (let j = 0; j < 3; j++) { const i = ix[3 * t + j] * 3, k = `${kind[t]},${Math.round(v[i] * 1e3)},${Math.round(v[i + 1] * 1e3)},${Math.round(v[i + 2] * 1e3)}`, w = at.get(k); if (w === undefined) at.set(k, t); else join(t, w); }
    }
    const groups = new Map<number, number[]>();
    for (let t = 0; t < n; t++) if (kind[t]) { const g = root(t), l = groups.get(g); if (l) l.push(t); else groups.set(g, [t]); }
    const faceOf = (t: number) => { const g = m.faceGroups; for (let f = 0; f < g.length; f += 2) if (t >= g[f] && t < g[f] + g[f + 1]) return f / 2; return -1; };
    for (const l of groups.values()) {
      const total = l.reduce((a, t) => a + area[t], 0) / 2; if (total < 0.25) continue;                        // (a sliver at a corner)
      const thin = l.reduce((a, t) => (wide[t] < wide[a] ? t : a)), mid = (t: number) => [0, 1, 2].map((k) => (v[ix[3 * t] * 3 + k] + v[ix[3 * t + 1] * 3 + k] + v[ix[3 * t + 2] * 3 + k]) / 3) as [number, number, number];
      // pinned in the middle of the side the thinnest triangle is on, on the part itself
      const N = [0, 1, 2].map((k) => norm[3 * thin + k]) as [number, number, number], side = l.filter((t) => norm[3 * t] * N[0] + norm[3 * t + 1] * N[1] + norm[3 * t + 2] * N[2] > 0.3 && wide[t] < wide[thin] * 1.15 + 0.02);
      const c = [0, 0, 0]; let w = 0; for (const t of side) { const p = mid(t); w += area[t]; for (let k = 0; k < 3; k++) c[k] += area[t] * p[k]; }
      const near = side.reduce((a, t) => { const d = (x: number) => { const p = mid(x); return Math.hypot(...p.map((q, k) => q - c[k] / w)); }; return d(t) < d(a) ? t : a; }, thin);
      const shares = new Map<number, number>(); for (const t of side) { const f = faceOf(t); shares.set(f, (shares.get(f) ?? 0) + area[t]); }
      const k = kind[thin];
      out.push({ kind: k === 3 ? "gap" : k === 2 ? "sheet" : "wall", body: m.id, size: k === 3 ? gp[thin] : th[thin], across: wide[thin], at: mid(near), normal: N, area: total, tris: l, face: [...shares].sort((a, b) => b[1] - a[1])[0]?.[0] ?? -1 });
    }
  }
  return out.sort((a, b) => a.across - b.across || b.area - a.area);
}
