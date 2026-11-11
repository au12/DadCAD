// Mesh segmentation into analytic regions by model-driven region growing (ported from Unfacet's segment.py).
import * as fit from "./fit";
import type { Model, ThreadModel } from "./fit";
import { Heap, type V3, UF, addScaled, dot, eigh3, fitCircle2d, percentile, perpBasis, scatter, sub, unit, hyp } from "./la";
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
  constructor(public topo: Topo, public tol: number, public types: fit.Analytic[], public smooth: number, public maxAngle: number,
    public threads: boolean, public budget: number) {
    // coplanar groups
    const nf = topo.nf, uf = new UF(nf);
    for (let i = 0; i < topo.adjA.length; i++) if (topo.adjAngle[i] < COPLANAR) uf.union(topo.adjA[i], topo.adjB[i]);
    const byRoot = new Map<number, number[]>();
    for (let t = 0; t < nf; t++) { const r = uf.find(t); const l = byRoot.get(r); if (l) l.push(t); else byRoot.set(r, [t]); }
    for (const g of byRoot.values()) {
      if (g.length > 2) {
        const V = topo.pts(topo.verts(g));
        if (fit.maxDist(fit.fitPlane(V), V) > tol) { for (const t of g) this.groups.push([t]); continue; }
      }
      this.groups.push(g);
    }
    this.gid = new Int32Array(nf);
    this.groups.forEach((g, i) => { for (const t of g) this.gid[t] = i; });
    this.garea = Float64Array.from(this.groups.map((g) => topo.area(g)));
    // a CAD export has real flat faces (big coplanar groups); a sculpture or a scan has next to none
    { let all = 0, flat = 0; this.groups.forEach((g, i) => { all += this.garea[i]; if (g.length >= 3) flat += this.garea[i]; }); this.cadLike = all > 0 && flat / all > 0.15; }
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
      if (grp.length <= 2) v = true;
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
  trisOf(gs: number[]): number[] { const out: number[] = []; for (const g of gs) for (const t of this.groups[g]) out.push(t); return out; }
  fit(tris: number[], types: readonly fit.Analytic[] | null = null, minGroups = 99): Model | null {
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
    const nb = [...ctx.gadj[g0]].sort((x, y) => (ctx.gshare[g0].get(y[0]) ?? 0) - (ctx.gshare[g0].get(x[0]) ?? 0) || x[1] - y[1]);
    for (const [n, a] of nb) if (allowed.has(n) && !seen.has(n) && !taken.has(n) && a < ctx.smooth) { seen.add(n); order.push(n); }
  }
  let best: [number[], Model] = [order.slice(0, 1), fit.clean(fit.fitPlane(ctx.topo.pts(ctx.topo.verts(ctx.groups[seed]))))];
  if (!ctx.stripLike(seed)) return best;
  let k = 2;
  while (k <= order.length) {
    const m = ctx.fit(ctx.trisOf(order.slice(0, k)), null, k);
    if (!m) break;
    best = [order.slice(0, k), m];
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
    if (tinyRun > 80 || organic || now() - t0 > ctx.budget) {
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
    let tris = ctx.trisOf(rg);
    const bigPlane = !ctx.stripLike(seed) && model.type === "plane";
    let nfit = tris.length, fails = 0;
    const rejected = new Set<number>();
    const heap = new Heap();
    for (const g0 of rg) for (const [n, a] of ctx.gadj[g0]) if (a < ctx.smooth && gsSet.has(n) && !regionOf.has(n)) heap.push(a, n);
    for (let item = heap.pop(); item; item = heap.pop()) {
      const g = item[1];
      if (regionOf.has(g) || rejected.has(g)) continue;
      const gt = ctx.groups[g];
      const { V, C, N } = ctx.topo.regionData(gt);
      let ok = fit.check(model, V, C, N, ctx.tol, ctx.maxAngle);
      if (!ok && !(bigPlane && rg.length === 1) && fails < 10) {
        const tys = model.type !== "plane" ? curved : ctx.types;
        const m2 = ctx.fit(tris.concat(gt), tys, rg.length + 1);
        if (m2) {
          model = m2; ok = true; nfit = tris.length + gt.length;
          for (const r of rejected) if (!regionOf.has(r)) heap.push(0, r);
          rejected.clear();
        } else fails++;
      }
      if (!ok) { rejected.add(g); continue; }
      rg.push(g); regionOf.set(g, rid);
      tris = tris.concat(gt);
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

export interface SegmentOptions { /** regions found beforehand (threads): left as they are */ fixed?: Region[]; tol: number; smoothDeg?: number; normalDeg?: number; types?: fit.Analytic[]; threads?: boolean; budgetMs?: number; progress?: (f: number) => void }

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
    est.push((h * d) / 8);
  }
  if (est.length < 8) return 0.3;
  if ((globalThis as any).DBG) console.log("sag p50", percentile(est, 50), "p90", percentile(est, 90), "p98", percentile(est, 98));
  return percentile(est, 90);
}

export function segment(topo: Topo, o: SegmentOptions): Region[] {
  const fixedTris = new Uint8Array(topo.nf);
  for (const r of o.fixed ?? []) for (const t of r.tris) fixedTris[t] = 1;
  // curved models may only bend through flat facets as far as this mesh's own facets bend (already-found threads
  // left out: they're cut far finer than the rest)
  fit.setSagCap(Math.min(0.3, Math.max(3 * estimateSag(topo, o.smoothDeg ?? 40, o.fixed?.length ? fixedTris : undefined), 2 * o.tol)));
  if ((globalThis as any).DBG) console.log("cap", fit.centroidCap(o.tol));
  const types = (o.types ?? [...fit.ORDER]) as fit.Analytic[];
  const ctx = new Ctx(topo, o.tol, types, ((o.smoothDeg ?? 40) * Math.PI) / 180, ((o.normalDeg ?? 35) * Math.PI) / 180, o.threads !== false, o.budgetMs ?? 30000);
  const patches = smoothPatches(ctx).map((p) => p.filter((g) => !ctx.groups[g].some((t) => fixedTris[t]))).filter((p) => p.length).sort((a, b) => b.length - a.length);
  const T = (globalThis as any).DBG || (globalThis as any).SEGT ? (label: string) => { const t = now(); console.log("  t", label, (t - tl).toFixed(0)); tl = t; } : () => {};
  let tl = now();
  const found: [number[], Model | null, number][] = [];
  let done = 0;
  for (const patch of patches) {
    for (const [gs, model] of segmentPatch(ctx, patch)) {
      const tris = ctx.trisOf(gs);
      found.push([tris, model, gs.length]);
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
  regions = refineBoundaries(topo, regions, o.tol, ctx.maxAngle); T("refine2");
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
  if (!(globalThis as any).NOSTRIP) regions = joinRoundStrips(topo, regions, o.tol);
  if (!(globalThis as any).NOSTRIP) regions = absorbRoundStrips(topo, regions, o.tol);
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
        if (!fit.check(m, V, C, N, tol, maxAngle)) {
          m = r.model;
          if (!fit.check(m, V, C, N, tol, maxAngle)) {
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
    const eligible = (r: Region | undefined) => !!r && r.kind !== "plane" && r.kind !== "thread";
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
        if (!fit.check(m, f.V, f.C, f.N, tol, maxAngle)) {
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
    if (m.type !== "plane" && Math.abs(fit.distance1(m, c[0], c[1], c[2])) > fit.centroidCap(tol)) return Infinity;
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
  if (!touched.size) return regions;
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
        const m2 = fit.refine(m, d.V);
        if (fit.check(m2, d.V, d.C, d.N, tol, maxAngle)) m = fit.clean(m2);
        else if (!fit.check(m, d.V, d.C, d.N, tol, maxAngle)) m = isSpindle(m) ? fit.allowSpindle(() => fit.bestFit(d.V, d.C, d.N, tol, maxAngle)) : fit.bestFit(d.V, d.C, d.N, tol, maxAngle);
      } else if (!m && c.length >= 6) m = fit.bestFit(d.V, d.C, d.N, tol, maxAngle);
      const reg: Region = { id: i === 0 ? r.id : nextId++, tris: c, model: m, kind: m ? m.type : "freeform", groups: i === 0 ? r.groups : 1 };
      if (r.kind === "freeform" && i > 0 && m === null) reg.groups = 1;
      out.push(reg);
    }
  }
  return out;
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
        if (!r || gone.has(n) || r.kind === "thread" || r.tris.length > Math.max(60, 0.02 * th.tris.length)) continue;
        // a real face beside the thread (the chamfer it starts at, the shoulder it ends at) is round its axis or
        // square to it; the bits where the thread runs out are neither
        const rm = r.model as any;
        if (rm && rm.type === "plane" && Math.abs(dot(rm.normal, m.axis)) > 0.999) continue;
        if (rm && (rm.type === "cylinder" || rm.type === "cone") && Math.abs(dot(rm.axis, m.axis)) > 0.999) {
          const o = rm.type === "cone" ? rm.apex : rm.origin, d = sub(o, m.origin);
          // (a sliver of the thread's own crest, or a short relief groove where it ends, is part of the thread)
          let hlo = Infinity, hhi = -Infinity;
          for (const v of topo.verts(r.tris)) { const z = dot(sub(topo.vertex(v), m.origin), m.axis); hlo = Math.min(hlo, z); hhi = Math.max(hhi, z); }
          const crest = m.internal ? m.minor / 2 : m.major / 2;
          const ownCrest = rm.type === "cylinder" && Math.abs(rm.radius - crest) < 0.02 * crest;
          const relief = rm.type === "cylinder" && hhi - hlo < m.pitch;
          if (hyp(...addScaled(d, m.axis, -dot(d, m.axis))) < 0.01 * m.major && !ownCrest && !relief) continue;
        }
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
      if (h?.model && h.kind !== "thread" && area.get(o)! > 100 * a && fit.maxDist(h.model, V) <= tol) return true;
    }
    return false;
  };
  const slivers = regions.filter((r) => r.tris.length >= 2 && (thin(r) || speck(r)));
  if (!slivers.length) return regions;
  const L = triLabels(topo, regions);
  const byId = new Map(regions.map((r) => [r.id, r]));
  const gone = new Set<number>();
  // (smallest first, into neighbours that aren't slivers themselves)
  const sl = new Set(slivers.map((r) => r.id));
  for (const r of slivers.sort((a, b) => topo.area(a.tris) - topo.area(b.tris))) {
    const share = new Map<number, number>();
    for (const t of r.tris) for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) { const o = L[topo.nbrList[k]]; if (o !== r.id && !sl.has(o)) share.set(o, (share.get(o) ?? 0) + 1); }
    let host = -1, best = 0;
    for (const [o, n] of share) { const h = byId.get(o); if (h?.model && h.kind !== "thread" && n > best) { best = n; host = o; } }
    if (host < 0) continue;
    const h = byId.get(host)!;
    h.tris = h.tris.concat(r.tris);
    for (const t of r.tris) L[t] = host;
    gone.add(r.id);
  }
  return gone.size ? regions.filter((r) => !gone.has(r.id)) : regions;
}

/**
 * Facets of a small round that came out in faces of their own. SolidWorks cuts a long round into a few facets the length
 * of the part, and one facet strip is flat to the tolerance, so it can come back as a plane (tilted, a few tenths wide)
 * or a scrap between the round and the face it rounds onto, its needles reaching into the corner where the round meets
 * another. Each facet of a small region beside a round goes to the round when its corners lie on it (two to the
 * tolerance, the third within a sixth of its radius — the corner it reaches into), facet by facet along the strip, so a
 * scrap that's part round, part corner gives the round its part. Left alone, the strip stands between the round and the
 * face it rounds onto, and the corner scraps at its ends join up along it into a "corner" the part's length.
 */
function absorbRoundStrips(topo: Topo, regions: Region[], tol: number): Region[] {
  const area = new Map(regions.map((r) => [r.id, topo.area(r.tris)]));
  const radius = (h: Region | undefined) => h?.model?.type === "cylinder" ? h.model.radius : h?.model?.type === "torus" ? h.model.minor : null;
  const L = triLabels(topo, regions);
  const byId = new Map(regions.map((r) => [r.id, r]));
  // (small: a strip or a scrap, much smaller than the round it might belong to)
  const small = (r: Region) => r.kind !== "thread" && r.kind !== "sphere" && r.tris.length <= 40;
  const moved = new Map<number, number>();
  for (let pass = 0, changed = true; changed && pass < 50; pass++) {
    changed = false;
    for (const r of regions) {
      if (!small(r)) continue;
      for (const t of r.tris) {
        if (L[t] !== r.id) continue;
        const P = [0, 1, 2].map((k) => topo.vertex(topo.F[3 * t + k]));
        let best = -1, bestOn = 1;
        for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) {
          const o = L[topo.nbrList[k]], h = byId.get(o), R = radius(h);
          if (o === r.id || R == null || h!.kind === "thread" || area.get(o)! <= area.get(r.id)!) continue;
          let on = 0, ok = true;
          for (const p of P) { const d = Math.abs(fit.distanceP(h!.model!, p)); if (d <= 2 * tol) on++; else if (d > Math.max(3 * tol, R / 6)) ok = false; }
          if (ok && on > bestOn) { best = o; bestOn = on; }
        }
        if (best < 0) continue;
        L[t] = best; moved.set(t, best); changed = true;
      }
    }
  }
  if (!moved.size) return regions;
  for (const r of regions) r.tris = r.tris.filter((t) => L[t] === r.id);
  for (const [t, h] of moved) byId.get(h)!.tris.push(t);
  return regions.filter((r) => r.tris.length > 0);
}

