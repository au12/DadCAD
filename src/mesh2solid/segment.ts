// Mesh segmentation into analytic regions by model-driven region growing (ported from Unfacet's segment.py).
import * as fit from "./fit";
import type { Model, ThreadModel } from "./fit";
import { Heap, type V3, UF, add, addScaled, cross, dot, eigh3, fitCircle2d, percentile, perpBasis, scale, scatter, sub, unit, hyp } from "./la";
import type { Topo } from "./mesh";

const COPLANAR = (0.5 * Math.PI) / 180;

export type RegionKind = fit.Kind | "freeform";
export interface Region { id: number; tris: number[]; model: Model | null; kind: RegionKind; groups: number }

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

class Ctx {
  groups: number[][] = [];
  gid: Int32Array;
  garea: Float64Array;
  gadj: Map<number, number>[];
  /** length of the boundary each pair of neighbouring groups shares */
  gshare: Map<number, number>[];
  private strip = new Map<number, boolean>();
  /** mostly flat faces, as CAD exports are: never given up on as "organic", however finely its curves are cut */
  cadLike = false;
  /** a coplanar group this big is a flat face whatever its triangle count */
  bigArea = Infinity;
  constructor(public topo: Topo, public tol: number, public types: fit.Analytic[], public smooth: number, public maxAngle: number,
    public threads: boolean, public budget: number) {
    // coplanar groups: triangles that meet at under half a degree, as long as they lie on one plane. On a very finely cut mesh
    // the bends of a round are gentler than that and it runs into the flat faces beside it: what doesn't lie on a plane is
    // parted again at a fifth of the angle, and at a fifth of that
    const nf = topo.nf;
    let left: Int32Array | null = null;
    for (const angle of [COPLANAR, COPLANAR / 5, COPLANAR / 25]) {
      const uf = new UF(nf), byRoot = new Map<number, number[]>(), again: number[][] = [];
      for (let i = 0; i < topo.adjA.length; i++) { const a = topo.adjA[i], b = topo.adjB[i]; if (topo.adjAngle[i] < angle && (!left || (left[a] && left[a] === left[b]))) uf.union(a, b); }
      for (let t = 0; t < nf; t++) { if (left && !left[t]) continue; const r = uf.find(t); const l = byRoot.get(r); if (l) l.push(t); else byRoot.set(r, [t]); }
      for (const g of byRoot.values()) {
        if (g.length > 2) {
          const V = topo.pts(topo.verts(g));
          if (fit.maxDist(fit.fitPlane(V), V) > tol) { again.push(g); continue; }
        }
        this.groups.push(g);
      }
      left = new Int32Array(nf);
      again.forEach((g, i) => { for (const t of g) left![t] = i + 1; });
      if (!again.length) break;
      if (angle < COPLANAR / 24) for (const g of again) for (const t of g) this.groups.push([t]);
    }
    this.gid = new Int32Array(nf);
    this.groups.forEach((g, i) => { for (const t of g) this.gid[t] = i; });
    this.garea = Float64Array.from(this.groups.map((g) => topo.area(g)));
    let all = 0; for (const a of this.garea) all += a;
    // (a flat face can be two triangles: CAD exporters cut a plain rectangle into just two, however finely they cut the
    // rounds round it. Two triangles that make up a fair share of the part are a face, not a strip of a curve)
    this.bigArea = 0.002 * all;
    // a CAD export has real flat faces (big coplanar groups); a sculpture or a scan has next to none
    { let flat = 0; this.groups.forEach((g, i) => { if (g.length >= 3 || this.garea[i] >= this.bigArea) flat += this.garea[i]; }); this.cadLike = all > 0 && flat / all > 0.15; }
    this.gadj = this.groups.map(() => new Map());
    this.gshare = this.groups.map(() => new Map());
    for (let i = 0; i < topo.adjA.length; i++) {
      const a = this.gid[topo.adjA[i]], b = this.gid[topo.adjB[i]], ang = topo.adjAngle[i];
      if (a === b) continue;
      if (ang > (this.gadj[a].get(b) ?? -1)) { this.gadj[a].set(b, ang); this.gadj[b].set(a, ang); }
      const p = topo.vertex(topo.adjE0[i]), q = topo.vertex(topo.adjE1[i]);
      const l = hyp(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      this.gshare[a].set(b, (this.gshare[a].get(b) ?? 0) + l); this.gshare[b].set(a, (this.gshare[b].get(a) ?? 0) + l);
    }
  }
  stripLike(g: number): boolean {
    let v = this.strip.get(g);
    if (v === undefined) {
      const grp = this.groups[g];
      if (grp.length <= 2 && this.garea[g] < this.bigArea) v = true;
      else {
        const V = this.topo.pts(this.topo.verts(grp));
        const c = [0, 0, 0]; const n = V.length / 3;
        for (let i = 0; i < V.length; i += 3) { c[0] += V[i]; c[1] += V[i + 1]; c[2] += V[i + 2]; }
        c[0] /= n; c[1] /= n; c[2] /= n;
        const w = eigh3(scatter(V, c)).w;
        v = Math.sqrt(Math.max(w[1], 0)) < 0.15 * Math.sqrt(Math.max(w[2], 0));
      }
      this.strip.set(g, v);
    }
    return v;
  }
  private shareOrder = new Map<number, [number, number][]>();
  /** a group's neighbours, the one sharing the longest boundary first (then the gentlest bend) */
  byShare(g: number): [number, number][] {
    let l = this.shareOrder.get(g);
    if (!l) { const sh = this.gshare[g]; l = [...this.gadj[g]].sort((x, y) => (sh.get(y[0]) ?? 0) - (sh.get(x[0]) ?? 0) || x[1] - y[1]); this.shareOrder.set(g, l); }
    return l;
  }
  trisOf(gs: number[]): number[] { const out: number[] = []; for (const g of gs) for (const t of this.groups[g]) out.push(t); return out; }
  /** how much fitting growth has done (triangles fitted, summed over every fit): how hard it's tried */
  work = 0;
  fit(tris: number[], types: readonly fit.Analytic[] | null = null, minGroups = 99): Model | null {
    this.work += tris.length;
    const { V, C, N } = this.topo.regionData(tris);
    let tys = fit.ORDER.filter((t) => (types ?? this.types).includes(t));
    if (minGroups < 3) tys = tys.filter((t) => t === "plane" || t === "cylinder");
    else if (minGroups < 4) tys = tys.filter((t) => t !== "torus");
    return fit.bestFit(V, C, N, this.tol, this.maxAngle, tys);
  }
}

function components(ctx: Ctx, gs: number[]): number[][] {
  const set = new Set(gs), seen = new Set<number>(), out: number[][] = [];
  for (const g of gs) {
    if (seen.has(g)) continue;
    const stack = [g], comp: number[] = []; seen.add(g);
    while (stack.length) {
      const x = stack.pop()!; comp.push(x);
      for (const n of ctx.gadj[x].keys()) if (set.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
    }
    out.push(comp);
  }
  return out;
}

function smoothPatches(ctx: Ctx): number[][] {
  const ng = ctx.groups.length, uf = new UF(ng);
  for (let a = 0; a < ng; a++) for (const [b, ang] of ctx.gadj[a]) if (ang < ctx.smooth) uf.union(a, b);
  const roots = new Map<number, number[]>();
  for (let g = 0; g < ng; g++) { const r = uf.find(g); const l = roots.get(r); if (l) l.push(g); else roots.set(r, [g]); }
  return [...roots.values()];
}

/** grow a breadth-first neighbourhood around the seed while one primitive still explains it */
function seedRegion(ctx: Ctx, seed: number, allowed: Set<number>, taken: Map<number, number>): [number[], Model] {
  const order = [seed], seen = new Set([seed]);
  for (let i = 0; i < order.length && order.length < 256; i++) {
    // the neighbour sharing the longest boundary first: a cylinder strip's next strip (a long shared side) before the
    // end of a fillet that merely touches its short end, however gently that one bends
    const g0 = order[i];
    for (const [n, a] of ctx.byShare(g0)) if (allowed.has(n) && !seen.has(n) && !taken.has(n) && a < ctx.smooth) { seen.add(n); order.push(n); }
  }
  let best: [number[], Model] = [order.slice(0, 1), fit.clean(fit.fitPlane(ctx.topo.pts(ctx.topo.verts(ctx.groups[seed]))))];
  if (!ctx.stripLike(seed)) return best;
  // (a ring, or a cone, takes a dozen corners to know: with four or eight facets of it nothing fits, and with sixteen it does. Stopped at the
  // first miss, a rod's rounded end came back as eight hundred facets, up to v0.27)
  let k = 2, missed = 0;
  while (k <= order.length) {
    const m = ctx.fit(ctx.trisOf(order.slice(0, k)), null, k);
    if (m) { best = [order.slice(0, k), m]; missed = 0; } else if (++missed > 2) break;
    if (k === order.length) break;
    k = Math.min(k * 2, order.length);
  }
  return best;
}

/** greedy model-driven region growing inside a set of groups */
function grow(ctx: Ctx, gs: number[]): [number[], Model | null][] {
  const gsSet = new Set(gs);
  const regionOf = new Map<number, number>();
  const out: [number[], Model | null][] = [];
  const curved = ctx.types.filter((t) => t !== "plane");
  let tinyRun = 0;
  const sizes: number[] = [];
  const t0 = now();
  // seeds whose neighbourhood barely pins a surface down (two facets pass for almost any cylinder) wait until the
  // well-supported surfaces have grown, so they can't run off along a ball corner or a torus
  const queue = [...gs].sort((a, b) => ctx.garea[b] - ctx.garea[a]);
  const deferred: number[] = [];
  let late = false;
  for (let qi = 0; qi < queue.length || (!late && deferred.length); qi++) {
    if (qi >= queue.length) { late = true; queue.push(...deferred); deferred.length = 0; }
    const seed = queue[qi];
    if (regionOf.has(seed)) continue;
    // CAD tessellations sit exactly on their surfaces; sculpted / scanned shapes only fit loosely, patch by patch
    const recent = sizes.slice(-20);
    // (a finely cut CAD part — FreeCAD at its finest, say — fits its fillets a little loosely too: not organic)
    const organic = !ctx.cadLike && recent.length === 20 && [...recent].sort((a, b) => a - b)[10] > 0.25;
    // (how hard it tries is counted in triangles fitted, not seconds: a phone gets the same faces as a desktop)
    // (nothing but scraps, seed after seed, is a sculpture; on a part with flat faces it may be the strips of its rounds, all as big as one another,
    // their ends caught up in the corner beside them: 180 of them came before the first ball corner)
    if (tinyRun > (ctx.cadLike ? 400 : 80) || organic || ctx.work > ctx.budget) {
      if ((globalThis as any).DBG) console.log("STOP growing:", { tinyRun, organic, ms: now() - t0, recent: recent.map((x) => +x.toFixed(2)), left: gs.filter((g) => !regionOf.has(g)).length, at: qi, of: queue.length });
      out.push([gs.filter((g) => !regionOf.has(g)), null]);
      break;
    }
    const rid = out.length;
    let [rg, model] = seedRegion(ctx, seed, gsSet, regionOf);
    if (!late && model.type !== "plane" && rg.length < 4) { deferred.push(seed); continue; }
    if ((globalThis as any).DBG) console.log("seed", seed, "groups", ctx.groups[seed].length, "strip", ctx.stripLike(seed), "->", rg.length, model.type, (model as any).radius ?? "");
    rg = rg.slice();
    for (const g of rg) regionOf.set(g, rid);
    const tris = ctx.trisOf(rg);
    const bigPlane = !ctx.stripLike(seed) && model.type === "plane";
    let nfit = tris.length, fails = 0;
    // (a facet or two at a time say nothing by themselves about how wide the face is cut: as wide as what's been found of it will do)
    const reach = () => Math.max(fit.centroidCap(ctx.tol), model.type === "plane" ? 0 : 1.1 * fit.maxDist(model, ctx.topo.regionData(tris).C)); let cap = reach();
    const rejected = new Set<number>();
    const heap = new Heap();
    for (const g0 of rg) for (const [n, a] of ctx.gadj[g0]) if (a < ctx.smooth && gsSet.has(n) && !regionOf.has(n)) heap.push(a, n);
    for (let item = heap.pop(); item; item = heap.pop()) {
      const g = item[1];
      if (regionOf.has(g) || rejected.has(g)) continue;
      const gt = ctx.groups[g];
      const { V, C, N } = ctx.topo.regionData(gt);
      let ok = fit.check(model, V, C, N, ctx.tol, ctx.maxAngle, cap), refitted = false;
      if (!ok && !(bigPlane && rg.length === 1) && fails < 10) {
        const tys = model.type !== "plane" ? curved : ctx.types;
        const m2 = ctx.fit(tris.concat(gt), tys, rg.length + 1);
        if (m2) {
          model = m2; ok = true; nfit = tris.length + gt.length; refitted = true;
          for (const r of rejected) if (!regionOf.has(r)) heap.push(0, r);
          rejected.clear();
        } else fails++;
      }
      if (!ok) { rejected.add(g); continue; }
      rg.push(g); regionOf.set(g, rid);
      // (added to, not copied: a face of 200,000 triangles took a minute in copies of it)
      for (const t of gt) tris.push(t);
      if (refitted) cap = reach();
      for (const [n, a] of ctx.gadj[g]) if (!regionOf.has(n) && a < ctx.smooth && gsSet.has(n)) heap.push(a, n);
      if (tris.length > nfit * 1.3 && model.type !== "plane") {
        const d = ctx.topo.regionData(tris);
        const m2 = fit.refine(model, d.V);
        if (fit.check(m2, d.V, d.C, d.N, ctx.tol, ctx.maxAngle)) model = fit.clean(m2);
        nfit = tris.length;
      }
    }
    let mOut: Model | null = model;
    if (!ctx.types.includes(model.type as fit.Analytic)) mOut = null;
    tinyRun = rg.length < 3 ? tinyRun + 1 : 0;
    if (mOut && rg.length >= 2) {
      const Vr = ctx.topo.pts(ctx.topo.verts(ctx.trisOf(rg)));
      sizes.push(fit.maxDist(mOut, Vr) / ctx.tol);
    }
    out.push([rg, mOut]);
    if ((globalThis as any).DBG) console.log("  grown", rg.length, mOut?.type, (mOut as any)?.radius ?? "", "fails", fails);
  }
  return out;
}

function looseness(ctx: Ctx, gs: number[], m: Model) {
  return fit.maxDist(m, ctx.topo.pts(ctx.topo.verts(ctx.trisOf(gs)))) / ctx.tol;
}

/** a sculpted / scanned area splits into swarms of tiny local fits: call those freeform */
function organicFilter(ctx: Ctx, grown: [number[], Model | null][]): [number[], Model | null][] {
  const fitted = grown.filter(([, m]) => m);
  if (fitted.length < 40) return grown;
  const area = (gs: number[]) => gs.reduce((s, g) => s + ctx.garea[g], 0);
  const areas = grown.map(([gs]) => area(gs));
  const total = areas.reduce((a, b) => a + b, 0);
  const fa = fitted.map(([gs]) => area(gs));
  const loose = fitted.map(([gs, m]) => looseness(ctx, gs, m!));
  let small = 0, sum = 0;
  fa.forEach((a, i) => { sum += a; if (a < 0.01 * total && loose[i] > 0.25) small += a; });
  if (small < 0.3 * sum) return grown;
  const keep = grown.filter(([, m], i) => m && areas[i] >= 0.03 * total);
  const rest: number[] = [];
  grown.forEach(([gs, m], i) => { if (!m || areas[i] < 0.03 * total) rest.push(...gs); });
  return rest.length ? [...keep, [rest, null]] : keep;
}

/** segment one tangent-continuous patch */
function segmentPatch(ctx: Ctx, patch: number[]): [number[], Model | null][] {
  const tris = ctx.trisOf(patch);
  const m = ctx.fit(tris, null, patch.length);
  if ((globalThis as any).DBG) console.log("patch", patch.length, "groups", tris.length, "tris ->", m?.type);
  if (m) return [[patch, m]];
  // pull out real planar faces, then handle what is left
  const pset = new Set(patch);
  const realPlane = (g: number) => {
    if (ctx.stripLike(g) || !ctx.types.includes("plane")) return false;
    const ring = [g, ...[...ctx.gadj[g]].filter(([n, a]) => pset.has(n) && a < ctx.smooth).map(([n]) => n)];
    if (ring.length < 3) return true;
    return !ctx.fit(ctx.trisOf(ring), ctx.types.filter((t) => t !== "plane"), ring.length);
  };
  const parea = patch.reduce((s, g) => s + ctx.garea[g], 0);
  const planes = patch.filter((g) => ctx.garea[g] >= 0.01 * parea && realPlane(g));
  const pl = new Set(planes);
  const rest = patch.filter((g) => !pl.has(g));
  let out: [number[], Model | null][] = planes.map((g) => [[g], fit.clean(fit.fitPlane(ctx.topo.pts(ctx.topo.verts(ctx.groups[g]))))]);
  const curved: [number[], Model | null][] = [];
  for (const comp of components(ctx, rest)) {
    const ctris = ctx.trisOf(comp);
    const mc = ctx.fit(ctris, null, comp.length);
    if (mc) { curved.push([comp, mc]); continue; }
    if (ctx.threads && ctris.length >= 150) {
      const tm = threadParams(ctx.topo, ctris, ctx.tol);
      if (tm) { curved.push([comp, tm]); continue; }
    }
    curved.push(...organicFilter(ctx, grow(ctx, comp)));
  }
  // re-absorb "planes" that actually lie on a neighbouring curved face (wide cylinder strips)
  if (planes.length && curved.length) {
    const gpos = new Map<number, number>();
    curved.forEach(([gs], i) => { for (const g of gs) gpos.set(g, i); });
    const keep: [number[], Model | null][] = [];
    for (const [gs, pm] of out) {
      const g = gs[0];
      let host = -1;
      for (const n of ctx.gadj[g].keys()) {
        const i = gpos.get(n);
        if (i !== undefined && curved[i][1] && curved[i][1]!.type !== "plane" && curved[i][1]!.type !== "thread") {
          const { V, C, N } = ctx.topo.regionData(ctx.groups[g]);
          if (fit.check(curved[i][1], V, C, N, ctx.tol, ctx.maxAngle)) { host = i; break; }
        }
      }
      if (host < 0) keep.push([gs, pm]);
      else { curved[host][0].push(g); gpos.set(g, host); }
    }
    out = keep;
  }
  return [...out, ...curved];
}

export interface SegmentOptions { /** regions found beforehand (threads): left as they are */ fixed?: Region[]; tol: number; smoothDeg?: number; normalDeg?: number; types?: fit.Analytic[]; threads?: boolean; /** how much fitting to do before what's left is called freeform, in triangles fitted (the CAD parts tested take up to
 *  150,000; the default is about 30 seconds' worth on a laptop) */ budget?: number; progress?: (f: number) => void;
  /** each face as growth finds it (before the clean-up that follows), for a picture that fills in */
  onFace?: (tris: number[], fitted: boolean) => void }

/**
 * The chord sag the exporter worked to: across a smooth crease between two facets, a strip of width h whose normal
 * turns by δ sags by about h·δ/8 in its middle. The median over the creases of the curved areas is the mesh's sag.
 */
/** `skip`: triangles to leave out (a thread's fine facets say nothing about how finely the rest was cut) */
export function estimateSag(topo: Topo, smoothDeg = 40, skip?: Uint8Array): number {
  const est: number[] = [];
  const lo = (0.5 * Math.PI) / 180, hi = (smoothDeg * Math.PI) / 180;
  const V = topo.V, F = topo.F;
  const height = (t: number, a: number, b: number) => {
    let c = -1; for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; if (v !== a && v !== b) c = v; }
    const e = sub(topo.vertex(b), topo.vertex(a)), w = sub(topo.vertex(c), topo.vertex(a));
    const l = hyp(e[0], e[1], e[2]) || 1;
    const cr = [e[1] * w[2] - e[2] * w[1], e[2] * w[0] - e[0] * w[2], e[0] * w[1] - e[1] * w[0]];
    return hyp(cr[0], cr[1], cr[2]) / l;
  };
  void V;
  for (let i = 0; i < topo.adjA.length; i++) {
    const d = topo.adjAngle[i];
    if (d < lo || d > hi) continue;
    if (skip && (skip[topo.adjA[i]] || skip[topo.adjB[i]])) continue;
    const a = topo.adjE0[i], b = topo.adjE1[i];
    const h = Math.min(height(topo.adjA[i], a, b), height(topo.adjB[i], a, b));
    // (two needles end to end, where one rounded edge runs into the next: they turn there, and it says nothing about how finely either is cut. A
    // block with rounded edges looked as if it was cut to a millimetre, up to v0.27, and its flat faces went into its rounds)
    const p = topo.vertex(a), q = topo.vertex(b); if (hyp(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 0.02 * h) continue;
    est.push((h * d) / 8);
  }
  if (est.length < 8) return 0.3;
  if ((globalThis as any).DBG) console.log("sag p50", percentile(est, 50), "p90", percentile(est, 90), "p98", percentile(est, 98));
  return percentile(est, 90);
}

export function segment(topo: Topo, o: SegmentOptions): Region[] {
  // (fits that can't come within the tolerance give up early: see fit.withGoal)
  return fit.withGoal(o.tol, () => segmentIn(topo, o));
}
function segmentIn(topo: Topo, o: SegmentOptions): Region[] {
  const fixedTris = new Uint8Array(topo.nf);
  for (const r of o.fixed ?? []) for (const t of r.tris) fixedTris[t] = 1;
  // curved models may only bend through flat facets as far as this mesh's own facets bend (already-found threads
  // left out: they're cut far finer than the rest)
  fit.setSagCap(Math.min(0.3, Math.max(3 * estimateSag(topo, o.smoothDeg ?? 40, o.fixed?.length ? fixedTris : undefined), 2 * o.tol)));
  if ((globalThis as any).DBG) console.log("cap", fit.centroidCap(o.tol));
  const types = (o.types ?? [...fit.ORDER]) as fit.Analytic[];
  const ctx = new Ctx(topo, o.tol, types, ((o.smoothDeg ?? 40) * Math.PI) / 180, ((o.normalDeg ?? 35) * Math.PI) / 180, o.threads !== false, o.budget ?? 1_500_000);
  const patches = smoothPatches(ctx).map((p) => p.filter((g) => !ctx.groups[g].some((t) => fixedTris[t]))).filter((p) => p.length).sort((a, b) => b.length - a.length);
  const T = (globalThis as any).DBG || (globalThis as any).SEGT ? (label: string) => { const t = now(); console.log("  t", label, (t - tl).toFixed(0)); tl = t; } : () => {};
  let tl = now();
  const found: [number[], Model | null, number][] = [];
  let done = 0;
  for (const patch of patches) {
    for (const [gs, model] of segmentPatch(ctx, patch)) {
      const tris = ctx.trisOf(gs);
      found.push([tris, model, gs.length]);
      o.onFace?.(tris, !!model);
      done += tris.length;
    }
    o.progress?.(done / topo.nf);
  }
  T("grow");
  let regions: Region[] = found.map(([tris, model, n], i) => ({ id: i, tris, model, kind: model ? model.type : "freeform", groups: n }));
  for (const r of o.fixed ?? []) regions.push({ ...r, id: regions.length });
  // every triangle belongs somewhere: a facet group that straddled a fixed region (a thread) was skipped whole, so
  // its other triangles come back here as freeform, for the clean-up below to hand to whatever explains them
  {
    const L = triLabels(topo, regions), left: number[] = [];
    for (let t = 0; t < topo.nf; t++) if (L[t] < 0) left.push(t);
    if (left.length) {
      const inLeft = new Uint8Array(topo.nf); for (const t of left) inLeft[t] = 1;
      for (const t0 of left) {
        if (inLeft[t0] !== 1) continue;
        const comp: number[] = [t0]; inLeft[t0] = 2;
        for (let i = 0; i < comp.length; i++) for (let j = topo.nbrStart[comp[i]]; j < topo.nbrStart[comp[i] + 1]; j++) { const u = topo.nbrList[j]; if (inLeft[u] === 1) { inLeft[u] = 2; comp.push(u); } }
        regions.push({ id: regions.length, tris: comp, model: null, kind: "freeform", groups: 1 });
      }
    }
  }
  regions = postprocess(topo, regions, o.tol, ctx.smooth, ctx.maxAngle, types); T("post");
  regions = renumber(regions);
  regions = mergeByRefit(topo, regions, o.tol, ctx.maxAngle, ctx.smooth, types); T("mergeByRefit");
  regions = mergeClusters(topo, regions, o.tol, ctx.maxAngle, ctx.smooth, types); T("mergeClusters");
  regions = refineBoundaries(topo, regions, o.tol, ctx.maxAngle); T("refine");
  regions = mergeSame(topo, regions, o.tol, ctx.maxAngle); T("mergeSame");
  regions = absorbFragments(topo, regions, o.tol, ctx.maxAngle); T("absorb");
  regions = refineBoundaries(topo, regions, o.tol, ctx.maxAngle);
  // (a strip of a round that got cut off from the rest of it goes back, and then the one behind it can: a finely cut round's
  // first strips lie flat enough to have gone with the face beside it)
  for (let k = 0; k < 4; k++) {
    const n = regions.length;
    regions = absorbFragments(topo, regions, o.tol, ctx.maxAngle);
    if (regions.length === n) break;
    regions = mergeSame(topo, refineBoundaries(topo, regions, o.tol, ctx.maxAngle), o.tol, ctx.maxAngle);
  }
  regions = mergeSame(topo, claimOwn(topo, regions, o.tol, ctx.maxAngle), o.tol, ctx.maxAngle);
  T("refine2");
  // leftovers that one primitive explains after all (growth gave up on them early)
  for (const r of regions) if (!r.model && r.tris.length >= 6) {
    const d = topo.regionData(r.tris);
    const m = fit.bestFit(d.V, d.C, d.N, o.tol, ctx.maxAngle, types);
    if (m) { r.model = m; r.kind = m.type; }
  }
  regions = mergeSame(topo, regions, o.tol, ctx.maxAngle); T("leftovers+mergeSame");
  if (o.threads !== false) regions = detectThreads(topo, regions, o.tol);
  regions = absorbIntoThreads(topo, regions);
  regions = absorbSlivers(topo, regions, o.tol);
  regions = stripFillets(topo, regions, o.tol, ctx.maxAngle);
  regions = claimLone(topo, regions, o.tol);
  T("threads");
  return renumber(regions);
}

const isSpindle = (m: Model | null) => m?.type === "torus" && m.major <= m.minor;

// ------------------------------------------------------------------ region bookkeeping
export function triLabels(topo: Topo, regions: Region[]): Int32Array {
  const L = new Int32Array(topo.nf).fill(-1);
  for (const r of regions) for (const t of r.tris) L[t] = r.id;
  return L;
}

/** places on a triangle, each with its weight, that give a smooth thing's mean over it: exact for anything up to the fifth power */
const SEVEN: [number, number, number][] = [[0.225, 1 / 3, 1 / 3], ...[[0.1323941527885062, 0.0597158717897698], [0.1259391805448271, 0.7974269853530873]].flatMap(([w, a]) => { const b = (1 - a) / 2; return [[w, a, b], [w, b, a], [w, b, b]] as [number, number, number][]; })];
/**
 * How much more the part holds than its mesh does: a mesh's facets cut inside its round outsides, and into the round of its holes. Known, face by
 * face, where the surface is: how far a facet lies off it on average is worked out from seven places on it (Gauss's; the middles of its sides alone were
 * 8% short on a steep cone's, which run from a wide end to a narrow one). On
 * a small ball cut to a tenth of a millimetre that's over a hundredth of it, which made a right part look wrong and hid a wrong one.
 */
export function sagVolume(topo: Topo, regions: Region[]): number {
  let sum = 0; const F = topo.F, V = topo.V, TC = topo.TC, TN = topo.TN;
  for (const r of regions) {
    const m = r.model; if (!m || !isCurved(m.type)) continue;
    for (const t of r.tris) {
      let d = 0; const a = 3 * F[3 * t], b = 3 * F[3 * t + 1], c = 3 * F[3 * t + 2]; for (const [w, u, v] of SEVEN) { const z = 1 - u - v; d += w * fit.distance1(m, u * V[a] + v * V[b] + z * V[c], u * V[a + 1] + v * V[b + 1] + z * V[c + 1], u * V[a + 2] + v * V[b + 2] + z * V[c + 2]); }
      const n = fit.normalAt(m, [TC[3 * t], TC[3 * t + 1], TC[3 * t + 2]]), out = n[0] * TN[3 * t] + n[1] * TN[3 * t + 1] + n[2] * TN[3 * t + 2];
      sum -= Math.sign(out) * d * topo.TA[t];
    }
  }
  return sum;
}

/** rid → {neighbour rid: [max dihedral angle, shared edge count]} */
export function regionAdjacency(topo: Topo, L: Int32Array): Map<number, Map<number, [number, number]>> {
  const out = new Map<number, Map<number, [number, number]>>();
  for (let i = 0; i < topo.adjA.length; i++) {
    const x = L[topo.adjA[i]], y = L[topo.adjB[i]];
    if (x === y) continue;
    const ang = topo.adjAngle[i];
    for (const [p, q] of [[x, y], [y, x]]) {
      let d = out.get(p); if (!d) { d = new Map(); out.set(p, d); }
      const old = d.get(q);
      d.set(q, old ? [Math.max(ang, old[0]), old[1] + 1] : [ang, 1]);
    }
  }
  return out;
}

export function renumber(regions: Region[]): Region[] {
  regions.sort((a, b) => b.tris.length - a.tris.length);
  regions.forEach((r, i) => (r.id = i));
  return regions;
}

const isAnalytic = (k: RegionKind) => k === "plane" || k === "cylinder" || k === "cone" || k === "sphere" || k === "torus";
const isCurved = (k: RegionKind) => k === "cylinder" || k === "cone" || k === "sphere" || k === "torus";

/** do these triangles make a long thin strip (a row of facets along a curved face), rather than a face that spreads? */
function stripTris(topo: Topo, tris: number[]): boolean {
  const V = topo.pts(topo.verts(tris));
  const n = V.length / 3, c = [0, 0, 0];
  for (let i = 0; i < V.length; i += 3) { c[0] += V[i] / n; c[1] += V[i + 1] / n; c[2] += V[i + 2] / n; }
  const w = eigh3(scatter(V, c)).w;
  return Math.sqrt(Math.max(w[1], 0)) < 0.15 * Math.sqrt(Math.max(w[2], 0));
}

function postprocess(topo: Topo, regions: Region[], tol: number, smooth: number, maxAngle: number, types: fit.Analytic[]): Region[] {
  let L = triLabels(topo, regions);
  let adj = regionAdjacency(topo, L);
  const bodyArea = new Float64Array(topo.nBodies);
  for (let t = 0; t < topo.nf; t++) bodyArea[topo.body[t]] += topo.TA[t];
  const total = bodyArea.reduce((a, b) => a + b, 0);
  void total;
  const weak = new Set<number>();
  for (const r of regions) {
    const area = topo.area(r.tris);
    const barea = bodyArea[topo.body[r.tris[0]]];
    const nb = adj.get(r.id);
    const allSmooth = !!nb && nb.size > 0 && [...nb.values()].every((v) => v[0] < smooth);
    if (!r.model) weak.add(r.id);
    // (one flat facet strip between curved ones is a cylinder's facet, not a face — but a flat face spreading both
    // ways is real however gently its edges are rounded off: the top of a box's walls, rounded both sides)
    else if (r.kind === "plane" && r.groups === 1 && allSmooth && area < 0.01 * barea && (r.tris.length <= 2 || stripTris(topo, r.tris))) weak.add(r.id);
    else if (r.kind !== "plane" && r.groups < 3) weak.add(r.id);
  }
  // absorb weak regions into a neighbouring primitive that already explains them
  const byId = new Map(regions.map((r) => [r.id, r]));
  for (const w of [...weak].sort((a, b) => byId.get(a)!.tris.length - byId.get(b)!.tris.length)) {
    const r = byId.get(w)!;
    const { V, C, N } = topo.regionData(r.tris);
    const nbs = [...(adj.get(w) ?? new Map()).keys()].sort((a, b) => (byId.get(b)?.tris.length ?? 0) - (byId.get(a)?.tris.length ?? 0));
    for (const n of nbs) {
      const host = byId.get(n);
      if (!host || weak.has(n) || !host.model || !isAnalytic(host.kind)) continue;
      if (fit.check(host.model, V, C, N, tol, maxAngle)) { host.tris = host.tris.concat(r.tris); byId.delete(w); break; }
    }
  }
  for (const w of [...weak]) if (!byId.has(w)) weak.delete(w);
  regions = [...byId.values()];
  L = triLabels(topo, regions);
  adj = regionAdjacency(topo, L);
  if (!weak.size) return regions;
  // merge connected weak regions into freeform regions (unless one primitive explains the lot)
  const ids = [...weak].sort((a, b) => a - b);
  const idx = new Map(ids.map((w, i) => [w, i]));
  const uf = new UF(ids.length);
  for (const w of ids) for (const n of (adj.get(w) ?? new Map()).keys()) { const j = idx.get(n); if (j !== undefined) uf.union(idx.get(w)!, j); }
  const comps = new Map<number, number[]>();
  ids.forEach((w, i) => { const r = uf.find(i); const l = comps.get(r); if (l) l.push(w); else comps.set(r, [w]); });
  const keep = regions.filter((r) => !weak.has(r.id));
  for (const members of comps.values()) {
    const tris = members.flatMap((m) => byId.get(m)!.tris);
    // a lone small region that is a clean plane stays a plane (a tiny chamfer, say)
    if (members.length === 1 && byId.get(members[0])!.model && byId.get(members[0])!.kind === "plane") {
      const r = byId.get(members[0])!;
      const nb = adj.get(r.id);
      if (!nb || ![...nb.values()].every((v) => v[0] < smooth)) { keep.push(r); continue; }
    }
    const { V, C, N } = topo.regionData(tris);
    const m = members.length > 1 || tris.length >= 6 ? fit.bestFit(V, C, N, tol, maxAngle, types) : null;
    keep.push(m ? { id: -1, tris, model: m, kind: m.type, groups: members.length } : { id: -1, tris, model: null, kind: "freeform", groups: members.length });
  }
  return keep;
}

/** merge adjacent regions that lie on the same surface (a cylinder split at a seam, say) */
function mergeSame(topo: Topo, regions: Region[], tol: number, maxAngle: number): Region[] {
  // (the neighbours kept up to date as regions merge, and pairs that wouldn't merge not tried again while neither
  // has changed: on a fine mesh, working these out afresh after every merge was most of the time)
  const adj = regionAdjacency(topo, triLabels(topo, regions));
  const byId = new Map(regions.map((r) => [r.id, r]));
  const failed = new Set<string>();
  const order = () => [...byId.values()];
  for (let guard = 0; guard < 10000; guard++) {
    let changed = false;
    outer: for (const r of order()) {
      if (!r.model || !byId.has(r.id)) continue;
      for (const [n, info] of adj.get(r.id) ?? new Map()) {
        const o = byId.get(n);
        if (!o || o === r || !o.model || o.model.type !== r.model.type) continue;
        if (!fit.sameSurface(r.model, o.model, tol) && info[0] > (40 * Math.PI) / 180) continue;
        const key = `${r.id}:${r.tris.length}>${o.id}:${o.tris.length}`;
        if (failed.has(key)) continue;
        const tris = r.tris.concat(o.tris);
        const { V, C, N } = topo.regionData(tris);
        let m: Model | null = fit.refine(r.model, V);
        const cap = Math.max(fit.centroidCap(tol), bendOf(topo, r), bendOf(topo, o)), wide = (m: Model | null) => !!m && fit.check(m, V, C, N, tol, maxAngle, squarelyOn(m, V, tol) ? cap : undefined);
        if (!wide(m)) {
          m = r.model;
          if (!wide(m)) {
            if (r.model.type === "thread") { failed.add(key); continue; }
            m = isSpindle(r.model) ? fit.allowSpindle(() => fit.bestFit(V, C, N, tol, maxAngle, [r.model!.type as fit.Analytic])) : fit.bestFit(V, C, N, tol, maxAngle, [r.model.type]);
            if (!m) { failed.add(key); continue; }
          }
        }
        r.tris = tris; r.model = fit.clean(m); r.groups += o.groups;
        byId.delete(o.id);
        const ka = adj.get(r.id) ?? new Map<number, [number, number]>();
        for (const [x, v] of adj.get(o.id) ?? new Map<number, [number, number]>()) {
          if (x === r.id) continue;
          const old = ka.get(x);
          const nv: [number, number] = old ? [Math.max(old[0], v[0]), old[1] + v[1]] : v;
          ka.set(x, nv);
          const xa = adj.get(x); if (xa) { xa.delete(o.id); xa.set(r.id, nv); }
        }
        ka.delete(o.id);
        adj.set(r.id, ka); adj.delete(o.id);
        changed = true;
        break outer;
      }
    }
    if (!changed) break;
  }
  // (in the order they came)
  return regions.filter((r) => byId.has(r.id));
}

/**
 * Bottom-up merging: two neighbours meeting smoothly whose union one primitive explains become one region. A torus or
 * a ball corner is often grown as a string of thin pieces that each pass for a cylinder (a small patch of a torus
 * barely pins it down); together they show what they really are. Freeform leftovers join the same way.
 */
function mergeByRefit(topo: Topo, regions: Region[], tol: number, maxAngle: number, smooth: number, types: fit.Analytic[]): Region[] {
  const curved = types.filter((t) => t !== "plane");
  const failed = new Set<string>();
  const adj = regionAdjacency(topo, triLabels(topo, regions));
  const byId = new Map(regions.map((r) => [r.id, r]));
  const eligible = (r: Region | undefined) => !!r && r.kind !== "plane" && r.kind !== "thread";
  for (let guard = 0; guard < 5000; guard++) {
    let merged = false;
    for (const r of [...byId.values()].sort((a, b) => a.tris.length - b.tris.length)) {
      if (!eligible(r)) continue;
      const nbs = [...(adj.get(r.id) ?? new Map())].filter(([n, [ang]]) => ang < smooth && eligible(byId.get(n))).sort((a, b) => b[1][1] - a[1][1]);
      for (const [n] of nbs) {
        const o = byId.get(n)!;
        const key = r.id < o.id ? `${r.id}:${r.tris.length}/${o.id}:${o.tris.length}` : `${o.id}:${o.tris.length}/${r.id}:${r.tris.length}`;
        if (failed.has(key)) continue;
        if (fit.sameSurface(r.model, o.model, tol)) continue; // mergeSame's job
        // (a big freeform area nothing fitted won't fit any better with a sliver more)
        const bigger = r.tris.length >= o.tris.length ? r : o;
        if (!bigger.model && bigger.tris.length > 500) { failed.add(key); continue; }
        const tris = r.tris.concat(o.tris);
        const d = topo.regionData(tris);
        let m: Model | null = null;
        // the bigger piece's surface, refitted over both, first; then anything that explains the lot
        const big = r.tris.length >= o.tris.length ? r : o;
        if (big.model && big.model.type !== "plane" && big.model.type !== "thread") {
          const m2 = fit.refine(big.model, d.V);
          if (fit.check(m2, d.V, d.C, d.N, tol, maxAngle)) m = m2;
        }
        m ??= fit.bestFit(d.V, d.C, d.N, tol, maxAngle, curved);
        if (!m) { failed.add(key); continue; }
        const keep = big, gone = big === r ? o : r;
        keep.tris = tris; keep.model = fit.clean(m); keep.kind = m.type; keep.groups += gone.groups;
        byId.delete(gone.id);
        // the neighbours of what went are now the keeper's
        const ka = adj.get(keep.id) ?? new Map<number, [number, number]>();
        for (const [x, v] of adj.get(gone.id) ?? new Map<number, [number, number]>()) {
          if (x === keep.id) continue;
          const old = ka.get(x);
          const nv: [number, number] = old ? [Math.max(old[0], v[0]), old[1] + v[1]] : v;
          ka.set(x, nv);
          const xa = adj.get(x); if (xa) { xa.delete(gone.id); xa.set(keep.id, nv); }
        }
        ka.delete(gone.id);
        adj.set(keep.id, ka); adj.delete(gone.id);
        merged = true;
        break;
      }
      if (merged) break;
    }
    if (!merged) break;
  }
  return [...byId.values()];
}

/**
 * A torus or a ball cut into many thin slices (a fine CAD export) grows as dozens of strips that each pass for a
 * cylinder or a small ball — and two neighbouring strips still pass for one, so merging two at a time never finds
 * the torus: only a good stretch of them pins it down. From each small piece, the smooth neighbours bordering the
 * gathered run most closely (by the share of their own outline they share with it) are taken one at a time, and the
 * longest run one surface explains becomes one region.
 */
function mergeClusters(topo: Topo, regions: Region[], tol: number, maxAngle: number, smooth: number, types: fit.Analytic[]): Region[] {
  const curved = types.filter((t) => t !== "plane");
  const failed = new Set<string>();
  for (let pass = 0; pass < 6; pass++) {
    const L = triLabels(topo, regions);
    const byId = new Map(regions.map((r) => [r.id, r]));
    const perim = new Map<number, number>();
    const shared = new Map<number, Map<number, number>>();
    for (let i = 0; i < topo.adjA.length; i++) {
      const a = L[topo.adjA[i]], b = L[topo.adjB[i]];
      if (a === b) continue;
      const p = topo.vertex(topo.adjE0[i]), q = topo.vertex(topo.adjE1[i]);
      const l = hyp(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      perim.set(a, (perim.get(a) ?? 0) + l); perim.set(b, (perim.get(b) ?? 0) + l);
      if (topo.adjAngle[i] >= smooth) continue;
      for (const [x, y] of [[a, b], [b, a]]) { let m = shared.get(x); if (!m) shared.set(x, (m = new Map())); m.set(y, (m.get(y) ?? 0) + l); }
    }
    // (one facet of a rod cut wide passes for a flat face: with enough of the others beside it, it's a rod's side again)
    const eligible = (r: Region | undefined) => !!r && r.kind !== "thread" && (r.kind !== "plane" || r.tris.length <= 2);
    const consumed = new Set<number>();
    const merged: Region[] = [];
    const seeds = regions.filter((r) => eligible(r) && r.tris.length <= 400).sort((a, b) => a.tris.length - b.tris.length);
    for (const seed of seeds) {
      if (consumed.has(seed.id)) continue;
      // gather the run
      const order = [seed.id], inRun = new Set([seed.id]);
      const touch = new Map<number, number>();
      const add = (id: number) => { for (const [n, l] of shared.get(id) ?? []) if (!inRun.has(n) && !consumed.has(n) && eligible(byId.get(n))) touch.set(n, (touch.get(n) ?? 0) + l); };
      add(seed.id);
      let tris = seed.tris.length;
      while (order.length < 256 && touch.size && tris < 20000) {
        let best = -1, bs = -1;
        for (const [n, l] of touch) { const s = l / (perim.get(n) || 1); if (s > bs) { bs = s; best = n; } }
        // only pieces the run wraps a good part of: a slice's neighbour shares a long side, a big surface it merely
        // touches shares a sliver of its outline
        if (bs < 0.2) break;
        touch.delete(best); order.push(best); inRun.add(best); tris += byId.get(best)!.tris.length; add(best);
      }
      // (tried before with these very pieces: no use trying again)
      const key = order.map((id) => `${id}:${byId.get(id)!.tris.length}`).join(",");
      if (order.length < 3 || failed.has(key)) continue;
      let done = false;
      for (let k = order.length; k >= 3 && !done; k = k === 3 ? 0 : Math.max(3, Math.floor(k * 0.75))) {
        const members = order.slice(0, k).map((id) => byId.get(id)!);
        const all = members.flatMap((r) => r.tris);
        const d = topo.regionData(all);
        // the biggest member's surface, refitted over the run, first; then anything that explains the lot
        const big = members.reduce((x, y) => (y.tris.length > x.tris.length ? y : x));
        let m: Model | null = null;
        if (big.model && big.model.type !== "plane" && big.model.type !== "thread") { const m2 = fit.refine(big.model, d.V); if (fit.check(m2, d.V, d.C, d.N, tol, maxAngle)) m = m2; }
        m ??= fit.allowSpindle(() => fit.bestFit(d.V, d.C, d.N, tol, maxAngle, curved));
        if (!m) continue;
        members.forEach((r) => consumed.add(r.id));
        merged.push({ id: seed.id, tris: all, model: fit.clean(m), kind: m.type, groups: members.reduce((s, r) => s + r.groups, 0) });
        done = true;
      }
      if (!done) failed.add(key);
    }
    if (!merged.length) break;
    regions = [...regions.filter((r) => !consumed.has(r.id)), ...merged];
  }
  return regions;
}

/**
 * How far a round face's own facets bend through: the most any of their sides is off it in the middle. An exporter that keeps to so many degrees
 * a facet cuts a big round coarser than a small one, and where triangles run askew (round a hole in a rod's side) their creases say next to
 * nothing: a plain rod with a hole across it came back as fifty faces until v0.28, every corner on the rod to a millionth, the middles
 * a little further off than the small hole's facets are.
 */
const bends = new WeakMap<number[], number>();
function bendOf(topo: Topo, r: Region): number {
  let most = bends.get(r.tris); if (most !== undefined) return most; most = 0;
  if (r.model && isCurved(r.kind) && r.tris.length >= 12) for (const t of r.tris) for (let k = 0; k < 3; k++) {
    const a = topo.vertex(topo.F[3 * t + k]), b = topo.vertex(topo.F[3 * t + ((k + 1) % 3)]); most = Math.max(most, Math.abs(fit.distanceP(r.model, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2])));
  }
  bends.set(r.tris, (most = Math.min(0.3, 1.05 * most))); return most;
}
/** are these corners on a surface as near as makes no odds? (then their triangles may bend through as far as its own do) */
const squarelyOn = (m: Model, V: ArrayLike<number>, tol: number) => { for (let i = 0; i < V.length; i += 3) if (Math.abs(fit.distanceP(m, [V[i], V[i + 1], V[i + 2]])) > tol / 8) return false; return true; };

/** small curved fragments left at the edge of a big surface are folded back in when it still holds */
function absorbFragments(topo: Topo, regions: Region[], tol: number, maxAngle: number): Region[] {
  for (let pass = 0; pass < 10; pass++) {
    const n = regions.length;
    const L = triLabels(topo, regions);
    const adj = regionAdjacency(topo, L);
    const byId = new Map(regions.map((r) => [r.id, r]));
    const gone = new Set<number>();
    for (const r of [...regions].sort((a, b) => a.tris.length - b.tris.length)) {
      if (gone.has(r.id) || !r.model || !isAnalytic(r.kind) || r.tris.length > 80) continue;
      const hosts = [...(adj.get(r.id) ?? new Map())].sort((a, b) => b[1][1] - a[1][1]).map(([nid]) => byId.get(nid))
        .filter((h): h is Region => !!h && !gone.has(h.id) && !!h.model && isCurved(h.kind) && h.tris.length >= 3 * r.tris.length);
      for (const host of hosts) {
        const f = topo.regionData(r.tris);
        let m: Model = host.model!;
        const tris = host.tris.concat(r.tris);
        if (!fit.check(m, f.V, f.C, f.N, tol, maxAngle) && !(squarelyOn(m, f.V, tol) && fit.check(m, f.V, f.C, f.N, tol, maxAngle, Math.max(fit.centroidCap(tol), bendOf(topo, host))))) {
          const d = topo.regionData(tris);
          m = fit.refine(m, d.V);
          if (!fit.check(m, d.V, d.C, d.N, tol, maxAngle)) continue;
        }
        host.tris = tris; host.model = fit.clean(m); host.groups += r.groups;
        gone.add(r.id);
        break;
      }
    }
    regions = regions.filter((r) => !gone.has(r.id));
    if (regions.length === n) break;
  }
  return regions;
}

/**
 * Where two surfaces meet tangentially (a fillet running into a flat face or a ball corner), the first row of facets
 * fits both within the tolerance and growth hands it to whichever got there first. Vertices of a CAD mesh lie exactly
 * on their surface, so each facet along a border goes to the neighbouring surface it lies on most exactly; freeform
 * facets that a neighbour explains are taken in too. Models are then refitted, and any region that fell apart is split.
 */
export function refineBoundaries(topo: Topo, regions: Region[], tol: number, maxAngle: number): Region[] {
  const byId = new Map(regions.map((r) => [r.id, r]));
  const L = triLabels(topo, regions);
  const F = topo.F, V = topo.V;
  const ca = Math.cos(maxAngle);
  const score = (t: number, r: Region | undefined): number => {
    if (!r || !r.model || r.kind === "thread") return Infinity;
    const m = r.model;
    let d = 0;
    for (let k = 0; k < 3; k++) { const v = 3 * F[3 * t + k]; d = Math.max(d, Math.abs(fit.distance1(m, V[v], V[v + 1], V[v + 2]))); }
    const c = [topo.TC[3 * t], topo.TC[3 * t + 1], topo.TC[3 * t + 2]];
    const nm = fit.normalAt(m, c);
    if (Math.abs(nm[0] * topo.TN[3 * t] + nm[1] * topo.TN[3 * t + 1] + nm[2] * topo.TN[3 * t + 2]) < ca) return Infinity;
    if (m.type === "plane" && !fit.check(m, new Float64Array(0), Float64Array.from(c), topo.TN.subarray(3 * t, 3 * t + 3), tol, maxAngle)) return Infinity;
    // a curved surface can pass through all three corners of a flat facet that isn't on it (the floor under a big
    // round's tangent line, say): its middle has to be on it too
    if (m.type !== "plane" && Math.abs(fit.distance1(m, c[0], c[1], c[2])) > (d <= tol / 8 ? Math.max(fit.centroidCap(tol), bendOf(topo, r)) : fit.centroidCap(tol))) return Infinity;
    return d;
  };
  const touched = new Set<number>();
  for (let pass = 0; pass < 6; pass++) {
    let moved = 0;
    for (let t = 0; t < topo.nf; t++) {
      const own = L[t];
      if (byId.get(own)?.kind === "thread") continue;
      let border = false;
      for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) if (L[topo.nbrList[k]] !== own) { border = true; break; }
      if (!border) continue;
      const cur = score(t, byId.get(own));
      let best = cur, bestR = own;
      for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) {
        const o = L[topo.nbrList[k]];
        if (o === own || o === bestR) continue;
        const s = score(t, byId.get(o));
        if (s <= tol && s < best - Math.max(1e-9, tol * 1e-3)) { best = s; bestR = o; }
      }
      if (bestR !== own) { L[t] = bestR; touched.add(own); touched.add(bestR); moved++; }
    }
    if (!moved) break;
  }
  return touched.size ? regrouped(topo, regions, L, touched, tol, maxAngle) : regions;
}
/** the regions as the labels have them now: what's in pieces split, and what changed fitted again */
function regrouped(topo: Topo, regions: Region[], L: Int32Array, touched: Set<number>, tol: number, maxAngle: number): Region[] {
  const members = new Map<number, number[]>();
  for (let t = 0; t < topo.nf; t++) { const l = members.get(L[t]); if (l) l.push(t); else members.set(L[t], [t]); }
  const out: Region[] = [];
  let nextId = Math.max(...regions.map((r) => r.id)) + 1;
  for (const r of regions) {
    const tris = members.get(r.id);
    if (!tris || !tris.length) continue;
    if (!touched.has(r.id)) { out.push(r); continue; }
    // split pieces that are no longer connected
    const comps = triComponents(topo, tris).sort((a, b) => b.length - a.length);
    for (let i = 0; i < comps.length; i++) {
      const c = comps[i];
      const d = topo.regionData(c);
      let m: Model | null = r.model;
      if (m && m.type !== "thread") {
        const m2 = fit.refine(m, d.V), cap = Math.max(fit.centroidCap(tol), 2 * bendOf(topo, r)), holds = (x: Model | null) => !!x && fit.check(x, d.V, d.C, d.N, tol, maxAngle, squarelyOn(x, d.V, tol) ? cap : undefined);
        if (holds(m2)) m = fit.clean(m2);
        else if (!holds(m)) m = isSpindle(m) ? fit.allowSpindle(() => fit.bestFit(d.V, d.C, d.N, tol, maxAngle)) : fit.bestFit(d.V, d.C, d.N, tol, maxAngle);
      } else if (!m && c.length >= 6) m = fit.bestFit(d.V, d.C, d.N, tol, maxAngle);
      const reg: Region = { id: i === 0 ? r.id : nextId++, tris: c, model: m, kind: m ? m.type : "freeform", groups: i === 0 ? r.groups : 1 };
      if (r.kind === "freeform" && i > 0 && m === null) reg.groups = 1;
      out.push(reg);
    }
  }
  return out;
}

