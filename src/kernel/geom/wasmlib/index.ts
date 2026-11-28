// The WASMLib backend: the geometry kernel interface (../api.ts) on WASMLib — NVIDIA's SMLib B-rep kernel (usd-brep),
// compiled to WebAssembly from source (github.com/au12/wasmlib) and reached through its own SM_API.
//
// The app's kernel since v0.16.0 (and the tests' default). Where SMLib has no counterpart for something OpenCascade
// does, the method says so (unsupported); where its answer differs from OpenCascade's (fillets on smooth chains, sweeps),
// this file makes it OpenCascade's, since parts were built on OpenCascade until v0.15.
//
// How SMLib differs, and what this file does about it:
// - SM_API's operations mostly work in place (a fillet changes its Brep; a boolean keeps the first Brep and deletes
//   the second). The interface promises inputs are left alone, so operations run on copies (a copy of a filleted box
//   takes well under a millisecond).
// - Faces, edges and vertices are pointers into the Brep that owns them: their handles keep the body alive.
// - Free curves (lines, circles, a helix…) are SMLib curves; wires are lists of edges kept here; a compound is a list.
// - Bodies are freed when their last handle is garbage-collected or deleted (a FinalizationRegistry), as with replicad.
// - SMLib has no STEP reader or writer: STEP is read by ./step.ts and built with WASMLib's brepFromFaces, and written
//   by WASMLib's own writer. OpenCascade's own BRep files (bodies saved by older versions) are turned into STEP by
//   ../../../io/brep.ts and read the same way.
// - No face draft and no two-distance chamfer: built here from what SMLib has, or refused where they can't be.
// - Its curve sweep takes one curve and moves the profile onto it: sweeps go through WASMLib's sweepPath.
import { readSTL } from "../../../mesh2solid/mesh";
import createWASMLib, { type EdgeInfo, type FaceInfo, type WASMLib } from "wasmlib";
import { stepSolids, type FaceSpec } from "./step";
import { matchSections, reversed, sectionCurve, type Seg } from "./loft";
import { brepToStep } from "../../../io/brep";
import { type Curve, frameOf, interpolate, lineCurve, planeSurface, room } from "../nurbs";
import type {
  Box3, ChamferSize, Closest, Continuity, Edge, EdgeMesh, EdgeType, Face, FaceType, FilletSize, Frame, GeomKernel,
  MeshOptions, OffsetMode, Pen, Profile, Shape, ShapeKind, StepItem, Surface, Topo, TriMesh, UVBounds, V2, V3, Vertex, Wire,
} from "../api";
import { BALL_TURN } from "../api";

let W: WASMLib;

