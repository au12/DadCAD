// Import, v0.26: what the twelve-file corpus and a one-off fuzzing of the importers turned up, each kept fixed.
// Readers: a text STL's bad number drops its own facet, never shifting the corners after it; a whole file on one line;
// a binary STL whose count is wrong read by its size; corners that aren't numbers left out (and said so) in STL, OBJ and
// 3MF; a 3MF that isn't a zip said so; garbled coordinates refused. Repair: a crack that's a T-junction closed by
// splitting edges, not by laying a patch over the face (even on a big mesh). STEP: curves whose ends a tolerant
// modeller left a hair off their vertices; a file in inches that lists the metre first; a damaged file refused with a
// reason. Rebuilding: a round side with a stepped rim is one true face with a seam of its own; a part far from the
// origin still gets its sketches; and an import's solid always reads back from its STEP.
import { check, near, withWasmlib, K } from "./lib";
import { strToU8, zipSync } from "fflate";
import { readTriangles, MeshError } from "../src/mesh2solid/mesh";
import { read3MF } from "../src/io/export";
import { prepare } from "../src/mesh2solid/convert";
import { fixTJunctions } from "../src/mesh2solid/repair";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { stepSolids, StepUnsupported } from "../src/kernel/geom/wasmlib/step";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
type P = [number, number, number];
const cubeV: P[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
const cubeF = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
const cubeTris = cubeF.map((t) => t.map((i) => cubeV[i]));
const ascii = (tris: P[][], sep = "\n") => `solid t${sep}${tris.map((t) => `facet normal 0 0 0${sep}outer loop${sep}${t.map((p) => `vertex ${p.join(" ")}`).join(sep)}${sep}endloop${sep}endfacet`).join(sep)}${sep}endsolid t${sep}`;
const binary = (tris: number[][][], count = tris.length, extra = 0) => {
  const b = new Uint8Array(84 + 50 * tris.length + extra), dv = new DataView(b.buffer);
  dv.setUint32(80, count, true);
  tris.forEach((t, i) => t.forEach((p, j) => p.forEach((x, k) => dv.setFloat32(84 + 50 * i + 12 + 12 * j + 4 * k, x, true))));
  return b;
};
const sameTris = (a: Float64Array, tris: P[][]) => a.length === 9 * tris.length && tris.every((t, i) => t.every((p, j) => p.every((x, k) => a[9 * i + 3 * j + k] === x)));
const refused = (f: () => unknown, re: RegExp) => { try { f(); return false; } catch (e: any) { return re.test(e?.message ?? ""); } };

// ---- readers
{
  // one corner of the fifth facet garbled: that facet goes, and only that one — the corners after it stay in theirs
  const txt = ascii(cubeTris).replace(/vertex 10 0 10\n/, (m, at: number) => m).split("\n");
  let n = 0; const bad = txt.map((l) => (l.startsWith("vertex") && ++n === 13 ? "vertex 10 nan 10" : l)).join("\n");
  const t = readTriangles(strToU8(bad), "x.stl");
  check("text STL: a garbled number drops its own facet, the rest read as they are", sameTris(t, cubeTris.filter((_, i) => i !== 4)) && t.skipped === 1, `${t.length / 9} triangles, skipped ${t.skipped}`);
  check("text STL: a whole file on one line reads every facet", sameTris(readTriangles(strToU8(ascii(cubeTris, " ")), "x.stl"), cubeTris));
  check("text STL: CR line ends, and corners with no facets round them, read too", sameTris(readTriangles(strToU8(ascii(cubeTris, "\r")), "x.stl"), cubeTris) &&
    sameTris(readTriangles(strToU8(cubeTris.flat().map((p) => `vertex ${p.join(" ")}`).join("\n")), "x.stl"), cubeTris));
}
{
  // binary: the count says 0, or more than are there (cut short), or there are bytes after the triangles
  check("binary STL: a count of 0 is read by the file's size", sameTris(readTriangles(binary(cubeTris, 0), "x.stl"), cubeTris));
  check("binary STL: bytes after the triangles don't make it text", sameTris(readTriangles(binary(cubeTris, 12, 17), "x.stl"), cubeTris));
  check("binary STL: cut short, the triangles that are there are read", sameTris(readTriangles(binary(cubeTris, 40), "x.stl"), cubeTris));
  const nanTris = cubeTris.map((t, i) => (i === 3 ? [[NaN, 0, 0], t[1], t[2]] : i === 7 ? [t[0], [0, Infinity, 0], t[2]] : t));
  const t = readTriangles(binary(nanTris), "x.stl");
  check("binary STL: triangles with a corner that isn't a number are left out, and counted", t.length === 9 * 10 && t.every(Number.isFinite) && t.skipped === 2, `${t.length / 9} ${t.skipped}`);
}
{
  const obj = `v 0 0 0\r\nv 10 0 0\r\nv 0 10 0\r\nv nan 0 0\r\nf 1 2 3\r\nf 1 2 4\r\nf 0 1 2\r\nf 1 2 99\r\nf -1 -2 -9\r\nf 1/1/1 2//2 3/3\r\n`;
  const t = readTriangles(strToU8(obj), "x.obj");
  check("OBJ: faces naming a vertex the file hasn't got, or one that isn't a point, are left out", t.length === 18 && t.every(Number.isFinite) && t.skipped === 4, `${t.length / 9} ${t.skipped}`);
}
{
  check("3MF: a file that isn't a zip says so", refused(() => read3MF(strToU8("not a zip at all")), /3MF.*zip/));
  const model = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${cubeV.map((p, i) => `<vertex x="${i === 5 ? "abc" : p[0]}" y="${p[1]}" z="${p[2]}"/>`).join("")}</vertices><triangles>${cubeF.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("")}<triangle v1="0" v2="1" v3="999"/></triangles></mesh></object></resources><build><item objectid="1"/></build></model>`;
  const parts = read3MF(zipSync({ "3D/3dmodel.model": strToU8(model) }));
  const t = readTriangles(parts[0].stl, "x.stl");
  // (vertex 5 is in four of the cube's triangles; the triangle naming vertex 999 isn't one at all)
  check("3MF: triangles on a corner that isn't a number are left out", t.length === 9 * 8 && t.every(Number.isFinite) && t.skipped === 4, `${t.length / 9} ${t.skipped}`);
}
{
  // a damaged 3MF: its model's text has thousands of "<" never closed (a regex scanned to the end of the file for each:
  // 85 s on the desk clamp before fuzzing found it)
  const junk = `<?xml version="1.0"?><model unit="millimeter"><resources><object id="1"><mesh><vertices>` + "<vertex x=1 y=2 ".repeat(60_000);
  const t0 = Date.now();
  check("3MF: a damaged model is refused in a moment, not minutes", refused(() => read3MF(zipSync({ "3D/3dmodel.model": strToU8(junk) })), /3MF/) && Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
}
check("garbled coordinates (corners 10¹² apart) are refused as a damaged file, not worked on for minutes",
  refused(() => prepare(binary([...cubeTris, [[0, 0, 0], [1e12, 0, 0], [0, 1, 0]]]), "x.stl"), /damaged/));

// ---- repair: a T-junction is closed by splitting, not by a patch laid over the face
{
  // the top split at the middle of its front edge; the front face, beside it, not
  const m: P = [5, 0, 10];
  const tris: P[][] = cubeTris.filter((_, i) => i !== 2 && i !== 3);
  tris.push([cubeV[4], m, cubeV[7]], [m, cubeV[5], cubeV[6]], [m, cubeV[6], cubeV[7]]);
  const p = prepare(binary(tris), "x.stl");
  // (the front face's top triangle split in two at the corner, no patch; then the corner itself goes, being in the middle of a straight edge between
  // two flat faces: twelve triangles, a plain cube's)
  check("a T-junction closes with no gap filled, the part its own size", p.gapsFilled === 0 && near(p.meshVolume, 1000, 1e-9) && p.topo.nf === 12, `${p.gapsFilled} gaps, ${p.meshVolume}, ${p.topo.nf} triangles`);
  // (and on a mesh too big to push its triangles in one call — a stack overflow until fuzzing found it)
  const big = new Int32Array(3 * 200_000).map((_, i) => i % 3 === 0 ? 0 : i % 3 === 1 ? 1 : 2);
  let ok = true; try { fixTJunctions({ V: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 0, 0]), F: Int32Array.from([...Array.from(big.subarray(0, 600_000)), 0, 3, 2]) }, 1); } catch { ok = false; }
  check("…and a big mesh's T-junction repair doesn't overflow the stack", ok);
}

// ---- STEP
await withWasmlib(async () => {
  // the import's own STEP (its edges B-splines): a vertex moved a fiftieth of a millimetre off the ends of its edges' curves, as a
  // modeller that stitches to a tolerance leaves them, still reads as the closed solid
  const r: any = await convert(binary(cubeTris), "cube.stl", { units: "mm", features: false });
  const text = new TextDecoder().decode(r.step);
  const vp = /VERTEX_POINT\('[^']*',#(\d+)\)/.exec(text)!;
  const moved = text.replace(new RegExp(`#${vp[1]}=CARTESIAN_POINT\\('([^']*)',\\(([^)]*)\\)\\)`), (_m, n, c) => `#${vp[1]}=CARTESIAN_POINT('${n}',(${c.split(",").map((x: string, k: number) => (+x + (k === 0 ? 0.02 : 0)).toString()).join(",")}))`);
  const s = await K.importStep(strToU8(moved));
  check("STEP: curves a hair short of their vertices (a tolerant modeller's) still make every face, closed", s.faces.length === 6 && near(s.volume(), 1000, 1e-3), `${s.faces.length} faces, ${s.volume()}`);

  // a file in inches whose metre (the inch is 0.0254 of it) comes first
  const box = await (K.exportStep([{ shape: K.box(3, 2, 1), name: "b" }]) as Blob).text();
  const inch = box.replace("DATA;\n", "DATA;\n#9001=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );\n#9002=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.0254),#9001);\n#9004=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);\n#9003=( CONVERSION_BASED_UNIT('INCH',#9002) LENGTH_UNIT() NAMED_UNIT(#9004) );\n")
    .replace("GLOBAL_UNIT_ASSIGNED_CONTEXT((#1,", "GLOBAL_UNIT_ASSIGNED_CONTEXT((#9003,");
  const si = await K.importStep(strToU8(inch));
  check("STEP: a file in inches that lists the metre first comes in in inches (it was read in metres: 39× too big)", near(si.volume(), 6 * 25.4 ** 3, 1e-6), `${si.volume()} vs ${6 * 25.4 ** 3}`);

  // damaged: a loop whose edges aren't a list
  const damaged = box.replace(/EDGE_LOOP\('',\([^)]*\)\)/, "EDGE_LOOP('',5)");
  let msg = "", cls = "";
  try { stepSolids(damaged); } catch (e: any) { msg = e.message; cls = e instanceof StepUnsupported ? "ok" : e.constructor.name; }
  check("STEP: a damaged file is refused saying so, not with a TypeError", cls === "ok" && /damaged/.test(msg), `${cls} ${msg}`);
});

