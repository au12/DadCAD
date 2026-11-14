// dev aid: PROBE_STEP=file PROBE_STEPS=json-file → the steps on the STEP solid, one evaluation; prints each step's result
import { readFileSync } from "node:fs";
import { loadKernel } from "../tests/kernels";
import { useKernel } from "../src/kernel/geom";
import { Engine } from "../src/kernel/engine";
import { newDoc } from "../src/core/types";
useKernel(await loadKernel("wasmlib"));
const step = readFileSync(process.env.PROBE_STEP!);
const b64 = Buffer.from(step).toString("base64");
const steps = JSON.parse(readFileSync(process.env.PROBE_STEPS!, "utf8"));
const imp = { id: "__mesh_import__", name: "Import", type: "import", format: "step", fileName: "x.step", data: b64 };
const eng = new Engine("preview"); eng.meshes = false;
const sets: any[][] = process.env.PROBE_EACH ? steps.map((s: any) => [s]) : process.env.PROBE_PREFIX ? steps.map((_: any, i: number) => steps.slice(0, i + 1)) : [steps];
for (const set of sets) {
  const doc = newDoc("probe"); doc.features = [imp as any, ...set];
  const r = await eng.evaluate(doc);
  const sh = (eng as any).state.get("__mesh_import__")?.shape;
  const vol = sh ? (await import("../src/mesh2solid/measure")).measure(sh, 0.01).volume.toFixed(1) : "-";
  console.log(set.map((s: any) => s.name).join(" + "), "vol", vol, "→", r.status.map((s: any) => `${s.id === "__mesh_import__" ? "imp" : (set.find((x: any) => x.id === s.id)?.name ?? s.id)}:${s.error ? "ERR " + s.error : s.warning ? "WARN " + s.warning : "ok"} ${Math.round(s.ms)}ms`).join(" | "), "faces", sh?.faces.length);
}
if (process.env.PROBE_FACES) { const doc = newDoc("probe"); doc.features = [imp as any]; await eng.evaluate(doc); const sh = (eng as any).state.get("__mesh_import__")?.shape; for (const f of sh.faces) console.log(f.geomType, f.area().toFixed(3), JSON.stringify(f.edges.map((e: any) => [e.startPoint.map((x: number) => +x.toFixed(2)), e.endPoint.map((x: number) => +x.toFixed(2))]))); }
