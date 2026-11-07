// Feature recognition on a segmented mesh: fillets, chamfers, holes and threads — and "defeaturing", the mesh with the
// recognised features taken back out (fillets and chamfers sharpened into their edge, holes filled), so the solid can
// be rebuilt without them and they can be added back as steps you can edit or delete.
import * as fit from "./fit";
import type { Model, ThreadModel } from "./fit";
import { TripleMap, type V3, add, addScaled, cross, dist, dot, len, perpBasis, scale, sub, unit, hyp } from "./la";
import { type RawMesh, Topo, boundaryLoops, compact } from "./mesh";
import { type Region, triLabels } from "./segment";

const DEG = Math.PI / 180;

export interface Blend {
  rid: number; kind: "fillet" | "chamfer"; size: number;
  /** a variable fillet's radius at its far end (from `from`), or a chamfer's distance along its second face */
  size2?: number;
  /** variable fillet: the end where it's `size` */
  from?: V3;
  /** two-distance chamfer: the face `size` is measured along (a point on it and its normal) */
  along?: { p: V3; n: V3 };
  supports: [number, number];
  /** a point on the sharp edge the blend rounds off (where the fillet / chamfer goes back on) */
  edgePoint: V3;
}
export interface HoleRec {
  /** regions taken out (walls, floor, counterbore, countersink) and the opening faces whose gap gets filled */
  remove: number[]; openings: number[];
  /** goes right through, but more of the part lies beyond its far end (so it's cut to its depth, not "through all") */
  blocked?: boolean;
  /** its wall is an internal thread: a tapped hole (the thread's region, as found) */
  tapped?: ThreadRec;
  kind: "simple" | "counterbore" | "countersink";
  diameter: number; depth: number; through: boolean; flat: boolean;
  cbDiameter?: number; cbDepth?: number; csDiameter?: number; csAngle?: number;
  /** on the axis where it enters, and the direction out of the hole there */
  origin: V3; normal: V3;
}
export interface ThreadRec { rid: number; internal: boolean; designation: string | null; major: number; pitch: number; leftHand: boolean; point: V3; normal: V3 }
/** a pocket or slot cut into a flat face: its outline on that face (walls in order), how deep, and what to take out */
export interface PocketRec {
  floor: number; remove: number[]; opening: number;
  depth: number;
  /** out of the part, at the face it's cut into; `origin` lies on that face */
  normal: V3; origin: V3;
  outline: ({ k: "line"; a: V3; b: V3 } | { k: "arc"; c: V3; r: number; a: V3; b: V3; m: V3 })[];
  /** a point inside the outline (on the face) */
  inside: V3;
  slot: boolean;
}
export interface Recognised { blends: Blend[]; corners: number[]; holes: HoleRec[]; threads: ThreadRec[]; pockets: PocketRec[] }

interface Ctx {
  topo: Topo; regions: Region[]; byId: Map<number, Region>; L: Int32Array; tol: number;
  /** region pair → shared boundary vertices, and shared boundary length */
  pairV: Map<string, Set<number>>; pairLen: Map<string, number>;
  nbrs: Map<number, Set<number>>;
}
const pk = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

function context(topo: Topo, regions: Region[], tol: number): Ctx {
  const L = triLabels(topo, regions);
  const pairV = new Map<string, Set<number>>(), pairLen = new Map<string, number>(), nbrs = new Map<number, Set<number>>();
  for (let i = 0; i < topo.adjA.length; i++) {
    const a = L[topo.adjA[i]], b = L[topo.adjB[i]];
    if (a === b) continue;
    const k = pk(a, b);
    let s = pairV.get(k); if (!s) { s = new Set(); pairV.set(k, s); }
    s.add(topo.adjE0[i]); s.add(topo.adjE1[i]);
    pairLen.set(k, (pairLen.get(k) ?? 0) + dist(topo.vertex(topo.adjE0[i]), topo.vertex(topo.adjE1[i])));
    (nbrs.get(a) ?? nbrs.set(a, new Set()).get(a)!).add(b);
    (nbrs.get(b) ?? nbrs.set(b, new Set()).get(b)!).add(a);
  }
  return { topo, regions, byId: new Map(regions.map((r) => [r.id, r])), L, tol, pairV, pairLen, nbrs };
}

const analytic = (r: Region | undefined): r is Region & { model: Exclude<Model, ThreadModel> } =>
  !!r && !!r.model && r.model.type !== "thread";

/** outward direction of a region (its facets' average normal) */
function outward(c: Ctx, r: Region): V3 {
  let n: V3 = [0, 0, 0];
  for (const t of r.tris) n = addScaled(n, [c.topo.TN[3 * t], c.topo.TN[3 * t + 1], c.topo.TN[3 * t + 2]], c.topo.TA[t]);
  return unit(n);
}

/** do two regions meet tangentially along their shared boundary? */
function tangent(c: Ctx, a: Region, b: Region): boolean {
  if (!analytic(a) || !analytic(b)) return false;
  const vs = c.pairV.get(pk(a.id, b.id)); if (!vs || !vs.size) return false;
  let ok = 0;
  for (const v of vs) { const p = c.topo.vertex(v); if (Math.abs(dot(fit.normalAt(a.model, p), fit.normalAt(b.model, p))) > Math.cos(4 * DEG)) ok++; }
  return ok >= 0.8 * vs.size;
}

function regionVerts(c: Ctx, r: Region): number[] { return c.topo.verts(r.tris); }
/** the region's vertex nearest its middle (a ring's centroid sits on its axis, off the surface) */
function nearestVert(c: Ctx, verts: number[]): V3 {
  const cen = verts.reduce<V3>((s, v) => add(s, scale(c.topo.vertex(v), 1 / verts.length)), [0, 0, 0]);
  let best = verts[0], bd = Infinity;
  for (const v of verts) { const d = dist(c.topo.vertex(v), cen); if (d < bd) { bd = d; best = v; } }
  return c.topo.vertex(best);
}
/**
 * A point in the middle of the sharp edge a blend stands for — never at its end, where it would touch the other
 * edges of that corner too and the wrong one could be picked. The blend's centroid slid onto the edge, unless that's
 * far off (a ring's centroid is on its axis): then a point of the ring slid onto it.
 */
function edgeMid(c: Ctx, verts: number[], ms: Model[], size: number): V3 | null {
  // where the blend's vertices land on the edge: the edge point must lie among them
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const v of verts) {
    const q = onAll(ms, c.topo.vertex(v), c.tol, 6 * size + c.tol);
    if (!q) continue;
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
  }
  const inside = (q: V3) => [0, 1, 2].every((k) => q[k] >= lo[k] - c.tol * 10 && q[k] <= hi[k] + c.tol * 10);
  const cen = verts.reduce<V3>((s, v) => add(s, scale(c.topo.vertex(v), 1 / verts.length)), [0, 0, 0]);
  const q = onAll(ms, cen, c.tol, 3 * size + c.tol);
  if (q && inside(q)) return q;
  return onAll(ms, nearestVert(c, verts), c.tol, 6 * size + c.tol);
}

/** project points onto where several surfaces meet; null if they don't meet near there */
function onAll(models: Model[], p: V3, tol: number, maxMove: number): V3 | null {
  const q = fit.projectMulti(models, p);
  if (!q.every(Number.isFinite) || dist(q, p) > maxMove) return null;
  for (const m of models) if (Math.abs(fit.distanceP(m, q)) > Math.max(tol, 1e-6)) return null;
  return q;
}

/** "nice" value: a round number of tenths of a millimetre, or a 64th of an inch, when the measurement allows it */
export function niceSize(x: number, tol: number): number {
  const slack = Math.max(tol * 2, x * 0.01, 0.005);
  for (const step of [0.5, 0.1, 0.05]) { const r = Math.round(x / step) * step; if (r > 0 && Math.abs(r - x) <= slack) return +r.toFixed(3); }
  const inch = Math.round((x / 25.4) * 64) / 64 * 25.4;
  if (inch > 0 && Math.abs(inch - x) <= slack) return inch;
  return +x.toFixed(3);
}

