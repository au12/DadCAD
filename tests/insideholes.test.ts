// @wasmlib
// Holes drilled from inside a ring or a bowl. The hole's plane only touches the wall there, and the wall stands above it all
// round: until v0.28 a thin lip was left at the hole's mouth (4.2 mm³ of it on an 8 mm hole from inside a Ø40 bore). Each is
// held to what the hole takes out, added up over its own disc.
import { box, build, check, K, near, STD_PLANES } from "./lib";
import { meshVolume } from "../src/kernel/verify";

const prim = (id: string, shape: string, params: any, o: any = {}) => ({ id, name: id, type: "primitive", shape, params, plane: STD_PLANES.XY, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [], ...o });
const tube = [prim("r", "tube", { diameter: "50", inner: "40", height: "40" })], inside = { origin: [20, 0, 20], normal: [-1, 0, 0], xDir: [0, 1, 0] };
const hole = (o: any = {}) => ({ id: "h", name: "h", type: "hole", points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "8", depth: "60", through: true, tapped: false, targets: ["r"], plane: inside, ...o });
/** a sum over a disc: y across the bend, q from the middle */
const over = (R: number, f: (y: number, q: number) => number) => { let s = 0; const N = 1200, A = 360; for (let i = 0; i < N; i++) for (let k = 0; k < A; k++) { const q = (R * (i + 0.5)) / N, a = (2 * Math.PI * (k + 0.5)) / A; s += f(q * Math.sin(a), q) * q; } return s * (R / N) * ((2 * Math.PI) / A); };
const inn = (y: number) => Math.sqrt(400 - y * y), out = (y: number) => Math.sqrt(625 - y * y), V = Math.PI * 225 * 40;
const go = async (name: string, fs: any[], want: number, faces: number) => {
  const { r, problems, volume, shape } = await build(fs), s = shape("r")!, v = volume("r"), m = r.bodies.reduce((a: number, b: any) => a + meshVolume(b), 0);
  check(name, !problems.length && s.isValid() && (s.faces.length === faces || K.name !== "wasmlib") && near(v, want, K.name === "wasmlib" ? 1e-6 : 4e-5) && near(v, m, 3e-3), `${v.toFixed(4)} for ${want.toFixed(4)}, ${s.faces.length} faces, drawn ${m.toFixed(1)} ${problems.join("; ")}`);
};
console.log("from inside a Ø40 bore");
await go("right through the wall", [...tube, hole()], V - over(4, (y) => out(y) - inn(y)), 5);
await go("3 deep, flat", [...tube, hole({ through: false, depth: "3", flat: true })], V - over(4, (y) => 23 - inn(y)), 6);
await go("with a counterbore", [...tube, hole({ kind: "counterbore", cbDiameter: "14", cbDepth: "2" })], V - over(7, (y) => 22 - inn(y)) - over(4, (y) => out(y) - 22), 7);
await go("with a countersink", [...tube, hole({ kind: "countersink", csDiameter: "14", csAngle: "90" })], V - over(7, (y, q) => 20 + Math.min(3, 7 - q) - inn(y)) - over(4, (y) => out(y) - 23), 8);
await go("two, the second 8 mm round the bend", [...tube, hole({ diameter: "5", points: [["0", "0"], ["8", "0"]] })], V - over(2.5, (y) => out(y) - inn(y)) - over(2.5, (y) => out(8 + y) - inn(8 + y)), 6);
await go("and from outside, as ever", [...tube, hole({ through: false, depth: "10", flat: true, plane: { origin: [25, 0, 20], normal: [1, 0, 0], xDir: [0, 1, 0] } })], V - over(4, (y) => out(y) - inn(y)), 5);
console.log("from inside a bowl");
{
  const bowl = [box("r", 60, 60, 30), prim("q", "sphere", { diameter: "40" }, { plane: { origin: [0, 0, 10], normal: [0, 0, 1], xDir: [1, 0, 0] }, op: "cut", targets: ["r"] })], a = await build(bowl);
  await go("a hole through its bottom", [...bowl, hole({ diameter: "10", plane: { origin: [0, 0, 10], normal: [0, 0, 1], xDir: [1, 0, 0] } })], a.volume("r") - over(5, (_y, q) => 30 - Math.sqrt(400 - q * q)), a.shape("r")!.faces.length + 1);
}
console.log("a thread and a nut's pocket from inside");
for (const [name, o] of [["tapped M8", { tapped: true, thread: { standard: "ISO", label: "M8x1.25", major: "8", pitch: "1.25", clearance: "0.1" } }], ["a nut's pocket", { kind: "nutTrap", nutAF: "13mm", nutDepth: "2mm" }]] as const) {
  const { problems, shape, r } = await build([...tube, hole(o)]), s = shape("r")!, m = r.bodies[0] as any;
  // nothing left standing where the screw or the nut goes in: no point of the part over the hole's mouth
  let lip = 0; for (let i = 0; i < m.vertices.length; i += 3) { const [x, y, z] = [m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]]; if (x > 0 && Math.hypot(y, z - 20) < 3.9 && x < 19.95) lip++; }
  check(name, !problems.length && s.isValid() && !s.hasOpenShell() && !lip, `${lip} points in the way ${problems.join("; ")}`);
}
