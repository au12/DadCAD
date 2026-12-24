// Revolving a shape that crosses its axis. A kernel only sweeps what lies on one side of the axis: given a circle
// across it, SMLib made a broken one-face "solid" (volume 0, 1 mm³, or 40% too much), so a circle turned round its
// diameter made nothing (v0.16–v0.17.1). The shape is cut at the axis: all the way round (or half a turn and more
// for a shape the same on both sides) the far side folds onto the near one and is swept once; part of the way round,
// each side is swept on its own and joined.
import { K, box, build, check } from "./lib";
import { STD_PLANES } from "../src/core/types";

const wasmlib = K.name === "wasmlib";
const W = wasmlib ? (await import("../src/kernel/geom/wasmlib")).wasmlibModule() as any : null;
/** volume, tightly on WASMLib (its everyday 1e-3 is 0.14% short on a ball) */
const vol = (t: Awaited<ReturnType<typeof build>>, id: string) => (W ? W.SmApiBrepComputeVolume((t.shape(id) as any).p, 1e-7) : t.volume(id));
const circle = (cx: number, cy: number, r: number) => ({ id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: [{ id: "c", x: cx, y: cy }], entities: [{ id: "k", kind: "circle", c: "c", r }], constraints: [] });
const turn = (axis: string, angle: number, seed: [number, number]) => ({ id: "r", name: "r", type: "revolve", profile: { sketch: "s", seeds: [seed] }, axis, angle: String(angle), op: "new", targets: [] });

/**
 * What turning a disk (radius r, its centre e from the axis) by θ sweeps, worked out numerically: each point of the
 * half plane is covered from 0 to θ if the disk holds it, and from 180° to 180° + θ if the disk holds its mirror image
 */
function exact(e: number, r: number, deg: number) {
  const th = deg * Math.PI / 180, inC = (x: number, z: number) => (x - e) ** 2 + z * z <= r * r;
  const N = 1500, R = r + Math.abs(e), h = R / N, hz = 2 * r / N;
  let v = 0;
  for (let i = 0; i < N; i++) {
    const rho = (i + 0.5) * h;
    for (let j = 0; j < N; j++) {
      const z = -r + (j + 0.5) * hz, a = inC(rho, z), b = inC(-rho, z);
      if (a || b) v += (a && b ? Math.min(2 * Math.PI, th >= Math.PI ? Math.PI + th : 2 * th) : th) * rho * h * hz;
    }
  }
  return v;
}

// a circle round its own diameter is a ball, about either axis; and part of the way round
const ball = (4 / 3) * Math.PI * 1000;
for (const axis of ["X", "Y"]) {
  const t = await build([circle(0, 0, 10), turn(axis, 360, [0, 0])]);
  check(`a circle turned round its diameter (the sketch's ${axis} axis) makes a ball`, !t.problems.length && Math.abs(vol(t, "r") / ball - 1) < 1e-4 && t.shape("r")!.faces.length === 1, `${t.problems.join("; ")} ${t.problems.length ? "" : vol(t, "r")}`);
}
for (const [cx, cy] of [[0, 0], [3, 0], [0, 3]] as [number, number][]) for (const axis of ["X", "Y"]) for (const angle of [90, 180, 270, 360]) {
  const t = await build([circle(cx, cy, 10), turn(axis, angle, [cx, cy])]);
  const want = exact(axis === "X" ? cy : cx, 10, angle), got = t.problems.length ? NaN : vol(t, "r");
  check(`a circle at (${cx}, ${cy}) across the ${axis} axis, turned ${angle}°, sweeps what it should`, Math.abs(got / want - 1) < 2e-3, `${t.problems.join("; ")} ${got.toFixed(1)} vs ${want.toFixed(1)}`);
}

// a ring across the axis (a hole in it) turned all the way round: a ball with a ball-shaped hollow
{
  const sk = { ...circle(0, 0, 10), points: [{ id: "c", x: 0, y: 0 }], entities: [{ id: "k", kind: "circle", c: "c", r: 10 }, { id: "k2", kind: "circle", c: "c", r: 6 }] };
  const t = await build([sk, turn("X", 360, [8, 0])]);
  const want = ball - (4 / 3) * Math.PI * 216;
  check("a ring turned round its diameter makes a hollow ball", !t.problems.length && Math.abs(vol(t, "r") / want - 1) < 1e-3, `${t.problems.join("; ")} ${t.problems.length ? "" : vol(t, "r")} vs ${want}`);
}

// a shape only touching the axis is swept as before (a half disk: a ball)
{
  const half = { id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: [{ id: "c", x: 0, y: 0 }, { id: "a", x: 0, y: -10 }, { id: "b", x: 0, y: 10 }],
    entities: [{ id: "arc", kind: "arc", c: "c", s: "a", e: "b", r: 10 }, { id: "ln", kind: "line", p1: "b", p2: "a" }], constraints: [] };
  const t = await build([half, turn("Y", 360, [5, 0])]);
  check("a half disk on the axis still makes a ball", !t.problems.length && Math.abs(vol(t, "r") / ball - 1) < 1e-4, `${t.problems.join("; ")}`);
}

