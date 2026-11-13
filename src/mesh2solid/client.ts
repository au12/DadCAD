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
export interface MeshJobOptions { tolerance?: number; features?: boolean; exclude?: StepKey }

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

/** a quick fingerprint of a file's bytes (not cryptographic: it only has to tell files apart) */
export function fingerprint(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5 | 0, h2 = 0x9747b28c | 0;
  const n4 = bytes.length >>> 2;
  const words = bytes.byteOffset % 4 === 0 ? new Uint32Array(bytes.buffer, bytes.byteOffset, n4) : new Uint32Array(bytes.slice(0, n4 * 4).buffer);
  for (let i = 0; i < n4; i++) { const w = words[i]; h1 = Math.imul(h1 ^ w, 0x01000193); h2 = Math.imul(h2 + w, 0x5bd1e995) ^ (h2 >>> 15); }
  for (let i = n4 * 4; i < bytes.length; i++) { h1 = Math.imul(h1 ^ bytes[i], 0x01000193); h2 = Math.imul(h2 + bytes[i], 0x5bd1e995); }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${bytes.length.toString(36)}`;
}

/**
 * Turn a mesh into an editable part in a worker. `opts.tolerance`: how closely faces follow the mesh (mm; its own pick
 * by default); `opts.features: false`: a plain solid, no steps; `opts.exclude`: steps to leave in the solid.
 */
export function convertMesh(bytes: Uint8Array, name: string, units: "mm" | "in", onProgress: (stage: string, f: number) => void, opts: MeshJobOptions = {}, events: MeshJobEvents = {}, key = fingerprint(bytes)): MeshJob {
  const id = ++seq;
  let settle: { resolve: (r: ConvertResult) => void; reject: (e: Error) => void };
  const promise = new Promise<ConvertResult>((resolve, reject) => { settle = { resolve, reject }; });
  let finished = false, slot: Slot | null = null, queued: (() => void) | null = null;
  let tries = 0;
  const start = () => {
    queued = null;
    if (finished) return;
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
      if (queued && slot) { const i = slot.queue.indexOf(queued); if (i >= 0) slot.queue.splice(i, 1); }
      // the only way to stop a conversion part-way is to end its worker
      else if (slot) endSlot(slot);
      settle.reject(new Error("cancelled"));
    },
  };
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
