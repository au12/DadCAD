// @wasmlib
// A rib (a gusset) between a wall and the base it stands on, and against a round boss: about the most usual thing to round every edge of, in the order that
// comes to hand. Until v0.28 its corners had a notch 2 × 0.65 mm in them where the rounds up its side and along its top meet, a bevel along an edge whose
// end had been rounded into the wall took up to 2 mm³ of the wall with it without a word, and most orders were refused. Held to what a
// ball of that size can't reach, worked out here or (where that takes a grid) beforehand, to the digits given.
import { box, build, check, cylinder, near, polySketch } from "./lib";

const YZ = (x: number) => ({ origin: [x, 0, 0], normal: [1, 0, 0], xDir: [0, 1, 0] }) as any;
const rib = (hx: number, y: number, z: number) => [polySketch("k", [[-y, 8], [0, 8], [0, 8 + z]], YZ(hx)), { id: "r", name: "r", type: "extrude", profile: { sketch: "k", seeds: "all" }, distance: String(-2 * hx), distance2: "0", taper: "0", op: "join", targets: ["b"] } as any];
const edges = (id: string, R: number, ps: number[][], type = "fillet") => ({ id, name: id, type, edges: ps.map((p) => ({ body: "b", p })), faces: [], bodies: [], pickMode: "edges", radius: String(R), distance: String(R) }) as any;
/** an 8 mm base and an 8 mm wall, the rib 8 wide between them: `y` out along the base, `z` up the wall */
const bracket = (y: number, z: number) => [box("b", 50, 60, 8, { at: [0, -22, 0] }), { ...box("w", 50, 8, 50, { at: [0, 4, 0] }), op: "join", targets: ["b"] } as any, ...rib(4, y, z)];
const at = (y: number, z: number): Record<string, number[][]> => ({ foot: [[4, -y / 2, 8], [-4, -y / 2, 8]], walls: [[4, 0, 8 + z / 2], [-4, 0, 8 + z / 2]], toe: [[0, -y, 8]], top: [[0, 0, 8 + z]], inner: [[15, 0, 8], [-15, 0, 8]], out: [[4, -y / 2, 8 + z / 2], [-4, -y / 2, 8 + z / 2]] });
const sum = async (parts: any[], where: Record<string, number[][]>, steps: [string, number, string?][]) => {
  const V = (await build(parts)).volume("b"), b = await build([...parts, ...steps.map(([w, R, type], i) => edges("q" + i, R, w.split("+").flatMap((q) => where[q]), type))]);
  return { dv: b.volume("b") - V, faces: b.shape("b")!.faces.length, thin: b.shape("b")!.faces.filter((f) => f.area() < 0.01).length, valid: b.shape("b")!.isValid(), problems: b.problems.join("; ") };
};
const say = (r: Awaited<ReturnType<typeof sum>>, want: number) => `${r.dv.toFixed(4)}, should be ${want.toFixed(4)}; ${r.faces} faces${r.thin ? `, ${r.thin} next to nothing` : ""} ${r.problems}`;

/** What a round (or bevel) R along one outside edge of that rib takes off, a round `top` put in where it meets the wall before and `toe` where it meets the base */
function takesOff(y: number, z: number, top: number, toe: number, R: number, kind: string): number {
  const L = Math.hypot(y, z), t = [y / L, z / L], n = [z / L, -y / L], aw = Math.atan2(y, z), ab = Math.atan2(z, y), s0 = toe * Math.tan(ab / 2), s1 = L - top * Math.tan(aw / 2);
  const width = (b: number) => (kind === "chamfer" ? R - b : R - Math.sqrt(R * R - (R - b) ** 2));
  // how long the line `b` below the slope is, in front of the wall and above the base: straight, and round the rounds at its ends
  const long = (b: number): number => {
    const lo = Math.max(toe ? s0 : -1e3, (-n[1] * b) / t[1]), hi = Math.min(top ? s1 : 1e3, (y - n[0] * b) / t[0]);
    return Math.max(0, hi - lo) + (top ? (top + b) * Math.max(0, aw - Math.acos(top / (top + b))) : 0) + (toe ? (toe + b) * Math.max(0, ab - Math.acos(toe / (toe + b))) : 0);
  };
  const g = [[-0.906179845938664, 0.2369268850561891], [-0.5384693101056831, 0.4786286704993665], [0, 0.5688888888888889], [0.5384693101056831, 0.4786286704993665], [0.906179845938664, 0.2369268850561891]];
  let v = 0; for (let i = 0; i < 400; i++) { const a = (i / 400) ** 2 * R, c = ((i + 1) / 400) ** 2 * R; for (const [x, w] of g) { const b = (a + c) / 2 + (x * (c - a)) / 2; v += ((w * (c - a)) / 2) * width(b) * long(b); } }
  return v;
}

