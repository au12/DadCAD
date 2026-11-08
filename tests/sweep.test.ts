// Sweeps: a profile carried along a path of lines, arcs and splines — round smooth joins, mitred at corners (as
// OpenCascade's "right corner" pipe), the profile kept exactly where it was drawn. Volumes by Pappus: the profile's
// area times the length of the path its centre of area follows.
import { build, check, near } from "./lib";

const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };   // sketch y is world z
const circle = (x = 0, y = 0) => ({ id: "pr", name: "pr", type: "sketch", plane: XY, points: [{ id: "c", x, y }], entities: [{ id: "ci", kind: "circle", c: "c", r: 2 }], constraints: [] });
const rect = { id: "pr", name: "pr", type: "sketch", plane: XY, points: [[-2, -1], [2, -1], [2, 1], [-2, 1]].map(([x, y], i) => ({ id: "q" + i, x, y })), entities: [0, 1, 2, 3].map((i) => ({ id: "l" + i, kind: "line", p1: "q" + i, p2: "q" + ((i + 1) % 4) })), constraints: [] };
const lines = (pts: number[][], closed = false) => ({ id: "pa", name: "pa", type: "sketch", plane: XZ, points: pts.map(([x, y], i) => ({ id: "p" + i, x, y })),
  entities: (closed ? pts : pts.slice(1)).map((_, i) => ({ id: "e" + i, kind: "line", p1: "p" + i, p2: "p" + ((i + 1) % pts.length) })), constraints: [] });
const bend = { id: "pa", name: "pa", type: "sketch", plane: XZ, points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 0, y: 10 }, { id: "c", x: 5, y: 10 }, { id: "d", x: 5, y: 15 }, { id: "e", x: 20, y: 15 }],
  entities: [{ id: "l1", kind: "line", p1: "a", p2: "b" }, { id: "ar", kind: "arc", c: "c", s: "d", e: "b", r: 5 }, { id: "l2", kind: "line", p1: "d", p2: "e" }], constraints: [] };
const spline = { id: "pa", name: "pa", type: "sketch", plane: XZ, points: [[0, 0], [0, 8], [6, 14], [14, 16], [20, 22]].map(([x, y], i) => ({ id: "s" + i, x, y })), entities: [{ id: "sp", kind: "spline", pts: ["s0", "s1", "s2", "s3", "s4"] }], constraints: [] };
const sweep = { id: "sw", name: "sw", type: "sweep", profile: { sketch: "pr", seeds: [[0, 0]] }, path: "pa", frenet: false, op: "new", targets: [] };
const A = 4 * Math.PI;   // the circle's area

// SMLib integrates volumes to a part in a thousand
const ACC = 2e-3;
const cases: [string, any, any, number, number[][] | null][] = [
  ["a straight path", circle(), lines([[0, 0], [0, 20]]), A * 20, [[-2, -2, 0], [2, 2, 20]]],
  ["a right-angle corner, mitred", circle(), lines([[0, 0], [0, 20], [20, 20]]), A * 40, [[-2, -2, 0], [20, 2, 22]]],
  ["two corners", circle(), lines([[0, 0], [0, 20], [15, 20], [15, 35]]), A * 50, [[-2, -2, 0], [17, 2, 35]]],
  ["an open corner", circle(), lines([[0, 0], [0, 20], [10, 35]]), A * (20 + Math.hypot(10, 15)), null],
  ["a line, a round bend and a line", circle(), bend, A * (25 + 2.5 * Math.PI), [[-2, -2, 0], [20, 2, 17]]],
  ["a flat bar round a corner", rect, lines([[0, 0], [0, 20], [20, 20]]), 8 * 40, [[-2, -1, 0], [20, 1, 22]]],
  ["a closed square path (a frame)", circle(), lines([[0, 0], [0, 20], [20, 20], [20, 0]], true), A * 80, [[-2, -2, -2], [22, 2, 22]]],
  // drawn 1 mm off the path toward the inside of the turns (and 0.5 mm out of its plane): it stays there
  ["a profile off the path, round a corner", circle(1, 0.5), lines([[0, 0], [0, 20], [20, 20]]), A * 38, [[-1, -1.5, 0], [20, 2.5, 21]]],
  ["a profile off the path, round a bend", circle(1, 0.5), bend, A * (25 + 2 * Math.PI), [[-1, -1.5, 0], [20, 2.5, 16]]],
  ["a profile off the path, round a frame", circle(1, 0.5), lines([[0, 0], [0, 20], [20, 20], [20, 0]], true), A * 72, null],
];
for (const [what, prof, path, vol, bb] of cases) {
  const t = await build([prof, path, sweep]);
  const s = t.shape("sw");
  check(`sweep, ${what}: builds`, !t.problems.length && !!s && s.isValid() && s.solids().length === 1, t.problems.join("; "));
  if (!s) continue;
  check(`sweep, ${what}: its volume`, near(s.volume(), vol, ACC), `${s.volume()} vs ${vol}`);
  if (bb) {
    const b = s.exactBbox();
    check(`sweep, ${what}: where it is`, b.flat().every((x, i) => Math.abs(x - bb.flat()[i]) < 0.01), JSON.stringify(b));
  }
}
// a spline path (one piece per span): the profile follows it — centred or not, round or lopsided — kept where it was
// drawn (SMLib's own curve sweep would move it onto the path; volumes and boxes are OpenCascade's)
{
  const lopsided = { ...rect, points: [[0, -1], [3, -1], [3, 1], [0, 1]].map(([x, y], i) => ({ id: "q" + i, x, y })) };
  const along: [string, any, number, number[][]][] = [
    ["a round profile on the path", circle(), 421.21, [[-2.43, -2, 0], [21.41, 2, 23.41]]],
    ["a round profile off the path", circle(1, 0.5), 411.34, [[-1.43, -1.5, 0], [22.12, 2.5, 22.71]]],
    ["a flat bar on the path", rect, 268.15, [[-2.43, -1, 0], [21.41, 1, 23.41]]],
    ["a flat bar to one side of the path", lopsided, 194.04, [[-0.43, -1, 0], [22.12, 1, 22]]],
  ];
  for (const [what, prof, vol, bb] of along) {
    const t = await build([prof, spline, sweep]);
    const s = t.shape("sw");
    check(`sweep along a spline, ${what}: builds`, !t.problems.length && !!s && s.isValid(), t.problems.join("; "));
    if (!s) continue;
    check(`sweep along a spline, ${what}: its volume`, near(s.volume(), vol, ACC), String(s.volume()));
    const b = s.exactBbox();
    check(`sweep along a spline, ${what}: where it is`, b.flat().every((x, i) => Math.abs(x - bb.flat()[i]) < 0.01), JSON.stringify(b));
  }
}
