// Calibrate (Settings → Printer): three small prints that find out how a printer prints, and a question about each. What
// they say is kept for the printer that's picked: how much wider holes are made in what's exported, how much room threads
// get, and how far things may lean and bridge before the Print check says something. (The prints: kernel/gauge.ts; the
// numbers: core/calibration.ts)
import type { App } from "../app";
import { adjusts, FIT_PEG, FIT_STEPS, HANG_ARMS, HANG_SPANS, THREAD_SIZE, THREAD_STEPS, type GaugeKind } from "../core/calibration";
import { evaluate, trimNum } from "../core/expr";
import { knownPrinter } from "../core/printers";
import type { BodyMesh } from "../kernel/engine";
import { to3MF, toSTL } from "../io/export";
import { h, icon } from "./dom";

interface Part { name: string; mesh: BodyMesh; volume: number }
const KINDS: { kind: GaugeKind; title: string; why: string; icon: string; file: string }[] = [
  { kind: "fit", title: "Holes", why: "So what goes in them fits the first time", icon: "hole", file: "hole gauge" },
  { kind: "thread", title: "Threads", why: "So a printed bolt turns in a printed nut", icon: "thread", file: "thread gauge" },
  { kind: "hang", title: "Overhangs and bridges", why: "So Print check knows what yours can do", icon: "overhang", file: "overhang gauge" },
];

export class Calibrate {
  private kind: GaugeKind | null = null;
  private parts = new Map<GaugeKind, Part[]>();
  private pics = new Map<GaugeKind, string | null>();
  private failed = "";
  private calipers = false;
  constructor(private app: App) {}

  /** `kind`: straight to one of them */
  open(kind: GaugeKind | null = null) { this.kind = kind; this.calipers = false; this.show(); }

  private get fit() { return this.app.settings.fit; }
  /** the printer's name, if it has one */
  private printer() { return knownPrinter(this.app.settings.printer, this.app.bedSize()); }
  /** what one of them has said so far, in a few words */
  private said(kind: GaugeKind): string | null {
    const s = this.app.settings, a = adjusts({ ...this.fit, on: true });
    if (!this.fit.at?.[kind]) return null;
    return kind === "fit" ? `${trimNum(a.holes, 2)} mm wider${a.side !== a.holes ? `, ${trimNum(a.side, 2)} on their side` : ""}` : kind === "thread" ? (a.threads ? `${trimNum(2 * a.threads, 2)} mm more room` : "No more room needed") : `To ${s.steep}°, bridges to ${s.bridge} mm`;
  }
  private set(kind: GaugeKind, f: () => void) {
    f(); this.fit.at = { ...this.fit.at, [kind]: Date.now() };
    this.app.saveSettings(); this.show();
    if (this.app.mode === "print") void this.app.printCheck.check();
  }

