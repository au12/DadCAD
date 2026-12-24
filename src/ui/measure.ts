// Measure: tap a face or an edge for what it is and how big, a second one for how far apart they are; with nothing picked,
// the size and weight of the part. One number is big, the one most likely wanted; the rest is in a few rows below it, and
// what's rarely asked is under More. What it says is core/measure.ts, where the numbers come from kernel/about.ts.
import type { App } from "../app";
import { MATERIALS, type Vec3 } from "../core/types";
import { between, sayOne, sayTwo, sizeText, areaText, volumeText, type About, type Said } from "../core/measure";
import { fmt, fmtBare, trimNum } from "../core/expr";
import { samePick, type Pick as Picked } from "../view/viewport";
import { clear, h, icon } from "./dom";

export class Measure {
  picks: Picked[] = [];
  private labels: { remove(): void }[] = [];
  private more = false;
  private run = 0;
  constructor(private app: App) {}

  /** `picks`: what to measure to begin with (what's selected, if it isn't said) */
  enter(picks?: Picked[]) {
    const { app } = this;
    if (!app.bodyIds().length) { app.toast("Make something first, there's nothing to measure yet", "info"); return; }
    app.setMode("measure");
    this.picks = (picks ?? app.selection).filter((p) => p.kind !== "sketch").slice(0, 2);
    app.vp.filter = "any";
    app.vp.setSelection(this.picks);
    app.el.panel.classList.add("open");
    requestAnimationFrame(() => app.updateInsets());
    void this.show();
  }
  leave() {
    this.run++; this.wipe();
    this.picks = [];
    this.app.el.panel.classList.remove("open");
  }
  /** a tap on the part: a third thing takes the place of the first; the same one again lets it go */
  pick(p: Picked | null) {
    if (!p) this.picks = [];
    else {
      const i = this.picks.findIndex((s) => samePick(s, p));
      if (i >= 0) this.picks.splice(i, 1);
      else { this.picks.push(p); if (this.picks.length > 2) this.picks.shift(); }
    }
    this.app.vp.setSelection(this.picks);
    void this.show();
  }
  /** Back and Esc: the picks go first, then Measure */
  stepBack(): boolean { if (!this.picks.length) return false; this.pick(null); return true; }

  private wipe() { for (const l of this.labels) l.remove(); this.labels = []; this.app.vp.setSpan(null); }
  /** a distance drawn on the part, its size in the middle */
  private draw(a: Vec3, b: Vec3, d: number) {
    const { app } = this;
    if (d > 1e-6) app.vp.setSpan(a, b);
    this.labels.push(app.vp.addLabel(h("div", { class: "measure-tag" }, fmt(d, app.doc.units)), a.map((v, i) => (v + b[i]) / 2) as Vec3));
  }

