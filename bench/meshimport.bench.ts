// Mesh import on the real downloads in tests/fixtures/mesh: time, faces, what came back as steps, and whether the
// rebuilt part (its steps built by DadCAD's own engine) has the mesh's volume.
// Usage: node bench/meshimport.mjs [file-filter]   (PROF=1 adds stage timings; DEV=1 measures the built part against
// the mesh both ways, CROP="x0,y0,z0,x1,y1,z1:out.stl" saves a box of each; M2S_DIR=dir runs the files in another folder)
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { loadKernel } from "../tests/kernels";
import { useKernel } from "../src/kernel/geom";
import { meshToSolid } from "../src/mesh2solid/pipeline";
import { prepareJoined } from "../src/mesh2solid/convert";
import { Engine } from "../src/kernel/engine";
import { newDoc } from "../src/core/types";
import { read3MF } from "../src/io/export";
import { meshAsRead } from "../src/io/meshunits";

Error.stackTraceLimit = 60;
const g = globalThis as any;
// (SAVEBASE=dir: each rebuilt solid as a STEP file there)
if (process.env.SAVEBASE) { const { writeFileSync } = await import("node:fs"); g.SAVEBASE = (step: Uint8Array, round: number) => writeFileSync(`${process.env.SAVEBASE}/base${round}.step`, step); }
// (SAVEMESH=dir: each defeatured mesh as an STL there, its faces' regions beside it as JSON)
if (process.env.SAVEMESH) {
  const { writeFileSync } = await import("node:fs");
  let k = 0;
  g.M2S_SAVEMESH = (V: Float64Array, F: Int32Array, L: Int32Array) => {
    const n = F.length / 3, buf = Buffer.alloc(84 + 50 * n);
    buf.writeUInt32LE(n, 80);
    for (let t = 0; t < n; t++) for (let c = 0; c < 3; c++) for (let a = 0; a < 3; a++) buf.writeFloatLE(V[3 * F[3 * t + c] + a], 84 + 50 * t + 12 + 12 * c + 4 * a);
    writeFileSync(`${process.env.SAVEMESH}/defeat${k}.stl`, buf);
    writeFileSync(`${process.env.SAVEMESH}/defeat${k++}.json`, JSON.stringify(Array.from(L)));
  };
}
if (process.env.TREEDBG) g.TREEDBG = +process.env.TREEDBG;
// (any other …DBG switch, as given)
for (const [k, v] of Object.entries(process.env)) if (/DBG$/.test(k) && g[k] === undefined) g[k] = +(v ?? 1) || 1;
if (process.env.PIPEDBG) g.PIPEDBG = 1;
if (process.env.DBG) g.DBG = 1;
if (process.env.NOGOAL) g.NOGOAL = 1;
for (const k of ["WELD0", "NOEASE", "NOFOLD", "NOREZIP"]) if (process.env[k]) g[k] = 1;
if (process.env.TURNDBG) g.TURNDBG = 1;
if (process.env.TURNOUT) g.TURNOUT = (sk: any) => writeFileSync(process.env.TURNOUT!, JSON.stringify(sk));
if (process.env.NOTURN) g.M2S_NOTURN = 1;
if (process.env.NOSURFACE) g.M2S_NOSURFACE = 1;
if (process.env.BREPDBG) g.BREPDBG = 1;
useKernel(await loadKernel("wasmlib"));
const dir = process.env.M2S_DIR ? new URL("file://" + process.env.M2S_DIR.replace(/\/?$/, "/")) : new URL("../tests/fixtures/mesh/", import.meta.url);
const filter = process.env.M2S_FILTER;
const files = readdirSync(dir).filter((f) => /\.(stl|3mf|obj)$/i.test(f) && (!filter || f.includes(filter))).sort();

