// Turned parts, straight from the mesh: a part that's the same all the way round one axis (threads aside) is its
// profile spun round that axis. The profile is the mesh cut by a plane through the axis — lines, arcs, and smooth
// splines where it curves any other way (a flared neck, a funnel, a vase) — with each thread's teeth replaced by the
// line of its crest, the thread put back as a step. Unlike building faces one by one, nothing here has to meet edge to
// edge: one sketch, one revolve. The pipeline checks the result against the mesh's surface like any other.
import type { Feature, SketchFeature, SkEntity, SkPoint, Vec3 } from "../core/types";
import type { Units } from "../core/expr";
import type { Topo } from "./mesh";
import { type Region, triLabels } from "./segment";
import { type Model, projectMulti } from "./fit";
import type { Tree } from "./rebuild";
import { Nearest } from "./deviation";
import { splineBeziers, splineNearest } from "../core/spline";
import { type V3, add, cross, dot, len, scale, sub, unit } from "./la";

type V2 = [number, number];
let seq = 0;
const fid = (k: string) => `m2r${Date.now().toString(36)}${k}${(++seq).toString(36)}`;

export interface TurnedProfile {
  /** a point on the axis, the axis, and the radial direction the profile is drawn in */
  o: V3; a: V3; y: V3;
  /** closed loops in (along the axis, out from it) */
  loops: V2[][];
}

/** the least and greatest of a list however long (spreading a long one into Math.min overflows the stack) */
const amin = (x: number[]) => { let m = Infinity; for (const v of x) if (v < m) m = v; return m; };
const amax = (x: number[]) => { let m = -Infinity; for (const v of x) if (v > m) m = v; return m; };
const DBG = (...m: unknown[]) => { if ((globalThis as any).TURNDBG) console.log("[turned]", ...m); };

/**
 * The axis a mesh is turned round, if it is: the axis most of its round faces share, and then a check that the mesh,
 * turned about it by a few odd angles, lands back on itself (the threads' points left out — a thread is a helix).
 */
export interface TurnedAxis { o: V3; a: V3; /** spans along the axis where turning it doesn't land back on the mesh: threads the finder missed, if anything */ bands: [number, number][] }
export function turnedAxis(topo: Topo, regions: Region[], tol: number): TurnedAxis | null {
  const cands: { o: V3; a: V3; area: number }[] = [];
  for (const r of regions) {
    const m: any = r.model;
    if (!m || !["cylinder", "cone", "torus", "thread"].includes(m.type)) continue;
    const a = unit(m.axis as V3), o = (m.origin ?? m.apex ?? m.center) as V3, area = topo.area(r.tris);
    const c = cands.find((x) => Math.abs(dot(x.a, a)) > 1 - 1e-4 && lineDist(o, x.o, x.a) < 20 * tol);
    if (c) c.area += area; else cands.push({ o, a, area });
  }
  if (!cands.length) return null;
  cands.sort((p, q) => q.area - p.area);
  const best = cands[0];
  // (where the axis runs: the cylinders', cones' and rings' own fits on it, weighted by area — a thread's fit is the
  // roughest of them)
  {
    const a0 = best.a;
    let w = 0; const c: V3 = [0, 0, 0];
    for (const r of regions) {
      const m: any = r.model;
      if (!m || !["cylinder", "cone", "torus"].includes(m.type) || Math.abs(dot(unit(m.axis), a0)) < 1 - 1e-4) continue;
      const o = (m.origin ?? m.apex ?? m.center) as V3;
      if (lineDist(o, best.o, a0) > 20 * tol) continue;
      const d = sub(o, best.o), q = add(best.o, sub(d, scale(a0, dot(d, a0))));
      const ar = topo.area(r.tris);
      for (let k = 0; k < 3; k++) c[k] += q[k] * ar;
      w += ar;
    }
    if (w > 0) best.o = scale(c, 1 / w) as V3;
  }
  const total = topo.area(regions.flatMap((r) => r.tris));
  if (best.area < 0.2 * total) return (DBG("round faces on one axis:", (best.area / total).toFixed(2)), null);
  // (lined up with x, y or z when it's within a hair of one: CAD parts are drawn that way)
  const a = best.a.map((x) => (Math.abs(Math.abs(x) - 1) < 1e-6 ? Math.sign(x) : Math.abs(x) < 1e-6 ? 0 : x)) as V3;
  // the same all the way round?
  const skip = new Set<number>();
  for (const r of regions) if (r.model?.type === "thread") for (const v of topo.verts(r.tris)) skip.add(v);
  const near = new Nearest({ V: topo.V, F: topo.F });
  const nv = topo.V.length / 3;
  // (about 3000 of the points that are tested: a finely cut thread can be most of a mesh)
  const step = Math.max(1, Math.floor((nv - skip.size) / 3000));
  const lim = Math.max(6 * tol, 0.03);
  let n = 0, bad = 0;
  const badH: number[] = [];
  for (let v = 0, k = 0; v < nv; v++) {
    if (skip.has(v) || k++ % step) continue;
    const p = topo.vertex(v) as V3;
    let miss = 0;
    for (const ang of [0.71, 2.13, 3.93]) {
      n++;
      if (!near.within(rotate(p, best.o, a, ang), lim)) { bad++; miss++; }
    }
    if (miss) badH.push(dot(sub(p, best.o), a));
  }
  // (misses within a pitch of a thread the finder found are its run-out, not something else)
  const spans: [number, number][] = [];
  for (const r of regions) {
    const m: any = r.model;
    if (m?.type !== "thread") continue;
    const hs = topo.verts(r.tris).map((v) => dot(sub(topo.vertex(v) as V3, best.o), a));
    spans.push([amin(hs) - m.pitch, amax(hs) + m.pitch]);
  }
  if (spans.length) { const before = badH.length; for (let i = badH.length - 1; i >= 0; i--) if (spans.some(([lo, hi]) => badH[i] >= lo && badH[i] <= hi)) badH.splice(i, 1); bad -= 3 * (before - badH.length); bad = Math.max(0, bad); }
  DBG("axis", best.o.map((x) => x.toFixed(3)), a, "round area", (best.area / total).toFixed(2), "off when turned", bad, "of", n);
  if (!n) return null;
  // the misses, in spans along the axis (a thread is a band of them): a few stray ones are let go
  badH.sort((x, y) => x - y);
  const bands: [number, number][] = [];
  for (const h of badH) { const b = bands[bands.length - 1]; if (b && h - b[1] < 1.5) b[1] = h; else bands.push([h, h]); }
  const counts = bands.map(([lo, hi]) => badH.filter((h) => h >= lo && h <= hi).length);
  const kept = bands.filter((_, i) => counts[i] >= 8);
  if (bad > 0.01 * n && !kept.length) return null;
  return { o: best.o, a, bands: bad > 0.01 * n ? kept : [] };
}

