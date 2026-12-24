// Screw threads, found before anything else. A thread's flanks are helicoids: sliding along the axis by p/2π for every
// radian turned maps them onto themselves, so the "screw field" v(x) = a × (x − o) + (p/2π)·a is tangent to them and
// every facet normal n satisfies n·(a×(x−o)) + (p/2π)·(n·a) = 0. Each sloping facet therefore votes for a pitch; on a
// thread the votes agree. Faces of revolution (cylinders, cones, flat ends) vote 0 or nothing and are left out.
import type { ThreadModel } from "./fit";
import { type V3, addScaled, cross, dot, eigh3, eighN, fitCircle2d, percentile, perpBasis, scatter, sub, unit, hyp } from "./la";
import type { Topo } from "./mesh";
import { matchThread } from "../core/threads";
import { windsRound } from "./segment";

export interface FoundThread { tris: number[]; model: ThreadModel }

/** threads in the mesh, each with its triangles (big flat faces never belong to one) */
export function findThreads(topo: Topo, tol: number): FoundThread[] {
  const nf = topo.nf;
  // big flat faces split the mesh into candidate areas
  const flat = new Uint8Array(nf);
  {
    const COPL = Math.cos((0.5 * Math.PI) / 180);
    const seen = new Uint8Array(nf);
    let total = 0; for (let t = 0; t < nf; t++) total += topo.TA[t];
    for (let s = 0; s < nf; s++) {
      if (seen[s]) continue;
      const grp = [s]; seen[s] = 1;
      for (let i = 0; i < grp.length; i++) {
        const t = grp[i];
        for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) {
          const o = topo.nbrList[k];
          if (seen[o]) continue;
          if (topo.TN[3 * t] * topo.TN[3 * o] + topo.TN[3 * t + 1] * topo.TN[3 * o + 1] + topo.TN[3 * t + 2] * topo.TN[3 * o + 2] < COPL) continue;
          seen[o] = 1; grp.push(o);
        }
      }
      let a = 0; for (const t of grp) a += topo.TA[t];
      if (grp.length >= 2 && a > 0.005 * total) for (const t of grp) flat[t] = 1;
    }
  }
  const comp = new Int32Array(nf).fill(-1);
  const comps: number[][] = [];
  for (let s = 0; s < nf; s++) {
    if (flat[s] || comp[s] >= 0) continue;
    const id = comps.length, c = [s]; comp[s] = id;
    for (let i = 0; i < c.length; i++) {
      const t = c[i];
      for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) { const o = topo.nbrList[k]; if (!flat[o] && comp[o] < 0) { comp[o] = id; c.push(o); } }
    }
    comps.push(c);
  }
  const out: FoundThread[] = [];
  if ((globalThis as any).DBG) console.log("thread candidates", comps.map((c) => c.length).filter((n) => n >= 200));
  for (const c of comps) {
    if (c.length < 200) continue;
    const th = threadIn(topo, c, tol);
    if (th) out.push(th);
  }
  return out;
}