/** what the kernel can't do (yet): said plainly, as the step's error */
const unsupported = (what: string): never => { throw new Error(`${what[0].toUpperCase()}${what.slice(1)} isn't supported yet`); };
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scl = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const nrm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** a direction square to d */
const perp = (d: V3): V3 => nrm(cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
const DEG = 180 / Math.PI;
/**
 * Relative accuracy asked of SMLib's integrals. It's a bound, and results land far closer — a tapped nut's volume at
 * 1e-3 agrees with 1e-4 to 1e-6 — while each tenfold tightening costs 2–3× the time on threads (1e-6: ~15×). Areas
 * converge more slowly but cost little, so they're asked for more.
 */
const ACC = 1e-4, VOL_ACC = 1e-3;
/** how far a screw sweep's surface may stray from the true screw surface (mm) — fitted helices a few degrees apart */
const SCREW_TOL = 2e-4;
/**
 * Several tools in one boolean — off: in SMLib it measured slower than one tool at a time (48 holes: 220–290 ms against
 * 165 ms; docs/kernel.md), its cost being each intersection, not each boolean. DADCAD_WASMLIB_MANY=1 turns it on.
 */
const MANY = (globalThis as any).process?.env?.DADCAD_WASMLIB_MANY === "1";
/** the screw sweep is used (DADCAD_WASMLIB_SCREW=0 goes back to lofting, to compare) */
const SCREW = (globalThis as any).process?.env?.DADCAD_WASMLIB_SCREW !== "0";
const BO = { union: 1, intersect: 2, cut: 3, merge: 5 } as const;
const BO2 = { union: 0, intersect: 1, cut: 2 } as const;
/** SmFilletSurfaceGeneratorType */
const FSG = { linear: 1, circular: 2 } as const;

/** a placement taking the local XY plane to a frame (SmApiTransform maps p to origin + x·X + y·Y + z·Z) */
const placement = (f: Frame) => { const z = nrm(f.normal), x = nrm(f.xDir); return { origin: f.origin, xAxis: x, yAxis: cross(z, x) }; };

const FACE_TYPES: Record<string, FaceType> = {
  plane: "PLANE", cylinder: "CYLINDRE", cone: "CONE", sphere: "SPHERE", torus: "TORUS", bspline: "BSPLINE_SURFACE",
  revolution: "REVOLUTION_SURFACE", extrusion: "EXTRUSION_SURFACE", offset: "OFFSET_SURFACE", blend: "BSPLINE_SURFACE",
};
const EDGE_TYPES: Record<string, EdgeType> = {
  line: "LINE", circle: "CIRCLE", ellipse: "ELLIPSE", parabola: "PARABOLA", hyperbola: "HYPERBOLA", bspline: "BSPLINE_CURVE",
  offset: "OFFSET_CURVE",
};

// ---------------------------------------------------------------- lifetimes
/** one kernel object (a Brep or a free curve) and how many handles hold it */
class Held {
  refs = 1;
  constructor(public p: number) {}
  release() { if (--this.refs <= 0 && this.p) { W.destroy(this.p); this.p = 0; } }
}
const reaper = new FinalizationRegistry<Held>((h) => h.release());

/** what every handle here can do; `kernelPtr` is the SMLib object behind it */
abstract class Base implements Topo {
  abstract readonly kind: ShapeKind;
  get isNull() { return false; }
  abstract get hashCode(): number;
  isSame(o: Topo): boolean { return this === o || ((o as Base).hashCode === this.hashCode && this.hashCode !== 0 && o.kind === this.kind); }
  abstract bbox(): Box3;
  exactBbox(): Box3 { return this.bbox(); }
  abstract clone(): this;
  delete() { /* garbage-collected */ }
  abstract translate(v: V3): this;
  abstract rotate(deg: number, origin: V3, axis: V3): this;
  abstract mirror(n: V3, o: V3): this;
  abstract scale(k: number, c: V3): this;
  abstract transform(rows: [V3, V3, V3], t: V3): this;
  serialize(): string { return unsupported(`saving a ${this.kind} on its own`); }
  abstract meshEdges(o: MeshOptions): EdgeMesh;
}

// ---------------------------------------------------------------- bodies (a Brep)
class Body extends Base implements Shape {
  private held: Held | null;
  private topo?: { faces: number[]; edges: number[]; vertices: number[] };
  private faceW?: BFace[];
  private edgeW?: BEdge[];
  private census?: { solids: number; voids: number };
  constructor(p: number) {
    super();
    this.held = new Held(p);
    reaper.register(this, this.held, this);
  }
  /** another handle on the same Brep */
  private static sharing(h: Held): Body {
    const b = Object.create(Body.prototype) as Body;
    (b as any).held = h;
    h.refs++;
    reaper.register(b, h, b);
    return b;
  }
  get p(): number {
    const p = this.held?.p;
    if (!p) throw new Error("WASMLib backend: this shape was used up by a transform, or deleted");
    return p;
  }
  get isEmpty() { return !this.held?.p; }
  get hashCode() { return this.held?.p ?? 0; }
  get kind(): ShapeKind {
    if (this.isEmpty) return "compound";
    const c = this.materials();
    if (c.solids === 1) return "solid";
    if (c.solids > 1) return "compound";
    return "shell";
  }
  isSame(o: Topo): boolean { return o instanceof Body && !this.isEmpty && o.hashCode === this.hashCode; }
  private materials() {
    if (!this.census) { const c = W.SmApiBrepMaterialCensus(this.p); this.census = { solids: c.rlSolidCount, voids: c.rlVoidCount }; }
    return this.census;
  }
  private topology() {
    if (!this.topo) { const t = W.brepTopology(this.p); this.topo = { faces: t.faces, edges: t.edges, vertices: t.vertices }; }
    return this.topo;
  }
  private faceAt?: Map<number, BFace>;
  private edgeAt?: Map<number, BEdge>;
  faceOf(ptr: number): BFace {
    this.faceAt ??= new Map(this.faces.map((f) => [(f as BFace).fp, f as BFace]));
    return this.faceAt.get(ptr) ?? new BFace(this, ptr);
  }
  edgeOf(ptr: number): BEdge {
    this.edgeAt ??= new Map(this.edges.map((e) => [(e as BEdge).ep, e as BEdge]));
    return this.edgeAt.get(ptr) ?? new BEdge(this, ptr);
  }
  get faces(): Face[] { if (this.isEmpty) return []; return (this.faceW ??= this.topology().faces.map((f) => new BFace(this, f))); }
  get edges(): Edge[] { if (this.isEmpty) return []; return (this.edgeW ??= this.topology().edges.map((e) => new BEdge(this, e))); }

  // ---- transforms: in place when this is the only handle (the interface lets a transform use its shape up)
  /** the Brep, ours to change: taken from this handle when nothing else holds it, else a copy */
  private take(): number {
    const h = this.held!;
    if (!h?.p) throw new Error("WASMLib backend: this shape was used up by a transform, or deleted");
    if (h.refs === 1) { reaper.unregister(this); const p = h.p; h.p = 0; this.held = null; return p; }
    return W.SmApiBrepCopy(h.p);
  }
  /**
   * `f` done to our Brep (or a copy). A volume already worked out comes along, times `k` (how much the move scales
   * volumes) — integrating it again is slow on big B-spline faces (seconds, on a thread) — and the area too when the
   * move is rigid.
   */
  private moved(f: (p: number) => void, k = 1, rigid = true): this {
    if (this.isEmpty) return this;
    const vol = this.vol, ar = this.ar;
    const p = this.take();
    try { f(p); } catch (e) { W.destroy(p); throw e; }
    const b = new Body(p);
    if (vol != null) b.vol = vol * k;
    if (rigid && ar != null) b.ar = ar;
    return b as this;
  }
  clone(): this { return this.isEmpty ? this : Body.sharing(this.held!) as this; }
  delete() { if (this.held) { reaper.unregister(this); this.held.release(); this.held = null; } }
  translate(v: V3): this { return this.moved((p) => W.SmApiTranslate(p, v)); }
  rotate(deg: number, o: V3, axis: V3): this { return this.moved((p) => W.SmApiRotate(p, o, axis, deg)); }
  mirror(n: V3, o: V3): this { return this.moved((p) => W.mirror(p, n, o)); }
  scale(k: number, c: V3): this {
    const k3 = Math.abs(k) ** 3, rigid = Math.abs(Math.abs(k) - 1) < 1e-12;
    if (k > 0) return this.moved((p) => W.SmApiScaleByPt(p, c, [k, k, k]), k3, rigid);
    return this.moved((p) => W.transformMatrix(p, [k, 0, 0, c[0] * (1 - k), 0, k, 0, c[1] * (1 - k), 0, 0, k, c[2] * (1 - k)]), k3, rigid);
  }
  transform(q: [V3, V3, V3], t: V3): this {
    const det = dot(q[0], cross(q[1], q[2]));
    const rigid = [0, 1, 2].every((i) => [0, 1, 2].every((j) => Math.abs(dot(q[i], q[j]) - (i === j ? 1 : 0)) < 1e-9));
    if (Math.abs(det - 1) < 1e-9) return this.moved((p) => W.SmApiTransform(p, { origin: t, xAxis: [q[0][0], q[1][0], q[2][0]], yAxis: [q[0][1], q[1][1], q[2][1]] }), Math.abs(det), rigid);
    return this.moved((p) => W.transformMatrix(p, [...q[0], t[0], ...q[1], t[1], ...q[2], t[2]]), Math.abs(det), rigid);
  }

  // ---- questions
  // (SMLib's quick box with the round faces at the extremes tightened — turned, their control nets bulge up to two
  // fifths of a radius outside them; about as quick. Worked out once: a body never changes)
  private box?: Box3;
  bbox(): Box3 { if (this.isEmpty) return [[0, 0, 0], [0, 0, 0]]; return (this.box ??= W.brepBox(this.p)); }
  exactBbox(): Box3 { if (this.isEmpty) return [[0, 0, 0], [0, 0, 0]]; const b = W.SmApiBrepBoundingBox(this.p, 1); return [b.rMin, b.rMax]; }
  solids(): Shape[] {
    if (this.isEmpty) return [] as Shape[];
    const n = this.materials().solids;
    if (n === 0) return [];
    if (n === 1) return [this];
    // one Brep per solid; SMLib keeps several solids in one Brep. Each solid's skin is a shell of faces — or, after
    // some booleans, several shells that only meet at their edges' ends (a rib cut off a plate came back as its round
    // side and ends in one shell, its floor in another): shells that share a corner are one solid's
    const shells = W.brepShellFaces(this.p);
    const key = (q: V3) => q.map((x) => Math.round(x * 1e6)).join(",");
    const parent = shells.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    if (shells.length > n) {
      const owner = new Map<string, number>();
      shells.forEach((fs, i) => {
        for (const f of fs) for (const e of W.faceEdges(f, false)) for (const v of W.edgeVertices(e)) {
          if (!v) continue;
          const k = key(W.vertexPoint(v)), o = owner.get(k);
          if (o === undefined) owner.set(k, i); else { const a = find(o), b = find(i); if (a !== b) parent[b] = a; }
        }
      });
    }
    const groups = new Map<number, number[]>();
    shells.forEach((fs, i) => { const g = find(i); groups.set(g, [...(groups.get(g) ?? []), ...fs]); });
    return [...groups.values()].map((fs) => {
      const p = W.keepFaces(this.p, fs, true);
      if (!W.SmApiBrepMaterialCensus(p).rlSolidCount) W.SmApiStitchIntoSolid(p);
      return new Body(p);
    });
  }
  shells(): Shape[] {
    if (this.isEmpty) return [];
    const groups = W.brepShellFaces(this.p);
    return groups.length === 1 ? [this] : groups.map((fs) => new Body(W.keepFaces(this.p, fs, true)));
  }
  // (a body never changes, so its integrals are worked out once)
  private vol?: number;
  private ar?: number;
  private com?: V3;
  volume(): number {
    if (this.vol != null) return this.vol;
    if (this.isEmpty || !this.faces.length) return 0;
    try { return (this.vol = W.SmApiBrepComputeVolume(this.p, VOL_ACC)); } catch { return 0; }
  }
  area(): number { return this.isEmpty ? 0 : (this.ar ??= W.SmApiBrepComputeArea(this.p, ACC)); }
  centerOfMass(): V3 {
    if (this.isEmpty) return [0, 0, 0];
    if (this.com) return this.com;
    try { const m = W.SmApiBrepComputeMassProperties(this.p, VOL_ACC, 1, [0, 0, 0]) as any; this.vol ??= m.rdVolume; return (this.com = m.rCentroid as V3); }
    catch { const b = this.bbox(); return scl(add(b[0], b[1]), 0.5); }
  }
  isValid(): boolean { if (this.isEmpty) return false; try { return this.materials().solids === 0 || !!W.SmApiBrepIsManifoldSolid(this.p); } catch { return false; } }
  /** a closed solid region, manifold (its topology says so: no integration over its faces) */
  hasMaterial(): boolean {
    if (this.vol != null) return this.vol > 0;
    if (this.isEmpty || !this.faces.length) return false;
    try { return this.materials().solids > 0 && !!W.SmApiBrepIsManifoldSolid(this.p); } catch { return false; }
  }
  hasOpenShell(): boolean { return !this.isEmpty && this.faces.length > 0 && this.materials().solids === 0; }

  // ---- operations (on copies: SM_API's work in place)
  fuse(o: Shape): Shape { return boolean("union", [this], parts(o)); }
  cut(o: Shape): Shape { return boolean("cut", [this], parts(o)); }
  intersect(o: Shape): Shape { return boolean("intersect", [this], parts(o)); }
  fillet(edges: Edge[], size: FilletSize): Shape {
    edges = edges.filter(roundable);
    let sizes = edges.map((e) => (typeof size === "number" ? size : size(e)));
    ({ edges, sizes } = withTangentChains(this, edges, sizes));
    const keep = edges.filter((_, i) => sizes[i] != null), ks = sizes.filter((s) => s != null) as (number | [number, number])[];
    if (!keep.length) return this;
    const fixed = keep.filter((_, i) => typeof ks[i] === "number"), radii = ks.filter((s) => typeof s === "number") as number[];
    const { brep, map } = W.copyMapped(this.p, fixed.map(edgePtr));
    try {
      if (fixed.length) {
        if (radii.every((r) => r === radii[0])) W.SmApiFilletEdges(brep, map, radii[0], 1, 1, 1);
        else W.SmApiFilletEdgesPerEdge(brep, map, radii, map.map(() => FSG.circular), 1, 1);
      }
      // radii that change along the edge: one edge at a time, each found again on the part as the last one left it
      keep.forEach((e, i) => {
        const s = ks[i];
        if (typeof s === "number") return;
        const now = nearestEdge(brep, e.pointAt(0.5));
        W.SmApiVariableRadiusFillet(brep, [now], s[0], s[1], 1, 1);
      });
    } catch (e) { W.destroy(brep); throw e; }
    return new Body(brep);
  }
  chamfer(edges: Edge[], size: ChamferSize): Shape {
    // SMLib's chamfer is a fillet with a straight cross-section, sized as a rolling ball: its setback on each face is
    // r / tan(α/2) for faces meeting at α, so r = d · tan(α/2) gives OpenCascade's equal-distance chamfer d (outside
    // edges and inside corners alike). SMLib has no two-distance chamfer: each such edge's chamfer is built as a solid
    // and cut off (an outside edge) or added on (an inside corner) — see chamferTool.
    const keep: Edge[] = [], radii: number[] = [], cuts: number[] = [], adds: number[] = [];
    const rs = edges.filter(roundable), chained = withTangentChains(this, rs, rs.map((e) => (typeof size === "number" ? size : size(e))));
    try {
      for (const [k, e] of chained.edges.entries()) {
        const d = chained.sizes[k];
        if (d == null) continue;
        if (typeof d === "number") { keep.push(e); radii.push(d * Math.tan(interiorAngle(e as BEdge) / 2)); continue; }
        const t = chamferTool(e as BEdge, d.distances, d.face as BFace);
        (t.add ? adds : cuts).push(...t.tools);
      }
    } catch (err) { for (const w of [...cuts, ...adds]) W.destroy(w); throw err; }
    if (!keep.length && !cuts.length && !adds.length) return this;
    let body: number;
    if (keep.length) {
      const { brep, map } = W.copyMapped(this.p, keep.map(edgePtr));
      try { W.SmApiFilletEdgesPerEdge(brep, map, radii, map.map(() => FSG.linear), 1, 1); }
      catch (e) { W.destroy(brep); for (const w of [...cuts, ...adds]) W.destroy(w); throw e; }
      body = brep;
    } else body = W.SmApiBrepCopy(this.p);
    // one tool at a time (SMLib's list union drops pieces of tools that don't touch), each step on copies: now and then
    // SMLib's boolean comes back empty where pieces close a ring (two pipes' junction, in one order of the three pieces
    // round it), and then it starts again with the piece that failed first
    const tools = [...cuts.map((t) => [t, "cut"] as const), ...adds.map((t) => [t, "add"] as const)];
    if (tools.length) {
      let order = tools, done = 0;
      try {
        for (let attempt = 0; attempt <= tools.length; attempt++) {
          let b = W.SmApiBrepCopy(body), failed = -1;
          for (let i = 0; i < order.length; i++) {
            const [t, op] = order[i];
            let r = 0;
            const c = W.SmApiBrepCopy(t), keep = W.SmApiBrepCopy(b);
            try { r = op === "cut" ? W.SmApiBooleanDifference(b, c) : W.SmApiBooleanUnion(b, c); } catch { W.destroy(b); W.destroy(c); }
            if (r && W.SmApiBrepMaterialCensus(r).rlSolidCount > 0) { b = r; W.destroy(keep); continue; }
            if (r) W.destroy(r);
            b = keep; failed = i;
            break;
          }
          if (failed < 0) { W.destroy(body); body = b; done = 1; break; }
          W.destroy(b);
          order = [order[failed], ...order.filter((_, j) => j !== failed)];
        }
        if (!done) throw new Error("Chamfer failed — the kernel couldn't combine its pieces");
      } catch (e) { W.destroy(body); throw e; }
      finally { for (const [t] of tools) W.destroy(t); }
    }
    return new Body(body);
  }
  shell(open: Face[], th: number): Shape {
    return new Body(W.SmApiShellBrepFull(this.p, -th, 1, 1, 1, open.map((f) => (f as BFace).fp)));
  }
  split(pl: Frame) {
    // SmApiCut leaves the cut open, so each side is the body's intersection with a box filling that half of space
    const bb = this.bbox(), c = scl(add(bb[0], bb[1]), 0.5), n = nrm(pl.normal);
    const D = 2 * len(sub(bb[1], bb[0])) + len(sub(c, pl.origin)) + 1;
    const o = sub(c, scl(n, dot(sub(c, pl.origin), n)));  // the plane's point nearest the middle of the body
    const side = (m: V3) => {
      const half = W.SmApiCreateBox([-D, -D, 0], 2 * D, 2 * D, D);
      W.SmApiTransform(half, placement({ origin: o, xDir: perp(m), normal: m }));
      const a = W.SmApiBrepCopy(this.p);
      let r = 0;
      try { r = W.SmApiBooleanIntersection(a, half); } catch { W.destroy(a); W.destroy(half); return null; }
      if (!r) return null;
      const b = new Body(r);
      return b.faces.length ? b : (b.delete(), null);
    };
    return { pos: side(n), neg: side(scl(n, -1)), on: null };
  }
  mesh(o: MeshOptions): TriMesh {
    if (this.isEmpty) return { vertices: [], normals: [], triangles: [], faceGroups: [] };
    const deg = o.angularTolerance * DEG;
    const m = W.mesh(this.p, { chordHeightTol: o.tolerance, curveAngleTolDeg: this.curveDeg(o), surfaceAngleTolDeg: deg });
    const faceGroups: { start: number; count: number }[] = [];
    for (let i = 0; i < m.groups.length; i += 2) faceGroups.push({ start: m.groups[i], count: m.groups[i + 1] });
    return { vertices: m.vertices, normals: m.normals, triangles: m.triangles, faceGroups };
  }
  /**
   * For the view: big B-spline faces that are all of a rectangle of their parameters (a thread's flank, a twisted
   * extrusion's side, a loft) sampled on a grid, normals from the surface itself, and the rest meshed as for export.
   * SMLib's mesher folds a third of a thread's triangles (the flank's two parameter directions both run round the
   * axis, 2° apart, and it triangulates in the parameter plane), which drew as dark stripes along the thread, and
   * took 700 ms over an M8 × 30 bolt; the grid takes a few.
   */
  displayMesh(o: MeshOptions): TriMesh {
    if (this.isEmpty) return { vertices: [], normals: [], triangles: [], faceGroups: [] };
    const g = o.grid ?? o;
    const m = W.displayMesh(this.p, { chordHeightTol: o.tolerance, curveAngleTolDeg: this.curveDeg(o), surfaceAngleTolDeg: o.angularTolerance * DEG },
      { tol: g.tolerance, angleDeg: Math.max(1, g.angularTolerance * DEG), maxPoints: 250_000, ...(o.sealed ? { sealed: true } : {}) });
    const faceGroups: { start: number; count: number }[] = [];
    for (let i = 0; i < m.groups.length; i += 2) faceGroups.push({ start: m.groups[i], count: m.groups[i + 1] });
    return { vertices: m.vertices, normals: m.normals, triangles: m.triangles, faceGroups };
  }
  /**
   * The turn per segment along a curved edge. SMLib splits edges by angle alone (the chord height only reaches into
   * the faces), and the faces either side share the edge's points as their boundary, so a big arc was the coarsest
   * line in the mesh: 32 straight pieces round any circle, 0.5 mm off a 200 mm disc's rim, and a selected curved
   * edge lit up as a polygon. This also holds the body's biggest curve to the chord height. The faces and the edge
   * lines must use the same: a finer edge alone sinks behind the faces round an inside curve (a hole's rim) and
   * shows as dashes. It's one turn for the whole body (SMLib takes no other), so small curves on a body with a big
   * one are split finer than they need: a disc with 12 pins draws in 100 ms instead of 65.
   */
  private curveDeg(o: MeshOptions): number {
    const deg = Math.max(1, o.angularTolerance * DEG);
    const r = this.biggestCurve();
    if (!(o.tolerance > 0) || !(r > o.tolerance)) return deg;
    return Math.max(1, Math.min(deg, 2 * Math.acos(1 - o.tolerance / r) * DEG));
  }
  private bend?: number;
  /** the biggest radius any curved edge of the body turns on (half the body's size, for a curve that isn't an arc) */
  private biggestCurve(): number {
    if (this.bend !== undefined) return this.bend;
    const [lo, hi] = this.bbox();
    const whole = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
    let r = 0;
    for (const e of this.edges as BEdge[]) {
      const i = e.info;
      if (i.kind === "line" || i.kind === "none") continue;
      if ((i.kind === "circle" || i.kind === "ellipse") && i.radius) { r = Math.max(r, i.radius, i.radius2 ?? 0); continue; }
      r = whole;
      break;
    }
    return (this.bend = Math.min(r, whole));
  }
  meshEdges(o: MeshOptions): EdgeMesh {
    if (this.isEmpty) return { lines: [], edgeGroups: [] };
    const m = W.edgeLines(this.p, this.curveDeg(o));
    const edgeGroups: { start: number; count: number }[] = [];
    for (let i = 0; i < m.groups.length; i += 2) edgeGroups.push({ start: m.groups[i], count: m.groups[i + 1] });
    return { lines: m.lines, edgeGroups };
  }
  /** as meshEdges, saying which are seams (an edge a face meets itself along: the line down a thread's flank) */
  displayEdges(o: MeshOptions): EdgeMesh {
    const m = this.meshEdges(o);
    if (this.isEmpty) return m;
    // (SMLib lists a seam's face once: it's a seam when that face's boundary runs along it twice)
    const twice = new Map<number, Set<number>>();
    const usesTwice = (f: number, e: number) => {
      let s = twice.get(f);
      if (!s) {
        s = new Set();
        const seen = new Set<number>();
        for (const x of W.SmApiFaceGetBoundaryLoops(f).rEdges as number[]) { if (seen.has(x)) s.add(x); seen.add(x); }
        twice.set(f, s);
      }
      return s.has(e);
    };
    return { ...m, seams: (this.edges as BEdge[]).map((e) => {
      const fs = W.edgeFaces(e.ep);
      return (fs.length === 2 && fs[0] === fs[1]) || (fs.length === 1 && usesTwice(fs[0], e.ep));
    }) };
  }
  encodeRegularity() { /* continuity is answered from the faces directly */ }
  serialize(): string { return this.isEmpty ? "E" : b64(W.writeBrep(this.p, false)); }
}

// ---------------------------------------------------------------- faces, edges, vertices of a Brep
const edgePtr = (e: Edge): number => {
  if (e instanceof BEdge) return e.ep;
  return unsupported("filleting an edge that isn't on the body");
};

type Turned = { type: "CYLINDRE"; origin: V3; axis: V3; radius: number } | { type: "CONE"; origin: V3; axis: V3; semiAngle: number; refRadius: number } | { type: "SPHERE"; origin: V3; axis: V3; radius: number };
const anyPerpTo = (n: V3): V3 => nrm(cross(n, Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));

class BFace extends Base implements Face {
  private inf?: FaceInfo;
  constructor(public body: Body, public fp: number) { super(); }
  get kind(): ShapeKind { return "face"; }
  get hashCode() { return this.fp; }
  get info(): FaceInfo { return (this.inf ??= W.faceInfo(this.fp)); }
  get geomType(): FaceType {
    const i = this.info;
    if (i.kind === "cone" && Math.abs(i.semiAngleDeg ?? 1) < 1e-9) return "CYLINDRE";
    if (i.kind === "revolution") { const r = this.turned(); if (r) return r.type; }
    return FACE_TYPES[i.kind] ?? "OTHER_SURFACE";
  }
  private turnedMemo?: Turned | null;
  /**
   * SMLib's revolve makes every face it sweeps a "surface of revolution", the straight ones too: a face that's really a
   * cylinder, cone or ball says so (threads, holes, measuring and mesh import's checks ask for a round face). Its axis
   * from circles across it, its kind from how far out it lies along it.
   */
  private turned(): Turned | null {
    if (this.turnedMemo !== undefined) return this.turnedMemo;
    this.turnedMemo = null;
    try {
      // (SMLib won't evaluate points on these faces: their edges say it all — circles round the axis at the ends, and
      // the seam that runs along the face, straight or not)
      const es = this.edges as BEdge[];
      const circles = es.filter((e) => e.geomType === "CIRCLE").map((e) => e.circle()!).filter(Boolean);
      if (!circles.length) return null;
      const n = nrm(circles[0].axis), c0 = circles[0].center;
      for (const c of circles) {
        if (Math.abs(dot(nrm(c.axis), n)) < 1 - 1e-7) return null;
        const d = sub(c.center, c0);
        if (len(sub(d, scl(n, dot(d, n)))) > 1e-7 * (1 + len(d) + c.radius)) return null;
      }
      const seam = es.find((e) => e.geomType !== "CIRCLE");
      // (each point along the face: how far along the axis, and how far out)
      const hr = (p: V3) => { const d = sub(p, c0), h = dot(d, n); return { h, r: len(sub(d, scl(n, h))) }; };
      const pts = [...(seam ? seam.samples([0, 0.2, 0.4, 0.5, 0.6, 0.8, 1]) : []), ...circles.map((c) => add(c.center, scl(anyPerpTo(n), c.radius)))].map(hr);
      if (pts.length < 2) return null;
      const size = Math.max(...pts.map((q) => q.r), ...pts.map((q) => Math.abs(q.h)), 1), eps = 1e-7 * size;
      const hs = pts.map((q) => q.h), rs = pts.map((q) => q.r);
      const hspan = Math.max(...hs) - Math.min(...hs);
      if (!(hspan > eps)) return null;
      if (Math.max(...rs) - Math.min(...rs) <= eps) return (this.turnedMemo = { type: "CYLINDRE", origin: c0, axis: n, radius: rs[0] });
      const q0 = pts[0], q1 = pts.reduce((m, q) => (Math.abs(q.h - q0.h) > Math.abs(m.h - q0.h) ? q : m));
      const k = (q1.r - q0.r) / (q1.h - q0.h), r0 = q0.r - k * q0.h;
      if (pts.every((q) => Math.abs(q.r - (r0 + k * q.h)) <= eps)) return (this.turnedMemo = { type: "CONE", origin: c0, axis: n, semiAngle: Math.atan(k), refRadius: r0 });
      const h0 = (q1.r * q1.r + q1.h * q1.h - q0.r * q0.r - q0.h * q0.h) / (2 * (q1.h - q0.h)), R = Math.hypot(q0.r, q0.h - h0);
      if (pts.every((q) => Math.abs(Math.hypot(q.r, q.h - h0) - R) <= eps)) return (this.turnedMemo = { type: "SPHERE", origin: add(c0, scl(n, h0)), axis: n, radius: R });
    } catch { /* not one of them */ }
    return this.turnedMemo;
  }
  bbox(): Box3 { const b = W.SmApiFaceBoundingBox(this.fp, 0); return [b.rMin, b.rMax]; }
  exactBbox(): Box3 { const b = W.SmApiFaceBoundingBox(this.fp, 1); return [b.rMin, b.rMax]; }
  /** this face as a Brep of its own (a copy) */
  sheet(): number { return W.keepFaces(this.body.p, [this.fp], false); }
  clone(): this { return this; }
  private alone(): Body { return new Body(this.sheet()); }
  translate(v: V3): this { return this.alone().translate(v).faces[0] as this; }
  rotate(d: number, o: V3, a: V3): this { return this.alone().rotate(d, o, a).faces[0] as this; }
  mirror(n: V3, o: V3): this { return this.alone().mirror(n, o).faces[0] as this; }
  scale(k: number, c: V3): this { return this.alone().scale(k, c).faces[0] as this; }
  transform(q: [V3, V3, V3], t: V3): this { return this.alone().transform(q, t).faces[0] as this; }
  serialize(): string { return this.alone().serialize(); }
  meshEdges(o: MeshOptions): EdgeMesh { return edgeLines(this.edges, o); }

  get center(): V3 { return (W.SmApiFaceComputeCentroid(this.fp, ACC) as any).rCentroid; }
  // (a flat face's from its plane, without asking the kernel: the engine asks for every edge's two face normals when
  // it decides which lines to draw, 36 000 times on a knurl's 3 000 facets)
  normalAt(at?: V3): V3 { return this.info.kind === "plane" ? outwardAt(this, at ?? [0, 0, 0]) : W.faceNormal(this.fp, at ?? null).normal; }
  area(): number { return W.SmApiFaceComputeArea(this.fp, ACC); }
  surface(): Surface {
    const t = this.info.kind === "revolution" ? this.turned() : null;
    const i: FaceInfo = t ? { ...this.info, origin: t.origin, axis: t.axis, radius: t.type === "CONE" ? t.refRadius : t.radius, semiAngleDeg: t.type === "CONE" ? (t.semiAngle * 180) / Math.PI : undefined } : this.info;
    const type = this.geomType;
    if (type === "PLANE") return { type, origin: i.origin!, axis: i.axis!, xDir: i.xAxis! };
    if (type === "CYLINDRE") {
      const o = i.origin!, d = nrm(i.axis!);
      // a hole when the face's outward normal points at the axis
      const { normal, point } = W.faceNormal(this.fp, null);
      const rel = sub(point, o), radial = sub(rel, scl(d, dot(rel, d)));
      let lo = Infinity, hi = -Infinity;
      for (const e of this.edges) for (const p of (e as BEdge).samples([0, 0.25, 0.5, 0.75, 1])) { const s = dot(sub(p, o), d); lo = Math.min(lo, s); hi = Math.max(hi, s); }
      return { type, origin: o, axis: d, radius: i.radius!, internal: dot(normal, radial) < 0, axialMin: lo, axialMax: hi };
    }
    if (type === "CONE") return { type, origin: i.origin!, axis: i.axis!, semiAngle: (i.semiAngleDeg! * Math.PI) / 180, refRadius: i.radius! };
    if (type === "SPHERE") return { type, center: i.origin!, radius: i.radius! };
    return { type } as Surface;
  }
  get uvBounds(): UVBounds { const u = this.info.uv; return { uMin: u[0], uMax: u[1], vMin: u[2], vMax: u[3] }; }
  pointOnSurface(u: number, v: number): V3 { return W.facePoint(this.fp, u, v); }
  private edgeList?: Edge[];
  get edges(): Edge[] { return (this.edgeList ??= W.faceEdges(this.fp, false).map((e) => this.body.edgeOf(e))); }
  get wires(): Wire[] {
    const l = W.SmApiFaceGetBoundaryLoops(this.fp);
    const out: Wire[] = [];
    let k = 0;
    for (const n of l.rEdgeCountsPerLoop) { out.push(new SWire(l.rEdges.slice(k, k + n).map((e: number) => this.body.edgeOf(e)))); k += n; }
    return out;
  }
  outerWire(): Wire { return this.wires[0]; }
  filled(): Face { return planarFaces(curvesOf(this.outerWire().edges))[0]; }
  extrude(v: V3): Shape { return new Body(W.SmApiCreateLinearSweep(this.wires.flatMap((w) => curvesOf(w.edges)), nrm(v), len(v), 1)); }
}

/**
 * An edge there's something to round: not a seam (one face on both sides) and not a smooth join (faces tangent across
 * it). OpenCascade passes over such edges in a fillet; SMLib rejects the whole set.
 */
function roundable(e: Edge): boolean {
  if (!(e instanceof BEdge)) return true;
  const fs = W.edgeFaces(e.ep);
  if (fs.length !== 2) return false;
  const a = e.body.faceOf(fs[0]), b = e.body.faceOf(fs[1]);
  // two flat faces: tangent only if they're the same plane's two sides, which can't share an edge
  if (a.info.kind === "plane" && b.info.kind === "plane") return true;
  const m = e.pointAt(0.5);
  return dot(outwardAt(a, m), outwardAt(b, m)) < 1 - 1e-6;
}
/**
 * The edges with every edge that runs on smoothly from them added: a rounded corner's top edge goes with the straight
 * edges either side of it, as OpenCascade (and every CAD program) rounds a tangent chain whole when one edge of it is
 * picked. At each end, the one roundable edge leaving the vertex in line with this one (within ~0.5°) is taken, and
 * the chain followed on; it gets the size of the edge it was reached from (a two-distance chamfer's distance along the
 * face that carries on from the picked one). Edges with a size that changes along them don't spread.
 */
function withTangentChains<S>(body: Body, edges: Edge[], sizes: S[]): { edges: Edge[]; sizes: S[] } {
  // a size that spreads: one number, or a two-distance chamfer's (its face carried on to the next edge's matching face)
  const spreads = (s: unknown) => typeof s === "number" || (!!s && typeof s === "object" && "distances" in (s as object));
  const seeds = edges.map((e, i) => [e, sizes[i]] as const).filter(([e, s]) => e instanceof BEdge && spreads(s));
  if (!seeds.length) return { edges, sizes };
  const at = new Map<number, BEdge[]>(), ends = new Map<BEdge, [number | null, number | null]>();
  for (const e of body.edges as BEdge[]) {
    const vs = W.edgeVertices(e.ep);
    ends.set(e, vs);
    for (const v of vs) if (v) at.set(v, [...(at.get(v) ?? []), e]);
  }
  /** the direction e leaves vertex v in */
  const leaving = (e: BEdge, v: number): V3 | null => {
    const [s, t] = ends.get(e)!;
    if (s === v && t === v) return null;       // a closed edge: nothing runs on from it
    const fromStart = s === v, p0 = e.pointAt(fromStart ? 0 : 1), p1 = e.pointAt(fromStart ? 1e-3 : 1 - 1e-3);
    const d = nrm(fromStart ? e.tangentAt(0) : e.tangentAt(1));
    return dot(d, sub(p1, p0)) >= 0 ? d : scl(d, -1);
  };
  const outE = [...edges], outS = [...sizes], have = new Set(edges.filter((e) => e instanceof BEdge).map((e) => (e as BEdge).ep));
  const todo = seeds.map(([e, s]) => [e as BEdge, s] as const);
  while (todo.length) {
    const [e, sz] = todo.pop()!;
    for (const v of ends.get(e) ?? []) {
      if (v == null) continue;
      const d = leaving(e, v);
      if (!d) continue;
      const next = (at.get(v) ?? []).filter((o) => o !== e && roundable(o) && (() => { const q = leaving(o, v); return !!q && dot(q, d) < -(1 - 4e-5); })());
      if (next.length !== 1 || have.has(next[0].ep)) continue;
      let nsz = sz;
      if (typeof sz === "object" && sz && "distances" in (sz as object)) {
        // the distance along the picked face goes on along the face that carries on from it: the same face, or the
        // one facing the same way at the joint
        const was = (sz as any).face as BFace, fs = W.edgeFaces(next[0].ep), p = W.vertexPoint(v);
        const pick = fs.includes(was.fp) ? was.fp : fs.reduce((a, b) => (dot(outwardAt(body.faceOf(b), p), outwardAt(was, p)) > dot(outwardAt(body.faceOf(a), p), outwardAt(was, p)) ? b : a));
        nsz = { ...(sz as object), face: body.faceOf(pick) } as S;
      }
      have.add(next[0].ep); outE.push(next[0]); outS.push(nsz); todo.push([next[0], nsz]);
    }
  }
  return { edges: outE, sizes: outS };
}
/** a face's outward normal near a point (a flat face's without asking the kernel) */
function outwardAt(f: BFace, m: V3): V3 {
  const i = f.info;
  return i.kind === "plane" ? scl(nrm(i.axis!), i.sense) : W.faceNormal(f.fp, m).normal;
}
/** an edge's interior angle: between its two faces, inside the material (π/2 for a box's edge) */
function interiorAngle(e: BEdge): number {
  const fs = W.edgeFaces(e.ep);
  if (fs.length < 2) return Math.PI / 2;
  const m = e.pointAt(0.5), n1 = outwardAt(e.body.faceOf(fs[0]), m), n2 = outwardAt(e.body.faceOf(fs[1]), m);
  return Math.PI - Math.acos(Math.max(-1, Math.min(1, dot(n1, n2))));
}

/**
 * A two-distance chamfer on one edge, as a solid: cut off at an outside edge, added on in an inside corner (OpenCascade's
 * chamfer adds material there). Its cross-section, in the plane square to the edge at its start: the edge, the point
 * `ds[0]` along `face` and the point `ds[1]` along the other face from it (on a round face, that far from the edge in a
 * straight line), and two corners a little way out past the faces (into the material, for an inside corner) so the
 * tool crosses them cleanly. Where that cross-section is the same all along the edge (checked at points along it:
 * the faces meeting at the same angle, carried the way the sweep carries it), WASMLib's sweepPath carries it: pushed
 * along a straight edge, turned about a round edge's axis (exact planes, cones and tori), carried along a curve that
 * lies flat. Where it isn't (a slanted cut through a cylinder), it's worked out every few degrees and lofted through.
 */
function chamferTool(e: BEdge, ds: [number, number], face: BFace): { tools: number[]; add: boolean } {
  const fs = W.edgeFaces(e.ep);
  if (fs.length !== 2) unsupported("a chamfer on an edge that doesn't join two faces");
  const f1 = e.body.faceOf(fs.includes(face?.fp) ? face.fp : fs[0]), f2 = e.body.faceOf(fs[0] === f1.fp ? fs[1] : fs[0]);
  const F = [f1, f2], D = ds;
  const size = Math.max(D[0], D[1]), tol = 1e-6 * Math.max(1, size);
  /** the outward normal, and the closest point, of face f's surface near p */
  const at = (f: BFace, p: V3) => {
    if (f.info.kind === "plane") { const n = outwardAt(f, p); return { n, q: sub(p, scl(n, dot(sub(p, f.info.origin!), n))) }; }
    const r = W.faceNormal(f.fp, p);
    return { n: r.normal as V3, q: r.point as V3 };
  };
  /** the point on face f at distance d from P, setting off along u (on a curved face: on its surface, d away in a straight line) */
  const along = (f: BFace, P: V3, u: V3, d: number): V3 => {
    if (f.info.kind === "plane") return add(P, scl(u, d));
    let Y = at(f, add(P, scl(u, d))).q;
    for (let k = 0; k < 20; k++) {
      const Z = at(f, add(P, scl(nrm(sub(Y, P)), d))).q;
      const moved = len(sub(Z, Y));
      Y = Z;
      if (moved < tol * 1e-3) break;
    }
    return Y;
  };
  // which way each face lies from the edge, found once in the middle of the edge (at an end the face's corner may be
  // sharper than square): the point a hair along each way, and which is on the face
  const mid = { P: e.pointAt(0.5), t: nrm(e.tangentAt(0.5)) };
  const sides = F.map((f) => {
    const w = nrm(cross(mid.t, at(f, mid.P).n)), h = 1e-3 * Math.min(D[0], D[1]);
    const dist = (q: V3) => W.SmApiFaceClosestPoint(f.fp, q).rdDistance;
    return dist(add(mid.P, scl(w, h))) <= dist(sub(mid.P, scl(w, h))) ? 1 : -1;
  });
  /** the cross-section at a fraction s of the edge */
  const section = (s: number) => {
    const P = e.pointAt(s), t = nrm(e.tangentAt(s));
    const n = F.map((f) => at(f, P).n);
    const u = F.map((_, i) => scl(nrm(cross(t, n[i])), sides[i]));
    const X = F.map((f, i) => along(f, P, u[i], D[i]));
    return { P, t, n, u, X, nX: F.map((f, i) => at(f, X[i]).n) };
  };
  const S0 = section(0);
  // how the cross-section is carried along the edge (as sweepPath carries it): a rotation for each sample
  const info = W.edgeInfo(e.ep);
  const rotate = (axis: V3, a: number) => (v: V3) => add(add(scl(v, Math.cos(a)), scl(cross(axis, v), Math.sin(a))), scl(axis, dot(axis, v) * (1 - Math.cos(a))));
  let turnAt: ((P: V3, t: V3) => (v: V3) => V3) | null = null;
  if (e.geomType === "LINE") turnAt = () => (v) => v;
  else if (info.kind === "circle" && info.center && info.axis) {
    const c = info.center, ax = nrm(info.axis), r0 = sub(S0.P, c);
    turnAt = (P) => { const r = sub(P, c); return rotate(ax, Math.atan2(dot(cross(r0, r), ax), dot(r0, r))); };
  } else {
    // a curve that lies in a plane turns about that plane's normal as its direction does
    const ps = [0, 1 / 3, 2 / 3, 1].map((s) => e.pointAt(s));
    let N = cross(sub(ps[1], ps[0]), sub(ps[2], ps[0]));
    if (len(N) < 1e-12) N = cross(sub(ps[1], ps[0]), sub(ps[3], ps[0]));
    N = nrm(N);
    const flat = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].every((s) => Math.abs(dot(sub(e.pointAt(s), S0.P), N)) < 1e-6 * Math.max(1, e.length) && Math.abs(dot(nrm(e.tangentAt(s)), N)) < 1e-6);
    if (flat) turnAt = (_P, t) => rotate(N, Math.atan2(dot(cross(S0.t, t), N), dot(S0.t, t)));
  }
  // the same cross-section all along (so one can be carried)? — else it's lofted through many
  const samples = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map(section);
  const add_ = dot(samples[3].u[0], samples[3].n[1]) > 0;   // an inside corner: the other face leans out over this one
  const same = !!turnAt && samples.every((Si) => {
    const R = turnAt!(Si.P, Si.t);
    return [0, 1].every((i) => len(sub(R(sub(S0.X[i], S0.P)), sub(Si.X[i], Si.P))) <= 1e-5 * Math.max(1, size));
  });
  // the chamfer's lines must stay on the faces (a chamfer wider than a face fails, as a fillet that size would)
  for (const Si of [S0, samples[3], samples[7]])
    for (let i = 0; i < 2; i++) if (W.SmApiFaceClosestPoint(F[i].fp, Si.X[i]).rdDistance > 1e-4 * Math.max(1, size)) throw new Error("The chamfer is wider than a face it runs along");
  // how far the tool's corners stand off the faces: a fraction of the chamfer, more than a round face bulges past its chord
  const bulge = Math.max(...[S0, samples[3]].flatMap((Si) => F.map((f, i) => { const m = scl(add(Si.P, Si.X[i]), 0.5); return len(sub(at(f, m).q, m)); })));
  const g = Math.max(0.1 * Math.min(D[0], D[1]), 4 * bulge, 1e-3);
  const k = add_ ? -g : g;
  const outlineOf = (Si: typeof S0) => {
    const [X1, X2] = Si.X, [n1, n2] = Si.n, [m1, m2] = Si.nX;
    return [X1, add(X1, scl(m1, k)), add(Si.P, scl(add(n1, n2), k)), add(X2, scl(m2, k)), X2]
      .map((q) => sub(q, scl(Si.t, dot(sub(q, Si.P), Si.t))));   // all in the plane square to the edge
  };
  if (!same) {
    // the faces meet at an angle that changes along the edge (a slanted cut through a cylinder, two pipes crossing):
    // the cross-section worked out every few degrees of the edge's turn and lofted through — the chamfer's face runs
    // straight between its two lines on the faces, which pass through every section (a closed edge in two halves)
    let turn = 0;
    for (let i = 0; i < 64; i++) turn += Math.acos(Math.max(-1, Math.min(1, dot(nrm(e.tangentAt(i / 64)), nrm(e.tangentAt((i + 1) / 64))))));
    const n = Math.min(96, Math.max(16, Math.ceil(turn / (4 * Math.PI / 180)), Math.ceil(e.length / Math.max(D[0], D[1]))));
    const halves = info.closed ? [[0, 0.5], [0.5, 1]] : [[0, 1]];
    const tools: number[] = [];
    try {
      for (const [a, b] of halves) {
        const m = Math.max(8, Math.ceil(n * (b - a)));
        const secs = Array.from({ length: m + 1 }, (_, j) => section(a + ((b - a) * j) / m));
        // (SMLib's skin comes out inside out unless each section winds clockwise round the way it runs)
        const curves = secs.map((Si) => {
          const o = outlineOf(Si);
          let N: V3 = [0, 0, 0];
          for (let q = 0; q < o.length; q++) N = add(N, cross(sub(o[q], Si.P), sub(o[(q + 1) % o.length], Si.P)));
          return polyCurves(dot(N, Si.t) > 0 ? o.reverse() : o);
        });
        try { tools.push(W.SmApiCreateSkinPrimitive(curves.map((c) => c.length), curves.flat(), 3, 1).rpResult); }
        finally { for (const c of curves.flat()) W.destroy(c); }
      }
      return { tools, add: add_ };
    } catch (err) { for (const t of tools) W.destroy(t); throw err; }
  }
  const cs = polyCurves(outlineOf(S0));
  // the edge's curve as the path (a closed curve that isn't a circle in two halves, so the sweep doesn't end on itself)
  const c = e.curve(), ci = W.curveInfo(c);
  let path = [c];
  if (info.closed && info.kind !== "circle") {
    const a = Math.min(ci.t0, ci.t1), b = Math.max(ci.t0, ci.t1), m = (a + b) / 2, c2 = W.curveCopy(c);
    W.curveTrim(c, a, m); W.curveTrim(c2, m, b);
    path = [c, c2];
  }
  try { return { tools: [W.sweepPath(cs, path, 1e-5, 0.5)], add: add_ }; }
  finally { for (const x of [...cs, ...path]) W.destroy(x); }
}

