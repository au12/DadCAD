// A second opinion on what a modeling step made, from triangles alone: nothing here asks the kernel anything but for a
// mesh, so a wrong answer can't agree with itself. Points are taken on and under the part's skin before the step, what
// should be there afterwards is worked out from the step's own meaning (a wall is what lies within its thickness of a
// face that stays), and the result is looked at. The engine uses it to try another way, or to say so, instead of
// handing over a part that looks right and isn't.

/** a mesh as the kernel gives it; `faceGroups`: where each face's triangles start and how many, one after the other */
export interface Tri { vertices: ArrayLike<number>; triangles: ArrayLike<number>; /** faces whose triangles came out wrong */ wrong?: number }

/** Triangles in a tree of boxes: the nearest one to a point, and whether a point is inside. */
export class Skin {
  /** corners, nine numbers a triangle, in the tree's order */
  readonly P: Float64Array;
  /** which triangle of the mesh each one is */
  readonly id: Int32Array;
  readonly n: number;
  private box: Float64Array;
  private at: Int32Array; // per node: first triangle (leaf) or the right child, and how many triangles (0 = not a leaf)
  private nodes = 0;
  constructor(m: Tri, keep?: (t: number) => boolean) {
    const V = m.vertices, T = m.triangles, all: number[] = [];
    for (let t = 0; t < T.length / 3; t++) if (!keep || keep(t)) all.push(t);
    const n = (this.n = all.length);
    const c = new Float64Array(n * 3), ids = Int32Array.from(all), order = Int32Array.from(all.keys());
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[i * 3 + k] = V[T[ids[i] * 3] * 3 + k] + V[T[ids[i] * 3 + 1] * 3 + k] + V[T[ids[i] * 3 + 2] * 3 + k];
    this.box = new Float64Array(Math.max(1, 4 * Math.ceil(n / 2) + 2) * 6); this.at = new Int32Array(Math.max(1, 4 * Math.ceil(n / 2) + 2) * 2);
    this.P = new Float64Array(n * 9); this.id = new Int32Array(n);
    const build = (a: number, b: number): number => {
      const me = this.nodes++, B = this.box, o = me * 6;
      for (let k = 0; k < 3; k++) { B[o + k] = Infinity; B[o + 3 + k] = -Infinity; }
      for (let i = a; i < b; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) { const x = V[T[ids[order[i]] * 3 + j] * 3 + k]; if (x < B[o + k]) B[o + k] = x; if (x > B[o + 3 + k]) B[o + 3 + k] = x; }
      if (b - a <= 4) { this.at[me * 2] = a; this.at[me * 2 + 1] = b - a; return me; }
      const ax = [0, 1, 2].reduce((p, k) => (B[o + 3 + k] - B[o + k] > B[o + 3 + p] - B[o + p] ? k : p), 0);
      const part = order.subarray(a, b); part.sort((p, q) => c[p * 3 + ax] - c[q * 3 + ax]);
      const h = (a + b) >> 1;
      build(a, h); this.at[me * 2] = build(h, b); this.at[me * 2 + 1] = 0;
      return me;
    };
    if (n) build(0, n);
    for (let i = 0; i < n; i++) { this.id[i] = ids[order[i]]; for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) this.P[i * 9 + j * 3 + k] = V[T[this.id[i] * 3 + j] * 3 + k]; }
  }
  /** the box round it all */
  get bounds(): [number, number, number, number, number, number] { return Array.from(this.box.subarray(0, 6)) as [number, number, number, number, number, number]; }
  /** a triangle's outward direction, by its place in the tree (zero for one of no area) */
  normal(i: number): [number, number, number] {
    const p = this.P, o = i * 9, ux = p[o + 3] - p[o], uy = p[o + 4] - p[o + 1], uz = p[o + 5] - p[o + 2], vx = p[o + 6] - p[o], vy = p[o + 7] - p[o + 1], vz = p[o + 8] - p[o + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z);
    return l > 1e-14 ? [x / l, y / l, z / l] : [0, 0, 0];
  }
  /** the nearest point of the skin to x y z: how far, where, and on which triangle (-1: none within `limit`) */
  nearest(x: number, y: number, z: number, limit = Infinity): { d: number; q: [number, number, number]; tri: number } {
    let best = limit * limit, tri = -1; const q: [number, number, number] = [0, 0, 0], B = this.box, r = [0, 0, 0];
    if (!this.n) return { d: limit, q, tri };
    const gap = (o: number) => { const a = Math.max(B[o] - x, 0, x - B[o + 3]), b = Math.max(B[o + 1] - y, 0, y - B[o + 4]), c = Math.max(B[o + 2] - z, 0, z - B[o + 5]); return a * a + b * b + c * c; };
    const stack: number[] = [0];
    while (stack.length) {
      const me = stack.pop()!; if (gap(me * 6) >= best) continue;
      const k = this.at[me * 2 + 1];
      if (k) { for (let i = this.at[me * 2]; i < this.at[me * 2] + k; i++) { const d = closest(this.P, i * 9, x, y, z, r); if (d < best) { best = d; tri = i; q[0] = r[0]; q[1] = r[1]; q[2] = r[2]; } } continue; }
      const l = me + 1, h = this.at[me * 2];
      if (gap(l * 6) < gap(h * 6)) stack.push(h, l); else stack.push(l, h);
    }
    return { d: Math.sqrt(best), q, tri };
  }
  /** Is the point inside? How many times the skin winds round it, by the crossings of a ray: +1 out, -1 in. */
  inside(x: number, y: number, z: number): boolean {
    // three slightly turned rays, the odd one out loses: one that grazes an edge counts it twice or not at all
    let yes = 0;
    for (let k = 0; k < 3; k++) { if (this.winds(x, y, z, k) > 0.5) yes++; if (yes === 2 || k + 1 - yes === 2) break; }
    return yes >= 2;
  }
  private winds(x: number, y: number, z: number, axis: number): number {
    if (!this.n) return 0;
    // the ray along `axis`, leaning a little so it isn't level with a part's own flat faces
    const a = axis, b = (axis + 1) % 3, c = (axis + 2) % 3, sb = 0.00713 + 0.0031 * axis, sc = 0.01127 - 0.0023 * axis;
    const o = [x, y, z], B = this.box, P = this.P; let w = 0; const stack = [0];
    while (stack.length) {
      const me = stack.pop()!, q = me * 6, t1 = B[q + 3 + a] - o[a];
      if (t1 < 0) continue;
      const t0 = Math.max(0, B[q + a] - o[a]);
      // (the ray only climbs in b and c)
      if (o[b] + sb * t1 < B[q + b] || o[b] + sb * t0 > B[q + 3 + b] || o[c] + sc * t1 < B[q + c] || o[c] + sc * t0 > B[q + 3 + c]) continue;
      const k = this.at[me * 2 + 1];
      if (!k) { stack.push(me + 1, this.at[me * 2]); continue; }
      for (let i = this.at[me * 2]; i < this.at[me * 2] + k; i++) {
        const p = i * 9;
        const at = (j: number, u: number) => P[p + j * 3 + u] - o[u];
        const a0 = at(0, a), a1 = at(1, a), a2 = at(2, a);
        const u0 = at(0, b) - sb * a0, v0 = at(0, c) - sc * a0, u1 = at(1, b) - sb * a1, v1 = at(1, c) - sc * a1, u2 = at(2, b) - sb * a2, v2 = at(2, c) - sc * a2;
        const w0 = u1 * v2 - u2 * v1, w1 = u2 * v0 - u0 * v2, w2 = u0 * v1 - u1 * v0;
        if (!((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0))) continue;
        const s = w0 + w1 + w2; if (s === 0) continue;
        if ((w0 * a0 + w1 * a1 + w2 * a2) / s > 0) w += s > 0 ? 1 : -1;
      }
    }
    return w;
  }
  /** `count` points spread over the skin by area, the same ones every time, each with the triangle it's on */
  *spread(count: number): Generator<{ p: [number, number, number]; tri: number }> {
    const P = this.P, sum = new Float64Array(this.n + 1);
    for (let i = 0; i < this.n; i++) { const o = i * 9, ux = P[o + 3] - P[o], uy = P[o + 4] - P[o + 1], uz = P[o + 5] - P[o + 2], vx = P[o + 6] - P[o], vy = P[o + 7] - P[o + 1], vz = P[o + 8] - P[o + 2]; sum[i + 1] = sum[i] + Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2; }
    const total = sum[this.n]; if (!(total > 0)) return;
    for (let k = 0; k < count; k++) {
      const want = ((k + 0.5) / count) * total; let lo = 0, hi = this.n - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (sum[m + 1] < want) lo = m + 1; else hi = m; }
      // (two numbers that never fall into step with each other or with k)
      let u = (0.5 + (k + 1) * 0.7548776662466927) % 1, v = (0.5 + (k + 1) * 0.5698402909980532) % 1; if (u + v > 1) { u = 1 - u; v = 1 - v; }
      const o = lo * 9; yield { p: [0, 1, 2].map((j) => P[o + j] + u * (P[o + 3 + j] - P[o + j]) + v * (P[o + 6 + j] - P[o + j])) as [number, number, number], tri: lo };
    }
  }
}
/**
 * Places on a mesh just inside its creases (where it turns by more than 15°), `ins` away from them, on both sides: about `count`
 * of them, evenly along all the creases there are. It's by its edges that a step on a part goes wrong first.
 */
