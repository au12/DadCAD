// Rebuild a B-rep solid from a segmented mesh (ported from Unfacet's brep.py, using the OpenCascade classes DadCAD's
// build has). Analytic regions become faces on true planes / cylinders / cones / spheres / tori, trimmed by edges on the
// intersection of neighbouring surfaces; freeform (and failed) regions become flat facets sharing their edges, so every
// body closes into a solid. Faces are joined into shells, sewn where a fix-up re-cut an edge, and closed into solids.
import * as fit from "./fit";
import type { Model } from "./fit";
import { type V3, add, dist, dot, fitCircle2d, perpBasis, scale, sub, unit } from "./la";

type OC = any;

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
  /** how long to spend fitting smooth patches, ms */
  patchMs?: number;
  /** regions known not to make a face: facets from the start */
  discarded?: Iterable<number>;
}
export interface BuildResult {
  shape: any | null;
  solids: number;
  /** pieces that wouldn't close into a solid (kept as shells) */
  open: number;
  /** regions rebuilt as flat facets because their face couldn't be made */
  discarded: Set<number>;
  valid: boolean;
  /** freeform regions that came back as one smooth patch each */
  patched: number;
}

const ANALYTIC = new Set(["plane", "cylinder", "cone", "sphere", "torus", "thread"]);
const K21 = 0x200000;

