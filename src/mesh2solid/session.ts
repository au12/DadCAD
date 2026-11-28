// One file's import, kept in the worker for whatever's asked of it next. The file is read and welded once; its faces
// are found once per tolerance; each finished result is remembered. So switching Steps ↔ Solid, leaving a step in the
// solid or trying another tolerance starts from what's already known, never from reading the file again.
import { type Prepared, type PrepareHooks, prepareMesh, prepareTrued, readJoined, turnMesh } from "./convert";
import type { RawMesh } from "./mesh";
import { type ConvertEvents, type ConvertOptions, type ConvertResult, convertPrepared } from "./pipeline";
import { triLabels } from "./segment";
import { forgetPatches } from "./brep";
import { optionsKey, squareKey } from "./keys";
export { optionsKey };

export type Progress = (stage: string, f: number) => void;

/** what a session tells as it works, besides its progress */
export interface SessionEvents extends ConvertEvents {
  /** the mesh as it'll be worked on, before any face is found (the review's picture starts here) */
  onMesh?(V: Float64Array, F: Int32Array): void;
  /** what each triangle is so far: a face (0), a step (1), facets (2) or not yet known (255) */
  onRoles?(role: Uint8Array, final: boolean): void;
}

let lastSession: ImportSession | null = null;

export class ImportSession {
  private raw: (RawMesh & { thinnedFrom?: number; joined?: number; skipped?: number }) | null = null;
  private prepared = new Map<string, Prepared>();
  private results = new Map<string, ConvertResult>();
  /** how often it's read the file and found faces (each should happen once per file, and once per tolerance) */
  readonly stats = { reads: 0, prepares: 0 };
  constructor(readonly key: string, private bytes: Uint8Array, readonly name: string) {}

  /** results already worked out for these options (null: not yet) */
  known(o: ConvertOptions): ConvertResult | null { return this.results.get(optionsKey(o)) ?? null; }

  /** `ready`: the kernel, loading meanwhile (finding faces doesn't need it, so it isn't asked for until it's needed) */
  async run(o: ConvertOptions, ready: () => Promise<void>, progress?: Progress, ev: SessionEvents = {}): Promise<ConvertResult> {
    // (smooth patches made for one part are no use for another)
    if (lastSession !== this) { forgetPatches(); lastSession = this; }
    const key = optionsKey(o);
    const hit = this.results.get(key);
    if (hit) return hit;
    // (read once: welded, and its overlapping pieces joined into one — the same whatever's asked next)
    if (!this.raw) { this.raw = await readJoined(this.bytes, this.name, progress); this.stats.reads++; }
    const p = this.prepare(o.tolerance, o.square, progress, ev);
    const L = triLabels(p.topo, p.regions);
    const roles = (stepRegions: Set<number>): Uint8Array => {
      const models = new Map(p.regions.map((r) => [r.id, r.model]));
      const role = new Uint8Array(p.topo.nf);
      for (let t = 0; t < p.topo.nf; t++) role[t] = stepRegions.has(L[t]) ? 1 : models.get(L[t]) ? 0 : 2;
      return role;
    };
    ev.onRoles?.(roles(new Set()), false);
    await ready();
    const r = await convertPrepared(p, this.name, o, progress, {
      onSolid: (s) => {
        // (a plain solid that checked out clean is the Solid choice, already made)
        if (!s.report.view?.off.length) this.results.set(optionsKey({ ...o, features: false, exclude: undefined }), s);
        ev.onSolid?.(s);
      },
      onSteps: ev.onSteps,
      onFound: (regions) => { ev.onFound?.(regions); ev.onRoles?.(roles(new Set(regions)), false); },
    });
    this.results.set(key, r);
    return r;
  }

  /** the faces at this tolerance, turned square or not (worked out once; the two most recent kept) */
  private prepare(tolerance: number | undefined, square: number[] | undefined, progress?: Progress, ev: SessionEvents = {}): Prepared {
    const tk = `${tolerance ? tolerance.toPrecision(4) : "auto"}|${squareKey(square)}`;
    const got = this.prepared.get(tk);
    if (got) { ev.onMesh?.(got.topo.V, got.topo.F); progress?.("Finding faces", 0.7); return got; }
    if (!this.raw) throw new Error("the mesh isn't read yet");
    // faces as they're found, for a picture that fills in (sent a few times a second, not for every face)
    let role: Uint8Array | null = null, last = 0;
    const hooks: PrepareHooks = {
      onMesh: (V, F) => { role = new Uint8Array(F.length / 3).fill(255); ev.onMesh?.(V, F); },
      onFace: (tris, fitted) => {
        if (!role) return;
        for (const t of tris) role[t] = fitted ? 0 : 2;
        const now = Date.now();
        if (now - last > 120) { last = now; ev.onRoles?.(role.slice(), false); }
      },
    };
    const p = square ? prepareMesh(turnMesh(this.raw, square), progress, tolerance, hooks) : prepareTrued(this.raw, progress, tolerance, hooks);
    this.stats.prepares++;
    this.prepared.set(tk, p);
    if (this.prepared.size > 2) this.prepared.delete(this.prepared.keys().next().value!);
    return p;
  }
}
