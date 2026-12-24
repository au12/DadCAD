// Feature definitions: defaults, form fields and pick behaviour for every modeling tool.
import { BEARINGS, DOWELS, FITS, INSERTS, MAGNETS, BLOCK_MAGNETS, NUTS, SELF_TAP } from "../core/fasteners";
import { BOARDS, LIBRARY_KINDS, SCREW_LENGTHS, defaultSize, sizeLabel, type LibraryKind } from "../core/library";
import type { App } from "../app";
import { evaluate, fmtBare, trimNum, wrapDeg, wrapTurn, type Units } from "../core/expr";
import { findRegions, type Region } from "../core/regions";
import { holePositions } from "../core/holepattern";
import { THREADS, closestThread, tapDrill, minorDiameter } from "../core/threads";
import type {
  BoolOp, ConstructFeature, ConstructKind, Feature, FeatureType, GeoRef, PlaneDef, PrimitiveShape, SketchFeature, ThreadSpec, V2, Vec3,
} from "../core/types";
import { CONSTRUCT_PREFIX, CONSTRUCT_SHAPE, STD_PLANES, constructsUsedBy, fillStamp, isConstructId, uid } from "../core/types";
import { planeFromNormal, toLocal } from "../core/vec";
import type { Pick, PickFilter } from "../view/viewport";
import { h, icon, clear } from "./dom";
import { numBox } from "./keypad";
import { holeDiagram, type DiagramField } from "./holediagram";
import { gearPicture, hingePicture, knurlPicture, snapPicture, threadPicture, type PicField } from "./pictures";
import { ALLOWED_STRAIN, snapStrain } from "../kernel/generators";
import { scadParams } from "../core/scad";

// ------------------------------------------------------------------ field model
export type Field =
  /** `diagram`: which line of the tool's picture this size is (shown there, by its line, rather than as a row) */
  | { kind: "expr"; key: string; label: string; unit?: "len" | "angle" | "count"; signed?: boolean; show?: (f: any) => boolean; step?: number; hint?: string; diagram?: string;
      /** a slider under the box between these (an OpenSCAD Customizer range) */ min?: number; max?: number }
  /** the Hole tool's sizes as a picture (the expr fields with a `diagram` role are shown in it, not as rows) */
  | { kind: "holeDiagram" }
  /** another tool's sizes as a picture, the same way (pictures.ts) */
  | { kind: "picture"; which: "knurl" | "gear" | "hinge" | "snapfit"; show?: (f: any) => boolean }
  | { kind: "segment"; key: string; label?: string; options: { value: any; label: string; icon?: string }[]; show?: (f: any) => boolean; onChange?: (f: any, app: App) => void }
  | { kind: "select"; key: string; label: string; options: (f: any, app: App) => { value: string; label: string }[]; show?: (f: any) => boolean; onChange?: (f: any, app: App) => void }
  | { kind: "toggle"; key: string; label: string; show?: (f: any) => boolean; onChange?: (f: any, app: App) => void }
  | { kind: "text"; key: string; label: string; multiline?: boolean; show?: (f: any) => boolean }
  | { kind: "vec"; key: string; label: string; n: 2 | 3; unit?: "len"; show?: (f: any) => boolean }
  /** `anyOf`: other pick fields that do for this one (a fillet's edges, faces or whole bodies: any one of them is enough) */
  | { kind: "pick"; key: string; label: string; filter: PickFilter; multi: boolean; what: string; show?: (f: any) => boolean; anyOf?: string[] }
  /** `picture`: its major Ø, pitch and clearance drawn on a few turns of the thread (the Thread tool) */
  | { kind: "thread"; key: string; show?: (f: any) => boolean; picture?: boolean }
  | { kind: "holePoints"; key: string }
  | { kind: "note"; text: (f: any, app: App) => string; show?: (f: any) => boolean }
  | { kind: "color"; key: string; label: string; show?: (f: any) => boolean }
  | { kind: "sketchChips"; key: string; label: string; options: (f: any, app: App) => SketchFeature[]; show?: (f: any) => boolean };

export interface FeatureDef {
  type: FeatureType;
  label: string;
  icon: string;
  help: string;
  create: (app: App, opt?: any) => Feature | null;
  fields: (f: any, app: App) => Field[];
  onPick?: (f: any, app: App, field: string, p: Pick) => Promise<void> | void;
  /** open Parameters straight away: the tool's main choice isn't on the model (Paint's colour) */
  openParams?: boolean;
}

const LEN = (u: Units, mm: number) => (u === "in" ? trimNum(mm / 25.4, 3) : trimNum(mm, 2));
/** opened from a tapped face: put the new thing where the face was tapped rather than at the plane's origin */
/** a pattern's starting spacing: the picked body's size along that way and a gap, so the copies don't overlap */
function patternStep(app: App, ax: "x" | "y"): string {
  const ids = app.selectedBodies(); let w = 0;
  for (const id of ids) { const b = app.vp.bodyBox(id); if (b) w = Math.max(w, ax === "x" ? b.max.x - b.min.x : b.max.y - b.min.y); }
  return LEN(app.doc.units, w > 0 ? Math.ceil(w + 5) : 25);
}
function tappedOffset(app: App, pl: PlaneDef | null, size = 20): [string, string] {
  const p = app.selection[0];
  if (!pl && app.bodyIds().length) {
    // nothing picked to put it on: beside what's there, on the ground — not buried in the part at the origin
    const sb = app.vp.sceneBox(), u = app.doc.units;
    if (!sb.isEmpty()) {
      const x = sb.max.x + 10 + size / 2, y = (sb.min.y + sb.max.y) / 2;
      const r = (v: number) => (u === "in" ? trimNum(v / 25.4, 2) : String(Math.round(v)));
      return [r(x), r(y)];
    }
  }
  if (!pl || p?.kind !== "face") return ["0", "0"];
  const l = toLocal(pl, p.point), u = app.doc.units;
  return [l[0], l[1]].map((x) => (u === "in" ? trimNum(x / 25.4, 3) : trimNum(x, 2))) as [string, string];
}

const OPS: { value: BoolOp; label: string }[] = [
  { value: "new", label: "New body" }, { value: "join", label: "Join" }, { value: "cut", label: "Cut" }, { value: "intersect", label: "Intersect" },
];
/** an extrusion can also be left to work it out: new, joined or cut by where it goes */
const EXTRUDE_OPS: { value: BoolOp | "auto"; label: string }[] = [{ value: "auto", label: "Auto" }, ...OPS];
const AUTO_SAYS: Record<string, string> = { new: "it touches nothing, so it's a new body", join: "it's joined to the body it comes out of", cut: "it cuts into the part" };
const AXES = [{ value: "X", label: "X" }, { value: "Y", label: "Y" }, { value: "Z", label: "Z" }];
const PLANES3 = [{ value: "XY", label: "XY" }, { value: "XZ", label: "XZ" }, { value: "YZ", label: "YZ" }];

// ------------------------------------------------------------------ construction geometry
/** the construction tools, as the Construct menu lists them */
export const CONSTRUCT_TOOLS: { kind: ConstructKind; label: string; icon: string; group: "Planes" | "Axes" | "Points"; help: string }[] = [
  { kind: "offsetPlane", label: "Offset Plane", icon: "cPlaneOffset", group: "Planes", help: "A plane a set distance from a flat face, an origin plane or another construction plane — to sketch on, mirror across or split along." },
  { kind: "anglePlane", label: "Plane at Angle", icon: "cPlaneAngle", group: "Planes", help: "A plane hinged on an edge or axis, turned to an angle — for sloped faces, angled cuts and features that lean." },
  { kind: "midPlane", label: "Midplane", icon: "cPlaneMid", group: "Planes", help: "A plane exactly halfway between two flat faces or planes (or splitting the angle between them) — ideal for mirroring." },
  { kind: "pointsPlane", label: "Plane Through 3 Points", icon: "cPlane3", group: "Planes", help: "A plane through three corners or points — for sketching on a slope that no face lies on." },
  { kind: "tangentPlane", label: "Tangent Plane", icon: "cPlaneTangent", group: "Planes", help: "A flat plane touching a round face (a shaft or a hole), turned round it by an angle — for flats, labels and side holes on round parts." },
  { kind: "lineAxis", label: "Axis Along Edge / Hole", icon: "cAxis", group: "Axes", help: "An axis along a straight edge, or down the middle of a hole, shaft or round edge — to pattern or turn things round." },
  { kind: "pointsAxis", label: "Axis Through 2 Points", icon: "cAxis2", group: "Axes", help: "An axis through two corners or points." },
  { kind: "normalAxis", label: "Axis Square to Face", icon: "cAxisNormal", group: "Axes", help: "An axis standing straight out of a face or plane, where you tap it (or through a point you pick)." },
  { kind: "planesAxis", label: "Axis Where Planes Meet", icon: "cAxisPlanes", group: "Axes", help: "An axis along the line where two planes or flat faces meet." },
  { kind: "point", label: "Point", icon: "cPoint", group: "Points", help: "A point at a corner, at the middle of an edge, or at the centre of a round edge — to build planes and axes from." },
  { kind: "midPoint", label: "Midpoint", icon: "cPointMid", group: "Points", help: "A point halfway between two corners or points." },
];
export const constructTool = (k: ConstructKind) => CONSTRUCT_TOOLS.find((t) => t.kind === k)!;
const SHAPE_NAME = { plane: "Plane", axis: "Axis", point: "Point" } as const;
/** a name for a new construction feature: Plane 1, Axis 2… */
export function constructName(app: App, kind: ConstructKind): string {
  const shape = CONSTRUCT_SHAPE[kind];
  return `${SHAPE_NAME[shape]} ${app.doc.features.filter((x) => x.type === "construct" && CONSTRUCT_SHAPE[x.kind] === shape).length + 1}`;
}
/** construction features that come before this one in the timeline (what it can be built on), of one shape */
export function constructsBefore(app: App, f: Feature | null, shape?: "plane" | "axis" | "point"): ConstructFeature[] {
  const all = app.doc.features;
  const i = f ? all.findIndex((x) => x.id === f.id) : -1;
  const pool = i >= 0 ? all.slice(0, i) : app.activeFeatures();
  // (a deleted one stays on offer only to the step still using it)
  const uses = f ? constructsUsedBy(f) : [];
  return pool.filter((x): x is ConstructFeature => x.type === "construct" && !x.suppressed && (!x.removed || uses.includes(x.id)) && (!shape || CONSTRUCT_SHAPE[x.kind] === shape));
}
/** a plane choice (Mirror, Split): the three origin planes, plus any construction planes */
function planeChoice(key: string, label: string): Field {
  return { kind: "select", key, label, options: (f, app) => [...PLANES3.map((o) => ({ value: o.value, label: `${o.label} plane` })), ...constructsBefore(app, f, "plane").map((c) => ({ value: c.id, label: c.name }))] };
}
/** an axis choice (Pattern, Move): X / Y / Z, plus any construction axes */
function axisChoice(key: string, label: string, extra: { value: string; label: string }[] = [], show?: (f: any) => boolean): Field {
  return { kind: "select", key, label, show, options: (f, app) => [...extra, ...AXES.map((o) => ({ value: o.value, label: `${o.label} axis` })), ...constructsBefore(app, f, "axis").map((c) => ({ value: c.id, label: c.name }))] };
}
/** a point choice (Move's pivot, a circular pattern's centre): typed coordinates, or a construction point */
function pointChoice(key: string, label: string, show: (f: any) => boolean): Field {
  return { kind: "select", key, label, show, options: (f, app) => [{ value: "", label: "Typed X, Y, Z" }, ...constructsBefore(app, f, "point").map((c) => ({ value: c.id, label: c.name }))],
    onChange: (f) => { if (!f[key]) delete f[key]; } };
}
/** a construction plane / axis / point picked before the tool was opened */
function selectedConstruct(app: App, shape: "plane" | "axis" | "point"): string | undefined {
  const p = app.selection.find((x) => x.kind === "construct" && x.shape === shape);
  return p?.kind === "construct" ? p.id : undefined;
}

/** a tap as something a construction feature can be built on (null: not a kind that field takes) */
export function geoFromPick(app: App, p: Pick, filter: PickFilter): GeoRef | null {
  switch (p.kind) {
    case "stdPlane": return filter === "plane" || filter === "surface" ? { kind: "std", name: p.name } : null;
    case "construct":
      if ((filter === "plane" || filter === "surface") && p.shape === "plane") return { kind: "construct", id: p.id };
      if (filter === "line" && p.shape === "axis") return { kind: "construct", id: p.id };
      if (filter === "point" && p.shape === "point") return { kind: "construct", id: p.id };
      return null;
    case "face":
      if (filter === "plane" && p.faceType !== "PLANE") return null;
      if (filter === "cylFace" && p.faceType !== "CYLINDRE") return null;
      if (filter === "point") return null;
      return { kind: "face", body: p.body, p: p.point.map((v) => +v.toFixed(5)) as Vec3, n: p.normal };
    case "edge":
      return filter === "line" || filter === "point" ? { kind: "edge", body: p.body, p: app.edgeMidPoint(p) } : null;
    case "vertex": return filter === "point" ? { kind: "vertex", body: p.body, p: p.point } : null;
  }
  return null;
}
/** what a construction input is, in a word or two */
export function describeGeo(app: App, r: GeoRef | null | undefined): string {
  if (!r) return "None yet";
  switch (r.kind) {
    case "std": return `${r.name} plane`;
    case "stdAxis": return `${r.name} axis`;
    case "origin": return "The origin";
    case "face": return `A face of ${app.bodyName(r.body)}`;
    case "edge": return `An edge of ${app.bodyName(r.body)}`;
    case "vertex": return `A corner of ${app.bodyName(r.body)}`;
    case "construct": return app.feature(r.id)?.name ?? "Construction (gone)";
  }
}
/** quick choices for an input that aren't on the model to tap: origin axes / planes, the origin, construction geometry */
export function geoChoices(app: App, f: ConstructFeature, filter: PickFilter): { label: string; ref: GeoRef }[] {
  const out: { label: string; ref: GeoRef }[] = [];
  if (filter === "line") for (const a of ["X", "Y", "Z"] as const) out.push({ label: `${a} axis`, ref: { kind: "stdAxis", name: a } });
  if (filter === "plane" || filter === "surface") for (const a of ["XY", "XZ", "YZ"] as const) out.push({ label: `${a} plane`, ref: { kind: "std", name: a } });
  if (filter === "point") out.push({ label: "Origin", ref: { kind: "origin" } });
  const shape = filter === "line" ? "axis" : filter === "point" ? "point" : filter === "plane" || filter === "surface" ? "plane" : null;
  if (shape) for (const c of constructsBefore(app, f, shape)) if (c.id !== f.id) out.push({ label: c.name, ref: { kind: "construct", id: c.id } });
  return out;
}
const sameGeo = (a: GeoRef | null | undefined, b: GeoRef) => !!a && JSON.stringify(a) === JSON.stringify(b);
export { sameGeo };

