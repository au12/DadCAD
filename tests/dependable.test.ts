// @wasmlib
// What a part must never do: go wrong without a word. Every case here came out wrong, or was refused, until v0.28, and is
// held to the answer worked out by hand (or by adding up thin slices of the shape, where there's no formula).
import { K, box, build, check, cylinder, near, polySketch, withWasmlib } from "./lib";
import { blend } from "../src/kernel/blend";
import { hollow } from "../src/kernel/hollow";
import { checkShell, meshMass, meshVolume, Skin, weigh } from "../src/kernel/verify";
import { exact, lines, make, total, type Prim } from "../bench/csg";

await withWasmlib(async () => {
  const PI = Math.PI, at = (s: any, p: number[]) => s.translate(p), mv = (s: any, tol = 0.004) => meshVolume(s.mesh({ tolerance: tol, angularTolerance: 0.05 }));
  /** a shape's volume both ways: by the kernel, and by its triangles */
  const holds = (name: string, f: () => any, want: number, tol = 2e-3) => {
    let s: any; try { s = f(); } catch (e: any) { return check(name, false, `refused: ${String(e.message).slice(0, 90)}`); }
    const a = s.volume(), b = mv(s), off = Math.max(Math.abs(a - want), Math.abs(b - want));
    check(name, off <= tol * want && s.isValid(), `${a.toFixed(2)} by the kernel, ${b.toFixed(2)} by its triangles, should be ${want.toFixed(2)}${s.isValid() ? "" : ", and has gaps in it"}`);
  };

  // ---- hollowing
  const shell = (p: number[] | null, t: number) => ({ id: "s", name: "s", type: "shell", body: "b", faces: p ? [{ body: "b", p }] : [], thickness: String(t) });
  const shelled = async (name: string, feats: any[], want: number) => { const t = await build(feats), v = t.volume("b"); check(name, !t.problems.length && Math.abs(v - want) < 2e-3 * want, `${v.toFixed(1)}, should be ${want.toFixed(1)} ${t.problems.join("; ")}`); };
  const cut = (p: number[]) => cylinder("c", 19, 21, { op: "cut", targets: ["b"], at: p });
  await shelled("a round tray keeps its wall all the way round", [cylinder("b", 50, 8), shell([0, 0, 8], 2)], PI * (625 * 8 - 529 * 6));
  await shelled("and after a cut that only just touches its top", [cylinder("b", 50, 8), cut([4, 21, 8]), shell([0, 0, 8], 2)], PI * (625 * 8 - 529 * 6));
  await shelled("a box after another was joined on flush", [box("b", 40, 30, 10), box("j", 20, 30, 10, { op: "join", targets: ["b"], at: [30, 0, 0] }), shell([0, 0, 10], 2)], 60 * 30 * 10 - 56 * 26 * 8);
  // (a countersunk hole beside a wall: its own wall runs on up to the opening, and nothing of a crack between that and the rest)
  { const t = await build([box("b", 36, 22, 20), { id: "h", name: "h", type: "hole", plane: { origin: [0, 0, 20], normal: [0, 0, 1], xDir: [1, 0, 0] }, points: [["-13", "-1"]], kind: "countersink", fit: "exact", diameter: "4.5", depth: "8", through: true, csDiameter: "10", csAngle: "90", tapped: false, targets: ["b"] }, shell([10, 0, 20], 3)]), v = t.volume("b"), n = t.shape("b")!.faces.length;
    check("a wall round a countersunk hole", !t.problems.length && Math.abs(v - 8555.2505) < 0.01 && (n <= 17 || K.name !== "wasmlib"), `${v.toFixed(4)} for 8555.2505, ${n} faces ${t.problems.join("; ")}`); }
  await shelled("a tube-like part with a hole through it", [cylinder("b", 40, 20), cylinder("h", 10, 20, { op: "cut", targets: ["b"] }), shell([15, 0, 20], 2)], PI * ((400 - 25) * 20 - (18 * 18 - 7 * 7) * 18));
  {
    // a box or a tub with rounded edges, opened at the top. A round smaller than the wall leaves nothing of itself inside,
    // and the wall runs straight up past it: until v0.28 a box with only its upright edges rounded like that came out
    // with its top cut off, a wall's thickness too short, and one with its top edges rounded had a rim half as thick as
    // its wall. A round bigger than the wall is followed inside, and the opening is as wide as the flat face it was.
    const C = 1 - PI / 4, D = 5 / 3 - PI / 2, topRounds = (w: number, r: number) => 4 * w * C * r * r - 4 * D * r ** 3;
    const edges = (ps: number[][], r: number) => ({ id: "f", name: "f", type: "fillet", edges: ps.map((p) => ({ body: "b", p })), radius: String(r) });
    const uprights = [[20, 20, 10], [-20, 20, 10], [20, -20, 10], [-20, -20, 10]], rims = [[20, 0, 20], [-20, 0, 20], [0, 20, 20], [0, -20, 20]];
    for (const [r, t] of [[1, 2], [2, 2], [3, 2], [3, 4]]) {
      const w = 40 - 2 * t, q = Math.max(0, r - t);
      await shelled(`a box with upright edges rounded ${r} mm and a ${t} mm wall`, [box("b", 40, 40, 20), edges(uprights, r), shell([0, 0, 20], t)], (1600 - 4 * C * r * r) * 20 - (w * w - 4 * C * q * q) * (20 - t));
      await shelled(`a box with its top edges rounded ${r} mm and a ${t} mm wall`, [box("b", 40, 40, 20), edges(rims, r), shell([0, 0, 20], t)],
        32000 - topRounds(40, r) - (q ? w * w * (20 - 2 * t) - topRounds(w, q) + (40 - 2 * r) ** 2 * t : w * w * (20 - t)));
    }
    const rim = (r: number) => PI * (400 * 20 - 40 * C * r * r + D * r ** 3);   // (Ø40 × 20, its top edge rounded)
    await shelled("a tub with its rim rounded less than its wall", [cylinder("b", 40, 20), edges([[20, 0, 20]], 1), shell([0, 0, 20], 2)], rim(1) - PI * 324 * 18);
    await shelled("a tub with its rim rounded as much as its wall", [cylinder("b", 40, 20), edges([[20, 0, 20]], 2), shell([0, 0, 20], 2)], rim(2) - PI * 324 * 18);
    // bevels smaller than the wall leave nothing of themselves inside: the hollow's corners are sharp
    const b: any = K.box(40, 30, 20), s = b.chamfer(b.edges.filter((e: any) => Math.abs(e.tangentAt(0.5)[2]) > 0.99), 1), top = s.faces.find((f: any) => f.geomType === "PLANE" && f.center[2] > 19.99);
    holds("bevels smaller than the wall", () => hollow(s, [top], 2), (40 * 30 - 2) * 20 - 36 * 26 * 18);
    holds("a hollow sealed all round", () => hollow(K.box(30, 30, 30) as any, [], 2), 27000 - 26 ** 3);
    // the check itself: a wall too thin on one side is seen
    const o: any = K.box(20, 20, 10), m = (x: any) => x.mesh({ tolerance: 0.02, angularTolerance: 0.2 }), was = m(o), i = o.faces.findIndex((f: any) => f.center[2] > 9.99), g = was.faceGroups[i], open = (t: number) => t >= g.start / 3 && t < (g.start + g.count) / 3;
    const cup = (dx: number) => o.cut(at(K.box(16, 16, 10), [dx, 0, 2]));
    check("the shell check passes a right one", checkShell(was, open, m(cup(0)), 2, 0.02).ok); check("and fails one with a wall 1 mm too thin", !checkShell(was, open, m(cup(1)), 2, 0.02).ok);
  }

  // ---- a part with a sealed hollow inside
  {
    const B: any = K.box(40, 40, 20), h: any = B.cut(at(K.box(10, 10, 6), [0, 0, 7])), V = 32000 - 600, rod = (r: number, l: number, p: number[]) => K.cylinder(r, l, p as any) as any;
    holds("a hole beside a hollow", () => h.cut(rod(3, 30, [15, 15, -5])), V - PI * 9 * 20);
    holds("a pocket that opens into it", () => h.cut(at(K.box(6, 6, 10), [0, 0, 12])), V - 36 * 7);
    holds("a ring cut round it", () => h.cut(rod(16, 10, [0, 0, 17]).cut(rod(12, 12, [0, 0, 16]))), V - PI * (256 - 144) * 3);
    holds("a boss over it", () => h.fuse(rod(5, 10, [0, 0, 20])), V + PI * 250);
    holds("the hollow filled again", () => h.fuse(at(K.box(10, 10, 6), [0, 0, 7])), 32000);
    const two = h.cut(at(K.box(60, 2, 30), [0, 14, -5])); check("cut in two, each piece keeps what's its own", two.solids().length === 2 && Math.abs(two.solids().reduce((a: number, x: any) => a + x.volume(), 0) - (V - 40 * 2 * 20)) < 5, `${two.solids().length} pieces`);
  }

  // ---- rounds and bevels
  {
    // one round, a hole whose rim runs into it: the round is taken off what's left of the edge
    const b: any = at(K.box(18, 12.6, 22), [0, 0, 0]).cut(K.cylinder(3, 40, [4, 2, -5]) as any), bottom = b.edges.filter((e: any) => e.geomType === "LINE" && Math.abs(e.pointAt(0.5)[2]) < 1e-6);
    let removed = 0; const N = 600, r = 3; // by thin columns: how much of each is above the block but below the round
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { const x = -9 + (18 * (i + 0.5)) / N, y = -6.3 + (12.6 * (j + 0.5)) / N; if (Math.hypot(x - 4, y - 2) < 3) continue; const u = 9 - Math.abs(x), v = 6.3 - Math.abs(y); const h = (d: number) => (d < r ? r - Math.sqrt(r * r - (r - d) ** 2) : 0); removed += Math.max(h(u), h(v)); }
    removed *= (18 * 12.6) / N / N;
    holds("four edges round a hole that reaches into the round", () => blend(b, bottom, "fillet", 3)!.shape, b.volume() - removed, 1e-3);
    // a round bigger than the bevel at its end
    const c0: any = K.box(20, 20, 20), c = c0.chamfer(c0.edges.filter((e: any) => { const p = e.pointAt(0.5); return Math.abs(p[1] + 10) < 1e-6 && Math.abs(p[2] - 20) < 1e-6; }), 1), up = c.edges.find((e: any) => { const p = e.pointAt(0.5); return Math.abs(p[0] - 10) < 1e-6 && Math.abs(p[1] + 10) < 1e-6; });
    const slice = (h: number) => { let a = 0; for (let k = 0; k < 400; k++) { const v = h + ((3 - h) * (k + 0.5)) / 400; a += 3 - Math.sqrt(9 - (3 - v) ** 2); } return (a * (3 - h)) / 400; }; let off = 19 * slice(0); for (let k = 0; k < 50; k++) off += slice((k + 0.5) / 50) / 50;
    holds("a round bigger than the bevel at its end", () => blend(c, [up], "fillet", 3)!.shape, c.volume() - off, 1e-3);
  }
  {
    // two holes that overlap, through a rounded rim: until v0.28 the whole part went, and was called sound
    const rod: any = K.cylinder(9, 20), s = rod.fillet(rod.edges.filter((e: any) => e.geomType === "CIRCLE" && Math.abs(e.pointAt(0)[2] - 20) < 1e-6), 1.5), holes = [[3.5, 7.5], [2.5, 6]];
    let gone = 0; const n = 1200; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const x = 0 + (6 * (i + 0.5)) / n, y = 4 + (6 * (j + 0.5)) / n; if (!holes.some(([a, b]) => Math.hypot(x - a, y - b) < 1.5)) continue; const d = Math.hypot(x, y); if (d < 9) gone += d < 7.5 ? 20 : 18.5 + Math.sqrt(2.25 - (d - 7.5) ** 2); } gone *= 36 / n / n;
    holds("two holes that overlap, through a rounded rim", () => holes.reduce((q: any, [x, y]) => q.cut(K.cylinder(1.5, 60, [x, y, -20])), s), s.volume() - gone, 1e-3);
  }

  // ---- shapes that only just touch
  {
    // a cone's rim, a ball and a rod against a side: the side is drawn whole, and the part weighs what it should
    const XZ: any = { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] }, b: any = at(K.box(12, 18, 13), [0, 0, -6.5]), cone = at((K.pen([0, 0]).hLine(3).lineTo([1.5, 8]).hLineTo(0).close() as any).revolve(XZ, [0, 0, 1]), [-3, -2.5, 1]);
    holds("a round pocket whose rim touches the outside", () => b.cut(cone), 12 * 18 * 13 - (PI * 5.5 * (9 + 4.5 + 2.25) * (1 - 0)) / 3 - (() => { const top = 3 - (1.5 * 5.5) / 8; return (PI * 5.5 * (9 + 3 * top + top * top)) / 3 - (PI * 5.5 * (9 + 4.5 + 2.25)) / 3; })());
    holds("a ball let into it to touch a side", () => b.cut(at(K.sphere(3), [-3, 2, 6])), 12 * 18 * 13 - 36 * PI + (PI * 2.5 * 2.5 * (9 - 2.5)) / 3);
    const bored = b.cut(K.cylinder(2, 6, [-6, 0, 4.5], [0, 0, 1]) as any); check("a part a hole only just opens the side of is sound", bored.isValid());
    const t: any = (K.box(20, 20, 10) as any).fuse(K.cylinder(5, 10, [15, 0, 0]) as any); holds("a rod standing against a wall, touching along a line", () => t, 4000 + 250 * PI);
  }

  // ---- asked another way: these SMLib won't do as they stand
  {
    const { xs, ys, cell } = lines(72), run = (log: [string, Prim][]) => { let s: any = null; for (const [op, q] of log) { const t = make(q); s = op === "new" ? t : op === "join" ? s.fuse(t) : op === "cut" ? s.cut(t) : s.intersect(t); } return s; };
    const B = (p: number[]): [string, Prim] => ["new", { k: "box", ax: 2, c: [0, 0, 0], p } as Prim], V = (log: [string, Prim][]) => exact(log, xs, ys).reduce((a, l) => a + total(l), 0) * cell;
    const cases: Record<string, [string, Prim][]> = {
      "a ring cut in a figure of eight by a flat side": [B([14, 15, 9]), ["cut", { k: "ring", ax: 0, c: [4, 0, 2], p: [5, 2] }], ["cut", { k: "ring", ax: 1, c: [-2, 4.5, 2], p: [5, 2.5] }]],
      "a rod across a ring-shaped groove": [B([14, 14, 10]), ["cut", { k: "ring", ax: 2, c: [0, 0, 5], p: [5, 1.5] }], ["join", { k: "cyl", ax: 0, c: [-3, 1, 4], p: [2, 12] }]],
    };
    for (const [name, log] of Object.entries(cases)) { let s: any = null; try { s = run(log); } catch (e: any) { check(name, false, e.message); continue; } const w = V(log), v = mv(s, 0.01); check(name, s.isValid() && Math.abs(v - w) < 0.012 * w, `${v.toFixed(1)}, should be ${w.toFixed(1)}`); }
  }

  // ---- what a part weighs, worked out twice
  {
    const { xs, ys, cell } = lines(96), P = (k: Prim["k"], ax: 0 | 1 | 2, c: number[], p: number[]) => ({ k, ax, c, p }) as Prim;
    const log: [string, Prim][] = [["new", P("box", 2, [0, 0, 0], [17, 15.5, 8])], ["join", P("cone", 1, [-6.5, 3.5, -6], [1.5, 2, 7.5])], ["cut", P("cyl", 2, [-1, -3.5, 2], [4.5, 6.5])], ["cut", P("cyl", 2, [2.5, 6.5, -3.5], [1.5, 3.5])], ["cut", P("ring", 1, [-3, 1.5, -2], [6.5, 1])]];
    let s: any = null; for (const [op, q] of log) { const t = make(q); s = op === "new" ? t : op === "join" ? s.fuse(t) : s.cut(t); }
    const w = weigh(s), want = exact(log, xs, ys).reduce((a, l) => a + total(l), 0) * cell; check("a part's weight holds where the kernel's own sum goes wrong", Math.abs(w.volume - want) < 0.01 * want, `${w.volume.toFixed(1)} (the kernel says ${s.volume().toFixed(1)}), should be ${want.toFixed(1)}`);
    const b: any = at(K.box(30, 20, 10), [5, -3, 2]), q = weigh(b); check("and its middle and its skin", Math.abs(q.volume - 6000) < 1e-3 && Math.abs(q.area - 2200) < 1e-3 && Math.hypot(q.center[0] - 5, q.center[1] + 3, q.center[2] - 7) < 1e-6, JSON.stringify(q));
    const m = meshMass(b.mesh({ tolerance: 0.1, angularTolerance: 0.5 })); check("the same from its triangles alone", Math.abs(m.volume - 6000) < 1e-2 && Math.abs(m.area - 2200) < 1e-2 && Math.hypot(m.center[0] - 5, m.center[1] + 3, m.center[2] - 7) < 1e-4);
    const skin = new Skin(b.mesh({ tolerance: 0.1, angularTolerance: 0.5 })); check("a point is told in from out", skin.inside(5, -3, 7) && !skin.inside(5, -3, 13) && Math.abs(skin.nearest(5, -3, 15).d - 3) < 1e-6);
  }

  // ---- a hair out of line: a side a few millionths of a millimetre off the other body's, as rounded files leave
  {
    const { xs, ys, cell } = lines(72), P = (k: Prim["k"], ax: 0 | 1 | 2, c: number[], p: number[]) => ({ k, ax, c, p }) as Prim, B = (p: number[]): [string, Prim] => ["new", P("box", 2, [0, 0, 0], p)];
    const cases: Record<string, [string, Prim][]> = {
      "a rod along a side, its axis a hair above the top": [B([12.5, 15, 10]), ["cut", P("ball", 2, [7, -1, 6.5], [2.5])], ["join", P("cyl", 2, [5.5, -3.5, 1], [1.5, 10])], ["join", P("cyl", 0, [1.5, -6.5, 5.000019170391374], [1, 9.5])]],
      "a cone whose rim is a hair out past a side, and a rod after it": [B([16, 11, 14]), ["join", P("cone", 2, [5.000001014507741, -4.002428955027876, 6.000323460650009], [3, 1.498180011313121, 4])], ["join", P("cyl", 0, [5, 5, -3], [3, 2.000003182599319])]],
      "a bore a hair out through a side, and a cut after it": [B([15.5, 11, 9.5]), ["cut", P("cyl", 0, [-6.000003284940888, 4.500002398362994, -4.001352579106755], [1, 8])], ["cut", P("box", 2, [-4, -0.5, 7], [2, 7.5, 8])]],
      "a cone cut in half along its axis, give or take a hair": [B([16.5, 13, 10]), ["cut", P("box", 2, [1.5, 2.5, 4.5], [4, 2.5, 5])], ["cut", P("cone", 0, [-2.5, 4.5, -4.999994422593466], [5, 0, 7.5])]],
    };
    for (const [name, log] of Object.entries(cases)) {
      let s: any = null; try { for (const [op, q] of log) { const t = make(q); s = op === "new" ? t : op === "join" ? s.fuse(t) : s.cut(t); } } catch (e: any) { check(name, false, e.message); continue; }
      const w = exact(log, xs, ys).reduce((a, l) => a + total(l), 0) * cell, v = mv(s, 0.01); check(name, s.isValid() && s.hasMaterial() && Math.abs(v - w) < 0.012 * w, `${v.toFixed(1)}, should be about ${w.toFixed(1)}`);
    }
    // the mesh of that half cone: its tip lies a hair inside the face that cuts it, and the mesh went across it (2039.5)
    { let s: any = null; for (const [op, q] of cases["a cone cut in half along its axis, give or take a hair"]) { const t = make(q); s = op === "new" ? t : s.cut(t); } check("and its mesh closes in on the shape", Math.abs(mv(s, 0.002) - 2033.27) < 0.1, `${mv(s, 0.002).toFixed(2)}, should be 2033.27`); }
    // a corner of a box a third of a thousandth out through a cone's side
    const half = polySketch("k", [[0, 0], [11, 0], [5.5, 13], [0, 13]], { origin: [-21, 21, 0], normal: [0, -1, 0], xDir: [1, 0, 0] });
    const t = await build([box("b", 56, 48, 8), half, { id: "s", name: "s", type: "revolve", profile: { sketch: "k", seeds: "all" }, axis: "Y", angle: "180", op: "join", targets: ["b"] }]);
    const q = t.shape("b") as any; check("a half cone over a box's corner, a hair from it", !t.problems.length && Math.abs(mv(q) - 22557.9) < 2, `${t.problems.join("; ")} ${mv(q).toFixed(1)}, should be 22557.9`);
    // a sleeve put back in the upper half of a hole a slot has cut in two: the hole in the slot's ceiling went round backwards, and
    // was added to the ceiling instead of taken off it (29 188.84 where it's 29 453.05)
    { const rod = (r: number, z: number, h: number): any => K.cylinder(r, h, [0, 0, z], [0, 0, 1]); const s = (K.boxBetween([-20, -15, 0], [20, 15, 30]) as any).cut(rod(3, -2, 40)).cut(K.boxBetween([-10, -20, 10], [10, 20, 20])).fuse(rod(3, 20, 10).cut(rod(2.9, 20, 10)));
      const want = 36000 - 6000 - 90 * Math.PI - 10 * Math.PI * 2.9 ** 2; check("a sleeve in half a hole, over a slot", s.isValid() && Math.abs(s.volume() - want) < 1e-5 && Math.abs(s.faces.reduce((a: number, f: any) => a + f.area(), 0) - s.area()) < 1e-6, `${s.volume()}, should be ${want}`); }
    // two pieces with a wall kept between them are no sound part
    const two: any = K.box(10, 10, 10), other: any = at(K.box(10, 10, 10), [10, 0, 0]); check("two blocks joined side by side keep no wall between them", two.fuse(other).isValid() && two.fuse(other).faces.length === 6);
  }
});

