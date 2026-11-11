/// <reference lib="webworker" />
// Mesh import worker: its own WASMLib, so a long conversion never holds up the model on screen. It's loaded as soon
// as the worker starts (the app starts it while you pick a file), and kept for the next file; one conversion at a
// time. The app ends the worker when it's been idle a while, or to cancel a conversion.
import wasmlibWasm from "wasmlib/wasmlib.wasm?url";
import { useKernel } from "../kernel/geom";
import { loadWasmlib } from "../kernel/geom/wasmlib";
import { meshToSolid } from "./pipeline";

let kernelReady: Promise<void> | null = null;
const loadKernel = () => (kernelReady ??= loadWasmlib(wasmlibWasm).then((k) => { useKernel(k); }));
loadKernel(); // start straight away

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { type?: "warm"; id?: number; bytes: Uint8Array; name: string; units: "mm" | "in"; features?: boolean; tolerance?: number };
  if (msg.type === "warm") return;
  const { id, bytes, name, units, features, tolerance } = msg;
  const post = (m: any, transfer: Transferable[] = []) => (self as any).postMessage({ ...m, id }, transfer);
  try {
    const ready = loadKernel();
    // (only says so when it actually has to wait)
    const t = setTimeout(() => post({ type: "progress", stage: "Getting ready", f: 0 }), 50);
    await ready; clearTimeout(t);
    const res = await meshToSolid(bytes, name, { units, features, tolerance }, (stage, f) => post({ type: "progress", stage, f }));
    const v = res.report.view;
    const views: Transferable[] = v ? [v.V.buffer, v.F.buffer, v.role.buffer, v.off.buffer] : [];
    if (res.kind === "solid") post({ type: "done", result: res }, [res.step.buffer, ...views]);
    else post({ type: "done", result: res }, views);
  } catch (e: any) {
    post({ type: "error", error: String(e?.message ?? e) });
  }
};