// ------------------------------------------------------------------ blends
function findBlends(c: Ctx, skip: Set<number>): Blend[] {
  const out: Blend[] = [];
  const isRoundish = (r: Region | undefined) => !!r && !!r.model && (r.model.type === "cylinder" || r.model.type === "torus");
  const sizeOf = (r: Region) => (r.model!.type === "cylinder" ? (r.model as any).radius : r.model!.type === "torus" ? (r.model as any).minor : NaN);
  for (const F of c.regions) {
    if (!analytic(F) || skip.has(F.id)) continue;
    const nb = [...(c.nbrs.get(F.id) ?? [])].map((i) => c.byId.get(i)!).filter(Boolean);
    if (nb.some((n) => skip.has(n.id) && !isOpeningOf(n.id))) continue;
    if (nb.length < 2) continue;
    const verts = regionVerts(c, F);
    if (F.model.type === "cylinder" || F.model.type === "torus") {
      // ---- fillet: rolls tangentially off exactly two faces that meet at a real edge
      const r = sizeOf(F);
      const tang = nb.filter((n) => tangent(c, F, n));
      const same = (x: number) => Math.abs(x - r) < Math.max(c.tol * 4, r * 0.01);
      // a neighbour that is another piece of the same rounded edge (a fillet running on round a corner) isn't a support
      const chain = tang.filter((n) => isRoundish(n) && same(sizeOf(n)));
      // the supports are the two faces it rolls off along its length; a ball where it meets other fillets at a corner
      // touches only its end
      const rest = tang.filter((n) => !chain.includes(n)).sort((x, y) => (c.pairLen.get(pk(F.id, y.id)) ?? 0) - (c.pairLen.get(pk(F.id, x.id)) ?? 0));
      const sup = rest.slice(0, 2);
      const ends = rest.slice(2);
      if ((globalThis as any).DBG) console.log("fillet?", F.id, F.model.type, r.toFixed(3), "nb", nb.map((n) => n.id + ":" + (n.model?.type ?? "free")).join(" "), "tang", tang.map((n) => n.id).join(","), "chain", chain.map((n) => n.id).join(","), "sup", sup.map((n) => n.id).join(","), "ends", ends.map((n) => n.id).join(","));
      if (sup.length !== 2 || !analytic(sup[0]) || !analytic(sup[1])) continue;
      if (!ends.every((n) => (n.model?.type === "sphere" && same((n.model as any).radius)) || (n.model?.type === "torus" && same((n.model as any).minor)))) continue;
      if (sup.some((s) => isRoundish(s) && Math.abs(sizeOf(s) - r) < Math.max(c.tol * 4, r * 0.01))) continue;
      const [A, B] = sup as [Region & { model: any }, Region & { model: any }];
      // where the two faces meet: every vertex of the fillet slides onto that edge, not far
      const ms = [A.model, B.model];
      let ok = true, mid: V3 | null = null;
      for (const v of verts) if (!onAll(ms, c.topo.vertex(v), c.tol, 4 * r + c.tol)) { ok = false; if ((globalThis as any).DBG) console.log("  vert fails", v, c.topo.vertex(v), fit.projectMulti(ms, c.topo.vertex(v))); break; }
      if (ok) mid = edgeMid(c, verts, ms, r);
      if (!ok || !mid) { if ((globalThis as any).DBG) console.log("  no edge", ok, mid); continue; }
      // a real edge: the faces aren't tangent where they meet
      if (Math.abs(dot(fit.normalAt(A.model, mid), fit.normalAt(B.model, mid))) > Math.cos(8 * DEG)) { if ((globalThis as any).DBG) console.log("  tangent supports"); continue; }
      out.push({ rid: F.id, kind: "fillet", size: r, supports: [A.id, B.id], edgePoint: mid });
    } else if (F.model.type === "cone" && nb.filter((n) => tangent(c, F, n)).length >= 2) {
      // ---- variable fillet: a cone (the radius grows evenly along the edge) rolling off two faces
      const cm = F.model;
      const tang = nb.filter((n) => tangent(c, F, n)).sort((x, y) => (c.pairLen.get(pk(F.id, y.id)) ?? 0) - (c.pairLen.get(pk(F.id, x.id)) ?? 0));
      const [A, B] = tang as [Region & { model: any }, Region & { model: any }];
      if (!analytic(A) || !analytic(B)) continue;
      const ms = [A.model, B.model];
      const rAt = (p: V3) => Math.abs(dot(sub(p, cm.apex), cm.axis)) * Math.tan(cm.angle);
      const pts: { s: number; r: number; q: V3 }[] = [];
      const nA = fit.normalAt(A.model, c.topo.vertex(verts[0])), nB = fit.normalAt(B.model, c.topo.vertex(verts[0]));
      const dir = unit(cross(nA, nB));
      let rMax = 0; for (const v of verts) rMax = Math.max(rMax, rAt(c.topo.vertex(v)));
      let ok = true;
      for (const v of verts) {
        const p = c.topo.vertex(v), q = onAll(ms, p, c.tol, 4 * rMax + c.tol);
        if (!q) { ok = false; break; }
        pts.push({ s: dot(q, dir), r: rAt(p), q });
      }
      if (!ok || pts.length < 4) continue;
      // r = a + b·s along the edge
      const n = pts.length, ms_ = pts.reduce((x, p) => x + p.s, 0) / n, mr = pts.reduce((x, p) => x + p.r, 0) / n;
      let sxx = 0, sxy = 0; for (const p of pts) { sxx += (p.s - ms_) ** 2; sxy += (p.s - ms_) * (p.r - mr); }
      if (sxx < 1e-12) continue;
      const b = sxy / sxx, a = mr - b * ms_;
      const lo = pts.reduce((x, p) => (p.s < x.s ? p : x)), hi = pts.reduce((x, p) => (p.s > x.s ? p : x));
      const r1 = a + b * lo.s, r2 = a + b * hi.s;
      if (!(r1 > c.tol * 5 && r2 > c.tol * 5) || Math.abs(r2 - r1) < Math.max(c.tol * 4, 0.03 * Math.max(r1, r2))) continue;
      const mid = edgeMid(c, verts, ms, Math.max(r1, r2));
      if (!mid || Math.abs(dot(fit.normalAt(A.model, mid), fit.normalAt(B.model, mid))) > Math.cos(8 * DEG)) continue;
      out.push({ rid: F.id, kind: "fillet", size: r1, size2: r2, from: lo.q, supports: [A.id, B.id], edgePoint: mid });
    } else if (F.model.type === "cone" && coneChamfer(c, F, nb, out)) {
      // ---- a turned part's chamfer: a cone between an end face and the round side (worked out from the surfaces,
      // since the side may be a thread whose facets run in and out of its grooves)
    } else if (F.model.type === "plane" || F.model.type === "cone") {
      // ---- chamfer: a narrow strip cut at the same distance back from both faces of an edge
      const byLen = nb.map((n) => [n, c.pairLen.get(pk(F.id, n.id)) ?? 0] as const).sort((a, b) => b[1] - a[1]);
      const [A, la] = byLen[0], [B, lb] = byLen[1];
      const dbg = (why: string) => { if ((globalThis as any).DBG) console.log("chamfer?", F.id, F.model!.type, "nb", byLen.map(([n, l]) => n.id + ":" + (n.model?.type ?? "free") + ":" + l.toFixed(2)).join(" "), "->", why); };
      if (!analytic(A) || !analytic(B)) { dbg("supports"); continue; }
      const capLen = byLen.slice(2).reduce((m, x) => Math.max(m, x[1]), 0);
      if (Math.min(la, lb) < 1.5 * capLen) { dbg("caps"); continue; }
      if (tangent(c, F, A) || tangent(c, F, B)) { dbg("tangent"); continue; }
      const ms = [A.model, B.model];
      const dA: number[] = [], dB: number[] = [];
      let ok = true;
      for (const v of c.pairV.get(pk(F.id, A.id))!) { const p = c.topo.vertex(v); const q = onAll(ms, p, c.tol, 1e6); if (!q) { ok = false; break; } dA.push(dist(p, q)); }
      if (ok) for (const v of c.pairV.get(pk(F.id, B.id))!) { const p = c.topo.vertex(v); const q = onAll(ms, p, c.tol, 1e6); if (!q) { ok = false; break; } dB.push(dist(p, q)); }
      if (!ok || !dA.length || !dB.length) { dbg("edge"); continue; }
      // ignore the strip's own corners (shared with the caps), which sit at the ends
      const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
      const mA = med(dA), mB = med(dB);
      const slack = Math.max(3 * c.tol, 0.03 * Math.max(mA, mB));
      const unequal = Math.abs(mA - mB) > slack; // a two-distance chamfer
      // …which still leans between its two faces (a wall standing between two others isn't one), not too lopsided
      if (unequal) {
        const nF = outward(c, F), nA = outward(c, A), nB = outward(c, B);
        if (dot(nF, nA) < 0.15 || dot(nF, nB) < 0.15 || Math.max(mA, mB) > 5 * Math.min(mA, mB)) { dbg(`unequal ${mA} ${mB}`); continue; }
      }
      if (dA.some((d) => Math.abs(d - mA) > slack) || dB.some((d) => Math.abs(d - mB) > slack)) { dbg(`uneven ${Math.min(...dA)}-${Math.max(...dA)} ${Math.min(...dB)}-${Math.max(...dB)}`); continue; }
      const d = (mA + mB) / 2;
      if (!(d > c.tol * 5)) { dbg("tiny"); continue; }
      // narrow: much longer than it is wide (a face between two chamfers isn't a chamfer)
      if (Math.min(la, lb) < 1.2 * d) { dbg("short"); continue; }
      const width = 2 * c.topo.area(F.tris) / (la + lb);
      if (width > 0.35 * Math.min(la, lb)) { dbg("wide " + width); continue; }
      const mid = edgeMid(c, verts, ms, d);
      if (!mid) { dbg("mid"); continue; }
      const ang = Math.acos(Math.min(1, Math.abs(dot(fit.normalAt(A.model, mid), fit.normalAt(B.model, mid)))));
      if (ang < 20 * DEG) { dbg("angle"); continue; }
      for (const v of verts) if (!onAll(ms, c.topo.vertex(v), c.tol, 4 * d + c.tol)) { ok = false; break; }
      if (!ok) { dbg("verts"); continue; }
      dbg("OK " + d);
      if (unequal) {
        const pa = c.topo.vertex(A.tris.length ? c.topo.F[3 * A.tris[0]] : verts[0]);
        out.push({ rid: F.id, kind: "chamfer", size: mA, size2: mB, along: { p: fit.project(A.model, pa), n: outward(c, A) }, supports: [A.id, B.id], edgePoint: mid });
      } else out.push({ rid: F.id, kind: "chamfer", size: d, supports: [A.id, B.id], edgePoint: mid });
    }
  }
  // a support can't itself be taken away: where two candidates lean on each other, the narrower one is the blend
  out.sort((a, b) => a.size - b.size);
  const keep: Blend[] = [];
  const kept = new Set<number>(), leaned = new Set<number>();
  for (const b of out) {
    if (leaned.has(b.rid) || b.supports.some((s) => kept.has(s))) continue;
    keep.push(b); kept.add(b.rid); b.supports.forEach((s) => leaned.add(s));
  }
  return keep;
}