// ---- rebuilding
await withWasmlib(async () => {
  const toStl = (s: any) => {
    const m = s.mesh({ tolerance: 0.005, angularTolerance: 0.1 });
    const n = m.triangles.length / 3, b = new Uint8Array(84 + 50 * n), dv = new DataView(b.buffer);
    dv.setUint32(80, n, true);
    for (let t = 0; t < n; t++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) dv.setFloat32(84 + 50 * t + 12 + 12 * j + 4 * k, m.vertices[3 * m.triangles[3 * t + j] + k], true);
    return b;
  };
  // a disc with a ridge across its top, drawn 57 mm from the origin (as FreeCAD's robot-arm stopper is): its round side
  // goes all the way round with a stepped rim
  const disc = K.cylinder(4.6, 1.2, [57, 0, 5.1]).fuse(K.cylinder(4.6, 1, [57, 0, 6.3]).intersect(K.boxBetween([50, -1.5, 6.3], [64, 1.5, 7.3])));
  const r: any = await convert(toStl(disc), "stopper.stl", { units: "mm" });
  const back = r.kind === "solid" ? await K.importStep(r.step) : null;
  const kinds = back ? back.faces.map((f) => f.geomType) : [];
  check("a round side with a stepped rim is one true face with its own seam (was hundreds of facets)", !!back && back.faces.length === 7 && kinds.filter((k) => k === "CYLINDRE").length === 1, `${r.kind} ${kinds.join(",")}`);
  check("…and the part, drawn far from the origin, comes back as sketches (none before v0.26)", r.kind === "solid" && !!r.report.tree, JSON.stringify(r.report?.tree));
  check("…and its solid reads back as the part", !!back && near(back.volume(), disc.volume(), 2e-3), `${back?.volume()} vs ${disc.volume()}`);
});

