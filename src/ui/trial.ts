// The Print check's "Test print": tap a hole, a peg, a thread or a clip, and just that spot is cut out to print, in a few
// sizes side by side when it has one. Printed and tried, saying which fits puts that size on the timeline, or in what every
// hole gets when it's exported for this printer. (The pieces: kernel/trial.ts; what the answer does: print/trial.ts)
import type { App } from "../app";
import type { Trial, Vec3 } from "../core/types";
import type { TrialPrint, TrialSpot } from "../kernel/trialrun";
import { adjusts } from "../core/calibration";
import { fmt, trimNum } from "../core/expr";
import { forPrinter, resized, sizesAfter, sizesFor, trialName } from "../print/trial";
import { safeName, to3MF, toSTL } from "../io/export";
import type { Pick as Picked } from "../view/viewport";
import type { PrintCheck } from "./printcheck";
import { printPicture } from "./printpictures";
import { h, icon } from "./dom";

export class TestPrint {
  private pick: (Picked & { kind: "face" }) | null = null;
  private spot: TrialSpot | null = null;
  private sizes: number[] = [0];
  private room = 0;
  private made: TrialPrint | null = null;
  private pic: string | null = null;
  private error = "";
  private busy = false;
  private run = 0;
  private timer = 0;
  /** which of the sizes was said to fit */
  private fits: number | null = null;
  /** asking about the one printed before, or setting up another */
  private asking = false;
  constructor(private app: App, private panel: PrintCheck) {}

  /** the page is opened: on what was tapped, else on the test that's waiting to hear, else on nothing yet */
  enter(pick?: Picked) {
    this.asking = !pick && !!this.app.doc.trial;
    this.fits = null;
    if (pick) this.onPick(pick); else this.forget();
  }
  leave() { this.forget(); this.app.vp.setSpot(null); }
  private forget() { this.run++; clearTimeout(this.timer); this.pick = null; this.spot = null; this.made = null; this.pic = null; this.error = ""; this.busy = false; this.room = 0; }
  /** something to step back from on this page */
  stepBack(): boolean {
    if (this.fits !== null) { this.fits = null; this.panel.show(); return true; }
    if (this.pick) { this.forget(); this.panel.show(); return true; }
    return false;
  }
  /** tapping the part picks the spot */
  get picks(): boolean { return !this.asking; }
  onPick(p: Picked | null) {
    if (!p || this.asking) return;
    if (p.kind !== "face") { this.app.toast("Tap a face of the part: the inside of a hole, the side of a peg", "info"); return; }
    this.forget();
    this.pick = p as Picked & { kind: "face" };
    void this.look(true);
  }
  /** the box, on the part */
  mark() { const s = this.asking ? null : this.spot; if (s) this.app.vp.setSpot(s.lo, s.hi); else this.app.vp.setSpot(null); }

  private stale(run: number) { return run !== this.run || this.app.mode !== "print" || this.panel.page !== "trial"; }
  /** what was tapped, and how much round it */
  private async look(first: boolean) {
    const p = this.pick!, run = ++this.run;
    this.busy = true; this.error = ""; this.panel.show(false);
    try {
      const s = await this.app.kernel.trialSpot(p.body, p.index, p.point, this.room);
      if (this.stale(run)) return;
      this.spot = s;
      if (first) this.sizes = this.sideBySide(sizesFor(s.what).first);
      this.mark();
      await this.make(run);
    } catch (e: any) { if (!this.stale(run)) { this.error = e.message; this.busy = false; this.panel.show(); } }
  }
  /** no more sizes than fit on the bed side by side, to begin with */
  private sideBySide(l: number[]) { const s = this.spot!, each = Math.max(8, s.hi[0] - s.lo[0]) + 3, n = Math.max(1, Math.floor(Math.min(this.app.bedSize()[0] - 10, 160) / each)); return l.slice(0, Math.max(Math.min(2, l.length), n)); }
  /** the pieces, and a picture of them */
  private async make(run = ++this.run) {
    const p = this.pick!, s = this.spot!;
    this.busy = true; this.error = ""; this.panel.show(false);
    try {
      const t = await this.app.kernel.trialPrint(p.body, s, this.sizes, adjusts(this.app.settings.fit));
      if (this.stale(run)) return;
      this.made = t; this.pic = this.app.vp.pictureOf([t.mesh], 560, 300, [0.3, -1, 0.95], this.app.bodyColor(p.body));
    } catch (e: any) { if (this.stale(run)) return; this.made = null; this.pic = null; this.error = e.message; }
    this.busy = false; this.panel.show(false);
  }
  private again() { clearTimeout(this.timer); this.busy = true; this.panel.show(false); this.run++; this.timer = window.setTimeout(() => void this.make(), 350); }
  private toggle(d: number) {
    if (this.sizes.includes(d)) { if (this.sizes.length === 1) return; this.sizes = this.sizes.filter((x) => x !== d); }
    else { if (this.sizes.length >= 8) { this.app.toast("Eight at a time is plenty", "info"); return; } this.sizes = [...this.sizes, d]; }
    const all = sizesFor(this.spot!.what).all; this.sizes.sort((a, b) => all.indexOf(a) - all.indexOf(b) || a - b);
    this.again();
  }

