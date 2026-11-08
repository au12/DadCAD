// Shape handles for the occt-wasm backend: one class for every kind of shape (as in the OpenCascade backend), each
// owning one arena id. Queries and booleans leave their inputs alone; transforms use up the shape they're called on
// (as replicad's do), so a clone() keeps it.
import type {
  Box3, ChamferSize, Continuity, Edge, EdgeMesh, EdgeType, Face, FaceType, FilletSize, Frame, MeshOptions, Shape,
  ShapeKind, Surface, Topo, TriMesh, UVBounds, V3, Vertex, Wire,
} from "../api";
import {
  HMAX, R, build, dot, f64Of, f64v, heapF32, heapI32, heapU32, i32Of, i32v, idsOf, scratch, u32v, unit, v3Of, withF64,
  withU32,
} from "./core";
import { gridMesh } from "./display";

/**
 * An arena id and how many handles share it: a clone is another handle on the same id (no kernel call, and the same
 * shape as far as isSame goes); the id is released when the last handle is deleted, used up by a transform, or
 * collected without either.
 */
type Ref = { id: number; n: number };
const drop = (r: Ref) => { if (--r.n === 0) { try { R.release(r.id); } catch { /* kernel gone */ } } };
const fin = new FinalizationRegistry<Ref>(drop);

const SURF: Record<string, FaceType> = {
  plane: "PLANE", cylinder: "CYLINDRE", cone: "CONE", sphere: "SPHERE", torus: "TORUS", bezier: "BEZIER_SURFACE",
  bspline: "BSPLINE_SURFACE", revolution: "REVOLUTION_SURFACE", extrusion: "EXTRUSION_SURFACE", offset: "OFFSET_SURFACE",
};
const CURV: Record<string, EdgeType> = {
  line: "LINE", circle: "CIRCLE", ellipse: "ELLIPSE", hyperbola: "HYPERBOLA", parabola: "PARABOLA", bezier: "BEZIER_CURVE",
  bspline: "BSPLINE_CURVE", offset: "OFFSET_CURVE",
};
const box3 = (b: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }): Box3 =>
  [[b.xmin, b.ymin, b.zmin], [b.xmax, b.ymax, b.zmax]];
const RAD = Math.PI / 180;

/** angle (radians) within which two faces' normals along an edge count as a smooth join (set by encodeRegularity) */
let regularityTol = 1e-3;

/** one boolean through booleanOp: with `simplify`, faces and edges left on one surface are merged (as replicad does) */
let noHashes: any = null;
export function boolean(op: 0 | 1 | 2, args: number[], tools: number[], glue = 0, simplify = 1e-3): number {
  noHashes ??= i32v([]);
  const a = u32v(args), t = u32v(tools);
  try {
    const ev = R.booleanOp(op, a, t, glue, 0, simplify, noHashes, 0) as any;
    const id = ev.resultId as number;
    ev.delete();
    return id;
  } finally { a.delete(); t.delete(); }
}

export class Ow implements Shape, Face, Edge, Wire, Vertex {
  /** the arena id (0 once this handle is deleted) */
  id: number;
  private ref: Ref;
  private _k?: ShapeKind;
  private _t?: string;
  private _h?: number;
  private _r?: Float64Array;
  /** a face's seam edges (found once) */
  _seams?: Ow[];

