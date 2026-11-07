/// <reference lib="webworker" />
// Mesh import worker: its own OpenCascade, so a long conversion never holds up the model on screen. It's loaded as
// soon as the worker starts (the app starts it while you pick a file), and kept for the next file; one conversion at
// a time. The app ends the worker when it's been idle a while, or to cancel a conversion.
import opencascade from "replicad-opencascadejs";
import ocWasm from "replicad-opencascadejs/wasm?url";
import { useKernel } from "../kernel/geom";
import { occtKernel } from "../kernel/geom/occt";
import { meshToSolid } from "./pipeline";

let ocReady: Promise<any> | null = null;
const loadOC = () => (ocReady ??= (opencascade as any)({ locateFile: () => ocWasm }).then((oc: any) => { useKernel(occtKernel(oc)); return oc; }));
loadOC(); // start straight away

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data as { type?: "warm"; id?: number; bytes: Uint8Array; name: string; units: "mm" | "in"; features?: boolean };
  if (msg.type === "warm") return;
  const { id, bytes, name, units, features } = msg;
  const post = (m: any, transfer: Transferable[] = []) => (self as any).postMessage({ ...m, id }, transfer);
  try {
    let oc: any = null;
    const ready = loadOC();
    // (only says so when it actually has to wait)
    const t = setTimeout(() => post({ type: "progress", stage: "Getting ready", f: 0 }), 50);
    oc = await ready; clearTimeout(t);
    const res = await meshToSolid(oc, bytes, name, { units, features }, (stage, f) => post({ type: "progress", stage, f }));
    if (res.kind === "solid") post({ type: "done", result: res }, [res.brep.buffer]);
    else post({ type: "done", result: res });
  } catch (e: any) {
    post({ type: "error", error: String(e?.message ?? e) });
  }
};
