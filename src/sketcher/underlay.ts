// Photo underlay for tracing: a picture lying on the sketch plane under the geometry.
// Bring in a photo of a part (next to a ruler, or sitting on a sheet of paper), set its real size with two
// points — or straighten it with the paper it's lying on: the sheet is found by itself (corners to fine-tune with the
// magnifier), and its edges also give the lens's bulge, which is taken out along with the camera's angle.
import { toGray as grayOf, traceEdges } from "./trace";
import type { VPrim } from "../io/vector";
import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import type { EvalCtx, Units } from "../core/expr";
import { evaluate, fmtBare, trimNum } from "../core/expr";
import type { SketchFeature, Underlay, V2 } from "../core/types";
import { d2 } from "../core/vec";
import type { Viewport } from "../view/viewport";
import { h, icon, readyInput, touchUI } from "../ui/dom";
import { closeKeypad, openKeypad } from "../ui/keypad";
import { cornersFromSides, distort, edgePoints, findPaper, fitLens, toGray, undistort, type Gray, type Lens } from "./paper";

export interface UnderlayHost {
  vp: Viewport;
  sk: () => SketchFeature;
  local: (e: { clientX: number; clientY: number }) => V2 | null;
  units: () => Units;
  ctx: () => EvalCtx;
  asset: (id: string) => string | undefined;
  addAsset: (dataUrl: string) => string;
  commit: (label: string) => void;
  changed: () => void;
  toast: (msg: string, kind?: "info" | "warn" | "error") => void;
  /** shapes (sketch coordinates) put in the sketch as ordinary geometry: how many went in */
  addDrawing?: (prims: VPrim[], label: string) => number;
}
export interface UnderlayAction { label: string; icon: string; run: () => void; primary?: boolean; on?: boolean; disabled?: boolean; range?: { value: number; min: number; max: number; step: number; label: string; on: (v: number) => void } }

type Mode = "adjust" | "scale" | "corners";
/** paper / card sizes in mm (width × height, portrait) */
const PAPERS: { label: string; w: number; h: number; inch?: boolean }[] = [
  { label: "Letter", w: 215.9, h: 279.4, inch: true }, { label: "A4", w: 210, h: 297 }, { label: "Legal", w: 215.9, h: 355.6, inch: true },
  { label: "A5", w: 148, h: 210 }, { label: "A3", w: 297, h: 420 }, { label: "Card", w: 53.98, h: 85.6 },
];
const PAPER_KEY = "dadcad.paper";
const MAX_SIDE = 2400;       // stored photos are at most this many pixels on their long side
const LOUPE = 140, ZOOM = 4; // magnifier size (px) and magnification

const rot2 = (v: V2, a: number): V2 => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a)];
const sub2 = (a: V2, b: V2): V2 => [a[0] - b[0], a[1] - b[1]];
const add2 = (a: V2, b: V2): V2 => [a[0] + b[0], a[1] + b[1]];

export class UnderlayEditor {
  /** lives in the sketcher's group, so it's in sketch coordinates (mm, on the plane) */
  readonly group = new THREE.Group();
  private photoMesh: THREE.Mesh | null = null;
  private overlay = new THREE.Group();
  private imgs = new Map<string, { img: HTMLImageElement; tex: THREE.Texture } | "loading" | "error">();
  private shown = "";          // signature of what's on screen
  active = false;              // the Photo tool is open
  mode: Mode = "adjust";
  private marks: V2[] = [];
  private drag: { kind: "move" | "rotate" | "scale" | "mark"; start: V2; u0: Underlay; mark?: number; moved: boolean; pointerId: number; touch: boolean } | null = null;
  private loupe: HTMLCanvasElement | null = null;
  private pill: HTMLElement | null = null;
  private paper = (() => { try { const i = PAPERS.findIndex((p) => p.label === localStorage.getItem(PAPER_KEY)); return i >= 0 ? i : 0; } catch { return 0; } })(); // the paper size picked last time
  private found = false;       // the corners came from finding the paper (not taps)
  private grays = new Map<string, Gray>();
  busy = false;                // straightening in progress

  constructor(private host: UnderlayHost) {
    this.group.add(this.overlay);
    this.overlay.userData.noFit = true;
  }

  get u(): Underlay | undefined { return this.host.sk()?.underlay; }

  // -------------------------------------------------------------- tool lifecycle
  /** a picture to open with (dropped on the window or pasted) instead of asking for one */
  withFile: File | null = null;
  open() {
    this.active = true;
    this.mode = "adjust"; this.marks = [];
    const f = this.withFile; this.withFile = null;
    if (f) void this.addPhoto(f);
    else if (!this.u) this.pickFile();
    this.sync(true);
  }
  close() {
    this.active = false; this.mode = "adjust"; this.marks = []; this.drag = null;
    this.hideLoupe(); this.closePill();
    this.sync(true);
  }

  /** choose a photo (phones offer the camera or the gallery) */
  pickFile() {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = "image/*";
    inp.onchange = () => { const f = inp.files?.[0]; if (f) void this.addPhoto(f); };
    inp.click();
  }