export function creases(m: Tri, ins: number[], count: number): { p: [number, number, number]; n: [number, number, number] }[] {
  const V = m.vertices, T = m.triangles, at = new Map<string, number>(), id = new Int32Array(V.length / 3);
  for (let i = 0; i < id.length; i++) { const k = `${Math.round(V[3 * i] * 1e5)},${Math.round(V[3 * i + 1] * 1e5)},${Math.round(V[3 * i + 2] * 1e5)}`; let j = at.get(k); if (j === undefined) at.set(k, (j = i)); id[i] = j; }
  const P = (i: number): [number, number, number] => [V[3 * i], V[3 * i + 1], V[3 * i + 2]], sides = new Map<number, { t: number; a: number; b: number }[]>(), N = V.length / 3;
  const normal = (t: number): [number, number, number] => { const [a, b, c] = [P(T[3 * t]), P(T[3 * t + 1]), P(T[3 * t + 2])], u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], x = u[1] * v[2] - u[2] * v[1], y = u[2] * v[0] - u[0] * v[2], z = u[0] * v[1] - u[1] * v[0], l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
  for (let t = 0; t < T.length / 3; t++) for (let k = 0; k < 3; k++) { const a = id[T[3 * t + k]], b = id[T[3 * t + ((k + 1) % 3)]]; if (a === b) continue; const key = Math.min(a, b) * N + Math.max(a, b), l = sides.get(key); if (l) l.push({ t, a, b }); else sides.set(key, [{ t, a, b }]); }
  const all: { a: number; b: number; n: [number, number, number]; L: number }[] = []; let total = 0;
  for (const l of sides.values()) {
    if (l.length !== 2) continue; const n = l.map((x) => normal(x.t)); if (n[0][0] * n[1][0] + n[0][1] * n[1][1] + n[0][2] * n[1][2] > 0.966) continue;
    l.forEach((x, i) => { const p = P(x.a), q = P(x.b), L = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); all.push({ a: x.a, b: x.b, n: n[i], L }); total += L; });
  }
  const out: { p: [number, number, number]; n: [number, number, number] }[] = [], step = (total * ins.length) / count; if (!(step > 0)) return out;
  let run = 0.5 * step;
  for (const w of ins) for (const { a, b, n, L } of all) {
    const p = P(a), q = P(b), u = [(q[0] - p[0]) / L, (q[1] - p[1]) / L, (q[2] - p[2]) / L], into = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
    for (; run < L; run += step) out.push({ p: [0, 1, 2].map((k) => p[k] + u[k] * run + into[k] * w) as [number, number, number], n });
    run -= L;
  }
  return out;
}
/** the nearest point (into `r`) of the triangle at P[o…] to x y z, and how far it is, squared */
function closest(P: Float64Array, o: number, x: number, y: number, z: number, r: number[]): number {
  const ax = P[o], ay = P[o + 1], az = P[o + 2], abx = P[o + 3] - ax, aby = P[o + 4] - ay, abz = P[o + 5] - az, acx = P[o + 6] - ax, acy = P[o + 7] - ay, acz = P[o + 8] - az;
  const at = (s: number, t: number) => { r[0] = ax + s * abx + t * acx; r[1] = ay + s * aby + t * acy; r[2] = az + s * abz + t * acz; const dx = x - r[0], dy = y - r[1], dz = z - r[2]; return dx * dx + dy * dy + dz * dz; };
  const px = x - ax, py = y - ay, pz = z - az, d1 = abx * px + aby * py + abz * pz, d2 = acx * px + acy * py + acz * pz;
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const qx = px - abx, qy = py - aby, qz = pz - abz, d3 = abx * qx + aby * qy + abz * qz, d4 = acx * qx + acy * qy + acz * qz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const sx = px - acx, sy = py - acy, sz = pz - acz, d5 = abx * sx + aby * sy + abz * sz, d6 = acx * sx + acy * sy + acz * sz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return at(1 - w, w); }
  const den = 1 / (va + vb + vc); return at(vb * den, vc * den);
}

