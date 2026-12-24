// What a sketch's outline becomes (v0.28): arcs that start and end anywhere, both sides of a two-sided extrude, a hole that
// goes round with the ring it's in; and what a part measures, held to the answers worked out by hand.
//   An arc running on past three o'clock was refused ("couldn't work this one out"), so a keyhole with its slot at the top
//   was. A two-sided extrude flipped while it was one-sided made only a slab beside the sketch. A profile with a hole in
//   it, turned all the way round, was drawn and exported with the hole's skin inside out, for a slicer to fill in.
import { K, build, check } from "./lib";
import { STD_PLANES } from "../src/core/types";
import { meshVolume } from "../src/kernel/verify";

const extrude = (seed: [number, number], o: any = {}) => ({ id: "x", name: "x", type: "extrude", profile: { sketch: "s", seeds: [seed] }, mode: "one", distance: "5", distance2: "3", taper: "0", flip: false, op: "new", targets: [], ...o });

// ---- a keyhole, its slot every which way
{
  const wrong: string[] = [], r = 5, w = 1.5, l = 12, k = Math.sqrt(r * r - w * w), th = 2 * Math.asin(w / r), want = 5 * ((r * r * (2 * Math.PI - th)) / 2 + w * k + 2 * w * (l - k));
  for (let at = 0; at < 360; at += 15) {
    const c = Math.cos((at * Math.PI) / 180), s = Math.sin((at * Math.PI) / 180), P = (id: string, x: number, y: number) => ({ id, x: x * c - y * s, y: x * s + y * c }), L = (id: string, p1: string, p2: string) => ({ id, kind: "line", p1, p2 });
    const sk = { id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: [P("c", 0, 0), P("a", k, w), P("b", k, -w), P("d", l, -w), P("e", l, w)], entities: [{ id: "1", kind: "arc", c: "c", s: "a", e: "b", r }, L("2", "b", "d"), L("3", "d", "e"), L("4", "e", "a")], constraints: [] };
    const t = await build([sk, extrude([0, 0])]);
    if (t.problems.length) wrong.push(`${at}°: ${t.problems.join("; ")}`);
    else if (Math.abs(t.volume("x") / want - 1) > 1e-7 || t.shape("x")!.faces.length !== 6) wrong.push(`${at}°: ${t.volume("x")} for ${want}, ${t.shape("x")!.faces.length} faces`);
  }
  check("a keyhole extrudes whichever way its slot points", !wrong.length, wrong.join(" · "));
}

// ---- both sides of the sketch, also flipped
{
  const wrong: string[] = [], pts = [[0, 0], [8, 0], [8, 8], [0, 8]];
  const sk = { id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: pts.map(([x, y], i) => ({ id: `p${i}`, x, y })), entities: pts.map((_, i) => ({ id: `l${i}`, kind: "line", p1: `p${i}`, p2: `p${(i + 1) % 4}` })), constraints: [] };
  for (const [mode, flip, lo, hi] of [["one", false, 0, 8], ["one", true, -8, 0], ["symmetric", false, -4, 4], ["symmetric", true, -4, 4], ["two", false, -3, 8], ["two", true, -8, 3]] as const) {
    const t = await build([sk, extrude([4, 4], { mode, flip, distance: "8" })]), b = t.shape("x")?.bbox();
    if (t.problems.length || !b || Math.abs(b[0][2] - lo) > 1e-6 || Math.abs(b[1][2] - hi) > 1e-6 || Math.abs(t.volume("x") - 64 * (hi - lo)) > 1e-6) wrong.push(`${mode}${flip ? ", flipped" : ""}: ${t.problems.join("; ")} ${b?.map((p) => p[2])} for ${lo} to ${hi}`);
  }
  check("an extrude goes as far as it says on each side, flipped or not", !wrong.length, wrong.join(" · "));
}

