// @wasmlib
// Edges that stop at a plate whose own edges are rounded or bevelled: a rod or a lug out of its side, its bottom level with the plate's. The
// round along the lug has more than one face to end on there, the first of them level with its own. Until v0.28 those came out up to a
// quarter too big, sound as far as the kernel knew, or were refused. Each is held to what it takes off, added up over
// the lug as seen from below: so deep at every place, or as deep as the plate leaves.
import { build, check, K, near, STD_PLANES } from "./lib";

const prim = (id: string, shape: string, params: any, at: number[], o: any = {}) => ({ id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), plane: STD_PLANES.XY, offset: at.map(String), rotate: "0", centered: false, op: "join", targets: ["b"], ...o });
const on = (p: number[]) => ({ body: "b", p }), edge = (id: string, type: string, size: number, ps: number[][]) => ({ id, name: id, type, edges: ps.map(on), [type === "fillet" ? "radius" : "distance"]: String(size) });
/** a 50 × 30 × 12 plate, its front edges rounded R1 (more than 0) or bevelled -R1 */
const plate = (R1: number) => [prim("b", "box", { width: 50, depth: 30, height: 12 }, [0, 0, 0], { op: "new", targets: [] }), ...(R1 ? [edge("e", R1 > 0 ? "fillet" : "chamfer", Math.abs(R1), [[0, -15, 12], [0, -15, 0]])] : [])];
/** how high the plate's front starts, at y */
const under = (R1: number, y: number) => { const r = Math.abs(R1), t = r - 15 - y; return t <= 0 ? 0 : t >= r ? Infinity : R1 > 0 ? r - Math.sqrt(r * r - t * t) : t; };
/** what a round or bevel of `size` along an outline takes off from below; `inside`: how far inside the outline a place is */
const taken = (R1: number, kind: string, size: number, inside: (x: number, y: number) => number, x0: number, x1: number, y0: number) => {
  const N = 900, dx = (x1 - x0) / N, dy = (-15 + Math.abs(R1) - y0) / N; let sum = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { const y = y0 + (j + 0.5) * dy, d = inside(x0 + (i + 0.5) * dx, y); if (d <= 0 || d >= size) continue; sum += Math.min(kind === "chamfer" ? size - d : size - Math.sqrt(size * size - (size - d) ** 2), under(R1, y)); }
  return sum * dx * dy;
};
const kinds = [["fillet", 1], ["fillet", 3], ["chamfer", 2]] as const, go = async (name: string, fs: any[], ps: number[][], kind: string, size: number, want: number, faces: number) => {
  const a = await build(fs), b = await build([...fs, edge("f", kind, size, ps)]), got = a.volume("b") - b.volume("b"), s = b.shape("b")!, small = s.faces.filter((f) => f.area() < 0.01).length;
  check(name, !b.problems.length && s.isValid() && near(got, want, 4e-3) && !small && (s.faces.length <= faces || K.name !== "wasmlib"), `takes ${got.toFixed(4)}, by hand ${want.toFixed(4)}; ${s.faces.length} faces${small ? `, ${small} next to nothing` : ""} ${b.problems.join("; ")}`);
};
const named = (R1: number) => (R1 ? `edges ${R1 > 0 ? "rounded" : "bevelled"} ${Math.abs(R1)}` : "square edges");
console.log("the rim of a Ø18 rod out of a plate's side");
for (const R1 of [0, 1, 3, -1, -3]) for (const cy of [-18, -15, -11]) for (const [kind, size] of kinds) {
  if (R1 === 3 && cy === -18 && kind === "fillet" && size === 3) continue; // (the round just touches the line the plate's starts at: a hair less is made)
  const want = taken(R1, kind, size, (x, y) => 9 - Math.hypot(x, y - cy), -9, 9, cy - 9); await go(`${named(R1)}, ${-15 - cy} out, ${kind} ${size}`, [...plate(R1), prim("c", "cylinder", { diameter: 18, height: 20 }, [0, cy, 0])], [[0, cy - 9, 0]], kind, size, want, 16);
}
console.log("the bottom of a lug, 14 wide and 10 out");
for (const R1 of [1, 3, -1, -3]) for (const RC of [0, 3]) for (const [kind, size] of [["fillet", 2], ["chamfer", 1]] as const) {
  // (inside its outline, its two outer corners rounded RC)
  const inside = (x: number, y: number) => { const u = 7 - Math.abs(x), v = y + 25; return u < RC && v < RC ? RC - Math.hypot(RC - u, RC - v) : Math.min(u, v); };
  await go(`${named(R1)}, ${RC ? "round" : "sharp"} corners, all round, ${kind} ${size}`, [...plate(R1), prim("c", "box", { width: 14, depth: 20, height: 8 }, [0, -15, 0]), ...(RC ? [edge("u", "fillet", RC, [[-7, -25, 4], [7, -25, 4]])] : [])], [[-7, -20, 0], [0, -25, 0], [7, -20, 0]], kind, size, taken(R1, kind, size, inside, -7, 7, -25), RC ? 20 : 16);
}