/**
 * A round's facets: most of their corners on its surface to the tolerance, the rest (needles reaching into the corners
 * at its ends) within a sixth of its width, and every facet facing the way the surface does there, give or take half a
 * facet's turn
 */
function onRound(m: Model, d: { V: Float64Array; C: Float64Array; N: Float64Array }, width: number, tol: number, whole = true): boolean {
  if (m.type !== "cylinder") return false;
  const V = d.V, loose = Math.max(3 * tol, Math.min(m.radius, width) / 6);
  let on = 0;
  const n = V.length / 3;
  for (let i = 0; i < n; i++) {
    const e = Math.abs(fit.distance1(m, V[3 * i], V[3 * i + 1], V[3 * i + 2]));
    if (e <= 2 * tol) on++;
    else if (e > loose) return false;
  }
  if (on < 0.7 * n) return false;
  for (let i = 0; i < d.C.length / 3; i++) {
    const g = fit.normalAt(m, [d.C[3 * i], d.C[3 * i + 1], d.C[3 * i + 2]]);
    if (Math.abs(g[0] * d.N[3 * i] + g[1] * d.N[3 * i + 1] + g[2] * d.N[3 * i + 2]) < Math.cos((25 * Math.PI) / 180)) return false;
  }
  if (!whole) return true;
  // (on four lines along it at least: through three, any two flat strips fit some cylinder)
  const a = m.axis, lines: number[][] = [];
  for (let i = 0; i < n; i++) {
    const p = [V[3 * i] - m.origin[0], V[3 * i + 1] - m.origin[1], V[3 * i + 2] - m.origin[2]];
    const t = p[0] * a[0] + p[1] * a[1] + p[2] * a[2];
    const q = [p[0] - t * a[0], p[1] - t * a[1], p[2] - t * a[2]];
    if (Math.abs(hyp(q[0], q[1], q[2]) - m.radius) > 2 * tol) continue;
    if (!lines.some((l) => hyp(l[0] - q[0], l[1] - q[1], l[2] - q[2]) < 4 * tol)) lines.push(q);
  }
  if (lines.length < 4) return false;
  // …turning a good way round it (a third of a right angle), not a sliver of a big one that any flat strip fits
  let turn = 0;
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const [p, q] = [lines[i], lines[j]];
    turn = Math.max(turn, Math.acos(Math.max(-1, Math.min(1, (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) / (hyp(p[0], p[1], p[2]) * hyp(q[0], q[1], q[2]))))));
  }
  return turn >= Math.PI / 6;
}