/** a thread found in the profile (its teeth a regular zigzag), as the thread step will cut it */
export interface ProfileThread { h0: number; h1: number; rmin: number; rmax: number; pitch: number; internal: boolean; leftHand: boolean; point: V3; normal: V3 }

/** the mesh cut by the plane through the axis, on one side of it: the profile's loops (along, out) */
export function turnedProfile(topo: Topo, regions: Region[], ax: TurnedAxis, tol: number): (TurnedProfile & { threads: ProfileThread[] }) | null {
  const { o, a } = ax;
  const ref: V3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const y0 = unit(sub(ref, scale(a, dot(ref, a)))), x0 = cross(a, y0);
  // (at an odd angle, so the plane doesn't run through the mesh's corners)
  const t = 0.3137;
  const dirAt = (u: number) => unit(add(scale(y0, Math.cos(u)), scale(x0, Math.sin(u))));
  const y = dirAt(t);
  const L = triLabels(topo, regions), models = new Map(regions.map((r) => [r.id, r.model]));
  const half = cut(topo, o, a, y, (t) => models.get(L[t]) ?? null, tol);
  if (!half.length) return null;
  // threads the finder found: the teeth replaced by the line of the crest the thread step cuts them from
  for (const r of regions) {
    const m: any = r.model;
    if (m?.type !== "thread") continue;
    const hs = topo.verts(r.tris).map((v) => dot(sub(topo.vertex(v) as V3, o), a));
    const h0 = amin(hs), h1 = amax(hs);
    // (a printed thread's crest is often flattened or rounded a little past the fitted size)
    const rIn = m.minor / 2 - 3 * tol - 0.1 * m.pitch, rOut = m.major / 2 + 3 * tol + 0.1 * m.pitch, crest = m.internal ? m.minor / 2 : m.major / 2;
    // (at its ends, a point past the crest is the corner of a shoulder it starts at, not a tooth)
    const end = 0.05 * m.pitch, out = m.internal ? -1 : 1;
    const shoulder = (q: V2) => (q[0] - h0 < end || h1 - q[0] < end) && out * (q[1] - crest) > 2 * tol;
    for (let i = 0; i < half.length; i++) half[i] = clampBand(half[i], h0, h1, rIn, rOut, crest, shoulder);
  }
  // threads it missed, where turning the mesh didn't land on itself: a regular zigzag in the profile there
  const threads: ProfileThread[] = [];
  if (ax.bands.length) {
    const other = cut(topo, o, a, dirAt(t + 0.5));
    for (const [lo, hi] of ax.bands) {
      const th = zigzag(half, other, lo - 1, hi + 1, tol);
      // (no thread there: whatever it is, the check against the mesh says whether the turned part will do)
      if (!th) { DBG("no thread in band", lo.toFixed(2), hi.toFixed(2)); continue; }
      const crest = th.internal ? th.rmin : th.rmax;
      // (to half a pitch past the last peak and valley found: the end teeth are cut short)
      th.h0 = Math.max(lo - 1, th.h0 - 0.5 * th.pitch); th.h1 = Math.min(hi + 1, th.h1 + 0.5 * th.pitch);
      for (let i = 0; i < half.length; i++) half[i] = clampBand(half[i], th.h0, th.h1, th.rmin - 3 * tol - 0.1 * th.pitch, th.rmax + 3 * tol + 0.1 * th.pitch, crest);
      const hm = (th.h0 + th.h1) / 2;
      threads.push({ ...th, point: add(add(o, scale(a, hm)), scale(y, crest)), normal: th.internal ? scale(y, -1) : y });
      DBG("thread in profile", th.h0.toFixed(2), th.h1.toFixed(2), "pitch", th.pitch.toFixed(3), "Ø", (2 * th.rmin).toFixed(2), (2 * th.rmax).toFixed(2), th.internal ? "internal" : "external", th.leftHand ? "LH" : "RH");
    }
  }
  return { o, a, y, loops: half.map((l) => despike(dedupe(l, tol / 4), Math.max(tol / 2, 1e-5))).filter((l) => l.length >= 3), threads };
}

