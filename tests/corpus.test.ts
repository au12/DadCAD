// The import test corpus (tests/corpus/manifest.json): real downloads (twelve in v0.26, twelve more in v0.26.2, fifty
// in v0.27) — SolidWorks, Onshape, Fusion 360,
// FreeCAD, OpenSCAD and Tinkercad parts, two 3MF among them — each brought in as the app does, built again from its
// steps as the app reads them (from the import's STEP), and held to what it gave when the corpus came in (v0.26).
// Also the corpus's STEP twins (the same parts as their CAD wrote them) and its parser cases. The files aren't kept in
// the repo: `node scripts/corpus.mjs` fetches them (pinned, SHA-256 checked); a file that isn't there is skipped.
import { existsSync, readFileSync } from "node:fs";
import { check, near, withWasmlib, K } from "./lib";
import { read3MF } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { prepareJoined } from "../src/mesh2solid/convert";
import { readTriangles } from "../src/mesh2solid/mesh";
import { meshAsRead } from "../src/io/meshunits";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
const { files } = JSON.parse(readFileSync(new URL("./corpus/manifest.json", import.meta.url), "utf8")) as { files: { id: string; file: string; role: string }[] };
const pathOf = (id: string) => { const f = files.find((x) => x.id === id)!; return new URL(`./corpus/files/${f.id}_${f.file}`, import.meta.url); };
const have = (id: string) => existsSync(pathOf(id));
const bytesOf = (id: string) => {
  const b = new Uint8Array(readFileSync(pathOf(id)));
  if (/\.3mf$/i.test(pathOf(id).pathname)) return read3MF(b)[0].stl;
  // (an STL or OBJ in the units the app reads it in: the sensor module is in metres, the pod bracket in inches)
  const a = meshAsRead(b, pathOf(id).pathname);
  return a.bytes(a.choices[a.pick].scale);
};
const missing = files.filter((f) => !have(f.id)).map((f) => f.id);
if (missing.length) console.log(`  (corpus: ${missing.length} of ${files.length} files not fetched — node scripts/corpus.mjs — skipped: ${missing.join(" ")})`);

/** the import as the app puts it in the timeline, read from its STEP as the app reads it, and built */
async function rebuilt(r: any) {
  const { build } = await import("./lib");
  (await import("../src/kernel/engine")).forgetImports();
  const ids = new Map<string, string>([...(r.tree ?? []), ...r.steps].filter((s: any) => s.id !== "__mesh_import__").map((s: any, i: number) => [s.id, "x" + i]));
  const fix = (o: any): any => Array.isArray(o) ? o.map(fix) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : o === "__mesh_import__" ? "imp" : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  const fresh = (s: any) => ({ ...fix(s), id: s.id === "__mesh_import__" ? "imp" : ids.get(s.id) });
  const base = r.tree ? r.tree.map(fresh) : [{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), ...(r.stepTol ? { tol: r.stepTol } : {}) }];
  return build([...base, ...r.steps.map(fresh)]);
}

