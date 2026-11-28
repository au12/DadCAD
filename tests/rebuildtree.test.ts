// Mesh import's sketches (rebuild.ts), v0.26.2: a face is a cap or a wall along a direction when its lean moves it less
// than the tolerance across its own size — a fitted plane on a mesh scaled from inches, or written in float32 far from
// the origin, leans a hundred-thousandth, and a millionth was the limit. And a plate's openings are one sketch and one
// cut (a dishwasher-rack plate's 48 slots were 48 sketches and 48 cuts).
import { check, near, withWasmlib, K } from "./lib";
import { rebuildTree } from "../src/mesh2solid/rebuild";
import { Engine } from "../src/kernel/engine";
import { newDoc } from "../src/core/types";
import type { Shape } from "../src/kernel/geom";

/** the tree built: its body's volume */
async function treeVolume(features: any[]): Promise<number> {
  const eng = new Engine("preview"); eng.meshes = false;
  const doc = newDoc("t", "mm"); doc.features = features;
  const r = await eng.evaluate(doc);
  if (r.status.some((s) => s.error || s.warning)) return NaN;
  return ((eng as any).state.get("b")?.shape as Shape | undefined)?.volume() ?? NaN;
}

await withWasmlib(async () => {
  // a 30 × 20 × 5 block (boxes stand centred on the origin) with one end wall leaning 1e-4 rad (0.006°: 0.0005 mm over
  // its 5 mm height), the rest square
  // (leaning both ways, and a hole through it, so pushing it up is the only way to make it)
  const leaning = (rad: number) => K.box(30, 20, 5).cut(K.box(20, 40, 40).translate([0, 0, -20]).rotate((rad * 180) / Math.PI, [0, 0, 0], [0, 1, 0]).rotate((rad * 180) / Math.PI, [0, 0, 0], [0, 0, 1]).translate([23, 0, 0])).cut(K.cylinder(2, 20).translate([0, 0, -5]));
  const slight = leaning(1e-4);
  check("tree: (the leaning block is 28 long and has its leaning wall)", slight.faces.length === 7 && Math.abs(slight.volume() - (28 * 20 * 5 - Math.PI * 4 * 5)) < 0.2, `${slight.faces.length} ${slight.volume()}`);
  check("tree: a block with one wall leaning a hundred-thousandth gets its sketch at a 0.002 mm tolerance", !!rebuildTree(slight, "mm", "b", 0.002));
  check("tree: …and none without a tolerance (as before v0.26.2)", !rebuildTree(slight, "mm", "b", 0));
  // …but a wall leaning half a degree is drafted, not square: no sketch pushed straight
  check("tree: a wall leaning half a degree is no wall (0.17 mm across it)", !rebuildTree(leaning((0.5 * Math.PI) / 180), "mm", "b", 0.002));

  // a 60 × 40 × 3 plate with six square openings through it: one base sketch, one sketch of the six, one cut — and the
  // plate it makes
  let plate = K.box(60, 40, 3);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) plate = plate.cut(K.box(8, 8, 5).translate([-18 + 18 * i, -8 + 16 * j, -1]));
  const t = rebuildTree(plate, "mm", "b", 0.002);
  const cuts = (t?.features ?? []).filter((f: any) => f.type === "extrude" && f.op === "cut");
  const v = t ? await treeVolume(t.features) : NaN;
  check("tree: a plate's six openings are one sketch and one cut, and make the plate", !!t && t.sketches === 2 && cuts.length === 1 && near(plate.volume(), 60 * 40 * 3 - 6 * 64 * 3, 1e-6) && near(v, plate.volume(), 1e-4),
    JSON.stringify(t && { sketches: t.sketches, cuts: cuts.length, v, want: plate.volume() }));
  // pockets of two depths: a cut for each depth
  let two = K.box(60, 40, 6);
  two = two.cut(K.box(8, 8, 5).translate([-18, -8, 3])).cut(K.box(8, 8, 5).translate([0, -8, 3])).cut(K.box(8, 8, 5).translate([18, 8, 4]));
  const t2 = rebuildTree(two, "mm", "b", 0.002);
  const c2 = (t2?.features ?? []).filter((f: any) => f.type === "extrude" && f.op === "cut");
  const v2 = t2 ? await treeVolume(t2.features) : NaN;
  check("tree: …pockets 3 deep and 2 deep: a cut for each depth, and the part they make", !!t2 && c2.length === 2 && near(two.volume(), 60 * 40 * 6 - 2 * 64 * 3 - 64 * 2, 1e-6) && near(v2, two.volume(), 1e-4),
    JSON.stringify(t2 && { sketches: t2.sketches, cuts: c2.map((c: any) => c.distance), v2, want: two.volume() }));
});
