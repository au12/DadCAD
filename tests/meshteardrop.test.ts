// Mesh import, v0.23 — printed-part shapes by name (roadmap C14): a hole printed on its side with a pointed roof comes
// back as a round hole and a Teardrop step (which way up, the roof's slope, pointed or flat-topped), not as a solid.
// (Every step the import offers has been built and checked against the mesh's surface.)
import { build, box, check, near, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
for (const [angle, flat] of [[45, false], [60, true]] as const) {
  const part = await build([box("b", 40, 20, 30),
    { id: "h", name: "Hole", type: "hole", plane: { origin: [0, -10, 15], xDir: [1, 0, 0], normal: [0, -1, 0] }, points: [["-8", "0"], ["8", "0"]], kind: "simple", fit: "exact", diameter: "5", depth: "10", through: true, cbDiameter: "8", cbDepth: "2", csDiameter: "8", csAngle: "90", tapped: false, targets: ["b"] },
    { id: "t", name: "Teardrop", type: "teardrop", faces: [{ body: "b", p: [-8, 0, 12.5] }, { body: "b", p: [8, 0, 12.5] }], up: [0, 0, 1], angle: `${angle}`, flat }]);
  const stl = new Uint8Array(toSTL(part.eng.exportMesh(["b"], "fine")));
  const r: any = await meshToSolid(stl, "teardrop.stl", { units: "mm" });
  const td = r.steps?.find((s: any) => s.type === "teardrop"), hole = r.steps?.find((s: any) => s.type === "hole");
  const what = `${angle}°${flat ? ", flat" : ""}`;
  check(`teardrop (${what}): the holes come back round, as a Hole step`, !!hole && hole.diameter === "5" && hole.through, JSON.stringify(r.steps?.map((s: any) => [s.type, s.name])) + JSON.stringify(r.report?.kinds));
  check(`teardrop (${what}): …and their roofs as one Teardrop step, the right way up and slope`, !!td && td.faces.length === 2 && near(td.up[2], 1, 1e-4) && td.angle === `${angle}` && !!td.flat === flat, JSON.stringify(td));
}
