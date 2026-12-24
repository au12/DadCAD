// What Measure says about a part (src/kernel/about.ts, src/core/measure.ts): what was tapped in words anyone knows, its sizes,
// and how thick the part is there — held to parts whose sizes are as drawn.
import { box, build, check, cylinder, near, XY } from "./lib";
import { meshBody, nearestEdge, nearestFace } from "../src/kernel/engine";
import { aboutEdge, aboutFace } from "../src/kernel/about";
import { between, sayOne, sayTwo, sizeText, volumeText, type About, type Said } from "../src/core/measure";

type P = [number, number, number];
const prim = (id: string, shape: string, params: Record<string, string>, at = [0, 0, 0]) => ({ id, name: id, type: "primitive", shape, params, plane: XY, offset: at.map(String), rotate: "0", centered: false, op: "new", targets: [] });
const cut = (dia: number, h: number, at: number[], id = "c") => cylinder(id, dia, h, { op: "cut", targets: ["b"], at });
const say = (s: Said) => `${s.what}: ${s.big}${s.rows.map(([k, v]) => `, ${k} ${v}`).join("")}`;
const on = async (steps: any[]) => {
  const t: any = await build(steps), s = t.shape("b"), m = meshBody("b", { shape: s } as any, "normal", true);
  return { t, s, face: (p: P): About => aboutFace(s, m, nearestFace(s, p)!, p), edge: (p: P): About => { const e = nearestEdge(s, p)!; return aboutEdge(e, e.length); } };
};
const is = (name: string, got: string, want: string) => check(name, got === want, `“${got}”, not “${want}”`);

{
  const b = await on([box("b", 40, 30, 5), cut(5.2, 9, [0, 0, -2]), cut(8, 4, [12, 0, 2], "d")]);
  is("a flat face: its two sides, and how thick the part is there", say(sayOne(b.face([-15, 10, 5]), "mm")), "Flat face: 40 × 30 mm, Thick here 5 mm");
  is("…a side of it", say(sayOne(b.face([-15, 15, 2]), "mm")), "Flat face: 40 × 5 mm, Thick here 30 mm");
  is("a hole: how wide, how long, and that it goes right through", say(sayOne(b.face([2.6, 0, 2]), "mm")), "Hole, right through: Ø5.2 mm, Length 5 mm, Wall here 5.4 mm");
  is("one that stops: how deep", say(sayOne(b.face([12, 4, 3]), "mm")), "Hole: Ø8 mm, Depth 3 mm, Wall here 11 mm");
  is("a straight edge", say(sayOne(b.edge([0, 15, 5]), "mm")), "Straight edge: 40 mm");
  is("a hole's rim", say(sayOne(b.edge([2.6, 0, 5]), "mm")), "Round edge: Ø5.2 mm");
  is("the same in inches", say(sayOne(b.face([-15, 10, 5]), "in")), "Flat face: 1.575 × 1.181 in, Thick here 0.197 in");
}
{
  const c = await on([cylinder("b", 20, 12), cut(16, 20, [0, 0, -2])]);
  is("a tube from outside: how wide, and how thick its wall is", say(sayOne(c.face([10, 0, 6]), "mm")), "Round post: Ø20 mm, Length 12 mm, Thick here 2 mm");
  is("…from inside the same wall", say(sayOne(c.face([8, 0, 6]), "mm")), "Hole, right through: Ø16 mm, Length 12 mm, Wall here 2 mm");
  const r = await on([box("b", 20, 20, 10), { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [10, 10, 5] }], faces: [], bodies: [], pickMode: "edges", radius: "3" }]);
  is("a rounded corner", sayOne(r.face([7 + 3 * Math.SQRT1_2, 7 + 3 * Math.SQRT1_2, 5]), "mm").what + " " + sayOne(r.face([7 + 3 * Math.SQRT1_2, 7 + 3 * Math.SQRT1_2, 5]), "mm").big, "Rounded corner R3 mm");
  is("…its edge", say(sayOne(r.edge([7 + 3 * Math.SQRT1_2, 7 + 3 * Math.SQRT1_2, 10]), "mm")), "Curved edge: R3 mm, Length 4.71 mm");
  const ball = await on([prim("b", "sphere", { diameter: "30" })]);
  is("a ball is as thick as it's wide: said once", say(sayOne(ball.face([15, 0, 15]), "mm")), "Ball: Ø30 mm");
  const cone = await on([prim("b", "cone", { diameter: "20", top: "10", height: "10" })]);
  const k = sayOne(cone.face([7.5, 0, 5]), "mm");
  check("a cone: both ends, and the angle right across it (2 × atan 0.5 = 53.1°)", k.what === "Cone" && k.big === "Ø20 mm" && k.rows.some(([a, v]) => a === "Narrow end" && v === "Ø10 mm") && k.rows.some(([a, v]) => a === "Angle across" && v === "53.1°"), say(k));
}
{
  // a wall that leans: thick straight in from the face, not across the part
  const w = await on([box("b", 30, 2.4, 20)]);
  is("a wall 2.4 mm thick", say(sayOne(w.face([5, 1.2, 10]), "mm")), "Flat face: 30 × 20 mm, Thick here 2.4 mm");
  check("…measured from the point that was tapped", near(w.face([5, 1.2, 10]).wall!.from[1], 1.2, 1e-6) && near(w.face([5, 1.2, 10]).wall!.to[1], -1.2, 1e-6));
}
{
  const cyl = (at: P, axis: P, r: number) => ({ f: { type: "CYLINDRE", normal: null, origin: at, radius: r, axis } }), flat = (n: P) => ({ f: { type: "PLANE", normal: n, origin: null, radius: null, axis: null } });
  const hole: About = { what: "hole", dia: 5, deep: 5 }, face: About = { what: "flat", w: 10, h: 10 };
  is("two holes: center to center comes first", say(sayTwo(hole, hole, { distance: 15 }, between(cyl([0, 0, 0], [0, 0, 1], 2.5), cyl([20, 0, 3], [0, 0, 1], 2.5)), "mm")), "Center to center of the two holes: 20 mm, Shortest way across 15 mm, Along X, Y, Z 20, 0, 0 mm");
  is("two faces: how far apart, and that they're parallel", say(sayTwo(face, face, { distance: 12, pa: [0, 0, 0], pb: [0, 0, 12] }, between(flat([0, 0, 1]), flat([0, 0, -1])), "mm")), "Between the two flat faces, the shortest way: 12 mm, Angle Parallel, Along X, Y, Z 0, 0, 12 mm");
  is("…or square to each other, and touching", say(sayTwo(face, face, { distance: 0 }, between(flat([0, 0, 1]), flat([1, 0, 0])), "mm")), "The two flat faces touch: 0 mm, Angle 90°, square");
  is("…or at an angle", sayTwo(face, face, { distance: 1 }, between(flat([0, 0, 1]), flat([Math.SQRT1_2, 0, Math.SQRT1_2])), "mm").rows[0].join(" "), "Angle 45°");
  is("a hole and a face", sayTwo(hole, face, { distance: 3 }, {}, "mm").what, "Between the hole and the flat face, the shortest way");
}
is("a part's size across, front to back and tall", sizeText([0, 0, 0], [40, 30, 5.25], "mm"), "40 × 30 × 5.25 mm");
is("a volume in cm³, or cubic inches", `${volumeText(6000, "mm")}, ${volumeText(16387.064, "in")}`, "6 cm³, 1 in³");