export function build(oc: OC, inp: BuildInput, progress?: (f: number) => void): BuildResult {
  // (faces already known not to build — from an earlier build of the same part — are facets from the start)
  const discarded = new Set<number>(inp.discarded ?? []);
  let res: ReturnType<typeof buildOnce> | null = null;
  // freeform regions that aren't one simple patch (a band round a part, a plate with holes) are cut into pieces
  // that are, and the solid built again
  let L = inp.L;
  const models = new Map(inp.models);
  let nextLabel = Math.max(0, ...inp.models.keys()) + 1;
  // neighbouring freeform regions are one surface: start from the biggest pieces and cut them only where needed
  if (inp.patches !== false) { L = mergeFreeform(inp.F, L, models); }
  const cache = new Map<string, any>();
  // smooth patches get a time budget; past it, what's left comes back as facets
  (cache as any).until = Date.now() + (inp.patchMs ?? 20000);
  let splits = 0;
  const curveFree = new Set<number>();
  if (inp.patches !== false) {
    const n = new Map<number, number>();
    for (let t = 0; t < L.length; t++) if (!models.get(L[t])) n.set(L[t], (n.get(L[t]) ?? 0) + 1);
    for (const [r, k] of n) if (k >= 12) curveFree.add(r);
  }
  for (let attempt = 0; attempt < 14; attempt++) {
    const tA = Date.now();
    res = buildOnce(oc, { ...inp, L, models, curveFree }, discarded, cache, splits < 7);
    if ((globalThis as any).BREPDBG) console.log("  brep: attempt", attempt, Date.now() - tA, "ms; failed", res.failed.size, "split", res.split.length, "curveFailed", res.curveFailed.length, "patched", res.patched, "facets", res.facets);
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
    break;
  }
  if (((globalThis as any).DBG || (globalThis as any).BREPDBG)) console.log("  brep: done — facets", res!.facets, "max", inp.maxFacets, "patched", res!.patched, "solids", res!.solids, "open", res!.open, "valid", res!.valid, "split left", res!.split.length, "curve left", res!.curveFailed.length, "shape", !!res!.shape);
  if (inp.maxFacets !== undefined && res!.facets > inp.maxFacets) return { shape: null, solids: 0, open: 0, discarded, valid: false, patched: 0 };
  return { shape: res!.shape, solids: res!.solids, open: res!.open, discarded, valid: res!.valid, patched: res!.patched };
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

interface Chain { verts: number[]; key: [number, number]; pts: V3[]; edge: any | null; collapsed: boolean; poly: boolean }

/** join every run of touching freeform (unfitted) regions into one label */
function mergeFreeform(F: Int32Array, L0: Int32Array, models: Map<number, Model | null>): Int32Array {
  const L = Int32Array.from(L0), nt = L.length;
  const free = (l: number) => !models.get(l);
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

function buildOnce(oc: OC, inp: BuildInput, discarded: Set<number>, cache: Map<string, any> = new Map(), canSplit = false) {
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
  for (const c of corners) for (const e of vinc.get(c)!) if (!visited.has(e)) { const w = walk(c, e); chains.push({ verts: w.seq, key: w.key, pts: [], edge: null, collapsed: false, poly: false }); }
  for (const e of bedges.keys()) {
    if (visited.has(e)) continue;
    // a closed loop without corners: split it in two halves
    const w = walk(Math.floor(e / K21), e);
    const seq = w.seq;
    if (seq[seq.length - 1] === seq[0] && seq.length > 3) {
      const h = Math.floor(seq.length / 2);
      corners.add(seq[0]); corners.add(seq[h]);
      chains.push({ verts: seq.slice(0, h + 1), key: w.key, pts: [], edge: null, collapsed: false, poly: false });
      chains.push({ verts: seq.slice(h), key: w.key, pts: [], edge: null, collapsed: false, poly: false });
    } else chains.push({ verts: seq, key: w.key, pts: [], edge: null, collapsed: false, poly: false });
  }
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
  for (const v of corners) {
    const labs = vlabs.get(v)!;
    const ms = [...labs].filter(isAn).map((r) => analytic.get(r)!);
    const p0 = vtx(v);
    let q = fit.projectMulti(ms, p0);
    const mm = allowed(labs);
    if (!q.every(Number.isFinite) || dist(q, p0) > mm) {
      q = ms.length ? fit.project(ms[0], p0) : p0;
      if (dist(q, p0) > mm) q = p0;
      for (const r of labs) if (isAn(r) && Math.abs(fit.distanceP(analytic.get(r)!, q)) > tol * 2) failed.add(r);
    }
    pos.set(v, q);
  }
  for (const ch of chains) {
    const ms = ch.key.filter(isAn).map((r) => analytic.get(r)!);
    const mm = allowed(ch.key);
    for (let i = 1; i < ch.verts.length - 1; i++) {
      const v = ch.verts[i], p0 = vtx(v);
      let q = fit.projectMulti(ms, p0);
      if (!q.every(Number.isFinite) || dist(q, p0) > mm) {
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
  // ---- topological vertices and edges
  const gp = (p: ArrayLike<number>) => new oc.gp_Pnt(p[0], p[1], p[2]);
  const tvert = new Map<number, any>();
  const tv = (v: number) => {
    const r = root(v);
    let x = tvert.get(r);
    if (!x) { x = new oc.BRepBuilderAPI_MakeVertex(gp(P(r))).Vertex(); tvert.set(r, x); }
    return x;
  };
  const segEdge = new Map<number, any>();
  /** the straight edge between two mesh vertices, shared by every face that uses it; null when they're one vertex */
  const segmentEdge = (a: number, b: number) => {
    const ra = root(a), rb = root(b);
    if (ra === rb) return "SKIP";
    const k = ukey(ra, rb);
    let e = segEdge.get(k);
    if (e === undefined) {
      try { const mk = new oc.BRepBuilderAPI_MakeEdge(tv(Math.min(ra, rb)), tv(Math.max(ra, rb))); e = mk.IsDone() ? mk.Edge() : null; } catch { e = null; }
      segEdge.set(k, e);
    }
    return e;
  };
  const edgeForward = (a: number, b: number) => root(a) < root(b);
  const tolE = Math.max(tol * 0.25, 1e-4);
  for (const ch of chains) {
    if (ch.collapsed || ch.poly || ch.pts.length === 2) continue;
    const e = curveEdge(oc, ch.pts, tv(ch.verts[0]), tv(ch.verts[ch.verts.length - 1]), tolE);
    if (!e) ch.poly = true; else ch.edge = e;
  }

  TT("topo-edges");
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

  TT("loops");
  // ---- faces
  const regionTris = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) (regionTris.get(L[t]) ?? regionTris.set(L[t], []).get(L[t])!).push(t);
  const facesBy = new Map<number, Map<number, any[]>>(); // solid → shell piece → faces
  let patched = 0, facets = 0;
  const split: number[] = [], curveFailed: number[] = [];
  const addFace = (t: number, f: any) => {
    const s = inp.solidOf[t], c = inp.shellOf[t];
    let m = facesBy.get(s); if (!m) { m = new Map(); facesBy.set(s, m); }
    (m.get(c) ?? m.set(c, []).get(c)!).push(f);
  };
  for (const [r, tris] of regionTris) {
    if (isAn(r)) {
      const face = analyticFace(oc, analytic.get(r)!, inp.models.get(r)!.type === "thread", besideThread.has(r), loops.get(r) ?? [], heA, heB, chains, edgeChain, segmentEdge, edgeForward, corners, V, F, tris, tol, P);
      if (!face) { if ((globalThis as any).BREPDBG) console.log("   face", r, inp.models.get(r)!.type, "failed at", lastWhy); failed.add(r); continue; }
      addFace(tris[0], face);
    } else {
      // freeform: one smooth patch through the region's points, bounded by its edges — when it follows the mesh
      // closely; else (or with holes in it) flat facets, as before
      let patch: { face: any } | { why: "loops" | "fit" | "fail" } | null = null;
      if (inp.patches !== false && tris.length >= 12) {
        // the same region (same triangles) as last round: the same answer
        const curved = inp.curveFree?.has(r) ?? false;
        const key = `${r}:${tris.length}:${tris[0]}:${tris[tris.length - 1]}:${curved ? "c" : "s"}`;
        // a patch that took is used again while its boundary is where it was (the shell is sewn, so it needn't share
        // this round's edges): building it again is the slow part of a round
        let at = "";
        for (const lp of loops.get(r) ?? []) for (const j of lp) { const q = P(heA[j]); at += `${q[0].toFixed(5)},${q[1].toFixed(5)},${q[2].toFixed(5)};`; }
        const okKey = `${key}|${hashStr(at)}`;
        // (and from an earlier build of this part: the same face, with the same boundary, takes the same patch)
        const anyKey = `${r}:${tris.length}:${curved ? "c" : "s"}|${hashStr(at)}`;
        patch = cache.get(okKey) ?? cache.get(key) ?? patchesMade.get(anyKey) ?? (Date.now() > ((cache as any).until ?? Infinity) ? { why: "fail" as const } : patchFace(oc, loops.get(r) ?? [], heA, heB, segmentEdge, P, tris, F, tol, inp.scale ?? 0, baseMove, { chains, edgeChain, corners, edgeForward }));
        if (patch && "why" in patch) cache.set(key, patch);
        else if (patch) { cache.set(okKey, patch); patchesMade.set(anyKey, patch); }
      }
      if (patch && "face" in patch) { patched++; addFace(tris[0], patch.face); continue; }
      // curved sides but no patch: its sides can't be facets' edges — build it again with mesh-segment sides
      if (inp.curveFree?.has(r)) { curveFailed.push(r); continue; }
      // not one simple, close-fitting patch: cut it in two and try the pieces (no point building facets for it now)
      if (canSplit && patch && "why" in patch && patch.why !== "fail" && tris.length >= 24) { split.push(r); continue; }
      facets += tris.length;
      for (const t of tris) {
        const a = F[3 * t], b = F[3 * t + 1], c = F[3 * t + 2];
        const es = [segmentEdge(a, b), segmentEdge(b, c), segmentEdge(c, a)];
        if (es.some((e) => !e || e === "SKIP")) continue;
        try {
          const mw = new oc.BRepBuilderAPI_MakeWire();
          [[a, b], [b, c], [c, a]].forEach(([u, w], k) => mw.Add(edgeForward(u, w) ? es[k] : oc.TopoDS.Edge(es[k].Reversed())));
          const f = facet(oc, mw.Wire(), P(a), P(b), P(c));
          if (f) addFace(t, f);
        } catch { /* a degenerate sliver */ }
      }
    }
  }
  if ([...failed].some((r) => !discarded.has(r)) || split.length || curveFailed.length) return { shape: null, failed, solids: 0, open: 0, valid: false, patched, facets, split, curveFailed };

  TT("faces");
  // ---- shells and solids
  const builder = new oc.TopoDS_Builder();
  const comp = new oc.TopoDS_Compound(); builder.MakeCompound(comp);
  let solids = 0, open = 0;
  for (const pieces of facesBy.values()) {
    const shells: any[] = [];
    for (const faces of pieces.values()) { const sh = closeShell(oc, faces, tol); if (sh) shells.push(sh); }
    if (!shells.length) continue;
    shells.sort((a, b) => bboxVolume(oc, b) - bboxVolume(oc, a));
    const sol = trySolid(oc, shells) ?? (shells.length > 1 ? trySolid(oc, shells.slice(0, 1)) : null);
    if (sol) { builder.Add(comp, sol); solids++; }
    else { for (const sh of shells) builder.Add(comp, sh); open++; }
  }
  let valid = false;
  try { valid = new oc.BRepCheck_Analyzer(comp, true, false).IsValid(); } catch { /* */ }
  return { shape: comp, failed, solids, open, valid, patched, facets, split, curveFailed };
}

/**
 * A smooth surface for a freeform region (one boundary loop): OpenCascade's plate filling, held to the region's
 * boundary edges and passing near its inner mesh points. Only kept if it stays within a small distance of every
 * mesh point it was given, and meets its boundary — otherwise null (the region is rebuilt as facets).
 */
function patchFace(oc: OC, loops: number[][], heA: Int32Array, heB: Int32Array, segmentEdge: (a: number, b: number) => any, P: (v: number) => V3, tris: number[], F: Int32Array, tol: number, size: number, moved: number,
  cv?: { chains: Chain[]; edgeChain: Map<number, [number, number]>; corners: Set<number>; edgeForward: (a: number, b: number) => boolean }): { face: any } | { why: "loops" | "fit" | "fail" } {
  const dbg = ((globalThis as any).DBG || (globalThis as any).BREPDBG);
  const why = (w: "loops" | "fit" | "fail", m: string) => { if (dbg) console.log(`  patch (${tris.length} tris): ${m}`); return { why: w }; };
  if (loops.length !== 1) return why("loops", `${loops.length} loops`);
  const loop = loops[0];
  if (loop.length < 3) return why("fail", "tiny loop");
  // (what matters is how many curves bound it, not how finely the mesh cut them: a FreeCAD export at its finest
  // has hundreds of mesh edges round a small corner blend that's still three curves)
  if (tris.length > 60000) return why("loops", "too big for one patch");
  // its boundary: the curves the analytic faces round it use (one edge per curve), mesh segments where there's none
  let edges: any[] | null = cv ? chainEdges(oc, loop, heA, heB, cv.chains, cv.edgeChain, cv.corners, segmentEdge, cv.edgeForward) : null;
  if (!edges) {
    edges = [];
    for (const i of loop) { const e = segmentEdge(heA[i], heB[i]); if (e === "SKIP") continue; if (!e) return why("fail", "no edge"); edges.push(e); }
  }
  if (edges.length < 3 && !(edges.length >= 1 && cv)) return why("fail", "few edges");
  if (edges.length > 48) {
    if (((globalThis as any).DBG || (globalThis as any).BREPDBG) && cv) {
      const ukey = (a: number, b: number) => (a < b ? a * K21 + b : b * K21 + a);
      const cs = new Map<number, number>(); let nochain = 0;
      for (const i of loop) { const ec = cv.edgeChain.get(ukey(heA[i], heB[i])); if (!ec) nochain++; else cs.set(ec[0], (cs.get(ec[0]) ?? 0) + 1); }
      console.log("   loop", loop.length, "corners on loop", loop.filter((j) => cv.corners.has(heA[j])).length, "nochain", nochain, "chains", [...cs].map(([c, n]) => `${n}${cv.chains[c].edge ? "E" : cv.chains[c].poly ? "P" : cv.chains[c].collapsed ? "C" : "?"}`).join(" "));
    }
    return why("loops", "too many edges for one patch");
  }
  const onEdge = new Set<number>(); for (const i of loop) { onEdge.add(heA[i]); onEdge.add(heB[i]); }
  const inner: number[] = [];
  const seen = new Set<number>();
  for (const t of tris) for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; if (!seen.has(v)) { seen.add(v); if (!onEdge.has(v)) inner.push(v); } }
  if (!inner.length) return why("fail", "no inside");
  // close to the mesh: within what its edges may already have moved (onto the surfaces round it), a little more on
  // big sculpted parts
  const allow = Math.max(10 * tol, 1.6 * moved, size * 0.0015);
  const gp = (p: V3) => new oc.gp_Pnt(p[0], p[1], p[2]);
  try {
    // (curved sides — one edge per side — need more points along each to hold the surface to them)
    const mf = cv ? new oc.BRepOffsetAPI_MakeFilling(3, 30, 2, false, 1e-5, Math.max(tol, 1e-4), 0.05, 0.1, 8, 9) : new oc.BRepOffsetAPI_MakeFilling(3, 10, 1, false, 1e-5, Math.max(tol, 1e-4), 0.05, 0.1, 6, 6);
    for (const e of edges) mf.Add(e, oc.GeomAbs_Shape.GeomAbs_C0, true);
    const step = Math.max(1, Math.ceil(inner.length / (cv ? 160 : 60)));
    for (let k = 0; k < inner.length; k += step) mf.Add(gp(P(inner[k])));
    mf.Build(new oc.Message_ProgressRange());
    if (!mf.IsDone()) return why("fit", "filling failed");
    if (mf.G0Error() > allow) return why("fit", `edge error ${mf.G0Error()}`);
    const face = oc.TopoDS.Face(mf.Shape());
    // does it follow the mesh? every inner point (up to a few hundred) within `allow` of the patch
    const dss = new oc.BRepExtrema_DistShapeShape();
    dss.LoadS1(face);
    const check = Math.max(1, Math.ceil(inner.length / 300));
    for (let k = Math.floor(check / 2); k < inner.length; k += check) {
      const vtx = new oc.BRepBuilderAPI_MakeVertex(gp(P(inner[k]))).Vertex();
      dss.LoadS2(vtx); dss.Perform();
      if (!dss.IsDone() || dss.Value() > allow) return why("fit", `off the mesh by ${dss.Value()}`);
    }
    return { face };
  } catch (e) { return why("fit", "threw " + e); }
}

/** a boundary loop as edges, one per curve where the curve was built (as analytic faces take them); null if not */
function chainEdges(oc: OC, loop0: number[], heA: Int32Array, heB: Int32Array, chains: Chain[], edgeChain: Map<number, [number, number]>, corners: Set<number>,
  segmentEdge: (a: number, b: number) => any, edgeForward: (a: number, b: number) => boolean): any[] | null {
  const ukey = (a: number, b: number) => (a < b ? a * K21 + b : b * K21 + a);
  const starts = loop0.findIndex((j) => corners.has(heA[j]));
  if (starts < 0) return null;
  const loop = loop0.slice(starts).concat(loop0.slice(0, starts));
  const edges: any[] = [];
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
        if (e !== "SKIP") edges.push(edgeForward(a2, b2) ? e : oc.TopoDS.Edge(e.Reversed()));
        k++;
      }
    } else { edges.push(fwd ? ch.edge : oc.TopoDS.Edge(ch.edge.Reversed())); k += n; }
  }
  return edges;
}

