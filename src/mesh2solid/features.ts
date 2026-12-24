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
  /** how long it runs (its biggest extent) */
  length?: number;
  /** a round that eases into its faces (its radius changes across it: a conic or curvature-continuous corner, or a
   *  round cut into a few dozen flats) taken as the circular fillet that fits it best: how far off that circle it is,
   *  allowed for where the part is checked against the mesh */
  slack?: number;
}
export interface HoleRec {
  /** regions taken out (walls, floor, counterbore, countersink) and the opening faces whose gap gets filled */
  remove: number[]; openings: number[];
  /** goes right through, but more of the part lies beyond its far end (so it's cut to its depth, not "through all") */
  blocked?: boolean;
  /** its wall is an internal thread: a tapped hole (the thread's region, as found) */
  tapped?: ThreadRec;
  /** nutTrap: a hex pocket for a nut, from the face down, over the bolt's hole */
  kind: "simple" | "counterbore" | "countersink" | "nutTrap";
  diameter: number; depth: number; through: boolean; flat: boolean;
  cbDiameter?: number; cbDepth?: number; csDiameter?: number; csAngle?: number;
  /** a nut trap's pocket: across its flats, how deep, and the way one flat faces (out from the axis, across the face) */
  nutAF?: number; nutDepth?: number; flatDir?: V3;
  /** on the axis where it enters, and the direction out of the hole there */
  origin: V3; normal: V3;
  /** a through hole's chamfered far rim: put back as a chamfer after the hole (`size` across the face, `size2` down the
   * bore when they differ; `along` the face) */
  rimChamfer?: { size: number; size2?: number; edgePoint: V3; along: { p: V3; n: V3 } };
  /** a pointed roof over a hole lying on its side: put back as a Teardrop step after the hole (`point` on the wall) */
  teardrop?: { up: V3; angle: number; flat: boolean; point: V3 };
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

/**
 * Does round F meet neighbour n along its length (n is a face it rolls off) rather than across it (n carries the round
 * on)? The boundary they share is compared with the way the round runs there: a cylinder's axis, a torus's ring.
 */
function runsAlong(c: Ctx, F: Region, n: Region): boolean {
  const vs = c.pairV.get(pk(F.id, n.id));
  if (!vs || vs.size < 2 || !F.model) return false;
  const m = F.model as any;
  if (m.type !== "cylinder" && m.type !== "torus") return false;
  // each boundary point by where it is on the round: how far along it (along the axis, or round the ring) and how far
  // round its section; a boundary along the round spreads the first way, one across it the second
  const along: number[] = [], round: number[] = [];
  for (const v of vs) {
    const p = c.topo.vertex(v);
    if (m.type === "cylinder") {
      const d = sub(p, m.origin), h = dot(d, m.axis), w = sub(d, scale(m.axis, h));
      const [u, uu] = perpBasis(m.axis);
      along.push(h); round.push(m.radius * Math.atan2(dot(w, uu), dot(w, u)));
    } else {
      const d = sub(p, m.center), h = dot(d, m.axis), w = sub(d, scale(m.axis, h)), rho = Math.hypot(...w);
      const [u, uu] = perpBasis(m.axis);
      along.push(m.major * Math.atan2(dot(w, uu), dot(w, u)));
      round.push(m.minor * Math.atan2(h, rho - m.major));
    }
  }
  // (angles unwrapped round the largest gap, so a run across ±180° isn't taken for a whole turn)
  const spread = (xs: number[], period: number) => {
    if (period > 0) {
      const s = [...xs].sort((a, b) => a - b);
      let gap = s[0] + period - s[s.length - 1], at = 0;
      for (let i = 1; i < s.length; i++) if (s[i] - s[i - 1] > gap) { gap = s[i] - s[i - 1]; at = i; }
      return period - gap + (at === 0 ? 0 : 0);
    }
    return Math.max(...xs) - Math.min(...xs);
  };
  const sa = spread(along, m.type === "torus" ? 2 * Math.PI * m.major : 0);
  const sr = spread(round, m.type === "cylinder" ? 2 * Math.PI * m.radius : 2 * Math.PI * m.minor);
  return sa > sr;
}

/**
 * A round's second face when it doesn't border the round directly: a flat or turned face beside the round's
 * neighbours (not the first face) on whose surface the round's free side lies, meeting it tangentially there.
 */
function farSupport(c: Ctx, F: Region, first: Region, nb: Region[]): Region | null {
  if (!F.model) return null;
  const r = (F.model as any).radius ?? (F.model as any).minor;
  const own = new Set(regionVerts(c, F));
  // the round's points farthest from the first face: along its free side
  const firstM = first.model as Model;
  const pts = [...own].map((v) => c.topo.vertex(v)).filter((p) => Math.abs(fit.distanceP(firstM, p)) > 0.9 * r * (1 - Math.cos(Math.PI / 4)));
  if (pts.length < 2) return null;
  let best: Region | null = null, bestN = 0;
  const seen = new Set<number>([F.id, first.id]);
  for (const n of nb) for (const m of c.nbrs.get(n.id) ?? []) {
    if (seen.has(m)) continue; seen.add(m);
    const R = c.byId.get(m);
    if (!analytic(R) || (R.model.type !== "plane" && R.model.type !== "cylinder" && R.model.type !== "cone")) continue;
    // its surface touches the round along a line: some of the round's points lie on it, and where they do the two
    // surfaces face the same way
    let on = 0;
    for (const p of pts) if (Math.abs(fit.distanceP(R.model, p)) <= Math.max(4 * c.tol, 0.01 * r) && Math.abs(dot(fit.normalAt(R.model, p), fit.normalAt(F.model, p))) > Math.cos(6 * DEG)) on++;
    if (on >= 2 && on > bestN) { bestN = on; best = R; }
  }
  return best;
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
function edgeMid(c: Ctx, verts: number[], ms: Model[], size: number, tris?: ArrayLike<number>): V3 | null {
  // where the blend's vertices land on the edge: the edge point must lie among them
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  for (const v of verts) {
    const q = onAll(ms, c.topo.vertex(v), c.tol, 6 * size + c.tol);
    if (!q) continue;
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], q[k]); hi[k] = Math.max(hi[k], q[k]); }
  }
  // (between two flat faces it's straight: halfway along. Where they meet at 30° the edge is four times the round's size away, too far for what follows,
  // and the point came out at its end: a robot arm had the edge beside it rounded, and then all of them left in the solid)
  if (ms.length === 2 && ms.every((m) => m.type === "plane") && lo[0] <= hi[0]) return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const inside = (q: V3) => [0, 1, 2].every((k) => q[k] >= lo[k] - c.tol * 10 && q[k] <= hi[k] + c.tol * 10);
  const cen = verts.reduce<V3>((s, v) => add(s, scale(c.topo.vertex(v), 1 / verts.length)), [0, 0, 0]);
  const q = onAll(ms, cen, c.tol, 3 * size + c.tol);
  if (q && inside(q)) return q;
  // (the middle of one of its triangles before one of its corners: those of a strip are all at its two ends)
  if (tris?.length) {
    const TC = c.topo.TC; let best = -1, bd = Infinity;
    for (let i = 0; i < tris.length; i++) { const t = 3 * tris[i], d = Math.hypot(TC[t] - cen[0], TC[t + 1] - cen[1], TC[t + 2] - cen[2]); if (d < bd) { bd = d; best = t; } }
    const m = onAll(ms, [TC[best], TC[best + 1], TC[best + 2]], c.tol, 6 * size + c.tol); if (m && inside(m)) return m;
  }
  return onAll(ms, nearestVert(c, verts), c.tol, 6 * size + c.tol);
}