console.log("an outside edge of a rib whose ends were rounded first");
for (const [y, z, top, toe, kind, R] of [[22, 30, 2, 0, "fillet", 0.5], [22, 30, 2, 0, "fillet", 1], [22, 30, 2, 2, "chamfer", 1], [22, 30, 5, 5, "fillet", 2], [22, 30, 5, 5, "chamfer", 2], [20, 20, 2, 2, "fillet", 1], [20, 20, 2, 2, "chamfer", 1], [30, 15, 0, 2, "fillet", 0.5], [30, 15, 5, 5, "fillet", 1], [30, 15, 5, 5, "chamfer", 1]] as const) {
  const w = at(y, z), ends: [string, number][] = [...(top ? [["top", top] as [string, number]] : []), ...(toe ? [["toe", toe] as [string, number]] : [])], a = await sum(bracket(y, z), w, ends), b = await sum(bracket(y, z), w, [...ends, ["out", R, kind]]), want = 2 * takesOff(y, z, top, toe, R, kind);
  check(`${y} × ${z}, ends rounded ${top} and ${toe}, ${kind} ${R}`, !b.problems && b.valid && !b.thin && Math.abs(a.dv - b.dv - want) < 4e-3, `takes ${(a.dv - b.dv).toFixed(4)}, by hand ${want.toFixed(4)} ${b.problems}`);
}

console.log("its inside corners, all at once and a few at a time");
for (const [y, z, R, steps, want, faces] of [
  // (each round carried on past the rib's outside edges until it meets the next: OpenCascade's volumes too, to the last digit)
  [22, 30, 2, ["foot+walls+toe+top"], 88.2104, 17], [22, 30, 4, ["foot+walls+toe+top"], 342.3506, 17],
  // (and the bracket's own inside corner with them: a ball's patch where three meet)
  [22, 30, 2, ["foot+walls+toe+top+inner"], 123.1189, 21], [22, 30, 2, ["inner", "foot+walls+toe+top"], 123.1189, 21], [22, 30, 2, ["foot+walls+toe+top", "inner"], 123.1189, 21],
  [20, 20, 1, ["foot+walls+toe+top+inner"], 26.059, 21], [30, 15, 2, ["foot+walls+toe+top+inner"], 111.5707, 21], [30, 15, 1, ["inner", "foot+walls+toe+top"], 28.3849, 21],
] as [number, number, number, string[], number, number][]) { const r = await sum(bracket(y, z), at(y, z), steps.map((w) => [w, R])); check(`${y} × ${z}, R${R}: ${steps.join(", then ")}`, !r.problems && r.valid && !r.thin && r.faces === faces && near(r.dv, want, 1e-4), say(r, want)); }

console.log("every edge of it");
for (const [y, z, R, steps, want, slack] of [
  // (its outside edges first, the inside corners running on round them: a ball in the air, against the finished edge)
  [22, 30, 1, ["foot+walls+toe+top+inner+out"], 14.5799, 3e-3], [20, 20, 1, ["foot+walls+toe+top+inner+out"], 13.2496, 3e-3], [20, 20, 2, ["foot+walls+toe+top+inner+out"], 48.4378, 0.03],
  // (after them, the outside edges' round runs out to nothing where the inside corners' do)
  [22, 30, 2, ["foot+walls+toe+top", "out"], 88.2104 - 2 * 27.7693, 0.03], [22, 30, 1, ["foot+walls+toe+top", "out"], 22.3804 - 2 * 7.4638, 3e-3],
] as [number, number, number, string[], number, number][]) {
  const r = await sum(bracket(y, z), at(y, z), steps.map((w) => [w, R])); check(`${y} × ${z}, R${R}: ${steps.join(", then ")}`, !r.problems && r.valid && !r.thin && Math.abs(r.dv - want) < slack, say(r, want));
}

console.log("against a round boss");
for (const [y, z, r, R, steps, want, faces] of [
  // (the rounds up its sides, along its top, and the corners between those: what a ball that touches the rod and each side can't reach)
  [25, 25, 10, 2, ["top+sides"], 8.4585, 14], [25, 25, 10, 2, ["top", "sides"], 8.4585, 14], [25, 25, 10, 2, ["sides", "top"], 8.4585, 14], [30, 15, 8, 1.5, ["top+sides"], 3.6654, 14], [20, 30, 12, 2, ["top+sides"], 8.1092, 14],
  [25, 25, 10, 2, ["foot+toe"], 27.7212, 14], [25, 25, 10, 2, ["top+sides+foot+toe"], 35.605, 17], [25, 25, 10, 2, ["top+sides+foot+toe+ring"], 83.4448, 20],
] as [number, number, number, number, string[], number, number][]) {
  const x4 = Math.sqrt(r * r - 16), h = (d: number) => 8 + z - (z * d) / y, b = Math.sqrt(r * r - 9), w = { top: [[3, -b, h(b)]], sides: [[4, -x4, (8 + h(x4)) / 2], [-4, -x4, (8 + h(x4)) / 2]], foot: [[4, -(y + x4) / 2, 8], [-4, -(y + x4) / 2, 8]], toe: [[0, -y, 8]], ring: [[0, r, 8]] };
  const q = await sum([box("b", 80, 80, 8), { ...cylinder("w", 2 * r, 50), op: "join", targets: ["b"] } as any, ...rib(4, y, z)], w, steps.map((s) => [s, R])); check(`${y} × ${z} on a Ø${2 * r} boss, R${R}: ${steps.join(", then ")}`, !q.problems && q.valid && !q.thin && q.faces === faces && near(q.dv, want, 2e-3), say(q, want));
}