  constructor(id: number | Ref, kind?: ShapeKind) {
    if (typeof id === "number") this.ref = { id, n: 1 };
    else { this.ref = id; id.n++; }
    this.id = this.ref.id;
    if (kind) this._k = kind;
    fin.register(this, this.ref, this);
  }
  get kind(): ShapeKind {
    if (this._k) return this._k;
    let k: ShapeKind = "compound";
    try { const t = R.getShapeType(this.id); if (t !== "shape") k = t as ShapeKind; } catch { /* null */ }
    return (this._k = k);
  }
  get isNull(): boolean { if (!this.id) return true; try { return R.isNull(this.id); } catch { return true; } }
  get hashCode(): number { return (this._h ??= R.hashCode(this.id, HMAX)); }
  isSame(o: Topo): boolean { return R.isSame(this.id, (o as Ow).id); }
  bbox(): Box3 { return box3(R.getBoundingBoxLoose(this.id, true)); }
  exactBbox(): Box3 { return box3(R.getBoundingBox(this.id, false)); }
  clone(): this {
    const c = new Ow(this.ref, this._k) as this;
    c._h = this._h; c._t = this._t; c._r = this._r; c._seams = this._seams;
    return c;
  }
  delete() { if (this.id) { this.id = 0; fin.unregister(this); drop(this.ref); } }
  /** the result of a transform: this handle is used up */
  private moved(id: number): this { const k = this._k; this.delete(); return new Ow(id, k) as this; }
  translate(v: V3): this { return this.moved(R.translate(this.id, v[0], v[1], v[2])); }
  rotate(deg: number, o: V3, a: V3): this { return this.moved(R.rotate(this.id, o[0], o[1], o[2], a[0], a[1], a[2], deg * RAD)); }
  mirror(n: V3, o: V3): this { return this.moved(R.mirror(this.id, o[0], o[1], o[2], n[0], n[1], n[2])); }
  scale(k: number, c: V3): this { return this.moved(R.scale(this.id, c[0], c[1], c[2], k)); }
  transform(q: [V3, V3, V3], t: V3): this {
    const id = withF64([q[0][0], q[0][1], q[0][2], t[0], q[1][0], q[1][1], q[1][2], t[1], q[2][0], q[2][1], q[2][2], t[2]], (m) => R.transform(this.id, m));
    return this.moved(id);
  }
  serialize(): string { return R.toBREP(this.id); }
  meshEdges(o: MeshOptions): EdgeMesh { return edgeMesh(this.id, o.tolerance, false); }

  // ---------------------------------------------------------------- vertex
  get point(): V3 { return v3Of(R.vertexPosition(this.id)); }

  // ---------------------------------------------------------------- edge (and the type of a face)
  get geomType(): any {
    if (this._t) return this._t;
    let t: string;
    try { t = this.kind === "face" ? SURF[R.surfaceType(this.id)] ?? "OTHER_SURFACE" : CURV[R.curveType(this.id)] ?? "OTHER_CURVE"; }
    catch { t = this.kind === "face" ? "OTHER_SURFACE" : "OTHER_CURVE"; }
    return (this._t = t);
  }
  private range(): Float64Array { return (this._r ??= f64Of(R.curveParameters(this.id))); }
  private at(t: number): V3 { return v3Of(R.curvePointAtParam(this.id, t)); }
  get startPoint(): V3 { return this.at(this.range()[0]); }
  get endPoint(): V3 { return this.at(this.range()[1]); }
  get length(): number { return this.kind === "edge" ? R.curveLength(this.id) : R.getLength(this.id); }
  /** (as the OpenCascade backend: `t` runs evenly over the curve's parameter) */
  pointAt(t: number): V3 { const r = this.range(); return this.at(r[0] + (r[1] - r[0]) * t); }
  /** (a unit vector: the OpenCascade backend gives the parameter derivative, which callers normalise) */
  tangentAt(t: number): V3 { const r = this.range(); return v3Of(R.curveTangent(this.id, r[0] + (r[1] - r[0]) * t)); }
  circle() {
    if (this.geomType !== "CIRCLE") return null;
    const cd = R.curveData(this.id) as any;
    try { const p = f64Of(cd.params); return { center: [p[0], p[1], p[2]] as V3, axis: [p[3], p[4], p[5]] as V3, radius: p[9] }; }
    finally { cd.delete(); }
  }
  /** collapsed to a point: an edge with no curve of its own and no length (occt-wasm can't read BRep_Tool::Degenerated) */
  get degenerated(): boolean {
    if (this.geomType !== "OTHER_CURVE") return false;
    try { return R.curveLength(this.id) < 1e-9; } catch { return true; }
  }
  isSeamOf(f: Face): boolean {
    const h = this.hashCode;
    return seamsOf(f as Ow).some((s) => s.hashCode === h && R.isSame(s.id, this.id));
  }
  /** worked out from the faces' normals along the edge (occt-wasm can't read the continuity OpenCascade records) */
  continuity(f1: Face, f2: Face): Continuity {
    const a = (f1 as Ow).id, b = (f2 as Ow).id;
    try {
      if (R.isSame(a, b)) return this.isSeamOf(f1) ? "CN" : "C0";
      const r = this.range(), c = Math.cos(regularityTol);
      for (const s of [0.2, 0.5, 0.8]) {
        const p = this.at(r[0] + (r[1] - r[0]) * s);
        const ua = f64Of(R.uvFromPoint(a, p[0], p[1], p[2])), ub = f64Of(R.uvFromPoint(b, p[0], p[1], p[2]));
        const na = v3Of(R.surfaceNormal(a, ua[0], ua[1])), nb = v3Of(R.surfaceNormal(b, ub[0], ub[1]));
        if (dot(na, nb) < c) return "C0";
      }
      return "G1";
    } catch { return "C0"; }
  }

