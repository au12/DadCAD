// Mesh repair before recognition: close small open gaps, find enclosed cavities and paper-thin leftovers.
import * as fit from "./fit";
import { type RawMesh, Topo, boundaryLoops, volume } from "./mesh";
import { addScaled, sub, type V3, hyp } from "./la";

/**
 * Flaps: triangles hanging off the surface by edges three or more triangles share, with nothing else round them — a
 * quad written twice with its corners in another order, a stray facet left on a face. Every edge of such a triangle is
 * either open (no other triangle) or crowded; a triangle with any ordinary edge (shared with exactly one other) is part
 * of a surface and stays. Dropped a few rounds over (a flap of two triangles goes from the outside in). Returns the
 * mesh without them, or null when there were none.
 */
export function dropFlaps(m: RawMesh): { mesh: RawMesh; dropped: number } | null {
  let F = m.F, dropped = 0;
  const ek = (a: number, b: number) => (a < b ? a * 0x200000 + b : b * 0x200000 + a);
  for (let pass = 0; pass < 4; pass++) {
    const nf = F.length / 3, count = new Map<number, number>();
    for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) { const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]); count.set(e, (count.get(e) ?? 0) + 1); }
    const keep: number[] = [];
    let gone = 0;
    for (let t = 0; t < nf; t++) {
      let open = 0, crowded = 0;
      for (let k = 0; k < 3; k++) { const n = count.get(ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]))!; if (n === 1) open++; else if (n >= 3) crowded++; }
      if (crowded >= 1 && open >= 1 && open + crowded === 3) gone++;
      else keep.push(t);
    }
    if (!gone) break;
    const G = new Int32Array(3 * keep.length);
    keep.forEach((t, i) => { G[3 * i] = F[3 * t]; G[3 * i + 1] = F[3 * t + 1]; G[3 * i + 2] = F[3 * t + 2]; });
    F = G; dropped += gone;
  }
  return dropped ? { mesh: { ...m, F }, dropped } : null;
}

/**
 * Close the cracks that are T-junctions: an open edge with open-edge corners of the other side lying along it (one
 * long edge against several short ones — CAD exporters that mesh each face on its own write these, and a 3MF in
 * rounded numbers leaves its seams so). Each such edge's triangle is split at those corners, so the two sides share
 * edges and the crack is gone, with no triangle added over it. Filled as a gap instead, the crack round a whole face
 * got a second copy of the face laid over it (the feature block's top, v0.25: twice its area, and no face made).
 * Returns the mesh with the edges split, or null when nothing was split.
 */
export function fixTJunctions(m: RawMesh, scale: number): { mesh: RawMesh; splits: number } | null {
  let F = Array.from(m.F);
  const V = m.V;
  // (a corner on an edge is on it to rounding: a few millionths of the part, and never more than a ten-thousandth of
  // the edge — so a file of garbled numbers can't have every corner "on" every edge)
  const epsOf = (L: number) => Math.max(1e-9, Math.min(scale * 2e-6, 1e-4 * L));
  let splits = 0, budget = -1;
  for (let pass = 0; pass < 6; pass++) {
    const nt = F.length / 3;
    const uses = new Map<number, number>();
    const K = 0x200000;
    const ukey = (a: number, b: number) => (a < b ? a * K + b : b * K + a);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const e = ukey(F[3 * t + k], F[3 * t + (k + 1) % 3]); uses.set(e, (uses.get(e) ?? 0) + 1); }
    const open: [number, number][] = [];   // (triangle, which edge)
    const bv = new Set<number>();
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
      const a = F[3 * t + k], b = F[3 * t + (k + 1) % 3];
      if (uses.get(ukey(a, b)) === 1) { open.push([t, k]); bv.add(a); bv.add(b); }
    }
    if (!open.length || open.length * bv.size > 4e7) break;
    // (each corner of the crack goes into an edge once: more splits than that is no T-junction — leave it to the gaps)
    if (budget < 0) budget = 2 * bv.size;
    const cand = [...bv];
    // (each triangle split along one of its edges a pass: the pieces are looked at again next pass)
    const done = new Set<number>();
    const add: number[] = [], drop = new Set<number>();
    for (const [t, k] of open) {
      if (done.has(t)) continue;
      const a = F[3 * t + k], b = F[3 * t + (k + 1) % 3], c = F[3 * t + (k + 2) % 3];
      const ax = V[3 * a], ay = V[3 * a + 1], az = V[3 * a + 2];
      const dx = V[3 * b] - ax, dy = V[3 * b + 1] - ay, dz = V[3 * b + 2] - az, L2 = dx * dx + dy * dy + dz * dz;
      if (!(L2 > 0)) continue;
      const eps = epsOf(Math.sqrt(L2));
      const on: [number, number][] = [];
      for (const v of cand) {
        if (v === a || v === b || v === c) continue;
        const px = V[3 * v] - ax, py = V[3 * v + 1] - ay, pz = V[3 * v + 2] - az;
        const s = (px * dx + py * dy + pz * dz) / L2;
        if (!(s > 1e-6 && s < 1 - 1e-6)) continue;
        const ex = px - s * dx, ey = py - s * dy, ez = pz - s * dz;
        if (ex * ex + ey * ey + ez * ez <= eps * eps) on.push([s, v]);
      }
      if (!on.length) continue;
      on.sort((x, y) => x[0] - y[0]);
      const chain = [a, ...on.map((x) => x[1]), b];
      for (let i = 0; i + 1 < chain.length; i++) add.push(chain[i], chain[i + 1], c);
      drop.add(t); done.add(t);
      splits += on.length;
      if (splits > budget) return null;
    }
    if (!drop.size) break;
    // (not pushed in one spread: a big mesh's triangles are more arguments than a call can take — found by fuzzing)
    const keep: number[] = [];
    for (let t = 0; t < nt; t++) if (!drop.has(t)) keep.push(F[3 * t], F[3 * t + 1], F[3 * t + 2]);
    for (const x of add) keep.push(x);
    F = keep;
  }
  return splits ? { mesh: { V, F: Int32Array.from(F) }, splits } : null;
}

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
    // a missing triangle or two is put back as just that: rings round a three-corner hole made nine triangles of one,
    // and a file missing a few thousand came out five times its size (found by fuzzing)
    if (n <= 5) {
      for (let k = 1; k + 1 < n; k++) outF.push(loop[0], loop[k + 1], loop[k]);
      filled++;
      continue;
    }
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
    // (rings to follow the surface round a big gap; a small one is a fan round its middle)
    const K = n < 12 ? 0 : Math.max(1, Math.min(8, Math.floor(n / 6)));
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
    const la = hyp(...a), lb = hyp(...b), lc = hyp(...c);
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
