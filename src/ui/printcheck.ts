// The Print check: what could go wrong when this part is printed, worst first, in one list. Each thing has a number on
// the part and a line in the list; tapping either opens its card: a small picture of what goes wrong and how it comes
// right, a sentence or two of why, and what to do about it, best way first. Which way up to print it and how strong it is
// that way are pages of the same panel.
//
// What's wrong, how bad and what to say is decided in src/print/check.ts (the look before an export uses the same), what
// a fix does to the timeline in src/print/fixes.ts. This file asks the kernel, draws, and puts the fixes in.
import * as THREE from "three";
import type { App } from "../app";
import type { FaceRef, Feature, EdgeRef, PrintLoad, Trial, Vec3 } from "../core/types";
import { uid } from "../core/types";
import { evaluate, fmt, trimNum } from "../core/expr";
import { turnAbout } from "../core/vec";
import { printerName } from "../core/printers";
import type { BodyMesh } from "../kernel/engine";
import type { Pick as Picked, Shot } from "../view/viewport";
import { boxCorners } from "../view/viewport";
import { measureThin, thinSpots, type ThinResult } from "../view/thin";
import { acrossLayers, layerFit, loadFrame, rotationTo, stressDir, suggest, triAt, type LayerFit, type LoadKind } from "../view/print";
import { apartFor, checkPrint, isLeft, leaveIt, trouble, verdict, type Facts, type Finding, type Fix, type Passed, type Rules } from "../print/check";
import { isFaceted } from "../print/facets";
import { stepsFor, type FixSteps } from "../print/fixes";
import { trialName } from "../print/trial";
import { cleared, listOf, stillOpen, turnMesh, wayName } from "../print/ways";
import { printPicture } from "./printpictures";
import { TestPrint } from "./trial";
import { clear, h, icon } from "./dom";

type Page = "list" | "card" | "printer" | "ways" | "strength" | "trial";
/** the part another way up, as the check sees it */
interface Way { down: Vec3; now: boolean; open: Finding[]; clears: Finding[]; hangs: boolean; height: number; strength?: LayerFit }
export interface Checked { open: Finding[]; left: Finding[]; passed: Passed[]; missed: string[]; facts: Facts; measured: ThinResult | null; rules: Rules }

const FIT_COLOR: Record<LayerFit, string> = { along: "#2e8c86", angle: "#e8a33d", across: "#e5484d" };
const LEVEL_COLOR = { fix: "#d6403f", watch: "#e09a2a", nice: "#2e8c86" };
const LOADS: [LoadKind, string][] = [["pull", "Pull"], ["bend", "Bend"], ["twist", "Twist"]];
/** hanging, or about how it stands: what turning the part can change */
const HANGS = new Set(["ledge", "bridge", "ceiling", "hole", "curved", "roundEdge", "over"]);

export class PrintCheck {
  page: Page = "list";
  checked: Checked | null = null;
  /** the card that's open */
  at = 0;
  ways: Way[] | null = null;
  /** what a tap on the part is for */
  picking: "flat" | LoadKind | null = null;
  layers = true;
  private more = { passed: false, left: false, nice: false };
  private busy = false;
  private run = 0;
  private pins: { remove(): void; offset(o: [number, number]): void; el: HTMLElement; p: Vec3; level: Finding["level"] }[] = [];
  private pinTimer = 0;
  /** the view before the check moved it, and how often you'd moved it yourself by then */
  private before: Shot | null = null;
  private nav = -1;
  /** the view the list had, for coming back to from a card */
  private list0: { shot: Shot; nav: number } | null = null;
  private seeThrough = false;
  /** the whole part still has to be brought into view (its numbers are all over it) */
  private frame = false;
  /** fixes just put in, taken out again if they don't work */
  private pending: string[] = [];
  private was = new Map<string, Feature>();
  /** what to open once the part's been looked over (sent here by the look before an export) */
  private wanted: Finding | null = null;

  private trial: TestPrint;

  constructor(private app: App) { this.trial = new TestPrint(app, this); }

  get open(): Finding[] { return this.checked?.open ?? []; }
  private get card(): Finding | undefined { return this.page === "card" ? this.open[this.at] : undefined; }

  // ---------------------------------------------------------------- in and out
  /** `on`: the card to open, once it's been looked at again; `pick`: the face to test print */
  enter(page: Page = "list", on?: Finding, pick?: Picked) {
    const { app } = this;
    if (!app.bodyIds().length) { app.toast("Make something first, there's nothing to print yet", "info"); return; }
    if (!app.printableIds().length) { app.toast("Every body is hidden, or a reference that isn't printed", "info"); return; }
    if (app.mode !== "print") {
      app.setMode("print");
      this.checked = null; this.ways = null; this.before = null; this.nav = -1; this.at = 0;
      this.more = { passed: false, left: false, nice: false };
    }
    this.page = page; this.picking = null; this.wanted = on ?? null;
    app.vp.filter = "none";
    if (page === "trial") this.startTrial(pick);
    app.vp.onCameraChange = () => this.pinsSoon();
    app.el.panel.classList.add("open", "pc");
    this.frame = true;
    requestAnimationFrame(() => app.updateInsets());
    void this.check();
  }
  /** the mode is ending: everything it drew goes with it (App.exitMode calls this) */
  leave() {
    const { app } = this;
    this.run++; this.busy = false; this.picking = null; this.pending = [];
    this.unpin(); clearTimeout(this.pinTimer);
    this.trial.leave();
    app.vp.setMarks([]); app.vp.setOverhang(null); app.vp.setLayers(null); app.vp.setLoads([]); app.vp.onLayerStep = null;
    app.vp.onCameraChange = () => {};
    this.xray(false);
    app.el.panel.classList.remove("pc"); delete app.el.panel.dataset.page;
    this.backToView();
    this.checked = null; this.ways = null;
  }
  /** the panel's own steps back: a pick, then a page, then out. False when there's nothing left to step back from. */
  stepBack(): boolean {
    if (this.picking) { this.pick(null); return true; }
    if (this.page === "trial" && this.trial.stepBack()) return true;
    if (this.page !== "list") { this.go("list"); return true; }
    return false;
  }
  key(e: KeyboardEvent): boolean {
    if (e.key === "Escape") { if (!this.stepBack()) this.app.exitMode(); return true; }
    if (this.page === "card" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) { this.next(e.key === "ArrowLeft" ? -1 : 1); return true; }
    return false;
  }
  go(page: Page) {
    if (this.picking) this.pick(null);
    const was = this.page;
    this.page = page;
    if (was === "trial" && page !== "trial") { this.trial.leave(); this.app.vp.filter = "none"; }
    if (page === "trial") this.startTrial();
    if (page === "list" && was === "card") this.backToList();
    this.show();
    this.app.el.panel.scrollTop = 0;
  }