/** the inputs each construction tool takes, in order */
function constructInputs(kind: ConstructKind): { label: string; filter: PickFilter; what: string; optional?: boolean }[] {
  const plane = (label: string, what: string) => ({ label, filter: "plane" as PickFilter, what });
  const pt = (label: string, what: string, optional = false) => ({ label, filter: "point" as PickFilter, what, optional });
  switch (kind) {
    case "offsetPlane": return [plane("From", "a flat face or a plane")];
    case "anglePlane": return [{ label: "Hinge", filter: "line", what: "an edge or axis to hinge it on" }];
    case "midPlane": return [plane("First", "the first flat face or plane"), plane("Second", "the second flat face or plane")];
    case "pointsPlane": return [pt("Point 1", "a corner or point"), pt("Point 2", "a second corner or point"), pt("Point 3", "a third corner or point")];
    case "tangentPlane": return [{ label: "Round face", filter: "cylFace", what: "a round face (a shaft or a hole)" }];
    case "lineAxis": return [{ label: "Along", filter: "line", what: "a straight edge, a hole or a shaft" }];
    case "pointsAxis": return [pt("Point 1", "a corner or point"), pt("Point 2", "a second corner or point")];
    case "normalAxis": return [{ label: "Square to", filter: "surface", what: "a face or a plane" }, pt("Through", "a point for it to pass through (optional)", true)];
    case "planesAxis": return [plane("First", "the first flat face or plane"), plane("Second", "the second flat face or plane")];
    case "point": return [pt("At", "a corner, an edge or a round edge")];
    case "midPoint": return [pt("Point 1", "a corner or point"), pt("Point 2", "a second corner or point")];
  }
}

