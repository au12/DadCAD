// DadCAD application controller: document, history, modes, selection and all chrome.
import { type PrintVersion, recordPrint, unpackSnapshot } from "./core/prints";
import { installBack } from "./ui/back";
import * as wake from "./ui/wakelock";
import * as THREE from "three";
import { parseDXF, parseSVG, primsBox, scalePrim, sketchToPrims, toDXF, toSVG, type VPrim } from "./io/vector";
import { askUnits } from "./ui/units";
import { meshAsRead } from "./io/meshunits";
import { evaluate, fmt, fmtBare, paramCtx, trimNum, wrapDeg, wrapTurn, type EvalCtx, type Units } from "./core/expr";
import { findRegions, pointInRegion } from "./core/regions";
import {
  activeFeatures, BODY_COLORS, stampToday, CONSTRUCT_SHAPE, constructsUsedBy, FEATURE_LABEL, MATERIALS, newDoc, sketchesUsedBy, STD_PLANES, uid,
  type BodyMeta, type CadDoc, type ConstructFeature, type ConstructGeom, type ConstructKind, type EdgeRef, type FaceRef, type Feature, type FeatureType, type GeoRef, type ImportFeature, type PlaneDef, type PrintLoad, type SketchFeature, type V2, type Vec3,
} from "./core/types";
import { planeFromNormal, toLocal, toWorld } from "./core/vec";
import { Kernel, type Clearance, type FaceInfo, type PrintIssue } from "./kernel/client";
import type { BodyMesh, EvalResult, FeatureStatus } from "./kernel/engine";
import { gapLimit, measureThin, thinColors, type ThinResult } from "./view/thin";
import { between, deltaOf } from "./core/measure";
import { acrossLayers, analyze as analyzePrint, layerFit, loadFrame, rotationTo, stressDir, suggest as suggestOrientation, triAt, type LayerFit, type LoadKind, type Suggestion } from "./view/print";
import { buildSketchDisplay, DEFAULT_SNAP, segsOf, Sketcher, type SketchTool, type SnapConfig } from "./sketcher/sketcher";
import { byKey, CONSTRAIN, DESK_CONSTRAIN, DESK_MODIFY, DIMENSION, DRAW, familyOf, lastOf, MODIFY, PHOTO, remember, SELECT_HINT, toolInfo, toolName, type SkFamily, type SkTool } from "./ui/sketchtools";
import { isSystem } from "./core/solver";
import { type SyncStatus, Store, type ProjectInfo } from "./storage/store";
import { dataUrlBytes, downloadBlob, printColors, read3MF, safeName, to3MF, toSTL } from "./io/export";
import { projectConstruct } from "./sketcher/ops";
import { modelSnapData, type ModelSnaps } from "./sketcher/snapping";
import { alignMove, bodyKeyPoints, type KeyPt } from "./view/movesnap";
import { LIBRARY_KINDS, partName } from "./core/library";
import { CONSTRUCT_TOOLS, FEATURES, PRIMITIVES, constructName, constructTool, defaultSeeds, describeGeo, geoChoices, geoFromPick, getPath, isTurn, renderFields, sameGeo, setPath, type Field } from "./ui/features";
import { TEMPLATES, paramNames, paramValue, type Template } from "./ui/templates";
import { $, capture, clear, h, icon, pickFile, readyInput, setUiZoom, titleCase, touchUI, uiZoom, zpx } from "./ui/dom";
import { boxCorners, HOME_VIEW, Viewport, type Pick, type PickFilter, type Shot } from "./view/viewport";
import { HandleLayer } from "./view/handles";
import { disposeObject } from "./view/dispose";
import { GizmoLayer } from "./view/gizmo";
import { Tutorial } from "./ui/tutorial";
import { closeKeypad, keypadOpen, numBox, openKeypad } from "./ui/keypad";
import { closePalette, openPalette, paletteOpen, type Command } from "./ui/palette";
import { importMeshes, stepsOnto, type ImportView, type MeshPart, type UnitsQuestion } from "./ui/meshimport";
import { runScad, scadParams } from "./core/scad";
import { ScadUnsupported } from "./core/scadcsg";
import { makeStepAt, warmMeshImport } from "./mesh2solid/client";
import { brepImportsToStep } from "./io/brep";
import type { HandleGeom } from "./kernel/handles";

type Mode = "model" | "sketch" | "feature" | "pickPlane" | "measure" | "section" | "print" | "template" | "clearance" | "supports" | "thin" | "import";

const DAD_TIPS = [
  "Why did the CAD file go to therapy? Too many unresolved constraints.",
  "Measure twice, print once. Or print four times. We don't judge.",
  "Fun fact: a fillet is just an edge that went to finishing school.",
  "Nap time is a 2-hour build volume. Use it wisely.",
  "Works offline — for when the Wi-Fi is down and the kids are up.",
];

export class App {
  doc: CadDoc = newDoc();
  kernel = new Kernel();
  store = new Store();
  vp!: Viewport;
  sketcher!: Sketcher;
  mode: Mode = "model";
  selection: Pick[] = [];
  draft: Feature | null = null;
  draftIsNew = false;
  activePick: string | null = null;
  status = new Map<string, FeatureStatus>();
  lastResult: EvalResult | null = null;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private saveTimer = 0;
  private previewTimer = 0;
  private editingSketch: SketchFeature | null = null;
  private sketchBefore = "";
  /** the model and history from just before the sketch was opened (or made) — what Cancel goes back to */
  private sketchEntry: { doc: string; undoLen: number; top: string | null } | null = null;
  private entryPoint() { return { doc: this.snap(), undoLen: this.undoStack.length, top: this.undoStack[this.undoStack.length - 1] ?? null }; }
  private measurePicks: Pick[] = [];
  private measureLabels: { remove: () => void }[] = [];
  private sectionState = { plane: "XZ" as "XY" | "XZ" | "YZ", offset: 0, flip: false };
  private settings = { theme: "auto" as "auto" | "light" | "dark", units: "mm" as Units, ortho: false, snap: { ...DEFAULT_SNAP } as SnapConfig, quickThreads: false, uiSize: "normal" as UiSize, timeline: false,
    /**
     * export (Automatically Adjust Tolerances for My Printer): widen round holes by `holes` mm on the diameter, and
     * give every thread `threads` mm more clearance per side, to make up for how the printer prints them
     */
    fit: { on: false, holes: "0.2", threads: "0" } as { on: boolean; holes: string; threads?: string },
    /** the nozzle the thin-wall check measures against (mm) */
    nozzle: "0.4",
    /** layer height, for where embedded parts' pauses go (mm) */
    layer: "0.2",
    /** the printer's build volume, X × Y × Z (mm) — for the export check and Fit to bed */
    bed: "256x256x256",
    /** which printer that bed is ("" works it out from the size; "custom" for a size typed in) */
    printer: "" as string,
    /** show the printer's build volume as a shaded box in the view (the button under Home) */
    buildVolume: false,
    /** the Settings tab last open */
    settingsTab: "printer" as string,
    /** run the quick checklist before exporting STL / 3MF */
    preflight: true,
    /** the last colour painted with */
    paint: "",
    /** how a drag turns the view: round what you grab, or round the middle of the view (the classic turntable) */
    orbit: "object" as "object" | "classic",
    /** a trackpad: two fingers slide the view and a pinch zooms (off: a scroll zooms, as a mouse wheel does) */
    trackpad: false,
    /** exports go to a download or the share sheet */
    exportVia: "download" as "download" | "share" };
  /** threads and knurling: built for real (the default), or drawn on plain surfaces in the view (quick-look mode) */
  private get detail(): "full" | "preview" { return this.settings.quickThreads ? "preview" : "full"; }
  private el: Record<string, HTMLElement> = {};
  private sketchDisplays: THREE.Object3D[] = [];
  private openTray: string | null = null;
  tutorial!: Tutorial;

  // ================================================================ boot
  async start(root: HTMLElement) {
    this.buildShell(root);
    this.watchParamsTap();
    // the view cube and its buttons step aside only while a panel is actually open on the right
    const side = () => document.body.classList.toggle("side-open", [this.el.params, this.el.panel, this.el.sheet].some((x) => x?.classList.contains("open")));
    const mo = new MutationObserver(side);
    for (const x of [this.el.params, this.el.panel, this.el.sheet]) if (x) mo.observe(x, { attributes: true, attributeFilter: ["class"] });
    side();
    this.vp = new Viewport(this.el.viewport);
    this.tutorial = new Tutorial(this);
    this.vp.handles = new HandleLayer(this.vp, {
      change: (hd, v) => this.handleChange(hd, v),
      end: (hd, v, moved) => this.handleEnd(hd, v, moved),
      format: (hd, v) => (hd.unit === "angle" ? `${trimNum(v, 1)}°` : hd.unit === "count" ? String(Math.round(v)) : hd.unit === "factor" ? `×${trimNum(v, 3)}`
        : `${trimNum(this.doc.units === "in" ? v / 25.4 : v, this.doc.units === "in" ? 3 : 2)} ${this.doc.units}`),
      step: (hd, mmPerPx, fine) => (hd.unit === "count" ? 1 : hd.unit === "factor" ? this.factorStep(mmPerPx, fine) : this.snapStep(hd.unit === "angle", mmPerPx, fine)),
    });
    this.vp.gizmo = new GizmoLayer(this.vp, {
      change: (vals) => this.gizmoChange(vals),
      end: (moved) => { if (moved) this.draftChanged(true); },
      format: (_k, v, angle) => (angle ? `${trimNum(v, 1)}°` : `${trimNum(this.doc.units === "in" ? v / 25.4 : v, this.doc.units === "in" ? 3 : 2)} ${this.doc.units}`),
      step: (angle, mmPerPx, fine) => this.snapStep(angle, mmPerPx, fine),
      edit: (key, angle, at) => this.editDraftValue(key, angle ? "angle" : "len", at, (t) => this.vp.gizmo?.setEditing(t == null ? null : key, t ?? "")),
      setAxis: (key, v) => { if (this.draft) { setPath(this.draft, key, v); this.draftChanged(true, 0); } },
      // a tool's move arrows came out: its own arrows (and their values) step aside until they're put away
      open: (on) => { if (this.vp.handles) this.vp.handles.enabled = !on; this.vp.requestRender(); this.renderBanner(); this.renderMoveTop(on); },
      align: (q) => this.alignGizmo(q),
      alignTag: (t, at) => this.showAlignTag(t, at),
    });
    this.vp.handles.ev.edit = (hd: HandleGeom, at: DOMRect) => hd.key === "section.offset" ? this.editSectionOffset(at) : this.editDraftValue(hd.key, hd.unit === "angle" ? "angle" : hd.unit === "len" ? "len" : "count", at, (t) => this.vp.handles?.setEditing(t == null ? null : hd.key, t ?? ""));
    this.vp.onTap = (p, e) => { if (this.swallowTap) { this.swallowTap = false; return; } this.onTap(p, e); };
    this.vp.onLongPress = (p, e) => this.onLongPress(p, e);
    this.vp.profilePicker = (ray) => this.pickProfile(ray);
    this.vp.regionPicker = (ray) => (this.mode === "model" ? this.pickProfile(ray) : null);
    this.vp.onHover = (p, e) => { this.hoverSketch(p?.kind === "sketch" ? p.sketch : null); this.hoverRegion(p?.kind === "profile" ? p : null); this.hoverFaceSnap(p, e); };
    this.sketcher = new Sketcher({
      vp: this.vp, units: () => this.doc.units, ctx: () => this.evalCtx(),
      commit: (label) => this.commit(label, false), toast: (m, k, a) => this.toast(m, k, a), changed: () => this.renderSketchUI(), toolFor: byKey,
      reveal: (anchor, around) => requestAnimationFrame(() => { if (this.mode !== "sketch") return; this.updateInsets(); this.revealPoints(anchor.map((p) => new THREE.Vector3(...p)), around.map((p) => new THREE.Vector3(...p))); }),
      finish: () => this.finishSketch(true), exit: () => this.escapeSketch(),
      project: (x, y, touch) => this.projectIntoSketch(x, y, touch),
      meshes: () => this.sketchMeshes(),
      hoverModel: (x, y) => { const p = this.vp.pick(x, y, "any"); this.vp.setHover(p && (p.kind === "edge" || p.kind === "face" || (p.kind === "construct" && this.constructBeforeSketch(p.id))) ? p : null); },
      asset: (id) => this.doc.assets?.[id],
      addAsset: (url) => { const id = uid("img"); (this.doc.assets ??= {})[id] = url; return id; },
    });
    // (a build that runs on past a couple of seconds keeps the screen on until it's done)
    let longBuild: ReturnType<typeof setTimeout> | null = null;
    this.kernel.onBusy = (b) => {
      this.el.busy.classList.toggle("on", b);
      if (b && !longBuild) longBuild = setTimeout(() => wake.hold("build"), 2000);
      if (!b) { if (longBuild) clearTimeout(longBuild); longBuild = null; wake.release("build"); }
    };
    // one step has been going for ten seconds: which one, and a way out if it never ends
    let slow: HTMLElement | null = null;
    this.kernel.onSlow = (w) => {
      slow?.remove(); slow = null; if (!w) return;
      const f = w.at ? this.doc.features.find((x) => x.id === w.at) ?? (this.draft?.id === w.at ? this.draft : null) : null;
      slow = this.toast(f ? `${f.name} is taking a while` : "Still working on it", "info", [{ label: "Stop", run: () => { slow = null; this.kernel.stop(); } }], true);
    };
    this.store.onStatus = (s) => this.renderSyncStatus(s);
    this.store.onConflict = (id) => void this.syncConflict(id);
    this.store.onNewer = (id) => { if (id === this.doc.id) void this.resumed(); };
    this.settings = { ...this.settings, ...(await this.store.getSetting("settings", this.settings)) };
    this.settings.snap = { ...DEFAULT_SNAP, ...(this.settings.snap ?? {}) };
    this.applyTheme();
    this.applyUiSize(false);
    this.setTimelineShown(!!this.settings.timeline, false); // hidden until asked for (the history-clock button)
    this.vp.setBed(this.bedSize()); // the floor grid is the printer's bed
    this.setBuildVolumeShown(!!this.settings.buildVolume, false);
    this.vp.setOrtho(this.settings.ortho); this.vp.orbitMode = this.settings.orbit === "classic" ? "classic" : "object"; this.vp.trackpad = !!this.settings.trackpad;
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.applyTheme());
    window.addEventListener("keydown", (e) => this.onKey(e));
    this.watchBrowserOutside();
    this.watchTimelineOutside();
    this.watchTrayOutside();
    window.addEventListener("resize", () => this.updateInsets());
    this.watchKeyboard();
    // the keypad docked along the bottom of a phone: keep the model centred in the view above it
    window.addEventListener("keypad", () => requestAnimationFrame(() => this.updateInsets()));
    window.addEventListener("online", () => this.store.syncAll());
    window.addEventListener("beforeunload", () => { if (this.saveTimer) this.saveNow(); });
    // A phone can put DadCAD away at any moment (another app, the lock button) and may never bring it back: a change
    // waiting on the save timer is saved now (a page in the background may never run that timer), and sent to the
    // server straight away. Back in front, it checks whether another device changed the part meanwhile.
    const putAway = async () => { if (this.saveTimer) await this.saveNow(); this.store.flush(); };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void putAway(); else void this.resumed(); });
    window.addEventListener("pagehide", () => void putAway());

    await this.store.probe();
    const shareToken = new URL(location.href).searchParams.get("share");
    if (shareToken) {
      // view-only shared link: nothing here is saved, and editing tools are hidden
      this.readOnly = true;
      document.body.dataset.readonly = "1";
      this.renderDock(); this.renderTop();
      try { this.loadDoc(await this.store.fetchShared(shareToken)); }
      catch (e: any) {
        this.loadDoc(this.demoDoc());
        this.el.splash?.querySelector(".splash-text")?.replaceChildren(String(e?.message ?? e));
        this.toast(String(e?.message ?? "That link doesn't work any more"), "error");
      }
    } else {
      const last = await this.store.lastOpen();
      const doc = last ? await this.store.load(last) : null;
      if (doc) this.loadDoc(doc); else this.loadDoc(this.demoDoc());
      this.noteKeptCopy();
    }
    try { await this.kernel.ready; } catch (e) { this.toast("Geometry engine failed to start: " + e, "error"); }
    this.el.splash?.classList.add("gone");
    // a tutorial left part-way through carries on where it was (while they're paused, it waits)
    if (!this.readOnly && !TUTORIALS_PAUSED) this.tutorial.resumeIfAny();
    setTimeout(() => this.el.splash?.remove(), 600);
  }

  private demoDoc(): CadDoc {
    const d = newDoc("My first part", this.settings.units);
    return d;
  }

  // ================================================================ document & history
  /** open a part (`fit`: frame it once it's built — no when it's the same part brought up to date, the view stays) */
  loadDoc(doc: CadDoc, fit = true) {
    if (this.mode !== "model") this.exitMode(false);
    this.failing = null; // (what fails in a part as it's opened isn't news)
    // bodies rebuilt from meshes before v0.17 were saved in OpenCascade's own format: kept as STEP from now on
    const converted = brepImportsToStep(doc.features);
    if (converted) doc.modified = Date.now();
    this.doc = doc;
    this.lastSnapshot = this.snap(doc);
    this.undoStack = []; this.redoStack = [];
    this.selection = [];
    this.renderTop();
    this.rebuild(fit);
    if (converted) this.scheduleSave();
  }
  activeFeatures() { return activeFeatures(this.doc); }
  feature(id: string) { return this.doc.features.find((f) => f.id === id); }
  evalCtx(): EvalCtx {
    const { errors: _e, ...ctx } = paramCtx(this.doc.params, this.doc.units);
    return ctx;
  }
  /** Snapshot for undo, then save. */
  commit(_label: string, rebuild = true) {
    if (this.readOnly) { if (rebuild) this.rebuild(); return; } // view tweaks (hide/show) only, nothing recorded
    this.pruneRemovedSketches();
    this.undoStack.push(this.lastSnapshot ?? this.snap());
    if (this.undoStack.length > 120) this.undoStack.shift();
    this.redoStack = [];
    this.doc.modified = Date.now();
    this.lastSnapshot = this.snap();
    this.scheduleSave();
    this.renderTop();
    if (rebuild) this.rebuild();
  }
  /**
   * Sketches and construction geometry deleted but kept for what was built from them: gone for good once nothing's
   * built from them any more
   */
  private pruneRemovedSketches() {
    const fs = this.doc.features;
    for (let i = fs.length - 1; i >= 0; i--) {
      const f = fs[i];
      if ((f.type !== "sketch" && f.type !== "construct") || !(f as SketchFeature | ConstructFeature).removed) continue;
      if (fs.some((g) => g !== f && (f.type === "sketch" ? sketchesUsedBy(g) : constructsUsedBy(g)).includes(f.id))) continue;
      fs.splice(i, 1);
      if (this.doc.rollback != null && i < this.doc.rollback) this.doc.rollback--;
    }
  }
  private lastSnapshot: string | null = null;
  /** undo snapshots leave out the photo data: pictures never change once added, so they stay in doc.assets */
  private snap(d: CadDoc = this.doc) { return JSON.stringify(d, (k, v) => (k === "assets" || k === "prints" || k === "printBlobs" ? undefined : v)); }
  /** rolled back: the undo / redo buttons (and keys) step the timeline's slider one place left or right instead */
  private stepping() { return this.mode === "model" && !this.readOnly && this.doc.rollback != null; }
  private step(d: -1 | 1) {
    const n = this.doc.features.length, k = this.doc.rollback ?? n;
    const next = Math.max(0, Math.min(n, k + d));
    if (next !== k) this.rollbackTo(next);
  }
  undo() {
    if (this.mode === "feature") {
      // in a tool: take back the last thing picked (an edge, a hole) — only with nothing left to take back, the tool
      const f = this.draft as any, key = this.activePick;
      const v = f && key ? getPath(f, key) : null;
      const list = key !== "profile" && Array.isArray(v) ? v : null;
      if (list?.length) { list.pop(); this.draftChanged(true); return; }
      this.cancelFeature(); return;
    }
    if (this.stepping()) { this.step(-1); return; }
    const prev = this.undoStack.pop();
    if (!prev) { this.undoFromTimeline(); return; }
    this.redoStack.push(this.snap());
    this.showOnNextResult = true; // if what came back (or went) is out of view, bring the model back into view
    this.restore(prev);
  }
  /**
   * Nothing in this visit's history (the part was just opened, or the page reloaded): undo takes the last step
   * off the timeline instead, and Redo puts it back — the timeline is the part's history either way.
   */
  private timelineUndoable() { return this.mode === "model" && !this.readOnly && this.doc.features.length > 0; }
  private undoFromTimeline() {
    if (!this.timelineUndoable()) return;
    const fs = this.doc.features, f = fs[fs.length - 1];
    this.redoStack.push(this.snap());
    fs.pop();
    if (this.doc.rollback != null && this.doc.rollback >= fs.length) this.doc.rollback = null;
    this.doc.modified = Date.now();
    this.lastSnapshot = this.snap();
    this.selection = [];
    this.scheduleSave(); this.renderTop();
    this.rebuild();
    this.toast(`Undid “${f.name}” — Redo brings it back`);
  }
  private canUndo() { return this.undoStack.length > 0 || this.mode === "feature" || this.timelineUndoable(); }
  redo() {
    if (this.stepping()) { this.step(1); return; }
    const next = this.redoStack.pop(); if (!next) return;
    this.undoStack.push(this.snap());
    this.showOnNextResult = true;
    this.restore(next);
  }
  private restore(json: string) {
    const doc = JSON.parse(json) as CadDoc;
    if (this.doc.assets) doc.assets = this.doc.assets;
    // (printed versions are a record of exports: undo doesn't take them back)
    if (this.doc.prints) { doc.prints = this.doc.prints; doc.printBlobs = this.doc.printBlobs; }
    // (the version stamp's revision counts exports: undo doesn't take it back)
    doc.revision = this.doc.revision; doc.stampDate = this.doc.stampDate; doc.stampKey = this.doc.stampKey;
    // a change like any other: newer than what was saved (or the server would keep the copy from before the undo)
    doc.modified = Date.now();
    this.doc = doc; this.lastSnapshot = this.snap();
    if (this.mode === "sketch" && this.editingSketch) {
      const sk = doc.features.find((f) => f.id === this.editingSketch!.id) as SketchFeature | undefined;
      if (sk) { this.editingSketch = sk; this.sketcher.sk = sk; this.sketcher.selection.clear(); this.sketcher.render(); this.renderSketchUI(); }
      else this.exitMode(false);
    }
    this.scheduleSave(); this.renderTop();
    if (this.mode !== "sketch") this.rebuild();
  }
  /** opened from a share link: look, measure, download — never save */
  readOnly = false;
  private viewOnly(): boolean {
    if (this.readOnly) this.toast("This is a view-only link — tap “Copy to my parts” to edit your own copy", "info");
    return this.readOnly;
  }
  private scheduleSave() {
    if (this.readOnly) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveNow(), 700);
  }
  async saveNow() {
    clearTimeout(this.saveTimer); this.saveTimer = 0;
    if (this.readOnly) return;
    try {
      // only when the model on screen is the whole, finished model (not mid-feature or rolled back to a sketch)
      if (this.mode === "model" || this.mode === "section" || this.mode === "measure") {
        const t = this.vp.renderThumbnail(320, 240);
        if (t) this.doc.thumbnail = t; else delete this.doc.thumbnail;
      }
    } catch { /* thumbnails are a nicety */ }
    this.pruneAssets();
    await this.store.save(this.doc);
  }
  /** drop photos nothing points at any more — unless undo / redo could still bring them back */
  private pruneAssets() {
    const a = this.doc.assets; if (!a) return;
    const live = this.snap();
    for (const id of Object.keys(a)) {
      if (live.includes(`"${id}"`) || this.undoStack.some((s) => s.includes(`"${id}"`)) || this.redoStack.some((s) => s.includes(`"${id}"`))) continue;
      delete a[id];
    }
    if (!Object.keys(a).length) delete this.doc.assets;
  }

  // ================================================================ evaluation
  private rebuildSeq = 0;
  /** `fast`: mid-drag — a quick mesh preview will do (the drag's end asks for the exact build) */
  async rebuild(fit = false, fast = false) {
    const seq = ++this.rebuildSeq;
    const res = await this.kernel.evaluate(this.docForEval(), this.detail, fast);
    if (!res || seq !== this.rebuildSeq) return;
    this.applyResult(res);
    if (this.homeOnNextResult) { this.homeOnNextResult = false; this.fitOnNextResult = false; if (this.mode === "model") setTimeout(() => this.vp.home(true), 30); }
    else if (this.fitOnNextResult) { this.fitOnNextResult = false; if (this.mode === "model") setTimeout(() => this.vp.fit(true), 30); }
    else if (this.showOnNextResult) {
      // only reframe when the model has gone from the view (or shrunk to a speck) — zoomed in on a detail, you stay there
      this.showOnNextResult = false;
      if (this.mode === "model") setTimeout(() => {
        const pts = this.vp.scenePoints(); if (!pts.length) return;
        const on = this.vp.pointsOnScreen(pts), [vw, vh] = this.vp.visibleSize(), [x0, y0, x1, y1] = on.rect;
        const gone = !isFinite(on.frac) || x1 < 0 || y1 < 0 || x0 > vw || y0 > vh;
        if (!gone && on.frac >= 0.12) return;
        // (the least move that brings it back: a slide when it fits at this zoom, else framed)
        const s = this.vp.leastShot(pts, { minFrac: 0.12, fill: 0.82, marginPx: 16 });
        if (s) this.vp.goTo(s); else this.vp.fit(true);
      }, 30);
    }
    else if (fit) setTimeout(() => this.vp.fit(false), 30);
  }
  private docForEval(): CadDoc {
    // the kernel never needs the photos
    if (!this.draft) return { ...this.doc, assets: undefined, prints: undefined, printBlobs: undefined };
    const d: CadDoc = { ...this.doc, assets: undefined, prints: undefined, printBlobs: undefined, features: [...this.doc.features], focus: this.draft.id };
    // Delete bodies: while picking, the bodies stay in sight (lit up as picked) so you can see and change what goes
    const draft = this.draft.type === "delete" ? { ...this.draft, suppressed: true } : this.draft;
    if (this.draftIsNew) {
      const at = d.rollback ?? d.features.length;
      d.features.splice(at, 0, draft);
      if (d.rollback != null) d.rollback++;
    } else {
      const i = d.features.findIndex((f) => f.id === this.draft!.id);
      if (i >= 0) d.features[i] = draft;
      // evaluate up to and including the edited feature
      if (i >= 0) d.rollback = i + 1;
    }
    return d;
  }
  private lastAutoOp = "";
  /** the steps failing after the last result (null: not looked yet, for a part just opened) */
  private failing: Set<string> | null = null;
  /**
   * A change that breaks other steps further along the timeline shouldn't go unnoticed (the timeline is often
   * hidden): say which, with Show and Undo. The timeline button carries a red dot while any step fails.
   */
  private noteNewFailures() {
    // (a tool being edited only evaluates up to itself: keep the picture from before it opened)
    if (this.mode === "feature" || this.mode === "sketch") return;
    const end = this.doc.rollback ?? this.doc.features.length;
    const steps = this.doc.features.slice(0, end).filter((f) => !f.suppressed);
    const now = new Set(steps.filter((f) => this.status.get(f.id)?.error).map((f) => f.id));
    this.el.tlBtn?.classList.toggle("has-err", now.size > 0);
    const before = this.failing; this.failing = now;
    if (!before || this.readOnly) return;
    const fresh = steps.filter((f) => now.has(f.id) && !before.has(f.id) && f.id !== this.lastConfirmed);
    if (!fresh.length) return;
    const first = fresh[0], err = this.status.get(first.id)?.error ?? "";
    this.toast(fresh.length === 1 ? `${first.name} fails now: ${err}` : `${fresh.length} later steps fail now (${fresh.map((f) => f.name).join(", ")})`, "warn", [
      { label: "Show", run: () => { if (!this.settings.timeline) this.setTimelineShown(true); this.editFeature(first); } },
      ...(this.undoStack.length ? [{ label: "Undo", run: () => this.undo() }] : []),
    ]);
  }
  /** the step just confirmed (its own error is already said when it goes in) */
  private lastConfirmed = "";
  private applyResult(res: EvalResult) {
    this.lastResult = res;
    this.status = new Map(res.status.map((s) => [s.id, s]));
    for (const [id, upd] of Object.entries(res.sketchUpdates)) {
      const sk = this.feature(id) as SketchFeature | undefined;
      if (!sk || sk === this.editingSketch) continue; // never move geometry under someone editing it
      for (const p of upd.points) { const q = sk.points.find((x) => x.id === p.id); if (q) { q.x = p.x; q.y = p.y; } }
      for (const r of upd.radii ?? []) { const e = sk.entities.find((x) => x.id === r.id); if (e && (e.kind === "circle" || e.kind === "arc")) e.r = r.r; }
      if (upd.links) sk.links = upd.links;
      for (const r of upd.ranges ?? []) { const e = sk.entities.find((x) => x.id === r.id); if (e && e.kind === "spline") e.range = r.range; }
      if (upd.plane) sk.plane = upd.plane;
    }
    // body metadata for new bodies
    let n = Object.keys(this.doc.bodies).length;
    for (const b of res.bodies) {
      if (!this.doc.bodies[b.id]) {
        const src = b.id.split(":")[0];
        // copies inherit their parent's colour; a hinge's second leaf is its own part, so it gets a fresh one
        const sf = this.feature(src) ?? (this.draft?.id === src ? this.draft : undefined);
        // a library part: a reference body, named after what it is, in a neutral grey (its standoffs are printed)
        if (sf?.type === "library" && b.id === src) { this.doc.bodies[b.id] = { name: partName(sf.item, sf.size, sf.length), color: "#9aa5ad", visible: true, component: "root", reference: true }; continue; }
        const parent = sf?.type === "hinge" ? undefined : Object.entries(this.doc.bodies).find(([k]) => k === src);
        this.doc.bodies[b.id] = { name: sf?.type === "library" ? "Standoffs" : `Body ${++n}`, color: parent?.[1].color ?? BODY_COLORS[(n - 1) % BODY_COLORS.length], visible: true, component: "root" };
      }
    }
    const ghost = this.mode === "feature" && this.draft && !this.draftIsNew;
    void ghost;
    this.vp.setBodies(res.bodies, (id) => this.bodyVisual(id));
    this.renderConstructs();
    this.renderSketchDisplays();
    this.renderTimeline();
    this.renderBrowser();
    this.updateSelectionHighlight();
    this.noteNewFailures();
    if (this.mode === "feature") {
      this.renderBanner(); this.keepDraftInView(res);
      // the arrows on the model changed: Parameters shows what isn't on it
    }
    this.vp.handles?.set(this.mode === "feature" && this.draft ? this.usableHandles(res.handles ?? []) : this.sectionHandles());
    this.vp.setGuides(this.mode === "feature" && this.draft ? this.toolGuides() : []);
    if (!this.vp.gizmo?.dragging) this.vp.gizmo?.set(this.mode === "feature" && this.draft ? res.gizmo ?? null : null);
    if (this.mode === "feature") {
      // (after the arrows are in: the note in Parameters says whether there are sizes on the model)
      const keys = [...this.onModelKeys()].sort().join(",");
      // (an extrusion on Auto says what it's doing: new, join or cut)
      const auto = (this.draft as any)?.op === "auto" ? this.status.get(this.draft!.id)?.autoOp ?? "" : "";
      if (keys !== this.lastModelKeys || auto !== this.lastAutoOp) { this.lastModelKeys = keys; this.lastAutoOp = auto; this.renderParams(); }
    }
    if (this.mode === "print") { this.printState.suggestions = null; this.renderPrint(); }
    if (this.mode === "supports") void this.runSupports();
    if (this.mode === "thin") void this.runThin();
    // refresh the parts-grid thumbnail once the model on screen is the finished one
    if (this.mode === "model" && this.doc.rollback == null) this.scheduleSave();
  }
  // ---------------------------------------------------------------- the camera director
  // DadCAD moves the view by itself only to show what you're working on, and only as much as it has to: it frames
  // the work when a tool opens (turning to face it when it's hidden, edge-on, or — when depth matters — dead on),
  // follows a preview that grows out of view, looks straight at a sketch and comes back from it. It never moves the
  // view under a finger, and once you've moved the view yourself during a tool, it leaves it alone.

  /** last points the camera framed for the open feature (null until its first preview lands) */
  private draftFitBox: THREE.Box3 | null = null;
  /** a tool just opened: frame what it works on once its first preview lands */
  private focusPending = false;
  /** the view as it was when the tool opened (Cancel puts it back), and the navigation count then */
  private toolView: Shot | null = null;
  private toolNav = 0;
  /**
   * What the open tool is working on — the faces, edges and bodies it was given, the sketch it builds from, where
   * it's placed and its arrows, and where it actually added or cut away material (not the whole part) — as points
   * to frame; which way the surfaces it works on face; and whether seeing depth matters (an extrusion, a hole).
   */
  private workFocus(res: EvalResult | null): Focus | null {
    const f = this.draft as any; if (!f || !res) return null;
    const pts: THREE.Vector3[] = [], normals: THREE.Vector3[] = [];
    const st = res.status.find((s) => s.id === f.id);
    const corners = (b: THREE.Box3) => pts.push(...boxCorners(b));
    const bb = (b: [Vec3, Vec3]) => new THREE.Box3(new THREE.Vector3(...b[0]), new THREE.Vector3(...b[1]));
    const cg = f.type === "construct" ? res.constructs?.find((c) => c.id === f.id)?.geom : null;
    if (cg) {
      // a construction plane / axis / point: its drawn extent
      if (cg.kind === "point") corners(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...cg.p), new THREE.Vector3(4, 4, 4)));
      else {
        const c = new THREE.Vector3(...cg.at), h = cg.size / 2;
        if (cg.kind === "axis") { const d = new THREE.Vector3(...cg.dir).normalize(); pts.push(c.clone().addScaledVector(d, h), c.clone().addScaledVector(d, -h)); }
        else {
          const x = new THREE.Vector3(...cg.plane.xDir).normalize(), y = new THREE.Vector3(...cg.plane.normal).normalize().cross(x);
          for (const [i, j] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) pts.push(c.clone().addScaledVector(x, i * h).addScaledVector(y, j * h));
          normals.push(new THREE.Vector3(...cg.plane.normal));
        }
      }
    }
    // which way its faces and edges face: as the engine found them before the feature changed them (a fillet's edge
    // is gone from the preview); failing that, from the model as drawn
    const known = (st?.normals ?? []).map((n) => new THREE.Vector3(...n));
    normals.push(...known);
    const addInfo = (inf: { pts: THREE.Vector3[]; normal: THREE.Vector3 } | null) => { if (!inf) return; pts.push(...inf.pts); if (!known.length && inf.normal.lengthSq() > 0.5) normals.push(inf.normal.clone()); };
    const edge = (r: EdgeRef) => { const p = this.nearestEdgePick(r); if (p?.kind === "edge") addInfo(this.vp.edgeInfo(p.body, p.index)); else pts.push(new THREE.Vector3(...r.p)); };
    const face = (r: FaceRef) => { const p = this.nearestFacePick(r); if (p?.kind === "face") addInfo(this.vp.faceInfo(p.body, p.index)); else pts.push(new THREE.Vector3(...r.p)); };
    if (Array.isArray(f.edges)) f.edges.forEach(edge);
    if (Array.isArray(f.faces)) f.faces.forEach(face);
    if (f.face && f.face.body) face(f.face);
    // a hole or text goes on a face: the whole face is the work (the next hole goes somewhere on it)
    if ((f.type === "hole" || f.type === "text") && f.plane?.face?.body) face(f.plane.face);
    if (f.type === "construct") for (const r of (f as ConstructFeature).refs) { if (r?.kind === "face") face(r); else if (r?.kind === "edge") edge(r); else if (r?.kind === "vertex") pts.push(new THREE.Vector3(...r.p)); }
    // the bodies it works on as a whole (moved, patterned, combined, split…) — not the ones it merely joins to or cuts
    const whole = [...(Array.isArray(f.bodies) ? f.bodies : []), ...(Array.isArray(f.tools) ? f.tools : []), ...(typeof f.body === "string" && f.body ? [f.body] : []), ...(typeof f.target === "string" && f.target ? [f.target] : [])];
    for (const b of whole) { const x = this.vp.bodyBox(b); if (x) corners(x); }
    // what it builds from: its sketches, drawn where they are
    for (const sid of sketchesUsedBy(f)) {
      const sk = this.doc.features.find((x) => x.id === sid) as SketchFeature | undefined;
      if (!sk) continue;
      const sp = sketchPoints(sk); if (sp.length) { pts.push(...sp); normals.push(new THREE.Vector3(...sk.plane.normal)); }
    }
    // placed on a face or plane (a hole, text, a shape, a library part)
    if (f.plane?.normal && f.type !== "sketch") normals.push(new THREE.Vector3(...(f.plane as PlaneDef).normal));
    if (res.gizmo?.center) pts.push(new THREE.Vector3(...res.gizmo.center));
    const arrows: Focus["arrows"] = [];
    for (const hd of res.handles ?? []) { pts.push(new THREE.Vector3(...hd.at)); if (!hd.turn) arrows.push({ at: new THREE.Vector3(...hd.at), axis: new THREE.Vector3(...hd.axis).normalize() }); }
    // where it added or cut material (the engine also counts the edges and faces it worked on, as they were before)
    if (st?.box) corners(bb(st.box));
    for (const b of res.bodies) if ((b.id === f.id || b.id.startsWith(f.id + ":")) && this.bodyVisual(b.id).visible) corners(bb(b.bbox));
    // a feature that changes whole bodies and gave nothing else (patterns, mirrors): what it changed
    if (!pts.length && st?.bodies?.length) for (const b of res.bodies) if (st.bodies.includes(b.id)) corners(bb(b.bbox));
    if (!pts.length) return null;
    const box = new THREE.Box3().setFromPoints(pts);
    const depth = ["extrude", "pressPull", "hole", "text", "primitive", "library", "revolve", "thread", "knurl"].includes(f.type);
    return { pts, box, normals, depth, arrows };
  }
  /**
   * A shot that frames the work and its arrows: an arrow and its size tag reach about 110 px out from where they
   * start, so that's added — at the scale of the shot itself (one more pass once the scale is known).
   */
  private workShot(foc: Focus, dir: Vec3, up: Vec3, fill: number): Shot {
    const work = this.contextPts(foc.pts);
    let s = this.vp.fitShot(work, dir, up, fill);
    if (!foc.arrows?.length) return s;
    for (let pass = 0; pass < 2; pass++) {
      const len = this.vp.unitsPerPx(s) * 110;
      s = this.vp.fitShot([...work, ...foc.arrows.map((a) => a.at.clone().addScaledVector(a.axis, len))], dir, up, fill);
    }
    return s;
  }
  /** a sketch's drawn geometry, in the model's space */
  sketchWorldBox(sk: SketchFeature): THREE.Box3 | null {
    const p = sketchPoints(sk); return p.length ? new THREE.Box3().setFromPoints(p) : null;
  }
  /**
   * Points that keep some of the part round the work in view: a 2 mm fillet framed on its own is a view of nothing.
   * A small ball round the work's middle — a tenth of the size of the whole part across, at least 8 mm.
   */
  private contextPts(pts: THREE.Vector3[]): THREE.Vector3[] {
    const box = new THREE.Box3().setFromPoints(pts), c = box.getCenter(new THREE.Vector3());
    const sc = this.vp.sceneBox();
    const r = Math.max(8, (sc.isEmpty() ? 0 : sc.getSize(new THREE.Vector3()).length()) * 0.1);
    const out = [...pts];
    if (box.getSize(new THREE.Vector3()).length() / 2 < r) for (const v of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) out.push(c.clone().add(new THREE.Vector3(...v).multiplyScalar(r)));
    return out;
  }
  /** which way is up on screen for a view direction: the world's Z, unless looking straight down or up */
  private upFor(dir: Vec3, fallback: Vec3 = this.vp.shot().up): Vec3 { return Math.abs(dir[2]) < 0.97 ? [0, 0, 1] : fallback; }
  /**
   * The view direction for working on surfaces facing `normals`, starting from `cur` (the camera side) and turning
   * as little as it can: the work must be seen from the front, not edge-on (within 68° of square-on) and — where
   * depth matters — not dead on either (at least 22° off, or an extrusion's length can't be seen). When it has to
   * turn, it lands comfortably inside (40° / 50°), leans the way the camera already was, and keeps the world the
   * right way up: never looking up from below unless the work faces down. Null: no turn needed, or no single way
   * the work faces (edges all round a part).
   */
  private chooseDir(cur: Vec3, normals: THREE.Vector3[], depth: boolean): THREE.Vector3 | null {
    if (!normals.length) return null;
    const n = normals.reduce((a, v) => a.add(v.clone().normalize()), new THREE.Vector3());
    if (n.length() < 0.5 * normals.length) return null;
    n.normalize();
    const d0 = new THREE.Vector3(...cur).normalize();
    const ang = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(d0.dot(n), -1, 1)));
    const lo = depth ? 22 : 0, hi = 68;
    if (ang >= lo && ang <= hi) return null;
    const want = THREE.MathUtils.degToRad(ang < lo ? 40 : depth ? 50 : 48);
    const perp = (v: THREE.Vector3) => v.clone().addScaledVector(n, -v.dot(n));
    let p = perp(d0);
    if (p.length() < 0.08) p = perp(new THREE.Vector3(...HOME_VIEW).normalize());
    if (p.length() < 0.08) p = perp(new THREE.Vector3(0, -1, 0.35));
    p.normalize();
    const at = (q: THREE.Vector3) => n.clone().multiplyScalar(Math.cos(want)).addScaledVector(q, Math.sin(want)).normalize();
    let d = at(p);
    if (n.z > -0.35 && d.z < 0.12) {
      const zp = perp(new THREE.Vector3(0, 0, 1));
      if (zp.length() > 0.05) {
        zp.normalize();
        for (const k of [0.3, 0.6, 1, 1.6, 2.5, 4, 8]) { d = at(p.clone().addScaledVector(zp, k).normalize()); if (d.z >= 0.12) break; }
      }
    }
    return d;
  }
  /**
   * Frame what's being worked on.
   *  - "open" (a tool's first preview): turn to face it if needed; otherwise leave the view alone when the work is
   *    in view at a workable size, pan when only its position is off, and zoom when it's tiny or overflowing.
   *  - "follow" (the preview changed): when it has left the view, slide it back in (backing off only if it no longer
   *    fits); when it has shrunk to a small part of the view, zoom back in on it — and not at all once you've moved
   *    the view yourself during the tool. Between the two (in view, a fifth of it or more) the camera stays put, so
   *    fine-tuning a size never sets it swimming.
   *  - "fit" (the Fit button): straight to the framed shot from where you're looking.
   */
  private frameWork(foc: Focus, how: "open" | "follow" | "fit"): boolean {
    const cur = this.vp.shot();
    const work = this.contextPts(foc.pts);
    if (how === "fit") { this.vp.goTo(this.workShot(foc, cur.dir, this.upFor(cur.dir, cur.up), 0.62)); return true; }
    // (nothing it works on up under the row of buttons along the top)
    const TOP = 64;
    if (how === "follow") {
      if (this.vp.navCount !== this.toolNav) return false;
      const onW = this.vp.pointsOnScreen(work, cur, 16);
      const inView = this.vp.pointsOnScreen(foc.pts, cur, 12).inView;
      // made smaller: once it's under a fifth of the view, back in to a comfortable size (not all the way to "open"'s)
      if (inView && isFinite(onW.frac) && onW.frac < 0.2) { this.vp.goTo(this.workShot(foc, cur.dir, cur.up, 0.55)); return true; }
      if (inView) return false;
      // grown or moved out of view: slide it back in at this zoom if it fits, else back off just enough
      const tips = (foc.arrows ?? []).map((a) => a.at.clone().addScaledVector(a.axis, this.vp.unitsPerPx(cur) * 110));
      const slid = this.vp.slideShot([...foc.pts, ...tips], cur, 24, TOP);
      if (slid) { this.vp.goTo(slid); return true; }
      const s = this.workShot(foc, cur.dir, cur.up, 0.7);
      this.vp.goTo({ ...s, dist: Math.max(s.dist, cur.dist) });
      return true;
    }
    const turned = this.chooseDir(cur.dir, foc.normals, foc.depth);
    if (turned) { const d = turned.toArray() as Vec3; this.vp.goTo(this.workShot(foc, d, this.upFor(d, cur.up), 0.6)); return true; }
    const tips = (foc.arrows ?? []).map((a) => a.at.clone().addScaledVector(a.axis, this.vp.unitsPerPx(cur) * 110));
    // (the arrows' far ends well clear of the edges — the buttons over the view sit there)
    const on = this.vp.pointsOnScreen(foc.pts, cur, 24, TOP), onT = this.vp.pointsOnScreen(tips, cur, 64), onW = this.vp.pointsOnScreen(work, cur, 24);
    if (on.inView && onT.inView && onW.frac >= 0.3 && onW.frac <= 0.8) return false; // already well placed: don't touch it
    const ideal = this.workShot(foc, cur.dir, cur.up, 0.6);
    if (!on.inView && onW.frac >= 0.3 && onW.frac <= 0.85) {
      // the right size, just off to one side: slide it into view without zooming
      const slide = { ...ideal, dist: cur.dist };
      const sOn = this.vp.pointsOnScreen([...foc.pts, ...tips], slide, 24, TOP);
      if (sOn.inView) { this.vp.goTo(slide); return true; }
    }
    this.vp.goTo(ideal);
    return true;
  }
  /**
   * While a feature's panel is open, keep what it's working on framed: when its first preview lands, frame it;
   * after that, follow it only when it grows or moves out of view — never because a size was fine-tuned, so the
   * camera stays put while you work.
   */
  private keepDraftInView(res: EvalResult) {
    if (this.vp.handles?.dragging || this.vp.gizmo?.dragging) return; // never move the camera under a finger; reframe once it lets go
    if (!this.draft || (!res.status.some((s) => s.id === this.draft!.id) && this.draft.type !== "construct")) return;
    const foc = this.workFocus(res);
    const first = this.focusPending;
    this.focusPending = false;
    if (!foc) return;
    const prev = this.draftFitBox, box = foc.box ?? new THREE.Box3().setFromPoints(foc.pts);
    if (!first && prev) {
      const tol = Math.max(0.01, box.getSize(new THREE.Vector3()).length() * 0.01);
      if (prev.min.distanceTo(box.min) < tol && prev.max.distanceTo(box.max) < tol) return;
    }
    this.draftFitBox = box;
    this.updateInsets();
    // a tool opened: frame it — unless you've already moved the view yourself while its preview was building
    if (first) { if (this.vp.navCount === this.toolNav) this.frameWork(foc, "open"); return; }
    this.frameWork(foc, "follow");
  }
  /** the view as it was before a sketch opened (Cancel goes back to it; Finish starts from it) */
  private preSketchView: Shot | null = null;
  /**
   * Look straight at a sketch:
   *  - one with shapes in it: centred on them, with some of the face round them;
   *  - a new one on a face: the whole face — unless you'd zoomed in closer than that, in which case it keeps your
   *    zoom and centres where you tapped (sketching on part of a big face shouldn't throw you out to all of it);
   *  - a new one on an origin plane: the part as it meets that plane (or a 100 mm patch of an empty part).
   */
  private frameSketch(sk: SketchFeature, animate = true, keepZoom = true) {
    const pl = sk.plane;
    const before = this.preSketchView ?? this.vp.shot();
    const rect = () => ({ lo: [Infinity, Infinity], hi: [-Infinity, -Infinity] });
    const add = (r: { lo: number[]; hi: number[] }, x: number, y: number) => { r.lo = [Math.min(r.lo[0], x), Math.min(r.lo[1], y)]; r.hi = [Math.max(r.hi[0], x), Math.max(r.hi[1], y)]; };
    // the context: the face it's on, else the part as it meets this plane
    const ctx = rect();
    if (pl.face) {
      const p = this.nearestFacePick({ body: pl.face.body, p: pl.face.p, n: pl.face.n });
      const fi = p?.kind === "face" ? this.vp.faceInfo(p.body, p.index) : null;
      if (fi) for (const q of fi.pts) { const l = toLocal(pl, q.toArray() as Vec3); add(ctx, l[0], l[1]); }
    }
    if (!isFinite(ctx.lo[0])) for (const q of this.vp.scenePoints()) { const l = toLocal(pl, q.toArray() as Vec3); add(ctx, l[0], l[1]); }
    const has = isFinite(ctx.lo[0]);
    const own = sketchBounds(sk);
    const minW = this.doc.units === "in" ? 25.4 : 20;
    const n = new THREE.Vector3(...pl.normal), x = new THREE.Vector3(...pl.xDir), y = new THREE.Vector3().crossVectors(n, x).normalize();
    const upV = y.toArray() as Vec3;
    let c: [number, number], w: number, hgt: number, fill: number;
    if (own) {
      // what's drawn, with enough of the face (or part) round it to see where it sits
      c = [(own[0] + own[2]) / 2, (own[1] + own[3]) / 2];
      w = Math.max(own[2] - own[0], has ? (ctx.hi[0] - ctx.lo[0]) * 0.35 : 0); hgt = Math.max(own[3] - own[1], has ? (ctx.hi[1] - ctx.lo[1]) * 0.35 : 0); fill = 0.7;
    } else if (has) {
      c = [(ctx.lo[0] + ctx.hi[0]) / 2, (ctx.lo[1] + ctx.hi[1]) / 2]; w = ctx.hi[0] - ctx.lo[0]; hgt = ctx.hi[1] - ctx.lo[1]; fill = pl.face ? 0.8 : 0.75;
      // zoomed in on part of a big face: keep the zoom, centre on where you tapped (kept on the face)
      if (pl.face && keepZoom) {
        const whole = this.vp.rectShot(toWorld(pl, c[0], c[1]), Math.max(minW, w), Math.max(minW, hgt), pl.normal, upV, fill);
        const uWhole = this.vp.unitsPerPx(whole);
        const tap = new THREE.Vector3(...pl.face.p);
        const camPos = new THREE.Vector3(...before.target).addScaledVector(new THREE.Vector3(...before.dir), before.dist);
        const depthToTap = Math.max(1e-3, camPos.clone().sub(tap).dot(new THREE.Vector3(...before.dir)));
        const uNow = this.vp.unitsPerPx({ ...before, dist: depthToTap });
        if (uNow < uWhole * 0.8) {
          const u = Math.max(uNow, uWhole * 0.1), [vw, vh] = this.vp.visibleSize();
          const hw = (vw / 2) * u * 0.9, hh = (vh / 2) * u * 0.9;
          const t = toLocal(pl, pl.face.p);
          const clampTo = (v: number, lo: number, hi: number, half: number) => (hi - lo <= 2 * half ? (lo + hi) / 2 : Math.min(hi - half, Math.max(lo + half, v)));
          const cc: [number, number] = [clampTo(t[0], ctx.lo[0], ctx.hi[0], hw), clampTo(t[1], ctx.lo[1], ctx.hi[1], hh)];
          this.vp.goTo({ target: toWorld(pl, cc[0], cc[1]), dir: pl.normal, up: upV, dist: this.vp.distForUnitsPerPx(u) }, animate);
          return;
        }
      }
    } else { const q = toLocal(pl, [0, 0, 0]); c = [q[0], q[1]]; w = hgt = 100; fill = 0.8; }
    this.vp.frameRect(toWorld(pl, c[0], c[1]), Math.max(minW, w), Math.max(minW, hgt), pl.normal, upV, fill, animate);
  }
  /**
   * Back to 3D after a sketch: exactly where you were before it, when the sketch shows well from there (in view, a
   * workable size, seen at an angle you can extrude from) — otherwise turned and framed on the sketch, ready for
   * the next step.
   */
  private leaveSketchView(sk: SketchFeature) {
    const pre = this.preSketchView;
    const pts = sketchPoints(sk);
    if (!pts.length) { if (pre) this.vp.restoreView(pre); else this.vp.home(); return; }
    const n = new THREE.Vector3(...sk.plane.normal);
    const from: Vec3 = pre?.dir ?? HOME_VIEW;
    const turned = this.chooseDir(from, [n], true);
    if (pre && !turned) {
      const on = this.vp.pointsOnScreen(pts, pre, 24);
      if (on.inView && on.frac >= 0.12) { this.vp.restoreView(pre); return; }
    }
    const d = (turned ?? new THREE.Vector3(...from).normalize()).toArray() as Vec3;
    this.vp.goTo(this.vp.fitShot(this.contextPts(pts), d, this.upFor(d, pre?.up ?? [0, 0, 1]), 0.6));
  }
  /** what the Fit button frames: what you're working on; tap it again (without moving the view) for everything */
  private smartFitKey: string | null = null;
  private camKey() { const v = this.vp.shot(); return JSON.stringify([v.target.map((q) => q.toFixed(2)), v.dir.map((q) => q.toFixed(3)), v.dist.toFixed(2)]); }
  fitSmart() {
    const again = this.smartFitKey != null && this.smartFitKey === this.camKey();
    this.smartFitKey = null;
    if (again) { this.vp.fit(); return; }
    let did = false;
    if (this.mode === "sketch" && this.editingSketch) { this.frameSketch(this.editingSketch, true, false); did = true; }
    else {
      let foc: Focus | null = null;
      if (this.mode === "feature" && this.draft) foc = this.workFocus(this.lastResult);
      else if (this.selection.length) {
        const pts: THREE.Vector3[] = [];
        for (const p of this.selection) {
          if (p.kind === "face") { const i = this.vp.faceInfo(p.body, p.index); if (i) pts.push(...i.pts); }
          else if (p.kind === "edge") { const i = this.vp.edgeInfo(p.body, p.index); if (i) pts.push(...i.pts); }
          else if (p.kind === "body") { const bx = this.vp.bodyBox(p.body); if (bx) pts.push(...boxCorners(bx)); }
          else if (p.kind === "sketch") { const sk = this.feature(p.sketch) as SketchFeature | undefined; if (sk) pts.push(...sketchPoints(sk)); }
          else if (p.kind === "construct") { const g = this.constructGeom(p.id); if (g) pts.push(...boxCorners(new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(...(g.kind === "point" ? g.p : g.at)), new THREE.Vector3().setScalar(g.kind === "point" ? 10 : g.size)))); }
          else if (p.kind === "vertex") pts.push(new THREE.Vector3(...p.point));
        }
        if (pts.length) foc = { pts, normals: [], depth: false };
      }
      if (foc) { this.frameWork(foc, "fit"); did = true; }
    }
    if (!did) { this.vp.fit(); return; }
    setTimeout(() => { this.smartFitKey = this.camKey(); }, 700);
  }
  // ---------------------------------------------------------------- drag arrows
  /** arrows that also move the part need its offset to be plain numbers (not formulas) to nudge */
  private usableHandles(hs: HandleGeom[]): HandleGeom[] {
    const plain = (key: string) => { const v = this.draft && getPath(this.draft, key); return Array.isArray(v) && v.every((x) => /^\s*-?\d*\.?\d+(e-?\d+)?\s*$/i.test(String(x))); };
    return hs.filter((hd) => !hd.shift || plain(hd.shift.key));
  }
  private dragStart: { key: string; vec: number[] } | null = null;
  /** the size's text when the drag started (a formula with a variable stays one: `w` dragged out becomes `w + 10`) */
  private dragExpr: { key: string; text: string } | null = null;
  /** write a dragged value into the panel and preview it */
  private handleChange(hd: HandleGeom, v: number) {
    if (this.mode === "section" && hd.key === "section.offset") { this.setSectionOffset(v); return; }
    const f = this.draft; if (!f) return;
    const inch = this.doc.units === "in";
    const toField = (mm: number) => trimNum(inch ? mm / 25.4 : mm, inch ? 4 : 3);
    // (a full-length band dragged at one end: no longer full length — the panel shows its length and offset now)
    if (hd.set && !this.dragSet) { this.dragSet = true; Object.assign(f, hd.set); this.renderSheet(); }
    if (!this.dragExpr || this.dragExpr.key !== hd.key) this.dragExpr = { key: hd.key, text: String(getPath(f, hd.key) ?? "") };
    const unitless = hd.unit === "count" || hd.unit === "factor";
    let str = hd.unit === "angle" ? trimNum(v, 2) : hd.unit === "count" ? String(Math.round(v)) : hd.unit === "factor" ? trimNum(v, 4) : toField(v);
    const was = this.dragExpr.text, names = this.doc.params.map((p) => p.name).filter(Boolean);
    if (names.some((n) => new RegExp(`(^|[^\\w])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w]|$)`).test(was))) {
      // keep the variable: what the drag adds on top of it (folding in a "+ n" a previous drag left)
      const m = /^(.*?)\s*([+-])\s*(\d*\.?\d+)\s*$/.exec(was);
      const base = m && names.some((n) => m[1].includes(n)) ? m[1] : was;
      const off0 = m && base === m[1] ? (m[2] === "-" ? -1 : 1) * +m[3] : 0;
      const d = off0 + (hd.unit === "angle" || unitless ? v - hd.value : (inch ? (v - hd.value) / 25.4 : v - hd.value));
      const dd = +trimNum(Math.abs(d), inch ? 4 : 3);
      str = dd < 1e-9 ? base : `${base} ${d < 0 ? "-" : "+"} ${dd}`;
    }
    setPath(f, hd.key, str);
    this.setFieldText(hd.key, str);
    if (hd.shift) {
      const arr = getPath(f, hd.shift.key) as string[];
      if (!this.dragStart || this.dragStart.key !== hd.shift.key) this.dragStart = { key: hd.shift.key, vec: arr.map((x) => evaluate(x, { ...this.evalCtx(), units: this.doc.units })) };
      const dv = v - hd.value;
      arr.forEach((_, i) => { arr[i] = toField(this.dragStart!.vec[i] + hd.shift!.vec[i] * dv); this.setFieldText(`${hd.shift!.key}.${i}`, arr[i]); });
    }
    // the fields it drags along (a band's near end: its length, so its far end stays put)
    for (const a of hd.also ?? []) {
      const t = toField(a.from + a.rate * (v - hd.value));
      setPath(f, a.key, t); this.setFieldText(a.key, t);
    }
    this.draftChanged(false, 40, true);
  }
  /** a full-length band is no longer full length, from the moment a drag at one of its ends starts */
  private dragSet = false;
  /** the step a scale factor snaps to, given how much one screen pixel changes it */
  private factorStep(perPx: number, fine: boolean): number {
    if (!this.settings.snap.enabled) return 0;
    const raw = perPx * 6, steps = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1];
    const st = steps.find((x) => x >= raw) ?? 1;
    return fine ? st / 10 : st;
  }
  private handleEnd(hd: HandleGeom, v: number, moved: boolean) {
    if (this.mode === "section" && hd.key === "section.offset") { if (moved) this.setSectionOffset(v); this.vp.handles?.set(this.sectionHandles()); return; }
    this.dragStart = null;
    this.dragSet = false;
    if (moved) { this.handleChange(hd, v); this.dragExpr = null; this.draftChanged(true); return; }
    this.dragExpr = null;
    if (moved) { this.handleChange(hd, v); this.draftChanged(true); }
  }
  /** the snapping step for a drag: follows the global snapping settings (0 = no snapping) */
  private snapStep(angle: boolean, mmPerPx: number, fine: boolean): number {
    const c = this.settings.snap;
    if (!c.enabled) return 0;
    if (angle) return fine ? 1 : c.angleStep;
    if (!c.grid) return 0;
    let st = c.gridStep;
    if (!(st > 0)) {
      const inch = this.doc.units === "in";
      const raw = (mmPerPx * 8) / (inch ? 25.4 : 1);
      const steps = inch ? [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.125, 0.25, 0.5, 1, 2, 5, 10] : [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100];
      st = (steps.find((x) => x >= raw) ?? steps[steps.length - 1]) * (inch ? 25.4 : 1);
    }
    return fine ? st / 10 : st;
  }
  /** the position control moved something: write the new values in (lengths in mm, angles in degrees) */
  private gizmoChange(vals: Record<string, number>) {
    const f = this.draft; if (!f) return;
    const inch = this.doc.units === "in";
    const rot = f.type === "move" || f.type === "construct" ? "angle" : "rotate";
    for (const [k, v] of Object.entries(vals)) {
      const str = k === rot ? trimNum(wrapDeg(v), 2) : trimNum(inch ? v / 25.4 : v, inch ? 4 : 3);
      setPath(f, k, str);
      this.setFieldText(k, str);
    }
    this.draftChanged(false, 40, true);
  }
  /** a field's name, as the panel shows it ("Width", "Offset Y"…) */
  private fieldLabel(key: string): string {
    const f = this.draft; if (!f) return "";
    const hp = key.match(/^points\.(\d+)\.(\d)$/);
    if (hp) return `${((f as any).points?.length ?? 0) > 1 ? `Hole ${+hp[1] + 1} ` : "Hole "}${"XY"[+hp[2]]}`;
    const [base, idx] = key.match(/^(.*)\.(\d)$/) ? [key.replace(/\.\d$/, ""), +key.slice(-1)] : [key, -1];
    const fld = FEATURES[f.type].fields(f, this).find((x: any) => x.key === base || x.key === key) as any;
    return fld ? (idx >= 0 && fld.kind === "vec" ? `${fld.label.replace(/ \(.*\)$/, "").replace(/ X, Y.*$/, "")} ${"XYZ"[idx]}` : fld.label) : key;
  }
  /**
   * Type a value of the open tool on the keypad (from its tag on the model, or the position control): the preview
   * follows as you type, and it goes back as it was if you close the keypad without using it.
   */
  editDraftValue(key: string, kind: "len" | "angle" | "count", anchor: DOMRect | null, show?: (text: string | null) => void, label?: string) {
    const f = this.draft; if (!f) return;
    const was = String(getPath(f, key) ?? "");
    const ctx = { ...this.evalCtx(), units: this.doc.units, angle: kind !== "len" };
    const valid = (s: string) => { try { evaluate(s, ctx); return true; } catch { return false; } };
    show?.(was);
    // Next on the keypad: on to the next value with a tag on the model (the tool's arrows, then the move arrows)
    const order = () => [...new Set([...(this.vp.handles?.order() ?? []), ...(this.vp.gizmo?.shownKeys() ?? [])])];
    const others = order().filter((k) => k !== key);
    const next = others.length ? (dir: 1 | -1) => {
      if (this.draft !== f) return;
      const ks = order(); if (!ks.length) return;
      const i = ks.indexOf(key), j = i < 0 ? 0 : (i + dir + ks.length) % ks.length;
      const k = ks[j];
      if (!(this.vp.gizmo?.shownKeys().includes(k) && this.vp.gizmo.editKey(k))) this.vp.handles?.editKey(k);
    } : undefined;
    openKeypad({
      fields: [{ label: label ?? this.fieldLabel(key), value: was }], kind, units: this.doc.units, vars: this.doc.params.map((p) => p.name), anchor, key,
      valid, next,
      onLive: (_i, s) => { show?.(s); if (valid(s) && this.draft === f) { setPath(f, key, s); this.draftChanged(false, 150); } },
      onDone: ([s]) => {
        show?.(null); if (this.draft !== f) return;
        const v = isTurn(f, key) ? wrapTurn(s.trim()) : s.trim(); // a turn past a full circle wraps round
        setPath(f, key, v); this.setFieldText(key, v); this.valueChanged();
      },
      onCancel: () => { show?.(null); if (this.draft !== f) return; setPath(f, key, was); this.draftChanged(false, 0); },
    });
    this.revealDraftValue(key);
  }
  /** the value being typed and what it changes, in view above the keypad */
  private revealDraftValue(key: string) {
    requestAnimationFrame(() => {
      if (!this.draft || !keypadOpen()) return;
      this.updateInsets();
      const anchor: THREE.Vector3[] = [], tips: { at: THREE.Vector3; axis: THREE.Vector3 }[] = [];
      const hg = this.vp.handles?.geom(key);
      if (hg && !this.vp.gizmo?.shownKeys().includes(key)) {
        const at = new THREE.Vector3(...hg.at); anchor.push(at);
        if (!hg.turn) tips.push({ at, axis: new THREE.Vector3(...hg.axis).normalize() });
      } else {
        const c = this.vp.gizmo?.center(); if (c) anchor.push(new THREE.Vector3(...c));
      }
      const foc = this.workFocus(this.lastResult);
      this.revealPoints(anchor, foc?.pts ?? [], tips);
    });
  }
  /**
   * Make sure some points can be seen — `anchor` (where a value's tag is, with room round it for the tag itself;
   * `tips`: arrows whose tag sits ~100 px out along them) and `around` (what the value changes). Already in view: the
   * camera stays put. They'd fit at this zoom: it slides only as far as it takes to bring them comfortably in (the
   * rest of the view stays where you left it). Otherwise it backs off to frame them.
   */
  revealPoints(anchor: THREE.Vector3[], around: THREE.Vector3[], tips: { at: THREE.Vector3; axis: THREE.Vector3 }[] = []) {
    const cur = this.vp.shot();
    const TAG = 64; // room round a value's tag for the tag (and its box, as it's typed into)
    const withTips = (s: Shot) => [...anchor, ...tips.map((t) => t.at.clone().addScaledVector(t.axis, this.vp.unitsPerPx(s) * 100))];
    const seen = (s: Shot) => (!around.length || this.vp.pointsOnScreen(around, s, 14).inView) && (!anchor.length || this.vp.pointsOnScreen(withTips(s), s, TAG).inView);
    if (seen(cur)) return false;
    // the same zoom, slid across just enough — with some breathing room past the edge it was over
    const [vw, vh] = this.vp.visibleSize(), u = this.vp.unitsPerPx(cur);
    const ra = anchor.length ? this.vp.pointsOnScreen(withTips(cur), cur, 0).rect : null;
    const rb = around.length ? this.vp.pointsOnScreen(around, cur, 0).rect : null;
    const pad = (r: number[] | null, m: number) => r && [r[0] - m, r[1] - m, r[2] + m, r[3] + m];
    const A = pad(ra, TAG), Bx = pad(rb, 14);
    const r = [Math.min(A?.[0] ?? Infinity, Bx?.[0] ?? Infinity), Math.min(A?.[1] ?? Infinity, Bx?.[1] ?? Infinity), Math.max(A?.[2] ?? -Infinity, Bx?.[2] ?? -Infinity), Math.max(A?.[3] ?? -Infinity, Bx?.[3] ?? -Infinity)];
    const room = Math.max(24, Math.min(vw, vh) * 0.08);
    const shift = (lo: number, hi: number, size: number) => {
      if (hi - lo > size - 2 * room) return (lo + hi) / 2 - size / 2; // too big for the margins: centre it
      if (lo < room) return lo - room;
      if (hi > size - room) return hi - (size - room);
      return 0;
    };
    if (isFinite(r[0]) && r[2] - r[0] <= vw && r[3] - r[1] <= vh) {
      const d = new THREE.Vector3(...cur.dir).normalize(), up = new THREE.Vector3(...cur.up);
      const right = up.clone().cross(d).normalize(), upS = d.clone().cross(right).normalize();
      const ox = shift(r[0], r[2], vw), oy = shift(r[1], r[3], vh);
      const t = new THREE.Vector3(...cur.target).addScaledVector(right, ox * u).addScaledVector(upS, -oy * u);
      const slid: Shot = { ...cur, target: t.toArray() as Vec3 };
      if (seen(slid)) { this.vp.goTo(slid); return true; }
    }
    const all = [...around, ...withTips(cur)];
    // too big for this zoom (or perspective got in the way): frame them, the tag's reach worked out at the new scale
    let s = this.vp.fitShot(all, cur.dir, cur.up, 0.62);
    for (let pass = 0; pass < 2; pass++) s = this.vp.fitShot([...around, ...withTips(s)], cur.dir, cur.up, 0.62);
    this.vp.goTo(s);
    return true;
  }
  private setFieldText(key: string, text: string) {
    const b = this.el.params.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) as any;
    if (b?.set && !b.classList.contains("editing")) b.set(text);
  }
  bodyVisual(id: string) {
    const m = this.doc.bodies[id];
    const comp = this.doc.components.find((c) => c.id === (m?.component ?? "root"));
    return { color: m?.color ?? "#7aa2c9", visible: (m?.visible ?? true) && (comp?.visible ?? true), ghost: !!m?.seeThrough || this.xray || !!m?.reference, reference: !!m?.reference };
  }
  /** is this a reference body (shown for designing around, never printed)? */
  isReference(id: string) { return !!this.doc.bodies[id]?.reference; }
  /** the bodies that get printed: shown, and not reference bodies */
  printableIds() { return this.bodyIds().filter((id) => this.bodyVisual(id).visible && !this.isReference(id)); }
  setReference(ids: string[], on: boolean) {
    for (const id of ids) this.doc.bodies[id] = { ...(this.doc.bodies[id] ?? { name: id }), reference: on };
    this.commit(on ? "Reference body" : "Printable body", false);
    this.vp.refreshVisuals((x) => this.bodyVisual(x)); this.renderBrowser();
    this.toast(on ? `${ids.length > 1 ? `${ids.length} bodies are` : `${this.bodyName(ids[0])} is`} now reference — shown ghosted, never exported or printed` : `${ids.length > 1 ? "They'll" : `${this.bodyName(ids[0])} will`} be printed again`);
  }
  /** X-ray: every body see-through at once (a view setting, not saved with the part) */
  xray = false;
  setXray(on: boolean, quiet = false) {
    this.xray = on;
    document.body.toggleAttribute("data-xray", on);
    this.vp.refreshVisuals((x) => this.bodyVisual(x));
    this.renderBrowser();
    if (!quiet) this.toast(on ? "X-ray on — every body is see-through" : "X-ray off");
  }
  toggleSeeThrough(id: string) { this.setBodyMeta(id, { seeThrough: !this.doc.bodies[id]?.seeThrough }); }
  bodyIds(): string[] { return this.lastResult?.bodies.map((b) => b.id) ?? []; }
  /** the shown bodies, for the sketcher to snap to (the same list until the model changes) */
  private skMeshes: { res: unknown; vis: string; list: BodyMesh[] } | null = null;
  /**
   * The model as it's drawn behind the sketch being edited: the part as it was before that sketch (what comes after
   * it in the timeline isn't there to snap to — until v0.25 a sketch early in the timeline snapped to holes and
   * edges made later, which weren't even on screen).
   */
  private sketchBodies: BodyMesh[] | null = null;
  private sketchMeshes(): BodyMesh[] {
    const r = this.mode === "sketch" && this.sketchBodies ? this.sketchBodies : this.lastResult?.bodies; if (!r) return [];
    // (a body hidden or shown while sketching: what can be snapped to follows what can be seen)
    const shown = r.filter((b) => this.bodyVisual(b.id).visible), vis = shown.map((b) => b.id).join("|");
    if (this.skMeshes?.res !== r || this.skMeshes.vis !== vis) this.skMeshes = { res: r, vis, list: shown };
    return this.skMeshes.list;
  }
  bodyName(id: string) { return this.doc.bodies[id]?.name ?? id; }
  bodyColor(id: string) { return this.doc.bodies[id]?.color ?? "#7aa2c9"; }

  // ================================================================ selection helpers (used by feature defaults)
  selectedEdges(): EdgeRef[] { return this.selection.filter((p) => p.kind === "edge").map((p) => ({ body: (p as any).body, p: this.edgeMid(p) })); }
  selectedFaces(): FaceRef[] { return this.selection.filter((p) => p.kind === "face").map((p: any) => ({ body: p.body, p: p.point, n: p.normal })); }
  selectedBodies(): string[] { return [...new Set(this.selection.filter((p) => "body" in p).map((p: any) => p.body as string))]; }
  /** what the open tool works about, drawn on the model: Mirror's plane, Revolve's axis */
  toolGuides(): ConstructGeom[] {
    const f = this.draft as any; if (!f) return [];
    const r = Math.max(20, this.vp.sceneRadius());
    if (f.type === "mirror" || f.type === "split") {
      if (f.type === "split" && f.fitBed) return [];
      let o: Vec3, n: Vec3, x: Vec3;
      if (f.plane === "XY" || f.plane === "XZ" || f.plane === "YZ") {
        n = f.plane === "XY" ? [0, 0, 1] : f.plane === "XZ" ? [0, 1, 0] : [1, 0, 0]; x = f.plane === "YZ" ? [0, 1, 0] : [1, 0, 0]; o = [0, 0, 0];
      } else { const g = this.constructGeom(f.plane); if (!g || g.kind !== "plane") return []; o = g.plane.origin; n = g.plane.normal; x = g.plane.xDir; }
      let off = 0; try { off = evaluate(String(f.offset || "0"), this.evalCtx()); } catch { /* (shown in Parameters) */ }
      const nn = new THREE.Vector3(...n).normalize();
      const base = new THREE.Vector3(...o).addScaledVector(nn, off);
      // centred on the bodies being mirrored (as seen on the plane), big enough to cover them
      const box = new THREE.Box3();
      for (const id of f.type === "split" ? (f.body ? [f.body] : []) : f.bodies ?? []) { const b = this.vp.bodyBox(id); if (b) box.union(b); }
      const c = box.isEmpty() ? base.clone() : box.getCenter(new THREE.Vector3());
      c.addScaledVector(nn, -c.clone().sub(base).dot(nn));
      const size = box.isEmpty() ? r * 1.2 : Math.max(10, box.getSize(new THREE.Vector3()).length() * 1.15);
      return [{ kind: "plane", plane: { origin: base.toArray() as Vec3, normal: n, xDir: x }, at: c.toArray() as Vec3, size }];
    }
    if (f.type === "revolve") {
      const sk = this.feature(f.profile?.sketch) as SketchFeature | undefined; if (!sk) return [];
      if (f.axis !== "X" && f.axis !== "Y" && !sk.entities.some((e) => e.id === f.axis)) {
        const g = this.constructGeom(f.axis); return g && g.kind === "axis" ? [{ ...g, size: Math.max(g.size, r * 1.6) }] : [];
      }
      let o2: V2 = [0, 0], d2: V2 = f.axis === "Y" ? [0, 1] : [1, 0];
      if (f.axis !== "X" && f.axis !== "Y") {
        const ln = sk.entities.find((e) => e.id === f.axis) as any;
        const p1 = sk.points.find((p) => p.id === ln?.p1), p2 = sk.points.find((p) => p.id === ln?.p2);
        if (!p1 || !p2) return [];
        o2 = [(p1.x + p2.x) / 2, (p1.y + p2.y) / 2]; d2 = [p2.x - p1.x, p2.y - p1.y];
      }
      const a = toWorld(sk.plane, o2[0], o2[1]), b = toWorld(sk.plane, o2[0] + d2[0], o2[1] + d2[1]);
      const dir = new THREE.Vector3(...b).sub(new THREE.Vector3(...a)).normalize();
      return [{ kind: "axis", origin: a, dir: dir.toArray() as Vec3, at: a, size: r * 1.6 }];
    }
    return [];
  }
  /** where a construction feature worked out to in the last evaluation */
  constructGeom(id: string): ConstructGeom | null { return this.lastResult?.constructs?.find((c) => c.id === id)?.geom ?? null; }
  /** draw the construction geometry that's shown (and the one being edited, always) */
  renderConstructs() {
    const draftId = this.mode === "feature" && this.draft?.type === "construct" ? this.draft.id : null;
    const items = (this.lastResult?.constructs ?? []).filter((c) => {
      if (c.id === draftId) return true;
      const f = this.feature(c.id) as ConstructFeature | undefined;
      return !!f && f.visible !== false;
    });
    this.vp.setConstructs(items);
  }
  setConstructVisible(ids: string[], on: boolean) {
    for (const id of ids) { const f = this.feature(id) as ConstructFeature | undefined; if (f?.type === "construct") f.visible = on; }
    this.selection = this.selection.filter((s) => !(s.kind === "construct" && ids.includes(s.id)));
    this.commit("Construction visibility", false);
    this.renderConstructs(); this.updateSelectionHighlight(); this.renderContext(); this.renderBrowser();
  }
  /**
   * Delete construction planes, axes and points. One that later steps are built on (a sketch on the plane, a mirror
   * across it) isn't really taken out: it goes from the view and the lists, but stays inside so those steps — and
   * their bodies — stay as they are. It goes for good once nothing uses it; Restore (timeline) brings it back.
   */
  deleteConstructs(ids: string[]) {
    const fs = ids.map((id) => this.feature(id)).filter((f): f is ConstructFeature => f?.type === "construct");
    if (!fs.length) return;
    // keep any that a remaining step uses — and, in turn, any that a kept one is built on
    const keep = new Set<ConstructFeature>();
    for (let grew = true; grew;) {
      grew = false;
      for (const f of fs) {
        if (keep.has(f)) continue;
        if (this.doc.features.some((g) => (!fs.includes(g as ConstructFeature) || keep.has(g as ConstructFeature)) && g !== f && constructsUsedBy(g).includes(f.id))) { keep.add(f); grew = true; }
      }
    }
    const kept: string[] = [];
    for (const f of fs) {
      if (keep.has(f)) {
        f.removed = true; f.visible = false;
        kept.push(...this.doc.features.filter((g) => !fs.includes(g as ConstructFeature) && constructsUsedBy(g).includes(f.id)).map((u) => u.name));
        continue;
      }
      const i = this.doc.features.indexOf(f); if (i < 0) continue;
      this.doc.features.splice(i, 1);
      if (this.doc.rollback != null && i < this.doc.rollback) this.doc.rollback--;
    }
    this.selection = this.selection.filter((s) => !(s.kind === "construct" && ids.includes(s.id)));
    this.commit(fs.length > 1 ? `Delete ${fs.length} construction items` : `Delete ${fs[0].name}`);
    this.renderConstructs(); this.updateSelectionHighlight(); this.renderContext(); this.renderBrowser();
    const what = fs.length > 1 ? `${fs.length} construction items` : fs[0].name;
    const users = [...new Set(kept)];
    this.toast(users.length
      ? `Deleted ${what} — ${users.join(", ")} keep${users.length === 1 ? "s" : ""} working (it's kept out of sight for ${users.length === 1 ? "it" : "them"}). Undo brings it back`
      : `Deleted ${what} — Undo brings ${fs.length > 1 ? "them" : "it"} back`);
  }

  // ---------------------------------------------------------------- broken references
  /** what a step is built on (sketches, construction geometry) that's deleted, missing, or comes after it */
  brokenRefs(f: Feature): { removed: Feature[]; later: Feature[]; missing: string[] } {
    const fs = this.doc.features, at = fs.findIndex((g) => g.id === f.id);
    const out = { removed: [] as Feature[], later: [] as Feature[], missing: [] as string[] };
    for (const id of [...sketchesUsedBy(f), ...constructsUsedBy(f), ...(f.type === "sketch" && f.plane?.construct ? [f.plane.construct] : [])]) {
      const i = fs.findIndex((g) => g.id === id);
      if (i < 0) { if (!out.missing.includes(id)) out.missing.push(id); continue; }
      const g = fs[i];
      if ((g as SketchFeature | ConstructFeature).removed || g.suppressed) out.removed.push(g);
      if (at >= 0 && i > at) out.later.push(g);
    }
    return out;
  }
  /** a step that's failing because something it's built on is gone, out of order, or switched off */
  hasBrokenRefs(f: Feature): boolean {
    if (!this.status.get(f.id)?.error) return false;
    const b = this.brokenRefs(f);
    return b.missing.length > 0 || b.later.length > 0 || b.removed.some((g) => g.suppressed);
  }
  /** Restore from the banner of the step being edited */
  private restoreDraftRefs() { const f = this.draft; if (!f) return; this.restoreRefs(f); this.draftChanged(true); }
  /** the most recent copy of a deleted step, from this session's undo / redo history */
  private findDeleted(id: string): { f: Feature; before: string | null } | null {
    for (const snap of [...this.undoStack].reverse().concat(this.redoStack)) {
      try {
        const d = JSON.parse(snap) as CadDoc;
        const i = d.features.findIndex((g) => g.id === id);
        if (i >= 0) return { f: d.features[i], before: d.features[i + 1]?.id ?? null };
      } catch { /* */ }
    }
    return null;
  }
  /**
   * Restore: put back what a failing step is built on — un-delete it (and show it), switch it back on, move it before
   * the step if it ended up after it, or bring back one deleted earlier in this session. Whatever it needs in turn
   * comes with it.
   */
  restoreRefs(f: Feature) {
    const fs = this.doc.features;
    let fixed = 0; const lost: string[] = [];
    const place = (g: Feature, beforeId: string) => {
      const j = fs.indexOf(g); if (j >= 0) fs.splice(j, 1);
      const k = fs.findIndex((x) => x.id === beforeId);
      // (a step still being made isn't in the timeline yet: it goes in where the timeline ends)
      fs.splice(k < 0 ? (this.doc.rollback ?? fs.length) : k, 0, g);
      if (k < 0 && this.doc.rollback != null) this.doc.rollback++;
    };
    const visit = (step: Feature, seen = new Set<string>()) => {
      if (seen.has(step.id)) return; seen.add(step.id);
      const b = this.brokenRefs(step);
      for (const g of b.removed) {
        if ((g as SketchFeature | ConstructFeature).removed) { delete (g as SketchFeature | ConstructFeature).removed; (g as SketchFeature | ConstructFeature).visible = true; fixed++; }
        if (g.suppressed) { g.suppressed = false; fixed++; }
      }
      for (const g of b.later) { place(g, step.id); fixed++; }
      for (const id of b.missing) {
        const d = this.findDeleted(id);
        if (!d) { lost.push(id); continue; }
        const g = JSON.parse(JSON.stringify(d.f)) as Feature;
        delete (g as any).removed; if (g.type === "sketch" || g.type === "construct") (g as SketchFeature | ConstructFeature).visible = true;
        place(g, step.id); fixed++;
      }
      // what came back may be built on things that are missing or later too
      for (const id of [...sketchesUsedBy(step), ...constructsUsedBy(step)]) { const g = fs.find((x) => x.id === id); if (g) visit(g, seen); }
    };
    visit(f);
    const fi = fs.findIndex((x) => x.id === f.id);
    if (this.doc.rollback != null && fi >= 0) this.doc.rollback = Math.min(fs.length, Math.max(this.doc.rollback, fi + 1));
    if (fixed) {
      this.commit(`Restore what ${f.name} is built on`);
      this.renderConstructs(); this.renderSketchDisplays(); this.renderBrowser();
    }
    if (lost.length) this.toast(fixed ? `Restored what could be found — ${lost.length === 1 ? "one item it used was" : `${lost.length} items it used were`} deleted before this session. Edit ${f.name} to pick another` : `What ${f.name} was built on was deleted before this session, so it can't be brought back — edit it to pick another`, "warn");
    else if (fixed) this.toast(`Restored what ${f.name} is built on`);
  }
  /** context menu for a construction plane, axis or point */
  constructMenu(id: string, at: DOMRect) {
    const f = this.feature(id) as ConstructFeature | undefined; if (!f || f.type !== "construct") return;
    const shape = CONSTRUCT_SHAPE[f.kind];
    this.selection = [{ kind: "construct", id, shape, point: [0, 0, 0] }];
    this.updateSelectionHighlight(); this.renderContext();
    const run = (fn: () => void) => () => { this.closePopMenu(false); this.closeBrowser(); fn(); };
    const hide = menuItem("eyeOff", "Hide", run(() => this.setConstructVisible([id], false)));
    if (this.readOnly) { this.popMenu(f.name, at, [hide], () => this.clearSelection()); return; }
    this.popMenu(f.name, at, [
      shape === "plane" ? menuItem("sketch", "Sketch on it", run(() => this.startSketch())) : null,
      menuItem("edit", "Edit", run(() => { this.selection = []; this.editFeature(f); })),
      hide,
      menuItem("edit", "Rename", run(() => { this.clearSelection(); this.renameFeature(f); })),
      menuItem("trash", "Delete", run(() => this.deleteConstructs([id])), true),
    ], () => this.clearSelection());
  }
  selectedPlane(): PlaneDef | null {
    const p = this.selection[0];
    return p ? this.planeFromPick(p) : null;
  }
  planeFromPick(p: Pick): PlaneDef | null {
    if (p.kind === "stdPlane") return { ...STD_PLANES[p.name] };
    if (p.kind === "construct" && p.shape === "plane") {
      // a construction plane: whatever's made on it follows the plane wherever it goes
      const g = this.constructGeom(p.id);
      return g?.kind === "plane" ? { ...g.plane, label: this.feature(p.id)?.name ?? "Plane", construct: p.id } : null;
    }
    if (p.kind === "face" && p.faceType === "PLANE") {
      const pl = planeFromNormal(this.snapPoint(p.point), p.normal, "face");
      // put the origin where the face plane meets the projection of the world origin (keeps coords sane)
      const o = pl.origin; const n = pl.normal;
      const d = o[0] * n[0] + o[1] * n[1] + o[2] * n[2];
      pl.origin = [n[0] * d, n[1] * d, n[2] * d].map((v) => +v.toFixed(6)) as Vec3;
      // remember the face, so a sketch on it can follow it if it moves later
      pl.face = { body: p.body, p: this.snapPoint(p.point), n: pl.normal };
      return pl;
    }
    return null;
  }
  private snapPoint(p: Vec3): Vec3 { return p.map((v) => Math.round(v * 1e5) / 1e5) as Vec3; }
  /**
   * Look straight at a face or plane, filling most of the view with it: a flat face square-on from its outside, a
   * curved one from the way it faces on average (where it faces one way at all), else from where you are.
   */
  squareUp(p: Pick): boolean {
    let pts: THREE.Vector3[] = [], n: THREE.Vector3 | null = null;
    if (p.kind === "face") {
      const inf = this.vp.faceInfo(p.body, p.index); if (!inf) return false;
      pts = inf.pts;
      n = p.faceType === "PLANE" ? new THREE.Vector3(...p.normal) : inf.normal.lengthSq() > 0.25 ? inf.normal.clone() : null;
    } else {
      const pl = this.planeFromPick(p); if (!pl) return false;
      n = new THREE.Vector3(...pl.normal);
      const g = p.kind === "construct" ? this.constructGeom(p.id) : null;
      const h = g?.kind === "plane" ? g.size / 2 : Viewport.PLANE_SIZE / 2;
      const c = g?.kind === "plane" ? new THREE.Vector3(...g.at) : new THREE.Vector3(...(p.kind === "stdPlane" ? [Viewport.PLANE_SIZE / 2, Viewport.PLANE_SIZE / 2, Viewport.PLANE_SIZE / 2].map((v, k) => (pl.normal[k] ? 0 : v)) as Vec3 : pl.origin));
      const x = new THREE.Vector3(...pl.xDir).normalize(), y = n.clone().normalize().cross(x);
      for (const [i, j] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) pts.push(c.clone().addScaledVector(x, i * h).addScaledVector(y, j * h));
    }
    if (!pts.length) return false;
    const cur = this.vp.shot();
    let d: Vec3 = n ? (n.normalize().toArray() as Vec3) : cur.dir;
    // a plane seen from behind: look from the side you're on
    if (n && p.kind !== "face" && n.dot(new THREE.Vector3(...cur.dir)) < 0) d = n.clone().negate().toArray() as Vec3;
    // up: the world's up when it's a wall; looking down (or up) at a floor, keep the screen's up as near as it was
    const up: Vec3 = Math.abs(d[2]) < 0.97 ? [0, 0, 1] : cur.up;
    this.vp.goTo(this.vp.fitShot(pts, d, up, 0.72));
    return true;
  }
  /** the middle of a picked edge (what an edge reference stores) */
  edgeMidPoint(p: Pick): Vec3 { return this.edgeMid(p); }
  private edgeMid(p: Pick): Vec3 {
    if (p.kind !== "edge") return [0, 0, 0];
    const m = this.vp.getBodyMesh(p.body); if (!m) return p.point;
    // midpoint of the polyline making this edge (by arc length)
    const s = m.edgeGroups[p.index * 2], c = m.edgeGroups[p.index * 2 + 1];
    const pts: Vec3[] = [];
    for (let k = s; k < s + c; k++) pts.push([m.edges[k * 3], m.edges[k * 3 + 1], m.edges[k * 3 + 2]]);
    let total = 0; const segs: number[] = [];
    for (let k = 0; k + 1 < pts.length; k += 2) { const l = Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][1] - pts[k][1], pts[k + 1][2] - pts[k][2]); segs.push(l); total += l; }
    let acc = 0;
    for (let k = 0, j = 0; k + 1 < pts.length; k += 2, j++) {
      if (acc + segs[j] >= total / 2) { const t = (total / 2 - acc) / (segs[j] || 1); return [0, 1, 2].map((i) => pts[k][i] + (pts[k + 1][i] - pts[k][i]) * t) as Vec3; }
      acc += segs[j];
    }
    return p.point;
  }

  // ================================================================ input routing
  private onTap(p: Pick | null, e: PointerEvent) {
    if (this.mode === "pickPlane") {
      if (!p) return;
      const pl = this.planeFromPick(p);
      if (!pl) { this.toast("Pick a flat face, an origin plane or a construction plane", "warn"); return; }
      this.vp.showPlanes(false);
      this.createSketch(pl);
      return;
    }
    if (this.mode === "feature" && this.draft) { this.onFeaturePick(p, e); return; }
    if (this.mode === "measure") { this.onMeasurePick(p); return; }
    if (this.mode === "section") return;
    if (this.mode === "print") { this.onPrintPick(p); return; }
    // a double click / double tap on a face or a plane: look at it square-on, close up (it stays selected — Sketch
    // and the rest are in the action bar)
    if (this.mode === "model" && this.isDoubleTap(p, e) && p) {
      if (this.squareUp(p)) { this.selection = [p]; this.updateSelectionHighlight(); this.renderContext(); return; }
    }
    // model mode selection
    const additive = e.pointerType !== "mouse" || e.shiftKey || e.ctrlKey || e.metaKey;
    if (!p) { this.selection = []; }
    else {
      // shapes are picked from one sketch at a time (that's what Extrude and Revolve take)
      if (p.kind === "profile") this.selection = this.selection.filter((s) => s.kind !== "profile" || s.sketch === p.sketch);
      const i = this.selection.findIndex((s) => samePick(s, p));
      if (i >= 0) this.selection.splice(i, 1);
      else if (additive) this.selection.push(p);
      else this.selection = [p];
    }
    this.updateSelectionHighlight();
    this.renderContext();
  }
  /** the last tap in the model: when, where, and on what (to spot a double click / double tap) */
  private lastTap: { t: number; x: number; y: number; key: string } | null = null;
  private isDoubleTap(p: Pick | null, e: PointerEvent): boolean {
    const key = !p ? "" : p.kind === "face" ? `f:${p.body}:${p.index}` : p.kind === "construct" ? `c:${p.id}` : p.kind === "stdPlane" ? `s:${p.name}` : "";
    // (timed by the taps themselves, not by when they're handled: a busy moment after the first can't split a double)
    const now = e?.timeStamp || performance.now(), touch = e?.pointerType !== "mouse";
    const last = this.lastTap;
    const hit = !!key && !!last && last.key === key && now - last.t < (touch ? 450 : 400) && Math.hypot(e.clientX - last.x, e.clientY - last.y) < (touch ? 30 : 12);
    // (a third tap starts over rather than counting as another double)
    this.lastTap = hit ? null : { t: now, x: e?.clientX ?? 0, y: e?.clientY ?? 0, key };
    return hit;
  }
  private onLongPress(p: Pick | null, e?: PointerEvent) {
    if (this.mode !== "model" || !p) return;
    if (p.kind === "construct") {
      if (e?.pointerType !== "mouse") navigator.vibrate?.(15);
      this.constructMenu(p.id, new DOMRect(e?.clientX ?? innerWidth / 2, e?.clientY ?? innerHeight / 2, 0, 0));
      return;
    }
    const isSketch = p.kind === "profile" || p.kind === "sketch";
    if (!isSketch && !("body" in p)) return;
    if (e?.pointerType !== "mouse") navigator.vibrate?.(15);
    const x = e?.clientX ?? innerWidth / 2, y = e?.clientY ?? innerHeight / 2;
    if (isSketch) this.sketchMenu(p, new DOMRect(x, y, 0, 0));
    else this.bodyMenu((p as any).body, new DOMRect(x, y, 0, 0));
  }
  /** context menu for a sketch (a shape in it, or one of its lines): highlights what was picked while open */
  sketchMenu(p: Extract<Pick, { kind: "profile" | "sketch" }>, at: DOMRect) {
    const sk = this.feature(p.sketch) as SketchFeature | undefined;
    if (!sk || sk.type !== "sketch") return;
    this.selection = [p];
    this.updateSelectionHighlight(); this.renderContext();
    const run = (fn: () => void) => () => { this.closePopMenu(false); this.closeBrowser(); fn(); };
    const hide = menuItem("eyeOff", "Hide", run(() => this.setSketchVisible(sk, false)));
    if (this.readOnly) { this.popMenu(sk.name, at, [hide], () => this.clearSelection()); return; }
    const shape = p.kind === "profile";
    const hasShapes = !shape && this.sketchDisplays.some((g) => g.userData.sketch === sk.id && g.children.some((o) => o.userData.region));
    // a line picked in a sketch with closed shapes: offer them all
    const allShapes = () => {
      this.selection = this.sketchDisplays.filter((g) => g.userData.sketch === sk.id).flatMap((g) => g.children.filter((o) => o.userData.region))
        .map((o) => ({ kind: "profile" as const, sketch: sk.id, seed: o.userData.region.seed as V2, point: p.point }));
    };
    this.popMenu(sk.name, at, [
      menuItem("sketch", "Edit sketch", run(() => { this.selection = []; this.editFeature(sk); })),
      shape || hasShapes ? menuItem("extrude", shape ? "Extrude this shape" : "Extrude all shapes", run(() => { if (!shape) allShapes(); this.startFeature("extrude"); })) : null,
      shape || hasShapes ? menuItem("revolve", shape ? "Revolve this shape" : "Revolve all shapes", run(() => { if (!shape) allShapes(); this.startFeature("revolve"); })) : null,
      hide,
      menuItem("edit", "Rename", run(() => { this.clearSelection(); this.renameFeature(sk); })),
      menuItem("trash", "Delete sketch", run(() => this.deleteSketches([sk.id])), true),
    ], () => this.clearSelection());
  }
  setSketchVisible(sk: SketchFeature, on: boolean) {
    sk.visible = on;
    this.selection = this.selection.filter((s) => !((s.kind === "profile" || s.kind === "sketch") && s.sketch === sk.id));
    this.commit("Sketch visibility", false);
    this.renderSketchDisplays(); this.updateSelectionHighlight(); this.renderContext(); this.renderBrowser();
  }
  renameFeature(f: Feature) {
    const inp = h("input", { class: "input", value: f.name }) as HTMLInputElement;
    const go = () => { f.name = inp.value.trim() || f.name; this.commit("Rename"); this.closeModal(); };
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } });
    this.modal("Rename", h("div", null, inp, h("div", { class: "row-actions end" }, h("button", { class: "btn primary", onclick: go }, "Rename"))));
    setTimeout(() => readyInput(inp), 50);
  }
  /**
   * Delete whole sketches (from the model, the timeline, or the Delete key). What was built from one stays: a sketch
   * an extrusion (say) is built from goes out of sight and out of the lists, but is kept inside so the body stays
   * as it is — and can still be changed by editing that step. It goes for good once nothing uses it.
   */
  deleteSketches(ids: string[], alsoBodies: string[] = []) {
    const sks = ids.map((id) => this.feature(id)).filter((f): f is SketchFeature => !!f && f.type === "sketch");
    if (!sks.length && !alsoBodies.length) return;
    const kept: string[] = [];
    for (const sk of sks) {
      const users = this.doc.features.filter((f) => f !== sk && sketchesUsedBy(f).includes(sk.id));
      if (users.length) { sk.removed = true; sk.visible = false; kept.push(...users.map((u) => u.name)); continue; }
      const i = this.doc.features.indexOf(sk); if (i < 0) continue;
      this.doc.features.splice(i, 1);
      if (this.doc.rollback != null && i < this.doc.rollback) this.doc.rollback--;
    }
    this.selection = this.selection.filter((s) => !((s.kind === "profile" || s.kind === "sketch") && ids.includes(s.sketch)));
    if (alsoBodies.length) { this.deleteSelectionBodies(); return; } // one commit, with the bodies
    this.commit(sks.length > 1 ? `Delete ${sks.length} sketches` : `Delete ${sks[0].name}`);
    this.renderSketchDisplays(); this.updateSelectionHighlight(); this.renderContext(); this.renderBrowser();
    const what = sks.length > 1 ? `${sks.length} sketches` : sks[0].name;
    const users = [...new Set(kept)];
    this.toast(users.length
      ? `Deleted ${what} — ${users.join(", ")} keep${users.length === 1 ? "s" : ""} ${users.length === 1 ? "its" : "their"} shape (edit ${users.length === 1 ? "it" : "them"} to change it). Undo brings ${sks.length > 1 ? "them" : "it"} back`
      : `Deleted ${what} — Undo brings ${sks.length > 1 ? "them" : "it"} back`);
  }
  /** the Delete key: picked bodies, and the sketches picked shapes or lines belong to */
  deleteSelection() {
    const cons = [...new Set(this.selection.filter((p) => p.kind === "construct").map((p) => (p as any).id as string))];
    if (cons.length && !this.selectedBodies().length) { this.deleteConstructs(cons); return; }
    const sketches = [...new Set(this.selection.filter((p) => p.kind === "profile" || p.kind === "sketch").map((p) => (p as any).sketch as string))];
    // only bodies picked as whole bodies: a face or an edge picked (to fillet it, say) doesn't take its body with it
    const whole = this.selection.some((p) => p.kind === "body");
    if (sketches.length) { this.deleteSketches(sketches, whole ? this.selectedBodies() : []); return; }
    if (whole) { this.deleteSelectionBodies(); return; }
    if (this.selection.some((p) => p.kind === "face" || p.kind === "edge")) this.toast("Faces and edges can't be deleted on their own — to delete the body, long-press it (or right-click) and pick Delete", "info");
  }
  /** context menu for one body: highlights it while open; dismissing clears the selection */
  bodyMenu(id: string, at: DOMRect) {
    if (!this.doc.bodies[id] && !this.bodyIds().includes(id)) return;
    this.selection = [{ kind: "body", body: id, point: [0, 0, 0] }];
    this.updateSelectionHighlight(); this.renderContext();
    const hidden = this.doc.bodies[id]?.visible === false;
    const clearView = !!this.doc.bodies[id]?.seeThrough;
    const run = (fn: () => void, _needsView = false) => () => {
      this.closePopMenu(false);
      this.closeBrowser(); // picking an action means you're done with the list
      fn();
    };
    const seeThrough = menuItem("xray", clearView ? "Solid" : "See-through", run(() => { this.toggleSeeThrough(id); this.clearSelection(); }));
    if (this.readOnly) {
      this.popMenu(this.bodyName(id), at, [
        menuItem(hidden ? "eye" : "eyeOff", hidden ? "Show" : "Hide", run(() => { this.setBodyMeta(id, { visible: hidden }); this.clearSelection(); })),
        seeThrough,
        menuItem("props", "Mass & Size", run(() => this.showProperties())),
      ], () => this.clearSelection());
      return;
    }
    this.popMenu(this.bodyName(id), at, [
      menuItem("move", "Move / Copy", run(() => this.startFeature("move"), true)),
      menuItem("pattern", "Pattern", run(() => this.startFeature("pattern"), true)),
      menuItem("mirror", "Mirror", run(() => this.startFeature("mirror"), true)),
      menuItem("size", "Scale", run(() => this.startFeature("scale"), true)),
      menuItem("paint", "Paint", run(() => this.startFeature("paint"), true)),
      menuItem(hidden ? "eye" : "eyeOff", hidden ? "Show" : "Hide", run(() => { this.setBodyMeta(id, { visible: hidden }); this.clearSelection(); })),
      seeThrough,
      menuItem("fillet", "Round all edges", run(() => { this.selection = []; this.startFeature("fillet", { bodies: [id] }); })),
      menuItem("reference", this.isReference(id) ? "Print it (not reference)" : "Reference (don't print)", run(() => { this.setReference([id], !this.isReference(id)); this.clearSelection(); })),
      menuItem("chamfer", "Bevel all edges", run(() => { this.selection = []; this.startFeature("chamfer", { bodies: [id] }); })),
      menuItem("printRound", "Round for printing", run(() => { this.selection = []; this.startFeature("printRound", { bodies: [id] }); })),
      menuItem("edit", "Rename", run(() => { this.renameBody(id); this.clearSelection(); })),
      menuItem("props", "Mass & Size", run(() => this.showProperties())),
      menuItem("trash", "Delete", run(() => this.deleteSelectionBodies()), true),
    ], () => this.clearSelection());
  }
  private clearSelection() { this.selection = []; this.updateSelectionHighlight(); this.renderContext(); }
  private pop: { el: HTMLElement; onDismiss?: () => void } | null = null;
  /** small anchored menu: below the anchor (above it when there's no room), clamped on screen */
  popMenu(title: string, at: DOMRect, items: (HTMLElement | null)[], onDismiss?: () => void) {
    this.closePopMenu(false);
    const menu = h("div", { class: "pop-menu", role: "menu", "aria-label": title },
      h("div", { class: "pop-title" }, title), ...items.filter(Boolean).map((b) => { b!.setAttribute("role", "menuitem"); return b!; }));
    const scrim = h("div", { class: "pop-scrim" }, menu);
    // a menu opened by a long press appears under the finger: lifting it must not choose whatever item landed
    // there — an item only counts once a press has started on the menu itself (keyboard choices always count)
    let armed = false;
    menu.addEventListener("pointerdown", () => { armed = true; }, true);
    menu.addEventListener("click", (e) => { if (!armed && e.detail !== 0) { e.stopPropagation(); e.preventDefault(); } }, true);
    scrim.addEventListener("pointerdown", (e) => { if (e.target === scrim) { e.preventDefault(); this.popDismissedAt = performance.now(); this.closePopMenu(true); } });
    scrim.addEventListener("contextmenu", (e) => e.preventDefault());
    document.body.append(scrim);
    // (offset sizes: unaffected by the opening animation's scale; in the menu's own pixels, so times the UI size)
    const mw = menu.offsetWidth * uiZoom(), mh = menu.offsetHeight * uiZoom(), pad = 8;
    let x = at.width ? at.left + 8 : at.left, y = at.bottom + 4;
    if (y + mh > innerHeight - pad) y = Math.max(pad, (at.height ? at.top : at.top) - mh - 4);
    x = Math.min(Math.max(pad, x), innerWidth - mw - pad);
    menu.style.left = zpx(x); menu.style.top = zpx(y);
    this.pop = { el: scrim, onDismiss };
    menu.querySelector<HTMLElement>(".menu-item")?.focus({ preventScroll: true });
  }
  closePopMenu(dismissed: boolean) {
    const p = this.pop; if (!p) return false;
    this.pop = null; p.el.remove();
    if (dismissed) p.onDismiss?.();
    return true;
  }
  private updateSelectionHighlight() {
    if (this.mode === "feature" && this.draft) { this.vp.setSelection(this.draft?.type === "paint" ? [] : this.draftPicks()); return; } // paint shows itself
    if (this.mode === "measure") { this.vp.setSelection(this.measurePicks); return; }
    // drop picks for bodies that no longer exist
    const ids = new Set(this.bodyIds());
    this.selection = this.selection.filter((p) => !("body" in p) || ids.has((p as any).body));
    // …and for sketch shapes that are no longer on screen (hidden, used up, or redrawn without that region)
    if (this.mode === "model") this.selection = this.selection.filter((p) => (p.kind !== "profile" || !!this.regionMesh(p)) && (p.kind !== "sketch" || this.sketchDisplays.some((g) => g.userData.sketch === p.sketch))
      && (p.kind !== "construct" || ((this.feature(p.id) as ConstructFeature | undefined)?.visible !== false && !!this.constructGeom(p.id))));
    this.vp.setSelection(this.selection.filter((p) => p.kind !== "profile" && p.kind !== "sketch"));
    this.paintRegions();
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    const inField = !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT");
    // Esc = cancel / close, Enter = confirm / finish — wherever you are
    if (e.key === "Escape" && this.pop) { this.closePopMenu(true); e.preventDefault(); e.stopImmediatePropagation(); return; }
    if (e.key === "Enter" && this.pop) return; // the focused menu item handles Enter
    if (e.key === "Escape" || e.key === "Enter") {
      const modal = document.querySelector(".modal");
      if (modal) {
        if (e.key === "Escape") this.closeModal();
        else {
          // Enter presses the dialog's primary button; dialogs without one (info, delete confirms) just close safely
          const primary = modal.querySelector<HTMLButtonElement>(".btn.primary:not(:disabled)");
          if (t?.tagName === "TEXTAREA") return;
          if (primary) primary.click(); else this.closeModal();
        }
        e.preventDefault(); e.stopImmediatePropagation(); return;
      }
      if (e.key === "Escape" && this.openTray) { this.closeTray(); e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (e.key === "Escape" && this.el.browser.classList.contains("open")) { this.toggleBrowser(); e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (this.mode === "feature") {
        if (inField && t.closest(".sheet") && e.key === "Enter") return; // the field commits its value, then confirms
        e.preventDefault();
        if (e.key === "Escape") { (document.activeElement as HTMLElement)?.blur?.(); this.cancelFeature(); } else this.okFeature();
        return;
      }
      if (this.mode === "print" && (this.printState.picking || this.printState.loadPick)) { if (e.key === "Escape") { e.preventDefault(); this.printState.picking = false; this.printState.loadPick = null; this.vp.filter = "none"; this.renderHint(null); this.renderPrint(); } return; }
      if (this.mode === "import") { if (!inField) { e.preventDefault(); if (e.key === "Escape") this.importView?.cancel(); else this.importView?.confirm(); } return; }
      if (this.mode === "measure" || this.mode === "section" || this.mode === "pickPlane" || this.mode === "print" || this.mode === "clearance" || this.mode === "supports" || this.mode === "thin") { if (e.key === "Escape" || !inField) { e.preventDefault(); this.exitMode(); } return; }
      if (this.mode === "sketch") return; // the sketcher handles its own Esc / Enter
      if (this.mode === "model" && e.key === "Escape" && !inField) { this.selection = []; this.updateSelectionHighlight(); this.renderContext(); return; }
    }
    if (inField) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? this.redo() : this.undo(); return; }
    if (mod && e.key.toLowerCase() === "y") { e.preventDefault(); this.redo(); return; }
    if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); this.saveNow(); this.toast("Saved"); return; }
    // command search: Ctrl/⌘+K or "/" wherever you are (S in the model)
    if ((mod && e.key.toLowerCase() === "k") || (!mod && e.key === "/" && !document.querySelector(".modal"))) { e.preventDefault(); e.stopImmediatePropagation(); this.openSearch(); return; }
    // the list of shortcuts: ? or F1
    if ((e.key === "?" || e.key === "F1") && !document.querySelector(".modal")) { e.preventDefault(); this.shortcutsDialog(); return; }
    // export and import: Ctrl/⌘+E, Ctrl/⌘+O
    if (mod && e.key.toLowerCase() === "e" && this.mode === "model") { e.preventDefault(); void this.exportDialog(); return; }
    if (mod && e.key.toLowerCase() === "o" && this.mode === "model" && !this.readOnly) { e.preventDefault(); this.importFile(); return; }
    if (this.mode !== "model" || mod) return;
    // rolled back: ← → step the timeline's slider one place, like the ◀ ▶ buttons
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && this.stepping() && !document.querySelector(".modal")) {
      e.preventDefault(); this.step(e.key === "ArrowLeft" ? -1 : 1); return;
    }
    const k = e.key.toLowerCase();
    if (this.readOnly && !["m", "p", "s", "x", "0", "1", "3", "7"].includes(k)) { if (e.shiftKey && k === "f") this.vp.fit(); return; }
    const map: Record<string, () => void> = {
      s: () => this.openSearch(), x: () => this.setXray(!this.xray), k: () => this.startSketch(), e: () => this.startFeature("extrude"), f: () => this.startFeature("fillet"), c: () => this.startFeature("chamfer"),
      h: () => this.startFeature("hole"), t: () => this.startFeature("thread"), m: () => this.enterMeasure(), r: () => this.startFeature("revolve"), q: () => this.startFeature("pressPull"), p: () => this.enterPrint(),
      delete: () => this.deleteSelection(), backspace: () => this.deleteSelection(),
      "0": () => this.vp.home(), "1": () => this.vp.setView([0, -1, 0]), "3": () => this.vp.setView([1, 0, 0]), "7": () => this.vp.setView([0, 0, 1], [0, 1, 0]),
    };
    if (e.shiftKey && k === "f") { this.fitSmart(); return; }
    // (the S that opens the search box must not also type itself into it)
    if (map[k]) { if (k === "s") e.preventDefault(); map[k](); }
  }

  // ================================================================ modes
  exitMode(rebuild = true) {
    const m = this.mode;
    if (m === "sketch") this.finishSketch(false);
    if (m === "feature") { closeKeypad(false); this.draft = null; this.activePick = null; this.closeToolUI(); this.vp.handles?.clear(); this.vp.gizmo?.clear(); this.vp.setGuides([]); this.vp.showPlanes(false); this.vp.filter = "any"; }
    if (m === "measure") { this.clearMeasure(); }
    if (m === "import") { const v = this.importView; this.importView = null; v?.cancel(); }
    if (m === "section") { this.vp.setSection(null); this.vp.handles?.clear(); this.sectionUI = null; }
    if (m === "thin") { this.thinState.run++; this.vp.setTint(null); }
    if (m === "supports") {
      const st = this.supState; st.run++; st.label?.remove(); st.label = null; this.vp.setMarks([]); this.vp.setOverhang(null);
    }
    if (m === "clearance") {
      this.clearState.run++; this.clearState.label?.remove(); this.clearState.label = null; this.vp.setMarks([]);
      if (this.clearState.xrayed) { this.clearState.xrayed = false; this.setXray(false, true); }
    }
    if (m === "print") {
      this.vp.setOverhang(null); this.printState.picking = false; this.printState.loadPick = null; this.printState.suggestions = null;
      this.vp.setLayers(null); this.vp.setLoads([]); this.vp.onLayerStep = null;
      // back to where you were looking before the print check swung the camera underneath
      const v = this.printState.view;
      if (v) { this.vp.setView(v.dir, [0, 0, 1], true, v.target, v.dist); this.printState.view = null; }
    }
    if (m === "pickPlane") this.vp.showPlanes(false);
    this.mode = "model";
    this.vp.filter = "any";
    document.body.dataset.mode = "model";
    this.updateSnapHold();
    this.placeEndBtn();
    this.el.panel.classList.remove("open");
    this.el.sheet.classList.remove("open");
    this.updateInsets();
    this.renderHint(null);
    this.updateSelectionHighlight(); // (what the mode had highlighted — Measure's picks — goes with it)
    this.renderContext();
    this.renderDock();
    this.renderTop();
    if (rebuild && m !== "pickPlane" && m !== "measure" && m !== "section" && m !== "print" && m !== "clearance" && m !== "supports" && m !== "thin" && m !== "import") this.rebuild();
    else this.renderSketchDisplays();
  }
  private setMode(m: Mode) {
    this.hideFaceTag();
    if (this.mode !== "model" && this.mode !== m) this.exitMode(false);
    this.mode = m;
    document.body.dataset.mode = m;
    this.updateSnapHold();
    this.placeEndBtn();
    this.el.empty.classList.remove("on");
    this.closeTray();
    // (on a phone, Bodies & Sketches covers most of the view: a tool or mode starting — from a shortcut, a dropped file —
    // puts it away, as a tap outside it would)
    if (!window.matchMedia("(min-width: 820px)").matches) this.closeBrowser();
    this.renderDock();
    this.renderTop();
  }

  // ---------------------------------------------------------------- sketch
  startSketch() {
    if (this.viewOnly()) return;
    const left = this.leaveDraft();
    const pl = this.selectedPlane();
    if (pl) { this.createSketch(pl); left?.(); return; }
    this.setMode("pickPlane");
    left?.();
    this.vp.showPlanes(true);
    this.vp.filter = "plane";
    // the origin planes by name too: they can sit behind (or inside) the part, and look alike from some angles
    const on = (k: "XY" | "XZ" | "YZ") => () => { this.vp.showPlanes(false); this.createSketch({ ...STD_PLANES[k] }); };
    this.setBanner("Tap a flat face or a plane to sketch on — or:", "info", [
      { label: "Top (XY)", run: on("XY") }, { label: "Front (XZ)", run: on("XZ") }, { label: "Right (YZ)", run: on("YZ") }, { label: "Cancel", run: () => this.exitMode() }]);
  }
  private createSketch(pl: PlaneDef) {
    const n = this.doc.features.filter((f) => f.type === "sketch").length + 1;
    const sk: SketchFeature = { id: uid("s"), name: `Sketch ${n}`, type: "sketch", plane: pl, points: [], entities: [], constraints: [] };
    const entry = this.entryPoint(); // before the sketch exists, so Cancel removes it again
    const at = this.doc.rollback ?? this.doc.features.length;
    this.doc.features.splice(at, 0, sk);
    if (this.doc.rollback != null) this.doc.rollback++;
    this.commit("New sketch", false);
    this.editSketch(sk);
    this.sketchEntry = entry;
  }
  editSketch(sk: SketchFeature) {
    this.preSketchView = this.vp.saveView();
    this.setMode("sketch");
    this.selection = []; this.vp.clearHighlights();
    this.editingSketch = sk; this.sketchBodies = null;
    this.sketchBefore = JSON.stringify(sk);
    this.sketchEntry = this.entryPoint();
    // show the model as it was before this sketch
    const idx = this.doc.features.indexOf(sk);
    this.kernel.evaluate({ ...this.doc, assets: undefined, prints: undefined, printBlobs: undefined, rollback: idx }, this.detail).then((r) => { if (r && this.mode === "sketch" && this.editingSketch === sk) { this.sketchBodies = r.bodies; this.vp.setBodies(r.bodies, (id) => this.bodyVisual(id)); } });
    this.renderSketchDisplays();
    this.sketcher.snapCfg = this.settings.snap;
    this.sketcher.begin(sk);
    // straight at the sketch, centred on what's drawn — or on the face it's on
    this.frameSketch(sk);
    // "before" is the sketch as it opens (with its built-in axis lines), so opening alone never counts as a change
    this.sketchBefore = JSON.stringify(sk);
    this.renderTimeline();
    this.closeSkMenus();
    this.sketcher.setTool(sk.entities.filter((e) => !["axX", "axY"].includes(e.id)).length ? "select" : byKey("rect"));
    this.renderSketchUI();
    this.renderHint(null);
  }
  finishSketch(exit = true) {
    if (!this.editingSketch) return;
    const sk = this.editingSketch;
    // a shape still waiting for its size (or a spline mid-way) is part of what you drew: keep it
    if (!this.sketcher.settle()) return;
    this.setBanner(null);
    this.sketcher.end();
    this.editingSketch = null;
    this.el.sketchbar.classList.remove("open");
    this.el.histBtns.querySelector(".sk-dof")?.remove();
    this.vp.setOrtho(this.settings.ortho); this.vp.orbitMode = this.settings.orbit === "classic" ? "classic" : "object"; this.vp.trackpad = !!this.settings.trackpad;
    this.vp.filter = "any";
    if (JSON.stringify(sk) !== this.sketchBefore) { this.doc.modified = Date.now(); this.scheduleSave(); }
    if (exit) {
      this.mode = "model"; document.body.dataset.mode = "model"; this.updateSnapHold();
      this.renderDock(); this.renderTop();
      if (this.dropIfEmpty(sk)) { if (this.preSketchView) this.vp.restoreView(this.preSketchView); this.renderContext(); return; }
      this.rebuild();
      const idx = this.doc.features.indexOf(sk);
      const used = this.doc.features.slice(idx + 1).some((f) => sketchesUsedBy(f).includes(sk.id));
      const hasRegions = defaultSeeds(sk).length > 0;
      // back to 3D: where you were, if the sketch shows well from there — else turned and framed on it, ready to extrude
      this.leaveSketchView(sk);
      if (!used && hasRegions) this.renderContext([{ label: "Extrude", icon: "extrude", primary: true, run: () => this.startFeature("extrude") }, { label: "Revolve", icon: "revolve", run: () => this.startFeature("revolve") }], "Sketch closed — what next?");
      else this.renderContext();
    }
  }
  /** Esc with nothing in progress: leave the sketch. A brand-new sketch with nothing drawn is removed again. */
  escapeSketch() { this.finishSketch(true); }
  /** Cancel: throw away everything done in this sketch (a new sketch goes completely) and leave sketch mode */
  cancelSketch(confirmed = false, then?: () => void) {
    const sk = this.editingSketch, entry = this.sketchEntry; if (!sk || !entry) return;
    const isNew = !JSON.parse(entry.doc).features.some((f: Feature) => f.id === sk.id);
    const changed = JSON.stringify(sk) !== this.sketchBefore || this.sketcher.busy;
    if (changed && !confirmed) {
      this.modal(isNew ? "Discard this sketch?" : "Discard your changes?", h("div", null,
        h("p", { class: "muted" }, isNew ? "Everything drawn in this sketch will be thrown away and the sketch removed." : "The sketch goes back to how it was when you opened it."),
        h("div", { class: "row-actions end" },
          h("button", { class: "btn", onclick: () => this.closeModal() }, "Keep sketching"),
          h("button", { class: "btn danger", onclick: () => { this.closeModal(); this.cancelSketch(true, then); } }, isNew ? "Discard sketch" : "Discard changes"))));
      return;
    }
    this.setBanner(null);
    this.sketcher.end();
    this.editingSketch = null; this.sketchEntry = null;
    this.el.sketchbar.classList.remove("open");
    this.el.histBtns.querySelector(".sk-dof")?.remove();
    this.vp.setOrtho(this.settings.ortho); this.vp.orbitMode = this.settings.orbit === "classic" ? "classic" : "object"; this.vp.trackpad = !!this.settings.trackpad;
    this.vp.filter = "any";
    // history goes back to the moment the sketch was opened: its steps can't be redone into a sketch that's gone
    const at = entry.top == null ? 0 : this.undoStack.lastIndexOf(entry.top) + 1;
    this.undoStack.length = Math.min(this.undoStack.length, at > 0 ? at : entry.undoLen);
    this.redoStack = [];
    const doc = JSON.parse(entry.doc) as CadDoc;
    if (this.doc.assets) doc.assets = this.doc.assets; // photos added here are tidied away on the next save
    if (this.doc.prints) { doc.prints = this.doc.prints; doc.printBlobs = this.doc.printBlobs; }
    doc.modified = Date.now(); // newer than the sketch's own saves, so they don't win over it
    this.doc = doc; this.lastSnapshot = this.snap();
    this.selection = [];
    this.mode = "model"; document.body.dataset.mode = "model"; this.updateSnapHold();
    this.renderDock(); this.renderTop();
    this.scheduleSave();
    this.rebuild();
    if (this.preSketchView) this.vp.restoreView(this.preSketchView); else this.vp.setView(HOME_VIEW, [0, 0, 1], true);
    this.renderContext();
    if (changed || isNew) this.toast(isNew ? "Sketch discarded" : "Sketch changes discarded", "info");
    then?.();
  }
  /** a brand-new sketch left with nothing drawn in it is removed again rather than cluttering the timeline */
  private dropIfEmpty(sk: SketchFeature) {
    // (a photo put in to trace, scaled and straightened, isn't nothing: Finish kept the sketch and threw the photo away)
    const empty = !sk.entities.some((e) => !["axX", "axY"].includes(e.id)) && !sk.underlay;
    const fresh = this.sketchBefore && !(JSON.parse(this.sketchBefore) as SketchFeature).entities.some((e) => !["axX", "axY"].includes(e.id));
    if (!empty || !fresh) return false;
    const i = this.doc.features.indexOf(sk);
    if (i >= 0) { this.doc.features.splice(i, 1); if (this.doc.rollback != null && i < this.doc.rollback) this.doc.rollback--; this.commit("Cancel sketch"); }
    this.toast("Nothing was drawn, so the empty sketch was removed", "info");
    return true;
  }
  /** construction geometry that comes before the sketch being edited (so the sketch can use it) */
  private constructBeforeSketch(id: string): boolean {
    const sk = this.editingSketch; if (!sk) return false;
    const i = this.doc.features.findIndex((f) => f.id === id), j = this.doc.features.indexOf(sk);
    return i >= 0 && (j < 0 || i < j) && !this.doc.features[i].suppressed;
  }
  private async projectIntoSketch(x: number, y: number, touch: boolean) {
    const p = this.vp.pick(x, y, "any", touch);
    if (p?.kind === "construct") {
      // construction geometry: a point comes in as a point, an axis as a line (or a point, standing straight up out
      // of the sketch), a plane as the line where it cuts the sketch — linked, so it follows the construction
      if (!this.constructBeforeSketch(p.id)) { this.toast(`${this.feature(p.id)?.name ?? "That"} comes after this sketch in the timeline, so the sketch can't use it`, "warn"); return null; }
      const g = this.constructGeom(p.id);
      if (!g) { this.toast("That construction geometry isn't working right now — fix it first", "warn"); return null; }
      try { return { prims: projectConstruct(g, this.sketcher.sk.plane), src: { kind: "construct" as const, id: p.id } }; }
      catch (e: any) { this.toast(String(e?.message ?? e), "info"); return null; }
    }
    if (!p || (p.kind !== "edge" && p.kind !== "face")) { this.toast("Tap an edge or a face of the model, or construction geometry", "info"); return null; }
    try {
      const pl = this.sketcher.sk.plane;
      let res = await this.kernel.project([{ body: p.body, kind: p.kind, index: p.index, point: p.point }], pl);
      // an edge pointing straight at the sketch flattens to a dot: use the face under the finger instead
      if (!res.prims.length && p.kind === "edge") {
        const f = this.vp.pick(x, y, "face", touch);
        if (f && f.kind === "face") res = await this.kernel.project([{ body: f.body, kind: "face", index: f.index, point: f.point }], pl);
      }
      return res;
    } catch (e: any) { this.toast(String(e?.message ?? e).replace(/^Error: /, ""), "warn"); return null; }
  }
  private renderSketchUI() {
    queueMicrotask(() => this.placeHist());
    const bar = this.el.sketchbar;
    this.el.histBtns.querySelector(".sk-dof")?.remove();
    if (this.mode !== "sketch") { bar.classList.remove("open"); return; }
    bar.classList.add("open");
    const sk = this.sketcher;
    const phone = this.skPhone();
    // phones go back to Select once a tool has done its job; a desktop keeps the tool until another is picked
    sk.autoSelect = phone;
    remember(sk.toolId);
    const info = toolInfo(sk.toolId), fam = familyOf(sk.toolId), drawFam = fam && DRAW.includes(fam) && fam.tools.length > 1 ? fam : null;
    // the tool in use goes in the top bar, as a tool's name does: its family, and which shape of it
    const tt = this.el.toolTitle; clear(tt);
    const name = sk.toolId === "select" ? "Sketch" : drawFam ? drawFam.label : info ? toolName(info) : "Sketch";
    tt.append(h("span", { class: "tt-icon" }, icon(info?.icon ?? "dot", 20)), h("span", { class: "tt-name" }, name));
    if (drawFam && info) tt.append(h("span", { class: "tt-var", role: "button", tabindex: "0", "aria-label": `${info.label.replace(/\u00ad/g, "")} — change the ${drawFam.label.toLowerCase()} shape`,
      onclick: (e: Event) => { e.stopPropagation(); if (phone) this.openSkTray("draw", drawFam.id); else this.toggleSkFly(drawFam.id); } }, info.label === drawFam.label ? null : info.label.replace(/\u00ad/g, ""), icon("chevronDown", 14)));
    tt.append(h("span", { class: "tt-sub" }, sk.toolId === "select" ? (sk.sk?.name ?? "Sketch") : `${sk.sticky ? "Stays on · " : ""}${sk.sk?.name ?? "Sketch"}`));
    tt.title = `${name} — hold for help`;
    this.el.toolCancel.classList.toggle("tool-only", phone && (sk.toolId !== "select" || sk.busy));
    this.el.toolCancel.setAttribute("aria-label", phone && sk.toolId !== "select" ? `Put ${name} down, back to Select` : "Cancel sketch");
    clear(bar);
    this.renderSkToggles(phone);
    const toolsRow = phone ? this.skDock() : this.skDeskBar();    // context: constraints for selection
    const cons = sk.applicableConstraints();
    const ctx = h("div", { class: "sk-context" });
    const op = sk.opContext();
    // what to do next goes in the banner under the top bar; the buttons stay down here by your thumb
    let say = "";
    if (op) {
      say = op.hint;
      for (const a of op.actions) {
        if (a.range) {
          const r = a.range;
          const inp = h("input", { type: "range", min: String(r.min), max: String(r.max), step: String(r.step), value: String(r.value), "aria-label": r.label }) as HTMLInputElement;
          inp.addEventListener("input", () => r.on(+inp.value));
          inp.addEventListener("change", () => this.sketcher.photo.commitOpacity());
          ctx.append(h("label", { class: "chip range-chip", title: r.label }, icon(a.icon, 18), inp));
          continue;
        }
        ctx.append(h("button", { class: "chip" + (a.primary ? " primary" : "") + (a.on ? " on" : ""), disabled: a.disabled, onclick: () => a.run() }, icon(a.icon, 18), a.label));
      }
    } else if (sk.held && !sk.held.live) {
      // a drag was held back: what held it, and a button to take each away
      const held = sk.held;
      say = held.cons.length ? `${held.why}. Remove ${held.cons.length === 1 ? "it" : "one"} to move it freely` : held.why;
      for (const id of held.cons) {
        const c = sk.sk.constraints.find((x) => x.id === id); if (!c) continue;
        ctx.append(h("button", { class: "chip", title: `${sk.conName(c)}: ${sk.conSays(c)}`, onclick: () => sk.removeConstraints([id]) }, icon("trash", 18), `Remove ${sk.conName(c)}`));
      }
      ctx.append(h("button", { class: "chip", onclick: () => sk.clearHeld() }, icon("close", 18), "OK"));
    } else if (sk.selection.size) {
      const info = sk.selectionInfo();
      if (info?.say) say = info.say;
      for (const a of info?.actions ?? []) ctx.append(h("button", { class: "chip" + (a.primary ? " primary" : "") + (a.danger ? " danger" : ""), title: a.title ?? "", onclick: () => a.run() }, icon(a.icon, 18), a.label));
      for (const c of cons) ctx.append(h("button", { class: "chip", title: c.title ?? "", onclick: () => sk.applyConstraint(c.type, c.refs) }, icon(c.icon, 18), c.label));
      // (a constraint on its own: what it says, and Remove — nothing else applies)
      if (!info?.onlyCons) {
        if ([...sk.selection].some((id) => sk.ent(id) && !["axX", "axY"].includes(id))) {
          ctx.append(h("button", { class: "chip", onclick: () => sk.startOp("mirror") }, icon("mirror", 18), "Mirror…"));
          ctx.append(h("button", { class: "chip", onclick: () => sk.startOp("pattern") }, icon("pattern", 18), "Pattern…"));
        }
        if (sk.selectedLinks().length) ctx.append(h("button", { class: "chip", title: "Stop this projection following the model", onclick: () => sk.unlinkSelection() }, icon("link", 18), "Unlink"));
        ctx.append(h("button", { class: "chip", onclick: () => sk.toggleConstruction() }, icon("construction", 18), "Construction"));
        ctx.append(h("button", { class: "chip danger", onclick: () => sk.deleteSelection() }, icon("trash", 18), "Delete"));
      }
    } else if (sk.isPending) {
      say = touchUI() ? "Tap the size at the top to key it in exactly, or ✓ to keep it as drawn" : "Type an exact size, then Enter or ✓";
      ctx.append(
        h("button", { class: "chip primary", onclick: () => sk.accept() }, icon("check", 18), "Add"),
        h("button", { class: "chip", onclick: () => sk.cancel() }, icon("close", 18), "Cancel"));
    } else if (sk.busy) {
      ctx.append(h("button", { class: "chip", onclick: () => sk.done() }, icon("check", 18), "Done with this shape"));
    } else {
      say = sk.toolId === "select" ? SELECT_HINT : toolInfo(sk.toolId)?.hint ?? "";
    }
    // how constrained the sketch is: a chip by undo — tap to see what can still move
    const fs = sk.freedomStatus();
    if (fs.show) {
      let chip: HTMLElement | null = null;
      if (fs.redundant) {
        chip = h("button", { class: "chip sk-dof warn", title: "A constraint says again what others already say — tap to select it, then delete it",
          onclick: () => { sk.selectRedundant(); this.toast(`Selected ${fs.redundant === 1 ? "the constraint that repeats" : "the constraints that repeat"} what others already fix — delete ${fs.redundant === 1 ? "it" : "them"}: the sketch is held the same way without.`); } },
          icon("warning", 18), `${fs.redundant} repeated`);
      } else if (fs.dof === 0) {
        chip = h("button", { class: "chip sk-dof done", title: "Fully defined: every line and point is fixed by its dimensions and constraints",
          onclick: () => this.toast("Fully defined — everything (shown green) is fixed by its dimensions and constraints, so nothing can shift by accident.") },
          icon("dofDone", 18), "Fully defined");
      } else {
        chip = h("button", { class: "chip sk-dof free" + (sk.showFree ? " on" : ""), "aria-pressed": String(sk.showFree),
          title: `It can still move ${fs.dof} way${fs.dof === 1 ? "" : "s"} — tap to show what`, onclick: () => sk.toggleShowFree() },
          icon("dofFree", 18), `${fs.dof} free`);
      }
      if (!fs.ready) chip.classList.add("stale");
      this.el.histBtns.append(chip);
      if (sk.showFree && !op && !sk.selection.size && !sk.isPending && !sk.busy && fs.dof > 0)
        say = `Blue can still move (${fs.dof} way${fs.dof === 1 ? "" : "s"}) — drag it to see how, or add dimensions to lock it.`;
    }
    this.setBanner(say || null, "info");
    // a phone's open menu sits over the buttons that would be along the bottom
    const tray = phone ? this.skTrayEl() : null, fly = phone ? null : this.skFlyEl();
    bar.append(...(tray ? [tray] : [ctx]), toolsRow);
    if (fly) { bar.append(fly); requestAnimationFrame(() => this.placeSkFly(fly)); }
    this.renderTop();
    this.fitToolTitle();
  }
  /**
   * The tool's name in the top bar, when it doesn't fit beside Finish / Confirm (a phone: "Rectangle" and its
   * "2-corner ▾" ran under Finish): with a shape's variant chip, the family's icon stands in for its name; without
   * one, the name is cut short with an ellipsis.
   */
  private fitToolTitle() {
    const tt = this.el.toolTitle;
    tt.classList.remove("tight");
    if (!tt.offsetParent) return;
    if (tt.scrollWidth > tt.clientWidth + 1) tt.classList.add("tight");
  }
  // ---------------------------------------------------------------- the sketch's tools: desktop bar, phone dock
  /** the phone layout (the five-button dock and its menus) */
  private skPhone() { return !window.matchMedia("(min-width: 820px)").matches; }
  /** the phone's open menu (Constrain, Draw, Modify, More) and, in Draw, the family whose shapes it shows */
  private skTray: "constrain" | "draw" | "modify" | "more" | null = null;
  private skFam: string | null = null;
  /** the desktop bar's open list of a family's shapes */
  private skFly: string | null = null;
  private closeSkMenus() { this.skTray = null; this.skFam = null; this.skFly = null; }
  private openSkTray(g: "constrain" | "draw" | "modify" | "more", fam: string | null = null) { this.skTray = g; this.skFam = fam; this.skFly = null; this.renderSketchUI(); }
  private toggleSkFly(id: string) { this.skFly = this.skFly === id ? null : id; this.renderSketchUI(); }
  /** a tool picked from the bar or a menu (`sticky`: it stays on until ✕, a long-press's doing) */
  private pickSkTool(id: SketchTool | "import", sticky = false) {
    this.closeSkMenus();
    if (id === "import") { this.renderSketchUI(); this.importDrawing(); return; }
    remember(id);
    this.sketcher.setTool(id, sticky);
    if (sticky) this.toast(`${toolName(toolInfo(id) ?? { label: "That tool" } as SkTool)} stays on — ✕ when you're done`);
    this.renderSketchUI();
  }
  /** a button that does one thing when tapped and another when held (a long-press: the tool stays on) */
  private holdable(b: HTMLElement, tap: () => void, hold?: () => void) {
    let timer = 0, held = false, at: [number, number] = [0, 0];
    b.addEventListener("pointerdown", (e) => {
      held = false; at = [e.clientX, e.clientY];
      if (hold) timer = window.setTimeout(() => { held = true; hold(); }, 500);
    });
    const stop = () => clearTimeout(timer);
    b.addEventListener("pointermove", (e) => { if (Math.hypot(e.clientX - at[0], e.clientY - at[1]) > 10) stop(); });
    b.addEventListener("pointerup", stop); b.addEventListener("pointercancel", stop); b.addEventListener("pointerleave", stop);
    b.addEventListener("contextmenu", (e) => { if (hold) e.preventDefault(); });
    b.addEventListener("click", (e) => { e.preventDefault(); if (held) { held = false; return; } tap(); });
    return b;
  }
  /** the switches: in the top bar on a desktop (the phone has them in More) */
  private renderSkToggles(phone: boolean) {
    const box = this.el.skToggles; clear(box);
    if (phone) return;
    for (const s of this.skSwitches()) box.append(h("button", { class: "icon-btn sk-tog" + (s.on ? " on" : ""), "aria-pressed": String(s.on), title: s.title, onclick: () => { s.run(); this.renderSketchUI(); } }, icon(s.icon, 22)));
  }
  private skSwitches(): { id: string; label: string; icon: string; on: boolean; title: string; run: () => void }[] {
    const sk = this.sketcher;
    return [
      { id: "construction", label: "Construc\u00adtion", icon: "construction", on: sk.construction, title: "Construction (X) — new lines are construction lines while it's on", run: () => sk.toggleConstruction() },
      { id: "cons", label: "Constraints", icon: "cons", on: sk.showCons, title: sk.showCons ? "Constraints shown on the sketch — tap to show only those on what's selected" : "Show every constraint on the sketch", run: () => sk.setShowCons(!sk.showCons) },
      { id: "snap", label: "Snap", icon: "snap", on: this.settings.snap.enabled, title: this.settings.snap.enabled ? "Snapping on — tap to turn it off (or hold Alt / Ctrl while drawing). What it snaps to is in Settings" : "Snapping off — tap to turn it on",
        run: () => { this.settings.snap.enabled = !this.settings.snap.enabled; this.snapChanged(); this.toast(this.settings.snap.enabled ? "Snapping on" : "Snapping off — points go exactly where you put them"); } },
      { id: "look", label: "3D view", icon: "look", on: this.vp.rotateEnabled, title: "Look around in 3D", run: () => sk.look3D(!this.vp.rotateEnabled) },
    ];
  }
  /**
   * The desktop's one row: Select, the shape families (each showing the shape used last — click it for that, its
   * corner or a right-click for the others), Point; Constrain, Dimension and the editing tools; Photo, More.
   */
  private skDeskBar(): HTMLElement {
    const sk = this.sketcher;
    const tool = (t: SkTool | { id: SketchTool; label: string; icon: string; key?: string }, title?: string) =>
      h("button", { class: "tool" + (sk.toolId === t.id ? " on" : ""), title: title ?? (toolName(t as SkTool) + (t.key ? ` (${t.key})` : "")), onclick: () => this.pickSkTool(t.id) }, icon(t.icon, 22), h("span", null, t.label));
    const family = (f: SkFamily) => {
      if (f.tools.length === 1) return tool(f.tools[0]);
      const cur = f.tools.find((t) => t.id === sk.toolId) ?? lastOf(f), on = f.tools.some((t) => t.id === sk.toolId);
      const b = h("button", { class: "tool fam" + (on ? " on" : "") + (this.skFly === f.id ? " open" : ""), "data-fam": f.id, "aria-haspopup": "menu", "aria-expanded": String(this.skFly === f.id),
        title: `${f.label}: ${toolName(cur)}${f.key ? ` (${f.key})` : ""} — right-click, or click ▾, for the other ${f.id === "constrain" ? "constraints" : "shapes"}`,
        onclick: (e: MouseEvent) => { if ((e.target as HTMLElement).closest(".fam-more")) this.toggleSkFly(f.id); else this.pickSkTool(cur.id); },
        oncontextmenu: (e: MouseEvent) => { e.preventDefault(); this.toggleSkFly(f.id); } },
        icon(cur.icon, 22), h("span", null, f.label), h("i", { class: "fam-more", "aria-hidden": "true" }));
      return b;
    };
    const sep = () => h("span", { class: "sep" });
    const byId = (id: string) => MODIFY.find((t) => t.id === id)!;
    return h("div", { class: "sk-tools sk-desk", role: "toolbar", "aria-label": "Sketch tools" },
      tool({ id: "select", label: "Select", icon: "dot", key: "S" }),
      ...DRAW.map(family), sep(),
      family(DESK_CONSTRAIN), tool(DIMENSION), ...DESK_MODIFY.map(family),
      ...["offset", "mirror", "pattern", "project"].map((id) => tool(byId(id))), sep(),
      tool(PHOTO),
      h("button", { class: "tool fam" + (this.skFly === "more" ? " open" : ""), "data-fam": "more", "aria-haspopup": "menu", title: "More: bring in a DXF or SVG drawing", onclick: () => this.toggleSkFly("more") }, icon("more", 22), h("span", null, "More")));
  }
  /** the desktop's list of a family's shapes, above its button */
  private skFlyEl(): HTMLElement | null {
    const id = this.skFly; if (!id) return null;
    const sk = this.sketcher;
    const row = (ic: string, label: string, on: boolean, run: () => void, key?: string) => h("button", { class: "sk-fly-row" + (on ? " on" : ""), role: "menuitemradio", "aria-checked": String(on), onclick: run }, icon(ic, 22), h("span", null, label), key ? h("kbd", null, key) : null);
    if (id === "more") return h("div", { class: "sk-fly", role: "menu", "data-for": id }, h("div", { class: "sk-fly-title" }, "More"), row("import", "DXF / SVG drawing…", false, () => this.pickSkTool("import")));
    const f = [...DRAW, ...DESK_MODIFY, DESK_CONSTRAIN].find((x) => x.id === id); if (!f) return null;
    const cur = lastOf(f);
    return h("div", { class: "sk-fly", role: "menu", "data-for": id }, h("div", { class: "sk-fly-title" }, f.label),
      ...f.tools.map((t) => row(t.icon, (f.id === "constrain" || f.id === "trim" || f.id === "fillet" ? toolName(t) : t.label.replace(/\u00ad/g, "")), sk.toolId === t.id, () => this.pickSkTool(t.id), t === cur && f.key ? f.key : t.key)));
  }
  private placeSkFly(fly: HTMLElement) {
    const btn = this.el.sketchbar.querySelector<HTMLElement>(`.sk-desk [data-fam="${fly.dataset.for}"]`);
    if (!btn) return;
    const bar = this.el.sketchbar.getBoundingClientRect(), r = btn.getBoundingClientRect(), z = uiZoom();
    const w = fly.offsetWidth * z;
    const left = Math.max(8, Math.min(bar.width - w - 8, r.left - bar.left + r.width / 2 - w / 2));
    fly.style.left = zpx(left);
    fly.style.bottom = zpx(bar.bottom - r.top + 10);
    // never above the top of the 3D view: it scrolls inside instead
    fly.style.maxHeight = zpx(Math.max(120, r.top - 10 - this.el.stage.getBoundingClientRect().top - 8));
  }
  /** the phone's dock: Constrain, Dimension, Draw, Modify, More — a menu's button shows the tool in use from it */
  private skDock(): HTMLElement {
    const sk = this.sketcher, id = sk.toolId;
    const group = CONSTRAIN.some((t) => t.id === id) ? "constrain" : DRAW.some((f) => f.tools.some((t) => t.id === id)) ? "draw" : MODIFY.some((t) => t.id === id) ? "modify" : id === "photo" ? "more" : null;
    const ic = toolInfo(id)?.icon;
    const btn = (key: "constrain" | "draw" | "modify" | "more", label: string, idle: string) => h("button", {
      class: "dock-btn" + (group === key ? " on" : "") + (this.skTray === key ? " open" : ""), "aria-haspopup": "menu", "aria-expanded": String(this.skTray === key),
      onclick: () => { if (this.skTray === key) { this.closeSkMenus(); this.renderSketchUI(); } else this.openSkTray(key); } }, icon(group === key && ic ? ic : idle, 24), h("span", null, label));
    const dim = this.holdable(h("button", { class: "dock-btn" + (id === "dimension" ? " on" : ""), "aria-pressed": String(id === "dimension") }, icon("dimension", 24), h("span", null, "Dimension")),
      () => { if (id === "dimension") { this.closeSkMenus(); sk.cancelTool(); } else this.pickSkTool("dimension"); }, () => this.pickSkTool("dimension", true));
    return h("div", { class: "sk-tools sk-dock", role: "toolbar", "aria-label": "Sketch tools" },
      btn("constrain", "Constrain", "cons"), dim, btn("draw", "Draw", "sketch"), btn("modify", "Modify", "modify"), btn("more", "More", "more"));
  }
  /** the phone's open menu */
  private skTrayEl(): HTMLElement | null {
    const g = this.skTray; if (!g) return null;
    const sk = this.sketcher;
    const tile = (ic: string, label: string, on: boolean, tap: () => void, hold?: () => void, many = false) =>
      this.holdable(h("button", { class: "tray-btn" + (on ? " on" : ""), role: "menuitem" }, icon(ic, 30), h("span", null, label), many ? h("i", { class: "fam", "aria-hidden": "true" }) : null), tap, hold);
    const pick = (t: SkTool) => tile(t.icon, t.label, sk.toolId === t.id, () => this.pickSkTool(t.id), () => this.pickSkTool(t.id, true));
    const tray = h("div", { class: "sk-tray", role: "menu" });
    if (g === "draw" && this.skFam) {
      const f = DRAW.find((x) => x.id === this.skFam)!;
      tray.classList.add("sub", "cats");
      tray.style.setProperty("--cols", String(Math.max(4, Math.min(5, f.tools.length))));
      tray.append(h("div", { class: "tray-sub-head" },
        h("button", { class: "icon-btn tray-back", "aria-label": "Back to Draw", onclick: () => this.openSkTray("draw") }, icon("back", 22)),
        h("span", null, h("span", { class: "tray-crumb" }, "Draw › "), f.label)));
      for (const t of f.tools) tray.append(pick(t));
      return tray;
    }
    tray.classList.add("cats");
    if (g === "draw") {
      tray.style.setProperty("--cols", "5");
      for (const f of DRAW) {
        const t = lastOf(f), many = f.tools.length > 1;
        // a family starts its last-used shape straight away, and shows the others to switch to
        tray.append(tile(t.icon, f.label, f.tools.some((x) => x.id === sk.toolId), () => { remember(t.id); sk.setTool(t.id); this.skTray = many ? "draw" : null; this.skFam = many ? f.id : null; if (!many) this.closeSkMenus(); this.renderSketchUI(); }, () => this.pickSkTool(t.id, true), many));
      }
    } else if (g === "constrain") {
      tray.style.setProperty("--cols", "5");
      tray.classList.add("five");
      for (const t of CONSTRAIN) tray.append(pick(t));
      tray.append(h("div", { class: "tray-note" }, "Pick one, then tap what it applies to. With them already selected, it's added straight away."));
    } else if (g === "modify") {
      tray.style.setProperty("--cols", "5");
      for (const t of MODIFY) tray.append(pick(t));
    } else {
      tray.style.setProperty("--cols", "4");
      tray.append(h("div", { class: "tray-heading" }, "Switches"));
      for (const s of this.skSwitches()) tray.append(h("button", { class: "tray-btn tog" + (s.on ? " is-on" : ""), role: "menuitemcheckbox", "aria-checked": String(s.on), title: s.title, onclick: () => { s.run(); this.renderSketchUI(); } },
        icon(s.icon, 30), h("span", null, s.label), h("b", { class: "pill" }, s.on ? "On" : "Off")));
      tray.append(h("div", { class: "tray-heading" }, "Bring in"));
      tray.append(pick(PHOTO), tile("import", "DXF / SVG", false, () => this.pickSkTool("import")));
    }
    return tray;
  }

  // ---------------------------------------------------------------- features
  /**
   * Starting another tool while one is open leaves that one — but if it had picks in it (or was a step being
   * changed), it isn't just lost: a toast offers to go back to it, as it was.
   */
  private leaveDraft(): (() => void) | null {
    if (this.mode !== "feature" || !this.draft) return null;
    const d = JSON.parse(JSON.stringify(this.draft)) as Feature, isNew = this.draftIsNew;
    const picked = this.pickFields().reduce((n, x) => n + this.pickCount(x), 0);
    if (!picked && isNew) return null;
    const label = FEATURES[d.type]?.label ?? "the tool";
    return () => this.toast(`${label} left without ${isNew ? "adding it" : "saving changes"}`, "info", [{ label: `Back to ${label}`, run: () => { if (this.mode !== "model") this.exitMode(false); this.openFeature(d, isNew); } }]);
  }
  startFeature(type: FeatureType, opt?: any) {
    if (this.viewOnly()) return;
    const def = FEATURES[type]; if (!def) return;
    // tools that change a body: with nothing made yet there's nothing for them to work on
    const onBodies: FeatureType[] = ["fillet", "chamfer", "shell", "hole", "thread", "knurl", "teardrop", "draft", "pressPull", "paint", "combine", "split", "mirror", "pattern", "move", "delete", "scale", "splitFace", "printRound"];
    if (onBodies.includes(type) && !this.bodyIds().length) { this.toast(`Make something first — ${def.label} works on a body`, "info"); return; }
    const left = this.mode === "feature" && this.draft?.type !== type ? this.leaveDraft() : null;
    if (this.mode !== "model") this.exitMode(false);
    const f = def.create(this, opt);
    if (!f) return;
    left?.();
    f.name = f.type === "construct" ? constructName(this, f.kind) : f.type === "primitive" ? (() => { const lab = PRIMITIVES.find((x) => x.shape === (f as any).shape)?.label ?? "Shape"; return `${lab} ${this.doc.features.filter((x) => x.type === "primitive" && x.name.startsWith(lab + " ")).length + 1}`; })() : f.type === "text" && f.stamp ? "Version stamp" : f.type === "library" ? partName(f.item, f.size, f.length) : `${def.label} ${this.doc.features.filter((x) => x.type === type).length + 1}`;
    const round = type === "text" ? this.selection.find((p) => p.kind === "face" && p.faceType === "CYLINDRE") : undefined;
    this.openFeature(f, true);
    // text started with a round face picked: wrap it round that face straight away
    if (round && this.activePick === "plane") void this.onFeaturePick(round, null as any);
  }
  editFeature(f: Feature) {
    if (this.viewOnly()) return;
    if (f.type === "sketch") { if (this.mode !== "model") this.exitMode(false); this.editSketch(f); return; }
    if (f.type === "import") {
      const rb = f.rebuilt;
      if (rb) this.toast(`Rebuilt from ${f.fileName}: ${rb.faces} faces${rb.steps ? ` — its fillets, chamfers, holes and threads are the ${rb.steps} step${rb.steps > 1 ? "s" : ""} after it` : ""}. To change a face, push/pull or sketch on it.`);
      else this.toast("Imported geometry can't be edited — re-import to replace it", "warn");
      return;
    }
    if (!FEATURES[f.type]) { this.toast("This step comes from a newer DadCAD than this one: update to change it", "warn"); return; }
    if (this.mode !== "model") this.exitMode(false);
    this.openFeature(JSON.parse(JSON.stringify(f)), false);
  }
  private openFeature(f: Feature, isNew: boolean) {
    this.setMode("feature");
    this.draft = f; this.draftIsNew = isNew; this.draftFitBox = null;
    this.focusPending = true; this.toolView = this.vp.saveView(); this.toolNav = this.vp.navCount;
    const def = FEATURES[f.type];
    // default active picker: first pick field without a value, else first pick field
    const fields = def.fields(f, this).filter((x) => (x.kind === "pick" || x.kind === "holePoints") && (!(x as any).show || (x as any).show(f))) as any[];
    const empty = fields.find((x) => { const v = getPath(f, x.key); return !v || (Array.isArray(v) && !v.length) || (x.key === "profile" && v.seeds !== "all" && !v.seeds.length); });
    // a tool that says what it's picking (fillet: edges, faces or whole bodies) starts on that
    const pref = (f as any).pickMode ? fields.find((x) => x.key === (f as any).pickMode) : null;
    this.setActivePick((pref ?? empty ?? fields[0])?.key ?? null, false);
    // Parameters open with the tool (it closes by itself if there turns out to be nothing in it)
    this.paramsOpen = true; this.paramsAuto = true; this.selOpen = false;
    this.renderSheet();
    requestAnimationFrame(() => this.updateInsets());
    this.renderSketchDisplays();
    this.draftChanged(true);
  }
  setActivePick(key: string | null, render = true) {
    this.activePick = key;
    const def = this.draft ? FEATURES[this.draft.type] : null;
    const fld = def?.fields(this.draft, this).find((x: any) => x.key === key) as any;
    let filter: PickFilter = "none";
    if (key === "points") filter = "planarFace";
    else if (fld?.kind === "pick") filter = fld.filter;
    this.vp.filter = filter;
    this.vp.showPlanes(filter === "plane" || filter === "surface");
    this.renderSketchDisplays();
    this.updateSnapHold();
    if (render) this.renderSheet();
  }
  /** called whenever a field changes; `fast` while a drag is still going (see rebuild) */
  draftChanged(rerender: boolean, delay = 220, fast = false) {
    if (!this.draft) return;
    // a library part keeps the name of what it is (M3 × 12 screw) as its size changes — unless it's been renamed
    const d = this.draft;
    if (d.type === "library") {
      const fresh = partName(d.item, d.size, d.length), body = this.doc.bodies[d.id];
      for (const old of [d.name]) {
        if (old === fresh) break;
        const auto = LIBRARY_KINDS.some((k) => old.endsWith(k.kind) || old.endsWith("bearing")) || /^(Raspberry|Arduino|ESP32|Wemos|LM2596)/.test(old);
        if (!auto) break;
        d.name = fresh;
        if (body && body.name === old) body.name = fresh;
      }
    }
    if (rerender) {
      // a box in the panel still has focus (this is its change event, as you move to the next box): redraw once the
      // focus has landed, so it can be kept — redrawing now would throw away the box you just tapped (and on a
      // phone, close the keyboard)
      if (this.el.sheet.contains(document.activeElement)) { clearTimeout(this.sheetTimer); this.sheetTimer = window.setTimeout(() => { if (this.draft) this.renderSheet(); }, 0); }
      else this.renderSheet();
    }
    this.vp.setSelection(this.draft?.type === "paint" ? [] : this.draftPicks()); // paint shows itself
    clearTimeout(this.previewTimer);
    this.previewTimer = window.setTimeout(() => this.rebuild(false, fast), delay);
  }
  /**
   * A typed value was committed. The panel is redrawn only if that changes what it shows (a box appearing, a note's
   * text): redrawing as you move to the next box would throw that box away under your finger — and on a phone,
   * close the keyboard you just opened.
   */
  valueChanged() {
    if (!this.draft) return;
    this.draftChanged(this.sheetShape() !== this.shownShape, 0);
  }
  /** what the panel shows for the current draft: which fields, and any notes' text */
  private sheetShape() {
    const f = this.draft as any; if (!f) return "";
    return FEATURES[f.type].fields(f, this).filter((x: any) => !x.show || x.show(f)).map((x: any) => x.kind + ":" + x.key + (x.kind === "note" ? ":" + x.text(f, this) : "")).join("|");
  }
  private shownShape = "";
  refreshSheet() { if (this.mode === "feature") this.renderSheet(); this.draftChanged(false); }
  okFeature() {
    if (!this.draft) return;
    // a tool's move arrows are out: Confirm keeps the move and puts them away (the tool stays open)
    if (this.vp.gizmo?.isOpen) { if (keypadOpen()) closeKeypad(true); this.vp.gizmo.finishMove(true); return; }
    if (keypadOpen()) closeKeypad(true); // a number still being typed counts
    const st = this.status.get(this.draft.id);
    const f = this.draft;
    const foc = this.workFocus(this.lastResult);
    // a new step that isn't ready (nothing picked yet, or it fails) doesn't go in: say what's missing, stay open
    if (this.draftIsNew) {
      const missing = this.pickFields().find((x: any) => {
        if (x.kind === "holePoints") return !(f as any).points?.length;
        return this.pickStillNeeded(f, x);
      }) as any;
      const why = missing ? (missing.kind === "holePoints" ? "Tap a flat face to place a hole first" : `Tap ${String(missing.what).replace(/ \(optional\)$/, "")} first`)
        : st?.error && this.kernel.busy === 0 ? st.error : null;
      if (why) {
        this.setBanner(why, missing ? "warn" : "err");
        this.el.hint.classList.remove("nudge"); void this.el.hint.offsetWidth; this.el.hint.classList.add("nudge");
        this.toast(missing ? `Nothing picked yet — ${why.charAt(0).toLowerCase()}${why.slice(1)} (✕ cancels)` : `${f.name || FEATURES[f.type].label} can't go in yet: ${why}`, "warn");
        return;
      }
    }
    if (this.draftIsNew) {
      const at = this.doc.rollback ?? this.doc.features.length;
      this.doc.features.splice(at, 0, f);
      if (this.doc.rollback != null) this.doc.rollback++;
    } else {
      const i = this.doc.features.findIndex((x) => x.id === f.id);
      if (i >= 0) this.doc.features[i] = f;
      this.renameSized(f);
    }
    this.draft = null; this.activePick = null;
    this.vp.handles?.clear(); this.vp.gizmo?.clear(); this.vp.setGuides([]);
    this.closeToolUI();
    this.viewAfterTool(foc);
    this.toolView = null;
    this.updateInsets();
    this.selection = [];
    this.mode = "model"; document.body.dataset.mode = "model"; this.updateSnapHold();
    this.vp.filter = "any"; this.vp.showPlanes(false);
    this.renderDock(); this.renderContext();
    this.lastConfirmed = f.id;
    this.commit(f.name);
    if (st?.error) this.toast(`${f.name}: ${st.error}`, "error");
  }
  /**
   * Where the view goes as a tool is confirmed. What you just made is most likely what you'll work on next, so it
   * stays in sight — never a Fit all that throws you out to the whole part:
   *  - moved the view yourself during the tool: it stays exactly where you put it;
   *  - the view from before the tool still shows the step's work, whole and at a workable size (a fillet on the part
   *    you were looking at): back to that view;
   *  - it doesn't (a new shape made off to one side, or grown past it): the view stays on the work as the tool left
   *    it, nudged only if part of it is out of sight.
   */
  private viewAfterTool(foc: Focus | null) {
    const pre = this.toolView;
    if (!pre || this.vp.navCount !== this.toolNav) return;
    if (!foc) { this.vp.restoreView(pre); this.showOnNextResult = true; return; }
    const on = this.vp.pointsOnScreen(foc.pts, pre, 24), onW = this.vp.pointsOnScreen(this.contextPts(foc.pts), pre, 24);
    if (on.inView && onW.frac >= 0.08) { this.vp.restoreView(pre); return; }
    const s = this.vp.leastShot(foc.pts, { marginPx: 24, fill: 0.6 });
    if (s) this.vp.goTo(s);
  }
  /** fit everything once the next model result lands (after a cancel put the old sizes back, or the timeline slider moved) */
  private fitOnNextResult = false;
  /** keep the model in view once the next result lands, moving only if it isn't (the timeline slider moved) */
  private showOnNextResult = false;
  /** the Home view, framing everything, once the next model result lands (after finishing a sketch) */
  private homeOnNextResult = false;
  /** while a tool's move arrows are out, Confirm and ✕ finish the move (not the tool): say so */
  private renderMoveTop(on: boolean) {
    const E = this.el;
    E.confirm.title = on ? "Keep this move (Enter)" : "Confirm (Enter)";
    E.toolCancel.title = on ? "Put it back (Esc)" : "Cancel (Esc)";
    const sp = E.confirm.querySelector("span"); if (sp) sp.textContent = on ? "Done" : "Confirm";
  }
  cancelFeature() {
    // …and Cancel puts it back where it was
    if (this.draft && this.vp.gizmo?.isOpen) { closeKeypad(false); this.vp.gizmo.finishMove(false); return; }
    // the view moved to show the tool's work: put it back as it was when the tool opened (unless you've moved it
    // yourself since — then it stays where you put it)
    if (this.toolView && this.vp.navCount === this.toolNav) this.vp.restoreView(this.toolView);
    this.toolView = null;
    closeKeypad(false);
    this.draft = null; this.activePick = null;
    this.vp.handles?.clear(); this.vp.gizmo?.clear();
    this.closeToolUI();
    this.exitMode(true);
  }
  draftPicks(): Pick[] {
    const f = this.draft as any; if (!f) return [];
    const out: Pick[] = [];
    const addEdge = (r: EdgeRef) => { const p = this.nearestEdgePick(r); if (p) out.push(p); };
    const addFace = (r: FaceRef) => { const p = this.nearestFacePick(r); if (p) out.push(p); };
    if (f.edges) f.edges.forEach(addEdge);
    if (f.faces) f.faces.forEach(addFace);
    if (f.face) addFace(f.face);
    for (const k of ["bodies", "targets", "tools"]) if (Array.isArray(f[k])) for (const b of f[k]) out.push({ kind: "body", body: b, point: [0, 0, 0] });
    if (typeof f.body === "string" && f.type === "split") out.push({ kind: "body", body: f.body, point: [0, 0, 0] });
    if (typeof f.target === "string" && f.target) out.push({ kind: "body", body: f.target, point: [0, 0, 0] });
    if (f.type === "construct") {
      for (const r of (f as ConstructFeature).refs) {
        if (!r) continue;
        if (r.kind === "face") addFace(r);
        else if (r.kind === "edge") addEdge(r);
        else if (r.kind === "vertex") out.push({ kind: "vertex", body: r.body, point: r.p });
        else if (r.kind === "construct") { const c = this.feature(r.id) as ConstructFeature | undefined; if (c) out.push({ kind: "construct", id: r.id, shape: CONSTRUCT_SHAPE[c.kind], point: [0, 0, 0] }); }
        else if (r.kind === "std") out.push({ kind: "stdPlane", name: r.name, point: [0, 0, 0] });
      }
      out.push({ kind: "construct", id: f.id, shape: CONSTRUCT_SHAPE[(f as ConstructFeature).kind], point: [0, 0, 0] });
    }
    return out;
  }
  /** find the displayed edge whose sampled points pass closest to a stored reference point */
  private nearestEdgePick(r: EdgeRef): Pick | null {
    const m = this.vp.getBodyMesh(r.body); if (!m) return null;
    let best = -1, bd = Infinity;
    for (let gi = 0; gi < m.edgeGroups.length / 2; gi++) {
      const s = m.edgeGroups[gi * 2], c = m.edgeGroups[gi * 2 + 1];
      for (let k = s; k + 1 < s + c; k += 2) {
        const d = segDist(r.p, [m.edges[k * 3], m.edges[k * 3 + 1], m.edges[k * 3 + 2]], [m.edges[k * 3 + 3], m.edges[k * 3 + 4], m.edges[k * 3 + 5]]);
        if (d < bd) { bd = d; best = gi; }
      }
    }
    return best >= 0 && bd < 2 ? { kind: "edge", body: r.body, index: m.edgeJoin?.[best] ?? best, point: r.p } : null;
  }
  private nearestFacePick(r: FaceRef): Pick | null {
    const m = this.vp.getBodyMesh(r.body); if (!m) return null;
    let best = -1, bd = Infinity;
    const v = m.vertices, t = m.triangles;
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i] * 3; const d = Math.hypot(v[a] - r.p[0], v[a + 1] - r.p[1], v[a + 2] - r.p[2]);
      const cx = (v[a] + v[t[i + 1] * 3] + v[t[i + 2] * 3]) / 3, cy = (v[a + 1] + v[t[i + 1] * 3 + 1] + v[t[i + 2] * 3 + 1]) / 3, cz = (v[a + 2] + v[t[i + 1] * 3 + 2] + v[t[i + 2] * 3 + 2]) / 3;
      const dc = Math.hypot(cx - r.p[0], cy - r.p[1], cz - r.p[2]);
      const dd = Math.min(d, dc);
      if (dd < bd) { bd = dd; best = i / 3; }
    }
    if (best < 0) return null;
    const fg = m.faceGroups;
    for (let gi = 0; gi < fg.length / 2; gi++) if (best >= fg[gi * 2] && best < fg[gi * 2] + fg[gi * 2 + 1]) return { kind: "face", body: r.body, index: gi, point: r.p, normal: r.n ?? [0, 0, 1], faceType: m.faceTypes[gi] };
    return null;
  }
  private async onFeaturePick(p: Pick | null, _e: PointerEvent) {
    const f = this.draft as any;
    const key = this.activePick;
    // pointing into a hole (no face there): on the face it's in, snapped to the hole's centre
    if (key && this.placingOnFace() && _e && (!p || (p.kind === "face" && p.faceType !== "PLANE" && f.type !== "text"))) p = this.voidPick(_e) ?? p;
    if (!key || !p) return;
    const def = FEATURES[f.type];
    const fld = def.fields(f, this).find((x: any) => x.key === key) as Field | undefined;
    if (key === "points") {
      if (p.kind !== "face") return;
      const pl = this.planeFromPick(p);
      if (!pl) { this.toast("Holes go on flat faces", "warn"); return; }
      const u = this.doc.units;
      const cv = (x: number) => trimNum(u === "in" ? x / 25.4 : x, u === "in" ? 4 : 2);
      if (!f.plane || Math.abs(dot3(pl.normal, f.plane.normal) - 1) > 1e-6 || Math.abs(dot3(sub3(pl.origin, f.plane.origin), pl.normal)) > 1e-4) {
        f.plane = pl; f.points = [];
      }
      const at = this.faceSnap(f.plane, p.point, _e);
      f.points.push([cv(at.at[0]), cv(at.at[1])]);
      if (at.name) this.flashFaceSnap(f.plane, at.at, at.name);
      this.draftChanged(true);
      return;
    }
    if (!fld || fld.kind !== "pick") return;
    if (f.type === "construct") {
      if (p.kind === "construct" && p.id === f.id) return; // (itself)
      const r = geoFromPick(this, p, fld.filter);
      if (!r) { this.toast(`Tap ${fld.what.replace(/ \(optional\)$/, "")}`, "warn"); return; }
      this.setGeoInput(fld.key, r);
      return;
    }
    if (fld.multi && !Array.isArray(getPath(f, fld.key))) setPath(f, fld.key, []); // (a list older parts don't have)
    if (fld.key === "profile") {
      if (p.kind !== "profile") return;
      const prof = f.profile;
      if (prof.sketch !== p.sketch) { prof.sketch = p.sketch; prof.seeds = []; }
      if (prof.seeds === "all") prof.seeds = defaultSeeds(this.feature(p.sketch) as SketchFeature);
      const sk = this.feature(p.sketch) as SketchFeature;
      const regions = findRegions(sk);
      const reg = regions.filter((r) => pointInRegion(p.seed, r)).sort((a, b) => a.area - b.area)[0];
      const i = prof.seeds.findIndex((s: V2) => reg && pointInRegion(s, reg));
      if (i >= 0) prof.seeds.splice(i, 1); else prof.seeds.push(p.seed);
      this.renderSketchDisplays();
      this.draftChanged(true);
      return;
    }
    const cur = getPath(f, fld.key);
    if (fld.filter === "edge" && p.kind === "edge") {
      const ref: EdgeRef = { body: p.body, p: this.edgeMid(p) };
      const i = (cur as EdgeRef[]).findIndex((r) => r.body === ref.body && Math.hypot(r.p[0] - ref.p[0], r.p[1] - ref.p[1], r.p[2] - ref.p[2]) < 1e-3);
      if (i >= 0) cur.splice(i, 1); else cur.push(ref);
    } else if ((fld.filter === "face" || fld.filter === "cylFace" || fld.filter === "planarFace") && p.kind === "face") {
      const ref: FaceRef = { body: p.body, p: p.point, n: p.normal };
      if (fld.multi) {
        const exist = (cur as FaceRef[]).findIndex((r) => { const q = this.nearestFacePick(r); return q && q.kind === "face" && q.body === p.body && q.index === p.index; });
        if (exist >= 0) cur.splice(exist, 1); else cur.push(ref);
        if (f.type === "shell") f.body = p.body;
      } else setPath(f, fld.key, ref);
      await def.onPick?.(f, this, fld.key, p);
    } else if (fld.filter === "body" && "body" in p) {
      const id = (p as any).body as string;
      // a body already picked for another of the tool's single picks (Combine's target) isn't also one of its tools
      const other = this.pickFields().find((x: any) => x.key !== fld.key && x.kind === "pick" && x.filter === "body" && !x.multi && getPath(f, x.key) === id);
      if (fld.multi && other) { this.toast(`That's already the ${String((other as any).label).toLowerCase()}`, "info"); return; }
      this.togglePickValue(f, fld, id);
      // one body picked: on to the next pick that's still empty (Combine: the target, then the tools)
      if (!fld.multi && getPath(f, fld.key)) {
        const next = this.pickFields().find((x: any) => x.key !== fld.key && x.kind === "pick" && this.pickStillNeeded(f, x));
        if (next) { this.setActivePick(next.key, false); this.renderTool(); }
      }
      return;
    } else if (fld.filter === "surface" && p.kind === "face" && p.faceType === "CYLINDRE" && f.type === "text") {
      // round face: the text wraps round it, centred where it was tapped
      const fi = await this.kernel.faceInfo(p.body, p.index);
      if (this.draft !== f) return;
      if (!fi?.axis || !fi.origin || !fi.radius) { this.toast("Couldn't read that round face — try a flat face", "warn"); return; }
      const ax = fi.axis, rel = sub3(p.point, fi.origin), along = dot3(rel, ax);
      const ref = sub3(rel, [ax[0] * along, ax[1] * along, ax[2] * along]);
      const u = this.doc.units; const cv = (x: number) => trimNum(u === "in" ? x / 25.4 : x, 2);
      f.wrap = { origin: fi.origin, axis: ax, radius: fi.radius, ref: ref.map((v) => +v.toFixed(6)) as Vec3, inside: !!fi.internal };
      f.offset = ["0", cv(this.snapOnFace(along))];
      if (f.op === "new" && this.bodyIds().length) f.op = "cut";
    } else if (fld.filter === "plane" || fld.filter === "surface") {
      const pl = this.planeFromPick(p);
      if (!pl && fld.filter === "surface") { this.toast("Pick a flat or round face, or an origin plane", "warn"); return; }
      if (f.type === "text") f.wrap = null;
      if (!pl) { this.toast("Pick a flat face or an origin plane", "warn"); return; }
      setPath(f, fld.key, pl);
      if (f.type === "primitive" || f.type === "text" || f.type === "gear" || f.type === "hinge" || f.type === "snapfit") {
        // place where tapped: on a hole's or arc's centre, a corner, an edge's middle or the face's centre near it — else the grid
        const u = this.doc.units; const cv = (x: number) => trimNum(u === "in" ? x / 25.4 : x, 2);
        if (p.kind === "face") {
          const at = this.faceSnap(pl, p.point, _e);
          f.offset[0] = cv(at.at[0]); f.offset[1] = cv(at.at[1]);
          if (at.name) this.flashFaceSnap(pl, at.at, at.name);
          if (f.op === "new" && this.bodyIds().length) f.op = f.type === "text" ? "cut" : "join";
        }
      }
    } else return;
    this.draftChanged(true);
  }
  /** fill one of a construction tool's inputs, then move on to the next one still empty */
  setGeoInput(key: string, r: GeoRef) {
    const f = this.draft as ConstructFeature | null; if (!f || f.type !== "construct") return;
    setPath(f, key, r);
    const fields = FEATURES.construct.fields(f, this).filter((x) => x.kind === "pick") as Extract<Field, { kind: "pick" }>[];
    const next = fields.find((x) => !getPath(f, x.key) && !/ \(optional\)$/.test(x.what));
    if (next) this.setActivePick(next.key, false);
    this.draftChanged(true);
  }
  togglePickValue(f: any, fld: Extract<Field, { kind: "pick" }>, id: string) {
    const cur = getPath(f, fld.key);
    if (fld.multi) { const arr = Array.isArray(cur) ? (cur as string[]) : (setPath(f, fld.key, []), getPath(f, fld.key) as string[]); const i = arr.indexOf(id); if (i >= 0) arr.splice(i, 1); else arr.push(id); }
    else setPath(f, fld.key, cur === id ? "" : id);
    this.draftChanged(true);
  }
  private sheetTimer = 0;
  // ---------------------------------------------------------------- the tool being used
  // Everything about the open tool lives in four places: its name in the top bar (hold it for help), a banner just
  // under the top bar saying what to do next (or what's wrong), what it has picked under the Selections button, and
  // the numbers on the model itself — arrows and the position control, each with its value to tap and type. Anything
  // that isn't on the model is in Parameters (top bar).
  private paramsOpen = false;
  /** Parameters was opened by the tool, not by you: it may close itself (nothing to set, or a tap on the model on a phone) */
  private paramsAuto = false;
  /** the tap that put Parameters away doesn't also pick something */
  private swallowTap = false;
  private lastModelKeys = "";
  private selOpen = false;
  /** the import open in the main view (Confirm, ✕ and the keys go to it) */
  private importView: ImportView | null = null;
  private renderSheet() { this.renderTool(); }
  private renderTool() {
    const f = this.draft; if (!f) return;
    const def = FEATURES[f.type];
    const t = this.el.toolTitle; clear(t);
    const prim = f.type === "primitive" ? PRIMITIVES.find((p) => p.shape === (f as any).shape) : f.type === "construct" ? constructTool(f.kind) : f.type === "text" && f.stamp ? { label: "Version stamp", icon: "stamp" } : f.type === "library" ? LIBRARY_KINDS.find((k) => k.kind === f.item) : null;
    t.append(h("span", { class: "tt-icon" }, icon(prim?.icon ?? def.icon, 20)), h("span", { class: "tt-name" }, prim?.label ?? def.label));
    if (!this.draftIsNew) t.append(h("span", { class: "tt-sub" }, f.name));
    t.title = `${prim?.label ?? def.label} — hold for help`;
    this.el.confirm.querySelector("span")!.textContent = this.vp.gizmo?.isOpen ? "Done" : "Confirm";
    this.renderParams();
    this.renderSelections();
    this.renderBanner();
    this.shownShape = this.sheetShape();
    requestAnimationFrame(() => this.fitToolTitle());
  }
  private closeToolUI() {
    this.paramsOpen = false; this.selOpen = false;
    this.el.params.classList.remove("open"); this.el.selPop.classList.remove("open");
    this.el.toolHelp.classList.remove("on");
    this.el.paramsBtn.setAttribute("aria-expanded", "false"); this.el.selBtn.setAttribute("aria-expanded", "false");
    this.setBanner(null);
  }
  /** the fields shown on the model itself (arrows, the position control) — left out of Parameters */
  private onModelKeys(): Set<string> {
    const s = this.vp.handles?.keys() ?? new Set<string>();
    for (const k of this.vp.gizmo?.keys() ?? []) s.add(k);
    return s;
  }
  toggleParams(force?: boolean) {
    queueMicrotask(() => this.placeHist());
    this.paramsOpen = force ?? !this.paramsOpen;
    this.paramsAuto = false;
    if (this.paramsOpen) this.selOpen = false;
    this.renderParams(); this.renderSelections();
    requestAnimationFrame(() => this.updateInsets());
  }
  private renderParams() {
    const P = this.el.params, f = this.draft;
    const open = this.paramsOpen && !!f;
    P.classList.toggle("open", open);
    this.el.paramsBtn.classList.toggle("on", open);
    this.el.paramsBtn.setAttribute("aria-expanded", String(open));
    if (!f) { clear(P); P.classList.remove("tall"); return; }
    const def = FEATURES[f.type];
    const scroll = P.querySelector(".params-body")?.scrollTop ?? 0;
    clear(P);
    const onModel = this.onModelKeys();
    const body = h("div", { class: "params-body" });
    // every value is here, the ones with a tag on the model too (they stay put, rather than coming and going as the
    // arrows do) — picks are made on the model and listed under Selections
    renderFields(this, f, def, body, (fld) => fld.kind === "pick" || fld.kind === "holePoints");
    const name = h("input", { class: "input", value: f.name, "aria-label": "Name", autocomplete: "off", onchange: (e: Event) => { f.name = (e.target as HTMLInputElement).value.trim() || f.name; this.renderTool(); } });
    void onModel;
    // the name goes last in the list (not pinned below it, where it ate the room the values need)
    if (body.childElementCount) body.append(h("label", { class: "field" }, h("div", { class: "field-label" }, "Name"), name));
    const grip = h("div", { class: "params-grip", title: "Drag up for more room, down to put it away" }, h("span"));
    const head = h("header", { class: "panel-head" }, icon("tune", 20), h("h2", null, "Parameters"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.closeParams() }, icon("close", 20)));
    P.append(grip, head, body);
    // on a phone the handle works: drag (or tap) it up for a taller sheet, drag it down to put it away
    for (const el of [grip, head]) {
      el.addEventListener("pointerdown", (e) => {
        if ((e.target as HTMLElement).closest("button") || window.matchMedia("(min-width: 820px)").matches) return;
        const y0 = e.clientY, id = e.pointerId;
        const up = (ev: PointerEvent) => {
          if (ev.pointerId !== id) return;
          window.removeEventListener("pointerup", up, true);
          const dy = ev.clientY - y0;
          if (dy > 40) this.tuckParams();
          else if (dy < -30) { P.classList.add("tall"); requestAnimationFrame(() => this.updateInsets()); }
          else if (Math.abs(dy) < 8 && el === grip) { P.classList.toggle("tall"); requestAnimationFrame(() => this.updateInsets()); }
        };
        window.addEventListener("pointerup", up, true);
      });
    }
    if (!body.childElementCount) {
      // opened with the tool but there's nothing to set beyond the picks: no need for it
      if (this.paramsAuto) { this.paramsOpen = false; this.paramsAuto = false; this.renderParams(); requestAnimationFrame(() => this.updateInsets()); return; }
      body.append(h("p", { class: "note" }, "Nothing to set for this tool beyond what you pick on the model."), h("label", { class: "field" }, h("div", { class: "field-label" }, "Name"), name));
    }
    // more below than fits: the bottom fades, so it's clear there's more to scroll to
    const cue = () => body.classList.toggle("more", body.scrollHeight - body.scrollTop - body.clientHeight > 6);
    body.addEventListener("scroll", cue, { passive: true });
    requestAnimationFrame(cue);
    body.scrollTop = scroll;
  }
  /**
   * On a phone, Parameters covers the lower half of the view: a tap on the model puts it away — shrinking into the
   * Parameters button in the top bar, which then pulses, so it's clear where it went and what brings it back.
   * Once something's picked that tap only puts it away (it doesn't also pick an edge you didn't mean to); while the
   * tool still waits for its first pick, the tap is that pick too — it can't be anything else. A drag still turns
   * the view.
   */
  private watchParamsTap() {
    let down: { x: number; y: number; t: number; id: number } | null = null;
    const phone = () => !window.matchMedia("(min-width: 820px)").matches;
    const onModel = (e: PointerEvent) => e.target instanceof HTMLCanvasElement && this.el.viewport.contains(e.target) && !e.target.classList.contains("viewcube");
    this.el.viewport.addEventListener("pointerdown", (e) => { down = this.mode === "feature" && this.paramsOpen && phone() && onModel(e) ? { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId } : null; }, true);
    this.el.viewport.addEventListener("pointerup", (e) => {
      const d = down; down = null;
      if (!d || d.id !== e.pointerId || !this.paramsOpen || this.mode !== "feature") return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10 || performance.now() - d.t > 600) return; // a drag: orbiting, not dismissing
      const fld = this.activePick ? this.pickFields().find((x: any) => x.key === this.activePick) : null;
      const first = !!fld && this.pickCount(fld) === 0;
      if (!first) { this.swallowTap = true; setTimeout(() => { this.swallowTap = false; }, 0); }
      // (picking: the keypad stays shut — you're likely to tap more things)
      this.tuckParams(!first);
    }, true);
  }
  /** you closed Parameters (✕, or the sliders button): on a phone, straight on to typing the tool's first size */
  closeParams() {
    this.toggleParams(false);
    this.focusFirstTag();
  }
  /**
   * On a phone, once Parameters is out of the way: the keypad opens on the first size tag the tool shows on the model
   * (as if you'd tapped it), so you can type the size straight away — Next steps on through the rest. Nothing
   * happens when the tool has no tags yet (nothing picked) or the keypad is already open.
   */
  private focusFirstTag() {
    if (window.matchMedia("(min-width: 820px)").matches) return;
    const f = this.draft;
    setTimeout(() => {
      if (!f || this.draft !== f || this.mode !== "feature" || this.paramsOpen || keypadOpen()) return;
      const ks = [...new Set([...(this.vp.handles?.order() ?? []), ...(this.vp.gizmo?.shownKeys() ?? [])])];
      const k = ks[0]; if (!k) return;
      if (!(this.vp.gizmo?.shownKeys().includes(k) && this.vp.gizmo.editKey(k))) this.vp.handles?.editKey(k);
    }, 80);
  }
  private tuckParams(focus = true) {
    const P = this.el.params, btn = this.el.paramsBtn;
    if (!P.classList.contains("open") || P.dataset.tucking) return;
    const pr = P.getBoundingClientRect(), br = btn.getBoundingClientRect(), z = uiZoom() || 1;
    const done = () => {
      delete P.dataset.tucking;
      this.toggleParams(false);
      btn.classList.remove("beckon"); void btn.offsetWidth; btn.classList.add("beckon");
      if (focus) this.focusFirstTag();
      setTimeout(() => btn.classList.remove("beckon"), 1700);
      try { if (!localStorage.getItem("dadcad.paramsTucked")) { localStorage.setItem("dadcad.paramsTucked", "1"); this.toast("Parameters tucked away — tap the sliders button at the top to bring it back"); } } catch { /* */ }
    };
    if (!pr.width || !br.width || matchMedia("(prefers-reduced-motion: reduce)").matches || !P.animate) { done(); return; }
    P.dataset.tucking = "1";
    const dx = (br.left + br.width / 2 - (pr.left + pr.width / 2)) / z, dy = (br.top + br.height / 2 - (pr.top + pr.height / 2)) / z;
    const sx = Math.max(0.04, br.width / pr.width), sy = Math.max(0.04, br.height / pr.height);
    const a = P.animate([
      { transform: "none", opacity: 1, borderRadius: "18px 18px 0 0" },
      { transform: `translate(${dx * 0.6}px, ${dy * 0.6}px) scale(${0.35 + sx * 0.65}, ${0.3 + sy * 0.7})`, opacity: 0.85, borderRadius: "40px", offset: 0.6 },
      { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0, borderRadius: "999px" },
    ], { duration: 380, easing: "cubic-bezier(.45,0,.2,1)" });
    a.onfinish = done; a.oncancel = done;
  }
  toggleSelections(force?: boolean) {
    this.selOpen = force ?? !this.selOpen;
    if (this.selOpen) this.paramsOpen = false;
    this.renderSelections(); this.renderParams();
    requestAnimationFrame(() => this.updateInsets());
  }
  /** the pick fields of the open tool, and what's in each */
  private pickFields(): any[] {
    const f = this.draft as any; if (!f) return [];
    return FEATURES[f.type].fields(f, this).filter((x: any) => (x.kind === "pick" || x.kind === "holePoints") && (!x.show || x.show(f)));
  }
  /**
   * A pick the step can't go in without: not optional, empty, and none of the picks that do for it (`anyOf`: a
   * fillet's edges, faces or whole bodies) filled either — a body picked from its menu's "Round all edges" was
   * refused with "Tap edges first", as the empty edges list counted as missing.
   */
  private pickStillNeeded(f: any, x: any): boolean {
    if (x.kind !== "pick" || / \(optional\)$/.test(x.what)) return false;
    const empty = (key: string) => {
      const v = getPath(f, key);
      return v == null || v === "" || (Array.isArray(v) && !v.length) || (key === "profile" && v.seeds !== "all" && !v.seeds.length);
    };
    return empty(x.key) && !(x.anyOf ?? []).some((k: string) => !empty(k));
  }
  private pickCount(fld: any): number {
    const v = getPath(this.draft, fld.key);
    if (fld.kind === "holePoints") return v.length;
    if (fld.key === "profile") return v.seeds === "all" ? (defaultSeeds(this.feature(v.sketch) as SketchFeature)?.length ?? 0) : v.seeds.length;
    return Array.isArray(v) ? v.length : v ? 1 : 0;
  }
  private renderSelections() {
    const f = this.draft as any, B = this.el.selBtn, P = this.el.selPop;
    const picks = f ? this.pickFields() : [];
    B.classList.toggle("on-tool", picks.length > 0);
    const total = picks.reduce((n, x) => n + this.pickCount(x), 0);
    B.querySelector(".badge")!.textContent = total ? String(total) : "";
    const open = this.selOpen && picks.length > 0;
    P.classList.toggle("open", open); B.classList.toggle("on", open); B.setAttribute("aria-expanded", String(open));
    if (!open) return;
    clear(P);
    P.append(h("header", { class: "panel-head" }, icon("picks", 20), h("h2", null, "Selections"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.toggleSelections(false) }, icon("close", 20))));
    const changed = () => { this.draftChanged(true); };
    for (const fld of picks) {
      const v = getPath(f, fld.key), active = this.activePick === fld.key;
      const items: HTMLElement[] = [];
      const item = (label: string | Node, remove?: () => void, extra?: Node | null) => h("div", { class: "sel-item" }, h("span", null, label), extra ?? null,
        remove ? h("button", { class: "icon-btn sm", "aria-label": "Remove", onclick: (e: Event) => { e.stopPropagation(); remove(); } }, icon("close", 16)) : null);
      let summary = "";
      if (fld.kind === "holePoints") {
        summary = f.plane ? `${v.length} hole${v.length === 1 ? "" : "s"}` : "None yet";
        v.forEach((pt: string[], i: number) => items.push(item(`Hole ${i + 1}  ·  ${pt[0]}, ${pt[1]}`, () => { v.splice(i, 1); changed(); })));
      } else if (fld.key === "profile") {
        const sk = this.feature(v.sketch) as SketchFeature | undefined;
        const n = this.pickCount(fld);
        summary = `${n} shape${n === 1 ? "" : "s"}${sk ? ` in ${sk.name}` : ""}`;
        if (v.seeds !== "all") items.push(h("button", { class: "chip", onclick: () => { v.seeds = "all"; changed(); } }, "Use every shape in the sketch"));
      } else if (fld.filter === "body") {
        const ids = Array.isArray(v) ? v : v ? [v] : [];
        summary = ids.length ? ids.map((id: string) => this.bodyName(id)).join(", ") : (fld.what.includes("optional") ? "None (optional)" : "None yet");
        items.push(h("div", { class: "chips" }, ...this.bodyIds().map((id) => h("button", { class: "chip" + (ids.includes(id) ? " on" : ""), onclick: () => this.togglePickValue(f, fld, id) },
          h("i", { class: "swatch", style: { background: this.bodyColor(id) } }), this.bodyName(id)))));
      } else if (f.type === "construct") {
        summary = describeGeo(this, v);
        const choices = geoChoices(this, f, fld.filter);
        if (choices.length) items.push(h("div", { class: "chips" }, ...choices.map((c) => h("button", { class: "chip" + (sameGeo(v, c.ref) ? " on" : ""), onclick: () => this.setGeoInput(fld.key, c.ref) }, c.label))));
        if (v && / \(optional\)$/.test(fld.what)) items.push(h("button", { class: "chip", onclick: () => { setPath(f, fld.key, null); changed(); } }, icon("close", 16), "Clear"));
      } else if (fld.filter === "plane" || fld.filter === "surface") {
        summary = f.wrap ? `A round face (⌀${fmt(f.wrap.radius * 2, this.doc.units)})` : v ? (v.label === "face" ? "A face of the part" : v.label ?? "A plane") : "None yet";
      } else if (Array.isArray(v)) {
        const what = fld.filter === "edge" ? "Edge" : "Face";
        summary = v.length ? `${v.length} ${what.toLowerCase()}${v.length === 1 ? "" : "s"}` : "None yet";
        v.forEach((_r: any, i: number) => items.push(item(`${what} ${i + 1}`, () => { v.splice(i, 1); changed(); })));
      } else summary = v ? "1 picked" : "None yet";
      const clearable = (Array.isArray(v) && v.length && fld.filter !== "body") || (fld.kind === "holePoints" && v.length);
      P.append(h("section", { class: "sel-field" + (active ? " active" : "") },
        h("button", { class: "sel-head", onclick: () => { this.setActivePick(fld.key); this.renderSelections(); this.renderBanner(); } },
          h("span", { class: "sel-label" }, fld.kind === "holePoints" ? "Hole positions" : fld.label),
          h("span", { class: "sel-sum" }, summary),
          active ? h("span", { class: "sel-now" }, "Tap to pick") : null),
        items.length ? h("div", { class: "sel-items" }, ...items) : null,
        clearable ? h("button", { class: "chip sel-clear", onclick: () => { if (fld.kind === "holePoints") v.length = 0; else setPath(f, fld.key, []); changed(); } }, icon("close", 16), "Clear all") : null));
    }
  }
  /** what to do next (or what's wrong), just under the top bar */
  private renderBanner() {
    const f = this.draft as any; if (this.mode !== "feature" || !f) return;
    const st = this.status.get(f.id);
    const picks = this.pickFields();
    // a new tool still waiting for its first picks isn't wrong yet: say what to tap instead
    const waiting = this.draftIsNew && !!st?.error && picks.some((x) => x.kind === "pick" && this.pickStillNeeded(f, x));
    if (st?.error && !waiting) {
      const f = this.draft;
      this.setBanner(st.error, "err", f && this.hasBrokenRefs(f) ? [{ label: "Restore", run: () => this.restoreDraftRefs() }] : undefined);
      return;
    }
    if (st?.warning) { this.setBanner(st.warning, "warn"); return; }
    if (this.vp.gizmo?.isOpen) { this.setBanner("Moving: drag the arrows (tap the middle to turn it) · Done keeps it, ✕ puts it back", "info"); return; }
    const fld = picks.find((x) => x.key === this.activePick);
    if (fld) {
      const n = this.pickCount(fld);
      const optional = fld.kind === "pick" && / \(optional\)$/.test(fld.what);
      const what = fld.kind === "holePoints" ? "a flat face to place a hole" : fld.what.replace(/ \(optional\)$/, "");
      if (f.type === "construct" && fld.kind === "pick") {
        // what isn't on the model to tap (origin axes, the origin, construction geometry) as quick choices
        const choices = geoChoices(this, f, fld.filter).filter((c) => !(fld.filter === "plane" || fld.filter === "surface") || c.ref.kind !== "std");
        const cur = getPath(f, fld.key);
        this.setBanner(cur ? `${fld.label}: ${describeGeo(this, cur)} · tap the model to change it, or Confirm` : `Tap ${what}${optional ? ", or Confirm" : ""}${choices.length ? ", or pick:" : ""}`, "info",
          choices.slice(0, 6).map((c) => ({ label: (sameGeo(cur, c.ref) ? "✓ " : "") + c.label, run: () => this.setGeoInput(fld.key, c.ref) })));
        return;
      }
      const text = fld.kind === "holePoints" ? (n ? `${n} hole${n === 1 ? "" : "s"} · tap the face again for more, then Confirm` : "Tap a flat face to place a hole")
        : fld.key === "profile" ? "Tap shapes in the sketch to leave them out or put them back"
        : fld.multi ? (n ? `${n} picked · tap more, or Confirm` : optional ? (fld.kind === "pick" && fld.filter === "body" && !this.bodyIds().length ? def1(FEATURES[f.type].help) : `Tap ${what} if you want to limit it to them, or Confirm`) : `Tap ${what}`)
        : n ? `${fld.label}: picked · tap another to change it, or Confirm` : `Tap ${what}`;
      this.setBanner(text, "info");
      return;
    }
    this.setBanner(def1(f.type === "construct" ? constructTool(f.kind).help : FEATURES[f.type].help), "info");
  }
  /** the banner under the top bar: instructions (and a Cancel where there's something to cancel), warnings, errors */
  private setBanner(text: string | null, kind: "info" | "warn" | "err" = "info", actions?: { label: string; run: () => void }[]) {
    const el = this.el.hint; clear(el);
    el.className = "hint banner " + kind + (text ? " on" : "");
    if (text) {
      if (kind !== "info") el.append(icon("warning", 18));
      el.append(h("span", { class: "banner-text" }, text));
      for (const a of actions ?? []) el.append(h("button", { class: "chip", onclick: a.run }, a.label));
    }
    requestAnimationFrame(() => { document.body.style.setProperty("--banner-h", text ? `${el.offsetHeight}px` : "0px"); this.updateInsets(); });
  }
  /** hold the tool's name for its help */
  private wireToolTitle() {
    const t = this.el.toolTitle, help = this.el.toolHelp;
    let timer = 0;
    const show = () => {
      let text: string;
      if (this.mode === "sketch") { const id = this.sketcher?.toolId ?? "select"; text = SKETCH_HELP[id] ?? toolInfo(id)?.hint ?? SKETCH_HELP.select; }
      else if (this.mode === "import") { if (!this.importView) return; text = this.importView.help; }
      else { const f = this.draft; if (!f) return; text = f.type === "construct" ? constructTool(f.kind).help : FEATURES[f.type].help; }
      clear(help);
      help.append(h("strong", null, t.querySelector(".tt-name")?.textContent ?? ""), h("p", null, text));
      const r = t.getBoundingClientRect();
      help.style.left = zpx(Math.max(8, Math.min(window.innerWidth - 328 * uiZoom(), r.left)));
      help.style.top = zpx(r.bottom + 6);
      help.classList.add("on");
    };
    const hide = () => help.classList.remove("on");
    t.addEventListener("pointerdown", () => { clearTimeout(timer); timer = window.setTimeout(show, 420); });
    for (const ev of ["pointerup", "pointerleave", "pointercancel"]) t.addEventListener(ev, () => clearTimeout(timer));
    t.addEventListener("contextmenu", (e) => e.preventDefault());
    // a click (no hold) on desktop shows it too; a second click puts it away
    t.addEventListener("click", () => { if (help.classList.contains("on")) hide(); else if (window.matchMedia("(hover: hover)").matches) show(); });
    document.addEventListener("pointerdown", (e) => { if (!t.contains(e.target as Node) && !help.contains(e.target as Node)) hide(); }, true);
  }

  // ---------------------------------------------------------------- sketch displays & profile picking
  private renderSketchDisplays() {
    for (const o of this.sketchDisplays) { this.vp.sketchGroup.remove(o); disposeObject(o); }
    this.sketchDisplays = [];
    const feats = this.mode === "feature" && this.draft ? this.docForEval().features.slice(0, (this.docForEval().rollback ?? 1e9)) : this.activeFeatures();
    const consumed = new Set(feats.flatMap((f) => sketchesUsedBy(f)));
    const profilePicking = this.mode === "feature" && this.activePick === "profile";
    const draftSketch = (this.draft as any)?.profile?.sketch;
    const seeds = (this.draft as any)?.profile?.seeds;
    for (const f of feats) {
      if (f.type !== "sketch" || f.suppressed) continue;
      if (this.mode === "sketch" && this.editingSketch?.id === f.id) continue;
      const vis = !f.removed && (f.visible ?? !consumed.has(f.id));
      const isDraft = f.id === draftSketch || (this.mode === "feature" && !!this.draft && sketchesUsedBy(this.draft).includes(f.id));
      if (!vis && !(this.mode === "feature" && isDraft)) continue;
      if (this.mode === "feature" && ["extrude", "revolve", "sweep", "loft"].includes(this.draft?.type ?? "") && !isDraft && !profilePicking) continue;
      const g = buildSketchDisplay(f, { showFills: profilePicking || isDraft || this.mode === "model", highlightSeeds: isDraft && Array.isArray(seeds) ? seeds : undefined, resolution: [this.vp.el.clientWidth, this.vp.el.clientHeight], dark: document.documentElement.dataset.theme === "dark" });
      this.vp.sketchGroup.add(g); this.sketchDisplays.push(g);
    }
    this.paintRegions();
    this.vp.requestRender();
  }
  /** the region a profile pick lands in, among what's on screen */
  private regionMesh(p: { sketch: string; seed: V2 }): THREE.Mesh | null {
    let best: THREE.Mesh | null = null, area = Infinity;
    for (const g of this.sketchDisplays) {
      if (g.userData.sketch !== p.sketch) continue;
      for (const o of g.children) {
        const r = o.userData.region;
        if (r && r.area < area && pointInRegion(p.seed, r)) { best = o as THREE.Mesh; area = r.area; }
      }
    }
    return best;
  }
  private hoveredSketch: string | null = null;
  private hoverSketch(id: string | null) {
    if (id === this.hoveredSketch) return;
    this.hoveredSketch = id;
    this.paintRegions();
  }
  private hoveredRegion: THREE.Mesh | null = null;
  private hoverRegion(p: Extract<Pick, { kind: "profile" }> | null) {
    const m = p ? this.regionMesh(p) : null;
    if (m === this.hoveredRegion) return;
    this.hoveredRegion = m;
    this.vp.el.style.cursor = m ? "pointer" : "";
    this.paintRegions();
  }
  /**
   * Sketch regions in the model: a light fill at rest, a light highlight under the pointer and a stronger
   * one when selected. (While a feature is picking profiles, buildSketchDisplay's own colours stand.)
   */
  private paintRegions() {
    if (this.mode !== "model") { if (this.hoveredRegion || this.hoveredSketch) { this.hoveredRegion = null; this.hoveredSketch = null; this.vp.el.style.cursor = ""; } return; }
    // a whole sketch picked (or under the pointer): its lines light up
    const selSk = new Set(this.selection.filter((p) => p.kind === "sketch").map((p) => (p as any).sketch as string));
    for (const g of this.sketchDisplays) {
      const on = selSk.has(g.userData.sketch), hv = this.hoveredSketch === g.userData.sketch;
      for (const o of g.children) {
        if (!o.userData.lines) continue;
        const m = (o as any).material as { color: THREE.Color; linewidth: number; opacity: number };
        m.color.set(on || hv ? 0xe0a020 : o.userData.color);
        m.linewidth = on ? o.userData.width + 2.2 : hv ? o.userData.width + 1.2 : o.userData.width;
      }
    }
    if (!this.hoveredRegion) this.vp.el.style.cursor = this.hoveredSketch ? "pointer" : "";
    const sel = new Set(this.selection.filter((p) => p.kind === "profile").map((p) => this.regionMesh(p as any)).filter(Boolean));
    if (this.hoveredRegion && !this.sketchDisplays.some((g) => g.children.includes(this.hoveredRegion!))) this.hoveredRegion = null;
    const dark = document.documentElement.dataset.theme === "dark";
    for (const g of this.sketchDisplays) for (const o of g.children) {
      if (!o.userData.region) continue;
      const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial;
      const s = sel.has(o as THREE.Mesh), hv = o === this.hoveredRegion;
      m.color.set(s || hv ? 0xf2b33d : dark ? 0x7fb8d8 : 0x3d7fa6);
      m.opacity = s ? (hv ? 0.62 : 0.5) : hv ? 0.26 : dark ? 0.1 : 0.12;
      m.needsUpdate = true;
    }
    this.vp.requestRender();
  }
  /** a line or curve of a sketch on screen, near where the ray lands on its plane: the sketch as a whole */
  private pickSketchLine(ray: THREE.Ray): Pick | null {
    let best: { d: number; sketch: string; point: THREE.Vector3 } | null = null;
    for (const g of this.sketchDisplays) {
      const sk = this.feature(g.userData.sketch) as SketchFeature | undefined;
      if (!sk || sk.type !== "sketch") continue;
      const n = new THREE.Vector3(...sk.plane.normal);
      const facing = Math.abs(ray.direction.dot(n));
      if (facing < 0.06) continue; // seen edge-on
      const hit = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...sk.plane.origin)), new THREE.Vector3());
      if (!hit || !this.vp.isVisible(hit)) continue;
      // ~12 px on screen, at that distance, a little more when the plane is seen at a slant
      const px = this.vp.pixelSize() * (this.vp.camera.position.distanceTo(hit) / Math.max(1e-6, this.vp.distance));
      const tol = (12 * px) / Math.max(0.35, facing);
      const [lx, ly] = toLocal(sk.plane, hit.toArray() as Vec3);
      for (const e of sk.entities) {
        if (isSystem(e.id) || e.kind === "point") continue;
        const s = segsOf(sk, e);
        for (let i = 0; i + 5 < s.length; i += 6) {
          const ax = s[i], ay = s[i + 1], bx = s[i + 3], by = s[i + 4];
          const vx = bx - ax, vy = by - ay, t = Math.max(0, Math.min(1, ((lx - ax) * vx + (ly - ay) * vy) / (vx * vx + vy * vy || 1e-12)));
          const d = Math.hypot(lx - ax - vx * t, ly - ay - vy * t);
          if (d < tol && (!best || d / tol < best.d)) best = { d: d / tol, sketch: sk.id, point: hit.clone() };
        }
      }
    }
    return best ? { kind: "sketch", sketch: best.sketch, point: best.point.toArray() as Vec3 } : null;
  }
  private pickProfile(ray: THREE.Ray): Pick | null {
    const rc = new THREE.Raycaster(); rc.ray.copy(ray);
    const meshes: THREE.Object3D[] = [];
    for (const g of this.sketchDisplays) { g.updateMatrixWorld(true); g.traverse((o) => { if ((o as any).isMesh && o.userData.region) meshes.push(o); }); }
    const hit = rc.intersectObjects(meshes, false).find((hh) => this.vp.isVisible(hh.point));
    if (!hit) return this.mode === "model" ? this.pickSketchLine(ray) : null;
    const sk = this.feature(hit.object.userData.sketch) as SketchFeature;
    const loc = toLocal(sk.plane, hit.point.toArray() as Vec3);
    // in the model, a pick names its region (by the region's own inside point), so picks of one region match
    const seed: V2 = this.mode === "model" ? hit.object.userData.region.seed : [loc[0], loc[1]];
    return { kind: "profile", sketch: sk.id, seed: [+seed[0].toFixed(4), +seed[1].toFixed(4)], point: hit.point.toArray() as Vec3 };
  }

  // ---------------------------------------------------------------- measure / inspect
  enterMeasure() {
    if (!this.bodyIds().length) { this.toast("Make something first — there's nothing to measure yet", "info"); return; }
    this.setMode("measure");
    this.measurePicks = this.selection.filter((p) => p.kind !== "sketch").slice(0, 2);
    this.vp.filter = "any";
    this.el.panel.classList.add("open");
    requestAnimationFrame(() => this.updateInsets());
    this.renderMeasure();
  }
  private onMeasurePick(p: Pick | null) {
    if (!p) { this.measurePicks = []; }
    else {
      const i = this.measurePicks.findIndex((s) => samePick(s, p));
      if (i >= 0) this.measurePicks.splice(i, 1);
      else { this.measurePicks.push(p); if (this.measurePicks.length > 2) this.measurePicks.shift(); }
    }
    this.vp.setSelection(this.measurePicks);
    this.renderMeasure();
  }
  private clearMeasure() { for (const l of this.measureLabels) l.remove(); this.measureLabels = []; this.vp.setSpan(null); this.measurePicks = []; this.el.panel.classList.remove("open"); }
  private measureRun = 0;
  private async renderMeasure() {
    const panel = this.el.panel;
    for (const l of this.measureLabels) l.remove(); this.measureLabels = [];
    this.vp.setSpan(null);
    const u = this.doc.units;
    const rows: [string, string][] = [];
    // what's picked as this started (a tap while the answers are on their way changes the list — the measurements
    // asked for then are for a different pair, and the newer run shows its own)
    const picks = [...this.measurePicks], run = ++this.measureRun;
    const stale = () => run !== this.measureRun || this.mode !== "measure";
    const info = await Promise.all(picks.map(async (p) => {
      if (p.kind === "face") return { p, f: await this.kernel.faceInfo(p.body, p.index) };
      if (p.kind === "edge") return { p, e: await this.kernel.edgeInfo(p.body, p.index) };
      return { p };
    }));
    if (stale()) return;
    const sq = u === "in" ? " in²" : " mm²";
    for (const it of info as any[]) {
      if (it.f) {
        const f: FaceInfo = it.f;
        rows.push([`${f.type === "PLANE" ? "Flat face" : f.type === "CYLINDRE" ? "Round face" : "Face"}`, `area ${u === "in" ? trimNum(f.area / 645.16, 3) : trimNum(f.area, 2)}${sq}`]);
        if (f.radius) rows.push(["Diameter", fmt(f.radius * 2, u)]);
      }
      if (it.e) {
        rows.push([it.e.type === "CIRCLE" ? "Circular edge" : "Edge", `length ${fmt(it.e.length, u)}`]);
        if (it.e.radius) rows.push(["Diameter", fmt(it.e.radius * 2, u)]);
      }
      if (it.p.kind === "body") {
        // a whole body: its size, as Mass & Size gives it
        const bb = this.vp.getBodyMesh(it.p.body)?.bbox;
        rows.push([this.bodyName(it.p.body), bb ? [0, 1, 2].map((i) => fmtBare(bb[1][i] - bb[0][i], u)).join(" × ") + " " + u : "body"]);
      }
    }
    let note = "";
    if (picks.length === 2) {
      const toRef = (p: Pick): any => p.kind === "face" || p.kind === "edge" ? { kind: p.kind, body: p.body, index: p.index } : p.kind === "body" ? { kind: "body", body: p.body } : { kind: "point", p: p.point };
      const r = await this.kernel.measure(toRef(picks[0]), toRef(picks[1]));
      if (stale()) return;
      if (r) rows.unshift(["Minimum distance", fmt(r.distance, u)]);
      const [a, b] = info as any[];
      const bt = between(a, b);
      if (bt.centers) rows.push(["Center to center", fmt(bt.centers.distance, u)]);
      if (bt.angle) rows.push([`Angle between ${bt.angle.of}`, `${trimNum(bt.angle.deg, 2)}°`]);
      // which way the distance runs: between the centres of two round things (hole spacing), else between the two
      // closest points — never between where the taps happened to land, which says nothing about the part
      const d = bt.centers ? bt.centers.delta : r?.pa && r.pb ? deltaOf(r.pa, r.pb) : null;
      if (d) {
        const dg = u === "in" ? 3 : 2;
        rows.push(["ΔX", fmt(d[0], u, dg)], ["ΔY", fmt(d[1], u, dg)], ["ΔZ", fmt(d[2], u, dg)]);
        note = bt.centers ? "ΔX, ΔY and ΔZ run from one center to the other." : "ΔX, ΔY and ΔZ run between the two closest points.";
      }
      if (r) {
        // the distance drawn where it is: a line between the closest points, its size in the middle
        const pa = r.pa ?? picks[0].point, pb = r.pb ?? picks[1].point;
        if (r.pa && r.pb && r.distance > 1e-6) this.vp.setSpan(r.pa, r.pb);
        this.measureLabels.push(this.vp.addLabel(h("div", { class: "measure-tag" }, fmt(r.distance, u)), pa.map((v, i) => (v + pb[i]) / 2) as Vec3));
      }
    }
    clear(panel);
    panel.append(
      h("header", { class: "panel-head" }, icon("measure", 20), h("h2", null, "Measure"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.exitMode() }, icon("close", 20))),
      picks.length ? h("dl", { class: "readout" }, ...rows.flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)])) : h("p", { class: "note" }, "Tap one or two faces, edges or bodies."),
      note ? h("p", { class: "note sm" }, note) : "",
      h("div", { class: "panel-actions" },
        h("button", { class: "chip", onclick: () => this.showProperties() }, icon("props", 18), "Mass & Size"),
        h("button", { class: "chip", onclick: () => this.enterSection() }, icon("section", 18), "Section view"),
        h("button", { class: "chip", onclick: () => this.checkInterference() }, icon("interfere", 18), "Check overlaps")),
    );
  }
  async showProperties() {
    const ids = this.selectedBodies().length ? this.selectedBodies() : this.bodyIds().filter((id) => this.bodyVisual(id).visible);
    if (!ids.length) { this.toast("Nothing to measure yet"); return; }
    const p = await this.kernel.properties(ids, this.doc.material.density);
    const u = this.doc.units;
    const vol = u === "in" ? `${trimNum(p.volume / 16387.064, 3)} in³` : `${trimNum(p.volume / 1000, 2)} cm³`;
    const size = p.bbox ? [0, 1, 2].map((i) => fmtBare(p.bbox![1][i] - p.bbox![0][i], u)).join(" × ") + " " + u : "—";
    const mat = h("select", { class: "input", onchange: (e: Event) => { const m = MATERIALS.find((x) => x.name === (e.target as HTMLSelectElement).value)!; this.doc.material = { ...m }; this.commit("Material", false); this.showProperties(); } },
      ...MATERIALS.map((m) => h("option", { value: m.name, selected: m.name === this.doc.material.name }, `${m.name} (${m.density} g/cm³)`)));
    this.modal("Mass & Size", h("div", null,
      h("p", { class: "note" }, ids.length === 1 ? this.bodyName(ids[0]) : `${ids.length} bodies`),
      h("dl", { class: "readout" },
        h("dt", null, "Bounding box"), h("dd", null, size),
        h("dt", null, "Volume"), h("dd", null, vol),
        h("dt", null, "Surface area"), h("dd", null, u === "in" ? `${trimNum(p.area / 645.16, 2)} in²` : `${trimNum(p.area / 100, 2)} cm²`),
        h("dt", null, "Weight if solid"), h("dd", null, `${trimNum(p.mass, 1)} g`),
        h("dt", null, "Center of mass"), h("dd", null, `${p.centerOfMass.map((v) => fmtBare(v, u, u === "in" ? 3 : 2)).join(", ")} ${u}`)),
      h("label", { class: "field" }, h("div", { class: "field-label" }, "Material"), mat),
      h("p", { class: "note" }, "Printed weight is usually 30–60% of solid weight, depending on infill and walls.")));
  }
  async checkInterference() {
    const ids = this.bodyIds().filter((id) => this.bodyVisual(id).visible);
    if (ids.length < 2) { this.toast("Need at least two bodies to check"); return; }
    const res = await this.kernel.interference(ids);
    if (!res.length) this.toast("No overlaps — parts are clear of each other ✓");
    else this.toast(res.map((r) => `${this.bodyName(r.a)} ∩ ${this.bodyName(r.b)}: ${this.doc.units === "in" ? `${trimNum(r.volume / 16387.064, 4)} in³` : `${trimNum(r.volume, 2)} mm³`}`).join(" · "), "warn");
  }
  enterSection() {
    if (!this.bodyIds().length) { this.toast("Make something first — there's nothing to cut through yet", "info"); return; }
    this.setMode("section");
    this.el.panel.classList.add("open");
    requestAnimationFrame(() => this.updateInsets());
    const box = this.vp.sceneBox();
    if (!box.isEmpty()) { const c = box.getCenter(new THREE.Vector3()); this.sectionState.offset = this.sectionState.plane === "XY" ? c.z : this.sectionState.plane === "XZ" ? c.y : c.x; }
    // keep the half that shows its cut face to you (Flip side swaps it)
    const pl = this.sectionState.plane, n = new THREE.Vector3(pl === "YZ" ? 1 : 0, pl === "XZ" ? 1 : 0, pl === "XY" ? 1 : 0);
    this.sectionState.flip = n.dot(this.vp.camera.getWorldDirection(new THREE.Vector3())) > 0;
    this.renderSection();
  }
  private sectionUI: { slider: HTMLInputElement; posEl: HTMLElement; areaEl: HTMLElement; lo: number; hi: number } | null = null;
  /** move the section plane (from its slider, or its tab on the model) */
  private setSectionOffset(v: number, moveSlider = true) {
    const s = this.sectionState, ui = this.sectionUI;
    if (ui) v = Math.max(ui.lo, Math.min(ui.hi, v));
    s.offset = v;
    const n: Vec3 = s.plane === "XY" ? [0, 0, 1] : s.plane === "XZ" ? [0, 1, 0] : [1, 0, 0];
    this.vp.setSection({ normal: s.flip ? [-n[0], -n[1], -n[2]] : n, offset: s.flip ? -v : v });
    if (ui) { if (moveSlider) ui.slider.value = String(v); ui.posEl.textContent = fmt(v, this.doc.units); this.updateSectionArea(ui.areaEl); }
  }
  /** type where the section plane goes (its tag on the model) */
  private editSectionOffset(anchor: DOMRect) {
    const s = this.sectionState, was = s.offset, u = this.doc.units;
    const ctx = { ...this.evalCtx(), units: u };
    const val = (t: string) => { try { return evaluate(t, ctx); } catch { return NaN; } };
    this.vp.handles?.setEditing("section.offset", fmtBare(was, u));
    openKeypad({
      fields: [{ label: "Section position", value: fmtBare(was, u) }], kind: "len", units: u, vars: this.doc.params.map((p) => p.name), anchor, key: "section.offset",
      valid: (t) => isFinite(val(t)),
      onLive: (_i, t) => { this.vp.handles?.setEditing("section.offset", t); const v = val(t); if (isFinite(v)) this.setSectionOffset(v); },
      onDone: ([t]) => { this.vp.handles?.setEditing(null); const v = val(t); if (isFinite(v)) this.setSectionOffset(v); this.vp.handles?.set(this.sectionHandles()); },
      onCancel: () => { this.vp.handles?.setEditing(null); this.setSectionOffset(was); this.vp.handles?.set(this.sectionHandles()); },
    });
  }
  /** the section plane as a tab on the model: drag it through the part (its square drawn round the part) */
  private sectionHandles(): HandleGeom[] {
    if (this.mode !== "section") return [];
    const s = this.sectionState, box = this.vp.sceneBox(); if (box.isEmpty()) return [];
    const n: Vec3 = s.plane === "XY" ? [0, 0, 1] : s.plane === "XZ" ? [0, 1, 0] : [1, 0, 0];
    const u: Vec3 = s.plane === "YZ" ? [0, 1, 0] : [1, 0, 0], v: Vec3 = s.plane === "XY" ? [0, 1, 0] : [0, 0, 1];
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
    const at: Vec3 = [n[0] ? s.offset : c.x, n[1] ? s.offset : c.y, n[2] ? s.offset : c.z];
    const ext = (d: Vec3) => Math.abs(d[0]) * sz.x + Math.abs(d[1]) * sz.y + Math.abs(d[2]) * sz.z;
    const size = Math.max(ext(u), ext(v)) * 1.25 + 4;
    return [{ key: "section.offset", value: s.offset, unit: "len", at, axis: n, rate: 1, look: { kind: "tab", center: at, normal: n, u, v, size, outline: true } }];
  }
  private async renderSection() {
    const s = this.sectionState;
    const n: Vec3 = s.plane === "XY" ? [0, 0, 1] : s.plane === "XZ" ? [0, 1, 0] : [1, 0, 0];
    const nn: Vec3 = s.flip ? [-n[0], -n[1], -n[2]] : n;
    this.vp.setSection({ normal: nn, offset: s.flip ? -s.offset : s.offset });
    const box = this.vp.sceneBox();
    const ax = s.plane === "XY" ? "z" : s.plane === "XZ" ? "y" : "x";
    const lo = box.isEmpty() ? -50 : (box.min as any)[ax] - 1, hi = box.isEmpty() ? 50 : (box.max as any)[ax] + 1;
    const u = this.doc.units;
    const panel = this.el.panel; clear(panel);
    const areaEl = h("dd", null, "…");
    const slider = h("input", { type: "range", class: "slider", min: String(lo), max: String(hi), step: String((hi - lo) / 400), value: String(s.offset), "aria-label": "Section position",
      oninput: (e: Event) => { this.setSectionOffset(+(e.target as HTMLInputElement).value, false); } }) as HTMLInputElement;
    const posEl = h("span", { class: "unit" }, fmt(s.offset, u));
    this.sectionUI = { slider, posEl, areaEl, lo, hi };
    this.vp.handles?.set(this.sectionHandles());
    panel.append(
      h("header", { class: "panel-head" }, icon("section", 20), h("h2", null, "Section view"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.exitMode() }, icon("close", 20))),
      h("div", { class: "segmented" }, ...(["XY", "XZ", "YZ"] as const).map((p) => h("button", { class: "seg" + (s.plane === p ? " on" : ""), onclick: () => { s.plane = p; this.enterSection(); } }, p))),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Position", posEl), slider),
      h("button", { class: "toggle-row" + (s.flip ? " on" : ""), onclick: () => { s.flip = !s.flip; this.renderSection(); } }, h("span", null, "Flip side"), h("span", { class: "switch" }, h("span", { class: "knob" }))),
      h("dl", { class: "readout" }, h("dt", null, "Cut area"), areaEl),
      h("p", { class: "note" }, "Check wall thickness, hidden pockets and thread engagement before you print."));
    this.updateSectionArea(areaEl);
  }
  // ---------------------------------------------------------------- print-in-place clearance
  private clearState: { gap: number; results: Clearance[] | null; focus: number | null; label: { remove(): void } | null; run: number; xrayed: boolean } = { gap: 0.3, results: null, focus: null, label: null, run: 0, xrayed: false };
  enterClearance() {
    const ids = this.bodyIds().filter((id) => this.bodyVisual(id).visible);
    if (!ids.length) { this.toast("Make something first — there's nothing to check yet", "info"); return; }
    this.setMode("clearance");
    this.vp.filter = "none";
    this.el.panel.classList.add("open");
    requestAnimationFrame(() => this.updateInsets());
    const st = this.clearState;
    st.results = null; st.focus = null;
    this.renderClearance();
    if (ids.length >= 2) void this.runClearance();
  }
  private async runClearance() {
    const st = this.clearState, run = ++st.run;
    st.results = null; st.focus = null; this.renderClearance();
    const ids = this.bodyIds().filter((id) => this.bodyVisual(id).visible);
    const gap = st.gap; // always in mm, whatever the part's units
    let res: Clearance[] = [];
    try { res = await this.kernel.clearance(ids, gap); } catch (e: any) { if (run === st.run) this.toast("Couldn't check clearances: " + (e?.message ?? e), "error"); }
    if (run !== st.run || this.mode !== "clearance") return;
    st.results = res;
    // the too-close faces are usually inside (a pin in its hole): look through the bodies while there are any
    if (res.length && !this.xray) { st.xrayed = true; this.setXray(true, true); }
    else if (!res.length && st.xrayed) { st.xrayed = false; this.setXray(false, true); }
    this.markClearance();
    this.renderClearance();
  }
  /** too-close faces in red on both bodies; the focused pair stronger, with its gap labelled */
  private markClearance() {
    const st = this.clearState, res = st.results ?? [];
    st.label?.remove(); st.label = null;
    const marks: { pick: Pick; color: string; strong?: boolean }[] = [];
    res.forEach((r, i) => {
      const on = st.focus === i;
      if (st.focus != null && !on) return;
      const col = r.overlap ? "#c8473f" : "#e0483d";
      for (const f of r.facesA) marks.push({ pick: { kind: "face", body: r.a, index: f, point: r.pa } as Pick, color: col, strong: on });
      for (const f of r.facesB) marks.push({ pick: { kind: "face", body: r.b, index: f, point: r.pb } as Pick, color: col, strong: on });
      if (r.overlap && !r.facesA.length && !r.facesB.length) marks.push({ pick: { kind: "body", body: r.b, point: r.pb } as Pick, color: col });
    });
    this.vp.setMarks(marks);
    const f = st.focus != null ? res[st.focus] : null;
    if (f) {
      const mid = f.pa.map((v, i) => (v + f.pb[i]) / 2) as Vec3;
      st.label = this.vp.addLabel(h("div", { class: "measure-tag warn" }, f.overlap ? "Joined" : fmt(f.distance, this.doc.units)), mid);
    }
  }
  // ---------------------------------------------------------------- thin walls & small details
  private thinState: { run: number; result: ThinResult | null; busy: boolean } = { run: 0, result: null, busy: false };
  enterThin() {
    if (!this.printableIds().length) { this.toast("Make something first — there's nothing to check yet", "info"); return; }
    this.setMode("thin");
    this.vp.filter = "none";
    this.el.panel.classList.add("open");
    requestAnimationFrame(() => this.updateInsets());
    void this.runThin();
  }
  private nozzle(): number { const n = +(this.settings.nozzle ?? 0.4); return n > 0 ? n : 0.4; }
  private async runThin() {
    const st = this.thinState, run = ++st.run;
    st.busy = true; st.result = null; this.renderThin();
    await new Promise((r) => setTimeout(r, 30)); // (let the panel show "checking" first)
    if (run !== st.run || this.mode !== "thin") return;
    const ids = new Set(this.printableIds());
    const meshes = (this.lastResult?.bodies ?? []).filter((b) => ids.has(b.id));
    const noz = this.nozzle();
    let res: ThinResult;
    try { res = measureThin(meshes, noz); } catch (e) { console.warn(e); st.busy = false; this.renderThin(); return; }
    if (run !== st.run || this.mode !== "thin") return;
    st.result = res; st.busy = false;
    this.vp.setTint((m, base) => (ids.has(m.id) ? thinColors(m, res, noz, base) : new Float32Array(m.vertices.length).map((_, i) => base[i % 3])));
    this.renderThin();
  }
  /** text on the part that's too small or too shallow to print well (with a fix for the depth) */
  private textIssues(): { f: Feature; msg: string; fix?: { label: string; run: () => void } }[] {
    const out: { f: Feature; msg: string; fix?: { label: string; run: () => void } }[] = [];
    const ctx = { ...this.evalCtx(), units: this.doc.units };
    for (const f of this.activeFeatures()) {
      if (f.type !== "text" || f.suppressed) continue;
      let size = 0, depth = 0;
      try { size = evaluate(f.size, ctx); depth = Math.abs(evaluate(f.depth, ctx)); } catch { continue; }
      const set = (mm: number) => () => { f.depth = this.doc.units === "in" ? `${trimNum(mm / 25.4, 3)}` : `${mm}`; this.commit(`Deepen ${f.name}`); };
      if (f.op === "cut" && depth < 0.5) out.push({ f, msg: `Engraved only ${trimNum(depth, 2)} mm deep — under about 0.5 mm it can vanish into the first layers.`, fix: { label: "Make it 0.6 mm", run: set(0.6) } });
      if (f.op === "join" && depth < 0.4) out.push({ f, msg: `Raised only ${trimNum(depth, 2)} mm — under about 0.4 mm it's one or two layers.`, fix: { label: "Make it 0.6 mm", run: set(0.6) } });
      if (size < 3) out.push({ f, msg: `Letters ${trimNum(size, 2)} mm tall — under about 3 mm their strokes get thinner than a ${this.nozzle()} mm nozzle can draw.` });
    }
    return out;
  }
  private renderThin() {
    if (this.mode !== "thin") return;
    const st = this.thinState, panel = this.el.panel, noz = this.nozzle();
    const nozzles = [0.25, 0.4, 0.6, 0.8];
    clear(panel);
    panel.append(
      h("header", { class: "panel-head" }, icon("thin", 20), h("h2", null, "Thin walls & details"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.exitMode() }, icon("close", 20))),
      h("p", { class: "note" }, "A printer draws walls in lines about as wide as its nozzle. A wall thinner than one line is left out, or printed fatter than drawn; one line wide prints, but weak. Gaps under about half a line fuse shut."),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Nozzle", h("span", { class: "unit" }, "mm")),
        h("div", { class: "segmented" }, ...nozzles.map((n) => h("button", { class: "seg" + (Math.abs(noz - n) < 1e-9 ? " on" : ""), onclick: () => { this.settings.nozzle = String(n); this.saveSettings(); void this.runThin(); } }, String(n))))));
    if (st.busy || !st.result) { panel.append(h("p", { class: "note" }, h("span", { class: "busy on", style: "display:inline-block;vertical-align:-3px;margin-right:8px" }), "Measuring the walls…")); return; }
    const r = st.result, u = this.doc.units;
    const area = (a: number) => (u === "in" ? `${trimNum(a / 645.16, 3)} in²` : `${trimNum(a, a < 10 ? 1 : 0)} mm²`);
    const look = (p: [number, number, number] | null) => p ? h("button", { class: "chip", onclick: () => this.vp.setView(this.vp.viewDir(), [0, 0, 1], true, p, Math.min(this.vp.distance, 50)) }, icon("eye", 16), "Show me") : null;
    const row = (cls: string, title: string, sub: string, a: number, p: [number, number, number] | null) =>
      h("div", { class: "thin-row" }, h("i", { class: "thin-swatch " + cls }), h("div", { class: "thin-text" }, h("strong", null, title), h("span", { class: "sub" }, a > 0 ? `${area(a)} · ${sub}` : "none")), a > 0 ? look(p) : null);
    const clean = r.area.tooThin + r.area.oneLine + r.area.narrowGap < 0.05, gapMin = gapLimit(noz);
    panel.append(clean
      ? h("p", { class: "verdict ok" }, icon("check", 18), h("span", null, `Every wall is at least two lines (${trimNum(noz * 2, 2)} mm) thick, and no gap is under ${trimNum(gapMin, 2)} mm.`))
      : h("p", { class: "verdict warn" }, icon("warning", 18), h("span", null, "Some walls or gaps are too fine for this nozzle — shaded on the part.")));
    panel.append(
      row("red", `Too thin to print as drawn (under ${noz} mm)`, "thicken it, or it's left out or printed fatter", r.area.tooThin, r.worst.tooThin),
      row("orange", `One line wide (${noz}–${trimNum(noz * 2, 2)} mm)`, "prints, but fragile", r.area.oneLine, r.worst.oneLine),
      row("magenta", `Gaps narrower than ${trimNum(gapMin, 2)} mm`, "they'll fuse shut", r.area.narrowGap, r.worst.narrowGap));
    const tx = this.textIssues();
    if (tx.length) {
      panel.append(h("h3", { class: "browser-sub" }, "Text"));
      for (const t of tx) panel.append(h("div", { class: "thin-text-issue" }, h("strong", null, t.f.name), h("span", { class: "sub" }, t.msg),
        t.fix && !this.readOnly ? h("button", { class: "chip", onclick: () => t.fix!.run() }, t.fix.label) : null));
    }
    panel.append(h("p", { class: "note sm" }, "Fix a thin wall by thickening it (Push/Pull its face, or a bigger size in its step); open up a narrow gap the same way, or with Fit on Hole."));
  }
  private renderClearance() {
    const st = this.clearState, u = this.doc.units, panel = this.el.panel;
    const ids = this.bodyIds().filter((id) => this.bodyVisual(id).visible);
    const gaps = [0.2, 0.3, 0.4, 0.5, 0.6];
    clear(panel);
    panel.append(
      h("header", { class: "panel-head" }, icon("clearance", 20), h("h2", null, "Print-in-place gaps"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.exitMode() }, icon("close", 20))),
      h("p", { class: "note" }, "Parts that print already assembled (hinges, chains, gears in a case) need a gap between them, or they fuse together on the bed."),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Smallest gap", h("span", { class: "unit" }, "mm")),
        h("div", { class: "segmented" }, ...gaps.map((g) => h("button", { class: "seg" + (Math.abs(st.gap - g) < 1e-9 ? " on" : ""), onclick: () => { st.gap = g; this.renderClearance(); if (ids.length >= 2) void this.runClearance(); } }, String(g)))),
        h("p", { class: "note sm" }, "0.3 mm suits most well-tuned printers; use 0.4–0.5 for a 0.6 mm nozzle or a printer that tends to over-extrude.")));
    if (ids.length < 2) {
      panel.append(h("p", { class: "verdict warn" }, icon("info", 18), h("span", null, "Each moving part needs to be its own body. Make the parts as separate bodies (New body, not Join), then check again.")));
      return;
    }
    if (!st.results) { panel.append(h("p", { class: "note" }, h("span", { class: "busy on", style: "display:inline-block;vertical-align:-3px;margin-right:8px" }), "Checking every pair of bodies…")); return; }
    if (!st.results.length) {
      panel.append(h("p", { class: "verdict ok" }, icon("check", 18), h("span", null, `Every body is at least ${st.gap} mm from the others — they'll print as separate parts.`)));
      return;
    }
    const n = st.results.length;
    panel.append(h("p", { class: "verdict warn" }, icon("warning", 18), h("span", null, `${n} place${n === 1 ? "" : "s"} closer than ${st.gap} mm — these would fuse. The red faces need opening up.`)));
    panel.append(h("div", { class: "suggestions" }, ...st.results.map((r, i) => h("button", {
      class: "suggestion" + (st.focus === i ? " on" : ""), style: "text-align:left;width:100%",
      onclick: () => {
        st.focus = st.focus === i ? null : i; this.markClearance(); this.renderClearance();
        if (st.focus === i) { const mid = r.pa.map((v, k) => (v + r.pb[k]) / 2) as Vec3; this.vp.setView(this.vp.viewDir(), [0, 0, 1], true, mid, Math.min(this.vp.distance, 60)); }
      } },
      h("div", null, h("strong", null, `${this.bodyName(r.a)} ↔ ${this.bodyName(r.b)}`),
        h("span", { class: "sub" }, r.overlap ? "They overlap — they're one piece once printed" : r.distance < 1e-6 ? "They touch" : `${fmt(r.distance, u)} apart — needs ${fmt(st.gap, "mm")}`)),
      icon(st.focus === i ? "close" : "chevron", 18)))));
    panel.append(h("p", { class: "note sm" }, "Tap one to look at it. Fix by pushing the red faces apart (Push/Pull), or by making a hole bigger / a pin smaller with the Fit setting on Hole."));
  }
  private updateSectionArea(el: HTMLElement) {
    const a = this.vp.sectionArea;
    el.textContent = this.doc.units === "in" ? `${trimNum(a / 645.16, 3)} in²` : `${trimNum(a, 2)} mm²`;
  }

  // ---------------------------------------------------------------- share links
  async shareDialog() {
    if (this.readOnly) return;
    if (!(await this.store.probe())) { this.toast("Sharing needs your DadCAD server, and it isn't reachable right now", "warn"); return; }
    await this.saveNow();
    if (!(await this.store.pushNow(this.doc))) { this.toast("Couldn't upload the part to the server — try again in a moment", "error"); return; }
    const id = this.doc.id;
    let token: string | null = null;
    try { token = await this.store.shareToken(id); } catch (e: any) { this.toast("Sharing failed: " + e.message, "error"); return; }
    const linkFor = (t: string) => { const u = new URL(document.baseURI); u.search = ""; u.hash = ""; u.searchParams.set("share", t); return u.toString(); };
    const render = () => {
      const body = h("div", { class: "share" });
      if (!token) {
        body.append(
          h("p", null, "Make a link anyone can open to look at this part — orbit it, measure it, check it for printing and download STL, 3MF or STEP. They can't change your copy."),
          h("div", { class: "row-actions end" }, h("button", { class: "btn primary", onclick: async () => {
            try { token = await this.store.createShare(id); render(); } catch (e: any) { this.toast("Sharing failed: " + e.message, "error"); }
          } }, icon("link", 18), "Create link")));
      } else {
        const url = linkFor(token);
        const inp = h("input", { class: "input share-url", value: url, readonly: true, "aria-label": "Share link", onfocus: (e: Event) => (e.target as HTMLInputElement).select() }) as HTMLInputElement;
        const copy = async () => { try { await navigator.clipboard.writeText(url); this.toast("Link copied"); } catch { readyInput(inp); this.toast(touchUI() ? "Press and hold the link to copy it" : "Press Ctrl+C / ⌘C to copy"); } };
        body.append(
          h("p", null, "Anyone with this link can view and download the part. It always shows your latest saved version."),
          inp,
          h("div", { class: "row-actions" },
            h("button", { class: "btn primary", onclick: copy }, icon("copy", 18), "Copy link"),
            (navigator as any).share ? h("button", { class: "btn ghost", onclick: () => (navigator as any).share({ title: this.doc.name, text: `${this.doc.name} — made in DadCAD`, url }).catch(() => {}) }, icon("share", 18), "Share…") : "",
            h("span", { class: "grow" }),
            h("button", { class: "btn ghost danger-text", onclick: async () => {
              try { await this.store.stopSharing(id); token = null; this.toast("Link turned off — it won't open any more"); render(); } catch (e: any) { this.toast("Couldn't turn it off: " + e.message, "error"); }
            } }, "Stop sharing")));
      }
      this.modal("Share link", body);
    };
    render();
  }
  /** shared part → a fresh, editable part of your own */
  async copySharedToMine() {
    const doc: CadDoc = JSON.parse(JSON.stringify(this.doc));
    doc.id = uid("d"); doc.name = `${doc.name} (copy)`; doc.created = doc.modified = Date.now();
    try {
      await this.store.save(doc);
      await this.store.pushNow(doc);
    } catch (e: any) { this.toast("Couldn't save a copy: " + e.message, "error"); return; }
    const u = new URL(location.href); u.searchParams.delete("share");
    location.href = u.toString(); // reopen the editor; the copy is now the last-opened part
  }

  /** the colour Paint starts with: the last one used */
  lastPaint(): string { return /^#[0-9a-f]{6}$/i.test(this.settings.paint ?? "") ? this.settings.paint! : "#d23f3a"; }
  notePaint(c: string) { this.settings.paint = c; this.saveSettings(); }
  /** the colours a multi-colour 3MF carries, numbered as the slicer's filaments */
  private colorsField(ids: string[]): HTMLElement | null {
    const meshes = ids.map((id) => this.vp.getBodyMesh(id)).filter(Boolean) as BodyMesh[];
    const pal = printColors(meshes, meshes.map((m) => this.bodyColor(m.id)));
    if (pal.length < 2) return null;
    return h("div", { class: "field" }, h("div", { class: "field-label" }, "Colours (3MF)"),
      h("div", { class: "filaments" }, ...pal.map((c, i) => h("span", { class: "filament" }, h("i", { class: "swatch", style: { background: c } }), String(i + 1)))),
      h("p", { class: "note" }, "Each colour is painted onto its own filament, numbered as here, in PrusaSlicer, Bambu Studio and OrcaSlicer — load those filaments in that order. STL files can't carry colour."));
  }

  // ---------------------------------------------------------------- print check
  private printState: { maxAngle: number; picking: boolean; suggestions: Suggestion[] | null; view: { dir: Vec3; target: Vec3; dist: number } | null; layers: boolean; loadPick: LoadKind | null } = { maxAngle: 45, picking: false, suggestions: null, view: null, layers: true, loadPick: null };
  private layerHeight() { const v = +(this.settings.layer ?? 0.2); return v > 0 ? v : 0.2; }
  /** the loads on bodies that are still there, with where they sit and which way their stress runs right now */
  private printLoads() {
    const out: { l: PrintLoad; p: Vec3; n: Vec3; s: Vec3; c: number; fit: LayerFit; size: number }[] = [];
    for (const l of this.doc.loads ?? []) {
      const m = this.vp.getBodyMesh(l.body); if (!m || !this.printableIds().includes(l.body)) continue;
      const fr = loadFrame(m, l); if (!fr) continue;
      const s = stressDir(m, l.kind, fr.n), c = acrossLayers(s);
      let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < m.vertices.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], m.vertices[i + k]); hi[k] = Math.max(hi[k], m.vertices[i + k]); }
      const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      out.push({ l, p: fr.p, n: fr.n, s, c, fit: layerFit(c), size: Math.max(6, Math.min(50, diag * 0.25)) });
    }
    return out;
  }
  private static FIT_COLOR: Record<LayerFit, string> = { along: "#2e8c86", angle: "#e8a33d", across: "#e5484d" };
  private drawLoads() {
    this.vp.setLoads(this.mode === "print" ? this.printLoads().map((x) => ({ p: x.p, n: x.n, kind: x.l.kind, color: App.FIT_COLOR[x.fit], size: x.size })) : []);
  }
  private loadText(kind: LoadKind, fit: LayerFit): string {
    const t: Record<LoadKind, Record<LayerFit, string>> = {
      pull: {
        along: "Pulls along the layers — the strong way.",
        angle: "Pulls partly across the layers. Laying it so the pull runs flat in the layers makes it a good deal stronger.",
        across: "Pulls the layers apart — the weakest way to load a print. It can split along a layer line at a fraction of the plastic's strength.",
      },
      bend: {
        along: "Bends with the layers running along the part — the strong way.",
        angle: "The layers cross the part at an angle; a bend can crack it along one. Lying it down would be stronger.",
        across: "The layers run across the part, so a bend snaps it along a layer line — like a hook printed standing up.",
      },
      twist: {
        along: "Twists across the layers — they can't slide over each other. Strong.",
        angle: "Twists at an angle to the layers — fair. Square to them is stronger.",
        across: "Twists about the build direction — the layers can shear off one another. Turn it so it twists on its side.",
      },
    };
    return t[kind][fit];
  }
  /** the orientation that keeps this body's loads along the layers, with as little support as possible */
  private turnForLoads(body: string) {
    const m = this.vp.getBodyMesh(body); if (!m) return;
    const stresses = this.printLoads().filter((x) => x.l.body === body).map((x) => x.s);
    const [best] = suggestOrientation([m], this.printState.maxAngle, 1, stresses);
    if (!best) return;
    if (rotationTo(best.down).angle < 0.01) { this.toast(best.strength != null && best.strength < 0.35 ? "It's already the strong way round" : "There's no way to lay it that keeps every load along the layers — this is the closest", "info"); return; }
    if (best.strength != null && best.strength >= 0.35) this.toast("No way keeps every load along the layers — turned it to the closest", "info");
    this.addOrient([body], best.down, `Print orientation: strong way (${this.bodyName(body)})`);
  }
  private startLoadPick(kind: LoadKind | null) {
    const ps = this.printState;
    ps.picking = false;
    ps.loadPick = ps.loadPick === kind ? null : kind;
    this.vp.filter = ps.loadPick ? "face" : "none";
    const what: Record<LoadKind, string> = { pull: "Tap the face that gets pulled", bend: "Tap the face that gets pushed sideways", twist: "Tap the face that gets twisted (a knob's top, a shaft's end)" };
    this.renderHint(ps.loadPick ? what[ps.loadPick] : null, ps.loadPick ? () => this.startLoadPick(null) : undefined);
    this.renderPrint();
  }
  enterPrint() {
    if (!this.bodyIds().length) { this.toast("Make something first — there's nothing to print yet", "info"); return; }
    this.printState.view = { dir: this.vp.viewDir(), target: this.vp.target.toArray() as Vec3, dist: this.vp.distance };
    this.setMode("print");
    this.vp.filter = "none";
    this.el.panel.classList.add("open");
    // frame the whole part in the space the panel leaves, from slightly below so overhangs show
    requestAnimationFrame(() => { this.updateInsets(); this.vp.setView([1, -1.4, -0.35]); setTimeout(() => this.vp.fit(), 420); });
    this.vp.setOverhang(this.printState.maxAngle);
    this.renderPrint();
  }
  /** bodies the orientation tools act on: the selection, else everything that's shown */
  private printTargets(): string[] {
    const sel = this.selectedBodies().filter((id) => this.bodyIds().includes(id) && !this.isReference(id));
    return sel.length ? sel : this.printableIds();
  }
  private printMeshes(ids: string[]) { return ids.map((id) => this.vp.getBodyMesh(id)).filter(Boolean) as BodyMesh[]; }
  private renderPrint() {
    if (this.mode !== "print") return;
    const ps = this.printState, u = this.doc.units;
    const panel = this.el.panel; clear(panel);
    const visible = this.printableIds();
    const stats = analyzePrint(this.printMeshes(visible), [0, 0, -1], ps.maxAngle);
    const area = (a: number) => (u === "in" ? `${trimNum(a / 645.16, 2)} in²` : `${trimNum(a, a < 10 ? 1 : 0)} mm²`);
    const pct = stats.totalArea ? (stats.overhangArea / stats.totalArea) * 100 : 0;
    const verdict = pct < 0.5 ? { cls: "ok", text: "Prints without supports in this orientation" } : { cls: "warn", text: `Needs supports under about ${area(stats.overhangArea)} (${trimNum(pct, 1)} % of the surface)` };
    const fpArea = stats.footprint[0] * stats.footprint[1];
    const angleLbl = h("span", { class: "unit" }, `${ps.maxAngle}°`);
    const slider = h("input", { type: "range", class: "slider", min: "30", max: "75", step: "5", value: String(ps.maxAngle), "aria-label": "Steepest overhang your printer manages",
      oninput: (e: Event) => { ps.maxAngle = +(e.target as HTMLInputElement).value; angleLbl.textContent = `${ps.maxAngle}°`; this.vp.setOverhang(ps.maxAngle); },
      onchange: () => { ps.suggestions = null; this.renderPrint(); } });
    const targets = this.printTargets();
    const sugg = ps.suggestions;
    panel.append(
      h("header", { class: "panel-head" }, icon("printer", 20), h("h2", null, "Print Check"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.exitMode() }, icon("close", 20))),
      h("p", { class: "verdict " + verdict.cls }, icon(verdict.cls === "ok" ? "check" : "overhang", 18), verdict.text),
      h("div", { class: "legend" }, h("span", null, h("i", { class: "swatch", style: { background: "#e5484d" } }), "Needs support"), h("span", null, h("i", { class: "swatch", style: { background: "#2e8c86" } }), "On the bed")),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Steepest overhang your printer handles", angleLbl), slider,
        h("p", { class: "note sm" }, "Measured from straight up: 0° is an upright wall, 90° a flat ceiling. Most printers manage 45°; good cooling reaches 60° or more.")),
      h("dl", { class: "readout" },
        h("dt", null, "Overhangs"), h("dd", null, area(stats.overhangArea)),
        h("dt", null, "On the bed"), h("dd", null, area(stats.contactArea)),
        h("dt", null, "Height"), h("dd", null, fmt(stats.height, u)),
        h("dt", null, "Footprint"), h("dd", null, `${fmtBare(stats.footprint[0], u)} × ${fmtBare(stats.footprint[1], u)} ${u}`)),
      stats.contactArea < fpArea * 0.08 && stats.height > 0 ? h("p", { class: "note" }, "Small first layer for its size — a brim will help it stay put.") : "",
      this.printStrength(),
      h("h3", { class: "browser-sub" }, "Orientation"),
      h("p", { class: "note sm" }, targets.length === visible.length ? "Applies to everything shown. Select a body first to turn just that one." : `Applies to ${targets.map((id) => this.bodyName(id)).join(", ")}.`),
      h("div", { class: "row-actions" },
        h("button", { class: "chip" + (ps.picking ? " on" : ""), onclick: () => this.togglePrintPick() }, icon("orient", 18), ps.picking ? "Tap a flat face…" : "Lay flat on a face"),
        h("button", { class: "chip primary", onclick: () => { ps.suggestions = suggestOrientation(this.printMeshes(targets), ps.maxAngle, 3, this.printLoads().filter((x) => targets.includes(x.l.body)).map((x) => x.s)); this.renderPrint(); } }, icon("bolt", 18), "Find best orientation")),
      sugg ? h("div", { class: "suggestions" }, ...sugg.map((sg, i) => {
        const rot = rotationTo(sg.down);
        const same = rot.angle < 0.01;
        const st = sg.stats;
        const over = st.totalArea && st.overhangArea / st.totalArea > 0.005 ? `${area(st.overhangArea)} overhang` : "no supports";
        const strong = sg.strength == null ? "" : { along: " · strong way", angle: " · loads at an angle to the layers", across: " · loads across the layers" }[layerFit(sg.strength)];
        return h("div", { class: "suggestion" },
          h("div", null, h("strong", null, `${i + 1}. ${same ? "Current orientation" : sg.label}`), h("span", { class: "sub" }, `${over} · ${fmt(st.height, u)} tall · ${area(st.contactArea)} on the bed${strong}`)),
          same ? h("span", { class: "sub" }, "already") : h("button", { class: "chip", onclick: () => this.addOrient(targets, sg.down, `Print orientation: ${sg.label}`) }, "Use"));
      })) : "",
      h("p", { class: "note" }, "Orientation changes go into the timeline as a Print orientation step — undo or edit them any time."),
      this.readOnly ? "" : h("button", { class: "chip", onclick: () => this.enterSupports() }, icon("supports", 18), "Avoid supports…"),
    );
  }
  /** layer lines on the model, and the loads marked on it checked against them */
  private printStrength(): HTMLElement {
    const ps = this.printState, lh = this.layerHeight();
    this.vp.setLayers(ps.layers ? lh : null);
    const every = h("span", { class: "sub" });
    const say = (st: number) => { every.textContent = !ps.layers ? "" : st > 1 ? `every ${st === 2 ? "2nd" : `${st}th`} layer shown — zoom in for each one` : `${lh} mm layers`; };
    this.vp.onLayerStep = say; say(this.vp.layerStep || 1);
    const loads = this.printLoads();
    this.drawLoads();
    const kinds: [LoadKind, string][] = [["pull", "Pull"], ["bend", "Bend"], ["twist", "Twist"]];
    const box = h("div", { class: "strength" },
      h("h3", { class: "browser-sub" }, "Strength"),
      h("div", { class: "row-actions" },
        h("button", { class: "chip" + (ps.layers ? " on" : ""), "aria-pressed": String(ps.layers), onclick: () => { ps.layers = !ps.layers; this.renderPrint(); } }, icon("layers", 18), "Layer lines"),
        every),
      h("p", { class: "note sm" }, "Prints are weakest between layers. Mark how the part gets used, and DadCAD checks it against them."),
      this.readOnly ? "" : h("div", { class: "row-actions" }, ...kinds.map(([k, label]) =>
        h("button", { class: "chip" + (ps.loadPick === k ? " on" : ""), onclick: () => this.startLoadPick(k) }, icon(`load-${k}`, 18), ps.loadPick === k ? "Tap a face…" : label))));
    for (const x of loads) {
      const name = { pull: "Pull", bend: "Bend", twist: "Twist" }[x.l.kind];
      box.append(h("div", { class: "load-item " + x.fit },
        h("i", { class: "swatch", style: { background: App.FIT_COLOR[x.fit] } }),
        h("div", { class: "load-text" }, h("strong", null, `${name} on ${this.bodyName(x.l.body)}`), h("span", { class: "sub" }, this.loadText(x.l.kind, x.fit))),
        x.fit !== "along" && !this.readOnly ? h("button", { class: "chip primary", onclick: () => this.turnForLoads(x.l.body) }, "Turn it") : "",
        this.readOnly ? "" : h("button", { class: "icon-btn", "aria-label": "Remove load", onclick: () => {
          this.doc.loads = (this.doc.loads ?? []).filter((l) => l.id !== x.l.id);
          this.commit("Remove load", false); this.renderPrint();
        } }, icon("close", 18))));
    }
    return box;
  }
  private togglePrintPick() {
    const ps = this.printState;
    ps.loadPick = null;
    ps.picking = !ps.picking;
    this.vp.filter = ps.picking ? "planarFace" : "none";
    this.renderHint(ps.picking ? "Tap the flat face that should sit on the bed" : null, ps.picking ? () => this.togglePrintPick() : undefined);
    this.renderPrint();
  }
  private onPrintPick(p: Pick | null) {
    const ps = this.printState;
    if (ps.loadPick && p) {
      if (p.kind !== "face") { this.toast("Tap a face of the part", "info"); return; }
      const m = this.vp.getBodyMesh(p.body); if (!m) return;
      const kind = ps.loadPick;
      (this.doc.loads ??= []).push({ id: uid("l"), body: p.body, face: p.index, tri: triAt(m, p.index, p.point), kind });
      ps.loadPick = null; this.vp.filter = "none"; this.renderHint(null);
      this.commit(`Add ${kind} load`, false);
      this.renderPrint();
      return;
    }
    if (!this.printState.picking || !p) return;
    if (p.kind !== "face" || p.faceType !== "PLANE") { this.toast("Pick a flat face", "info"); return; }
    this.printState.picking = false; this.vp.filter = "none"; this.renderHint(null);
    this.addOrient([p.body], p.normal, `Lay flat (${this.bodyName(p.body)})`);
  }
  private addOrient(bodies: string[], down: Vec3, name: string) {
    const rot = rotationTo(down);
    const f: Feature = { id: uid("f"), name, type: "orient", bodies, axis: rot.axis.map((v) => +v.toFixed(9)) as Vec3, angle: trimNum(rot.angle, 4), drop: true, center: false };
    const at = this.doc.rollback ?? this.doc.features.length;
    this.doc.features.splice(at, 0, f);
    if (this.doc.rollback != null) this.doc.rollback++;
    this.printState.suggestions = null;
    this.commit(name);
    this.toast(rot.angle > 0.01 ? `Turned ${trimNum(rot.angle, 1)}° and set on the bed — undo if you change your mind` : "Set on the bed");
  }

  // ---------------------------------------------------------------- avoid supports
  // Each spot that would need support, with the fix that suits it — applied one at a time or all at once, each as
  // an ordinary step in the timeline (so undo, edit or delete it like any other).
  private supState: { issues: PrintIssue[] | null; focus: number | null; label: { remove(): void } | null; run: number; pending: string[]; restore?: Map<string, Feature> } = { issues: null, focus: null, label: null, run: 0, pending: [] };
  enterSupports() {
    if (this.viewOnly()) return;
    if (!this.bodyIds().length) { this.toast("Make something first — there's nothing to print yet"); return; }
    this.setMode("supports");
    this.vp.filter = "none";
    this.el.panel.classList.add("open");
    requestAnimationFrame(() => this.updateInsets());
    this.vp.setOverhang(this.printState.maxAngle);
    const st = this.supState; st.focus = null; st.pending = [];
    void this.runSupports();
  }
  private async runSupports() {
    const st = this.supState, run = ++st.run;
    // fixes just added that didn't work: take them back out (or put a changed step back as it was) and say so
    if (st.pending.length) {
      const bad = st.pending.filter((id) => this.status.get(id)?.error);
      st.pending = [];
      if (bad.length) {
        this.doc.features = this.doc.features.flatMap((f) => !bad.includes(f.id) ? [f] : st.restore?.has(f.id) ? [st.restore.get(f.id)!] : []);
        st.restore = undefined;
        this.toast(bad.length === 1 ? "That fix didn't work on this shape — left it out" : `${bad.length} fixes didn't work on this shape — left them out`, "warn");
        this.commit("Undo failed fixes");
        return;
      }
    }
    st.issues = null; this.renderSupports();
    const ids = this.printableIds();
    let res: PrintIssue[] = [];
    try { res = await this.kernel.printIssues(ids, this.printState.maxAngle); } catch (e: any) { if (run === st.run) this.toast("Couldn't check the part: " + (e?.message ?? e), "error"); }
    if (run !== st.run || this.mode !== "supports") return;
    // biggest first (the panel groups them into fixable here and turn the part)
    st.issues = res.sort((a, b) => b.area - a.area);
    if (st.focus != null && st.focus >= res.length) st.focus = null;
    this.markSupports();
    this.renderSupports();
  }
  /**
   * The way to look at something that faces down: from where the view is now, dropped to a little under level (as
   * Print Check looks). What needs support is always underneath — from above, the spot shown was the top of the part.
   */
  private fromBelow(): Vec3 {
    const d = this.vp.viewDir(), flat = Math.hypot(d[0], d[1]);
    if (flat < 1e-3) return [1, -1.4, -0.35];
    return d[2] < -0.2 * flat ? d : [d[0], d[1], -0.3 * flat];
  }
  private markSupports() {
    const st = this.supState;
    st.label?.remove(); st.label = null;
    const it = st.focus != null ? st.issues?.[st.focus] : null;
    this.vp.setMarks(it ? it.faces.map((i) => ({ pick: { kind: "face", body: it.body, index: i, point: it.point } as Pick, color: "#2d8ee0", strong: true })) : []);
  }
  /** what each spot is called, why it needs support, and what its fix does */
  private supportText(it: PrintIssue): { title: string; text: string; action?: string; icon: string } {
    const u = this.doc.units;
    const fillets = this.filletsOn(it.body).length > 0;
    switch (it.kind) {
      case "hole": return { icon: "teardrop", title: `Sideways hole Ø${fmt(it.size, u)}`, text: "Its round top sags with nothing inside to hold it up. A teardrop gives it a pointed 45° roof that prints on its own.", action: "Teardrop" };
      case "ledge": return { icon: "chamfer", title: `Ledge ${fmt(it.size, u)} out`, text: "Nothing under it to build on. Filling the corner underneath at 45° lets it grow out of the wall below.", action: "Fill 45°" };
      case "bridge": {
        const n = it.fix?.kind === "pillar" ? it.fix.at.length : 0;
        return { icon: "supports", title: `Bridge ${fmt(it.size, u)} long`, text: n ? `Printers bridge about 10 mm cleanly; longer droops. ${n === 1 ? "A pillar under the middle splits it" : `${n} pillars under it split it`} into short spans that print across.` : "Printers bridge about 10 mm cleanly; longer droops. Narrow the gap, or turn the part.", action: n ? (n === 1 ? "Add pillar" : `Add ${n} pillars`) : undefined };
      }
      case "ceiling": return { icon: "overhang", title: "Flat overhang", text: it.fix?.kind === "slope" ? "A flat face over thin air, with no wall to grow from. A 45° slope under it builds up from below (with a post if it's high up)." : "A flat face over thin air. Turn the part so it faces up or sits on the bed.", action: it.fix?.kind === "slope" ? "Slope 45°" : "Turn…" };
      case "curved": return fillets
        ? { icon: "fillet", title: "Rounds underneath", text: "Rounded edges that face down droop. Chamfering just those — the same size, at 45° — prints clean; the rest stay round.", action: "Chamfer" }
        : { icon: "orient", title: "Curved underside", text: "Round faces underneath droop where they face down. Turn the part so they face up or sideways.", action: "Turn…" };
      case "roundEdge": return { icon: "fillet", title: "Rounded bottom edges", text: fillets ? "The lower half of a round near the bed flares out over nothing. Chamfering the rounds that face down — same size, at 45° — prints clean." : "The lower half of a round near the bed flares out over nothing. Lay it on a flat side, or cut a flat along the bottom.", action: fillets ? "Chamfer" : undefined };
      case "foot": return { icon: "chamfer", title: "First-layer flare", text: `The first layers squash out a little ("elephant's foot"). A ${fmt(it.size, u)} chamfer round the bottom keeps the edge true and helps it lift off the bed.`, action: "Chamfer bottom" };
    }
  }
  /** the fillet steps that shaped a body (before the end of the timeline) */
  private filletsOn(body: string): Feature[] {
    const end = this.doc.rollback ?? this.doc.features.length;
    return this.doc.features.slice(0, end).filter((f) => f.type === "fillet" && !f.suppressed && !(f as any).variable && (this.status.get(f.id)?.bodies?.includes(body) || (f as any).bodies?.includes(body) || (f as any).edges?.some((e: EdgeRef) => e.body === body) || (f as any).faces?.some((e: FaceRef) => e.body === body)));
  }
  /** which way is down when printed, as seen by a step: undoing the print orientations (and turns) after it */
  downAt(f: Feature): Vec3 {
    const end = this.doc.rollback ?? this.doc.features.length, i = this.doc.features.findIndex((g) => g.id === f.id);
    const later = (i < 0 ? [] : this.doc.features.slice(i + 1, end)).filter((g) => !g.suppressed && (g.type === "orient" || (g.type === "move" && !g.copy)));
    const rot = (v: Vec3, ax: Vec3, deg: number): Vec3 => {
      const a = (deg * Math.PI) / 180, l = Math.hypot(...ax) || 1, k: Vec3 = [ax[0] / l, ax[1] / l, ax[2] / l], c = Math.cos(a), sn = Math.sin(a);
      const kv = k[0] * v[0] + k[1] * v[1] + k[2] * v[2], cr: Vec3 = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
      return [v[0] * c + cr[0] * sn + k[0] * kv * (1 - c), v[1] * c + cr[1] * sn + k[1] * kv * (1 - c), v[2] * c + cr[2] * sn + k[2] * kv * (1 - c)];
    };
    let d: Vec3 = [0, 0, -1];
    const bodies = new Set<string>(this.status.get(f.id)?.bodies ?? []);
    for (const g of later.reverse()) {
      const gb = (g as any).bodies as string[];
      if (bodies.size && !gb.some((b) => bodies.has(b))) continue;
      let ang = 0;
      try { ang = evaluate(g.type === "orient" ? g.angle : (g as any).angle || "0", { units: "mm" }); } catch { /* */ }
      if (Math.abs(ang) < 1e-9) continue;
      const ax: Vec3 = g.type === "orient" ? g.axis : ((g as any).axis === "X" ? [1, 0, 0] : (g as any).axis === "Y" ? [0, 1, 0] : [0, 0, 1]);
      d = rot(d, ax, -ang);
    }
    return d.map((x) => +x.toFixed(9)) as Vec3;
  }
  /** the step a fix adds to the timeline (null for one that changes steps already there) */
  private supportFix(it: PrintIssue): Feature | null {
    const fx = it.fix; if (!fx) return null;
    const n = (t: string) => `${t} ${this.doc.features.filter((x) => x.name.startsWith(t)).length + 1}`;
    if (fx.kind === "teardrop") return { id: uid("f"), name: n("Teardrop"), type: "teardrop", faces: [fx.face], up: [0, 0, 1], angle: "45" } as Feature;
    if (fx.kind === "fill") return { id: uid("f"), name: "Fill under ledge", type: "chamfer", edges: fx.edges, faces: [], bodies: [], pickMode: "edges", distance: `${fx.distance}mm` } as Feature;
    if (fx.kind === "foot") return { id: uid("f"), name: "Elephant's foot chamfer", type: "chamfer", edges: [], faces: [fx.face], bodies: [], pickMode: "faces", distance: `${fx.distance}mm` } as Feature;
    if (fx.kind === "pillar") return { id: uid("f"), name: n(fx.at.length > 1 ? "Pillars" : "Pillar"), type: "printAid", kind: "pillar", face: fx.face, size: `${fx.size}mm`, at: fx.at } as Feature;
    if (fx.kind === "slope") return { id: uid("f"), name: n("Slope"), type: "printAid", kind: "slope", face: fx.face, size: "4mm" } as Feature;
    return null;
  }
  /** has a fix that can be done here (not just "turn the part") */
  private fixable(it: PrintIssue) {
    const k = it.fix?.kind;
    if (!k || k === "orient") return it.kind === "curved" && this.filletsOn(it.body).length > 0;
    if (k === "chamferRounds") return this.filletsOn(it.body).length > 0;
    return true;
  }
  private applySupportFixes(list: PrintIssue[]) {
    const fs = list.map((it) => this.supportFix(it)).filter(Boolean) as Feature[];
    // teardrops for several holes go in as one step
    const tds = fs.filter((f) => f.type === "teardrop") as any[];
    const steps = tds.length > 1 ? [{ ...tds[0], faces: tds.flatMap((t) => t.faces) }, ...fs.filter((f) => f.type !== "teardrop")] : fs;
    // rounds facing down: the fillet steps that made them chamfer those edges instead
    const changed: Feature[] = [];
    const st = this.supState;
    st.restore = new Map();
    for (const it of list) {
      if (!(it.kind === "roundEdge" || it.kind === "curved") || !this.fixable(it)) continue;
      for (const f of this.filletsOn(it.body)) {
        if ((f as any).chamferBelow || changed.includes(f)) continue;
        st.restore.set(f.id, JSON.parse(JSON.stringify(f)));
        (f as any).chamferBelow = this.downAt(f);
        changed.push(f);
      }
    }
    if (!steps.length && !changed.length) return;
    let at = this.doc.rollback ?? this.doc.features.length;
    for (const f of steps) { this.doc.features.splice(at++, 0, f); if (this.doc.rollback != null) this.doc.rollback++; }
    st.pending = [...steps, ...changed].map((f) => f.id);
    st.focus = null;
    const count = steps.length + changed.length;
    this.commit(count === 1 ? (steps[0]?.name ?? "Chamfer rounds underneath") : `${count} print fixes`);
    this.toast(count === 1 ? (steps[0] ? `Added ${steps[0].name} to the timeline` : `${changed[0].name} now chamfers its edges underneath`) : `${count} fixes made — undo takes them all back`);
  }
  private renderSupports() {
    if (this.mode !== "supports") return;
    const st = this.supState, panel = this.el.panel, u = this.doc.units;
    clear(panel);
    panel.append(h("header", { class: "panel-head" }, icon("supports", 20), h("h2", null, "Avoid supports"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.exitMode() }, icon("close", 20))));
    if (!st.issues) { panel.append(h("p", { class: "note" }, h("span", { class: "busy on", style: "display:inline-block;vertical-align:-3px;margin-right:8px" }), "Checking the part…")); return; }
    const all = st.issues.map((it, i) => ({ it, i }));
    const spots = all.filter((x) => x.it.kind !== "foot"), extras = all.filter((x) => x.it.kind === "foot");
    const here = spots.filter((x) => this.fixable(x.it)), turn = spots.filter((x) => !this.fixable(x.it));
    const many = new Set(st.issues.map((x) => x.body)).size > 1;
    const row = ({ it, i }: { it: PrintIssue; i: number }, fix: boolean) => {
      const t = this.supportText(it), on = st.focus === i;
      const act = fix && t.action ? h("button", { class: "chip primary", onclick: (e: Event) => { e.stopPropagation(); this.applySupportFixes([it]); } }, t.action) : null;
      return h("div", { class: "sup-row" + (on ? " on" : ""), role: "button", tabindex: "0", "aria-expanded": String(on),
        onclick: () => { st.focus = on ? null : i; this.markSupports(); this.renderSupports(); if (!on) this.vp.setView(this.fromBelow(), [0, 0, 1], true, it.point, Math.min(this.vp.distance, 90)); } },
        h("span", { class: "sup-icon" }, icon(t.icon, 18)),
        h("div", { class: "sup-text" }, h("strong", null, t.title), many ? h("span", { class: "sub" }, this.bodyName(it.body)) : null, on ? h("p", { class: "sup-why" }, t.text) : null),
        act);
    };
    if (!spots.length) panel.append(h("p", { class: "verdict ok" }, icon("check", 18), h("span", null, "Nothing needs support — it prints as it sits.")));
    else {
      const fixes = here.map((x) => x.it);
      const what = new Map<string, number>();
      for (const it of fixes) { const a = this.supportText(it).action ?? "Fix"; const k = a.replace(/^Add \d+ pillars$/, "Add pillar"); what.set(k, (what.get(k) ?? 0) + 1); }
      panel.append(h("div", { class: "sup-summary" },
        h("div", { class: "sup-count" }, h("b", null, String(spots.length)), h("span", null, spots.length === 1 ? "spot needs support" : "spots need support"), h("small", null, `as it sits now · steeper than ${this.printState.maxAngle}°`)),
        fixes.length ? h("button", { class: "btn primary sup-all", onclick: () => this.applySupportFixes(fixes) }, icon("magic", 18), fixes.length === spots.length ? (fixes.length === 1 ? "Fix it" : `Fix all ${fixes.length}`) : `Fix ${fixes.length} of them`) : null));
      if (here.length) panel.append(h("h3", { class: "browser-sub" }, "Fix here"), h("div", { class: "sup-list" }, ...here.map((x) => row(x, true))));
      if (turn.length) panel.append(
        h("div", { class: "sup-head" }, h("h3", { class: "browser-sub" }, "Turn the part for these"), h("button", { class: "chip", onclick: () => this.enterPrint() }, icon("orient", 16), "Print Check")),
        h("div", { class: "sup-list" }, ...turn.map((x) => row(x, false))));
    }
    if (extras.length) panel.append(h("h3", { class: "browser-sub" }, "Nice to have"), h("div", { class: "sup-list" }, ...extras.map((x) => row(x, true))));
    if (all.length) panel.append(h("p", { class: "note sm" }, `Tap a spot to see it and why. Each fix is a step on the timeline — undo it, or tap it there to change it. Bridges up to 10 ${u === "in" ? "mm (0.4 in)" : "mm"} print fine and aren't listed.`));
  }

  // ---------------------------------------------------------------- body actions
  deleteSelectionBodies() {
    const ids = this.selectedBodies(); if (!ids.length) return;
    const f: Feature = { id: uid("f"), name: `Delete ${ids.length > 1 ? ids.length + " bodies" : this.bodyName(ids[0])}`, type: "delete", bodies: ids };
    const at = this.doc.rollback ?? this.doc.features.length;
    this.doc.features.splice(at, 0, f);
    if (this.doc.rollback != null) this.doc.rollback++;
    this.selection = [];
    this.commit("Delete");
  }
  setBodyMeta(id: string, patch: Partial<BodyMeta>) {
    this.doc.bodies[id] = { ...(this.doc.bodies[id] ?? { name: id }), ...patch };
    this.commit("Body", false);
    this.vp.refreshVisuals((x) => this.bodyVisual(x));
    this.renderBrowser();
  }

  // ---------------------------------------------------------------- timeline actions
  /**
   * Move the end-of-timeline slider. Moving it isn't a change to the part, so it isn't an undo step (while rolled
   * back, undo / redo step the slider instead); it's saved, and later changes record where it was.
   */
  rollbackTo(i: number | null) {
    const next = i == null || i >= this.doc.features.length ? null : i;
    if (next !== (this.doc.rollback ?? null)) this.showOnNextResult = true; // the slider moved: keep the model at that point in view
    this.doc.rollback = next;
    this.settleRollback();
  }
  /** after the slider moved (dragged, tapped, stepped): remember it, save, rebuild — without an undo step */
  private settleRollback() {
    if (this.readOnly) { this.rebuild(); return; }
    this.doc.modified = Date.now();
    this.lastSnapshot = this.snap();
    this.scheduleSave(); this.renderTop();
    this.rebuild();
  }
  deleteFeature(f: Feature) {
    if (f.type === "construct") { this.deleteConstructs([f.id]); return; }
    if (f.type === "sketch") { this.deleteSketches([f.id]); return; }
    const i = this.doc.features.indexOf(f); if (i < 0) return;
    this.doc.features.splice(i, 1);
    if (this.doc.rollback != null && i < this.doc.rollback) this.doc.rollback--;
    this.commit("Delete " + f.name);
  }
  toggleSuppress(f: Feature) { f.suppressed = !f.suppressed; this.commit(f.suppressed ? "Suppress" : "Unsuppress"); }

  // ================================================================ 2D drawings (DXF / SVG)
  /** in a sketch: bring a DXF or SVG in at true size, as ordinary lines, arcs and splines */
  importDrawing() {
    if (this.mode !== "sketch" || this.readOnly) return;
    pickFile(".dxf,.svg,image/svg+xml", (file) => {
      if (!/\.(dxf|svg)$/i.test(file.name) && file.type !== "image/svg+xml") { this.toast("Pick a DXF or SVG drawing", "warn"); return; }
      void this.bringInDrawing(file);
    });
  }
  /** a DXF or SVG (picked, dropped or pasted) into the open sketch, at true size */
  private async bringInDrawing(file: File) {
    if (this.mode !== "sketch" || this.readOnly) return;
    if (file.size > 20e6) { this.toast("That drawing is over 20 MB — too big to bring in", "error"); return; }
    const svg = /\.svg$/i.test(file.name);
    let d;
    try { d = svg ? parseSVG(await file.text()) : parseDXF(await file.text()); }
    catch (e: any) { this.toast("Couldn't read that drawing: " + e.message, "error"); return; }
    let prims = d.prims.filter((p) => p.k !== "point" || d!.prims.length < 50);
    if (!prims.length) { this.toast("Nothing to bring in — no lines, arcs or curves in that file", "warn"); return; }
    let [lo, hi] = primsBox(prims);
    // the file doesn't say its units: ask, with the size each would give
    if (!d.unitsKnown) {
      const dims = [hi[0] - lo[0], hi[1] - lo[1]];
      const PX = 25.4 / 96;
      const choices = svg
        ? [{ label: "96 pixels to the inch", note: "Inkscape, Illustrator, browsers", scale: 1 }, { label: "72 pixels to the inch", note: "Cricut, older Illustrator", scale: 96 / 72 }, { label: "Millimetres", note: "one unit = 1 mm", scale: 1 / PX }]
        : [{ label: "Millimetres", scale: 1 }, { label: "Inches", scale: 25.4 }, { label: "Centimetres", scale: 10 }];
      const big = Math.max(...dims);
      const pick = svg ? 0 : big < 12 ? 1 : 0;
      const k = await askUnits("What units is this drawing in?", `${file.name} doesn't say. Pick the one that gives the size you expect:`, dims, choices, pick);
      if (k == null) return;
      if (k !== 1) { prims = prims.map((p) => scalePrim(p, k)); [lo, hi] = primsBox(prims); }
    }
    // where it lands: as drawn when it's near the sketch's origin (a DXF from CAD); otherwise centred on it
    const w = hi[0] - lo[0], hgt = hi[1] - lo[1];
    const near0 = lo[0] <= Math.max(w, 10) && hi[0] >= -Math.max(w, 10) && lo[1] <= Math.max(hgt, 10) && hi[1] >= -Math.max(hgt, 10);
    if (svg || !near0) prims = prims.map((p) => scalePrim(p, 1, [-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2]));
    if (prims.length > 4000) this.toast("That's a big drawing — this can take a moment…");
    this.sketcher.setTool("select");
    const n = this.sketcher.addDrawing(prims, `Import ${file.name}`);
    const u = this.doc.units;
    this.toast(`Brought in ${n} piece${n === 1 ? "" : "s"} — ${fmtBare(w, u)} × ${fmtBare(hgt, u)} ${u}${d.unitsKnown ? ` (the file is in ${d.unitName})` : ""}`);
    // frame what came in, looking at the sketch as you are
    const [a, b] = primsBox(prims), pl = this.sketcher.sk.plane;
    const box = new THREE.Box3().setFromPoints([[a[0], a[1]], [b[0], a[1]], [a[0], b[1]], [b[0], b[1]]].map(([x, y]) => new THREE.Vector3(...toWorld(pl, x, y))));
    requestAnimationFrame(() => this.vp.frameBox(box, { fill: 0.7 }));
  }

  // ================================================================ files dropped on the window, or pasted
  /**
   * Drag any file DadCAD reads onto the window, or paste one (a screenshot, a picture copied from a web page, an SVG
   * copied from a drawing program): a part opens, a model comes in, a picture goes to the photo tool to trace and a
   * drawing becomes sketch lines — in the open sketch, or a new one on the plane picked (else the top plane).
   */
  private wireDropAndPaste() {
    const label = h("span");
    const zone = h("div", { class: "drop-zone", "aria-hidden": "true" }, label);
    document.body.append(zone);
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    window.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (depth++ === 0) {
        // (only the kind of file is known until it's dropped, not its name)
        const types = Array.from(e.dataTransfer!.items ?? []).map((i) => i.type);
        const pic = types.some((t) => t.startsWith("image/") && !t.includes("svg")), svg = types.some((t) => t.includes("svg"));
        label.textContent = pic ? (this.mode === "sketch" ? "Drop to trace this picture" : "Drop to sketch over this picture") : svg ? "Drop to draw it in a sketch" : "Drop to bring it in";
        zone.classList.add("on");
      }
    });
    window.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = "copy"; });
    window.addEventListener("dragleave", (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; zone.classList.remove("on"); } });
    window.addEventListener("drop", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0; zone.classList.remove("on");
      const files = Array.from(e.dataTransfer!.files);
      if (files.length) void this.takeFiles(files);
    });
    document.addEventListener("paste", (e) => {
      // (a size being typed, or a window open, keeps paste for itself)
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, [contenteditable]") || document.querySelector(".modal")) return;
      const dt = e.clipboardData; if (!dt) return;
      const files = Array.from(dt.files);
      if (!files.length) for (const it of Array.from(dt.items)) if (it.kind === "file") { const f = it.getAsFile(); if (f) files.push(f); }
      if (files.length) { e.preventDefault(); void this.takeFiles(files); return; }
      // an SVG copied from a drawing program arrives as text
      const text = dt.getData("image/svg+xml") || dt.getData("text/plain");
      if (/<svg[\s>]/i.test(text)) { e.preventDefault(); void this.takeFiles([new File([text], "Pasted drawing.svg", { type: "image/svg+xml" })]); }
    });
  }
  /** the start screen's Trace a photo: a sketch on the top plane with the photo tool open, asking for the picture */
  tracePhoto() {
    if (this.readOnly || this.mode !== "model") return;
    this.createSketch(this.selectedPlane() ?? { ...STD_PLANES.XY });
    this.pickSkTool("photo");
  }
  /** files dropped or pasted, each to where it belongs */
  async takeFiles(files: File[]) {
    const f = files[0];
    if (files.length > 1) this.toast(`One file at a time — bringing in ${f.name}`, "info");
    const kind = fileKind(f);
    if (kind === "other") { this.toast(`DadCAD doesn't open ${f.name.includes(".") ? `.${f.name.split(".").pop()} files` : "that"}: models (STL, 3MF, OBJ, STEP, SCAD), parts (.dadcad), pictures and drawings (SVG, DXF)`, "warn"); return; }
    if (kind === "model") { await this.openFile(f); return; }
    if (this.readOnly) { this.toast("This part is shared with you to look at — copy it to your parts to change it", "info"); return; }
    // a picture or a drawing goes in a sketch: the open one, or a new one on the plane picked (else the top plane)
    if (this.mode !== "sketch") {
      if (this.mode !== "model") { this.toast("Finish what's open first, then drop it again", "info"); return; }
      const pl = this.selectedPlane();
      this.createSketch(pl ?? { ...STD_PLANES.XY });
      // (the photo tool says what to do with a picture: a drawing only needs to say where it went)
      if (!pl && kind === "drawing") this.toast("Sketching on the top plane");
    }
    if (kind === "picture") { this.sketcher.photo.withFile = f; this.pickSkTool("photo"); }
    else await this.bringInDrawing(f);
  }
  /** a flat face's outline (outer edge and holes) as a DXF or SVG */
  private async exportFaceOutline(p: Extract<Pick, { kind: "face" }>) {
    const prims = await this.kernel.faceOutline(p.body, p.index);
    if (!prims?.length) { this.toast("Couldn't trace that face", "error"); return; }
    const [lo] = primsBox(prims);
    this.exportDrawing(prims.map((q) => scalePrim(q, 1, [-lo[0], -lo[1]])), `${this.bodyName(p.body)} face`, true);
  }
  /** save 2D geometry as DXF (laser, CNC, CAD) or SVG (Cricut, Silhouette, Inkscape) */
  exportDrawing(prims: VPrim[], name: string, face: boolean) {
    if (!prims.length) { this.toast("Nothing drawn to export (construction lines aren't included)", "info"); return; }
    const [lo, hi] = primsBox(prims), u = this.doc.units;
    const base = safeName(`${this.doc.name} ${name}`);
    const save = (kind: "dxf" | "svg" | "svgFill") => {
      if (kind === "dxf") downloadBlob(toDXF(prims), `${base}.dxf`, "image/vnd.dxf");
      else downloadBlob(toSVG(prims, { fill: kind === "svgFill" }), `${base}.svg`, "image/svg+xml");
      this.closeModal();
    };
    this.modal(`Export ${face ? "face outline" : "sketch"}`, h("div", null,
      h("p", { class: "note" }, `${fmtBare(hi[0] - lo[0], u)} × ${fmtBare(hi[1] - lo[1], u)} ${u}, at true size${face ? ", seen from outside the face" : ""}.`),
      h("div", { class: "export-grid" },
        exportCard("DXF", "For laser cutters, CNC routers and other CAD programs.", () => save("dxf")),
        exportCard("SVG outline", "Cut lines for Cricut, Silhouette, Glowforge or Inkscape.", () => save("svg")),
        exportCard("SVG filled", "A solid shape with its holes cut out — vinyl, stickers, stencils.", () => save("svgFill")))));
  }

  // ================================================================ files
  private lastExportIds: string[] = [];
  async exportDialog() {
    const ids = this.printableIds();
    const refs = this.bodyIds().filter((id) => this.bodyVisual(id).visible && this.isReference(id));
    if (!ids.length) { this.toast(refs.length ? "Only reference bodies here — they're never exported. Make a body to print." : "Nothing to export yet — make a body first"); return; }
    const picked = this.selectedBodies().filter((id) => ids.includes(id));
    let chosen = new Set(picked.length ? picked : ids);
    let quality: "draft" | "normal" | "fine" = "normal";
    // (where it goes: a download, or — where the device can hand files to other apps — the share sheet: the slicer
    // app, AirDrop, Files)
    const canShare = canShareFiles();
    let via: "download" | "share" = canShare && this.settings.exportVia === "share" ? "share" : "download";
    const go = async (fmtName: "stl" | "3mf" | "step" | "dadcad", checked = false) => {
      const list = [...chosen];
      this.lastExportIds = list;
      // a short checklist first (print formats): straight through when it all passes
      if (!checked && (fmtName === "stl" || fmtName === "3mf") && this.settings.preflight !== false) {
        const items = await this.preflight(list);
        if (items.some((i) => !i.ok)) { this.preflightDialog(items, () => go(fmtName, true), render); return; }
      }
      const base = safeName(this.doc.name);
      try {
        if (fmtName !== "dadcad") {
          await this.bumpStamp();
          // threads and knurls the view only drew are built for real now (it can take a while, more on a phone)
          if (this.lastResult?.bodies.some((b) => b.cosmetic?.length)) this.toast("Building the threads and knurling in full for export — this can take a little while…");
          const tc = fmtName === "stl" || fmtName === "3mf" ? this.threadAdjust() : 0;
          const prep = await this.kernel.prepareExport(tc);
          if (prep.problems.length) {
            const names = prep.problems.map((p) => this.feature(p.id)?.name ?? "A step").join(", ");
            this.toast(`${names} didn't work with full-detail threads (${prep.problems[0].error}) — check the exported file`, "warn");
          }
        }
        // (true once the file waits on the "Ready to send" dialog: that dialog has taken the Export dialog's place)
        let sending = false;
        if (fmtName === "dadcad") { sending = await this.deliver(JSON.stringify(this.doc), `${base}.dadcad`, "application/json", via); }
        else if (fmtName === "step") {
          const buf = await this.kernel.exportSTEP(list.map((id) => ({ id, name: this.bodyName(id), color: this.bodyColor(id) })));
          sending = await this.deliver(buf, `${base}.step`, "model/step", via);
        } else {
          this.toast("Meshing for export…");
          const fit = this.settings.fit;
          let comp = 0;
          if (fit?.on) { try { comp = evaluate(fit.holes, { units: "mm" }); } catch { comp = 0; } }
          const tc = this.threadAdjust();
          const meshes = await this.kernel.exportMesh(list, quality, comp > 0 ? comp : 0, tc);
          if (fit?.on && (comp > 0 || tc > 0)) {
            const n = meshes.reduce((k, m) => k + (m.widened ?? 0), 0);
            const tn = tc > 0 ? this.threadCount() : 0;
            const parts = [n ? `${n} round hole${n === 1 ? "" : "s"} by ${trimNum(comp, 3)} mm` : "", tn ? `${tn} thread${tn === 1 ? "" : "s"} by ${trimNum(tc, 3)} mm a side` : ""].filter(Boolean);
            this.toast(parts.length ? `Adjusted for your printer: ${parts.join(", ")} (the design keeps its true sizes)` : "Nothing to adjust for your printer — no round holes or threads");
          }
          let thumbUrl: string | undefined;
          try { thumbUrl = this.vp.renderThumbnail(160, 160, "image/webp") ?? undefined; } catch { /* optional */ }
          if (fmtName === "stl") sending = await this.deliver(toSTL(meshes), `${base}.stl`, "model/stl", via);
          else {
            let thumb: Uint8Array | undefined;
            try { const t = this.vp.renderThumbnail(256, 256, "image/png"); if (t) thumb = dataUrlBytes(t); } catch { /* optional */ }
            const pauses = this.pausePlan().map((p) => ({ z: p.printZ, note: `Insert: ${p.names.join(", ")}` }));
            sending = await this.deliver(to3MF(meshes, meshes.map((m) => this.bodyName(m.id)), meshes.map((m) => this.bodyColor(m.id)), thumb, pauses) as Uint8Array<ArrayBuffer>, `${base}.3mf`, "model/3mf", via);
            if (pauses.length) this.toast(`${pauses.length} pause${pauses.length === 1 ? "" : "s"} written for PrusaSlicer — open the 3MF as a project`);
            const pal = printColors(meshes, meshes.map((m) => this.bodyColor(m.id)));
            if (pal.length > 1 && !pauses.length) this.toast(`${pal.length} colours, painted onto filaments 1–${pal.length} in the order shown`);
          }
          // (a printed version: the part as it went to the printer, to come back to — "which one did I print on Tuesday?")
          if (!this.readOnly) {
            recordPrint(this.doc, { at: Date.now(), format: fmtName, note: "", thumbnail: thumbUrl, bodies: list.map((id) => this.bodyName(id)), revision: this.doc.revision });
            this.scheduleSave();
          }
        }
        // a download is done; a share waits on its own dialog's Share button (closing here closed that dialog the moment
        // it opened, so a STEP or .dadcad sent with Share never went anywhere — v0.23.0)
        if (!sending) this.closeModal();
      } catch (e: any) { this.toast("Export failed: " + e.message, "error"); }
    };
    const render = () => {
      // the formats first (most exports are one tap), the options after them
      const body = h("div", null,
        h("div", { class: "export-grid" },
          exportCard("3MF", "Best for slicers — keeps each body as its own part, with colours.", () => go("3mf")),
          exportCard("STL", "Works with every slicer and printer.", () => go("stl")),
          exportCard("STEP", "Exact geometry for other CAD tools (Fusion, FreeCAD, Onshape).", () => go("step")),
          exportCard("DadCAD", "The full editable project file, timeline and all.", () => go("dadcad"))),
        h("div", { class: "field" }, h("div", { class: "field-label" }, "Bodies"),
          h("div", { class: "chips" }, ...ids.map((id) => h("button", { class: "chip" + (chosen.has(id) ? " on" : ""), onclick: () => { chosen.has(id) ? chosen.delete(id) : chosen.add(id); if (!chosen.size) chosen.add(id); render(); } }, h("i", { class: "swatch", style: { background: this.bodyColor(id) } }), this.bodyName(id)))),
          refs.length ? h("p", { class: "note" }, `Reference bodies aren't exported: ${refs.map((id) => this.bodyName(id)).join(", ")}.`) : null),
        canShare ? h("div", { class: "field" }, h("div", { class: "field-label" }, "Send it"),
          h("div", { class: "segmented" }, ...([["download", "Download"], ["share", "Share…"]] as const).map(([k, label]) => h("button", { class: "seg" + (via === k ? " on" : ""), onclick: () => { via = k; this.settings.exportVia = k; this.saveSettings(); render(); } }, label))),
          h("p", { class: "note" }, via === "share" ? "Opens your device's share sheet: send it straight to your slicer app, AirDrop it, or save it to Files." : "Saved to your downloads.")) : null,
        h("div", { class: "field" }, h("div", { class: "field-label" }, "Mesh quality (STL / 3MF)"),
          h("div", { class: "segmented" }, ...(["draft", "normal", "fine"] as const).map((q) => h("button", { class: "seg" + (quality === q ? " on" : ""), onclick: () => { quality = q; render(); } }, q[0].toUpperCase() + q.slice(1))))),
        this.fitField(render),
        this.pauseField(render),
        this.colorsField([...chosen]));
      this.modal("Export", body, true);
    };
    render();
  }
  /**
   * Hand a finished file over: downloaded, or offered to the share sheet. Sharing needs a fresh tap (a browser only lets
   * a tap open the share sheet, and building the file can take longer than that tap lasts), so the file comes back as a
   * Share button to press — with Download beside it if the share sheet won't take it. True when the file is waiting on
   * that dialog (it has taken the place of whatever dialog was open); false when it was downloaded straight away.
   */
  async deliver(data: BlobPart, name: string, type: string, via: "download" | "share"): Promise<boolean> {
    const file = new File([data instanceof Blob ? data : new Blob([data], { type })], name, { type });
    // (some types the share sheet won't take — asked about this very file, not just any 3MF)
    let shareable = false;
    try { shareable = via === "share" && canShareFiles() && navigator.canShare({ files: [file] }); } catch { shareable = false; }
    if (!shareable) { downloadBlob(file, name, type); return false; }
    const share = async () => {
      try { await navigator.share({ files: [file], title: name }); this.closeModal(); }
      catch (e: any) { if (e?.name !== "AbortError") { this.toast("Couldn't share that here — downloading it instead", "warn"); downloadBlob(file, name, type); this.closeModal(); } }
    };
    this.modal("Ready to send", h("div", null,
      h("p", { class: "muted" }, `${name} is ready. Tap Share to send it to your slicer app, AirDrop or Files.`),
      h("div", { class: "row-actions end" },
        h("button", { class: "btn", onclick: () => { downloadBlob(file, name, type); this.closeModal(); } }, icon("download", 18), "Download"),
        h("button", { class: "btn primary", onclick: () => void share() }, icon("share", 18), "Share…"))));
    return true;
  }
  /** Printed versions: each STL / 3MF export, newest first — a note, open a copy, or go back to it */
  printsDialog() {
    const list = this.doc.prints ?? [];
    const when = (t: number) => new Date(t).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const body = h("div", { class: "prints" },
      list.length ? null : h("p", { class: "muted" }, "Nothing printed yet. Each time you export an STL or 3MF, the part as it was is kept here, with a note you can add (\"too tight\", \"perfect\")."),
      ...list.map((p, i) => {
        const note = h("input", { class: "input print-note", value: p.note, placeholder: "Add a note — how did it print?", "aria-label": "Note",
          onchange: (e: Event) => { p.note = (e.target as HTMLInputElement).value.trim(); this.scheduleSave(); } }) as HTMLInputElement;
        return h("div", { class: "print-row" },
          p.thumbnail ? h("img", { class: "print-thumb", src: p.thumbnail, alt: "" }) : h("div", { class: "print-thumb" }),
          h("div", { class: "print-info" },
            h("strong", null, `${when(p.at)} · ${p.format.toUpperCase()}${p.revision ? ` · rev ${p.revision}` : ""}${i === 0 ? " · latest" : ""}`),
            h("span", { class: "muted" }, p.bodies.join(", ")),
            note),
          h("div", { class: "print-actions" },
            h("button", { class: "btn small", title: "Open this version as a new part, leaving this one as it is", onclick: () => void this.openPrintCopy(p) }, "Open a copy"),
            h("button", { class: "btn small", disabled: this.readOnly, title: "Put the part back as it was then (one undo brings it back)", onclick: () => this.restorePrint(p) }, "Go back to this")));
      }));
    this.modal("Printed versions", body, true);
  }
  private restorePrint(p: PrintVersion) {
    const s = unpackSnapshot(p.snap, this.doc.printBlobs ?? {});
    Object.assign(this.doc, s);
    this.closeModal();
    this.commit("Go back to a printed version");
    this.toast(`Back to the version printed ${new Date(p.at).toLocaleDateString()} — Undo puts it back`);
  }
  private async openPrintCopy(p: PrintVersion) {
    const s = unpackSnapshot(p.snap, this.doc.printBlobs ?? {});
    const d = newDoc(`${this.doc.name} (printed ${new Date(p.at).toLocaleDateString()})`, s.units);
    Object.assign(d, s);
    if (this.doc.assets) d.assets = { ...this.doc.assets };
    await this.store.save(d);
    this.closeModal();
    this.loadDoc(d);
    this.toast(`Opened a copy: ${d.name}`);
  }
  /** the printer's build volume (mm), from Settings */
  bedSize(): [number, number, number] {
    const v = String(this.settings.bed ?? "").split(/[x×*, ]+/).map(Number).filter((n) => n > 0);
    return v.length === 3 ? (v as [number, number, number]) : [256, 256, 256];
  }
  /**
   * Export preflight: the few things that most often spoil a first print, checked on the bodies being exported. Each
   * comes back passed or not; a failed one has a line saying what's wrong and, where there's one, a Fix.
   */
  private async preflight(ids: string[]): Promise<PreflightItem[]> {
    const out: PreflightItem[] = [];
    const u = this.doc.units;
    const meshes = (this.lastResult?.bodies ?? []).filter((b) => ids.includes(b.id));
    const names = (l: string[]) => l.map((id) => this.bodyName(id)).join(", ");
    const fixAndClose = (run: () => void) => () => { this.closeModal(); run(); };
    // 1. closed, valid solids
    try {
      const r = await this.kernel.solidCheck(ids);
      const bad = r.filter((x) => x.open || x.invalid).map((x) => x.id);
      out.push(bad.length
        ? { key: "solid", ok: false, title: "Not a closed solid", text: `${names(bad)} ${bad.length === 1 ? "has" : "have"} gaps or faults in ${bad.length === 1 ? "its" : "their"} surface — a slicer can't always tell inside from out, and may skip parts of it.`, fix: { label: "Show me", run: fixAndClose(() => { this.selection = bad.map((id) => ({ kind: "body", body: id, point: [0, 0, 0] }) as any); this.updateSelectionHighlight(); this.renderContext(); }) } }
        : { key: "solid", ok: true, title: "Closed solid" + (ids.length > 1 ? "s" : "") });
      // joined along a line only: there's nothing there to print
      const slim = r.filter((x) => x.touching.length);
      if (slim.length) {
        const at = slim.flatMap((x) => x.touching), n = at.length;
        out.push({ key: "touching", ok: false, title: "Only just touching", text: `${names(slim.map((x) => x.id))} ${n === 1 ? "is joined along a line in one place" : `is joined along lines in ${n} places`}, with no thickness there — it will come apart in the print. Move the two sides into each other by 0.2 mm or more, or leave a gap.`,
          fix: { label: "Show me", run: fixAndClose(() => {
            const near = new THREE.Box3().setFromPoints(at.map((p) => new THREE.Vector3(...p))).expandByScalar(4);
            this.selection = slim.map((x) => ({ kind: "body", body: x.id, point: at[0] }) as any); this.updateSelectionHighlight(); this.renderContext();
            this.vp.frameBox(near, { fill: 0.5 });
          }) } });
      }
    } catch { /* skip the check */ }
    // 2. bodies overlapping each other
    if (ids.length > 1) {
      try {
        const r = (await this.kernel.interference(ids)).filter((x) => x.volume > 0.01);
        if (r.length) {
          const p = r[0];
          out.push({ key: "overlap", ok: false, title: "Bodies overlap", text: `${this.bodyName(p.a)} and ${this.bodyName(p.b)} share ${fmtVolume(p.volume, u)}${r.length > 1 ? ` (and ${r.length - 1} more pair${r.length > 2 ? "s" : ""})` : ""}. Slicers print overlapping bodies over each other — join them into one.`,
            fix: { label: "Join them", run: fixAndClose(() => this.insertFeatures([{ id: uid("f"), name: `Join ${this.bodyName(p.b)}`, type: "combine", target: p.a, tools: [p.b], op: "join", keepTools: false } as Feature], "Join")) } });
        } else out.push({ key: "overlap", ok: true, title: "No overlapping bodies" });
      } catch { /* */ }
    }
    // 3. size: a part a few millimetres across was probably drawn in inches
    const box = meshes.length ? meshes.map((m) => m.bbox).reduce((a, b) => [[Math.min(a[0][0], b[0][0]), Math.min(a[0][1], b[0][1]), Math.min(a[0][2], b[0][2])], [Math.max(a[1][0], b[1][0]), Math.max(a[1][1], b[1][1]), Math.max(a[1][2], b[1][2])]] as [Vec3, Vec3]) : null;
    if (box) {
      const dims = [0, 1, 2].map((k) => box[1][k] - box[0][k]);
      const big = Math.max(...dims);
      if (big < 6) out.push({ key: "size", ok: false, title: "Very small", text: `The whole thing is only ${fmt(big, u)} across. If it was drawn in inches, it's 25.4 times too small.`,
        fix: { label: "Scale ×25.4", run: fixAndClose(() => this.insertFeatures([{ id: uid("f"), name: "Scale to mm", type: "scale", bodies: ids, factor: "25.4", about: "base" } as Feature], "Scale")) } });
      else out.push({ key: "size", ok: true, title: `Size ${dims.map((d) => fmtBare(d, u)).join(" × ")} ${u}` });
      // 4. fits the bed (any way round on the plate)
      const [bx, by, bz] = this.bedSize();
      const fits = (m: { bbox: [Vec3, Vec3] }) => { const w = m.bbox[1][0] - m.bbox[0][0], d = m.bbox[1][1] - m.bbox[0][1], hh = m.bbox[1][2] - m.bbox[0][2]; return hh <= bz + 1e-6 && ((w <= bx + 1e-6 && d <= by + 1e-6) || (w <= by + 1e-6 && d <= bx + 1e-6)); };
      const tooBig = meshes.filter((m) => !fits(m)).map((m) => m.id);
      out.push(tooBig.length
        ? { key: "bed", ok: false, title: "Bigger than the bed", text: `${names(tooBig)} won't fit a ${bx} × ${by} × ${bz} mm bed (set yours below). Cut it into pieces that do.`, fix: { label: "Fit to bed", run: fixAndClose(() => this.startFeature("split", { body: tooBig[0], fitBed: true } as any)) } }
        : { key: "bed", ok: true, title: `Fits a ${bx} × ${by} × ${bz} mm bed` });
    }
    // 5. walls too thin for the nozzle
    try {
      const noz = this.nozzle();
      const r = measureThin(meshes, noz);
      out.push(r.area.tooThin > 0.5
        ? { key: "thin", ok: false, title: "Walls thinner than the nozzle", text: `About ${fmtArea(r.area.tooThin, u)} of wall is under ${noz} mm — too thin to print. Thicken it, or check with a smaller nozzle.`, fix: { label: "Show me", run: fixAndClose(() => this.enterThin()) } }
        : { key: "thin", ok: true, title: "Walls thick enough for a " + noz + " mm nozzle" });
    } catch { /* */ }
    // 6. needs supports where it sits
    try {
      const st = analyzePrint(meshes, [0, 0, -1], this.printState.maxAngle);
      const pct = st.totalArea ? (st.overhangArea / st.totalArea) * 100 : 0;
      out.push(pct >= 0.5
        ? { key: "supports", ok: false, title: "Needs supports", text: `About ${fmtArea(st.overhangArea, u)} overhangs as it sits. Fine if you'll use supports; or fix the spots, or turn it over.`, fix: { label: "Avoid supports…", run: fixAndClose(() => this.enterSupports()) } }
        : { key: "supports", ok: true, title: "Prints without supports" });
    } catch { /* */ }
    // 7. text too small to print
    const ti = this.textIssues();
    if (this.activeFeatures().some((f) => f.type === "text" && !f.suppressed)) {
      out.push(ti.length
        ? { key: "text", ok: false, title: "Small text", text: `${ti[0].f.name}: ${ti[0].msg}${ti.length > 1 ? ` (and ${ti.length - 1} more)` : ""}`, fix: ti[0].fix ? { label: ti[0].fix.label, run: fixAndClose(ti[0].fix.run) } : { label: "Edit it", run: fixAndClose(() => this.editFeature(ti[0].f)) } }
        : { key: "text", ok: true, title: "Text big enough to print" });
    }
    return out;
  }
  private preflightDialog(items: PreflightItem[], exportAnyway: () => void, back: () => void) {
    const bad = items.filter((i) => !i.ok), good = items.filter((i) => i.ok);
    const body = h("div", { class: "preflight" },
      h("ul", { class: "pf-list" },
        ...bad.map((i) => h("li", { class: "pf-item bad" }, icon("warning", 18), h("div", null, h("strong", null, i.title), h("span", null, i.text ?? "")),
          i.fix ? h("button", { class: "chip primary", onclick: i.fix.run }, i.fix.label) : null)),
        ...good.map((i) => h("li", { class: "pf-item ok" }, icon("check", 18), h("div", null, h("strong", null, i.title))))),
      h("div", { class: "group pf-bed" }, this.bedPicker(async () => this.preflightDialog(await this.preflight(this.lastExportIds), exportAnyway, back))),
      h("button", { class: "toggle-row" + (this.settings.preflight !== false ? " on" : ""), role: "switch", "aria-checked": String(this.settings.preflight !== false),
        onclick: (e: Event) => { this.settings.preflight = this.settings.preflight === false; this.saveSettings(); const b = e.currentTarget as HTMLElement; b.classList.toggle("on", this.settings.preflight); b.setAttribute("aria-checked", String(this.settings.preflight)); } },
        h("span", { class: "toggle-text" }, h("span", null, "Check before every export"), h("small", null, "Turn off to export straight away")), h("span", { class: "switch" }, h("span", { class: "knob" }))),
      h("div", { class: "row-actions end" },
        h("button", { class: "btn ghost", onclick: back }, "Back"),
        h("button", { class: "btn primary", onclick: exportAnyway }, "Export anyway")));
    this.modal(bad.length === 1 ? "One thing to check" : `${bad.length} things to check`, body);
  }
  /**
   * A part with a version stamp: exporting it after it's changed moves it to the next revision, dated today (the
   * stamp is rebuilt before the file is made). Exporting the same design again keeps its revision.
   */
  private async bumpStamp() {
    if (!this.activeFeatures().some((f) => f.type === "text" && f.stamp && !f.suppressed)) return;
    const key = hashText(JSON.stringify({ f: this.doc.features, p: this.doc.params, u: this.doc.units }, (k, v) => (k === "name" || k === "underlay" || k === "visible" ? undefined : v)));
    if (this.doc.revision && this.doc.stampKey === key) return;
    this.doc.revision = (this.doc.revision ?? 0) + 1;
    this.doc.stampDate = stampToday();
    this.doc.stampKey = key;
    this.doc.modified = Date.now(); this.scheduleSave();
    this.lastSnapshot = this.snap();
    await this.rebuild();
    this.toast(`Stamped revision ${this.doc.revision}`);
  }
  /**
   * Embedded parts: where the print pauses — before the first layer that starts at or above each pocket's top (so
   * the pocket is printed right up to its top first), for the layer height you print at. Pockets at one height share
   * a pause.
   */
  pausePlan(): { printZ: number; top: number; names: string[]; covered: boolean }[] {
    const lh = (() => { const v = +(this.settings.layer ?? 0.2); return v > 0 ? v : 0.2; })();
    const ids = new Set(this.printableIds());
    const partTop = Math.max(-Infinity, ...(this.lastResult?.bodies ?? []).filter((b) => ids.has(b.id)).map((b) => b.bbox[1][2]));
    const out = new Map<number, { printZ: number; top: number; names: string[]; covered: boolean }>();
    for (const p of this.lastResult?.pauses ?? []) {
      const f = this.feature(p.id); if (!f || f.suppressed) continue;
      const printZ = +((Math.ceil(p.z / lh - 1e-6) + 1) * lh).toFixed(3);
      const e = out.get(printZ) ?? { printZ, top: p.z, names: [], covered: p.z < partTop - 1e-3 };
      e.names.push(f.name); out.set(printZ, e);
    }
    return [...out.values()].sort((a, b) => a.printZ - b.printZ);
  }
  private pauseField(redraw: () => void): HTMLElement | null {
    const plan = this.pausePlan();
    if (!plan.length) return null;
    const lh = this.settings.layer ?? "0.2";
    const heights = ["0.08", "0.12", "0.16", "0.2", "0.24", "0.28"];
    const fmtZ = (z: number) => `${trimNum(z, 3)} mm`;
    return h("div", { class: "field pause-field" },
      h("div", { class: "field-label" }, "Pauses for embedded parts"),
      h("div", { class: "field-label sub" }, "Layer height", h("span", { class: "unit" }, "mm")),
      h("div", { class: "segmented" }, ...heights.map((x) => h("button", { class: "seg" + (lh === x ? " on" : ""), onclick: () => { this.settings.layer = x; this.saveSettings(); redraw(); } }, x))),
      h("ul", { class: "pause-list" }, ...plan.map((p) => h("li", null,
        h("strong", null, `Pause before the layer at ${fmtZ(p.printZ)}`),
        h("span", { class: "sub" }, `${p.names.join(", ")} — pocket top ${fmtZ(p.top)}`),
        p.covered ? null : h("span", { class: "warn-text" }, "Nothing is printed over this pocket yet, so it won't be sealed in.")))),
      h("p", { class: "note" }, "3MF: written into the file for PrusaSlicer — open it as a project and the pauses come with it. Bambu Studio and OrcaSlicer only read pauses from their own project files: add one at each height above (right-click the layer slider). STL files can't carry pauses."));
  }
  /**
   * Export: make up for the printer printing holes small. Off, a single switch; on, what it does and how much —
   * every round hole in the STL / 3MF is widened by that much on its diameter (the design keeps its true sizes).
   */
  /** extra clearance per side for every thread in an adjusted export (0 when the adjustment is off) */
  private threadAdjust(): number {
    const fit = this.settings.fit;
    if (!fit?.on) return 0;
    try { const v = evaluate(fit.threads || "0", { units: "mm" }); return v > 0 ? v : 0; } catch { return 0; }
  }
  /** threads built in the part: Thread steps and tapped holes, up to the end of the timeline */
  private threadCount(): number {
    const end = this.doc.rollback ?? this.doc.features.length;
    return this.doc.features.slice(0, end).filter((f) => !f.suppressed && (f.type === "thread" || (f.type === "hole" && f.tapped))).length;
  }
  private fitField(redraw: () => void): HTMLElement {
    const fit = (this.settings.fit ??= { on: false, holes: "0.2", threads: "0" });
    fit.threads ??= "0";
    const sw = h("button", { class: "toggle-row" + (fit.on ? " on" : ""), role: "switch", "aria-checked": String(fit.on), onclick: () => { fit.on = !fit.on; this.saveSettings(); redraw(); } },
      h("span", { class: "toggle-text" }, "Automatically Adjust Tolerances for My Printer", h("small", null, "STL and 3MF")), h("span", { class: "switch" }, h("span", { class: "knob" })));
    if (!fit.on) return h("div", { class: "field fit-field" }, sw);
    const valid = (s: string) => { try { const v = evaluate(s, { units: "mm" }); return v >= 0 && v <= 2; } catch { return false; } };
    const holes = numBox({ value: fit.holes, label: "Tolerance Adjustment", kind: "len", units: "mm", valid, onDone: (s) => { if (valid(s)) { fit.holes = s; this.saveSettings(); } else holes.set(fit.holes); } });
    const tvalid = (s: string) => { try { const v = evaluate(s, { units: "mm" }); return v >= 0 && v <= 1; } catch { return false; } };
    const threads = numBox({ value: fit.threads, label: "Thread Tolerance Adjustment", kind: "len", units: "mm", valid: tvalid, onDone: (s) => { if (tvalid(s)) { fit.threads = s; this.saveSettings(); } else threads.set(fit.threads ?? "0"); } });
    const n = this.threadCount();
    return h("div", { class: "field fit-field" }, sw,
      h("p", { class: "note" }, "Printed holes and threads come out a little tight. The exported file is adjusted to make up for it — your design keeps its true sizes, and STEP files are left exact."),
      h("label", { class: "fit-row" }, h("span", { class: "fit-label" }, "Tolerance Adjustment", h("small", null, "round holes, added to the diameter")), holes, h("span", { class: "unit" }, "mm")),
      h("label", { class: "fit-row" }, h("span", { class: "fit-label" }, "Thread Tolerance Adjustment", h("small", null, n ? `per side, added to the clearance of ${n === 1 ? "the part's thread" : `all ${n} threads`}` : "per side, added to each thread's clearance (none in this part)")), threads, h("span", { class: "unit" }, "mm")),
      h("p", { class: "note sm" }, "Print a test hole and a test bolt and nut, measure, and put the difference here: 0.1–0.3 mm on holes and 0.05–0.1 mm a side on threads is typical. Threads already carry their own clearance from the Thread tool; this adds to it for this printer."));
  }
  /**
   * An OpenSCAD file: run here first (so a file that uses what DadCAD can't make is turned away with the reasons,
   * before anything changes), then put in as a step that keeps the source and its Customizer values.
   */
  private async importScad(src: string, fileName: string, openNew: (() => Promise<void>) | null) {
    let params: ReturnType<typeof scadParams>;
    try {
      params = scadParams(src);
      const res = runScad(src, {});
      if (!res.csg) { this.toast(`${fileName} runs, but makes nothing solid`, "warn"); return; }
    } catch (e: any) {
      if (e instanceof ScadUnsupported) { this.scadUnsupported(fileName, e.items); return; }
      this.toast(`Couldn't run ${fileName}: ${e?.message ?? e}`, "error");
      return;
    }
    const vars: Record<string, string> = {}, opts: Record<string, boolean | string | number[]> = {};
    for (const p of params) {
      if (typeof p.value === "number") vars[p.name] = trimNum(p.value, 6);
      else opts[p.name] = p.value;
    }
    const name = fileName.replace(/\.scad$/i, "");
    if (openNew) await openNew();
    this.insertFeatures([{ id: uid("f"), name, type: "scad", fileName, source: src, vars, opts } as Feature], "Import");
    const n = params.length;
    this.toast(n ? `Imported ${name} — tap its step to change its ${n} setting${n === 1 ? "" : "s"}` : `Imported ${name}`);
  }
  /** what in an OpenSCAD file DadCAD can't make, and where */
  private scadUnsupported(fileName: string, items: { what: string; line: number }[]) {
    const by = new Map<string, number[]>();
    for (const it of items) { const l = by.get(it.what) ?? []; if (!l.includes(it.line)) l.push(it.line); by.set(it.what, l); }
    const body = h("div", null,
      h("p", { class: "note" }, `${fileName} uses parts of OpenSCAD that DadCAD can't make yet, so it wasn't imported:`),
      h("ul", { class: "scad-missing" }, ...[...by].map(([what, lines]) => h("li", null, h("code", null, what), ` — line${lines.length > 1 ? "s" : ""} ${lines.sort((a, b) => a - b).slice(0, 8).join(", ")}${lines.length > 8 ? "…" : ""}`))),
      h("p", { class: "note" }, "DadCAD makes cubes, spheres, cylinders, polyhedrons, squares, circles, polygons and text, linear and rotate extrusions, offsets, hulls, Minkowski sums and resizes, every transform and boolean, and runs the file's variables, modules, functions and loops. If the file only uses one of these for a detail, removing or replacing it will let it in."),
      h("div", { class: "row-actions end" }, h("button", { class: "btn primary", onclick: () => this.closeModal() }, "OK")));
    this.modal("Can't import this OpenSCAD file", body);
  }
  /** bring in a file: into this part, or (from the parts grid) as a brand-new part named after the file */
  importFile(asNewPart = false) {
    // a mesh is rebuilt in a worker with its own kernel: start loading it while the file is picked
    warmMeshImport();
    pickFile(IMPORT_ACCEPT, (file) => void this.openFile(file, { asNewPart }));
  }
  /** any file DadCAD reads, however it came (picked, dropped on the window, pasted): a part opens, a model file comes
   *  into this part (or a new one), a picture goes to the photo tool, a drawing into the sketch */
  async openFile(file: File, o: { asNewPart?: boolean } = {}) {
    const asNewPart = !!o.asNewPart;
    const ext = file.name.split(".").pop()!.toLowerCase();
    if (ext === "dadcad" || ext === "json") {
      try {
        const doc = JSON.parse(await file.text()) as CadDoc;
        if (doc.format !== "dadcad") throw new Error("Not a DadCAD file");
        doc.id = uid("d"); doc.modified = Date.now();
        await this.saveNow();
        await this.store.save(doc); this.loadDoc(doc); this.toast(`Opened ${doc.name}`);
      } catch (e: any) { this.toast("Couldn't open that file: " + e.message, "error"); }
      return;
    }
    if (!["stl", "step", "stp", "3mf", "obj", "scad"].includes(ext)) { this.toast("DadCAD opens STEP, STL, 3MF, OBJ, OpenSCAD and .dadcad files", "warn"); return; }
    if (this.readOnly) { this.toast("This part is shared with you to look at — copy it to your parts to change it", "info"); return; }
    if (this.mode === "import") { this.toast("Finish the import that's open first", "info"); return; }
    if (this.mode !== "model") this.exitMode();
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.length > 60e6) { this.toast("That file is over 60 MB — too big to import here", "error"); return; }
    const partName = file.name.replace(/\.[^.]+$/, "");
    const openNew = async () => {
      await this.saveNow();
      this.loadDoc(newDoc(partName, this.settings.units));
    };
    if (ext === "scad") { await this.importScad(new TextDecoder().decode(buf), file.name, asNewPart ? openNew : null); return; }
    if (ext === "step" || ext === "stp") {
      // STEP is already a real solid: straight in
      const b64 = (u8: Uint8Array) => { let bin = ""; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(bin); };
      if (asNewPart) await openNew();
      this.insertFeatures([{ id: uid("f"), name: `Import ${partName}`, type: "import", format: "step", fileName: file.name, data: b64(buf) } as Feature], "Import");
      this.toast("Imported STEP");
      return;
    }
    // meshes are rebuilt into editable solids on the way in
    warmMeshImport();
    let parts: MeshPart[];
    try {
      parts = ext === "3mf" ? read3MF(buf).slice(0, 32).map((p) => ({ name: p.name, bytes: p.stl })) : [{ name: file.name, bytes: buf }];
      // (one object in a 3MF is the file itself: it goes by the file's name, not "Object 1")
      if (ext === "3mf" && parts.length === 1) parts[0].name = `${partName}.stl`;
    } catch (e: any) { this.toast("Couldn't read that file: " + e.message, "error"); return; }
    // STL and OBJ don't say what units they're in (3MF does): the likeliest reading is taken, and the review offers
    // the others with the size each would give
    let units: UnitsQuestion | undefined;
    if (ext !== "3mf") {
      let read: ReturnType<typeof meshAsRead>;
      try { read = meshAsRead(buf, file.name); } catch (e: any) { this.toast("Couldn't read that file: " + e.message, "error"); return; }
      if (!read.soup.length) { this.toast("That file has no triangles in it", "error"); return; }
      const { dims, choices, pick } = read;
      const name = ext === "obj" ? file.name.replace(/\.obj$/i, ".stl") : file.name;
      const reread = (k: number): MeshPart => ({ name, bytes: read.bytes(k) });
      units = { dims, choices, pick, reread };
      parts = [reread(choices[pick].scale)];
    }
    if (asNewPart) await openNew();
    await importMeshes(this.meshImportHost(partName), parts, { units });
  }
  /** what an import in the main view works with */
  private meshImportHost(partName: string) {
    return {
      units: (this.doc.units === "in" ? "in" : "mm") as "mm" | "in",
      vp: this.vp, panel: this.el.panel, stage: this.el.stage,
      toast: (m: string, k?: "info" | "warn" | "error") => this.toast(m, k),
      enter: (v: ImportView) => {
        this.setMode("import");
        this.importView = v;
        this.vp.filter = "none";
        const t = this.el.toolTitle; clear(t);
        t.append(h("span", { class: "tt-icon" }, icon("import", 20)), h("span", { class: "tt-name" }, v.title));
        t.title = `${v.title} — hold for help`;
        this.el.confirm.querySelector("span")!.textContent = "Confirm";
      },
      // (✕ or Confirm: the import closes itself and hands the top bar back; leaving import mode any other way cancels it
      // first — then there's nothing left to hand back)
      leave: () => { if (this.importView) { this.importView = null; if (this.mode === "import") this.exitMode(false); } },
      insert: (feats: Feature[], label: string) => {
        // a blank part takes the file's name
        if (!this.doc.features.length && /^Untitled/i.test(this.doc.name)) { this.doc.name = partName; this.renderTop(); }
        this.insertFeatures(feats, label);
      },
      swap: (old: Feature[], feats: Feature[], label: string) => this.swapFeatures(old, feats, label),
      updateInsets: () => requestAnimationFrame(() => this.updateInsets()),
      openAsNewPart: async (name: string, feats: Feature[]) => {
        await this.saveNow();
        this.loadDoc(newDoc(name, this.settings.units));
        this.insertFeatures(feats, "Import");
      },
    };
  }
  /**
   * Put `feats` where `old` are, as one undoable step — only if `old` are all still there and unchanged, and nothing
   * after them uses what they made (an imported mesh swapped for the solid, or the solid for its steps).
   */
  swapFeatures(old: Feature[], feats: Feature[], label: string): boolean {
    const F = this.doc.features;
    const at = old.map((o) => F.findIndex((f) => f.id === o.id));
    if (at.some((i) => i < 0) || old.some((o, k) => JSON.stringify(F[at[k]]) !== JSON.stringify(o))) return false;
    const last = Math.max(...at), ids = old.map((o) => o.id);
    if (F.slice(last + 1).some((f) => { const j = JSON.stringify(f); return ids.some((id) => j.includes(`"${id}"`)); })) return false;
    const first = Math.min(...at);
    const rb = this.doc.rollback;
    if (rb != null && rb <= last) return false;
    this.doc.features = F.filter((f) => !ids.includes(f.id));
    this.doc.features.splice(first, 0, ...feats);
    if (rb != null) this.doc.rollback = rb - old.length + feats.length;
    this.fitOnNextResult = false;
    this.commit(label);
    return true;
  }
  /** the import step that made this body, when it's a solid (a STEP file, or one rebuilt from a mesh) */
  private importedSolid(body: string): ImportFeature | null {
    const f = this.feature(body);
    return f && f.type === "import" && f.format === "step" && !f.suppressed ? f : null;
  }
  /**
   * Make this a step: the round, hole or pocket tapped on an imported solid, tried on its own in the import's worker.
   * When it checks out, the import becomes the solid without it and the step goes in straight after — one undo. If
   * that changes anything built on the import since, it's put back.
   */
  private async makeThisAStep(face: Extract<Pick, { kind: "face" }>) {
    const imp = this.importedSolid(face.body);
    if (!imp) return;
    const was = JSON.stringify(imp);
    // (a chip while it works — seconds on a small part, longer on a big one — with a way to stop)
    const text = h("span", { class: "imp-chip-text" }, "Trying that as a step…");
    let job: ReturnType<typeof makeStepAt> | null = null;
    const busy = h("div", { class: "imp-chip", role: "status" }, h("span", { class: "busy" }), text,
      h("button", { class: "icon-btn", "aria-label": "Stop", title: "Stop trying", onclick: () => job?.cancel() }, icon("close", 18)));
    this.el.stage.append(busy);
    let r;
    try {
      const bytes = Uint8Array.from(atob(imp.data), (c) => c.charCodeAt(0));
      job = makeStepAt(bytes, imp.fileName, this.doc.units, face.point, (stage, f) => { text.textContent = `Trying that as a step — ${stage.toLowerCase()}… ${Math.round(Math.max(0, Math.min(1, f)) * 100)}%`; });
      r = await job.promise;
    } catch (e: any) { busy.remove(); if (e?.message !== "cancelled") this.toast(`Couldn't try that (${e?.message ?? e})`, "warn"); return; }
    busy.remove();
    if (r.kind !== "solid" || !r.steps.length) {
      const why = r.kind === "mesh" && r.reason === "nothing" ? "There's no round, hole or pocket there to make a step of"
        : r.kind === "mesh" && r.reason === "freeform" ? "This solid has freeform faces DadCAD would have to rebuild, so it's left as it is"
        : "That one wouldn't go back on as a step on its own, so it's left part of the solid";
      this.toast(why, "warn");
      return;
    }
    // (still the same import, untouched meanwhile)
    const i = this.doc.features.findIndex((f) => f.id === imp.id);
    if (i < 0 || JSON.stringify(this.doc.features[i]) !== was) return;
    const steps = stepsOnto(imp.id, r.steps);
    const errorsAfter = () => new Set(this.doc.features.slice(i + 1).filter((f) => this.status.get(f.id)?.error).map((f) => f.id));
    const before = errorsAfter();
    const b64 = (u8: Uint8Array) => { let bin = ""; for (let k = 0; k < u8.length; k += 0x8000) bin += String.fromCharCode(...u8.subarray(k, k + 0x8000)); return btoa(bin); };
    const next: ImportFeature = { ...imp, data: b64(r.step), ...(imp.rebuilt ? { rebuilt: { ...imp.rebuilt, faces: r.report.faces, steps: imp.rebuilt.steps + steps.length, kept: Math.max(0, (imp.rebuilt.kept ?? 0) - 1) } } : {}) };
    this.doc.features[i] = next;
    this.doc.features.splice(i + 1, 0, ...steps);
    if (this.doc.rollback != null && this.doc.rollback > i) this.doc.rollback += steps.length;
    this.commit("Make this a step", false);
    await this.rebuild();
    const broke = [...errorsAfter()].filter((id) => !before.has(id) && !steps.some((s) => s.id === id));
    if (broke.length) { this.undo(); this.toast("That changed the steps built on it, so it's put back", "warn"); return; }
    this.selection = []; this.updateSelectionHighlight(); this.renderContext();
    this.toast(`${steps[steps.length - 1].name} — a step now`, "info", [{ label: "Undo", run: () => this.undo() }]);
  }
  /** steps named after their size (as a mesh import names them: "Fillet 3 mm") keep the name true when it changes */
  private renameSized(f: Feature) {
    if (f.type === "thread") {
      const t = /^(Internal thread|Thread) (M[\d.]+x[\d.]+|[#\d/-]+-\d+ UN[CF]|Ø[\d.]+ × [\d.]+)( LH)?$/.exec(f.name);
      if (t) f.name = `${t[1]} ${f.spec.standard === "custom" ? `Ø${f.spec.major} × ${f.spec.pitch}` : f.spec.label.replace(/ fine$/, "")}${f.spec.leftHand ? " LH" : ""}`;
      return;
    }
    const m = /^(Fillet|Chamfer) ([\d.]+) (mm|in)$/.exec(f.name);
    const size = f.type === "fillet" ? f.radius : f.type === "chamfer" ? f.distance : null;
    if (!m || size == null) return;
    try {
      const v = evaluate(size, this.evalCtx());
      f.name = `${m[1]} ${this.doc.units === "in" ? `${+(v / 25.4).toFixed(3)} in` : `${+v.toFixed(2)} mm`}`;
    } catch { /* leave it */ }
  }
  /** put steps into the timeline where the slider is, as one undoable change */
  insertFeatures(feats: Feature[], label: string, at?: number) {
    this.fitOnNextResult = true; // frame what came in once it's built
    const i = at ?? this.doc.rollback ?? this.doc.features.length;
    this.doc.features.splice(i, 0, ...feats);
    if (this.doc.rollback != null && i <= this.doc.rollback) this.doc.rollback += feats.length;
    this.commit(label);
  }
  async projectsDialog() {
    const list = await this.store.list();
    const grid = h("div", { class: "project-grid" },
      h("button", { class: "project new", onclick: () => this.newProject() }, icon("plus", 34), h("span", null, "New part")),
      ...list.map((p) => projectCard(p, () => this.openProject(p.id), () => this.confirmDelete(p))));
    this.modal("Your parts", h("div", null,
      h("div", { class: "row-actions" },
        h("button", { class: "chip", onclick: () => { this.closeModal(); this.importFile(true); } }, icon("import", 18), "Open STL / 3MF / OBJ / STEP / SCAD…"),
        h("span", { class: "sync-note" }, this.store.serverOk ? "Synced to your DadCAD server" : "Saved on this device (server not reachable)")),
      grid), true);
  }
  private async openProject(id: string) {
    await this.saveNow();
    const d = await this.store.load(id);
    if (d) { this.loadDoc(d); this.closeModal(); this.noteKeptCopy(); }
    else this.toast("Couldn't load that part", "error");
  }
  /** a new version of DadCAD is downloaded and waiting (Reload: the toast, the File menu, Settings → About) */
  updateWaiting: (() => Promise<void>) | null = null;
  updateReady(apply: () => Promise<void> | void) {
    this.updateWaiting = async () => {
      // (what's open is saved first; the reload brings it back)
      try { if (!this.readOnly) { await this.saveNow(); this.store.flush(); } } catch { /* reload anyway */ }
      await apply();
    };
    this.toast("A new version of DadCAD is ready", "info", [{ label: "Reload", run: () => void this.updateWaiting?.() }]);
  }
  // ---------------------------------------------------------------- several devices, one server
  /** opening a part found it changed here and on another device: this device's changes were kept as a part of their own */
  private noteKeptCopy() {
    const k = this.store.kept; if (!k) return;
    this.store.kept = null;
    this.toast(`This part was changed on another device too — your changes here are kept as “${k.name}”`, "info", [{ label: "Open it", run: () => void this.openProject(k.id) }]);
  }
  /**
   * Back in front after being put away: if another device saved this part meanwhile, this copy is out of date. With no
   * changes of its own it's brought up to date where you are (the view stays put); with changes of its own too, you're
   * asked which to keep. Mid-tool or mid-sketch it only says so — the part isn't swapped from under what you're doing.
   */
  private resumeCheck = 0;
  private async resumed() {
    if (this.readOnly) return;
    const id = this.doc.id, seq = ++this.resumeCheck;
    const [remote, base] = await Promise.all([this.store.remoteVersion(id), this.store.baseOf(id)]);
    if (seq !== this.resumeCheck || id !== this.doc.id || remote == null || base == null || remote === base || remote === this.doc.modified) return;
    if (this.saveTimer || this.store.hasUnsynced(id)) { void this.syncConflict(id); return; }
    if (this.mode !== "model" || document.querySelector(".modal") || keypadOpen()) {
      this.toast("This part was changed on another device", "info", [{ label: "Load it", run: () => void this.takeRemote(id) }]);
      return;
    }
    await this.takeRemote(id, true);
  }
  /** the server's version of the open part in place of this one (`quiet`: just a short note) */
  private async takeRemote(id: string, quiet = false) {
    const d = await this.store.fetchRemote(id);
    if (!d || id !== this.doc.id) return;
    if (this.mode !== "model") this.exitMode(false);
    this.loadDoc(d, false); // (the same part: the view stays where it is)
    this.toast(quiet ? "Brought up to date with the changes made on another device" : `Loaded the version saved on another device`);
  }
  /**
   * Another device saved this part since this copy was made, and this copy has changes of its own: ask which to keep —
   * both (yours becomes a part of its own, the other stays as it is), the other device's, or this one. A part that isn't
   * open just keeps both.
   */
  private async syncConflict(id: string) {
    if (id !== this.doc.id) {
      const copy = await this.store.keepBoth(id);
      if (copy) this.toast(`A part was changed here and on another device — the other device's version is kept as “${copy.name}”`);
      return;
    }
    if (document.querySelector(".modal.sync-conflict")) return;
    const name = this.doc.name;
    const choose = async (how: "both" | "theirs" | "mine") => {
      this.closeModal();
      if (how === "mine") { if (this.saveTimer) await this.saveNow(); await this.store.keepMine(id); this.toast("Kept this version — it's the one on the server now"); return; }
      if (how === "theirs") { await this.takeRemote(id); return; }
      // (you go on with what you were doing; the other device's version is set aside as a part of its own)
      if (this.saveTimer) await this.saveNow();
      const copy = await this.store.keepBoth(id);
      if (!copy) { this.toast("Couldn't reach your DadCAD server — it'll ask again when it can", "warn"); return; }
      this.toast(`Kept both — the other device's version is “${copy.name}” in Your parts`);
    };
    this.modal("Changed on another device", h("div", null,
      h("p", { class: "muted" }, `“${name}” was saved on another device since this one last saved it, and it has changes here too. Which do you want to keep?`),
      h("div", { class: "row-actions end" },
        h("button", { class: "btn", onclick: () => void choose("theirs") }, "Use the other one"),
        h("button", { class: "btn", onclick: () => void choose("mine") }, "Keep this one"),
        h("button", { class: "btn primary", onclick: () => void choose("both") }, icon("copy", 18), "Keep both"))));
    document.querySelector(".modal")?.classList.add("sync-conflict");
  }
  /** `keep`: save the part that's open first (not when it's the one being deleted — that brought it straight back) */
  async newProject(keep = true) {
    if (keep) await this.saveNow(); else { clearTimeout(this.saveTimer); this.saveTimer = 0; }
    const d = newDoc("Untitled part", this.settings.units);
    this.loadDoc(d);
    await this.store.save(d);
    this.closeModal();
    this.vp.home();
    this.toast(DAD_TIPS[Math.floor(Math.random() * DAD_TIPS.length)]);
  }
  private confirmDelete(p: ProjectInfo) {
    this.modal("Delete part?", h("div", null,
      h("p", null, `“${p.name}” will be removed from this device${this.store.serverOk ? " and your server" : ""}. This can't be undone.`),
      h("div", { class: "row-actions end" },
        h("button", { class: "btn ghost", onclick: () => this.projectsDialog() }, "Keep it"),
        h("button", { class: "btn danger", onclick: async () => {
          // (the part open now: off the screen first, without saving it on the way out — saving it brought it back)
          if (p.id === this.doc.id) await this.newProject(false);
          await this.store.remove(p.id);
          this.projectsDialog();
        } }, "Delete"))));
  }
  // ---------------------------------------------------------------- Templates (starter parts)
  makeDialog() {
    if (this.viewOnly()) return;
    this.closeTray();
    this.modal("Templates", h("div", null,
      h("p", { class: "note" }, "A ready-made part to start from. Pick one, then change a few sizes — everything else follows."),
      h("div", { class: "make-grid" }, ...TEMPLATES.map((t) => h("button", { class: "make-card", onclick: () => { this.closeModal(); void this.makeTemplate(t); } },
        h("span", { class: "make-icon" }, icon(t.icon, 28)), h("strong", null, t.name), h("span", null, t.blurb))))), true);
  }
  private async makeTemplate(t: Template) {
    if (this.mode !== "model") this.exitMode(false);
    const P = paramNames(t, new Set(this.doc.params.map((p) => p.name)));
    // beside anything that's already in the part
    const bodies = this.lastResult?.bodies ?? [];
    const firstSize = t.params[0]?.mm ?? 20;
    const x0 = bodies.length ? Math.max(...bodies.map((b) => b.bbox[1][0])) + 20 + firstSize / 2 : 0;
    if (!this.doc.features.length && /^(Untitled part|My first part)$/.test(this.doc.name)) this.doc.name = t.name;
    for (const p of t.params) this.doc.params.push({ name: P(p.key), expr: paramValue(p, this.doc.units) });
    const feats = t.build(P, x0);
    const at = this.doc.rollback ?? this.doc.features.length;
    this.doc.features.splice(at, 0, ...feats);
    if (this.doc.rollback != null) this.doc.rollback += feats.length;
    // name the new bodies after what they are
    let n = Object.keys(this.doc.bodies).length;
    for (const f of feats) if ((f as any).op === "new" && !["pattern", "combine"].includes(f.type)) this.doc.bodies[f.id] ??= { name: feats.length > 1 ? `${t.name} · ${f.name}` : t.name, color: BODY_COLORS[n++ % BODY_COLORS.length], visible: true, component: "root" };
    this.commit(`Make a ${t.name.toLowerCase()}`, false);
    await this.rebuild();
    // a single finished body is simply called what it is
    const made = this.bodyIds().filter((id) => feats.some((f) => f.id === id));
    if (made.length === 1 && this.doc.bodies[made[0]]) { this.doc.bodies[made[0]].name = t.name; this.renderBrowser(); }
    this.templatePanel(t, P);
    setTimeout(() => this.vp.fit(true), 60);
  }
  /** the starter part's sizes, editable live */
  private templatePanel(t: Template, P: (k: string) => string) {
    this.setMode("template");
    const panel = this.el.panel;
    const u = this.doc.units;
    const render = () => {
      clear(panel);
      const status = h("div", { class: "sheet-status" });
      const problems = [...this.status.values()].filter((st) => st.error && this.doc.features.some((f) => f.id === st.id));
      if (problems.length) { status.className = "sheet-status err"; status.append(icon("warning", 16), `Those sizes don't fit together: ${problems[0].error}`); }
      const rows = t.params.map((tp) => {
        const prm = this.doc.params.find((p) => p.name === P(tp.key));
        if (!prm) return null;
        const inp = numBox({ value: prm.expr, label: tp.label, kind: "len", units: u, vars: this.doc.params.map((p) => p.name),
          valid: (v) => { try { return evaluate(v, { ...this.evalCtx(), units: u }) >= tp.min - 1e-9; } catch { return false; } },
          onDone: (v) => void apply(v) });
        const apply = async (v: string) => {
          try { const mm = evaluate(v, { ...this.evalCtx(), units: u }); if (!(mm >= tp.min - 1e-9)) throw new Error(`at least ${fmtBare(tp.min, u)} ${u}`); }
          catch (e: any) { this.toast(`${tp.label}: ${e.message}`, "warn"); inp.set(prm.expr); return; }
          if (v === prm.expr) return;
          prm.expr = v;
          this.commit(`Change ${tp.label.toLowerCase()}`, false);
          await this.rebuild();
          this.vp.fit(true);
          if (this.mode === "template") render();
        };
        const step = (dir: number) => {
          let cur = 0; try { cur = evaluate(prm.expr, { ...this.evalCtx(), units: u }); } catch { /* */ }
          const s0 = tp.step ?? (cur >= 100 ? 10 : cur >= 20 ? 5 : 1);
          const st = u === "in" ? Math.max(1 / 64, s0 / 25.4) : s0;
          const disp = u === "in" ? cur / 25.4 : cur;
          const nv = Math.max(u === "in" ? tp.min / 25.4 : tp.min, Math.round((disp + dir * st) / st) * st);
          void apply(trimNum(nv, u === "in" ? 4 : 2));
        };
        return h("div", { class: "field" }, h("div", { class: "field-label" }, tp.label, h("span", { class: "unit" }, u)),
          h("div", { class: "num-row" }, h("button", { class: "step", "aria-label": "Decrease", onclick: () => step(-1) }, "−"), inp, h("button", { class: "step", "aria-label": "Increase", onclick: () => step(1) }, "+")));
      });
      panel.append(
        h("header", { class: "panel-head" }, h("span", { class: "sheet-icon" }, icon(t.icon, 22)), h("h2", null, t.name), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.exitMode(false) }, icon("close", 20))),
        status,
        h("p", { class: "note" }, "Change any size and the whole part follows. They're kept as this part's variables (Settings → Variables), so you can come back and change them any time."),
        ...rows.filter(Boolean) as HTMLElement[],
        h("div", { class: "row-actions end" }, h("button", { class: "btn primary", onclick: () => this.exitMode(false) }, icon("check", 18), "Done")));
    };
    render();
    panel.classList.add("open");
    requestAnimationFrame(() => this.updateInsets());
  }
  /** a part's variables (stored as doc.params) */
  variablesDialog() {
    const u = this.doc.units;
    // re-rendered in place: rebuilding the whole window while a box in it still has focus trips over its own blur
    const holder = h("div", null);
    const render = () => {
      const ctx = paramCtx(this.doc.params, u);
      const rows = this.doc.params.map((p, i) => {
        let val = "";
        if (ctx.errors[p.name]) val = "⚠ " + ctx.errors[p.name];
        else { try { val = fmt(evaluate(p.expr, ctx), u); } catch (e: any) { val = "⚠ " + e.message; } }
        return h("div", { class: "param-row" },
          h("input", { class: "input", value: p.name, "aria-label": "Name", onchange: (e: Event) => { const v = (e.target as HTMLInputElement).value.trim(); if (/^[A-Za-z_]\w*$/.test(v)) { p.name = v; this.commit("Variable"); } else this.toast("Names can use letters, numbers and _ (and can't start with a number)", "warn"); render(); } }),
          h("span", { class: "eq" }, "="),
          numBox({ value: p.expr, label: p.name, kind: "len", units: u, vars: this.doc.params.filter((q) => q !== p).map((q) => q.name),
            valid: (v) => { try { const { [p.name]: _self, ...others } = ctx.params ?? {}; evaluate(v, { ...ctx, params: others }); return true; } catch { return false; } },
            onDone: (v) => { p.expr = v; this.commit("Variable"); render(); } }),
          h("span", { class: "param-val" }, val),
          h("button", { class: "icon-btn", "aria-label": "Delete", onclick: () => { this.doc.params.splice(i, 1); this.commit("Variable"); render(); } }, icon("trash", 18)));
      });
      clear(holder);
      holder.append(
        h("p", { class: "note" }, VARIABLES_ABOUT),
        h("p", { class: "note" }, "Example: make ", h("b", null, "wall = 2"), ", then type ", h("b", null, "wall"), " for a shell's thickness and ", h("b", null, "wall * 2"), " for a slot's width. Change wall to 3 and both follow."),
        ...rows,
        h("button", { class: "chip", onclick: () => { let k = 1; while (this.doc.params.some((p) => p.name === `size${k}`)) k++; this.doc.params.push({ name: `size${k}`, expr: u === "in" ? "1" : "10" }); this.commit("Variable"); render(); } }, icon("plus", 18), "Add variable"));
    };
    render();
    this.modal("Variables", holder, true);
  }
  /** every keyboard shortcut and gesture, in one place (? or F1, or the command search) */
  shortcutsDialog() {
    const row = (k: string, what: string) => h("div", { class: "sc-row" }, h("kbd", null, k), h("span", null, what));
    const group = (title: string, rows: [string, string][]) => h("div", { class: "sc-group" }, h("h3", { class: "browser-sub" }, title), ...rows.map(([k, w]) => row(k, w)));
    this.modal("Shortcuts", h("div", { class: "shortcuts" },
      group("Anywhere", [["Ctrl/⌘ K  or  /", "Command search"], ["? or F1", "This list"], ["Ctrl/⌘ Z / Y", "Undo / redo"], ["Ctrl/⌘ S", "Save now"], ["Ctrl/⌘ E", "Export"], ["Ctrl/⌘ O", "Import a file"], ["Esc", "Cancel / clear"]]),
      group("Model", [["K", "Sketch"], ["E", "Extrude"], ["R", "Revolve"], ["Q", "Push/Pull"], ["F", "Fillet"], ["C", "Chamfer"], ["H", "Hole"], ["T", "Thread"], ["M", "Measure"], ["P", "Print check"], ["X", "X-ray"], ["S", "Search"], ["Del", "Delete selected bodies or sketches"]]),
      group("View", [["0", "Home (¾ view)"], ["1 / 3 / 7", "Front / right / top"], ["Shift F", "Fit what you're working on (again: everything)"], ["Drag, Shift middle drag", "Orbit"], ["Right / middle drag, Shift drag", "Pan"], [this.settings.trackpad ? "Two-finger scroll · pinch" : "Wheel", this.settings.trackpad ? "Pan · zoom to the pointer" : "Zoom to the pointer"], ["Double-click", "Look square-on at a face"]]),
      group("Sketch", [["L R C A", "Line · rectangle · circle · arc (the shape of each you used last)"], ["P O E N", "Polygon · slot · ellipse · spline"], ["Right-click a shape's button", "Its other shapes"], ["D T F M", "Dimension · trim · fillet · mirror"], ["S", "Select"], ["X", "Construction on/off"], ["Tab", "Next size box"], ["Enter", "Finish the shape"], ["Del", "Delete selection"], ["Hold Alt / Ctrl", "No snapping while held"], ["Tab (while drawing)", "Next snap, where several overlap"]]),
      group("In a tool", [["Enter", "Confirm"], ["Esc", "Cancel"], ["Tab (keypad: Next)", "Next size on the model"]])));
  }
  /**
   * Settings, in tabs: your printer (the bed, nozzle, layer and the export check — what most often matters), how
   * DadCAD looks and moves, snapping, and this part's own units and variables; About last. Each tab's settings sit in
   * cards, one thing to a row, the note under it saying what it does.
   */
  settingsDialog() {
    const s = this.settings, c = s.snap;
    const TABS: [string, string, string][] = [["printer", "Printer", "printer"], ["display", "Display", "sun"], ["snap", "Snapping", "snap"], ["part", "This part", "box"], ["about", "About", "info"]];
    if (!TABS.some(([k]) => k === s.settingsTab)) s.settingsTab = "printer";
    const body = h("div", { class: "settings" });
    // re-render in place so toggling something halfway down doesn't jump the dialog back to the top
    const render = () => {
      const u = this.doc.units;
      const card0 = body.closest(".modal-card") as HTMLElement | null, keep = card0?.scrollTop ?? 0;
      const seg = (opts: [string, string][], cur: string, on: (v: string) => void, disabled = false) => h("div", { class: "segmented" }, ...opts.map(([v, l]) => h("button", { class: "seg" + (cur === v ? " on" : ""), disabled, onclick: () => { on(v); render(); } }, l)));
      const toggle = (on: boolean, label: string, desc: string, flip: () => void, disabled = false) =>
        h("button", { class: "toggle-row" + (on ? " on" : ""), role: "switch", "aria-checked": String(on), disabled, onclick: () => { flip(); render(); } },
          h("span", { class: "toggle-text" }, h("span", null, label), desc ? h("small", null, desc) : null), h("span", { class: "switch" }, h("span", { class: "knob" })));
      const snapRow = (key: keyof SnapConfig, label: string, desc: string) => toggle(!!c[key], label, desc, () => { (c as any)[key] = !c[key]; this.snapChanged(); }, key !== "enabled" && !c.enabled);
      const field = (label: string, unit: string | null, ...kids: (Node | null)[]) => h("div", { class: "field" }, h("div", { class: "field-label" }, label, unit ? h("span", { class: "unit" }, unit) : null), ...kids);
      const note = (t: string) => h("p", { class: "note" }, t);
      const card = (title: string | null, ...kids: (Node | null)[]) => h("section", { class: "set-card" }, title ? h("h3", { class: "set-card-title" }, title) : null, ...kids);
      const steps: [string, number][] = u === "in" ? [["Auto", 0], ["1/64\"", 25.4 / 64], ["1/32\"", 25.4 / 32], ["1/16\"", 25.4 / 16], ["1/8\"", 3.175], ["1/4\"", 6.35]] : [["Auto", 0], ["0.1", 0.1], ["0.5", 0.5], ["1", 1], ["5", 5], ["10", 10]];
      const stepKey = (v: number) => String(+v.toFixed(6));
      const page = h("div", { class: "settings-page" });
      switch (s.settingsTab) {
        case "printer":
          page.append(
            card("Printer & bed", this.bedPicker(() => render()),
              note("The export check and Fit to bed use the bed's size. Not listed? Pick Custom and type it in.")),
            card("Nozzle & layers",
              field("Nozzle", "mm", seg([["0.25", "0.25"], ["0.4", "0.4"], ["0.6", "0.6"], ["0.8", "0.8"]], String(s.nozzle), (v) => { s.nozzle = v; this.saveSettings(); })),
              note("What the thin-walls check measures against."),
              field("Layer height", "mm", seg([["0.12", "0.12"], ["0.16", "0.16"], ["0.2", "0.2"], ["0.28", "0.28"]], String(s.layer), (v) => { s.layer = v; this.saveSettings(); })),
              note("Used for layer lines on the model, and where pauses for embedded parts go.")),
            card("Exporting",
              toggle(s.preflight !== false, "Check before exporting", "Closed solid, overlaps, size, bed, thin walls, supports and small text — straight through when all's well", () => { s.preflight = s.preflight === false; this.saveSettings(); })));
          break;
        case "display":
          page.append(
            card("Look",
              field("Theme", null, seg([["auto", "Match device"], ["light", "Light"], ["dark", "Dark"]], s.theme, (v) => { s.theme = v as any; this.applyTheme(); this.saveSettings(); })),
              field("Size of buttons & text", null, seg(UI_SIZES.map(([v, l]) => [v, l] as [string, string]), s.uiSize, (v) => { s.uiSize = v as UiSize; this.applyUiSize(); this.saveSettings(); })),
              note("Makes menus, panels, buttons and text bigger or smaller. The model view itself stays as it is.")),
            card("Moving round the model",
              field("Camera", null, seg([["persp", "Perspective"], ["ortho", "Orthographic"]], s.ortho ? "ortho" : "persp", (v) => { s.ortho = v === "ortho"; this.vp.setOrtho(s.ortho); this.saveSettings(); })),
              field("Orbit", null, seg([["object", "Object oriented"], ["classic", "Classic"]], s.orbit === "classic" ? "classic" : "object", (v) => { this.setOrbitMode(v as "object" | "classic"); })),
              note(s.orbit === "classic"
                ? "Dragging turns the view round the middle of the screen, like a turntable — the middle stays put. Pan to move what it turns round."
                : "Dragging turns round what you grab — the object, or the feature you're zoomed in on — so it stays under your finger. A small marker shows the turning point."),
              toggle(!!s.trackpad, "Trackpad", s.trackpad
                ? "Two fingers slide the view, a pinch zooms, and a click-and-drag turns it. A mouse wheel slides too while this is on (Ctrl + wheel zooms)."
                : "Turn on if you use a laptop's trackpad: two fingers slide the view and a pinch zooms. Off, a two-finger scroll zooms like a mouse wheel.",
                () => { s.trackpad = !s.trackpad; this.vp.trackpad = s.trackpad; this.saveSettings(); })),
            card("Detail",
              field("Threads & knurling in the view", null, seg([["full", "Real geometry"], ["preview", "Quick look"]], s.quickThreads ? "preview" : "full", (v) => { s.quickThreads = v === "preview"; this.saveSettings(); this.rebuild(); })),
              note("Real geometry shows threads and knurls exactly as they'll print. Quick look draws them as lines on a plain surface — the lightest view on an older phone. Exports always get the real thing.")));
          break;
        case "snap":
          page.append(
            card(null, snapRow("enabled", "Snapping", "Off puts everything exactly where you tap or drag"),
              note("Applies everywhere: drawing in sketches, dragging the arrows on the model, and tapping a face to place holes, text and shapes.")),
            h("div", { class: c.enabled ? "" : "set-off" },
              card("Steps",
                snapRow("grid", "Snap to the grid", "Round positions, lengths and sizes to the grid step — a line's length, a circle's diameter, a rectangle's sides"),
                c.grid ? field("Grid step", u === "in" ? "inches" : "mm", seg(steps.map(([l, v]) => [stepKey(v), l] as [string, string]), stepKey(c.gridStep), (v) => { c.gridStep = +v; this.snapChanged(); }, !c.enabled)) : null,
                field("Angle step", "°", seg([["1", "1°"], ["5", "5°"], ["15", "15°"], ["45", "45°"]], String(c.angleStep), (v) => { c.angleStep = +v; this.snapChanged(); }, !c.enabled)),
                note("Auto follows your zoom: zoom in for finer steps. Sizes count from where a shape starts, so they come out round wherever it is. The angle step is for turning things on the model; hold Shift while dragging an arrow for steps ten times finer.")),
              card("Points",
                snapRow("endpoints", "Endpoints & corners", "Ends of lines and arcs, loose points, the part's corners"),
                snapRow("centers", "Centres", "Circles, arcs, holes and faces"),
                snapRow("midpoints", "Midpoints", "The middle of lines and edges (a line's keeps a midpoint constraint)"),
                snapRow("intersections", "Intersections", "Where lines, curves, axes and edges cross"),
                snapRow("quadrants", "Quadrants", "A circle's top, bottom, left and right"),
                snapRow("origin", "Origin", "The sketch's 0, 0 point")),
              card("Along",
                snapRow("curves", "On lines & curves", "Anywhere along lines, circles, arcs and the part's edges"),
                snapRow("splines", "On splines", "Anywhere along a spline — the point stays on it when the curve is reshaped"),
                snapRow("axes", "Axes", "The sketch's X and Y axes"),
                snapRow("model", "The part under the sketch", "Its holes, corners and edges — in sketches, and when you tap a face to place a hole, shape or text")),
              card("Lining up while you draw",
                snapRow("hv", "Horizontal / vertical", "Lines go level or upright, or square to the line before"),
                snapRow("angles", "Angle steps", "Lines at 45°, then every 15°"),
                snapRow("parallel", "Parallel & perpendicular", "Lines run parallel or square to other lines — and meet them square-on"),
                snapRow("tangent", "Tangent", "Lines touch circles just so, and leave an arc's end smoothly"),
                snapRow("align", "Line up with points", "Pass over a point, then draw: dashed guides line you up level or upright with it, or along a line's extension"),
                snapRow("equal", "Equal sizes", "As long as another line, the same size as another circle, squares — kept with an Equal constraint"),
                note("Parallel, tangent and equal are kept as constraints when they fit; if one would clash with what's there, the shape is still drawn, just without it. Hold Alt (or Ctrl / ⌘) while drawing to put a point exactly where it is. Where several snaps overlap, Tab picks the next — on a phone, hold your finger still.")),
              card("Moving & phones",
                snapRow("bodies", "Line up when moving", "Dragging Move's arrows, or a placed shape's or hole's, lines its corners, centres and edge middles up with other bodies (a dashed guide shows which)"),
                snapRow("loupe", "Magnifier under your finger", "On a phone or tablet, a circle above your finger shows exactly where the point will land"))));
          break;
        case "part":
          page.append(
            card("Units",
              this.doc.features.length
                ? note(`This part is in ${u === "in" ? "inches" : "millimetres"}. Units lock once you start modeling so nothing changes size — start a new part to switch. (You can always type 3/8in or 12mm into any field.)`)
                : field("This part", null, seg([["mm", "Millimetres"], ["in", "Inches"]], u, (v) => { this.doc.units = v as Units; this.commit("Units"); })),
              field("New parts start in", null, seg([["mm", "Millimetres"], ["in", "Inches"]], s.units, (v) => { s.units = v as Units; this.saveSettings(); }))),
            card("Variables", note(VARIABLES_ABOUT),
              h("button", { class: "chip", disabled: this.readOnly, onclick: () => { this.closeModal(); this.variablesDialog(); } }, icon("params", 18),
                this.doc.params.length ? `${this.doc.params.length} variable${this.doc.params.length === 1 ? "" : "s"} — open` : "Add a variable")));
          break;
        case "about":
          page.append(
            card(null, h("div", { class: "set-about" }, logo(56), h("div", null, h("strong", null, "DadCAD"), h("span", null, "v" + __APP_VERSION__))),
              note("Parametric CAD for 3D printing, on any screen — SMLib geometry kernel (WASMLib), DadCAD's own sketch solver, STEP reader and mesh-to-solid rebuilder."),
              this.updateWaiting ? h("button", { class: "chip primary", onclick: () => void this.updateWaiting?.() }, icon("download", 18), "A new version is ready — reload") : null),
            card("Storage", note(this.store.serverOk ? "Your parts are kept on this device and your DadCAD server." : "Your parts are kept on this device only — the server isn't reachable. Changes sync when it is."),
              note("Settings are remembered on this device.")));
          break;
      }
      clear(body);
      body.append(
        h("div", { class: "settings-tabs", role: "tablist" }, ...TABS.map(([k, l, ic]) => h("button", { class: "set-tab" + (s.settingsTab === k ? " on" : ""), role: "tab", "aria-selected": String(s.settingsTab === k),
          onclick: () => { if (s.settingsTab === k) return; s.settingsTab = k; this.saveSettings(); render(); const mc = body.closest(".modal-card"); if (mc) mc.scrollTop = 0; } }, icon(ic, 22), h("span", null, l)))),
        page);
      if (card0) card0.scrollTop = keep;
    };
    render();
    this.modal("Settings", body, true);
  }
  /**
   * The printer & bed picker: a list of common printers (by maker), a few plain sizes, or Custom — the bed's width,
   * depth and height typed in. Choosing a printer fills the sizes; typing a size makes it Custom.
   */
  private bedPicker(changed: () => void): HTMLElement {
    const s = this.settings;
    const cur = this.bedSize();
    const key = (b: number[]) => b.join("x");
    // (the printer chosen, if it's still that size; otherwise a plain size that matches — never a guess at a printer)
    const match = PRINTERS.find((p) => p.id === s.printer && key(p.bed) === key(cur)) ?? (s.printer === "custom" ? undefined : PRINTERS.find((p) => p.brand === "Just a size" && key(p.bed) === key(cur)));
    const chosen = match?.id ?? "custom";
    const groups = [...new Set(PRINTERS.map((p) => p.brand))];
    const sel = h("select", { class: "input bed-select", "aria-label": "Printer",
      onchange: (e: Event) => {
        const v = (e.target as HTMLSelectElement).value;
        if (v === s.printer) return;
        if (v === "custom") { s.printer = "custom"; this.saveSettings(); setTimeout(changed); return; }
        const p = PRINTERS.find((x) => x.id === v)!;
        s.printer = p.id; s.bed = key(p.bed); this.saveSettings(); setTimeout(changed);
      } },
      ...groups.map((g) => h("optgroup", { label: g }, ...PRINTERS.filter((p) => p.brand === g).map((p) => h("option", { value: p.id, selected: p.id === chosen }, `${p.name} — ${p.bed[0]} × ${p.bed[1]} × ${p.bed[2]}`)))),
      h("option", { value: "custom", selected: chosen === "custom" }, "Custom size…")) as HTMLSelectElement;
    const dim = (i: number, label: string) => {
      const inp = h("input", { class: "input num", type: "number", inputmode: "decimal", min: "20", max: "2000", step: "1", value: String(cur[i]), "aria-label": `Bed ${label} (mm)`,
        onchange: (e: Event) => {
          const el = e.target as HTMLInputElement, v = Math.round(+el.value * 10) / 10;
          if (!(v >= 20 && v <= 2000)) { el.classList.add("bad"); return; }
          el.classList.remove("bad");
          const b = this.bedSize(); if (b[i] === v && s.printer === "custom") return;
          b[i] = v; s.bed = key(b); s.printer = "custom"; this.saveSettings();
          // (after this event: redrawing removes the box, and a focused box removed fires its change again)
          setTimeout(changed);
        } }) as HTMLInputElement;
      return h("label", { class: "bed-dim" }, h("span", null, label), inp);
    };
    return h("div", { class: "bed-picker" },
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Printer"), sel),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Bed size", h("span", { class: "unit" }, "mm")),
        h("div", { class: "bed-dims" + (chosen === "custom" ? " custom" : "") }, dim(0, "Width"), h("i", null, "×"), dim(1, "Depth"), h("i", null, "×"), dim(2, "Height"))));
  }
  private snapChanged() { this.saveSettings(); this.updateSnapHold(); if (this.mode === "sketch") { this.sketcher.render(); this.renderSketchUI(); } }
  /** the Snap button is held down: snapping off (sketch points and placing on a face) until it's let go */
  private snapHeld = false;
  /**
   * A phone's Alt key: a small "Snap" button with a no-sign over it, beside undo / redo, by the other thumb. Hold it
   * while the drawing finger places or drags a point and nothing snaps; it lights up while held and goes back to idle
   * when let go. A touch on it never reaches the view, so it's not taken for a pinch.
   */
  private snapHoldButton(): HTMLElement {
    const b = h("button", { type: "button", class: "icon-btn hist snap-hold", hidden: true, "aria-pressed": "false",
      "aria-label": "Hold to turn snapping off", title: "Hold to place without snapping" });
    b.innerHTML = `<svg width="48" height="40" viewBox="0 0 48 40" aria-hidden="true"><text x="24" y="23.5" text-anchor="middle" font-size="10" font-weight="700" fill="currentColor">Snap</text><g fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="24" cy="20" r="16"/><path d="M12.69 8.69L35.31 31.31"/></g></svg>`;
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault(); e.stopPropagation();
      try { b.setPointerCapture(e.pointerId); } catch { /* (already gone) */ }
      this.setSnapHeld(true);
    });
    for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(t, () => this.setSnapHeld(false));
    b.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("blur", () => this.setSnapHeld(false));
    return b;
  }
  private setSnapHeld(on: boolean) {
    if (this.snapHeld === on) return;
    this.snapHeld = on;
    const b = this.el.snapHold;
    if (b) { b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); }
    this.sketcher?.holdSnap(on);
  }
  /** the Snap button shows on a phone or tablet while sketching or placing on a face, with snapping on */
  private updateSnapHold() {
    const b = this.el.snapHold; if (!b) return;
    const show = touchUI() && !!this.settings.snap?.enabled && (this.mode === "sketch" || this.placingOnFace());
    if (b.hidden === !show) return;
    b.hidden = !show;
    if (!show) this.setSnapHeld(false);
  }
  setOrbitMode(m: "object" | "classic") {
    this.settings.orbit = m; this.vp.orbitMode = m; this.saveSettings();
  }
  private saveSettings() { this.store.setSetting("settings", this.settings); this.vp?.setBed(this.bedSize()); this.labelVolBtn(); }
  /**
   * A point tapped on a flat face (a hole, a shape, text), snapped like a sketch point: to a hole's or arc's centre,
   * a corner, an edge's middle or the face's centre near it on screen — else to the grid. In the plane's own mm.
   */
  private faceSnap(pl: PlaneDef, world: Vec3, e?: PointerEvent | null): { at: V2; name?: string } {
    const loc = toLocal(pl, this.snapPoint(world));
    const c = this.settings.snap;
    if (c.enabled && c.model && !this.snapHeld && !(e && (e.altKey || e.ctrlKey || e.metaKey))) {
      const touch = e ? e.pointerType !== "mouse" : touchUI();
      const s0 = this.vp.worldToScreen(world);
      let best: { p: V2; name: string } | null = null, bd = touch ? 24 : 14;
      for (const m of this.faceSnapData(pl).pts) {
        if (m.name.endsWith("(projected)")) continue; // (only what's on this face)
        if (!(m.kind === "center" ? c.centers : m.kind === "mid" ? c.midpoints : c.endpoints)) continue;
        const s = this.vp.worldToScreen(toWorld(pl, m.p[0], m.p[1]));
        const d = Math.hypot(s[0] - s0[0], s[1] - s0[1]) - (m.kind === "center" ? 3 : 0); // (centres first, a little)
        if (d < bd) { bd = d; best = m; }
      }
      if (best) return { at: best.p, name: best.name };
    }
    return { at: [this.snapOnFace(loc[0]), this.snapOnFace(loc[1])] };
  }
  private fSnaps: { key: string; list: unknown; data: ModelSnaps } | null = null;
  private faceSnapData(pl: PlaneDef): ModelSnaps {
    const list = this.sketchMeshes(), key = JSON.stringify([pl.origin, pl.xDir, pl.normal]);
    if (this.fSnaps?.key !== key || this.fSnaps.list !== list) this.fSnaps = { key, list, data: modelSnapData(list, pl) };
    return this.fSnaps.data;
  }
  /** pointing at a face to place something on it: show what it'll snap to before the tap */
  private faceTag: { mark: { remove: () => void; set: (p: Vec3) => void }; tag: { remove: () => void; set: (p: Vec3) => void }; el: HTMLElement } | null = null;
  private placingOnFace(): boolean {
    const f = this.draft as any;
    return this.mode === "feature" && !!f && (this.activePick === "points" || (this.activePick === "plane" && ["primitive", "text", "gear", "hinge", "snapfit"].includes(f.type)));
  }
  /** the flat face last pointed at (to snap to the centre of a hole in it, where there's no face to point at) */
  private lastFace: { p: Pick & { kind: "face" }; at: number } | null = null;
  /** a pick on the face last pointed at, where the pointer is over a hole in it — only if it snaps to something there */
  private voidPick(e: { clientX: number; clientY: number; pointerType?: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }): Pick | null {
    const lf = this.lastFace; if (!lf || performance.now() - lf.at > 6000) return null;
    const pl = this.planeFromPick(lf.p); if (!pl) return null;
    const w = this.vp.planePoint(e as any, pl); if (!w) return null;
    const at = this.faceSnap(pl, w, e as PointerEvent);
    if (!at.name) return null;
    return { ...lf.p, point: toWorld(pl, at.at[0], at.at[1]) };
  }
  private hoverFaceSnap(p: Pick | null, e?: PointerEvent) {
    const f = this.draft as any;
    const placing = this.placingOnFace();
    if (placing && p?.kind === "face" && p.faceType === "PLANE") this.lastFace = { p, at: performance.now() };
    else if (placing && e) p = this.voidPick(e) ?? p;
    const pl = placing && p?.kind === "face" && p.faceType === "PLANE" ? this.planeFromPick(p) : null;
    if (!pl || !p || p.kind !== "face") { this.hideFaceTag(); return; }
    // (a hole's points are in the plane its first one set, while it's this face)
    const same = this.activePick === "points" && f.plane && Math.abs(dot3(pl.normal, f.plane.normal) - 1) < 1e-6 && Math.abs(dot3(sub3(pl.origin, f.plane.origin), pl.normal)) < 1e-4;
    const at = this.faceSnap(same ? f.plane : pl, p.point, e ?? null);
    if (!at.name) { this.hideFaceTag(); return; }
    const w = toWorld(same ? f.plane : pl, at.at[0], at.at[1]);
    if (!this.faceTag) {
      const mk = h("div", { class: "face-snap-mark" }), el = h("div", { class: "snap-tag" });
      this.faceTag = { mark: this.vp.addLabel(mk, w), tag: this.vp.addLabel(el, w, [0, -26]), el };
    } else { this.faceTag.mark.set(w); this.faceTag.tag.set(w); }
    this.faceTag.el.textContent = at.name;
  }
  private hideFaceTag() { if (!this.faceTag) return; this.faceTag.mark.remove(); this.faceTag.tag.remove(); this.faceTag = null; }
  /** a tap that snapped: say to what, for a moment */
  private flashFaceSnap(pl: PlaneDef, at: V2, name: string) {
    this.hideFaceTag();
    const w = toWorld(pl, at[0], at[1]);
    const mk = this.vp.addLabel(h("div", { class: "face-snap-mark" }), w), tag = this.vp.addLabel(h("div", { class: "snap-tag" }, name), w, [0, -26]);
    setTimeout(() => { mk.remove(); tag.remove(); }, 1300);
  }
  // ---------------------------------------------- lining things up while they're moved
  /** what's moving and what it lines up with, worked out once when a drag starts */
  private alignCache: { drag: number; moving: KeyPt[]; targets: KeyPt[] } | null = null;
  /**
   * Dragging Move's arrows (or a placed shape's, a hole's…): line what's moving up with the other bodies. What moves:
   * Move's bodies; a new shape's own body; otherwise just the control's middle (a shape joined into a body moves with
   * it, so its own corners can't be told apart there).
   */
  private alignGizmo(q: { drag: number; center: Vec3; axes: { key: string; dir: Vec3; v0: number; raw: number }[]; mpp: number; touch: boolean }) {
    const c = this.settings.snap;
    if (!c.enabled || !c.bodies) return null;
    const f = this.draft as any; if (!f) return null;
    if (this.alignCache?.drag !== q.drag) {
      const bodies = this.sketchMeshes();
      const movingIds = new Set<string>(f.type === "move" ? (f.bodies ?? []) : f.op === "new" ? [f.id] : []);
      const moving = bodies.filter((b) => movingIds.has(b.id)).flatMap((b) => bodyKeyPoints(b, 400));
      if (!moving.length) moving.push({ p: q.center, name: "Middle", rank: 3 });
      const targets: KeyPt[] = [{ p: [0, 0, 0], name: "Origin", rank: 3 }]; // (the bodies' own points first, where they line up too)
      for (const b of bodies) if (!movingIds.has(b.id)) targets.push(...bodyKeyPoints(b, 1500));
      this.alignCache = { drag: q.drag, moving, targets };
    }
    const { moving, targets } = this.alignCache;
    const tol = (q.touch ? 16 : 10) * q.mpp;
    const r = alignMove(q.axes, moving, targets, tol);
    if (!r) return null;
    // the guide: from the moving point, where it is now, to the one it's level with
    const now = (m: Vec3) => { let p = m; for (const a of q.axes) { const v = r.vals[a.key] ?? a.raw, l = Math.hypot(...a.dir) || 1; p = [p[0] + a.dir[0] / l * (v - a.v0), p[1] + a.dir[1] / l * (v - a.v0), p[2] + a.dir[2] / l * (v - a.v0)]; } return p; };
    const guides = r.hits.map((h) => [now(h.m), h.t.p] as [Vec3, Vec3]);
    const names = [...new Set(r.hits.map((h) => h.t.name.toLowerCase()))];
    const tag = r.onto ? `Onto ${r.hits[0].t.name.toLowerCase()}` : `Lined up with ${names.join(" & ")}`;
    return { vals: r.vals, guides, tag };
  }
  private alignLbl: { el: HTMLElement; lbl: { remove: () => void; set: (p: Vec3) => void } } | null = null;
  private showAlignTag(text: string | null, at: Vec3 | null) {
    if (!text || !at) { this.alignLbl?.lbl.remove(); this.alignLbl = null; return; }
    if (!this.alignLbl) { const el = h("div", { class: "snap-tag" }); this.alignLbl = { el, lbl: this.vp.addLabel(el, at, [0, touchUI() ? 92 : 78]) }; }
    else this.alignLbl.lbl.set(at);
    this.alignLbl.el.textContent = text[0].toUpperCase() + text.slice(1);
  }
  /** grid snapping for points tapped on a face (holes, text, shapes): mm in, mm out */
  private snapOnFace(v: number): number {
    const c = this.settings.snap;
    if (!c.enabled || !c.grid) return v;
    const st = this.sketcher.snapStep();
    return st > 0 ? Math.round(v / st) * st : v;
  }
  /** Settings → size of buttons & text */
  private applyUiSize(relayout = true) {
    const z = UI_SIZES.find(([v]) => v === this.settings.uiSize)?.[2] ?? 1;
    setUiZoom(z);
    document.documentElement.dataset.ui = this.settings.uiSize;
    if (!relayout) return;
    // everything placed from screen positions settles at the new size
    this.closeTray(); if (this.pop) this.closePopMenu(false);
    requestAnimationFrame(() => { this.vp.resize?.(); this.updateInsets(); });
  }
  private applyTheme() {
    const dark = this.settings.theme === "dark" || (this.settings.theme === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#1f2933" : "#f2f4f1");
    this.vp?.setDark(dark);
    if (this.mode === "sketch") this.sketcher.render();
    this.renderSketchDisplays?.();
  }

  /** tell the viewport which part of it is hidden behind the sheet / side panel */
  /**
   * Undo / redo sit at the bottom left of the view: lift them over whatever is along the bottom there (the sketch
   * tools, the action bar, Parameters on a phone). Run now and again once things have finished sliding in.
   */
  placeHist() {
    this.updateSnapHold();
    // (and again whenever one of the panels changes size — Measure's grows as you pick)
    if (!this.histRO && typeof ResizeObserver !== "undefined") {
      this.histRO = new ResizeObserver(() => this.placeHist());
      for (const el of [this.el.panel, this.el.sheet, this.el.params, this.el.context, this.el.sketchbar]) if (el) this.histRO.observe(el);
    }
    const go = () => {
      const hb = this.el.histBtns as HTMLElement | undefined; if (!hb) return;
      const sr = this.el.stage.getBoundingClientRect();
      const blockers = [".sketchbar.open .sk-tools", ".sketchbar.open .sk-context > *", ".stage > .context-bar.on", ".stage > .params-panel.open"];
      const l = sr.left + 8, r = l + hb.offsetWidth + 8;
      let lift = 0;
      // undo / redo, bottom left: above whatever's along the bottom there (Inspect panels on a phone too)
      for (const sel of [...blockers, ".stage > .panel.open", ".stage > .sheet.open"]) {
        for (const el of document.querySelectorAll<HTMLElement>(sel)) {
          const b = el.getBoundingClientRect();
          if (b.width < 2 || b.height < 2 || b.right <= l || b.left >= r || b.top >= sr.bottom) continue;
          lift = Math.max(lift, sr.bottom - b.top);
        }
      }
      hb.style.setProperty("--hist-b", zpx(Math.round(lift)));
      // the timeline button, bottom right: above anything low along the bottom; beside a tall panel on the right
      const tb = this.el.tlBtn as HTMLElement | undefined; if (!tb) return;
      const w = (tb.offsetWidth || 52) * uiZoom();
      let tLift = 0, shift = 0;
      for (const sel of [...blockers, ".stage > .panel.open", ".stage > .sheet.open", ".stage > .browser.open"]) {
        for (const el of document.querySelectorAll<HTMLElement>(sel)) {
          const b = el.getBoundingClientRect();
          if (b.width < 2 || b.height < 2 || b.top >= sr.bottom || b.bottom <= sr.top) continue;
          const rr = sr.right - 8 - shift, ll = rr - w - 8;
          if (b.right <= ll || b.left >= rr) continue;
          // a panel that ends well above the button (a short one at the top, on a desktop) is no bother
          if (b.bottom < sr.bottom - w - 24) continue;
          // along the bottom (a phone's sheet, a bar): above it; down the side (a tall panel): beside it
          const alongBottom = b.bottom >= sr.bottom - 4 && (b.height <= sr.height * 0.6 || b.width >= sr.width * 0.8);
          if (alongBottom) tLift = Math.max(tLift, sr.bottom - b.top);
          else shift = Math.max(shift, sr.right - b.left);
        }
      }
      // no room left for it (a sheet filling the screen): it steps out of the way until there is
      const off = sr.bottom - tLift - w < sr.top + 60 || sr.right - shift - w < sr.left + 60;
      tb.classList.toggle("no-room", off);
      tb.style.setProperty("--tl-b", zpx(Math.round(off ? 0 : tLift)));
      tb.style.setProperty("--tl-r", zpx(Math.round(off ? 0 : shift)));
    };
    const both = () => { go(); this.placeEmpty(); };
    both(); clearTimeout(this.histTimer); this.histTimer = window.setTimeout(both, 260);
  }
  /**
   * The start screen's "What are we making?" sits a little above the middle of the view — unless that puts it over the
   * buttons down the side (Fit, Home, the build volume: a phone held upright has no room beside them). Then it moves
   * down into the room below them, clear of undo / redo along the bottom where it can be.
   */
  private placeEmpty() {
    const el = this.el.empty; if (!el?.classList.contains("on")) return;
    el.style.top = "";
    const parts = [...el.querySelectorAll<HTMLElement>(".empty-title, .empty-actions > *")].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 1);
    if (!parts.length) return;
    const box = { left: Math.min(...parts.map((r) => r.left)), right: Math.max(...parts.map((r) => r.right)), top: Math.min(...parts.map((r) => r.top)), bottom: Math.max(...parts.map((r) => r.bottom)) };
    const pad = 12;
    const across = (r: DOMRect) => r.width > 1 && r.height > 1 && r.left < box.right + 4 && r.right > box.left - 4;
    const tops = [this.el.viewBtns, this.el.layersBtn].map((x) => x.getBoundingClientRect()).filter(across);
    const lows = [this.el.histBtns, this.el.tlBtn].map((x) => x.getBoundingClientRect()).filter(across);
    if (![...tops, ...lows].some((r) => r.top < box.bottom + pad && r.bottom > box.top - pad)) return;
    const sr = this.el.stage.getBoundingClientRect(), hgt = el.getBoundingClientRect().height;
    const ceil = Math.max(sr.top + 8, ...tops.map((r) => r.bottom + pad)), floor = Math.min(sr.bottom - 8, ...lows.map((r) => r.top - pad));
    // (no room below them at all — a phone on its side: it stays where it was)
    if (ceil + hgt > sr.bottom - 8) return;
    // centred in the room between them; where there isn't room, kept clear of the side buttons (undo / redo can't do
    // anything on an empty part yet)
    const top = floor - ceil >= hgt ? ceil + (floor - ceil - hgt) / 2 : ceil;
    el.style.top = zpx(top - sr.top + hgt / 2);
  }
  private histTimer = 0;
  private histRO: ResizeObserver | null = null;
  /** show or hide the printer's build volume in the view (remembered on this device) */
  setBuildVolumeShown(on: boolean, save = true) {
    this.settings.buildVolume = on;
    this.vp.setBuildVolumeVisible(on);
    if (save) this.saveSettings(); else this.labelVolBtn();
  }
  /** the build-volume button: lit while it's shown, its label giving the bed's size */
  private labelVolBtn() {
    const b = this.el.volBtn, on = !!this.settings.buildVolume;
    if (!b) return;
    const [x, y, z] = this.bedSize();
    const t = `${on ? "Hide" : "Show"} the build volume (${x} × ${y} × ${z} mm)`;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", t);
    b.title = t;
  }
  /** show or hide the timeline along the bottom (the 3D view takes the room) */
  setTimelineShown(on: boolean, save = true) {
    this.settings.timeline = on;
    document.body.classList.toggle("tl-hidden", !on);
    const b = this.el.tlBtn;
    if (b) {
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
      b.setAttribute("aria-label", on ? "Hide the timeline" : "Show the timeline");
      b.title = on ? "Hide the timeline" : "Show the timeline";
    }
    if (save) this.saveSettings();
    requestAnimationFrame(() => { this.updateInsets(); this.placeEndBtn(); if (on) { this.scrollTimelineToNow(); requestAnimationFrame(() => this.scrollTimelineToNow()); } });
  }
  updateInsets(fit = false) {
    this.placeHist();
    if (this.mode === "sketch" || this.mode === "feature") this.fitToolTitle();
    const desktop = window.matchMedia("(min-width: 820px)").matches;
    const el = [this.el.params, this.el.panel, this.el.sheet].find((x) => x.classList.contains("open"));
    const z = uiZoom();
    let right = desktop && el ? (el.offsetWidth + 24) * z : 0;
    // on a phone, with a tool open: the column of view buttons down the right is a panel too — the tool's handles and
    // tags are framed clear of it (they landed under it, where a tap hits the buttons instead)
    if (!desktop && this.mode === "feature") {
      const st = this.el.stage.getBoundingClientRect();
      const lefts = [this.el.viewBtns, document.querySelector<HTMLElement>(".viewcube")].filter((x): x is HTMLElement => !!x && x.offsetParent != null).map((x) => x.getBoundingClientRect().left);
      if (lefts.length) right = Math.max(right, st.right - Math.min(...lefts) + 8);
    }
    // on a phone, a panel or the keypad along the bottom: keep the model centred in the view above it
    const kp = document.querySelector<HTMLElement>(".keypad.docked");
    const stage = this.el.stage.getBoundingClientRect();
    // (its height, not where it is: it slides up as it opens)
    const kpH = kp ? Math.max(0, stage.bottom - (window.innerHeight - kp.getBoundingClientRect().height)) : 0;
    // sketching: the drawing tools along the bottom cover the view there too
    const skt = this.mode === "sketch" ? document.querySelector<HTMLElement>(".sketchbar.open .sk-tools") : null;
    const skH = skt ? Math.max(0, stage.bottom - skt.getBoundingClientRect().top) : 0;
    const bottom = Math.max(!desktop ? Math.max(el ? el.offsetHeight * z : 0, kpH) : 0, skH);
    // (and the banner across the top: what's framed sits below it)
    const top = (parseFloat(getComputedStyle(document.body).getPropertyValue("--banner-h")) || 0) * z;
    // (what was fully in view a moment ago, measured before the panels' new cover is set)
    const was = this.lookSize ?? this.vp.visibleSize();
    this.vp.setInsets(right, bottom, top);
    if (fit) this.vp.fit(true);
    const now = this.vp.visibleSize();
    if (now[0] !== was[0] || now[1] !== was[1]) {
      if (!this.lookTimer) this.lookWas = this.lookInView(was);
      clearTimeout(this.lookTimer);
      // (once the panel's in and the view's size has settled — a phone turning round resizes in steps)
      this.lookTimer = window.setTimeout(() => this.keepLookInView(), 140);
    } else this.lookSize = now;
  }
  // ---------------------------------------------------------------- room for panels
  // A panel, the keypad or the banner opening (or the window or phone changing shape) changes how much of the view is
  // uncovered. The model slides into what's left; if what you're looking at was all in view and no longer fits, the
  // view backs off just enough — and goes back to how it was when the panel closes, unless you've moved it since.
  // Zoomed in on a detail (it wasn't all in view anyway), nothing changes zoom.

  /** the uncovered view's size when it was last checked */
  private lookSize: [number, number] | null = null;
  private lookTimer = 0;
  /** was what you're looking at all in view before the size changed? */
  private lookWas = false;
  /** the view before the panels made it back off, and where it backed off to (to go back on their closing) */
  private lookBack: { before: Shot; after: string; nav: number } | null = null;
  /** what you're looking at, as points: the open tool's work, the sketch's shapes, or the shown model */
  private lookPts(): THREE.Vector3[] {
    if (this.mode === "feature") return this.focusPending ? [] : this.workFocus(this.lastResult)?.pts ?? [];
    if (this.mode === "sketch") return this.editingSketch ? sketchPoints(this.editingSketch) : [];
    if (this.mode === "model" || this.mode === "measure" || this.mode === "section") return this.vp.scenePoints();
    return [];
  }
  private lookInView(size: [number, number]): boolean {
    const pts = this.lookPts();
    return pts.length > 0 && this.vp.pointsOnScreen(pts, this.vp.shot(), 12, 12, size).inView;
  }
  private keepLookInView() {
    if (this.vp.busy) { this.lookTimer = window.setTimeout(() => this.keepLookInView(), 200); return; } // never under a finger
    this.lookTimer = 0;
    this.lookSize = this.vp.visibleSize();
    const pts = this.lookPts();
    const back = this.lookBack;
    // the room came back: the view as it was before it backed off — when nothing's moved it since, and all still fits
    if (back) {
      if (back.after !== this.camKey() || back.nav !== this.vp.navCount) this.lookBack = null;
      else if (!pts.length || this.vp.pointsOnScreen(pts, back.before, 12).inView) { this.lookBack = null; this.vp.goTo(back.before); return; }
    }
    if (!this.lookWas || !pts.length) return;
    const cur = this.vp.shot();
    const s = this.vp.leastShot(pts, { marginPx: 12, fill: 0.8, from: cur });
    if (!s) return;
    this.vp.goTo(s);
    this.lookBack = { before: this.lookBack?.before ?? cur, after: this.camKey(), nav: this.vp.navCount };
  }

  // ================================================================ chrome
  private buildShell(root: HTMLElement) {
    const E = this.el;
    E.splash = h("div", { class: "splash" }, h("div", { class: "splash-mark" }, logo(112)), h("div", { class: "splash-text" }, "Warming up the geometry engine…"));
    E.title = h("input", { class: "doc-title", "aria-label": "Part name", onchange: (e: Event) => { this.doc.name = (e.target as HTMLInputElement).value.trim() || "Untitled part"; this.commit("Rename", false); } });
    E.sync = h("button", { class: "icon-btn sync", title: "Storage status", "aria-label": "Storage status", onclick: () => this.syncTap() });
    E.busy = h("span", { class: "busy", "aria-hidden": "true" });
    E.undo = h("button", { class: "icon-btn hist", title: "Undo (Ctrl+Z)", "aria-label": "Undo", onclick: () => this.undo() }, icon("undo", 28));
    E.redo = h("button", { class: "icon-btn hist", title: "Redo (Ctrl+Y)", "aria-label": "Redo", onclick: () => this.redo() }, icon("redo", 28));
    E.finish = h("button", { class: "btn primary finish", onclick: () => this.finishSketch(true) }, icon("check", 18), "Finish");
    E.viewOnly = h("span", { class: "view-only", title: "Shared with you — view only" }, icon("eye", 16), h("span", null, "View only"));
    E.copyMine = h("button", { class: "btn primary copy-mine", "aria-label": "Copy to my parts", onclick: () => this.copySharedToMine() }, icon("copy", 18), h("span", { class: "long" }, "Copy to my parts"), h("span", { class: "short" }, "Copy"));
    // while a tool is open: a red ✕ where the logo was, the tool's name where the part's name was, and its
    // Parameters and Confirm beside undo/redo
    // (with the keypad up, ✕ puts the keypad away first — the tool stays)
    E.toolCancel = h("button", { class: "icon-btn tool-cancel", "aria-label": "Cancel", title: "Cancel (Esc)", onclick: () => {
      if (keypadOpen()) { closeKeypad(false); return; }
      if (this.mode === "import") { this.importView?.cancel(); return; }
      // on a phone, with a sketch tool on, ✕ just puts the tool down (back to Select); in Select it leaves the sketch
      if (this.mode === "sketch" && this.skPhone() && (this.sketcher.toolId !== "select" || this.sketcher.busy)) { this.closeSkMenus(); this.sketcher.cancelTool(); return; }
      if (this.mode === "sketch") this.cancelSketch(); else this.cancelFeature();
    } }, icon("close", 28));
    E.toolTitle = h("button", { class: "tool-title", "aria-describedby": "tool-help" });
    E.toolHelp = h("div", { class: "tool-help", id: "tool-help", role: "tooltip" });
    E.paramsBtn = h("button", { class: "icon-btn params-btn", "aria-label": "Parameters", title: "Parameters", "aria-expanded": "false", onclick: () => (this.paramsOpen ? this.closeParams() : this.toggleParams(true)) }, icon("tune", 28));
    E.confirm = h("button", { class: "btn primary confirm", title: "Confirm (Enter)", onclick: () => (this.mode === "import" ? this.importView?.confirm() : this.okFeature()) }, icon("check", 18), h("span", null, "Confirm"));
    this.wireToolTitle();
    E.top = h("header", { class: "topbar" },
      // the logo is the File menu (your parts, new, import / export, share, tutorials)
      h("button", { class: "icon-btn brand", "aria-label": "File menu", title: "File", "aria-haspopup": "menu", onclick: () => this.fileMenu() }, logo(26)),
      E.toolCancel,
      // the part name with its storage badge tucked in at the end
      h("div", { class: "doc-name" }, E.title, E.sync), E.toolTitle, E.viewOnly, E.busy, h("span", { class: "grow" }), E.copyMine,
      // sketching: the switches (desktop), then Finish (the red ✕ cancels)
      E.skToggles = h("div", { class: "sk-toggles", role: "group", "aria-label": "Sketch switches" }),
      E.finish, E.paramsBtn, E.confirm,
      // command search, at the far right
      h("button", { class: "icon-btn big search-btn", "aria-label": "Search commands", title: "Search tools and commands (S)", onclick: () => this.openSearch() }, icon("search", 26)));
    E.snapHold = this.snapHoldButton();
    E.histBtns = h("div", { class: "hist-btns", role: "group", "aria-label": "Undo and redo" }, E.undo, E.redo, E.snapHold);
    // bottom right of the view: show or hide the timeline (remembered on this device)
    E.tlBtn = h("button", { class: "icon-btn hist tl-toggle", onclick: () => this.setTimelineShown(!this.settings.timeline) }, icon("timeline", 28));
    // the timeline is rolled back: one tap brings every step back (at the timeline's right end)
    E.endBtn = h("button", { class: "end-btn", title: "Jump to the end of the timeline", "aria-label": "Jump to the end of the timeline", onclick: () => this.rollbackTo(null) }, icon("toEnd", 20));
    E.viewport = h("div", { class: "viewport", id: "viewport" });
    E.hint = h("div", { class: "hint" });
    E.context = h("div", { class: "context-bar" });
    E.layersBtn = h("button", { class: "icon-btn big layers-btn", "aria-label": "Bodies and sketches", title: "Bodies & Sketches", onclick: () => this.toggleBrowser() }, icon("layers", 28));
    // what the open tool has picked (edges, faces, bodies, shapes…), listed and editable
    E.selBtn = h("button", { class: "icon-btn big sel-btn", "aria-label": "Selections", title: "Selections", "aria-expanded": "false", onclick: () => this.toggleSelections() }, icon("picks", 28), h("span", { class: "badge" }));
    E.selPop = h("div", { class: "sel-pop", role: "dialog", "aria-label": "Selections" });
    E.params = h("aside", { class: "params-panel", "aria-label": "Parameters" });
    E.viewBtns = h("div", { class: "view-btns" },
      h("button", { class: "icon-btn big", title: "Fit to what you're working on — tap again for everything (Shift+F)", "aria-label": "Fit to view", onclick: () => this.fitSmart() }, icon("fit", 28)),
      h("button", { class: "icon-btn big home-btn", title: "Home view", "aria-label": "Home view", onclick: () => this.vp.home() }, icon("home", 28)),
      // the printer's whole printable space as a shaded box (Settings → Printer & bed sets its size)
      E.volBtn = h("button", { class: "icon-btn big vol-btn", "aria-pressed": "false", onclick: () => this.setBuildVolumeShown(!this.settings.buildVolume) }, icon("buildVolume", 28)));
    E.sheet = h("section", { class: "sheet", "aria-label": "Feature options" });
    E.panel = h("aside", { class: "panel", "aria-label": "Inspect" });
    E.browser = h("aside", { class: "browser", "aria-label": "Bodies and sketches" });
    E.sketchbar = h("div", { class: "sketchbar" });
    // a tap anywhere else puts an open sketch menu away (the tap still does its job)
    document.addEventListener("pointerdown", (e) => {
      if (!(this.skTray || this.skFly) || this.mode !== "sketch") return;
      const t = e.target as Node;
      if (E.sketchbar.contains(t) || E.toolTitle.contains(t)) return;
      this.closeSkMenus(); this.renderSketchUI();
    }, true);
    E.timeline = h("div", { class: "timeline", role: "list", "aria-label": "Timeline" });
    // a click between steps (anywhere on the bare timeline) snaps the end-of-timeline slider to that gap
    E.timeline.addEventListener("click", (e) => {
      if (e.target !== E.timeline || this.mode !== "model" || this.readOnly) return;
      const gaps = this.timelineGaps();
      if (!gaps.length) return;
      let k = 0; gaps.forEach((gx, i) => { if (Math.abs(e.clientX - gx) < Math.abs(e.clientX - gaps[k])) k = i; });
      const n = this.doc.features.length;
      if (k !== (this.doc.rollback ?? n)) this.rollbackTo(k >= n ? null : k);
    });
    E.tray = h("div", { class: "tray" });
    // desktop: a category's list flies out beside the menu (hover or click), like a desktop OS menu
    E.flyout = h("div", { class: "tray flyout", role: "menu" });
    E.dock = h("nav", { class: "dock", "aria-label": "Tools" });
    E.toasts = h("div", { class: "toasts", role: "status", "aria-live": "polite" });
    E.empty = h("div", { class: "empty-state" },
      h("p", { class: "empty-title" }, "What are we making?"),
      h("div", { class: "empty-actions" },
        h("button", { class: "btn primary", onclick: () => this.startSketch() }, icon("sketch", 18), "Make Sketch"),
        h("button", { class: "btn ghost", onclick: () => this.projectsDialog() }, icon("folder", 18), "Open File"),
        h("button", { class: "btn ghost", onclick: () => this.makeDialog() }, icon("create", 18), "Templates"),
        // (where the paused Tutorial button was: the photo tool and a file to bring in, two of the quickest ways in)
        h("button", { class: "btn ghost", onclick: () => this.tracePhoto() }, icon("photo", 18), "Trace a photo"),
        h("button", { class: "btn ghost", onclick: () => this.importFile() }, icon("import", 18), "Import a file"),
        ...(TUTORIALS_PAUSED ? [] : [h("button", { class: "btn ghost", onclick: () => this.tutorial.chooser() }, icon("learn", 18), "Tutorial")])));
    E.stage = h("main", { class: "stage" }, E.viewport, E.empty, E.hint, E.layersBtn, E.selBtn, E.selPop, E.viewBtns, E.context, E.histBtns, E.tlBtn, E.sketchbar, E.sheet, E.panel, E.params, E.browser, E.toolHelp);
    // the timeline's section: its name (and where the slider is) above, the steps, and jump-to-end at the right
    E.tlStatus = h("span", { class: "tl-status" });
    E.tlSection = h("section", { class: "tl-section", "aria-label": "Timeline" },
      h("div", { class: "tl-head" }, h("span", { class: "tl-label" }, "Timeline"), E.tlStatus),
      h("div", { class: "tl-row" }, E.timeline, E.endBtn));
    root.append(E.top, E.stage, h("footer", { class: "bottom" }, E.tlSection, E.tray, E.flyout, E.dock), E.toasts, E.splash);
    this.renderDock();
    this.wireDropAndPaste();
    installBack(() => this.backStep());
  }
  /**
   * The phone's Back: closes the topmost thing open — the keypad, a menu, a dialog, a tray or panel, the tool in hand
   * (a step back inside a sketch, as Esc), the sketch itself (asking first if it has changes). False with nothing open:
   * then Back leaves DadCAD as usual.
   */
  backStep(): boolean {
    if (keypadOpen()) { closeKeypad(false); return true; }
    // (command search: Back used to leave DadCAD with it open)
    if (paletteOpen()) { closePalette(); return true; }
    if (this.pop) { this.closePopMenu(true); return true; }
    if (document.querySelector(".modal")) { this.closeModal(); return true; }
    if (this.openTray) { this.closeTray(); return true; }
    if (this.el.browser.classList.contains("open")) { this.toggleBrowser(); return true; }
    if (this.el.toolHelp.classList.contains("on")) { this.el.toolHelp.classList.remove("on"); return true; }
    // a phone's sketch menu (Draw, Constrain, Modify, More), or the desktop's list of shapes: put away before the tool
    if (this.mode === "sketch" && (this.skTray || this.skFly)) { this.closeSkMenus(); this.renderSketchUI(); return true; }
    // a tool's Parameters or Selections sheet (half a phone's screen): put away, the tool and its picks kept
    if (this.mode === "feature" && (this.selOpen || this.paramsOpen)) { if (this.selOpen) this.toggleSelections(false); else this.toggleParams(false); return true; }
    switch (this.mode) {
      case "feature": this.cancelFeature(); return true;
      case "import": this.importView?.cancel(); return true;
      case "sketch": {
        if (this.sketcher.stepBack()) return true;
        const sk = this.editingSketch;
        const changed = !!sk && (JSON.stringify(sk) !== this.sketchBefore || this.sketcher.busy);
        if (!changed) { this.finishSketch(true); return true; }
        this.modal("Leave the sketch?", h("div", null,
          h("p", { class: "muted" }, "Finish keeps what you've drawn; Discard puts the sketch back as it was."),
          h("div", { class: "row-actions end" },
            h("button", { class: "btn", onclick: () => this.closeModal() }, "Keep sketching"),
            h("button", { class: "btn danger", onclick: () => { this.closeModal(); this.cancelSketch(true); } }, "Discard"),
            h("button", { class: "btn primary", onclick: () => { this.closeModal(); this.finishSketch(true); } }, "Finish sketch"))));
        return true;
      }
      case "model":
        if (this.selection.length) { this.selection = []; this.updateSelectionHighlight(); this.renderContext(); return true; }
        return false;
      default: this.exitMode(); return true;
    }
  }
  private renderTop() {
    const E = this.el;
    (E.title as HTMLInputElement).readOnly = this.readOnly;
    if (document.activeElement !== E.title) (E.title as HTMLInputElement).value = this.doc.name;
    // rolled back, undo / redo become ◀ ▶: step the slider one place left / right (back to undo / redo at the end)
    const stepping = this.stepping();
    const look = (b: HTMLElement, name: string, label: string) => {
      if (b.dataset.look === name) return;
      b.dataset.look = name; clear(b); b.append(icon(name, name.startsWith("step") ? 24 : 28));
      b.title = label; b.setAttribute("aria-label", label.replace(/ \(.*\)$/, ""));
    };
    look(E.undo, stepping ? "stepBack" : "undo", stepping ? "Step back one step (Ctrl+Z)" : "Undo (Ctrl+Z)");
    look(E.redo, stepping ? "stepFwd" : "redo", stepping ? "Step forward one step (Ctrl+Y)" : "Redo (Ctrl+Y)");
    E.undo.classList.toggle("step", stepping); E.redo.classList.toggle("step", stepping);
    E.undo.toggleAttribute("disabled", stepping ? this.doc.rollback === 0 : !this.canUndo());
    E.redo.toggleAttribute("disabled", stepping ? false : !this.redoStack.length);
    E.finish.style.display = this.mode === "sketch" ? "" : "none";
    document.title = `${this.doc.name} · DadCAD`;
  }
  private renderSyncStatus(s: SyncStatus) {
    const el = this.el.sync; clear(el);
    // "on this device only" whenever the server hasn't the latest of this part: offline, or not pushed yet
    const local = !s.syncing && (!s.online || !this.store.onServer(this.doc.id)) && !!s.localOnly;
    el.append(icon(s.online ? "cloud" : "cloudOff", 22));
    if (local) el.append(h("span", { class: "sync-local" }, "on this device only"));
    el.className = "icon-btn sync" + (s.syncing ? " syncing" : "") + (s.online ? "" : " off") + (local ? " local" : "");
    el.title = s.syncing ? "Syncing to server…" : local ? (s.online ? "Saved on this device — sending it to the server" : "Saved on this device only — the server isn't reachable") : s.online ? "Saved to server" : "Offline — saved on this device";
    if (s.persisted === false && local) el.title += ". The browser may clear it if the device runs short of space — install DadCAD, or keep the server running";
    el.setAttribute("aria-label", el.title);
  }
  /** tapping the storage badge saves right away and says where the part lives */
  private async syncTap() {
    await this.saveNow();
    this.toast(this.store.serverOk ? "Saved to your DadCAD server" : "Saved on this device — the server isn't reachable right now");
  }
  private renderHint(text: string | null, onCancel?: () => void) {
    if (this.mode === "feature" && this.draft) { this.renderBanner(); return; }
    this.setBanner(text, "info", onCancel ? [{ label: "Cancel", run: onCancel }] : undefined);
  }
  /** `big`: a short menu shown in the large, touch-friendly style (tall rows on desktop, one row of tiles on phones) */
  private dockGroups(): { id: string; label: string; icon: string; tools: DockTool[]; big?: boolean }[] {
    const inspect = (full: boolean) => ({ id: "inspect", label: "Inspect", icon: "inspect", big: true, tools: [
      { label: "Measure", icon: "measure", key: "M", run: () => this.enterMeasure() },
      { label: "Section", icon: "section", run: () => this.enterSection() },
      { label: "Mass & Size", icon: "props", run: () => this.showProperties() },
      ...(full ? [{ label: "Overlaps", icon: "interfere", run: () => this.checkInterference() }] : []),
      { label: "Print-in-place gaps", icon: "clearance", run: () => this.enterClearance() },
      ...(full ? [{ label: "Avoid supports", icon: "supports", run: () => this.enterSupports() }] : []),
      { label: "Thin walls & details", icon: "thin", run: () => this.enterThin() },
      { label: "Print Check", icon: "printer", key: "P", run: () => this.enterPrint() },
    ] });
    const settings = { id: "settings", label: "Settings", icon: "settings", tools: [] };
    if (this.readOnly) return [
      { id: "file", label: "File", icon: "file", big: true, tools: [
        { label: "Download", icon: "download", run: () => this.exportDialog() },
        { label: "Copy to my parts", icon: "copy", run: () => this.copySharedToMine() },
      ] },
      inspect(false),
      settings,
    ];
    return [
      { id: "file", label: "File", icon: "file", big: true, tools: [
        { label: "Your parts", icon: "folder", run: () => this.projectsDialog() },
        { label: "New part", icon: "plus", run: () => this.newProject() },
        { label: "Export", icon: "export", run: () => this.exportDialog() },
        { label: "Printed versions", icon: "printer", run: () => this.printsDialog() },
        { label: "Share link", icon: "share", run: () => this.shareDialog() },
        { label: "Import", icon: "import", run: () => this.importFile() },
        { label: "Tutorials", icon: "learn", run: () => this.tutorial.chooser(), soon: TUTORIALS_PAUSED },
        ...(this.updateWaiting ? [{ label: "Update DadCAD", icon: "download", run: () => void this.updateWaiting?.() }] : []),
      ] },
      { id: "sketch", label: "Sketch", icon: "sketch", tools: [] },
      // five big categories, each opening its own short list — easy to hit with a thumb
      { id: "create", label: "Create", icon: "create", big: true, tools: [
        { label: "Import", icon: "import", sub: [
          { label: "From a file", icon: "import", run: () => this.importFile() },
          { label: "Templates", icon: "create", run: () => this.makeDialog() },
        ] },
        { label: "From Sketch", icon: "extrude", sub: [
          { label: "Extrude", icon: "extrude", key: "E", run: () => this.startFeature("extrude") },
          { label: "Revolve", icon: "revolve", key: "R", run: () => this.startFeature("revolve") },
          { label: "Sweep", icon: "sweep", run: () => this.startFeature("sweep") },
          { label: "Loft", icon: "loft", run: () => this.startFeature("loft") },
        ] },
        { label: "Shapes", icon: "box", sub: PRIMITIVES.map((p) => ({ label: p.label, icon: p.icon, run: () => this.startFeature("primitive", p.shape) })) },
        { label: "Features", icon: "hole", sub: [
          { label: "Hole", icon: "hole", key: "H", run: () => this.startFeature("hole") },
          { label: "Thread", icon: "thread", key: "T", run: () => this.startFeature("thread") },
          { label: "Text", icon: "text", run: () => this.startFeature("text") },
          { label: "Version stamp", icon: "stamp", run: () => this.startFeature("text", { stamp: true }) },
        ] },
        { label: "Library", icon: "libBoard", sub: LIBRARY_KINDS.map((k) => ({ label: k.kind === "board" ? "Boards (Pi, Arduino…)" : k.label, icon: k.icon, run: () => this.startFeature("library", { item: k.kind }) })) },
        { label: "Generators", icon: "gear", sub: [
          { label: "Gear", icon: "gear", run: () => this.startFeature("gear") },
          { label: "Hinge", icon: "hinge", run: () => this.startFeature("hinge") },
          { label: "Snap-fit", icon: "snapfit", run: () => this.startFeature("snapfit") },
        ] },
      ] },
      // three categories, each opening its own list (like Create)
      { id: "modify", label: "Modify", icon: "modify", big: true, tools: [
        { label: "Edges", icon: "fillet", sub: [
          { label: "Fillet", icon: "fillet", key: "F", run: () => this.startFeature("fillet") },
          { label: "Chamfer", icon: "chamfer", key: "C", run: () => this.startFeature("chamfer") },
          { label: "Round for printing", icon: "printRound", run: () => this.startFeature("printRound") },
        ] },
        { label: "Faces", icon: "pressPull", sub: [
          { label: "Push/Pull", icon: "pressPull", key: "Q", run: () => this.startFeature("pressPull") },
          { label: "Shell", icon: "shell", run: () => this.startFeature("shell") },
          { label: "Draft", icon: "draft", run: () => this.startFeature("draft") },
          { label: "Knurl", icon: "knurl", run: () => this.startFeature("knurl") },
          { label: "Teardrop", icon: "teardrop", run: () => this.startFeature("teardrop") },
          { label: "Split Face", icon: "splitFace", run: () => this.startFeature("splitFace") },
          { label: "Paint", icon: "paint", run: () => this.startFeature("paint") },
        ] },
        { label: "Bodies", icon: "box", sub: [
          { label: "Move / Copy", icon: "move", run: () => this.startFeature("move") },
          { label: "Pattern", icon: "pattern", run: () => this.startFeature("pattern") },
          { label: "Mirror", icon: "mirror", run: () => this.startFeature("mirror") },
          { label: "Scale", icon: "size", run: () => this.startFeature("scale") },
          { label: "Combine", icon: "combine", run: () => this.startFeature("combine") },
          { label: "Split Body", icon: "split", run: () => this.startFeature("split") },
          { label: "Delete Body", icon: "deleteBody", run: () => this.startFeature("delete") },
        ] },
      ] },
      // construction planes, axes and points: references to build on (not part of the solid)
      { id: "construct", label: "Construct", icon: "construct", big: true, tools: (["Planes", "Axes", "Points"] as const).map((g) => ({
        label: g, icon: g === "Planes" ? "cPlaneOffset" : g === "Axes" ? "cAxis" : "cPoint",
        sub: CONSTRUCT_TOOLS.filter((t) => t.group === g).map((t) => ({ label: t.label, icon: t.icon, run: () => this.startFeature("construct", t.kind) })),
      })) },
      inspect(true),
      settings,
    ];
  }
  /** everything the command search can find: the menus, the sketch tools while sketching, views and settings */
  private commands(): Command[] {
    const out: Command[] = [];
    const busy = this.mode === "feature" ? "Finish or cancel the open tool first" : undefined;
    const SYN: Record<string, string> = {
      Fillet: "round rounded radius soften edge", Chamfer: "bevel angle edge", Shell: "hollow wall thickness", Extrude: "pull push cut pad pocket 3d",
      Hole: "drill bore counterbore countersink insert heat set nut trap fit", Thread: "screw bolt tap nut", "Push/Pull": "offset face move face",
      Combine: "union join subtract boolean merge intersect", "Move / Copy": "translate rotate duplicate position", Pattern: "array repeat copies grid circular",
      Mirror: "flip symmetric", Text: "label engrave emboss letters words wrap", Knurl: "grip texture", "Split Body": "cut slice divide",
      "Print Check": "overhang support printability orientation", Measure: "distance angle size", Section: "cut away slice inside",
      "Mass & Size": "weight volume area properties", Overlaps: "interference collide intersect", "Print-in-place gaps": "clearance gap tolerance hinge moving parts fuse print in place", "Avoid supports": "overhang support teardrop elephant foot printable bridge ledge make printable", Teardrop: "horizontal hole sideways overhang roof printable", Export: "stl 3mf step save download print",
      Import: "open stl 3mf step file", "Version stamp": "revision rev date label engrave name version number print",
      "Socket head screw": "library bolt screw cap reference hardware", "Hex nut": "library nut reference hardware", Washer: "library reference hardware",
      "Heat-set insert": "library brass threaded insert reference", "Disc magnet": "library neodymium magnet reference", "Ball bearing": "library bearing 608 625 reference",
      "Boards (Pi, Arduino…)": "library raspberry pi pico arduino uno nano esp32 wemos d1 buck converter pcb board standoffs mounting holes reference",
      "Thin walls & details": "wall thickness thin fragile perimeter nozzle line width gap fuse small text engraving too fine detail",
      "Round for printing": "print friendly fillet chamfer bottom overhang vertical edges elephant foot bed soften", "Share link": "send link view", Gear: "spur helical herringbone", Hinge: "print in place", "Snap-fit": "clip hook latch",
      Draft: "taper angle mold", Loft: "blend transition", Sweep: "path follow pipe", Revolve: "lathe turn spin",
      Paint: "colour color multi colour multicolor filament ams mmu paint face", Scale: "resize size bigger smaller inches mm convert factor",
      "Split Face": "divide face region", "Delete Body": "remove erase",
      "Offset Plane": "construction plane datum workplane reference parallel distance", "Plane at Angle": "construction plane datum tilted sloped inclined hinge",
      Midplane: "construction plane datum middle centre center symmetric halfway mirror", "Plane Through 3 Points": "construction plane datum three points corners slope",
      "Tangent Plane": "construction plane datum touching round cylinder flat", "Axis Along Edge / Hole": "construction axis datum line centre center hole shaft edge",
      "Axis Through 2 Points": "construction axis datum line corners", "Axis Square to Face": "construction axis datum normal perpendicular",
      "Axis Where Planes Meet": "construction axis datum intersection line", Point: "construction point datum vertex corner centre center", Midpoint: "construction point datum middle halfway",
    };
    const walk = (tools: DockTool[], path: string) => {
      for (const t of tools) {
        if (t.sub) { walk(t.sub, `${path} › ${t.label}`); continue; }
        if (!t.run) continue;
        out.push({ label: t.label, path, icon: t.icon, keys: t.key, words: SYN[t.label], run: t.run, disabled: t.soon ? "Coming soon" : busy });
      }
    };
    if (this.mode === "sketch") {
      // while sketching: its own tools first
      const sk = this.sketcher;
      out.push({ label: "Select", path: "Sketch tools", icon: "dot", keys: "S", words: SKETCH_HELP.select, run: () => this.pickSkTool("select") });
      for (const f of DRAW) for (const t of f.tools) out.push({ label: toolName(t), path: f.tools.length > 1 ? `Sketch tools › ${f.label}` : "Sketch tools", icon: t.icon, keys: t === f.tools[0] ? f.key : undefined, words: t.hint, run: () => this.pickSkTool(t.id) });
      for (const t of CONSTRAIN) out.push({ label: toolName(t), path: "Sketch tools › Constrain", icon: t.icon, words: t.hint, run: () => this.pickSkTool(t.id) });
      for (const t of [DIMENSION, ...MODIFY, PHOTO]) out.push({ label: t.label, path: "Sketch tools", icon: t.icon, keys: t.key, words: SKETCH_HELP[t.id] ?? t.hint, run: () => this.pickSkTool(t.id) });
      out.push({ label: "Finish sketch", path: "Sketch", icon: "check", keys: "Enter", run: () => this.finishSketch(true) });
      out.push({ label: "Cancel sketch", path: "Sketch", icon: "close", run: () => this.cancelSketch() });
    }
    const sketchBusy = this.mode === "sketch" ? "Finish the sketch first" : busy;
    if (!this.readOnly) out.push({ label: "New sketch", path: "Sketch", icon: "sketch", keys: "K", words: "draw sketch plane", run: () => this.startSketch(), disabled: sketchBusy });
    for (const g of this.dockGroups()) {
      if (!g.tools.length) continue;
      const before = out.length;
      walk(g.tools, g.label);
      if (this.mode === "sketch") for (let i = before; i < out.length; i++) out[i].disabled = out[i].disabled ?? (g.id === "file" ? undefined : "Finish the sketch first");
    }
    const view = (label: string, keys: string | undefined, icn: string, words: string, run: () => void) => out.push({ label, path: "View", icon: icn, keys, words, run });
    view("Fit all", undefined, "fit", "zoom extents frame everything whole part", () => this.vp.fit());
    view("Zoom to what you're working on", "Shift+F", "fit", "fit selection focus frame zoom to selected feature sketch", () => this.fitSmart());
    view("Home view", "0", "home", "isometric reset camera cube view cube", () => this.vp.home());
    view("Front view", "1", "box", "front", () => this.vp.setView([0, -1, 0]));
    view("Right view", "3", "box", "side right", () => this.vp.setView([1, 0, 0]));
    view("Top view", "7", "box", "top plan", () => this.vp.setView([0, 0, 1], [0, 1, 0]));
    view("Bodies & Sketches", undefined, "layers", "list hide show bodies sketches", () => this.toggleBrowser());
    view(this.settings.buildVolume ? "Hide build volume" : "Show build volume", undefined, "buildVolume", "printer bed size print area build plate box", () => this.setBuildVolumeShown(!this.settings.buildVolume));
    view(this.settings.timeline ? "Hide timeline" : "Show timeline", undefined, "timeline", "history steps bottom bar", () => this.setTimelineShown(!this.settings.timeline));
    view(this.xray ? "X-ray off" : "X-ray", "X", "xray", "see through transparent ghost inside hidden translucent", () => this.setXray(!this.xray));
    const one = this.selectedBodies();
    if (one.length) {
      const st = one.every((id) => this.doc.bodies[id]?.seeThrough);
      const refd = one.every((id) => this.isReference(id));
      if (!this.readOnly) view(refd ? "Print it (not reference)" : "Make reference (don't print)", undefined, "reference", "reference non-printing ghost board model around exclude export", () => this.setReference(one, !refd));
      view(st ? "Make solid" : "Make see-through", undefined, "xray", "transparent ghost translucent body", () => { for (const id of one) this.doc.bodies[id] = { ...(this.doc.bodies[id] ?? { name: id }), seeThrough: !st }; this.commit("Body", false); this.vp.refreshVisuals((x) => this.bodyVisual(x)); this.renderBrowser(); });
    }
    view(this.settings.orbit === "classic" ? "Object Oriented orbit" : "Classic orbit", undefined, "orient", "orbit rotate turn turntable pivot object oriented", () => { this.setOrbitMode(this.settings.orbit === "classic" ? "object" : "classic"); this.toast(this.settings.orbit === "classic" ? "Classic orbit — turns round the middle of the view" : "Object Oriented orbit — turns round what you grab"); });
    view(this.settings.trackpad ? "Trackpad off" : "Trackpad on", undefined, "move", "trackpad touchpad laptop two finger scroll pinch zoom pan slide macbook", () => { this.settings.trackpad = !this.settings.trackpad; this.vp.trackpad = this.settings.trackpad; this.saveSettings(); this.toast(this.settings.trackpad ? "Trackpad — two fingers slide the view, a pinch zooms" : "Trackpad off — a scroll zooms, as a mouse wheel does"); });
    view(this.settings.ortho ? "Perspective camera" : "Orthographic camera", undefined, this.settings.ortho ? "persp" : "ortho", "camera projection", () => { this.settings.ortho = !this.settings.ortho; this.vp.setOrtho(this.settings.ortho); this.saveSettings(); });
    const hist = (label: string, keys: string, icn: string, run: () => void, ok: boolean) => out.push({ label, path: "Edit", icon: icn, keys, run, disabled: ok ? undefined : "Nothing to " + label.toLowerCase() });
    if (this.stepping()) {
      hist("Step back", "Ctrl+Z", "stepBack", () => this.undo(), this.doc.rollback! > 0);
      hist("Step forward", "Ctrl+Y", "stepFwd", () => this.redo(), true);
    } else {
      hist("Undo", "Ctrl+Z", "undo", () => this.undo(), this.canUndo());
      hist("Redo", "Ctrl+Y", "redo", () => this.redo(), this.redoStack.length > 0);
    }
    const set = (label: string, icn: string, words: string, run: () => void) => out.push({ label, path: "Settings", icon: icn, words, run });
    set("Keyboard shortcuts", "keyboard", "shortcuts keys keyboard help hotkeys gestures ? f1", () => this.shortcutsDialog());
    const sel1 = this.selectedBodies();
    if (sel1.length === 1 && !this.readOnly) out.push({ label: `Rename ${this.bodyName(sel1[0])}`, path: "Body", icon: "edit", words: "rename name body call", run: () => this.renameBody(sel1[0]) });
    set("Settings", "settings", "preferences options snapping grid units theme size bigger larger text zoom ui scale", () => this.settingsDialog());
    if (!this.readOnly) set("Variables", "params", "parameters named sizes", () => this.variablesDialog());
    set(document.documentElement.dataset.theme === "dark" ? "Light theme" : "Dark theme", "sun", "dark mode light mode appearance", () => { this.settings.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; this.applyTheme(); this.saveSettings(); });
    return out;
  }
  openSearch() {
    if (this.pop) this.closePopMenu(false);
    this.closeTray();
    openPalette(this.commands(), this.mode === "sketch" ? "Search sketch tools and commands…" : "Search tools and commands…");
  }
  /** the File menu, dropping down from the logo */
  private popDismissedAt = 0;
  fileMenu() {
    // a second tap on the logo closes it (on a touch screen that tap closes it through the backdrop, then lands here)
    if (this.closePopMenu(false) || performance.now() - this.popDismissedAt < 500) return;
    this.closeTray();
    const g = this.dockGroups().find((x) => x.id === "file"); if (!g) return;
    const at = this.el.top.querySelector(".brand")!.getBoundingClientRect();
    this.popMenu("File", at, g.tools.map((t) => t.soon ? comingSoon(menuItem(t.icon, t.label, () => {})) : menuItem(t.icon, t.label, () => { this.closePopMenu(false); t.run!(); })));
  }
  private renderDock() {
    const dock = this.el.dock; clear(dock);
    const sketching = this.mode === "sketch";
    for (const g of this.dockGroups()) {
      if (g.id === "file") continue; // under the logo, not on the rail
      // while sketching, the Sketch button finishes the sketch; Settings stays usable (snapping lives there);
      // the others wait until you're done. Cancel sits beside Finish in the top bar.
      const finish = g.id === "sketch" && sketching;
      dock.append(h("button", {
        class: `dock-btn ${g.id}-btn` + (this.openTray === g.id || finish ? " on" : ""),
        "aria-expanded": g.tools.length ? String(this.openTray === g.id) : null,
        "aria-haspopup": g.tools.length ? "menu" : null,
        title: finish ? "Finish sketch" : g.label,
        onclick: () => {
          if (finish) { this.closeTray(); this.finishSketch(true); return; }
          // Settings opens over whatever you're doing (sketch included) — it has no menu
          if (g.id === "settings") { this.closeTray(); this.settingsDialog(); return; }
          // Sketch starts a new sketch straight away; the others open their menu
          const go = () => {
            if (g.id === "sketch") { this.closeTray(); this.startSketch(); return; }
            this.openTray === g.id ? this.closeTray() : this.showTray(g.id);
          };
          // anything else on the rail while sketching cancels the sketch first (asking if anything was drawn);
          // while still choosing a plane it just stops choosing
          if (sketching) { this.closeTray(); this.cancelSketch(false, go); return; }
          if (this.mode === "pickPlane" && g.id !== "sketch") { this.exitMode(); }
          go();
        },
      }, icon(finish ? "check" : g.icon, 26), h("span", null, finish ? "Finish" : g.label)));
    }
  }
  /** a group's tools: a pop-out beside the rail on desktop, a sheet above the bar on phones */
  private showTray(id: string, subIdx?: number) {
    const g = this.dockGroups().find((x) => x.id === id)!;
    this.openTray = id;
    const tray = this.el.tray; clear(tray);
    const desktop = window.matchMedia("(min-width: 820px)").matches;
    tray.setAttribute("role", "menu");
    const cat = subIdx != null ? g.tools[subIdx] : null;
    const tools = cat?.sub ?? g.tools;
    const cats = !cat && (!!g.big || tools.some((t) => t.sub));
    tray.classList.toggle("two", desktop && tools.length > 9);
    tray.classList.toggle("cats", cats);
    // (as even as rows of up to five go: six categories are two rows of three, not five and one left over — a name
    // squeezed into a fifth of a phone broke mid-word, "Generator-s")
    const rows = Math.ceil(tools.length / 5);
    tray.style.setProperty("--cols", String(Math.max(1, Math.ceil(tools.length / Math.max(1, rows)))));
    tray.classList.toggle("sub", !!cat);
    if (cat) {
      // a category's list: a back button to the categories, and where you are
      tray.append(h("div", { class: "tray-sub-head" },
        h("button", { class: "icon-btn tray-back", "aria-label": `Back to ${g.label}`, title: `Back to ${g.label}`, onclick: () => this.showTray(id) }, icon("back", 22)),
        h("span", null, h("span", { class: "tray-crumb" }, titleCase(g.label) + " › "), titleCase(cat.label))));
    } else if (desktop) tray.append(h("div", { class: "tray-title" }, titleCase(g.label)));
    this.closeFlyout();
    tools.forEach((t, i) => {
      if (t.heading) tray.append(h("div", { class: "tray-heading" }, t.heading));
      // phones drill into a category in place; desktop opens it beside the menu (and on hover with a mouse)
      const open = t.sub ? (desktop ? () => this.openFlyout(id, i) : () => this.showTray(id, i)) : () => { this.closeTray(); t.run!(); };
      const b = this.trayItem(t, cats ? (desktop ? 24 : 30) : desktop ? 20 : 26, desktop, open);
      if (t.sub && desktop) {
        b.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") { this.hoveredCat = i; this.aimCheck(id, i, e); } });
        b.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") { this.hoveredCat = i; this.aimCheck(id, i, e); } });
        b.addEventListener("pointerleave", () => { if (this.hoveredCat === i) this.hoveredCat = null; });
      } else if (desktop) b.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") this.closeFlyout(); });
      tray.append(b);
    });
    tray.classList.add("open");
    this.renderDock();
    if (desktop) {
      // top level with the button that opened it; if it's too tall for that, as low as it can sit without
      // covering the history bar (and never above the top of the 3D view — it scrolls inside instead)
      // (renderDock just rebuilt the buttons, so look the button up again rather than using the clicked one)
      const a = this.el.dock.querySelector(`.${id}-btn`)?.getBoundingClientRect();
      const d = this.el.dock.getBoundingClientRect();
      const stage = this.el.stage.getBoundingClientRect(), tl = this.el.tlSection.getBoundingClientRect();
      const floor = (tl.height ? tl.top : stage.bottom) - 8, ceil = stage.top + 8;
      tray.style.left = zpx(d.right + 8);
      tray.style.top = zpx(ceil);
      tray.style.maxHeight = zpx(floor - ceil);
      const hgt = tray.offsetHeight * uiZoom();
      tray.style.top = zpx(Math.max(ceil, Math.min(a ? a.top : ceil, floor - hgt)));
    } else { tray.style.left = ""; tray.style.top = ""; tray.style.maxHeight = ""; }
  }
  private trayItem(t: DockTool, size: number, desktop: boolean, open: () => void) {
    return h("button", { class: "tray-btn" + (t.sub ? " tray-cat" : ""), role: "menuitem", "aria-haspopup": t.sub ? "menu" : null, "aria-expanded": t.sub ? "false" : null, title: t.label + (t.key ? ` (${t.key})` : ""), onclick: open },
      icon(t.icon, size), h("span", null, titleCase(t.label)), t.key && desktop ? h("kbd", null, t.key) : null,
      t.sub && desktop ? icon("chevron", 18) : null);
  }
  private flyoutCat: number | null = null;
  private flyoutTimer = 0;
  private hoveredCat: number | null = null;
  private aimTimer = 0;
  private lastPtr: [number, number] | null = null;
  /**
   * The pointer over a category: open its list straight away — unless it's moving towards the list that's already
   * open (rightwards, inside the triangle from where it just was to that list's near edge), cutting across this row
   * on its way there. Then hold off, re-checking on every movement, and switch as soon as it pauses here.
   */
  private aimCheck(id: string, i: number, e: PointerEvent) {
    clearTimeout(this.aimTimer);
    if (this.flyoutCat === i) return;
    const fl = this.el.flyout, from = this.lastPtr, p: [number, number] = [e.clientX, e.clientY];
    let aiming = false;
    if (this.flyoutCat != null && fl.classList.contains("open") && from) {
      const r = fl.getBoundingClientRect();
      aiming = p[0] - from[0] > 0.5 && inTriangle(p, from, [r.left, r.top], [r.left, r.bottom]);
    }
    if (!aiming) { this.openFlyout(id, i); return; }
    this.aimTimer = window.setTimeout(() => { if (this.hoveredCat === i) this.openFlyout(id, i); }, 110);
  }
  /** desktop: show a category's list to the right of the menu (placed by placeFlyout) */
  private openFlyout(id: string, i: number) {
    clearTimeout(this.flyoutTimer);
    if (this.flyoutCat === i && this.el.flyout.classList.contains("open")) return;
    const g = this.dockGroups().find((x) => x.id === id); const cat = g?.tools[i]; if (!cat?.sub) return;
    this.flyoutCat = i;
    const fl = this.el.flyout; clear(fl);
    fl.append(h("div", { class: "tray-title" }, titleCase(cat.label)));
    for (const t of cat.sub) fl.append(this.trayItem(t, 20, true, () => { this.closeTray(); t.run!(); }));
    this.el.tray.querySelectorAll<HTMLElement>(".tray-cat").forEach((b, k) => { b.classList.toggle("open", k === i); b.setAttribute("aria-expanded", String(k === i)); });
    fl.classList.add("open");
    this.placeFlyout(i);
  }
  /**
   * Where a category's list goes, beside the menu (for any rail menu with categories), trying in turn:
   *  1. its top level with the top of the menu,
   *  2. its bottom level with the bottom of the menu,
   *  3. its top level with the top of the category's own row —
   * taking the first that sits right beside that row (so the list is next to what opened it) and fits between
   * the top of the 3D view and the history bar. If none fits, the last is nudged just enough to fit.
   */
  private placeFlyout(i: number) {
    const fl = this.el.flyout;
    const tr = this.el.tray.getBoundingClientRect();
    const row = this.el.tray.querySelectorAll<HTMLElement>(".tray-cat")[i]?.getBoundingClientRect();
    const stage = this.el.stage.getBoundingClientRect(), tl = this.el.tlSection.getBoundingClientRect();
    const floor = (tl.height ? tl.top : stage.bottom) - 8, ceil = stage.top + 8;
    fl.style.left = zpx(tr.right + 6);
    fl.style.top = zpx(ceil);
    fl.style.maxHeight = zpx(floor - ceil);
    const hgt = fl.offsetHeight * uiZoom();
    const fits = (top: number) => top >= ceil - 0.5 && top + hgt <= floor + 0.5;
    const beside = (top: number) => !row || (top <= row.top + 0.5 && top + hgt >= row.bottom - 0.5);
    const tries = [tr.top, tr.bottom - hgt, row ? row.top : tr.top];
    const top = tries.find((t) => fits(t) && beside(t)) ?? Math.max(ceil, Math.min(tries[2], floor - hgt));
    fl.style.top = zpx(top);
  }
  private closeFlyout() {
    clearTimeout(this.flyoutTimer); clearTimeout(this.aimTimer);
    this.flyoutCat = null;
    this.el.flyout.classList.remove("open");
    this.el.tray.querySelectorAll<HTMLElement>(".tray-cat.open").forEach((b) => { b.classList.remove("open"); b.setAttribute("aria-expanded", "false"); });
  }
  private closeTray() {
    this.closeFlyout();
    if (!this.openTray && !this.el.tray.classList.contains("open")) return;
    this.openTray = null; this.el.tray.classList.remove("open"); this.renderDock();
  }
  /**
   * Touch screens: while the on-screen keyboard is up (a text box has focus), the app shrinks to the part of the
   * screen the keyboard leaves and puts away the rail, the timeline and the sketch tool row, so the view keeps as
   * much room as it can. Everything comes back when the keyboard goes.
   */
  private watchKeyboard() {
    const vv = window.visualViewport;
    const textLike = (el: Element | null) => {
      if (!(el instanceof HTMLElement) || (el as HTMLInputElement).readOnly) return false;
      if (el.tagName === "TEXTAREA" || el.isContentEditable) return true;
      return el.tagName === "INPUT" && !["range", "checkbox", "radio", "button", "submit", "file", "color"].includes((el as HTMLInputElement).type);
    };
    let raf = 0, poll = 0, fullH = 0, fullW = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        // the keyboard is up when a text box has focus and the visible area has shrunk (a box can keep its focus
        // after the keyboard is put away, e.g. with Android's back gesture)
        const vh = vv?.height ?? window.innerHeight, vw = vv?.width ?? window.innerWidth;
        if (Math.abs(vw - fullW) > 2) { fullW = vw; fullH = vh; } // turned the phone round: start again
        fullH = Math.max(fullH, vh, document.body.classList.contains("kb") ? 0 : window.innerHeight);
        const typing = touchUI() && textLike(document.activeElement) && (!vv || vh < fullH - 120);
        const was = document.body.classList.contains("kb");
        document.body.classList.toggle("kb", typing);
        // fit the app to what's visible above the keyboard (iOS lays the keyboard over the page instead of resizing it)
        if (vv && typing) { document.documentElement.style.setProperty("--app-h", `${Math.round(vv.height)}px`); if (vv.offsetTop) window.scrollTo(0, 0); }
        else document.documentElement.style.removeProperty("--app-h");
        if (was !== typing) setTimeout(() => this.updateInsets(), 30);
        // a focused box that's removed from the page (a panel redrawn, a window closed) never says it lost focus:
        // keep checking while the keyboard is thought to be up
        clearInterval(poll);
        if (typing) poll = window.setInterval(() => { if (!textLike(document.activeElement)) update(); }, 300);
      });
    };
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", () => setTimeout(update, 0));
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    update(); // measure the screen without a keyboard
  }
  /** tapping anywhere outside an open tool menu puts it away (the tap still does its job) */
  private watchTrayOutside() {
    document.addEventListener("pointerdown", (e) => {
      if (!this.openTray) return;
      const t = e.target as Element | null;
      if (!t || this.el.tray.contains(t) || this.el.flyout.contains(t) || this.el.dock.contains(t)) return;
      this.closeTray();
    }, true);
    // the pointer leaving the menu and its fly-out altogether puts the fly-out away (the menu stays); a short
    // grace period lets it cross the gap between them, or cut the corner diagonally, without flicker
    const leave = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const to = e.relatedTarget as Node | null;
      if (to && (this.el.tray.contains(to) || this.el.flyout.contains(to))) return;
      clearTimeout(this.flyoutTimer);
      this.flyoutTimer = window.setTimeout(() => this.closeFlyout(), 280);
    };
    const back = () => clearTimeout(this.flyoutTimer);
    // where the pointer was a moment ago, for the safe triangle (sampled a few pixels apart so it has a direction)
    this.el.tray.addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      const p: [number, number] = [e.clientX, e.clientY];
      if (!this.lastPtr || Math.hypot(p[0] - this.lastPtr[0], p[1] - this.lastPtr[1]) > 3) this.lastPtr = p;
    });
    for (const el of [this.el.tray, this.el.flyout]) { el.addEventListener("pointerleave", leave); el.addEventListener("pointerenter", back); }
    window.addEventListener("resize", () => this.closeTray());
  }

  private renderContext(actions?: { label: string; icon: string; run: () => void; primary?: boolean }[], title?: string) {
    queueMicrotask(() => this.placeHist()); // the action bar may now cover the bottom left
    const el = this.el.context; clear(el);
    if (this.mode !== "model") { el.classList.remove("on"); return; }
    let acts = actions;
    const explicit = !!actions;
    if (!acts) {
      const sel = this.selection;
      acts = [];
      const faces = sel.filter((p) => p.kind === "face") as Extract<Pick, { kind: "face" }>[];
      const edges = sel.filter((p) => p.kind === "edge");
      const bodies = sel.filter((p) => p.kind === "body");
      const shapes = sel.filter((p) => p.kind === "profile") as Extract<Pick, { kind: "profile" }>[];
      const wholeSketches = sel.filter((p) => p.kind === "sketch") as Extract<Pick, { kind: "sketch" }>[];
      const cons = sel.filter((p) => p.kind === "construct") as Extract<Pick, { kind: "construct" }>[];
      if (cons.length && !this.readOnly) {
        const ids = cons.map((c) => c.id);
        const one = cons.length === 1 ? this.feature(cons[0].id) as ConstructFeature | undefined : undefined;
        if (one && cons[0].shape === "plane" && sel.length === 1) acts.push({ label: "Sketch", icon: "sketch", primary: true, run: () => this.startSketch() });
        if (cons.some((c) => c.shape === "plane") && this.bodyIds().length) acts.push({ label: "Mirror", icon: "mirror", run: () => this.startFeature("mirror") }, { label: "Split", icon: "split", run: () => this.startFeature("split") });
        if (cons.some((c) => c.shape === "axis" || c.shape === "point") && this.bodyIds().length) acts.push({ label: "Pattern round", icon: "pattern", run: () => this.startFeature("pattern") });
        if (one) acts.push({ label: "Edit", icon: "edit", run: () => { this.selection = []; this.editFeature(one); } });
        acts.push({ label: "Hide", icon: "eyeOff", run: () => this.setConstructVisible(ids, false) });
        acts.push({ label: "Delete", icon: "trash", run: () => this.deleteConstructs(ids) });
      }
      if (wholeSketches.length && !this.readOnly) {
        const sk = this.feature(wholeSketches[0].sketch) as SketchFeature | undefined;
        if (sk && wholeSketches.length === 1) acts.push({ label: "Edit sketch", icon: "sketch", primary: true, run: () => { this.selection = []; this.editFeature(sk); } });
        acts.push({ label: "Hide", icon: "eyeOff", run: () => { for (const p of wholeSketches) { const f = this.feature(p.sketch) as SketchFeature | undefined; if (f) f.visible = false; } this.selection = this.selection.filter((p) => p.kind !== "sketch"); this.commit("Sketch visibility", false); this.renderSketchDisplays(); this.updateSelectionHighlight(); this.renderContext(); this.renderBrowser(); } });
        if (sk && wholeSketches.length === 1) acts.push({ label: "DXF / SVG", icon: "export", run: () => this.exportDrawing(sketchToPrims(sk), sk.name, false) });
        acts.push({ label: "Delete", icon: "trash", run: () => this.deleteSelection() });
      }
      if (shapes.length) {
        const sk = this.feature(shapes[0].sketch) as SketchFeature | undefined;
        acts.push({ label: "Extrude", icon: "extrude", primary: true, run: () => this.startFeature("extrude") }, { label: "Revolve", icon: "revolve", run: () => this.startFeature("revolve") });
        if (sk) acts.push({ label: "Edit sketch", icon: "sketch", run: () => { this.selection = []; this.editFeature(sk); } });
      }
      // a round or hole still part of an imported solid: tried on its own as a step
      if (sel.length === 1 && faces.length === 1 && faces[0].faceType !== "PLANE" && !this.readOnly && this.importedSolid(faces[0].body))
        acts.push({ label: "Make this a step", icon: "magic", primary: true, run: () => void this.makeThisAStep(faces[0]) });
      if (sel.length === 1 && faces[0]?.faceType === "PLANE") acts.push({ label: "Sketch", icon: "sketch", primary: true, run: () => this.startSketch() }, { label: "Push/Pull", icon: "pressPull", run: () => this.startFeature("pressPull") }, { label: "Hole", icon: "hole", run: () => this.startFeature("hole") }, { label: "Text", icon: "text", run: () => this.startFeature("text") }, { label: "Add shape", icon: "box", run: () => this.startFeature("primitive", "box") },
        { label: "DXF / SVG", icon: "export", run: () => void this.exportFaceOutline(faces[0]) });
      else if (faces.length > 1 && faces.every((f) => f.faceType === "PLANE") && !edges.length) acts.push({ label: "Push/Pull", icon: "pressPull", run: () => this.startFeature("pressPull") });
      if (faces.some((f) => f.faceType === "CYLINDRE")) acts.push({ label: "Thread", icon: "thread", primary: !acts.length, run: () => this.startFeature("thread") }, { label: "Knurl", icon: "knurl", run: () => this.startFeature("knurl") }, ...(sel.length === 1 ? [{ label: "Text", icon: "text", run: () => this.startFeature("text") }] : []),
        ...(faces.every((f) => f.faceType === "CYLINDRE") ? [{ label: "Teardrop", icon: "teardrop", run: () => this.startFeature("teardrop") }] : []));
      if (edges.length) acts.push({ label: "Fillet", icon: "fillet", primary: true, run: () => this.startFeature("fillet") }, { label: "Chamfer", icon: "chamfer", run: () => this.startFeature("chamfer") });
      if (faces.length && !edges.length) acts.push({ label: "Shell", icon: "shell", run: () => this.startFeature("shell") }, { label: "Draft", icon: "draft", run: () => this.startFeature("draft") }, { label: "Paint", icon: "paint", run: () => this.startFeature("paint") },
        { label: "Round edges", icon: "fillet", run: () => this.startFeature("fillet") }, { label: "Bevel edges", icon: "chamfer", run: () => this.startFeature("chamfer") });
      // body actions live in the body context menu (bodiesMenu), never in this bar
      if (bodies.length) return void el.classList.remove("on");
      if (this.readOnly) acts.length = 0;
      if (sel.length === 2 && !shapes.length) acts.push({ label: "Measure", icon: "measure", run: () => this.enterMeasure() });
      if (sel.length) acts.push({ label: "Clear", icon: "close", run: () => { this.selection = []; this.updateSelectionHighlight(); this.renderContext(); } });
      title = sel.length ? describeSelection(sel) : undefined;
    }
    // the sizes of the step that made what's selected: change them right here
    const sizes = !actions && !this.readOnly ? this.selectionSizes() : [];
    el.classList.toggle("on", !!acts.length || !!sizes.length);
    if (!acts.length && !sizes.length) return;
    // the actions first (what you'd do next), then the sizes — on a phone each is its own row, so neither pushes the
    // other off the screen
    const row = h("div", { class: "ctx-acts" });
    // the first few as chips; the rest under More (a row of a dozen chips runs off the screen, and finding one there
    // is slower than one tap more); Clear last, as a small ✕
    const clearAct = acts.find((a) => a.label === "Clear"), main = acts.filter((a) => a !== clearAct);
    const desktop = window.matchMedia("(min-width: 820px)").matches;
    const fill = (room: number, how: "title" | "wrap" | "none") => {
      clear(row);
      if (title && how !== "none") row.append(h("span", { class: "ctx-title" + (how === "wrap" ? " wrap" : "") }, title));
      const shown = main.length > room ? main.slice(0, Math.max(1, room - 1)) : main, rest = main.length > room ? main.slice(Math.max(1, room - 1)) : [];
      row.append(...shown.map((a) => h("button", { class: "chip" + (a.primary ? " primary" : ""), onclick: () => a.run() }, icon(a.icon, 18), a.label)));
      if (rest.length) {
        const more: HTMLButtonElement = h("button", { class: "chip", "aria-haspopup": "menu", onclick: () => this.popMenu(title ?? "More", more.getBoundingClientRect(), rest.map((a) => menuItem(a.icon, a.label, () => { this.closePopMenu(false); a.run(); }))) }, icon("more", 18), "More") as HTMLButtonElement;
        row.append(more);
      }
      if (clearAct) row.append(h("button", { class: "chip ctx-clear", "aria-label": "Clear selection", title: "Clear selection", onclick: () => clearAct.run() }, icon("close", 18)));
    };
    fill(desktop ? 6 : 3, "title");
    el.append(row);
    if (sizes.length) el.append(h("div", { class: "ctx-sizes" }, ...sizes));
    // a phone too narrow for them all: the title takes two lines; then it goes (what's picked is lit up on the model);
    // then a chip at a time goes under More — rather than the last ones running off the edge, half a word showing
    if (!desktop) {
      const over = () => row.scrollWidth > row.clientWidth + 1;
      let how: "title" | "wrap" | "none" = "title";
      if (over() && title) fill(3, how = "wrap");
      if (over() && title && !explicit) fill(3, how = "none");
      // (two: one chip and More; one: the same, for a pair that still won't fit)
      for (let room = 2; room >= 1 && over(); room--) fill(room, how);
    }
    el.scrollLeft = 0; // (a new selection starts at the start, not wherever the last one was swiped to)
  }
  /**
   * What's selected (a face or an edge, or a body): the step that made it — the latest one that worked on that
   * body where the pick is — and its sizes as boxes to type into (a box's width, depth and height; an extrusion's
   * distance; a hole's diameter and depth; a fillet's radius). Changing one changes that step.
   */
  private selectionSizes(): HTMLElement[] {
    const sel = this.selection;
    if (sel.length !== 1) return [];
    const p = sel[0] as any;
    if (!["face", "edge", "body"].includes(p.kind)) return [];
    const body: string = p.body, at: Vec3 | null = p.kind === "body" ? null : p.point;
    const KEYS: Record<string, string[]> = {
      primitive: ["params.width", "params.depth", "params.height", "params.diameter", "params.top", "params.inner", "params.tube", "params.radius"],
      extrude: ["distance", "distance2"], pressPull: ["distance"], revolve: ["angle"], hole: ["diameter", "depth"],
      fillet: ["radius"], chamfer: ["distance"], shell: ["thickness"], text: ["size", "depth"],
    };
    const feats = this.activeFeatures();
    let f: Feature | undefined;
    for (let i = feats.length - 1; i >= 0 && !f; i--) {
      const g = feats[i], st = this.status.get(g.id);
      if (!KEYS[g.type] || g.suppressed || st?.error) continue;
      if (!(st?.bodies ?? []).includes(body) && g.id !== body) continue;
      if (at) {
        const b = st?.box; if (!b) continue;
        const pad = 0.05 + 1e-3 * Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]);
        if (![0, 1, 2].every((k) => at[k] >= b[0][k] - pad && at[k] <= b[1][k] + pad)) continue;
      } else if (g.id !== body) continue;
      f = g;
    }
    if (!f) return [];
    const ff = f;
    const fields = FEATURES[ff.type].fields(ff, this).filter((x: any) => x.kind === "expr" && KEYS[ff.type].includes(x.key) && (!x.show || x.show(ff)) && getPath(ff, x.key) != null) as any[];
    return fields.slice(0, 4).map((fld) => {
      const kind = fld.unit === "angle" ? "angle" : fld.unit === "count" ? "count" : "len";
      const ctx = { ...this.evalCtx(), units: this.doc.units, angle: kind !== "len" };
      const valid = (s: string) => { try { evaluate(s, ctx); return true; } catch { return false; } };
      const box = numBox({ value: String(getPath(ff, fld.key)), label: `${ff.name} · ${fld.label}`, kind, units: this.doc.units, vars: this.doc.params.map((q) => q.name), key: fld.key, valid,
        onDone: (s) => { if (!valid(s)) { box.set(String(getPath(ff, fld.key))); return; } setPath(ff, fld.key, s); this.commit(`${ff.name}: ${fld.label}`); } });
      return h("label", { class: "ctx-size", title: `${ff.name} — ${fld.label}` }, h("span", null, fld.label.replace(/ \(.*\)$/, "")), box);
    });
  }
  renameBody(id: string) {
    const inp = h("input", { class: "input", value: this.bodyName(id) }) as HTMLInputElement;
    this.modal("Rename body", h("div", null, inp, h("div", { class: "row-actions end" },
      h("button", { class: "btn primary", onclick: () => { this.setBodyMeta(id, { name: inp.value.trim() || this.bodyName(id) }); this.closeModal(); } }, "Rename"))));
    setTimeout(() => readyInput(inp), 50);
  }

  /** while the end-of-timeline marker is being dragged, the timeline isn't rebuilt under the finger */
  private markerDrag = false;
  private markerTimer = 0;
  /**
   * The end-of-timeline marker: drag it left to step back through the history (later steps grey out and
   * drop out of the model) and right to bring them back. Tap it to jump to the end.
   */
  private rollbackMarker(): HTMLElement {
    const tl = this.el.timeline;
    const atEnd = this.doc.rollback == null;
    const m = h("button", { class: "tl-marker", role: "slider", "aria-label": "End of timeline — drag to step back or forward", "aria-valuemin": "0", "aria-valuemax": String(this.doc.features.length), "aria-valuenow": String(this.doc.rollback ?? this.doc.features.length),
      title: atEnd ? "Drag left to step back through your history" : "Drag to step back or forward · tap to jump to the end" });
    let start: number | null = null, sx = 0, moved = false, cur = 0, scrollRaf = 0, lastX = 0;
    const items = () => [...tl.querySelectorAll<HTMLElement>(".tl-item")];
    // the marker element never moves in the DOM while dragging (that would drop the pointer capture):
    // it slides with a transform to the gap it's over, and the steps after that gap grey out
    let shift = 0;
    const gaps = () => { const g = this.timelineGaps(); return g.length ? g : [0]; };
    const gapAt = (x: number) => { const g = gaps(); let best = 0; g.forEach((gx, i) => { if (Math.abs(x - gx) < Math.abs(x - g[best])) best = i; }); return best; };
    const place = (k: number) => {
      const r = m.getBoundingClientRect(), natural = r.left + r.width / 2 - shift;
      shift = gaps()[k] - natural;
      m.style.transform = `translateX(${shift.toFixed(1)}px)`;
      if (k === cur) return;
      cur = k;
      const its = items();
      its.forEach((el, i) => el.classList.toggle("rolled", i >= k));
      m.setAttribute("aria-valuenow", String(k));
      // live preview of the model at that point (only the last position gets built)
      this.doc.rollback = k >= its.length ? null : k;
      clearTimeout(this.markerTimer);
      // …and frame it, so whatever is left (or comes back) is in view
      this.markerTimer = window.setTimeout(() => { this.showOnNextResult = true; this.rebuild(); }, 60);
    };
    const edgeScroll = () => {
      scrollRaf = 0; if (start == null) return;
      const r = tl.getBoundingClientRect();
      const v = lastX < r.left + 36 ? -10 : lastX > r.right - 36 ? 10 : 0;
      if (v) { tl.scrollLeft += v; place(gapAt(lastX)); scrollRaf = requestAnimationFrame(edgeScroll); }
    };
    m.addEventListener("pointerdown", (e) => {
      if (this.mode !== "model" || this.readOnly || !e.isPrimary) return;
      e.preventDefault();
      capture(m, e.pointerId);
      start = this.doc.rollback ?? this.doc.features.length; cur = start; sx = e.clientX; moved = false; shift = 0;
      this.markerDrag = true; m.classList.add("dragging");
    });
    m.addEventListener("pointermove", (e) => {
      if (start == null) return;
      if (!moved && Math.abs(e.clientX - sx) < 4) return;
      moved = true; lastX = e.clientX;
      place(gapAt(e.clientX));
      if (!scrollRaf) scrollRaf = requestAnimationFrame(edgeScroll);
    });
    const end = (e: PointerEvent) => {
      if (start == null) return;
      try { m.releasePointerCapture(e.pointerId); } catch { /* */ }
      const from = start; start = null; this.markerDrag = false; m.classList.remove("dragging");
      clearTimeout(this.markerTimer);
      if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
      if (!moved) { if (this.doc.rollback != null) this.rollbackTo(null); return; }
      if ((this.doc.rollback ?? this.doc.features.length) !== from) this.settleRollback();
      else this.renderTimeline();
    };
    m.addEventListener("pointerup", end);
    m.addEventListener("pointercancel", end);
    m.addEventListener("keydown", (e) => {
      // keyboard: arrows step one feature at a time
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault(); e.stopPropagation();
      const n = this.doc.features.length, k = this.doc.rollback ?? n;
      const next = Math.max(0, Math.min(n, k + (e.key === "ArrowLeft" ? -1 : 1)));
      if (next !== k) { this.rollbackTo(next); requestAnimationFrame(() => (this.el.timeline.querySelector(".tl-marker") as HTMLElement | null)?.focus()); }
    });
    return m;
  }
  /** screen x of each place the end-of-timeline slider can sit: before the first step, between steps, after the last */
  private timelineGaps(): number[] {
    const its = [...this.el.timeline.querySelectorAll<HTMLElement>(".tl-item")].map((el) => el.getBoundingClientRect());
    if (!its.length) return [];
    return [its[0].left - 9, ...its.slice(1).map((r, i) => (its[i].right + r.left) / 2), its[its.length - 1].right + 9];
  }
  private renderTimeline() {
    this.placeEndBtn();
    if (this.markerDrag) return;
    const tl = this.el.timeline; clear(tl);
    const fs = this.doc.features;
    this.el.empty.classList.toggle("on", !fs.length && this.mode === "model");
    if (this.el.empty.classList.contains("on")) requestAnimationFrame(() => this.placeEmpty());
    const rb = this.doc.rollback ?? fs.length;
    if (!fs.length) { tl.append(h("span", { class: "tl-empty" }, "Empty for now — start with a sketch, or drop in a shape from Create.")); return; }
    const canRoll = this.mode === "model" && !this.readOnly;
    // between steps: a dot to tap (the slider jumps there), or the slider itself where it sits
    const gap = (k: number) => {
      if (k === rb) return this.rollbackMarker();
      const label = k >= fs.length ? "Show every step" : k === 0 ? "Roll back to before the first step" : `Roll back to after ${fs[k - 1].name}`;
      return canRoll
        ? h("button", { class: "tl-gap" + (k > rb ? " rolled" : ""), title: label, "aria-label": label, onclick: () => this.rollbackTo(k >= fs.length ? null : k) }, h("i"))
        : h("span", { class: "tl-gap" + (k > rb ? " rolled" : ""), "aria-hidden": "true" }, h("i"));
    };
    fs.forEach((f, i) => {
      // (nothing before the first step, unless the slider is there)
      if (i > 0 || rb === 0) tl.append(gap(i));
      const st = this.status.get(f.id);
      const def = FEATURES[f.type];
      const ic = f.type === "sketch" ? "sketch" : f.type === "primitive" ? (f as any).shape === "box" ? "box" : (f as any).shape : f.type === "import" ? "import" : f.type === "construct" ? constructTool(f.kind).icon : def?.icon ?? "dot";
      const chip = h("button", {
        class: "tl-item" + (i >= rb ? " rolled" : "") + (f.suppressed ? " supp" : "") + ((f as SketchFeature | ConstructFeature).removed ? " kept" : "") + (st?.error ? " err" : st?.warning ? " warn" : "") + ((this.draft?.id === f.id || this.editingSketch?.id === f.id) ? " editing" : ""),
        role: "listitem", title: `${f.name}${(f as SketchFeature | ConstructFeature).removed ? " — deleted, but kept for what's built from it (long-press to restore)" : ""}${st?.error ? " — " + st.error : st?.warning ? " — " + st.warning : ""}`,
        onclick: () => this.editFeature(f),
        oncontextmenu: (e: MouseEvent) => { e.preventDefault(); this.featureMenu(f, i, new DOMRect(e.clientX, e.clientY, 0, 0)); },
      }, h("span", { class: "tl-icon" }, icon(ic, 18)), h("span", { class: "tl-name" }, f.name));
      let lt = 0;
      chip.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") lt = window.setTimeout(() => { this.featureMenu(f, i); lt = -1; }, 500); });
      chip.addEventListener("pointerup", (e) => { if (lt > 0) clearTimeout(lt); if (lt === -1) { e.preventDefault(); e.stopPropagation(); } });
      chip.addEventListener("click", (e) => { if (lt === -1) { e.stopImmediatePropagation(); lt = 0; } }, true);
      chip.addEventListener("pointerleave", () => { if (lt > 0) clearTimeout(lt); });
      tl.append(chip);
    });
    tl.append(gap(fs.length));
    // keep the end visible (or, rolled back, the slider)
    requestAnimationFrame(() => this.scrollTimelineToNow());
  }
  /** show the latest steps (or, rolled back, the slider) — a hidden timeline can't scroll, so this runs again as it opens */
  private scrollTimelineToNow() {
    const tl = this.el.timeline as HTMLElement;
    if (!tl.clientWidth) return;
    const n = this.doc.features.length, rb = this.doc.rollback ?? n;
    if (rb >= n) { tl.scrollLeft = tl.scrollWidth; return; }
    const m = tl.querySelector<HTMLElement>(".tl-marker"); if (!m) return;
    const r = m.getBoundingClientRect(), t = tl.getBoundingClientRect();
    if (r.left < t.left + 80 || r.right > t.right - 40) tl.scrollLeft += r.left - (t.left + t.width / 2);
  }
  /** the jump-to-end button shows while the timeline is rolled back (and nothing else is open) */
  private placeEndBtn() {
    const b = this.el.endBtn as HTMLElement | undefined; if (!b) return;
    const n = this.doc.features.length, rb = this.doc.rollback;
    b.classList.toggle("on", rb != null && this.mode === "model" && !this.readOnly);
    const st = this.el.tlStatus as HTMLElement | undefined;
    if (st) {
      st.textContent = !n ? "" : rb != null ? `Rolled back · ${rb} of ${n} step${n === 1 ? "" : "s"}` : `${n} step${n === 1 ? "" : "s"}`;
      st.classList.toggle("rolled", rb != null);
    }
  }
  /** a step's menu: at the pointer for a right-click, else as a sheet */
  private featureMenu(f: Feature, i: number, at?: DOMRect) {
    const st = this.status.get(f.id);
    const close = () => { if (at) this.closePopMenu(false); else this.closeModal(); };
    const items = [
      st?.error ? h("p", { class: "sheet-status err" }, icon("warning", 16), st.error) : null,
      this.hasBrokenRefs(f) && !this.readOnly ? menuItem("undo", "Restore what it's built on", () => { close(); this.restoreRefs(f); }) : null,
      (f as SketchFeature | ConstructFeature).removed && !this.readOnly ? menuItem("undo", "Restore", () => {
        close(); delete (f as SketchFeature | ConstructFeature).removed; (f as SketchFeature | ConstructFeature).visible = true;
        this.commit(`Restore ${f.name}`, false); this.renderConstructs(); this.renderSketchDisplays(); this.renderBrowser(); this.toast(`Restored ${f.name}`);
      }) : null,
      menuItem("edit", "Edit", () => { close(); this.editFeature(f); }),
      // (the same Rename as everywhere: on a phone the box waits for your tap — it never throws the keyboard up by itself)
      menuItem("edit", "Rename", () => { close(); this.renameFeature(f); }),
      f.type === "sketch" ? menuItem((f as SketchFeature).visible === false ? "eye" : "eyeOff", (f as SketchFeature).visible === false ? "Show sketch" : "Hide sketch", () => { (f as SketchFeature).visible = (f as SketchFeature).visible === false; if ((f as SketchFeature).visible) delete (f as SketchFeature).removed; this.commit("Sketch visibility", false); this.renderSketchDisplays(); close(); }) : null,
      menuItem("rollback", "Roll back to here", () => { close(); this.rollbackTo(i + 1 >= this.doc.features.length ? null : i + 1); }),
      menuItem("suppress", f.suppressed ? "Unsuppress" : "Suppress", () => { close(); this.toggleSuppress(f); }),
      menuItem("trash", "Delete", () => { close(); this.deleteFeature(f); }, true),
    ];
    if (at) this.popMenu(f.name, at, items);
    else this.modal(f.name, h("div", { class: "menu-list" }, ...items));
  }
  toggleBrowser() { this.el.browser.classList.toggle("open"); this.renderBrowser(); }
  closeBrowser() { if (this.el.browser.classList.contains("open")) { this.el.browser.classList.remove("open"); this.renderBrowser(); } }
  /** tapping anywhere outside the open Bodies & Sketches panel puts it away (the tap still does its job) */
  private watchBrowserOutside() {
    document.addEventListener("pointerdown", (e) => {
      const b = this.el.browser;
      if (!b.classList.contains("open")) return;
      const t = e.target as Element | null;
      // inside the panel, its toggle button, or something it opened (body menu, rename dialog) doesn't count
      if (!t || b.contains(t) || t.closest(".layers-btn, .pop-scrim, .modal, .toasts")) return;
      this.closeBrowser();
    }, true);
  }
  /**
   * With the slider at the end (nothing rolled back), a tap or click anywhere outside the timeline puts it away (the
   * tap still does its job). Rolled back, it stays until the timeline button hides it, so the slider and the greyed-out
   * steps can't vanish under a stray tap. A drag (orbiting the model) isn't a tap and leaves it open.
   */
  private watchTimelineOutside() {
    let down: { id: number; x: number; y: number; slop: number } | null = null;
    const eligible = () => this.settings.timeline && this.mode === "model" && !this.readOnly && this.doc.rollback == null;
    document.addEventListener("pointerdown", (e) => {
      down = null;
      if (!e.isPrimary || !eligible()) return;
      const t = e.target as Element | null;
      // the timeline itself, its button, and anything a step opened (its menu, rename dialog) or a toast don't count
      if (!t || t.closest(".tl-section, .tl-toggle, .pop-scrim, .modal, .toasts, .keypad")) return;
      // a press that moves under 4 px (mouse) / 9 px (touch) is still a tap, as on the view cube
      down = { id: e.pointerId, x: e.clientX, y: e.clientY, slop: e.pointerType === "mouse" ? 4 : 9 };
    }, true);
    document.addEventListener("pointerup", (e) => {
      const d = down; down = null;
      if (!d || e.pointerId !== d.id || Math.hypot(e.clientX - d.x, e.clientY - d.y) > d.slop) return;
      // decided now, hidden once the tap has done its job (so a pick on the model lands before the view grows)
      if (eligible()) setTimeout(() => { if (this.settings.timeline) this.setTimelineShown(false); });
    }, true);
    document.addEventListener("pointercancel", (e) => { if (down && e.pointerId === down.id) down = null; }, true);
  }
  private renderBrowser() {
    const b = this.el.browser;
    if (!b.classList.contains("open")) return;
    clear(b);
    const ids = this.bodyIds();
    const sketches = (this.activeFeatures().filter((f) => f.type === "sketch") as SketchFeature[]).filter((s) => !s.removed);
    const consumed = new Set(this.activeFeatures().flatMap((f) => sketchesUsedBy(f)));
    b.append(h("header", { class: "panel-head" }, icon("layers", 20), h("h2", null, "Bodies & Sketches"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.toggleBrowser() }, icon("close", 20))));
    if (ids.length) b.append(h("button", { class: "toggle-row" + (this.xray ? " on" : ""), role: "switch", "aria-checked": String(this.xray), onclick: () => this.setXray(!this.xray) },
      h("span", { class: "toggle-text" }, "X-ray", h("small", null, "See through every body (X)")), h("span", { class: "switch" }, h("span", { class: "knob" }))));
    for (const comp of this.doc.components) {
      const inComp = ids.filter((id) => (this.doc.bodies[id]?.component ?? "root") === comp.id);
      const head = h("div", { class: "comp-head" },
        h("button", { class: "icon-btn sm", "aria-label": comp.visible === false ? "Show component" : "Hide component", onclick: () => { comp.visible = comp.visible === false; this.commit("Component", false); this.vp.refreshVisuals((x) => this.bodyVisual(x)); this.renderBrowser(); } }, icon(comp.visible === false ? "eyeOff" : "eye", 18)),
        h("input", { class: "comp-name", value: comp.name, "aria-label": "Component name", onchange: (e: Event) => { comp.name = (e.target as HTMLInputElement).value || comp.name; this.commit("Component", false); } }),
        comp.id !== "root" ? h("button", { class: "icon-btn sm", "aria-label": "Remove component", onclick: () => { for (const id of inComp) this.doc.bodies[id].component = "root"; this.doc.components = this.doc.components.filter((c) => c !== comp); this.commit("Component", false); this.renderBrowser(); } }, icon("trash", 16)) : null);
      const list = h("ul", { class: "tree" }, ...inComp.map((id) => {
        const m = this.doc.bodies[id];
        const color = h("input", { type: "color", class: "swatch-input", value: m?.color ?? "#7aa2c9", "aria-label": "Body colour", onchange: (e: Event) => this.setBodyMeta(id, { color: (e.target as HTMLInputElement).value }) });
        const compSel = this.doc.components.length > 1 ? h("select", { class: "mini-select", "aria-label": "Component", onchange: (e: Event) => this.setBodyMeta(id, { component: (e.target as HTMLSelectElement).value }) }, ...this.doc.components.map((c) => h("option", { value: c.id, selected: c.id === (m?.component ?? "root") }, c.name))) : null;
        return h("li", { class: "tree-row" },
          h("button", { class: "icon-btn sm", "aria-label": m?.visible === false ? "Show" : "Hide", onclick: () => this.setBodyMeta(id, { visible: m?.visible === false }) }, icon(m?.visible === false ? "eyeOff" : "eye", 18)),
          h("button", { class: "icon-btn sm see-btn" + (m?.seeThrough ? " on" : ""), "aria-label": m?.seeThrough ? "Make solid" : "Make see-through", "aria-pressed": String(!!m?.seeThrough), title: m?.seeThrough ? "See-through (tap for solid)" : "Solid (tap for see-through)", onclick: () => this.toggleSeeThrough(id) }, icon("xray", 18)),
          color,
          h("button", { class: "tree-name", "aria-haspopup": "menu", onclick: (e: MouseEvent) => this.bodyMenu(id, (e.currentTarget as HTMLElement).getBoundingClientRect()),
            oncontextmenu: (e: MouseEvent) => { e.preventDefault(); this.bodyMenu(id, (e.currentTarget as HTMLElement).getBoundingClientRect()); } }, m?.reference ? h("span", { class: "tree-label" }, m?.name ?? id) : (m?.name ?? id),
            m?.reference ? h("span", { class: "ref-tag", title: "Reference: shown for designing around, never printed" }, "ref") : null),
          compSel,
          h("button", { class: "icon-btn sm", "aria-label": "Rename", onclick: () => { this.closeBrowser(); this.renameBody(id); } }, icon("edit", 16)));
      }));
      b.append(h("section", { class: "comp" }, head, inComp.length ? list : h("p", { class: "note sm" }, "No bodies here")));
    }
    b.append(h("button", { class: "chip", onclick: () => { this.doc.components.push({ id: uid("c"), name: `Component ${this.doc.components.length + 1}`, visible: true }); this.commit("Component", false); this.renderBrowser(); } }, icon("component", 18), "New component"));
    if (sketches.length) {
      b.append(h("h3", { class: "browser-sub" }, "Sketches"), h("ul", { class: "tree" }, ...sketches.map((s) => {
        const vis = s.visible ?? !consumed.has(s.id);
        return h("li", { class: "tree-row" },
          h("button", { class: "icon-btn sm", "aria-label": vis ? "Hide" : "Show", onclick: () => { s.visible = !vis; this.commit("Sketch visibility", false); this.renderSketchDisplays(); this.renderBrowser(); } }, icon(vis ? "eye" : "eyeOff", 18)),
          h("button", { class: "tree-name", onclick: () => { this.closeBrowser(); this.editFeature(s); } }, s.name));
      })));
    }
    const cons = (this.activeFeatures().filter((f) => f.type === "construct") as ConstructFeature[]).filter((c) => !c.removed);
    if (cons.length) {
      b.append(h("h3", { class: "browser-sub" }, "Construction"), h("ul", { class: "tree" }, ...cons.map((c) => {
        const vis = c.visible !== false;
        return h("li", { class: "tree-row" },
          h("button", { class: "icon-btn sm", "aria-label": vis ? "Hide" : "Show", onclick: () => this.setConstructVisible([c.id], !vis) }, icon(vis ? "eye" : "eyeOff", 18)),
          h("span", { class: "tree-icon", "aria-hidden": "true" }, icon(constructTool(c.kind).icon, 18)),
          h("button", { class: "tree-name", "aria-haspopup": "menu", onclick: (e: MouseEvent) => this.constructMenu(c.id, (e.currentTarget as HTMLElement).getBoundingClientRect()) }, c.name));
      })));
    }
    b.append(h("h3", { class: "browser-sub" }, "Variables"), h("button", { class: "chip", onclick: () => { this.closeBrowser(); this.variablesDialog(); } }, icon("params", 18), `${this.doc.params.length} variable${this.doc.params.length === 1 ? "" : "s"}`));
  }

  // ---------------------------------------------------------------- modal & toast
  modal(title: string, content: HTMLElement, wide = false) {
    this.closeModal();
    const m = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": title, onclick: (e: Event) => { if (e.target === m) this.closeModal(); } },
      h("div", { class: "modal-card" + (wide ? " wide" : "") },
        h("header", { class: "panel-head" }, h("h2", null, title), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.closeModal() }, icon("close", 20))),
        content));
    // (opened by a long press: the finger lifting over it doesn't count as choosing — same as the pop-up menus)
    let armed = false;
    m.addEventListener("pointerdown", () => { armed = true; }, true);
    m.addEventListener("click", (e) => { if (!armed && e.detail !== 0) { e.stopPropagation(); e.preventDefault(); } }, true);
    document.body.append(m);
  }
  /** (a dialog waiting on an answer — "What units is this file in?" — hears that it was closed, by Esc, Back or another dialog) */
  closeModal() { document.querySelectorAll<HTMLElement & { onDismiss?: () => void }>(".modal").forEach((m) => { m.remove(); m.onDismiss?.(); }); }
  /** a message at the top for a few seconds — with buttons (Replace, say), it waits longer, and goes once one's used */
  /** `stay`: until it's taken away */
  toast(msg: string, kind: "info" | "warn" | "error" = "info", actions?: { label: string; run: () => void }[], stay = false): HTMLElement {
    const t = h("div", { class: "toast " + kind + (actions?.length ? " acts" : "") }, kind !== "info" ? icon("warning", 18) : null, h("span", null, msg),
      ...(actions ?? []).map((a) => h("button", { class: "toast-btn", onclick: () => { t.remove(); a.run(); } }, a.label)));
    this.el.toasts.append(t); if (stay) return t;
    const life = actions?.length ? 8000 : kind === "error" ? 6000 : 3800;
    setTimeout(() => t.classList.add("out"), life);
    setTimeout(() => t.remove(), life + 500);
    return t;
  }
}

// ================================================================ small helpers
/** a triangle soup (x y z × 3 per triangle), scaled, as a binary STL */
/** every file DadCAD opens or brings in */
const IMPORT_ACCEPT = ".step,.stp,.stl,.3mf,.obj,.scad,.dadcad,.json";
/** what a dropped or pasted file is: a model or part to open, a picture to trace, a drawing for a sketch */
function fileKind(f: File): "model" | "picture" | "drawing" | "other" {
  const ext = (f.name.split(".").pop() ?? "").toLowerCase();
  if (["stl", "3mf", "obj", "step", "stp", "scad", "dadcad", "json"].includes(ext)) return "model";
  if (ext === "svg" || ext === "dxf" || f.type === "image/svg+xml") return "drawing";
  if (f.type.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "heif", "avif"].includes(ext)) return "picture";
  return "other";
}
interface PreflightItem { key: string; ok: boolean; title: string; text?: string; fix?: { label: string; run: () => void } }
function fmtArea(a: number, u: Units) { return u === "in" ? `${trimNum(a / 645.16, 2)} in²` : `${trimNum(a, a < 10 ? 1 : 0)} mm²`; }
function fmtVolume(v: number, u: Units) { return u === "in" ? `${trimNum(v / 16387.064, 3)} in³` : `${trimNum(v, v < 10 ? 2 : 0)} mm³`; }
/** a short fingerprint of some text (FNV-1a) */
function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}
/** the first sentence of a help text (for the banner) */
const def1 = (t: string) => (t.match(/^.*?[.!?](\s|$)/)?.[0] ?? t).trim();
const VARIABLES_ABOUT = "A variable is a size with a name. Type its name into any size box — in a feature or on a sketch dimension — instead of a number, and that size follows the variable. You can do sums with them too.";
function inTriangle(p: [number, number], a: [number, number], b: [number, number], c: [number, number]) {
  const s = (p1: [number, number], p2: [number, number], p3: [number, number]) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const d1 = s(p, a, b), d2 = s(p, b, c), d3 = s(p, c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
/** a rail menu entry: an action, or a category that opens its own list */
type DockTool = { label: string; icon: string; run?: () => void; key?: string; heading?: string; sub?: DockTool[]; /** shown greyed, with "Coming soon" */ soon?: boolean };
/** the guided tutorials are paused for now: their buttons are greyed with a "Coming soon" note (the tutorial code stays) */
const TUTORIALS_PAUSED = true;
/**
 * Grey out a button that isn't ready yet: hovering it (or tapping it, on a touch screen) shows "Coming soon" beside
 * it, and it does nothing else.
 */
function comingSoon<T extends HTMLElement>(b: T): T {
  b.classList.add("soon");
  b.setAttribute("aria-disabled", "true");
  b.title = "";
  b.setAttribute("aria-label", `${b.textContent?.trim() ?? ""} — coming soon`);
  let tip: HTMLElement | null = null, timer = 0;
  const show = () => {
    clearTimeout(timer);
    if (!tip) { tip = h("div", { class: "soon-tip", role: "tooltip" }, "Coming soon"); document.body.append(tip); }
    const r = b.getBoundingClientRect(), z = uiZoom();
    const tw = tip.offsetWidth * z, th = tip.offsetHeight * z;
    // in a menu: beside it (above would cover the item over it); elsewhere above the button (below if no room)
    const menu = b.closest(".pop-menu")?.getBoundingClientRect();
    if (menu && menu.right + tw + 16 < innerWidth) { tip.style.left = zpx(menu.right + 8); tip.style.top = zpx(r.top + r.height / 2 - th / 2); }
    else {
      const above = r.top - th - 8 > 8;
      tip.style.left = zpx(Math.min(innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2)));
      tip.style.top = zpx(above ? r.top - th - 8 : r.bottom + 8);
    }
    requestAnimationFrame(watch);
  };
  const hide = () => { clearTimeout(timer); tip?.remove(); tip = null; };
  // (gone with the button: a menu closing, the start screen hiding — checked only while it's showing)
  const watch = () => { if (!tip) return; if (!b.isConnected || !b.offsetParent) hide(); else requestAnimationFrame(watch); };
  b.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") show(); });
  b.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
  b.addEventListener("click", (e) => { e.preventDefault(); e.stopImmediatePropagation(); show(); timer = window.setTimeout(hide, 1600); }, true);
  return b;
}
function samePick(a: Pick, b: Pick) {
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
function describeSelection(sel: Pick[]) {
  const c = { face: 0, edge: 0, body: 0 } as Record<string, number>;
  for (const p of sel) c[p.kind] = (c[p.kind] ?? 0) + 1;
  const word: Record<string, string> = { profile: "shape" };
  if (sel.some((p) => p.kind === "sketch")) return sel.length === 1 ? "Sketch" : `${sel.length} picked`;
  if (sel.every((p) => p.kind === "construct")) {
    const sh = new Set(sel.map((p) => (p as any).shape as string));
    return sh.size === 1 ? `${sel.length} ${[...sh][0] === "axis" ? (sel.length > 1 ? "axes" : "axis") : [...sh][0] + (sel.length > 1 ? "s" : "")}` : `${sel.length} construction items`;
  }
  delete c.construct; delete c.vertex;
  return Object.entries(c).filter(([, n]) => n).map(([k, n]) => `${n} ${word[k] ?? k}${n > 1 ? "s" : ""}`).join(", ");
}
const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
function segDist(p: Vec3, a: Vec3, b: Vec3) {
  const ab = sub3(b, a), ap = sub3(p, a);
  const t = Math.max(0, Math.min(1, dot3(ap, ab) / (dot3(ab, ab) || 1e-12)));
  return Math.hypot(ap[0] - ab[0] * t, ap[1] - ab[1] * t, ap[2] - ab[2] * t);
}
function menuItem(ic: string, label: string, run: () => void, danger = false) {
  return h("button", { class: "menu-item" + (danger ? " danger" : ""), onclick: run }, icon(ic, 20), h("span", null, titleCase(label)));
}
/** can this browser hand a file to the system's share sheet? (phones and tablets, mostly) */
function canShareFiles(): boolean {
  try { return typeof navigator !== "undefined" && !!navigator.canShare && navigator.canShare({ files: [new File(["x"], "x.3mf", { type: "model/3mf" })] }); } catch { return false; }
}
function exportCard(title: string, desc: string, run: () => void) {
  return h("button", { class: "export-card", onclick: run }, h("strong", null, title), h("span", null, desc));
}
function projectCard(p: ProjectInfo, open: () => void, del: () => void) {
  const d = new Date(p.modified);
  return h("div", { class: "project" },
    h("button", { class: "project-open", onclick: open },
      p.thumbnail ? h("img", { src: p.thumbnail, alt: "" }) : h("div", { class: "thumb-empty" }, icon("box", 34)),
      h("span", { class: "project-name" }, p.name),
      h("span", { class: "project-meta" }, d.toLocaleDateString(undefined, { month: "short", day: "numeric" }), " ", p.location === "local" ? "· this device" : p.location === "server" ? "· server" : "")),
    h("button", { class: "icon-btn sm project-del", "aria-label": `Delete ${p.name}`, onclick: del }, icon("trash", 16)));
}
/** printers for the bed picker: build volume X × Y × Z in mm, from the makers' specs */
const PRINTERS: { id: string; brand: string; name: string; bed: [number, number, number] }[] = [
  { id: "bambu-a1mini", brand: "Bambu Lab", name: "A1 mini", bed: [180, 180, 180] },
  { id: "bambu-a1", brand: "Bambu Lab", name: "A1", bed: [256, 256, 256] },
  { id: "bambu-p1", brand: "Bambu Lab", name: "P1S / P1P", bed: [256, 256, 256] },
  { id: "bambu-x1", brand: "Bambu Lab", name: "X1 Carbon / X1E", bed: [256, 256, 256] },
  { id: "bambu-h2d", brand: "Bambu Lab", name: "H2D (one nozzle)", bed: [325, 320, 325] },
  { id: "prusa-mini", brand: "Prusa", name: "MINI+", bed: [180, 180, 180] },
  { id: "prusa-mk4", brand: "Prusa", name: "MK4 / MK4S", bed: [250, 210, 220] },
  { id: "prusa-core1", brand: "Prusa", name: "Core One", bed: [250, 220, 270] },
  { id: "prusa-xl", brand: "Prusa", name: "XL", bed: [360, 360, 360] },
  { id: "cr-ender3v3", brand: "Creality", name: "Ender-3 V3 / V3 SE", bed: [220, 220, 250] },
  { id: "cr-k1", brand: "Creality", name: "K1 / K1C", bed: [220, 220, 250] },
  { id: "cr-k1max", brand: "Creality", name: "K1 Max", bed: [300, 300, 300] },
  { id: "cr-k2plus", brand: "Creality", name: "K2 Plus", bed: [350, 350, 350] },
  { id: "el-neptune4pro", brand: "Elegoo", name: "Neptune 4 Pro", bed: [225, 225, 265] },
  { id: "el-centauri", brand: "Elegoo", name: "Centauri Carbon", bed: [256, 256, 256] },
  { id: "gen-180", brand: "Just a size", name: "Small", bed: [180, 180, 180] },
  { id: "gen-220", brand: "Just a size", name: "Ender-size", bed: [220, 220, 250] },
  { id: "gen-256", brand: "Just a size", name: "Bambu-size", bed: [256, 256, 256] },
  { id: "gen-300", brand: "Just a size", name: "Large", bed: [300, 300, 300] },
  { id: "gen-350", brand: "Just a size", name: "Extra large", bed: [350, 350, 350] },
];
/** the DadCAD mark, "Sketch to Solid": half a constrained sketch, half the finished part (below 96 px, the simpler
 *  version — heavier lines, only the outer points) */
export function logo(size = 64): SVGSVGElement {
  const wrap = document.createElement("div");
  const art = size < 96 ? `<rect width="512" height="512" rx="112" fill="#1F2A36"/><path d="M256 130 H130 V382 H256 M256 186 H186 V326 H256" fill="none" stroke="#F1F2EE" stroke-width="20" stroke-linejoin="round"/><path d="M256 130 A126 126 0 0 1 256 382 V326 A70 70 0 0 0 256 186 Z" fill="#F2B33D"/><circle cx="130" cy="130" r="18" fill="#1F2A36" stroke="#F1F2EE" stroke-width="10"/><circle cx="130" cy="382" r="18" fill="#1F2A36" stroke="#F1F2EE" stroke-width="10"/>` : `<rect width="512" height="512" rx="112" fill="#1F2A36"/><line x1="256" y1="92" x2="256" y2="420" stroke="#F1F2EE" stroke-opacity="0.35" stroke-width="6" stroke-dasharray="14 12"/><path d="M256 130 H130 V382 H256 M256 186 H186 V326 H256" fill="none" stroke="#F1F2EE" stroke-width="14" stroke-linejoin="round"/><path d="M256 130 A126 126 0 0 1 256 382 V326 A70 70 0 0 0 256 186 Z" fill="#F2B33D"/><circle cx="130" cy="130" r="15" fill="#1F2A36" stroke="#F1F2EE" stroke-width="8"/><circle cx="130" cy="382" r="15" fill="#1F2A36" stroke="#F1F2EE" stroke-width="8"/><circle cx="186" cy="186" r="11" fill="#1F2A36" stroke="#F1F2EE" stroke-width="7"/><circle cx="186" cy="326" r="11" fill="#1F2A36" stroke="#F1F2EE" stroke-width="7"/>`;
  wrap.innerHTML = `<svg class="logo" width="${size}" height="${size}" viewBox="0 0 512 512" aria-hidden="true">${art}</svg>`;
  return wrap.firstChild as SVGSVGElement;
}
declare const __APP_VERSION__: string;
export { toWorld };
/** the sketch tools, as the tool row (and the command search) list them */
type UiSize = "compact" | "normal" | "large" | "xl";
const UI_SIZES: [UiSize, string, number][] = [["compact", "Compact", 0.88], ["normal", "Normal", 1], ["large", "Large", 1.15], ["xl", "Extra large", 1.3]];

/** what each sketch tool does (hold its name in the top bar) */
const SKETCH_HELP: Record<string, string> = {
  lineArc: "Draw lines as usual. To curve, press on the last point and drag away: an arc leaves it smoothly and ends where you let go. Tap on for more lines.",
  centerline: "A dashed construction line — to mirror across, revolve around, or line things up with. It isn't part of the shape.",
  ellipse: "Tap the centre, then the end of one axis, then how wide it is the other way. Its two axes are dashed lines: dimension them to set its size.",
  ellipsePart: "Draw an ellipse as usual, then tap where the part you want starts and go round to where it ends.",
  splineCP: "Tap points that pull the curve towards them — it starts and ends on the first and last, and bends smoothly between. Drag the points to reshape it.",
  arcTangent: "Tap the end of a line or arc, then where the arc should end. It leaves the line smoothly, with no corner.",
  arcCenter: "Tap the centre, then the start (that sets the radius), then go round the way you want and tap the end.",
  circleTan2: "Tap two lines or curves, then about where the circle goes: it touches both. Its size can still change — dimension it.",
  circleTan3: "Tap three lines or curves: the circle touches all three.",
  extend: "Tap near the end of a line: it runs on to the next line or curve it meets, and stays touching it.",
  break: "Tap a line or arc where it should split in two. Each half can then be changed, trimmed or deleted on its own.",
  chamfer: "Tap a corner where two lines meet, then key in how far back to cut each line. The cut is a dimension you can change later.",
  select: "Tap lines, points and dimensions to select them — then constrain, mirror, pattern or delete them with the buttons along the bottom. Drag a point to move it. Tap a dimension to change it.",
  line: "Tap where a line starts, then where it ends. Keep tapping to draw connected lines; tap the first point again to close the shape.",
  rect: "Tap one corner, then the opposite corner. Key in the width and height to make it exact.",
  rectCenter: "Tap the middle, then out towards a corner. The rectangle grows evenly both ways from the middle.",
  circle: "Tap the centre, then anywhere on the edge. Key in the diameter to make it exact.",
  arc: "Tap where the arc starts, where it ends, then a point it passes through.",
  spline: "Tap the points a smooth curve should pass through, then ✓ to finish it.",
  polygon: "Tap the centre, then a corner. Set how many sides it has.",
  slot: "Tap one end, then the other end, then how wide the slot is.",
  point: "Tap to place a point — handy for hole centres and construction.",
  dimension: "Tap a line, circle or two points to measure it, then key in the size you want. The sketch moves to match.",
  trim: "Tap the part of a line or curve you want to cut away, up to where it crosses something.",
  fillet: "Tap a corner where two lines meet to round it off.",
  offset: "Tap a shape to draw a copy of its outline a set distance inside or outside it.",
  mirror: "Select what to mirror, then the line to mirror it across.",
  pattern: "Select what to repeat, then set how many copies and how far apart.",
  project: "Tap edges or faces of the model to bring their outline into this sketch.",
  photo: "Put a photo behind the sketch to trace over, and scale it to a known size.",
};

/** what a tool is working on, to frame: points, which way its surfaces face, whether depth matters, its arrows */
interface Focus { pts: THREE.Vector3[]; box?: THREE.Box3; normals: THREE.Vector3[]; depth: boolean; arrows?: { at: THREE.Vector3; axis: THREE.Vector3 }[] }
/** a sketch's drawn shapes as points in the model's space (circles and arcs sampled round), for framing */
function sketchPoints(sk: SketchFeature): THREE.Vector3[] {
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  const out: THREE.Vector3[] = [];
  const at = (x: number, y: number) => out.push(new THREE.Vector3(...toWorld(sk.plane, x, y)));
  const pt = (id: string) => { const p = pts.get(id); if (p) at(p.x, p.y); };
  for (const e of sk.entities) {
    if (e.id === "axX" || e.id === "axY") continue;
    if (e.kind === "line") { pt(e.p1); pt(e.p2); }
    else if (e.kind === "circle" || e.kind === "arc") {
      const c = pts.get(e.c); if (!c) continue;
      if (e.kind === "arc") { pt(e.s); pt(e.e); }
      const s0 = e.kind === "arc" ? pts.get(e.s) : null, e0 = e.kind === "arc" ? pts.get(e.e) : null;
      let a0 = 0, a1 = Math.PI * 2;
      if (s0 && e0) { a0 = Math.atan2(s0.y - c.y, s0.x - c.x); a1 = Math.atan2(e0.y - c.y, e0.x - c.x); while (a1 <= a0) a1 += Math.PI * 2; }
      for (let k = 0; k <= 16; k++) { const a = a0 + ((a1 - a0) * k) / 16; at(c.x + e.r * Math.cos(a), c.y + e.r * Math.sin(a)); }
    }
    else if (e.kind === "spline") e.pts.forEach(pt);
    else if (e.kind === "ellipse") { pt(e.c); pt(e.a); pt(e.b); const c = pts.get(e.c), a = pts.get(e.a); if (c && a) at(2 * c.x - a.x, 2 * c.y - a.y); const b = pts.get(e.b); if (c && b) at(2 * c.x - b.x, 2 * c.y - b.y); }
    else pt(e.p);
  }
  return out;
}
/** a sketch's drawn shapes, in its own plane: [x0, y0, x1, y1] (null: nothing drawn) */
function sketchBounds(sk: SketchFeature): [number, number, number, number] | null {
  const pts = new Map(sk.points.map((p) => [p.id, p]));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (id: string, r = 0) => { const p = pts.get(id); if (!p) return; x0 = Math.min(x0, p.x - r); y0 = Math.min(y0, p.y - r); x1 = Math.max(x1, p.x + r); y1 = Math.max(y1, p.y + r); };
  for (const e of sk.entities) {
    if (e.id === "axX" || e.id === "axY") continue;
    if (e.kind === "line") { add(e.p1); add(e.p2); }
    else if (e.kind === "circle") add(e.c, e.r);
    else if (e.kind === "arc") { add(e.s); add(e.e); add(e.c, e.r); }
    else if (e.kind === "spline") e.pts.forEach((p) => add(p));
    else if (e.kind === "ellipse") { const c = pts.get(e.c), a = pts.get(e.a), b = pts.get(e.b); if (c && a && b) add(e.c, Math.max(Math.hypot(a.x - c.x, a.y - c.y), Math.hypot(b.x - c.x, b.y - c.y))); }
    else add(e.p);
  }
  return isFinite(x0) ? [x0, y0, x1, y1] : null;
}