console.log("a part from a newer DadCAD");
{
  const { r, problems, volume } = await build([box("b", 20, 20, 10), { id: "z", name: "Something new", type: "notYet" }, cylinder("c", 5, 30, { op: "cut", targets: ["b"], at: [0, 0, -5] })] as any);
  check("a step it doesn't know is said, and the rest is built", problems.length === 1 && /z: .*newer DadCAD/.test(problems[0]) && near(volume("b"), 4000 - Math.PI * 62.5, 1e-9) && r.bodies.length === 1, problems.join("; ") + " " + volume("b"));
}

console.log("no line where there's nothing to see, and a rim that runs out into a countersink");
{
  // arcs that were drawn, pushed up and joined are one round side again, and their rims whole circles
  const PI = Math.PI, slices = (f: (z: number) => number, a: number, b: number, n = 20000) => { let t = 0; const h = (b - a) / n; for (let i = 0; i < n; i++) t += f(a + (i + 0.5) * h); return t * h; };
  const wedge = (a: number, w: number, r = 5, h = 10) => { const p = (t: number) => [r * Math.cos(t), r * Math.sin(t), 0] as any; return K.planarFace(K.wire([K.line([0, 0, 0], p(a)), K.arc(p(a), p(a + w / 2), p(a + w)), K.line(p(a + w), [0, 0, 0])])).extrude([0, 0, h]); };
  for (const cuts of [[0, PI], [0, 2.1, 4.2], [0.3, 1.9, 4.4], [0, 1.5, 3.1, 4.7]]) {
    let s: any = null; cuts.forEach((a, i) => { const w = wedge(a, (cuts[i + 1] ?? cuts[0] + 2 * PI) - a); s = s ? s.fuse(w) : w; }); s = K.unify(s) ?? s;
    check(`a rod put together from ${cuts.length} wedges has one round side`, s.faces.length === 3 && s.edges.length === 3 && near(s.volume(), PI * 250, 1e-9) && s.isValid(), `${s.faces.length} faces, ${s.edges.length} edges, ${s.volume().toFixed(6)}`);
  }
  { const a = K.unify(wedge(0, 1.5).fuse(wedge(1.5, 1.5)))!; check("two wedges side by side: one round side", a.faces.length === 5 && a.edges.length === 9, `${a.faces.length} faces, ${a.edges.length} edges`); }
  // a knob whose countersunk hole breaks through its rim: the rim rounded. A hit of a line on the round went missing, and a good
  // result was refused as too big. (What's left, by 20,000 thin slices)
  const rim = (r: number) => build([{ id: "b", name: "b", type: "primitive", shape: "cylinder", params: { diameter: "26", height: "7" }, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] },
    { id: "h", name: "h", type: "hole", plane: { origin: [0, 0, 7], normal: [0, 0, 1], xDir: [1, 0, 0] }, points: [["4", "8"]], kind: "countersink", fit: "exact", diameter: "3.4", depth: "8", through: true, flat: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, targets: ["b"] },
    { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [11.883, 5.2719, 7] }], radius: String(r) }]);
  /** a level slice at z: the disc as wide as the round leaves it, less the hole there */
  const lens = (R: number, r: number, d: number) => (d >= R + r ? 0 : d <= R - r ? PI * r * r : r * r * Math.acos((d * d + r * r - R * R) / (2 * d * r)) + R * R * Math.acos((d * d + R * R - r * r) / (2 * d * R)) - 0.5 * Math.sqrt((-d + r + R) * (d + r - R) * (d - r + R) * (d + r + R)));
  for (const r of [1.5, 2, 2.5, 3]) {
    const want = slices((z) => { const h = z - (7 - r), R = h <= 0 ? 13 : 13 - r + Math.sqrt(Math.max(0, r * r - h * h)); return PI * R * R - lens(R, Math.max(1.7, 5 - (7 - z)), Math.hypot(4, 8)); }, 0, 7);
    const a = await rim(r); check(`its rim rounded ${r} mm`, !a.problems.length && near(a.volume("b"), want, 1e-5), `${a.volume("b").toFixed(4)} for ${want.toFixed(4)} ${a.problems.join("; ")}`);
  }
}

