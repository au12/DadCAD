// 3D viewport: rendering, touch-first camera navigation, picking, highlighting, section view.
import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { BodyMesh } from "../kernel/engine";
import type { ConstructGeom, PlaneDef, V2, Vec3 } from "../core/types";
import type { HandleLayer } from "./handles";
import type { GizmoLayer } from "./gizmo";
import { layoutPills } from "./pills";
import { ControlRoom } from "./controls";
import { sliceMesh } from "./section";
import { overhangColors } from "./print";
import { orbitStep, tableOf, viewOf } from "./turntable";
import { capture } from "../ui/dom";

/** "surface": like "plane", but round (cylindrical) faces count too — for things that can wrap round them */
/** `line`: straight / round edges, round faces and construction axes; `point`: corners, edges and construction points */
/** "pushFace": a face Push/Pull can move, flat or round */
export type PickFilter = "none" | "any" | "face" | "planarFace" | "pushFace" | "edge" | "body" | "plane" | "surface" | "profile" | "cylFace" | "line" | "point";

export type Pick =
  | { kind: "face"; body: string; index: number; point: Vec3; normal: Vec3; faceType: string }
  | { kind: "edge"; body: string; index: number; point: Vec3 }
  | { kind: "body"; body: string; point: Vec3 }
  | { kind: "stdPlane"; name: "XY" | "XZ" | "YZ"; point: Vec3 }
  | { kind: "profile"; sketch: string; seed: V2; point: Vec3 }
  /** a sketch as a whole (one of its lines or curves was picked, not a shape it encloses) */
  | { kind: "sketch"; sketch: string; point: Vec3 }
  /** a construction plane, axis or point */
  | { kind: "construct"; id: string; shape: "plane" | "axis" | "point"; point: Vec3 }
  /** a corner of a body */
  | { kind: "vertex"; body: string; point: Vec3 };

/** do two picks name one thing? */
export function samePick(a: Pick, b: Pick) {
  if (a.kind !== b.kind) return false;
  if (a.kind === "profile") return a.sketch === (b as any).sketch && Math.hypot(a.seed[0] - (b as any).seed[0], a.seed[1] - (b as any).seed[1]) < 1e-6;
  if (a.kind === "face" || a.kind === "edge") return a.body === (b as any).body && a.index === (b as any).index;
  if (a.kind === "body") return a.body === (b as any).body;
  if (a.kind === "stdPlane") return a.name === (b as any).name;
  if (a.kind === "sketch") return a.sketch === (b as any).sketch;
  if (a.kind === "construct") return a.id === (b as any).id;
  if (a.kind === "vertex") return a.body === (b as any).body && Math.hypot(a.point[0] - (b as any).point[0], a.point[1] - (b as any).point[1], a.point[2] - (b as any).point[2]) < 1e-6;
  return false;
}

export interface InputHandler {
  /** return true to consume the gesture */
  down?(e: PointerEvent): boolean;
  move?(e: PointerEvent): void;
  up?(e: PointerEvent): void;
  hover?(e: PointerEvent): void;
  cancel?(): void;
}

export interface BodyVisual { color: string; visible: boolean; ghost?: boolean; /** a reference body: ghosted, its edges dashed-looking (fainter) */ reference?: boolean }

interface BodyObj {
  id: string; mesh: BodyMesh; group: THREE.Group; solid: THREE.Mesh; edges: THREE.LineSegments;
  /** quick-look thread / knurl lines drawn on the surface */
  cosmetic?: THREE.LineSegments;
  /** striped copy of the surface, only on bodies that overlap an earlier one (see rankDepth) */
  zebra?: THREE.Mesh;
}

/** the starting / Home view: true isometric (equal angles to X, Y and Z), seen from front-right-above */
export const HOME_VIEW: Vec3 = [1, -1, 1];

/** shared by every zebra material: stripe width follows the zoom so stripes stay ~10 px wide */
const ZEBRA_PERIOD = { value: 4 };
/** layer lines (print check), shared by every body material: height 0 = off; every `step`-th layer when zoomed out */
const LAYERS = { h: { value: 0 }, base: { value: 0 }, step: { value: 1 } };

const C = {
  bgTop: new THREE.Color("#eef2f3"), bgBottom: new THREE.Color("#cfd8de"),
  bgTopDark: new THREE.Color("#2a333b"), bgBottomDark: new THREE.Color("#161c21"),
  edge: new THREE.Color("#26323b"), edgeDark: new THREE.Color("#0c1014"),
  hover: new THREE.Color("#f2b33d"), select: new THREE.Color("#f2b33d"),
  cap: new THREE.Color("#c8473f"),
  construct: new THREE.Color("#8a63d2"),
  guide: new THREE.Color("#e0663a"),
};

export class Viewport {
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  persp: THREE.PerspectiveCamera;
  ortho: THREE.OrthographicCamera;
  camera: THREE.Camera;
  isOrtho = false;
  target = new THREE.Vector3(0, 0, 0);
  distance = 150;
  readonly bodiesGroup = new THREE.Group();
  readonly sketchGroup = new THREE.Group();
  readonly overlayGroup = new THREE.Group();
  readonly helpers = new THREE.Group();
  private planesGroup = new THREE.Group();
  /** construction planes, axes and points */
  private constructGroup = new THREE.Group();
  private grid = new THREE.Group();
  private bodies = new Map<string, BodyObj>();
  private hoverObj: THREE.Object3D | null = null;
  private selObjs: THREE.Object3D[] = [];
  private labels = new Set<{ el: HTMLElement; pos: THREE.Vector3; offset?: [number, number] }>();
  private labelLayer: HTMLElement;
  private needsRender = true;
  private anim: { t0: number; dur: number; from: CamState; to: CamState } | null = null;
  private pointers = new Map<number, { x: number; y: number; sx: number; sy: number; t: number; type: string; button: number }>();
  private gesture: "none" | "orbit" | "pan" | "pinch" | "handler" | "tapCandidate" = "none";
  /** a two-finger gesture under way: how far apart the fingers last were, and the point of the model (or of the
   *  plane through the middle of the view) they took hold of — it stays under the middle of the two fingers */
  private pinch: { d: number; anchor: THREE.Vector3 } | null = null;
  handler: InputHandler | null = null;
  /** drag arrows for the feature being edited (set up by the app) */
  handles: HandleLayer | null = null;
  /** where the controls on the model are this frame (see controls.ts) */
  readonly room = new ControlRoom();
  gizmo: GizmoLayer | null = null;
  filter: PickFilter = "any";
  rotateEnabled = true;
  onTap: (p: Pick | null, e: PointerEvent) => void = () => {};
  onLongPress: (p: Pick | null, e: PointerEvent) => void = () => {};
  onHover: (p: Pick | null, e?: PointerEvent) => void = () => {};
  onCameraChange: () => void = () => {};
  /** extra pick candidates (profiles) supplied by the app */
  profilePicker: ((ray: THREE.Ray) => Pick | null) | null = null;
  /** sketch regions the plain "any" pick can land on (model mode): they sit in front of the faces they're drawn on */
  regionPicker: ((ray: THREE.Ray) => Pick | null) | null = null;
  section: { normal: Vec3; offset: number } | null = null;
  private clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private dark = false;
  private bgTex: THREE.CanvasTexture;
  private longTimer: number | null = null;
  private viewCube!: ViewCube;

