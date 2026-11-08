// The occt-wasm backend: the geometry kernel interface (../api.ts) on occt-wasm (OpenCascade 8.0.1 compiled to
// WebAssembly, with its own facade of ~250 functions over u32 shape ids — https://github.com/andymai/occt-wasm).
//
// A candidate next to the OpenCascade backend (geom/occt: replicad on opencascade.js, OpenCascade 7.x). Same kernel
// family, so this one follows that backend's conventions: the same primitives built the same way, booleans simplified
// as replicad's are, OpenCascade's own BRep text for serialize. Where occt-wasm's facade has no counterpart to an
// OpenCascade class the other backend uses, the method works it out from what the facade has (and says so), or
// returns null / throws `unsupported` where the interface allows.
//
// Differences from the OpenCascade backend worth knowing (they show up in the benchmark notes):
// - edge continuity is worked out from the faces' normals (occt-wasm can't read what OpenCascade records), seams from
//   the face's wires, degenerate edges from their length;
// - isValid always checks the geometry too (occt-wasm has only the full BRepCheck);
// - offsetSolid has no "simple" mode (no PerformBySimple), and its "arc" mode can't ask for self-intersection checks;
// - 2D profiles are flat faces combined with 3D booleans (occt-wasm has no 2D curves): a fuse merges arcs that run
//   on into one, and a bevel offset is a mitred one with the corners cut;
// - closest() finds the points from the distance and projections onto the nearest vertices, edges and faces
//   (occt-wasm reports BRepExtrema's distance but not its points);
// - the ellipsoid is occt-wasm's (one B-spline face, where replicad's has six);
// - fillets, chamfers and shells come back as a solid where replicad's give a compound holding it.
import type { Closest, GeomKernel, Shape, StepItem, Topo, V3 } from "../api";
import { fixWinding, readTriangles, weld } from "../../../mesh2solid/mesh";
import { R, ax2X, build, cross, dot, f64Of, f64v, frameMatrix, idsOf, initModule, scratch, sub, u32v, unit, v3Of, withF64, withU32 } from "./core";
import { Ow, boolean, un, wrap } from "./shape";
import { WPen, circle2, ellipse2, interpolated, regularPolygon, roundedRect } from "./profile";

const line = (a: V3, b: V3) => R.makeLineEdge(a[0], a[1], a[2], b[0], b[1], b[2]);
const wireOf = (edges: number[]) => withU32(edges, (v) => R.makeWire(v));

// ---------------------------------------------------------------- solids from pieces
/** keys for points (to the micron, -0 folded into 0) */
const key = (p: V3) => `${Math.round(p[0] * 1e6) + 0},${Math.round(p[1] * 1e6) + 0},${Math.round(p[2] * 1e6) + 0}`;

/**
 * Faces from polygons that share their corners and sides from the start: one vertex per corner, one edge per side
 * (used reversed by the second face on it), one flat face per polygon, wound as given — no sewing.
 */
class SharedTopology {
  private verts = new Map<string | number, number>();
  private edges = new Map<string, { e: number; from: string | number; rev: number }>();
  vertex(k: string | number, p: V3) { let v = this.verts.get(k); if (!v) { v = R.makeVertex(p[0], p[1], p[2]); this.verts.set(k, v); } return v; }
  edge(ka: string | number, a: V3, kb: string | number, b: V3): number {
    const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    let e = this.edges.get(k);
    if (!e) { e = { e: R.makeEdge(this.vertex(ka, a), this.vertex(kb, b)), from: ka, rev: 0 }; this.edges.set(k, e); }
    if (e.from === ka) return e.e;
    return (e.rev ||= R.reverseShape(e.e));
  }
  /** a face bounded by the edges, its normal along their winding (the face is made from the wire it bounds) */
  face(edges: number[]) { return R.makeFace(wireOf(edges)); }
}

function polyhedron(polys: V3[][], outward: (p: V3[]) => V3): Shape {
  return wrap(build(() => {
    const t = new SharedTopology(), faces: number[] = [];
    for (const p0 of polys) {
      // wind it so its normal (right hand) points outward
      const n = cross(sub(p0[1], p0[0]), sub(p0[2], p0[0]));
      const p = dot(n, outward(p0)) < 0 ? [...p0].reverse() : p0;
      const ks = p.map(key);
      faces.push(t.face(p.map((q, i) => t.edge(ks[i], q, ks[(i + 1) % p.length], p[(i + 1) % p.length]))));
    }
    const s = withU32(faces, (v) => R.buildSolidFromFaces(v, 1e-6));
    if (!(R.getVolume(s) > 0)) throw new Error("polyhedron came out inside out");
    return s;
  }), "solid");
}

