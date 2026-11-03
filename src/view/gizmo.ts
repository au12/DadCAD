// The position control: for anything the open tool places or moves (a shape, text, a gear, a hole, a Move), a dot
// at its middle with a close cluster of X / Y / Z arrows — each big enough for a thumb — and its values beside
// them, to tap and type. Drag an arrow to slide along it, drag the dot to slide freely across the plane it sits on.
// The small turn button swaps the arrows for one curved arrow round the dot: drag round and the arrow follows your
// finger, turning the thing with it.
// In Move the arrows are always out. In any other tool they wait behind the dot (a move icon) so the tool's own
// arrows have the room: tap the dot to bring them out — the tool's arrows step aside — and tap anywhere else to
// put them away again.
import { placePill } from "./pills";
import * as THREE from "three";
import type { GizmoGeom } from "../kernel/handles";
import type { Vec3 } from "../core/types";
import type { Viewport } from "./viewport";

const SVGNS = "http://www.w3.org/2000/svg";
/** screen pixels: where an arrow starts (from the dot), how long it is, the turning ring's radius */
const START = 24, LEN = 40, RING = 66, DOT = 17;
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
  a0: number; last: number; turned: number; // turning: angles (screen, degrees)
}

export class GizmoLayer {
  private svg: SVGSVGElement;
  private g: GizmoGeom | null = null;
  private drag: Drag | null = null;
  private turning = false;
  private editing: { key: string; text: string } | null = null;
  /** a tool other than Move: are the move arrows out? */
  private open = false;
  /** the tap that put them away (so it doesn't also do something else) */
  private dismissed: { id: number; at: number } | null = null;
  private els: {
    dot: SVGGElement; arrows: SVGGElement[]; ring: SVGGElement; ringPath: SVGPathElement; ringHit: SVGPathElement;
    pills: HTMLButtonElement[]; turnPill: HTMLButtonElement; turnBtn: HTMLButtonElement; axisBtns: HTMLElement;
  };

  constructor(private vp: Viewport, public ev: GizmoEvents) {
    const svg = this.svg = document.createElementNS(SVGNS, "svg") as SVGSVGElement;
    svg.setAttribute("class", "vp-gizmo");
    const mk = <T extends Element>(tag: string, cls: string, parent: Element = svg) => { const e = document.createElementNS(SVGNS, tag) as unknown as T; e.setAttribute("class", cls); parent.append(e as unknown as Node); return e; };
    const ring = mk<SVGGElement>("g", "gz-ring");
    const ringHit = mk<SVGPathElement>("path", "gz-ring-hit", ring);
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
    mk<SVGCircleElement>("circle", "gz-dot-c", dot).setAttribute("r", String(DOT));
    const ico = mk<SVGGElement>("g", "gz-dot-icon", dot);
    ico.setAttribute("transform", "scale(0.8) translate(-12 -12)");
    ico.innerHTML = MOVE_ICON;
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
    this.els = { dot, arrows, ring, ringPath, ringHit, pills, turnPill, turnBtn, axisBtns };
    // grabbing
    arrows.forEach((a, i) => this.grab(a, "axis", i));
    this.grab(dot, "free", 0);
    this.grab(ring, "turn", 0);
    pills.forEach((b, i) => b.addEventListener("click", (e) => { e.stopPropagation(); const ax = this.g?.axes[i]; if (ax && !this.drag) this.ev.edit(ax.key, false, b.getBoundingClientRect()); }));
    turnPill.addEventListener("click", (e) => { e.stopPropagation(); const r = this.g?.rotate; if (r && !this.drag) this.ev.edit(r.key, true, turnPill.getBoundingClientRect()); });
    // tapping anywhere else puts the move arrows away (not the keypad typing one of their values)
    document.addEventListener("pointerdown", (e) => {
      this.dismissed = null;
      if (!this.open || !this.g || this.g.primary) return;
      const t = e.target as Element | null;
      const E = this.els;
      if (t && (E.dot.contains(t) || E.ring.contains(t) || E.arrows.some((a) => a.contains(t)) || [...E.pills, E.turnPill, E.turnBtn, E.axisBtns].some((b) => b.contains(t)) || t.closest?.(".keypad"))) return;
      if (t && this.vp.el.contains(t)) this.dismissed = { id: e.pointerId, at: performance.now() };
      this.setOpen(false);
    }, true);
    this.syncMode();
  }