  private startTrial(pick?: Picked) { this.app.vp.filter = "face"; this.trial.enter(pick); }

  // ---------------------------------------------------------------- asking
  rules(): Rules {
    const { app } = this, nozzle = app.nozzle();
    return { nozzle, layer: app.layerHeight(), steep: app.steepest(), bridge: app.bridge(), bed: app.bedSize(), apart: apartFor(nozzle), units: app.doc.units };
  }
  /** Everything the check goes by, for these bodies. Null when `stale` says nobody's waiting for it any more. */
  async look(ids: string[], stale: () => boolean = () => false): Promise<Checked | null> {
    const { app } = this, rules = this.rules(), missed: string[] = [], k = app.kernel;
    const meshes = (app.lastResult?.bodies ?? []).filter((b) => ids.includes(b.id)), many = ids.length > 1, faced = meshes.filter((m) => !isFaceted(m)).map((m) => m.id);
    const ask = async <T>(what: string, p: Promise<T>): Promise<T | null> => { try { return await p; } catch (e) { console.warn(e); missed.push(what); return null; } };
    const [solid, overlaps, close, spots] = await Promise.all([
      ask("whether it's a closed solid", k.solidCheck(ids)), many ? ask("overlaps", k.interference(ids)) : [], many ? ask("the gaps between bodies", k.clearance(ids, rules.apart)) : [],
      ask("what hangs in the air", k.printIssues(faced, rules.steep, { line: +(rules.nozzle * 1.125).toFixed(3), bridge: rules.bridge })),
    ]);
    if (stale()) return null;
    await new Promise((r) => setTimeout(r));
    let measured: ThinResult | null = null, thin: Facts["thin"] = null;
    try { measured = measureThin(meshes, rules.nozzle, rules.layer); thin = thinSpots(meshes, measured, rules.nozzle, rules.layer); } catch (e) { console.warn(e); missed.push("how thick its walls are"); }
    if (stale()) return null;
    const facts: Facts = {
      meshes, name: (id) => app.bodyName(id), solid, overlaps, close, spots, thin, texts: this.texts(),
      loads: this.loads(ids).map((x) => ({ body: x.l.body, name: `${LOADS.find((q) => q[0] === x.l.kind)![1]} on ${app.bodyName(x.l.body)}`, at: x.p, fit: x.fit, why: loadText(x.l.kind, x.fit) })),
      rounds: (id) => this.filletsOn(id).length > 0,
    };
    const { findings, passed } = checkPrint(facts, rules), ok = app.doc.printOk;
    return { open: findings.filter((f) => !isLeft(f, ok)), left: findings.filter((f) => isLeft(f, ok)), passed, missed, facts, measured, rules };
  }
  /** the part changed, or what it's checked against did */
  async check() {
    const { app } = this, run = ++this.run, stale = () => run !== this.run || app.mode !== "print";
    if (this.takeBack()) return;
    this.busy = true; this.ways = null; this.show();
    const got = await this.look(app.printableIds(), stale);
    if (!got || stale()) return;
    this.busy = false; this.checked = got;
    if (this.page === "card" && !this.open.length) this.page = "list";
    this.at = Math.min(this.at, Math.max(0, this.open.length - 1));
    const w = this.wanted, i = w ? this.open.findIndex((f) => f.kind === w.kind && f.body === w.body && Math.abs(f.size - w.size) < 0.01 + 0.02 * w.size) : -1; this.wanted = null;
    if (i >= 0) this.openCard(i); else { this.show(); if (this.frame) requestAnimationFrame(() => { app.updateInsets(); this.wholePart(); }); }
    this.frame = false;
    void this.weigh(run);
  }
  /** a fix that didn't work on this shape: out again (a step it changed goes back as it was), and said so */
  private takeBack(): boolean {
    const { app } = this, ids = this.pending; this.pending = [];
    const bad = ids.filter((id) => { const s = app.status.get(id); return !!(s?.error || s?.idle); });
    if (!bad.length) return false;
    app.doc.features = app.doc.features.flatMap((f) => (!bad.includes(f.id) ? [f] : this.was.has(f.id) ? [this.was.get(f.id)!] : []));
    if (app.doc.rollback != null) app.doc.rollback = Math.min(app.doc.rollback, app.doc.features.length);
    app.toast(bad.length === 1 ? "That fix didn't work on this shape, so it's been taken out again" : `${bad.length} fixes didn't work on this shape, so they've been taken out again`, "warn");
    app.commit("Undo fixes that didn't work");
    return true;
  }
  private texts(): Facts["texts"] {
    const { app } = this, ctx = { ...app.evalCtx(), units: app.doc.units }, out: Facts["texts"] = [];
    for (const f of app.activeFeatures()) {
      if (f.type !== "text" || f.suppressed) continue;
      try { out.push({ id: f.id, name: f.name, size: evaluate(f.size, ctx), depth: Math.abs(evaluate(f.depth, ctx)), op: f.op }); } catch { /* (the step says what's wrong with it) */ }
    }
    return out;
  }