/**
 * A loop without its spikes: where the outline runs out and straight back the way it came, with no width between — a
 * crack the mesh's surface folds into (a pocket's wall that runs on below its floor and back up, never merged), not
 * the part's. The tip goes, and the two sides become one.
 */
export function despike(l: V2[], eps: number): V2[] {
  let pts = l;
  for (let again = true; again && pts.length > 3;) {
    again = false;
    const n = pts.length, keep: V2[] = [];
    for (let i = 0; i < n; i++) {
      const p = keep.length ? keep[keep.length - 1] : pts[(i - 1 + n) % n], q = pts[i], r = pts[(i + 1) % n];
      const u = [q[0] - p[0], q[1] - p[1]], w = [r[0] - q[0], r[1] - q[1]];
      const lu = Math.hypot(u[0], u[1]), lw = Math.hypot(w[0], w[1]);
      // (where it was a moment ago: once is enough)
      if (lu <= eps && keep.length) { again = true; continue; }
      // (turning right back, and the far end of the shorter side on the longer one's line)
      if (lu > 0 && lw > 0 && u[0] * w[0] + u[1] * w[1] < 0 && Math.abs(u[0] * w[1] - u[1] * w[0]) / Math.max(lu, lw) <= eps) { again = true; continue; }
      keep.push(q);
    }
    pts = keep;
  }
  return pts;
}

/** the mesh cut by the half plane through the axis that points along y: closed loops (along, out). `face`: the surface a triangle was found to be
 *  part of; the outline's points are put on it, and where two meet, on both (a mesh's edges cut inside a ball: its outline came out 0.006 mm
 *  small, and a rod's end 0.01 mm short, up to v0.27) */
function cut(topo: Topo, o: V3, a: V3, y: V3, face?: (t: number) => Model | null, tol = 0): V2[][] {
  const n = cross(a, y);
  const V = topo.V, F = topo.F;
  const s = new Float64Array(V.length / 3);
  // (each corner along the axis, out from it, and round it)
  const H = new Float64Array(s.length), R = new Float64Array(s.length), A = new Float64Array(s.length);
  for (let v = 0; v < s.length; v++) {
    const d = sub(topo.vertex(v) as V3, o); s[v] = dot(d, n); if (Math.abs(s[v]) < 1e-12) s[v] = 1e-12;
    H[v] = dot(d, a); const u = dot(d, y); R[v] = Math.hypot(u, s[v]); A[v] = Math.atan2(s[v], u);
  }
  // each triangle the plane crosses: a piece from one edge to another, the edges named by their corners. Where an edge
  // runs round the axis (its ends a little way apart round it, both off the axis) the point is taken between its ends'
  // distances from the axis, not on the straight edge: a coarse mesh's corners lie on its round faces, its edges cut
  // inside them (by a twentieth of a millimetre on a 32-sided 5 mm boss), and the profile is the round face's
  const cross2 = (i: number, j: number): V2 => {
    const f = s[i] / (s[i] - s[j]);
    const p = add(topo.vertex(i) as V3, scale(sub(topo.vertex(j) as V3, topo.vertex(i) as V3), f));
    const d = sub(p, o);
    let turn = Math.abs(A[j] - A[i]); if (turn > Math.PI) turn = 2 * Math.PI - turn;
    const off = Math.min(R[i], R[j]), side = dot(d, y);
    if (turn < 0.5 && off > 1e-6 && off > 0.05 * Math.max(R[i], R[j])) return [H[i] + f * (H[j] - H[i]), Math.sign(side || 1) * (R[i] + f * (R[j] - R[i]))];
    return [dot(d, a), side];
  };
  const key = (i: number, j: number) => (i < j ? `${i},${j}` : `${j},${i}`);
  const at = new Map<string, V2>(), link = new Map<string, string[]>(), on = new Map<string, Set<Model>>();
  for (let tI = 0; tI < F.length / 3; tI++) {
    const c = [F[3 * tI], F[3 * tI + 1], F[3 * tI + 2]];
    const ks: string[] = [];
    for (let k = 0; k < 3; k++) {
      const i = c[k], j = c[(k + 1) % 3];
      if ((s[i] > 0) !== (s[j] > 0)) { const kk = key(i, j); if (!at.has(kk)) at.set(kk, cross2(i, j)); ks.push(kk); const m = face?.(tI); if (m && m.type !== "thread") (on.get(kk) ?? on.set(kk, new Set()).get(kk)!).add(m); }
    }
    if (ks.length !== 2) continue;
    (link.get(ks[0]) ?? link.set(ks[0], []).get(ks[0])!).push(ks[1]);
    (link.get(ks[1]) ?? link.set(ks[1], []).get(ks[1])!).push(ks[0]);
  }
  for (const [k, ms] of on) {
    const p = at.get(k)!, [i, j] = k.split(",").map(Number), d = sub(projectMulti([...ms], add(o, add(scale(a, p[0]), scale(y, p[1])))), o), q: V2 = [dot(d, a), dot(d, y)];
    if (q.every(Number.isFinite) && Math.hypot(q[0] - p[0], q[1] - p[1]) <= Math.max(10 * tol, 0.25 * Math.hypot(H[i] - H[j], R[i] - R[j]))) at.set(k, q);
  }
  const seen = new Set<string>(), loops: V2[][] = [];
  for (const k0 of link.keys()) {
    if (seen.has(k0)) continue;
    const loop: V2[] = [];
    let prev = "", cur = k0;
    while (cur && !seen.has(cur)) {
      seen.add(cur); loop.push(at.get(cur)!);
      const nx = (link.get(cur) ?? []).find((k) => k !== prev && !seen.has(k)) ?? "";
      prev = cur; cur = nx;
    }
    if (loop.length >= 3) loops.push(loop);
  }
  // one side of the axis: loops there, and loops across it cut at it (the part is solid on the axis there)
  const half: V2[][] = [];
  for (const l of loops) {
    const rmin = amin(l.map((q) => q[1])), rmax = amax(l.map((q) => q[1]));
    if (rmin > 0) half.push(l);
    else if (rmax > 0) { const c = clipAbove(l); if (c.length >= 3) half.push(c); }
  }
  return half;
}