/**
 * What lies on a round face and is still apart from it: each triangle beside it, one after another, with all three corners on its surface as near as
 * makes no odds, its middle at most twice as far off as the face's own facets bend through, and facing about its way. (Triangles that run askew, as they do
 * round a hole in a rod's side, look like a bit of some other cylinder, or of nothing, by themselves.) A flat cut on a rod has its corners on the
 * rod too, and its middle a good deal further off. What another round face of some size holds as well is left to it, and so is a flat face's that has
 * corners elsewhere (where it runs on into a ring, three corners in a row of the circle they share are on both).
 */
function claimOwn(topo: Topo, regions: Region[], tol: number, maxAngle: number): Region[] {
  const L = triLabels(topo, regions), byId = new Map(regions.map((r) => [r.id, r])), touched = new Set<number>(), F = topo.F, V = topo.V, ca = Math.cos(maxAngle);
  const big = (r: Region | undefined) => !!r && !!r.model && isCurved(r.kind) && r.tris.length >= 12, on = (m: Model, t: number) => { for (let k = 0; k < 3; k++) { const v = 3 * F[3 * t + k]; if (Math.abs(fit.distance1(m, V[v], V[v + 1], V[v + 2])) > tol / 8) return false; } return true; };
  for (const host of regions.filter(big).sort((a, b) => topo.area(b.tris) - topo.area(a.tris))) {
    const m = host.model!, cap = Math.max(fit.centroidCap(tol), 2 * bendOf(topo, host)), todo = host.tris.filter((t) => L[t] === host.id);
    const took: [number, number][] = [], elsewhere = new Map<Region, boolean>();
    const itsOwn = (r: Region) => { let e = elsewhere.get(r); if (e === undefined) elsewhere.set(r, (e = r.kind === "plane" && !r.tris.every((t) => on(m, t)))); return e; };
    while (todo.length) {
      const t = todo.pop()!;
      for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) {
        const u = topo.nbrList[k], own = byId.get(L[u]); if (!own || own === host || own.kind === "thread" || !on(m, u) || (big(own) && on(own.model!, u)) || itsOwn(own)) continue;
        const c = [topo.TC[3 * u], topo.TC[3 * u + 1], topo.TC[3 * u + 2]], n = fit.normalAt(m, c); if (Math.abs(n[0] * topo.TN[3 * u] + n[1] * topo.TN[3 * u + 1] + n[2] * topo.TN[3 * u + 2]) < ca || Math.abs(fit.distance1(m, c[0], c[1], c[2])) > cap) continue;
        took.push([u, L[u]]); L[u] = host.id; todo.push(u);
      }
    }
    if (!took.length) continue;
    // (never at the cost of the face itself)
    const d = topo.regionData(host.tris.concat(took.map(([u]) => u))), wide = squarelyOn(m, d.V, tol) ? cap : undefined;
    if (!fit.check(m, d.V, d.C, d.N, tol, maxAngle, wide) && !fit.check(fit.refine(m, d.V), d.V, d.C, d.N, tol, maxAngle, wide)) { for (const [u, l] of took) L[u] = l; continue; }
    touched.add(host.id); for (const [, l] of took) touched.add(l);
  }
  return touched.size ? regrouped(topo, regions, L, touched, tol, maxAngle) : regions;
}

