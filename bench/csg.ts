// A part made of boxes, cylinders, cones, balls and rings, twice over: as DadCAD's kernel makes it, and as what a straight
// line through it goes in and out of, worked out from the primitives alone. See csgfuzz.ts.
import { meshVolume } from "../src/kernel/verify";
import { K } from "../tests/lib";
export type Iv = [number, number];
export interface Prim { k: "box" | "cyl" | "cone" | "ball" | "ring"; ax: 0 | 1 | 2; c: number[]; p: number[] }
/** where a line parallel to z at (x, y) is inside a primitive. A primitive's axis is turned onto x, y or z by swapping coordinates. */
export function along(q: Prim, x: number, y: number): Iv[] {
  const X = x - q.c[0], Y = y - q.c[1], z0 = q.c[2], circle = (h2: number): Iv[] => (h2 > 0 ? [[z0 - Math.sqrt(h2), z0 + Math.sqrt(h2)]] : []);
  if (q.k === "box") return Math.abs(X) < q.p[0] / 2 && Math.abs(Y) < q.p[1] / 2 ? [[z0 - q.p[2] / 2, z0 + q.p[2] / 2]] : [];
  if (q.k === "ball") return circle(q.p[0] ** 2 - X * X - Y * Y);
  if (q.ax === 2) {
    const d = Math.hypot(X, Y);
    if (q.k === "cyl") return d < q.p[0] ? [[z0, z0 + q.p[1]]] : [];
    if (q.k === "cone") { const [a, b, h] = q.p; if (a === b) return d < a ? [[z0, z0 + h]] : []; const t = (d - a) / (b - a) * h; return b < a ? (t > 0 ? [[z0, z0 + Math.min(h, t)]] : []) : (t < h ? [[z0 + Math.max(0, t), z0 + h]] : []); }
    const m = q.p[1] ** 2 - (d - q.p[0]) ** 2; return circle(m);
  }
  // along its own axis, and across it
  const s = q.ax === 0 ? X : Y, w = q.ax === 0 ? Y : X;
  if (q.k === "cyl") return s > 0 && s < q.p[1] ? circle(q.p[0] ** 2 - w * w) : [];
  if (q.k === "cone") { const [a, b, h] = q.p; return s > 0 && s < h ? circle((a + (b - a) * s / h) ** 2 - w * w) : []; }
  const m = q.p[1] ** 2 - s * s; if (m <= 0) return []; const g = Math.sqrt(m), out = (q.p[0] + g) ** 2 - w * w, inn = (q.p[0] - g) ** 2 - w * w; if (out <= 0) return []; const o = Math.sqrt(out); if (inn <= 0) return [[z0 - o, z0 + o]]; const i = Math.sqrt(inn); return [[z0 - o, z0 - i], [z0 + i, z0 + o]];
}
export const mix = (a: Iv[], b: Iv[], op: string): Iv[] => { const ts = [...a.flat(), ...b.flat()].sort((p, q) => p - q), has = (l: Iv[], t: number) => l.some((v) => t > v[0] && t < v[1]), out: Iv[] = []; for (let i = 0; i + 1 < ts.length; i++) { if (ts[i + 1] - ts[i] < 1e-12) continue; const m = (ts[i] + ts[i + 1]) / 2, x = has(a, m), y = has(b, m); if (op === "join" ? x || y : op === "cut" ? x && !y : x && y) { const l = out[out.length - 1]; if (l && Math.abs(l[1] - ts[i]) < 1e-12) l[1] = ts[i + 1]; else out.push([ts[i], ts[i + 1]]); } } return out; };
/** the same line through a mesh */
function through(m: { vertices: ArrayLike<number>; triangles: ArrayLike<number> }, xs: number[], ys: number[]): Iv[][] {
  const hits: number[][] = xs.map(() => []), v = m.vertices, t = m.triangles, lo = Math.min(...xs), hi = Math.max(...xs), ly = Math.min(...ys), hy = Math.max(...ys), B = 32, cell = new Map<number, number[]>(), ci = (x: number) => Math.max(0, Math.min(B - 1, Math.floor((x - lo) / (hi - lo + 1e-9) * B))), cj = (y: number) => Math.max(0, Math.min(B - 1, Math.floor((y - ly) / (hy - ly + 1e-9) * B)));
  xs.forEach((x, i) => { const k = ci(x) * B + cj(ys[i]); (cell.get(k) ?? cell.set(k, []).get(k)!).push(i); });
  for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3], x0 = Math.min(v[a], v[b], v[c]), x1 = Math.max(v[a], v[b], v[c]), y0 = Math.min(v[a + 1], v[b + 1], v[c + 1]), y1 = Math.max(v[a + 1], v[b + 1], v[c + 1]), D = (v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[c] - v[a]) * (v[b + 1] - v[a + 1]); if (Math.abs(D) < 1e-14) continue;
    for (let p = ci(x0); p <= ci(x1); p++) for (let q = cj(y0); q <= cj(y1); q++) for (const r of cell.get(p * B + q) ?? []) { const x = xs[r], y = ys[r], u = ((x - v[a]) * (v[c + 1] - v[a + 1]) - (v[c] - v[a]) * (y - v[a + 1])) / D, w = ((v[b] - v[a]) * (y - v[a + 1]) - (x - v[a]) * (v[b + 1] - v[a + 1])) / D; if (u >= 0 && w >= 0 && u + w <= 1) hits[r].push(v[a + 2] + u * (v[b + 2] - v[a + 2]) + w * (v[c + 2] - v[a + 2])); } }
  return hits.map((h) => { h.sort((p, q) => p - q); const out: Iv[] = []; for (let i = 0; i + 1 < h.length; i += 2) out.push([h[i], h[i + 1]]); return out; });
}
export const total = (l: Iv[]) => l.reduce((s, v) => s + v[1] - v[0], 0);
const XZ: any = { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] };
/** made as DadCAD makes them (a cone and a ring are turned), then laid along x or y */
export function make(q: Prim): any {
  let s: any;
  if (q.k === "box") return (K.box(q.p[0], q.p[1], q.p[2]) as any).translate([q.c[0], q.c[1], q.c[2] - q.p[2] / 2]);
  if (q.k === "ball") return (K.sphere(q.p[0]) as any).translate(q.c);
  if (q.k === "cyl") return K.cylinder(q.p[0], q.p[1], q.c as any, [[1, 0, 0], [0, 1, 0], [0, 0, 1]][q.ax] as any);
  if (q.k === "cone") { const side = K.pen([0, 0]).hLine(q.p[0]).lineTo([q.p[1], q.p[2]]); s = ((q.p[1] ? side.hLineTo(0) : side).close() as any).revolve(XZ, [0, 0, 1]); }
  else s = (K.circle2(q.p[1]).translate(q.p[0], 0) as any).revolve(XZ, [0, 0, 1]);
  if (q.ax === 0) s = s.rotate(90, [0, 0, 0], [0, 1, 0]); if (q.ax === 1) s = s.rotate(-90, [0, 0, 0], [1, 0, 0]);
  return s.translate(q.c);
}
export const words = (q: Prim) => `${q.k}${q.k === "box" || q.k === "ball" ? "" : "xyz"[q.ax]} ${q.p.join("/")} at ${q.c.join(",")}`;
/** lines to try it along: a grid of G by G over the workpiece, each a little off the grid */
export function lines(G: number): { xs: number[]; ys: number[]; cell: number } { const xs: number[] = [], ys: number[] = []; for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) { xs.push(-16 + 32 * (i + 0.5 + 0.4 * Math.sin(i * 12.9898 + j * 78.233)) / G); ys.push(-16 + 32 * (j + 0.5 + 0.4 * Math.cos(i * 39.346 + j * 11.135)) / G); } return { xs, ys, cell: (32 / G) ** 2 }; }
/** the exact part along those lines, after a list of operations */
export function exact(log: [string, Prim][], xs: number[], ys: number[]): Iv[][] { let w: Iv[][] = []; for (const [op, q] of log) { const t = xs.map((x, i) => along(q, x, ys[i])); w = op === "new" ? t : w.map((v, i) => mix(v, t[i], op)); } return w; }
/**
 * How far a solid's mesh is from that: the volume where one is and the other isn't, and how many lines disagree by more
 * than a hair. With the operations (`log`), a line that disagrees is tried 0.03 mm to each side too: one that grazes a
 * round side runs inside the mesh's chords or outside them as it happens. What's only just too far off is looked at again
 * with triangles five times as close (`fine`): on a thin crescent between two balls their own sag came to the limit, 2.2 mm³
 * of a part that was right to seven figures. A part that's wrong stays as far off.
 */
