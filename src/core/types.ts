// DadCAD document model. Everything is plain JSON so it can live in IndexedDB,
// be synced to the server and be shipped to the kernel worker unchanged.

import type { Units } from "./expr";

export type Vec3 = [number, number, number];
export type V2 = [number, number];
/** Numeric field: a number or an expression string ("20", "w/2", "3/8in"). */
export type Expr = string;

/**
 * `face`: the model face it was made on (a sketch on it follows the face when it moves); `construct`: the
 * construction plane it was made on (it follows that plane, wherever the plane ends up)
 */
export interface PlaneDef { origin: Vec3; xDir: Vec3; normal: Vec3; label?: string; face?: { body: string; p: Vec3; n: Vec3 }; construct?: string }

export const STD_PLANES: Record<"XY" | "XZ" | "YZ", PlaneDef> = {
  XY: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" },
  XZ: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0], label: "Front (XZ)" },
  YZ: { origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0], label: "Right (YZ)" },
};

// ---------- sketch ----------
export interface SkPoint { id: string; x: number; y: number; fixed?: boolean }
/** `ref` = projected from the model: fixed in place, drawn in the reference colour; `link` = the projection group that keeps it following the model */
export type SkEntity =
  | { id: string; kind: "line"; p1: string; p2: string; construction?: boolean; ref?: boolean; link?: string }
  | { id: string; kind: "circle"; c: string; r: number; construction?: boolean; ref?: boolean; link?: string }
  | { id: string; kind: "arc"; c: string; s: string; e: string; r: number; construction?: boolean; ref?: boolean; link?: string } // CCW s→e
  | { id: string; kind: "point"; p: string; construction?: boolean; ref?: boolean; link?: string }
  /** smooth curve through its points (in order); closed loops back to the first */
  /**
   * `range`: only this stretch of the curve through `pts` is used (a trimmed spline), as [from, to] along it, 0…1
   * (splineAt); on a closed curve `to` < `from` runs on round past the start. `ends`: points kept exactly at the
   * two ends of that stretch (they follow the curve; the curve is reshaped through `pts`).
   */
  | { id: string; kind: "spline"; pts: string[]; closed?: boolean; construction?: boolean; ref?: boolean; range?: [number, number]; ends?: [string, string]; cutBy?: [string | null, string | null];
      /** `cp`: `pts` are control points that pull the curve (a B-spline through the first and last), not points it passes through */
      cp?: boolean }
  /**
   * An ellipse: centre `c`, `a` the end of one axis, `b` a point on the other axis (kept square to the first; its
   * distance from the centre is that half-axis). Partial: from `s` round to `e` (anticlockwise), both on the curve.
   */
  | { id: string; kind: "ellipse"; c: string; a: string; b: string; s?: string; e?: string; construction?: boolean; ref?: boolean; link?: string };

export type SkConstraintType =
  | "coincident" | "horizontal" | "vertical" | "parallel" | "perpendicular" | "collinear" | "equal" | "tangent"
  | "fix" | "midpoint" | "concentric" | "onEntity" | "symmetric"
  | "distance" | "hdistance" | "vdistance" | "radius" | "diameter" | "angle";

export interface SkConstraint {
  id: string;
  type: SkConstraintType;
  refs: string[];          // ids of points / entities
  expr?: Expr;             // for dimensional constraints
  value?: number;          // last evaluated value (mm or degrees)
  label?: V2;              // dimension label offset (sketch units)
  at?: V2;                 // fix constraint position
  neg?: boolean;           // signed constraints (angle) keep their orientation
  along?: number;          // onEntity on a spline: where along it the point sits (0…1 across the whole spline)
}

export const DIMENSIONAL: SkConstraintType[] = ["distance", "hdistance", "vdistance", "radius", "diameter", "angle"];

// ---------- references into B-rep (geometric signatures survive re-computation) ----------
export interface EdgeRef { body: string; p: Vec3 }          // point on (middle of) edge
export interface FaceRef { body: string; p: Vec3; n?: Vec3 } // point on face (+ normal hint)

export type BoolOp = "new" | "join" | "cut" | "intersect";