/** a cone chamfer between a flat end square to its axis and a cylinder round it: pushed to `out` if it is one */
function coneChamfer(c: Ctx, F: Region, nb: Region[], out: Blend[]): boolean {
  const cm = F.model as Extract<Model, { type: "cone" }>;
  const byLen = nb.map((n) => [n, c.pairLen.get(pk(F.id, n.id)) ?? 0] as const).sort((a, b) => b[1] - a[1]);
  if (byLen.length < 2 || (byLen[2] && byLen[2][1] > 0.1 * byLen[1][1])) return false;
  const [A] = byLen[0], [B] = byLen[1];
  const pl = [A, B].find((r) => r.model?.type === "plane"), cy = [A, B].find((r) => r.model?.type === "cylinder");
  // (not on a thread: taking it off there leaves the thread's grooves running out into nothing)
  if (!pl || !cy || (cy as any).crest) return false;
  const P = pl.model as Extract<Model, { type: "plane" }>, C = cy.model as Extract<Model, { type: "cylinder" }>;
  const a = cm.axis;
  if (Math.abs(dot(P.normal, a)) < 0.9999 || Math.abs(dot(C.axis, a)) < 0.9999) return false;
  const off = (p: V3) => { const d = sub(p, cm.apex); return len(sub(d, scale(a, dot(d, a)))); };
  if (off(C.origin) > Math.max(c.tol * 10, 1e-3)) return false;
  // heights along the cone's axis, from its apex: the cone's radius there is h·tan(angle)
  const hp = dot(sub(P.origin, cm.apex), a), t = Math.tan(cm.angle);
  const rAtPlane = hp * t, hAtCyl = C.radius / t;
  const along = Math.abs(C.radius - rAtPlane), down = Math.abs(hAtCyl - hp);
  if (!(along > c.tol * 5 && down > c.tol * 5) || along > 0.5 * C.radius) return false;
  // the edge it stands for: the cylinder's rim on the end face, at one of the chamfer's own points
  const v0 = c.topo.vertex(c.topo.F[3 * F.tris[0]]);
  const d0 = sub(v0, cm.apex), rad = unit(sub(d0, scale(a, dot(d0, a))));
  const edgePoint = add(add(cm.apex, scale(a, hp)), scale(rad, C.radius));
  const n = outward(c, pl);
  if (Math.abs(along - down) <= Math.max(3 * c.tol, 0.03 * Math.max(along, down))) out.push({ rid: F.id, kind: "chamfer", size: (along + down) / 2, supports: [pl.id, cy.id], edgePoint });
  else out.push({ rid: F.id, kind: "chamfer", size: along, size2: down, along: { p: fit.project(P, edgePoint), n }, supports: [pl.id, cy.id], edgePoint });
  return true;
}

/**
 * Every vertex of the blends (and the corner patches between them) slides onto where its supporting faces meet — and
 * onto any end face it also touches, which pinches the blend's end into a corner. Returns the new positions, or the
 * blends that wouldn't go.
 */
