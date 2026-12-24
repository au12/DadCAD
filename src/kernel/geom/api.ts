// The geometry kernel interface: everything DadCAD asks of a B-rep kernel, and nothing about how one does it.
//
// The modelling engine (engine.ts and its helpers) talks only to this. A backend — OpenCascade today (geom/occt), SMLib
// as a candidate (geom/smlib) — implements it. Nothing outside geom/<backend>/ may import a kernel library directly.
//
// Conventions
// - Points and vectors are plain [x, y, z] tuples; angles are degrees unless a name says otherwise.
// - Shapes are opaque handles. Booleans, fillets, queries and the like leave their inputs as they were. Transforms
//   (translate, rotate, mirror, scale, transform) may use up the shape they're called on — take a clone() first to
//   keep it. (OpenCascade via replicad frees the original; a backend may just as well leave it.)
// - Lists of faces and edges come in the kernel's own stable order: an index into `faces` is how the view and the
//   saved document name a face, so a backend must give the same order every time it's asked for the same shape.
// - Type names are OpenCascade's spellings ("PLANE", "CYLINDRE", "BSPLINE_SURFACE", "LINE", "CIRCLE"…): they are
//   stored in documents (a linked projection remembers the kind of edge it came from), so every backend uses them.

export type V2 = [number, number];
export type V3 = [number, number, number];
export type Box3 = [V3, V3];

/** a placement: origin, x direction and normal (z); y is normal × x */
export interface Frame { origin: V3; xDir: V3; normal: V3 }
/** the standard sketch planes (as replicad names them: XZ looks along +Y, so its y runs up +Z) */
export const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
export const XZ: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
export const YZ: Frame = { origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] };
/** a standard plane moved along its own normal */
export const at = (f: Frame, offset: number): Frame => ({ ...f, origin: [f.origin[0] + f.normal[0] * offset, f.origin[1] + f.normal[1] * offset, f.origin[2] + f.normal[2] * offset] });

export type FaceType = "PLANE" | "CYLINDRE" | "CONE" | "SPHERE" | "TORUS" | "BEZIER_SURFACE" | "BSPLINE_SURFACE"
  | "REVOLUTION_SURFACE" | "EXTRUSION_SURFACE" | "OFFSET_SURFACE" | "OTHER_SURFACE";
export type EdgeType = "LINE" | "CIRCLE" | "ELLIPSE" | "HYPERBOLA" | "PARABOLA" | "BEZIER_CURVE" | "BSPLINE_CURVE"
  | "OFFSET_CURVE" | "OTHER_CURVE";
export type ShapeKind = "solid" | "compsolid" | "compound" | "shell" | "face" | "wire" | "edge" | "vertex";
/** how smoothly two faces run into each other across an edge */
export type Continuity = "C0" | "G1" | "C1" | "G2" | "C2" | "C3" | "CN";

/**
 * The analytic surface under a face, where it has one. Axes and frames are the surface's own (they don't flip with the
 * face's orientation — `Face.normalAt` does).
 */
export type Surface =
  | { type: "PLANE"; origin: V3; axis: V3; xDir: V3 }
  /**
   * `internal`: the material is round the outside (a hole), not inside it (a shaft). `axialMin` / `axialMax`: how far
   * along the axis, from `origin`, the face runs.
   */
  | { type: "CYLINDRE"; origin: V3; axis: V3; radius: number; internal: boolean; axialMin: number; axialMax: number }
  | { type: "CONE"; origin: V3; axis: V3; semiAngle: number; refRadius: number }
  | { type: "SPHERE"; center: V3; radius: number }
  | { type: Exclude<FaceType, "PLANE" | "CYLINDRE" | "CONE" | "SPHERE"> };

export interface UVBounds { uMin: number; uMax: number; vMin: number; vMax: number }

/** triangles: vertices / normals xyz, triangles as vertex index triples, and which run of triangle indices is which face */
export interface TriMesh {
  vertices: ArrayLike<number>; normals: ArrayLike<number>; triangles: ArrayLike<number>;
  faceGroups: { start: number; count: number }[];
  /** faces whose triangles aren't to be trusted, however they were asked for (none, as good as always) */
  wrong?: number;
}
/**
 * Edges as line segments (pairs of points, xyz each) and which run of points is which edge. `seams`, when given:
 * which edges are seams of a round face (a backend that works this out while meshing says so, to save asking again).
 * `quiet`, when given: which edges aren't to be drawn at all (between the facets of a mesh kept as a mesh).
 */
