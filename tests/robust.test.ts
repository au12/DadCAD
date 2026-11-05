// Robustness: steps that follow the part through upstream edits; shell where OpenCascade alone gives up
import { build, check, box } from "./lib";
const fil = { id: "fl", name: "Round top", type: "fillet", edges: [{ body: "b", p: [0, -20, 15] }], faces: [], bodies: [], pickMode: "edges", radius: "3" };
for (const hgt of [15, 25, 40]) {
  const t = await build([box("b", 60, 40, hgt), fil]);
  check(`fillet follows the top edge when the box is ${hgt} tall`, !t.problems.length, t.problems.join(";") + JSON.stringify(t.r.status.map((s) => s.warning)));
}
// a 20 mm boss inserted on the top face near (-5, 8)
const t2 = await build([box("b", 60, 40, 15), box("k", 20, 20, 10, { at: [-5, 8, 15], op: "join", targets: ["b"] }), fil]);
check("fillet still works with a boss joined on top", !t2.problems.length, t2.problems.join(";"));
// shell a box with a boss, top open
const sh = { id: "sh", name: "Shell", type: "shell", body: "b", faces: [{ body: "b", p: [20, 0, 15] }], thickness: "2" };
const t3 = await build([box("b", 60, 40, 15), box("k", 20, 20, 10, { at: [-5, 8, 15], op: "join", targets: ["b"] }), sh]);
check("shell a box with a boss", !t3.problems.length, t3.problems.join(";"));
