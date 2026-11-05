// Drag arrows over the 3D view for the feature being edited: grab one and pull to change a size, then type
// the exact value. Drawn as an SVG layer on top of the canvas so they stay crisp, sit above the model, and get
// their own pointer events (a drag on an arrow never orbits the camera).
import * as THREE from "three";
import { placePill } from "./pills";
import { rectAt, touchR, worst, type Foot, type Pt } from "./controls";
import type { HandleGeom } from "../kernel/handles";
import type { Vec3 } from "../core/types";
import type { Viewport } from "./viewport";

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
}

const v3 = (p: Vec3) => new THREE.Vector3(p[0], p[1], p[2]);
/** an arrow on screen: its handle, its element, its shadow, how faded it is and the face its base stands on */
interface Shown {
  h: HandleGeom; el: SVGGElement; sh: SVGPathElement; opacity: number;
  /** the arrow's outline, its (invisible) grab area and its seen-from-behind dot */
  path: SVGPathElement; hit: SVGPathElement; dot: SVGCircleElement;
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
  /** the value tag beside the arrowhead (tap it to type the number) */
  pill: HTMLElement;
  /** who it is in the frame's layout (controls.ts), and where the layout put it: `e` px further out along its line,
   *  or (seen end-on) moved by `d` */
  id: string;
  slide: { e: number; d: Pt };
  /** where it's drawn: gliding to `slide` over a few frames (null: not drawn yet, so it starts there) */
  shownSlide: { e: number; d: Pt } | null;
  /** the line back to where it acts, and a small mark there, when the layout has slid it out */
  leader: SVGPathElement; anchor: SVGCircleElement;
}
/** an arrow as it would stand by itself this frame (before the layout) */
interface Geo {
  s: Shown; pos: { at: THREE.Vector3; axis: THREE.Vector3 }; axis: THREE.Vector3; at: THREE.Vector3;
  /** its anchor on screen, mm per pixel there, the air under its tail (mm), how much of its length fits */
  x: number; y: number; mpp: number; gapMm: number; fit: number;
  /** its tail on screen, its direction there (unit), its length there (px), and screen px per mm along its line */
  A: Pt; u: Pt; pl: number; k: number;
}
const sameHandle = (a: HandleGeom, b: HandleGeom) => a.key === b.key && (a.group ?? "") === (b.group ?? "") && Math.abs(a.axis[0] - b.axis[0]) + Math.abs(a.axis[1] - b.axis[1]) + Math.abs(a.axis[2] - b.axis[2]) < 0.2;

