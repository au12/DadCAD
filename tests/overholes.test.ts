// @wasmlib
// A round or a bevel put in along a pocket's floor where a hole comes closer to the wall than it's wide: it rests on the floor either side, and the hole goes on up through it, as wide as its
// rim is there. Held to what that comes to by hand. Refused until v0.28 ("0.95 mm is about the most").
import { box, build, check, STD_PLANES } from "./lib";
await build([]);
const prim = (id: string, shape: string, params: Record<string, number>, at: number[], o: any = {}) => ({ id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), plane: STD_PLANES.XY, offset: at.map(String), rotate: "0", centered: false, op: "cut", targets: ["b"], ...o }) as any;
const blend = (type: string, size: number, ...ps: number[][]) => ({ id: "f", name: "f", type, edges: ps.map((p) => ({ body: "b", p })), faces: [], bodies: [], pickMode: "edges", radius: String(size), distance: String(size) }) as any;

// a 60 × 40 × 20 mm block with a 50 × 30 pocket, its floor 5 mm up
const pocket = [box("b", 60, 40, 20), prim("p", "box", { width: 50, depth: 30, height: 20 }, [0, 0, 5])], side = [0, 15, 5], floor = [side, [0, -15, 5], [25, 0, 5], [-25, 0, 5]];
/** how high the new face stands `d` from the wall (or, the same, how far out it is that far up) */
const high = (type: string, R: number, d: number) => (type === "chamfer" ? R - d : R - Math.sqrt(R * R - (R - d) ** 2));
const sum = (a: number, b: number, f: (x: number) => number, n = 20000) => { let s = 0; for (let i = 0; i < n; i++) s += f(a + ((i + 0.5) / n) * (b - a)); return (s * (b - a)) / n; };
const area = (type: string, R: number) => (type === "chamfer" ? 0.5 : 1 - Math.PI / 4) * R * R;
const put = async (base: any[], f: any) => { const a = await build(base), b = await build([...base, f]); return { v: b.volume("b") - a.volume("b"), why: [...a.problems, ...b.problems].join("; "), ok: !a.problems.length && !b.problems.length && b.shape("b")!.isValid() }; };
for (const [r, off] of [[2, 1.5], [2, 0.95], [2, 0.5], [3, 0.2]]) for (const type of ["fillet", "chamfer"]) for (const R of [1, 2]) {
  // (over the hole: strips along the wall, each as long as the hole is wide there)
  const y = 15 - off - r, over = sum(0, R, (d) => { const w = r * r - (15 - d - y) ** 2; return w > 0 ? 2 * Math.sqrt(w) * high(type, R, d) : 0; }), want = 50 * area(type, R) - over;
  const got = await put([...pocket, prim("h", "cylinder", { diameter: 2 * r, height: 40 }, [5, y, -10])], blend(type, R, side));
  check(`${type} ${R} mm, a Ø${2 * r} hole ${off} mm from the wall`, got.ok && Math.abs(got.v - want) < 2e-4, `${got.v.toFixed(5)} for ${want.toFixed(5)} ${got.why}`);
}
{
  const over = 6 * sum(0.5, 1, (d) => high("fillet", 1, d)), got = await put([...pocket, prim("h", "box", { width: 6, depth: 6, height: 40 }, [5, 11.5, -10])], blend("fillet", 1, side)), want = 50 * area("fillet", 1) - over;
  check("a square hole beside it", got.ok && Math.abs(got.v - want) < 1e-5, `${got.v.toFixed(5)} for ${want.toFixed(5)} ${got.why}`);
}
{
  // (the plane's own "up" is down: 7.6 mm over the ground, 0.6 over the floor)
  const got = await put([...pocket, prim("h", "cylinder", { diameter: 4, height: 40 }, [5, -7.6, 0], { plane: { origin: [0, 0, 0], normal: [0, 1, 0], xDir: [1, 0, 0] } })], blend("fillet", 1, side)), over = sum(0.6, 1, (d) => { const w = 4 - (d - 2.6) ** 2; return w > 0 ? 2 * Math.sqrt(w) * high("fillet", 1, d) : 0; }), want = 50 * area("fillet", 1) - over;
  check("a hole in the wall, just over the floor", got.ok && Math.abs(got.v - want) < 1e-4, `${got.v.toFixed(5)} for ${want.toFixed(5)} ${got.why}`);
}
{
  // a screw hole in each corner, 0.6 mm from both walls, and a round all the way round: each side's round, less what's over the holes, less what two of them share in the corner between
  const R = 1, r = 2, holes = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, y], i) => prim(`h${i}`, "cylinder", { diameter: 2 * r, height: 40 }, [x * 22.4, y * 12.4, -10]));
  const h = (d: number) => (d < R ? high("fillet", R, d) : 0), n = 1200; let corner = 0; // (one corner, 6 mm square: what stands on the floor there, where there's no hole under it)
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = ((i + 0.5) / n) * 6, y = ((j + 0.5) / n) * 6; if (Math.min(x, y) < R && (x - 2.6) ** 2 + (y - 2.6) ** 2 > r * r) corner += Math.max(h(x), h(y)) * (6 / n) ** 2; }
  const want = 4 * corner + (2 * (50 - 12) + 2 * (30 - 12)) * area("fillet", R), got = await put([...pocket, ...holes], blend("fillet", R, ...floor));
  check("a hole in each corner, and a round all the way round the floor", got.ok && Math.abs(got.v - want) < 2e-3, `${got.v.toFixed(4)} for ${want.toFixed(4)} ${got.why}`);
}
{
  // a countersunk screw hole, its rim 0.5 mm from the wall: the countersink goes on opening as it goes up through the round, as if it had been drilled after it
  const cs = { id: "c", name: "c", type: "hole", plane: { origin: [0, 0, 5], normal: [0, 0, 1], xDir: [1, 0, 0] }, points: [["5", "11.5"]], kind: "countersink", fit: "exact", diameter: "3", depth: "8", through: true, flat: true, cbDiameter: "10", cbDepth: "3", csDiameter: "6", csAngle: "90", targets: ["b"], body: "b" } as any;
  const n = 1500; let over = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const d = (i + 0.5) / n, x = (3 * (j + 0.5)) / n; over += Math.max(0, high("fillet", 1, d) - Math.max(0, Math.hypot(x, 3.5 - d) - 3)) * (6 / (n * n)); }
  const got = await put([...pocket, cs], blend("fillet", 1, side)), want = 50 * area("fillet", 1) - over;
  check("a countersunk hole beside it", got.ok && Math.abs(got.v - want) < 1e-4, `${got.v.toFixed(5)} for ${want.toFixed(5)} ${got.why}`);
}
