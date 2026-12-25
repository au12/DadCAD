// Main-thread side of the kernel worker: promise RPC + "latest wins" evaluation queue.
import { note } from "../record";
import type { CadDoc, PlaneDef, ProjLink, Vec3 } from "../core/types";
import type { About } from "../core/measure";
import type { GaugeKind } from "../core/calibration";
import type { Adjust, TrialPrint, TrialSpot } from "./trialrun";
import type { VPrim } from "../io/vector";
import type { ProjPrim } from "../sketcher/ops";
import type { BodyMesh, EvalResult, LeftOut, MeasureRef, PrintIssue } from "./engine";
import { Building, leftOut, upTo } from "./wentdown";
export type { PrintIssue } from "./engine";

type Pending = { resolve: (v: any) => void; reject: (e: any) => void };
interface Job { doc: CadDoc; detail: "full" | "preview"; fast: boolean; /** steps to leave out, and why */ leaveOut?: Record<string, LeftOut>; /** a step left out before, to try after all */ again?: string; resolve: (r: EvalResult | null) => void }

/** what was asked was stopped by hand (see `Kernel.stop`) */
export class Stopped extends Error { constructor() { super("Stopped"); } }
/** a step may take this long before it's said to, and can be stopped (ms) */
const SLOW = 10_000;

export interface FaceInfo { type: string; center: Vec3; normal: Vec3 | null; origin: Vec3 | null; radius: number | null; axis: Vec3 | null; xDir: Vec3 | null; area: number; internal: boolean | null }
export interface EdgeInfo { type: string; mid: Vec3; start: Vec3; end: Vec3; length: number; radius: number | null; center: Vec3 | null }
export interface Props { volume: number; area: number; centerOfMass: Vec3; bbox: [Vec3, Vec3] | null; mass: number }

export class Kernel {
  private worker!: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private evalRunning = false;
  private evalNext: Job | null = null;
  /** what the worker was last given to build */
  private last: Job | null = null;
  /** the step it's on, and when it last got anywhere */
  private at: string | null = null;
  private since = 0;
  private watch: ReturnType<typeof setTimeout> | null = null;
  private slow = false;
  /** the same thing has been going for ten seconds (`at`: the step being built, when that's what it is); null: it's done */
  onSlow: (w: { at: string | null } | null) => void = () => {};
  busy = 0;
  onBusy: (busy: boolean) => void = () => {};
  private building = new Building();
  /** what was being built when the page went down, if that's how the last visit ended */
  readonly down = this.building.down;
  /** the part the worker has been told the left-out steps of */
  private told = "";
  ready: Promise<void>;

  constructor() { this.ready = this.start(); }