/** a closed mesh's volume, the area of its skin, and its middle (of its mass, the same all through) */
export function meshMass(m: Tri): { volume: number; area: number; center: [number, number, number] } {
  const V = m.vertices, T = m.triangles, o = T.length ? T[0] * 3 : 0, x0 = V[o] ?? 0, y0 = V[o + 1] ?? 0, z0 = V[o + 2] ?? 0;
  let v = 0, a = 0, cx = 0, cy = 0, cz = 0;
  for (let i = 0; i + 2 < T.length; i += 3) {
    const p = T[i] * 3, q = T[i + 1] * 3, r = T[i + 2] * 3;
    const ax = V[p] - x0, ay = V[p + 1] - y0, az = V[p + 2] - z0, bx = V[q] - x0, by = V[q + 1] - y0, bz = V[q + 2] - z0, gx = V[r] - x0, gy = V[r + 1] - y0, gz = V[r + 2] - z0;
    const w = (ax * (by * gz - bz * gy) - ay * (bx * gz - bz * gx) + az * (bx * gy - by * gx)) / 6;
    v += w; cx += (w * (ax + bx + gx)) / 4; cy += (w * (ay + by + gy)) / 4; cz += (w * (az + bz + gz)) / 4;
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = gx - ax, wy = gy - ay, wz = gz - az;
    a += Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx) / 2;
  }
  return { volume: v, area: a, center: v ? [x0 + cx / v, y0 + cy / v, z0 + cz / v] : [x0, y0, z0] };
}
type MeshAsk = { tolerance: number; angularTolerance: number };
type Weighed = { volume(): number; area(): number; centerOfMass(): [number, number, number]; mesh(o: MeshAsk): Tri; displayMesh?(o: MeshAsk): Tri; bbox(): [[number, number, number], [number, number, number]] };
/**
 * A solid's volume, area and middle: the kernel's integrals over its true faces, exact to eight figures, where the
 * triangles it's drawn with bear them out (a quick, rough look: they can only be this far off). Where they don't (an
 * integral that went wrong over a face whose outline crosses itself made 73 mm³ of a part of 2,030), it's the triangles'
 * figure, from two fine meshes, one four times as fine as the other, carried on to where they're heading.
 */
