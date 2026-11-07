// The base solid, reverse-engineered into the steps a person would have used to make it: sketches pushed up into
// a solid (in layers where its outline changes, with pockets cut down into it), or a profile sketch spun round an
// axis. Only a base whose every face fits one of those is taken this way; anything else keeps the imported solid.
// The steps are checked by building them with DadCAD's own engine (see pipeline.ts) before they're used.
import * as R from "replicad";
import type { Feature, PlaneDef, SketchFeature, SkEntity, SkPoint, Vec3 } from "../core/types";
import type { Units } from "../core/expr";
import { type V3, add, cross, dot, len, scale, sub, unit } from "./la";
import { lenExpr } from "./timeline";

type OC = any;
type Shape = R.AnyShape;

let seq = 0;
const fid = (k: string) => `m2t${Date.now().toString(36)}${k}${(++seq).toString(36)}`;
const fmt = (mm: number, units: Units) => (units === "in" ? `${+(mm / 25.4).toFixed(3)} in` : `${+mm.toFixed(2)} mm`);

export interface Tree {
  /** the steps that make the base, in order: the first one makes the body (its id is `body`) */
  features: Feature[];
  /** what it is, for the report: "extrude" (one sketch pushed up), "layers" (several), "revolve" */
  kind: "extrude" | "layers" | "revolve";
  sketches: number;
  /** pockets cut down into it, and chamfers round its ends (also steps of the tree) */
  cuts?: number; chamfers?: number;
}

// ------------------------------------------------------------------ reading the faces
interface FaceInfo { type: "plane" | "cylinder" | "cone" | "sphere" | "torus" | "other"; n?: V3; p?: V3; axis?: V3; loc?: V3; center?: V3 }
const vec = (d: any): V3 => [d.X(), d.Y(), d.Z()];

function faceInfo(oc: OC, f: R.Face): FaceInfo {
  const t = f.geomType;
  if (!["PLANE", "CYLINDRE", "CONE", "SPHERE", "TORUS"].includes(t)) return { type: "other" };
  const ad = new oc.BRepAdaptor_Surface(f.wrapped, true);
  try {
    if (t === "PLANE") { const pl = ad.Plane(); return { type: "plane", n: vec(pl.Axis().Direction()), p: vec(pl.Location()) }; }
    if (t === "CYLINDRE") { const c = ad.Cylinder(); return { type: "cylinder", axis: vec(c.Axis().Direction()), loc: vec(c.Axis().Location()) }; }
    if (t === "SPHERE") { const s = ad.Sphere(); return { type: "sphere", center: vec(s.Location()) }; }
    // (gp_Cone and gp_Torus aren't in this build of OpenCascade: the axis from three points round it — on both, u
    // runs round the axis, so points at one v lie on a circle about it)
    const { uMin, uMax, vMin, vMax } = f.UVBounds;
    const v = (vMin + vMax) / 2;
    const q = [0.1, 0.5, 0.9].map((k) => { const p = f.pointOnSurface(uMin + (uMax - uMin) * k, v); return [p.x, p.y, p.z] as V3; });
    const c = circleThrough(q[0], q[1], q[2]);
    if (!c) return { type: "other" };
    return { type: t === "CONE" ? "cone" : "torus", axis: c.n, loc: c.c };
  } catch (e: any) { D("faceInfo", t, e?.message ?? e); return { type: "other" }; } finally { ad.delete?.(); }
}

/** the circle through three points: its centre and the normal of its plane */
function circleThrough(a: V3, b: V3, c: V3): { c: V3; n: V3 } | null {
  const ab = sub(b, a), ac = sub(c, a), n = cross(ab, ac), nn = dot(n, n);
  if (nn < 1e-20) return null;
  const t = add(scale(cross(n, ab), dot(ac, ac)), scale(cross(ac, n), dot(ab, ab)));
  return { c: add(a, scale(t, 1 / (2 * nn))), n: unit(n) };
}
const lineDist = (p: V3, o: V3, a: V3) => { const d = sub(p, o); return len(sub(d, scale(a, dot(d, a)))); };
const PAR = 1 - 1e-7, PERP = 1e-6;

