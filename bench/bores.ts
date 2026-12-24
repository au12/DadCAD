// Blocks, rods, sleeves and blocks with those taken out, put flush against one another, held to counting them (random.ts).
//   N=100 SEED=1 node bench/run-ts.mjs bench/bores.ts       parts of twelve pieces each, first number; OUT=file saves what's wrong
import { writeFileSync } from "node:fs";
import { build } from "../tests/lib";
import { boresRun } from "./random";

await build([]);
const e = process.env;
let shown = 0;
const r = await boresRun({ parts: +(e.N ?? 100), seed: +(e.SEED ?? 1), show: (w) => { if (shown++ < 12) console.log(`${w.at} ${w.what}: ${w.text}`); } });
if (e.OUT) writeFileSync(e.OUT, JSON.stringify(r.wrong));
console.log(`seed ${e.SEED ?? 1}: ${r.text}`);
