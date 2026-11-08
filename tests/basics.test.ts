import { build, check, near, polySketch, box, cylinder } from "./lib";
import { toSTL, to3MF, read3MF } from "../src/io/export";
import { evaluate } from "../src/core/expr";

// expressions
check("expressions: arithmetic and units", near(evaluate("2*(3+4)"), 14) && near(evaluate("1 in", { units: "mm" }), 25.4));
check("expressions: variables", near(evaluate("w/2 + 1", { params: { w: 10 } }), 6));

// sketch → extrude
const rect = polySketch("s1", [[-20, -12], [20, -12], [20, 12], [-20, 12]]);
const ext = { id: "e1", name: "Extrude", type: "extrude", profile: { sketch: "s1", seeds: [[0, 0]] }, mode: "one", distance: "10", distance2: "0", taper: "0", op: "new", targets: [] };
{
  const t = await build([rect, ext]);
  check("extrude a rectangle", !t.problems.length && near(t.volume("e1"), 40 * 24 * 10), t.problems.join("; ") + ` vol ${t.volume("e1")}`);
}
// fillet the top edges, chamfer the bottom ones
{
  const top = [[0, -12, 10], [20, 0, 10], [0, 12, 10], [-20, 0, 10]].map((p) => ({ body: "e1", p }));
  const bottom = [[0, -12, 0], [20, 0, 0], [0, 12, 0], [-20, 0, 0]].map((p) => ({ body: "e1", p }));
  const t = await build([rect, ext,
    { id: "f1", name: "Fillet", type: "fillet", edges: top, radius: "2" },
    { id: "c1", name: "Chamfer", type: "chamfer", edges: bottom, distance: "1" }]);
  const v = t.volume("e1");
  check("fillet top edges + chamfer bottom edges", !t.problems.length && v < 9600 && v > 9400, t.problems.join("; ") + ` vol ${v.toFixed(1)}`);
}
// fillet an edge next to an earlier fillet (the order rescue)
{
  const t = await build([box("b", 40, 30, 20),
    { id: "f1", name: "Fillet top", type: "fillet", edges: [[0, -15, 20], [20, 0, 20], [0, 15, 20], [-20, 0, 20]].map((p) => ({ body: "b", p })), radius: "3" },
    { id: "f2", name: "Fillet side", type: "fillet", edges: [{ body: "b", p: [20, 15, 8] }], radius: "4" }]);
  check("fillet beside an earlier fillet", !t.problems.length, t.problems.join("; "));
}
// hole, shell, boolean cut
{
  const t = await build([box("b", 40, 40, 20),
    { id: "h1", name: "Hole", type: "hole", plane: { origin: [0, 0, 20], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["10", "0"]], kind: "simple", diameter: "5", depth: "10", through: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, targets: [] },
    cylinder("c", 10, 30, { op: "cut", targets: ["b"], at: [-10, 0, -5] })]);
  const v = t.volume("b");
  const want = 40 * 40 * 20 - Math.PI * 2.5 ** 2 * 20 - Math.PI * 5 ** 2 * 20;
  check("through hole and a cylinder cut", !t.problems.length && near(v, want, 2e-3), t.problems.join("; ") + ` vol ${v.toFixed(1)} want ${want.toFixed(1)}`);
}
{
  const t = await build([box("b", 40, 40, 20), { id: "sh", name: "Shell", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, 20], n: [0, 0, 1] }], thickness: "2" }]);
  const want = 40 * 40 * 20 - 36 * 36 * 18;
  check("shell, top face open", !t.problems.length && near(t.volume("b"), want, 2e-3), t.problems.join("; ") + ` vol ${t.volume("b").toFixed(1)}`);
}
// pattern and mirror
{
  const t = await build([box("b", 10, 10, 10),
    { id: "p", name: "Pattern", type: "pattern", bodies: ["b"], kind: "linear", dir: "X", count: "3", spacing: "20", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: false },
    { id: "m", name: "Mirror", type: "mirror", bodies: ["b"], plane: "XZ", offset: "20", join: false }]);
  const ids = t.r.bodies.map((b) => b.id).sort();
  check("pattern 3 copies + mirror", !t.problems.length && ids.length === 4, JSON.stringify(ids) + t.problems.join("; "));
}
// exports
{
  const t = await build([rect, ext]);
  const meshes = t.eng.exportMesh(["e1"], "normal");
  const stl = toSTL(meshes);
  check("STL export", stl.byteLength === 84 + 50 * (meshes[0].triangles.length / 3) && meshes[0].triangles.length >= 36);
  const tmf = to3MF(meshes, ["Part"], ["#7aa2c9"]);
  const back = read3MF(tmf);
  check("3MF export reads back", back.length === 1 && back[0].stl.byteLength > 84);
  const step = t.eng.exportSTEP([{ id: "e1", name: "Part" }]);
  check("STEP export", step.size > 1000);
}
// the closed-solid check (export preflight)
{
  const t = await build([box("b", 10, 10, 10), box("c", 10, 10, 10, { at: [5, 0, 0] })]);
  const r = t.eng.solidCheck(["b", "c"]);
  check("solid check: boxes are closed and valid", r.length === 2 && r.every((x) => !x.open && !x.invalid), JSON.stringify(r));
  check("overlap check: two boxes overlap by half", (() => { const i = t.eng.interference(["b", "c"]); return i.length === 1 && near(i[0].volume, 500, 1e-2); })());
}
// scale step
{
  const t = await build([box("b", 10, 20, 2), { id: "sc", name: "Scale", type: "scale", bodies: ["b"], factor: "25.4", about: "base" }]);
  const s = t.shape("b")!, bx = s.exactBbox(), bb = { width: bx[1][0] - bx[0][0], bounds: bx };
  check("scale ×25.4 about the base", !t.problems.length && near(bb.width, 254) && near(bb.bounds[0][2], 0) && near((bb.bounds[0][0] + bb.bounds[1][0]) / 2, 0), t.problems.join("; ") + JSON.stringify(bb.bounds));
}
// variable-radius fillet and two-distance chamfer
{
  const t = await build([box("b", 40, 20, 10),
    { id: "f", name: "Fillet", type: "fillet", edges: [{ body: "b", p: [0, -10, 10] }], radius: "1", variable: true, radius2: "4", from: [-20, -10, 10] },
    { id: "c", name: "Chamfer", type: "chamfer", edges: [{ body: "b", p: [0, 10, 10] }], distance: "1", unequal: true, distance2: "4", face: { body: "b", p: [0, 0, 10], n: [0, 0, 1] } }]);
  const s = t.shape("b")!;
  // the fillet starts small at x = -20 and grows to 4 at x = +20: the top face is narrower at the +x end
  const top = s.faces.find((f: any) => f.geomType === "PLANE" && Math.abs(f.center[2] - 10) < 1e-6)!;
  const tb = { bounds: top.exactBbox() };
  check("variable fillet and two-distance chamfer build", !t.problems.length, t.problems.join("; "));
  check("two-distance chamfer: 1 mm along the top, 4 mm down the side", near(tb.bounds[1][1], 9) , JSON.stringify(tb.bounds));
  const vol = t.volume("b"), full = 40 * 20 * 10;
  const chamferCut = 0.5 * 1 * 4 * 40, filletCut = (1 - Math.PI / 4) * 40 * (1 + 4 + 16) / 3;
  check("variable fillet removes the expected material", near(vol, full - chamferCut - filletCut, 5e-3), `${vol} vs ${full - chamferCut - filletCut}`);
}
// one edge of a smooth chain picked: the whole chain is rounded (as in every CAD program) — the top edge of a block
// with rounded corners goes all the way round
{
  const corners = { id: "v", name: "v", type: "fillet", edges: [[-30, -20, 7], [30, -20, 7], [30, 20, 7], [-30, 20, 7]].map((p) => ({ body: "b", p })), radius: "5" };
  // the r 2 round along the whole top outline: the straight sides, and the quarter circles at the corners
  const outline = 2 * (50 + 30) + 2 * Math.PI * 5, ring = (r: number) => (1 - Math.PI / 4) * r * r;
  const t = await build([box("b", 60, 40, 15), corners, { id: "t", name: "t", type: "fillet", edges: [{ body: "b", p: [0, -20, 15] }], radius: "2" }]);
  const s = t.shape("b")!;
  check("fillet one edge of a smooth chain: the whole top outline is rounded", !t.problems.length && s.faces.length === 18, `${t.problems.join("; ")} ${s.faces.length} faces`);
  const corner = 60 * 40 * 15 - 4 * ring(5) * 15;
  check("…and takes the material all the way round", t.volume("b") < corner - ring(2) * (outline - 20), `${t.volume("b")} vs below ${corner - ring(2) * (outline - 20)}`);
  const c = await build([box("b", 60, 40, 15), corners, { id: "t", name: "t", type: "chamfer", edges: [{ body: "b", p: [0, -20, 15] }], distance: "1" }]);
  check("chamfer one edge of a smooth chain: the whole top outline", !c.problems.length && c.shape("b")!.faces.length === 18, `${c.problems.join("; ")} ${c.shape("b")!.faces.length} faces`);
}