  // ---------------------------------------------------------------- which way up
  /** the bodies a turn is for: the ones picked, else everything that's printed */
  private targets(): string[] {
    const { app } = this, all = app.printableIds(), sel = app.selectedBodies().filter((id) => all.includes(id));
    return sel.length ? sel : all;
  }
  /** the likeliest ways up, each put through the same check */
  private async weigh(run: number) {
    const { app } = this, c = this.checked; if (!c || !c.facts.spots) return;
    const ids = this.targets(), stale = () => run !== this.run || app.mode !== "print", rules = c.rules, meshes = c.facts.meshes.filter((m) => ids.includes(m.id));
    const faced = meshes.filter((m) => !isFaceted(m)).map((m) => m.id), loads = this.loads(ids), mine = c.open.filter((f) => f.body == null || ids.includes(f.body)), top = Math.max(...meshes.map((m) => m.bbox[1][2])) - Math.min(...meshes.map((m) => m.bbox[0][2]));
    const fitOf = (down: Vec3) => (loads.length ? layerFit(Math.max(...loads.map((x) => acrossLayers(x.s, down)))) : undefined);
    const out: Way[] = [{ down: [0, 0, -1], now: true, open: mine, clears: [], hangs: mine.some((f) => HANGS.has(f.kind)), height: top, strength: fitOf([0, 0, -1]) }];
    const others = suggest(meshes, rules.steep, 5, loads.map((x) => x.s)).filter((s) => rotationTo(s.down).angle > 0.5).slice(0, 4);
    for (const s of others) {
      let spots; try { spots = await app.kernel.printIssues(faced, rules.steep, { line: +(rules.nozzle * 1.125).toFixed(3), bridge: rules.bridge, down: s.down }); } catch { continue; }
      if (stale()) return;
      const turned = meshes.map((m) => turnMesh(m, s.down));
      const { findings } = checkPrint({
        ...c.facts, meshes: turned, spots,
        solid: c.facts.solid?.filter((x) => ids.includes(x.id)) ?? null, overlaps: c.facts.overlaps?.filter((x) => ids.includes(x.a) && ids.includes(x.b)) ?? null, close: c.facts.close?.filter((x) => ids.includes(x.a) && ids.includes(x.b)) ?? null,
        thin: c.measured ? thinSpots(turned, c.measured, rules.nozzle, rules.layer) : null,
        loads: loads.map((x) => { const fit = layerFit(acrossLayers(x.s, s.down)); return { body: x.l.body, name: "", at: x.p, fit, why: "" }; }),
      }, rules);
      const open = stillOpen(findings, c.left);
      out.push({ down: s.down, now: false, open, clears: cleared(mine, open), hangs: open.some((f) => HANGS.has(f.kind)), height: turned.length ? Math.max(...turned.map((m) => m.bbox[1][2])) - Math.min(...turned.map((m) => m.bbox[0][2])) : 0, strength: fitOf(s.down) });
      await new Promise((r) => setTimeout(r));
      if (stale()) return;
    }
    // (as it is now wins a tie: turning a part for nothing is a nuisance)
    this.ways = out.map((w, i) => ({ w, i })).sort((a, b) => trouble(a.w.open) - trouble(b.w.open) || a.i - b.i).map((x) => x.w);
    this.show(false);
  }
  /** a way up that's clearly better than how it stands now */
  private get better(): Way | null {
    const best = this.ways?.[0], now = this.ways?.find((w) => w.now);
    return best && now && !best.now && best.clears.some((f) => f.level !== "nice") && trouble(best.open) < trouble(now.open) ? best : null;
  }
  private turn(down: Vec3, name: string) {
    const { app } = this;
    app.addOrient(this.targets(), down, name);
    this.page = "list";
  }

  // ---------------------------------------------------------------- strength
  /** the loads on these bodies, where they sit and which way their stress runs right now */
  loads(ids = this.app.printableIds()): { l: PrintLoad; p: Vec3; n: Vec3; s: Vec3; fit: LayerFit; size: number }[] {
    const { app } = this, out: { l: PrintLoad; p: Vec3; n: Vec3; s: Vec3; fit: LayerFit; size: number }[] = [];
    for (const l of app.doc.loads ?? []) {
      const m = ids.includes(l.body) ? app.vp.getBodyMesh(l.body) : undefined, fr = m && loadFrame(m, l); if (!m || !fr) continue;
      const s = stressDir(m, l.kind, fr.n), diag = Math.hypot(...[0, 1, 2].map((k) => m.bbox[1][k] - m.bbox[0][k]));
      out.push({ l, p: fr.p, n: fr.n, s, fit: layerFit(acrossLayers(s)), size: Math.max(6, Math.min(50, diag * 0.25)) });
    }
    return out;
  }
  /** turned so this body's loads run along the layers, with as little hanging in the air as that allows */
  private turnForLoads(body: string) {
    const { app } = this, m = app.vp.getBodyMesh(body); if (!m) return;
    const [best] = suggest([m], app.steepest(), 1, this.loads([body]).map((x) => x.s)); if (!best) return;
    const strong = best.strength == null || best.strength < 0.35;
    if (rotationTo(best.down).angle < 0.01) { app.toast(strong ? "It's already the strong way round" : "No way of laying it keeps every load along the layers. This is the closest", "info"); return; }
    app.addOrient([body], best.down, `Strong way up (${app.bodyName(body)})`);
    if (!strong) app.toast("No way keeps every load along the layers, so it's turned to the closest", "info");
    this.page = "list";
  }
  pick(what: "flat" | LoadKind | null) {
    const { app } = this;
    this.picking = this.picking === what ? null : what;
    app.vp.filter = this.picking === "flat" ? "planarFace" : this.picking ? "face" : "none";
    const say = { flat: "Tap the flat face that should sit on the bed", pull: "Tap the face that gets pulled", bend: "Tap the face that gets pushed sideways", twist: "Tap the face that gets twisted: a knob's top, a shaft's end" };
    app.renderHint(this.picking ? say[this.picking] : null, this.picking ? () => this.pick(null) : undefined);
    this.show(false);
  }
  /** the part was tapped */
  onPick(p: Picked | null) {
    if (this.page === "trial") { this.trial.onPick(p); return; }
    const { app } = this, what = this.picking; if (!what || !p) return;
    if (p.kind !== "face" || (what === "flat" && p.faceType !== "PLANE")) { app.toast(what === "flat" ? "Tap a flat face" : "Tap a face of the part", "info"); return; }
    this.picking = null; app.vp.filter = "none"; app.renderHint(null);
    if (what === "flat") { app.addOrient([p.body], p.normal, `Lay flat (${app.bodyName(p.body)})`); this.page = "list"; return; }
    const m = app.vp.getBodyMesh(p.body); if (!m) return;
    (app.doc.loads ??= []).push({ id: uid("l"), body: p.body, face: p.index, tri: triAt(m, p.index, p.point), kind: what });
    app.commit(`Add ${what} load`, false);
    void this.check();
  }