export function against(r: any, want: Iv[][], xs: number[], ys: number[], cell: number, log?: [string, Prim][], fine = false): { V: number; off: number; bad: number; why: string; held: number; mesh: any } {
  const V = want.reduce((a, l) => a + total(l), 0) * cell; let have: Iv[][], mesh: any = null; let why = "";
  try { mesh = r.faces.length ? r.mesh(fine ? { tolerance: 0.002, angularTolerance: 0.05 } : { tolerance: 0.01, angularTolerance: 0.12 }) : null; have = mesh ? through(mesh, xs, ys) : xs.map(() => []); } catch { have = xs.map(() => []); why = "no mesh"; }
  const gap = (i: number, h: Iv[]) => total(mix(want[i], h, "cut")) + total(mix(h, want[i], "cut")), ds = xs.map((_, i) => gap(i, have[i]));
  // (a line right through a corner of the mesh can be counted wrong: a hair to the side)
  const again = ds.flatMap((d, i) => (d > 0.15 ? [i] : [])); if (again.length && mesh) { const h = through(mesh, again.map((i) => xs[i] + 3.1e-4), again.map((i) => ys[i] + 2.3e-4)); again.forEach((i, k) => { ds[i] = Math.min(ds[i], gap(i, h[k])); }); }
  if (log && mesh) for (const i of ds.flatMap((d, i) => (d > 0.15 ? [i] : [])).slice(0, 40)) {
    const X = [0.03, -0.03, 0, 0].map((d) => xs[i] + d), Y = [0, 0, 0.03, -0.03].map((d) => ys[i] + d), w = exact(log, X, Y), h = through(mesh, X, Y);
    w.forEach((l, k) => { ds[i] = Math.min(ds[i], total(mix(l, h[k], "cut")) + total(mix(h[k], l, "cut"))); });
  }
  const worst = Math.max(0, ...ds), one = worst > 0.15 ? worst : 0, bad = ds.filter((d) => d > 0.15).length, off = (ds.reduce((a, d) => a + d, 0) - one) * cell; // (one line alone is no evidence)
  const most = Math.max(2, 0.004 * V + 0.03 * V ** (2 / 3)), many = bad > 0.004 * xs.length;
  if (!why && !fine && !many && off > most && off < 3 * most) return against(r, want, xs, ys, cell, log, true);
  if (!why && (off > most || many)) why = "wrong"; return { V, off, bad, why, held: mesh ? meshVolume(mesh) : 0, mesh };
}
/**
 * How much of a mesh's skin isn't where the exact part's is, or faces the wrong way: a hair in from the middle of each
 * triangle must be material and a hair out from it none (a finer hair where the part is that thin). (Lines miss a thin sheet they run along.) Every triangle is
 * looked at up to `most`, then every so many.
 */