/** what an edge shows, whether it's one of a Brep's or a free curve */
abstract class EdgeBase extends Base implements Edge {
  protected abstract get einfo(): EdgeInfo & { length?: number };
  protected abstract sample(fr: number[], tangents: boolean): Float64Array;
  get kind(): ShapeKind { return "edge"; }
  get geomType(): EdgeType { return EDGE_TYPES[this.einfo.kind] ?? "OTHER_CURVE"; }
  get startPoint(): V3 { return this.einfo.start; }
  get endPoint(): V3 { return this.einfo.end; }
  abstract get length(): number;
  samples(fr: number[]): V3[] { const s = this.sample(fr, false), out: V3[] = []; for (let i = 0; i < s.length; i += 3) out.push([s[i], s[i + 1], s[i + 2]]); return out; }
  pointAt(t: number): V3 { const s = this.sample([t], false); return [s[0], s[1], s[2]]; }
  tangentAt(t: number): V3 { const s = this.sample([t], true); return [s[3], s[4], s[5]]; }
  circle() { const i = this.einfo; return i.kind === "circle" ? { center: i.center!, axis: i.axis!, radius: i.radius! } : null; }
  get degenerated() { return false; }
  isSeamOf(_f: Face): boolean { return false; }
  continuity(f1: Face, f2: Face): Continuity {
    const m = this.pointAt(0.5);
    return dot(f1.normalAt(m), f2.normalAt(m)) > 0.99996 ? "G1" : "C0";
  }
  bbox(): Box3 {
    const ps = this.samples([0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]);
    return [[0, 1, 2].map((k) => Math.min(...ps.map((p) => p[k]))) as V3, [0, 1, 2].map((k) => Math.max(...ps.map((p) => p[k]))) as V3];
  }
  meshEdges(o: MeshOptions): EdgeMesh { return edgeLines([this], o); }
  /** a free copy of the curve (yours) */
  abstract curve(): number;
}