/**
 * The cylinder through a set of long facet strips. Its axis runs along them (lined up with the part's x, y or z when
 * it's within a few degrees: a few needle facets don't pin a direction down better than that), and its circle is the
 * one through the most of their points across it — not a least-squares circle, which the needles' far ends, a little
 * off the round in the corners, pull out of shape.
 */
function stripCylinder(topo: Topo, tris: number[], tol: number): Model | null {
  // (along the facets' long edges)
  const a = [0, 0, 0];
  for (const t of tris) {
    const P = [0, 1, 2].map((k) => topo.vertex(topo.F[3 * t + k]));
    let e = [0, 0, 0], el = -1;
    for (let k = 0; k < 3; k++) { const d = [P[(k + 1) % 3][0] - P[k][0], P[(k + 1) % 3][1] - P[k][1], P[(k + 1) % 3][2] - P[k][2]]; const l = hyp(d[0], d[1], d[2]); if (l > el) { el = l; e = d; } }
    const s = e[0] * a[0] + e[1] * a[1] + e[2] * a[2] < 0 ? -1 : 1;
    for (let k = 0; k < 3; k++) a[k] += s * e[k];
  }
  let al = hyp(a[0], a[1], a[2]);
  if (al === 0) return null;
  for (let k = 0; k < 3; k++) a[k] /= al;
  for (let k = 0; k < 3; k++) if (Math.abs(a[k]) > Math.cos((3 * Math.PI) / 180)) { const s = Math.sign(a[k]); a[0] = a[1] = a[2] = 0; a[k] = s; }
  // (the points across it, each place once)
  const u = Math.abs(a[0]) < 0.9 ? [0, -a[2], a[1]] : [-a[2], 0, a[0]];
  al = hyp(u[0], u[1], u[2]); for (let k = 0; k < 3; k++) u[k] /= al;
  const w = [a[1] * u[2] - a[2] * u[1], a[2] * u[0] - a[0] * u[2], a[0] * u[1] - a[1] * u[0]];
  const X: number[][] = [];
  let h = 0;
  const vs = topo.verts(tris);
  for (const v of vs) {
    const p = topo.vertex(v);
    h += p[0] * a[0] + p[1] * a[1] + p[2] * a[2];
    const q = [p[0] * u[0] + p[1] * u[1] + p[2] * u[2], p[0] * w[0] + p[1] * w[1] + p[2] * w[2]];
    if (!X.some((x) => Math.abs(x[0] - q[0]) < tol / 4 && Math.abs(x[1] - q[1]) < tol / 4)) X.push(q);
  }
  h /= vs.length;
  if (X.length < 4 || X.length > 80) return null;
  let best: { c: number[]; r: number; n: number; e: number } | null = null;
  for (let i = 0; i < X.length; i++) for (let j = i + 1; j < X.length; j++) for (let k = j + 1; k < X.length; k++) {
    const [A, B, C] = [X[i], X[j], X[k]];
    const d = 2 * (A[0] * (B[1] - C[1]) + B[0] * (C[1] - A[1]) + C[0] * (A[1] - B[1]));
    if (Math.abs(d) < 1e-12) continue;
    const a2 = A[0] ** 2 + A[1] ** 2, b2 = B[0] ** 2 + B[1] ** 2, c2 = C[0] ** 2 + C[1] ** 2;
    const c = [(a2 * (B[1] - C[1]) + b2 * (C[1] - A[1]) + c2 * (A[1] - B[1])) / d, (a2 * (C[0] - B[0]) + b2 * (A[0] - C[0]) + c2 * (B[0] - A[0])) / d];
    const r = Math.hypot(A[0] - c[0], A[1] - c[1]);
    let n = 0, e = 0;
    for (const x of X) { const dd = Math.abs(Math.hypot(x[0] - c[0], x[1] - c[1]) - r); if (dd <= tol) { n++; e += dd; } }
    if (!best || n > best.n || (n === best.n && e < best.e)) best = { c, r, n, e };
  }
  if (!best) return null;
  const o: [number, number, number] = [0, 1, 2].map((k) => best!.c[0] * u[k] + best!.c[1] * w[k] + h * a[k]) as any;
  return { type: "cylinder", origin: o, axis: a as [number, number, number], radius: best.r };
}