export interface EdgeMesh { lines: ArrayLike<number>; edgeGroups: { start: number; count: number }[]; seams?: boolean[] | null; quiet?: boolean[] }
/**
 * `grid` (the view only): the tolerance and turn for faces a backend samples on a grid instead of meshing (a thread's
 * flank) — cheap, so it can be finer than `tolerance`, which a threaded body raises to keep the general mesher quick
 */
export interface MeshOptions { tolerance: number; angularTolerance: number; grid?: { tolerance: number; angularTolerance: number }; /** displayMesh for export: the grid-sampled faces meet their neighbours point for point (watertight) */ sealed?: boolean }

/** what every handle can do */
export interface Topo {
  readonly kind: ShapeKind;
  readonly isNull: boolean;
  /** a hash for bucketing (equal shapes hash equal; check with isSame) */
  readonly hashCode: number;
  /** the same sub-shape (same underlying topology, whatever its orientation) */
  isSame(other: Topo): boolean;
  /** box round it — fast, possibly a little loose */
  bbox(): Box3;
  /** box from the exact geometry (slower than bbox, never loose) */
  exactBbox(): Box3;
  /** another reference to the same shape (a transform of the clone leaves the original alone) */
  clone(): this;
  /** frees the kernel's memory now (optional: the garbage collector gets there in the end) */
  delete(): void;
  translate(v: V3): this;
  rotate(degrees: number, origin: V3, axis: V3): this;
  /** reflect in the plane through `origin` square to `normal` */
  mirror(normal: V3, origin: V3): this;
  scale(factor: number, center: V3): this;
  /** a rigid move: `rows` is the rotation (row-major), then shift by `t` */
  transform(rows: [V3, V3, V3], t: V3): this;
  /** the kernel's own text form (for keeping results between sessions; read back with GeomKernel.deserialize) */
  serialize(): string;
  /** segment the edges for drawing (works on any shape: a body, a compound of lines, a helix) */
  meshEdges(o: MeshOptions): EdgeMesh;
}

export interface Vertex extends Topo { readonly point: V3 }

export interface Edge extends Topo {
  readonly geomType: EdgeType;
  readonly startPoint: V3;
  readonly endPoint: V3;
  readonly length: number;
  /** a point along it, `t` from 0 (start) to 1 (end) by length */
  pointAt(t: number): V3;
  tangentAt(t: number): V3;
  /** the circle it lies on (CIRCLE edges only) */
  circle(): { center: V3; axis: V3; radius: number } | null;
  /** collapsed to a point (a sphere's pole) */
  readonly degenerated: boolean;
  /** the seam of a round face: it bounds `face` on both sides */
  isSeamOf(face: Face): boolean;
  /** how smoothly the two faces either side of it join along it */
  continuity(f1: Face, f2: Face): Continuity;
}

export interface Wire extends Topo { readonly edges: Edge[] }

export interface Face extends Topo {
  readonly geomType: FaceType;
  /** centre of mass of the face */
  readonly center: V3;
  /** outward normal (the face's orientation counted), at the point on it nearest `at` (else its middle) */
  normalAt(at?: V3): V3;
  area(): number;
  surface(): Surface;
  readonly uvBounds: UVBounds;
  /** a point on the surface at parameters as fractions of uvBounds (0…1) */
  pointOnSurface(u: number, v: number): V3;
  readonly edges: Edge[];
  readonly wires: Wire[];
  outerWire(): Wire;
  /** the face with its holes filled in */
  filled(): Face;
  /** a straight extrusion of the face along `v` */
  extrude(v: V3): Shape;
}

/** a fillet radius per edge: one size, or [start, end] for a radius that changes along it; null leaves it out */
export type FilletSize = number | ((e: Edge) => number | [number, number] | null);
/** a chamfer per edge: equal sides, or two distances with the first on `face`; null leaves it out */
export type ChamferSize = number | ((e: Edge) => number | { distances: [number, number]; face: Face } | null);