// ---- a ring with a hole running round inside it: hollow in the part, and in its triangles
{
  const pts = [[6, -4], [14, -4], [14, 4], [6, 4]], wrong: string[] = [];
  const sk = { id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: [...pts.map(([x, y], i) => ({ id: `p${i}`, x, y })), { id: "h", x: 10, y: 0 }], entities: [...pts.map((_, i) => ({ id: `l${i}`, kind: "line", p1: `p${i}`, p2: `p${(i + 1) % 4}` })), { id: "c", kind: "circle", c: "h", r: 2 }], constraints: [] };
  for (const angle of [360, 270, 180, 30]) {
    const t = await build([sk, { id: "x", name: "x", type: "revolve", profile: { sketch: "s", seeds: [[7, 0]] }, axis: "Y", angle: String(angle), op: "new", targets: [] }]);
    const want = ((angle * Math.PI) / 180) * 10 * (64 - 4 * Math.PI), s = t.shape("x"), m = s ? meshVolume(s.mesh({ tolerance: 0.01, angularTolerance: 0.1 })) : 0;
    if (t.problems.length || !s?.isValid() || Math.abs(t.volume("x") / want - 1) > 1e-7 || Math.abs(m / want - 1) > 2e-3 || s.solids().length !== 1) wrong.push(`${angle}°: ${t.problems.join("; ")} ${t.volume("x")}, by its triangles ${m}, for ${want}`);
  }
  check("a ring with a hole round inside it is hollow, drawn and exported too", !wrong.length, wrong.join(" · "));
}

// ---- volumes, areas and middles to a part in ten million: the everyday solids, and slabs with an arc for an edge (0.6% off
// on one of them until v0.28)
if (K.name === "wasmlib") {
  const up: any = STD_PLANES.XY, XZ: any = { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] }, wrong: string[] = [];
  const slab = (a: number, sweep: number) => { const P = (d: number): [number, number] => [3 + 10 * Math.cos((d * Math.PI) / 180), -2 + 10 * Math.sin((d * Math.PI) / 180)]; return (K.pen(P(a)).arcTo(P(a + sweep), P(a + sweep / 2)).close() as any).extrude(up, 2); };
  const slice = (sweep: number): [number, number, number[] | null] => { const t = (Math.abs(sweep) * Math.PI) / 180, A = 50 * (t - Math.sin(t)); return [2 * A, 2 * A + 2 * (10 * t + 20 * Math.sin(t / 2)), null]; };
  const cases: [string, () => any, [number, number, number[] | null]][] = [
    ["a box", () => K.box(10, 20, 30), [6000, 2200, [0, 0, 15]]],
    ["a rod", () => K.cylinder(5, 20), [Math.PI * 500, Math.PI * 250, [0, 0, 10]]],
    ["a ball", () => K.sphere(10), [(4000 / 3) * Math.PI, 400 * Math.PI, [0, 0, 0]]],
    ["a ring", () => (K.circle2(3) as any).translate(10, 0).revolve(XZ, [0, 0, 1], {}), [2 * Math.PI * 10 * Math.PI * 9, 4 * Math.PI * Math.PI * 30, [0, 0, 0]]],
    ["half a ball", () => (K.pen([0, 0]).lineTo([10, 0]).arcTo([0, 10], [10 * Math.SQRT1_2, 10 * Math.SQRT1_2]).close() as any).revolve(XZ, [0, 0, 1], {}), [(2000 / 3) * Math.PI, 300 * Math.PI, [0, 0, 3.75]]],
    ["a cone", () => (K.pen([0, 0]).lineTo([10, 0]).lineTo([0, 24]).close() as any).revolve(XZ, [0, 0, 1], {}), [800 * Math.PI, Math.PI * (100 + 260), [0, 0, 6]]],
    ["two rods crossed", () => { const r = (K.cylinder(5, 40) as any).translate([0, 0, -20]); return r.intersect(r.clone().rotate(90, [0, 0, 0], [1, 0, 0])); }, [(16 / 3) * 125, 400, [0, 0, 0]]],
    ...([[-135, 90], [-45, -180], [20, 300], [100, 340], [170, 15]] as const).map(([a, sw]): [string, () => any, [number, number, number[] | null]] => [`a slab with an arc of ${sw}° from ${a}°`, () => slab(a, sw), slice(sw)]),
  ];
  for (const [name, make, [v, a, mid]] of cases) {
    const s = make(), c = s.centerOfMass(), dv = s.volume() / v - 1, da = s.area() / a - 1;
    if (Math.abs(dv) > 1e-7 || Math.abs(da) > 3e-7 || (mid && Math.hypot(...mid.map((x, i) => x - c[i])) > 1e-6)) wrong.push(`${name}: volume off by ${dv.toExponential(1)}, area ${da.toExponential(1)}, middle ${c}`);
  }
  check("volumes, areas and middles are exact to seven figures", !wrong.length, wrong.join(" · "));
}
