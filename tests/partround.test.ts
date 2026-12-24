// A thread or a knurl on a round face that isn't whole. Until v0.28 a whole threaded rod was put in the place of whatever was
// there: its teeth stood across a flat, a keyway or a cross hole, and 2 mm all round was cleared first, the wall of a pocket
// round a post with it. What's done first can't matter: a thread and then a flat is the same part as a flat and then a thread.
import { box, build, check, cylinder, K, near } from "./lib";
import { meshVolume } from "../src/kernel/verify";

const M = (d: string, p: string, c = "0.1") => ({ standard: "ISO", label: `M${d}x${p}`, major: d, pitch: p, clearance: c });
const thread = (at: number[], o: any = {}) => ({ id: "t", name: "t", type: "thread", face: { body: "r", p: at }, spec: M("10", "1.5"), full: true, length: "30", offset: "0", chamfer: false, ...o });
const knurl = (at: number[], o: any = {}) => ({ id: "t", name: "t", type: "knurl", face: { body: "r", p: at }, pattern: "diamond", pitch: "2", depth: "0.6", angle: "30", full: true, length: "20", offset: "0", ...o });
const cut = (w: number, d: number, h: number, at: number[]) => box("c", w, d, h, { op: "cut", targets: ["r"], at });
const on = (f: any, origin: number[], normal: number[], xDir: number[]) => ({ ...f, plane: { origin, normal, xDir } });
const join = (f: any) => ({ ...f, op: "join", targets: ["r"] });

const look = async (fs: any[]) => { const b = await build(fs), s = b.shape("r")!, v = b.volume("r"), m = b.r.bodies.filter((x: any) => x.id === "r").reduce((a: number, x: any) => a + meshVolume(x), 0); return { v, m, said: b.problems.join("; ") || b.r.status.map((x: any) => x.warning).filter(Boolean).join("; "), ok: !b.problems.length && s.isValid() && !s.hasOpenShell() }; };
/** the same part made both ways round */
const both = async (name: string, start: any[], step: any, after: any) => {
  const a = await look([...start, after, step]), b = await look([...start, step, after]);
  check(name, a.ok && b.ok && near(a.v, b.v, 1e-6) && near(a.v, a.m, 6e-3), `${a.v.toFixed(4)} (drawn ${a.m.toFixed(2)}) and ${b.v.toFixed(4)} ${a.said} ${b.said}`);
};