/** the import as the app puts it in the timeline, built: its volume */
async function rebuilt(r: any) {
  const ids = new Map<string, string>([...(r.tree ?? []), ...r.steps].filter((s: any) => s.id !== "__mesh_import__").map((s: any, i: number) => [s.id, "x" + i]));
  const fix = (o: any): any => Array.isArray(o) ? o.map(fix) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : o === "__mesh_import__" ? "imp" : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  const fresh = (s: any) => ({ ...fix(s), id: s.id === "__mesh_import__" ? "imp" : ids.get(s.id) });
  const base = r.tree ? r.tree.map(fresh) : [{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), ...(r.stepTol ? { tol: r.stepTol } : {}) }];
  const eng = new Engine(process.env.PREVIEW ? "preview" : undefined); if (process.env.PREVIEW) eng.meshes = false;
  const doc = newDoc("bench"); doc.features = [...base, ...r.steps.map(fresh)];
  const res = await eng.evaluate(doc);
  const problems = res.status.filter((s) => s.error || s.warning).map((s) => `${s.id}: ${s.error ?? s.warning}`);
  let dev: any = null;
  if (process.env.DEV && ((eng as any).state.size)) {
    // (DEV=1: the built part against the mesh, both ways: how many points are off by more than 0.05 / 0.2 mm, and where)
    const { Nearest, offPoints } = await import("../src/mesh2solid/deviation");
    const shape = (eng as any).state.get("imp")?.shape ?? (eng as any).state.get([...(eng as any).state.keys()].pop())?.shape;
    const m = shape.mesh({ tolerance: 0.01, angularTolerance: 0.1 });
    const made = { V: m.vertices, F: m.triangles };
    const srcP = await prepareJoined(bytesNow, "x.stl");
    const src = srcP.topo as any;
    const orig = { V: src.V, F: src.F };
    // (the mesh's corners lie on the part's true surface; between them its flat triangles cut across rounds, by up to
    // its own tolerance — so the part is measured against it with that allowed)
    const ptol = srcP.tol;
    const bb = (V: ArrayLike<number>) => { const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9]; for (let i = 0; i < V.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], V[i + k]); hi[k] = Math.max(hi[k], V[i + k]); } return [...lo, ...hi].map((x) => +x.toFixed(3)); };
    console.log(`  mesh tolerance ${ptol.toFixed(4)}; box ${bb(made.V)} vs mesh ${bb(orig.V)}`);
    const a = offPoints(made, new Nearest(orig), Math.max(0.05, 3 * ptol)), b = offPoints(orig, new Nearest(made), 0.05, undefined, true);
    const where = (off: number[][]) => { const c = new Map<string, number[]>(); for (const p of off) { const k = p.slice(0, 3).map((x) => Math.round(x / 10) * 10).join(","); const e = c.get(k) ?? [0, 0]; c.set(k, [e[0] + 1, Math.max(e[1], p[3])]); } return [...c].sort((x, y) => y[1][1] - x[1][1]).slice(0, 12).map(([k, v]) => `${k}:${v[0]}×≤${v[1].toFixed(2)}`).join(" "); };
    if (process.env.CROP) {
      // CROP="x0,y0,z0,x1,y1,z1:out": the built part's triangles in that box as an STL (and the mesh's as out.mesh.stl)
      const [box, outp] = process.env.CROP.split(":"); const b = box.split(",").map(Number);
      const write = (mm: { V: ArrayLike<number>; F: ArrayLike<number> }, f: string) => {
        const keep: number[] = [];
        for (let t = 0; t < mm.F.length / 3; t++) { const c = [0, 1, 2].map((k) => (mm.V[3 * mm.F[3 * t] + k] + mm.V[3 * mm.F[3 * t + 1] + k] + mm.V[3 * mm.F[3 * t + 2] + k]) / 3); if (c.every((x, k) => x >= b[k] && x <= b[k + 3])) keep.push(t); }
        const buf = Buffer.alloc(84 + 50 * keep.length); buf.writeUInt32LE(keep.length, 80);
        keep.forEach((t, i) => { for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) buf.writeFloatLE(mm.V[3 * mm.F[3 * t + j] + k], 84 + 50 * i + 12 + 12 * j + 4 * k); });
        writeFileSync(f, buf);
      };
      write(made, outp); write(orig, outp.replace(/\.stl$/, ".mesh.stl"));
    }
    if (process.env.DEVOUT) (await import("node:fs")).writeFileSync(process.env.DEVOUT, JSON.stringify({ a: a.off, b: b.off }));
    dev = { solidToMesh: { worst: a.worst, off05: a.off.length, off2: a.off.filter((p) => p[3] > 0.2).length, n: a.n, where: where(a.off) }, meshToSolid: { worst: b.worst, off05: b.off.length, off2: b.off.filter((p) => p[3] > 0.2).length, n: b.n, where: where(b.off) } };
  }
  return { volume: eng.properties(["imp"], 1).volume, problems, dev };
}

