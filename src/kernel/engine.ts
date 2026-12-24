// The DadCAD modeling engine: evaluates a CadDoc feature timeline with the geometry kernel (./geom — SMLib through
// WASMLib in the app; OpenCascade for imports and comparisons) and produces meshes + metadata. Pure module – runs in
// a Web Worker in the app and in Node for tests.
import { holePositions } from "../core/holepattern";
import { K, within, XY, XZ, type Edge, type Face, type Frame, type Profile, type Shape, type Surface, type Topo, type Vertex, type Wire } from "./geom";
import { hasty, withPatience } from "./geom/patience";
import { arcThrough, type VPrim } from "../io/vector";
import { evaluate, evaluateRaw, paramCtx, type EvalCtx } from "../core/expr";
import { findRegions, regionsForSeeds, type Loop, type Region } from "../core/regions";
import { solveSketch, solverReady } from "../core/solver";
import { findThread, minorDiameter, fundamentalH } from "../core/threads";
import type {
  BoolOp, CadDoc, ConstructGeom, EdgeRef, FaceRef, Feature, PlaneDef, ProjLink, SketchFeature, ThreadSpec, Vec3,
} from "../core/types";
import { activeFeatures, fillStamp, isConstructId } from "../core/types";
import { add, angleInArc, cross, dot, norm, scale, sub, toLocal, toWorld, yDir } from "../core/vec";
import { chainFrom, primPts, primSig, projectConstruct, syncSplineEnds, type ProjPrim } from "../sketcher/ops";
import { curveBeziers } from "../core/spline";
import { around, sector } from "./around";
import { gearSolid, hingeLeaves, knurlCut, knurlInner, knurlRing, snapHook } from "./generators";
import { capRatio, textSolid, wrappedTextSolids } from "./text";
import { BLOCK_MAGNETS, INSERTS, NUTS, fitAdd } from "../core/fasteners";
import { featureGizmo, featureHandles, type GizmoGeom, type HandleGeom } from "./handles";
import { constructPoint, namedOrConstructAxis, namedOrConstructPlane, resolveConstruct } from "./construct";
import { librarySolid } from "./library";
import { scadSolid } from "./scadbuild";
import { runScad, scadParams } from "../core/scad";
import { fastCombine, fastReady, moveMesh, shiftMat, turnMat, type FaceMesh, type FastOp, type Mat34 } from "./fastbool";
import { hollow } from "./hollow";
import { pushedAlong } from "./push";
import { taper } from "./taper";
import { weigh } from "./verify";
import { again, blend, blendMany, careful, edgesGone, mostFor, notSmooth, roundedOnly, type BlendKind } from "./blend";
import { stripBeside } from "./narrow";

/**
 * `imprints`: lines a Split Face cut into this body's faces (as edges, where they lie in the model). Merging faces
 * (ours, and the kernel's own after booleans) would quietly undo those splits, so they're cut in again each time
 * the body changes.
 */
export interface BodyState {
  shape: Shape; threaded?: boolean; source: string; imprints?: Shape[];
  /**
   * Quick-look detail drawn on the body instead of built into it (preview engines only): the helix of a thread, the
   * crosshatch of a knurl, as wires where they lie in the model. They travel with the body (move, pattern, mirror,
   * combine) and are swapped for the real geometry when exporting.
   */
  cosmetic?: Shape[];
  /**
   * Paint, in order: a whole-body coat (`at` null) or a spot on one face (where it was tapped, moved with the body).
   * Turned into a colour per face when the body is meshed: each spot colours the face it lies on.
   */
  paint?: PaintMark[];
  /**
   * Drawn instead of meshing `shape` (a quick boolean while a size is dragged, see fastbool.ts): `shape` is then the
   * body as it was before that step, so nothing may build on it — only the step being dragged ever gets one.
   */
  preview?: BodyMesh;
}
export interface PaintMark { at: Vec3 | null; color: string }
/** how much detail to build: "full" makes real threads and knurls; "preview" draws them on plain surfaces */
export type Detail = "full" | "preview";
type State = Map<string, BodyState>;

/** `bodies`: the bodies this feature added or reshaped (what the camera keeps in view while it's being edited) */
export interface FeatureStatus {
  id: string; error?: string; warning?: string; ms: number; bodies?: string[];
  /** where the feature did its work: the box of what it added or cut away (a cut only where it met the part) — the view frames this while the feature is open */
  box?: [Vec3, Vec3];
  /** which way the faces and edges it works on faced, before it changed them (the view looks at them from there) */
  normals?: Vec3[];
  /** an extrusion left to work out new / join / cut for itself: what it did */
  autoOp?: "new" | "join" | "cut";
  /** it had nothing to do (a round on an edge an earlier round took in): the part is as it was, and the warning says so */
  idle?: boolean;
  /** a round or bevel made a hair (under 1%) smaller than asked, where the exact size would come to a point */
  shy?: boolean;
}
export interface BodyMesh {
  id: string;
  vertices: Float32Array; normals: Float32Array; triangles: Uint32Array;
  faceGroups: Int32Array;  // [start,count] pairs (triangle-index ranges)
  edges: Float32Array; edgeGroups: Int32Array; // [start,count] pairs (vertex ranges in lines)
  /** each edge → the first edge of the curve it's drawn as (a circle the kernel cut in two at a ball's pole is one) */
  edgeJoin?: Int32Array;
  faceTypes: string[];
  bbox: [Vec3, Vec3];
  /** quick-look thread / knurl lines (segment pairs), drawn on the body */
  cosmetic?: Float32Array;
  /** faces whose triangles aren't right, however they were asked for */
  wrong?: number;
  /** export with printer compensation: how many round holes were widened */
  widened?: number;
  /** painted colour per face (null: the body's own colour) */
  faceColors?: (string | null)[];
}
export interface EvalResult {
  bodies: BodyMesh[];
  status: FeatureStatus[];
  /** what evaluating a sketch changed (solved positions, linked projections following the model) — written back into the document */
  sketchUpdates: Record<string, { points: { id: string; x: number; y: number }[]; radii?: { id: string; r: number }[]; links?: ProjLink[]; ranges?: { id: string; range: [number, number] }[]; plane?: PlaneDef }>;
  ms: number;
  /** drag arrows for the feature named by `doc.focus` (the one open in the panel) */
  handles?: HandleGeom[];
  /** the position control for the open tool (things it places or moves) */
  gizmo?: GizmoGeom | null;
  /** construction planes, axes and points, where they work out to */
  constructs: { id: string; geom: ConstructGeom }[];
  /** embedded pockets (Hole → embed): the top of each, in Z as the part sits — where the print has to pause */
  pauses: { id: string; z: number }[];
  /** the step being dragged was combined quickly on meshes (see fastbool.ts): for the view only, an exact build follows */
  fast?: boolean;
}

// ---------------------------------------------------------------- helpers
function ctxOf(doc: CadDoc): EvalCtx {
  const { errors: _e, ...ctx } = paramCtx(doc.params, doc.units);
  return ctx;
}

const frame = (pl: PlaneDef): Frame => ({ origin: pl.origin, xDir: pl.xDir, normal: pl.normal });

function loopDrawing(l: Loop): Profile {
  if (l.segs.length === 1) {
    const s = l.segs[0];
    if (s.kind === "circle") return K.circle2(s.r).translate(s.c[0], s.c[1]);
    if (s.kind === "arc") return K.circle2(s.r).translate(s.c[0], s.c[1]);
  }
  let pen = K.pen(l.segs[0].kind === "circle" ? [0, 0] : (l.segs[0] as any).a);
  for (let i = 0; i < l.segs.length; i++) {
    const s = l.segs[i];
    const last = i === l.segs.length - 1;
    if (s.kind === "line") { if (!last) pen = pen.lineTo(s.b) as any; }
    else if (s.kind === "arc") pen = pen.arcTo(s.b, s.m) as any;
    else if (s.kind === "bez") {
      // spline pieces: real cubic Béziers, so extrusions come out smooth (not faceted)
      s.ctrl.forEach((b, k) => { pen = pen.bezierTo(k === s.ctrl.length - 1 ? s.b : b[3], b[1], b[2]) as any; });
    }
  }
  return pen.close();
}
function regionDrawing(r: Region): Profile {
  let d = loopDrawing(r.outer);
  for (const h of r.holes) d = d.cut(loopDrawing(h));
  return d;
}
function profileDrawing(sk: SketchFeature, seeds: [number, number][] | "all"): Profile {
  return regionsDrawing(regionsForSeeds(findRegions(sk), seeds));
}
function regionsDrawing(regions: Region[]): Profile {
  if (!regions.length) throw new Error("No closed profile selected");
  let d = regionDrawing(regions[0]);
  for (const r of regions.slice(1)) d = d.fuse(regionDrawing(r));
  return d;
}
/** a sketch region reflected across the line through `o` along `d` (unit) */
function mirrorRegion(r: Region, o: [number, number], d: [number, number]): Region {
  const f = (p: readonly number[]): [number, number] => {
    const x = p[0] - o[0], y = p[1] - o[1], t = x * d[0] + y * d[1];
    return [o[0] + 2 * t * d[0] - x, o[1] + 2 * t * d[1] - y];
  };
  const seg = (s: Loop["segs"][number]): Loop["segs"][number] => {
    switch (s.kind) {
      case "line": return { kind: "line", a: f(s.a), b: f(s.b) };
      case "arc": return { ...s, a: f(s.a), b: f(s.b), c: f(s.c), m: f(s.m), ccw: !s.ccw };
      case "circle": return { kind: "circle", c: f(s.c), r: s.r };
      case "bez": return { ...s, a: f(s.a), b: f(s.b), m: f(s.m), ctrl: s.ctrl.map((b) => b.map(f) as typeof b) };
    }
  };
  const loop = (l: Loop): Loop => ({ segs: l.segs.map(seg), poly: l.poly.map(f), area: l.area });
  return { ...r, outer: loop(r.outer), holes: r.holes.map(loop), seed: f(r.seed), poly: r.poly.map((p) => p.map(f)) };
}
/**
 * A sketch's regions turned round a line in their plane (through `o` along `d`), `angle` degrees. A kernel can only
 * sweep what lies on one side of the axis — given a circle across it, SMLib makes a broken one-face "solid" (volume 0,
 * or 1 mm³, or 40% too much), so a circle turned round its diameter made nothing. What crosses is cut at the axis:
 * all the way round, the far side is folded onto the near one (it sweeps the same space) and turned once — a circle
 * gives a ball; part of the way round, each side is turned on its own (they sweep opposite ways) and joined.
 */
function revolveRegions(regions: Region[], pl: Frame, o: [number, number], d0: [number, number], angle: number,
  origin: Vec3, dir: Vec3): Shape {
  const L = Math.hypot(d0[0], d0[1]), d: [number, number] = [d0[0] / L, d0[1] / L];
  // which side of the axis the outlines reach (their polygons: arcs within a hair of their curve)
  let lo = 0, hi = 0, size = 0;
  for (const r of regions) for (const p of r.poly) for (const q of p) {
    const s = (q[0] - o[0]) * -d[1] + (q[1] - o[1]) * d[0];
    lo = Math.min(lo, s); hi = Math.max(hi, s);
    size = Math.max(size, Math.abs(q[0] - o[0]), Math.abs(q[1] - o[1]));
  }
  const eps = 1e-6 * Math.max(1, size);
  const all = () => regionsDrawing(regions);
  if (!(lo < -eps && hi > eps)) return all().revolve(pl, dir, { origin, angle });
  // the half plane on the left of the axis (+) or the right (−), a square well past the outlines
  const S = 4 * (size + 1);
  const half = (side: 1 | -1): Profile => {
    const n: [number, number] = [-d[1] * side, d[0] * side];
    const at = (u: number, v: number): [number, number] => [o[0] + d[0] * u + n[0] * v, o[1] + d[1] * u + n[1] * v];
    const pts = side > 0 ? [at(-S, 0), at(S, 0), at(S, S), at(-S, S)] : [at(-S, 0), at(-S, S), at(S, S), at(S, 0)];
    let pen = K.pen(pts[0]);
    for (const q of pts.slice(1)) pen = pen.lineTo(q) as any;
    return pen.close();
  };
  // the side with more of the outline is the near one
  const near: 1 | -1 = hi >= -lo ? 1 : -1;
  const mirrored = regions.map((r) => mirrorRegion(r, o, d));
  // the same on both sides (a circle round its diameter): from half a turn on, the two sides sweep every angle
  // between them, so it's the near half all the way round — one sweep, no join
  const symmetric = mirrored.every((m) => regions.some((r) => sameOutline(m, r, eps * 100)));
  if (angle >= 360 - 1e-9 || (symmetric && angle >= 180 - 1e-9)) {
    const folded = symmetric ? all() : all().fuse(regionsDrawing(mirrored));
    return folded.intersect(half(near)).revolve(pl, dir, { origin, angle: 360 });
  }
  const a = all().intersect(half(1)).revolve(pl, dir, { origin, angle });
  const b = all().intersect(half(-1)).revolve(pl, dir, { origin, angle });
  const both = a.fuse(b) as Shape;
  // (the kernel's join can drop a piece where the two only touch: never less than either side alone)
  const va = a.volume(), vb = b.volume(), v = both.volume();
  if (!(v > Math.max(va, vb) * (1 - 2e-3)) || !(v < (va + vb) * (1 + 2e-3)))
    throw new Error("The two sides of the axis wouldn't join — move the shape to one side of the axis, or turn it all the way round");
  return both;
}
/** two regions with the same outline and holes, to within `tol` (each one's polygon points on the other's) */
function sameOutline(a: Region, b: Region, tol: number): boolean {
  if (a.poly.length !== b.poly.length || Math.abs(a.area - b.area) > 1e-3 * Math.max(a.area, b.area)) return false;
  const near = (q: readonly number[], ps: readonly (readonly (readonly number[])[])[]) => {
    for (const p of ps) for (let i = 0; i < p.length; i++) {
      const s = p[i], e = p[(i + 1) % p.length], dx = e[0] - s[0], dy = e[1] - s[1], L2 = dx * dx + dy * dy;
      const t = L2 > 0 ? Math.max(0, Math.min(1, ((q[0] - s[0]) * dx + (q[1] - s[1]) * dy) / L2)) : 0;
      if (Math.hypot(q[0] - s[0] - t * dx, q[1] - s[1] - t * dy) <= tol) return true;
    }
    return false;
  };
  return a.poly.every((p) => p.every((q) => near(q, b.poly))) && b.poly.every((p) => p.every((q) => near(q, a.poly)));
}

const bbCache = new WeakMap<object, [Vec3, Vec3]>();
/** Fast bounding box (uses triangulation when available; replicad's optimal box is very slow on threads). */
export function bboxOf(s: Topo): [Vec3, Vec3] {
  const hit = bbCache.get(s); if (hit) return hit;
  const out = s.bbox() as [Vec3, Vec3];
  bbCache.set(s, out);
  return out;
}
/** exact (geometry, not triangulation) bounding box — for putting parts precisely on the bed */
const exactBox = (s: Shape): [Vec3, Vec3] => s.exactBbox() as [Vec3, Vec3];
/** the seam of a round face: an edge that bounds one and the same face on both sides */
function isSeam(shape: Shape, e: Edge): boolean {
  try { for (const f of shape.faces) if (f.geomType !== "PLANE" && e.isSeamOf(f)) return true; } catch { /* */ }
  return false;
}
function bboxOverlap(a: [Vec3, Vec3], b: [Vec3, Vec3], tol = 1e-4) {
  for (let i = 0; i < 3; i++) if (a[1][i] < b[0][i] - tol || b[1][i] < a[0][i] - tol) return false;
  return true;
}
function diag(b: [Vec3, Vec3]) { return Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]); }
/** a sound solid with something in it (OpenCascade's own check) */
function validSolid(s: Shape): boolean {
  try { return s.isValid() && (s.hasMaterial ? s.hasMaterial() : s.volume() > 1e-9); } catch { return false; }
}
function isEmpty(s: Shape | null | undefined) {
  if (!s) return true;
  try { return s.isNull || s.faces.length === 0; } catch { return true; }
}
const sizeText = (mm: number, units?: string) => (units === "in" ? `${+(mm / 25.4).toFixed(3)} in` : `${+mm.toFixed(2)} mm`);
/** two sizes a hair apart, with as many digits as it takes to tell them apart */
function twoSizes(a: number, b: number, units?: string): [string, string] {
  const k = units === "in" ? 1 / 25.4 : 1, from = units === "in" ? 3 : 2;
  for (let d = from; d < 6; d++) {
    const x = (a * k).toFixed(d), y = (b * k).toFixed(d);
    if (x !== y) return [`${+x} ${units === "in" ? "in" : "mm"}`, `${+y} ${units === "in" ? "in" : "mm"}`];
  }
  return [sizeText(a, units), sizeText(b, units)];
}
/** why a fillet or chamfer didn't come off: `most` is the biggest size that does (0: none, -1: not known) */
function tooBig(type: "fillet" | "chamfer", most: number, several: boolean, units?: string, size = 0): string {
  const what = type === "fillet" ? "fillet" : "chamfer", those = several ? "those edges" : "that edge";
  // (next to nothing, for an edge that has room: it's what lies beside it, not the size)
  if (most > 0 && most < 0.25 && most < 0.15 * size) return `Couldn't ${what} ${those}: ${sizeText(most, units)} is the most ${several ? "they" : "it"} would take — try this step before the one that made the edges beside ${several ? "them" : "it"}`;
  if (most > 0) return `Too big for ${those}: ${sizeText(most, units)} is about the most ${several ? "they" : "it"} can take`;
  if (most === 0) return several ? `Couldn't ${what} those edges together — try fewer at a time, or put this step before the one that made the edges beside them` : `Couldn't ${what} that edge — try this step before the one that made the edges beside it`;
  return `${type === "fillet" ? "Fillet" : "Chamfer"} failed — try a smaller size`;
}
/** solid material in it: the kernel's quick answer where it has one, else a positive volume */
function hasMaterial(s: Shape): boolean {
  try { return s.hasMaterial ? s.hasMaterial() : s.volume() > 0; } catch { return false; }
}

/** Rotate+translate a shape built in the local Z-up frame onto a plane. */
function placeOnPlane<T extends Topo>(s: T, pl: PlaneDef): T {
  const x = norm(pl.xDir), z = norm(pl.normal), y = norm(cross(z, x));
  // rotation matrix columns = x,y,z ; convert to axis-angle
  const m = [[x[0], y[0], z[0]], [x[1], y[1], z[1]], [x[2], y[2], z[2]]];
  const tr = m[0][0] + m[1][1] + m[2][2];
  let ang = Math.acos(Math.max(-1, Math.min(1, (tr - 1) / 2)));
  let out: any = s;
  if (ang > 1e-9) {
    let axis: Vec3;
    if (Math.abs(ang - Math.PI) < 1e-6) {
      // 180°: axis from diagonal
      const xx = Math.sqrt(Math.max(0, (m[0][0] + 1) / 2)), yy = Math.sqrt(Math.max(0, (m[1][1] + 1) / 2)), zz = Math.sqrt(Math.max(0, (m[2][2] + 1) / 2));
      axis = [xx, m[0][1] >= 0 ? yy : -yy, m[0][2] >= 0 ? zz : -zz];
      if (xx < 1e-6) axis = [0, yy, m[1][2] >= 0 ? zz : -zz];
    } else {
      axis = [m[2][1] - m[1][2], m[0][2] - m[2][0], m[1][0] - m[0][1]];
    }
    out = out.rotate((ang * 180) / Math.PI, [0, 0, 0], norm(axis));
  }
  return out.translate(pl.origin) as T;
}

let relaxedHits = 0;
/** Edge references are stored as a point on the edge; after upstream edits we take the nearest edge,
 *  first strictly, then (with a warning) within a looser radius. */
export function nearestEdge(s: Shape, p: Vec3): Edge | null {
  let best: Edge | null = null, bd = Infinity;
  const v = K.vertex(p);
  // a point where edges meet (a circle's start, on the seam line down a cylinder) is on all of them: never the seam,
  // and rather the edge it's partway along than one it's the end of
  const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const rank = (e: Edge) => (isSeam(s, e) ? 2 : 0) + (Math.min(dist(e.startPoint, p), dist(e.endPoint, p)) < 1e-6 && !(dist(e.startPoint, e.endPoint) < 1e-9) ? 1 : 0);
  let br = 0, second = Infinity;
  // nearest boxes first, and none whose box is too far to matter: an exact distance to every edge of a big imported
  // part is seconds (the box is from a few points along the edge: loosened a little, for the curve between them)
  const boxed = s.edges.map((e) => {
    let lb = 0;
    try {
      const b = bboxOf(e), g = Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]);
      const o = [0, 1, 2].map((k) => Math.max(b[0][k] - p[k], 0, p[k] - b[1][k]));
      lb = Math.max(0, Math.hypot(o[0], o[1], o[2]) - 0.1 * g - 1e-6);
    } catch { /* measured exactly */ }
    return { e, lb };
  }).sort((a, b) => a.lb - b.lb);
  for (const { e, lb } of boxed) {
    // (past here nothing can be nearer, tie with the nearest, or come near enough second to matter)
    if (lb > bd + 1e-6 && lb > bd * 1.35 + 1e-9) break;
    let d: number;
    try { d = K.distance(v, e); } catch { continue; }
    if (d < bd - 1e-6) { second = bd; bd = d; best = e; br = -1; }
    else if (d < bd + 1e-6 && best) { if (br < 0) br = rank(best); const r = rank(e); if (r < br) { best = e; br = r; bd = Math.min(bd, d); } }
    else if (d < second) second = d;
  }
  const dg = diag(bboxOf(s));
  if (bd <= Math.max(0.5, dg * 0.02)) return best;
  if (bd <= Math.max(2, dg * 0.12)) { relaxedHits++; return best; }
  // moved further (a box made taller carries its top edges up with it): still the one, if it's clearly the nearest
  if (bd <= dg * 0.3 && second >= bd * 1.35) { relaxedHits++; return best; }
  return null;
}
export function nearestFace(s: Shape, p: Vec3): Face | null {
  let best: Face | null = null, bd = Infinity;
  const v = K.vertex(p);
  for (const f of s.faces) {
    let d: number;
    try { d = K.distance(v, f); } catch { continue; }
    if (d < bd) { bd = d; best = f; }
  }
  const tol = Math.max(0.5, diag(bboxOf(s)) * 0.02);
  return bd <= tol ? best : null;
}

type Cylinder = Extract<Surface, { type: "CYLINDRE" }>;
/** the cylinder under a round face (throws if it isn't one) */
export function cylOf(face: Face): Cylinder {
  const s = face.surface();
  if (s.type !== "CYLINDRE") throw new Error("Not a round face");
  return s;
}
/** true when the material surrounds the cylinder (a hole), false for a shaft/boss */
export const cylinderIsInternal = (face: Face): boolean => cylOf(face).internal;

/** outward normal (the face's orientation counted) */
export function faceNormal(f: Face, at?: Vec3): Vec3 {
  return norm(at ? f.normalAt(at) : f.normalAt());
}

// ---------------------------------------------------------------- threads
export interface ThreadDims { major: number; pitch: number; minor: number }
export function threadDims(spec: ThreadSpec, ctx0: EvalCtx): ThreadDims {
  const ctx = { ...ctx0, units: "mm" as const }; // thread sizes and clearances are always millimetres
  let major: number, pitch: number;
  if (spec.standard === "custom") {
    major = evaluate(spec.major, ctx); pitch = evaluate(spec.pitch, ctx);
  } else {
    const t = findThread(spec.label);
    if (!t) throw new Error(`Unknown thread ${spec.label}`);
    major = t.major; pitch = t.pitch;
  }
  if (!(pitch > 0) || !(major > pitch)) throw new Error("Invalid thread size");
  return { major, pitch, minor: minorDiameter(major, pitch) };
}

/** ISO/UTS basic 60° profile: radius as a function of axial position (crest centred at u=0). */
function threadRadius(u: number, P: number, rMaj: number, rMin: number) {
  let f = ((u / P) % 1 + 1) % 1; if (f > 0.5) f = 1 - f;
  const crest = 1 / 16, root = 1 / 8;
  if (f <= crest) return rMaj;
  if (f >= 0.5 - root) return rMin;
  return rMaj + ((rMin - rMaj) * (f - crest)) / (0.5 - root - crest);
}

/**
 * A threaded solid (external rod or internal void) along +Z from z=0 to z=len.
 * Built as a twisted extrusion of the exact cross-section — fast and boolean-friendly.
 * radialOffset < 0 shrinks (external clearance), > 0 grows (internal clearance).
 */
export function threadedSolid(d: ThreadDims, len: number, radialOffset: number, leftHand = false): Shape {
  const rMaj = d.major / 2 + radialOffset;
  const rMin = d.major / 2 - (5 / 8) * fundamentalH(d.pitch) + radialOffset;
  const n = 120;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const th = (2 * Math.PI * i) / n;
    const rr = threadRadius((d.pitch * i) / n, d.pitch, rMaj, rMin);
    pts.push([rr * Math.cos(th), rr * Math.sin(th)]);
  }
  pts.push(pts[0]);
  const sec = K.interpolated(pts, 1e-4);
  const turns = (360 * len) / d.pitch;
  return sec.extrude(XY, len, { twist: leftHand ? -turns : turns });
}

// ---------------------------------------------------------------- engine
const meshCache = new WeakMap<object, BodyMesh>();
interface CacheEntry { key: string; state: State; status: FeatureStatus; sketch?: SketchFeature; construct?: ConstructGeom; pauseZ?: number }

/**
 * A feature's result as stored between sessions: the bodies it added or changed (as BRep text), the ones it removed,
 * and its status — enough to step from the state before it to the state after it without building anything.
 */
export interface Snapshot {
  status: FeatureStatus;
  changed: { id: string; brep: string; threaded?: boolean; source: string; imprints?: string[]; paint?: PaintMark[] }[];
  removed: string[];
  localBox?: [Vec3, Vec3];
}
/** where snapshots live between sessions (IndexedDB in the browser) */
export interface ShapeStore {
  get(key: string): Promise<Snapshot | null>;
  put(key: string, snap: Snapshot): Promise<void>;
}
/** how much work a step gets before what the kernel refuses is no longer asked another way, in faces gone over: some twenty
 *  seconds' worth on a desktop, and nothing an ordinary part comes near */
const WORTH = 40_000;
/** features that took longer than this to build are kept between sessions */
const STORE_MS = 120;
/** recent results kept in memory, so undo / redo and flipping a value back are instant: so many at most, and no more than
 *  `recentFaces` faces between them (a face is some 5 KB in the kernel: 150 results of a knurled knob were 800 MB) */
const RECENT = 150;