/** project points onto where several surfaces meet; null if they don't meet near there */
function onAll(models: Model[], p: V3, tol: number, maxMove: number): V3 | null {
  const q = fit.projectMulti(models, p);
  if (!q.every(Number.isFinite) || dist(q, p) > maxMove) return null;
  // (a surface running tangentially into another — a round's flat wall carrying on from its curve — only touches it
  // along a line, and parts from it quadratically: a fit's last hundredth of a millimetre moves that line a lot, so
  // there it's held to the size of the move instead)
  const n = models.map((m) => fit.normalAt(m, q));
  for (let i = 0; i < models.length; i++) {
    const d = Math.abs(fit.distanceP(models[i], q));
    if (d <= Math.max(tol, 1e-6)) continue;
    // (two flat faces facing the same way aren't tangent: they're apart)
    const tangentToAnother = n.some((x, j) => j !== i && (models[i].type !== "plane" || models[j].type !== "plane") && Math.abs(dot(x, n[i])) > Math.cos(8 * DEG));
    if (!tangentToAnother || d > Math.max(4 * tol, Math.min(0.1, 0.05 * Math.min(maxMove, dist(q, p) + tol)))) return null;
  }
  return q;
}

/**
 * "nice" value: a round number of tenths of a millimetre, or a 64th of an inch, when the measurement allows it. The roundest one it can't be told
 * from; failing that, one within a hundredth of it. (Within a hundredth straight away, a 1 inch round came in as 25.5 mm and a 1½ inch hole as
 * 38: a tenth of a millimetre off the mesh all round, until v0.28.)
 */
export function niceSize(x: number, tol: number): number {
  const inch = Math.round((x / 25.4) * 64) / 64 * 25.4;
  for (const slack of [Math.max(tol * 2, x * 0.002, 0.005), Math.max(tol * 2, x * 0.01, 0.005)]) {
    for (const step of [0.5, 0.1, 0.05]) { const r = Math.round(x / step) * step; if (r > 0 && Math.abs(r - x) <= slack) return +r.toFixed(3); }
    if (inch > 0 && Math.abs(inch - x) <= slack) return inch;
  }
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
      // (a scrap where rounds meet — a bit of torus no longer than it is round — isn't a fillet of its own: it goes
      // with the fillets round it, as a corner)
      if (c.topo.area(F.tris) < r * r) continue;
      const tang = nb.filter((n) => tangent(c, F, n));
      const same = (x: number) => Math.abs(x - r) < Math.max(c.tol * 4, r * 0.01);
      // a neighbour that is another piece of the same rounded edge (a fillet running on round a corner) isn't a support:
      // they meet across the round, where the ball rolling along it is. A round of the same size it meets along its
      // length is one it rolls off (every edge of a rib rounded alike: the round where the rib's top round meets the
      // wall leans on that round)
      const chain = tang.filter((n) => isRoundish(n) && same(sizeOf(n)) && !runsAlong(c, F, n));
      // the supports are the two faces it rolls off along its length; a ball where it meets other fillets at a corner
      // touches only its end
      const rest = tang.filter((n) => !chain.includes(n)).sort((x, y) => (c.pairLen.get(pk(F.id, y.id)) ?? 0) - (c.pairLen.get(pk(F.id, x.id)) ?? 0));
      // (the faces met along its length first: a ball or a round met across its end is where it stops, not a face it
      // rounds off)
      const endish = (n: Region) => n.model?.type === "sphere" || (isRoundish(n) && same(sizeOf(n)));
      const sup = [...rest.filter((n) => runsAlong(c, F, n)), ...rest.filter((n) => !runsAlong(c, F, n) && !endish(n))].slice(0, 2);
      rest.sort((x, y) => (sup.includes(x) ? 0 : 1) - (sup.includes(y) ? 0 : 1));
      // (only one face found along it: the other may sit past a sliver of facets the mesher left along the round's
      // edge — a face two steps off that the round's free side lies on, and turns into, is the other)
      if (sup.length === 1) { const far = farSupport(c, F, sup[0], nb); if (far) sup.push(far); }
      const ends = rest.slice(2);
      if ((globalThis as any).DBG) console.log("fillet?", F.id, F.model.type, r.toFixed(3), "nb", nb.map((n) => n.id + ":" + (n.model?.type ?? "free")).join(" "), "tang", tang.map((n) => n.id).join(","), "chain", chain.map((n) => n.id).join(","), "sup", sup.map((n) => n.id).join(","), "ends", ends.map((n) => n.id).join(","));
      if (sup.length !== 2 || !analytic(sup[0]) || !analytic(sup[1])) continue;
      // its ends: a ball or a torus of its own radius where it meets other rounds, or the scraps a CAD program leaves
      // there instead (see findCorners)
      const scrap = (n: Region) => c.topo.area(n.tris) <= 4 * r * r && n.model?.type !== "plane";
      // (or another round of its size meeting it at its end: two rounds that meet at a corner without a ball between)
      if (!ends.every((n) => (n.model?.type === "sphere" && same((n.model as any).radius)) || (isRoundish(n) && same(sizeOf(n))) || scrap(n))) continue;
      const [A, B] = sup as [Region & { model: any }, Region & { model: any }];
      // where the two faces meet: every vertex of the fillet slides onto that edge, not far
      const ms = [A.model, B.model];
      let ok = true, mid: V3 | null = null;
      for (const v of verts) if (!onAll(ms, c.topo.vertex(v), c.tol, 4 * r + c.tol)) { ok = false; if ((globalThis as any).DBG) console.log("  vert fails", v, c.topo.vertex(v), fit.projectMulti(ms, c.topo.vertex(v))); break; }
      if (ok) mid = edgeMid(c, verts, ms, r, F.tris);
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
      const mid = edgeMid(c, verts, ms, Math.max(r1, r2), F.tris);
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
      const mid = edgeMid(c, verts, ms, d, F.tris);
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
  for (const b of out) {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (const v of regionVerts(c, c.byId.get(b.rid)!)) { const p = c.topo.vertex(v); for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } }
    b.length = dist(lo, hi);
  }
  easingRounds(c, skip, out);
  // where two candidates lean on each other, the narrower one is the blend. A round that runs along another blend
  // (the round on a wall's top edge carrying on round the fillet down its inside corner) is a blend on a blend: both
  // come out, and the steps put the one it leans on back first (see `blendLevels`)
  out.sort((a, b) => a.size - b.size);
  const keep: Blend[] = [];
  const kept = new Set<number>(), leaned = new Set<number>();
  for (const b of out) {
    // (a flat strip something leans on is a face, not a chamfer)
    if (b.supports.some((s) => kept.has(s)) || (leaned.has(b.rid) && b.kind !== "fillet")) continue;
    keep.push(b); kept.add(b.rid); b.supports.forEach((s) => leaned.add(s));
  }
  return keep;
}