function blendTargets(c: Ctx, blends: Blend[], corners: number[]): { pos: Map<number, V3>; bad: Set<number> } {
  const removed = new Set([...blends.map((b) => b.rid), ...corners]);
  const sup = new Map<number, Set<number>>();
  for (const b of blends) sup.set(b.rid, new Set(b.supports));
  const sizeOf = new Map<number, number>(blends.map((b) => [b.rid, b.size]));
  for (const k of corners) {
    const s = new Set<number>();
    let sz = 0;
    for (const n of c.nbrs.get(k) ?? []) { const b = blends.find((x) => x.rid === n); if (b) { b.supports.forEach((x) => s.add(x)); sz = Math.max(sz, b.size); } }
    sup.set(k, s); sizeOf.set(k, sz);
  }
  // regions around each vertex
  const vregs = new Map<number, Set<number>>();
  for (const rid of removed) for (const t of c.byId.get(rid)!.tris) for (let k = 0; k < 3; k++) {
    const v = c.topo.F[3 * t + k];
    if (!vregs.has(v)) vregs.set(v, new Set());
  }
  for (let t = 0; t < c.topo.nf; t++) for (let k = 0; k < 3; k++) { const s = vregs.get(c.topo.F[3 * t + k]); if (s) s.add(c.L[t]); }
  const pos = new Map<number, V3>(), bad = new Set<number>();
  const missed: number[] = [];
  const supportsAt = (regs: Set<number>) => {
    const S = new Set<number>();
    for (const r of regs) { if (removed.has(r)) sup.get(r)!.forEach((x) => S.add(x)); }
    for (const r of regs) if (!removed.has(r)) S.add(r);
    return S;
  };
  const sizeAt = (regs: Set<number>) => Math.max(...[...regs].map((r) => sizeOf.get(r) ?? 0), c.tol);
  for (const [v, regs] of vregs) {
    const S = supportsAt(regs);
    const models = [...S].map((r) => c.byId.get(r)).filter(analytic).map((r) => r.model);
    if (models.length < [...S].length) { if ((globalThis as any).DBG) console.log("  bad: freeform around", v, [...S]); regs.forEach((r) => removed.has(r) && bad.add(r)); continue; }
    const q = onAll(models, c.topo.vertex(v), c.tol, 6 * sizeAt(regs) + 4 * c.tol);
    if (!q) { missed.push(v); continue; }
    pos.set(v, q);
  }
  // where two blends meet along a seam of their own (a fillet running into the round of a wall's end), their faces
  // don't all meet at one place: the seam folds into the edge between its two ends, which go to the corner of the
  // most faces there (the seam's ends where it reaches a third face)
  const seamPairs = new Map<string, number[]>();
  for (const v of missed) {
    const regs = vregs.get(v)!;
    if (regs.size === 2 && [...regs].every((r) => removed.has(r))) { const k = [...regs].sort((a, b) => a - b).join(","); (seamPairs.get(k) ?? seamPairs.set(k, []).get(k)!).push(v); }
  }
  const corner = (v: number): V3 | null => {
    if (pos.has(v)) return pos.get(v)!;
    const regs = vregs.get(v);
    if (!regs) return null;
    const kept = [...regs].filter((r) => !removed.has(r)), S = [...supportsAt(regs)].filter((r) => !kept.includes(r));
    if ([...kept, ...S].some((r) => !analytic(c.byId.get(r)))) return null;
    const p = c.topo.vertex(v), lim = 6 * sizeAt(regs) + 4 * c.tol;
    // the most faces that meet at one place, nearest first (every face left beside the vertex among them)
    for (let n = S.length; n >= Math.max(0, 3 - kept.length); n--) {
      let best: V3 | null = null, bd = Infinity;
      const pick = (i: number, chosen: number[]) => {
        if (chosen.length === n) {
          const ms = [...kept, ...chosen].map((r) => c.byId.get(r)!.model!);
          const q = onAll(ms, p, c.tol, lim);
          if (q && dist(q, p) < bd) { bd = dist(q, p); best = q; }
          return;
        }
        for (let j = i; j < S.length; j++) pick(j + 1, [...chosen, S[j]]);
      };
      pick(0, []);
      if (best) return best;
    }
    return null;
  };
  for (const [k, vs] of seamPairs) {
    const [r1, r2] = k.split(",").map(Number);
    const inSeam = new Set(vs);
    // the seam's mesh edges, and where it ends (a vertex beside a third face)
    const next = new Map<number, number[]>();
    for (let i = 0; i < c.topo.adjA.length; i++) {
      const la = c.L[c.topo.adjA[i]], lb = c.L[c.topo.adjB[i]];
      if (!((la === r1 && lb === r2) || (la === r2 && lb === r1))) continue;
      const a = c.topo.adjE0[i], b = c.topo.adjE1[i];
      (next.get(a) ?? next.set(a, []).get(a)!).push(b);
      (next.get(b) ?? next.set(b, []).get(b)!).push(a);
    }
    const ends = [...next.keys()].filter((v) => !inSeam.has(v));
    if (ends.length !== 2 || [...next.values()].some((n) => n.length > 2)) continue;
    const chain = [ends[0]];
    for (let prev = -1, cur = ends[0]; cur !== ends[1];) {
      const nx = next.get(cur)!.find((x) => x !== prev);
      if (nx === undefined || chain.length > next.size) break;
      prev = cur; cur = nx; chain.push(cur);
    }
    if (chain[chain.length - 1] !== ends[1] || chain.length !== vs.length + 2) continue;
    const qa = corner(ends[0]), qb = corner(ends[1]);
    if (!qa || !qb) continue;
    const len = [0];
    for (let i = 1; i < chain.length; i++) len.push(len[i - 1] + dist(c.topo.vertex(chain[i]), c.topo.vertex(chain[i - 1])));
    const total = len[len.length - 1] || 1;
    for (let i = 1; i < chain.length - 1; i++) { const t = len[i] / total; pos.set(chain[i], add(scale(qa, 1 - t), scale(qb, t))); }
    for (const e of [ends[0], ends[1]]) if (!pos.has(e)) pos.set(e, e === ends[0] ? qa : qb);
  }
  for (const v of missed) {
    if (pos.has(v)) continue;
    const regs = vregs.get(v)!;
    if ((globalThis as any).DBG) console.log("  bad: no meet", v, [...regs], [...supportsAt(regs)], c.topo.vertex(v));
    regs.forEach((r) => removed.has(r) && bad.add(r));
  }
  return { pos, bad };
}

/** small patches where several blends meet (the ball at a rounded box's corner): they go with the blends */
function findCorners(c: Ctx, blends: Blend[]): number[] {
  const ids = new Set(blends.map((b) => b.rid));
  const sups = new Set(blends.flatMap((b) => b.supports));
  const out: number[] = [];
  for (const r of c.regions) {
    if (ids.has(r.id) || sups.has(r.id) || !r.model) continue;
    const nb = [...(c.nbrs.get(r.id) ?? [])];
    // the ball at a rounded box's corner touches nothing but the fillets that meet there
    const touching = nb.filter((n) => ids.has(n));
    if (touching.length < 2 || touching.length !== nb.length) continue;
    out.push(r.id);
  }
  return out;
}

// ------------------------------------------------------------------ holes
function findHoles(c: Ctx, taken: Set<number>): HoleRec[] {
  const out: HoleRec[] = [];
  const used = new Set<number>();
  const cyls = c.regions.filter((r) => r.model?.type === "cylinder" && !taken.has(r.id)).sort((a, b) => (a.model as any).radius - (b.model as any).radius);
  for (const H of cyls) {
    if (used.has(H.id)) continue;
    const m = H.model as Extract<Model, { type: "cylinder" }>;
    const a = m.axis;
    if (!isInternal(c, H) || coverage(c, H) < 300 * DEG) continue;
    const ends = endsOf(c, H, a, m.origin);
    if (!ends) continue;
    let [top, bottom] = ends; // regions at the high and low end along the axis
    const res = classifyHole(c, H, a, m.origin, top, bottom, taken);
    const res2 = res ?? classifyHole(c, H, scale(a, -1) as V3, m.origin, bottom, top, taken);
    if (!res2) continue;
    if (res2.remove.some((r) => used.has(r) || taken.has(r))) continue;
    res2.remove.forEach((r) => used.add(r));
    out.push(res2);
  }
  return out;
}

