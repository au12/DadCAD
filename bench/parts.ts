// Parts of the sort people make, next to the fourteen of tests/everyday.ts: what the random sets of edges (sets.ts) and the adding up (addup.ts, tests/everyedge.test.ts) go over
import { box as block, cylinder, polySketch } from "../tests/lib";
const YZ = (x: number) => ({ origin: [x, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] }), XZ = (y: number) => ({ origin: [0, y, 0], normal: [0, -1, 0], xDir: [1, 0, 0] }), XY = (z: number) => ({ origin: [0, 0, z], normal: [0, 0, 1], xDir: [1, 0, 0] });
const push = (id: string, k: string, d: number, op: string) => ({ id, name: id, type: "extrude", profile: { sketch: k, seeds: "all" }, distance: String(d), distance2: "0", taper: "0", op, targets: op === "new" ? [] : ["b"] }) as any;
const add = (f: any, op = "join") => ({ ...f, op, targets: ["b"] }) as any, rod = (id: string, d: number, h: number, at: number[], op: string) => ({ id, name: id, type: "primitive", shape: "cylinder", params: { diameter: String(d), height: String(h) }, plane: XY(0), offset: at.map(String), rotate: "0", centered: false, op, targets: op === "new" ? [] : ["b"] }) as any;
const angle = [block("b", 50, 60, 8, { at: [0, -22, 0] }), add(block("w", 50, 8, 50, { at: [0, 4, 0] }))], rib = (id: string, x: number, w: number, y: number, z: number) => [polySketch(`${id}k`, [[-y, 8], [0, 8], [0, 8 + z]], YZ(x + w / 2)), push(id, `${id}k`, -w, "join")];
const plane = (o: number[], n: number[], x: number[]) => ({ origin: o, normal: n, xDir: x }) as any, post = (id: string, d: number, h: number, at: number[], op = "join") => add(cylinder(id, d, h, { at }), op);
/** a rib in the upright plane through the z axis at angle g: from r0 out to r1 along the base, up to z1 at the axis side */
const web = (id: string, g: number, w: number, pts: number[][]) => { const c = Math.cos(g), s = Math.sin(g); return [polySketch(`${id}k`, pts, plane([-s * -w / 2, c * -w / 2, 0], [s, -c, 0], [c, s, 0])), push(id, `${id}k`, -w, "join")]; };
export const more: Record<string, any[]> = {
  "angle with a rib": [...angle, ...rib("r", 0, 8, 22, 30)], "angle with a low rib": [...angle, ...rib("r", 0, 8, 30, 15)], "angle with two ribs": [...angle, ...rib("r", -15, 6, 20, 20), ...rib("s", 15, 6, 20, 20)],
  "tray with posts": [block("b", 60, 40, 20), add(block("p", 54, 34, 20, { at: [0, 0, 3] }), "cut"), ...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, y], i) => add(block(`q${i}`, 8, 8, 12, { at: [x * 23, y * 13, 3] })))],
  "tray with round posts": [block("b", 60, 40, 20), add(block("p", 54, 34, 20, { at: [0, 0, 3] }), "cut"), ...[[1, 1], [-1, -1]].map(([x, y], i) => rod(`q${i}`, 8, 12, [x * 19, y * 9, 3], "join"))],
  "pocket with corner holes": [block("b", 60, 40, 20), add(block("p", 50, 30, 20, { at: [0, 0, 5] }), "cut"), ...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, y], i) => rod(`h${i}`, 4, 40, [x * 21.4, y * 11.4, -10], "cut"))],
  "channel": [block("b", 50, 30, 20), add(block("p", 60, 18, 20, { at: [0, 0, 6] }), "cut")], "T slot": [block("b", 50, 30, 20), add(block("p", 60, 8, 20, { at: [0, 0, 6] }), "cut"), add(block("q", 60, 16, 6, { at: [0, 0, 6] }), "cut")],
  "wedge": [polySketch("k", [[-20, 0], [20, 0], [20, 6], [-20, 20]], XZ(0)), push("b", "k", 30, "new")], "gusset plate": [polySketch("k", [[0, 0], [50, 0], [50, 8], [8, 40], [0, 40]], XY(0)), push("b", "k", 6, "new")],
  "house": [polySketch("k", [[-15, 0], [15, 0], [15, 15], [0, 27], [-15, 15]], XZ(0)), push("b", "k", 25, "new")], "stairs": [polySketch("k", [[0, 0], [30, 0], [30, 8], [20, 8], [20, 16], [10, 16], [10, 24], [0, 24]], XZ(0)), push("b", "k", 25, "new")],
  "clevis": [block("b", 30, 20, 8), add(block("l", 6, 20, 22, { at: [-12, 0, 8] })), add(block("m", 6, 20, 22, { at: [12, 0, 8] }))], "plus on a plate": [block("b", 50, 50, 5), add(block("l", 30, 6, 10, { at: [0, 0, 5] })), add(block("m", 6, 30, 10, { at: [0, 0, 5] }))],
  "hex boss": [block("b", 40, 40, 5), polySketch("k", [0, 1, 2, 3, 4, 5].map((i) => [10 * Math.cos((i * Math.PI) / 3), 10 * Math.sin((i * Math.PI) / 3)]), XY(5)), push("h", "k", 10, "join")], "dovetail": [block("b", 50, 40, 10), polySketch("k", [[-8, 10], [8, 10], [12, 18], [-12, 18]], XZ(20)), push("h", "k", 40, "join")],
  // (bosses with ribs, posts, gussets. The two whose ribs come down from exactly where the boss is widest are refused, and come out broken in OpenCascade)
  "boss with four ribs": [block("b", 60, 60, 5), post("c", 14, 25, [0, 0, 5]), ...[0, 1, 2, 3].flatMap((i) => web(`w${i}`, (i * Math.PI) / 2, 3, [[0, 5], [22, 5], [7, 22], [0, 22]]))],
  "screw boss with four ribs": [block("b", 60, 60, 5), post("c", 14, 25, [0, 0, 5]), ...[0, 1, 2, 3].flatMap((i) => web(`w${i}`, (i * Math.PI) / 2, 3, [[0, 5], [22, 5], [7, 22], [0, 22]])), post("h", 6, 40, [0, 0, -5], "cut")],
  "boss with three ribs": [block("b", 60, 60, 5), post("c", 16, 20, [0, 0, 5]), ...[0, 1, 2].flatMap((i) => web(`w${i}`, (i * 2 * Math.PI) / 3, 4, [[0, 5], [24, 5], [8, 20], [0, 20]]))],
  "boss with ribs that slope into it": [block("b", 60, 60, 5), post("c", 14, 25, [0, 0, 5]), ...[0, 1, 2, 3].flatMap((i) => web(`w${i}`, (i * Math.PI) / 2, 3, [[0, 5], [22, 5], [0, 27]]))],
  "screw boss, ribs that slope into it": [block("b", 60, 60, 5), post("c", 14, 25, [0, 0, 5]), ...[0, 1, 2].flatMap((i) => web(`w${i}`, (i * 2 * Math.PI) / 3, 3, [[0, 5], [22, 5], [0, 27]])), post("h", 6, 40, [0, 0, -5], "cut")],
  "boss, ribs with a flat top": [block("b", 60, 60, 5), post("c", 14, 25, [0, 0, 5]), ...[0, 1, 2, 3].flatMap((i) => web(`w${i}`, (i * Math.PI) / 2, 3, [[0, 5], [22, 5], [12, 20], [0, 20]]))],
  "boss, straight ribs": [block("b", 60, 60, 5), post("c", 14, 25, [0, 0, 5]), ...[0, 1, 2, 3].flatMap((i) => web(`w${i}`, (i * Math.PI) / 2, 3, [[0, 5], [20, 5], [20, 18], [0, 18]]))],
  "post in a box's corner": [block("b", 60, 40, 20), add(block("p", 54, 34, 20, { at: [0, 0, 3] }), "cut"), post("q", 8, 15, [-25, -15, 3])],
  "posts against the wall": [block("b", 60, 40, 20), add(block("p", 54, 34, 20, { at: [0, 0, 3] }), "cut"), post("q", 8, 15, [0, -15, 3]), post("q2", 8, 15, [0, 15, 3])],
  "rib across a box": [block("b", 60, 40, 20), add(block("p", 54, 34, 20, { at: [0, 0, 3] }), "cut"), add(block("r", 2, 36, 10, { at: [5, 0, 3] }))],
  "two crossed ribs in a box": [block("b", 60, 40, 20), add(block("p", 54, 34, 20, { at: [0, 0, 3] }), "cut"), add(block("r", 2, 36, 10, { at: [5, 0, 3] })), add(block("r2", 56, 2, 10, { at: [0, 4, 3] }))],
  "corner gusset": [block("b", 40, 40, 4), add(block("w", 40, 4, 30, { at: [0, 18, 4] })), add(block("v", 4, 40, 30, { at: [18, 0, 4] })), polySketch("k", [[16, 16], [0, 16], [16, 0]], XY(4)), push("g", "k", 4, "join")],
  "handle": [block("b", 60, 12, 4), add(block("l", 6, 12, 20, { at: [-20, 0, 4] })), add(block("m", 6, 12, 20, { at: [20, 0, 4] })), add(block("t", 46, 12, 6, { at: [0, 0, 24] }))],
  "clip": [block("b", 20, 10, 4), polySketch("k", [[-2, 4], [2, 4], [2, 20], [5, 20], [2, 27], [-2, 27]], plane([0, 5, 0], [0, -1, 0], [1, 0, 0])), push("c", "k", 10, "join")],
  "wedge on a plate": [block("b", 50, 40, 5), polySketch("k", [[-12, 5], [14, 5], [6, 18], [-12, 12]], plane([0, 9, 0], [0, -1, 0], [1, 0, 0])), push("c", "k", 18, "join")],
  "pyramid on a plate": [block("b", 50, 50, 5), polySketch("k", [[-10, -10], [10, -10], [10, 10], [-10, 10]], XY(5)), { ...push("c", "k", 12, "join"), taper: "15" }],
  "triangle boss": [block("b", 50, 50, 5), polySketch("k", [[-12, -8], [12, -8], [0, 14]], XY(5)), push("c", "k", 10, "join")],
};
