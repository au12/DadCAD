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
// - No face draft and no two-distance chamfer: made here (a draft wall by wall in ../../taper.ts, a chamfer as a solid of its
//   own, cut off or put in: chamferTool). Its own bevel is sized by a ball, right only between faces that run straight on from
//   the edge; beside any other one the bevel is made here as well.
// - Its curve sweep takes one curve and moves the profile onto it: sweeps go through WASMLib's sweepPath.
import { readSTL } from "../../../mesh2solid/mesh";
import createWASMLib, { type EdgeInfo, type FaceInfo, type WASMLib } from "wasmlib";
import { stepSolids, type FaceSpec } from "./step";
import { matchSections, reversed, sectionCurve, type Seg } from "./loft";
import { brepToStep } from "../../../io/brep";
import { type Curve, frameOf, interpolate, lineCurve, planeSurface, room } from "../nurbs";
import { seamed } from "../seams";
import type {
  Box3, ChamferSize, Closest, Continuity, Edge, EdgeMesh, EdgeType, Face, FaceType, FilletSize, Frame, GeomKernel,
  MeshOptions, OffsetMode, Pen, Profile, Shape, ShapeKind, StepItem, Surface, Topo, TriMesh, UVBounds, V2, V3, Vertex, Wire,
} from "../api";
import { isPatient, worked } from "../patience";
import { type Op, combine, hasManifold, useManifold, withoutNeedles } from "./facets";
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
 * Relative accuracy asked of SMLib's integrals. It's a bound: WASMLib works them out by Gauss's rule, and they land at
 * eight figures and more (v0.28; they were stepped along with this as the target before, and came out 0.6% off on a
 * D-shaped slab).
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

// ---------------------------------------------------------------- if the kernel itself falls over
// A WebAssembly trap (a call through a bad pointer, memory read where there's none), a stack run out or no memory left
// stops SMLib in the middle of what it was doing. Nothing is put back, so what's in its memory can't be trusted from
// then on, and a part built on it could be wrong without a word — or stop somewhere else entirely, much later (a freed
// corner in one boolean once stopped an import twenty files on). So the first one is remembered and everything after it
// is refused, here, however many try-this-then-that's it happens inside of; whoever runs the kernel looks (`fell`) and
// starts it afresh (`restartWasmlib`): the engine's worker builds the part again, an import begins again in a new one.
/** what stopped the kernel, or null */
let fell: string | null = null;
/** how many times it's been started: a handle from before the last start is no use */
let started = 0;
/** the kernel stopped inside a call (now or earlier) */
export class KernelFell extends Error {}
export const kernelFell = () => fell;
const isTrap = (e: any) => (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError) || ((e instanceof RangeError || e?.name === "InternalError") && /call stack|recursion/i.test(e.message)) || /bad_alloc|out of memory/i.test(String(e?.message ?? ""));
/** the module's calls, each watched for the kernel stopping inside it */
function watched(M: WASMLib): WASMLib {
  const out = Object.create(M) as any;
  for (const k of Object.keys(M)) {
    const f = (M as any)[k];
    // (its own calls only, not what Emscripten puts beside them)
    if (typeof f !== "function" || !/^(SmApi|[a-z][A-Za-z]+$)/.test(k) || /^(ready|print|printErr|locateFile|inspect)$/.test(k)) continue;
    out[k] = (...a: unknown[]) => {
      if (fell) throw new KernelFell(fell);
      try { return f(...a); }
      catch (e: any) { if (!isTrap(e)) throw e; fell = `${k}: ${e.message}`; console.error("the kernel stopped inside", fell, e); throw new KernelFell(fell); }
    };
  }
  return out;
}

// ---------------------------------------------------------------- lifetimes
/** one kernel object (a Brep or a free curve) and how many handles hold it */
class Held {
  refs = 1;
  /** the kernel it's in: one started since has no such object */
  private in = started;
  /** (0 once it's been freed, or taken over by a transform) */
  constructor(public at: number) {}
  /** the object, for the kernel to work on */
  get p(): number {
    if (this.at && this.in !== started) throw new Error("WASMLib backend: this shape was in a kernel that has been started again since");
    return this.at;
  }
  release() { if (--this.refs <= 0 && this.at) { if (this.in === started && !fell) W.destroy(this.at); this.at = 0; } }
}
const reaper = new FinalizationRegistry<Held>((h) => h.release());
/**
 * The handles made since `track`, if anyone asked. The registry frees a Brep once its last handle has been collected,
 * but the collector goes by how full JavaScript is, and a handle is a few bytes in front of megabytes in the kernel:
 * left to it, a knurled knob resized sixty times took the kernel past 1 GB, where a phone ends the page. The engine's
 * worker says after each request what it still wants (`tidy`), and the rest is freed there and then.
 */
let alive: Base[] | null = null;
/**
 * SMLib keeps what it works out about a surface or a curve (divided into a tree of boxes, for the next time it's crossed or
 * dropped onto) for as long as the shape lives: 136 MB for one long thread's flank, in every step's part that has it. A part
 * is copied before anything is done with it, and the copy starts without, so what a result has in there is of no use to the
 * next step: past `over` bytes a surface it goes, and is worked out again if that very part is asked about.
 */