/**
 * A facet or two in the middle of a round face, standing on edge there (a mesher closes a crack with one, where a side has a corner that the side
 * against it hasn't): which way it looks says nothing, but its corners are all on the face and there's nothing else round it. Part of the face.
 */
function claimLone(topo: Topo, regions: Region[], tol: number): Region[] {
  const L = triLabels(topo, regions), byId = new Map(regions.map((r) => [r.id, r])), gone = new Set<number>();
  for (const r of regions) {
    if (r.tris.length > 2 || r.kind === "thread") continue;
    let host = -1, alone = true;
    for (const t of r.tris) for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) { const o = L[topo.nbrList[k]]; if (o === r.id) continue; if (host < 0) host = o; else if (o !== host) alone = false; }
    const h = byId.get(host); if (!alone || !h?.model || !isCurved(h.kind) || h.tris.length < 12 || !squarelyOn(h.model, topo.pts(topo.verts(r.tris)), tol)) continue;
    const cap = Math.max(fit.centroidCap(tol), 2 * bendOf(topo, h)), C = topo.TC;
    if (!r.tris.every((t) => Math.abs(fit.distance1(h.model!, C[3 * t], C[3 * t + 1], C[3 * t + 2])) <= cap)) continue;
    h.tris = h.tris.concat(r.tris); gone.add(r.id);
  }
  return gone.size ? regions.filter((r) => !gone.has(r.id)) : regions;
}

