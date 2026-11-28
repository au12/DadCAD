// Sizes on the model for the feature being edited: grab one and pull to change it, then tap its tag to type the
// exact value. A size that's a push is an arrow; one that isn't gets a shape that looks like what it changes — a ring
// on a round edge, a band round a shaft, the rounding across a corner, a tab on a plane, a caliper across a wall, an
// arc for a turn, a grip on a corner, copies along a line, a − n + chip for a count (see HandleLook). Drawn as an
// SVG layer over the canvas so they stay crisp, sit above the model, and get their own pointer events (a drag on one
// never orbits the camera). Every grip is laid out with every other control on the model (controls.ts), so none of
// them ever sits on another.
import * as THREE from "three";
import { placePill } from "./pills";
import { rectAt, touchR, worst, type Foot, type Pt } from "./controls";
import type { HandleGeom, HandleLook } from "../kernel/handles";
import type { Vec3 } from "../core/types";
import type { Viewport } from "./viewport";
import { capture } from "../ui/dom";

const SVGNS = "http://www.w3.org/2000/svg";
/** the arrow's shape in its own pixels: tail at 0, tip at +45 along it, ±13 across at the head */
const ARROW_PTS: [number, number][] = [[0, -5.5], [23, -5.5], [23, -13], [45, 0], [23, 13], [23, 5.5], [0, 5.5]];
const LEN = 45;
/** screen pixels between the surface an arrow stands on and the arrow's tail */
const PAD = 7;
/** how see-through a completely hidden arrow gets (it never disappears) */
const MIN_OPACITY = 0.3;
/** the arrow's outline in its own pixels (tail at x = 0, pointing along +x), a touch wider for its white edge */
const OUTLINE: [number, number][] = [[-1, -6.75], [23, -6.75], [23, -14.25], [46.5, 0], [23, 14.25], [23, 6.75], [-1, 6.75]];
/**
 * The arrows' shadows are cast by a light at the camera, raised a little above it — like a flash mounted on top of
 * a camera — so each shadow falls just below its arrow wherever you look from. (A light exactly at your eye would
 * hide every shadow right behind its own arrow.) This is how far it's raised: the tangent of its angle above the
 * line of sight.
 */
const FLASH_RISE = 0.27;
/** a grip's drawn radius (its target is a finger's width: touchR) */
const knobR = () => (matchMedia("(pointer: coarse)").matches ? 12.5 : 10.5);
/** 0 below a, 1 above b, smooth in between */
const ease = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
let clipIds = 0, handleIds = 0;

export interface HandleEvents {
  /** a new value while dragging (already snapped and clamped) */
  change: (h: HandleGeom, value: number) => void;
  /** the drag finished */
  end: (h: HandleGeom, value: number, moved: boolean) => void;
  /** format a value for the bubble next to the finger */
  format: (h: HandleGeom, value: number) => string;
  /** snapping step (mm for lengths, degrees for angles; 0 = don't snap), given roughly how many mm one screen pixel covers along the drag */
  step: (h: HandleGeom, mmPerPx: number, fine: boolean) => number;
  /** its value tag was tapped: type the exact number (the tag's place on screen) */
  edit?: (h: HandleGeom, at: DOMRect) => void;
}

interface Drag {
  h: HandleGeom;
  id: number;
  v0: number;
  value: number;
  t0: number;       // linear: line parameter under the pointer at the start
  ang: number;      // turning: accumulated angle (degrees)
  last: number;     // turning: last raw angle
  sx: number; sy: number;
  px: number; py: number; // latest pointer position (viewport coordinates)
  moved: boolean;
  el: SVGGElement;
  /** a count chip held down: steps again and again until let go */
  repeat?: number;
}

const v3 = (p: Vec3) => new THREE.Vector3(p[0], p[1], p[2]);
const pts = (ps: Pt[]) => ps.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
type Kind = "arrow" | "knob" | "chip" | "deco";
/** which kind of control a handle is drawn as */
function kindOf(h: HandleGeom): Kind {
  const L = h.look;
  if (!L) return "arrow";
  if (L.kind === "count") return "chip";
  if (L.kind === "band" && L.part === "body") return "deco";
  return "knob";
}
/** who a handle is, across re-evaluations (a band's near end and its middle are both "offset") */
const ident = (h: HandleGeom) => `${h.key}|${h.group ?? ""}|${h.look?.kind ?? "arrow"}|${h.look?.kind === "band" ? h.look.part : ""}`;

/** a control on screen */
interface Shown {
  h: HandleGeom; kind: Kind;
  /** the grip (an arrow or a knob), in the grips' layer; and the shape it draws on the model, under every grip */
  el: SVGGElement; deco: SVGGElement;
  sh: SVGPathElement; opacity: number;
  /** the arrow's outline, its (invisible) grab area and its seen-from-behind dot */
  path: SVGPathElement; hit: SVGPathElement; dot: SVGCircleElement;
  /** a knob: its disc, the arrows in it showing which way it drags, and (a tab, a caliper's jaw, a tooth) its stem */
  knob: SVGCircleElement; glyph: SVGPathElement; stem: SVGPathElement;
  /** the shape's own lines (a ring, a band…), by what they are */
  paths: Map<string, SVGPathElement>;
  /**
   * Which side of its base the arrow stands on — always the open side, never inside the material: `sign` +1 along
   * the handle's axis, −1 against it (the axis runs into the material, as for fillets, cuts and hole depths); and
   * `lift`, how far along the axis its base slides to come out of the part when it starts buried (move, pattern).
   */
  side: { sign: 1 | -1; lift: number; free: number } | null;
  /** while dragging: a different side seen once, waiting for a second look to confirm it */
  pending: 1 | -1 | null;
  /** the handle's direction last frame (a drag through zero flips it) */
  lastAxis: THREE.Vector3 | null;
  /** the face under the arrow's base when it's in plain view: a point on it and its normal (towards the camera) */
  surface: { p: THREE.Vector3; n: THREE.Vector3; body: string; face: number } | null;
  /** how much of the shadow is in plain view — not behind some other part of the model (0–1) */
  cover: number;
  /** the shadow is cut to the outline of its face (so it never spills past the part's edge onto the grid) */
  clip: SVGPathElement;
  /** the value tag (tap it to type the number); a count's chip */
  pill: HTMLElement;
  chip: { minus: HTMLButtonElement; val: HTMLButtonElement; plus: HTMLButtonElement } | null;
  /** who it is in the frame's layout (controls.ts), and where the layout put it: `e` px further out along its line,
   *  or moved by `d` */
  id: string;
  slide: { e: number; d: Pt };
  /** where it's drawn: gliding to `slide` over a few frames (null: not drawn yet, so it starts there) */
  shownSlide: { e: number; d: Pt } | null;
  /** the line back to where it acts, and a small mark there, when the layout has slid it out */
  leader: SVGPathElement; anchor: SVGCircleElement;
  /** a knob: which of its places the layout picked (round a ring: which side), and where that is this frame */
  alt: number; altId: string;
  grip: Grip | null;
  /** where a finger would take hold of it this frame, the way a drag raises its value on screen (for tests) */
  touch: { x: number; y: number; u: Pt } | null;
}
/** an arrow as it would stand by itself this frame (before the layout) */
interface Geo {
  s: Shown; pos: { at: THREE.Vector3; axis: THREE.Vector3 }; axis: THREE.Vector3; at: THREE.Vector3;
  /** its anchor on screen, mm per pixel there, the air under its tail (mm), how much of its length fits */
  x: number; y: number; mpp: number; gapMm: number; fit: number;
  /** its tail on screen, its direction there (unit), its length there (px), and screen px per mm along its line */
  A: Pt; u: Pt; pl: number; k: number;
}
/**
 * One place a knob can go: where it acts (`at`, on screen x, y), the handle as it stands there (`axis`, `rate`), the
 * way it slides out of a crowd (`out`, on screen `o`), how far out it starts (`e0` px: a tab's stem, a caliper's jaw)
 * and how much less good a place it is than the best (`pref`).
 */
interface Alt { at: THREE.Vector3; axis: THREE.Vector3; rate: number; out: THREE.Vector3; e0: number; pref: number; x: number; y: number; o: Pt; turn?: boolean; /** off the surface it's on (to tell whether it's in sight) */ vis?: THREE.Vector3; /** which way its tag goes from it (else `o`) */ to?: Pt; /** which place it is (the same from frame to frame) */ id: string }
type Grip = Alt & { kx: number; ky: number };
interface KGeo { s: Shown; alts: Alt[] }

export class HandleLayer {
  private svg: SVGSVGElement;
  private bubble: HTMLElement;
  private all: HandleGeom[] = [];
  private shown: Shown[] = [];
  private shadows: SVGGElement;
  private decos: SVGGElement;
  /** when the (costly) look-through tests last ran, and a pending re-check */
  private seenAt = 0; private seenTimer = 0;
  private drag: Drag | null = null;
  /** a value being typed on the keypad: shown in its tag instead of the value */
  private editing: { key: string; text: string } | null = null;
  enabled = true;

  constructor(private vp: Viewport, public ev: HandleEvents) {
    this.svg = document.createElementNS(SVGNS, "svg");
    this.svg.setAttribute("class", "vp-handles");
    this.shadows = document.createElementNS(SVGNS, "g") as SVGGElement; // under every arrow
    this.shadows.setAttribute("class", "vp-handle-shadows");
    this.decos = document.createElementNS(SVGNS, "g") as SVGGElement; // the shapes, under every grip
    this.decos.setAttribute("class", "vp-handle-decos");
    this.svg.append(this.shadows, this.decos);
    this.bubble = document.createElement("div");
    this.bubble.className = "vp-handle-val";
    vp.el.append(this.svg, this.bubble);
  }

  get dragging() { return !!this.drag; }
  /** anything on the model just now */
  get active() { return this.shown.length > 0; }
  /** the fields that have a control on the model */
  keys(): Set<string> { return new Set(this.all.map((h) => h.key)); }
  /** the fields with a control showing, in order (Next on the keypad steps through them) */
  order(): string[] { return this.enabled ? [...new Set(this.shown.filter((s) => s.kind !== "deco" && s.pill.style.display !== "none").map((s) => s.h.key))] : []; }
  /** where a field's control is (the first shown for it) */
  geom(key: string): HandleGeom | null {
    const s = this.shown.find((x) => x.h.key === key && x.kind !== "deco"); if (!s) return null;
    return s.grip ? { ...s.h, at: s.grip.at.toArray() as Vec3, axis: s.grip.axis.toArray() as Vec3 } : s.h;
  }
  /** type a field's value, as if its tag had been tapped */
  editKey(key: string): boolean {
    const s = this.shown.find((x) => x.h.key === key && x.kind !== "deco"); if (!s || !this.ev.edit) return false;
    this.ev.edit(s.h, (s.chip?.val ?? s.pill).getBoundingClientRect());
    return true;
  }

  set(hs: HandleGeom[]) {
    this.all = hs;
    this.rebuild();
  }
  clear() { if (this.drag?.repeat) clearInterval(this.drag.repeat); this.drag = null; this.editing = null; this.bubble.classList.remove("on"); this.set([]); }
  /** show what's being typed for a value in its tag (null: back to the value) */
  setEditing(key: string | null, text = "") { this.editing = key ? { key, text } : null; this.vp.requestRender(); }

  /** a field's value as it stands this moment: the one being dragged (and the ones it drags along), else as shown */
  private live(key: string): number {
    const d = this.drag;
    if (d) {
      if (d.h.key === key) return d.value;
      const a = d.h.also?.find((x) => x.key === key);
      if (a) return a.from + a.rate * (d.value - d.v0);
    }
    const h = this.all.find((x) => x.key === key);
    return h ? h.value : NaN;
  }