function hashStr(s: string, h = 2166136261): string {
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
/** a second, unrelated hash: with hashStr it makes a 64-bit key, so results kept between sessions never mix up */
function hash2(s: string, h = 0x9e3779b9): string {
  for (let i = 0; i < s.length; i++) { h = Math.imul(h ^ s.charCodeAt(i), 0x5bd1e995); h ^= h >>> 15; }
  return (h >>> 0).toString(36);
}

/**
 * Files read lately, by their data: a project opened again, or mesh import checking its solid (it builds the solid
 * itself and says so here), doesn't read the same file twice. A few only: a solid can be big.
 */
const imported = new Map<string, { shape: Shape; kernel: string }>();
export function rememberImport(data: string, shape: Shape) {
  imported.delete(data);
  imported.set(data, { shape: shape.clone(), kernel: K.name });
  while (imported.size > 4) { const [k, v] = imported.entries().next().value!; v.shape.delete(); imported.delete(k); }
}
/** the shapes of the files read lately */
export function* importsHeld(): Generator<Shape> { for (const v of imported.values()) yield v.shape; }
/** drop every file read lately: the next evaluate reads each import from its data, as a project opened afresh does */
export function forgetImports() {
  for (const v of imported.values()) v.shape.delete();
  imported.clear();
}

/** the kernel stopped working while a part was being built (see `fell` in geom/wasmlib): it has to be started afresh,
 *  and the part built again on it */
export class KernelStopped extends Error {}
/** steps that stopped the kernel, or that never came to an end and were stopped by hand, by their keys (which cover
 *  everything before them), and what's said of them: left out, not tried again as they are — any change to one, or to what's
 *  before it, is a different step */
const stops = new Map<string, string>();
const STOPS = "This step made the shape engine stop, so it's left out. Try a slightly different size or place.";
const TOO_LONG = "This step was taking too long, so you stopped it and it's left out. Try a slightly different size or place.";

export class Engine {
  constructor(public detail: Detail = "full", public store: ShapeStore | null = null) {}
  /** …and no more than so many faces between them */
  static recentFaces = 20_000;
  /** draw the bodies (their meshes for the view) at the end of each evaluate — off for an engine that only checks */
  meshes = true;
  /** told which step is being built, or drawn, as each begins: if it never ends, that's the one to leave out */
  onStep: ((id: string) => void) | null = null;
  /** steps not worth trying hard: the first no is taken for an answer (mesh import, for a round it's seen refused before) */
  hurry: ((f: Feature) => boolean) | null = null;
  private recent = new Map<string, CacheEntry>();
  /** each body's mesh as last handed out, and what it was made from (see the end of evaluate) */
  private shown = new Map<string, { m: BodyMesh; cosmetic: BodyState["cosmetic"]; paint: BodyState["paint"]; out: BodyMesh }>();
  /** results built this time that are worth keeping between sessions (saved after the reply, by flushSaves) */
  private toSave: { key: string; states: State[]; snap: () => Snapshot }[] = [];
  /** …and those being written out now */
  private saving: { states: State[] }[] = [];
  private remember(e: CacheEntry) {
    this.recent.set(e.key, e);
    while (this.recent.size > RECENT) this.recent.delete(this.recent.keys().next().value!);
  }
  /** let go of the oldest results once those kept come to more than a phone should have to carry (what's in the part as
   *  it stands is kept whatever it weighs, and isn't counted) */
  private lighten() {
    const seen = new Set<Shape>(), kept = [...this.recent.values()]; let faces = 0;
    for (const e of this.chain) for (const b of e.state.values()) seen.add(b.shape);
    for (let i = kept.length - 1; i >= 0; i--) {
      for (const b of kept[i].state.values()) if (!seen.has(b.shape)) { seen.add(b.shape); faces += b.shape.faces.length; }
      if (faces > Engine.recentFaces) { for (const e of kept.slice(0, i + 1)) this.recent.delete(e.key); return; }
    }
  }
  /** every shape still wanted here: the part as it stands, the results kept, and those waiting to be saved */
  *holds(): Generator<Shape> {
    const states = new Set<State>([this.state, ...[...this.chain, ...this.recent.values()].map((e) => e.state), ...[...this.toSave, ...this.saving].flatMap((j) => j.states)]);
    for (const s of states) for (const b of s.values()) { yield b.shape; yield* b.imprints ?? []; yield* b.cosmetic ?? []; }
  }
  /** write out the slow results of the last evaluation (call when idle) */
  async flushSaves() {
    const jobs = this.toSave; this.toSave = []; this.saving.push(...jobs);
    for (const j of jobs) {
      try { await this.store?.put(j.key, j.snap()); } catch (e) { console.warn("couldn't keep a result", e); }
      this.saving.splice(this.saving.indexOf(j), 1);
    }
  }
  /** the last evaluation drew some detail as quick-look lines (so an export has to build it for real) */
  get hasCosmetic() { for (const b of this.state.values()) if (b.cosmetic?.length) return true; return false; }
  chain: CacheEntry[] = [];
  state: State = new Map();
  doc: CadDoc | null = null;
  ctx: EvalCtx = {};
  /** local (pre-placement) bounding boxes of generated shapes, by feature id — for drag handles */
  localBox = new Map<string, [Vec3, Vec3]>();
  /** construction geometry worked out so far in the evaluation running now (features read their planes / axes here) */
  private cons = new Map<string, ConstructGeom>();
  /** the top (Z) of the last hole built, where it's in the part (for embedded pockets) */
  private lastTool: number | null = null;
  /** the box of the tools the feature being built used (see FeatureStatus.box) */
  private toolBox: [Vec3, Vec3] | null = null;
  private toolNormals: Vec3[] = [];
  /** what an "auto" extrusion turned out to do (see FeatureStatus.autoOp) */
  private autoOp: FeatureStatus["autoOp"] = undefined;
  /** the step that may be combined quickly on meshes this time (the one being dragged), and the bodies it did that to */
  private fastId: string | null = null;
  private fastBodies: string[] | null = null;
  private noteTool(b: [Vec3, Vec3] | null) {
    if (!b || b.some((p) => p.some((x) => !isFinite(x)))) return;
    const t = this.toolBox;
    this.toolBox = t ? [[0, 1, 2].map((i) => Math.min(t[0][i], b[0][i])) as Vec3, [0, 1, 2].map((i) => Math.max(t[1][i], b[1][i])) as Vec3] : b;
  }

  /**
   * `fast`: a size of the open step is being dragged — if that step adds to, cuts or intersects a body, combine the
   * meshes in Manifold instead of building it exactly (only when it's the last step built, as while editing). The
   * result is for the view only: it isn't kept, and the caller asks for the exact build when the drag ends.
   */
  async evaluate(doc: CadDoc, opts: { fast?: boolean; /** a step that was stopped by hand: leave it out as it is */ leaveOut?: string } = {}): Promise<EvalResult> {
    const t0 = performance.now();
    this.doc = doc;
    const ctx = (this.ctx = ctxOf(doc));
    const feats = activeFeatures(doc);
    const fastAt = opts.fast && doc.focus && fastReady() && feats.length && feats[feats.length - 1].id === doc.focus ? feats.length - 1 : -1;
    let anyFast = false;
    const base = hashStr(JSON.stringify({ u: doc.units, p: doc.params }));
    let key = base, key2 = hash2(base);
    let state: State = new Map();
    const status: FeatureStatus[] = [];
    const sketches = new Map<string, SketchFeature>();
    const sketchUpdates: EvalResult["sketchUpdates"] = {};
    const constructs = (this.cons = new Map<string, ConstructGeom>());
    const pauses: EvalResult["pauses"] = [];
    const newChain: CacheEntry[] = [];
    let reuse = true;
    for (let i = 0; i < feats.length; i++) {
      const f = feats[i];
      // a sketch's photo underlay doesn't change any geometry: leave it out so moving it never rebuilds the model
      // (nor does showing or hiding a construction plane)
      let json = JSON.stringify(f, function (this: any, k, v) { return k === "underlay" || (this === f && (k === "removed" || (k === "visible" && f.type === "construct"))) ? undefined : v; });
      // a version stamp's text comes from the part (its name, revision and date): a new revision is a new result
      if (f.type === "text" && f.stamp) json += "|" + fillStamp(f.text, doc);
      key = hashStr(json, parseInt(key, 36)); key2 = hash2(json, parseInt(key2, 36));
      const long = `${key}.${key2}`;
      const cached = this.chain[i];
      if (reuse && cached && cached.key === long) {
        state = cached.state; status.push(cached.status);
        if (cached.sketch) sketches.set(f.id, cached.sketch);
        if (cached.construct) constructs.set(f.id, cached.construct);
        if (cached.pauseZ != null) pauses.push({ id: f.id, z: cached.pauseZ });
        newChain.push(cached);
        continue;
      }
      reuse = false;
      // built recently (undo, redo, a value changed and changed back): the same result, at once
      const hit = this.recent.get(long);
      if (hit) {
        this.recent.delete(long); this.recent.set(long, hit);
        state = hit.state; status.push(hit.status);
        if (hit.sketch) sketches.set(f.id, hit.sketch);
        if (hit.construct) constructs.set(f.id, hit.construct);
        if (hit.pauseZ != null) pauses.push({ id: f.id, z: hit.pauseZ });
        newChain.push(hit);
        continue;
      }
      // built in an earlier session: read it back rather than building it again
      if (this.store && f.type !== "sketch" && f.type !== "construct" && !(f.type === "hole" && f.embed) && !f.suppressed && f.type !== "import") {
        try {
          const snap = await this.store.get(long);
          if (snap) {
            state = applySnapshot(state, snap);
            if (snap.localBox) this.localBox.set(f.id, snap.localBox);
            const entry: CacheEntry = { key: long, state, status: { ...snap.status } };
            status.push(entry.status); newChain.push(entry); this.remember(entry);
            continue;
          }
        } catch (e) { console.warn("stored result unreadable — building it", e); }
      }
      const prev = state;
      const ts = performance.now();
      this.onStep?.(f.id); if (opts.leaveOut === f.id) stops.set(long, TOO_LONG);
      const st: FeatureStatus = { id: f.id, ms: 0 };
      let sketchCopy: SketchFeature | undefined;
      let consGeom: ConstructGeom | undefined;
      if (f.suppressed) { /* skip */ }
      else if (stops.has(long)) st.error = stops.get(long);
      else if (f.type === "construct") {
        try { consGeom = resolveConstruct(f, state, constructs, ctx); constructs.set(f.id, consGeom); }
        catch (e) { st.error = errMsg(e); }
      } else if (f.type === "sketch") {
        try {
        sketchCopy = JSON.parse(JSON.stringify(f)) as SketchFeature;
        // a sketch on a construction plane goes wherever that plane is now
        if (sketchCopy.plane.construct) {
          const g = constructs.get(sketchCopy.plane.construct);
          if (g?.kind === "plane") {
            const pl: PlaneDef = { ...g.plane, label: sketchCopy.plane.label, construct: sketchCopy.plane.construct };
            if (JSON.stringify(pl) !== JSON.stringify(sketchCopy.plane)) { sketchCopy.plane = pl; sketchUpdates[f.id] = { points: [], plane: pl }; }
          } else st.warning = "The construction plane this sketch was drawn on is gone, so the sketch stays where it was";
        }
        // a sketch made on a model face moves with that face (say the part below it got taller)
        if (sketchCopy.plane.face) {
          const fl = followFace(sketchCopy.plane, state);
          if (fl === "gone") st.warning = "The face this sketch was drawn on is gone, so the sketch stays where it was";
          else if (fl) { sketchCopy.plane = fl; sketchUpdates[f.id] = { points: [], plane: fl }; }
        }
        // linked projections follow the model as it is at this point in the timeline
        let linkMoved = false;
        if (sketchCopy.links?.length) {
          try {
            const lu = updateLinks(sketchCopy, state, constructs);
            linkMoved = lu.changed;
            if (lu.warnings.length) st.warning = `${lu.warnings.length === 1 ? "A projection" : `${lu.warnings.length} projections`} lost ${lu.warnings.length === 1 ? "its" : "their"} link to the model: ${lu.warnings[0]}`;
          } catch (e) { st.warning = "Couldn't update projected edges: " + errMsg(e); }
        }
        // a dimension set by a variable that's since been deleted (or renamed) keeps its last size: say so
        for (const c of sketchCopy.constraints) {
          if (!c.expr) continue;
          try { evaluate(c.expr, { ...ctx, angle: c.type === "angle" }); }
          catch (e) { const m = /Unknown name "(.*)"/.exec(errMsg(e)); if (m) { st.warning = st.warning ?? `A dimension uses "${m[1]}", which isn't a variable any more — it keeps its last size`; break; } }
        }
        const paramDriven = doc.params.length > 0 && sketchCopy.constraints.some((c) => c.expr && /[A-Za-z_]/.test(c.expr.replace(/\b(mm|cm|in|ft|deg|rad|m)\b/g, "")));
        if ((paramDriven || linkMoved) && solverReady()) {
          const r = solveSketch(sketchCopy, ctx);
          syncSplineEnds(sketchCopy); // trimmed splines' cut ends follow what cut them
          if (!r.ok) st.warning = st.warning ?? (linkMoved ? "After the model changed, the sketch couldn't keep all its rules" : "Sketch could not satisfy all dimensions");
          if (r.ok || linkMoved) sketchUpdates[f.id] = { ...sketchUpdates[f.id], points: sketchCopy.points.map((p) => ({ id: p.id, x: p.x, y: p.y })), ranges: splineRanges(sketchCopy) };
        }
        if (linkMoved) {
          sketchUpdates[f.id] = { ...sketchUpdates[f.id], points: sketchCopy.points.map((p) => ({ id: p.id, x: p.x, y: p.y })), ranges: splineRanges(sketchCopy) };
          sketchUpdates[f.id].radii = sketchCopy.entities.filter((e) => e.kind === "circle" || e.kind === "arc").map((e) => ({ id: e.id, r: (e as any).r }));
          sketchUpdates[f.id].links = sketchCopy.links;
        }
        sketches.set(f.id, sketchCopy);
        } catch (e) {
          // (a damaged sketch — a hand-edited or old file — is reported, not the end of the whole model)
          st.error = "This sketch is damaged: " + errMsg(e);
          delete sketchUpdates[f.id];
        }
      } else {
        const before = state;
        try {
          // placed on a construction plane: wherever that plane is now
          let ff: Feature = f;
          const pc = (f as any).plane?.construct as string | undefined;
          if (pc) {
            const g = constructs.get(pc);
            if (g?.kind !== "plane") throw new Error("The construction plane it was placed on is gone");
            ff = { ...f, plane: { ...g.plane, label: (f as any).plane.label, construct: pc } } as Feature;
          }
          this.fastId = i === fastAt ? f.id : null; this.fastBodies = null;
          state = ff.type === "import" ? await this.importFeature(ff, new Map(state)) : this.hurry?.(f) ? hasty(() => this.apply(ff, new Map(state), sketches, ctx)) : withPatience(WORTH, () => this.apply(ff, new Map(state), sketches, ctx));
        } catch (e: any) {
          // a fillet or chamfer that won't go on next to an earlier one (a side edge after the top edges were
          // rounded), or only a hair smaller than asked: build it as if it came first, then the earlier rounding over it
          // — as you'd reorder by hand
          if ((f.type === "fillet" || f.type === "chamfer") && (e instanceof Shy || !(e instanceof Warning)) && !this.hurry?.(f)) {
            const saved = { box: this.toolBox, normals: this.toolNormals, last: this.lastTool };
            const rescued = this.roundFirst(f, i, feats, newChain, sketches, ctx);
            this.toolBox = saved.box; this.toolNormals = saved.normals; this.lastTool = saved.last;
            if (rescued) { state = rescued.state; if (rescued.warning) st.warning = rescued.warning; e = null; }
          }
          if (e instanceof Warning) { state = e.state; st.warning = e.message; if (e instanceof Idle) st.idle = true; if (e instanceof Shy) st.shy = true; }
          else if (e) st.error = e instanceof TooBig ? withPatience(WORTH, () => e.say()) : errMsg(e);
        }
        this.fastId = null;
        if (this.fastBodies) { anyFast = true; st.bodies = this.fastBodies.filter((id) => state.has(id)); }
        else if (state !== before) {
          st.bodies = [...state].filter(([id, b]) => before.get(id)?.shape !== b.shape).map(([id]) => id);
          // one smooth face where the kernel left several on the same surface (an extruded circle is built as two
          // half-cylinders): no seam line down the middle, and picking or highlighting takes the whole surface
          for (const id of st.bodies) {
            const b = state.get(id)!;
            if (b.threaded || f.type === "import") continue;
            let shape = smoothFaces(b.shape);
            if (b.imprints?.length) shape = reimprint(shape, b.imprints); // put Split Face lines back
            state.set(id, { ...b, shape });
          }
        }
      }
      if (K.fell?.()) { stops.set(long, STOPS); throw new KernelStopped(K.fell()!); }
      st.ms = Math.round(performance.now() - ts);
      if (this.toolBox && !st.error) st.box = this.toolBox.map((p) => p.map((x) => +x.toFixed(4))) as [Vec3, Vec3];
      if (this.toolNormals.length) st.normals = this.toolNormals.map((n) => n.map((x) => +x.toFixed(4)) as Vec3);
      if (this.autoOp && !st.error) st.autoOp = this.autoOp;
      this.toolBox = null; this.toolNormals = []; this.autoOp = undefined;
      status.push(st);
      // an embedded pocket: where its top is (the print pauses there)
      let pauseZ: number | undefined;
      if (f.type === "hole" && f.embed && !f.suppressed && !st.error && this.lastTool) { pauseZ = +this.lastTool.toFixed(4); pauses.push({ id: f.id, z: pauseZ }); }
      this.lastTool = null;
      // (a quick mesh result is never reused: its key can't match, and it isn't remembered or saved)
      const quick = !!this.fastBodies; this.fastBodies = null;
      const entry: CacheEntry = { key: quick ? "fast" : long, state, status: st, sketch: sketchCopy, construct: consGeom, pauseZ };
      newChain.push(entry);
      if (quick) continue;
      this.remember(entry);
      // slow to build: keep it for next time (written after the reply, so it never holds anything up)
      if (this.store && f.type !== "sketch" && f.type !== "construct" && !(f.type === "hole" && f.embed) && f.type !== "import" && !f.suppressed && st.ms >= STORE_MS && !st.error) {
        const after = state, box = this.localBox.get(f.id);
        this.toSave.push({ key: long, states: [prev, after], snap: () => makeSnapshot(prev, after, st, box) });
      }
    }
    this.chain = newChain;
    this.state = state;
    this.lighten();
    let handles: HandleGeom[] | undefined;
    let gizmo: GizmoGeom | null = null;
    const fi = doc.focus ? feats.findIndex((x) => x.id === doc.focus) : -1;
    if (fi >= 0 && !feats[fi].suppressed) { // even when the feature fails, so the arrow stays to drag back from a bad value
      const inp = { f: feats[fi], before: fi > 0 ? newChain[fi - 1].state : new Map(), after: newChain[fi].state, sketches, ctx, localBox: this.localBox, constructs };
      try { handles = featureHandles(inp); } catch (e) { console.warn("handles", e); }
      try { gizmo = featureGizmo(inp); } catch (e) { console.warn("gizmo", e); }
    }
    const bodies: BodyMesh[] = [], drawn = (id: string, why: string) => { const by = [...status].reverse().find((s) => s.bodies?.includes(id)); if (by && !by.warning && !by.error) by.warning = why; };
    if (this.meshes) for (const [id, b] of state) {
      try {
        let m = b.preview ?? meshCache.get(b.shape);
        if (!m) { const by = this.onStep && [...status].reverse().find((s) => s.bodies?.includes(id)); if (by) this.onStep!(by.id); m = meshBody(id, b); meshCache.set(b.shape, m); }
        // a body nothing touched comes back as the very same object, so the worker and the view can skip it
        const was = this.shown.get(id);
        if (was && was.m === m && was.cosmetic === b.cosmetic && was.paint === b.paint) { bodies.push(was.out); continue; }
        const out: BodyMesh = { ...m, id, cosmetic: cosmeticLines(b.cosmetic), faceColors: b.paint?.length ? paintFaces(m, b.paint) : undefined };
        this.shown.set(id, { m, cosmetic: b.cosmetic, paint: b.paint, out });
        bodies.push(out);
        if (m.wrong) drawn(id, "One face of this body won't turn into triangles properly, so it looks wrong here. The part itself is right: a STEP file of it will be too.");
      } catch (e) { console.warn("mesh", e); drawn(id, "This body can't be drawn: its surface won't turn into triangles. The part itself is still there."); }
      // (drawing it stopped the kernel: the step that made it as it is gets left out)
      if (K.fell?.()) { for (let k = status.length - 1; k >= 0; k--) if (status[k].bodies?.includes(id)) { stops.set(newChain[k].key, STOPS); break; } throw new KernelStopped(K.fell()!); }
    }
    for (const id of this.shown.keys()) if (!state.has(id)) this.shown.delete(id);
    return { bodies, status, sketchUpdates, ms: Math.round(performance.now() - t0), handles, gizmo, constructs: [...constructs].map(([id, geom]) => ({ id, geom })), pauses, ...(anyFast ? { fast: true } : {}) };
  }

  /**
   * A fillet or chamfer that failed on edges next to an earlier fillet or chamfer: OpenCascade can't always round an
   * edge that ends in a rounded face, but rounds it fine on the sharp part, and then rounds the earlier edges over it
   * (the rounding runs on round the new corner). So: go back to just before the earlier rounding, do this one first,
   * then everything since again — moving any later rounding that now fails up front too. Only when this one's edges
   * and faces are exactly there on the earlier part (not edges the earlier rounding made). Null: no luck.
   */
  private roundFirst(f: Feature, i: number, feats: Feature[], chain: CacheEntry[], sketches: Map<string, SketchFeature>, ctx: EvalCtx): { state: State; warning?: string } | null {
    this.advise = false;
    try { return hasty(() => this.roundedFirst(f, i, feats, chain, sketches, ctx)) ?? this.roundedWith(f, i, feats, chain, sketches, ctx); } finally { this.advise = true; }
  }
  /**
   * …or together with the step before it, where that's a round (or bevel) of the same size: what goes in where two of them meet (round a rib's foot
   * and up its side) is one corner, and neither can be made after the other.
   */
  private roundedWith(f: Feature, i: number, feats: Feature[], chain: CacheEntry[], sketches: Map<string, SketchFeature>, ctx: EvalCtx): { state: State; warning?: string } | null {
    let j = i - 1; while (j >= 0 && (feats[j].type === "sketch" || feats[j].type === "construct" || feats[j].suppressed)) j--;
    const g = feats[j]; if (!g || g.type !== f.type || (f.type !== "fillet" && f.type !== "chamfer") || (g.type !== "fillet" && g.type !== "chamfer") || chain[j].status.error || chain[j].status.warning) return null;
    const plain = (h: typeof f): h is typeof f => (h.type === "fillet" || h.type === "chamfer") && !!h.edges?.length && !h.faces?.length && !h.bodies?.length && !(h.type === "fillet" ? h.variable || h.chamferBelow : h.unequal); if (!plain(f) || !plain(g)) return null;
    const size = (h: Feature) => evaluate(h.type === "fillet" ? h.radius : (h as { distance: string }).distance, ctx); if (Math.abs(size(f) - size(g)) > 1e-9 || new Set([...f.edges, ...(g as typeof f).edges].map((r) => r.body)).size !== 1) return null;
    const pre = j > 0 ? chain[j - 1].state : new Map() as State, was = i > 0 ? chain[i - 1].state : pre;
    try { const st = this.apply({ ...f, edges: [...(g as typeof f).edges, ...f.edges] } as Feature, new Map(pre) as State, sketches, ctx); for (const [id, b] of st) if (pre.get(id)?.shape !== b.shape && !b.threaded) { let s = smoothFaces(b.shape); if (b.imprints?.length) s = reimprint(s, b.imprints); st.set(id, { ...b, shape: s }); } return this.onlyRounded(f, was, st, ctx) ? { state: st } : null; } catch { return null; }
  }
  /** work out the biggest size that fits when one doesn't (not while trying things out: nobody reads it) */
  private advise = true;
  private roundedFirst(f: Feature, i: number, feats: Feature[], chain: CacheEntry[], sketches: Map<string, SketchFeature>, ctx: EvalCtx): { state: State; warning?: string } | null {
    const ff = f as Feature & { edges: EdgeRef[]; faces?: FaceRef[]; bodies?: string[] };
    const mine = new Set([...(ff.edges ?? []).map((r) => r.body), ...(ff.faces ?? []).map((r) => r.body), ...(ff.bodies ?? [])]);
    const round = (h: Feature) => h.type === "fillet" || h.type === "chamfer";
    const exact = (st: State) => {
      for (const r of ff.edges ?? []) { const b = st.get(r.body); if (!b) return false; const v = K.vertex(r.p); if (!b.shape.edges.some((e) => { try { return K.distance(v, e) < 1e-3; } catch { return false; } })) return false; }
      for (const r of ff.faces ?? []) { const b = st.get(r.body); if (!b) return false; const v = K.vertex(r.p); if (!b.shape.faces.some((x) => { try { return K.distance(v, x) < 1e-3; } catch { return false; } })) return false; }
      return true;
    };
    // (how far it's taken is counted, not timed: a phone finds the same way round as a desktop)
    let left = careful.worth;
    for (let j = i - 1; j >= 0 && left > 0; j--) {
      const g = feats[j];
      if (!round(g) || g.suppressed || chain[j]?.status.error) continue;
      if (!(chain[j].status.bodies ?? []).some((b) => mine.has(b))) continue;
      const pre = j > 0 ? chain[j - 1].state : new Map() as State;
      if (!exact(pre)) continue;
      const between = feats.slice(j, i).filter((h, k) => h.type !== "sketch" && h.type !== "construct" && !h.suppressed && !chain[j + k]?.status.error);
      const front: Feature[] = [f];
      let rest = between;
      for (let attempt = 0; attempt < 4; attempt++) {
        let st = new Map(pre) as State, warning: string | undefined, failed: Feature | null = null;
        for (const h of [...front, ...rest]) {
          const before = st;
          for (const b of mine) left -= st.get(b)?.shape.faces.length ?? 0;
          try { st = this.apply(h, new Map(st), sketches, ctx); }
          catch (e) {
            // (another step that now leaves something out it didn't before isn't the step it was)
            if (e instanceof Warning && !(e instanceof Shy) && (h === f || chain[feats.indexOf(h)]?.status.warning === e.message)) { st = e.state; if (h === f) warning = e.message; }
            else { failed = h; break; }
          }
          for (const [id, b] of st) if (before.get(id)?.shape !== b.shape && !b.threaded) { let s = smoothFaces(b.shape); if (b.imprints?.length) s = reimprint(s, b.imprints); st.set(id, { ...b, shape: s }); }
        }
        // (done in another order, a round can run on to edges nobody picked: only if this one's edges are all that changed)
        if (!failed && this.onlyRounded(f, i > 0 ? chain[i - 1].state : new Map(), st, ctx)) return { state: st, warning };
        if (!failed) break;
        // a later rounding that now meets this one: it goes up front too
        if (failed === f || !round(failed) || front.includes(failed)) break;
        front.push(failed); rest = rest.filter((h) => h !== failed);
      }
    }
    return null;
  }

  private onlyRounded(f: Feature, before: State, after: State, ctx: EvalCtx): boolean {
    if (f.type !== "fillet" && f.type !== "chamfer") return false; const size = evaluate(f.type === "fillet" ? f.radius : f.distance, ctx);
    for (const id of new Set([...f.edges, ...(f.faces ?? [])].map((r) => r.body).concat(f.bodies ?? []))) {
      const was = before.get(id)?.shape, now = after.get(id)?.shape; if (!was || !now) return false;
      const es = [...f.edges.filter((r) => r.body === id).map((r) => nearestEdge(was, r.p)), ...(f.faces ?? []).filter((r) => r.body === id).flatMap((r) => nearestFace(was, r.p)?.edges ?? []), ...((f.bodies ?? []).includes(id) ? was.edges : [])].filter((e): e is Edge => !!e && !isSeam(was, e));
      if (!roundedOnly(was, now, es, f.type, size)) return false;
    }
    return true;
  }

  // ------------------------------------------------------------ boolean helpers
  private autoTargets(state: State, tool: Shape, op: BoolOp, targets: string[]): string[] {
    const live = targets.filter((t) => state.has(t));
    if (live.length) return live;
    const tb = bboxOf(tool);
    const hits = [...state.keys()].filter((k) => bboxOverlap(bboxOf(state.get(k)!.shape), tb));
    if (op === "join") return hits.length ? [hits[hits.length - 1]] : [];
    return hits;
  }

  /**
   * `parts`: the tool as separate pieces (that may overlap), cut together in one boolean — always one shape slid to
   * different spots (a hole step's holes), which the quick preview relies on
   */
  private applyOp(state: State, id: string, tool: Shape, op: BoolOp, targets: string[], threaded = false, cosmetic?: Shape[], parts?: Shape[]): State {
    if (isEmpty(tool)) throw new Error("Feature produced no geometry");
    // flat as paper (a 0° revolve, two loft sections on one plane) or inside out: nothing to make
    let vt = 1; try { vt = tool.volume(); } catch { /* can't tell: go on */ }
    if (!(vt > 1e-6)) throw new Error("That makes nothing solid — look for a zero size, or sections that lie in one plane");
    let tb: [Vec3, Vec3] | null = null;
    try { tb = bboxOf(tool); } catch { /* */ }
    if (op === "new") { this.noteTool(tb); state.set(id, { shape: tool, threaded, source: id }); return state; }
    const tg = this.autoTargets(state, tool, op, targets);
    // a cut or intersect only did its work where it met the part (a "through all" tool runs off far beyond it)
    if (tb && (op === "cut" || op === "intersect") && tg.length) {
      let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
      for (const t of tg) { const b = bboxOf(state.get(t)!.shape); lo = lo.map((v, i) => Math.min(v, b[0][i])) as Vec3; hi = hi.map((v, i) => Math.max(v, b[1][i])) as Vec3; }
      const a = tb[0].map((v, i) => Math.max(v, lo[i])) as Vec3, b = tb[1].map((v, i) => Math.min(v, hi[i])) as Vec3;
      tb = a.every((v, i) => v <= b[i]) ? [a, b] : null;
    }
    this.noteTool(tb);
    if (this.fastId && tg.length && id.startsWith(this.fastId)) {
      const quick = this.fastOp(state, parts ?? [tool], op, tg, { threaded, cosmetic, slid: !!parts });
      if (quick) return quick;
    }
    if (!tg.length) {
      if (op === "join") {
        state.set(id, { shape: tool, threaded, source: id });
        // it was to join a body that's gone (deleted earlier, say): it stands on its own now — say so
        if (targets.length) throw new Warning("The body it was joined to is gone — it's a body of its own now", state);
        return state;
      }
      throw new Error(op === "cut" ? "Nothing to cut — the tool doesn't touch any body" : "No body to intersect");
    }
    if (op === "join") {
      const first = state.get(tg[0])!;
      let s = first.shape.fuse(tool) as Shape;
      let th = first.threaded || threaded;
      let cos = first.cosmetic, paint = first.paint;
      for (const t of tg.slice(1)) { const b = state.get(t)!; s = s.fuse(b.shape) as Shape; th = th || !!b.threaded; cos = joinCos(cos, b.cosmetic); paint = joinPaint(paint, b); state.delete(t); }
      state.set(tg[0], { ...first, shape: s, threaded: th, cosmetic: cos, paint });
      return state;
    }
    let gone = 0;
    for (const t of tg) {
      const b = state.get(t)!;
      const res = (op === "cut" ? (parts ? cutTogether(b.shape, parts) : b.shape.cut(tool)) : b.shape.intersect(tool)) as Shape;
      if (isEmpty(res)) { state.delete(t); gone++; }
      else state.set(t, { ...b, shape: res, threaded: b.threaded || threaded, cosmetic: joinCos(b.cosmetic, cosmetic?.filter((c) => bboxOverlap(bboxOf(c), bboxOf(res)))) });
    }
    // a whole body taken away is almost never what was meant: it's done, but said
    if (gone) throw new Warning(op === "cut"
      ? `It cut away ${gone === 1 ? "a whole body" : `${gone} whole bodies`} — nothing of ${gone === 1 ? "it" : "them"} is left`
      : `Nothing of ${gone === 1 ? "the body" : `${gone} bodies`} is inside it, so ${gone === 1 ? "it's" : "they're"} gone`, state);
    return state;
  }

  /** while dragging (see evaluate's `fast`): may step `id` be combined quickly on meshes? */
  private quick(id: string) { return !!this.fastId && id === this.fastId; }
  private markFast(ids: string[]) { this.fastBodies = [...(this.fastBodies ?? []), ...ids]; }
  /** a body as it's drawn now: its quick preview, or its mesh (made now if it hasn't been) */
  private drawn(b: BodyState): BodyMesh {
    if (b.preview) return b.preview;
    let m = meshCache.get(b.shape);
    if (!m) { m = meshBody("", b); meshCache.set(b.shape, m); }
    return m;
  }

  /**
   * The quick version of a boolean, on meshes (see fastbool.ts): the targets as drawn, the tools meshed as finely.
   * Join puts every target and the tools into the first target; cut and intersect work on each target. `slid`: the
   * tools are one shape slid to different spots (meshed once). `warnGone`: say so when a cut takes a whole body away
   * (as applyOp does). Null if Manifold can't do it (a mesh that isn't closed): then it's built exactly, as always.
   */
  private fastOp(state: State, tools: Shape[], op: BoolOp, tg: string[], o: { threaded?: boolean; cosmetic?: Shape[]; slid?: boolean; warnGone?: boolean } = {}): State | null {
    const threaded = !!o.threaded;
    try {
      const first = state.get(tg[0])!;
      const { tol, ang } = meshTol(bboxOf(first.shape), "draft", false);
      const meshes = toolMeshes(tools, tol, ang, !!o.slid);
      // all worked out before anything changes, so a failure leaves the state as it was for the exact build
      if (op === "join") {
        const res = fastCombine("join", tg.map((t) => this.drawn(state.get(t)!)), meshes);
        if (!res) return null;
        let th = first.threaded || threaded, cos = first.cosmetic, paint = first.paint;
        for (const t of tg.slice(1)) { const b = state.get(t)!; th = th || !!b.threaded; cos = joinCos(cos, b.cosmetic); paint = joinPaint(paint, b); state.delete(t); }
        state.set(tg[0], { ...first, preview: { ...res, id: tg[0] }, threaded: th, cosmetic: cos, paint });
        this.markFast([tg[0]]);
        return state;
      }
      const out = tg.map((t) => fastCombine(op as FastOp, [this.drawn(state.get(t)!)], meshes));
      let gone = 0;
      tg.forEach((t, i) => {
        const b = state.get(t)!, res = out[i];
        if (!res) { state.delete(t); gone++; }
        else state.set(t, { ...b, preview: { ...res, id: t }, threaded: b.threaded || threaded, cosmetic: joinCos(b.cosmetic, o.cosmetic) });
      });
      this.markFast(tg);
      if (gone && o.warnGone !== false) throw new Warning(op === "cut"
        ? `It cut away ${gone === 1 ? "a whole body" : `${gone} whole bodies`} — nothing of ${gone === 1 ? "it" : "them"} is left`
        : `Nothing of ${gone === 1 ? "the body" : `${gone} bodies`} is inside it, so ${gone === 1 ? "it's" : "they're"} gone`, state);
      return state;
    } catch (e) {
      if (e instanceof Warning) throw e;
      return null;
    }
  }

  private body(state: State, id: string): BodyState {
    const b = state.get(id);
    if (!b) throw new Error("Referenced body no longer exists");
    return b;
  }

  // ------------------------------------------------------------ features
  apply(f: Feature, state: State, sketches: Map<string, SketchFeature>, ctx: EvalCtx): State {
    const E = (x: string) => evaluate(x, ctx);
    const A = (x: string) => evaluate(x, { ...ctx, angle: true });
    const N = (x: string) => evaluate(x, { ...ctx, angle: true }); // counts are unitless
    // the edges and faces it works on, as they were before it (a fillet takes its edge away): where the view looks
    {
      const fa = f as any, edges: { body: string; p: Vec3 }[] = Array.isArray(fa.edges) ? fa.edges : [];
      const faces: { body: string; p: Vec3 }[] = [...(Array.isArray(fa.faces) ? fa.faces : []), ...(fa.face?.body ? [fa.face] : [])];
      const step = (n: number) => Math.max(1, Math.ceil(n / 12)); // a dozen is enough to see where the work is
      for (let i = 0; i < edges.length; i += step(edges.length)) {
        const b = state.get(edges[i].body); const e = b && nearestEdge(b.shape, edges[i].p); if (!e) continue;
        try {
          this.noteTool(bboxOf(e));
          // an edge faces the way between the faces either side of it
          // (only for the view, so not in a check engine; and only the faces whose box holds the point are measured:
          // a closest point on every face of a 300-face import, for a dozen edges a step, was a fifth of a mesh
          // import's time)
          if (!this.meshes) continue;
          const v = K.vertex(edges[i].p), q = edges[i].p; let sum: Vec3 = [0, 0, 0], k = 0;
          for (const fc of b!.shape.faces) {
            let d = Infinity;
            try { const bb = bboxOf(fc); if (!q.every((x, j) => x >= bb[0][j] - 1e-3 && x <= bb[1][j] + 1e-3)) continue; d = K.distance(v, fc); } catch { /* */ }
            if (d < 1e-3) { const n = faceNormal(fc, edges[i].p); sum = sum.map((x, j) => x + n[j]) as Vec3; k++; }
          }
          if (k && Math.hypot(...sum) > 1e-6) this.toolNormals.push(norm(sum));
        } catch { /* */ }
      }
      for (let i = 0; i < faces.length; i += step(faces.length)) {
        const b = state.get(faces[i].body); const s = b && nearestFace(b.shape, faces[i].p); if (!s) continue;
        try { this.noteTool(bboxOf(s)); this.toolNormals.push(faceNormal(s, faces[i].p)); } catch { /* */ }
      }
    }
    switch (f.type) {
      case "extrude": {
        const sk = sketches.get(f.profile.sketch);
        if (!sk) throw new Error("Sketch missing");
        const drawing = profileDrawing(sk, f.profile.seeds);
        const d1 = E(f.distance), d2 = f.mode === "two" ? E(f.distance2) : 0;
        // (flipped both ways round, the two sides change places. Only this side used to turn, onto the other: 8 mm out and
        // 3 mm in, flipped while it was one-sided, came to a 5 mm slab beside the sketch until v0.28)
        const side = f.flip ? -1 : 1;
        let start = 0, total = side * d1;
        if (f.mode === "symmetric") { start = -Math.abs(d1) / 2; total = Math.abs(d1); }
        else if (f.mode === "two") { start = -side * Math.abs(d2); total = side * (d1 + Math.abs(d2)); }
        if (Math.abs(total) < 1e-6) throw new Error("Distance can't be zero");
        if (total < 0) { start += total; total = -total; }
        const pl = { ...sk.plane, origin: add(sk.plane.origin, scale(norm(sk.plane.normal), start)) };
        const solid = drawing.extrude(pl, total) as Shape;
        const op = f.op === "auto" ? (this.autoOp = autoExtrudeOp(state, solid, f.targets)) : f.op;
        return this.applyOp(state, f.id, solid, op, f.targets);
      }
      case "revolve": {
        const sk = sketches.get(f.profile.sketch);
        if (!sk) throw new Error("Sketch missing");
        const regions = regionsForSeeds(findRegions(sk), f.profile.seeds);
        if (!regions.length) throw new Error("No closed profile selected");
        let o2: [number, number] = [0, 0], d2: [number, number] = [1, 0];
        let origin: Vec3, dir: Vec3;
        if (isConstructId(f.axis)) {
          // round a construction axis: where it crosses (or comes nearest) the sketch, in sketch coordinates
          const ax = namedOrConstructAxis(f.axis, this.cons);
          origin = ax.origin!; dir = ax.dir;
          const a = toLocal(sk.plane, origin), b = toLocal(sk.plane, add(origin, dir));
          o2 = [a[0], a[1]]; d2 = [b[0] - a[0], b[1] - a[1]];
        } else {
          if (f.axis === "Y") d2 = [0, 1];
          else if (f.axis !== "X") {
            const ln = sk.entities.find((e) => e.id === f.axis);
            if (!ln || ln.kind !== "line") throw new Error("Pick a line as the axis");
            const p1 = sk.points.find((p) => p.id === ln.p1)!, p2 = sk.points.find((p) => p.id === ln.p2)!;
            o2 = [p1.x, p1.y]; d2 = [p2.x - p1.x, p2.y - p1.y];
          }
          origin = toWorld(sk.plane, o2[0], o2[1]);
          dir = norm(sub(toWorld(sk.plane, o2[0] + d2[0], o2[1] + d2[1]), origin));
        }
        const ang = A(f.angle);
        if (!(Math.abs(ang) > 0.01)) throw new Error("The angle has to be more than 0°");
        if (!(Math.hypot(d2[0], d2[1]) > 1e-9)) throw new Error("That axis line has no length — pick another axis");
        const solid = revolveRegions(regions, frame(sk.plane), o2, d2, Math.min(360, Math.abs(ang)), origin, dir);
        return this.applyOp(state, f.id, ang < 0 ? (solid.rotate(ang, origin, dir) as Shape) : solid, f.op, f.targets);
      }
      case "primitive": {
        const p = (k: string) => (k === "sides" ? N : E)(f.params[k] ?? "0");
        // every size has to be something you could make: more than nothing, and less than 10 m
        const NAMES: Record<string, string> = { width: "width", depth: "depth", height: "height", diameter: "diameter", inner: "inner diameter", top: "top diameter", tube: "tube diameter", sides: "number of sides", radius: "corner radius" };
        for (const k of Object.keys(f.params)) {
          const v = p(k), nm = NAMES[k] ?? k;
          const zeroOk = k === "inner" || k === "top" || k === "radius" || (k === "diameter" && f.shape === "cone");
          if (v < 0) throw new Error(`The ${nm} can't be negative`);
          if (!zeroOk && !(v > 1e-3)) throw new Error(`The ${nm} has to be more than zero`);
          if (k !== "sides" && v > 10000) throw new Error(`The ${nm} is over 10 m — bigger than anything you could print`);
        }
        let s: Shape;
        let h = 0;
        switch (f.shape) {
          case "box": {
            const w = p("width"), d = p("depth"); h = p("height");
            if (!(w > 0 && d > 0 && h > 0)) throw new Error("Width, depth and height must be more than zero");
            const r = f.params.radius ? p("radius") : 0;
            if (r > 1e-6) {
              if (r >= Math.min(w, d) / 2 - 1e-6) throw new Error("The corner radius has to be less than half the width and depth");
              s = K.roundedRect(w, d, r).extrude(XY, h) as Shape;
            } else s = K.box(w, d, h) as Shape;
            break;
          }
          case "cylinder": { h = p("height"); s = K.cylinder(p("diameter") / 2, h) as Shape; break; }
          case "tube": {
            h = p("height"); const od = p("diameter"), id = p("inner");
            if (id >= od - 0.01) throw new Error("The inner diameter has to be smaller than the outside");
            s = id > 1e-3 ? K.circle2(od / 2).cut(K.circle2(id / 2)).extrude(XY, h) as Shape : K.cylinder(od / 2, h) as Shape; break;
          }
          case "sphere": { const r = p("diameter") / 2; h = 2 * r; s = K.sphere(r).translate([0, 0, r]) as Shape; break; }
          case "cone": {
            h = p("height"); const r1 = p("diameter") / 2, r2 = Math.max(0, p("top") / 2);
            if (!(r1 > 0) && !(r2 > 0)) throw new Error("Give the cone a diameter");
            let pen: any = K.pen([0, 0]);
            if (r1 > 1e-6) pen = pen.hLine(r1);
            pen = pen.lineTo([r2, h]);
            if (r2 > 1e-6) pen = pen.hLineTo(0);
            s = (pen.close() as Profile).revolve(XZ, [0, 0, 1]) as Shape; break;
          }
          case "torus": {
            const R0 = p("diameter") / 2, r = p("tube") / 2; h = 2 * r;
            if (r >= R0 - 1e-3) throw new Error("The tube has to be thinner than the ring");
            s = K.circle2(r).translate(R0, r).revolve(XZ, [0, 0, 1]) as Shape; break;
          }
          case "prism": {
            h = p("height"); const n = Math.round(p("sides"));
            if (n < 3 || n > 200) throw new Error("A prism has 3 to 200 sides");
            s = K.regularPolygon(p("diameter") / 2, n).extrude(XY, h) as Shape; break;
          }
          case "wedge": {
            const w = p("width"), d = p("depth"); h = p("height");
            s = K.pen([-w / 2, 0]).hLine(w).lineTo([-w / 2, h]).close().extrude(XZ, -d).translate([0, -d / 2, 0]) as Shape;
            s = s.translate([0, d, 0]) as Shape;
            break;
          }
          default: throw new Error("Unknown shape");
        }
        if (f.centered) s = s.translate([0, 0, -h / 2]) as Shape;
        this.localBox.set(f.id, bboxOf(s));
        const rot = A(f.rotate || "0");
        if (Math.abs(rot) > 1e-9) s = s.rotate(rot, [0, 0, 0], [0, 0, 1]) as Shape;
        const off = f.offset.map((x) => E(x || "0")) as Vec3;
        s = s.translate(off) as Shape;
        s = placeOnPlane(s, f.plane);
        return this.applyOp(state, f.id, s, f.op, f.targets);
      }
      case "fillet":
      case "chamfer": {
        const size = E(f.type === "fillet" ? f.radius : f.distance);
        if (!(size > 0)) throw new Error("Size must be positive");
        const byBody = groupRefs(f.edges);
        // whole faces and whole bodies: every edge round them, and any edge that won't take it is skipped
        const wide = new Map<string, Face[]>();
        for (const r of f.faces ?? []) { const b = state.get(r.body); const fc = b && nearestFace(b.shape, r.p); if (fc) { const l = wide.get(r.body) ?? []; l.push(fc); wide.set(r.body, l); } }
        const whole = new Set((f.bodies ?? []).filter((id) => state.has(id)));
        const ids = new Set([...byBody.keys(), ...wide.keys(), ...whole]);
        if (!ids.size) throw new Error("Pick edges, a face or a whole body");
        relaxedHits = 0;
        let skipped = 0, idle = 0;
        // variable fillets and two-distance chamfers: per edge, which way round
        const size2 = f.type === "fillet" ? (f.variable && f.radius2 ? E(f.radius2) : null) : (f.unequal && f.distance2 ? E(f.distance2) : null);
        if (size2 != null && !(size2 > 0)) throw new Error("Both sizes must be positive");
        const near = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        const below = f.type === "fillet" && f.chamferBelow ? norm(f.chamferBelow) : null;
        const kind: BlendKind = f.type;
        /** one size: as asked, looked at before it's believed (blend.ts) */
        const plain = (s0: Shape, list: Edge[]): Shape | null => {
          if (!below) { const r = blend(s0, list, kind, size); if (r && r.size < size) shy = r.size; return r?.shape ?? null; }
          // edges facing down (their two faces lean the bed's way) get a chamfer: it prints, a round's underside doesn't
          const down = list.filter((e) => edgeFacing(s0, e, below) > 0.35), rest = list.filter((e) => !down.includes(e));
          const s1 = down.length ? blend(s0, down, "chamfer", size)?.shape : s0; if (!s1) return null;
          const left = s1 === s0 ? rest : rest.flatMap((e) => again(s1, e));
          return left.length ? blend(s1, left, "fillet", size)?.shape ?? null : s1;
        };
        let shy = 0;
        // sizes that differ from edge to edge or along one
        const op = (s0: Shape, list: Edge[]) => {
          if (f.type === "fillet") {
            const from = f.from;
            return s0.fillet(list, (e: Edge) => {
              const flip = from ? near(e.endPoint, from) < near(e.startPoint, from) : false;
              return (flip ? [size2, size] : [size, size2]) as [number, number];
            });
          }
          const hint = f.face;
          return s0.chamfer(list, (e: Edge) => {
            const adj = s0.faces.filter((fc) => fc.edges.some((x) => x.isSame(e)));
            if (!adj.length) return null;
            const m = e.pointAt(0.5);
            let pick = adj[0];
            if (hint && adj.length > 1) {
              const score = (fc: Face) => { if (hint.n) { try { return dot(faceNormal(fc, m), norm(hint.n)); } catch { return -2; } } return -K.distance(K.vertex(hint.p as any), fc); };
              pick = adj.reduce((a, b) => (score(b) > score(a) ? b : a));
            }
            return { distances: [size, size2] as [number, number], face: pick };
          });
        };
        // (a radius that changes along the edge can come out broken, not just fail: checked properly)
        const ok = (s0: Shape, list: Edge[]) => { if (size2 == null) return plain(s0, list); try { const r = op(s0, list); return validSolid(r) && edgesGone(s0, r, list, kind, Math.min(size, size2), Math.max(size, size2)) ? r : null; } catch { return null; } };
        for (const bid of ids) {
          const b = this.body(state, bid);
          const picked = (byBody.get(bid) ?? []).map((r) => nearestEdge(b.shape, r.p)).filter(Boolean) as Edge[];
          const extra: Edge[] = whole.has(bid) ? b.shape.edges.filter((e) => !e.degenerated) : (wide.get(bid) ?? []).flatMap((fc) => fc.edges);
          // one list, no edge twice (and no seams: the line where a round face meets itself isn't an edge)
          const all: Edge[] = [];
          for (const e of [...picked, ...extra]) if (!all.some((x) => x.isSame(e)) && !isSeam(b.shape, e)) all.push(e);
          if (!all.length) throw new Error(picked.length || (byBody.get(bid) ?? []).length ? "The picked edges aren't there any more — the part changed; tap them again" : "There are no sharp edges there to round");
          // an edge gone with an earlier round (it ran on round to it) is found again as the smooth line that round left
          const sharp = notSmooth(b.shape, all); if (sharp.length < all.length) all.splice(0, all.length, ...sharp);
          if (!all.length) { idle++; continue; }
          const many = extra.length > 0 && size2 == null && !below;
          let res = many ? null : ok(b.shape, all);
          if (!res && extra.length) {
            // too much at once: the edges you picked one by one stay, and as many of the rest as will go with them
            const rest = all.filter((e) => !picked.some((k) => k.isSame(e)));
            if (many) { const r = blendMany(b.shape, picked, rest, kind, size); if (r) { res = r.shape; skipped += r.skipped; if (r.size < size) shy = r.size; } }
            else {
              const keep: Edge[] = [...picked], usable = rest.filter((e) => ok(b.shape, [e])); skipped += rest.length - usable.length;
              for (let i = 0; i < usable.length; i += 6) {
                const chunk = usable.slice(i, i + 6);
                if (ok(b.shape, [...keep, ...chunk])) { keep.push(...chunk); continue; }
                for (const e of chunk) { if (ok(b.shape, [...keep, e])) keep.push(e); else skipped++; }
              }
              res = keep.length ? ok(b.shape, keep) : null;
            }
          }
          if (!res) throw new TooBig(() => {
            const several = (picked.length || all.length) > 1, strip = several && size2 == null ? stripBeside(b.shape, picked.length ? picked : all, kind, size) : 0;
            return strip ? `One of those edges runs along a strip only ${sizeText(strip, ctx.units)} wide, too narrow for this size: leave that edge out` : tooBig(f.type, size2 == null && !below && this.advise && this.meshes ? mostFor(b.shape, picked.length ? picked : all, kind, size) : -1, several, ctx.units, size);
          });
          state.set(bid, { ...b, shape: res });
        }
        if (idle === ids.size) throw new Idle(`Nothing to ${f.type === "fillet" ? "round" : "bevel"} there: the faces already run on smoothly (an earlier step may have taken ${f.edges.length > 1 ? "those edges" : "that edge"} in)`, state);
        if (shy) {
          const [made, asked] = twoSizes(shy, size, ctx.units);
          throw new Shy(`Made ${made}: exactly ${asked} would come to a point where it goes round a corner that size`, state);
        }
        if (skipped) throw new Warning(`Skipped ${skipped} edge${skipped > 1 ? "s" : ""} that couldn't take a ${f.type === "fillet" ? "fillet" : "chamfer"} this size`, state);
        if (relaxedHits) throw new Warning(`${relaxedHits} edge${relaxedHits > 1 ? "s" : ""} moved after an earlier change — check the selection`, state);
        return state;
      }
      case "shell": {
        const b = this.body(state, f.body);
        const th = E(f.thickness);
        if (!(th > 0)) throw new Error("The wall thickness has to be more than zero");
        const mine = f.faces.filter((r) => r.body === f.body);
        if (!mine.length) throw new Error("Pick at least one face to open");
        const faces = mine.map((r) => nearestFace(b.shape, r.p)).filter(Boolean) as Face[];
        if (faces.length < mine.length) throw new Error(faces.length ? "One of the open faces isn't there any more — the part changed; tap it again" : "The open face isn't there any more — the part changed; tap it again");
        const allFaces = b.shape.faces;
        if (allFaces.every((fc) => faces.some((x) => x.isSame(fc)))) throw new Error("Leave at least one face closed — that's every face of it");
        // (a part that's several bodies in one, as an import can be: only those with a face opened are hollowed. All were
        // until v0.28, the others sealed)
        const lumps = b.shape.solids() as Shape[];
        let res: Shape | null;
        if (lumps.length > 1) {
          const of = mine.map((r) => { const v = K.vertex(r.p), d = lumps.map((l) => K.distance(v, l)); v.delete(); return d.indexOf(Math.min(...d)); });
          const done = lumps.map((l, i) => (of.includes(i) ? hollow(l, mine.filter((_, k) => of[k] === i).map((r) => nearestFace(l, r.p)).filter(Boolean) as Face[], th) : l));
          res = done.every(Boolean) ? (K.compound(done as Shape[]) as Shape) : null;
        } else res = hollow(b.shape, faces, th);
        if (!res) {
          const [lo, hi] = bboxOf(b.shape);
          if (2 * th >= Math.min(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])) throw new Error("The wall is as thick as the part — try a thinner one");
          throw new Error("Couldn't hollow that shape — try a thinner wall, or open a different face");
        }
        state.set(f.body, { ...b, shape: res });
        return state;
      }
      case "hole": {
        // nothing tapped yet: leave the part as it is (the panel already says to tap a face)
        if (!f.plane || !f.points.length) return state;
        // room for what goes in: plain holes, counterbores and nut pockets (an insert's hole is sized for the insert)
        const press = f.kind === "crushRibs" || f.kind === "hexPress" || f.kind === "square" || f.kind === "lobes";
        const room = !f.tapped && f.kind !== "insert" && !press ? fitAdd(f.fit) : 0;
        const d = E(f.diameter) + room;
        const through = f.through;
        // "through" depth = how far the bodies extend below the hole plane (+ margin)
        let big = 1;
        const nrm = norm(f.plane.normal);
        for (const b of state.values()) {
          const bb = bboxOf(b.shape);
          for (const cx of [bb[0][0], bb[1][0]]) for (const cy of [bb[0][1], bb[1][1]]) for (const cz of [bb[0][2], bb[1][2]])
            big = Math.max(big, -dot(sub([cx, cy, cz], f.plane.origin), nrm) + 0.5);
        }
        const depth = through ? big : E(f.depth);
        if (!(d > 0) || !(depth > 0)) throw new Error("Diameter and depth must be positive");
        let tDims: ThreadDims | null = null;
        if (f.tapped) tDims = threadDims(f.thread, ctx);
        const quick = this.detail === "preview";
        const helices: Shape[] = [];
        // every point gets the same hole: build it once, then place a copy at each point
        let proto: Shape;
        const tl = through ? big : depth;
        let helixR = 0;
        if (tDims) {
          const clr = evaluate(f.thread.clearance || "0", { ...ctx, units: "mm" });
          if (quick) {
            // quick look: a plain bore at the thread's inner size, with its helix drawn in it
            helixR = threadRadii(tDims, Math.max(0, clr)).minor;
            proto = K.cylinder(helixR, tl + 0.02).translate([0, 0, -tl]) as Shape;
          } else proto = threadedSolid(tDims, tl + 0.02, Math.max(0, clr), f.thread.leftHand).translate([0, 0, -tl]) as Shape;
        } else if (f.kind === "crushRibs") {
          // a hole a little roomy for the part, with ribs standing in from its wall that the part crushes on the way
          // in: they grip without splitting the wall like a tight round hole would
          const n = Math.max(3, Math.min(8, Math.round(N(f.ribs || "4"))));
          const rh = d / 2 + 0.25, tip = d / 2 - 0.1, rr = Math.max(0.4, Math.min(1, d * 0.1));
          proto = K.cylinder(rh, depth + 0.02).translate([0, 0, -depth]) as Shape;
          const ribs: Shape[] = [];
          for (let i = 0; i < n; i++) { const a = (2 * Math.PI * i) / n; ribs.push(K.cylinder(rr, depth + 0.1).translate([(tip + rr) * Math.cos(a), (tip + rr) * Math.sin(a), -depth - 0.05]) as Shape); }
          proto = proto.cut(compoundOf(ribs)) as Shape;
        } else if (f.kind === "lobes") {
          // thread-forming: a hole a little over the screw's core, with three ribs standing in to the pilot size. The
          // screw forms its thread in the ribs only — far less driving torque, and the wall between them doesn't split
          const rh = d / 2 + Math.max(0.3, d * 0.12), rr = Math.max(0.45, d * 0.16);
          proto = K.cylinder(rh, depth + 0.02).translate([0, 0, -depth]) as Shape;
          const ribs: Shape[] = [];
          for (let i = 0; i < 3; i++) { const a = (2 * Math.PI * i) / 3 + Math.PI / 2; ribs.push(K.cylinder(rr, depth + 0.1).translate([(d / 2 + rr) * Math.cos(a), (d / 2 + rr) * Math.sin(a), -depth - 0.05]) as Shape); }
          proto = proto.cut(compoundOf(ribs)) as Shape;
          if (!through && !f.flat) {
            const tipH = (rh) / Math.tan((59 * Math.PI) / 180);
            proto = proto.fuse(K.pen([0, 0]).hLine(rh).lineTo([0, -tipH]).close().revolve(XZ, [0, 0, 1]).translate([0, 0, -depth]) as Shape) as Shape;
          }
        } else if (f.kind === "square") {
          // a round pin pressed into a square a touch under its size: four flats grip, the corners give room
          const side = d - 0.1;
          proto = K.rect(side, side).extrude(XY, depth + 0.02).translate([0, 0, -depth]) as Shape;
          const ang = A(f.slotAngle || "0");
          if (Math.abs(ang) > 1e-9) proto = proto.rotate(ang, [0, 0, 0], [0, 0, 1]) as Shape;
        } else if (f.kind === "blockMagnet") {
          // a block magnet's pocket: its length and width (plus the fit), turned on the face
          const m = BLOCK_MAGNETS.find((x) => x.label === f.blockSize) ?? BLOCK_MAGNETS[0];
          const add = fitAdd(f.fit);
          proto = K.rect(m.l + add, m.w + add).extrude(XY, depth + 0.02).translate([0, 0, -depth]) as Shape;
          const ang = A(f.slotAngle || "0");
          if (Math.abs(ang) > 1e-9) proto = proto.rotate(ang, [0, 0, 0], [0, 0, 1]) as Shape;
        } else if (f.kind === "hexPress") {
          // a hexagon the round part fits across its flats (a touch tight): the flats grip, the corners leave the
          // wall room to give
          const af = d - 0.15;
          proto = K.regularPolygon(af / Math.sqrt(3), 6).rotate(30, [0, 0]).extrude(XY, depth + 0.02).translate([0, 0, -depth]) as Shape;
        } else if (f.kind === "slot") {
          // an oblong hole for adjustment: the width across, the length centre to centre, turned on the face
          const L = Math.max(0, E(f.slotLength || "10"));
          proto = (L > 1e-6 ? K.roundedRect(L + d, d, d / 2 - 1e-4) : K.circle2(d / 2)).extrude(XY, depth + 0.02).translate([0, 0, -depth]) as Shape;
          const ang = A(f.slotAngle || "0");
          if (Math.abs(ang) > 1e-9) proto = proto.rotate(ang, [0, 0, 0], [0, 0, 1]) as Shape;
        } else {
          proto = K.cylinder(d / 2, depth + 0.02).translate([0, 0, -depth]) as Shape;
          // (an insert sits on a flat bottom, and so does a hole asked for one)
          if (!through && f.kind !== "insert" && !f.flat) {
            // drill point (118°)
            const tipH = (d / 2) / Math.tan((59 * Math.PI) / 180);
            const tip = K.pen([0, 0]).hLine(d / 2).lineTo([0, -tipH]).close().revolve(XZ, [0, 0, 1]).translate([0, 0, -depth]) as Shape;
            proto = proto.fuse(tip) as Shape;
          }
        }
        if (f.kind === "counterbore" || f.kind === "bearing") {
          // (a bearing seat is a counterbore the bearing's size, with a hole through that clears its inner race)
          const cd = E(f.cbDiameter), ch = E(f.cbDepth);
          if (cd > d && ch > 0) proto = proto.fuse(K.cylinder(cd / 2, ch + 0.01).translate([0, 0, -ch]) as Shape) as Shape;
        } else if (f.kind === "nutTrap") {
          // a hex pocket from the face down: drop the nut in, the bolt comes up from below
          const af = E(f.nutAF || "5.5mm") + room, nd = E(f.nutDepth || "2.6mm");
          if (af > d && nd > 0) {
            const hex = K.regularPolygon(af / Math.sqrt(3), 6).rotate(30, [0, 0]).extrude(XY, nd + 0.01).translate([0, 0, -nd]) as Shape;
            proto = proto.fuse(hex) as Shape;
          }
        } else if (f.kind === "countersink") {
          const cd = E(f.csDiameter), ang = A(f.csAngle);
          if (!(ang >= 30 && ang <= 150)) throw new Error("The countersink angle has to be between 30° and 150° — most screws are 90° (82° for inch screws)");
          if (cd > d) {
            const ch = (cd - d) / 2 / Math.tan(((ang / 2) * Math.PI) / 180);
            // (as wide as asked at the face itself, not a hundredth above it)
            const cone = K.pen([0, 0.01]).hLine(cd / 2 + 0.01 * Math.tan(((ang / 2) * Math.PI) / 180)).lineTo([d / 2, -ch]).hLineTo(0).close().revolve(XZ, [0, 0, 1]) as Shape;
            proto = proto.fuse(cone) as Shape;
          }
        }
        const tools: Shape[] = [];
        const where = holePositions(f, E, N);
        // from inside a ring or a bowl the face stands above the hole's own plane all round it: open the hole's mouth up
        // through it (a thin lip was left there until v0.28)
        const bowl = hollowUnder(state, f.plane, f.targets);
        for (const [x, y] of where) {
          if (tDims && quick) helices.push(placeOnPlane(threadHelix(tDims.pitch, tl, helixR, true, !!f.thread.leftHand).translate([x, y, -tl]) as Shape, f.plane));
          const rise = bowl ? riseOver(bowl, f.plane, [x, y], proto) : 0;
          const one = rise > 1e-4 ? withMouth(proto, rise, tDims ? threadRadii(tDims, Math.max(0, evaluate(f.thread.clearance || "0", { ...ctx, units: "mm" }))).major + 0.05 : 0) : where.length > 1 ? proto.clone() : proto;
          tools.push(placeOnPlane(one.translate([x, y, 0]) as Shape, f.plane));
        }
        if (!tools.length) throw new Error("Place at least one hole");
        if (f.embed) {
          // the pocket's top, as far as it's inside the part (its own little overshoot above the face doesn't count)
          let top = -Infinity, partTop = -Infinity;
          for (const t of tools) top = Math.max(top, bboxOf(t)[1][2]);
          for (const b of state.values()) partTop = Math.max(partTop, bboxOf(b.shape)[1][2]);
          this.lastTool = Math.min(top - 0.02, partTop);
        }
        // several holes go in with one cut (fusing them into one tool first costs a boolean per hole)
        const tool = tools.length === 1 ? tools[0] : compoundOf(tools);
        return this.applyOp(state, f.id, tool, "cut", f.targets, !!tDims && !quick, helices.length ? helices : undefined, tools.length > 1 ? tools : undefined);
      }
      case "teardrop": {
        if (!f.faces.length) throw new Error("Pick a round hole that lies on its side");
        const beta = (Math.max(30, Math.min(70, A(f.angle || "45"))) * Math.PI) / 180;
        const th = Math.PI / 2 - beta; // where the roof leaves the circle, measured up from the side
        const byBody = new Map<string, Shape[]>();
        for (const ref of f.faces) {
          const b = this.body(state, ref.body);
          const face = nearestFace(b.shape, ref.p);
          if (!face || face.geomType !== "CYLINDRE" || !cylinderIsInternal(face)) throw new Error("A teardrop goes on the round wall of a hole");
          const cyl = cylOf(face);
          const loc: Vec3 = cyl.origin;
          const a = norm(cyl.axis), r = cyl.radius;
          const upIn = sub(f.up, scale(a, dot(f.up, a)));
          if (Math.hypot(...upIn) < 0.25) throw new Error("That hole stands upright — it prints fine without a teardrop");
          const up = norm(upIn), side = cross(a, up);
          const vMin = cyl.axialMin, vMax = cyl.axialMax;
          const at = (x: number, y: number, v: number): Vec3 => add(add(add(loc, scale(side, x)), scale(up, y)), scale(a, v));
          const tx = r * Math.cos(th), ty = r * Math.sin(th);
          const pts: [number, number][] = f.flat
            ? [[0, 0], [tx, ty], [(r - r * Math.sin(th)) / Math.cos(th), r], [-(r - r * Math.sin(th)) / Math.cos(th), r], [-tx, ty]]
            : [[0, 0], [tx, ty], [0, r / Math.sin(th)], [-tx, ty]];
          const base = K.polygon(pts.map(([x, y]) => at(x, y, vMin)) as any);
          const roof = base.extrude((scale(a, vMax - vMin))) as Shape;
          const l = byBody.get(ref.body) ?? []; l.push(roof); byBody.set(ref.body, l);
        }
        for (const [bid, tools] of byBody) {
          const b = this.body(state, bid);
          const res = multiBoolean("cut", b.shape, tools);
          if (isEmpty(res)) throw new Error("The teardrop took the whole part away");
          state.set(bid, { ...b, shape: res });
        }
        return state;
      }
      case "thread": {
        if (!f.face) throw new Error("Pick a cylindrical face (shaft or hole)");
        const b = this.body(state, f.face.body);
        const face = nearestFace(b.shape, f.face.p);
        if (!face || face.geomType !== "CYLINDRE") throw new Error("Pick a cylindrical face (shaft or hole)");
        const cyl = cylOf(face);
        const loc: Vec3 = cyl.origin;
        const dir: Vec3 = norm(cyl.axis);
        const radius = cyl.radius;
        // extent along the axis, measured from loc
        const zmin = cyl.axialMin, zmax = cyl.axialMax;
        if (!(zmax > zmin)) throw new Error("Couldn't measure the cylinder length");
        // outward (shaft) or inward (hole)? compare the face normal with the radial direction
        // shaft or hole? decided by which side the material is on (face orientation vs. the cylinder's frame)
        const internal = cylinderIsInternal(face);
        const dims = threadDims(f.spec, ctx);
        const full = zmax - zmin;
        let len = f.full ? full : Math.min(full, E(f.length));
        const off = f.full ? 0 : Math.max(0, E(f.offset || "0"));
        if (off + len > full + 1e-6) len = full - off;
        if (!(len > 0)) throw new Error("Thread length must be positive");
        const clr = evaluate(f.spec.clearance || "0", { ...ctx, units: "mm" });
        // start from the far end (zmax) towards zmin – "top" of the face
        const z0 = zmax - off - len;
        // local Z axis → dir, origin at loc + z0
        const pl: PlaneDef = { origin: add(loc, scale(dir, z0)), normal: dir, xDir: anyPerp(dir) };
        const frame = (s: Shape) => placeOnPlane(s, pl);
        const here = around(b.shape, face, pl, len, !internal), whole = here.whole && !here.under.length;
        // (a round edge or corner is a quarter of a cylinder: no nut goes on it)
        if (here.turn < (internal || here.under.length ? 1.9 : 0.8)) throw new Error(internal ? "That's a rounded corner, not a hole — a thread needs a round wall that goes at least a third of the way round" : "That's a rounded edge, not a rod — a thread needs a round face that goes at least a third of the way round");
        // (against the size the thread is cut to with its clearance: a shaft made smaller by the clearance is right)
        const cut = threadRadii(dims, internal ? Math.max(0, clr) : -Math.max(0, clr));
        const expectD = 2 * (internal ? cut.minor : cut.major);
        const sizeNote = Math.min(Math.abs(radius * 2 - (internal ? dims.minor : dims.major)), Math.abs(radius * 2 - expectD));
        const label = f.spec.label || "thread", wrongSize = `Face is Ø${(radius * 2).toFixed(2)} but ${label} expects Ø${(internal ? dims.minor : dims.major).toFixed(2)}`;
        if (!whole) {
          // A rod with a flat, a keyway or a cross hole, half a hole at an edge, an end cut at a slant: the thread is cut out of
          // what's there and nothing is put in, as a die or a tap would. (Until v0.28 a whole threaded rod went in: its teeth
          // stood across the flat.) Where the part carries on outward — a plate the rod lies on, a rib — it stops.
          const crest = internal ? cut.minor : cut.major, root = internal ? cut.major : cut.minor;
          if (internal ? root < radius + 0.05 : root > radius - 0.05) throw new Error(internal ? `This hole is Ø${(radius * 2).toFixed(2)}: too wide to cut ${label} into (it needs Ø${dims.minor.toFixed(2)})` : `This rod is Ø${(radius * 2).toFixed(2)}: too thin to cut ${label} into (it needs Ø${dims.major.toFixed(2)})`);
          // (crests that would all but lie in the face itself are taken a hair past it)
          const hair = Math.abs(crest - radius) < 0.02 ? radius + (internal ? 0.02 : -0.02) - crest : 0;
          const clearOf = (tool: Shape) => frame(here.under.reduce((t: Shape, u) => t.cut(sector(u, XY, radius + 2)), tool));
          let res = b.shape, helix: Shape | null = null;
          if (this.detail === "preview") {
            if (internal ? crest > radius + 1e-3 : crest < radius - 1e-3) res = res.cut(internal ? frame(K.cylinder(crest, len)) : clearOf(K.cylinder(radius + here.clear, len).cut(K.cylinder(crest, len))));
            helix = helixWhere(dims.pitch, len, internal ? Math.max(crest, radius) : Math.min(crest, radius), internal, !!f.spec.leftHand, here.on);
          } else {
            const solid = threadedSolid(dims, len, (internal ? 1 : -1) * Math.max(0, clr) + hair, f.spec.leftHand);
            res = res.cut(internal ? frame(solid) : clearOf(K.cylinder(radius + here.clear, len).cut(solid)));
          }
          if (isEmpty(res)) throw new Error("Thread failed");
          state.set(f.face.body, { ...b, shape: res, ...(this.detail === "preview" ? { cosmetic: [...(b.cosmetic ?? []), ...(helix ? [frame(helix)] : [])] } : { threaded: true }) });
          if (sizeNote > 0.6) throw new Warning(wrongSize, state);
          return state;
        }
        // a hollow shaft (a tube): the bore inside the thread stays open — what wasn't there before isn't filled in
        const bore = (): Shape | null => {
          if (internal) return null;
          try { const v = frame(K.cylinder(Math.max(0.05, Math.min(dims.minor / 2 + 0.01, radius - 0.01)), len) as Shape).cut(b.shape) as Shape; return !isEmpty(v) && v.volume() > 1e-6 ? v : null; } catch { return null; }
        };
        const hollow = bore();
        let res: Shape;
        if (this.detail === "preview") {
          // quick look: the plain surface at the thread's size, with its helix drawn on it — the real thing is built
          // when exporting (a full thread takes seconds, more on a phone)
          const r = threadRadii(dims, internal ? Math.max(0, clr) : -Math.max(0, clr));
          if (!internal) {
            if (Math.abs(radius - r.major) < 1e-3) res = b.shape;
            else {
              const ring = frame(K.circle2(radius + here.clear).cut(K.circle2(Math.max(0.05, r.minor - 0.5))).extrude(XY, len) as Shape);
              res = b.shape.cut(ring).fuse(frame(K.cylinder(r.major, len) as Shape)) as Shape;
            }
          } else {
            res = b.shape.fuse(frame(K.cylinder(radius + 0.002, len) as Shape)).cut(frame(K.cylinder(r.minor, len) as Shape)) as Shape;
          }
          if (hollow) res = res.cut(hollow) as Shape;
          if (isEmpty(res)) throw new Error("Thread failed");
          const helix = threadHelix(dims.pitch, len, internal ? r.minor : r.major, internal, !!f.spec.leftHand);
          state.set(f.face.body, { ...b, shape: res, cosmetic: [...(b.cosmetic ?? []), frame(helix)] });
          if (sizeNote > 0.6) throw new Warning(wrongSize, state);
          return state;
        }
        if (!internal) {
          const thr = frame(threadedSolid(dims, len, -Math.max(0, clr), f.spec.leftHand));
          // usually the shaft is solid right through: then take the whole slice out and glue the threaded rod into
          // the gap — only flat end faces meet, which is several times quicker than fusing it over a core
          const coreR = Math.max(0.05, dims.minor / 2 - 0.5);
          const core = frame(K.cylinder(coreR, len) as Shape);
          let solidCore = false;
          try { const vc = Math.PI * coreR * coreR * len; solidCore = Math.abs(b.shape.intersect(core).volume() - vc) < vc * 1e-4; } catch { /* the slower way */ }
          if (solidCore) res = b.shape.cut(frame(K.cylinder(radius + here.clear, len) as Shape)).fuse(thr, { glue: true });
          else {
            const ring = frame(K.circle2(radius + here.clear).cut(K.circle2(coreR)).extrude(XY, len) as Shape);
            res = b.shape.cut(ring).fuse(thr) as Shape;
          }
          if (hollow) res = res.cut(hollow) as Shape;
        } else {
          const fill = frame(K.cylinder(radius + 0.002, len) as Shape);
          const voidS = frame(threadedSolid(dims, len, Math.max(0, clr), f.spec.leftHand));
          res = b.shape.fuse(fill).cut(voidS) as Shape;
        }
        if (isEmpty(res)) throw new Error("Thread failed");
        state.set(f.face.body, { ...b, shape: res, threaded: true });
        if (sizeNote > 0.6) throw new Warning(wrongSize, state);
        return state;
      }
      case "move": {
        const t = f.translate.map((x) => E(x || "0")) as Vec3;
        const ang = A(f.angle || "0");
        const ma = namedOrConstructAxis(f.axis, this.cons);
        // round a construction axis: about that line itself
        const piv = ma.origin ?? (f.pivotPoint ? constructPoint(f.pivotPoint, this.cons) : (f.pivot.map((x) => E(x || "0")) as Vec3));
        const axis: Vec3 = ma.dir;
        f.bodies.forEach((bid, i) => {
          const b = this.body(state, bid);
          let s = b.shape.clone() as Shape;
          if (Math.abs(ang) > 1e-9) s = s.rotate(ang, piv, axis) as Shape;
          s = s.translate(t) as Shape;
          const xf = (x: Shape) => { let c = x.clone() as Shape; if (Math.abs(ang) > 1e-9) c = c.rotate(ang, piv, axis) as Shape; return c.translate(t) as Shape; };
          const im = b.imprints?.map(xf), cos = b.cosmetic?.map(xf), paint = xfPaint(b.paint, xf);
          if (f.copy) state.set(`${f.id}:${i}`, { ...b, shape: s, source: f.id, imprints: im, cosmetic: cos, paint });
          else state.set(bid, { ...b, shape: s, imprints: im, cosmetic: cos, paint });
        });
        return state;
      }
      case "pattern": {
        const n1 = Math.max(1, Math.round(N(f.count))), sp1 = E(f.spacing || "0");
        const n2all = f.kind === "linear" && f.dir2 !== "none" ? Math.max(1, Math.round(N(f.count2))) : 1;
        if (n1 * n2all > 200) throw new Error(`That's ${n1 * n2all} copies — 200 at most`);
        const ax = (k: string): Vec3 => namedOrConstructAxis(k, this.cons).dir;
        f.bodies.forEach((bid, bi) => {
          const b = this.body(state, bid);
          const xfs: ((s: Shape) => Shape)[] = [];
          const mats: Mat34[] = []; // the same moves, for the quick preview's meshes
          if (f.kind === "linear") {
            const n2 = f.dir2 !== "none" ? Math.max(1, Math.round(N(f.count2))) : 1;
            const sp2 = f.dir2 !== "none" ? E(f.spacing2 || "0") : 0;
            for (let i = 0; i < n1; i++) for (let j = 0; j < n2; j++) {
              if (i === 0 && j === 0) continue;
              let v = scale(ax(f.dir), i * sp1);
              if (f.dir2 !== "none") v = add(v, scale(ax(f.dir2), j * sp2));
              xfs.push((x) => x.clone().translate(v) as Shape);
              mats.push(shiftMat(v));
            }
          } else {
            const total = A(f.angle || "360");
            // round a construction axis: about that line (the centre isn't used)
            const c = namedOrConstructAxis(f.axis, this.cons).origin ?? (f.centerPoint ? constructPoint(f.centerPoint, this.cons) : (f.center.map((x) => E(x || "0")) as Vec3));
            const step = Math.abs(total) >= 359.999 ? total / n1 : total / Math.max(1, n1 - 1);
            for (let i = 1; i < n1; i++) { xfs.push((x) => x.clone().rotate(step * i, c, ax(f.axis)) as Shape); mats.push(turnMat(step * i, c, ax(f.axis))); }
          }
          const cosOf0 = (x: (s: Shape) => Shape) => b.cosmetic?.map(x);
          // while dragging: the copies are the body's mesh moved (joined on meshes), not built and meshed again
          if (this.quick(f.id)) {
            try {
              const m = this.drawn(b), moved = mats.map((x) => moveMesh(m, x));
              if (f.join) {
                const res = fastCombine("join", [m], moved);
                if (!res) throw new Error("nothing");
                const ps = seedsOf(b);
                state.set(bid, { ...b, preview: { ...res, id: bid }, cosmetic: b.cosmetic && [...b.cosmetic, ...xfs.flatMap((x) => cosOf0(x) ?? [])], paint: ps && [...ps, ...xfs.flatMap((x) => xfPaint(ps, x) ?? [])] });
                this.markFast([bid]);
              } else {
                // (each copy still gets its real shape: copying is quick, it's meshing them that isn't)
                moved.forEach((mm, i) => {
                  const id = `${f.id}:${bi}:${i}`;
                  state.set(id, { ...b, shape: xfs[i](b.shape), source: f.id, imprints: b.imprints?.map(xfs[i]), cosmetic: cosOf0(xfs[i]), paint: xfPaint(b.paint, xfs[i]), preview: { ...mm, id } });
                });
                this.markFast(moved.map((_, i) => `${f.id}:${bi}:${i}`));
              }
              return;
            } catch { /* (built exactly) */ }
          }
          const copies = xfs.map((x) => x(b.shape));
          const cosOf = (x: (s: Shape) => Shape) => b.cosmetic?.map(x);
          // Split Face lines go with each copy, moved with it, so later steps can't merge them away
          const imOf = (x: (s: Shape) => Shape) => b.imprints?.map(x);
          if (f.join) {
            // all the copies in one go (one by one slows to minutes as the part grows), then tidied like a plain join
            let s: Shape;
            if (copies.length > 3) { try { s = multiBoolean("fuse", b.shape, copies); const u = K.unify(s); if (!u || u.kind !== s.kind) throw new Error("couldn't tidy the join"); s = u; } catch { s = b.shape; for (const cp of copies) s = s.fuse(cp) as Shape; } }
            else { s = b.shape; for (const cp of copies) s = s.fuse(cp) as Shape; }
            const im = b.imprints && [...b.imprints, ...xfs.flatMap((x) => imOf(x) ?? [])];
            const ps = seedsOf(b);
            const paint = ps && [...ps, ...xfs.flatMap((x) => xfPaint(ps, x) ?? [])];
            state.set(bid, { ...b, shape: im ? reimprint(s, im) : s, imprints: im, cosmetic: b.cosmetic && [...b.cosmetic, ...xfs.flatMap((x) => cosOf(x) ?? [])], paint });
          } else copies.forEach((cp, i) => state.set(`${f.id}:${bi}:${i}`, { ...b, shape: cp, source: f.id, imprints: imOf(xfs[i]), cosmetic: cosOf(xfs[i]), paint: xfPaint(b.paint, xfs[i]) }));
        });
        return state;
      }
      case "mirror": {
        const off = E(f.offset || "0");
        const mp = namedOrConstructPlane(f.plane, this.cons), normal = mp.normal;
        f.bodies.forEach((bid, i) => {
          const b = this.body(state, bid);
          const mx = (x: Shape) => x.clone().mirror(normal as any, add(mp.origin, scale(normal, off))) as Shape;
          const m = mx(b.shape), mc = b.cosmetic?.map(mx), mi = b.imprints?.map(mx);
          if (f.join) {
            const im = b.imprints && [...b.imprints, ...mi!];
            const s = b.shape.fuse(m) as Shape;
            const ps = seedsOf(b);
            state.set(bid, { ...b, shape: im ? reimprint(s, im) : s, imprints: im, cosmetic: joinCos(b.cosmetic, mc), paint: ps && [...ps, ...xfPaint(ps, mx)!] });
          } else state.set(`${f.id}:${i}`, { ...b, shape: m, source: f.id, imprints: mi, cosmetic: mc, paint: xfPaint(b.paint, mx) });
        });
        return state;
      }
      case "splitFace": {
        const sk = sketches.get(f.sketch);
        if (!sk) throw new Error("Pick the sketch whose lines will split the faces");
        const curves = sketchCurveEdges(sk);
        if (!curves.length) throw new Error("That sketch has no lines to split along");
        const byBody = groupRefs(f.faces);
        if (!byBody.size) throw new Error("Tap the faces to split");
        const n = norm(sk.plane.normal);
        for (const [bid, refs] of byBody) {
          const b = this.body(state, bid);
          // each sketch line pushed straight through the part along the sketch's facing direction…
          const bb = bboxOf(b.shape);
          const L = diag(bb) + Math.abs(dot(sub(mid3(bb), sk.plane.origin), n)) + 10;
          const tools = K.compound(curves.map((e) => prismAlong(e, n, L)) as any);
          // …and where those walls cross the chosen faces are the lines to cut along
          const cuts: Shape[] = [];
          for (const r of refs) {
            const face = nearestFace(b.shape, r.p);
            if (!face) throw new Error("A selected face was not found (geometry changed?)");
            const sec = sectionOf(face, tools);
            if (sec) cuts.push(sec);
          }
          if (!cuts.length) throw new Error("The sketch's lines don't cross the faces you picked");
          const lines = K.compound(cuts as any) as unknown as Shape;
          const shape = imprintEdges(b.shape, lines);
          if (!shape) throw new Error("Couldn't split those faces");
          state.set(bid, { ...b, shape, imprints: [...(b.imprints ?? []), lines] });
        }
        return state;
      }
      case "combine": {
        const tb = this.body(state, f.target);
        // while dragging: on meshes (an intersect only with one tool: with more it's what's inside all of them)
        const others = f.tools.filter((t) => t !== f.target);
        if (this.quick(f.id) && others.length && (f.op !== "intersect" || others.length === 1)) {
          try {
            const meshes = others.map((t) => this.drawn(this.body(state, t)));
            const res = fastCombine(f.op === "join" ? "join" : f.op === "cut" ? "cut" : "intersect", [this.drawn(tb)], meshes);
            if (!res) throw new Error("Result is empty");
            let th = !!tb.threaded, cos = tb.cosmetic, paint = tb.paint;
            for (const t of others) {
              const b = state.get(t)!;
              th = th || !!b.threaded;
              if (f.op === "join") { cos = joinCos(cos, b.cosmetic); paint = joinPaint(paint, b); }
              if (!f.keepTools) state.delete(t);
            }
            state.set(f.target, { ...tb, preview: { ...res, id: f.target }, threaded: th, cosmetic: cos, paint });
            this.markFast([f.target]);
            return state;
          } catch (e) { if (errMsg(e) === "Result is empty") throw e; /* (built exactly) */ }
        }
        let s = tb.shape; let th = !!tb.threaded; let cos = tb.cosmetic, paint = tb.paint;
        for (const t of f.tools) {
          if (t === f.target) continue;
          const b = this.body(state, t);
          s = (f.op === "join" ? s.fuse(b.shape) : f.op === "cut" ? s.cut(b.shape) : s.intersect(b.shape)) as Shape;
          th = th || !!b.threaded;
          if (f.op === "join") { cos = joinCos(cos, b.cosmetic); paint = joinPaint(paint, b); }
          if (!f.keepTools) state.delete(t);
        }
        if (isEmpty(s)) throw new Error("Result is empty");
        state.set(f.target, { ...tb, shape: s, threaded: th, cosmetic: cos, paint });
        return state;
      }
      case "split": {
        const b = this.body(state, f.body);
        const opts: JoinOpts = {
          kind: f.connectors ?? "none", size: E(f.connSize || "5"), depth: E(f.connDepth || "6"), clear: Math.max(0, E(f.connClear || "0.2")),
          count: Math.max(1, Math.min(8, Math.round(N(f.connCount || "2")))), screw: f.connScrew || "M3",
        };
        if (opts.kind !== "none" && (!(opts.size > 0) || !(opts.depth > 0))) throw new Error("Connector size and depth must be more than zero");
        if (opts.kind === "screws" && !INSERTS.some((i) => i.label === opts.screw)) throw new Error(`There's no ${opts.screw} screw size here — pick one from the list`);
        if (f.fitBed) {
          // cut into pieces that each fit the bed: equal pieces along each direction that's too long
          const bed = String(f.bed || "256x256x256").split(/[x×*, ]+/).map(Number).filter((v) => v > 0);
          if (bed.length !== 3) throw new Error("Give the bed size as X × Y × Z, e.g. 256x256x256");
          if (bed.some((v) => v < 20)) throw new Error("That bed is smaller than 20 mm — check the size (X × Y × Z, in mm)");
          const m = 2; // a little room on the bed
          const bb = exactBox(b.shape), ext = [0, 1, 2].map((k) => bb[1][k] - bb[0][k]);
          const cuts = (len: number, room: number) => Math.max(1, Math.ceil(len / Math.max(1, room - m) - 1e-9));
          // (turned a quarter on the bed if that takes fewer pieces)
          const a = cuts(ext[0], bed[0]) * cuts(ext[1], bed[1]), bswap = cuts(ext[0], bed[1]) * cuts(ext[1], bed[0]);
          const per: [number, number, number] = a <= bswap ? [cuts(ext[0], bed[0]), cuts(ext[1], bed[1]), cuts(ext[2], bed[2])] : [cuts(ext[0], bed[1]), cuts(ext[1], bed[0]), cuts(ext[2], bed[2])];
          if (per.every((k) => k === 1)) throw new Warning(`It already fits a ${bed.join(" × ")} mm bed — no cuts needed`, state);
          if (per[0] * per[1] * per[2] > 64) throw new Error(`That would be ${per[0] * per[1] * per[2]} pieces — 64 at most. Is the bed size right?`);
          let pieces: Shape[] = [b.shape];
          const keys: Shape[] = [];
          let warn = "";
          for (let k = 0; k < 3; k++) for (let i = 1; i < per[k]; i++) {
            const nrm: Vec3 = [0, 0, 0]; nrm[k] = 1;
            const xd: Vec3 = k === 0 ? [0, 1, 0] : [1, 0, 0];
            const po: Vec3 = [0, 0, 0]; po[k] = bb[0][k] + (ext[k] * i) / per[k];
            const next: Shape[] = [];
            for (const pc of pieces) {
              const pb = bboxOf(pc);
              if (!(pb[0][k] < po[k] - 1e-6 && pb[1][k] > po[k] + 1e-6)) { next.push(pc); continue; }
              const sp = splitByPlane(pc, po, nrm, xd);
              if (isEmpty(sp.pos) || isEmpty(sp.neg)) { next.push(pc); continue; }
              const j = joinAcross(pc, sp.pos!, sp.neg!, po, nrm, xd, opts);
              if (j.warn) warn = j.warn;
              keys.push(...j.keys);
              next.push(...[j.neg, j.pos].flatMap((x) => { const so = x.solids(); return so.length > 1 ? so : [x]; }));
            }
            pieces = next;
          }
          state.set(f.body, { ...b, shape: pieces[0] });
          pieces.slice(1).forEach((pc, i) => state.set(i === 0 ? f.id : `${f.id}:${i}`, { ...b, shape: pc, source: f.id, imprints: undefined }));
          keys.forEach((kk, i) => state.set(`${f.id}:key${i}`, { shape: kk, source: f.id }));
          if (warn) throw new Warning(warn, state);
          return state;
        }
        const off = E(f.offset || "0");
        const sp = namedOrConstructPlane(f.plane, this.cons);
        const po = add(sp.origin, scale(sp.normal, off));
        let { pos, neg } = splitByPlane(b.shape, po, sp.normal, sp.xDir);
        let connWarn = "";
        if (opts.kind !== "none" && !isEmpty(pos) && !isEmpty(neg)) {
          const j = joinAcross(b.shape, pos!, neg!, po, sp.normal, sp.xDir, opts);
          pos = j.pos; neg = j.neg; connWarn = j.warn;
          j.keys.forEach((kk, i) => state.set(`${f.id}:key${i}`, { shape: kk, source: f.id }));
        }
        if (isEmpty(pos) || isEmpty(neg)) throw new Error("The plane doesn't cut through this body");
        state.set(f.body, { ...b, shape: neg! });
        state.set(f.id, { ...b, shape: pos!, source: f.id });
        if (connWarn) throw new Warning(connWarn, state);
        return state;
      }
      case "text": {
        // a version stamp: {name}, {rev} and {date} filled in from the part
        const txt = f.stamp && this.doc ? fillStamp(f.text, this.doc) : f.text;
        // parts made before v0.2.1 meant "em size, sitting on the position"; new ones mean "cap height, centred on it"
        const legacy = f.layout !== 2;
        const size = legacy ? E(f.size) * capRatio() : E(f.size), depth = Math.abs(E(f.depth));
        if (!(size > 0)) throw new Error("Text height has to be more than zero");
        if (!(depth > 0)) throw new Error("Depth has to be more than zero");
        const cut = f.op === "cut", join = f.op === "join";
        // engrave from a hair above the face down to the depth; emboss from a hair below so it fuses solidly
        const lift = cut ? 0.02 : join ? 0.02 : 0;
        if (f.wrap) {
          // round a cylinder: into the material for engraving (outwards on a bore's wall), out of it for embossing
          const w = f.wrap, R0 = w.radius;
          // [from, to] measured outwards from the surface (+ = away from the axis)
          const span: [number, number] = !w.inside
            ? (cut ? [-depth, lift] : join ? [-lift, depth] : [0, depth])
            : (cut ? [-lift, depth] : join ? [-depth, lift] : [-depth, 0]);
          const rLo = R0 + span[0], rHi = R0 + span[1];
          if (!(rLo > 0)) throw new Error("That's deeper than the round face's radius");
          const off = f.offset.map((x) => E(x || "0")) as [number, number];
          const tw = wrappedTextSolids({ text: txt, size, spacing: E(f.spacing || "0"), lineHeight: 1, align: f.align }, w, off, rLo, rHi);
          const tools = tw.parts;
          // (makeCompound consumes what it's given: hand it copies, the letters are still the boolean's tools)
          const whole = (tools.length === 1 ? tools[0] : K.compound(tools.map((t) => t.clone()))) as Shape;
          if (f.op === "new" || f.op === "intersect") state = this.applyOp(state, f.id, whole, f.op, f.targets);
          else {
            const tg = this.autoTargets(state, whole, f.op, f.targets);
            if (!tg.length) {
              if (cut) throw new Error("Nothing to engrave — the text isn't on a body. Tap a face of the part to place it.");
              state.set(f.id, { shape: whole, source: f.id });
            } else if (this.quick(f.id) && this.fastOp(state, tools, cut ? "cut" : "join", cut ? tg : [tg[0]], { warnGone: false })) {
              /* (previewed on meshes while dragging) */
            } else if (cut) {
              for (const t of tg) { const b0 = state.get(t)!; const res = multiBoolean("cut", b0.shape, tools); if (isEmpty(res)) state.delete(t); else state.set(t, { ...b0, shape: res }); }
            } else { const b0 = state.get(tg[0])!; state.set(tg[0], { ...b0, shape: multiBoolean("fuse", b0.shape, tools) }); }
          }
          if (tw.missing.length) throw new Warning(`Left out characters the font doesn't have: ${tw.missing.join(" ")}`, state);
          return state;
        }
        const tr = textSolid({ text: txt, size, spacing: E(f.spacing || "0"), lineHeight: 1, align: f.align }, depth + lift);
        // (the letters' box where they're placed, for the size grip on its corner)
        if (!legacy) { try { this.localBox.set(f.id, bboxOf(tr.solid)); } catch { /* */ } }
        let s = tr.solid;
        const z0 = cut ? -depth : join ? -lift : 0;
        if (Math.abs(z0) > 0) s = s.translate([0, 0, z0]) as Shape;
        const rot = A(f.rotate || "0");
        if (Math.abs(rot) > 1e-9) s = s.rotate(rot, [0, 0, 0], [0, 0, 1]) as Shape;
        const off = f.offset.map((x) => E(x || "0"));
        if (legacy) off[1] += tr.height / 2;
        if (Math.abs(off[0]) + Math.abs(off[1]) > 0) s = s.translate([off[0], off[1], 0]) as Shape;
        s = placeOnPlane(s, f.plane);
        if (f.op === "new" || f.op === "intersect") state = this.applyOp(state, f.id, s, f.op, f.targets);
        else {
          // letters are separate solids: one boolean with every letter as its own tool is far faster and more
          // reliable than fusing them first (or handing the kernel a compound as a single tool)
          const sol = s.solids(), tools = sol.length ? sol : [s];
          const tg = this.autoTargets(state, s, f.op, f.targets);
          if (!tg.length) {
            if (cut) throw new Error("Nothing to engrave — the text isn't on a body. Tap a face of the part to place it.");
            state.set(f.id, { shape: s, source: f.id });
          } else if (this.quick(f.id) && this.fastOp(state, tools, cut ? "cut" : "join", cut ? tg : [tg[0]], { warnGone: false })) {
            /* (previewed on meshes while dragging) */
          } else if (cut) {
            for (const t of tg) {
              const b = state.get(t)!;
              const res = multiBoolean("cut", b.shape, tools);
              if (isEmpty(res)) state.delete(t); else state.set(t, { ...b, shape: res });
            }
          } else {
            const b = state.get(tg[0])!;
            state.set(tg[0], { ...b, shape: multiBoolean("fuse", b.shape, tools) });
          }
        }
        if (tr.missing.length) throw new Warning(`Left out characters the font doesn't have: ${tr.missing.join(" ")}`, state);
        return state;
      }
      case "import":
        return state;
      case "scad": {
        // the Customizer values: numbers worked out (unitless, as OpenSCAD has them — a length in another unit
        // comes in as mm), the rest as they are
        const ov: Record<string, number | boolean | string | number[]> = { ...(f.opts ?? {}) };
        for (const [k, expr] of Object.entries(f.vars ?? {})) {
          try { ov[k] = evaluateRaw(expr, ctx).v; } catch (e: any) { throw new Error(`${k}: ${e?.message ?? e}`); }
        }
        const known = new Set(scadParams(f.source).map((p) => p.name));
        for (const k of Object.keys(ov)) if (!known.has(k)) delete ov[k];
        const res = runScad(f.source, ov);
        if (!res.csg) throw new Error("The file runs, but makes nothing solid");
        return this.applyOp(state, f.id, scadSolid(res.csg), "new", []);
      }
      case "delete": {
        for (const b of f.bodies) state.delete(b);
        return state;
      }
      case "sketch":
      case "construct":
        return state;
      case "library": {
        const lift = f.item === "board" && f.standoffs ? Math.max(0, E(f.standoffH || "5")) : 0;
        const r = librarySolid(f.item, f.size, f.item === "screw" ? Math.max(1, E(f.length || "10")) : 0, lift);
        this.localBox.set(f.id, bboxOf(r.body));
        // standoffs are printed: joined to what they stand on, else a body of their own (before the board is in,
        // so they can't be joined to it)
        if (r.standoffs) state = this.applyOp(state, f.id + ":stand", placeGen(r.standoffs, f, E, A), "join", []);
        state.set(f.id, { shape: placeGen(r.body, f, E, A), source: f.id });
        if (r.note) throw new Warning(r.note, state);
        return state;
      }
      case "printRound": {
        const ids = f.bodies.filter((id) => state.has(id));
        if (!ids.length) throw new Error("Pick the body to round");
        const v = Math.max(0, E(f.vertical || "0")), top = Math.max(0, E(f.top || "0")), bot = Math.max(0, E(f.bottom || "0")), bed = Math.max(0, E(f.bed || "0"));
        if (!(v + top + bot + bed > 0)) throw new Error("Give at least one of the sizes");
        let skipped = 0, done = 0;
        for (const bid of ids) {
          const b = this.body(state, bid);
          let s = b.shape;
          // each pass on the shape as the last one left it (rounding the corners changes the edges round them)
          const pass = (kind: "fillet" | "chamfer", size: number, which: (c: EdgeClass) => boolean) => {
            if (!(size > 0)) return;
            const list = classifyPrintEdges(s).filter((c) => which(c)).map((c) => c.e);
            if (!list.length) return;
            const r = roundEdges(s, list, kind, size);
            s = r.shape; skipped += r.skipped; done += list.length - r.skipped;
          };
          pass("fillet", v, (c) => c.kind === "vertical");
          // edges along the bed, then the other downward-facing ones (the bed chamfer can be smaller)
          if (bed > 0) { pass("chamfer", bed, (c) => c.kind === "bed"); pass("chamfer", bot, (c) => c.kind === "bottom"); }
          else pass("chamfer", bot, (c) => c.kind === "bottom" || c.kind === "bed");
          pass("fillet", top, (c) => c.kind === "top");
          state.set(bid, { ...b, shape: s });
        }
        if (!done) throw new Error("None of the edges would take those sizes — try smaller ones");
        if (skipped) throw new Warning(`Rounded ${done} edge${done === 1 ? "" : "s"}; ${skipped} couldn't take the size (too short, or too close to another rounding) and were left sharp`, state);
        return state;
      }
      case "pressPull": {
        const d = E(f.distance);
        if (Math.abs(d) < 1e-6) throw new Error("Distance can't be zero");
        const byBody = groupRefs(f.faces);
        if (!byBody.size) throw new Error("Tap at least one flat face");
        for (const [bid, refs] of byBody) {
          let b = this.body(state, bid);
          for (const r of refs) {
            const face = nearestFace(b.shape, r.p);
            if (!face) throw new Error("A selected face was not found (geometry changed?)");
            if (face.geomType !== "PLANE") throw new Error("Push/Pull works on flat faces");
            const n = faceNormal(face);
            const res = (d < 0 && f.along ? pushedAlong(b.shape, face, n, -d) : null) ?? (d > 0 ? b.shape.fuse(face.extrude(scale(n, d))) : b.shape.cut(face.extrude(scale(n, d)))) as Shape;
            if (isEmpty(res)) throw new Error("That pushes all the way through the body");
            b = { ...b, shape: res };
          }
          state.set(bid, b);
        }
        return state;
      }
      case "draft": {
        const ang = A(f.angle);
        if (Math.abs(ang) < 1e-6) throw new Error("Angle can't be zero");
        if (Math.abs(ang) >= 45) throw new Error("Keep draft angles under 45°");
        const ax: Vec3 = f.pull === "X" ? [1, 0, 0] : f.pull === "Y" ? [0, 1, 0] : [0, 0, 1];
        const dir = f.flip ? scale(ax, -1) : ax;
        const byBody = groupRefs(f.faces);
        if (!byBody.size) throw new Error("Tap the side faces to taper");
        for (const [bid, refs] of byBody) {
          const b = this.body(state, bid);
          const bb = bboxOf(b.shape);
          // neutral plane: across the body at its base (or top) along the pull direction
          const along = (p: Vec3) => dot(p, dir);
          const corners: Vec3[] = [];
          for (const x of [bb[0][0], bb[1][0]]) for (const y of [bb[0][1], bb[1][1]]) for (const z of [bb[0][2], bb[1][2]]) corners.push([x, y, z]);
          const vals = corners.map(along);
          const level = f.neutral === "top" ? Math.max(...vals) : Math.min(...vals);
          const origin = scale(dir, level);
          const faces = refs.map((r) => nearestFace(b.shape, r.p)).filter(Boolean) as Face[];
          if (!faces.length) throw new Error("Selected faces were not found (geometry changed?)");
          if (faces.some((face) => face.geomType === "PLANE" && Math.abs(dot(faceNormal(face), dir)) > 0.999)) throw new Error("That face is square to the pull direction — pick the side walls");
          const res = within(() => taper(b.shape, faces, dir, ang, origin), (r) => [r]);
          if (isEmpty(res)) throw new Error("Draft failed — try a smaller angle");
          state.set(bid, { ...b, shape: res });
        }
        return state;
      }
      case "sweep": {
        const sk = sketches.get(f.profile.sketch);
        if (!sk) throw new Error("Profile sketch missing");
        let spine: Wire;
        let profilePlane = sk.plane;
        if (f.pathFrom === "edges") {
          // edges picked on the model, joined end to end
          const ep = edgePath(state, f.pathEdges ?? []);
          spine = ep.wire;
          if (f.placeProfile !== false) {
            // the profile goes to where the edges start, facing along them, with its up (sketch Y) pointing away from
            // the face they run along; quarter turns about the path to orient it any other way
            const t = ep.tangent;
            const up = ep.up;
            let xd = norm(cross(up, t));
            const turn = (((f.profileTurn ?? 0) % 360) + 360) % 360;
            if (turn) xd = norm(rotateVec(xd, t, turn));
            profilePlane = { origin: ep.start, xDir: xd, normal: t, label: "path start" } as any;
          }
        } else {
          const ps = sketches.get(f.path);
          if (!ps) throw new Error("Pick the sketch that holds the path");
          if (ps.id === sk.id) throw new Error("Draw the path in its own sketch");
          spine = pathWire(ps);
        }
        const regions = regionsForSeeds(findRegions(sk), f.profile.seeds);
        if (!regions.length) throw new Error("No closed profile selected");
        const sweepLoop = (l: Loop): Shape => {
          const w = loopDrawing(l).wire(frame(profilePlane));
          const out = K.sweep(w, spine, { frenet: !!f.frenet });
          if (isEmpty(out)) throw new Error("Sweep failed — make sure the profile sits at the start of the path");
          return out;
        };
        let solid: Shape | null = null;
        for (const r of regions) {
          let s = sweepLoop(r.outer);
          for (const hh of r.holes) s = s.cut(sweepLoop(hh)) as Shape;
          solid = solid ? (solid.fuse(s) as Shape) : s;
        }
        return this.applyOp(state, f.id, solid!, f.op, f.targets);
      }
      case "printAid": {
        const b = this.body(state, f.face.body);
        const face = nearestFace(b.shape, f.face.p);
        if (!face || face.geomType !== "PLANE") throw new Error("The overhang it goes under isn't there any more");
        const n = faceNormal(face);
        if (n[2] > -0.9) throw new Error("It goes under a flat face that faces down");
        const top = f.face.p[2];
        let bed = Infinity; for (const [, x] of state) bed = Math.min(bed, bboxOf(x.shape)[0][2]);
        const floorAt = (p: Vec3) => floorBelow([...state.values()].map((x) => x.shape), p, bed);
        const post = (p: Vec3, d: number, from: number, to: number) => {
          // a round post, sunk a hair into what it stands on and what it holds up, so they fuse
          const lo = from > bed + 1e-6 ? from - 0.05 : from;
          return K.cylinder(d / 2, to + 0.02 - lo, [p[0], p[1], lo] as any, [0, 0, 1]) as unknown as Shape;
        };
        let tool: Shape;
        if (f.kind === "pillar") {
          const d = E(f.size || "4");
          if (!(d > 0.5)) throw new Error("Make the pillar at least 0.5 mm across");
          const spots = f.at?.length ? f.at : [f.face.p];
          let t0: Shape | null = null;
          for (const p of spots) {
            const fl = floorAt(p);
            if (p[2] - fl < 0.3) throw new Error("There's no room under it for a pillar");
            const one = post(p, d, fl, p[2]);
            t0 = t0 ? (t0.fuse(one) as Shape) : one;
          }
          tool = t0!;
        } else {
          // the face's outline (holes filled) pushed down, its sides leaned in at 45°: as deep as it can go before
          // the sides meet, or down to what's below — and a post under the rest of the way
          const outline = K.planarFace(face.clone().outerWire() as any) as Face;
          const fl = floorAt(f.face.p), H = top - fl;
          if (H < 0.3) throw new Error("There's no room under it");
          const bb = bboxOf(outline);
          let t = Math.min(H, (Math.min(bb[1][0] - bb[0][0], bb[1][1] - bb[0][1]) / 2) * 0.92);
          let slope: Shape | null = null;
          for (let k = 0; k < 6 && t > 0.2; k++) { slope = taperDown(outline, t); if (slope) break; t *= 0.7; }
          if (!slope) throw new Error("Couldn't build a slope under that face");
          tool = slope;
          const bottom = top - t;
          if (bottom - fl > 0.3) {
            const c = f.face.p;
            tool = tool.fuse(post([c[0], c[1], bottom], Math.max(2, Math.min(5, E(f.size || "4"))), fl, bottom + 0.3)) as Shape;
          }
        }
        state.set(f.face.body, { ...b, shape: b.shape.fuse(tool) as Shape });
        return state;
      }
      case "paint": {
        if (!f.faces.length && !f.bodies.length) throw new Error("Tap the faces or bodies to paint");
        if (!/^#[0-9a-f]{6}$/i.test(f.color)) throw new Error("Pick a colour");
        for (const id of f.bodies) { const b = this.body(state, id); state.set(id, { ...b, paint: [{ at: null, color: f.color }] }); }
        for (const ref of f.faces) {
          const b = this.body(state, ref.body);
          if (!nearestFace(b.shape, ref.p)) throw new Error("A face you painted isn't there any more");
          state.set(ref.body, { ...b, paint: [...(b.paint ?? []), { at: ref.p, color: f.color }] });
        }
        return state;
      }
      case "scale": {
        const ids = f.bodies.filter((b) => state.has(b));
        if (!ids.length) throw new Error("Pick the bodies to scale");
        const k = N(f.factor || "1");
        if (!(k > 0)) throw new Error("The scale has to be more than 0");
        if (k > 1000 || k < 0.001) throw new Error("That's too big a change of size");
        const shapes = ids.map((id) => state.get(id)!.shape);
        const bb = shapes.map(bboxOf).reduce((a, b) => [[Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1]), Math.min(a[0][2], b[0][2])], [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1]), Math.max(a[1][2], b[1][2])]] as [Vec3, Vec3]);
        const c: Vec3 = f.about === "origin" ? [0, 0, 0] : [(bb[0][0] + bb[1][0]) / 2, (bb[0][1] + bb[1][1]) / 2, bb[0][2]];
        const xf = (s: Shape) => s.clone().scale(k, c) as Shape;
        ids.forEach((id) => { const b = state.get(id)!; state.set(id, { ...b, shape: xf(b.shape), imprints: b.imprints?.map(xf), cosmetic: b.cosmetic?.map(xf), paint: xfPaint(b.paint, xf) }); });
        return state;
      }
      case "orient": {
        const ids = f.bodies.filter((b) => state.has(b));
        if (!ids.length) throw new Error("Pick the bodies to orient");
        const ang = A(f.angle || "0");
        const ax = norm(f.axis);
        const union = (shapes: Shape[]) => shapes.map(bboxOf).reduce((a, b) => [[Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1]), Math.min(a[0][2], b[0][2])], [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1]), Math.max(a[1][2], b[1][2])]] as [Vec3, Vec3]);
        let shapes = ids.map((id) => state.get(id)!.shape.clone() as Shape);
        const bb0 = union(shapes);
        const c: Vec3 = [(bb0[0][0] + bb0[1][0]) / 2, (bb0[0][1] + bb0[1][1]) / 2, (bb0[0][2] + bb0[1][2]) / 2];
        const turn = Math.abs(ang) > 1e-9 && Math.hypot(...ax) > 0.5;
        if (turn) shapes = shapes.map((s) => s.rotate(ang, c, ax) as Shape);
        let t: Vec3 = [0, 0, 0];
        if (f.drop || f.center) {
          const bb = shapes.map(exactBox).reduce((a, b) => [[Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1]), Math.min(a[0][2], b[0][2])], [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1]), Math.max(a[1][2], b[1][2])]] as [Vec3, Vec3]);
          t = [f.center ? -(bb[0][0] + bb[1][0]) / 2 : 0, f.center ? -(bb[0][1] + bb[1][1]) / 2 : 0, f.drop ? -bb[0][2] : 0];
          if (Math.hypot(...t) > 1e-9) shapes = shapes.map((s) => s.translate(t) as Shape);
        }
        // Split Face lines, thread lines and paint turn with the body
        const xf = (x: Shape) => { let y = x.clone() as Shape; if (turn) y = y.rotate(ang, c, ax) as Shape; return Math.hypot(...t) > 1e-9 ? (y.translate(t) as Shape) : y; };
        ids.forEach((id, i) => { const b = state.get(id)!; state.set(id, { ...b, shape: shapes[i], imprints: b.imprints?.map(xf), cosmetic: b.cosmetic?.map(xf), paint: xfPaint(b.paint, xf) }); });
        return state;
      }
      case "knurl": {
        if (!f.face) throw new Error("Pick the round outside of a shaft or knob");
        const b = this.body(state, f.face.body);
        const face = nearestFace(b.shape, f.face.p);
        if (!face || face.geomType !== "CYLINDRE") throw new Error("Pick the round outside of a shaft or knob");
        if (cylinderIsInternal(face)) throw new Error("Knurling goes on the outside of round parts, not in holes");
        const cyl = cylOf(face);
        const loc: Vec3 = cyl.origin;
        const dir: Vec3 = norm(cyl.axis);
        const radius = cyl.radius;
        const zmin = cyl.axialMin, zmax = cyl.axialMax;
        const full = zmax - zmin;
        if (!(full > 0)) throw new Error("Couldn't measure the round face");
        let len = f.full ? full : Math.min(full, E(f.length));
        const off = f.full ? 0 : Math.max(0, E(f.offset || "0"));
        if (off + len > full + 1e-6) len = full - off;
        if (!(len > 0.5)) throw new Error("Knurl length must be more than 0.5 mm");
        const pitch = E(f.pitch), depth = E(f.depth);
        if (!(pitch >= 0.4)) throw new Error("Pitch should be at least 0.4 mm");
        if (!(depth > 0) || depth > pitch) throw new Error("Depth should be more than zero and at most the pitch");
        if (depth > radius * 0.3) throw new Error("That's too deep for this diameter");
        if ((2 * Math.PI * radius) / pitch > 400) throw new Error("Too fine for this diameter — use a bigger pitch");
        const rin = Math.max(radius * 0.4, radius - depth - 0.4);
        const z0 = zmax - off - len;
        const pl: PlaneDef = { origin: add(loc, scale(dir, z0)), normal: dir, xDir: anyPerp(dir) };
        const ko = { r: radius, length: len, pitch, depth, angle: A(f.angle || "30"), pattern: f.pattern };
        const here = around(b.shape, face, pl, len, true), whole = here.whole && !here.under.length;
        if (this.detail === "preview") {
          // quick look: the surface stays as it is, with the knurl's ridges drawn on it (built for real on export)
          const lines = knurlLines(ko, whole ? null : here.on);
          state.set(f.face.body, { ...b, cosmetic: [...(b.cosmetic ?? []), ...(lines ? [placeOnPlane(lines, pl)] : [])] });
          return state;
        }
        let res: Shape;
        if (whole) {
          const ring = placeOnPlane(knurlRing(ko, rin), pl);
          // the band's inner wall uses the ring's own polygon, so the two meet face-to-face and glue quickly
          const band = placeOnPlane(K.circle2(radius + here.clear).cut(knurlInner(ko, rin)).extrude(XY, len) as Shape, pl);
          res = b.shape.cut(band).fuse(ring, { glue: true });
        } else {
          // (a knob with a flat, a rounded corner of a box: the grooves are cut into what's there, as for a thread)
          res = b.shape.cut(placeOnPlane(here.under.reduce((t: Shape, u) => t.cut(sector(u, XY, radius + 2)), knurlCut(ko, radius + here.clear)), pl));
        }
        if (isEmpty(res)) throw new Error("Knurl failed");
        state.set(f.face.body, { ...b, shape: res });
        return state;
      }
      case "gear": {
        const MM = (x: string) => evaluate(x, { ...ctx, units: "mm" }); // module and clearances are always millimetres
        const s0 = gearSolid({ module: MM(f.module), teeth: N(f.teeth), pressure: A(f.pressure || "20"), thickness: E(f.thickness), bore: E(f.bore || "0"), backlash: MM(f.backlash || "0"), helix: A(f.helix || "0"), herringbone: f.herringbone });
        this.localBox.set(f.id, bboxOf(s0));
        return this.applyOp(state, f.id, placeGen(s0, f, E, A), f.op, f.targets);
      }
      case "hinge": {
        const [a, b] = hingeLeaves({ length: E(f.length), width: E(f.width), thickness: E(f.thickness), diameter: E(f.diameter), knuckles: N(f.knuckles), clearance: evaluate(f.clearance, { ...ctx, units: "mm" }), holes: f.holes, holeD: E(f.holeD || "0") });
        const ba = bboxOf(a), bb = bboxOf(b);
        this.localBox.set(f.id, [[0, 1, 2].map((i) => Math.min(ba[0][i], bb[0][i])) as Vec3, [0, 1, 2].map((i) => Math.max(ba[1][i], bb[1][i])) as Vec3]);
        state.set(f.id, { shape: placeGen(a, f, E, A), source: f.id });
        state.set(f.id + ":b", { shape: placeGen(b, f, E, A), source: f.id });
        return state;
      }
      case "snapfit": {
        const s = snapHook({ length: E(f.length), thickness: E(f.thickness), width: E(f.width), overhang: E(f.overhang), insertion: A(f.insertion || "30"), retention: A(f.retention || "90"), rootR: E(f.rootR || "0") });
        this.localBox.set(f.id, bboxOf(s));
        return this.applyOp(state, f.id, placeGen(s, f, E, A), f.op, f.targets);
      }
      case "loft": {
        if (f.sections.length < 2) throw new Error("Pick at least two section sketches");
        const wires: Wire[] = [];
        for (const id of f.sections) {
          const sk = sketches.get(id);
          if (!sk) throw new Error("A section sketch is missing");
          const regs = findRegions(sk);
          const top = regs.filter((r) => !regs.some((o) => o !== r && o.holes.some((hh) => pointInPoly(r.seed, hh.poly))));
          if (top.length !== 1) throw new Error(`"${sk.name}" needs exactly one closed shape (it has ${top.length})`);
          wires.push(loopDrawing(top[0].outer).wire(frame(sk.plane)));
        }
        const solid = K.loft(wires, { ruled: !!f.ruled });
        if (isEmpty(solid)) throw new Error("Loft failed — check the section order");
        return this.applyOp(state, f.id, solid, f.op, f.targets);
      }
      // (a part from a newer DadCAD than this one: said on the step, with everything else built as usual)
      default: throw new Error("This step comes from a newer DadCAD than this one: update to use it");
    }
  }

  private async importFeature(f: Extract<Feature, { type: "import" }>, state: State): Promise<State> {
    const known = imported.get(f.data);
    let shape: Shape;
    if (known && known.kernel === K.name) shape = known.shape.clone();
    else {
      const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      if (f.format === "stl") { const m = await stlSolid(bin); shape = m.shape; if (m.note) meshNotes.set(f.data, m.note); }
      else shape = f.format === "step" ? await K.importStep(bin, f.tol ? { tol: f.tol } : undefined) : await K.readBrep(bin);
      if (isEmpty(shape)) throw new Error("File contained no solid geometry");
      rememberImport(f.data, shape);
    }
    const body: BodyState = { shape, source: f.id };
    state.set(f.id, body);
    // a file from another program is taken at its word, face by face: does what comes of it close? (Looked at in the
    // triangles the view needs anyway. A mesh import's own solid has been through closer checks than this.)
    if (this.meshes && !f.tol && f.format !== "stl") {
      let open = looseImports.get(f.data);
      if (open === undefined) {
        open = false;
        try {
          const closes = (s: Shape) => { const m = meshCache.get(s) ?? meshBody(f.id, { ...body, shape: s }); meshCache.set(s, m); return watertight(m.vertices, m.triangles); }, all = shape.solids();
          open = all.length > 1 ? !all.every(closes) : all.length === 1 && !closes(shape);
        } catch { /* nothing to say, then */ }
        looseImports.set(f.data, open);
      }
      if (open) throw new Warning("Some faces in this file don't quite meet, so it may have gaps. Try saving it again from the program it came from", state);
    }
    const note = meshNotes.get(f.data); if (note) throw new Warning(note, state);
    return state;
  }

  // ------------------------------------------------------------ queries
  getBody(id: string): BodyState | undefined { return this.state.get(id); }

  faceInfo(bodyId: string, index: number) {
    const b = this.state.get(bodyId); if (!b) return null;
    const f = b.shape.faces[index]; if (!f) return null;
    const type = f.geomType;
    const center = f.center;
    let normal: Vec3 | null = null, origin: Vec3 | null = null, radius: number | null = null, axis: Vec3 | null = null;
    let xDir: Vec3 | null = null;
    let internal: boolean | null = null;
    try {
      if (type === "PLANE") {
        const pl = f.surface() as Extract<Surface, { type: "PLANE" }>;
        normal = faceNormal(f, center);
        origin = center;
        xDir = pl.xDir;
      } else if (type === "CYLINDRE") {
        const c = cylOf(f);
        radius = c.radius;
        internal = c.internal;
        axis = c.axis;
        origin = c.origin;
        normal = faceNormal(f);
      } else {
        normal = faceNormal(f);
      }
    } catch { /* best effort */ }
    let area = 0; try { area = f.area(); } catch { /* */ }
    return { type, center, normal, origin, radius, axis, xDir, area, internal };
  }

  edgeInfo(bodyId: string, index: number) {
    const b = this.state.get(bodyId); if (!b) return null;
    const e = b.shape.edges[index]; if (!e) return null;
    const mid = e.pointAt(0.5);
    const start = e.startPoint, end = e.endPoint;
    let radius: number | null = null, center: Vec3 | null = null;
    if (e.geomType === "CIRCLE") {
      try { const c = e.circle(); if (c) { radius = c.radius; center = c.center; } } catch { /* */ }
    }
    // a curve the kernel cut in two (at a ball's pole) is one edge to the eye: measure all of it
    const join = meshCache.get(b.shape)?.edgeJoin;
    let length = e.length;
    if (join && index < join.length) { length = 0; join.forEach((r, i) => { if (r === join[index]) length += b.shape.edges[i].length; }); }
    return { type: e.geomType, mid, start, end, length, radius, center };
  }

  /** model edges (or a face's whole outline) flattened onto a sketch plane, as sketch-ready primitives */
  /**
   * Project model edges / faces onto a sketch plane. Each item is located by its index and checked against the
   * point that was tapped, so a stale index (the view showing a different model state) can't pick the wrong
   * edge — and geometry that doesn't exist yet at this point in the timeline is refused.
   */
  project(items: { body: string; kind: "edge" | "face"; index: number; point?: Vec3 }[], pl: PlaneDef): { prims: ProjPrim[]; src: ProjLink["src"] | null } {
    const out: ProjPrim[] = [];
    let src: ProjLink["src"] | null = null;
    for (const it of items) {
      const b = this.state.get(it.body);
      if (!b) throw new Error("That part is made after this sketch — only what exists before the sketch can be projected");
      const loc = it.point ? locateSub(b.shape, it.kind, it.index, it.point) : (it.kind === "face" ? b.shape.faces[it.index] : b.shape.edges[it.index]);
      if (!loc) throw new Error("That edge is made after this sketch — only what exists before the sketch can be projected (it would depend on the sketch itself)");
      const edges = it.kind === "face" ? (loc as Face).edges : [loc as Edge];
      out.push(...projectEdges(edges, pl));
      if (!src) src = subSource(it.body, it.kind, loc);
    }
    return { prims: out, src };
  }

  properties(ids: string[], density: number) {
    let vol = 0, area = 0; const com: Vec3 = [0, 0, 0];
    let bb: [Vec3, Vec3] | null = null;
    for (const id of ids) {
      const b = this.state.get(id); if (!b) continue;
      // (a broken body is left out rather than spoiling the sums for the rest)
      let w: ReturnType<typeof weigh>;
      try { w = weigh(b.shape); } catch { continue; }
      if (!Number.isFinite(w.volume) || !w.center.every(Number.isFinite)) continue;
      vol += w.volume; for (let i = 0; i < 3; i++) com[i] += w.center[i] * w.volume;
      if (Number.isFinite(w.area)) area += w.area;
      const bx = bboxOf(b.shape);
      bb = bb ? [[Math.min(bb[0][0], bx[0][0]), Math.min(bb[0][1], bx[0][1]), Math.min(bb[0][2], bx[0][2])], [Math.max(bb[1][0], bx[1][0]), Math.max(bb[1][1], bx[1][1]), Math.max(bb[1][2], bx[1][2])]] : bx;
    }
    if (vol) for (let i = 0; i < 3; i++) com[i] /= vol;
    return { volume: vol, area, centerOfMass: com, bbox: bb, mass: (vol / 1000) * density };
  }

  /** the shortest distance between two things, and the point on each where it is (when the kernel can say) */
  measure(a: MeasureRef, b: MeasureRef | null): { distance: number; pa?: Vec3; pb?: Vec3 } | null {
    const sa = this.refShape(a); if (!sa) return null;
    if (!b) return null;
    const sb = this.refShape(b); if (!sb) return null;
    const ok = (p: unknown): p is Vec3 => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
    try { const c = K.closest(sa, sb); if (c && Number.isFinite(c.d) && ok(c.p1) && ok(c.p2)) return { distance: c.d, pa: c.p1, pb: c.p2 }; } catch { /* the plain distance, then */ }
    let d: number; try { d = K.distance(sa, sb); } catch { return null; }
    return Number.isFinite(d) ? { distance: d } : null;
  }
  private refShape(r: MeasureRef): Topo | null {
    if (r.kind === "point") return Array.isArray(r.p) && r.p.every(Number.isFinite) ? K.vertex(r.p) : null;
    const b = this.state.get(r.body); if (!b) return null;
    if (r.kind === "face") return b.shape.faces[r.index] ?? null;
    if (r.kind === "edge") return b.shape.edges[r.index] ?? null;
    return b.shape;
  }

  interference(ids: string[]) {
    const out: { a: string; b: string; volume: number }[] = [];
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const A = this.state.get(ids[i]), B = this.state.get(ids[j]);
      if (!A || !B || !bboxOverlap(bboxOf(A.shape), bboxOf(B.shape))) continue;
      try {
        const x = A.shape.intersect(B.shape) as Shape;
        if (!isEmpty(x)) { const v = weigh(x).volume; if (v > 1e-6) out.push({ a: ids[i], b: ids[j], volume: v }); }
      } catch { /* */ }
    }
    return out;
  }

  /**
   * A flat face's outline (outer edge and holes) as 2D primitives in the face's own frame — for a DXF or SVG of it.
   * Lines and circles stay exact; other curves are followed closely with short straight pieces.
   */
  faceOutline(bodyId: string, index: number): VPrim[] | null {
    const b = this.state.get(bodyId); if (!b) return null;
    const f = b.shape.faces[index]; if (!f || f.geomType !== "PLANE") return null;
    const info = this.faceInfo(bodyId, index); if (!info?.normal) return null;
    const n = norm(info.normal), x = norm(info.xDir ?? anyPerp(n)), y = cross(n, x), o = info.center;
    const loc = (p: Vec3): [number, number] => { const d = sub(p, o); return [dot(d, x), dot(d, y)]; };
    const out: VPrim[] = [];
    for (const e of f.edges) {
      const s = e.startPoint, en = e.endPoint;
      if (e.geomType === "LINE") { out.push({ k: "line", a: loc(s), b: loc(en) }); continue; }
      if (e.geomType === "CIRCLE") {
        try {
          const c = e.circle()!, r = c.radius;
          const cc = loc(c.center);
          if (Math.hypot(s[0] - en[0], s[1] - en[1], s[2] - en[2]) < 1e-7) out.push({ k: "circle", c: cc, r });
          else out.push(arcThrough(cc, r, loc(s), loc(e.pointAt(0.5)), loc(en)));
          continue;
        } catch { /* sample it below */ }
      }
      const k = Math.max(8, Math.min(200, Math.ceil(e.length / 0.5)));
      out.push({ k: "poly", pts: Array.from({ length: k + 1 }, (_, i) => loc(e.pointAt(i / k))) });
    }
    return out;
  }

  /**
   * Is each body a closed, valid solid — something a slicer can tell the inside of? `open`: its surface has gaps
   * (free edges, or no solid at all); `invalid`: the kernel finds it faulty (self-crossing faces and the like).
   */
  /** `touching`: where a body has no thickness at all, only joined along a line (a hole that just reaches a wall's far side) */
  solidCheck(ids: string[]): { id: string; open: boolean; invalid: boolean; touching: Vec3[] }[] {
    const out: { id: string; open: boolean; invalid: boolean; touching: Vec3[] }[] = [];
    for (const id of ids) {
      const b = this.state.get(id); if (!b) continue;
      let open = false, invalid = false;
      try {
        if (!b.shape.solids().length && b.shape.kind !== "solid") open = true;
        // free edges: an edge used by only one face means a hole in the surface
        if (b.shape.hasOpenShell()) open = true;
      } catch { /* */ }
      try { invalid = !b.shape.isValid(); } catch { /* */ }
      let touching: Vec3[] = []; try { touching = (b.shape.touching?.() ?? []).map((e) => e.pointAt(0.5)); } catch { /* */ }
      out.push({ id, open, invalid, touching });
    }
    return out;
  }

  /**
   * Print-in-place check: every pair of bodies closer than `gap` somewhere (they'd fuse when printed). For each such
   * pair, the closest distance, where it is, and which faces on each side are within the gap — so the view can
   * show exactly what to open up. Bodies that already overlap are reported as overlapping (distance 0).
   */
  clearance(ids: string[], gap: number) {
    const out: { a: string; b: string; distance: number; overlap: boolean; pa: Vec3; pb: Vec3; facesA: number[]; facesB: number[] }[] = [];
    const dist = (s1: Topo, s2: Topo) => K.closest(s1, s2);
    const grow = (bb: [Vec3, Vec3], g: number): [Vec3, Vec3] => [bb[0].map((v) => v - g) as Vec3, bb[1].map((v) => v + g) as Vec3];
    // the faces of one body that come within the gap of the other body
    // (faces that don't face the other body are dropped when one that does exists)
    // does the face look towards the other body at its closest point (its normal along the gap)? A face that only
    // comes close along its rim — the flat top round a bore — doesn't; the bore wall does, and that's what to fix
    const facing = (f: Face, p1: Vec3, p2: Vec3, to: Topo) => {
      const d = [p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]], l = Math.hypot(d[0], d[1], d[2]);
      try {
        const n = norm(f.normalAt(p1));
        if (l >= 1e-7) return Math.abs(n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / l > 0.5;
        // touching: there's no gap to look along. It faces the other body if a face of that body lies against it
        // there, looking back at it — two boxes side by side touch on one face each, though four more meet them
        // along their rims
        const v = K.vertex(p1);
        try {
          for (const g of (to as any).faces as Face[]) {
            if (!bboxOverlap(grow(bboxOf(g), 1e-4), [p1, p1])) continue;
            const r = dist(v, g); if (!r || r.d > 1e-5) continue;
            const m = norm(g.normalAt(p1));
            if (n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < -0.5) return true;
          }
        } finally { v.delete(); }
        return false;
      } catch { return true; }
    };
    const near = (from: Topo, to: Topo, toBox: [Vec3, Vec3]) => {
      const hits: { i: number; mid: boolean }[] = [];
      (from as any).faces.forEach((f: Face, i: number) => {
        if (!bboxOverlap(grow(bboxOf(f), gap), toBox)) return;
        const r = dist(f, to); if (r && r.d < gap - 1e-6) hits.push({ i, mid: facing(f, r.p1, r.p2, to) });
      });
      const mid = hits.filter((x) => x.mid);
      return (mid.length ? mid : hits).map((x) => x.i);
    };
    {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const A = this.state.get(ids[i]), B = this.state.get(ids[j]);
        if (!A || !B) continue;
        const ba = bboxOf(A.shape), bb = bboxOf(B.shape);
        if (!bboxOverlap(grow(ba, gap), bb)) continue;
        const r = dist(A.shape, B.shape); if (!r || r.d >= gap - 1e-6) continue;
        let overlap = false;
        if (r.d < 1e-6 && bboxOverlap(ba, bb)) {
          try { const x = A.shape.intersect(B.shape) as Shape; overlap = !isEmpty(x) && x.volume() > 1e-6; } catch { /* */ }
        }
        out.push({ a: ids[i], b: ids[j], distance: overlap ? 0 : r.d, overlap, pa: r.p1 as Vec3, pb: r.p2 as Vec3, facesA: near(A.shape, B.shape, bb), facesB: near(B.shape, A.shape, ba) });
      }
    }
    return out.sort((x, y) => x.distance - y.distance);
  }

  /**
   * What would need support when printed as it stands (Z up, on the lowest point of what's shown), with a fix for
   * each where there's a good one: sideways holes → a teardrop roof; a ledge sticking out from a wall → filled
   * underneath at 45° (a chamfer on the inside corner); the bottom outline → a small chamfer against the first
   * layer's flare (elephant's foot). Bridges short enough to print across are left alone. Curved undersides
   * have no local fix — turning the part is the answer, so they point to the orientation tools.
   */
  printIssues(ids: string[], maxAngle: number, bridge = 10): PrintIssue[] {
    const out: PrintIssue[] = [];
    // (a broken body is skipped: one bad body shouldn't stop the check for the rest)
    const sound = (b: BodyState) => { try { return b.shape.volume() > 0 && bboxOf(b.shape).flat().every(Number.isFinite); } catch { return false; } };
    const bodies = ids.map((id) => [id, this.state.get(id)] as const).filter((x) => !!x[1] && sound(x[1])) as [string, BodyState][];
    if (!bodies.length) return out;
    const bed = Math.min(...bodies.map(([, b]) => bboxOf(b.shape)[0][2]));
    const sinMax = Math.sin((maxAngle * Math.PI) / 180);
    const dist = (a: Topo, b: Topo) => K.closest(a, b)?.d ?? Infinity;
    const area = (f: Face) => { try { return f.area(); } catch { return 0; } };
    {
      for (const [id, b] of bodies) {
        const faces = b.shape.faces;
        // which faces meet along each edge
        const around = new Map<number, { e: Edge; faces: number[] }[]>();
        const rec = (e: Edge) => { const h = e.hashCode, l = around.get(h) ?? []; let r = l.find((x) => x.e.isSame(e)); if (!r) { r = { e, faces: [] }; l.push(r); around.set(h, l); } return r; };
        faces.forEach((f, i) => { for (const e of f.edges) { const r = rec(e); if (!r.faces.includes(i)) r.faces.push(i); } });
        const other = (e: Edge, i: number) => rec(e).faces.find((j) => j !== i);
        let foot: { i: number; a: number } | null = null;
        const curved: number[] = [], rounded: number[] = [];
        let curvedArea = 0, roundedArea = 0;
        faces.forEach((f, i) => {
          const bb = bboxOf(f), above = bb[0][2] - bed > 0.05, t = f.geomType;
          const c = f.center;
          if (t === "PLANE") {
            const n = faceNormal(f, c);
            if (n[2] < -0.985 && !above) { const a = area(f); if (!foot || a > foot.a) foot = { i, a }; return; }
            if (!(-n[2] > sinMax + 1e-6) || !above) return;
            const a = area(f); if (a < 1) return;
            // a strip this narrow prints fine (printers reach out half a millimetre or so on their own): narrow across
            // its box, or a thin ring or sliver (twice its area over its outline is about its width)
            if (Math.abs(n[2]) > 0.9 && Math.min(bb[1][0] - bb[0][0], bb[1][1] - bb[0][1]) < 0.6) return;
            const perim = f.edges.reduce((t, e) => { try { return t + e.length; } catch { return t; } }, 0);
            if (perim > 0 && (2 * a) / perim < 0.6) return;
            // the walls it hangs from: steep faces meeting it along an inside corner (the wall's outward side faces
            // across the overhang — round stems and odd outlines included)
            const walls: Edge[] = [];
            for (const e of f.edges) {
              const j = other(e, i); if (j == null) continue;
              const m = e.pointAt(0.5);
              let ng: Vec3; try { ng = faceNormal(faces[j], m); } catch { continue; }
              if (Math.abs(ng[2]) >= 0.6) continue;
              const into = intoFace(f, e, n, m, dist);
              if (into ? dot(ng, into) > 0.2 : dot(ng, sub(c, m)) > 1e-6) walls.push(e);
            }
            // walls on opposite sides of its outline: a bridge, which prints across if it isn't too long
            let span = Infinity, pair: [Edge, Edge] | null = null;
            const ow = (() => { try { return f.outerWire(); } catch { return null; } })();
            const inOuter = (e: Edge) => !!ow && ow.edges.some((x) => x.isSame(e));
            try {
              const outer = walls.filter((e) => inOuter(e) && e.geomType === "LINE");
              for (let x = 0; x < outer.length; x++) for (let y = x + 1; y < outer.length; y++) {
                const d1 = norm(sub(outer[x].endPoint, outer[x].startPoint)), d2 = norm(sub(outer[y].endPoint, outer[y].startPoint));
                if (Math.abs(dot(d1, d2)) < 0.97) continue;
                const d = dist(outer[x], outer[y]); if (d > 0.5 && d < span) { span = d; pair = [outer[x], outer[y]]; }
              }
            } catch { /* */ }
            // the middle of the face, if it's on the face (an L-shaped face's centre isn't)
            const on = (p: Vec3) => { const v = K.vertex(p); try { return dist(v, f) < 0.02; } finally { v.delete(); } };
            const onFace = on(c);
            // a point that is on it: the middle, else somewhere across it
            const spot = (): Vec3 | null => {
              if (onFace) return c;
              // a grid across its parameter box, outer rows too (a ring's material can be all near its rim)
              const ts = [0.5, 0.3, 0.7, 0.15, 0.85, 0.04, 0.96];
              for (const u of ts) for (const v of ts) {
                try { const p = f.pointOnSurface(u, v); if (on(p)) return p; } catch { /* */ }
              }
              return null;
            };
            if (span < Infinity && pair) {
              // across the gap: where each wall is, and what already stands in between (pillars, ribs: inner walls)
              const p0 = pair[0].pointAt(0.5), dl = norm(sub(pair[0].endPoint, pair[0].startPoint));
              const q = pair[1].pointAt(0.5), w = sub(q, p0);
              const ax = norm(sub(w, scale(dl, dot(w, dl))));
              const at = (p: Vec3) => dot(p, ax);
              const w1 = Math.min(at(p0), at(q)), w2 = Math.max(at(p0), at(q));
              const held: [number, number][] = [];
              for (const e of walls) {
                if (inOuter(e)) continue;
                const pts = [0, 0.25, 0.5, 0.75, 1].map((t) => at(e.pointAt(t)));
                held.push([Math.min(...pts), Math.max(...pts)]);
              }
              held.sort((a, b) => a[0] - b[0]);
              const gaps: [number, number][] = [];
              let from = w1;
              for (const [lo, hi] of held) { if (hi <= from) continue; if (lo > from) gaps.push([from, Math.min(lo, w2)]); from = Math.max(from, hi); if (from >= w2) break; }
              if (from < w2) gaps.push([from, w2]);
              const long = gaps.filter(([lo, hi]) => hi - lo > bridge);
              if (!long.length) return;
              span = Math.max(...long.map(([lo, hi]) => hi - lo));
              // pillars: enough in each long gap that what's left between them is short enough to bridge
              const d = Math.max(3, Math.min(6, Math.round(span * 0.12 * 2) / 2));
              const posts: Vec3[] = [];
              for (const [lo, hi] of long) {
                const g = hi - lo, k = Math.max(1, Math.ceil((g - bridge) / (bridge + d)));
                for (let m = 1; m <= k; m++) { const t = lo + (g * m) / (k + 1); posts.push(add(c, scale(ax, t - at(c)))); }
              }
              const ok = posts.length && posts.every(on);
              out.push({ kind: "bridge", body: id, faces: [i], point: c, size: span, area: a, fix: ok ? { kind: "pillar", face: { body: id, p: posts[0], n }, size: d, at: posts } : undefined });
              return;
            }
            if (!walls.length) { out.push({ kind: "ceiling", body: id, faces: [i], point: c, size: Math.sqrt(a), area: a, fix: ((p) => (p ? { kind: "slope" as const, face: { body: id, p, n } } : { kind: "orient" as const }))(spot()) }); return; }
            // a ledge: how far it reaches out from its walls (the farthest corner from the nearest wall)
            let reach = 0;
            for (const e of f.edges) for (const p of [e.startPoint, e.endPoint]) {
              const v = K.vertex(p);
              try { reach = Math.max(reach, Math.min(...walls.map((w) => dist(v, w)))); } finally { v.delete(); }
            }
            // and no further than the nearest of its far edges (the ones not touching a wall): a square cap on a round
            // stem reaches furthest at its corners, but a fill can only go as far as its sides
            for (const e of f.edges) {
              if (walls.some((w) => w.isSame(e))) continue;
              const dw = Math.min(...walls.map((w) => dist(e, w)));
              if (dw > 0.05) reach = Math.min(reach, dw);
            }
            if (reach <= 0.6) return; // a lip this small prints fine
            // (a hair short of the edge: a chamfer the whole width of the face would swallow it and fail)
            const L = Math.max(0.5, Math.floor((reach - 0.1) * 10) / 10);
            out.push({ kind: "ledge", body: id, faces: [i], point: c, size: L, area: a,
              fix: { kind: "fill", edges: walls.map((e) => ({ body: id, p: e.pointAt(0.5) })), distance: L } });
            return;
          }
          if (t === "CYLINDRE") {
            const cyl = cylOf(f);
            const a: Vec3 = norm(cyl.axis), r = cyl.radius;
            if (Math.abs(a[2]) > 0.26) return; // upright, or near enough
            const loc: Vec3 = cyl.origin;
            const vMin = cyl.axialMin, vMax = cyl.axialMax;
            const mid = add(loc, scale(a, (vMin + vMax) / 2));
            if (cylinderIsInternal(f)) {
              // a sideways hole whose top is still round (not given a roof yet)
              if (r < 1 || bb[1][2] < mid[2] + 0.9 * r) return;
              const up = norm(sub([0, 0, 1], scale(a, a[2])));
              out.push({ kind: "hole", body: id, faces: [i], point: add(mid, scale(up, r)), size: 2 * r, area: area(f) / 2,
                fix: { kind: "teardrop", face: { body: id, p: add(mid, scale(up, r)) } } });
              return;
            }
            // round outside, lying on its side: only the part of it that faces down overhangs (a round along a top
            // edge faces up and sideways, and is fine)
            let down = 0;
            try {
              for (let k = 0; k <= 8; k++) if (-faceNormal(f, f.pointOnSurface(k / 8, 0.5))[2] > sinMax + 1e-6) down++;
            } catch { down = 1; }
            if (!down) return;
            const share = Math.max(0.15, down / 9);
            // along the bottom (a fillet on an edge on the bed, a rod lying down): its lower half flares out from the bed
            if (bb[0][2] - bed < r + 0.05 && r <= 6) { rounded.push(i); roundedArea += area(f) * share; }
            else { curved.push(i); curvedArea += area(f) * share; }
            return;
          }
          // anything else curved (a ball, a cone, a dome, a swept face): the share of it that faces down past the
          // limit, looked at across the face — its middle alone says nothing of a ball, whose underside overhangs
          // whether it floats or sits on the bed (Print Check counts that; until v0.26.1 this didn't)
          if (bb[1][2] - bed <= 0.05) return;
          let down = 0, seen = 0;
          const ts = [0.1, 0.3, 0.5, 0.7, 0.9];
          for (const u of ts) for (const v of ts) {
            try { const q = f.pointOnSurface(u, v); if (!q.every(Number.isFinite)) continue; const n = faceNormal(f, q); seen++; if (-n[2] > sinMax + 1e-6) down++; } catch { /* */ }
          }
          if (!seen) { try { if (above && -faceNormal(f, c)[2] > sinMax + 1e-6) { curved.push(i); curvedArea += area(f); } } catch { /* */ } return; }
          // (one sample in twenty-five is a sliver at the limit: a cone at 45° on a printer that manages 45°)
          if (down >= 2) { curved.push(i); curvedArea += area(f) * (down / seen); }
        });
        if (rounded.length) out.push({ kind: "roundEdge", body: id, faces: rounded, point: faces[rounded[0]].center, size: 0, area: roundedArea, fix: { kind: "chamferRounds" } });
        if (curved.length) out.push({ kind: "curved", body: id, faces: curved, point: faces[curved[0]].center, size: 0, area: curvedArea, fix: { kind: "orient" } });
        const ft = foot as { i: number; a: number } | null;
        if (ft && ft.a > 20) {
          // already bevelled along the bottom? (the faces round it lean outwards-down)
          const bf = faces[ft.i];
          const bevelled = bf.edges.every((e) => { const j = other(e, ft.i); if (j == null) return false; try { const n = faceNormal(faces[j], e.pointAt(0.5)); return n[2] < -0.3 && n[2] > -0.95; } catch { return false; } });
          if (!bevelled) {
            const c = bf.center;
            out.push({ kind: "foot", body: id, faces: [ft.i], point: c, size: 0.4, area: ft.a, fix: { kind: "foot", face: { body: id, p: c, n: [0, 0, -1] }, distance: 0.4 } });
          }
        }
      }
    }
    return out;
  }

  /**
   * `holeComp`: widen every round hole by this much (on the diameter, mm) — printers print holes small, so the
   * exported mesh is compensated while the design keeps its true sizes
   */
  exportMesh(ids: string[], quality: "draft" | "normal" | "fine", holeComp = 0) {
    return ids.filter((id) => this.state.has(id)).map((id) => {
      const b = this.state.get(id)!;
      // (a file with a fold or a hole in it isn't given out as if nothing was the matter)
      const painted = (m: BodyMesh): BodyMesh => { if (m.wrong) throw new Error("One face of this body won't turn into triangles properly, so the file would come out wrong. Try another quality, or save it as STEP."); return b.paint?.length ? { ...m, faceColors: paintFaces(m, b.paint) } : m; };
      if (!(holeComp > 0)) return painted(meshBody(id, b, quality, false));
      const w = widenHoles(b.shape, holeComp);
      return { ...painted(meshBody(id, { ...b, shape: w.shape }, quality, false)), widened: w.count };
    });
  }

  exportSTEP(items: { id: string; name: string; color?: string }[]): Blob {
    const shapes = items.filter((i) => this.state.has(i.id)).map((i) => ({ shape: this.state.get(i.id)!.shape, name: i.name, color: i.color }));
    if (!shapes.length) throw new Error("Nothing to export");
    return K.exportStep(shapes);
  }
}