function triComponents(topo: Topo, tris: number[]): number[][] {
  const set = new Set(tris), seen = new Set<number>(), out: number[][] = [];
  for (const t of tris) {
    if (seen.has(t)) continue;
    const stack = [t], comp: number[] = []; seen.add(t);
    while (stack.length) {
      const x = stack.pop()!; comp.push(x);
      for (let k = topo.nbrStart[x]; k < topo.nbrStart[x + 1]; k++) { const y = topo.nbrList[k]; if (set.has(y) && !seen.has(y)) { seen.add(y); stack.push(y); } }
    }
    out.push(comp);
  }
  return out;
}

// ------------------------------------------------------------------ threads
export const ISO_THREADS: [number, number][] = [[1.6, 0.35], [2, 0.4], [2.5, 0.45], [3, 0.5], [3.5, 0.6], [4, 0.7], [5, 0.8], [6, 1], [8, 1.25], [10, 1.5],
  [12, 1.75], [14, 2], [16, 2], [18, 2.5], [20, 2.5], [24, 3]];

/** do these facets go round and round, as a thread's do, none much longer than its pitch along its axis? (Three rounded edges that meet at a
 *  block's corner, seen down the corner, pass for a screw 54 mm across by their few corners alone; their facets are as long as the block. Until
 *  v0.28 that one came in 3.5% too heavy, its rounds a thread) */
