// Rebuild a B-rep solid from a segmented mesh (ported from Unfacet's brep.py). Analytic regions become faces on true
// planes / cylinders / cones / spheres / tori, trimmed by edges on the intersection of neighbouring surfaces; freeform
// regions become smooth patches (a surface fitted to the region, held to its edges) or, failing that, flat facets
// sharing their edges, so every body closes into a solid. Each face is NURBS data (../kernel/geom/nurbs.ts); WASMLib
// makes the faces and stitches them into shells (facesToBody), and the shells into solids.
import { trueUp, type Beside, type Extent } from "./trueup";
import * as fit from "./fit";
import type { Model } from "./fit";
import { type V3, add, cross, dist, dot, fitCircle2d, perpBasis, scale, sub, unit } from "./la";
import {
  type Curve, type FaceSpec, type Frame, arc3, coneSurface, curveAt, fitSurface, frameOf, interpolate, lineCurve, planeSurface,
  reverse, room, seamAngle, sphereSurface, surfaceAt, torusSurface, tubeAngle, turnFrame, widestGap,
} from "../kernel/geom/nurbs";
import type { Shape } from "../kernel/geom";
import { piecesMeet } from "./deviation";
import { facesToBody, wasmlib, wasmlibModule } from "../kernel/geom/wasmlib";

export interface BuildInput {
  V: Float64Array; F: Int32Array;
  /** region per triangle */
  L: Int32Array;
  models: Map<number, Model | null>;
  /** mesh piece per triangle: pieces become shells */
  shellOf: Int32Array;
  /** which solid each piece belongs to (a cavity belongs to the solid around it) */
  solidOf: Int32Array;
  tol: number;
  /** extra room a region's corners may move (holes resized on purpose) */
  slack?: Map<number, number>;
  /** give up rather than rebuild more triangles than this as flat facets */
  maxFacets?: number;
  /** freeform regions as smooth patches (default) — else flat facets */
  patches?: boolean;
  /**
   * freeform regions whose edges are real curves (one per side, as the faces round them have) rather than a run of
   * mesh segments: a finely cut blend has hundreds of mesh edges round it but only three or four sides. A region
   * whose patch fails is taken out of this and built again the mesh-segment way
   */
  curveFree?: Set<number>;
  /** the part's size (mm), for how closely a patch must follow the mesh */
  scale?: number;
  /** how much smooth-patch fitting to do, in triangles fitted (counted, not timed: a phone gets the same patches as a
   *  desktop); past it, what's left comes back as facets */
  patchWork?: number;
  /** regions known not to make a face: facets from the start */
  discarded?: Iterable<number>;
  /** freeform regions that get no smooth patch (one was left open beside its neighbours): facets */
  noPatch?: Set<number>;
}
export interface BuildResult {
  /** the rebuilt body (WASMLib's) */
  shape: Shape | null;
  solids: number;
  /** pieces that wouldn't close into a solid (kept as shells) */
  open: number;
  /** regions rebuilt as flat facets because their face couldn't be made */
  discarded: Set<number>;
  valid: boolean;
  /** freeform regions that came back as one smooth patch each */
  patched: number;
  /** overlapping pieces were fused into one solid (the mesh's own volume counts their overlap twice) */
  fused?: boolean;
  /** how far apart edges were stitched (mm): the solid's STEP is read back at that */
  stitch?: number;
}

const ANALYTIC = new Set(["plane", "cylinder", "cone", "sphere", "torus", "thread"]);
const K21 = 0x200000;
/** an edge of the rebuilt solid: its curve, running from its first mesh vertex's corner to its last */
type Edge = { c: Curve };
/** a face, and the region it was made for (and what kind of face it is: analytic faces are checked by area) */
interface Made { spec: FaceSpec; region: number; kind: "analytic" | "patch" | "facet"; meshArea?: number; thread?: boolean; beside?: boolean }

export function build(inp: BuildInput, progress?: (f: number) => void): BuildResult {
  // (faces already known not to build — from an earlier build of the same part — are facets from the start)
  const discarded = new Set<number>(inp.discarded ?? []);
  let res: ReturnType<typeof buildOnce> | null = null;
  // freeform regions that aren't one simple patch (a band round a part, a plate with holes) are cut into pieces
  // that are, and the solid built again
  let L = inp.L;
  const models = new Map(inp.models);
  let nextLabel = Math.max(0, ...inp.models.keys()) + 1;
  // slivers (a region thinner than the tolerance, as a fine mesh leaves at a cone's tip) go to the neighbour they
  // run along: built as faces of their own they'd be next to nothing, and the solid wouldn't close round them
  L = mergeSlivers(inp.F, inp.V, L, inp.tol);
  // neighbouring freeform regions are one surface: start from the biggest pieces and cut them only where needed
  // (a freeform region known not to make a face stays by itself, as the mesh has it)
  const noPatch = new Set<number>([...(inp.noPatch ?? []), ...[...discarded].filter((r) => !models.get(r))]);
  if (inp.patches !== false) { L = mergeFreeform(inp.F, L, models, noPatch); }
  const cache = new Map<string, any>();
  // smooth patches get a budget of work; past it, what's left comes back as facets
  (cache as any).left = inp.patchWork ?? 400_000;
  let splits = 0, mends = 0;
  const curveFree = new Set<number>();
  if (inp.patches !== false) {
    const n = new Map<number, number>();
    for (let t = 0; t < L.length; t++) if (!models.get(L[t]) && !noPatch.has(L[t])) n.set(L[t], (n.get(L[t]) ?? 0) + 1);
    for (const [r, k] of n) if (k >= 12) curveFree.add(r);
  }
  for (let attempt = 0; attempt < 14; attempt++) {
    const tA = Date.now();
    res = buildOnce({ ...inp, L, models, curveFree, noPatch }, discarded, cache, splits < 7);
    if ((globalThis as any).BREPDBG) console.log("  brep: attempt", attempt, Date.now() - tA, "ms; failed", res.failed.size, "split", res.split.length, "curveFailed", res.curveFailed.length, "patched", res.patched, "facets", res.facets);
    if ((res as any).tooMany) return { shape: null, solids: 0, open: 0, discarded, valid: false, patched: 0 };
    const fresh = [...res.failed].filter((r) => !discarded.has(r));
    if (res.curveFailed.length) {
      // its patch didn't take with curved sides: those regions go back to mesh-segment sides (and facets, or pieces)
      // — and the faces that failed this time are facets next time too (no need to find that out again)
      for (const r of res.curveFailed) curveFree.delete(r);
      for (const r of fresh) discarded.add(r);
      if (((globalThis as any).DBG || (globalThis as any).BREPDBG)) console.log("  brep: curved-side patches failed", res.curveFailed.join(" "));
      continue;
    }
    if (((globalThis as any).DBG || (globalThis as any).BREPDBG) && fresh.length) console.log("  brep: faces failed", fresh.map((r) => `${r}:${inp.models.get(r)?.type}`).join(" "));
    if (fresh.length) {
      for (const r of fresh) discarded.add(r);
      if (inp.maxFacets !== undefined) {
        let n = 0; for (let t = 0; t < L.length; t++) if (!models.get(L[t]) || discarded.has(L[t])) n++;
        if (n > inp.maxFacets && inp.patches === false) return { shape: null, solids: 0, open: 0, discarded, valid: false, patched: 0 };
      }
      progress?.(Math.min(0.9, 0.2 * (attempt + 1)));
      continue;
    }
    if (res.split.length && splits < 7) {
      splits++;
      L = Int32Array.from(L);
      for (const r of res.split) nextLabel = splitRegion(inp.F, L, r, nextLabel, models, inp.V);
      progress?.(Math.min(0.9, 0.2 * (attempt + 1)));
      continue;
    }
    // every face made, and the part still open: the faces either side of the gaps as the mesh has them
    if (res.openAt?.length && mends < MENDS) {
      const facets = (r: number) => (models.get(r) ? discarded.has(r) : noPatch.has(r) || inp.patches === false);
      const beside = besideGaps(inp.F, inp.V, L, res.openAt, (r) => models.get(r)?.type === "plane", facets);
      const count = new Map<number, number>(); for (let t = 0; t < L.length; t++) count.set(L[t], (count.get(L[t]) ?? 0) + 1);
      if ((globalThis as any).BREPDBG) console.log("  brep: open at", res.openAt.length, "points: facets for", beside.map((r) => `${r}:${models.get(r)?.type ?? "patch"}(${count.get(r)})`).join(" "));
      if (beside.length && (inp.maxFacets === undefined || res.facets + beside.reduce((n, r) => n + (count.get(r) ?? 0), 0) <= inp.maxFacets)) {
        mends++;
        for (const r of beside) (models.get(r) ? discarded : noPatch).add(r);
        res.shape?.delete();
        progress?.(Math.min(0.9, 0.2 * (attempt + 1)));
        continue;
      }
    }
    break;
  }
  // smooth patches that won't close into a solid with the faces round them (a freeform area cut into dozens of
  // patches, one seam that doesn't quite meet): the freeform built again as facets, which share the mesh's own edges
  const freeTris = (() => { let n = 0; for (let t = 0; t < L.length; t++) if (!models.get(L[t]) || discarded.has(L[t])) n++; return n; })();
  if (res!.shape && !res!.solids && res!.patched && inp.patches !== false && (inp.maxFacets === undefined || freeTris <= inp.maxFacets)) {
    if ((globalThis as any).BREPDBG) console.log("  brep: patches left it open — freeform as facets");
    const again = build({ ...inp, patches: false, discarded: [...discarded] }, progress);
    if (again.shape && again.solids) { res!.shape.delete(); return again; }
    again.shape?.delete();
  }
  if (((globalThis as any).DBG || (globalThis as any).BREPDBG)) console.log("  brep: done — facets", res!.facets, "max", inp.maxFacets, "patched", res!.patched, "solids", res!.solids, "open", res!.open, "valid", res!.valid, "split left", res!.split.length, "curve left", res!.curveFailed.length, "shape", !!res!.shape);
  if (inp.maxFacets !== undefined && res!.facets > inp.maxFacets) return { shape: null, solids: 0, open: 0, discarded, valid: false, patched: 0 };
  return { shape: res!.shape, solids: res!.solids, open: res!.open, discarded, valid: res!.valid, patched: res!.patched, fused: !!(res as any).fused, stitch: stitchTol(inp.tol) };
}
/** how far apart two faces' edges may be and be stitched into one, for a build to tolerance `tol` */
export const stitchTol = (tol: number) => Math.max(tol * 2, 1e-3);
/** how far apart they can be at all and still be sewn (WASMLib joins what has one name within this, and looks as far
 *  again for what's left): two faces whose shared edge is further off than this never meet */
const sewingReach = (tol: number) => Math.max(10 * stitchTol(tol), 0.05);
/** how often a build is tried again with the faces beside a gap as the mesh has them */
const MENDS = 3;

/**
 * The regions either side of a gap: `at`, points along the edges that were left with a face on one side only. The mesh
 * has no gap there, and its own triangles share every edge: those regions come back as facets. Round faces and patches
 * first; a flat face fits whatever is beside it, and only goes when nothing else is left to blame.
 */