// ---------- construction geometry ----------
/** what a construction plane, axis or point is built from (model refs are geometric, so they follow the model) */
export type GeoRef =
  | { kind: "std"; name: "XY" | "XZ" | "YZ" }       // an origin plane
  | { kind: "stdAxis"; name: "X" | "Y" | "Z" }      // an origin axis
  | { kind: "origin" }                              // the origin point
  | { kind: "face"; body: string; p: Vec3; n?: Vec3 }
  | { kind: "edge"; body: string; p: Vec3 }
  | { kind: "vertex"; body: string; p: Vec3 }        // a corner of the model
  | { kind: "construct"; id: string };               // another construction plane / axis / point

export type ConstructKind =
  | "offsetPlane" | "anglePlane" | "midPlane" | "pointsPlane" | "tangentPlane"
  | "lineAxis" | "pointsAxis" | "normalAxis" | "planesAxis"
  | "point" | "midPoint";

/** what a construction feature works out to (world coordinates) */
export type ConstructGeom =
  /** `at`, `size`: where and how big to draw it; `hinge`: the line it turns round (Plane at Angle, Tangent Plane) */
  | { kind: "plane"; plane: PlaneDef; at: Vec3; size: number; hinge?: { o: Vec3; d: Vec3 } }
  | { kind: "axis"; origin: Vec3; dir: Vec3; at: Vec3; size: number }
  | { kind: "point"; p: Vec3 };

export const CONSTRUCT_SHAPE: Record<ConstructKind, "plane" | "axis" | "point"> = {
  offsetPlane: "plane", anglePlane: "plane", midPlane: "plane", pointsPlane: "plane", tangentPlane: "plane",
  lineAxis: "axis", pointsAxis: "axis", normalAxis: "axis", planesAxis: "axis",
  point: "point", midPoint: "point",
};
/** construction features' ids start with this, so a plane or axis field can hold one in place of X / Y / Z */
export const CONSTRUCT_PREFIX = "con_";
export const isConstructId = (v: unknown): v is string => typeof v === "string" && v.startsWith(CONSTRUCT_PREFIX);

export interface ProfileRef { sketch: string; seeds: V2[] | "all" }

interface FeatureBase { id: string; name: string; suppressed?: boolean; error?: string }

/** a photo lying under a sketch for tracing (sketch coordinates, mm); the picture itself is in CadDoc.assets */
export interface Underlay {
  asset: string;
  cx: number; cy: number;   // centre
  w: number;                // width
  aspect: number;           // height / width
  rot: number;              // degrees, anticlockwise
  opacity: number;          // 0.1 – 1
  flip?: boolean;
  hidden?: boolean;
  calibrated?: "scale" | "perspective";
}

/**
 * A projection that stays linked to the model: whenever the model before this sketch changes, the projected
 * geometry is recomputed from its source and everything constrained to it follows.
 */
export interface ProjLink {
  id: string;
  /**
   * where it came from: a point on the edge / face (updated as it moves), its geometry type, a face's normal — or a
   * construction plane, axis or point
   */
  src: { body: string; kind: "edge" | "face"; p: Vec3; geom: string; n?: Vec3 } | { kind: "construct"; id: string };
  /** what the projection produced (kinds in order) — if that changes, the link is broken rather than guessed */
  sig: string;
  /** per projected primitive: its points in order (line a,b · circle c · arc c,s,e · polyline points) and entities */
  slots: { pts: string[]; ents: (string | null)[] }[];
  /** why it couldn't be updated last time (geometry left as it was) */
  broken?: string;
}

export interface SketchFeature extends FeatureBase {
  type: "sketch";
  links?: ProjLink[];
  plane: PlaneDef;
  points: SkPoint[];
  entities: SkEntity[];
  constraints: SkConstraint[];
  visible?: boolean;
  underlay?: Underlay;
  /**
   * Deleted from the model, but a later step is built from it (an extrusion, say): it's kept inside, out of sight,
   * so what's built from it stays — and goes for good once nothing uses it any more.
   */
  removed?: boolean;
}

export interface ExtrudeFeature extends FeatureBase {
  type: "extrude";
  profile: ProfileRef;
  mode: "one" | "symmetric" | "two";
  distance: Expr;
  distance2: Expr;
  taper: Expr;          // degrees
  flip?: boolean;
  /** "auto": a new body when it touches nothing, joined when pulled out of a face, cut when pushed into the part */
  op: BoolOp | "auto";
  targets: string[];    // bodies for join/cut/intersect ([] = automatic)
  component?: string;
}

