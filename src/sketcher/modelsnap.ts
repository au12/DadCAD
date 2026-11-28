// The part, as a sketch can snap to it: every edge and corner of the bodies shown, seen straight through the sketch's
// plane — wherever on the part they are, in front of the plane, behind it or cut by it. Pure (no DOM, no three.js).
//
// What comes out, in the sketch's own coordinates:
//  - points: corners (the ends of edges, and edges seen end-on), edge middles, the centres of round edges (circles and
//    arcs, tilted ones too) and of round faces seen end-on (a hole's or a boss's middle), ball centres, and the middle
//    of each flat face lying in the plane.
//  - edges, to slide along and to cross: straight edges as exact lines, round edges lying square to the view as exact
//    circles and arcs (a point on one lands on the true curve, not on the facets it's drawn with), other curves as
//    they're drawn. And what isn't an edge of the part at all but is what you see of it: the outline of a round face
//    seen from the side (a shaft's two sides) and its centre line.
// What lies in the plane itself comes first and keeps its plain name ("Corner"); the rest says "(projected)".
import type { PlaneDef, V2, Vec3 } from "../core/types";
import { toLocal } from "../core/vec";

export interface MeshLike {
  vertices: Float32Array; triangles: Uint32Array; faceGroups: Int32Array; edges: Float32Array; edgeGroups: Int32Array;
  /** per vertex, and each face's kind ("PLANE", "CYLINDRE", "CONE", "SPHERE"…): with both, round faces give their centre lines and outlines */
  normals?: Float32Array; faceTypes?: string[];
}
export interface ModelPt { p: V2; kind: "corner" | "mid" | "center" | "face"; name: string }
export interface ModelEdge {
  /** stable within one set of snaps (a snap on it holds a little past its reach) */
  id: string;
  /** as drawn (to light it up, and to find it) */
  pts: V2[]; lo: V2; hi: V2;
  /** a straight edge: exactly the line from the first point to the last */
  line?: boolean;
  /** exactly this circle, or the part of it from arc[0] anticlockwise to arc[1] */
  circle?: { c: V2; r: number; arc?: [number, number] };
  /** in words: "On edge", "On edge (projected)", "On centre line", "On outline" */
  name: string;
}
export interface ModelSnaps { pts: ModelPt[]; edges: ModelEdge[] }

/** the most of each that's kept (a threaded or knurled part has tens of thousands of edges) */
const MAX_EDGES = 4000, MAX_PTS = 6000;
/** a curve drawn with more points than this (a thread's helix) isn't something to slide along */
const MAX_CURVE = 400;

const dist = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const TAU = Math.PI * 2;
const normA = (a: number) => ((a % TAU) + TAU) % TAU;

type P3 = [number, number, number];
const sub3 = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot3 = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len3 = (a: P3) => Math.hypot(a[0], a[1], a[2]);
const unit3 = (a: P3): P3 => { const l = len3(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const add3 = (a: P3, b: P3, k = 1): P3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];

/** the centre of the circle through three points in space (null: in a line) */
function circumcenter3(a: P3, b: P3, c: P3): P3 | null {
  const ab = sub3(b, a), ac = sub3(c, a), n = cross3(ab, ac), n2 = dot3(n, n);
  if (n2 < 1e-18) return null;
  const k1 = dot3(ab, ab), k2 = dot3(ac, ac);
  const u = cross3(n, ab), v = cross3(ac, n);
  return [a[0] + (u[0] * k2 + v[0] * k1) / (2 * n2), a[1] + (u[1] * k2 + v[1] * k1) / (2 * n2), a[2] + (u[2] * k2 + v[2] * k1) / (2 * n2)];
}
function circumcenter2(a: V2, b: V2, c: V2): V2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-12) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}
/** solve A x = b (n small), A as rows; null when it has no one answer */
function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) { if (r === c) continue; const f = M[r][c] / M[c][c]; if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** points kept once: a grid of cells, so thousands of corners don't each look at all the others */
class Once {
  private cells = new Map<string, number[]>();
  readonly list: ModelPt[] = [];
  constructor(private tol: number) {}
  private key(x: number, y: number) { return `${x},${y}`; }
  add(p: V2, kind: ModelPt["kind"], name: string): boolean {
    if (!isFinite(p[0]) || !isFinite(p[1])) return false;
    const s = this.tol * 4, cx = Math.floor(p[0] / s), cy = Math.floor(p[1] / s);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const k of this.cells.get(this.key(cx + i, cy + j)) ?? []) if (dist(this.list[k].p, p) < this.tol) return false;
    const at = this.key(cx, cy);
    (this.cells.get(at) ?? this.cells.set(at, []).get(at)!).push(this.list.length);
    this.list.push({ p, kind, name });
    return true;
  }
}