  private start(): Promise<void> {
    this.told = "";
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev) => {
      this.moved();
      if (ev.data.at) { this.at = ev.data.at; this.building.step(ev.data.at); return; }
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id); if (!p) return;
      this.pending.delete(id);
      this.setBusy(-1);
      ok ? p.resolve(result) : p.reject(new Error(error));
    };
    this.worker.onerror = (e) => { note("kernel", `the worker failed: ${e.message ?? "it couldn't be loaded"} ${e.filename ?? ""}:${e.lineno ?? ""}`); console.error("kernel worker error", e); };
    return this.call("init", {});
  }

  private setBusy(d: number) {
    this.busy += d; this.onBusy(this.busy > 0);
    if (d > 0 && this.busy === d) this.moved();
    if (!this.busy && this.watch) { clearTimeout(this.watch); this.watch = null; }
    if (!this.busy && this.slow) { this.slow = false; this.onSlow(null); }
  }
  /** it's got somewhere: the ten seconds start again */
  private moved() {
    this.since = performance.now(); this.at = null;
    if (this.slow) { this.slow = false; this.onSlow(null); }
    if (!this.watch) this.look(SLOW);
  }
  private look(ms: number) {
    this.watch = setTimeout(() => {
      this.watch = null; if (!this.busy) return;
      const left = SLOW - (performance.now() - this.since);
      if (left > 20) { this.look(left); return; }
      this.slow = true; this.onSlow({ at: this.at });
    }, ms);
  }
  /**
   * Stop what's going on. A call deep in the kernel can't be broken off, so the worker goes, whatever it's in the middle
   * of, and a new one builds the part again: without the step it was on, if it was building one.
   */
  stop() {
    const was = this.at; this.worker.terminate(); note("kernel", "stopped by hand");
    const left = [...this.pending.values()]; this.pending.clear();
    this.meshes.clear(); this.stopped = was;
    this.ready = this.start();
    // (the new one has to know the part before it's asked anything about it)
    if (!this.evalRunning && this.last) { const { doc, detail } = this.last; void this.evaluate(doc, detail); }
    for (const p of left) { this.setBusy(-1); p.reject(new Stopped()); }
  }
  /** the step the worker was on when it was stopped */
  private stopped: string | null = null;

  call<T = any>(cmd: string, args: any): Promise<T> {
    const id = ++this.seq;
    this.setBusy(1);
    const t0 = performance.now();
    return new Promise<T>((ok, no) => {
      const resolve = (v: T) => { const ms = performance.now() - t0; note("kernel", cmd, ms, ms < 5000); ok(v); }, reject = (e: any) => { note("kernel", `${cmd} failed: ${e?.message ?? e}`, performance.now() - t0); no(e); };
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, cmd, args });
    });
  }

  /**
   * Evaluate a document; if called again while busy, only the most recent request runs. Superseded calls resolve null.
   * `fast`: a size is being dragged — a step that adds or cuts may come back as a quick mesh preview (`fast` set on the
   * result); ask again without it when the drag ends. `again`: a step that was left out, to be tried after all.
   */
  evaluate(doc: CadDoc, detail: "full" | "preview" = "preview", fast = false, again = this.evalNext?.again): Promise<EvalResult | null> {
    return new Promise((resolve) => {
      if (this.evalNext) this.evalNext.resolve(null);
      this.evalNext = { doc: JSON.parse(JSON.stringify(doc)), detail, fast, again, resolve };
      this.pump();
    });
  }
  /** each body's mesh as last received: the worker sends a stub for a body that hasn't changed since */
  private meshes = new Map<string, BodyMesh>();
  private async pump() {
    if (this.evalRunning || !this.evalNext) return;
    const job = this.evalNext; this.evalNext = null;
    this.evalRunning = true; this.last = job; this.building.begin(job.doc.id, job.doc.focus);
    // (the steps that are too much for this device: told once a part, the worker remembers them)
    const heavy = this.told === job.doc.id ? undefined : leftOut(job.doc); this.told = job.doc.id;
    try {
      let r = await this.call<EvalResult>("evaluate", { doc: job.doc, detail: job.detail, fast: job.fast, leaveOut: { ...heavy, ...job.leaveOut }, again: job.again });
      // (a stub for a mesh this side doesn't have shouldn't happen: if it does, ask for everything again)
      if (r.bodies.some((b) => (b as any).same && !this.meshes.has(b.id))) r = await this.call<EvalResult>("evaluate", { doc: job.doc, detail: job.detail, fresh: true });
      const bodies = r.bodies.map((b) => ((b as any).same ? this.meshes.get(b.id)! : b));
      this.meshes = new Map(bodies.map((b) => [b.id, b]));
      job.resolve({ ...r, bodies });
    }
    catch (e) {
      if (e instanceof Stopped) {
        // (built again without the step it was on — unless something else has been asked for since: then that, without the
        // step only if it's still as it was, on the same part)
        const next: Job = this.evalNext ?? job, id = this.stopped;
        if (next !== job) job.resolve(null);
        this.evalNext = { ...next, fast: false, again: undefined, ...(id && upTo(next.doc, id) === upTo(job.doc, id) ? { leaveOut: { [id]: "slow" as const } } : {}) };
      } else { console.error(e); job.resolve(null); }
    }
    finally { this.evalRunning = false; this.building.done(); this.pump(); }
  }

  faceInfo(body: string, index: number) { return this.call<FaceInfo | null>("faceInfo", { body, index }); }
  about(body: string, kind: "face" | "edge", index: number, p: Vec3 | null) { return this.call<About | null>("about", { body, kind, index, p }); }
  edgeInfo(body: string, index: number) { return this.call<EdgeInfo | null>("edgeInfo", { body, index }); }
  project(items: { body: string; kind: "edge" | "face"; index: number; point?: Vec3 }[], plane: PlaneDef) { return this.call<{ prims: ProjPrim[]; src: ProjLink["src"] | null }>("project", { items, plane }); }
  properties(ids: string[], density: number) { return this.call<Props>("properties", { ids, density }); }
  measure(a: MeasureRef, b: MeasureRef | null) { return this.call<{ distance: number; pa?: Vec3; pb?: Vec3 } | null>("measure", { a, b }); }
  interference(ids: string[]) { return this.call<{ a: string; b: string; volume: number }[]>("interference", { ids }); }
  faceOutline(body: string, index: number) { return this.call<VPrim[] | null>("faceOutline", { body, index }); }
  solidCheck(ids: string[]) { return this.call<{ id: string; open: boolean; invalid: boolean; touching: Vec3[] }[]>("solidCheck", { ids }); }
  /** `line`: how wide the nozzle draws (mm) · `down`: as they'd stand turned that way up (the points stay on the part as it is) */
  printIssues(ids: string[], maxAngle: number, o: { bridge?: number; line?: number; down?: Vec3 } = {}) { return this.call<PrintIssue[]>("printIssues", { ids, maxAngle, o }); }
  clearance(ids: string[], gap: number) { return this.call<Clearance[]>("clearance", { ids, gap }); }
  /** build threads and knurls for real before an export, if the view only drew them (returns steps that then failed) */
  /** `threadExtra`: mm more clearance per side on every thread, for an STL / 3MF adjusted to the printer */
  prepareExport(threadExtra = 0) { return this.call<{ built: boolean; ms: number; problems: { id: string; error: string }[]; threads: number }>("prepareExport", { threadExtra }); }
  exportMesh(ids: string[], quality: "draft" | "normal" | "fine", holeComp = 0, threadExtra = 0, sideComp = holeComp) { return this.call<BodyMesh[]>("exportMesh", { ids, quality, holeComp, sideComp, threadExtra }); }
  /** what a test print of the face tapped would be of, and the pieces to print (trialrun.ts) */
  trialSpot(body: string, index: number, p: Vec3, room = 0) { return this.call<TrialSpot>("trialSpot", { body, index, p, room }); }
  trialPrint(body: string, spot: TrialSpot, steps: number[], adjust: Adjust) { return this.call<TrialPrint>("trialPrint", { body, spot, steps, adjust }); }
  /** one of the prints that find out how the printer prints (gauge.ts) */
  gauge(kind: GaugeKind) { return this.call<{ name: string; mesh: BodyMesh; volume: number }[]>("gauge", { kind }); }
  exportSTEP(items: { id: string; name: string; color?: string }[]) { return this.call<ArrayBuffer>("exportSTEP", { items }); }
}

/** two bodies closer than the print-in-place gap: how close, where, and which faces on each side are too close */
export interface Clearance { a: string; b: string; distance: number; overlap: boolean; pa: Vec3; pb: Vec3; facesA: number[]; facesB: number[] }