export interface RevolveFeature extends FeatureBase {
  type: "revolve";
  profile: ProfileRef;
  axis: "X" | "Y" | string; // sketch axis, sketch line id, or a construction axis's id
  angle: Expr;
  op: BoolOp;
  targets: string[];
  component?: string;
}

export type PrimitiveShape = "box" | "cylinder" | "sphere" | "cone" | "torus" | "tube" | "prism" | "wedge";

export interface PrimitiveFeature extends FeatureBase {
  type: "primitive";
  shape: PrimitiveShape;
  params: Record<string, Expr>;
  plane: PlaneDef;
  offset: [Expr, Expr, Expr];  // in plane coordinates
  rotate: Expr;                // degrees about plane normal
  centered: boolean;
  op: BoolOp;
  targets: string[];
  component?: string;
}

/** fillet / chamfer: picked edges, plus every edge round picked faces and every edge of picked bodies */
interface EdgeSet { edges: EdgeRef[]; faces?: FaceRef[]; bodies?: string[]; /** which of the three the tool is picking */ pickMode?: "edges" | "faces" | "bodies" }
/**
 * `variable`: the radius changes evenly along each edge, from `radius` at the end nearest `from` (else the edge's own
 * start) to `radius2` at the other
 */
/** `chamferBelow`: which way is down when it prints (in this step's frame) — edges facing down get a chamfer of the same size instead, so they print without support */
export interface FilletFeature extends FeatureBase, EdgeSet { type: "fillet"; radius: Expr; variable?: boolean; radius2?: Expr; from?: Vec3; chamferBelow?: Vec3 }
/** `unequal`: `distance` back along the face of each edge that faces most like `face` (else the first), `distance2` along the other */
export interface ChamferFeature extends FeatureBase, EdgeSet { type: "chamfer"; distance: Expr; unequal?: boolean; distance2?: Expr; face?: FaceRef }
export interface ShellFeature extends FeatureBase { type: "shell"; body: string; faces: FaceRef[]; thickness: Expr }

export interface ThreadSpec {
  standard: "ISO" | "UNC" | "UNF" | "custom";
  label: string;         // e.g. "M8x1.25"
  major: Expr;           // used when custom
  pitch: Expr;           // used when custom
  leftHand?: boolean;
  clearance: Expr;       // printing allowance per side (mm)
}

export interface HoleFeature extends FeatureBase {
  type: "hole";
  plane: PlaneDef;              // hole axis = -normal (drills into the face)
  points: [Expr, Expr][];       // positions in plane coords
  /** insert: a flat-bottomed hole sized for a heat-set insert; nutTrap: a hex pocket for a nut over a bolt hole */
  /**
   * crushRibs / hexPress: press-fit holes that grip without stretching (ribs that crush, or a hexagon whose flats
   * grip and corners give); selfTap: a pilot for a screw straight into plastic; magnet / bearing / dowel: pockets
   * sized for them; slot: an oblong hole for adjustment
   */
  kind: "simple" | "counterbore" | "countersink" | "insert" | "nutTrap" | "crushRibs" | "hexPress" | "selfTap" | "magnet" | "bearing" | "dowel" | "slot"
    /** lobes: a pilot with three ribs a thread-forming screw cuts into (less torque, no split wall); square: a pin
     * pressed into a square that grips it on four flats; blockMagnet: a rectangular pocket for a block magnet */
    | "lobes" | "square" | "blockMagnet";
  blockSize?: string;         // blockMagnet: "10 × 5 × 2"
  ribs?: Expr;                // crush ribs: how many (3–6)
  screwSize?: string;         // selfTap: "M3"
  magnetSize?: string;        // magnet: "6 × 3"
  bearingSize?: string;       // bearing: "608"
  dowelSize?: string;         // dowel: "3"
  slotLength?: Expr;          // slot: centre to centre
  slotAngle?: Expr;           // slot: turned on the face (degrees)
  /** something dropped in mid-print and printed over (a magnet, a nut, a bearing): the printer pauses above it */
  embed?: boolean;
  insertSize?: string;        // "M3" — sets the diameter and depth (see core/fasteners)
  nutSize?: string;           // "M3" — sets the bolt hole, nutAF and nutDepth
  nutAF?: Expr; nutDepth?: Expr; // the nut pocket: width across the flats, and how deep
  /** room added for what goes in (press / snug / sliding / loose); plain holes, counterbores and nut pockets */
  fit?: "exact" | "press" | "snug" | "sliding" | "loose";
  diameter: Expr;
  depth: Expr;
  through: boolean;
  /** a flat floor instead of a drill point (blind holes) */
  flat?: boolean;
  cbDiameter: Expr; cbDepth: Expr;
  csDiameter: Expr; csAngle: Expr;
  tapped: boolean;
  thread: ThreadSpec;
  targets: string[];
  /**
   * Repeat each placed hole: in a row (count, step x/y), a grid (counts across and up, steps x/y) or a ring (count
   * round a centre, over an angle — 360 for all the way round). The counts and steps are ordinary values you can
   * change or link to a variable. Positions in the hole plane's coordinates, like `points`.
   */
  pattern?: "" | "row" | "grid" | "ring";
  patCount?: Expr; patCount2?: Expr; patDx?: Expr; patDy?: Expr; patCx?: Expr; patCy?: Expr; patAngle?: Expr;
}