  constructor(el: HTMLElement) {
    this.el = el;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "vp-canvas";
    el.append(this.canvas);
    this.labelLayer = document.createElement("div");
    this.labelLayer.className = "vp-labels";
    el.append(this.labelLayer);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, stencil: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.localClippingEnabled = true;
    this.persp = new THREE.PerspectiveCamera(35, 1, 0.1, 100000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    for (const c of [this.persp, this.ortho]) c.up.set(0, 0, 1);
    this.camera = this.persp;
    this.bgTex = this.makeBg();
    this.scene.background = this.bgTex;

    const hemi = new THREE.HemisphereLight(0xffffff, 0x8c9aa6, 1.6);
    hemi.position.set(0, 0, 1);
    this.scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(0.6, -0.4, 1);
    this.persp.add(key); this.ortho.add(key.clone());
    this.scene.add(this.persp, this.ortho);
    this.scene.add(this.helpers, this.bodiesGroup, this.sketchGroup, this.constructGroup, this.overlayGroup);
    this.helpers.add(this.grid, this.buildVol, this.planesGroup);
    this.buildGrid(10);
    this.buildVolume();
    this.buildPlanes();
    this.planesGroup.visible = false;

    { const S = Viewport.PLANE_SIZE / 2; this.setView(HOME_VIEW, [0, 0, 1], false, [S, S, S], 140); } // until the first real fit
    this.resize();
    new ResizeObserver(() => this.resize()).observe(el);
    this.bindInput();
    this.viewCube = new ViewCube(this);
    // a phone can take the view's drawing surface away while DadCAD is in the background (or short of memory) and give
    // it back later: three.js rebuilds what it needs, but nothing drew again until the view was touched — the screen
    // stayed blank. Draw as soon as it's back, and whenever the page is shown again.
    for (const c of [this.canvas, this.viewCube.canvas]) c.addEventListener("webglcontextrestored", () => this.requestRender());
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") this.requestRender(); });
    this.wake();
  }

  // ------------------------------------------------------------------ setup
  private makeBg() {
    const c = document.createElement("canvas"); c.width = 2; c.height = 256;
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.paintBg(c);
    return tex;
  }
  private paintBg(c: HTMLCanvasElement) {
    const g = c.getContext("2d")!;
    const grd = g.createLinearGradient(0, 0, 0, 256);
    grd.addColorStop(0, "#" + (this.dark ? C.bgTopDark : C.bgTop).getHexString());
    grd.addColorStop(1, "#" + (this.dark ? C.bgBottomDark : C.bgBottom).getHexString());
    g.fillStyle = grd; g.fillRect(0, 0, 2, 256);
  }
  setDark(dark: boolean) {
    this.dark = dark;
    this.viewCube?.paintFaces(dark); this.viewCube?.render();
    this.paintBg(this.bgTex.image as HTMLCanvasElement);
    this.bgTex.needsUpdate = true;
    for (const b of this.bodies.values()) {
      (b.edges.material as THREE.LineBasicMaterial).color.copy(dark ? C.edgeDark : C.edge);
      if (b.cosmetic) (b.cosmetic.material as THREE.LineBasicMaterial).color.copy(dark ? C.edgeDark : C.edge);
    }
    this.buildGrid(this.gridStep);
    this.buildVolume();
    this.requestRender();
  }

  private gridStep = 10;
  /** the printer's build volume (mm, X × Y × Z): the floor grid covers its bed, centred on the origin */
  private bed: [number, number, number] = [256, 256, 256];
  private volumeOn = false;
  private buildVol = new THREE.Group();
  /** the printer's bed changed (Settings → Printer & bed): the floor grid and the build volume follow it */
  setBed(bed: [number, number, number]) {
    if (bed.every((v, i) => v === this.bed[i])) return;
    this.bed = [...bed] as [number, number, number];
    this.buildGrid(this.gridStep);
    this.buildVolume();
  }
  buildGrid(step: number) {
    this.gridStep = step;
    for (const o of [...this.grid.children]) { this.grid.remove(o); disposeObj(o); }
    // the bed, centred on the origin: lines every `step` out from the origin, a heavier one every five, and the
    // bed's edge drawn whole wherever it falls between them
    const [w, d] = this.bed;
    const x0 = -w / 2, x1 = w / 2, y0 = -d / 2, y1 = d / 2;
    const ticks = (lo: number, hi: number, s: number) => { const out: number[] = []; for (let k = Math.ceil(lo / s - 1e-9); k * s <= hi + 1e-9; k++) out.push(k * s); return out; };
    const mk = (s: number, col: string, op: number, skip = 0) => {
      const pts: number[] = [];
      for (const x of ticks(x0, x1, s)) if (!skip || Math.abs(x / skip - Math.round(x / skip)) > 1e-9) pts.push(x, y0, 0, x, y1, 0);
      for (const y of ticks(y0, y1, s)) if (!skip || Math.abs(y / skip - Math.round(y / skip)) > 1e-9) pts.push(x0, y, 0, x1, y, 0);
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
      return new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: op, depthWrite: false }));
    };
    const minor = this.dark ? "#3b4650" : "#9fb0bb";
    const major = this.dark ? "#56636e" : "#7f939f";
    this.grid.add(mk(step, minor, 0.22, step * 5), mk(step * 5, major, 0.45));
    {
      const g = new THREE.BufferGeometry().setFromPoints([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
      this.grid.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: major, transparent: true, opacity: 0.75, depthWrite: false })));
    }
    const axis = (a: Vec3, col: string) => {
      const [lo, hi] = a[0] ? [x0, x1] : [y0, y1];
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...a).multiplyScalar(lo), new THREE.Vector3(...a).multiplyScalar(hi)]);
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.7 }));
      l.renderOrder = -1; return l;
    };
    this.grid.add(axis([1, 0, 0], "#c8473f"), axis([0, 1, 0], "#3f9a4c"));
    this.grid.renderOrder = -2;
    this.requestRender();
  }
  /**
   * The build volume: the printer's whole printable space as a lightly shaded box standing on the bed. Only its far
   * walls are tinted (the side away from the eye), so it never veils the part in front; its edges are drawn faintly.
   * Never picked, never framed, left out of product shots (it lives with the grid in `helpers`).
   */
  private buildVolume() {
    for (const o of [...this.buildVol.children]) { this.buildVol.remove(o); disposeObj(o); }
    const [w, d, hgt] = this.bed;
    const box = new THREE.BoxGeometry(w, d, hgt);
    box.translate(0, 0, hgt / 2);
    const tint = this.dark ? "#9fb6c8" : "#3f6e8c";
    const walls = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: this.dark ? 0.07 : 0.08, side: THREE.BackSide, depthWrite: false }));
    walls.renderOrder = -3;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: tint, transparent: true, opacity: this.dark ? 0.45 : 0.35, depthWrite: false }));
    edges.renderOrder = -1;
    this.buildVol.add(walls, edges);
    this.buildVol.visible = this.volumeOn && this.grid.visible;
    this.requestRender();
  }
  /** show or hide the build volume (it stays hidden while the grid is, e.g. in a sketch) */
  setBuildVolumeVisible(on: boolean) { this.volumeOn = on; this.buildVol.visible = on && this.grid.visible; this.requestRender(); }
  get buildVolumeVisible() { return this.volumeOn; }
  setGridVisible(v: boolean) { this.grid.visible = v; this.buildVol.visible = v && this.volumeOn; this.requestRender(); }

  /**
   * Origin planes as three equal quarter planes in the positive octant, meeting at the origin (fixed — they never
   * move with the camera). From the isometric Home view the walls cover exactly half of the XY floor, leaving
   * its far triangle clear to tap.
   */
  static PLANE_SIZE = 25; // one 5×5 block of the floor grid (5 mm squares)
  private buildPlanes() {
    const S = Viewport.PLANE_SIZE;
    const mk = (name: "XY" | "XZ" | "YZ", color: string) => {
      const s = S;
      const geo = new THREE.PlaneGeometry(s, s);
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false });
      const m = new THREE.Mesh(geo, mat);
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }));
      m.add(edge);
      if (name === "XZ") m.rotation.x = Math.PI / 2;
      if (name === "YZ") m.rotation.y = Math.PI / 2;
      if (name === "XY") m.position.set(s / 2, s / 2, 0);
      if (name === "XZ") m.position.set(s / 2, 0, s / 2);
      if (name === "YZ") m.position.set(0, s / 2, s / 2);
      m.userData = { stdPlane: name, baseColor: color };
      this.planesGroup.add(m);
    };
    mk("XY", "#4f7fb5"); mk("XZ", "#3f9a4c"); mk("YZ", "#c8473f");
  }
  showPlanes(v: boolean) {
    this.planesGroup.visible = v;
    // scale planes to the model
    const s = Math.max(20, Math.min(200, this.sceneRadius() * 0.8)) / 40;
    this.planesGroup.scale.setScalar(s);
    this.requestRender();
  }

  /** a tool's reference drawn on the model while it's open: Mirror's plane, Revolve's axis (not pickable) */
  private guideObjs: THREE.Object3D[] = [];
  setGuides(gs: ConstructGeom[]) {
    for (const o of this.guideObjs) { this.overlayGroup.remove(o); disposeObj(o); }
    this.guideObjs = gs.map((g) => { const o = this.constructObj(g, C.guide, false); o.raycast = () => {}; o.traverse((c) => { c.raycast = () => {}; }); return o; });
    for (const o of this.guideObjs) this.overlayGroup.add(o);
    this.requestRender();
  }

  // ------------------------------------------------------------------ construction geometry
  /** draw the construction planes, axes and points (the ones that are shown) */
  setConstructs(items: { id: string; geom: ConstructGeom }[]) {
    for (const o of [...this.constructGroup.children]) { this.constructGroup.remove(o); disposeObj(o); }
    for (const it of items) { const o = this.constructObj(it.geom, C.construct, false); o.userData.construct = it.id; o.userData.geom = it.geom; this.constructGroup.add(o); }
    this.requestRender();
  }
  private static dotTex: THREE.CanvasTexture | null = null;
  private constructObj(g: ConstructGeom, color: THREE.Color, strong: boolean): THREE.Object3D {
    if (g.kind === "plane") {
      const x = new THREE.Vector3(...g.plane.xDir).normalize(), n = new THREE.Vector3(...g.plane.normal).normalize();
      const y = n.clone().cross(x).normalize();
      const geo = new THREE.PlaneGeometry(g.size, g.size);
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: strong ? 0.32 : 0.12, side: THREE.DoubleSide, depthWrite: false }));
      const edge = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color, transparent: true, opacity: strong ? 1 : 0.85 }));
      edge.raycast = () => {};
      m.add(edge);
      m.matrixAutoUpdate = false;
      m.matrix.makeBasis(x, y, n).setPosition(new THREE.Vector3(...g.at));
      m.matrixWorldNeedsUpdate = true;
      m.renderOrder = 1;
      return m;
    }
    if (g.kind === "axis") {
      const d = new THREE.Vector3(...g.dir).normalize(), c = new THREE.Vector3(...g.at);
      const a = c.clone().addScaledVector(d, -g.size / 2), b = c.clone().addScaledVector(d, g.size / 2);
      const geo = new LineSegmentsGeometry().setPositions([a.x, a.y, a.z, b.x, b.y, b.z]);
      const mat = new LineMaterial({ color: color.getHex(), linewidth: strong ? 4 : 2.5, dashed: !strong, dashSize: g.size / 24, gapSize: g.size / 48, transparent: true });
      mat.resolution.set(this.el.clientWidth, this.el.clientHeight);
      const l = new LineSegments2(geo, mat);
      l.computeLineDistances();
      l.raycast = () => {};
      l.renderOrder = 2;
      return l;
    }
    if (!Viewport.dotTex) {
      const cv = document.createElement("canvas"); cv.width = cv.height = 64;
      const cx = cv.getContext("2d")!;
      cx.fillStyle = "#fff"; cx.beginPath(); cx.arc(32, 32, 26, 0, Math.PI * 2); cx.fill();
      Viewport.dotTex = new THREE.CanvasTexture(cv);
    }
    const geo = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(g.p, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({ color, size: strong ? 15 : 11, sizeAttenuation: false, map: Viewport.dotTex, alphaTest: 0.5, transparent: true, depthTest: false }));
    pts.raycast = () => {};
    pts.renderOrder = 12;
    return pts;
  }
  /**
   * The construction geometry under a tap: a point or axis within `tolPx` of it on screen (points first), else a
   * plane the ray goes through (with how far along the ray, to weigh against the model's faces).
   */
  private pickConstruct(x: number, y: number, ray: THREE.Ray, accept: ("plane" | "axis" | "point")[], tolPx: number): { pick: Pick; dist: number; border?: boolean } | null {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    const scr = (v: THREE.Vector3) => { const q = v.clone().project(this.camera); return { x: ((q.x + 1) / 2) * w, y: ((1 - q.y) / 2) * h, z: q.z }; };
    let best: { pick: Pick; d: number; dist: number } | null = null;
    for (const o of this.constructGroup.children) {
      const g = o.userData.geom as ConstructGeom, id = o.userData.construct as string;
      if (g.kind === "point" && accept.includes("point")) {
        const p = new THREE.Vector3(...g.p), q = scr(p);
        if (q.z > 1) continue;
        const d = Math.hypot(q.x - x, q.y - y);
        if (d <= tolPx + 4 && (!best || d < best.d)) best = { pick: { kind: "construct", id, shape: "point", point: g.p }, d: d - 100, dist: ray.origin.distanceTo(p) };
      }
      if (g.kind === "axis" && accept.includes("axis")) {
        const dd = new THREE.Vector3(...g.dir).normalize(), c = new THREE.Vector3(...g.at);
        const a3 = c.clone().addScaledVector(dd, -g.size / 2), b3 = c.clone().addScaledVector(dd, g.size / 2);
        const a = scr(a3), b = scr(b3);
        if (a.z > 1 || b.z > 1) continue;
        const vx = b.x - a.x, vy = b.y - a.y, l2 = vx * vx + vy * vy || 1e-9;
        const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / l2));
        const d = Math.hypot(a.x + vx * t - x, a.y + vy * t - y);
        const p = a3.clone().lerp(b3, t);
        if (d <= tolPx && (!best || d < best.d)) best = { pick: { kind: "construct", id, shape: "axis", point: p.toArray() as Vec3 }, d, dist: ray.origin.distanceTo(p) };
      }
    }
    if (best) return { pick: best.pick, dist: best.dist };
    if (!accept.includes("plane")) return null;
    // where the ray crosses each plane, within its square (plus a few pixels, so its outline is easy to hit)
    let hit: { o: THREE.Object3D; pt: THREE.Vector3; dist: number; border: boolean } | null = null;
    const ps = this.pixelSize() * (tolPx + 2);
    for (const o of this.constructGroup.children) {
      const g = o.userData.geom as ConstructGeom;
      if (g.kind !== "plane") continue;
      const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...g.plane.normal).normalize(), new THREE.Vector3(...g.at));
      const pt = ray.intersectPlane(pl, new THREE.Vector3());
      if (!pt) continue;
      const x = new THREE.Vector3(...g.plane.xDir).normalize(), y = new THREE.Vector3(...g.plane.normal).normalize().cross(x);
      const rel = pt.clone().sub(new THREE.Vector3(...g.at)), lx = Math.abs(rel.dot(x)), ly = Math.abs(rel.dot(y)), half = g.size / 2;
      if (lx > half + ps || ly > half + ps) continue;
      const border = Math.abs(lx - half) < ps || Math.abs(ly - half) < ps;
      const dist = ray.origin.distanceTo(pt);
      if (!hit || dist < hit.dist) hit = { o, pt, dist, border };
    }
    if (!hit) return null;
    return { pick: { kind: "construct", id: hit.o.userData.construct, shape: "plane", point: hit.pt.toArray() as Vec3 }, dist: hit.dist, border: hit.border };
  }
  /** the body corner nearest a tap on screen (the ends of its edges), within `tolPx` */
  private pickVertex(x: number, y: number, tolPx: number): Pick | null {
    const w = this.el.clientWidth, h = this.el.clientHeight, v = new THREE.Vector3();
    const cands: { d: number; body: string; p: THREE.Vector3 }[] = [];
    for (const b of this.bodies.values()) {
      if (!b.group.visible) continue;
      const pos = b.mesh.edges, eg = b.mesh.edgeGroups;
      for (let gi = 0; gi < eg.length / 2; gi++) {
        const s0 = eg[gi * 2], c = eg[gi * 2 + 1];
        if (c < 2) continue;
        for (const k of [s0, s0 + c - 1]) {
          v.set(pos[k * 3], pos[k * 3 + 1], pos[k * 3 + 2]);
          const q = v.clone().project(this.camera);
          if (q.z > 1) continue;
          const d = Math.hypot(((q.x + 1) / 2) * w - x, ((1 - q.y) / 2) * h - y);
          if (d <= tolPx) cands.push({ d, body: b.id, p: v.clone() });
        }
      }
    }
    cands.sort((p, q) => p.d - q.d);
    for (const c of cands) if (this.isVisible(c.p)) return { kind: "vertex", body: c.body, point: c.p.toArray() as Vec3 };
    return null;
  }

  // ------------------------------------------------------------------ bodies
  setBodies(meshes: BodyMesh[], visual: (id: string) => BodyVisual) {
    const keep = new Set(meshes.map((m) => m.id));
    for (const [id, b] of this.bodies) if (!keep.has(id)) { this.disposeBody(b); this.bodies.delete(id); }
    let order = 0;
    for (const m of meshes) {
      const old = this.bodies.get(m.id);
      if (old && old.mesh === m) { this.applyVisual(old, visual(m.id)); continue; }
      if (old) { this.disposeBody(old); this.bodies.delete(m.id); }
      const b = this.buildBody(m, order++);
      this.bodies.set(m.id, b);
      this.applyVisual(b, visual(m.id));
    }
    this.rankDepth(meshes.map((m) => m.id));
    if (this.overhang != null || meshes.some((m) => m.faceColors)) this.applyOverhang();
    this.clearHighlights();
    if (this.markObjs.length) this.setMarks([]); // they'd point at the old meshes
    this.updateGridForScene();
    if (this.section) this.updateCaps();
    this.requestRender();
  }
  /**
   * Overlapping bodies often share faces (a moved copy, a box dropped on a box). Identical depths z-fight into
   * a flickering hatch, so every body that overlaps an earlier one gets its own, slightly larger depth offset:
   * the earlier body wins cleanly on shared faces, while both bodies' edges stay drawn (lines aren't offset),
   * so the outline of each body is still visible. Bodies that don't touch share rank 0 — offsets stay tiny.
   */
  private rankDepth(order: string[]) {
    const placed: { b: BodyObj; box: THREE.Box3; rank: number; group: number }[] = [];
    // ranks: greedy colouring of the overlap graph — bodies that touch never share a rank
    for (const id of order) {
      const b = this.bodies.get(id); if (!b) continue;
      const box = (b.solid.geometry.boundingBox ?? new THREE.Box3()).clone();
      box.expandByScalar(Math.max(1e-3, box.getSize(new THREE.Vector3()).length() * 1e-4));
      const used = new Set(placed.filter((p) => p.box.intersectsBox(box)).map((p) => p.rank));
      let rank = 0; while (used.has(rank)) rank++;
      placed.push({ b, box, rank, group: placed.length });
      const mat = b.solid.material as THREE.MeshStandardMaterial;
      // factor separates sloped/grazing faces, units separates faces seen head-on
      mat.polygonOffsetFactor = 1 + rank * 1.5; mat.polygonOffsetUnits = 1 + rank * 4;
    }
    // clusters of bodies that overlap each other (directly or through a chain): stripes cycle through as many
    // colours as the cluster has ranks, so where three bodies share a face all three colours show
    const root = (i: number): number => (placed[i].group === i ? i : (placed[i].group = root(placed[i].group)));
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) if (placed[i].box.intersectsBox(placed[j].box)) placed[root(j)].group = root(i);
    const colours = new Map<number, number>();
    placed.forEach((p, i) => colours.set(root(i), Math.max(colours.get(root(i)) ?? 1, p.rank + 1)));
    placed.forEach((p, i) => this.setZebra(p.b, p.rank, colours.get(root(i))!));
  }
  /**
   * Where a later body's face lies on an earlier body's face, that face would only show the earlier body's
   * colour. A second, striped pass of the later body — pulled slightly towards the camera and with every
   * other stripe cut away — interleaves both colours there, so you can see exactly where the bodies overlap.
   * Everywhere else it lands on the body's own identical surface (invisible) or hides behind real geometry.
   */
  private setZebra(b: BodyObj, rank: number, count: number) {
    if (rank === 0) {
      if (b.zebra) { b.group.remove(b.zebra); (b.zebra.material as THREE.Material).dispose(); b.zebra = undefined; }
      return;
    }
    if (b.zebra) { const u = b.zebra.userData.zebra; u.slot.value = rank; u.count.value = count; return; }
    const uniforms = { slot: { value: rank }, count: { value: count } };
    const base = b.solid.material as THREE.MeshStandardMaterial;
    const mat = new THREE.MeshStandardMaterial({
      color: base.color.clone(), roughness: base.roughness, metalness: base.metalness, side: THREE.FrontSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4, clippingPlanes: base.clippingPlanes,
      depthWrite: false, // so the edge lines drawn after it stay solid instead of being striped away
    });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.zebraPeriod = ZEBRA_PERIOD;
      sh.uniforms.zebraSlot = uniforms.slot;
      sh.uniforms.zebraCount = uniforms.count;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vZebraPos;\nvarying vec3 vZebraN;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvZebraPos = (modelMatrix * vec4(position, 1.0)).xyz;\nvZebraN = normalize(mat3(modelMatrix) * normal);");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec3 vZebraPos;\nvarying vec3 vZebraN;\nuniform float zebraPeriod;\nuniform float zebraSlot;\nuniform float zebraCount;")
        .replace("#include <clipping_planes_fragment>", `#include <clipping_planes_fragment>
          // diagonal stripes in the face's own plane, anchored to the model (they don't swim while orbiting)
          vec3 zn = normalize(vZebraN);
          vec3 zup = abs(zn.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
          vec3 zt = normalize(cross(zup, zn));
          vec3 zb = cross(zn, zt);
          // stripe k belongs to the body whose rank is k mod (bodies in this overlap); rank 0 is the surface below
          float zk = floor(dot(vZebraPos, zt + zb) / zebraPeriod);
          if (abs(mod(zk, zebraCount) - zebraSlot) > 0.5) discard;`);
    };
    mat.customProgramCacheKey = () => "dadcad-zebra";
    const z = new THREE.Mesh(b.solid.geometry, mat);
    z.raycast = () => {};
    z.userData.zebra = uniforms;
    z.renderOrder = 1;
    b.zebra = z;
    b.group.add(z);
  }
  refreshVisuals(visual: (id: string) => BodyVisual) {
    for (const b of this.bodies.values()) this.applyVisual(b, visual(b.id));
    if (this.overhang != null || [...this.bodies.values()].some((b) => b.mesh.faceColors)) this.applyOverhang();
    this.requestRender();
  }
  private applyVisual(b: BodyObj, v: BodyVisual) {
    b.group.visible = v.visible;
    const mat = b.solid.material as THREE.MeshStandardMaterial;
    b.solid.userData.baseColor = v.color;
    mat.color.set(this.overhang != null || b.mesh.faceColors ? 0xffffff : v.color);
    if (b.zebra) { (b.zebra.material as THREE.MeshStandardMaterial).color.set(v.color); b.zebra.visible = !v.ghost && this.overhang == null; }
    mat.transparent = !!v.ghost; mat.opacity = v.reference ? 0.32 : v.ghost ? 0.25 : 1; mat.depthWrite = !v.ghost;
    const em = b.edges.material as THREE.LineBasicMaterial;
    em.opacity = v.reference ? 0.45 : 0.85;
  }
  private buildBody(m: BodyMesh, order: number): BodyObj {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(m.vertices, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3));
    g.setIndex(new THREE.BufferAttribute(m.triangles, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    const mat = new THREE.MeshStandardMaterial({
      color: "#7aa2c9", roughness: 0.55, metalness: 0.05, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      clippingPlanes: this.section ? [this.clip] : [], side: THREE.DoubleSide,
    });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.layerH = LAYERS.h; sh.uniforms.layerBase = LAYERS.base; sh.uniforms.layerStep = LAYERS.step;
      sh.vertexShader = sh.vertexShader
        .replace("#include <common>", "#include <common>\nvarying float vLayerZ;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvLayerZ = (modelMatrix * vec4(position, 1.0)).z;");
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vLayerZ;\nuniform float layerH;\nuniform float layerBase;\nuniform float layerStep;")
        .replace("#include <opaque_fragment>", `#include <opaque_fragment>
          if (layerH > 0.0) {
            // a thin dark line at the top of every layer, measured from the bed; antialiased, and faded out where
            // the lines would crowd into a grey wash (flat tops have no lines: the whole face is one layer)
            float lz = (vLayerZ - layerBase) / (layerH * layerStep);
            float lw = fwidth(lz);
            float ld = abs(fract(lz + 0.5) - 0.5) / max(lw, 1e-6);
            float la = (1.0 - smoothstep(0.35, 1.25, ld)) * (1.0 - smoothstep(0.3, 0.55, lw)) * step(2e-4, lw);
            gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * 0.45, la * 0.8);
          }`);
    };
    mat.customProgramCacheKey = () => "dadcad-body";
    const solid = new THREE.Mesh(g, mat);
    solid.userData = { body: m.id };
    const eg = new THREE.BufferGeometry();
    eg.setAttribute("position", new THREE.BufferAttribute(m.edges, 3));
    const edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: this.dark ? C.edgeDark : C.edge, transparent: true, opacity: 0.85, clippingPlanes: this.section ? [this.clip] : [] }));
    edges.raycast = () => {};
    edges.renderOrder = 2; // after the zebra stripes
    const group = new THREE.Group();
    group.add(solid, edges);
    let cosmetic: THREE.LineSegments | undefined;
    if (m.cosmetic?.length) {
      // a thread's helix or a knurl's crosshatch, drawn on the plain surface (built for real when exporting)
      const cg = new THREE.BufferGeometry();
      cg.setAttribute("position", new THREE.BufferAttribute(m.cosmetic, 3));
      cosmetic = new THREE.LineSegments(cg, new THREE.LineBasicMaterial({ color: this.dark ? C.edgeDark : C.edge, transparent: true, opacity: 0.55, clippingPlanes: this.section ? [this.clip] : [] }));
      cosmetic.raycast = () => {};
      cosmetic.renderOrder = 2;
      group.add(cosmetic);
    }
    this.bodiesGroup.add(group);
    return { id: m.id, mesh: m, group, solid, edges, cosmetic };
  }
  private disposeBody(b: BodyObj) {
    this.bodiesGroup.remove(b.group);
    if (b.zebra) (b.zebra.material as THREE.Material).dispose();
    b.solid.geometry.dispose(); (b.solid.material as THREE.Material).dispose();
    b.edges.geometry.dispose(); (b.edges.material as THREE.Material).dispose();
    if (b.cosmetic) { b.cosmetic.geometry.dispose(); (b.cosmetic.material as THREE.Material).dispose(); }
  }
  bodyIds() { return [...this.bodies.keys()]; }
  getBodyMesh(id: string) { return this.bodies.get(id)?.mesh; }
  /** the face of a body that's at a point on it (-1: none is) */
  faceAt(id: string, p: Vec3): number {
    const m = this.getBodyMesh(id); if (!m) return -1;
    const t = new THREE.Triangle(), at = new THREE.Vector3(...p), q = new THREE.Vector3(), V = (v: THREE.Vector3, i: number) => v.set(m.vertices[3 * i], m.vertices[3 * i + 1], m.vertices[3 * i + 2]);
    let best = -1, near = 1 + 0.02 * Math.hypot(...[0, 1, 2].map((k) => m.bbox[1][k] - m.bbox[0][k]));
    for (let f = 0; f < m.faceGroups.length / 2; f++) for (let k = m.faceGroups[2 * f]; k < m.faceGroups[2 * f] + m.faceGroups[2 * f + 1]; k++) {
      V(t.a, m.triangles[3 * k]); V(t.b, m.triangles[3 * k + 1]); V(t.c, m.triangles[3 * k + 2]);
      const d = t.closestPointToPoint(at, q).distanceTo(at); if (d < near) { near = d; best = f; }
    }
    return best;
  }

  sceneBox(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const b of this.bodies.values()) if (b.group.visible) box.expandByObject(b.solid);
    this.sketchGroup.updateMatrixWorld(true);
    this.sketchGroup.traverse((o) => { if (((o as any).isLine || (o as any).isMesh || (o as any).isLineSegments2) && !o.userData.noFit && !this.previewish(o)) box.expandByObject(o); });
    return box;
  }
  private previewish(o: THREE.Object3D) { for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.userData.noFit) return true; return false; }
  sceneRadius() {
    const box = this.sceneBox();
    if (box.isEmpty()) return 50;
    return box.getSize(new THREE.Vector3()).length() / 2;
  }
  private updateGridForScene() {
    const r = this.sceneRadius();
    // the squares follow the size of the part; the grid itself is always the bed
    const step = r > 400 ? 50 : r > 120 ? 10 : r > 30 ? 5 : 1;
    if (step !== this.gridStep) this.buildGrid(step);
  }

  // ------------------------------------------------------------------ print check
  /** told when zoom changes which layers are drawn (1 = every layer) */
  onLayerStep: ((step: number) => void) | null = null;
  /** layer lines on the model as it sits, from the lowest point of everything shown; 0 / null turns them off */
  setLayers(height: number | null) {
    LAYERS.h.value = height && height > 0 ? height : 0;
    let lo = Infinity;
    for (const b of this.bodies.values()) if (b.group.visible) { const bb = b.solid.geometry.boundingBox; if (bb) lo = Math.min(lo, bb.min.z); }
    LAYERS.base.value = isFinite(lo) ? lo : 0;
    LAYERS.step.value = 0; // re-pick on the next frame
    this.requestRender();
  }
  get layerStep() { return LAYERS.step.value; }
  private loadGroup = new THREE.Group();
  /**
   * Load arrows (print check): a pull is an arrow leaving the face, a bend an arrow pressing on it from the side it
   * faces, a twist a ring arrow turning about the face's normal. `size` is the arrow length in mm.
   */
  setLoads(loads: { p: Vec3; n: Vec3; kind: "pull" | "bend" | "twist"; color: string; size: number }[]) {
    for (const o of [...this.loadGroup.children]) { this.loadGroup.remove(o); disposeObj(o); }
    if (!this.loadGroup.parent) this.scene.add(this.loadGroup);
    for (const l of loads) {
      const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(l.color), depthTest: false, transparent: true, opacity: 0.95 });
      const g = new THREE.Group();
      const s = l.size, r = s * 0.045, head = s * 0.28;
      const shaft = (len: number) => new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), mat);
      const cone = () => new THREE.Mesh(new THREE.ConeGeometry(r * 2.6, head, 18), mat);
      // built along +Y, then turned onto the face normal
      if (l.kind === "pull") {
        const sh = shaft(s - head); sh.position.y = (s - head) / 2;
        const c = cone(); c.position.y = s - head / 2;
        g.add(sh, c);
      } else if (l.kind === "bend") {
        const sh = shaft(s - head); sh.position.y = head + (s - head) / 2;
        const c = cone(); c.rotation.x = Math.PI; c.position.y = head / 2;
        g.add(sh, c);
      } else {
        // a ring three-quarters round, lifted off the face, with the head carrying on round it
        const R = s * 0.42, arc = Math.PI * 1.5, y = s * 0.35;
        const t = new THREE.Mesh(new THREE.TorusGeometry(R, r, 8, 40, arc), mat);
        t.rotation.x = -Math.PI / 2; t.position.y = y;
        const end = new THREE.Vector3(R * Math.cos(arc), y, -R * Math.sin(arc));
        const tangent = new THREE.Vector3(-Math.sin(arc), 0, -Math.cos(arc));
        const c = cone();
        c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
        c.position.copy(end).addScaledVector(tangent, head / 2);
        const stem = shaft(y); stem.position.y = y / 2;
        g.add(t, c, stem);
      }
      g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...l.n).normalize());
      g.position.set(...l.p);
      g.traverse((o) => { o.renderOrder = 20; o.raycast = () => {}; });
      this.loadGroup.add(g);
    }
    this.requestRender();
  }
  private overhang: number | null = null;
  /** shade down-facing surfaces steeper than `maxAngle` (deg from vertical); null turns it off */
  setOverhang(maxAngle: number | null) { this.overhang = maxAngle; this.applyOverhang(); }
  private applyOverhang() {
    const all = [...this.bodies.values()].filter((b) => b.group.visible).map((b) => b.mesh);
    for (const b of this.bodies.values()) {
      const mat = b.solid.material as THREE.MeshStandardMaterial;
      const g = b.solid.geometry;
      const base = String(b.solid.userData.baseColor ?? "#7aa2c9");
      if (b.zebra) b.zebra.visible = this.overhang == null; // stripes would hide the shading
      if (this.overhang == null || !b.group.visible) {
        if (b.mesh.faceColors) {
          // painted faces: a colour per face, the body's own on the rest
          g.setAttribute("color", new THREE.BufferAttribute(paintColors(b.mesh, base), 3));
          if (!mat.vertexColors) { mat.vertexColors = true; mat.needsUpdate = true; }
          mat.color.set(0xffffff);
          continue;
        }
        if (g.getAttribute("color")) g.deleteAttribute("color");
        if (mat.vertexColors) { mat.vertexColors = false; mat.needsUpdate = true; }
        mat.color.set(base);
        continue;
      }
      const c = new THREE.Color(base);
      g.setAttribute("color", new THREE.BufferAttribute(overhangColors(b.mesh, all, [c.r, c.g, c.b], this.overhang), 3));
      if (!mat.vertexColors) { mat.vertexColors = true; mat.needsUpdate = true; }
      mat.color.set(0xffffff);
    }
    this.requestRender();
  }

  // ------------------------------------------------------------------ section
  private capGroup = new THREE.Group();
  setSection(sec: { normal: Vec3; offset: number } | null) {
    this.section = sec;
    if (sec) this.clip.set(new THREE.Vector3(...sec.normal).negate(), sec.offset);
    for (const b of this.bodies.values()) {
      (b.solid.material as THREE.Material).clippingPlanes = sec ? [this.clip] : [];
      (b.edges.material as THREE.Material).clippingPlanes = sec ? [this.clip] : [];
      if (b.cosmetic) { (b.cosmetic.material as THREE.Material).clippingPlanes = sec ? [this.clip] : []; (b.cosmetic.material as THREE.Material).needsUpdate = true; }
      if (b.zebra) { (b.zebra.material as THREE.Material).clippingPlanes = sec ? [this.clip] : []; (b.zebra.material as THREE.Material).needsUpdate = true; }
      (b.solid.material as THREE.Material).needsUpdate = true;
      (b.edges.material as THREE.Material).needsUpdate = true;
    }
    this.updateCaps();
    this.requestRender();
  }
  sectionArea = 0;
  /** caps are sliced from the display meshes — instant, even for threaded parts */
  private updateCaps() {
    this.capGroup.traverse((o: any) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    this.capGroup.clear();
    this.sectionArea = 0;
    if (!this.capGroup.parent) this.scene.add(this.capGroup);
    const sec = this.section; if (!sec) return;
    let i = 0;
    for (const b of this.bodies.values()) {
      if (!b.group.visible) continue;
      const cap = sliceMesh(b.mesh, sec.normal, sec.offset);
      if (!cap) continue;
      this.sectionArea += cap.area;
      const m = new THREE.Mesh(cap.geometry, this.capMaterial(String(b.solid.userData.baseColor ?? "#7aa2c9"), i++));
      m.raycast = () => {};
      this.capGroup.add(m);
    }
    this.requestRender();
  }
  /**
   * A cut face, shaded per body like a drawing's section hatch: the body's own colour (a little deeper, so it reads
   * as cut material) with diagonal lines, leaning the other way on every other body so neighbours stay apart.
   */
  private capMaterial(color: string, n: number): THREE.MeshBasicMaterial {
    const base = new THREE.Color(color).lerp(C.cap, 0.18).multiplyScalar(0.92);
    const line = base.clone().multiplyScalar(0.62);
    const mat = new THREE.MeshBasicMaterial({ color: base, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const lean = n % 2 ? -1 : 1, pitch = 9 + (n % 3) * 2; // device pixels
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.hatchLine = { value: line };
      sh.uniforms.hatchLean = { value: lean };
      sh.uniforms.hatchPitch = { value: pitch * Math.min(2, window.devicePixelRatio || 1) };
      sh.fragmentShader = sh.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec3 hatchLine;\nuniform float hatchLean;\nuniform float hatchPitch;")
        .replace("#include <opaque_fragment>", `#include <opaque_fragment>
          float hk = fract((gl_FragCoord.x + hatchLean * gl_FragCoord.y) / hatchPitch);
          float hw = smoothstep(0.0, 0.12, hk) * (1.0 - smoothstep(0.24, 0.36, hk));
          gl_FragColor.rgb = mix(gl_FragColor.rgb, hatchLine, hw);`);
    };
    mat.customProgramCacheKey = () => "dadcad-hatch";
    return mat;
  }

  // ------------------------------------------------------------------ highlights
  private faceObj(b: BodyObj, index: number, color: THREE.Color, opacity = 0.55): THREE.Mesh {
    const fg = b.mesh.faceGroups;
    const start = fg[index * 2], count = fg[index * 2 + 1];
    const idx = b.mesh.triangles.subarray(start * 3, (start + count) * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", (b.solid.geometry as THREE.BufferGeometry).getAttribute("position"));
    g.setIndex(new THREE.BufferAttribute(idx.slice(), 1));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: true, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, side: THREE.DoubleSide, clippingPlanes: this.section ? [this.clip] : [] }));
    m.raycast = () => {};
    return m;
  }
  /** the edges drawn as the same curve as edge `index` (a circle the kernel cut in two at a ball's pole: both halves) */
  private edgesWith(m: BodyMesh, index: number): number[] {
    const j = m.edgeJoin;
    if (!j || index < 0 || index >= j.length) return [index];
    const out: number[] = [];
    for (let i = 0; i < j.length; i++) if (j[i] === j[index]) out.push(i);
    return out;
  }
  private edgeObj(b: BodyObj, index: number, color: THREE.Color, width = 4): THREE.Object3D {
    const eg = b.mesh.edgeGroups, pos: number[] = [];
    for (const i of this.edgesWith(b.mesh, index)) {
      const start = eg[i * 2], count = eg[i * 2 + 1];
      for (let k = start * 3; k < (start + count) * 3; k++) pos.push(b.mesh.edges[k]);
    }
    const g = new LineSegmentsGeometry().setPositions(pos);
    // depth-tested so a highlighted edge never shows through the part
    const mat = new LineMaterial({ color: color.getHex(), linewidth: width, depthTest: true, transparent: true });
    mat.resolution.set(this.el.clientWidth, this.el.clientHeight);
    const l = new LineSegments2(g, mat);
    l.renderOrder = 10; l.raycast = () => {};
    return l;
  }
  highlightObj(p: Pick, color: THREE.Color, strong = false): THREE.Object3D | null {
    if (p.kind === "face") { const b = this.bodies.get(p.body); return b ? this.faceObj(b, p.index, color, strong ? 0.6 : 0.35) : null; }
    if (p.kind === "edge") { const b = this.bodies.get(p.body); return b ? this.edgeObj(b, p.index, color, strong ? 5 : 4) : null; }
    if (p.kind === "body") {
      const b = this.bodies.get(p.body); if (!b) return null;
      const g = new THREE.Group();
      const n = b.mesh.faceGroups.length / 2;
      const m = this.faceObj(b, 0, color, strong ? 0.4 : 0.25);
      // whole body: reuse full index
      (m.geometry as THREE.BufferGeometry).setIndex(new THREE.BufferAttribute(b.mesh.triangles, 1));
      void n; g.add(m); return g;
    }
    if (p.kind === "construct") {
      const o = this.constructGroup.children.find((c) => c.userData.construct === p.id);
      return o ? this.constructObj(o.userData.geom, color, true) : null;
    }
    if (p.kind === "vertex") return this.constructObj({ kind: "point", p: p.point }, color, true);
    if (p.kind === "stdPlane") {
      const pl = this.planesGroup.children.find((c) => c.userData.stdPlane === p.name) as THREE.Mesh | undefined;
      if (!pl) return null;
      const m = new THREE.Mesh(pl.geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false }));
      m.position.copy(pl.position); m.rotation.copy(pl.rotation); m.scale.copy(this.planesGroup.scale);
      m.position.multiply(this.planesGroup.scale);
      m.raycast = () => {};
      return m;
    }
    return null;
  }
  setHover(p: Pick | null) {
    if (this.hoverObj) { this.overlayGroup.remove(this.hoverObj); disposeObj(this.hoverObj); this.hoverObj = null; }
    if (p && p.kind !== "profile" && p.kind !== "sketch") { this.hoverObj = this.highlightObj(p, C.hover); if (this.hoverObj) this.overlayGroup.add(this.hoverObj); }
    this.requestRender();
  }
  setSelection(picks: Pick[]) {
    for (const o of this.selObjs) { this.overlayGroup.remove(o); disposeObj(o); }
    this.selObjs = [];
    for (const p of picks) { const o = this.highlightObj(p, C.select, true); if (o) { this.selObjs.push(o); this.overlayGroup.add(o); } }
    this.requestRender();
  }
  clearHighlights() { this.setHover(null); this.setSelection([]); }
  /** findings painted on the model (too-close faces, overhangs to fix): they stay while the selection changes */
  private markObjs: THREE.Object3D[] = [];
  setMarks(marks: { pick: Pick; color: string; strong?: boolean; /** only these triangles of the body */ tris?: number[] }[]) {
    for (const o of this.markObjs) { this.overlayGroup.remove(o); disposeObj(o); }
    this.markObjs = [];
    for (const m of marks) {
      const color = new THREE.Color(m.color), o = m.tris ? this.trisObj((m.pick as { body: string }).body, m.tris, color, m.strong) : this.highlightObj(m.pick, color, m.strong);
      if (o) { this.markObjs.push(o); this.overlayGroup.add(o); }
    }
    this.requestRender();
  }
  /** some of a body's triangles, lit like a face (a thin wall is a place, not a face) */
  private trisObj(body: string, tris: number[], color: THREE.Color, strong = false): THREE.Object3D | null {
    const b = this.bodies.get(body); if (!b) return null;
    const o = this.faceObj(b, 0, color, strong ? 0.6 : 0.35), ix = new Uint32Array(tris.length * 3), t = b.mesh.triangles;
    tris.forEach((k, i) => { ix[3 * i] = t[3 * k]; ix[3 * i + 1] = t[3 * k + 1]; ix[3 * i + 2] = t[3 * k + 2]; });
    o.geometry.setIndex(new THREE.BufferAttribute(ix, 1));
    return o;
  }
  /**
   * Is the part itself in the way of seeing `p` when looking from the direction `from`? What `p` is just under (a spot
   * inside a thin post, the far side of a thin wall) doesn't count: `skin` mm of it.
   */
  blocked(p: Vec3, from: Vec3, skin = 1.5): boolean {
    const solids = [...this.bodies.values()].filter((b) => b.group.visible && !(b.solid.material as THREE.Material).transparent).map((b) => b.solid);
    if (!solids.length) return false;
    const d = new THREE.Vector3(...from).normalize(), size = this.sceneBox().getSize(new THREE.Vector3()).length() || 1;
    const rc = new THREE.Raycaster(new THREE.Vector3(...p).addScaledVector(d, size * 1e-4), d, size * 1e-3, size * 4);
    return rc.intersectObjects(solids, false).some((h) => ((h.face?.normal.dot(d) ?? 0) <= 0 || h.distance > skin) && (!this.section || this.clip.distanceToPoint(h.point) >= -1e-6));
  }
  /** is `p` hidden behind the part as you look at it now? */
  behind(p: Vec3): boolean {
    const c = this.camera.position, v: Vec3 = this.isOrtho ? this.viewDir() : [c.x - p[0], c.y - p[1], c.z - p[2]];
    return this.blocked(p, v);
  }

  /** a measured span drawn over the model: a line from one point to another, a dot at each end (Measure) */
  private spanObj: THREE.Object3D | null = null;
  setSpan(a: Vec3 | null, b?: Vec3) {
    if (this.spanObj) { this.overlayGroup.remove(this.spanObj); disposeObj(this.spanObj); this.spanObj = null; }
    if (a && b) {
      const mat = new LineMaterial({ color: C.edge.getHex(), linewidth: 2, depthTest: false, transparent: true });
      mat.resolution.set(this.cssW, this.cssH);
      const l = new LineSegments2(new LineSegmentsGeometry().setPositions([a[0], a[1], a[2], b[0], b[1], b[2]]), mat);
      const dots = new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([...a, ...b], 3)),
        new THREE.PointsMaterial({ color: C.edge, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
      l.raycast = () => {}; dots.raycast = () => {};
      l.renderOrder = 6; dots.renderOrder = 6;
      l.add(dots);
      this.spanObj = l; this.overlayGroup.add(l);
    }
    this.requestRender();
  }

  private spotObj: LineSegments2 | null = null;
  /** a box round the spot a test print is cut out of (null: none), seen through the part */
  setSpot(lo: Vec3 | null, hi?: Vec3) {
    if (this.spotObj) { this.overlayGroup.remove(this.spotObj); disposeObj(this.spotObj); this.spotObj = null; }
    if (lo && hi) {
      const g = 1e-3 * Math.hypot(...[0, 1, 2].map((i) => hi[i] - lo[i])), c = (i: number): number[] => [i & 1 ? hi[0] + g : lo[0] - g, i & 2 ? hi[1] + g : lo[1] - g, i & 4 ? hi[2] + g : lo[2] - g];
      const mat = new LineMaterial({ color: C.guide.getHex(), linewidth: 2.5, depthTest: false, transparent: true });
      mat.resolution.set(this.cssW, this.cssH);
      const l = new LineSegments2(new LineSegmentsGeometry().setPositions([[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]].flatMap(([a, b]) => [...c(a), ...c(b)])), mat);
      const box = new THREE.BoxGeometry(...([0, 1, 2].map((i) => hi[i] - lo[i] + 2 * g) as Vec3)).translate(...([0, 1, 2].map((i) => (lo[i] + hi[i]) / 2) as Vec3));
      const fill = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: C.guide, transparent: true, opacity: 0.14, depthTest: false, depthWrite: false }));
      l.raycast = () => {}; fill.raycast = () => {};
      fill.renderOrder = 5; l.renderOrder = 6;
      l.add(fill); this.spotObj = l; this.overlayGroup.add(l);
    }
    this.requestRender();
  }

  // ------------------------------------------------------------------ labels (HTML overlay)
  addLabel(el: HTMLElement, pos: Vec3, offset?: [number, number]) {
    const l = { el, pos: new THREE.Vector3(...pos), offset };
    this.labels.add(l); this.labelLayer.append(el); this.requestRender();
    return {
      set: (p: Vec3) => { l.pos.set(...p); this.requestRender(); },
      remove: () => { this.labels.delete(l); el.remove(); },
      offset: (o: [number, number]) => { l.offset = o; this.requestRender(); },
    };
  }
  private updateLabels() {
    const w = this.cssW, h = this.cssH;
    for (const l of this.labels) {
      const v = l.pos.clone().project(this.camera);
      const off = l.offset ?? [0, 0];
      const hidden = v.z > 1 || v.z < -1;
      l.el.style.display = hidden ? "none" : "";
      l.el.style.transform = `translate(${((v.x + 1) / 2) * w + off[0]}px, ${((1 - v.y) / 2) * h + off[1]}px) translate(-50%, -50%)`;
    }
  }
  /**
   * the view's size in CSS pixels, as of the last resize. Asking the element instead makes the browser lay the whole
   * page out again whenever something was just added to it — and a sketch places every label by `worldToScreen` right
   * after adding it: half the time of a redraw went there (58 of 111 ms with 40 rectangles).
   */
  private cssW = 1; private cssH = 1;
  /** the view's size in CSS pixels (no layout asked of the browser) */
  screenSize(): [number, number] { return [this.cssW, this.cssH]; }
  private readonly scr = new THREE.Vector3();
  worldToScreen(p: Vec3): [number, number] {
    const v = this.scr.set(p[0], p[1], p[2]).project(this.camera);
    return [((v.x + 1) / 2) * this.cssW, ((1 - v.y) / 2) * this.cssH];
  }
  /** world size of one CSS pixel at the target distance */
  pixelSize(): number {
    const h = this.cssH || 1;
    return (2 * this.distance * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2))) / h;
  }

  // ------------------------------------------------------------------ camera
  private state(): CamState {
    return { target: this.target.clone(), pos: this.camera.position.clone(), up: this.camera.up.clone(), dist: this.distance };
  }
  private applyState(s: CamState) {
    this.target.copy(s.target); this.distance = s.dist;
    for (const c of [this.persp, this.ortho]) { c.position.copy(s.pos); c.up.copy(s.up); c.lookAt(this.target); }
    this.updateProjection();
    this.onCameraChange();
    this.requestRender();
  }
  /** the panels' cover along the right and bottom, and the banner's along the top (`insets`: as drawn now, easing
   *  towards `insetsTo`) */
  private insets = { right: 0, bottom: 0, top: 0 };
  private insetsTo = { right: 0, bottom: 0, top: 0 };
  private insetAnim: { t0: number; from: { right: number; bottom: number; top: number } } | null = null;
  /** is the whole box on screen, in the part of the view no panel covers? */
  boxInView(box: THREE.Box3, marginPx = 12): boolean { return this.pointsOnScreen(boxCorners(box), this.state(), marginPx).inView; }
  /**
   * Keep the model centred in the part of the view not covered by panels. The shift eases in over a moment, so the
   * model glides aside as a panel opens rather than jumping.
   */
  setInsets(right: number, bottom: number, top = 0) {
    const to = { right: Math.max(0, Math.round(right)), bottom: Math.max(0, Math.round(bottom)), top: Math.max(0, Math.round(top)) };
    if (to.right === this.insetsTo.right && to.bottom === this.insetsTo.bottom && to.top === this.insetsTo.top) return;
    this.insetsTo = to;
    // just after a tap on the view the glide waits until a second tap can't come (`tapHold`): a panel that changes with
    // what the first tap picked mustn't slide the model from under the second — a double tap on a line, with something
    // else already picked, landed beside it
    this.insetAnim = { t0: Math.max(performance.now(), this.tapHold), from: { ...this.insets } }; this.wake();
    this.requestRender();
  }
  /** until when (performance.now()) a second tap of a double tap may still come: the view holds still till then */
  private tapHold = 0;
  private updateProjection() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    const { right, bottom, top } = this.insets;
    for (const c of [this.persp, this.ortho] as (THREE.PerspectiveCamera | THREE.OrthographicCamera)[]) {
      // shift the image so the target sits in the middle of the uncovered area — same aspect, same scale
      if (right || bottom || top) c.setViewOffset(w, h, right / 2, (bottom - top) / 2, w, h); else c.clearViewOffset();
    }
    this.persp.aspect = w / h;
    this.persp.near = Math.max(0.01, this.distance / 250); // tighter near plane = finer depth precision
    this.persp.far = Math.max(100000, this.distance * 1000);
    this.persp.updateProjectionMatrix();
    const halfH = this.distance * Math.tan(THREE.MathUtils.degToRad(this.persp.fov / 2));
    this.ortho.left = -halfH * (w / h); this.ortho.right = halfH * (w / h); this.ortho.top = halfH; this.ortho.bottom = -halfH;
    this.ortho.updateProjectionMatrix();
    // keep the ortho camera far back so nothing gets clipped
    const dir = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize();
    this.ortho.position.copy(this.target).addScaledVector(dir, Math.max(this.distance, 5000));
    this.ortho.lookAt(this.target);
    for (const o of this.overlayGroup.children) {
      const m = (o as any).material; if (m?.isLineMaterial) m.resolution.set(w, h);
    }
    // whatever asks next where something is on screen (a pinch keeping hold of its point, a pick, a label) must see
    // the camera as it is now, not as it was last drawn — several moves can come in between two frames
    this.persp.updateMatrixWorld(); this.ortho.updateMatrixWorld();
  }
  setOrtho(o: boolean) { this.isOrtho = o; this.camera = o ? this.ortho : this.persp; this.updateProjection(); this.requestRender(); this.onCameraChange(); }

  /** how many times the person has moved the view themselves (orbit, pan, zoom, the view cube) — automatic framing backs off once they have */
  navCount = 0;
  setView(dir: Vec3, up: Vec3 = [0, 0, 1], animate = true, target?: Vec3, dist?: number) {
    const d = new THREE.Vector3(...dir).normalize();
    const tgt = target ? new THREE.Vector3(...target) : this.target.clone();
    const dd = dist ?? this.distance;
    let u = new THREE.Vector3(...up).normalize();
    if (Math.abs(u.dot(d)) > 0.999) u = Math.abs(d.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : this.persp.up.clone();
    const to: CamState = { target: tgt, pos: tgt.clone().addScaledVector(d, dd), up: u, dist: dd };
    if (!animate) { this.anim = null; return this.applyState(to); }
    const from = this.state();
    // as long as the move needs: a small nudge is quick, a turn and a long zoom take a little longer
    const da = from.pos.clone().sub(from.target).normalize(), db = to.pos.clone().sub(to.target).normalize();
    const turn = Math.acos(THREE.MathUtils.clamp(da.dot(db), -1, 1));
    const zoom = Math.abs(Math.log(Math.max(1e-6, dd) / Math.max(1e-6, from.dist)));
    const pan = from.target.distanceTo(tgt) / Math.max(1e-6, Math.min(from.dist, dd));
    const dur = THREE.MathUtils.clamp(220 + 210 * turn + 140 * zoom + 120 * Math.min(2, pan), 220, 650);
    const roll = Math.acos(THREE.MathUtils.clamp(from.up.clone().normalize().dot(u), -1, 1));
    if (turn < 1e-4 && zoom < 1e-4 && pan < 1e-4 && roll < 1e-4) { this.anim = null; return; }
    this.anim = { t0: performance.now(), dur, from, to }; this.wake();
    this.requestRender();
  }
  viewDir(): Vec3 { const d = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize(); return [d.x, d.y, d.z]; }
  /** where the camera is headed (the end of a move under way), else where it is */
  private settled(): CamState { return this.anim ? this.anim.to : this.state(); }
  /** a shot (camera target, the way back to the camera, up, distance) */
  shot(): Shot { const s = this.settled(); return { target: s.target.toArray() as Vec3, dir: s.pos.clone().sub(s.target).normalize().toArray() as Vec3, up: s.up.toArray() as Vec3, dist: s.dist }; }
  /** where the camera is, to come back to later (Cancel puts the view back as it was) */
  saveView(): Shot { return this.shot(); }
  restoreView(v: Shot, animate = true) { this.setView(v.dir, v.up, animate, v.target, v.dist); }
  goTo(v: Shot, animate = true) { this.setView(v.dir, v.up, animate, v.target, v.dist); }
  /** the part of the view no panel covers (as it will be once panels have settled), in px */
  visibleSize(): [number, number] {
    return [Math.max(1, this.el.clientWidth - this.insetsTo.right), Math.max(1, this.el.clientHeight - this.insetsTo.bottom - this.insetsTo.top)];
  }
  /** px per unit of the view's half-height, at the target: the projection for a shot, worked out by hand */
  private shotAxes(s: CamState | Shot) {
    const tgt = s.target instanceof THREE.Vector3 ? s.target : new THREE.Vector3(...s.target);
    const d = "pos" in s ? s.pos.clone().sub(s.target).normalize() : new THREE.Vector3(...s.dir).normalize();
    let up = s.up instanceof THREE.Vector3 ? s.up.clone() : new THREE.Vector3(...s.up);
    if (Math.abs(up.clone().normalize().dot(d)) > 0.999) up = Math.abs(d.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(up, d).normalize(), upS = new THREE.Vector3().crossVectors(d, right).normalize();
    return { tgt, d, right, upS, dist: s.dist };
  }
  /**
   * Where points land on screen for a shot — measured in the uncovered part of the view: whether they're all in it
   * (with a margin), and how much of it they span (their larger side over the view's matching side).
   */
  pointsOnScreen(pts: THREE.Vector3[], s: CamState | Shot = this.settled(), marginPx = 16, topPx = marginPx, size?: [number, number]): { inView: boolean; frac: number; rect: [number, number, number, number] } {
    // (`size`: the uncovered view as it was — the scale a pixel covers is kept as the view resizes, so the same shot
    // measured in the old size is what was on screen then)
    const [vw, vh] = size ?? this.visibleSize(), H = Math.max(1, this.el.clientHeight);
    const t = Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2);
    const a = this.shotAxes(s);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, behind = false;
    const q = new THREE.Vector3();
    for (const p of pts) {
      q.subVectors(p, a.tgt);
      const z = q.dot(a.d), den = this.isOrtho ? a.dist : a.dist - z;
      if (den <= 1e-6) { behind = true; continue; }
      const k = H / (2 * den * t);
      const sx = vw / 2 + q.dot(a.right) * k, sy = vh / 2 - q.dot(a.upS) * k;
      x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
    }
    if (!isFinite(x0)) return { inView: false, frac: Infinity, rect: [0, 0, 0, 0] };
    const inView = !behind && x0 >= marginPx && y0 >= Math.max(marginPx, topPx) && x1 <= vw - marginPx && y1 <= vh - marginPx;
    return { inView, frac: behind ? Infinity : Math.max((x1 - x0) / vw, (y1 - y0) / vh), rect: [x0, y0, x1, y1] };
  }
  /**
   * The same zoom, slid only as far as it takes to bring `pts` in with `marginPx` to spare (the rest of the view stays
   * where it was). Null when they don't fit at this zoom.
   */
  slideShot(pts: THREE.Vector3[], from: Shot = this.shot(), marginPx = 24, topPx = marginPx): Shot | null {
    const on = this.pointsOnScreen(pts, from, marginPx, topPx);
    if (on.inView) return from;
    if (!isFinite(on.frac)) return null;
    const [vw, vh] = this.visibleSize(), u = this.unitsPerPx(from), [x0, y0, x1, y1] = on.rect;
    const shift = (lo: number, hi: number, a: number, b: number) => {
      if (hi - lo > b - a) return NaN; // too big for this zoom
      if (lo < a) return lo - a;
      if (hi > b) return hi - b;
      return 0;
    };
    const ox = shift(x0, x1, marginPx, vw - marginPx), oy = shift(y0, y1, Math.max(marginPx, topPx), vh - marginPx);
    if (!isFinite(ox) || !isFinite(oy)) return null;
    const a = this.shotAxes(from);
    // (perspective: points nearer or further than the target move by a little more or less — a second step settles it)
    let s: Shot = from;
    for (let pass = 0; pass < 3; pass++) {
      const r = this.pointsOnScreen(pts, s, marginPx, topPx);
      if (r.inView) return s;
      const dx = shift(r.rect[0], r.rect[2], marginPx, vw - marginPx), dy = shift(r.rect[1], r.rect[3], Math.max(marginPx, topPx), vh - marginPx);
      if (!isFinite(dx) || !isFinite(dy)) return null;
      // a hair past the edge, so rounding can't leave it a pixel short
      const t = new THREE.Vector3(...s.target).addScaledVector(a.right, (dx + Math.sign(dx) * 2) * u).addScaledVector(a.upS, -(dy + Math.sign(dy) * 2) * u);
      s = { ...s, target: t.toArray() as Vec3 };
    }
    return this.pointsOnScreen(pts, s, marginPx, topPx).inView ? s : null;
  }
  /**
   * The least move that shows `pts` in the uncovered view, keeping the way you're looking: null when they're already
   * in it (and not shrunk below `minFrac` of it); a slide at the same zoom when that's enough; otherwise framed at
   * `fill` — which zooms out when they overflow, and in only when they've shrunk below `minFrac`.
   */
  leastShot(pts: THREE.Vector3[], opts: { minFrac?: number; fill?: number; marginPx?: number; topPx?: number; from?: Shot } = {}): Shot | null {
    if (!pts.length) return null;
    const cur = opts.from ?? this.shot(), m = opts.marginPx ?? 24, top = opts.topPx ?? m, minFrac = opts.minFrac ?? 0;
    const on = this.pointsOnScreen(pts, cur, m, top);
    const small = isFinite(on.frac) && on.frac < minFrac;
    if (on.inView && !small) return null;
    const ideal = this.fitShot(pts, cur.dir, cur.up, opts.fill ?? 0.62);
    if (small) return ideal;
    const slid = this.slideShot(pts, cur, m, top);
    if (slid) return slid;
    // too big for this zoom: back off just enough to frame them (never closer than it was)
    return { ...ideal, dist: Math.max(ideal.dist, cur.dist) };
  }
  /** is the person touching or dragging the view (a finger down, an arrow or the move gizmo held)? */
  get busy(): boolean { return this.pointers.size > 0 || !!this.handles?.dragging || !!this.gizmo?.dragging; }
  /** kept for older callers: a box's corners on screen now */
  boxOnScreen(box: THREE.Box3, marginPx = 16): { inView: boolean; frac: number } { return this.pointsOnScreen(boxCorners(box), this.settled(), marginPx); }
  /**
   * The shot that frames `pts` from direction `dir`: centred on them as they look from there, and exactly far enough
   * that they span `fill` of the uncovered view (perspective included — near parts look bigger).
   */
  fitShot(pts: THREE.Vector3[], dir: Vec3, up: Vec3, fill = 0.62): Shot {
    const H = Math.max(1, this.el.clientHeight), [vw, vh] = this.visibleSize();
    const t = Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2);
    const a = this.shotAxes({ target: [0, 0, 0], dir, up, dist: 1 });
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const p of pts) { const x = p.dot(a.right), y = p.dot(a.upS), z = p.dot(a.d); x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    if (!isFinite(x0)) return this.shot();
    let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const cz = (z0 + z1) / 2;
    let D = 1;
    // two passes: perspective pulls the near side's outline outwards, so re-centre on what's actually seen
    for (let pass = 0; pass < 3; pass++) {
      D = 1e-3;
      for (const p of pts) {
        const x = Math.abs(p.dot(a.right) - cx), y = Math.abs(p.dot(a.upS) - cy), z = p.dot(a.d) - cz;
        const needX = (x * H) / (vw * fill * t), needY = (y * H) / (vh * fill * t);
        D = Math.max(D, (this.isOrtho ? 0 : z) + Math.max(needX, needY));
        if (!this.isOrtho) D = Math.max(D, z + Math.max(0.5, (z1 - z0) * 0.05)); // never inside the subject
      }
      if (this.isOrtho) break;
      let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity;
      for (const p of pts) {
        const z = p.dot(a.d) - cz, k = 1 / Math.max(1e-6, D - z);
        const sx = (p.dot(a.right) - cx) * k * D, sy = (p.dot(a.upS) - cy) * k * D;
        sx0 = Math.min(sx0, sx); sx1 = Math.max(sx1, sx); sy0 = Math.min(sy0, sy); sy1 = Math.max(sy1, sy);
      }
      const ox = (sx0 + sx1) / 2, oy = (sy0 + sy1) / 2;
      if (Math.abs(ox) < 1e-6 && Math.abs(oy) < 1e-6) break;
      cx += ox; cy += oy;
    }
    const c = a.right.clone().multiplyScalar(cx).addScaledVector(a.upS, cy).addScaledVector(a.d, cz);
    return { target: c.toArray() as Vec3, dir: a.d.toArray() as Vec3, up: a.upS.toArray() as Vec3, dist: Math.min(50000, Math.max(1, D)) };
  }
  /** the shown bodies (and sketches) as points to frame: each body's box corners — cheap, and close enough to fit */
  scenePoints(): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    for (const b of this.bodies.values()) if (b.group.visible) out.push(...boxCorners(new THREE.Box3(new THREE.Vector3(...b.mesh.bbox[0]), new THREE.Vector3(...b.mesh.bbox[1]))));
    const sk = new THREE.Box3();
    this.sketchGroup.updateMatrixWorld(true);
    this.sketchGroup.traverse((o) => { if (((o as any).isLine || (o as any).isMesh || (o as any).isLineSegments2) && !o.userData.noFit && !this.previewish(o)) sk.expandByObject(o); });
    if (!sk.isEmpty()) out.push(...boxCorners(sk));
    return out;
  }
  /** target and distance that frame `box` (or, with nothing in the scene, the origin planes) */
  private framing(box?: THREE.Box3, dir: Vec3 = this.shot().dir, up: Vec3 = this.shot().up): Shot {
    let pts = box ? boxCorners(box) : this.scenePoints();
    if (!pts.length || (box && box.isEmpty())) { const S = Viewport.PLANE_SIZE; pts = boxCorners(new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(S, S, S))); }
    return this.fitShot(pts, dir, up, 0.82);
  }
  fit(animate = true, box?: THREE.Box3) {
    const s = this.shot();
    this.goTo(this.framing(box, s.dir, Math.abs(s.dir[2]) < 0.97 ? [0, 0, 1] : s.up), animate);
  }
  /**
   * Frame a box from a given direction (default: the current one) so it spans `fill` of the uncovered view — the
   * rest is room round it to work in.
   */
  frameBox(box: THREE.Box3, opts: { dir?: Vec3; up?: Vec3; fill?: number; animate?: boolean } = {}) {
    if (box.isEmpty()) return;
    const s = this.shot();
    this.goTo(this.fitShot(boxCorners(box), opts.dir ?? s.dir, opts.up ?? s.up, opts.fill ?? 0.62), opts.animate ?? true);
  }
  /**
   * Look along `-dir` at `center` from far enough that a w × h rectangle (across and up the screen) spans `fill` of
   * the uncovered view.
   */
  frameRect(center: Vec3, w: number, h: number, dir: Vec3, up: Vec3, fill = 0.7, animate = true) {
    this.goTo(this.rectShot(center, w, h, dir, up, fill), animate);
  }
  rectShot(center: Vec3, w: number, h: number, dir: Vec3, up: Vec3, fill = 0.7): Shot {
    const [vw, vh] = this.visibleSize(), H = Math.max(1, this.el.clientHeight);
    const t = Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2);
    const per = Math.max(Math.max(w, 1e-3) / (vw * fill), Math.max(h, 1e-3) / (vh * fill));
    return { target: center, dir, up, dist: Math.min(50000, Math.max(1, (per * H) / (2 * t))) };
  }
  /** world size of one screen pixel for a shot, at its target (the scale a straight-on sketch view keeps) */
  unitsPerPx(s: Shot | CamState = this.settled()): number {
    const H = Math.max(1, this.el.clientHeight);
    return (2 * s.dist * Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2)) / H;
  }
  /** a distance for a scale: so that one pixel covers `u` units at the target */
  distForUnitsPerPx(u: number): number { const H = Math.max(1, this.el.clientHeight); return Math.min(50000, Math.max(1, (u * H) / (2 * Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2)))); }
  /** a body's face or edge as drawn: its box (and a face's outward normal, area-weighted) */
  faceInfo(body: string, index: number): { box: THREE.Box3; normal: THREE.Vector3; pts: THREE.Vector3[] } | null {
    const m = this.bodies.get(body)?.mesh; if (!m || index < 0 || index * 2 >= m.faceGroups.length) return null;
    const s = m.faceGroups[index * 2], n = m.faceGroups[index * 2 + 1];
    const box = new THREE.Box3(), nrm = new THREE.Vector3(), v = m.vertices, t = m.triangles;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const pts: THREE.Vector3[] = [], every = Math.max(1, Math.ceil(n / 300));
    for (let i = s; i < s + n; i++) {
      if ((i - s) % every === 0) pts.push(new THREE.Vector3().fromArray(v, t[i * 3] * 3), new THREE.Vector3().fromArray(v, t[i * 3 + 1] * 3), new THREE.Vector3().fromArray(v, t[i * 3 + 2] * 3));
      a.fromArray(v, t[i * 3] * 3); b.fromArray(v, t[i * 3 + 1] * 3); c.fromArray(v, t[i * 3 + 2] * 3);
      box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
      // which way is out: the mesh's own normals (whatever way the triangle winds)
      const cr = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
      const vn = new THREE.Vector3(m.normals[t[i * 3] * 3], m.normals[t[i * 3] * 3 + 1], m.normals[t[i * 3] * 3 + 2]);
      nrm.addScaledVector(cr, cr.dot(vn) < 0 ? -1 : 1);
    }
    return { box, normal: nrm.lengthSq() > 1e-12 ? nrm.normalize() : nrm, pts };
  }
  edgeInfo(body: string, index: number): { box: THREE.Box3; normal: THREE.Vector3; pts: THREE.Vector3[] } | null {
    const m = this.bodies.get(body)?.mesh; if (!m || index < 0 || index * 2 >= m.edgeGroups.length) return null;
    const runs = this.edgesWith(m, index).map((i) => [m.edgeGroups[i * 2], m.edgeGroups[i * 2 + 1]] as const);
    const box = new THREE.Box3();
    for (const [s, n] of runs) for (let k = s; k < s + n; k++) box.expandByPoint(new THREE.Vector3(m.edges[k * 3], m.edges[k * 3 + 1], m.edges[k * 3 + 2]));
    // the faces either side face roughly this way: the normals of the mesh points along the edge
    const nrm = new THREE.Vector3(), tol = Math.max(1e-3, box.getSize(new THREE.Vector3()).length() * 1e-3) + 1e-3;
    const v = m.vertices, q = new THREE.Vector3();
    const near = (p: THREE.Vector3) => { for (const [s, n] of runs) for (let k = s; k + 1 < s + n; k += 2) { const a = new THREE.Vector3(m.edges[k * 3], m.edges[k * 3 + 1], m.edges[k * 3 + 2]), b = new THREE.Vector3(m.edges[k * 3 + 3], m.edges[k * 3 + 4], m.edges[k * 3 + 5]); if (new THREE.Line3(a, b).closestPointToPoint(p, true, new THREE.Vector3()).distanceTo(p) < tol) return true; } return false; };
    const bx = box.clone().expandByScalar(tol);
    for (let i = 0; i < v.length; i += 3) { q.fromArray(v, i); if (bx.containsPoint(q) && near(q)) nrm.add(new THREE.Vector3(m.normals[i], m.normals[i + 1], m.normals[i + 2])); }
    const pts: THREE.Vector3[] = [], every = Math.max(1, Math.ceil(runs.reduce((a, [, n]) => a + n, 0) / 200));
    for (const [s, n] of runs) for (let k = s; k < s + n; k += every) pts.push(new THREE.Vector3(m.edges[k * 3], m.edges[k * 3 + 1], m.edges[k * 3 + 2]));
    return { box, normal: nrm.lengthSq() > 1e-12 ? nrm.normalize() : nrm, pts };
  }
  bodyBox(body: string): THREE.Box3 | null {
    const m = this.bodies.get(body)?.mesh; if (!m) return null;
    return new THREE.Box3(new THREE.Vector3(...m.bbox[0]), new THREE.Vector3(...m.bbox[1]));
  }
  /** the isometric Home view, framing everything (or the origin planes in an empty part) */
  home(animate = true) {
    this.goTo(this.framing(undefined, HOME_VIEW, [0, 0, 1]), animate);
  }
  /** look straight at a plane, keeping what's in the middle of the view in the middle (projected onto the plane) */
  lookAtPlane(pl: PlaneDef, animate = true) {
    const n = new THREE.Vector3(...pl.normal);
    const x = new THREE.Vector3(...pl.xDir);
    const y = new THREE.Vector3().crossVectors(n, x).normalize();
    const s = this.settled();
    const tgt = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...pl.origin)).projectPoint(s.target, new THREE.Vector3());
    this.setView(n.toArray() as Vec3, y.toArray() as Vec3, animate, tgt.toArray() as Vec3, s.dist);
  }
  /**
   * What an orbit turns round: the point of the model under the finger where the drag started (so what you grab
   * stays put, as in Shapr3D); off the model, the middle of the view if the model is there, else the model's middle.
   */
  private orbitPivot: THREE.Vector3 | null = null;
  /**
   * How a drag turns the view: "object" turns round what you grab (above); "classic" always turns round the middle
   * of the view, as a turntable, and never moves the middle.
   */
  orbitMode: "object" | "classic" = "object";
  /**
   * Settings → Trackpad: a two-finger scroll slides the view (holding what's under the pointer, as a right-drag does)
   * and a pinch zooms. Off, a scroll zooms like a mouse wheel. The browser can't say which device a scroll came from,
   * so it's a switch rather than a guess.
   */
  trackpad = false;
  /** where a run of two-finger slides took its depth (the pointer rests while the fingers move) */
  private slideRun: { x: number; y: number; t: number; depth: number | null } | null = null;
  private pivotAt(clientX: number, clientY: number, touch = false): THREE.Vector3 | null {
    // what was grabbed: the body under the finger — or, a little off it, the nearest one (fingers aren't precise)
    let hit = this.bodyHitAt(clientX, clientY);
    if (!hit) {
      // drawn sketches and construction geometry pick with their own tolerance: turn round their middle
      const pk = this.pick(clientX, clientY, "any", touch);
      if (pk && (pk.kind === "sketch" || pk.kind === "profile")) {
        const box = new THREE.Box3();
        this.sketchGroup.updateMatrixWorld(true);
        for (const g of this.sketchGroup.children) if (g.userData.sketch === pk.sketch && g.visible) box.expandByObject(g);
        if (!box.isEmpty() && this.onScreenEnough(box, 1.2)) return box.getCenter(new THREE.Vector3());
      }
      if (pk?.kind === "construct") {
        const o = this.constructGroup.children.find((c) => c.userData.construct === pk.id);
        const g = o?.userData.geom as ConstructGeom | undefined;
        if (g) return new THREE.Vector3(...(g.kind === "point" ? g.p : g.at));
      }
      const reach = touch ? [16, 32] : [10, 20];
      search: for (const rr of reach) for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        hit = this.bodyHitAt(clientX + Math.cos(a) * rr, clientY + Math.sin(a) * rr);
        if (hit) break search;
      }
    }
    if (hit) {
      // the whole object is in view: turn round its middle, like turning it in your hand
      const bb = this.bodyBox(hit.body);
      if (bb && this.onScreenEnough(bb, 1.15)) return bb.getCenter(new THREE.Vector3());
      // zoomed in on part of a bigger object: turn round the feature grabbed — a hole, a boss, a face — if it's in view
      const fi = hit.face >= 0 ? this.faceInfo(hit.body, hit.face) : null;
      if (fi && !fi.box.isEmpty() && this.onScreenEnough(fi.box, 0.9)) return fi.box.getCenter(new THREE.Vector3());
      // a face that runs off screen too: the point itself
      return hit.point;
    }
    const sb = this.sceneBox();
    if (sb.isEmpty() || sb.distanceToPoint(this.target) <= sb.getSize(new THREE.Vector3()).length() * 0.15) return null;
    const c = sb.getCenter(new THREE.Vector3());
    return this.pointsOnScreen([c], this.state(), 0).inView ? c : null;
  }
  /** a box is on screen well enough to turn round its middle: its middle is in view and it isn't much bigger than the view */
  private onScreenEnough(box: THREE.Box3, maxFrac: number): boolean {
    const st = this.state();
    const on = this.pointsOnScreen(boxCorners(box), st, 0);
    return on.frac <= maxFrac && this.pointsOnScreen([box.getCenter(new THREE.Vector3())], st, 0).inView;
  }
  /** the body, face and point under a screen point */
  private bodyHitAt(clientX: number, clientY: number): { body: string; face: number; point: THREE.Vector3 } | null {
    const r = this.el.getBoundingClientRect();
    const rc = new THREE.Raycaster(); rc.ray.copy(this.rayAt(clientX - r.left, clientY - r.top));
    const solids: THREE.Object3D[] = [];
    for (const b of this.bodies.values()) if (b.group.visible) solids.push(b.solid);
    let hits = rc.intersectObjects(solids, false);
    if (this.section) hits = hits.filter((h) => this.clip.distanceToPoint(h.point) >= 0);
    const h = hits[0]; if (!h) return null;
    const b = [...this.bodies.values()].find((x) => x.solid === h.object); if (!b) return null;
    return { body: b.id, face: h.faceIndex != null ? findGroup(b.mesh.faceGroups, h.faceIndex) : -1, point: h.point.clone() };
  }
  /** the first point of a shown body under a screen point (null: nothing there) */
  surfaceAt(clientX: number, clientY: number): THREE.Vector3 | null {
    const r = this.el.getBoundingClientRect();
    const ray = this.rayAt(clientX - r.left, clientY - r.top);
    const rc = new THREE.Raycaster(); rc.ray.copy(ray);
    const solids: THREE.Object3D[] = [];
    for (const b of this.bodies.values()) if (b.group.visible) solids.push(b.solid);
    let hits = rc.intersectObjects(solids, false);
    if (this.section) hits = hits.filter((h) => this.clip.distanceToPoint(h.point) >= 0);
    return hits[0]?.point.clone() ?? null;
  }
  /**
   * Turn the view: a turntable about Z (see turntable.ts). It reaches straight overhead and straight underneath and
   * stops there; from the Top view a drag across spins the view about Z and a drag down tips it towards the Front; a
   * view that isn't level (straight at a sketch on a tilted face) comes level as the drag goes on. What's turned
   * round — the middle of the view, or what was grabbed (`orbitPivot`) — stays exactly where it is on screen.
   */
  orbit(dxPx: number, dyPx: number) {
    if (!this.rotateEnabled) return;
    const off = new THREE.Vector3().subVectors(this.persp.position, this.target);
    const dist = off.length() || this.distance;
    const d0 = off.clone().normalize();
    const t0 = tableOf(d0.toArray() as Vec3, this.persp.up.toArray() as Vec3);
    const from = viewOf(t0), to = viewOf(orbitStep(t0, dxPx, dyPx));
    // (the view as it is, not as rounded to turntable angles: exactly straight down counts as straight down, the rest
    // is taken as found, so a drag of nothing moves nothing)
    const basis = (dir: Vec3, up: Vec3) => { const z = new THREE.Vector3(...dir), y = new THREE.Vector3(...up), x = new THREE.Vector3().crossVectors(y, z); return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); };
    const rot = basis(to.dir, to.up).multiply(basis(from.dir, from.up).invert());
    const pivot = this.orbitPivot;
    // turning round a pivot that isn't the middle of the view: the middle swings round it too
    if (pivot) this.target.sub(pivot).applyQuaternion(rot).add(pivot);
    const up = new THREE.Vector3(...to.up);
    this.persp.up.copy(up); this.ortho.up.copy(up);
    this.persp.position.copy(this.target).addScaledVector(new THREE.Vector3(...to.dir), dist);
    this.persp.lookAt(this.target);
    this.updateProjection(); this.onCameraChange(); this.requestRender();
  }
  /**
   * How far what a pan took hold of is from the camera, along the line of sight (null: nothing in particular — the
   * depth of the middle of the view). With perspective, things nearer than the middle of the view cross the screen
   * faster than things behind it: a pan is sized for what was grabbed, so that stays under the pointer.
   */
  private grabDepth: number | null = null;
  /** the depth (along the line of sight) of the model under a screen point; null off the model, or with no perspective */
  private depthAt(clientX: number, clientY: number): number | null {
    if (this.isOrtho) return null;
    const p = this.surfaceAt(clientX, clientY);
    return p ? this.depthOf(p) : null;
  }
  private depthOf(p: THREE.Vector3): number {
    const look = new THREE.Vector3().subVectors(this.target, this.persp.position).normalize();
    return Math.max(this.persp.near * 2, p.clone().sub(this.persp.position).dot(look));
  }
  pan(dxPx: number, dyPx: number, depth: number | null = this.grabDepth) {
    const ps = this.pixelSize() * (depth != null && !this.isOrtho ? depth / Math.max(1e-9, this.distance) : 1);
    const cam = this.persp;
    cam.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const upv = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const d = right.multiplyScalar(-dxPx * ps).add(upv.multiplyScalar(dyPx * ps));
    this.target.add(d); this.persp.position.add(d);
    this.updateProjection(); this.onCameraChange(); this.requestRender();
  }
  /** what a run of wheel / pinch steps zooms towards (looked up once, where the pointer rests) */
  private zoomAnchor: { x: number; y: number; t: number; p: THREE.Vector3 | null } | null = null;
  /**
   * Zoom towards what's under the pointer: the point of the model there stays exactly under it (off the model, a
   * point at the depth of the middle of the view).
   */
  zoomAt(factor: number, clientX: number, clientY: number) {
    const rect = this.el.getBoundingClientRect();
    const now = performance.now(), za = this.zoomAnchor;
    let anchor: THREE.Vector3 | null;
    if (za && Math.hypot(za.x - clientX, za.y - clientY) < 4 && now - za.t < 450) { anchor = za.p; za.t = now; }
    else { anchor = this.surfaceAt(clientX, clientY); this.zoomAnchor = { x: clientX, y: clientY, t: now, p: anchor }; }
    this.zoomAbout(factor, anchor ?? this.pointOnViewPlane(clientX - rect.left, clientY - rect.top));
  }
  /** zoom by `factor` (under 1: closer) so that the point `p` stays where it is on screen */
  zoomAbout(factor: number, p: THREE.Vector3) {
    if (!isFinite(factor) || factor <= 0) return;
    const newDist = Math.min(1e5, Math.max(0.5, this.distance * factor));
    const f = newDist / this.distance;
    const dir = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize();
    this.target.copy(p.clone().add(this.target.clone().sub(p).multiplyScalar(f)));
    this.distance = newDist;
    this.persp.position.copy(this.target).addScaledVector(dir, newDist);
    this.updateProjection(); this.onCameraChange(); this.requestRender();
  }
  /** point under screen pixel on the plane through the target facing the camera */
  pointOnViewPlane(x: number, y: number): THREE.Vector3 {
    const ray = this.rayAt(x, y);
    const n = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize();
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(n, this.target);
    return ray.intersectPlane(pl, new THREE.Vector3()) ?? this.target.clone();
  }
  rayAt(x: number, y: number): THREE.Ray {
    const ndc = new THREE.Vector2((x / this.el.clientWidth) * 2 - 1, -(y / this.el.clientHeight) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.camera);
    return rc.ray;
  }
  rayFromEvent(e: { clientX: number; clientY: number }) {
    const r = this.el.getBoundingClientRect();
    return this.rayAt(e.clientX - r.left, e.clientY - r.top);
  }
  /** intersect a pointer with an arbitrary plane */
  planePoint(e: { clientX: number; clientY: number }, pl: PlaneDef): Vec3 | null {
    const ray = this.rayFromEvent(e);
    const p = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...pl.normal), new THREE.Vector3(...pl.origin));
    const out = ray.intersectPlane(p, new THREE.Vector3());
    if (!out) {
      // ray parallel: project the view-plane point instead
      const r = this.el.getBoundingClientRect();
      const q = this.pointOnViewPlane(e.clientX - r.left, e.clientY - r.top);
      p.projectPoint(q, q);
      return q.toArray() as Vec3;
    }
    return out.toArray() as Vec3;
  }

  // ------------------------------------------------------------------ picking
  pick(clientX: number, clientY: number, filter: PickFilter = this.filter, touch = false): Pick | null {
    if (filter === "none") return null;
    const rect = this.el.getBoundingClientRect();
    const x = clientX - rect.left, y = clientY - rect.top;
    const ray = this.rayAt(x, y);
    const rc = new THREE.Raycaster(); rc.ray.copy(ray);
    if (this.section) {
      // ignore hits on the clipped-away side
    }
    if (filter === "profile") return this.profilePicker?.(ray) ?? null;
    const tol = touch ? 16 : 8;
    if (filter === "line") {
      // a construction axis, an edge (straight, or a hole's rim), or a round face
      const c = this.pickConstruct(x, y, ray, ["axis"], tol);
      if (c) return c.pick;
      const e = this.pickEdge(x, y, touch ? 20 : 8);
      if (e) return e;
      return this.pickFace(rc, "any")?.pick ?? null;
    }
    if (filter === "point") {
      // a corner, a construction point, else an edge (its middle — or a round edge's centre)
      const v = this.pickVertex(x, y, tol + 4);
      const c = this.pickConstruct(x, y, ray, ["point"], tol);
      if (c && (!v || ray.origin.distanceTo(new THREE.Vector3(...c.pick.point)) <= ray.origin.distanceTo(new THREE.Vector3(...v.point)) + this.pixelSize() * 4)) return c.pick;
      if (v) return v;
      return this.pickEdge(x, y, touch ? 20 : 8);
    }
    if (filter === "plane" || filter === "surface") {
      const cp = this.pickConstruct(x, y, ray, ["plane"], tol);
      const hits = this.planesGroup.visible ? rc.intersectObjects(this.planesGroup.children, false) : [];
      const faceHit = this.pickFace(rc, filter === "surface" ? "surface" : "planarFace");
      // a construction plane in front of the model (or with nothing behind it) — unless an origin plane is nearer
      if (cp && (!faceHit || cp.dist < faceHit.dist) && !hits.some((hh) => hh.distance < cp.dist && this.isVisible(hh.point))) return cp.pick;
      const front = hits.filter((hh) => !faceHit || hh.distance < faceHit.dist && this.isVisible(hh.point));
      if (front.length) {
        // several translucent planes overlap on screen: prefer the one facing the camera clearly more squarely
        // (a wall seen edge-on is hard to aim at); when they face it about equally, as in the isometric Home
        // view, the nearest one wins, like a solid would
        // (judged from the view direction, not the tap's ray, so the answer doesn't drift across the screen)
        const look = this.camera.getWorldDirection(new THREE.Vector3());
        const facing = (o: THREE.Object3D) => { const n = new THREE.Vector3(0, 0, 1).applyQuaternion(o.quaternion); return Math.abs(n.dot(look)); };
        const best = Math.max(...front.map((hh) => facing(hh.object)));
        const h = front.filter((hh) => facing(hh.object) > best - 0.1).sort((a, b) => a.distance - b.distance)[0];
        return { kind: "stdPlane", name: h.object.userData.stdPlane, point: h.point.toArray() as Vec3 };
      }
      return faceHit?.pick ?? null;
    }
    if (filter === "any") {
      // construction points and axes are thin: right under the finger, they win; a construction plane only by
      // its outline, or where there's no model behind it
      const c = this.pickConstruct(x, y, ray, ["point", "axis", "plane"], tol);
      if (c && c.pick.kind === "construct" && c.pick.shape !== "plane") return c.pick;
      if (c && (c.border || !this.pickFace(rc, "any"))) return c.pick;
    }
    const region = filter === "any" ? this.regionPicker?.(ray) ?? null : null;
    if (region) {
      // a sketch region wins over the face it lies on (or anything behind it); an edge only when it isn't behind
      const rd = ray.origin.distanceTo(new THREE.Vector3(...region.point));
      const tol = this.pixelSize() * 2;
      const e = this.pickEdge(x, y, touch ? 14 : 8);
      if (e && ray.origin.distanceTo(new THREE.Vector3(...e.point)) <= rd + tol) return e;
      const fh = this.pickFace(rc, "any");
      if (!fh || fh.dist >= rd - tol) return region;
      return fh.pick;
    }
    if (filter === "edge" || filter === "any") {
      const e = this.pickEdge(x, y, touch ? (filter === "edge" ? 24 : 14) : 8);
      if (e) {
        if (filter === "edge") return e;
        // prefer edges only if close; faces otherwise
        return e;
      }
      if (filter === "edge") return null;
    }
    let fh = this.pickFace(rc, filter === "body" ? "any" : filter === "planarFace" ? "planarFace" : filter === "cylFace" ? "cylFace" : filter === "pushFace" ? "surface" : "any");
    if (!fh && filter === "cylFace") {
      // a tap on a hole's rim lands on the flat face round it: look a few pixels about for the hole's wall
      const r2 = new THREE.Raycaster();
      search: for (const rad of [tol * 0.5, tol]) for (let k = 0; k < 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        r2.ray.copy(this.rayAt(x + Math.cos(a) * rad, y + Math.sin(a) * rad));
        const h = this.pickFace(r2, "cylFace");
        if (h) { fh = h; break search; }
      }
    }
    if (!fh) return null;
    if (filter === "body") { const p = fh.pick as any; return { kind: "body", body: p.body, point: p.point }; }
    return fh.pick;
  }
  private pickFace(rc: THREE.Raycaster, which: "any" | "planarFace" | "cylFace" | "surface"): { pick: Pick; dist: number } | null {
    // see-through bodies let taps through to what's inside or behind them; only when nothing solid is under the
    // finger is a see-through body's own face picked (so with X-ray on for everything, faces still pick)
    const seen = (clear: boolean) => [...this.bodies.values()].filter((b) => b.group.visible && (b.solid.material as THREE.Material).transparent === clear).map((b) => b.solid);
    const cast = (objs: THREE.Object3D[]) => rc.intersectObjects(objs, false).filter((h) => !this.section || this.clip.distanceToPoint(h.point) >= -1e-6);
    let hits = cast(seen(false));
    if (!hits.length) hits = cast(seen(true));
    for (const h of hits) {
      const id = h.object.userData.body as string;
      const b = this.bodies.get(id)!;
      const tri = h.faceIndex ?? 0;
      const fi = findGroup(b.mesh.faceGroups, tri);
      if (fi < 0) continue;
      const ft = b.mesh.faceTypes[fi] ?? "";
      if (which === "planarFace" && ft !== "PLANE") return null;
      if (which === "cylFace" && ft !== "CYLINDRE") return null; // only the face you're looking at
      if (which === "surface" && ft !== "PLANE" && ft !== "CYLINDRE") return null;
      const n = h.face?.normal?.clone() ?? new THREE.Vector3(0, 0, 1);
      if (n.dot(rc.ray.direction) > 0) n.negate();
      return { pick: { kind: "face", body: id, index: fi, point: h.point.toArray() as Vec3, normal: n.toArray() as Vec3, faceType: ft }, dist: h.distance };
    }
    return null;
  }
  private pickEdge(x: number, y: number, tolPx: number): Pick | null {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    // every stretch of every edge is looked at on each move of the pointer: worked out in plain numbers (the view's
    // one matrix, no objects made per point), which is several times quicker on a part with thousands of edges
    this.camera.updateMatrixWorld();
    const m = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements;
    const sec = this.section ? this.clip : null;
    const cands: { d: number; body: string; index: number; point: THREE.Vector3 }[] = [];
    const tol2 = tolPx * tolPx;
    for (const b of this.bodies.values()) {
      if (!b.group.visible) continue;
      const pos = b.mesh.edges, eg = b.mesh.edgeGroups;
      for (let gi = 0; gi < eg.length / 2; gi++) {
        const s = eg[gi * 2], c = eg[gi * 2 + 1];
        let bd = Infinity, bk = -1, bt = 0;
        for (let k = s; k + 1 < s + c; k += 2) {
          const i = k * 3;
          const x0 = pos[i], y0 = pos[i + 1], z0 = pos[i + 2], x1 = pos[i + 3], y1 = pos[i + 4], z1 = pos[i + 5];
          if (sec && sec.normal.x * x0 + sec.normal.y * y0 + sec.normal.z * z0 + sec.constant < -1e-6 && sec.normal.x * x1 + sec.normal.y * y1 + sec.normal.z * z1 + sec.constant < -1e-6) continue;
          const w0 = m[3] * x0 + m[7] * y0 + m[11] * z0 + m[15], w1 = m[3] * x1 + m[7] * y1 + m[11] * z1 + m[15];
          if (w0 <= 0 || w1 <= 0) continue; // behind the camera
          if ((m[2] * x0 + m[6] * y0 + m[10] * z0 + m[14]) / w0 > 1 || (m[2] * x1 + m[6] * y1 + m[10] * z1 + m[14]) / w1 > 1) continue;
          const ax = ((m[0] * x0 + m[4] * y0 + m[8] * z0 + m[12]) / w0 + 1) / 2 * w, ay = (1 - (m[1] * x0 + m[5] * y0 + m[9] * z0 + m[13]) / w0) / 2 * h;
          const bx = ((m[0] * x1 + m[4] * y1 + m[8] * z1 + m[12]) / w1 + 1) / 2 * w, by = (1 - (m[1] * x1 + m[5] * y1 + m[9] * z1 + m[13]) / w1) / 2 * h;
          const vx = bx - ax, vy = by - ay, l2 = vx * vx + vy * vy || 1e-9;
          const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / l2));
          const dx = ax + vx * t - x, dy = ay + vy * t - y, d2 = dx * dx + dy * dy;
          if (d2 <= tol2 && d2 < bd) { bd = d2; bk = k; bt = t; }
        }
        if (bk >= 0) {
          const i = bk * 3;
          cands.push({ d: Math.sqrt(bd), body: b.id, index: gi, point: new THREE.Vector3(pos[i] + (pos[i + 3] - pos[i]) * bt, pos[i + 1] + (pos[i + 4] - pos[i + 1]) * bt, pos[i + 2] + (pos[i + 5] - pos[i + 2]) * bt) });
        }
      }
    }
    // closest on screen first — but only edges you can actually see
    cands.sort((p, q) => p.d - q.d);
    // (either half of a curve the kernel cut in two picks the same edge, so it lights up whole and counts once)
    for (const c of cands) if (this.isVisible(c.point)) return { kind: "edge", body: c.body, index: this.bodies.get(c.body)!.mesh.edgeJoin?.[c.index] ?? c.index, point: c.point.toArray() as Vec3 };
    return null;
  }
  /** is a world point on a visible surface/edge (not hidden behind any body)? */
  /**
   * What's on the line of sight to `p`: the first solid surface the view ray meets (where, how far, which way it
   * faces — towards the camera), how far `p` itself is, and the slack to allow for a point that lies on a face.
   */
  sightLine(p: THREE.Vector3): { dist: number; tol: number; hit: { distance: number; point: THREE.Vector3; normal: THREE.Vector3; body: string; face: number } | null } {
    const rc = new THREE.Raycaster();
    const dir = new THREE.Vector3();
    let origin: THREE.Vector3;
    if (this.camera === this.ortho) {
      dir.subVectors(this.target, this.persp.position).normalize();
      origin = p.clone().addScaledVector(dir, -Math.max(10000, this.distance * 10));
    } else {
      origin = this.persp.position.clone();
      dir.subVectors(p, origin).normalize();
    }
    rc.set(origin, dir);
    const dist = origin.distanceTo(p);
    const tol = Math.max(1e-3 * dist, this.pixelSize() * 1.5, 0.02);
    const solids = [...this.bodies.values()].filter((b) => b.group.visible && !(b.solid.material as THREE.Material).transparent).map((b) => b.solid);
    const h = rc.intersectObjects(solids, false).find((hh) => !this.section || this.clip.distanceToPoint(hh.point) >= -1e-6);
    if (!h) return { dist, tol, hit: null };
    const n = (h.face?.normal ?? new THREE.Vector3(0, 0, 1)).clone().transformDirection(h.object.matrixWorld);
    if (n.dot(dir) > 0) n.negate();
    const body = h.object.userData.body as string, b = this.bodies.get(body);
    const face = b ? findGroup(b.mesh.faceGroups, h.faceIndex ?? 0) : -1;
    return { dist, tol, hit: { distance: h.distance, point: h.point, normal: n, body, face } };
  }
  private solidMeshes() { return [...this.bodies.values()].filter((b) => b.group.visible).map((b) => b.solid); }
  /** every surface crossing along a ray from `p`, nearest first, and whether the ray leaves a solid there */
  private crossings(p: THREE.Vector3, dir: THREE.Vector3): { distance: number; exits: boolean }[] {
    const rc = new THREE.Raycaster(p, dir.clone().normalize());
    return rc.intersectObjects(this.solidMeshes(), false).map((h) => {
      const n = (h.face?.normal ?? new THREE.Vector3()).clone().transformDirection(h.object.matrixWorld);
      return { distance: h.distance, exits: n.dot(dir) > 0 };
    });
  }
  /** is a point inside the material of any visible body? (rays three ways: the first surface each meets faces away) */
  insideSolid(p: THREE.Vector3): boolean {
    let votes = 0;
    for (const d of [new THREE.Vector3(0.577, 0.577, 0.577), new THREE.Vector3(-0.71, 0.12, -0.69), new THREE.Vector3(0.05, -0.83, 0.55)]) {
      const c = this.crossings(p, d)[0];
      if (c?.exits) votes++;
    }
    return votes >= 2;
  }
  /** from a point inside the material, how far along `dir` until it comes out into the open (null: it doesn't) */
  exitDistance(p: THREE.Vector3, dir: THREE.Vector3): number | null {
    const c = this.crossings(p, dir).find((x) => x.exits);
    return c ? c.distance : null;
  }
  /** from a point in the open, how far along `dir` until it runs into material (Infinity: it never does) */
  freeDistance(p: THREE.Vector3, dir: THREE.Vector3, skip = 0): number {
    const c = this.crossings(p.clone().addScaledVector(dir.clone().normalize(), skip), dir).find((x) => !x.exits);
    return c ? c.distance + skip : Infinity;
  }
  /** one face of a body as it appears on screen: its triangles as an SVG path (viewport pixels), or "" */
  faceOnScreen(body: string, face: number): string {
    const b = this.bodies.get(body); if (!b || face < 0) return "";
    const fg = b.mesh.faceGroups, start = fg[face * 2], count = fg[face * 2 + 1];
    if (count == null) return "";
    const pos = (b.solid.geometry as THREE.BufferGeometry).getAttribute("position") as THREE.BufferAttribute;
    const tri = b.mesh.triangles, W = this.el.clientWidth, H = this.el.clientHeight;
    const v = new THREE.Vector3(), m = b.solid.matrixWorld;
    const scr = (i: number) => { v.fromBufferAttribute(pos, i).applyMatrix4(m).project(this.camera); return `${(((v.x + 1) / 2) * W).toFixed(1)},${(((1 - v.y) / 2) * H).toFixed(1)}`; };
    let d = "";
    for (let t = start; t < start + count; t++) d += `M${scr(tri[t * 3])}L${scr(tri[t * 3 + 1])}L${scr(tri[t * 3 + 2])}Z`;
    return d;
  }
  isVisible(p: THREE.Vector3): boolean {
    const rc = new THREE.Raycaster();
    const dir = new THREE.Vector3();
    let origin: THREE.Vector3;
    if (this.camera === this.ortho) {
      dir.subVectors(this.target, this.persp.position).normalize();
      origin = p.clone().addScaledVector(dir, -Math.max(10000, this.distance * 10));
    } else {
      origin = this.persp.position.clone();
      dir.subVectors(p, origin).normalize();
    }
    rc.set(origin, dir);
    const dist = origin.distanceTo(p);
    const solids = [...this.bodies.values()].filter((b) => b.group.visible && !(b.solid.material as THREE.Material).transparent).map((b) => b.solid);
    const hit = rc.intersectObjects(solids, false).find((hh) => !this.section || this.clip.distanceToPoint(hh.point) >= -1e-6);
    if (!hit) return true;
    // edges sit exactly on faces: allow a hair of slack, a few pixels' worth
    return hit.distance >= dist - Math.max(1e-3 * dist, this.pixelSize() * 1.5, 0.02);
  }

  // ------------------------------------------------------------------ input
  private bindInput() {
    const el = this.canvas;
    el.style.touchAction = "none";
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // touches emit compatibility mouse events afterwards; their default action would blur a size box we just focused
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("pointerdown", (e) => this.onDown(e));
    el.addEventListener("pointermove", (e) => this.onMove(e));
    el.addEventListener("pointerup", (e) => this.onUp(e));
    el.addEventListener("pointercancel", (e) => this.onCancel(e));
    el.addEventListener("pointerleave", () => { if (!this.pointers.size) { this.setHover(null); this.onHover(null); } });
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.userNav();
      if (e.ctrlKey && !e.deltaMode) { this.zoomAt(Math.exp(e.deltaY * 0.01), e.clientX, e.clientY); return; } // trackpad pinch
      if (this.trackpad) { this.slideBy(e); return; }
      this.zoomAt(Math.exp((e.deltaMode ? e.deltaY * 30 : e.deltaY) * 0.0015), e.clientX, e.clientY);
    }, { passive: false });
  }
  /** a two-finger scroll on a trackpad: the view moves with the fingers, what's under the pointer staying under it */
  private slideBy(e: WheelEvent) {
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.cssH : 1;
    const now = performance.now(), r = this.slideRun;
    if (!r || Math.hypot(r.x - e.clientX, r.y - e.clientY) > 4 || now - r.t > 450) this.slideRun = { x: e.clientX, y: e.clientY, t: now, depth: this.depthAt(e.clientX, e.clientY) };
    else r.t = now;
    // (a scroll's delta is the way the page would go: the fingers, and so the part, go the other way)
    this.pan(-e.deltaX * k, -e.deltaY * k, this.slideRun!.depth);
  }
  private onDown(e: PointerEvent) {
    capture(this.canvas, e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), type: e.pointerType, button: e.button });
    this.clearLong();
    if (this.pointers.size === 2) {
      if (this.gesture === "handler") this.handler?.cancel?.();
      this.gesture = "pinch"; this.zoomAnchor = null; this.userNav(); this.orbitPivot = null; this.hidePivot();
      this.pinchBase();
      return;
    }
    // a third finger (a palm, a slip): the first two carry on as they were
    if (this.pointers.size > 2) return;
    if (e.pointerType === "mouse" && (e.button === 1 || e.button === 2)) {
      // Shift + the middle button turns the view (as in Fusion); otherwise the middle and right buttons slide it
      this.gesture = e.button === 1 && e.shiftKey && this.rotateEnabled ? "orbit" : "pan"; this.panStart = true;
      if (this.gesture === "orbit") { this.orbitPivot = this.orbitMode === "object" ? this.pivotAt(e.clientX, e.clientY) : null; if (this.orbitPivot) this.showPivot(this.orbitPivot); }
      else this.grabDepth = this.depthAt(e.clientX, e.clientY);
      return;
    }
    if (this.handler?.down?.(e)) { this.gesture = "handler"; return; }
    this.gesture = "tapCandidate";
    if (e.pointerType !== "mouse") {
      this.longTimer = window.setTimeout(() => {
        if (this.gesture === "tapCandidate") {
          this.gesture = "none";
          this.onLongPress(this.pick(e.clientX, e.clientY, this.filter, true), e);
        }
      }, 550);
    }
  }
  /** the first two fingers down, as they are now */
  private pinchPair(): { d: number; mid: [number, number] } | null {
    const it = this.pointers.values(), a = it.next().value, b = it.next().value;
    if (!a || !b) return null;
    return { d: Math.hypot(a.x - b.x, a.y - b.y), mid: [(a.x + b.x) / 2, (a.y + b.y) / 2] };
  }
  /** a two-finger gesture starts (or carries on with a different pair of fingers): what they hold is found afresh */
  private pinchBase() {
    const pr = this.pinchPair(); if (!pr) { this.pinch = null; return; }
    const r = this.el.getBoundingClientRect();
    const anchor = this.surfaceAt(pr.mid[0], pr.mid[1]) ?? this.pointOnViewPlane(pr.mid[0] - r.left, pr.mid[1] - r.top);
    this.pinch = { d: pr.d, anchor };
  }
  private onMove(e: PointerEvent) {
    const p = this.pointers.get(e.pointerId);
    if (!p) {
      if (e.pointerType === "mouse") {
        if (this.handler?.hover) this.handler.hover(e);
        else this.hoverPick(e);
      }
      return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (this.gesture === "handler") { this.handler?.move?.(e); return; }
    if (this.gesture === "pinch") {
      const pr = this.pinchPair(), P = this.pinch;
      if (!pr || !P) return;
      // closer or further by how the fingers spread, about what they hold…
      if (pr.d > 10 && P.d > 10) this.zoomAbout(P.d / pr.d, P.anchor);
      P.d = pr.d;
      // …which then slides to stay under the middle of them (sized for how far away it is, so it keeps up exactly)
      const r = this.el.getBoundingClientRect(), at = this.worldToScreen(P.anchor.toArray() as Vec3);
      const mx = pr.mid[0] - r.left - at[0], my = pr.mid[1] - r.top - at[1];
      if (isFinite(mx) && isFinite(my) && (mx || my)) this.pan(mx, my, this.isOrtho ? null : this.depthOf(P.anchor));
      return;
    }
    if (this.gesture === "tapCandidate") {
      const moved = Math.hypot(e.clientX - p.sx, e.clientY - p.sy);
      if (moved > (p.type === "mouse" ? 4 : 9)) {
        this.clearLong();
        this.gesture = e.shiftKey || !this.rotateEnabled ? "pan" : "orbit";
        this.userNav();
        this.orbitPivot = this.gesture === "orbit" && this.orbitMode === "object" ? this.pivotAt(p.sx, p.sy, p.type !== "mouse") : null;
        if (this.orbitPivot) this.showPivot(this.orbitPivot);
        this.grabDepth = this.gesture === "pan" ? this.depthAt(p.sx, p.sy) : null;
      } else return;
    }
    if (this.panStart && (this.gesture === "pan" || this.gesture === "orbit")) { this.panStart = false; this.userNav(); }
    if (this.gesture === "orbit") this.orbit(dx, dy);
    else if (this.gesture === "pan") this.pan(dx, dy);
  }
  private onUp(e: PointerEvent) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    // a tap, not a drag: hold the view still while a second tap may come (as the double-tap checks time it)
    if (p && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 10) this.tapHold = performance.now() + (e.pointerType === "mouse" ? 400 : 450);
    this.clearLong();
    if (this.gesture === "handler") { this.handler?.up?.(e); this.gesture = "none"; return; }
    if (this.gesture === "pinch") {
      // one of three fingers lifted: the two still down carry on from where they are (no jump to a new pair's spread);
      // down to one finger, the gesture is over — that finger does nothing more until it's lifted too
      if (this.pointers.size >= 2) this.pinchBase();
      else { this.gesture = "none"; this.pinch = null; }
      return;
    }
    if (this.gesture === "tapCandidate" && p) {
      const pk = this.pick(e.clientX, e.clientY, this.filter, e.pointerType !== "mouse");
      this.onTap(pk, e);
    }
    // right-click without dragging = context menu (right-drag still pans)
    if (this.gesture === "pan" && p && p.button === 2 && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < 5)
      this.onLongPress(this.pick(e.clientX, e.clientY, this.filter, false), e);
    if (!this.pointers.size) { this.gesture = "none"; this.orbitPivot = null; this.grabDepth = null; this.hidePivot(); }
  }
  private onCancel(e: PointerEvent) {
    this.pointers.delete(e.pointerId);
    this.clearLong();
    if (this.gesture === "handler") { this.handler?.cancel?.(); this.gesture = "none"; }
    if (this.gesture === "pinch" && this.pointers.size >= 2) { this.pinchBase(); return; }
    if (!this.pointers.size) { this.gesture = "none"; this.pinch = null; this.orbitPivot = null; this.grabDepth = null; this.hidePivot(); }
    else if (this.gesture === "pinch") { this.gesture = "none"; this.pinch = null; }
  }
  private panStart = false;
  /** a small mark where the view is turning round, while it turns */
  private pivotMark: { el: HTMLElement; lbl: { set: (p: Vec3) => void; remove: () => void } } | null = null;
  private showPivot(p: THREE.Vector3) {
    this.hidePivot();
    const el = document.createElement("div"); el.className = "orbit-pivot";
    this.pivotMark = { el, lbl: this.addLabel(el, p.toArray() as Vec3) };
    requestAnimationFrame(() => el.classList.add("on"));
  }
  private hidePivot() {
    const m = this.pivotMark; if (!m) return;
    this.pivotMark = null;
    m.el.classList.remove("on");
    setTimeout(() => m.lbl.remove(), 220);
  }
  /** the person is moving the view: any automatic move stops where it is, and framing knows they've taken over */
  userNav() {
    this.navCount++;
    if (this.anim) { this.anim = null; }
  }
  private clearLong() { if (this.longTimer) { clearTimeout(this.longTimer); this.longTimer = null; } }
  private hoverRaf = 0;
  private hoverPick(e: PointerEvent) {
    if (this.hoverRaf) return;
    this.hoverRaf = requestAnimationFrame(() => {
      this.hoverRaf = 0;
      const pk = this.pick(e.clientX, e.clientY);
      this.setHover(pk);
      this.onHover(pk, e);
    });
  }

  // ------------------------------------------------------------------ loop
  requestRender() { this.needsRender = true; this.wake(); }
  /**
   * Frames only while there's something to draw: a render asked for, or the camera or the insets gliding. Idle, no
   * frame callback runs at all (a loop polling 60 times a second kept phones awake for nothing).
   */
  private looping = false;
  private wake() {
    if (this.looping) return;
    this.looping = true;
    requestAnimationFrame(this.tick);
  }
  private tick = () => {
    this.frame();
    if (this.needsRender || this.anim || this.insetAnim) requestAnimationFrame(this.tick);
    else this.looping = false;
  };
  private lastH = 0;
  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    // vertical FOV is fixed, so a shorter viewport would shrink the model: scale the camera
    // distance with the height so one pixel always covers the same amount of model
    if (this.lastH && h !== this.lastH && !this.anim) {
      const f = h / this.lastH;
      const dir = new THREE.Vector3().subVectors(this.persp.position, this.target).normalize();
      this.distance *= f;
      this.persp.position.copy(this.target).addScaledVector(dir, this.distance);
    }
    this.lastH = h; this.cssW = w; this.cssH = h;
    this.renderer.setSize(w, h, false);
    this.constructGroup.traverse((o: any) => { if (o.material instanceof LineMaterial) o.material.resolution.set(w, h); });
    this.updateProjection();
    this.requestRender();
  }
  private frame() {
    const now = performance.now();
    if (this.insetAnim && now >= this.insetAnim.t0) { // (before t0 it's holding still for a double tap: see setInsets)
      const t = Math.min(1, (now - this.insetAnim.t0) / 240);
      const k = 1 - Math.pow(1 - t, 3);
      const a = this.insetAnim.from, b = this.insetsTo;
      this.insets = { right: a.right + (b.right - a.right) * k, bottom: a.bottom + (b.bottom - a.bottom) * k, top: a.top + (b.top - a.top) * k };
      if (t >= 1) { this.insets = { ...b }; this.insetAnim = null; }
      this.updateProjection(); this.onCameraChange(); this.needsRender = true;
    }
    if (this.anim) {
      const t = Math.min(1, (performance.now() - this.anim.t0) / this.anim.dur);
      const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      const a = this.anim.from, b = this.anim.to;
      const tgt = a.target.clone().lerp(b.target, k);
      const da = a.pos.clone().sub(a.target).normalize(), db = b.pos.clone().sub(b.target).normalize();
      const dir = slerpDir(da, db, k);
      // zoom evenly: the distance changes by the same factor each moment (a long zoom doesn't rush at the end)
      const dist = a.dist * Math.pow(b.dist / Math.max(1e-9, a.dist), k);
      const up = slerpDir(a.up.clone().normalize(), b.up.clone().normalize(), k);
      this.applyState({ target: tgt, pos: tgt.clone().addScaledVector(dir, dist), up, dist });
      if (t >= 1) this.anim = null;
    }
    if (!this.needsRender) return;
    this.needsRender = false;
    // the overlays below project with the camera: bring its matrices up to date first (the renderer only does that
    // inside render(), so they'd otherwise trail a frame behind — and stay there once the view stops moving)
    this.camera.updateMatrixWorld();
    this.updateLabels();
    // the controls on the model, laid out together: the move control first (it stays put), then the size arrows
    // round it, then every value tag clear of all of them
    this.room.reset(this.handles?.active || this.gizmo?.active ? this.el : undefined);
    this.gizmo?.update();
    this.handles?.update();
    layoutPills(this.el, this.room);
    ZEBRA_PERIOD.value = Math.max(1e-4, this.pixelSize() * 10); // each stripe ~10 px wide at the orbit target
    if (LAYERS.h.value > 0) {
      // at least ~4 px between lines at the orbit target: zoomed out, every 2nd, 5th, 10th… layer
      const need = (this.pixelSize() * 4) / LAYERS.h.value;
      let st = 1; for (const k of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]) { st = k; if (k >= need) break; }
      if (st !== LAYERS.step.value) { LAYERS.step.value = st; this.onLayerStep?.(st); }
    }
    this.renderer.render(this.scene, this.camera);
    this.viewCube?.render();
  }
  /**
   * A clean product shot for the parts grid and 3MF files: every visible body from the usual ¾ view,
   * transparent background, no grid, sketches, highlights or section cut. null when there's nothing to show.
   */
  renderThumbnail(w = 320, h = 240, type: "image/webp" | "image/png" = "image/webp"): string | null {
    const vis = [...this.bodies.values()].filter((b) => b.group.visible);
    if (!vis.length) return null;
    const box = new THREE.Box3();
    for (const b of vis) box.expandByObject(b.solid);
    if (box.isEmpty()) return null;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(1e-3, sphere.radius);
    const fovDeg = 30, half = THREE.MathUtils.degToRad(fovDeg) / 2, aspect = w / h;
    const dist = (r / Math.sin(Math.min(half, Math.atan(Math.tan(half) * aspect)))) * 1.04;
    const cam = new THREE.PerspectiveCamera(fovDeg, aspect, dist / 50, dist * 50);
    cam.up.set(0, 0, 1);
    cam.position.copy(sphere.center).addScaledVector(new THREE.Vector3(...HOME_VIEW).normalize(), dist);
    cam.lookAt(sphere.center);
    const light = new THREE.DirectionalLight(0xffffff, 1.4); light.position.set(0.6, -0.4, 1);
    cam.add(light); this.scene.add(cam);
    const hide = [this.helpers, this.sketchGroup, this.constructGroup, this.overlayGroup, this.capGroup, this.loadGroup].filter((o) => o.visible);
    for (const o of hide) o.visible = false;
    const layerH = LAYERS.h.value; LAYERS.h.value = 0;
    const bg = this.scene.background; this.scene.background = null;
    try { return this.shoot(this.scene, cam, w, h, type); }
    finally {
      this.scene.background = bg;
      for (const o of hide) o.visible = true;
      LAYERS.h.value = layerH;
      this.scene.remove(cam);
      this.requestRender();
    }
  }
  /**
   * A picture of something that isn't in the view (a test print, a gauge): its meshes with their outlines, as big as they
   * fit. `from`: where it's looked at from.
   */
  pictureOf(meshes: BodyMesh[], w = 320, h = 200, from: Vec3 = [0.3, -1, 0.95], color = "#7aa2c9"): string | null {
    if (!meshes.length) return null;
    const scene = new THREE.Scene(), made: { dispose(): void }[] = [], look = new THREE.Vector3(...from).normalize(), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    const right = new THREE.Vector3(0, 0, 1).cross(look).normalize(), up = look.clone().cross(right), box = [Infinity, Infinity, -Infinity, -Infinity], all = new THREE.Box3(), v = new THREE.Vector3();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8c9aa6, 1.6));
    const light = new THREE.DirectionalLight(0xffffff, 1.6); light.position.copy(look).addScaledVector(right, -0.5).addScaledVector(up, 0.7); scene.add(light);
    for (const m of meshes) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(m.vertices, 3)); g.setAttribute("normal", new THREE.BufferAttribute(m.normals, 3)); g.setIndex(new THREE.BufferAttribute(m.triangles, 1));
      const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }), edges = m.edges.length ? new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(m.edges, 3)) : new THREE.EdgesGeometry(g, 35), line = new THREE.LineBasicMaterial({ color: C.edge, transparent: true, opacity: 0.8 });
      made.push(g, mat, edges, line); scene.add(new THREE.Mesh(g, mat), new THREE.LineSegments(edges, line));
      for (let i = 0; i < m.vertices.length; i += 3) { v.set(m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]); all.expandByPoint(v); const x = v.dot(right), y = v.dot(up); box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
    }
    const mid = all.getCenter(new THREE.Vector3()), r = all.getSize(new THREE.Vector3()).length(), half = Math.max((box[2] - box[0]) / 2, ((box[3] - box[1]) / 2) * (w / h)) * 1.06;
    // (looked at along `look`, the middle of what's seen in the middle of the picture)
    mid.addScaledVector(right, (box[0] + box[2]) / 2 - mid.dot(right)).addScaledVector(up, (box[1] + box[3]) / 2 - mid.dot(up));
    cam.left = -half; cam.right = half; cam.top = (half * h) / w; cam.bottom = (-half * h) / w; cam.near = 0.01; cam.far = 4 * r;
    cam.up.set(0, 0, 1); cam.position.copy(mid).addScaledVector(look, 2 * r); cam.lookAt(mid); cam.updateProjectionMatrix();
    try { return this.shoot(scene, cam, w, h, "image/png"); } finally { for (const x of made) x.dispose(); }
  }
  /** a scene drawn off screen, at twice the size and scaled down */
  private shoot(scene: THREE.Scene, cam: THREE.Camera, w: number, h: number, type: "image/webp" | "image/png"): string {
    const clip = this.renderer.localClippingEnabled; this.renderer.localClippingEnabled = false;
    const prevColor = this.renderer.getClearColor(new THREE.Color()), prevAlpha = this.renderer.getClearAlpha();
    const S = 2, W = w * S, H = h * S;
    const rt = new THREE.WebGLRenderTarget(W, H, { samples: 4 });
    rt.texture.colorSpace = THREE.SRGBColorSpace;
    const px = new Uint8Array(W * H * 4);
    try {
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.setRenderTarget(rt);
      this.renderer.clear();
      this.renderer.render(scene, cam);
      this.renderer.readRenderTargetPixels(rt, 0, 0, W, H, px);
    } finally {
      this.renderer.setRenderTarget(null);
      this.renderer.setClearColor(prevColor, prevAlpha);
      this.renderer.localClippingEnabled = clip;
      rt.dispose();
      this.requestRender();
    }
    const big = document.createElement("canvas"); big.width = W; big.height = H;
    const g = big.getContext("2d")!;
    const img = g.createImageData(W, H);
    for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4); // GL rows are bottom-up
    g.putImageData(img, 0, 0);
    const out = document.createElement("canvas"); out.width = w; out.height = h;
    const o2 = out.getContext("2d")!;
    o2.imageSmoothingQuality = "high";
    o2.drawImage(big, 0, 0, w, h);
    return out.toDataURL(type, 0.85);
  }
  snapshot(w = 320, h = 240): string {
    this.renderer.render(this.scene, this.camera);
    const c = document.createElement("canvas"); c.width = w; c.height = h;
    const g = c.getContext("2d")!;
    const sw = this.canvas.width, sh = this.canvas.height;
    const s = Math.max(w / sw, h / sh);
    g.drawImage(this.canvas, (w - sw * s) / 2, (h - sh * s) / 2, sw * s, sh * s);
    return c.toDataURL("image/webp", 0.7);
  }
}