function isInternal(c: Ctx, H: Region): boolean {
  const m = H.model as Extract<Model, { type: "cylinder" }>;
  let s = 0;
  for (const t of H.tris) {
    const p: V3 = [c.topo.TC[3 * t], c.topo.TC[3 * t + 1], c.topo.TC[3 * t + 2]];
    s += dot(fit.normalAt(m, p), [c.topo.TN[3 * t], c.topo.TN[3 * t + 1], c.topo.TN[3 * t + 2]]);
  }
  return s < 0;
}
function coverage(c: Ctx, H: Region): number {
  const m = H.model as Extract<Model, { type: "cylinder" }>;
  const [u, v] = perpBasis(m.axis);
  const angs = H.tris.map((t) => { const d = sub([c.topo.TC[3 * t], c.topo.TC[3 * t + 1], c.topo.TC[3 * t + 2]], m.origin); return Math.atan2(dot(d, v), dot(d, u)); }).sort((x, y) => x - y);
  let gap = angs[0] + 2 * Math.PI - angs[angs.length - 1];
  for (let i = 1; i < angs.length; i++) gap = Math.max(gap, angs[i] - angs[i - 1]);
  return 2 * Math.PI - gap;
}
/** the region (single) at each end of a round wall along its axis, or null if the ends aren't clean */
function endsOf(c: Ctx, H: Region, a: V3, o: V3): [number, number] | null {
  const nb = [...(c.nbrs.get(H.id) ?? [])];
  if (nb.length !== 2) return null;
  const h = (rid: number) => { const vs = [...c.pairV.get(pk(H.id, rid))!]; return vs.reduce((s, v) => s + dot(sub(c.topo.vertex(v), o), a), 0) / vs.length; };
  const [x, y] = nb;
  return h(x) > h(y) ? [x, y] : [y, x];
}
const perpTo = (n: V3, a: V3) => Math.abs(dot(n, a)) > 0.9995;

/**
 * Read a hole from its wall upward (+a is out of the hole): what's at the open end (a face, or a countersink / counterbore
 * that ends at a face) and what's at the other end (a flat floor, a drill point, or another opening).
 */
function classifyHole(c: Ctx, H: Region, a: V3, o: V3, top: number, bottom: number, taken: Set<number>): HoleRec | null {
  const mH = H.model as Extract<Model, { type: "cylinder" }>;
  const r = mH.radius;
  const T = c.byId.get(top)!, Bt = c.byId.get(bottom)!;
  const axialAt = (rid: number, other: number) => { const vs = [...c.pairV.get(pk(other, rid))!]; return vs.reduce((s, v) => s + dot(sub(c.topo.vertex(v), o), a), 0) / vs.length; };
  const isOpening = (R: Region, dir: V3) => R.model?.type === "plane" && perpTo(R.model.normal, a) && dot(outward(c, R), dir) > 0.99;
  const nbOf = (R: Region) => [...(c.nbrs.get(R.id) ?? [])];
  const remove = [H.id];
  let kind: HoleRec["kind"] = "simple";
  let opening: Region | null = null, hTop = axialAt(top, H.id);
  let cbDiameter: number | undefined, cbDepth: number | undefined, csDiameter: number | undefined, csAngle: number | undefined;
  const stepUp = (R: Region) => { const o2 = nbOf(R).filter((n) => n !== H.id); return o2.length === 1 && c.byId.get(o2[0])!.model?.type === "cylinder" && isInternal(c, c.byId.get(o2[0])!); };
  if (isOpening(T, a) && !stepUp(T)) opening = T;
  else if (T.model?.type === "plane" && perpTo(T.model.normal, a) && dot(outward(c, T), a) > 0.99) {
    // a step: the annulus up to a wider coaxial bore → counterbore
    const step = T;
    const others = nbOf(step).filter((n) => n !== H.id);
    if (others.length !== 1) return null;
    const H2 = c.byId.get(others[0])!;
    if (H2.model?.type !== "cylinder" || !isInternal(c, H2) || coverage(c, H2) < 300 * DEG) return null;
    const m2 = H2.model;
    if (Math.abs(dot(m2.axis, a)) < 0.9995 || len(sub(sub(m2.origin, o), scale(a, dot(sub(m2.origin, o), a)))) > c.tol * 4 || m2.radius <= r) return null;
    const up = nbOf(H2).filter((n) => n !== step.id);
    if (up.length !== 1) return null;
    const O = c.byId.get(up[0])!;
    if (!isOpening(O, a)) return null;
    opening = O; kind = "counterbore";
    const hStep = hTop; hTop = axialAt(O.id, H2.id);
    cbDiameter = 2 * m2.radius; cbDepth = hTop - hStep;
    remove.push(step.id, H2.id);
  } else if (T.model?.type === "cone") {
    // a cone widening to the face → countersink
    const cm = T.model;
    if (Math.abs(dot(cm.axis, a)) < 0.9995) return null;
    const up = nbOf(T).filter((n) => n !== H.id);
    if (up.length !== 1) return null;
    const O = c.byId.get(up[0])!;
    if (!isOpening(O, a)) return null;
    const hO = axialAt(O.id, T.id);
    const vs = [...c.pairV.get(pk(O.id, T.id))!];
    const rO = vs.reduce((s, v) => { const d = sub(c.topo.vertex(v), o); return s + len(sub(d, scale(a, dot(d, a)))); }, 0) / vs.length;
    if (rO <= r + c.tol) return null;
    opening = O; kind = "countersink";
    csDiameter = 2 * rO; csAngle = (2 * cm.angle) / DEG; hTop = hO;
    remove.push(T.id);
  } else return null;
  if (!opening) return null;
  // the far end
  let through = false, flat = true, depth: number, blocked = false;
  const hBot = axialAt(bottom, H.id);
  if (isOpening(Bt, scale(a, -1))) {
    depth = hTop - hBot; through = true;
    // "through all" only when nothing of the part lies further along (the far jaw of a clamp, say): else to its depth
    blocked = hitsBeyond(c, addScaled(o, a, hBot - c.tol * 10), scale(a, -1) as V3, r * 0.5);
  }
  else if (Bt.model?.type === "plane" && perpTo(Bt.model.normal, a) && dot(outward(c, Bt), a) > 0.99 && nbOf(Bt).length === 1) { depth = hTop - hBot; remove.push(Bt.id); }
  else if (Bt.model?.type === "cone" && nbOf(Bt).length === 1 && Math.abs(dot(Bt.model.axis, a)) > 0.9995 && Math.abs(Bt.model.angle / DEG - 59) < 4) {
    flat = false; depth = hTop - hBot; remove.push(Bt.id);
  } else return null;
  if (kind === "counterbore") depth = hTop - hBot; // DadCAD's depth runs from the face for every kind
  const origin = addScaled(o, a, hTop);
  const holeKind = kind;
  return {
    remove, openings: through ? [opening.id, Bt.id] : [opening.id], kind: holeKind, diameter: 2 * r, depth, through, blocked, flat,
    cbDiameter, cbDepth, csDiameter, csAngle, origin, normal: a,
  };
}

/** does the mesh lie anywhere along the ray from p (direction d), within `rad` of it (three parallel rays)? */
function hitsBeyond(c: Ctx, p: V3, d: V3, rad: number): boolean {
  const [u] = perpBasis(d);
  const starts: V3[] = [p, addScaled(p, u, rad), addScaled(p, u, -rad)];
  const T = c.topo, F = T.F;
  for (const o of starts) for (let t = 0; t < T.nf; t++) {
    const A = T.vertex(F[3 * t]), B = T.vertex(F[3 * t + 1]), C = T.vertex(F[3 * t + 2]);
    // Möller–Trumbore
    const e1 = sub(B, A), e2 = sub(C, A), h = cross(d, e2), det = dot(e1, h);
    if (Math.abs(det) < 1e-12) continue;
    const s0 = sub(o, A), uu = dot(s0, h) / det; if (uu < 0 || uu > 1) continue;
    const q = cross(s0, e1), vv = dot(d, q) / det; if (vv < 0 || uu + vv > 1) continue;
    if (dot(e2, q) / det > c.tol * 20) return true;
  }
  return false;
}

// ------------------------------------------------------------------ pockets and slots
/**
 * A flat floor below a flat face, walled all round by faces standing straight up from it (flat walls, and round ones
 * with their axis upright — a slot's ends, rounded corners) that all reach the face above: a pocket, cut down into
 * that face. Round single-wall ones are holes (found already).
 */
