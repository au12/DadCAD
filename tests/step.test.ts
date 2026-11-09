// SMLib's volumes are integrated to a part in a thousand (VOL_ACC in the backend): a ball's comes out 0.08 % high
const ACC = 1e-3;
// STEP files read by the app's kernel. WASMLib reads them itself (src/kernel/geom/wasmlib/step.ts): each face's surface
// and edges as NURBS, made into faces and stitched into the solid; assemblies with each part where it's placed.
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

  // ---------------------------------------------------------------- what the reader doesn't know: refused, by name
  {
    const text = new TextDecoder().decode(await stepOf(occt, occt.cylinder(3, 8)));
    const odd = text.replace("CYLINDRICAL_SURFACE", "WOBBLY_SURFACE");
    let msg = "";
    try { await K.importStep(new TextEncoder().encode(odd)); } catch (e: any) { msg = String(e?.message ?? e); }
    check("STEP: a file the reader can't take fails, saying why", /WOBBLY_SURFACE isn't supported/.test(msg), msg);
  }

  // ---------------------------------------------------------------- a round face all the way round its axis
  {
    // (its seam is where the face meets itself: the surface's own seam has to be put there, or the face is a sliver)
    const got = await K.importStep(await stepOf(occt, occt.cylinder(3, 8)));
    const want = 2 * Math.PI * 3 * 8 + 2 * Math.PI * 9;
    check("STEP: a whole cylinder comes in whole (its area)", near(got.area(), want, ACC) && near(got.volume(), Math.PI * 9 * 8, ACC), `${got.area()} vs ${want}`);
  }

  // ---------------------------------------------------------------- editing STEP text, for the cases below
  const textOf = async (s: Shape) => new TextDecoder().decode(await stepOf(K, s));
  const read = (t: string) => K.importStep(new TextEncoder().encode(t));
  const addEnts = (t: string, ents: string) => t.replace(/ENDSEC;\s*END-ISO/, `${ents}\nENDSEC;\nEND-ISO`);
  const entity = (t: string, id: number) => new RegExp(`#${id}=([A-Z_0-9]+)\\((.*)\\);`).exec(t);
  const nums = (t: string, id: number) => entity(t, id)![2].match(/-?[0-9.]+(E[-+]?[0-9]+)?/gi)!.map(Number);
  const refs = (args: string) => [...args.matchAll(/#(\d+)/g)].map((m) => +m[1]);
  const box = K.box(10, 10, 10), boxText = await textOf(box);
  const absr = +/#(\d+)=ADVANCED_BREP_SHAPE_REPRESENTATION/.exec(boxText)![1];
  const ctx = refs(entity(boxText, absr)![2]).pop()!;
  const origin = refs(entity(boxText, absr)![2])[0];

  // ---------------------------------------------------------------- assemblies: each part where it's placed
  {
    // the box placed twice by mapped items: moved along x, and turned (its z along -y) and moved along y
    const t = addEnts(boxText, [
      "#9001=CARTESIAN_POINT('',(0.,0.,0.));", "#9002=DIRECTION('',(0.,0.,1.));", "#9003=DIRECTION('',(1.,0.,0.));",
      "#9004=AXIS2_PLACEMENT_3D('',#9001,#9002,#9003);", `#9005=REPRESENTATION_MAP(#9004,#${absr});`,
      "#9006=CARTESIAN_POINT('',(50.,0.,0.));", "#9007=AXIS2_PLACEMENT_3D('',#9006,#9002,#9003);", "#9008=MAPPED_ITEM('',#9005,#9007);",
      "#9009=CARTESIAN_POINT('',(0.,40.,0.));", "#9010=DIRECTION('',(0.,-1.,0.));", "#9011=AXIS2_PLACEMENT_3D('',#9009,#9010,#9003);",
      "#9012=MAPPED_ITEM('',#9005,#9011);", `#9013=SHAPE_REPRESENTATION('',(#9004,#9008,#9012),#${ctx});`].join("\n"));
    const got = await read(t), bb = got.exactBbox();
    check("STEP: a part placed twice in an assembly comes in twice, where each is placed",
      got.solids().length === 2 && near(got.volume(), 2000, ACC) && near(bb[0][0], -5, 1e-6) && near(bb[1][0], 55, 1e-6) && near(bb[1][1], 40, 1e-6) && near(bb[0][2], -5, 1e-6) && near(bb[1][2], 10, 1e-6),
      `${got.solids().length} solids, ${got.volume()}, ${JSON.stringify(bb)}`);
  }
  {
    // placed by a relationship with a transformation (the placements given parent first: they're told apart by which
    // representation holds each)
    const t = addEnts(boxText, [
      "#9002=DIRECTION('',(0.,0.,1.));", "#9003=DIRECTION('',(1.,0.,0.));",
      "#9022=CARTESIAN_POINT('',(0.,0.,25.));", "#9021=AXIS2_PLACEMENT_3D('',#9022,#9002,#9003);",
      `#9020=SHAPE_REPRESENTATION('',(#9021),#${ctx});`, `#9023=ITEM_DEFINED_TRANSFORMATION('','',#9021,#${origin});`,
      `#9024=(REPRESENTATION_RELATIONSHIP('','',#${absr},#9020)REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#9023)SHAPE_REPRESENTATION_RELATIONSHIP());`].join("\n"));
    const got = await read(t), bb = got.exactBbox();
    check("STEP: a part placed by a transformation comes in where it's placed", got.solids().length === 1 && near(got.volume(), 1000, ACC) && near(bb[0][2], 25, 1e-6) && near(bb[1][2], 35, 1e-6), `${got.solids().length} solids, ${JSON.stringify(bb)}`);
  }

  // ---------------------------------------------------------------- offset surfaces
  {
    // every face of the box as a plane 1.5 mm behind it, offset 1.5 mm forward
    let t = boxText, k = 9100;
    for (const m of [...boxText.matchAll(/#(\d+)=PLANE\('',#(\d+)\);/g)]) {
      const ax = refs(entity(boxText, +m[2])![2]), o = nums(boxText, ax[0]), n = nums(boxText, ax[1]);
      const back = o.map((v, i) => v - 1.5 * n[i]);
      t = t.replace(m[0], `#${m[1]}=OFFSET_SURFACE('',#${k + 2},1.5,.F.);`);
      t = addEnts(t, `#${k}=CARTESIAN_POINT('',(${back.map((v) => v.toFixed(6)).join(",")}));\n#${k + 1}=AXIS2_PLACEMENT_3D('',#${k},#${ax[1]},#${ax[2]});\n#${k + 2}=PLANE('',#${k + 1});`);
      k += 3;
    }
    const got = await read(t);
    check("STEP: faces on offset planes", t.includes("OFFSET_SURFACE") && near(got.volume(), 1000, ACC), String(got.volume()));
    // a hole whose wall is a cylinder 0.5 mm smaller, offset out to its size
    const plate = occt.box(20, 10, 5).cut(occt.cylinder(2, 20, [0, 0, -5]));
    const pt = new TextDecoder().decode(await stepOf(occt, plate));
    const cyl = /#(\d+)\s*=\s*CYLINDRICAL_SURFACE\('[^']*',#(\d+),([0-9.E+-]+)\);/.exec(pt)!;
    const t2 = addEnts(pt.replace(cyl[0], `#${cyl[1]}=OFFSET_SURFACE('',#9200,0.5,.F.);`), `#9200=CYLINDRICAL_SURFACE('',#${cyl[2]},${(+cyl[3] - 0.5).toFixed(6)});`);
    const got2 = await read(t2);
    check("STEP: a hole on an offset cylinder", near(got2.volume(), plate.volume(), ACC), `${got2.volume()} vs ${plate.volume()}`);
  }

  // ---------------------------------------------------------------- files that don't quite close
  {
    // one face 0.4 thousandths of a millimetre off where its neighbours meet it (a file from a program that works to
    // a looser tolerance): stitched further apart
    const m = /#(\d+)=PLANE\('',#(\d+)\);/.exec(boxText)!;
    const ax = refs(entity(boxText, +m[2])![2]), o = nums(boxText, ax[0]), n = nums(boxText, ax[1]);
    const moved = o.map((v, i) => v + 4e-4 * n[i]);
    const t = boxText.replace(new RegExp(`#${ax[0]}=CARTESIAN_POINT\\('',\\([^)]*\\)\\);`), `#${ax[0]}=CARTESIAN_POINT('',(${moved.map((v) => v.toFixed(7)).join(",")}));`);
    const got = await read(t);
    check("STEP: a face a little off its neighbours still closes into a solid", t !== boxText && got.solids().length === 1 && near(got.volume(), 1000, 1e-3), `${got.solids().length} solids, ${got.volume()}`);
  }
  {
    // a blind hole's floor missing from the file: filled with a flat face
    const part = K.box(20, 20, 10).cut(K.cylinder(1, 5, [0, 0, 6]));
    const pt = await textOf(part);
    const floor = [...pt.matchAll(/#(\d+)=ADVANCED_FACE\('',\((#[0-9,#]+)\),#(\d+),\.[TF]\.\);/g)].find((f) => {
      const srf = entity(pt, +f[3]);
      if (srf?.[1] !== "PLANE") return false;
      const o = nums(pt, refs(entity(pt, refs(srf[2])[0])![2])[0]);
      return Math.abs(o[2] - 6) < 1e-6;
    });
    const shell = /#(\d+)=CLOSED_SHELL\('',\(([^)]*)\)\);/.exec(pt)!;
    const t = floor ? pt.replace(shell[0], `#${shell[1]}=CLOSED_SHELL('',(${shell[2].split(",").filter((x) => x !== "#" + floor[1]).join(",")}));`) : pt;
    let got: Shape | null = null, msg = "";
    try { got = await read(t); } catch (e: any) { msg = String(e?.message ?? e); }
    check("STEP: a small hole where a face is missing is filled", !!floor && t !== pt && !!got && got.solids().length === 1 && near(got.volume(), part.volume(), ACC), `${floor ? "" : "no floor found; "}${msg}${got ? got.volume() + " vs " + part.volume() : ""}`);
  }
}
