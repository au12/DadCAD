// The closed shapes found in sketches of lines, circles, arcs, rectangles and splines dropped anywhere, against filling the
// sheet in from the outside (random.ts). A change to core/regions.ts or core/crossings.ts runs a few thousand.
//   N=1500 SEED=1 node bench/run-ts.mjs bench/shapes.ts       sketches, first number; OUT=file saves what's wrong
import { writeFileSync } from "node:fs";
import { shapesRun } from "./random";

const e = process.env;
let shown = 0;
const r = shapesRun({ sketches: +(e.N ?? 1500), seed: +(e.SEED ?? 1), show: (w) => { if (shown++ < 12) console.log(`${w.at} ${w.what}: ${w.text}`); } });
if (e.OUT) writeFileSync(e.OUT, JSON.stringify(r.wrong));
console.log(`seed ${e.SEED ?? 1}: ${r.text}`);