// ------------------------------------------------------------------ 2D regions (planar faces) with OpenCascade
function progress(oc: OC) { return new oc.Message_ProgressRange(); }
function bigFace(oc: OC, o: V3, n: V3, x: V3, size: number): any {
  const pl = new oc.gp_Pln(new oc.gp_Ax3(new oc.gp_Pnt(...o), new oc.gp_Dir(...n), new oc.gp_Dir(...x)));
  return new oc.BRepBuilderAPI_MakeFace(pl, -size, size, -size, size).Face();
}
/** a rectangle face in the plane through o spanned by u (from u0 to u1) and v (v0 to v1) */
function rectFace(oc: OC, o: V3, u: V3, v: V3, u0: number, u1: number, v0: number, v1: number): any {
  const n = unit(cross(u, v));
  const pl = new oc.gp_Pln(new oc.gp_Ax3(new oc.gp_Pnt(...o), new oc.gp_Dir(...n), new oc.gp_Dir(...u)));
  return new oc.BRepBuilderAPI_MakeFace(pl, u0, u1, v0, v1).Face();
}
function common(oc: OC, a: any, b: any): any { const op = new oc.BRepAlgoAPI_Common(a, b, progress(oc)); return op.IsDone() ? op.Shape() : null; }
function cut(oc: OC, a: any, b: any): any { const op = new oc.BRepAlgoAPI_Cut(a, b, progress(oc)); return op.IsDone() ? op.Shape() : null; }
function fuse(oc: OC, a: any, b: any): any {
  const op = new oc.BRepAlgoAPI_Fuse(a, b, progress(oc));
  if (!op.IsDone()) return null;
  // one face where pieces of one region meet
  const u = new oc.ShapeUpgrade_UnifySameDomain(op.Shape(), true, true, false); u.Build();
  return u.Shape();
}
function facesOf(oc: OC, s: any): any[] {
  const out: any[] = [];
  if (!s) return out;
  const ex = new oc.TopExp_Explorer(s, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  for (; ex.More(); ex.Next()) out.push(oc.TopoDS.Face(ex.Current()));
  return out;
}
function area(oc: OC, s: any): number {
  if (!s) return 0;
  const p = new oc.GProp_GProps();
  oc.BRepGProp.SurfaceProperties(s, p, false, false);
  return Math.abs(p.Mass());
}
function compound(oc: OC, faces: any[]): any {
  const b = new oc.TopoDS_Builder(), c = new oc.TopoDS_Compound();
  b.MakeCompound(c);
  for (const f of faces) b.Add(c, f);
  return c;
}
function translate(oc: OC, s: any, d: V3): any {
  const tr = new oc.gp_Trsf(); tr.SetTranslation(new oc.gp_Vec(...d));
  return new oc.BRepBuilderAPI_Transform(s, tr, true).Shape();
}
/** each face filled in: its outer boundary only */
function filled(oc: OC, faces: any[]): any[] {
  return faces.map((f) => {
    const w = oc.BRepTools.OuterWire(f);
    const mf = new oc.BRepBuilderAPI_MakeFace(w, true);
    return mf.IsDone() ? mf.Face() : f;
  });
}
/** do two sets of faces (in one plane) cover the same area? */
function sameRegion(oc: OC, a: any[], b: any[], eps: number): boolean {
  if (!a.length || !b.length) return a.length === b.length;
  const A = compound(oc, a), B = compound(oc, b);
  return area(oc, cut(oc, A, B)) + area(oc, cut(oc, B, A)) <= eps;
}

// ------------------------------------------------------------------ sketches from faces
interface Frame { o: V3; x: V3; y: V3; n: V3 }
const loc2 = (fr: Frame, p: V3): [number, number] => { const d = sub(p, fr.o); return [dot(d, fr.x), dot(d, fr.y)]; };

/** a sketch drawing these faces' edges (lines, arcs, circles), with a seed inside each face; null if an edge is another kind of curve */
function sketchOf(oc: OC, faces: any[], fr: Frame, name: string): { sk: SketchFeature; seeds: [number, number][] } | null {
  const id = fid("s");
  const points: SkPoint[] = [], entities: SkEntity[] = [];
  const at = new Map<string, string>();
  const P = (q: [number, number]) => {
    const k = `${q[0].toFixed(5)},${q[1].toFixed(5)}`;
    let p = at.get(k);
    if (!p) { p = `${id}p${points.length}`; at.set(k, p); points.push({ id: p, x: +q[0].toFixed(6), y: +q[1].toFixed(6) }); }
    return p;
  };
  const seenEdge = new Set<string>();
  for (const f of faces) {
    const ex = new oc.TopExp_Explorer(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    for (; ex.More(); ex.Next()) {
      const e = R.cast(oc.TopoDS.Edge(ex.Current())) as R.Edge;
      const t = e.geomType;
      const a = loc2(fr, [e.startPoint.x, e.startPoint.y, e.startPoint.z]), b = loc2(fr, [e.endPoint.x, e.endPoint.y, e.endPoint.z]);
      const mv = e.pointAt(0.5), m = loc2(fr, [mv.x, mv.y, mv.z]);
      const key = [a, b].map((q) => `${q[0].toFixed(4)},${q[1].toFixed(4)}`).sort().join("|") + `|${m[0].toFixed(4)},${m[1].toFixed(4)}`;
      if (seenEdge.has(key)) continue;
      seenEdge.add(key);
      if (t === "LINE") {
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-7) continue;
        entities.push({ id: `${id}e${entities.length}`, kind: "line", p1: P(a), p2: P(b) });
      } else if (t === "CIRCLE") {
        const ad = new oc.BRepAdaptor_Curve(e.wrapped);
        const ci = ad.Circle();
        const c = loc2(fr, vec(ci.Location())), r = ci.Radius();
        ad.delete?.();
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-7) { entities.push({ id: `${id}e${entities.length}`, kind: "circle", c: P(c), r }); continue; }
        // sketch arcs run anticlockwise from s to e: which way does this one go, by its middle?
        const ang = (q: [number, number]) => Math.atan2(q[1] - c[1], q[0] - c[0]);
        const sweep = (from: number, to: number) => { let d = to - from; while (d < 0) d += 2 * Math.PI; while (d >= 2 * Math.PI) d -= 2 * Math.PI; return d; };
        const ccw = sweep(ang(a), ang(m)) < sweep(ang(a), ang(b));
        entities.push({ id: `${id}e${entities.length}`, kind: "arc", c: P(c), s: ccw ? P(a) : P(b), e: ccw ? P(b) : P(a), r });
      } else return null;
    }
  }
  // a point inside each face: the middle of its biggest triangle
  const seeds: [number, number][] = [];
  for (const f of faces) {
    const s = seedIn(oc, f, fr);
    if (!s) return null;
    seeds.push(s);
  }
  return { sk: { id, name, type: "sketch", plane: { origin: fr.o as Vec3, xDir: fr.x as Vec3, normal: fr.n as Vec3 }, points, entities, constraints: [] } as SketchFeature, seeds };
}
function seedIn(oc: OC, f: any, fr: Frame): [number, number] | null {
  const m = (R.cast(f) as R.Face).mesh({ tolerance: 0.01, angularTolerance: 0.2 }) as any;
  const V = m.vertices as number[], T = m.triangles as number[];
  let best = -1, bi = -1;
  for (let i = 0; i < T.length; i += 3) {
    const p = (k: number): V3 => [V[3 * T[i + k]], V[3 * T[i + k] + 1], V[3 * T[i + k] + 2]];
    const a = len(cross(sub(p(1), p(0)), sub(p(2), p(0))));
    if (a > best) { best = a; bi = i; }
  }
  if (bi < 0) return null;
  const c = scale(add(add([V[3 * T[bi]], V[3 * T[bi] + 1], V[3 * T[bi] + 2]], [V[3 * T[bi + 1]], V[3 * T[bi + 1] + 1], V[3 * T[bi + 1] + 2]]), [V[3 * T[bi + 2]], V[3 * T[bi + 2] + 1], V[3 * T[bi + 2] + 2]]), 1 / 3);
  const q = loc2(fr, c);
  return [+q[0].toFixed(6), +q[1].toFixed(6)];
}