  // ---------------------------------------------------------------- the page
  page(): (HTMLElement | null)[] {
    const { app } = this, t = app.doc.trial;
    if (this.asking && t) return this.fits === null ? this.which(t) : this.answer(t, this.fits);
    if (!this.pick) {
      const pic = h("div", { class: "pc-pic" }); pic.innerHTML = printPicture("trial");
      return [
        pic, h("p", { class: "pc-why" }, "Print one spot on its own and try it, before you print the whole part."),
        h("p", { class: "pc-do" }, icon("tap", 22), "Tap it on the part: a hole, a peg, a thread or a clip."),
        t ? h("button", { class: "btn ghost pc-wide", onclick: () => { this.asking = true; this.panel.show(); } }, "Back to the one I printed") : null,
      ];
    }
    const s = this.spot, u = app.doc.units, m = this.made;
    const pic = h("div", { class: "pc-pic tp-pic" + (this.busy ? " wait" : "") }, this.pic ? h("img", { src: this.pic, alt: "What you'll print" }) : null, this.busy ? h("span", { class: "busy on" }) : null);
    const size = m && !this.busy ? [0, 1, 2].map((i) => m.mesh.bbox[1][i] - m.mesh.bbox[0][i]) : null, bed = app.bedSize(), wide = !!size && (size[0] > bed[0] || size[1] > bed[1] || size[2] > bed[2]);
    const out: (HTMLElement | null)[] = [
      h("div", { class: "pc-tag" }, h("span", null, s ? (s.what === "spot" ? "This spot" : trialName({ what: s.what, dia: s.dia ?? 0, name: s.threadName })) : "Looking…")),
      this.error ? h("p", { class: "note warn" }, this.error) : pic,
    ];
    if (s && s.what !== "spot") {
      const { all } = sizesFor(s.what), list = [...new Set([...all, ...this.sizes])].sort((a, b) => a - b);
      out.push(h("div", { class: "field" }, h("div", { class: "field-label" }, s.what === "thread" ? "Room to try, on top of what it has" : "Sizes to try", h("span", { class: "unit" }, "mm")),
        h("div", { class: "chips tp-sizes" }, ...list.map((d) => h("button", { class: "chip" + (this.sizes.includes(d) ? " on" : "") + (d === 0 ? " drawn" : ""), "aria-pressed": String(this.sizes.includes(d)), title: d === 0 ? "As it's drawn" : "", onclick: () => this.toggle(d) }, s.what === "thread" ? (d ? `+${trimNum(d, 1)}` : "0") : trimNum((s.dia ?? 0) + d, 2)))),
        h("p", { class: "note sm" }, s.what === "hole" ? "The outlined one is as drawn. Printed holes come out a little small, so the rest are bigger." : s.what === "post" ? "The outlined one is as drawn. Printed pegs come out a little big, so the rest are smaller." : "The outlined one is as drawn. Each one after it is looser.")));
    } else if (s) {
      const v = h("input", { type: "range", class: "slider", min: "-2", max: "18", step: "1", value: String(this.room), "aria-label": "How much round it", onchange: (e: Event) => { this.room = +(e.target as HTMLInputElement).value; void this.look(false); } });
      out.push(h("div", { class: "field" }, h("div", { class: "field-label" }, "How much round it"), v));
    }
    if (size) out.push(h("p", { class: "note sm" + (wide ? " warn" : "") }, wide ? `${fmt(size[0], u, 0)} long is more than your bed takes. Leave out a size or two.` : `${size.map((x) => fmt(x, u, u === "in" ? 1 : 0).replace(/ (mm|in)$/, "")).join(" × ")} ${u}, about ${trimNum(Math.max(0.1, (m!.volume / 1000) * app.doc.material.density), 1)} g. Print it standing as it is, with the settings you'll use for the part.`));
    const ready = !!m && !this.busy && !wide;
    out.push(h("div", { class: "tp-save" },
      h("button", { class: "btn primary pc-wide", disabled: !ready, onclick: () => void this.save("3mf") }, icon("export", 18), "Save as 3MF"),
      h("button", { class: "btn ghost", disabled: !ready, onclick: () => void this.save("stl") }, "STL")));
    return out;
  }
  private async save(as: "3mf" | "stl") {
    const { app } = this, s = this.spot!, m = this.made!, p = this.pick!, what = s.what === "spot" ? "spot" : trialName({ what: s.what, dia: s.dia ?? 0, name: s.threadName }), name = `${safeName(app.doc.name)} test ${safeName(what.replace("Ø", "").replace(" × ", "x"))}`.toLowerCase().replace(/\s+/g, " ");
    try {
      await app.deliver(as === "stl" ? toSTL([m.mesh]) : (to3MF([m.mesh], [`Test ${what}`], [app.bodyColor(p.body)]) as Uint8Array<ArrayBuffer>), `${name}.${as}`, as === "stl" ? "model/stl" : "model/3mf", app.exportVia());
    } catch (e: any) { app.toast("Couldn't save that: " + e.message, "error"); return; }
    if (s.what === "spot" || !s.round || app.readOnly) return;
    app.doc.trial = { at: Date.now(), body: p.body, what: s.what, dia: s.dia ?? 0, name: s.threadName, thread: s.thread, p: p.point, n: p.normal as Vec3, round: s.round, steps: [...this.sizes], adj: adjusts(app.settings.fit) };
    app.keep();
    this.asking = true; this.fits = null; this.panel.show();
  }