  async show() {
    const { app } = this, u = app.doc.units;
    // (a tap while the answers are on their way changes what's picked: the newer run shows its own)
    const run = ++this.run, picks = [...this.picks], stale = () => run !== this.run || app.mode !== "measure";
    const one = picks.length === 1 && picks[0].kind === "body" ? picks[0].body : null;
    if (!picks.length || one) {
      const ids = one ? [one] : app.bodyIds().filter((id) => app.bodyVisual(id).visible), all = ids.length ? ids : app.bodyIds();
      const p = await app.kernel.properties(all, app.doc.material.density);
      if (stale()) return;
      this.wipe();
      const said: Said = {
        big: p.bbox ? sizeText(p.bbox[0], p.bbox[1], u) : "–", what: `${all.length === 1 ? app.bodyName(all[0]) : `All ${all.length} bodies together`}: across, front to back, tall`, rows: [],
        more: [["Volume", volumeText(p.volume, u)], ["Surface", areaText(p.area, u)], ["Center of mass", `${p.centerOfMass.map((v) => fmtBare(v, u, u === "in" ? 3 : 2)).join(", ")} ${u}`]],
      };
      this.panel(said, [this.weight(p.mass)], picks.length ? "Tap a face or an edge for its size, or another body for how far it is." : "Tap a face or an edge for its size. Tap two for how far apart they are.");
      return;
    }
    const info = await Promise.all(picks.map(async (p) => (p.kind === "face" || p.kind === "edge" ? {
      about: await app.kernel.about(p.body, p.kind, p.index, p.point),
      f: p.kind === "face" ? await app.kernel.faceInfo(p.body, p.index) : null, e: p.kind === "edge" ? await app.kernel.edgeInfo(p.body, p.index) : null,
    } : { about: null as About | null, f: null, e: null })));
    if (stale()) return;
    if (picks.length === 1) {
      const a = info[0].about;
      this.wipe();
      if (!a) { this.panel({ big: "–", what: "That couldn't be measured", rows: [], more: [] }, [], ""); return; }
      if (a.wall && !(a.dia && Math.abs(a.wall.d - a.dia) < 1e-3)) this.draw(a.wall.from, a.wall.to, a.wall.d);
      this.panel(sayOne(a, u), [], "Tap a second thing for how far apart they are.");
      return;
    }
    const ref = (p: Picked): any => (p.kind === "face" || p.kind === "edge" ? { kind: p.kind, body: p.body, index: p.index } : p.kind === "body" ? { kind: "body", body: p.body } : { kind: "point", p: p.point });
    const r = await app.kernel.measure(ref(picks[0]), ref(picks[1]));
    if (stale()) return;
    this.wipe();
    const bt = between(info[0] as any, info[1] as any), said = sayTwo(info[0].about, info[1].about, r, bt, u);
    if (said.span) { if (r?.pa && r.pb) this.draw(r.pa, r.pb, r.distance); }
    else if (bt.centers) {
      // (from the first one's center line, level with where it was tapped, square across to the second's)
      const c = bt.centers, p = picks[0].point, k = c.axis ? [0, 1, 2].reduce((s, i) => s + (p[i] - c.from[i]) * c.axis![i], 0) : 0, from = c.from.map((x, i) => x + k * (c.axis?.[i] ?? 0)) as Vec3;
      this.draw(from, from.map((x, i) => x + c.delta[i]) as Vec3, c.distance);
    }
    this.panel(said, [], "");
  }

  /** what it would weigh, and in what */
  private weight(grams: number): HTMLElement {
    const { app } = this;
    const mat = h("select", { class: "ms-mat", "aria-label": "Material", disabled: app.readOnly, onchange: (e: Event) => {
      const m = MATERIALS.find((x) => x.name === (e.target as HTMLSelectElement).value)!;
      app.doc.material = { ...m }; app.commit("Material", false); void this.show();
    } }, ...MATERIALS.map((m) => h("option", { value: m.name, selected: m.name === app.doc.material.name }, m.name)));
    return h("div", { class: "ms-weight" }, h("span", null, h("b", null, grams < 10000 ? `${trimNum(grams, grams < 10 ? 1 : 0)} g` : `${trimNum(grams / 1000, grams < 1e5 ? 1 : 0)} kg`), " in "), mat, h("span", { class: "sub" }, "if it's solid. Printed, about a third to two thirds of that."));
  }

  private panel(s: Said, extra: HTMLElement[], hint: string) {
    const { app } = this, panel = app.el.panel;
    clear(panel);
    const rows = (l: [string, string][]) => h("dl", { class: "readout" }, ...l.flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)]));
    panel.append(
      h("header", { class: "panel-head" }, h("h2", null, "Measure"), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => app.exitMode() }, icon("close", 20))),
      h("div", { class: "ms-top" }, h("strong", { class: "ms-big" }, s.big), h("span", null, s.what)),
      ...(s.rows.length ? [rows(s.rows)] : []), ...extra,
      ...(s.more.length ? [h("div", { class: "pc-fold" + (this.more ? " on" : "") },
        h("button", { class: "pc-foot", "aria-expanded": String(this.more), onclick: () => { this.more = !this.more; this.panel(s, extra, hint); } }, h("span", null, h("b", null, "More")), icon("chevronDown", 16)),
        this.more ? rows(s.more) : null)] : []),
      ...(hint ? [h("p", { class: "note" }, hint)] : []));
    requestAnimationFrame(() => { if (app.mode === "measure") app.updateInsets(); });
  }
}