/** sketch axes for a plane square to n: x along a world axis where it can be (X, else Y) */
function frameFor(n: V3, o: V3): Frame {
  const ref: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x = unit(sub(ref, scale(n, dot(ref, n))));
  return { o, x, y: cross(n, x), n };
}

// ------------------------------------------------------------------ the decompositions
/** an extrusion along d: every face is a cap square to d or a wall along it */
function extrudeOk(infos: FaceInfo[], d: V3): number[] | null {
  const caps: number[] = [];
  for (const f of infos) {
    if (f.type === "plane") {
      const c = Math.abs(dot(f.n!, d));
      if (c > PAR) caps.push(dot(f.p!, d));
      else if (c > PERP) return null;
    } else if (f.type === "cylinder" || f.type === "cone") { if (Math.abs(dot(f.axis!, d)) < PAR) return null; }
    else return null;
  }
  return caps;
}

/**
 * A cone along the extrusion is a chamfer round one of its caps: the rim it starts on lies on a cap, the other on a
 * wall. Its sizes along the cap and down the wall, and a point on the sharp edge it cut away; null if it isn't one.
 */
interface ConeChamfer { lo: number; hi: number; along: number; down: number; edge: V3; capN: V3; capP: V3 }
function coneChamfer(oc: OC, f: R.Face, d: V3, levels: number[], eps: number): ConeChamfer | null {
  const rims: { c: V3; r: number; h: number }[] = [];
  for (const e of f.edges) {
    if (e.geomType !== "CIRCLE") continue;
    const ad = new oc.BRepAdaptor_Curve(e.wrapped);
    try { const ci = ad.Circle(); const c = vec(ci.Location()); rims.push({ c, r: ci.Radius(), h: dot(c, d) }); } finally { ad.delete?.(); }
  }
  const hs = uniq(rims.map((x) => x.h), eps * 10);
  if (hs.length !== 2) return null;
  const at = (h: number) => rims.find((x) => Math.abs(x.h - h) <= eps * 10)!;
  const capH = hs.find((h) => levels.some((l) => Math.abs(l - h) <= eps * 10));
  if (capH == null) return null;
  const wallH = hs.find((h) => h !== capH)!;
  const cap = at(capH), wall = at(wallH);
  const along = Math.abs(wall.r - cap.r), down = Math.abs(wallH - capH);
  if (!(along > eps * 100 && down > eps * 100)) return null;
  // the edge: the wall's radius, on the cap
  const p0 = f.pointOnSurface((f.UVBounds.uMin + f.UVBounds.uMax) / 2, (f.UVBounds.vMin + f.UVBounds.vMax) / 2);
  const q: V3 = [p0.x, p0.y, p0.z];
  const axisPt = add(cap.c, scale(d, 0));
  const rad = unit(sub(sub(q, axisPt), scale(d, dot(sub(q, axisPt), d))));
  const edge = add(cap.c, scale(rad, wall.r));
  // the cap faces out of the part: away from the wall side
  const capN = scale(d, capH > wallH ? 1 : -1);
  return { lo: Math.min(capH, wallH), hi: Math.max(capH, wallH), along, down, edge, capN, capP: add(cap.c, scale(rad, (cap.r + wall.r) / 2)) };
}
/** a solid of revolution round the line (o, a) */
function revolveOk(infos: FaceInfo[], o: V3, a: V3, eps: number): boolean {
  for (const f of infos) {
    if (f.type === "plane") { if (Math.abs(dot(f.n!, a)) < PAR) return false; }
    else if (f.type === "cylinder" || f.type === "cone" || f.type === "torus") { if (Math.abs(dot(f.axis!, a)) < PAR || lineDist(f.loc!, o, a) > eps) return false; }
    else if (f.type === "sphere") { if (lineDist(f.center!, o, a) > eps) return false; }
    else return false;
  }
  return true;
}