  // ---------------------------------------------------------------- once it's printed
  private which(t: Trial): (HTMLElement | null)[] {
    const say = (d: number) => (t.what === "thread" ? (d ? `+${trimNum(d, 1)}` : "0") : trimNum(t.dia + d, 2)), tight = (yes: boolean) => () => { this.startOver(sizesAfter(t, yes), t); };
    return [
      h("div", { class: "pc-tag" }, h("span", null, trialName(t))),
      h("p", { class: "pc-why" }, `Printed ${when(t.at)}. Try what goes ${t.what === "hole" ? "in it" : t.what === "post" ? "over it" : "with it"} in each one.`),
      h("div", { class: "field" }, h("div", { class: "field-label" }, "Which one fits best?"),
        h("div", { class: "chips tp-sizes big" }, ...t.steps.map((d) => h("button", { class: "chip" + (d === 0 ? " drawn" : ""), onclick: () => { this.fits = d; this.panel.show(); } }, say(d))))),
      h("div", { class: "pc-opts" }, h("button", { class: "btn ghost pc-wide", onclick: tight(true) }, "They're all too tight"), h("button", { class: "btn ghost pc-wide", onclick: tight(false) }, "They're all too loose")),
      h("button", { class: "pc-link", onclick: () => { this.asking = false; this.forget(); this.panel.show(); } }, "Test another spot"),
    ];
  }
  private answer(t: Trial, d: number): (HTMLElement | null)[] {
    const { app } = this, on = { features: app.activeFeatures(), units: app.doc.units, ctx: { ...app.evalCtx(), units: app.doc.units } };
    if (d === 0) return [h("p", { class: "pc-verdict ok" }, icon("check", 24), "It fits as it's drawn"), h("p", { class: "pc-why" }, "Nothing to change."), h("button", { class: "btn primary pc-wide", onclick: () => this.done() }, "Done")];
    const one = resized(t, d, on), all = forPrinter(t, d, app.settings.fit), dead = !one.add.length && !one.change.length;
    return [
      h("p", { class: "pc-verdict ok" }, icon("check", 24), t.what === "thread" ? `+${trimNum(d, 1)} mm fits` : `${trimNum(t.dia + d, 2)} mm fits`),
      h("p", { class: "pc-why" }, all ? `Change only this ${t.what === "thread" ? "thread" : "hole"}, or have it done to all of them whenever you export, from now on.` : "The part gets that size."),
      h("div", { class: "pc-opts" },
        dead ? null : h("button", { class: "btn primary pc-wide", onclick: () => { this.done(false); this.panel.put(one); } }, one.ask),
        all ? h("button", { class: `btn ${dead ? "primary" : "ghost"} pc-wide`, onclick: () => { app.settings.fit = all.fit; app.saveSettings(); app.toast(all.said); this.done(); } }, all.ask) : null),
    ];
  }
  /** heard which one fits: nothing's waiting any more */
  private done(show = true) { delete this.app.doc.trial; this.app.keep(); this.asking = false; this.fits = null; this.forget(); if (show) this.panel.go("list"); }
  /** the same spot in other sizes */
  private startOver(steps: number[], t: Trial) {
    const p = { kind: "face", body: t.body, index: 0, point: t.p, normal: t.n } as unknown as Picked & { kind: "face" };
    this.asking = false; this.forget();
    void (async () => {
      // (the face it was tapped on, among the ones there are now)
      const run = ++this.run; this.pick = p; this.busy = true; this.panel.show();
      const i = this.app.vp.faceAt(t.body, t.p); if (this.stale(run)) return;
      if (i < 0) { this.forget(); this.app.toast("That spot isn't there any more. Tap where to test", "info"); this.panel.show(); return; }
      p.index = i;
      try { this.spot = await this.app.kernel.trialSpot(p.body, i, p.point, 0); if (this.stale(run)) return; this.sizes = steps; this.mark(); await this.make(run); }
      catch (e: any) { if (!this.stale(run)) { this.error = e.message; this.busy = false; this.panel.show(); } }
    })();
  }
}
/** "just now", "2 hours ago", "yesterday", "on 14 December" */
function when(at: number): string {
  const m = (Date.now() - at) / 60000, d = new Date(at), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400000);
  return m < 2 ? "just now" : m < 60 ? `${Math.round(m)} minutes ago` : days === 0 ? `${Math.round(m / 60)} hour${Math.round(m / 60) === 1 ? "" : "s"} ago` : days === 1 ? "yesterday" : `on ${d.toLocaleDateString(undefined, { day: "numeric", month: "long" })}`;
}