  // ---------------------------------------------------------------- face
  get center(): V3 { return v3Of(R.getSurfaceCenterOfMass(this.id)); }
  normalAt(at?: V3): V3 {
    let u: number, v: number;
    if (at) { const uv = f64Of(R.uvFromPoint(this.id, at[0], at[1], at[2])); u = uv[0]; v = uv[1]; }
    else { const b = f64Of(R.uvBounds(this.id)); u = (b[0] + b[1]) / 2; v = (b[2] + b[3]) / 2; }
    return v3Of(R.surfaceNormal(this.id, u, v));
  }
  area(): number { return R.getSurfaceArea(this.id); }
  surface(): Surface {
    const type = this.geomType as FaceType;
    if (type !== "PLANE" && type !== "CYLINDRE" && type !== "CONE" && type !== "SPHERE") return { type } as Surface;
    const sd = R.surfaceData(this.id) as any;
    let p: Float64Array, direct: boolean;
    try { p = f64Of(sd.params); direct = sd.isDirect; } finally { sd.delete(); }
    const o: V3 = [p[0], p[1], p[2]], ax: V3 = [p[3], p[4], p[5]];
    if (type === "PLANE") return { type, origin: o, axis: ax, xDir: [p[6], p[7], p[8]] };
    if (type === "CYLINDRE") {
      const b = f64Of(R.uvBounds(this.id));
      // a hole when the face is turned against the cylinder's own frame (its normal then points at the axis)
      const internal = (R.shapeOrientation(this.id) === "reversed") === direct;
      return { type, origin: o, axis: ax, radius: p[9], internal, axialMin: b[2], axialMax: b[3] };
    }
    if (type === "CONE") return { type, origin: o, axis: ax, semiAngle: p[10], refRadius: p[9] };
    return { type, center: o, radius: p[9] };
  }
  get uvBounds(): UVBounds { const b = f64Of(R.uvBounds(this.id)); return { uMin: b[0], uMax: b[1], vMin: b[2], vMax: b[3] }; }
  pointOnSurface(u: number, v: number): V3 {
    const b = f64Of(R.uvBounds(this.id));
    return v3Of(R.pointOnSurface(this.id, b[0] + (b[1] - b[0]) * u, b[2] + (b[3] - b[2]) * v));
  }
  get wires(): Wire[] { return idsOf(R.getSubShapes(this.id, "wire")).map((i) => new Ow(i, "wire")); }
  outerWire(): Wire { return new Ow(R.outerWire(this.id), "wire"); }
  filled(): Face {
    const plane = this.geomType === "PLANE";
    return new Ow(build(() => { const w = R.outerWire(this.id); return plane ? R.makeFace(w) : R.makeFaceOnSurface(this.id, w); }), "face");
  }
  extrude(v: V3): Shape { return new Ow(R.extrude(this.id, v[0], v[1], v[2])); }