/**
 * A thread in the profile between lo and hi along the axis: the run of the outline there going in and out regularly —
 * its peaks a pitch apart, all about as far out, its valleys too. Inside or outside: whether there's material beyond
 * its peaks. Its hand: which way the peaks move in the profile half a radian further round (a right-hand thread's
 * climb as it turns the way the axis points).
 */
function zigzag(loops: V2[][], other: V2[][], lo: number, hi: number, tol: number): Omit<ProfileThread, "point" | "normal"> | null {
  // (the outline's outer edge there, or its inner edge: what it is at each step along the axis, whichever loops the
  // points are on — a thread's teeth can come out as loops of their own, sitting on the shaft)
  const envelope = (ls: V2[][], outer: boolean): V2[] => {
    // (the outline's segments, cut across at fine steps along the axis: exact however coarsely the mesh was cut)
    const segs: [V2, V2][] = [];
    for (const l of ls) for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; if (Math.max(p[0], q[0]) >= lo && Math.min(p[0], q[0]) <= hi) segs.push([p, q]); }
    if (segs.length < 6) return [];
    const nb = 800, w = (hi - lo) / nb, out: V2[] = [];
    for (let i = 0; i <= nb; i++) {
      const h = lo + i * w;
      let best: number | null = null;
      for (const [p, q] of segs) {
        if ((p[0] - h) * (q[0] - h) > 0 || p[0] === q[0]) continue;
        const r = p[1] + ((h - p[0]) / (q[0] - p[0])) * (q[1] - p[1]);
        if (best == null || (outer ? r > best : r < best)) best = r;
      }
      if (best != null) out.push([h, best]);
    }
    return out;
  };
  const runs = (ls: V2[][]) => [envelope(ls, true), envelope(ls, false)].filter((r) => r.length >= 12);
  const peaks = (run: V2[], amp: number) => {
    const mx: V2[] = [], mn: V2[] = [];
    let dirUp: boolean | null = null, ext = run[0];
    for (const q of run.slice(1)) {
      if (dirUp !== false && q[1] > ext[1]) { ext = q; dirUp = true; continue; }
      if (dirUp !== true && q[1] < ext[1]) { ext = q; dirUp = false; continue; }
      if (dirUp === true && ext[1] - q[1] > amp) { mx.push(ext); ext = q; dirUp = false; }
      else if (dirUp === false && q[1] - ext[1] > amp) { mn.push(ext); ext = q; dirUp = true; }
    }
    return { mx, mn };
  };
  const med = (x: number[]) => { const s = [...x].sort((p, q) => p - q); return s[Math.floor(s.length / 2)]; };
  let best: Omit<ProfileThread, "point" | "normal" | "leftHand"> & { mx: V2[] } | null = null;
  for (const [ri, run] of runs(loops).entries()) {
    void ri;
    const { mx, mn } = peaks(run, Math.max(4 * tol, 0.03));
    DBG("zigzag", ri, run.length, "max", mx.map((q) => `${q[0].toFixed(2)},${q[1].toFixed(2)}`).join(" "), "min", mn.map((q) => `${q[0].toFixed(2)},${q[1].toFixed(2)}`).join(" "));
    if (mx.length < 3 || mn.length < 3) continue;
    const hs = mx.map((q) => q[0]).sort((p, q) => p - q);
    const gaps = hs.slice(1).map((h, i) => h - hs[i]);
    const pitch = med(gaps);
    if (!(pitch > 0) || gaps.some((g) => Math.abs(g - pitch) > 0.15 * pitch)) continue;
    const rmax = med(mx.map((q) => q[1])), rmin = med(mn.map((q) => q[1]));
    if (rmax - rmin < 0.2 * pitch || rmax - rmin > 1.2 * pitch) continue;
    // (material beyond the peaks: a thread inside a hole)
    const hm = med(mx.map((q) => q[0])), probe: V2 = [hm, rmax + 0.3 * (rmax - rmin)];
    const internal = loops.some((l) => inPoly(l, probe));
    const h0 = amin([...mx, ...mn].map((q) => q[0])), h1 = amax([...mx, ...mn].map((q) => q[0]));
    if (!best || mx.length > best.mx.length) best = { h0, h1, rmin, rmax, pitch, internal, mx };
  }
  if (!best) return null;
  // the hand, from how far the outline half a radian further round has moved along the axis: the shift that lines the
  // two up best (a right-hand thread climbs the way the axis points as it turns)
  const env1 = envelope(loops, !best.internal), env2 = envelope(other, !best.internal);
  if (env1.length < 12 || env2.length < 12) return null;
  const at2 = (h: number) => {
    let i = 0, j = env2.length - 1;
    if (h <= env2[0][0] || h >= env2[j][0]) return null;
    while (j - i > 1) { const m = (i + j) >> 1; if (env2[m][0] <= h) i = m; else j = m; }
    const f = (h - env2[i][0]) / (env2[j][0] - env2[i][0]);
    return env2[i][1] + f * (env2[j][1] - env2[i][1]);
  };
  let bestS = 0, bestE = Infinity;
  for (let k = -50; k <= 50; k++) {
    const sft = (k / 100) * best.pitch;
    let e = 0, n = 0;
    for (const q of env1) { if (q[0] < best.h0 || q[0] > best.h1) continue; const r2 = at2(q[0] + sft); if (r2 == null) continue; e += (r2 - q[1]) ** 2; n++; }
    if (n > 10 && e / n < bestE) { bestE = e / n; bestS = sft; }
  }
  const expect = (0.5 / (2 * Math.PI)) * best.pitch;
  if (Math.abs(Math.abs(bestS) - expect) > 0.35 * expect) return (DBG("hand unclear", bestS.toFixed(4), "expected ±", expect.toFixed(4)), null);
  const shift = bestS;
  const { mx: _m, ...th } = best;
  void _m;
  return { ...th, leftHand: shift < 0 };
}
function inPoly(l: V2[], p: V2): boolean {
  let inside = false;
  for (let i = 0, j = l.length - 1; i < l.length; j = i++) {
    const [xi, yi] = l[i], [xj, yj] = l[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * A thread's band of the outline (between h0 and h1 along the axis, rlo to rhi out) moved onto its crest. Where the
 * outline runs into the band it's split at the band's edge first, so the crest starts there with a step, not a slope
 * from the last point before it.
 */
function clampBand(l: V2[], h0: number, h1: number, rlo: number, rhi: number, crest: number, keep?: (q: V2) => boolean): V2[] {
  const inB = (q: V2) => q[0] >= h0 && q[0] <= h1 && q[1] >= rlo && q[1] <= rhi && !keep?.(q);
  const out: V2[] = [];
  for (let i = 0; i < l.length; i++) {
    const p = l[i], q = l[(i + 1) % l.length];
    out.push(inB(p) ? [p[0], crest] : p);
    // (crossing an end of the band: the point on the edge, once outside the band and once on the crest)
    for (const h of [h0, h1]) {
      if ((p[0] - h) * (q[0] - h) >= 0) continue;
      const f = (h - p[0]) / (q[0] - p[0]), r = p[1] + f * (q[1] - p[1]);
      if (r < rlo || r > rhi) continue;
      const pIn = inB(p);
      out.push(...(pIn ? [[h, crest], [h, r]] : [[h, r], [h, crest]]) as V2[]);
    }
  }
  return out;
}

/** a closed loop cut to the side r ≥ 0 (the part along the axis becomes one straight side on it) */
function clipAbove(l: V2[]): V2[] {
  const out: V2[] = [];
  for (let i = 0; i < l.length; i++) {
    const p = l[i], q = l[(i + 1) % l.length];
    if (p[1] >= 0) out.push(p);
    if ((p[1] >= 0) !== (q[1] >= 0)) { const f = p[1] / (p[1] - q[1]); out.push([p[0] + f * (q[0] - p[0]), 0]); }
  }
  return out;
}
function dedupe(l: V2[], eps: number): V2[] {
  const out: V2[] = [];
  for (const p of l) if (!out.length || Math.hypot(p[0] - out[out.length - 1][0], p[1] - out[out.length - 1][1]) > eps) out.push([p[0], p[1]]);
  while (out.length > 2 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= eps) out.pop();
  return out;
}

// ------------------------------------------------------------------ the profile as lines, arcs and splines
type Piece = { k: "line"; a: V2; b: V2 } | { k: "arc"; c: V2; r: number; a: V2; b: V2; m: V2 } | { k: "spline"; pts: V2[] };

/** a loop's corners: where it turns sharply from one point to the next, against how it runs either side */
function corners(l: V2[], eps: number): number[] {
  const n = l.length, out: number[] = [];
  const dir = (i: number, j: number) => { const d: V2 = [l[j][0] - l[i][0], l[j][1] - l[i][1]]; const m = Math.hypot(d[0], d[1]) || 1; return [d[0] / m, d[1] / m]; };
  for (let i = 0; i < n; i++) {
    const p = (i - 1 + n) % n, q = (i + 1) % n;
    const u = dir(p, i), w = dir(i, q);
    const turn = Math.acos(Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1])));
    if (turn > (28 * Math.PI) / 180) out.push(i);
  }
  void eps;
  return out;
}
const distToSeg = (p: V2, a: V2, b: V2) => {
  const d: V2 = [b[0] - a[0], b[1] - a[1]], L = d[0] * d[0] + d[1] * d[1];
  const t = L > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / L)) : 0;
  return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1]);
};
function circle3(p: V2, q: V2, r: V2): { c: V2; r: number } | null {
  const d = 2 * (p[0] * (q[1] - r[1]) + q[0] * (r[1] - p[1]) + r[0] * (p[1] - q[1]));
  if (Math.abs(d) < 1e-12) return null;
  const p2 = p[0] ** 2 + p[1] ** 2, q2 = q[0] ** 2 + q[1] ** 2, r2 = r[0] ** 2 + r[1] ** 2;
  const c: V2 = [(p2 * (q[1] - r[1]) + q2 * (r[1] - p[1]) + r2 * (p[1] - q[1])) / d, (p2 * (r[0] - q[0]) + q2 * (p[0] - r[0]) + r2 * (q[0] - p[0])) / d];
  return { c, r: Math.hypot(p[0] - c[0], p[1] - c[1]) };
}
/** the arc through a run of points (through its ends and middle), if every point is on it */
function arcFit(pts: V2[], eps: number): Piece | null {
  if (pts.length < 4) return null;
  const a = pts[0], b = pts[pts.length - 1], m = pts[Math.floor(pts.length / 2)];
  const c = circle3(a, m, b);
  if (!c || c.r > 1e4 * eps) return null;
  for (const p of pts) if (Math.abs(Math.hypot(p[0] - c.c[0], p[1] - c.c[1]) - c.r) > eps) return null;
  // (an arc, not most of a circle the long way round: its points all turn the same way)
  return { k: "arc", c: c.c, r: c.r, a, b, m };
}
function lineFit(pts: V2[], eps: number): Piece | null {
  const a = pts[0], b = pts[pts.length - 1];
  for (const p of pts) if (distToSeg(p, a, b) > eps) return null;
  return { k: "line", a, b };
}
/** a smooth spline through as few of the points as follow the rest to within eps */
function splineFit(pts: V2[], eps: number): Piece {
  const pick = new Set<number>([0, pts.length - 1]);
  for (let it = 0; it < 60; it++) {
    const idx = [...pick].sort((x, y) => x - y);
    const bs = splineBeziers(idx.map((i) => pts[i]));
    let worst = -1, wd = eps;
    for (let i = 0; i < pts.length; i++) { if (pick.has(i)) continue; const d = splineNearest(bs, pts[i]).d; if (d > wd) { wd = d; worst = i; } }
    if (worst < 0) break;
    pick.add(worst);
  }
  return { k: "spline", pts: [...pick].sort((x, y) => x - y).map((i) => pts[i]) };
}
/** a run of points between corners: lines and arcs as long as they go, splines for what's left */
function fitRun(pts: V2[], eps: number): Piece[] {
  if (pts.length < 2) return [];
  const whole = lineFit(pts, eps) ?? arcFit(pts, eps);
  if (whole) return [whole];
  const out: Piece[] = [];
  let i = 0, loose: V2[] = [];
  const flush = () => { if (loose.length >= 2) out.push(loose.length === 2 ? { k: "line", a: loose[0], b: loose[1] } : splineFit(loose, eps)); loose = []; };
  while (i < pts.length - 1) {
    // the longest line or arc from here (doubling, then halving back)
    let best: Piece | null = null, bj = i + 1;
    for (const f of [lineFit, arcFit]) {
      // (an arc needs four points to be told from a line: it starts there)
      const first = Math.min(pts.length - 1, i + (f === arcFit ? 3 : 1));
      let lo = first, hi = first, ok: Piece | null = null;
      let bad = -1;
      while (hi < pts.length) { const p = f(pts.slice(i, hi + 1), eps); if (!p) { bad = hi; break; } ok = p; lo = hi; if (lo === pts.length - 1) break; hi = Math.min(pts.length - 1, i + 2 * (hi - i)); }
      // (then back between the last that fitted and the first that didn't)
      if (ok && bad > lo + 1) {
        let a = lo, b = bad;
        while (b - a > 1) { const m = (a + b) >> 1; const p = f(pts.slice(i, m + 1), eps); if (p) { a = m; ok = p; } else b = m; }
        lo = a;
      }
      if (ok && lo > bj) { best = ok; bj = lo; }
    }
    // a line or arc inside a smooth run counts when it covers a few points: one chord of a coarsely cut curve is a
    // straight line through two of its points, and the curve is the spline through them all
    const runLen = pts.reduce((L, q, k) => (k ? L + Math.hypot(q[0] - pts[k - 1][0], q[1] - pts[k - 1][1]) : 0), 0);
    const span = Math.hypot(pts[bj][0] - pts[i][0], pts[bj][1] - pts[i][1]);
    if (best && (best.k === "arc" ? bj - i >= 3 : bj - i >= 6 || span >= 0.25 * runLen)) {
      if (loose.length) { loose.push(pts[i]); flush(); }
      out.push(best); i = bj;
    } else { if (!loose.length) loose.push(pts[i]); loose.push(pts[i + 1]); i++; }
  }
  flush();
  return out;
}
/** a loop as lines, arcs and splines, corner to corner */
export function fitLoop(l: V2[], eps: number): Piece[] {
  const cs = corners(l, eps);
  const n = l.length;
  if (!cs.length) {
    // no corner: a smooth closed curve (a ring's round section) — split in two
    const h = Math.floor(n / 2);
    return [...fitRun([...l.slice(0, h + 1)], eps), ...fitRun([...l.slice(h), l[0]], eps)];
  }
  const out: Piece[] = [];
  for (let k = 0; k < cs.length; k++) {
    const i = cs[k], j = cs[(k + 1) % cs.length];
    const run: V2[] = [];
    for (let x = i; ; x = (x + 1) % n) { run.push(l[x]); if (x === j && run.length > 1) break; if (run.length > n + 1) break; }
    out.push(...fitRun(run, eps));
  }
  return out;
}

