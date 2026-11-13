// Mesh import, v0.22 — part of a tree beats none: a part that's mostly a sketch pushed up, with a piece that isn't
// (a dome, a freeform grip), comes back as its sketches with that piece brought in as a solid and joined on, instead
// of all of it as one imported solid.
import { build, box, check, near, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { Engine } from "../src/kernel/engine";
import { newDoc } from "../src/core/types";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
// a plate with a dome on top
const part = await build([box("b", 60, 40, 10),
  { id: "s", name: "S", type: "primitive", shape: "sphere", params: { diameter: "20" }, plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "join", targets: ["b"] }]);
check("domed plate builds", !part.problems.length, part.problems.join("; "));
const vol = (part as any).eng.state.get("b").shape.volume();
const stl = new Uint8Array(toSTL(part.eng.exportMesh(["b"], "fine")));
const r: any = await meshToSolid(stl, "dome.stl", { units: "mm" });
check("dome: the plate comes back as a sketch pushed up, the dome as a solid piece joined on", r.kind === "solid" && r.report.tree?.sketches === 1 && r.report.tree?.pieces === 1,
  JSON.stringify(r.report?.tree));
const types = (r.tree ?? []).map((f: any) => f.type);
check("dome: …steps: sketch, extrude, the piece, and a Combine that joins it", JSON.stringify(types) === JSON.stringify(["sketch", "extrude", "import", "combine"]), JSON.stringify(types));
// built the way the timeline will: the same part
await withWasmlib(async () => {
  const eng = new Engine("final"); eng.meshes = false;
  const doc = newDoc("t", "mm"); doc.features = r.tree;
  const res = await eng.evaluate(doc);
  check("dome: the steps build without a problem", !res.status.some((s: any) => s.error), JSON.stringify(res.status.filter((s: any) => s.error)));
  const bodies = [...(eng as any).state.values()];
  check("dome: …into one body, the same size as the part", bodies.length === 1 && near(bodies[0].shape.volume(), vol, 0.01), `${bodies.length} bodies, ${bodies[0]?.shape.volume()} vs ${vol}`);
});