export interface ThreadFeature extends FeatureBase {
  type: "thread";
  face: FaceRef;
  spec: ThreadSpec;
  full: boolean;
  length: Expr;
  offset: Expr;
  chamfer: boolean;
}

export interface MoveFeature extends FeatureBase {
  type: "move";
  bodies: string[];
  translate: [Expr, Expr, Expr];
  axis: "X" | "Y" | "Z" | string; // or a construction axis's id: turns round that line (the pivot isn't used)
  angle: Expr;
  pivot: [Expr, Expr, Expr];
  /** a construction point to turn about instead of the typed pivot */
  pivotPoint?: string;
  copy: boolean;
}

export interface PatternFeature extends FeatureBase {
  type: "pattern";
  bodies: string[];
  kind: "linear" | "circular";
  /** directions and axes: X / Y / Z, or a construction axis's id (circular: copies turn round that line) */
  dir: "X" | "Y" | "Z" | string;
  count: Expr; spacing: Expr;
  count2: Expr; spacing2: Expr; dir2: "X" | "Y" | "Z" | "none" | string;
  axis: "X" | "Y" | "Z" | string;
  center: [Expr, Expr, Expr];
  /** circular: a construction point the axis runs through, instead of the typed centre */
  centerPoint?: string;
  angle: Expr;               // total angle for circular
  join: boolean;
}

export interface MirrorFeature extends FeatureBase {
  type: "mirror";
  bodies: string[];
  plane: "XY" | "XZ" | "YZ" | string; // an origin plane, or a construction plane's id
  offset: Expr;
  join: boolean;
}

export interface CombineFeature extends FeatureBase {
  type: "combine";
  target: string;
  tools: string[];
  op: "join" | "cut" | "intersect";
  keepTools: boolean;
}

export interface SplitFeature extends FeatureBase {
  type: "split";
  body: string;
  plane: "XY" | "XZ" | "YZ" | string; // an origin plane, or a construction plane's id
  offset: Expr;
  /**
   * connectors across the cut, so the pieces line up when they're glued: pegs on one piece into holes in the other,
   * or holes in both for separate dowel pins. Placed automatically, as far apart as the cut allows with wall round them.
   */
  connectors?: "none" | "pegs" | "dowels" | "keys" | "screws";
  /** screws: the size (M2…M6): its heat-set insert, clearance hole and head */
  connScrew?: string;
  /** cut into as many pieces as it takes to fit a bed this size ("256x256x256"), instead of along one plane */
  fitBed?: boolean;
  bed?: string;
  connSize?: Expr;           // peg / pin diameter
  connDepth?: Expr;          // how far into each piece
  connCount?: Expr;
  connClear?: Expr;          // added to the holes' diameter
}

/** divide faces along a sketch's lines (pushed along the sketch's facing direction); each body stays one piece */
export interface SplitFaceFeature extends FeatureBase {
  type: "splitFace";
  faces: FaceRef[];
  sketch: string;
}

