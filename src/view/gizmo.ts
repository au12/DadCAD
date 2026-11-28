// The position control: for anything the open tool places or moves (a shape, text, a gear, a hole, a Move), a dot
// at its middle with a close cluster of X / Y / Z arrows — each big enough for a thumb — and its values beside
// them, to tap and type. Drag an arrow to slide along it, drag the dot to slide freely across the plane it sits on.
// With the arrows out, the dot is also the rotate button: tap it and the arrows give way to one curved arrow lying
// in the plane the thing turns in (drag along it and it follows your finger); the dot becomes a red ✕ that goes
// back to the arrows. In Move the arrows are always out. In any other tool they wait behind a small dot (it grows
// to show a move icon under the pointer) so the tool's own arrows have the room: tap it to bring them out — the
// tool's arrows step aside — and finish with Confirm (keep the move) or Cancel (put it back), from the keyboard
// or the top bar; the arrows then go away again.
import { placePill } from "./pills";
import { touchR } from "./controls";
import * as THREE from "three";
import type { GizmoGeom } from "../kernel/handles";
import type { Vec3 } from "../core/types";
import { wrapDeg } from "../core/expr";
import type { Viewport } from "./viewport";
import { capture } from "../ui/dom";

const SVGNS = "http://www.w3.org/2000/svg";
/** screen pixels: where an arrow starts (from the dot), how long it is, the turning ring's radius */
const RING = 66, DOT = 17;
/** (with a finger, a little more room between the dot and its arrows, so each is a target of its own) */
let START = 24, LEN = 40;
const sizeForPointer = () => { const coarse = matchMedia("(pointer: coarse)").matches; START = coarse ? 34 : 24; LEN = coarse ? 42 : 40; };
/** how much of an arrow must show (its length on screen over its full length) to be drawn at all, and fully */
const SEEN_MIN = 0.2, SEEN_FULL = 0.72;
type Frame = { n: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; R: number; facing: number };
const COLORS: Record<string, string> = { X: "#e5554c", Y: "#45a85a", Z: "#2d8ee0" };
const v3 = (p: Vec3) => new THREE.Vector3(p[0], p[1], p[2]);

export interface GizmoEvents {
  /** new values while dragging (keys of the fields that changed; lengths in mm, angles in degrees) */
  change: (vals: Record<string, number>) => void;
  /** the drag finished */
  end: (moved: boolean) => void;
  format: (key: string, value: number, angle: boolean) => string;
  step: (angle: boolean, mmPerPx: number, fine: boolean) => number;
  /** a value tag was tapped */
  edit: (key: string, angle: boolean, at: DOMRect) => void;
  /** Move: turn about a different axis */
  setAxis?: (key: string, value: string) => void;
  /** a tool's move arrows came out (true) or were put away */
  open?: (on: boolean) => void;
  /**
   * While dragging an arrow or the dot: line the values up with other bodies (the app knows what's moving). Given
   * each axis's direction, start value and where it's been dragged to; back come the lined-up values, the dashed
   * guides to draw (world points), and what it lined up with in words.
   */
  align?: (q: { drag: number; center: Vec3; axes: { key: string; dir: Vec3; v0: number; raw: number }[]; mpp: number; touch: boolean }) =>
    { vals: Record<string, number>; guides: [Vec3, Vec3][]; tag: string } | null;
  /** the line-up guide's words, shown by the dot (null: none) */
  alignTag?: (text: string | null, at: Vec3 | null) => void;
}

interface Drag {
  kind: "axis" | "free" | "turn";
  id: number;
  i: number;            // which axis
  base: GizmoGeom;      // the control as it was when the drag started
  sx: number; sy: number;
  moved: boolean;
  vals: Record<string, number>;
  startHit?: THREE.Vector3;  // free: where the ray met the plane at the start
  a0: number; last: number; turned: number; // turning: angles (degrees: in the turning plane, or on screen when edge-on)
  v0: number;           // turning: the value the turn counts from (the start value, or 0 once it's gone a full turn)
  frame?: Frame;        // turning: the plane, as it lay when the drag started
  edge?: boolean;       // turning, seen edge-on: drag along the line the ring makes on screen instead
  tdir?: [number, number]; // …which way along it is a positive turn
}

export class GizmoLayer {
  private svg: SVGSVGElement;
  private icon!: SVGGElement;
  private g: GizmoGeom | null = null;
  private drag: Drag | null = null;
  private turning = false;
  private editing: { key: string; text: string } | null = null;
  /** a tool other than Move: are the move arrows out? (and the values they started from, to put back on Cancel) */
  private open = false;
  private openVals: Record<string, number> | null = null;
  /** the turning ring is drawn flat on screen (seen nearly edge-on) — with a little hysteresis so it doesn't flicker */
  private ringFlat = false;
  private ringMid = 0;
  /** where round its circle the waiting arrow sits (degrees in the part-fixed frame), and when it was last placed */
  private rest: { axis: string; angle: number; t: number; gliding: boolean } | null = null;
  /** lined up with another body while dragging: the dashed guides (world points) */
  private guides: [Vec3, Vec3][] = [];
  private guidePath!: SVGPathElement;
  private dragSeq = 0;
  private els: {
    dot: SVGGElement; arrows: SVGGElement[]; ring: SVGGElement; ringPath: SVGPathElement; ringHit: SVGPathElement; ringLine: SVGPathElement; ringBack: SVGPathElement;
    ringGhost: SVGPathElement; spindle: SVGGElement; spindleNeg: SVGPathElement; spindlePos: SVGPathElement; spindleEnd: SVGCircleElement; spindleOn: SVGGElement;
    pills: HTMLButtonElement[]; turnPill: HTMLButtonElement; turnBtn: HTMLButtonElement; axisBtns: HTMLElement;
  };