export class HandleLayer {
  private svg: SVGSVGElement;
  private bubble: HTMLElement;
  private all: HandleGeom[] = [];
  private shown: Shown[] = [];
  private shadows: SVGGElement;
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
    this.svg.append(this.shadows);
    this.bubble = document.createElement("div");
    this.bubble.className = "vp-handle-val";
    vp.el.append(this.svg, this.bubble);
  }

  get dragging() { return !!this.drag; }
  /** anything on the model just now */
  get active() { return this.shown.length > 0; }
  /** the fields that have an arrow on the model */
  keys(): Set<string> { return new Set(this.all.map((h) => h.key)); }
  /** the fields with an arrow showing, in order (Next on the keypad steps through them) */
  order(): string[] { return this.enabled ? [...new Set(this.shown.filter((s) => s.pill.style.display !== "none").map((s) => s.h.key))] : []; }
  /** where a field's arrow is (the first shown for it) */
  geom(key: string): HandleGeom | null { return this.shown.find((s) => s.h.key === key)?.h ?? null; }
  /** type a field's value, as if its tag had been tapped */
  editKey(key: string): boolean {
    const s = this.shown.find((x) => x.h.key === key); if (!s || !this.ev.edit) return false;
    this.ev.edit(s.h, s.pill.getBoundingClientRect());
    return true;
  }

  set(hs: HandleGeom[]) {
    this.all = hs;
    this.rebuild();
  }
  clear() { this.drag = null; this.editing = null; this.bubble.classList.remove("on"); this.set([]); }
  /** show what's being typed for a value in its tag (null: back to the value) */
  setEditing(key: string | null, text = "") { this.editing = key ? { key, text } : null; this.vp.requestRender(); }

  /**
   * One handle per group: of the alternatives, the one that lies most side-on to you — the longest on screen, and
   * the easiest to drag along (an arrow pointing at you hardly moves under the finger) — and, between equals (a box's
   * two opposite faces), the one on the side facing you. The one showing keeps its place until another is clearly
   * better, so orbiting doesn't flick it from side to side.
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
      const toCam = ortho ? look.clone().negate() : cam.clone().sub(v3(h.at)).normalize();
      const side = new THREE.Vector3().crossVectors(v3(h.axis).normalize(), toCam).length();
      return side + 0.3 * f.dot(toCam) - (blocked(h) ? 0.8 : 0);
    };
    const showing = { has: (h: HandleGeom) => this.shown.some((s) => s.h === h || sameHandle(s.h, h)) };
    const groups = new Map<string, { h: HandleGeom; v: number }>();
    const out: HandleGeom[] = [];
    for (const h of this.all) {
      if (!h.group) { out.push(h); continue; }
      const cur = groups.get(h.group), v = score(h) + (showing.has(h) ? 0.08 : 0);
      if (!cur || v > cur.v + 1e-6) groups.set(h.group, { h, v });
    }
    return [...out, ...[...groups.values()].map((g) => g.h)];
  }

  private rebuild() {
    const want = this.drag ? [this.drag.h, ...this.choose().filter((h) => !(h.key === this.drag!.h.key && h.group === this.drag!.h.group))] : this.choose();
    // reuse elements where the same handle is still shown (keeps hover state and an in-progress drag alive)
    const next: Shown[] = [];
    const pool = [...this.shown];
    for (const h of want) {
      const i = pool.findIndex((s) => (this.drag && s.el === this.drag.el && h === this.drag.h) || sameHandle(s.h, h));
      if (i >= 0) { const s = pool.splice(i, 1)[0]; s.h = h; next.push(s); }
      else next.push(this.makeShown(h));
    }
    for (const s of pool) { s.el.remove(); s.sh.remove(); s.clip.parentElement?.remove(); s.pill.remove(); }
    this.seenAt = 0; // look again straight away
    this.shown = next;
    this.vp.requestRender();
  }

  private makeShown(h: HandleGeom): Shown {
    const sh = document.createElementNS(SVGNS, "path") as SVGPathElement;
    sh.setAttribute("class", "vp-handle-shadow");
    const cp = document.createElementNS(SVGNS, "clipPath"), clip = document.createElementNS(SVGNS, "path") as SVGPathElement;
    cp.id = `dc-shadow-clip-${++clipIds}`;
    cp.append(clip);
    sh.setAttribute("clip-path", `url(#${cp.id})`);
    this.shadows.append(cp, sh);
    const el = this.makeEl(h);
    const pill = document.createElement("button");
    pill.className = "vp-pill";
    pill.type = "button";
    pill.addEventListener("pointerdown", (e) => e.stopPropagation());
    pill.addEventListener("click", (e) => {
      e.stopPropagation();
      const s = this.shown.find((x) => x.pill === pill);
      if (s && !this.drag) this.ev.edit?.(s.h, pill.getBoundingClientRect());
    });
    this.vp.el.append(pill);
    return { h, el, sh, opacity: 1, surface: null, cover: 0, clip, path: el.querySelector(".arrow")!, hit: el.querySelector(".hit")!, dot: el.querySelector(".end-on")!, side: null, pending: null, lastAxis: null, pill,
      id: `h${++handleIds}`, slide: { e: 0, d: [0, 0] }, shownSlide: null, leader: el.querySelector(".leader")!, anchor: el.querySelector(".anchor")! };
  }
  private makeEl(h: HandleGeom): SVGGElement {
    const g = document.createElementNS(SVGNS, "g") as SVGGElement;
    g.setAttribute("class", "vp-handle");
    const leader = document.createElementNS(SVGNS, "path");
    leader.setAttribute("class", "leader");
    const anchor = document.createElementNS(SVGNS, "circle");
    anchor.setAttribute("class", "anchor"); anchor.setAttribute("r", "3.5");
    // (a finger-wide band along the arrow: see draw())
    const hit = document.createElementNS(SVGNS, "path");
    hit.setAttribute("class", "hit");
    const dot = document.createElementNS(SVGNS, "circle");
    dot.setAttribute("class", "end-on"); dot.setAttribute("cx", "0"); dot.setAttribute("cy", "0"); dot.setAttribute("r", "11");
    const path = document.createElementNS(SVGNS, "path");
    path.setAttribute("class", "arrow");
    if (h.color) { path.style.fill = h.color; leader.style.stroke = h.color; anchor.style.fill = h.color; }
    g.append(leader, anchor, hit, dot, path);
    g.addEventListener("pointerdown", (e) => this.down(e, g));
    g.addEventListener("pointermove", (e) => this.move(e));
    g.addEventListener("pointerup", (e) => this.up(e));
    g.addEventListener("pointercancel", (e) => this.up(e, true));
    g.addEventListener("wheel", (e) => { e.preventDefault(); this.vp.canvas.dispatchEvent(new WheelEvent("wheel", e)); }, { passive: false });
    g.addEventListener("contextmenu", (e) => e.preventDefault());
    this.svg.append(g);
    return g;
  }

  /** where a handle currently is (while dragging: where the drag has moved it) */
  private posOf(h: HandleGeom): { at: THREE.Vector3; axis: THREE.Vector3 } {
    const d = this.drag && this.drag.h === h ? this.drag : null;
    let at = v3(h.at), axis = v3(h.axis);
    if (d) {
      const dv = d.value - d.v0;
      if (h.turn) {
        const c = v3(h.turn.center), a = v3(h.turn.axis).normalize();
        const q = new THREE.Quaternion().setFromAxisAngle(a, (dv * h.rate * Math.PI) / 180);
        at = at.sub(c).applyQuaternion(q).add(c);
        axis = axis.applyQuaternion(q);
        if (Math.sign(d.value) !== Math.sign(d.v0) && d.v0 !== 0) axis.negate();
      } else {
        at.addScaledVector(axis, h.rate * dv);
        if (h.rate * dv !== 0 && Math.sign(d.v0) !== Math.sign(d.value) && d.v0 !== 0 && h.nonZero) axis.negate();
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
    // 1 — where each arrow would stand by itself
    const geos: Geo[] = [];
    for (const s of this.shown) {
      const pos = this.posOf(s.h);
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
      if (!this.enabled || ndc.z > 1 || ndc.z < -1) { s.el.style.display = "none"; s.sh.style.display = "none"; s.pill.style.display = "none"; continue; }
      s.el.style.display = "";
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
      geos.push({ s, pos, axis, at, x, y, mpp, gapMm, fit, A, u: pl > 1e-3 ? [(T[0] - A[0]) / pl, (T[1] - A[1]) / pl] : [0, -1], pl, k });
    }
    // 2 — laid out together, clear of the move dot and of each other (see controls.ts)
    this.layout(geos, W, H);
    // 3 — drawn where the layout put them
    for (const g of geos) this.draw(g, look, W, H);
    if (this.drag) this.placeBubble();
  }

  /**
   * Where each arrow goes so that none of them sits on another control: an arrow slides further out along its own
   * line (where its drag runs, so dragging still follows the finger exactly) until it and its tag are clear of the
   * move dot and of the arrows and tags placed before it; one seen end-on (a dot) steps aside instead. A slid arrow
   * gets a leader back to where it acts. While a drag is on, nothing moves (things jumping under the finger would be
   * worse than a little crowding), and an arrow only moves back in when there's clearly room again.
   */
  private layout(geos: Geo[], W: number, H: number) {
    const room = this.vp.room, R = touchR();
    const top = (parseFloat(getComputedStyle(document.body).getPropertyValue("--banner-h")) || 0) * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui")) || 1);
    // (the buttons and panels over the view count too: an arrow under the Parameters sheet can't be reached)
    const placed = [...room.chrome, ...room.feet];
    const off = (p: Pt) => Math.max(0, 8 - p[0], p[0] - (W - 8), top + 8 - p[1], p[1] - (H - 8)); // off the screen by
    for (const g of geos) {
      const s = g.s, own = s.id;
      const tw = (s.pill.offsetWidth || 56) + 6, th = (s.pill.offsetHeight || 30) + 6;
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
      // (worse than clear: overlapping another control, or running off the screen)
      const cost = (f: Foot[]) => {
        const out = Math.max(0, ...f.map((x) => x.k === "rect" ? Math.max(off([x.l, x.t]), off([x.r, x.b])) : x.k === "cap" ? Math.max(off(x.b), off(x.a)) : off(x.c)));
        return Math.max(worst(f, placed, 2), out > 0 ? out : -1e9);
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

  /** an arrow, its leader, its tag and its shadow, where the layout put it */
  private draw(g: Geo, look: boolean, W: number, H: number) {
    const { s, axis, at, x, y, mpp, gapMm, fit } = g;
    const short = g.pl < 14;
    // where the layout put it — gliding there rather than jumping, when it moves out of another's way
    const to = s.slide, was = s.shownSlide ?? to;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const glide = (a: number, b: number) => (still || Math.abs(b - a) < 0.6 ? b : a + (b - a) * 0.35);
    const sl = { e: glide(was.e, to.e), d: [glide(was.d[0], to.d[0]), glide(was.d[1], to.d[1])] as Pt };
    s.shownSlide = sl;
    if (sl.e !== to.e || sl.d[0] !== to.d[0] || sl.d[1] !== to.d[1]) this.vp.requestRender();
    // slid out along its line: how far that is in the model; and moved aside on screen (a dot, or no room on its line)
    const extra = !short && g.k > 1e-6 ? sl.e / g.k : 0;
    const shift: Pt = sl.d;
    const cam = this.vp.camera;
    const toCam = this.vp.isOrtho ? cam.getWorldDirection(new THREE.Vector3()).negate() : cam.position.clone().sub(at).normalize();
    // it points in at its surface (still standing off it, in the open) when its handle's direction runs into the
    // material — fillets, chamfers, cuts, hole depths — and for any negative value, which is also drawn in red
    const negv = (this.drag?.el === s.el ? this.drag.value : s.h.value) < 0;
    s.el.classList.toggle("neg", negv);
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
    // slid out of the crowd: a leader back to where it acts
    const led = extra > 0 || Math.hypot(shift[0], shift[1]) > 1;
    if (led) {
      const from: Pt = [x, y], to: Pt = endOn || short ? [dx, dy] : (inward ? [A[0] + ux * LEN, A[1] + uy * LEN] : [A[0], A[1]]);
      // (an arrow pointing in has its head at the near end: the leader runs to its tip, along its line)
      const near: Pt = endOn || short ? to : [A[0], A[1]];
      s.leader.setAttribute("d", `M${from[0].toFixed(1)},${from[1].toFixed(1)}L${near[0].toFixed(1)},${near[1].toFixed(1)}`);
      s.anchor.setAttribute("cx", from[0].toFixed(1)); s.anchor.setAttribute("cy", from[1].toFixed(1));
      void to;
    }
    s.leader.style.display = led ? "" : "none"; s.anchor.style.display = led ? "" : "none";
    s.el.classList.toggle("active", this.drag?.el === s.el);
    if (look) this.lookAt(s, at, axis, endOn ? [at] : [0, 0.25, 0.5, 0.75, 1].map((t) => tail3.clone().lerp(tip3, t)));
    const op = this.drag?.el === s.el ? Math.max(0.75, s.opacity) : s.opacity;
    s.el.style.opacity = (led ? Math.max(op, 0.85) : op).toFixed(2); // (out in the open, slid clear: always easy to see)
    // the value tag sits past the arrow's outer end, along it (beside it when the arrow points at you) — never
    // between the arrow and the surface, where a small part's other controls crowd
    {
      const outer = [A[0] + ux * LEN, A[1] + uy * LEN];
      let ex = ux * LEN, ey = uy * LEN;
      const dl = Math.hypot(ex, ey);
      let px: number, py: number;
      if (endOn || dl < 14) { px = dx + 30; py = dy - 26; }
      else { ex /= dl; ey /= dl; const tw = s.pill.offsetWidth || 56, th = s.pill.offsetHeight || 30; const r = 10 + Math.abs(ex) * tw / 2 + Math.abs(ey) * th / 2; px = outer[0] + ex * r; py = outer[1] + ey * r; }
      const ed = this.editing && this.editing.key === s.h.key ? this.editing : null;
      const v = this.drag?.el === s.el ? this.drag.value : s.h.value;
      const txt = ed ? (ed.text || "—") : (s.h.prefix ?? "") + this.ev.format(s.h, v);
      if (s.pill.textContent !== txt) s.pill.textContent = txt;
      s.pill.classList.toggle("editing", !!ed);
      s.pill.classList.toggle("neg", v < 0);
      s.pill.style.display = "";
      s.pill.style.opacity = Math.max(op, 0.9).toFixed(2); // (the arrow may fade inside the part; its value stays readable)
      if (s.pill.dataset.key !== s.h.key) s.pill.dataset.key = s.h.key;
      if (s.pill.dataset.owner !== s.id) s.pill.dataset.owner = s.id;
      placePill(s.pill, px, py, ed ? 3 : 1);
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
    const pts = [...shadow, mid];
    let ok = 0;
    for (const p of pts) {
      const sl = this.vp.sightLine(p);
      if (!sl.hit || sl.hit.distance >= sl.dist - Math.max(sl.tol * 3, this.mmPerPx(p) * 2)) ok++;
    }
    return ok / pts.length;
  }
  private drawShadow(s: Shown, shadow: { pts: THREE.Vector3[]; strength: number } | null, op: number) {
    const f = s.surface;
    const clip = shadow && f ? this.vp.faceOnScreen(f.body, f.face) : "";
    if (!shadow || !clip || s.cover <= 0.05) { s.sh.style.display = "none"; return; }
    s.clip.setAttribute("d", clip);
    const pts = shadow.pts.map((p) => this.vp.worldToScreen(p.toArray() as Vec3));
    s.sh.setAttribute("d", "M" + pts.map((q) => `${q[0].toFixed(1)},${q[1].toFixed(1)}`).join("L") + "Z");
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

  private down(e: PointerEvent, el: SVGGElement) {
    if (!e.isPrimary || this.drag) return;
    const s = this.shown.find((x) => x.el === el); if (!s) return;
    e.preventDefault(); e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const h = s.h;
    const ray = this.ray(e);
    const t0 = h.turn ? 0 : this.lineParam(v3(h.at), v3(h.axis), ray) ?? 0;
    const a0 = h.turn ? this.planeAngle(h, ray) ?? 0 : 0;
    const r = this.vp.el.getBoundingClientRect();
    this.drag = { h, id: e.pointerId, v0: h.value, value: h.value, t0, ang: 0, last: a0, sx: e.clientX, sy: e.clientY, px: e.clientX - r.left, py: e.clientY - r.top, moved: false, el };
    this.bubble.textContent = this.ev.format(h, h.value);
    // with a mouse the value's tag is right there by the arrow; a finger covers it, so a bubble shows it above
    this.bubble.classList.toggle("on", e.pointerType !== "mouse");
    this.bubble.dataset.touch = String(e.pointerType !== "mouse");
    this.vp.requestRender();
  }

  private move(e: PointerEvent) {
    const d = this.drag; if (!d || e.pointerId !== d.id) return;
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
    this.bubble.textContent = this.ev.format(h, d.value);
    this.ev.change(h, d.value);
    this.vp.requestRender();
  }

  private snap(h: HandleGeom, raw: number, fine: boolean): number {
    const st = this.ev.step(h, this.mmPerPx(v3(h.at)) / Math.max(0.05, Math.abs(h.rate)), fine);
    const res = h.unit === "angle" ? 0.1 : 0.001; // with snapping off: just tidy the number
    let v = st > 0 ? Math.round(raw / st) * st : Math.round(raw / res) * res;
    if (h.min != null) v = Math.max(h.min, v);
    if (h.max != null) v = Math.min(h.max, v);
    const gap = st > 0 ? st : res * 10;
    if (h.nonZero && Math.abs(v) < gap / 2) v = raw >= 0 ? gap : -gap;
    return +v.toFixed(6);
  }

  private up(e: PointerEvent, cancel = false) {
    const d = this.drag; if (!d || e.pointerId !== d.id) return;
    try { d.el.releasePointerCapture(e.pointerId); } catch { /* */ }
    this.drag = null;
    this.bubble.classList.remove("on");
    this.rebuild();
    this.ev.end(d.h, cancel ? d.v0 : d.value, d.moved && !cancel);
  }

  /** the value bubble: beside the mouse pointer, or well above a finger so it isn't covered */
  private placeBubble() {
    const d = this.drag!;
    const touch = this.bubble.dataset.touch === "true";
    const x = touch ? d.px : d.px + 22, y = touch ? d.py - 70 : d.py - 26;
    this.bubble.style.transform = `translate(${x.toFixed(0)}px, ${y.toFixed(0)}px) translate(${touch ? "-50%" : "0"}, -50%)`;
  }
}