export function skinOff(m: any, log: [string, Prim][], most = 5000): { area: number; off: number } {
  const inside = (x: number, y: number, z: number) => { let w: Iv[] = []; for (const [op, q] of log) { const t = along(q, x, y); w = op === "new" ? t : mix(w, t, op); } return w.some(([a, b]) => z > a && z < b); };
  const v = m.vertices, t = m.triangles, step = Math.max(1, Math.ceil(t.length / 3 / most)) * 3; let area = 0, off = 0;
  for (let k = 0; k < t.length; k += step) {
    const a = t[k] * 3, b = t[k + 1] * 3, c = t[k + 2] * 3, ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2], wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, L = Math.hypot(nx, ny, nz); if (L < 1e-7) continue; area += L / 2;
    // (a big one in many places: its middle may lie where the part only just touches itself)
    const e = 0.03 / L, n = Math.min(14, Math.max(1, Math.ceil(Math.sqrt(L)))), one = L / 2 / (n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j < 2 * (n - i) - 1; j++) {
      const up = j % 2 === 0, q = (j - (up ? 0 : 1)) / 2, f = (i + (up ? 1 / 3 : 2 / 3)) / n, g = (q + (up ? 1 / 3 : 2 / 3)) / n;
      const x = v[a] + f * ux + g * wx, y = v[a + 1] + f * uy + g * wy, z = v[a + 2] + f * uz + g * wz;
      if (![1, 0.3, 0.1, 0.03].some((k) => !inside(x + nx * e * k, y + ny * e * k, z + nz * e * k) && inside(x - nx * e * k, y - ny * e * k, z - nz * e * k))) off += one;
    }
  }
  return { area, off };
}
/** the test tested: each primitive's mesh against its own lines */
export function selfTest(): void {
  for (const k of ["box", "cyl", "cone", "ball", "ring"] as const) for (const ax of [0, 1, 2] as const) { const q: Prim = { k, ax, c: [1, 0.5, 2], p: k === "box" ? [4, 6, 8] : k === "cyl" ? [3, 7] : k === "cone" ? [4, 1.5, 6] : k === "ball" ? [4] : [5, 2] }; const xs: number[] = [], ys: number[] = []; for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) { xs.push(-9 + 0.5 * i + 0.013); ys.push(-9 + 0.5 * j + 0.017); } const m = make(q).mesh({ tolerance: 0.005, angularTolerance: 0.1 }), have = through(m, xs, ys); let off = 0, all = 0; xs.forEach((x, i) => { const w = along(q, x, ys[i]); all += total(w); off += total(mix(w, have[i], "cut")) + total(mix(have[i], w, "cut")); }); if (off > 0.01 * all) throw new Error(`the test itself is wrong about a ${k} along ${"xyz"[ax]}: ${off} of ${all}`); }
}
