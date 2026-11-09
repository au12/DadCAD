// The OpenCascade backend: the geometry kernel interface (../api.ts) on OpenCascade, through replicad and the raw
// OpenCascade classes where replicad doesn't reach. This is the only place in DadCAD that knows about either.
import * as R from "replicad";
import type {
  Box3, ChamferSize, Closest, Continuity, Edge, EdgeMesh, Face, FilletSize, Frame, GeomKernel, MeshOptions, OffsetMode,
  Pen, Profile, Shape, ShapeKind, StepItem, Surface, Topo, TriMesh, UVBounds, V2, V3, Vertex, Wire,
} from "../api";
import { BALL_TURN } from "../api";
import { fixWinding, readTriangles, weld } from "../../../mesh2solid/mesh";
import { gridMesh, fastEdges } from "./display";

let oc: any = null;
/** the OpenCascade module (for the few places that build B-reps by hand: mesh import) */
export const getOC = () => oc;

// ---------------------------------------------------------------- topology in linear time
// replicad's shape.faces and shape.edges drop repeats by comparing every new sub-shape with every one found so far
// (IsSame, pairwise): quadratic, and many seconds on a knurl or a thread with thousands of faces and edges. These
// return exactly the same list, in the same order (first time each is met), but find repeats through a hash.
function* fastTopo(shape: any, kind: "face" | "edge"): Generator<any> {
  const en = oc.TopAbs_ShapeEnum;
  const ex = new oc.TopExp_Explorer(shape, kind === "face" ? en.TopAbs_FACE : en.TopAbs_EDGE, en.TopAbs_SHAPE);
  const buckets = new Map<number, any[]>();
  try {
    while (ex.More()) {
      const item = ex.Current();
      const h = oc.ReplicadShapeHasher.HashCode(item, R.HASH_CODE_MAX) as number;
      let b = buckets.get(h);
      if (!b) buckets.set(h, (b = []));
      if (!b.some((s) => s.IsSame(item))) {
        b.push(item);
        yield kind === "face" ? oc.TopoDS.Face(item) : oc.TopoDS.Edge(item);
      }
      ex.Next();
    }
  } finally { ex.delete(); }
}
let fastTopoOn = false;
function installFastTopology() {
  if (fastTopoOn) return;
  fastTopoOn = true;
  const proto = (R as any).Shape.prototype;
  Object.defineProperty(proto, "faces", { configurable: true, get() { return Array.from(fastTopo(this.wrapped, "face"), (f) => new R.Face(f)); } });
  Object.defineProperty(proto, "edges", { configurable: true, get() { return Array.from(fastTopo(this.wrapped, "edge"), (e) => new R.Edge(e)); } });
}

// ---------------------------------------------------------------- handles
const KINDS: Record<string, ShapeKind> = {
  TopAbs_COMPOUND: "compound", TopAbs_COMPSOLID: "compsolid", TopAbs_SOLID: "solid", TopAbs_SHELL: "shell",
  TopAbs_FACE: "face", TopAbs_WIRE: "wire", TopAbs_EDGE: "edge", TopAbs_VERTEX: "vertex",
};
const tup = (v: any): V3 => { const t = v.toTuple() as V3; v.delete?.(); return t; };
const xyz = (p: any): V3 => [p.X(), p.Y(), p.Z()];

/** one wrapper for every kind of shape: the interface types say which members make sense for which kind */
class Occ implements Shape, Face, Edge, Wire, Vertex {
  constructor(public r: any) {}
  get kind(): ShapeKind {
    const t = this.r.wrapped.ShapeType();
    for (const [k, v] of Object.entries(KINDS)) if (t === oc.TopAbs_ShapeEnum[k]) return v;
    return "compound";
  }
  get isNull(): boolean { try { return !!this.r.isNull; } catch { return true; } }
  get hashCode(): number { return this.r.hashCode; }
  isSame(o: Topo): boolean { return this.r.isSame((o as Occ).r); }
  bbox(): Box3 { return boundsOf(this.r.wrapped, false); }
  clone(): this { return new Occ(this.r.clone()) as this; }
  delete() { this.r.delete?.(); }
  translate(v: V3): this { return new Occ(this.r.translate(v)) as this; }
  rotate(deg: number, origin: V3, axis: V3): this { return new Occ(this.r.rotate(deg, origin, axis)) as this; }
  mirror(normal: V3, origin: V3): this { return new Occ(this.r.mirror(normal, origin)) as this; }
  scale(k: number, c: V3): this { return new Occ(this.r.scale(k, c)) as this; }
  transform(q: [V3, V3, V3], t: V3): this {
    const T = new oc.gp_Trsf();
    T.SetValues(q[0][0], q[0][1], q[0][2], t[0], q[1][0], q[1][1], q[1][2], t[1], q[2][0], q[2][1], q[2][2], t[2]);
    const op = new oc.BRepBuilderAPI_Transform(this.r.wrapped, T, true, false);
    const out = R.cast(op.Shape());
    T.delete(); op.delete();
    return new Occ(out) as this;
  }
  serialize(): string { return this.r.serialize(); }
  meshEdges(o: MeshOptions): EdgeMesh { return this.r.meshEdges({ tolerance: o.tolerance, angularTolerance: o.angularTolerance }); }

