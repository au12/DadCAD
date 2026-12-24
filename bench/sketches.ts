// Closed outlines of lines, arcs and splines drawn as sketches and pushed, turned, swept and lofted, against the outline's own area
// and middle (random.ts).
//   N=300 SEED=1 STEPS=push,turn node bench/run-ts.mjs bench/sketches.ts       outlines, first number; OUT=file saves what's wrong
import { writeFileSync } from "node:fs";
import { build } from "../tests/lib";
import { sketchRun } from "./random";

await build([]);
const e = process.env;
let shown = 0;
const r = await sketchRun({ outlines: +(e.N ?? 300), seed: +(e.SEED ?? 1), steps: e.STEPS?.split(","), splines: e.SPLINES !== "0", show: (w) => { if (shown++ < +(e.SHOW ?? 12)) console.log(`${w.at} ${w.what}: ${w.text}`); } });
if (e.OUT) writeFileSync(e.OUT, JSON.stringify(r.wrong));
console.log(`seed ${e.SEED ?? 1}: ${r.text}`);
