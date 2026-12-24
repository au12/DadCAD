// DadCAD's everyday parts and some random ones, saved as Breps for WASMLib's fillets at random under a memory checker:
//   DIR=/tmp/breps N=300 SEED=1 node bench/run-ts.mjs bench/breps.ts
//   (then, in WASMLib) tools/native/build.sh filfuzz -fsanitize=address && LAST=/tmp/last build-asan/filfuzz 1 20000 /tmp/breps/*.brep
import { mkdirSync, writeFileSync } from "node:fs";
import { build } from "../tests/lib";
import { everyday } from "../tests/everyday";
import { wasmlibModule } from "../src/kernel/geom/wasmlib";
import { make, type Prim } from "./csg";
const dir = process.env.DIR ?? "/tmp/breps", N = +(process.env.N ?? 300); let seed = +(process.env.SEED ?? 1) * 7919 + 17, kept = 0;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; }, pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)], size = (lo: number, hi: number) => lo + Math.round(rnd() * (hi - lo) * 2) / 2;
mkdirSync(dir, { recursive: true });
const save = (name: string, s: any) => { const text = wasmlibModule().writeBrep(s.p) as unknown as Uint8Array; if (text.length < 60_000) { writeFileSync(`${dir}/${name.replace(/\W+/g, "-")}.brep`, text); kept++; } };
for (const [name, features] of Object.entries(everyday)) { const s = (await build(features)).shape("b"); if (s) save(name, s); }
const one = (): Prim => {
  const k = pick(["box", "box", "cyl", "cyl", "cone", "ball", "ring"] as const), ax = pick([0, 1, 2] as const), c = [size(-8, 8), size(-8, 8), size(-8, 8)];
  return { k, ax, c, p: k === "box" ? [size(4, 24), size(4, 24), size(4, 24)] : k === "cyl" ? [size(2, 10), size(4, 24)] : k === "cone" ? [size(3, 10), size(0, 9), size(5, 20)] : k === "ball" ? [size(4, 11)] : [size(6, 11), size(1.5, 4)] };
};
for (let i = 0; i < N; i++) {
  let s = make(one());
  for (let j = 0, n = 1 + Math.floor(rnd() * 4); j < n && s; j++) { try { const t = make(one()), r = rnd() < 0.5 ? s.cut(t) : s.fuse(t); if (r.solids().length === 1 && r.isValid()) { s = r.solids()[0]; save(`r${i}-${j}`, s); } } catch { /* (refused: the next) */ } }
}
console.log(`${kept} parts in ${dir}`);