const lean = <T extends Topo | null>(r: T, over = 1e6): T => { if (r instanceof Body && !r.isNull) W.dropCaches(r.p, over); else if (r instanceof Compound) for (const x of parts(r)) lean(x, over); return r; };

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
  /** a mesh kept as a mesh, or something made with one: cut and joined as triangles (./facets.ts) */
  facets = false;
  private topo?: { faces: number[]; edges: number[]; vertices: number[] };
  private faceW?: BFace[];
  private edgeW?: BEdge[];
  private census?: { solids: number; voids: number };
  constructor(p: number) {
    super();
    this.held = new Held(p);
    reaper.register(this, this.held, this);
    alive?.push(this);
  }
  /** another handle on the same Brep */
  private static sharing(h: Held): Body {
    const b = Object.create(Body.prototype) as Body;
    (b as any).held = h;
    b.facets = false;
    h.refs++;
    reaper.register(b, h, b);
    alive?.push(b);
    return b;
  }
  get p(): number {
    const p = this.held?.p;
    if (!p) throw new Error("WASMLib backend: this shape was used up by a transform, or deleted");
    return p;
  }
  get isEmpty() { return !this.held?.at; }
  get hashCode() { return this.held?.at ?? 0; }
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

  private weighs?: number;
  /** what going over it once costs, in ordinary faces: a tapped hole is one face with the work of thousands in it */
  get heft(): number { return this.isEmpty ? 0 : (this.weighs ??= this.topology().faces.length + W.netPoints(this.p) / 5); }

  // ---- transforms: in place when this is the only handle (the interface lets a transform use its shape up)
  /** the Brep, ours to change: taken from this handle when nothing else holds it, else a copy */
  private take(): number {
    const h = this.held!;
    if (!h?.p) throw new Error("WASMLib backend: this shape was used up by a transform, or deleted");
    if (h.refs === 1) { const p = h.p; reaper.unregister(this); h.at = 0; this.held = null; return p; }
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
    return b.like(this) as this;
  }
  /** this one, a mesh kept as a mesh if any of those is */
  like(...from: Body[]): this { if (from.some((x) => x.facets)) this.facets = true; return this; }
  clone(): this { return this.isEmpty ? this : Body.sharing(this.held!).like(this) as this; }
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
    // one Brep per solid; SMLib keeps several solids in one Brep, each with its outer skin and those of the voids in it
    // (a void's skin isn't a piece of its own: until v0.28 a part in two pieces with a sealed pocket came apart in
    // three, the pocket filled in)
    return W.brepSolidFaces(this.p).map((fs) => {
      const p = W.keepFaces(this.p, fs, true);
      if (!W.SmApiBrepMaterialCensus(p).rlSolidCount) W.SmApiStitchIntoSolid(p);
      W.settleRegions(p, false);
      return new Body(p).like(this);
    });
  }
  shells(): Shape[] {
    if (this.isEmpty) return [];
    const groups = W.brepShellFaces(this.p);
    return groups.length === 1 ? [this] : groups.map((fs) => new Body(W.keepFaces(this.p, fs, true)).like(this));
  }
  sheet(faces: Face[]): Shape { return new Body(W.keepFaces(this.p, faces.map((f) => (f as BFace).fp), false)); }
  contains(p: V3): boolean | null { const no = (want: number) => W.witnessWrong(this.p, [...p, want]) > 0, i = no(1), o = no(-1); return i === o ? null : o; }
  // (a body never changes, so its integrals are worked out once)
  private vol?: number;
  private ar?: number;
  private com?: V3;
  volume(): number {
    if (this.vol != null) return this.vol;
    if (this.isEmpty || !this.faces.length) return 0;
    if (this.facets) { const m = W.flatMesh(this.p); if (m) return (this.vol = volumeOf(m)); }
    try { return (this.vol = W.SmApiBrepComputeVolume(this.p, VOL_ACC)); } catch { return 0; }
  }
  area(): number { return this.isEmpty ? 0 : (this.ar ??= W.SmApiBrepComputeArea(this.p, ACC)); }
  centerOfMass(): V3 {
    if (this.isEmpty) return [0, 0, 0];
    if (this.com) return this.com;
    // (all three come of one pass over the faces)
    try { const m = W.SmApiBrepComputeMassProperties(this.p, VOL_ACC, 1, [0, 0, 0]) as any; this.vol ??= m.rdVolume; this.ar ??= m.rdArea; return (this.com = m.rCentroid as V3); }
    catch { const b = this.bbox(); return scl(add(b[0], b[1]), 0.5); }
  }
  isValid(): boolean { if (this.isEmpty) return false; try { return this.materials().solids === 0 || this.closed(); } catch { return false; } }
  /**
   * No gaps in the surface (touching itself along a line, where a hole just reaches a wall's far side, isn't one), and
   * every face's outline joins up: SMLib's own check passes a fillet that lost a face's third side.
   */
  private closed(): boolean {
    const f = W.brepFaults(this.p); if (f.open.length || f.wire.length || f.broken.length || f.inside.length) return false;
    return f.touching.length > 0 || !!W.SmApiBrepIsManifoldSolid(this.p);
  }
  touching(): Edge[] {
    if (this.isEmpty) return [];
    try { return W.SmApiBrepIsManifoldSolid(this.p) ? [] : W.brepFaults(this.p).touching.map((e) => this.edgeOf(e)); } catch { return []; }
  }
  /** a closed solid region, manifold (its topology says so: no integration over its faces) */
  hasMaterial(): boolean {
    if (this.vol != null) return this.vol > 0;
    if (this.isEmpty || !this.faces.length) return false;
    try { return this.materials().solids > 0 && this.closed(); } catch { return false; }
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
    worked(this.heft);
    const brep = fixed.length ? rounded(this.p, fixed, radii, FSG.circular) : W.SmApiBrepCopy(this.p);
    try {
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
  /** `ownWay`: every one of them as a solid of its own, cut off or put in */
  chamfer(edges: Edge[], size: ChamferSize, ownWay = false): Shape {
    // SMLib's chamfer is a fillet with a straight cross-section, sized as a rolling ball: its setback on each face is
    // r / tan(α/2) for faces that run straight on from the edge and meet at α, so r = d · tan(α/2) gives OpenCascade's
    // equal-distance chamfer d (outside edges and inside corners alike). Where a face curves away from the edge, or the
    // angle changes along it, the ball touches somewhere else (a 1 mm bevel round a hole across a rod came out up to
    // 2.8 mm wide until v0.28), and SMLib has no two-distance chamfer: each such edge's chamfer is built as a solid and cut
    // off (an outside edge) or added on (an inside corner) — see chamferTool.
    const keep: Edge[] = [], radii: number[] = [], own: { e: BEdge; d: ChamferEach }[] = [];
    type ChamferEach = number | { distances: [number, number]; face: Face };
    const rs = edges.filter(roundable), chained = withTangentChains(this, rs, rs.map((e) => (typeof size === "number" ? size : size(e))));
    let near: Beside | null = null; const beside = (): Beside => (near ??= besideOf(this, chained.edges.filter((_, k) => chained.sizes[k] != null) as BEdge[]));
    // (a run of edges that carry on into one another is done one way or the other, all of it)
    const odd = new Set<Edge>(chained.edges.filter((e, k) => typeof chained.sizes[k] === "number" && (ownWay || !evenBevel(e as BEdge, chained.sizes[k] as number))));
    // (and so are two that meet beside a corner that stands out between them: the corners of a window)
    for (const todo = [...odd] as BEdge[]; todo.length;) { const e = todo.pop()!; for (const j of [0, 1]) for (const o of [runsInto(e, j, beside()), ...meetsRound(e, j, beside()).map((m) => m.o)]) if (o && !odd.has(o) && chained.edges.some((x, k) => x === o && typeof chained.sizes[k] === "number")) { odd.add(o); todo.push(o); } }
    for (const [k, e] of chained.edges.entries()) {
      const d = chained.sizes[k];
      if (d == null) continue;
      if (typeof d !== "number" || odd.has(e)) own.push({ e: e as BEdge, d }); else { keep.push(e); radii.push(d * Math.tan(interiorAngle(e as BEdge) / 2)); }
    }
    const tools: { p: number; add: boolean }[] = [], drop = () => { for (const t of tools) W.destroy(t.p); }, made1 = new Map<number, { x: BevelPlan; clear: number; ends: [EdgeEnd, EdgeEnd]; add: boolean; long: number | null }>();
    try {
      while (own.length) {
        const run = [own.pop()!]; for (const m of run) for (const j of [0, 1]) { const o = runsInto(m.e, j, beside()), k = o ? own.findIndex((x) => x.e.ep === o.ep) : -1; if (k >= 0) run.push(...own.splice(k, 1)); }
        const pieces = (b: Beside | null): BevelPiece[] | null => {
          const plans = run.map(({ e, d }) => (typeof d === "number" ? chamferTool(e, [d, d], null, b) : chamferTool(e, d.distances, d.face as BFace, b))), clear = Math.max(...plans.map((x) => x.clear)), out: BevelPiece[] = [];
          const ends = plans.map((x) => x.ends(clear)); if (!ends.every((x) => !!x)) return null;
          if (b) for (const [i, x] of plans.entries()) if (x.straight) for (const j of [0, 1]) { const E = ends[i]![j]; if (!E.stops.length || !E.stops.every(({ f }) => f.info.kind === "plane" || ROUND.has(f.info.kind)) || !meetsRound(x.e, j, b).length) continue; E.meets = true; E.on = Math.max(E.on, 6 * x.size); E.trims = [...E.trims, ...E.stops.filter((y) => !E.trims.some((z) => z.f.fp === y.f.fp))]; }
          // (a run that ends just past the next corner of it: what's taken off there is taken off this side of the corner too)
          const by = (i: number) => { const near = plans[i].e.samples([0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1]); return ends.flatMap((x, k) => (k === i ? [] : x!.filter((E) => (E.trims.length || E.sides.length) && near.some((q) => len(sub(q, E.v)) < 2.5 * plans[i].size)))); };
          try { for (const [i, x] of plans.entries()) { out.push(x.make(clear, ends[i]!, by(i))); made1.set(x.e.ep, { x, clear, ends: ends[i]!, add: out[i].add, long: out[i].long }); } return out; } catch (err) { for (const w of out.flatMap((y) => y.tools)) W.destroy(w); throw err; }
        };
        let made = pieces(beside());
        // (an end that isn't one it can be trimmed to: as near as a ball's bevel comes, or ending square)
        if (!made && run.every((m) => typeof m.d === "number")) { for (const m of run) { const ball = ballFor(m.e, m.d as number); if (ball == null) throw new Error("No bevel that size ends where this edge does"); keep.push(m.e); radii.push(ball); } continue; }
        made ??= pieces(null)!;
        // sewn into one: cut off or added on one after another, each had an end face just where the last one's was
        for (const add of [false, true]) { const l = made.filter((x) => x.add === add), all = l.flatMap((x) => x.tools), one = all.length > 1 ? sewnPieces(all, l.flatMap((x) => x.joints)) : null; if (one) for (const w of all) W.destroy(w); tools.push(...(one ? [one] : all).map((w) => ({ p: w, add }))); }
      }
      // where two of them meet round a corner that stands out, what both would take (or put) beyond it
      for (const [ep, a] of made1) for (const j of [0, 1]) for (const { o, k } of meetsRound(a.x.e, j, beside())) {
        const b = made1.get(o.ep); if (!b || o.ep < ep || b.add !== a.add) continue; const past = (m: typeof a, i: number) => (m.long && m.ends[i].meets ? new Body(W.SmApiBrepCopy(m.long)) : m.x.beyond(m.clear, m.ends, i)), [p, q] = [past(a, j), past(b, k)];
        try { const c = p && q ? p.intersect(q) : null; if (c instanceof Body && c.hasMaterial()) tools.push({ p: W.SmApiBrepCopy(c.p), add: a.add }); c?.delete(); } finally { p?.delete(); q?.delete(); }
      }
    } catch (err) { drop(); throw err; } finally { for (const m of made1.values()) if (m.long) W.destroy(m.long); }
    if (!keep.length && !tools.length) return this;
    let body: number;
    if (keep.length) {
      worked(this.heft);
      try { body = rounded(this.p, keep, radii, FSG.linear); }
      catch (e) {
        drop(); const round = (x: Edge) => x.geomType !== "LINE" || W.edgeFaces((x as BEdge).ep).some((f: number) => this.faceOf(f).info.kind !== "plane");
        if (ownWay || !isPatient() || chained.edges.length > 12 || !keep.some(round)) throw e; return this.chamfer(edges, size, true);
      }
    } else body = W.SmApiBrepCopy(this.p);
    // one tool at a time (SMLib's list union drops pieces of tools that don't touch): now and then SMLib's boolean comes back
    // empty where pieces close a ring (two pipes' junction, in one order of the three pieces round it), and then it starts
    // again with the piece that failed first
    let b = new Body(body); if (!tools.length) return b;
    const from = b, pieces = [...tools.filter((t) => !t.add), ...tools.filter((t) => t.add)].map((t) => ({ t: new Body(t.p), op: t.add ? "union" as const : "cut" as const })), solid = (x: Shape): x is Body => x instanceof Body && x.hasMaterial();
    let order = pieces;
    try {
      for (let attempt = 0; attempt <= pieces.length; attempt++) {
        let failed = -1; b = from;
        for (const [i, { t, op }] of order.entries()) {
          let r: Shape | null = null; try { r = boolean(op, [b], [t]); } catch { /* not that way */ }
          if (!r || !solid(r)) { r?.delete(); failed = i; break; }
          if (b !== from) b.delete(); b = r;
        }
        if (failed < 0) { from.delete(); return b; }
        if (b !== from) b.delete(); order = [order[failed], ...order.filter((_, j) => j !== failed)];
      }
      throw new Error("Chamfer failed — the kernel couldn't combine its pieces");
    } catch (e) { from.delete(); throw e; }
    finally { for (const { t } of pieces) t.delete(); }
  }
  shell(open: Face[], th: number): Shape {
    return new Body(outside(W.SmApiShellBrepFull(this.p, -th, 1, 1, 1, open.map((f) => (f as BFace).fp))));
  }
  /** each side of a plane by `cut` of the body and a box filling that half of space (SmApiCut leaves the cut open) */
  private bySide(pl: Frame, cut: (half: Body) => Shape | null): { pos: Body | null; neg: Body | null; on: null } {
    const bb = this.bbox(), c = scl(add(bb[0], bb[1]), 0.5), n = nrm(pl.normal);
    const D = 2 * len(sub(bb[1], bb[0])) + len(sub(c, pl.origin)) + 1;
    const o = sub(c, scl(n, dot(sub(c, pl.origin), n)));  // the plane's point nearest the middle of the body
    const side = (m: V3): Body | null => {
      const box = W.SmApiCreateBox([-D, -D, 0], 2 * D, 2 * D, D);
      W.SmApiTransform(box, placement({ origin: o, xDir: perp(m), normal: m }));
      const half = new Body(box), r = cut(half);
      half.delete();
      return r instanceof Body && r.faces.length ? r : (r?.delete(), null);
    };
    return { pos: side(n), neg: side(scl(n, -1)), on: null };
  }
  /** as `split`, as it comes: nothing looked at */
  halved(pl: Frame) { return this.bySide(pl, (half) => { try { return plainBoolean("intersect", [this], [half]); } catch { return null; } }); }
  split(pl: Frame): { pos: Shape | null; neg: Shape | null; on: Shape | null } {
    if (!this.facets) {
      // (taken when both sides are sound and add up to the whole; asked for again the careful way when they don't)
      const r = this.halved(pl), sides = [r.pos, r.neg].filter((x) => x) as Body[];
      if (sides.length && sides.every((x) => x.isValid() && x.hasMaterial())) {
        const whole = this.volume(), sum = sides.reduce((v, x) => v + x.volume(), 0);
        if (Math.abs(sum - whole) <= 1e-6 * Math.abs(whole) + 1e-6 * this.area()) return r;
      }
      for (const x of sides) x.delete();
    }
    return this.bySide(pl, (half) => boolean("intersect", [this], [half]));
  }
  mesh(o: MeshOptions): TriMesh {
    if (this.isEmpty) return { vertices: [], normals: [], triangles: [], faceGroups: [] };
    // (flat faces with straight sides are drawn as exactly as they can be exported)
    if (this.facets && W.flatMesh(this.p)) return this.displayMesh(o);
    return this.triangles(o, (q) => W.mesh(this.p, { chordHeightTol: q.tolerance, curveAngleTolDeg: this.curveDeg(q), surfaceAngleTolDeg: q.angularTolerance * DEG }));
  }
  /** (a face that comes out folded, and can't be made afresh either, is asked for a little finer or coarser: which of its points fall together changes with that) */
  private triangles(o: MeshOptions, go: (o: MeshOptions) => { vertices: Float32Array; normals: Float32Array; triangles: Uint32Array; groups: Uint32Array; wrong?: Uint32Array }): TriMesh {
    let m = go(o), wrong = m.wrong?.length ?? 0; for (const k of [0.7, 0.45, 1.4, 2]) { if (!wrong) break; const q = go({ ...o, tolerance: o.tolerance * k, angularTolerance: Math.min(0.6, o.angularTolerance * k) }), w = q.wrong?.length ?? 0; if (w < wrong) { m = q; wrong = w; } }
    const faceGroups: { start: number; count: number }[] = []; for (let i = 0; i < m.groups.length; i += 2) faceGroups.push({ start: m.groups[i], count: m.groups[i + 1] });
    return { vertices: m.vertices, normals: m.normals, triangles: m.triangles, faceGroups, ...(wrong ? { wrong } : {}) };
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
    return this.triangles(o, (q) => W.displayMesh(this.p, { chordHeightTol: q.tolerance, curveAngleTolDeg: this.curveDeg(q), surfaceAngleTolDeg: q.angularTolerance * DEG },
      { tol: g.tolerance, angleDeg: Math.max(1, g.angularTolerance * DEG), maxPoints: 250_000, ...(o.sealed ? { sealed: true } : {}) }));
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
  /** as meshEdges, saying which are seams (an edge a face meets itself along: the line down a thread's flank; or two pieces of one smooth surface, where it starts) */
  displayEdges(o: MeshOptions): EdgeMesh {
    const m = this.meshEdges(o);
    if (this.isEmpty) return m;
    // a mesh kept as a mesh: only where it turns sharply, not round every facet
    if (this.facets) return { ...m, quiet: Array.from(W.flatTurns(this.p), (turn) => turn >= 0 && turn < CREASE) };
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
      return (fs.length === 2 && fs[0] === fs[1]) || (fs.length === 1 && usesTwice(fs[0], e.ep)) || (fs.length === 2 && W.startLine(e.ep));
    }) };
  }
  encodeRegularity() { /* continuity is answered from the faces directly */ }
  serialize(): string { return this.isEmpty ? "E" : (this.facets ? "~" : "") + b64(W.writeBrep(this.p, false)); }
}

// ---------------------------------------------------------------- faces, edges, vertices of a Brep
const edgePtr = (e: Edge): number => {
  if (e instanceof BEdge) return e.ep;
  return unsupported("filleting an edge that isn't on the body");
};