/** a body (solid or compound) — or, for drawn-on detail, a compound of lines or a wire */
export interface Shape extends Topo {
  readonly faces: Face[];
  readonly edges: Edge[];
  /** the solids in it (a solid: itself; a compound: its solids, possibly none) */
  solids(): Shape[];
  shells(): Shape[];
  /** some of its faces by themselves, as a sheet (a copy) */
  sheet?(faces: Face[]): Shape;
  /** is a point in the material? null on the skin, or where it can't be told (only a backend with it says) */
  contains?(p: V3): boolean | null;

  volume(): number;
  /**
   * Is there solid material in it — a quick sanity check for a step's result (a fillet that came out inside out or
   * empty). Where a kernel can tell without working out the volume (SMLib integrates volume slowly: seconds on a big
   * imported part, against a tenth of a second for the fillet itself), it does; otherwise it's `volume() > 0`.
   */
  hasMaterial?(): boolean;
  area(): number;
  centerOfMass(): V3;
  /** the kernel's own check finds nothing wrong (`geometry`: check the surfaces themselves too, slower) */
  isValid(geometry?: boolean): boolean;
  /** has a shell that isn't closed (gaps in the surface) */
  hasOpenShell(): boolean;
  /** where a closed solid only touches itself along a line (a hole that just reaches a wall's far side): no thickness there */
  touching?(): Edge[];

  /** `glue`: the two only meet face to face (a much quicker join) */
  fuse(other: Shape, opts?: { glue?: boolean }): Shape;
  cut(other: Shape): Shape;
  intersect(other: Shape): Shape;
  /** `edges` rounded */
  fillet(edges: Edge[], size: FilletSize): Shape;
  chamfer(edges: Edge[], size: ChamferSize): Shape;
  /** hollowed, wall `thickness` inwards, with `open` faces taken away */
  shell(open: Face[], thickness: number): Shape;
  /** cut by a plane: what's on the normal's side, the other side, and anything left lying on it */
  split(plane: Frame): { pos: Shape | null; neg: Shape | null; on: Shape | null };

  /** watertight triangles (for export) */
  mesh(o: MeshOptions): TriMesh;
  /** triangles for the view: may sample big smooth faces faster, but the same faces in the same order */
  displayMesh(o: MeshOptions): TriMesh;
  /** edges for the view: may sample long spline edges faster (and then say which are seams) */
  displayEdges(o: MeshOptions): EdgeMesh;
  /**
   * Work out which edges are smooth joins (OpenCascade records this on the edges; a kernel that can always answer
   * `Edge.continuity` makes this a no-op). Call before asking `continuity` of many edges.
   */
  encodeRegularity(tolerance: number): void;
}

/** one or more closed 2D regions (with holes), in a sketch's own coordinates */
export interface Profile {
  fuse(other: Profile): Profile;
  cut(other: Profile): Profile;
  intersect(other: Profile): Profile;
  translate(x: number, y: number): Profile;
  /** about `center` (default the origin) */
  rotate(degrees: number, center?: V2): Profile;
  /** grown (shrunk, if negative) all round */
  offset(distance: number, join: "round" | "miter" | "bevel"): Profile;
  bounds(): [V2, V2];
  /** pushed `h` along the plane's normal (or `direction`); `twist`: degrees turned over the height; `taper`: scale at the far end */
  extrude(plane: Frame, h: number, opts?: { twist?: number; direction?: V3; taper?: number }): Shape;
  /** spun round the axis (through `origin`, default the plane's), `angle` degrees (default all the way round) */
  revolve(plane: Frame, axis: V3, opts?: { origin?: V3; angle?: number }): Shape;
  /** its outline as a wire on the plane (for sweeps and lofts: one region, no holes) */
  wire(plane: Frame): Wire;
  /** the region(s) as faces on the plane */
  faces(plane: Frame): Face[];
}

/** pen for drawing an outline: start somewhere, go round, close */
export interface Pen {
  lineTo(p: V2): Pen;
  hLine(dx: number): Pen;
  hLineTo(x: number): Pen;
  /** an arc to `end` through `mid` */
  arcTo(end: V2, mid: V2): Pen;
  /** a cubic Bézier to `end` */
  bezierTo(end: V2, c1: V2, c2: V2): Pen;
  close(): Profile;
}

export interface StepItem { shape: Shape; name: string; color?: string }

/** closest points between two shapes */
export interface Closest { d: number; p1: V3; p2: V3 }