console.log("a part joined to a copy of itself a hair away");
{
  // (bench/copies.ts found both: a hole filled in, every point of either part too close to the other's skin to say so; and a ball whose
  // seam ended a hair from its pole, weighed 64 mm³ short)
  const cone = make({ k: "box", ax: 2, c: [0, 0, 0], p: [15.5, 14, 13.5] }).cut(make({ k: "cone", ax: 0, c: [2.5, -2.5, 1], p: [1, 4.5, 4] }));
  const ball = make({ k: "box", ax: 2, c: [0, 0, 0], p: [14, 13.5, 7.5] }).fuse(make({ k: "ball", ax: 2, c: [-7.5, -5, 5], p: [6] })).fuse(make({ k: "cyl", ax: 2, c: [5.5, -7, 6], p: [5.5, 6] }));
  for (const [name, p, ways] of [["a cone cut into a block", cone, [[0, 3.3e-7, 0], [0, 1e-6, 0]]], ["a ball on a block", ball, [[4e-6, 5.3e-6, 0], [4.1e-6, 5.4e-6, 0]]]] as [string, any, V3[]][]) for (const by of ways) {
    const V = p.volume(); let said = "", v = 0; try { v = p.fuse(p.clone().translate(by)).volume(); } catch (e: any) { said = e.message; }
    check(`${name}, ${Math.hypot(...by).toExponential(1)} mm away: itself, or refused`, !!said || Math.abs(v - V) < 1e-3, said || `${v.toFixed(4)} for ${V.toFixed(4)}`);
  }
}