class BEdge extends EdgeBase {
  private inf?: EdgeInfo;
  private len?: number;
  constructor(public body: Body, public ep: number) { super(); }
  get hashCode() { return this.ep; }
  protected get einfo() { return (this.inf ??= W.edgeInfo(this.ep)); }
  get info(): EdgeInfo { return this.einfo; }
  protected sample(fr: number[], t: boolean) { return W.edgeSample(this.ep, fr, t); }
  get length() { return (this.len ??= W.SmApiEdgeComputeLength(this.ep, ACC)); }
  isSeamOf(f: Face): boolean {
    if (!(f instanceof BFace)) return false;
    const l = W.SmApiFaceGetBoundaryLoops(f.fp);
    return l.rEdges.filter((e: number) => e === this.ep).length > 1;
  }
  curve() { return W.edgeCurve(this.ep); }
  clone(): this { return this; }
  private free(): CEdge { return new CEdge(this.curve()); }
  translate(v: V3): this { return this.free().translate(v) as unknown as this; }
  rotate(d: number, o: V3, a: V3): this { return this.free().rotate(d, o, a) as unknown as this; }
  mirror(n: V3, o: V3): this { return this.free().mirror(n, o) as unknown as this; }
  scale(k: number, c: V3): this { return this.free().scale(k, c) as unknown as this; }
  transform(q: [V3, V3, V3], t: V3): this { return this.free().transform(q, t) as unknown as this; }
}

/** a free curve: a line, a circle, a helix… */
class CEdge extends EdgeBase {
  private held: Held | null;
  private inf?: EdgeInfo & { length: number };
  constructor(p: number) { super(); this.held = new Held(p); reaper.register(this, this.held, this); }
  get cp(): number { const p = this.held?.p; if (!p) throw new Error("WASMLib backend: this curve was used up by a transform"); return p; }
  get hashCode() { return this.held?.p ?? 0; }
  protected get einfo() { return (this.inf ??= W.curveInfo(this.cp) as any); }
  protected sample(fr: number[], t: boolean) { return W.curveSample(this.cp, fr, t); }
  get length() { return this.einfo.length!; }
  curve() { return W.curveCopy(this.cp); }
  clone(): this { const c = Object.create(CEdge.prototype) as CEdge; (c as any).held = this.held; this.held!.refs++; reaper.register(c, this.held!, c); return c as this; }
  delete() { if (this.held) { reaper.unregister(this); this.held.release(); this.held = null; } }
  private moved(f: (p: number) => void): this {
    const h = this.held!;
    let p: number;
    if (h.refs === 1) { reaper.unregister(this); p = h.p; h.p = 0; this.held = null; } else p = W.curveCopy(h.p);
    try { f(p); } catch (e) { W.destroy(p); throw e; }
    return new CEdge(p) as this;
  }
  translate(v: V3): this { return this.moved((p) => W.SmApiTranslate(p, v)); }
  rotate(d: number, o: V3, a: V3): this { return this.moved((p) => W.SmApiRotate(p, o, a, d)); }
  mirror(n: V3, o: V3): this { const c = new CEdge(W.curveMirror(this.cp, n, o)); return c as this; }
  scale(k: number, c: V3): this { return this.moved((p) => W.SmApiScaleByPt(p, c, [k, k, k])); }
  transform(q: [V3, V3, V3], t: V3): this {
    return this.moved((p) => W.SmApiTransform(p, { origin: t, xAxis: [q[0][0], q[1][0], q[2][0]], yAxis: [q[0][1], q[1][1], q[2][1]] }));
  }
}

class SVertex extends Base implements Vertex {
  constructor(public point: V3, private vp = 0) { super(); }
  get kind(): ShapeKind { return "vertex"; }
  get hashCode() { return this.vp || Math.round(this.point[0] * 1e6) ^ Math.round(this.point[1] * 1e6) ^ Math.round(this.point[2] * 1e6); }
  isSame(o: Topo): boolean { return o instanceof SVertex && (this.vp ? o.vp === this.vp : len(sub(o.point, this.point)) < 1e-9); }
  bbox(): Box3 { return [this.point, this.point]; }
  clone(): this { return this; }
  translate(v: V3): this { return new SVertex(add(this.point, v)) as this; }
  rotate(d: number, o: V3, a: V3): this { return new SVertex(rotatePoint(this.point, d, o, a)) as this; }
  mirror(n: V3, o: V3): this { const u = nrm(n), k = 2 * dot(sub(this.point, o), u); return new SVertex(sub(this.point, scl(u, k))) as this; }
  scale(k: number, c: V3): this { return new SVertex(add(c, scl(sub(this.point, c), k))) as this; }
  transform(q: [V3, V3, V3], t: V3): this { const p = this.point; return new SVertex([dot(q[0], p) + t[0], dot(q[1], p) + t[1], dot(q[2], p) + t[2]]) as this; }
  meshEdges(): EdgeMesh { return { lines: [], edgeGroups: [] }; }
}
function rotatePoint(p: V3, deg: number, o: V3, axis: V3): V3 {
  const k = nrm(axis), v = sub(p, o), a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return add(o, add(add(scl(v, c), scl(cross(k, v), s)), scl(k, dot(k, v) * (1 - c))));
}

class SWire extends Base implements Wire {
  constructor(public items: Edge[]) { super(); }
  get kind(): ShapeKind { return "wire"; }
  get hashCode() { return this.items.length; }
  get edges(): Edge[] { return this.items; }
  bbox(): Box3 { return unionBox(this.items.map((e) => e.bbox())); }
  clone(): this { return new SWire(this.items.map((e) => e.clone())) as this; }
  translate(v: V3): this { return new SWire(this.items.map((e) => e.translate(v))) as this; }
  rotate(d: number, o: V3, a: V3): this { return new SWire(this.items.map((e) => e.rotate(d, o, a))) as this; }
  mirror(n: V3, o: V3): this { return new SWire(this.items.map((e) => e.mirror(n, o))) as this; }
  scale(k: number, c: V3): this { return new SWire(this.items.map((e) => e.scale(k, c))) as this; }
  transform(q: [V3, V3, V3], t: V3): this { return new SWire(this.items.map((e) => e.transform(q, t))) as this; }
  meshEdges(o: MeshOptions): EdgeMesh { return edgeLines(this.items, o); }
}

