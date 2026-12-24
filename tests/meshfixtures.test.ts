// Mesh import on real downloads (tests/fixtures/mesh): a USB-C insert and a desk clamp come back as the sketches,
// extrusions, fillets and holes that made them; a SolidWorks storage unit (23k triangles) as a solid with its rounds,
// bevels and recesses as steps. Each import, built again from its steps, has the mesh's volume.
import { readFileSync } from "node:fs";
import { check, near, withWasmlib } from "./lib";
import { read3MF } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { prepare, prepareJoined } from "../src/mesh2solid/convert";
import { holePositions } from "../src/core/holepattern";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
const file = (name: string) => {
  const bytes = new Uint8Array(readFileSync(new URL(`./fixtures/mesh/${name}`, import.meta.url)));
  return /\.3mf$/i.test(name) ? read3MF(bytes)[0].stl : bytes;
};
/** the import as the app puts it in the timeline, built with DadCAD's own engine */
async function rebuilt(r: any) {
  const { build } = await import("./lib");
  // read from its STEP, as the app reads it (not the solid the import built, which can differ: a ball's seam)
  (await import("../src/kernel/engine")).forgetImports();
  const ids = new Map<string, string>([...(r.tree ?? []), ...r.steps].filter((s: any) => s.id !== "__mesh_import__").map((s: any, i: number) => [s.id, "x" + i]));
  const fix = (o: any): any => Array.isArray(o) ? o.map(fix) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : o === "__mesh_import__" ? "imp" : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  const fresh = (s: any) => ({ ...fix(s), id: s.id === "__mesh_import__" ? "imp" : ids.get(s.id) });
  const base = r.tree ? r.tree.map(fresh) : [{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), ...(r.stepTol ? { tol: r.stepTol } : {}) }];
  return build([...base, ...r.steps.map(fresh)]);
}
const edges = (r: any, type: string, size?: number) => (r.steps ?? []).filter((s: any) => s.type === type && (size == null || near(+(s.radius ?? s.distance), size, 0.02))).reduce((n: number, s: any) => n + s.edges.length, 0);

// a USB-C insert (812 triangles): its plate and bosses as sketches pushed out in layers, the rounded plug end a
// fillet step, the two screw holes holes
{
  const bytes = file("usb-c-connector.stl"), vol = prepare(bytes, "x.stl").meshVolume;
  const r: any = await meshToSolid(bytes, "usb-c-connector.stl", { units: "mm" });
  check("real file: USB-C insert comes back as sketches and extrusions", r.kind === "solid" && r.report.tree?.sketches >= 2 && r.report.kept === 0, `${r.kind} ${JSON.stringify(r.report?.tree)} kept ${r.report?.kept}`);
  check("real file: …its plug end's rounds as one fillet step, its screw holes as holes", edges(r, "fillet", 2) === 4 && r.report.steps.holes === 2, JSON.stringify(r.steps?.map((s: any) => [s.type, s.edges?.length ?? s.points?.length])));
  const t = await rebuilt(r);
  check("real file: …and built from those steps it's the same part", !t.problems.length && near(t.volume("imp"), vol, 2e-3), `${t.problems.join("; ")} ${t.volume("imp")} vs ${vol}`);
}

// a desk clamp from a 3MF (26k triangles, a big threaded hole): a sketch tree, every 4 mm round as a fillet step and
// the thread as a tapped hole
{
  const bytes = file("desk-clamp.3mf"), vol = prepare(bytes, "x.stl").meshVolume;
  const r: any = await meshToSolid(bytes, "desk-clamp.stl", { units: "mm" });
  check("real file: desk clamp comes back as sketches and extrusions", r.kind === "solid" && r.report.tree?.sketches >= 1 && r.report.kept === 0, `${r.kind} ${JSON.stringify(r.report?.tree)} kept ${r.report?.kept}`);
  check("real file: …its rounds as fillet steps and its threaded hole as a tapped hole", edges(r, "fillet", 4) === 10 && (r.steps ?? []).some((s: any) => s.type === "hole" && s.tapped), JSON.stringify(r.steps?.map((s: any) => [s.type, s.radius, s.edges?.length, s.tapped])));
  const t = await rebuilt(r);
  check("real file: …and built from those steps it's the same part", !t.problems.length && near(t.volume("imp"), vol, 2e-3), `${t.problems.join("; ")} ${t.volume("imp")} vs ${vol}`);
}