/**
 * How an offset joins its faces: "arc" rounds them (self-crossings dealt with), "intersection" keeps them sharp,
 * "simple" moves each face on its own (quick, rough), "ball" rounds them as a Minkowski sum with a ball would.
 * Callers that need a sound result try several in turn.
 */
export type OffsetMode = "arc" | "intersection" | "simple" | "ball";

/**
 * The turn a ball is made with (row-major, for Topo.transform): its poles and its seam (where its surface's angles
 * wrap round) off every plane through its middle people cut along — the three standard planes and the ones halfway
 * between them (its poles 6° to 66° off them, its seam's half-plane 33° to 90°). A ball made straight has its poles
 * on Z and its seam in the front plane, and a ball notched from the front plane then had edges lying along the seam
 * and running over a pole, which no fillet could round (SMLib's or OpenCascade's). Made turned, the same cut crosses
 * the seam somewhere along an edge, which rounds like any other.
 */
export const BALL_TURN: [V3, V3, V3] = (() => {
  const n = (v: V3): V3 => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };
  const z = n([0.37, 0.52, 0.77]), a: V3 = [0.83, -0.31, 0.46], d = a[0] * z[0] + a[1] * z[1] + a[2] * z[2];
  const x = n([a[0] - d * z[0], a[1] - d * z[1], a[2] - d * z[2]]);
  const y: V3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [[x[0], y[0], z[0]], [x[1], y[1], z[1]], [x[2], y[2], z[2]]];
})();

export interface GeomKernel {
  /** "occt", "smlib"… */
  readonly name: string;
  /** why the kernel stopped working, if it fell over inside a call (its memory can't be trusted from then on, and it
   *  refuses everything until it's started afresh); null while it's sound */
  fell?(): string | null;
  /** note every shape made from now on, so `tidy` can free those nobody wants any more (or stop noting them) */
  track?(on: boolean): void;
  /** free every shape made since `track` but these, at once (JavaScript's own collector comes round when JavaScript's
   *  memory fills, and knows nothing of what the kernel holds). `now`: the ones in use, whose working-out is kept; the rest,
   *  kept to go back to, let go of anything big that can be worked out again */
  tidy?(keep: Iterable<Topo>, now?: Iterable<Topo>): void;
  /** run `f` and free every shape made on the way, but those `kept` finds in its answer, as soon as it's over: a thing
   *  tried ten ways leaves nine bodies behind (use `within` in geom/index.ts, which does without where a backend can't) */
  within?<T>(f: () => T, kept: (answer: T) => Iterable<Topo | null | undefined>): T;

  // ------------------------------------------------------------ primitives (local frame, Z up)
  /** w × d × h, centred on the Z axis, standing on z = 0 */
  box(w: number, d: number, h: number): Shape;
  /** the box between two corners */
  boxBetween(p0: V3, p1: V3): Shape;
  /** radius `r`, height `h`, from `base` (default the origin) along `dir` (default +Z) */
  cylinder(r: number, h: number, base?: V3, dir?: V3): Shape;
  /** centred on the origin */
  sphere(r: number): Shape;
  ellipsoid(a: number, b: number, c: number): Shape;

  // ------------------------------------------------------------ curves and wires
  vertex(p: V3): Vertex;
  line(a: V3, b: V3): Edge;
  /** a full circle */
  circle(r: number, center: V3, normal: V3): Edge;
  /** an arc from a through mid to b */
  arc(a: V3, mid: V3, b: V3): Edge;
  bezier(points: V3[]): Edge;
  /** a helix (a drawn line, as a Shape): `pitch` per turn, height `h`, radius `r`, round `dir` from `center` */
  helix(pitch: number, h: number, r: number, center: V3, dir: V3, leftHand: boolean): Shape;
  /** edges joined end to end */
  wire(edges: (Edge | Wire)[]): Wire;

