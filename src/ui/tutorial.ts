// Interactive tutorials: a guided walk through making one real part, at three levels.
//
// How it stays on track: every step has a check that reads the actual state of the part ("is there an extrude?",
// "is the sketch 60 × 25?"), never a record of clicks. The tutorial shows the first step whose check isn't met
// yet, so doing a step by a different route just works, and undoing or cancelling something winds the tutorial back
// to match. Each check also holds once a later step's result exists, so moving on never trips an earlier one.
// Any step that asks you to do something can be done for you ("Do it for me"), so nobody gets stuck.
import * as THREE from "three";
import { evaluate } from "../core/expr";
import { findRegions } from "../core/regions";
import { isSystem, ORIGIN } from "../core/solver";
import { STD_PLANES, type Feature, type PlaneDef, type SketchFeature, type Vec3 } from "../core/types";
import { toLocal } from "../core/vec";
import { clear, h, icon, uiZoom } from "./dom";
import { keypadKey, keypadOpen } from "./keypad";

type A = any; // the app — the tutorial drives it through its own methods

export interface TutStep {
  title: string;
  body: string | ((a: A) => string);
  /** what to point at (the next thing to tap along a route, e.g. menu → category → tool) */
  target?: (a: A) => Element | null | undefined;
  /** numbered spots on the 3D view to tap (model coordinates); null for one already tapped (keeps the numbering) */
  marks?: (a: A) => (Vec3 | null)[];
  /** true once this step's result exists (and stays true once later steps are done) */
  done?: (a: A) => boolean;
  /** an explanation: carries on with a button */
  info?: boolean;
  /** do it for the user */
  auto?: (a: A) => Promise<void> | void;
  /** something's gone a different way: what to do about it */
  nudge?: (a: A) => string | null;
  /** extra help if the step takes a while */
  hint?: string;
  /** "Do it for me" works in two goes (open, then close) */
  stages?: boolean;
  /** called on every check while this is the current step (to notice things that leave no trace in the part) */
  watch?: (a: A, flags: Record<string, boolean>) => void;
}
export interface TutLevel {
  id: "basics" | "intermediate" | "everything";
  title: string;
  part: string;
  minutes: number;
  learn: string[];
  steps: TutStep[];
}

// ------------------------------------------------------------------ reading the app
/** bumped whenever a tutorial stops or starts: a "Do it for me" still running then stops at its next pause */
let runToken = 0;
class Cancelled extends Error {}
const sleep = (ms: number) => { const t = runToken; return new Promise<void>((res, rej) => setTimeout(() => (t === runToken ? res() : rej(new Cancelled())), ms)); };
const desktop = () => window.matchMedia("(min-width: 820px)").matches;
const vis = (el: Element | null | undefined): el is HTMLElement => {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2) return false;
  for (let e: Element | null = el; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden" || +cs.opacity < 0.05) return false;
  }
  return true;
};
const q = (sel: string): HTMLElement | null => { const el = document.querySelector<HTMLElement>(sel); return vis(el) ? el : null; };
/** a button's own label (its text span, without the shortcut key) */
const labelOf = (el: Element) => (el.querySelector(":scope > span")?.textContent ?? el.textContent ?? "").trim().toLowerCase();
const findBtn = (root: Element | null | undefined, sel: string, label: string): HTMLElement | null =>
  (root ? [...root.querySelectorAll<HTMLElement>(sel)].find((el) => vis(el) && labelOf(el) === label.toLowerCase()) ?? null : null);
const feats = (a: A, type?: string): Feature[] => (a.doc.features as Feature[]).filter((f) => !f.suppressed && (!type || f.type === type));
const sketches = (a: A): SketchFeature[] => feats(a, "sketch") as SketchFeature[];
const num = (a: A, x: unknown): number => { try { return evaluate(String(x ?? ""), a.evalCtx()); } catch { return NaN; } };
const near = (x: number, y: number, tol = 0.01) => Math.abs(x - y) <= tol;
const draftIs = (a: A, type: string) => a.mode === "feature" && a.draft?.type === type;
const firstBody = (a: A): string => a.bodyIds()[0] ?? "";
const editing = (a: A): SketchFeature | null => (a.mode === "sketch" ? a.editingSketch ?? null : null);
const modalTitle = () => document.querySelector(".modal h2")?.textContent?.trim() ?? "";
const exportOpen = () => modalTitle() === "Export";

