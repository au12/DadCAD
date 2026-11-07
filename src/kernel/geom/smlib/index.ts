// The SMLib backend: the geometry kernel interface (../api.ts) on NVIDIA's SMLib kernel, through smlibwasm
// (@classcad/smlibwasm: SMLib compiled to WebAssembly by AWV Informatik, with smlibpy's build123d-like API).
//
// A candidate, not in the app: the benchmarks (bench/) and the kernel contract tests run DadCAD's engine on it next to
// OpenCascade. Where SMLib has no counterpart for something OpenCascade does, the method says so (`unsupported`).
//
// Differences from OpenCascade worth knowing (they show up in the benchmark notes):
// - closed faces have no seam edges (a cylinder has two circle edges, not three), so edge counts differ;
// - there is no compound type: a compound here is a list kept on our side (see Compound below);
// - faces are never merged after booleans (no UnifySameDomain): SMLib's booleans don't split them in the first place;
// - shapes are values: transforms never use up what they're called on.
import * as S from "@classcad/smlibwasm";
import type {
  Box3, ChamferSize, Closest, Continuity, Edge, EdgeMesh, EdgeType, Face, FaceType, FilletSize, Frame, GeomKernel,
  MeshOptions, OffsetMode, Pen, Profile, Shape, ShapeKind, StepItem, Surface, Topo, TriMesh, UVBounds, V2, V3, Vertex, Wire,
} from "../api";