  constructor(private vp: Viewport, public ev: GizmoEvents) {
    const svg = this.svg = document.createElementNS(SVGNS, "svg") as SVGSVGElement;
    svg.setAttribute("class", "vp-gizmo");
    const mk = <T extends Element>(tag: string, cls: string, parent: Element = svg) => { const e = document.createElementNS(SVGNS, tag) as unknown as T; e.setAttribute("class", cls); parent.append(e as unknown as Node); return e; };
    // lined up with another body: dashed guides from the moving point to the one it's level with (beneath all)
    this.guidePath = mk<SVGPathElement>("path", "gz-align");
    // turning: the axis it turns about, through the middle (beneath everything else)
    const spindle = mk<SVGGElement>("g", "gz-spindle");
    const spindleNeg = mk<SVGPathElement>("path", "gz-spindle-neg", spindle);
    const spindlePos = mk<SVGPathElement>("path", "gz-spindle-pos", spindle);
    const spindleEnd = mk<SVGCircleElement>("circle", "gz-spindle-end", spindle);
    spindleEnd.setAttribute("r", "4.5");
    // (seen end-on, the axis is a dashed ring round the dot, in its colour)
    const spindleOn = mk<SVGGElement>("g", "gz-spindle-on", spindle);
    mk<SVGCircleElement>("circle", "gz-spindle-ring", spindleOn).setAttribute("r", String(DOT + 7));
    const ring = mk<SVGGElement>("g", "gz-ring");
    const ringGhost = mk<SVGPathElement>("path", "gz-ring-ghost", ring);
    const ringHit = mk<SVGPathElement>("path", "gz-ring-hit", ring);
    const ringBack = mk<SVGPathElement>("path", "gz-ring-back", ring);
    const ringLine = mk<SVGPathElement>("path", "gz-ring-line", ring);
    const ringPath = mk<SVGPathElement>("path", "gz-ring-arrow", ring);
    const arrows = ["X", "Y", "Z"].map((l) => {
      const a = mk<SVGGElement>("g", "gz-arrow");
      a.dataset.axis = l;
      mk<SVGCircleElement>("circle", "gz-hit", a).setAttribute("r", "23");
      const p = mk<SVGPathElement>("path", "gz-shape", a);
      p.style.fill = COLORS[l];
      return a;
    });
    const dot = mk<SVGGElement>("g", "gz-dot");
    mk<SVGCircleElement>("circle", "gz-hit", dot).setAttribute("r", "26");
    const look = mk<SVGGElement>("g", "gz-dot-v", dot);
    mk<SVGCircleElement>("circle", "gz-dot-c", look).setAttribute("r", String(DOT));
    const ico = mk<SVGGElement>("g", "gz-dot-icon", look);
    ico.setAttribute("transform", "scale(0.8) translate(-12 -12)");
    ico.innerHTML = MOVE_ICON;
    this.icon = ico;
    const pill = () => { const b = document.createElement("button"); b.type = "button"; b.className = "vp-pill gz-pill"; vp.el.append(b); b.addEventListener("pointerdown", (e) => e.stopPropagation()); return b; };
    const pills = [pill(), pill(), pill()];
    const turnPill = pill();
    const turnBtn = document.createElement("button");
    turnBtn.type = "button"; turnBtn.className = "gz-turn"; turnBtn.setAttribute("aria-label", "Rotate");
    turnBtn.innerHTML = TURN_ICON;
    turnBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
    turnBtn.addEventListener("click", (e) => { e.stopPropagation(); this.turning = !this.turning; this.syncMode(); vp.requestRender(); });
    const axisBtns = document.createElement("div");
    axisBtns.className = "gz-axes";
    axisBtns.addEventListener("pointerdown", (e) => e.stopPropagation());
    vp.el.append(svg, turnBtn, axisBtns);
    this.els = { dot, arrows, ring, ringPath, ringHit, ringLine, ringBack, ringGhost, spindle, spindleNeg, spindlePos, spindleEnd, spindleOn, pills, turnPill, turnBtn, axisBtns };
    // grabbing
    arrows.forEach((a, i) => this.grab(a, "axis", i));
    this.grab(dot, "free", 0);
    this.grab(ring, "turn", 0);
    pills.forEach((b, i) => b.addEventListener("click", (e) => { e.stopPropagation(); const ax = this.g?.axes[i]; if (ax && !this.drag) this.ev.edit(ax.key, false, b.getBoundingClientRect()); }));
    turnPill.addEventListener("click", (e) => { e.stopPropagation(); const r = this.g?.rotate; if (r && !this.drag) this.ev.edit(r.key, true, turnPill.getBoundingClientRect()); });
    this.syncMode();
  }

  get dragging() { return !!this.drag; }
  /** showing on the model just now */
  get active() { return !!this.g; }
  /** the move arrows are out in a tool that isn't Move (the tool's own arrows step aside meanwhile) */
  get isOpen() { return this.open; }
  private setOpen(on: boolean) {
    if (this.open === on) return;
    this.open = on;
    if (on && this.g) {
      this.openVals = {};
      for (const a of this.g.axes) this.openVals[a.key] = a.value;
      if (this.g.rotate) this.openVals[this.g.rotate.key] = this.g.rotate.value;
    }
    if (!on) { this.turning = false; this.openVals = null; }
    this.syncMode();
    this.ev.open?.(on);
    this.vp.requestRender();
  }
  /**
   * A tool's move arrows are out: Confirm (Enter, or the top bar) keeps where it's been moved to, Cancel (Esc, or
   * the top bar's ✕) puts it back — either way the arrows go away again and the tool's own arrows return.
   */
  finishMove(keep: boolean) {
    if (!this.open) return;
    this.drag = null; this.editing = null;
    const back = this.openVals;
    if (!keep && back && this.g) {
      const now: Record<string, number> = {};
      for (const a of this.g.axes) now[a.key] = a.value;
      if (this.g.rotate) now[this.g.rotate.key] = this.g.rotate.value;
      const changed = Object.keys(back).some((k) => Math.abs((now[k] ?? back[k]) - back[k]) > 1e-9);
      if (changed) { this.ev.change(back); this.ev.end(true); }
    }
    this.setOpen(false);
  }
  /** only the dot is showing (a tool that isn't Move, arrows put away) */
  private get folded() { return !!this.g && !this.g.primary && !this.open; }
  keys(): string[] { return this.g ? [...this.g.axes.map((a) => a.key), ...(this.g.rotate ? [this.g.rotate.key] : [])] : []; }
  /** the values with a tag showing just now (Next on the keypad steps through them) */
  shownKeys(): string[] {
    const g = this.g; if (!g || this.folded) return [];
    if (this.turning) return g.rotate ? [g.rotate.key] : [];
    return g.axes.map((a) => a.key);
  }
  /** where the control is (its dot) */
  center(): [number, number, number] | null { return this.g?.center ?? null; }
  /** type one of its values, as if its tag had been tapped */
  editKey(key: string): boolean {
    const g = this.g; if (!g) return false;
    const i = g.axes.findIndex((a) => a.key === key);
    if (i >= 0) { this.ev.edit(key, false, this.els.pills[i].getBoundingClientRect()); return true; }
    if (g.rotate?.key === key) { this.ev.edit(key, true, this.els.turnPill.getBoundingClientRect()); return true; }
    return false;
  }