/** square up what's nearly square: lines along or across the axis, points on the axis */
function tidy(ps: Piece[], eps: number): Piece[] {
  const snap = (p: V2) => { if (Math.abs(p[1]) < eps) p[1] = 0; return p; };
  for (const p of ps) {
    if (p.k === "line") {
      snap(p.a); snap(p.b);
      if (Math.abs(p.a[0] - p.b[0]) < eps && Math.abs(p.a[1] - p.b[1]) > 10 * eps) { const h = (p.a[0] + p.b[0]) / 2; p.a[0] = p.b[0] = h; }
      if (Math.abs(p.a[1] - p.b[1]) < eps && Math.abs(p.a[0] - p.b[0]) > 10 * eps) { const r = (p.a[1] + p.b[1]) / 2; p.a[1] = p.b[1] = r; }
    } else if (p.k === "arc") { snap(p.a); snap(p.b); }
    else { snap(p.pts[0]); snap(p.pts[p.pts.length - 1]); }
  }
  // (an end moved by the squaring moves the next piece's start with it)
  for (let i = 0; i < ps.length; i++) {
    const e = endOf(ps[i]), s = startOf(ps[(i + 1) % ps.length]);
    if (Math.hypot(e[0] - s[0], e[1] - s[1]) < 3 * eps) { s[0] = e[0]; s[1] = e[1]; }
  }
  // (and an arc whose end moved goes through its ends again: an end off its circle isn't on the arc)
  for (const p of ps) if (p.k === "arc") { const c = circle3(p.a, p.m, p.b); if (c) { p.c = c.c; p.r = c.r; } }
  return ps;
}
/** pieces end to end: where one stops short of the next, a straight line between them (the loop must close) */
function closeGaps(ps0: Piece[], eps: number): Piece[] {
  // (a sliver shorter than the tolerance folds into the piece after it, which starts where the sliver did)
  const ps: Piece[] = [];
  for (let i = 0; i < ps0.length; i++) {
    const p = ps0[i], a = startOf(p), b = endOf(p);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < eps && ps0.length > 3) {
      const nx = ps0[(i + 1) % ps0.length], s = startOf(nx);
      s[0] = a[0]; s[1] = a[1];
      continue;
    }
    ps.push(p);
  }
  const out: Piece[] = [];
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i];
    out.push(p);
    const e = endOf(p), s = startOf(ps[(i + 1) % ps.length]);
    if (Math.hypot(e[0] - s[0], e[1] - s[1]) > 1e-6) out.push({ k: "line", a: [e[0], e[1]], b: [s[0], s[1]] });
  }
  return out;
}
const startOf = (p: Piece): V2 => (p.k === "spline" ? p.pts[0] : p.a);
const endOf = (p: Piece): V2 => (p.k === "spline" ? p.pts[p.pts.length - 1] : p.b);

