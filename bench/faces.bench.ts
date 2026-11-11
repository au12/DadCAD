// dev aid: a STEP file's faces — kind, size, middle, axis — one per line. Usage: node bench/faces.mjs <file.step>
import { readFileSync } from "node:fs";
import { loadKernel } from "../tests/kernels";
import { useKernel, K } from "../src/kernel/geom";
useKernel(await loadKernel("wasmlib"));
const s: any = await K.importStep(new Uint8Array(readFileSync(process.env.STEPF!)));
const r = (v: number[]) => v.map((x) => Math.round(x * 100) / 100).join(",");
for (const f of s.faces) {
  const i = f.info, b = f.bbox();
  const c = [0, 1, 2].map((k) => (b[0][k] + b[1][k]) / 2), d = [0, 1, 2].map((k) => b[1][k] - b[0][k]);
  console.log(f.geomType.padEnd(18), "c", r(c), "size", r(d), i.axis ? "axis " + r(i.axis) : "", i.radius != null ? "R " + i.radius.toFixed(3) : "", i.minor != null ? "r " + (+i.minor).toFixed(3) : "", JSON.stringify(Object.keys(i)));
}