function facet(oc: OC, wire: any, p0: V3, p1: V3, p2: V3) {
  const n = cross3(sub(p1, p0), sub(p2, p0));
  const l = Math.hypot(n[0], n[1], n[2]);
  if (l < 1e-14) { const mf = new oc.BRepBuilderAPI_MakeFace(wire, true); return mf.IsDone() ? mf.Face() : null; }
  const pl = new oc.gp_Pln(new oc.gp_Pnt(p0[0], p0[1], p0[2]), new oc.gp_Dir(n[0] / l, n[1] / l, n[2] / l));
  const mf = new oc.BRepBuilderAPI_MakeFace(pl, wire, false);
  return mf.IsDone() ? mf.Face() : null;
}
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** a line, circular arc or B-spline through the chain points, between the given vertices */
function curveEdge(oc: OC, P: V3[], v1: any, v2: any, tolE: number): any | null {
  const p0 = P[0], p1 = P[P.length - 1];
  const d = sub(p1, p0), Lc = Math.hypot(d[0], d[1], d[2]);
  try {
    if (Lc > 1e-9) {
      const u = scale(d, 1 / Lc);
      let dev = 0;
      for (const p of P) { const o = sub(p, p0); const t = dot(o, u); dev = Math.max(dev, Math.hypot(o[0] - u[0] * t, o[1] - u[1] * t, o[2] - u[2] * t)); }
      if (dev < tolE) { const mk = new oc.BRepBuilderAPI_MakeEdge(v1, v2); return mk.IsDone() ? mk.Edge() : null; }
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
          if (dev < tolE) {
            const mid = P[Math.floor(P.length / 2)];
            const arc = new oc.GC_MakeArcOfCircle(new oc.gp_Pnt(...p0), new oc.gp_Pnt(...mid), new oc.gp_Pnt(...p1));
            if (arc.IsDone()) { const mk = new oc.BRepBuilderAPI_MakeEdge(arc.Value(), v1, v2); if (mk.IsDone()) return mk.Edge(); }
          }
        }
      }
    }
    // (repeated points — a fine mesh's chain projected onto its surfaces can bunch up — wreck the spline's spacing)
    // a boundary that zig-zags over a fine mesh's triangles (along a tangent seam, say) steps back and forth along
    // the curve; a spline made to pass through every one of those points loops. Keep points a decent step apart
    let len = 0; for (let i = 1; i < P.length; i++) len += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]);
    // and evenly: a long straight run then a tight turn, spaced as the mesh had them, makes the spline overshoot
    const N = Math.max(8, Math.min(64, Math.ceil(len / Math.max(4 * tolE, 0.02))));
    let pts: V3[] = [P[0]];
    { let acc = 0, seg = 0, segL = 0; const target = (k: number) => (len * k) / N;
      const cum: number[] = [0]; for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]));
      for (let k = 1; k < N; k++) {
        const t = target(k); while (seg + 1 < P.length - 1 && cum[seg + 1] < t) seg++;
        segL = cum[seg + 1] - cum[seg]; acc = segL > 0 ? (t - cum[seg]) / segL : 0;
        const a = P[seg], b = P[seg + 1]; pts.push([a[0] + (b[0] - a[0]) * acc, a[1] + (b[1] - a[1]) * acc, a[2] + (b[2] - a[2]) * acc]);
      }
      pts.push(P[P.length - 1]); }
    if (pts.length > 200) { const idx = new Set<number>(); for (let i = 0; i < 200; i++) idx.add(Math.round((i * (pts.length - 1)) / 199)); pts = [...idx].sort((a, b) => a - b).map((i) => pts[i]); }
    const arr = new oc.NCollection_Array1_gp_Pnt(1, pts.length);
    pts.forEach((q, i) => arr.SetValue(i + 1, new oc.gp_Pnt(q[0], q[1], q[2])));
    const api = new oc.GeomAPI_PointsToBSpline(arr, 2, 8, oc.GeomAbs_Shape.GeomAbs_C2, tolE * 0.5);
    if (!api.IsDone()) { if (((globalThis as any).DBG || (globalThis as any).BREPDBG)) console.log("   spline not done pts", P.length, "kept", pts.length); return null; }
    // a spline can pass through every point and still swing wildly between them: check it stays by the chain
    const crv = api.Curve();
    const c = typeof crv.get === "function" ? crv.get() : crv;
    const u0 = c.FirstParameter(), u1 = c.LastParameter();
    // (measured against the chain's straight segments, so a true curve's sag between points is allowed for)
    let maxStep = 0; for (let i = 1; i < P.length; i++) maxStep = Math.max(maxStep, Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]));
    const lim = Math.max(10 * tolE, 0.02, 0.2 * maxStep);
    for (let i = 0; i <= 64; i++) {
      const q = c.Value(u0 + ((u1 - u0) * i) / 64);
      const dd = distToPolyline([q.X(), q.Y(), q.Z()], P);
      if (dd > lim) { if (((globalThis as any).DBG || (globalThis as any).BREPDBG)) { const sp = P.slice(1).map((q, i) => Math.hypot(q[0] - P[i][0], q[1] - P[i][1], q[2] - P[i][2])); console.log("   spline off its chain by", dd.toFixed(4), "pts", P.length, "len", len.toFixed(3), "steps", sp.map((x) => x.toFixed(3)).join(" ")); } return null; }
    }
    const mk = new oc.BRepBuilderAPI_MakeEdge(crv, v1, v2);
    return mk.IsDone() ? mk.Edge() : null;
  } catch (e) { if (((globalThis as any).DBG || (globalThis as any).BREPDBG)) console.log("   curveEdge threw", String(e).slice(0, 80)); return null; }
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