  // ---------------------------------------------------------------- vertex
  get point(): V3 { return this.r.asTuple() as V3; }

  // ---------------------------------------------------------------- edge
  get geomType(): any { return this.r.geomType; }
  get startPoint(): V3 { return tup(this.r.startPoint); }
  get endPoint(): V3 { return tup(this.r.endPoint); }
  get length(): number { return this.r.length; }
  pointAt(t: number): V3 { return tup(this.r.pointAt(t)); }
  tangentAt(t: number): V3 { return tup(this.r.tangentAt(t)); }
  circle() {
    if (this.r.geomType !== "CIRCLE") return null;
    const ad = this.r._geomAdaptor();
    try {
      const c = ad.Circle(), ax = c.Axis();
      return { center: xyz(c.Location()), axis: xyz(ax.Direction()), radius: c.Radius() as number };
    } finally { ad.delete?.(); }
  }
  get degenerated(): boolean { return oc.BRep_Tool.Degenerated(this.r.wrapped); }
  isSeamOf(f: Face): boolean { return oc.BRep_Tool.IsClosed(this.r.wrapped, (f as Occ).r.wrapped); }
  continuity(f1: Face, f2: Face): Continuity {
    const c = oc.BRep_Tool.Continuity(this.r.wrapped, (f1 as Occ).r.wrapped, (f2 as Occ).r.wrapped);
    const S = oc.GeomAbs_Shape;
    for (const k of ["C0", "G1", "C1", "G2", "C2", "C3", "CN"] as Continuity[]) if (c === S[`GeomAbs_${k}`]) return k;
    return "C0";
  }

  // ---------------------------------------------------------------- face
  get center(): V3 { return tup(this.r.center); }
  normalAt(at?: V3): V3 { return tup(at ? this.r.normalAt(at) : this.r.normalAt()); }
  area(): number { return R.measureArea(this.r); }
  surface(): Surface {
    const type = this.r.geomType;
    if (type !== "PLANE" && type !== "CYLINDRE" && type !== "CONE" && type !== "SPHERE") return { type } as Surface;
    const ad = this.r._geomAdaptor();
    try {
      if (type === "PLANE") {
        const p = ad.Plane(), ax = p.Axis(), pos = p.Position();
        return { type, origin: xyz(ax.Location()), axis: xyz(ax.Direction()), xDir: xyz(pos.XDirection()) };
      }
      if (type === "CYLINDRE") {
        const c = ad.Cylinder(), ax = c.Axis();
        const { vMin, vMax } = this.r.UVBounds as UVBounds;
        // a hole when the face is turned against the cylinder's own frame (its normal then points at the axis)
        const internal = (this.r.orientation === "backward") === c.Position().Direct();
        return { type, origin: xyz(ax.Location()), axis: xyz(ax.Direction()), radius: c.Radius(), internal, axialMin: vMin, axialMax: vMax };
      }
      if (type === "CONE") {
        const c = ad.Cone(), ax = c.Axis();
        return { type, origin: xyz(ax.Location()), axis: xyz(ax.Direction()), semiAngle: c.SemiAngle(), refRadius: c.RefRadius() };
      }
      const s = ad.Sphere();
      return { type, center: xyz(s.Location()), radius: s.Radius() };
    } finally { ad.delete?.(); }
  }
  get uvBounds(): UVBounds { return this.r.UVBounds; }
  pointOnSurface(u: number, v: number): V3 { return tup(this.r.pointOnSurface(u, v)); }
  get wires(): Wire[] { return (this.r.wires ?? []).map((w: any) => new Occ(w)); }
  outerWire(): Wire { return new Occ(this.r.clone().outerWire()); }
  filled(): Face { return new Occ(R.makeFace(this.r.clone().outerWire())); }
  extrude(v: V3): Shape { return new Occ(R.basicFaceExtrusion(this.r, new R.Vector(v))); }