  /**
   * One handle per group: of the alternatives, the one that lies most side-on to you — the longest on screen, and
   * the easiest to drag along (an arrow pointing at you hardly moves under the finger) — and, between equals (a box's
   * two opposite faces), the one on the side facing you. A shape (a ring on a rim, the rounding on an edge) goes on
   * the one that faces you. The one showing keeps its place until another is clearly better, so orbiting doesn't flick
   * it from side to side.
   */
  private choose(): HandleGeom[] {
    const cam = this.vp.camera.position;
    const look = this.vp.camera.getWorldDirection(new THREE.Vector3());
    const ortho = this.vp.isOrtho;
    // (one whose arrow would end up under a button or a panel, or off the screen, is a last resort)
    const W = this.vp.el.clientWidth, H = this.vp.el.clientHeight, chrome = this.vp.room.chrome;
    const blocked = (h: HandleGeom) => {
      const at = v3(h.at), mpp = this.mmPerPx(at);
      const tip = this.vp.worldToScreen(at.clone().addScaledVector(v3(h.axis).normalize(), mpp * (PAD + LEN)).toArray() as Vec3);
      const base = this.vp.worldToScreen(h.at);
      const under = (p: number[]) => p[0] < 8 || p[0] > W - 8 || p[1] < 8 || p[1] > H - 8 || chrome.some((f) => f.k === "rect" && p[0] > f.l && p[0] < f.r && p[1] > f.t && p[1] < f.b);
      return under(tip) || under(base);
    };
    const score = (h: HandleGeom) => {
      const f = v3(h.facing ?? h.axis);
      const toCam = ortho ? look.clone().negate() : cam.clone().sub(v3(h.look?.kind === "ring" ? h.look.center : h.at)).normalize();
      if (h.look && h.look.kind !== "count") return f.normalize().dot(toCam);
      const side = new THREE.Vector3().crossVectors(v3(h.axis).normalize(), toCam).length();
      return side + 0.3 * f.dot(toCam) - (blocked(h) ? 0.8 : 0);
    };
    const showing = { has: (h: HandleGeom) => this.shown.some((s) => s.h === h || (ident(s.h) === ident(h) && this.sameAxis(s.h, h))) };
    const groups = new Map<string, { h: HandleGeom; v: number }>();
    const out: HandleGeom[] = [];
    for (const h of this.all) {
      if (!h.group) { out.push(h); continue; }
      const cur = groups.get(h.group), v = score(h) + (showing.has(h) ? 0.08 : 0);
      if (!cur || v > cur.v + 1e-6) groups.set(h.group, { h, v });
    }
    return [...out, ...[...groups.values()].map((g) => g.h)];
  }
  /** the same alternative of a handle (for an arrow, pointing the same way) */
  private sameAxis(a: HandleGeom, b: HandleGeom) {
    if (a.look) return !a.group || (Math.abs((a.facing?.[0] ?? 0) - (b.facing?.[0] ?? 0)) + Math.abs((a.facing?.[1] ?? 0) - (b.facing?.[1] ?? 0)) + Math.abs((a.facing?.[2] ?? 0) - (b.facing?.[2] ?? 0)) < 0.2);
    return Math.abs(a.axis[0] - b.axis[0]) + Math.abs(a.axis[1] - b.axis[1]) + Math.abs(a.axis[2] - b.axis[2]) < 0.2;
  }

  private rebuild() {
    const want = this.drag ? [this.drag.h, ...this.choose().filter((h) => ident(h) !== ident(this.drag!.h))] : this.choose();
    // reuse elements where the same handle is still shown (keeps hover state and an in-progress drag alive)
    const next: Shown[] = [];
    const pool = [...this.shown];
    for (const h of want) {
      const i = pool.findIndex((s) => (this.drag && s.el === this.drag.el && h === this.drag.h) || (ident(s.h) === ident(h) && this.sameAxis(s.h, h)));
      if (i >= 0) { const s = pool.splice(i, 1)[0]; if (!(this.drag && s.el === this.drag.el)) s.h = h; next.push(s); }
      else next.push(this.makeShown(h));
    }
    for (const s of pool) { s.el.remove(); s.deco.remove(); s.sh.remove(); s.clip.parentElement?.remove(); s.pill.remove(); }
    this.seenAt = 0; // look again straight away
    this.shown = next;
    this.vp.requestRender();
  }

