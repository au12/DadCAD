// dev aid: evaluate a saved .dadcad document in Node and list each step's error / warning. Usage: node bench/doc.mjs <file>
import { readFileSync } from "node:fs";
import { loadKernel } from "../tests/kernels";
import { useKernel } from "../src/kernel/geom";
import { Engine } from "../src/kernel/engine";
useKernel(await loadKernel("wasmlib"));
const doc = JSON.parse(readFileSync(process.env.DOCF!, "utf8"));
const eng = new Engine();
const t0 = performance.now();
const res = await eng.evaluate(doc);
console.log("evaluated in", Math.round(performance.now() - t0), "ms");
for (const f of doc.features) { const s = res.status.find((x: any) => x.id === f.id); console.log(f.type, f.name, s?.error ? "ERROR " + s.error : "", s?.warning ? "WARN " + s.warning : "", s?.ms != null ? s.ms + " ms" : ""); }