class BFace extends Base implements Face {
  private inf?: FaceInfo;
  constructor(public body: Body, public fp: number) { super(); }
  get kind(): ShapeKind { return "face"; }
  get hashCode() { return this.fp; }
  get info(): FaceInfo { return (this.inf ??= W.faceInfo(this.fp)); }
  get geomType(): FaceType {
    const i = this.info;
    if (i.kind === "cone" && Math.abs(i.semiAngleDeg ?? 1) < 1e-9) return "CYLINDRE";
    return FACE_TYPES[i.kind] ?? "OTHER_SURFACE";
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

  get center(): V3 {
    try { return (W.SmApiFaceComputeCentroid(this.fp, ACC) as any).rCentroid; }
    // (a face hardly there, as an import can have, has no middle the kernel can work out: the middle of its corners)
    catch (e) { const l = this.edges.filter((x) => !x.degenerated).flatMap((x) => [x.startPoint, x.pointAt(0.5)]); if (!l.length) throw e; return scl(l.reduce((a, b) => add(a, b), [0, 0, 0] as V3), 1 / l.length); }
  }
  // (a flat face's from its plane, without asking the kernel: the engine asks for every edge's two face normals when
  // it decides which lines to draw, 36 000 times on a knurl's 3 000 facets)
  normalAt(at?: V3): V3 { return this.info.kind === "plane" ? outwardAt(this, at ?? [0, 0, 0]) : W.faceNormal(this.fp, at ?? null).normal; }
  area(): number { return W.SmApiFaceComputeArea(this.fp, ACC); }
  surface(): Surface {
    const i = this.info;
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
 * SMLib's fillet (or, with a straight cross-section, its chamfer) on a copy. What it makes of a corner that shrinks to
 * nothing (a round exactly as big as the round it follows) depends on the order it's given the edges in: one can come
 * back with a side missing from a face and still count as a solid. So the outline of every face is looked at, and where one
 * doesn't close the straight edges are tried first, then the curved ones first, before giving up.
 */
/** a solid as the kernel made it, right side out: now and then a round, a turn or a skin comes back with the empty side of its skin for the
 *  solid one, everything else right (two bevels on a 30 mm block weighed -8729 mm³, until v0.28) */
const outside = (p: number): number => { W.settleRegions(p, true); return p; };
function rounded(brep: number, edges: Edge[], radii: number[], section: number): number {
  const straight = edges.map((e) => e.geomType === "LINE"), all = edges.map((_, i) => i), of = (want: boolean) => all.filter((i) => straight[i] === want);
  // (each order once: the edges often come straight ones first to begin with)
  const orders = (straight.includes(true) && straight.includes(false) ? [all, [...of(true), ...of(false)], [...of(false), ...of(true)]] : [all]).filter((o, k, l) => l.findIndex((x) => x.join() === o.join()) === k);
  let why: unknown = new Error("the rounded part came back with a face that doesn't close");
  for (const o of orders) {
    const { brep: b, map } = W.copyMapped(brep, o.map((i) => edgePtr(edges[i]))), rs = o.map((i) => radii[i]);
    try {
      if (section === FSG.circular && rs.every((r) => r === rs[0])) W.SmApiFilletEdges(b, map, rs[0], 1, 1, 1);
      else W.SmApiFilletEdgesPerEdge(b, map, rs, map.map(() => section), 1, 1);
      if (!W.brepFaults(b).broken.length) return outside(b);
    } catch (e) {
      // (what's refused outright is refused in any order: of 431 random sets none came out for being asked again)
      W.destroy(b); if (o === orders[0]) throw e; why = e; continue;
    }
    W.destroy(b);
  }
  throw why;
}
/**
 * The edges with every edge that runs on smoothly from them added: a rounded corner's top edge goes with the straight
 * edges either side of it, as OpenCascade (and every CAD program) rounds a tangent chain whole when one edge of it is
 * picked. At each end, the one roundable edge leaving the vertex in line with this one (within ~0.5°), its faces
 * carrying on from this one's, is taken, and the chain followed on; it gets the size of the edge it was reached from (a two-distance chamfer's distance along the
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
  /** the material's angle at an edge, close to one of its ends */
  const angleAt = (e: BEdge, v: number) => W.edgeAngles(e.ep, [ends.get(e)![0] === v ? 1e-3 : 1 - 1e-3])[0] as number | undefined;
  /**
   * The faces either side of `e` carry on either side of `o` past their shared corner: facing the same ways, and both
   * edges outside corners or both inside ones. A straight line can run on where they don't — the foot of a box that
   * stands half over the edge of another is an inside corner on the part and an outside one past it.
   */
  const carriesOn = (e: BEdge, o: BEdge, v: number): boolean => {
    const a = angleAt(e, v), b = angleAt(o, v);
    if (a == null || b == null || Math.abs(a - b) > 0.03) return false;
    const p = W.vertexPoint(v), out = (x: BEdge) => W.edgeFaces(x.ep).map((f: number) => outwardAt(body.faceOf(f), p));
    const [n1, n2] = out(e), [m1, m2] = out(o), same = (x: V3, y: V3) => dot(x, y) > 1 - 4e-4;
    return (same(n1, m1) && same(n2, m2)) || (same(n1, m2) && same(n2, m1));
  };
  /** between the same two faces: the line where they meet has no corner in it, however an imported part's splines end where they join (up to 4° askew) */
  const sameTwo = (e: BEdge, o: BEdge) => { const a = W.edgeFaces(e.ep), b = W.edgeFaces(o.ep); return a.length === 2 && b.length === 2 && a[0] !== a[1] && a.every((f: number) => b.includes(f)) && !a.every((f: number) => body.faceOf(f).info.kind === "plane"); };
  const outE = [...edges], outS = [...sizes], have = new Set(edges.filter((e) => e instanceof BEdge).map((e) => (e as BEdge).ep));
  const todo = seeds.map(([e, s]) => [e as BEdge, s] as const);
  while (todo.length) {
    const [e, sz] = todo.pop()!;
    for (const v of ends.get(e) ?? []) {
      if (v == null) continue;
      const d = leaving(e, v);
      if (!d) continue;
      const next = (at.get(v) ?? []).filter((o) => o !== e && roundable(o) && (() => { const q = leaving(o, v); return !!q && dot(q, d) < (sameTwo(e, o as BEdge) ? -0.99 : -(1 - 4e-5)); })() && carriesOn(e, o as BEdge, v));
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

/** where a closed edge's bevel is made in two */
const HALVES = [0.137, 0.637];
/** a bevel along one edge as solids of its own, to be cut off or added on; `joints`: where two of them, or the next edge's, meet end to end */
/** one to be made: how far its corner stands off the faces, how it ends (null: it can't be made to), the solid, given the ends the rest of its run comes to nearby, and what it'd take running straight on past what stops it at an end */
interface BevelPlan { e: BEdge; size: number; clear: number; straight: boolean; ends: (clear: number) => [EdgeEnd, EdgeEnd] | null; make: (clear: number, ends: [EdgeEnd, EdgeEnd], nearby: EdgeEnd[]) => BevelPiece; beyond: (clear: number, ends: [EdgeEnd, EdgeEnd], j: number) => Shape | null }
/** `long`: the same before it was cut along what stops it at a corner it meets another at */
interface BevelPiece { tools: number[]; add: boolean; joints: { v: V3; t: V3 }[]; long: number | null }
/** pieces that meet end to end as one solid: the faces they meet on left out, the rest sewn; null when that doesn't come to all of them */
function sewnPieces(pieces: number[], joints: { v: V3; t: V3 }[]): number | null {
  const sheets: number[] = []; let all = 0, sum = 0;
  try {
    for (const p of pieces) {
      const b = new Body(W.SmApiBrepCopy(p)); sum += b.volume();
      const size = len(sub(...(b.bbox() as unknown as [V3, V3]))), faces = (b.faces as BFace[]).filter((f) => !(f.info.kind === "plane" && joints.some((j) => { const c = f.center; return Math.abs(dot(nrm(f.info.axis!), j.t)) > 1 - 1e-6 && Math.abs(dot(sub(c, j.v), j.t)) < 1e-4 && len(sub(c, j.v)) < size; })));
      sheets.push(W.keepFaces(b.p, faces.map((f) => f.fp), true)); b.delete();
    }
    all = W.combineSheets(sheets); W.SmApiStitchIntoSolid(all);
    const r = new Body(W.SmApiBrepCopy(all)), right = r.solids().length === 1 && r.isValid() && Math.abs(r.volume() - sum) < 1e-4 * sum; r.delete();
    if (right) { const x = all; all = 0; return x; } return null;
  } catch { return null; } finally { for (const x of sheets) W.destroy(x); if (all) W.destroy(all); }
}
/** the edges at each corner of a body, and which edges are being bevelled together */
interface Beside { at: Map<number, BEdge[]>; mine: Set<number> }
function besideOf(body: Body, mine: BEdge[]): Beside {
  const at = new Map<number, BEdge[]>();
  for (const e of body.edges as BEdge[]) for (const v of new Set(W.edgeVertices(e.ep))) if (v) at.set(v, [...(at.get(v) ?? []), e]);
  return { at, mine: new Set(mine.map((e) => e.ep)) };
}
/** the outward normal, and the closest point, of a face's surface near a point */
const surfaceNear = (f: BFace, p: V3): { n: V3; q: V3 } => {
  if (f.info.kind === "plane") { const n = outwardAt(f, p); return { n, q: sub(p, scl(n, dot(sub(p, f.info.origin!), n))) }; }
  // (a surface ends where it was made to: past that, on straight from its end)
  const r = W.faceNormal(f.fp, p), n = r.normal as V3, off = sub(p, r.point as V3), on = sub(off, scl(n, dot(off, n)));
  return { n, q: len(on) > 1e-9 ? add(r.point as V3, on) : r.point as V3 };
};
/** is it an inside corner, one that's filled in? */
function fillsIn(e: BEdge): boolean {
  const F = W.edgeFaces(e.ep).map((f: number) => e.body.faceOf(f)) as BFace[]; if (F.length !== 2) return false;
  const P = e.pointAt(0.5), t = nrm(e.tangentAt(0.5)), n = F.map((f) => surfaceNear(f, P).n); return dot(scl(cross(t, n[0]), sidesOf(e, F, 1e-3)[0]), n[1]) > 0;
}
/** the faces at an edge's start (0) or end (1) that stand in the way of a bevel along it, or that the part stops at where it's filled in */
function stopsAt(e: BEdge, j: number, beside: Beside): Set<number> {
  const v = e.pointAt(j), t = nrm(e.tangentAt(j)), out = dot(t, sub(v, e.pointAt(j ? 1 - 1e-3 : 1e-3))) >= 0 ? t : scl(t, -1), put = fillsIn(e), mine = W.edgeFaces(e.ep), all = new Set<number>();
  const here = W.edgeVertices(e.ep).find((x) => x && len(sub(W.vertexPoint(x), v)) < 1e-6 * (1 + e.length)); if (!here) return all;
  for (const o of beside.at.get(here) ?? []) for (const f of W.edgeFaces(o.ep)) if (!mine.includes(f) && !all.has(f)) { const k = dot(nrm(outwardAt(e.body.faceOf(f), v)), out); if (Math.abs(k) > 1e-6 && (k > 0) === put) all.add(f); }
  return all;
}
/** the other bevelled edges one meets there round a corner that stands out between them, and which end of theirs (`k`) */
function meetsRound(e: BEdge, j: number, beside: Beside): { o: BEdge; k: number }[] {
  const v = e.pointAt(j), here = W.edgeVertices(e.ep).find((x) => x && len(sub(W.vertexPoint(x), v)) < 1e-6 * (1 + e.length)), out: { o: BEdge; k: number }[] = []; if (!here) return out;
  const near = (beside.at.get(here) ?? []).filter((o) => o.ep !== e.ep && beside.mine.has(o.ep)); if (!near.length) return out;
  const stops = stopsAt(e, j, beside), mine = W.edgeFaces(e.ep); if (!stops.size) return out;
  for (const o of near) { if (!W.edgeFaces(o.ep).some((f) => stops.has(f)) || fillsIn(o) !== fillsIn(e)) continue; const k = len(sub(o.pointAt(0), v)) < len(sub(o.pointAt(1), v)) ? 0 : 1, theirs = stopsAt(o, k, beside); if (mine.some((f) => theirs.has(f))) out.push({ o, k }); }
  return out;
}
/** how far a point is from a face, its outline and all */
const offFace = (f: BFace, q: V3): number => W.SmApiFaceClosestPoint(f.fp, q).rdDistance;
/** the faces one carries on into without a corner */
function smoothBeside(f: BFace): BFace[] {
  const out: BFace[] = [];
  for (const e of f.edges as BEdge[]) for (const fp of W.edgeFaces(e.ep)) { if (fp === f.fp || out.some((g) => g.fp === fp)) continue; const g = f.body.faceOf(fp), m = e.pointAt(0.5); if (dot(outwardAt(f, m), outwardAt(g, m)) > 1 - 1e-6) out.push(g); }
  return out;
}
/**
 * Which way each face lies from the edge (1: the way of tangent × normal, -1 the other), found once in the middle of the edge
 * (at an end the face's corner may be sharper than square): the point a hair along each way, and which is on the face.
 */
function sidesOf(e: BEdge, F: BFace[], h: number): number[] {
  const P = e.pointAt(0.5), t = nrm(e.tangentAt(0.5));
  return F.map((f) => {
    const on = surfaceNear(f, P), w = nrm(cross(t, on.n)), dist = (q: V3) => W.SmApiFaceClosestPoint(f.fp, q).rdDistance; let a = 0, b = 0;
    // (further off until it's plain: on a part that came from a file the kernel takes what's a hundredth of a millimetre past the edge for on the face)
    for (let l = h, k = 0; k < 6; k++, l *= 4) { a = dist(add(on.q, scl(w, l))); b = dist(sub(on.q, scl(w, l))); if (Math.abs(a - b) > 0.25 * l) break; }
    return a <= b ? 1 : -1;
  });
}
/** does a rolling ball's bevel come out `d` from the edge on both faces, all along it? Where each runs straight on from the edge
 *  (a flat one; a cylinder's or cone's side from its own rim), as far as that, and they meet at one angle */
function evenBevel(e: BEdge, d: number): boolean {
  const fs = W.edgeFaces(e.ep); if (fs.length !== 2) return true;
  const F = fs.map((f: number) => e.body.faceOf(f)) as BFace[], more = F.map((f) => smoothBeside(f).length > 0); if (!more.some(Boolean) && F.every((f) => f.info.kind === "plane")) return true;
  const sides = sidesOf(e, F, 1e-3 * d), n0 = Math.min(48, Math.max(5, more.some(Boolean) ? Math.ceil((3 * e.length) / d) : 5)); let first: number | null = null;
  for (let j = 0; j < n0; j++) {
    const s = n0 === 5 ? 0.06 + 0.22 * j : (j + 0.5) / n0, P = e.pointAt(s), t = nrm(e.tangentAt(s)), on = F.map((f) => surfaceNear(f, P)), n = on.map((x) => x.n), a = Math.acos(Math.max(-1, Math.min(1, dot(n[0], n[1]))));
    if (first == null) first = a; else if (Math.abs(a - first) > 2e-3) return false;
    for (const [i, f] of F.entries()) {
      // (from the face's own nearest point: an imported part's edges lie a little off its faces, up to a thousandth of a millimetre and more)
      const X = add(on[i].q, scl(nrm(cross(t, n[i])), sides[i] * d)); if (f.info.kind !== "plane" && len(sub(surfaceNear(f, X).q, X)) > 1e-3 * d) return false;
      if (more[i] && offFace(f, X) > 1e-4 + 2 * len(sub(on[i].q, P))) return false; // (it goes over the line where a rounded edge starts)
    }
  }
  return true;
}
/** the ball whose bevel is `d` from the edge as near as a ball's can be: on one curved face a little more, on the other a little less; null: it'd be
 *  more than a twentieth out somewhere */
function ballFor(e: BEdge, d: number): number | null {
  const F = W.edgeFaces(e.ep).map((f: number) => e.body.faceOf(f)) as BFace[], sides = sidesOf(e, F, 1e-3 * d);
  /** how far from the edge a ball of radius r touches each face, at a fraction s along it */
  const legsAt = (s: number) => {
    const P = e.pointAt(s), t = nrm(e.tangentAt(s)), n = F.map((f) => surfaceNear(f, P).n), u = n.map((x, i) => scl(nrm(cross(t, x)), sides[i])), out = dot(u[0], n[1]) > 0 ? 1 : -1;
    // seen across the edge each face is a circle (or a line) through it: how fast it leaves its own tangent there
    const two = (v: V3): V2 => [dot(v, u[0]), dot(v, n[0])], N = n.map(two), bend = F.map((f, i) => { const X = surfaceNear(f, add(P, scl(u[i], d))).q, v = sub(X, P); return (2 * dot(v, n[i])) / dot(v, v); });
    return (r: number): number[] | null => {
      let c: V2 = two(scl(add(n[0], n[1]), (out * r) / (1 + dot(n[0], n[1])))); // (between flat faces)
      /** how far off it is from being `r` off face i, and the way that grows */
      const off = (i: number): [number, V2] => { const k = bend[i]; if (Math.abs(k) < 1e-9) return [c[0] * N[i][0] + c[1] * N[i][1] - out * r, N[i]]; const m: V2 = [c[0] - N[i][0] / k, c[1] - N[i][1] / k], l = Math.hypot(...m), g = -Math.sign(k); return [g * (l - Math.abs(1 / k)) - out * r, [(g * m[0]) / l, (g * m[1]) / l]]; };
      for (let j = 0; j < 40; j++) { const [f0, g0] = off(0), [f1, g1] = off(1), D = g0[0] * g1[1] - g0[1] * g1[0]; if (Math.abs(D) < 1e-9) return null; const x = (f0 * g1[1] - f1 * g0[1]) / D, y = (g0[0] * f1 - g1[0] * f0) / D; c = [c[0] - x, c[1] - y]; if (Math.hypot(x, y) < 1e-12 * (1 + r)) break; }
      const l = [0, 1].map((i) => { const [, g] = off(i); return Math.hypot(c[0] - out * r * g[0], c[1] - out * r * g[1]); }); return l.every(Number.isFinite) ? l : null;
    };
  };
  const mid = legsAt(0.5); let r = d * Math.tan(interiorAngle(e) / 2);
  for (let j = 0; j < 30; j++) { const l = mid(r); if (!l) return null; const m = (l[0] + l[1]) / 2; if (Math.abs(m - d) < 1e-9 * d) break; r *= d / m; }
  return [0.06, 0.28, 0.5, 0.72, 0.94].every((s) => legsAt(s)(r)?.every((l) => Math.abs(l - d) <= 0.05 * d)) ? r : null;
}

/**
 * A two-distance chamfer on one edge, as a solid: cut off at an outside edge, added on in an inside corner (OpenCascade's
 * chamfer adds material there). Its cross-section, in the plane square to the edge at its start: the edge, the point
 * `ds[0]` along `face` and the point `ds[1]` along the other face from it (on a round face, that far from the edge in a
 * straight line), each corner a little way out past the faces (into the material, for an inside corner) so the
 * tool crosses them cleanly. Where that cross-section is the same all along the edge (checked at points along it:
 * the faces meeting at the same angle, carried the way the sweep carries it), WASMLib's sweepPath carries it: pushed
 * along a straight edge, turned about a round edge's axis (exact planes, cones and tori), carried along a curve that
 * lies flat. Where it isn't (a slanted cut through a cylinder), it's worked out every few degrees and lofted through.
 * At each end, given what's `beside` it: where the bevel runs on into the next edge's the two join; where the part stops it
 * runs on until it's clear (cut off) or is trimmed to the end face (added on); where a wall stands in the way, the other way
 * about. null when that wants trimming to a face that isn't flat. (Without `beside`, it ends square at the edge's ends.)
 */
function chamferTool(e: BEdge, ds: [number, number], face: BFace | null, beside: Beside | null): BevelPlan {
  const fs = W.edgeFaces(e.ep);
  if (fs.length !== 2) unsupported("a chamfer on an edge that doesn't join two faces");
  const f1 = e.body.faceOf(face && fs.includes(face.fp) ? face.fp : fs[0]), f2 = e.body.faceOf(fs[0] === f1.fp ? fs[1] : fs[0]);
  const F = [f1, f2], D = ds;
  const size = Math.max(D[0], D[1]), tol = 1e-6 * Math.max(1, size);
  // (how near counts as on a face: as near as the edge itself is, on a part that came from a file)
  const at = surfaceNear, loose = Math.max(...[0.1, 0.3, 0.5, 0.7, 0.9].flatMap((x) => { const P = e.pointAt(x); return F.map((f) => len(sub(surfaceNear(f, P).q, P))); })), near = 1e-4 * Math.max(1, size) + Math.min(0.01, 3 * loose), smooth: (BFace[] | null)[] = [null, null];
  /** what face i carries on into without a corner, one after another */
  const carries = (i: number): BFace[] => { const l = [F[i]]; for (const f of l) if (l.length < 12) for (const g of smoothBeside(f)) if (!l.some((x) => x.fp === g.fp)) l.push(g); return l.slice(1); };
  /** the point at distance d from P (in a straight line) on face i, setting off along u: on the face it carries on into without a corner,
   *  where it isn't as wide as that; `on`: is there one at all? */
  const along = (i: number, P: V3, u: V3, d: number): { q: V3; n: V3; on: boolean } => {
    const walk = (get: (p: V3) => { n: V3; q: V3 }) => {
      let Y = get(add(P, scl(u, d)));
      for (let k = 0; k < 20; k++) { const Z = get(add(P, scl(nrm(sub(Y.q, P)), d))), moved = len(sub(Z.q, Y.q)); Y = Z; if (moved < tol * 1e-3) break; }
      return Y;
    };
    const f = F[i], Y = f.info.kind === "plane" ? { q: add(P, scl(u, d)), n: outwardAt(f, P) } : walk((p) => at(f, p)); if (offFace(f, Y.q) < near) return { ...Y, on: true };
    const more = (smooth[i] ??= carries(i)); if (!more.length) return { ...Y, on: false };
    const Z = walk((p) => skin(i, p));
    return { ...Z, on: more.some((g) => offFace(g, Z.q) < near) };
  };
  /** the nearest point of face i, or of what it carries on into */
  const skin = (i: number, p: V3) => { const f = F[i], more = f.info.kind !== "plane" || offFace(f, at(f, p).q) > near ? (smooth[i] ??= carries(i)) : []; return at(more.length ? [f, ...more].map((g) => ({ g, d: offFace(g, p) })).reduce((a, b) => (b.d < a.d ? b : a)).g : f, p); };
  const sides = sidesOf(e, F, 1e-3 * Math.min(D[0], D[1]));
  /** the cross-section at a fraction s of the edge */
  const section = (s: number) => {
    const P = e.pointAt(s), t = nrm(e.tangentAt(s));
    const n = F.map((f) => at(f, P).n);
    const u = F.map((_, i) => scl(nrm(cross(t, n[i])), sides[i]));
    const x = F.map((_, i) => along(i, P, u[i], D[i]));
    return { P, t, n, u, X: x.map((y) => y.q), nX: x.map((y) => y.n), on: x.map((y) => y.on) };
  };
  // an edge can run out: its faces come level with one another at an end of it (a rod that just reaches a plate's side), and the
  // bevel between them goes with them. It ends where there's next to nothing left of it
  const info = W.edgeInfo(e.ep), rise = (s: number) => { const S = section(s); return dot(sub(scl(add(S.X[0], S.X[1]), 0.5), S.P), nrm(add(S.n[0], S.n[1]))); }, mid = rise(0.5), least = 0.03 * Math.min(D[0], D[1]);
  const span = [0, 1].map((j) => {
    if (info.closed || Math.abs(mid) < 2 * least || rise(j) * Math.sign(mid) > least) return j;
    let a = 0.5, b = j; for (let k = 0; k < 30; k++) { const m = (a + b) / 2; if (rise(m) * Math.sign(mid) > least) a = m; else b = m; } return a;
  }), part = (s: number) => section(span[0] + (span[1] - span[0]) * s);
  const S0 = part(0);
  // how the cross-section is carried along the edge (as sweepPath carries it): a rotation for each sample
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
  const samples = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].map(part);
  const add_ = dot(samples[3].u[0], samples[3].n[1]) > 0;   // an inside corner: the other face leans out over this one
  const same = !!turnAt && span[1] - span[0] === 1 && samples.every((Si) => {
    const R = turnAt!(Si.P, Si.t);
    return [0, 1].every((i) => len(sub(R(sub(S0.X[i], S0.P)), sub(Si.X[i], Si.P))) <= 1e-5 * Math.max(1, size));
  });
  // how far the tool's corner at the edge stands off the faces: a fraction of the chamfer, and more than a face comes across its own
  // chord there (a bore's wall, for what's put in; a rod's side, for what's cut off); as much for every piece of a run, so that they
  // meet end to end. No more than that: on an edge that turns sharply a deep corner runs into itself
  const bulge = Math.max(...[S0, samples[3]].flatMap((Si) => F.map((f, i) => { const m = scl(add(Si.P, Si.X[i]), 0.5), c = at(f, m); return Math.max(0, (add_ ? 1 : -1) * dot(sub(m, c.q), c.n)); })));
  const clear = Math.max(0.1 * Math.min(D[0], D[1]), 4 * bulge, 1e-3);
  // (the bevel's own line runs on past both faces: a tool with an edge just on a curved face, not across it, is one the
  // kernel loses its way on)
  const outlineAt = (Si: typeof S0, g: number) => {
    const [n1, n2] = Si.n, w = nrm(sub(Si.X[0], Si.X[1])), way = add_ ? -1 : 1, h = Math.min(g, 0.1 * Math.min(D[0], D[1]));
    // (as far past as takes it a little way under, or clear of, the face there. Where a round face curves away from it, the bevel's
    // line can come to that point from the other side: then it's where it was deepest on the way)
    const past = (i: number) => {
      const v = scl(w, i ? -1 : 1), far = h / Math.max(0.2, Math.abs(dot(v, Si.nX[i]))), back = 0.5 * len(sub(Si.X[0], Si.X[1]));
      const at = (l: number) => { const q = add(Si.X[i], scl(v, l)), c = skin(i, q); return { q, n: c.n, off: way * dot(sub(q, c.q), c.n) }; };
      let best = at(far); if (best.off >= 0.2 * h) return best.q;
      for (let k = 1; k <= 12; k++) { const x = at(far - (k * (far + back)) / 12); if (x.off > best.off) best = x; }
      if (best.off >= 0.05 * h) return best.q;
      const x = at(0); return add(x.q, scl(x.n, way * (0.2 * h - x.off)));
    };
    return [past(0), add(Si.P, scl(add(n1, n2), add_ ? -g : g)), past(1)]
      .map((q) => sub(q, scl(Si.t, dot(sub(q, Si.P), Si.t))));   // all in the plane square to the edge
  };
  const endsAt = (g: number): [EdgeEnd, EdgeEnd] | null => {
    const l = [S0, samples[7]].map((S, j) => (span[j] === j ? endAt(e, S.P, S.t, j, outlineAt(S, g).map((q) => sub(q, S.P)), F, D, add_, info.closed ? null : beside) : { v: S.P, out: scl(S.t, j ? 1 : -1), on: 0, trims: [], sides: [], stops: [] }));
    return l[0] && l[1] ? [l[0], l[1]] : null;
  };
  /** a piece cut along what stops the bevel at an end: this side of it, or (`past`) the other */
  const cutAt = (b: Body, E: EdgeEnd, { n, f }: { n: V3; f: BFace }, past: boolean): Body | null => {
    const gone: (Shape | null)[] = []; let keep: Shape | null;
    try {
      if (f.info.kind === "plane") { const sp = b.split({ origin: E.v, normal: n, xDir: perp(n) }), inner = add_ !== past; gone.push(inner ? sp.pos : sp.neg); keep = inner ? sp.neg : sp.pos; }
      else { const { solid, out } = roundSolid(f, E.v, 2 * (e.length + 10 * size + E.on)); gone.push(solid); keep = ((dot(n, out) > 0) === add_) !== past ? b.intersect(solid) : b.cut(solid); if (keep.isNull || !keep.faces.length) { gone.push(keep); keep = null; } }
      if (keep && !(keep instanceof Body)) { gone.push(keep); throw new Error("the chamfer's piece came apart at its end"); }
      return keep;
    } finally { for (const x of gone) x?.delete(); }
  };
  const beyond = (g: number, ends: [EdgeEnd, EdgeEnd], j: number): Body | null => {
    if (span[j] !== j) return null;
    // (from a little before the end where what stops it stands askew; along the edge's own line, round with a round one, so that it's one face with the bevel)
    const E = ends[j], S = j ? samples[7] : S0, back = E.trims.length ? 3 * size : 0, c = info.center, ax = info.axis && nrm(info.axis), round = same && info.kind === "circle" && c && ax && info.radius! > 4 * size;
    const way = round ? Math.sign(dot(cross(ax, sub(S.P, c)), E.out)) : 0, move = (l: number) => (round ? (q: V3) => add(c, rotate(ax, (way * l) / info.radius!)(sub(q, c))) : (q: V3) => add(q, scl(E.out, l)));
    const from = move(-back), to = move(6 * size), l = [...polyCurves(outlineAt(S, g).map(from)), round ? arc3(from(S.P), move(3 * size - back / 2)(S.P), to(S.P)) : W.SmApiCreateLineSegment(from(S.P), to(S.P))];
    let b: Body | null; try { b = new Body(W.sweepPath(l.slice(0, -1), l.slice(-1), 1e-5, 0.5)); } finally { for (const x of l) W.destroy(x); }
    for (const t of E.trims) { const c: Body | null = b && cutAt(b, E, t, true); b?.delete(); b = c; }
    return b;
  };
  return { e, size, clear, straight: same && (e.geomType === "LINE" || (info.kind === "circle" && !info.closed && info.radius! * 5 > e.length + 12 * size)), ends: endsAt, beyond, make: (g, [E0, E1], nearby) => {
  const outlineOf = (Si: typeof S0) => outlineAt(Si, g);
  // the chamfer's lines must stay on the faces (a chamfer wider than a face fails, as a fillet that size would), but for what's
  // past the edge's ends, which is trimmed off or in thin air
  const past = (q: V3) => [E0, E1, ...nearby].some((E) => E.sides.some((n) => dot(sub(q, E.v), n) > -1e-6 * size));
  for (const Si of beside && !info.closed ? [samples[1], samples[3], samples[5]] : [S0, samples[3], samples[7]])
    for (let i = 0; i < 2; i++) if (!Si.on[i] && !past(Si.X[i])) throw new Error("The chamfer is wider than a face it runs along");
  /** what sticks out past an end's faces taken off, and `more` pieces beyond the ends put with it */
  const finished = (main: number[], more: boolean): BevelPiece => {
    let tools = [...main], long: number | null = null; const joints: { v: V3; t: V3 }[] = [], inner: { v: V3; t: V3 }[] = []; if (beside && !info.closed) for (const [j, S] of [S0, samples[7]].entries()) { if (span[j] === j && runsInto(e, j, beside)) joints.push({ v: S.P, t: S.t }); else if (more && (j ? E1 : E0).on > 1e-9) inner.push({ v: S.P, t: S.t }); }
    for (const q of main.length > 1 ? HALVES : []) { const S = section(q); inner.push({ v: S.P, t: S.t }); }
    try {
      if (more) for (const [E, S] of [[E0, S0], [E1, samples[7]]] as const) if (E.on > 1e-9) {
        const l = [...polyCurves(outlineOf(S)), W.SmApiCreateLineSegment(S.P, add(S.P, scl(E.out, E.on)))];
        try { tools.push(W.sweepPath(l.slice(0, -1), l.slice(-1), 1e-5, 0.5)); } finally { for (const x of l) W.destroy(x); }
      }
      // (one piece before it's trimmed: an end face trimmed in two has a line across it just where the edge ends)
      const one = tools.length > 1 ? sewnPieces(tools, inner) : null; if (one) { for (const t of tools) W.destroy(t); tools = [one]; } else joints.push(...inner);
      if ((E0.meets || E1.meets) && tools.length === 1) long = W.SmApiBrepCopy(tools[0]);
      for (const E of [E0, E1, ...nearby]) for (const t of E.trims) for (let i = tools.length - 1; i >= 0; i--) {
        // (the pieces are the kernel's own handles here, freed by whoever cuts with them: a Body frees itself)
        const b = new Body(W.SmApiBrepCopy(tools[i])), keep = cutAt(b, E, t, false); b.delete();
        W.destroy(tools[i]); if (keep) { tools[i] = W.SmApiBrepCopy(keep.p); keep.delete(); } else tools.splice(i, 1);
      }
      return { tools, add: add_, joints, long };
    } catch (err) { for (const t of tools) W.destroy(t); if (long) W.destroy(long); throw err; }
  };
  if (!same) {
    // the faces meet at an angle that changes along the edge (a slanted cut through a cylinder, two pipes crossing):
    // the cross-section worked out every few degrees of the edge's turn and lofted through — the chamfer's face runs
    // straight between its two lines on the faces, which pass through every section (a closed edge in two halves)
    let turn = 0;
    for (let i = 0; i < 64; i++) turn += Math.acos(Math.max(-1, Math.min(1, dot(nrm(e.tangentAt(i / 64)), nrm(e.tangentAt((i + 1) / 64))))));
    const n = Math.min(96, Math.max(16, Math.ceil(turn / (4 * Math.PI / 180)), Math.ceil(e.length / Math.max(D[0], D[1]))));
    // (where a closed one starts is most often where a surface does too, in line with the part: cut in two away from there)
    const halves = info.closed ? [HALVES, [HALVES[1], 1 + HALVES[0]]] : [span];
    const tools: number[] = [];
    try {
      for (const [a, b] of halves) {
        const m = Math.max(8, Math.ceil(n * (b - a)));
        const secs = Array.from({ length: m + 1 }, (_, j) => a + ((b - a) * j) / m).map((q) => section(q > 1 ? q - 1 : q));
        // (each section wound clockwise round the way it runs: SMLib's skin comes out inside out otherwise, and now and then even so)
        const curves = secs.map((Si) => {
          const o = outlineOf(Si);
          let N: V3 = [0, 0, 0];
          for (let q = 0; q < o.length; q++) N = add(N, cross(sub(o[q], Si.P), sub(o[(q + 1) % o.length], Si.P)));
          return polyCurves(dot(N, Si.t) > 0 ? o.reverse() : o);
        });
        try { tools.push(outside(W.SmApiCreateSkinPrimitive(curves.map((c) => c.length), curves.flat(), 3, 1).rpResult)); }
        finally { for (const c of curves.flat()) W.destroy(c); }
      }
    } catch (err) { for (const t of tools) W.destroy(t); throw err; }
    return finished(tools, true);
  }
  // (straight, or round one axis: the edge's own line runs on past its ends)
  if (!info.closed && (E0.on > 1e-9 || E1.on > 1e-9) && (e.geomType === "LINE" || info.kind === "circle")) {
    const c = info.center, ax = info.axis && nrm(info.axis), way = ax && c ? Math.sign(dot(cross(ax, sub(S0.P, c)), scl(E0.out, -1))) || 1 : 1, r = info.radius ?? 0;
    if (e.geomType === "LINE" || (r > 0 && E0.on + E1.on + e.length < 2 * Math.PI * r * 0.98)) {
      const past = (P: V3, E: EdgeEnd, sign: number) => (e.geomType === "LINE" ? add(P, scl(E.out, E.on)) : add(c!, rotate(ax!, (sign * way * E.on) / r)(sub(P, c!))));
      const A = past(S0.P, E0, -1), B = past(samples[7].P, E1, 1), turn = e.geomType === "LINE" ? (v: V3) => v : rotate(ax!, (-way * E0.on) / r);
      const l = [...polyCurves(outlineOf(S0).map((q) => add(A, turn(sub(q, S0.P))))), e.geomType === "LINE" ? W.SmApiCreateLineSegment(A, B) : arc3(A, samples[3].P, B)];
      let p: number; try { p = W.sweepPath(l.slice(0, -1), l.slice(-1), 1e-5, 0.5); } finally { for (const x of l) W.destroy(x); }
      return finished([p], false);
    }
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
  let p: number; try { p = W.sweepPath(cs, path, 1e-5, 0.5); } finally { for (const x of [...cs, ...path]) W.destroy(x); }
  return finished([p], true);
  } };
}
/** the edge one runs straight on into at its start (0) or end (1), of those bevelled with it */
function runsInto(e: BEdge, j: number, beside: Beside): BEdge | null {
  const v = e.pointAt(j), t = nrm(e.tangentAt(j)), out = dot(t, sub(v, e.pointAt(j ? 1 - 1e-3 : 1e-3))) >= 0 ? t : scl(t, -1), tol = 1e-6 * (1 + e.length);
  const here = W.edgeVertices(e.ep).find((x) => x && len(sub(W.vertexPoint(x), v)) < tol); if (!here) return null;
  for (const o of beside.at.get(here) ?? []) {
    if (o.ep === e.ep || !beside.mine.has(o.ep)) continue;
    const s0 = len(sub(o.pointAt(0), v)) < len(sub(o.pointAt(1), v)) ? 0 : 1, w = sub(o.pointAt(s0 ? 1 - 1e-3 : 1e-3), v);
    if (Math.abs(dot(nrm(o.tangentAt(s0)), out)) > 1 - 4e-5 && dot(w, out) > 0) return o;
  }
  return null;
}
const ROUND = new Set(["cylinder", "cone", "sphere"]);
/** the rod, cone or ball a round face lies on, `far` each way from `v` on it; `out`: the way out of it there */
function roundSolid(f: BFace, v: V3, far: number): { solid: Body; out: V3 } {
  const o = f.info.origin!, R = f.info.radius!; if (f.info.kind === "sphere") return { solid: wasmlib.sphere(R).translate(o) as Body, out: sub(v, o) };
  const a = nrm(f.info.axis!), up = (p: V3) => dot(sub(p, o), a), wide = (p: V3) => len(sub(sub(p, o), scl(a, up(p)))), h = up(v), out = sub(sub(v, o), scl(a, h));
  if (f.info.kind === "cylinder") return { solid: wasmlib.cylinder(R, 2 * far, add(o, scl(a, h - far)), a) as Body, out };
  // (how fast it opens, from two places on it)
  const ps = [0.1, 0.9].flatMap((x) => [0.1, 0.9].map((y) => f.pointOnSurface(x, y))).sort((x, y) => up(x) - up(y)), lo = ps[0], hi = ps[3], k = (wide(hi) - wide(lo)) / (up(hi) - up(lo)), at = (z: number) => wide(lo) + k * (z - up(lo));
  let z0 = h - far, z1 = h + far; const tip = up(lo) - wide(lo) / k; if (at(z0) < 0) z0 = tip; if (at(z1) < 0) z1 = tip;
  const p = W.SmApiCreateCone([0, 0, 0], Math.max(0, at(z0)), Math.max(0, at(z1)), z1 - z0); W.SmApiTransform(p, placement({ origin: add(o, scl(a, z0)), xDir: perp(a), normal: a })); return { solid: new Body(p), out };
}
/** an end of a bevel: how far it runs on past the edge's own end `v`, the way `out`, the faces (their normals) it's trimmed to there, and
 *  which way lies beyond each flat face there */
interface EdgeEnd { v: V3; out: V3; on: number; trims: { n: V3; f: BFace }[]; sides: V3[]; stops: { n: V3; f: BFace }[]; meets?: boolean }
/** `C`: the corners of the bevel's cross-section there, from the edge's end; null: it wants trimming to a face that isn't flat, or it'd run on for ever */
function endAt(e: BEdge, v: V3, t: V3, j: number, C: V3[], F: BFace[], D: number[], put: boolean, beside: Beside | null): EdgeEnd | null {
  const out = dot(t, sub(v, e.pointAt(j ? 1 - 1e-3 : 1e-3))) >= 0 ? t : scl(t, -1), E: EdgeEnd = { v, out, on: 0, trims: [], sides: [], stops: [] }, size = Math.max(...D);
  if (!beside) return E;
  const here = W.edgeVertices(e.ep).find((x) => x && len(sub(W.vertexPoint(x), v)) < 1e-6 * Math.max(1, size)), others = (here ? beside.at.get(here) ?? [] : []).filter((o) => o.ep !== e.ep);
  // (into the next edge's, where that runs straight on and is bevelled with it)
  if (runsInto(e, j, beside)) return E;
  const faces = new Set<number>(others.flatMap((o) => W.edgeFaces(o.ep))); for (const f of F) faces.delete(f.fp);
  for (const fp of faces) {
    const f = e.body.faceOf(fp), n = nrm(outwardAt(f, v)), k = dot(n, out), flat = f.info.kind === "plane"; if (flat) E.sides.push(k < -1e-6 ? scl(n, -1) : n);
    // a side the edge ends level with: what's put in mustn't stick out past it (and goes on under one that a face of its own
    // carries on into: ending just there, it'd end a hair from the corner the body has there). Where one of its own two runs on past
    // the end, the level one only lies beside it
    if (Math.abs(k) < 1e-6) {
      if (F.some((g) => offFace(g, add(v, scl(out, 0.01 * size))) < 2e-4 * size)) continue;
      if (put && C.some((c) => dot(c, n) > 1e-6 * size)) { if (!flat) return null; E.trims.push({ n, f }); if (F.some((g) => dot(nrm(outwardAt(g, v)), n) > 1 - 1e-6)) E.on = Math.max(E.on, 0.1 * size); }
      continue;
    }
    // the part stops there: what's cut off may run on into thin air, what's put in may not. A wall: the reverse
    const far = Math.max(...C.map((c) => -dot(c, n) / k), 0), square = far < 1e-6 * size && C.every((c) => Math.abs(dot(c, n)) < 1e-6 * size), trim = !square && (k > 0) === put;
    if (trim) { if (!flat && !ROUND.has(f.info.kind)) return null; E.trims.push({ n, f }); }
    if ((k > 0) === put) E.stops.push({ n, f });
    E.on = Math.max(E.on, square && (k > 0) === put ? 0 : (flat ? far : 1.5 * far) + 0.1 * size);
  }
  return E.on > 40 * size ? null : E;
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
  private box?: Box3;
  constructor(public body: Body, public ep: number) { super(); }
  get hashCode() { return this.ep; }
  protected get einfo() { return (this.inf ??= W.edgeInfo(this.ep)); }
  get info(): EdgeInfo { return this.einfo; }
  protected sample(fr: number[], t: boolean) { return W.edgeSample(this.ep, fr, t); }
  get length() { return (this.len ??= W.SmApiEdgeComputeLength(this.ep, ACC)); }
  // (a body's edges stay where they are: looked up again and again on a part of hundreds of them)
  bbox(): Box3 { return (this.box ??= super.bbox()); }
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
  constructor(p: number) { super(); this.held = new Held(p); reaper.register(this, this.held, this); alive?.push(this); }
  get cp(): number { const p = this.held?.p; if (!p) throw new Error("WASMLib backend: this curve was used up by a transform"); return p; }
  get hashCode() { return this.held?.at ?? 0; }
  protected get einfo() { return (this.inf ??= W.curveInfo(this.cp) as any); }
  protected sample(fr: number[], t: boolean) { return W.curveSample(this.cp, fr, t); }
  get length() { return this.einfo.length!; }
  curve() { return W.curveCopy(this.cp); }
  clone(): this { const c = Object.create(CEdge.prototype) as CEdge; (c as any).held = this.held; this.held!.refs++; reaper.register(c, this.held!, c); alive?.push(c); return c as this; }
  delete() { if (this.held) { reaper.unregister(this); this.held.release(); this.held = null; } }
  private moved(f: (p: number) => void): this {
    const h = this.held!;
    let p: number;
    if (h.refs === 1) { p = h.p; reaper.unregister(this); h.at = 0; this.held = null; } else p = W.curveCopy(h.p);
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
  sheet(faces: Face[]): Shape {
    const of = new Map<Body, Face[]>();
    for (const f of faces) { const b = (f as BFace).body; (of.get(b) ?? of.set(b, []).get(b)!).push(f); }
    return compound([...of].map(([b, fs]) => b.sheet(fs)));
  }
  private bodies(): (Body | Compound)[] { return this.items.filter((i) => i instanceof Body || i instanceof Compound) as (Body | Compound)[]; }
  volume(): number { return this.bodies().reduce((s, i) => s + i.volume(), 0); }
  area(): number { return this.bodies().reduce((s, i) => s + i.area(), 0); }
  centerOfMass(): V3 {
    let v = 0; const c: V3 = [0, 0, 0];
    for (const i of this.bodies()) { const w = i.volume(), p = i.centerOfMass(); v += w; for (let k = 0; k < 3; k++) c[k] += p[k] * w; }
    return v ? scl(c, 1 / v) : c;
  }
  isValid(): boolean { return this.bodies().every((i) => i.isValid()); }
  touching(): Edge[] { return this.bodies().flatMap((i) => i.touching?.() ?? []); }
  hasMaterial(): boolean { const b = this.bodies(); return b.length > 0 && b.every((i) => i.hasMaterial()); }
  hasOpenShell(): boolean { return this.bodies().some((i) => i.hasOpenShell()); }
  fuse(o: Shape): Shape { const [a, ...rest] = parts(this); return boolean("union", [a, ...rest], parts(o)); }
  cut(o: Shape): Shape { return boolean("cut", parts(this), parts(o)); }
  intersect(o: Shape): Shape { return boolean("intersect", parts(this), parts(o)); }
  /** each member worked on along its own edges (or faces), the rest left as they are */
  private each<T extends Topo>(at: T[], f: (b: Body, mine: T[]) => Shape): Shape {
    const bs = parts(this), of = (x: T) => { const b = (x as unknown as { body?: Body }).body; return bs.find((y) => y === b || (b && !b.isEmpty && y.p === b.p)); };
    if (at.some((x) => !of(x))) throw new Error("WASMLib backend: an edge or face of another shape");
    return compound(bs.map((b) => { const mine = at.filter((x) => of(x) === b); return mine.length ? f(b, mine) : b; }));
  }
  fillet(e: Edge[], s: FilletSize): Shape { return this.each(e, (b, mine) => b.fillet(mine, s)); }
  chamfer(e: Edge[], s: ChamferSize): Shape { return this.each(e, (b, mine) => b.chamfer(mine, s)); }
  shell(f: Face[], th: number): Shape { return this.each(f, (b, mine) => b.shell(mine, th)); }
  split(pl: Frame) { return one(this).split(pl); }
  mesh(o: MeshOptions): TriMesh { return concatMeshes(this.bodies().map((i) => i.mesh(o))); }
  displayMesh(o: MeshOptions): TriMesh { return concatMeshes(this.bodies().map((i) => i.displayMesh(o))); }
  displayEdges(o: MeshOptions): EdgeMesh {
    const ms = this.items.map((i) => (i instanceof Body || i instanceof Compound ? i.displayEdges(o) : i.meshEdges(o)));
    return { ...concatEdges(ms), seams: ms.flatMap((m) => m.seams ?? m.edgeGroups.map(() => false)), ...(ms.length && ms.every((m) => m.quiet) ? { quiet: ms.flatMap((m) => m.quiet!) } : {}) };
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
 * `as` op `bs`. SMLib refuses about one boolean in two hundred of parts full of rings (one in thousands without: a flat
 * side that just reaches the inside of a ring cuts it in a figure of eight, which it can't trace), and says so. The same
 * thing is then asked another way that is just as exact. It's asked again too when what comes out has gaps in it (looking
 * costs a hundredth of the boolean), or when nothing is left of a part that sticks out of the tool.
 *
 * Where the two have something a hair out of line — a side 0.00002 mm off the other's, as rounded files and typed-in
 * decimals leave — a result can look sound and be wrong. There, and only there (looking takes as long as the boolean), it's
 * held to points on both bodies; one that's wrong is asked another way, and refused with the distance when none is right.
 */
const boolean = (op: Op, as: Body[], bs: Body[]): Shape => lean(booleanOf(op, as, bs));
/**
 * Is it where it can only be? What's cut is all within what it was cut from, what two bodies share within both, and what
 * they make together reaches as far as each of them. Corners are looked at, which lie on a body for certain, against boxes
 * that are never too small: it can't be wrong about a good result, and takes no time. (A flat along a threaded rod left the
 * block it was cut with, inside out, sound by every other look, until v0.28.)
 */
function inPlace(op: Op, as: Body[], bs: Body[], r: Body): boolean {
  const within = (c: Box3 | null, b: Box3) => !c || [0, 1, 2].every((k) => c[0][k] >= b[0][k] - 1e-3 && c[1][k] <= b[1][k] + 1e-3);
  if (op === "union") { const b = r.bbox(); return [...as, ...bs].every((x) => within(W.cornerBox(x.p), b)); }
  const c = W.cornerBox(r.p) as Box3 | null;
  return within(c, unionBox(as.map((x) => x.bbox()))) && (op === "cut" || within(c, unionBox(bs.map((x) => x.bbox()))));
}
function booleanOf(op: Op, as: Body[], bs: Body[]): Shape {
  if (!as.length || !bs.length || !isPatient()) return plainBoolean(op, as, bs);
  if ([...as, ...bs].some((x) => x.facets)) { const r = onTriangles(op, as, bs); if (r) return r; }
  const hair = hairBetween(as, bs), points = hair ? W.booleanWitness(as.map((x) => x.p), bs.map((x) => x.p), WORD[op], 4) : null;
  const solid = (x: Body) => x.isValid() && x.hasMaterial();
  let r: Shape | null = null, some = false, why: unknown;
  try { r = plainBoolean(op, as, bs); if (hair) r = smooth(r); some = r instanceof Body && r.faces.length > 0; } catch (e) { why = e; }
  if (r && some && !inPlace(op, as, bs, r as Body)) r = null;
  if (r && points && W.witnessWrong(some ? (r as Body).p : null, points)) r = null;
  if (r && (some ? solid(r as Body) || ![...as, ...bs].every(solid) : op === "union" || !sticksOut(op, as, bs))) return r;
  try { return anotherWay(op, as, bs, why); } catch {
    // (sound solids in, something with gaps out; where there's no better to be had it's given as it is, and the step says so
    // — unless there's no solid left in it at all)
    if (r && (!some || (r as Body).hasMaterial())) return r;
    throw hair ? new Error(TIGHT(hair)) : why ?? new Error("This doesn't come out as a solid: try a slightly different size or place");
  }
}
/** a mesh kept as a mesh from its triangles */
function fromTriangles(V: ArrayLike<number>, F: ArrayLike<number>): Body | null {
  let p: number | null = null;
  try { p = W.brepFromMesh(V, F, false); } catch { /* every triangle by itself, then */ }
  if (!p) try { p = W.brepFromMesh(V, F, true); } catch { /* not a closed mesh */ }
  if (!p) return null;
  const b = new Body(p);
  b.facets = true;
  return b;
}
/** a boolean with a mesh kept as a mesh in it, done on triangles; null when it can't be */
function onTriangles(op: Op, as: Body[], bs: Body[]): Shape | null {
  if (!hasManifold()) return null;
  const fine = { tolerance: 0.005, angularTolerance: 0.1 };
  const side = (b: Body, sealed: boolean) => { const f = W.flatMesh(b.p); if (f) return f; const m = b.displayMesh({ ...fine, sealed }); return { V: m.vertices, F: m.triangles, loose: true }; };
  // (a thread is meshed on its grid, sealed to what's beside it; when that doesn't close, as for export)
  const r = combine(op, as.map((b) => side(b, true)), bs.map((b) => side(b, true))) ?? combine(op, as.map((b) => side(b, false)), bs.map((b) => side(b, false)));
  if (!r) return null;
  return r.F.length ? fromTriangles(r.V, r.F) : new Compound([]);
}
/** a body with the slivers taken out that a hair between two sides leaves (up to 0.00002 mm wide): the next step loses its way on them */
function smooth(s: Shape): Shape {
  if (!(s instanceof Body) || s.isEmpty) return s;
  const p = W.withoutSlivers(s.p, 2e-5);
  if (!p) return s;
  s.delete();
  return new Body(p);
}
const WORD = { union: "join", cut: "cut", intersect: "meet" } as const;
const TIGHT = (hair: number) => `Something here is ${hair < 0.001 ? "less than 0.001" : `only ${+hair.toPrecision(1)}`} mm out of line with the part, too close to work out. Line the two up exactly, or set them 0.01 mm or more apart`;
/** the least distance by which something of one lot is just out of line with something of the other's, or 0 */
function hairBetween(as: Body[], bs: Body[]): number {
  let least = 0;
  for (const a of as) for (const b of bs) { const [d] = W.hairApart(a.p, b.p); if (d && (!least || d < least)) least = d; }
  return least;
}
/** by their boxes: can't it all be gone? (a part reaching past every tool; a part and a tool well into each other) */
function sticksOut(op: Op, as: Body[], bs: Body[]): boolean {
  const a = unionBox(as.map((x) => x.bbox())), b = unionBox(bs.map((x) => x.bbox())), gap = 1e-3;
  return op === "cut" ? [0, 1, 2].some((k) => a[0][k] < b[0][k] - gap || a[1][k] > b[1][k] + gap) : [0, 1, 2].every((k) => a[0][k] < b[1][k] - gap && b[0][k] < a[1][k] - gap);
}
/** one boolean of two bodies, both left alone; null: nothing left */
function single(op: Op, a: Body, b: Body): Body | null {
  const r = plainBoolean(op, [a], [b]);
  return r instanceof Body && r.faces.length ? r : null;
}
/** a body in two, across the middle of its box and a little off it (so that the cut runs along nothing) */
function halves(b: Body, axis: number, at: number): Body[] {
  const [lo, hi] = b.bbox();
  const { pos, neg } = b.halved({ origin: lo.map((x, k) => x + (hi[k] - x) * (k === axis ? at : 0.5)) as V3, normal: [0, 1, 2].map((k) => (k === axis ? 1 : 0)) as V3, xDir: axis === 0 ? [0, 1, 0] : [1, 0, 0] });
  if (!pos || !neg) throw new Error("won't be halved");
  return [pos, neg];
}
const byTool = (op: Op, axis: number) => (a: Body, b: Body): Body | null => {
  const [g, h] = halves(b, axis, 0.5137);
  if (op !== "intersect") { const m = single(op, a, g); return m && single(op, m, h); }
  const m = single(op, a, g), n = single(op, a, h);
  return m && n ? single("union", m, n) : m ?? n;
};
const byPart = (op: Op, axis: number) => (a: Body, b: Body): Body | null => {
  const [g, h] = halves(a, axis, 0.4871);
  if (op === "union") { const m = single(op, b, g); return m && single(op, m, h); }
  const m = single(op, g, b), n = single(op, h, b);
  return m && n ? single("union", m, n) : m ?? n;
};
/** the tool's halves joined first, then the part to them */
const partLast = (axis: number) => (a: Body, b: Body): Body | null => { const [g, h] = halves(b, axis, 0.5137), m = single("union", a, g); return m && single("union", h, m); };
/** what's round the tool, kept to the part */
const around = (a: Body, b: Body): Body | null => {
  const [lo, hi] = unionBox([a.bbox(), b.bbox()]), box = new Body(W.SmApiCreateBox(lo.map((x) => x - 7) as V3, hi[0] - lo[0] + 16.6, hi[1] - lo[1] + 16.6, hi[2] - lo[2] + 16.6)), rest = single("cut", box, b);
  return rest && single("intersect", rest, a);
};
/** the tool moved the few millionths of a millimetre it's out of line with the part (up to 0.00005 mm in all, a five-hundredth
 *  of what a printer can place): sides that all but meet, meet */
const linedUp = (op: Op) => (a: Body, b: Body): Body | null => {
  let by: V3 = [0, 0, 0];
  for (let k = 0; k < 5; k++) {
    const moved = len(by) ? b.clone().translate(by) as Body : b, [d, x, y, z] = W.hairApart(a.p, moved.p);
    if (!d) return k ? single(op, a, moved) : null;
    by = add(by, [x, y, z]);
    if (!(len([x, y, z]) > 0) || len(by) > 5e-5) break;
  }
  throw new Error("won't line up");
};
/**
 * The same two at another size. SMLib tells what meets from what doesn't by fixed distances, a hundred-thousandth of a millimetre and
 * up, so what it loses its way on it mostly does with the same thing sixteen times as big (what's nearly in one place is well apart
 * then) or a sixteenth (what's a hair apart is in one place). By a power of two, so not a digit is lost on the way there or back.
 */
const resized = (op: Op, k: number) => (a: Body, b: Body): Body | null => { const r = single(op, a.clone().scale(k, [0, 0, 0]) as Body, b.clone().scale(k, [0, 0, 0]) as Body); return r && r.scale(1 / k, [0, 0, 0]) as Body; };
const SIZES = [16, 1 / 4, 1 / 16];
/** the ways that have worked most often first, of those csgfuzz's and copies' refusals were asked in (bench/csgfuzz.ts, bench/copies.ts) */
const WAYS: Record<Op, ((a: Body, b: Body) => Body | null)[]> = {
  cut: [...SIZES.map((k) => resized("cut", k)), byTool("cut", 1), byPart("cut", 1), byTool("cut", 2), byPart("cut", 0), byTool("cut", 0), byPart("cut", 2), around],
  union: [...SIZES.map((k) => resized("union", k)), partLast(1), byTool("union", 1), byPart("union", 1), byPart("union", 2), byTool("union", 0), byPart("union", 0), byTool("union", 2)],
  intersect: [...SIZES.map((k) => resized("intersect", k)), byPart("intersect", 1), byTool("intersect", 1), byTool("intersect", 0), byTool("intersect", 2), byPart("intersect", 0)],
};
const freeform = (b: Body) => b.faces.filter((f) => f.geomType === "BSPLINE_SURFACE").length;
/**
 * A boolean SMLib wouldn't do, a tool at a time, each that's refused in another way: the tool or the part in halves, or
 * what's round the tool kept. What comes of it is only taken when it's sound and points on both bodies' faces are where
 * they must be in it (WASMLib's booleanWitness: worked out from the two bodies alone, before anything was joined or cut).
 */
function anotherWay(op: Op, as: Body[], bs: Body[], why: unknown): Shape {
  const step = (o: Op, a: Body, b: Body): Body | null => {
    let first: unknown = why;
    const points = W.booleanWitness([a.p], [b.p], WORD[o], 8);
    const right = (r: Body | null) => (r ? r.isValid() && r.hasMaterial() && inPlace(o, [a], [b], r) : o !== "union") && W.witnessWrong(r ? r.p : null, points) === 0;
    const hair = W.hairApart(a.p, b.p)[0] > 0, tidy = (r: Body | null) => (r && hair ? smooth(r) as Body : r);
    // (one tool on one part has just been asked for as it is, and would only be refused again)
    if (as.length > 1 || bs.length > 1) try { const r = tidy(single(o, a, b)); if (right(r)) return r; } catch (e) { first = e; }
    // (with a thread cut open in it, or something as winding, each takes seconds: the likeliest, then)
    const ways = freeform(a) + freeform(b) > 24 ? WAYS[o].slice(0, 4) : WAYS[o];
    for (const way of hair ? [linedUp(o), ...ways] : ways) {
      try { const r = tidy(way(a, b)); if (right(r)) return r; r?.delete(); } catch { /* the next, then */ }
    }
    throw first;
  };
  let a: Body = as[0];
  for (const x of as.slice(1)) a = step("union", a, x)!;
  if (op === "intersect") {
    let b = bs[0];
    for (const x of bs.slice(1)) b = step("union", b, x)!;
    return step(op, a, b) ?? new Compound([]);
  }
  for (const x of bs) { const r = step(op, a, x); if (!r) return new Compound([]); a = r; }
  return a === as[0] ? a.clone() : a;
}

/**
 * `as` op `bs`, leaving both alone: one working copy, the others applied to it in turn (SM_API's booleans change
 * their first Brep and use up the second). Several on the left are joined first; several on the right are each cut
 * or joined in turn (SmApiMergeBreps unions a list in one call, but drops pieces of disjoint tools, and its
 * "difference" isn't left-minus-the-rest); an intersection takes the right ones joined.
 */
function plainBoolean(op: Op, as: Body[], bs: Body[]): Shape {
  const first = [...as, ...bs].reduce((n, x) => n + x.heft, 0);
  const apply = (o: Op, a: number, x: Body): number => {
    worked(first);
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
      worked(first);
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
  const wrong = ms.reduce((n, m) => n + (m.wrong ?? 0), 0); return { vertices, normals, triangles, faceGroups, ...(wrong ? { wrong } : {}) };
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
        return outside(W.SmApiCreateSkinPrimitive(counts, all, twist ? 3 : 1, 1).rpResult);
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
    const cs = ontoAxis(this.placed(pl), opts.origin ?? pl.origin, nrm(axis));
    try {
      const p = W.SmApiCreateRotationalSweep(cs, opts.origin ?? pl.origin, axis, opts.angle ?? 360, 1);
      // (all the way round, SMLib makes a solid of each closed skin, the hollows' too: a ring with a hole along it, or
      // half a ring turned into a ball, came with the hollow filled in and its skin inside out. And half way round, the
      // whole part came inside out once in a thousand)
      W.settleRegions(p, true);
      return new Body(p);
    } finally { for (const c of cs) W.destroy(c); }
  }
  wire(pl: Frame): Wire {
    const P = placement(pl);
    const cs = curvesOf(this.b.faces[0].outerWire().edges);
    for (const c of cs) W.SmApiTransform(c, P);
    return new SWire(cs.map((c) => new CEdge(c)));
  }
  faces(pl: Frame): Face[] { return this.b.clone().transform(frameRows(pl), pl.origin).faces; }
}
/** this near the axis (mm) is on it: a hole a fiftieth of a thousandth across is nobody's idea of a hole */
const ON_AXIS = 2e-5;
/**
 * A profile's curves with ends that lie a hair off the axis put on it. A sketch's solver leaves a point some billionths
 * of a millimetre off the line it's held to. SMLib made a pinhole of that, right through the part, or a broken solid of
 * no volume at all, and the next cut stopped it dead. (A line along the axis stays: part of the way round, the two end
 * faces share it.)
 */
function ontoAxis(cs: number[], o: V3, d: V3): number[] {
  const foot = (p: V3) => add(o, scl(d, dot(sub(p, o), d))), off = (p: V3) => len(sub(p, foot(p)));
  return cs.map((c) => {
    const i = W.curveInfo(c), a = off(i.start), b = off(i.end), near = (x: number) => x < ON_AXIS, stray = (x: number) => near(x) && x > 1e-13;
    if (i.closed || !(stray(a) || stray(b))) return c;
    const A = near(a) ? foot(i.start) : i.start, B = near(b) ? foot(i.end) : i.end;
    const n = i.kind === "line" ? W.SmApiCreateLineSegment(A, B) : i.kind === "circle" ? arc3(A, Array.from(W.curveSample(c, [0.5], false)) as V3, B) : W.curveWithEnds(c, A, B);
    W.destroy(c);
    return n;
  });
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
  // (SMLib takes angles from −360° to 360° and refuses the arc outside: one that starts above the middle and runs on past
  // the right-hand side, a keyhole with its slot at the top, was "couldn't work this one out" from v0.16 to v0.27)
  if (e > 360) { a0 -= 360; e -= 360; }
  return W.SmApiCreateArc([cx, cy, 0], r, a0, e);
}
/** the arc from a through m to b, anywhere */
function arc3(a: V3, m: V3, b: V3): number {
  // in the plane of the three points
  const z = nrm(cross(sub(m, a), sub(b, a))), x = perp(z), y = cross(z, x);
  const loc = (p: V3): V2 => [dot(sub(p, a), x), dot(sub(p, a), y)];
  const c = arc2(loc(a), loc(m), loc(b));
  W.SmApiTransform(c, { origin: a, xAxis: x, yAxis: y });
  return c;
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

/** what holds the memory behind some shapes: the bodies faces and edges belong to, what a compound is made of */
function owners(of: Iterable<Topo | null | undefined>): Set<unknown> {
  const out = new Set<unknown>(), mark = (x: Topo) => { if (x instanceof Compound || x instanceof SWire) x.items.forEach(mark); else out.add(x instanceof BFace || x instanceof BEdge ? x.body : x); };
  for (const x of of) if (x) mark(x);
  return out;
}

/** the most triangles made into a solid as they are: each can be a face, some 4 kB of it (engine.ts thins to fewer) */
const MESH_LIMIT = 100_000;
/** a mesh kept as a mesh shows an edge where two of its facets turn by this much (degrees) */
const CREASE = 22;
/** the volume of a closed mesh */
function volumeOf({ V, F }: { V: ArrayLike<number>; F: ArrayLike<number> }): number {
  let v = 0;
  for (let i = 0; i < F.length; i += 3) {
    const a = 3 * F[i], b = 3 * F[i + 1], c = 3 * F[i + 2];
    v += V[a] * (V[b + 1] * V[c + 2] - V[b + 2] * V[c + 1]) - V[a + 1] * (V[b] * V[c + 2] - V[b + 2] * V[c]) + V[a + 2] * (V[b] * V[c + 1] - V[b + 1] * V[c]);
  }
  return v / 6;
}

// ---------------------------------------------------------------- the kernel
export const wasmlib: GeomKernel = {
  name: "wasmlib",
  fell: () => fell,
  track: (on) => { alive = on ? alive ?? [] : null; },
  tidy: (keep, now) => {
    if (!alive) return;
    const wanted = owners(keep), used = owners(now ?? []);
    // (what's kept for undo and later steps keeps what it is, not what's been worked out about it: see `lean`)
    alive = alive.filter((x) => { if (!wanted.has(x)) { x.delete(); return false; } lean(x, used.has(x) ? 32e6 : 0.25e6); return true; });
  },
  within: (f, kept) => {
    const outer = alive, made: Base[] = (alive = []);
    const end = (keep: Iterable<Topo | null | undefined>) => {
      // (something else may have changed what's noted meanwhile, as starting the kernel afresh does: then it's all gone)
      if (alive !== made) return;
      alive = outer;
      const wanted = owners(keep);
      for (const x of made) if (wanted.has(x)) outer?.push(x); else x.delete();
    };
    let r: ReturnType<typeof f>;
    try { r = f(); } catch (e) { end([]); throw e; }
    if (r instanceof Promise) return r.then((v) => { end(kept(v)); return v; }, (e) => { end([]); throw e; }) as typeof r;
    end(kept(r));
    return r;
  },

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
  arc: (a, m, b) => new CEdge(arc3(a, m, b)),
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
    // a face for each flat area, its corners and edges its neighbours' own (WASMLib's brepFromMesh; nothing sewn)
    return F.length / 3 > MESH_LIMIT ? null : fromTriangles(V, withoutNeedles(V, Uint32Array.from(F)));
  },
  meshes: useManifold,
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
      // (a side that's flat, or a cone, is one to sketch on, hollow and round like any other: SMLib skins them all as splines)
      return analytic(outside(W.SmApiCreateSkinPrimitive(sections.map((c) => c.length), sections.flat(), o.ruled ? 1 : 3, 1).rpResult));
    } finally { for (const c of [...cs.flat(), ...made]) W.destroy(c); }
  },
  sweep(profile, spine) {
    // WASMLib's path sweep, the profile kept where it lies: along a line a prism, round an arc a revolve, along other
    // curves SMLib's sweep surface; smooth joins carried on and corners mitred, as OpenCascade's "right corner" pipe.
    // (SMLib's curve sweep on its own moves the profile's first point onto the path.)
    const prof = curvesOf(profile.edges), path = curvesOf(spine.edges);
    try { return new Body(outside(W.sweepPath(prof, path, 1e-5, 0.5))); }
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
  // (SMLib's booleans make pieces of one surface one face themselves; what they leave is the line where a round side's
  // surface starts, when that's out on a side that doesn't go all the way round)
  slim(shape, width) {
    if (!(shape instanceof Body) || shape.isEmpty) return null; const p = W.withoutSlivers(shape.p, width); if (!p) return null; const r = new Body(p), was = shape.volume();
    // (nothing else may have gone with them)
    if (!r.isValid() || Math.abs(r.volume() - was) > 1e-6 * was + width * width * 100) { r.delete(); return null; } return r;
  },
  unify(shape) {
    if (!(shape instanceof Body) || shape.facets || shape.isEmpty) return shape;
    const p = W.seamsAway(shape.p);
    return p ? new Body(p) : shape;
  },
  offsetSolid(shape, d, mode: OffsetMode) {
    try { return new Body(outside(W.SmApiOffsetBrepFull(one(new Compound([shape])).p, d, mode === "intersection" ? 1 : 0, 1))); } catch { return null; }
  },
  draft(shape, faces, dir, angle, neutral) {
    // SMLib has no face draft, but it can extrude a profile with tapered sides: so a prism with all its side faces
    // drafted about one of its caps (a draft feature on a block, a support's slope) is rebuilt that way. Anything else is
    // done wall by wall (../../taper.ts), and null here.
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
    const mesh = text[0] === "~", b = new Body(W.readBrep(unb64(mesh ? text.slice(1) : text), false));
    b.facets = mesh;
    return b;
  },
};

// ---------------------------------------------------------------- shapes from elsewhere
/** a shell's faces, those that hang together by their edges (as the file names them) in a list of their own, the biggest first: one list where
 *  the file doesn't say, or its edges aren't used by two faces each */
function skins(faces: FaceSpec[]): FaceSpec[][] {
  const root = faces.map((_, i) => i), top = (i: number): number => (root[i] === i ? i : (root[i] = top(root[i]))), at = new Map<number | string, number[]>();
  for (let i = 0; i < faces.length; i++) for (const l of faces[i].loops) { if (!l.ids) return [faces]; for (const id of l.ids) { const o = at.get(id); if (o) o.push(i); else at.set(id, [i]); } }
  for (const l of at.values()) { if (l.length !== 2) return [faces]; const [a, b] = [top(l[0]), top(l[1])]; if (a !== b) root[Math.max(a, b)] = Math.min(a, b); }
  const by = new Map<number, FaceSpec[]>(); faces.forEach((f, i) => { const r = top(i); (by.get(r) ?? by.set(r, []).get(r)!).push(f); });
  if (by.size === 1) return [faces];
  const size = (l: FaceSpec[]) => { const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (const f of l) for (const q of f.loops) for (const c of q.curves) for (let i = 0; i < c.P.length; i++) { lo[i % 3] = Math.min(lo[i % 3], c.P[i]); hi[i % 3] = Math.max(hi[i % 3], c.P[i]); } return hi.reduce((s, h, k) => s + (h - lo[k]), 0); };
  return [...by.values()].map((l) => ({ l, s: size(l) })).sort((a, b) => b.s - a.s).map((x) => x.l);
}
/** each solid in a STEP text, built here: its faces made from their surfaces and edges and stitched together (and
 *  their planes, cylinders, cones, spheres and tori found again) */
function fromStep(text: string, tol?: number): Shape {
  const solids = stepSolids(text);
  const bodies: Topo[] = [];
  try {
    for (const { faces, solid, voids } of solids) {
      const [skin, ...more] = solid ? skins(faces) : [faces];
      let body: Shape = madeFromStep(skin, solid, tol);
      // a hollow inside: its shell made a solid of its own and taken away
      for (const v of voids) body = body.cut(madeFromStep(v, true, tol));
      // (one shell in the file, but two skins that only meet at a corner: a hollow cone whose tip reaches the outside. DadCAD
      // wrote those so until v0.28, and read as they are the hollow is a solid too)
      for (const m of more) {
        const piece = madeFromStep(m, true, tol) as Body, inside = piece.faces.every((f) => (body as Body).contains?.(f.pointOnSurface(0.5, 0.5)) ?? false);
        if (inside) body = body.cut(piece); else bodies.push(...parts(piece));
      }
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
function madeFromStep(given: FaceSpec[], solid: boolean, hint?: number): Body {
  let last = "";
  // (faces that go right round something, as most CAD programs write them: with no seam)
  const { faces } = seamed(given);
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
  // (domes and the like that came without a seam get one: `of`, which face each was)
  const { faces: ready, of } = seamed(faces);
  const want = new Set(areasOf), r = W.brepFromFaces(ready, tol, areasOf.length ? { areas: of.flatMap((f, i) => (want.has(f) ? [i] : [])) } : null);
  let b = r.brep;
  if (analytic && r.solid) { try { const a = W.withAnalytics(b); W.destroy(b); b = a; } catch { /* keep the B-splines */ } }
  const areas: number[] = faces.map(() => NaN);
  (r.areas ?? []).forEach((a: number, i: number) => { if (Number.isFinite(a)) areas[of[i]] = (Number.isFinite(areas[of[i]]) ? areas[of[i]] : 0) + a; });
  return { body: new Body(b), solid: r.solid, failed: [...new Set((r.failed as number[]).map((i) => of[i]))], areas: areasOf.length ? areas : [] };
}
/** a shape as STEP (WASMLib's writer), at once */
export function stepBytes(shape: Shape, name = "part"): Uint8Array {
  return new TextEncoder().encode(stepText(parts(shape).map((p) => ({ brep: p.p, name, color: null })), name));
}
/**
 * WASMLib's STEP writer, with a body it would turn to B-splines itself (a face that's no plain shape and no spline: an
 * offset surface, a twisted revolve) turned here first — the same text. Left to the writer, the import of the Autodesk FDM
 * test part (908 faces) never finished in WebAssembly, though each step of it takes half a second called from here, and
 * natively it all does (v0.26.2; the cause isn't found: see ROADMAP's kernel list).
 */
function stepText(items: { brep: number; name: string; color: [number, number, number] | null }[], product: string): string {
  const temps: number[] = [];
  try {
    const ready = items.map((it) => {
      const api = W as any;
      if (api.stepWritable(it.brep)) return it;
      const c = api.SmApiBrepCopy(it.brep);
      temps.push(c);
      api.SmApiTurnToNurbs(c);
      return { ...it, brep: c };
    });
    return W.stepWrite(ready as any, product);
  } finally { for (const c of temps) W.destroy(c as any); }
}

/** load WASMLib (once) and hand back the backend */
export async function loadWasmlib(wasmUrl?: string): Promise<GeomKernel> {
  if (!W) { from = wasmUrl; await start(); }
  return wasmlib;
}
let from: string | undefined;
async function start() {
  const M = await createWASMLib(from ? { locateFile: () => from! } : undefined);
  W = watched(M); fell = null; started++; cylinders.clear(); if (alive) alive = [];
  W.init();
}
/** start the kernel afresh, in memory of its own, after it fell over. Every shape made before is gone with the old one:
 *  whoever keeps any (the engine's results, files read lately) drops them and builds again */
export async function restartWasmlib(): Promise<void> { await start(); }
/** the WASMLib module behind the backend (for profiling) */
export function wasmlibModule(): WASMLib { return W;
}