/** something that would need support when printed, and how to fix it (see Engine.printIssues) */
export interface PrintIssue {
  kind: "hole" | "ledge" | "bridge" | "ceiling" | "curved" | "roundEdge" | "foot";
  body: string;
  faces: number[];
  point: Vec3;
  /** hole Ø, how far a ledge reaches, a bridge's span; the chamfer for a foot */
  size: number;
  area: number;
  fix?: { kind: "teardrop"; face: FaceRef } | { kind: "fill"; edges: EdgeRef[]; distance: number } | { kind: "foot"; face: FaceRef; distance: number } | { kind: "orient" }
    | { kind: "pillar"; face: FaceRef; size: number; at: Vec3[] } | { kind: "slope"; face: FaceRef }
    /** rounds that come from fillet steps: chamfer the ones facing down instead */
    | { kind: "chamferRounds" };
}

export type MeasureRef =
  | { kind: "point"; p: Vec3 }
  | { kind: "face" | "edge"; body: string; index: number }
  | { kind: "body"; body: string };

export class Warning extends Error {
  constructor(msg: string, public state: State) { super(msg); }
}
/** a round or bevel that can't be made: what to say about it (the biggest that would fit takes a dozen tries) is worked out only once nothing else has helped */
class TooBig extends Error { constructor(readonly say: () => string) { super("Too big for that edge"); } }
/** a step with nothing left to do */
class Idle extends Warning {}
/** a round or bevel made a hair smaller than asked */
class Shy extends Warning {}