/**
 * Rounds that ease into their faces (roadmap C13): a corner between two flat faces whose round isn't one circle in
 * section — a conic or curvature-continuous corner from SolidWorks or Creo (tight in the middle, gentle where it meets
 * the faces), or a round a mesher cut into a few dozen flats. It grows as a run of cylinders of different radii side by
 * side (and the odd flat strip), every one along the same edge. When the circle tangent to both faces that fits the run
 * best is within a few percent of its size, the run is that fillet; how far off it is goes with it (`slack`), for the
 * check against the mesh.
 */
function easingRounds(c: Ctx, skip: Set<number>, out: Blend[]) {
  const taken = new Set<number>([...skip, ...out.map((b) => b.rid), ...out.flatMap((b) => b.supports)]);
  const along = (r: Region, a: V3) => !!r.model && ((r.model.type === "cylinder" && Math.abs(dot((r.model as any).axis, a)) > 0.9995) || (r.model.type === "plane" && Math.abs(dot((r.model as any).normal, a)) < 0.02));
  const areaOf = (r: Region) => c.topo.area(r.tris);
  let total = 0; for (const r of c.regions) total += areaOf(r);
  const seen = new Set<number>();
  for (const S of c.regions) {
    if (taken.has(S.id) || seen.has(S.id) || S.model?.type !== "cylinder") continue;
    const a = (S.model as any).axis as V3;
    // the run: cylinders along the same edge (and flat strips), joined smoothly
    const run = [S]; seen.add(S.id);
    for (let i = 0; i < run.length; i++) for (const n of c.nbrs.get(run[i].id) ?? []) {
      const N = c.byId.get(n);
      if (!N || taken.has(n) || seen.has(n) || run.includes(N) || !along(N, a) || !tangent(c, run[i], N)) continue;
      if (N.model!.type === "plane" && areaOf(N) > 0.01 * total) continue;
      seen.add(n); run.push(N);
    }
    if (run.length < 2 || run.length > 60) continue;
    const inRun = new Set(run.map((r) => r.id));
    // the two flat faces it eases into: met smoothly, along the same edge
    const ends = new Set<number>();
    for (const r of run) for (const n of c.nbrs.get(r.id) ?? []) { const N = c.byId.get(n); if (N && !inRun.has(n) && N.model?.type === "plane" && along(N, a) && tangent(c, r, N)) ends.add(n); }
    if (ends.size !== 2) continue;
    const [A, B] = [...ends].map((x) => c.byId.get(x)!) as [Region & { model: any }, Region & { model: any }];
    const nA = outward(c, A), nB = outward(c, B);
    const turn = Math.acos(Math.max(-1, Math.min(1, dot(nA, nB))));
    if (turn < 20 * DEG || turn > 160 * DEG) continue;
    // the section square to the edge: the run's points, and where the two faces meet in it
    const [u, v] = perpBasis(a);
    const pts: [number, number][] = [];
    for (const r of run) for (const x of regionVerts(c, r)) { const p = c.topo.vertex(x); pts.push([dot(p, u), dot(p, v)]); }
    const lineOf = (m: any): { n: [number, number]; d: number } => { const n2: [number, number] = [dot(m.normal, u), dot(m.normal, v)]; const l = Math.hypot(...n2); return { n: [n2[0] / l, n2[1] / l], d: dot(m.origin, m.normal) / l }; };
    const LA = lineOf(A.model), LB = lineOf(B.model);
    const det = LA.n[0] * LB.n[1] - LA.n[1] * LB.n[0];
    if (Math.abs(det) < 1e-6) continue;
    const q: [number, number] = [(LA.d * LB.n[1] - LB.d * LA.n[1]) / det, (LA.n[0] * LB.d - LB.n[0] * LA.d) / det];
    // each face runs from the corner q away from the other: its direction in the section, towards the run's points
    const dirOf = (L: { n: [number, number] }) => { let t: [number, number] = [-L.n[1], L.n[0]]; let s0 = 0; for (const p of pts) s0 += (p[0] - q[0]) * t[0] + (p[1] - q[1]) * t[1]; if (s0 < 0) t = [-t[0], -t[1]]; return t; };
    const tA = dirOf(LA), tB = dirOf(LB);
    const ca = tA[0] * tB[0] + tA[1] * tB[1], half = Math.acos(Math.max(-1, Math.min(1, ca))) / 2;
    const w = [tA[0] + tB[0], tA[1] + tB[1]], wl = Math.hypot(w[0], w[1]); w[0] /= wl; w[1] /= wl;
    // the circle tangent to both, of radius R: how far the run strays from it (beyond its tangent points, from the faces)
    const dev = (R: number) => {
      const k = R / Math.sin(half), o = [q[0] + w[0] * k, q[1] + w[1] * k], tl = R / Math.tan(half);
      let worst = 0;
      for (const p of pts) {
        const sA = (p[0] - q[0]) * tA[0] + (p[1] - q[1]) * tA[1], sB = (p[0] - q[0]) * tB[0] + (p[1] - q[1]) * tB[1];
        let d: number;
        if (sA > tl && sA >= sB) d = Math.abs((p[0] - q[0]) * LA.n[0] + (p[1] - q[1]) * LA.n[1]);
        else if (sB > tl) d = Math.abs((p[0] - q[0]) * LB.n[0] + (p[1] - q[1]) * LB.n[1]);
        else d = Math.abs(Math.hypot(p[0] - o[0], p[1] - o[1]) - R);
        worst = Math.max(worst, d);
      }
      return worst;
    };
    // (the search spans from a tenth to twice how far back the run starts)
    let reach = 0; for (const p of pts) reach = Math.max(reach, Math.hypot(p[0] - q[0], p[1] - q[1]));
    let lo = 0.05 * reach * Math.tan(half), hi = 2 * reach * Math.tan(half);
    const gr = (Math.sqrt(5) - 1) / 2;
    let x1 = hi - gr * (hi - lo), x2 = lo + gr * (hi - lo), f1 = dev(x1), f2 = dev(x2);
    for (let it = 0; it < 60 && hi - lo > 1e-5 * reach; it++) {
      if (f1 < f2) { hi = x2; x2 = x1; f2 = f1; x1 = hi - gr * (hi - lo); f1 = dev(x1); }
      else { lo = x1; x1 = x2; f1 = f2; x2 = lo + gr * (hi - lo); f2 = dev(x2); }
    }
    const R = niceSize((lo + hi) / 2, c.tol), off = dev(R);
    if ((globalThis as any).DBG) console.log("easing?", run.map((r) => r.id).join(","), "between", A.id, B.id, "R", R.toFixed(3), "off", off.toFixed(4));
    if (!(off <= Math.max(4 * c.tol, 0.035 * R))) continue;
    // where the two faces meet, by the run
    const cen = run.flatMap((r) => regionVerts(c, r)).reduce<V3>((acc, x, _i, all) => add(acc, scale(c.topo.vertex(x), 1 / all.length)), [0, 0, 0]);
    const mid = onAll([A.model, B.model], cen, c.tol, 10 * reach);
    if (!mid) continue;
    for (const r of run) out.push({ rid: r.id, kind: "fillet", size: R, supports: [A.id, B.id], edgePoint: mid, slack: off + 2 * c.tol });
    run.forEach((r) => taken.add(r.id));
  }
}

