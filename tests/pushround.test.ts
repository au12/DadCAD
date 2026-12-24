// A hole or a round post made bigger or smaller by hand (Push/Pull on it, src/kernel/round.ts): the volume it takes or gives,
// worked out from its circle, whatever else runs through it — and refused when it isn't a hole or a post at all.
import { box, build, check, cylinder, near } from "./lib";
import { nearestFace } from "../src/kernel/engine";
import { pushRound, roundOf } from "../src/kernel/round";

const PI = Math.PI, ring = (r: number, q: number, h: number) => PI * (r * r - q * q) * h;
const front = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
const plate = (w: number, d: number, h: number) => box("b", w, d, h);
const cut = (dia: number, h: number, at: number[], id = "c", plane?: any) => ({ ...cylinder(id, dia, h, { op: "cut", targets: ["b"], at }), ...(plane ? { plane } : {}) });
const add = (dia: number, h: number, at: number[]) => cylinder("c", dia, h, { op: "join", targets: ["b"], at });
/** what, the steps, where it's tapped, and what d mm more on its skin does to the part: null when it has to be refused */
const cases: [string, any[], [number, number, number], (d: number) => number | null][] = [
  ["a hole right through", [plate(40, 30, 5), cut(5, 9, [0, 0, -2])], [2.5, 0, 2], (d) => ring(2.5, 2.5 - d, 5)],
  ["a blind hole", [plate(40, 30, 6), cut(8, 4, [0, 0, 3])], [4, 0, 4.5], (d) => ring(4, 4 - d, 3)],
  ["the narrow part of a counterbore", [plate(40, 30, 10), cut(5, 14, [0, 0, -2]), cut(9, 6, [0, 0, 6], "d")], [2.5, 0, 2], (d) => ring(2.5, 2.5 - d, 6)],
  ["the wide part of it", [plate(40, 30, 10), cut(5, 14, [0, 0, -2]), cut(9, 6, [0, 0, 6], "d")], [4.5, 0, 8], (d) => ring(4.5, 4.5 - d, 4)],
  ["a post", [plate(40, 30, 5), add(10, 12, [0, 0, 5])], [5, 0, 10], (d) => ring(5 + d, 5, 12)],
  ["a tube, from outside", [cylinder("b", 20, 12), cut(12, 20, [0, 0, -2])], [10, 0, 6], (d) => ring(10 + d, 10, 12)],
  ["…and from inside", [cylinder("b", 20, 12), cut(12, 20, [0, 0, -2])], [6, 0, 6], (d) => ring(6, 6 - d, 12)],
  ["a hole on its side", [plate(20, 20, 30), cut(6, 40, [0, 15, -20], "c", front)], [3, 0, 15], (d) => ring(3, 3 - d, 20)],
  ["one half of a hole a slot cuts in two", [plate(40, 30, 30), cut(6, 40, [0, 0, -2]), box("d", 20, 40, 10, { op: "cut", targets: ["b"], at: [0, 0, 10] })], [3, 0, 25], (d) => ring(3, 3 - d, 10)],
  ["a rounded corner", [plate(40, 30, 10), { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [20, 15, 5] }], faces: [], bodies: [], pickMode: "edges", radius: "4" }], [20 - 4 + 4 * Math.SQRT1_2, 15 - 4 + 4 * Math.SQRT1_2, 5], () => null],
];
for (const [name, steps, p, change] of cases) {
  const t: any = await build(steps), s = t.shape("b"), f = s && nearestFace(s, p), w = f && roundOf(s, f), was = s?.volume(), wrong: string[] = [...t.problems];
  if (!w) wrong.push("not seen as round");
  else for (const d of [-0.5, -0.1, 0.05, 0.1, 0.5]) {
    const want = change(d); let got: number | null = null, why = "";
    try { const q = pushRound(s, w, d); got = q.volume() - was; if (!q.isValid() || q.hasOpenShell() || q.solids().length !== 1) why = "not one sound solid"; } catch (e: any) { why = e.message; }
    if (want === null ? got !== null : got === null || why || !near(got, want, 1e-6)) wrong.push(`${d}: ${got} for ${want} ${why}`);
  }
  check(change(0.1) === null ? `${name} isn't a hole or a post: refused` : `${name}, made bigger and smaller: exactly that much plastic`, !wrong.length, wrong.join("; "));
}
{
  // the same through Push/Pull, as the timeline has it
  const steps = [plate(40, 30, 5), cut(5, 9, [0, 0, -2])], t: any = await build([...steps, { id: "pp", name: "pp", type: "pressPull", faces: [{ body: "b", p: [2.5, 0, 2], n: [-1, 0, 0] }], distance: "-0.1" }]);
  check("Push/Pull on a hole opens it by 0.1 mm all round: Ø5 becomes Ø5.2", !t.problems.length && near(t.volume("b"), 40 * 30 * 5 - PI * 2.6 ** 2 * 5, 1e-6), `${t.problems.join("; ")} ${t.volume("b")}`);
}