/** Axis-aligned plane whose normal points along +X/+Y/+Z, shifted by offset along it. */
/** one boolean between a body and many tool solids (OCC handles the tool list in a single pass) */
/** the shapes as one compound, leaving them usable */
const compoundOf = (shapes: Shape[]): Shape => K.compound(shapes);
/**
 * Cut several (possibly overlapping) tools out of a shape in one boolean, tidied like replicad's own cut. If that
 * fails, falls back to fusing the tools one by one and cutting once — slower, but what it always did.
 */
/**
 * Where to put connectors across a cut: the cut's outline (a thin slab through the plane, traced as 2D segments in
 * the plane's x / y), then points inside it with at least `need` to the outline, spread as far apart as they'll go.
 */
interface JoinOpts { kind: string; size: number; depth: number; clear: number; count: number; screw: string }
/** cut a body by a plane into the piece on its normal's side (pos) and the other (neg) */
function splitByPlane(shape: Shape, po: Vec3, normal: Vec3, xDir: Vec3): { pos: Shape | null; neg: Shape | null } {
  const res = shape.split({ origin: po, xDir, normal });
  let pos = res.pos, neg = res.neg;
  if (!isEmpty(res.on) || isEmpty(pos) || isEmpty(neg)) {
    // the kernel may sort the pieces by the middle of their bounding box, which can land on the wrong side of
    // (or right on) a slanted plane: sort them by their centre of mass instead — a piece lies wholly on
    // one side of the cut, so its centre of mass does too
    const pieces: Shape[] = [];
    for (const r of [res.pos, res.neg, res.on]) if (r && !isEmpty(r)) { const s = r.solids(); pieces.push(...(s.length ? s : [r])); }
    const P: Shape[] = [], Nn: Shape[] = [];
    for (const pc of pieces) {
      let c: Vec3; try { c = pc.centerOfMass(); } catch { c = mid3(bboxOf(pc)); }
      (dot(sub(c, po), normal) > 0 ? P : Nn).push(pc);
    }
    const one = (l: Shape[]) => (!l.length ? null : l.length === 1 ? l[0] : K.compound(l));
    pos = one(P); neg = one(Nn);
  }
  return { pos, neg };
}

