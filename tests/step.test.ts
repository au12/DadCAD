// SMLib's volumes are integrated to a part in a thousand (VOL_ACC in the backend): a ball's comes out 0.08 % high
const ACC = 1e-3;
// STEP files read by the app's kernel. WASMLib reads them itself (src/kernel/geom/wasmlib/step.ts): each face's surface
// and edges as NURBS, made into faces and stitched into the solid. Files it can't read go through OpenCascade first.
import { check, near, K, occt } from "./lib";
import type { Shape } from "../src/kernel/geom";

const XY = { origin: [0, 0, 0] as [number, number, number], xDir: [1, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
const stepOf = async (k: typeof K, s: Shape) => new Uint8Array(await k.exportStep([{ shape: s, name: "part" }]).arrayBuffer());
const kinds = (s: Shape) => { const m: Record<string, number> = {}; for (const f of s.faces) m[f.geomType] = (m[f.geomType] ?? 0) + 1; return JSON.stringify(Object.entries(m).sort()); };

if (K.name === "wasmlib") {
  // ---------------------------------------------------------------- written by OpenCascade
  const parts: [string, () => Shape][] = [
    ["a plate with a round hole", () => occt.box(20, 10, 5).cut(occt.cylinder(2, 20, [0, 0, -5]))],
    ["a box with every edge rounded", () => { const b = occt.box(20, 10, 5); return b.fillet(b.edges, 1.5); }],
    ["a box with a hollow inside", () => occt.box(20, 20, 20).cut(occt.box(10, 10, 10).translate([0, 0, 5]))],
    ["a ball", () => occt.sphere(5)],
    ["an egg (ellipsoid)", () => occt.ellipsoid(4, 3, 6)],
    ["a turned part (cones and a torus)", () => occt.rect(4, 6).revolve(XY, [0, 1, 0], { origin: [6, 0, 0] })],
    ["a twisted bar (B-spline sides)", () => occt.rect(4, 4).extrude(XY, 10, { twist: 90 })],
  ];
  for (const [what, make] of parts) {
    try {
      const s = make();
      const got = await K.importStep(await stepOf(occt, s));
      check(`STEP from OpenCascade: ${what} comes in whole`, got.solids().length === s.solids().length && got.isValid() && near(got.volume(), s.volume(), ACC),
        `${got.solids().length} solids, valid ${got.isValid()}, volume ${got.volume()} vs ${s.volume()}`);
      check(`STEP from OpenCascade: ${what} keeps its faces`, got.faces.length === s.faces.length, `${got.faces.length} faces vs ${s.faces.length}: ${kinds(got)} vs ${kinds(s)}`);
    } catch (e: any) { check(`STEP from OpenCascade: ${what}`, false, e.message); }
  }
  // planes, cylinders and spheres are found again (holes are cylinders: threads and hole tools need that)
  {
    const s = await K.importStep(await stepOf(occt, occt.box(20, 10, 5).cut(occt.cylinder(2, 20, [0, 0, -5]))));
    check("STEP: a hole's wall comes back a cylinder", s.faces.some((f) => f.geomType === "CYLINDRE") && s.faces.filter((f) => f.geomType === "PLANE").length === 6, kinds(s));
  }

  // ---------------------------------------------------------------- written by WASMLib, read back
  {
    const plate = K.box(30, 20, 4).cut(K.cylinder(3, 10, [5, 0, -2]));
    const back = await K.importStep(await stepOf(K, plate));
    check("STEP round trip on WASMLib: the same solid", back.isValid() && near(back.volume(), plate.volume(), ACC) && back.faces.length === plate.faces.length, `${back.volume()} vs ${plate.volume()}, ${back.faces.length} faces`);
  }

  {
    // a hollow: written as a solid with a void, and read back as one
    const hollow = K.box(20, 20, 20).cut(K.box(10, 10, 10).translate([0, 0, 5]));
    const text = new TextDecoder().decode(await stepOf(K, hollow));
    const back = await K.importStep(new TextEncoder().encode(text));
    check("STEP from WASMLib: a hollow is written as a solid with a void", /BREP_WITH_VOIDS/.test(text) && (text.match(/MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS/g) ?? []).length === 1, `${(text.match(/MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS/g) ?? []).join(", ")}`);
    check("STEP round trip on WASMLib: the hollow comes back hollow", back.isValid() && near(back.volume(), 7000, ACC) && back.faces.length === 12, `${back.volume()}, ${back.faces.length} faces`);
    // and OpenCascade reads WASMLib's files the same (a plate with a hole was two solids before)
    const plate = K.box(30, 20, 4).cut(K.cylinder(3, 10, [5, 0, -2]));
    for (const [what, s] of [["a plate with a hole", plate], ["a hollow", hollow]] as const) {
      const o = await occt.importStep(await stepOf(K, s));
      check(`STEP from WASMLib, read by OpenCascade: ${what} is one solid of the same volume`, o.solids().length === 1 && near(o.volume(), s.volume(), ACC), `${o.solids().length} solids, ${o.volume()} vs ${s.volume()}`);
    }
  }

  // ---------------------------------------------------------------- several parts in one file
  {
    const a = occt.box(10, 10, 10), b = occt.cylinder(3, 10, [30, 0, 0]);
    const bytes = new Uint8Array(await occt.exportStep([{ shape: a, name: "block" }, { shape: b, name: "peg" }]).arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const got = await K.importStep(bytes);
    const bb = got.exactBbox();
    check("STEP: two parts in one file come in where they were", got.solids().length === 2 && near(got.volume(), a.volume() + b.volume(), ACC) && near(bb[1][0], 33, 1e-6) && near(bb[0][0], -5, 1e-6),
      `${got.solids().length} solids, ${got.volume()}, ${JSON.stringify(bb)}${/NEXT_ASSEMBLY_USAGE_OCCURRENCE/.test(text) ? " (an assembly)" : ""}`);
  }

  // ---------------------------------------------------------------- units
  {
    const text = new TextDecoder().decode(await stepOf(occt, occt.box(10, 10, 10)));
    const metres = text.replace(/SI_UNIT\s*\(\s*\.MILLI\.\s*,\s*\.METRE\.\s*\)/, "SI_UNIT($,.METRE.)");
    check("STEP: a file in metres is scaled to millimetres", metres !== text && near((await K.importStep(new TextEncoder().encode(metres))).volume(), 1e12, 1e-6));
  }

  // ---------------------------------------------------------------- what the reader doesn't know: OpenCascade reads it
  {
    const text = new TextDecoder().decode(await stepOf(occt, occt.cylinder(3, 8)));
    // a made-up surface type the reader refuses (OpenCascade doesn't know it either: the import fails, saying why)
    const odd = text.replace("CYLINDRICAL_SURFACE", "WOBBLY_SURFACE");
    let msg = "";
    try { await K.importStep(new TextEncoder().encode(odd)); } catch (e: any) { msg = String(e?.message ?? e); }
    check("STEP: a file nothing can read fails, saying so", /couldn't be read whole.*WOBBLY_SURFACE/.test(msg), msg);
  }
}
