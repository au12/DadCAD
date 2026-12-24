// Boxes on a whole-number grid joined, cut and overlapped, against counting the cubes (random.ts).
//   N=300 SEED=1 node bench/run-ts.mjs bench/cubes.ts       parts of ten boxes each, first number; OUT=file saves what's wrong
import { writeFileSync } from "node:fs";
import { build } from "../tests/lib";
import { cubesRun } from "./random";

await build([]);
const e = process.env;
let shown = 0;
const r = await cubesRun({ parts: +(e.N ?? 300), seed: +(e.SEED ?? 1), show: (w) => { if (shown++ < 12) console.log(`${w.at} ${w.what}: ${w.text}`); } });
if (e.OUT) writeFileSync(e.OUT, JSON.stringify(r.wrong));
console.log(`seed ${e.SEED ?? 1}: ${r.text}`);