  // ---------------------------------------------------------------- shape
  get faces(): Face[] { return this.r.faces.map((f: any) => new Occ(f)); }
  get edges(): Edge[] { return this.r.edges.map((e: any) => new Occ(e)); }
  solids(): Shape[] { return explore(this.r.wrapped, "TopAbs_SOLID").map((s) => new Occ(R.cast(oc.TopoDS.Solid(s)))); }
  shells(): Shape[] { return explore(this.r.wrapped, "TopAbs_SHELL").map((s) => new Occ(R.cast(oc.TopoDS.Shell(s)))); }
  volume(): number { return R.measureVolume(this.r); }
  centerOfMass(): V3 { return R.measureShapeVolumeProperties(this.r).centerOfMass as V3; }
  exactBbox(): Box3 { return boundsOf(this.r.wrapped, true); }
  isValid(geometry = false): boolean {
    const an = new oc.BRepCheck_Analyzer(this.r.wrapped, geometry, false);
    try { return an.IsValid(); } finally { an.delete?.(); }
  }
  hasOpenShell(): boolean {
    const en = oc.TopAbs_ShapeEnum;
    const ex = new oc.TopExp_Explorer(this.r.wrapped, en.TopAbs_SHELL, en.TopAbs_SHAPE);
    try { for (; ex.More(); ex.Next()) if (!oc.BRep_Tool.IsClosed(ex.Current())) return true; return false; } finally { ex.delete?.(); }
  }
  fuse(o: Shape, opts?: { glue?: boolean }): Shape { return new Occ(opts?.glue ? this.r.fuse((o as Occ).r, { optimisation: "commonFace" }) : this.r.fuse((o as Occ).r)); }
  cut(o: Shape): Shape { return new Occ(this.r.cut((o as Occ).r)); }
  intersect(o: Shape): Shape { return new Occ(this.r.intersect((o as Occ).r)); }
  fillet(edges: Edge[], size: FilletSize): Shape {
    const list = edges.map((e) => (e as Occ).r);
    if (typeof size === "number") return new Occ(this.r.fillet(size, (e: any) => e.inList(list)));
    return new Occ(this.r.fillet((e: any) => (list.some((x) => x.isSame(e)) ? size(new Occ(e)) : null)));
  }
  chamfer(edges: Edge[], size: ChamferSize): Shape {
    const list = edges.map((e) => (e as Occ).r);
    if (typeof size === "number") return new Occ(this.r.chamfer(size, (e: any) => e.inList(list)));
    return new Occ(this.r.chamfer((e: any) => {
      if (!list.some((x) => x.isSame(e))) return null;
      const s = size(new Occ(e));
      if (s == null || typeof s === "number") return s;
      const f = (s.face as Occ).r;
      return { distances: s.distances, selectedFace: (ff: any) => ff.inList([f]) };
    }));
  }
  shell(open: Face[], th: number): Shape { const l = open.map((f) => (f as Occ).r); return new Occ(this.r.shell(th, (fi: any) => fi.inList(l))); }
  split(pl: Frame) {
    const res: any = this.r.split(new R.Plane(pl.origin, pl.xDir, pl.normal));
    const w = (x: any) => (x ? new Occ(x) : null);
    return { pos: w(res.positive), neg: w(res.negative), on: w(res.on) };
  }
  mesh(o: MeshOptions): TriMesh { return this.r.mesh({ tolerance: o.tolerance, angularTolerance: o.angularTolerance }); }
  displayMesh(o: MeshOptions): TriMesh { return gridMesh(this.r, o.tolerance, o.angularTolerance) ?? this.mesh(o); }
  displayEdges(o: MeshOptions): EdgeMesh { return fastEdges(this.r, o.tolerance, o.angularTolerance) ?? this.meshEdges(o); }
  encodeRegularity(tol: number) { oc.BRepLib.EncodeRegularity(this.r.wrapped, tol); }
}
const wrap = (r: any) => new Occ(r);
const un = (x: Topo) => (x as Occ).r;
/**
 * The replicad shape inside a handle — only for mesh import's B-rep reconstruction (mesh2solid/brep.ts, rebuild.ts),
 * which builds OpenCascade shapes from fitted surfaces directly and ports with this backend.
 */
export const replicadOf = (s: Topo): any => (s as Occ).r;