  // ---------------------------------------------------------------- fixes
  /** the fillet steps that shaped a body (before the end of the timeline) */
  filletsOn(body: string): Feature[] {
    const { doc, status } = this.app, on = (l: (EdgeRef | FaceRef)[] | undefined) => (l ?? []).some((e) => e.body === body);
    return doc.features.slice(0, doc.rollback ?? doc.features.length).filter((f) => f.type === "fillet" && !f.suppressed && !f.variable && (status.get(f.id)?.bodies?.includes(body) || f.bodies?.includes(body) || on(f.edges) || on(f.faces)));
  }
  /** which way is down when it's printed, as a step in the middle of the timeline sees it: the turns after it undone */
  downAt(f: Feature): Vec3 {
    const { doc, status } = this.app, end = doc.rollback ?? doc.features.length, i = doc.features.findIndex((g) => g.id === f.id);
    const bodies = new Set<string>(status.get(f.id)?.bodies ?? []);
    let d: Vec3 = [0, 0, -1];
    for (const g of (i < 0 ? [] : doc.features.slice(i + 1, end)).reverse()) {
      if (g.suppressed || !(g.type === "orient" || (g.type === "move" && !g.copy))) continue;
      if (bodies.size && !g.bodies.some((b) => bodies.has(b))) continue;
      let deg = 0; try { deg = evaluate(g.type === "orient" ? g.angle : g.angle || "0", { units: "mm" }); } catch { /* */ }
      if (Math.abs(deg) < 1e-9) continue;
      d = turnAbout(d, g.type === "orient" ? g.axis : g.axis === "X" ? [1, 0, 0] : g.axis === "Y" ? [0, 1, 0] : [0, 0, 1], (-deg * Math.PI) / 180);
    }
    return d.map((x) => +x.toFixed(9)) as Vec3;
  }
  apply(fix: Fix) {
    const { app } = this; if (app.viewOnly()) return;
    if (fix.do === "cut") { app.startFeature("split", { body: fix.body, fitBed: true }); return; }
    if (fix.do === "edit") { const f = app.feature(fix.feature); if (f) app.editFeature(f); return; }
    if (fix.do === "turnForLoads") { this.turnForLoads(fix.body); return; }
    const s = stepsFor(fix, { features: app.doc.features, bodyName: (id) => app.bodyName(id), filletsOn: (id) => this.filletsOn(id), downAt: (f) => this.downAt(f) });
    if (s) this.put(s);
  }
  /** steps put on the timeline, and changes made to ones that are there: taken back if the shape won't have them */
  put(s: FixSteps) {
    const { app } = this, { doc } = app;
    this.was = new Map(s.change.map((c) => [c.id, JSON.parse(JSON.stringify(app.feature(c.id)))]));
    doc.features = doc.features.map((f) => s.change.find((c) => c.id === f.id) ?? f);
    doc.features.splice(doc.rollback ?? doc.features.length, 0, ...s.add);
    if (doc.rollback != null) doc.rollback += s.add.length;
    this.pending = [...s.add, ...s.change].map((f) => f.id);
    this.page = "list"; this.backToList();
    app.commit(s.label);
    app.toast(s.said);
  }
  /** every fix there is, in one go (for the list: a card has its own) */
  private get fixable(): Fix[] { return this.open.flatMap((f) => (f.level !== "nice" && (f.fixes[0]?.do === "spot" || f.fixes[0]?.do === "spots") ? [f.fixes[0]] : [])); }
  private fixAll() {
    const issues = this.fixable.flatMap((x) => (x.do === "spot" ? [x.issue] : x.do === "spots" ? x.issues : []));
    this.apply({ do: "spots", issues, label: "" });
  }
  private leaveAlone(f: Finding) {
    const { app } = this, c = this.checked; if (!c || app.viewOnly()) return;
    (app.doc.printOk ??= []).push(leaveIt(f));
    app.commit("Leave as it is", false);
    c.open = c.open.filter((x) => x !== f); c.left.push(f);
    this.ways = null;
    this.at = Math.min(this.at, Math.max(0, c.open.length - 1));
    this.go("list"); void this.weigh(this.run);
  }
  private lookAgain(f: Finding) {
    const { app } = this; if (app.viewOnly()) return;
    app.doc.printOk = (app.doc.printOk ?? []).filter((l) => !isLeft(f, [l]));
    app.commit("Look at it again", false);
    void this.check();
  }

