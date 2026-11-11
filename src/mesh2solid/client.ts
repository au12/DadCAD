// Main-thread side of the mesh import. One worker, kept warm: it's started while you pick a file (so its kernel is
// loaded by the time the file arrives), reused for the next file, and ended after a while with nothing to do — or at
// once to cancel a conversion.
import type { ConvertResult } from "./pipeline";

export interface MeshJob { promise: Promise<ConvertResult>; cancel(): void }

const IDLE_MS = 90_000;
let warm: Worker | null = null;
let busy = false;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;

function endWarm() {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  warm?.terminate(); warm = null; busy = false;
}
function idleLater() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (!busy) endWarm(); }, IDLE_MS);
}
function getWorker(): Worker {
  if (!warm) warm = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  return warm;
}

/** start loading the mesh import's kernel now (say, while a file is being picked) */
export function warmMeshImport() {
  try { getWorker(); idleLater(); } catch { /* it'll start when it's needed */ }
}

/** `opts.tolerance`: how closely faces follow the mesh (mm; its own pick by default); `opts.features: false`: a plain
 *  solid, no steps */
export function convertMesh(bytes: Uint8Array, name: string, units: "mm" | "in", onProgress: (stage: string, f: number) => void, opts: { tolerance?: number; features?: boolean } = {}): MeshJob {
  // a second conversion while one runs (it shouldn't happen) gets a worker of its own
  const own = busy;
  const worker = own ? new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }) : getWorker();
  if (!own) { busy = true; if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } }
  const id = ++seq;
  let settle: { resolve: (r: ConvertResult) => void; reject: (e: Error) => void };
  const promise = new Promise<ConvertResult>((resolve, reject) => { settle = { resolve, reject }; });
  let finished = false;
  const finish = () => {
    finished = true;
    worker.removeEventListener("message", onMsg); worker.removeEventListener("error", onErr);
    if (own) worker.terminate(); else { busy = false; idleLater(); }
  };
  const onMsg = (ev: MessageEvent) => {
    const m = ev.data;
    if (m.id !== id) return;
    if (m.type === "progress") onProgress(m.stage, m.f);
    else if (m.type === "done") { finish(); settle.resolve(m.result); }
    else if (m.type === "error") { finish(); settle.reject(new Error(m.error)); }
  };
  const onErr = (e: ErrorEvent) => {
    if (finished) return;
    finish();
    if (!own) endWarm(); // a worker that fell over isn't reused
    settle.reject(new Error(e.message || "The mesh import stopped unexpectedly"));
  };
  worker.addEventListener("message", onMsg); worker.addEventListener("error", onErr);
  const copy = bytes.slice();
  worker.postMessage({ id, bytes: copy, name, units, ...opts }, [copy.buffer]);
  return {
    promise,
    cancel: () => {
      if (finished) return;
      finished = true;
      worker.removeEventListener("message", onMsg); worker.removeEventListener("error", onErr);
      // the only way to stop a conversion part-way is to end its worker
      if (own) worker.terminate(); else endWarm();
      settle.reject(new Error("cancelled"));
    },
  };
}

export const BODY_PLACEHOLDER = "__mesh_import__";