function explore(shape: any, kind: string): any[] {
  const en = oc.TopAbs_ShapeEnum;
  const ex = new oc.TopExp_Explorer(shape, en[kind], en.TopAbs_SHAPE);
  const out: any[] = [];
  try { for (; ex.More(); ex.Next()) out.push(ex.Current()); } finally { ex.delete(); }
  return out;
}
/** box round a shape: from its triangulation where it has one (replicad's optimal box is very slow on threads), or exact */
function boundsOf(s: any, exact: boolean): Box3 {
  const box = new oc.Bnd_Box();
  if (exact) oc.BRepBndLib.AddOptimal(s, box, false, false); else oc.BRepBndLib.Add(s, box, true);
  const mn = box.CornerMin(), mx = box.CornerMax();
  const out: Box3 = [[mn.X(), mn.Y(), mn.Z()], [mx.X(), mx.Y(), mx.Z()]];
  mn.delete?.(); mx.delete?.(); box.delete();
  return out;
}
/** a shape the offset gave back (a shell, or a compound of them) closed into a solid */
function asSolid(sh: any): any {
  let inner = R.cast(sh) as any;
  if (inner.wrapped.ShapeType() !== oc.TopAbs_ShapeEnum.TopAbs_SOLID) {
    const mk = new oc.BRepBuilderAPI_MakeSolid();
    for (const s of explore(inner.wrapped, "TopAbs_SHELL")) mk.Add(oc.TopoDS.Shell(s));
    inner = R.cast(mk.Solid()); mk.delete();
  }
  return inner;
}

// ---------------------------------------------------------------- 2D
class Prof implements Profile {
  constructor(public d: any) {}
  fuse(o: Profile) { return new Prof(this.d.fuse((o as Prof).d)); }
  cut(o: Profile) { return new Prof(this.d.cut((o as Prof).d)); }
  intersect(o: Profile) { return new Prof(this.d.intersect((o as Prof).d)); }
  translate(x: number, y: number) { return new Prof(this.d.translate(x, y)); }
  rotate(deg: number, center?: V2) { return new Prof(center ? this.d.rotate(deg, center) : this.d.rotate(deg)); }
  offset(dist: number, join: "round" | "miter" | "bevel") { return new Prof(this.d.offset(dist, { lineJoinType: join })); }
  bounds(): [V2, V2] { return this.d.boundingBox.bounds; }
  private on(pl: Frame) { return this.d.sketchOnPlane(new R.Plane(pl.origin, pl.xDir, pl.normal)); }
  extrude(pl: Frame, h: number, opts: { twist?: number; direction?: V3; taper?: number } = {}): Shape {
    const o: any = {};
    if (opts.twist) o.twistAngle = opts.twist;
    if (opts.direction) o.extrusionDirection = opts.direction;
    if (opts.taper != null) o.extrusionProfile = { profile: "linear", endFactor: opts.taper };
    return wrap(Object.keys(o).length ? this.on(pl).extrude(h, o) : this.on(pl).extrude(h));
  }
  revolve(pl: Frame, axis: V3, opts: { origin?: V3; angle?: number } = {}): Shape {
    const o: any = {};
    if (opts.origin) o.origin = opts.origin;
    if (opts.angle != null) o.angle = opts.angle;
    return wrap(Object.keys(o).length ? this.on(pl).revolve(axis, o) : this.on(pl).revolve(axis));
  }
  wire(pl: Frame): Wire { return wrap(this.on(pl).wire); }
  faces(pl: Frame): Face[] {
    const sk = this.on(pl);
    return (sk.sketches ? sk.sketches.map((s: any) => s.face()) : [sk.face()]).map(wrap);
  }
}
class OPen implements Pen {
  constructor(private p: any) {}
  lineTo(q: V2) { return new OPen(this.p.lineTo(q)); }
  hLine(dx: number) { return new OPen(this.p.hLine(dx)); }
  hLineTo(x: number) { return new OPen(this.p.hLineTo(x)); }
  arcTo(end: V2, mid: V2) { return new OPen(this.p.threePointsArcTo(end, mid)); }
  bezierTo(end: V2, c1: V2, c2: V2) { return new OPen(this.p.cubicBezierCurveTo(end, c1, c2)); }
  close(): Profile { return new Prof(this.p.close()); }
}

// ---------------------------------------------------------------- distances
// one distance tool, loaded with each pair in turn (making one per query costs more than the query, on small shapes)
let dss: any = null;
function closest(a: any, b: any): Closest | null {
  dss ??= new oc.BRepExtrema_DistShapeShape();
  try {
    dss.LoadS1(a); dss.LoadS2(b); dss.Perform();
    if (!dss.IsDone() || dss.NbSolution() < 1) return null;
    const p = dss.PointOnShape1(1), q = dss.PointOnShape2(1);
    const out = { d: dss.Value() as number, p1: xyz(p), p2: xyz(q) };
    p.delete?.(); q.delete?.();
    return out;
  } catch { return null; }
}
const asTopo = (x: Topo | V3) => (Array.isArray(x) ? R.makeVertex(x as V3) : un(x as Topo));