interface CamState { target: THREE.Vector3; pos: THREE.Vector3; up: THREE.Vector3; dist: number }
/** a camera shot: what it looks at, the way back to the camera from there, which way is up, how far */
export interface Shot { target: Vec3; dir: Vec3; up: Vec3; dist: number }
export function boxCorners(b: THREE.Box3): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  if (b.isEmpty()) return out;
  for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) out.push(new THREE.Vector3(x, y, z));
  return out;
}

function slerpDir(a: THREE.Vector3, b: THREE.Vector3, t: number) {
  const dot = Math.max(-1, Math.min(1, a.dot(b)));
  if (dot > 0.9999) return a.clone().lerp(b, t).normalize();
  if (dot < -0.9999) {
    const perp = Math.abs(a.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const axis = new THREE.Vector3().crossVectors(a, perp).normalize();
    return a.clone().applyAxisAngle(axis, Math.PI * t);
  }
  const th = Math.acos(dot);
  const s = Math.sin(th);
  return a.clone().multiplyScalar(Math.sin((1 - t) * th) / s).add(b.clone().multiplyScalar(Math.sin(t * th) / s)).normalize();
}
function findGroup(groups: Int32Array, tri: number): number {
  let lo = 0, hi = groups.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = groups[mid * 2], c = groups[mid * 2 + 1];
    if (tri < s) hi = mid - 1; else if (tri >= s + c) lo = mid + 1; else return mid;
  }
  return -1;
}
/** per-vertex colour (linear) from a mesh's painted faces; unpainted faces get `base` */
function paintColors(m: BodyMesh, base: string): Float32Array {
  const col = new Float32Array(m.vertices.length);
  const cache = new Map<string, THREE.Color>();
  const cOf = (hex: string) => { let c = cache.get(hex); if (!c) { c = new THREE.Color(hex); cache.set(hex, c); } return c; };
  const b = cOf(base);
  for (let i = 0; i < col.length; i += 3) { col[i] = b.r; col[i + 1] = b.g; col[i + 2] = b.b; }
  const fc = m.faceColors!;
  for (let g = 0; g < fc.length; g++) {
    const hex = fc[g]; if (!hex) continue;
    const c = cOf(hex), s = m.faceGroups[g * 2], n = m.faceGroups[g * 2 + 1];
    for (let k = s * 3; k < (s + n) * 3; k++) { const vi = m.triangles[k] * 3; col[vi] = c.r; col[vi + 1] = c.g; col[vi + 2] = c.b; }
  }
  return col;
}
function disposeObj(o: THREE.Object3D) {
  o.traverse((x: any) => { if (x.geometry && x.geometry !== undefined && !x.userData?.sharedGeo) x.geometry.dispose?.(); if (x.material) x.material.dispose?.(); });
}

