// Mesh import on real downloads (tests/fixtures/mesh): a USB-C insert and a desk clamp come back as the sketches,
// extrusions, fillets and holes that made them; a SolidWorks storage unit (23k triangles) as a solid with its rounds,
// bevels and recesses as steps. Each import, built again from its steps, has the mesh's volume.
import { readFileSync } from "node:fs";
import { check, near, withWasmlib } from "./lib";
import { read3MF } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { prepare } from "../src/mesh2solid/convert";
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
  const base = r.tree ? r.tree.map(fresh) : [{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64") }];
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
  check("real file: …and its rounds as fillet steps", edges(r, "fillet") >= 40, JSON.stringify(r.steps?.map((s: any) => [s.type, s.radius, s.edges?.length])));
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