function lastSketch(app: App): SketchFeature | undefined {
  const fs = app.activeFeatures();
  for (let i = fs.length - 1; i >= 0; i--) if (fs[i].type === "sketch" && !fs[i].suppressed) return fs[i] as SketchFeature;
}
/** The shapes picked in the model (all from one sketch), else every top-level shape of the latest sketch. */
function profileToUse(app: App): { sk: SketchFeature; seeds: V2[] } | undefined {
  const picked = app.selection.filter((p) => p.kind === "profile") as Extract<Pick, { kind: "profile" }>[];
  const sk = picked.length ? app.feature(picked[0].sketch) as SketchFeature | undefined : undefined;
  if (sk) return { sk, seeds: picked.filter((p) => p.sketch === sk.id).map((p) => [p.seed[0], p.seed[1]] as V2) };
  const last = lastSketch(app);
  return last && { sk: last, seeds: defaultSeeds(last) };
}
/** Top-level regions (not islands sitting in another region's hole) — the usual intent. */
export function defaultSeeds(sk: SketchFeature): V2[] {
  const regions = findRegions(sk);
  const inHole = (r: Region) => regions.some((o) => o !== r && o.holes.some((hh) => regionsInside(r.seed, hh.poly)));
  return regions.filter((r) => !inHole(r)).map((r) => r.seed);
}
function regionsInside(p: V2, poly: V2[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function threadSpecDefault(app: App): ThreadSpec {
  return { standard: app.doc.units === "in" ? "UNC" : "ISO", label: app.doc.units === "in" ? "1/4-20 UNC" : "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false };
}

/** an OpenSCAD file's step: its Customizer values, laid out as the file asks (ranges as sliders, lists as menus) */
function scadFields(f: any): Field[] {
  let params: ReturnType<typeof scadParams> = [];
  try { params = scadParams(f.source); } catch { /* shown as the step's error */ }
  const out: Field[] = [];
  let group: string | undefined;
  for (const p of params) {
    if (p.group && p.group !== group) { group = p.group; const g = p.group; out.push({ kind: "note", text: () => g }); }
    const label = p.description ? `${p.description} (${p.name})` : p.name;
    if (typeof p.value === "number") {
      if (p.options?.length) out.push({ kind: "select", key: `vars.${p.name}`, label, options: () => p.options!.map((o) => ({ value: String(o.value), label: o.label })) });
      else out.push({ kind: "expr", key: `vars.${p.name}`, label, unit: "count", signed: true, step: p.step, min: p.min, max: p.max });
    } else if (typeof p.value === "boolean") out.push({ kind: "toggle", key: `opts.${p.name}`, label });
    else if (typeof p.value === "string") {
      if (p.options?.length) out.push({ kind: "select", key: `opts.${p.name}`, label, options: () => p.options!.map((o) => ({ value: String(o.value), label: o.label })) });
      else out.push({ kind: "text", key: `opts.${p.name}`, label });
    }
  }
  if (!params.length) out.push({ kind: "note", text: () => "This file has no Customizer settings — edit the file and import it again to change it." });
  else out.push({ kind: "note", text: () => "Type one of the part's variables into any number to drive it from Variables." });
  return out;
}

export const FEATURES: Record<string, FeatureDef> = {
  scad: {
    type: "scad", label: "OpenSCAD", icon: "file",
    help: "An imported OpenSCAD file, made into a real solid. Change its Customizer settings here.",
    create: () => null,
    fields: (f) => scadFields(f),
    openParams: true,
  },
  construct: {
    type: "construct", label: "Construction", icon: "cPlaneOffset",
    help: "A construction plane, axis or point: a reference to sketch on, mirror across, split along, or pattern and turn things round. It isn't part of the solid.",
    create: (app, kind: ConstructKind = "offsetPlane") => {
      const f: ConstructFeature = { id: uid(CONSTRUCT_PREFIX), name: "", type: "construct", kind, refs: [], visible: true };
      const ins = constructInputs(kind);
      f.refs = ins.map(() => null);
      if (kind === "offsetPlane") f.distance = LEN(app.doc.units, 10);
      if (kind === "anglePlane") f.angle = "45";
      if (kind === "tangentPlane") f.angle = "0";
      // what was picked before opening the tool fills its inputs, in order
      let i = 0;
      for (const p of app.selection) {
        while (i < ins.length && f.refs[i]) i++;
        if (i >= ins.length) break;
        const r = geoFromPick(app, p, ins[i].filter);
        if (r) f.refs[i++] = r;
      }
      return f;
    },
    fields: (f: ConstructFeature) => {
      const out: Field[] = constructInputs(f.kind).map((x, i) => ({ kind: "pick", key: `refs.${i}`, label: x.label, filter: x.filter, multi: false, what: x.optional ? x.what.replace(" (optional)", "") + " (optional)" : x.what }));
      if (f.kind === "offsetPlane") out.push({ kind: "expr", key: "distance", label: "Distance", unit: "len", signed: true });
      if (f.kind === "anglePlane" || f.kind === "tangentPlane") out.push({ kind: "expr", key: "angle", label: f.kind === "anglePlane" ? "Angle" : "Turned round", unit: "angle", signed: true });
      if (CONSTRUCT_SHAPE[f.kind] === "plane") out.push({ kind: "toggle", key: "flip", label: "Flip (face the other way)" });
      return out;
    },
  },
  extrude: {
    type: "extrude", label: "Extrude", icon: "extrude",
    help: "Pull a closed sketch shape into 3D. Tap shapes in the sketch to include or exclude them.",
    create: (app) => {
      const use = profileToUse(app);
      if (!use) { app.toast("Draw a sketch first — tap Sketch", "warn"); return null; }
      const { sk, seeds } = use;
      return { id: uid("f"), name: "", type: "extrude", profile: { sketch: sk.id, seeds }, mode: "one", distance: LEN(app.doc.units, 10), distance2: LEN(app.doc.units, 5), taper: "0", flip: false, op: "auto", targets: [] } as Feature;
    },
    fields: () => [
      { kind: "pick", key: "profile", label: "Profile", filter: "profile", multi: true, what: "shapes" },
      { kind: "segment", key: "op", options: EXTRUDE_OPS as any, onChange: (f, app) => { const sk = app.feature(f.profile.sketch) as SketchFeature | undefined; if (sk?.plane.label === "face" && f.op !== "auto") f.flip = f.op === "cut"; } },
      { kind: "note", show: (f) => f.op === "auto", text: (f, app) => { const o = app.status.get(f.id)?.autoOp; return o ? `Auto: ${AUTO_SAYS[o]}. Pull it out of a face to add, push it in to cut.` : "Auto: pull it out of a face to add, push it in to cut — or out in the open, a new body."; } },
      { kind: "expr", key: "distance", label: "Distance", unit: "len", signed: true },
      { kind: "segment", key: "mode", label: "Direction", options: [{ value: "one", label: "One side" }, { value: "symmetric", label: "Symmetric" }, { value: "two", label: "Two sides" }] },
      { kind: "expr", key: "distance2", label: "Other side", unit: "len", show: (f) => f.mode === "two" },
      { kind: "toggle", key: "flip", label: "Flip direction", show: (f) => f.mode === "one" },
      { kind: "pick", key: "targets", label: "Bodies", filter: "body", multi: true, what: "bodies (optional)", show: (f) => f.op !== "new" },
    ],
  },
  revolve: {
    type: "revolve", label: "Revolve", icon: "revolve",
    help: "Spin a sketch shape around an axis — great for knobs, spools and bottles.",
    create: (app) => {
      const use = profileToUse(app);
      if (!use) { app.toast("Draw a sketch first — tap Sketch", "warn"); return null; }
      const { sk, seeds } = use;
      return { id: uid("f"), name: "", type: "revolve", profile: { sketch: sk.id, seeds }, axis: "Y", angle: "360", op: app.bodyIds().length ? "join" : "new", targets: [] } as Feature;
    },
    fields: () => [
      { kind: "pick", key: "profile", label: "Profile", filter: "profile", multi: true, what: "shapes" },
      { kind: "select", key: "axis", label: "Axis", options: (f, app) => {
        const sk = app.feature(f.profile.sketch) as SketchFeature | undefined;
        const lines = sk ? sk.entities.filter((e) => e.kind === "line" && !["axX", "axY"].includes(e.id)) : [];
        return [{ value: "X", label: "Sketch X axis" }, { value: "Y", label: "Sketch Y axis" }, ...lines.map((l, i) => ({ value: l.id, label: `${(l as any).construction ? "Construction line" : "Line"} ${i + 1}` })),
          ...constructsBefore(app, f, "axis").map((c) => ({ value: c.id, label: c.name }))];
      } },
      { kind: "expr", key: "angle", label: "Angle", unit: "angle", signed: true },
      { kind: "segment", key: "op", options: OPS },
    ],
  },
  primitive: {
    type: "primitive", label: "Shape", icon: "box",
    help: "Drop a ready-made solid. Tap a face or plane to place it there.",
    create: (app, shape: PrimitiveShape = "box") => {
      const u = app.doc.units;
      const p: Record<PrimitiveShape, Record<string, string>> = {
        box: { width: LEN(u, 20), depth: LEN(u, 20), height: LEN(u, 20), radius: "0" },
        cylinder: { diameter: LEN(u, 20), height: LEN(u, 20) },
        tube: { diameter: LEN(u, 20), inner: LEN(u, 14), height: LEN(u, 20) },
        sphere: { diameter: LEN(u, 20) },
        cone: { diameter: LEN(u, 20), top: "0", height: LEN(u, 20) },
        torus: { diameter: LEN(u, 30), tube: LEN(u, 8) },
        prism: { diameter: LEN(u, 20), sides: "6", height: LEN(u, 10) },
        wedge: { width: LEN(u, 20), depth: LEN(u, 20), height: LEN(u, 15) },
      };
      const sel = app.selectedPlane();
      return { id: uid("f"), name: "", type: "primitive", shape, params: p[shape], plane: sel ?? STD_PLANES.XY, offset: [...tappedOffset(app, sel), "0"], rotate: "0", centered: false, op: app.bodyIds().length && sel ? "join" : "new", targets: [] } as Feature;
    },
    fields: (f) => {
      const names: Record<string, string> = { width: "Width", depth: "Depth", height: "Height", diameter: "Diameter", inner: "Inner Ø", top: "Top Ø", tube: "Tube Ø", sides: "Sides", radius: "Corner radius" };
      return [
        { kind: "segment", key: "shape", options: (["box", "cylinder", "tube", "sphere", "cone", "torus", "prism", "wedge"] as const).map((s) => ({ value: s, label: "", icon: s === "box" ? "box" : s })), onChange: (ff, app) => { const d = FEATURES.primitive.create(app, ff.shape) as any; ff.params = d.params; } },
        ...Object.keys(f.params).map((k) => ({ kind: "expr", key: `params.${k}`, label: names[k] ?? k, unit: k === "sides" ? "count" : "len" }) as Field),
        { kind: "pick", key: "plane", label: "Placed on", filter: "plane", multi: false, what: "a face or plane" },
        { kind: "vec", key: "offset", label: "Offset (X, Y, up)", n: 3, unit: "len" },
        { kind: "expr", key: "rotate", label: "Rotate", unit: "angle", signed: true },
        { kind: "toggle", key: "centered", label: "Centre on plane" },
        { kind: "segment", key: "op", options: OPS },
      ];
    },
  },
  fillet: {
    type: "fillet", label: "Fillet", icon: "fillet",
    help: "Round over edges. Tap edges to add them; tap again to remove. Or round every edge of a face, or of a whole body, in one tap — edges too small for the size are skipped.",
    create: (app, opt) => edgeSetFeature(app, "fillet", { radius: LEN(app.doc.units, 2) }, opt),
    fields: () => [...edgeSetFields("radius", "Radius"),
      { kind: "toggle", key: "variable", label: "Radius changes along the edge", onChange: (f) => { if (f.variable && !f.radius2) f.radius2 = f.radius; } },
      { kind: "expr", key: "radius2", label: "Radius at the other end", unit: "len", show: (f) => !!f.variable },
      { kind: "note", text: () => "Each edge goes evenly from the first radius at one end to this one at the other.", show: (f) => !!f.variable },
      { kind: "toggle", key: "chamferBelow", label: "Chamfer the edges underneath", show: (f) => !f.variable, onChange: (f, app) => { if (f.chamferBelow) f.chamferBelow = app.printCheck.downAt(f); else delete f.chamferBelow; } },
      { kind: "note", text: () => "Edges facing down as it prints get a 45° chamfer the same size instead — a round's underside needs support, a chamfer doesn't.", show: (f) => !!f.chamferBelow && !f.variable },
    ],
  },
  chamfer: {
    type: "chamfer", label: "Chamfer", icon: "chamfer",
    help: "Bevel edges — the 3D-printing-friendly alternative to fillets on overhangs. Tap edges, or bevel every edge of a face or a whole body in one tap.",
    create: (app, opt) => edgeSetFeature(app, "chamfer", { distance: LEN(app.doc.units, 1) }, opt),
    fields: () => [...edgeSetFields("distance", "Distance"),
      { kind: "toggle", key: "unequal", label: "Two distances", onChange: (f) => { if (f.unequal && !f.distance2) f.distance2 = f.distance; } },
      { kind: "expr", key: "distance2", label: "Second distance", unit: "len", show: (f) => !!f.unequal },
      { kind: "pick", key: "face", label: "First distance along", filter: "face", multi: false, what: "the face the first distance runs along", show: (f) => !!f.unequal },
    ],
  },
  shell: {
    type: "shell", label: "Shell", icon: "shell",
    help: "Hollow a body out. Tap the faces that should be open (e.g. the top of a box).",
    create: (app) => {
      const faces = app.selectedFaces();
      return { id: uid("f"), name: "", type: "shell", body: faces[0]?.body ?? app.bodyIds()[0] ?? "", faces, thickness: LEN(app.doc.units, 2) } as Feature;
    },
    fields: () => [
      { kind: "pick", key: "faces", label: "Open faces", filter: "face", multi: true, what: "faces to remove" },
      { kind: "expr", key: "thickness", label: "Wall", unit: "len" },
    ],
  },
  hole: {
    type: "hole", label: "Hole", icon: "hole",
    help: "Tap a flat face to drop holes. Plain, counterbored, countersunk or threaded.",
    create: (app) => {
      const u = app.doc.units;
      const f = { id: uid("f"), name: "", type: "hole", plane: null as any, points: [], kind: "simple", fit: "exact", diameter: LEN(u, 5), depth: LEN(u, 10), through: true, cbDiameter: LEN(u, 9), cbDepth: LEN(u, 3), csDiameter: LEN(u, 10), csAngle: "90", tapped: false, thread: threadSpecDefault(app), targets: [] } as any;
      const sel = app.selection[0];
      if (sel?.kind === "face" && sel.faceType === "PLANE") {
        f.plane = app.planeFromPick(sel);
        if (f.plane) { const l = toLocal(f.plane, sel.point); f.points = [[trimNum(l[0], 3), trimNum(l[1], 3)].map((x) => u === "in" ? trimNum(+x / 25.4, 4) : x)]; }
      }
      return f;
    },
    fields: () => [
      { kind: "holePoints", key: "points" },
      { kind: "select", key: "kind", label: "Kind", options: () => HOLE_KINDS.map((k) => ({ value: k.value, label: k.label })), onChange: (f) => setHoleKind(f) },
      { kind: "select", key: "screwSize", label: "Screw", show: (f) => f.kind === "selfTap" || f.kind === "lobes", options: () => SELF_TAP.map((x) => ({ value: x.label, label: `${x.label} — pilot Ø${x.pilot}` })), onChange: (f) => setSelfTap(f, f.screwSize) },
      { kind: "select", key: "magnetSize", label: "Magnet (Ø × thick)", show: (f) => f.kind === "magnet", options: () => MAGNETS.map((x) => ({ value: x.label, label: `${x.label} mm` })), onChange: (f) => setMagnet(f, f.magnetSize) },
      { kind: "select", key: "bearingSize", label: "Bearing", show: (f) => f.kind === "bearing", options: () => BEARINGS.map((x) => ({ value: x.label, label: `${x.label} — ${x.d}×${x.D}×${x.B}` })), onChange: (f) => setBearing(f, f.bearingSize) },
      { kind: "select", key: "dowelSize", label: "Dowel pin", show: (f) => f.kind === "dowel", options: () => DOWELS.map((x) => ({ value: String(x), label: `Ø${x} mm` })), onChange: (f) => setDowel(f, f.dowelSize) },
      { kind: "select", key: "blockSize", label: "Magnet (L × W × thick)", show: (f) => f.kind === "blockMagnet", options: () => BLOCK_MAGNETS.map((x) => ({ value: x.label, label: `${x.label} mm` })), onChange: (f) => setBlockMagnet(f, f.blockSize) },
      { kind: "expr", key: "ribs", label: "Ribs", unit: "count", show: (f) => f.kind === "crushRibs" },
      { kind: "expr", key: "slotLength", label: "Slot length (centre to centre)", unit: "len", show: (f) => f.kind === "slot" },
      { kind: "expr", key: "slotAngle", label: "Slot turned", unit: "angle", signed: true, show: (f) => f.kind === "slot" },
      { kind: "expr", key: "slotAngle", label: "Turned on the face", unit: "angle", signed: true, show: (f) => f.kind === "square" || f.kind === "blockMagnet" },
      { kind: "select", key: "insertSize", label: "Heat-set insert", show: (f) => f.kind === "insert", options: () => INSERTS.map((i) => ({ value: i.label, label: `${i.label} — hole Ø${i.hole}, ${i.length} mm long` })), onChange: (f) => setInsert(f, f.insertSize) },
      { kind: "select", key: "nutSize", label: "Nut", show: (f) => f.kind === "nutTrap", options: () => NUTS.map((n) => ({ value: n.label, label: `${n.label} hex nut — ${n.af} mm across flats` })), onChange: (f) => setNut(f, f.nutSize) },
      { kind: "toggle", key: "tapped", label: "Threaded (tapped)", show: (f) => f.kind === "simple" || f.kind === "counterbore" || f.kind === "countersink" },
      { kind: "thread", key: "thread", show: (f) => f.tapped },
      // (its sizes: the hole drawn in section, each size's value beside its line)
      { kind: "holeDiagram" },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Diameter", unit: "len", show: (f) => !f.tapped && ["simple", "counterbore", "countersink", "slot"].includes(f.kind) },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Part Ø (what's pressed in)", unit: "len", show: (f) => f.kind === "crushRibs" || f.kind === "hexPress" },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Pilot Ø", unit: "len", show: (f) => f.kind === "selfTap" || f.kind === "lobes" },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Pin Ø (what's pressed in)", unit: "len", show: (f) => f.kind === "square" },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Pocket Ø", unit: "len", show: (f) => f.kind === "magnet" || f.kind === "dowel" },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Hole through Ø (clears the inner race)", unit: "len", show: (f) => f.kind === "bearing" },
      { kind: "expr", diagram: "headD", key: "cbDiameter", label: "Seat Ø", unit: "len", show: (f) => f.kind === "bearing" },
      { kind: "expr", diagram: "headDepth", key: "cbDepth", label: "Seat depth", unit: "len", show: (f) => f.kind === "bearing" },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Hole Ø (for the insert)", unit: "len", show: (f) => f.kind === "insert" },
      { kind: "expr", diagram: "bore", key: "diameter", label: "Bolt hole Ø", unit: "len", show: (f) => f.kind === "nutTrap" },
      { kind: "expr", diagram: "headD", key: "nutAF", label: "Nut across flats", unit: "len", show: (f) => f.kind === "nutTrap" },
      { kind: "expr", diagram: "headDepth", key: "nutDepth", label: "Pocket depth", unit: "len", show: (f) => f.kind === "nutTrap" },
      { kind: "segment", key: "fit", label: "Fit", show: (f) => !f.tapped && !["insert", "crushRibs", "hexPress", "selfTap", "bearing", "lobes", "square"].includes(f.kind), options: FITS.map((x) => ({ value: x.value, label: x.label })) },
      { kind: "toggle", key: "through", label: "Through all" },
      { kind: "toggle", key: "embed", label: "Embed: pause the print to drop it in", show: (f) => f.embed || ["nutTrap", "magnet", "bearing", "blockMagnet"].includes(f.kind) || (!f.through && ["dowel", "square", "hexPress"].includes(f.kind)) },
      { kind: "expr", diagram: "depth", key: "depth", label: "Depth", unit: "len", show: (f) => !f.through },
      { kind: "toggle", key: "flat", label: "Flat bottom", show: (f) => !f.through && ["simple", "counterbore", "countersink", "selfTap", "lobes"].includes(f.kind) && !f.tapped },
      { kind: "expr", diagram: "headD", key: "cbDiameter", label: "Counterbore Ø", unit: "len", show: (f) => f.kind === "counterbore" },
      { kind: "expr", diagram: "headDepth", key: "cbDepth", label: "Counterbore depth", unit: "len", show: (f) => f.kind === "counterbore" },
      { kind: "expr", diagram: "headD", key: "csDiameter", label: "Countersink Ø", unit: "len", show: (f) => f.kind === "countersink" },
      { kind: "expr", diagram: "headAngle", key: "csAngle", label: "Countersink angle", unit: "angle", show: (f) => f.kind === "countersink" },
      // (repeats: every placed hole copied in a row, a grid or a ring — roadmap B9)
      { kind: "segment", key: "pattern", label: "Repeat", options: [{ value: "", label: "Once" }, { value: "row", label: "Row" }, { value: "grid", label: "Grid" }, { value: "ring", label: "Ring" }], onChange: (f, app) => setHolePattern(f, app.doc.units) },
      { kind: "expr", key: "patCount", label: "How many", unit: "count", show: (f) => !!f.pattern && f.pattern !== "grid" },
      { kind: "expr", key: "patCount", label: "Across (x)", unit: "count", show: (f) => f.pattern === "grid" },
      { kind: "expr", key: "patCount2", label: "Up (y)", unit: "count", show: (f) => f.pattern === "grid" },
      { kind: "expr", key: "patDx", label: "Step x", unit: "len", signed: true, show: (f) => f.pattern === "row" || f.pattern === "grid" },
      { kind: "expr", key: "patDy", label: "Step y", unit: "len", signed: true, show: (f) => f.pattern === "row" || f.pattern === "grid" },
      { kind: "expr", key: "patCx", label: "Ring centre x", unit: "len", signed: true, show: (f) => f.pattern === "ring" },
      { kind: "expr", key: "patCy", label: "Ring centre y", unit: "len", signed: true, show: (f) => f.pattern === "ring" },
      { kind: "expr", key: "patAngle", label: "Round by", unit: "angle", show: (f) => f.pattern === "ring" },
      { kind: "note", text: (f, app) => holeNote(f, app) },
    ],
  },
  thread: {
    type: "thread", label: "Thread", icon: "thread",
    help: "Turn a round shaft or hole into a real, printable thread. Size is suggested from the diameter.",
    create: (app) => {
      const sel = app.selection.find((p) => p.kind === "face" && p.faceType === "CYLINDRE") as Extract<Pick, { kind: "face" }> | undefined;
      const f = { id: uid("f"), name: "", type: "thread", face: sel ? { body: sel.body, p: sel.point } : null, spec: threadSpecDefault(app), full: true, length: LEN(app.doc.units, 10), offset: "0", chamfer: false } as any;
      if (sel) void suggestThread(app, f, sel);
      return f;
    },
    fields: () => [
      { kind: "pick", key: "face", label: "Round face", filter: "cylFace", multi: false, what: "a shaft or hole" },
      { kind: "thread", key: "spec", picture: true },
      { kind: "toggle", key: "full", label: "Full length" },
      { kind: "expr", key: "length", label: "Length", unit: "len", show: (f) => !f.full },
      { kind: "expr", key: "offset", label: "Start offset", unit: "len", show: (f) => !f.full },
      { kind: "note", text: (f) => f.internalHint == null ? "" : f.internalHint ? "Internal thread (hole): the hole is re-cut to the thread's major diameter, so a matching bolt screws in." : "External thread (shaft): the shaft is re-cut to the thread profile, so a matching nut screws on." },
      { kind: "note", text: () => "Clearance widens holes / shrinks shafts so printed parts actually screw together. 0.1–0.2 mm suits most FDM printers." },
    ],
    onPick: async (f, app, field, p) => { if (field === "face" && p.kind === "face") await suggestThread(app, f, p); },
  },
  move: {
    type: "move", label: "Move", icon: "move",
    help: "Move, rotate or copy bodies.",
    create: (app) => { const pt = selectedConstruct(app, "point"); return { id: uid("f"), name: "", type: "move", bodies: app.selectedBodies(), translate: ["0", "0", "0"], axis: selectedConstruct(app, "axis") ?? "Z", angle: "0", pivot: ["0", "0", "0"], ...(pt ? { pivotPoint: pt } : {}), copy: false } as Feature; },
    fields: (f, app) => [
      { kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "bodies" },
      { kind: "vec", key: "translate", label: "Move X, Y, Z", n: 3, unit: "len" },
      constructsBefore(app, f, "axis").length || isConstructId(f.axis) ? axisChoice("axis", "Rotate about") : { kind: "segment", key: "axis", label: "Rotate about", options: AXES },
      { kind: "expr", key: "angle", label: "Angle", unit: "angle", signed: true },
      ...(constructsBefore(app, f, "point").length || f.pivotPoint ? [pointChoice("pivotPoint", "Pivot", (g) => !isConstructId(g.axis))] : []),
      { kind: "vec", key: "pivot", label: "Pivot point", n: 3, unit: "len", show: (g) => !isConstructId(g.axis) && !g.pivotPoint },
      { kind: "toggle", key: "copy", label: "Keep original (copy)" },
    ],
  },
  pattern: {
    type: "pattern", label: "Pattern", icon: "pattern",
    help: "Repeat bodies in a row, grid or circle.",
    create: (app) => { const ax = selectedConstruct(app, "axis"), pt = selectedConstruct(app, "point"); return { id: uid("f"), name: "", type: "pattern", bodies: app.selectedBodies(), ...(pt ? { centerPoint: pt } : {}), kind: ax || pt ? "circular" : "linear", dir: "X", count: "3", spacing: patternStep(app, "x"), count2: "2", spacing2: patternStep(app, "y"), dir2: "none", axis: ax ?? "Z", center: ["0", "0", "0"], angle: "360", join: true } as Feature; },
    fields: (f, app) => [
      { kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "bodies" },
      { kind: "segment", key: "kind", options: [{ value: "linear", label: "Row / grid" }, { value: "circular", label: "Circular" }] },
      constructsBefore(app, f, "axis").length || isConstructId(f.dir) ? axisChoice("dir", "Direction", [], (g) => g.kind === "linear") : { kind: "segment", key: "dir", label: "Direction", options: AXES, show: (g) => g.kind === "linear" },
      { kind: "expr", key: "count", label: "Count", unit: "count" },
      { kind: "expr", key: "spacing", label: "Spacing", unit: "len", signed: true, show: (f) => f.kind === "linear" },
      constructsBefore(app, f, "axis").length || isConstructId(f.dir2) ? axisChoice("dir2", "Second direction", [{ value: "none", label: "None" }], (g) => g.kind === "linear") : { kind: "segment", key: "dir2", label: "Second direction", options: [{ value: "none", label: "None" }, ...AXES], show: (g) => g.kind === "linear" },
      { kind: "expr", key: "count2", label: "Count", unit: "count", show: (f) => f.kind === "linear" && f.dir2 !== "none" },
      { kind: "expr", key: "spacing2", label: "Spacing", unit: "len", signed: true, show: (f) => f.kind === "linear" && f.dir2 !== "none" },
      constructsBefore(app, f, "axis").length || isConstructId(f.axis) ? axisChoice("axis", "Axis", [], (g) => g.kind === "circular") : { kind: "segment", key: "axis", label: "Axis", options: AXES, show: (g) => g.kind === "circular" },
      ...(constructsBefore(app, f, "point").length || f.centerPoint ? [pointChoice("centerPoint", "Axis through", (g) => g.kind === "circular" && !isConstructId(g.axis))] : []),
      { kind: "vec", key: "center", label: "Axis through", n: 3, unit: "len", show: (g) => g.kind === "circular" && !isConstructId(g.axis) && !g.centerPoint },
      { kind: "expr", key: "angle", label: "Total angle", unit: "angle", show: (f) => f.kind === "circular" },
      { kind: "toggle", key: "join", label: "Join into one body" },
    ],
  },
  mirror: {
    type: "mirror", label: "Mirror", icon: "mirror",
    help: "Mirror bodies across a plane. Model half, mirror the rest.",
    create: (app) => ({ id: uid("f"), name: "", type: "mirror", bodies: app.selectedBodies(), plane: selectedConstruct(app, "plane") ?? "YZ", offset: "0", join: true } as Feature),
    fields: (f, app) => [
      { kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "bodies" },
      constructsBefore(app, f, "plane").length || isConstructId(f.plane) ? planeChoice("plane", "Mirror plane") : { kind: "segment", key: "plane", label: "Mirror plane", options: PLANES3 },
      { kind: "expr", key: "offset", label: "Plane offset", unit: "len", signed: true },
      { kind: "toggle", key: "join", label: "Join with original" },
    ],
  },
  combine: {
    type: "combine", label: "Combine", icon: "combine",
    help: "Join, cut or intersect bodies with each other.",
    create: (app) => { const b = app.selectedBodies(); return { id: uid("f"), name: "", type: "combine", target: b[0] ?? "", tools: b.slice(1), op: "cut", keepTools: false } as Feature; },
    fields: () => [
      { kind: "pick", key: "target", label: "Target body", filter: "body", multi: false, what: "the body to change" },
      { kind: "pick", key: "tools", label: "Tool bodies", filter: "body", multi: true, what: "tool bodies" },
      { kind: "segment", key: "op", options: [{ value: "join", label: "Join" }, { value: "cut", label: "Cut" }, { value: "intersect", label: "Intersect" }] },
      { kind: "toggle", key: "keepTools", label: "Keep tool bodies" },
    ],
  },
  split: {
    type: "split", label: "Split Body", icon: "split",
    help: "Cut a body into separate bodies — along a plane, or into as many pieces as it takes to fit your printer's bed — with pegs, pins, dovetail keys or screws to put it back together.",
    create: (app, opt) => {
      const pl = selectedConstruct(app, "plane");
      const f: any = { id: uid("f"), name: "", type: "split", body: opt?.body ?? app.selectedBodies()[0] ?? app.bodyIds()[0] ?? "", plane: pl ?? "XY", offset: pl ? "0" : LEN(app.doc.units, 5) };
      if (opt?.fitBed) { f.fitBed = true; f.bed = app.bedSize().join("x"); f.connectors = "pegs"; setConnDefaults(f, app); }
      return f as Feature;
    },
    fields: (f, app) => [
      { kind: "pick", key: "body", label: "Body", filter: "body", multi: false, what: "a body" },
      { kind: "segment", key: "fitBed", label: "Cut", options: [{ value: false, label: "Along a plane" }, { value: true, label: "To fit the bed" }],
        onChange: (g, a) => { if (g.fitBed && !g.bed) g.bed = a.bedSize().join("x"); } },
      { kind: "select", key: "bed", label: "Bed size", show: (g) => !!g.fitBed, options: (g, a) => {
        const opts = ["180x180x180", "220x220x250", "256x256x256", "350x350x350"].map((v) => ({ value: v, label: v.replace(/x/g, " × ") + " mm" }));
        const cur = a.bedSize().join("x");
        return opts.some((o) => o.value === cur) ? opts : [{ value: cur, label: cur.replace(/x/g, " × ") + " mm (yours)" }, ...opts];
      } },
      ...(f.fitBed ? [] : [constructsBefore(app, f, "plane").length || isConstructId(f.plane) ? planeChoice("plane", "Plane") : { kind: "segment", key: "plane", label: "Plane", options: PLANES3 } as Field,
        { kind: "expr", key: "offset", label: "Offset", unit: "len", signed: true } as Field]),
      { kind: "select", key: "connectors", label: "Connectors", options: () => [{ value: "none", label: "None" }, { value: "pegs", label: "Pegs" }, { value: "dowels", label: "Dowel holes" }, { value: "keys", label: "Dovetail keys" }, { value: "screws", label: "Screws + heat-set inserts" }],
        onChange: (g, a) => setConnDefaults(g, a) },
      { kind: "expr", key: "connSize", label: "Peg / pin Ø", unit: "len", show: (g) => g.connectors === "pegs" || g.connectors === "dowels" },
      { kind: "expr", key: "connSize", label: "Key length", unit: "len", show: (g) => g.connectors === "keys" },
      { kind: "select", key: "connScrew", label: "Screw", show: (g) => g.connectors === "screws", options: () => INSERTS.map((i) => ({ value: i.label, label: `${i.label} — insert ${i.hole} × ${i.length} mm` })) },
      { kind: "expr", key: "connDepth", label: "Depth into each piece", unit: "len", show: (g) => g.connectors === "pegs" || g.connectors === "dowels" },
      { kind: "expr", key: "connDepth", label: "Key thickness", unit: "len", show: (g) => g.connectors === "keys" },
      { kind: "expr", key: "connCount", label: "How many", unit: "count", show: (g) => g.connectors && g.connectors !== "none" },
      { kind: "expr", key: "connClear", label: "Clearance", unit: "len", step: 0.05, show: (g) => g.connectors && g.connectors !== "none" && g.connectors !== "screws" },
      { kind: "note", show: (g) => g.connectors && g.connectors !== "none", text: (g, a) => connNote(g, a) },
      { kind: "note", show: (g) => !!g.fitBed, text: () => "Cut into equal pieces along each direction that's too big (turned a quarter on the bed if that takes fewer). The first piece stays this body; the rest become new bodies." },
    ],
  },
  splitFace: {
    type: "splitFace", label: "Split Face", icon: "splitFace",
    help: "Draw lines in a sketch, then divide faces along them. The part stays one piece, but each face becomes separate areas you can push, pull or pick on their own.",
    create: (app) => {
      const sk = recentSketches(app)[0];
      if (!sk) { app.toast("Draw the dividing lines in a sketch first — Sketch, on or facing the faces you'll split", "warn"); return null; }
      return { id: uid("f"), name: "", type: "splitFace", faces: app.selectedFaces(), sketch: sk.id } as Feature;
    },
    fields: () => [
      { kind: "pick", key: "faces", label: "Faces", filter: "face", multi: true, what: "faces to split" },
      { kind: "select", key: "sketch", label: "Split along", options: (_f, app) => recentSketches(app).map((s) => ({ value: s.id, label: s.name })) },
      { kind: "note", text: () => "The sketch's lines are pushed straight through along the way the sketch faces, and the faces are divided where they cross." },
    ],
  },
  text: {
    type: "text", label: "Text", icon: "text",
    help: "Emboss or engrave text — labels, names, version numbers. Tap a flat face to put it there, or a round one (a bottle, a knob, a pot) to wrap it round; tap again to move it.",
    create: (app, opt?: { stamp?: boolean }) => {
      const sel = app.selectedPlane();
      // a version stamp: the part's name, revision and date, small and lightly engraved
      if (opt?.stamp) return { id: uid("f"), name: "", type: "text", stamp: true, text: "{name} r{rev} {date}", plane: sel ?? STD_PLANES.XY, offset: tappedOffset(app, sel), size: LEN(app.doc.units, 3.5), depth: LEN(app.doc.units, 0.5), rotate: "0", align: "center", spacing: "0", layout: 2, op: sel && app.bodyIds().length ? "cut" : "new", targets: [] } as Feature;
      return { id: uid("f"), name: "", type: "text", text: "DadCAD", plane: sel ?? STD_PLANES.XY, offset: tappedOffset(app, sel, 44), size: LEN(app.doc.units, 6), depth: LEN(app.doc.units, 0.8), rotate: "0", align: "center", spacing: "0", layout: 2, op: sel && app.bodyIds().length ? "cut" : "new", targets: [] } as Feature;
    },
    fields: () => [
      { kind: "text", key: "text", label: "Text", multiline: true },
      { kind: "segment", key: "op", options: [{ value: "cut", label: "Engrave" }, { value: "join", label: "Emboss" }, { value: "new", label: "New body" }] },
      { kind: "pick", key: "plane", label: "Placed on", filter: "surface", multi: false, what: "a flat or round face, or a plane" },
      { kind: "expr", key: "size", label: "Letter height", unit: "len", step: 0.5 },
      { kind: "expr", key: "depth", label: "Depth", unit: "len", step: 0.2 },
      { kind: "segment", key: "align", label: "Align", options: [{ value: "left", label: "Left" }, { value: "center", label: "Centre" }, { value: "right", label: "Right" }] },
      { kind: "vec", key: "offset", label: "Position X, Y", n: 2, unit: "len", show: (f: any) => !f.wrap },
      { kind: "vec", key: "offset", label: "Position: round (X), along (Y)", n: 2, unit: "len", show: (f: any) => !!f.wrap },
      { kind: "expr", key: "rotate", label: "Rotate", unit: "angle", signed: true, show: (f: any) => !f.wrap },
      { kind: "expr", key: "spacing", label: "Extra letter spacing", unit: "len", signed: true, step: 0.1 },
      { kind: "note", text: (f, app) => textNote(f, app) },
    ],
  },
  library: {
    type: "library", label: "Library part", icon: "libBoard",
    help: "Drop in a real part to design round — a screw, nut, washer, insert, magnet, bearing or a board like a Raspberry Pi. It comes in as a reference body: drawn ghosted, there to measure and fit against, never printed. Boards can stand on standoffs (those are printed).",
    create: (app, opt?: { item?: LibraryKind }) => {
      const sel = app.selectedPlane(), item = opt?.item ?? "board";
      return { id: uid("f"), name: "", type: "library", item, size: defaultSize(item), length: "10", standoffs: item === "board", standoffH: LEN(app.doc.units, 5), plane: sel ?? STD_PLANES.XY, offset: [...tappedOffset(app, sel), "0"], rotate: "0" } as Feature;
    },
    fields: (f) => [
      { kind: "select", key: "size", label: LIBRARY_KINDS.find((k) => k.kind === f.item)?.label ?? "Size", options: (g) => LIBRARY_KINDS.find((k) => k.kind === g.item)!.sizes().map((sz) => ({ value: sz, label: sizeLabel(g.item, sz) })) },
      { kind: "select", key: "length", label: "Length (under the head)", show: (g) => g.item === "screw", options: () => SCREW_LENGTHS.map((l) => ({ value: String(l), label: `${l} mm` })) },
      { kind: "toggle", key: "standoffs", label: "On standoffs (printed, with pilot holes)", show: (g) => g.item === "board" && (BOARDS.find((b) => b.id === g.size)?.holes.length ?? 0) > 0 },
      { kind: "expr", key: "standoffH", label: "Standoff height", unit: "len", show: (g) => g.item === "board" && g.standoffs && (BOARDS.find((b) => b.id === g.size)?.holes.length ?? 0) > 0 },
      { kind: "pick", key: "plane", label: "Placed on", filter: "plane", multi: false, what: "a face or plane" },
      { kind: "note", text: (g) => g.item === "board"
        ? `${BOARDS.find((b) => b.id === g.size)?.note ?? ""} The board is a reference body — ghosted, never exported. ${g.standoffs ? "Its standoffs are real: they join whatever they stand on, each with a pilot hole for the board's screws." : ""}`.trim()
        : g.item === "screw" ? "The head sits on the face and the screw goes in — make its hole round it, then delete or hide it. It's a reference body: never printed." : "A reference body: ghosted, there to fit things round, never printed." },
    ],
  },
  printRound: {
    type: "printRound", label: "Round for printing", icon: "printRound",
    help: "Round a body the way it prints best, in one go: upright edges filleted, edges along faces that point down chamfered at 45° (a fillet there would be an overhang), top edges filleted, and a small chamfer where it sits on the bed against elephant's foot. Set a size to 0 to leave those edges sharp.",
    create: (app, opt?: { bodies?: string[] }) => {
      const u = app.doc.units;
      const bodies = opt?.bodies ?? (app.selectedBodies().length ? app.selectedBodies() : app.bodyIds().length === 1 ? app.bodyIds() : []);
      return { id: uid("f"), name: "", type: "printRound", bodies, vertical: LEN(u, 2), top: LEN(u, 1), bottom: LEN(u, 1), bed: LEN(u, 0.4) } as Feature;
    },
    fields: () => [
      { kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "the bodies to round" },
      { kind: "expr", key: "vertical", label: "Upright edges (fillet)", unit: "len", step: 0.5 },
      { kind: "expr", key: "top", label: "Top edges (fillet)", unit: "len", step: 0.5 },
      { kind: "expr", key: "bottom", label: "Downward edges (45° chamfer)", unit: "len", step: 0.5 },
      { kind: "expr", key: "bed", label: "Edges on the bed (chamfer)", unit: "len", step: 0.1, hint: "against elephant's foot" },
      { kind: "note", text: () => "It works on the part as it sits now — Z is up. Turn it for printing first (Print check) if it'll print another way up. A size of 0 leaves those edges sharp; the bed chamfer at 0 uses the downward chamfer instead." },
    ],
  },
  pressPull: {
    type: "pressPull", label: "Push/Pull", icon: "pressPull",
    help: "Move a flat face in or out, or make a hole or a round post wider or narrower. Positive adds material, negative carves it away: quick resizing without a sketch.",
    create: (app) => {
      const kind = (i: number) => (app.selection.filter((p) => p.kind === "face")[i] as any)?.faceType, faces = app.selectedFaces().filter((_, i) => kind(i) === "PLANE" || kind(i) === "CYLINDRE");
      // (a hole starts a touch wider, a post a touch thinner: the usual reason to be here)
      return { id: uid("f"), name: "", type: "pressPull", faces, distance: faces.length && kind(0) === "CYLINDRE" ? LEN(app.doc.units, -0.2) : LEN(app.doc.units, 5), along: true } as Feature;
    },
    fields: () => [
      { kind: "pick", key: "faces", label: "Faces", filter: "pushFace", multi: true, what: "flat faces, holes or round posts" },
      { kind: "expr", key: "distance", label: "Distance", unit: "len", signed: true, hint: "negative pushes in" },
      { kind: "note", text: () => "Positive pulls the face out, negative pushes it in. A hole gets wider all round by a negative distance, so twice that on its diameter." },
    ],
  },
  draft: {
    type: "draft", label: "Draft", icon: "draft",
    help: "Tilt side walls a few degrees so parts slide out of moulds and print cleaner overhang-free walls.",
    create: (app) => ({ id: uid("f"), name: "", type: "draft", faces: app.selectedFaces(), angle: "3", pull: "Z", flip: false, neutral: "base" } as Feature),
    fields: () => [
      { kind: "pick", key: "faces", label: "Side faces", filter: "face", multi: true, what: "the walls to tilt" },
      { kind: "expr", key: "angle", label: "Angle", unit: "angle", signed: true },
      { kind: "segment", key: "pull", label: "Pull direction", options: AXES },
      { kind: "toggle", key: "flip", label: "Reverse pull direction" },
      { kind: "segment", key: "neutral", label: "Keeps its size", options: [{ value: "base", label: "Base" }, { value: "top", label: "Top" }] },
      { kind: "note", text: () => "Positive angles make the walls lean in going up the pull direction." },
    ],
  },
  sweep: {
    type: "sweep", label: "Sweep", icon: "sweep",
    help: "Run a closed profile along a path — cables, handles, pipes, rails. The path can be a sketch (lines, arcs, splines) or edges of the model, for lips, gaskets and trims that follow the part.",
    create: (app) => {
      const sks = recentSketches(app);
      const profile = sks.find((s) => findRegions(s).length > 0);
      if (!profile) { app.toast("Sweep needs a closed profile — draw its cross-section in a sketch first", "warn"); return null; }
      const edges = app.selectedEdges();
      const path = sks.find((s) => s !== profile && pathish(s));
      // edges picked on the model, or no path sketch: follow model edges
      const fromEdges = edges.length > 0 || !path;
      return { id: uid("f"), name: "", type: "sweep", profile: { sketch: profile.id, seeds: defaultSeeds(profile) }, path: path?.id ?? "", pathFrom: fromEdges ? "edges" : "sketch", pathEdges: edges, placeProfile: true, profileTurn: 0, frenet: false, op: fromEdges && app.bodyIds().length ? "join" : "new", targets: [] } as Feature;
    },
    fields: () => [
      { kind: "pick", key: "profile", label: "Profile", filter: "profile", multi: true, what: "shapes" },
      { kind: "segment", key: "pathFrom", label: "Path", options: [{ value: "sketch", label: "A sketch" }, { value: "edges", label: "Model edges" }],
        onChange: (f, app) => { f.pathEdges ??= []; f.placeProfile ??= true; f.profileTurn ??= 0; app.setActivePick(f.pathFrom === "edges" ? "pathEdges" : null); } },
      { kind: "select", key: "path", label: "Path sketch", show: (f) => f.pathFrom !== "edges", options: (f, app) => recentSketches(app).filter((s) => s.id !== f.profile.sketch).map((s) => ({ value: s.id, label: s.name + (pathish(s) ? "" : " (no open path)") })) },
      { kind: "pick", key: "pathEdges", label: "Edges", filter: "edge", multi: true, what: "connected edges", show: (f) => f.pathFrom === "edges" },
      { kind: "toggle", key: "placeProfile", label: "Put the profile at the start of the edges", show: (f) => f.pathFrom === "edges" },
      { kind: "segment", key: "profileTurn", label: "Turn the profile", options: [{ value: 0, label: "0°" }, { value: 90, label: "90°" }, { value: 180, label: "180°" }, { value: 270, label: "270°" }], show: (f) => f.pathFrom === "edges" && f.placeProfile !== false },
      { kind: "toggle", key: "frenet", label: "Twist with the path (springs)" },
      { kind: "segment", key: "op", options: OPS },
      { kind: "pick", key: "targets", label: "Bodies", filter: "body", multi: true, what: "bodies (optional)", show: (f) => f.op !== "new" },
      { kind: "note", text: (f) => f.pathFrom === "edges"
        ? "Pick edges that join end to end. The profile's sketch origin goes to where the edges start, and its up (sketch Y) points away from the face the edges run along."
        : "Tip: put the profile's sketch on a plane at the start of the path, facing along it." },
    ],
  },
  loft: {
    type: "loft", label: "Loft", icon: "loft",
    help: "Blend between shapes drawn in different sketches — a square base flowing into a round top.",
    create: (app) => {
      const sks = recentSketches(app).filter((s) => findRegions(s).length > 0);
      if (sks.length < 2) { app.toast("Loft needs at least two sketches with one closed shape each", "warn"); return null; }
      const pick = sks.slice(0, 2);
      return { id: uid("f"), name: "", type: "loft", sections: timelineOrder(app, pick.map((s) => s.id)), ruled: false, op: "new", targets: [] } as Feature;
    },
    fields: () => [
      { kind: "sketchChips", key: "sections", label: "Sections (in timeline order)", options: (_f, app) => [...recentSketches(app)].reverse().filter((s) => findRegions(s).length > 0) },
      { kind: "toggle", key: "ruled", label: "Straight sides (ruled)" },
      { kind: "segment", key: "op", options: OPS },
      { kind: "pick", key: "targets", label: "Bodies", filter: "body", multi: true, what: "bodies (optional)", show: (f) => f.op !== "new" },
    ],
  },
  knurl: {
    type: "knurl", label: "Knurl", icon: "knurl",
    help: "Add grip to knobs and thumb screws. Tap the round outside of a shaft. Diamond knurls take a few seconds to compute — longer with a fine pitch.",
    create: (app) => {
      const sel = app.selection.find((p) => p.kind === "face" && p.faceType === "CYLINDRE") as Extract<Pick, { kind: "face" }> | undefined;
      const u = app.doc.units;
      return { id: uid("f"), name: "", type: "knurl", face: sel ? { body: sel.body, p: sel.point } : null, pattern: "diamond", pitch: LEN(u, 1.6), depth: LEN(u, 0.5), angle: "30", full: true, length: LEN(u, 10), offset: "0" } as any;
    },
    fields: () => [
      { kind: "pick", key: "face", label: "Round face", filter: "cylFace", multi: false, what: "the outside of a shaft" },
      { kind: "segment", key: "pattern", options: [{ value: "diamond", label: "Diamond" }, { value: "straight", label: "Straight" }] },
      { kind: "picture", which: "knurl" },
      { kind: "expr", diagram: "pitch", key: "pitch", label: "Pitch", unit: "len", step: 0.1 },
      { kind: "expr", diagram: "depth", key: "depth", label: "Depth", unit: "len", step: 0.1 },
      { kind: "expr", diagram: "angle", key: "angle", label: "Groove angle", unit: "angle", show: (f) => f.pattern === "diamond", step: 5 },
      { kind: "toggle", key: "full", label: "Full length" },
      { kind: "expr", key: "length", label: "Length", unit: "len", show: (f) => !f.full },
      { kind: "expr", key: "offset", label: "From the top", unit: "len", show: (f) => !f.full },
      { kind: "note", text: () => "1.2–2 mm pitch and 0.4–0.6 mm depth print crisply with a 0.4 mm nozzle." },
    ],
  },
  gear: {
    type: "gear", label: "Gear", icon: "gear",
    help: "Involute spur, helical or herringbone gears. Gears mesh when they share the same module and pressure angle.",
    create: (app) => {
      const sel = app.selectedPlane();
      return { id: uid("f"), name: "", type: "gear", module: "1.5", teeth: "20", pressure: "20", thickness: LEN(app.doc.units, 6), bore: LEN(app.doc.units, 5), backlash: "0.1", helix: "0", herringbone: false, plane: sel ?? STD_PLANES.XY, offset: [...tappedOffset(app, sel, 36), "0"], rotate: "0", op: "new", targets: [] } as Feature;
    },
    fields: () => [
      { kind: "expr", key: "teeth", label: "Teeth", unit: "count" },
      { kind: "picture", which: "gear" },
      { kind: "expr", diagram: "module", key: "module", label: "Module (tooth size)", unit: "count", step: 0.25, hint: "mm" },
      { kind: "expr", key: "thickness", label: "Thickness", unit: "len" },
      { kind: "expr", key: "bore", label: "Bore Ø (0 = solid)", unit: "len" },
      { kind: "expr", key: "helix", label: "Helix angle", unit: "angle", signed: true, step: 5 },
      { kind: "toggle", key: "herringbone", label: "Herringbone (V-shaped teeth)", show: (f) => String(f.helix).trim() !== "0" },
      { kind: "expr", diagram: "pressure", key: "pressure", label: "Pressure angle", unit: "angle", step: 2.5 },
      { kind: "expr", diagram: "backlash", key: "backlash", label: "Print clearance (backlash)", unit: "count", step: 0.05, hint: "mm" },
      { kind: "pick", key: "plane", label: "Placed on", filter: "plane", multi: false, what: "a face or plane" },
      { kind: "vec", key: "offset", label: "Offset (X, Y, up)", n: 3, unit: "len" },
      { kind: "expr", key: "rotate", label: "Rotate", unit: "angle", signed: true },
      { kind: "segment", key: "op", options: OPS },
      { kind: "note", text: (f, app) => gearNote(f, app) },
    ],
  },
  hinge: {
    type: "hinge", label: "Hinge", icon: "hinge",
    help: "A print-in-place hinge: two leaves on a captive pin, printed flat and already assembled.",
    create: (app) => {
      const u = app.doc.units, sel = app.selectedPlane();
      return { id: uid("f"), name: "", type: "hinge", length: LEN(u, 40), width: LEN(u, 15), thickness: LEN(u, 3), diameter: LEN(u, 8), knuckles: "5", clearance: "0.35", holes: true, holeD: LEN(u, 3.4), plane: sel ?? STD_PLANES.XY, offset: [...tappedOffset(app, sel, 40), "0"], rotate: "0" } as Feature;
    },
    fields: () => [
      { kind: "expr", key: "length", label: "Length (along the pin)", unit: "len" },
      { kind: "expr", key: "width", label: "Leaf width", unit: "len" },
      { kind: "expr", key: "knuckles", label: "Knuckles (odd)", unit: "count", step: 2 },
      { kind: "picture", which: "hinge" },
      { kind: "expr", diagram: "thickness", key: "thickness", label: "Leaf thickness", unit: "len" },
      { kind: "expr", diagram: "diameter", key: "diameter", label: "Knuckle Ø", unit: "len" },
      { kind: "expr", diagram: "clearance", key: "clearance", label: "Print clearance", unit: "count", step: 0.05, hint: "mm" },
      { kind: "toggle", key: "holes", label: "Countersunk screw holes" },
      { kind: "expr", key: "holeD", label: "Screw hole Ø", unit: "len", show: (f) => f.holes },
      { kind: "pick", key: "plane", label: "Placed on", filter: "plane", multi: false, what: "a face or plane" },
      { kind: "vec", key: "offset", label: "Offset (X, Y, up)", n: 3, unit: "len" },
      { kind: "expr", key: "rotate", label: "Rotate", unit: "angle", signed: true },
      { kind: "note", text: () => "Print it flat as modelled. 0.3–0.4 mm clearance frees up on most printers — flex it gently after printing." },
    ],
  },
  snapfit: {
    type: "snapfit", label: "Snap-fit", icon: "snapfit",
    help: "A cantilever snap hook for lids and clips, with a strain check for your material.",
    create: (app) => {
      const u = app.doc.units, sel = app.selectedPlane();
      return { id: uid("f"), name: "", type: "snapfit", length: LEN(u, 15), thickness: LEN(u, 2), width: LEN(u, 6), overhang: LEN(u, 1), insertion: "30", retention: "90", rootR: LEN(u, 0.8), plane: sel ?? STD_PLANES.XY, offset: ["0", "0", "0"], rotate: "0", op: sel && app.bodyIds().length ? "join" : "new", targets: [] } as Feature;
    },
    fields: () => [
      { kind: "expr", key: "length", label: "Beam length", unit: "len" },
      { kind: "expr", key: "width", label: "Width", unit: "len" },
      { kind: "segment", key: "retention", label: "Hold", options: [{ value: "90", label: "Permanent (90°)" }, { value: "45", label: "Removable (45°)" }] },
      { kind: "picture", which: "snapfit" },
      { kind: "expr", diagram: "thickness", key: "thickness", label: "Beam thickness", unit: "len", step: 0.1 },
      { kind: "expr", diagram: "overhang", key: "overhang", label: "Hook overhang", unit: "len", step: 0.1 },
      { kind: "expr", diagram: "insertion", key: "insertion", label: "Lead-in angle", unit: "angle", step: 5 },
      { kind: "expr", diagram: "rootR", key: "rootR", label: "Root fillet", unit: "len", step: 0.1 },
      { kind: "pick", key: "plane", label: "Placed on", filter: "plane", multi: false, what: "a face or plane" },
      { kind: "vec", key: "offset", label: "Offset (X, Y, up)", n: 3, unit: "len" },
      { kind: "expr", key: "rotate", label: "Rotate", unit: "angle", signed: true },
      { kind: "segment", key: "op", options: OPS },
      { kind: "note", text: (f, app) => snapNote(f, app) },
    ],
  },
  teardrop: {
    type: "teardrop", label: "Teardrop", icon: "teardrop",
    help: "Give sideways round holes a pointed roof so they print without support inside. Tap the hole walls; the point faces up as the part sits now.",
    create: (app) => ({ id: uid("f"), name: "", type: "teardrop", faces: app.selection.filter((p) => p.kind === "face" && p.faceType === "CYLINDRE").map((p: any) => ({ body: p.body, p: p.point, n: p.normal })), up: [0, 0, 1], angle: "45", flat: false } as Feature),
    fields: () => [
      { kind: "pick", key: "faces", label: "Holes", filter: "cylFace", multi: true, what: "sideways holes" },
      { kind: "segment", key: "flat", label: "Roof", options: [{ value: false, label: "Pointed" }, { value: true, label: "Flat top" }] },
      { kind: "expr", key: "angle", label: "Roof slope", unit: "angle" },
      { kind: "note", text: (f) => f.flat ? "Flat top: the point is cut off level with the top of the hole — a short bridge, and the hole keeps its height." : "45° prints on almost any printer; steeper (50–60°) if yours struggles with overhangs." },
    ],
  },
  orient: {
    type: "orient", label: "Print orientation", icon: "orient",
    help: "Turns bodies for printing and sets them on the bed. Made by Inspect → Print check → Which way up.",
    create: (app) => { app.printCheck.enter("ways"); return null; },
    fields: () => [
      { kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "bodies" },
      { kind: "expr", key: "angle", label: "Turn by", unit: "angle", signed: true },
      { kind: "note", text: (f) => `About the axis (${f.axis.map((v: number) => trimNum(v, 3)).join(", ")}) through the bodies' centre.` },
      { kind: "toggle", key: "drop", label: "Sit on the bed (Z = 0)" },
      { kind: "toggle", key: "center", label: "Centre on the origin" },
    ],
  },
  printAid: {
    type: "printAid", label: "Print aid", icon: "supports",
    help: "Pillars or thin walls under a long bridge, or a 45° slope under a flat overhang, so it prints without supports. Made by Inspect → Print check.",
    create: (app) => { app.enterPrint(); return null; },
    fields: () => [
      { kind: "expr", key: "size", label: "Pillar Ø", unit: "len", show: (f) => f.kind === "pillar" },
      { kind: "expr", key: "size", label: "Wall thickness", unit: "len", show: (f) => f.kind === "rib" },
      { kind: "expr", key: "size", label: "Post Ø (when it's high up)", unit: "len", show: (f) => f.kind === "slope" },
      { kind: "note", text: (f) => f.kind === "pillar" ? `${f.at?.length > 1 ? `${f.at.length} pillars` : "A pillar"} from what's below (or the bed) up to the bridge.` : f.kind === "rib" ? `${f.at?.length > 1 ? `${f.at.length} thin walls` : "A thin wall"} from what's below (or the bed) up to the bridge. Snap ${f.at?.length > 1 ? "them" : "it"} off once it's printed.` : "Builds up from what's below at 45°, so every layer sits on the one before." },
    ],
  },
  paint: {
    type: "paint", label: "Paint", icon: "paint", openParams: true,
    help: "Colour faces or whole bodies for a multi-colour print. Each colour goes onto its own filament in the 3MF.",
    create: (app) => {
      const faces = app.selection.filter((p) => p.kind === "face").map((p: any) => ({ body: p.body, p: p.point, n: p.normal }));
      const bodies = faces.length ? [] : app.selectedBodies();
      return { id: uid("f"), name: "", type: "paint", faces, bodies, pickMode: bodies.length ? "bodies" : "faces", color: app.lastPaint() } as Feature;
    },
    fields: () => [
      { kind: "segment", key: "pickMode", label: "Paint", options: [{ value: "faces", label: "Faces" }, { value: "bodies", label: "Whole bodies" }],
        onChange: (f, app) => { if (f.pickMode === "faces") f.bodies = []; else f.faces = []; app.setActivePick(f.pickMode); } },
      { kind: "pick", key: "faces", label: "Faces", filter: "face", multi: true, what: "faces to paint", show: (f) => f.pickMode !== "bodies" },
      { kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "bodies to paint", show: (f) => f.pickMode === "bodies" },
      { kind: "color", key: "color", label: "Colour" },
      { kind: "note", text: (f) => f.pickMode === "bodies" ? "Covers any faces painted on it before." : "Tap more faces to paint them too; tap one again to take it off." },
    ],
  },
  scale: {
    type: "scale", label: "Scale", icon: "size",
    help: "Make bodies bigger or smaller by a factor — 25.4 turns a part modelled in inches into millimetres.",
    create: (app) => ({ id: uid("f"), name: "", type: "scale", bodies: app.selectedBodies(), factor: "1", about: "base" } as Feature),
    fields: () => [
      { kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "bodies" },
      { kind: "expr", key: "factor", label: "Scale by", unit: "count", step: 0.1, hint: "×" },
      { kind: "segment", key: "about", label: "Grow from", options: [{ value: "base", label: "Middle of its base" }, { value: "origin", label: "The origin" }] },
      { kind: "note", text: () => "2 doubles every size; 0.5 halves it; 25.4 takes a part drawn in inches to millimetres. Holes and threads scale too — check fits afterwards." },
    ],
  },
  delete: {
    type: "delete", label: "Delete bodies", icon: "deleteBody",
    help: "Tap the bodies to remove — they light up; Confirm takes them out (it stays a step in the timeline, so you can bring them back).",
    create: (app) => ({ id: uid("f"), name: "", type: "delete", bodies: app.selectedBodies() } as Feature),
    fields: () => [{ kind: "pick", key: "bodies", label: "Bodies", filter: "body", multi: true, what: "bodies" }],
  },
};