/** the profile as a sketch through the axis, spun all the way round it */
export function turnedTree(t: TurnedProfile, tol: number, units: Units, body: string): (Tree & { pieces: number; splines: number }) | null {
  void units;
  const eps = Math.max(2 * tol, 0.01);
  const fr = { o: t.o, x: t.a, y: t.y, n: cross(t.a, t.y) };
  const id = fid("s");
  const points: SkPoint[] = [], entities: SkEntity[] = [];
  const at = new Map<string, string>();
  const P = (q: V2) => {
    const k = `${q[0].toFixed(5)},${q[1].toFixed(5)}`;
    let p = at.get(k);
    if (!p) { p = `${id}p${points.length}`; at.set(k, p); points.push({ id: p, x: +q[0].toFixed(6), y: +q[1].toFixed(6) }); }
    return p;
  };
  let pieces = 0, splines = 0;
  const seeds: [number, number][] = [];
  for (const l of t.loops) {
    if (Math.abs(area(l)) < 25 * eps * eps) continue;
    const ps = closeGaps(tidy(fitLoop(l, eps), eps), eps);
    if ((globalThis as any).TURNDBG) for (const p of ps) console.log("[turned] piece", p.k, p.k === "spline" ? p.pts.map((q) => q.map((x) => x.toFixed(3)).join(",")).join(" ") : `${p.a.map((x) => x.toFixed(3))} → ${p.b.map((x) => x.toFixed(3))}${p.k === "arc" ? " r " + p.r.toFixed(3) : ""}`);
    for (const p of ps) {
      pieces++;
      if (p.k === "line") { if (Math.hypot(p.b[0] - p.a[0], p.b[1] - p.a[1]) > 1e-4) entities.push({ id: `${id}e${entities.length}`, kind: "line", p1: P(p.a), p2: P(p.b) }); }
      else if (p.k === "arc") {
        const ang = (q: V2) => Math.atan2(q[1] - p.c[1], q[0] - p.c[0]);
        const sweep = (f: number, to: number) => { let d = to - f; while (d < 0) d += 2 * Math.PI; return d; };
        const ccw = sweep(ang(p.a), ang(p.m)) < sweep(ang(p.a), ang(p.b));
        entities.push({ id: `${id}e${entities.length}`, kind: "arc", c: P(p.c), s: ccw ? P(p.a) : P(p.b), e: ccw ? P(p.b) : P(p.a), r: p.r });
      } else { splines++; entities.push({ id: `${id}e${entities.length}`, kind: "spline", pts: p.pts.map((q, i) => (i === 0 || i === p.pts.length - 1 ? P(q) : (() => { const pid = `${id}p${points.length}`; points.push({ id: pid, x: +q[0].toFixed(6), y: +q[1].toFixed(6) }); return pid; })())) } as SkEntity); }
    }
    const s = inside(l);
    if (s) seeds.push(s);
  }
  if (!entities.length || !seeds.length) return null;
  const sk = { id, name: "Profile sketch", type: "sketch", plane: { origin: fr.o as Vec3, xDir: fr.x as Vec3, normal: fr.n as Vec3 }, points, entities, constraints: [] } as SketchFeature;
  const rev = { id: body, name: "Revolve", type: "revolve", profile: { sketch: id, seeds }, axis: "X", angle: "360", op: "new", targets: [] } as unknown as Feature;
  DBG("sketch", entities.length, "entities", splines, "splines", seeds.length, "regions");
  return { features: [sk, rev], kind: "revolve", sketches: 1, pieces, splines };
}

