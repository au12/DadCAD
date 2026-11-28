// Mesh import, v0.18: a through hole countersunk on one side and chamfered on the other comes back as a countersunk
// Hole step and a chamfer on its far edge (not a two-distance "chamfer" standing in for the countersink); the result
// carries the review's picture (each triangle's part, and where the part misses the mesh); a tolerance asked for is
// the one used.
import { build, check, near, box, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));

const hole = {
  id: "h", name: "Hole", type: "hole", plane: { origin: [0, 0, 10], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "countersink", fit: "exact",
  diameter: "4", depth: "10", through: true, flat: false, cbDiameter: "7", cbDepth: "3", csDiameter: "8", csAngle: "90", tapped: false,
  thread: { standard: "ISO", label: "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false }, targets: ["b"],
};
const t = await build([box("b", 30, 30, 10), hole,
  { id: "c", name: "Chamfer", type: "chamfer", edges: [{ body: "b", p: [2, 0, 0] }], faces: [], bodies: [], pickMode: "edges", distance: "0.5" }]);
check("original: countersunk through hole, chamfered underneath, builds", !t.problems.length, t.problems.join("; "));
const stl = new Uint8Array(toSTL(t.eng.exportMesh(["b"], "fine")));
const r = await meshToSolid(stl, "plate.stl", { units: "mm" });
const steps = r.kind === "solid" ? (r.steps as any[]) : [];
const h = steps.find((s) => s.type === "hole");
const hi = steps.indexOf(h), ci = steps.findIndex((s) => s.type === "chamfer");
check("mesh import: the countersunk hole comes back as a countersunk Hole step", !!h && h.kind === "countersink" && near(+h.diameter, 4, 0.02) && near(+h.csDiameter, 8, 0.03) && Math.abs(+h.csAngle - 90) <= 1 && h.through,
  JSON.stringify(steps.map((s) => [s.type, s.name, s.kind, s.diameter, s.csDiameter, s.csAngle])));
check("mesh import: …its chamfered far edge a chamfer after it, not a chamfer in place of the countersink", ci > hi && hi >= 0 && near(+steps[ci].distance, 0.5, 0.05) && !steps.some((s) => s.type === "chamfer" && +s.distance > 1),
  JSON.stringify(steps.map((s) => [s.type, s.name, s.distance, s.distance2])));
if (r.kind === "solid") {
  const ids = new Map(r.steps.map((s: any, i: number) => [s.id, "x" + i]));
  const fix = (o: any): any => Array.isArray(o) ? o.map(fix) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : o === "__mesh_import__" ? "imp" : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  const t2 = await build([{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), ...(r.stepTol ? { tol: r.stepTol } : {}) }, ...r.steps.map((s: any) => ({ ...fix(s), id: ids.get(s.id) }))]);
  check("mesh import: …and built from those steps it's the same plate", !t2.problems.length && near(t2.volume("imp"), t.volume("b"), 2e-3), `${t2.problems.join("; ")} ${t2.volume("imp")} vs ${t.volume("b")}`);
}
// the review's picture
const v = r.report.view;
check("mesh import: the result says what each triangle came back as", !!v && v.role.length === v.F.length / 3 && v.role.length === r.report.triangles && v.V.length > 0);
check("mesh import: …the hole and chamfer as steps, the rest as faces, nothing off the mesh", !!v && v.role.some((x) => x === 1) && v.role.some((x) => x === 0) && !v.role.some((x) => x === 2) && v.off.length === 0,
  v ? `steps ${v.role.filter((x) => x === 1).length} faces ${v.role.filter((x) => x === 0).length} facets ${v.role.filter((x) => x === 2).length} off ${v.off.length}` : "no view");
check("mesh import: it reports the tolerance it picked", near(r.report.tol, r.report.autoTol, 1e-12) && r.report.tol > 0);
// a tolerance asked for is the one it works to
const r2 = await meshToSolid(stl, "plate.stl", { units: "mm", tolerance: 0.03 });
check("mesh import: …and works to one asked for", r2.report.tol === 0.03 && r2.kind === "solid", `${r2.report.tol} ${r2.kind}`);
// a plain solid: no steps
const r3 = await meshToSolid(stl, "plate.stl", { units: "mm", features: false });
check("mesh import: a plain solid when asked, no steps", r3.kind === "solid" && r3.steps.length === 0, r3.kind);