/** a closed, consistently wound triangle mesh as a solid built from its own topology (no sewing); null if it isn't one */
function meshSolid(V: ArrayLike<number>, F: ArrayLike<number>): Shape | null {
  const nf = F.length / 3;
  // every side used exactly twice, once each way: closed and consistently wound
  const sides = new Map<number, number>();
  const K = 0x200000;
  for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) { const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)]; const kk = a * K + b; sides.set(kk, (sides.get(kk) ?? 0) + 1); }
  for (const [kk, n] of sides) { const a = Math.floor(kk / K), b = kk % K; if (n !== 1 || sides.get(b * K + a) !== 1) return null; }
  const P = (v: number): V3 => [V[3 * v], V[3 * v + 1], V[3 * v + 2]];
  try {
    return wrap(build(() => {
      const t = new SharedTopology(), faces: number[] = [];
      for (let i = 0; i < nf; i++) {
        const a = F[3 * i], b = F[3 * i + 1], c = F[3 * i + 2];
        const pa = P(a), pb = P(b), pc = P(c), n = cross(sub(pb, pa), sub(pc, pa));
        if (Math.hypot(n[0], n[1], n[2]) < 1e-14) continue;   // a sliver: its sides are still shared by its neighbours
        faces.push(t.face([t.edge(a, pa, b, pb), t.edge(b, pb, c, pc), t.edge(c, pc, a, pa)]));
      }
      if (!faces.length) throw new Error("no faces");
      let s = withU32(faces, (v) => R.buildSolidFromFaces(v, 1e-6));
      if (R.getVolume(s) < 0) s = R.reverseShape(s);
      return s;
    }), "solid");
  } catch { return null; }
}

/** a shape an offset gave back (a shell, or a compound) as a solid */
function asSolid(id: number): number {
  const t = R.getShapeType(id);
  if (t === "solid") return id;
  if (t === "shell") return R.makeSolid(id);
  const solids = idsOf(R.getSubShapes(id, "solid"));
  if (solids.length === 1) return solids[0];
  const shells = idsOf(R.getSubShapes(id, "shell"));
  if (shells.length === 1) return R.makeSolid(shells[0]);
  throw new Error("offset didn't make one solid");
}

// ---------------------------------------------------------------- distances
const pointOf = (x: Topo | V3): V3 | null => (Array.isArray(x) ? (x as V3) : null);
function distance(a: Topo | V3, b: Topo | V3): number {
  const pa = pointOf(a), pb = pointOf(b);
  if (pa && pb) return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]);
  if (!pa && !pb) return R.distanceBetween(un(a as Topo), un(b as Topo));
  return scratch(() => {
    const ia = pa ? R.makeVertex(pa[0], pa[1], pa[2]) : un(a as Topo), ib = pb ? R.makeVertex(pb[0], pb[1], pb[2]) : un(b as Topo);
    return R.distanceBetween(ia, ib);
  });
}

type Piece = { kind: "vertex" | "edge" | "face"; id: number };
const boxGap = (p: V3, b: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }) =>
  Math.hypot(Math.max(b.xmin - p[0], 0, p[0] - b.xmax), Math.max(b.ymin - p[1], 0, p[1] - b.ymax), Math.max(b.zmin - p[2], 0, p[2] - b.zmax));
const boxBoxGap = (a: any, b: any) =>
  Math.hypot(Math.max(b.xmin - a.xmax, 0, a.xmin - b.xmax), Math.max(b.ymin - a.ymax, 0, a.ymin - b.ymax), Math.max(b.zmin - a.zmax, 0, a.zmin - b.zmax));