export function weigh(s: Weighed): { volume: number; area: number; center: [number, number, number] } {
  const [lo, hi] = s.bbox(), size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  let v = NaN, a = NaN, c: [number, number, number] = [NaN, NaN, NaN];
  // (the middle first: the kernel works out all three in one go for it)
  try { c = s.centerOfMass(); } catch { /* the triangles', then */ }
  try { v = s.volume(); } catch { /* */ }
  try { a = s.area(); } catch { /* */ }
  const holds = (m: ReturnType<typeof meshMass>, t: number, k: number) => {
    const okV = Math.abs(v - m.volume) <= k * Math.abs(m.volume) + 1.2 * m.area * t;
    return { okV, okA: Math.abs(a - m.area) <= 3 * k * m.area, okC: okV && c.every((x, i) => Math.abs(x - m.center[i]) <= k * size) };
  };
  {
    const t = Math.max(0.02, size * 1e-3), ask = { tolerance: t, angularTolerance: 0.35 };
    // (a rough mesh's skin says little: a thread's has a quarter too much. But the area comes of the same pass as the volume)
    try { const m = meshMass(s.displayMesh ? s.displayMesh(ask) : s.mesh(ask)), h = holds(m, t, 0.015); if (h.okV && h.okC && a > 0.6 * m.area && a < 1.1 * m.area) return { volume: v, area: a, center: c }; } catch { /* a finer one, then */ }
  }
  const t = Math.max(0.004, size * 4e-5), closer = s.mesh({ tolerance: t, angularTolerance: 0.08 });
  // (triangles that are known to be wrong bear nothing out)
  if (closer.wrong && [v, a, ...c].every(Number.isFinite)) return { volume: v, area: a, center: c };
  const fine = meshMass(closer), h = holds(fine, t, 0.003);
  if (h.okV && h.okA && h.okC) return { volume: v, area: a, center: c };
  const rough = meshMass(s.mesh({ tolerance: 4 * t, angularTolerance: 0.16 })), on = (f: number, r: number) => f + (f - r) / 3;
  return { volume: h.okV ? v : on(fine.volume, rough.volume), area: h.okA ? a : on(fine.area, rough.area), center: h.okC ? c : fine.center };
}
/** the volume a closed mesh holds */
export function meshVolume(m: Tri): number {
  const p = m.vertices, t = m.triangles; let v = 0;
  for (let k = 0; k < t.length; k += 3) { const a = t[k] * 3, b = t[k + 1] * 3, c = t[k + 2] * 3; v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]); }
  return v / 6;
}