  // ---------------------------------------------------------------- body
  get faces(): Face[] { return idsOf(R.getSubShapes(this.id, "face")).map((i) => new Ow(i, "face")); }
  get edges(): Edge[] { return idsOf(R.getSubShapes(this.id, "edge")).map((i) => new Ow(i, "edge")); }
  solids(): Shape[] { return idsOf(R.getSubShapes(this.id, "solid")).map((i) => new Ow(i, "solid")); }
  shells(): Shape[] { return idsOf(R.getSubShapes(this.id, "shell")).map((i) => new Ow(i, "shell")); }
  volume(): number { return R.getVolume(this.id); }
  centerOfMass(): V3 { return v3Of(R.getCenterOfMass(this.id)); }
  /** (occt-wasm only has the full check, surfaces included, whatever `geometry` says) */
  isValid(_geometry = false): boolean { return R.isValid(this.id); }
  hasOpenShell(): boolean { return scratch(() => idsOf(R.getSubShapes(this.id, "shell")).some(openShell)); }
  fuse(o: Shape, opts?: { glue?: boolean }): Shape { return new Ow(boolean(0, [this.id], [(o as Ow).id], opts?.glue ? 1 : 0)); }
  cut(o: Shape): Shape { return new Ow(boolean(1, [this.id], [(o as Ow).id])); }
  intersect(o: Shape): Shape { return new Ow(boolean(2, [this.id], [(o as Ow).id])); }
  fillet(edges: Edge[], size: FilletSize): Shape {
    return perSolid(this, edges, (solid, es) => {
      if (typeof size === "number") return withU32(es.map((e) => e.id), (v) => R.fillet(solid, v, size));
      const keep: number[] = [], a: number[] = [], b: number[] = [];
      for (const e of es) {
        const s = size(e);
        if (s == null) continue;
        keep.push(e.id); a.push(typeof s === "number" ? s : s[0]); b.push(typeof s === "number" ? s : s[1]);
      }
      if (!keep.length) throw new Error("Could not fillet, no edge was selected");
      const v = [u32v(keep), f64v(a), f64v(b)];
      try { return R.filletRadii(solid, v[0], v[1], v[2]); } finally { for (const x of v) x.delete(); }
    });
  }
  chamfer(edges: Edge[], size: ChamferSize): Shape {
    return perSolid(this, edges, (solid, es) => {
      if (typeof size === "number") return withU32(es.map((e) => e.id), (v) => R.chamfer(solid, v, size));
      const keep: number[] = [], a: number[] = [], b: number[] = [], f: number[] = [];
      for (const e of es) {
        const s = size(e);
        if (s == null) continue;
        keep.push(e.id);
        if (typeof s === "number") { a.push(s); b.push(s); f.push(0); }
        else { a.push(s.distances[0]); b.push(s.distances[1]); f.push((s.face as Ow).id); }
      }
      if (!keep.length) throw new Error("Could not chamfer, no edge was selected");
      const v = [u32v(keep), f64v(a), f64v(b), u32v(f)];
      try { return R.chamferDistances(solid, v[0], v[1], v[2], v[3]); } finally { for (const x of v) x.delete(); }
    });
  }
  shell(open: Face[], th: number): Shape {
    return perSolid(this, [], (solid) => withU32(open.map((f) => (f as Ow).id), (v) => R.shell(solid, v, th, 1e-3)));
  }
  split(pl: Frame) {
    const n = unit(pl.normal), o = pl.origin;
    const groups: { pos: number[]; neg: number[]; on: number[] } = { pos: [], neg: [], on: [] };
    // (pieces are kept; the half-space, its face and the splitter's compound go)
    const mark = R.checkpoint();
    let pieces: number[] = [];
    try {
      const hs = R.halfSpace(o[0], o[1], o[2], n[0], n[1], n[2]);
      const face = idsOf(R.getSubShapes(hs, "face"))[0];
      const res = withU32([face], (t) => R.split(this.id, t));
      pieces = R.getShapeType(res) === "solid" ? [R.downcast(res, "solid")] : idsOf(R.getSubShapes(res, "solid"));
    } catch { R.releaseSince(mark); throw new Error("Could not split shape with plane"); }
    const keep = new Set(pieces);
    for (let i = mark, end = R.checkpoint(); i < end; i++) if (!keep.has(i)) R.release(i);
    for (const p of pieces) {
      const b = box3(R.getBoundingBoxLoose(p, true));
      const d = dot([(b[0][0] + b[1][0]) / 2 - o[0], (b[0][1] + b[1][1]) / 2 - o[1], (b[0][2] + b[1][2]) / 2 - o[2]], n);
      (d > 1e-7 ? groups.pos : d < -1e-7 ? groups.neg : groups.on).push(p);
    }
    const as = (g: number[]) => {
      if (!g.length) return null;
      if (g.length === 1) return new Ow(g[0], "solid");
      const c = withU32(g, (v) => R.makeCompound(v));
      for (const p of g) R.release(p);
      return new Ow(c, "compound");
    };
    return { pos: as(groups.pos), neg: as(groups.neg), on: as(groups.on) };
  }
  mesh(o: MeshOptions): TriMesh { return triMesh(this.id, o.tolerance, o.angularTolerance); }
  /** as mesh, except big untrimmed spline faces (a thread's flank), which are sampled on a grid (see display.ts) */
  displayMesh(o: MeshOptions): TriMesh { return gridMesh(this.id, o.tolerance, o.angularTolerance, triMesh) ?? this.mesh(o); }
  /** edges from the triangulation the view mesh just made (curves sampled where there is none), seams marked */
  displayEdges(o: MeshOptions): EdgeMesh { return edgeMesh(this.id, o.tolerance, true); }
  /** continuity is worked out on asking (see Edge.continuity): this sets the angle it allows */
  encodeRegularity(tolerance: number) { regularityTol = tolerance; }
}
export const wrap = (id: number, kind?: ShapeKind) => new Ow(id, kind);
export const un = (x: Topo) => (x as Ow).id;