const uniq = (xs: number[], eps: number) => { const s = [...xs].sort((a, b) => a - b), out: number[] = []; for (const x of s) if (!out.length || x - out[out.length - 1] > eps) out.push(x); return out; };

const D = (...m: any[]) => { if ((globalThis as any).DBG || (globalThis as any).TREEDBG) console.log("  tree:", ...m); };

export function rebuildTree(oc: OC, shape: Shape, units: Units, body: string): Tree | null {
  const faces = (shape as any).faces as R.Face[];
  if (!faces.length || faces.length > 400) return null;
  const infos = faces.map((f) => faceInfo(oc, f));
  D("faces", faces.map((f) => f.geomType).join(","));
  if (infos.some((f) => f.type === "other")) return null;
  const bb = (shape as any).boundingBox.bounds as [number[], number[]];
  const size = Math.max(...[0, 1, 2].map((k) => bb[1][k] - bb[0][k]));
  const eps = Math.max(1e-6, size * 1e-7);
  // extrusions: along a world axis first (how parts are usually drawn), then along any face's normal or axis
  const dirs: V3[] = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  for (const f of infos) { const d = f.n ?? f.axis; if (d && !dirs.some((x) => Math.abs(dot(x, d)) > PAR)) dirs.push(unit(d)); }
  let bestX: { d: V3; levels: number[] } | null = null;
  for (const d0 of dirs) {
    const caps = extrudeOk(infos, d0);
    D("dir", d0.map((x) => +x.toFixed(3)).join(","), caps ? `${caps.length} caps` : "no");
    if (!caps) continue;
    const levels = uniq(caps, eps * 10);
    if (levels.length < 2) continue;
    // the fewest layers wins; on a tie, round walls along it (a cylinder is drawn as a circle pushed up)
    if (!bestX || levels.length < bestX.levels.length) bestX = { d: d0, levels };
  }
  if (bestX) {
    // up is the way the part stands on its biggest cap (the bed)
    const t = extrudeTree(oc, shape, bestX.d, bestX.levels, size, units, body, faces.filter((_, i) => infos[i].type === "cone"), eps);
    if (t) return t;
  }
  // a turned part: round one axis
  const axes: [V3, V3][] = [];
  for (const f of infos) if (f.axis && f.loc && !axes.some(([o, a]) => Math.abs(dot(a, f.axis!)) > PAR && lineDist(f.loc!, o, a) <= eps)) axes.push([f.loc, unit(f.axis)]);
  for (const [o, a] of axes) if (revolveOk(infos, o, a, eps * 10)) {
    const t = revolveTree(oc, shape, o, a, size, units, body);
    if (t) return t;
  }
  return null;
}