export function windsRound(topo: Topo, tris: number[], axis: V3, pitch: number): boolean {
  let long = 0, all = 0; const F = topo.F, V = topo.V;
  for (const t of tris) {
    let lo = Infinity, hi = -Infinity; for (let k = 0; k < 3; k++) { const v = 3 * F[3 * t + k], z = V[v] * axis[0] + V[v + 1] * axis[1] + V[v + 2] * axis[2]; lo = Math.min(lo, z); hi = Math.max(hi, z); }
    all += topo.TA[t]; if (hi - lo > 1.5 * pitch) long += topo.TA[t];
  }
  return long < 0.1 * all;
}
/** a thread model if the triangles look like a helical thread */
export function threadParams(topo: Topo, tris: number[], tol: number): ThreadModel | null {
  const vids = topo.verts(tris);
  if (vids.length < 60) return null;
  const P = topo.pts(vids);
  const N = new Float64Array(tris.length * 3);
  tris.forEach((t, i) => { N[3 * i] = topo.TN[3 * t]; N[3 * i + 1] = topo.TN[3 * t + 1]; N[3 * i + 2] = topo.TN[3 * t + 2]; });
  const S = scatter(N).map((x) => x / tris.length);
  const { w, V: E } = eigh3(S);
  // surfaces of revolution: two (radial) eigenvalues are equal, the axial one stands apart
  const gaps = [0, 1, 2].map((i) => Math.min(...[0, 1, 2].filter((j) => j !== i).map((j) => Math.abs(w[i] - w[j]))));
  const i = gaps.indexOf(Math.max(...gaps));
  if (gaps[i] < 3 * Math.min(...gaps)) return null;
  let a = E[i];
  const [u, v] = perpBasis(a);
  const n = vids.length, X = new Float64Array(2 * n);
  for (let k = 0; k < n; k++) { const p = [P[3 * k], P[3 * k + 1], P[3 * k + 2]]; X[2 * k] = dot(p, u); X[2 * k + 1] = dot(p, v); }
  const cf = fitCircle2d(X); if (!cf) return null;
  let origin: V3 = addScaled([u[0] * cf.c[0], u[1] * cf.c[0], u[2] * cf.c[0]], v, cf.c[1]);
  const z = new Float64Array(n), R = new Float64Array(n), theta = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const rel = sub([P[3 * k], P[3 * k + 1], P[3 * k + 2]], origin);
    z[k] = dot(rel, a);
    const rr = addScaled(rel, a, -z[k]);
    R[k] = hyp(rr[0], rr[1], rr[2]);
    theta[k] = Math.atan2(dot(rel, v), dot(rel, u));
  }
  const rmin = percentile(R, 2), rmax = percentile(R, 98);
  const band = rmax - rmin;
  let zmin = Infinity, zmax = -Infinity; for (const x of z) { if (x < zmin) zmin = x; if (x > zmax) zmax = x; }
  const L = zmax - zmin;
  if (band < 4 * tol || band > 0.4 * rmax || L < 2 * band) return null;
  let Rmean = 0; for (const x of R) Rmean += x; Rmean /= n;
  let Rvar = 0; for (const x of R) Rvar += (x - Rmean) ** 2; const Rstd = Math.sqrt(Rvar / n);
  // pitch search: for the right pitch and hand, R is a function of phase
  let best: [number, number, number] | null = null;
  const pLo = band * 0.9, pHi = Math.min(band * 3.5, L / 2);
  const cnt = new Float64Array(24), s1 = new Float64Array(24), s2 = new Float64Array(24);
  for (let s = 0; s < 220; s++) {
    const p = pLo + ((pHi - pLo) * s) / 219;
    for (const hand of [1, -1]) {
      cnt.fill(0); s1.fill(0); s2.fill(0);
      for (let k = 0; k < n; k++) {
        let ph = (z[k] - (hand * p * theta[k]) / (2 * Math.PI)) % p; if (ph < 0) ph += p;
        const b = Math.min(Math.floor((ph / p) * 24), 23);
        cnt[b]++; s1[b] += R[k]; s2[b] += R[k] * R[k];
      }
      let empty = 0; for (const c of cnt) if (!c) empty++;
      if (empty > 6) continue;
      let vs = 0, nz = 0;
      for (let b = 0; b < 24; b++) if (cnt[b]) { vs += Math.max(s2[b] / cnt[b] - (s1[b] / cnt[b]) ** 2, 0); nz++; }
      const score = Math.sqrt(vs / nz) / (Rstd + 1e-12);
      if (!best || score < best[0]) best = [score, p, hand];
    }
  }
  if (!best || best[0] > 0.3) return null;
  const [, pitch, hand] = best;
  if (!windsRound(topo, tris, a, pitch)) return null;
  // internal threads: normals point toward the axis
  let inward = 0;
  for (const t of tris) {
    const c = [topo.TC[3 * t], topo.TC[3 * t + 1], topo.TC[3 * t + 2]];
    const rel = sub(c, origin); const rad = unit(addScaled(rel, a, -dot(rel, a)));
    inward += rad[0] * topo.TN[3 * t] + rad[1] * topo.TN[3 * t + 1] + rad[2] * topo.TN[3 * t + 2];
  }
  const internal = inward / tris.length < 0;
  const major = 2 * rmax, minor = 2 * rmin;
  let des: string | null = null;
  for (const [d, pp] of ISO_THREADS) if (Math.abs(d - major) < Math.max(0.12 * d, 0.25) && Math.abs(pp - pitch) < 0.12 * pp + 0.02) { des = `M${d}x${pp}`; break; }
  origin = addScaled(origin, a, zmin);
  a = fit.clean({ type: "plane", origin: [0, 0, 0], normal: a }).normal as V3;
  return { type: "thread", origin, axis: a, major, minor, pitch, length: L, internal, rightHand: hand === 1, designation: des, radius: internal ? rmin : rmax };
}