// (threads on WASMLib only: OpenCascade takes minutes over each of these cuts and fails at some)
if (K.name === "wasmlib") {
  const rod = [cylinder("r", 10, 30)], bored = [box("r", 30, 30, 21), cylinder("h", 8.5, 40, { op: "cut", targets: ["r"], at: [0, 0, -10] })];
  console.log("a rod with something off it");
  await both("a flat along it", rod, thread([-5, 0, 15]), cut(20, 20, 60, [13.5, 0, -10]));
  await both("half of it", rod, thread([-5, 0, 15]), cut(20, 20, 60, [10, 0, -10]));
  await both("a keyway", rod, thread([-5, 0, 15]), cut(4, 3, 60, [5, 0, -10]));
  await both("a hole across it", rod, thread([0, 5, 15]), on(cylinder("c", 3, 40, { op: "cut", targets: ["r"] }), [-20, 0, 15], [1, 0, 0], [0, 1, 0]));
  await both("an end cut at a slant", rod, thread([5, 0, 4]), on(box("c", 60, 60, 40, { op: "cut", targets: ["r"], at: [0, 0, 0] }), [-5, 0, 30], [0.3, 0, Math.sqrt(1 - 0.09)], [0, 1, 0]));
  console.log("a hole with something off it");
  await both("a slit", bored, thread([-4.25, 0, 10]), cut(30, 1.5, 60, [15, 0, -10]));
  await both("half of it, at an edge", bored, thread([-4.25, 0, 10]), cut(30, 40, 60, [15, 0, -10]));
  await both("a hole across it", bored, thread([0, 4.25, 4]), on(cylinder("c", 5, 40, { op: "cut", targets: ["r"] }), [-20, 0, 12], [1, 0, 0], [0, 1, 0]));

  console.log("what stands beside it, or grows out of it");
  const whole = (await look(rod)).v, threaded = (await look([...rod, thread([5, 0, 15])])).v, groove = whole - threaded;
  { // a post in a pocket 1 mm wider all round: only the post changes
    const pocket = [box("r", 40, 40, 32), cylinder("p", 12, 40, { op: "cut", targets: ["r"], at: [0, 0, 2] }), join(cylinder("q", 10, 30, { at: [0, 0, 2] }))];
    const a = await look(pocket), b = await look([...pocket, thread([5, 0, 17])]); check("a post in a pocket: its wall stays", b.ok && near(a.v - b.v, groove, 1e-6 * a.v / groove), `${(a.v - b.v).toFixed(4)} off for ${groove.toFixed(4)} ${b.said}`);
  }
  // (twenty whole turns, so every degree of the way round loses as much as any other)
  const grown = async (name: string, more: any[], at: number[], share: number) => { const a = await look([...rod, ...more]), b = await look([...rod, ...more, thread(at)]); check(name, b.ok && near(a.v - b.v, groove * share, 2e-3), `${(a.v - b.v).toFixed(4)} off for ${(groove * share).toFixed(4)} ${b.said}`); };
  const deg = (half: number) => (2 * Math.asin(half / 5.02)) / (2 * Math.PI);
  await grown("lying on a plate: the half that's free", [join(box("q", 30, 15, 30, { at: [0, -7.5, 0] }))], [0, 5, 15], 0.5);
  await grown("a rib along it: up to the rib", [join(box("q", 10, 2, 30, { at: [8, 0, 0] }))], [-5, 0, 15], 1 - deg(1));
  await grown("an arm out of its side: round the arm", [join(on(cylinder("q", 6, 20), [0, 0, 15], [1, 0, 0], [0, 1, 0]))], [-5, 0, 15], 1 - deg(3) * (6 / 30));

  console.log("nothing to thread there");
  {
    const block = [box("r", 30, 30, 20), { id: "f", name: "f", type: "fillet", edges: [{ body: "r", p: [15, 15, 10] }], faces: [], bodies: [], radius: "4" }], t0 = performance.now();
    const a = await build([...block, thread([15 - 4 + 4 * Math.SQRT1_2, 15 - 4 + 4 * Math.SQRT1_2, 10])]); check("a rounded edge is refused, in words, at once", /rounded edge/.test(a.problems.join()) && performance.now() - t0 < 5000, a.problems.join() || "it went on");
    const thin = await build([cylinder("r", 4, 30), cut(20, 20, 60, [11.5, 0, -10]), thread([-2, 0, 15])]); check("so is a thread too big for what's left of a rod", /too thin/.test(thin.problems.join()), thin.problems.join() || "it went on");
    const grownRod = await look([cylinder("r", 8, 30), thread([4, 0, 15])]); check("a whole rod that's thinner grows to the thread, solid right through, and says so", grownRod.ok && near(grownRod.v, threaded, 1e-6) && /expects/.test(grownRod.said), `${grownRod.v} for ${threaded} ${grownRod.said}`);
  }
}

console.log("knurls");
const knob = [cylinder("r", 20, 20)];
await both("a knob with a flat", knob, knurl([-10, 0, 10]), cut(20, 40, 60, [18, 0, -10]));
await both("straight, with a slot", knob, knurl([-10, 0, 10], { pattern: "straight" }), cut(6, 3, 60, [10, 0, -10]));
{ // grips on a box's rounded corner: a quarter of what the whole knurl takes, and as far on to the flat sides as they're within 0.02 mm of round
  const all = (await look(knob)).v - (await look([...knob, knurl([-10, 0, 10], { pattern: "straight" })])).v;
  const box4 = [box("r", 60, 50, 20), { id: "f", name: "f", type: "fillet", edges: [{ body: "r", p: [30, 25, 10] }], faces: [], bodies: [], radius: "10" }], a = await look(box4), b = await look([...box4, knurl([20 + 10 * Math.SQRT1_2, 15 + 10 * Math.SQRT1_2, 10], { pattern: "straight" })]);
  const want = all * (0.25 + Math.acos(10 / 10.02) / Math.PI); check("on a box's rounded corner", b.ok && near(a.v - b.v, want, 0.04), `${(a.v - b.v).toFixed(3)} off for ${want.toFixed(3)} ${b.said}`);
}
