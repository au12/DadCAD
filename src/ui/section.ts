// Section: the part cut open where you like, to look inside. The cut goes in from the front, the side or the top; drag its
// tab (or the slider) through the part, or tap a spot to cut there: a hole is cut through its middle.
import * as THREE from "three";
import type { App } from "../app";
import type { Vec3 } from "../core/types";
import { evaluate, fmt, fmtBare } from "../core/expr";
import { areaText } from "../core/measure";
import type { HandleGeom } from "../kernel/handles";
import type { Pick as Picked } from "../view/viewport";
import { openKeypad } from "./keypad";
import { clear, h, icon } from "./dom";

type From = "front" | "side" | "top";
const AXIS: Record<From, 0 | 1 | 2> = { side: 0, front: 1, top: 2 };
const NAMES: [From, string][] = [["front", "Front"], ["side", "Side"], ["top", "Top"]];
const normalOf = (f: From): Vec3 => [0, 1, 2].map((k) => (k === AXIS[f] ? 1 : 0)) as Vec3;

export class Section {
  from: From = "front";
  offset = 0;
  flip = false;
  private ui: { slider: HTMLInputElement; at: HTMLElement; area: HTMLElement; lo: number; hi: number } | null = null;
  constructor(private app: App) {}

  enter(from = this.from) {
    const { app } = this;
    if (!app.bodyIds().length) { app.toast("Make something first, there's nothing to cut through yet", "info"); return; }
    app.setMode("section");
    app.vp.filter = "any";
    app.el.panel.classList.add("open");
    requestAnimationFrame(() => app.updateInsets());
    this.aim(from);
  }
  leave() {
    const { app } = this;
    app.vp.setSection(null);
    app.vp.handles?.clear();
    app.el.panel.classList.remove("open");
    this.ui = null;
  }
  /** cut this way, through the middle, keeping the half that shows its cut face to you */
  private aim(from: From) {
    const box = this.app.vp.sceneBox();
    this.from = from;
    if (!box.isEmpty()) this.offset = box.getCenter(new THREE.Vector3()).getComponent(AXIS[from]);
    this.flip = new THREE.Vector3(...normalOf(from)).dot(this.app.vp.camera.getWorldDirection(new THREE.Vector3())) > 0;
    this.show();
  }
  /** a tap on the part: cut there, through the middle of a hole or a round post */
  async pick(p: Picked | null) {
    if (!p) return;
    const k = AXIS[this.from];
    let v = p.point[k];
    if (p.kind === "face" && p.faceType === "CYLINDRE") {
      const f = await this.app.kernel.faceInfo(p.body, p.index);
      if (this.app.mode !== "section") return;
      // (its center line has to lie in the cut for there to be a middle to cut through)
      if (f?.origin && f.axis && Math.abs(f.axis[k]) < 1e-6) v = f.origin[k];
    }
    this.moveTo(v);
    this.app.vp.handles?.set(this.handles());
  }

  /** the cut moved, by its slider, its tab on the model or a number typed */
  moveTo(v: number, slider = true) {
    const { app, ui } = this;
    if (ui) v = Math.max(ui.lo, Math.min(ui.hi, v));
    this.offset = v;
    this.cut();
    if (!ui) return;
    if (slider) ui.slider.value = String(v);
    ui.at.textContent = fmt(v, app.doc.units);
    ui.area.textContent = areaText(app.vp.sectionArea, app.doc.units);
  }
  private cut() {
    const n = normalOf(this.from), s = this.flip ? -1 : 1;
    this.app.vp.setSection({ normal: n.map((x) => (x ? s * x : 0)) as Vec3, offset: s * this.offset });
  }
  /** type where the cut goes (its tag on the model) */
  edit(anchor: DOMRect) {
    const { app } = this, was = this.offset, u = app.doc.units, ctx = { ...app.evalCtx(), units: u };
    const val = (t: string) => { try { return evaluate(t, ctx); } catch { return NaN; } };
    const go = (t: string) => { const v = val(t); if (isFinite(v)) this.moveTo(v); };
    app.vp.handles?.setEditing("section.offset", fmtBare(was, u));
    openKeypad({
      fields: [{ label: "Where to cut", value: fmtBare(was, u) }], kind: "len", units: u, vars: app.doc.params.map((p) => p.name), anchor, key: "section.offset",
      valid: (t) => isFinite(val(t)),
      onLive: (_i, t) => { app.vp.handles?.setEditing("section.offset", t); go(t); },
      onDone: ([t]) => { app.vp.handles?.setEditing(null); go(t); app.vp.handles?.set(this.handles()); },
      onCancel: () => { app.vp.handles?.setEditing(null); this.moveTo(was); app.vp.handles?.set(this.handles()); },
    });
  }
  /** the cut as a tab on the model, its square drawn round the part */
  handles(): HandleGeom[] {
    if (this.app.mode !== "section") return [];
    const box = this.app.vp.sceneBox(); if (box.isEmpty()) return [];
    const n = normalOf(this.from), u: Vec3 = this.from === "side" ? [0, 1, 0] : [1, 0, 0], v: Vec3 = this.from === "top" ? [0, 1, 0] : [0, 0, 1];
    const c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
    const at = [c.x, c.y, c.z].map((x, k) => (n[k] ? this.offset : x)) as Vec3;
    const ext = (d: Vec3) => Math.abs(d[0]) * sz.x + Math.abs(d[1]) * sz.y + Math.abs(d[2]) * sz.z;
    const size = Math.max(ext(u), ext(v)) * 1.25 + 4;
    return [{ key: "section.offset", value: this.offset, unit: "len", at, axis: n, rate: 1, look: { kind: "tab", center: at, normal: n, u, v, size, outline: true } }];
  }

  private show() {
    const { app } = this, box = app.vp.sceneBox(), k = AXIS[this.from], u = app.doc.units;
    this.cut();
    const lo = box.isEmpty() ? -50 : box.min.getComponent(k) - 1, hi = box.isEmpty() ? 50 : box.max.getComponent(k) + 1;
    const slider = h("input", { type: "range", class: "slider", min: String(lo), max: String(hi), step: String((hi - lo) / 400), value: String(this.offset), "aria-label": "Where to cut",
      oninput: (e: Event) => this.moveTo(+(e.target as HTMLInputElement).value, false) }) as HTMLInputElement;
    const at = h("span", { class: "unit" }, fmt(this.offset, u)), area = h("dd", null, areaText(app.vp.sectionArea, u));
    this.ui = { slider, at, area, lo, hi };
    app.vp.handles?.set(this.handles());
    const panel = app.el.panel; clear(panel);
    panel.append(
      h("header", { class: "panel-head" }, h("h2", null, "Section"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => app.exitMode() }, icon("close", 20))),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Look in from the"),
        h("div", { class: "segmented", role: "radiogroup", "aria-label": "Look in from the" }, ...NAMES.map(([f, name]) => h("button", { class: "seg" + (this.from === f ? " on" : ""), role: "radio", "aria-checked": String(this.from === f), onclick: () => this.aim(f) }, name)))),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Where to cut", at), slider),
      h("button", { class: "btn ghost pc-wide", onclick: () => { this.flip = !this.flip; this.show(); } }, icon("flip", 18), "Show the other half"),
      h("dl", { class: "readout" }, h("dt", null, "Area of the cut"), area),
      h("p", { class: "note" }, "Tap the part to cut there. A hole is cut through its middle."));
  }
}