// ---------------------------------------------------------------- view cube
class ViewCube {
  private faceTex: THREE.Texture[] = [];
  /** the faces' labels on light tiles, or dark ones in the dark theme */
  paintFaces(dark: boolean) {
    for (const t of this.faceTex) {
      const c = t.image as HTMLCanvasElement, g = c.getContext("2d")!;
      g.clearRect(0, 0, 128, 128);
      g.fillStyle = dark ? "#33404a" : "#f6f7f5"; g.fillRect(0, 0, 128, 128);
      g.strokeStyle = dark ? "#5d6e7a" : "#8a99a4"; g.lineWidth = 6; g.strokeRect(3, 3, 122, 122);
      g.fillStyle = dark ? "#e6ecef" : "#1f2933"; g.font = "600 30px 'Geist Sans', sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.fillText(c.dataset.label ?? "", 64, 66);
      t.needsUpdate = true;
    }
  }
  canvas: HTMLCanvasElement;
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  cam = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
  cube: THREE.Mesh;
  constructor(private vp: Viewport) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "viewcube";
    vp.el.append(this.canvas);
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(84, 84, false);
    const faces: [string, Vec3, Vec3][] = [
      ["Right", [1, 0, 0], [0, 0, 1]], ["Left", [-1, 0, 0], [0, 0, 1]], ["Back", [0, 1, 0], [0, 0, 1]],
      ["Front", [0, -1, 0], [0, 0, 1]], ["Top", [0, 0, 1], [0, 1, 0]], ["Bottom", [0, 0, -1], [0, -1, 0]],
    ];
    const mats = faces.map(([label]) => {
      const c = document.createElement("canvas"); c.width = c.height = 128;
      c.dataset.label = label;
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
      return new THREE.MeshBasicMaterial({ map: t });
    });
    this.faceTex = mats.map((m) => m.map!);
    this.paintFaces(false);
    // BoxGeometry material order: +x,-x,+y,-y,+z,-z ; fix text orientation for Z-up by rotating textures
    this.cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mats);
    this.fixUVs();
    this.scene.add(this.cube);
    const axes = new THREE.AxesHelper(1.5); axes.position.set(-1.01, -1.01, -1.01); this.scene.add(axes);
    // the part of the cube a click would use — a face's middle, an edge, a corner — lit up while the pointer is over it
    this.hl = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xf2b33d, transparent: true, opacity: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    this.hl.visible = false;
    this.scene.add(this.hl);
    // press and drag on the cube turns the view (round the middle of the view, the cube moving with the pointer, as
    // dragging the model does); a press that doesn't move is a tap: that face, edge or corner's view
    this.canvas.style.touchAction = "none";
    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || this.press) return;
      this.press = { id: e.pointerId, x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, dragging: false };
      capture(this.canvas, e.pointerId);
      // touch has no hover: light up what the finger is on while it's down
      if (e.pointerType !== "mouse") this.hover(this.regionAt(e));
    });
    this.canvas.addEventListener("pointermove", (e) => {
      const p = this.press;
      if (!p || p.id !== e.pointerId) { if (e.pointerType === "mouse") this.hover(this.regionAt(e)); return; }
      if (!p.dragging) {
        if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < (e.pointerType === "mouse" ? 4 : 9)) return;
        p.dragging = true;
        this.hover(null);
        this.canvas.style.cursor = "grabbing";
        vp.userNav();
      }
      // the cube is small: across it (84 px) turns the view about a quarter turn
      vp.orbit((e.clientX - p.x) * CUBE_DRAG, (e.clientY - p.y) * CUBE_DRAG);
      p.x = e.clientX; p.y = e.clientY;
    });
    this.canvas.addEventListener("pointerleave", () => { if (!this.press) this.hover(null); });
    this.canvas.addEventListener("pointercancel", () => { this.press = null; this.canvas.style.cursor = ""; this.hover(null); });
    this.canvas.addEventListener("pointerup", (e) => {
      const p = this.press;
      if (p && p.id !== e.pointerId) return;
      this.press = null;
      if (p?.dragging) {
        this.canvas.style.cursor = "";
        if (e.pointerType === "mouse") this.hover(this.regionAt(e));
        return;
      }
      const dir = this.regionAt(e);
      if (e.pointerType !== "mouse") setTimeout(() => this.hover(null), 220);
      if (!dir) return;
      const up: Vec3 = Math.abs(dir[2]) === 1 && dir[0] === 0 && dir[1] === 0 ? [0, dir[2] > 0 ? 1 : -1, 0] : [0, 0, 1];
      this.flash = performance.now();
      this.animate();
      vp.navCount++;
      vp.setView(dir, up);
    });
  }
  /** a press on the cube: where it started and last was, and whether it has become a drag */
  private press: { id: number; x: number; y: number; sx: number; sy: number; dragging: boolean } | null = null;
  private hl: THREE.Mesh;
  private hlDir: Vec3 | null = null;
  private hlSince = 0;
  private flash = 0;
  private raf = 0;
  /** which part of the cube is under the pointer: the view direction a click there gives (face, edge or corner) */
  private regionAt(e: { clientX: number; clientY: number }): Vec3 | null {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const rc = new THREE.Raycaster(); rc.setFromCamera(ndc, this.cam);
    const h = rc.intersectObject(this.cube)[0];
    if (!h) return null;
    const p = h.point;
    const dir: Vec3 = [snap(p.x), snap(p.y), snap(p.z)];
    return dir.some((x) => x !== 0) ? dir : null;
  }
  private hover(dir: Vec3 | null) {
    const same = !!dir && !!this.hlDir && dir.every((v, i) => v === this.hlDir![i]);
    if (same || (!dir && !this.hlDir)) return;
    this.hlDir = dir;
    if (!this.press?.dragging) this.canvas.style.cursor = dir ? "pointer" : "grab";
    this.canvas.title = dir ? `${viewName(dir)} view · drag to turn` : "Drag to turn the view";
    if (dir) {
      // a block over that part of the cube: out to the surface along the axes it faces, the middle band along the rest
      const lo = (v: number) => (v > 0 ? 0.6 : v < 0 ? -1.02 : -0.6), hi = (v: number) => (v > 0 ? 1.02 : v < 0 ? -0.6 : 0.6);
      const size = dir.map((v) => hi(v) - lo(v)), mid = dir.map((v) => (hi(v) + lo(v)) / 2);
      this.hl.scale.set(size[0], size[1], size[2]);
      this.hl.position.set(mid[0], mid[1], mid[2]);
      this.hl.visible = true;
      this.hlSince = performance.now();
    }
    this.animate();
  }
  /** fade in, a gentle pulse while it's held, a brighter flash on click; fade out when the pointer leaves */
  private animate() {
    if (this.raf) return;
    const step = () => {
      this.raf = 0;
      const m = this.hl.material as THREE.MeshBasicMaterial, now = performance.now();
      let target: number;
      if (this.hlDir) {
        const t = (now - this.hlSince) / 1000;
        target = 0.42 + 0.14 * Math.sin(t * Math.PI * 2 * 0.9);
        const f = Math.max(0, 1 - (now - this.flash) / 350);
        target = Math.min(0.9, target + 0.45 * f);
        m.opacity += (target - m.opacity) * Math.min(1, t < 0.15 ? 0.35 : 0.25);
      } else {
        m.opacity *= 0.7;
        if (m.opacity < 0.02) { m.opacity = 0; this.hl.visible = false; this.render(); return; }
      }
      this.render();
      this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
  private fixUVs() {
    // BoxGeometry maps textures with +Y up for side faces; with our Z-up world, rotate per face
    const g = this.cube.geometry as THREE.BoxGeometry;
    const uv = g.getAttribute("uv") as THREE.BufferAttribute;
    const rot = (face: number, turns: number) => {
      for (let i = face * 4; i < face * 4 + 4; i++) {
        let u = uv.getX(i) - 0.5, v = uv.getY(i) - 0.5;
        for (let t = 0; t < turns; t++) [u, v] = [-v, u];
        uv.setXY(i, u + 0.5, v + 0.5);
      }
    };
    // faces: 0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z
    rot(0, 3); rot(1, 1); rot(2, 2); rot(3, 0); rot(4, 0); rot(5, 2);
    // +y and -y: Box maps them looking down the Y axis with Z as "v"; adjust
    uv.needsUpdate = true;
  }
  render() {
    const dir = new THREE.Vector3().subVectors(this.vp.persp.position, this.vp.target).normalize();
    this.cam.position.copy(dir.multiplyScalar(5));
    this.cam.up.copy(this.vp.persp.up);
    this.cam.lookAt(0, 0, 0);
    this.renderer.render(this.scene, this.cam);
  }
}
const snap = (v: number) => (v > 0.6 ? 1 : v < -0.6 ? -1 : 0);
/** a drag on the view cube turns the view this many times as far as the same drag on the model (the cube is small) */
const CUBE_DRAG = 3.4;
/** "Top", "Front Right", "Top Front Right"… for a view cube direction */
function viewName(d: Vec3): string {
  const parts = [d[2] > 0 ? "Top" : d[2] < 0 ? "Bottom" : "", d[1] < 0 ? "Front" : d[1] > 0 ? "Back" : "", d[0] > 0 ? "Right" : d[0] < 0 ? "Left" : ""];
  return parts.filter(Boolean).join(" ");
}
