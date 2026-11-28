// Touch-first 2D sketcher living on a plane in the 3D viewport.
import * as THREE from "three";
import { bezPt, primsBox, type VPrim } from "../io/vector";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { EvalCtx, Units } from "../core/expr";
import { evaluate, fmtBare, trimNum } from "../core/expr";
import { findRegions, pointInRegion, splineCrossings, type Region } from "../core/regions";
import { analyzeFreedom, dragBlockers, ensureSystemGeometry, isSystem, solveSketch, AX_X, AX_Y, ORIGIN, type DragTarget, type Freedom, type Keep } from "../core/solver";
import type { ProjLink, SketchFeature, SkConstraint, SkConstraintType, SkEntity, SkPoint, V2, Vec3 } from "../core/types";
import { DIMENSIONAL, uid } from "../core/types";
import { d2, distToSeg, normAngle, angleInArc, toLocal, toWorld } from "../core/vec";
import { curveBeziers, ellipseFrame, ellipseNearest, ellipseParam, ellipsePoint, inRange, nearestInRange, spanBeziers, splineAt, splineBeziers, splinePoly, type EllipseFrame } from "../core/spline";
import type { Viewport } from "../view/viewport";
import { OwnGroup } from "../view/dispose";
import { h, icon, ICONS, readyInput, touchUI } from "../ui/dom";
import { Loupe } from "./loupe";
import { closeKeypad, openKeypad } from "../ui/keypad";
import { UnderlayEditor } from "./underlay";
import { DEFAULT_SNAP, findSnap, modelSnapData, snapWords, type Lineup as SnapLineup, type MeshLike, type ModelSnaps, type Snap as SnapResult, type SnapConfig, type SnapGeom, type SnapTool } from "./snapping";
import { buildShape, isVariant, picksCurve, shapeFields, shapePreview, trackAngle, VARIANT_TAPS, type ShapeCtx, type Typed, type VariantTool } from "./shapes";
import { applyChamfer, applyFillet, applyMirror, applyOffset, applyPattern, applyTrim, addProjected, chainFrom, cornerLines, planFillet, primSig, pruneLinks, syncSplineEnds, type ProjPrim } from "./ops";

/** the shapes to draw, every variant (Line, Centerline, 3-point rectangle, 2-tangent circle…) */
export type DrawTool = "line" | "centerline" | "lineMid" | "lineArc" | "rect" | "rectCenter" | "rect3" | "rect3Center" | "parallelogram"
  | "circle" | "circle2" | "circle3" | "circleTan2" | "circleTan3" | "arc" | "arcTangent" | "arcCenter" | "polygon" | "polyOut" | "polyEdge"
  | "slot" | "slotOverall" | "slotCenter" | "slotArc3" | "slotArcCenter" | "ellipse" | "ellipsePart" | "spline" | "splineCP" | "point";
/** the constraints, each as a tool: pick one, then tap what it applies to */
export const CON_TOOLS = ["horizontal", "vertical", "coincident", "parallel", "perpendicular", "collinear", "tangent", "equal", "concentric", "midpoint", "symmetric", "onEntity", "fix"] as const;
export type ConTool = `con-${(typeof CON_TOOLS)[number]}`;
export type SketchTool = "photo" | "select" | DrawTool | ConTool | "dimension" | "trim" | "extend" | "break"
  | "fillet" | "chamfer" | "offset" | "mirror" | "pattern" | "project";
export const isConTool = (t: string): t is ConTool => t.startsWith("con-");
/** tools that work on existing geometry (tap to pick) rather than drawing new points */
/** how far the sketch fillet's ball stands in from the rounding (screen px) */
const SK_STEM = 22;
const PICK_TOOLS: SketchTool[] = ["dimension", "trim", "extend", "break", "fillet", "chamfer", "offset", "mirror", "pattern", "project", ...CON_TOOLS.map((c) => `con-${c}` as ConTool)];
export interface OpAction { label: string; icon: string; run: () => void; primary?: boolean; on?: boolean; disabled?: boolean; range?: { value: number; min: number; max: number; step: number; label: string; on: (v: number) => void } }

export interface SketchHost {
  vp: Viewport;
  units: () => Units;
  ctx: () => EvalCtx;
  commit: (label: string) => void;
  toast: (msg: string, kind?: "info" | "warn" | "error", actions?: { label: string; run: () => void }[]) => void;
  changed: () => void;
  finish: () => void;
  exit: () => void;
  /** project the model edge / face under a screen point; resolves to sketch primitives or null */
  project: (clientX: number, clientY: number, touch: boolean) => Promise<{ prims: ProjPrim[]; src: ProjLink["src"] | null } | null>;
  hoverModel: (clientX: number, clientY: number) => void;
  /** the model's bodies as drawn (for snapping to holes, edges and faces under the sketch) */
  meshes?: () => MeshLike[];
  /** bring points into view (above the keypad when it's up): `anchor` with room for a tag round it, `around` as they are */
  reveal?: (anchor: Vec3[], around: Vec3[]) => void;
  /** photo underlay pictures live in the document's asset table */
  asset: (id: string) => string | undefined;
  addAsset: (dataUrl: string) => string;
  /** a family's shortcut key → the shape of it to start (the one used last) */
  toolFor?: (t: SketchTool) => SketchTool;
}

/** Where a tap lands, and what it lines up with — worked out by the snap engine (./snapping) */
type Snap = SnapResult;
/** what the line being drawn lines up with as it goes (level, upright, parallel, tangent…) */
type Lineup = SnapLineup | null;
export { DEFAULT_SNAP, type SnapConfig };

/** constraints' names on chips and badges */
const CON_LABEL: Partial<Record<SkConstraintType, string>> = {
  coincident: "Joined", horizontal: "Horizontal", vertical: "Vertical", parallel: "Parallel", perpendicular: "Perpendicular", collinear: "Collinear", equal: "Equal",
  tangent: "Tangent", fix: "Lock", midpoint: "Midpoint", concentric: "Concentric", onEntity: "On line", symmetric: "Symmetric",
  distance: "Distance", hdistance: "Horizontal distance", vdistance: "Vertical distance", radius: "Radius", diameter: "Diameter", angle: "Angle",
};
/** what each one does (the chips' tooltips) */
const CON_HELP: Partial<Record<SkConstraintType, string>> = {
  horizontal: "Horizontal — keep it level", vertical: "Vertical — keep it upright", parallel: "Parallel — keep these running the same way",
  perpendicular: "Perpendicular — keep these square to each other (90°)", collinear: "Collinear — keep these two lines on one straight line", equal: "Equal — keep these the same size", tangent: "Tangent — make these meet smoothly, with no corner",
  fix: "Lock — pin this point where it is", midpoint: "Midpoint — keep the point in the middle of the line", concentric: "Concentric — give these the same centre",
  onEntity: "On — keep the point on it (it can still slide along)", symmetric: "Symmetric — mirror the two points across the line", coincident: "Join — make these two points one",
};

/** what to tap for each constraint tool */
const CON_TAP: Partial<Record<SkConstraintType, string>> = {
  horizontal: "Tap a line, or two points, to make it level", vertical: "Tap a line, or two points, to make it upright",
  coincident: "Tap two points to join them", parallel: "Tap two lines to make them parallel", perpendicular: "Tap two lines to set them square",
  collinear: "Tap two lines to put them on one straight line",
  tangent: "Tap a line and a curve, or two curves, so they meet smoothly", equal: "Tap two lines, or two circles or arcs, to make them the same size",
  concentric: "Tap two circles or arcs to give them the same centre", midpoint: "Tap a point and a line to put the point in its middle",
  symmetric: "Tap two points, then the line they mirror across", onEntity: "Tap a point and the line or curve it should sit on",
  fix: "Tap a point or a line to pin it where it is",
};

const COL = {
  ref: 0x8e5bd6, refDark: 0xb894f0,
  line: 0x1f2933, lineDark: 0xe8edf0, constr: 0x6f8291, sel: 0xf2b33d, hover: 0xf2b33d, ok: 0x2e8c86, fill: 0x2e8c86, pending: 0x2e8c86,
  // how constrained: green for what's fixed in place; blue to point out what can still move
  done: 0x1f8a52, doneDark: 0x5fcf8f, free: 0x2f7fe0, freeDark: 0x74afff,
};

export class Sketcher {
  sk!: SketchFeature;
  /** how the tool in use works (Centerline and Line + arc work as Line, the control-point spline as Spline) */
  tool: SketchTool = "line";
  /** the tool as picked: the variant (Centerline, 3-point rectangle…), what the menus show */
  toolId: SketchTool = "line";
  /**
   * Back to Select once a tool has done its job (a shape drawn, a corner rounded, a constraint added) — the phone's
   * way; on a desktop the tool stays until another is picked. `sticky`: this one stays anyway (a long-press on it).
   */
  autoSelect = false;
  sticky = false;
  /** the lines or curves picked so far (tangent circles) */
  private picks: string[] = [];
  /** how far round the pointer has gone (centre arcs, part ellipses): + anticlockwise */
  private sweep = { acc: 0, prev: 0, key: "" };
  construction = false;
  selection = new Set<string>();
  group = new THREE.Group();
  // (what's drawn in these is redrawn all the time — the preview on every move of the pointer: clearing them frees it)
  private drawGroup: THREE.Group = new OwnGroup();
  private previewGroup: THREE.Group = new OwnGroup();
  private gridGroup: THREE.Group = new OwnGroup();
  private labels: { remove: () => void }[] = [];
  private pts: V2[] = [];             // pending clicks for current tool
  private ptSnaps: Snap[] = [];
  private cursor: Snap | null = null;
  private chainStart: string | null = null;
  private lastPointId: string | null = null;
  private drag: { point?: string; points?: { id: string; off: V2 }[]; start: V2; moved: boolean; pointerId: number; type: string; panning?: boolean } | null = null;
  private pill: HTMLElement | null = null;
  private pillInputs: { key: string; input: HTMLInputElement }[] = [];
  private polySides = 6;
  /** final click placed, waiting for Enter / ✓ (pill focused) */
  private pending = false;
  private pendingBase: V2[] = [];
  private pendingLine: { p: V2; snap: Snap; hv: Lineup } | null = null;
  /** the last line drawn in the chain (a new one can be square to it) */
  private lastLineId: string | null = null;
  /** first point is being dragged before release */
  private firstDrag = false;
  private coordTag: { el: HTMLElement; lbl: { set: (p: Vec3) => void; remove: () => void } } | null = null;
  snapCfg: SnapConfig = { ...DEFAULT_SNAP };
  private dimPending: { refs: string[]; kind: SkConstraintType; at: V2 } | null = null;
  private regions: Region[] = [];
  private dark = false;
  private hoverId: string | null = null;
  private lastTap: { t: number; x: number; y: number; id: string | null } = { t: 0, x: 0, y: 0, id: null };
  active = false;
  // editing tools (fillet / offset / mirror / pattern)
  private opTarget: string | null = null;              // fillet: corner point · offset: entity
  private opPhase: "select" | "line" | "params" = "select";
  private opVals: Record<string, string> = {};
  private opError = "";
  private opHighlight = new Set<string>();
  private patKind: "linear" | "circular" = "linear";
  private patCenter: V2 = [0, 0];
  private offFlip = false;
  private projecting = false;
  /** a dragged point would join what it's over, on letting go (and what it'd be) */
  private dropAt: Snap | null = null;
  /**
   * Something won't follow the finger: the points held, the constraints holding them (lit red, with Remove buttons
   * once it's let go) and why, in words. `live` while the drag is on; afterwards it stays a few seconds.
   */
  held: { pts: string[]; cons: string[]; why: string; live: boolean } | null = null;
  private heldTimer = 0;
  private heldAt = 0;
  private dragTag: { el: HTMLElement; lbl: { set: (p: Vec3) => void; remove: () => void; offset: (o: [number, number]) => void } } | null = null;
  /** show every constraint's badge (off: only those on what's selected) */
  showCons = (() => { try { return localStorage.getItem("dadcad.showCons") !== "0"; } catch { return true; } })();
  setShowCons(on: boolean) {
    this.showCons = on;
    try { localStorage.setItem("dadcad.showCons", on ? "1" : "0"); } catch { /* private window */ }
    this.render(); this.host.changed();
  }

  /** the photo to trace over (and its Photo tool) */
  readonly photo: UnderlayEditor;
  constructor(private host: SketchHost) {
    this.photo = new UnderlayEditor({
      vp: host.vp, sk: () => this.sk, local: (e) => this.local(e), units: host.units, ctx: host.ctx,
      asset: host.asset, addAsset: host.addAsset, toast: host.toast,
      commit: (l) => this.host.commit(l), changed: () => this.host.changed(),
      addDrawing: (prims, label) => this.addDrawing(prims, label),
    });
    this.group.add(this.photo.group, this.gridGroup, this.drawGroup, this.previewGroup);
    this.gridGroup.userData.noFit = true; this.previewGroup.userData.noFit = true;
    this.group.matrixAutoUpdate = false;
  }

  // -------------------------------------------------------------- lifecycle
  begin(sk: SketchFeature) {
    this.sk = sk;
    this.freedom = null; this.freedomSig = ""; this.freedomIds.clear(); this.showFree = false;
    ensureSystemGeometry(sk);
    this.active = true;
    this.selection.clear();
    this.resetTool();
    const vp = this.host.vp;
    const pl = sk.plane;
    const x = new THREE.Vector3(...pl.xDir), n = new THREE.Vector3(...pl.normal), y = new THREE.Vector3().crossVectors(n, x);
    this.group.matrix.makeBasis(x, y, n).setPosition(...pl.origin);
    this.group.matrixWorldNeedsUpdate = true;
    vp.sketchGroup.add(this.group);
    vp.handler = {
      down: (e) => this.onDown(e), move: (e) => this.onMove(e), up: (e) => this.onUp(e),
      hover: (e) => this.onHover(e), cancel: () => this.onCancelGesture(),
    };
    vp.rotateEnabled = false;
    vp.lookAtPlane(pl);
    vp.setOrtho(true);
    vp.setGridVisible(false);
    vp.onCameraChange = () => this.onCamera();
    this.dark = document.documentElement.dataset.theme === "dark";
    this.solve();
    this.render();
    this.photo.sync(true);
    const nb = (sk.links ?? []).filter((l) => l.broken).length;
    if (nb) this.host.toast(`${nb === 1 ? "A projection has" : `${nb} projections have`} lost ${nb === 1 ? "its" : "their"} source in the model — shown dashed red. Select to unlink, or delete and project again.`, "warn");
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keydown", this.onModKey); window.addEventListener("keyup", this.onModKey);
    this.forgetSnaps(); this.noSnap = false;
  }
  end() {
    this.active = false;
    this.fingerUp();
    clearTimeout(this.heldTimer); this.held = null; this.dropAt = null; this.hideDragTag(); this.hideSnapTag();
    clearTimeout(this.freedomTimer);
    if (this.labelsDue) { cancelAnimationFrame(this.labelsDue); this.labelsDue = 0; }
    this.photo.close();
    this.closePill();
    this.clearLabels();
    this.filletBall?.lbl.remove(); this.filletBall = null;
    const vp = this.host.vp;
    vp.sketchGroup.remove(this.group);
    vp.handler = null;
    vp.rotateEnabled = true;
    vp.setGridVisible(true);
    vp.onCameraChange = () => {};
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keydown", this.onModKey); window.removeEventListener("keyup", this.onModKey);
  }
  setTool(t: SketchTool, sticky = false) {
    queueMicrotask(() => this.placeFilletBall());
    clearTimeout(this.heldTimer); this.held = null;
    const had = new Set(this.selection);
    if (this.pending) this.acceptPending();
    this.finishChain();
    if (this.tool === "photo" && t !== "photo") this.photo.close();
    this.sticky = sticky;
    this.toolId = t;
    this.tool = t === "centerline" || t === "lineArc" ? "line" : t === "splineCP" ? "spline" : t;
    this.forgetSnaps();
    if (t === "photo") this.photo.open();
    this.resetTool();
    if (t === "mirror" || t === "pattern") {
      // keep what was selected: entities only (whole shapes)
      for (const id of [...this.selection]) { const e = this.ent(id); if (!e || isSystem(id)) this.selection.delete(id); }
    } else if (t !== "select") this.selection.clear();
    // a constraint picked with what it applies to already selected: added straight away
    if (isConTool(t) && had.size) {
      for (const id of had) if (!this.sk.constraints.some((c) => c.id === id)) this.selection.add(id);
      if (this.conTry()) return;
      this.selection.clear();
    }
    this.render();
    this.host.changed();
  }
  /** a tool has done its job: back to Select (phones), unless it was made to stay */
  private toolDone() {
    if (this.autoSelect && !this.sticky && this.tool !== "select") this.setTool("select");
  }
  private resetTool() {
    this.pts = []; this.ptSnaps = []; this.chainStart = null; this.lastPointId = null; this.dimPending = null;
    this.pending = false; this.pendingLine = null; this.pendingBase = []; this.firstDrag = false; this.hideCoord(); this.hideSnapTag(); this.lastLineId = null;
    this.opTarget = null; this.opPhase = "select"; this.opError = ""; this.opHighlight.clear(); this.offFlip = false;
    this.picks = []; this.sweep.key = ""; this.arcDrag = false;
    this.closePill();
    this.previewGroup.clear();
  }
  look3D(on: boolean) {
    const vp = this.host.vp;
    vp.rotateEnabled = on;
    if (!on) vp.lookAtPlane(this.sk.plane);
    vp.setOrtho(!on);
  }
  /**
   * The view moved. Labels already follow the camera (the viewport re-places them every frame); what a move changes is
   * where there's room for them, which means making them all again — so that's done once a frame, however many moves
   * the pointer reports in it (a pinch on a 120 Hz phone reports several).
   */
  private onCamera() {
    if (!this.labelsDue) this.labelsDue = requestAnimationFrame(() => { this.labelsDue = 0; if (this.active) this.renderLabelsOnly(); });
    this.updateGrid(); this.photo.sync(); if (this.filletBall) this.placeFilletBall();
  }
  private labelsDue = 0;
  /**
   * Points and entities by id, for as long as one redraw takes. `pt` and `ent` search the whole sketch, and a redraw
   * asks them thousands of times (every badge, every dimension, every line's ends): with a few hundred entities that
   * was most of a redraw. Nothing changes the sketch while it's being drawn, so the tables can't go stale.
   */
  private look: { p: Map<string, SkPoint>; e: Map<string, SkEntity> } | null = null;
  private looked<T>(fn: () => T): T {
    if (this.look) return fn();
    this.look = { p: new Map(this.sk.points.map((p) => [p.id, p])), e: new Map(this.sk.entities.map((e) => [e.id, e])) };
    try { return fn(); } finally { this.look = null; }
  }