// Adam's printed brackets (v0.23): an L-bracket with a gusset, its eight screw holes counterbored and every edge rounded
// — the base two sketches pushed out, the rounds as fillet steps, the holes as two counterbored Hole steps, each a
// 2 × 2 grid (before v0.23: 8.8 s, one fillet, no sketches)
const holeCount = (r: any) => (r.steps ?? []).filter((s: any) => s.type === "hole").reduce((n: number, s: any) => n + holePositions(s, Number).length, 0);
{
  const bytes = file("bracket3.stl"), vol = prepare(bytes, "x.stl").meshVolume;
  const r: any = await meshToSolid(bytes, "bracket3.stl", { units: "mm" });
  check("real file: bracket comes back as sketches and extrusions", r.kind === "solid" && r.report.tree?.sketches >= 2 && r.report.kept === 0, `${r.kind} ${JSON.stringify(r.report?.tree)} kept ${r.report?.kept}`);
  const holes = (r.steps ?? []).filter((s: any) => s.type === "hole");
  check("real file: …its eight counterbored holes as two Hole steps, each a 2 × 2 grid", holes.length === 2 && holes.every((h: any) => h.kind === "counterbore" && h.pattern === "grid" && holePositions(h, Number).length === 4), JSON.stringify(holes.map((h: any) => [h.name, h.kind, h.pattern, h.points.length])));
  // (its four upright corners, one edge between the plates, and the thirteen edges round its rib, all of one size: each once. Until v0.28 35 edges in six
  // steps, the same few over and over, one of the rib's rounds 1.05 mm for 1.1)
  check("real file: …and its rounds as fillet steps", JSON.stringify(r.steps.filter((s: any) => s.type === "fillet").map((s: any) => [s.radius, s.edges.length])) === '[["6.15",4],["3",1],["1.1",13]]', JSON.stringify(r.steps?.map((s: any) => [s.type, s.radius, s.edges?.length])));
  const t = await rebuilt(r);
  check("real file: …and built from those steps it's the same part", !t.problems.length && near(t.volume("imp"), vol, 2e-3), `${t.problems.join("; ")} ${t.volume("imp")} vs ${vol}`);
}
// the same bracket with chamfered holes, and one whose rounds run into each other at every corner: whatever comes back
// is checked against the mesh, and built again it's the same part (Bracket2's solid didn't open before v0.23)
for (const name of ["bracket1.5.stl", "bracket2.stl"]) {
  const bytes = file(name), vol = prepare(bytes, "x.stl").meshVolume;
  const r: any = await meshToSolid(bytes, name, { units: "mm" });
  check(`real file: ${name} comes back as a solid with its holes as steps`, r.kind === "solid" && holeCount(r) >= 6, `${r.kind} ${holeCount(r)} holes`);
  const t = await rebuilt(r);
  check(`real file: …${name} built from those steps is the same part`, !t.problems.length && near(t.volume("imp"), vol, 2e-3), `${t.problems.join("; ")} ${t.volume("imp")} vs ${vol}`);
}

// a SolidWorks storage unit (23k triangles, rounds everywhere, corners where three rounds meet): its rounded walls
// and floors come off as fillet steps — the ones down the inside corners, and the 0.75 mm rounds along the top that
// run on round them, back on after them — the balls where they meet made by the fillets again
{
  const bytes = file("storage-base-unit.stl"), vol = prepare(bytes, "x.stl").meshVolume;
  const t0 = Date.now();
  const r: any = await meshToSolid(bytes, "storage-base-unit.stl", { units: "mm" });
  const s = Date.now() - t0;
  check("real file: storage unit comes back as a solid of a few hundred faces", r.kind === "solid" && r.report.faces <= 300, `${r.kind} ${r.report?.faces} faces in ${s} ms (was 442 before v0.17.7)`);
  const two = edges(r, "fillet", 2), small = edges(r, "fillet", 0.75);
  const order = (r.steps ?? []).map((x: any) => x.type === "fillet" ? +x.radius : null).filter((x: any) => x != null);
  check("real file: …with its inside-corner and top-edge rounds as fillet steps", two >= 6 && small >= 4, `2 mm: ${two} edges, 0.75 mm: ${small} edges (was 0 and 4)`);
  const all = (r.steps ?? []).filter((x: any) => x.type === "fillet" || x.type === "chamfer").map((x: any) => `${x.type} ${+(x.radius ?? x.distance)}×${x.edges.length}`);
  check("real file: …and the round bumps' and recesses' edges too, every one built from the file", edges(r, "fillet") >= 22 && edges(r, "chamfer") >= 4, JSON.stringify(all) + " (before v0.17.8 the bumps' fillet failed: their balls' seams turned on reading)");
  const csk = r.steps?.find((s: any) => s.type === "hole");
  check("real file: …its four screw holes countersunk holes (82°, Ø7.5), their chamfered back edges a chamfer after them", !!csk && csk.kind === "countersink" && holePositions(csk, Number).length === 4 && !!csk.pattern && Math.abs(+csk.csAngle - 82) <= 1 && Math.abs(+csk.csDiameter - 7.5) < 0.05,
    JSON.stringify(r.steps?.map((s: any) => [s.type, s.name, s.kind, s.csAngle, s.csDiameter])) + " (before v0.18.0: a 1.85 – 2.13 mm chamfer stood in for each countersink)");
  check("real file: …and nowhere off the mesh (its wall-top junctions were up to 0.7 mm off before v0.18.0)", r.report.view && r.report.view.off.length <= 2, `${r.report.view?.off.length} spots off`);
  check("real file: …the rounds along the top after the corner fillets they run round", order.indexOf(0.75) > order.indexOf(2), JSON.stringify(order));
  const t = await rebuilt(r);
  check("real file: …and built from those steps it's the same part", !t.problems.length && near(t.volume("imp"), vol, 2e-3), `${t.problems.join("; ")} ${t.volume("imp")} vs ${vol}`);
}