function findPockets(c: Ctx, taken: Set<number>): PocketRec[] {
  const out: PocketRec[] = [];
  const used = new Set<number>();
  for (const Fl of c.regions) {
    if (Fl.model?.type !== "plane" || taken.has(Fl.id) || used.has(Fl.id)) continue;
    const n = outward(c, Fl);
    if (Math.abs(dot(n, Fl.model.normal)) < 0.999) continue;
    const walls = [...(c.nbrs.get(Fl.id) ?? [])].map((i) => c.byId.get(i)!);
    if (walls.length < 3 || walls.some((w) => taken.has(w.id) || used.has(w.id))) continue;
    const upright = (w: Region) => w.model?.type === "plane" ? Math.abs(dot(w.model.normal, n)) < 0.02 : w.model?.type === "cylinder" ? Math.abs(dot(w.model.axis, n)) > 0.9995 : false;
    if (!walls.every(upright)) continue;
    // every wall reaches one and the same face above, facing the same way as the floor
    const wallIds = new Set(walls.map((w) => w.id));
    let top: number | null = null, ok = true;
    for (const w of walls) {
      const others = [...(c.nbrs.get(w.id) ?? [])].filter((i) => i !== Fl.id && !wallIds.has(i));
      if (others.length !== 1 || (top != null && others[0] !== top)) { ok = false; break; }
      top = others[0];
      // walls run round in a ring: two wall neighbours each
      if ([...(c.nbrs.get(w.id) ?? [])].filter((i) => wallIds.has(i)).length !== 2) { ok = false; break; }
    }
    if (!ok || top == null) continue;
    const T = c.byId.get(top)!;
    if (T.model?.type !== "plane" || taken.has(T.id) || dot(outward(c, T), n) < 0.999) continue;
    const pf = fit.project(Fl.model, c.topo.vertex(c.topo.F[3 * Fl.tris[0]])), pt = fit.project(T.model, pf);
    const depth = dot(sub(pt, pf), n);
    if (!(depth > c.tol * 5)) continue;
    // flat walls face into the pocket
    const fc = c.topo.verts(Fl.tris).reduce<V3>((s, v) => add(s, scale(c.topo.vertex(v), 1)), [0, 0, 0]);
    const fcen = scale(fc, 1 / c.topo.verts(Fl.tris).length);
    if (walls.some((w) => w.model!.type === "plane" && dot(outward(c, w), sub(fcen, c.topo.vertex(c.topo.F[3 * w.tris[0]]))) < 0)) continue;
    // the ring in order
    const ring: Region[] = [walls[0]];
    while (ring.length < walls.length) {
      const last = ring[ring.length - 1], prev = ring[ring.length - 2];
      const nx = [...(c.nbrs.get(last.id) ?? [])].map((i) => c.byId.get(i)!).find((w) => wallIds.has(w.id) && w !== prev && !ring.includes(w));
      if (!nx) break;
      ring.push(nx);
    }
    if (ring.length !== walls.length) continue;
    // corners on the face above: where neighbouring walls meet it
    const onTop = (p: V3): V3 => sub(p, scale(n, dot(sub(p, pt), n)));
    const corner = (a: Region, b: Region): V3 | null => {
      const vs = [...(c.pairV.get(pk(a.id, b.id)) ?? [])]; if (!vs.length) return null;
      const v = vs.reduce((x, y) => (dot(c.topo.vertex(y), n) > dot(c.topo.vertex(x), n) ? y : x));
      const q = fit.projectMulti([a.model!, b.model!, T.model!], c.topo.vertex(v));
      return q.every(Number.isFinite) && dist(q, c.topo.vertex(v)) < depth + 1 ? onTop(q) : onTop(c.topo.vertex(v));
    };
    const corners: V3[] = [];
    for (let i = 0; i < ring.length; i++) { const q = corner(ring[i], ring[(i + 1) % ring.length]); if (!q) { ok = false; break; } corners.push(q); }
    if (!ok) continue;
    const outline: PocketRec["outline"] = [];
    for (let i = 0; i < ring.length; i++) {
      const w = ring[i], a = corners[(i + ring.length - 1) % ring.length], b = corners[i];
      if (w.model!.type === "plane") { outline.push({ k: "line", a, b }); continue; }
      const m = w.model as Extract<Model, { type: "cylinder" }>;
      const cc = onTop(m.origin);
      // a point along the wall's top edge, away from its ends
      const tv = [...(c.pairV.get(pk(w.id, T.id)) ?? [])].map((v) => onTop(c.topo.vertex(v)));
      const mid = tv.reduce((x, y) => (Math.min(dist(y, a), dist(y, b)) > Math.min(dist(x, a), dist(x, b)) ? y : x), tv[0] ?? a);
      outline.push({ k: "arc", c: cc, r: m.radius, a, b, m: add(cc, scale(unit(sub(mid, cc)), m.radius)) });
    }
    const slot = ring.length === 4 && outline.filter((o) => o.k === "arc").length === 2 && outline[0].k !== outline[1].k;
    const mt = Fl.tris[Math.floor(Fl.tris.length / 2)];
    const inside = onTop([c.topo.TC[3 * mt], c.topo.TC[3 * mt + 1], c.topo.TC[3 * mt + 2]]);
    [Fl.id, ...walls.map((w) => w.id)].forEach((r) => used.add(r));
    out.push({ floor: Fl.id, remove: [Fl.id, ...ring.map((w) => w.id)], opening: T.id, depth, normal: n, origin: pt, outline, inside, slot });
  }
  return out;
}

// ------------------------------------------------------------------ threads
function findThreads(c: Ctx): ThreadRec[] {
  const out: ThreadRec[] = [];
  for (const r of c.regions) {
    const m = r.model; if (!m || m.type !== "thread") continue;
    const t0 = r.tris[Math.floor(r.tris.length / 2)];
    const p0: V3 = [c.topo.TC[3 * t0], c.topo.TC[3 * t0 + 1], c.topo.TC[3 * t0 + 2]];
    const cyl: Model = { type: "cylinder", origin: m.origin, axis: m.axis, radius: m.radius };
    const point = fit.project(cyl, p0);
    // as measured: major is the crest of a shaft's thread, the root of a hole's
    out.push({ rid: r.id, internal: m.internal, designation: m.designation, major: m.major, pitch: m.pitch, leftHand: !m.rightHand, point, normal: fit.normalAt(cyl, point) });
  }
  return out;
}

// ------------------------------------------------------------------ public
export interface Excluded { blends: Set<number>; holes: Set<number>; threads: Set<number>; pockets?: Set<number> }
export function recognise(topo: Topo, regions: Region[], tol: number, exclude?: Excluded): Recognised {
  const c = context(topo, regions, tol);
  // holes first (a chamfered or stepped rim makes a countersink or counterbore, not a chamfer on a plain hole)
  // (found on the crest view: an internal thread is a tapped hole, its wall the thread)
  const cbH = context(topo, crestView(regions), tol);
  let holes = findHoles(cbH, new Set()).filter((h) => !exclude?.holes.has(h.remove[0]));
  const allThreads = findThreads(c);
  for (const h of holes) { const th = allThreads.find((t) => t.rid === h.remove[0]); if (th?.internal) h.tapped = th; }
  holes = holes.filter((h) => !h.remove.slice(1).some((r) => allThreads.some((t) => t.rid === r)) && (!allThreads.some((t) => t.rid === h.remove[0]) || h.tapped));
  const holeRegions = new Set(holes.flatMap((h) => h.remove));
  const pockets = findPockets(c, holeRegions).filter((p) => !exclude?.pockets?.has(p.floor));
  for (const p of pockets) p.remove.forEach((r) => holeRegions.add(r));
  const openings = new Set([...holes.flatMap((h) => h.openings), ...pockets.map((p) => p.opening)]);
  isOpeningOf = (id) => openings.has(id);
  // (a thread stands in for its crest here: the chamfer a screw's end is cut with leans on it)
  const cb = context(topo, crestView(regions), tol);
  let blends = findBlends(cb, holeRegions).filter((b) => !exclude?.blends.has(b.rid));
  let corners = findCorners(cb, blends);
  // drop blends whose vertices won't slide into their edge (and the corners that went with them)
  for (let i = 0; i < 4; i++) {
    const { bad } = blendTargets(cb, blends, corners);
    if (!bad.size) break;
    blends = blends.filter((b) => !bad.has(b.rid));
    corners = findCorners(cb, blends).filter((k) => !bad.has(k));
  }
  // a hole whose opening face is itself rounded off can't be filled flat: leave it
  const gone = new Set([...blends.map((b) => b.rid), ...corners]);
  holes = holes.filter((h) => !h.openings.some((o) => gone.has(o)));
  const keptPockets = pockets.filter((p) => !gone.has(p.opening));
  const tappedIds = new Set(holes.filter((h) => h.tapped).map((h) => h.tapped!.rid));
  const threads = allThreads.filter((t) => !exclude?.threads.has(t.rid) && !tappedIds.has(t.rid));
  return { blends, corners, holes, threads, pockets: keptPockets };
}
let isOpeningOf: (id: number) => boolean = () => false;