/** shapes held together here (SMLib has no compound): hole tools, split pieces, drawn-on lines */
class Compound extends Base implements Shape {
  constructor(public items: Topo[]) { super(); }
  get kind(): ShapeKind { return "compound"; }
  get hashCode() { return this.items.length; }
  isSame(o: Topo): boolean { return o === this; }
  bbox(): Box3 { return unionBox(this.items.map((i) => i.bbox())); }
  exactBbox(): Box3 { return unionBox(this.items.map((i) => i.exactBbox())); }
  clone(): this { return new Compound(this.items.map((i) => i.clone())) as this; }
  delete() { for (const i of this.items) i.delete(); }
  translate(v: V3): this { return new Compound(this.items.map((i) => i.translate(v))) as this; }
  rotate(d: number, o: V3, a: V3): this { return new Compound(this.items.map((i) => i.rotate(d, o, a))) as this; }
  mirror(n: V3, o: V3): this { return new Compound(this.items.map((i) => i.mirror(n, o))) as this; }
  scale(k: number, c: V3): this { return new Compound(this.items.map((i) => i.scale(k, c))) as this; }
  transform(q: [V3, V3, V3], t: V3): this { return new Compound(this.items.map((i) => i.transform(q, t))) as this; }
  serialize(): string { return JSON.stringify(this.items.map((i) => i.serialize())); }
  meshEdges(o: MeshOptions): EdgeMesh { return concatEdges(this.items.map((i) => i.meshEdges(o))); }
  get faces(): Face[] { return this.items.flatMap((i) => (i instanceof Body || i instanceof Compound ? i.faces : i instanceof BFace ? [i] : [])); }
  get edges(): Edge[] { return this.items.flatMap((i) => (i instanceof EdgeBase ? [i] : i instanceof SWire ? i.edges : i instanceof Body || i instanceof Compound ? i.edges : [])); }
  solids(): Shape[] { return this.items.flatMap((i) => (i instanceof Body || i instanceof Compound ? i.solids() : [])); }
  shells(): Shape[] { return this.items.flatMap((i) => (i instanceof Body || i instanceof Compound ? i.shells() : [])); }
  private bodies(): (Body | Compound)[] { return this.items.filter((i) => i instanceof Body || i instanceof Compound) as (Body | Compound)[]; }
  volume(): number { return this.bodies().reduce((s, i) => s + i.volume(), 0); }
  area(): number { return this.bodies().reduce((s, i) => s + i.area(), 0); }
  centerOfMass(): V3 {
    let v = 0; const c: V3 = [0, 0, 0];
    for (const i of this.bodies()) { const w = i.volume(), p = i.centerOfMass(); v += w; for (let k = 0; k < 3; k++) c[k] += p[k] * w; }
    return v ? scl(c, 1 / v) : c;
  }
  isValid(): boolean { return this.bodies().every((i) => i.isValid()); }
  hasMaterial(): boolean { const b = this.bodies(); return b.length > 0 && b.every((i) => i.hasMaterial()); }
  hasOpenShell(): boolean { return this.bodies().some((i) => i.hasOpenShell()); }
  fuse(o: Shape): Shape { const [a, ...rest] = parts(this); return boolean("union", [a, ...rest], parts(o)); }
  cut(o: Shape): Shape { return boolean("cut", parts(this), parts(o)); }
  intersect(o: Shape): Shape { return boolean("intersect", parts(this), parts(o)); }
  fillet(e: Edge[], s: FilletSize): Shape { return one(this).fillet(e, s); }
  chamfer(e: Edge[], s: ChamferSize): Shape { return one(this).chamfer(e, s); }
  shell(f: Face[], th: number): Shape { return one(this).shell(f, th); }
  split(pl: Frame) { return one(this).split(pl); }
  mesh(o: MeshOptions): TriMesh { return concatMeshes(this.bodies().map((i) => i.mesh(o))); }
  displayMesh(o: MeshOptions): TriMesh { return concatMeshes(this.bodies().map((i) => i.displayMesh(o))); }
  displayEdges(o: MeshOptions): EdgeMesh {
    const ms = this.items.map((i) => (i instanceof Body || i instanceof Compound ? i.displayEdges(o) : i.meshEdges(o)));
    return { ...concatEdges(ms), seams: ms.flatMap((m) => m.seams ?? m.edgeGroups.map(() => false)) };
  }
  encodeRegularity() { /* */ }
}
/** the Breps behind a handle (a compound's members) */
function parts(s: Topo): Body[] {
  if (s instanceof Compound) return s.items.flatMap(parts);
  if (s instanceof Body) return s.isEmpty ? [] : [s];
  if (s instanceof BFace) return [new Body(s.sheet())];
  return unsupported(`a ${s.kind} in a boolean`);
}
/** a compound as one body (its members joined) */
function one(c: Compound): Body { const ps = parts(c); return ps.length === 1 ? ps[0] : boolean("union", [ps[0]], ps.slice(1)) as Body; }
const compound = (items: Topo[]) => (items.length === 1 ? items[0] : new Compound(items)) as Shape;
function unionBox(bs: Box3[]): Box3 {
  if (!bs.length) return [[0, 0, 0], [0, 0, 0]];
  return [[0, 1, 2].map((k) => Math.min(...bs.map((b) => b[0][k]))) as V3, [0, 1, 2].map((k) => Math.max(...bs.map((b) => b[1][k]))) as V3];
}

// ---------------------------------------------------------------- booleans
/**
 * `as` op `bs`, leaving both alone: one working copy, the others applied to it in turn (SM_API's booleans change
 * their first Brep and use up the second). Several on the left are joined first; several on the right are each cut
 * or joined in turn (SmApiMergeBreps unions a list in one call, but drops pieces of disjoint tools, and its
 * "difference" isn't left-minus-the-rest); an intersection takes the right ones joined.
 */
function boolean(op: "union" | "cut" | "intersect", as: Body[], bs: Body[]): Shape {
  const apply = (o: "union" | "cut" | "intersect", a: number, x: Body): number => {
    const b = W.SmApiBrepCopy(x.p);
    try { return o === "union" ? W.SmApiBooleanUnion(a, b) : o === "cut" ? W.SmApiBooleanDifference(a, b) : W.SmApiBooleanIntersection(a, b); }
    catch (e) { W.destroy(b); throw e; }
  };
  const joined = (xs: Body[]): number => {
    let a = W.SmApiBrepCopy(xs[0].p);
    try { for (const x of xs.slice(1)) a = apply("union", a, x); } catch (e) { W.destroy(a); throw e; }
    return a;
  };
  if (!as.length) return op === "union" && bs.length ? new Body(joined(bs)) : new Compound([]);
  if (!bs.length) return op === "intersect" ? new Compound([]) : new Body(joined(as));
  // several tools cut or joined at once (off unless MANY): those that don't touch go in one Brep side by side, and
  // one boolean does the lot
  if (op !== "intersect" && bs.length > 1 && MANY) {
    let a = joined(as);
    let tool = 0;
    try {
      tool = toolsTogether(bs);
      a = op === "union" ? W.SmApiBooleanUnion(a, tool) : W.SmApiBooleanDifference(a, tool);
      tool = 0;
      return a ? new Body(a) : new Compound([]);
    } catch {
      // (a failed boolean hands both Breps back: free them and go one tool at a time)
      if (tool) W.destroy(tool);
      W.destroy(a);
    }
  }
  let a = joined(op === "union" ? [...as, ...bs] : as);
  if (op === "union") return new Body(a);
  try {
    if (op === "intersect") {
      const b = joined(bs);
      try { a = W.SmApiBooleanIntersection(a, b); } catch (e) { W.destroy(b); throw e; }
    } else {
      for (const x of bs) { a = apply("cut", a, x); if (!a) break; }
    }
  } catch (e) { if (a) W.destroy(a); throw e; }
  return a ? new Body(a) : new Compound([]);
}

/**
 * Several tools as one Brep: those whose boxes overlap joined first (they may touch), then the groups — which can't
 * touch — copied in side by side (WASMLib's mergeDisjoint: no intersecting at all). A new Brep, the caller's.
 */
function toolsTogether(bs: Body[]): number {
  const n = bs.length, up = bs.map((_, i) => i), f = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  const boxes = bs.map((b) => b.bbox()), gap = 1e-6;
  const overlaps = (a: Box3, b: Box3) => [0, 1, 2].every((k) => a[0][k] <= b[1][k] + gap && b[0][k] <= a[1][k] + gap);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (overlaps(boxes[i], boxes[j])) up[f(j)] = f(i);
  const groups = new Map<number, Body[]>();
  bs.forEach((b, i) => (groups.get(f(i)) ?? groups.set(f(i), []).get(f(i))!).push(b));
  const made: number[] = [];
  try {
    for (const g of groups.values()) {
      let a = W.SmApiBrepCopy(g[0].p);
      try { for (const x of g.slice(1)) { const b = W.SmApiBrepCopy(x.p); try { a = W.SmApiBooleanUnion(a, b); } catch (e) { W.destroy(b); throw e; } } }
      catch (e) { W.destroy(a); throw e; }
      made.push(a);
    }
    return made.length === 1 ? made.pop()! : W.mergeDisjoint(made);
  } finally { for (const m of made) W.destroy(m); }
}

function nearestEdge(brep: number, p: V3): number {
  let best = 0, bd = Infinity;
  for (const e of W.brepEdges(brep)) { const d = W.SmApiEdgeClosestPoint(e, p).rdDistance; if (d < bd) { bd = d; best = e; } }
  return best;
}

// ---------------------------------------------------------------- meshes
function concatMeshes(ms: TriMesh[]): TriMesh {
  const nv = ms.reduce((s, m) => s + m.vertices.length, 0), nt = ms.reduce((s, m) => s + m.triangles.length, 0);
  const vertices = new Float32Array(nv), normals = new Float32Array(nv), triangles = new Uint32Array(nt), faceGroups: { start: number; count: number }[] = [];
  let vo = 0, to = 0;
  for (const m of ms) {
    vertices.set(m.vertices as ArrayLike<number>, vo); normals.set(m.normals as ArrayLike<number>, vo);
    const off = vo / 3;
    for (let i = 0; i < m.triangles.length; i++) triangles[to + i] = m.triangles[i] + off;
    for (const g of m.faceGroups) faceGroups.push({ start: g.start + to, count: g.count });
    vo += m.vertices.length; to += m.triangles.length;
  }
  return { vertices, normals, triangles, faceGroups };
}
/** edges as segment pairs: lines as one segment, curves by their length and the tolerance */
function edgeLines(edges: Edge[], o: MeshOptions): EdgeMesh {
  const lines: number[] = [], edgeGroups: { start: number; count: number }[] = [];
  for (const e of edges) {
    const start = lines.length / 3;
    let n = 1;
    if (e.geomType !== "LINE") {
      const c = e.circle();
      n = c ? Math.ceil(e.length / c.radius / Math.max(0.05, o.angularTolerance)) : Math.ceil(e.length / Math.max(0.05, o.tolerance * 20));
      n = Math.max(4, Math.min(512, n));
    }
    const ps = (e as EdgeBase).samples(Array.from({ length: n + 1 }, (_, i) => i / n));
    for (let i = 1; i <= n; i++) lines.push(...ps[i - 1], ...ps[i]);
    edgeGroups.push({ start, count: lines.length / 3 - start });
  }
  return { lines, edgeGroups };
}
function concatEdges(ms: EdgeMesh[]): EdgeMesh {
  const lines: number[] = [], edgeGroups: { start: number; count: number }[] = [];
  for (const m of ms) { const off = lines.length / 3; for (let i = 0; i < m.lines.length; i++) lines.push(m.lines[i]); for (const g of m.edgeGroups) edgeGroups.push({ start: g.start + off, count: g.count }); }
  return { lines, edgeGroups };
}