// a MoonSwatch pusher cap (Adam's, v0.24): a 5 mm part written as two shapes stacked, never joined — a tapered cup and
// the hollow stem standing in it — with a crack of no width left under the cup's floor (its pocket's wall runs on below
// the floor and back up), every round cut into 32 sides and the cup's foot a hair out of round. Joined into one, it
// comes back as one profile sketch spun round, its faces a true cone, cylinders and flats; the plain solid nine faces.
// (v0.23.2: an empty solid of no faces, its import unreadable)
{
  const bytes = file("moonswatch-pusher.stl"), vol = (await prepareJoined(bytes, "x.stl")).meshVolume;
  const r: any = await meshToSolid(bytes, "moonswatch-pusher.stl", { units: "mm" });
  // (26.314 mm³ as it's cut; 26.482 with what its rounds' 32 flat sides cut off made up for)
  check("real file: pusher's two stacked shapes are joined into one first", r.report.warnings.some((w: string) => /joined into one/.test(w)) && near(vol, 26.482, 1e-3), `${r.report.warnings.join(" | ")} ${vol}`);
  check("real file: …Auto keeps to the tolerance its 32-sided rounds were cut to, not the 0.001 mm its size would ask", near(r.report.autoTol, 0.01, 1e-6) && r.report.tol === r.report.autoTol, `${r.report.tol} / ${r.report.autoTol}`);
  check("real file: …and it comes back as one profile sketch spun round, fully defined", r.kind === "solid" && r.report.tree?.kind === "revolve" && r.report.tree?.defined === 1, `${r.kind} ${JSON.stringify(r.report?.tree)}`);
  const sk = (r.tree ?? []).find((s: any) => s.type === "sketch");
  const at = (x: number, y: number) => !!sk?.points.some((p: any) => Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6);
  check("real file: …Ø5 at the top, Ø4.5 at the foot, 2.9 tall — the taper drawn by its ends (not its slant rounded: 2.889 tall)", at(0, 2.25) && at(2.9, 2.5), JSON.stringify(sk?.points.map((p: any) => [+p.x.toFixed(4), +p.y.toFixed(4)])));
  check("real file: …nowhere off the mesh (the crack's corners aren't the part's surface)", r.report.view && r.report.view.off.length === 0, `${r.report.view?.off.length} spots off`);
  const t = await rebuilt(r);
  // (its rounds are true circles: a little more than the mesh's 32 flat sides hold, and its sizes round numbers)
  check("real file: …and built from those steps it's the part, within the couple of percent its true rounds add", !t.problems.length && near(t.volume("imp"), vol, 0.03) && t.volume("imp") > vol, `${t.problems.join("; ")} ${t.volume("imp")} vs ${vol}`);
  const plain: any = await meshToSolid(bytes, "moonswatch-pusher.stl", { units: "mm", features: false });
  const k = plain.report?.kinds ?? {};
  check("real file: pusher's plain solid is nine true faces — a cone, three cylinders, five flats — no facets", plain.kind === "solid" && plain.report.faces === 9 && k.cone === 1 && k.cylinder === 3 && k.plane === 5 && !plain.report.view?.off.length,
    `${plain.kind} ${plain.report?.faces} faces ${JSON.stringify(k)} ${plain.report?.view?.off.length} off`);
  const tp = await rebuilt({ ...plain, tree: undefined });
  check("real file: …and it reads back as the same part", !tp.problems.length && near(tp.volume("imp"), vol, 0.03), `${tp.problems.join("; ")} ${tp.volume("imp")} vs ${vol}`);
}