  // -------------------------------------------------------------- geometry helpers
  pt(id: string) { return (this.look ? this.look.p.get(id) : this.sk.points.find((p) => p.id === id))!; }
  ent(id: string) { return this.look ? this.look.e.get(id) : this.sk.entities.find((e) => e.id === id); }
  private pv(id: string): V2 { const p = this.pt(id); return [p.x, p.y]; }
  private pvIn(pts: SkPoint[], id: string): V2 { const p = pts.find((q) => q.id === id); return p ? [p.x, p.y] : [NaN, NaN]; }
  private addPoint(p: V2, snap?: Snap): string {
    if (snap?.kind === "point" && snap.ref) return snap.ref;
    const id = uid("p");
    this.sk.points.push({ id, x: p[0], y: p[1] });
    // only where it is exactly what was snapped to (a typed size may have moved it off)
    if (snap && d2(snap.p, p) < 1e-6) this.snapCons(id, snap);
    return id;
  }
  /** what a point snapped somewhere keeps to: on the line or curve, its middle, a crossing, a circle's quadrant */
  private snapCons(id: string, s: Snap) {
    const onOK = (e?: string) => { const en = e ? this.ent(e) : undefined; return !!en && (en.kind === "line" || en.kind === "circle" || en.kind === "arc" || en.kind === "ellipse" || (en.kind === "spline" && !en.pts.includes(id))); };
    // (on a spline: where along it, so it follows the curve when it's reshaped)
    const onCon = (pt: string, e: string) => {
      const en = this.ent(e);
      if (en?.kind !== "spline") return this.addCon("onEntity", [pt, e]);
      const bs = spanBeziers(en.pts.map((q) => this.pv(q)), !!en.closed && en.pts.length >= 3, en.cp);
      return this.addCon("onEntity", [pt, e], { along: nearestInRange(bs, this.pv(pt), en.range).t });
    };
    if (s.kind === "mid" && onOK(s.entity)) this.addCon("midpoint", [id, s.entity!]);
    else if ((s.kind === "on" || s.kind === "ext" || s.kind === "perp" || s.kind === "tan" || s.kind === "quad" || s.kind === "int") && onOK(s.entity)) {
      onCon(id, s.entity!);
      if (s.kind === "int" && onOK(s.entity2) && this.soft) onCon(id, s.entity2!);
      if (s.kind === "quad" && s.center && this.soft && this.sk.points.some((q) => q.id === s.center)) this.addCon(s.quad === "v" ? "vertical" : "horizontal", [id, s.center]);
    } else if (s.kind === "int" && onOK(s.entity2)) onCon(id, s.entity2!);
  }
  /**
   * A change with suggested constraints (parallel, tangent, equal…, as snapped): kept with them if they fit; if they
   * don't (they'd clash with what's there), made again without them — the shape is what was asked for, they're extra.
   */
  private mutateSoft(label: string, fn: () => void): boolean {
    this.soft = true;
    const r = this.tryChange(fn);
    if (r.ok) { this.regions = findRegions(this.sk); this.host.commit(label); this.render(); this.host.changed(); return true; }
    this.soft = false;
    try { return this.mutate(label, fn); } finally { this.soft = true; }
  }
  private addEnt(e: Omit<SkEntity, "id">): string {
    const id = uid("e");
    this.sk.entities.push({ ...(e as any), id, construction: this.construction || (e as any).construction });
    return id;
  }
  /**
   * Shapes from a DXF or SVG, at true size, as ordinary sketch geometry: ends that meet share a point (so outlines
   * close into regions), arcs and circles stay arcs and circles, curves become splines through points along them.
   */
  addDrawing(prims: VPrim[], label = "Import drawing"): number {
    let n = 0;
    const [lo, hi] = primsBox(prims);
    const tol = Math.max(1e-4, 1e-6 * Math.max(hi[0] - lo[0], hi[1] - lo[1]));
    this.mutate(label, () => {
      const grid = new Map<string, string>();
      const key = (p: V2) => `${Math.round(p[0] / tol)},${Math.round(p[1] / tol)}`;
      const P = (p: V2): string => {
        const k = key(p); const hit = grid.get(k); if (hit) return hit;
        const id = uid("p"); this.sk.points.push({ id, x: p[0], y: p[1] }); grid.set(k, id); return id;
      };
      const ent = (e: any) => { this.sk.entities.push({ ...e, id: uid("e") }); n++; };
      const close = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol * 2;
      for (const p of prims) {
        if (p.k === "line") { if (!close(p.a, p.b)) ent({ kind: "line", p1: P(p.a), p2: P(p.b) }); }
        else if (p.k === "circle") ent({ kind: "circle", c: P(p.c), r: p.r });
        else if (p.k === "arc") ent({ kind: "arc", c: P(p.c), s: P([p.c[0] + p.r * Math.cos(p.a0), p.c[1] + p.r * Math.sin(p.a0)]), e: P([p.c[0] + p.r * Math.cos(p.a1), p.c[1] + p.r * Math.sin(p.a1)]), r: p.r });
        else if (p.k === "poly") {
          const pts = p.closed ? [...p.pts, p.pts[0]] : p.pts;
          for (let i = 0; i + 1 < pts.length; i++) if (!close(pts[i], pts[i + 1])) ent({ kind: "line", p1: P(pts[i]), p2: P(pts[i + 1]) });
        } else if (p.k === "bez") {
          // a few points along each Bézier, more on longer ones; the spline is drawn through them
          const ids: string[] = [];
          p.b.forEach((b, i) => {
            const len = Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1]) + Math.hypot(b[2][0] - b[1][0], b[2][1] - b[1][1]) + Math.hypot(b[3][0] - b[2][0], b[3][1] - b[2][1]);
            const k = Math.max(2, Math.min(8, Math.round(len / 4)));
            for (let j = i === 0 ? 0 : 1; j <= k; j++) {
              const q = bezPt(b, j / k);
              const id = j === 0 || (j === k && (i === p.b.length - 1)) ? P(q) : (() => { const pid = uid("p"); this.sk.points.push({ id: pid, x: q[0], y: q[1] }); return pid; })();
              ids.push(id);
            }
          });
          if (p.closed && ids.length > 2 && ids[0] === ids[ids.length - 1]) ids.pop();
          if (ids.length >= 2) ent({ kind: "spline", pts: ids, ...(p.closed ? { closed: true } : {}) });
        } else ent({ kind: "point", p: P(p.p) });
      }
    }, { explicit: true });
    return n;
  }
  private addCon(type: SkConstraintType, refs: string[], extra: Partial<SkConstraint> = {}): SkConstraint {
    const c: SkConstraint = { id: uid("c"), type, refs, ...extra };
    this.sk.constraints.push(c);
    return c;
  }
  private solve(drag: { point: string; x: number; y: number }[] = []): boolean {
    const r = solveSketch(this.sk, this.host.ctx(), drag);
    syncSplineEnds(this.sk);
    if (!r.ok && drag.length === 0 && r.conflicting.length) this.host.toast("Those constraints fight each other — removed the last one", "warn");
    this.regions = findRegions(this.sk);
    return r.ok;
  }
  /**
   * Run a mutation; roll it back if the solver can't satisfy it — and say why in plain words: which constraints
   * already there it clashes with (with `replace`, a button that swaps those out — offered only once it's been tried
   * and works). With `explicit` (a constraint asked for on its own), one that only repeats what's already held is
   * turned down too. `not`: constraints never to blame (the dimension being changed).
   */
  private mutate(label: string, fn: () => void, opts: { explicit?: boolean; replace?: boolean; not?: string[]; keep?: Keep } = {}): boolean {
    const res = this.tryChange(fn, opts);
    if (res.ok) {
      this.regions = findRegions(this.sk);
      this.host.commit(label);
      this.render();
      this.host.changed();
      return true;
    }
    let acts: { label: string; run: () => void }[] | undefined;
    if (opts.replace && res.blame.length && res.blame.length <= 4 && res.why !== "repeat") {
      // would it work without them? (tried, then put back)
      const gone = new Set(res.blame);
      const swap = () => { this.sk.constraints = this.sk.constraints.filter((c) => !gone.has(c.id)); fn(); };
      const snap = this.snapshot();
      const t = this.tryChange(swap, { not: opts.not, keep: opts.keep });
      this.restore(snap);
      if (t.ok) {
        const one = res.blame.length === 1 ? this.sk.constraints.find((c) => c.id === res.blame[0]) : null;
        acts = [{ label: one ? `Replace ${this.conName(one)}` : "Replace them", run: () => { this.mutate(label, swap, { not: opts.not, keep: opts.keep }); } }];
      }
    }
    if (res.msg) this.host.toast(res.msg, res.why === "repeat" ? "info" : "warn", acts);
    this.render();
    return false;
  }
  /**
   * Solve with what should stay held for real — the points pinned, the sizes fixed — and leave the sketch at that
   * answer: then what stays hasn't moved at all (not "by a hundredth"). First with everything asked for, then with
   * only the points; false (and the sketch as it was) when neither can be done with the constraints there are.
   */
  private settleKeeping(keep: Keep): boolean {
    const sk = this.sk, before = { p: sk.points.map((p) => [p.x, p.y] as V2), r: sk.entities.map((e) => (e.kind === "circle" || e.kind === "arc" ? e.r : 0)) };
    const put = () => { sk.points.forEach((p, i) => { p.x = before.p[i][0]; p.y = before.p[i][1]; }); sk.entities.forEach((e, i) => { if (e.kind === "circle" || e.kind === "arc") e.r = before.r[i]; }); };
    const real = sk.constraints;
    const pins: SkConstraint[] = (keep.points ?? []).filter((id) => !isSystem(id)).flatMap((id) => { const p = sk.points.find((q) => q.id === id); return p && !p.fixed ? [{ id: "keep_" + id, type: "fix" as const, refs: [id], at: [p.x, p.y] as V2 }] : []; });
    const sizes: SkConstraint[] = [
      ...(keep.radii ?? []).flatMap((id) => { const e = this.ent(id); return e && (e.kind === "circle" || e.kind === "arc") ? [{ id: "keepr_" + id, type: "radius" as const, refs: [id], value: e.r }] : []; }),
      ...(keep.lengths ?? []).flatMap((id) => { const e = this.ent(id); return e?.kind === "line" ? [{ id: "keepl_" + id, type: "distance" as const, refs: [id], value: d2(this.pv(e.p1), this.pv(e.p2)) }] : []; }),
    ];
    const lens = () => sk.entities.map((e) => (e.kind === "line" ? d2(this.pv(e.p1), this.pv(e.p2)) : 1));
    const was = lens();
    try {
      for (const extra of [[...pins, ...sizes], pins]) {
        if (!extra.length) continue;
        sk.constraints = [...real, ...extra];
        const r = solveSketch(sk, this.host.ctx());
        // (an answer that squashes a line to nothing is no answer)
        if (r.ok && !r.squashed?.length && lens().every((l, i) => l > 1e-6 || was[i] <= 1e-6)) return true;
        put();
      }
      return false;
    } finally { sk.constraints = real; }
  }
  private snapshot() { return JSON.stringify({ p: this.sk.points, e: this.sk.entities, c: this.sk.constraints }); }
  private restore(s: string) { const b = JSON.parse(s); this.sk.points = b.p; this.sk.entities = b.e; this.sk.constraints = b.c; solveSketch(this.sk, this.host.ctx()); syncSplineEnds(this.sk); }
  /** make a change and solve: kept if it works; otherwise put back, with why and which constraints already there to blame */
  private tryChange(fn: () => void, opts: { explicit?: boolean; not?: string[]; keep?: Keep } = {}): { ok: true } | { ok: false; why: "error" | "clash" | "squash" | "repeat"; msg: string; blame: string[] } {
    const before = this.snapshot();
    const had = new Set(this.sk.constraints.map((c) => c.id));
    try { fn(); }
    catch (e: any) { this.restore(before); return { ok: false, why: "error", msg: e?.message && e.message !== "degenerate" ? e.message : "", blame: [] }; }
    const added = this.sk.constraints.filter((c) => !had.has(c.id)).map((c) => c.id);
    const list = (ids: string[]) => { const xs = [...new Set(ids)].map((id) => this.sk.constraints.find((c) => c.id === id)).filter(Boolean).map((c) => this.conName(c!)); return xs.length > 2 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs.join(" and "); };
    // constraints already there about the same geometry as the new ones (what it clashes with, or repeats)
    const overlapping = () => {
      const refs = new Set(this.sk.constraints.filter((c) => added.includes(c.id)).flatMap((c) => c.refs));
      return this.sk.constraints.filter((c) => had.has(c.id) && !opts.not?.includes(c.id) && c.refs.some((x) => refs.has(x)) && !isSystem(c.refs[0]))
        .sort((a, b) => Number(DIMENSIONAL.includes(a.type)) - Number(DIMENSIONAL.includes(b.type))).slice(0, 3).map((c) => c.id);
    };
    // (`keep`: what should stay put if it can — the thing picked first, the size of what comes to it. Held exactly
    // where that works; where it doesn't, as near as the constraints allow)
    const r = solveSketch(this.sk, this.host.ctx(), [], opts.keep && !this.settleKeeping(opts.keep) ? opts.keep : undefined);
    syncSplineEnds(this.sk);
    if (!r.ok) {
      const blame = [...new Set(r.conflicting)].filter((id) => had.has(id) && !opts.not?.includes(id));
      const said = list(blame);
      this.restore(before);
      // it could only be met by squashing a line or circle to nothing
      if (r.squashed?.length) {
        const e = this.sk.entities.find((x) => x.id === r.squashed![0]);
        // (what it clashes with, if anything already there is to blame: the tightest clash the new one is in — a
        // midpoint at a line's own end squashes it alone)
        const tight = (r.conflictGroups ?? []).filter((g) => g.some((id) => added.includes(id))).sort((a, b) => a.length - b.length)[0];
        const others = r.conflicting.length ? (tight ?? r.conflicting).filter((id) => had.has(id) && !opts.not?.includes(id)) : overlapping();
        const what = !e || e.kind === "line" ? "a line" : `a ${e.kind}`, by = list(others);
        return { ok: false, why: "squash", blame: others, msg: `That would squash ${what} to nothing${by ? ` — it clashes with ${by}` : ""}` };
      }
      // no clash proven, but these pulled against each other where it got stuck
      if (r.stuck) return { ok: false, why: "clash", blame, msg: said ? `Couldn't make that work with ${said} — try a different value` : "Couldn't solve that — try a different value" };
      return { ok: false, why: "clash", blame, msg: said ? `That clashes with ${said} — both can't be true at once` : r.conflicting.length ? "That would over-constrain the sketch" : "Couldn't solve that — try a different value" };
    }
    // solved — but only by squashing a line or circle to nothing (Horizontal and Vertical on one line, say): no good
    const B = JSON.parse(before) as { p: SkPoint[]; e: SkEntity[] };
    const flat = (e: SkEntity, at: (id: string) => V2) => (e.kind === "line" && d2(at(e.p1), at(e.p2)) < 1e-6) || ((e.kind === "circle" || e.kind === "arc") && e.r < 1e-6);
    const sized = new Set(B.e.filter((e) => !isSystem(e.id) && !e.ref && !flat(e, (id) => this.pvIn(B.p, id))).map((e) => e.id));
    const squashed = this.sk.entities.filter((e) => sized.has(e.id) && flat(e, (id) => this.pv(id)));
    if (squashed.length) {
      const blame = overlapping(), said = list(blame);
      const what = squashed[0].kind === "line" ? "a line" : `a ${squashed[0].kind}`;
      this.restore(before);
      return { ok: false, why: "squash", blame, msg: `That would squash ${what} to nothing${said ? ` — it clashes with ${said}` : ""}` };
    }
    if (opts.explicit && added.some((id) => r.redundant.includes(id))) {
      // what it repeats, exactly (the solver works it out)
      const rep = added.filter((id) => r.redundant.includes(id)).flatMap((id) => r.redundantBy?.[id] ?? []).filter((id) => had.has(id));
      const by = list(rep.length ? rep : overlapping());
      this.restore(before);
      return { ok: false, why: "repeat", blame: [], msg: by ? `Already held that way — by ${by}` : "Already held that way by what's there" };
    }
    return { ok: true };
  }

  // -------------------------------------------------------------- snapping
  private tol(px = 14, touch = false) { return this.host.vp.pixelSize() * (touch ? px * 1.7 : px); }
  gridStep(): number {
    const ps = this.host.vp.pixelSize() * 18; // ≥ 18px per grid cell
    const units = this.host.units();
    const base = units === "in" ? 25.4 / 16 : 0.5;
    const steps = units === "in" ? [1, 2, 4, 8, 16, 32, 64, 160] : [1, 2, 10, 20, 100, 200, 1000, 2000];
    for (const s of steps) if (base * s >= ps) return base * s;
    return base * steps[steps.length - 1];
  }
  /** hold Alt (or Ctrl / ⌘) to put a point exactly where it is, snapping nothing */
  private noSnap = false;
  /** the on-screen Snap button held down (a phone's Alt): snapping off until it's let go */
  private snapHeld = false;
  /** stepping through snaps that overlap (Tab, or holding still on a phone): which one, and where it started */
  private pickIdx = 0;
  private pickAt: V2 | null = null;
  private holdTimer = 0;
  private holdAt: V2 | null = null;
  /** the magnifier above the finger, and where the finger is */
  private _loupe: Loupe | null = null;
  private get loupe() { return (this._loupe ??= new Loupe(this.host.vp)); }
  private finger: { x: number; y: number } | null = null;
  /** the last snap (it holds a little past its reach) and what it was for */
  private lastSnap: Snap | null = null;
  private lastSnapFor = "";
  /** points and lines passed over a moment ago — to line up with, and to run parallel to or on from */
  private acq: { ref?: string; p?: V2 }[] = [];
  private hotLines: string[] = [];
  private lastRaw: { raw: V2; touch: boolean } | null = null;
  /** add the constraints a snap only suggests (parallel, tangent, equal…) — off for a second try when they don't fit */
  private soft = true;

  /** where a point put here lands: the snap engine, given the sketch as it is and what's being drawn */
  private snap(raw: V2, touch: boolean, exclude: Set<string> = new Set()): Snap {
    this.lastRaw = { raw, touch };
    const cfg = this.snapCfg;
    if (!cfg.enabled || this.noSnap || this.snapHeld) { this.lastSnap = null; return { p: raw, kind: "free" }; }
    const ctx = this.snapContext(exclude);
    const forKey = `${this.tool}|${ctx.anchor?.join(",") ?? ""}|${[...exclude].join(",")}`;
    const sticky = forKey === this.lastSnapFor ? this.lastSnap : null;
    // a choice made with Tab (or by holding still) lasts until the pointer moves on
    if (this.pickIdx && (forKey !== this.lastSnapFor || !this.pickAt || Math.hypot(raw[0] - this.pickAt[0], raw[1] - this.pickAt[1]) > 6 * this.host.vp.pixelSize() * (touch ? 1.7 : 1))) { this.pickIdx = 0; this.pickAt = null; }
    const s = findSnap(this.snapGeom(exclude), {
      pick: this.pickIdx,
      raw, px: this.host.vp.pixelSize(), touch, cfg, step: this.snapStep(), tool: ctx.tool, anchor: ctx.anchor, prevLine: ctx.prevLine,
      tangentFrom: ctx.tangentFrom, track: ctx.track, hotLines: this.hotLines.filter((id) => !exclude.has(id) && this.ent(id)), sticky,
    });
    this.lastSnap = s; this.lastSnapFor = forKey;
    this.acquire(s);
    return s;
  }
  /** the sketch, as the snap engine sees it: points, lines (and the axes), circles and arcs, and the part below */
  private snapGeom(exclude: Set<string>): SnapGeom {
    const role = new Map<string, "center" | "point">();
    for (const e of this.sk.entities) {
      if (e.kind === "circle" || e.kind === "arc" || e.kind === "ellipse") role.set(e.c, "center");
      else if (e.kind === "point" && !role.has(e.p)) role.set(e.p, "point");
    }
    const g: SnapGeom = { points: [], lines: [], circles: [], model: this.snapCfg.model ? this.modelSnaps() : null };
    const P = new Map<string, V2>(this.sk.points.map((p) => [p.id, [p.x, p.y]]));
    const pv = (id: string): V2 => P.get(id) ?? [NaN, NaN];
    for (const p of this.sk.points) {
      if (exclude.has(p.id) || p.id === "oX" || p.id === "oY") continue;
      g.points.push({ id: p.id, p: [p.x, p.y], role: p.id === ORIGIN ? "origin" : role.get(p.id) ?? "end" });
    }
    for (const e of this.sk.entities) {
      if (exclude.has(e.id)) continue;
      if (e.kind === "line") {
        if (e.id === AX_X) g.lines.push({ id: e.id, a: [0, 0], b: [1, 0], axis: "x" });
        else if (e.id === AX_Y) g.lines.push({ id: e.id, a: [0, 0], b: [0, 1], axis: "y" });
        else if (!isSystem(e.id)) g.lines.push({ id: e.id, a: pv(e.p1), b: pv(e.p2) });
      } else if (e.kind === "circle") g.circles.push({ id: e.id, c: pv(e.c), r: e.r, cid: e.c });
      else if (e.kind === "spline" && this.snapCfg.splines && e.pts.length >= 2 && !e.pts.some((id) => exclude.has(id))) {
        (g.splines ??= []).push({ id: e.id, bs: spanBeziers(e.pts.map(pv), !!e.closed && e.pts.length >= 3, e.cp), range: e.range });
      }
      else if (e.kind === "ellipse" && this.snapCfg.splines && ![e.c, e.a, e.b].some((id) => exclude.has(id))) {
        const cb = curveBeziers(e, pv); if (cb) (g.splines ??= []).push({ id: e.id, bs: cb.bs });
      }
      else if (e.kind === "arc") {
        const c = pv(e.c), a = pv(e.s), b = pv(e.e);
        g.circles.push({ id: e.id, c, r: e.r, cid: e.c, arc: [Math.atan2(a[1] - c[1], a[0] - c[0]), Math.atan2(b[1] - c[1], b[0] - c[0])] });
      }
    }
    return g;
  }
  /** what's being drawn: where it starts (lines line up from there, sizes count from there), the line before, what to line up with */
  private snapContext(exclude: Set<string>): { tool: SnapTool; anchor: V2 | null; prevLine: string | null; tangentFrom: { id: string; c: V2 } | null; track: V2[] } {
    const t = this.tool, n = this.pts.length;
    let tool: SnapTool = t === "select" ? "drag" : PICK_TOOLS.includes(t) ? "pick" : (t as SnapTool);
    let anchor: V2 | null = null, anchorId: string | null = null, anchorSnap: Snap | null = null;
    if (t === "line") {
      if (this.chainStart && this.lastPointId) { anchorId = this.lastPointId; anchor = this.pv(anchorId); }
      else if (n === 1) { anchor = this.pts[0]; anchorSnap = this.ptSnaps[0] ?? null; anchorId = anchorSnap?.kind === "point" ? anchorSnap.ref ?? null : null; }
    } else if ((t === "rect" || t === "rectCenter" || t === "circle" || t === "polygon" || t === "arc" || t === "slot") && n === 1) anchor = this.pts[0];
    else if (t === "spline" && n) anchor = this.pts[n - 1];
    else if ((t === "arc" || t === "slot") && n === 2) tool = "point";
    if (isVariant(t)) {
      // the first edge or axis lines up level / upright from the first tap; a size from a centre rounds like a circle's
      const lineish = ["lineMid", "rect3", "rect3Center", "parallelogram", "polyEdge", "slotOverall", "slotCenter", "ellipse", "ellipsePart"], round = ["arcCenter", "polyOut", "slotArcCenter"];
      const one = n === 1 && (lineish.includes(t) || round.includes(t));
      tool = one ? (lineish.includes(t) ? "line" : "circle") : "point";
      anchor = one ? this.pts[0] : null;
    } else if (t === "arcTangent") tool = "point";
    // the line before, ending where this one starts
    const prev = t === "line" && this.lastLineId && this.lastPointId ? this.ent(this.lastLineId) : undefined;
    const prevLine = prev?.kind === "line" && (prev.p1 === this.lastPointId || prev.p2 === this.lastPointId) ? prev.id : null;
    // a curve it starts on, or at the end of: the line can leave it smoothly
    let tangentFrom: { id: string; c: V2 } | null = null;
    if (t === "line" && anchor) {
      const arc = anchorId ? this.sk.entities.find((e) => e.kind === "arc" && (e.s === anchorId || e.e === anchorId)) : undefined;
      const onC = anchorSnap && (anchorSnap.kind === "on" || anchorSnap.kind === "quad") && anchorSnap.entity ? this.ent(anchorSnap.entity) : undefined;
      const c = arc ?? (onC?.kind === "circle" || onC?.kind === "arc" ? onC : undefined);
      if (c && (c.kind === "arc" || c.kind === "circle")) tangentFrom = { id: c.id, c: this.pv(c.c) };
    }
    // to line up with: points passed over, where the chain started, the shape's own points, and (dragging) a point's neighbours
    const track: V2[] = [];
    for (const a of this.acq) {
      if (a.ref) { if (!exclude.has(a.ref) && this.sk.points.some((p) => p.id === a.ref)) track.push(this.pv(a.ref)); }
      else if (a.p) track.push(a.p);
    }
    if (this.chainStart && this.sk.points.some((p) => p.id === this.chainStart)) track.push(this.pv(this.chainStart));
    for (const p of this.pts) track.push(p);
    const dp = this.drag?.point;
    if (dp) for (const e of this.sk.entities) {
      const ps = this.entityPoints(e);
      if (ps.includes(dp)) for (const id of ps) if (id !== dp && !isSystem(id)) track.push(this.pv(id));
    }
    return { tool, anchor, prevLine, tangentFrom, track };
  }
  /** remember what the pointer passed over: points to line up with, lines to run parallel to or on from */
  private acquire(s: Snap) {
    if (s.kind === "point" && s.ref && s.ref !== ORIGIN) this.remember({ ref: s.ref });
    else if (s.kind === "model" || s.kind === "int" || s.kind === "mid" || s.kind === "quad" || s.kind === "tan") this.remember({ p: s.p });
    const line = (s.kind === "on" || s.kind === "mid") && s.entity && this.ent(s.entity)?.kind === "line" && !isSystem(s.entity) ? s.entity : null;
    if (line) { this.hotLines = [line, ...this.hotLines.filter((x) => x !== line)].slice(0, 4); }
  }
  private remember(a: { ref?: string; p?: V2 }) {
    const same = (b: { ref?: string; p?: V2 }) => (a.ref ? b.ref === a.ref : !!b.p && !!a.p && d2(b.p, a.p) < 1e-9);
    this.acq = [a, ...this.acq.filter((b) => !same(b))].slice(0, 6);
  }
  private forgetSnaps() { this.acq = []; this.hotLines = []; this.lastSnap = null; this.lastSnapFor = ""; }
  /** Alt / Ctrl / ⌘ held or let go: snapping off while held — show it straight away */
  private onModKey = (e: KeyboardEvent) => {
    if (!this.active || !["Alt", "Control", "Meta"].includes(e.key)) return;
    const was = this.noSnap;
    this.noSnap = e.type === "keydown" ? true : e.altKey || e.ctrlKey || e.metaKey;
    if (e.key === "Alt") e.preventDefault(); // (not the browser's menu bar)
    if (was === this.noSnap || !this.lastRaw || this.pending || this.drag || this.tool === "select" || this.tool === "photo" || PICK_TOOLS.includes(this.tool)) return;
    this.cursor = this.snap(this.lastRaw.raw, this.lastRaw.touch);
    if (this.firstDrag || this.needsFirstPoint()) { if (this.coordTag) this.showCoord(this.cursor, this.lastRaw.touch); }
    this.renderPreview(this.lastRaw.touch);
  };
  /**
   * The Snap button held or let go: snapping off while it's down. A point being drawn (even mid-drag, the other
   * finger still on the glass) jumps to where the finger really is, or back to its snap, straight away.
   */
  holdSnap(on: boolean) {
    if (this.snapHeld === on) return;
    this.snapHeld = on;
    if (!this.active || !this.lastRaw || this.pending || this.tool === "select" || this.tool === "photo" || PICK_TOOLS.includes(this.tool)) return;
    this.cursor = this.snap(this.lastRaw.raw, this.lastRaw.touch);
    if (this.firstDrag || this.needsFirstPoint()) { if (this.coordTag) this.showCoord(this.cursor, this.lastRaw.touch); }
    this.renderPreview(this.lastRaw.touch);
  }
  /** grid snap increment: fixed from settings, or follows the zoom level */
  snapStep(): number {
    if (this.snapCfg.gridStep > 0) return this.snapCfg.gridStep;
    return this.gridStep() / (this.host.units() === "in" ? 1 : 2);
  }
  private local(e: { clientX: number; clientY: number }): V2 | null {
    const w = this.host.vp.planePoint(e, this.sk.plane);
    return w ? toLocal(this.sk.plane, w) : null;
  }
  /** a snap in words, for the tag by the finger ("Endpoint", "Horizontal · On circle", "Parallel · Equal length"…) */
  snapName(s: Snap | null): string {
    const w = snapWords(s, { kindOf: (id) => (id === AX_X ? "axisX" : id === AX_Y ? "axisY" : (this.ent(id)?.kind as any)) });
    // overlapping snaps here: which one this is, and how to get the next
    if (s?.alts && (s.overlap ?? 0) >= 2) {
      const which = `${(s.alt ?? 0) + 1} of ${s.alts}`;
      return `${w || "No snap"} · ${which} — ${this.lastRaw?.touch ? "hold still to switch" : "Tab for next"}`;
    }
    return w;
  }
  /** the next of the snaps that overlap where the pointer is */
  private nextSnap(): boolean {
    const s = this.lastSnap, lr = this.lastRaw;
    if (!s?.alts || s.alts < 2 || !lr || this.pending || this.tool === "photo" || PICK_TOOLS.includes(this.tool)) return false;
    if (this.tool === "select" && !this.drag?.point) return false;
    this.pickIdx = ((s.alt ?? 0) + 1) % s.alts;
    this.pickAt = lr.raw;
    if (this.tool === "select") { this.dragPointTo(lr.raw, lr.touch); return true; }
    this.cursor = this.snap(lr.raw, lr.touch);
    if (this.firstDrag || this.needsFirstPoint()) { if (this.coordTag) this.showCoord(this.cursor, lr.touch); }
    this.renderPreview(lr.touch);
    return true;
  }
  /** a finger held still where snaps overlap: step to the next one after a moment, and again while it's held */
  private armHold(on: boolean) {
    clearTimeout(this.holdTimer); this.holdTimer = 0;
    if (!on) return;
    const tick = (ms: number) => {
      this.holdTimer = window.setTimeout(() => {
        if ((this.lastSnap?.overlap ?? 0) >= 2 && this.nextSnap()) tick(1000); else tick(400);
      }, ms);
    };
    tick(1100);
  }
  /** on a phone, while a finger places or drags a point: the magnifier above it, centred on where it lands */
  private showLoupe(touch: boolean, at: V2 | null) {
    if (!touch || !at || !this.finger || !this.drag || this.tool === "photo" || this.snapCfg.loupe === false) { this.loupe.hide(); return; }
    this.loupe.show(this.finger.x, this.finger.y, toWorld(this.sk.plane, at[0], at[1]));
  }
  /** a finger moved: start the hold-still clock over if it moved more than a little */
  private fingerMoved(raw: V2, touch: boolean) {
    if (!touch) return;
    if (!this.holdAt || Math.hypot(raw[0] - this.holdAt[0], raw[1] - this.holdAt[1]) > 4 * this.host.vp.pixelSize()) { this.holdAt = raw; this.armHold(true); }
  }
  private fingerUp() { this.armHold(false); this.holdAt = null; this.finger = null; this._loupe?.hide(); }
  // ---------------------------------------------- snapping to the model under the sketch
  private mSnaps: { key: unknown[]; plane: string; data: ModelSnaps } | null = null;
  /** points and edges of the part that matter to this sketch (worked out once per model and plane) */
  private modelSnaps(): ModelSnaps | null {
    const ms = this.host.meshes?.(); if (!ms?.length) return null;
    const pl = this.sk.plane, pk = JSON.stringify(pl);
    if (this.mSnaps && this.mSnaps.plane === pk && this.mSnaps.key.length === ms.length && this.mSnaps.key.every((k, i) => k === ms[i])) return this.mSnaps.data;
    const data = modelSnapData(ms, pl);
    this.mSnaps = { key: [...ms], plane: pk, data };
    return data;
  }

  /**
   * One step back (Esc, or the phone's Back): pending shape → shape in progress → selection → tool. False when there's
   * nothing left to step back from but the sketch itself.
   */
  stepBack(): boolean {
    if (this.tool === "photo" && this.photo.escape()) return true;
    if (this.opBusy) this.opBack();
    else if (this.pending) this.cancelPending();
    else if (this.dimPending) { this.dimPending = null; this.closePill(); this.render(); }
    else if (this.pts.length || this.chainStart || this.firstDrag) { this.chainStart = null; this.lastPointId = null; this.resetTool(); this.render(); this.host.changed(); }
    else if (this.selection.size) { this.selection.clear(); this.render(); this.host.changed(); }
    else if (this.tool !== "select") this.setTool("select");
    else return false;
    return true;
  }

  // -------------------------------------------------------------- input
  private onKey = (e: KeyboardEvent) => {
    if (!this.active) return;
    const t = e.target as HTMLElement;
    const inField = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA");
    // Esc steps back one level: pending shape → shape in progress → selection → tool → leave the sketch
    if (e.key === "Escape") {
      e.preventDefault();
      (document.activeElement as HTMLElement)?.blur?.();
      if (!this.stepBack()) this.host.exit();
      return;
    }
    // Tab: the next of the snaps that overlap here
    if (e.key === "Tab" && !inField && !this.pill && this.nextSnap()) { e.preventDefault(); return; }
    // Enter confirms: the pending shape, a pending dimension, a line chain — or, when idle, finishes the sketch
    if (e.key === "Enter" && !inField) {
      e.preventDefault();
      if (this.opBusy || ((this.tool === "mirror" || this.tool === "pattern") && this.selection.size)) this.opEnter();
      else if (this.pending) this.acceptPending();
      else if (this.dimPending) this.commitPendingDim();
      else if (this.pts.length || this.chainStart) { this.finishChain(); this.render(); this.host.changed(); }
      else this.host.finish();
      return;
    }
    if (inField) return;
    if ((e.key === "Delete" || e.key === "Backspace") && this.selection.size) { this.deleteSelection(); e.preventDefault(); return; }
    if (/^[0-9.]$/.test(e.key) && this.pill && this.pillInputs.length) {
      const inp = this.pillInputs[0].input; inp.focus(); inp.value = ""; return; // the keypress lands in the field
    }
    const map: Record<string, SketchTool> = { n: "spline", l: "line", r: "rect", c: "circle", a: "arc", p: "polygon", e: "ellipse", s: "select", d: "dimension", t: "trim", o: "slot", f: "fillet", m: "mirror" };
    const k = map[e.key.toLowerCase()];
    if (!e.ctrlKey && !e.metaKey && !e.altKey && k) { this.setTool(this.host.toolFor?.(k) ?? k); e.preventDefault(); }
    if (e.key.toLowerCase() === "x" && !e.ctrlKey) { this.toggleConstruction(); }
  };

  private onHover(e: PointerEvent) {
    const raw = this.local(e); if (!raw) return;
    this.noSnap = e.altKey || e.ctrlKey || e.metaKey;
    if (this.tool === "photo") return;
    if (this.tool === "project") { this.host.hoverModel(e.clientX, e.clientY); return; }
    if (this.tool === "select" || PICK_TOOLS.includes(this.tool)) {
      const hit = this.opHoverHit(raw);
      if (hit !== this.hoverId) { this.hoverId = hit; this.render(); }
      return;
    }
    if (this.pending) return; // the shape is frozen while its size is being typed
    this.cursor = this.snap(raw, false);
    if (this.needsFirstPoint()) this.showCoord(this.cursor, false); else this.hideCoord();
    this.renderPreview(false);
  }
  private needsFirstPoint() { return this.pts.length === 0 && !(this.tool === "line" && this.chainStart) && !(isVariant(this.tool) && picksCurve(this.tool, 0)); }

  private onDown(e: PointerEvent): boolean {
    const raw = this.local(e); if (!raw) return false;
    this.noSnap = e.altKey || e.ctrlKey || e.metaKey;
    const touch = e.pointerType !== "mouse";
    if (e.pointerType === "mouse" && e.button !== 0) return false;
    if (this.tool === "photo") { const ok = this.photo.down(e, raw); if (ok) this.photoDrag = true; return ok; }
    if (this.tool === "select") {
      this.clearHeld();
      const hit = this.hitTest(raw, touch);
      if (!hit) return false; // empty space: let the viewport pan
      const p = this.sk.points.find((x) => x.id === hit);
      const en = this.ent(hit);
      if (p && !p.fixed) this.drag = { point: hit, start: raw, moved: false, pointerId: e.pointerId, type: e.pointerType };
      else if (en && !isSystem(en.id) && !en.ref) {
        const ids = this.entityPoints(en);
        this.drag = { points: ids.map((id) => ({ id, off: [this.pt(id).x - raw[0], this.pt(id).y - raw[1]] })), start: raw, moved: false, pointerId: e.pointerId, type: e.pointerType };
      } else {
        this.drag = { start: raw, moved: false, pointerId: e.pointerId, type: e.pointerType };
        // the origin or a projection: it can't be dragged — say so if you try
        if (p || en?.ref) (this.drag as any).still = hit;
      }
      (this.drag as any).hit = hit;
      return true;
    }
    if (PICK_TOOLS.includes(this.tool)) {
      this.drag = { start: raw, moved: false, pointerId: e.pointerId, type: e.pointerType };
      return true;
    }
    // drawing tools — a tap while a shape waits for its size accepts it as drawn, then carries on
    if (this.pending) this.acceptPending();
    // Line + arc: a press on the end of the chain, dragged away, draws an arc that leaves it smoothly
    this.arcDrag = false;
    if (this.toolId === "lineArc" && this.chainStart && this.lastPointId && this.lastLineId && d2(raw, this.pv(this.lastPointId)) < this.tol(12, touch)) this.arcDrag = !!this.endTangent(this.lastPointId, this.lastLineId);
    this.cursor = this.snap(raw, touch);
    this.drag = { start: raw, moved: false, pointerId: e.pointerId, type: e.pointerType };
    if (this.needsFirstPoint()) {
      // 1st press: the start point follows the finger (with snapping) until release
      this.firstDrag = true;
      this.showCoord(this.cursor, touch);
    }
    this.renderPreview(touch);
    this.finger = { x: e.clientX, y: e.clientY }; this.holdAt = null;
    this.fingerMoved(raw, touch);
    this.showLoupe(touch, this.cursor.p);
    return true;
  }
  /** a point being dragged (Select): to where the pointer is, snapped — showing what it snaps to */
  private dragPointTo(raw: V2, touch: boolean) {
    const pid = this.drag?.point; if (!pid) return;
    const s = this.snap(raw, touch, this.ownGeometry(pid));
    const want = [{ point: pid, x: s.p[0], y: s.p[1] }];
    this.solve(want);
    const stuck = d2(this.pv(pid), s.p) > this.tol(14, touch);
    // over another point, the middle of a line, or a line or curve: letting go joins it there
    this.dropAt = !stuck && this.joinable(pid, s) ? s : null;
    this.dragSnap = stuck ? null : s;
    this.trackHeld(stuck, want, [pid]);
    this.showDragTag(raw);
    this.render();
    // what it's snapping to, drawn as while drawing
    this.previewGroup.clear();
    if (!stuck && s.kind !== "free" && s.kind !== "grid") this.drawSnap(s, s.p, null, touch);
    this.host.vp.requestRender();
    this.showLoupe(touch, s.p);
  }
  private photoDrag = false;
  private onMove(e: PointerEvent) {
    if (this.photoDrag) { const r = this.local(e); if (r) this.photo.move(e, r); return; }
    const raw = this.local(e); if (!raw || !this.drag) return;
    const touch = e.pointerType !== "mouse";
    this.noSnap = e.altKey || e.ctrlKey || e.metaKey;
    if (d2(raw, this.drag.start) > this.tol(touch ? 8 : 3, false)) this.drag.moved = true;
    if (this.tool === "select") {
      if (!this.drag.moved) return;
      if (this.drag.point) {
        this.finger = { x: e.clientX, y: e.clientY };
        this.fingerMoved(raw, touch);
        this.dragPointTo(raw, touch);
      } else if (this.drag.points) {
        const want = this.drag.points.map((q) => ({ point: q.id, x: raw[0] + q.off[0], y: raw[1] + q.off[1] }));
        this.solve(want);
        const lag = Math.max(...want.map((w) => d2(this.pv(w.point), [w.x, w.y])));
        this.trackHeld(lag > this.tol(14, touch), want, want.map((w) => w.point));
        this.showDragTag(raw);
        this.render();
      } else if ((this.drag as any).still && !this.held) {
        const id = (this.drag as any).still as string;
        this.held = { pts: this.sk.points.some((p) => p.id === id) ? [id] : [], cons: [], live: true,
          why: id === ORIGIN ? "The origin can't move — it's the sketch's fixed centre" : "Projected from the model — it stays where the model is. Unlink it or delete it to change it" };
        this.showDragTag(raw);
        this.render();
      } else if ((this.drag as any).still) this.showDragTag(raw);
      return;
    }
    if (PICK_TOOLS.includes(this.tool)) return;
    this.finger = { x: e.clientX, y: e.clientY };
    this.fingerMoved(raw, touch);
    this.cursor = this.snap(raw, touch);
    if (this.firstDrag) this.showCoord(this.cursor, touch);
    this.renderPreview(touch);
    this.showLoupe(touch, this.cursor.p);
  }
  private onUp(e: PointerEvent) {
    this.fingerUp();
    if (this.photoDrag) { this.photoDrag = false; this.photo.up(e); this.host.changed(); return; }
    const raw = this.local(e); const d = this.drag; this.drag = null;
    if (!raw || !d) return;
    const touch = e.pointerType !== "mouse";
    if (this.tool === "select") {
      const hit = (d as any).hit as string | null;
      const drop = this.dropAt; this.dropAt = null; this.dragSnap = null;
      this.hideDragTag(); this.previewGroup.clear();
      if (this.held?.live) this.settleHeld();
      if (d.moved && (d.point || d.points)) {
        if (!(drop && d.point && this.joinAt(d.point, drop))) this.host.commit("Move sketch geometry");
        this.render(); this.host.changed(); return;
      }
      if (d.moved && (d as any).still) { this.render(); this.host.changed(); return; }
      // a double click / double tap on the same thing: open its dimension to change it — timed by the taps themselves
      // (the events' own times), not by when they're handled, so a busy moment after the first tap (a slow phone
      // redrawing, a save) can't turn a quick double tap into two single ones
      const now = e.timeStamp || performance.now(), last = this.lastTap;
      const dbl = !!hit && last.id === hit && now - last.t < (touch ? 450 : 400) && Math.hypot(e.clientX - last.x, e.clientY - last.y) < (touch ? 30 : 20);
      // (a third tap starts over rather than counting as another double)
      this.lastTap = dbl ? { t: 0, x: 0, y: 0, id: null } : { t: now, x: e.clientX, y: e.clientY, id: hit };
      if (hit) {
        if (dbl && this.openDimensionOf(hit)) return;
        if (this.selection.has(hit)) this.selection.delete(hit); else this.selection.add(hit);
      } else this.selection.clear();
      this.render(); this.host.changed();
      return;
    }
    if (this.tool === "dimension") { this.dimensionTap(raw, touch); return; }
    if (this.tool === "trim") { this.trimAt(raw, touch); return; }
    if (this.tool === "extend") { if (!d.moved) this.extendAt(raw, touch); return; }
    if (this.tool === "break") { if (!d.moved) this.breakAt(raw, touch); return; }
    if (isConTool(this.tool)) { if (!d.moved) this.conTap(raw, touch); return; }
    if (PICK_TOOLS.includes(this.tool)) { if (!d.moved) this.opTap(raw, touch, e); return; }
    this.cursor = this.snap(raw, touch);
    if (isVariant(this.tool) && picksCurve(this.tool, this.picks.length)) { this.firstDrag = false; this.hideCoord(); this.pickCurve(raw, touch); return; }
    if (this.arcDrag) {
      this.arcDrag = false;
      if (d.moved && this.lastPointId && this.lastLineId) {
        const from = this.endTangent(this.lastPointId, this.lastLineId);
        const made = from ? this.commitTangentArc(from, this.cursor) : null;
        if (made) {
          if (made.end === this.chainStart) { this.chainStart = null; this.lastPointId = null; this.lastLineId = null; this.closePill(); this.previewGroup.clear(); this.hideSnapTag(); this.toolDone(); return; }
          this.lastPointId = made.end; this.lastLineId = made.arc;
        }
      }
      this.openPill(false); this.renderPreview(touch); this.host.changed();
      return;
    }
    if (this.firstDrag) {
      this.firstDrag = false;
      this.hideCoord();
      if (this.tool === "point") {
        const s = this.cursor;
        if (this.mutateSoft("Point", () => { const id = this.addPoint(s.p, s); this.addEnt({ kind: "point", p: id } as any); })) this.toolDone();
        return;
      }
      if (this.tool === "arcTangent") {
        const s = this.cursor, from = s.kind === "point" && s.ref ? this.endTangentAny(s.ref) : null;
        if (!from) { this.host.toast("Start on the end of a line or arc — the arc leaves it smoothly", "info"); this.previewGroup.clear(); this.host.vp.requestRender(); return; }
      }
      this.pts = [this.cursor.p]; this.ptSnaps = [this.cursor];
      this.openPill(false);
      this.renderPreview(touch);
      this.host.changed();
      return;
    }
    this.placeNext(this.cursor, touch);
  }
  private onCancelGesture() {
    this.fingerUp();
    if (this.photoDrag) { this.photoDrag = false; this.photo.cancelGesture(); }
    this.dropAt = null; this.hideDragTag(); if (this.held?.live) this.clearHeld();
    // a second finger came down (pinch/pan): abandon the point being placed
    if (this.firstDrag) { this.firstDrag = false; this.hideCoord(); this.previewGroup.clear(); this.host.vp.requestRender(); }
    this.drag = null;
  }

  // -------------------------------------------------------------- joining on drop, and what holds a drag
  /** a point's own geometry (its lines, their other ends, what it's joined to): never a target to drop it on */
  private ownGeometry(pid: string): Set<string> {
    const out = new Set<string>([pid]);
    for (const e of this.sk.entities) if (this.entityPoints(e).includes(pid)) { out.add(e.id); for (const q of this.entityPoints(e)) out.add(q); }
    for (const c of this.sk.constraints) if (c.type === "coincident" && c.refs.includes(pid)) for (const r of c.refs) out.add(r);
    return out;
  }
  private inSpline(pid: string) { return this.sk.entities.some((e) => e.kind === "spline" && this.entityPoints(e).includes(pid)); }
  /** would letting go of `pid` here join it to something (another point, a line's middle, a line or curve)? */
  private joinable(pid: string, s: Snap): boolean {
    if (this.inSpline(pid)) return false;
    if (s.kind === "point") return !!s.ref && s.ref !== pid && !this.inSpline(s.ref);
    if (s.kind === "mid" || s.kind === "on" || s.kind === "ext" || s.kind === "quad" || s.kind === "int") {
      const ok = (id?: string) => { const e = id ? this.ent(id) : undefined; return !!e && e.kind !== "point" && !(e.kind === "spline" && e.pts.includes(pid)); };
      if (!ok(s.entity) || (s.kind === "int" && s.entity2 && !ok(s.entity2))) return false;
      return !this.sk.constraints.some((c) => (c.type === "onEntity" || c.type === "midpoint") && c.refs[0] === pid && c.refs[1] === s.entity);
    }
    return false;
  }
  private dropText(s: Snap): string {
    if (s.kind === "point") return s.ref === ORIGIN ? "Let go to join the origin" : `${this.snapName(s)} — let go to join`;
    if (s.kind === "mid") return "Midpoint — let go to join";
    if (s.kind === "int") return "Intersection — let go to join";
    if (s.kind === "quad") return "Quadrant — let go to join";
    if (s.kind === "ext") return "Let go: in line with it";
    const e = s.entity;
    return e === AX_X ? "Let go: on the X axis" : e === AX_Y ? "Let go: on the Y axis" : this.ent(e ?? "")?.kind === "line" ? "Let go: on the line" : "Let go: on the curve";
  }
  /** join a dropped point to what it was dropped on */
  private joinAt(pid: string, s: Snap): boolean {
    const label = s.kind === "point" ? "Join points" : s.kind === "mid" ? "Midpoint" : s.kind === "int" ? "Intersection" : s.kind === "quad" ? "Quadrant" : "On line";
    return this.mutate(label, () => {
      if (s.kind === "point" && s.ref) this.joinPoints(pid, s.ref);
      else this.snapCons(pid, s);
    }, { replace: true });
  }
  /** the tag by the finger while dragging: what letting go will do, or what's holding it */
  /** what a dragged point is snapped to just now */
  private dragSnap: Snap | null = null;
  private showDragTag(raw: V2) {
    const txt = this.dropAt ? this.dropText(this.dropAt) : this.held?.live ? this.held.why : this.dragSnap ? this.snapName(this.dragSnap) : "";
    if (!txt) { this.hideDragTag(); return; }
    const w = toWorld(this.sk.plane, raw[0], raw[1]);
    if (!this.dragTag) {
      const el = h("div", { class: "drag-tag" });
      this.dragTag = { el, lbl: this.host.vp.addLabel(el, w, [0, -64]) };
    } else this.dragTag.lbl.set(w);
    this.dragTag.el.textContent = txt;
    this.dragTag.el.classList.toggle("join", !!this.dropAt);
    this.dragTag.el.classList.toggle("held", !this.dropAt && !!this.held?.live);
    // above the finger — kept on screen near an edge
    const x = this.host.vp.worldToScreen(w)[0], half = this.dragTag.el.offsetWidth / 2, W = this.host.vp.el.clientWidth;
    const cx = Math.min(Math.max(x, half + 8), W - half - 8);
    this.dragTag.lbl.offset([cx - x, -64]);
  }
  private hideDragTag() { this.dragTag?.lbl.remove(); this.dragTag = null; }
  /** while dragging: is it held back? Then find what by (at most a few times a second — it's a few solves) */
  private trackHeld(stuck: boolean, want: DragTarget[], pts: string[]) {
    if (!stuck) { if (this.held?.live) { this.held = null; this.host.changed(); } return; }
    const now = performance.now();
    if (this.held?.live && now - this.heldAt < 180) return;
    this.heldAt = now;
    const was = this.held?.why;
    this.held = { pts, live: true, ...this.holdersOf(want, pts) };
    if (was !== this.held.why) this.host.changed();
  }
  private holdersOf(want: DragTarget[], pts: string[]): { cons: string[]; why: string } {
    const ps = new Set(pts);
    const ents = new Set(this.sk.entities.filter((e) => this.entityPoints(e).some((p) => ps.has(p))).map((e) => e.id));
    const usable = (c: SkConstraint) => c.refs.every((r) => this.ent(r)?.kind !== "spline");
    const direct = this.sk.constraints.filter((c) => usable(c) && c.refs.some((r) => ps.has(r) || ents.has(r)));
    // the rest of what it's joined up with, nearest first
    const near = new Set<string>([...ps, ...ents]);
    for (let pass = 0; pass < 3; pass++) {
      for (const e of this.sk.entities) if (this.entityPoints(e).some((p) => near.has(p)) || near.has(e.id)) { near.add(e.id); for (const p of this.entityPoints(e)) near.add(p); }
      for (const c of this.sk.constraints) if (c.refs.some((r) => near.has(r))) for (const r of c.refs) near.add(r);
    }
    const rest = this.sk.constraints.filter((c) => usable(c) && !direct.includes(c) && c.refs.some((r) => near.has(r)));
    const rank = (c: SkConstraint) => (c.type === "fix" ? 0 : DIMENSIONAL.includes(c.type) ? 1 : 2);
    const order = [...direct.sort((a, b) => rank(a) - rank(b)), ...rest.sort((a, b) => rank(a) - rank(b))];
    const { blockers } = dragBlockers(this.sk, this.host.ctx(), want, order.map((c) => c.id));
    const fixedLink = [...near].some((id) => (this.sk.points.find((p) => p.id === id)?.fixed ?? false));
    if (!blockers.length) {
      const some = direct.filter((c) => c.type === "fix" || DIMENSIONAL.includes(c.type) || c.type === "onEntity" || c.type === "midpoint").slice(0, 3);
      return { cons: some.length ? some.map((c) => c.id) : direct.slice(0, 3).map((c) => c.id),
        why: direct.length || rest.length ? `Held by its dimensions and constraints together${fixedLink ? ", and what it's joined to" : ""}` : "Held by what it's joined to" };
    }
    const top = blockers.slice(0, 3).map((id) => this.sk.constraints.find((c) => c.id === id)!).filter(Boolean);
    const one = top.length === 1 ? top[0] : null;
    const why = one?.type === "onEntity" ? `Held by ${this.conName(one)} — it can only slide along it`
      : one?.type === "fix" ? "Held by Lock — it's pinned in place"
      : `Held by ${top.map((c) => this.conName(c)).join(" · ")}`;
    return { cons: top.map((c) => c.id), why };
  }
  /** the drag's over: keep showing what held it for a few seconds (with Remove buttons) */
  private settleHeld() {
    if (!this.held) return;
    this.held.live = false;
    clearTimeout(this.heldTimer);
    this.heldTimer = window.setTimeout(() => { if (this.held && !this.held.live) { this.held = null; this.render(); this.host.changed(); } }, 7000);
  }
  clearHeld() {
    clearTimeout(this.heldTimer);
    if (!this.held) return;
    this.held = null; this.render(); this.host.changed();
  }

  // -------------------------------------------------------------- drawing tools
  /** a 2nd/3rd click: either more points are needed, or the shape waits for its size */
  private placeNext(s: Snap, touch: boolean) {
    const t = this.tool;
    if (t === "spline") {
      const first = this.pts[0], last = this.pts[this.pts.length - 1];
      const tolC = this.tol(12, touch);
      // tap the first point to close the loop (3+ points), tap the last one again (or double-tap) to finish
      if (this.pts.length >= 3 && (d2(s.p, first) < tolC || (s.kind === "point" && !!s.ref && s.ref === this.ptSnaps[0]?.ref))) { this.commitSpline(true); return; }
      if (d2(s.p, last) < tolC) { if (this.pts.length >= 2) this.commitSpline(false); return; }
      this.pts.push(s.p); this.ptSnaps.push(s);
      this.renderPreview(touch); this.host.changed();
      return;
    }
    if (t === "line") {
      const anchor = this.chainStart && this.lastPointId ? this.pv(this.lastPointId) : this.pts[0];
      if (d2(anchor, s.p) < 1e-6) return;
      // tapping the chain's start point closes the outline straight away
      if (s.kind === "point" && s.ref && s.ref === this.chainStart) { this.commitLine(s.p, s, s.line ?? null); return; }
      this.pendingLine = { p: s.p, snap: s, hv: s.line ?? null };
      this.cursor = s;
      this.enterPending();
      return;
    }
    if (t === "arcTangent") {
      const from = this.ptSnaps[0]?.ref ? this.endTangentAny(this.ptSnaps[0].ref) : null;
      this.pts = []; this.ptSnaps = [];
      if (from && this.commitTangentArc(from, s)) this.toolDone();
      this.previewGroup.clear(); this.host.vp.requestRender(); this.host.changed();
      return;
    }
    if (isVariant(t)) {
      this.pts.push(s.p); this.ptSnaps.push(s);
      if (this.pts.length >= VARIANT_TAPS[t]) {
        this.cursor = s;
        if (shapeFields(t, this.pts, (v) => String(v), this.polySides, this.sweep.acc).length) this.enterPending(); else this.commitVariant({});
      } else { this.renderPreview(touch); this.host.changed(); }
      return;
    }
    this.pts.push(s.p); this.ptSnaps.push(s);
    const need: Record<string, number> = { rect: 2, rectCenter: 2, circle: 2, arc: 3, polygon: 2, slot: 3 };
    if (this.pts.length >= need[t]) { this.cursor = s; this.enterPending(); }
    else this.renderPreview(touch);
  }
  private enterPending() {
    this.pending = true;
    this.pendingBase = this.pts.map((p) => [p[0], p[1]] as V2);
    this.renderPreview(false);
    this.openPill(true); // ready for the exact size (focused with a keyboard; highlighted on a touch screen)
    this.host.changed();
  }
  /** Enter / ✓ / tapping on: build the shape, using whatever values were typed */
  private acceptPending(vals: Record<string, string> = this.pillValues()) {
    if (!this.pending) return;
    this.pending = false;
    const t = this.tool;
    const units = this.host.units();
    const ctx = { ...this.host.ctx(), units };
    try {
      if (t === "line" && this.pendingLine) {
        const a = this.chainStart && this.lastPointId ? this.pv(this.lastPointId) : this.pts[0];
        const pl = this.pendingLine; this.pendingLine = null;
        if (vals.len || vals.ang) {
          const len = vals.len ? evaluate(vals.len, ctx) : d2(a, pl.p);
          const angDeg = vals.ang ? evaluate(vals.ang, { ...ctx, angle: true }) : Math.atan2(pl.p[1] - a[1], pl.p[0] - a[0]) * 180 / Math.PI;
          const p2: V2 = [a[0] + len * Math.cos(angDeg * Math.PI / 180), a[1] + len * Math.sin(angDeg * Math.PI / 180)];
          const nd = ((angDeg % 360) + 360) % 360;
          const dir = Math.abs(nd) < 1e-6 || Math.abs(nd - 180) < 1e-6 ? "h" : Math.abs(nd - 90) < 1e-6 || Math.abs(nd - 270) < 1e-6 ? "v" : null;
          // only the length typed: it still runs the way it snapped (parallel, tangent…)
          const hv: Lineup = !vals.ang && pl.hv ? pl.hv : dir ? { dir, from: a, u: [Math.cos(angDeg * Math.PI / 180), Math.sin(angDeg * Math.PI / 180)] } : null;
          this.commitLine(p2, { p: p2, kind: "free" }, hv, vals.len ? { len, exprLen: vals.len } : undefined);
        } else this.commitLine(pl.p, pl.snap, pl.hv);
        return;
      }
      this.pts = this.pendingBase.map((p) => [p[0], p[1]] as V2);
      this.commitShape(vals);
    } catch { this.host.toast("That isn't a number I understand", "error"); this.pending = true; }
    this.host.changed();
  }
  private cancelPending() {
    this.pending = false; this.pendingLine = null;
    if (this.tool !== "line") { this.pts = []; this.ptSnaps = []; this.picks = []; this.opHighlight.clear(); }
    this.closePill(); this.previewGroup.clear(); this.host.vp.requestRender();
    if (this.tool === "line" && this.chainStart) this.openPill(false);
    this.host.changed();
  }
  /** typed values → live preview while the shape is pending */
  private previewTyped() {
    if (this.opBusy) { this.captureOpVals(); this.renderOpPreview(); return; }
    if (!this.pending) return;
    const vals = this.pillValues();
    const units = this.host.units();
    const ev = (k: string, angle = false) => { try { return vals[k] ? evaluate(vals[k], { ...this.host.ctx(), units, angle }) : undefined; } catch { return undefined; } };
    const t = this.tool;
    if (t === "line" && this.pendingLine) {
      const a = this.chainStart && this.lastPointId ? this.pv(this.lastPointId) : this.pts[0];
      const base = this.pendingLine.p;
      const len = ev("len") ?? d2(a, base);
      const ang = (ev("ang", true) ?? Math.atan2(base[1] - a[1], base[0] - a[0]) * 180 / Math.PI) * Math.PI / 180;
      this.cursor = { p: [a[0] + len * Math.cos(ang), a[1] + len * Math.sin(ang)], kind: "free" };
    } else if (this.pendingBase.length >= 2) {
      const [p0, p1] = this.pendingBase;
      let q: V2 = [p1[0], p1[1]];
      const sx = Math.sign(p1[0] - p0[0]) || 1, sy = Math.sign(p1[1] - p0[1]) || 1;
      const dir = (() => { const l = d2(p0, p1) || 1; return [(p1[0] - p0[0]) / l, (p1[1] - p0[1]) / l] as V2; })();
      if (t === "rect") { const w = ev("w"), hh = ev("h"); q = [w != null ? p0[0] + sx * w : q[0], hh != null ? p0[1] + sy * hh : q[1]]; }
      if (t === "rectCenter") { const w = ev("w"), hh = ev("h"); q = [w != null ? p0[0] + sx * w / 2 : q[0], hh != null ? p0[1] + sy * hh / 2 : q[1]]; }
      if (t === "circle" || t === "polygon") { const dd = ev("d"); if (dd != null) q = [p0[0] + dir[0] * dd / 2, p0[1] + dir[1] * dd / 2]; const n = ev("n", true); if (t === "polygon" && n != null && n >= 3) this.polySides = Math.min(64, Math.round(n)); }
      if (t === "slot") { const l = ev("l"); if (l != null) q = [p0[0] + dir[0] * l, p0[1] + dir[1] * l]; }
      if (t === "polyOut" || t === "polyEdge") { const n = ev("n", true); if (n != null && n >= 3) this.polySides = Math.min(64, Math.round(n)); }
      this.pts = [this.pendingBase[0], q, ...this.pendingBase.slice(2)];
      this.cursor = { p: this.pendingBase[this.pendingBase.length - 1], kind: "free" };
      if (t !== "slot" && t !== "arc") this.cursor = { p: q, kind: "free" };
    }
    this.renderPreview(false);
  }
  private pillValues(): Record<string, string> {
    const vals: Record<string, string> = {};
    for (const p of this.pillInputs) if ((p.input as any).dirty && p.input.value.trim() !== "") vals[p.key] = p.input.value.trim();
    return vals;
  }
  private showCoord(s: Snap, touch: boolean) {
    const u = this.host.units();
    const name = this.snapName(s);
    const txt = `${name ? name + " · " : ""}X ${fmtBare(s.p[0], u)}  Y ${fmtBare(s.p[1], u)}`;
    this.hideSnapTag();
    const w = toWorld(this.sk.plane, s.p[0], s.p[1]);
    if (!this.coordTag) {
      const el = h("div", { class: "coord-tag" });
      const lbl = this.host.vp.addLabel(el, w, [0, touch ? -64 : -30]);
      this.coordTag = { el, lbl };
    }
    this.coordTag.el.textContent = txt;
    this.coordTag.lbl.set(w);
  }
  private hideCoord() { this.coordTag?.lbl.remove(); this.coordTag = null; }
  private snapTag: { el: HTMLElement; lbl: { set: (p: Vec3) => void; remove: () => void } } | null = null;
  private showSnapTag(p: V2, text: string, touch: boolean) {
    if (!text) { this.hideSnapTag(); return; }
    const w = toWorld(this.sk.plane, p[0], p[1]);
    if (!this.snapTag) { const el = h("div", { class: "snap-tag" }); this.snapTag = { el, lbl: this.host.vp.addLabel(el, w, touch ? [0, -60] : [0, -26]) }; }
    else this.snapTag.lbl.set(w);
    if (this.snapTag.el.textContent !== text) this.snapTag.el.textContent = text;
  }
  private hideSnapTag() { this.snapTag?.lbl.remove(); this.snapTag = null; }

  private commitLine(p2: V2, s2: Snap, hv: Lineup, typed?: { len?: number; exprLen?: string }) {
    let closed = false;
    const prev = this.chainStart && this.lastPointId ? this.lastLineId : null;
    const chained = !!(this.chainStart && this.lastPointId);
    this.mutateSoft("Line", () => {
      let a: string;
      if (chained) a = this.lastPointId!;
      else { a = this.addPoint(this.pts[0], this.ptSnaps[0]); this.chainStart = a; }
      const b = this.addPoint(p2, s2);
      const lid = this.addEnt({ kind: "line", p1: a, p2: b, ...(this.toolId === "centerline" ? { construction: true } : {}) } as any);
      // how it lines up: level and upright always; the rest (parallel, tangent, equal…) as long as they fit
      const ref = (id?: string) => (id && this.ent(id) ? id : null);
      const done = new Set<string>();
      const once = (type: SkConstraintType, refs: string[]) => { const k = type + refs.join(); if (!done.has(k)) { done.add(k); this.addCon(type, refs); } };
      if (hv?.dir === "h") once("horizontal", [lid]);
      else if (hv?.dir === "v") once("vertical", [lid]);
      else if (hv?.dir === "p" && prev && this.ent(prev)) once("perpendicular", [prev, lid]);
      else if (this.soft && hv?.dir === "par" && ref(hv.ref)) once("parallel", [hv.ref!, lid]);
      else if (this.soft && hv?.dir === "perp" && ref(hv.ref)) once("perpendicular", [lid, hv.ref!]);
      else if (this.soft && hv?.dir === "tan" && ref(hv.ref)) once("tangent", [lid, hv.ref!]);
      if (s2.kind === "perp" && ref(s2.entity)) once("perpendicular", [lid, s2.entity!]);
      if (this.soft && s2.kind === "tan" && ref(s2.entity)) once("tangent", [lid, s2.entity!]);
      if (this.soft && s2.equal && typed?.len == null && this.ent(s2.equal)?.kind === "line") this.addCon("equal", [s2.equal, lid]);
      this.lastLineId = lid;
      if (typed?.len != null) this.addCon("distance", [lid], { expr: typed.exprLen ?? trimNum(typed.len, 4), value: typed.len });
      this.lastPointId = b;
      closed = b === this.chainStart;
    });
    this.pts = []; this.pending = false; this.pendingLine = null;
    if (closed) { this.chainStart = null; this.lastPointId = null; this.lastLineId = null; this.closePill(); this.previewGroup.clear(); this.hideSnapTag(); this.toolDone(); }
    else { this.openPill(false); this.renderPreview(false); }
  }
  /** build the spline from the tapped points */
  private commitSpline(closed: boolean) {
    const pts = this.pts, snaps = this.ptSnaps;
    this.pts = []; this.ptSnaps = [];
    if (pts.length < 2) { this.previewGroup.clear(); return; }
    this.mutateSoft(closed ? "Closed spline" : "Spline", () => {
      const ids: string[] = [];
      pts.forEach((p, i) => { const id = this.addPoint(p, snaps[i]); if (ids[ids.length - 1] !== id) ids.push(id); });
      if (closed && ids.length > 1 && ids[0] === ids[ids.length - 1]) ids.pop();
      if (ids.length < 2 || (closed && ids.length < 3)) throw new Error("degenerate");
      this.addEnt({ kind: "spline", pts: ids, closed, ...(this.toolId === "splineCP" ? { cp: true } : {}) } as any);
    }) && this.toolDone();
    this.previewGroup.clear();
  }
  /** spline tool: take back the last point */
  undoSplinePoint() { if (this.tool !== "spline" || !this.pts.length) return; this.pts.pop(); this.ptSnaps.pop(); if (!this.pts.length) this.previewGroup.clear(); else this.renderPreview(false); this.host.changed(); }
  private finishChain() {
    if (this.tool === "spline" && this.pts.length >= 2) this.commitSpline(false);
    if (this.pending) this.acceptPending();
    this.hideCoord(); this.hideSnapTag(); this.firstDrag = false;
    this.chainStart = null; this.lastPointId = null; this.lastLineId = null; this.pts = []; this.ptSnaps = [];
    if (this.dimPending) this.commitPendingDim();
    this.closePill(); this.previewGroup.clear();
  }

  private commitShape(typed: Record<string, string> = {}) {
    const t = this.tool;
    if (isVariant(t)) { this.commitVariant(typed); return; }
    if (this.pts.length === 1) this.pts.push(this.cursor?.p ?? [this.pts[0][0] + 10, this.pts[0][1] + 10]);
    if (t === "slot" && this.pts.length === 2) this.pts.push(this.cursor?.p ?? this.pts[1]);
    const [p0, p1, p2] = this.pts;
    const [s0, s1, s2] = this.ptSnaps;
    const units = this.host.units();
    const val = (k: string) => (typed[k] != null && typed[k] !== "" ? evaluate(typed[k], { ...this.host.ctx(), units }) : undefined);
    const ok = this.mutateSoft(t === "rect" || t === "rectCenter" ? "Rectangle" : t === "circle" ? "Circle" : t === "arc" ? "Arc" : t === "polygon" ? "Polygon" : "Slot", () => {
      if (t === "rect" || t === "rectCenter") {
        let c0: V2, c2: V2;
        let w = val("w"), hh = val("h");
        if (t === "rect") {
          c0 = p0; c2 = p1;
          if (w != null) c2 = [c0[0] + Math.sign(c2[0] - c0[0] || 1) * w, c2[1]];
          if (hh != null) c2 = [c2[0], c0[1] + Math.sign(c2[1] - c0[1] || 1) * hh];
        } else {
          const dx = Math.abs(p1[0] - p0[0]), dy = Math.abs(p1[1] - p0[1]);
          const hw = w != null ? w / 2 : dx, hh2 = hh != null ? hh / 2 : dy;
          c0 = [p0[0] - hw, p0[1] - hh2]; c2 = [p0[0] + hw, p0[1] + hh2];
        }
        if (Math.abs(c2[0] - c0[0]) < 1e-6 || Math.abs(c2[1] - c0[1]) < 1e-6) throw new Error("degenerate");
        const a = t === "rect" ? this.addPoint(c0, s0) : this.addPoint(c0);
        const b = this.addPoint([c2[0], c0[1]]);
        // the second corner keeps its snap (on a line, a point) only if a typed size didn't move it off there
        const c = t === "rect" && Math.hypot(c2[0] - p1[0], c2[1] - p1[1]) < 1e-6 ? this.addPoint(c2, s1) : this.addPoint(c2);
        const d = this.addPoint([c0[0], c2[1]]);
        const l1 = this.addEnt({ kind: "line", p1: a, p2: b } as any), l2 = this.addEnt({ kind: "line", p1: b, p2: c } as any);
        const l3 = this.addEnt({ kind: "line", p1: c, p2: d } as any), l4 = this.addEnt({ kind: "line", p1: d, p2: a } as any);
        this.addCon("horizontal", [l1]); this.addCon("horizontal", [l3]); this.addCon("vertical", [l2]); this.addCon("vertical", [l4]);
        if (t === "rectCenter") {
          const cp = this.addPoint(p0, s0);
          this.addEnt({ kind: "point", p: cp, construction: true } as any);
          this.addCon("symmetric", [a, c, cp]);
        }
        if (w != null) this.addCon("hdistance", [a, b], { expr: typed.w, value: w, label: [0, -1] } as any);
        if (hh != null) this.addCon("vdistance", [b, c], { expr: typed.h, value: hh } as any);
        // drawn square: it stays square (unless a size typed in says otherwise)
        if (this.soft && s1?.line?.dir === "square" && w == null && hh == null) this.addCon("equal", [l1, l2]);
      } else if (t === "circle") {
        const r = val("d") != null ? val("d")! / 2 : d2(p0, p1);
        if (r < 1e-6) throw new Error("degenerate");
        const c = this.addPoint(p0, s0);
        const id = this.addEnt({ kind: "circle", c, r } as any);
        if (val("d") != null) this.addCon("diameter", [id], { expr: typed.d, value: val("d") });
        // the same size as another circle, as snapped
        else if (this.soft && s1?.equal && this.ent(s1.equal) && Math.abs(r - d2(p0, s1.p)) < 1e-9) this.addCon("equal", [s1.equal, id]);
      } else if (t === "arc") {
        const cc = circumcenter(p0, p1, p2);
        if (!cc) throw new Error("Points are in a line");
        const r = d2(cc, p0);
        // orientation: arc from p0 to p1 passing through p2
        const a0 = Math.atan2(p0[1] - cc[1], p0[0] - cc[0]), a1 = Math.atan2(p1[1] - cc[1], p1[0] - cc[0]), am = Math.atan2(p2[1] - cc[1], p2[0] - cc[0]);
        const ccw = angleInArc(am, a0, a1);
        const sp = this.addPoint(p0, s0), ep = this.addPoint(p1, s1);
        const c = this.addPoint(cc);
        const id = this.addEnt({ kind: "arc", c, s: ccw ? sp : ep, e: ccw ? ep : sp, r } as any);
        if (val("r") != null) this.addCon("radius", [id], { expr: typed.r, value: val("r") });
      } else if (t === "polygon") {
        const n = Math.max(3, Math.min(64, Math.round(val("n") ?? this.polySides)));
        this.polySides = n;
        const R0 = val("d") != null ? val("d")! / 2 : d2(p0, p1);
        if (R0 < 1e-6) throw new Error("degenerate");
        const start = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
        const c = this.addPoint(p0, s0);
        const circ = this.addEnt({ kind: "circle", c, r: R0, construction: true } as any);
        const ids: string[] = [];
        for (let i = 0; i < n; i++) { const a = start + (2 * Math.PI * i) / n; ids.push(this.addPoint([p0[0] + R0 * Math.cos(a), p0[1] + R0 * Math.sin(a)])); }
        const lines: string[] = [];
        for (let i = 0; i < n; i++) lines.push(this.addEnt({ kind: "line", p1: ids[i], p2: ids[(i + 1) % n] } as any));
        for (const id of ids) this.addCon("onEntity", [id, circ]);
        for (let i = 1; i < n; i++) this.addCon("equal", [lines[0], lines[i]]);
        if (val("d") != null) this.addCon("diameter", [circ], { expr: typed.d, value: val("d") });
      } else if (t === "slot") {
        const len = d2(p0, p1);
        if (len < 1e-6) throw new Error("degenerate");
        const dir: V2 = [(p1[0] - p0[0]) / len, (p1[1] - p0[1]) / len];
        const nrm: V2 = [-dir[1], dir[0]];
        const w = val("w") ?? 2 * Math.abs((p2[0] - p0[0]) * nrm[0] + (p2[1] - p0[1]) * nrm[1]);
        const r = Math.max(1e-3, w / 2);
        const c1 = this.addPoint(p0, s0), c2 = this.addPoint(p1, s1);
        const a = this.addPoint([p0[0] + nrm[0] * r, p0[1] + nrm[1] * r]), b = this.addPoint([p1[0] + nrm[0] * r, p1[1] + nrm[1] * r]);
        const c = this.addPoint([p1[0] - nrm[0] * r, p1[1] - nrm[1] * r]), d = this.addPoint([p0[0] - nrm[0] * r, p0[1] - nrm[1] * r]);
        const la = this.addEnt({ kind: "line", p1: d, p2: c } as any);
        const arcB = this.addEnt({ kind: "arc", c: c2, s: c, e: b, r } as any);
        const lb = this.addEnt({ kind: "line", p1: b, p2: a } as any);
        const arcA = this.addEnt({ kind: "arc", c: c1, s: a, e: d, r } as any);
        this.addEnt({ kind: "line", p1: c1, p2: c2, construction: true } as any);
        this.addCon("tangent", [la, arcB]); this.addCon("tangent", [lb, arcB]); this.addCon("tangent", [la, arcA]); this.addCon("tangent", [lb, arcA]);
        this.addCon("equal", [arcA, arcB]);
        if (val("w") != null) this.addCon("diameter", [arcA], { expr: typed.w, value: val("w") });
        if (val("l") != null) this.addCon("distance", [c1, c2], { expr: typed.l, value: val("l") });
      }
    });
    this.pts = []; this.ptSnaps = []; this.pending = false; this.pendingBase = [];
    this.closePill(); this.previewGroup.clear();
    if (ok) this.toolDone();
  }
  /** build a placed shape variant (./shapes), with the sizes typed for it */
  private commitVariant(vals: Record<string, string>) {
    const t = this.tool as VariantTool;
    const pts = this.pts.slice(), snaps = this.ptSnaps.slice();
    const units = this.host.units(), ctx = this.host.ctx();
    if (vals.n) { const n = evaluate(vals.n, { ...ctx, units: "mm" }); if (n >= 3) this.polySides = Math.min(64, Math.round(n)); }
    const typed: Typed = {};
    for (const [k, v] of Object.entries(vals)) if (k !== "n" && v !== "") typed[k] = { v: evaluate(v, { ...ctx, units }), expr: v };
    const sc = this.shapeCtx();
    const label = t.startsWith("rect") ? "Rectangle" : t === "parallelogram" ? "Parallelogram" : t.startsWith("circle") ? "Circle" : t.startsWith("arc") ? "Arc"
      : t.startsWith("poly") ? "Polygon" : t.startsWith("slot") ? "Slot" : t.startsWith("ellipse") ? "Ellipse" : "Line";
    const self = this;
    const ok = this.mutateSoft(label, () => {
      buildShape(t, pts, snaps, typed, { pt: (p, sn) => self.addPoint(p, sn), ent: (e) => self.addEnt(e as any), con: (ty, r, x) => { self.addCon(ty, r, x); }, get soft() { return self.soft; } }, sc);
    });
    this.pts = []; this.ptSnaps = []; this.picks = []; this.opHighlight.clear(); this.pending = false; this.pendingBase = []; this.sweep.key = "";
    this.closePill(); this.previewGroup.clear(); this.host.vp.requestRender();
    if (ok) this.toolDone(); else this.render();
    this.host.changed();
  }
  private shapeCtx(): ShapeCtx {
    return { sides: this.polySides, sweep: this.sweep.acc, picks: [...this.picks], distTo: (id, p) => this.distToEnt(id, p) };
  }
  /** how far from a line (as if it went on for ever) or a circle's curve */
  private distToEnt(id: string, p: V2): number {
    const e = this.ent(id);
    if (e?.kind === "line") return distToLine(p, this.pv(e.p1), this.pv(e.p2));
    if (e?.kind === "circle" || e?.kind === "arc") return Math.abs(d2(p, this.pv(e.c)) - e.r);
    return 0;
  }
  /** the tangent circles: tap the lines and curves it touches */
  private pickCurve(raw: V2, touch: boolean) {
    const t = this.tool as VariantTool;
    const hit = this.hitTest(raw, touch, true, true);
    const e = hit ? this.ent(hit) : undefined;
    if (!e || !(e.kind === "line" || e.kind === "circle" || e.kind === "arc")) { this.host.toast("Tap a line, circle or arc for the circle to touch", "info"); return; }
    if (this.picks.includes(e.id)) return;
    this.picks.push(e.id); this.pts.push(raw); this.ptSnaps.push({ p: raw, kind: "free" });
    this.opHighlight = new Set(this.picks);
    if (this.pts.length >= VARIANT_TAPS[t]) this.commitVariant({});
    else { this.render(); this.renderPreview(touch); this.host.changed(); }
  }
  /** how far round the pointer has gone, for a centre arc or a part ellipse: which way it runs */
  private trackSweep(t: SketchTool, pts: V2[], p: V2) {
    const tr = trackAngle(t, pts, p); if (!tr) return;
    const key = `${t}${pts.length}`, wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
    if (this.sweep.key !== key) { this.sweep = { acc: wrap(tr.now - tr.start), prev: tr.now, key }; return; }
    this.sweep.acc = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, this.sweep.acc + wrap(tr.now - this.sweep.prev)));
    this.sweep.prev = tr.now;
  }
  /** a press-drag off the end of a Line + arc chain */
  private arcDrag = false;
  /** the way a line or arc runs on out of its end `pid` (for an arc that leaves it smoothly) */
  private endTangent(pid: string, eid: string): { pid: string; eid: string; dir: V2 } | null {
    const e = this.ent(eid), P = this.pv(pid);
    if (e?.kind === "line" && (e.p1 === pid || e.p2 === pid)) {
      const o = this.pv(e.p1 === pid ? e.p2 : e.p1), l = d2(o, P); if (l < 1e-9) return null;
      return { pid, eid, dir: [(P[0] - o[0]) / l, (P[1] - o[1]) / l] };
    }
    if (e?.kind === "arc" && (e.s === pid || e.e === pid)) {
      const c = this.pv(e.c), l = d2(c, P); if (l < 1e-9) return null;
      const k = e.e === pid ? 1 : -1; // anticlockwise at the end, back the other way at the start
      return { pid, eid, dir: [(-(P[1] - c[1]) / l) * k, ((P[0] - c[0]) / l) * k] };
    }
    return null;
  }
  /** …for whichever line or arc ends at `pid` */
  private endTangentAny(pid: string) {
    for (const e of this.sk.entities) if (!isSystem(e.id) && (e.kind === "line" || e.kind === "arc")) { const t = this.endTangent(pid, e.id); if (t) return t; }
    return null;
  }
  /** an arc leaving `from` smoothly, to where `s` is: its end point and its id */
  private commitTangentArc(from: { pid: string; eid: string; dir: V2 }, s: Snap): { end: string; arc: string } | null {
    let out: { end: string; arc: string } | null = null;
    this.mutateSoft("Arc", () => {
      const g = tangentArc(this.pv(from.pid), from.dir, s.p);
      if (!g) throw new Error("That's straight on from the end — draw a line there instead");
      const q = this.addPoint(s.p, s), c = this.addPoint(g.c);
      const id = this.addEnt({ kind: "arc", c, s: g.ccw ? from.pid : q, e: g.ccw ? q : from.pid, r: g.r } as any);
      this.addCon("tangent", [from.eid, id]);
      out = { end: q, arc: id };
    });
    return out;
  }

  // -------------------------------------------------------------- dimension tool
  private dimensionTap(raw: V2, touch: boolean) {
    const hit = this.hitTest(raw, touch, true);
    if (!hit) { if (this.dimPending) this.commitPendingDim(); return; }
    const isPoint = this.sk.points.some((p) => p.id === hit);
    const e = this.ent(hit);
    if (this.sk.constraints.some((c) => c.id === hit)) { const c = this.sk.constraints.find((x) => x.id === hit)!; if (DIMENSIONAL.includes(c.type)) this.editDimension(c); return; }
    const pend = this.dimPending;
    if (!pend) {
      if (e?.kind === "line" && !isSystem(e.id)) this.dimPending = { refs: [hit], kind: "distance", at: raw };
      else if (e?.kind === "circle") this.dimPending = { refs: [hit], kind: "diameter", at: raw };
      else if (e?.kind === "arc") this.dimPending = { refs: [hit], kind: "radius", at: raw };
      else if (isPoint || (e && isSystem(e.id))) { this.dimPending = { refs: [hit], kind: "distance", at: raw }; this.render(); this.host.toast("Now tap a second point or line"); return; }
      else return;
    } else {
      const first = pend.refs[0];
      const fe = this.ent(first);
      const fPoint = this.sk.points.some((p) => p.id === first);
      if (hit === first) return;
      if (fe?.kind === "line" && e?.kind === "line") {
        const parallel = Math.abs(lineAngle(this, fe) - lineAngle(this, e)) % Math.PI;
        const isPar = parallel < 0.01 || Math.abs(parallel - Math.PI) < 0.01;
        if (isPar) this.dimPending = { refs: [first, hit], kind: "distance", at: raw };
        else this.dimPending = { refs: [first, hit], kind: "angle", at: raw };
      } else if ((fPoint || fe?.kind === "circle" || fe?.kind === "arc") && (isPoint || e?.kind === "circle" || e?.kind === "arc")) {
        const pa = this.refPoint(first), pb = this.refPoint(hit);
        const dx = Math.abs(pb[0] - pa[0]), dy = Math.abs(pb[1] - pa[1]);
        const kind: SkConstraintType = dy < 1e-6 ? "hdistance" : dx < 1e-6 ? "vdistance" : "distance";
        this.dimPending = { refs: [first, hit], kind, at: raw };
      } else if ((fPoint && e?.kind === "line") || (fe?.kind === "line" && isPoint)) {
        this.dimPending = { refs: fPoint ? [first, hit] : [hit, first], kind: "distance", at: raw };
      } else return;
    }
    this.openDimPill();
    this.render();
  }
  private refPoint(id: string): V2 {
    const p = this.pt(id); if (p) return [p.x, p.y];
    const e = this.ent(id); if (e && (e.kind === "circle" || e.kind === "arc")) return this.pv(e.c);
    return [0, 0];
  }
  measureDim(kind: SkConstraintType, refs: string[], neg?: boolean): number {
    const [a, b] = refs;
    const ea = this.ent(a), eb = b ? this.ent(b) : undefined;
    switch (kind) {
      case "diameter": return (ea as any).r * 2;
      case "radius": return (ea as any).r;
      case "angle": {
        let d = (lineAngle(this, eb!) - lineAngle(this, ea!)) * 180 / Math.PI;
        d = ((d % 360) + 360) % 360;
        if (neg) d = 360 - d;
        return d;
      }
      case "hdistance": case "vdistance": {
        const pa = ea?.kind === "line" ? this.pv(ea.p1) : this.refPoint(a), pb = ea?.kind === "line" ? this.pv(ea.p2) : this.refPoint(b);
        return Math.abs(kind === "hdistance" ? pb[0] - pa[0] : pb[1] - pa[1]);
      }
      default: {
        if (ea?.kind === "line" && !b) return d2(this.pv(ea.p1), this.pv(ea.p2));
        if (ea?.kind === "line" && eb?.kind === "line") { const p = this.pv(ea.p1); return distToLine(p, this.pv(eb.p1), this.pv(eb.p2)); }
        if (eb?.kind === "line") return distToLine(this.refPoint(a), this.pv(eb.p1), this.pv(eb.p2));
        return d2(this.refPoint(a), this.refPoint(b));
      }
    }
  }
  private openDimPill() {
    const pd = this.dimPending!;
    const units = this.host.units();
    const cur = this.measureDim(pd.kind, pd.refs);
    const isAngle = pd.kind === "angle";
    const label = pd.kind === "diameter" ? "Ø" : pd.kind === "radius" ? "R" : isAngle ? "∠" : pd.kind === "hdistance" ? "↔" : pd.kind === "vdistance" ? "↕" : "⟷";
    const fields = [{ key: "v", label, value: isAngle ? trimNum(cur, 2) : fmtBare(cur, units) }];
    this.showPill(pd.at, fields, (vals) => { this.commitPendingDim(vals.v); }, true,
      pd.refs.length === 2 && pd.kind !== "angle" ? [
        { label: "Aligned", active: pd.kind === "distance", on: () => { pd.kind = "distance"; this.openDimPill(); } },
        { label: "H", active: pd.kind === "hdistance", on: () => { pd.kind = "hdistance"; this.openDimPill(); } },
        { label: "V", active: pd.kind === "vdistance", on: () => { pd.kind = "vdistance"; this.openDimPill(); } },
      ] : undefined);
  }
  private commitPendingDim(expr?: string) {
    const pd = this.dimPending; if (!pd) return;
    this.dimPending = null;
    const units = this.host.units();
    const cur = this.measureDim(pd.kind, pd.refs);
    const e = expr ?? (pd.kind === "angle" ? trimNum(cur, 3) : fmtBare(cur, units));
    let value: number;
    try { value = evaluate(e, { ...this.host.ctx(), units, angle: pd.kind === "angle" }); } catch { this.host.toast("That isn't a number I understand", "error"); return; }
    let refs = [...pd.refs];
    const extra: Partial<SkConstraint> = { expr: e, value, label: [pd.at[0], pd.at[1]] };
    if (pd.kind === "hdistance" || pd.kind === "vdistance") {
      // keep sign so that p2 - p1 = +value
      const ea = this.ent(refs[0]);
      const pa = ea?.kind === "line" ? this.pv(ea.p1) : this.refPoint(refs[0]), pb = ea?.kind === "line" ? this.pv(ea.p2) : this.refPoint(refs[1]);
      const k = pd.kind === "hdistance" ? 0 : 1;
      if (pb[k] < pa[k]) { if (ea?.kind === "line") extra.neg = true; else refs = [refs[1], refs[0]]; }
    }
    if (pd.kind === "angle") {
      const ea = this.ent(refs[0])!, eb = this.ent(refs[1])!;
      let d = (lineAngle(this, eb) - lineAngle(this, ea)) * 180 / Math.PI; d = ((d % 360) + 360) % 360;
      if (d > 180) extra.neg = true;
      extra.value = value;
    }
    const ok = this.mutate("Dimension", () => { this.addCon(pd.kind, refs, extra); }, { replace: true });
    this.closePill();
    if (ok) this.toolDone();
  }
  editDimension(c: SkConstraint) {
    const units = this.host.units();
    const at = c.label && (c.label[0] !== 0 || c.label[1] !== 0) && c.type !== "hdistance" ? c.label : this.dimAnchor(c);
    const isAngle = c.type === "angle";
    this.showPill(at, [{ key: "v", label: "", value: c.expr ?? (isAngle ? trimNum(c.value ?? 0, 2) : fmtBare(c.value ?? 0, units)) }], (vals) => {
      const before = { expr: c.expr, value: c.value };
      this.mutate("Edit dimension", () => {
        try { c.value = evaluate(vals.v, { ...this.host.ctx(), units, angle: isAngle }); c.expr = vals.v; }
        catch { c.expr = before.expr; c.value = before.value; this.host.toast("That isn't a number I understand", "error"); }
      }, { not: [c.id] });
      this.closePill();
    }, "edit", undefined, this.dimNext(c));
    // you tapped the dimension to change it: straight to the keypad — with it and what it sizes in view above it
    (this.pill as any)?.openPad?.(0);
    this.revealCon(c);
  }
  /** a line's length, a circle's diameter, an arc's radius — what a dimension on it alone would hold (null: none) */
  private sizeOf(e: SkEntity): { kind: SkConstraintType; v: number } | null {
    if (e.kind === "line") return { kind: "distance", v: d2(this.pv(e.p1), this.pv(e.p2)) };
    if (e.kind === "circle") return { kind: "diameter", v: e.r * 2 };
    if (e.kind === "arc") return { kind: "radius", v: e.r };
    return null;
  }
  /** double click / double tap in Select: straight to the keypad on this thing's dimension — the one on it alone (a
   *  length, Ø, R), or between a line's two ends (a rectangle's width) — or, with none, on its size as drawn (typing it
   *  makes the dimension). Something with no size of its own (an ellipse) opens a dimension that holds it, if any.
   *  False when there's nothing to size (a point, a spline…). */
  private openDimensionOf(id: string): boolean {
    const open = (c: SkConstraint) => { this.selection.clear(); this.selection.add(c.id); this.render(); this.host.changed(); this.editDimension(c); return true; };
    const dims = this.sk.constraints.filter((c) => DIMENSIONAL.includes(c.type));
    const hit = dims.find((c) => c.id === id);
    if (hit) return open(hit);
    const e = this.ent(id); if (!e || isSystem(id) || e.ref) return false;
    const own = dims.find((c) => c.type !== "angle" && c.refs.length === 1 && c.refs[0] === id)
      ?? (e.kind === "line" ? dims.find((c) => c.type !== "angle" && c.refs.length === 2 && c.refs.includes(e.p1) && c.refs.includes(e.p2)) : undefined);
    if (own) return open(own);
    const size = this.sizeOf(e);
    if (size && size.v > 1e-9) {
      this.selection.clear(); this.selection.add(id); this.render(); this.host.changed();
      this.sizeIt(size.kind, id, size.v, this.dimAnchor({ id: "ghost", type: size.kind, refs: [id] }));
      return true;
    }
    if (size) return false;
    const pts = this.entityPoints(e);
    const near = dims.find((c) => c.refs.includes(id)) ?? dims.find((c) => c.refs.length > 1 && c.refs.every((r) => pts.includes(r)));
    return near ? open(near) : false;
  }
  /** a size shown for what's selected was tapped: type it, and it becomes a dimension */
  private sizeIt(kind: SkConstraintType, id: string, now: number, at: V2) {
    const units = this.host.units();
    this.showPill(at, [{ key: "v", label: "", value: fmtBare(now, units) }], (vals) => {
      const s = vals.v?.trim();
      if (s) {
        let value: number | null = null;
        try { value = evaluate(s, { ...this.host.ctx(), units }); } catch { this.host.toast("That isn't a number I understand", "error"); }
        if (value != null && value > 0) this.mutate("Dimension", () => { this.addCon(kind, [id], { expr: s, value }); }, { replace: true });
        else if (value != null) this.host.toast("A size has to be more than zero", "warn");
      }
      this.closePill();
    }, "edit");
    (this.pill as any)?.openPad?.(0);
    this.host.reveal?.([toWorld(this.sk.plane, at[0], at[1])], []);
  }
  /** Next on the keypad: on to the sketch's next dimension (in the order they were added) */
  private dimNext(c: SkConstraint): ((dir: 1 | -1) => void) | undefined {
    if (this.sk.constraints.filter((x) => DIMENSIONAL.includes(x.type)).length < 2) return undefined;
    return (dir) => {
      if (!this.active) return;
      const list = this.sk.constraints.filter((x) => DIMENSIONAL.includes(x.type));
      if (!list.length) return;
      const i = list.findIndex((x) => x.id === c.id);
      const n = list[i < 0 ? 0 : (i + dir + list.length) % list.length];
      this.selection.clear(); this.selection.add(n.id);
      this.render(); this.host.changed();
      this.editDimension(n);
    };
  }
  /** a constraint and what it holds, in view (above the keypad, when it's up) */
  private revealCon(c: SkConstraint) {
    const pl = this.sk.plane;
    const W = (p: V2) => toWorld(pl, p[0], p[1]);
    const around: Vec3[] = [];
    for (const r of c.refs) {
      if (isSystem(r)) continue;
      const e = this.ent(r);
      if (e) { const s = this.entitySegs(e); for (let i = 0; i < s.length; i += 3) around.push(W([s[i], s[i + 1]])); }
      else { const p = this.sk.points.find((q) => q.id === r); if (p) around.push(W([p.x, p.y])); }
    }
    const lab = DIMENSIONAL.includes(c.type) ? (c.label && (c.label[0] !== 0 || c.label[1] !== 0) && c.type !== "hdistance" ? c.label : this.dimAnchor(c)) : this.conAnchors(c)[0];
    this.host.reveal?.(lab ? [W(lab)] : [], around);
  }

  // -------------------------------------------------------------- editing tools
  /** an editing tool has something in progress (Esc steps back, Enter applies) */
  get opBusy() { return !!this.opTarget || this.opPhase !== "select"; }
  private opHoverHit(raw: V2): string | null {
    const t = this.tool;
    if (t === "fillet" || t === "chamfer") {
      const tol = this.tol(10, false);
      const near = this.sk.points.filter((p) => d2([p.x, p.y], raw) < tol && cornerLines(this.sk, p.id)).sort((a, b) => d2([a.x, a.y], raw) - d2([b.x, b.y], raw));
      if (near[0]) return near[0].id;
      const hit = this.hitTest(raw, false); return hit ? this.cornerFrom(hit, raw) : null;
    }
    if (t === "offset" || ((t === "mirror" || t === "pattern") && this.opPhase === "select")) return this.hitTest(raw, false, false, true);
    if (t === "mirror" && this.opPhase === "line") { const hit = this.hitTest(raw, false, true, true); return hit && this.ent(hit)?.kind === "line" && !this.selection.has(hit) ? hit : null; }
    return this.hitTest(raw, false);
  }
  /** a tapped point or line → the corner point to round (tapping a line picks its nearer cornered end) */
  private cornerFrom(hit: string, raw: V2): string | null {
    if (this.sk.points.some((p) => p.id === hit)) return cornerLines(this.sk, hit) ? hit : null;
    const e = this.ent(hit);
    if (e?.kind !== "line" || isSystem(e.id)) return null;
    const ends = [e.p1, e.p2].filter((p) => cornerLines(this.sk, p)).sort((a, b) => d2(this.pv(a), raw) - d2(this.pv(b), raw));
    return ends[0] ?? null;
  }
  /** connected shape an entity belongs to (whole outline), or just the entity */
  private shapeOf(id: string): string[] {
    const e = this.ent(id); if (!e) return [];
    if (e.kind === "line" || e.kind === "arc") { try { return chainFrom(this.sk, id).items.map((x) => x.id); } catch { return [id]; } }
    return [id];
  }
  private opTap(raw: V2, touch: boolean, ev: PointerEvent) {
    const t = this.tool;
    this.opError = "";
    if (t === "project") { this.projectAt(ev.clientX, ev.clientY, touch); return; }
    if (t === "fillet" || t === "chamfer") {
      const hit = this.hitTest(raw, touch);
      // several points can sit under the finger (e.g. a corner on the origin): take the nearest real corner
      const tol = this.tol(10, touch);
      const near = this.sk.points.filter((p) => d2([p.x, p.y], raw) < tol && cornerLines(this.sk, p.id)).sort((a, b) => d2([a.x, a.y], raw) - d2([b.x, b.y], raw));
      const corner = near[0]?.id ?? (hit ? this.cornerFrom(hit, raw) : null);
      if (!corner) { if (this.opTarget) this.opBack(); else this.host.toast("Tap a corner where two lines meet", "info"); return; }
      this.opTarget = corner;
      if (t === "fillet" && !this.opVals.r) this.opVals.r = fmtBare(this.defaultFilletR(corner), this.host.units());
      if (t === "chamfer" && !this.opVals.c) this.opVals.c = fmtBare(this.defaultFilletR(corner), this.host.units());
      this.openOpPill(true);
    } else if (t === "offset") {
      const hit = this.hitTest(raw, touch, false, true);
      const e = hit ? this.ent(hit) : null;
      if (!e || e.kind === "point" || isSystem(e.id)) { if (this.opTarget) this.opBack(); else this.host.toast("Tap a line, arc, circle or spline", "info"); return; }
      this.opTarget = e.id;
      this.opHighlight = new Set(this.shapeOf(e.id));
      if (!this.opVals.d) this.opVals.d = fmtBare(this.host.units() === "in" ? 25.4 / 16 : 2, this.host.units());
      this.openOpPill(true);
    } else if ((t === "mirror" || t === "pattern") && this.opPhase === "select") {
      const hit = this.hitTest(raw, touch, false, true);
      if (!hit || isSystem(hit)) return;
      const ids = this.shapeOf(hit);
      const all = ids.every((id) => this.selection.has(id));
      for (const id of ids) all ? this.selection.delete(id) : this.selection.add(id);
    } else if (t === "mirror" && this.opPhase === "line") {
      const hit = this.hitTest(raw, touch, true, true);
      const e = hit ? this.ent(hit) : null;
      if (!e || e.kind !== "line" || this.selection.has(e.id)) { this.host.toast("Tap a straight line or one of the axes", "info"); return; }
      const ids = [...this.selection];
      if (this.mutate("Mirror", () => { applyMirror(this.sk, ids, e.id); })) { this.selection.clear(); this.opPhase = "select"; this.toolDone(); return; }
    } else if (t === "pattern" && this.opPhase === "params" && this.patKind === "circular") {
      this.patCenter = this.snap(raw, touch).p;
      this.renderOpPreview();
    }
    this.render(); this.host.changed();
  }
  private defaultFilletR(corner: string): number {
    const cl = cornerLines(this.sk, corner)!;
    const len = (l: SkEntity & { kind: "line" }) => d2(this.pv(l.p1), this.pv(l.p2));
    const raw = Math.min(len(cl.l1), len(cl.l2)) * 0.2;
    const nice = [0.5, 1, 2, 3, 5, 8, 10, 15, 20, 25, 50];
    let r = nice[0]; for (const n of nice) if (n <= raw) r = n;
    try { planFillet(this.sk, corner, r); } catch { r = raw; }
    return r;
  }
  private openOpPill(focus: boolean) {
    const t = this.tool, v = this.opVals;
    let fields: { key: string; label: string; value: string }[] = [];
    let toggles: { label: string; active: boolean; on: () => void }[] | undefined;
    if (t === "fillet") fields = [{ key: "r", label: "R", value: v.r ?? "" }];
    else if (t === "chamfer") fields = [{ key: "c", label: "D", value: v.c ?? "" }];
    else if (t === "offset") {
      fields = [{ key: "d", label: "Offset", value: v.d ?? "" }];
      toggles = [{ label: "⇄ Flip side", active: this.offFlip, on: () => { this.offFlip = !this.offFlip; this.captureOpVals(); this.openOpPill(false); this.renderOpPreview(); this.host.changed(); } }];
    } else if (t === "pattern") {
      const u = this.host.units();
      if (!v.n) v.n = "3";
      if (!v.sp) v.sp = fmtBare(u === "in" ? 25.4 : 20, u);
      if (!v.ang) v.ang = "0";
      if (!v.tot) v.tot = "360";
      fields = this.patKind === "linear"
        ? [{ key: "n", label: "Count", value: v.n }, { key: "sp", label: "Spacing", value: v.sp }, { key: "ang", label: "∠", value: v.ang }]
        : [{ key: "n", label: "Count", value: v.n }, { key: "tot", label: "Angle", value: v.tot }];
      const kind = (k: "linear" | "circular") => () => { this.captureOpVals(); this.patKind = k; this.openOpPill(false); this.renderOpPreview(); this.host.changed(); };
      toggles = [{ label: "Row", active: this.patKind === "linear", on: kind("linear") }, { label: "Circle", active: this.patKind === "circular", on: kind("circular") }];
    }
    if (!fields.length) return;
    this.showPill(null, fields, () => this.opEnter(), focus, toggles);
    // every field counts as typed (the defaults are real values)
    for (const p of this.pillInputs) (p.input as any).dirty = true;
    this.renderOpPreview();
    this.host.changed();
  }
  private captureOpVals() { for (const p of this.pillInputs) this.opVals[p.key] = p.input.value.trim(); }
  private evalVal(v: string | undefined, angle = false, unitless = false): number {
    if (v == null || v === "") throw new Error("Type a value first");
    try { return evaluate(v, { ...this.host.ctx(), units: unitless ? "mm" : this.host.units(), angle }); }
    catch { throw new Error("That isn't a number I understand"); }
  }
  /** apply the op to `sk` (the real sketch or a preview clone) */
  private runOp(sk: SketchFeature) {
    const t = this.tool, v = this.opVals;
    if (t === "fillet" && this.opTarget) applyFillet(sk, this.opTarget, this.evalVal(v.r), v.r);
    else if (t === "chamfer" && this.opTarget) applyChamfer(sk, this.opTarget, this.evalVal(v.c), v.c);
    else if (t === "offset" && this.opTarget) applyOffset(sk, this.opTarget, this.evalVal(v.d), this.offFlip);
    else if (t === "pattern") {
      const n = this.evalVal(v.n, false, true);
      applyPattern(sk, [...this.selection], this.patKind === "linear"
        ? { kind: "linear", count: n, spacing: this.evalVal(v.sp), angle: this.evalVal(v.ang, true), total: 0, center: [0, 0] }
        : { kind: "circular", count: n, spacing: 0, angle: 0, total: this.evalVal(v.tot, true), center: this.patCenter });
    }
  }
  /**
   * Rounding a corner: a ball on the rounding, as on the model's fillets — drag it in along the corner's middle line
   * for a bigger round, out for a smaller one; the size box follows.
   */
  private filletBall: { el: HTMLElement; lbl: { set(p: Vec3): void; remove(): void; offset(o: [number, number]): void }; geo: { P: V2; bis: V2; k: number; max: number } | null; drag: number | null; from: { d: number; r: number } | null } | null = null;
  private placeFilletBall() {
    let geo: { P: V2; bis: V2; k: number; max: number } | null = null, r = 0;
    if (this.tool === "fillet" && this.opTarget && !this.opError) {
      try {
        const cl = cornerLines(this.sk, this.opTarget);
        r = this.evalVal(this.opVals.r);
        if (cl && r > 0) {
          const P = this.pv(cl.k1);
          const o1 = this.pv(cl.l1.p1 === cl.k1 ? cl.l1.p2 : cl.l1.p1), o2 = this.pv(cl.l2.p1 === cl.k2 ? cl.l2.p2 : cl.l2.p1);
          const L1 = d2(P, o1), L2 = d2(P, o2);
          const u1: V2 = [(o1[0] - P[0]) / L1, (o1[1] - P[1]) / L1], u2: V2 = [(o2[0] - P[0]) / L2, (o2[1] - P[1]) / L2];
          const th = Math.acos(Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1])));
          const bl = Math.hypot(u1[0] + u2[0], u1[1] + u2[1]);
          if (th > 0.02 && th < Math.PI - 0.02 && bl > 1e-6) geo = { P, bis: [(u1[0] + u2[0]) / bl, (u1[1] + u2[1]) / bl], k: 1 / Math.sin(th / 2) - 1, max: Math.min(L1, L2) * Math.tan(th / 2) };
        }
      } catch { geo = null; }
    }
    if (!geo) { this.filletBall?.lbl.remove(); this.filletBall = null; return; }
    if (!this.filletBall) {
      // (it stands just off the rounding, on a short stem towards the corner, so the rounding itself shows)
      const el = h("div", { class: "sk-ball", role: "slider", "aria-label": "Drag to change the radius" });
      el.innerHTML = `<svg viewBox="-13 -13 26 26" width="26" height="26" aria-hidden="true"><path class="stem" d="M-11,0H-${SK_STEM}"/><circle r="11.5"/><path class="glyph" d="M-6.5,0H6.5M3,-3.6L6.8,0L3,3.6M-3,-3.6L-6.8,0L-3,3.6"/></svg>`;
      const fb = { el, lbl: this.host.vp.addLabel(el, [0, 0, 0]), geo, drag: null as number | null, from: null as { d: number; r: number } | null };
      const along = (e: PointerEvent) => { const raw = this.local(e), g = fb.geo; return raw && g ? (raw[0] - g.P[0]) * g.bis[0] + (raw[1] - g.P[1]) * g.bis[1] : null; };
      el.addEventListener("pointerdown", (e) => {
        e.stopPropagation(); e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch { /* */ }
        const d = along(e); let r = 0; try { r = this.evalVal(this.opVals.r); } catch { /* */ }
        fb.drag = e.pointerId; fb.from = d == null ? null : { d, r }; el.classList.add("on");
      });
      el.addEventListener("pointermove", (e) => {
        if (fb.drag !== e.pointerId || !fb.geo || !fb.from) return;
        e.preventDefault();
        const dist = along(e); if (dist == null) return;
        const g = fb.geo, units = this.host.units(), q = units === "in" ? 25.4 / 200 : 0.05;
        // (as far in or out as the finger has gone along the corner's middle line, from where it took hold)
        const rr = Math.max(q, Math.min(g.max * 0.999, Math.round((fb.from.r + (dist - fb.from.d) / g.k) / q) * q));
        const inp = this.pillInputs.find((x) => x.key === "r")?.input;
        const txt = fmtBare(rr, units);
        if (inp && inp.value !== txt) { inp.value = txt; (inp as any).dirty = true; this.previewTyped(); }
      });
      const up = (e: PointerEvent) => { if (fb.drag !== e.pointerId) return; fb.drag = null; el.classList.remove("on"); };
      el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
      this.filletBall = fb;
    }
    this.filletBall.geo = geo;
    const m: V2 = [geo.P[0] + geo.bis[0] * geo.k * r, geo.P[1] + geo.bis[1] * geo.k * r];
    this.filletBall.lbl.set(toWorld(this.sk.plane, m[0], m[1]));
    // its arrows point the way it drags, as the corner's middle line runs on screen; it stands a stem's length in
    const a = this.host.vp.worldToScreen(toWorld(this.sk.plane, geo.P[0], geo.P[1])), b = this.host.vp.worldToScreen(toWorld(this.sk.plane, geo.P[0] + geo.bis[0], geo.P[1] + geo.bis[1]));
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    (this.filletBall.el.firstElementChild as SVGElement).style.transform = `rotate(${ang.toFixed(3)}rad)`;
    this.filletBall.lbl.offset([Math.cos(ang) * SK_STEM, Math.sin(ang) * SK_STEM]);
  }
  private renderOpPreview() {
    try { this.renderOpPreview0(); } finally { this.placeFilletBall(); }
  }

  private renderOpPreview0() {
    this.previewGroup.clear();
    if (!this.opBusy || this.tool === "mirror") { this.host.vp.requestRender(); return; }
    const before = new Set(this.sk.entities.map((e) => e.id));
    const clone: SketchFeature = JSON.parse(JSON.stringify(this.sk));
    try { this.runOp(clone); this.opError = ""; }
    catch (e: any) { this.opError = e?.message ?? "Can't do that"; this.host.changed(); this.host.vp.requestRender(); return; }
    const segs: number[] = [];
    for (const e of clone.entities) if (!before.has(e.id) && e.kind !== "point") segs.push(...segsOf(clone, e));
    if (segs.length) this.previewGroup.add(this.segObj(segs, COL.pending, 2.4));
    if (this.tool === "pattern" && this.patKind === "circular") {
      const c = this.patCenter, r = 7 * this.host.vp.pixelSize(), ring: number[] = [];
      ring.push(c[0] - r * 1.6, c[1], 0, c[0] + r * 1.6, c[1], 0, c[0], c[1] - r * 1.6, 0, c[0], c[1] + r * 1.6, 0);
      this.previewGroup.add(this.segObj(ring, COL.sel, 2));
    }
    this.host.changed();
    this.host.vp.requestRender();
  }
  /** jump straight from a selection into mirror / pattern */
  startOp(t: "mirror" | "pattern") { this.setTool(t); if (this.selection.size) this.opEnter(); }
  /** Enter / ✓ */
  opEnter() {
    const t = this.tool;
    if ((t === "mirror" || t === "pattern") && this.opPhase === "select") {
      if (!this.selection.size) { this.host.toast("Tap the shapes first", "info"); return; }
      if (t === "mirror") { this.opPhase = "line"; this.render(); this.host.changed(); return; }
      this.opPhase = "params"; this.openOpPill(true); return;
    }
    if (t === "mirror") return; // waiting for the mirror line tap
    this.captureOpVals();
    const label = t === "fillet" ? "Fillet" : t === "chamfer" ? "Chamfer" : t === "offset" ? "Offset" : "Pattern";
    if (this.mutate(label, () => { this.runOp(this.sk); this.cleanupPoints(); })) {
      this.opTarget = null; this.opHighlight.clear(); this.opError = "";
      if (t === "pattern") { this.selection.clear(); this.opPhase = "select"; }
      this.closePill(); this.previewGroup.clear();
      this.render(); this.host.changed();
      this.toolDone();
    }
  }
  /** Esc: step back one level */
  opBack() {
    if (this.tool === "pattern" && this.opPhase === "params") { this.opPhase = "select"; }
    else if (this.tool === "mirror" && this.opPhase === "line") { this.opPhase = "select"; }
    else { this.opTarget = null; this.opHighlight.clear(); }
    this.opError = "";
    this.closePill(); this.previewGroup.clear();
    this.render(); this.host.changed();
  }
  private async projectAt(x: number, y: number, touch: boolean) {
    if (this.projecting) return;
    this.projecting = true;
    try {
      const res = await this.host.project(x, y, touch);
      if (!res) return;
      const { prims, src } = res;
      if (!prims.length) { this.host.toast("Nothing to project there — that edge points straight at the sketch", "info"); return; }
      this.mutate("Project", () => {
        const r = addProjected(this.sk, prims, this.construction);
        // stay linked to the model: when it changes, this geometry (and whatever is tied to it) follows
        if (src) {
          const id = uid("lk");
          (this.sk.links ??= []).push({ id, src, sig: primSig(prims), slots: r.slots });
          for (const eid of r.made) { const e = this.ent(eid); if (e) (e as any).link = id; }
        }
      }) && this.toolDone();
    } finally { this.projecting = false; }
  }
  /** what the sketch bar shows for the editing tools */
  opContext(): { hint: string; actions: OpAction[] } | null {
    const t = this.tool;
    if (t === "photo") {
      const c = this.photo.context();
      if (this.sk.underlay && this.photo.mode === "adjust" && !this.photo.busy && !this.photo.broken) c.actions.push({ label: "Done", icon: "check", primary: !!this.sk.underlay.calibrated, run: () => this.setTool(this.autoSelect ? "select" : "line") });
      return c;
    }
    const err = this.opError ? ` — ${this.opError}` : "";
    const apply: OpAction = { label: "Apply", icon: "check", primary: true, run: () => this.opEnter(), disabled: !!this.opError };
    const back: OpAction = { label: "Cancel", icon: "close", run: () => this.opBack() };
    if (t === "fillet") return this.opTarget ? { hint: "Enter the radius, then ✓" + err, actions: [apply, back] } : { hint: "Tap a corner where two lines meet", actions: [] };
    if (t === "chamfer") return this.opTarget ? { hint: "Enter how far back to cut each line, then ✓" + err, actions: [apply, back] } : { hint: "Tap a corner where two lines meet to cut it off at an angle", actions: [] };
    if (t === "extend") return { hint: "Tap near the end of a line to stretch it to the next thing it meets", actions: [] };
    if (t === "break") return { hint: "Tap a line or arc where it should split in two", actions: [] };
    if (isConTool(t)) {
      const n = this.selection.size, type = t.slice(4) as SkConstraintType;
      return { hint: (CON_TAP[type] ?? "") + (n ? ` · ${n} picked` : ""), actions: n ? [{ label: "Clear", icon: "close", run: () => { this.selection.clear(); this.render(); this.host.changed(); } }] : [] };
    }
    if (t === "offset") return this.opTarget
      ? { hint: "Enter the distance, then ✓ — the whole connected outline is offset" + err, actions: [apply, { label: "Flip side", icon: "flip", on: this.offFlip, run: () => { this.offFlip = !this.offFlip; this.captureOpVals(); this.openOpPill(false); } }, back] }
      : { hint: "Tap a line, arc, circle or spline to offset it", actions: [] };
    if (t === "mirror" || t === "pattern") {
      const n = this.selection.size;
      if (this.opPhase === "select") return {
        hint: n ? `${n} piece${n === 1 ? "" : "s"} selected — tap more, or carry on` : `Tap the shapes to ${t === "mirror" ? "mirror" : "repeat"} (taps pick whole outlines)`,
        actions: n ? [{ label: t === "mirror" ? "Next: pick the mirror line" : "Next: count & spacing", icon: "check", primary: true, run: () => this.opEnter() }, { label: "Clear", icon: "close", run: () => { this.selection.clear(); this.render(); this.host.changed(); } }] : [],
      };
      if (this.opPhase === "line") return { hint: "Now tap the line or axis to mirror across", actions: [{ label: "Back", icon: "back", run: () => this.opBack() }] };
      return { hint: (this.patKind === "circular" ? "Tap to move the centre · " : "") + "set the count, then ✓" + err, actions: [apply, { label: "Back", icon: "back", run: () => this.opBack() }] };
    }
    if (t === "spline") {
      const n = this.pts.length;
      if (!n) return { hint: "Tap points along the curve — it bends smoothly through each one", actions: [] };
      return {
        hint: n < 2 ? "Keep tapping points along the curve" : "Tap the first point to close it · tap the last point again (or End curve) to stop",
        actions: [
          // ("End curve", not "Finish": Finish up top ends the whole sketch)
          ...(n >= 2 ? [{ label: "End curve", icon: "check", primary: true, run: () => { this.finishChain(); this.render(); this.host.changed(); } }] : []),
          ...(n >= 3 ? [{ label: "Close loop", icon: "spline", run: () => this.commitSpline(true) }] : []),
          { label: "Undo point", icon: "undo", run: () => this.undoSplinePoint() },
          { label: "Cancel", icon: "close", run: () => { this.resetTool(); this.render(); this.host.changed(); } },
        ],
      };
    }
    if (t === "project") return { hint: this.construction ? "Tap model edges, faces or construction geometry — they come in as construction lines" : "Tap model edges, a face for its whole outline, or a construction plane, axis or point", actions: [] };
    return null;
  }

  // -------------------------------------------------------------- constraint tools
  /** a constraint tool: add it if what's picked fits; true when it did */
  private conTry(): boolean {
    if (!isConTool(this.tool)) return false;
    const type = this.tool.slice(4) as SkConstraintType;
    const ids = [...this.selection];
    // Fix on a line: both its ends pinned where they are
    if (type === "fix" && ids.length === 1 && this.ent(ids[0])?.kind === "line" && !isSystem(ids[0])) {
      const l = this.ent(ids[0]) as SkEntity & { kind: "line" };
      const pts = [l.p1, l.p2].filter((p) => !this.pt(p).fixed && !this.sk.constraints.some((c) => c.type === "fix" && c.refs[0] === p));
      this.selection.clear();
      if (pts.length && this.mutate("Lock", () => { for (const p of pts) { const q = this.pt(p); this.addCon("fix", [p], { at: [q.x, q.y] }); } }, { explicit: true, replace: true })) this.toolDone();
      else { this.render(); this.host.changed(); }
      return true;
    }
    const m = this.applicableConstraints().find((c) => c.type === type);
    if (!m) return false;
    const n = this.sk.constraints.length;
    this.applyConstraint(m.type, m.refs);
    if (this.sk.constraints.length !== n || type === "coincident") this.toolDone();
    return true;
  }
  /** a tap with a constraint tool: pick it, and add the constraint once what's picked fits */
  private conTap(raw: V2, touch: boolean) {
    const type = this.tool.slice(4) as SkConstraintType;
    const hit = this.hitTest(raw, touch, true);
    if (!hit || this.sk.constraints.some((c) => c.id === hit) || hit === "oX" || hit === "oY") return;
    if (this.selection.has(hit)) this.selection.delete(hit); else this.selection.add(hit);
    if (this.conTry()) return;
    // more picked than it takes, and still no fit: start again from this tap
    const most = type === "symmetric" ? 3 : type === "fix" ? 1 : 2;
    if (this.selection.size >= most) {
      this.selection = new Set([hit]);
      if (this.conTry()) return;
      this.host.toast(CON_TAP[type] ?? "That doesn't fit this constraint", "info");
    }
    this.render(); this.host.changed();
  }

  // -------------------------------------------------------------- extend / break
  /** where the line through a → b (as a fraction of a → b) crosses other geometry */
  private crossingsAlong(a: V2, b: V2, skip: string): { t: number; by: string }[] {
    const out: { t: number; by: string }[] = [];
    for (const o of this.sk.entities) {
      if (o.id === skip || o.kind === "point" || (isSystem(o.id) && o.id !== AX_X && o.id !== AX_Y)) continue;
      if (o.id === AX_X || o.id === AX_Y) {
        // the axes go on for ever
        const k = o.id === AX_X ? 1 : 0, den = b[k] - a[k];
        if (Math.abs(den) > 1e-12) out.push({ t: -a[k] / den, by: o.id });
        continue;
      }
      if (o.kind === "line" || o.kind === "circle" || o.kind === "arc") { for (const t of intersectLineWith(this, a, b, o)) out.push({ t, by: o.id }); continue; }
      // curves drawn as spans (splines, ellipses): crossings with their fine polyline
      const sg = segsOf(this.sk, o);
      for (let i = 0; i < sg.length; i += 6) {
        const c: V2 = [sg[i], sg[i + 1]], dd: V2 = [sg[i + 3], sg[i + 4]];
        const r = [b[0] - a[0], b[1] - a[1]], q = [dd[0] - c[0], dd[1] - c[1]];
        const den = r[0] * q[1] - r[1] * q[0]; if (Math.abs(den) < 1e-12) continue;
        const t = ((c[0] - a[0]) * q[1] - (c[1] - a[1]) * q[0]) / den, u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
        if (u >= -1e-9 && u <= 1 + 1e-9) out.push({ t, by: o.id });
      }
    }
    return out;
  }
  /** Extend: the end of the line nearest the tap runs on to the next thing it meets, and stays on it */
  private extendAt(raw: V2, touch: boolean) {
    const hit = this.hitTest(raw, touch, false, true);
    const e = hit ? this.ent(hit) : undefined;
    if (!e || e.kind !== "line" || isSystem(e.id)) { this.host.toast("Tap near the end of a line to stretch it to the next thing it meets", "info"); return; }
    if (e.ref || (e as any).link) { this.host.toast("Projected edges follow the model, so they can't be stretched — unlink it first", "info"); return; }
    const a = this.pv(e.p1), b = this.pv(e.p2);
    const atEnd = distToSeg(raw, a, b).t >= 0.5;
    const xs = this.crossingsAlong(a, b, e.id).filter((x) => (atEnd ? x.t > 1 + 1e-6 : x.t < -1e-6)).sort((x, y) => (atEnd ? x.t - y.t : y.t - x.t));
    if (!xs.length) { this.host.toast("Nothing to run into that way — the line would go on for ever", "info"); return; }
    const { t, by } = xs[0];
    const to: V2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const pid = atEnd ? e.p2 : e.p1;
    // an end that other things use (another line, a constraint) gets a point of its own; else it just moves
    const shared = this.sk.entities.some((o) => o.id !== e.id && this.entityPoints(o).includes(pid)) || this.sk.constraints.some((c) => c.refs.includes(pid));
    if (this.mutate("Extend", () => {
      let use = pid;
      if (shared) { use = this.addPoint(to); if (atEnd) e.p2 = use; else e.p1 = use; }
      else { const p = this.pt(pid); p.x = to[0]; p.y = to[1]; }
      this.addCon("onEntity", [use, by]);
    })) this.toolDone();
  }
  /** Break: a line or arc split in two where it's tapped (at a crossing, if one is close), the halves held in line */
  private breakAt(raw: V2, touch: boolean) {
    const hit = this.hitTest(raw, touch, false, true);
    const e = hit ? this.ent(hit) : undefined;
    if (!e || isSystem(e.id) || e.ref || (e as any).link) { this.host.toast("Tap a line or arc where it should split in two", "info"); return; }
    if (e.kind !== "line" && e.kind !== "arc") { this.host.toast(e.kind === "circle" ? "A circle has no ends to split between — use Trim to cut a piece out of it" : "Break works on lines and arcs", "info"); return; }
    const s = this.snap(raw, touch, new Set([...this.entityPoints(e)]));
    const at = (s.kind === "int" || s.kind === "mid" || s.kind === "quad" || s.kind === "on") && (s.entity === e.id || s.entity2 === e.id) ? s.p : raw;
    // the halves' length and middle no longer mean what they did: those constraints go
    const drop = (c: SkConstraint) => c.refs.includes(e.id) && ((c.type === "distance" && c.refs.length === 1) || c.type === "midpoint" || c.type === "equal" || c.type === "symmetric");
    if (e.kind === "line") {
      const a = this.pv(e.p1), b = this.pv(e.p2), { t } = distToSeg(at, a, b);
      if (t < 1e-3 || t > 1 - 1e-3) { this.host.toast("Tap away from the ends — that's where it already ends", "info"); return; }
      const m: V2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      if (this.mutate("Break", () => {
        this.sk.constraints = this.sk.constraints.filter((c) => !drop(c));
        const mid = this.addPoint(m, d2(s.p, m) < 1e-9 ? s : undefined), end = e.p2;
        e.p2 = mid;
        const l2 = this.addEnt({ kind: "line", p1: mid, p2: end, construction: e.construction } as any);
        // the two halves stay one straight line (level or upright with it, if the line was)
        this.addCon("collinear", [e.id, l2]);
      })) this.toolDone();
      return;
    }
    const c = this.pv(e.c), ang = Math.atan2(at[1] - c[1], at[0] - c[0]);
    const a0 = Math.atan2(this.pt(e.s).y - c[1], this.pt(e.s).x - c[0]), a1 = Math.atan2(this.pt(e.e).y - c[1], this.pt(e.e).x - c[0]);
    if (!angleInArc(ang, a0, a1) || Math.abs(normAngle(ang - a0)) < 1e-3 || Math.abs(normAngle(a1 - ang)) < 1e-3) { this.host.toast("Tap away from the ends — that's where it already ends", "info"); return; }
    const m: V2 = [c[0] + e.r * Math.cos(ang), c[1] + e.r * Math.sin(ang)];
    if (this.mutate("Break", () => {
      this.sk.constraints = this.sk.constraints.filter((x) => !drop(x));
      const mid = this.addPoint(m), end = e.e;
      e.e = mid;
      const a2 = this.addEnt({ kind: "arc", c: e.c, s: mid, e: end, r: e.r, construction: e.construction } as any);
      this.addCon("equal", [e.id, a2]);
    })) this.toolDone();
  }

  // -------------------------------------------------------------- trim / delete
  private trimAt(raw: V2, touch: boolean) {
    // (lines and curves only: a tap beside a corner, a centre or the origin used to find that point instead, and
    // nothing happened)
    const hit = this.hitTest(raw, touch, false, true);
    const e = hit ? this.ent(hit) : undefined;
    if (!e || isSystem(e.id)) return;
    if ((e as any).link) { this.host.toast("Projected edges follow the model, so they can't be trimmed — unlink it first", "info"); return; }
    if (e.kind === "spline") { this.trimSpline(e, raw); return; }
    // an ellipse has no pieces yet: the whole of it goes
    if (e.kind !== "line" && e.kind !== "arc" && e.kind !== "circle") { this.selection = new Set([e.id]); this.deleteSelection(); return; }
    // the stretch tapped goes, back to what crosses it on either side; what's left keeps its constraints and each new
    // end stays on what cut it (if that fits — else as cut, without)
    const id = e.id;
    let all = false;
    if (this.mutateSoft("Trim", () => { all = applyTrim(this.sk, id, raw, this.soft) === "all"; this.cleanupPoints(); })) {
      if (all && e.kind === "circle" && this.sk.entities.length) this.host.toast("Nothing crosses that circle twice, so trimming removed all of it (undo brings it back)", "info");
      this.toolDone();
    }
  }
  /**
   * Trim a spline: cut out the stretch you tapped, between the nearest curves crossing it on either side (or its
   * ends). What's left stays exactly the same curve — each piece keeps the original's points and just records which
   * stretch of it to use, with an end point sitting right on each cut.
   */
  private trimSpline(e: SkEntity & { kind: "spline" }, raw: V2) {
    const pts = e.pts.map((id) => this.pv(id));
    const loop = !!e.closed && pts.length >= 3;
    const full = spanBeziers(pts, loop, e.cp);
    const crossings = splineCrossings(this.sk, e.id);
    const cuts = crossings.map((c) => c.t);
    const whole = loop && !e.range; // an untrimmed loop: no ends of its own
    if (!cuts.length || (whole && cuts.length < 2)) {
      if (whole && cuts.length === 1) { this.host.toast("A closed spline needs two crossings to trim between — this one is crossed once", "info"); return; }
      this.selection = new Set([e.id]); this.deleteSelection();
      this.host.toast("Nothing crosses this spline, so trimming removed all of it (undo brings it back)", "info");
      return;
    }
    // work along the stretch in use, measured from its start (so a stretch running round past a loop's start is easy)
    const r0 = e.range ? e.range[0] : 0;
    const len = e.range ? (e.range[1] > e.range[0] ? e.range[1] - e.range[0] : e.range[1] + 1 - e.range[0]) : 1;
    const along = (t: number) => ((t - r0) % 1 + 1) % 1;               // 0…len
    const back = (u: number) => { const t = r0 + u; return t > 1 + 1e-12 ? t - 1 : t; };
    const tap = along(nearestInRange(full, raw, e.range).t);
    const us = cuts.map(along).filter((u) => u > 1e-6 && u < len - 1e-6).sort((x, y) => x - y);
    const lo = us.filter((u) => u < tap), hi = us.filter((u) => u > tap);
    const keep: [number, number][] = [];
    if (whole) {
      // a loop: keep the far side, from the crossing after the tap, round to the one before it
      const a = hi.length ? hi[0] : us[0], b = lo.length ? lo[lo.length - 1] : us[us.length - 1];
      keep.push([back(a), back(b)]);
    } else {
      const a = lo.length ? lo[lo.length - 1] : 0, b = hi.length ? hi[0] : len;
      if (a > 1e-6) keep.push([back(0), back(a)]);
      if (b < len - 1e-6) keep.push([back(b), back(len)]);
    }
    if (!keep.length) { this.selection = new Set([e.id]); this.deleteSelection(); return; }
    const oldEnds = e.ends ?? (loop ? null : [e.pts[0], e.pts[e.pts.length - 1]]);
    const oldBy: [string | null, string | null] = e.cutBy ?? [null, null];
    // the curve that crosses at a cut (so the end can stay on it when things move)
    const byAt = (t: number) => crossings.find((c) => Math.abs(c.t - t) < 1e-7)?.by ?? null;
    const startT = e.range ? e.range[0] : 0, endT = e.range ? e.range[1] : 1;
    this.mutate("Trim", () => {
      this.sk.constraints = this.sk.constraints.filter((c) => !c.refs.includes(e.id));
      this.sk.entities = this.sk.entities.filter((x) => x.id !== e.id);
      for (const [a, b] of keep) {
        // an end that's still the original end keeps its point (and anything joined to it); a cut gets a new one
        const endPt = (t: number, which: 0 | 1): string => {
          if (oldEnds && Math.abs(t - (which ? endT : startT)) < 1e-9) return oldEnds[which];
          const at = splineAt(full, t);
          const id = this.addPoint(at);
          const p = this.sk.points.find((q) => q.id === id); if (p) p.fixed = true; // it follows the curve
          return id;
        };
        const fullOpen = !loop && a < 1e-9 && b > 1 - 1e-9;
        const by = (t: number, which: 0 | 1) => (Math.abs(t - (which ? endT : startT)) < 1e-9 && e.range ? oldBy[which] : byAt(t));
        this.addEnt({ kind: "spline", pts: [...e.pts], closed: e.closed, cp: e.cp, construction: e.construction,
          ...(fullOpen ? {} : { range: [a, b] as [number, number], ends: [endPt(a, 0), endPt(b, 1)] as [string, string], cutBy: [by(a, 0), by(b, 1)] as [string | null, string | null] }) } as any);
      }
      this.cleanupPoints();
    });
  }
  deleteSelection() {
    if (!this.selection.size) return;
    const sel = new Set(this.selection);
    this.mutate("Delete", () => {
      const ents = this.sk.entities.filter((e) => sel.has(e.id) && !isSystem(e.id)).map((e) => e.id);
      const pts = this.sk.points.filter((p) => sel.has(p.id) && !isSystem(p.id)).map((p) => p.id);
      // entities using deleted points go too
      for (const e of this.sk.entities) if (this.entityPoints(e).some((p) => pts.includes(p)) && !isSystem(e.id)) ents.push(e.id);
      const gone = new Set([...ents, ...pts, ...sel]);
      this.sk.entities = this.sk.entities.filter((e) => !gone.has(e.id));
      this.sk.constraints = this.sk.constraints.filter((c) => !gone.has(c.id) && !c.refs.some((r) => gone.has(r)));
      this.cleanupPoints();
    });
    this.selection.clear();
    this.host.changed();
  }
  /** linked projections the selection belongs to */
  selectedLinks(): ProjLink[] {
    const ids = new Set([...this.selection].map((id) => (this.ent(id) as any)?.link).filter(Boolean));
    return (this.sk.links ?? []).filter((l) => ids.has(l.id));
  }
  /** stop selected projections following the model (they stay where they are, still fixed) */
  unlinkSelection() {
    const ls = this.selectedLinks(); if (!ls.length) return;
    this.mutate(ls.length === 1 ? "Unlink projection" : "Unlink projections", () => {
      const gone = new Set(ls.map((l) => l.id));
      this.sk.links = (this.sk.links ?? []).filter((l) => !gone.has(l.id));
      for (const e of this.sk.entities) if (gone.has((e as any).link)) delete (e as any).link;
      if (!this.sk.links.length) delete this.sk.links;
    });
    this.host.toast("Unlinked — that geometry stays put now, whatever happens to the model");
  }
  private brokenEnts(): Set<string> {
    const out = new Set<string>();
    for (const l of this.sk.links ?? []) if (l.broken) for (const sl of l.slots) for (const id of sl.ents) if (id) out.add(id);
    return out;
  }
  private cleanupPoints() {
    pruneLinks(this.sk);
    const used = new Set<string>();
    for (const e of this.sk.entities) for (const p of this.entityPoints(e)) used.add(p);
    for (const c of this.sk.constraints) for (const r of c.refs) used.add(r);
    this.sk.points = this.sk.points.filter((p) => used.has(p.id) || isSystem(p.id));
    this.sk.constraints = this.sk.constraints.filter((c) => c.refs.every((r) => this.sk.points.some((p) => p.id === r) || this.sk.entities.some((e) => e.id === r)));
  }
  entityPoints(e: SkEntity): string[] {
    if (e.kind === "spline") return [...e.pts, ...(e.ends ?? [])];
    if (e.kind === "line") return [e.p1, e.p2];
    if (e.kind === "circle") return [e.c];
    if (e.kind === "arc") return [e.c, e.s, e.e];
    if (e.kind === "ellipse") return [e.c, e.a, e.b, ...(e.s && e.e ? [e.s, e.e] : [])];
    return [e.p];
  }
  toggleConstruction() {
    const ents = [...this.selection].map((id) => this.ent(id)).filter((e) => e && !isSystem(e.id)) as SkEntity[];
    if (!ents.length) { this.construction = !this.construction; this.host.changed(); this.host.toast(this.construction ? "Drawing construction geometry" : "Drawing normal geometry"); return; }
    this.mutate("Construction", () => { const on = !ents.every((e) => e.construction); for (const e of ents) e.construction = on; });
  }

  // -------------------------------------------------------------- constraints from selection
  applicableConstraints(): { type: SkConstraintType; icon: string; label: string; refs: string[]; title?: string }[] {
    const sel = [...this.selection].filter((id) => !this.sk.constraints.some((c) => c.id === id));
    const pts = sel.filter((id) => this.sk.points.some((p) => p.id === id));
    const ents = sel.map((id) => this.ent(id)).filter(Boolean) as SkEntity[];
    const lines = ents.filter((e) => e.kind === "line");
    const curves = ents.filter((e) => e.kind === "circle" || e.kind === "arc");
    const out: { type: SkConstraintType; icon: string; label: string; refs: string[]; title?: string }[] = [];
    const n = sel.length;
    const finish = () => out.map((o) => ({ ...o, title: o.title ?? CON_HELP[o.type] }));
    if (n === 1 && lines.length === 1 && !isSystem(lines[0].id)) {
      out.push({ type: "horizontal", icon: "horizontal", label: "Horizontal", refs: [lines[0].id] }, { type: "vertical", icon: "vertical", label: "Vertical", refs: [lines[0].id] });
    }
    if (n === 2 && pts.length === 2) {
      out.push({ type: "coincident", icon: "coincident", label: "Join", refs: pts, title: "Join — make these two points one (Coincident)" }, { type: "horizontal", icon: "horizontal", label: "Horizontal", refs: pts, title: "Horizontal — keep these two points level with each other" }, { type: "vertical", icon: "vertical", label: "Vertical", refs: pts, title: "Vertical — keep one point straight above the other" });
    }
    if (n === 2 && lines.length === 2) {
      out.push({ type: "parallel", icon: "parallel", label: "Parallel", refs: lines.map((l) => l.id) }, { type: "perpendicular", icon: "perpendicular", label: "Perpendicular", refs: lines.map((l) => l.id) },
        { type: "collinear", icon: "collinear", label: "Collinear", refs: lines.map((l) => l.id) });
      if (!lines.some((l) => isSystem(l.id))) out.push({ type: "equal", icon: "equal", label: "Equal", refs: lines.map((l) => l.id) });
    }
    if (n === 2 && curves.length === 2) {
      out.push({ type: "equal", icon: "equal", label: "Equal", refs: curves.map((c) => c.id) }, { type: "concentric", icon: "concentric", label: "Concentric", refs: curves.map((c) => c.id) }, { type: "tangent", icon: "tangent", label: "Tangent", refs: curves.map((c) => c.id) });
    }
    if (n === 2 && lines.length === 1 && curves.length === 1) out.push({ type: "tangent", icon: "tangent", label: "Tangent", refs: [lines[0].id, curves[0].id] });
    if (n === 2 && pts.length === 1 && ents.length === 1) {
      const e = ents[0];
      out.push({ type: "onEntity", icon: "onEntity", label: e.id === AX_X ? "On X axis" : e.id === AX_Y ? "On Y axis" : e.kind === "line" ? "On line" : "On curve", refs: [pts[0], e.id] });
      if (e.kind === "line" && !isSystem(e.id)) out.push({ type: "midpoint", icon: "midpoint", label: "Midpoint", refs: [pts[0], e.id] });
    }
    if (n === 3 && pts.length === 2 && lines.length === 1) out.push({ type: "symmetric", icon: "symmetric", label: "Symmetric", refs: [pts[0], pts[1], lines[0].id] });
    if (n === 1 && pts.length === 1 && !isSystem(pts[0]) && !this.pt(pts[0]).fixed && !this.sk.constraints.some((c) => c.type === "fix" && c.refs[0] === pts[0])) out.push({ type: "fix", icon: "lock", label: "Lock", refs: pts });
    return finish();
  }
  /**
   * A constraint between two things: which stays and which comes to it. The one picked first stays where it is and
   * the other moves to fit — keeping its own size where the constraint lets it (a circle made tangent to a line
   * moves over to touch it; it doesn't grow to reach it, and the line doesn't come half-way). A point put on a line
   * or at its middle goes to the line, whichever was picked first. These are wishes: what's already held some other
   * way moves as it must.
   */
  private keepFor(type: SkConstraintType, refs: string[], picked: string[]): Keep | undefined {
    if (refs.length < 2) return undefined;
    const pointsOf = (id: string): string[] => { const e = this.ent(id); return e ? this.entityPoints(e) : this.sk.points.some((p) => p.id === id) ? [id] : []; };
    const round = (id: string) => { const e = this.ent(id); return e?.kind === "circle" || e?.kind === "arc"; };
    const isLine = (id: string) => this.ent(id)?.kind === "line";
    // the one that stays: a point goes to a line or curve; of two points mirrored, the line and the first point stay;
    // otherwise the first picked
    let stay: string[];
    if (type === "onEntity" || type === "midpoint") stay = [refs[1]];
    else if (type === "symmetric") stay = [refs[2], picked.find((id) => id === refs[0] || id === refs[1]) ?? refs[0]];
    else stay = [picked.find((id) => refs.includes(id)) ?? refs[0]];
    const move = refs.filter((id) => !stay.includes(id));
    const keep: Keep = { points: stay.flatMap(pointsOf), radii: stay.filter(round), lengths: [] };
    // what moves keeps its size — unless its size is what the constraint is about
    if (type !== "equal") { keep.radii!.push(...move.filter(round)); keep.lengths!.push(...move.filter(isLine)); }
    // made the same size: it changes size where it is (a circle about its own middle)
    else for (const id of move) { const e = this.ent(id); if (e?.kind === "circle" || e?.kind === "arc") keep.points!.push(e.c); }
    return keep;
  }
  applyConstraint(type: SkConstraintType, refs: string[]) {
    const label = CON_LABEL[type] ?? type;
    const picked = [...this.selection];
    if (type === "coincident" && refs.length === 2) {
      // joining two points makes them one point (as drawing from one does) — not two held together
      this.mutate("Join points", () => this.joinPoints(refs[1], refs[0]), { replace: true, keep: { points: [refs[0]] } });
    } else {
      this.mutate(label, () => {
        const extra: Partial<SkConstraint> = {};
        if (type === "fix") { const p = this.pt(refs[0]); extra.at = [p.x, p.y]; }
        this.addCon(type, refs, extra);
      }, { explicit: true, replace: true, keep: this.keepFor(type, refs, picked) });
    }
    this.selection.clear();
    this.render();
    this.host.changed();
  }

  // -------------------------------------------------------------- constraints in plain words
  /** a constraint's short name, as on a chip ("Horizontal", "20 mm", "Lock") */
  conName(c: SkConstraint): string {
    if (DIMENSIONAL.includes(c.type)) {
      const v = c.value ?? 0, u = this.host.units();
      if (c.type === "angle") return `${trimNum(v, 2)}°`;
      return `${c.type === "diameter" ? "Ø" : c.type === "radius" ? "R" : ""}${fmtBare(v, u)} ${u}`;
    }
    if (c.type === "onEntity") { const e = c.refs[1]; return e === AX_X ? "On X axis" : e === AX_Y ? "On Y axis" : this.ent(e)?.kind === "line" ? "On line" : "On curve"; }
    return CON_LABEL[c.type] ?? c.type;
  }
  /** what a constraint does, in plain words */
  conSays(c: SkConstraint): string {
    const two = c.refs.length > 1, r0 = this.ent(c.refs[0]), r1 = this.ent(c.refs[1]);
    const curve = (e?: SkEntity) => (e?.kind === "circle" ? "circle" : e?.kind === "arc" ? "arc" : "line");
    switch (c.type) {
      case "horizontal": return r0 ? "this line stays level" : "these two points stay level with each other";
      case "vertical": return r0 ? "this line stays upright" : "these two points stay one straight above the other";
      case "parallel": return "these two lines always run the same way";
      case "perpendicular": return "these two lines stay square to each other (90°)";
      case "collinear": return "these two lines stay on one straight line";
      case "equal": return r0?.kind === "line" ? "these two lines stay the same length" : "these two stay the same size";
      case "tangent": return "these meet smoothly, with no corner";
      case "fix": return "this point is pinned where it is";
      case "midpoint": return "this point stays in the middle of the line";
      case "concentric": return "these share the same centre";
      case "symmetric": return "these two points mirror each other across the line";
      case "coincident": return "these two points are held together as one";
      case "onEntity": return c.refs[1] === AX_X || c.refs[1] === AX_Y ? `this point stays on the ${c.refs[1] === AX_X ? "X" : "Y"} axis (it can still slide along it)` : `this point stays on the ${curve(r1)} (it can still slide along it)`;
      case "radius": return `the radius of this ${curve(r0)}`;
      case "diameter": return `the diameter of this ${curve(r0)}`;
      case "angle": return "the angle between these two lines";
      case "hdistance": return "the distance side to side";
      case "vdistance": return "the distance up and down";
      default:
        if (!two && r0?.kind === "line") return "the length of this line";
        if (r0?.kind === "line" && r1?.kind === "line") return "the gap between these two lines";
        if (r0?.kind === "line" || r1?.kind === "line") return "the distance from the point to the line";
        return "the distance between these two";
    }
  }
  /** where a constraint's badges go (sketch coordinates), and which way the line it's on runs */
  conAnchors(c: SkConstraint): V2[] { return this.conSpots(c).map((s) => s.at); }
  private conSpots(c: SkConstraint): { at: V2; dir?: V2 }[] {
    const P = (id: string): V2 | null => { const p = this.pt(id); return p ? [p.x, p.y] : null; };
    const onEnt = (id: string): { at: V2; dir?: V2 } | null => {
      const e = this.ent(id); if (!e || isSystem(id)) return null;
      if (e.kind === "line") { const a = this.pv(e.p1), b = this.pv(e.p2); return { at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dir: [b[0] - a[0], b[1] - a[1]] }; }
      if (e.kind === "circle") { const cc = this.pv(e.c); return { at: [cc[0] + e.r * 0.707, cc[1] + e.r * 0.707] }; }
      if (e.kind === "arc") {
        const cc = this.pv(e.c), s = this.pt(e.s), en = this.pt(e.e);
        let a0 = Math.atan2(s.y - cc[1], s.x - cc[0]), a1 = Math.atan2(en.y - cc[1], en.x - cc[0]);
        while (a1 <= a0) a1 += Math.PI * 2;
        const m = (a0 + a1) / 2; return { at: [cc[0] + e.r * Math.cos(m), cc[1] + e.r * Math.sin(m)] };
      }
      return null;
    };
    const pt = (id: string) => { const p = P(id); return p ? { at: p } : null; };
    const keep = (xs: ({ at: V2; dir?: V2 } | null)[]) => xs.filter(Boolean) as { at: V2; dir?: V2 }[];
    switch (c.type) {
      case "horizontal": case "vertical": {
        if (this.ent(c.refs[0])) return keep([onEnt(c.refs[0])]);
        const a = P(c.refs[0]), b = P(c.refs[1]);
        return a && b ? [{ at: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dir: [b[0] - a[0], b[1] - a[1]] }] : [];
      }
      case "fix": case "coincident": case "onEntity": case "midpoint": return keep([pt(c.refs[0])]);
      case "symmetric": return keep([pt(c.refs[0]), pt(c.refs[1])]);
      default: return keep(c.refs.map((r) => this.ent(r) ? onEnt(r) : pt(r)));
    }
  }

  // -------------------------------------------------------------- joining and taking apart
  /**
   * Make two points one: everything on `drop` moves to `keep` (a fixed point — the origin, a projection — is the
   * one kept, whichever way round they're given). Refuses (throws) when it would squash a shape to nothing.
   */
  private joinPoints(drop: string, keep: string) {
    if (drop === keep) return;
    const stuck = (id: string) => isSystem(id) || !!this.sk.points.find((p) => p.id === id)?.fixed;
    if (stuck(drop) && stuck(keep)) throw new Error("Both of those are fixed in place, so they can't be joined");
    if (stuck(drop)) [drop, keep] = [keep, drop];
    for (const e of this.sk.entities) {
      const ps = this.entityPoints(e);
      if (ps.includes(drop) && ps.includes(keep) && e.kind !== "spline") throw new Error(e.kind === "line" ? "Those are the two ends of the same line — joining them would squash it to nothing" : "That would squash a shape to nothing");
    }
    const sw = (id: string) => (id === drop ? keep : id);
    for (const e of this.sk.entities as any[]) {
      for (const k of ["p1", "p2", "c", "s", "e", "p"]) if (typeof e[k] === "string") e[k] = sw(e[k]);
      if (Array.isArray(e.pts)) e.pts = e.pts.map(sw);
      if (Array.isArray(e.ends)) e.ends = e.ends.map(sw);
    }
    const seen = new Set<string>();
    this.sk.constraints = this.sk.constraints.filter((c) => {
      c.refs = c.refs.map(sw);
      if (new Set(c.refs).size < c.refs.length) return false; // about the point and itself: nothing left to say
      const sym = ["coincident", "parallel", "perpendicular", "collinear", "equal", "concentric", "tangent"].includes(c.type);
      const sig = c.type + ":" + (sym ? [...c.refs].sort() : c.refs).join(",") + (DIMENSIONAL.includes(c.type) ? "#" + c.id : "");
      if (seen.has(sig)) return false;
      seen.add(sig);
      return true;
    });
    this.sk.points = this.sk.points.filter((p) => p.id !== drop);
    for (const id of [...this.selection]) if (id === drop) this.selection.delete(id);
  }
  /** what holds a point to other geometry: the other lines sharing it, and Join / On line / Midpoint constraints */
  connectionsAt(pid: string): { shared: string[]; cons: SkConstraint[] } {
    const shared = this.sk.entities.filter((e) => !isSystem(e.id) && this.entityPoints(e).includes(pid)).map((e) => e.id);
    const cons = this.sk.constraints.filter((c) => (c.type === "coincident" && c.refs.includes(pid)) || ((c.type === "onEntity" || c.type === "midpoint") && c.refs[0] === pid));
    return { shared, cons };
  }
  /** can the selection be taken apart (points or lines joined to something)? */
  canDisconnect(): boolean {
    for (const id of this.selection) {
      const p = this.sk.points.find((q) => q.id === id);
      if (p) { const k = this.connectionsAt(id); if (k.cons.length || k.shared.length > (isSystem(id) ? 0 : 1)) return true; continue; }
      const e = this.ent(id);
      if (e && !isSystem(id) && !e.ref && e.kind !== "spline") for (const q of this.entityPoints(e)) { const k = this.connectionsAt(q); if (k.cons.length || k.shared.length > 1 || isSystem(q)) return true; }
    }
    return false;
  }
  /**
   * Take the selection apart where it's joined: a shared corner becomes separate ends (one for each line), and Join,
   * On line and Midpoint constraints on it go. Nothing moves — drag the ends apart afterwards.
   */
  disconnectSelection() {
    const sel = [...this.selection];
    let n = 0;
    const ok = this.mutate("Disconnect", () => {
      const split = (pid: string, only?: string) => {
        const p = this.sk.points.find((q) => q.id === pid); if (!p) return;
        const k = this.connectionsAt(pid);
        if (k.cons.length) { const gone = new Set(k.cons.map((c) => c.id)); this.sk.constraints = this.sk.constraints.filter((c) => !gone.has(c.id)); n += k.cons.length; }
        // each line but the first gets an end of its own (all of them, off the origin or a projection)
        const owners = k.shared.filter((id) => !only || id === only);
        const from = only ? 0 : isSystem(pid) || p.fixed ? 0 : 1;
        if (only && !isSystem(pid) && !p.fixed && k.shared.length < 2) return;
        for (const eid of owners.slice(from)) {
          const e = this.ent(eid) as any; if (!e) continue;
          const id = uid("p");
          this.sk.points.push({ id, x: p.x, y: p.y });
          for (const f of ["p1", "p2", "c", "s", "e", "p"]) if (e[f] === pid) e[f] = id;
          if (Array.isArray(e.pts)) e.pts = e.pts.map((x: string) => (x === pid ? id : x));
          if (Array.isArray(e.ends)) e.ends = e.ends.map((x: string) => (x === pid ? id : x));
          n++;
        }
      };
      for (const id of sel) {
        if (this.sk.points.some((q) => q.id === id)) split(id);
        else { const e = this.ent(id); if (e && !isSystem(id) && !e.ref && e.kind !== "spline") for (const q of this.entityPoints(e)) split(q, id); }
      }
      if (!n) throw new Error("Nothing's joined there");
    });
    if (ok) { this.selection.clear(); this.render(); this.host.changed(); this.host.toast("Taken apart — drag the ends away from each other"); }
  }
  /** take constraints away (from their badges, or a stuck drag's explanation) */
  removeConstraints(ids: string[]) {
    const gone = new Set(ids);
    const names = this.sk.constraints.filter((c) => gone.has(c.id)).map((c) => this.conName(c));
    if (!names.length) return;
    this.mutate(names.length === 1 ? `Remove ${names[0]}` : "Remove constraints", () => { this.sk.constraints = this.sk.constraints.filter((c) => !gone.has(c.id)); });
    for (const id of ids) this.selection.delete(id);
    if (this.held) { this.held.cons = this.held.cons.filter((id) => !gone.has(id)); if (!this.held.cons.length) this.held = null; }
    this.render(); this.host.changed();
  }
  /**
   * What's selected, in plain words, with what can be done about it — a constraint says what it does (Remove, and
   * Change for a dimension); a point says what it's joined to (Disconnect).
   */
  selectionInfo(): { say: string; actions: { icon: string; label: string; title?: string; primary?: boolean; danger?: boolean; run: () => void }[]; onlyCons: boolean } | null {
    const ids = [...this.selection]; if (!ids.length) return null;
    const cons = ids.map((id) => this.sk.constraints.find((c) => c.id === id)).filter(Boolean) as SkConstraint[];
    if (cons.length === ids.length) {
      if (cons.length === 1) {
        const c = cons[0], dim = DIMENSIONAL.includes(c.type);
        const say = dim ? `${this.conName(c)} — ${this.conSays(c)}` : `${this.conName(c)}: ${this.conSays(c)}`;
        const actions: { icon: string; label: string; title?: string; primary?: boolean; danger?: boolean; run: () => void }[] = [];
        if (dim) actions.push({ icon: "edit", label: "Change", primary: true, run: () => this.editDimension(c) });
        actions.push({ icon: "trash", label: "Remove", danger: true, title: dim ? "Remove this dimension — the size is free again" : "Remove this constraint — it's free to change again", run: () => this.removeConstraints([c.id]) });
        return { say, actions, onlyCons: true };
      }
      return { say: `${cons.length} constraints: ${cons.map((c) => this.conName(c)).join(" · ")}`, actions: [{ icon: "trash", label: "Remove all", danger: true, run: () => this.removeConstraints(cons.map((c) => c.id)) }], onlyCons: true };
    }
    const actions: { icon: string; label: string; title?: string; run: () => void }[] = [];
    if (this.canDisconnect()) actions.push({ icon: "unjoin", label: "Disconnect", title: "Take apart where it's joined — the ends stay put until you drag them", run: () => this.disconnectSelection() });
    let say = "";
    if (ids.length === 1 && this.sk.points.some((p) => p.id === ids[0])) {
      const pid = ids[0], p = this.pt(pid), k = this.connectionsAt(pid);
      const bits: string[] = [];
      if (k.shared.length > 1) bits.push(`where ${k.shared.length} ${k.shared.every((id) => this.ent(id)?.kind === "line") ? "lines" : "shapes"} meet`);
      for (const c of k.cons) bits.push(c.type === "coincident" ? "joined to another point" : c.type === "midpoint" ? "held at the middle of a line" : `held ${this.conName(c).toLowerCase()}`);
      const locks = this.sk.constraints.filter((c) => c.refs.includes(pid) && !k.cons.includes(c)).map((c) => this.conName(c));
      if (pid === ORIGIN) say = "The origin — the sketch's fixed centre";
      else if (p.fixed) say = "Projected from the model — it stays where the model is";
      else say = `Point${bits.length ? " " + bits.join(", ") : ""}${locks.length ? ` · held by ${locks.join(" · ")}` : ""}`;
    } else if (ids.length === 1 && this.ent(ids[0]) && !isSystem(ids[0])) {
      // a line or curve: what holds it (its own constraints and sizes — the badges round it say the same)
      const e = this.ent(ids[0])!;
      const on = this.sk.constraints.filter((c) => c.refs.includes(e.id)).map((c) => this.conName(c));
      const kind = e.ref ? "Projected from the model" : e.kind === "line" ? "Line" : e.kind === "circle" ? "Circle" : e.kind === "arc" ? "Arc" : e.kind === "spline" ? "Spline" : e.kind === "ellipse" ? "Ellipse" : "Point";
      say = `${kind}${e.construction ? " (construction)" : ""}${on.length ? ` · held by ${on.join(" · ")}` : this.freedom && this.isFixed(e.id) ? " · fixed in place by what it's joined to" : e.ref ? "" : " · nothing holds it yet: add a constraint below, or a dimension"}`;
    }
    return actions.length || say ? { say, actions, onlyCons: false } : null;
  }

  // -------------------------------------------------------------- hit testing
  hitTest(raw: V2, touch: boolean, includeAxes = false, entitiesOnly = false): string | null {
    const tol = this.tol(10, touch);
    // dimension labels / constraint badges are HTML – handled via DOM events; here: points first
    let best: string | null = null, bd = tol;
    if (!entitiesOnly) for (const p of this.sk.points) {
      if (p.id === "oX" || p.id === "oY") continue;
      const d = d2(raw, [p.x, p.y]);
      if (d < bd) { bd = d; best = p.id; }
    }
    if (best) return best;
    bd = tol * 0.8;
    for (const e of this.sk.entities) {
      let d = Infinity;
      if (e.kind === "line") {
        if (isSystem(e.id)) continue;
        d = distToSeg(raw, this.pv(e.p1), this.pv(e.p2)).d;
      } else if (e.kind === "circle") d = Math.abs(d2(raw, this.pv(e.c)) - e.r);
      else if (e.kind === "arc") {
        const c = this.pv(e.c); const ang = Math.atan2(raw[1] - c[1], raw[0] - c[0]);
        const a0 = Math.atan2(this.pt(e.s).y - c[1], this.pt(e.s).x - c[0]), a1 = Math.atan2(this.pt(e.e).y - c[1], this.pt(e.e).x - c[0]);
        if (angleInArc(ang, a0, a1)) d = Math.abs(d2(raw, c) - e.r);
      } else if (e.kind === "spline" || e.kind === "ellipse") {
        const sg = segsOf(this.sk, e);
        for (let i = 0; i < sg.length; i += 6) d = Math.min(d, distToSeg(raw, [sg[i], sg[i + 1]], [sg[i + 3], sg[i + 4]]).d);
      }
      if (d < bd) { bd = d; best = e.id; }
    }
    if (!best && includeAxes) {
      // the origin axes only win when nothing real is under the finger
      const dx = Math.abs(raw[1]), dy = Math.abs(raw[0]);
      if (Math.min(dx, dy) < tol * 0.8) best = dx < dy ? AX_X : AX_Y;
    }
    return best;
  }

  // -------------------------------------------------------------- pill (inline numeric entry)
  private openPill(focus: boolean) {
    const t = this.tool;
    const units = this.host.units();
    const anchor = this.pts[0] ?? (this.lastPointId ? this.pv(this.lastPointId) : [0, 0]);
    const cur = this.cursor?.p ?? anchor;
    const f = (v: number) => fmtBare(v, units);
    let fields: { key: string; label: string; value: string }[] = [];
    if (t === "line") {
      const a = this.chainStart && this.lastPointId ? this.pv(this.lastPointId) : anchor;
      fields = [{ key: "len", label: "Length", value: f(d2(a, cur)) }, { key: "ang", label: "∠", value: trimNum(normAngle(Math.atan2(cur[1] - a[1], cur[0] - a[0])) * 180 / Math.PI, 1) }];
    } else if (t === "rect" || t === "rectCenter") {
      const k = t === "rectCenter" ? 2 : 1;
      fields = [{ key: "w", label: "W", value: f(Math.abs(cur[0] - anchor[0]) * k) }, { key: "h", label: "H", value: f(Math.abs(cur[1] - anchor[1]) * k) }];
    } else if (t === "circle") fields = [{ key: "d", label: "Ø", value: f(2 * d2(anchor, cur)) }];
    else if (t === "polygon") fields = [{ key: "d", label: "Ø", value: f(2 * d2(anchor, cur)) }, { key: "n", label: "Sides", value: String(this.polySides) }];
    else if (t === "slot") {
      const [p0, p1] = this.pts;
      let w = 0;
      if (p0 && p1) { const l = d2(p0, p1) || 1; const n: V2 = [-(p1[1] - p0[1]) / l, (p1[0] - p0[0]) / l]; w = 2 * Math.abs((cur[0] - p0[0]) * n[0] + (cur[1] - p0[1]) * n[1]); }
      fields = [{ key: "l", label: "L", value: f(p0 && p1 ? d2(p0, p1) : d2(anchor, cur)) }, { key: "w", label: "W", value: w ? f(w) : "" }];
    } else if (t === "arc") {
      const [p0, p1, p2] = this.pts;
      const cc = p0 && p1 && p2 ? circumcenter(p0, p1, p2) : null;
      fields = cc ? [{ key: "r", label: "R", value: f(d2(cc, p0)) }] : [];
    }
    if (isVariant(t)) fields = this.pending ? shapeFields(t, this.pts, f, this.polySides, this.sweep.acc) : [];
    if (!fields.length) { this.closePill(); return; }
    this.showPill(null, fields, () => (this.pending ? this.acceptPending() : this.typedBeforeClick()), focus);
  }
  /** Enter pressed while still drawing (before the last click): use the typed size */
  private typedBeforeClick() {
    if (!this.pts.length && !(this.tool === "line" && this.chainStart)) return;
    if (isVariant(this.tool)) return;
    if (this.tool === "line") {
      const a = this.chainStart && this.lastPointId ? this.pv(this.lastPointId) : this.pts[0];
      const cur = this.cursor?.p ?? [a[0] + 10, a[1]];
      this.pendingLine = { p: cur, snap: { p: cur, kind: "free" }, hv: null };
    } else {
      const p0 = this.pts[0];
      const cur = this.cursor?.p ?? [p0[0] + 10, p0[1] + 10];
      while (this.pts.length < (this.tool === "arc" || this.tool === "slot" ? 3 : 2)) { this.pts.push(cur); this.ptSnaps.push({ p: cur, kind: "free" }); }
    }
    this.pending = true;
    this.pendingBase = this.pts.map((p) => [p[0], p[1]] as V2);
    this.acceptPending();
  }
  private showPill(at: V2 | null, fields: { key: string; label: string; value: string }[], onOk: (v: Record<string, string>) => void, focus: boolean | "edit", toggles?: { label: string; active: boolean; on: () => void }[], next?: (dir: 1 | -1) => void) {
    this.closePill();
    const wrap = h("div", { class: "dim-pill" });
    this.pillInputs = [];
    const touch = touchUI();
    for (const f of fields) {
      // on a phone the box opens the keypad, never the device keyboard; with a keyboard you can also just type in it
      const input = h("input", { class: "dim-input", value: f.value, inputmode: touch ? "none" : "decimal", readonly: touch, autocomplete: "off", spellcheck: "false", "aria-label": f.label || "Value", enterkeyhint: "done" }) as HTMLInputElement;
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); submit(); }
        if (e.key === "Escape") { e.preventDefault(); (document.activeElement as HTMLElement)?.blur(); if (this.opBusy) this.opBack(); else if (this.pending) this.cancelPending(); else this.closePill(); }
        e.stopPropagation();
      });
      input.addEventListener("input", () => { (input as any).dirty = true; this.previewTyped(); });
      input.addEventListener("focus", () => input.select());
      const idx = this.pillInputs.length;
      input.addEventListener("click", () => openPad(idx));
      this.pillInputs.push({ key: f.key, input });
      wrap.append(h("label", { class: "dim-field" }, f.label ? h("span", null, f.label) : null, input));
    }
    if (toggles) wrap.append(h("div", { class: "dim-toggles" }, ...toggles.map((t) => h("button", { class: "chip" + (t.active ? " on" : ""), onclick: (e: Event) => { e.stopPropagation(); t.on(); } }, t.label))));
    const submit = () => {
      closeKeypad(false);
      const vals: Record<string, string> = {};
      for (const p of this.pillInputs) if ((p.input as any).dirty || at) vals[p.key] = p.input.value.trim();
      onOk(vals);
    };
    // the keypad, for every box in the tag at once (W and H, say): what you type shows in the tag and the preview
    const units = this.host.units();
    const kindOf = (label: string) => (label === "∠" ? "angle" : label === "Sides" ? "count" : "len") as "len" | "angle" | "count";
    const openPad = (i: number) => {
      const inputs = [...this.pillInputs];
      openKeypad({
        fields: fields.map((f, j) => ({ label: f.label || "Value", value: inputs[j]?.input.value ?? f.value, kind: kindOf(f.label) })), index: i,
        kind: kindOf(fields[i]?.label ?? ""), units, vars: Object.keys(this.host.ctx().params ?? {}),
        anchor: wrap.getBoundingClientRect(),
        valid: (s, j) => { try { evaluate(s, { ...this.host.ctx(), units, angle: kindOf(fields[j]?.label ?? "") !== "len" }); return true; } catch { return false; } },
        onLive: (j, s) => { const p = inputs[j]; if (!p || this.pill !== wrap) return; p.input.value = s; (p.input as any).dirty = true; p.input.classList.remove("ready"); this.previewTyped(); },
        onDone: (vals) => { if (this.pill !== wrap) return; vals.forEach((v, j) => { const p = inputs[j]; if (p && p.input.value !== v) { p.input.value = v; (p.input as any).dirty = true; } }); submit(); },
        // the box being typed into is lit in the tag (W or H, say)
        onIndex: (j) => inputs.forEach((p, k) => { p.input.classList.toggle("typing", k === j && inputs.length > 1); if (k !== j) p.input.classList.remove("ready"); }),
        next,
      });
    };
    (wrap as any).openPad = openPad;
    wrap.append(h("button", { class: "dim-ok", "aria-label": "Apply", onclick: (e: Event) => { e.stopPropagation(); submit(); } }, icon("check", 18)));
    wrap.addEventListener("pointerdown", (e) => e.stopPropagation());
    if (at) {
      (this as any)._pillLbl = this.host.vp.addLabel(wrap, toWorld(this.sk.plane, at[0], at[1]), [0, -46]);
    } else {
      // while drawing, the pill docks at the top of the view so it never sits under the next tap
      wrap.classList.add("docked");
      this.host.vp.el.append(wrap);
      (this as any)._pillLbl = { remove: () => wrap.remove(), set: () => {} };
    }
    this.pill = wrap;
    // ready to type into: focused with a mouse and keyboard; on a phone only highlighted, so the keyboard waits for
    // your tap on the box
    if (focus) readyInput(this.pillInputs[0]?.input);

  }
  private updatePill() {
    if (!this.pill || this.dimPending || this.pending) return;
    const cur = this.cursor?.p; if (!cur) return;

    // live values for untouched fields
    const units = this.host.units();
    const anchor = this.tool === "line" && this.lastPointId ? this.pv(this.lastPointId) : this.pts[0];
    if (!anchor) return;
    for (const p of this.pillInputs) {
      if ((p.input as any).dirty || document.activeElement === p.input) continue;
      let v: string | null = null;
      if (p.key === "len" || (p.key === "l" && this.tool === "slot")) v = fmtBare(d2(anchor, cur), units);
      if (p.key === "ang") v = trimNum(normAngle(Math.atan2(cur[1] - anchor[1], cur[0] - anchor[0])) * 180 / Math.PI, 1);
      if (p.key === "w" && this.tool !== "slot") v = fmtBare(Math.abs(cur[0] - anchor[0]) * (this.tool === "rectCenter" ? 2 : 1), units);
      if (p.key === "h") v = fmtBare(Math.abs(cur[1] - anchor[1]) * (this.tool === "rectCenter" ? 2 : 1), units);
      if (p.key === "d") v = fmtBare(2 * d2(anchor, cur), units);
      if (v != null) p.input.value = v;
    }
  }
  closePill() {
    if (this.pill) closeKeypad(false);
    (this as any)._pillLbl?.remove(); (this as any)._pillLbl = null;
    this.pill = null; this.pillInputs = [];
  }
  /**
   * Before the sketch closes: keep whatever is still waiting — a shape waiting for its typed size, a spline
   * being tapped out, a line chain, a dimension. False when a typed value can't be read (the shape stays open).
   */
  settle(): boolean {
    if (this.pending) { this.acceptPending(); if (this.pending) return false; }
    if (this.dimPending) this.commitPendingDim();
    this.finishChain();
    return true;
  }
  /** Finish button on touch: end current chain */
  done() { this.finishChain(); this.render(); this.toolDone(); }
  /** ✕ on a phone: drop what's half-drawn and go back to Select */
  cancelTool() {
    this.chainStart = null; this.lastPointId = null; this.lastLineId = null; this.dimPending = null;
    this.resetTool();
    if (this.tool === "photo") this.photo.close();
    this.selection.clear();
    this.setTool("select");
  }
  get busy() { return this.pts.length > 0 || !!this.chainStart || !!this.dimPending || this.pending; }
  get isPending() { return this.pending; }
  accept() { if (this.pending) this.acceptPending(); }
  cancel() { if (this.pending) this.cancelPending(); else { this.finishChain(); this.render(); } }

  // -------------------------------------------------------------- rendering
  private lineMat(color: number, width: number, dashed = false, opacity = 1) {
    const m = new LineMaterial({ color, linewidth: width, dashed, dashSize: 3, gapSize: 2, transparent: opacity < 1, opacity, depthTest: false, worldUnits: false });
    m.resolution.set(...this.host.vp.screenSize());
    if (dashed) { m.dashScale = 1 / Math.max(1e-6, this.host.vp.pixelSize() * 2); m.defines.USE_DASH = ""; }
    return m;
  }
  private segObj(segs: number[], color: number, width: number, dashed = false, opacity = 1) {
    const g = new LineSegmentsGeometry().setPositions(segs);
    const l = new LineSegments2(g, this.lineMat(color, width, dashed, opacity));
    if (dashed) l.computeLineDistances();
    l.renderOrder = 20;
    return l;
  }
  private entitySegs(e: SkEntity): number[] { return segsOf(this.sk, e, this.look?.p); }
  // -------------------------------------------------------------- how constrained
  /** what the solver says can still move (worked out a moment after each change; null until then) */
  freedom: Freedom | null = null;
  /** point out what can still move (the status chip toggles it) */
  showFree = false;
  private freedomSig = "";
  private freedomIds = new Set<string>();
  private freedomTimer = 0;
  private freedomKey() {
    const s = this.sk;
    return JSON.stringify([s.points.map((p) => [p.id, Math.round(p.x * 1e4), Math.round(p.y * 1e4), p.fixed ? 1 : 0]), s.entities, s.constraints.map((c) => [c.id, c.type, c.refs, c.value, c.expr, c.neg])]);
  }
  /** the sketch changed: look again once it settles (not on every frame of a drag) */
  private checkFreedom() {
    if (this.freedomKey() === this.freedomSig) return;
    clearTimeout(this.freedomTimer);
    this.freedomTimer = window.setTimeout(() => {
      if (!this.active) return;
      const t0 = performance.now();
      this.freedom = analyzeFreedom(this.sk, this.host.ctx());
      this.freedomSig = this.freedomKey();
      this.freedomIds = new Set([...this.sk.points.map((p) => p.id), ...this.sk.entities.map((e) => e.id)]);
      (this as any).freedomMs = performance.now() - t0;
      if (this.showFree && this.freedom && this.freedom.dof === 0) this.showFree = false;
      this.render(); this.host.changed();
    }, 250);
  }
  /** fixed in place: every point of it pinned down (and a circle's size too) */
  isFixed(id: string): boolean {
    const f = this.freedom; if (!f || !this.freedomIds.has(id)) return false;
    const e = this.ent(id);
    if (!e) { const p = this.sk.points.find((q) => q.id === id); return !!p && (p.fixed || f.dof === 0 || !f.free.has(id)); }
    if (f.dof === 0) return true;
    if (f.free.has(id)) return false;
    const pts = e.kind === "spline" ? e.pts : this.entityPoints(e);
    return pts.every((p) => this.freedomIds.has(p) && !f.free.has(p));
  }
  /** the status chip: how many ways the sketch can still move, and whether any constraint repeats another */
  freedomStatus(): { show: boolean; dof: number; redundant: number; ready: boolean } {
    const f = this.freedom, drawn = this.sk.entities.some((e) => !isSystem(e.id) && !e.ref);
    if (!f || !drawn) return { show: false, dof: 0, redundant: 0, ready: false };
    return { show: true, dof: f.dof, redundant: f.redundant.length, ready: this.freedomSig === this.freedomKey() };
  }
  toggleShowFree(on = !this.showFree) { this.showFree = on; this.render(); this.host.changed(); }
  /** select the constraints that repeat others (to delete them) */
  selectRedundant() {
    const r = this.freedom?.redundant ?? []; if (!r.length) return;
    this.selection.clear(); for (const id of r) this.selection.add(id);
    this.render(); this.host.changed();
  }

  render() {
    if (!this.active) return;
    this.checkFreedom();
    this.looked(() => this.draw());
  }
  private draw() {
    this.photo.sync();
    this.drawGroup.clear();
    const dark = document.documentElement.dataset.theme === "dark";
    const base = dark ? COL.lineDark : COL.line;
    // region fills
    for (const r of this.regions) {
      const shape = new THREE.Shape(r.outer.poly.map((p) => new THREE.Vector2(p[0], p[1])));
      for (const hh of r.holes) shape.holes.push(new THREE.Path(hh.poly.map((p) => new THREE.Vector2(p[0], p[1]))));
      const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: COL.fill, transparent: true, opacity: 0.13, depthTest: false, side: THREE.DoubleSide }));
      m.renderOrder = 10; this.drawGroup.add(m);
    }
    // a constraint that's selected (its badge tapped): light up what it holds
    const lit = new Set<string>();
    for (const id of this.selection) { const c = this.sk.constraints.find((x) => x.id === id); if (c) for (const r of c.refs) lit.add(r); }
    const normal: number[] = [], constr: number[] = [], sel: number[] = [], hov: number[] = [], ref: number[] = [], refC: number[] = [], broken: number[] = [];
    const done: number[] = [], doneC: number[] = [], free: number[] = [], freeC: number[] = [];
    const brokenIds = this.brokenEnts();
    for (const e of this.sk.entities) {
      if (isSystem(e.id) || e.kind === "point") continue;
      const s = this.entitySegs(e);
      if (this.selection.has(e.id)) sel.push(...s);
      else if (this.hoverId === e.id || this.opHighlight.has(e.id) || lit.has(e.id)) hov.push(...s);
      else if (brokenIds.has(e.id)) broken.push(...s);
      else if (e.ref) (e.construction ? refC : ref).push(...s);
      else if (this.isFixed(e.id)) (e.construction ? doneC : done).push(...s);
      else if (this.showFree) (e.construction ? freeC : free).push(...s);
      else if (e.construction) constr.push(...s);
      else normal.push(...s);
    }
    // a control-point spline's frame: the points that pull it, joined up (dashed, like construction)
    for (const e of this.sk.entities) if (e.kind === "spline" && e.cp) {
      const q = e.pts.map((id) => this.pv(id));
      for (let i = 0; i + 1 < q.length; i++) constr.push(q[i][0], q[i][1], 0, q[i + 1][0], q[i + 1][1], 0);
      if (e.closed && q.length >= 3) constr.push(q[q.length - 1][0], q[q.length - 1][1], 0, q[0][0], q[0][1], 0);
    }
    const refCol = dark ? COL.refDark : COL.ref, doneCol = dark ? COL.doneDark : COL.done, freeCol = dark ? COL.freeDark : COL.free;
    if (normal.length) this.drawGroup.add(this.segObj(normal, base, 2.2));
    if (done.length) this.drawGroup.add(this.segObj(done, doneCol, 2.2));
    if (doneC.length) this.drawGroup.add(this.segObj(doneC, doneCol, 1.5, true, 0.8));
    if (free.length) this.drawGroup.add(this.segObj(free, freeCol, 3.4));
    if (freeC.length) this.drawGroup.add(this.segObj(freeC, freeCol, 2, true));
    if (ref.length) this.drawGroup.add(this.segObj(ref, refCol, 2.2));
    if (refC.length) this.drawGroup.add(this.segObj(refC, refCol, 1.5, true));
    if (constr.length) this.drawGroup.add(this.segObj(constr, COL.constr, 1.5, true));
    if (broken.length) this.drawGroup.add(this.segObj(broken, 0xd9534f, 2.2, true)); // projections that lost their source
    if (hov.length) this.drawGroup.add(this.segObj(hov, COL.hover, 3));
    if (sel.length) this.drawGroup.add(this.segObj(sel, COL.sel, 3.5));
    // axes (infinite-ish)
    const L = Math.max(500, this.host.vp.distance * 4);
    const axes = [this.segObj([-L, 0, 0, L, 0, 0], 0xc8473f, 1, false, 0.55), this.segObj([0, -L, 0, 0, L, 0], 0x3f9a4c, 1, false, 0.55)];
    for (const ax of axes) ax.userData.noFit = true;
    this.drawGroup.add(...axes);
    // points
    const pPos: number[] = [], pCol: number[] = [];
    const c = new THREE.Color();
    const used = new Set<string>();
    for (const e of this.sk.entities) if (!isSystem(e.id)) for (const p of this.entityPoints(e)) used.add(p);
    used.add(ORIGIN);
    for (const p of this.sk.points) {
      if (!used.has(p.id)) continue;
      pPos.push(p.x, p.y, 0);
      c.set(this.selection.has(p.id) ? COL.sel : this.held?.pts.includes(p.id) ? 0xd9534f : this.hoverId === p.id || this.opTarget === p.id || lit.has(p.id) ? COL.hover : p.id === ORIGIN ? 0xc8473f : p.fixed ? (dark ? COL.refDark : COL.ref) : this.isFixed(p.id) ? doneCol : this.showFree ? freeCol : base);
      pCol.push(c.r, c.g, c.b);
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", new THREE.Float32BufferAttribute(pPos, 3));
    pg.setAttribute("color", new THREE.Float32BufferAttribute(pCol, 3));
    const pts = new THREE.Points(pg, new THREE.PointsMaterial({ size: 8, sizeAttenuation: false, vertexColors: true, depthTest: false, map: dotTexture(), alphaTest: 0.5, transparent: true }));
    pts.renderOrder = 30;
    this.drawGroup.add(pts);
    this.renderLabelsOnly();
    this.updateGrid();
    this.host.vp.requestRender();
  }
  private renderLabelsOnly() {
    if (this.labelsDue) { cancelAnimationFrame(this.labelsDue); this.labelsDue = 0; }
    this.clearLabels();
    if (!this.active) return;
    this.looked(() => this.drawLabels());
  }
  private drawLabels() {
    const units = this.host.units();
    const pl = this.sk.plane;
    // dimension labels
    for (const c of this.sk.constraints) {
      if (!DIMENSIONAL.includes(c.type)) continue;
      const at = c.label && (c.label[0] !== 0 || c.label[1] !== 0) && c.type !== "hdistance" ? c.label : this.dimAnchor(c);
      const v = c.value ?? 0;
      const txt = (c.type === "diameter" ? "Ø" : c.type === "radius" ? "R" : "") + (c.type === "angle" ? `${trimNum(v, 2)}°` : fmtBare(v, units));
      const held = !!this.held?.cons.includes(c.id);
      const el = h("button", { class: "dim-label" + (this.selection.has(c.id) ? " sel" : "") + (held ? " held" : "") + (c.expr && /[a-z_]/i.test(c.expr.replace(/\b(mm|cm|in|ft|deg)\b/g, "")) ? " param" : ""), title: `${this.conName(c)} — ${this.conSays(c)}${c.expr && c.expr !== String(c.value) ? ` (${c.expr})` : ""}` }, txt);
      el.addEventListener("pointerdown", (e) => e.stopPropagation());
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        if (this.tool === "select" && !this.selection.has(c.id)) { this.selection.clear(); this.selection.add(c.id); this.render(); this.host.changed(); }
        this.editDimension(c);
      });
      this.labels.push(this.host.vp.addLabel(el, toWorld(pl, at[0], at[1])));
    }
    // what's selected: its sizes that aren't dimensions yet, as dashed tags — tap one to type the size (it becomes a
    // dimension). A line's length, a circle's diameter, an arc's radius.
    if (this.tool === "select" && this.selection.size && this.selection.size <= 6) {
      for (const id of this.selection) {
        const e = this.ent(id); if (!e || isSystem(id) || e.ref) continue;
        const has = (t: SkConstraintType[]) => this.sk.constraints.some((c) => t.includes(c.type) && c.refs.length === 1 && c.refs[0] === id);
        const size = this.sizeOf(e);
        if (!size || !(size.v > 1e-9) || has(e.kind === "line" ? ["distance"] : ["diameter", "radius"])) continue;
        const k = size.kind, v = size.v;
        const at = this.dimAnchor({ id: "ghost", type: k, refs: [id] });
        const txt = (k === "diameter" ? "Ø" : k === "radius" ? "R" : "") + fmtBare(v, units);
        const el = h("button", { class: "dim-label ghost", title: `Tap to set the ${k === "distance" ? "length" : k} exactly` }, txt);
        el.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        el.addEventListener("click", (ev) => { ev.stopPropagation(); this.sizeIt(k, id, v, at); });
        this.labels.push(this.host.vp.addLabel(el, toWorld(pl, at[0], at[1])));
      }
    }
    // constraint badges: every one (or, with them turned off, those on what's selected) — and always the ones
    // holding back a drag. Tap one to select just it: what it holds lights up and the banner says what it does.
    const sel = this.selection;
    const selPts = new Set<string>();
    for (const id of sel) { const e = this.ent(id); if (e) for (const p of this.entityPoints(e)) selPts.add(p); }
    const vp = this.host.vp;
    const passive = this.tool !== "select";
    const mid = this.sketchCenter();
    // what a badge mustn't cover: the sketch's points and dimension labels (and other badges, as they're placed)
    // (kept by 64 px square of the screen, each in every square it could matter in: a badge then asks one square, where
    // it used to ask every point, label and badge of the sketch — a few hundred thousand comparisons in a big one)
    const taken = new Map<number, { x: number; y: number; hw: number; hh: number }[]>();
    const cell = (x: number, y: number) => (Math.floor(x / 64) + 4096) * 8192 + Math.floor(y / 64) + 4096;
    const busy = { push: (b: { x: number; y: number; hw: number; hh: number }) => {
      if (!isFinite(b.x) || !isFinite(b.y)) return;
      for (let cx = Math.floor((b.x - b.hw - 11) / 64); cx <= Math.floor((b.x + b.hw + 11) / 64); cx++)
        for (let cy = Math.floor((b.y - b.hh - 11) / 64); cy <= Math.floor((b.y + b.hh + 11) / 64); cy++) {
          const k = (cx + 4096) * 8192 + cy + 4096, at = taken.get(k);
          if (at) at.push(b); else taken.set(k, [b]);
        }
    } };
    for (const p of this.sk.points) if (!isSystem(p.id) || p.id === ORIGIN) { const q = vp.worldToScreen(toWorld(pl, p.x, p.y)); busy.push({ x: q[0], y: q[1], hw: 6, hh: 6 }); }
    for (const c of this.sk.constraints) if (DIMENSIONAL.includes(c.type)) {
      const at = c.label && (c.label[0] !== 0 || c.label[1] !== 0) && c.type !== "hdistance" ? c.label : this.dimAnchor(c);
      const q = vp.worldToScreen(toWorld(pl, at[0], at[1])); busy.push({ x: q[0], y: q[1], hw: 26, hh: 12 });
    }
    const clear = (x: number, y: number) => !taken.get(cell(x, y))?.some((b) => Math.abs(b.x - x) < b.hw + 11 && Math.abs(b.y - y) < b.hh + 11);
    // the ones that matter most get their places first: holding a drag, then selected
    const rank = (c: SkConstraint) => (this.held?.cons.includes(c.id) ? 0 : sel.has(c.id) ? 1 : 2);
    for (const c of [...this.sk.constraints].sort((x, y) => rank(x) - rank(y))) {
      if (DIMENSIONAL.includes(c.type)) continue;
      const held = !!this.held?.cons.includes(c.id);
      const related = sel.has(c.id) || c.refs.some((r) => sel.has(r) || selPts.has(r));
      if (!this.showCons && !related && !held) continue;
      for (const spot of this.conSpots(c)) {
        const w = toWorld(pl, spot.at[0], spot.at[1]);
        const sp = vp.worldToScreen(w);
        // where it could go — beside a line, on the inside of the shape first (its dimension goes outside), then
        // outside, then further along; round a point, up and right first
        const tries: [number, number][] = [];
        const dl = spot.dir ? Math.hypot(spot.dir[0], spot.dir[1]) : 0;
        if (spot.dir && dl > 1e-9) {
          const a = vp.worldToScreen(toWorld(pl, spot.at[0] - spot.dir[0] / 2, spot.at[1] - spot.dir[1] / 2)), bb = vp.worldToScreen(toWorld(pl, spot.at[0] + spot.dir[0] / 2, spot.at[1] + spot.dir[1] / 2));
          const lenPx = Math.hypot(bb[0] - a[0], bb[1] - a[1]);
          // a line too short on screen to tell which it's on: no badge (zoom in, or select it, to see)
          if (lenPx < 26 && !held && !related) continue;
          let n: V2 = [-spot.dir[1] / dl, spot.dir[0] / dl];
          const toC = (mid[0] - spot.at[0]) * n[0] + (mid[1] - spot.at[1]) * n[1];
          if (toC < 0) n = [-n[0], -n[1]];
          const k = vp.pixelSize();
          const q = vp.worldToScreen(toWorld(pl, spot.at[0] + n[0] * k * 10, spot.at[1] + n[1] * k * 10));
          let nx = q[0] - sp[0], ny = q[1] - sp[1]; const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
          // a line through the middle of the sketch: just below (or right of) it
          if (Math.abs(toC) < 1e-9 && (ny < 0 || (Math.abs(ny) < 0.2 && nx < 0))) { nx = -nx; ny = -ny; }
          const ux = (bb[0] - a[0]) / (lenPx || 1), uy = (bb[1] - a[1]) / (lenPx || 1), s = Math.min(lenPx / 4, 34);
          for (const side of [1, -1]) tries.push([nx * 19 * side, ny * 19 * side]);
          for (const side of [1, -1]) for (const along of [s, -s]) tries.push([nx * 19 * side + ux * along, ny * 19 * side + uy * along]);
        } else tries.push([17, -17], [-17, -17], [17, 17], [-17, 17], [36, -17], [-36, -17]);
        let off = tries.find(([x, y]) => clear(sp[0] + x, sp[1] + y));
        // nowhere clear: it still shows if it matters just now; otherwise it waits till there's room (zoom in)
        if (!off) { if (!held && !related) continue; off = tries[0]; }
        busy.push({ x: sp[0] + off[0], y: sp[1] + off[1], hw: 10, hh: 10 });
        const el = h("button", { class: "con-badge" + (sel.has(c.id) ? " sel" : "") + (held ? " held" : "") + (passive ? " passive" : ""), title: `${this.conName(c)}: ${this.conSays(c)}`, "aria-label": this.conName(c) });
        el.append(badgeIcon(c.type));
        el.addEventListener("pointerdown", (e) => e.stopPropagation());
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          if (this.tool !== "select") return;
          this.clearHeld();
          if (e.shiftKey || e.ctrlKey || e.metaKey) { if (sel.has(c.id)) sel.delete(c.id); else sel.add(c.id); }
          else if (sel.size === 1 && sel.has(c.id)) sel.clear();
          else { sel.clear(); sel.add(c.id); }
          this.render(); this.host.changed();
        });
        this.labels.push(vp.addLabel(el, w, off));
      }
    }
    if ((this as any)._pillLbl && this.pill) { /* keep pill */ }
  }
  private badgeAnchor(id: string): V2 | null {
    const p = this.sk.points.find((x) => x.id === id); if (p) return [p.x, p.y];
    const e = this.ent(id); if (!e) return null;
    if (e.kind === "line") { const a = this.pv(e.p1), b = this.pv(e.p2); return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
    if (e.kind === "circle" || e.kind === "arc") { const c = this.pv(e.c); return [c[0] + e.r * 0.707, c[1] + e.r * 0.707]; }
    return null;
  }
  dimAnchor(c: SkConstraint): V2 {
    const [a, b] = c.refs;
    const off = this.host.vp.pixelSize() * 22;
    const ea = this.ent(a);
    if ((c.type === "diameter" || c.type === "radius") && ea && (ea.kind === "circle" || ea.kind === "arc")) {
      const cc = this.pv(ea.c); return [cc[0] + ea.r * 0.707 + off * 0.5, cc[1] + ea.r * 0.707 + off * 0.5];
    }
    if (ea?.kind === "line" && (!b || c.type === "hdistance" || c.type === "vdistance") && (c.type !== "angle")) {
      const p1 = this.pv(ea.p1), p2 = this.pv(ea.p2);
      const m: V2 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
      const len = d2(p1, p2) || 1;
      let nx = -(p2[1] - p1[1]) / len, ny = (p2[0] - p1[0]) / len;
      // push the label outward from the sketch center
      const ctr = this.sketchCenter();
      if ((m[0] - ctr[0]) * nx + (m[1] - ctr[1]) * ny < 0) { nx = -nx; ny = -ny; }
      return [m[0] + nx * off, m[1] + ny * off];
    }
    if (c.type === "angle" && ea?.kind === "line") {
      const eb = this.ent(b);
      const p = eb?.kind === "line" ? lineIntersection(this.pv(ea.p1), this.pv(ea.p2), this.pv(eb.p1), this.pv(eb.p2)) : null;
      const base = p ?? this.pv(ea.p1);
      return [base[0] + off * 1.5, base[1] + off * 1.5];
    }
    const pa = ea?.kind === "line" ? this.pv(ea.p1) : this.refPoint(a);
    const eb = b ? this.ent(b) : undefined;
    let pb = eb?.kind === "line" ? projectOnLine(pa, this.pv(eb.p1), this.pv(eb.p2)) : b ? this.refPoint(b) : pa;
    if (ea?.kind === "line" && c.type !== "hdistance" && c.type !== "vdistance" && !b) pb = this.pv(ea.p2);
    if (c.type === "hdistance") return [(pa[0] + pb[0]) / 2, Math.min(pa[1], pb[1]) - off];
    if (c.type === "vdistance") return [Math.max(pa[0], pb[0]) + off, (pa[1] + pb[1]) / 2];
    return [(pa[0] + pb[0]) / 2 + off * 0.4, (pa[1] + pb[1]) / 2 + off * 0.4];
  }
  private sketchCenter(): V2 {
    let sx = 0, sy = 0, n = 0;
    for (const p of this.sk.points) if (!isSystem(p.id)) { sx += p.x; sy += p.y; n++; }
    return n ? [sx / n, sy / n] : [0, 0];
  }
  private clearLabels() { for (const l of this.labels) l.remove(); this.labels = []; }

  private renderPreview(touch: boolean) {
    this.previewGroup.clear();
    const cur = this.cursor; if (!cur) return;
    const segs: number[] = [];
    const push = (a: V2, b: V2) => segs.push(a[0], a[1], 0, b[0], b[1], 0);
    const circ = (c: V2, r: number, a0 = 0, sw = Math.PI * 2) => { const n = 72; let prev: V2 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)]; for (let i = 1; i <= n; i++) { const a = a0 + sw * i / n; const p: V2 = [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]; push(prev, p); prev = p; } };
    let p = cur.p;
    const hv: Lineup = cur.line ?? null;
    const t = this.tool;
    // while a shape is pending its last click is fixed: draw from the stored points
    const pts = this.pending && t !== "line" ? this.pts.slice(0, -1) : this.pts;
    if (this.pending && t !== "line" && pts.length) p = this.pts[this.pts.length - 1];
    if (t === "line" && this.arcDrag && this.lastPointId && this.lastLineId) {
      const from = this.endTangent(this.lastPointId, this.lastLineId);
      const g = from ? tangentArc(this.pv(from.pid), from.dir, p) : null;
      if (g) circ(g.c, g.r, g.a0, g.sw); else push(this.pv(this.lastPointId), p);
    } else if (t === "line" && (pts.length || this.lastPointId)) {
      const a = this.lastPointId ? this.pv(this.lastPointId) : pts[0];
      push(a, p);
    } else if ((t === "rect") && pts.length === 1) {
      const a = pts[0]; push(a, [p[0], a[1]]); push([p[0], a[1]], p); push(p, [a[0], p[1]]); push([a[0], p[1]], a);
    } else if (t === "rectCenter" && pts.length === 1) {
      const c = pts[0]; const dx = p[0] - c[0], dy = p[1] - c[1];
      const q = [[c[0] - dx, c[1] - dy], [c[0] + dx, c[1] - dy], [c[0] + dx, c[1] + dy], [c[0] - dx, c[1] + dy]] as V2[];
      for (let i = 0; i < 4; i++) push(q[i], q[(i + 1) % 4]);
    } else if ((t === "circle") && pts.length === 1) circ(pts[0], d2(pts[0], p));
    else if (t === "polygon" && pts.length === 1) {
      const c = pts[0], R0 = d2(c, p), a0 = Math.atan2(p[1] - c[1], p[0] - c[0]), n = this.polySides;
      for (let i = 0; i < n; i++) push([c[0] + R0 * Math.cos(a0 + 2 * Math.PI * i / n), c[1] + R0 * Math.sin(a0 + 2 * Math.PI * i / n)], [c[0] + R0 * Math.cos(a0 + 2 * Math.PI * (i + 1) / n), c[1] + R0 * Math.sin(a0 + 2 * Math.PI * (i + 1) / n)]);
    } else if (t === "arc") {
      if (pts.length === 1) push(pts[0], p);
      if (pts.length === 2) {
        const cc = circumcenter(pts[0], pts[1], p);
        if (cc) {
          const r = d2(cc, pts[0]);
          const a0 = Math.atan2(pts[0][1] - cc[1], pts[0][0] - cc[0]), a1 = Math.atan2(pts[1][1] - cc[1], pts[1][0] - cc[0]), am = Math.atan2(p[1] - cc[1], p[0] - cc[0]);
          const ccw = angleInArc(am, a0, a1);
          if (ccw) circ(cc, r, a0, normAngle(a1 - a0)); else circ(cc, r, a1, normAngle(a0 - a1));
        }
      }
    } else if (isVariant(t)) {
      this.trackSweep(t, pts, p);
      for (const poly of shapePreview(t, pts, p, this.shapeCtx())) for (let i = 0; i + 1 < poly.length; i++) push(poly[i], poly[i + 1]);
    } else if (t === "arcTangent" && pts.length === 1) {
      const from = this.ptSnaps[0]?.ref ? this.endTangentAny(this.ptSnaps[0].ref) : null;
      const g = from ? tangentArc(this.pv(from.pid), from.dir, p) : null;
      if (g) circ(g.c, g.r, g.a0, g.sw); else push(pts[0], p);
    } else if (t === "spline" && pts.length) {
      const all = [...pts, p].filter((q, i, a) => i === 0 || d2(q, a[i - 1]) > 1e-9);
      const cp = this.toolId === "splineCP";
      const poly = splinePoly(spanBeziers(all, false, cp), 20);
      for (let i = 0; i + 1 < poly.length; i++) push(poly[i], poly[i + 1]);
      if (cp) for (let i = 0; i + 1 < all.length; i++) push(all[i], all[i + 1]);
      const k = 4 * this.host.vp.pixelSize();
      for (const q of pts) { push([q[0] - k, q[1] - k], [q[0] + k, q[1] + k]); push([q[0] - k, q[1] + k], [q[0] + k, q[1] - k]); }
    } else if (t === "slot") {
      if (pts.length === 1) push(pts[0], p);
      if (pts.length === 2) {
        const [a, b] = pts; const len = d2(a, b) || 1; const n: V2 = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
        const r = Math.abs((p[0] - a[0]) * n[0] + (p[1] - a[1]) * n[1]);
        push([a[0] + n[0] * r, a[1] + n[1] * r], [b[0] + n[0] * r, b[1] + n[1] * r]); push([a[0] - n[0] * r, a[1] - n[1] * r], [b[0] - n[0] * r, b[1] - n[1] * r]);
        const ang = Math.atan2(n[1], n[0]); circ(b, r, ang - Math.PI, Math.PI); circ(a, r, ang, Math.PI);
      }
    }
    if (segs.length) this.previewGroup.add(this.segObj(segs, COL.pending, 2));
    this.drawSnap(cur, p, hv, touch);
    // what it's snapped to, in words, by the finger (the first point's tag says it with its X and Y)
    if (this.coordTag) this.hideSnapTag(); else this.showSnapTag(p, this.snapName(cur), touch);
    if (this.pill) this.updatePill();
    this.host.vp.requestRender();
  }
  /**
   * The snap, drawn: a mark for what it is (a square on an end, a triangle on a middle, a cross where lines cross, a
   * diamond on a quadrant, a ring on a centre…), what it refers to lit up (the line it runs parallel to, the circle
   * it touches, the line as long as it), dashed guides from the points it lines up with, and the direction it runs.
   */
  private drawSnap(cur: Snap, p: V2, hv: Lineup, touch: boolean, into: THREE.Group = this.previewGroup) {
    const ps = this.host.vp.pixelSize();
    const S = (touch ? 16 : 9) * ps;
    const live = cur.kind !== "free" && cur.kind !== "grid";
    const col = 0x2e8c86, soft = this.dark ? 0x7fd6cf : 0x2e8c86;
    // the crosshair
    into.add(this.segObj([p[0] - S, p[1], 0, p[0] + S, p[1], 0, p[0], p[1] - S, 0, p[0], p[1] + S, 0], live ? col : 0x6f8291, live ? 1.6 : 1.2));
    const g: number[] = [];
    const seg = (a: V2, b: V2) => g.push(a[0], a[1], 0, b[0], b[1], 0);
    const poly = (q: V2[], closed = true) => { for (let i = 0; i + 1 < q.length; i++) seg(q[i], q[i + 1]); if (closed && q.length > 2) seg(q[q.length - 1], q[0]); };
    const ring = (c: V2, r: number, n = 24) => poly(Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos((2 * Math.PI * i) / n), c[1] + r * Math.sin((2 * Math.PI * i) / n)] as V2));
    const r = 7.5 * ps * (touch ? 1.3 : 1);
    const k = cur.kind === "model" ? (cur.mkind === "center" ? "center" : cur.mkind === "mid" ? "mid" : cur.mkind === "face" ? "face" : "end")
      : cur.kind === "point" ? (cur.role === "center" || cur.role === "origin" ? "center" : "end") : cur.kind;
    switch (k) {
      case "end": poly([[p[0] - r, p[1] - r], [p[0] + r, p[1] - r], [p[0] + r, p[1] + r], [p[0] - r, p[1] + r]]); break;
      case "center": ring(p, r); ring(p, r * 0.25, 8); break;
      case "face": ring(p, r); break;
      case "mid": poly([[p[0], p[1] + r * 1.15], [p[0] - r, p[1] - r * 0.7], [p[0] + r, p[1] - r * 0.7]]); break;
      case "int": seg([p[0] - r, p[1] - r], [p[0] + r, p[1] + r]); seg([p[0] - r, p[1] + r], [p[0] + r, p[1] - r]); break;
      case "quad": poly([[p[0], p[1] + r * 1.2], [p[0] + r * 1.2, p[1]], [p[0], p[1] - r * 1.2], [p[0] - r * 1.2, p[1]]]); break;
      case "tan": ring([p[0], p[1] + r * 0.6], r * 0.6, 16); seg([p[0] - r * 1.2, p[1]], [p[0] + r * 1.2, p[1]]); break;
      case "perp": seg([p[0] - r, p[1] - r], [p[0] + r, p[1] - r]); seg([p[0], p[1] - r], [p[0], p[1] + r]); break;
      case "on": case "ext": case "edge": seg([p[0] - r, p[1] - r], [p[0] + r, p[1] + r]); seg([p[0] - r * 0.4, p[1] + r * 0.4], [p[0] + r * 0.4, p[1] - r * 0.4]); break;
    }
    if (g.length) into.add(this.segObj(g, col, 2.6));
    // what it refers to, lit up
    const lit: string[] = [];
    if (cur.kind !== "point" && cur.kind !== "mid" && cur.entity && !isSystem(cur.entity)) lit.push(cur.entity);
    if (cur.entity2 && !isSystem(cur.entity2)) lit.push(cur.entity2);
    if (hv?.ref && (hv.dir === "par" || hv.dir === "perp" || hv.dir === "tan" || hv.dir === "p")) lit.push(hv.ref);
    if (cur.equal) lit.push(cur.equal);
    const hl: number[] = [];
    for (const id of new Set(lit)) { const e = this.ent(id); if (e) hl.push(...this.entitySegs(e)); }
    if (cur.edge) for (let i = 0; i + 1 < cur.edge.length; i++) hl.push(cur.edge[i][0], cur.edge[i][1], 0, cur.edge[i + 1][0], cur.edge[i + 1][1], 0);
    if (hl.length) into.add(this.segObj(hl, soft, 3.2, false, 0.45));
    // a tick on each of two equal lines
    if (cur.equal && this.ent(cur.equal)?.kind === "line" && hv) {
      const e = this.ent(cur.equal) as Extract<SkEntity, { kind: "line" }>;
      const tick = (a: V2, b: V2) => { const m: V2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], l = d2(a, b) || 1, n: V2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l], h2 = 5 * ps; return [m[0] - n[0] * h2, m[1] - n[1] * h2, 0, m[0] + n[0] * h2, m[1] + n[1] * h2, 0]; };
      into.add(this.segObj([...tick(this.pv(e.p1), this.pv(e.p2)), ...tick(hv.from, p)], col, 2));
    }
    // guides from what it lines up with, dashed
    const gd: number[] = [];
    for (const gu of cur.guides ?? []) {
      const u: V2 = [gu.b[0] - gu.a[0], gu.b[1] - gu.a[1]], l = Math.hypot(u[0], u[1]); if (l < 1e-9) continue;
      const over = 12 * ps; // (a little past the point)
      gd.push(gu.a[0], gu.a[1], 0, gu.b[0] + (u[0] / l) * over, gu.b[1] + (u[1] / l) * over, 0);
      // the point it lines up with, marked
      const m = 3.5 * ps; gd.push(gu.a[0] - m, gu.a[1] - m, 0, gu.a[0] + m, gu.a[1] + m, 0, gu.a[0] - m, gu.a[1] + m, 0, gu.a[0] + m, gu.a[1] - m, 0);
    }
    if (gd.length) into.add(this.segObj(gd, soft, 1.2, true, 0.85));
    // the direction it runs
    if (hv) {
      const L = this.host.vp.distance * 4, a = hv.from, u = hv.u;
      into.add(this.segObj([a[0] - u[0] * L, a[1] - u[1] * L, 0, a[0] + u[0] * L, a[1] + u[1] * L, 0], col, 1, true, 0.6));
    }
  }
  private updateGrid() {
    if (!this.active) return;
    this.gridGroup.clear();
    const step = this.gridStep();
    const vp = this.host.vp;
    const center = toLocal(this.sk.plane, vp.target.toArray() as Vec3);
    const half = vp.distance * 2.2;
    const n = Math.min(400, Math.ceil(half / step));
    const minor: number[] = [], major: number[] = [];
    const cx = Math.round(center[0] / step), cy = Math.round(center[1] / step);
    for (let i = -n; i <= n; i++) {
      const x = (cx + i) * step, y = (cy + i) * step;
      const isMajX = Math.round(x / step) % 5 === 0, isMajY = Math.round(y / step) % 5 === 0;
      (isMajX ? major : minor).push(x, (cy - n) * step, 0, x, (cy + n) * step, 0);
      (isMajY ? major : minor).push((cx - n) * step, y, 0, (cx + n) * step, y, 0);
    }
    const dark = document.documentElement.dataset.theme === "dark";
    const mk = (arr: number[], col: string, op: number) => {
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: op, depthTest: false, depthWrite: false }));
      l.renderOrder = 1; l.userData.noFit = true; return l;
    };
    this.gridGroup.add(mk(minor, dark ? "#3b4650" : "#9fb0bb", 0.35), mk(major, dark ? "#56636e" : "#7f939f", 0.55));
    vp.requestRender();
  }
}