/**
 * How deep each blend sits: 0 for one rounding off two faces, one more than the deepest blend it leans on otherwise.
 * Steps go back on shallowest first.
 */
export function blendLevels(blends: Blend[]): Map<number, number> {
  const byRid = new Map(blends.map((b) => [b.rid, b]));
  const lv = new Map<number, number>();
  const at = (b: Blend, depth = 0): number => {
    const k = lv.get(b.rid);
    if (k !== undefined) return k;
    if (depth > 8) return 0;
    let l = 0;
    for (const s of b.supports) { const o = byRid.get(s); if (o) l = Math.max(l, at(o, depth + 1) + 1); }
    lv.set(b.rid, l);
    return l;
  };
  for (const b of blends) at(b);
  return lv;
}

/** the faces a blend really rounds off: a support that's another blend (taken out too) stands for that one's own */
function baseSupports(blends: Blend[]): Map<number, Set<number>> {
  const byRid = new Map(blends.map((b) => [b.rid, b]));
  const out = new Map<number, Set<number>>();
  const of = (b: Blend, depth = 0): Set<number> => {
    let s = out.get(b.rid);
    if (s) return s;
    s = new Set();
    for (const x of b.supports) { const o = byRid.get(x); if (o && depth < 8) of(o, depth + 1).forEach((y) => s!.add(y)); else s.add(x); }
    out.set(b.rid, s);
    return s;
  };
  for (const b of blends) of(b);
  return out;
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
  const base = baseSupports(blends);
  const sup = new Map<number, Set<number>>();
  for (const b of blends) sup.set(b.rid, new Set(base.get(b.rid)));
  const sizeOf = new Map<number, number>(blends.map((b) => [b.rid, b.size]));
  // (a corner patch leans on what every blend round its cluster leans on)
  for (const cl of cornerClusters(c, corners, new Set(blends.map((b) => b.rid)))) {
    const s = new Set<number>();
    let sz = 0;
    for (const rid of cl.blends) { const b = blends.find((x) => x.rid === rid)!; base.get(rid)!.forEach((x) => s.add(x)); sz = Math.max(sz, b.size, b.size2 ?? 0); }
    for (const k of cl.members) { sup.set(k, s); sizeOf.set(k, sz); }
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
    // (a point with nothing but taken-out faces round it goes with them: only the edges of the faces left matter)
    if ([...regs].every((r) => removed.has(r))) continue;
    const S = supportsAt(regs);
    const models = [...S].map((r) => c.byId.get(r)).filter(analytic).map((r) => r.model);
    if (models.length < S.size) { if ((globalThis as any).DBG) console.log("  bad: freeform around", v, [...S]); regs.forEach((r) => removed.has(r) && bad.add(r)); continue; }
    const q = onAll(models, c.topo.vertex(v), c.tol, 6 * sizeAt(regs) + 4 * c.tol);
    if (!q) { missed.push(v); continue; }
    pos.set(v, q);
  }
  // where faces taken out together meet a face that stays (a fillet running into the round of a wall's end, a cluster
  // of corner scraps), more faces lean in than meet at one place: the point goes to the corner of the most faces there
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
  const cornerSet = new Set(corners);
  for (const v of missed) {
    if (pos.has(v)) continue;
    const regs = vregs.get(v)!;
    // in a cluster of corner scraps between several rounds, more faces lean in than meet at one place: each point goes
    // to the nearest place where most of them do (the cluster folds into the corners and the edge between them)
    // (and where two taken-out faces' seam reaches a face that stays, the same)
    if ([...regs].some((r) => cornerSet.has(r)) || [...regs].filter((r) => removed.has(r)).length >= 2) { const q = corner(v); if (q) { pos.set(v, q); continue; } }
    if ((globalThis as any).DBG) console.log("  bad: no meet", v, [...regs], [...supportsAt(regs)], c.topo.vertex(v));
    regs.forEach((r) => removed.has(r) && bad.add(r));
  }
  // a face left beside them mustn't fold over: a point sent to the wrong place where several faces meet (a corner a
  // few millimetres along the edge from where it belongs) turns its facets inside out. Whatever sent it there stays
  // (on the faces the blends round off: a scrap beside them may crumple, and comes back as facets if it must)
  const leanedOn = new Set<number>(); for (const s of sup.values()) s.forEach((x) => leanedOn.add(x));
  for (let t = 0; t < c.topo.nf; t++) {
    if (removed.has(c.L[t]) || !leanedOn.has(c.L[t])) continue;
    const f = [c.topo.F[3 * t], c.topo.F[3 * t + 1], c.topo.F[3 * t + 2]];
    if (!f.some((v) => pos.has(v))) continue;
    const P = f.map((v) => pos.get(v) ?? c.topo.vertex(v));
    const n1 = cross(sub(P[1], P[0]), sub(P[2], P[0]));
    if (dot(n1, n1) < 1e-24) continue;
    const n0: V3 = [c.topo.TN[3 * t], c.topo.TN[3 * t + 1], c.topo.TN[3 * t + 2]];
    if (dot(n1, n0) >= 0) continue;
    // (blame the point that went furthest: the others only slid into their edges)
    let far = -1, fd = -1;
    for (const v of f) { const q = pos.get(v); if (q) { const dd = dist(q, c.topo.vertex(v)); if (dd > fd) { fd = dd; far = v; } } }
    // (a flat face is made again from its outline, not its facets: a thin facet beside a round, flipped by a point that
    // went only as far as the round's own size into its edge, is the mesher's — the check of the built part against the
    // mesh is what says a point went wrong)
    // (a flat face is made again from its outline, not its facets: a thin facet beside a round, flipped by a point that
    // went into the corner where three flat faces it leans on meet — every round round that corner taken out — is the
    // mesher's; the check of the built part against the mesh says if the point went wrong)
    if (!strictFolds && far >= 0 && c.byId.get(c.L[t])?.model?.type === "plane" && fd <= 6 * sizeAt(vregs.get(far)!) + 4 * c.tol) {
      const S = [...supportsAt(vregs.get(far)!)].map((r) => c.byId.get(r)?.model);
      const q = pos.get(far)!;
      if (S.length >= 3 && S.every((m) => m?.type === "plane" && Math.abs(fit.distanceP(m, q)) <= 4 * c.tol)) continue;
    }
    if ((globalThis as any).DBG) console.log("  bad: folds", t, c.L[t], f.map((v) => [...(vregs.get(v) ?? [])].join("/")).join(" "));
    for (const r of vregs.get(far) ?? []) if (removed.has(r)) bad.add(r);
  }
  if ((globalThis as any).DBG) for (const [v, q] of pos) {
    const regs = vregs.get(v); if (!regs) continue;
    for (const r of regs) { if (removed.has(r)) continue; const m = c.byId.get(r)?.model; if (m && Math.abs(fit.distanceP(m, q)) > 10 * c.tol) console.log("  defeature: off", v, r, m.type, [...regs].join(","), q.map((x) => x.toFixed(3)).join(","), "from", c.topo.vertex(v).map((x) => x.toFixed(3)).join(",")); }
  }
  return { pos, bad };
}