/**
 * The mesh with the chosen features taken back out: blend vertices slid into their sharp edges, blend and hole facets
 * removed, the seams zipped closed and hole openings filled flat. Returns the closed mesh and each triangle's region.
 */
/** the regions with each thread as its crest cylinder (what the rebuilt solid has there) */
function crestView(regions: Region[]): Region[] {
  return regions.map((r) => {
    const m = r.model;
    if (m?.type !== "thread") return r;
    return { ...r, kind: "cylinder", crest: true, model: { type: "cylinder", origin: m.origin, axis: m.axis, radius: m.radius } } as Region;
  });
}

export function defeature(topo: Topo, regions: Region[], tol: number, blends: Blend[], corners: number[], holes: HoleRec[], pockets: PocketRec[] = [], culprits?: Set<number>): { mesh: RawMesh; labels: Int32Array } | null {
  const c = context(topo, crestView(regions), tol);
  const { pos } = blendTargets(c, blends, corners);
  // blends first: slide into the edge, take out, zip the seams closed
  const removed = new Set<number>([...blends.map((b) => b.rid), ...corners]);
  const V = Float64Array.from(topo.V);
  for (const [v, q] of pos) { V[3 * v] = q[0]; V[3 * v + 1] = q[1]; V[3 * v + 2] = q[2]; }
  const F: number[] = [], lab: number[] = [];
  for (let t = 0; t < topo.nf; t++) if (!removed.has(c.L[t])) { F.push(topo.F[3 * t], topo.F[3 * t + 1], topo.F[3 * t + 2]); lab.push(c.L[t]); }
  let mesh: RawMesh = { V, F: Int32Array.from(F) };
  let labels: Int32Array = Int32Array.from(lab);
  if (removed.size) {
    ({ mesh, labels } = weldSame(mesh, labels, topo.scale * 1e-8));
    ({ mesh, labels } = zip(mesh, labels, topo.scale));
    ({ mesh, labels } = dropDegenerate(mesh, labels, topo.scale));
    // a fine mesh can leave a pinhole or two where three zipped seams meet: close those with a fan
    {
      const bl = boundaryLoops(mesh.F);
      if (bl.length && bl.every((l) => l.length <= 8)) {
        const owner = new Map<number, number>();
        for (let t = 0; t < mesh.F.length / 3; t++) for (let k = 0; k < 3; k++) owner.set(mesh.F[3 * t + k] * 0x200000 + mesh.F[3 * t + ((k + 1) % 3)], labels[t]);
        const Fl = Array.from(mesh.F), Ll = Array.from(labels);
        for (const loop of bl) {
          const r = owner.get(loop[0] * 0x200000 + loop[1]) ?? owner.get(loop[1] * 0x200000 + loop[0]) ?? Ll[0];
          for (let i = 1; i + 1 < loop.length; i++) { Fl.push(loop[0], loop[i + 1], loop[i]); Ll.push(r); }
        }
        mesh = { V: mesh.V, F: Int32Array.from(Fl) }; labels = Int32Array.from(Ll);
        ({ mesh, labels } = dropDegenerate(mesh, labels, topo.scale));
      }
      // what's still open is a sliver of a slit (a point sitting on the opposite edge): merge its shortest edge's ends
      for (let pass = 0; pass < 4; pass++) {
        const left = boundaryLoops(mesh.F);
        if (!left.length || !left.every((l) => l.length <= 8)) break;
        const Fm = Int32Array.from(mesh.F), Vm = mesh.V;
        const d = (u: number, w: number) => Math.hypot(Vm[3 * u] - Vm[3 * w], Vm[3 * u + 1] - Vm[3 * w + 1], Vm[3 * u + 2] - Vm[3 * w + 2]);
        const remap = new Map<number, number>();
        for (const loop of left) {
          let bi = 0, bd = Infinity;
          for (let i = 0; i < loop.length; i++) { const dd = d(loop[i], loop[(i + 1) % loop.length]); if (dd < bd) { bd = dd; bi = i; } }
          remap.set(loop[(bi + 1) % loop.length], loop[bi]);
        }
        for (let i = 0; i < Fm.length; i++) Fm[i] = remap.get(Fm[i]) ?? Fm[i];
        mesh = { V: Vm, F: Fm };
        ({ mesh, labels } = dropDegenerate(mesh, labels, topo.scale));
      }
    }
    if (boundaryLoops(mesh.F).length) {
      // (the blends that left the gaps: theirs are the vertices slid to where the gaps are)
      if (culprits) {
        const q = topo.scale * 1e-6, key = (W: ArrayLike<number>, v: number) => `${Math.round(W[3 * v] / q)},${Math.round(W[3 * v + 1] / q)},${Math.round(W[3 * v + 2] / q)}`;
        const at = new Set<string>();
        for (const l of boundaryLoops(mesh.F)) for (const v of l) at.add(key(mesh.V, v));
        for (const b of blends) for (const t of c.byId.get(b.rid)!.tris) for (let k = 0; k < 3; k++) if (at.has(key(V, topo.F[3 * t + k]))) culprits.add(b.rid);
      }
      if ((globalThis as any).DBG) { const bl = boundaryLoops(mesh.F); console.log("  defeature: blends left", bl.length, "open loops, sizes", bl.slice(0, 12).map((l) => l.length).join(","), "blends", blends.length, "corners", corners.length, bl.slice(0, 4).map((l) => l.map((v) => [0, 1, 2].map((k) => mesh.V[3 * v + k].toFixed(2)).join(",")).join(" ")).join(" | ")); }
      return null;
    }
  }
  // then holes: take out their walls
  const holeIds = new Set([...holes.flatMap((h) => h.remove), ...pockets.flatMap((p) => p.remove)]);
  if (holeIds.size) {
    const F2: number[] = [], L2: number[] = [];
    for (let t = 0; t < labels.length; t++) if (!holeIds.has(labels[t])) { F2.push(mesh.F[3 * t], mesh.F[3 * t + 1], mesh.F[3 * t + 2]); L2.push(labels[t]); }
    mesh = { V: mesh.V, F: Int32Array.from(F2) }; labels = Int32Array.from(L2);
  }
  // fill each remaining gap that lies on a hole's opening face
  const openingIds = new Set([...holes.flatMap((h) => h.openings), ...pockets.map((p) => p.opening)]);
  const loops = boundaryLoops(mesh.F);
  if (loops.length) {
    const owner = new Map<number, number>();
    for (let t = 0; t < mesh.F.length / 3; t++) for (let k = 0; k < 3; k++) owner.set(mesh.F[3 * t + k] * 0x200000 + mesh.F[3 * t + ((k + 1) % 3)], labels[t]);
    const Vl = Array.from(mesh.V), Fl = Array.from(mesh.F), Ll = Array.from(labels);
    for (const loop of loops) {
      const r = owner.get(loop[0] * 0x200000 + loop[1]);
      if (r === undefined || !openingIds.has(r)) return null;
      const model = c.byId.get(r)!.model!;
      let cen: V3 = [0, 0, 0];
      for (const v of loop) cen = add(cen, scale([Vl[3 * v], Vl[3 * v + 1], Vl[3 * v + 2]], 1 / loop.length));
      cen = fit.project(model, cen);
      const ci = Vl.length / 3; Vl.push(...cen);
      for (let i = 0; i < loop.length; i++) { Fl.push(loop[(i + 1) % loop.length], loop[i], ci); Ll.push(r); }
    }
    mesh = { V: Float64Array.from(Vl), F: Int32Array.from(Fl) };
    labels = Int32Array.from(Ll);
  }
  if (boundaryLoops(mesh.F).length) return null;
  return { mesh, labels };
}