// -------------------------------------------------------------- static display (non-editing)
/** Builds a viewport object for a finished sketch: curves + pickable profile fills. */
export function buildSketchDisplay(sk: SketchFeature, opts: { showFills: boolean; highlightSeeds?: V2[]; resolution: [number, number]; dark: boolean }): THREE.Group {
  const g = new THREE.Group();
  const pl = sk.plane;
  const x = new THREE.Vector3(...pl.xDir), n = new THREE.Vector3(...pl.normal), y = new THREE.Vector3().crossVectors(n, x);
  g.matrixAutoUpdate = false;
  g.matrix.makeBasis(x, y, n).setPosition(...pl.origin);
  const P = new Map(sk.points.map((p) => [p.id, [p.x, p.y] as V2]));
  const segs: number[] = [], cons: number[] = [];
  for (const e of sk.entities) {
    if (isSystem(e.id) || e.kind === "point") continue;
    const arr = e.construction ? cons : segs;
    const push = (a: V2, b: V2) => arr.push(a[0], a[1], 0, b[0], b[1], 0);
    if (e.kind === "line") push(P.get(e.p1)!, P.get(e.p2)!);
    else if (e.kind === "spline" || e.kind === "ellipse") arr.push(...segsOf(sk, e));
    else {
      const c = P.get(e.c)!;
      let a0 = 0, sw = Math.PI * 2;
      if (e.kind === "arc") { const s = P.get(e.s)!, en = P.get(e.e)!; a0 = Math.atan2(s[1] - c[1], s[0] - c[0]); sw = normAngle(Math.atan2(en[1] - c[1], en[0] - c[0]) - a0) || Math.PI * 2; }
      const k = 64; let prev: V2 = [c[0] + e.r * Math.cos(a0), c[1] + e.r * Math.sin(a0)];
      for (let i = 1; i <= k; i++) { const a = a0 + sw * i / k; const p: V2 = [c[0] + e.r * Math.cos(a), c[1] + e.r * Math.sin(a)]; push(prev, p); prev = p; }
    }
  }
  const mk = (arr: number[], color: number, w: number, op = 1) => {
    const lg = new LineSegmentsGeometry().setPositions(arr);
    const m = new LineMaterial({ color, linewidth: w, transparent: true, opacity: op, depthTest: true });
    m.resolution.set(...opts.resolution);
    const l = new LineSegments2(lg, m); l.raycast = () => {}; l.renderOrder = 5; return l;
  };
  // (tagged so the model can light a whole sketch up when it's picked or under the pointer)
  if (segs.length) { const l = mk(segs, opts.dark ? 0xe8edf0 : 0x1f2933, 1.8); l.userData = { lines: true, color: opts.dark ? 0xe8edf0 : 0x1f2933, width: 1.8 }; g.add(l); }
  if (cons.length) { const l = mk(cons, 0x6f8291, 1, 0.5); l.userData = { lines: true, color: 0x6f8291, width: 1 }; g.add(l); }
  if (opts.showFills) {
    const regions = findRegions(sk);
    for (const r of regions) {
      const shape = new THREE.Shape(r.outer.poly.map((p) => new THREE.Vector2(p[0], p[1])));
      for (const hh of r.holes) shape.holes.push(new THREE.Path(hh.poly.map((p) => new THREE.Vector2(p[0], p[1]))));
      const hl = opts.highlightSeeds?.some((s) => pointInRegion(s, r));
      // depth-tested (nudged forward so it wins over a face it lies on) — profiles never show through the part
      const m = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: hl ? 0xf2b33d : 0x2e8c86, transparent: true, opacity: hl ? 0.4 : 0.18, depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, side: THREE.DoubleSide }));
      m.renderOrder = 6;
      m.userData = { sketch: sk.id, region: r };
      g.add(m);
    }
  }
  g.userData = { sketch: sk.id };
  return g;
}

