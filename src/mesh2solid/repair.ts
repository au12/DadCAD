// Mesh repair before recognition: close small open gaps, find enclosed cavities and paper-thin leftovers.
import * as fit from "./fit";
import { type RawMesh, Topo, boundaryLoops, volume } from "./mesh";
import { addScaled, sub, type V3 } from "./la";

/**
 * Fill every boundary loop with a patch that follows the surrounding surface (a few rings shrinking to a centre,
 * projected onto the primitive that fits the faces around the gap). Returns the closed mesh, or null if it had no gaps.
 */
export function closeGaps(topo: Topo, tol: number): { mesh: RawMesh; filled: number } | null {
  const F = topo.F;
  const loops = boundaryLoops(F);
  if (!loops.length) return null;
  const V: number[] = Array.from(topo.V);
  const outF: number[] = Array.from(F);
  const vf = new Map<number, number[]>();
  for (let t = 0; t < topo.nf; t++) for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; const l = vf.get(v); if (l) l.push(t); else vf.set(v, [t]); }
  let filled = 0;
  for (const loop of loops) {
    const n = loop.length;
    if (n > 2000) continue; // a whole missing side: not a gap we can guess
    const ring = new Set<number>();
    for (const v of loop) for (const t of vf.get(v) ?? []) ring.add(t);
    const ring2 = new Set(ring);
    for (const t of ring) for (let k = 0; k < 3; k++) for (const u of vf.get(F[3 * t + k]) ?? []) ring2.add(u);
    let model: fit.Model | null = null;
    if (ring2.size >= 4) {
      const d = topo.regionData([...ring2]);
      model = fit.bestFit(d.V, d.C, d.N, Math.max(tol * 3, 0.05), (40 * Math.PI) / 180);
    }
    const P = loop.map((v) => topo.vertex(v));
    const c: V3 = [0, 0, 0];
    for (const p of P) { c[0] += p[0] / n; c[1] += p[1] / n; c[2] += p[2] / n; }
    const K = Math.max(1, Math.min(8, Math.floor(n / 6)));
    const rings: number[][] = [loop];
    for (let k = 1; k <= K; k++) {
      const s = 1 - k / (K + 1);
      const idx: number[] = [];
      for (const p of P) {
        let q = addScaled(c, sub(p, c), s);
        if (model) q = fit.project(model, q);
        idx.push(V.length / 3); V.push(...q);
      }
      rings.push(idx);
    }
    const cen = model ? fit.project(model, c) : c;
    const ci = V.length / 3; V.push(...cen);
    for (let k = 0; k < rings.length - 1; k++) {
      const A = rings[k], B = rings[k + 1];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        // the loop runs along boundary half-edges a→b; the patch must hold b→a
        outF.push(A[j], A[i], B[i], A[j], B[i], B[j]);
      }
    }
    const last = rings[rings.length - 1];
    for (let i = 0; i < n; i++) outF.push(last[(i + 1) % n], last[i], ci);
    filled++;
  }
  if (!filled) return null;
  return { mesh: { V: Float64Array.from(V), F: Int32Array.from(outF) }, filled };
}

/** generalised winding number of a point w.r.t. a triangle set */
function winding(p: V3, V: Float64Array, F: Int32Array, tris: number[]): number {
  let s = 0;
  for (const t of tris) {
    const a = sub([V[3 * F[3 * t]], V[3 * F[3 * t] + 1], V[3 * F[3 * t] + 2]], p);
    const b = sub([V[3 * F[3 * t + 1]], V[3 * F[3 * t + 1] + 1], V[3 * F[3 * t + 1] + 2]], p);
    const c = sub([V[3 * F[3 * t + 2]], V[3 * F[3 * t + 2] + 1], V[3 * F[3 * t + 2] + 2]], p);
    const la = Math.hypot(...a), lb = Math.hypot(...b), lc = Math.hypot(...c);
    const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    const den = la * lb * lc + (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * lc + (b[0] * c[0] + b[1] * c[1] + b[2] * c[2]) * la + (c[0] * a[0] + c[1] * a[1] + c[2] * a[2]) * lb;
    s += 2 * Math.atan2(det, den);
  }
  return s / (4 * Math.PI);
}

export interface BodyInfo { tris: number[][]; volume: number[]; area: number[]; cavityOf: Map<number, number>; slivers: Set<number> }

/** mesh pieces: their volume and area, which ones are cavities inside another, and which are paper-thin leftovers */
export function bodies(topo: Topo, tol: number): BodyInfo {
  const n = topo.nBodies;
  const tris: number[][] = Array.from({ length: n }, () => []);
  for (let t = 0; t < topo.nf; t++) tris[topo.body[t]].push(t);
  const vol = tris.map((ts) => volume(topo.V, topo.F, ts));
  const area = tris.map((ts) => topo.area(ts));
  const slivers = new Set<number>();
  for (let b = 0; b < n; b++) if (area[b] > 0 && (2 * Math.abs(vol[b])) / area[b] < Math.max(tol, 0.01)) slivers.add(b);
  const cavityOf = new Map<number, number>();
  if (n >= 2) {
    const box = tris.map((ts) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const v of topo.verts(ts)) for (let k = 0; k < 3; k++) { const x = topo.V[3 * v + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
      return { lo, hi, size: (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]) };
    });
    const order = [...Array(n).keys()].sort((a, b) => box[b].size - box[a].size);
    for (let b = 0; b < n; b++) {
      if (slivers.has(b)) continue;
      let best = -1;
      for (const o of order) {
        if (o === b || slivers.has(o)) continue;
        const inside = [0, 1, 2].every((k) => box[o].lo[k] <= box[b].lo[k] + 1e-9 && box[o].hi[k] >= box[b].hi[k] - 1e-9);
        if (!inside) continue;
        const sample = tris[b].filter((_, i) => i % Math.max(1, Math.floor(tris[b].length / 5)) === 0).slice(0, 5);
        const ok = sample.every((t) => Math.abs(winding([topo.TC[3 * t], topo.TC[3 * t + 1], topo.TC[3 * t + 2]], topo.V, topo.F, tris[o])) > 0.5);
        if (ok && (best < 0 || box[o].size < box[best].size)) best = o;
      }
      if (best >= 0) cavityOf.set(b, best);
    }
  }
  return { tris, volume: vol, area, cavityOf, slivers };
}

/** orient every piece outward: solids positive, cavities (pieces inside another) negative */
export function orientPieces(m: RawMesh, topo: Topo, info: BodyInfo): boolean {
  let flipped = false;
  for (let b = 0; b < info.tris.length; b++) {
    // a cavity inside a solid is the solid's inner wall: its facets face into the hole (negative volume)
    let depth = 0; for (let x = b; info.cavityOf.has(x) && depth < 20; x = info.cavityOf.get(x)!) depth++;
    const wantPositive = depth % 2 === 0;
    if ((info.volume[b] > 0) !== wantPositive && Math.abs(info.volume[b]) > 0) {
      for (const t of info.tris[b]) { const x = m.F[3 * t + 1]; m.F[3 * t + 1] = m.F[3 * t + 2]; m.F[3 * t + 2] = x; }
      info.volume[b] = -info.volume[b];
      flipped = true;
    }
  }
  void topo;
  return flipped;
}