/**
 * What holds two pieces of a split together, placed where the cut has room for it:
 * - pegs on one piece into holes in the other; dowels: holes in both for separate pins
 * - keys: butterfly (dovetail) keys printed separately, pressed into matching recesses across the seam on an outside
 *   face that crosses the cut (the bottom where there is one, so they don't show)
 * - screws: a clearance hole with a counterbore for the head through one piece, a heat-set insert in the other — and,
 *   where the cut crosses a hollow, a boss standing up from the floor (and down from the ceiling) to put them in
 */
function joinAcross(whole: Shape, pos: Shape, neg: Shape, po: Vec3, n: Vec3, x0: Vec3, o: JoinOpts): { pos: Shape; neg: Shape; keys: Shape[]; warn: string } {
  const keys: Shape[] = [];
  let warn = "";
  n = norm(n);
  const x = norm(sub(x0, scale(n, dot(x0, n)))), y = norm(cross(n, x));
  const at = (s: [number, number]) => add(add(po, scale(x, s[0])), scale(y, s[1]));
  if (o.kind === "pegs" || o.kind === "dowels") {
    const dia = o.size, dep = o.depth;
    const spots = connectorSpots(whole, po, n, x, dia / 2 + Math.max(1.2, dia * 0.3), o.count);
    if (!spots.length) return { pos, neg, keys, warn: "There's no room for connectors on this cut (they need a little wall round them) — try a smaller size" };
    if (spots.length < o.count) warn = `Room for ${spots.length} connector${spots.length === 1 ? "" : "s"} on this cut, not ${o.count}`;
    const holeR = dia / 2 + o.clear / 2;
    // holes into the positive piece (along the normal); and into the negative one too for dowels
    pos = cutTogether(pos, spots.map((s) => K.cylinder(holeR, dep + 0.01, add(at(s), scale(n, -0.01)), n) as Shape));
    if (o.kind === "dowels") neg = cutTogether(neg, spots.map((s) => K.cylinder(holeR, dep + 0.01, add(at(s), scale(n, 0.01)), scale(n, -1)) as Shape));
    else {
      // pegs on the negative piece, a little shorter than their holes so the cut faces close up
      let s0 = neg;
      for (const s of spots) s0 = s0.fuse(K.cylinder(dia / 2, Math.max(0.5, dep - 0.4) + 0.01, add(at(s), scale(n, -0.01)), n) as Shape) as Shape;
      neg = s0;
    }
    return { pos, neg, keys, warn };
  }
  if (o.kind === "keys") {
    // the outside face to inlay them in: flat, standing across the cut — the bottom by preference, else the biggest
    const cand = whole.faces.filter((fc) => {
      if (fc.geomType !== "PLANE") return false;
      let fn: Vec3; try { fn = faceNormal(fc); } catch { return false; }
      if (Math.abs(dot(fn, n)) > 0.02) return false;
      const bb = bboxOf(fc); let lo = Infinity, hi = -Infinity;
      for (const cx of [bb[0][0], bb[1][0]]) for (const cy of [bb[0][1], bb[1][1]]) for (const cz of [bb[0][2], bb[1][2]]) { const d = dot(sub([cx, cy, cz], po), n); lo = Math.min(lo, d); hi = Math.max(hi, d); }
      return lo < -o.size / 2 && hi > o.size / 2;
    });
    if (!cand.length) return { pos, neg, keys, warn: "No flat outside face crosses the cut where the keys could go — try pegs or dowels" };
    const area = (fc: Face) => { try { return fc.area(); } catch { return 0; } };
    const face = cand.reduce((a, b) => { const na = -faceNormal(a)[2], nb = -faceNormal(b)[2]; return nb > na + 0.1 || (Math.abs(nb - na) <= 0.1 && area(b) > area(a)) ? b : a; });
    const fn = faceNormal(face), v = norm(cross(fn, n));
    // the seam on that face: how far it runs (where the face crosses the cut)
    const c = face.center, c0 = sub(c, scale(n, dot(sub(c, po), n)));
    let vlo = Infinity, vhi = -Infinity;
    try {
      const L = diag(bboxOf(whole)) * 2 + 10;
      const sheet = placeOnPlane(K.box(L, L, 0.02).translate([0, 0, -0.01]) as Shape, { origin: po, xDir: x, normal: n });
      const strip = sectionOf(face, sheet) as any;
      for (const e of strip?.edges ?? []) for (let i = 0; i <= 8; i++) { const p = e.pointAt(i / 8); const t = dot(sub(p, c0), v); vlo = Math.min(vlo, t); vhi = Math.max(vhi, t); }
    } catch { /* */ }
    if (!(vhi > vlo)) return { pos, neg, keys, warn: "Couldn't find where the cut crosses the outside — try pegs or dowels" };
    const Lk = o.size, We = Lk * 0.5, Ww = Lk * 0.25, dep = o.depth, clr = o.clear;
    const room = vhi - vlo - We - 4;
    if (room < 0) return { pos, neg, keys, warn: "The seam is too short for keys this size — try a smaller key" };
    const k = Math.max(1, Math.min(o.count, Math.floor(room / (We + 4)) + 1));
    if (k < o.count) warn = `Room for ${k} key${k === 1 ? "" : "s"} on this seam, not ${o.count}`;
    const bow = (l: number, we: number, ww: number) => K.pen([-l / 2, -we / 2]).lineTo([0, -ww / 2]).lineTo([l / 2, -we / 2]).lineTo([l / 2, we / 2]).lineTo([0, ww / 2]).lineTo([-l / 2, we / 2]).close();
    const recesses: Shape[] = [];
    for (let i = 0; i < k; i++) {
      const t = k === 1 ? (vlo + vhi) / 2 : vlo + We / 2 + 2 + (room * i) / (k - 1);
      const pl = { origin: add(c0, scale(v, t)), xDir: n, normal: fn };
      recesses.push(placeOnPlane(bow(Lk + clr, We + clr, Ww + clr).extrude(XY, dep + 0.2 + 0.01).translate([0, 0, -(dep + 0.2)]) as Shape, pl));
      keys.push(placeOnPlane(bow(Lk, We, Ww).extrude(XY, dep).translate([0, 0, -dep]) as Shape, pl));
    }
    pos = cutTogether(pos, recesses); neg = cutTogether(neg, recesses);
    return { pos, neg, keys, warn };
  }
  if (o.kind === "screws") {
    const ins = INSERTS.find((i) => i.label === o.screw) ?? INSERTS[2], nut = NUTS.find((x) => x.label === o.screw) ?? NUTS[2];
    const d = parseFloat(o.screw.replace(/^M/, "")) || 3;
    const headD = d * 1.9 + 0.6, headH = d + 0.4;
    const bossR = ins.outer / 2 + 1.6;
    const L = diag(bboxOf(whole)) * 2 + 10;
    // along the screw's line: where's material, either side of the cut?
    const along = (s: [number, number]) => {
      const p = at(s), segs: [number, number][] = [];
      try {
        const ray = K.cylinder(0.05, L, sub(p, scale(n, L / 2)), n) as Shape;
        const hit = whole.intersect(ray), hs = hit.solids();
        for (const so of hs.length ? hs : isEmpty(hit) ? [] : [hit]) { const bb = bboxOf(so); let lo = Infinity, hi = -Infinity; for (const cx of [bb[0][0], bb[1][0]]) for (const cy of [bb[0][1], bb[1][1]]) for (const cz of [bb[0][2], bb[1][2]]) { const t = dot(sub([cx, cy, cz], po), n); lo = Math.min(lo, t); hi = Math.max(hi, t); } segs.push([lo, hi]); }
      } catch { /* */ }
      return segs;
    };
    // first choice: solid wall at the cut, room for the insert's wall round it
    let spots = connectorSpots(whole, po, n, x, bossR, o.count).map((s) => ({ s, boss: null as null | [number, number] }));
    if (spots.length < o.count) {
      // a hollow part: bosses inside, standing up from the floor and down from the ceiling
      const inner = connectorSpots(whole, po, n, x, bossR + 0.5, o.count * 3, true);
      for (const s of inner) {
        if (spots.length >= o.count) break;
        if (spots.some((q) => Math.hypot(q.s[0] - s[0], q.s[1] - s[1]) < 2 * bossR + 2)) continue;
        const segs = along(s);
        if (segs.some(([a, b]) => a < 0 && b > 0)) continue; // solid here after all
        const below = Math.max(-Infinity, ...segs.filter(([, b]) => b <= 1e-6).map(([, b]) => b));
        const above = Math.min(Infinity, ...segs.filter(([a]) => a >= -1e-6).map(([a]) => a));
        if (!Number.isFinite(below) || !Number.isFinite(above)) continue;
        spots.push({ s, boss: [below, above] });
      }
    }
    if (!spots.length) return { pos, neg, keys, warn: "There's no room for screws on this cut — try a smaller screw" };
    if (spots.length < o.count) warn = `Room for ${spots.length} screw${spots.length === 1 ? "" : "s"} on this cut, not ${o.count}`;
    for (const { s, boss } of spots) {
      const p = at(s);
      if (boss) {
        // bosses from the floor and the ceiling up to the cut, a little into each so they fuse
        if (boss[0] < -0.01) neg = neg.fuse(K.cylinder(bossR, -boss[0] + 0.5, add(p, scale(n, boss[0] - 0.5)), n) as Shape) as Shape;
        if (boss[1] > 0.01) pos = pos.fuse(K.cylinder(bossR, boss[1] + 0.5, p, n) as Shape) as Shape;
      }
    }
    // the insert's hole into the negative piece; through the positive one a clearance hole, its head's counterbore
    // from the far side
    const segsTop = (s: [number, number]) => Math.max(0, ...along(s).map(([, b]) => b));
    neg = cutTogether(neg, spots.map(({ s }) => K.cylinder(ins.hole / 2, ins.length + 1 + 0.01, add(at(s), scale(n, 0.01)), scale(n, -1)) as Shape));
    pos = cutTogether(pos, spots.flatMap(({ s }) => {
      const top = segsTop(s), p = at(s);
      return [K.cylinder(nut.clearance / 2, top + 1, add(p, scale(n, -0.01)), n) as Shape,
        K.cylinder(headD / 2, headH + 1, add(p, scale(n, Math.max(0.6 * top, top - headH))), n) as Shape];
    }));
    return { pos, neg, keys, warn };
  }
  return { pos, neg, keys, warn };
}