  // ---------------------------------------------------------------- on the part
  private unpin() { for (const p of this.pins) p.remove(); this.pins = []; }
  /** the numbers on the part, and the faces they're about */
  private mark() {
    const { app } = this, { vp } = app, on = this.page === "list" || this.page === "card", one = this.card;
    this.unpin();
    vp.setOverhang(this.page === "printer" ? app.steepest() : null);
    const loads = this.page === "strength" || one?.kind === "load";
    vp.setLoads(loads ? this.loads().map((x) => ({ p: x.p, n: x.n, kind: x.l.kind, color: FIT_COLOR[x.fit], size: x.size })) : []);
    vp.setLayers(this.page === "strength" && this.layers ? app.layerHeight() : null);
    this.xray(one?.kind === "fuse" || one?.kind === "overlap");
    if (this.page === "trial") this.trial.mark();
    if (!on) { vp.setMarks([]); return; }
    const marks: Parameters<typeof vp.setMarks>[0] = [];
    this.open.forEach((f, i) => {
      if (one ? f !== one : f.level === "nice") { if (one && f.at && f.level !== "nice") this.pin(f, i, true); return; }
      const color = LEVEL_COLOR[f.level], strong = !!one;
      for (const x of f.faces) marks.push({ pick: { kind: "face", body: x.body, index: x.index, point: f.at ?? [0, 0, 0] } as Picked, color, strong });
      if (f.tris) marks.push({ pick: { kind: "body", body: f.tris.body, point: f.at ?? [0, 0, 0] }, tris: f.tris.list, color, strong });
      for (const s of [f.spot, ...(f.also ?? [])]) if (s) marks.push({ pick: { kind: "body", body: s.body, point: s.at }, tris: s.tris, color, strong });
      if (one && !f.faces.length && !f.spot && f.body && (f.kind === "overlap" || f.kind === "floating" || f.kind === "solid")) marks.push({ pick: { kind: "body", body: f.body, point: f.at ?? [0, 0, 0] }, color });
      if (f.at) this.pin(f, i, false);
    });
    vp.setMarks(marks);
    this.pinsSoon();
  }
  private pin(f: Finding, i: number, off: boolean) {
    const { vp } = this.app, p = f.at!;
    const el = h("button", { class: `pc-pin ${f.level}${off ? " off" : ""}`, "aria-label": f.title, title: f.title, onclick: () => this.openCard(i) }, String(i + 1));
    const l = vp.addLabel(el, p);
    this.pins.push({ remove: () => l.remove(), offset: (o) => l.offset(o), el, p, level: f.level });
  }
  /** (once the view's come to rest) numbers for what's round the back are dimmed, and none sits on another */
  private pinsSoon() {
    clearTimeout(this.pinTimer);
    this.pinTimer = window.setTimeout(() => {
      const { vp } = this.app, set: [number, number][] = [], away = 33;
      const seen = this.pins.map((p) => { const back = vp.behind(p.p); p.el.classList.toggle("behind", back); return { p, at: vp.worldToScreen(p.p), last: back || p.el.classList.contains("off") }; });
      for (const { p, at } of [...seen.filter((x) => !x.last), ...seen.filter((x) => x.last)]) {
        // (the ones in front stay put; the others move off the way they already lie)
        let q = at;
        for (let k = 0; k < 12; k++) {
          const hit = set.find((o) => Math.hypot(o[0] - q[0], o[1] - q[1]) < away - 1); if (!hit) break;
          const d = [q[0] - hit[0], q[1] - hit[1]], l = Math.hypot(d[0], d[1]), a = (l < 1 ? 0 : Math.atan2(d[1], d[0])) + (k > 4 ? k * 0.9 : 0);
          q = [hit[0] + away * Math.cos(a), hit[1] + away * Math.sin(a)];
        }
        set.push(q); p.offset([q[0] - at[0], q[1] - at[1]]);
      }
    }, 120);
  }
  private xray(on: boolean) {
    const { app } = this;
    if (on && !app.xray) { this.seeThrough = true; app.setXray(true, true); }
    else if (!on && this.seeThrough) { this.seeThrough = false; app.setXray(false, true); }
  }
  private openCard(i: number) {
    if (this.page !== "card") this.list0 = { shot: this.app.vp.saveView(), nav: this.app.vp.navCount };
    this.at = i; this.page = "card"; this.picking = null;
    this.show();
    this.app.el.panel.scrollTop = 0;
    // (once the panel has its new size)
    requestAnimationFrame(() => { this.app.updateInsets(); this.lookAt(this.open[i]); });
  }
  private next(d: -1 | 1) { const n = this.open.length; if (n > 1) this.openCard((this.at + d + n) % n); }
  /** all of it in sight, by the least move: its numbers are all over it */
  private wholePart() {
    const { vp } = this.app, pts = vp.scenePoints(); if (!pts.length) return;
    const to = vp.pointsOnScreen(pts, vp.shot(), 12).inView ? null : vp.leastShot(pts, { fill: 0.8 }); if (!to) return;
    this.before = vp.saveView(); vp.goTo(to); this.nav = vp.navCount;
  }
  /** back to how you were looking, unless you've moved the view since */
  private backToView() {
    const { vp } = this.app;
    if (this.before && vp.navCount === this.nav) vp.restoreView(this.before);
    this.before = null; this.list0 = null; this.nav = -1;
  }
  private backToList() {
    const { vp } = this.app, l = this.list0; this.list0 = null;
    if (l && vp.navCount === l.nav) vp.restoreView(l.shot);
  }
  /**
   * Show a spot: from where you're looking already if it's in sight and big enough to make out, else from the nearest
   * side it can be seen from. What faces down is looked at from underneath.
   */
  private lookAt(f: Finding | undefined) {
    const { vp } = this.app; if (!f?.at) return;
    const at = f.at, all = vp.sceneBox(), size = all.getSize(new THREE.Vector3()).length() || 1, box = this.boxOf(f);
    // (never so close that you can't tell where on the part it is)
    const grown = box.clone(), want = 0.3 * size, mid = box.getCenter(new THREE.Vector3());
    if (box.getSize(new THREE.Vector3()).length() < want) grown.expandByPoint(mid.clone().addScalar(want / 3.5)).expandByPoint(mid.clone().addScalar(-want / 3.5));
    const whole = !f.faces.length && !f.spot && !f.tris, cur = vp.shot(), pts = boxCorners(grown);
    const n = f.spot?.normal, faces = (d: Vec3) => (f.below ? d[2] < -0.12 : !n || d[0] * n[0] + d[1] * n[1] + d[2] * n[2] > 0.25);
    const seen = (d: Vec3) => faces(d) && (whole || !vp.blocked(at, d));
    const fits = vp.pointsOnScreen(pts, cur, 10);
    if (seen(cur.dir) && fits.inView && fits.frac > 0.12) return;
    let dir = cur.dir;
    if (!seen(dir)) {
      const flat = Math.hypot(cur.dir[0], cur.dir[1]), az = flat < 1e-3 ? -Math.PI / 3 : Math.atan2(cur.dir[1], cur.dir[0]), tilts = f.below ? [-0.3, -0.6, -1.2] : [Math.max(0.15, Math.min(1, cur.dir[2] / Math.max(flat, 0.3))), 0.35, 0.05, 1.2, -0.3];
      const tries: Vec3[] = [];
      for (const t of tilts) for (let k = 0; k <= 12; k++) for (const s of k % 12 ? [1, -1] : [1]) tries.push([Math.cos(az + (s * k * Math.PI) / 12), Math.sin(az + (s * k * Math.PI) / 12), t]);
      const l = (d: Vec3): Vec3 => { const q = Math.hypot(...d); return [d[0] / q, d[1] / q, d[2] / q]; };
      dir = tries.map(l).find(seen) ?? (f.below ? l([Math.cos(az), Math.sin(az), -0.3]) : cur.dir);
    }
    vp.goTo(vp.fitShot(pts, dir, [0, 0, 1], 0.62));
  }
  private boxOf(f: Finding): THREE.Box3 {
    const { app } = this, box = new THREE.Box3(), v = new THREE.Vector3();
    const tris = (m: BodyMesh, from: Iterable<number>) => { for (const t of from) for (let j = 0; j < 3; j++) { const i = m.triangles[3 * t + j] * 3; box.expandByPoint(v.set(m.vertices[i], m.vertices[i + 1], m.vertices[i + 2])); } };
    if (f.spot) { const m = app.vp.getBodyMesh(f.spot.body); if (m) tris(m, f.spot.tris); }
    if (f.tris) { const m = app.vp.getBodyMesh(f.tris.body); if (m) tris(m, f.tris.list); }
    for (const x of f.faces) { const m = app.vp.getBodyMesh(x.body); if (!m) continue; const s = m.faceGroups[2 * x.index], c = m.faceGroups[2 * x.index + 1]; tris(m, Array.from({ length: c }, (_, k) => s + k)); }
    if (box.isEmpty() && f.body) { const m = app.vp.getBodyMesh(f.body); if (m) box.set(new THREE.Vector3(...m.bbox[0]), new THREE.Vector3(...m.bbox[1])); }
    return box.isEmpty() ? app.vp.sceneBox() : box;
  }

