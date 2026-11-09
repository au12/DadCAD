// Shared set-up for the engine tests: the geometry kernel and solver loaded in Node, an Engine, and small checks.
import opencascade from "replicad-opencascadejs";
import { K, useKernel, type GeomKernel, type Shape } from "../src/kernel/geom";
import { occtKernel } from "../src/kernel/geom/occt";
import { fileURLToPath } from "url";
import { Engine } from "../src/kernel/engine";
import { newDoc, STD_PLANES, type CadDoc } from "../src/core/types";

const g = globalThis as any;
if (!g.__dadcadOC) {
  const wasm = fileURLToPath(new URL("../node_modules/replicad-opencascadejs/dist/replicad_single.wasm", import.meta.url));
  g.__dadcadOC = await (opencascade as any)({ locateFile: () => wasm });
  g.__dadcadKernel = occtKernel(g.__dadcadOC);
}
// the engine tests run on WASMLib, the app's kernel; DADCAD_KERNEL=occt | smlib | occtwasm runs them on another
// backend (see docs/kernel.md)
const which = process.env.DADCAD_KERNEL ?? "wasmlib";
const occtK = g.__dadcadKernel as GeomKernel;
if (!g.__dadcadWasmlib) g.__dadcadWasmlib = await (await import("./kernels")).loadKernel("wasmlib");
if (which !== "occt" && !g.__dadcadAlt) {
  g.__dadcadAlt = which === "wasmlib" ? g.__dadcadWasmlib : await (await import("./kernels")).loadKernel(which as any, g.__dadcadOC);
  g.__dadcadKernel = g.__dadcadAlt;
}
useKernel(g.__dadcadKernel);
/** the OpenCascade module (for tests that compare with it) */
export const oc = g.__dadcadOC;
/** the OpenCascade backend (for building shapes to import, and comparing) */
export const occt = occtK;
/** WASMLib's backend, whatever kernel the tests run on (mesh import always runs on it, as in the app) */
export const wasmlibK = g.__dadcadWasmlib as GeomKernel;
/** run `f` with OpenCascade as the kernel */
export async function withOcct<T>(f: () => Promise<T>): Promise<T> {
  const before = K;
  useKernel(occtK);
  try { return await f(); } finally { useKernel(before); }
}
/** run `f` with WASMLib as the kernel, as mesh import's own worker does */
export async function withWasmlib<T>(f: () => Promise<T>): Promise<T> {
  const before = K;
  useKernel(wasmlibK);
  try { return await f(); } finally { useKernel(before); }
}
export { K, STD_PLANES };
g.__dadcadTests ??= { pass: 0, fail: 0, failures: [] as string[] };
const T = g.__dadcadTests;

export function check(name: string, ok: boolean, detail = "") {
  if (ok) { T.pass++; console.log(`  ok   ${name}`); }
  else { T.fail++; T.failures.push(name); console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`); }
}
export const near = (a: number, b: number, tol = 1e-3) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

/** a fresh Engine and the result of evaluating these features (plain JSON, as saved) */
export async function build(features: any[], params: { name: string; expr: string }[] = []) {
  const eng = new Engine();
  const doc: CadDoc = newDoc("test"); doc.features.push(...features); doc.params = params;
  const r = await eng.evaluate(doc);
  const problems = r.status.filter((s) => s.error).map((s) => `${s.id}: ${s.error}`);
  const shape = (id: string) => (eng as any).state.get(id)?.shape as Shape | undefined;
  const volume = (id: string) => { const s = shape(id); return s ? s.volume() : 0; };
  return { eng, doc, r, problems, shape, volume };
}

// feature builders, in the saved-file shape
export const XY = STD_PLANES.XY;
export const box = (id: string, w: number, d: number, h: number, o: Partial<{ op: string; targets: string[]; at: number[] }> = {}) =>
  ({ id, name: id, type: "primitive", shape: "box", params: { width: String(w), depth: String(d), height: String(h) }, plane: XY, offset: (o.at ?? [0, 0, 0]).map(String), rotate: "0", centered: false, op: o.op ?? "new", targets: o.targets ?? [] });
export const cylinder = (id: string, dia: number, h: number, o: Partial<{ op: string; targets: string[]; at: number[] }> = {}) =>
  ({ id, name: id, type: "primitive", shape: "cylinder", params: { diameter: String(dia), height: String(h) }, plane: XY, offset: (o.at ?? [0, 0, 0]).map(String), rotate: "0", centered: false, op: o.op ?? "new", targets: o.targets ?? [] });
/** a closed polygon sketch on a plane (local 2D points) */
export function polySketch(id: string, pts: number[][], plane: any = XY) {
  const points = pts.map(([x, y], i) => ({ id: `${id}p${i}`, x, y }));
  return { id, name: id, type: "sketch", plane, points, entities: points.map((p, i) => ({ id: `${id}l${i}`, kind: "line", p1: p.id, p2: points[(i + 1) % points.length].id })), constraints: [] };
}