function gearNote(f: any, app: App): string {
  try {
    const ctx = { ...app.evalCtx(), units: "mm" as Units, angle: true };
    const m = evaluate(f.module, ctx), z = Math.round(evaluate(f.teeth, ctx));
    const u = app.doc.units;
    return `Pitch Ø ${fmtBare(m * z, u)} · outside Ø ${fmtBare(m * (z + 2), u)} ${u}. Two module-${trimNum(m, 3)} gears mesh with their centres (teeth₁ + teeth₂) × ${trimNum(m / 2, 3)} mm apart.`;
  } catch { return ""; }
}
function snapNote(f: any, app: App): string {
  try {
    const ctx = { ...app.evalCtx(), units: app.doc.units };
    const L = evaluate(f.length, ctx), t = evaluate(f.thickness, ctx), y = evaluate(f.overhang, ctx);
    const eps = snapStrain({ length: L, thickness: t, overhang: y });
    const mat = app.doc.material.name;
    const allow = ALLOWED_STRAIN[mat] ?? 0.03;
    const pct = (x: number) => trimNum(x * 100, 1) + " %";
    return eps <= allow
      ? `Bends ${pct(eps)} going in — fine for ${mat} (keep under about ${pct(allow)}).`
      : `Bends ${pct(eps)} going in — too much for ${mat} (about ${pct(allow)} max). Make the beam longer or thinner, or the hook smaller.`;
  } catch { return ""; }
}