/** What a check found: how many places were looked at, how many were wrong, and the first few of those. */
export interface Verdict { ok: boolean; looked: number; wrong: number; where: { p: [number, number, number]; what: string }[] }
class Tally {
  looked = 0; wrong = 0; where: Verdict["where"] = [];
  /** something that's wrong however few places it's seen in */
  never(p: [number, number, number], what: string) { this.wrong = Math.max(this.wrong + 1, Math.ceil(0.006 * this.looked) + 2); if (this.where.length < 8) this.where.push({ p, what }); }
  see(right: boolean, p: [number, number, number], what: string) { this.looked++; if (right) return; this.wrong++; if (this.where.length < 8) this.where.push({ p, what }); }
  /** wrong here and there is a mesh's facets; wrong in one place in a hundred is the part */
  get verdict(): Verdict { return { ok: this.looked > 0 && this.wrong <= Math.max(1, this.looked * 0.006), looked: this.looked, wrong: this.wrong, where: this.where }; }
}

/**
 * A part hollowed to a wall `th` thick with some faces open, against what that means: what lies within `th` of a face
 * that stays is wall, everything deeper is empty, and nothing lies outside the part it was made from.
 * `open(t)`: is triangle t of `before` on an open face? `slack`: how far the meshes may lie from the true surface.
 * `missing(p)`: is there no wall at a place where there must be, by the kernel's own word? One such place is enough then.
 */