function besideGaps(F: Int32Array, V: Float64Array, L: Int32Array, at: V3[], isPlane: (r: number) => boolean, isFacets: (r: number) => boolean): number[] {
  const P = (v: number): V3 => [V[3 * v], V[3 * v + 1], V[3 * v + 2]], first = new Map<number, number>(), sides: { a: V3; b: V3; r: [number, number] }[] = [];
  for (let i = 0; i < F.length; i++) {
    const t = Math.floor(i / 3), u = F[i], w = F[i % 3 === 2 ? i - 2 : i + 1], key = u < w ? u * K21 + w : w * K21 + u, o = first.get(key);
    if (o === undefined) first.set(key, t); else if (L[o] !== L[t]) sides.push({ a: P(u), b: P(w), r: [L[o], L[t]] });
  }
  const found = new Set<number>();
  for (const p of at) {
    let best: [number, number] | null = null, near = Infinity;
    for (const s of sides) {
      const d = sub(s.b, s.a), l = dot(d, d), t = l > 0 ? Math.max(0, Math.min(1, dot(sub(p, s.a), d) / l)) : 0, g = dist(p, add(s.a, scale(d, t)));
      if (g < near) { near = g; best = s.r; }
    }
    best?.forEach((r) => { if (!isFacets(r)) found.add(r); });
  }
  const all = [...found], round = all.filter((r) => !isPlane(r));
  return round.length ? round : all;
}