// ---------------------------------------------------------------- curves into faces
/** free copies of edges' curves (for SM_API calls that take curves; CreatePlanarFaces keeps them) */
const curvesOf = (edges: Edge[]): number[] => edges.map((e) => (e as EdgeBase).curve());
/** a loop's curves as loft pieces (./loft.ts), each running on from where the last ended (the curves stay yours) */
function chained(curves: number[]): Seg[] {
  const segs = curves.map((c): Seg & { s: V3; e: V3 } => {
    const i = W.curveInfo(c), s = i.start, e = i.end;
    if (i.kind === "line") return { kind: "line", a: s, b: e, s, e };
    if ((i.kind === "circle" || i.kind === "ellipse") && i.center && i.axis && i.xAxis && i.radius) {
      const xn = nrm(i.xAxis), yn = nrm(cross(i.axis, xn)), r2 = i.radius2 ?? i.radius;
      const X = scl(xn, i.radius), Y = scl(yn, r2);
      const ang = (p: V3) => { const q = sub(p, i.center!); return Math.atan2(dot(q, yn) / r2, dot(q, xn) / i.radius!); };
      const m = W.curveSample(c, [0.25], false), a0 = ang(s), am = ang([m[0], m[1], m[2]]);
      const ccw = (x: number) => ((x % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      // which way round it runs: the quarter-way point is a quarter of the way, ahead anticlockwise or clockwise
      const up = ccw(am - a0) < Math.PI;
      let span = i.closed ? 2 * Math.PI : ccw(ang(e) - a0);
      if (!i.closed && !up) span = span - 2 * Math.PI;
      else if (i.closed && !up) span = -span;
      return { kind: "conic", c: i.center, X, Y, t0: a0, t1: a0 + span, s, e };
    }
    const L = i.length;
    const at = (f: number): V3 => { const p = W.curveSample(c, [f], false); return [p[0], p[1], p[2]]; };
    const d = (f: number): V3 => { const p = W.curveSample(c, [f], true); return [p[3] * L, p[4] * L, p[5] * L]; };
    return { kind: "free", at, d, length: L, s, e };
  });
  // each running on from the last (the first turned round if the second meets its start)
  const near = (a: V3, b: V3) => len(sub(a, b)) <= 1e-6 * Math.max(1, len(a));
  const out: Seg[] = [];
  let end: V3 | null = null;
  segs.forEach((g) => {
    let fwd = true;
    if (end) fwd = near(g.s, end) || !near(g.e, end);
    else if (segs.length > 1) { const nx = segs[1]; fwd = near(g.e, nx.s) || near(g.e, nx.e); }
    out.push(fwd ? g : reversed(g));
    end = fwd ? g.e : g.s;
  });
  return out;
}
/** flat faces bounded by these curves (it takes them over) */
function planarFaces(curves: number[]): Face[] {
  let b: number;
  try { b = W.SmApiCreatePlanarFaces(curves); } catch (e) { for (const c of curves) W.destroy(c); throw e; }
  return new Body(b).faces;
}

// ---------------------------------------------------------------- 2D
/** regions in the XY plane, as an SMLib sheet Brep (one or more flat faces) */
class Prof implements Profile {
  constructor(public b: Body) {}
  static of(curves: number[]): Prof {
    let b: number;
    try { b = W.SmApiCreatePlanarFaces(curves); } catch (e) { for (const c of curves) W.destroy(c); throw e; }
    return new Prof(new Body(b));
  }
  private bool(o: Profile, op: keyof typeof BO2): Prof {
    const other = (o as Prof).b;
    if (this.b.isEmpty) return op === "union" ? new Prof(other.clone()) : this;
    if (other.isEmpty) return op === "intersect" ? new Prof(other) : this;
    const a = W.SmApiBrepCopy(this.b.p), c = W.SmApiBrepCopy(other.p);
    try { const r = W.SmApiBoolean2d(a, c, BO2[op]); return new Prof(r ? new Body(r) : emptyBody()); }
    catch (e) { W.destroy(a); W.destroy(c); throw e; }
  }
  fuse(o: Profile) { return this.bool(o, "union"); }
  cut(o: Profile) { return this.bool(o, "cut"); }
  intersect(o: Profile) { return this.bool(o, "intersect"); }
  translate(x: number, y: number) { return new Prof(this.b.clone().translate([x, y, 0])); }
  rotate(deg: number, c: V2 = [0, 0]) { return new Prof(this.b.clone().rotate(deg, [c[0], c[1], 0], [0, 0, 1])); }
  offset(d: number, join: "round" | "miter" | "bevel"): Profile {
    if (!d || this.b.isEmpty) return this;
    // SmApiCreateOffsetProfile offsets left (1) or right (2) of each loop's direction: try both, keep the one that grows
    // (d > 0) or shrinks the region
    const curves = this.loops().flat();
    const area = (b: number) => W.brepFaces(b).reduce((s, f) => s + W.SmApiFaceComputeArea(f, ACC), 0);
    const a0 = this.b.faces.reduce((s, f) => s + f.area(), 0);
    let best = 0, bestScore = -Infinity;
    for (const side of [1, 2]) {
      let r = 0;
      try { r = W.SmApiCreateOffsetProfile(curves, Math.abs(d), side, join === "round" ? 1 : 0, 0); } catch { continue; }
      const score = (area(r) - a0) * Math.sign(d);
      if (score > bestScore) { if (best) W.destroy(best); best = r; bestScore = score; } else W.destroy(r);
    }
    for (const c of curves) W.destroy(c);
    if (!best) throw new Error("WASMLib backend: offsetting the profile failed");
    const out = new Prof(new Body(best));
    return join === "bevel" ? out.bevelled(this, d) : out;
  }
  /**
   * SMLib's offset has round and sharp (mitred) corners only: a bevel is the mitred offset with the tip of each
   * corner that sticks out cut off straight between the ends of its two offset sides (straight-sided outlines; others
   * keep the mitre).
   */
  private bevelled(orig: Prof, d: number): Prof {
    const tips: V3[][] = [];
    for (const f of orig.b.faces) {
      f.wires.forEach((w, li) => {
        const es = w.edges;
        if (!es.every((e) => e.geomType === "LINE")) return;
        // the corners in order round the loop
        const pts: V3[] = [];
        const near = (p: V3, q: V3) => len(sub(p, q)) < 1e-7;
        // start where the first edge leaves its neighbour before it, then walk on
        const nx = es[1 % es.length];
        let at = near(es[0].endPoint, nx.startPoint) || near(es[0].endPoint, nx.endPoint) ? es[0].startPoint : es[0].endPoint;
        for (const e of es) { pts.push(at); at = near(e.startPoint, at) ? e.endPoint : e.startPoint; }
        let area2 = 0;
        for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area2 += p[0] * q[1] - q[0] * p[1]; }
        // the region is on the left of a counter-clockwise outline and of a clockwise hole
        const left = (li === 0) === (area2 > 0), sd = Math.sign(d), k = Math.abs(d);
        for (let i = 0; i < pts.length; i++) {
          const P = pts[(i + pts.length - 1) % pts.length], V = pts[i], N = pts[(i + 1) % pts.length];
          const a = nrm(sub(V, P)), b = nrm(sub(N, V));
          const out = (t: V3): V3 => scl(left ? [t[1], -t[0], 0] : [-t[1], t[0], 0], sd);
          const n1 = out(a), n2 = out(b), turn = a[0] * b[1] - a[1] * b[0];
          // only corners the offset carries outwards (a mitre's spike) get the bevel
          if (!((left ? turn : -turn) * sd > 1e-9)) continue;
          const m = nrm(add(n1, n2)), c = dot(n1, m);
          if (c > 1 - 1e-9) continue;
          const A = add(V, scl(m, k / c)), P1 = add(V, scl(n1, k)), P2 = add(V, scl(n2, k));
          tips.push([add(P1, scl(sub(P1, P2), 0.5)), add(P2, scl(sub(P2, P1), 0.5)), add(A, scl(m, k * 0.5))]);
        }
      });
    }
    let r: Prof = this;
    for (const t of tips) r = r.cut(Prof.of(polyCurves(t)));
    return r;
  }
  bounds(): [V2, V2] { const b = this.b.exactBbox(); return [[b[0][0], b[0][1]], [b[1][0], b[1][1]]]; }
  /** every face's loops, as free curves */
  private loops(): number[][] { return this.b.faces.flatMap((f) => f.wires.map((w) => curvesOf(w.edges))); }
  /** all the boundary curves, placed on the plane */
  private placed(pl: Frame): number[] {
    const P = placement(pl);
    const cs = this.loops().flat();
    for (const c of cs) W.SmApiTransform(c, P);
    return cs;
  }
  extrude(pl: Frame, h: number, opts: { twist?: number; direction?: V3; taper?: number } = {}): Shape {
    const dir = nrm(opts.direction ?? pl.normal), d = h < 0 ? scl(dir, -1) : dir;
    if (opts.twist || (opts.taper != null && opts.taper !== 1)) return this.skinned(pl, h, opts.twist ?? 0, opts.taper ?? 1, dir);
    const cs = this.placed(pl);
    try { return new Body(W.SmApiCreateLinearSweep(cs, d, Math.abs(h), 1)); } finally { for (const c of cs) W.destroy(c); }
  }
  /**
   * A twisted extrusion (a thread, a helical gear): WASMLib's screw sweep — each outline curve sweeps one B-spline
   * face fitted to the true screw surface, and the outline and its turned copy close the ends; a region's holes go in
   * the same solid. Its volume comes back exact (the outline's area × the height), so it's never integrated.
   */
  private screwed(pl: Frame, h: number, twist: number, dir: V3): Shape {
    const P = placement(pl);
    const regions = this.b.faces.map((f) => {
      const cs = f.wires.flatMap((w) => curvesOf(w.edges));
      try {
        for (const c of cs) W.SmApiTransform(c, P);
        const r = W.screwSweep(cs, pl.origin, nrm(pl.normal), scl(dir, h), twist, SCREW_TOL);
        const b = new Body(r.brep);
        (b as any).vol = r.volume;
        return b;
      } finally { for (const c of cs) W.destroy(c); }
    });
    return regions.length === 1 ? regions[0] : boolean("union", [regions[0]], regions.slice(1));
  }
  /**
   * A tapered extrusion (or a twist where WASMLib has no screw sweep): lofted (skinned) through copies of the outline,
   * turned and scaled step by step — cubic for a twist, ruled for a taper alone.
   */
  private skinned(pl: Frame, h: number, twist: number, taper: number, dir: V3): Shape {
    if (twist && taper === 1 && SCREW) return this.screwed(pl, h, twist, dir);
    // each loop lofted on its own; a region's holes then cut from its outline, and the regions joined
    // a cubic loft through sections 24° apart keeps a thread's volume to ~6e-5 (its surface within ~1e-4 mm); 12°
    // would halve the speed for 4e-6
    const n = twist ? Math.max(3, Math.ceil(Math.abs(twist) / 24)) : 1;
    const P = placement(pl);
    const loft = (edges: Edge[]): number => {
      const base = curvesOf(edges), all: number[] = [], counts: number[] = [];
      try {
        for (const c of base) W.SmApiTransform(c, P);
        for (let k = 0; k <= n; k++) {
          const t = k / n, s = 1 + (taper - 1) * t;
          for (const c of base) {
            const x = W.curveCopy(c);
            all.push(x);
            if (s !== 1) W.SmApiScaleByPt(x, pl.origin, [s, s, s]);
            if (twist) W.SmApiRotate(x, pl.origin, pl.normal, twist * t);
            W.SmApiTranslate(x, scl(dir, h * t));
          }
          counts.push(base.length);
        }
        return W.SmApiCreateSkinPrimitive(counts, all, twist ? 3 : 1, 1).rpResult;
      } finally { for (const c of [...base, ...all]) W.destroy(c); }
    };
    const regions = this.b.faces.map((f) => {
      const [outer, ...holes] = f.wires;
      const solid = new Body(loft(outer.edges));
      return holes.length ? boolean("cut", [solid], holes.map((w) => new Body(loft(w.edges)))) as Body : solid;
    });
    return regions.length === 1 ? regions[0] : boolean("union", [regions[0]], regions.slice(1));
  }
  revolve(pl: Frame, axis: V3, opts: { origin?: V3; angle?: number } = {}): Shape {
    const cs = this.placed(pl);
    try { return hollowed(new Body(W.SmApiCreateRotationalSweep(cs, opts.origin ?? pl.origin, axis, opts.angle ?? 360, 1))); }
    finally { for (const c of cs) W.destroy(c); }
  }
  wire(pl: Frame): Wire {
    const P = placement(pl);
    const cs = curvesOf(this.b.faces[0].outerWire().edges);
    for (const c of cs) W.SmApiTransform(c, P);
    return new SWire(cs.map((c) => new CEdge(c)));
  }
  faces(pl: Frame): Face[] { return this.b.clone().transform(frameRows(pl), pl.origin).faces; }
}
/**
 * SMLib sweeps a profile that meets the axis in two places (half a ring, turned all the way round) as two solids:
 * the ball and its hollow, the hollow filled in. A solid lying wholly inside another's material is its hollow, and is
 * cut out of it; solids side by side (two rings) stay as they are.
 */
function hollowed(b: Body): Shape {
  const ss = b.solids();
  if (ss.length < 2) return b;
  const vs = new Map(ss.map((x) => [x, x.volume()]));
  ss.sort((x, y) => vs.get(y)! - vs.get(x)!);
  const inBox = (i: Box3, o: Box3) => [0, 1, 2].every((k) => i[0][k] >= o[0][k] - 1e-9 && i[1][k] <= o[1][k] + 1e-9);
  const kept: Shape[] = [];
  let changed = false;
  for (const x of ss) {
    const vx = vs.get(x)!;
    const k = kept.findIndex((o) => inBox(x.bbox(), o.bbox()) && Math.abs(o.intersect(x).volume() - vx) <= 1e-3 * vx);
    if (k < 0) { kept.push(x); continue; }
    kept[k] = kept[k].cut(x) as Shape;
    changed = true;
  }
  return !changed ? b : kept.length === 1 ? kept[0] : new Compound(kept);
}
/** the rotation rows taking local XY to a frame */
function frameRows(pl: Frame): [V3, V3, V3] {
  const P = placement(pl), z = cross(P.xAxis, P.yAxis);
  return [[P.xAxis[0], P.yAxis[0], z[0]], [P.xAxis[1], P.yAxis[1], z[1]], [P.xAxis[2], P.yAxis[2], z[2]]];
}
const emptyBody = () => { const b = Object.create(Body.prototype) as Body; (b as any).held = null; return b; };

const p3 = (p: V2): V3 => [p[0], p[1], 0];
/** the pen gathers the outline's curves (in XY) and makes the region when it's closed */
class SPen implements Pen {
  constructor(private start: V2, private at: V2, private segs: number[]) {}
  private to(p: V2, c: number) { return new SPen(this.start, p, [...this.segs, c]); }
  lineTo(p: V2) { return this.to(p, W.SmApiCreateLineSegment(p3(this.at), p3(p))); }
  hLine(dx: number) { return this.lineTo([this.at[0] + dx, this.at[1]]); }
  hLineTo(x: number) { return this.lineTo([x, this.at[1]]); }
  arcTo(end: V2, mid: V2) { return this.to(end, arc2(this.at, mid, end)); }
  bezierTo(end: V2, c1: V2, c2: V2) { return this.to(end, bezierCurve([p3(this.at), p3(c1), p3(c2), p3(end)])); }
  close(): Profile {
    const segs = Math.hypot(this.at[0] - this.start[0], this.at[1] - this.start[1]) > 1e-9 ? [...this.segs, W.SmApiCreateLineSegment(p3(this.at), p3(this.start))] : this.segs;
    return Prof.of(segs);
  }
}
/** the arc from a through m to b in the XY plane */
function arc2(a: V2, m: V2, b: V2): number {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-14) return W.SmApiCreateLineSegment(p3(a), p3(b));
  const s = (p: V2) => p[0] * p[0] + p[1] * p[1];
  const cx = (s(a) * (m[1] - b[1]) + s(m) * (b[1] - a[1]) + s(b) * (a[1] - m[1])) / d;
  const cy = (s(a) * (b[0] - m[0]) + s(m) * (a[0] - b[0]) + s(b) * (m[0] - a[0])) / d;
  const r = Math.hypot(a[0] - cx, a[1] - cy);
  const ang = (p: V2) => Math.atan2(p[1] - cy, p[0] - cx) * DEG;
  let a0 = ang(a), a1 = ang(b), am = ang(m);
  const ccw = (x: number, y: number) => ((y - x) % 360 + 360) % 360;
  // counter-clockwise from a0 to a1 passes m: that arc; otherwise the counter-clockwise arc from b to a (the same arc)
  if (ccw(a0, am) > ccw(a0, a1)) [a0, a1] = [a1, a0];
  let e = a0 + ccw(a0, a1);
  if (e <= a0) e += 360;
  return W.SmApiCreateArc([cx, cy, 0], r, a0, e);
}
/** a Bézier curve through its control points */
function bezierCurve(pts: V3[]): number {
  const deg = pts.length - 1;
  return W.SmApiCreateCanonicalCurve(pts, [0, 1], [deg + 1, deg + 1], null, deg, 6);
}