  show() {
    const { app } = this, k = KINDS.find((x) => x.kind === this.kind);
    app.modal(k ? k.title : "Calibrate your printer", h("div", { class: "cal" }, ...(k ? this.page(k) : this.list())), true);
  }
  private list(): (HTMLElement | null)[] {
    return [
      h("p", { class: "pc-why" }, `Every printer is a little different. Print a small gauge once, say what came out right, and DadCAD makes up for the rest. ${this.printer() ? `Kept for your ${this.printer()}.` : "Kept for this printer."}`),
      h("div", { class: "pc-list" }, ...KINDS.map((k) => { const said = this.said(k.kind); return h("button", { class: "pc-row", onclick: () => { this.kind = k.kind; this.show(); } },
        h("span", { class: "cal-ic" }, icon(k.icon, 26)), h("span", { class: "pc-txt" }, h("strong", null, k.title), h("span", { class: "sub" }, said ?? k.why)), said ? h("span", { class: "pc-n ok" }, icon("check", 16)) : icon("chevron", 18)); })),
      h("p", { class: "note sm" }, "Another filament or nozzle can need other numbers. Do it with what you use most."),
    ];
  }
  private page(k: (typeof KINDS)[number]): (HTMLElement | null)[] {
    const kind = k.kind, parts = this.parts.get(kind), pic = this.pics.get(kind);
    if (!parts && !this.failed) void this.load(kind);
    const grams = parts ? parts.reduce((s, p) => s + p.volume, 0) / 1000 * 1.24 : 0;
    const step = (n: number, title: string, ...kids: (HTMLElement | null)[]) => h("section", { class: "cal-step" }, h("span", { class: "cal-n" }, String(n)), h("div", null, h("h3", null, title), ...kids));
    return [
      h("button", { class: "pc-link cal-back", onclick: () => { this.kind = null; this.failed = ""; this.show(); } }, icon("back", 16), "All three"),
      step(1, "Print it",
        h("div", { class: "pc-pic tp-pic" + (parts ? "" : " wait") }, pic ? h("img", { src: pic, alt: `The ${k.file}` }) : null, parts || this.failed ? null : h("span", { class: "busy on" })),
        this.failed ? h("p", { class: "note warn" }, this.failed) : null,
        h("p", { class: "note sm" }, `${parts ? `About ${Math.round(grams)} g. ` : ""}${{ fit: "Lay it as it is, no supports, and let it cool before you try it.", thread: "Lay it as it is, no supports, in fine layers if you print threads that way.", hang: "Lay it as it is, with supports off." }[kind]}`),
        h("div", { class: "tp-save" }, h("button", { class: "btn primary pc-wide", disabled: !parts, onclick: () => void this.save(k, "3mf") }, icon("export", 18), "Save as 3MF"), h("button", { class: "btn ghost", disabled: !parts, onclick: () => void this.save(k, "stl") }, "STL"))),
      step(2, kind === "fit" ? "Try the peg" : kind === "thread" ? "Try the bolt" : "Look underneath", ...this.ask(kind)),
      this.said(kind) ? h("button", { class: "btn primary pc-wide", onclick: () => { this.kind = null; this.show(); } }, "Done") : null,
    ];
  }
  private ask(kind: GaugeKind): (HTMLElement | null)[] {
    const { app } = this, s = app.settings, fit = this.fit, done = !!fit.at?.[kind], a = adjusts({ ...fit, on: true });
    const chips = (label: string, opts: { v: number; say: string }[], on: number | null, set: (v: number) => void) => h("div", { class: "field" }, h("div", { class: "field-label" }, label),
      h("div", { class: "chips tp-sizes" }, ...opts.map((o) => h("button", { class: "chip" + (on !== null && Math.abs(o.v - on) < 1e-6 ? " on" : ""), "aria-pressed": String(on !== null && Math.abs(o.v - on) < 1e-6), onclick: () => set(o.v) }, o.say))));
    const none = h("p", { class: "note sm" }, "None of them? Pick the last one, and look at the flow in your slicer: it may be putting out too much plastic.");
    if (kind === "fit") {
      const opts = FIT_STEPS.map((v) => ({ v, say: v ? `.${Math.round(v * 10)}` : "0" })), put = (which: "holes" | "side") => (v: number) => this.set("fit", () => { if (which === "side" || !done) fit.side = trimNum(v, 3); if (which === "holes" || !done) fit.holes = trimNum(v, 3); fit.on = true; });
      if (this.calipers) {
        const box = (label: string, which: "holes" | "side", now: number) => h("label", { class: "fit-row" }, h("span", { class: "fit-label" }, label, h("small", null, `drawn ${FIT_PEG} mm`)),
          h("input", { class: "input num", type: "number", inputmode: "decimal", step: "0.01", min: String(FIT_PEG - 2), max: String(FIT_PEG + 1), value: done ? trimNum(FIT_PEG - now, 2) : "", placeholder: "7.8", "aria-label": label,
            onchange: (e: Event) => { let v = NaN; try { v = evaluate((e.target as HTMLInputElement).value, { units: "mm" }); } catch { /* */ } if (v > FIT_PEG - 2 && v < FIT_PEG + 1) setTimeout(() => put(which)(Math.max(0, FIT_PEG - v))); } }), h("span", { class: "unit" }, "mm"));
        return [h("p", { class: "pc-why" }, "Measure the holes marked 0."), box("Lying flat", "holes", a.holes), box("On its side, top to bottom", "side", a.side), this.result(kind), h("button", { class: "pc-link", onclick: () => { this.calipers = false; this.show(); } }, "Try the peg instead")];
      }
      return [h("p", { class: "pc-why" }, "Push the peg into the holes, from 0 up. Tap the first one it slides into with a light push."),
        chips("Holes lying flat", opts, done ? a.holes : null, put("holes")), chips("Holes on their side", opts, done ? a.side : null, put("side")), done ? this.result(kind) : none,
        h("button", { class: "pc-link", onclick: () => { this.calipers = true; this.show(); } }, "I have calipers")];
    }
    if (kind === "thread") return [h("p", { class: "pc-why" }, "Turn the bolt into each nut by hand, from 0 up. Tap the first one it goes all the way through."),
      chips(`Nuts, ${trimNum(THREAD_SIZE.major, 1)} mm`, THREAD_STEPS.map((v) => ({ v, say: v ? `+.${Math.round(v * 10)}` : "0" })), done ? 2 * a.threads : null, (v) => this.set("thread", () => { fit.threads = trimNum(v / 2, 3); if (v > 0) fit.on = true; })), done ? this.result(kind) : none];
    return [h("p", { class: "pc-why" }, "Turn it over. What came out right is smooth; what drooped has loose, stringy lines."),
      chips("The steepest arm that's still clean underneath", HANG_ARMS.map((v) => ({ v, say: `${v}°` })), done ? +s.steep : null, (v) => this.set("hang", () => { s.steep = String(v); })),
      chips("The longest bridge that came out straight", HANG_SPANS.map((v) => ({ v, say: String(v) })), done ? +s.bridge : null, (v) => this.set("hang", () => { s.bridge = String(v); })), done ? this.result(kind) : null];
  }
  /** what's been made of the answer */
  private result(kind: GaugeKind): HTMLElement | null {
    if (!this.fit.at?.[kind]) return null;
    const s = this.app.settings, a = adjusts({ ...this.fit, on: true });
    const say = kind === "fit" ? (a.holes || a.side ? `Holes are made ${trimNum(a.holes, 2)} mm wider${a.side !== a.holes ? ` (${trimNum(a.side, 2)} mm on their side)` : ""} in the STL and 3MF files you export. Your design keeps its sizes.` : "Your holes come out true. Nothing is changed.")
      : kind === "thread" ? (a.threads ? `Every thread gets ${trimNum(a.threads, 2)} mm more room on each side in the files you export.` : "Threads are fine as they are. Nothing is changed.") : `Print check stays quiet up to ${s.steep}° and for bridges up to ${s.bridge} mm.`;
    return h("p", { class: "cal-said" }, icon("check", 18), h("span", null, say));
  }
  private async load(kind: GaugeKind) {
    try {
      const parts = await this.app.kernel.gauge(kind);
      this.parts.set(kind, parts);
      this.pics.set(kind, this.app.vp.pictureOf(parts.map((p) => p.mesh), 620, 330, kind === "hang" ? [0.45, -1, 0.6] : [0.3, -1, 0.95]));
    } catch (e: any) { this.failed = "This gauge couldn't be made: " + e.message; }
    if (this.kind === kind && document.querySelector(".modal .cal")) this.show();
  }
  private async save(k: (typeof KINDS)[number], as: "3mf" | "stl") {
    const { app } = this, parts = this.parts.get(k.kind)!, meshes = parts.map((p, i) => ({ ...p.mesh, id: `g${i}` }));
    try {
      await app.deliver(as === "stl" ? toSTL(meshes) : (to3MF(meshes, parts.map((p) => p.name), parts.map(() => "#7aa2c9")) as Uint8Array<ArrayBuffer>), `DadCAD ${k.file}.${as}`, as === "stl" ? "model/stl" : "model/3mf", app.exportVia());
    } catch (e: any) { app.toast("Couldn't save that: " + e.message, "error"); }
  }
}