/** merge vertices sitting at the same place (within eps) */
function weldSame(m: RawMesh, labels: Int32Array, eps: number): { mesh: RawMesh; labels: Int32Array } {
  const cell = Math.max(eps * 10, 1e-12);
  // a grid of cells, each a list of the vertices kept in it (first, next…), in the order they came
  const nv = m.V.length / 3;
  const cellOf = new TripleMap(nv);
  const head: number[] = [], tail: number[] = [];
  const next = new Int32Array(nv).fill(-1);
  const remap = new Int32Array(nv);
  for (let v = 0; v < nv; v++) {
    const x = m.V[3 * v], y = m.V[3 * v + 1], z = m.V[3 * v + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let hit = -1;
    for (let i = -1; i <= 1 && hit < 0; i++) for (let j = -1; j <= 1 && hit < 0; j++) for (let k = -1; k <= 1 && hit < 0; k++) {
      const c = cellOf.get(cx + i + 0, cy + j + 0, cz + k + 0);
      if (c < 0) continue;
      for (let w = head[c]; w >= 0; w = next[w]) if (hyp(m.V[3 * w] - x, m.V[3 * w + 1] - y, m.V[3 * w + 2] - z) <= eps) { hit = w; break; }
    }
    if (hit >= 0) remap[v] = hit;
    else {
      remap[v] = v;
      const c = cellOf.getOrSet(cx + 0, cy + 0, cz + 0, head.length);
      if (c < 0) { head.push(v); tail.push(v); } else { next[tail[c]] = v; tail[c] = v; }
    }
  }
  return { mesh: { V: m.V, F: m.F.map((v) => remap[v]) as Int32Array }, labels };
}

/** drop triangles that collapsed (two corners at one point, or no area) */
function dropDegenerate(m: RawMesh, labels: Int32Array, scl: number): { mesh: RawMesh; labels: Int32Array } {
  const F: number[] = [], L: number[] = [];
  const seen = new TripleMap(m.F.length / 3);
  const minA = (scl * 1e-10) ** 2;
  for (let t = 0; t < m.F.length / 3; t++) {
    const a = m.F[3 * t], b = m.F[3 * t + 1], c = m.F[3 * t + 2];
    if (a === b || b === c || a === c) continue;
    const pa: V3 = [m.V[3 * a], m.V[3 * a + 1], m.V[3 * a + 2]], pb: V3 = [m.V[3 * b], m.V[3 * b + 1], m.V[3 * b + 2]], pc: V3 = [m.V[3 * c], m.V[3 * c + 1], m.V[3 * c + 2]];
    const cr = cross(sub(pb, pa), sub(pc, pa));
    if (dot(cr, cr) <= minA) continue;
    const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
    if (seen.getOrSet(lo, a + b + c - lo - hi, hi, 1) >= 0) continue;
    F.push(a, b, c); L.push(labels[t]);
  }
  const out = compactWithLabels({ V: m.V, F: Int32Array.from(F) });
  return { mesh: out, labels: Int32Array.from(L) };
}
function compactWithLabels(m: RawMesh): RawMesh { return compact(m); }

/**
 * Close the seams left where a blend was taken out: both faces now end on the same sharp edge, but with their own
 * vertices along it. Split each open edge at the other side's vertices lying on it (T-junctions) until they pair up.
 */
function zip(m: RawMesh, labels: Int32Array, scl: number): { mesh: RawMesh; labels: Int32Array } {
  let F = Array.from(m.F), L = Array.from(labels);
  const V = m.V;
  const P = (v: number): V3 => [V[3 * v], V[3 * v + 1], V[3 * v + 2]];
  for (let iter = 0; iter < 12; iter++) {
    const nt = F.length / 3;
    const he = new TripleMap(3 * nt);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) he.getOrSet(F[3 * t + k], F[3 * t + ((k + 1) % 3)], 0, 1);
    const open: [number, number, number][] = []; // triangle, k, (edge a→b = F[3t+k] → F[3t+k+1])
    const bverts = new Set<number>();
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
      const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)];
      if (he.get(b, a, 0) < 0) { open.push([t, k, 0]); bverts.add(a); bverts.add(b); }
    }
    if (!open.length) break;
    // spatial hash of the open vertices
    let avg = 0; for (const [t, k] of open) avg += dist(P(F[3 * t + k]), P(F[3 * t + ((k + 1) % 3)]));
    const cell = Math.max(avg / open.length, scl * 1e-6);
    const grid = new Map<string, number[]>();
    const ck = (p: V3) => `${Math.floor(p[0] / cell)},${Math.floor(p[1] / cell)},${Math.floor(p[2] / cell)}`;
    for (const v of bverts) { const k = ck(P(v)); (grid.get(k) ?? grid.set(k, []).get(k)!).push(v); }
    const split = new Map<number, { k: number; pts: number[] }>();
    for (const [t, k] of open) {
      if (split.has(t)) continue;
      const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)];
      const pa = P(a), pb = P(b), d = sub(pb, pa), l2 = dot(d, d);
      if (l2 <= 0) continue;
      const l = Math.sqrt(l2);
      const lo = [Math.min(pa[0], pb[0]), Math.min(pa[1], pb[1]), Math.min(pa[2], pb[2])], hi = [Math.max(pa[0], pb[0]), Math.max(pa[1], pb[1]), Math.max(pa[2], pb[2])];
      const found: [number, number][] = [];
      for (let x = Math.floor(lo[0] / cell) - 1; x <= Math.floor(hi[0] / cell) + 1; x++)
        for (let y = Math.floor(lo[1] / cell) - 1; y <= Math.floor(hi[1] / cell) + 1; y++)
          for (let z = Math.floor(lo[2] / cell) - 1; z <= Math.floor(hi[2] / cell) + 1; z++)
            for (const w of grid.get(`${x},${y},${z}`) ?? []) {
              if (w === a || w === b) continue;
              const pw = P(w), s = dot(sub(pw, pa), d) / l2;
              if (s <= 1e-6 || s >= 1 - 1e-6) continue;
              // on the edge (a seam along a curve allows the chord's own sag)
              const off = len(sub(sub(pw, pa), scale(d, s)));
              if (off > Math.max(0.12 * l, scl * 1e-7)) continue;
              found.push([s, w]);
            }
      if (found.length) split.set(t, { k, pts: found.sort((x, y) => x[0] - y[0]).map((x) => x[1]) });
    }
    if (!split.size) break;
    const NF: number[] = [], NL: number[] = [];
    for (let t = 0; t < nt; t++) {
      const s = split.get(t);
      if (!s) { NF.push(F[3 * t], F[3 * t + 1], F[3 * t + 2]); NL.push(L[t]); continue; }
      const a = F[3 * t + s.k], b = F[3 * t + ((s.k + 1) % 3)], cc = F[3 * t + ((s.k + 2) % 3)];
      const chain = [a, ...s.pts, b];
      for (let i = 0; i + 1 < chain.length; i++) { NF.push(chain[i], chain[i + 1], cc); NL.push(L[t]); }
    }
    F = NF; L = NL;
  }
  return { mesh: { V, F: Int32Array.from(F) }, labels: Int32Array.from(L) };
}
