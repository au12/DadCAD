// Several edges at once, on parts of the sort people make: some at random, rounded or bevelled together, held to the same thing at twice the size (all of it has to be eight times
// as much: how a corner is made mustn't depend on how big it is) and, with OCC=1, to OpenCascade's own answer.
//   N=20 SEED=1 node bench/run-ts.mjs bench/sets.ts      PART=rib only parts with that in their name; TYPE=fillet or chamfer; R=1,2 the sizes; ALL=1 each as well with nothing left out
//   ADD=1 with OCC=1: where the two differ, or only theirs is made, which of them comes to what the edges and corners do one by one (`bench/addup.ts`)
import { build, withOcct } from "../tests/lib";
import { everyday } from "../tests/everyday";
import { more } from "./parts";
import { addUp } from "./addup";
import { blend } from "../src/kernel/blend";
import { edgeSides } from "../src/kernel/meets";
import { kernelFell } from "../src/kernel/geom/wasmlib/index";
const e = process.env, N = +(e.N ?? 20), SEED = +(e.SEED ?? 1), SIZES = (e.R ?? "0.5,1,2").split(",").map(Number), TYPES = (e.TYPE ?? "fillet,chamfer").split(",");
await build([]);
const parts = { ...everyday, ...more }; let seed = SEED * 7919 + 17; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const who = { ours: 0, theirs: 0, both: 0, neither: 0, unknown: 0 };
/** which of the two comes to what the edges and corners of a set do one by one */
const judged = (s: any, set: number[], type: "fillet" | "chamfer", R: number, mine: number | null, their: number): string => {
  if (!e.ADD) return ""; const r = addUp(s, type, R, set); if (!r || Number.isNaN(r.want)) { who.unknown++; return "; nothing to hold them to"; }
  const near = (v: number | null, more = 0) => v !== null && Math.abs(v - r.want) <= Math.max(r.room, more * Math.abs(r.want)), a = near(mine), b = near(their, 0.01), k = a ? (b ? "both" : "ours") : b ? "theirs" : "neither"; who[k]++; return `; one by one ${r.want.toFixed(4)}: ${k.toUpperCase()}`;
};
let done = 0, refused = 0, unlike = 0, differ = 0, onlyTheirs = 0, slow = 0; const t0 = performance.now();
for (const [name, feats] of Object.entries(parts)) {
  if (e.PART && !name.includes(e.PART)) continue;
  const s: any = (await build(feats)).shape("b"), S: any = s.clone().scale(2, [0, 0, 0]), V = s.volume(), sides = edgeSides(s).filter((x) => !x.e.degenerated && x.fs.length === 2 && x.fs[0] !== x.fs[1]), mids = sides.map((x) => x.e.pointAt(0.5));
  const big = mids.map((p: number[]) => { const q = p.map((c) => 2 * c); return edgeSides(S).map((x) => x.e).filter((x) => !x.degenerated).sort((a, b) => Math.hypot(...a.pointAt(0.5).map((c: number, k: number) => c - q[k])) - Math.hypot(...b.pointAt(0.5).map((c: number, k: number) => c - q[k])))[0]; });
  let so: any = null, Vo = 0, eo: any[] = []; if (e.OCC) await withOcct(async () => { so = (await build(feats)).shape("b"); Vo = so.volume(); eo = mids.map((p: number[]) => [...so.edges].sort((a: any, b: any) => Math.hypot(...a.pointAt(0.5).map((c: number, k: number) => c - p[k])) - Math.hypot(...b.pointAt(0.5).map((c: number, k: number) => c - p[k])))[0]); });
  for (let k = 0; k < N; k++) {
    const share = rnd(), set = mids.map((_: any, i: number) => i).filter(() => rnd() < 0.15 + 0.85 * share); if (set.length < 2) continue;
    for (const type of TYPES as ("fillet" | "chamfer")[]) for (const R of SIZES) {
      done++; const t1 = performance.now(), a = blend(s, set.map((i: number) => sides[i].e), type, R), ms = performance.now() - t1; slow = Math.max(slow, ms); if (kernelFell()) { console.log(`${name} ${type} ${R} on ${set}: THE KERNEL FELL: ${kernelFell()}`); process.exit(1); }
      const b = blend(S, set.map((i: number) => big[i]), type, 2 * R), va = a && a.size === R ? a.shape.volume() - V : null, vb = b && b.size === 2 * R ? (b.shape.volume() - 8 * V) / 8 : null, room = 2e-3 * R ** 3 + 2e-5 * V ** (2 / 3) + 1e-3 * Math.abs(va ?? 0);
      let their: number | null = null; if (e.OCC) await withOcct(async () => { const es = set.map((i: number) => eo[i]); try { const r = type === "chamfer" ? so.chamfer(es, () => R) : so.fillet(es, () => R); their = r.isValid() && r.solids().length === so.solids().length ? r.volume() - Vo : null; r.delete(); } catch { /* it won't */ } });
      const at = `${name} | ${type} ${R} on ${set.length} edges (${set}) ${ms.toFixed(0)} ms`;
      if (va === null) { refused++; if (e.OCC && their !== null) { onlyTheirs++; console.log(`${at} | refused, theirs ${(their as number).toFixed(4)}${judged(s, set, type, R, null, their)}`); } else if (e.SAY) console.log(`${at} | refused`); }
      if ((va === null) !== (vb === null) || (va !== null && vb !== null && Math.abs(va - vb) > room)) { unlike++; console.log(`${at} | ${va?.toFixed(4)}, at twice the size ${vb?.toFixed(4)}${their !== null ? `, theirs ${(their as number).toFixed(4)}` : ""}`); }
      else if (va !== null && their !== null && Math.abs(va - (their as number)) > Math.max(0.05 * R ** 3, 0.01 * Math.abs(their as number))) { differ++; console.log(`${at} | ${va.toFixed(4)}, theirs ${(their as number).toFixed(4)}${judged(s, set, type, R, va, their)}`); }
      a?.shape.delete(); b?.shape.delete();
    }
  }
}
console.log(`seed ${SEED}: ${done} sets in ${((performance.now() - t0) / 1000).toFixed(0)} s: ${refused} refused${e.OCC ? ` (${onlyTheirs} of them made by OpenCascade)` : ""}, ${unlike} not the same at twice the size${e.OCC ? `, ${differ} other than OpenCascade's` : ""}${e.ADD ? ` (as one by one: ${Object.entries(who).map((x) => x.reverse().join(" ")).join(", ")})` : ""}; slowest ${(slow / 1000).toFixed(1)} s`);