// v0.26.2: stray facets hanging off the surface — a quad written twice with its corners in another order (the OrcaSlicer
// quad OBJ has 92) — go before the pieces are read: each such triangle has every edge either open or crowded. A
// triangle with any ordinary edge stays
{
  const { dropFlaps } = await import("../src/mesh2solid/repair");
  const { weld } = await import("../src/mesh2solid/mesh");
  const soup = (tris: P[][]) => Float64Array.from(tris.flat(2));
  // a flap on the cube's top front edge, sticking out at an angle
  const flap: P[] = [[0, 0, 10], [10, 0, 10], [5, -4, 14]];
  const m = weld(soup([...cubeTris, flap]));
  const r = dropFlaps(m);
  check("flaps: a stray triangle hanging off an edge is dropped, the cube kept whole", !!r && r.dropped === 1 && r.mesh.F.length === 36, JSON.stringify(r && { dropped: r.dropped, tris: r.mesh.F.length / 3 }));
  check("flaps: …a closed cube has none", dropFlaps(weld(soup(cubeTris))) === null);
  // read as the app reads it, the cube with its flap is a cube
  const p = await prepare(binary([...cubeTris, flap]), "x.stl");
  check("flaps: …and imports as the cube (1,000 mm³)", near(p.meshVolume, 1000, 1e-6), `${p.meshVolume}`);
}