// -------------------------------------------------------------- math helpers
/** line-segment soup for one entity (sketch plane coordinates, z = 0) */
export function segsOf(sk: SketchFeature, e: SkEntity, byId?: Map<string, SkPoint>): number[] {
  const out: number[] = [];
  const P = (id: string): V2 => { const p = (byId ? byId.get(id) : sk.points.find((q) => q.id === id))!; return [p.x, p.y]; };
  const push = (a: V2, b: V2) => out.push(a[0], a[1], 0, b[0], b[1], 0);
  if (e.kind === "line") push(P(e.p1), P(e.p2));
  else if (e.kind === "spline" || e.kind === "ellipse") {
    const poly = splinePoly(curveBeziers(e, P)?.bs ?? [], 24);
    for (let i = 0; i + 1 < poly.length; i++) push(poly[i], poly[i + 1]);
  } else if (e.kind === "circle" || e.kind === "arc") {
    const c = P(e.c);
    let a0 = 0, sw = Math.PI * 2;
    if (e.kind === "arc") { const s = P(e.s), en = P(e.e); a0 = Math.atan2(s[1] - c[1], s[0] - c[0]); sw = normAngle(Math.atan2(en[1] - c[1], en[0] - c[0]) - a0) || Math.PI * 2; }
    const n = Math.max(12, Math.ceil(sw / (Math.PI * 2) * 96));
    let prev: V2 = [c[0] + e.r * Math.cos(a0), c[1] + e.r * Math.sin(a0)];
    for (let i = 1; i <= n; i++) { const a = a0 + (sw * i) / n; const p: V2 = [c[0] + e.r * Math.cos(a), c[1] + e.r * Math.sin(a)]; push(prev, p); prev = p; }
  }
  return out;
}