/**
 * A fillet, chamfer or shell on each solid: occt-wasm's take one solid, where OpenCascade's builders take any shape
 * (a boolean's result is a compound). A compound with several solids gets the operation on each solid that has
 * edges in the list.
 */
function perSolid(s: Ow, edges: Edge[], fn: (solid: number, edges: Ow[]) => number): Shape {
  const es = edges as Ow[];
  if (s.kind === "solid") return new Ow(fn(s.id, es));
  return new Ow(build(() => {
    const solids = idsOf(R.getSubShapes(s.id, "solid"));
    if (solids.length <= 1) return fn(solids[0] ?? s.id, es);
    const parts = solids.map((sol) => {
      if (!es.length) return fn(sol, es);
      const hs = new Set(i32Of(R.subShapeHashes(sol, "edge", HMAX)));
      const mine = es.filter((e) => hs.has(e.hashCode));
      return mine.length ? fn(sol, mine) : sol;
    });
    return withU32(parts, (v) => R.makeCompound(v));
  }));
}

// ---------------------------------------------------------------- seams
/** the edges a face meets on both sides (each met twice going round its wires): fresh ids, the caller frees them */
function seamIds(face: number): number[] {
  const out: number[] = [];
  for (const w of idsOf(R.iterShapes(face))) {
    const es = idsOf(R.iterShapes(w));
    if (es.length === R.subShapeCount(w, "edge")) continue;
    const seen = new Map<number, number[]>();
    for (const e of es) {
      const h = R.hashCode(e, HMAX), l = seen.get(h);
      if (!l) seen.set(h, [e]);
      else if (l.some((x) => R.isSame(x, e))) out.push(e);
      else l.push(e);
    }
  }
  return out;
}
function seamsOf(f: Ow): Ow[] {
  if (f._seams) return f._seams;
  if (f.geomType === "PLANE") return (f._seams = []);
  const mark = R.checkpoint();
  const ids = seamIds(f.id), keep = new Set(ids);
  for (let i = mark, end = R.checkpoint(); i < end; i++) if (!keep.has(i)) R.release(i);
  return (f._seams = ids.map((i) => new Ow(i, "edge")));
}
/**
 * BRep_Tool::IsClosed's question for a shell: is every edge met an even number of times going round its faces' wires
 * (seams twice by their own face), collapsed edges aside? (occt-wasm's edgeToFaceMap would answer it too, but it
 * takes minutes on a shell of thousands of faces.)
 */
function openShell(sh: number): boolean {
  const odd = new Map<number, number[]>();
  for (const f of idsOf(R.getSubShapes(sh, "face"))) for (const w of idsOf(R.iterShapes(f))) for (const e of idsOf(R.iterShapes(w))) {
    const h = R.hashCode(e, HMAX), l = odd.get(h);
    const i = l ? l.findIndex((x) => R.isSame(x, e)) : -1;
    if (i >= 0) { l!.splice(i, 1); if (!l!.length) odd.delete(h); }
    else if (l) l.push(e);
    else odd.set(h, [e]);
  }
  for (const l of odd.values()) for (const e of l) if (!(R.curveType(e) === "other" && R.curveLength(e) < 1e-9)) return true;
  return false;
}

