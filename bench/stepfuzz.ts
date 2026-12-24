// Random everyday parts, step by step, on DadCAD's kernel (SMLib) and on OpenCascade 7: where do they differ? Every tool
// that makes or changes a solid takes its turn. A difference isn't always DadCAD's mistake: look at each.
//   N=100 SEED=1 node bench/run-ts.mjs bench/stepfuzz.ts        parts and first number; KINDS="revolve,loft" for some tools only
//   OUT=/tmp/steps.json saves the ones that differ
import { withOcct } from "../tests/lib";
import { first, KINDS, pick, rnd, run, start, step } from "./steps";
import { writeFileSync } from "node:fs";
const N = +(process.env.N ?? 60), SEED = +(process.env.SEED ?? 1);
start(SEED);
// (a fall is said on the console, and the kernel started afresh: the step only looks refused)
let fallen = 0, falls = 0; const err = console.error; console.error = (...a: any[]) => { if (/the kernel stopped/.test(String(a[0]))) fallen++; err(...a); };
const tally: Record<string, { n: number; ours: number; theirs: number; both: number; differ: number }> = {}, cases: any[] = [];
let steps = 0, ta = 0, tb = 0;
for (let k = 0; k < N; k++) {
  const feats: any[] = [first()];
  let ref = await run(feats, "b");
  for (let j = 0, n = 3 + Math.floor(rnd() * 4); j < n; j++) {
    const kind = pick(KINDS), bb = ref.t?.r.bodies.find((x: any) => x.id === "b")?.bbox; if (!bb) break;
    let add: any[] | null; try { add = step(kind, `s${j}`, ref, bb); } catch { continue; } if (!add) continue; steps++;
    const next = [...feats, ...add], id = add[add.length - 1].id; fallen = 0; const a = await run(next, id), b = await withOcct(() => run(next, id)); ta += a.ms; tb += b.ms;
    if (fallen) { falls++; cases.push({ k, kind, what: "the kernel fell", feats: next }); console.log(`#${k}.${j} ${kind}: THE KERNEL FELL`); if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(cases)); }
    const t = (tally[kind] ??= { n: 0, ours: 0, theirs: 0, both: 0, differ: 0 }); t.n++; const badA = !!a.err || !a.valid, badB = !!b.err || !b.valid; let what = "";
    if (badA && badB) t.both++; else if (badA) { t.ours++; what = `ours fails: ${a.err ?? "invalid"} | theirs ${b.vol.toFixed(1)}`; } else if (badB) t.theirs++;
    else if (Math.abs(a.vol - b.vol) > Math.max(1e-3 * b.vol, 0.5)) { t.differ++; what = `volumes ${a.vol.toFixed(2)} and theirs ${b.vol.toFixed(2)} (${(((a.vol - b.vol) / b.vol) * 100).toFixed(2)}%)`; }
    if (what) { cases.push({ k, kind, what, feats: next }); console.log(`#${k}.${j} ${kind}: ${what}`); if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify(cases)); }
    if (!badA && !badB && !what && kind !== "split") { feats.push(...add); ref = a; }
  }
}
for (const [k, t] of Object.entries(tally)) console.log(`${k.padEnd(14)} ${String(t.n).padStart(4)}: ours refused ${t.ours}, theirs ${t.theirs}, both ${t.both}, volumes differ ${t.differ}`);
console.log(`seed ${SEED}: ${steps} steps on ${N} parts, ${falls} kernel falls; ours ${(ta / steps).toFixed(0)} ms a rebuild, theirs ${(tb / steps).toFixed(0)}`);