function connectorSpots(shape: Shape, o: Vec3, n: Vec3, x: Vec3, need: number, count: number, outerOnly = false): [number, number][] {
  const y = norm(cross(n, x));
  const L = diag(bboxOf(shape)) * 2 + 10;
  const slab = placeOnPlane(K.box(L, L, 0.02).translate([0, 0, -0.01]) as Shape, { origin: o, xDir: x, normal: n });
  let sec: Shape;
  try { sec = shape.intersect(slab) as Shape; } catch { return []; }
  if (isEmpty(sec)) return [];
  const segs: [number, number, number, number][] = [];
  const loc = (p: Vec3): [number, number] => { const d = sub(p, o); return [dot(d, x), dot(d, y)]; };
  for (const fc of sec.faces) {
    let fn: Vec3; try { fn = faceNormal(fc); } catch { continue; }
    if (dot(fn, n) < 0.99) continue; // the slab's face on the far side of the cut
    // (outer outlines only: hollows count as inside — where a boss can stand)
    for (const e of outerOnly ? fc.clone().outerWire().edges : fc.edges) {
      const k = e.geomType === "LINE" ? 1 : 24;
      let prev = loc(e.pointAt(0));
      for (let i = 1; i <= k; i++) { const q = loc(e.pointAt(i / k)); segs.push([prev[0], prev[1], q[0], q[1]]); prev = q; }
    }
  }
  if (!segs.length) return [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of segs) { x0 = Math.min(x0, s[0], s[2]); x1 = Math.max(x1, s[0], s[2]); y0 = Math.min(y0, s[1], s[3]); y1 = Math.max(y1, s[1], s[3]); }
  const inside = (px: number, py: number) => { let c = false; for (const [ax, ay, bx, by] of segs) if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) c = !c; return c; };
  const clearance = (px: number, py: number) => {
    let d = Infinity;
    for (const [ax, ay, bx, by] of segs) { const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy || 1e-12; const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)); d = Math.min(d, Math.hypot(ax + vx * t - px, ay + vy * t - py)); }
    return d;
  };
  const step = Math.max(x1 - x0, y1 - y0) / 48;
  const ok: { p: [number, number]; c: number }[] = [];
  for (let px = x0 + step / 2; px < x1; px += step) for (let py = y0 + step / 2; py < y1; py += step) {
    if (!inside(px, py)) continue;
    const c = clearance(px, py);
    if (c >= need) ok.push({ p: [px, py], c });
  }
  if (!ok.length) return [];
  if (count === 1) return [ok.reduce((a, b) => (b.c > a.c ? b : a)).p];
  // spread out: start from the point furthest from the middle of them all, then keep adding the one furthest from
  // those already chosen (each needs room for its own wall, too)
  const cx = ok.reduce((s, q) => s + q.p[0], 0) / ok.length, cy = ok.reduce((s, q) => s + q.p[1], 0) / ok.length;
  const chosen: [number, number][] = [ok.reduce((a, b) => (Math.hypot(b.p[0] - cx, b.p[1] - cy) > Math.hypot(a.p[0] - cx, a.p[1] - cy) ? b : a)).p];
  while (chosen.length < count) {
    let best: [number, number] | null = null, bd = 0;
    for (const q of ok) { const d = Math.min(...chosen.map((c) => Math.hypot(c[0] - q.p[0], c[1] - q.p[1]))); if (d > bd) { bd = d; best = q.p; } }
    if (!best || bd < need * 2) break;
    chosen.push(best);
  }
  return chosen;
}
/** how an edge sits as the part is printed (Z up), for Round for printing */
export interface EdgeClass { e: Edge; kind: "vertical" | "bed" | "bottom" | "top" | "other" }
export function classifyPrintEdges(shape: Shape): EdgeClass[] {
  const [lo] = bboxOf(shape);
  const zmin = lo[2], tol = 1e-3;
  const faces = shape.faces;
  const out: EdgeClass[] = [];
  for (const e of shape.edges) {
    try {
      if (e.degenerated || isSeam(shape, e)) continue;
      const mid = e.pointAt(0.5);
      const adj = faces.filter((fc) => fc.edges.some((x) => x.isSame(e)));
      if (adj.length < 2) continue;
      const ns = adj.map((fc) => { try { return faceNormal(fc, mid); } catch { return null; } }).filter(Boolean) as Vec3[];
      if (ns.length < 2) continue;
      // smooth (tangent) edges between faces that run on into each other: nothing to round
      if (dot(ns[0], ns[1]) > 0.9998) continue;
      let kind: EdgeClass["kind"] = "other";
      const a = e.startPoint, b = e.endPoint;
      if (e.geomType === "LINE" && Math.abs(norm(sub(b, a))[2]) > 0.97) kind = "vertical";
      else if (Math.abs(a[2] - zmin) < tol && Math.abs(b[2] - zmin) < tol && Math.abs(mid[2] - zmin) < tol) kind = "bed";
      // along a face that points (nearly) straight down / up — not the slope of a chamfer or rounding just made
      else if (ns.some((n) => n[2] < -0.9)) kind = "bottom";
      else if (ns.some((n) => n[2] > 0.9)) kind = "top";
      out.push({ e, kind });
    } catch { /* */ }
  }
  return out;
}
/** Fillet or chamfer a list of edges as fully as it'll go, leaving out (and counting) any edge that won't take the size. */
function roundEdges(shape: Shape, list: Edge[], kind: BlendKind, size: number): { shape: Shape; skipped: number } {
  return blendMany(shape, [], list, kind, size) ?? { shape, skipped: list.length };
}
/**
 * Widen the round holes of a solid by `delta` on the diameter: each inward-facing cylinder that goes (nearly) all
 * the way round — a real hole, not a concave fillet — gets a cylinder `delta / 2` bigger cut over exactly its own
 * length, so floors, counterbore steps and countersinks stay where they are. Holes split into several faces count
 * together. Threads (not plain cylinders) are left alone.
 */