  private async addPhoto(file: File) {
    let url: string, iw: number, ih: number;
    try { ({ url, w: iw, h: ih } = await loadPhoto(file)); }
    catch { this.host.toast("Couldn't read that picture — try a JPG or PNG", "error"); return; }
    const sk = this.host.sk(); if (!sk) return;
    const id = this.host.addAsset(url);
    const vp = this.host.vp, r = vp.el.getBoundingClientRect();
    const c = this.host.local({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }) ?? [0, 0];
    const visW = vp.pixelSize() * r.width, visH = vp.pixelSize() * r.height;
    const aspect = ih / iw;
    const w = Math.min(visW * 0.8, (visH * 0.75) / aspect);
    const old = sk.underlay;
    sk.underlay = { asset: id, cx: c[0], cy: c[1], w, aspect, rot: 0, opacity: old?.opacity ?? 0.6 };
    this.mode = "adjust"; this.marks = [];
    this.host.commit(old ? "Replace photo" : "Add photo");
    this.sync(true);
    this.host.changed();
    this.host.toast("Now set its size: “Scale with 2 points” for a ruler, or “Straighten” if it's lying on paper");
  }

  // -------------------------------------------------------------- image ↔ sketch maths
  private img(): HTMLImageElement | null { const e = this.u && this.imgs.get(this.u.asset); return e && typeof e === "object" ? e.img : null; }
  /** sketch point → pixel in the stored photo */
  private toImg(p: V2, u = this.u!): V2 | null {
    const im = this.img(); if (!im) return null;
    const iw = im.naturalWidth, ih = im.naturalHeight, s = u.w / iw;
    const l = rot2(sub2(p, [u.cx, u.cy]), (-u.rot * Math.PI) / 180);
    return [iw / 2 + l[0] / (s * (u.flip ? -1 : 1)), ih / 2 - l[1] / s];
  }
  /** pixel in the stored photo → sketch point */
  private fromImg(q: V2, u = this.u!): V2 | null {
    const im = this.img(); if (!im) return null;
    const iw = im.naturalWidth, ih = im.naturalHeight, s = u.w / iw;
    const l: V2 = [(q[0] - iw / 2) * s * (u.flip ? -1 : 1), -(q[1] - ih / 2) * s];
    return add2([u.cx, u.cy], rot2(l, (u.rot * Math.PI) / 180));
  }
  /** the photo in grey, at most 1600 px on its long side (for finding the paper and its edges) */
  private gray(): { g: Gray; s: number } | null {
    const u = this.u, im = this.img(); if (!u || !im) return null;
    const s = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight));
    let g = this.grays.get(u.asset);
    if (!g) {
      const w = Math.max(1, Math.round(im.naturalWidth * s)), h = Math.max(1, Math.round(im.naturalHeight * s));
      const c = document.createElement("canvas"); c.width = w; c.height = h;
      const cg = c.getContext("2d", { willReadFrequently: true })!;
      cg.drawImage(im, 0, 0, w, h);
      g = toGray(cg.getImageData(0, 0, w, h).data, w, h);
      this.grays.set(u.asset, g);
    }
    return { g, s };
  }
  /** look for the sheet the part is lying on, and put the corner marks on its corners */
  findCorners(quiet = false): boolean {
    const gr = this.gray(); if (!gr) return false;
    let q: V2[] | null = null;
    try { q = findPaper(gr.g); } catch { q = null; }
    const pts = q?.map((p) => this.fromImg([p[0] / gr.s, p[1] / gr.s])).filter(Boolean) as V2[] | undefined;
    if (!pts || pts.length !== 4 || !convex(orderQuad(pts))) {
      if (!quiet) this.host.toast("Couldn't find the paper's edges — tap its four corners instead", "info");
      return false;
    }
    this.marks = pts; this.found = true;
    this.sync(true);
    this.openCalPill();
    this.host.changed();
    return true;
  }
  private corners(u = this.u!): V2[] {
    const hw = u.w / 2, hh = (u.w * u.aspect) / 2, a = (u.rot * Math.PI) / 180;
    return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as V2[]).map((q) => add2([u.cx, u.cy], rot2(q, a)));
  }
  private inside(p: V2, u = this.u!): boolean {
    const l = rot2(sub2(p, [u.cx, u.cy]), (-u.rot * Math.PI) / 180);
    return Math.abs(l[0]) <= u.w / 2 && Math.abs(l[1]) <= (u.w * u.aspect) / 2;
  }
  /** handle positions: resize at the bottom-right corner, rotate on a stalk above the top edge */
  private handles(u = this.u!): { scale: V2; rotate: V2; stalk: V2 } {
    const a = (u.rot * Math.PI) / 180, px = this.host.vp.pixelSize();
    const hh = (u.w * u.aspect) / 2;
    return {
      scale: add2([u.cx, u.cy], rot2([u.w / 2, -hh], a)),
      stalk: add2([u.cx, u.cy], rot2([0, hh], a)),
      rotate: add2([u.cx, u.cy], rot2([0, hh + 34 * px], a)),
    };
  }

  // -------------------------------------------------------------- drawing
  /** rebuild what's shown when the underlay, the tool state or the camera changed */
  sync(force = false) {
    const u = this.u;
    const sig = JSON.stringify([u, this.active, this.mode, this.marks, this.active ? this.host.vp.pixelSize().toFixed(5) : 0]);
    if (!force && sig === this.shown) return;
    this.shown = sig;
    // the photo
    if (!u || (u.hidden && !this.active)) { if (this.photoMesh) { this.group.remove(this.photoMesh); this.photoMesh = null; } }
    else {
      const e = this.imgs.get(u.asset);
      if (!e) this.load(u.asset);
      else if (typeof e === "object") {
        if (!this.photoMesh) {
          this.photoMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
          this.photoMesh.renderOrder = 1; // under the sketch's fills (10) and lines (20+)
          this.group.add(this.photoMesh);
        }
        const m = this.photoMesh.material as THREE.MeshBasicMaterial;
        if (m.map !== e.tex) { m.map = e.tex; m.needsUpdate = true; }
        m.opacity = u.hidden ? 0.12 : u.opacity;
        this.photoMesh.scale.set(u.w * (u.flip ? -1 : 1), u.w * u.aspect, 1);
        this.photoMesh.position.set(u.cx, u.cy, 0);
        this.photoMesh.rotation.set(0, 0, (u.rot * Math.PI) / 180);
      }
    }
    // tool overlay: outline + handles, or calibration marks
    this.overlay.clear();
    if (this.active && u) {
      const accent = 0x2d8ee0;
      const c = this.corners(u);
      if (this.mode === "adjust") {
        const hd = this.handles(u);
        this.overlay.add(this.segs([...c.flatMap((p, i) => [p, c[(i + 1) % 4]]), hd.stalk, hd.rotate], accent, 1.5));
        this.overlay.add(this.dots([hd.scale, hd.rotate], 0xffffff, accent, 16));
      } else {
        const m = this.marks;
        const lines: V2[] = [];
        if (this.mode === "scale" && m.length === 2) lines.push(m[0], m[1]);
        if (this.mode === "corners" && m.length >= 2) { const o = orderQuad(m); for (let i = 0; i < o.length; i++) if (i < o.length - 1 || o.length === 4) lines.push(o[i], o[(i + 1) % o.length]); }
        if (lines.length) this.overlay.add(this.segs(lines, 0xf2b33d, 2.5));
        if (m.length) this.overlay.add(this.dots(m, 0xf2b33d, 0x1f2933, 14));
      }
    }
    this.host.vp.requestRender();
  }
  private segs(pts: V2[], color: number, width: number) {
    const pos: number[] = [];
    for (let i = 0; i + 1 < pts.length; i += 2) pos.push(pts[i][0], pts[i][1], 0, pts[i + 1][0], pts[i + 1][1], 0);
    const mat = new LineMaterial({ color, linewidth: width, depthTest: false, transparent: true, worldUnits: false });
    mat.resolution.set(this.host.vp.el.clientWidth, this.host.vp.el.clientHeight);
    const l = new LineSegments2(new LineSegmentsGeometry().setPositions(pos), mat);
    l.renderOrder = 40;
    return l;
  }
  private dots(pts: V2[], fill: number, ring: number, size: number) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts.flatMap((p) => [p[0], p[1], 0]), 3));
    const p = new THREE.Points(g, new THREE.PointsMaterial({ size, sizeAttenuation: false, map: ringTexture(fill, ring), transparent: true, depthTest: false, alphaTest: 0.1 }));
    p.renderOrder = 41;
    return p;
  }
  private load(id: string) {
    const url = this.host.asset(id);
    if (!url) { this.imgs.set(id, "error"); return; }
    this.imgs.set(id, "loading");
    const img = new Image();
    img.onload = () => {
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      tex.needsUpdate = true;
      this.imgs.set(id, { img, tex });
      this.sync(true);
    };
    img.onerror = () => this.imgs.set(id, "error");
    img.src = url;
  }
  /** a missing picture (e.g. a part copied without its photo) */
  get broken() { const u = this.u; return !!u && this.imgs.get(u.asset) === "error"; }

  // -------------------------------------------------------------- pointer input (only while the Photo tool is open)
  private tolMM(touch: boolean, px = 16) { return this.host.vp.pixelSize() * (touch ? px * 1.6 : px); }
  /** returns false when the press isn't for the photo (so the view can pan) */
  down(e: PointerEvent, raw: V2): boolean {
    const u = this.u; if (!u || this.busy) return false;
    const touch = e.pointerType !== "mouse";
    const base = { start: raw, u0: { ...u }, moved: false, pointerId: e.pointerId, touch };
    if (this.mode !== "adjust") {
      // grab an existing mark, or put down the next one (it follows the finger until you lift it)
      const tol = this.tolMM(touch, 18);
      const i = this.marks.findIndex((m) => d2(m, raw) < tol);
      if (i >= 0) { this.drag = { kind: "mark", mark: i, ...base }; this.showLoupe(e, this.marks[i]); return true; }
      const need = this.mode === "scale" ? 2 : 4;
      if (this.marks.length >= need) return false;
      this.marks.push(raw);
      this.drag = { kind: "mark", mark: this.marks.length - 1, ...base, moved: true };
      this.showLoupe(e, raw);
      this.sync(true);
      return true;
    }
    const hd = this.handles(u), tol = this.tolMM(touch);
    if (d2(raw, hd.rotate) < tol) { this.drag = { kind: "rotate", ...base }; return true; }
    if (d2(raw, hd.scale) < tol) { this.drag = { kind: "scale", ...base }; return true; }
    if (this.inside(raw)) { this.drag = { kind: "move", ...base }; return true; }
    return false;
  }
  move(e: PointerEvent, raw: V2) {
    const d = this.drag, u = this.u; if (!d || !u || e.pointerId !== d.pointerId) return;
    if (!d.moved && d2(raw, d.start) < this.tolMM(d.touch, 3)) return;
    d.moved = true;
    const c: V2 = [d.u0.cx, d.u0.cy];
    if (d.kind === "mark") {
      this.marks[d.mark!] = raw; // the magnifier above the finger shows exactly where it is
      this.showLoupe(e, raw);
    } else if (d.kind === "move") {
      u.cx = d.u0.cx + raw[0] - d.start[0]; u.cy = d.u0.cy + raw[1] - d.start[1];
    } else if (d.kind === "rotate") {
      const a0 = Math.atan2(d.start[1] - c[1], d.start[0] - c[0]), a1 = Math.atan2(raw[1] - c[1], raw[0] - c[0]);
      let r = d.u0.rot + ((a1 - a0) * 180) / Math.PI;
      const near = Math.round(r / 90) * 90;
      if (Math.abs(r - near) < 2) r = near; // click into square
      u.rot = ((r % 360) + 540) % 360 - 180;
    } else if (d.kind === "scale") {
      const f = d2(raw, c) / Math.max(1e-9, d2(d.start, c));
      u.w = Math.max(1, d.u0.w * f);
    }
    this.sync();
  }
  up(e: PointerEvent) {
    const d = this.drag; if (!d || e.pointerId !== d.pointerId) return;
    this.drag = null;
    this.hideLoupe();
    if (d.kind === "mark") {
      this.sync(true);
      const need = this.mode === "scale" ? 2 : 4;
      if (this.marks.length === need && !this.pill) this.openCalPill();
      this.host.changed();
      return;
    }
    if (d.moved) this.host.commit(d.kind === "move" ? "Move photo" : d.kind === "rotate" ? "Rotate photo" : "Resize photo");
    this.sync(true);
  }
  cancelGesture() { if (this.drag?.kind === "mark" && !this.drag.moved) this.marks.pop(); this.drag = null; this.hideLoupe(); this.sync(true); }
  /** Esc: leave calibration, or the tool */
  escape(): boolean {
    if (this.mode !== "adjust") { this.startMode("adjust"); return true; }
    return false;
  }

  // -------------------------------------------------------------- magnifier
  private showLoupe(e: PointerEvent, at: V2) {
    const im = this.img(), u = this.u; if (!im || !u) return;
    if (!this.loupe) {
      this.loupe = h("canvas", { class: "photo-loupe", width: String(LOUPE * 2), height: String(LOUPE * 2) }) as HTMLCanvasElement;
      this.host.vp.el.append(this.loupe);
    }
    const r = this.host.vp.el.getBoundingClientRect();
    const touch = e.pointerType !== "mouse";
    // above the finger (or up and to the right of the mouse), kept inside the view
    let x = e.clientX - r.left + (touch ? 0 : 90), y = e.clientY - r.top - (touch ? 110 : 90);
    if (y - LOUPE / 2 < 4) y = e.clientY - r.top + (touch ? 110 : 90);
    x = Math.max(LOUPE / 2 + 4, Math.min(r.width - LOUPE / 2 - 4, x));
    this.loupe.style.transform = `translate(${(x - LOUPE / 2).toFixed(0)}px, ${(y - LOUPE / 2).toFixed(0)}px)`;
    const g = this.loupe.getContext("2d")!;
    const S = 2; // drawn at 2× for sharp edges on high-density screens
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, LOUPE * S, LOUPE * S);
    g.save();
    g.beginPath(); g.arc(LOUPE, LOUPE, LOUPE - 2, 0, Math.PI * 2); g.clip();
    g.fillStyle = "#808080"; g.fillRect(0, 0, LOUPE * S, LOUPE * S);
    const k = (ZOOM / this.host.vp.pixelSize()) * S; // canvas px per mm
    const s = u.w / im.naturalWidth;
    g.translate(LOUPE, LOUPE); g.scale(k, -k); g.translate(-at[0], -at[1]);
    g.translate(u.cx, u.cy); g.rotate((u.rot * Math.PI) / 180); g.scale(s * (u.flip ? -1 : 1), -s);
    g.imageSmoothingQuality = "high";
    g.drawImage(im, -im.naturalWidth / 2, -im.naturalHeight / 2);
    g.restore();
    // crosshair with a gap in the middle so the exact spot stays visible
    g.strokeStyle = "#f2b33d"; g.lineWidth = 2 * S / 2;
    const c = LOUPE, gap = 7 * S, len = 26 * S;
    g.beginPath();
    g.moveTo(c - len, c); g.lineTo(c - gap, c); g.moveTo(c + gap, c); g.lineTo(c + len, c);
    g.moveTo(c, c - len); g.lineTo(c, c - gap); g.moveTo(c, c + gap); g.lineTo(c, c + len);
    g.stroke();
    g.beginPath(); g.arc(c, c, LOUPE - 2, 0, Math.PI * 2); g.lineWidth = 3 * S / 2; g.strokeStyle = "#fff"; g.stroke();
  }
  private hideLoupe() { this.loupe?.remove(); this.loupe = null; }

  // -------------------------------------------------------------- calibration
  startMode(m: Mode) {
    this.mode = m; this.marks = []; this.found = false; this.closePill(); this.hideLoupe();
    this.sync(true); this.host.changed();
    // straightening: look for the paper first (the corners can still be dragged, or tapped if it isn't found)
    if (m === "corners") setTimeout(() => { if (this.mode === "corners" && !this.marks.length) this.findCorners(true); }, 30);
  }
  private openCalPill() {
    this.closePill();
    const units = this.host.units();
    const wrap = h("div", { class: "dim-pill docked photo-pill" });
    const inputs: Record<string, HTMLInputElement> = {};
    const field = (key: string, label: string, value: string) => {
      const touch = touchUI();
      const inp = h("input", { class: "dim-input", value, inputmode: touch ? "none" : "decimal", readonly: touch, autocomplete: "off", spellcheck: "false", "aria-label": label, enterkeyhint: "done" }) as HTMLInputElement;
      inp.addEventListener("click", () => {
        // the keypad, for every box in the tag at once
        const keys = Object.keys(inputs), labels = keys.map((k) => (k === "len" ? "Real length" : k === "w" ? "Width" : "Height"));
        openKeypad({
          fields: keys.map((k, j) => ({ label: labels[j], value: inputs[k].value })), index: keys.indexOf(key), kind: "len", units,
          vars: Object.keys(this.host.ctx().params ?? {}), anchor: wrap.getBoundingClientRect(),
          valid: (s) => { try { return evaluate(s, { ...this.host.ctx(), units }) > 0; } catch { return false; } },
          onLive: (j, s) => { inputs[keys[j]].value = s; inputs[keys[j]].classList.remove("ready"); },
          onDone: (vals) => { if (this.pill !== wrap) return; vals.forEach((v, j) => { inputs[keys[j]].value = v; }); ok(); },
        });
      });
      inp.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") { e.preventDefault(); ok(); } if (e.key === "Escape") { e.preventDefault(); this.startMode("adjust"); } });
      inp.addEventListener("focus", () => inp.select());
      inputs[key] = inp;
      return h("label", { class: "dim-field" }, h("span", null, label), inp);
    };
    let level = this.mode === "scale";
    const ok = () => {
      try {
        if (this.mode === "scale") {
          const D = evaluate(inputs.len.value, { ...this.host.ctx(), units });
          if (!(D > 0)) throw new Error("Enter a length");
          this.applyScale(D, level);
        } else {
          const W = evaluate(inputs.w.value, { ...this.host.ctx(), units }), H = evaluate(inputs.h.value, { ...this.host.ctx(), units });
          if (!(W > 0 && H > 0)) throw new Error("Enter the width and height");
          void this.applyCorners(W, H);
        }
      } catch (e: any) { this.host.toast(e.message || "Check the numbers", "warn"); }
    };
    if (this.mode === "scale") {
      const cur = d2(this.marks[0], this.marks[1]);
      wrap.append(field("len", "Real length", fmtBare(cur, units)));
      const lv = h("button", { class: "chip" + (level ? " on" : ""), onclick: (e: Event) => { e.stopPropagation(); level = !level; lv.classList.toggle("on", level); } }, "Straighten too");
      lv.title = "Also turn the photo so this line is level (or plumb)";
      wrap.append(h("div", { class: "dim-toggles" }, lv));
    } else {
      const p = PAPERS[this.paper] ?? PAPERS[0];
      const fv = (mm: number) => (units === "in" ? trimNum(mm / 25.4, 3) : trimNum(mm, 2));
      wrap.append(field("w", "Width", fv(p.w)), field("h", "Height", fv(p.h)));
      // the paper's size from a list (remembered), or typed
      const sel = h("select", { class: "dim-select", "aria-label": "Paper size", onchange: (e: Event) => {
        const i = +(e.target as HTMLSelectElement).value; if (!(i >= 0)) return;
        const q = PAPERS[i]; this.paper = i; inputs.w.value = fv(q.w); inputs.h.value = fv(q.h);
        try { localStorage.setItem(PAPER_KEY, q.label); } catch { /* */ }
      } }, ...PAPERS.map((q, i) => h("option", { value: String(i), selected: i === this.paper }, q.label))) as HTMLSelectElement;
      sel.addEventListener("pointerdown", (e) => e.stopPropagation());
      wrap.append(h("div", { class: "dim-toggles" }, sel));
    }
    wrap.append(h("button", { class: "dim-ok", "aria-label": "Apply", onclick: (e: Event) => { e.stopPropagation(); ok(); } }, icon("check", 18)));
    wrap.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.host.vp.el.append(wrap);
    this.pill = wrap;
    const first = Object.values(inputs)[0];
    readyInput(first); // highlighted (not focused) on a touch screen, so no keyboard pops up unasked
  }
  private closePill() { if (this.pill) closeKeypad(false); this.pill?.remove(); this.pill = null; }

  /** two points → real length (and optionally square the photo up to that line) */
  private applyScale(D: number, level: boolean) {
    const u = this.u; if (!u) return;
    const [A, B] = this.marks;
    const cur = d2(A, B);
    if (cur < 1e-9) { this.host.toast("Put the two points apart", "warn"); return; }
    const f = D / cur;
    let c = add2(A, [(u.cx - A[0]) * f, (u.cy - A[1]) * f]);
    let rot = u.rot;
    if (level) {
      const phi = Math.atan2(B[1] - A[1], B[0] - A[0]);
      const delta = Math.round(phi / (Math.PI / 2)) * (Math.PI / 2) - phi;
      c = add2(A, rot2(sub2(c, A), delta));
      rot = ((rot + (delta * 180) / Math.PI) % 360 + 540) % 360 - 180;
    }
    Object.assign(u, { cx: c[0], cy: c[1], w: u.w * f, rot, calibrated: "scale" as const });
    this.host.commit("Scale photo");
    this.startMode("adjust");
    this.host.toast(`Scaled — that line is now ${fmtBare(D, this.host.units())} ${this.host.units()}`);
  }

  /** four corners of a known rectangle → straighten the camera angle and set the size in one go */
  private async applyCorners(W: number, H: number) {
    const u = this.u, im = this.img(); if (!u || !im || this.busy) return;
    const q = orderQuad(this.marks);                      // BL, BR, TR, TL in sketch coordinates
    if (q.length !== 4 || !convex(q)) { this.host.toast("Tap the four corners of the paper, going around it", "warn"); return; }
    const horiz = (d2(q[0], q[1]) + d2(q[3], q[2])) / 2, vert = (d2(q[1], q[2]) + d2(q[0], q[3])) / 2;
    if ((horiz > vert) !== (W > H)) [W, H] = [H, W];   // longer sides of the paper go with the longer sides you tapped
    let imgPts = q.map((p) => this.toImg(p, u)!) as V2[];
    this.busy = true; this.closePill();
    this.host.toast("Straightening the photo…");
    await new Promise((r) => setTimeout(r, 30)); // let the toast paint
    try {
      // the sheet's edges, found exactly: how much they bow gives the lens bulge to take out, and where they meet
      // gives the corners (each kept only if it's close to the mark — a part lying over an edge can fool it)
      let lens: Lens | undefined;
      const gr = this.gray();
      if (gr) {
        try {
          const qg = imgPts.map((p) => [p[0] * gr.s, p[1] * gr.s] as V2);
          const sides = edgePoints(gr.g, qg);
          const L = fitLens(sides, gr.g.w, gr.g.h);
          const exact = cornersFromSides(sides, L, qg);
          const tol = Math.hypot(gr.g.w, gr.g.h) * 0.02;
          const corners = qg.map((p, i) => (Math.hypot(...(sub2(distort(exact[i], L), p) as [number, number])) < tol ? exact[i] : undistort(p, L)));
          imgPts = corners.map((p) => [p[0] / gr.s, p[1] / gr.s] as V2);
          if (L.k) lens = { k: L.k, c: [L.c[0] / gr.s, L.c[1] / gr.s], R: L.R / gr.s };
        } catch { /* straighten without */ }
      }
      const res = rectify(im, imgPts, W, H, lens);
      const id = this.host.addAsset(res.url);
      // put the paper where you tapped it, turned the way its edges run
      const th = (Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]) + Math.atan2(q[2][1] - q[3][1], q[2][0] - q[3][0])) / 2;
      const Q: V2 = [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];
      const cp: V2 = [(res.minX + res.maxX) / 2 - W / 2, (res.minY + res.maxY) / 2 - H / 2];
      const c = add2(Q, rot2(cp, th));
      const sk = this.host.sk();
      sk.underlay = { asset: id, cx: c[0], cy: c[1], w: res.width / res.ppm, aspect: res.height / res.width, rot: (th * 180) / Math.PI, opacity: u.opacity, calibrated: "perspective" };
      this.host.commit("Straighten photo");
      this.busy = false;
      this.startMode("adjust");
      this.host.toast(`Straightened to a ${fmtBare(W, this.host.units())} × ${fmtBare(H, this.host.units())} ${this.host.units()} sheet${lens ? ", lens bulge taken out" : ""} — trace away`);
      // frame the paper (at its real size now) with a little room round it
      const box = new THREE.Box3();
      this.group.updateMatrixWorld(true);
      const g = this.group.matrixWorld;
      for (const k of [[-0.65, -0.65], [0.65, -0.65], [0.65, 0.65], [-0.65, 0.65]] as V2[]) {
        const p = add2(Q, rot2([k[0] * W, k[1] * H], th));
        box.expandByPoint(new THREE.Vector3(p[0], p[1], 0).applyMatrix4(g));
      }
      this.host.vp.fit(true, box);
    } catch (e: any) {
      this.host.toast(e?.message || "Couldn't straighten that — check the corners", "error");
      this.busy = false;
      this.openCalPill(); // keep the corners so they can be nudged and tried again
      this.host.changed();
    } finally { this.busy = false; }
  }

  // -------------------------------------------------------------- simple adjustments
  setOpacity(v: number) { const u = this.u; if (!u) return; u.opacity = Math.max(0.1, Math.min(1, v)); this.sync(true); }
  commitOpacity() { this.host.commit("Photo opacity"); }
  rotate90() { const u = this.u; if (!u) return; u.rot = ((u.rot + 90 + 540) % 360) - 180; this.host.commit("Rotate photo"); this.sync(true); }
  flip() { const u = this.u; if (!u) return; u.flip = !u.flip; this.host.commit("Flip photo"); this.sync(true); }
  toggleHidden() { const u = this.u; if (!u) return; u.hidden = !u.hidden; this.host.commit(u.hidden ? "Hide photo" : "Show photo"); this.sync(true); this.host.changed(); }
  remove() { const sk = this.host.sk(); if (!sk?.underlay) return; delete sk.underlay; this.host.commit("Remove photo"); this.startMode("adjust"); this.sync(true); }

  /** the hint and buttons shown in the sketch's context row while the Photo tool is open */
  /**
   * Trace the photo's high-contrast outlines into the sketch (see trace.ts): lines and curves, every point a sketch
   * point — set the photo's size first and they come in at true size.
   */
  traceOutline() {
    const u = this.u; if (!u) return;
    const e = this.imgs.get(u.asset);
    if (!e || typeof e !== "object") { this.host.toast("The photo is still loading — try again in a moment", "info"); return; }
    const img = e.img, iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    const k = Math.min(1, 900 / Math.max(iw, ih)), w = Math.max(2, Math.round(iw * k)), hgt = Math.max(2, Math.round(ih * k));
    const cv = document.createElement("canvas"); cv.width = w; cv.height = hgt;
    const cx = cv.getContext("2d", { willReadFrequently: true }); if (!cx) return;
    cx.drawImage(img, 0, 0, w, hgt);
    const { prims, loops } = traceEdges(grayOf(cx.getImageData(0, 0, w, hgt).data, w, hgt), w, hgt);
    if (!prims.length) { this.host.toast("No clear outline found — a dark part on light paper (or the other way round) traces best", "warn"); return; }
    // pixels → the photo's place on the sketch plane
    const c = Math.cos((u.rot * Math.PI) / 180), sn = Math.sin((u.rot * Math.PI) / 180);
    const map = (q: V2): V2 => {
      const lx = (q[0] / w - 0.5) * u.w * (u.flip ? -1 : 1), ly = (0.5 - q[1] / hgt) * u.w * u.aspect;
      return [u.cx + lx * c - ly * sn, u.cy + lx * sn + ly * c];
    };
    const placed: VPrim[] = prims.map((p) => p.k === "line" ? { k: "line", a: map(p.a), b: map(p.b) } : p.k === "bez" ? { ...p, b: p.b.map((b) => b.map(map) as typeof b) } : p);
    const n = this.host.addDrawing?.(placed, "Trace edges") ?? 0;
    this.host.toast(`Traced ${loops} outline${loops === 1 ? "" : "s"} into ${n} lines and curves${u.calibrated ? "" : " — set the photo's size to make them true size"}`);
  }
  context(): { hint: string; actions: UnderlayAction[] } {
    const u = this.u;
    const cancel: UnderlayAction = { label: "Cancel", icon: "close", run: () => this.startMode("adjust") };
    if (!u) return { hint: "Pick a photo of the part — on a phone you can take one now", actions: [{ label: "Choose photo", icon: "photo", primary: true, run: () => this.pickFile() }] };
    if (this.broken) return { hint: "This sketch's photo is missing", actions: [{ label: "Choose photo", icon: "photo", primary: true, run: () => this.pickFile() }, { label: "Remove", icon: "trash", run: () => this.remove() }] };
    if (this.busy) return { hint: "Straightening the photo…", actions: [] };
    if (this.mode === "scale") {
      const n = this.marks.length;
      return { hint: n === 0 ? "Tap one end of something you know the length of (a ruler works best)" : n === 1 ? "Now tap the other end — press and slide to fine-tune with the magnifier" : "Enter the real length, then ✓ — drag a point to adjust it", actions: [cancel] };
    }
    if (this.mode === "corners") {
      const n = this.marks.length;
      const find: UnderlayAction = { label: "Find the paper", icon: "magic", run: () => { this.marks = []; this.closePill(); this.findCorners(); } };
      return { hint: n < 4 ? `Tap the 4 corners of the paper or card the part sits on (${n}/4) — press and slide to fine-tune` : this.found ? "Found the paper — drag a corner to fine-tune (the magnifier helps), pick its size, then ✓" : "Check the paper size, then ✓ — drag a corner to adjust it", actions: n < 4 ? [find, cancel] : [cancel] };
    }
    return {
      hint: u.calibrated ? "Drag to move · round handle turns · corner handle resizes" : "Set the photo's real size to trace accurately",
      actions: [
        { label: "Scale with 2 points", icon: "dimension", primary: !u.calibrated, run: () => this.startMode("scale") },
        { label: "Straighten (paper)", icon: "rect", run: () => this.startMode("corners") },
        { label: "Opacity", icon: "eye", run: () => {}, range: { value: u.opacity, min: 0.1, max: 1, step: 0.05, label: "Photo opacity", on: (v) => this.setOpacity(v) } },
        { label: "Trace edges", icon: "magic", run: () => this.traceOutline() },
        { label: "Turn 90°", icon: "rollback", run: () => this.rotate90() },
        { label: "Flip", icon: "flip", on: !!u.flip, run: () => this.flip() },
        { label: u.hidden ? "Show" : "Hide", icon: u.hidden ? "eye" : "eyeOff", on: !!u.hidden, run: () => this.toggleHidden() },
        { label: "Replace", icon: "photo", run: () => this.pickFile() },
        { label: "Remove", icon: "trash", run: () => this.remove() },
      ],
    };
  }
}

