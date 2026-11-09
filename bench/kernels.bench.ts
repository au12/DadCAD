// DadCAD's geometry kernels head to head on DadCAD's own work: the same documents built by the same engine
// (src/kernel/engine.ts), once on each backend, then a few kernel operations on their own.
//
//   node bench/run.mjs [--runs N] [--kernels occt,occtwasm,wasmlib,smlib] [filter]
//
// Backends (tests/kernels.ts): occt — OpenCascade 7 via replicad + opencascade.js (the app's until v0.15); occtwasm — OpenCascade 8
// via occt-wasm; wasmlib — NVIDIA's SMLib built from source (github.com/au12/wasmlib); smlib — SMLib via smlibwasm.
//
// For each part: does it build (errors / warnings), how long the build takes (the steps alone, and with the view's
// meshes), is the result a closed, valid solid, its volume next to OpenCascade's, and how long an STL-quality mesh
// takes. Times are the median of N cold builds (a new engine each time), alternating the kernels.
import opencascade from "replicad-opencascadejs";
import opentype from "opentype.js";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync, brotliCompressSync, constants as zc } from "node:zlib";
import { useKernel, type GeomKernel, type Shape } from "../src/kernel/geom";
import { KERNEL_NAMES, loadKernel, type KernelName } from "../tests/kernels";
import { Engine } from "../src/kernel/engine";
import { newDoc, STD_PLANES } from "../src/core/types";
import { initSolver } from "../src/core/solver";
import { setTextFont } from "../src/kernel/text";

const args = process.argv.slice(2);
const flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const RUNS = Math.max(1, +(flag("--runs") ?? 3));
const NAMES = (flag("--kernels")?.split(",") ?? [...KERNEL_NAMES]) as KernelName[];
const filter = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"))[0];
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// ---------------------------------------------------------------- loading the kernels (timed)
const WASM: Record<KernelName, string> = {
  occt: here("../node_modules/replicad-opencascadejs/dist/replicad_single.wasm"),
  smlib: here("../node_modules/@classcad/smlibwasm/wasm/smlibwasm.wasm"),
  wasmlib: here("../node_modules/wasmlib/dist/wasmlib.wasm"),
  occtwasm: here("../node_modules/occt-wasm/dist/occt-wasm.wasm"),
};
const LABEL: Record<KernelName, string> = { occt: "OCCT 7 (opencascade.js)", occtwasm: "OCCT 8 (occt-wasm)", wasmlib: "SMLib (WASMLib)", smlib: "SMLib (smlibwasm)" };
const KERNELS: GeomKernel[] = [];
const load: Record<string, { ms: number; mb: number; gzipMB: number; brotliMB: number }> = {};
for (const n of NAMES) {
  const t = performance.now();
  const oc = n === "occt" ? await (opencascade as any)({ locateFile: () => WASM.occt }) : undefined;
  KERNELS.push(await loadKernel(n, oc));
  const ms = performance.now() - t, bytes = readFileSync(WASM[n]);
  load[n] = { ms: Math.round(ms), mb: +(bytes.length / 1e6).toFixed(1), gzipMB: +(gzipSync(bytes, { level: 9 }).length / 1e6).toFixed(1),
    brotliMB: +(brotliCompressSync(bytes, { params: { [zc.BROTLI_PARAM_QUALITY]: 9 } }).length / 1e6).toFixed(1) };
}
await initSolver(here("../node_modules/@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm"));
{ const buf = readFileSync(here("../src/assets/fonts/Roboto-Bold.ttf")); setTextFont(opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))); }

// ---------------------------------------------------------------- the parts
const XY = STD_PLANES.XY;
const top = (z: number) => ({ origin: [0, 0, z], xDir: [1, 0, 0], normal: [0, 0, 1] });
const prim = (id: string, shape: string, params: Record<string, string>, o: { at?: number[]; op?: string; targets?: string[]; plane?: any } = {}) =>
  ({ id, name: id, type: "primitive", shape, params, plane: o.plane ?? XY, offset: (o.at ?? [0, 0, 0]).map(String), rotate: "0", centered: false, op: o.op ?? "new", targets: o.targets ?? [] });
