// @wasmlib
// The same part comes out the same, whatever was built before it. The kernel went through its tables in the order of the
// addresses things happened to have, so one part gave up to five answers in eight builds, a shell among them that was made
// one time and refused the next (until v0.28).
import { build, box, check, cylinder, STD_PLANES } from "./lib";

const sketch = (id: string, plane: any, pts: [number, number][]) => ({
  id, name: id, type: "sketch", plane, constraints: [],
  points: pts.map(([x, y], i) => ({ id: `${id}p${i}`, x, y })), entities: pts.map((_, i) => ({ id: `${id}l${i}`, kind: "line", p1: `${id}p${i}`, p2: `${id}p${(i + 1) % pts.length}` })),
});
// a block with a leaning post through its edge, a turned dent, one rounded edge, hollowed out from the top
const part: any[] = [
  { ...box("b", 48, 49, 23), op: "new" },
  sketch("k", { origin: [8, -15.5, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, [[-4, -7], [4, -7], [4, 7], [-4, 7]]),
  { id: "x", name: "x", type: "extrude", profile: { sketch: "k", seeds: "all" }, mode: "symmetric", distance: "15", distance2: "0", taper: "-5", op: "join", targets: ["b"] },
  sketch("t", { origin: [-19, 10.5, 11], normal: [0, -1, 0], xDir: [1, 0, 0] }, [[0, 0], [4, 0], [2, 8], [0, 8]]),
  { id: "r", name: "r", type: "revolve", profile: { sketch: "t", seeds: "all" }, axis: "Y", angle: "360", op: "cut", targets: ["b"] },
  { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [8, -22.5, -7.5] }], radius: "1" },
  { id: "h", name: "h", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, 23] }], thickness: "1" },
];
const all = new Set<string>();
for (let i = 0; i < 6; i++) {
  // (something else in between, a little more each time, so that everything lands somewhere else in the kernel's memory)
  for (let j = 0; j < i; j++) await build([{ ...box("b", 10 + i, 12 + j, 7), op: "new" }, cylinder("c", 3 + j, 20, { op: "cut", targets: ["b"], offset: ["1", String(j / 3), "-1"], plane: STD_PLANES.XY } as any)]);
  const r = await build(part), s = r.shape("b")!;
  all.add([r.volume("b").toFixed(6), s.faces.length, s.edges.length, s.isValid(), r.problems.join("; ")].join(" "));
}
check("a hollowed block built six times is one part", all.size === 1, [...all].join(" | "));
check("and it's made, all of it", [...all][0].endsWith("true "), [...all][0]);