  get dragging() { return !!this.drag; }
  /** the move arrows are out in a tool that isn't Move (the tool's own arrows step aside meanwhile) */
  get isOpen() { return this.open; }
  /** was this tap the one that put the move arrows away? (then it shouldn't pick anything as well) */
  ateTap(e: PointerEvent): boolean {
    const d = this.dismissed; this.dismissed = null;
    return !!d && d.id === e.pointerId && performance.now() - d.at < 2000;
  }
  private setOpen(on: boolean) {
    if (this.open === on) return;
    this.open = on;
    if (!on) this.turning = false;
    this.syncMode();
    this.ev.open?.(on);
    this.vp.requestRender();
  }
  /** only the dot is showing (a tool that isn't Move, arrows put away) */
  private get folded() { return !!this.g && !this.g.primary && !this.open; }
  keys(): string[] { return this.g ? [...this.g.axes.map((a) => a.key), ...(this.g.rotate ? [this.g.rotate.key] : [])] : []; }

  set(g: GizmoGeom | null) {
    // mid-drag the preview catches up with the pointer: keep drawing from where the drag started
    if ((!g || g.primary) && this.open) { this.open = false; this.ev.open?.(false); }
    if (!g) this.turning = false;
    this.g = g;
    if (g && !g.rotate) this.turning = false;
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
    const E = this.els;
    E.dot.setAttribute("aria-label", folded ? "Move" : "Slide");
    E.turnBtn.style.display = on && !folded && this.g!.rotate ? "" : "none";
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
    const dirs = g.axes.map((a) => {
      const p = this.vp.worldToScreen(center.clone().addScaledVector(v3(a.dir), mpp * 40).toArray() as Vec3);
      const dx = p[0] - c[0], dy = p[1] - c[1], l = Math.hypot(dx, dy);
      return { ux: dx / (l || 1), uy: dy / (l || 1), pxPerMm: l / (mpp * 40), seen: l / 40 };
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
    const E = this.els;
    const center = this.centerNow()!;
    const ndc = center.clone().project(this.vp.camera);
    const off = ndc.z > 1 || ndc.z < -1;
    this.svg.style.visibility = off ? "hidden" : "";
    for (const el of [...E.pills, E.turnPill, E.turnBtn, E.axisBtns]) el.style.visibility = off ? "hidden" : "";
    if (off) return;
    const { c, dirs } = this.screen(g, center);
    const [cx, cy] = c;
    E.dot.setAttribute("transform", `translate(${cx.toFixed(1)} ${cy.toFixed(1)})`);
    E.dot.classList.toggle("active", this.drag?.kind === "free");
    if (this.folded) {
      // just the dot: the arrows, their values and the turn button wait until it's tapped
      for (const a of E.arrows) a.style.display = "none";
      for (const p of E.pills) p.style.display = "none";
      E.ring.style.display = "none";
      return;
    }
    // the arrows: a fixed size on screen, pointing the way their axis runs; one that points at you (or away) is
    // too foreshortened to drag along, so it bows out
    let sx = 0, sy = 0;
    E.arrows.forEach((a, i) => {
      const ax = g.axes[i], d = dirs[i];
      if (!ax || this.turning || d.seen < 0.22) { a.style.display = "none"; return; }
      a.style.display = "";
      a.classList.toggle("active", this.drag?.kind === "axis" && this.drag.i === i);
      const ang = (Math.atan2(d.uy, d.ux) * 180) / Math.PI;
      a.setAttribute("transform", `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${ang.toFixed(1)})`);
      (a.querySelector(".gz-shape") as SVGPathElement).setAttribute("d", ARROW(START, LEN));
      (a.querySelector(".gz-hit") as SVGCircleElement).setAttribute("cx", String(START + LEN / 2 + 2));
      a.style.opacity = d.seen < 0.45 ? String(0.4 + (d.seen - 0.22) / 0.23 * 0.6) : "1";
      sx += d.ux; sy += d.uy;
      // its value, just past the tip
      const p = E.pills[i];
      const ed = this.editing?.key === ax.key ? this.editing : null;
      const val = this.drag && ax.key in this.drag.vals ? this.drag.vals[ax.key] : ax.value;
      const txt = ed ? `${ax.label} ${ed.text || "—"}` : `${ax.label} ${this.ev.format(ax.key, val, false)}`;
      if (p.textContent !== txt) p.textContent = txt;
      p.classList.toggle("editing", !!ed);
      if (p.dataset.key !== ax.key) p.dataset.key = ax.key;
      p.style.setProperty("--c", COLORS[ax.label]);
      const tw = p.offsetWidth || 60, th = p.offsetHeight || 30;
      const r = START + LEN + 10 + Math.abs(d.ux) * tw / 2 + Math.abs(d.uy) * th / 2;
      placePill(p, cx + d.ux * r, cy + d.uy * r, ed ? 3 : 2);
    });
    E.pills.forEach((p, i) => { if (!g.axes[i] || this.turning || dirs[i]?.seen < 0.22) p.style.display = "none"; else p.style.display = ""; });
    // the turn button sits on the side away from the arrows
    let bx = -sx, by = -sy; const bl = Math.hypot(bx, by);
    if (bl < 0.3) { bx = -0.7; by = 0.7; } else { bx /= bl; by /= bl; }
    // (turning: down at the lower left, outside the ring, clear of the curved arrow's usual sweep)
    const tb = this.turning ? { x: cx - (RING + 28) * 0.72, y: cy + (RING + 28) * 0.72 } : { x: cx + bx * 52, y: cy + by * 52 };
    E.turnBtn.style.transform = `translate(${tb.x.toFixed(1)}px, ${tb.y.toFixed(1)}px) translate(-50%, -50%)`;
    E.axisBtns.style.transform = `translate(${tb.x.toFixed(1)}px, ${(tb.y + 30).toFixed(1)}px) translate(-50%, 0)`;
    // turning: one curved arrow round the dot — two-headed while waiting, then following the finger
    E.ring.style.display = this.turning ? "" : "none";
    if (this.turning && g.rotate) {
      const d = this.drag?.kind === "turn" ? this.drag : null;
      E.ringHit.setAttribute("d", circle(cx, cy, RING));
      let a0: number, a1: number;
      if (d && d.moved) { a0 = d.a0; a1 = d.a0 + d.turned; }
      else { a0 = -125; a1 = -55; }
      E.ringPath.setAttribute("d", arcArrow(cx, cy, RING, a0, a1, !(d && d.moved)));
      const shown = d ? d.vals[g.rotate.key] ?? g.rotate.value : g.rotate.value;
      const ed = this.editing?.key === g.rotate.key ? this.editing : null;
      const txt = ed ? (ed.text || "—") : this.ev.format(g.rotate.key, shown, true);
      if (E.turnPill.textContent !== txt) E.turnPill.textContent = txt;
      E.turnPill.classList.toggle("editing", !!ed);
      const ap = ((d && d.moved ? a1 : -90) * Math.PI) / 180;
      placePill(E.turnPill, cx + Math.cos(ap) * (RING + 30), cy + Math.sin(ap) * (RING + 30), 2);
    }
  }

  // ------------------------------------------------------------------ dragging
  private down(e: PointerEvent, el: SVGGElement, kind: Drag["kind"], i: number) {
    const g = this.g;
    if (!g || !e.isPrimary || this.drag) return;
    e.preventDefault(); e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    const base: GizmoGeom = JSON.parse(JSON.stringify(g));
    const d: Drag = { kind, id: e.pointerId, i, base, sx: e.clientX, sy: e.clientY, moved: false, vals: {}, a0: 0, last: 0, turned: 0 };
    if (kind === "free") d.startHit = this.planeHit(base, e) ?? undefined;
    if (kind === "turn") { const a = this.screenAngle(base, e); d.a0 = a; d.last = a; }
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
    } else if (d.kind === "free" && g.free) {
      const hit = this.planeHit(g, e);
      if (!hit || !d.startHit) return;
      const delta = hit.sub(d.startHit);
      const mpp = this.mmPerPx(center);
      d.vals = {};
      for (const i of g.free) { const ax = g.axes[i]; d.vals[ax.key] = this.snap(ax.value + delta.dot(v3(ax.dir)), false, mpp, fine); }
    } else if (d.kind === "turn" && g.rotate) {
      const a = this.screenAngle(g, e);
      let da = a - d.last; if (da > 180) da -= 360; if (da < -180) da += 360;
      d.last = a; d.turned += da;
      // on screen (y down) a clockwise drag is a negative turn about an axis pointing at you
      const cam = this.vp.camera, toCam = this.vp.isOrtho ? cam.getWorldDirection(new THREE.Vector3()).negate() : cam.position.clone().sub(center).normalize();
      const facing = v3(g.rotate.axis).dot(toCam);
      let raw: number;
      if (Math.abs(facing) < 0.12) raw = g.rotate.value + (d.sy - e.clientY) * 0.5; // edge-on: drag up / down
      else raw = g.rotate.value - d.turned * Math.sign(facing);
      d.vals = { [g.rotate.key]: this.snap(raw, true, 0, fine) };
    }
    this.ev.change(d.vals);
    this.vp.requestRender();
  }
  private up(e: PointerEvent, cancel = false) {
    const d = this.drag; if (!d || e.pointerId !== d.id) return;
    try { (e.target as Element).releasePointerCapture?.(e.pointerId); } catch { /* */ }
    this.drag = null;
    // a tap (no drag) on the dot: out come the move arrows — or, tapped again, away they go
    if (!d.moved && !cancel && d.kind === "free" && !d.base.primary) { this.setOpen(!this.open); this.ev.end(false); return; }
    if (cancel && d.moved) {
      const back: Record<string, number> = {};
      for (const k of Object.keys(d.vals)) back[k] = k === d.base.rotate?.key ? d.base.rotate.value : d.base.axes.find((a) => a.key === k)!.value;
      this.ev.change(back);
    }
    this.ev.end(d.moved && !cancel);
    this.vp.requestRender();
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
  private screenAngle(g: GizmoGeom, e: PointerEvent): number {
    const r = this.vp.el.getBoundingClientRect();
    const [cx, cy] = this.vp.worldToScreen(g.center);
    return (Math.atan2(e.clientY - r.top - cy, e.clientX - r.left - cx) * 180) / Math.PI;
  }
}

const MOVE_ICON = `<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>`;
const TURN_ICON = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 3.5v4h-4"/></svg>`;

/** an arrow along +x from `s` to `s + l` (screen pixels), as a filled outline */
function ARROW(s: number, l: number) {
  const hl = 15, hw = 10, sw = 3.6;
  const e = s + l, b = e - hl;
  return `M${s},${-sw}L${b},${-sw}L${b},${-hw}L${e},0L${b},${hw}L${b},${sw}L${s},${sw}Z`;
}
function circle(cx: number, cy: number, r: number) { return `M${cx - r},${cy}a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 ${-2 * r},0`; }
/** a curved arrow round (cx, cy) from angle a0 to a1 (degrees, screen): a head at a1 (and at a0 too, if `both`) */
function arcArrow(cx: number, cy: number, r: number, a0: number, a1: number, both: boolean) {
  if (Math.abs(a1 - a0) < 2) a1 = a0 + (a1 >= a0 ? 2 : -2);
  // long turns wrap round: draw at most just under a full circle
  const span = Math.max(-350, Math.min(350, a1 - a0));
  a1 = a0 + span;
  const w = 9; // the band's thickness
  const P = (a: number, rr: number) => { const t = (a * Math.PI) / 180; return `${(cx + Math.cos(t) * rr).toFixed(1)},${(cy + Math.sin(t) * rr).toFixed(1)}`; };
  const dir = Math.sign(span) || 1;
  const headDeg = (16 / r) * (180 / Math.PI) * dir; // the head's length, as an angle
  const bodyEnd = a1 - headDeg, bodyStart = both ? a0 + headDeg : a0;
  const large = Math.abs(bodyEnd - bodyStart) > 180 ? 1 : 0, sweep = dir > 0 ? 1 : 0;
  let d = `M${P(bodyStart, r - w / 2)}A${r - w / 2},${r - w / 2} 0 ${large},${sweep} ${P(bodyEnd, r - w / 2)}`;
  d += `L${P(bodyEnd, r - w * 1.6)}L${P(a1, r)}L${P(bodyEnd, r + w * 1.6)}L${P(bodyEnd, r + w / 2)}`;
  d += `A${r + w / 2},${r + w / 2} 0 ${large},${1 - sweep} ${P(bodyStart, r + w / 2)}`;
  if (both) d += `L${P(bodyStart, r + w * 1.6)}L${P(a0, r)}L${P(bodyStart, r - w * 1.6)}`;
  return d + "Z";
}