export function checkShell(before: Tri, open: (t: number) => boolean, after: Tri, th: number, slack: number, points = 320, missing?: (p: [number, number, number]) => boolean): Verdict {
  const was = new Skin(before), kept = new Skin(before, (t) => !open(t)), now = new Skin(after), T = new Tally();
  const m = Math.min(0.3 * th, Math.max(0.01, 2.5 * slack));
  // (the rim: where a face that stays runs into an open one. Only asked about when something looks wrong)
  let openings: Skin | null = null;
  const atRim = (q: [number, number, number]) => (openings ??= new Skin(before, open)).nearest(...q, m).tri >= 0;
  const look = (p: [number, number, number]) => {
    if (was.nearest(...p).d < m || !was.inside(...p)) return;
    const { d, q, tri } = kept.nearest(...p);
    // only straight under a face: nearest to an inside corner, or to the rim of an opening, a wall may be mitred or end
    // squarely, and either is right (a round that runs smoothly into the opening ends squarely under its own edge: what
    // lies a hair past it isn't wall)
    const n = kept.normal(tri), dot = ((q[0] - p[0]) * n[0] + (q[1] - p[1]) * n[1] + (q[2] - p[2]) * n[2]) / d;
    if (!(dot > 0.97)) return;
    if (d < th - m) { const right = now.inside(...p); if (!right && !atRim(q) && missing?.(p)) T.never(p, "a piece of the wall is missing"); else if (right || !atRim(q)) T.see(right, p, "a piece of the wall is missing"); }
    else if (d > th * 1.04 + m) { const right = !now.inside(...p); if (right || !atRim(q)) T.see(right, p, "material left where it should be hollow"); }
  };
  for (const { p, tri } of was.spread(points)) {
    const n = was.normal(tri), isOpen = open(was.id[tri]);
    for (const k of isOpen ? [0.25, 0.7, 1.6] : [0.5, 0.88, 1.3, 2.2]) look([p[0] - n[0] * k * th, p[1] - n[1] * k * th, p[2] - n[2] * k * th]);
  }
  // by the edges, where what's wrong is often too small to be met by chance (a pocket's corner that comes out through a rod's side: a
  // bit of wall 3 mm² big wasn't there, one time in three without a word)
  if (missing) for (const { p, n } of creases(before, [0.3 * th, 0.8 * th], 1.5 * points)) for (const k of [0.5, 0.88]) look([p[0] - n[0] * k * th, p[1] - n[1] * k * th, p[2] - n[2] * k * th]);
  // nothing outside the part it was: the result's own skin, a little in
  for (const { p, tri } of now.spread(Math.round(points / 2))) {
    const n = now.normal(tri), q: [number, number, number] = [p[0] - n[0] * 0.02 * th, p[1] - n[1] * 0.02 * th, p[2] - n[2] * 0.02 * th];
    const d = was.nearest(...q).d; if (d > m) T.see(was.inside(...q), q, "material outside the part");
  }
  // no crack through the wall: walls put together of pieces that don't quite meet (one 0.007 mm wide, all round a countersink). Where
  // two walls run into one another the hollow between them comes to nothing: that isn't one, being as deep as it should be
  for (const { p, tri } of now.spread(4 * points)) {
    const n = now.normal(tri), q: [number, number, number] = [p[0] + n[0] * 0.02, p[1] + n[1] * 0.02, p[2] + n[2] * 0.02]; if (!now.inside(...q)) continue;
    const o = now.normal(now.nearest(...q).tri); if (o[0] * n[0] + o[1] * n[1] + o[2] * n[2] < -0.8 && was.inside(...q) && was.nearest(...q).d > m && [0.003, 0.006, 0.01, 0.015].some((h) => { const g: [number, number, number] = [p[0] + n[0] * h, p[1] + n[1] * h, p[2] + n[2] * h]; return !now.inside(...g) && kept.nearest(...g).d < th - m; })) { T.never(p, "a crack through the wall"); break; }
  }
  return T.verdict;
}