/** small bits where a thread runs out (its ends taper away) belong to the thread: anything small lying in its band */
function absorbIntoThreads(topo: Topo, regions: Region[]): Region[] {
  const threads = regions.filter((r) => r.model?.type === "thread");
  if (!threads.length) return regions;
  for (let pass = 0; pass < 20; pass++) {
    const L = triLabels(topo, regions);
    const adj = regionAdjacency(topo, L);
    const byId = new Map(regions.map((r) => [r.id, r]));
    const gone = new Set<number>();
    for (const th of threads) {
      const m = th.model as ThreadModel;
      const band = (m.major - m.minor) / 2;
      const lo = m.minor / 2 - 0.15 * band, hi = m.major / 2 + 0.15 * band;
      for (const n of (adj.get(th.id) ?? new Map()).keys()) {
        const r = byId.get(n);
        const many = !!r && r.tris.length > Math.max(60, 0.02 * th.tris.length);
        // (a bevel at its mouth that its grooves are wider than, so that they come out on the end face beside it: there's no round edge left between the
        // two, and the mouth is the thread's)
        const mouth = !!r && r.model?.type === "cone" && [...(adj.get(n)?.keys() ?? [])].some((q) => { const p = byId.get(q)?.model; return p?.type === "plane" && Math.abs(dot(p.normal, m.axis)) > 0.999 && !!adj.get(q)?.has(th.id); });
        if (!r || gone.has(n) || r.kind === "thread" || (many && r.model?.type !== "cylinder" && !mouth)) continue;
        // a real face beside the thread (the chamfer it starts at, the shoulder it ends at) is round its axis or
        // square to it; the bits where the thread runs out are neither
        const rm = r.model as any;
        if (rm && rm.type === "plane" && Math.abs(dot(rm.normal, m.axis)) > 0.999) continue;
        if (rm && (rm.type === "cylinder" || rm.type === "cone") && Math.abs(dot(rm.axis, m.axis)) > 0.999) {
          const o = rm.type === "cone" ? rm.apex : rm.origin, d = sub(o, m.origin);
          // (a sliver of the thread's own crest, or a short relief groove where it ends, is part of the thread)
          let hlo = Infinity, hhi = -Infinity;
          for (const v of topo.verts(r.tris)) { const z = dot(sub(topo.vertex(v), m.origin), m.axis); hlo = Math.min(hlo, z); hhi = Math.max(hhi, z); }
          // (or of the flat at the bottom of its grooves: a strip that winds the length of it)
          const crest = m.internal ? m.minor / 2 : m.major / 2, root = m.internal ? m.major / 2 : m.minor / 2;
          const ownCrest = rm.type === "cylinder" && (Math.abs(rm.radius - crest) < 0.02 * crest || (Math.abs(rm.radius - root) < 0.02 * root && topo.area(r.tris) < 0.5 * 2 * Math.PI * root * (hhi - hlo)));
          const relief = rm.type === "cylinder" && hhi - hlo < m.pitch;
          if (many && !ownCrest && !mouth) continue;
          if (hyp(...addScaled(d, m.axis, -dot(d, m.axis))) < 0.01 * m.major && !ownCrest && !relief && !mouth) continue;
        }
        else if (many) continue;
        const ok = topo.verts(r.tris).every((v) => {
          const d = sub(topo.vertex(v), m.origin), z = dot(d, m.axis);
          const rr = hyp(...addScaled(d, m.axis, -z));
          return rr >= lo && rr <= hi && z >= -m.pitch && z <= m.length + m.pitch;
        });
        if (!ok) continue;
        th.tris = th.tris.concat(r.tris); gone.add(n);
      }
    }
    if (!gone.size) break;
    regions = regions.filter((r) => !gone.has(r.id));
  }
  return regions;
}