export interface TextFeature extends FeatureBase {
  type: "text";
  text: string;
  plane: PlaneDef;
  offset: [Expr, Expr];
  size: Expr;
  depth: Expr;
  rotate: Expr;
  align: "left" | "center" | "right";
  spacing?: Expr;      // extra space between letters
  layout?: 2;          // 2 = size is the cap height and the text is centred on its position (older parts: em size, sitting on it)
  /** a version stamp: {name}, {rev} and {date} in the text are filled in from the part (see fillStamp) */
  stamp?: boolean;
  /** wrapped round a cylinder instead of lying on `plane`: offset is then [distance round the surface, along the axis] */
  wrap?: { origin: Vec3; axis: Vec3; radius: number; ref: Vec3; inside?: boolean } | null;
  op: BoolOp;
  targets: string[];
}

export interface ImportFeature extends FeatureBase {
  type: "import";
  /** step: a STEP file (or, since v0.17, a solid DadCAD rebuilt from a mesh); brep: a rebuilt solid saved by an older
   *  version in OpenCascade's binary format (turned into STEP as the project opens) */
  format: "step" | "stl" | "brep";
  /** a solid DadCAD rebuilt from a mesh: the tolerance its faces were stitched to (mm), which it's read back at */
  tol?: number;
  fileName: string;
  data: string; // base64
  component?: string;
  /** rebuilt from a mesh: what was found, for the step's panel */
  rebuilt?: { triangles: number; faces: number; recognised: number; steps: number; kept?: number };
}

/**
 * An OpenSCAD file, kept as its source and run again whenever it changes: DadCAD's own interpreter (core/scad.ts)
 * works out its shapes and the kernel builds them as real solids. Its Customizer values are the step's settings.
 */
export interface ScadFeature extends FeatureBase {
  type: "scad";
  fileName: string;
  source: string;
  /** numeric Customizer values, as expressions (a number, or one of the part's variables) */
  vars: Record<string, Expr>;
  /** the other Customizer values (on / off, a word from a list, a list of numbers), as the file has them */
  opts: Record<string, boolean | string | number[]>;
  component?: string;
}

export interface DeleteFeature extends FeatureBase { type: "delete"; bodies: string[] }

/** move flat faces along their normal: positive adds material, negative removes it */
export interface PressPullFeature extends FeatureBase {
  type: "pressPull"; faces: FaceRef[]; distance: Expr;
  along?: boolean;     // pushed in, the face follows sides that lean or wind (older parts: its outline is cut straight in)
}

export interface DraftFeature extends FeatureBase {
  type: "draft";
  faces: FaceRef[];
  angle: Expr;               // degrees; positive = narrower away from the neutral plane
  pull: "X" | "Y" | "Z";
  flip: boolean;             // pull towards -axis
  neutral: "base" | "top";   // which end keeps its size
}

export interface SweepFeature extends FeatureBase {
  type: "sweep";
  profile: ProfileRef;
  path: string;              // sketch holding the path (one connected chain)
  /** where the path comes from: a sketch (default) or edges picked on the model */
  pathFrom?: "sketch" | "edges";
  pathEdges?: EdgeRef[];
  /** edge paths: move the profile to the start of the path, facing along it (default on), and turn it in quarter turns */
  placeProfile?: boolean;
  profileTurn?: number;
  frenet: boolean;           // twist with the path (springs, helix-like paths)
  op: BoolOp;
  targets: string[];
}

/** turn bodies for printing: rotate about their combined centre, then (optionally) sit them on the bed */
/** a sideways round hole given a pointed (45°) roof, so it prints without support inside */
export interface TeardropFeature extends FeatureBase {
  type: "teardrop";
  faces: FaceRef[];          // the holes' round walls
  up: Vec3;                  // which way is up when printing (the roof points this way)
  angle?: Expr;              // roof slope from the horizontal; 45° by default
  flat?: boolean;            // cut the point off level with the top of the hole (a short bridge instead)
}

/**
 * Round a body for printing, as it sits on the bed (Z up): vertical edges filleted, edges along downward-facing faces
 * chamfered at 45° (a fillet there would be an overhang), top edges filleted, and the edges touching the bed given
 * their own small chamfer (against elephant's foot). A size of 0 leaves those edges alone.
 */
