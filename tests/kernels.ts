// The backends the tests and benchmarks can run DadCAD's engine on, by name (DADCAD_KERNEL=…). Each is loaded only
// when asked for: the app itself only ever loads OpenCascade (src/kernel/worker.ts).
import type { GeomKernel } from "../src/kernel/geom";

export const KERNEL_NAMES = ["occt", "smlib", "wasmlib", "occtwasm"] as const;
export type KernelName = (typeof KERNEL_NAMES)[number];

/** `oc`: the opencascade.js module, already loaded (the OpenCascade backend wraps it) */
export async function loadKernel(name: KernelName, oc?: any): Promise<GeomKernel> {
  switch (name) {
    case "occt": return (await import("../src/kernel/geom/occt")).occtKernel(oc);
    case "smlib": return (await import("../src/kernel/geom/smlib")).smlib;
    case "wasmlib": return (await import("../src/kernel/geom/wasmlib")).loadWasmlib();
    case "occtwasm": return (await import("../src/kernel/geom/occtwasm")).loadOcctWasm();
  }
  throw new Error(`no kernel called ${name} (one of ${KERNEL_NAMES.join(", ")})`);
}
