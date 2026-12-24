// Parts joined with, cut by and overlapped with copies of themselves a hair away (random.ts): right or refused, and the kernel never falls.
//   N=100 SEED=1 node bench/run-ts.mjs bench/copies.ts       parts, first number; OUT=file saves what's wrong; SAY=1 shows the refusals too
import { writeFileSync } from "node:fs";
import { build } from "../tests/lib";
import { copiesRun } from "./random";

await build([]);
const e = process.env;
let shown = 0;
const r = await copiesRun({ parts: +(e.N ?? 100), seed: +(e.SEED ?? 1), show: (w) => { if ((e.SAY || !/refused/.test(w.what)) && shown++ < 24) console.log(`${w.at} ${w.what}: ${w.text}`); } });
if (e.OUT) writeFileSync(e.OUT, JSON.stringify(r.wrong));
console.log(`seed ${e.SEED ?? 1}: ${r.text}`);
