// @wasmlib
// Make this a step (v0.22): a round, hole or pocket still part of an imported solid, tapped, tried on its own — the
// solid without it and the step that puts it back, checked against the solid, everything else left as it was.
import { build, box, check, near, withWasmlib } from "./lib";
import { stepBytes } from "../src/kernel/geom/wasmlib";
import { stepAt as rawStepAt } from "../src/mesh2solid/makestep";

const stepAt = (...a: Parameters<typeof rawStepAt>) => withWasmlib(() => rawStepAt(...a));
const T = { standard: "ISO", label: "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false };
// a block with its four upright edges rounded, a counterbored hole and a chamfer round the top — as one imported solid
const part = await build([box("b", 60, 40, 15),
  { id: "f", name: "F", type: "fillet", edges: [{ body: "b", p: [-30, -20, 7] }, { body: "b", p: [30, -20, 7] }, { body: "b", p: [30, 20, 7] }, { body: "b", p: [-30, 20, 7] }], faces: [], bodies: [], pickMode: "edges", radius: "5" },
  { id: "h", name: "H", type: "hole", plane: { origin: [10, 0, 15], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "counterbore", fit: "exact", diameter: "4.5", depth: "15", through: true, flat: false, cbDiameter: "8", cbDepth: "4.4", csDiameter: "8", csAngle: "90", tapped: false, thread: T, targets: ["b"] },
]);
check("block builds", !part.problems.length, part.problems.join("; "));
const shape = (part as any).eng.state.get("b").shape;
const vol = shape.volume();
const step = await withWasmlib(async () => stepBytes(shape));

// ---- tap a round: that round comes back as a step (all four upright edges: one round, same size, run into each other? no — four separate edges, the one tapped)
{
  const r: any = await stepAt(step, "block.step", "mm", [-30 + 5 - 5 * Math.SQRT1_2, -20 + 5 - 5 * Math.SQRT1_2, 7]);
  check("round: tapped, it comes back as a fillet step", r.kind === "solid" && r.steps.length === 1 && r.steps[0].type === "fillet" && r.steps[0].radius === "5", JSON.stringify(r.steps?.map((s: any) => [s.type, s.name, s.edges?.length])) + ` ${r.reason ?? ""}`);
  check("round: …and nothing else does (the hole stays part of the solid, no sketches)", !r.tree && r.steps.every((s: any) => s.type !== "hole"));
}
// ---- tap the hole: the counterbore comes back, named for what it is
{
  const r: any = await stepAt(step, "block.step", "mm", [10 + 2.25, 0, 5]);
  check("hole: tapped, it comes back as a Hole step for an M4 cap screw", r.kind === "solid" && r.steps.length === 1 && r.steps[0].type === "hole" && r.steps[0].name === "Counterbore for M4 cap screw", JSON.stringify(r.steps?.map((s: any) => [s.type, s.name])) + ` ${r.reason ?? ""}`);
  check("hole: …checked: the solid without it and the hole give the solid back", r.report.view && r.report.view.off.length === 0);
}
// ---- a flat face: nothing to make a step of
{
  const r: any = await stepAt(step, "block.step", "mm", [0, 10, 15]);
  check("flat face: nothing there to make a step of, said so", r.kind === "mesh" && r.reason === "nothing", JSON.stringify([r.kind, r.reason]));
}
// ---- off the solid: nothing either
{
  const r: any = await stepAt(step, "block.step", "mm", [0, 0, 40]);
  check("off the solid: nothing", r.kind === "mesh" && r.reason === "nothing");
}
void vol; void near;
// ---- only what was tapped: a countersink left in the solid isn't found again as a chamfer and made a step too
{
  const plate = await build([box("p", 40, 30, 10),
    { id: "cs", name: "CS", type: "hole", plane: { origin: [-10, 0, 10], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "countersink", fit: "exact", diameter: "3.4", depth: "10", through: true, flat: false, cbDiameter: "8", cbDepth: "4", csDiameter: "6.5", csAngle: "90", tapped: false, thread: T, targets: ["p"] },
    { id: "hh", name: "HH", type: "hole", plane: { origin: [10, 0, 10], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "5", depth: "10", through: true, flat: false, cbDiameter: "8", cbDepth: "4", csDiameter: "8", csAngle: "90", tapped: false, thread: T, targets: ["p"] }]);
  const st = await withWasmlib(async () => stepBytes((plate as any).eng.state.get("p").shape));
  const r: any = await stepAt(st, "plate.step", "mm", [12.5, 0, 5]);
  check("only what was tapped: the plain hole, and not the countersink beside it as a chamfer", r.kind === "solid" && r.steps.length === 1 && r.steps[0].type === "hole" && r.steps[0].kind === "simple", JSON.stringify(r.steps?.map((s: any) => [s.type, s.name])));
}
