// Random parts from boxes, rods, cones, balls and rings joined, cut and overlapped, each result held to the exact shape along
// lines through it, with no other CAD kernel in it (random.ts, csg.ts).
//   N=200 SEED=1 node bench/run-ts.mjs bench/csgfuzz.ts      parts and first number; STEPS=8 operations each; KINDS=box,cyl to
//   leave some out; HAIR=1 to put them a hair off the grid; MESH=1 to start from a mesh kept as a mesh; RAYS=48 squared lines; SHOW=12 of what's wrong; OUT=file to save it;
//   FROM=306 N=307 only part 306
import { writeFileSync } from "node:fs";
import { K, build } from "../tests/lib";
import { loadManifold } from "../src/mesh2solid/join";
import { selfTest, type Prim } from "./csg";
import { csgRun } from "./random";

await build([]);
if (process.env.MESH) K.meshes?.(await loadManifold());
selfTest();
const e = process.env;
let shown = 0;
const r = await csgRun({ parts: +(e.N ?? 100), seed: +(e.SEED ?? 1), from: +(e.FROM ?? 0), steps: +(e.STEPS ?? 8), kinds: e.KINDS?.split(",") as Prim["k"][] | undefined, hair: !!e.HAIR, mesh: !!e.MESH, rays: +(e.RAYS ?? 48), show: (w) => { if (shown++ < +(e.SHOW ?? 12)) console.log(`${w.at} ${w.what} ${w.text}`); } });
if (e.OUT) writeFileSync(e.OUT, JSON.stringify(r.wrong));
console.log(`seed ${e.SEED ?? 1}: ${r.text}`);