function threadIn(topo: Topo, tris: number[], tol: number): FoundThread | null {
  // axis: normals of a surface of revolution are spread evenly round it
  const N = new Float64Array(tris.length * 3);
  tris.forEach((t, i) => { N[3 * i] = topo.TN[3 * t] * topo.TA[t]; N[3 * i + 1] = topo.TN[3 * t + 1] * topo.TA[t]; N[3 * i + 2] = topo.TN[3 * t + 2] * topo.TA[t]; });
  const { w, V: E } = eigh3(scatter(N));
  const gaps = [0, 1, 2].map((i) => Math.min(...[0, 1, 2].filter((j) => j !== i).map((j) => Math.abs(w[i] - w[j]))));
  const ai = gaps.indexOf(Math.max(...gaps));
  const D = (globalThis as any).DBG ? (...x: any[]) => console.log("  thread?", ...x) : () => {};
  D("eig", w, "gaps", gaps);
  if (gaps[ai] < 2 * Math.min(...gaps)) return null;
  const a = E[ai];
  // centre: a circle through the vertices seen along the axis
  const [u, v] = perpBasis(a);
  const vids = topo.verts(tris);
  const X = new Float64Array(vids.length * 2);
  vids.forEach((id, i) => { const p = topo.vertex(id); X[2 * i] = dot(p, u); X[2 * i + 1] = dot(p, v); });
  const cf = fitCircle2d(X); if (!cf) return null;
  const o: V3 = addScaled([u[0] * cf.c[0], u[1] * cf.c[0], u[2] * cf.c[0]], v, cf.c[1]);
  // refine axis, centre and pitch together (Pottmann's line-geometry fit): a helical motion with rotation c and
  // translation part c̄ keeps the surface in place when c·(x×n) + c̄·n = 0 on every facet — linear in (c, c̄), so the
  // best motion is the least eigenvector of a 6×6 matrix. Only facets near the voted screw take part.
  let a2: V3 = a, o2: V3 = o;
  for (let it = 0; it < 3; it++) {
    const M = new Array(36).fill(0);
    let cnt = 0;
    const u6 = new Float64Array(6), TN = topo.TN, TC = topo.TC;
    for (const t of tris) {
      const nx = TN[3 * t], ny = TN[3 * t + 1], nz = TN[3 * t + 2];
      if (Math.abs(nx * a2[0] + ny * a2[1] + nz * a2[2]) < 0.2) continue;
      const x0 = TC[3 * t], x1 = TC[3 * t + 1], x2 = TC[3 * t + 2];
      u6[0] = x1 * nz - x2 * ny; u6[1] = x2 * nx - x0 * nz; u6[2] = x0 * ny - x1 * nx; u6[3] = nx; u6[4] = ny; u6[5] = nz;
      const w = topo.TA[t];
      for (let i = 0; i < 6; i++) { const wi = w * u6[i]; for (let j = i; j < 6; j++) M[i * 6 + j] += wi * u6[j]; }
      cnt++;
    }
    for (let i = 0; i < 6; i++) for (let j = 0; j < i; j++) M[i * 6 + j] = M[j * 6 + i];
    if (cnt < 60) break;
    const ev = eighN(M, 6).V[0];
    const c: V3 = [ev[0], ev[1], ev[2]], cb: V3 = [ev[3], ev[4], ev[5]];
    const cl = hyp(...c); if (cl < 1e-9) break;
    const an = unit(c);
    const oc = [cross(c, cb)[0] / (cl * cl), cross(c, cb)[1] / (cl * cl), cross(c, cb)[2] / (cl * cl)] as V3;
    a2 = dot(an, a) < 0 ? [-an[0], -an[1], -an[2]] : an;
    o2 = oc;
    D("screw fit", it, a2, o2, "pitch", (2 * Math.PI * dot(c, cb)) / (cl * cl));
  }
  const aa = a2, oo = o2;
  // the pitch: on a thread, a vertex's distance from the axis depends only on where it is along the helix (its
  // phase), so for the right pitch and hand, vertices binned by phase barely differ in radius within a bin
  const P: { z: number; r: number; th: number; id: number }[] = [];
  const vids2 = topo.verts(tris);
  const [uu, vv] = perpBasis(aa);
  const VV = topo.V;
  for (const id of vids2) {
    const d0 = VV[3 * id] - oo[0], d1 = VV[3 * id + 1] - oo[1], d2 = VV[3 * id + 2] - oo[2];
    const z = d0 * aa[0] + d1 * aa[1] + d2 * aa[2];
    const r0 = d0 + aa[0] * -z, r1 = d1 + aa[1] * -z, r2 = d2 + aa[2] * -z;
    P.push({ z, r: hyp(r0, r1, r2), th: Math.atan2(r0 * vv[0] + r1 * vv[1] + r2 * vv[2], r0 * uu[0] + r1 * uu[1] + r2 * uu[2]), id });
  }
  let rmean = 0; for (const q of P) rmean += q.r; rmean /= P.length;
  let rvar = 0; for (const q of P) rvar += (q.r - rmean) ** 2; const rstd = Math.sqrt(rvar / P.length);
  if (rstd < 2 * tol) return null;
  let zlo = Infinity, zhi = -Infinity; for (const q of P) { zlo = Math.min(zlo, q.z); zhi = Math.max(zhi, q.z); }
  const NB = 48;
  // (the hot loop of the import: flat typed arrays, bins reused, same arithmetic)
  const nP = P.length, Zs = new Float64Array(nP), Rs = new Float64Array(nP), Ts = new Float64Array(nP);
  P.forEach((q, i) => { Zs[i] = q.z; Rs[i] = q.r; Ts[i] = q.th; });
  const cnt = new Float64Array(NB), s1 = new Float64Array(NB), s2 = new Float64Array(NB);
  const TWO_PI = 2 * Math.PI;
  const score = (p: number, hand: number, stride = 1) => {
    cnt.fill(0); s1.fill(0); s2.fill(0);
    const hp = hand * p, ip = 1 / p;
    for (let i = 0; i < nP; i += stride) {
      // the phase as a share of a turn, in [0, 1): (x mod p) / p without the slow floating-point remainder
      const u = (Zs[i] - (hp * Ts[i]) / TWO_PI) * ip;
      const b = Math.min(NB - 1, Math.floor((u - Math.floor(u)) * NB));
      const r = Rs[i];
      cnt[b]++; s1[b] += r; s2[b] += r * r;
    }
    let v = 0, n = 0, empty = 0;
    for (let b = 0; b < NB; b++) { if (!cnt[b]) { empty++; continue; } v += Math.max(0, s2[b] - (s1[b] * s1[b]) / cnt[b]); n += cnt[b]; }
    if (empty > NB / 4) return Infinity;
    return Math.sqrt(v / n) / rstd;
  };
  let best: [number, number, number] | null = null; // score, pitch, hand
  const pLo = Math.max(0.15, 0.3 * rstd), pHi = Math.max(pLo * 2, Math.min((zhi - zlo) / 1.5, 12));
  // every pitch on an evenly spread few thousand vertices; the best few again on all of them
  const stride = Math.max(1, Math.floor(nP / 3000));
  const coarse: [number, number, number, number][] = []; // score, pitch, hand, order
  for (let k = 0; k <= 400; k++) {
    const p = pLo * Math.pow(pHi / pLo, k / 400);
    for (const hand of [1, -1]) coarse.push([score(p, hand, stride), p, hand, coarse.length]);
  }
  const keep = stride === 1 ? coarse : [...coarse].sort((a, b) => a[0] - b[0] || a[3] - b[3]).slice(0, 8).sort((a, b) => a[3] - b[3]);
  for (const [sc0, p, hand] of keep) { const sc = stride === 1 ? sc0 : score(p, hand); if (!best || sc < best[0]) best = [sc, p, hand]; }
  if (!best) return null;
  // polish the pitch
  for (let step = best[1] * 0.004; step > best[1] * 1e-6; step /= 2) {
    for (const p of [best[1] - step, best[1] + step]) { const sc = score(p, best[2]); if (sc < best[0]) best = [sc, p, best[2]]; }
  }
  D("pitch search", best);
  if (best[0] > 0.3) return null;
  const [, pitch0, hand] = best;
  // the profile: radius by phase; a vertex is on the thread when it matches its phase's radius
  cnt.fill(0); s1.fill(0);
  const phaseBin = (q: { z: number; th: number }) => { let ph = (q.z - (hand * pitch0 * q.th) / (2 * Math.PI)) % pitch0; if (ph < 0) ph += pitch0; return Math.min(NB - 1, Math.floor((ph / pitch0) * NB)); };
  for (const q of P) { const b = phaseBin(q); cnt[b]++; s1[b] += q.r; }
  const prof = [...cnt].map((c, b) => (c ? s1[b] / c : NaN));
  const good = prof.filter((x) => !Number.isNaN(x));
  const rTop = Math.max(...good), rBot = Math.min(...good), band = rTop - rBot;
  if (!(band > 4 * tol) || band > 0.45 * rTop) return null;
  // a thread is about 0.6 of its pitch deep (ISO: 0.54 inside, 0.61 outside; printed ones a little shallower or
  // deeper). Something "pitched" but far deeper or shallower is a helix-ish coincidence: a box's rounded corners, say
  if (band > 1.0 * pitch0 || band < 0.2 * pitch0) { D("depth vs pitch", band, pitch0); return null; }
  const on = new Uint8Array(topo.V.length / 3);
  for (const q of P) { const b = phaseBin(q); if (Math.abs(q.r - prof[b]) < Math.max(3 * tol, 0.08 * band)) on[q.id] = 1; }
  const isCand = new Uint8Array(topo.nf), cand: number[] = [];
  for (const t of tris) if (on[topo.F[3 * t]] && on[topo.F[3 * t + 1]] && on[topo.F[3 * t + 2]] && !isCand[t]) { isCand[t] = 1; cand.push(t); }
  // keep the largest connected piece
  const seen = new Uint8Array(topo.nf);
  let piece: number[] = [];
  for (const s0 of cand) {
    if (seen[s0]) continue;
    const c = [s0]; seen[s0] = 1;
    for (let i = 0; i < c.length; i++) for (let k = topo.nbrStart[c[i]]; k < topo.nbrStart[c[i] + 1]; k++) { const x = topo.nbrList[k]; if (isCand[x] && !seen[x]) { seen[x] = 1; c.push(x); } }
    if (c.length > piece.length) piece = c;
  }
  D("thread piece", piece.length, "of", tris.length, "band", rBot, rTop);
  if (piece.length < 150 || !windsRound(topo, piece, aa, pitch0)) return null;
  const bv = topo.verts(piece);
  let zmin = Infinity, zmax = -Infinity;
  for (const id of bv) { const z = dot(sub(topo.vertex(id), oo), aa); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
  if (zmax - zmin < 1.5 * pitch0) return null;
  let inward = 0;
  for (const t of piece) {
    const c: V3 = [topo.TC[3 * t], topo.TC[3 * t + 1], topo.TC[3 * t + 2]];
    const rad = unit(addScaled(sub(c, oo), aa, -dot(sub(c, oo), aa)));
    inward += dot(rad, [topo.TN[3 * t], topo.TN[3 * t + 1], topo.TN[3 * t + 2]]) * topo.TA[t];
  }
  const internal = inward < 0;
  const major = 2 * rTop, minor = 2 * rBot;
  // what standard thread it is (printed threads carry clearance); the steps match again in the drawing's units
  const pitch = pitch0, des = matchThread({ major, pitch, internal })?.thread.label ?? null;
  const model: ThreadModel = {
    type: "thread", origin: addScaled(oo, aa, zmin), axis: aa, major, minor, pitch, length: zmax - zmin,
    internal, rightHand: hand === 1, designation: des, radius: internal ? rBot : rTop,
  };
  return { tris: piece, model };
}

/**
 * How much more the rebuilt solid holds than the mesh because a thread was replaced by its crest cylinder. With the
 * field F = (x, y, 0)/2 in the axis frame (divergence 1, nothing through faces square to the axis), a band's volume is
 * the flux through its round walls: π·r²·L for the cylinder, Σ ½(r⊥·n⊥)·area over the thread's facets.
 */
export function threadVolumeDelta(topo: Topo, tris: number[], m: ThreadModel): number {
  const a = m.axis, o = m.origin;
  let flux = 0, zmin = Infinity, zmax = -Infinity;
  for (const t of tris) {
    const c: V3 = [topo.TC[3 * t], topo.TC[3 * t + 1], topo.TC[3 * t + 2]];
    const d = sub(c, o), rp = addScaled(d, a, -dot(d, a));
    const n: V3 = [topo.TN[3 * t], topo.TN[3 * t + 1], topo.TN[3 * t + 2]];
    const np = addScaled(n, a, -dot(n, a));
    flux += 0.5 * dot(rp, np) * topo.TA[t];
  }
  for (const v of topo.verts(tris)) { const z = dot(sub(topo.vertex(v), o), a); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
  const crest = (m.internal ? -1 : 1) * Math.PI * m.radius * m.radius * (zmax - zmin);
  return crest - flux;
}
