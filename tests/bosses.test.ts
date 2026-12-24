// The inside corner between a plate's side and a round boss that stands out of it, rounded: wherever the cylinder's surface
// happens to start, and with the plate's own edges rounded first. Held to the exact amount a ball of that size leaves. Until
// v0.28 the round was refused where a cylinder's surface started within its reach, and always beside a rounded edge.
import { build, check, K, near, STD_PLANES } from "./lib";

const H = 12, r = 9, side = -15, prim = (id: string, shape: string, params: any, o: any = {}) => ({ id, name: id, type: "primitive", shape, params, plane: STD_PLANES.XY, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "join", targets: ["b"], ...o });
const plate = prim("b", "box", { width: "50", depth: "30", height: String(H) }, { op: "new", targets: [] }), boss = (cy: number) => prim("c", "cylinder", { diameter: String(2 * r), height: String(H) }, { offset: ["0", String(cy), "0"] });
const fillet = (id: string, radius: number, ...p: number[][]) => ({ id, name: id, type: "fillet", edges: p.map((q) => ({ body: "b", p: q })), radius: String(radius) });
const rounded = (R: number) => fillet("e", R, [0, side, H], [0, side, 0]), corner = (cy: number, R: number, way: number) => fillet("f", R, [way * Math.sqrt(r * r - (cy - side) ** 2), side, H / 2]);
const at = async (...f: any[]) => { const b = await build(f), s = b.shape("b")!; return { v: b.volume("b"), faces: s.faces.length, valid: s.isValid(), problems: b.problems.join("; ") }; };
/** what a round of `R` adds, seen from above: between the straight side, the boss's circle and the round's own */
function added(cy: number, R: number): number {
  const c = [Math.sqrt((r + R) ** 2 - (side - R - cy) ** 2), side - R], P = [Math.sqrt(r * r - (cy - side) ** 2), side], A = [c[0], side], B = [(c[0] * r) / (r + R), cy + ((c[1] - cy) * r) / (r + R)];
  const cut = (p: number[], q: number[], rad: number) => { const h = Math.asin(Math.hypot(p[0] - q[0], p[1] - q[1]) / 2 / rad); return rad * rad * (h - Math.sin(h) * Math.cos(h)); };
  return Math.abs((A[0] - P[0]) * (B[1] - P[1]) - (B[0] - P[0]) * (A[1] - P[1])) / 2 - cut(A, B, R) - cut(B, P, r);
}
const all = async (name: string, f: () => AsyncGenerator<string>) => { const bad: string[] = []; let n = 0; for await (const x of f()) { n++; if (x) bad.push(x); } check(`${name} (${n})`, !bad.length, bad.slice(0, 6).join("\n       ")); };

console.log("a boss half out of a plate");
await all("the corner rounds wherever its surface starts", async function* () {
  for (const cy of [-18, -16, -15.5, -15, -14.5, -14, -12]) { const a = await at(plate, boss(cy)); for (const R of [1, 3]) for (const way of [1, -1]) {
    // (OpenCascade puts a corner in the middle of the picked edge where its surface starts right on it)
    if (K.name !== "wasmlib" && cy === -15 && way > 0) continue;
    const b = await at(plate, boss(cy), corner(cy, R, way)), want = added(cy, R) * H; yield b.problems || !b.valid || Math.abs(b.v - a.v - want) > 2e-3 ? `axis at ${cy}, R${R}, ${way > 0 ? "right" : "left"}: ${(b.v - a.v).toFixed(4)} for ${want.toFixed(4)} ${b.problems}` : "";
  } }
});
for (const cy of [-18, -15.5, -14.5]) { const a = await at(plate, boss(cy)); check(`its side is one face (axis ${side - cy} out)`, a.valid && a.faces === 8, `${a.faces} faces`); }

console.log("beside a plate's rounded edges");
// (what a ball leaves there, counted on a 0.02 mm grid)
for (const [cy, r1, R, more] of [[-11, 1, 1, 0.78096], [-11, 3, 3, 7.74163], [-11, 3, 4, 12.24886], [-11, 2, 3, 6.39874]]) {
  const a = await at(plate, rounded(r1), boss(cy)), b = await at(plate, rounded(r1), boss(cy), corner(cy, R, 1));
  check(`edges rounded ${r1}, corner ${R}`, !b.problems && b.valid && near((b.v - a.v) / more, 1, K.name === "wasmlib" ? 0.005 : 0.03), `${(b.v - a.v).toFixed(4)} for ${more} ${b.problems}`);
}
if (K.name === "wasmlib") await all("every size beside every size of rounded edge", async function* () {
  for (const cy of [-18, -16, -15, -14.5, -11]) for (const r1 of [1, 2, 3]) { const a = await at(plate, rounded(r1), boss(cy)); for (const R of [0.5, 1, 2, 3]) {
    const b = await at(plate, rounded(r1), boss(cy), corner(cy, R, 1)), flat = added(cy, R) * H, d = b.v - a.v;
    yield b.problems || !b.valid || !(d > flat && d < flat * 1.9 + 0.3) ? `axis at ${cy}, edges rounded ${r1}, corner ${R}: ${d.toFixed(4)} more, on square edges ${flat.toFixed(4)} ${b.problems}` : "";
  } }
});