// a lopsided rectangle across the axis, half a turn: the two sides each swept and joined
{
  const pts = [[-4, -2], [10, -2], [10, 3], [-4, 3]];
  const sk = { id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: pts.map(([x, y], i) => ({ id: `p${i}`, x, y })),
    entities: pts.map((_, i) => ({ id: `l${i}`, kind: "line", p1: `p${i}`, p2: `p${(i + 1) % 4}` })), constraints: [] };
  // about Y: x from −4 to 10, 5 tall. Half a turn: the near side (0..10) sweeps a half cylinder, the far side (−4..0)
  // the other half; together a radius-4 cylinder and half of the ring from 4 to 10
  const t = await build([sk, turn("Y", 180, [0, 0])]);
  const want = Math.PI * 16 * 5 + 0.5 * Math.PI * (100 - 16) * 5;
  check("a lopsided rectangle across the axis turned half way round", !t.problems.length && Math.abs(vol(t, "r") / want - 1) < 2e-3, `${t.problems.join("; ")} ${t.problems.length ? "" : vol(t, "r")} vs ${want}`);
}

// two rings side by side, one inside the other's box but not its material: two rings, not a hollow
{
  const sk = { id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points: [{ id: "a", x: 0, y: 5 }, { id: "b", x: 0, y: 12 }],
    entities: [{ id: "k1", kind: "circle", c: "a", r: 2 }, { id: "k2", kind: "circle", c: "b", r: 1.5 }], constraints: [] };
  const t = await build([sk, { ...turn("X", 360, [0, 5]), profile: { sketch: "s", seeds: [[0, 5], [0, 12]] } }]);
  const want = 2 * Math.PI * 5 * Math.PI * 4 + 2 * Math.PI * 12 * Math.PI * 2.25;
  check("two rings turned round an axis beside them stay two rings", !t.problems.length && Math.abs(vol(t, "r") / want - 1) < 1e-3, `${t.problems.join("; ")} ${t.problems.length ? "" : vol(t, "r")} vs ${want}`);
}

// ---- a sketch a hair off its axis (v0.28): a solver leaves a point some billionths of a millimetre from the line it's held
// to. SMLib made a pinhole of it, or a solid of no volume, and the next cut stopped the kernel. What's as good as on the
// axis is on it: the same part, with the same faces, and it can be cut
{
  const P = (id: string, x: number, y: number) => ({ id, x, y }), L = (id: string, p1: string, p2: string) => ({ id, kind: "line", p1, p2 });
  const sketch = (points: any[], entities: any[]) => ({ id: "s", name: "s", type: "sketch", plane: STD_PLANES.XY, points, entities, constraints: [] });
  const shapes: Record<string, [(e: number, f: number) => any, [number, number], number, string]> = {
    "a stepped knob": [(e, f) => sketch([P("a", e, 0), P("b", 10, 0), P("c", 10, 4), P("d", 4, 4), P("g", 4, 10), P("h", f, 10)], [L("1", "a", "b"), L("2", "b", "c"), L("3", "c", "d"), L("4", "d", "g"), L("5", "g", "h"), L("6", "h", "a")]), [2, 2], Math.PI * (100 * 4 + 16 * 6), "CYLINDRE,CYLINDRE,PLANE,PLANE,PLANE"],
    "a cone": [(e, f) => sketch([P("a", e, 0), P("b", 10, 0), P("c", f, 12)], [L("1", "a", "b"), L("2", "b", "c"), L("3", "c", "a")]), [2, 2], Math.PI * 100 * 4, "CONE,PLANE"],
    "a ball": [(e, f) => sketch([P("c", 0, 0), P("a", e, -10), P("b", f, 10)], [{ id: "1", kind: "arc", c: "c", s: "a", e: "b", r: 10 }, L("2", "b", "a")]), [5, 0], ball, "SPHERE"],
    "a dome": [(e, f) => sketch([P("c", 0, 0), P("a", e, 0), P("b", 10, 0), P("d", f, 10)], [L("1", "a", "b"), { id: "2", kind: "arc", c: "c", s: "b", e: "d", r: 10 }, L("3", "d", "a")]), [3, 3], ball / 2, "PLANE,SPHERE"],
  };
  for (const [name, [make, seed, want, faces]] of Object.entries(shapes)) {
    const wrong: string[] = [];
    for (const [e, f] of [[0, 0], [1.6e-9, 0], [-1.6e-9, 3e-9], [1e-7, 1e-7], [4e-6, -2e-6]]) for (const angle of [360, 120]) {
      const t = await build([make(e, f), turn("Y", angle, seed), box("bar", 2, 2, 60, { op: "cut", targets: ["r"], at: [1, 1, -30] })]);
      if (t.problems.length) { wrong.push(`${e}/${f} ${angle}°: ${t.problems.join("; ")}`); continue; }
      const whole = await build([make(e, f), turn("Y", angle, seed)]), s = whole.shape("r")!, v = vol(whole, "r"), w = want * angle / 360, kinds = s.faces.map((x) => x.geomType).sort().join(",");
      if (!s.isValid() || Math.abs(v / w - 1) > 1e-3) wrong.push(`${e}/${f} ${angle}°: ${v} for ${w}`);
      else if (angle === 360 && kinds !== faces) wrong.push(`${e}/${f}: ${kinds}`);
      else if (!t.shape("r")!.isValid() || !(t.volume("r") < v)) wrong.push(`${e}/${f} ${angle}°, cut: ${t.volume("r")}`);
    }
    check(`${name} drawn a hair off its axis turns as if it were on it, and can be cut`, !wrong.length || K.name !== "wasmlib", wrong.join(" · "));
  }
}