const unsupported = (what: string): never => { throw new Error(`SMLib backend: ${what} isn't supported`); };
const A = (v: any): V3 => [v.x, v.y, v.z];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scl = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const nrm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** a direction square to d */
const perp = (d: V3): V3 => nrm(cross(d, Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
const plane = (f: Frame) => new S.Plane(f.origin, f.xDir, f.normal);

const FACE_TYPES: Record<string, FaceType> = {
  plane: "PLANE", cylinder: "CYLINDRE", cone: "CONE", sphere: "SPHERE", torus: "TORUS", revolution: "REVOLUTION_SURFACE",
  extrusion: "EXTRUSION_SURFACE", bspline: "BSPLINE_SURFACE", bezier: "BEZIER_SURFACE", offset: "OFFSET_SURFACE",
};
const EDGE_TYPES: Record<string, EdgeType> = {
  line: "LINE", circle: "CIRCLE", ellipse: "ELLIPSE", hyperbola: "HYPERBOLA", parabola: "PARABOLA", bspline: "BSPLINE_CURVE",
  bezier: "BEZIER_CURVE", offset: "OFFSET_CURVE",
};

// ---------------------------------------------------------------- handles
/** one wrapper for every kind of shape (as in the OpenCascade backend); `r` is the smlibwasm object */
class Sm implements Shape, Face, Edge, Wire, Vertex {
  constructor(public r: any) {}
  get kind(): ShapeKind {
    const r = this.r;
    if (r instanceof S.Part) return r.solids().length === 1 ? "solid" : "compound";
    if (r instanceof S.Face) return "face";
    if (r instanceof S.Edge) return "edge";
    if (r instanceof S.Wire) return "wire";
    if (r instanceof S.Vertex) return "vertex";
    return "shell";
  }
  get isNull() { return !this.r; }
  get hashCode(): number { return this.r?._ke ?? this.r?._kf ?? 0; }
  isSame(o: Topo): boolean {
    const a = this.r, b = (o as Sm).r;
    if (a.equals(b)) return true;
    // an edge met through a wire (a face's outer wire) isn't `equals` to the same edge met through the face: same ends
    // and the same middle is the same edge
    if (a instanceof S.Edge && b instanceof S.Edge) {
      const near = (p: any, q: any) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 1e-7;
      return near(a.pointAt(0.5), b.pointAt(0.5)) && ((near(a.start, b.start) && near(a.end, b.end)) || (near(a.start, b.end) && near(a.end, b.start)));
    }
    return false;
  }
  bbox(): Box3 { const b = this.r.bbox(); return [A(b.min), A(b.max)]; }
  exactBbox(): Box3 { return this.bbox(); }
  clone(): this { return this; }
  delete() { /* bodies are values, freed by the garbage collector: one may be shared */ }
  translate(v: V3): this { return new Sm(this.r.translate(v[0], v[1], v[2])) as this; }
  rotate(deg: number, origin: V3, axis: V3): this { return new Sm(this.r.rotate(new S.Axis(origin, axis), deg)) as this; }
  mirror(n: V3, o: V3): this { return new Sm(this.r.mirror(new S.Plane(o, perp(n), n))) as this; }
  scale(k: number, c: V3): this { return new Sm(this.r.scale(k, c)) as this; }
  transform(q: [V3, V3, V3], t: V3): this {
    return new Sm(this.r.moved(new S.Location([[...q[0], t[0]], [...q[1], t[1]], [...q[2], t[2]], [0, 0, 0, 1]]))) as this;
  }
  serialize(): string { return b64(S.toSmb(this.r)); }
  meshEdges(o: MeshOptions): EdgeMesh { return edgeLines(this.edges, o); }

  // vertex
  get point(): V3 { return A(this.r.point ?? this.r.center()); }

  // edge
  get geomType(): any {
    const t = this.r.geomType as string;
    return this.r instanceof S.Face ? FACE_TYPES[t] ?? "OTHER_SURFACE" : EDGE_TYPES[t] ?? "OTHER_CURVE";
  }
  get startPoint(): V3 { return A(this.r.start); }
  get endPoint(): V3 { return A(this.r.end); }
  get length(): number { return this.r.length; }
  pointAt(t: number): V3 { return A(this.r.pointAt(t)); }
  tangentAt(t: number): V3 { return A(this.r.tangentAt(t)); }
  circle() { return this.r.geomType === "circle" ? { center: A(this.r.arcCenter), axis: A(this.r.normal), radius: this.r.radius as number } : null; }
  get degenerated() { return false; }
  isSeamOf(_f: Face): boolean { return !!this.r.isSeam; }
  continuity(_f1: Face, _f2: Face): Continuity {
    const l = String(this.r.continuity().level);
    return l === "G0" ? "C0" : l === "G1" ? "G1" : l === "G2" ? "G2" : "CN";
  }

  // face
  get center(): V3 { return A(this.r.center()); }
  normalAt(at?: V3): V3 { return A(at ? this.r.normalAt(at) : this.r.normalAt()); }
  area(): number { return this.r.area; }
  surface(): Surface {
    const f = this.r, type = this.geomType as FaceType;
    if (type === "PLANE") { const p = f.plane; return { type, origin: A(p.origin), axis: A(p.normal), xDir: A(p.xDir) }; }
    if (type === "CYLINDRE") {
      const o = A(f.axis.origin), d = nrm(A(f.axis.direction));
      // a hole when the face's normal points at the axis
      const p = A(f.interiorPoint()), rel = sub(p, o), radial = sub(rel, scl(d, dot(rel, d)));
      const internal = dot(this.normalAt(p), radial) < 0;
      let lo = Infinity, hi = -Infinity;
      for (const e of f.edges()) for (const t of [0, 0.25, 0.5, 0.75, 1]) { const s = dot(sub(A(e.pointAt(t)), o), d); lo = Math.min(lo, s); hi = Math.max(hi, s); }
      return { type, origin: o, axis: d, radius: f.radius, internal, axialMin: lo, axialMax: hi };
    }
    if (type === "CONE") return { type, origin: A(f.axis.origin), axis: A(f.axis.direction), semiAngle: (f.coneAngle * Math.PI) / 180, refRadius: f.radius };
    if (type === "SPHERE") return { type, center: A(f.axis.origin), radius: f.radius };
    return { type } as Surface;
  }
  get uvBounds(): UVBounds { return { uMin: 0, uMax: 1, vMin: 0, vMax: 1 }; }
  pointOnSurface(u: number, v: number): V3 { return A(this.r.positionAt(u, v)); }
  get wires(): Wire[] { return this.r.wires().map(wrap); }
  outerWire(): Wire { return wrap(this.r.outerWire()); }
  filled(): Face { return wrap(S.makeFace(this.r.outerWire()).faces()[0]); }
  extrude(v: V3): Shape { const l = Math.hypot(v[0], v[1], v[2]); return wrap(this.r.extrude(l, { direction: v })); }

  // body
  get faces(): Face[] { return this.r.faces().map(wrap); }
  get edges(): Edge[] { return this.r.edges().map(wrap); }
  solids(): Shape[] { return this.r instanceof S.Part ? this.r.solids().map(wrap) : []; }
  shells(): Shape[] { return this.r instanceof S.Part ? this.r.shells().map(wrap) : this.r instanceof S.Shell ? [this] : []; }
  volume(): number { return this.r instanceof S.Part ? this.r.volume : 0; }
  centerOfMass(): V3 { return A(this.r.center()); }
  isValid(): boolean { try { return this.r instanceof S.Part ? this.r.isValid() : true; } catch { return false; } }
  hasOpenShell(): boolean { return !(this.r instanceof S.Part); }
  fuse(o: Shape): Shape { return o instanceof Compound ? o.fuse(this) : wrap(this.r.fuse((o as Sm).r)); }
  cut(o: Shape): Shape { return wrap(this.r.cut(...parts(o))); }
  intersect(o: Shape): Shape { return wrap(this.r.intersect(...parts(o))); }
  fillet(edges: Edge[], size: FilletSize): Shape {
    if (typeof size === "number") return wrap(this.r.fillet(edges.map(un), size));
    const sizes = edges.map((e) => size(e));
    const keep = edges.filter((_, i) => sizes[i] != null), ks = sizes.filter((s) => s != null) as (number | [number, number])[];
    if (ks.every((s) => typeof s === "number")) return wrap(this.r.fillet(keep.map(un), ks as number[]));
    // radii that change along the edge: one edge at a time (each found again on the part as the last one left it)
    let body: any = this.r;
    keep.forEach((e, i) => {
      const s = ks[i], mid = e.pointAt(0.5);
      const now = nearestEdge(body, mid);
      body = body.fillet([now], typeof s === "number" ? s : { start: s[0], end: s[1] });
    });
    return wrap(body);
  }
  chamfer(edges: Edge[], size: ChamferSize): Shape {
    if (typeof size === "number") return wrap(this.r.chamfer(edges.map(un), size));
    let body: any = this.r;
    for (const e of edges) {
      const s = size(e); if (s == null) continue;
      const now = nearestEdge(body, e.pointAt(0.5));
      if (typeof s === "number") { body = body.chamfer([now], s); continue; }
      const ref = nearestFace(body, (s.face as Sm).r.interiorPoint());
      body = body.chamfer([now], s.distances[0], { length2: s.distances[1], reference: ref });
    }
    return wrap(body);
  }
  shell(open: Face[], th: number): Shape { return wrap(this.r.shell(th, open.map(un))); }
  split(pl: Frame) {
    const [a, b] = this.r.split(plane(pl), "both");
    return { pos: a ? wrap(a) : null, neg: b ? wrap(b) : null, on: null };
  }
  mesh(o: MeshOptions): TriMesh { return triMesh(this.r, o); }
  displayMesh(o: MeshOptions): TriMesh { return this.mesh(o); }
  displayEdges(o: MeshOptions): EdgeMesh { return this.meshEdges(o); }
  encodeRegularity() { /* SMLib answers Edge.continuity directly */ }
}
const wrap = (r: any) => new Sm(r);
const un = (x: Topo) => (x as Sm).r;

/**
 * SMLib has no compound: shapes held together here, each on its own (a set of hole tools, the pieces of a split, the
 * letters of a text, drawn-on thread lines). Booleans hand the members to the kernel as separate tools.
 */
class Compound extends Sm {
  constructor(public items: Sm[]) { super(null); }
  get kind(): ShapeKind { return "compound"; }
  get isNull() { return false; }
  get hashCode() { return this.items.length; }
  isSame(o: Topo) { return o === this; }
  bbox(): Box3 {
    const bs = this.items.map((i) => i.bbox());
    if (!bs.length) return [[0, 0, 0], [0, 0, 0]];
    return [[0, 1, 2].map((k) => Math.min(...bs.map((b) => b[0][k]))) as V3, [0, 1, 2].map((k) => Math.max(...bs.map((b) => b[1][k]))) as V3];
  }
  translate(v: V3): this { return new Compound(this.items.map((i) => i.translate(v))) as this; }
  rotate(d: number, o: V3, a: V3): this { return new Compound(this.items.map((i) => i.rotate(d, o, a))) as this; }
  mirror(n: V3, o: V3): this { return new Compound(this.items.map((i) => i.mirror(n, o))) as this; }
  scale(k: number, c: V3): this { return new Compound(this.items.map((i) => i.scale(k, c))) as this; }
  transform(q: [V3, V3, V3], t: V3): this { return new Compound(this.items.map((i) => i.transform(q, t))) as this; }
  serialize(): string { return JSON.stringify(this.items.map((i) => i.serialize())); }
  meshEdges(o: MeshOptions): EdgeMesh { return concatEdges(this.items.map((i) => i.meshEdges(o))); }
  get faces(): Face[] { return this.items.flatMap((i) => i.faces); }
  get edges(): Edge[] { return this.items.flatMap((i) => (i.r instanceof S.Edge ? [i] : i.edges)); }
  solids(): Shape[] { return this.items.flatMap((i) => i.solids()); }
  shells(): Shape[] { return this.items.flatMap((i) => i.shells()); }
  volume() { return this.items.reduce((s, i) => s + i.volume(), 0); }
  area() { return this.items.reduce((s, i) => s + (i.r instanceof S.Part || i.r instanceof S.Face ? i.r.area : 0), 0); }
  centerOfMass(): V3 {
    let v = 0; const c: V3 = [0, 0, 0];
    for (const i of this.items) { const w = i.volume(), p = i.centerOfMass(); v += w; for (let k = 0; k < 3; k++) c[k] += p[k] * w; }
    return v ? scl(c, 1 / v) : c;
  }
  isValid() { return this.items.every((i) => i.isValid()); }
  hasOpenShell() { return this.items.some((i) => i.hasOpenShell()); }
  fuse(o: Shape): Shape { const all = [...parts(this), ...parts(o)]; return wrap(all[0].fuse(...all.slice(1))); }
  cut(o: Shape): Shape { const [a, ...rest] = parts(this); return wrap(a.fuse(...rest).cut(...parts(o))); }
  intersect(o: Shape): Shape { const [a, ...rest] = parts(this); return wrap(a.fuse(...rest).intersect(...parts(o))); }
  mesh(o: MeshOptions): TriMesh { return concatMeshes(this.items.filter((i) => !(i.r instanceof S.Edge)).map((i) => i.mesh(o))); }
}
/** the kernel shapes behind a handle (a compound's members) */
const parts = (s: Topo): any[] => (s instanceof Compound ? s.items.flatMap(parts) : [(s as Sm).r]);
const compound = (items: Sm[]) => (items.length === 1 ? items[0] : new Compound(items));

/** the gap between two edges (smlibwasm measures edges against points and bodies only): the nearest of samples along
 * one, then each pulled to the other's nearest point in turn */
function edgeGap(a: any, b: any): Closest {
  let best = { d: Infinity, p1: [0, 0, 0] as V3, p2: [0, 0, 0] as V3 };
  for (let i = 0; i <= 32; i++) {
    const p = a.pointAt(i / 32), q = b.closestPoint(p), d = p.distanceTo(q);
    if (d < best.d) best = { d, p1: A(p), p2: A(q) };
  }
  for (let k = 0; k < 8; k++) {
    const p = a.closestPoint(best.p2), q = b.closestPoint(p), d = p.distanceTo(q);
    if (!(d < best.d - 1e-12)) break;
    best = { d, p1: A(p), p2: A(q) };
  }
  return best;
}
function nearestEdge(body: any, p: V3): any {
  let best: any = null, bd = Infinity;
  for (const e of body.edges()) { const d = e.distanceTo(p); if (d < bd) { bd = d; best = e; } }
  return best;
}
function nearestFace(body: any, p: any): any {
  let best: any = null, bd = Infinity;
  for (const f of body.faces()) { const d = f.distanceTo(p); if (d < bd) { bd = d; best = f; } }
  return best;
}

// ---------------------------------------------------------------- meshing
/** the faces' triangles, a group per face in face order (each triangle's own corners, with SMLib's normals) */
function triMesh(r: any, o: MeshOptions): TriMesh {
  const meshes = S.faceMeshes(r, o.tolerance, (o.angularTolerance * 180) / Math.PI);
  const vertices: number[] = [], normals: number[] = [], triangles: number[] = [], faceGroups: { start: number; count: number }[] = [];
  for (const m of meshes) {
    const start = triangles.length;
    const V = m.vertices, F = m.triangles, N = m.normals;
    for (let t = 0; t < F.length / 3; t++) for (let k = 0; k < 3; k++) {
      const v = F[3 * t + k];
      vertices.push(V[3 * v], V[3 * v + 1], V[3 * v + 2]);
      if (N && N.length === F.length * 3) normals.push(N[9 * t + 3 * k], N[9 * t + 3 * k + 1], N[9 * t + 3 * k + 2]);
      else if (N && N.length === V.length) normals.push(N[3 * v], N[3 * v + 1], N[3 * v + 2]);
      else normals.push(0, 0, 1);
      triangles.push(vertices.length / 3 - 1);
    }
    faceGroups.push({ start, count: triangles.length - start });
  }
  return { vertices, normals, triangles, faceGroups };
}
function concatMeshes(ms: TriMesh[]): TriMesh {
  const out: TriMesh & { vertices: number[]; normals: number[]; triangles: number[] } = { vertices: [], normals: [], triangles: [], faceGroups: [] };
  for (const m of ms) {
    const off = out.vertices.length / 3, t0 = out.triangles.length;
    for (let i = 0; i < m.vertices.length; i++) { out.vertices.push(m.vertices[i]); out.normals.push(m.normals[i]); }
    for (let i = 0; i < m.triangles.length; i++) out.triangles.push(m.triangles[i] + off);
    for (const g of m.faceGroups) out.faceGroups.push({ start: g.start + t0, count: g.count });
  }
  return out;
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
    let prev = e.pointAt(0);
    for (let i = 1; i <= n; i++) { const p = e.pointAt(i / n); lines.push(...prev, ...p); prev = p; }
    edgeGroups.push({ start, count: lines.length / 3 - start });
  }
  return { lines, edgeGroups };
}
function concatEdges(ms: EdgeMesh[]): EdgeMesh {
  const lines: number[] = [], edgeGroups: { start: number; count: number }[] = [];
  for (const m of ms) { const off = lines.length / 3; for (let i = 0; i < m.lines.length; i++) lines.push(m.lines[i]); for (const g of m.edgeGroups) edgeGroups.push({ start: g.start + off, count: g.count }); }
  return { lines, edgeGroups };
}

// ---------------------------------------------------------------- 2D
class Prof implements Profile {
  constructor(public s: any) {}
  fuse(o: Profile) { return new Prof(this.s.fuse((o as Prof).s)); }
  cut(o: Profile) { return new Prof(this.s.cut((o as Prof).s)); }
  intersect(o: Profile) { return new Prof(this.s.intersect((o as Prof).s)); }
  translate(x: number, y: number) { return new Prof(this.s.translate(x, y, 0)); }
  rotate(deg: number, c: V2 = [0, 0]) { return new Prof(this.s.rotate(new S.Axis([c[0], c[1], 0], [0, 0, 1]), deg)); }
  offset(d: number, join: "round" | "miter" | "bevel") { return new Prof(this.s.offset(d, { corners: join === "round" ? "round" : join === "miter" ? "sharp" : "chamfer" })); }
  bounds(): [V2, V2] { const b = this.s.bbox(); return [[b.min.x, b.min.y], [b.max.x, b.max.y]]; }
  private on(pl: Frame): any { return (plane(pl) as any).mul(this.s); }
  extrude(pl: Frame, h: number, opts: { twist?: number; direction?: V3; taper?: number } = {}): Shape {
    const sk = this.on(pl);
    if (opts.twist || opts.taper != null) {
      // a twist or a change of size along the way: a sweep along the straight line
      const d = nrm(opts.direction ?? pl.normal);
      const path = S.Line(pl.origin, [pl.origin[0] + d[0] * h, pl.origin[1] + d[1] * h, pl.origin[2] + d[2] * h]);
      const o: any = { anchor: "origin" };
      if (opts.twist) o.twist = opts.twist;
      if (opts.taper != null) o.scale = [1, opts.taper];
      return wrap(S.sweep(sk, path, o));
    }
    return wrap(opts.direction ? sk.extrude(h, { direction: opts.direction }) : sk.extrude(h));
  }
  revolve(pl: Frame, axis: V3, opts: { origin?: V3; angle?: number } = {}): Shape {
    return wrap(this.on(pl).revolve(new S.Axis(opts.origin ?? pl.origin, axis), opts.angle ?? 360));
  }
  wire(pl: Frame): Wire { return wrap(this.on(pl).faces()[0].outerWire()); }
  faces(pl: Frame): Face[] { return this.on(pl).faces().map(wrap); }
}
/** the pen gathers the outline's curves and makes the region when it's closed */
class SPen implements Pen {
  constructor(private start: V2, private at: V2, private segs: any[]) {}
  private to(p: V2, edge: any) { return new SPen(this.start, p, [...this.segs, edge]); }
  private p3 = (p: V2): V3 => [p[0], p[1], 0];
  lineTo(p: V2) { return this.to(p, S.Line(this.p3(this.at), this.p3(p))); }
  hLine(dx: number) { return this.lineTo([this.at[0] + dx, this.at[1]]); }
  hLineTo(x: number) { return this.lineTo([x, this.at[1]]); }
  arcTo(end: V2, mid: V2) { return this.to(end, S.ThreePointArc(this.p3(this.at), this.p3(mid), this.p3(end))); }
  bezierTo(end: V2, c1: V2, c2: V2) { return this.to(end, S.Bezier([this.p3(this.at), this.p3(c1), this.p3(c2), this.p3(end)])); }
  close(): Profile {
    const segs = Math.hypot(this.at[0] - this.start[0], this.at[1] - this.start[1]) > 1e-9 ? [...this.segs, S.Line(this.p3(this.at), this.p3(this.start))] : this.segs;
    return new Prof(S.makeFace(new S.Wire(segs)));
  }
}

// ---------------------------------------------------------------- files
function b64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const bodies = (x: any): Sm => (Array.isArray(x) || x instanceof S.ShapeList ? compound([...x].map(wrap)) : wrap(x));

// ---------------------------------------------------------------- the kernel
export const smlib: GeomKernel = {
  name: "smlib",

  box: (w, d, h) => wrap(S.Box(w, d, h, { align: ["center", "center", "min"] })),
  boxBetween: (p0, p1) => wrap(S.Box(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2], { align: "min" }).translate(p0[0], p0[1], p0[2])),
  cylinder: (r, h, base = [0, 0, 0], dir = [0, 0, 1]) => { const d = nrm(dir); return wrap(new S.Plane(base, perp(d), d).mul(S.Circle(r)).extrude(h)); },
  sphere: (r) => wrap(S.Sphere(r)),
  ellipsoid: (a, b, c) => wrap(S.Sphere(1).scale([a, b, c])),

  vertex: (p) => wrap(new S.Vertex(p[0], p[1], p[2])),
  line: (a, b) => wrap(S.Line(a, b)),
  circle: (r, c, n) => { const d = nrm(n); return wrap(S.CenterArc([0, 0, 0], r, 0, 360, new S.Plane(c, perp(d), d))); },
  arc: (a, m, b) => wrap(S.ThreePointArc(a, m, b)),
  bezier: (pts) => wrap(S.Bezier(pts)),
  helix: (pitch, h, r, center, dir, left) => wrap(S.Helix(pitch, h, r, { center, direction: dir, leftHanded: left })),
  wire: (edges) => wrap(new S.Wire(edges.map(un))),

  polygon: (pts) => wrap(S.makeFace(new S.Wire(pts.map((p, i) => S.Line(p, pts[(i + 1) % pts.length])))).faces()[0]),
  planarFace: (outer, holes = []) => wrap(S.makeFace(un(outer), ...holes.map(un)).faces()[0]),
  solidFromFaces: (faces) => wrap(S.stitch(...faces.map(un))),
  polyhedron: (polys) => wrap(S.stitch(...polys.map((p) => S.makeFace(new S.Wire(p.map((q, i) => S.Line(q, p[(i + 1) % p.length])))).faces()[0]))),
  meshSolid(V, F) { try { return wrap(S.Part.fromMesh(new S.Mesh(V, F))); } catch { return null; } },
  compound: (shapes) => new Compound(shapes.flatMap((s) => (s instanceof Compound ? s.items : [s as Sm]))),

  pen: (start) => new SPen(start, start, []),
  circle2: (r) => new Prof(S.Circle(r)),
  rect: (w, h) => new Prof(S.Rectangle(w, h)),
  roundedRect: (w, h, r) => new Prof(S.RoundedRectangle(w, h, r)),
  regularPolygon: (r, n) => new Prof(S.RegularPolygon(r, n)),
  ellipse2: (rx, ry) => new Prof(S.Ellipse(rx, ry)),
  interpolated: (pts) => new Prof(S.makeFace(new S.Wire([S.Spline(pts.map((p) => [p[0], p[1], 0]), { closed: true })]))),

  loft: (wires, o) => wrap(S.loft(wires.map(un), { ruled: o.ruled })),
  sweep(profile, spine, o) {
    const start = (spine as Sm).r.start;
    return wrap(S.sweep(S.makeFace(un(profile)), un(spine), { orient: false, anchor: start, ...(o.frenet ? { up: "frenet" } : {}) }));
  },
  prism: (edge, v) => wrap(S.extrude(un(edge), Math.hypot(v[0], v[1], v[2]), { direction: v })),
  booleanMany(kind, base, tools) {
    try { const ts = tools.flatMap(parts); const [b, ...rest] = parts(base); const b0 = rest.length ? b.fuse(...rest) : b; return wrap(kind === "cut" ? b0.cut(...ts) : b0.fuse(...ts)); }
    catch { return null; }
  },
  section(a, b) {
    const ar = un(a), sheet = ar instanceof S.Face ? ar.toShell() : ar;
    const edges = parts(b).flatMap((t) => [...sheet.intersectionCurves(t)]);
    return edges.length ? compound(edges.map(wrap)) : null;
  },
  imprint(shape, edges) { try { return wrap(un(shape).imprint(edges.edges.map(un))); } catch { return null; } },
  unify: (shape) => shape,
  offsetSolid(shape, d, mode: OffsetMode) {
    try { return wrap(un(shape).offset(d, { corners: mode === "arc" || mode === "ball" ? "round" : "sharp" })); } catch { return null; }
  },
  draft(shape, faces, dir, angle, neutral) {
    try { return { shape: wrap(un(shape).draft(faces.map(un), angle, new S.Plane(neutral, perp(nrm(dir)), dir))) }; }
    catch { return { shape: null }; }
  },
  distance(a, b) {
    if (Array.isArray(a) && Array.isArray(b)) return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    if (Array.isArray(a)) return un(b as Topo).distanceTo(a);
    if (Array.isArray(b)) return un(a).distanceTo(b);
    const x = un(a), y = un(b as Topo);
    if (x instanceof S.Vertex) return y.distanceTo(x.point);
    if (y instanceof S.Vertex) return x.distanceTo(y.point);
    if (x instanceof S.Edge && y instanceof S.Edge) return edgeGap(x, y).d;
    return x.distanceTo(y);
  },
  closest(a, b) {
    try {
      const x = un(a), y = un(b);
      // (closest points are asked of a body: the face or edge goes second, and the points come back swapped)
      const body = (s: any) => s instanceof S.Part || s instanceof S.Shell;
      if (body(x)) { const c = x.closestPoints(y); return { d: c.distance, p1: A(c.point), p2: A(c.otherPoint) }; }
      if (body(y)) { const c = y.closestPoints(x); return { d: c.distance, p1: A(c.otherPoint), p2: A(c.point) }; }
      const sx = x instanceof S.Face ? x.toShell() : null;
      if (sx) { const c = sx.closestPoints(y); return { d: c.distance, p1: A(c.point), p2: A(c.otherPoint) }; }
      if (x instanceof S.Edge && y instanceof S.Edge) return edgeGap(x, y);
      return { d: this.distance(a, b), p1: [NaN, NaN, NaN], p2: [NaN, NaN, NaN] } as Closest;
    } catch { return null; }
  },
  segmentHits(shape, a, b) {
    const d = sub(b, a), L = Math.hypot(d[0], d[1], d[2]);
    return parts(shape).flatMap((p) => p.raycast(a, d)).filter((h: any) => h.distance <= L + 1e-9).map((h: any) => A(h.point));
  },

  importStep: async (bytes) => bodies(S.fromStep(bytes)),
  exportStep: (items: StepItem[]) => new Blob([S.toStep(items.flatMap((i) => parts(i.shape).map((p) => (i.color ? p.named(i.name).colored(i.color) : p.named(i.name)))))]),
  readBrep: (bytes) => bodies(S.fromBrep(bytes)),
  importStl: (bytes) => wrap(S.Part.fromMesh(S.fromStl(bytes))),
  deserialize: (text) => (text.startsWith("[") ? compound((JSON.parse(text) as string[]).map((t) => smlib.deserialize(t) as Sm)) : wrap(S.fromSmb(unb64(text)))),
};