/** the box around the closed shapes of a sketch (in its own coordinates) */
function sketchBox(sk: SketchFeature | null | undefined) {
  if (!sk) return null;
  let rs; try { rs = findRegions(sk); } catch { return null; }
  if (!rs.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rs) for (const [x, y] of r.outer.poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}
/** the box around the solid bodies shown */
function partBox(a: A) {
  const box = new THREE.Box3();
  for (const b of (a.vp.bodies as Map<string, any>).values()) if (b.group.visible) box.expandByObject(b.solid);
  if (box.isEmpty()) return null;
  return { x0: box.min.x, y0: box.min.y, z0: box.min.z, x1: box.max.x, y1: box.max.y, z1: box.max.z, cx: (box.min.x + box.max.x) / 2, cy: (box.min.y + box.max.y) / 2 };
}
/** a sketch's diameter dimension (the circle's typed size) */
const diaOf = (sk: SketchFeature | null | undefined) => sk?.constraints.find((c) => c.type === "diameter")?.value ?? null;

/** the route to a tool in a rail menu: the rail button, then (if any) its category, then the tool */
function menuTarget(a: A, group: string, cat: string | null, item: string): HTMLElement | null {
  const tray = a.el.tray as HTMLElement, fl = a.el.flyout as HTMLElement;
  if (a.openTray !== group || !tray.classList.contains("open")) return q(`.dock .${group}-btn`);
  if (!cat) return findBtn(tray, ".tray-btn", item);
  if (desktop()) {
    if (fl.classList.contains("open") && fl.querySelector(".tray-title")?.textContent?.toLowerCase() === cat.toLowerCase()) return findBtn(fl, ".tray-btn", item);
    return findBtn(tray, ".tray-cat", cat);
  }
  if (tray.classList.contains("sub")) {
    const head = tray.querySelector(".tray-sub-head")?.textContent ?? "";
    return head.endsWith(cat) ? findBtn(tray, ".tray-btn", item) : tray.querySelector<HTMLElement>(".tray-back");
  }
  return findBtn(tray, ".tray-cat", cat);
}
/** an item in the File menu (it drops down from the logo) — or the logo, to open it */
function fileTarget(item: string): HTMLElement | null {
  const m = document.querySelector<HTMLElement>(".pop-menu[aria-label='File']");
  return m ? findBtn(m, ".menu-item", item) : q(".topbar .brand");
}
/** inside Parameters — or the button that opens it */
const inParams = (sel: string): HTMLElement | null => {
  const p = document.querySelector(".params-panel.open");
  return p ? (Array.from(p.querySelectorAll<HTMLElement>(sel)).find(vis) ?? null) : q(".topbar .params-btn");
};
/**
 * Where to change one of the tool's values: its tag on the model (or its box in Parameters). While the keypad's up
 * it's the keypad — or its ✓, when it's holding some other value that wants finishing first.
 */
const valueAt = (key: string): HTMLElement | null => {
  if (keypadOpen()) return keypadKey() === key || keypadKey() == null ? q(".keypad .kp-grid") : q(".keypad .kp-ok");
  const tag = Array.from(document.querySelectorAll<HTMLElement>(`.vp-pill[data-key="${key}"]`)).find(vis);
  if (tag) return tag;
  // the tags arrive with the preview: don't point at Parameters while it's still being worked out
  if (!document.querySelector(".params-panel.open") && (window as any).dadcad?.kernel?.busy) return null;
  return inParams(`.numbox[data-key="${key}"]`);
};
const confirmBtn = () => q(".topbar .confirm");
const toolCancel = () => q(".topbar .tool-cancel");
const ctxChip = (label: string) => findBtn(document.querySelector(".context-bar.on"), ".chip", label);
const toolBtn = (label: string) => findBtn(document.querySelector(".sketchbar.open"), ".tool", label);
const segBtn = (label: string) => { const p = document.querySelector(".params-panel.open"); return p ? findBtn(p, ".seg", label) : q(".topbar .params-btn"); };
/** a sketch shape's size box (the keypad, once it's open) */
const pillInput = () => (keypadOpen() ? q(".keypad .kp-grid") : q(".dim-pill .dim-input"));
const finishBtn = () => q(".topbar .finish");
const cancelBtn = () => q(".topbar .tool-cancel");
const tlItem = (a: A, f: Feature | null | undefined) => (f ? (document.querySelectorAll<HTMLElement>(".timeline .tl-item")[a.doc.features.indexOf(f)] ?? null) : null);
const dimLabel = (text: string) => [...document.querySelectorAll<HTMLElement>(".dim-label")].find((el) => vis(el) && el.textContent?.trim() === text) ?? null;
/** edge spots, with the ones already picked (an edge reference near the spot's upright line) left out */
const unpicked = (a: A, spots: Vec3[]): (Vec3 | null)[] => spots.map((p) => ((a.draft?.edges ?? []).some((r: any) => Math.hypot(r.p[0] - p[0], r.p[1] - p[1]) < 1.5) ? null : p));
/** a box to fill in that's scrolled out of sight in its panel: bring it into view (only when it changes, so it never fights you) */
function scrollToSee(el: Element) {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const cs = getComputedStyle(p);
    const sy = /(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight;
    const sx = /(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth;
    if (!sx && !sy) continue;
    const r = el.getBoundingClientRect(), pr = p.getBoundingClientRect();
    const outY = sy && (r.top < pr.top + 4 || r.bottom > pr.bottom - 4), outX = sx && (r.left < pr.left + 4 || r.right > pr.right - 4);
    if (outY || outX) el.scrollIntoView({ block: outY ? "center" : "nearest", inline: outX ? "center" : "nearest", behavior: "smooth" });
    return;
  }
}
/** picked edges: exactly the upright ones at these corner spots? */
const atCorners = (edges: any[] | undefined, spots: Vec3[]) => !!edges && spots.length > 0 && edges.length === spots.length && spots.every((sp) => edges.some((r) => Math.hypot(r.p[0] - sp[0], r.p[1] - sp[1]) < 1.5));
const strays = (edges: any[] | undefined, spots: Vec3[]) => (edges ?? []).filter((r) => !spots.some((sp) => Math.hypot(r.p[0] - sp[0], r.p[1] - sp[1]) < 1.5)).length;
/** the "pick the four upright edges" step, for any box-like part */
function cornerSteps(o: { title: string; body: string | ((a: A) => string); menu: [string, string, string]; spots: (a: A) => Vec3[]; radius: number; hint: string }): TutStep[] {
  const fil = (a: A) => feats(a, "fillet")[0] as any;
  const good = (a: A) => { const f = fil(a); return !!f && atCorners(f.edges, o.spots(a)) && !a.status.get(f.id)?.error; };
  const setEdges = async (a: A) => {
    const b = firstBody(a), sp = o.spots(a);
    await feature(a, "fillet", (f) => { if (!atCorners(f.edges, sp)) f.edges = sp.map((p) => ({ body: b, p })); }, undefined, fil(a));
  };
  return [
    {
      title: o.title,
      body: o.body,
      target: (a) => (draftIs(a, "fillet") ? null : fil(a) ? tlItem(a, fil(a)) : menuTarget(a, ...o.menu)),
      marks: (a) => (draftIs(a, "fillet") && !atCorners(a.draft.edges, o.spots(a)) ? unpicked(a, o.spots(a)) : []),
      done: (a) => (draftIs(a, "fillet") && atCorners(a.draft.edges, o.spots(a))) || (!!fil(a) && atCorners(fil(a).edges, o.spots(a))),
      nudge: (a) => {
        if (draftIs(a, "fillet")) {
          if (strays(a.draft.edges, o.spots(a))) return "One of the picked edges (in yellow) isn't an upright corner edge. Tap it again to un-pick it — zooming in helps.";
          return a.draft.edges.length > 4 ? "That's more than four — tap the extra edges again to un-pick them." : null;
        }
        return fil(a) && !atCorners(fil(a).edges, o.spots(a)) ? "Fillet 1 has the wrong edges. Tap Fillet 1 in the timeline, pick the four upright corner edges and tap Confirm." : null;
      },
      hint: o.hint,
      auto: setEdges,
    },
    {
      title: `Radius ${o.radius}, then Confirm`,
      body: describe(`Click the radius tag on the arrow, type ${o.radius} and press Enter. Then click Confirm at the top.`,
        `Tap the radius tag on the arrow, key in ${o.radius} and tap ✓. Then tap Confirm at the top.`),
      target: (a) => (!draftIs(a, "fillet") ? (fil(a) ? tlItem(a, fil(a)) : null) : near(num(a, a.draft.radius), o.radius) ? confirmBtn() : valueAt("radius")),
      done: good,
      nudge: (a) => (fil(a) && !draftIs(a, "fillet") && a.status.get(fil(a).id)?.error ? "That rounding didn't work. Tap Fillet 1 in the timeline and try a smaller radius." : null),
      auto: async (a) => { await setEdges(a); await feature(a, "fillet", (f) => { f.radius = String(o.radius); }, undefined, fil(a)); await addFeature(a); },
    },
  ];
}
const describe = (desk: string, phone: string) => () => (desktop() ? desk : phone);
const exportCard = (name: string) => [...document.querySelectorAll<HTMLElement>(".modal .export-card")].find((el) => el.querySelector("strong")?.textContent === name) ?? null;

/** the last step of each level: open Export, save a file (or just look), close it */
function exportStep(): TutStep {
  return {
    title: "Export it for printing",
    body: (a) => (exportOpen()
      ? "Tap 3MF (or STL) to save the file, then open it in your slicer to print. Close this window when you're done."
      : `Last step: save a file your 3D printer's slicer can open. ${document.querySelector(".modal") ? "Close the window, then " : ""}tap the DadCAD logo at the top left, then Export.`.replace(/\. (open|tap)/, (_m, w: string) => ". " + w[0].toUpperCase() + w.slice(1))),
    target: (a) => (exportOpen() ? exportCard("3MF") : document.querySelector(".modal") ? q(".modal .panel-head .icon-btn") : fileTarget("Export")),
    // done once the export window has been open and is closed again (saved or not)
    stages: true,
    watch: (_a, fl) => { if (exportOpen()) fl.exportSeen = true; else if (fl.exportSeen) fl.exportDone = true; },
    done: (a) => !!a.__tut?.exportDone,
    // first go: open the window; second go: save a 3MF (the window closes once the file's saved)
    auto: async (a) => {
      if (exportOpen()) { const c = exportCard("3MF"); if (c) { c.click(); for (let i = 0; i < 40 && exportOpen(); i++) await sleep(250); } if (exportOpen()) a.closeModal(); return; }
      await toModel(a); await a.exportDialog(); await sleep(300);
    },
  };
}

// ------------------------------------------------------------------ doing it for the user
/** back to plain model view, whatever is open */
async function toModel(a: A) {
  a.closeModal();
  if (a.mode === "feature") a.cancelFeature();
  else if (a.mode === "sketch") a.finishSketch(true);
  else if (a.mode !== "model") a.exitMode();
  a.closeTray?.();
  await sleep(120);
}
/** make sure a sketch is open on the right plane (reusing one that's already there) */
async function sketchOn(a: A, isIt: (sk: SketchFeature) => boolean, pl: () => PlaneDef | null) {
  const cur = editing(a);
  if (cur && isIt(cur)) return;
  if (cur) a.cancelSketch(true);
  await toModel(a);
  const have = sketches(a).find(isIt);
  if (have) a.editFeature(have);
  else { const p = pl(); if (!p) throw new Error("no plane"); a.createSketch(p); }
  await sleep(450);
}
/** remove everything drawn in the open sketch (keeping its built-in axes) */
function wipe(a: A) {
  const s = a.sketcher;
  // drop anything half-done (a shape waiting for its size, a dimension, a line chain, spline taps) without keeping it
  s.resetTool(); s.closePill(); s.render();
  if (!s.sk.entities.some((e: any) => !isSystem(e.id))) return;
  s.mutate("Clear", () => {
    s.sk.entities = s.sk.entities.filter((e: any) => isSystem(e.id));
    s.sk.points = s.sk.points.filter((p: any) => isSystem(p.id));
    s.sk.constraints = s.sk.constraints.filter((c: any) => c.refs.every((r: string) => isSystem(r)));
  });
}
/** a shape waiting for its size: type the size into its box and accept it */
function typeIntoPill(a: A, vals: Record<string, string>) {
  const s = a.sketcher;
  for (const p of s.pillInputs ?? []) if (vals[p.key] != null) { p.input.value = vals[p.key]; p.input.dirty = true; }
  s.accept();
}
/** draw a rectangle at an exact size: from a corner, or from the centre (tied to the origin) */
async function drawRect(a: A, centred: boolean, x: number, y: number, w: number, hgt: number) {
  const s = a.sketcher;
  s.setTool(centred ? "rectCenter" : "rect");
  s.pts = centred ? [[x, y], [x + w / 2, y + hgt / 2]] : [[x, y], [x + w, y + hgt]];
  s.ptSnaps = centred && x === 0 && y === 0 ? [{ p: [0, 0], kind: "point", ref: ORIGIN }] : [];
  s.commitShape({ w: String(w), h: String(hgt) });
  s.setTool("select");
  a.renderSketchUI();
  await sleep(120);
}
async function drawCircle(a: A, x: number, y: number, d: number) {
  const s = a.sketcher;
  s.setTool("circle");
  s.pts = [[x, y], [x + d / 2, y]];
  s.ptSnaps = x === 0 && y === 0 ? [{ p: [0, 0], kind: "point", ref: ORIGIN }] : [];
  s.commitShape({ d: String(d) });
  s.setTool("select");
  a.renderSketchUI();
  await sleep(120);
}
/**
 * Open a feature, set it up and preview it: `edit` (an existing one) or else a new one — reusing what's open only when
 * it's that very feature (never, say, Extrude 1 opened from the timeline when a new extrude is wanted).
 */
async function feature(a: A, type: string, setup: (f: any) => void, opt?: any, edit?: Feature | null) {
  const right = draftIs(a, type) && (edit ? a.draft.id === edit.id : a.draftIsNew && (type !== "primitive" || a.draft.shape === opt));
  if (!right) { await toModel(a); if (edit) a.editFeature(edit); else a.startFeature(type, opt); await sleep(250); }
  if (!a.draft) throw new Error(`couldn't open ${type}`);
  setup(a.draft);
  a.draftChanged(true, 0);
  await sleep(800);
}
async function addFeature(a: A) { if (a.mode === "feature" && a.draft) { a.okFeature(); await sleep(1000); } }
const planeOnFace = (a: A, p: Vec3, n: Vec3): PlaneDef => a.planeFromPick({ kind: "face", body: firstBody(a), index: 0, point: p, normal: n, faceType: "PLANE" });
const localStr = (pl: PlaneDef, p: Vec3): [string, string] => toLocal(pl, p).map((v) => String(+v.toFixed(3))) as [string, string];

// ------------------------------------------------------------------ shared opening
const XY = (): PlaneDef => ({ ...STD_PLANES.XY, origin: [0, 0, 0] });
const onFloor = (sk: SketchFeature) => Math.abs(sk.plane.normal[2]) > 0.99 && Math.abs(sk.plane.origin[2]) < 1e-6;
const floorSketch = (a: A) => sketches(a).find(onFloor);
/** the floor sketch, as it is right now */
const floorNow = (a: A) => { const e = editing(a); return e && onFloor(e) ? e : floorSketch(a); };

function sketchOpeningSteps(): TutStep[] {
  return [
    {
      title: "Start a sketch",
      body: "Every part starts as a flat drawing called a sketch. Tap Make Sketch (or Sketch on the bar).",
      target: () => q(".empty-state.on .btn.primary") ?? q(".dock .sketch-btn"),
      done: (a) => a.mode === "pickPlane" || a.mode === "sketch" || sketches(a).length > 0,
      auto: async (a) => { await toModel(a); a.startSketch(); await sleep(300); },
    },
    {
      title: "Pick where to draw",
      body: "Tap the flat square lying on the floor, at the spot. That's the Top plane — your sketch goes on it.",
      marks: (a) => (a.mode === "pickPlane" ? [[20, 9, 0]] : []),
      target: (a) => (editing(a) && !onFloor(editing(a)!) ? cancelBtn() : null),
      done: (a) => !!floorNow(a),
      nudge: (a) => (editing(a) && !onFloor(editing(a)!) ? "That's a standing-up plane. Tap the red ✕ at the top left, then pick the flat one on the floor." : null),
      auto: async (a) => { await sketchOn(a, onFloor, XY); },
    },
  ];
}

// ------------------------------------------------------------------ 1. Basics: a keyring tag
const tagBox = (a: A) => sketchBox(floorNow(a));
const tagHole = (a: A): Vec3 | null => { const b = tagBox(a), e = feats(a, "extrude")[0] as any, t = e ? num(a, e.distance) : NaN; return b && t > 0 ? [b.x0 + 8, b.cy, t] : null; };
const tagSized = (a: A) => { const b = tagBox(a); return !!b && near(b.w, 60) && near(b.h, 25); };
async function tagRect(a: A) {
  await sketchOn(a, onFloor, XY);
  const s = a.sketcher;
  if (s.isPending && (s.tool === "rect" || s.tool === "rectCenter")) { typeIntoPill(a, { w: "60", h: "25" }); await sleep(150); if (tagSized(a)) return; }
  wipe(a);
  await drawRect(a, false, -30, -12.5, 60, 25);
}
async function tagHolePlaced(a: A) {
  const p = tagHole(a); if (!p) throw new Error("no tag");
  await feature(a, "hole", (f) => { f.plane = planeOnFace(a, p, [0, 0, 1]); f.points = [localStr(f.plane, p)]; f.through = true; });
}

const BASICS: TutLevel = {
  id: "basics",
  title: "Basics",
  part: "a keyring tag",
  minutes: 5,
  learn: ["Sketch a shape", "Type exact sizes", "Turn it 3D", "Add a hole", "Export it to print"],
  steps: [
    { title: "Let's make a keyring tag", info: true,
      body: "You'll draw a rectangle, give it exact sizes, make it 3D, put a hole in it and export it ready to print. Each step points at what to tap. Stuck? “Do it for me” does the step for you." },
    ...sketchOpeningSteps(),
    {
      title: "Draw a rectangle",
      body: "The Rectangle tool is already on. Tap near spot 1, then near spot 2. Don't worry about the exact size yet.",
      target: (a) => (editing(a) && a.sketcher.tool !== "rect" && !a.sketcher.busy ? toolBtn("Rectangle") : null),
      marks: (a) => (editing(a) && !a.sketcher.isPending ? [a.sketcher.pts.length ? null : [-30, -12.5, 0], [30, 12.5, 0]] : []),
      done: (a) => (!!editing(a) && a.sketcher.isPending) || !!tagBox(a),
      auto: async (a) => { await sketchOn(a, onFloor, XY); wipe(a); await drawRect(a, false, -30, -12.5, 60, 25); },
    },
    {
      title: "Type the exact size",
      body: describe("Type 60, press Tab, type 25, then press Enter (or click ✓). Sizes are in millimetres.",
        "Tap W in the size box at the top and key in 60, then tap H on the keypad and key in 25, then tap ✓. Sizes are in millimetres."),
      target: () => pillInput(),
      done: tagSized,
      nudge: (a) => (!editing(a) || a.sketcher.isPending || tagSized(a) || !tagBox(a) ? null : "Not quite 60 × 25. Tap Undo (bottom left) and draw it again, or let “Do it for me” fix it."),
      auto: tagRect,
    },
    {
      title: "Finish the sketch",
      body: "Tap Finish at the top. The sketch is kept in the timeline at the bottom, so you can change it later.",
      target: () => finishBtn(),
      done: (a) => (!!floorSketch(a) && !editing(a)) || feats(a, "extrude").length > 0,
      auto: async (a) => { if (editing(a)) a.finishSketch(true); await sleep(500); },
    },
    {
      title: "Make it 3D",
      body: "Tap Extrude. It pulls the flat shape up into a solid.",
      target: (a) => ctxChip("Extrude") ?? menuTarget(a, "create", "From Sketch", "Extrude"),
      done: (a) => draftIs(a, "extrude") || feats(a, "extrude").length > 0,
      auto: async (a) => { await feature(a, "extrude", () => {}); },
    },
    {
      title: "Set the thickness",
      body: describe("Click the distance tag by the arrow (it says 10 mm), type 3 and press Enter — or drag the arrow and watch it grow.",
        "Tap the distance tag by the arrow (it says 10 mm), key in 3 and tap ✓ — or drag the arrow and watch it grow."),
      target: () => valueAt("distance"),
      done: (a) => (draftIs(a, "extrude") && near(num(a, a.draft.distance), 3)) || feats(a, "extrude").length > 0,
      auto: async (a) => { await feature(a, "extrude", (f) => { f.distance = "3"; }); },
    },
    {
      title: "Confirm it",
      body: "Tap Confirm at the top. Your tag is a real 3D part now.",
      target: () => confirmBtn(),
      done: (a) => feats(a, "extrude").length > 0,
      auto: async (a) => { await feature(a, "extrude", (f) => { if (!near(num(a, f.distance), 3)) f.distance = "3"; }); await addFeature(a); },
    },
    { title: "Look around", info: true,
      body: describe("Drag on an empty spot to turn the view, right-drag to slide it, and scroll to zoom. The house button takes you back to the starting view.",
        "Drag on an empty spot to turn the view, drag with two fingers to slide it, and pinch to zoom. The house button takes you back to the starting view."),
      target: () => q(".home-btn") },
    {
      title: "Add a hole for the keyring",
      body: describe("Open Create → Features → Hole.", "Tap Create, then Features, then Hole."),
      target: (a) => menuTarget(a, "create", "Features", "Hole"),
      done: (a) => draftIs(a, "hole") || feats(a, "hole").length > 0,
      auto: async (a) => { await feature(a, "hole", () => {}); },
    },
    {
      title: "Place the hole",
      body: "Tap the top of the tag near its left end, at the spot.",
      marks: (a) => { const p = draftIs(a, "hole") && !a.draft.points.length ? tagHole(a) : null; return p ? [p] : []; },
      done: (a) => (draftIs(a, "hole") && a.draft.points.length > 0) || feats(a, "hole").length > 0,
      auto: tagHolePlaced,
    },
    {
      title: "Add the hole",
      body: "It goes right through (Through all is on). Tap Confirm.",
      target: () => confirmBtn(),
      done: (a) => feats(a, "hole").length > 0,
      auto: async (a) => { if (!draftIs(a, "hole") || !a.draft.points.length) await tagHolePlaced(a); await addFeature(a); },
    },
    exportStep(),
  ],
};

// ------------------------------------------------------------------ 2. Basics + intermediate: a mounting plate
const plateBox = (a: A) => sketchBox(floorNow(a));
const plateSized = (a: A) => { const b = plateBox(a); return !!b && near(b.w, 60) && near(b.h, 40) && near(b.cx, 0, 0.5) && near(b.cy, 0, 0.5); };
/** the plate's box, from its sketch and extrude (not from the view, so hiding it or a slow rebuild changes nothing) */
const plateGeom = (a: A) => {
  const b = sketchBox(floorSketch(a)), e = feats(a, "extrude").find((f: any) => f.op !== "cut") as any;
  const t = e ? num(a, e.distance) : NaN;
  if (b && t > 0) return { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, cy: b.cy, z1: t };
  return partBox(a);
};
const plateTop = (a: A) => plateGeom(a)?.z1 ?? 5;
/** a sketch on top of the plate (any flat, upward-facing plane above the floor) */
const isTopSk = (sk: SketchFeature) => sk.plane.normal[2] > 0.99 && sk.plane.origin[2] > 1e-3;
const topSketch = (a: A) => { const e = editing(a); return e && isTopSk(e) ? e : sketches(a).find(isTopSk); };
const plateCorners = (a: A): Vec3[] => { const p = plateGeom(a); return p ? [[p.x1, p.y0, p.z1 / 2], [p.x1, p.y1, p.z1 / 2], [p.x0, p.y1, p.z1 / 2], [p.x0, p.y0, p.z1 / 2]] : []; };
const plateHoles = (a: A): Vec3[] => { const p = plateGeom(a); return p ? [[p.x0 + 8, p.cy, p.z1], [p.x1 - 8, p.cy, p.z1]] : []; };
const plateExt = (a: A) => feats(a, "extrude").find((f: any) => f.op !== "cut") as any;
const theCut = (a: A) => feats(a, "extrude").find((f: any) => f.op === "cut");
const theHole = (a: A) => feats(a, "hole")[0] as any;
async function plateRect(a: A) {
  await sketchOn(a, onFloor, XY);
  const s = a.sketcher;
  if (s.isPending && s.tool === "rectCenter") { typeIntoPill(a, { w: "60", h: "40" }); await sleep(150); if (plateSized(a)) return; }
  wipe(a);
  await drawRect(a, true, 0, 0, 60, 40);
}
async function plateTopSketch(a: A) {
  const z = plateTop(a);
  const g = plateGeom(a);
  await sketchOn(a, isTopSk, () => planeOnFace(a, g ? [(g.x0 + g.x1) / 2, g.cy, z] : [0, 0, z], [0, 0, 1]));
}
async function plateHolesPlaced(a: A) {
  const pts = plateHoles(a); if (!pts.length) throw new Error("no plate");
  await feature(a, "hole", (f) => { f.plane = planeOnFace(a, pts[0], [0, 0, 1]); f.points = pts.map((p) => localStr(f.plane, p)); f.through = true; });
}

const INTERMEDIATE: TutLevel = {
  id: "intermediate",
  title: "Basics + intermediate",
  part: "a mounting plate",
  minutes: 12,
  learn: ["Centred shapes", "Rounded corners (fillet)", "Sketch on a face", "Cut through", "Countersunk holes", "Change a size later"],
  steps: [
    { title: "Let's make a mounting plate", info: true,
      body: "A 60 × 40 mm plate with rounded corners, a round window through the middle and two countersunk screw holes. At the end you'll change the window's size and watch the part update." },
    ...sketchOpeningSteps(),
    {
      title: "Use the centre rectangle",
      body: "Tap Center rect in the sketch tools. It draws from the middle out, so the plate stays centred.",
      target: (a) => (editing(a) && !a.sketcher.busy ? toolBtn("Center rect") : null),
      done: (a) => (!!editing(a) && a.sketcher.tool === "rectCenter") || !!plateBox(a),
      auto: async (a) => { await sketchOn(a, onFloor, XY); a.sketcher.setTool("rectCenter"); },
    },
    {
      title: "Draw it from the middle",
      body: "Tap the centre (spot 1, where the two coloured lines cross), then out towards a corner (spot 2).",
      marks: (a) => (editing(a) && !a.sketcher.isPending ? [a.sketcher.pts.length ? null : [0, 0, 0], [30, 20, 0]] : []),
      done: (a) => (!!editing(a) && a.sketcher.isPending) || !!plateBox(a),
      auto: async (a) => { await sketchOn(a, onFloor, XY); wipe(a); await drawRect(a, true, 0, 0, 60, 40); },
    },
    {
      title: "Size it: 60 by 40",
      body: describe("Type 60, press Tab, type 40, then press Enter.", "Tap W in the size box at the top and key in 60, then tap H on the keypad and key in 40, then tap ✓."),
      target: () => pillInput(),
      done: plateSized,
      nudge: (a) => {
        if (!editing(a) || a.sketcher.isPending || plateSized(a)) return null;
        const b = plateBox(a); if (!b) return null;
        return near(b.w, 60) && near(b.h, 40) ? "The plate isn't centred. Tap Undo and draw it again from where the lines cross." : "Not quite 60 × 40. Tap Undo and try again, or let “Do it for me” fix it.";
      },
      auto: plateRect,
    },
    {
      title: "Finish the sketch",
      body: "Tap Finish.",
      target: () => finishBtn(),
      done: (a) => (!!floorSketch(a) && !editing(a)) || feats(a, "extrude").length > 0,
      auto: async (a) => { if (editing(a)) a.finishSketch(true); await sleep(500); },
    },
    {
      title: "Extrude it 5 mm",
      body: describe("Click Extrude, click the distance tag by the arrow and type 5, press Enter, then click Confirm.",
        "Tap Extrude, tap the distance tag by the arrow, key in 5 and tap ✓, then tap Confirm."),
      target: (a) => (draftIs(a, "extrude") ? (near(num(a, a.draft.distance), 5) ? confirmBtn() : valueAt("distance")) : plateExt(a) ? tlItem(a, plateExt(a)) : ctxChip("Extrude") ?? menuTarget(a, "create", "From Sketch", "Extrude")),
      done: (a) => !!plateExt(a) && near(num(a, plateExt(a).distance), 5),
      nudge: (a) => (plateExt(a) && !draftIs(a, "extrude") && !near(num(a, plateExt(a).distance), 5) ? "The plate isn't 5 mm thick. Tap Extrude 1 in the timeline, set the distance to 5 and tap Confirm." : null),
      auto: async (a) => {
        await feature(a, "extrude", (f) => { f.distance = "5"; }, undefined, plateExt(a)); await addFeature(a);
      },
    },
    {
      title: "Round the corners",
      body: describe("Open Modify → Edges → Fillet.", "Tap Modify, then Edges, then Fillet."),
      target: (a) => menuTarget(a, "modify", "Edges", "Fillet"),
      done: (a) => draftIs(a, "fillet") || feats(a, "fillet").length > 0,
      auto: async (a) => { await feature(a, "fillet", () => {}); },
    },
    ...cornerSteps({
      title: "Pick the four corner edges",
      body: "Tap the short upright edge at each corner (spots 1–4). Turn the view to reach the one at the back. Tap an edge again to un-pick it.",
      menu: ["modify", "Edges", "Fillet"], spots: plateCorners, radius: 6,
      hint: "Edges are easiest to hit with the view turned a little, and zoomed in. Picked edges turn yellow.",
    }),
    {
      title: "Sketch on the top",
      body: "Tap the top face of the plate (the spot), then tap Sketch in the bar that appears.",
      marks: (a) => { const g = plateGeom(a); return a.mode === "model" && !ctxChip("Sketch") && g ? [[(g.x0 + g.x1) / 2, g.cy, g.z1]] : []; },
      target: (a) => (editing(a) && !topSketch(a) ? cancelBtn() : ctxChip("Sketch")),
      done: (a) => !!topSketch(a),
      nudge: (a) => (editing(a) && !topSketch(a) ? "This sketch isn't on the top face. Tap the red ✕ at the top left, then tap the big flat top of the plate."
        : a.mode === "model" && a.selection.length && a.selection[0].kind !== "face" ? "That picked an edge, not the face. Tap Clear, then tap the middle of the top." : null),
      auto: plateTopSketch,
    },
    {
      title: "Draw a 20 mm circle in the middle",
      body: describe("Click Circle, then the centre (spot 1), then spot 2. Type 20 and press Enter — that's the diameter.",
        "Tap Circle, then the centre (spot 1), then spot 2. Tap the Ø box at the top, key in 20 and tap ✓ — that's the diameter."),
      target: (a) => (!editing(a) ? null : a.sketcher.isPending ? pillInput() : a.sketcher.tool !== "circle" ? toolBtn("Circle") : null),
      marks: (a) => (editing(a) && a.sketcher.tool === "circle" && !a.sketcher.isPending ? [a.sketcher.pts.length ? null : [0, 0, plateTop(a)], [10, 0, plateTop(a)]] : []),
      done: (a) => diaOf(topSketch(a)) != null || !!theCut(a),
      nudge: (a) => { const sk = topSketch(a); return editing(a) && sk?.entities.some((e) => e.kind === "circle") && diaOf(sk) == null && !a.sketcher.busy ? "The circle needs its size typed in. Tap Undo, draw it again and type 20 before pressing Enter." : null; },
      auto: async (a) => { await plateTopSketch(a); wipe(a); await drawCircle(a, 0, 0, 20); },
    },
    {
      title: "Finish the sketch",
      body: "Tap Finish.",
      target: () => finishBtn(),
      done: (a) => (diaOf(topSketch(a)) != null && !editing(a)) || !!theCut(a),
      auto: async (a) => { if (editing(a)) a.finishSketch(true); await sleep(500); },
    },
    {
      title: "Cut the window",
      body: describe("Click Extrude, then Parameters (the sliders at the top) and choose Cut. Check the distance is 5 and click Confirm. The circle is cut right through the plate.",
        "Tap Extrude, then Parameters (the sliders at the top) and choose Cut. Check the distance is 5 and tap Confirm. The circle is cut right through the plate."),
      target: (a) => (!(draftIs(a, "extrude") && a.draftIsNew) ? (draftIs(a, "extrude") ? toolCancel() : ctxChip("Extrude") ?? menuTarget(a, "create", "From Sketch", "Extrude")) : a.draft.op !== "cut" ? segBtn("Cut") : near(num(a, a.draft.distance), 5) ? confirmBtn() : valueAt("distance")),
      done: (a) => !!theCut(a),
      nudge: (a) => (draftIs(a, "extrude") && !a.draftIsNew ? "That's the plate's own extrude. Tap the red ✕ at the top left, then Extrude to make a new one for the window." : draftIs(a, "extrude") && a.draft.op === "join" ? "Join would add a disc on top. Choose Cut to make a hole instead." : null),
      auto: async (a) => {
        const sk = topSketch(a);
        await feature(a, "extrude", (f) => { if (sk) f.profile = { sketch: sk.id, seeds: "all" }; f.op = "cut"; f.flip = true; f.mode = "one"; f.distance = "5"; f.targets = []; });
        await addFeature(a);
      },
    },
    {
      title: "Two screw holes",
      body: describe("Open Create → Features → Hole, then tap the top at both spots.", "Tap Create → Features → Hole, then tap the top at both spots."),
      target: (a) => (draftIs(a, "hole") ? null : menuTarget(a, "create", "Features", "Hole")),
      marks: (a) => (draftIs(a, "hole") ? plateHoles(a).map((p, i) => (i < a.draft.points.length ? null : p)) : []),
      done: (a) => (draftIs(a, "hole") && a.draft.points.length >= 2) || !!theHole(a),
      auto: plateHolesPlaced,
    },
    {
      title: "Make them countersunk",
      body: "Open Parameters (the sliders at the top) and choose Countersink so flat-head screws sit flush, then tap Confirm.",
      target: (a) => (draftIs(a, "hole") ? (a.draft.kind !== "countersink" ? segBtn("Countersink") : confirmBtn()) : tlItem(a, theHole(a))),
      done: (a) => theHole(a)?.kind === "countersink",
      nudge: (a) => (theHole(a) && theHole(a).kind !== "countersink" && !draftIs(a, "hole") ? "Those are plain holes. Tap Hole 1 in the timeline, choose Countersink in Parameters and tap Confirm." : null),
      auto: async (a) => {
        if (!theHole(a) && !(draftIs(a, "hole") && a.draftIsNew && a.draft.points.length >= 2)) await plateHolesPlaced(a);
        await feature(a, "hole", (f) => { f.kind = "countersink"; }, undefined, theHole(a));
        await addFeature(a);
      },
    },
    {
      title: "Change your mind: a bigger window",
      body: "Everything you've made is a step in the timeline at the bottom. Tap Sketch 2 there to open the circle's sketch again.",
      target: (a) => tlItem(a, topSketch(a)),
      done: (a) => (!!editing(a) && editing(a) === topSketch(a)) || near(diaOf(topSketch(a)) ?? 0, 30),
      auto: async (a) => { await toModel(a); const sk = topSketch(a); if (sk) a.editFeature(sk); await sleep(500); },
    },
    {
      title: "Make it 30",
      body: describe("Click the Ø20 dimension, type 30 and press Enter.", "Tap the Ø20 dimension, key in 30 and tap ✓."),
      target: () => (pillInput() ?? dimLabel("Ø20")),
      done: (a) => near(diaOf(topSketch(a)) ?? 0, 30),
      auto: async (a) => {
        const sk = topSketch(a); if (!sk) return;
        if (editing(a) !== sk) { await toModel(a); a.editFeature(sk); await sleep(500); }
        const s = a.sketcher;
        if (s.isPending) s.cancel();
        const c = s.sk.constraints.find((x: any) => x.type === "diameter");
        if (c) s.mutate("Dimension", () => { c.expr = "30"; c.value = 30; });
        s.closePill?.();
        a.renderSketchUI();
        await sleep(200);
      },
    },
    {
      title: "Finish and watch it update",
      body: "Tap Finish. The cut follows the new size by itself — that's what makes it parametric.",
      target: () => finishBtn(),
      done: (a) => !editing(a) && near(diaOf(topSketch(a)) ?? 0, 30),
      auto: async (a) => { if (editing(a)) a.finishSketch(true); await sleep(700); },
    },
    exportStep(),
  ],
};

// ------------------------------------------------------------------ 3. Everything: a desk organiser
const wallVar = (a: A) => (a.doc.params ?? []).find((p: any) => p.name === "wall");
const potBox = (a: A) => feats(a, "primitive").find((f: any) => f.shape === "box") as any;
const potSized = (a: A) => { const b = potBox(a); return !!b && near(num(a, b.params.width), 80) && near(num(a, b.params.depth), 60) && near(num(a, b.params.height), 90); };
/** the pot's box, from the Box's own sizes when it sits plainly on the floor (else from what's on screen) */
const potGeom = (a: A) => {
  const b = potBox(a);
  if (b && b.plane?.normal?.[2] > 0.99 && Math.abs(b.plane.origin?.[2] ?? 0) < 1e-6 && !b.centered && (b.offset ?? []).every((v: string) => num(a, v) === 0) && num(a, b.rotate ?? "0") === 0) {
    const w = num(a, b.params.width), d = num(a, b.params.depth), hh = num(a, b.params.height);
    if (w > 0 && d > 0 && hh > 0) return { x0: -w / 2, x1: w / 2, y0: -d / 2, y1: d / 2, z0: 0, z1: hh, cx: 0, cy: 0 };
  }
  return partBox(a);
};
const potMarks = (a: A): { edges: Vec3[]; top: Vec3; front: Vec3 } | null => {
  const p = potGeom(a); if (!p) return null;
  const zm = (p.z0 + p.z1) / 2;
  return { edges: [[p.x1, p.y0, zm], [p.x1, p.y1, zm], [p.x0, p.y1, zm], [p.x0, p.y0, zm]], top: [p.cx + (p.x1 - p.cx) * 0.3, p.cy + (p.y1 - p.cy) * 0.25, p.z1], front: [p.cx, p.y0, p.z0 + (p.z1 - p.z0) * 0.55] };
};
const theShell = (a: A) => feats(a, "shell")[0] as any;
const shellUsesWall = (a: A) => String(theShell(a)?.thickness ?? "").trim() === "wall";
const frontText = (a: A) => feats(a, "text").find((f: any) => f.plane?.normal?.[1] < -0.99) as any;
async function potShell(a: A) {
  const m = potMarks(a); if (!m) throw new Error("no box");
  const b = firstBody(a);
  await feature(a, "shell", (f) => { f.body = b; if (!f.faces.length) f.faces = [{ body: b, p: m.top, n: [0, 0, 1] }]; });
}
async function potText(a: A) {
  const m = potMarks(a); if (!m) throw new Error("no box");
  await feature(a, "text", (f) => {
    if (!(f.plane?.normal?.[1] < -0.99)) { f.plane = planeOnFace(a, m.front, [0, -1, 0]); f.offset = localStr(f.plane, m.front); }
    f.op = "cut";
  });
}

const EVERYTHING: TutLevel = {
  id: "everything",
  title: "Everything",
  part: "a desk organiser",
  minutes: 20,
  learn: ["Variables", "Ready-made shapes", "Rounded edges", "Shell (hollow out)", "Engraved text", "Print Check", "Section view", "Change a variable"],
  steps: [
    { title: "Let's make a desk organiser", info: true,
      body: "A pen pot with rounded corners, walls of an exact thickness and a name engraved on the front. You'll check it prints well, look inside it, then thicken every wall at once with a variable." },
    {
      title: "Open Settings",
      body: "A variable is a size with a name. You'll make one for the wall thickness. Tap Settings.",
      target: () => q(".dock .settings-btn"),
      done: (a) => modalTitle() === "Settings" || modalTitle() === "Variables" || (a.doc.params ?? []).length > 0,
      auto: (a) => { a.settingsDialog(); },
    },
    {
      title: "Add a variable",
      body: "Under “This part's variables” tap Add a variable, then Add variable.",
      target: () => q(".modal .chip"),
      done: (a) => (a.doc.params ?? []).length > 0,
      auto: (a) => { a.doc.params.push({ name: "wall", expr: "2" }); a.commit("Variable"); a.variablesDialog(); },
    },
    {
      title: "Call it wall, set it to 2",
      body: describe("Change the name to wall and press Enter. Then click the value, type 2 and press Enter.",
        "Change the name to wall and tap Done on the keyboard. Then tap the value, key in 2 and tap ✓."),
      target: (a) => { const rows = document.querySelectorAll(".modal .param-row"); if (!rows.length) return q(".modal .chip") ?? q(".dock .settings-btn"); const r = rows[0]; return (keypadOpen() ? q(".keypad .kp-grid") : wallVar(a) ? r.querySelector(".numbox") : r.querySelector("input")) as HTMLElement; },
      done: (a) => !!wallVar(a) && (near(num(a, wallVar(a).expr), 2) || !!potBox(a)),
      nudge: (a) => ((a.doc.params ?? []).length > 1 && !wallVar(a) ? "Rename the first variable to wall." : null),
      auto: (a) => {
        const ps = a.doc.params;
        const p = wallVar(a) ?? ps[0] ?? (ps.push({ name: "wall", expr: "2" }), ps[0]);
        p.name = "wall"; p.expr = "2";
        a.commit("Variable");
        if (modalTitle() === "Variables") a.variablesDialog();
      },
    },
    {
      title: "Add a box",
      body: describe("Close the window, then open Create → Shapes → Box.", "Close the window, then tap Create → Shapes → Box."),
      target: (a) => (document.querySelector(".modal") ? q(".modal .panel-head .icon-btn") : menuTarget(a, "create", "Shapes", "Box")),
      done: (a) => (draftIs(a, "primitive") && a.draft.shape === "box") || !!potBox(a),
      auto: async (a) => { await feature(a, "primitive", () => {}, "box"); },
    },
    {
      title: "Make it 80 × 60, and 90 tall",
      body: describe("Click each size tag on the box and type the size — 80 wide, 60 deep, 90 tall — then click Confirm.",
        "Tap each size tag on the box and key in the size — 80 wide, 60 deep, 90 tall — then tap Confirm."),
      target: (a) => {
        if (!draftIs(a, "primitive")) return potBox(a) ? tlItem(a, potBox(a)) : null;
        const p = a.draft.params;
        if (!near(num(a, p.width), 80)) return valueAt("params.width");
        if (!near(num(a, p.depth), 60)) return valueAt("params.depth");
        if (!near(num(a, p.height), 90)) return valueAt("params.height");
        return confirmBtn();
      },
      done: (a) => potSized(a),
      nudge: (a) => (potBox(a) && !potSized(a) && !draftIs(a, "primitive") ? "The box isn't 80 × 60 × 90 yet. Tap Shape 1 in the timeline, fix the sizes and tap Confirm." : null),
      auto: async (a) => {
        await feature(a, "primitive", (f) => { Object.assign(f.params, { width: "80", depth: "60", height: "90" }); }, "box", potBox(a)); await addFeature(a);
      },
    },
    {
      title: "Round the upright edges",
      body: describe("Open Modify → Edges → Fillet.", "Tap Modify, then Edges, then Fillet."),
      target: (a) => menuTarget(a, "modify", "Edges", "Fillet"),
      done: (a) => draftIs(a, "fillet") || feats(a, "fillet").length > 0,
      auto: async (a) => { await feature(a, "fillet", () => {}); },
    },
    ...cornerSteps({
      title: "Pick the four upright edges",
      body: "Tap each of the four upright corner edges (the spots). Turn the view to reach the one at the back.",
      menu: ["modify", "Edges", "Fillet"], spots: (a) => potMarks(a)?.edges ?? [], radius: 8,
      hint: "Turn the view a little to reach the edge at the back. Picked edges turn yellow.",
    }),
    {
      title: "Hollow it out",
      body: describe("Open Modify → Faces → Shell, then tap the top face (the spot). That face is left open.", "Tap Modify → Faces → Shell, then tap the top face (the spot) to leave it open."),
      target: (a) => (draftIs(a, "shell") ? null : menuTarget(a, "modify", "Faces", "Shell")),
      marks: (a) => (draftIs(a, "shell") && !a.draft.faces.length && potMarks(a) ? [potMarks(a)!.top] : []),
      done: (a) => (draftIs(a, "shell") && a.draft.faces.length > 0) || !!theShell(a),
      auto: potShell,
    },
    {
      title: "Use the variable",
      body: describe("Click the wall tag by the arrow and type the word wall instead of a number (or click the wall key) — the shell now takes its thickness from your variable. Press Enter, then click Confirm.",
        "Tap the wall tag by the arrow, then the wall key on the keypad instead of a number — the shell now takes its thickness from your variable. Tap ✓, then Confirm."),
      target: (a) => (draftIs(a, "shell") ? (String(a.draft.thickness).trim() === "wall" ? confirmBtn() : valueAt("thickness")) : tlItem(a, theShell(a))),
      done: (a) => shellUsesWall(a),
      nudge: (a) => (theShell(a) && !shellUsesWall(a) && !draftIs(a, "shell") ? "The shell has a plain number. Tap Shell 1 in the timeline, set the wall to wall and tap Confirm." : null),
      auto: async (a) => {
        if (!theShell(a)) await potShell(a);
        await feature(a, "shell", (f) => { f.thickness = "wall"; }, undefined, theShell(a));
        await addFeature(a);
      },
    },
    {
      title: "Engrave a name on the front",
      body: "Tap the front face (the spot), then tap Text in the bar that appears.",
      marks: (a) => (a.mode === "model" && !ctxChip("Text") && potMarks(a) ? [potMarks(a)!.front] : []),
      target: () => ctxChip("Text"),
      done: (a) => (draftIs(a, "text") && a.draft.plane?.normal?.[1] < -0.99) || !!frontText(a),
      nudge: (a) => (draftIs(a, "text") && !(a.draft.plane?.normal?.[1] < -0.99) ? "Tap the front face of the pot to put the text there."
        : a.mode === "model" && a.selection.length && a.selection[0].kind !== "face" ? "That picked an edge, not the face. Tap Clear, then tap the middle of the front." : null),
      auto: potText,
    },
    {
      title: "Type PENS, then Confirm",
      body: "Open Parameters (the sliders at the top) and replace the text with PENS. Set the letter height to 14 and the depth to 1 (on the model, or in Parameters), then tap Confirm.",
      target: (a) => {
        if (!draftIs(a, "text")) return null;
        const f = a.draft;
        if (f.text.trim().toUpperCase() !== "PENS") return inParams("textarea");
        if (!near(num(a, f.size), 14)) return valueAt("size");
        if (!near(num(a, f.depth), 1)) return valueAt("depth");
        return confirmBtn();
      },
      done: (a) => !!frontText(a),
      auto: async (a) => { await potText(a); await feature(a, "text", (f) => { f.text = "PENS"; f.size = "14"; f.depth = "1"; }); await addFeature(a); },
    },
    {
      title: "Check it prints well",
      body: describe("Open Inspect → Print Check. Anything red overhangs and would need supports.", "Tap Inspect, then Print Check. Anything red overhangs and would need supports."),
      target: (a) => menuTarget(a, "inspect", null, "Print Check"),
      done: (a) => a.mode === "print" || !!a.__tut?.print,
      auto: async (a) => { await toModel(a); a.enterPrint(); await sleep(600); },
    },
    {
      title: "Close Print Check",
      body: "Upright walls print fine, so there's nothing to fix here. Tap ✕ on the Print Check panel to carry on.",
      target: () => q(".panel.open .panel-head .icon-btn"),
      done: (a) => !!a.__tut?.printClosed || (!!a.__tut?.print && a.mode !== "print"),
      auto: async (a) => { if (a.mode === "print") a.exitMode(); await sleep(400); },
    },
    {
      title: "Look inside with a section",
      body: describe("Open Inspect → Section and drag the Position slider to slice through the pot. Close it (✕) when you've seen the walls.",
        "Tap Inspect, then Section, and drag the Position slider to slice the pot. Close it (✕) when you've seen the walls."),
      target: (a) => (a.mode === "section" ? (a.__tut?.slid ? q(".panel.open .panel-head .icon-btn") : q(".panel.open input[type=range]")) : menuTarget(a, "inspect", null, "Section")),
      done: (a) => !!a.__tut?.sectionClosed || (!!a.__tut?.section && a.mode !== "section"),
      stages: true,
      // first time: open it (so you see the slice); second time: close it
      auto: async (a) => { if (a.mode === "section") { a.exitMode(); await sleep(400); return; } await toModel(a); a.enterSection(); a.__tut.slid = true; await sleep(900); },
    },
    {
      title: "Make every wall thicker at once",
      body: describe("Open Settings → this part's variables, change wall from 2 to 3 and press Enter. The whole pot updates.",
        "Open Settings → this part's variables, tap wall's value, key in 3 and tap ✓. The whole pot updates."),
      target: () => (keypadOpen() ? q(".keypad .kp-grid") : null) ?? (q(".modal .param-row .numbox") ?? (modalTitle() === "Settings" ? q(".modal .chip") : document.querySelector(".modal") ? q(".modal .panel-head .icon-btn") : q(".dock .settings-btn"))),
      done: (a) => !!wallVar(a) && near(num(a, wallVar(a).expr), 3),
      auto: (a) => { const p = wallVar(a); if (p) { p.expr = "3"; a.commit("Variable"); } if (modalTitle() === "Variables") a.variablesDialog(); },
    },
    exportStep(),
  ],
};

export const TUTORIALS: TutLevel[] = [BASICS, INTERMEDIATE, EVERYTHING];

// ------------------------------------------------------------------ the guide on screen
const STORE = "dadcad.tutorial";
interface Saved { level: TutLevel["id"]; doc: string; seen: number[]; flags: Record<string, boolean>; finished?: boolean; min?: boolean }
const load = (): Saved | null => { try { return JSON.parse(localStorage.getItem(STORE) ?? "null"); } catch { return null; } };
const save = (s: Saved | null) => { try { if (s) localStorage.setItem(STORE, JSON.stringify(s)); else localStorage.removeItem(STORE); } catch { /* private mode: fine */ } };

/** what the card must not cover */
const AVOID = [".dim-pill", ".context-bar.on", ".sheet.open", ".params-panel.open", ".sel-pop.open", ".keypad", ".tool-help.on", ".panel.open", ".tray.open", ".modal-card", ".sketchbar.open .sk-tools", ".hint.on", ".view-btns", ".viewcube", ".layers-btn", ".hist-btns", ".empty-state.on .empty-actions", ".empty-state.on .empty-title"];

export class Tutorial {
  private card: HTMLElement;
  private ring: HTMLElement;
  private marksEl: HTMLElement;
  private timer = 0;
  private raf = 0;
  private level: TutLevel | null = null;
  private docId = "";
  private seen = new Set<number>();
  private flags: Record<string, boolean> = {};
  private cur = -1;
  private since = 0;
  private busy = false;
  private confirming = false;
  private finished = false;
  private min = false;
  private lastKey = "";
  private lastMode = "";
  private target: Element | null = null;
  private pts: (Vec3 | null)[] = [];
  private behind: boolean[] = [];
  private spot: [number, number] | null = null;
  /** the step whose spots the view has been turned to show */
  private framed = -1;
  /** the card opened by hand on a phone (stays open even over a feature's panel) */
  private opened = false;

  constructor(private app: A) {
    this.card = h("div", { class: "tut-card", role: "dialog", "aria-live": "polite", "aria-label": "Tutorial" });
    this.ring = h("div", { class: "tut-ring", "aria-hidden": "true" });
    this.marksEl = h("div", { class: "tut-marks", "aria-hidden": "true" });
    document.body.append(this.marksEl, this.ring, this.card);
    window.addEventListener("resize", () => { this.spot = null; });
    // moving the section slider counts as having looked
    document.addEventListener("input", (e) => { if (this.level && (e.target as Element)?.closest?.(".panel") && this.app.mode === "section" && !this.flags.slid) { this.flags.slid = true; this.persist(); } }, true);
  }

  get active() { return !!this.level && !this.finished; }

  /** the level picker */
  chooser() {
    const a = this.app;
    const cards = TUTORIALS.map((t, i) => h("button", { class: "tut-level", onclick: () => { a.closeModal(); void this.start(t.id); } },
      h("span", { class: "tut-level-top" },
        h("span", { class: "tut-dots", "aria-label": `Level ${i + 1} of 3` }, ...[0, 1, 2].map((k) => h("i", { class: k <= i ? "on" : "" }))),
        h("span", { class: "tut-min" }, `about ${t.minutes} min`)),
      h("span", { class: "tut-level-title" }, t.title),
      h("span", { class: "tut-makes" }, "Make ", h("b", null, t.part)),
      h("span", { class: "tut-learn" }, t.learn.join(" · ")),
      h("span", { class: "tut-go" }, icon("play", 16), "Start")));
    a.modal("Learn DadCAD", h("div", { class: "tut-chooser" },
      h("p", { class: "note" }, "Each tutorial walks you through making one real part. It points at what to tap, checks your work as you go and can do any step for you. It starts a new part, so nothing of yours is changed."),
      h("div", { class: "tut-levels" }, ...cards)), true);
  }

  async start(id: TutLevel["id"], resume?: Saved) {
    const a = this.app;
    const lv = TUTORIALS.find((t) => t.id === id); if (!lv) return;
    this.halt(); runToken++;
    if (!resume) {
      await a.newProject();
      // the steps are written in millimetres
      a.doc.units = "mm";
      a.doc.name = `Tutorial: ${lv.part.replace(/^an? /, "")}`;
      a.lastSnapshot = a.snap(); // so Undo can never take the part back to other units
      a.renderTop(); a.scheduleSave();
    }
    this.level = lv; this.docId = a.doc.id;
    this.seen = new Set(resume?.seen ?? []); this.flags = { ...(resume?.flags ?? {}) };
    this.card.className = "tut-card"; this.framed = -1;
    this.cur = -1; this.finished = false; this.confirming = false; this.busy = false; this.min = !!resume?.min; this.lastKey = ""; this.spot = null; this.lastMode = a.mode;
    a.__tut = this.flags;
    this.persist();
    document.body.classList.add("tut-on");
    this.tick();
    this.timer = window.setInterval(() => this.tick(), 250);
    const frame = () => { this.frame(); this.raf = requestAnimationFrame(frame); };
    this.raf = requestAnimationFrame(frame);
  }

  /** pick the tutorial back up after a reload, if this part is one */
  resumeIfAny() {
    const s = load();
    if (s && !s.finished && s.doc === this.app.doc?.id) void this.start(s.level, s);
  }

  private halt() {
    clearInterval(this.timer); this.timer = 0;
    cancelAnimationFrame(this.raf); this.raf = 0;
  }
  stop() {
    this.halt(); runToken++;
    this.level = null; this.finished = false; this.target = null; this.pts = [];
    this.card.className = "tut-card"; this.ring.classList.remove("on"); clear(this.marksEl);
    document.body.classList.remove("tut-on");
    save(null);
  }

  /** the first step not done yet (explanations count once read, or once you've moved past them) */
  private position(): number {
    const a = this.app, steps = this.level!.steps;
    const ok = (s: TutStep) => { try { return !!s.done?.(a); } catch { return false; } };
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.info) {
        if (this.seen.has(i)) continue;
        const next = steps.slice(i + 1).find((x) => !x.info);
        if (next && ok(next)) { this.seen.add(i); this.persist(); continue; }
        return i;
      }
      if (!ok(s)) return i;
    }
    return steps.length;
  }

  private tick() {
    const a = this.app;
    if (!this.level) return;
    if (a.doc?.id !== this.docId) { this.hide(); return; } // another part is open: wait quietly
    // what's been looked at (these leave no trace in the part)
    const m = a.mode;
    const flag = (k: string) => { if (!this.flags[k]) { this.flags[k] = true; this.persist(); } };
    if (m === "print") flag("print");
    if (this.lastMode === "print" && m !== "print") flag("printClosed");
    if (m === "section") flag("section");
    if (this.lastMode === "section" && m !== "section") flag("sectionClosed");
    this.lastMode = m;
    if (this.finished) { this.card.classList.add("on"); return; }
    if (this.busy) return; // "Do it for me" is working: wait for it to finish before judging where we are
    const p = this.position();
    if (p >= this.level.steps.length) { this.finish(); return; }
    const w = this.level.steps[p].watch;
    if (w) { const before = JSON.stringify(this.flags); w(a, this.flags); if (JSON.stringify(this.flags) !== before) { this.persist(); this.tick(); return; } }
    if (p !== this.cur) {
      const forward = p > this.cur && this.cur >= 0;
      this.cur = p; this.since = performance.now(); this.spot = null; this.confirming = false; this.opened = false;
      if (forward) { this.card.classList.remove("advanced"); void this.card.offsetWidth; this.card.classList.add("advanced"); }
    }
    this.render();
  }

  private hide() { this.card.classList.remove("on"); this.ring.classList.remove("on"); this.target = null; this.pts = []; }

  private render() {
    const a = this.app, lv = this.level!, s = lv.steps[this.cur];
    const stuck = !!s.hint && performance.now() - this.since > 20000;
    let nudge: string | null = null; try { nudge = s.nudge?.(a) ?? null; } catch { nudge = null; }
    const body = typeof s.body === "function" ? s.body(a) : s.body;
    const phone = !desktop();
    // on a phone a feature's panel fills the lower half: the card shrinks to its title so the part stays in view
    const autoMin = phone && !!(q(".sheet.open") || q(".params-panel.open") || q(".panel.open") || keypadOpen() || document.body.classList.contains("kb")) && !nudge && !this.confirming && !this.opened;
    const mini = this.min || autoMin;
    const key = [lv.id, this.cur, this.busy, this.confirming, stuck, nudge, body, mini, phone].join("|");
    if (key !== this.lastKey) {
      this.lastKey = key;
      clear(this.card);
      const total = lv.steps.length;
      const toggle = () => {
        if (mini) { this.min = false; this.opened = true; } else { this.min = true; this.opened = false; }
        this.spot = null; this.persist(); this.render();
      };
      const autoBtn = (small: boolean) => (s.auto && !this.confirming
        ? h("button", { class: "btn ghost tut-auto" + (small ? " sm" : ""), disabled: this.busy, title: "Do this step for me", onclick: () => void this.doIt() }, icon("magic", 16), this.busy ? (small ? "…" : "Doing it…") : small ? "Do it" : "Do it for me")
        : null);
      const x = h("button", { class: "icon-btn tut-x", "aria-label": "Leave the tutorial", title: "Leave the tutorial", onclick: () => { this.confirming = true; this.min = false; this.opened = true; this.render(); } }, icon("close", 18));
      const bar = h("div", { class: "tut-bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(total), "aria-valuenow": String(this.cur) }, h("i", { style: `width:${Math.max(3, (this.cur / total) * 100)}%` }));
      this.card.classList.toggle("min", mini);
      if (mini) {
        this.card.append(
          h("div", { class: "tut-head" },
            h("button", { class: "tut-badge only", "aria-expanded": "false", "aria-label": "Show the whole step", title: "Show the whole step", onclick: toggle }, icon("learn", 16), icon("chevronDown", 14)),
            h("button", { class: "tut-mini", onclick: toggle, title: "Show the whole step" }, h("span", null, s.title), h("small", null, `${this.cur + 1}/${total}`)),
            autoBtn(true), x),
          bar);
      } else {
        const parts: (Node | null)[] = [
          h("div", { class: "tut-head" },
            h("button", { class: "tut-badge", "aria-expanded": "true", title: "Tuck the card away", onclick: toggle }, icon("learn", 16), h("span", null, lv.title), icon("chevronDown", 14)),
            h("span", { class: "tut-count" }, `${this.cur + 1} of ${total}`),
            phone ? autoBtn(true) : null, x),
          bar,
          h("h3", { class: "tut-title" }, s.title),
          h("p", { class: "tut-body" }, body),
          nudge ? h("p", { class: "tut-nudge" }, icon("warning", 16), h("span", null, nudge)) : stuck ? h("p", { class: "tut-hint" }, icon("info", 16), h("span", null, s.hint!)) : null,
          this.confirming
            ? h("div", { class: "tut-actions" }, h("span", { class: "tut-ask" }, "Leave the tutorial? Your part stays."),
              h("button", { class: "btn ghost", onclick: () => { this.confirming = false; this.render(); } }, "Stay"),
              h("button", { class: "btn primary", onclick: () => this.stop() }, "Leave"))
            : (s.info || (s.auto && !phone)) ? h("div", { class: "tut-actions" },
              phone ? null : autoBtn(false),
              s.info ? h("button", { class: "btn primary", onclick: () => { this.seen.add(this.cur); this.persist(); this.tick(); } }, this.cur === 0 ? "Let's go" : "Next", icon("chevron", 16)) : null) : null,
        ];
        this.card.append(...(parts.filter(Boolean) as Node[]));
      }
    }
    this.card.classList.add("on");
    // what to point at
    let t: Element | null = null;
    try { t = this.busy ? null : s.target?.(a) ?? null; } catch { t = null; }
    const was = this.target;
    this.target = t && vis(t) ? t : null;
    if (this.target && this.target !== was) scrollToSee(this.target);
    let pts: (Vec3 | null)[] = [];
    try { pts = this.busy ? [] : s.marks?.(a) ?? []; } catch { pts = []; }
    this.pts = pts;
    this.behind = pts.map((p) => { if (!p) return false; try { return !a.vp.isVisible(new THREE.Vector3(...p)); } catch { return false; } });
    this.placeCard();
    this.showMarks();
  }

  /** spots to tap that are off screen: turn the view (once per step) so they're all in sight */
  private showMarks() {
    const live = this.pts.filter((p): p is Vec3 => !!p);
    if (!live.length || this.framed === this.cur) return;
    if (this.app.vp.anim) return; // the view is still moving (e.g. turning to face a new sketch): wait for it
    const a = this.app, vr = a.vp.el.getBoundingClientRect(), m = 30;
    const off = live.some((p) => { const [x, y] = a.vp.worldToScreen(p); return !(x > m && y > m && x < vr.width - m && y < vr.height - m); });
    const hidden = this.pts.every((p, i) => !p || this.behind[i]);
    // a spot under a button, the card or a panel can't be tapped
    const blocked = live.some((p) => { const [x, y] = a.vp.worldToScreen(p); const el = document.elementFromPoint(vr.left + x, vr.top + y); return !!el && !a.vp.el.contains(el); });
    this.framed = this.cur;
    if (!off && !hidden && !blocked) return;
    const box = new THREE.Box3();
    for (const p of live) box.expandByPoint(new THREE.Vector3(...p));
    const pb = partBox(a); if (pb) box.expandByPoint(new THREE.Vector3(pb.x0, pb.y0, pb.z0)).expandByPoint(new THREE.Vector3(pb.x1, pb.y1, pb.z1));
    if (a.mode === "pickPlane") box.expandByPoint(new THREE.Vector3(0, 0, 0)).expandByPoint(new THREE.Vector3(25, 25, 25)); // the origin planes
    box.expandByScalar(4);
    // leave room round the edges for the buttons and the card
    box.expandByVector(box.getSize(new THREE.Vector3()).multiplyScalar(blocked ? 0.3 : 0.1));
    if (hidden && pb && a.mode !== "sketch") {
      // every spot is round the back: turn to look at them from their side (a little from above)
      const c = new THREE.Vector3((pb.x0 + pb.x1) / 2, (pb.y0 + pb.y1) / 2, (pb.z0 + pb.z1) / 2);
      const d = new THREE.Vector3(...live[0]).sub(c); d.z = 0;
      if (d.lengthSq() < 1e-6) d.set(1, -1, 0);
      d.normalize().add(new THREE.Vector3(0, 0, 0.6)).normalize();
      a.vp.setView([d.x, d.y, d.z], [0, 0, 1], false);
      a.vp.fit(true, box);
    } else a.vp.fit(true, box);
    this.spot = null;
  }

  private async doIt() {
    const s = this.level?.steps[this.cur]; if (!s?.auto || this.busy) return;
    const at = this.cur, tok = runToken;
    this.busy = true; this.render();
    let failed = false;
    try { await s.auto(this.app); }
    catch (e) {
      failed = true;
      if (e instanceof Cancelled || tok !== runToken) return; // the tutorial was left (or another started) meanwhile
      console.warn("tutorial step", e); this.app.toast("That step couldn't be done for you. Try it by hand, or Undo and try again.", "warn");
    }
    finally {
      if (tok === runToken) {
        this.busy = false;
        this.tick();
        if (!failed && !s.stages && this.cur === at && this.level && !this.finished) this.app.toast("Nearly — have a look at what's on screen, then try the step again.", "info");
      }
    }
  }

  private persist() { if (this.level) save({ level: this.level.id, doc: this.docId, seen: [...this.seen], flags: this.flags, finished: this.finished, min: this.min }); }

  /** the card goes where it covers neither the target, the spots, nor what's open on screen — and stays put */
  private placeCard() {
    const stage = document.querySelector(".stage")?.getBoundingClientRect(); if (!stage) return;
    const avoid: DOMRect[] = [];
    if (this.target) avoid.push(this.target.getBoundingClientRect());
    const vr = this.app.vp.el.getBoundingClientRect();
    for (const p of this.pts) { if (!p) continue; const [x, y] = this.app.vp.worldToScreen(p); avoid.push(new DOMRect(vr.left + x - 30, vr.top + y - 30, 60, 60)); }
    for (const sel of AVOID) document.querySelectorAll(sel).forEach((el) => { if (vis(el)) avoid.push(el.getBoundingClientRect()); });
    // the sketch bar's hint line says much the same as the card, so the card may sit over it — but not over its buttons
    document.querySelectorAll(".sketchbar.open .sk-context").forEach((el) => { if (vis(el) && el.querySelector("button, input")) avoid.push(el.getBoundingClientRect()); });
    const cw = (this.card.offsetWidth || 340) * uiZoom(), ch = (this.card.offsetHeight || 170) * uiZoom(), m = desktop() ? 14 : 8;
    const L = stage.left + m, R = stage.right - cw - m, T = stage.top + m, B = stage.bottom - ch - m, C = stage.left + (stage.width - cw) / 2;
    const tries: [number, number][] = desktop()
      ? [[L + 50, B], [R, B], [C, T], [L + 50, T], [R - 100, T], [C, B], [L, (T + B) / 2], [R, (T + B) / 2]]
      : [[C, T + 48], [C, B], [C, T], [C, (T + B) / 2], [C, T + (B - T) * 0.25], [C, T + (B - T) * 0.75]];
    // the part (and sketch) on screen: better not covered, though less important than what's to be tapped
    const soft: DOMRect[] = [];
    const sb = this.app.vp.sceneBox() as THREE.Box3;
    if (!sb.isEmpty()) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const cx of [sb.min.x, sb.max.x]) for (const cy of [sb.min.y, sb.max.y]) for (const cz of [sb.min.z, sb.max.z]) {
        const [sx, sy] = this.app.vp.worldToScreen([cx, cy, cz]); x0 = Math.min(x0, sx); y0 = Math.min(y0, sy); x1 = Math.max(x1, sx); y1 = Math.max(y1, sy);
      }
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(vr.width, x1); y1 = Math.min(vr.height, y1);
      if (x1 > x0 && y1 > y0) soft.push(new DOMRect(vr.left + x0, vr.top + y0, x1 - x0, y1 - y0));
    }
    const overlap = (x: number, y: number, r: DOMRect) => { const ox = Math.min(x + cw, r.right) - Math.max(x, r.left), oy = Math.min(y + ch, r.bottom) - Math.max(y, r.top); return ox > 0 && oy > 0 ? ox * oy : 0; };
    // over the sketch bar's hint line, lined up with its bottom so none of it peeks out
    document.querySelectorAll(".sketchbar.open .sk-context").forEach((el) => { if (vis(el) && !el.querySelector("button, input")) { const r = el.getBoundingClientRect(); tries.push([desktop() ? L + 50 : C, r.bottom - ch]); } });
    // also try just above and just below whatever is in the way
    for (const r of avoid) for (const y of [r.top - ch - 8, r.bottom + 8]) {
      if (y < T - 0.5 || y > B + 0.5) continue;
      if (desktop()) tries.push([L + 50, y], [R, y]); else tries.push([C, y]);
    }
    const cover = ([x, y]: [number, number]) => avoid.reduce((n, r) => n + overlap(x, y, r), 0) + 0.3 * soft.reduce((n, r) => n + overlap(x, y, r), 0);
    const clampTo = ([x, y]: [number, number]): [number, number] => [Math.round(Math.max(stage.left + 4, Math.min(x, stage.right - cw - 4))), Math.round(Math.max(stage.top + 4, Math.min(y, stage.bottom - ch - 4)))];
    // stay where it is unless something now sits under it
    const hard = ([x, y]: [number, number]) => avoid.reduce((n, r) => n + overlap(x, y, r), 0);
    if (this.spot && hard(clampTo(this.spot)) < 1) { this.moveTo(clampTo(this.spot)); return; }
    let best = tries[0], bestN = Infinity;
    for (const t of tries) { const n = cover(t); if (n < bestN - 1) { bestN = n; best = t; } if (n < 1) break; }
    this.spot = clampTo(best);
    this.moveTo(this.spot);
  }
  private moveTo([x, y]: [number, number]) { const z = uiZoom(); this.card.style.transform = `translate(${x / z}px, ${y / z}px)`; }

  /** every frame: keep the ring on its target and the spots on the model as the view moves */
  private frame() {
    if (!this.level || this.app.doc?.id !== this.docId || this.finished) { this.ring.classList.remove("on"); if (this.marksEl.childElementCount) clear(this.marksEl); return; }
    const t = this.target;
    if (t && t.isConnected) {
      const r = t.getBoundingClientRect(), pad = 4;
      this.ring.style.transform = `translate(${r.left - pad}px, ${r.top - pad}px)`;
      this.ring.style.width = `${r.width + pad * 2}px`; this.ring.style.height = `${r.height + pad * 2}px`;
      this.ring.classList.add("on");
    } else this.ring.classList.remove("on");
    const vp = this.app.vp, vr = vp.el.getBoundingClientRect();
    while (this.marksEl.childElementCount > this.pts.length) this.marksEl.lastElementChild!.remove();
    while (this.marksEl.childElementCount < this.pts.length) this.marksEl.append(h("div", { class: "tut-mark" }, h("span")));
    this.pts.forEach((p, i) => {
      const el = this.marksEl.children[i] as HTMLElement;
      if (!p) { el.style.display = "none"; return; }
      const [x, y] = vp.worldToScreen(p);
      const inView = x >= 0 && y >= 0 && x <= vr.width && y <= vr.height;
      el.style.display = inView ? "" : "none";
      el.style.transform = `translate(${vr.left + x}px, ${vr.top + y}px)`;
      el.classList.toggle("behind", !!this.behind[i]);
      (el.firstChild as HTMLElement).textContent = this.pts.length > 1 ? String(i + 1) : "";
    });
  }

  private finish() {
    const a = this.app, lv = this.level!;
    this.finished = true; this.persist();
    this.ring.classList.remove("on"); this.pts = []; this.target = null; clear(this.marksEl);
    const i = TUTORIALS.findIndex((t) => t.id === lv.id), next = TUTORIALS[i + 1];
    clear(this.card);
    this.card.classList.remove("advanced", "min");
    this.card.append(
      h("div", { class: "tut-done-icon" }, icon("check", 28)),
      h("h3", { class: "tut-title" }, `You made ${lv.part}!`),
      h("p", { class: "tut-body" }, next
        ? `That's the ${lv.title} tutorial done, and the part is saved in Your parts. Try the next one — ${next.part} — or start something of your own.`
        : "That's the lot — you've used most of what DadCAD can do, and the part is saved in Your parts. Time to make something of your own."),
      h("div", { class: "tut-actions" },
        h("button", { class: "btn ghost", onclick: () => this.stop() }, "Close"),
        next ? h("button", { class: "btn ghost", onclick: () => { this.stop(); a.closeModal(); void this.start(next.id); } }, "Next tutorial") : null,
        h("button", { class: "btn primary", onclick: async () => { this.stop(); await a.newProject(); } }, "Start my own")));
    this.card.classList.add("on", "finished");
    this.spot = null;
    // centred over the view, above anything left open
    const st = document.querySelector(".stage")!.getBoundingClientRect();
    const cw = (this.card.offsetWidth || 360) * uiZoom(), ch = (this.card.offsetHeight || 200) * uiZoom();
    this.moveTo([Math.round(st.left + (st.width - cw) / 2), Math.round(Math.max(st.top + 12, st.top + (st.height - ch) * 0.3))]);
  }
}