const area = (l: V2[]) => { let s = 0; for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; s += p[0] * q[1] - q[0] * p[1]; } return s / 2; };
/** a point well inside a loop: the middle of the widest run across it at a few heights */
function inside(l: V2[]): [number, number] | null {
  const r0 = amin(l.map((q) => q[1])), r1 = amax(l.map((q) => q[1]));
  let best: [number, number] | null = null, bw = 0;
  for (let k = 1; k < 12; k++) {
    const r = r0 + ((r1 - r0) * k) / 12;
    const xs: number[] = [];
    for (let i = 0; i < l.length; i++) { const p = l[i], q = l[(i + 1) % l.length]; if ((p[1] > r) !== (q[1] > r)) xs.push(p[0] + ((r - p[1]) / (q[1] - p[1])) * (q[0] - p[0])); }
    xs.sort((x, y) => x - y);
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > bw) { bw = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, r]; }
  }
  return best;
}

const lineDist = (p: V3, o: V3, a: V3) => { const d = sub(p, o); return len(sub(d, scale(a, dot(d, a)))); };
function rotate(p: V3, o: V3, a: V3, ang: number): V3 {
  const d = sub(p, o), c = Math.cos(ang), s = Math.sin(ang);
  const r = add(add(scale(d, c), scale(cross(a, d), s)), scale(a, dot(a, d) * (1 - c)));
  return add(o, r);
}