const box = (id: string, w: number, d: number, h: number, o: { at?: number[]; op?: string; targets?: string[] } = {}) => prim(id, "box", { width: String(w), depth: String(d), height: String(h) }, o);
const cyl = (id: string, dia: number, h: number, o: { at?: number[]; op?: string; targets?: string[] } = {}) => prim(id, "cylinder", { diameter: String(dia), height: String(h) }, o);
const hole = (id: string, plane: any, points: number[][], o: Record<string, unknown> = {}) => ({ id, name: id, type: "hole", plane, points: points.map((p) => p.map(String)), kind: "simple", fit: "exact", diameter: "5", depth: "10", through: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, targets: [], ...o });
const M8 = { standard: "ISO", label: "M8x1.25", clearance: "0.1" };

const grid: number[][] = [];
for (let i = 0; i < 8; i++) for (let j = 0; j < 6; j++) grid.push([-70 + 20 * i, -40 + 16 * j]);

interface Part { name: string; what: string; features: any[] }
const PARTS: Part[] = [
  { name: "box-fillet-all", what: "a box with every edge rounded (12 edges, 8 three-way corners)",
    features: [box("b", 60, 40, 20), { id: "f", name: "f", type: "fillet", edges: [], faces: [], bodies: ["b"], radius: "3" }] },
  { name: "bracket", what: "L-bracket: base and wall joined, 3 holes, inside corner rounded r6, then every edge r1",
    features: [box("b", 80, 40, 6), box("w", 6, 40, 40, { at: [37, 0, 6], op: "join", targets: ["b"] }),
      hole("h", top(6), [[-25, -10], [-25, 10], [5, 0]]),
      { id: "fi", name: "fi", type: "fillet", edges: [{ body: "b", p: [34, 0, 6] }], faces: [], bodies: [], radius: "6" },
      { id: "fa", name: "fa", type: "fillet", edges: [], faces: [], bodies: ["b"], radius: "1" }] },
  { name: "hole-grid", what: "a 160×100 plate with 48 through holes (one hole step)",
    features: [box("b", 160, 100, 6), hole("h", top(6), grid, { diameter: "4" })] },
  { name: "shell-boss", what: "a box with a boss on top, hollowed 2 mm with the top open",
    features: [box("b", 60, 40, 15), box("k", 20, 20, 10, { at: [-5, 8, 15], op: "join", targets: ["b"] }),
      { id: "sh", name: "sh", type: "shell", body: "b", faces: [{ body: "b", p: [20, 0, 15] }], thickness: "2" }] },
  { name: "m8-bolt", what: "an 8 mm rod with a real M8×1.25 thread its whole length",
    features: [cyl("b", 8, 30), { id: "th", name: "th", type: "thread", face: { body: "b", p: [4, 0, 15] }, spec: M8, full: true, length: "30", offset: "0", chamfer: false }] },
  { name: "m8-nut", what: "a hex nut: a 6-sided prism with a tapped M8 hole through it",
    features: [prim("b", "prism", { diameter: "15", sides: "6", height: "8" }), hole("h", top(8), [[0, 0]], { diameter: "6.8", tapped: true, thread: M8 })] },
  { name: "knurled-knob", what: "a 30 mm knob with a diamond knurl all round",
    features: [cyl("b", 30, 15), { id: "k", name: "k", type: "knurl", face: { body: "b", p: [15, 0, 7] }, pattern: "diamond", pitch: "1.5", depth: "0.6", angle: "30", full: true, length: "15", offset: "0" }] },
  { name: "engraved-text", what: "“DadCAD 2026” engraved 1 mm into a plate",
    features: [box("b", 90, 30, 5), { id: "t", name: "t", type: "text", text: "DadCAD 2026", plane: top(5), offset: ["0", "0"], size: "8", depth: "1", rotate: "0", align: "center", layout: 2, op: "cut", targets: ["b"] }] },
  { name: "helical-gear", what: "a 30-tooth helical gear (20° helix, twisted extrusion) with a bore",
    features: [{ id: "g", name: "g", type: "gear", module: "1.5", teeth: "30", thickness: "10", bore: "8", helix: "20", herringbone: false, backlash: "0.1", pressure: "20", plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [] }] },
  { name: "coplanar-booleans", what: "boxes joined face to face and cut flush with their top (coincident faces)",
    features: [box("a", 40, 40, 10), box("b2", 40, 40, 10, { at: [40, 0, 0], op: "join", targets: ["a"] }),
      box("c", 20, 20, 10, { at: [20, 0, 10], op: "join", targets: ["a"] }), box("d", 10, 60, 5, { at: [20, 0, 15], op: "cut", targets: ["a"] })] },
  { name: "radial-pattern", what: "12 pins patterned round a disc and joined to it",
    features: [cyl("d", 60, 5), cyl("k", 6, 10, { at: [22, 0, 5] }),
      { id: "p", name: "p", type: "pattern", bodies: ["k"], kind: "circular", dir: "X", count: "12", spacing: "0", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: true },
      { id: "cb", name: "cb", type: "combine", target: "d", tools: ["k"], op: "join", keepTools: false }] },
  { name: "draft", what: "the four side walls of a box drafted 3°",
    features: [box("b", 40, 40, 30), { id: "dr", name: "dr", type: "draft", angle: "3", pull: "Z", flip: false, neutral: "bottom",
      faces: [[20, 0, 15], [-20, 0, 15], [0, 20, 15], [0, -20, 15]].map((p) => ({ body: "b", p })) }] },
];