export interface PrintRoundFeature extends FeatureBase {
  type: "printRound";
  bodies: string[];
  vertical: Expr;            // fillet radius, upright edges
  top: Expr;                 // fillet radius, edges along upward-facing faces
  bottom: Expr;              // 45° chamfer, edges along downward-facing faces
  bed: Expr;                 // chamfer on the edges touching the bed (0 = the same as the other downward edges)
}

/**
 * A part from the hardware and board library, placed like a shape: a reference body (drawn ghosted, never printed),
 * and for a board, optionally standoffs under its holes (a real, printed body joined to whatever they stand on).
 */
export interface LibraryFeature extends FeatureBase, Placed {
  type: "library";
  item: "screw" | "nut" | "washer" | "insert" | "magnet" | "bearing" | "board";
  size: string;
  length?: Expr;             // screws
  standoffs?: boolean;       // boards: stand it on standoffs, this tall
  standoffH?: Expr;
}

/** a construction plane, axis or point: no solid, just a reference to build other things from */
export interface ConstructFeature extends FeatureBase {
  type: "construct";
  kind: ConstructKind;
  refs: (GeoRef | null)[];   // inputs, in order (what each one means depends on the kind)
  distance?: Expr;           // offsetPlane
  angle?: Expr;              // anglePlane, tangentPlane
  flip?: boolean;            // turn a plane to face the other way
  visible?: boolean;         // shown in the view (default true)
  /** deleted, but kept (out of sight and out of the lists) for the steps built on it; gone once nothing uses it */
  removed?: boolean;
}

/** make bodies bigger or smaller: about the middle of their footprint on the ground (so they stay put), or the origin */
/**
 * Something added under an overhang so it prints without support: thin walls across a long bridge, to snap off after
 * (pillars until v0.29, which only held up what was right over them), or a 45° slope under a flat overhang with no wall
 * to grow from (down to the part below or the bed, with a post under it if it's high up). `face.p` is where it goes.
 */
export interface PrintAidFeature extends FeatureBase {
  type: "printAid";
  kind: "pillar" | "slope" | "rib";
  face: FaceRef;
  /** pillar Ø, or how thick the walls are */
  size: Expr;
  /** where they go (on the face), when there's more than one */
  at?: Vec3[];
  /** which way the walls run (across the bridge) */
  along?: Vec3;
}
/** colour on faces or whole bodies, for multi-colour prints (3MF) */
export interface PaintFeature extends FeatureBase {
  type: "paint";
  faces: FaceRef[];
  /** whole bodies: every face, over any face paint before it */
  bodies: string[];
  color: string;
  /** which the panel picks: faces, or whole bodies */
  pickMode?: "faces" | "bodies";
}
export interface ScaleFeature extends FeatureBase {
  type: "scale";
  bodies: string[];
  factor: Expr;
  about: "base" | "origin";
}

export interface OrientFeature extends FeatureBase {
  type: "orient";
  bodies: string[];
  axis: Vec3;                // unit rotation axis (computed by the print helper)
  angle: Expr;               // degrees
  drop: boolean;             // lowest point to Z = 0
  center: boolean;           // centre on the origin in X/Y
}

export interface KnurlFeature extends FeatureBase {
  type: "knurl";
  face: FaceRef;             // outside of a round shaft / knob
  pattern: "diamond" | "straight";
  pitch: Expr; depth: Expr; angle: Expr; // angle: diamond groove angle from the axis
  full: boolean; length: Expr; offset: Expr;
}

/** generators placed like primitives: on a plane, offset in its coordinates, turned about its normal */
interface Placed { plane: PlaneDef; offset: [Expr, Expr, Expr]; rotate: Expr }

export interface GearFeature extends FeatureBase, Placed {
  type: "gear";
  module: Expr; teeth: Expr; pressure: Expr; thickness: Expr; bore: Expr; backlash: Expr;
  helix: Expr; herringbone: boolean;
  op: BoolOp; targets: string[];
}

export interface HingeFeature extends FeatureBase, Placed {
  type: "hinge";
  length: Expr; width: Expr; thickness: Expr; diameter: Expr; knuckles: Expr; clearance: Expr;
  holes: boolean; holeD: Expr;
}