/**
 * Small patches where several blends meet: they go with the blends. The ball at a rounded box's corner touches
 * nothing but the fillets that meet there; where a round along a wall's top runs into the fillet down an inside
 * corner, CAD programs leave a cluster of scraps instead (bits of tori, cones, even facets — SolidWorks' corner
 * blends), shut in by the blends and the faces they round off. Either way the fillets make them again when they go
 * back on.
 */
function findCorners(c: Ctx, blends: Blend[]): number[] {
  const ids = new Set(blends.map((b) => b.rid));
  const sups = new Set(blends.flatMap((b) => b.supports));
  const base = baseSupports(blends);
  const bsize = new Map(blends.map((b) => [b.rid, Math.max(b.size, b.size2 ?? 0)]));
  const rmax = Math.max(0, ...bsize.values());
  const area = new Map<number, number>();
  const areaOf = (id: number) => { let a = area.get(id); if (a === undefined) { a = c.topo.area(c.byId.get(id)!.tris); area.set(id, a); } return a; };
  const cand = new Set<number>();
  for (const r of c.regions) if (!ids.has(r.id) && !sups.has(r.id) && r.model?.type !== "thread" && areaOf(r.id) <= 4 * rmax * rmax) cand.add(r.id);
  const out: number[] = [], seen = new Set<number>();
  for (const s of cand) {
    if (seen.has(s)) continue;
    const comp: number[] = [s]; seen.add(s);
    for (let i = 0; i < comp.length; i++) for (const n of c.nbrs.get(comp[i]) ?? []) if (cand.has(n) && !seen.has(n)) { seen.add(n); comp.push(n); }
    const inComp = new Set(comp);
    const touching = new Set<number>(), others = new Set<number>();
    for (const k of comp) for (const n of c.nbrs.get(k) ?? []) { if (ids.has(n)) touching.add(n); else if (!inComp.has(n)) others.add(n); }
    const dbgc = (why: string) => { if ((globalThis as any).DBG) console.log("corner?", comp.join(","), "blends", [...touching].join(","), "others", [...others].join(","), "->", why); };
    if (touching.size < 2) { dbgc("touches " + touching.size); continue; }
    // shut in by the blends it joins and the faces they round off
    const near = new Set<number>();
    for (const b of blends) if (touching.has(b.rid)) { b.supports.forEach((x) => near.add(x)); base.get(b.rid)!.forEach((x) => near.add(x)); }
    if ([...others].some((n) => !near.has(n))) { dbgc("open to " + [...others].filter((n) => !near.has(n)).join(",")); continue; }
    // small beside the rounds that meet there (a ball corner is an eighth of a ball: 1.6 r²)
    let sz2 = 0; for (const b of touching) sz2 += bsize.get(b)! ** 2;
    // …and compact: a corner, not a run of small faces along an edge (a lip, a notch) that happens to touch two rounds
    {
      const sizes = [...touching].map((b) => bsize.get(b)!).sort((a, b) => b - a);
      const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
      for (const k of comp) for (const v of regionVerts(c, c.byId.get(k)!)) { const p = c.topo.vertex(v); for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); } }
      if (dist(lo, hi) > 2.5 * (sizes[0] + sizes[1]) + 10 * c.tol) { dbgc("spread " + dist(lo, hi).toFixed(2)); continue; }
    }
    if (comp.reduce((s, k) => s + areaOf(k), 0) > 3 * sz2) { dbgc("big " + comp.reduce((s, k) => s + areaOf(k), 0).toFixed(2) + " vs " + (3 * sz2).toFixed(2)); continue; }
    dbgc("OK");
    out.push(...comp);
  }
  return out;
}