function detectThreads(topo: Topo, regions: Region[], tol: number): Region[] {
  const L = triLabels(topo, regions);
  const adj = regionAdjacency(topo, L);
  const bodyArea = new Float64Array(topo.nBodies);
  for (let t = 0; t < topo.nf; t++) bodyArea[topo.body[t]] += topo.TA[t];
  const byId = new Map(regions.map((r) => [r.id, r]));
  const small = new Set<number>();
  for (const r of regions) {
    if (r.kind === "thread" || r.kind === "sphere") continue;
    const a = topo.area(r.tris);
    if (r.kind === "freeform" || a < 0.03 * bodyArea[topo.body[r.tris[0]]]) small.add(r.id);
  }
  const seen = new Set<number>(), used = new Set<number>(), threads: Region[] = [];
  for (const s of small) {
    if (seen.has(s)) continue;
    const stack = [s], comp: number[] = []; seen.add(s);
    while (stack.length) {
      const x = stack.pop()!; comp.push(x);
      for (const n of (adj.get(x) ?? new Map()).keys()) if (small.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); }
    }
    if (comp.length < 4 && !comp.some((c) => byId.get(c)!.kind === "freeform")) continue;
    const tris = comp.flatMap((c) => byId.get(c)!.tris);
    const m = threadParams(topo, tris, tol);
    if (m) { threads.push({ id: -1, tris, model: m, kind: "thread", groups: comp.length }); comp.forEach((c) => used.add(c)); }
  }
  if (!threads.length) return regions;
  return [...regions.filter((r) => !used.has(r.id)), ...threads];
}

/**
 * Regions narrower than the tolerance (a fan of needle-thin facets where a mesher closed in on a ball's pole — SMLib's
 * own exports leave hundreds of them at a rounded box's corners) aren't faces: each goes to the neighbour it shares the
 * most edge with, which already explains everything there is of it to the tolerance. Left alone, their made-up
 * surfaces stand between the rounds round them and the corner they meet at.
 */
function absorbSlivers(topo: Topo, regions: Region[], tol: number): Region[] {
  const thin = (r: Region) => {
    if (r.kind === "thread") return false;
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of topo.verts(r.tris)) { const p = topo.vertex(v); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } }
    const ext = hyp(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    return topo.area(r.tris) < tol * ext;
  };
  // …and specks: a little fan of needle-thin facets (its facets' normals point anywhere, so no surface "fits" it the
  // usual way) whose corners all lie on a much bigger neighbour's surface
  const area = new Map(regions.map((r) => [r.id, topo.area(r.tris)]));
  const L0 = triLabels(topo, regions);
  const byId0 = new Map(regions.map((r) => [r.id, r]));
  const allow = Math.max(10 * tol, 0.05);
  // (its corners alone don't say it lies there: every corner of the wall of a hole through a rod's side is on the rod, and the wall isn't)
  const between = (h: Region, r: Region) => { const cap = Math.max(allow, bendOf(topo, h)), C = topo.TC; return r.tris.every((t) => Math.abs(fit.distance1(h.model!, C[3 * t], C[3 * t + 1], C[3 * t + 2])) <= cap); };
  const speck = (r: Region) => {
    if (r.kind === "thread" || r.tris.length < 2) return false;
    const a = area.get(r.id)!;
    const V = topo.pts(topo.verts(r.tris));
    const seen = new Set<number>();
    for (const t of r.tris) for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) {
      const o = L0[topo.nbrList[k]];
      if (o === r.id || seen.has(o)) continue;
      seen.add(o);
      const h = byId0.get(o);
      if (h?.model && h.kind !== "thread" && area.get(o)! > 100 * a && fit.maxDist(h.model, V) <= tol && between(h, r)) return true;
    }
    return false;
  };
  // (a lone facet counts when it's thin: a needle the mesher left where two faces meet has no surface of its own)
  const slivers = regions.filter((r) => (r.tris.length >= 2 && (thin(r) || speck(r))) || (r.tris.length === 1 && r.kind !== "thread" && thin(r)));
  if (!slivers.length) return regions;
  const L = triLabels(topo, regions);
  const byId = new Map(regions.map((r) => [r.id, r]));
  const gone = new Set<number>();
  // (smallest first, into neighbours that aren't slivers themselves)
  const sl = new Set(slivers.map((r) => r.id));
  // (a sliver goes to a neighbour whose surface its corners lie on — within what the solid's builder lets a corner move
  // to meet its surfaces — and of those the one it lies on best, then the one it shares most with. One that no
  // neighbour explains is a little face of its own: a strip of floor between a round's end, a wall and a chamfer)
  for (const r of slivers.sort((a, b) => topo.area(a.tris) - topo.area(b.tris))) {
    const share = new Map<number, number>();
    for (const t of r.tris) for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) { const o = L[topo.nbrList[k]]; if (o !== r.id && !sl.has(o)) share.set(o, (share.get(o) ?? 0) + 1); }
    const V = topo.pts(topo.verts(r.tris));
    let host = -1, best = 0, bd = Infinity;
    for (const [o, n] of share) {
      const h = byId.get(o);
      if (!h?.model || h.kind === "thread") continue;
      const d = fit.maxDist(h.model, V);
      if (d > allow || !between(h, r)) continue;
      // (lying on it within the tolerance is as good as lying on it exactly: then the most shared)
      const dq = Math.max(d, tol);
      if (dq < bd || (dq === bd && n > best)) { bd = dq; best = n; host = o; }
    }
    if (host < 0) {
      if (r.model && fit.maxDist(r.model, V) <= tol) continue;
      const d = topo.regionData(r.tris);
      const m = fit.bestFit(d.V, d.C, d.N, tol, Math.PI / 6, ["plane"]);
      if (m) { r.model = m; r.kind = m.type; }
      continue;
    }
    const h = byId.get(host)!;
    h.tris = h.tris.concat(r.tris);
    for (const t of r.tris) L[t] = host;
    gone.add(r.id);
  }
  return gone.size ? regions.filter((r) => !gone.has(r.id)) : regions;
}

/**
 * Rounds cut so coarsely they're a facet or two across (a small round on a gentle edge — the top of a rib meeting a
 * wall) grow as strips no surface pins down: a "cylinder" of radius 150, a plane, freeform scraps. Between two flat
 * faces meeting at an edge the round is known from the faces themselves: the cylinder tangent to both through the
 * strip's edges. A strip of narrow regions lying between two big flat faces, every corner of it on that cylinder,
 * becomes one region on it — however few facets it has.
 */