export interface SnapFitFeature extends FeatureBase, Placed {
  type: "snapfit";
  length: Expr; thickness: Expr; width: Expr; overhang: Expr; insertion: Expr; retention: Expr; rootR: Expr;
  op: BoolOp; targets: string[];
}

export interface LoftFeature extends FeatureBase {
  type: "loft";
  sections: string[];        // sketch ids, in timeline order; one closed shape each
  ruled: boolean;
  op: BoolOp;
  targets: string[];
}

export type Feature =
  | SketchFeature | ExtrudeFeature | RevolveFeature | PrimitiveFeature | FilletFeature | ChamferFeature
  | ShellFeature | HoleFeature | ThreadFeature | MoveFeature | PatternFeature | MirrorFeature
  | CombineFeature | SplitFeature | SplitFaceFeature | TextFeature | ImportFeature | ScadFeature | DeleteFeature
  | PressPullFeature | DraftFeature | SweepFeature | LoftFeature | OrientFeature | ScaleFeature | PaintFeature | PrintAidFeature
  | KnurlFeature | GearFeature | HingeFeature | SnapFitFeature | TeardropFeature | ConstructFeature | PrintRoundFeature | LibraryFeature;

export type FeatureType = Feature["type"];

export interface BodyMeta {
  name: string; color?: string; visible?: boolean; component?: string;
  /** drawn see-through, so what's inside or behind it shows */ seeThrough?: boolean;
  /** a reference body (a board, a bolt, the thing a case is for): drawn ghosted, measured and checked against, never printed or exported */
  reference?: boolean;
}
export interface Component { id: string; name: string; visible?: boolean; color?: string }
export interface Param { name: string; expr: Expr; comment?: string }

/** something the Print check found that was looked at and left: the same thing, in the same place, the same size */
export interface LeftAlone { kind: string; body: string | null; p: Vec3; size: number }
/** a test print of a hole, a post or a thread that's gone out: kept until it's said which of its sizes fits (print/trial.ts) */
export interface Trial {
  at: number; body: string; what: "hole" | "post" | "thread"; dia: number;
  /** a thread's size ("M8 × 1.25"), and the step it's of */ name?: string; thread?: string;
  /** a point on it, and which way it faces there */ p: Vec3; n: Vec3;
  round: { base: Vec3; axis: Vec3; r: number; length: number; internal: boolean; whole: number };
  /** the sizes printed: mm across, on top of what's drawn */ steps: number[];
  /** what the export made up for at the time: upright holes, holes on their side, threads per side */ adj: { holes: number; side: number; threads: number };
}
/** a load marked on a face in the Print check (how the part gets used), so its layers can be laid the strong way */
export interface PrintLoad { id: string; body: string; face: number; /** triangle within the face that was tapped */ tri: number; kind: "pull" | "bend" | "twist" }

export interface CadDoc {
  format: "dadcad";
  version: 1;
  id: string;
  name: string;
  units: Units;
  created: number;
  modified: number;
  features: Feature[];
  rollback: number | null;          // evaluate features[0..rollback)
  bodies: Record<string, BodyMeta>; // keyed by body id
  components: Component[];
  params: Param[];
  material: { name: string; density: number }; // g/cm³ for print weight
  thumbnail?: string;
  /** version stamps: the revision (goes up on an export after the part changed), its date, and what it was stamped from */
  revision?: number;
  stampDate?: string;
  stampKey?: string;
  /** pictures used by sketches (photo underlays), as data URLs — kept out of undo snapshots and kernel payloads */
  assets?: Record<string, string>;
  /** how the part gets used, marked in the Print check */
  loads?: PrintLoad[];
  /** what the Print check found and you left as it is */
  printOk?: LeftAlone[];
  /** a test print waiting to hear which size fits */
  trial?: Trial;
  /** set only on the copy sent for a preview: the feature open in the panel (gets drag handles) */
  focus?: string;
  /** printed versions: a snapshot of the part at each STL / 3MF export, newest first (see core/prints.ts) */
  prints?: import("./prints").PrintVersion[];
  /** big strings the printed versions share, by hash */
  printBlobs?: Record<string, string>;
}