/** the sketch-and-extrude steps for a solid that's layers along d */
function extrudeTree(oc: OC, shape: Shape, d: V3, levels: number[], size: number, units: Units, body: string, cones: R.Face[], eps: number): Tree | null {
  const solid = (shape as any).wrapped;
  // chamfers round the caps: the layers are cut where the walls run straight, below or above them
  const chamfers: ConeChamfer[] = [];
  for (const f of cones) { const c = coneChamfer(oc, f, d, levels, eps); if (!c) return null; chamfers.push(c); }
  const sectionAt = (lo: number, hi: number) => {
    // the middle of the longest stretch of the layer that no chamfer reaches into
    const cuts = [lo, hi, ...chamfers.flatMap((c) => [c.lo, c.hi]).filter((h) => h > lo && h < hi)].sort((a, b) => a - b);
    let best = [lo, hi];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i], b = cuts[i + 1], m = (a + b) / 2;
      if (chamfers.some((c) => m > c.lo && m < c.hi)) continue;
      if (b - a > best[1] - best[0] || chamfers.some((c) => (best[0] + best[1]) / 2 > c.lo && (best[0] + best[1]) / 2 < c.hi)) best = [a, b];
    }
    return (best[0] + best[1]) / 2;
  };
  const big = size * 4;
  const aeps = Math.max(1e-6, size * size * 1e-8);
  // each layer's cross-section (moved down onto the bottom plane, so layers compare)
  const base: V3 = scale(d, levels[0]);
  const fr0 = frameFor(d, base);
  const layers: { lo: number; hi: number; S: any[] }[] = [];
  for (let i = 0; i + 1 < levels.length; i++) {
    const mid = sectionAt(levels[i], levels[i + 1]);
    const sec = common(oc, solid, bigFace(oc, scale(d, mid), d, fr0.x, big));
    const S = facesOf(oc, sec ? translate(oc, sec, scale(d, levels[0] - mid)) : null).filter((f) => area(oc, f) > aeps);
    if (!S.length) return null;
    // the same section as the layer below: one taller layer
    const prev = layers[layers.length - 1];
    if (prev && sameRegion(oc, prev.S, S, aeps)) { prev.hi = levels[i + 1]; continue; }
    layers.push({ lo: levels[i], hi: levels[i + 1], S });
  }
  if (!layers.length) return null;
  // outlines (each layer filled in) and what's cut out of them (pockets, holes, the inside of a box)
  const outline = layers.map((l) => filled(oc, l.S));
  const voids = layers.map((l, i) => facesOf(oc, cut(oc, compound(oc, outline[i]), compound(oc, l.S))).filter((f) => area(oc, f) > aeps));
  const feats: Feature[] = [];
  let sketches = 0;
  const frameAt = (h: number): Frame => ({ ...fr0, o: add(fr0.o, scale(d, h - levels[0])) });
  // 1. the outline, layer on layer: one extrusion for each run of the same outline
  let first = true;
  for (let i = 0; i < layers.length;) {
    let j = i;
    while (j + 1 < layers.length && sameRegion(oc, outline[j + 1], outline[i], aeps)) j++;
    const lo = layers[i].lo, hi = layers[j].hi;
    const fr = frameAt(lo);
    const s = sketchOf(oc, outline[i].map((f) => translate(oc, f, scale(d, lo - levels[0]))), fr, first ? "Base sketch" : "Boss sketch");
    if (!s) return null;
    sketches++;
    feats.push(s.sk);
    feats.push({
      id: first ? body : fid("x"), name: `${first ? "Extrude" : "Boss"} ${fmt(hi - lo, units)}`, type: "extrude", profile: { sketch: s.sk.id, seeds: s.seeds },
      mode: "one", distance: lenExpr(hi - lo, units), distance2: "0", taper: "0", op: first ? "new" : "join", targets: first ? [] : [body],
    } as Feature);
    first = false;
    i = j + 1;
  }
  // 2. what's cut out: each void, as far up and down as it runs unchanged, cut from the face it opens onto
  const done = voids.map((v) => v.map(() => false));
  const top = layers[layers.length - 1].hi, bottom = layers[0].lo;
  for (let i = 0; i < layers.length; i++) for (let k = 0; k < voids[i].length; k++) {
    if (done[i][k]) continue;
    const v = voids[i][k];
    let j = i;
    done[i][k] = true;
    for (; j + 1 < layers.length; j++) {
      const nk = voids[j + 1].findIndex((w, q) => !done[j + 1][q] && sameRegion(oc, [w], [v], aeps));
      if (nk < 0) break;
      done[j + 1][nk] = true;
    }
    const lo = layers[i].lo, hi = layers[j].hi;
    // a pocket opening at the top is sketched there and cut down; otherwise from its floor up
    const fromTop = hi >= top - 1e-9 || lo > bottom + 1e-9;
    const h0 = fromTop ? hi : lo;
    const s = sketchOf(oc, [translate(oc, v, scale(d, h0 - levels[0]))], frameAt(h0), "Pocket sketch");
    if (!s) return null;
    sketches++;
    feats.push(s.sk);
    feats.push({
      id: fid("c"), name: `${hi >= top - 1e-9 && lo <= bottom + 1e-9 ? "Cut through" : "Pocket"} ${fmt(hi - lo, units)}${hi >= top - 1e-9 && lo <= bottom + 1e-9 ? "" : " deep"}`,
      type: "extrude", profile: { sketch: s.sk.id, seeds: s.seeds }, mode: "one", distance: lenExpr(hi - lo, units), distance2: "0", taper: "0",
      ...(fromTop ? { flip: true } : {}), op: "cut", targets: [body],
    } as Feature);
  }
  // 3. the chamfers round the caps, one step per size
  const groups = new Map<string, ConeChamfer[]>();
  for (const c of chamfers) { const k = `${c.along.toFixed(3)}|${c.down.toFixed(3)}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(c); }
  for (const g of groups.values()) {
    const c0 = g[0], equal = Math.abs(c0.along - c0.down) <= Math.max(1e-3, 0.01 * c0.along);
    feats.push({
      id: fid("h"), name: `Chamfer ${fmt(c0.along, units)}${equal ? "" : ` – ${fmt(c0.down, units)}`}`, type: "chamfer", edges: g.map((c) => ({ body, p: c.edge as Vec3 })), faces: [], bodies: [], pickMode: "edges",
      distance: lenExpr(c0.along, units), ...(equal ? {} : { unequal: true, distance2: lenExpr(c0.down, units), face: { body, p: c0.capP as Vec3, n: c0.capN as Vec3 } }),
    } as unknown as Feature);
  }
  return { features: feats, kind: sketches > 1 ? "layers" : "extrude", sketches, cuts: feats.filter((f: any) => f.type === "extrude" && f.op === "cut").length, chamfers: chamfers.length };
}

/** a profile sketch through the axis, spun round it */
function revolveTree(oc: OC, shape: Shape, o: V3, a: V3, size: number, units: Units, body: string): Tree | null {
  const solid = (shape as any).wrapped;
  // the sketch plane holds the axis (its x direction) and a direction square to it
  const ref: V3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const y = unit(sub(ref, scale(a, dot(ref, a))));
  const n = cross(a, y);
  // the axis point nearest the part's middle, for a tidy sketch origin
  const fr: Frame = { o, x: a, y, n };
  const half = rectFace(oc, o, a, y, -size * 3, size * 3, 0, size * 3);
  const sec = common(oc, solid, half);
  const S = facesOf(oc, sec).filter((f) => area(oc, f) > size * size * 1e-8);
  if (!S.length) return null;
  const s = sketchOf(oc, S, fr, "Profile sketch");
  if (!s) return null;
  void units;
  return {
    features: [s.sk, { id: body, name: "Revolve", type: "revolve", profile: { sketch: s.sk.id, seeds: s.seeds }, axis: "X", angle: "360", op: "new", targets: [] } as Feature],
    kind: "revolve", sketches: 1,
  };
}

export { fuse as _fuse };
