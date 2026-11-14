// Hole repeats (roadmap B9): a row, a grid or a ring of one hole — laid out, built, and found back from positions
// (a mesh import's matching holes come back as one hole and a count).
import { build, box, check, near } from "./lib";
import { findPattern, holePositions } from "../src/core/holepattern";

const E = (x: string) => Number(x);
const close = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
check("hole repeats: a row of 4", JSON.stringify(holePositions({ points: [["0", "0"]], pattern: "row", patCount: "4", patDx: "10", patDy: "0" }, E)) === "[[0,0],[10,0],[20,0],[30,0]]");
check("hole repeats: a 3 × 2 grid", holePositions({ points: [["1", "2"]], pattern: "grid", patCount: "3", patCount2: "2", patDx: "5", patDy: "7" }, E).length === 6);
const ring = holePositions({ points: [["10", "0"]], pattern: "ring", patCount: "6", patCx: "0", patCy: "0", patAngle: "360" }, E);
check("hole repeats: a ring of 6, all 10 from the middle", ring.length === 6 && ring.every(([x, y]) => near(Math.hypot(x, y), 10, 1e-9)));
const arc = holePositions({ points: [["10", "0"]], pattern: "ring", patCount: "3", patCx: "0", patCy: "0", patAngle: "90" }, E);
check("hole repeats: part way round puts the last at the end", close(arc[2], [0, 10]), JSON.stringify(arc));
check("hole repeats: once is just the placed holes", holePositions({ points: [["1", "1"], ["2", "2"]], pattern: "" }, E).length === 2);

const g = findPattern([[0, 0], [30, 0], [0, 20], [30, 20]], 0.02);
check("hole pattern found: a 2 × 2 grid", g?.pattern === "grid" && g.count === 2 && g.count2 === 2 && g.dx === 30 && g.dy === 20, JSON.stringify(g));
const r = findPattern([[0, 0], [5, 5], [10, 10.01]], 0.02);
check("hole pattern found: a row within the slack", r?.pattern === "row" && r.count === 3, JSON.stringify(r));
const five = Array.from({ length: 5 }, (_, i) => [3 + 8 * Math.cos((2 * Math.PI * i) / 5 + 0.3), -1 + 8 * Math.sin((2 * Math.PI * i) / 5 + 0.3)] as [number, number]);
const rr = findPattern(five, 0.02);
const back = rr && holePositions({ points: [[`${rr.first[0]}`, `${rr.first[1]}`]], pattern: "ring", patCount: `${rr.count}`, patCx: `${rr.cx}`, patCy: `${rr.cy}`, patAngle: "360" }, E);
check("hole pattern found: a ring of 5, laid out again where it was", rr?.pattern === "ring" && !!back && five.every((p) => back.some((q) => close(p, q))), JSON.stringify(rr));
check("hole pattern found: scattered holes are none", findPattern([[0, 0], [7, 1], [3, 9]], 0.02) === null);

// built: a 2 × 3 grid of Ø4 through holes in a plate cuts six holes
{
  const t = await build([box("b", 60, 40, 5),
    { id: "h", name: "Hole", type: "hole", plane: { origin: [0, 0, 5], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["-20", "-10"]], kind: "simple", fit: "exact", diameter: "4", depth: "5", through: true, cbDiameter: "8", cbDepth: "2", csDiameter: "8", csAngle: "90", tapped: false, targets: [],
      pattern: "grid", patCount: "3", patCount2: "2", patDx: "20", patDy: "20" }]);
  const want = 60 * 40 * 5 - 6 * Math.PI * 4 * 5;
  check("hole repeats: a 3 × 2 grid builds six holes", !t.problems.length && near(t.volume("b"), want, 2e-3), t.problems.join("; ") + ` vol ${t.volume("b").toFixed(1)} want ${want.toFixed(1)}`);
}