export const MATERIALS = [
  { name: "PLA", density: 1.24 }, { name: "PETG", density: 1.27 }, { name: "ABS", density: 1.04 },
  { name: "ASA", density: 1.07 }, { name: "TPU", density: 1.21 }, { name: "Nylon", density: 1.14 },
  { name: "PC", density: 1.2 }, { name: "Resin", density: 1.15 }, { name: "Aluminum", density: 2.7 },
  { name: "Steel", density: 7.85 }, { name: "Wood (oak)", density: 0.75 },
];

export const BODY_COLORS = ["#7aa2c9", "#e8a25c", "#8cc084", "#d97d8f", "#b39ddb", "#e6c75a", "#5fb8b0", "#c48b6c"];

let idCounter = 0;
export function uid(prefix = ""): string {
  idCounter = (idCounter + 1) % 1e6;
  return prefix + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 6) + idCounter.toString(36);
}

export function newDoc(name = "Untitled part", units: Units = "mm"): CadDoc {
  const now = Date.now();
  return {
    format: "dadcad", version: 1, id: uid("d"), name, units, created: now, modified: now,
    features: [], rollback: null, bodies: {}, components: [{ id: "root", name: "Main", visible: true }],
    params: [], material: { name: "PLA", density: 1.24 },
  };
}

export function activeFeatures(doc: CadDoc): Feature[] {
  return doc.rollback == null ? doc.features : doc.features.slice(0, doc.rollback);
}

export const FEATURE_LABEL: Record<FeatureType, string> = {
  sketch: "Sketch", extrude: "Extrude", revolve: "Revolve", primitive: "Shape", fillet: "Fillet",
  chamfer: "Chamfer", shell: "Shell", hole: "Hole", thread: "Thread", move: "Move", pattern: "Pattern",
  mirror: "Mirror", combine: "Combine", split: "Split Body", splitFace: "Split Face", text: "Text", import: "Import", scad: "OpenSCAD", delete: "Delete",
  pressPull: "Push/Pull", draft: "Draft", sweep: "Sweep", loft: "Loft", orient: "Print orientation",
  knurl: "Knurl", gear: "Gear", hinge: "Hinge", snapfit: "Snap-fit", teardrop: "Teardrop", construct: "Construction", printRound: "Round for printing", library: "Library part", scale: "Scale", paint: "Paint", printAid: "Print aid",
};

/** today's date as a stamp shows it (YYYY-MM-DD, local time) */
export function stampToday(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** a version stamp's text: {name} the part's name, {rev} its revision, {date} when that revision was exported */
export function fillStamp(text: string, doc: Pick<CadDoc, "name" | "revision" | "stampDate">): string {
  return text.replace(/\{name\}/gi, doc.name).replace(/\{rev\}/gi, String(doc.revision ?? 1)).replace(/\{date\}/gi, doc.stampDate ?? stampToday());
}

/** construction planes / axes / points a feature is built on */
export function constructsUsedBy(f: Feature): string[] {
  const out = new Set<string>();
  const a = f as any;
  if (a.plane?.construct) out.add(a.plane.construct);
  if (f.type === "construct") for (const r of f.refs) if (r?.kind === "construct") out.add(r.id);
  const named = (v: unknown) => { if (isConstructId(v)) out.add(v); };
  if (f.type === "mirror" || f.type === "split") named(f.plane);
  if (f.type === "pattern") { named(f.axis); named(f.dir); named(f.dir2); named(f.centerPoint); }
  if (f.type === "move" || f.type === "revolve") named(f.axis);
  if (f.type === "move") named(f.pivotPoint);
  if (f.type === "sketch") for (const l of f.links ?? []) if (l.src.kind === "construct") out.add(l.src.id);
  return [...out];
}

/** sketches a feature consumes (profiles, sweep paths, loft sections) */
export function sketchesUsedBy(f: Feature): string[] {
  const out: string[] = [];
  const a = f as any;
  if (a.profile?.sketch) out.push(a.profile.sketch);
  if (f.type === "sweep" && f.path && f.pathFrom !== "edges") out.push(f.path);
  if (f.type === "loft") out.push(...f.sections);
  if (f.type === "splitFace" && f.sketch) out.push(f.sketch);
  return out;
}