/** fillet / chamfer: start from what's picked — edges, else faces (all their edges), else bodies (every edge) */
function edgeSetFeature(app: App, type: "fillet" | "chamfer", size: Record<string, string>, opt?: { bodies?: string[] }): Feature {
  const edges = app.selectedEdges(), faces = edges.length ? [] : app.selectedFaces();
  const bodies = opt?.bodies ?? (edges.length || faces.length ? [] : app.selection.filter((p) => p.kind === "body").map((p: any) => p.body as string));
  const pickMode = bodies.length ? "bodies" : faces.length ? "faces" : "edges";
  return { id: uid("f"), name: "", type, edges, faces, bodies, pickMode, ...size } as Feature;
}
/** a fillet's or chamfer's picks: edges, faces (all their edges) or whole bodies — any one is enough */
const EDGE_SET = ["edges", "faces", "bodies"];
function edgeSetFields(sizeKey: string, sizeLabel: string): Field[] {
  return [
    { kind: "segment", key: "pickMode", label: "Pick", options: [{ value: "edges", label: "Edges" }, { value: "faces", label: "Faces" }, { value: "bodies", label: "Whole body" }],
      onChange: (f, app) => app.setActivePick(f.pickMode ?? "edges") },
    { kind: "pick", key: "edges", label: "Edges", filter: "edge", multi: true, what: "edges", anyOf: EDGE_SET },
    { kind: "pick", key: "faces", label: "Faces (all their edges)", filter: "face", multi: true, what: "faces to go round", show: (f) => f.pickMode === "faces" || !!f.faces?.length, anyOf: EDGE_SET },
    { kind: "pick", key: "bodies", label: "Whole bodies", filter: "body", multi: true, what: "bodies to go all round", show: (f) => f.pickMode === "bodies" || !!f.bodies?.length, anyOf: EDGE_SET },
    { kind: "expr", key: sizeKey, label: sizeLabel, unit: "len" },
    { kind: "note", text: () => "Faces and whole bodies take every edge they can: an edge too short for this size is left as it is, and the tool says how many.", show: (f) => !!(f.faces?.length || f.bodies?.length) },
  ];
}

