// Bodies rebuilt from meshes before v0.17 were saved in projects in OpenCascade's binary BRep format. DadCAD reads
// those files itself now (src/io/brep.ts), turns them into STEP when the project opens, and reads that: these are
// such bodies, saved by v0.16 (tests/fixtures/legacy, with OpenCascade's own volume and area for each).
import { readFileSync } from "node:fs";
import { check, near, K, build } from "./lib";
import { brepImportsToStep, brepToStep } from "../src/io/brep";

const dir = new URL("./fixtures/legacy/", import.meta.url);
const meta = JSON.parse(readFileSync(new URL("meta.json", dir), "utf8")) as Record<string, { volume: number; area: number; faces: number; solids: number; types: Record<string, number> }>;
// (SMLib integrates volumes to a part in a thousand; OpenCascade's own figures are the reference)
const ACC = 2e-3;

// (a body rebuilt from an organic mesh, of fitted free-form patches whose edges OpenCascade held only to within a
// tenth of a millimetre or so, doesn't close up on SMLib — v0.16 couldn't open it either: it says so, and the mesh
// can be imported again)
const PATCHES = new Set(["loft"]);
for (const [name, m] of Object.entries(meta)) {
  const bytes = new Uint8Array(readFileSync(new URL(`${name}.brep`, dir)));
  let shape, msg = "";
  try { shape = await K.importStep(new TextEncoder().encode(brepToStep(bytes, name))); } catch (e: any) { msg = String(e?.message ?? e); }
  if (PATCHES.has(name) && K.name === "wasmlib") {
    check(`old BRep body "${name}" (free-form patches): fails, saying so`, !!shape || /didn't close/.test(msg), msg);
    continue;
  }
  check(`old BRep body "${name}": read, as the same solid`, !!shape && shape.solids().length === m.solids && near(shape.volume(), m.volume, ACC) && near(shape.area(), m.area, ACC),
    shape ? `${shape.solids().length} solids, volume ${shape.volume()} vs ${m.volume}, area ${shape.area()} vs ${m.area}` : msg);
  if (shape) {
    const types: Record<string, number> = {};
    for (const f of shape.faces) types[f.geomType] = (types[f.geomType] ?? 0) + 1;
    // (WASMLib finds the planes, cylinders, cones and balls again; a torus comes back as the same surface turned about
    // its axis, a free-form face as a free-form face)
    const analytic = ["PLANE", "CYLINDRE", "CONE", "SPHERE"];
    const turned = (t: Record<string, number>) => (t.TORUS ?? 0) + (t.REVOLUTION_SURFACE ?? 0);
    const same = analytic.every((t) => (types[t] ?? 0) === (m.types[t] ?? 0)) && turned(types) === turned(m.types);
    check(`old BRep body "${name}": its faces keep their kinds`, shape.faces.length === m.faces && same, `${JSON.stringify(types)} vs ${JSON.stringify(m.types)}`);
  }
}

// a project with such a body: converted as it opens, and built from the STEP
{
  const name = "pocket-slot";
  const data = Buffer.from(readFileSync(new URL(`${name}.brep`, dir))).toString("base64");
  const features: any[] = [{ id: "imp", name: "Import", type: "import", format: "brep", fileName: `${name}.stl`, data }];
  const n = brepImportsToStep(features);
  check("an old project's BRep body is converted to STEP as it opens", n === 1 && features[0].format === "step" && Buffer.from(features[0].data, "base64").toString("utf8").startsWith("ISO-10303-21;"), `${n} ${features[0].format}`);
  const t = await build(features);
  check("…and builds as the same solid", !t.problems.length && near(t.volume("imp"), meta[name].volume, ACC), `${t.problems.join("; ")} ${t.volume("imp")}`);
  // (a body read straight from the old format, as a step that wasn't converted would be)
  if (K.name === "wasmlib") {
    const s = await K.readBrep(new Uint8Array(readFileSync(new URL(`${name}.brep`, dir))));
    check("the WASMLib backend reads an old BRep body without OpenCascade", near(s.volume(), meta[name].volume, ACC), String(s.volume()));
  }
}
// a file that isn't one is refused, saying so
{
  let msg = "";
  try { brepToStep(new TextEncoder().encode("not a brep file at all")); } catch (e: any) { msg = String(e?.message ?? e); }
  check("an unreadable BRep file is refused with a message", /BRep/.test(msg), msg);
}