  // ------------------------------------------------------------ faces and solids from pieces
  /** a flat face through the points */
  polygon(points: V3[]): Face;
  /** a flat face bounded by `outer`, with holes */
  planarFace(outer: Wire, holes?: Wire[]): Face;
  /** faces that close up, sewn into a solid */
  solidFromFaces(faces: Face[]): Shape;
  /**
   * A closed solid from flat polygons that already meet edge to edge, each turned to face `outward(polygon)`:
   * vertices and edges shared from the start (no sewing — quick with thousands of facets).
   */
  polyhedron(polys: V3[][], outward: (p: V3[]) => V3): Shape;
  /**
   * A closed, consistently wound triangle mesh (vertices xyz, triangles as index triples) as a solid, kept as a mesh; null if
   * it isn't one
   */
  meshSolid(V: ArrayLike<number>, F: ArrayLike<number>): Shape | null;
  /** here's Manifold, for a backend that cuts and joins what `meshSolid` makes on its triangles (mesh2solid/join.ts loads it) */
  meshes?(manifold: unknown): void;
  /** shapes together as one compound (the inputs stay usable) */
  compound(shapes: Topo[]): Shape;

  // ------------------------------------------------------------ 2D
  pen(start: V2): Pen;
  circle2(r: number): Profile;
  rect(w: number, h: number): Profile;
  roundedRect(w: number, h: number, r: number): Profile;
  /** a regular polygon, `r` to its corners, a corner on +X */
  regularPolygon(r: number, sides: number): Profile;
  ellipse2(rx: number, ry: number): Profile;
  /** a smooth closed curve through the points */
  interpolated(points: V2[], tolerance: number): Profile;

  // ------------------------------------------------------------ 3D operations
  loft(wires: Wire[], opts: { ruled: boolean }): Shape;
  /** a closed profile wire swept along a spine; `frenet` keeps it square to the path's curvature */
  sweep(profile: Wire, spine: Wire, opts: { frenet: boolean }): Shape;
  /** an edge swept straight along `v`: a thin wall (to cut faces with) */
  prism(edge: Edge, v: V3): Shape;
  /**
   * One boolean of a body with many tools at once (much faster than one at a time). `simplify`: merge faces left on
   * one surface. null if the kernel couldn't (callers fall back to one at a time).
   */
  booleanMany(kind: "cut" | "fuse", base: Shape, tools: Shape[], opts?: { simplify?: boolean }): Shape | null;
  /** where `a` meets `b`, as edges (null if they don't meet) */
  section(a: Face | Shape, b: Shape): Shape | null;
  /** a body's faces cut along edges lying on them (still one solid); null if that didn't work */
  imprint(shape: Shape, edges: Shape): Shape | null;
  /** faces lying on one surface merged into one (null if that failed) */
  unify(shape: Shape): Shape | null;
  /** …without the strips of face up to `width` wide that a round just touching a face it's joined to can leave, what's either side joined over them; null: none, or it doesn't close so */
  slim?(shape: Shape, width: number): Shape | null;
  /** the solid grown (or shrunk, negative) by `distance` all round, as a solid; null if it failed */
  offsetSolid(shape: Shape, distance: number, mode: OffsetMode, tolerance?: number): Shape | null;
  /**
   * `faces` tapered by `angle` (degrees) from the pull direction `dir`, about the neutral plane through `neutral`
   * square to `dir`. `rejected`: a face the kernel won't taper that way (nothing else is tried).
   */
  draft(shape: Shape, faces: Face[], dir: V3, angle: number, neutral: V3): { shape: Shape | null; rejected?: Face };
  /** shortest distance between two shapes (or a point) */
  distance(a: Topo | V3, b: Topo | V3): number;
  /** shortest distance and where it is on each, null if the kernel can't tell */
  closest(a: Topo, b: Topo): Closest | null;
  /** where the straight segment a→b passes into or out of the shape's material: the points along it */
  segmentHits(shape: Shape, a: V3, b: V3): V3[];

  // ------------------------------------------------------------ files
  /** `tol`: a solid DadCAD rebuilt from a mesh is read at the tolerance its faces were stitched to (and ten times it),
   *  not from a millionth of a millimetre up — once, where that took up to four tries (backends may ignore it) */
  importStep(bytes: Uint8Array, opts?: { tol?: number }): Promise<Shape>;
  exportStep(items: StepItem[]): Blob;
  /** OpenCascade's binary BRep (how versions before v0.17 saved a mesh rebuilt as a solid; projects convert them to
   *  STEP as they open) */
  readBrep(bytes: Uint8Array): Shape | Promise<Shape>;
  /** an STL as a solid: sewn, closed and its flat facets merged (throws with a message for the person) */
  importStl(bytes: Uint8Array): Shape;
  deserialize(text: string): Shape;
}

/** something the kernel reports that a person should read */
export class KernelError extends Error {}
