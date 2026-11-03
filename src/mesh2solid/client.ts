// Main-thread side of the mesh import: one worker per conversion, ended when it's done or cancelled.
import type { ConvertResult } from "./pipeline";

export interface MeshJob { promise: Promise<ConvertResult>; cancel(): void }

export function convertMesh(bytes: Uint8Array, name: string, units: "mm" | "in", onProgress: (stage: string, f: number) => void): MeshJob {
  const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
  let settle: { resolve: (r: ConvertResult) => void; reject: (e: Error) => void };
  const promise = new Promise<ConvertResult>((resolve, reject) => { settle = { resolve, reject }; });
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === "progress") onProgress(m.stage, m.f);
    else if (m.type === "done") { worker.terminate(); settle.resolve(m.result); }
    else if (m.type === "error") { worker.terminate(); settle.reject(new Error(m.error)); }
  };
  worker.onerror = (e) => { worker.terminate(); settle.reject(new Error(e.message || "The mesh import stopped unexpectedly")); };
  const copy = bytes.slice();
  worker.postMessage({ bytes: copy, name, units }, [copy.buffer]);
  return { promise, cancel: () => { worker.terminate(); settle.reject(new Error("cancelled")); } };
}

export const BODY_PLACEHOLDER = "__mesh_import__";