/** x direction of a surface frame that puts the parametric seam away from the region */
function seamDir(axis: V3, center: V3, pts: V3[]): V3 | null {
  let m: V3 = [0, 0, 0]; let n = 0;
  for (const p of pts) {
    const v = sub(p, center); const h = dot(v, axis);
    const r = sub(v, scale(axis, h)); const l = Math.hypot(r[0], r[1], r[2]);
    if (l > 1e-12) { m = add(m, scale(r, 1 / l)); n++; }
  }
  if (!n) return null;
  m = scale(m, 1 / n);
  if (Math.hypot(m[0], m[1], m[2]) < 0.05) return null; // full revolution: a seam is unavoidable
  const x = scale(unit(m), -1);
  return unit(sub(x, scale(axis, dot(x, axis))));
}
function ax3(oc: OC, o: V3, a: V3, x: V3 | null) {
  const P = new oc.gp_Pnt(o[0], o[1], o[2]), A = new oc.gp_Dir(a[0], a[1], a[2]);
  if (!x || Math.hypot(...x) < 1e-9) return new oc.gp_Ax3(P, A);
  return new oc.gp_Ax3(P, A, new oc.gp_Dir(x[0], x[1], x[2]));
}

function makeSurface(oc: OC, m: Model, pts: V3[]): { surf: any; pln?: any; vOf?: (p: V3) => number } {
  if (m.type === "plane") return { surf: null, pln: new oc.gp_Pln(new oc.gp_Pnt(...m.origin), new oc.gp_Dir(...m.normal)) };
  if (m.type === "cylinder") {
    const x = seamDir(m.axis, m.origin, pts);
    return { surf: new oc.Geom_CylindricalSurface(ax3(oc, m.origin, m.axis, x), m.radius), vOf: (p) => dot(sub(p, m.origin), m.axis) };
  }
  if (m.type === "sphere") {
    let d: V3 = [0, 0, 0]; for (const p of pts) d = add(d, scale(sub(p, m.center), 1 / pts.length));
    if (Math.hypot(...d) > 0.05 * m.radius) {
      d = unit(d);
      const z = unit(cross3(d, Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
      return { surf: new oc.Geom_SphericalSurface(ax3(oc, m.center, z, scale(d, -1)), m.radius) };
    }
    return { surf: new oc.Geom_SphericalSurface(ax3(oc, m.center, [0, 0, 1], null), m.radius) };
  }
  if (m.type === "torus") {
    const x = seamDir(m.axis, m.center, pts) ?? perpBasis(m.axis)[0];
    const prim = new oc.BRepPrimAPI_MakeTorus(new oc.gp_Ax2(new oc.gp_Pnt(...m.center), new oc.gp_Dir(...m.axis), new oc.gp_Dir(...x)), m.major, m.minor).Shape();
    const ex = new oc.TopExp_Explorer(prim, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    return { surf: oc.BRep_Tool.Surface(oc.TopoDS.Face(ex.Current())) };
  }
  if (m.type === "cone") {
    const hs = pts.map((p) => dot(sub(p, m.apex), m.axis)).sort((a, b) => a - b);
    const h = Math.max(hs[Math.floor(hs.length / 2)], 1e-3);
    const loc = add(m.apex, scale(m.axis, h));
    const x = seamDir(m.axis, m.apex, pts);
    const surf = new oc.Geom_ConicalSurface(ax3(oc, loc, m.axis, x), m.angle, h * Math.tan(m.angle));
    return { surf, vOf: (p) => (dot(sub(p, m.apex), m.axis) - h) / Math.cos(m.angle) };
  }
  throw new Error("surface " + (m as any).type);
}

export let lastWhy = "";
function analyticFace(oc: OC, m: Model, isThread: boolean, besideThread: boolean, loops: number[][], heA: Int32Array, heB: Int32Array, chains: Chain[], edgeChain: Map<number, [number, number]>,
  segmentEdge: (a: number, b: number) => any, edgeForward: (a: number, b: number) => boolean, corners: Set<number>, V: Float64Array, F: Int32Array, tris: number[], tol: number,
  at?: (v: number) => V3): any | null {
  const vset = new Set<number>(); for (const t of tris) for (let k = 0; k < 3; k++) vset.add(F[3 * t + k]);
  const regionPts: V3[] = [...vset].map((v) => [V[3 * v], V[3 * v + 1], V[3 * v + 2]]);
  let S: ReturnType<typeof makeSurface>;
  try { S = makeSurface(oc, m, regionPts); } catch { return (lastWhy = "L668", null); }
  // does the surface normal agree with the mesh's outward normal?
  let agreeSum = 0, meshArea = 0;
  for (const t of tris) {
    const a = [V[3 * F[3 * t]], V[3 * F[3 * t] + 1], V[3 * F[3 * t] + 2]] as V3;
    const b = [V[3 * F[3 * t + 1]], V[3 * F[3 * t + 1] + 1], V[3 * F[3 * t + 1] + 2]] as V3;
    const c = [V[3 * F[3 * t + 2]], V[3 * F[3 * t + 2] + 1], V[3 * F[3 * t + 2] + 2]] as V3;
    const n = cross3(sub(b, a), sub(c, a));
    meshArea += Math.hypot(...n) / 2;
    const cen: V3 = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
    agreeSum += dot(fit.normalAt(m, cen), n);
  }
  const agree = agreeSum >= 0;
  const ukey = (a: number, b: number) => (a < b ? a * K21 + b : b * K21 + a);
  const wires: any[] = [];
  for (let loop of loops) {
    const starts = loop.findIndex((j) => corners.has(heA[j]));
    // (a boundary with no corner on it at all: a plain band between two rims is made from its parameters)
    if (starts < 0) return bandFace(oc, m, S, loops, heA, V, agree, tol, at, regionPts) ?? (lastWhy = "L685", null);
    loop = loop.slice(starts).concat(loop.slice(0, starts));
    const edges: any[] = [];
    let k = 0;
    while (k < loop.length) {
      const a = heA[loop[k]], b = heB[loop[k]];
      const ec = edgeChain.get(ukey(a, b)); if (!ec) return (lastWhy = "L691", null);
      const [ci, idx] = ec; const ch = chains[ci];
      const fwd = ch.verts[idx] === a;
      const n = ch.verts.length - 1;
      if (ch.collapsed) { k += n; continue; }
      if (!ch.edge) {
        for (let s = 0; s < n && k < loop.length; s++) {
          const a2 = heA[loop[k]], b2 = heB[loop[k]];
          const e = segmentEdge(a2, b2);
          if (!e) return (lastWhy = "L700", null);
          if (e !== "SKIP") edges.push(edgeForward(a2, b2) ? e : oc.TopoDS.Edge(e.Reversed()));
          k++;
        }
      } else { edges.push(fwd ? ch.edge : oc.TopoDS.Edge(ch.edge.Reversed())); k += n; }
    }
    if (!edges.length) continue;
    try {
      const mw = new oc.BRepBuilderAPI_MakeWire();
      for (const e of edges) mw.Add(e);
      if (!mw.IsDone()) return (lastWhy = "L710", null);
      const w = mw.Wire();
      wires.push(agree ? w : oc.TopoDS.Wire(w.Reversed()));
    } catch { return (lastWhy = "L713", null); }
  }
  let face: any;
  try {
    if (!wires.length) {
      // a closed surface with no boundary (a whole ball or torus)
      const mf = S.pln ? new oc.BRepBuilderAPI_MakeFace(S.pln) : new oc.BRepBuilderAPI_MakeFace(S.surf, tol * 0.1);
      if (!mf.IsDone()) return (lastWhy = "L720", null);
      face = mf.Face();
    } else {
      const mf = S.pln ? new oc.BRepBuilderAPI_MakeFace(S.pln, wires[0], false) : new oc.BRepBuilderAPI_MakeFace(S.surf, wires[0], false);
      for (let i = 1; i < wires.length; i++) mf.Add(wires[i]);
      if (!mf.IsDone()) return (lastWhy = "L725", null);
      face = mf.Face();
      const sf = new oc.ShapeFix_Face(face);
      sf.SetPrecision(tol * 0.1); sf.SetMaxTolerance(Math.max(tol * 5, 0.1));
      sf.Perform();
      face = sf.Face();
      if (!new oc.BRepCheck_Analyzer(face, true, false).IsValid()) {
        const sf2 = new oc.ShapeFix_Face(face);
        sf2.SetPrecision(tol * 0.1); sf2.SetMaxTolerance(Math.max(tol * 5, 0.1));
        sf2.FixMissingSeam(); sf2.FixOrientation();
        face = sf2.Face();
      }
    }
    if (!agree) face = oc.TopoDS.Face(face.Reversed());
  } catch { return (lastWhy = "L739", null); }
  if (face.IsNull() || !new oc.BRepCheck_Analyzer(face, true, false).IsValid()) {
    face = bandFace(oc, m, S, loops, heA, V, agree, tol, at, regionPts);
    if (!face) return (lastWhy = "L742", null);
  }
  // a mis-trimmed face (the rest of a ball instead of its cap, say) gives itself away by its area
  if (!isThread && meshArea > 0) {
    const props = new oc.GProp_GProps();
    oc.BRepGProp.SurfaceProperties(face, props, false, false);
    const ratio = Math.abs(props.Mass()) / meshArea;
    // (beside a thread the face loses the part that ran down into its grooves, or gains the part its crest covers)
    if (besideThread ? !(ratio > 0.05 && ratio < 2) : !(ratio > 0.7 && ratio < 1.3)) return (lastWhy = "L750", null);
  }
  return face;
}

/** a full band of a cylinder or cone between two circles square to its axis, built from parameters */
/** (`at`: where the boundary's vertices went — a thread's edge goes out to its crest — else where the mesh has them) */
function bandFace(oc: OC, m: Model, S: ReturnType<typeof makeSurface>, loops: number[][], heA: Int32Array, V: Float64Array, agree: boolean, tol: number, at?: (v: number) => V3, regionPts?: V3[]) {
  const B = (...x: any[]) => { if ((globalThis as any).BREPDBG) console.log("   band:", ...x); };
  if (m.type === "sphere" && loops.length === 1 && regionPts?.length) return capFace(oc, m, loops[0], heA, V, agree, tol, at, regionPts);
  if ((m.type !== "cylinder" && m.type !== "cone") || loops.length !== 2 || !S.vOf) { B("type/loops", m.type, loops.length); return null; }
  const vs: number[] = [];
  for (const loop of loops) {
    const ps = loop.map((j) => (at ? at(heA[j]) : [V[3 * heA[j]], V[3 * heA[j] + 1], V[3 * heA[j] + 2]] as V3));
    const hs = ps.map((p) => dot(p, m.axis));
    if (Math.max(...hs) - Math.min(...hs) > Math.max(tol * 2, 1e-3)) { B("loop not level", Math.min(...hs), Math.max(...hs), "n", hs.length); return null; }
    vs.push(S.vOf(ps[0]));
  }
  vs.sort((a, b) => a - b);
  if (vs[1] - vs[0] < 1e-6) return null;
  try {
    const mf = new oc.BRepBuilderAPI_MakeFace(S.surf, 0, 2 * Math.PI, vs[0], vs[1], tol * 0.1);
    if (!mf.IsDone()) return null;
    let face = mf.Face();
    if (!agree) face = oc.TopoDS.Face(face.Reversed());
    return new oc.BRepCheck_Analyzer(face, true, false).IsValid() ? face : null;
  } catch { return null; }
}

/**
 * A ball's cap — a dome on a face, a dimple in it — bounded by one flat circle, made from its parameters: the
 * boundary fitted from facets can stray off the ball enough to spoil a trimmed face.
 */
function capFace(oc: OC, m: Extract<Model, { type: "sphere" }>, loop: number[], heA: Int32Array, V: Float64Array, agree: boolean, tol: number, at: ((v: number) => V3) | undefined, regionPts: V3[]) {
  const ps = loop.map((j) => (at ? at(heA[j]) : [V[3 * heA[j]], V[3 * heA[j] + 1], V[3 * heA[j] + 2]] as V3));
  if (ps.length < 6) return null;
  let c0: V3 = [0, 0, 0]; for (const p of ps) c0 = add(c0, scale(p, 1 / ps.length));
  // the loop's plane (Newell), turned towards the cap
  let n: V3 = [0, 0, 0];
  for (let i = 0; i < ps.length; i++) { const a = ps[i], b = ps[(i + 1) % ps.length]; n = add(n, [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]); }
  if (Math.hypot(...n) < 1e-12) return null;
  n = unit(n);
  if (ps.some((p) => Math.abs(dot(sub(p, c0), n)) > Math.max(tol * 3, 2e-3))) return null;
  let side: V3 = [0, 0, 0]; for (const p of regionPts) side = add(side, sub(p, c0));
  if (dot(side, n) < 0) n = scale(n, -1);
  const lat = Math.asin(Math.max(-1, Math.min(1, dot(sub(c0, m.center), n) / m.radius)));
  if (!(lat < Math.PI / 2 - 1e-6)) return null;
  try {
    // (a right-handed frame: its normal points out of the ball, as the ball's surface above does)
    const x = unit(cross3(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    const surf = new oc.Geom_SphericalSurface(ax3(oc, m.center, n, x), m.radius);
    const mf = new oc.BRepBuilderAPI_MakeFace(surf, 0, 2 * Math.PI, lat, Math.PI / 2, tol * 0.1);
    if (!mf.IsDone()) return null;
    let face = mf.Face();
    if (!agree) face = oc.TopoDS.Face(face.Reversed());
    return new oc.BRepCheck_Analyzer(face, true, false).IsValid() ? face : null;
  } catch { return null; }
}

/** faces → one closed shell: as built when their edges are shared, otherwise sewn */
function closeShell(oc: OC, faces: any[], tol: number): any | null {
  const sew = new oc.BRepBuilderAPI_Sewing(Math.max(tol * 2, 1e-3), true, true, true, false);
  for (const f of faces) sew.Add(f);
  sew.Perform(new oc.Message_ProgressRange());
  const sewed = sew.SewedShape();
  // keep the biggest shell
  let best: any = null, nb = -1;
  const ex = new oc.TopExp_Explorer(sewed, oc.TopAbs_ShapeEnum.TopAbs_SHELL, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; ex.More(); ex.Next()) {
    let c = 0; const ef = new oc.TopExp_Explorer(ex.Current(), oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; ef.More(); ef.Next()) c++;
    if (c > nb) { nb = c; best = ex.Current(); }
  }
  return best ? oc.TopoDS.Shell(best) : null;
}

function trySolid(oc: OC, shells: any[]): any | null {
  try {
    const B = new oc.TopoDS_Builder();
    const sol = new oc.TopoDS_Solid(); B.MakeSolid(sol);
    for (const sh of shells) B.Add(sol, sh);
    if (oc.BRepLib.OrientClosedSolid(sol)) {
      const props = new oc.GProp_GProps();
      oc.BRepGProp.VolumeProperties(sol, props, false, false, false);
      if (props.Mass() > 0) return sol;
    }
  } catch { /* fall through */ }
  try {
    const ms = new oc.BRepBuilderAPI_MakeSolid(shells[0]);
    for (const sh of shells.slice(1)) ms.Add(sh);
    if (!ms.IsDone()) return null;
    const sf = new oc.ShapeFix_Solid(ms.Solid());
    sf.Perform(new oc.Message_ProgressRange());
    const sol = sf.Solid();
    if (new oc.BRepCheck_Analyzer(sol, true, false).IsValid()) {
      const props = new oc.GProp_GProps();
      oc.BRepGProp.VolumeProperties(sol, props, false, false, false);
      if (props.Mass() > 0) return sol;
    }
  } catch { /* */ }
  return null;
}

function bboxVolume(oc: OC, s: any): number {
  try {
    const b = new oc.Bnd_Box(); oc.BRepBndLib.Add(s, b, true);
    if (b.IsVoid()) return 0;
    const p0 = b.CornerMin(), p1 = b.CornerMax();
    return (p1.X() - p0.X()) * (p1.Y() - p0.Y()) * (p1.Z() - p0.Z());
  } catch { return 0; }
}
