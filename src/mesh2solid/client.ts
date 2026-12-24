// Main-thread side of the mesh import. Workers kept warm: one is started while you pick a file (so its kernel is loaded
// by the time the file arrives), reused for the next file, and ended after a while with nothing to do — or at once to
// cancel a conversion. A file goes back to the worker that has its session (its mesh read and its faces found), so a new
// choice never starts from reading it again. On a desktop with cores to spare, the parts of a multi-part file are worked
// on side by side, a worker each (a phone keeps to one: each worker carries its own kernel and memory).
//
// Finished results are remembered on the device by the file's fingerprint, so the same file again comes back at once.
import type { ConvertResult, StepKey } from "./pipeline";
import { createStore, get, set, del } from "idb-keyval";

export interface MeshJob { promise: Promise<ConvertResult>; cancel(): void }
export interface MeshJobEvents {
  /** the mesh as it'll be worked on (welded, repaired) */
  onMesh?(V: Float32Array, F: Uint32Array): void;
  /** what each triangle is so far: a face (0), a step (1), facets (2), not yet known (255) */
  onRoles?(role: Uint8Array): void;
  /** the plain solid, checked, while the steps are worked out */
  onSolid?(r: ConvertResult): void;
  /** steps as they check out */
  onSteps?(steps: { type: string; name: string }[]): void;
}
export interface MeshJobOptions { tolerance?: number; features?: boolean; exclude?: StepKey; square?: number[] }

const IDLE_MS = 90_000;
interface Slot { w: Worker; busy: boolean; queue: (() => void)[]; keys: Set<string>; idle: ReturnType<typeof setTimeout> | null }
const slots: Slot[] = [];
let seq = 0;

/** how many workers this device should run at once */
export function poolSize(): number {
  const nav = typeof navigator !== "undefined" ? (navigator as any) : {};
  const cores = nav.hardwareConcurrency ?? 2;
  const touch = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  const mem = nav.deviceMemory ?? 8;
  if (touch || cores < 4 || mem < 4) return 1;
  return Math.max(1, Math.min(3, Math.floor(cores / 2)));
}

function newSlot(): Slot {
  const s: Slot = { w: new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }), busy: false, queue: [], keys: new Set(), idle: null };
  slots.push(s);
  return s;
}
function endSlot(s: Slot) {
  if (s.idle) clearTimeout(s.idle);
  s.w.terminate();
  const i = slots.indexOf(s); if (i >= 0) slots.splice(i, 1);
  // (jobs waiting for it start on another)
  const q = s.queue.splice(0); for (const run of q) run();
}
function idleLater(s: Slot) {
  if (s.idle) clearTimeout(s.idle);
  s.idle = setTimeout(() => { if (!s.busy && !s.queue.length) endSlot(s); }, IDLE_MS);
}
/** the worker for this file: the one with its session if there is one, else a free one, else a new one while there's
 *  room, else the least busy */
function slotFor(key: string): Slot {
  const own = slots.find((s) => s.keys.has(key));
  if (own) return own;
  const free = slots.find((s) => !s.busy && !s.queue.length);
  if (free) return free;
  if (slots.length < poolSize()) return newSlot();
  return slots.reduce((a, b) => (b.queue.length < a.queue.length ? b : a));
}

/** start loading the mesh import's kernel now (say, while a file is being picked) */
export function warmMeshImport() {
  try { const s = slots[0] ?? newSlot(); idleLater(s); } catch { /* it'll start when it's needed */ }
}

import { fingerprint } from "./keys";
export { fingerprint };

/**
 * Turn a mesh into an editable part in a worker. `opts.tolerance`: how closely faces follow the mesh (mm; its own pick
 * by default); `opts.features: false`: a plain solid, no steps; `opts.exclude`: steps to leave in the solid.
 */