export function widenHoles(shape: Shape, delta: number): { shape: Shape; count: number } {
  type G = { o: Vec3; d: Vec3; r: number; area: number; lo: number; hi: number };
  const groups: G[] = [];
  for (const f of shape.faces) {
    if (f.geomType !== "CYLINDRE") continue;
    try {
      if (!cylinderIsInternal(f)) continue;
      const c = cylOf(f);
      const o: Vec3 = c.origin;
      const d = norm(c.axis);
      const r = c.radius;
      let lo = Infinity, hi = -Infinity;
      for (const e of f.edges) for (const t of [0, 0.5, 1]) { const q = e.pointAt(t); const s = dot(sub(q, o), d); lo = Math.min(lo, s); hi = Math.max(hi, s); }
      if (!(hi - lo > 1e-6)) continue;
      const area = f.area();
      // the same hole: same radius, on the same line
      const g = groups.find((x) => Math.abs(x.r - r) < 1e-4 && Math.abs(Math.abs(dot(x.d, d)) - 1) < 1e-6 && Math.hypot(...cross(sub(o, x.o), x.d)) < 1e-4);
      if (g) {
        // (this face's extent, measured along the group's axis from the group's origin)
        const sg = dot(d, g.d) > 0 ? 1 : -1, s0 = dot(sub(o, g.o), g.d);
        const a = sg * lo + s0, z = sg * hi + s0;
        g.area += area; g.lo = Math.min(g.lo, a, z); g.hi = Math.max(g.hi, a, z);
      } else groups.push({ o, d, r, area, lo, hi });
    } catch { /* not a plain cylinder after all */ }
  }
  const tools: Shape[] = [];
  for (const g of groups) {
    const h = g.hi - g.lo;
    // most of the way round (a full hole; a slot's rounded ends or a fillet are only part of a turn)
    if (g.area / (2 * Math.PI * g.r * h) < 0.85) continue;
    try { tools.push(K.cylinder(g.r + delta / 2, h, add(g.o, scale(g.d, g.lo)), g.d) as Shape); } catch { /* */ }
  }
  if (!tools.length) return { shape, count: 0 };
  try { return { shape: cutTogether(shape, tools), count: tools.length }; } catch { return { shape, count: 0 }; }
}
/**
 * What an extrusion left on "auto" does: cut where it goes into the part (pushed into a face, or through a body),
 * join where it only meets it (pulled out of a face), and make a new body where it touches nothing. With bodies
 * picked, only those count.
 */
function autoExtrudeOp(state: State, tool: Shape, targets: string[]): "new" | "join" | "cut" {
  const tb = bboxOf(tool);
  const live = targets.filter((t) => state.has(t));
  const near = [...state].filter(([id, b]) => (!live.length || live.includes(id)) && bboxOverlap(bboxOf(b.shape), tb, 1e-3));
  if (!near.length) return "new";
  let vt = 0; try { vt = tool.volume(); } catch { /* */ }
  let touching = false;
  for (const [, b] of near) {
    try {
      const common = tool.intersect(b.shape) as Shape;
      if (!isEmpty(common) && common.volume() > Math.max(1e-6, vt * 1e-4)) return "cut";
    } catch { /* */ }
    if (!touching) { try { touching = K.distance(tool, b.shape) < 1e-4; } catch { /* */ } }
  }
  return touching ? "join" : "new";
}
function cutTogether(base: Shape, tools: Shape[]): Shape {
  const res = K.booleanMany("cut", base, tools, { simplify: true });
  if (res && (!isEmpty(res) || isEmpty(base))) return res;
  let all = tools[0].clone();
  for (const t of tools.slice(1)) all = all.fuse(t);
  return base.cut(all);
}
function multiBoolean(kind: "cut" | "fuse", base: Shape, tools: Shape[]): Shape {
  const res = K.booleanMany(kind, base, tools);
  if (!res) throw new Error("The text couldn't be combined with the body — try a different size or position");
  return res;
}

/** how finely a body this size is meshed */
function meshTol(bb: [Vec3, Vec3], quality: "draft" | "normal" | "fine", threaded: boolean) {
  const dg = diag(bb);
  // (finer than half a millimetre only matters on small parts; something metres across is drawn coarser, or it
  // takes minutes)
  let tol = Math.min(Math.max(0.5, dg / 20000), Math.max(0.01, dg / (quality === "fine" ? 6000 : quality === "normal" ? 3000 : 1500)));
  let ang = quality === "fine" ? 0.15 : quality === "normal" ? 0.25 : 0.35;
  if (threaded) { tol = Math.max(tol, quality === "fine" ? 0.03 : quality === "normal" ? 0.06 : 0.12); ang = Math.max(ang, quality === "fine" ? 0.3 : quality === "normal" ? 0.45 : 0.5); }
  return { tol, ang };
}
/** a tool for a quick mesh boolean: meshed whole (watertight), grouped by face */
function toolMesh(s: Shape, tol: number, ang: number): FaceMesh {
  const m = s.mesh({ tolerance: tol, angularTolerance: ang });
  const faceGroups = new Int32Array(m.faceGroups.length * 2);
  m.faceGroups.forEach((g, i) => { faceGroups[i * 2] = g.start / 3; faceGroups[i * 2 + 1] = g.count / 3; });
  return { vertices: new Float32Array(m.vertices), normals: new Float32Array(m.normals), triangles: new Uint32Array(m.triangles), faceGroups, faceTypes: s.faces.map((f) => f.geomType) };
}

/**
 * Tools for a quick mesh boolean. `slid`: the shapes are all one shape slid to different spots (a hole step's holes,
 * one per point on its plane) — meshed once, and the mesh moved to each spot (by how far its box moved).
 */
function toolMeshes(shapes: Shape[], tol: number, ang: number, slid: boolean): FaceMesh[] {
  if (!slid || shapes.length < 2) return shapes.map((s) => toolMesh(s, tol, ang));
  const m = toolMesh(shapes[0], tol, ang), b0 = bboxOf(shapes[0]);
  const n = m.vertices.length / 3;
  return shapes.map((s, k) => {
    if (k === 0) return m;
    const b = bboxOf(s), d = [b[0][0] - b0[0][0], b[0][1] - b0[0][1], b[0][2] - b0[0][2]];
    const vertices = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { vertices[i * 3] = m.vertices[i * 3] + d[0]; vertices[i * 3 + 1] = m.vertices[i * 3 + 1] + d[1]; vertices[i * 3 + 2] = m.vertices[i * 3 + 2] + d[2]; }
    return { ...m, vertices };
  });
}

/** a solid in OpenCascade's binary format (what a mesh is rebuilt into) */
export const readBrep = async (bytes: Uint8Array): Promise<Shape> => K.readBrep(bytes);

/** generators: turn about local Z, shift by the offset, then put on the chosen plane */
function placeGen(s: Shape, f: { plane: PlaneDef; offset: [string, string, string]; rotate: string }, E: (x: string) => number, A: (x: string) => number): Shape {
  const rot = A(f.rotate || "0");
  if (Math.abs(rot) > 1e-9) s = s.rotate(rot, [0, 0, 0], [0, 0, 1]) as Shape;
  const off = f.offset.map((x) => E(x || "0")) as Vec3;
  if (Math.hypot(...off) > 1e-12) s = s.translate(off) as Shape;
  return placeOnPlane(s, f.plane);
}

/**
 * Where a face-based sketch plane should be now: the flat face of the same body that faces the same way, nearest the
 * point it was on, with the plane slid along its normal onto it. null when nothing moved; "gone" when there's no
 * such face any more.
 */
function followFace(pl: PlaneDef, state: State): PlaneDef | null | "gone" {
  const fr = pl.face!;
  const b = state.get(fr.body); if (!b) return "gone";
  if (!Array.isArray(fr.n) || !Array.isArray(fr.p)) return null; // (an old file without the face's direction: stays put)
  const n = norm(fr.n);
  let best: Face | null = null, bd = Infinity;
  const v = K.vertex(fr.p);
  for (const fc of b.shape.faces) {
    if (fc.geomType !== "PLANE") continue;
    let fn: Vec3; try { fn = faceNormal(fc); } catch { continue; }
    if (dot(fn, n) < 0.9999) continue;
    let d: number; try { d = K.distance(v, fc); } catch { continue; }
    if (d < bd) { bd = d; best = fc; }
  }
  if (!best) return "gone";
  // how far the face's plane has moved along the normal
  const onFace = best.center;
  const delta = dot(sub(onFace, fr.p), n);
  if (Math.abs(delta) < 1e-7) return null;
  const r6 = (x: Vec3) => x.map((c) => +c.toFixed(6)) as Vec3;
  return { ...pl, origin: r6(add(pl.origin, scale(n, delta))), face: { ...fr, p: r6(add(fr.p, scale(n, delta))) } };
}
const splineRanges = (sk: SketchFeature) => sk.entities.filter((e) => e.kind === "spline" && e.range).map((e) => ({ id: e.id, range: (e as any).range as [number, number] }));
/** rotate v about unit axis a by deg degrees */
function rotateVec(v: Vec3, a: Vec3, deg: number): Vec3 {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), d = dot(a, v), cr = cross(a, v);
  return [v[0] * c + cr[0] * s + a[0] * d * (1 - c), v[1] * c + cr[1] * s + a[1] * d * (1 - c), v[2] * c + cr[2] * s + a[2] * d * (1 - c)];
}
/**
 * Model edges picked as a sweep path, joined end to end into one wire: where it starts, which way it heads there,
 * and "up" — the outward normal of the face the edges run along (the one face holding them all, when there is one).
 */
function edgePath(state: State, refs: EdgeRef[]): { wire: Wire; start: Vec3; tangent: Vec3; up: Vec3 } {
  if (!refs.length) throw new Error("Tap the model edges to sweep along");
  const found: { e: Edge; body: Shape }[] = [];
  for (const r of refs) {
    const b = state.get(r.body); if (!b) throw new Error("A picked edge's body is gone");
    const e = nearestEdge(b.shape, r.p); if (!e) throw new Error("A picked edge was not found (geometry changed?)");
    if (!found.some((x) => x.e.isSame(e))) found.push({ e, body: b.shape });
  }
  // order: start from an end that only one edge touches (an open chain), then walk joint to joint
  const P = (e: Edge, end: 0 | 1): Vec3 => (end ? e.endPoint : e.startPoint);
  const near = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-4;
  const touching = (p: Vec3) => found.filter((x) => near(P(x.e, 0), p) || near(P(x.e, 1), p)).length;
  let first = found.findIndex((x) => touching(P(x.e, 0)) === 1);
  let firstFwd = true;
  if (first < 0) { first = found.findIndex((x) => touching(P(x.e, 1)) === 1); firstFwd = false; }
  if (first < 0) { first = 0; firstFwd = true; } // a closed loop: start anywhere
  const order: { e: Edge; fwd: boolean }[] = [{ e: found[first].e, fwd: firstFwd }];
  const left = found.filter((_, i) => i !== first).map((x) => x.e);
  let tip = P(found[first].e, firstFwd ? 1 : 0);
  while (left.length) {
    const i = left.findIndex((e) => near(P(e, 0), tip) || near(P(e, 1), tip));
    if (i < 0) throw new Error("The picked edges have to join end to end into one path");
    const e = left.splice(i, 1)[0], fwd = near(P(e, 0), tip);
    order.push({ e, fwd }); tip = P(e, fwd ? 1 : 0);
  }
  const wire = K.wire(order.map((o) => o.e));
  const e0 = order[0];
  const start = P(e0.e, e0.fwd ? 0 : 1);
  let tangent = norm(e0.e.tangentAt(e0.fwd ? 0 : 1));
  if (!e0.fwd) tangent = scale(tangent, -1);
  // the face the path runs along: of the faces holding every edge (else the first edge), the one facing most
  // upwards — an edge always lies between two faces, and a lip or rim usually stands on the top one
  const body = found[0].body;
  const faces = body.faces.filter((fc) => fc.edges.some((x) => x.isSame(e0.e)));
  const all = faces.filter((fc) => order.every((o) => fc.edges.some((x) => x.isSame(o.e))));
  const pool = all.length ? all : faces;
  const face = pool.sort((a, b) => faceNormal(b, start)[2] - faceNormal(a, start)[2])[0];
  let up: Vec3 = face ? faceNormal(face, start) : anyPerp(tangent);
  up = norm(sub(up, scale(tangent, dot(up, tangent)))); // square to the path
  if (!(Math.hypot(...up) > 0.5)) up = anyPerp(tangent);
  return { wire, start, tangent, up };
}
/** one connected chain of curves in a sketch → a 3D wire (lines, arcs, circles and splines) */
function pathWire(sk: SketchFeature): Wire {
  const P = (id: string): [number, number] => { const p = sk.points.find((q) => q.id === id)!; return [p.x, p.y]; };
  const W = (p: [number, number]) => toWorld(sk.plane, p[0], p[1]);
  const curves = sk.entities.filter((e) => (e.kind === "line" || e.kind === "arc" || e.kind === "circle" || e.kind === "spline" || e.kind === "ellipse") && !e.construction && !["axX", "axY"].includes(e.id));
  if (!curves.length) throw new Error("The path sketch has no lines, arcs or splines");
  const seen = new Set<string>();
  const chains: { id: string; fwd: boolean }[][] = [];
  for (const e of curves) {
    if (seen.has(e.id)) continue;
    const ch = chainFrom(sk, e.id, { splines: true });
    ch.items.forEach((i) => seen.add(i.id));
    chains.push(ch.items);
  }
  if (chains.length > 1) throw new Error(`The path sketch should hold one connected path (it has ${chains.length})`);
  const edges: Edge[] = [];
  for (const it of chains[0]) {
    const e = sk.entities.find((x) => x.id === it.id)!;
    if (e.kind === "line") edges.push(K.line(W(P(e.p1)), W(P(e.p2))));
    else if (e.kind === "circle") edges.push(K.circle(e.r, W(P(e.c)), sk.plane.normal));
    else if (e.kind === "arc") {
      const c = P(e.c), s = P(e.s), en = P(e.e);
      const a0 = Math.atan2(s[1] - c[1], s[0] - c[0]);
      let a1 = Math.atan2(en[1] - c[1], en[0] - c[0]); while (a1 <= a0) a1 += 2 * Math.PI;
      const am = (a0 + a1) / 2;
      edges.push(K.arc(W(s), W([c[0] + e.r * Math.cos(am), c[1] + e.r * Math.sin(am)]), W(en)));
    } else if (e.kind === "spline" || e.kind === "ellipse") {
      // one Bézier edge per span, in the order the chain runs
      let spans = curveBeziers(e, P)?.bs ?? [];
      if (!it.fwd) spans = spans.slice().reverse().map((b) => [b[3], b[2], b[1], b[0]] as typeof b);
      for (const b of spans) edges.push(K.bezier(b.map((q) => W(q as [number, number])) as any));
    }
  }
  return K.wire(edges);
}
function pointInPoly(p: [number, number], poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}


export function anyPerp(d: Vec3): Vec3 {
  const a: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return norm(cross(cross(d, a), d)).map((x) => -x) as Vec3;
}

function groupRefs<T extends EdgeRef | FaceRef>(refs: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of refs) { const l = m.get(r.body) ?? []; l.push(r); m.set(r.body, l); }
  return m;
}

/** the geometry library's own words, for the ones that reach a person */
const LIB_MSGS: [RegExp, string][] = [
  [/object has been deleted/i, "Those sizes don't make a shape — look for a zero, or sizes that cancel each other out"],
  [/empty drawing/i, "There's nothing to make with those sizes — look for a zero or a negative size"],
  [/build the wire|disconnected wire|empty wire/i, "Those sizes don't make a closed outline — try different values"],
  [/previous curve/i, "That's too small to draw — try a bigger size"],
  [/normal should be non null|null vector|zero.?length/i, "A direction here has no length — check the plane or axis it uses"],
  [/^SmApiBooleanUnion failed/, "These two won't join where they meet — make one a little bigger or smaller, or move it a little"],
  [/^SmApiBooleanDifference failed/, "This won't cut cleanly where it is — make it a little bigger or smaller, or move it a little"],
  [/^SmApiBooleanIntersection failed/, "What these two share won't come out — make one a little bigger or smaller, or move it a little"],
  [/^Sm\w+(::\w+)? failed|^SM_ERR/, "The modeler couldn't work this one out — try a slightly different size or place"],
];
export function errMsg(e: any): string {
  // a slip in our own code shouldn't reach the user as JavaScript
  if (e instanceof RangeError && /call stack/i.test(e.message)) return "That's nested too deeply to work out";
  if (e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError) return "Something this needs is missing — check what's picked";
  if (e instanceof Error) { for (const [re, m] of LIB_MSGS) if (re.test(e.message)) return m; return e.message; }
  if (typeof e === "number" || (e && e.constructor?.name === "Exception")) return "Geometry kernel couldn't compute this — try different values";
  return String(e?.message ?? e ?? "Error");
}

const mid3 = (b: [Vec3, Vec3]): Vec3 => [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2];
/** every visible curve of a sketch as a 3D edge (lines, arcs, circles and splines) */
function sketchCurveEdges(sk: SketchFeature): Edge[] {
  const P = (id: string): [number, number] => { const p = sk.points.find((q) => q.id === id)!; return [p.x, p.y]; };
  const W = (p: [number, number]) => toWorld(sk.plane, p[0], p[1]);
  const out: Edge[] = [];
  for (const e of sk.entities) {
    if ((e as any).construction || ["axX", "axY"].includes(e.id)) continue;
    try {
      if (e.kind === "line") out.push(K.line(W(P(e.p1)), W(P(e.p2))));
      else if (e.kind === "circle") out.push(K.circle(e.r, W(P(e.c)), sk.plane.normal));
      else if (e.kind === "arc") {
        const c = P(e.c), s0 = P(e.s), en = P(e.e);
        const a0 = Math.atan2(s0[1] - c[1], s0[0] - c[0]);
        let a1 = Math.atan2(en[1] - c[1], en[0] - c[0]); while (a1 <= a0) a1 += 2 * Math.PI;
        const am = (a0 + a1) / 2;
        out.push(K.arc(W(s0), W([c[0] + e.r * Math.cos(am), c[1] + e.r * Math.sin(am)]), W(en)));
      } else if (e.kind === "spline" || e.kind === "ellipse") {
        for (const bz of curveBeziers(e, P)?.bs ?? []) out.push(K.bezier(bz.map((q: [number, number]) => W(q)) as any));
      }
    } catch { /* a degenerate curve: skip it */ }
  }
  return out;
}
/** an edge swept both ways along `n` by `L`: a thin wall to cut faces with */
function prismAlong(e: Edge, n: Vec3, L: number): Shape {
  return K.prism(e.clone().translate(scale(n, -L)), scale(n, 2 * L));
}
/** where a face meets some walls, as edges lying on the face (null if they don't meet) */
const sectionOf = (face: Face, tools: Shape): Shape | null => K.section(face, tools);
/** cut a body's faces along edges lying on them (the body stays one solid); null if that didn't work */
const imprintEdges = (shape: Shape, edges: Shape): Shape | null => K.imprint(shape, edges);
const reimprinted = new WeakMap<object, { im: Shape[]; out: Shape }>();
/** cut a body's Split Face lines back in (each set of lines that still lies on its faces) */
function reimprint(shape: Shape, imprints: Shape[]): Shape {
  const hit = reimprinted.get(shape);
  if (hit && hit.im === imprints) return hit.out;
  let out = shape;
  for (const lines of imprints) out = imprintEdges(out, lines) ?? out;
  reimprinted.set(shape, { im: imprints, out });
  return out;
}

const smoothed = new WeakMap<object, Shape>();
/** merge faces that lie on one surface into a single face (OCCT's UnifySameDomain); the shape as is if that fails */
export function smoothFaces(shape: Shape): Shape {
  const hit = smoothed.get(shape); if (hit) return hit;
  let out = shape;
  try {
    if (shape.faces.length <= 3000) {
      const merged = K.unify(shape);
      // …and only if every face still meshes (one wrapped-all-round face, as merging a torus's halves gives, doesn't:
      // keep the halves then — the smooth line between them is hidden anyway)
      if (merged && !isEmpty(merged) && merged.faces.length < shape.faces.length && meshesWhole(merged)) out = merged;
    }
  } catch { /* keep it as it was */ }
  smoothed.set(shape, out); smoothed.set(out, out);
  return out;
}
/** do two faces lie on the same plane, cylinder, cone or sphere? */
function sameSurface(a: Face, b: Face): boolean {
  if (a.geomType !== b.geomType) return false;
  const near = (x: number, y: number, t = 1e-5) => Math.abs(x - y) <= t * Math.max(1, Math.abs(x), Math.abs(y));
  const sameLine = (u: { p: Vec3; d: Vec3 }, v: { p: Vec3; d: Vec3 }) => { const c = cross(sub(v.p, u.p), u.d); return Math.abs(Math.abs(dot(u.d, v.d)) - 1) < 1e-6 && Math.hypot(c[0], c[1], c[2]) < 1e-5; };
  try {
    const A = a.surface(), B = b.surface();
    if (A.type === "PLANE" && B.type === "PLANE") return Math.abs(Math.abs(dot(A.axis, B.axis)) - 1) < 1e-6 && Math.abs(dot(sub(B.origin, A.origin), A.axis)) < 1e-5;
    if (A.type === "CYLINDRE" && B.type === "CYLINDRE") return near(A.radius, B.radius) && sameLine({ p: A.origin, d: A.axis }, { p: B.origin, d: B.axis });
    if (A.type === "CONE" && B.type === "CONE") return near(A.semiAngle, B.semiAngle) && near(A.refRadius, B.refRadius) && sameLine({ p: A.origin, d: A.axis }, { p: B.origin, d: B.axis });
    if (A.type === "SPHERE" && B.type === "SPHERE") return near(A.radius, B.radius) && Math.hypot(A.center[0] - B.center[0], A.center[1] - B.center[1], A.center[2] - B.center[2]) < 1e-5;
  } catch { /* unknown: treat as different */ }
  return false;
}
/** does a coarse mesh give every face some triangles? */
function meshesWhole(shape: Shape): boolean {
  try {
    const m = shape.mesh({ tolerance: Math.max(0.05, diag(bboxOf(shape)) / 300), angularTolerance: 0.5 });
    return m.faceGroups.length === shape.faces.length && m.faceGroups.every((g) => g.count > 0);
  } catch { return false; }
}
/**
 * Edges that aren't real creases, by the shape's edge order: seams (where a round face meets itself), the
 * collapsed edges at a sphere's poles, perfectly smooth joins, and tangent joins between two curved faces of the
 * same kind (the spans of an extruded spline). Tangent joins between different kinds — a fillet meeting a flat
 * face — are real boundaries and stay.
 */
function quietEdges(shape: Shape): boolean[] {
  const edges = shape.edges;
  if (edges.length > 12000) return edges.map(() => false);
  const facetMemo = new Map<Face, boolean>();
  const facet = (f: Face) => { let v = facetMemo.get(f); if (v == null) { v = f.edges.length <= 4; facetMemo.set(f, v); } return v; };
  try { shape.encodeRegularity(1e-3); } catch { /* use what's recorded */ }
  const smooth = ["C1", "G2", "C2", "C3", "CN"];
  // the faces around each edge (grouped by hash, confirmed by identity)
  const around = new Map<number, { e: Edge; faces: Face[] }[]>();
  const rec = (e: Edge) => {
    const h = e.hashCode, list = around.get(h) ?? [];
    let r = list.find((x) => x.e.isSame(e));
    if (!r) { r = { e, faces: [] }; list.push(r); around.set(h, list); }
    return r;
  };
  for (const f of shape.faces) for (const e of f.edges) { const r = rec(e); if (!r.faces.includes(f)) r.faces.push(f); }
  return edges.map((e) => {
    try {
      if (e.degenerated) return true;
      const r = rec(e);
      if (r.faces.some((f) => e.isSeamOf(f))) return true;
      if (r.faces.length !== 2) return false;
      const [f1, f2] = r.faces;
      // two faces left on one and the same surface after merging were split on purpose (Split Face): keep the line
      if (sameSurface(f1, f2)) return false;
      // small flat facets meeting at a shallow angle (wrapped text, a faceted import): one surface to the eye
      if (f1.geomType === "PLANE" && f2.geomType === "PLANE" && facet(f1) && facet(f2)) {
        const n1 = faceNormal(f1), n2 = faceNormal(f2);
        if (n1 && n2 && n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] > Math.cos((22 * Math.PI) / 180)) return true;
      }
      const c = e.continuity(f1, f2);
      if (smooth.includes(c)) return true;
      return c === "G1" && f1.geomType === f2.geomType && f1.geomType !== "PLANE";
    } catch { return false; }
  });
}

/**
 * Which edges are one curve to the eye. A kernel cuts a curve in two wherever a vertex has to sit on it: a ball's
 * pole (a ball cut down through its top has the rim of the cut in two halves meeting there) or the seam of a round
 * face. Picked, one half lit up and the other didn't. Two drawn edges are one where they're pieces of the same
 * circle or the same straight line, end to end, and no other drawn edge ends where they meet (a circle cut by a
 * line drawn across it stays two). Each edge → the lowest-numbered edge of its curve; null when none join.
 */
