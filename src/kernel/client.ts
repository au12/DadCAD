// Main-thread side of the kernel worker: promise RPC + "latest wins" evaluation queue.
import type { CadDoc, PlaneDef, ProjLink, Vec3 } from "../core/types";
import type { VPrim } from "../io/vector";
import type { ProjPrim } from "../sketcher/ops";
import type { BodyMesh, EvalResult, MeasureRef, PrintIssue } from "./engine";
export type { PrintIssue } from "./engine";

type Pending = { resolve: (v: any) => void; reject: (e: any) => void };

export interface FaceInfo { type: string; center: Vec3; normal: Vec3 | null; origin: Vec3 | null; radius: number | null; axis: Vec3 | null; xDir: Vec3 | null; area: number; internal: boolean | null }
export interface EdgeInfo { type: string; mid: Vec3; start: Vec3; end: Vec3; length: number; radius: number | null; center: Vec3 | null }
export interface Props { volume: number; area: number; centerOfMass: Vec3; bbox: [Vec3, Vec3] | null; mass: number }

export class Kernel {
  private worker: Worker;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private evalRunning = false;
  private evalNext: { doc: CadDoc; detail: "full" | "preview"; fast: boolean; resolve: (r: EvalResult | null) => void } | null = null;
  busy = 0;
  onBusy: (busy: boolean) => void = () => {};
  ready: Promise<void>;

  constructor() {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker.onmessage = (ev) => {
      const { id, ok, result, error } = ev.data;
      const p = this.pending.get(id); if (!p) return;
      this.pending.delete(id);
      this.setBusy(-1);
      ok ? p.resolve(result) : p.reject(new Error(error));
    };
    this.worker.onerror = (e) => console.error("kernel worker error", e);
    this.ready = this.call("init", {});
  }

  private setBusy(d: number) { this.busy += d; this.onBusy(this.busy > 0); }

  call<T = any>(cmd: string, args: any): Promise<T> {
    const id = ++this.seq;
    this.setBusy(1);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, cmd, args });
    });
  }

  /**
   * Evaluate a document; if called again while busy, only the most recent request runs. Superseded calls resolve null.
   * `fast`: a size is being dragged — a step that adds or cuts may come back as a quick mesh preview (`fast` set on the
   * result); ask again without it when the drag ends.
   */
  evaluate(doc: CadDoc, detail: "full" | "preview" = "preview", fast = false): Promise<EvalResult | null> {
    return new Promise((resolve) => {
      if (this.evalNext) this.evalNext.resolve(null);
      this.evalNext = { doc: JSON.parse(JSON.stringify(doc)), detail, fast, resolve };
      this.pump();
    });
  }
  /** each body's mesh as last received: the worker sends a stub for a body that hasn't changed since */
  private meshes = new Map<string, BodyMesh>();
  private async pump() {
    if (this.evalRunning || !this.evalNext) return;
    const job = this.evalNext; this.evalNext = null;
    this.evalRunning = true;
    try {
      let r = await this.call<EvalResult>("evaluate", { doc: job.doc, detail: job.detail, fast: job.fast });
      // (a stub for a mesh this side doesn't have shouldn't happen: if it does, ask for everything again)
      if (r.bodies.some((b) => (b as any).same && !this.meshes.has(b.id))) r = await this.call<EvalResult>("evaluate", { doc: job.doc, detail: job.detail, fresh: true });
      const bodies = r.bodies.map((b) => ((b as any).same ? this.meshes.get(b.id)! : b));
      this.meshes = new Map(bodies.map((b) => [b.id, b]));
      job.resolve({ ...r, bodies });
    }
    catch (e) { console.error(e); job.resolve(null); }
    finally { this.evalRunning = false; this.pump(); }
  }

  faceInfo(body: string, index: number) { return this.call<FaceInfo | null>("faceInfo", { body, index }); }
  edgeInfo(body: string, index: number) { return this.call<EdgeInfo | null>("edgeInfo", { body, index }); }
  project(items: { body: string; kind: "edge" | "face"; index: number; point?: Vec3 }[], plane: PlaneDef) { return this.call<{ prims: ProjPrim[]; src: ProjLink["src"] | null }>("project", { items, plane }); }
  properties(ids: string[], density: number) { return this.call<Props>("properties", { ids, density }); }
  measure(a: MeasureRef, b: MeasureRef | null) { return this.call<{ distance: number; pa?: Vec3; pb?: Vec3 } | null>("measure", { a, b }); }
  interference(ids: string[]) { return this.call<{ a: string; b: string; volume: number }[]>("interference", { ids }); }
  faceOutline(body: string, index: number) { return this.call<VPrim[] | null>("faceOutline", { body, index }); }
  solidCheck(ids: string[]) { return this.call<{ id: string; open: boolean; invalid: boolean }[]>("solidCheck", { ids }); }
  printIssues(ids: string[], maxAngle: number) { return this.call<PrintIssue[]>("printIssues", { ids, maxAngle }); }
  clearance(ids: string[], gap: number) { return this.call<Clearance[]>("clearance", { ids, gap }); }
  /** build threads and knurls for real before an export, if the view only drew them (returns steps that then failed) */
  /** `threadExtra`: mm more clearance per side on every thread, for an STL / 3MF adjusted to the printer */
  prepareExport(threadExtra = 0) { return this.call<{ built: boolean; ms: number; problems: { id: string; error: string }[]; threads: number }>("prepareExport", { threadExtra }); }
  exportMesh(ids: string[], quality: "draft" | "normal" | "fine", holeComp = 0, threadExtra = 0) { return this.call<BodyMesh[]>("exportMesh", { ids, quality, holeComp, threadExtra }); }
  exportSTEP(items: { id: string; name: string; color?: string }[]) { return this.call<ArrayBuffer>("exportSTEP", { items }); }
}

/** two bodies closer than the print-in-place gap: how close, where, and which faces on each side are too close */
export interface Clearance { a: string; b: string; distance: number; overlap: boolean; pa: Vec3; pb: Vec3; facesA: number[]; facesB: number[] }
