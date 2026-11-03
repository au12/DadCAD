/// <reference lib="webworker" />
// Mesh import worker: its own OpenCascade, so a long conversion never holds up the model on screen. One conversion
// per worker; the app ends the worker when it's done (or cancelled).
import opencascade from "replicad-opencascadejs";
import ocWasm from "replicad-opencascadejs/wasm?url";
import * as R from "replicad";
import { meshToSolid } from "./pipeline";

let oc: any = null;
self.onmessage = async (ev: MessageEvent) => {
  const { bytes, name, units, features } = ev.data as { bytes: Uint8Array; name: string; units: "mm" | "in"; features?: boolean };
  const post = (m: any, transfer: Transferable[] = []) => (self as any).postMessage(m, transfer);
  try {
    if (!oc) {
      post({ type: "progress", stage: "Getting ready", f: 0 });
      oc = await (opencascade as any)({ locateFile: () => ocWasm });
      R.setOC(oc);
    }
    const res = await meshToSolid(oc, bytes, name, { units, features }, (stage, f) => post({ type: "progress", stage, f }));
    if (res.kind === "solid") post({ type: "done", result: res }, [res.brep.buffer]);
    else post({ type: "done", result: res });
  } catch (e: any) {
    post({ type: "error", error: String(e?.message ?? e) });
  }
};