/** the lowest-dimensional piece of `s` (a vertex, else an edge, else a face) as near `other` as `d` */
function nearestPiece(s: number, other: number, d: number, eps: number): Piece | null {
  const t = R.getShapeType(s);
  if (t === "vertex") return { kind: "vertex", id: s };
  const ob = R.getBoundingBoxLoose(other, false);
  for (const v of idsOf(R.getSubShapes(s, "vertex"))) {
    if (boxGap(v3Of(R.vertexPosition(v)), ob) > d + eps) continue;
    if (R.distanceBetween(v, other) <= d + eps) return { kind: "vertex", id: v };
  }
  const near = (id: number) => boxBoxGap(R.getBoundingBoxLoose(id, false), ob) <= d + eps && R.distanceBetween(id, other) <= d + eps;
  if (t === "edge") return { kind: "edge", id: s };
  for (const e of idsOf(R.getSubShapes(s, "edge"))) if (near(e)) return { kind: "edge", id: e };
  if (t === "face") return { kind: "face", id: s };
  for (const f of idsOf(R.getSubShapes(s, "face"))) if (near(f)) return { kind: "face", id: f };
  return null;
}
/** a point on an edge or face, about its middle */
function midPoint(pc: Piece): V3 {
  if (pc.kind === "edge") { const r = f64Of(R.curveParameters(pc.id)); return v3Of(R.curvePointAtParam(pc.id, (r[0] + r[1]) / 2)); }
  const b = f64Of(R.uvBounds(pc.id));
  return v3Of(R.pointOnSurface(pc.id, (b[0] + b[1]) / 2, (b[2] + b[3]) / 2));
}
/** the point of a piece nearest p */
function project(pc: Piece, p: V3): V3 {
  if (pc.kind === "vertex") return v3Of(R.vertexPosition(pc.id));
  if (pc.kind === "edge") return v3Of(R.projectPointOnEdge(pc.id, p[0], p[1], p[2]));
  return v3Of(R.projectPointOnFace(pc.id, p[0], p[1], p[2]));
}
/**
 * Closest points, from BRepExtrema's distance: the nearest piece of `a` to `b`, the nearest piece of `b` to that,
 * and the points by projecting one onto the other (alternately, between two edges or faces). The pair is checked
 * against the distance: null if it doesn't agree.
 */
function closest(a: Topo, b: Topo): Closest | null {
  try {
    return scratch(() => {
      const ia = un(a), ib = un(b), d = R.distanceBetween(ia, ib), eps = 1e-6 * Math.max(1, d);
      const pa = nearestPiece(ia, ib, d, eps);
      if (!pa) return null;
      const pb = nearestPiece(ib, pa.id, d, eps);
      if (!pb) return null;
      let p1: V3, p2: V3;
      if (pa.kind === "vertex") { p1 = project(pa, [0, 0, 0]); p2 = project(pb, p1); }
      else if (pb.kind === "vertex") { p2 = project(pb, [0, 0, 0]); p1 = project(pa, p2); }
      else {
        // start from the middle of a's piece (a point on it: a centre of mass can be off it, or on a sphere's centre)
        p1 = midPoint(pa);
        p2 = project(pb, p1);
        p1 = project(pa, p2);
        for (let i = 0; i < 200; i++) {
          const q2 = project(pb, p1), q1 = project(pa, q2);
          const moved = Math.hypot(q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]) + Math.hypot(q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]);
          p1 = q1; p2 = q2;
          if (moved < 1e-10 * Math.max(1, d)) break;
        }
      }
      const got = Math.hypot(p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]);
      return Math.abs(got - d) <= Math.max(1e-6, 1e-5 * d) ? { d, p1, p2 } : null;
    });
  } catch { return null; }
}