/** the middle of a flat face as people mean it: of its outline, with any holes filled in (a plate's middle, whatever is cut out of it) */
function outlineCentre(tris: [V2, V2, V2][], ids: [number, number, number][]): V2 | null {
  // the triangles' sides used once are the face's borders; chained into loops, the biggest is its outline
  const side = new Map<string, [number, number]>();
  const at = new Map<number, V2>();
  ids.forEach((t, k) => {
    for (let i = 0; i < 3; i++) {
      const a = t[i], b = t[(i + 1) % 3]; at.set(a, tris[k][i]);
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (side.has(key)) side.delete(key); else side.set(key, [a, b]);
    }
  });
  if (!side.size) return null;
  const next = new Map<number, number[]>();
  for (const [a, b] of side.values()) { (next.get(a) ?? next.set(a, []).get(a)!).push(b); (next.get(b) ?? next.set(b, []).get(b)!).push(a); }
  const seen = new Set<string>();
  let best: { area: number; c: V2 } | null = null;
  for (const [a0, b0] of side.values()) {
    const k0 = a0 < b0 ? `${a0}:${b0}` : `${b0}:${a0}`; if (seen.has(k0)) continue;
    const loop = [a0]; let prev = a0, cur = b0; seen.add(k0);
    for (let guard = 0; guard < side.size + 2 && cur !== a0; guard++) {
      loop.push(cur);
      const nb = (next.get(cur) ?? []).find((q) => q !== prev && !seen.has(cur < q ? `${cur}:${q}` : `${q}:${cur}`));
      if (nb == null) break;
      seen.add(cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`);
      prev = cur; cur = nb;
    }
    if (cur !== a0 || loop.length < 3) continue;
    let A = 0, cx = 0, cy = 0;
    for (let i = 0; i < loop.length; i++) { const p = at.get(loop[i])!, q = at.get(loop[(i + 1) % loop.length])!; const w = p[0] * q[1] - q[0] * p[1]; A += w; cx += (p[0] + q[0]) * w; cy += (p[1] + q[1]) * w; }
    if (Math.abs(A) < 1e-12) continue;
    if (!best || Math.abs(A) > best.area) best = { area: Math.abs(A), c: [cx / (3 * A), cy / (3 * A)] };
  }
  return best?.c ?? null;
}

/**
 * A round face (a cylinder, a cone) worked out from its mesh points and their normals: its axis, a point on it, and
 * its radius along it (`r0 + k · h`, h measured along the axis from the origin; a cylinder's k is 0). Signed: negative
 * for a hole, whose normals point inwards. Null when the face is too thin a strip to tell, or isn't what it says.
 */
function turnedFace(m: MeshLike, vs: number[], cone: boolean): { a: P3; c: P3; r0: number; k: number } | null {
  const N = m.normals!, V = m.vertices;
  const nv = (i: number): P3 => [N[i * 3], N[i * 3 + 1], N[i * 3 + 2]], pv = (i: number): P3 => [V[i * 3], V[i * 3 + 1], V[i * 3 + 2]];
  // the normals all make one angle with the axis: they lie in a plane, and the axis is square to it
  const mean: P3 = [0, 0, 0]; for (const i of vs) { const n = nv(i); mean[0] += n[0]; mean[1] += n[1]; mean[2] += n[2]; }
  mean[0] /= vs.length; mean[1] /= vs.length; mean[2] /= vs.length;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const i of vs) { const d = sub3(nv(i), mean); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) C[r][c] += d[r] * d[c]; }
  let a: P3 | null = null, big = 0;
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) { const x = cross3(C[i] as P3, C[j] as P3), l = len3(x); if (l > big) { big = l; a = x; } }
  const tr = C[0][0] + C[1][1] + C[2][2];
  // (a strip a few degrees wide: its normals are all but one direction, and the axis can't be told)
  if (!a || big < 1e-4 * tr * tr) return null;
  a = unit3(a);
  // each point, less its radius along its own normal's sideways part, is on the axis
  const rows: { q: P3; mm: P3; h: number }[] = [];
  for (const i of vs) {
    const n = nv(i), p = pv(i), h = dot3(p, a), side = add3(n, a, -dot3(n, a)), l = len3(side);
    if (l < 1e-6) continue;
    rows.push({ q: add3(p, a, -h), mm: [side[0] / l, side[1] / l, side[2] / l], h });
  }
  if (rows.length < 4) return null;
  const nu = cone ? 5 : 4, A = Array.from({ length: nu }, () => new Array(nu).fill(0)), b = new Array(nu).fill(0);
  for (const r of rows) for (let ax = 0; ax < 3; ax++) {
    const row = [0, 0, 0, r.mm[ax], r.mm[ax] * r.h]; row[ax] = 1;
    for (let i = 0; i < nu; i++) { b[i] += row[i] * r.q[ax]; for (let j = 0; j < nu; j++) A[i][j] += row[i] * row[j]; }
  }
  // (the centre's part along the axis isn't pinned by these: hold it at zero)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) A[i][j] += a[i] * a[j] * rows.length;
  const x = solve(A, b); if (!x) return null;
  const c: P3 = [x[0], x[1], x[2]], r0 = x[3], k = cone ? x[4] : 0;
  let worst = 0, size = 0;
  for (const r of rows) { const rad = r0 + k * r.h; worst = Math.max(worst, len3(sub3(add3(c, r.mm, rad), r.q))); size = Math.max(size, Math.abs(rad)); }
  if (!(size > 1e-6) || worst > Math.max(1e-3, size * 2e-3)) return null;
  return { a, c, r0, k };
}

/**
 * Points and edges of the model that a sketch on this plane can snap to (see the top of the file).
 */
export function modelSnapData(ms: MeshLike[], pl: PlaneDef): ModelSnaps {
  const n0 = pl.normal, nl = Math.hypot(...n0) || 1, nrm: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
  /** a mesh point in the sketch's coordinates, and how far off its plane */
  const L = (a: Float32Array, i: number): P3 => {
    const v: Vec3 = [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]; const l = toLocal(pl, v);
    return [l[0], l[1], (v[0] - pl.origin[0]) * nrm[0] + (v[1] - pl.origin[1]) * nrm[1] + (v[2] - pl.origin[2]) * nrm[2]];
  };
  const L3 = (p: P3): P3 => { const l = toLocal(pl, p as Vec3); return [l[0], l[1], (p[0] - pl.origin[0]) * nrm[0] + (p[1] - pl.origin[1]) * nrm[1] + (p[2] - pl.origin[2]) * nrm[2]]; };
  const pts = new Once(1e-4);
  /**
   * The mesh's points are single precision: a corner at 10 arrives as 9.99999996. Rounded to a hundred-thousandth
   * of a millimetre (finer than the mesh can say anyway), so what's snapped to is 10, not a hair off it.
   */
  const R = (v: number) => Math.round(v * 1e5) / 1e5;
  const R2 = (p: V2): V2 => [R(p[0]), R(p[1])];
  type Later = { p: V2; kind: ModelPt["kind"]; name: string };
  const later: Later[] = [];
  const onEdges: ModelEdge[] = [], offEdges: ModelEdge[] = [], extra: ModelEdge[] = [];
  const mkEdge = (pts2: V2[], name: string, more: Partial<ModelEdge> = {}): ModelEdge => {
    let lo: V2 = [Infinity, Infinity], hi: V2 = [-Infinity, -Infinity];
    for (const p of pts2) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1])]; }
    return { id: "", pts: pts2, lo, hi, name, ...more };
  };

  for (const m of ms) {
    // how flat counts as on the plane: a little, for the mesh's rounding
    let lo = Infinity, hi = -Infinity; for (let i = 0; i < m.vertices.length; i++) { lo = Math.min(lo, m.vertices[i]); hi = Math.max(hi, m.vertices[i]); }
    const size = isFinite(hi - lo) ? hi - lo : 1;
    const tz = Math.max(1e-3, size * 1e-5);
    const put = (inPlane: boolean, p: V2, kind: ModelPt["kind"], name: string) => (inPlane ? pts.add(R2(p), kind, name) : later.push({ p: R2(p), kind, name: name + " (projected)" }));
    /** round faces seen end-on: where their middles are, and whether each is a hole (its wall faces inwards) */
    const ends: { c: V2; hole: boolean }[] = [];
    const roundPts: { on: boolean; p: V2; name: string }[] = [];

    // ---- flat faces lying in the plane: their middles (and what's covered by them, to tell a hole from a boss)
    const onFaces: [V2, V2, V2][] = [];
    for (let g = 0; g < m.faceGroups.length; g += 2) {
      const s = m.faceGroups[g], n = m.faceGroups[g + 1];
      let flat = n > 0, A = 0, cx = 0, cy = 0; const tris: [V2, V2, V2][] = [], ids: [number, number, number][] = [];
      for (let t = s; t < s + n && flat; t++) {
        const ia = m.triangles[t * 3], ib = m.triangles[t * 3 + 1], ic = m.triangles[t * 3 + 2];
        const a = L(m.vertices, ia), b = L(m.vertices, ib), c = L(m.vertices, ic);
        if (Math.abs(a[2]) > tz || Math.abs(b[2]) > tz || Math.abs(c[2]) > tz) { flat = false; break; }
        const ar = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
        A += ar; cx += ar * (a[0] + b[0] + c[0]) / 3; cy += ar * (a[1] + b[1] + c[1]) / 3;
        tris.push([[a[0], a[1]], [b[0], b[1]], [c[0], c[1]]]); ids.push([ia, ib, ic]);
      }
      if (!flat || A <= 1e-9) continue;
      pts.add(R2(outlineCentre(tris, ids) ?? [cx / A, cy / A]), "face", "Face center");
      onFaces.push(...tris);
    }
    const covered = (p: V2) => onFaces.some(([a, b, c]) => { const s1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]), s2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]), s3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]); return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0); });

    // ---- round faces: seen end-on, their middle; seen from the side, their centre line and their two sides
    if (m.normals && m.faceTypes) for (let g = 0; g * 2 < m.faceGroups.length; g++) {
      const type = m.faceTypes[g];
      if (type !== "CYLINDRE" && type !== "CONE" && type !== "SPHERE") continue;
      const s = m.faceGroups[g * 2], n = m.faceGroups[g * 2 + 1]; if (n < 2) continue;
      const all = new Set<number>(); for (let t = s * 3; t < (s + n) * 3; t++) all.add(m.triangles[t]);
      const ids = [...all], stride = Math.max(1, Math.floor(ids.length / 48));
      const some = ids.filter((_, i) => i % stride === 0);
      const nv = (i: number): P3 => [m.normals![i * 3], m.normals![i * 3 + 1], m.normals![i * 3 + 2]], pv = (i: number): P3 => [m.vertices[i * 3], m.vertices[i * 3 + 1], m.vertices[i * 3 + 2]];
      if (type === "SPHERE") {
        // every point, less the radius along its normal, is the centre
        const pm: P3 = [0, 0, 0], nm: P3 = [0, 0, 0];
        for (const i of some) { const p = pv(i), q = nv(i); for (let k = 0; k < 3; k++) { pm[k] += p[k] / some.length; nm[k] += q[k] / some.length; } }
        let num = 0, den = 0; for (const i of some) { const dp = sub3(pv(i), pm), dn = sub3(nv(i), nm); num += dot3(dp, dn); den += dot3(dn, dn); }
        if (den < 1e-9) continue;
        const Rs = num / den, c = add3(pm, nm, -Rs);
        let worst = 0; for (const i of some) worst = Math.max(worst, len3(sub3(add3(c, nv(i), Rs), pv(i))));
        if (!(Math.abs(Rs) > 1e-6) || worst > Math.max(1e-3, Math.abs(Rs) * 2e-3)) continue;
        const cl = L3(c), on = Math.abs(cl[2]) <= tz;
        roundPts.push({ on, p: [cl[0], cl[1]], name: "Ball center" });
        // its outline, where the face goes round the horizon (a whole ball does; a rounded corner's patch doesn't)
        let up = false, down = false; for (const i of ids) { const k = dot3(nv(i), nrm as P3); if (k > 0.05) up = true; else if (k < -0.05) down = true; }
        if (up && down) { const r = R(Math.abs(Rs)), cc = R2([cl[0], cl[1]]), ring: V2[] = []; for (let i = 0; i <= 72; i++) ring.push([cc[0] + r * Math.cos((i / 72) * TAU), cc[1] + r * Math.sin((i / 72) * TAU)]); extra.push(mkEdge(ring, "On outline", { circle: { c: cc, r } })); }
        continue;
      }
      const f = turnedFace(m, some, type === "CONE"); if (!f) continue;
      const along = dot3(f.a, nrm as P3);
      let h0 = Infinity, h1 = -Infinity; for (const i of ids) { const h = dot3(pv(i), f.a); h0 = Math.min(h0, h); h1 = Math.max(h1, h); }
      if (Math.abs(along) > 1 - 1e-7) {
        // end-on: the axis is a point — a hole's or a boss's middle
        const cl = L3(add3(f.c, f.a, h0)), cl1 = L3(add3(f.c, f.a, h1));
        const on = Math.min(cl[2], cl1[2]) <= tz && Math.max(cl[2], cl1[2]) >= -tz, hole = f.r0 + f.k * (h0 + h1) / 2 < 0;
        ends.push({ c: [cl[0], cl[1]], hole });
        roundPts.push({ on, p: [cl[0], cl[1]], name: hole && on ? "Hole center" : "Circle center" });
        continue;
      }
      if (Math.abs(along) > 1e-4 || h1 - h0 < 1e-6) continue; // (askew: its outline is no straight line)
      // from the side. Which way round the axis each point is, measured from the direction square to the view
      const t = unit3(cross3(f.a, nrm as P3)), w = cross3(t, f.a);
      const angs: number[] = [];
      for (const i of ids) { const q = nv(i), sgn = Math.sign(f.r0 + f.k * dot3(pv(i), f.a)) || 1; angs.push(Math.atan2(dot3(q, w) * sgn, dot3(q, t) * sgn)); }
      const sorted = [...angs].map(normA).sort((x, y) => x - y);
      let gap = TAU - (sorted[sorted.length - 1] - sorted[0]); for (let i = 1; i < sorted.length; i++) gap = Math.max(gap, sorted[i] - sorted[i - 1]);
      const p0 = add3(f.c, f.a, h0), p1 = add3(f.c, f.a, h1);
      const flatten = (p: P3): V2 => { const l = L3(p); return R2([l[0], l[1]]); };
      // its centre line, for a face that goes at least half-way round (a fillet's own axis is nothing to draw to)
      if (TAU - gap >= Math.PI * 0.94) extra.push(mkEdge([flatten(p0), flatten(p1)], "On centre line", { line: true }));
      // its sides as seen: where the face turns away from the view, on each side it reaches
      const step = Math.max(0.02, gap > Math.PI ? 0.25 : gap * 1.01);
      for (const sgn of [1, -1]) {
        const want = sgn > 0 ? 0 : Math.PI;
        let before = false, after = false;
        for (const x of angs) { let d = x - want; d = d - TAU * Math.round(d / TAU); if (Math.abs(d) <= step) { if (d <= 1e-6) before = true; if (d >= -1e-6) after = true; } }
        if (!before || !after) continue;
        const r0 = Math.abs(f.r0 + f.k * h0), r1 = Math.abs(f.r0 + f.k * h1);
        extra.push(mkEdge([flatten(add3(p0, t, sgn * r0)), flatten(add3(p1, t, sgn * r1))], "On outline", { line: true }));
      }
    }

    // ---- edges: every one, seen straight through the plane
    for (let g = 0; g < m.edgeGroups.length; g += 2) {
      const s = m.edgeGroups[g], n = m.edgeGroups[g + 1]; if (n < 2) continue;
      const p3: P3[] = [];
      let z0 = Infinity, z1 = -Infinity;
      for (let k = s; k < s + n; k++) {
        const q = L(m.edges, k);
        if (p3.length && Math.hypot(p3[p3.length - 1][0] - q[0], p3[p3.length - 1][1] - q[1], p3[p3.length - 1][2] - q[2]) <= 1e-7) continue;
        p3.push(q); z0 = Math.min(z0, q[2]); z1 = Math.max(z1, q[2]);
      }
      if (p3.length < 2) continue;
      const level = z1 - z0 <= tz, inPlane = level && Math.abs(z0) <= tz && Math.abs(z1) <= tz;
      const sfx = inPlane ? "" : " (projected)";
      const pts2: V2[] = [];
      for (const q of p3) { const p = R2([q[0], q[1]]); if (!pts2.length || dist(pts2[pts2.length - 1], p) > 1e-7) pts2.push(p); }
      const a = pts2[0], b = pts2[pts2.length - 1];
      // seen end-on (it runs straight at the sketch): a corner
      let ext = 0; for (const p of pts2) ext = Math.max(ext, dist(p, a));
      if (ext <= Math.max(1e-4, tz)) { put(Math.abs(p3[0][2]) <= tz || Math.abs(p3[p3.length - 1][2]) <= tz, a, "corner", "Corner"); continue; }
      const closed3 = p3.length > 3 && Math.hypot(p3[0][0] - p3[p3.length - 1][0], p3[0][1] - p3[p3.length - 1][1], p3[0][2] - p3[p3.length - 1][2]) < Math.max(1e-4, tz);
      const closed = dist(a, b) < Math.max(1e-4, tz) && closed3;
      let total = 0; for (let i = 1; i < pts2.length; i++) total += dist(pts2[i - 1], pts2[i]);
      // a round edge in space (a circle, or part of one): its centre, however it's tilted
      let c3: P3 | null = null;
      if (p3.length >= 4) {
        const i1 = Math.floor((p3.length - 1) / 3), i2 = Math.floor(((p3.length - 1) * 2) / 3);
        const cc = circumcenter3(p3[0], p3[i1], p3[i2]);
        if (cc) {
          const r = len3(sub3(p3[0], cc)); let ok = r > 1e-6;
          for (const q of p3) if (Math.abs(len3(sub3(q, cc)) - r) > Math.max(1e-4, r * 1e-4)) { ok = false; break; }
          if (ok) c3 = cc;
        }
      }
      // straight, as seen? Between its two points furthest apart — its ends, or, for a round edge seen edge-on (a
      // boss's rim from the side), the two places where it turns back
      let A = a, B = a, far = 0;
      for (const p of pts2) { const d = dist(p, a); if (d > far) { far = d; B = p; } }
      far = 0; for (const p of pts2) { const d = dist(p, B); if (d > far) { far = d; A = p; } }
      const ab = dist(A, B);
      let straight = ab > 1e-9;
      if (straight) for (const p of pts2) { const t = ((p[0] - A[0]) * (B[0] - A[0]) + (p[1] - A[1]) * (B[1] - A[1])) / (ab * ab); if (Math.hypot(A[0] + (B[0] - A[0]) * t - p[0], A[1] + (B[1] - A[1]) * t - p[1]) > Math.max(2e-5, ab * 1e-6)) { straight = false; break; } }
      /** it doubles back on itself (seen edge-on): its ends as seen are where it turns, not where it starts */
      const folded = straight && (closed || dist(A, a) > 1e-4 && dist(A, b) > 1e-4 || dist(B, a) > 1e-4 && dist(B, b) > 1e-4);
      // a circle or an arc, as seen (a round edge lying square to the view)
      let circle: ModelEdge["circle"];
      if (!straight && c3 && level) {
        const c = R2([c3[0], c3[1]]), r = R(len3(sub3(p3[0], c3)));
        if (closed) circle = { c, r };
        else {
          const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]), a1 = Math.atan2(b[1] - c[1], b[0] - c[0]), mid = pts2[Math.floor(pts2.length / 2)], am = Math.atan2(mid[1] - c[1], mid[0] - c[0]);
          // (from the first end anticlockwise to the last, if that way passes the middle; else the other way round)
          circle = { c, r, arc: normA(am - a0) <= normA(a1 - a0) ? [a0, a1] : [a1, a0] };
        }
      }
      if (straight || circle || pts2.length <= MAX_CURVE)
        (inPlane ? onEdges : offEdges).push(mkEdge(straight ? [A, B] : pts2, "On edge" + sfx, straight ? { line: true } : circle ? { circle } : {}));
      if (c3) {
        const c: V2 = [c3[0], c3[1]], cIn = Math.abs(c3[2]) <= tz && inPlane;
        // a whole circle in the plane: a hole when its wall says so (it faces inwards) — or, with no wall to ask, when
        // no face of the part fills it
        const wall = cIn && closed ? ends.find((e) => dist(e.c, c) < 1e-3) : undefined;
        put(cIn, c, "center", closed ? (cIn && (wall ? wall.hole : !covered(c)) ? "Hole center" : "Circle center") : "Arc center");
      }
      if (folded) { put(false, A, "corner", "Corner"); put(false, B, "corner", "Corner"); continue; }
      if (closed) continue;
      put(inPlane || Math.abs(p3[0][2]) <= tz, a, "corner", "Corner");
      put(inPlane || Math.abs(p3[p3.length - 1][2]) <= tz, b, "corner", "Corner");
      // the middle by length along it (in space: a sloping edge's middle is its own, not its shadow's)
      let tot3 = 0; for (let i = 1; i < p3.length; i++) tot3 += len3(sub3(p3[i], p3[i - 1]));
      let acc = 0, mid: P3 = p3[0];
      for (let i = 1; i < p3.length; i++) { const l = len3(sub3(p3[i], p3[i - 1])); if (acc + l >= tot3 / 2) { const t = (tot3 / 2 - acc) / (l || 1); mid = add3(p3[i - 1], sub3(p3[i], p3[i - 1]), t); break; } acc += l; }
      put(inPlane || Math.abs(mid[2]) <= tz, [mid[0], mid[1]], "mid", "Edge midpoint");
      void total;
    }

    for (const r of roundPts) put(r.on, r.p, "center", r.name);
  }

  // what's in the plane wins where both land on one spot
  for (const l of later) { if (pts.list.length >= MAX_PTS) break; pts.add(l.p, l.kind, l.name); }
  // edges once each: a block's top and bottom edges are one line seen through the plane (the one in the plane wins)
  const seen = new Set<string>(), edges: ModelEdge[] = [];
  const r3 = (v: number) => Math.round(v * 1e3);
  const keyOf = (e: ModelEdge) => {
    if (e.circle) return `c:${r3(e.circle.c[0])}:${r3(e.circle.c[1])}:${r3(e.circle.r)}:${e.circle.arc ? `${r3(normA(e.circle.arc[0]))}:${r3(normA(e.circle.arc[1]))}` : ""}`;
    const a = e.pts[0], b = e.pts[e.pts.length - 1], [p, q] = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [a, b] : [b, a];
    if (e.line) return `l:${r3(p[0])}:${r3(p[1])}:${r3(q[0])}:${r3(q[1])}`;
    const m = e.pts[Math.floor(e.pts.length / 2)];
    return `p:${r3(p[0])}:${r3(p[1])}:${r3(q[0])}:${r3(q[1])}:${r3(m[0])}:${r3(m[1])}:${e.pts.length}`;
  };
  for (const e of [...onEdges, ...offEdges, ...extra]) {
    if (edges.length >= MAX_EDGES) break;
    const k = keyOf(e); if (seen.has(k)) continue;
    seen.add(k); e.id = "edge:" + edges.length; edges.push(e);
  }
  return { pts: pts.list, edges };
}

/** the nearest point of a model edge to `p`, and how far (the exact curve where it's known) */
export function nearestOnEdge(e: ModelEdge, p: V2): { d: number; foot: V2 } {
  if (e.circle) {
    const { c, r, arc } = e.circle, v: V2 = [p[0] - c[0], p[1] - c[1]], l = Math.hypot(v[0], v[1]);
    if (l > 1e-12) {
      const a = Math.atan2(v[1], v[0]);
      if (!arc || normA(a - arc[0]) <= (normA(arc[1] - arc[0]) || TAU) + 1e-9) { const foot: V2 = [c[0] + (v[0] / l) * r, c[1] + (v[1] / l) * r]; return { d: Math.abs(l - r), foot }; }
      // past an arc's end: the nearer end
      const e0: V2 = [c[0] + r * Math.cos(arc[0]), c[1] + r * Math.sin(arc[0])], e1: V2 = [c[0] + r * Math.cos(arc[1]), c[1] + r * Math.sin(arc[1])];
      const d0 = dist(p, e0), d1 = dist(p, e1);
      return d0 <= d1 ? { d: d0, foot: e0 } : { d: d1, foot: e1 };
    }
  }
  let bd = Infinity, bf: V2 = e.pts[0];
  for (let i = 0; i + 1 < e.pts.length; i++) {
    const a = e.pts[i], b = e.pts[i + 1], vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy || 1e-12;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2));
    const f: V2 = [a[0] + vx * t, a[1] + vy * t], d = dist(p, f);
    if (d < bd) { bd = d; bf = f; }
  }
  return { d: bd, foot: bf };
}