// ---------------------------------------------------------------- helpers
/** read a picture file: upright (phone EXIF rotation applied), at most MAX_SIDE px, as a JPEG data URL */
export async function loadPhoto(file: File): Promise<{ url: string; w: number; h: number }> {
  let src: CanvasImageSource, w: number, h: number;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    src = bmp; w = bmp.width; h = bmp.height;
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
      src = img; w = img.naturalWidth; h = img.naturalHeight;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  if (!(w > 0 && h > 0)) throw new Error("empty image");
  const s = Math.min(1, MAX_SIDE / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * s)), ch = Math.max(1, Math.round(h * s));
  const c = document.createElement("canvas"); c.width = cw; c.height = ch;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, cw, ch); // transparent PNGs get a white background
  g.imageSmoothingQuality = "high";
  g.drawImage(src, 0, 0, cw, ch);
  (src as ImageBitmap).close?.();
  return { url: c.toDataURL("image/jpeg", 0.88), w: cw, h: ch };
}

/** order up to four points around their centre, starting bottom-left, anticlockwise (y up) */
export function orderQuad(pts: V2[]): V2[] {
  if (pts.length < 3) return [...pts];
  const c: V2 = [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
  const o = [...pts].sort((a, b) => Math.atan2(a[1] - c[1], a[0] - c[0]) - Math.atan2(b[1] - c[1], b[0] - c[0]));
  let k = 0; o.forEach((p, i) => { if (p[0] + p[1] < o[k][0] + o[k][1]) k = i; });
  return [...o.slice(k), ...o.slice(0, k)];
}
export function convex(q: V2[]): boolean {
  let sign = 0;
  for (let i = 0; i < q.length; i++) {
    const a = q[i], b = q[(i + 1) % q.length], c = q[(i + 2) % q.length];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-12) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}

/** 3×3 homography (row-major, h33 = 1) taking src[i] → dst[i] */
export function homography(src: V2[], dst: V2[]): number[] {
  const A: number[][] = [], b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // Gaussian elimination with partial pivoting
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) throw new Error("Those corners don't make a rectangle — try again");
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (!f) continue;
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return [...b.map((v, i) => v / A[i][i]), 1];
}
const applyH = (H: number[], x: number, y: number): [number, number, number] => {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w, w];
};