  private makeShown(h: HandleGeom): Shown {
    const kind = kindOf(h);
    const sh = document.createElementNS(SVGNS, "path") as SVGPathElement;
    sh.setAttribute("class", "vp-handle-shadow");
    const cp = document.createElementNS(SVGNS, "clipPath"), clip = document.createElementNS(SVGNS, "path") as SVGPathElement;
    cp.id = `dc-shadow-clip-${++clipIds}`;
    cp.append(clip);
    sh.setAttribute("clip-path", `url(#${cp.id})`);
    this.shadows.append(cp, sh);
    const el = this.makeEl(h, kind);
    const deco = document.createElementNS(SVGNS, "g") as SVGGElement;
    deco.setAttribute("class", `vp-deco look-${h.look?.kind ?? "arrow"}`);
    deco.dataset.owner = "";
    this.listen(deco, el);
    // (its leader, the mark where it acts and its stem go in with its shape, under every grip)
    deco.append(el.querySelector(".leader")!, el.querySelector(".anchor")!, el.querySelector(".stem")!);
    this.decos.append(deco);
    let pill: HTMLElement, chip: Shown["chip"] = null;
    if (kind === "chip") ({ pill, chip } = this.makeChip());
    else {
      pill = document.createElement("button");
      pill.className = "vp-pill";
      (pill as HTMLButtonElement).type = "button";
      pill.addEventListener("pointerdown", (e) => e.stopPropagation());
      pill.addEventListener("click", (e) => {
        e.stopPropagation();
        const s = this.shown.find((x) => x.pill === pill);
        if (s && !this.drag) this.ev.edit?.(s.h, pill.getBoundingClientRect());
      });
    }
    this.vp.el.append(pill);
    return { h, kind, el, deco, sh, opacity: 1, surface: null, cover: 0, clip, path: el.querySelector(".arrow")!, hit: el.querySelector(".hit")!, dot: el.querySelector(".end-on")!,
      knob: el.querySelector(".knob")!, glyph: el.querySelector(".glyph")!, stem: deco.querySelector(".stem")!, paths: new Map(),
      side: null, pending: null, lastAxis: null, pill, chip,
      id: `h${++handleIds}`, slide: { e: 0, d: [0, 0] }, shownSlide: null, leader: deco.querySelector(".leader")!, anchor: deco.querySelector(".anchor")!, alt: 0, altId: "", grip: null, touch: null };
  }
  private makeEl(h: HandleGeom, kind: Kind): SVGGElement {
    const g = document.createElementNS(SVGNS, "g") as SVGGElement;
    g.setAttribute("class", `vp-handle ${kind === "knob" ? "knobbed" : ""} look-${h.look?.kind ?? "arrow"}`);
    const mk = <T extends SVGElement>(tag: string, cls: string) => { const e = document.createElementNS(SVGNS, tag) as T; e.setAttribute("class", cls); return e; };
    const leader = mk<SVGPathElement>("path", "leader");
    const anchor = mk<SVGCircleElement>("circle", "anchor"); anchor.setAttribute("r", "3.5");
    const stem = mk<SVGPathElement>("path", "stem");
    // (a finger-wide band along the arrow, or a finger-wide circle round a knob: see draw())
    const hit = mk<SVGPathElement>("path", "hit");
    const dot = mk<SVGCircleElement>("circle", "end-on"); dot.setAttribute("cx", "0"); dot.setAttribute("cy", "0"); dot.setAttribute("r", "11");
    const path = mk<SVGPathElement>("path", "arrow");
    const knob = mk<SVGCircleElement>("circle", "knob"); knob.setAttribute("r", String(knobR()));
    const glyph = mk<SVGPathElement>("path", "glyph");
    if (h.color) { path.style.fill = h.color; leader.style.stroke = h.color; anchor.style.fill = h.color; knob.style.fill = h.color; }
    g.append(leader, anchor, stem, hit, dot, path, knob, glyph);
    if (kind === "chip" || kind === "deco") g.style.display = "none";
    this.listen(g, g);
    this.svg.append(g);
    return g;
  }
  /** pointer handling on a grip (or a shape that can be grabbed: a ring, a band) — dragging the handle `g` is for */
  private listen(el: SVGGElement, g: SVGGElement) {
    el.addEventListener("pointerdown", (e) => this.down(e, g, el !== g));
    el.addEventListener("pointermove", (e) => this.move(e));
    el.addEventListener("pointerup", (e) => this.up(e));
    el.addEventListener("pointercancel", (e) => this.up(e, true));
    el.addEventListener("wheel", (e) => { e.preventDefault(); this.vp.canvas.dispatchEvent(new WheelEvent("wheel", e)); }, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }
  /** a count's − n + chip: tap − or + for one less or one more (hold to keep going), tap the number to type it */
  private makeChip(): { pill: HTMLElement; chip: NonNullable<Shown["chip"]> } {
    const pill = document.createElement("div");
    pill.className = "vp-pill vp-count";
    const b = (cls: string, label: string, text: string) => { const x = document.createElement("button"); x.type = "button"; x.className = cls; x.setAttribute("aria-label", label); x.textContent = text; return x; };
    const minus = b("cc-step cc-minus", "One fewer", "−"), val = b("cc-val", "Type the number", ""), plus = b("cc-step cc-plus", "One more", "+");
    pill.append(minus, val, plus);
    pill.addEventListener("pointerdown", (e) => e.stopPropagation());
    pill.addEventListener("click", (e) => e.stopPropagation());
    val.addEventListener("click", () => { const s = this.shown.find((x) => x.pill === pill); if (s && !this.drag) this.ev.edit?.(s.h, val.getBoundingClientRect()); });
    for (const [btn, dir] of [[minus, -1], [plus, 1]] as [HTMLButtonElement, number][]) {
      btn.addEventListener("pointerdown", (e) => {
        if (!e.isPrimary || this.drag) return;
        const s = this.shown.find((x) => x.pill === pill); if (!s) return;
        e.preventDefault();
        try { btn.setPointerCapture(e.pointerId); } catch { /* */ }
        const d: Drag = { h: s.h, id: e.pointerId, v0: s.h.value, value: s.h.value, t0: 0, ang: 0, last: 0, sx: e.clientX, sy: e.clientY, px: 0, py: 0, moved: false, el: s.el };
        this.drag = d;
        const step = () => {
          const nv = this.countStep(s.h, d.value, dir);
          if (nv === d.value) return;
          d.value = nv; d.moved = true;
          this.ev.change(s.h, nv);
          this.vp.requestRender();
        };
        step();
        // held: again, faster and faster
        let n = 0;
        const t = window.setTimeout(() => { d.repeat = window.setInterval(() => { step(); if (++n === 8 && d.repeat) { clearInterval(d.repeat); d.repeat = window.setInterval(step, 70); } }, 160); }, 420);
        const done = (ev: PointerEvent, cancel = false) => {
          if (ev.pointerId !== d.id) return;
          clearTimeout(t); if (d.repeat) clearInterval(d.repeat);
          btn.removeEventListener("pointerup", up); btn.removeEventListener("pointercancel", cx);
          if (this.drag === d) this.drag = null;
          this.rebuild();
          this.ev.end(s.h, cancel ? d.v0 : d.value, d.moved && !cancel);
        };
        const up = (ev: PointerEvent) => done(ev), cx = (ev: PointerEvent) => done(ev, true);
        btn.addEventListener("pointerup", up); btn.addEventListener("pointercancel", cx);
      });
    }
    return { pill, chip: { minus, val, plus } };
  }
  /** one step of a count, kept in its range (odd counts stay odd) */
  private countStep(h: HandleGeom, v: number, dir: number): number {
    const L = h.look?.kind === "count" ? h.look : { min: 1, max: undefined as number | undefined, step: 1, odd: false };
    let n = Math.round(v) + dir * (L.step || 1);
    if (L.odd && n % 2 === 0) n += dir;
    n = Math.max(L.min, n);
    if (L.max != null) n = Math.min(L.max, n);
    if (L.odd && n % 2 === 0) n -= dir;
    return n;
  }

  /** where a handle currently is: the arrow as the kernel placed it, moved on by how far its value has changed since */
  private posOf(h: HandleGeom): { at: THREE.Vector3; axis: THREE.Vector3 } {
    const d = this.drag && this.drag.h === h ? this.drag : null;
    const v0 = d ? d.v0 : h.value, v = d ? d.value : this.live(h.key);
    let at = v3(h.at), axis = v3(h.axis);
    const dv = isFinite(v) ? v - v0 : 0;
    if (dv !== 0) {
      if (h.turn) {
        const c = v3(h.turn.center), a = v3(h.turn.axis).normalize();
        const q = new THREE.Quaternion().setFromAxisAngle(a, (dv * h.rate * Math.PI) / 180);
        at = at.sub(c).applyQuaternion(q).add(c);
        axis = axis.applyQuaternion(q);
        if (Math.sign(v) !== Math.sign(v0) && v0 !== 0) axis.negate();
      } else {
        at.addScaledVector(axis, h.rate * dv);
        if (Math.sign(v0) !== Math.sign(v) && v0 !== 0 && h.nonZero) axis.negate();
      }
    }
    return { at, axis };
  }

  /** mm of world per screen pixel at a point */
  private mmPerPx(p: THREE.Vector3): number {
    const right = new THREE.Vector3().setFromMatrixColumn(this.vp.camera.matrixWorld, 0);
    const a = this.vp.worldToScreen(p.toArray() as Vec3), b = this.vp.worldToScreen(p.clone().add(right).toArray() as Vec3);
    return 1 / Math.max(1e-6, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  private S(p: THREE.Vector3): Pt { const q = this.vp.worldToScreen(p.toArray() as Vec3); return [q[0], q[1]]; }
  private toCam(p: THREE.Vector3): THREE.Vector3 {
    const cam = this.vp.camera;
    return this.vp.isOrtho ? cam.getWorldDirection(new THREE.Vector3()).negate() : cam.position.clone().sub(p).normalize();
  }
  /** a point in front of the camera? */
  private inView(p: THREE.Vector3) { const n = p.clone().project(this.vp.camera); return n.z <= 1 && n.z >= -1; }

  /** called every frame the 3D view renders */
  update() {
    if (!this.all.length && !this.shown.length) return;
    if (!this.drag) {
      // orbiting can bring a different face of the part round to the front
      const want = this.choose();
      if (want.length !== this.shown.length || want.some((h) => !this.shown.some((s) => s.h === h))) this.rebuild();
    }
    const W = this.vp.el.clientWidth, H = this.vp.el.clientHeight;
    // the line-of-sight tests are raycasts: a few times a second is plenty (more often while dragging)
    const now = performance.now(), every = this.drag ? 60 : 110;
    const look = now - this.seenAt >= every;
    if (look) this.seenAt = now;
    else if (!this.seenTimer) this.seenTimer = window.setTimeout(() => { this.seenTimer = 0; this.vp.requestRender(); }, every);
    // 1 — where each control would stand by itself
    const geos: (Geo | KGeo)[] = [];
    for (const s of this.shown) {
      if (s.kind === "deco") { s.el.style.display = "none"; s.pill.style.display = "none"; continue; }
      if (s.kind === "chip") { this.placeChip(s); continue; }
      if (s.kind === "knob") {
        const alts = this.enabled ? this.alts(s) : [];
        if (!alts.length) { this.hide(s); continue; }
        geos.push({ s, alts });
        continue;
      }
      const g = this.arrowGeo(s, look, W, H);
      if (g) geos.push(g);
    }
    // 2 — laid out together, clear of the move dot and of each other (see controls.ts)
    this.layout(geos, W, H);
    // 3 — drawn where the layout put them; the shapes under them
    for (const g of geos) { if ("alts" in g) this.drawKnob(g, look); else this.draw(g, look, W, H); }
    for (const s of this.shown) this.drawDeco(s);
    if (this.drag) this.placeBubble();
  }
  private hide(s: Shown) { s.el.style.display = "none"; s.sh.style.display = "none"; s.pill.style.display = "none"; s.deco.style.display = "none"; s.grip = null; s.touch = null; }

  /** every control showing: who it is, where to touch it, which way on screen a drag raises its value (for tests) */
  probe(): { id: string; key: string; kind: string; look: string; x: number; y: number; u: Pt; value: number; min?: number; max?: number; minus?: Pt; plus?: Pt }[] {
    const rr = this.vp.el.getBoundingClientRect();
    const mid = (b: Element): Pt => { const r = b.getBoundingClientRect(); return [r.left + r.width / 2 - rr.left, r.top + r.height / 2 - rr.top]; };
    const out: ReturnType<HandleLayer["probe"]> = [];
    for (const s of this.shown) {
      if (s.el.dataset.owner !== s.id) s.el.dataset.owner = s.id;
      if (s.kind === "chip") {
        if (s.pill.style.display === "none" || !s.chip) continue;
        const [x, y] = mid(s.chip.val);
        out.push({ id: s.id, key: s.h.key, kind: "chip", look: "count", x, y, u: [0, 0], value: s.h.value, minus: mid(s.chip.minus), plus: mid(s.chip.plus) });
        continue;
      }
      if (s.kind === "deco" || !s.touch || s.el.style.display === "none") continue;
      out.push({ id: s.id, key: s.h.key, kind: s.kind, look: s.h.look?.kind ?? "arrow", x: s.touch.x, y: s.touch.y, u: s.touch.u, value: s.h.value, min: s.h.min, max: s.h.max });
    }
    return out;
  }

  /** an arrow as it would stand by itself: which side of its base, how long, where on screen */
  private arrowGeo(s: Shown, look: boolean, W: number, H: number): Geo | null {
    const pos = this.posOf(this.drag?.el === s.el ? this.drag.h : s.h);
    // which side the arrow stands on, worked out from the model as shown, a few times a second
    const want = this.mmPerPx(pos.at) * ((s.h.gap ?? 0) + PAD + LEN);
    const dragging = this.drag?.el === s.el;
    if (dragging && s.side && s.lastAxis && pos.axis.dot(s.lastAxis) < 0) {
      // dragged through zero: the handle's direction just flipped — keep standing on the same side of the
      // model for now (right for a face pushed in past where it started); the looks below correct it if not
      s.side = { ...s.side, sign: s.side.sign === 1 ? -1 : 1 }; s.pending = null; this.seenAt = 0;
    }
    s.lastAxis = pos.axis.clone();
    if (!s.side) s.side = this.openSide(pos.at, pos.axis, want);
    else if (look) {
      const next = this.openSide(pos.at, pos.axis, want);
      if (!dragging) { s.side = next; s.pending = null; }
      else if ((next.lift > 0) === (s.side.lift > 0)) {
        // mid-drag the preview lags the pointer: take a new side only once two looks in a row agree on it, and
        // never swap between standing on the surface and sliding out of a buried spot (that would make it jump)
        if (next.sign === s.side.sign) { s.pending = null; s.side = { ...s.side, free: next.free }; }
        else if (s.pending === next.sign) { s.side = { ...next, lift: s.side.lift }; s.pending = null; }
        else s.pending = next.sign;
      }
    }
    const axis = pos.axis.clone().multiplyScalar(s.side.sign);       // the way out of the part, into the open
    const at = pos.at.clone().addScaledVector(pos.axis, s.side.lift); // on the surface
    const ndc = at.clone().project(this.vp.camera);
    if (!this.enabled || ndc.z > 1 || ndc.z < -1) { this.hide(s); return null; }
    s.el.style.display = ""; s.deco.style.display = "";
    if (s.el.dataset.key !== s.h.key) s.el.dataset.key = s.h.key;
    const x = ((ndc.x + 1) / 2) * W, y = ((1 - ndc.y) / 2) * H;
    const mpp = this.mmPerPx(at);
    const gapMm = mpp * ((s.h.gap ?? 0) + PAD); // a little air between the surface and the arrow's tail
    // in a narrow space (a bore, a slot) the arrow shrinks to fit the room there is, rather than run into the far wall
    const fit = Math.max(0.3, Math.min(1, (s.side.free * 0.92 - gapMm) / (mpp * LEN)));
    const tail3 = at.clone().addScaledVector(axis, gapMm), tip3 = tail3.clone().addScaledVector(axis, mpp * LEN * fit);
    const A = this.vp.worldToScreen(tail3.toArray() as Vec3), T = this.vp.worldToScreen(tip3.toArray() as Vec3);
    const pl = Math.hypot(T[0] - A[0], T[1] - A[1]);
    // (how many screen pixels one mm along the arrow's line is, here: how far it has to slide to move a pixel)
    const k = pl / Math.max(1e-6, mpp * LEN * fit);
    return { s, pos, axis, at, x, y, mpp, gapMm, fit, A, u: pl > 1e-3 ? [(T[0] - A[0]) / pl, (T[1] - A[1]) / pl] : [0, -1], pl, k };
  }

  // ------------------------------------------------------------------ knobs: where each one can go
  /**
   * The places a knob can sit this frame, best first. A ring's grip goes round its ring to where the ring is seen
   * most side-on (where a drag along its radius moves it most), on whichever side is clear; a band's ends sit on the
   * shaft's outline; the rest have one place, moved on by how far their value has changed.
   */
  private alts(s: Shown): Alt[] {
    const h = s.h, L = h.look as HandleLook;
    const dragging = this.drag?.el === s.el ? this.drag : null;
    const out: Alt[] = [];
    let pid = "0";
    const push = (at: THREE.Vector3, axis: THREE.Vector3, rate: number, outDir: THREE.Vector3, e0: number, pref: number, turn = false, vis?: THREE.Vector3, tagDir?: THREE.Vector3) => {
      if (!this.inView(at)) return;
      const [x, y] = this.S(at);
      const mpp = this.mmPerPx(at);
      const q = this.S(at.clone().addScaledVector(outDir, mpp * 12));
      const ol = Math.hypot(q[0] - x, q[1] - y);
      let to: Pt | undefined;
      if (tagDir) { const t = this.S(at.clone().addScaledVector(tagDir, mpp * 12)), tl = Math.hypot(t[0] - x, t[1] - y); if (tl > 1.5) to = [(t[0] - x) / tl, (t[1] - y) / tl]; }
      out.push({ at, axis: axis.clone().normalize(), rate, out: outDir.clone().normalize(), e0, pref, x, y, o: ol > 1.5 ? [(q[0] - x) / ol, (q[1] - y) / ol] : [0, -1], turn, vis, to, id: pid });
    };
    // being dragged: it stays at the place it was grabbed, moving with the value
    if (dragging) {
      const p = this.posOf(dragging.h);
      const prev = s.grip;
      push(p.at, p.axis, dragging.h.rate, prev?.out ?? p.axis, prev?.e0 ?? 0, 0, !!dragging.h.turn);
      // (at the index of the place it had, so the layout's choice stands)
      return out.length ? Array(s.alt + 1).fill(out[0]) : out;
    }
    /** round a circle (centre c, axis n, radius r): directions in its plane, side-on to you first */
    const round = (c: THREE.Vector3, n: THREE.Vector3, steps: [number, number][]) => {
      const toCam = this.toCam(c);
      let e0 = new THREE.Vector3().crossVectors(n, toCam);
      if (e0.length() < 0.15) { e0 = new THREE.Vector3().setFromMatrixColumn(this.vp.camera.matrixWorld, 0); e0.addScaledVector(n, -e0.dot(n)); }
      e0.normalize();
      // (θ = 0 is the side on the right of the screen)
      if (this.S(c.clone().add(e0))[0] < this.S(c)[0]) e0.negate();
      const e1 = new THREE.Vector3().crossVectors(n, e0).normalize();
      return steps.map(([deg, pref]) => { const t = (deg * Math.PI) / 180; return { e: e0.clone().multiplyScalar(Math.cos(t)).addScaledVector(e1, Math.sin(t)), pref, deg }; });
    };
    const RING: [number, number][] = [[0, 0], [180, 0.04], [28, 0.14], [-28, 0.14], [152, 0.18], [208, 0.18], [55, 0.32], [-55, 0.32], [125, 0.36], [235, 0.36], [90, 0.6], [270, 0.6]];
    switch (L.kind) {
      case "ring": {
        const dv = this.live(h.key) - h.value;
        const c = v3(L.center).addScaledVector(v3(L.centerRate ?? [0, 0, 0]), isFinite(dv) ? dv : 0);
        const n = L.screen ? this.toCam(c) : v3(L.normal).normalize();
        const r = Math.max(0, L.radius + h.rate * (isFinite(dv) ? dv : 0));
        for (const { e, pref, deg } of round(c, n, RING)) (pid = String(deg)), push(c.clone().addScaledVector(e, r), e, h.rate + (L.centerRate ? e.dot(v3(L.centerRate)) : 0), e, 0, pref, false, e);
        break;
      }
      case "band": {
        const off = this.live("offset"), len = this.live("length");
        const dir = v3(L.dir).normalize(), loc = v3(L.loc);
        const zNear = L.zEnd - (isFinite(off) ? off : 0), zFar = zNear - (isFinite(len) ? len : L.zEnd - L.zMin);
        if (L.part === "tooth") {
          const c = loc.clone().addScaledVector(dir, (zNear + zFar) / 2), r = L.radius - this.live("depth");
          // on the shaft's outline opposite the ends' grips, standing just off it
          // (on the outline first; round the side you see when the outline's off the screen or crowded)
          const sg = L.internal ? 1 : -1;
          const TOOTH: [number, number][] = [[180, 0], [0, 0.1], [180 - sg * 25, 0.16], [sg * 25, 0.2], [180 - sg * 50, 0.28], [sg * 50, 0.32], [180 - sg * 75, 0.42], [sg * 75, 0.44]];
          for (const { e, pref, deg } of round(c, dir, TOOTH)) (pid = String(deg)), push(c.clone().addScaledVector(e, r), e.clone().negate(), h.rate, e, 20, pref, false, e, dir.clone().negate());
        } else {
          const c = loc.clone().addScaledVector(dir, L.part === "near" ? zNear : zFar);
          const outDir = L.part === "near" ? dir : dir.clone().negate();
          const sg = L.internal ? 1 : -1;
          const ENDS: [number, number][] = [[0, 0], [180, 0.06], [sg * 25, 0.16], [180 - sg * 25, 0.2], [sg * 50, 0.3], [180 - sg * 50, 0.34], [sg * 75, 0.42], [180 - sg * 75, 0.46], [sg * 90, 0.5], [-sg * 25, 0.6], [180 + sg * 25, 0.62]];
          for (const { e, pref, deg } of round(c, dir, ENDS)) (pid = String(deg)), push(c.clone().addScaledVector(e, L.radius), v3(h.axis), h.rate, outDir, 0, pref, false, L.internal ? e.clone().negate() : e, e);
        }
        break;
      }
      case "tab": {
        // on the edge of the plane square, sticking out of it: on the side that's seen best
        const p = this.posOf(h), c = p.at, u = v3(L.u).normalize(), v = v3(L.v).normalize();
        const cs = this.S(c);
        const sides = [u, u.clone().negate(), v, v.clone().negate()].map((w) => {
          const q = this.S(c.clone().addScaledVector(w, L.size / 2));
          const len = Math.hypot(q[0] - cs[0], q[1] - cs[1]);
          return { w, len, right: q[0] - cs[0], down: q[1] - cs[1] };
        });
        const most = Math.max(1, ...sides.map((x) => x.len));
        const W = this.vp.el.clientWidth, H = this.vp.el.clientHeight;
        // (along each edge, not just at its middle: on a phone the plane can be wider than the screen)
        for (const sd of sides) {
          const along = Math.abs(sd.w.dot(u)) > 0.5 ? v : u;
          for (const t of [0, -0.35, 0.35, -0.7, 0.7]) {
            const at = c.clone().addScaledVector(sd.w, L.size / 2).addScaledVector(along, (t * L.size) / 2);
            const q = this.S(at);
            if (q[0] < 0 || q[0] > W || q[1] < 0 || q[1] > H) continue;
            pid = `${sides.indexOf(sd)}:${t}`;
            push(at, p.axis, h.rate, sd.w, 26, 0.5 * (1 - sd.len / most) + (sd.right < 0 ? 0.08 : 0) + (sd.down > 0 ? 0.04 : 0) + 0.15 * Math.abs(t));
          }
        }
        break;
      }
      case "caliper": {
        const p = this.posOf(h);
        push(p.at, p.axis, h.rate, v3(L.up), 30, 0);
        break;
      }
      case "profile": {
        // the ball stands just off the rounding, on a short stem out of the corner, so the rounding itself shows
        const p = this.posOf(h);
        push(p.at, p.axis, h.rate, p.axis.clone().negate(), 24, 0);
        break;
      }
      case "corner": {
        const p = this.posOf(h);
        push(p.at, p.axis, h.rate, p.axis, 0, 0);
        break;
      }
      case "ghost": {
        // on the last copy — out of it along the row when it's inside the copy (a stem back to the copy's middle)
        const p = this.posOf(h);
        let e0 = 0;
        if (this.vp.insideSolid(p.at)) {
          const ex = this.vp.exitDistance(p.at, p.axis);
          if (ex != null) { const a = this.S(p.at), b = this.S(p.at.clone().addScaledVector(p.axis, ex)); e0 = Math.hypot(b[0] - a[0], b[1] - a[1]) + knobR() + 4; }
        }
        push(p.at, p.axis, h.rate, p.axis, e0, 0);
        break;
      }
      case "arc": {
        const p = this.posOf(h), c = v3(h.turn!.center), a = v3(h.turn!.axis).normalize();
        const r = p.at.clone().sub(c); r.addScaledVector(a, -r.dot(a));
        push(p.at, p.axis, h.rate, r.lengthSq() > 1e-12 ? r : p.axis, 0, 0, true);
        break;
      }
    }
    // (a place off the screen is no place, while there's one on it)
    const W = this.vp.el.clientWidth, H = this.vp.el.clientHeight;
    const on = out.filter((a) => a.x >= 4 && a.x <= W - 4 && a.y >= 4 && a.y <= H - 4);
    return on.length ? on : out;
  }

  /**
   * Where each control goes so that none of them sits on another: an arrow slides further out along its own line
   * (where its drag runs, so dragging still follows the finger exactly) until it and its tag are clear of the move dot
   * and of the controls and tags placed before it; one seen end-on (a dot) steps aside instead. A knob tries its places
   * (round its ring, best first), each slid out along the way it drags if need be. A slid control gets a leader back to
   * where it acts. While a drag is on, nothing moves (things jumping under the finger would be worse than a little
   * crowding), and a control only moves back in when there's clearly room again.
   */
  private layout(geos: (Geo | KGeo)[], W: number, H: number) {
    const room = this.vp.room, R = touchR();
    const top = (parseFloat(getComputedStyle(document.body).getPropertyValue("--banner-h")) || 0) * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui")) || 1);
    // (the buttons and panels over the view count too: an arrow under the Parameters sheet can't be reached)
    const placed = [...room.chrome, ...room.feet];
    const off = (p: Pt) => Math.max(0, 8 - p[0], p[0] - (W - 8), top + 8 - p[1], p[1] - (H - 8)); // off the screen by
    // (worse than clear: overlapping another control, or running off the screen)
    const cost = (f: Foot[]) => {
      const out = Math.max(0, ...f.map((x) => x.k === "rect" ? Math.max(off([x.l, x.t]), off([x.r, x.b])) : x.k === "cap" ? Math.max(off(x.b), off(x.a)) : off(x.c)));
      return Math.max(worst(f, placed, 2), out > 0 ? out : -1e9);
    };
    for (const g of geos) {
      const s = g.s, own = s.id;
      const tw = (s.pill.offsetWidth || 56) + 6, th = (s.pill.offsetHeight || 30) + 6;
      if ("alts" in g) {
        // ---- a knob: a finger-wide circle, its tag beyond it the way it slides out
        const kr = knobR();
        const feetAt = (a: Alt, e: number, d: Pt): Foot[] => {
          const c: Pt = [a.x + a.o[0] * (a.e0 + e) + d[0], a.y + a.o[1] * (a.e0 + e) + d[1]];
          const t = a.to ?? a.o, rt = kr + 8 + Math.abs(t[0]) * tw / 2 + Math.abs(t[1]) * th / 2;
          return [{ k: "circle", c, r: R, owner: own }, rectAt(c[0] + t[0] * rt, c[1] + t[1] * rt, tw, th, own)];
        };
        // (the place it had, found again by what it is: the list of places changes as the view turns)
        const had = this.drag ? Math.min(s.alt, g.alts.length - 1) : Math.max(0, g.alts.findIndex((a) => a.id === s.altId));
        let pick = { alt: had, e: s.slide.e, d: s.slide.d };
        if (!this.drag) {
          type C = { alt: number; e: number; d: Pt; c: number };
          const cands: C[] = [];
          g.alts.forEach((a, i) => {
            for (let e = 0; e <= 120; e += 6) cands.push({ alt: i, e, d: [0, 0], c: a.pref * 160 + e });
            const side: Pt = [-a.o[1], a.o[0]];
            for (const e of [0, 16, 32]) for (const w of [34, -34, 58, -58]) cands.push({ alt: i, e, d: [side[0] * w, side[1] * w], c: a.pref * 160 + e + Math.abs(w) * 1.4 });
          });
          cands.sort((p, q) => p.c - q.c);
          const cur = g.alts[pick.alt];
          const keepC = cur ? cost(feetAt(cur, s.slide.e, s.slide.d)) : Infinity;
          let best: (C & { v: number }) | null = null;
          for (const c of cands) {
            const v = cost(feetAt(g.alts[c.alt], c.e, c.d));
            if (v <= 0) { best = { ...c, v }; break; }
            if (!best || v < best.v) best = { ...c, v };
          }
          const curC = cur ? cur.pref * 160 + s.slide.e + Math.hypot(s.slide.d[0], s.slide.d[1]) * 1.4 : Infinity;
          if (keepC <= 0 && !(best && best.v <= 0 && best.c < curC - 18)) { /* stay */ }
          else if (best) pick = { alt: best.alt, e: best.e, d: best.d };
        }
        s.alt = pick.alt; s.slide = { e: pick.e, d: pick.d };
        const a = g.alts[s.alt];
        if (!this.drag) s.altId = a.id;
        placed.push(...feetAt(a, s.slide.e, s.slide.d));
        // (a row of copies: its line is kept clear too — the count's chip goes beside it, not on it)
        const L = s.h.look;
        if (L?.kind === "ghost") {
          const sp = this.live(s.h.key), from = v3(L.from), dir = v3(L.dir).normalize();
          const p0 = this.S(from), p1 = this.S(from.clone().addScaledVector(dir, (isFinite(sp) ? sp : s.h.value) * (L.n - 1)));
          placed.push({ k: "cap", a: p0, b: p1, r: 10, owner: own });
        }
        continue;
      }
      // ---- an arrow
      const short = g.pl < 14; // seen (almost) end-on: a dot, or a stub
      /** the arrow (and its tag) placed `e` px further out along its line, or moved by (dx, dy) when it's a dot */
      const feetAt = (e: number, dx = 0, dy = 0): Foot[] => {
        if (short) {
          const c: Pt = [g.x + dx, g.y + dy];
          return [{ k: "circle", c, r: R, owner: own }, rectAt(c[0] + 30, c[1] - 26, tw, th, own)];
        }
        const a: Pt = [g.A[0] + g.u[0] * e + dx, g.A[1] + g.u[1] * e + dy], b: Pt = [a[0] + g.u[0] * g.pl, a[1] + g.u[1] * g.pl];
        const r = 10 + Math.abs(g.u[0]) * tw / 2 + Math.abs(g.u[1]) * th / 2;
        return [{ k: "cap", a, b, r: R, owner: own }, rectAt(b[0] + g.u[0] * r, b[1] + g.u[1] * r, tw, th, own)];
      };
      let pick: { e: number; d: Pt } = { e: s.slide.e, d: s.slide.d };
      if (!this.drag) {
        const cands: { e: number; d: Pt }[] = [];
        if (short) {
          cands.push({ e: 0, d: [0, 0] });
          for (const rr of [36, 56, 78, 100]) for (let i = 0; i < 8; i++) { const t = (i / 8) * Math.PI * 2 - Math.PI / 2; cands.push({ e: 0, d: [Math.cos(t) * rr, Math.sin(t) * rr] }); }
        } else {
          // (no further than a few arrow-lengths out along the line in the model: seen nearly end-on, sliding hardly
          // moves it on screen)
          const maxE = Math.min(170, g.k * g.mpp * LEN * 5);
          for (let e = 0; e <= maxE; e += 6) cands.push({ e, d: [0, 0] });
          // no room out along its line (a short screen, the edge of the view): beside it, parallel — a drag along
          // it still runs the same way, so it still follows the finger
          const side: Pt = [-g.u[1], g.u[0]], more: { e: number; d: Pt; c: number }[] = [];
          for (const e of [0, 12, 24, 40, 60]) for (const w of [40, -40, 64, -64, 92, -92]) more.push({ e, d: [side[0] * w, side[1] * w], c: e + Math.abs(w) * 1.4 });
          more.sort((p, q) => p.c - q.c);
          cands.push(...more.map(({ e, d }) => ({ e, d })));
        }
        const keep = cost(feetAt(s.slide.e, s.slide.d[0], s.slide.d[1])) <= 0;
        let best: { e: number; d: Pt; c: number } | null = null;
        for (const c of cands) {
          const v = cost(feetAt(c.e, c.d[0], c.d[1]));
          if (v <= 0) { best = { ...c, c: v }; break; }
          if (!best || v < best.c) best = { ...c, c: v };
        }
        // (stay put while that's still clear, unless there's room nearer in by a good margin — no flicker)
        const dist = (c: { e: number; d: Pt }) => c.e + Math.hypot(c.d[0], c.d[1]);
        pick = keep && best && !(best.c <= 0 && dist(best) < dist(s.slide) - 14) ? s.slide : best ? { e: best.e, d: best.d } : s.slide;
      }
      s.slide = pick;
      placed.push(...feetAt(pick.e, pick.d[0], pick.d[1]));
    }
    // what's settled is shared: the tags are laid out clear of these (pills.ts)
    for (const f of placed.slice(room.chrome.length + room.feet.length)) if (f.k !== "rect") room.add(f);
  }

  /** where the layout put it — gliding there rather than jumping, when it moves out of another's way */
  private glide(s: Shown): { e: number; d: Pt } {
    const to = s.slide, was = s.shownSlide ?? to;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const g = (a: number, b: number) => (still || Math.abs(b - a) < 0.6 ? b : a + (b - a) * 0.35);
    const sl = { e: g(was.e, to.e), d: [g(was.d[0], to.d[0]), g(was.d[1], to.d[1])] as Pt };
    s.shownSlide = sl;
    if (sl.e !== to.e || sl.d[0] !== to.d[0] || sl.d[1] !== to.d[1]) this.vp.requestRender();
    return sl;
  }

  /** the value tag: past the control's outer end (`o`, from its centre `c`, `reach` px out to its edge) */
  private tag(s: Shown, c: Pt, o: Pt, reach: number, op: number, endOn = false) {
    const tw = s.pill.offsetWidth || 56, th = s.pill.offsetHeight || 30;
    let px: number, py: number;
    if (endOn) { px = c[0] + 30; py = c[1] - 26; }
    else { const r = reach + 10 + Math.abs(o[0]) * tw / 2 + Math.abs(o[1]) * th / 2; px = c[0] + o[0] * r; py = c[1] + o[1] * r; }
    const ed = this.editing && this.editing.key === s.h.key ? this.editing : null;
    const v = this.drag?.el === s.el ? this.drag.value : s.h.value;
    const txt = ed ? (ed.text || "—") : (s.h.prefix ?? "") + this.ev.format(s.h, v);
    if (s.pill.textContent !== txt) s.pill.textContent = txt;
    s.pill.classList.toggle("editing", !!ed);
    s.pill.classList.toggle("neg", v < 0);
    s.pill.style.display = "";
    s.pill.style.opacity = Math.max(op, 0.9).toFixed(2); // (the control may fade inside the part; its value stays readable)
    if (s.pill.dataset.key !== s.h.key) s.pill.dataset.key = s.h.key;
    if (s.pill.dataset.owner !== s.id) s.pill.dataset.owner = s.id;
    placePill(s.pill, px, py, ed ? 3 : 1);
  }

  /** a knob, its leader (or stem), its tag */
  private drawKnob(g: KGeo, look: boolean) {
    const s = g.s, a = g.alts[Math.min(s.alt, g.alts.length - 1)];
    s.el.style.display = ""; s.deco.style.display = ""; s.sh.style.display = "none";
    if (s.el.dataset.key !== s.h.key) s.el.dataset.key = s.h.key;
    const sl = this.glide(s);
    const c: Pt = [a.x + a.o[0] * (a.e0 + sl.e) + sl.d[0], a.y + a.o[1] * (a.e0 + sl.e) + sl.d[1]];
    s.grip = { ...a, kx: c[0], ky: c[1] };
    const negv = (this.drag?.el === s.el ? this.drag.value : s.h.value) < 0;
    s.el.classList.toggle("neg", negv); s.deco.classList.toggle("neg", negv);
    s.el.classList.toggle("active", this.drag?.el === s.el);
    const kr = knobR();
    s.knob.setAttribute("cx", c[0].toFixed(1)); s.knob.setAttribute("cy", c[1].toFixed(1)); s.knob.setAttribute("r", String(kr));
    // its target: a finger-wide circle
    const R = touchR();
    s.hit.setAttribute("d", `M${c[0].toFixed(1)},${c[1].toFixed(1)}l0.01,0`);
    s.hit.style.strokeWidth = String(R * 2);
    // which way it drags: a double-headed arrow inside it (along the screen line of its drag; round, for a turn)
    let u: Pt = [0, -1];
    {
      const mpp = this.mmPerPx(a.at);
      let dir = a.axis;
      if (a.turn && s.h.turn) { const ax = v3(s.h.turn.axis), r = a.at.clone().sub(v3(s.h.turn.center)); dir = new THREE.Vector3().crossVectors(ax, r).normalize(); }
      const q = this.S(a.at.clone().addScaledVector(dir, mpp * 12)), p = this.S(a.at);
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (l > 2) u = [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
    }
    s.touch = { x: c[0], y: c[1], u: Math.sign(a.rate || 1) < 0 ? [-u[0], -u[1]] : u };
    const gl = kr * 0.55, hw = kr * 0.32, hl = kr * 0.34, pv: Pt = [-u[1], u[0]];
    const head = (sg: number) => { const t: Pt = [c[0] + u[0] * gl * sg, c[1] + u[1] * gl * sg]; const b: Pt = [t[0] - u[0] * hl * sg, t[1] - u[1] * hl * sg]; return `M${(b[0] + pv[0] * hw).toFixed(1)},${(b[1] + pv[1] * hw).toFixed(1)}L${t[0].toFixed(1)},${t[1].toFixed(1)}L${(b[0] - pv[0] * hw).toFixed(1)},${(b[1] - pv[1] * hw).toFixed(1)}`; };
    s.glyph.setAttribute("d", `M${(c[0] - u[0] * gl).toFixed(1)},${(c[1] - u[1] * gl).toFixed(1)}L${(c[0] + u[0] * gl).toFixed(1)},${(c[1] + u[1] * gl).toFixed(1)}${head(1)}${head(-1)}`);
    // out of the crowd: a dashed leader back to where it acts (a tab, a caliper and a tooth have a stem instead)
    const stemmed = s.h.look?.kind === "tab" || s.h.look?.kind === "caliper" || s.h.look?.kind === "profile" || (s.h.look?.kind === "ghost" && a.e0 > 0) || (s.h.look?.kind === "band" && s.h.look.part === "tooth");
    const moved = sl.e > 0.5 || Math.hypot(sl.d[0], sl.d[1]) > 1;
    s.stem.style.display = stemmed ? "" : "none";
    if (stemmed && s.h.look?.kind !== "caliper") s.stem.setAttribute("d", `M${a.x.toFixed(1)},${a.y.toFixed(1)}L${c[0].toFixed(1)},${c[1].toFixed(1)}`);
    else s.stem.setAttribute("d", "");
    const led = !stemmed && moved;
    if (led) {
      s.leader.setAttribute("d", `M${a.x.toFixed(1)},${a.y.toFixed(1)}L${c[0].toFixed(1)},${c[1].toFixed(1)}`);
      s.anchor.setAttribute("cx", a.x.toFixed(1)); s.anchor.setAttribute("cy", a.y.toFixed(1));
    }
    s.leader.style.display = led ? "" : "none"; s.anchor.style.display = led ? "" : "none";
    // hidden behind the model: fainter (never gone — and the shape it's on still shows where it is)
    if (look) {
      const mp = this.mmPerPx(a.at);
      const probe = a.at.clone().addScaledVector(this.toCam(a.at), mp * 4).addScaledVector(a.vis ?? a.out, mp * (a.vis ? 7 : 2));
      const sl2 = this.vp.sightLine(probe);
      const hidden = sl2.hit && sl2.hit.distance < sl2.dist - Math.max(sl2.tol * 3, this.mmPerPx(a.at) * 3);
      s.opacity = hidden && !moved && !stemmed ? 0.6 : 1;
    }
    const op = this.drag?.el === s.el ? 1 : s.opacity;
    s.el.style.opacity = op.toFixed(2);
    const o: Pt = moved && Math.hypot(sl.d[0], sl.d[1]) > 1 && sl.e < 0.5 ? (() => { const l = Math.hypot(sl.d[0], sl.d[1]); return [sl.d[0] / l, sl.d[1] / l] as Pt; })() : a.to ?? a.o;
    this.tag(s, c, o, kr, op);
  }

  /** an arrow, its leader, its tag and its shadow, where the layout put it */
  private draw(g: Geo, look: boolean, W: number, H: number) {
    const { s, axis, at, x, y, mpp, gapMm, fit } = g;
    const short = g.pl < 14;
    const sl = this.glide(s);
    // slid out along its line: how far that is in the model; and moved aside on screen (a dot, or no room on its line)
    const extra = !short && g.k > 1e-6 ? sl.e / g.k : 0;
    const shift: Pt = sl.d;
    const cam = this.vp.camera;
    const toCam = this.vp.isOrtho ? cam.getWorldDirection(new THREE.Vector3()).negate() : cam.position.clone().sub(at).normalize();
    // it points in at its surface (still standing off it, in the open) when its handle's direction runs into the
    // material — fillets, chamfers, cuts, hole depths — and for any negative value, which is also drawn in red
    const negv = (this.drag?.el === s.el ? this.drag.value : s.h.value) < 0;
    s.el.classList.toggle("neg", negv); s.deco.classList.toggle("neg", negv);
    s.path.style.fill = negv ? "" : s.h.color ?? "";
    const inward = s.side!.sign < 0 || negv;
    const facing = axis.dot(toCam) * (inward ? -1 : 1); // +1: points at you · −1: points away
    const flat = this.squareOn(axis, toCam);
    // The arrow is a flat shape standing straight out of its face along `axis`, turned about that axis to face you
    // as squarely as it can — and drawn in true perspective: it shortens as it turns towards you, until, seen from
    // its tip, it's just a thin line (its width, edge-on). Seen from behind (pointing straight away) it's a dot.
    const tail3 = at.clone().addScaledVector(axis, gapMm + extra), tip3 = tail3.clone().addScaledVector(axis, mpp * LEN * fit);
    let A = this.vp.worldToScreen(tail3.toArray() as Vec3);
    const T = this.vp.worldToScreen(tip3.toArray() as Vec3), Sd = this.vp.worldToScreen(tail3.clone().addScaledVector(flat, mpp).toArray() as Vec3);
    let ux = (T[0] - A[0]) / LEN, uy = (T[1] - A[1]) / LEN; // screen pixels per arrow pixel, along it and across it
    const vx = Sd[0] - A[0], vy = Sd[1] - A[1];
    const pl = Math.hypot(ux, uy) * LEN;
    A = [A[0] + shift[0], A[1] + shift[1]];
    const endOn = facing < 0 && pl < LEN * 0.22; // from behind: the dot
    s.el.classList.toggle("end-on", endOn);
    // head-on it never quite vanishes: at least a thin line's worth of depth, across its width
    const MINLEN = 3;
    if (pl < MINLEN) {
      const vl = Math.hypot(vx, vy) || 1, px = -vy / vl, py = vx / vl;
      const sg = ux * px + uy * py < 0 ? -1 : 1;
      ux = ((pl / MINLEN) * ux) + (1 - pl / MINLEN) * sg * px * (MINLEN / LEN);
      uy = ((pl / MINLEN) * uy) + (1 - pl / MINLEN) * sg * py * (MINLEN / LEN);
    }
    const P = (u: number, v: number) => { if (inward) u = LEN - u; return `${(A[0] + ux * u + vx * v).toFixed(1)},${(A[1] + uy * u + vy * v).toFixed(1)}`; };
    s.path.setAttribute("d", "M" + ARROW_PTS.map(([u, v]) => P(u, v)).join("L") + "Z");
    const dx = x + shift[0], dy = y + shift[1];
    // its target: a finger-wide band along the arrow (a dot seen end-on: a finger-wide circle)
    const R = touchR();
    const ha: Pt = endOn ? [dx, dy] : [A[0], A[1]], hb: Pt = endOn ? [dx + 0.01, dy] : [A[0] + ux * LEN, A[1] + uy * LEN];
    s.hit.setAttribute("d", `M${ha[0].toFixed(1)},${ha[1].toFixed(1)}L${hb[0].toFixed(1)},${hb[1].toFixed(1)}`);
    s.hit.style.strokeWidth = String(R * 2);
    s.dot.setAttribute("cx", dx.toFixed(1)); s.dot.setAttribute("cy", dy.toFixed(1));
    {
      const ul = Math.hypot(ux, uy) || 1, sg = (s.side?.sign ?? 1) * Math.sign(s.h.rate || 1);
      s.touch = { x: (ha[0] + hb[0]) / 2, y: (ha[1] + hb[1]) / 2, u: endOn || pl < 3 ? [0, 0] : [(ux / ul) * sg, (uy / ul) * sg] };
    }
    // slid out of the crowd: a leader back to where it acts
    const led = extra > 0 || Math.hypot(shift[0], shift[1]) > 1;
    if (led) {
      // (an arrow pointing in has its head at the near end: the leader runs to its tip, along its line)
      const near: Pt = endOn || short ? [dx, dy] : [A[0], A[1]];
      s.leader.setAttribute("d", `M${x.toFixed(1)},${y.toFixed(1)}L${near[0].toFixed(1)},${near[1].toFixed(1)}`);
      s.anchor.setAttribute("cx", x.toFixed(1)); s.anchor.setAttribute("cy", y.toFixed(1));
    }
    s.leader.style.display = led ? "" : "none"; s.anchor.style.display = led ? "" : "none";
    s.el.classList.toggle("active", this.drag?.el === s.el);
    if (look) this.lookAt(s, at, axis, endOn ? [at] : [0, 0.25, 0.5, 0.75, 1].map((t) => tail3.clone().lerp(tip3, t)));
    const op = this.drag?.el === s.el ? Math.max(0.75, s.opacity) : s.opacity;
    s.el.style.opacity = (led ? Math.max(op, 0.85) : op).toFixed(2); // (out in the open, slid clear: always easy to see)
    // the value tag sits past the arrow's outer end, along it (beside it when the arrow points at you) — never
    // between the arrow and the surface, where a small part's other controls crowd
    {
      let ex = ux * LEN, ey = uy * LEN;
      const dl = Math.hypot(ex, ey);
      const outer: Pt = [A[0] + ux * LEN, A[1] + uy * LEN];
      if (endOn || dl < 14) this.tag(s, [dx, dy], [0, -1], 0, op, true);
      else { ex /= dl; ey /= dl; this.tag(s, outer, [ex, ey], 0, op); }
    }
    // the arrow as a round solid (shaft and cone) standing in the model, as long and as thick as it's drawn; its
    // shadow is its outline as the light sees it — the profile turned square-on to the light (none for a dot stepped
    // aside: it's no longer standing where its shadow would fall)
    const along = (u: number) => gapMm + extra + (inward ? LEN - u : u) * mpp * fit;
    const light = this.lightAt(at);
    const side = this.squareOn(axis, light.clone().negate());
    const outline3 = OUTLINE.map(([u, v]) => at.clone().addScaledVector(axis, along(u)).addScaledVector(side, v * mpp));
    const shadow = shift[0] || shift[1] ? null : this.castShadow(s, outline3, axis, endOn);
    if (look) s.cover = shadow ? this.coverage(shadow.pts) : 0;
    this.drawShadow(s, shadow, op);
    void W; void H;
  }

  /** a count's chip: by what it counts, laid out with the tags (clear of every control) */
  private placeChip(s: Shown) {
    const at = v3(s.h.at);
    if (!this.enabled || !this.inView(at)) { s.pill.style.display = "none"; return; }
    const [x, y] = this.S(at);
    const v = this.drag?.el === s.el ? this.drag.value : s.h.value;
    const ed = this.editing && this.editing.key === s.h.key ? this.editing : null;
    const txt = ed ? (ed.text || "—") : String(Math.round(v));
    const c = s.chip!;
    if (c.val.textContent !== txt) c.val.textContent = txt;
    s.pill.classList.toggle("editing", !!ed);
    const L = s.h.look?.kind === "count" ? s.h.look : null;
    c.minus.disabled = !!L && this.countStep(s.h, v, -1) === Math.round(v);
    c.plus.disabled = !!L && this.countStep(s.h, v, 1) === Math.round(v);
    s.pill.style.display = "";
    if (s.pill.dataset.key !== s.h.key) s.pill.dataset.key = s.h.key;
    if (s.pill.dataset.owner !== s.id) s.pill.dataset.owner = s.id;
    placePill(s.pill, x, y, ed ? 3 : 2);
  }

  // ------------------------------------------------------------------ the shapes
  /** one of a shape's lines, made the first time it's needed */
  private line(s: Shown, role: string, cls: string, grab = false): SVGPathElement {
    let p = s.paths.get(role);
    if (!p) {
      p = document.createElementNS(SVGNS, "path") as SVGPathElement;
      p.setAttribute("class", cls + (grab ? " grab" : ""));
      s.deco.prepend(p); s.paths.set(role, p);
    }
    return p;
  }
  /** set the shape's lines; the ones not given are emptied */
  private paint(s: Shown, lines: Record<string, [string, string, boolean?]>) {
    for (const [role, [cls, d, grab]] of Object.entries(lines)) this.line(s, role, cls, grab).setAttribute("d", d);
    for (const [role, p] of s.paths) if (!(role in lines)) p.setAttribute("d", "");
  }
  /** a circle in the model (centre, axis, radius) as a path on screen, from angle a0 to a1 (degrees) on the basis e0, e1 */
  private circle(c: THREE.Vector3, e0: THREE.Vector3, e1: THREE.Vector3, r: number, a0 = 0, a1 = 360, n = 64): Pt[] {
    const out: Pt[] = [];
    const steps = Math.max(2, Math.ceil((n * Math.abs(a1 - a0)) / 360));
    for (let i = 0; i <= steps; i++) {
      const t = ((a0 + ((a1 - a0) * i) / steps) * Math.PI) / 180;
      out.push(this.S(c.clone().addScaledVector(e0, r * Math.cos(t)).addScaledVector(e1, r * Math.sin(t))));
    }
    return out;
  }
  private basis(n: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
    const a = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const e0 = new THREE.Vector3().crossVectors(n, a).normalize();
    return [e0, new THREE.Vector3().crossVectors(n, e0).normalize()];
  }

  /** what a handle draws on the model besides its grip: the ring, the band, the rounding… (as its value is now) */
  private drawDeco(s: Shown) {
    const h = s.h, L = h.look;
    if (!L) return; // (an arrow: just its leader, drawn with it)
    if (!this.enabled || (s.kind === "knob" && !s.grip)) { s.deco.style.display = "none"; return; }
    s.deco.style.display = "";
    if (s.deco.dataset.owner !== s.id) s.deco.dataset.owner = s.id;
    s.deco.classList.toggle("active", this.drag?.el === s.el);
    const v = this.live(h.key), dv = isFinite(v) ? v - h.value : 0;
    const R = touchR();
    switch (L.kind) {
      case "ring": {
        const c = v3(L.center).addScaledVector(v3(L.centerRate ?? [0, 0, 0]), dv);
        const n = L.screen ? this.toCam(c) : v3(L.normal).normalize();
        const r = Math.max(0, L.radius + h.rate * dv);
        const [e0, e1] = this.basis(n);
        const ring = this.circle(c, e0, e1, r);
        const d = r > 0 ? pts(ring) + "Z" : "";
        // the ring can be grabbed anywhere when it's big enough on screen that its band clears its middle
        const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
        const span = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        this.paint(s, { ring: ["ring-line", d], hit: ["ring-hit", span > R * 3.2 ? d : "", true] });
        this.line(s, "hit", "ring-hit", true).style.strokeWidth = String(Math.round(R * 1.1));
        break;
      }
      case "band": {
        const off = this.live("offset"), len = this.live("length");
        const dir = v3(L.dir).normalize(), loc = v3(L.loc);
        const zNear = L.zEnd - (isFinite(off) ? off : 0), zFar = zNear - (isFinite(len) ? len : L.zEnd - L.zMin);
        const cN = loc.clone().addScaledVector(dir, zNear), cF = loc.clone().addScaledVector(dir, zFar), cM = cN.clone().lerp(cF, 0.5);
        if (L.part === "tooth") {
          // a notch in the shaft's outline, as deep as the knurl (never thinner on screen than a few pixels)
          const gp = s.grip; if (!gp) { this.paint(s, {}); break; }
          const e = gp.out.clone(), depth = this.live("depth"), mpp = this.mmPerPx(cM);
          const tip = cM.clone().addScaledVector(e, L.radius - depth), w = Math.max(depth * 0.7, mpp * 5);
          const a = cM.clone().addScaledVector(e, L.radius).addScaledVector(dir, w), b = cM.clone().addScaledVector(e, L.radius).addScaledVector(dir, -w);
          this.paint(s, { notch: ["tooth", pts([this.S(a), this.S(tip), this.S(b)]) + "Z"] });
          break;
        }
        if (L.part !== "body") { this.paint(s, {}); break; }
        // the band: its two end rings (dashed where they go round the back), its outline, the knurl or the thread
        // across its visible side, a light fill — and that fill is what you drag to slide it
        const toCam = this.toCam(cM);
        let s0 = new THREE.Vector3().crossVectors(dir, toCam);
        if (s0.length() < 0.1) s0 = this.basis(dir)[0]; s0.normalize();
        const f0 = new THREE.Vector3().crossVectors(s0, dir).normalize(); // towards you, across the shaft
        // (the side you see: the front of a shaft, the far wall of a hole)
        const front = L.internal ? f0.clone().negate() : f0;
        const R0 = L.radius;
        const half = (c: THREE.Vector3, a0: number, a1: number) => this.circle(c, s0, front, R0, a0, a1, 48);
        const nearF = half(cN, 0, 180), farF = half(cF, 180, 0);
        const nearB = half(cN, 180, 360), farB = half(cF, 180, 360);
        const fill = pts([...nearF, ...farF]) + "Z";
        // the texture: lines on the visible side, spaced at the pitch (thinned out when that's too many to read).
        // Angles φ go round the axis from xA towards yA = dir × xA — the frame the engine places the thread in — so
        // the helix turns the way the real one does (right-hand unless it's a left-hand thread) and starts where it does.
        const lines: string[] = [];
        const span = zNear - zFar, circ = 2 * Math.PI * R0;
        let xA = L.xDir ? v3(L.xDir) : this.basis(dir)[0];
        xA.addScaledVector(dir, -xA.dot(dir));
        if (xA.length() < 1e-9) xA = this.basis(dir)[0];
        xA.normalize();
        const yA = new THREE.Vector3().crossVectors(dir, xA).normalize();
        const fA = Math.atan2(front.dot(yA), front.dot(xA)); // the middle of the side you see
        const VIS = Math.PI / 2 - Math.asin(0.04), TAU = 2 * Math.PI;
        const at = (z: number, phi: number) =>
          this.S(loc.clone().addScaledVector(dir, z).addScaledVector(xA, R0 * Math.cos(phi)).addScaledVector(yA, R0 * Math.sin(phi)));
        /** a line on the shaft, φ = φ0 + k·(z − zFar): just its visible pieces (every `every`-th one), each sampled
         *  finely enough to stay a curve however many turns the band has */
        const draw = (phi0: number, k: number, every = 1) => {
          if (Math.abs(k * span) < 1e-9) {
            if (Math.cos(phi0 - fA) > 0.04) lines.push(pts([at(zFar, phi0), at(zNear, phi0)]));
            return;
          }
          const p1 = phi0 + k * span, lo = Math.min(phi0, p1), hi = Math.max(phi0, p1);
          const m0 = Math.floor((lo - fA - VIS) / TAU), m1 = Math.ceil((hi - fA + VIS) / TAU);
          for (let m = m0; m <= m1; m++) {
            if (((m % every) + every) % every) continue;
            const a = Math.max(lo, fA - VIS + TAU * m), b = Math.min(hi, fA + VIS + TAU * m);
            if (!(b > a)) continue;
            const n = Math.max(2, Math.ceil((b - a) / 0.08)), seg: Pt[] = [];
            for (let i = 0; i <= n; i++) {
              const phi = a + ((b - a) * i) / n;
              seg.push(at(zFar + (phi - phi0) / k, phi));
            }
            lines.push(pts(seg));
          }
        };
        if (span > 1e-6 && R0 > 1e-6 && L.pitch > 0) {
          if (L.texture === "helix") {
            // a thread: the helix, one line a turn (every few turns when they're too close to read)
            const turns = span / L.pitch, every = Math.max(1, Math.ceil(turns / 24));
            draw(0, ((L.leftHand ? -1 : 1) * TAU) / L.pitch, every);
          } else {
            const count = Math.max(4, Math.round(circ / L.pitch)), every = Math.max(1, Math.ceil(count / 28));
            const tan = Math.tan((Math.max(5, Math.min(75, L.angle || 30)) * Math.PI) / 180) / R0;
            for (let j = 0; j < count; j += every) {
              const th0 = (TAU * j) / count;
              if (L.texture === "straight") draw(th0, 0);
              else { draw(th0, tan); draw(th0, -tan); }
            }
          }
        }
        const sil = pts([nearF[0], farF[farF.length - 1]]) + pts([nearF[nearF.length - 1], farF[0]]);
        const still = !!L.still;
        this.paint(s, {
          fill: ["band-fill" + (still ? "" : " slide"), fill, !still],
          tex: ["band-tex", lines.join("")],
          back: ["band-back", pts(nearB) + pts(farB)],
          ends: ["band-end", pts([...half(cN, 0, 180)]) + pts([...half(cF, 0, 180)]) + sil],
        });
        break;
      }
      case "profile": {
        // the rounding (or bevel) across the corner, and the sharp corner it replaces, dashed
        const m = v3(L.m), u1 = v3(L.u1).normalize(), u2 = v3(L.u2).normalize();
        const alpha = Math.acos(Math.max(-1, Math.min(1, u1.dot(u2))));
        const r = Math.max(0, v);
        const t = L.bevel ? r : r / Math.tan(alpha / 2);
        const T1 = m.clone().addScaledVector(u1, t), T2 = m.clone().addScaledVector(u2, t);
        let curve: Pt[];
        if (L.bevel || r <= 0) curve = [this.S(T1), this.S(T2)];
        else {
          const bis = u1.clone().add(u2).normalize(), C = m.clone().addScaledVector(bis, r / Math.sin(alpha / 2));
          const a = T1.clone().sub(C).normalize(), b = T2.clone().sub(C).normalize();
          const ang = Math.acos(Math.max(-1, Math.min(1, a.dot(b))));
          const ax = new THREE.Vector3().crossVectors(a, b).normalize();
          curve = [];
          for (let i = 0; i <= 24; i++) curve.push(this.S(C.clone().add(a.clone().applyAxisAngle(ax, (ang * i) / 24).multiplyScalar(r))));
        }
        this.paint(s, { legs: ["profile-legs", pts([this.S(T1), this.S(m), this.S(T2)])], curve: ["profile-line", pts(curve)] });
        break;
      }
      case "tab": {
        // the plane itself is drawn by the tool (its guide); a plane of its own (the section view) is drawn here
        if (L.outline) {
          const c = this.posOf(h).at, u = v3(L.u).normalize(), w = v3(L.v).normalize(), hs = L.size / 2;
          const cs = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => this.S(c.clone().addScaledVector(u, a * hs).addScaledVector(w, b * hs)));
          this.paint(s, { plane: ["tab-plane", pts(cs) + "Z"] });
        } else this.paint(s, {});
        break;
      }
      case "caliper": {
        // two jaws standing out of the opening, joined at the top: the outer one on the outside of the wall, the
        // inner one (the grip) where the wall ends; a line between their feet is the thickness
        const gp = s.grip; if (!gp) { this.paint(s, {}); break; }
        const m = this.S(v3(L.m)), inner: Pt = [gp.x, gp.y], k: Pt = [gp.kx, gp.ky];
        const up: Pt = [k[0] - inner[0], k[1] - inner[1]], mt: Pt = [m[0] + up[0], m[1] + up[1]];
        this.paint(s, { jaws: ["caliper-jaw", pts([m, mt, k]) + pts([inner, k])], gap: ["caliper-gap", pts([m, inner])] });
        break;
      }
      case "arc": {
        // the sweep, from where the value is `zero` round to the grip (and its radius out to each end, dashed)
        if (!h.turn) { this.paint(s, {}); break; }
        const c = v3(h.turn.center), a = v3(h.turn.axis).normalize();
        const at = this.posOf(h).at;
        const rv = at.clone().sub(c); const along = rv.dot(a); rv.addScaledVector(a, -along);
        const r = rv.length(); if (!(r > 1e-9)) { this.paint(s, {}); break; }
        const hub = c.clone().addScaledVector(a, along);
        const sweep = ((isFinite(v) ? v : h.value) - L.zero) * h.rate;
        const e0 = rv.clone().normalize().applyAxisAngle(a, (-sweep * Math.PI) / 180), e1 = new THREE.Vector3().crossVectors(a, e0).normalize();
        const arc = this.circle(hub, e0, e1, r, 0, sweep, Math.max(24, Math.abs(sweep) / 4));
        const lines: Record<string, [string, string, boolean?]> = { arc: ["arc-line", pts(arc)] };
        if (L.ring) lines.whole = ["arc-ghost", pts(this.circle(hub, e0, e1, r)) + "Z"];
        else lines.radii = ["arc-radii", pts([this.S(hub.clone().addScaledVector(e0, r)), this.S(hub), this.S(at)])];
        if (L.roof) {
          // a teardrop's roof: from where it leaves the hole on each side up to its point (or its flat top)
          const up = v3(L.roof.up).normalize(), side = new THREE.Vector3().crossVectors(a, up).normalize();
          const b = ((isFinite(v) ? v : h.value) * Math.PI) / 180, th = Math.PI / 2 - b;
          const P = (x: number, y: number) => this.S(hub.clone().addScaledVector(side, x).addScaledVector(up, y));
          const tx = r * Math.cos(th), ty = r * Math.sin(th);
          const roof = L.roof.flat ? [P(tx, ty), P((r - r * Math.sin(th)) / Math.cos(th), r), P(-(r - r * Math.sin(th)) / Math.cos(th), r), P(-tx, ty)] : [P(tx, ty), P(0, r / Math.sin(th)), P(-tx, ty)];
          lines.roof = ["arc-roof", pts(roof)];
        }
        this.paint(s, lines);
        break;
      }
      case "corner": {
        // the frame it grows (the letters' box, the bodies' box), scaled about the point it grows from
        const o = v3(L.origin), k = h.value !== 0 && isFinite(v) ? v / h.value : 1;
        const d = L.frame.map((ln) => pts(ln.map((p) => this.S(o.clone().add(v3(p).sub(o).multiplyScalar(k)))))).join("");
        this.paint(s, { frame: ["corner-frame", d] });
        break;
      }
      case "ghost": {
        // the row of copies: a line through them, a tick on each
        const from = v3(L.from), dir = v3(L.dir).normalize(), sp = isFinite(v) ? v : h.value;
        const ticks: string[] = [];
        const ps: Pt[] = [];
        for (let i = 0; i < L.n; i++) ps.push(this.S(from.clone().addScaledVector(dir, sp * i)));
        for (const p of ps.slice(0, -1)) ticks.push(`M${(p[0] - 4).toFixed(1)},${p[1].toFixed(1)}a4,4 0 1,0 8,0a4,4 0 1,0 -8,0`);
        this.paint(s, { row: ["ghost-line", pts([ps[0], ps[ps.length - 1]])], ticks: ["ghost-tick", ticks.join("")] });
        break;
      }
      default: this.paint(s, {});
    }
  }

  /**
   * How much of the arrow the model hides (sampled along it) → how far it fades; and the face its base stands on,
   * when that face is in plain view (for the shadow). An arrow that points into its own surface by design
   * (a fillet, a cut, a hole's depth) is judged by its base alone, so pointing inwards doesn't fade it.
   */
  private lookAt(s: Shown, at: THREE.Vector3, axis: THREE.Vector3, samples: THREE.Vector3[]) {
    const base = this.vp.sightLine(at);
    const onFace = base.hit && Math.abs(base.hit.distance - base.dist) <= Math.max(base.tol * 3, this.mmPerPx(at) * 3) ? base.hit : null;
    s.surface = onFace ? { p: onFace.point.clone(), n: onFace.normal.clone(), body: onFace.body, face: onFace.face } : null;
    const inward = !!onFace && axis.dot(onFace.normal) < -0.2;
    const pts = inward ? [samples[0]] : samples;
    let hidden = 0;
    for (const p of pts) {
      const sl = this.vp.sightLine(p);
      if (sl.hit && sl.hit.distance < sl.dist - sl.tol) hidden++;
    }
    s.opacity = 1 - (1 - MIN_OPACITY) * (hidden / pts.length);
  }

  /**
   * The arrow's shadow on the face its base stands on: every corner of the arrow's outline (as it stands in the
   * model) followed along the light until it meets that face's plane, and how strongly to show it. Rather than
   * popping off, it fades out as the face turns edge-on to you, as the light starts to glance across it, and as the
   * arrow tilts down into it. None when there's no face in plain view under the base, or the arrow points into the
   * face (cuts, fillets, hole depths).
   */
  private castShadow(s: Shown, outline: THREE.Vector3[], axis: THREE.Vector3, endOn: boolean): { pts: THREE.Vector3[]; strength: number } | null {
    const f = s.surface;
    if (!this.enabled || !f) return null;
    const toCam = this.vp.isOrtho ? this.vp.camera.getWorldDirection(new THREE.Vector3()).negate() : this.vp.camera.position.clone().sub(f.p).normalize();
    // strongest at an easy three-quarter view of the face; fading slowly away to nothing both as the face turns
    // edge-on and as you come round to looking straight down at it (where the shadow would sit right under the
    // arrow anyway, and its direction is undefined)
    const facing = f.n.dot(toCam);
    const strength = ease(0.03, 0.55, facing) * (1 - ease(0.72, 0.995, facing))
      * ease(0.02, 0.5, -this.lightAt(f.p).dot(f.n)) * (endOn ? 1 : ease(0.08, 0.6, axis.dot(f.n)));
    if (strength < 0.01) return null;
    const pts = outline.map((p) => {
      const light = this.lightAt(p), ln = Math.min(-0.05, light.dot(f.n));
      return p.clone().addScaledVector(light, Math.max(0, p.clone().sub(f.p).dot(f.n)) / -ln);
    });
    return { pts, strength };
  }
  /**
   * The sideways direction of a flat arrow standing along `axis`, turned about it to face `toward` as squarely as it
   * can. Looking (almost) straight along the axis that's undefined and would spin wildly as you orbit, so there it
   * eases over to your screen's sideways instead — steady, no flipping.
   */
  private squareOn(axis: THREE.Vector3, toward: THREE.Vector3): THREE.Vector3 {
    const side = new THREE.Vector3().crossVectors(axis, toward);
    const steady = new THREE.Vector3().setFromMatrixColumn(this.vp.camera.matrixWorld, 0);
    steady.addScaledVector(axis, -steady.dot(axis));
    if (steady.lengthSq() < 1e-8) steady.set(1, 0, 0).addScaledVector(axis, -axis.x);
    const w = 1 - ease(0.05, 0.35, side.length());
    side.normalize().multiplyScalar(1 - w).addScaledVector(steady.normalize(), w);
    if (side.lengthSq() < 1e-8) side.copy(steady);
    return side.normalize();
  }
  /** the open side of a handle's base (see Shown.side) */
  private openSide(at: THREE.Vector3, axis: THREE.Vector3, want: number): { sign: 1 | -1; lift: number; free: number } {
    const d = Math.max(this.mmPerPx(at) * 2, 1e-3);
    const back = axis.clone().negate();
    const openF = !this.vp.insideSolid(at.clone().addScaledVector(axis, d)), openB = !this.vp.insideSolid(at.clone().addScaledVector(axis, -d));
    // (how much room there is on a side: up to where it runs into material again — a bore's far wall, say)
    const room = (dir: THREE.Vector3) => this.vp.freeDistance(at, dir, d);
    if (openF && openB) {
      // open both ways (a point hanging in a hole's drill-point cone, say): the handle's own side if the arrow fits
      // there, else whichever side has more room
      const f = room(axis), b = room(back);
      return f >= want || f >= b ? { sign: 1, lift: 0, free: f } : { sign: -1, lift: 0, free: b };
    }
    if (openF) return { sign: 1, lift: 0, free: room(axis) };
    if (openB) return { sign: -1, lift: 0, free: room(back) };
    // buried: slide out along the axis to where it leaves the part
    const exit = this.vp.exitDistance(at, axis);
    if (exit == null) return { sign: 1, lift: 0, free: Infinity };
    return { sign: 1, lift: exit, free: this.vp.freeDistance(at.clone().addScaledVector(axis, exit), axis, d) };
  }
  /** the way the arrows' light travels when it reaches a point in the model */
  private lightAt(p: THREE.Vector3): THREE.Vector3 {
    const cam = this.vp.camera;
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).normalize();
    if (this.vp.isOrtho) return cam.getWorldDirection(new THREE.Vector3()).addScaledVector(up, -FLASH_RISE).normalize();
    const from = cam.position.clone().addScaledVector(up, cam.position.distanceTo(p) * FLASH_RISE);
    return p.clone().sub(from).normalize();
  }
  /** how much of a shadow you can see — not hidden behind another part of the model (corners and middle sampled) */
  private coverage(shadow: THREE.Vector3[]): number {
    const mid = shadow.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / shadow.length);
    const ps = [...shadow, mid];
    let ok = 0;
    for (const p of ps) {
      const sl = this.vp.sightLine(p);
      if (!sl.hit || sl.hit.distance >= sl.dist - Math.max(sl.tol * 3, this.mmPerPx(p) * 2)) ok++;
    }
    return ok / ps.length;
  }
  private drawShadow(s: Shown, shadow: { pts: THREE.Vector3[]; strength: number } | null, op: number) {
    const f = s.surface;
    const clip = shadow && f ? this.vp.faceOnScreen(f.body, f.face) : "";
    if (!shadow || !clip || s.cover <= 0.05) { s.sh.style.display = "none"; return; }
    s.clip.setAttribute("d", clip);
    const ps = shadow.pts.map((p) => this.vp.worldToScreen(p.toArray() as Vec3));
    s.sh.setAttribute("d", "M" + ps.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join("L") + "Z");
    // partly behind another part of the model: fade rather than paint over it
    s.sh.style.opacity = (ease(0.05, 1, s.cover) * op * shadow.strength).toFixed(2);
    s.sh.style.display = "";
  }

  // ------------------------------------------------------------------ dragging
  private ray(e: PointerEvent): THREE.Ray {
    const r = this.vp.el.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.vp.camera);
    return rc.ray;
  }
  /** line parameter along `axis` through `at` closest to the ray (null when the line runs along the view) */
  private lineParam(at: THREE.Vector3, axis: THREE.Vector3, ray: THREE.Ray): number | null {
    const w0 = at.clone().sub(ray.origin);
    const b = axis.dot(ray.direction), d = axis.dot(w0), e = ray.direction.dot(w0);
    const den = 1 - b * b;
    if (den < 0.06) return null;
    return (b * e - d) / den;
  }
  private planeAngle(h: HandleGeom, ray: THREE.Ray): number | null {
    const c = v3(h.turn!.center), a = v3(h.turn!.axis).normalize();
    const pl = new THREE.Plane().setFromNormalAndCoplanarPoint(a, c);
    if (Math.abs(ray.direction.dot(a)) < 0.12) return null;
    const p = ray.intersectPlane(pl, new THREE.Vector3()); if (!p) return null;
    const r0 = v3(h.at).sub(c); r0.addScaledVector(a, -r0.dot(a));
    const r1 = p.sub(c);
    if (r1.length() < 1e-6 || r0.length() < 1e-6) return null;
    const ang = Math.atan2(a.dot(new THREE.Vector3().crossVectors(r0, r1)), r0.dot(r1));
    return (ang * 180) / Math.PI;
  }