/** sensible sizes for the connector kind just picked */
function setConnDefaults(g: any, app: App) {
  const u = app.doc.units;
  g.connCount ??= "2"; g.connClear ??= "0.2mm";
  if (g.connectors === "keys") { if (!g.connSize || g._connKind !== "keys") { g.connSize = LEN(u, 16); g.connDepth = LEN(u, 4); } }
  else if (g.connectors === "screws") { g.connScrew ??= "M3"; }
  else if ((g.connectors === "pegs" || g.connectors === "dowels") && g._connKind !== "pegs") { g.connSize = LEN(u, 5); g.connDepth = LEN(u, 6); }
  g._connKind = g.connectors === "dowels" ? "pegs" : g.connectors;
}
function connNote(g: any, app: App): string {
  if (g.connectors === "pegs") return "Pegs stand on one piece and fit holes in the other (the holes get the clearance; pegs are 0.4 mm shorter so the faces close). They're placed where the cut has wall round them, as far apart as it allows.";
  if (g.connectors === "dowels") return `Holes in both pieces for separate pins — cut a pin (or a length of filament for small ones) about ${(() => { try { return `${trimNum(evaluate(g.connDepth, { ...app.evalCtx(), units: app.doc.units }) * 2 - 0.5, 1)} mm`; } catch { return "twice the depth"; } })()} long. Placed where the cut has wall round them, as far apart as it allows.`;
  if (g.connectors === "keys") return "Butterfly keys, printed as bodies of their own: glue the pieces, then press a key into each recess across the seam — they stop it pulling apart. They go on an outside face the cut crosses, the bottom if there is one, so they don't show.";
  const ins = INSERTS.find((i) => i.label === (g.connScrew ?? "M3"));
  return `A ${g.connScrew ?? "M3"} screw through one piece (with a counterbore for its head) into a heat-set insert (${ins?.hole ?? 4} × ${ins?.length ?? 5.7} mm) in the other. Where the cut crosses a hollow, bosses stand up from the floor and down from the ceiling to take them. Choose screws as long as the piece they go through, plus the insert.`;
}
function textNote(f: any, app: App): string {
  const tips: string[] = f.stamp
    ? [`A version stamp: {name} is the part's name, {rev} its revision and {date} the day it was exported — now "${fillStamp(f.text, app.doc)}". The revision goes up by one each time you export after changing the part.`]
    : ["Letter height is the height of a capital letter."];
  try {
    const ctx = { ...app.evalCtx(), units: app.doc.units };
    const size = evaluate(f.size, ctx), depth = Math.abs(evaluate(f.depth, ctx));
    if (size < 3) tips.push("Under about 3 mm, letters get hard to print — 4 mm and up stays crisp with a 0.4 mm nozzle.");
    if (f.op === "cut" && depth > size * 0.4) tips.push("Deep engraving on small letters can leave thin walls inside them.");
    if (f.op === "join" && depth < 0.4) tips.push("Embossing thinner than about 0.4 mm may only print as one or two layers.");
  } catch { /* */ }
  if (f.wrap) tips.push("Wrapped round the face: X moves it round, Y along. Keep it within about a third of the way round so it reads at a glance.");
  else if (f.plane?.label !== "face") tips.push("Tap a flat or round face of the part to put the text on it.");
  return tips.join(" ");
}