// what each comes back as (before v0.26 in brackets): `faces` at most, a sketch `tree`, at least `steps` things made
// by steps (rounded or bevelled edges, holes, pockets, threads), and
// built again it's the mesh's volume to `vol` (a tapped hole's thread takes away what the mesh's plain hole doesn't)
const expect: Record<string, { faces?: number; tree?: boolean; sketches?: number; steps?: number; vol?: number; mesh?: boolean; was: string }> = {
  "DC-001": { faces: 18, tree: true, was: "the same" },
  "DC-005": { faces: 18, was: "the same (its walls have a 1.1° draft: no sketch yet)" },
  "DC-009": { faces: 14, tree: true, was: "the same" },
  "DC-011": { faces: 7, tree: true, was: "472 faces — its stepped round side came back as facets — and no sketches" },
  "DC-017": { faces: 60, steps: 12, was: "185 faces, no steps, and a solid that didn't read back: 1 of 185 faces couldn't be made" },
  "DC-023": { faces: 100, tree: true, steps: 10, was: "386 faces, its top a second copy laid over itself, 11 s" },
  "DC-034": { faces: 34, tree: true, steps: 2, was: "the same" },
  "DC-038": { faces: 70, steps: 2, was: "the same" },
  "DC-055": { faces: 300, was: "a solid that didn't read back: 22 of 255 faces couldn't be made" },
  "DC-057": { mesh: true, was: "a solid of 1,690 faces that didn't read back" },
  "DC-064": { faces: 100, was: "the same" },
  "DC-065": { faces: 40, steps: 3, vol: 0.012, was: "the same" },
  // the second twelve (v0.26.2; what they were before it in `was`). The Autodesk FDM test part (DC-046) isn't here: it
  // takes three minutes to come back as the mesh (node bench/meshimport.mjs has it)
  "DC-021": { faces: 60, tree: true, steps: 10, was: "the same" },
  "DC-024": { faces: 45, steps: 4, was: "a mesh: its bodies share walls, which the join didn't follow, and the solid was a fifth of the part" },
  "DC-032": { mesh: true, was: "a mesh (a strip of floor merged into a round it isn't on; now a shell left open where the fins meet)" },
  "DC-053": { faces: 48, steps: 2, was: "the same" },
  "DC-058": { faces: 200, tree: true, sketches: 2, was: "49 sketches and 48 cuts, one for each slot" },
  "DC-060": { mesh: true, was: "the same" },
  "DC-062": { faces: 190, steps: 15, was: "the same" },
  "DC-066": { faces: 170, was: "200 faces" },
  "DC-068": { faces: 100, steps: 5, was: "the same" },
  "DC-069": { faces: 13, steps: 10, vol: 0.002, was: "the same" },
  "DC-097": { mesh: true, was: "the same, its 98 stray facets left in" },
  // thirty-one of the fifty of v0.27 (printer, robot and keyboard parts; what they were before it in `was`): the ones
  // that come back in under about twelve seconds. node bench/meshimport.mjs has the rest
  "DC-110": { faces: 790, was: "674 faces, no sketches, 9 edges and holes as steps" },
  "DC-111": { faces: 18, steps: 2, was: "the same" },
  "DC-114": { faces: 16, tree: true, steps: 20, was: "68 faces, no sketches, 0 edges and holes as steps" },
  "DC-116": { faces: 125, was: "the same" },
  "DC-117": { faces: 255, was: "the same" },
  "DC-118": { faces: 245, steps: 3, was: "a mesh" },
  "DC-120": { faces: 50, steps: 2, was: "42 faces, no sketches, 3 edges and holes as steps" },
  "DC-121": { faces: 40, steps: 6, was: "the same" },
  "DC-123": { faces: 335, was: "the same" },
  "DC-124": { faces: 65, steps: 4, was: "the same" },
  "DC-125": { faces: 350, steps: 1, was: "the same" },
  "DC-129": { faces: 35, steps: 10, was: "41 faces, no sketches, 8 edges and holes as steps" },
  "DC-130": { faces: 215, was: "the same" },
  "DC-131": { faces: 205, steps: 14, was: "the same" },
  "DC-133": { faces: 555, steps: 6, was: "the same" },
  "DC-134": { faces: 20, tree: true, steps: 4, was: "the same" },
  // (the jam nut: its M42x3 thread was dropped with its hole, and the nut came in with a plain hole, 17% too heavy)
  "DC-135": { faces: 11, tree: true, steps: 10, vol: 0.006, was: "39 faces, sketches, no steps, and its thread gone" },
  "DC-136": { faces: 14, tree: true, steps: 1, was: "the same" },
  // (740 and 1,120 triangles: the true round faces hold 0.5% and 1.2% less than their coarse facets)
  "DC-137": { faces: 15, vol: 0.006, was: "the same" },
  "DC-138": { faces: 22, tree: true, was: "the same" },
  "DC-143": { faces: 205, was: "the same" },
  "DC-144": { faces: 110, steps: 7, was: "the same" },
  "DC-145": { mesh: true, was: "the same" },
  "DC-149": { faces: 440, was: "the same" },
  "DC-151": { faces: 35, tree: true, steps: 15, was: "the same" },
  "DC-152": { faces: 80, steps: 1, was: "71 faces, no sketches, 0 edges and holes as steps" },
  "DC-153": { mesh: true, was: "the same" },
  "DC-154": { faces: 85, steps: 3, was: "the same" },
  "DC-155": { faces: 70, tree: true, steps: 13, was: "the same" },
  "DC-156": { faces: 35, tree: true, was: "the same" },
  "DC-157": { faces: 6, tree: true, vol: 0.015, was: "the same" },
};
for (const [id, e] of Object.entries(expect)) {
  if (!have(id)) continue;
  const bytes = bytesOf(id), name = files.find((f) => f.id === id)!.file;
  const vol = (await prepareJoined(bytes, "x.stl")).meshVolume;
  const t0 = Date.now();
  const r: any = await meshToSolid(bytes, name.replace(/\.(3mf|obj)$/i, ".stl"), { units: "mm" });
  const ms = Date.now() - t0;
  // (what came back as steps, counted by what they make: each rounded or bevelled edge, each hole, pocket and thread)
  const st = r.report?.steps ?? {}, nSteps = (st.fillets ?? 0) + (st.chamfers ?? 0) + (st.holes ?? 0) + (st.threads ?? 0) + (st.pockets ?? 0);
  const what = `${r.kind} ${r.report?.faces} faces, tree ${JSON.stringify(r.report?.tree ?? null)}, steps ${JSON.stringify(st)}, ${ms} ms (before: ${e.was})`;
  if (e.mesh) {
    // (a solid that wouldn't close is no answer: a mesh, or a solid that reads back)
    if (r.kind === "solid") { const t = await rebuilt(r); check(`corpus ${id}: ${name} — a solid that reads back, or the mesh`, !t.problems.length && near(t.volume("imp"), vol, 0.02), `${what} ${t.problems.join("; ")}`); }
    else check(`corpus ${id}: ${name} — a solid that reads back, or the mesh`, r.kind === "mesh", what);
    continue;
  }
  check(`corpus ${id}: ${name} comes back a solid${e.faces ? ` of at most ${e.faces} faces` : ""}${e.tree ? ", as sketches" : ""}${e.steps ? `, with ${e.steps}+ edges and holes as steps` : ""}`,
    r.kind === "solid" && (!e.faces || r.report.faces <= e.faces) && (!e.tree || !!r.report.tree) && (!e.sketches || (r.report.tree?.sketches ?? Infinity) <= e.sketches) && nSteps >= (e.steps ?? 0), what);
  if (r.kind !== "solid") continue;
  const t = await rebuilt(r);
  check(`corpus ${id}: …and read back from its STEP and built, it's the part`, !t.problems.length && near(t.volume("imp"), vol, e.vol ?? 4e-3), `${t.problems.join("; ")} ${t.volume("imp")} vs ${vol}`);
}