/**
 * Straighten a photo: `quad` (BL, BR, TR, TL, in photo pixels) is a W×H mm rectangle seen at an angle.
 * Returns the whole photo re-projected flat (paper frame, mm, y up), clamped to a sensible area round the paper.
 */
export function rectify(im: HTMLImageElement, quad: V2[], W: number, H: number, lens?: Lens): { url: string; width: number; height: number; ppm: number; minX: number; maxX: number; minY: number; maxY: number } {
  // work from a copy no bigger than 3000 px
  const iw = im.naturalWidth, ih = im.naturalHeight;
  const ss = Math.min(1, 3000 / Math.max(iw, ih));
  const sw = Math.round(iw * ss), sh = Math.round(ih * ss);
  const sc = document.createElement("canvas"); sc.width = sw; sc.height = sh;
  const sg = sc.getContext("2d", { willReadFrequently: true })!;
  sg.drawImage(im, 0, 0, sw, sh);
  const src = sg.getImageData(0, 0, sw, sh).data;
  const q = quad.map((p) => [p[0] * ss, p[1] * ss] as V2);
  // corners are in lens-corrected pixels; the photo's own pixels are found by bending back (in the working copy's scale)
  const L: Lens | null = lens && lens.k ? { k: lens.k, c: [lens.c[0] * ss, lens.c[1] * ss], R: lens.R * ss } : null;
  const paper: V2[] = [[0, 0], [W, 0], [W, H], [0, H]];
  const Hm = homography(paper, q);           // paper mm → photo px
  const Hi = homography(q, paper);           // photo px → paper mm
  // how much of the photo to keep: all of it, but no further than 1.5 sheets beyond the paper on any side
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const c0 of [[0, 0], [sw, 0], [sw, sh], [0, sh]] as V2[]) {
    const [x, y] = L ? undistort(c0, L) : c0;
    const [u, v, w] = applyH(Hi, x, y);
    if (w <= 0 || !isFinite(u) || !isFinite(v)) continue;
    minX = Math.min(minX, u); maxX = Math.max(maxX, u); minY = Math.min(minY, v); maxY = Math.max(maxY, v);
  }
  minX = Math.max(isFinite(minX) ? minX : -W, -1.5 * W); maxX = Math.min(isFinite(maxX) ? maxX : 2 * W, 2.5 * W);
  minY = Math.max(isFinite(minY) ? minY : -H, -1.5 * H); maxY = Math.min(isFinite(maxY) ? maxY : 2 * H, 2.5 * H);
  // keep the paper's own pixel density, within the size cap
  const area = Math.abs(polyArea(q));
  let ppm = Math.sqrt(area / (W * H));
  const longMM = Math.max(maxX - minX, maxY - minY);
  ppm = Math.min(ppm, MAX_SIDE / longMM);
  const ow = Math.max(1, Math.round((maxX - minX) * ppm)), oh = Math.max(1, Math.round((maxY - minY) * ppm));
  const oc = document.createElement("canvas"); oc.width = ow; oc.height = oh;
  const og = oc.getContext("2d")!;
  const out = og.createImageData(ow, oh), o = out.data;
  for (let v = 0; v < oh; v++) {
    const my = maxY - (v + 0.5) / ppm;
    for (let uu = 0; uu < ow; uu++) {
      const mx = minX + (uu + 0.5) / ppm;
      const w = Hm[6] * mx + Hm[7] * my + Hm[8];
      let x = (Hm[0] * mx + Hm[1] * my + Hm[2]) / w, y = (Hm[3] * mx + Hm[4] * my + Hm[5]) / w;
      if (L) [x, y] = distort([x, y], L);
      x -= 0.5; y -= 0.5;
      const k = (v * ow + uu) * 4;
      if (w <= 0 || x < 0 || y < 0 || x >= sw - 1 || y >= sh - 1) { o[k] = o[k + 1] = o[k + 2] = 200; o[k + 3] = 255; continue; }
      const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = src[i00 + ch] + (src[i10 + ch] - src[i00 + ch]) * fx, bot = src[i01 + ch] + (src[i11 + ch] - src[i01 + ch]) * fx;
        o[k + ch] = top + (bot - top) * fy;
      }
      o[k + 3] = 255;
    }
  }
  og.putImageData(out, 0, 0);
  return { url: oc.toDataURL("image/jpeg", 0.88), width: ow, height: oh, ppm, minX, maxX, minY, maxY };
}
function polyArea(p: V2[]) { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return a / 2; }

const ringTex = new Map<string, THREE.Texture>();
function ringTexture(fill: number, ring: number) {
  const key = `${fill}-${ring}`;
  const hit = ringTex.get(key); if (hit) return hit;
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d")!;
  g.fillStyle = "#" + ring.toString(16).padStart(6, "0"); g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#" + fill.toString(16).padStart(6, "0"); g.beginPath(); g.arc(32, 32, 20, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  ringTex.set(key, t);
  return t;
}