export function convertMesh(bytes: Uint8Array, name: string, units: "mm" | "in", onProgress: (stage: string, f: number) => void, opts: MeshJobOptions = {}, events: MeshJobEvents = {}, key = fingerprint(bytes)): MeshJob {
  // the plain solid side by side with the steps, in a worker of its own, on a device with cores to spare: the steps'
  // worker then doesn't build and check it first (a whole build and check off the steps' time — 1 s on a bracket, 27 s
  // on the storage unit), and the solid to bring in now arrives as soon as it would have anyway
  if (opts.features !== false && !(opts as any).type && events.onSolid && poolSize() >= 2 && !(opts as any).plainElsewhere) {
    let solidSeen = false;
    const plain = convertMesh(bytes, name, units, () => {}, { tolerance: opts.tolerance, square: opts.square, features: false }, {}, `${key}|plain`);
    plain.promise.then((r) => { if (!solidSeen && r.kind === "solid") { solidSeen = true; events.onSolid?.(r); } }, () => {});
    const steps = convertMesh(bytes, name, units, onProgress, { ...opts, plainElsewhere: true } as MeshJobOptions, { ...events, onSolid: (r) => { if (!solidSeen) { solidSeen = true; events.onSolid?.(r); } } }, key);
    // (once the steps are done the plain solid isn't wanted: its worker goes back to the pool, or is ended)
    steps.promise.finally(() => { if (!solidSeen) plain.cancel(); }).catch(() => {});
    return { promise: steps.promise, cancel: () => { plain.cancel(); steps.cancel(); } };
  }
  const id = ++seq;
  let settle: { resolve: (r: ConvertResult) => void; reject: (e: Error) => void };
  const promise = new Promise<ConvertResult>((resolve, reject) => { settle = { resolve, reject }; });
  let finished = false, slot: Slot | null = null, queued: (() => void) | null = null;
  let tries = 0, plainly: MeshJob | null = null;
  const start = () => {
    queued = null;
    if (finished) return;
    // (queued on a worker that's been ended since — cancelled, or fallen over: another one, waiting its turn there)
    if (!slots.includes(slot!)) {
      slot = slotFor(key);
      if (slot.busy || slot.queue.length) { queued = start; slot.queue.push(start); return; }
    }
    const s = slot!;
    s.busy = true; if (s.idle) { clearTimeout(s.idle); s.idle = null; }
    const done = () => {
      finished = true;
      s.w.removeEventListener("message", onMsg); s.w.removeEventListener("error", onErr);
      s.busy = false;
      const next = s.queue.shift(); if (next) next(); else idleLater(s);
    };
    const onMsg = (ev: MessageEvent) => {
      const m = ev.data;
      if (m.id !== id) return;
      if (m.type === "progress") onProgress(m.stage, m.f);
      else if (m.type === "mesh") events.onMesh?.(m.V, m.F);
      else if (m.type === "roles") events.onRoles?.(m.role);
      else if (m.type === "solid") events.onSolid?.(m.result);
      else if (m.type === "steps") events.onSteps?.(m.steps);
      else if (m.type === "done") { s.keys.add(key); done(); settle.resolve(m.result); }
      else if (m.type === "error") {
        // (its session was dropped: send the file again)
        if (m.error === "lost" && tries++ < 1) { s.w.removeEventListener("message", onMsg); s.w.removeEventListener("error", onErr); s.keys.delete(key); send(s, true); return; }
        // (the worker's kernel fell over: it isn't used again — the next job gets a fresh one. Looking for steps is where
        // the most is tried: the part is asked for once more without them)
        if (m.fatal) {
          console.error("the import's kernel stopped:", m.error);
          s.w.removeEventListener("message", onMsg); s.w.removeEventListener("error", onErr); endSlot(s);
          if (opts.features === false || (opts as any).type) { finished = true; settle.reject(new Error("the shape engine stopped on it")); return; }
          plainly = convertMesh(bytes, name, units, onProgress, { tolerance: opts.tolerance, square: opts.square, features: false }, {}, `${key}|plain`);
          plainly.promise.then((r) => { finished = true; if (r.kind === "solid") r.report.warnings.push("Its steps couldn't be worked out: it comes in as one solid"); settle.resolve(r); }, (e) => { finished = true; settle.reject(e); });
          return;
        }
        done(); settle.reject(new Error(m.error));
      }
    };
    const onErr = (e: ErrorEvent) => {
      if (finished) return;
      finished = true;
      s.w.removeEventListener("message", onMsg); s.w.removeEventListener("error", onErr);
      endSlot(s); // a worker that fell over isn't reused
      settle.reject(new Error(e.message || "The mesh import stopped unexpectedly"));
    };
    const send = (to: Slot, withBytes: boolean) => {
      to.w.addEventListener("message", onMsg); to.w.addEventListener("error", onErr);
      // (the worker keeps the file in its session: it's only sent when that worker hasn't got it)
      const copy = withBytes ? bytes.slice() : undefined;
      to.w.postMessage({ id, key, bytes: copy, name, units, ...opts }, copy ? [copy.buffer] : []);
    };
    send(s, !s.keys.has(key));
  };
  slot = slotFor(key);
  if (slot.busy || slot.queue.length) { queued = start; slot.queue.push(start); } else start();
  return {
    promise,
    cancel: () => {
      if (finished) return;
      finished = true;
      if (plainly) { plainly.cancel(); return; }
      if (queued && slot) { const i = slot.queue.indexOf(queued); if (i >= 0) slot.queue.splice(i, 1); }
      // the only way to stop a conversion part-way is to end its worker
      else if (slot) endSlot(slot);
      settle.reject(new Error("cancelled"));
    },
  };
}

/**
 * Make this a step: the round, hole or pocket at `at` on an imported solid (its STEP file), tried on its own — the
 * solid without it and the step that puts it back, checked against the solid; or a "mesh" result saying why not
 */
export function makeStepAt(step: Uint8Array, name: string, units: "mm" | "in", at: [number, number, number], onProgress: (stage: string, f: number) => void = () => {}): MeshJob {
  // (a key of its own: the solid is sent every time, nothing about it kept)
  return convertMesh(step, name, units, onProgress, { type: "at", at } as MeshJobOptions, {}, `at:${Date.now().toString(36)}:${++seq}`);
}

// ------------------------------------------------------------------ results remembered on this device
const VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";
const MAX_KEPT = 12;
let store: ReturnType<typeof createStore> | null = null;
const db = () => (store ??= createStore("dadcad-mesh-import", "results"));

/** a result worked out before for this file and these choices (by the file's fingerprint), if it's still kept */
export async function rememberedResult(key: string, optsKey: string): Promise<ConvertResult | null> {
  try { return ((await get(`${VERSION}|${key}|${optsKey}`, db())) as ConvertResult | undefined) ?? null; } catch { return null; }
}
/** keep a finished result for next time (the most recent dozen are kept) */
export async function rememberResult(key: string, optsKey: string, r: ConvertResult): Promise<void> {
  try {
    const k = `${VERSION}|${key}|${optsKey}`;
    await set(k, r, db());
    const index = ((await get("index", db())) as string[] | undefined)?.filter((x) => x !== k) ?? [];
    index.push(k);
    while (index.length > MAX_KEPT) await del(index.shift()!, db());
    await set("index", index, db());
  } catch { /* private browsing, or out of room: it's only a shortcut */ }
}

export const BODY_PLACEHOLDER = "__mesh_import__";