// ---------------------------------------------------------------- the kernel
let ioSeq = 0;
function readBrepFile(bytes: Uint8Array): any {
  const name = `/import_${++ioSeq}.brep`;
  oc.FS.writeFile(name, bytes);
  const shape = new oc.TopoDS_Shape();
  let ok = false;
  try { ok = oc.BinTools.Read(shape, name, new oc.Message_ProgressRange()); } finally { try { oc.FS.unlink(name); } catch { /* */ } }
  if (!ok || shape.IsNull()) throw new Error("Couldn't read the rebuilt solid");
  return R.cast(shape);
}

export const occt: GeomKernel = {
  name: "occt",

  box: (w, d, h) => wrap(R.makeBaseBox(w, d, h)),
  boxBetween: (p0, p1) => wrap(R.makeBox(p0, p1)),
  cylinder: (r, h, base, dir) => wrap(base || dir ? R.makeCylinder(r, h, base ?? [0, 0, 0], dir ?? [0, 0, 1]) : R.makeCylinder(r, h)),
  sphere: (r) => wrap(R.makeSphere(r)).transform(BALL_TURN, [0, 0, 0]),
  ellipsoid: (a, b, c) => wrap(R.makeEllipsoid(a, b, c)),

  vertex: (p) => wrap(R.makeVertex(p)),
  line: (a, b) => wrap(R.makeLine(a, b)),
  circle: (r, c, n) => wrap(R.makeCircle(r, c, n)),
  arc: (a, m, b) => wrap(R.makeThreePointArc(a, m, b)),
  bezier: (pts) => wrap(R.makeBezierCurve(pts)),
  helix: (pitch, h, r, c, dir, left) => wrap(R.makeHelix(pitch, h, r, c, dir, left)),
  wire: (edges) => wrap(R.assembleWire(edges.map(un))),

  polygon: (pts) => wrap(R.makePolygon(pts)),
  planarFace: (outer, holes = []) => wrap(R.makeFace(un(outer), holes.map(un))),
  solidFromFaces: (faces) => wrap(R.makeSolid(faces.map(un))),
  polyhedron,
  meshSolid,
  compound(shapes) {
    const b = new oc.TopoDS_Builder(), c = new oc.TopoDS_Compound();
    b.MakeCompound(c);
    for (const s of shapes) b.Add(c, un(s).wrapped);
    b.delete();
    return wrap(R.cast(c));
  },

  pen: (start) => new OPen(R.draw(start)),
  circle2: (r) => new Prof(R.drawCircle(r)),
  rect: (w, h) => new Prof(R.drawRectangle(w, h)),
  roundedRect: (w, h, r) => new Prof(R.drawRoundedRectangle(w, h, r)),
  regularPolygon: (r, n) => new Prof(R.drawPolysides(r, n)),
  ellipse2: (rx, ry) => new Prof(R.drawEllipse(rx, ry)),
  interpolated: (pts, tolerance) => new Prof(R.drawPointsInterpolation(pts, { tolerance }, { closeShape: true })),

  loft: (wires, opts) => wrap(R.loft(wires.map(un), { ruled: opts.ruled })),
  sweep: (profile, spine, opts) => wrap(R.genericSweep(un(profile), un(spine), { frenet: opts.frenet, transitionMode: "right" } as any, false)),
  prism(edge, v) {
    const vec = new oc.gp_Vec(v[0], v[1], v[2]);
    const mk = new oc.BRepPrimAPI_MakePrism(un(edge).wrapped, vec, false, true);
    const out = R.cast(mk.Shape());
    mk.delete(); vec.delete();
    return wrap(out);
  },
  booleanMany(kind, base, tools, opts) {
    const args = new oc.NCollection_List_TopoDS_Shape(); args.Append(un(base).wrapped);
    const tl = new oc.NCollection_List_TopoDS_Shape(); for (const t of tools) tl.Append(un(t).wrapped);
    const op = kind === "cut" ? new oc.BRepAlgoAPI_Cut() : new oc.BRepAlgoAPI_Fuse();
    const pr = new oc.Message_ProgressRange();
    try {
      op.SetArguments(args); op.SetTools(tl);
      op.Build(pr);
      if (!op.IsDone() || op.HasErrors()) return null;
      if (opts?.simplify) op.SimplifyResult(true, true, 0.001);
      return wrap(R.cast(op.Shape()));
    } catch { return null; } finally { op.delete(); pr.delete(); args.delete(); tl.delete(); }
  },
  section(a, b) {
    const sec = new oc.BRepAlgoAPI_Section(un(a).wrapped, un(b).wrapped, true);
    const out = sec.IsDone() ? R.cast(sec.Shape()) as any : null;
    sec.delete();
    return out && (out.edges?.length ?? 0) > 0 ? wrap(out) : null;
  },
  imprint(shape, edges) {
    try {
      const args = new oc.NCollection_List_TopoDS_Shape(); args.Append(un(shape).wrapped);
      const tl = new oc.NCollection_List_TopoDS_Shape(); tl.Append(un(edges).wrapped);
      const sp = new oc.BRepAlgoAPI_Splitter(); sp.SetArguments(args); sp.SetTools(tl); sp.Build();
      const out = sp.HasErrors() ? null : (R.cast(sp.Shape()) as any);
      sp.delete(); args.delete(); tl.delete();
      if (!out) return null;
      const solids = out.wrapped.ShapeType() === oc.TopAbs_ShapeEnum.TopAbs_SOLID ? [out] : explore(out.wrapped, "TopAbs_SOLID").map((s) => R.cast(oc.TopoDS.Solid(s)));
      return solids.length === 1 ? wrap(solids[0]) : null;
    } catch { return null; }
  },
  unify(shape) {
    try {
      const up = new oc.ShapeUpgrade_UnifySameDomain(un(shape).wrapped, true, true, false);
      up.Build();
      const out = R.cast(up.Shape());
      up.delete();
      return wrap(out);
    } catch { return null; }
  },
  offsetSolid(shape, distance, mode: OffsetMode, tolerance = 1e-3) {
    const off = new oc.BRepOffsetAPI_MakeOffsetShape(), pr = new oc.Message_ProgressRange();
    const s = un(shape).wrapped, M = oc.BRepOffset_Mode.BRepOffset_Skin, J = oc.GeomAbs_JoinType;
    try {
      if (mode === "simple") off.PerformBySimple(s, distance);
      else if (mode === "arc") off.PerformByJoin(s, distance, tolerance, M, true, false, J.GeomAbs_Arc, true, pr);
      else if (mode === "intersection") off.PerformByJoin(s, distance, tolerance, M, false, false, J.GeomAbs_Intersection, true, pr);
      else off.PerformByJoin(s, distance, tolerance, M, false, false, J.GeomAbs_Arc, false, pr);
      if (!off.IsDone()) return null;
      return wrap(asSolid(off.Shape()));
    } catch { return null; } finally { off.delete(); pr.delete(); }
  },
  draft(shape, faces, dir, angle, neutral) {
    const algo = new oc.BRepOffsetAPI_DraftAngle(un(shape).wrapped);
    const gdir = new oc.gp_Dir(dir[0], dir[1], dir[2]);
    const pln = new oc.gp_Pln(new oc.gp_Pnt(neutral[0], neutral[1], neutral[2]), gdir);
    try {
      for (const f of faces) {
        algo.Add(un(f).wrapped, gdir, (angle * Math.PI) / 180, pln, true);
        if (!algo.AddDone()) { algo.Remove(un(f).wrapped); return { shape: null, rejected: f }; }
      }
      const progress = new oc.Message_ProgressRange();
      algo.Build(progress);
      progress.delete();
      return { shape: algo.IsDone() ? wrap(R.cast(algo.Shape())) : null };
    } finally { algo.delete(); }
  },
  distance: (a, b) => R.measureDistanceBetween(asTopo(a), asTopo(b)),
  closest: (a, b) => closest(un(a).wrapped, un(b).wrapped),
  segmentHits(shape, a, b) {
    const line = R.makeLine(a, b);
    const progress = new oc.Message_ProgressRange();
    const out: V3[] = [];
    try {
      const op = new oc.BRepAlgoAPI_Common(un(shape).wrapped, line.wrapped, progress);
      if (op.IsDone()) for (const v of explore(op.Shape(), "TopAbs_VERTEX")) out.push(xyz(oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(v))));
      op.delete();
    } catch { /* */ } finally { progress.delete(); }
    return out;
  },

  importStep: async (bytes) => wrap(await R.importSTEP(new Blob([bytes as any]))),
  exportStep: (items: StepItem[]) => R.exportSTEP(items.map((i) => ({ shape: un(i.shape), name: i.name, color: i.color })) as any),
  readBrep: (bytes) => wrap(readBrepFile(bytes)),
  importStl,
  deserialize: (text) => wrap(R.deserializeShape(text)),
};