function hashStr(s: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619); h2 = Math.imul(h2 + c, 2654435761); }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${s.length}`;
}

/** cut a region in two across its longest spread (each connected piece its own region); returns the next free label */
function splitRegion(F: Int32Array, L: Int32Array, r: number, next: number, models: Map<number, Model | null>, V: Float64Array): number {
  const tris: number[] = []; for (let t = 0; t < L.length; t++) if (L[t] === r) tris.push(t);
  if (tris.length < 24) return next;
  const cen = tris.map((t) => { const c: V3 = [0, 0, 0]; for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; c[0] += V[3 * v] / 3; c[1] += V[3 * v + 1] / 3; c[2] += V[3 * v + 2] / 3; } return c; });
  const m: V3 = [0, 0, 0]; for (const c of cen) { m[0] += c[0] / cen.length; m[1] += c[1] / cen.length; m[2] += c[2] / cen.length; }
  // the direction of greatest spread (power iteration on the covariance)
  const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const c of cen) { const d = sub(c, m); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[3 * i + j] += d[i] * d[j]; }
  let e: V3 = [1, 0.37, 0.21];
  for (let it = 0; it < 40; it++) { const n: V3 = [C[0] * e[0] + C[1] * e[1] + C[2] * e[2], C[3] * e[0] + C[4] * e[1] + C[5] * e[2], C[6] * e[0] + C[7] * e[1] + C[8] * e[2]]; const l = Math.hypot(...n); if (l < 1e-15) break; e = scale(n, 1 / l); }
  const side = new Map<number, number>();
  tris.forEach((t, i) => side.set(t, dot(sub(cen[i], m), e) > 0 ? 1 : 0));
  // connected pieces on each side
  const edgeTris = new Map<number, number[]>();
  for (const t of tris) for (let k = 0; k < 3; k++) { const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)]; const key = a < b ? a * K21 + b : b * K21 + a; (edgeTris.get(key) ?? edgeTris.set(key, []).get(key)!).push(t); }
  const label = new Map<number, number>();
  let first = true;
  for (const t0 of tris) {
    if (label.has(t0)) continue;
    const lab = first ? r : next++; first = false;
    models.set(lab, null);
    const stack = [t0]; label.set(t0, lab);
    while (stack.length) {
      const t = stack.pop()!;
      for (let k = 0; k < 3; k++) {
        const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)];
        for (const u of edgeTris.get(a < b ? a * K21 + b : b * K21 + a) ?? []) if (!label.has(u) && side.get(u) === side.get(t)) { label.set(u, lab); stack.push(u); }
      }
    }
  }
  for (const [t, lab] of label) L[t] = lab;
  return next;
}

interface Chain { verts: number[]; key: [number, number]; pts: V3[]; edge: Curve | null; collapsed: boolean; poly: boolean }

/** regions thinner than the tolerance (on average: twice their area over their boundary's length) relabelled as
 *  the neighbour they share the most boundary with */
function mergeSlivers(F: Int32Array, V: Float64Array, L0: Int32Array, tol: number): Int32Array {
  const nt = L0.length;
  const P = (v: number): V3 => [V[3 * v], V[3 * v + 1], V[3 * v + 2]];
  const area = new Map<number, number>(), edge = new Map<number, number>();
  const shared = new Map<number, Map<number, number>>();
  for (let t = 0; t < nt; t++) {
    const a = P(F[3 * t]), b = P(F[3 * t + 1]), c = P(F[3 * t + 2]);
    const x = sub(b, a), y = sub(c, a);
    area.set(L0[t], (area.get(L0[t]) ?? 0) + Math.hypot(x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]) / 2);
    for (let k = 0; k < 3; k++) {
      const u = F[3 * t + k], w = F[3 * t + ((k + 1) % 3)], key = u < w ? u * K21 + w : w * K21 + u;
      const o = edge.get(key);
      if (o === undefined) { edge.set(key, t); continue; }
      if (L0[o] === L0[t]) continue;
      const l = dist(P(u), P(w));
      for (const [r, n] of [[L0[t], L0[o]], [L0[o], L0[t]]]) { let m = shared.get(r); if (!m) shared.set(r, (m = new Map())); m.set(n, (m.get(n) ?? 0) + l); }
    }
  }
  const sliver = new Set<number>();
  for (const [r, m] of shared) { let per = 0; for (const l of m.values()) per += l; if ((area.get(r) ?? 0) < per * tol) sliver.add(r); }
  if (!sliver.size) return L0;
  const to = new Map<number, number>();
  for (const r of sliver) {
    let best = -1, bl = 0;
    for (const [n, l] of shared.get(r)!) if (!sliver.has(n) && l > bl) { bl = l; best = n; }
    if (best >= 0) to.set(r, best);
  }
  if (!to.size) return L0;
  const L = Int32Array.from(L0);
  for (let t = 0; t < nt; t++) { const n = to.get(L[t]); if (n !== undefined) L[t] = n; }
  return L;
}

/** join every run of touching freeform (unfitted) regions into one label (`apart`: but these) */
function mergeFreeform(F: Int32Array, L0: Int32Array, models: Map<number, Model | null>, apart: Set<number>): Int32Array {
  const L = Int32Array.from(L0), nt = L.length;
  const free = (l: number) => !models.get(l) && !apart.has(l);
  const parent = new Map<number, number>();
  const find = (x: number): number => { let r = x; while ((parent.get(r) ?? r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  const edge = new Map<number, number>();
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)], key = a < b ? a * K21 + b : b * K21 + a;
    const u = edge.get(key);
    if (u === undefined) { edge.set(key, t); continue; }
    const la = L[t], lb = L[u];
    if (la !== lb && free(la) && free(lb)) { const ra = find(la), rb = find(lb); if (ra !== rb) parent.set(rb, ra); }
  }
  for (let t = 0; t < nt; t++) if (free(L[t])) L[t] = find(L[t]);
  return L;
}

/** patches that took, across the builds of one part (see `forgetPatches`) */
const patchesMade = new Map<string, any>();
/** a new part: the patches made for the last one are no use */
export function forgetPatches() { patchesMade.clear(); }

function buildOnce(inp: BuildInput, discarded: Set<number>, cache: Map<string, any> = new Map(), canSplit = false) {
  const TT = (globalThis as any).BREPDBG ? (() => { let t = Date.now(); return (l: string) => { const n = Date.now(); console.log("   time", l, n - t); t = n; }; })() : () => {};
  const { V, F, L, tol } = inp;
  const nt = F.length / 3;
  const failed = new Set<number>();
  const vtx = (v: number): V3 => [V[3 * v], V[3 * v + 1], V[3 * v + 2]];
  const analytic = new Map<number, Model>();
  for (const [rid, m] of inp.models) if (m && ANALYTIC.has(m.type) && !discarded.has(rid)) analytic.set(rid, fit.exportModel(m)!);
  const isAn = (r: number) => r >= 0 && analytic.has(r);

  // ---- half-edges
  const heA = new Int32Array(3 * nt), heB = new Int32Array(3 * nt), heLab = new Int32Array(3 * nt);
  const twin = new Map<number, number>();
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const i = 3 * t + k, a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)];
    heA[i] = a; heB[i] = b; heLab[i] = L[t]; twin.set(a * K21 + b, i);
  }
  const oppLab = new Int32Array(3 * nt).fill(-1);
  for (let i = 0; i < 3 * nt; i++) { const j = twin.get(heB[i] * K21 + heA[i]); if (j !== undefined) oppLab[i] = heLab[j]; }
  const isB = (i: number) => oppLab[i] !== heLab[i];
  // undirected boundary edges with their region-pair key
  const ukey = (a: number, b: number) => (a < b ? a * K21 + b : b * K21 + a);
  const bedges = new Map<number, string>();
  const keyOf = new Map<string, [number, number]>();
  for (let i = 0; i < 3 * nt; i++) {
    if (!isB(i)) continue;
    const la = heLab[i], lb = oppLab[i];
    const k: [number, number] = lb >= 0 ? [Math.min(la, lb), Math.max(la, lb)] : [la, -1];
    const ks = k[0] + "," + k[1];
    keyOf.set(ks, k);
    bedges.set(ukey(heA[i], heB[i]), ks);
  }
  // faces beside a thread: the thread comes back as its crest cylinder, so they end at the crest, not in its grooves
  const besideThread = new Set<number>();
  for (const [la, lb] of keyOf.values()) {
    if (inp.models.get(la)?.type === "thread") besideThread.add(lb);
    if (lb >= 0 && inp.models.get(lb)?.type === "thread") besideThread.add(la);
  }
  const vinc = new Map<number, number[]>();
  for (const e of bedges.keys()) {
    const a = Math.floor(e / K21), b = e % K21;
    (vinc.get(a) ?? vinc.set(a, []).get(a)!).push(e);
    (vinc.get(b) ?? vinc.set(b, []).get(b)!).push(e);
  }
  const vlabs = new Map<number, Set<number>>();
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const v = F[3 * t + k];
    if (!vinc.has(v)) continue;
    (vlabs.get(v) ?? vlabs.set(v, new Set()).get(v)!).add(L[t]);
  }
  const corners = new Set<number>();
  for (const [v, es] of vinc) {
    const keys = new Set(es.map((e) => bedges.get(e)));
    if (es.length !== 2 || keys.size > 1 || vlabs.get(v)!.size >= 3) corners.add(v);
  }
  // ---- the faces, moved by what little it takes for those that share a corner to meet in it
  if (!(globalThis as any).NOTRUE) {
    const sizes = new Map<number, Extent>(), mine = new Map<number, Set<number>>();
    for (let t = 0; t < nt; t++) {
      if (!isAn(L[t]) || inp.models.get(L[t])?.type === "thread") continue; const [a, b, c] = [0, 1, 2].map((k) => vtx(F[3 * t + k])), w = cross(sub(b, a), sub(c, a)), area = Math.hypot(w[0], w[1], w[2]) / 2;
      const q = sizes.get(L[t]) ?? { c: [0, 0, 0] as V3, area: 0, across: 0 }, vs = mine.get(L[t]) ?? mine.set(L[t], new Set()).get(L[t])!; sizes.set(L[t], q); q.area += area; for (let k = 0; k < 3; k++) { q.c[k] += (area * (a[k] + b[k] + c[k])) / 3; vs.add(F[3 * t + k]); }
    }
    for (const [r, q] of sizes) { q.c = scale(q.c, 1 / (q.area || 1)); for (const v of mine.get(r)!) q.across = Math.max(q.across, dist(q.c, vtx(v))); }
    // (and where each pair of them meets: how long that is, and three places along it, away from its ends)
    const by = new Map<string, number[]>(); for (const [e, k] of bedges) (by.get(k) ?? by.set(k, []).get(k)!).push(e);
    const besides: Beside[] = [...by].map(([k, es]) => { const mids = es.map((e) => { const a = vtx(Math.floor(e / K21)), b = vtx(e % K21); return { p: scale(add(a, b), 0.5), l: dist(a, b), v: a }; }), o = mids[0].p, end = mids.reduce((x, y) => (dist(x.p, o) > dist(y.p, o) ? x : y)).p, far = mids.reduce((x, y) => (dist(x.p, end) > dist(y.p, end) ? x : y)).p; mids.sort((x, y) => dist(x.p, end) - dist(x.p, far) - dist(y.p, end) + dist(y.p, far)); const n = mids.length; return { faces: keyOf.get(k)!, long: mids.reduce((s, m) => s + m.l, 0), at: [...new Set([Math.floor(n * 0.15), n >> 1, Math.min(n - 1, Math.floor(n * 0.85))])].map((i) => (n > 2 ? mids[i].v : mids[i].p)) }; });
    const off = (m: Model, r: number) => { let d = 0; for (const v of mine.get(r)!) d = Math.max(d, Math.abs(fit.distanceP(m, vtx(v)))); return d; };
    for (const [r, m] of trueUp(analytic, [...corners].map((v) => ({ at: vtx(v), faces: [...vlabs.get(v)!].filter(isAn) })), besides, sizes, tol, (r, m) => off(m, r) <= Math.max(1.2 * tol, off(analytic.get(r)!, r) + 0.5 * tol))) analytic.set(r, m);
  }
  // ---- oriented boundary loops per region
  const nxt = new Map<number, number[]>();
  for (let i = 0; i < 3 * nt; i++) if (isB(i)) { const k = heLab[i] * K21 + heA[i]; (nxt.get(k) ?? nxt.set(k, []).get(k)!).push(i); }
  const used = new Uint8Array(3 * nt);
  const loops = new Map<number, number[][]>();
  for (let i = 0; i < 3 * nt; i++) {
    if (!isB(i) || used[i]) continue;
    const r = heLab[i];
    const loop: number[] = [];
    let j = i;
    for (let guard = 0; !used[j] && guard < 3 * nt; guard++) {
      used[j] = 1; loop.push(j);
      const cand = (nxt.get(r * K21 + heB[j]) ?? []).filter((k) => !used[k]);
      if (!cand.length) break;
      j = cand[0];
    }
    (loops.get(r) ?? loops.set(r, []).get(r)!).push(loop);
  }
  // ---- seams: a cylinder or cone that goes all the way round with a rim that isn't level (a boss with a notch in it,
  // a disc stepped on top), or with a hole through its side, can't be a band made from its parameters (bandFace): it's made from its edges, with a seam
  // of its own — a straight line down it from rim to rim, between two mesh corners on one line along it
  const seams = seamCorners(analytic, loops, heA, corners, vtx, tol);
  for (const sm of seams.values()) for (const v of [sm.a, sm.b, ...sm.extra]) corners.add(v);

  TT("halfedges");
  // ---- chains of boundary edges between two corners, with one region pair
  const chains: Chain[] = [];
  const edgeChain = new Map<number, [number, number]>();
  const visited = new Set<number>();
  const other = (e: number, v: number) => { const a = Math.floor(e / K21), b = e % K21; return a === v ? b : a; };
  const walk = (start: number, e0: number) => {
    const seq = [start]; const ks = bedges.get(e0)!;
    let e = e0, cur = start;
    for (;;) {
      visited.add(e);
      const nxt = other(e, cur);
      seq.push(nxt);
      if (corners.has(nxt) || nxt === start) break;
      const cand = (vinc.get(nxt) ?? []).filter((x) => !visited.has(x) && bedges.get(x) === ks);
      if (!cand.length) break;
      e = cand[0]; cur = nxt;
    }
    return { seq, key: keyOf.get(ks)! };
  };
  // (one that ends where it starts is two: a loop with no corners, or with one, where a post's rim just touches the edge of what it stands on)
  const addChain = ({ seq, key }: { seq: number[]; key: [number, number] }) => {
    const h = seq[seq.length - 1] === seq[0] && seq.length > 3 ? Math.floor(seq.length / 2) : 0;
    if (h) { corners.add(seq[0]); corners.add(seq[h]); }
    for (const verts of h ? [seq.slice(0, h + 1), seq.slice(h)] : [seq]) chains.push({ verts, key, pts: [], edge: null, collapsed: false, poly: false });
  };
  for (const c of [...corners]) for (const e of vinc.get(c)!) if (!visited.has(e)) addChain(walk(c, e));
  for (const e of bedges.keys()) if (!visited.has(e)) addChain(walk(Math.floor(e / K21), e));
  chains.forEach((ch, ci) => { for (let i = 0; i + 1 < ch.verts.length; i++) edgeChain.set(ukey(ch.verts[i], ch.verts[i + 1]), [ci, i]); });

  TT("chains");
  // ---- vertex positions on the intersection of the surrounding surfaces
  const pos = new Map<number, V3>();
  const baseMove = Math.max(10 * tol, 0.05);
  const extraMove = new Map<number, number>();
  // a thread's facets go out to its crest; where it runs into a chamfer, along the chamfer's slope (further than
  // straight out)
  for (const [r, m] of inp.models) if (m && m.type === "thread" && analytic.has(r)) extraMove.set(r, 2.5 * (m.major - m.minor) / 2 + baseMove);
  for (const [r, s] of inp.slack ?? []) if (analytic.has(r)) extraMove.set(r, Math.max(extraMove.get(r) ?? 0, baseMove + s));
  const allowed = (labels: Iterable<number>) => { let m = baseMove; for (const r of labels) m = Math.max(m, extraMove.get(r) ?? 0); return m; };
  // (a seam's corners on the surfaces they're on and on the plane through the axis at the seam's angle: the line between
  // them runs straight down the surface)
  const seamPlane = new Map<number, Model>();
  for (const sm of seams.values()) { seamPlane.set(sm.a, sm.plane); seamPlane.set(sm.b, sm.plane); }
  // a thread whose grooves run out onto a round face below its crest (its core, going on past the thread) can't be put
  // back as its crest: the two never meet, and what lies halfway is on neither. It stays as the mesh has it
  const besideItsCrest = (labs: Iterable<number>, ms: Model[], q: V3): boolean => {
    let thread = -1; for (const r of labs) if (analytic.has(r) && inp.models.get(r)?.type === "thread") thread = r;
    if (thread < 0 || ms.length < 2 || !q.every(Number.isFinite) || ms.every((m) => Math.abs(fit.distanceP(m, q)) <= sewingReach(tol))) return false;
    failed.add(thread); return true;
  };
  for (const v of corners) {
    const labs = vlabs.get(v)!;
    const ms = [...labs].filter(isAn).map((r) => analytic.get(r)!);
    const p0 = vtx(v);
    const sp = seamPlane.get(v);
    const mm = allowed(labs), touch = ms.length > 1 ? fit.touchPoint(sp ? [...ms, sp] : ms, p0) : null;
    let q = touch && dist(touch, p0) <= mm ? touch : fit.projectMulti(sp ? [...ms, sp] : ms, p0);
    if (besideItsCrest(labs, ms, q)) q = p0;
    else if (!q.every(Number.isFinite) || dist(q, p0) > mm) {
      q = ms.length ? fit.project(ms[0], p0) : p0;
      if (dist(q, p0) > mm) q = p0;
      for (const r of labs) if (isAn(r) && Math.abs(fit.distanceP(analytic.get(r)!, q)) > tol * 2) failed.add(r);
      if ((globalThis as any).BREPDBG) console.log("   corner off its surfaces", v, [...labs].map((r) => `${r}:${inp.models.get(r)?.type ?? "free"}`).join("/"), "at", p0.map((x) => x.toFixed(3)).join(","), "by", dist(fit.projectMulti(sp ? [...ms, sp] : ms, p0), p0), "allowed", mm);
    }
    pos.set(v, q);
  }
  for (const ch of chains) {
    const ms = ch.key.filter(isAn).map((r) => analytic.get(r)!);
    const mm = allowed(ch.key);
    for (let i = 1; i < ch.verts.length - 1; i++) {
      const v = ch.verts[i], p0 = vtx(v), touch = ms.length > 1 ? fit.touchPoint(ms, p0) : null;
      let q = touch && dist(touch, p0) <= mm ? touch : fit.projectMulti(ms, p0);
      if (besideItsCrest(ch.key, ms, q)) q = p0;
      else if (!q.every(Number.isFinite) || dist(q, p0) > mm) {
        if (((globalThis as any).DBG || (globalThis as any).BREPDBG) && !(globalThis as any).__pf?.has(ch.key.join())) { ((globalThis as any).__pf ??= new Set()).add(ch.key.join()); console.log("   chain off its surfaces", ch.key.join("/"), ch.key.map((r) => inp.models.get(r)?.type ?? "free").join("/"), "by", dist(q, p0), "allowed", mm, "pts", ch.verts.length); }
        for (const r of ch.key) if (isAn(r)) failed.add(r); q = p0;
      }
      pos.set(v, q);
    }
    const cf = (r: number) => inp.curveFree?.has(r) ?? false;
    ch.poly = ch.key.some((r) => r >= 0 && !isAn(r) && !cf(r)) || (ch.key[1] < 0 && !isAn(ch.key[0]) && !cf(ch.key[0]));
  }

  TT("positions");
  // ---- collapse tiny chains (several mesh corners that are one CAD vertex)
  const parent = new Map<number, number>();
  const find = (x: number): number => { while ((parent.get(x) ?? x) !== x) { const p = parent.get(x)!; parent.set(x, parent.get(p) ?? p); x = parent.get(x)!; } return x; };
  for (const ch of chains) {
    let l = 0;
    for (let i = 0; i + 1 < ch.verts.length; i++) l += dist(pos.get(ch.verts[i]) ?? vtx(ch.verts[i]), pos.get(ch.verts[i + 1]) ?? vtx(ch.verts[i + 1]));
    if (l < Math.max(tol * 0.5, 1e-4) && ch.verts[0] !== ch.verts[ch.verts.length - 1]) {
      ch.collapsed = true;
      const a = find(ch.verts[0]), b = find(ch.verts[ch.verts.length - 1]);
      if (a !== b) parent.set(b, a);
    }
  }
  const groups = new Map<number, number[]>();
  for (const v of corners) { const r = find(v); (groups.get(r) ?? groups.set(r, []).get(r)!).push(v); }
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const labs = new Set<number>(); for (const m of members) for (const l of vlabs.get(m) ?? []) labs.add(l);
    const ms = [...labs].filter(isAn).map((r) => analytic.get(r)!);
    let c: V3 = [0, 0, 0]; for (const m of members) c = add(c, scale(pos.get(m)!, 1 / members.length));
    let q = fit.projectMulti(ms, c);
    if (!q.every(Number.isFinite)) q = c;
    for (const m of members) pos.set(m, q);
  }
  const root = (v: number) => (corners.has(v) ? find(v) : v);
  const P = (v: number) => pos.get(v) ?? vtx(v);
  for (const ch of chains) ch.pts = ch.verts.map((v, i) => (i === 0 || i === ch.verts.length - 1 ? P(root(v)) : P(v)));

  TT("collapse");
  // ---- edges: each chain of mesh edges between two corners becomes one curve (a line, an arc or a smooth curve
  // through its points) where it can, and mesh segments where it can't; the same edge for every face using it
  const P2 = (v: number) => P(root(v));
  const segEdge = new Map<number, Edge | null>();
  /** the straight edge between two mesh vertices, shared by every face that uses it; null when they're one vertex */
  const segmentEdge = (a: number, b: number): Edge | null | "SKIP" => {
    const ra = root(a), rb = root(b);
    if (ra === rb) return "SKIP";
    const k = ukey(ra, rb);
    let e = segEdge.get(k);
    if (e === undefined) {
      const pa = P2(Math.min(ra, rb)), pb = P2(Math.max(ra, rb));
      e = dist(pa, pb) > 1e-9 ? { c: lineCurve(pa, pb) } : null;
      segEdge.set(k, e);
    }
    return e;
  };
  const edgeForward = (a: number, b: number) => root(a) < root(b);
  const tolE = Math.max(tol * 0.25, 1e-4);
  const regionTris = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) (regionTris.get(L[t]) ?? regionTris.set(L[t], []).get(L[t])!).push(t);
  // An edge between two mesh corners is drawn straight, so a round face beside it has to hold that line. A mesher cuts a
  // curved edge as finely as it cuts its round faces: one straight edge further off the surface than those faces' own
  // facets says the surface is a guess (a smooth run of points and one more always lie on some ball: the corpus's DC-065 had
  // one 3.5 m across for four triangles, its edge 0.16 mm off it, and the kernel weighed the part 1,300 mm³ wrong). The
  // facets are what's known then.
  { const round = (r: number) => { const m = analytic.get(r); return m && m.type !== "plane" && m.type !== "thread" ? m : null; };
    let sag = 0;
    for (const [r, ts] of regionTris) {
      const m = round(r); if (!m || ts.length < 8) continue;
      const ds = ts.map((t) => Math.abs(fit.distanceP(m, scale(add(add(vtx(F[3 * t]), vtx(F[3 * t + 1])), vtx(F[3 * t + 2])), 1 / 3)))).sort((a, b) => a - b);
      sag = Math.max(sag, ds[Math.floor(0.9 * (ds.length - 1))]);
    }
    const most = Math.max(1.25 * sag + 2 * tol, baseMove);
    for (const ch of chains) {
      if (ch.collapsed || ch.pts.length !== 2) continue; const mid = scale(add(ch.pts[0], ch.pts[1]), 0.5);
      for (const r of ch.key) { const m = round(r); if (m && regionTris.get(r)!.length < 8 && Math.abs(fit.distanceP(m, mid)) > most) { failed.add(r); if ((globalThis as any).BREPDBG) console.log("   a straight edge off its round face", r, m.type, "by", Math.abs(fit.distanceP(m, mid)).toFixed(3), "most", most.toFixed(3)); } }
    }
  }
  for (const ch of chains) {
    if (ch.collapsed || ch.poly) continue;
    // (where the two faces beside it are known, the curve is where they meet: a point on one of the chain's straight pieces is put there)
    // (its ends may be a hair off that, where a third face had a say in where the corner is: what's between them goes over from the one to the other)
    const beside = [...new Set(ch.key)].map((r) => analytic.get(r)), onto = beside.length === 2 && beside.every((m) => m && m.type !== "thread") ? meetLine(beside as Model[], ch.pts[0], ch.pts[ch.pts.length - 1]) : null;
    let pts = ch.pts;
    if (pts.length === 2) {
      // (one straight piece of the mesh between two corners: straight, unless the faces cross in a curve there — two bevels round corners that
      // meet, 0.05 mm in from the straight line. Not where they only touch: the least thing moves the place where they'd cross then)
      if (!onto) continue;
      const [a, b] = pts, on = (t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], mid = on(0.5), q = onto(mid, 0.5), d = dist(q, mid);
      const [m, n] = beside as Model[]; if (!(d > tolE && d < 0.3 * dist(a, b)) || Math.abs(dot(fit.normalAt(m, q), fit.normalAt(n, q))) > 0.995) continue;
      pts = Array.from({ length: 9 }, (_, i) => (i === 0 ? a : i === 8 ? b : onto(on(i / 8), i / 8))); if (!pts.every((x) => x.every(Number.isFinite))) continue;
      const c = curveEdge(pts, tolE, onto); if (c) ch.edge = c; continue;
    }
    const c = curveEdge(pts, tolE, onto);
    if (!c) ch.poly = true; else ch.edge = c;
  }

  TT("topo-edges");
  // ---- faces
  const facesBy = new Map<number, Map<number, Made[]>>(); // solid → shell piece → faces
  let patched = 0, facets = 0;
  const split: number[] = [], curveFailed: number[] = [];
  const addFace = (t: number, f: Made) => {
    // (one or two straight edges enclose nothing — a sliver whose sides came out the same line, there and back: made a
    // face, it's a shell of its own with an edge left open, and the solid doesn't read back from its STEP — v0.26)
    if (f.spec.loops.length) {
      const loops = f.spec.loops.filter((l) => !(l.curves.length <= 2 && l.curves.every((c) => c.p === 1 && c.P.length === 6)));
      if (!loops.length) return;
      if (loops.length < f.spec.loops.length) f = { ...f, spec: { ...f.spec, loops } };
    }
    const s = inp.solidOf[t], c = inp.shellOf[t];
    let m = facesBy.get(s); if (!m) { m = new Map(); facesBy.set(s, m); }
    (m.get(c) ?? m.set(c, []).get(c)!).push(f);
  };
  const cv = { chains, edgeChain, corners, edgeForward };
  for (const [r, tris] of regionTris) {
    if (isAn(r)) {
      const made = analyticFace(analytic.get(r)!, inp.models.get(r)!.type === "thread", besideThread.has(r), loops.get(r) ?? [], heA, heB, chains, edgeChain, segmentEdge, edgeForward, corners, V, F, tris, tol, P, seams.get(r));
      if (!made) { if ((globalThis as any).BREPDBG) console.log("   face", r, inp.models.get(r)!.type, "failed at", lastWhy); failed.add(r); continue; }
      // (a region whose sides came out one line there and back: no face — its neighbours meet along that line)
      if (made === "empty") continue;
      addFace(tris[0], { ...made, region: r });
    } else {
      // freeform: one smooth patch through the region's points, bounded by its edges — when it follows the mesh
      // closely; else (or with holes in it) flat facets, as before
      let patch: { face: FaceSpec } | { why: "loops" | "fit" | "fail" } | null = null;
      if (inp.patches !== false && tris.length >= 12 && !inp.noPatch?.has(r)) {
        // the same region (same triangles) as last round: the same answer
        const curved = inp.curveFree?.has(r) ?? false;
        const key = `${r}:${tris.length}:${tris[0]}:${tris[tris.length - 1]}:${curved ? "c" : "s"}`;
        // a patch that took is used again while its boundary is where it was: building it again is the slow part
        let at = "";
        for (const lp of loops.get(r) ?? []) for (const j of lp) { const q = P(heA[j]); at += `${q[0].toFixed(5)},${q[1].toFixed(5)},${q[2].toFixed(5)};`; }
        const okKey = `${key}|${hashStr(at)}`;
        // (and from an earlier build of this part: the same face, with the same boundary, takes the same patch)
        const anyKey = `${r}:${tris.length}:${curved ? "c" : "s"}|${hashStr(at)}`;
        patch = cache.get(okKey) ?? cache.get(key) ?? patchesMade.get(anyKey) ?? (((cache as any).left ?? Infinity) <= 0 ? { why: "fail" as const } : ((cache as any).left -= tris.length, patchFace(loops.get(r) ?? [], heA, heB, segmentEdge, P, tris, F, tol, inp.scale ?? 0, baseMove, curved ? cv : undefined)));
        if (patch && "why" in patch) cache.set(key, patch);
        else if (patch) { cache.set(okKey, patch); patchesMade.set(anyKey, patch); }
      }
      if (patch && "face" in patch) { patched++; addFace(tris[0], { spec: patch.face, region: r, kind: "patch" }); continue; }
      // curved sides but no patch: its sides can't be facets' edges — build it again with mesh-segment sides
      if (inp.curveFree?.has(r)) { curveFailed.push(r); continue; }
      // not one simple, close-fitting patch: cut it in two and try the pieces (no point building facets for it now)
      if (canSplit && patch && "why" in patch && patch.why !== "fail" && tris.length >= 24) { split.push(r); continue; }
      facets += tris.length;
      for (const t of tris) {
        const a = F[3 * t], b = F[3 * t + 1], c = F[3 * t + 2];
        const es = [segmentEdge(a, b), segmentEdge(b, c), segmentEdge(c, a)];
        if (es.some((e) => !e || e === "SKIP")) continue;
        const cs = ([[a, b], [b, c], [c, a]] as const).map(([u, w], k) => (edgeForward(u, w) ? (es[k] as Edge).c : reverse((es[k] as Edge).c)));
        const f = facet(cs, P2(a), P2(b), P2(c));
        if (f) addFace(t, { spec: f, region: r, kind: "facet" });
      }
    }
  }
  if ([...failed].some((r) => !discarded.has(r)) || split.length || curveFailed.length) return { shape: null, failed, solids: 0, open: 0, valid: false, patched, facets, split, curveFailed };
  // more facets than the caller will take: say so before stitching them, which is most of the time (40,000 facets: a
  // minute and more)
  if (inp.maxFacets !== undefined && facets > inp.maxFacets) return { shape: null, failed, solids: 0, open: 0, valid: false, patched, facets, split, curveFailed, tooMany: true };

  TT("faces");
  // ---- shells and solids: each piece's faces made and stitched by WASMLib (and checked: an analytic face that
  // wouldn't make, or came out the wrong size, fails its region as before); a solid's biggest shell is its outside,
  // the others hollows taken out of it
  const stitch = stitchTol(tol);
  const solidsOut: Shape[] = [], solidIds: number[] = [], shellsOut: Shape[] = [];
  /** points along the edges left open */
  const openAt: V3[] = [];
  let open = 0;
  const made: Shape[] = [];
  const free = () => { for (const s of made) s.delete(); };
  try {
    for (const [solid, pieces] of facesBy) {
      const bodies: Shape[] = [];
      for (const faces of pieces.values()) {
        const want = faces.flatMap((f, i) => (f.kind === "analytic" && !f.thread ? [i] : []));
        const r = facesToBody(faces.map((f) => f.spec), stitch, want);
        made.push(r.body);
        for (const i of r.failed) {
          const f = faces[i];
          if (f.kind === "analytic") failed.add(f.region);
          else if (f.kind === "patch") { if (inp.curveFree?.has(f.region)) curveFailed.push(f.region); else failed.add(f.region); }
        }
        // a mis-trimmed face (the rest of a ball instead of its cap, say) gives itself away by its area
        for (const i of want) {
          const f = faces[i], a = r.areas[i];
          if (!f.meshArea || !Number.isFinite(a)) continue;
          const ratio = Math.abs(a) / f.meshArea;
          // (beside a thread the face loses the part that ran down into its grooves, or gains the part its crest covers)
          if (f.beside ? !(ratio > 0.05 && ratio < 2) : !(ratio > 0.7 && ratio < 1.3)) {
            if ((globalThis as any).BREPDBG) console.log("   face", f.region, "area ratio", ratio.toFixed(3));
            failed.add(f.region);
          }
        }
        // (SMLib calls it a solid with a face left over as a shell of its own — a facet folded flat where its corners
        // were moved onto the surfaces beside it: its STEP doesn't read back as a solid, so it isn't one. Two such facets
        // back to back, holding nothing, are left out: what's left is the part)
        const shells = r.failed.length ? [] : r.body.shells().sort((a, b) => b.faces.length - a.faces.length);
        if (shells.length > 1) made.push(...shells);
        const some = shells.filter((s, i) => !i || s.faces.length > 12 || Math.abs(s.volume()) > s.area() * stitch);
        if (some.length === 1 && (shells.length === 1 ? r.solid : some[0].isValid() && !!some[0].hasMaterial?.())) bodies.push(some[0]);
        else {
          // (where it's open: the edges with a face on one side only — not a seam, which its one face has twice — and the
          // edges of whatever came out as a shell of its own beside the biggest)
          const W = wasmlibModule() as any, p = (some[0] as any)?.p ?? (r.body as any).p;
          const uses = (f: number): number[] => W.SmApiFaceGetBoundaryLoops(f).rEdges;
          const free: number[] = W.brepEdges(p).filter((e: number) => { const f = W.edgeFaces(e); return f.length === 1 && uses(f[0]).filter((x) => x === e).length === 1; });
          for (const e of new Set([...free, ...some.slice(1).flatMap((s) => (W.brepFaces((s as any).p) as number[]).slice(0, 50).flatMap(uses))])) {
            const q = Array.from(W.edgeSample(e, [0.25, 0.5, 0.75], false) as Float64Array);
            for (let i = 0; i < 3 && openAt.length < 600; i++) openAt.push([q[3 * i], q[3 * i + 1], q[3 * i + 2]]);
          }
          if ((globalThis as any).BREPDBG) {
            console.log("   open shell:", free.length, "free edges", faces.length, "faces", r.failed.length, "failed", shells.length, "shells,", some.length, "that hold something");
            for (const e of free.slice(0, 12)) { const q = W.edgeSample(e, [0, 0.5, 1], false); console.log("     free edge", Array.from(q as Float64Array).map((x: number) => x.toFixed(3)).join(" ")); }
          }
          shellsOut.push(r.body); open++;
        }
      }
      if ([...failed].some((x) => !discarded.has(x)) || curveFailed.length) { free(); return { shape: null, failed, solids: 0, open: 0, valid: false, patched, facets, split, curveFailed }; }
      if (!bodies.length) continue;
      bodies.sort((a, b) => boxSize(b) - boxSize(a));
      let sol = bodies[0];
      for (const hollow of bodies.slice(1)) {
        // (a crumb a taken-out corner folded into is nothing to hollow out; a cavity the kernel won't cut fails the
        // build, as a face that won't make one does)
        if (Math.abs(hollow.volume()) < Math.max(1e-9, (inp.scale ?? 1) ** 3 * 1e-9)) continue;
        let next: Shape;
        try { next = sol.cut(hollow); } catch { free(); return { shape: null, failed, solids: 0, open: 0, valid: false, patched, facets, split, curveFailed }; }
        made.push(next); sol = next;
      }
      solidsOut.push(sol); solidIds.push(solid);
    }
  } catch (e) { free(); throw e; }
  // solids that overlap or touch (pieces of a file left stacked, not joined — when they couldn't be joined as meshes)
  // are one solid: joined here. Apart, they stay side by side
  const trisOf = new Map<number, number[]>();
  if (solidsOut.length > 1) for (let t = 0; t < nt; t++) (trisOf.get(inp.solidOf[t]) ?? trisOf.set(inp.solidOf[t], []).get(inp.solidOf[t])!).push(t);
  const solids = solidsOut.length > 1 ? joinTouching(solidsOut, stitch, made, (i, j) => piecesMeet({ V, F }, trisOf.get(solidIds[i])!, trisOf.get(solidIds[j])!, stitch)) : solidsOut;
  if (!solids) { free(); return { shape: null, failed, solids: 0, open, valid: false, patched, facets, split, curveFailed }; }
  // (pieces fused here overlapped: the mesh's volume counts their overlap twice, so it isn't the solid's to match)
  const fused = solids.length < solidsOut.length;
  const all = [...solids, ...shellsOut];
  if (!all.length) { free(); return { shape: null, failed, solids: 0, open, valid: false, patched, facets, split, curveFailed }; }
  // (WASMLib's compound holds its members, it doesn't copy them: everything else made on the way goes)
  const members = new Set<Shape>(all);
  for (const x of made) if (!members.has(x)) x.delete();
  const shape = all.length === 1 ? all[0] : wasmlib.compound(all);
  let valid = false;
  try { valid = shape.isValid(); } catch { /* */ }
  return { shape, failed, solids: solids.length, open, valid, patched, facets, split, curveFailed, fused, openAt };
}

/** solids that meet, joined (a join that fails leaves them as they were); new shapes go in `made`. (`meet`: does this one
 *  meet that one, asked where their boxes do. A pin loose in its hole is no part of what it's in: the kernel took 4 s to
 *  say so for each of a clearance test's five) */
function joinTouching(ss: Shape[], gap: number, made: Shape[], meet: (i: number, j: number) => boolean): Shape[] | null {
  const box = ss.map((s) => s.bbox());
  const up = ss.map((_, i) => i), find = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  for (let i = 0; i < ss.length; i++) for (let j = i + 1; j < ss.length; j++)
    if (find(i) !== find(j) && [0, 1, 2].every((k) => box[i][0][k] <= box[j][1][k] + gap && box[j][0][k] <= box[i][1][k] + gap) && meet(i, j)) up[find(j)] = find(i);
  const groups = new Map<number, Shape[]>();
  ss.forEach((s, i) => (groups.get(find(i)) ?? groups.set(find(i), []).get(find(i))!).push(s));
  // (a part is never drawn as that many pieces against one another: it's a mesh whose triangles don't meet at their corners, come out as
  // hundreds of scraps. Each fuse takes longer than the last, and the memory with it: 4 GB in two minutes, v0.28.0)
  if ([...groups.values()].some((g) => g.length > 60)) return null;
  const out: Shape[] = [];
  for (const g of groups.values()) {
    let acc = g[0];
    for (const s of g.slice(1)) {
      try { const u = acc.fuse(s); made.push(u); if (u.faces.length) { acc = u; continue; } } catch { /* */ }
      out.push(s);
    }
    out.push(acc);
  }
  return out;
}


/** how big a body is: the diagonal of its box */
function boxSize(s: Shape): number { const b = s.bbox(); return Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]); }

/**
 * A smooth surface for a freeform region (one boundary loop): a bicubic B-spline fitted, as a height above the
 * region's own plane, to its inner mesh points and to points along its boundary edges (held to those much harder),
 * kept smooth by a small penalty on how its control net bends. Only kept if it stays within a small distance of every
 * mesh point and every edge point it was given — otherwise the region is rebuilt as facets. A region that folds back
 * over its own plane (a band round a part) can't be a height above it: that's a fit failure too.
 */
function patchFace(loops: number[][], heA: Int32Array, heB: Int32Array, segmentEdge: (a: number, b: number) => Edge | null | "SKIP", P: (v: number) => V3, tris: number[], F: Int32Array, tol: number, size: number, moved: number,
  cv?: { chains: Chain[]; edgeChain: Map<number, [number, number]>; corners: Set<number>; edgeForward: (a: number, b: number) => boolean }): { face: FaceSpec } | { why: "loops" | "fit" | "fail" } {
  const dbg = ((globalThis as any).DBG || (globalThis as any).BREPDBG);
  const why = (w: "loops" | "fit" | "fail", m: string) => { if (dbg) console.log(`  patch (${tris.length} tris): ${m}`); return { why: w }; };
  if (loops.length !== 1) return why("loops", `${loops.length} loops`);
  const loop = loops[0];
  if (loop.length < 3) return why("fail", "tiny loop");
  if (tris.length > 60000) return why("loops", "too big for one patch");
  // its boundary: the curves the analytic faces round it use (one edge per curve), mesh segments where there's none
  let curves: Curve[] | null = cv ? chainCurves(loop, heA, heB, cv.chains, cv.edgeChain, cv.corners, segmentEdge, cv.edgeForward) : null;
  if (!curves) {
    curves = [];
    for (const i of loop) {
      const e = segmentEdge(heA[i], heB[i]);
      if (e === "SKIP") continue;
      if (!e) return why("fail", "no edge");
      curves.push(heA[i] === heB[i] ? e.c : (rootOrder(heA[i], heB[i], cv?.edgeForward) ? e.c : reverse(e.c)));
    }
  }
  if (curves.length < 3 && !(curves.length >= 1 && cv)) return why("fail", "few edges");
  if (curves.length > 48) return why("loops", "too many edges for one patch");
  const onEdge = new Set<number>(); for (const i of loop) { onEdge.add(heA[i]); onEdge.add(heB[i]); }
  const inner: number[] = [];
  const seen = new Set<number>();
  for (const t of tris) for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; if (!seen.has(v)) { seen.add(v); if (!onEdge.has(v)) inner.push(v); } }
  if (!inner.length) return why("fail", "no inside");
  // close to the mesh: within what its edges may already have moved (onto the surfaces round it), a little more on
  // big sculpted parts
  const allow = Math.max(10 * tol, 1.6 * moved, size * 0.0015);
  // the region's plane, and its points as heights above it
  const pts: V3[] = [];
  for (const v of seen) pts.push(P(v));
  let c: V3 = [0, 0, 0]; for (const q of pts) c = add(c, scale(q, 1 / pts.length));
  let nrm: V3 = [0, 0, 0];
  const triN = (t: number) => { const a = P(F[3 * t]), b = P(F[3 * t + 1]), d = P(F[3 * t + 2]); const x = sub(b, a), y = sub(d, a); return [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]] as V3; };
  for (const t of tris) nrm = add(nrm, triN(t));
  if (Math.hypot(...nrm) < 1e-12) return why("fit", "no direction");
  nrm = unit(nrm);
  // (a height field only if every facet faces the same way as the whole: a region that folds over can't be one)
  for (const t of tris) { const n = triN(t), l = Math.hypot(...n); if (l > 1e-12 && dot(n, nrm) / l < 0.08) return why("fit", "folds over its plane"); }
  const f = frameOf(c, nrm);
  const uvOf = (q: V3) => { const d = sub(q, f.o); return [dot(d, f.x), dot(d, f.y)] as [number, number]; };
  // the boundary, sampled along each edge curve
  const edgePts: V3[] = [];
  for (const cc of curves) { const n = cc.p === 1 && cc.P.length === 6 ? 4 : 10; for (let k = 0; k < n; k++) edgePts.push(curveAt(cc, cc.U[0] + ((cc.U[cc.U.length - 1] - cc.U[0]) * k) / n)); }
  const step = Math.max(1, Math.ceil(inner.length / 400));
  const innerPts = inner.filter((_, k) => k % step === 0).map((v) => P(v));
  const samples = [
    ...innerPts.map((p) => { const [u, v] = uvOf(p); return { u, v, p, w: 1 }; }),
    ...edgePts.map((p) => { const [u, v] = uvOf(p); return { u, v, p, w: 30 }; }),
  ];
  let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const s of samples) { u0 = Math.min(u0, s.u); u1 = Math.max(u1, s.u); v0 = Math.min(v0, s.v); v1 = Math.max(v1, s.v); }
  const mu = 0.05 * (u1 - u0) + 1e-3, mv = 0.05 * (v1 - v0) + 1e-3;
  u0 -= mu; u1 += mu; v0 -= mv; v1 += mv;
  const nc = Math.max(4, Math.min(cv ? 16 : 12, Math.round(Math.sqrt(samples.length) / 2)));
  let srf;
  try { srf = fitSurface(samples, u0, u1, v0, v1, nc, 1e-6 * samples.length); } catch (e) { return why("fit", "fit failed: " + e); }
  // does it follow the mesh, and meet its edges?
  let worst = 0, worstEdge = 0;
  for (const s of samples) {
    const d = dist(surfaceAt(srf, s.u, s.v), s.p);
    if (s.w > 1) worstEdge = Math.max(worstEdge, d); else worst = Math.max(worst, d);
  }
  if (worstEdge > allow) return why("fit", `edge error ${worstEdge}`);
  if (worst > allow) return why("fit", `off the mesh by ${worst}`);
  // and between the mesh's points: a coarse region has few or none inside it, and a surface held only at its corners is
  // free to bulge (a wall 0.38 mm off its flat triangles made a robot's leg 1% heavier). The true surface stands off a
  // triangle by about an eighth of its width times the angle it turns by there; twice that is let be
  const sides = new Map<number, number>(), T = tris.map((t) => { const [a, b, d] = [0, 1, 2].map((k) => P(F[3 * t + k])), n = triN(t), l = Math.hypot(...n) || 1; return { a, b, d, n: scale(n, 1 / l), l }; });
  const turn = new Float64Array(tris.length);
  tris.forEach((t, i) => { for (let k = 0; k < 3; k++) {
    const u = F[3 * t + k], w = F[3 * t + ((k + 1) % 3)], key = u < w ? u * K21 + w : w * K21 + u, j = sides.get(key);
    if (j === undefined) { sides.set(key, i); continue; }
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(T[i].n, T[j].n)))), side = Math.max(1e-9, dist(P(u), P(w)));
    for (const q of [i, j]) turn[q] = Math.max(turn[q], (ang * T[q].l) / side);
  } });
  const every = Math.max(1, Math.ceil(tris.length / 2000));
  for (let i = 0; i < tris.length; i += every) {
    const { a, b, d } = T[i], m = scale(add(add(a, b), d), 1 / 3), [u, v] = uvOf(m), off = Math.abs(dot(sub(surfaceAt(srf, u, v), m), T[i].n));
    if (off > allow + turn[i] / 4) return why("fit", `off the mesh by ${off.toFixed(3)} inside a triangle (${(allow + turn[i] / 4).toFixed(3)} allowed)`);
  }
  // the surface's normal (u × v, the frame's normal) faces the way the mesh does: the material is behind it
  return { face: { surface: srf, reversed: false, loops: [{ curves, senses: curves.map(() => 1) }] } };
}
/** which way a mesh segment runs along its shared edge (the edge runs from the lower-numbered corner) */
const rootOrder = (a: number, b: number, edgeForward?: (a: number, b: number) => boolean) => (edgeForward ? edgeForward(a, b) : a < b);

/** a boundary loop as curves, one per chain where the chain's curve was made (as analytic faces take them); null if not */
function chainCurves(loop0: number[], heA: Int32Array, heB: Int32Array, chains: Chain[], edgeChain: Map<number, [number, number]>, corners: Set<number>,
  segmentEdge: (a: number, b: number) => Edge | null | "SKIP", edgeForward: (a: number, b: number) => boolean): Curve[] | null {
  const ukey = (a: number, b: number) => (a < b ? a * K21 + b : b * K21 + a);
  const starts = loop0.findIndex((j) => corners.has(heA[j]));
  if (starts < 0) return null;
  const loop = loop0.slice(starts).concat(loop0.slice(0, starts));
  const out: Curve[] = [];
  let k = 0;
  while (k < loop.length) {
    const a = heA[loop[k]], b = heB[loop[k]];
    const ec = edgeChain.get(ukey(a, b)); if (!ec) return null;
    const [ci, idx] = ec; const ch = chains[ci];
    const fwd = ch.verts[idx] === a;
    const n = ch.verts.length - 1;
    if (ch.collapsed) { k += n; continue; }
    if (!ch.edge) {
      for (let s = 0; s < n && k < loop.length; s++) {
        const a2 = heA[loop[k]], b2 = heB[loop[k]];
        const e = segmentEdge(a2, b2);
        if (!e) return null;
        if (e !== "SKIP") out.push(edgeForward(a2, b2) ? e.c : reverse(e.c));
        k++;
      }
    } else { out.push(fwd ? ch.edge : reverse(ch.edge)); k += n; }
  }
  return out;
}

/** a flat triangle: its plane (round the right way: the mesh's triangles run anticlockwise seen from outside) */
function facet(curves: Curve[], p0: V3, p1: V3, p2: V3): FaceSpec | null {
  const x = sub(p1, p0), y = sub(p2, p0);
  const n: V3 = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  if (Math.hypot(...n) < 1e-14) return null;
  const f = frameOf(p0, n, x);
  const uv = [p0, p1, p2].map((q) => { const d = sub(q, f.o); return [dot(d, f.x), dot(d, f.y)]; });
  const [u0, u1] = room(Math.min(...uv.map((q) => q[0])), Math.max(...uv.map((q) => q[0])));
  const [v0, v1] = room(Math.min(...uv.map((q) => q[1])), Math.max(...uv.map((q) => q[1])));
  return { surface: planeSurface(f, u0, u1, v0, v1), reversed: false, loops: [{ curves, senses: [1, 1, 1] }] };
}

/** a line, circular arc or smooth curve through the chain points, from its first to its last */
function curveEdge(P: V3[], tolE: number, onto: ((p: V3, along: number) => V3) | null = null): Curve | null {
  const p0 = P[0], p1 = P[P.length - 1];
  const d = sub(p1, p0), Lc = Math.hypot(d[0], d[1], d[2]);
  const dbg = (globalThis as any).DBG || (globalThis as any).BREPDBG;
  try {
    if (Lc > 1e-9) {
      const u = scale(d, 1 / Lc);
      let dev = 0;
      for (const p of P) { const o = sub(p, p0); const t = dot(o, u); dev = Math.max(dev, Math.hypot(o[0] - u[0] * t, o[1] - u[1] * t, o[2] - u[2] * t)); }
      if (dev < tolE) return lineCurve(p0, p1);
    }
    if (P.length >= 3) {
      const flat = new Float64Array(P.length * 3); P.forEach((p, i) => flat.set(p, 3 * i));
      const pl = fit.fitPlane(flat) as Extract<Model, { type: "plane" }>;
      if (fit.maxDist(pl, flat) < tolE) {
        const [uu, vv] = perpBasis(pl.normal);
        const X = new Float64Array(P.length * 2);
        P.forEach((p, i) => { const o = sub(p, pl.origin); X[2 * i] = dot(o, uu); X[2 * i + 1] = dot(o, vv); });
        const c = fitCircle2d(X);
        if (c && c.r < 1e5) {
          let dev = 0; for (let i = 0; i < P.length; i++) dev = Math.max(dev, Math.abs(Math.hypot(X[2 * i] - c.c[0], X[2 * i + 1] - c.c[1]) - c.r));
          // (a closed chain is never one: chains run between two corners)
          if (dev < tolE && dist(p0, p1) > 1e-9) {
            // (and it runs by the chain, as near as the longest of its straight pieces is to the round: three points nearly in a line make a huge
            // circle, easily the wrong way round. Held to a thousandth of a millimetre whatever the mesh, most arcs were a spline along the chain
            // until v0.28, as far inside the true edge as the mesh's flats are: up to 0.02 mm, and the part weighed that much wrong)
            const arcC = arc3(p0, P[Math.floor(P.length / 2)], p1); let step = 0; for (let i = 1; i < P.length; i++) step = Math.max(step, dist(P[i], P[i - 1]));
            // (no more than 50° of it to a piece: the four corners of a long thin strip lie on a circle too, three millimetres off its long sides)
            const sag = step < 0.85 * c.r ? c.r - Math.sqrt(c.r * c.r - (step * step) / 4) : 0, by = Math.max(4 * tolE, 1e-3, 1.2 * sag);
            if (arcC && Array.from({ length: 33 }, (_, i) => curveAt(arcC, arcC.U[0] + ((arcC.U[arcC.U.length - 1] - arcC.U[0]) * i) / 32)).every((q) => distToPolyline(q, P) <= by)) return arcC;
          }
        }
      }
    }
    // (repeated points — a fine mesh's chain projected onto its surfaces can bunch up — wreck the spline's spacing)
    // a boundary that zig-zags over a fine mesh's triangles (along a tangent seam, say) steps back and forth along
    // the curve; a spline made to pass through every one of those points loops. Keep points a decent step apart,
    // and evenly: a long straight run then a tight turn, spaced as the mesh had them, makes the spline overshoot
    let len = 0; for (let i = 1; i < P.length; i++) len += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]);
    const N = Math.max(8, Math.min(64, Math.ceil(len / Math.max(4 * tolE, 0.02))));
    const pts: V3[] = [P[0]];
    { let seg = 0; const cum: number[] = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]));
      for (let k = 1; k < N; k++) {
        const t = (len * k) / N; while (seg + 1 < P.length - 1 && cum[seg + 1] < t) seg++;
        const segL = cum[seg + 1] - cum[seg], acc = segL > 0 ? (t - cum[seg]) / segL : 0;
        const a = P[seg], b = P[seg + 1], on: V3 = [a[0] + (b[0] - a[0]) * acc, a[1] + (b[1] - a[1]) * acc, a[2] + (b[2] - a[2]) * acc], q = onto && segL > 1e-9 ? onto(on, k / N) : on;
        // (no further than the round can be from its chord: past that it's another of the places where the two meet)
        pts.push(q !== on && q.every(Number.isFinite) && dist(q, on) <= Math.max(4 * tolE, 0.3 * segL) ? q : on);
      }
      pts.push(P[P.length - 1]); }
    // (a closed chain — it starts where it ends — would be a curve of no length)
    if (dist(pts[0], pts[pts.length - 1]) < 1e-9) return null;
    const c = interpolate(pts);
    // a curve can pass through every point and still swing wildly between them: check it stays by the chain
    // (measured against the chain's straight segments, so a true curve's sag between points is allowed for)
    let maxStep = 0; for (let i = 1; i < P.length; i++) maxStep = Math.max(maxStep, Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]));
    const lim = Math.max(10 * tolE, 0.02, 0.2 * maxStep);
    for (let i = 0; i <= 64; i++) {
      const q = curveAt(c, i / 64);
      const dd = distToPolyline(q, P);
      if (dd > lim) { if (dbg) console.log("   spline off its chain by", dd.toFixed(4), "pts", P.length, "len", len.toFixed(3)); return null; }
    }
    return c;
  } catch (e) { if (dbg) console.log("   curveEdge threw", String(e).slice(0, 80)); return null; }
}

/** the place where two faces cross that's nearest a point, so much of the way from a to b (0 … 1), which are on that line but for a hair (null
 *  when they aren't): what they're off by at either end goes over smoothly from the one to the other */
function meetLine(two: Model[], a: V3, b: V3): ((p: V3, along: number) => V3) | null {
  const ea = sub(a, fit.projectMulti(two, a)), eb = sub(b, fit.projectMulti(two, b)); if (!(Math.hypot(...ea) < 0.05 && Math.hypot(...eb) < 0.05)) return null;
  return (p, s) => add(fit.projectMulti(two, p), add(scale(ea, 1 - s), scale(eb, s)));
}

/** how far a point is from a polyline */
function distToPolyline(p: V3, P: V3[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < P.length; i++) {
    const a = P[i], b = P[i + 1], ab = sub(b, a), ap = sub(p, a);
    const L2 = dot(ab, ab); const t = L2 > 0 ? Math.max(0, Math.min(1, dot(ap, ab) / L2)) : 0;
    const d = Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
    if (d < best) best = d;
  }
  return P.length === 1 ? Math.hypot(...sub(p, P[0])) : best;
}


/** an analytic face's surface: its model as NURBS, covering the face's points with room to spare, any seam (where a
 *  closed surface meets itself) where the face doesn't reach */
function surfaceFor(m: Model, pts: V3[]) {
  if (m.type === "plane") {
    const f = frameOf(m.origin, m.normal);
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const q of pts) { const d = sub(q, f.o); const u = dot(d, f.x), v = dot(d, f.y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    [u0, u1] = room(u0, u1); [v0, v1] = room(v0, v1);
    return planeSurface(f, u0, u1, v0, v1);
  }
  if (m.type === "cylinder" || m.type === "cone") {
    const o = m.type === "cone" ? m.apex : m.origin;
    let f = frameOf(o, m.axis);
    f = turnFrame(f, seamAngle(f, pts));
    const tan = m.type === "cone" ? Math.tan(m.angle) : 0, r = m.type === "cone" ? 0 : m.radius;
    let [v0, v1] = [Infinity, -Infinity];
    for (const q of pts) { const v = dot(sub(q, f.o), f.z); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    [v0, v1] = room(v0, v1);
    if (tan) v0 = Math.max(v0, Math.min(1e-6, v1 / 2));   // (not past the apex)
    return coneSurface(f, r, tan, v0, v1);
  }
  if (m.type === "sphere") {
    // poles off the face: square to the way it faces; the seam behind it
    let d: V3 = [0, 0, 0]; for (const p of pts) d = add(d, scale(sub(p, m.center), 1 / pts.length));
    let f: Frame;
    if (Math.hypot(...d) > 0.05 * m.radius) { d = unit(d); f = frameOf(m.center, unit(crossV(d, Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), scale(d, -1)); }
    else f = frameOf(m.center, [0, 0, 1]);
    f = turnFrame(f, seamAngle(f, pts));
    return sphereSurface(f, m.radius);
  }
  if (m.type === "torus") {
    let f = frameOf(m.center, m.axis);
    f = turnFrame(f, seamAngle(f, pts));
    // round the tube, only as far as the face goes (and a little more): a torus closed both ways — round its axis and
    // round its tube — is a surface SMLib's mesher gives up on for some faces, which then had no triangles at all
    // (holes in the view, and a part "off the mesh" by the hole's size: every round going round a corner, until v0.27)
    const tube = pts.map((q) => tubeAngle(f, m.major, q));
    const phi = widestGap(tube);
    const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    let lo = 2 * Math.PI, hi = 0;
    for (const a of tube) { const d = norm(a - phi); lo = Math.min(lo, d); hi = Math.max(hi, d); }
    const gap = lo + (2 * Math.PI - hi), more = Math.min(0.3, gap / 4);
    if (!(hi > lo) || gap < 0.2) return torusSurface(f, m.major, m.minor, phi, phi + 2 * Math.PI);
    let from = phi + lo - more, to = phi + hi + more;
    if (m.minor >= m.major) {
      // (a lemon — its tube crosses its own axis: only the outside of it, short of where it meets the axis)
      const edge = Math.acos(-m.major / m.minor) - 0.02, mid = (from + to) / 2, turn = Math.round(mid / (2 * Math.PI)) * 2 * Math.PI;
      from = Math.max(from, turn - edge); to = Math.min(to, turn + edge);
      if (!(to > from) || lo + phi < from - 1e-9 || hi + phi > to + 1e-9) return torusSurface(f, m.major, m.minor, phi, phi + 2 * Math.PI);
    }
    return torusSurface(f, m.major, m.minor, from, to);
  }
  throw new Error("surface " + (m as any).type);
}
const crossV = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/**
 * How many times a loop of points goes round the axis through o along a (0 when it doesn't). Points on or near the
 * axis are left out: a cone's tip, where a face's edges meet on the axis, has no angle round it (and, moved a hair off
 * the axis onto the faces round it, any angle at all).
 */
/** a face's own seam: its two corners (one on each rim), the plane through the axis they're on, its angle round the axis
 *  (from frameOf(origin, axis)'s x), and corners added to split a rim that had none */
interface Seam { a: number; b: number; plane: Model; angle: number; extra: number[] }
/**
 * Where each cylinder or cone that goes all the way round its axis, with a rim that isn't level, has its seam: at a mesh
 * corner on one rim and the corner on the other rim nearest it round the axis (moved onto the first's angle: within a
 * tolerance's move), as far round as can be from every corner and hole the face has — one line straight down the
 * surface between them.
 */
function seamCorners(analytic: Map<number, Model>, loops: Map<number, number[][]>, heA: Int32Array, corners: Set<number>, vtx: (v: number) => V3, tol: number): Map<number, Seam> {
  const out = new Map<number, Seam>();
  const eps = Math.max(tol * 2, 1e-3), move = Math.max(10 * tol, 0.05);
  const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const apart = (a: number, b: number) => { const d = Math.abs(norm(a) - norm(b)); return Math.min(d, 2 * Math.PI - d); };
  for (const [r, m] of analytic) {
    if (m.type !== "cylinder" && m.type !== "cone") continue;
    const lps = loops.get(r) ?? [];
    const o = m.type === "cone" ? m.apex : m.origin, f = frameOf(o, m.axis);
    const pts = (lp: number[]) => lp.map((j) => vtx(heA[j]));
    const rims = lps.filter((lp) => winding(pts(lp), o, m.axis) !== 0);
    if (rims.length !== 2) continue;
    const level = (lp: number[]) => { const hs = lp.map((j) => dot(sub(vtx(heA[j]), o), m.axis)); return Math.max(...hs) - Math.min(...hs) <= eps; };
    // (with holes through its side a band won't do either: a rod with a hole across it, a collar with a set screw's)
    if (rims.every(level) && lps.length === 2) continue;
    const polar = (v: number) => { const d = sub(vtx(v), o), x = dot(d, f.x), y = dot(d, f.y); return { a: Math.atan2(y, x), rho: Math.hypot(x, y) }; };
    // (what the seam must keep clear of: every corner of the face, and every point of a hole through its side)
    const avoid: number[] = [];
    for (const lp of lps) for (const j of lp) if (corners.has(heA[j]) || !rims.includes(lp)) avoid.push(polar(heA[j]).a);
    let best: { a: number; b: number; angle: number; clear: number } | null = null;
    const [A, B] = rims;
    const onB = B.map((j) => heA[j]).filter((v) => !corners.has(v)).map((v) => ({ v, ...polar(v) }));
    for (const j of A) {
      const va = heA[j];
      if (corners.has(va)) continue;
      const pa = polar(va);
      let nb: { v: number; a: number; rho: number } | null = null, nd = Infinity;
      for (const q of onB) { const d = apart(q.a, pa.a); if (d < nd) { nd = d; nb = q; } }
      if (!nb || nd * Math.max(nb.rho, 1e-9) > move) continue;
      const clear = Math.min(Infinity, ...avoid.map((x) => apart(x, pa.a)), ...avoid.map((x) => apart(x, nb!.a)));
      if (!best || clear > best.clear) best = { a: va, b: nb.v, angle: pa.a, clear };
    }
    if (!best || best.clear < 1e-3) continue;
    // a rim with no corners of its own gets a second one, across from the seam (a chain round a whole rim has no ends)
    const extra: number[] = [];
    for (const [lp, v] of [[A, best.a], [B, best.b]] as const) {
      if (lp.some((j) => corners.has(heA[j]))) continue;
      let far = -1, fd = -1;
      for (const j of lp) { const d = apart(polar(heA[j]).a, best.angle); if (d > fd && heA[j] !== v) { fd = d; far = heA[j]; } }
      if (far >= 0) extra.push(far);
    }
    const dir = add(scale(f.x, Math.cos(best.angle)), scale(f.y, Math.sin(best.angle)));
    const n: V3 = [m.axis[1] * dir[2] - m.axis[2] * dir[1], m.axis[2] * dir[0] - m.axis[0] * dir[2], m.axis[0] * dir[1] - m.axis[1] * dir[0]];
    out.set(r, { a: best.a, b: best.b, plane: { type: "plane", origin: [o[0], o[1], o[2]], normal: unit(n) } as Model, angle: best.angle, extra });
  }
  return out;
}
/** the surface of a face with its own seam: its cylinder or cone, its parameters starting at the seam's angle */
function seamSurface(m: Model, seam: Seam, pts: V3[]) {
  if (m.type !== "cylinder" && m.type !== "cone") throw new Error("seam surface " + m.type);
  const o = m.type === "cone" ? m.apex : m.origin;
  const f = turnFrame(frameOf(o, m.axis), seam.angle);
  const tan = m.type === "cone" ? Math.tan(m.angle) : 0, r = m.type === "cone" ? 0 : m.radius;
  let [v0, v1] = [Infinity, -Infinity];
  for (const q of pts) { const v = dot(sub(q, f.o), f.z); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
  [v0, v1] = room(v0, v1);
  if (tan) v0 = Math.max(v0, Math.min(1e-6, v1 / 2));
  return coneSurface(f, r, tan, v0, v1);
}

function winding(ps: V3[], o: V3, a: V3): number {
  const f = frameOf(o, a);
  const polar = ps.map((p) => { const d = sub(p, o), x = dot(d, f.x), y = dot(d, f.y); return { r: Math.hypot(x, y), ang: Math.atan2(y, x) }; });
  const far = Math.max(0, ...polar.map((q) => q.r));
  const off = polar.filter((q) => q.r > 0.05 * far);
  if (off.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < off.length; i++) {
    let da = off[(i + 1) % off.length].ang - off[i].ang;
    while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
    total += da;
  }
  return Math.round(total / (2 * Math.PI));
}

export let lastWhy = "";
function analyticFace(m: Model, isThread: boolean, besideThread: boolean, loops: number[][], heA: Int32Array, heB: Int32Array, chains: Chain[], edgeChain: Map<number, [number, number]>,
  segmentEdge: (a: number, b: number) => Edge | null | "SKIP", edgeForward: (a: number, b: number) => boolean, corners: Set<number>, V: Float64Array, F: Int32Array, tris: number[], tol: number,
  at?: (v: number) => V3, seam?: Seam): Omit<Made, "region"> | "empty" | null {
  const vset = new Set<number>(); for (const t of tris) for (let k = 0; k < 3; k++) vset.add(F[3 * t + k]);
  const regionPts: V3[] = [...vset].map((v) => [V[3 * v], V[3 * v + 1], V[3 * v + 2]]);
  // does the surface normal agree with the mesh's outward normal?
  let agreeSum = 0, meshArea = 0;
  for (const t of tris) {
    const a = [V[3 * F[3 * t]], V[3 * F[3 * t] + 1], V[3 * F[3 * t] + 2]] as V3;
    const b = [V[3 * F[3 * t + 1]], V[3 * F[3 * t + 1] + 1], V[3 * F[3 * t + 1] + 2]] as V3;
    const c = [V[3 * F[3 * t + 2]], V[3 * F[3 * t + 2] + 1], V[3 * F[3 * t + 2] + 2]] as V3;
    const n = crossV(sub(b, a), sub(c, a));
    meshArea += Math.hypot(...n) / 2;
    const cen: V3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    agreeSum += dot(fit.normalAt(m, cen), n);
  }
  const agree = agreeSum >= 0;
  const base = { kind: "analytic" as const, meshArea, thread: isThread, beside: besideThread };
  const loopPts = (loop: number[]) => loop.map((j) => (at ? at(heA[j]) : [V[3 * heA[j]], V[3 * heA[j] + 1], V[3 * heA[j] + 2]] as V3));
  // a closed surface with no boundary (a whole ball or torus)
  if (!loops.length) {
    if (m.type !== "sphere" && m.type !== "torus") return (lastWhy = "no loops", null);
    try { return { ...base, spec: { surface: surfaceFor(m, regionPts), reversed: !agree, loops: [] } }; } catch { return (lastWhy = "whole surface", null); }
  }
  // a face that goes all the way round its axis (a band between two rims, a dome on one) is made from its parameters:
  // its own seam, where its surface meets itself, couldn't be trimmed
  const axisOf = m.type === "cylinder" ? [m.origin, m.axis] : m.type === "cone" ? [m.apex, m.axis] : m.type === "torus" ? [m.center, m.axis] : null;
  const wraps = axisOf ? loops.some((lp) => winding(loopPts(lp), axisOf[0] as V3, axisOf[1] as V3) !== 0) : false;
  if (!seam && (wraps || loops.some((lp) => !lp.some((j) => corners.has(heA[j]))))) {
    // (its rims are true circles: where what's beside it runs straight from corner to corner further inside them than edges
    // can be sewn — a square hole under a round countersink, whose corners all lie on a cone — it isn't one)
    for (const lp of loops) {
      const p = loopPts(lp);
      for (let i = 0; i < lp.length; i++) {
        const u = heA[lp[i]], w = heB[lp[i]], ec = edgeChain.get(u < w ? u * K21 + w : w * K21 + u), ch = ec && chains[ec[0]];
        if (!ch || ch.collapsed || (ch.edge && ec[1] > 0)) continue;
        const c = ch.edge, on = c ? [0.25, 0.5, 0.75].map((t) => curveAt(c, c.U[0] + t * (c.U[c.U.length - 1] - c.U[0]))) : [scale(add(p[i], p[(i + 1) % p.length]), 0.5)];
        const off = Math.max(...on.map((q) => Math.abs(fit.distanceP(m, q))));
        if (off > sewingReach(tol)) return (lastWhy = `band: a side ${off.toFixed(3)} inside its rim`, null);
      }
    }
    const f = bandFace(m, loops.map(loopPts), agree, tol, regionPts);
    if (f) return { ...base, spec: f };
    // (its rims aren't level, or something goes through its side: a cone with its tip and a hole across it, a ring or a ball
    // cut askew. Made from its outline like any other, and geom/seams.ts gives it the seam it needs)
    if (m.type === "plane" || m.type === "thread") return (lastWhy = "band", null);
  }
  const ukey = (a: number, b: number) => (a < b ? a * K21 + b : b * K21 + a);
  const out: { curves: Curve[]; senses: number[]; pts: V3[] }[] = [];
  let empty = 0;
  /** for a face with its own seam: which loop starts at which of the seam's corners */
  const rimAt = new Map<number, number>();
  for (let loop of loops) {
    // (a rim of a face with its own seam starts at the seam's corner on it)
    const atSeam = seam ? loop.findIndex((j) => heA[j] === seam.a || heA[j] === seam.b) : -1;
    const starts = atSeam >= 0 ? atSeam : loop.findIndex((j) => corners.has(heA[j]));
    if (atSeam >= 0) rimAt.set(heA[loop[atSeam]], out.length);
    loop = loop.slice(starts).concat(loop.slice(0, starts));
    const curves: Curve[] = [];
    let k = 0;
    while (k < loop.length) {
      const a = heA[loop[k]], b = heB[loop[k]];
      const ec = edgeChain.get(ukey(a, b)); if (!ec) return (lastWhy = "no chain", null);
      const [ci, idx] = ec; const ch = chains[ci];
      const fwd = ch.verts[idx] === a;
      const n = ch.verts.length - 1;
      if (ch.collapsed) { k += n; continue; }
      if (!ch.edge) {
        for (let s = 0; s < n && k < loop.length; s++) {
          const a2 = heA[loop[k]], b2 = heB[loop[k]];
          const e = segmentEdge(a2, b2);
          if (!e) return (lastWhy = "no segment", null);
          if (e !== "SKIP") curves.push(edgeForward(a2, b2) ? e.c : reverse(e.c));
          k++;
        }
      } else { curves.push(fwd ? ch.edge : reverse(ch.edge)); k += n; }
    }
    if (!curves.length) continue;
    // (one or two straight edges enclose nothing: a sliver whose sides came out the same line, there and back. Made a
    // face, it's a shell of its own with an edge left open, and the solid doesn't read back from its STEP — v0.26)
    if (curves.length <= 2 && curves.every((c) => c.p === 1 && c.P.length === 6)) { empty++; continue; }
    const pts: V3[] = [];
    for (const c of curves) for (let i = 0; i < c.P.length / 3; i++) pts.push([c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]]);
    out.push({ curves, senses: curves.map(() => 1), pts });
  }
  if (!out.length && empty) return "empty";
  if (!out.length) return (lastWhy = "no curves", null);
  if (seam) {
    // one loop: round one rim from the seam's corner on it, down the seam, round the other rim, back up the seam; the
    // other loops (holes through the side) as they are. The surface's own seam is the seam's line
    const ia = rimAt.get(seam.a), ib = rimAt.get(seam.b);
    if (ia === undefined || ib === undefined || ia === ib) return (lastWhy = "seam rims", null);
    const pa = at ? at(seam.a) : [V[3 * seam.a], V[3 * seam.a + 1], V[3 * seam.a + 2]] as V3;
    const pb = at ? at(seam.b) : [V[3 * seam.b], V[3 * seam.b + 1], V[3 * seam.b + 2]] as V3;
    if (dist(pa, pb) < 1e-6) return (lastWhy = "seam length", null);
    const down = lineCurve(pa, pb), up = lineCurve(pb, pa);
    const curves = [...out[ia].curves, down, ...out[ib].curves, up];
    const holes = out.filter((_, i) => i !== ia && i !== ib);
    let surface;
    try { surface = seamSurface(m, seam, [...regionPts, ...out.flatMap((l) => l.pts)]); } catch { return (lastWhy = "seam surface", null); }
    return { ...base, spec: { surface, reversed: !agree, loops: [{ curves, senses: curves.map(() => 1) }, ...holes.map((l) => ({ curves: l.curves, senses: l.senses }))] } };
  }
  // the outer loop first: the one reaching furthest
  const reach = (l: { pts: V3[] }) => { const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity]; for (const q of l.pts) for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q[i]); hi[i] = Math.max(hi[i], q[i]); } return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]); };
  out.sort((a, b) => reach(b) - reach(a));
  let surface;
  try { surface = surfaceFor(m, [...regionPts, ...out.flatMap((l) => l.pts)]); } catch { return (lastWhy = "surface", null); }
  return { ...base, spec: { surface, reversed: !agree, loops: out.map((l) => ({ curves: l.curves, senses: l.senses })) } };
}

/**
 * A face that goes all the way round its axis, made from its parameters: a band of a cylinder, cone, ball or torus
 * between two rims square to its axis, or a dome (of a ball, or a cone's tip) inside one. `rims`: each boundary loop's
 * points (where its corners went: a thread's edge goes out to its crest).
 */
function bandFace(m: Model, rims: V3[][], agree: boolean, tol: number, regionPts: V3[]): FaceSpec | null {
  const B = (...x: any[]) => { if ((globalThis as any).BREPDBG) console.log("   band:", ...x); };
  const whole = (surface: ReturnType<typeof coneSurface>): FaceSpec => ({ surface, reversed: !agree, loops: [] });
  const level = (ps: V3[], h: (q: V3) => number, eps: number) => { const hs = ps.map(h); return Math.max(...hs) - Math.min(...hs) <= eps ? hs.reduce((a, b) => a + b, 0) / hs.length : null; };
  const eps = Math.max(tol * 2, 1e-3);
  if (m.type === "cylinder" || m.type === "cone") {
    const o = m.type === "cone" ? m.apex : m.origin, f = frameOf(o, m.axis);
    const vOf = (q: V3) => dot(sub(q, o), m.axis);
    const vs: number[] = [];
    for (const r of rims) { const v = level(r, vOf, eps); if (v === null) { B("rim not level"); return null; } vs.push(v); }
    vs.sort((a, b) => a - b);
    const tan = m.type === "cone" ? Math.tan(m.angle) : 0, r0 = m.type === "cone" ? 0 : m.radius;
    if (rims.length === 2) { if (vs[1] - vs[0] < 1e-6) return null; return whole(coneSurface(f, r0, tan, vs[0], vs[1])); }
    // a cone's tip: from the apex to the rim (the region on the apex's side of it)
    if (rims.length === 1 && m.type === "cone") {
      const side = regionPts.reduce((s, q) => s + vOf(q), 0) / regionPts.length;
      if (!(side < vs[0])) return null;
      return whole(coneSurface(f, 0, tan, 0, vs[0]));
    }
    return null;
  }
  if (m.type === "torus") {
    if (rims.length !== 2) return null;
    const f = frameOf(m.center, m.axis);
    const phis: number[] = [];
    for (const r of rims) { const p = level(r, (q) => tubeAngle(f, m.major, q), eps / Math.max(m.minor, 1e-9)); if (p === null) { B("torus rim not level"); return null; } phis.push(p); }
    // round the tube from one rim to the other, the way the face goes
    const mid = regionPts.map((q) => tubeAngle(f, m.major, q));
    const norm = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const inside = (a: number, b: number) => mid.filter((x) => norm(x - a) < norm(b - a)).length;
    let [a, b] = phis;
    if (inside(b, a) > inside(a, b)) [a, b] = [b, a];
    let span = norm(b - a); if (span < 1e-6) span = 2 * Math.PI;
    return whole(torusSurface(f, m.major, m.minor, a, a + span));
  }
  if (m.type === "sphere") {
    // the rims' plane (Newell's, from the first), turned towards the face
    const ps = rims[0];
    if (ps.length < 6) return null;
    let c0: V3 = [0, 0, 0]; for (const p of ps) c0 = add(c0, scale(p, 1 / ps.length));
    let n: V3 = [0, 0, 0];
    for (let i = 0; i < ps.length; i++) { const a = ps[i], b = ps[(i + 1) % ps.length]; n = add(n, [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]); }
    if (Math.hypot(...n) < 1e-12) return null;
    n = unit(n);
    const f = frameOf(m.center, n);
    const lat = (q: V3) => Math.asin(Math.max(-1, Math.min(1, dot(sub(q, m.center), n) / m.radius)));
    const lats: number[] = [];
    for (const r of rims) { const l = level(r, lat, eps / m.radius); if (l === null) { B("ball rim not level"); return null; } lats.push(l); }
    const side = regionPts.reduce((s, q) => s + lat(q), 0) / regionPts.length;
    if (rims.length === 1) return side > lats[0] ? whole(sphereSurface(f, m.radius, lats[0], Math.PI / 2)) : whole(sphereSurface(f, m.radius, -Math.PI / 2, lats[0]));
    if (rims.length === 2) { lats.sort((a, b) => a - b); return whole(sphereSurface(f, m.radius, lats[0], lats[1])); }
  }
  return null;
}
