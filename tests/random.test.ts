// @wasmlib
// A little of each random check, every time the suite runs (a lot of them: bench/csgfuzz.ts, cubes.ts, bores.ts, copies.ts, stepround.ts, sketches.ts, shapes.ts and meshround.ts). A
// refusal now and then is allowed; a wrong answer that nothing was said about never is.
import { build, check } from "./lib";
import { selfTest } from "../bench/csg";
import { boresRun, copiesRun, csgRun, cubesRun, meshRun, shapesRun, silent, sketchRun, stepRun, type Run } from "../bench/random";

await build([]);
selfTest();
const holds = (name: string, r: Run, refused: number) => check(name, r.done > 0 && !silent(r.wrong).length && r.wrong.length <= refused, `${r.text}; ${r.wrong.slice(0, 3).map((w) => `${w.at} ${w.what} ${w.text}`).join("; ")}`);

const csg = await csgRun({ parts: 40, seed: 41 });
holds(`random parts: ${csg.done} joins, cuts and overlaps of boxes, rods, cones, balls and rings`, csg, 3);
const hair = await csgRun({ parts: 40, seed: 42, hair: true, kinds: ["box", "box", "cyl", "cyl", "cone", "ball"] });
holds(`and ${hair.done} of pieces a hair out of line`, hair, 2);
const cubes = await cubesRun({ parts: 40, seed: 43 });
holds(`${cubes.done} joins and cuts of boxes on whole numbers, against counting the cubes`, cubes, 0);
const bores = await boresRun({ parts: 25, seed: 46 });
holds(`${bores.done} of blocks, rods and sleeves put flush against one another, against counting them`, bores, 0);
const copies = await copiesRun({ parts: 25, seed: 48 });
holds(`${copies.done} joins, cuts and overlaps of parts with copies of themselves a hair away`, copies, 20);
const step = await stepRun({ parts: 20, seed: 44, digits: 6 });
holds(`${step.done} round parts through a STEP file without seams, to six digits`, step, 0);
const flat = await sketchRun({ outlines: 30, seed: 45 });
holds(`${flat.done} steps from sketched outlines of lines, arcs and splines: pushed, turned, swept and lofted`, flat, 0);
const shapes = shapesRun({ sketches: 200, seed: 47 });
check(`every shut-in spot in ${shapes.done} random sketches is in one closed shape, and one only`, shapes.asked > 1e4 && !shapes.wrong.length, `${shapes.text}; ${shapes.wrong.slice(0, 3).map((w) => w.text).join("; ")}`);
// (every one a solid within a thousandth, and four in five the part itself: which random parts these are goes with the kernel)
const back = await meshRun({ parts: 10, seed: 49 });
check(`${back.done} meshes of random parts back in as the parts they were made from`, back.done > 10 && !back.wrong.some((w) => w.what !== "off" && w.what !== "faces") && back.exact >= 0.8 * back.done, `${back.text}; ${back.wrong.slice(0, 3).map((w) => `${w.at} ${w.what} ${w.text}`).join("; ")}`);