// ---------------------------------------------------------------- measuring
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
interface Result { kernel: string; ok: boolean; errors: string[]; warnings: string[]; buildMs: number; evalMs: number; meshMs: number; triangles: number; volume: number; faces: number; valid: boolean; closed: boolean }

async function buildOnce(K: GeomKernel, part: Part): Promise<Result> {
  useKernel(K);
  const eng = new Engine("full");
  const doc = newDoc("bench"); doc.features = JSON.parse(JSON.stringify(part.features));
  const t0 = performance.now();
  let r;
  try { r = await eng.evaluate(doc); }
  catch (e: any) { return { kernel: K.name, ok: false, errors: [`threw: ${e?.message ?? e}`], warnings: [], buildMs: NaN, evalMs: NaN, meshMs: NaN, triangles: 0, volume: NaN, faces: 0, valid: false, closed: false }; }
  const evalMs = performance.now() - t0;
  const errors = r.status.filter((s) => s.error).map((s) => `${s.id}: ${s.error}`);
  const warnings = r.status.filter((s) => s.warning).map((s) => `${s.id}: ${s.warning}`);
  const buildMs = r.status.reduce((a, s) => a + s.ms, 0);
  const ids = [...eng.state.keys()];
  let volume = NaN, faces = 0, valid = false, closed = false, meshMs = NaN, triangles = 0;
  try { volume = eng.properties(ids, 1).volume; } catch { /* */ }
  try { faces = ids.reduce((a, id) => a + ((eng.state.get(id)!.shape as Shape).faces.length), 0); } catch { /* */ }
  try { const c = eng.solidCheck(ids); valid = c.length > 0 && c.every((x) => !x.invalid); closed = c.length > 0 && c.every((x) => !x.open); } catch { /* */ }
  try { const t1 = performance.now(); const ms = eng.exportMesh(ids, "normal"); meshMs = performance.now() - t1; triangles = ms.reduce((a, m) => a + m.triangles.length / 3, 0); } catch { /* */ }
  return { kernel: K.name, ok: !errors.length, errors, warnings, buildMs, evalMs, meshMs, triangles, volume, faces, valid, closed };
}

const results: Record<string, Record<string, Result & { runs: number[] }>> = {};
for (const part of PARTS) {
  if (filter && !part.name.includes(filter)) continue;
  process.stdout.write(`${part.name} `);
  const runs: Record<string, Result[]> = Object.fromEntries(KERNELS.map((K) => [K.name, []]));
  for (let i = 0; i < RUNS; i++) for (const K of (i % 2 ? [...KERNELS].reverse() : KERNELS)) { runs[K.name].push(await buildOnce(K, part)); process.stdout.write("."); }
  results[part.name] = {};
  for (const K of KERNELS) {
    const rs = runs[K.name], last = rs[rs.length - 1];
    results[part.name][K.name] = { ...last, buildMs: median(rs.map((x) => x.buildMs)), evalMs: median(rs.map((x) => x.evalMs)), meshMs: median(rs.map((x) => x.meshMs)), runs: rs.map((x) => Math.round(x.evalMs)) };
  }
  console.log();
}

