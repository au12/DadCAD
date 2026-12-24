// Random parts out as a mesh, as an STL is written, and back through the mesh import: what comes back is held to the part the mesh was made
// from — its volume, how many faces it has, whether it's a solid at all. No download needed, and the right answer known exactly.
//   N=40 SEED=1 node bench/run-ts.mjs bench/meshround.ts      TOL=0.1,0.02 how coarse the meshes are (mm); STEPS=1 to have its steps found
//   as well; SLANT=1 for slanted sides; SPLINES=1 for parts with spline faces too; FROM=12 N=13 only part 12; SAVE=dir to keep the STL of each that's off
import { mkdirSync, writeFileSync } from "node:fs";
import { build, withWasmlib } from "../tests/lib";
import { meshRun, tally } from "./random";
const e = process.env, SEED = +(e.SEED ?? 1);
await build([]);
if (e.DBG) Object.assign(globalThis, { PIPEDBG: true, BREPDBG: true });
const r = await withWasmlib(() => meshRun({
  parts: +(e.N ?? 40), seed: SEED, from: +(e.FROM ?? 0), tols: (e.TOL ?? "0.1,0.02").split(",").map(Number), steps: !!e.STEPS, splines: !!e.SPLINES,
  show: (w) => console.log(`${w.at}: ${w.what} | ${w.text}`),
  save: e.SAVE ? (at, bytes) => { mkdirSync(e.SAVE!, { recursive: true }); writeFileSync(`${e.SAVE}/seed${SEED}-${at.replace(/[^\w.]+/g, "-")}.stl`, bytes); } : undefined,
  look: e.DBG ? (at, ref) => { for (const f of ref.shape.faces) console.log("  its face", at, f.geomType, f.area().toFixed(3), f.center.map((x: number) => x.toFixed(2)).join(",")); } : undefined,
}));
console.log(`seed ${SEED}: ${r.done} meshes in ${(r.ms / 1000).toFixed(0)} s: ${r.exact} the part itself, ${r.nearly} nearly, ${r.wrong.length} not right ${tally(r.wrong)}; ${r.left} parts with spline faces left out; slowest ${(r.slowest / 1000).toFixed(1)} s`);
