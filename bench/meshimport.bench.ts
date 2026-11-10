// Mesh import on the real downloads in tests/fixtures/mesh: time, faces, what came back as steps, and whether the
// rebuilt part (its steps built by DadCAD's own engine) has the mesh's volume.
// Usage: node bench/meshimport.mjs [file-filter]   (PROF=1 adds stage timings)
import { readFileSync, readdirSync } from "node:fs";
import { loadKernel } from "../tests/kernels";
import { useKernel } from "../src/kernel/geom";
import { meshToSolid } from "../src/mesh2solid/pipeline";
import { prepare } from "../src/mesh2solid/convert";
import { Engine } from "../src/kernel/engine";
import { newDoc } from "../src/core/types";
import { read3MF } from "../src/io/export";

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
if (process.env.PIPEDBG) g.PIPEDBG = 1;
useKernel(await loadKernel("wasmlib"));
const dir = new URL("../tests/fixtures/mesh/", import.meta.url);
const filter = process.env.M2S_FILTER;
const files = readdirSync(dir).filter((f) => /\.(stl|3mf|obj)$/i.test(f) && (!filter || f.includes(filter))).sort();

/** the import as the app puts it in the timeline, built: its volume */
async function rebuilt(r: any) {
  const ids = new Map<string, string>([...(r.tree ?? []), ...r.steps].filter((s: any) => s.id !== "__mesh_import__").map((s: any, i: number) => [s.id, "x" + i]));
  const fix = (o: any): any => Array.isArray(o) ? o.map(fix) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : o === "__mesh_import__" ? "imp" : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  const fresh = (s: any) => ({ ...fix(s), id: s.id === "__mesh_import__" ? "imp" : ids.get(s.id) });
  const base = r.tree ? r.tree.map(fresh) : [{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64") }];
  const eng = new Engine();
  const doc = newDoc("bench"); doc.features = [...base, ...r.steps.map(fresh)];
  const res = await eng.evaluate(doc);
  const problems = res.status.filter((s) => s.error || s.warning).map((s) => `${s.id}: ${s.error ?? s.warning}`);
  return { volume: eng.properties(["imp"], 1).volume, problems };
}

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
  return /\.3mf$/i.test(f) ? read3MF(bytes).map((p, i, all) => ({ f: all.length > 1 ? `${f} [${p.name || i}]` : f, bytes: p.stl })) : [{ f, bytes }];
});
for (const { f, bytes } of parts) {
  if (process.env.PROF) g.M2S_PROF = {};
  const t0 = performance.now();
  const r: any = await meshToSolid(bytes, f.replace(/\.3mf.*/i, ".stl"), { units: "mm" });
  const ms = performance.now() - t0;
  const p = prepare(bytes, "x.stl");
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
    const b = await rebuilt(r);
    console.log(`  rebuilt volume ${b.volume.toFixed(1)} vs mesh ${p.meshVolume.toFixed(1)} (${(100 * (b.volume - p.meshVolume) / p.meshVolume).toFixed(3)}%)${b.problems.length ? " problems: " + b.problems.join("; ") : ""}`);
  }
}
