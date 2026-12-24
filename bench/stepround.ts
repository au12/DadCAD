// Round parts put together at random, written as STEP and read back, their seams taken out first as most other CAD programs
// write them (random.ts).
//   N=100 SEED=1 node bench/run-ts.mjs bench/stepround.ts     parts, first number; SEAMS=1 leaves them in; DIGITS=6 rounds every
//   number; SAVE=dir writes the files that go wrong there
import { writeFileSync } from "node:fs";
import { build } from "../tests/lib";
import { stepRun } from "./random";

await build([]);
const e = process.env;
let shown = 0;
const r = await stepRun({ parts: +(e.N ?? 100), seed: +(e.SEED ?? 1), seams: !!e.SEAMS, digits: e.DIGITS ? +e.DIGITS : undefined, show: (w) => { if (shown++ < 12) console.log(`${w.at} ${w.what}: ${w.text}`); }, save: e.SAVE ? (at, text) => writeFileSync(`${e.SAVE}/stepround-${e.SEED ?? 1}-${at}.step`, text) : undefined });
console.log(`seed ${e.SEED ?? 1}: ${r.text}`);