  set(g: GizmoGeom | null) {
    // mid-drag the preview catches up with the pointer: keep drawing from where the drag started
    if ((!g || g.primary) && this.open) { this.open = false; this.openVals = null; this.ev.open?.(false); }
    if (!g) this.turning = false;
    this.g = g;
    if (g && !g.rotate) this.turning = false;
    if (g?.turnOnly) this.turning = true;
    this.syncMode();
    this.vp.requestRender();
  }
  clear() { this.drag = null; this.editing = null; this.set(null); }
  setEditing(key: string | null, text = "") { this.editing = key ? { key, text } : null; this.vp.requestRender(); }

  private syncMode() {
    const on = !!this.g;
    this.svg.style.display = on ? "" : "none";
    this.svg.classList.toggle("turning", this.turning);
    const folded = this.folded;
    this.svg.classList.toggle("folded", folded);
    // the dot: folded, the move icon that brings the arrows out; with the arrows out, the rotate button (where
    // there's turning to do); turning, a red ✕ back to the arrows. Finishing a move is Confirm / Cancel, never the dot.
    const closing = on && this.turning;
    const rotates = on && !folded && !this.turning && !!this.g!.rotate;
    this.svg.classList.toggle("unfolded", closing);
    this.svg.classList.toggle("rotates", rotates);
    const want = closing ? CLOSE_ICON : rotates ? ROTATE_ICON : MOVE_ICON;
    if (this.icon.innerHTML !== want) this.icon.innerHTML = want;
    const E = this.els;
    E.dot.setAttribute("aria-label", folded ? "Move" : this.turning ? "Back to moving" : rotates ? "Rotate" : "Slide");
    E.dot.setAttribute("title", folded ? "Move" : this.turning ? "Back to moving" : rotates ? "Rotate (drag to slide)" : "Drag to slide");
    E.turnBtn.style.display = "none"; // (the dot is the rotate button now)
    // only turning (an angled construction plane): no dot to tap back to the arrows — just the curved arrow
    E.dot.style.display = on && this.g!.turnOnly ? "none" : "";
    E.turnBtn.classList.toggle("on", this.turning);
    E.turnBtn.setAttribute("aria-pressed", String(this.turning));
    E.turnBtn.title = this.turning ? "Back to moving" : "Rotate";
    E.turnPill.style.display = on && this.turning ? "" : "none";
    E.pills.forEach((p, i) => { p.style.display = on && !folded && !this.turning && this.g!.axes[i] ? "" : "none"; });
    // Move turns about X, Y or Z: pick which beside the turn button
    const r = this.g?.rotate;
    E.axisBtns.style.display = on && this.turning && r?.axisKey ? "" : "none";
    if (r?.axisKey) {
      E.axisBtns.replaceChildren(...["X", "Y", "Z"].map((l) => {
        const b = document.createElement("button");
        b.type = "button"; b.textContent = l; b.className = "gz-axis-btn" + (r.axisValue === l ? " on" : "");
        b.style.setProperty("--c", COLORS[l]);
        b.setAttribute("aria-label", `Turn about ${l}`);
        b.addEventListener("click", (e) => { e.stopPropagation(); this.ev.setAxis?.(r.axisKey!, l); });
        return b;
      }));
    }
  }