/** the corner patches in clusters, each with the blends it touches (`findCorners` makes them) */
function cornerClusters(c: Ctx, corners: number[], blendIds: Set<number>): { members: number[]; blends: number[] }[] {
  const cs = new Set(corners), seen = new Set<number>(), out: { members: number[]; blends: number[] }[] = [];
  for (const s of corners) {
    if (seen.has(s)) continue;
    const comp = [s]; seen.add(s);
    const bl = new Set<number>();
    for (let i = 0; i < comp.length; i++) for (const n of c.nbrs.get(comp[i]) ?? []) {
      if (cs.has(n) && !seen.has(n)) { seen.add(n); comp.push(n); }
      else if (blendIds.has(n)) bl.add(n);
    }
    out.push({ members: comp, blends: [...bl] });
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
    if (!isInternal(c, H)) continue;
    const cov = coverage(c, H);
    // (a hole printed on its side with a pointed roof — a teardrop — is a round hole and a Teardrop step)
    const roof = cov >= 200 * DEG ? teardropRoof(c, H) : null;
    if (cov < 300 * DEG && !roof) continue;
    const ends = endsOf(c, H, a, m.origin, roof ? new Set(roof.planes) : undefined);
    if (!ends) continue;
    let [top, bottom] = ends; // regions at the high and low end along the axis
    // (read both ways: with a cone at each end, the bigger is the countersink and the smaller a chamfer on the far rim)
    const res = classifyHole(c, H, a, m.origin, top, bottom, taken);
    const back = classifyHole(c, H, scale(a, -1) as V3, m.origin, bottom, top, taken);
    const sinks = (h: HoleRec | null) => h ? (h.csDiameter ?? h.cbDiameter ?? h.diameter) - (h.rimChamfer ? 2 * h.rimChamfer.size : 0) : -Infinity;
    let res2 = sinks(back) > sinks(res) ? back : res;
    if (roof && res2 && (res2.kind !== "simple" || res2.rimChamfer || res2.tapped)) res2 = null;
    if (!res2) continue;
    if (roof) { res2.remove.push(...roof.planes); res2.teardrop = { up: roof.up, angle: roof.angle, flat: roof.flat, point: roof.point }; }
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
/**
 * A teardrop's roof over a round hole lying on its side: two flat faces, each touching the wall where it leaves off,
 * leaning in to meet above it (or to a flat across the top, level with the hole's top). Which way is up, the roof's
 * slope from level, and a point on the wall's bottom (what the Teardrop step picks).
 */
function teardropRoof(c: Ctx, H: Region): { planes: number[]; up: V3; angle: number; flat: boolean; point: V3 } | null {
  const m = H.model as Extract<Model, { type: "cylinder" }>;
  const a = unit(m.axis), r = m.radius, slack = Math.max(4 * c.tol, 0.02 * r);
  const across = (n: V3) => unit(sub(n, scale(a, dot(n, a))));
  const tangent = (R: Region | undefined) => R?.model?.type === "plane" && Math.abs(dot(R.model.normal, a)) < 0.01 && Math.abs(Math.abs(dot(sub(m.origin, R.model.origin), R.model.normal)) - r) < slack;
  const walls = [...(c.nbrs.get(H.id) ?? [])].filter((n) => tangent(c.byId.get(n)));
  if (walls.length !== 2) return null;
  const [n1, n2] = walls.map((w) => across(outward(c, c.byId.get(w)!)));
  const up = unit(scale(addScaled(n1, n2, 1), -1));
  if (!Number.isFinite(up[0])) return null;
  const a1 = Math.acos(Math.min(1, -dot(n1, up))), a2 = Math.acos(Math.min(1, -dot(n2, up)));
  // (the same slope both sides, between the Teardrop tool's 30° and 70°)
  if (Math.abs(a1 - a2) > 2 * DEG || a1 < 29 * DEG || a1 > 71 * DEG) return null;
  // each leans in over the hole: its outward side faces the axis
  for (const w of walls) { const R = c.byId.get(w)!; if (dot(outward(c, R), sub(m.origin, regionCentre(c, R))) <= 0) return null; }
  // they meet, or a flat across the top joins them, level with the hole's top
  const planes = [...walls];
  let flat = false;
  if (!(c.nbrs.get(walls[0])?.has(walls[1]))) {
    const tops = [...(c.nbrs.get(walls[0]) ?? [])].filter((n) => c.nbrs.get(walls[1])?.has(n) && n !== H.id).filter((n) => {
      const R = c.byId.get(n)!;
      return R.model?.type === "plane" && dot(across(outward(c, R)), up) < -0.999 && Math.abs(dot(sub(R.model.origin, m.origin), up) - r) < slack;
    });
    if (tops.length !== 1) return null;
    planes.push(tops[0]); flat = true;
  }
  const mid = regionCentre(c, H), along = dot(sub(mid, m.origin), a);
  const point = addScaled(addScaled(m.origin, a, along), up, -r);
  return { planes, up, angle: Math.round(((a1 + a2) / 2 / DEG) * 10) / 10, flat, point };
}
function regionCentre(c: Ctx, R: Region): V3 {
  let p: V3 = [0, 0, 0], w = 0;
  for (const t of R.tris) { p = addScaled(p, [c.topo.TC[3 * t], c.topo.TC[3 * t + 1], c.topo.TC[3 * t + 2]], c.topo.TA[t]); w += c.topo.TA[t]; }
  return scale(p, 1 / w);
}
/** the region (single) at each end of a round wall along its axis, or null if the ends aren't clean (`skip`: neighbours
 * that aren't ends — a teardrop's roof) */
function endsOf(c: Ctx, H: Region, a: V3, o: V3, skip?: Set<number>): [number, number] | null {
  const nb = [...(c.nbrs.get(H.id) ?? [])].filter((n) => !skip?.has(n));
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
  let nutAF: number | undefined, nutDepth: number | undefined, flatDir: V3 | undefined;
  const stepUp = (R: Region) => { const o2 = nbOf(R).filter((n) => n !== H.id); return o2.length === 1 && c.byId.get(o2[0])!.model?.type === "cylinder" && isInternal(c, c.byId.get(o2[0])!); };
  const hex = isOpening(T, a) ? hexPocket(c, T, H, a, o) : null;
  if (hex) {
    // a nut trap: six flat walls round the hole's top, a nut's width across, up to the face
    opening = hex.top; kind = "nutTrap";
    nutAF = hex.af; flatDir = hex.flatDir;
    const hStep = hTop; hTop = axialAt(hex.top.id, hex.walls[0]);
    nutDepth = hTop - hStep;
    remove.push(T.id, ...hex.walls);
  } else if (isOpening(T, a) && !stepUp(T)) opening = T;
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
  let rimChamfer: HoleRec["rimChamfer"];
  let farOpening = Bt;
  if (isOpening(Bt, scale(a, -1))) {
    depth = hTop - hBot; through = true;
    // "through all" only when nothing of the part lies further along (the far jaw of a clamp, say): else to its depth
    blocked = hitsBeyond(c, addScaled(o, a, hBot - c.tol * 10), scale(a, -1) as V3, r * 0.5);
  }
  else if (Bt.model?.type === "cone" && Math.abs(dot(Bt.model.axis, a)) > 0.9995 && nbOf(Bt).filter((n) => n !== H.id).length === 1
    && isOpening(c.byId.get(nbOf(Bt).find((n) => n !== H.id)!)!, scale(a, -1))) {
    // a chamfered far rim: through to the face beyond the chamfer, and the chamfer put back on the hole's edge after it
    const O2 = c.byId.get(nbOf(Bt).find((n) => n !== H.id)!)!;
    const hO2 = axialAt(O2.id, Bt.id);
    const vs = [...c.pairV.get(pk(O2.id, Bt.id))!];
    const rO2 = vs.reduce((s, v) => { const d = sub(c.topo.vertex(v), o); return s + len(sub(d, scale(a, dot(d, a)))); }, 0) / vs.length;
    const across = rO2 - r, down = hBot - hO2;
    if (!(across > c.tol * 3 && down > c.tol * 3)) return null;
    depth = hTop - hO2; through = true; farOpening = O2;
    blocked = hitsBeyond(c, addScaled(o, a, hO2 - c.tol * 10), scale(a, -1) as V3, r * 0.5);
    remove.push(Bt.id);
    const [u] = perpBasis(a);
    const edgePoint = addScaled(addScaled(o, a, hO2), u, r);
    const n = outward(c, O2);
    rimChamfer = Math.abs(across - down) <= Math.max(3 * c.tol, 0.03 * Math.max(across, down))
      ? { size: (across + down) / 2, edgePoint, along: { p: edgePoint, n } }
      : { size: across, size2: down, edgePoint, along: { p: addScaled(edgePoint, u, across / 2), n } };
  }
  else if (Bt.model?.type === "plane" && perpTo(Bt.model.normal, a) && dot(outward(c, Bt), a) > 0.99 && nbOf(Bt).length === 1) { depth = hTop - hBot; remove.push(Bt.id); }
  else if (Bt.model?.type === "cone" && nbOf(Bt).length === 1 && Math.abs(dot(Bt.model.axis, a)) > 0.9995 && Math.abs(Bt.model.angle / DEG - 59) < 4) {
    flat = false; depth = hTop - hBot; remove.push(Bt.id);
  } else return null;
  if (kind === "counterbore" || kind === "nutTrap") depth = hTop - hBot; // DadCAD's depth runs from the face for every kind
  const origin = addScaled(o, a, hTop);
  const holeKind = kind;
  return {
    remove, openings: through ? [opening.id, farOpening.id] : [opening.id], kind: holeKind, diameter: 2 * r, depth, through, blocked, flat,
    cbDiameter, cbDepth, csDiameter, csAngle, nutAF, nutDepth, flatDir, origin, normal: a, rimChamfer,
  };
}

/**
 * Six flat walls standing round a hole's top (the floor `T` they rise from), each the same distance from the hole's
 * axis and turned 60° from the next, all up to one face: a hex pocket — a nut trap. Its width across the flats, the
 * face it opens on, and the way one flat faces.
 */
function hexPocket(c: Ctx, T: Region, H: Region, a: V3, o: V3): { af: number; top: Region; walls: number[]; flatDir: V3 } | null {
  const walls = [...(c.nbrs.get(T.id) ?? [])].filter((n) => n !== H.id).map((n) => c.byId.get(n)!);
  if (walls.length !== 6 || walls.some((w) => w.model?.type !== "plane" || Math.abs(dot(w.model.normal, a)) > 0.02)) return null;
  // each wall's direction out from the axis, and how far it stands from it
  const ws = walls.map((w) => {
    const m = w.model as Extract<Model, { type: "plane" }>;
    let n = unit(sub(m.normal, scale(a, dot(m.normal, a))));
    const off = dot(sub(m.origin, o), n);
    if (off < 0) n = scale(n, -1) as V3;
    return { w, n, d: Math.abs(off) };
  });
  // walls face the axis (it's a pocket, not a boss)
  if (ws.some(({ w, n }) => dot(outward(c, w), n) > -0.99)) return null;
  const d0 = ws.reduce((s, x) => s + x.d, 0) / 6;
  if (ws.some((x) => Math.abs(x.d - d0) > Math.max(4 * c.tol, 0.02 * d0)) || d0 <= (H.model as any).radius) return null;
  const [u, v] = perpBasis(a);
  const ang = ws.map((x) => Math.atan2(dot(x.n, v), dot(x.n, u))).sort((p, q) => p - q);
  for (let i = 0; i < 6; i++) {
    const gap = (i < 5 ? ang[i + 1] - ang[i] : ang[0] + 2 * Math.PI - ang[5]) / DEG;
    if (Math.abs(gap - 60) > 1.5) return null;
  }
  // all up to one face, the opening
  let top: Region | null = null;
  for (const { w } of ws) {
    const up = [...(c.nbrs.get(w.id) ?? [])].map((n) => c.byId.get(n)!).filter((r) => r.id !== T.id && !walls.includes(r));
    if (up.length !== 1) return null;
    if (top && top.id !== up[0].id) return null;
    top = up[0];
  }
  if (!top || top.model?.type !== "plane" || Math.abs(dot(top.model.normal, a)) < 0.9995 || dot(outward(c, top), a) < 0.99) return null;
  return { af: 2 * d0, top, walls: walls.map((w) => w.id), flatDir: ws[0].n };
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
    const PD = (globalThis as any).POCKETDBG ? (...m: any[]) => console.log("   pocket?", Fl.id, ...m) : () => {};
    if (!walls.every(upright)) { PD("walls not upright", walls.filter((w) => !upright(w)).map((w) => `${w.id}:${w.model?.type}`).join(",")); continue; }
    // every wall reaches one and the same face above, facing the same way as the floor
    const wallIds = new Set(walls.map((w) => w.id));
    let top: number | null = null, ok = true;
    for (const w of walls) {
      const others = [...(c.nbrs.get(w.id) ?? [])].filter((i) => i !== Fl.id && !wallIds.has(i));
      if (others.length !== 1 || (top != null && others[0] !== top)) { PD("wall", w.id, "meets", others.join(","), "above (top so far", top, ")"); ok = false; break; }
      top = others[0];
      // walls run round in a ring: two wall neighbours each
      if ([...(c.nbrs.get(w.id) ?? [])].filter((i) => wallIds.has(i)).length !== 2) { PD("wall", w.id, "has", [...(c.nbrs.get(w.id) ?? [])].filter((i) => wallIds.has(i)).length, "wall neighbours"); ok = false; break; }
    }
    if (!ok || top == null) continue;
    const T = c.byId.get(top)!;
    if (T.model?.type !== "plane" || taken.has(T.id) || dot(outward(c, T), n) < 0.999) continue;
    const pf = fit.project(Fl.model, c.topo.vertex(c.topo.F[3 * Fl.tris[0]])), pt = fit.project(T.model, pf);
    const depth = dot(sub(pt, pf), n);
    if (!(depth > c.tol * 5)) continue;
    // flat walls face into the pocket: towards the bit of floor beside them (not towards the middle of the floor, which can
    // lie behind a wall of an L or a letter)
    const faces = (w: Region) => {
      const at = c.pairV.get(pk(Fl.id, w.id)); if (!at) return false;
      for (const t of Fl.tris) { const on = [0, 1, 2].filter((k) => at.has(c.topo.F[3 * t + k])); if (on.length === 2) return dot(outward(c, w), sub([c.topo.TC[3 * t], c.topo.TC[3 * t + 1], c.topo.TC[3 * t + 2]], c.topo.vertex(c.topo.F[3 * t + on[0]]))) > 0; }
      return false;
    };
    if (walls.some((w) => w.model!.type === "plane" && !faces(w))) { PD("a wall facing out"); continue; }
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
export interface Excluded { blends: Set<number>; holes: Set<number>; threads: Set<number>; pockets?: Set<number>; /** every fold counts (see blendTargets): the fallback when the looser rule left gaps */ strictFolds?: boolean }
let strictFolds = false;
export function recognise(topo: Topo, regions: Region[], tol: number, exclude?: Excluded): Recognised {
  strictFolds = !!exclude?.strictFolds;
  try { return recogniseIn(topo, regions, tol, exclude); } finally { strictFolds = false; }
}
function recogniseIn(topo: Topo, regions: Region[], tol: number, exclude?: Excluded): Recognised {
  const c = context(topo, regions, tol);
  // holes first (a chamfered or stepped rim makes a countersink or counterbore, not a chamfer on a plain hole)
  // (found on the crest view: an internal thread is a tapped hole, its wall the thread)
  const cbH = context(topo, crestView(regions), tol);
  let holes = findHoles(cbH, new Set()).filter((h) => !exclude?.holes.has(h.remove[0]));
  const allThreads = findThreads(c);
  for (const h of holes) { const th = allThreads.find((t) => t.rid === h.remove[0]); if (th?.internal) h.tapped = th; }
  holes = holes.filter((h) => !h.remove.slice(1).some((r) => allThreads.some((t) => t.rid === r)) && (!allThreads.some((t) => t.rid === h.remove[0]) || h.tapped));
  // (a hole or pocket with something standing in it — the loose pin of a clearance test, a hinge's — isn't one to fill and
  // cut again: the cut would take what's in it as well)
  const eps = Math.max(3 * tol, 0.02), taken = things(topo, regions);
  holes = holes.filter((h) => !taken(inHole(h, eps), h.remove));
  const holeRegions = new Set(holes.flatMap((h) => h.remove));
  const pockets = findPockets(c, holeRegions).filter((p) => !exclude?.pockets?.has(p.floor) && !taken(inPocket(p, eps), p.remove));
  for (const p of pockets) p.remove.forEach((r) => holeRegions.add(r));
  const openings = new Set([...holes.flatMap((h) => h.openings), ...pockets.map((p) => p.opening)]);
  isOpeningOf = (id) => openings.has(id);
  // (a thread stands in for its crest here: the chamfer a screw's end is cut with leans on it)
  const cb = context(topo, crestView(regions), tol);
  let blends = findBlends(cb, holeRegions).filter((b) => !exclude?.blends.has(b.rid));
  let corners = findCorners(cb, blends);
  // drop blends whose vertices won't slide into their edge (and the corners that went with them)
  for (let i = 0; i < 8; i++) {
    const { bad } = blendTargets(cb, blends, corners);
    if ((globalThis as any).DBG) console.log("bad: round", i, "blends", blends.length, "corners", corners.length, "bad", [...bad].join(","));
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

/** is there a corner of the mesh for which `inside` holds, on a face that isn't one of `own`? (a tapped hole's own thread
 *  stands out into it) */
function things(topo: Topo, regions: Region[]): (inside: (p: V3) => boolean, own: number[]) => boolean {
  let on: Set<number>[] | null = null;
  const at = (v: number) => {
    if (!on) { on = Array.from({ length: topo.V.length / 3 }, () => new Set<number>()); for (const r of regions) for (const t of r.tris) for (let k = 0; k < 3; k++) on[topo.F[3 * t + k]].add(r.id); }
    return on[v];
  };
  return (inside, own) => {
    for (let v = 0; v < topo.V.length / 3; v++) if (inside(topo.vertex(v)) && [...at(v)].some((r) => !own.includes(r))) return true;
    return false;
  };
}
/** well inside what a hole takes out: clear of its wall, its floor and its mouth by `eps` */
function inHole(h: HoleRec, eps: number): (p: V3) => boolean {
  const down: V3 = [-h.normal[0], -h.normal[1], -h.normal[2]], r = h.diameter / 2, cone = h.csDiameter ? Math.tan(((h.csAngle ?? 90) / 2) * DEG) : 0;
  return (p) => {
    const d = sub(p, h.origin), along = dot(d, down);
    if (along < eps || along > h.depth - eps) return false;
    const wide = Math.max(r, h.cbDiameter && along < (h.cbDepth ?? 0) - eps ? h.cbDiameter / 2 : 0, h.csDiameter ? h.csDiameter / 2 - along * cone : 0);
    return Math.hypot(...sub(d, [down[0] * along, down[1] * along, down[2] * along])) < wide - eps;
  };
}
/** …and what a pocket takes out */
function inPocket(k: PocketRec, eps: number): (p: V3) => boolean {
  const n = k.normal, x = unit(Math.abs(n[0]) < 0.9 ? cross([1, 0, 0], n) : cross([0, 1, 0], n)), y = cross(n, x), flat = (p: V3): [number, number] => { const d = sub(p, k.origin); return [dot(d, x), dot(d, y)]; };
  const line: [number, number][] = [];
  for (const s of k.outline) {
    line.push(flat(s.a));
    if (s.k !== "arc") continue;
    const c = flat(s.c), a = flat(s.a), m = flat(s.m), b = flat(s.b), at = (q: [number, number]) => Math.atan2(q[1] - c[1], q[0] - c[0]), turn = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const a0 = at(a), ccw = turn(at(m) - a0) < turn(at(b) - a0) || turn(at(b) - a0) === 0, whole = turn(ccw ? at(b) - a0 : a0 - at(b)) || 2 * Math.PI;
    for (let i = 1; i < 16; i++) { const t = a0 + ((ccw ? 1 : -1) * whole * i) / 16; line.push([c[0] + s.r * Math.cos(t), c[1] + s.r * Math.sin(t)]); }
  }
  const lo = [0, 1].map((i) => Math.min(...line.map((q) => q[i]))), hi = [0, 1].map((i) => Math.max(...line.map((q) => q[i])));
  return (p) => {
    const along = -dot(sub(p, k.origin), n); if (along < eps || along > k.depth - eps) return false;
    const [u, v] = flat(p); if (u < lo[0] || u > hi[0] || v < lo[1] || v > hi[1]) return false;
    let within = false;
    for (let i = 0, j = line.length - 1; i < line.length; j = i++) {
      const a = line[i], b = line[j], dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy, t = l > 0 ? Math.max(0, Math.min(1, ((u - a[0]) * dx + (v - a[1]) * dy) / l)) : 0;
      if (Math.hypot(u - a[0] - t * dx, v - a[1] - t * dy) < eps) return false;
      if (a[1] > v !== b[1] > v && u < ((b[0] - a[0]) * (v - a[1])) / (b[1] - a[1]) + a[0]) within = !within;
    }
    return within;
  };
}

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
    // (points sent to one corner by different faces land a hair apart: one point)
    ({ mesh, labels } = weldSame(mesh, labels, Math.max(topo.scale * 1e-8, (globalThis as any).WELD0 ? 0 : 0.02 * tol)));
    ({ mesh, labels } = zip(mesh, labels, topo.scale, (lab, q) => { const m = c.byId.get(lab)?.model; return !m || Math.abs(fit.distanceP(m, q)) <= 4 * tol; }));
    ({ mesh, labels } = dropDegenerate(mesh, labels, topo.scale));
    // (a needle dropped — a facet whose corners all went to one line — leaves its long side open against its two short
    // ones: zipped again)
    for (let again = 0; again < 3 && boundaryLoops(mesh.F).length; again++) {
      ({ mesh, labels } = zip(mesh, labels, topo.scale, (lab, q) => { const m = c.byId.get(lab)?.model; return !m || Math.abs(fit.distanceP(m, q)) <= 4 * tol; }));
      ({ mesh, labels } = dropDegenerate(mesh, labels, topo.scale));
    }
    // a fine mesh can leave a pinhole or two where three zipped seams meet: close those with a fan
    {
      const bl = boundaryLoops(mesh.F);
      // (a pinhole is tiny: a gap any wider means the faces round it didn't come out right, and filling it would hide
      // that behind a wrong face)
      const span = (l: number[]) => { let d = 0; for (const a of l) for (const b of l) d = Math.max(d, hyp(mesh.V[3 * a] - mesh.V[3 * b], mesh.V[3 * a + 1] - mesh.V[3 * b + 1], mesh.V[3 * a + 2] - mesh.V[3 * b + 2])); return d; };
      if (bl.length && bl.every((l) => l.length <= 8 && span(l) <= 50 * tol)) {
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
          // (only a short hop: merging two points far apart would drag a face out of shape to hide a gap)
          if (bd <= 50 * tol) remap.set(loop[(bi + 1) % loop.length], loop[bi]);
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
      (globalThis as any).M2S_FAILMESH?.(mesh, labels);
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
    const at = seen.getOrSet(lo, a + b + c - lo - hi, hi, F.length / 3);
    if (at >= 0) {
      // the same three corners again: facing the same way it's a copy; facing the other way the two are a fold
      // (a face pulled back over itself), and both go
      const x = F[3 * at], y = F[3 * at + 1], z = F[3 * at + 2];
      const same = (x === a && y === b) || (x === b && y === c) || (x === c && y === a);
      if (!same && x >= 0) F[3 * at] = F[3 * at + 1] = F[3 * at + 2] = -1;
      continue;
    }
    F.push(a, b, c); L.push(labels[t]);
  }
  for (let t = F.length / 3 - 1; t >= 0; t--) if (F[3 * t] < 0) { F.splice(3 * t, 3); L.splice(t, 1); }
  const out = compactWithLabels({ V: m.V, F: Int32Array.from(F) });
  return { mesh: out, labels: Int32Array.from(L) };
}
function compactWithLabels(m: RawMesh): RawMesh { return compact(m); }

/**
 * Close the seams left where a blend was taken out: both faces now end on the same sharp edge, but with their own
 * vertices along it. Split each open edge at the other side's vertices lying on it (T-junctions) until they pair up.
 */
function zip(m: RawMesh, labels: Int32Array, scl: number, onFace: (label: number, p: V3) => boolean): { mesh: RawMesh; labels: Int32Array } {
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
              // on the edge (a seam along a curve allows the chord's own sag) — and on the face the edge belongs to: a
              // long straight edge across a flat face isn't a curve's chord, and a point off that face isn't on it
              const off = len(sub(sub(pw, pa), scale(d, s)));
              if (off > Math.max(0.12 * l, scl * 1e-7)) continue;
              if (off > scl * 1e-7 && !onFace(L[t], pw)) continue;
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