// ---------------------------------------------------------------- meshing
/** triangles, one group per face in face order (a face the mesher left out gets an empty group) */
function triMesh(id: number, tol: number, ang: number): TriMesh {
  const raw = R.meshShape(id, tol, ang) as any;
  let vertices: Float32Array, normals: Float32Array, triangles: Uint32Array, g: Int32Array;
  try {
    vertices = heapF32(raw.getPositionsPtr(), raw.positionCount).slice();
    normals = heapF32(raw.getNormalsPtr(), raw.normalCount).slice();
    triangles = heapU32(raw.getIndicesPtr(), raw.indexCount).slice();
    g = heapI32(raw.getFaceGroupsPtr(), raw.faceGroupCount).slice();
  } finally { raw.delete(); }
  const n = g.length / 3, nf = R.subShapeCount(id, "face");
  const faceGroups: { start: number; count: number }[] = [];
  if (n === nf) for (let i = 0; i < n; i++) faceGroups.push({ start: g[3 * i], count: g[3 * i + 1] });
  else {
    // line the groups up with the faces by their hashes
    const hs = i32Of(R.subShapeHashes(id, "face", HMAX));
    let j = 0;
    for (let i = 0; i < hs.length; i++) {
      if (j < n && g[3 * j + 2] === hs[i]) { faceGroups.push({ start: g[3 * j], count: g[3 * j + 1] }); j++; }
      else faceGroups.push({ start: j < n ? g[3 * j] : triangles.length, count: 0 });
    }
  }
  return { vertices, normals, triangles, faceGroups };
}

/**
 * Edges as line segments, one group per edge in edge order (a collapsed edge gets an empty group). occt-wasm's
 * wireframe gives a polyline per edge: the polygon the last mesh left on it where there is one (so the lines sit on
 * the view's triangles), else the curve sampled to the chord tolerance. With `withSeams`, also which edges are seams.
 */
function edgeMesh(id: number, tol: number, withSeams: boolean): EdgeMesh {
  const raw = R.wireframe(id, tol, 1) as any;
  let g: Int32Array, lines: Float32Array;
  const spans: number[] = [];
  try {
    const pts = heapF32(raw.getPointsPtr(), raw.pointCount);
    g = heapI32(raw.getEdgeGroupsPtr(), raw.edgeGroupCount).slice();
    // segments: n - 1 per edge of n points
    let segs = 0;
    for (let i = 0; i < g.length; i += 3) segs += Math.max(0, g[i + 1] / 3 - 1);
    lines = new Float32Array(segs * 6);
    let k = 0;
    for (let i = 0; i < g.length; i += 3) {
      const s = g[i], np = g[i + 1] / 3;
      spans.push(k / 3);
      for (let p = 0; p + 1 < np; p++) {
        const a = s + 3 * p;
        lines[k++] = pts[a]; lines[k++] = pts[a + 1]; lines[k++] = pts[a + 2];
        lines[k++] = pts[a + 3]; lines[k++] = pts[a + 4]; lines[k++] = pts[a + 5];
      }
    }
    spans.push(k / 3);
  } finally { raw.delete(); }
  const n = g.length / 3, ne = R.subShapeCount(id, "edge");
  const edgeGroups: { start: number; count: number }[] = [];
  let hs: Int32Array | null = null;
  if (n === ne) for (let i = 0; i < n; i++) edgeGroups.push({ start: spans[i], count: spans[i + 1] - spans[i] });
  else {
    hs = i32Of(R.subShapeHashes(id, "edge", HMAX));
    let j = 0;
    for (let i = 0; i < hs.length; i++) {
      if (j < n && g[3 * j + 2] === hs[i]) { edgeGroups.push({ start: spans[j], count: spans[j + 1] - spans[j] }); j++; }
      else edgeGroups.push({ start: spans[j], count: 0 });
    }
  }
  if (!withSeams) return { lines, edgeGroups };
  return { lines, edgeGroups, seams: seamFlags(id, hs) };
}

/**
 * For each edge (in edge order): is it a seam of a face (met twice going round that face)? Only round faces can have
 * one. Left out (null) on shapes with more than 3000 edges, as the OpenCascade backend leaves it.
 */
function seamFlags(id: number, hs: Int32Array | null): boolean[] | null {
  return scratch(() => {
    hs ??= i32Of(R.subShapeHashes(id, "edge", HMAX));
    if (hs.length > 3000) return null;
    const seams = new Set<number>();
    for (const f of idsOf(R.getSubShapes(id, "face"))) {
      if (R.surfaceType(f) === "plane") continue;
      for (const e of seamIds(f)) seams.add(R.hashCode(e, HMAX));
    }
    return Array.from(hs, (h) => seams.has(h));
  });
}