// ---------------------------------------------------------------- files
function importStl(bytes: Uint8Array): Shape {
  let raw: number;
  try { raw = R.importStlBinary(bytes); } catch { throw new Error("Couldn't read that STL"); }
  let keep = 0;
  try {
    const tris = R.subShapeCount(raw, "face");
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
    keep = build(() => {
      const sewed = withU32([raw], (v) => R.sew(v, 1e-4));
      let solid: number;
      try {
        const shells = R.getShapeType(sewed) === "shell" ? [sewed] : idsOf(R.getSubShapes(sewed, "shell"));
        solid = shells.length === 1 ? R.makeSolid(shells[0]) : withU32(shells.length ? shells : [sewed], (v) => R.sewAndSolidify(v, 1e-6));
        if (R.getShapeType(solid) !== "solid") throw new Error("not a solid");
      } catch { throw new Error("The mesh has holes — it can't become a solid (try repairing it first)"); }
      try { if (R.getVolume(solid) < 0) solid = R.reverseShape(solid); } catch { /* */ }
      if (tris <= 60_000) {
        try { const merged = R.unifySameDomain(solid); if (R.subShapeCount(merged, "face")) solid = merged; } catch { /* keep the faceted solid */ }
      }
      return solid;
    });
    return wrap(keep);
  } finally { R.release(raw); }
}
const rgb = (hex: string): [number, number, number] => {
  let c = hex.replace(/^#/, "");
  if (c.length === 3) c = c.replace(/(.)/g, "$1$1");
  return [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255) as [number, number, number];
};
/** a STEP file with a named, coloured part per item (as replicad's exportSTEP: red where no colour is given) */
function exportStep(items: StepItem[]): Blob {
  const doc = R.xcafNewDocument();
  try {
    items.forEach((it, i) => {
      const label = R.xcafAddShape(doc, un(it.shape));
      R.xcafSetName(doc, label, it.name || `part ${i + 1}`);
      const [r, g, b] = rgb(it.color || "#f00");
      R.xcafSetColor(doc, label, r, g, b);
    });
    return new Blob([R.xcafExportSTEP(doc)], { type: "application/STEP" });
  } finally { R.xcafClose(doc); }
}

// ---------------------------------------------------------------- the kernel
export const occtwasm: GeomKernel = {
  name: "occtwasm",

  // the box as replicad's makeBaseBox draws it (an outline from (-w/2, d/2), clockwise, pushed up h), so its faces and
  // edges come in the same order
  box: (w, d, h) => wrap(build(() => {
    const p: V3[] = [[-w / 2, d / 2, 0], [w / 2, d / 2, 0], [w / 2, -d / 2, 0], [-w / 2, -d / 2, 0]];
    return R.extrude(R.makeFace(wireOf(p.map((q, i) => line(q, p[(i + 1) % 4])))), 0, 0, h);
  }), "solid"),
  boxBetween: (p0, p1) => wrap(R.makeBoxFromCorners(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]), "solid"),
  cylinder(r, h, base, dir) {
    if (!base && !dir) return wrap(R.makeCylinder(r, h), "solid");
    // placed as gp_Ax2(base, dir) would put it
    const b = base ?? [0, 0, 0], Z = unit(dir ?? [0, 0, 1]), X = ax2X(Z), Y = cross(Z, X);
    return wrap(build(() => withF64(frameMatrix(b, X, Y, Z), (m) => R.located(R.makeCylinder(r, h), m))), "solid");
  },
  sphere: (r) => wrap(R.makeSphere(r), "solid"),
  ellipsoid: (a, b, c) => wrap(R.makeEllipsoid(a, b, c)),

  vertex: (p) => wrap(R.makeVertex(p[0], p[1], p[2]), "vertex"),
  line: (a, b) => wrap(line(a, b), "edge"),
  circle: (r, c, n) => wrap(R.makeCircleEdge(c[0], c[1], c[2], n[0], n[1], n[2], r), "edge"),
  arc: (a, m, b) => wrap(R.makeArcEdge(a[0], a[1], a[2], m[0], m[1], m[2], b[0], b[1], b[2]), "edge"),
  bezier: (pts) => wrap(withF64(pts.flat(), (v) => R.makeBezierEdge(v)), "edge"),
  helix: (pitch, h, r, c, dir, left) => wrap(R.makeHelixWireHanded(c[0], c[1], c[2], dir[0], dir[1], dir[2], pitch, h, r, left), "wire"),
  // (a wire in the list goes in as its edges, in order)
  wire: (edges) => wrap(build(() => wireOf(edges.flatMap((e) => ((e as Ow).kind === "wire" ? idsOf(R.iterShapes(un(e))) : [un(e)])))), "wire"),

  polygon(pts) {
    if (pts.length < 3) throw new Error("You need at least 3 points to make a polygon");
    return wrap(build(() => R.makeFace(wireOf(pts.map((p, i) => line(p, pts[(i + 1) % pts.length]))))), "face");
  },
  planarFace: (outer, holes = []) => wrap(build(() => {
    const f = R.makeFace(un(outer));
    return holes.length ? withU32(holes.map(un), (v) => R.addHolesInFace(f, v)) : f;
  }), "face"),
  solidFromFaces(faces) {
    const s = withU32(faces.map(un), (v) => R.sewAndSolidify(v, 1e-6));
    if (R.getShapeType(s) !== "solid") { R.release(s); throw new Error("Could not make a solid of faces and shells"); }
    return wrap(s, "solid");
  },
  polyhedron,
  meshSolid,
  compound: (shapes) => wrap(withU32(shapes.map(un), (v) => R.makeCompound(v)), "compound"),

  pen: (start) => new WPen(start),
  circle2,
  rect: (w, h) => roundedRect(w, h, 0),
  roundedRect,
  regularPolygon,
  ellipse2,
  interpolated,

  loft: (wires, opts) => wrap(withU32(wires.map(un), (v) => R.loft(v, true, opts.ruled))),
  // MakePipeShell with right-corner transitions, corrected-Frenet unless `frenet` (as the OpenCascade backend asks)
  sweep: (profile, spine, opts) => wrap(R.sweepFull(un(profile), un(spine), opts.frenet ? 1 : 0, 0, 0, 1, 0, false, 0, 1, false, false, 0, 0, 0, 0, 0, 0, 0, 0, 1)),
  prism: (edge, v) => wrap(R.extrude(un(edge), v[0], v[1], v[2])),
  booleanMany(kind, base, tools, opts) {
    try { return wrap(boolean(kind === "cut" ? 1 : 0, [un(base)], tools.map(un), 0, opts?.simplify ? 1e-3 : 0)); } catch { return null; }
  },
  section(a, b) {
    try {
      const s = R.section(un(a), un(b));
      if (R.subShapeCount(s, "edge") > 0) return wrap(s);
      R.release(s);
      return null;
    } catch { return null; }
  },
  imprint(shape, edges) {
    try {
      const id = build(() => {
        const res = withU32([un(edges)], (v) => R.split(un(shape), v));
        const solids = R.getShapeType(res) === "solid" ? [res] : idsOf(R.getSubShapes(res, "solid"));
        return solids.length === 1 ? solids[0] : 0;
      });
      return id ? wrap(id, "solid") : null;
    } catch { return null; }
  },
  unify(shape) { try { return wrap(R.unifySameDomain(un(shape))); } catch { return null; } },
  /**
   * occt-wasm's offset is PerformByJoin without the self-intersection pass: "ball" exactly, "intersection" as the
   * OpenCascade backend asks, "arc" without the pass (so a rounding smaller than an inward offset fails, where the
   * OpenCascade backend's copes), and no "simple" at all (there's no PerformBySimple to call).
   */
  offsetSolid(shape, d, mode, tolerance = 1e-3) {
    if (mode === "simple") return null;
    try { return wrap(build(() => asSolid(R.offsetWithJoin(un(shape), d, tolerance, mode === "intersection" ? 1 : 0))), "solid"); }
    catch { return null; }
  },
  draft(shape, faces, dir, angle, neutral) {
    const ids = faces.map(un), n = unit(dir);
    try {
      const fv = u32v(ids), av = f64v(ids.map(() => (angle * Math.PI) / 180));
      try { return { shape: wrap(R.draftFaces(un(shape), fv, av, n[0], n[1], n[2], neutral[0], neutral[1], neutral[2], n[0], n[1], n[2])) }; }
      finally { fv.delete(); av.delete(); }
    } catch (e) {
      // occt-wasm names the face it couldn't taper by its id
      const m = /face (\d+)/.exec(String((e as Error)?.message ?? e));
      const f = m ? faces.find((x) => un(x) === +m[1]) : undefined;
      return f ? { shape: null, rejected: f } : { shape: null };
    }
  },
  distance,
  closest,
  segmentHits(shape, a, b) {
    try {
      return scratch(() => {
        const res = R.common(un(shape), line(a, b));
        return idsOf(R.getSubShapes(res, "vertex")).map((v) => v3Of(R.vertexPosition(v)));
      });
    } catch { return []; }
  },

  importStep: async (bytes) => wrap(R.importStep(new TextDecoder().decode(bytes))),
  exportStep,
  readBrep: (bytes) => wrap(R.fromBREPBinary(bytes)),
  importStl,
  deserialize: (text) => wrap(R.fromBREP(text)),
};

/** load occt-wasm (its .wasm is found next to its JS unless given) and start the backend */
export async function loadOcctWasm(wasm?: string | URL | ArrayBuffer | Uint8Array): Promise<GeomKernel> {
  await initModule(wasm);
  return occtwasm;
}
// (for the benchmark: the arena's live shape count, to see that nothing leaks)
export const liveShapes = () => R.getShapeCount();