/**
 * The arc leaving P heading along T (a unit direction) that ends at Q: its centre, radius, and its span anticlockwise
 * (from a0 by sw); `ccw` when it turns left (runs P → Q anticlockwise). Null when Q is straight on.
 */
function tangentArc(P: V2, T: V2, Q: V2): { c: V2; r: number; a0: number; sw: number; ccw: boolean } | null {
  const d: V2 = [Q[0] - P[0], Q[1] - P[1]], N: V2 = [-T[1], T[0]];
  const den = 2 * (d[0] * N[0] + d[1] * N[1]), L2 = d[0] * d[0] + d[1] * d[1];
  if (Math.abs(den) < 1e-6 * Math.sqrt(L2) || L2 < 1e-18) return null;
  const r = L2 / den, c: V2 = [P[0] + N[0] * r, P[1] + N[1] * r];
  const aP = Math.atan2(P[1] - c[1], P[0] - c[0]), aQ = Math.atan2(Q[1] - c[1], Q[0] - c[0]);
  return r > 0 ? { c, r, a0: aP, sw: normAngle(aQ - aP) || 2 * Math.PI, ccw: true } : { c, r: -r, a0: aQ, sw: normAngle(aP - aQ) || 2 * Math.PI, ccw: false };
}
function circumcenter(a: V2, b: V2, c: V2): V2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}
function lineAngle(s: Sketcher, e: SkEntity): number {
  if (e.kind !== "line") return 0;
  const a = s.pt(e.p1), b = s.pt(e.p2);
  return Math.atan2(b.y - a.y, b.x - a.x);
}
function distToLine(p: V2, a: V2, b: V2) {
  const l = d2(a, b) || 1e-9;
  return Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / l;
}
function projectOnLine(p: V2, a: V2, b: V2): V2 {
  const vx = b[0] - a[0], vy = b[1] - a[1]; const t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / (vx * vx + vy * vy || 1e-9);
  return [a[0] + vx * t, a[1] + vy * t];
}
function lineIntersection(a: V2, b: V2, c: V2, d: V2): V2 | null {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0]; if (Math.abs(den) < 1e-12) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  return [a[0] + r[0] * t, a[1] + r[1] * t];
}
function intersectLineWith(s: Sketcher, a: V2, b: V2, o: SkEntity): number[] {
  const out: number[] = [];
  const P = (id: string): V2 => { const p = s.pt(id); return [p.x, p.y]; };
  if (o.kind === "line") {
    const c = P(o.p1), d = P(o.p2);
    const r = [b[0] - a[0], b[1] - a[1]], q = [d[0] - c[0], d[1] - c[1]];
    const den = r[0] * q[1] - r[1] * q[0]; if (Math.abs(den) < 1e-12) return out;
    const t = ((c[0] - a[0]) * q[1] - (c[1] - a[1]) * q[0]) / den;
    const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
    if (u >= -1e-9 && u <= 1 + 1e-9) out.push(t);
  } else if (o.kind === "circle" || o.kind === "arc") {
    const c = P(o.c);
    const dx = b[0] - a[0], dy = b[1] - a[1], fx = a[0] - c[0], fy = a[1] - c[1];
    const A = dx * dx + dy * dy, B = 2 * (fx * dx + fy * dy), Cc = fx * fx + fy * fy - o.r * o.r;
    const disc = B * B - 4 * A * Cc; if (disc < 0) return out;
    for (const t of [(-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A)]) {
      if (o.kind === "arc") {
        const px = a[0] + dx * t, py = a[1] + dy * t;
        const ang = Math.atan2(py - c[1], px - c[0]);
        const a0 = Math.atan2(s.pt(o.s).y - c[1], s.pt(o.s).x - c[0]), a1 = Math.atan2(s.pt(o.e).y - c[1], s.pt(o.e).x - c[0]);
        if (!angleInArc(ang, a0, a1)) continue;
      }
      out.push(t);
    }
  }
  return out;
}
let _dot: THREE.Texture | null = null;
/** a constraint's badge icon: its chip icon, drawn bolder to read at badge size (Lock as a padlock) */
function badgeIcon(t: SkConstraintType): SVGSVGElement {
  let made = _badges.get(t);
  if (!made) {
    // parsed once for each kind and copied after that: a sketch can show hundreds, redrawn on every move of a drag
    const wrap = document.createElement("div");
    const name = t === "fix" ? "lock" : t;
    wrap.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ICONS.dot}</svg>`;
    made = wrap.firstChild as SVGSVGElement; _badges.set(t, made);
  }
  return made.cloneNode(true) as SVGSVGElement;
}
const _badges = new Map<string, SVGSVGElement>();
function dotTexture() {
  if (_dot) return _dot;
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const g = c.getContext("2d")!; g.fillStyle = "#fff"; g.beginPath(); g.arc(16, 16, 14, 0, Math.PI * 2); g.fill();
  _dot = new THREE.CanvasTexture(c); return _dot;
}