  /**
   * The handle a drag works on: an arrow's own; a knob's, as it stands where its knob is (round a ring, on the side
   * it's showing); a ring grabbed anywhere along it, straight out from the middle through where it was grabbed.
   */
  private dragHandle(s: Shown, e: PointerEvent, onShape: boolean): HandleGeom {
    const h = s.h, L = h.look;
    if (onShape && L?.kind === "ring") {
      const dv = this.live(h.key) - h.value;
      const c = v3(L.center).addScaledVector(v3(L.centerRate ?? [0, 0, 0]), dv);
      const n = L.screen ? this.toCam(c) : v3(L.normal).normalize();
      const r = Math.max(0, L.radius + h.rate * dv);
      const ray = this.ray(e);
      let dir: THREE.Vector3 | null = null;
      if (Math.abs(ray.direction.dot(n)) > 0.15) {
        const p = ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, c), new THREE.Vector3());
        if (p) { dir = p.sub(c); dir.addScaledVector(n, -dir.dot(n)); }
      }
      if (!dir || dir.length() < 1e-9) {
        // seen nearly edge-on: the point of the ring nearest the finger on screen
        const [e0, e1] = this.basis(n), rr = this.vp.el.getBoundingClientRect(), fx = e.clientX - rr.left, fy = e.clientY - rr.top;
        let best = Infinity;
        for (let i = 0; i < 48; i++) { const t = (i / 48) * Math.PI * 2, d = e0.clone().multiplyScalar(Math.cos(t)).addScaledVector(e1, Math.sin(t)), q = this.S(c.clone().addScaledVector(d, r)); const dd = Math.hypot(q[0] - fx, q[1] - fy); if (dd < best) { best = dd; dir = d; } }
      }
      const ed = dir!.normalize();
      return { ...h, at: c.clone().addScaledVector(ed, r).toArray() as Vec3, axis: ed.toArray() as Vec3, rate: h.rate + (L.centerRate ? ed.dot(v3(L.centerRate)) : 0) };
    }
    if (s.kind === "knob" && s.grip) {
      const g = s.grip;
      const hd: HandleGeom = { ...h, at: g.at.toArray() as Vec3, axis: g.axis.toArray() as Vec3, rate: g.rate };
      // (a turn keeps its own centre and axis; its grip only says where along the turn it is)
      return hd;
    }
    if (s.kind === "deco" && L?.kind === "band") {
      // the band itself: slid along the shaft
      return h;
    }
    return h;
  }

  private down(e: PointerEvent, el: SVGGElement, onShape = false) {
    if (!e.isPrimary || this.drag) return;
    const s = this.shown.find((x) => x.el === el); if (!s) return;
    e.preventDefault(); e.stopPropagation();
    capture(e.currentTarget as Element, e.pointerId);
    const h = this.dragHandle(s, e, onShape);
    const ray = this.ray(e);
    const t0 = h.turn ? 0 : this.lineParam(v3(h.at), v3(h.axis), ray) ?? 0;
    const a0 = h.turn ? this.planeAngle(h, ray) ?? 0 : 0;
    const r = this.vp.el.getBoundingClientRect();
    this.drag = { h, id: e.pointerId, v0: h.value, value: h.value, t0, ang: 0, last: a0, sx: e.clientX, sy: e.clientY, px: e.clientX - r.left, py: e.clientY - r.top, moved: false, el };
    this.bubble.textContent = (h.prefix ?? "") + this.ev.format(h, h.value);
    // with a mouse the value's tag is right there by the arrow; a finger covers it, so a bubble shows it above
    this.bubble.classList.toggle("on", e.pointerType !== "mouse");
    this.bubble.dataset.touch = String(e.pointerType !== "mouse");
    this.vp.requestRender();
  }

  private move(e: PointerEvent) {
    const d = this.drag; if (!d || e.pointerId !== d.id || d.repeat !== undefined || d.h.look?.kind === "count") return;
    e.preventDefault();
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < (e.pointerType === "mouse" ? 2 : 5)) return;
    d.moved = true;
    const rr = this.vp.el.getBoundingClientRect();
    d.px = e.clientX - rr.left; d.py = e.clientY - rr.top;
    const h = d.h, ray = this.ray(e);
    let raw: number;
    if (h.turn) {
      const a = this.planeAngle(h, ray);
      if (a == null) {
        raw = d.v0 + (d.sy - e.clientY) * 0.5 / h.rate; // looking edge-on at the turn: drag up/down instead
      } else {
        let da = a - d.last; if (da > 180) da -= 360; if (da < -180) da += 360;
        d.ang += da; d.last = a;
        raw = d.v0 + d.ang / h.rate;
      }
    } else {
      const at = v3(h.at), axis = v3(h.axis);
      const t = this.lineParam(at, axis, ray);
      if (t == null) {
        // the arrow points along the view: drag up/down instead (up = the way it points... towards you)
        raw = d.v0 + ((d.sy - e.clientY) * this.mmPerPx(at)) / h.rate;
      } else raw = d.v0 + (t - d.t0) / h.rate;
    }
    d.value = this.snap(h, raw, e.shiftKey);
    this.bubble.textContent = (h.prefix ?? "") + this.ev.format(h, d.value);
    this.ev.change(h, d.value);
    this.vp.requestRender();
  }

  private snap(h: HandleGeom, raw: number, fine: boolean): number {
    const st = this.ev.step(h, this.mmPerPx(v3(h.at)) / Math.max(0.05, Math.abs(h.rate)), fine);
    const res = h.unit === "angle" ? 0.1 : h.unit === "factor" ? 0.001 : 0.001; // with snapping off: just tidy the number
    let v = st > 0 ? Math.round(raw / st) * st : Math.round(raw / res) * res;
    if (h.min != null) v = Math.max(h.min, v);
    if (h.max != null) v = Math.min(h.max, v);
    const gap = st > 0 ? st : res * 10;
    if (h.nonZero && Math.abs(v) < gap / 2) v = raw >= 0 ? gap : -gap;
    return +v.toFixed(6);
  }

  private up(e: PointerEvent, cancel = false) {
    const d = this.drag; if (!d || e.pointerId !== d.id || d.h.look?.kind === "count") return;
    try { (e.currentTarget as Element).releasePointerCapture?.(e.pointerId); } catch { /* */ }
    this.drag = null;
    this.bubble.classList.remove("on");
    this.rebuild();
    this.ev.end(d.h, cancel ? d.v0 : d.value, d.moved && !cancel);
  }

  /** the value bubble: beside the mouse pointer, or well above a finger so it isn't covered */
  private placeBubble() {
    const d = this.drag!;
    if (d.h.look?.kind === "count") return;
    const touch = this.bubble.dataset.touch === "true";
    const x = touch ? d.px : d.px + 22, y = touch ? d.py - 70 : d.py - 26;
    this.bubble.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px) translate(${touch ? "-50%" : "0"}, -50%)`;
  }
}