/**
 * A long round cut into a handful of facet strips the length of the part (SolidWorks does this) can come back as no
 * round at all: each strip is flat to the tolerance, so it's a plane of its own, tilted a little more than the last,
 * with cones and scraps between. Long, narrow neighbours whose points together lie on one cylinder are joined into it.
 */
function joinRoundStrips(topo: Topo, regions: Region[], tol: number): Region[] {
  const info = new Map<number, { area: number; ext: number }>();
  for (const r of regions) {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of topo.verts(r.tris)) { const p = topo.vertex(v); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } }
    info.set(r.id, { area: topo.area(r.tris), ext: hyp(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) });
  }
  // (long and narrow: a strip, not a face)
  const strip = (r: Region) => r.kind !== "thread" && r.kind !== "sphere" && info.get(r.id)!.ext > 20 * tol && info.get(r.id)!.area < 0.05 * info.get(r.id)!.ext ** 2;
  const L = triLabels(topo, regions);
  const byId = new Map(regions.map((r) => [r.id, r]));
  const nbrs = (ids: Iterable<number>) => {
    const out = new Set<number>(), mine = new Set(ids);
    for (const id of mine) for (const t of byId.get(id)!.tris) for (let k = topo.nbrStart[t]; k < topo.nbrStart[t + 1]; k++) { const o = L[topo.nbrList[k]]; if (!mine.has(o)) out.add(o); }
    return out;
  };
  const taken = new Set<number>();
  const made: Region[] = [];
  for (const s of [...regions].filter(strip).sort((a, b) => info.get(b.id)!.area - info.get(a.id)!.area)) {
    if (taken.has(s.id)) continue;
    const group = [s.id];
    let model: Model | null = null;
    for (let grew = true; grew;) {
      grew = false;
      for (const o of nbrs(group)) {
        const r = byId.get(o)!;
        if (taken.has(o) || !strip(r)) continue;
        const d = topo.regionData(group.flatMap((g) => byId.get(g)!.tris).concat(r.tris));
        const m = stripCylinder(topo, group.flatMap((g) => byId.get(g)!.tris).concat(r.tris), tol);
        const all = [...group, o], area = all.reduce((x, g) => x + info.get(g)!.area, 0), ext = Math.max(...all.map((g) => info.get(g)!.ext));
        if ((globalThis as any).JDBG && d.V[0] > 149 && d.V[0] < 150.5 && d.V[2] > 154 && d.V[1] > 44 && d.V[1] < 76) console.error("try", group.join(","), o, r.kind, m?.type, (m as any)?.radius, m ? onRound(m, d, area / ext, tol, false) : "-", area / ext);
        if (!m || m.type !== "cylinder" || m.radius > ext || !onRound(m, d, area / ext, tol, false)) continue;
        group.push(o); model = m; grew = true;
        break;
      }
    }
    if (group.length < 2 || !model) continue;
    {
      const d = topo.regionData(group.flatMap((g) => byId.get(g)!.tris));
      const area = group.reduce((x, g) => x + info.get(g)!.area, 0), ext = Math.max(...group.map((g) => info.get(g)!.ext));
      if (!onRound(model, d, area / ext, tol)) continue;
    }
    for (const g of group) taken.add(g);
    if ((globalThis as any).JDBG) console.error("join", group.map((g) => `${g}:${byId.get(g)!.kind}`).join(","), "R", (model as any).radius);
    const tris = group.flatMap((g) => byId.get(g)!.tris);
    made.push({ id: -1, tris, model: fit.clean(model), kind: "cylinder", groups: group.reduce((n, g) => n + byId.get(g)!.groups, 0) });
  }
  if (!made.length) return regions;
  const out = regions.filter((r) => !taken.has(r.id)).concat(made);
  return renumber(out);
}