// v0.26.2: an STL or OBJ in the units the app would read it in, shared by the app, the corpus test and the benchmark:
// inches when it holds less than a 2 mm cube as millimetres, metres when it's under a millimetre across
{
  const { meshAsRead } = await import("../src/io/meshunits");
  const small = binary(cubeTris.map((t) => t.map((p) => p.map((x) => x / 10)) as P[]));   // a 1 mm cube
  const tiny = binary(cubeTris.map((t) => t.map((p) => p.map((x) => x / 200)) as P[]));   // 0.05 across: metres
  const a = meshAsRead(small, "a.stl"), b = meshAsRead(tiny, "b.stl"), c = meshAsRead(binary(cubeTris), "c.stl");
  const span = (bytes: Uint8Array) => { const t = readTriangles(bytes, "x.stl"); let lo = Infinity, hi = -Infinity; for (let i = 0; i < t.length; i += 3) { lo = Math.min(lo, t[i]); hi = Math.max(hi, t[i]); } return hi - lo; };
  check("units: a 1 mm cube reads as inches (25.4 mm), one 0.05 across as metres (50 mm), a 10 mm cube as it is",
    a.choices[a.pick].label === "Inches" && near(span(a.bytes(a.choices[a.pick].scale)), 25.4, 1e-6) && b.choices[b.pick].label === "Metres" && near(span(b.bytes(b.choices[b.pick].scale)), 50, 1e-4) && c.choices[c.pick].scale === 1,
    `${a.choices[a.pick].label} ${b.choices[b.pick].label} ${c.choices[c.pick].label}`);
}

// v0.29: every triangle a few thousandths off its neighbours (each corner moved by itself): hundreds of scraps that touch. It's a mesh, said at
// once; v0.28.0 fused them one by one, for minutes and gigabytes
await withWasmlib(async () => {
  let q = 7; const rnd = () => (q = (q * 16807) % 2147483647) / 2147483647 - 0.5, tris: P[][] = [], n = 9, c = 20;
  for (let f = 0; f < 6; f++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const at = (u: number, v: number): P => { const a = (u / n) * c, b = (v / n) * c, k = f >> 1, w = f & 1 ? c : 0, p = [0, 0, 0]; p[k] = w; p[(k + 1) % 3] = f & 1 ? a : b; p[(k + 2) % 3] = f & 1 ? b : a; return p as unknown as P; };
    tris.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
  }
  const r: any = await convert(binary(tris.map((t) => t.map((p) => p.map((x) => x + 0.0096 * rnd())) as P[])), "noise.stl", { units: "mm" });
  check("a mesh whose triangles don't meet stays a mesh, or closes as one solid", r.kind === "mesh" || (r.kind === "solid" && near(r.report.volume ?? 8000, 8000, 0.01)), `${r.kind} ${r.reason ?? ""}`);
});