  // ---------------------------------------------------------------- the panel
  show(marks = true) {
    const { app } = this, panel = app.el.panel; if (app.mode !== "print") return;
    if (marks) this.mark();
    const keep = panel.scrollTop;
    clear(panel);
    panel.append(...{ list: () => this.list(), card: () => this.cardPage(), printer: () => this.printerPage(), ways: () => this.waysPage(), strength: () => this.strengthPage(), trial: () => [this.head("Test print", true), ...this.trial.page()] }[this.page]().filter((x): x is HTMLElement => !!x));
    panel.classList.toggle("busy-now", this.busy && !!this.checked);
    panel.dataset.page = this.page;
    panel.scrollTop = keep;
    requestAnimationFrame(() => { if (app.mode === "print") app.updateInsets(); });
  }
  private head(title: string, back = false) {
    return h("header", { class: "panel-head" },
      back ? h("button", { class: "icon-btn pc-back", "aria-label": "Back to the list", title: "Back to the list", onclick: () => this.go("list") }, icon("back", 20)) : null,
      h("h2", null, title), h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => this.app.exitMode() }, icon("close", 20)));
  }
  private printerLine() {
    const { app } = this, r = this.rules();
    return h("div", { class: "pc-printer" }, h("span", null, h("b", null, printerName(app.settings.printer, r.bed)), ` · ${trimNum(r.nozzle, 2)} nozzle · ${trimNum(r.layer, 2)} layers`),
      h("button", { class: "pc-link", onclick: () => this.go("printer") }, "Change"));
  }
  private list(): (HTMLElement | null)[] {
    const { app } = this, c = this.checked, out: (HTMLElement | null)[] = [this.head("Print check"), this.printerLine()];
    if (!c) return [...out, h("p", { class: "pc-wait" }, h("span", { class: "busy on" }), "Looking the part over…")];
    const show = c.open.filter((f) => f.level !== "nice"), nice = c.open.filter((f) => f.level === "nice"), better = this.better, ro = app.readOnly;
    const row = (f: Finding) => {
      const i = c.open.indexOf(f), can = !ro && (f.fixes.length > 0 || !!better?.clears.includes(f));
      return h("button", { class: "pc-row", onclick: () => this.openCard(i) },
        h("span", { class: `pc-n ${f.level}` }, String(i + 1)), h("span", { class: "pc-txt" }, h("strong", null, f.title), h("span", { class: "sub" }, f.line)),
        can ? h("span", { class: "chip" }, "Fix") : icon("chevron", 18));
    };
    out.push(h("p", { class: "pc-verdict" + (show.length ? "" : " ok") }, show.length ? null : icon("check", 24), verdict(c.open)));
    if (app.doc.trial && !ro) out.push(this.waiting(app.doc.trial));
    if (better && !ro) out.push(this.tip(better));
    if (show.length) out.push(h("div", { class: "pc-list" }, ...show.map(row)));
    if (!ro && this.fixable.length > 1) out.push(h("button", { class: "btn ghost pc-wide", onclick: () => this.fixAll() }, icon("magic", 18), `Fix ${this.fixable.length} of these at once`));
    const fold = (key: "nice" | "left", ic: string, title: string, sub: string, rows: () => HTMLElement[]) => h("div", { class: "pc-fold" + (this.more[key] ? " on" : "") },
      h("button", { class: "pc-foot", "aria-expanded": String(this.more[key]), onclick: () => { this.more[key] = !this.more[key]; this.show(false); } }, icon(ic, 18), h("span", null, h("b", null, title), ` ${sub}`), icon("chevronDown", 16)),
      this.more[key] ? h("div", { class: "pc-list" }, ...rows()) : null);
    if (nice.length) out.push(fold("nice", "magic", "Nice to have", nice.map((f) => f.title.replace(/^.*: /, "")).join(", "), () => nice.map(row)));
    if (c.left.length) out.push(fold("left", "eye", `${c.left.length} left as ${c.left.length === 1 ? "it is" : "they are"}`, "", () => c.left.map((f) =>
      h("div", { class: "pc-row" }, h("span", { class: "pc-txt" }, h("strong", null, f.title), h("span", { class: "sub" }, f.line)), ro ? null : h("button", { class: "chip", onclick: () => this.lookAgain(f) }, "Put back")))));
    if (c.passed.length) {
      // (nothing to put right: what was looked at is the news)
      const all = this.more.passed || !show.length;
      out.push(h("div", { class: "pc-fold ok" + (all ? " on" : "") },
        show.length ? h("button", { class: "pc-foot", "aria-expanded": String(all), onclick: () => { this.more.passed = !this.more.passed; this.show(false); } }, icon("check", 18), h("span", null, h("b", null, `${c.passed.length} check${c.passed.length === 1 ? "" : "s"} passed`), all ? "" : ` ${short(c.passed)}`), icon("chevronDown", 16)) : null,
        all ? h("ul", { class: "pc-passed" }, ...c.passed.map((p) => h("li", null, icon("check", 16), p.title))) : null));
    }
    if (c.missed.length) out.push(h("p", { class: "note" }, `Couldn't check ${listOf(c.missed)} on this shape.`));
    const tile = (ic: string, label: string, tip: string, open: () => void) => h("button", { class: "pc-tile", title: tip, onclick: open }, icon(ic, 24), label);
    out.push(h("div", { class: "pc-three" },
      tile("orient", "Which way up", "Turn it, or lay it on a face", () => this.go("ways")),
      tile("layers", "Strength", "Check how it's used against its layers", () => this.go("strength")),
      tile("testPrint", "Test print", "Print one hole, peg, thread or clip on its own first", () => this.go("trial"))));
    return out;
  }
  /** a test print that's gone out: which size fits is still to be said */
  private waiting(t: Trial): HTMLElement {
    return h("div", { class: "pc-tip quiet" }, h("div", { class: "pc-txt" }, h("strong", null, `Test print: ${trialName(t).toLowerCase().replace("ø", "Ø").replace(/^m(?=\d)/, "M")}`), h("span", null, "Which one fits?")),
      h("button", { class: "chip primary", onclick: () => this.go("trial") }, "Say which"));
  }
  /** the way up that would put most of it right */
  private tip(w: Way): HTMLElement {
    const shown = this.open.filter((f) => f.level !== "nice"), gone = w.clears.filter((f) => f.level !== "nice"), n = gone.map((f) => this.open.indexOf(f) + 1), rest = w.open.filter((f) => f.level !== "nice").length;
    const what = !rest ? "Then there's nothing left to fix" : shown.length === 1 && gone.length === 1 ? "Clears this" : `Clears ${listOf(n)}`;
    return h("div", { class: "pc-tip" }, h("div", { class: "pc-txt" }, h("strong", null, wayName(w.down, this.targets().length > 1).turn), h("span", null, `${what}${w.hangs || !this.open.some((f) => HANGS.has(f.kind)) ? "" : ", no supports"}`)),
      h("button", { class: "chip primary", onclick: () => this.turn(w.down, wayName(w.down).turn) }, "Turn it"));
  }
  private cardPage(): (HTMLElement | null)[] {
    const { app } = this, f = this.card; if (!f) return this.list();
    const n = this.open.length, better = this.better, turns = better && !app.readOnly && better.clears.includes(f) ? better : null;
    const btn = (label: string, run: () => void, best: boolean) => h("button", { class: `btn pc-wide ${best ? "primary" : "ghost"}`, onclick: run }, label);
    const opts: HTMLElement[] = [];
    if (turns) opts.push(btn(wayName(turns.down, this.targets().length > 1).turn, () => this.turn(turns.down, wayName(turns.down).turn), true));
    if (!app.readOnly) {
      for (const x of f.fixes) opts.push(btn(x.label, () => this.apply(x), !opts.length));
      if (f.leave) opts.push(btn(f.leave, () => this.leaveAlone(f), false));
    }
    const pic = h("div", { class: "pc-pic" }); pic.innerHTML = printPicture(turns && f.picture === "shelf" ? "shelfTurn" : f.kind === "squash" ? "squash" : f.picture);
    const step = (d: -1 | 1, label: string) => h("button", { class: `icon-btn${d < 0 ? " pc-flip" : ""}`, "aria-label": label, onclick: () => this.next(d) }, icon("chevron", 20));
    return [
      h("header", { class: "panel-head pc-step" },
        h("button", { class: "icon-btn pc-back", "aria-label": "Back to the list", title: "Back to the list", onclick: () => this.go("list") }, icon("list", 20)),
        n > 1 ? step(-1, "The one before") : null,
        n < 2 ? h("h2", null, "Print check") : n <= 8 ? h("div", { class: "pc-dots" }, ...this.open.map((x, i) => h("button", { class: i === this.at ? "on" : "", "aria-label": x.title, onclick: () => this.openCard(i) }))) : h("span", { class: "pc-of" }, `${this.at + 1} of ${n}`),
        n > 1 ? step(1, "The next one") : null,
        h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => app.exitMode() }, icon("close", 20))),
      h("div", { class: "pc-tag" }, h("i", { class: f.level }), h("span", null, f.title)),
      pic, h("p", { class: "pc-why" }, f.why), opts.length ? h("div", { class: "pc-opts" }, ...opts) : null,
    ];
  }
  private printerPage(): HTMLElement[] {
    const { app } = this, again = () => { this.checked = null; void this.check(); };
    return [this.head("Your printer", true), ...app.printerFields(again, true), h("button", { class: "btn primary pc-wide", onclick: () => this.go("list") }, "Done")];
  }
  private waysPage(): (HTMLElement | null)[] {
    const { app } = this, ids = this.targets(), all = app.printableIds(), ways = this.ways, u = app.doc.units;
    const said = (w: Way) => {
      const fix = w.open.filter((f) => f.level === "fix").length, watch = w.open.filter((f) => f.level === "watch").length;
      const strong = w.strength ? { along: ", strong", angle: ", fairly strong", across: ", weak where it's loaded" }[w.strength] : "";
      return `${[fix ? `${fix} to fix` : "", watch ? `${watch} to know` : ""].filter(Boolean).join(", ") || "Nothing to fix"}${strong} · ${fmt(w.height, u, u === "in" ? 2 : 0)} tall`;
    };
    return [
      this.head("Which way up", true),
      h("p", { class: "pc-why" }, ids.length === all.length ? (all.length > 1 ? "Turns everything together. Pick a body before you open this to turn just that one." : "Less in the air is less to hold up and clean off, and prints better.") : `Turns ${listOf(ids.map((id) => app.bodyName(id)))}.`),
      app.readOnly ? null : h("button", { class: "btn pc-wide " + (this.picking === "flat" ? "primary" : "ghost"), onclick: () => this.pick("flat") }, icon("orient", 18), this.picking === "flat" ? "Tap a flat face…" : "Lay it on a face"),
      ways ? h("div", { class: "pc-list" }, ...ways.map((w, i) => h("div", { class: "pc-row" },
        h("span", { class: "pc-n " + (w.open.some((f) => f.level === "fix") ? "fix" : w.open.some((f) => f.level === "watch") ? "watch" : "ok") }, w.open.some((f) => f.level !== "nice") ? String(w.open.filter((f) => f.level !== "nice").length) : icon("check", 16)),
        h("span", { class: "pc-txt" }, h("strong", null, wayName(w.now ? [0, 0, -1] : w.down).now), h("span", { class: "sub" }, said(w))),
        w.now ? h("span", { class: "sub" }, i === 0 ? "Best" : "") : app.readOnly ? null : h("button", { class: "chip" + (i === 0 ? " primary" : ""), onclick: () => this.turn(w.down, wayName(w.down).turn) }, "Turn it")))) : h("p", { class: "pc-wait" }, h("span", { class: "busy on" }), "Trying the ways it could go…"),
      app.readOnly ? null : h("p", { class: "note" }, "A turn is a step on the timeline: undo it, or change it there."),
    ];
  }
  private strengthPage(): (HTMLElement | null)[] {
    const { app } = this, loads = this.loads(), lh = app.layerHeight();
    const every = h("small", null, ""), say = (st: number) => { every.textContent = st > 1 ? `Every ${st === 2 ? "2nd" : `${st}th`} one: zoom in to see them all` : `${trimNum(lh, 2)} mm each`; };
    app.vp.onLayerStep = this.layers ? say : null; say(app.vp.layerStep || 1);
    return [
      this.head("Strength", true),
      h("p", { class: "pc-why" }, "A print splits most easily between its layers. Mark how the part gets used, and it's checked against them."),
      app.readOnly ? null : h("div", { class: "pc-three" }, ...LOADS.map(([k, label]) => h("button", { class: "pc-tile" + (this.picking === k ? " on" : ""), onclick: () => this.pick(k) }, icon(`load-${k}`, 26), this.picking === k ? "Tap a face…" : label))),
      loads.length ? h("div", { class: "pc-list" }, ...loads.map((x) => h("div", { class: "pc-row top" },
        h("i", { class: "pc-dot", style: { background: FIT_COLOR[x.fit] } }),
        h("span", { class: "pc-txt" }, h("strong", null, `${LOADS.find((q) => q[0] === x.l.kind)![1]} on ${app.bodyName(x.l.body)}`), h("span", { class: "sub" }, loadText(x.l.kind, x.fit)),
          x.fit !== "along" && !app.readOnly ? h("button", { class: "chip primary", onclick: () => this.turnForLoads(x.l.body) }, "Turn it the strong way") : null),
        app.readOnly ? null : h("button", { class: "icon-btn", "aria-label": "Take this load off", onclick: () => {
          app.doc.loads = (app.doc.loads ?? []).filter((l) => l.id !== x.l.id); app.commit("Remove load", false); void this.check();
        } }, icon("close", 18))))) : null,
      h("button", { class: "toggle-row" + (this.layers ? " on" : ""), role: "switch", "aria-checked": String(this.layers), onclick: () => { this.layers = !this.layers; this.show(); } },
        h("span", { class: "toggle-text" }, h("span", null, "Show the layers"), this.layers ? every : null), h("span", { class: "switch" }, h("span", { class: "knob" }))),
    ];
  }
}