// the STEP twins: the same parts as their CAD programs wrote them — every face made, and the part's own size (the
// feature block is in inches: before v0.26 it came in 39 times too big, its metre read as its unit)
const twins: Record<string, { faces: number; mesh?: string; ratio?: number }> = {
  "DC-002": { faces: 16, mesh: "DC-001" }, "DC-006": { faces: 18, mesh: "DC-005" }, "DC-010": { faces: 14 },
  "DC-012": { faces: 7, mesh: "DC-011", ratio: 2e-3 }, "DC-018": { faces: 59, mesh: "DC-017", ratio: 0.01 }, "DC-022": { faces: 96, mesh: "DC-023", ratio: 3e-3 },
  // (the camera mount is three bodies that overlap where they meet, the mesh the part they make; the hotend mount's
  // mesh cuts its rounds' corners)
  "DC-025": { faces: 24, mesh: "DC-024", ratio: 0.012 }, "DC-033": { faces: 102, mesh: "DC-032", ratio: 0.01 },
};
for (const [id, e] of Object.entries(twins)) {
  if (!have(id)) continue;
  const s = await withWasmlib(async () => K.importStep(new Uint8Array(readFileSync(pathOf(id)))));
  const v = s.volume();
  const mv = e.mesh && have(e.mesh) ? (await prepareJoined(bytesOf(e.mesh), "x.stl")).meshVolume : null;
  check(`corpus ${id}: STEP twin reads as ${e.faces} faces${mv ? ", the mesh's size" : ""}`, s.faces.length === e.faces && (mv == null || near(v, mv, e.ratio ?? 1e-3)), `${s.faces.length} faces, ${v.toFixed(2)} vs mesh ${mv?.toFixed(2)}`);
}

// the parser cases: files that break naive readers read right, or are refused with a reason
const tris: Record<string, number> = { "DC-103": 4, "DC-104": 1, "DC-105": 12, "DC-106": 32, "DC-107": 24 };
for (const [id, n] of Object.entries(tris)) {
  if (!have(id)) continue;
  const t = readTriangles(new Uint8Array(readFileSync(pathOf(id))), files.find((f) => f.id === id)!.file);
  check(`corpus ${id}: ${files.find((f) => f.id === id)!.file} reads as ${n} triangles`, t.length === 9 * n && t.every(Number.isFinite), `${t.length / 9}`);
}
const parts: Record<string, number[]> = { "DC-073": [12], "DC-075": [60], "DC-079": [24, 48] };
for (const [id, n] of Object.entries(parts)) {
  if (!have(id)) continue;
  const p = read3MF(new Uint8Array(readFileSync(pathOf(id))));
  check(`corpus ${id}: ${files.find((f) => f.id === id)!.file} reads as ${n.join(" + ")} triangles`, JSON.stringify(p.map((x) => (x.stl.length - 84) / 50)) === JSON.stringify(n), JSON.stringify(p.map((x) => (x.stl.length - 84) / 50)));
}
if (have("DC-081")) {
  let msg = "";
  try { read3MF(new Uint8Array(readFileSync(pathOf("DC-081")))); } catch (e: any) { msg = e.message; }
  check("corpus DC-081: a 3MF that isn't a zip is refused, saying so", /3MF/.test(msg) && /zip/i.test(msg), msg);
}
