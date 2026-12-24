// A part that's several bodies in one step, as an import often is (v0.28): rounded, bevelled and hollowed along the edges and
// faces of one of them, or of two at once, the rest left alone. SMLib was handed the edges of the old bodies to look for in
// a copy of them all, read through the nothing it found, and stopped.
import { K, build, check } from "./lib";

await build([]);
const move = (s: any, v: number[]) => s.translate(v), PI = Math.PI;
const parts = () => K.compound([K.box(20, 20, 10) as any, move(K.box(10, 10, 10), [30, 0, 0]), move(K.cylinder(5, 10), [0, 30, 0])]);
const whole = 4000 + 1000 + 250 * PI;
const imp = { id: "i", name: "i", type: "import", format: "step", fileName: "three.step", data: Buffer.from(await K.exportStep([{ shape: parts(), name: "three" }]).text()).toString("base64") };
const at = (...p: number[]) => ({ body: "i", p }), wedge = (r: number, len: number) => (1 - PI / 4) * r * r * len;
const steps: [string, any, number][] = [
  ["an upright edge of the first box rounded", { type: "fillet", edges: [at(10, 10, 5)], radius: "3" }, whole - wedge(3, 10)],
  ["an edge of each box rounded in one step", { type: "fillet", edges: [at(10, 10, 5), at(35, 5, 5)], radius: "2" }, whole - 2 * wedge(2, 10)],
  ["the rod's rim bevelled", { type: "chamfer", edges: [at(5, 30, 10)], distance: "1" }, whole - (PI * 25 - (PI / 3) * (25 + 20 + 16))],
  ["the second box hollowed from its top", { type: "shell", faces: [at(30, 0, 10)], thickness: "1", body: "i" }, whole - 8 * 8 * 9],
];
const t0 = await build([imp]);
check("an import of three separate bodies comes in whole", !t0.problems.length && t0.shape("i")!.solids().length === 3 && Math.abs(t0.volume("i") - whole) < 1e-3, `${t0.problems.join("; ")} ${t0.volume("i")} for ${whole}`);
for (const [name, step, want] of steps) {
  const t = await build([imp, { id: "s", name: "s", ...step }]), s = t.shape("i");
  check(`${name}, the other bodies left as they were`, !t.problems.length && !!s && s.isValid() && s.solids().length === 3 && Math.abs(t.volume("i") - want) < 0.01, `${t.problems.join("; ")} ${t.volume("i")} for ${want}, ${s?.solids().length} bodies`);
}