/** start the backend on a loaded OpenCascade module */
export function occtKernel(module: any): GeomKernel {
  oc = module;
  R.setOC(module);
  installFastTopology();
  return occt;
}

// ---------------------------------------------------------------- solids from flat pieces
function polyhedron(polys: V3[][], outward: (p: V3[]) => V3): Shape {
  const key = (p: V3) => `${Math.round(p[0] * 1e6) + 0},${Math.round(p[1] * 1e6) + 0},${Math.round(p[2] * 1e6) + 0}`;
  const verts = new Map<string, any>();
  const V = (p: V3) => { const k = key(p); let v = verts.get(k); if (!v) { const g = new oc.gp_Pnt(p[0], p[1], p[2]); const mv = new oc.BRepBuilderAPI_MakeVertex(g); v = mv.Vertex(); mv.delete(); g.delete(); verts.set(k, v); } return v; };
  const edges = new Map<string, { e: any; from: string }>();
  const E = (a: V3, b: V3) => {
    const ka = key(a), kb = key(b), k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    let e = edges.get(k);
    if (!e) { const me = new oc.BRepBuilderAPI_MakeEdge(V(a), V(b)); e = { e: me.Edge(), from: ka }; me.delete(); edges.set(k, e); }
    return e.from === ka ? e.e : oc.TopoDS.Edge(e.e.Reversed());
  };
  const builder = new oc.TopoDS_Builder();
  const shell = new oc.TopoDS_Shell();
  builder.MakeShell(shell);
  for (const p0 of polys) {
    // wind it so its normal (right hand) points outward
    const u = [p0[1][0] - p0[0][0], p0[1][1] - p0[0][1], p0[1][2] - p0[0][2]], v = [p0[2][0] - p0[0][0], p0[2][1] - p0[0][1], p0[2][2] - p0[0][2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const o = outward(p0);
    const p = n[0] * o[0] + n[1] * o[1] + n[2] * o[2] < 0 ? [...p0].reverse() : p0;
    const mw = new oc.BRepBuilderAPI_MakeWire();
    for (let i = 0; i < p.length; i++) mw.Add(E(p[i], p[(i + 1) % p.length]));
    const mf = new oc.BRepBuilderAPI_MakeFace(mw.Wire(), true);
    let f = mf.Face();
    mw.delete(); mf.delete();
    // the plane found for the wire may face either way: turn the face to match the winding
    const ad = new oc.BRepAdaptor_Surface(f, true);
    const ax = ad.Plane().Axis().Direction();
    let d = ax.X() * o[0] + ax.Y() * o[1] + ax.Z() * o[2];
    ad.delete();
    if (f.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED) d = -d;
    if (d < 0) f = oc.TopoDS.Face(f.Reversed());
    builder.Add(shell, f);
  }
  const solid = new oc.TopoDS_Solid();
  builder.MakeSolid(solid);
  builder.Add(solid, shell);
  const out = R.cast(solid);
  if (!(R.measureVolume(out as any) > 0)) throw new Error("polyhedron came out inside out");
  return wrap(out);
}

/**
 * A closed triangle mesh as a solid, built from its own topology: one vertex per corner, one edge per side shared by
 * the two triangles on it, one flat face per triangle — no sewing. null if the mesh isn't closed and clean.
 */
function meshSolid(V: ArrayLike<number>, F: ArrayLike<number>): Shape | null {
  const nf = F.length / 3;
  // every side used exactly twice, once each way: closed and consistently wound
  const sides = new Map<number, number>();
  const K = 0x200000;
  for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) { const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)]; const key = a * K + b; sides.set(key, (sides.get(key) ?? 0) + 1); }
  for (const [key, n] of sides) { const a = Math.floor(key / K), b = key % K; if (n !== 1 || sides.get(b * K + a) !== 1) return null; }
  const P = (v: number) => new oc.gp_Pnt(V[3 * v], V[3 * v + 1], V[3 * v + 2]);
  const verts = new Map<number, any>();
  const vert = (v: number) => { let x = verts.get(v); if (!x) { const p = P(v); x = new oc.BRepBuilderAPI_MakeVertex(p).Vertex(); p.delete(); verts.set(v, x); } return x; };
  const edges = new Map<number, any>();
  const edge = (a: number, b: number) => {
    const lo = Math.min(a, b), hi = Math.max(a, b), key = lo * K + hi;
    let e = edges.get(key);
    if (!e) { const mk = new oc.BRepBuilderAPI_MakeEdge(vert(lo), vert(hi)); if (!mk.IsDone()) { mk.delete(); return null; } e = mk.Edge(); mk.delete(); edges.set(key, e); }
    return a === lo ? e : oc.TopoDS.Edge(e.Reversed());
  };
  const builder = new oc.TopoDS_Builder();
  const shell = new oc.TopoDS_Shell(); builder.MakeShell(shell);
  let made = 0;
  for (let t = 0; t < nf; t++) {
    const a = F[3 * t], b = F[3 * t + 1], c = F[3 * t + 2];
    const ux = V[3 * b] - V[3 * a], uy = V[3 * b + 1] - V[3 * a + 1], uz = V[3 * b + 2] - V[3 * a + 2];
    const vx = V[3 * c] - V[3 * a], vy = V[3 * c + 1] - V[3 * a + 1], vz = V[3 * c + 2] - V[3 * a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    if (l < 1e-14) continue;   // a sliver: its sides are still shared by its neighbours
    const es = [edge(a, b), edge(b, c), edge(c, a)];
    if (es.some((e) => !e)) return null;
    const mw = new oc.BRepBuilderAPI_MakeWire(); for (const e of es) mw.Add(e);
    if (!mw.IsDone()) { mw.delete(); return null; }
    const p0 = P(a), dir = new oc.gp_Dir(nx / l, ny / l, nz / l), pl = new oc.gp_Pln(p0, dir);
    const mf = new oc.BRepBuilderAPI_MakeFace(pl, mw.Wire(), true);
    if (mf.IsDone()) { builder.Add(shell, mf.Face()); made++; }
    mf.delete(); pl.delete(); dir.delete(); p0.delete(); mw.delete();
  }
  if (!made) return null;
  try {
    shell.Closed(true);
    const mk = new oc.BRepBuilderAPI_MakeSolid(shell);
    if (!mk.IsDone()) return null;
    let solid = R.cast(mk.Solid()) as any;
    mk.delete();
    if (R.measureVolume(solid) < 0) solid = R.cast(solid.wrapped.Reversed());
    return wrap(solid);
  } catch { return null; }
}

