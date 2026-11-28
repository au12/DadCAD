/// <reference lib="webworker" />
// Mesh import worker: its own WASMLib, so a long conversion never holds up the model on screen. The kernel starts
// loading as soon as the worker starts (the app starts it while you pick a file), but reading the file and finding
// its faces don't need it, so they don't wait for it. One conversion at a time; each file's session (its mesh read once,
// its faces per tolerance, its results) is kept for whatever's asked next. The app ends the worker when it's been idle
// a while, or to cancel a conversion.
import wasmlibWasm from "wasmlib/wasmlib.wasm?url";
import manifoldWasm from "manifold-3d/manifold.wasm?url";
import { useKernel } from "../kernel/geom";
import { loadWasmlib } from "../kernel/geom/wasmlib";
import { ImportSession } from "./session";
import { setJoinWasm } from "./join";
import { stepAt } from "./makestep";
import type { ConvertResult, StepKey } from "./pipeline";

let kernelReady: Promise<void> | null = null;
const loadKernel = () => (kernelReady ??= loadWasmlib(wasmlibWasm).then((k) => { useKernel(k); }));
loadKernel(); // start straight away
// (Manifold, to join a file's overlapping pieces, is loaded only when a file has some: see join.ts)
setJoinWasm(manifoldWasm);

/** the files worked on lately (two: the one in hand and the one before) */
const sessions = new Map<string, ImportSession>();
function session(key: string, bytes: Uint8Array | undefined, name: string): ImportSession | null {
  let s = sessions.get(key);
  if (s) { sessions.delete(key); sessions.set(key, s); return s; }
  if (!bytes) return null;
  s = new ImportSession(key, bytes, name);
  sessions.set(key, s);
  if (sessions.size > 2) sessions.delete(sessions.keys().next().value!);
  return s;
}

/** a result's arrays, copied (the session keeps its own: sending them over must not take them away) */
function viewBuffers(r: ConvertResult): Transferable[] {
  const v = r.report.view;
  return v ? [v.V.buffer, v.F.buffer, v.role.buffer, v.off.buffer, v.offDist.buffer, ...(v.part ? [v.part.V.buffer, v.part.F.buffer] : []), ...(v.step ? [v.step.buffer] : [])] : [];
}
function copyOut(r: ConvertResult): { r: ConvertResult; transfer: Transferable[] } {
  const c = structuredClone(r);
  return { r: c, transfer: [...viewBuffers(c), ...(c.kind === "solid" ? [c.step.buffer] : [])] };
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { type?: "warm" | "at"; id?: number; key: string; bytes?: Uint8Array; name: string; units: "mm" | "in"; features?: boolean; tolerance?: number; exclude?: StepKey; square?: number[]; at?: [number, number, number]; plainElsewhere?: boolean };
  if (msg.type === "warm") return;
  const { id, key, bytes, name, units, features, tolerance, exclude, square, plainElsewhere } = msg;
  const post = (m: any, transfer: Transferable[] = []) => (self as any).postMessage({ ...m, id }, transfer);
  // Make this a step: an imported solid (a STEP file) and the point tapped on it
  if (msg.type === "at") {
    try {
      await loadKernel();
      const res = await stepAt(bytes!, name, units, msg.at!, (stage, f) => post({ type: "progress", stage, f }));
      const c = copyOut(res);
      post({ type: "done", result: c.r }, c.transfer);
    } catch (e: any) { post({ type: "error", error: String(e?.message ?? e), fatal: isTrap(e) }); }
    return;
  }
  try {
    const s = session(key, bytes, name);
    if (!s) { post({ type: "error", error: "lost" }); return; }
    let kernelDone = false;
    loadKernel().then(() => { kernelDone = true; });
    // (only says so when it actually has to wait)
    const ready = async () => { if (!kernelDone) post({ type: "progress", stage: "Getting ready", f: 0.7 }); await loadKernel(); };
    const res = await s.run({ units, features, tolerance, exclude, square, plainElsewhere }, ready, (stage, f) => post({ type: "progress", stage, f }), {
      onMesh: (V, F) => { const v = Float32Array.from(V), f = Uint32Array.from(F); post({ type: "mesh", V: v, F: f }, [v.buffer, f.buffer]); },
      onRoles: (role, final) => post({ type: "roles", role, final }, [role.buffer]),
      onSolid: (r) => { const c = copyOut(r); post({ type: "solid", result: c.r }, c.transfer); },
      onSteps: (steps) => post({ type: "steps", steps }),
    });
    const c = copyOut(res);
    post({ type: "done", result: c.r }, c.transfer);
  } catch (e: any) {
    // (the kernel itself fell over — a WebAssembly trap: what's in its memory can't be trusted after it, so this worker
    // isn't used again)
    post({ type: "error", error: String(e?.message ?? e), fatal: isTrap(e) });
  }
};

/** a WebAssembly trap (memory out of bounds, unreachable…): the module's memory may be left inconsistent */
function isTrap(e: unknown): boolean {
  return (typeof WebAssembly !== "undefined" && e instanceof WebAssembly.RuntimeError) || /memory access out of bounds|unreachable|RuntimeError/.test(String((e as any)?.message ?? e));
}