/** the passes in a few words, for one line */
function short(p: Passed[]): string {
  const say: Record<string, string> = { solid: "solid", bed: "fits the bed", stands: "stands flat", hangs: "no supports", walls: "walls", gaps: "gaps", details: "details", text: "text", loads: "strength" };
  const w = p.map((x) => say[x.key]), s = w.slice(0, 3).join(", ") + (w.length > 3 ? "…" : "");
  return s[0].toUpperCase() + s.slice(1);
}

/** a load against the layers, in a sentence */
export function loadText(kind: LoadKind, fit: LayerFit): string {
  return ({
    pull: {
      along: "Pulls along the layers: the strong way.",
      angle: "Pulls partly across the layers. Lay it so the pull runs flat in them and it's a good deal stronger.",
      across: "Pulls the layers apart, which is how prints break. It can split at a fraction of the plastic's strength.",
    },
    bend: {
      along: "Bends with the layers running along the part: the strong way.",
      angle: "The layers cross the part at an angle, and a bend can crack it along one. Lying down it's stronger.",
      across: "The layers run across the part, so a bend snaps it along one, like a hook printed standing up.",
    },
    twist: {
      along: "Twists across the layers, so they can't slide over each other. Strong.",
      angle: "Twists at an angle to the layers. Fair; square to them is stronger.",
      across: "Twists the layers over one another, and they can shear apart. Turn it so it twists on its side.",
    },
  } as Record<LoadKind, Record<LayerFit, string>>)[kind][fit];
}