/**
 * STL → solid. OpenCascade reads the triangles as a loose compound; we sew them into a shell, close it into a
 * solid and merge coplanar facets back into proper faces (so booleans stay quick and edges look clean).
 */
function importStl(bytes: Uint8Array): Shape {
  const name = `/import_${++ioSeq}.stl`;
  oc.FS.writeFile(name, bytes);
  const raw = new oc.TopoDS_Shape();
  let ok = false;
  try { ok = new oc.StlAPI_Reader().Read(raw, name); } finally { try { oc.FS.unlink(name); } catch { /* */ } }
  if (!ok || raw.IsNull()) throw new Error("Couldn't read that STL");
  const tris = (R.cast(raw) as any).faces.length as number;
  if (!tris) throw new Error("That STL has no triangles");
  if (tris > 400_000) throw new Error("That mesh is too dense to turn into a solid here (over 400k triangles)");
  // a big mesh: built straight from its shared corners and edges (sewing a hundred thousand loose triangles takes
  // minutes); the sewing below stays for small or untidy ones
  if (tris > 20_000) {
    let m: { V: Float64Array; F: Int32Array } | null = null;
    try { m = weld(readTriangles(bytes, "mesh.stl")); fixWinding(m); } catch { m = null; }
    const fast = m && meshSolid(m.V, m.F);
    if (fast) return fast;
  }
  const sew = new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false);
  sew.Add(raw);
  const pr = new oc.Message_ProgressRange();
  sew.Perform(pr);
  const sewed = R.cast(sew.SewedShape()) as any;
  sew.delete(); pr.delete();
  let solid: any;
  const shells = sewed.constructor?.name === "Shell" ? [sewed] : (sewed.shells ?? []);
  try { solid = R.makeSolid(shells.length ? shells : [sewed]); } catch { throw new Error("The mesh has holes — it can't become a solid (try repairing it first)"); }
  try { if (R.measureVolume(solid) < 0) solid = R.cast(solid.wrapped.Reversed()); } catch { /* */ }
  if (tris <= 60_000) {
    try {
      const up = new oc.ShapeUpgrade_UnifySameDomain(solid.wrapped, true, true, false);
      up.Build();
      const merged = R.cast(up.Shape()) as any;
      up.delete();
      if (merged && !merged.isNull && merged.faces.length) solid = merged;
    } catch { /* keep the faceted solid */ }
  }
  return wrap(solid);
}