// ---------------------------------------------------------------- distances
/** the point of a shape nearest p */
function nearestOn(s: Topo, p: V3): { d: number; q: V3 } {
  if (s instanceof SVertex) return { d: len(sub(s.point, p)), q: s.point };
  if (s instanceof Body) { const r = W.SmApiBrepClosestPoint(s.p, p); return { d: r.rdDistance, q: r.rClosestPoint }; }
  if (s instanceof BFace) { const r = W.SmApiFaceClosestPoint(s.fp, p); return { d: r.rdDistance, q: r.rClosestPoint }; }
  if (s instanceof BEdge) { const r = W.SmApiEdgeClosestPoint(s.ep, p); return { d: r.rdDistance, q: r.rClosestPoint }; }
  if (s instanceof CEdge) { const r = W.SmApiCurveClosestPoint(s.cp, p); return { d: r.rdDistance, q: r.rClosestPoint }; }
  const items = s instanceof Compound ? s.items : s instanceof SWire ? s.items : [];
  let best = { d: Infinity, q: [NaN, NaN, NaN] as V3 };
  for (const i of items) { const r = nearestOn(i, p); if (r.d < best.d) best = r; }
  return best;
}
/** seeds for the alternating search: points spread over a shape */
function seeds(s: Topo): V3[] {
  if (s instanceof SVertex) return [s.point];
  if (s instanceof EdgeBase) return s.samples([0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]);
  const b = s.bbox(), c = scl(add(b[0], b[1]), 0.5);
  return [c, b[0], b[1]];
}
/** closest points: from seeds on each, project back and forth until it settles */
function closestPts(a: Topo, b: Topo): Closest {
  let best: Closest = { d: Infinity, p1: [NaN, NaN, NaN], p2: [NaN, NaN, NaN] };
  for (const s of [...seeds(b).map((p) => ({ from: p, onA: true })), ...seeds(a).map((p) => ({ from: p, onA: false }))]) {
    let p1: V3, p2: V3;
    if (s.onA) { p1 = nearestOn(a, s.from).q; p2 = nearestOn(b, p1).q; } else { p2 = nearestOn(b, s.from).q; p1 = nearestOn(a, p2).q; }
    let d = len(sub(p1, p2));
    for (let k = 0; k < 24; k++) {
      const q1 = nearestOn(a, p2).q, q2 = nearestOn(b, q1).q, e = len(sub(q1, q2));
      if (!(e < d - 1e-12)) break;
      p1 = q1; p2 = q2; d = e;
    }
    if (d < best.d) best = { d, p1, p2 };
  }
  return best;
}

// ---------------------------------------------------------------- solids from flat pieces
function sewn(sheets: number[]): Shape {
  const all = W.combineSheets(sheets);
  for (const s of sheets) W.destroy(s);
  try { W.SmApiStitchIntoSolid(all); } catch (e) { W.destroy(all); throw e; }
  return new Body(all);
}
const polyCurves = (pts: V3[]) => pts.map((p, i) => W.SmApiCreateLineSegment(p, pts[(i + 1) % pts.length]));