export function stripFillets(topo: Topo, regions: Region[], tol: number, maxAngle: number): Region[] {
  const L = triLabels(topo, regions);
  const byId = new Map(regions.map((r) => [r.id, r]));
  const area = new Map(regions.map((r) => [r.id, topo.area(r.tris)]));
  let total = 0; for (const a of area.values()) total += a;
  const extOf = (r: Region) => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of topo.verts(r.tris)) { const p = topo.vertex(v); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } }
    return hyp(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  };
  const ext = new Map(regions.map((r) => [r.id, extOf(r)]));
  // (a narrow region: much longer than wide, and small beside the part)
  const narrow = (r: Region) => r.kind !== "thread" && area.get(r.id)! < 0.02 * total && area.get(r.id)! / Math.max(ext.get(r.id)!, 1e-9) < 0.15 * ext.get(r.id)!;
  const bigPlane = (r: Region) => r.model?.type === "plane" && !narrow(r) && area.get(r.id)! > 0.002 * total;
  // the boundary between each region pair: its corner points
  const rail = new Map<string, Set<number>>();
  const nb = new Map<number, Map<number, number>>();
  for (let i = 0; i < topo.adjA.length; i++) {
    const a = L[topo.adjA[i]], b = L[topo.adjB[i]];
    if (a === b) continue;
    for (const [x, y] of [[a, b], [b, a]]) {
      const k = `${x},${y}`; let s = rail.get(k); if (!s) rail.set(k, (s = new Set())); s.add(topo.adjE0[i]); s.add(topo.adjE1[i]);
      let m = nb.get(x); if (!m) nb.set(x, (m = new Map())); m.set(y, (m.get(y) ?? 0) + 1);
    }
  }
  const cand = new Set(regions.filter(narrow).map((r) => r.id));
  const merged: Region[] = [], gone = new Set<number>();
  // how far this mesh's facets sag off its round faces (their middles off the fitted surface): what its mesher allowed.
  // 0 when it has no round face to tell by
  let sagOf = -1;
  const meshSag = (): number => {
    if (sagOf >= 0) return sagOf;
    sagOf = 0;
    for (const r of regions) {
      const ty = r.model?.type;
      if (!(ty === "cylinder" || ty === "cone" || ty === "sphere" || ty === "torus") || r.tris.length < 8 || narrow(r)) continue;
      const d = topo.regionData(r.tris);
      const ds: number[] = [];
      for (let i = 0; i < r.tris.length; i++) ds.push(Math.abs(fit.distance1(r.model!, d.C[3 * i], d.C[3 * i + 1], d.C[3 * i + 2])));
      // (its typical facet, not a stray long one)
      ds.sort((a, b) => a - b);
      sagOf = Math.max(sagOf, ds[Math.floor(0.9 * (ds.length - 1))]);
    }
    return sagOf;
  };
  const outwardOf = (r: Region): V3 => { let n: V3 = [0, 0, 0]; for (const t of r.tris) n = addScaled(n, [topo.TN[3 * t], topo.TN[3 * t + 1], topo.TN[3 * t + 2]], topo.TA[t]); return unit(n); };
  const attempt = (comp: number[], A: Region, B: Region): { tris: number[]; model: Model } | { drop: number[] } | null => {
      const nA = outwardOf(A), nB = outwardOf(B);
      const pA = (A.model as any), pB = (B.model as any);
      const cosT = dot(nA, nB);
      // a real edge between them, not two faces facing the same or opposite ways
      if (!(cosT < Math.cos(4 * Math.PI / 180) && cosT > -Math.cos(4 * Math.PI / 180))) return null;
      const e = unit(cross(nA, nB));
      // a point on both planes (nearest the strip)
      const vs = new Set<number>(); for (const k of comp) for (const v of topo.verts(byId.get(k)!.tris)) vs.add(v);
      const cen = [...vs].reduce<V3>((acc, v) => add(acc, scale(topo.vertex(v), 1 / vs.size)), [0, 0, 0]);
      const dA = dot(sub(cen, pA.origin), pA.normal), dB = dot(sub(cen, pB.origin), pB.normal);
      // q = cen − α·nA' − β·nB' with nA' / nB' the planes' own normals: solve the 2×2 for α, β
      const nAp = pA.normal as V3, nBp = pB.normal as V3, c = dot(nAp, nBp), det = 1 - c * c;
      if (det < 1e-6) return null;
      const al = (dA - c * dB) / det, be = (dB - c * dA) / det;
      const q = sub(sub(cen, scale(nAp, al)), scale(nBp, be));
      // the strip's edges on each face: which way from the edge, and how far
      const railOf = (F: Region) => { const out: V3[] = []; for (const k of comp) for (const v of rail.get(`${k},${F.id}`) ?? []) { const d = sub(topo.vertex(v), q); out.push(sub(d, scale(e, dot(d, e)))); } return out; };
      const ra = railOf(A), rb = railOf(B);
      if (ra.length < 2 || rb.length < 2) return null;
      const uA = unit(ra.reduce<V3>((a, x) => add(a, x), [0, 0, 0])), uB = unit(rb.reduce<V3>((a, x) => add(a, x), [0, 0, 0]));
      const med = (x: number[]) => [...x].sort((a, b) => a - b)[x.length >> 1];
      const da = med(ra.map((x) => Math.hypot(...x))), db = med(rb.map((x) => Math.hypot(...x)));
      if (!(Math.abs(da - db) <= Math.max(4 * tol, 0.05 * Math.max(da, db)))) return null;
      // the faces' angle, and the round's centre on its bisector: r / sin(half the angle) out from the edge
      const ca = dot(uA, uB);
      if (!(ca > -0.999 && ca < 0.999)) return null;
      const half = Math.acos(ca) / 2, w = unit(add(uA, uB));
      const P = [...vs].map((v) => sub(topo.vertex(v), q));
      const err = (r: number) => {
        const o = scale(w, r / Math.sin(half));
        let worst = 0;
        for (const p of P) { const d = sub(p, o), perp = sub(d, scale(e, dot(d, e))); worst = Math.max(worst, Math.abs(Math.hypot(...perp) - r)); }
        return worst;
      };
      // its size: the radius the strip's corners agree on best (from where it starts back from the edge, to begin with)
      const r0 = ((da + db) / 2) * Math.tan(half);
      if (!(r0 > 2 * tol) || !Number.isFinite(r0)) return null;
      let lo = 0.5 * r0, hi = 2 * r0;
      const gr = (Math.sqrt(5) - 1) / 2;
      let x1 = hi - gr * (hi - lo), x2 = lo + gr * (hi - lo), f1 = err(x1), f2 = err(x2);
      for (let it = 0; it < 60 && hi - lo > 1e-6 * r0; it++) {
        if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - gr * (hi - lo); f1 = err(x1); }
        else { lo = x1; x1 = x2; f1 = f2; x2 = lo + gr * (hi - lo); f2 = err(x2); }
      }
      const r = (lo + hi) / 2;
      const axisPt = add(q, scale(w, r / Math.sin(half)));
      const m: Model = { type: "cylinder", origin: axisPt, axis: e, radius: r };
      // every corner of the strip on it, and its facets facing its way
      // (pieces that aren't on it — the end of a round where it meets a corner — are left out, and it's worked out again
      // without them)
      const off = comp.filter((k) => topo.verts(byId.get(k)!.tris).some((v) => { const p = topo.vertex(v); return Math.abs(fit.distance1(m, p[0], p[1], p[2])) > 2 * tol; }));
      if (off.length) return { drop: off };
      const tris = comp.flatMap((k) => byId.get(k)!.tris);
      const dd = topo.regionData(tris);
      // a round, or a chamfer? Flat facets across a corner are a round only if a mesher would have cut a round that
      // coarsely: the arc's sag over each facet no more than this mesh's rounds sag elsewhere (or a few tolerances). A
      // 0.4 mm chamfer between two walls is one flat facet "on" a 0.4 mm round at its edges and 0.12 mm off it in the
      // middle, in a file whose real rounds sag a thousandth — every Voron part's chamfers came in as rounds until v0.27
      { const dirs: V3[] = [];
        for (let i = 0; i < tris.length; i++) {
          const t = tris[i];
          const a = topo.vertex(topo.F[3 * t]), b = topo.vertex(topo.F[3 * t + 1]), cc = topo.vertex(topo.F[3 * t + 2]);
          const longest = Math.max(Math.hypot(...sub(a, b)), Math.hypot(...sub(b, cc)), Math.hypot(...sub(cc, a)));
          if (topo.TA[t] < 2 * tol * longest) continue;
          const n: V3 = [dd.N[3 * i], dd.N[3 * i + 1], dd.N[3 * i + 2]];
          if (!dirs.some((d) => dot(d, n) > 0.99985)) dirs.push(n);
        }
        const flats = Math.max(1, dirs.length), span = Math.PI - 2 * half;
        const sag = r * (1 - Math.cos(span / (2 * flats)));
        const allowed = Math.max(4 * tol, 2 * meshSag());
        if (sag > allowed && (flats === 1 || meshSag() > 0)) return null; }
      // (facets facing its way; their middles may sag off it as far as the mesher let them — the round is known from the
      // faces either side, not fitted to these few facets, so a long flat facet can't pass for it)
      // (needles — facets far thinner than the tolerance across — face anywhere and don't count)
      { const cm = Math.cos(maxAngle); let bad = false;
        for (let i = 0; i < tris.length; i++) {
          const t = tris[i];
          const a = topo.vertex(topo.F[3 * t]), b = topo.vertex(topo.F[3 * t + 1]), cc = topo.vertex(topo.F[3 * t + 2]);
          const longest = Math.max(Math.hypot(...sub(a, b)), Math.hypot(...sub(b, cc)), Math.hypot(...sub(cc, a)));
          if (topo.TA[t] < 2 * tol * longest) continue;
          const nm = fit.normalAt(m, [dd.C[3 * i], dd.C[3 * i + 1], dd.C[3 * i + 2]]);
          if (Math.abs(nm[0] * dd.N[3 * i] + nm[1] * dd.N[3 * i + 1] + nm[2] * dd.N[3 * i + 2]) < cm) { bad = true; break; }
        }
        if (bad) return null; }
      return { tris, model: fit.clean(m) };
    };
  // each pair of big flat faces meeting at a real edge, and the narrow regions lying close to both: the pieces of the
  // round between them, if there's one
  const planes = regions.filter(bigPlane);
  let size = 0; for (const e of ext.values()) size = Math.max(size, e);
  const W = Math.max(0.5, 0.05 * size);
  const vertsOf = new Map<number, number[]>(regions.map((r) => [r.id, topo.verts(r.tris)]));
  const within = (k: number, P: Region) => { const m = P.model as any; return vertsOf.get(k)!.every((v) => Math.abs(dot(sub(topo.vertex(v), m.origin), m.normal)) <= W); };
  for (let i = 0; i < planes.length; i++) for (let j = i + 1; j < planes.length; j++) {
    const A = planes[i], B = planes[j];
    const cosT = Math.abs(dot((A.model as any).normal, (B.model as any).normal));
    if (cosT > Math.cos(4 * Math.PI / 180)) continue;
    const near = [...cand].filter((k) => !gone.has(k) && within(k, A) && within(k, B));
    if (!near.length) continue;
    const inNear = new Set(near), done = new Set<number>();
    for (const s0 of near) {
      if (done.has(s0)) continue;
      let comp = [s0]; done.add(s0);
      for (let q = 0; q < comp.length; q++) for (const n of nb.get(comp[q])?.keys() ?? []) if (inNear.has(n) && !done.has(n)) { done.add(n); comp.push(n); }
      // (it has to reach both faces)
      const touches = (F: Region) => comp.some((k) => nb.get(k)?.has(F.id));
      if (!touches(A) || !touches(B)) continue;
      for (let tries = 0; tries < 3 && comp.length; tries++) {
        const r = attempt(comp, A, B);
        if ((globalThis as any).STRIPDBG) console.log("strip", A.id, B.id, comp.join(","), r ? ("drop" in r ? "drop " + r.drop.join(",") : "OK r=" + (r.model as any).radius) : "null");
        if (!r) break;
        if ("drop" in r) { const d = new Set(r.drop); comp = comp.filter((k) => !d.has(k)); if (!touches(A) || !touches(B)) break; continue; }
        comp.forEach((k) => gone.add(k));
        merged.push({ id: comp[0], tris: r.tris, model: r.model, kind: "cylinder", groups: comp.reduce((a, k) => a + byId.get(k)!.groups, 0) });
        break;
      }
    }
  }
  if (!merged.length) return regions;
  return [...regions.filter((r) => !gone.has(r.id)), ...merged];
}