let bytesNow: Uint8Array = new Uint8Array();
const r2 = (x: number) => Math.round(x * 100) / 100;
/** one line per step: what it is and its main sizes */
function describe(s: any): string {
  const pl = s.plane ? ` on o=${s.plane.origin.map(r2)} n=${s.plane.normal.map(r2)}` : "";
  if (s.type === "sketch") return `sketch ${s.name}${pl}: ${s.entities.map((e: any) => e.kind).reduce((m: any, k: string) => (m[k] = (m[k] ?? 0) + 1, m), {}) && JSON.stringify(s.entities.map((e: any) => e.kind).reduce((m: any, k: string) => (m[k] = (m[k] ?? 0) + 1, m), {}))}`;
  if (s.type === "extrude") return `extrude ${s.name} ${s.op} ${s.mode} d=${s.distance}${s.distance2 && s.distance2 !== "0" ? "/" + s.distance2 : ""}${s.flip ? " flip" : ""} seeds=${s.profile?.seeds?.length}`;
  if (s.type === "revolve") return `revolve ${s.name} ${s.op} ${s.angle}`;
  if (s.type === "fillet" || s.type === "chamfer") return `${s.type} ${s.name} r=${s.radius ?? s.distance}${s.distance2 ? "/" + s.distance2 : ""} edges=${s.edges.length}`;
  if (s.type === "hole") return `hole ${s.name} ${s.kind ?? ""} d=${s.diameter} depth=${s.depth ?? s.through} ${s.tapped ? "tapped " + (s.thread ?? "") : ""} pts=${s.points.length}`;
  return `${s.type} ${s.name} ${JSON.stringify(s).slice(0, 160)}`;
}

// (a 3MF is read into its parts first, as the app does)
const parts = files.flatMap((f) => {
  const bytes = new Uint8Array(readFileSync(new URL(f, dir)));
  if (/\.3mf$/i.test(f)) return read3MF(bytes).map((p, i, all) => ({ f: all.length > 1 ? `${f} [${p.name || i}]` : f, bytes: p.stl }));
  // (STL and OBJ in the units the app would pick for them)
  const a = meshAsRead(bytes, f), k = a.choices[a.pick].scale;
  return [{ f: k === 1 ? f : `${f} (${a.choices[a.pick].label.toLowerCase()})`, bytes: a.bytes(k) }];
});
for (const { f, bytes } of parts) {
  if (process.env.PROF) g.M2S_PROF = {};
  const t0 = performance.now();
  const r: any = await meshToSolid(bytes, "x.stl", { units: "mm" });
  const ms = performance.now() - t0;
  const p = await prepareJoined(bytes, "x.stl");
  const steps = r.kind === "solid" ? r.steps.map((s: any) => s.type + (s.edges ? `×${s.edges.length}` : s.points ? `×${s.points.length}` : "")) : [];
  console.log(`\n${f}: ${(ms / 1000).toFixed(1)} s → ${r.kind}${r.kind === "mesh" ? " (" + r.reason + ")" : ""}`);
  console.log(`  ${r.report.triangles} triangles, ${p.regions.length} regions (${p.regions.filter((x) => !x.model).length} unrecognised), recognised ${(100 * r.report.recognised).toFixed(1)}%, ${JSON.stringify(r.report.kinds)}`);
  console.log(`  solid: ${r.report.faces} faces; kept in solid ${r.report.kept}; tree ${JSON.stringify(r.report.tree ?? null)}`);
  console.log(`  tree steps: ${JSON.stringify((r.tree ?? []).map((s: any) => s.type + (s.op && s.op !== "new" ? "-" + s.op : "")))}`);
  console.log(`  steps: ${JSON.stringify(steps)}`);
  if (process.env.DUMP) for (const s of [...(r.tree ?? []), ...(r.steps ?? [])]) console.log("   ", describe(s));
  if (r.report.warnings.length) console.log(`  warnings: ${r.report.warnings.join(" | ")}`);
  if (process.env.PROF) { console.log(`  stages: ${Object.entries(g.M2S_PROF as Record<string, number>).map(([k, v]) => `${k} ${Math.round(v)}`).join(", ")}`); delete g.M2S_PROF; }
  if (r.kind === "solid") {
    bytesNow = bytes;
    const b = await rebuilt(r);
    console.log(`  rebuilt volume ${b.volume.toFixed(1)} vs mesh ${p.meshVolume.toFixed(1)} (${(100 * (b.volume - p.meshVolume) / p.meshVolume).toFixed(3)}%)${b.problems.length ? " problems: " + b.problems.join("; ") : ""}`);
    if (b.dev) for (const [k, v] of Object.entries(b.dev) as any) console.log(`  ${k}: worst ${v.worst.toFixed(3)} mm, ${v.off05} of ${v.n} points off >0.05, ${v.off2} >0.2; ${v.where}`);
  }
}