// ---------------------------------------------------------------- files
/** "#rrggbb" as [r, g, b] from 0 to 1 */
function rgb(c?: string): [number, number, number] | null {
  const m = c && /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function b64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
function readStl(bytes: Uint8Array): { V: number[]; F: number[] } {
  // (the mesh import's reader: binary by its size or its bytes, text facet by facet, triangles with a corner that isn't
  // a number left out — a NaN handed to SMLib's mesher is a crash, not an error)
  const soup = readSTL(bytes);
  const V: number[] = [], F: number[] = [], key = new Map<string, number>();
  const vert = (x: number, y: number, z: number) => { const k = `${x},${y},${z}`; let i = key.get(k); if (i == null) { i = V.length / 3; key.set(k, i); V.push(x, y, z); } return i; };
  for (let i = 0; i < soup.length; i += 3) F.push(vert(soup[i], soup[i + 1], soup[i + 2]));
  return { V, F };
}

// ---------------------------------------------------------------- cylinders, made once per size
/** cylinders on the Z axis from the origin, by radius and height: the last few sizes asked for, kept to copy */
const cylinders = new Map<string, number>();
function cylinderOf(r: number, h: number): number {
  const k = `${r}|${h}`;
  let c = cylinders.get(k);
  if (c) { cylinders.delete(k); cylinders.set(k, c); return c; }   // (most recently used last)
  c = W.SmApiCreateCylinder([0, 0, 0], r, h);
  cylinders.set(k, c);
  if (cylinders.size > 24) { const [old, p] = cylinders.entries().next().value!; cylinders.delete(old); W.destroy(p); }
  return c;
}

// ---------------------------------------------------------------- the kernel
export const wasmlib: GeomKernel = {
  name: "wasmlib",

  box: (w, d, h) => new Body(W.SmApiCreateBox([-w / 2, -d / 2, 0], w, d, h)),
  boxBetween: (p0, p1) => new Body(W.SmApiCreateBox([Math.min(p0[0], p1[0]), Math.min(p0[1], p1[1]), Math.min(p0[2], p1[2])], Math.abs(p1[0] - p0[0]), Math.abs(p1[1] - p0[1]), Math.abs(p1[2] - p0[2]))),
  cylinder: (r, h, base = [0, 0, 0], dir = [0, 0, 1]) => {
    const d = nrm(dir);
    // a copy of one made before, moved into place: SMLib makes a cylinder by stitching its three faces and finding
    // which side is out by firing a ray at them (1.3 ms natively), and copies one in 0.03 ms — a row of holes is
    // many cylinders of one size
    const b = W.SmApiBrepCopy(cylinderOf(r, h));
    if (d[2] > 1 - 1e-12) { if (base[0] || base[1] || base[2]) W.SmApiTranslate(b, base); }
    else W.SmApiTransform(b, placement({ origin: base, xDir: perp(d), normal: d }));
    return new Body(b);
  },
  sphere: (r) => new Body(W.SmApiCreateSphere([0, 0, 0], r)).transform(BALL_TURN, [0, 0, 0]),
  ellipsoid: (a, b, c) => { const s = W.SmApiCreateSphere([0, 0, 0], 1); W.SmApiScale(s, [a, b, c]); return new Body(s); },

  vertex: (p) => new SVertex(p),
  line: (a, b) => new CEdge(W.SmApiCreateLineSegment(a, b)),
  circle: (r, c, n) => { const x = W.SmApiCreateCircle_Circle([0, 0, 0], r); W.SmApiTransform(x, placement({ origin: c, xDir: perp(nrm(n)), normal: n })); return new CEdge(x); },
  arc: (a, m, b) => {
    // in the plane of the three points
    const z = nrm(cross(sub(m, a), sub(b, a))), x = perp(z), y = cross(z, x);
    const loc = (p: V3): V2 => [dot(sub(p, a), x), dot(sub(p, a), y)];
    const c = arc2(loc(a), loc(m), loc(b));
    W.SmApiTransform(c, { origin: a, xAxis: x, yAxis: y });
    return new CEdge(c);
  },
  bezier: (pts) => new CEdge(bezierCurve(pts)),
  helix: (pitch, h, r, center, dir, left) => {
    const c = W.SmApiCreateHelix([0, 0, 0], h, r, r, h / pitch, left ? 0 : 1, 1e-4);
    W.SmApiTransform(c, placement({ origin: center, xDir: perp(nrm(dir)), normal: dir }));
    return new Compound([new CEdge(c)]);
  },
  wire: (edges) => new SWire(edges.flatMap((e) => (e instanceof SWire ? e.items : [e as Edge]))),

  polygon: (pts) => planarFaces(polyCurves(pts))[0],
  planarFace: (outer, holes = []) => planarFaces([outer, ...holes].flatMap((w) => curvesOf(w.edges)))[0],
  solidFromFaces: (faces) => sewn(faces.map((f) => (f as BFace).sheet())),
  polyhedron: (polys) => sewn(polys.map((p) => W.SmApiCreatePlanarFaces(polyCurves(p)))),
  meshSolid(V, F) {
    // SMLib has no mesh-to-Brep conversion: one flat face per triangle, sewn — fine for a few thousand, hopeless (and
    // memory-hungry) beyond, where it gives up and the caller falls back
    if (F.length / 3 > 4000) return null;
    try {
      const polys: V3[][] = [];
      for (let t = 0; t < F.length; t += 3) polys.push([0, 1, 2].map((k) => [V[3 * F[t + k]], V[3 * F[t + k] + 1], V[3 * F[t + k] + 2]] as V3));
      const s = wasmlib.polyhedron(polys, () => [0, 0, 1]);
      return s.kind === "solid" ? s : null;
    } catch { return null; }
  },
  compound: (shapes) => new Compound(shapes.flatMap((s) => (s instanceof Compound ? s.items : [s]))),

  pen: (start) => new SPen(start, start, []),
  circle2: (r) => Prof.of([W.SmApiCreateCircle_Circle([0, 0, 0], r)]),
  rect: (w, h) => Prof.of(W.SmApiCreateRectangle([0, 0, 0], w, h)),
  roundedRect: (w, h, r) => {
    if (r <= 0) return wasmlib.rect(w, h);
    const x = w / 2, y = h / 2, k = r * (1 - Math.SQRT1_2);
    return new SPen([-x + r, -y], [-x + r, -y], []).lineTo([x - r, -y]).arcTo([x, -y + r], [x - k, -y + k]).lineTo([x, y - r])
      .arcTo([x - r, y], [x - k, y - k]).lineTo([-x + r, y]).arcTo([-x, y - r], [-x + k, y - k]).lineTo([-x, -y + r])
      .arcTo([-x + r, -y], [-x + k, -y + k]).close();
  },
  regularPolygon: (r, n) => Prof.of(W.SmApiCreateRegularPolygon([0, 0, 0], n, r)),
  ellipse2: (rx, ry) => Prof.of([W.SmApiCreateEllipse([0, 0, 0], rx, ry)]),
  interpolated: (pts) => {
    // a closed curve through the points (the last one may already repeat the first)
    const q = pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-9 ? pts.slice(0, -1) : pts;
    return Prof.of([W.SmApiCreateCurveInterpPoints([...q, q[0]].map(p3), 1)]);
  },

  loft(wires, o) {
    // the sections matched up first (./loft.ts): SMLib skins each from wherever its loop starts, so a rectangle to a
    // circle came out twisted (v0.17.4 and before)
    const cs = wires.map((w) => curvesOf(w.edges));
    const made: number[] = [];
    try {
      const pieces = matchSections(cs.map(chained));
      const sections = pieces ? pieces.map((p) => {
        const s = sectionCurve(p), c = W.SmApiCreateCanonicalCurve(s.pts, s.knots, s.mults, s.weights, 3, 6);
        made.push(c);
        return [c];
      }) : cs;
      return new Body(W.SmApiCreateSkinPrimitive(sections.map((c) => c.length), sections.flat(), o.ruled ? 1 : 3, 1).rpResult);
    } finally { for (const c of [...cs.flat(), ...made]) W.destroy(c); }
  },
  sweep(profile, spine) {
    // WASMLib's path sweep, the profile kept where it lies: along a line a prism, round an arc a revolve, along other
    // curves SMLib's sweep surface; smooth joins carried on and corners mitred, as OpenCascade's "right corner" pipe.
    // (SMLib's curve sweep on its own moves the profile's first point onto the path.)
    const prof = curvesOf(profile.edges), path = curvesOf(spine.edges);
    try { return new Body(W.sweepPath(prof, path, 1e-5, 0.5)); }
    finally { for (const c of [...prof, ...path]) W.destroy(c); }
  },
  prism: (edge, v) => { const c = (edge as EdgeBase).curve(); try { return new Body(W.SmApiCreateLinearSweep([c], nrm(v), len(v), 0)); } finally { W.destroy(c); } },
  booleanMany(kind, base, tools) {
    try { return boolean(kind === "cut" ? "cut" : "union", parts(base), tools.flatMap(parts)); } catch { return null; }
  },
  section(a, b) {
    const A = a instanceof BFace ? [new Body(a.sheet())] : parts(a);
    const curves: number[] = [];
    for (const x of A) for (const y of parts(b)) curves.push(...W.SmApiIntersectBreps(x.p, y.p).rCurves3d);
    return curves.length ? compound(curves.map((c) => new CEdge(c))) : null;
  },
  imprint(shape, edges) {
    // SMLib has no imprint, but it can split a lone face along a curve projected onto it: so each line's face is
    // taken out, split, and sewn back in with the rest
    try {
      const ps = parts(shape);
      if (ps.length !== 1) return null;
      let body = W.SmApiBrepCopy(ps[0].p);
      const lines = edges instanceof Compound ? edges.edges : (edges as Shape).edges ?? [edges as unknown as Edge];
      for (const e of lines) {
        const m = (e as EdgeBase).pointAt(0.5);
        let face = 0, best = Infinity;
        for (const f of W.brepFaces(body)) { const d = W.SmApiFaceClosestPoint(f, m).rdDistance; if (d < best) { best = d; face = f; } }
        if (!face || best > 1e-4) { W.destroy(body); return null; }
        const n = W.faceNormal(face, m).normal, crv = (e as EdgeBase).curve();
        const rest = W.brepFaces(body).filter((f) => f !== face);
        let piece = W.keepFaces(body, [face], false), split = 0;
        try { split = W.SmApiTrimProjectParallel(piece, crv, scl(n, -1), m, 2); piece = 0; }
        finally { W.destroy(crv); if (piece) W.destroy(piece); }
        const others = W.keepFaces(body, rest, false);
        W.destroy(body);
        body = W.combineSheets([others, split]);
        W.destroy(others); W.destroy(split);
        W.SmApiStitchIntoSolid(body);
      }
      const out = new Body(body);
      return out.kind === "solid" ? out : (out.delete(), null);
    } catch { return null; }
  },
  unify: (shape) => shape,
  offsetSolid(shape, d, mode: OffsetMode) {
    try { return new Body(W.SmApiOffsetBrepFull(one(new Compound([shape])).p, d, mode === "intersection" ? 1 : 0, 1)); } catch { return null; }
  },
  draft(shape, faces, dir, angle, neutral) {
    // SMLib has no face draft, but it can extrude a profile with tapered sides: so a prism with all its side faces
    // drafted about one of its caps (a draft feature on a block, a support's slope) is rebuilt that way. Anything else
    // isn't supported (null).
    try {
      const ps = parts(shape);
      if (ps.length !== 1) return { shape: null };
      const d = nrm(dir), all = ps[0].faces as BFace[], caps: BFace[] = [], sides: BFace[] = [];
      for (const f of all) {
        const k = dot(f.normalAt(), d);
        if (f.info.kind === "plane" && Math.abs(Math.abs(k) - 1) < 1e-9) caps.push(f);
        else if (Math.abs(k) < 1e-9 && Math.abs(dot(f.normalAt(f.pointOnSurface(0.25, 0.75)), d)) < 1e-9) sides.push(f);
        else return { shape: null };
      }
      const chosen = new Set(faces.map((f) => (f as BFace).fp));
      if (caps.length !== 2 || sides.length !== chosen.size || !sides.every((f) => chosen.has(f.fp))) return { shape: null };
      // the neutral plane at one of the caps (within a loose box's slack)
      const level = (f: BFace) => dot(f.center, d), n0 = dot(neutral, d), tall = Math.abs(level(caps[0]) - level(caps[1]));
      const base = caps.find((f) => Math.abs(level(f) - n0) < Math.max(1e-4, 1e-3 * tall));
      if (!base) return { shape: null };
      const h = level(caps[0] === base ? caps[1] : caps[0]) - level(base), up = h > 0 ? d : scl(d, -1);
      // the base cap's loops, laid in XY with the prism above them
      const P = placement({ origin: base.center, xDir: perp(up), normal: up });
      const z = cross(P.xAxis, P.yAxis), o = P.origin;
      const toLocal = { origin: [-dot(P.xAxis, o), -dot(P.yAxis, o), -dot(z, o)] as V3, xAxis: [P.xAxis[0], P.yAxis[0], z[0]] as V3, yAxis: [P.xAxis[1], P.yAxis[1], z[1]] as V3 };
      const cs = base.wires.flatMap((w) => curvesOf(w.edges));
      let r = 0;
      try {
        for (const c of cs) W.SmApiTransform(c, toLocal);
        // OpenCascade's angle leans the walls in towards +dir; the taper narrows along the extrusion
        r = W.SmApiCreateTaperExtrude(cs, Math.abs(h), up === d ? angle : -angle, 3, 0);
      } finally { for (const c of cs) W.destroy(c); }
      // the loops' winding picks the side it grows to: turn it over if it went below
      const bb = W.SmApiBrepBoundingBox(r, 0);
      if (bb.rMin[2] + bb.rMax[2] < 0) W.mirror(r, [0, 0, 1], [0, 0, 0]);
      W.SmApiTransform(r, P);
      return { shape: new Body(r) };
    } catch { return { shape: null }; }
  },
  distance(a, b) {
    if (Array.isArray(a) && Array.isArray(b)) return len(sub(a, b));
    if (Array.isArray(a)) return nearestOn(b as Topo, a).d;
    if (Array.isArray(b)) return nearestOn(a, b).d;
    if (a instanceof SVertex) return nearestOn(b as Topo, a.point).d;
    if (b instanceof SVertex) return nearestOn(a, (b as SVertex).point).d;
    if (a instanceof Body && b instanceof Body) return W.SmApiBrepDistance(a.p, b.p);
    return closestPts(a, b as Topo).d;
  },
  closest(a, b) { try { return closestPts(a, b); } catch { return null; } },
  segmentHits(shape, a, b) {
    const out: V3[] = [];
    const hits = (p: Body, a: V3, b: V3): V3[] => {
      const l = W.SmApiCreateLineSegment(a, b);
      try { return W.SmApiIntersectCurveBrep(l, p.p).rPoints; } finally { W.destroy(l); }
    };
    for (const p of parts(shape)) {
      try { out.push(...hits(p, a, b)); continue; } catch { /* the segment grazes an edge: nudge it */ }
      const d = nrm(sub(b, a)), side = scl(perp(d), 1e-6 * Math.max(1, len(sub(b, a))));
      try { out.push(...hits(p, add(a, side), add(b, side))); continue; } catch { /* face by face, then */ }
      const l = W.SmApiCreateLineSegment(a, b);
      try { for (const f of W.brepFaces(p.p)) { try { out.push(...W.SmApiIntersectCurveFace(l, f).rPoints); } catch { /* */ } } } finally { W.destroy(l); }
    }
    return out.sort((x, y) => len(sub(x, a)) - len(sub(y, a)));
  },

  // STEP: read here (./step.ts), each solid's faces made and stitched by WASMLib
  async importStep(bytes, opts) {
    return fromStep(new TextDecoder().decode(bytes), opts?.tol);
  },
  // WASMLib's own STEP writer (SMLib has none)
  exportStep: (items: StepItem[]) => new Blob([stepText(items.flatMap((i) => parts(i.shape).map((p) => ({ brep: p.p, name: i.name, color: rgb(i.color) }))), items[0]?.name ?? "part")]),
  // OpenCascade's own BRep files (bodies rebuilt from meshes before v0.17, which the app turns into STEP as a project
  // opens): written out as STEP here and read as that
  readBrep(bytes) {
    return fromStep(brepToStep(bytes));
  },
  importStl(bytes) {
    const { V, F } = readStl(bytes);
    const s = wasmlib.meshSolid(V, F);
    if (!s) throw new Error("The STL isn't a closed solid");
    return s;
  },
  deserialize: (text) => {
    if (text === "E") return emptyBody();
    if (text.startsWith("[")) return compound((JSON.parse(text) as string[]).map((t) => wasmlib.deserialize(t)));
    return new Body(W.readBrep(unb64(text), false));
  },
};

// ---------------------------------------------------------------- shapes from elsewhere
/** each solid in a STEP text, built here: its faces made from their surfaces and edges and stitched together (and
 *  their planes, cylinders, cones, spheres and tori found again) */
function fromStep(text: string, tol?: number): Shape {
  const solids = stepSolids(text);
  const bodies: Topo[] = [];
  try {
    for (const { faces, solid, voids } of solids) {
      let body: Shape = madeFromStep(faces, solid, tol);
      // a hollow inside: its shell made a solid of its own and taken away
      for (const v of voids) body = body.cut(madeFromStep(v, true, tol));
      bodies.push(...parts(body));
    }
  } catch (e) { for (const b of bodies) (b as Body).delete?.(); throw e; }
  if (!bodies.length) throw new Error("STEP: nothing in the file to build");
  return compound(bodies);
}
/**
 * One solid's (or shell's) faces from a STEP file, made and stitched. Edges a little apart — a file written by a
 * program that works to a looser tolerance — are stitched again further apart (up to a hundredth of a millimetre),
 * and a small hole left in the shell where a face is missing is filled with a flat face when its edge is flat.
 */
function madeFromStep(faces: FaceSpec[], solid: boolean, hint?: number): Body {
  let last = "";
  // (a solid DadCAD rebuilt from a mesh: at the tolerance it was stitched to, then ten times it — and no patching: its
  // faces either close round it or it's no solid)
  const tols = hint && hint > 0 ? [Math.max(hint, 1e-6), 10 * Math.max(hint, 1e-6)] : [1e-6, 1e-4, 1e-3, 1e-2];
  for (const tol of tols) {
    const r = W.brepFromFaces(faces, tol, null);
    if (r.failed.length) { W.destroy(r.brep); throw new Error(`STEP: ${r.failed.length} of ${faces.length} faces couldn't be made`); }
    if (!solid || r.solid) return analytic(r.brep);
    if (tol === 1e-2 && !hint) {
      const patches = holePatches(r.brep);
      W.destroy(r.brep);
      if (patches.length) {
        const r2 = W.brepFromFaces([...faces, ...patches], tol, null);
        if (r2.solid && !r2.failed.length) return analytic(r2.brep);
        W.destroy(r2.brep);
      }
      last = patches.length ? ` (${patches.length} small hole${patches.length > 1 ? "s" : ""} filled, still not closed)` : "";
    } else W.destroy(r.brep);
  }
  throw new Error(`STEP: a solid's faces didn't close round it${last}`);
}
/** planes, cylinders, cones, spheres and tori found again in the NURBS (what DadCAD's tools look for) */
function analytic(b: number): Body {
  try { const a = W.withAnalytics(b); W.destroy(b); b = a; } catch { /* keep the B-splines */ }
  return new Body(b);
}
/**
 * Flat faces for the holes in a stitched shell that a missing face left: the edges with a face on one side only,
 * joined end to end into loops, each loop that's flat and small (beside the part) filled with a face on its plane
 */
function holePatches(b: number): FaceSpec[] {
  // (a seam has one face too, on both its sides: it's in that face's boundary twice)
  const free = W.brepEdges(b).filter((e) => { const fs = W.edgeFaces(e); return fs.length === 1 && W.SmApiFaceGetBoundaryLoops(fs[0]).rEdges.filter((x: number) => x === e).length === 1; });
  if (!free.length || free.length > 200) return [];
  const [lo, hi] = W.brepBox(b), size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const tol = Math.max(1e-2, 1e-5 * size);
  // each free edge as points along it, then as a curve
  const runs = free.map((e) => { const s = W.edgeSample(e, Array.from({ length: 17 }, (_, i) => i / 16), false); const pts: V3[] = []; for (let i = 0; i < s.length; i += 3) pts.push([s[i], s[i + 1], s[i + 2]]); return pts; });
  const used = new Set<number>(), out: FaceSpec[] = [];
  for (let i = 0; i < runs.length; i++) {
    if (used.has(i)) continue;
    used.add(i);
    const loop: V3[][] = [runs[i]];
    const start = runs[i][0];
    let end = runs[i][runs[i].length - 1];
    for (let guard = 0; len(sub(end, start)) > tol && guard < runs.length; guard++) {
      const k = runs.findIndex((r, j) => !used.has(j) && (len(sub(r[0], end)) <= tol || len(sub(r[r.length - 1], end)) <= tol));
      if (k < 0) break;
      used.add(k);
      const r = len(sub(runs[k][0], end)) <= tol ? runs[k] : [...runs[k]].reverse();
      loop.push(r); end = r[r.length - 1];
    }
    if (len(sub(end, start)) > tol) continue;
    const pts = loop.flat();
    // its plane (Newell's), and how flat it is
    let n: V3 = [0, 0, 0], c: V3 = [0, 0, 0];
    for (let k = 0; k < pts.length; k++) { const a = pts[k], q = pts[(k + 1) % pts.length]; n = add(n, [(a[1] - q[1]) * (a[2] + q[2]), (a[2] - q[2]) * (a[0] + q[0]), (a[0] - q[0]) * (a[1] + q[1])]); c = add(c, scl(a, 1 / pts.length)); }
    if (len(n) < 1e-12) continue;
    n = nrm(n);
    if (pts.some((q) => Math.abs(dot(sub(q, c), n)) > tol)) continue;
    let reach = 0; for (const q of pts) reach = Math.max(reach, len(sub(q, c)));
    if (reach > 0.1 * size) continue;
    const f = frameOf(c, n, sub(pts[0], c));
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const q of pts) { const d = sub(q, c), u = dot(d, f.x), v = dot(d, f.y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    [u0, u1] = room(u0, u1); [v0, v1] = room(v0, v1);
    const curves: Curve[] = loop.map((r) => {
      const a = r[0], z = r[r.length - 1];
      const straight = r.every((q) => len(sub(sub(q, a), scl(nrm(sub(z, a)), dot(sub(q, a), nrm(sub(z, a)))))) < 1e-9);
      return straight && len(sub(z, a)) > 1e-12 ? lineCurve(a, z) : interpolate(r);
    });
    out.push({ surface: planeSurface(f, u0, u1, v0, v1), reversed: false, loops: [{ curves, senses: curves.map(() => 1) }] });
  }
  return out;
}
/**
 * Faces given as NURBS (see ../nurbs.ts), made and stitched by WASMLib into one body — mesh import's rebuilt solids
 * (mesh2solid/brep.ts). `tol`: how far apart edges may be and still be stitched. `areasOf`: the faces whose areas to
 * work out as they're made (indexes into `faces`; NaN for the rest). `analytic`: planes, cylinders, cones, balls and
 * tori found again in the NURBS (what DadCAD's tools look for). The body is a solid when `solid`, else the sheet
 * the faces made.
 */
export function facesToBody(faces: FaceSpec[], tol: number, areasOf: number[] = [], analytic = true): { body: Shape; solid: boolean; failed: number[]; areas: number[] } {
  const r = W.brepFromFaces(faces, tol, areasOf.length ? { areas: areasOf } : null);
  let b = r.brep;
  if (analytic && r.solid) { try { const a = W.withAnalytics(b); W.destroy(b); b = a; } catch { /* keep the B-splines */ } }
  return { body: new Body(b), solid: r.solid, failed: r.failed, areas: r.areas ?? [] };
}
/** a shape as STEP (WASMLib's writer), at once */
export function stepBytes(shape: Shape, name = "part"): Uint8Array {
  return new TextEncoder().encode(stepText(parts(shape).map((p) => ({ brep: p.p, name, color: null })), name));
}
/** what WASMLib's STEP writer writes as it is: anything else (a turned surface — SMLib's torus from a mesh — an offset
 *  curve) makes it turn the whole body to B-splines first */
const STEP_FACES = new Set(["plane", "cylinder", "cone", "sphere", "torus", "bspline"]);
const STEP_EDGES = new Set(["line", "circle", "ellipse", "bspline"]);
/**
 * WASMLib's STEP writer, with a body it would turn to B-splines itself (a face or edge it can't write as it is) turned
 * here first — the same text. Left to the writer, the import of the Autodesk FDM test part (908 faces, six of them turned
 * surfaces) never finished in WebAssembly, though each step of it takes half a second called from here, and natively
 * it all does (v0.26.2; the cause isn't found: see ROADMAP's kernel list). Bodies it writes as they are go straight to it.
 */
function stepText(items: { brep: number; name: string; color: [number, number, number] | null }[], product: string): string {
  const temps: number[] = [];
  try {
    const ready = items.map((it) => {
      const asIs = (W.brepFaces(it.brep as any) as any[]).every((f) => STEP_FACES.has((W as any).faceInfo(f).kind))
        && (W.brepEdges(it.brep as any) as any[]).every((e) => STEP_EDGES.has(W.edgeInfo(e).kind));
      if (asIs) return it;
      const api = W as any, c = api.SmApiBrepCopy(it.brep);
      temps.push(c);
      api.SmApiTurnToNurbs(c);
      return { ...it, brep: c };
    });
    return W.stepWrite(ready as any, product);
  } finally { for (const c of temps) W.destroy(c as any); }
}

/** load WASMLib (once) and hand back the backend */
export async function loadWasmlib(wasmUrl?: string): Promise<GeomKernel> {
  if (!W) { W = await createWASMLib(wasmUrl ? { locateFile: () => wasmUrl } : undefined); W.init(); }
  return wasmlib;
}
/** the WASMLib module behind the backend (for profiling) */
export function wasmlibModule(): WASMLib { return W;
}