  private grab(el: SVGGElement, kind: Drag["kind"], i: number) {
    el.addEventListener("pointerdown", (e) => this.down(e, el, kind, i));
    el.addEventListener("pointermove", (e) => this.move(e));
    el.addEventListener("pointerup", (e) => this.up(e));
    el.addEventListener("pointercancel", (e) => this.up(e, true));
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  /** the control's middle on screen, and how its arrows lie there */
  private screen(g: GizmoGeom, center: THREE.Vector3) {
    const c = this.vp.worldToScreen(center.toArray() as Vec3);
    const mpp = this.mmPerPx(center);
    const cam = this.vp.camera;
    const toCam = this.vp.isOrtho ? cam.getWorldDirection(new THREE.Vector3()).negate() : cam.position.clone().sub(center).normalize();
    const dirs = g.axes.map((a) => {
      const dir = v3(a.dir).normalize();
      const p = this.vp.worldToScreen(center.clone().addScaledVector(dir, mpp * 40).toArray() as Vec3);
      const dx = p[0] - c[0], dy = p[1] - c[1], l = Math.hypot(dx, dy);
      // the arrow as it really lies in space: how long its body looks from here (in perspective, a part nearer the
      // camera looks longer), and whether it points towards you or away
      const s0 = this.vp.worldToScreen(center.clone().addScaledVector(dir, mpp * START).toArray() as Vec3);
      const s1 = this.vp.worldToScreen(center.clone().addScaledVector(dir, mpp * (START + LEN)).toArray() as Vec3);
      return { ux: dx / (l || 1), uy: dy / (l || 1), pxPerMm: l / (mpp * 40), seen: l / 40, len: Math.hypot(s1[0] - s0[0], s1[1] - s0[1]), toward: dir.dot(toCam) };
    });
    return { c, dirs, mpp };
  }
  private mmPerPx(p: THREE.Vector3): number {
    const right = new THREE.Vector3().setFromMatrixColumn(this.vp.camera.matrixWorld, 0);
    const a = this.vp.worldToScreen(p.toArray() as Vec3), b = this.vp.worldToScreen(p.clone().add(right).toArray() as Vec3);
    return 1 / Math.max(1e-6, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  /** where the control's middle is right now (dragging: moved along with the values) */
  private centerNow(): THREE.Vector3 | null {
    const d = this.drag, g = d ? d.base : this.g; if (!g) return null;
    const c = v3(g.center);
    if (d && d.kind !== "turn") for (const a of g.axes) if (a.key in d.vals) c.addScaledVector(v3(a.dir), d.vals[a.key] - a.value);
    return c;
  }

  update() {
    const g = this.drag?.base ?? this.g;
    if (!g) return;
    sizeForPointer();
    const E = this.els;
    const center = this.centerNow()!;
    const ndc = center.clone().project(this.vp.camera);
    const off = ndc.z > 1 || ndc.z < -1;
    this.svg.style.visibility = off ? "hidden" : "";
    for (const el of [...E.pills, E.turnPill, E.turnBtn, E.axisBtns]) el.style.visibility = off ? "hidden" : "";
    if (off) return;
    const { c, dirs } = this.screen(g, center);
    const [cx, cy] = c;
    let gd = "";
    for (const [a, b] of this.guides) {
      const p = this.vp.worldToScreen(a), q = this.vp.worldToScreen(b);
      gd += `M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${q[0].toFixed(1)} ${q[1].toFixed(1)}`;
      // (the point it's level with, marked)
      gd += `M${(q[0] - 5).toFixed(1)} ${(q[1] - 5).toFixed(1)}l10 10m0 -10l-10 10`;
    }
    this.guidePath.setAttribute("d", gd);
    E.dot.setAttribute("transform", `translate(${cx.toFixed(1)} ${cy.toFixed(1)})`);
    E.dot.classList.toggle("active", this.drag?.kind === "free");
    // the dot's room on the model: the size arrows keep clear of it (see controls.ts)
    if (!g.turnOnly) this.vp.room.add({ k: "circle", c: [cx, cy], r: Math.max(DOT + 3, touchR()), owner: "gz-dot" });
    if (this.folded) {
      // just the dot: the arrows, their values and the turn button wait until it's tapped
      for (const a of E.arrows) a.style.display = "none";
      for (const p of E.pills) p.style.display = "none";
      E.ring.style.display = "none";
      E.spindle.style.display = "none"; // (or a turn's axis line stays behind, in the next tool too)
      return;
    }
    // the arrows: each lies along its axis as it really runs in space — foreshortened as the axis turns towards or
    // away from you (so a short arrow means "mostly in or out of the screen"), shaded darker the more it points away.
    // Nearly end-on it can't be dragged along usefully, so it fades out; and of two arrows that look like one
    // direction from here (one mostly end-on), the more end-on one fades away. Everything here changes gradually
    // with the view (and eases in CSS), so nothing pops in or out while orbiting.
    let sx = 0, sy = 0;
    const fade = dirs.map((d, i) => {
      if (!g.axes[i]) return 0;
      let f = smooth(SEEN_MIN, SEEN_FULL, d.seen);
      dirs.forEach((e, j) => {
        if (i === j || !g.axes[j]) return;
        const overlap = smooth(Math.cos(rad(38)), Math.cos(rad(22)), d.ux * e.ux + d.uy * e.uy); // 1 = lying on it
        const endOn = 1 - smooth(0.5, 0.66, d.seen);                                        // 1 = mostly end-on
        const lesser = smooth(0, 0.18, e.seen - d.seen);                                    // 1 = clearly the shorter one
        f *= 1 - overlap * endOn * lesser;
      });
      return this.drag?.kind === "axis" && this.drag.i === i ? Math.max(f, 1) : f;
    });
    E.arrows.forEach((a, i) => {
      const ax = g.axes[i], d = dirs[i];
      if (!ax || this.turning) { a.style.display = "none"; return; }
      a.style.display = "";
      const op = fade[i];
      a.style.opacity = op.toFixed(3);
      a.style.pointerEvents = op < 0.35 ? "none" : "";
      a.classList.toggle("active", this.drag?.kind === "axis" && this.drag.i === i);
      // darker the more it points away (0 side-on … 1 straight away)
      const away = smooth(-0.05, -0.75, d.toward);
      a.style.setProperty("--dim", (1 - 0.3 * away).toFixed(3));
      a.style.setProperty("--sat", (1 - 0.18 * away).toFixed(3));
      const ang = (Math.atan2(d.uy, d.ux) * 180) / Math.PI;
      a.setAttribute("transform", `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${ang.toFixed(1)})`);
      const len = Math.max(10, Math.min(LEN * 1.35, d.len));
      (a.querySelector(".gz-shape") as SVGPathElement).setAttribute("d", ARROW(START, len));
      (a.querySelector(".gz-hit") as SVGCircleElement).setAttribute("cx", String(START + Math.max(len, 24) / 2 + 2));
      if (op > 0.35) { sx += d.ux; sy += d.uy; }
      if (op > 0.35) this.vp.room.add({ k: "cap", a: [cx + d.ux * (START + 4), cy + d.uy * (START + 4)], b: [cx + d.ux * (START + len), cy + d.uy * (START + len)], r: 12, owner: "gz-" + ax.label });
      // its value, just past the tip
      const p = E.pills[i];
      const ed = this.editing?.key === ax.key ? this.editing : null;
      const val = this.drag && ax.key in this.drag.vals ? this.drag.vals[ax.key] : ax.value;
      const txt = ed ? `${ax.label} ${ed.text || "—"}` : `${ax.label} ${this.ev.format(ax.key, val, false)}`;
      if (p.textContent !== txt) p.textContent = txt;
      p.classList.toggle("editing", !!ed);
      if (p.dataset.key !== ax.key) p.dataset.key = ax.key;
      p.dataset.owner = "gz-" + ax.label;
      p.style.setProperty("--c", COLORS[ax.label]);
      const tw = p.offsetWidth || 60, th = p.offsetHeight || 30;
      const r = START + len + 10 + Math.abs(d.ux) * tw / 2 + Math.abs(d.uy) * th / 2;
      placePill(p, cx + d.ux * r, cy + d.uy * r, ed ? 3 : 2);
    });
    // a value tag for an arrow that's fading (mostly end-on, or lying over another) would sit over the others: it
    // fades with it, sooner, and comes back while that arrow is dragged or its value typed (it's in Parameters too)
    E.pills.forEach((p, i) => {
      const ax = g.axes[i];
      if (!ax || this.turning) { p.style.display = "none"; return; }
      p.style.display = "";
      const busy = (this.drag?.kind === "axis" && this.drag.i === i) || this.editing?.key === ax.key;
      const op = busy ? 1 : smooth(0.6, 0.95, fade[i]);
      p.style.opacity = op.toFixed(3);
      p.style.pointerEvents = op < 0.5 ? "none" : "";
      p.dataset.faded = op < 0.5 ? "1" : "";
    });
    // the turn button sits on the side away from the arrows
    let bx = -sx, by = -sy; const bl = Math.hypot(bx, by);
    if (bl < 0.3) { bx = -0.7; by = 0.7; } else { bx /= bl; by /= bl; }
    // (turning, the button's hidden: Move's X / Y / Z choice sits just under the dot, clear of the curved arrow)
    const tb = this.turning ? { x: cx, y: cy + 26 } : { x: cx + bx * 52, y: cy + by * 52 };
    E.turnBtn.style.transform = `translate(${tb.x.toFixed(1)}px, ${tb.y.toFixed(1)}px) translate(-50%, -50%)`;
    E.axisBtns.style.transform = `translate(${tb.x.toFixed(1)}px, ${(tb.y + 30).toFixed(1)}px) translate(-50%, 0)`;
    // turning: one curved arrow lying in the turning plane — two-headed while waiting, then following the finger
    if (!this.turning) this.rest = null; // (placed afresh next time)
    E.ring.style.display = this.turning ? "" : "none";
    E.spindle.style.display = this.turning ? "" : "none";
    if (this.turning && g.rotate) {
      const d = this.drag?.kind === "turn" ? this.drag : null;
      const fr = d?.frame ?? this.frame(g, center);
      // seen nearly edge-on the plane is a line on screen: a drag then slides along that line rather than round it
      this.ringFlat = Math.abs(fr.facing) < 0.12;
      const mpp = this.mmPerPx(center);
      const at = (a: number, r = fr.R): [number, number] => { const p = this.vp.worldToScreen(this.onRing(fr, center, a, r).toArray() as Vec3); return [p[0], p[1]]; };
      // the arrow lies flat in the turning plane on the very circle drawn dashed below, so it turns exactly as it shows.
      // While waiting it's centred where it reads best: the ring's top on screen, sliding toward its nearest point as
      // the plane turns edge-on (so it never folds back on itself); while dragging it runs from where you grabbed it
      const mid = d ? this.ringMid : this.restAngle(g, fr);
      this.ringMid = mid;
      let a0: number, a1: number, both = true;
      if (d && d.moved) { a0 = d.a0; a1 = d.a0 + Math.max(-350, Math.min(350, d.turned)); both = false; }
      else { a0 = mid - 48; a1 = mid + 48; }
      const shape = ringArrow(a0, a1, both, fr.R, mpp, at);
      const pts = sample(a0, a1, (a) => at(a));
      // coloured for the axis it turns about (X red, Y green, Z blue; anything else purple)
      const col = turnColor(g.rotate.axis, g.rotate.axisValue);
      E.ring.style.setProperty("--rc", col);
      E.spindle.style.setProperty("--rc", col);
      E.turnPill.style.setProperty("--c", col);
      // the whole circle it turns along, faintly, lying in its plane — the arrow rides on it
      E.ringGhost.setAttribute("d", polyline(sample(0, 360, (a) => at(a))) + "Z");
      E.ringGhost.style.opacity = "0.6";
      // the axis itself, through the middle: foreshortened as it really runs, its + end marked, dashed behind;
      // pointing straight at you (or away), it shows as a dashed ring round the dot instead
      {
        const n = fr.n, L = 46 * mpp;
        const P = (k: number) => this.vp.worldToScreen(center.clone().addScaledVector(n, k * L).toArray() as Vec3);
        const a1 = P(1), a0 = P(-1);
        const seen = Math.hypot(a1[0] - cx, a1[1] - cy) / 46;
        const end = smooth(0.12, 0.3, seen); // 0 = end-on
        E.spindlePos.setAttribute("d", `M${cx.toFixed(1)},${cy.toFixed(1)}L${a1[0].toFixed(1)},${a1[1].toFixed(1)}`);
        E.spindleNeg.setAttribute("d", `M${cx.toFixed(1)},${cy.toFixed(1)}L${a0[0].toFixed(1)},${a0[1].toFixed(1)}`);
        E.spindleEnd.setAttribute("cx", a1[0].toFixed(1)); E.spindleEnd.setAttribute("cy", a1[1].toFixed(1));
        for (const el of [E.spindlePos, E.spindleNeg, E.spindleEnd]) el.style.opacity = end.toFixed(3);
        E.spindleOn.style.opacity = (1 - end).toFixed(3);
        E.spindleOn.setAttribute("transform", `translate(${cx.toFixed(1)} ${cy.toFixed(1)})`);
      }
      const outline = polyline(shape) + "Z";
      E.ringBack.setAttribute("d", outline);
      E.ringLine.setAttribute("d", outline);
      E.ringPath.setAttribute("d", "");
      E.ringHit.setAttribute("d", polyline(pts));
      const shown = d ? d.vals[g.rotate.key] ?? g.rotate.value : g.rotate.value;
      const ed = this.editing?.key === g.rotate.key ? this.editing : null;
      const txt = ed ? (ed.text || "—") : this.ev.format(g.rotate.key, shown, true);
      if (E.turnPill.textContent !== txt) E.turnPill.textContent = txt;
      E.turnPill.classList.toggle("editing", !!ed);
      // its value: just outside the arrow's tip (or its middle, while waiting)
      // (exactly: the arrow's samples can number one more or less from one frame to the next, and a sample picked
      // out of them would hop along the ring as the view turns)
      const tip = d && d.moved ? at(a1) : at(mid);
      let ox = tip[0] - cx, oy = tip[1] - cy; const ol = Math.hypot(ox, oy);
      if (ol < 12) { ox = 0; oy = -1; } else { ox /= ol; oy /= ol; } // edge-on its middle sits over the dot: go above
      // far enough out that it clears the arrow (its heads included), however the ring is foreshortened
      let out = 0; for (const q of shape) out = Math.max(out, (q[0] - tip[0]) * ox + (q[1] - tip[1]) * oy);
      // …and the dot in the middle
      const gap = Math.max(out + 8 + Math.abs(ox) * 24 + Math.abs(oy) * 13, 48 - ((tip[0] - cx) * ox + (tip[1] - cy) * oy));
      placePill(E.turnPill, tip[0] + ox * gap, tip[1] + oy * gap, 2);
    }
  }
  /** the plane the thing turns in, as seen now: its normal, two directions in it, and a ring radius ~RING px across */
  private frame(g: GizmoGeom, center: THREE.Vector3): Frame {
    const n = v3(g.rotate!.axis).normalize();
    const cam = this.vp.camera;
    // fixed to the part, not the camera (as the move arrows are): the arrow then stays put on its circle while you
    // orbit, instead of sliding round to keep to one side of the screen. For Z, u is X and v is Y
    const ref = Math.abs(n.z) > 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const u = ref.addScaledVector(n, -ref.dot(n)).normalize();
    const v = n.clone().cross(u);
    const toCam = this.vp.isOrtho ? cam.getWorldDirection(new THREE.Vector3()).negate() : cam.position.clone().sub(center).normalize();
    return { n, u, v, R: RING * this.mmPerPx(center), facing: n.dot(toCam) };
  }
  /**
   * Where the waiting arrow sits: at the top of its circle on screen, following it exactly as you orbit. When the
   * top jumps round the circle — orbiting past the turning plane's horizon puts it on the other side in one step —
   * the arrow glides round to it instead (the short way, in about a third of a second).
   */
  private restAngle(g: GizmoGeom, fr: Frame): number {
    // The waiting arrow keeps to the top of the ring. Small changes (an ordinary orbit) follow
    // exactly; a big jump (orbiting past the horizon flips which side is "top") glides round the
    // ring with an ease-out instead of popping across.
    const axis = `${g.rotate!.axis.map((x) => x.toFixed(3))}`;
    const want = this.showAngle(fr), now = performance.now();
    const r = this.rest;
    if (!r || r.axis !== axis) { this.rest = { axis, angle: want, t: now, gliding: false }; return want; }
    const dt = r.gliding ? Math.min(0.05, Math.max(0, (now - r.t) / 1000)) : 1 / 60; r.t = now;
    const off = ((((want - r.angle) % 360) + 540) % 360) - 180;
    if (Math.abs(off) <= (r.gliding ? 0.5 : 12)) { r.angle = want; r.gliding = false; return want; }
    r.gliding = true;
    const step = Math.min(Math.abs(off), Math.max(120 * dt, Math.abs(off) * (1 - Math.exp(-9 * dt))));
    r.angle += Math.sign(off) * step;
    this.vp.requestRender();
    return r.angle;
  }

  /** where round the ring to centre the waiting arrow: its highest point on screen when the plane faces you,
   *  easing toward its nearest point as the plane turns edge-on (where "highest" would sit at one end of a line) */
  private showAngle(f: Frame): number {
    const cam = this.vp.camera;
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const back = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2);
    // up and toward-you, each as it lies in the plane: the top is up's way round. Only when the plane is edge-on
    // *and* stands upright on screen is the top the end of a line (a two-headed arrow there would fold back on
    // itself), so only then does toward-you win enough to bring it round toward the middle
    const uu = up.dot(f.u), uv = up.dot(f.v), bu = back.dot(f.u), bv = back.dot(f.v);
    const w = 1.25 * (uu * uu + uv * uv) * (bu * bu + bv * bv);
    return (Math.atan2(uv + w * bv, uu + w * bu) * 180) / Math.PI;
  }
  private onRing(f: Frame, c: THREE.Vector3, deg: number, r = f.R) {
    const t = rad(deg);
    return c.clone().addScaledVector(f.u, Math.cos(t) * r).addScaledVector(f.v, Math.sin(t) * r);
  }
  /** where the pointer's line of sight crosses the turning plane, as an angle round the ring (null: no good crossing) */
  private ringAngle(f: Frame, c: THREE.Vector3, e: PointerEvent): number | null {
    const r = this.vp.el.getBoundingClientRect();
    const ray = this.vp.rayAt(e.clientX - r.left, e.clientY - r.top);
    if (Math.abs(ray.direction.dot(f.n)) < 0.05) return null;
    const hit = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(f.n, c), new THREE.Vector3());
    if (!hit) return null;
    const d = hit.sub(c);
    // right by the middle the angle swings wildly with the slightest move: ignore it there
    if (d.length() < f.R * 0.18) return null;
    return (Math.atan2(d.dot(f.v), d.dot(f.u)) * 180) / Math.PI;
  }

  // ------------------------------------------------------------------ dragging
  private down(e: PointerEvent, el: SVGGElement, kind: Drag["kind"], i: number) {
    const g = this.g;
    if (!g || !e.isPrimary || this.drag) return;
    e.preventDefault(); e.stopPropagation();
    capture(el, e.pointerId);
    const base: GizmoGeom = JSON.parse(JSON.stringify(g));
    const d: Drag = { kind, id: e.pointerId, i, base, sx: e.clientX, sy: e.clientY, moved: false, vals: {}, a0: 0, last: 0, turned: 0, v0: g.rotate?.value ?? 0 };
    this.dragSeq++;
    if (kind === "free") d.startHit = this.planeHit(base, e) ?? undefined;
    if (kind === "turn" && base.rotate) {
      const c = v3(base.center);
      d.frame = this.frame(base, c);
      d.edge = this.ringFlat;
      const a = d.edge ? null : this.ringAngle(d.frame, c, e);
      if (a == null) {
        // edge-on: drag along the line the ring makes on screen, which way the arrow runs there being a positive turn
        d.edge = true;
        const f = d.frame, m = this.ringMid;
        const P = (k: number) => this.vp.worldToScreen(this.onRing(f, c, m + k).toArray() as Vec3);
        const p1 = P(2), p0 = P(-2); const tl = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        d.tdir = tl > 0.5 ? [(p1[0] - p0[0]) / tl, (p1[1] - p0[1]) / tl] : [1, 0];
      }
      d.a0 = a ?? this.ringMid; d.last = d.a0;
    }
    this.drag = d;
    this.vp.requestRender();
  }
  private move(e: PointerEvent) {
    const d = this.drag; if (!d || e.pointerId !== d.id) return;
    e.preventDefault();
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < (e.pointerType === "mouse" ? 2 : 6)) return;
    d.moved = true;
    const g = d.base, center = v3(g.center);
    const fine = e.shiftKey;
    if (d.kind === "axis") {
      const ax = g.axes[d.i];
      const { dirs, mpp } = this.screen(g, center);
      const u = dirs[d.i];
      const along = (e.clientX - d.sx) * u.ux + (e.clientY - d.sy) * u.uy; // screen pixels along the arrow
      const raw = ax.value + along / Math.max(1e-6, u.pxPerMm);
      d.vals = { [ax.key]: this.snap(raw, false, mpp / Math.max(0.05, u.seen), fine) };
      this.lineUp(e, d, [{ key: ax.key, dir: ax.dir, v0: ax.value, raw }], mpp / Math.max(0.05, u.seen));
    } else if (d.kind === "free" && g.free) {
      const hit = this.planeHit(g, e);
      if (!hit || !d.startHit) return;
      const delta = hit.sub(d.startHit);
      const mpp = this.mmPerPx(center);
      d.vals = {};
      for (const i of g.free) { const ax = g.axes[i]; d.vals[ax.key] = this.snap(ax.value + delta.dot(v3(ax.dir)), false, mpp, fine); }
      this.lineUp(e, d, g.free.map((i) => { const ax = g.axes[i]; return { key: ax.key, dir: ax.dir, v0: ax.value, raw: ax.value + delta.dot(v3(ax.dir)) }; }), mpp);
    } else if (d.kind === "turn" && g.rotate) {
      let raw: number;
      // edge-on: slid along the line the ring makes on screen, half a degree a pixel
      if (d.edge || !d.frame) {
        const t = d.tdir ?? [1, 0];
        d.turned = ((e.clientX - d.sx) * t[0] + (e.clientY - d.sy) * t[1]) * 0.5;
        raw = d.v0 + d.turned;
      }
      else {
        // follow the finger round the ring in the turning plane itself (so it can't flip as the view changes)
        const a = this.ringAngle(d.frame, center, e);
        if (a == null) return;
        let da = a - d.last; if (da > 180) da -= 360; if (da < -180) da += 360;
        d.last = a; d.turned += da;
        raw = d.v0 + d.turned; // u → v is a positive turn about the axis
      }
      // a full turn either way: the value goes back round to 0°, and the arrow starts over from there, growing
      // again from where 0° is (the turn itself carries on smoothly — 370° and 10° are the same)
      // (by the value as it will read, so the arrow starts over exactly when the tag turns to 0°)
      if (Math.abs(this.snap(raw, true, 0, fine)) >= 360) {
        const w = (Math.abs(raw) >= 360 ? raw % 360 : 0) || Math.sign(raw) * 1e-6, tip = d.a0 + d.turned; // (0°: still pointing the way you're turning)
        d.v0 = 0; d.turned = w; d.a0 = tip - w;
        if (d.edge || !d.frame) { const t = d.tdir ?? [1, 0]; d.sx = e.clientX - t[0] * w * 2; d.sy = e.clientY - t[1] * w * 2; }
        raw = w;
      }
      d.vals = { [g.rotate.key]: wrapDeg(this.snap(raw, true, 0, fine)) };
    } else if (d.kind === "free" && this.turning) {
      return; // the dot is the way back to the arrows while turning: it doesn't slide
    }
    this.ev.change(d.vals);
    this.vp.requestRender();
  }
  private up(e: PointerEvent, cancel = false) {
    const d = this.drag; if (!d || e.pointerId !== d.id) return;
    this.guides = []; this.guidePath.setAttribute("d", ""); this.ev.alignTag?.(null, null);
    try { (e.target as Element).releasePointerCapture?.(e.pointerId); } catch { /* */ }
    this.drag = null;
    // a tap (no drag) on the dot: turning, back to the arrows; otherwise out come the move arrows — or, on the ✕,
    // away they go
    if (!d.moved && !cancel && d.kind === "free") {
      if (d.base.turnOnly) { this.ev.end(false); return; }
      if (this.turning) { this.turning = false; this.syncMode(); this.ev.end(false); this.vp.requestRender(); return; }
      if (!d.base.primary && !this.open) { this.setOpen(true); this.ev.end(false); return; }
      if (d.base.rotate) { this.turning = true; this.syncMode(); this.ev.end(false); this.vp.requestRender(); return; }
    }
    if (cancel && d.moved) {
      const back: Record<string, number> = {};
      for (const k of Object.keys(d.vals)) back[k] = k === d.base.rotate?.key ? d.base.rotate.value : d.base.axes.find((a) => a.key === k)!.value;
      this.ev.change(back);
    }
    this.ev.end(d.moved && !cancel);
    this.vp.requestRender();
  }
  /** line the dragged values up with other bodies (unless Alt / Ctrl / ⌘ is held): the app's call */
  private lineUp(e: PointerEvent, d: Drag, axes: { key: string; dir: Vec3; v0: number; raw: number }[], mpp: number) {
    this.guides = [];
    const r = !this.ev.align || e.altKey || e.ctrlKey || e.metaKey ? null
      : this.ev.align({ drag: this.dragSeq, center: d.base.center, axes, mpp, touch: e.pointerType !== "mouse" });
    if (!r) { this.ev.alignTag?.(null, null); return; }
    Object.assign(d.vals, r.vals);
    this.guides = r.guides;
    // (the words below the arrows, clear of them; the guide marks the point itself)
    const c = this.centerNow();
    this.ev.alignTag?.(r.tag, c ? (c.toArray() as Vec3) : r.guides[0]?.[1] ?? null);
  }
  private snap(raw: number, angle: boolean, mpp: number, fine: boolean) {
    const st = this.ev.step(angle, mpp, fine);
    const res = angle ? 0.1 : 0.001;
    const v = st > 0 ? Math.round(raw / st) * st : Math.round(raw / res) * res;
    return +v.toFixed(6);
  }
  /** where the pointer's line of sight meets the plane the dot slides in */
  private planeHit(g: GizmoGeom, e: PointerEvent): THREE.Vector3 | null {
    if (!g.free) return null;
    const n = v3(g.axes[g.free[0]].dir).cross(v3(g.axes[g.free[1]].dir)).normalize();
    const r = this.vp.el.getBoundingClientRect();
    const ray = this.vp.rayAt(e.clientX - r.left, e.clientY - r.top);
    if (Math.abs(ray.direction.dot(n)) < 0.08) return null; // seen edge-on: can't slide in it
    return ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, v3(g.center)), new THREE.Vector3());
  }
}