function drawnAs(shape: Shape, groups: Int32Array, size: number): Int32Array | null {
  const edges = shape.edges, n = edges.length;
  if (n < 2 || n > 20000) return null;
  const tol = Math.max(1e-6, size * 1e-7), drawn = (i: number) => groups[i * 2 + 1] > 0;
  const key = (p: Vec3) => p.map((x) => Math.round(x / (tol * 10))).join(",");
  // where each drawn edge ends
  const ends: [string, string][] = [], at = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    if (!drawn(i)) { ends.push(["", ""]); continue; }
    let a: string, b: string;
    try { const e = edges[i]; if (e.degenerated) { ends.push(["", ""]); continue; } a = key(e.startPoint); b = key(e.endPoint); } catch { ends.push(["", ""]); continue; }
    ends.push([a, b]);
    for (const k of a === b ? [a] : [a, b]) at.set(k, [...(at.get(k) ?? []), i]);
  }
  // the curve each edge lies on, to within the tolerance
  const curve = (i: number): string | null => {
    try {
      const e = edges[i];
      const r = (x: number) => Math.round(x / (tol * 1e3));
      if (e.geomType === "CIRCLE") {
        const c = e.circle(); if (!c) return null;
        return `c${c.center.map(r)}|${dirKey(c.axis)}|${r(c.radius)}`;
      }
      if (e.geomType === "LINE") {
        const p = e.startPoint, q = e.endPoint, l = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); if (!(l > 0)) return null;
        const d = [(q[0] - p[0]) / l, (q[1] - p[1]) / l, (q[2] - p[2]) / l];
        // the line through p along d: its point nearest the origin
        const t = -(p[0] * d[0] + p[1] * d[1] + p[2] * d[2]), o = [p[0] + t * d[0], p[1] + t * d[1], p[2] + t * d[2]];
        return `l${o.map(r)}|${dirKey(d)}`;
      }
    } catch { /* */ }
    return null;
  };
  // a direction either way round, as text (its first clear component made positive)
  function dirKey(v: number[]): string {
    const l = Math.hypot(...v), u = v.map((x) => x / l), k = u.findIndex((x) => Math.abs(x) > 1e-6);
    return u.map((x) => Math.round((u[k] < 0 ? -x : x) * 1e5) + 0).join(",");
  }
  const up = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
  let any = false;
  for (const [, list] of at) {
    if (list.length !== 2 || list[0] === list[1]) continue;
    const [i, j] = list, ci = curve(i);
    if (!ci || ci !== curve(j)) continue;
    const a = find(i), b = find(j);
    if (a !== b) { up[Math.max(a, b)] = Math.min(a, b); any = true; }
  }
  if (!any) return null;
  for (let i = 0; i < n; i++) up[i] = find(i);
  return up;
}

/** the files read so far, and whether what came of each has gaps */
const looseImports = new Map<string, boolean>();
/** every edge of the triangles (corners welded where they're the same point) used once each way */
export function watertight(V: ArrayLike<number>, T: ArrayLike<number>): boolean {
  const id = new Map<string, number>(), w = new Int32Array(V.length / 3);
  for (let i = 0; i < w.length; i++) { const k = `${V[3 * i]},${V[3 * i + 1]},${V[3 * i + 2]}`; let x = id.get(k); if (x === undefined) id.set(k, (x = id.size)); w[i] = x; }
  const he = new Map<number, number>(), N = id.size + 1;
  for (let t = 0; t < T.length; t += 3) {
    const a = w[T[t]], b = w[T[t + 1]], c = w[T[t + 2]];
    if (a === b || b === c || a === c) return false;
    for (const [x, y] of [[a, b], [b, c], [c, a]]) { const k = x * N + y; if (he.has(k)) return false; he.set(k, 1); }
  }
  for (const k of he.keys()) { const x = Math.floor(k / N), y = k % N; if (!he.has(y * N + x)) return false; }
  return true;
}

/** what was done to a mesh to bring it in, by its file */
const meshNotes = new Map<string, string>();
/**
 * An STL brought in as it is (a mesh import, its facets as faces): turned outward, shapes stacked and never merged
 * joined, cracks and small gaps mended, as the mesh import does before it looks for faces; and when it's too big, thinned,
 * by no more than it takes.
 */
async function stlSolid(bin: Uint8Array): Promise<{ shape: Shape; note?: string }> {
  const { MESH_MOST } = await import("../mesh2solid/mesh"), { wholeMesh } = await import("../mesh2solid/convert"), { loadManifold } = await import("../mesh2solid/join");
  K.meshes?.(await loadManifold().catch(() => null));
  const m = await wholeMesh(bin, "x.stl", MESH_MOST), shape = m && K.meshSolid(m.V, m.F);
  if (!m || !shape) throw new Error("This mesh doesn't close up, even with its gaps mended, so there's no telling its inside from its outside");
  const off = m.off < 0.1 ? 3 : 2;
  return { shape, ...(m.off > 0 ? { note: `${m.from.toLocaleString("en-US")} triangles are too many to work on, so it came in with ${(m.F.length / 3).toLocaleString("en-US")}. No part of its surface moved more than ${+m.off.toFixed(off)} mm` } : {}) };
}

export function meshBody(id: string, b: BodyState, quality: "draft" | "normal" | "fine" = "draft", withEdges = true): BodyMesh {
  const bb = bboxOf(b.shape);
  const { tol, ang } = meshTol(bb, quality, !!b.threaded);
  // for the view, big untrimmed spline faces (a thread's flank) are sampled on a grid instead: the general mesher
  // takes seconds on them, and on SMLib folds them; exports keep the mesher's watertight result. The grid is cheap, so
  // it keeps to the tolerance an unthreaded body gets (a threaded body's coarser one is for the mesher)
  const fine = meshTol(bb, quality, false);
  // (for export too, the grid — sealed to the faces beside it point for point, so the file stays watertight — where the
  // mesher would fold a few percent of a thread's triangles back on themselves)
  const grid = { tolerance: fine.tol, angularTolerance: fine.ang };
  let m = withEdges ? b.shape.displayMesh({ tolerance: tol, angularTolerance: ang, grid }) : b.threaded ? b.shape.displayMesh({ tolerance: tol, angularTolerance: ang, grid, sealed: true }) : b.shape.mesh({ tolerance: tol, angularTolerance: ang });
  // (a sealed mesh that doesn't close up after all — a corner the stitch didn't get right — isn't sent: the mesher's,
  // folds and all, is watertight)
  if (!withEdges && b.threaded && !watertight(m.vertices, m.triangles)) m = b.shape.mesh({ tolerance: tol, angularTolerance: ang });
  const faceGroups = new Int32Array(m.faceGroups.length * 2);
  m.faceGroups.forEach((g, i) => { faceGroups[i * 2] = g.start / 3; faceGroups[i * 2 + 1] = g.count / 3; });
  let edges = new Float32Array(0), edgeGroups = new Int32Array(0);
  if (withEdges) {
    const em = b.shape.displayEdges({ tolerance: tol, angularTolerance: ang });
    // seams and smooth joins aren't edges you'd see on the real part: leave them out (their groups stay, empty, so
    // edge numbers still line up with the shape's)
    const quiet = em.quiet ?? (b.threaded ? em.seams ?? [] : quietEdges(b.shape));
    const keep: number[] = [];
    edgeGroups = new Int32Array(em.edgeGroups.length * 2);
    em.edgeGroups.forEach((g, i) => {
      edgeGroups[i * 2] = keep.length / 3;
      if (quiet[i]) { edgeGroups[i * 2 + 1] = 0; return; }
      for (let k = g.start * 3; k < (g.start + g.count) * 3; k++) keep.push(em.lines[k]);
      edgeGroups[i * 2 + 1] = g.count;
    });
    edges = new Float32Array(keep);
  }
  const faceTypes = withEdges ? b.shape.faces.map((f) => f.geomType) : [];
  const edgeJoin = withEdges ? drawnAs(b.shape, edgeGroups, diag(bb)) : undefined;
  return {
    id, vertices: new Float32Array(m.vertices), normals: new Float32Array(m.normals), triangles: new Uint32Array(m.triangles),
    faceGroups, edges, edgeGroups, faceTypes, bbox: bb, ...(edgeJoin ? { edgeJoin } : {}), ...(m.wrong ? { wrong: m.wrong } : {}),
  };
}

export { yDir };

// ---------------------------------------------------------------- results kept between sessions
function makeSnapshot(before: State, after: State, st: FeatureStatus, localBox?: [Vec3, Vec3]): Snapshot {
  const changed: Snapshot["changed"] = [];
  for (const [id, b] of after) {
    const was = before.get(id);
    if (was && was.shape === b.shape && was.threaded === b.threaded && was.imprints === b.imprints && was.source === b.source && was.paint === b.paint) continue;
    changed.push({ id, brep: b.shape.serialize(), threaded: b.threaded, source: b.source, imprints: b.imprints?.map((x) => x.serialize()), paint: b.paint });
  }
  const removed = [...before.keys()].filter((id) => !after.has(id));
  return { status: { ...st }, changed, removed, localBox };
}
function applySnapshot(before: State, snap: Snapshot): State {
  const out = new Map(before);
  for (const id of snap.removed) out.delete(id);
  for (const c of snap.changed) {
    out.set(c.id, { shape: K.deserialize(c.brep), threaded: c.threaded, source: c.source, imprints: c.imprints?.map((x) => K.deserialize(x)), paint: c.paint });
  }
  return out;
}

// ---------------------------------------------------------------- holes from inside a round wall
/** the curved face a hole's plane lies against, if it's on one: the plane only touches it there */
function hollowUnder(state: State, pl: PlaneDef, targets: string[]): Face | null {
  const v = K.vertex(pl.origin);
  for (const [id, b] of state) {
    if (targets.length && !targets.includes(id)) continue;
    const face = nearestFace(b.shape, pl.origin);
    if (face && face.geomType !== "PLANE" && K.distance(v, face) < 1e-3) return face;
  }
  return null;
}
/** how far that face stands above the plane over a hole's mouth (0 where it falls away from it, as on the outside of a rod) */
function riseOver(face: Face, pl: PlaneDef, [x, y]: [number, number], proto: Shape): number {
  const bb = bboxOf(proto), r = Math.max(-bb[0][0], bb[1][0], -bb[0][1], bb[1][1]), n = norm(pl.normal);
  const over = (dx: number, dy: number, up: number): number | null => { const p = toWorld(pl, x + dx, y + dy), c = K.closest(K.line(p, add(p, scale(n, up))), face); return c && c.d < 1e-5 ? dot(sub(c.p1, p), n) : null; };
  // (over its middle first, where a hole away from the spot the plane touches is under the face)
  let mid: number | null = null; for (let up = r; mid === null && up < 40 * r; up *= 2) mid = over(0, 0, up);
  let most = mid ?? 0; for (let k = 0; k < 16; k++) { const a = (k * Math.PI) / 8; most = Math.max(most, over(r * Math.cos(a), r * Math.sin(a), most + 1.001 * r) ?? 0); }
  return most;
}
/** a hole's tool with its mouth carried on up by `rise`: as it is at the face, or a round of radius `thread` for a tapped one */
function withMouth(proto: Shape, rise: number, thread: number): Shape {
  if (thread) return proto.fuse(K.cylinder(thread, rise + 0.02)) as Shape;
  const below = proto.split(XY).neg!; // (every tool runs a hair past the face)
  return below.faces.filter((x) => x.geomType === "PLANE" && Math.abs(x.center[2]) < 1e-6).reduce((s: Shape, x) => s.fuse(x.extrude([0, 0, rise + 0.02])) as Shape, below);
}

// ---------------------------------------------------------------- quick-look threads and knurls
/** the crest and root radii of a thread (radialOffset as in threadedSolid) */
function threadRadii(d: ThreadDims, radialOffset: number) {
  return { major: d.major / 2 + radialOffset, minor: d.major / 2 - (5 / 8) * fundamentalH(d.pitch) + radialOffset };
}
/** a thread's helix along +Z from 0 to len, a hair proud of the surface it's drawn on (so it isn't hidden by it) */
function threadHelix(pitch: number, len: number, r: number, internal: boolean, leftHand: boolean): Shape {
  const rr = internal ? r - Math.max(0.01, r * 0.004) : r + Math.max(0.01, r * 0.004);
  return K.helix(pitch, len, rr, [0, 0, 0], [0, 0, 1], leftHand);
}
/** the stretches of 0 to `len` where `there` holds, to about a thousandth of the length looked at each time */
function stretches(len: number, step: number, there: (z: number) => boolean): [number, number][] {
  const n = Math.max(1, Math.ceil(len / step)), at = (i: number) => (len * (i + 0.5)) / n, out: [number, number][] = [];
  const edge = (a: number, b: number) => { const was = there(a); for (let k = 0; k < 10; k++) { const m = (a + b) / 2; if (there(m) === was) a = m; else b = m; } return (a + b) / 2; };
  let from = there(at(0)) ? 0 : -1;
  for (let i = 1; i < n; i++) { const now = there(at(i)); if (now === from >= 0) continue; const z = edge(at(i - 1), at(i)); if (now) from = z; else { out.push([from, z]); from = -1; } }
  if (from >= 0) out.push([from, len]);
  return out;
}
/** a thread's helix only where the face it's drawn on is (`on`: its angle and height), for a rod with a flat */
function helixWhere(pitch: number, len: number, r: number, internal: boolean, leftHand: boolean, on: (angle: number, z: number) => boolean): Shape | null {
  const way = leftHand ? -1 : 1, turn = (z: number) => (way * 2 * Math.PI * z) / pitch, off = Math.max(0.01, r * 0.004), rr = internal ? r - off : r + off;
  const parts = stretches(len, pitch / 60, (z) => on(turn(z), z)).filter(([a, b]) => b - a > pitch / 100)
    .map(([a, b]) => K.helix(pitch, b - a, rr, [0, 0, 0], [0, 0, 1], leftHand).rotate((turn(a) * 180) / Math.PI, [0, 0, 0], [0, 0, 1]).translate([0, 0, a]));
  return parts.length ? K.compound(parts) : null;
}
/** a knurl's ridges along +Z (as knurlRing builds them): straight lines, or both ways of helix for a diamond knurl */
/** (`on`: only where the face is, at this angle and height; null for all of it) */
function knurlLines(o: { r: number; length: number; pitch: number; angle: number; pattern: string }, on: ((angle: number, z: number) => boolean) | null): Shape | null {
  const nA = Math.max(8, Math.round((2 * Math.PI * o.r) / o.pitch));
  const pA = (2 * Math.PI) / nA;
  const r = o.r + Math.max(0.01, o.r * 0.004), L = o.length;
  const wires: Topo[] = [];
  if (o.pattern === "straight") {
    for (let k = 0; k < nA; k++) { const a = k * pA; for (const [p, q] of on ? stretches(L, 0.5, (z) => on(a, z)) : [[0, L]]) if (q - p > 1e-3) wires.push(K.line([r * Math.cos(a), r * Math.sin(a), p], [r * Math.cos(a), r * Math.sin(a), q])); }
  } else {
    const alpha = (Math.max(10, Math.min(60, o.angle)) * Math.PI) / 180;
    const nZ = Math.max(1, Math.round(L / ((pA * o.r) / Math.tan(alpha))));
    const lead = (L / nZ) * nA; // a ridge climbs one lattice cell per cell across: this far per turn
    for (const left of [false, true]) {
      if (on) {
        const turn = (z: number) => ((left ? -1 : 1) * 2 * Math.PI * z) / lead;
        for (let k = 0; k < nA; k++) for (const [p, q] of stretches(L, 0.5, (z) => on(k * pA + turn(z), z))) if (q - p > 1e-3) wires.push(K.helix(lead, q - p, r, [0, 0, 0], [0, 0, 1], left).rotate(((k * pA + turn(p)) * 180) / Math.PI, [0, 0, 0], [0, 0, 1]).translate([0, 0, p]));
        continue;
      }
      const base = K.helix(lead, L, r, [0, 0, 0], [0, 0, 1], left);
      for (let k = 0; k < nA; k++) wires.push(k ? base.clone().rotate((k * 360) / nA, [0, 0, 0], [0, 0, 1]) : base);
    }
  }
  return wires.length ? K.compound(wires) : null;
}
// ---------------------------------------------------------------- printer tolerances
/**
 * A copy of the document with `extra` mm more clearance per side on every thread (Thread steps and tapped holes)
 * that's built — for an export adjusted to the printer. `count`: how many threads it changed.
 */
export function adjustThreads(doc: CadDoc, extra: number): { doc: CadDoc; count: number } {
  const end = doc.rollback ?? doc.features.length;
  let count = 0;
  const more = (e: string) => `(${e || "0"}) + ${+extra.toFixed(4)}`;
  const features = doc.features.map((f, i) => {
    if (i >= end || f.suppressed) return f;
    if (f.type === "thread") { count++; return { ...f, spec: { ...f.spec, clearance: more(f.spec.clearance) } }; }
    if (f.type === "hole" && f.tapped) { count++; return { ...f, thread: { ...f.thread, clearance: more(f.thread.clearance) } }; }
    return f;
  });
  return { doc: { ...doc, features }, count };
}

// ---------------------------------------------------------------- print aids
/** the direction from an edge into a flat face (across the edge, in the face), found by testing a point each side */
function intoFace(f: Face, e: Edge, n: Vec3, m: Vec3, dist: (a: Topo, b: Topo) => number): Vec3 | null {
  try {
    const tg = norm(e.tangentAt(0.5));
    const side = norm(cross(n, tg));
    const eps = Math.max(0.02, Math.min(0.2, e.length * 0.05));
    for (const sgn of [1, -1]) {
      const v = K.vertex(add(m, scale(side, sgn * eps)));
      const d = dist(v, f); v.delete();
      if (d < eps * 0.2) return scale(side, sgn);
    }
  } catch { /* */ }
  return null;
}
/** the highest material straight below `p` (the bed if there's none) */
function floorBelow(shapes: Shape[], p: Vec3, bed: number): number {
  const top = p[2] - 0.05;
  if (top <= bed) return bed;
  let best = bed;
  for (const s of shapes) {
    const bb = bboxOf(s);
    if (p[0] < bb[0][0] || p[0] > bb[1][0] || p[1] < bb[0][1] || p[1] > bb[1][1] || bb[0][2] > top) continue;
    for (const q of K.segmentHits(s, [p[0], p[1], top], [p[0], p[1], bed - 1])) { const z = q[2]; if (z < top - 1e-6 && z > best) best = z; }
  }
  return best;
}
/** a flat outline pushed down by `t` with its sides leaned in at 45°, or null if the sides would meet */
function taperDown(outline: Face, t: number): Shape | null {
  try {
    const prism = outline.extrude([0, 0, -t]);
    const z0 = bboxOf(outline)[0][2];
    const sides = prism.faces.filter((fc) => !(Math.abs(faceNormal(fc)[2]) > 0.99)); // top and bottom stay flat
    for (const sign of [1, -1]) {
      const d = K.draft(prism, sides, [0, 0, 1], sign * 45, [0, 0, z0]);
      if (d.rejected) continue;
      const res = d.shape;
      // the right way leans in: less than the straight prism, and still a whole solid
      if (res && !isEmpty(res)) {
        const v = res.volume(), v0 = prism.volume();
        if (v > 0 && v < v0 * 0.999 && res.isValid(true)) return res;
      }
    }
  } catch { /* */ }
  return null;
}
/** how much an edge faces `dir` (the mean of its two faces' normals there, 1 = straight that way) */
function edgeFacing(s: Shape, e: Edge, dir: Vec3): number {
  const m = e.pointAt(0.5);
  const adj = s.faces.filter((fc) => fc.edges.some((x) => x.isSame(e)));
  if (adj.length < 2) return 0;
  try { return dot(norm(add(faceNormal(adj[0], m), faceNormal(adj[1], m))), dir); } catch { return 0; }
}

// ---------------------------------------------------------------- paint
/** paint spots moved the way a body's shape is (by turning each into a vertex and back) */
function xfPaint(p: PaintMark[] | undefined, xf: (s: Shape) => Shape): PaintMark[] | undefined {
  if (!p?.length) return p;
  return p.map((q) => (q.at ? { ...q, at: (xf(K.vertex(q.at) as unknown as Shape) as unknown as Vertex).point } : q));
}
/**
 * A body's paint as spots only: a whole-body coat becomes a spot on each face it has now, so it stays on just those
 * faces once another body is joined on (or copies are joined to it).
 */
function seedsOf(b: BodyState): PaintMark[] | undefined {
  const p = b.paint; if (!p?.length) return p;
  const last = p.map((q) => q.at === null).lastIndexOf(true);
  if (last < 0) return p;
  let m = meshCache.get(b.shape);
  if (!m) { m = meshBody("", b); meshCache.set(b.shape, m); }
  const spots: PaintMark[] = [];
  for (let g = 0; g < m.faceGroups.length / 2; g++) {
    const t = m.faceGroups[g * 2], v = m.vertices, tr = m.triangles;
    if (!m.faceGroups[g * 2 + 1]) continue;
    const a = tr[t * 3] * 3, bb = tr[t * 3 + 1] * 3, c = tr[t * 3 + 2] * 3;
    spots.push({ at: [(v[a] + v[bb] + v[c]) / 3, (v[a + 1] + v[bb + 1] + v[c + 1]) / 3, (v[a + 2] + v[bb + 2] + v[c + 2]) / 3], color: p[last].color });
  }
  return [...spots, ...p.slice(last + 1)];
}
/** the paint once `other` is joined onto a body that has `a` */
const joinPaint = (a: PaintMark[] | undefined, other: BodyState) => { const o = seedsOf(other); return a?.length || o?.length ? [...(a ?? []), ...(o ?? [])] : undefined; };
/** squared distance from p to triangle abc */
function triDist2(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  // closest point on a triangle (Ericson, Real-Time Collision Detection 5.1.5)
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const at = (q: Vec3) => { const d = sub(p, q); return dot(d, d); };
  if (d1 <= 0 && d2 <= 0) return at(a);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(add(a, scale(ab, d1 / (d1 - d3))));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(add(a, scale(ac, d2 / (d2 - d6))));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return at(add(b, scale(sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6)))));
  const den = 1 / (va + vb + vc);
  return at(add(a, add(scale(ab, vb * den), scale(ac, vc * den))));
}
/** colour per face from the paint: a coat colours every face, a spot the face it lies on (later paint wins) */
export function paintFaces(m: BodyMesh, paint: PaintMark[]): (string | null)[] {
  const nf = m.faceGroups.length / 2;
  const out: (string | null)[] = new Array(nf).fill(null);
  const v = m.vertices, t = m.triangles;
  const tol = Math.max(0.15, diag(m.bbox) * 0.002);
  const P = (i: number): Vec3 => [v[i * 3], v[i * 3 + 1], v[i * 3 + 2]];
  for (const q of paint) {
    if (!q.at) { out.fill(q.color); continue; }
    let best = -1, bd = tol * tol;
    for (let g = 0; g < nf; g++) {
      const s0 = m.faceGroups[g * 2], n = m.faceGroups[g * 2 + 1];
      for (let k = s0; k < s0 + n; k++) {
        const d = triDist2(q.at, P(t[k * 3]), P(t[k * 3 + 1]), P(t[k * 3 + 2]));
        if (d < bd) { bd = d; best = g; }
      }
    }
    if (best >= 0) out[best] = q.color;
  }
  return out;
}
const joinCos = (a?: Shape[], b?: Shape[]) => (a?.length || b?.length ? [...(a ?? []), ...(b ?? [])] : undefined);
const cosCache = new WeakMap<Shape[], Float32Array>();
/** the quick-look lines as segment pairs for drawing */
function cosmeticLines(cos?: Shape[]): Float32Array | undefined {
  if (!cos?.length) return undefined;
  const hit = cosCache.get(cos); if (hit) return hit;
  const out: number[] = [];
  for (const c of cos) {
    try {
      const em = (c as any).meshEdges({ tolerance: 0.05, angularTolerance: 0.3 }) as { lines: ArrayLike<number> };
      for (let k = 0; k < em.lines.length; k++) out.push(em.lines[k]); // already segment pairs, as for edges
    } catch { /* skip */ }
  }
  const arr = new Float32Array(out);
  cosCache.set(cos, arr);
  return arr;
}

// ---------------------------------------------------------------- linked projections
/** a sub-shape by index, if it really is the one under the tapped point; otherwise the nearest one that is */
function locateSub(shape: Shape, kind: "edge" | "face", index: number, point: Vec3): Edge | Face | null {
  const list: (Edge | Face)[] = kind === "face" ? shape.faces : shape.edges;
  const v = K.vertex(point);
  const tol = Math.max(0.05, diag(bboxOf(shape)) * 0.002);
  const dist = (x: Edge | Face) => { try { return K.distance(v, x); } catch { return Infinity; } };
  const byIndex = list[index];
  if (byIndex && dist(byIndex) <= tol) return byIndex;
  let best: Edge | Face | null = null, bd = tol;
  for (const x of list) { const d = dist(x); if (d <= bd) { bd = d; best = x; } }
  return best;
}
function subSource(body: string, kind: "edge" | "face", x: Edge | Face): ProjLink["src"] {
  if (kind === "edge") { const e = x as Edge; return { body, kind, p: e.pointAt(0.5), geom: e.geomType }; }
  const f = x as Face; const c = f.center;
  let n: Vec3 | undefined; try { n = faceNormal(f, c); } catch { /* */ }
  return { body, kind, p: c, geom: f.geomType, n };
}
/** find a link's source again in the current model: same kind of geometry, nearest to where it was */
function resolveSource(state: State, src: Extract<ProjLink["src"], { body: string }>): { x: Edge | Face } | { why: string } {
  const b = state.get(src.body);
  if (!b) return { why: "the part it came from is gone (deleted, suppressed or no longer made before this sketch)" };
  const list: (Edge | Face)[] = src.kind === "face" ? b.shape.faces : b.shape.edges;
  const v = K.vertex(src.p);
  const dg = diag(bboxOf(b.shape));
  const tol = Math.max(0.5, dg * 0.08);
  let best: Edge | Face | null = null, bd = Infinity, other = Infinity;
  for (const x of list) {
    let d: number; try { d = K.distance(v, x); } catch { continue; }
    if (x.geomType !== src.geom) { other = Math.min(other, d); continue; }
    if (src.kind === "face" && src.n) {
      try { const n = faceNormal(x as Face, (x as Face).center); if (dot(n, src.n) < 0.5) continue; } catch { /* */ }
    }
    if (d < bd) { bd = d; best = x; }
  }
  if (!best || bd > tol) return { why: other <= tol ? `the ${src.kind} it came from changed shape` : `the ${src.kind} it came from is gone` };
  return { x: best };
}
/**
 * Bring a sketch's linked projections up to date with the model before it. Returns warnings; the sketch copy is
 * updated in place (fixed reference points, radii, the links' remembered positions).
 */
function updateLinks(sk: SketchFeature, state: State, cons: Map<string, ConstructGeom>): { changed: boolean; warnings: string[] } {
  const warnings: string[] = [];
  let changed = false;
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const ents = new Map(sk.entities.map((e) => [e.id, e]));
  for (const link of sk.links ?? []) {
    const fail = (why: string) => { if (link.broken !== why) { link.broken = why; changed = true; } warnings.push(why); };
    const src = link.src;
    let prims: ProjPrim[];
    let found: Edge | Face | null = null;
    if (src.kind === "construct") {
      // construction geometry: wherever it is now
      const g = cons.get(src.id);
      if (!g) { fail("the construction geometry it came from is gone (deleted, suppressed or after this sketch)"); continue; }
      try { prims = projectConstruct(g, sk.plane); } catch (e) { fail(`the construction ${g.kind} it came from ${errMsg(e).replace(/^That \w+ /, "")}`); continue; }
      if (primSig(prims) !== link.sig) { fail(`the construction ${g.kind} it came from now ${prims[0]?.kind === "point" ? "goes straight through" : "lies across"} the sketch — project it again`); continue; }
    } else {
      const r = resolveSource(state, src);
      if ("why" in r) { fail(r.why); continue; }
      found = r.x;
      const edges = src.kind === "face" ? (r.x as Face).edges : [r.x as Edge];
      try { prims = projectEdges(edges, sk.plane); } catch { fail(`the ${src.kind} it came from can't be projected any more`); continue; }
      if (!prims.length) { fail(`the ${src.kind} it came from now points straight at the sketch`); continue; }
      if (primSig(prims) !== link.sig) { fail(`the ${src.kind} it came from changed shape — project it again`); continue; }
    }
    prims.forEach((p, i) => {
      const slot = link.slots[i]; if (!slot) return;
      primPts(p).forEach((q, k) => {
        const pt = pts.get(slot.pts[k]); if (!pt) return;
        if (Math.abs(pt.x - q[0]) > 1e-9 || Math.abs(pt.y - q[1]) > 1e-9) { pt.x = q[0]; pt.y = q[1]; changed = true; }
      });
      if (p.kind === "circle" || p.kind === "arc") for (const id of slot.ents) {
        const e = id ? ents.get(id) : undefined;
        if (e && (e.kind === "circle" || e.kind === "arc") && Math.abs(e.r - p.r) > 1e-9) { e.r = p.r; changed = true; }
      }
    });
    if (found && src.kind !== "construct") {
      const ns = subSource(src.body, src.kind, found) as Extract<ProjLink["src"], { body: string }>;
      if (Math.hypot(ns.p[0] - src.p[0], ns.p[1] - src.p[1], ns.p[2] - src.p[2]) > 1e-9) { link.src = { ...src, p: ns.p, n: ns.n ?? src.n }; changed = true; }
    }
    if (link.broken) { delete link.broken; changed = true; }
  }
  return { changed, warnings };
}

/** model edges → sketch primitives on a plane (circles square to the plane stay circles / arcs; the rest become polylines) */
function projectEdges(edges: Edge[], pl: PlaneDef): ProjPrim[] {
  const out: ProjPrim[] = [];
  const loc = (p: Vec3) => toLocal(pl, p);
  const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
  for (const e of edges) {
    const start = e.startPoint, end = e.endPoint;
    const t = e.geomType;
    if (t === "LINE") { const a = loc(start), b2 = loc(end); if (!near(a, b2)) out.push({ kind: "line", a, b: b2 }); continue; }
    if (t === "CIRCLE") {
      try {
        const circ = e.circle()!;
        if (Math.abs(dot(circ.axis, pl.normal)) > 0.9999) {
          const c = loc(circ.center); const r = circ.radius;
          const s2 = loc(start), e2 = loc(end);
          if (near(s2, e2) && e.length > r) { out.push({ kind: "circle", c, r }); continue; }
          const m = loc(e.pointAt(0.5));
          const ang = (p: [number, number]) => Math.atan2(p[1] - c[1], p[0] - c[0]);
          const ccw = angleInArc(ang(m), ang(s2), ang(e2));
          out.push({ kind: "arc", c, r, s: ccw ? s2 : e2, e: ccw ? e2 : s2 });
          continue;
        }
      } catch { /* fall through to sampling */ }
    }
    // anything else (tilted circles, splines, ellipses): a fine polyline
    const n = Math.max(8, Math.min(96, Math.ceil(e.length / 0.75)));
    const pts: [number, number][] = [];
    for (let i = 0; i <= n; i++) { const p = loc(e.pointAt(i / n)); if (!pts.length || !near(pts[pts.length - 1], p)) pts.push(p); }
    if (pts.length < 2) continue;
    const closed = near(pts[0], pts[pts.length - 1]);
    if (closed) pts.pop();
    if (pts.length >= 2) out.push({ kind: "poly", pts, closed: closed && pts.length > 2 });
  }
  return out;
}