/** sketches before the feature being edited, newest first */
function recentSketches(app: App): SketchFeature[] {
  return app.activeFeatures().filter((f) => f.type === "sketch" && !f.suppressed).reverse() as SketchFeature[];
}
/** does the sketch hold an open path (or any curves at all, for a closed loop path)? */
function pathish(sk: SketchFeature): boolean {
  const curves = sk.entities.filter((e) => (e.kind === "line" || e.kind === "arc" || e.kind === "circle" || e.kind === "spline") && !e.construction && !["axX", "axY"].includes(e.id));
  return curves.length > 0 && (findRegions(sk).length === 0 || curves.length <= 2);
}
function timelineOrder(app: App, ids: string[]): string[] {
  const order = app.activeFeatures().map((f) => f.id);
  return [...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** a heat-set insert's hole: its size, a flat bottom a millimetre deeper than the insert */
/** the kinds of hole, in the order the list shows them */
export const HOLE_KINDS = [
  { value: "simple", label: "Simple" }, { value: "counterbore", label: "Counterbore" }, { value: "countersink", label: "Countersink" },
  { value: "insert", label: "Heat-set insert" }, { value: "nutTrap", label: "Nut trap" }, { value: "selfTap", label: "Self-tapping screw (pilot)" },
  { value: "crushRibs", label: "Press fit — crush ribs" }, { value: "hexPress", label: "Press fit — hexagon" }, { value: "dowel", label: "Dowel pin" },
  { value: "magnet", label: "Magnet pocket" }, { value: "bearing", label: "Bearing seat" }, { value: "slot", label: "Slot" },
  { value: "lobes", label: "Thread-forming screw (lobes)" }, { value: "square", label: "Press fit — square" }, { value: "blockMagnet", label: "Block magnet pocket" },
];
/** switching kind: fill in that kind's sizes */
function setHoleKind(f: any) {
  if (f.kind !== "simple" && f.kind !== "counterbore" && f.kind !== "countersink") f.tapped = false;
  switch (f.kind) {
    case "insert": setInsert(f, f.insertSize ?? "M3"); break;
    case "nutTrap": setNut(f, f.nutSize ?? "M3"); break;
    case "selfTap": setSelfTap(f, f.screwSize ?? "M3"); break;
    case "magnet": setMagnet(f, f.magnetSize ?? "6 × 3"); break;
    case "bearing": setBearing(f, f.bearingSize ?? "608"); break;
    case "dowel": setDowel(f, f.dowelSize ?? "3"); break;
    case "crushRibs": case "hexPress": f.ribs ??= "4"; f.fit = "exact"; break;
    case "slot": f.slotLength ??= "10"; f.slotAngle ??= "0"; break;
    case "lobes": setSelfTap(f, f.screwSize ?? "M3"); break;
    case "square": f.fit = "exact"; f.slotAngle ??= "0"; break;
    case "blockMagnet": setBlockMagnet(f, f.blockSize ?? "10 × 5 × 2"); f.slotAngle ??= "0"; break;
  }
}
function setSelfTap(f: any, label: string) {
  const s = SELF_TAP.find((x) => x.label === label) ?? SELF_TAP[2];
  f.screwSize = s.label; f.diameter = `${s.pilot}mm`; f.depth = `${s.depth}mm`; f.through = false; f.fit = "exact";
}
/** a pocket the magnet's size (the fit's room on top), a hair deeper than the magnet so it sits flush */
function setMagnet(f: any, label: string) {
  const m = MAGNETS.find((x) => x.label === label) ?? MAGNETS[2];
  f.magnetSize = m.label; f.diameter = `${m.d}mm`; f.depth = `${+(m.t + 0.1).toFixed(1)}mm`; f.through = false; f.flat = true; if (!f.fit || f.fit === "exact") f.fit = "press";
}
/** a block magnet's pocket: a hair deeper than the magnet so it sits flush */
function setBlockMagnet(f: any, label: string) {
  const m = BLOCK_MAGNETS.find((x) => x.label === label) ?? BLOCK_MAGNETS[0];
  f.blockSize = m.label; f.depth = `${+(m.t + 0.1).toFixed(1)}mm`; f.through = false; f.flat = true; if (!f.fit || f.fit === "exact") f.fit = "press";
}
/** a seat the bearing's outside size and width (a press fit), and a hole through that clears its inner race */
function setBearing(f: any, label: string) {
  const b = BEARINGS.find((x) => x.label === label) ?? BEARINGS.find((x) => x.label === "608")!;
  f.bearingSize = b.label; f.cbDiameter = `${+(b.D + 0.1).toFixed(2)}mm`; f.cbDepth = `${b.B}mm`; f.diameter = `${+((b.d + b.D) / 2).toFixed(1)}mm`; f.through = true; f.fit = "exact";
}
function setDowel(f: any, size: string) {
  const d = DOWELS.includes(+size) ? +size : 3;
  f.dowelSize = String(d); f.diameter = `${d}mm`; f.depth = `${d * 2}mm`; f.through = false; f.flat = true; f.fit = "press";
}
function setInsert(f: any, label: string) {
  const i = INSERTS.find((x) => x.label === label) ?? INSERTS[2];
  f.insertSize = i.label; f.diameter = `${i.hole}mm`; f.depth = `${+(i.length + 1).toFixed(1)}mm`; f.through = false;
}
/** a nut trap: the bolt's clearance hole, the nut's width across flats and a pocket a little deeper than the nut */
function setNut(f: any, label: string) {
  const n = NUTS.find((x) => x.label === label) ?? NUTS[2];
  f.nutSize = n.label; f.diameter = `${n.clearance}mm`; f.nutAF = `${n.af}mm`; f.nutDepth = `${+(n.height + 0.2).toFixed(1)}mm`; if (!f.fit || f.fit === "exact") f.fit = "snug";
}
/** a Repeat chosen: sensible first values (the steps 10 mm, a ring of 6 round the face's origin) */
function setHolePattern(f: any, u: Units) {
  const L = (mm: number) => LEN(u, mm);
  if (!f.pattern) return;
  f.patCount ??= f.pattern === "ring" ? "6" : "3";
  f.patCount2 ??= "2";
  f.patDx ??= L(10); f.patDy ??= f.pattern === "grid" ? L(10) : L(0);
  f.patCx ??= L(0); f.patCy ??= L(0); f.patAngle ??= "360";
}
/** how many holes the step makes: the placed ones and their repeats */
function holeCount(f: any, app: App): number {
  try { const ctx = { ...app.evalCtx(), units: app.doc.units }; return holePositions(f, (x) => evaluate(x, ctx), (x) => evaluate(x, { ...ctx, angle: true })).length; } catch { return f.points.length; }
}
function holeNote(f: any, app: App): string {
  if (!f.plane) return "Tap a flat face to place the first hole.";
  if (f.pattern) f = { ...f, points: { length: holeCount(f, app) } };
  if (f.embed) return `${f.points.length} pocket${f.points.length === 1 ? "" : "s"} for something sealed inside: the print pauses when it reaches the top of the pocket so you can drop it in, then prints over it. The pause goes into the 3MF for PrusaSlicer; Export lists the height for other slicers. Something has to print over it (a later step), or there's nothing to seal it in.`;
  const fit = FITS.find((x) => x.value === f.fit);
  const fitTxt = fit && fit.add ? ` Fit ${fit.label.toLowerCase()} adds ${fit.add} mm to the size — ${fit.about}.` : "";
  if (f.kind === "insert") {
    const i = INSERTS.find((x) => x.label === f.insertSize);
    return `${f.points.length} hole${f.points.length === 1 ? "" : "s"} for ${i?.label ?? ""} heat-set inserts: press each in with a soldering iron about 10 °C hotter than you printed. Leave at least ${i ? +(i.outer * 0.5).toFixed(1) : 1.5} mm of wall round it. Sizes suit CNC Kitchen / ruthex standard inserts — check the chart for other makes.`;
  }
  if (f.kind === "nutTrap") return `${f.points.length} nut trap${f.points.length === 1 ? "" : "s"}: drop the nut in from this face, the bolt comes through from the other side.${fitTxt} Printing the pocket face up needs no support.`;
  const n = `${f.points.length} hole${f.points.length === 1 ? "" : "s"}`;
  if (f.kind === "crushRibs") return `${n} with ribs that crush as the part goes in — they grip without splitting the wall the way a tight round hole does. The hole is 0.5 mm roomier than the part and the ribs stand 0.1 mm into it.`;
  if (f.kind === "hexPress") return `${n} shaped as a hexagon the part fits across its flats (0.15 mm tight): the flats grip and the corners leave the wall room to give, so it doesn't crack.`;
  if (f.kind === "selfTap") return `${n} for screws driven straight into the plastic: the pilot is a little under the screw so its thread cuts its own way in. Softer plastics (PETG, TPU) take a smaller pilot; leave about 2 screw-widths of wall round it.`;
  if (f.kind === "magnet") return `${n} for ${f.magnetSize ?? ""} mm magnets, 0.1 mm deeper than the magnet so it sits flush.${fitTxt} Press fit holds them on its own; choose Loose for a drop of glue.`;
  if (f.kind === "bearing") return `${n} seating ${f.bearingSize ?? ""} bearings: a seat 0.1 mm over the bearing's outside (a press fit) and its width deep, with a hole through wide enough that the inner race turns without rubbing.`;
  if (f.kind === "dowel") return `${n} for Ø${f.dowelSize ?? ""} mm dowel pins, twice the pin's diameter deep.${fitTxt}`;
  if (f.kind === "lobes") return `${n} for thread-forming screws: three ribs stand in to the pilot size and the screw cuts its thread in them only — it drives in with far less force and doesn't split the wall. Good for screws you'll take out and put back.`;
  if (f.kind === "square") return `${n} shaped as a square 0.1 mm under the pin: its four flats grip and the corners leave room, so a round pin presses in firmly without cracking the wall. Prints cleanly upright, too.`;
  if (f.kind === "blockMagnet") return `${n} for ${f.blockSize ?? ""} mm block magnets, 0.1 mm deeper than the magnet so it sits flush.${fitTxt} Turn it on the face to line it up.`;
  if (f.kind === "slot") return `${n} as slots: the width across, the length centre to centre — a screw through it can slide that far for adjustment.`;
  if (fitTxt && !f.tapped) return `${f.points.length} hole${f.points.length === 1 ? "" : "s"}.${fitTxt} Tap the face again to add more.`;
  if (f.tapped) {
    try {
      const t = THREADS[f.thread.standard as "ISO"]?.find((x) => x.label === f.thread.label);
      if (t) return `Prints a real ${t.label} thread. For a heat-set insert or a bolt to self-tap, use a plain hole Ø${fmtBare(tapDrill(t.major, t.pitch), app.doc.units)} instead.`;
    } catch { /* */ }
  }
  return `${f.points.length} hole${f.points.length === 1 ? "" : "s"}. Tap the face again to add more.`;
}

async function suggestThread(app: App, f: any, p: Pick) {
  if (p.kind !== "face") return;
  f.face = { body: p.body, p: p.point };
  const info = await app.kernel.faceInfo(p.body, p.index);
  if (!info?.radius) return;
  const d = info.radius * 2;
  const internal = !!info.internal;
  const std = f.spec.standard === "custom" ? (app.doc.units === "in" ? "UNC" : "ISO") : f.spec.standard;
  let t;
  if (internal) {
    // a hole: match the thread whose minor diameter (or nominal) is closest
    const list = THREADS[std as "ISO"];
    t = list.reduce((best, x) => {
      const score = Math.min(Math.abs(minorDiameter(x.major, x.pitch) - d), Math.abs(x.major - d));
      const bs = Math.min(Math.abs(minorDiameter(best.major, best.pitch) - d), Math.abs(best.major - d));
      return score < bs ? x : best;
    }, list[0]);
  } else t = closestThread(std as "ISO", d);
  f.spec.standard = std; f.spec.label = t.label;
  app.toast(`${internal ? "Hole" : "Shaft"} is Ø${fmtBare(d, app.doc.units)} → ${internal ? "internal" : "external"} ${t.label}`);
  f.internalHint = internal;
  app.refreshSheet();
}

/** filament colours people actually own, for Paint */
export const PAINT_COLORS = [
  { name: "White", hex: "#f2f2ee" }, { name: "Black", hex: "#2a2b2d" }, { name: "Grey", hex: "#8e9599" },
  { name: "Red", hex: "#d23f3a" }, { name: "Orange", hex: "#ee8a2a" }, { name: "Yellow", hex: "#f2cb30" },
  { name: "Green", hex: "#3c9d4e" }, { name: "Blue", hex: "#2e6fd0" }, { name: "Purple", hex: "#8657c7" },
];

// ------------------------------------------------------------------ path helpers
export function getPath(o: any, path: string) { return path.split(".").reduce((x, k) => x?.[k], o); }
export function setPath(o: any, path: string, v: any) {
  const ks = path.split("."); let x = o;
  for (let i = 0; i < ks.length - 1; i++) x = x[ks[i]];
  x[ks[ks.length - 1]] = v;
}

// ------------------------------------------------------------------ the feature sheet (form renderer)
export function renderFields(app: App, f: any, def: FeatureDef, root: HTMLElement, skip?: (fld: Field) => boolean) {
  clear(root);
  const u = app.doc.units;
  const all = def.fields(f, app);
  const pictured = all.some((x) => x.kind === "holeDiagram" || (x.kind === "picture" && (!x.show || x.show(f))));
  for (const fld of all) {
    if ((fld as any).show && !(fld as any).show(f)) continue;
    if (skip?.(fld)) continue;
    switch (fld.kind) {
      case "expr": if (!(pictured && fld.diagram)) root.append(exprField(app, f, fld, u)); break;
      case "holeDiagram": {
        // the sizes the hole has just now, each where it is in the picture
        const dims = all.filter((x) => x.kind === "expr" && x.diagram && (!x.show || x.show(f))) as DiagramField[];
        root.append(holeDiagram(app, f, dims, (d) => valueBox(app, f, d.key, d.label, d.unit === "angle" ? "angle" : d.unit === "count" ? "count" : "len", false, u)));
        break;
      }
      case "picture": {
        const dims = all.filter((x) => x.kind === "expr" && x.diagram && (!x.show || x.show(f))) as PicField[];
        const box = (d: PicField) => valueBox(app, f, d.key, d.label, d.unit === "angle" ? "angle" : d.unit === "count" ? "count" : "len", false, u);
        const make = { knurl: knurlPicture, gear: gearPicture, hinge: hingePicture, snapfit: snapPicture }[fld.which];
        root.append(make(app, f, dims, box));
        break;
      }
      case "segment": {
        const cur = getPath(f, fld.key) ?? fld.options[0]?.value; // nothing saved yet (older parts): the first choice
        root.append(h("div", { class: "field" }, fld.label ? h("div", { class: "field-label" }, fld.label) : null,
          h("div", { class: "segmented" + (fld.options.every((o) => o.icon && !o.label) ? " icons" + (fld.options.length > 5 ? " many" : "") : ""), role: "radiogroup" },
            ...fld.options.map((o) => h("button", {
              class: "seg" + (o.value === cur ? " on" : ""), role: "radio", "aria-checked": String(o.value === cur), title: o.label || String(o.value),
              onclick: () => { setPath(f, fld.key, o.value); fld.onChange?.(f, app); app.draftChanged(true); },
            }, o.icon ? icon(o.icon, 20) : null, o.label ? h("span", null, o.label) : null)))));
        break;
      }
      case "select": {
        const sel = h("select", { class: "input", onchange: (e: Event) => { setPath(f, fld.key, (e.target as HTMLSelectElement).value); fld.onChange?.(f, app); app.draftChanged(true); } },
          ...fld.options(f, app).map((o) => h("option", { value: o.value, selected: o.value === getPath(f, fld.key) }, o.label)));
        root.append(h("label", { class: "field" }, h("div", { class: "field-label" }, fld.label), sel));
        break;
      }
      case "toggle": {
        const on = !!getPath(f, fld.key);
        root.append(h("button", { class: "toggle-row" + (on ? " on" : ""), role: "switch", "aria-checked": String(on), onclick: () => { setPath(f, fld.key, !on); fld.onChange?.(f, app); app.draftChanged(true); } },
          h("span", null, fld.label), h("span", { class: "switch" }, h("span", { class: "knob" }))));
        break;
      }
      case "text": {
        // multi-line fields: with a keyboard, Enter finishes (like every other field) and Shift+Enter starts a
        // new line; on touch screens the return key just starts a new line and the Add button finishes
        const touch = matchMedia("(pointer: coarse)").matches;
        const inp = h(fld.multiline ? "textarea" : "input", { class: "input" + (fld.multiline ? " textarea" : ""), rows: fld.multiline ? Math.min(4, Math.max(1, String(getPath(f, fld.key) ?? "").split("\n").length)) : null, value: getPath(f, fld.key) ?? "", enterkeyhint: fld.multiline && touch ? "enter" : "done", autocomplete: "off", spellcheck: "false",
          oninput: (e: Event) => { const el = e.target as HTMLInputElement; setPath(f, fld.key, el.value); if (fld.multiline) (el as any).rows = Math.min(4, Math.max(1, el.value.split("\n").length)); app.draftChanged(false); },
          onkeydown: (e: KeyboardEvent) => { e.stopPropagation(); if (e.key === "Enter" && !(fld.multiline && (e.shiftKey || touch))) { e.preventDefault(); app.okFeature(); } if (e.key === "Escape") { e.preventDefault(); app.cancelFeature(); } } }) as HTMLInputElement;
        if (fld.multiline) inp.value = getPath(f, fld.key) ?? "";
        root.append(h("label", { class: "field" }, h("div", { class: "field-label" }, fld.label, fld.multiline && !touch ? h("span", { class: "unit" }, "Shift+Enter for a new line") : null), inp));
        break;
      }
      case "vec": {
        const arr = getPath(f, fld.key) as string[];
        const row = h("div", { class: "vec" });
        arr.forEach((v, i) => {
          const inp = valueBox(app, f, `${fld.key}.${i}`, `${fld.label} ${"XYZ"[i]}`, fld.unit === "len" ? "len" : "count", true);
          row.append(h("div", { class: "vec-cell" }, h("span", null, "XYZ"[i]), inp));
        });
        root.append(h("div", { class: "field" }, h("div", { class: "field-label" }, fld.label, fld.unit === "len" ? h("span", { class: "unit" }, u) : null), row));
        break;
      }
      case "pick": root.append(pickField(app, f, fld)); break;
      case "thread": root.append(threadField(app, getPath(f, fld.key) as ThreadSpec, fld.picture ? { internal: !!f.internalHint } : undefined)); break;
      case "holePoints": root.append(holePointsField(app, f)); break;
      case "note": { const t = fld.text(f, app); if (t) root.append(h("p", { class: "note" }, t)); break; }
      case "color": {
        const cur = String(getPath(f, fld.key) ?? "").toLowerCase();
        const set = (c: string) => { setPath(f, fld.key, c); app.notePaint(c); app.draftChanged(true); };
        const known = PAINT_COLORS.some((c) => c.hex === cur);
        root.append(h("div", { class: "field" }, h("div", { class: "field-label" }, fld.label),
          h("div", { class: "paint-swatches", role: "radiogroup" },
            ...PAINT_COLORS.map((c) => h("button", { class: "paint-swatch" + (c.hex === cur ? " on" : ""), role: "radio", "aria-checked": String(c.hex === cur), "aria-label": c.name, title: c.name, style: { background: c.hex }, onclick: () => set(c.hex) })),
            h("label", { class: "paint-swatch custom" + (!known ? " on" : ""), title: "Any colour", style: !known && cur ? { background: cur } : {} },
              h("input", { type: "color", value: cur || "#ffffff", "aria-label": "Any colour", onchange: (e: Event) => set((e.target as HTMLInputElement).value.toLowerCase()) })))));
        break;
      }
      case "sketchChips": {
        const cur = getPath(f, fld.key) as string[];
        const opts = fld.options(f, app);
        root.append(h("div", { class: "field" }, h("div", { class: "field-label" }, fld.label),
          opts.length ? h("div", { class: "chips" }, ...opts.map((sk) => {
            const i = cur.indexOf(sk.id);
            return h("button", { class: "chip" + (i >= 0 ? " on" : ""), "aria-pressed": String(i >= 0), onclick: () => {
              const next = i >= 0 ? cur.filter((x) => x !== sk.id) : [...cur, sk.id];
              setPath(f, fld.key, timelineOrder(app, next)); app.draftChanged(true);
            } }, i >= 0 ? h("b", { class: "chip-n" }, String(i + 1)) : icon("sketch", 16), sk.name);
          })) : h("p", { class: "note" }, "Draw sketches with one closed shape each first.")));
        break;
      }
    }
  }
}

/** a value in a feature that opens the keypad: shows live in the preview as you type, back as it was if you close it */
/** the rotation of each tool that turns what it makes (a turn past a full circle wraps round to 0°) */
const TURN_KEYS: Partial<Record<string, string>> = { primitive: "rotate", move: "angle", text: "rotate", gear: "rotate", hinge: "rotate", snapfit: "rotate", orient: "angle", construct: "angle" };
export const isTurn = (f: any, key: string) => !!f && TURN_KEYS[f.type] === key;

export function valueBox(app: App, f: any, key: string, label: string, kind: "len" | "angle" | "count", signed = false, u: Units = app.doc.units, onSet?: () => void) {
  const ctx = { ...app.evalCtx(), units: u, angle: kind !== "len" };
  const valid = (s: string) => { try { evaluate(s, ctx); return true; } catch { return false; } };
  const cur = String(getPath(f, key) ?? "");
  const box = numBox({
    value: cur, label, kind, units: u, vars: app.doc.params.map((p) => p.name), key, valid,
    onLive: (s) => { if (valid(s)) { setPath(f, key, s); app.draftChanged(false, 150); } },
    onDone: (s) => {
      let v = s || (signed ? "0" : cur);
      if (isTurn(f, key)) { const w = wrapTurn(v); if (w !== v) { v = w; queueMicrotask(() => box.set(w)); } }
      setPath(f, key, v); onSet?.(); app.valueChanged();
    },
    onCancel: () => { setPath(f, key, cur); app.draftChanged(false, 0); },
  });
  return box;
}

function exprField(app: App, f: any, fld: Extract<Field, { kind: "expr" }>, u: Units) {
  const unit = fld.unit === "angle" ? "°" : fld.unit === "count" ? "" : u;
  const ctx = { ...app.evalCtx(), units: u, angle: fld.unit === "angle" || fld.unit === "count" };
  const kind = fld.unit === "angle" ? "angle" : fld.unit === "count" ? "count" : "len";
  const inp = valueBox(app, f, fld.key, fld.label, kind, !!fld.signed, u);
  const err = h("div", { class: "field-err" });
  const step = (dir: number, mult = 1) => {
    let v: number;
    try { v = evaluate(String(getPath(f, fld.key) ?? "0"), ctx); } catch { v = 0; }
    const display = fld.unit === "len" && u === "in" ? v / 25.4 : v;
    const s = (fld.step ?? (fld.unit === "angle" ? 15 : fld.unit === "count" ? 1 : u === "in" ? 0.0625 : stepFor(display))) * mult;
    let nv = Math.round((display + dir * s) / s) * s;
    if (!fld.signed && fld.unit !== "angle") nv = Math.max(fld.unit === "count" ? 1 : s, nv);
    if (fld.min != null) nv = Math.max(fld.min, nv);
    if (fld.max != null) nv = Math.min(fld.max, nv);
    if (isTurn(f, fld.key)) nv = wrapDeg(nv);
    const str = trimNum(nv, 4);
    inp.set(str); setPath(f, fld.key, str); app.valueChanged();
  };
  const minus = h("button", { class: "step", "aria-label": "Decrease", onclick: () => step(-1) }, "−");
  const plus = h("button", { class: "step", "aria-label": "Increase", onclick: () => step(1) }, "+");
  let slider: HTMLElement | null = null;
  if (fld.min != null && fld.max != null && fld.max > fld.min) {
    let cur = fld.min; try { cur = evaluate(String(getPath(f, fld.key) ?? "0"), ctx); } catch { /* */ }
    const st = fld.step ?? Math.max((fld.max - fld.min) / 200, 1e-6);
    slider = h("input", { type: "range", class: "slider", min: String(fld.min), max: String(fld.max), step: String(st), value: String(cur), "aria-label": fld.label,
      oninput: (e: Event) => { const v = trimNum(+(e.target as HTMLInputElement).value, 4); inp.set(v); setPath(f, fld.key, v); app.draftChanged(false, 150); },
      onchange: () => app.valueChanged() });
  }
  return h("div", { class: "field" },
    h("div", { class: "field-label" }, fld.label, unit ? h("span", { class: "unit" }, unit) : null),
    h("div", { class: "num-row" }, minus, inp, plus),
    slider,
    err);
}
const stepFor = (v: number) => { const a = Math.abs(v); return a >= 100 ? 10 : a >= 20 ? 5 : a >= 5 ? 1 : a >= 1 ? 0.5 : 0.1; };

function pickField(app: App, f: any, fld: Extract<Field, { kind: "pick" }>) {
  const val = getPath(f, fld.key);
  const active = app.activePick === fld.key;
  let summary = "";
  if (fld.key === "profile") { const n = val.seeds === "all" ? "all" : val.seeds.length; summary = `${n} shape${n === 1 ? "" : "s"}`; }
  else if (Array.isArray(val)) summary = val.length ? `${val.length} selected` : `Tap ${fld.what}`;
  else if (fld.filter === "plane") summary = val ? (val.label === "face" ? "Face" : val.label ?? "Plane") : `Tap ${fld.what}`;
  else summary = val ? (fld.filter === "body" ? app.bodyName(val) : "Selected") : `Tap ${fld.what}`;
  const chips: HTMLElement[] = [];
  if (fld.filter === "body") {
    for (const id of app.bodyIds()) {
      const on = Array.isArray(val) ? val.includes(id) : val === id;
      chips.push(h("button", { class: "chip" + (on ? " on" : ""), onclick: () => { app.togglePickValue(f, fld, id); } }, h("i", { class: "swatch", style: { background: app.bodyColor(id) } }), app.bodyName(id)));
    }
  }
  return h("div", { class: "field pick" + (active ? " active" : "") },
    h("button", { class: "pick-head", onclick: () => app.setActivePick(fld.key) },
      h("span", { class: "field-label" }, fld.label),
      h("span", { class: "pick-val" + (summary.startsWith("Tap") ? " empty" : "") }, summary),
      Array.isArray(val) && val.length ? h("span", { class: "pick-clear", role: "button", "aria-label": "Clear", onclick: (e: Event) => { e.stopPropagation(); setPath(f, fld.key, []); app.draftChanged(true); } }, icon("close", 16)) : null),
    chips.length ? h("div", { class: "chips" }, ...chips) : null);
}

function threadField(app: App, spec: ThreadSpec, pic?: { internal: boolean }) {
  const std = h("div", { class: "segmented" }, ...(["ISO", "UNC", "UNF", "custom"] as const).map((s) => h("button", {
    class: "seg" + (spec.standard === s ? " on" : ""), onclick: () => {
      spec.standard = s;
      if (s !== "custom") { const t = THREADS[s].find((x) => x.label === spec.label) ?? (s === "ISO" ? THREADS.ISO.find((x) => x.label === "M6x1")! : THREADS[s].find((x) => x.size === "1/4")!); spec.label = t.label; spec.major = String(t.major); spec.pitch = String(t.pitch); }
      app.draftChanged(true);
    },
  }, s === "ISO" ? "Metric" : s === "custom" ? "Custom" : s)));
  const rows: HTMLElement[] = [h("div", { class: "field" }, h("div", { class: "field-label" }, "Standard"), std)];
  if (spec.standard !== "custom") {
    const sel = h("select", { class: "input", onchange: (e: Event) => { spec.label = (e.target as HTMLSelectElement).value; app.draftChanged(true); } },
      ...THREADS[spec.standard].map((t) => h("option", { value: t.label, selected: t.label === spec.label }, t.label)));
    rows.push(h("label", { class: "field" }, h("div", { class: "field-label" }, "Size"), sel));
  }
  if (pic) {
    // the sizes on a few turns of the thread: a standard size's Ø and pitch shown, a custom one's typed; the clearance always typed
    rows.push(threadPicture(app, spec, pic.internal, (d) => valueBox(app, spec, d.key, d.label, "len", false, "mm")));
  } else {
    if (spec.standard === "custom") {
      rows.push(exprField(app, spec, { kind: "expr", key: "major", label: "Major Ø", unit: "len" }, "mm"));
      rows.push(exprField(app, spec, { kind: "expr", key: "pitch", label: "Pitch", unit: "len", step: 0.25 }, "mm"));
    }
    rows.push(exprField(app, spec, { kind: "expr", key: "clearance", label: "Print clearance", unit: "len", step: 0.05 }, "mm"));
  }
  rows.push(h("button", { class: "toggle-row" + (spec.leftHand ? " on" : ""), onclick: () => { spec.leftHand = !spec.leftHand; app.draftChanged(true); } }, h("span", null, "Left-hand thread"), h("span", { class: "switch" }, h("span", { class: "knob" }))));
  return h("div", { class: "group" }, ...rows);
}

function holePointsField(app: App, f: any) {
  const u = app.doc.units;
  const list = h("div", { class: "hole-list" });
  (f.points as [string, string][]).forEach((pt, i) => {
    const mk = (k: 0 | 1) => valueBox(app, f, `points.${i}.${k}`, `Hole ${i + 1} ${k ? "Y" : "X"}`, "len", true);
    list.append(h("div", { class: "hole-row" }, h("span", { class: "hole-n" }, String(i + 1)), h("label", { class: "vec-cell" }, h("span", null, "X"), mk(0)), h("label", { class: "vec-cell" }, h("span", null, "Y"), mk(1)),
      h("button", { class: "icon-btn", "aria-label": "Remove hole", onclick: () => { f.points.splice(i, 1); app.draftChanged(true); } }, icon("trash", 18))));
  });
  return h("div", { class: "field pick" + (app.activePick === "points" ? " active" : "") },
    h("button", { class: "pick-head", onclick: () => app.setActivePick("points") },
      h("span", { class: "field-label" }, "Positions"), h("span", { class: "pick-val" + (f.points.length ? "" : " empty") }, f.plane ? `${f.points.length} on face${f.pattern ? `, ${holeCount(f, app)} in all` : ""}` : "Tap a flat face"), h("span", { class: "unit" }, u)),
    list);
}

export const PRIMITIVES: { shape: PrimitiveShape; label: string; icon: string }[] = [
  { shape: "box", label: "Box", icon: "box" }, { shape: "cylinder", label: "Cylinder", icon: "cylinder" }, { shape: "tube", label: "Tube", icon: "tube" },
  { shape: "sphere", label: "Sphere", icon: "sphere" }, { shape: "cone", label: "Cone", icon: "cone" }, { shape: "torus", label: "Torus", icon: "torus" },
  { shape: "prism", label: "Prism", icon: "prism" }, { shape: "wedge", label: "Wedge", icon: "wedge" },
];

export { planeFromNormal };
export type { PlaneDef };