const MOVE_ICON = `<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>`;
const CLOSE_ICON = `<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>`;
const ROTATE_ICON = `<path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5"/><path d="M19.8 3.8v3.9h-3.9"/>`;
const TURN_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 3.5v4h-4"/></svg>`;

/** an arrow along +x from `s` to `s + l` (screen pixels), as a filled outline */
function ARROW(s: number, l: number) {
  // (the head shortens with the arrow, but never below a clear point; a very short arrow is all head)
  const hl = Math.min(15, Math.max(8, l * 0.42)), hw = 10, sw = 3.6;
  const e = s + l, b = Math.max(s, e - hl);
  return b > s + 0.5 ? `M${s},${-sw}L${b},${-sw}L${b},${-hw}L${e},0L${b},${hw}L${b},${sw}L${s},${sw}Z` : `M${s},${-hw}L${e},0L${s},${hw}Z`;
}
const rad = (d: number) => (d * Math.PI) / 180;
/** the colour of a turn: the axis colour when it turns about X, Y or Z (or Move's chosen axis), else purple */
function turnColor(axis: Vec3, chosen?: string): string {
  if (chosen && COLORS[chosen]) return COLORS[chosen];
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const k = [0, 1, 2].find((i) => Math.abs(axis[i]) / l > 0.985);
  return k == null ? "#9b6bd6" : COLORS["XYZ"[k]];
}
/** 0 below a, 1 above b, an S-curve between (b may be below a: then it runs the other way) */
function smooth(a: number, b: number, x: number) { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
/** points along a curve from angle a0 to a1 (degrees), a few degrees apart */
function sample(a0: number, a1: number, at: (a: number) => [number, number]): [number, number][] {
  const n = Math.max(6, Math.ceil(Math.abs(a1 - a0) / 3 - 1e-6)); // (96° is 32 steps, however it was added up)
  return Array.from({ length: n + 1 }, (_, i) => at(a0 + ((a1 - a0) * i) / n));
}
function polyline(pts: [number, number][]) { return pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(""); }
/** a curved arrow lying in the turning plane, as one outline on screen: a band round the ring from a0 to a1
 *  (degrees) with a head at a1 (and at a0 too when `both`), all laid out in the plane and then projected, so it
 *  foreshortens exactly as the ring does */
function ringArrow(a0: number, a1: number, both: boolean, R: number, mpp: number, at: (a: number, r: number) => [number, number]) {
  const deg = (px: number) => ((px * mpp) / R) * (180 / Math.PI);
  const HL = deg(17), bw = 3 * mpp, hw = 10 * mpp;
  const s = a1 >= a0 ? 1 : -1;
  // too short to show a head and a band: show a short one the way it's going
  const need = HL * (both ? 2 : 1) + deg(10);
  if (Math.abs(a1 - a0) < need) a1 = a0 + s * need;
  const b0 = both ? a0 + s * HL : a0, b1 = a1 - s * HL;
  const P: [number, number][] = [];
  if (both) P.push(at(a0, R), at(b0, R + hw));
  P.push(...sample(b0, b1, (a) => at(a, R + bw)));
  P.push(at(b1, R + hw), at(a1, R), at(b1, R - hw));
  P.push(...sample(b1, b0, (a) => at(a, R - bw)));
  if (both) P.push(at(b0, R - hw));
  return P;
}