// ---------------------------------------------------------------- single operations
const ops: Record<string, Record<string, number | string>> = {};
async function op(name: string, f: (K: GeomKernel) => unknown) {
  if (filter && !name.includes(filter)) return;
  ops[name] = {};
  for (const K of KERNELS) {
    useKernel(K);
    const ts: number[] = [];
    let err = "";
    for (let i = 0; i < RUNS; i++) { const t0 = performance.now(); try { await f(K); } catch (e: any) { err = String(e?.message ?? e).slice(0, 120); } ts.push(performance.now() - t0); }
    ops[name][K.name] = err ? `failed: ${err}` : median(ts);
  }
}
await op("fillet 12 box edges r2", (K) => { const b = K.box(60, 40, 20); return b.fillet(b.edges, 2).volume(); });
await op("48 holes, one boolean", (K) => { const p = K.box(160, 100, 6); return K.booleanMany("cut", p, grid.map(([x, y]) => K.cylinder(2, 8, [x, y, -1])))!.volume(); });
await op("48 holes, one at a time", (K) => { let p = K.box(160, 100, 6); for (const [x, y] of grid) p = p.cut(K.cylinder(2, 8, [x, y, -1])); return p.volume(); });
await op("twisted extrusion (thread section, 20 turns)", (K) => {
  const pts: [number, number][] = []; for (let i = 0; i < 120; i++) { const a = (2 * Math.PI * i) / 120, r = 4 - 0.6 * Math.abs(Math.sin(a * 0.5)); pts.push([r * Math.cos(a), r * Math.sin(a)]); }
  pts.push(pts[0]);
  return K.interpolated(pts, 1e-4).extrude({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, 25, { twist: 7200 }).volume();
});
await op("shell a filleted box", (K) => { const b = K.box(60, 40, 20); const r = b.fillet(b.edges, 3); const topF = r.faces.filter((f) => f.geomType === "PLANE" && f.normalAt()[2] > 0.99); return r.shell(topF, 2).volume(); });
await op("STEP export (filleted box)", (K) => { const b = K.box(60, 40, 20); return K.exportStep([{ shape: b.fillet(b.edges, 3), name: "b" }]).size; });
await op("mesh (filleted box, fine)", (K) => { const b = K.box(60, 40, 20); return b.fillet(b.edges, 3).mesh({ tolerance: 0.01, angularTolerance: 0.15 }).triangles.length; });

// ---------------------------------------------------------------- report
const env = { node: process.version, runs: RUNS, date: new Date().toISOString(), kernels: NAMES, labels: LABEL, load };
writeFileSync(here("./results.json"), JSON.stringify({ env, parts: Object.fromEntries(PARTS.filter((p) => results[p.name]).map((p) => [p.name, { what: p.what, ...results[p.name] }])), ops }, null, 2));

const f = (x: number) => (Number.isFinite(x) ? (x >= 100 ? x.toFixed(0) : x.toFixed(1)) : "—");
const ks = KERNELS.map((K) => K.name);
const head = (cols: string[]) => `| ${cols.join(" | ")} |\n|${cols.map((_, i) => (i ? "---:" : "---")).join("|")}|`;
console.log("\n" + head(["kernel", "load ms", "wasm MB", "gzip MB", "brotli-9 MB"]));
for (const k of ks) console.log(`| ${LABEL[k as KernelName]} | ${load[k].ms} | ${load[k].mb} | ${load[k].gzipMB} | ${load[k].brotliMB} |`);
const state = (r: Result) => !r.ok ? `✗ ${r.errors[0]?.slice(0, 70)}` : `${r.valid && r.closed ? "✓" : `⚠ ${r.valid ? "" : "invalid "}${r.closed ? "" : "open"}`}${r.warnings.length ? ` (${r.warnings[0].slice(0, 50)})` : ""} ${r.faces}f`;
console.log("\nbuild ms (median, steps only)\n" + head(["part", ...ks]));
for (const [name, rs] of Object.entries(results)) console.log(`| ${name} | ${ks.map((k) => f(rs[k].buildMs)).join(" | ")} |`);
console.log("\nSTL mesh ms\n" + head(["part", ...ks]));
for (const [name, rs] of Object.entries(results)) console.log(`| ${name} | ${ks.map((k) => f(rs[k].meshMs)).join(" | ")} |`);
console.log("\nresult (volume Δ vs occt)\n" + head(["part", ...ks]).replace(/---:/g, "---"));
for (const [name, rs] of Object.entries(results)) {
  const o = rs.occt?.volume;
  console.log(`| ${name} | ${ks.map((k) => { const dv = o ? (rs[k].volume - o) / o : NaN; return `${state(rs[k])}${k !== "occt" && Number.isFinite(dv) ? ` ${(dv * 100).toFixed(3)}%` : ""}`; }).join(" | ")} |`);
}
console.log("\n" + head(["operation (ms)", ...ks]));
for (const [name, r] of Object.entries(ops)) console.log(`| ${name} | ${ks.map((k) => (typeof r[k] === "number" ? f(r[k] as number) : r[k])).join(" | ")} |`);
