// The child side of bench/importfuzz.mjs: one batch of fuzz cases for one target, each case written to the progress
// file before it runs (so a hang or a crash is pinned on it) and its outcome to the results file after.
// Every case is made from its number and the seed alone: `FUZZ_ONE=i` runs just that one again.
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { loadKernel } from "../tests/kernels";
import { K, useKernel } from "../src/kernel/geom";
import { MeshError, readTriangles } from "../src/mesh2solid/mesh";
import { prepare } from "../src/mesh2solid/convert";
import { meshToSolid } from "../src/mesh2solid/pipeline";
import { read3MF } from "../src/io/export";
import { stepSolids, StepUnsupported } from "../src/kernel/geom/wasmlib/step";

const env = process.env;
const target = env.FUZZ_TARGET as "parse" | "prepare" | "convert" | "step";
const from = +env.FUZZ_FROM!, to = +env.FUZZ_TO!, seed = +(env.FUZZ_SEED ?? 1);
const RES = env.FUZZ_RES!, PROG = env.FUZZ_PROG!, OUT = env.FUZZ_OUT!;
useKernel(await loadKernel("wasmlib"));

// ---------------------------------------------------------------- seeds
interface Seed { name: string; kind: "stlb" | "stla" | "obj" | "3mf" | "step"; bytes: Uint8Array; tris?: number }
const seeds: Seed[] = [];
const kindOf = (name: string, b: Uint8Array): Seed["kind"] | null => {
  if (/\.3mf$/i.test(name)) return "3mf";
  if (/\.(step|stp)$/i.test(name)) return "step";
  if (/\.obj$/i.test(name)) return "obj";
  if (!/\.stl$/i.test(name)) return null;
  return b.length >= 84 && 84 + 50 * new DataView(b.buffer, b.byteOffset).getUint32(80, true) === b.length ? "stlb" : "stla";
};
for (const dir of ["tests/corpus/files/", "tests/fixtures/mesh/"]) {
  if (!existsSync(dir)) continue;
  for (const f of readdirSync(dir).sort()) {
    const b = new Uint8Array(readFileSync(dir + f));
    const k = kindOf(f, b);
    if (k && b.length < 3_000_000) seeds.push({ name: f, kind: k, bytes: b });
  }
}
// (and a few made here: a cube as binary and text STL and as OBJ, a 3MF box, and DadCAD's own STEP of a holed block)
const cubeTris = (() => {
  const v = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [0, 0, 10], [10, 0, 10], [10, 10, 10], [0, 10, 10]];
  const f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return { v, f };
})();
const binSTL = (tris: number[][][], header = "fuzz"): Uint8Array => {
  const b = new Uint8Array(84 + 50 * tris.length), dv = new DataView(b.buffer);
  b.set(strToU8(header).subarray(0, 80));
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((p, j) => p.forEach((x, k) => dv.setFloat32(84 + 50 * i + 12 + 12 * j + 4 * k, x, true))));
  return b;
};
{
  const tris = cubeTris.f.map((t) => t.map((i) => cubeTris.v[i]));
  seeds.push({ name: "cube-bin.stl", kind: "stlb", bytes: binSTL(tris) });
  seeds.push({ name: "cube-ascii.stl", kind: "stla", bytes: strToU8(`solid cube\n${tris.map((t) => ` facet normal 0 0 0\n  outer loop\n${t.map((p) => `   vertex ${p.join(" ")}`).join("\n")}\n  endloop\n endfacet`).join("\n")}\nendsolid cube\n`) });
  seeds.push({ name: "cube.obj", kind: "obj", bytes: strToU8(`# cube\n${cubeTris.v.map((p) => `v ${p.join(" ")}`).join("\n")}\n${cubeTris.f.map((t) => `f ${t.map((i) => i + 1).join(" ")}`).join("\n")}\n`) });
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>${cubeTris.v.map((p) => `<vertex x="${p[0]}" y="${p[1]}" z="${p[2]}"/>`).join("")}</vertices><triangles>${cubeTris.f.map((t) => `<triangle v1="${t[0]}" v2="${t[1]}" v3="${t[2]}"/>`).join("")}</triangles></mesh></object><object id="2" type="model"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 20 0 0"/></components></object></resources><build><item objectid="1"/><item objectid="2"/></build></model>`;
  seeds.push({ name: "cube.3mf", kind: "3mf", bytes: zipSync({ "3D/3dmodel.model": strToU8(model), "[Content_Types].xml": strToU8("<Types/>") }) });
  const block = K.box(30, 20, 10).cut(K.cylinder(4, 30, [15, 10, -5], [0, 0, 1]));
  seeds.push({ name: "block.step", kind: "step", bytes: new Uint8Array(await (K.exportStep([{ shape: block, name: "block", color: null } as any]) as Blob).arrayBuffer()) });
}
for (const s of seeds) if (s.kind === "stlb") s.tris = new DataView(s.bytes.buffer, s.bytes.byteOffset).getUint32(80, true);

// ---------------------------------------------------------------- randomness (each case from its number and the seed)
function rng(i: number) {
  let a = (seed * 0x9e3779b9) ^ (i * 0x85ebca6b) ^ 0x5bd1e995;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
type R = () => number;
const int = (r: R, n: number) => Math.floor(r() * n);
const pick = <T,>(r: R, xs: T[]): T => xs[int(r, xs.length)];
const SPECIAL = [NaN, Infinity, -Infinity, 0, -0, 1e38, -1e38, 1e-40, 3.4e38, 1e7, -1e7, 1e-7];

// ---------------------------------------------------------------- mutations
function bytesMut(r: R, b: Uint8Array, other: Uint8Array): [string, Uint8Array] {
  const out = b.slice();
  switch (int(r, 7)) {
    case 0: { const n = 1 + int(r, 8); for (let k = 0; k < n; k++) out[int(r, out.length)] ^= 1 << int(r, 8); return ["bits", out]; }
    case 1: { const n = 1 + int(r, 16); for (let k = 0; k < n; k++) out[int(r, out.length)] = pick(r, [0, 255, 127, 45, 46, 101, 32, 10, 13, 0x23, 0x27, 0x28, 0x29, int(r, 256)]); return ["bytes", out]; }
    case 2: return ["truncate", b.slice(0, int(r, b.length))];
    case 3: { const at = int(r, b.length + 1), ins = Uint8Array.from({ length: 1 + int(r, 64) }, () => int(r, 256)); return ["insert", concat(b.subarray(0, at), ins, b.subarray(at))]; }
    case 4: { const a = int(r, b.length), l = 1 + int(r, Math.min(4096, b.length - a)); const at = int(r, b.length + 1); return ["dup-chunk", concat(b.subarray(0, at), b.subarray(a, a + l), b.subarray(at))]; }
    case 5: { const a = int(r, b.length), l = 1 + int(r, Math.min(4096, b.length - a)); return ["cut-chunk", concat(b.subarray(0, a), b.subarray(a + l))]; }
    default: return ["splice", concat(b.subarray(0, int(r, b.length)), other.subarray(int(r, other.length)))];
  }
}
function concat(...xs: Uint8Array[]) { const o = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let k = 0; for (const x of xs) { o.set(x, k); k += x.length; } return o; }
function stlbMut(r: R, b: Uint8Array): [string, Uint8Array] {
  const out = b.slice(), dv = new DataView(out.buffer);
  // (the triangles that are there, whatever the count says: a first mutation may have changed it)
  const n = Math.min(dv.getUint32(80, true), Math.floor((out.length - 84) / 50));
  if (n < 1) return ["as is", out];
  const fl = (t: number, j: number) => 84 + 50 * t + 12 * j;   // j: 0 normal, 1–3 vertices
  switch (int(r, 10)) {
    case 0: dv.setUint32(80, pick(r, [0, n - 1, n + 1, 0xffffffff, 2 ** 31, int(r, 2 ** 32)]) >>> 0, true); return ["count", out];
    case 1: { const k = 1 + int(r, 6); for (let q = 0; q < k; q++) dv.setFloat32(fl(int(r, n), 1 + int(r, 3)) + 4 * int(r, 3), pick(r, SPECIAL), true); return ["special-float", out]; }
    case 2: { const k = 1 + int(r, 6); for (let q = 0; q < k; q++) dv.setFloat32(fl(int(r, n), 0) + 4 * int(r, 3), pick(r, SPECIAL), true); return ["special-normal", out]; }
    case 3: { const k = 1 + int(r, Math.max(1, n / 10)); for (let q = 0; q < k; q++) { const t = int(r, n); out.copyWithin(fl(t, 2), fl(t, 1), fl(t, 1) + 12); } return ["degenerate", out]; }
    case 4: { const k = 1 + int(r, Math.max(1, n / 8)); for (let q = 0; q < k; q++) { const t = int(r, n), a = out.slice(fl(t, 2), fl(t, 2) + 12); out.copyWithin(fl(t, 2), fl(t, 3), fl(t, 3) + 12); out.set(a, fl(t, 3)); } return ["flip-tris", out]; }
    case 5: { const keep: number[] = []; const p = r() * 0.3; for (let t = 0; t < n; t++) if (r() > p) keep.push(t); return ["drop-tris", restl(out, keep)]; }
    case 6: { const keep: number[] = []; for (let t = 0; t < n; t++) { keep.push(t); if (r() < 0.2) keep.push(t); } return ["dup-tris", restl(out, keep)]; }
    case 7: { const s = pick(r, [1e-6, 1e-4, 1e4, 1e6, 1e12, -1]); for (let t = 0; t < n; t++) for (let j = 1; j <= 3; j++) for (let k = 0; k < 3; k++) dv.setFloat32(fl(t, j) + 4 * k, dv.getFloat32(fl(t, j) + 4 * k, true) * s, true); return [`scale ${s}`, out]; }
    case 8: { const d = pick(r, [1e5, 1e7, -3e6]); for (let t = 0; t < n; t++) for (let j = 1; j <= 3; j++) dv.setFloat32(fl(t, j), dv.getFloat32(fl(t, j), true) + d, true); return [`move ${d}`, out]; }
    default: { const e = r() * 0.02; for (let t = 0; t < n; t++) for (let j = 1; j <= 3; j++) for (let k = 0; k < 3; k++) dv.setFloat32(fl(t, j) + 4 * k, dv.getFloat32(fl(t, j) + 4 * k, true) + (r() - 0.5) * e, true); return [`jitter ${e.toFixed(4)}`, out]; }
  }
}
function restl(b: Uint8Array, keep: number[]): Uint8Array {
  const o = new Uint8Array(84 + 50 * keep.length);
  o.set(b.subarray(0, 80));
  new DataView(o.buffer).setUint32(80, keep.length, true);
  keep.forEach((t, i) => o.set(b.subarray(84 + 50 * t, 134 + 50 * t), 84 + 50 * i));
  return o;
}
const BADNUM = ["nan", "NaN", "inf", "-inf", "1e999", "-1e999", "", "-", ".", "1..2", "0x10", "1e", "+-3", "١٢٣", "1,5", "9".repeat(400)];
function textMut(r: R, s: string, kind: "stla" | "obj" | "step"): [string, string] {
  const lines = s.split(/\r?\n/);
  switch (int(r, 9)) {
    case 0: { const k = 1 + int(r, 8); for (let q = 0; q < k && lines.length; q++) lines.splice(int(r, lines.length), 1); return ["drop-lines", lines.join("\n")]; }
    case 1: { const k = 1 + int(r, 8); for (let q = 0; q < k; q++) { const i = int(r, lines.length); lines.splice(int(r, lines.length), 0, lines[i]); } return ["dup-lines", lines.join("\n")]; }
    case 2: { let n = 0; return ["bad-number", s.replace(/-?\d+(\.\d+)?([eE][-+]?\d+)?/g, (m) => (r() < 0.02 && n++ < 6 ? pick(r, BADNUM) : m))]; }
    case 3: return ["line-ends", s.replace(/\n/g, pick(r, ["\r", "\r\n", "\n\n", "\t", " "]))];
    case 4: return ["case", r() < 0.5 ? s.toUpperCase() : s.replace(/[a-z]+/g, (w) => (r() < 0.1 ? w.toUpperCase() : w))];
    case 5: return ["bom", "﻿" + s];
    case 6: {
      if (kind === "stla") return ["keywords", s.replace(/(endloop|endfacet|outer loop|facet normal|endsolid)/g, (m) => (r() < 0.1 ? pick(r, ["", "end", "loop", m + " " + m]) : m))];
      if (kind === "obj") return ["indices", s.replace(/^f .*/gm, (m) => (r() < 0.1 ? pick(r, ["f 0 1 2", "f -999999 1 2", "f 1 2 999999", "f 1", "f 1 2", "f 1/2/3 4//5 6/7", "f a b c", `f ${Array.from({ length: 60 }, (_, i) => i + 1).join(" ")}`]) : m))];
      return ["refs", s.replace(/#(\d+)/g, (m, id) => (r() < 0.01 ? pick(r, ["#999999999", "#0", `#${id}${id}`, "#-1", "#"]) : m))];
    }
    case 7: {
      if (kind === "step") return ["self-ref", s.replace(/^#(\d+)=(.*)#(\d+)/gm, (m, a, mid) => (r() < 0.02 ? `#${a}=${mid}#${a}` : m))];
      return ["truncate-text", s.slice(0, int(r, s.length))];
    }
    default: {
      if (kind === "step") return ["parens", s.replace(/[()]/g, (m) => (r() < 0.002 ? pick(r, ["", "((", "))", "'"]) : m))];
      return ["huge-line", s + "\n" + "v " + "1 ".repeat(int(r, 200000))];
    }
  }
}
function threeMfMut(r: R, b: Uint8Array): [string, Uint8Array] {
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(b); } catch { return bytesMut(r, b, b); }
  const key = Object.keys(files).find((k) => /\.model$/i.test(k));
  if (!key || r() < 0.15) return bytesMut(r, b, b);
  let x = strFromU8(files[key]);
  const ops = [
    ["vertex-num", () => x.replace(/ (x|y|z)="([^"]*)"/g, (m, a) => (r() < 0.01 ? ` ${a}="${pick(r, BADNUM)}"` : m))],
    ["tri-index", () => x.replace(/ (v1|v2|v3)="([^"]*)"/g, (m, a) => (r() < 0.01 ? ` ${a}="${pick(r, ["-1", "99999999", "abc", "", "1.5", "4294967296"])}"` : m))],
    ["unit", () => x.replace(/unit="[^"]*"/, `unit="${pick(r, ["parsec", "", "inch", "micron", "MILLIMETER"])}"`)],
    ["transform", () => x.replace(/transform="[^"]*"/g, (m) => (r() < 0.5 ? `transform="${pick(r, ["nan 0 0 0 1 0 0 0 1 0 0 0", "1 0 0", "1e300 0 0 0 1e300 0 0 0 1e300 0 0 0", "0 0 0 0 0 0 0 0 0 0 0 0", ""])}"` : m))],
    ["self-component", () => x.replace(/<object id="(\d+)"([^>]*)>/, (m, id, rest) => `<object id="${id}"${rest}><components><component objectid="${id}"/></components>`)],
    ["deep", () => { const n = 40; let o = ""; for (let k = 0; k < n; k++) o += `<object id="${900 + k}" type="model"><components><component objectid="${k ? 899 + k : 1}"/><component objectid="${k ? 899 + k : 1}"/></components></object>`; return x.replace("</resources>", o + "</resources>").replace(/<build>[\s\S]*<\/build>/, `<build><item objectid="${900 + n - 1}"/></build>`); }],
    ["cut-tag", () => { const at = x.indexOf("<", int(r, x.length)); return at < 0 ? x : x.slice(0, at) + x.slice(x.indexOf(">", at) + 1); }],
    ["comment", () => { const at = int(r, x.length); return x.slice(0, at) + pick(r, ["<!--", "<![CDATA[", "&amp;", "&#0;", "&undefined;", "<?xml?>", "]]>"]) + x.slice(at); }],
    ["no-build", () => x.replace(/<build>[\s\S]*<\/build>/, "")],
    ["truncate-xml", () => x.slice(0, int(r, x.length))],
    ["path", () => x.replace(/<component /g, (m) => (r() < 0.5 ? `<component p:path="${pick(r, ["/3D/missing.model", "/3D/3dmodel.model", "../../etc/passwd", ""])}" ` : m)).replace("<model ", '<model xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06" ')],
  ] as const;
  const [name, f] = pick(r, ops as any) as [string, () => string];
  x = f();
  return [name, zipSync({ ...files, [key]: strToU8(x) })];
}
function mutate(i: number, kinds: Seed["kind"][]): { seed: Seed; how: string; bytes: Uint8Array } {
  const r = rng(i);
  const pool = seeds.filter((s) => kinds.includes(s.kind) && (target !== "convert" || s.bytes.length < 150_000));
  const s = pool[int(r, pool.length)], other = pool[int(r, pool.length)];
  // (one case in ten is the file as it is: the baseline)
  if (r() < 0.1) return { seed: s, how: "as is", bytes: s.bytes };
  let how: string, bytes: Uint8Array;
  if (r() < 0.2 && target !== "convert") [how, bytes] = bytesMut(r, s.bytes, other.bytes);
  else if (s.kind === "stlb") [how, bytes] = stlbMut(r, s.bytes);
  else if (s.kind === "3mf") [how, bytes] = threeMfMut(r, s.bytes);
  else { const [h, t] = textMut(r, strFromU8(s.bytes), s.kind === "obj" ? "obj" : s.kind === "step" ? "step" : "stla"); how = h; bytes = strToU8(t); }
  // (a second mutation now and then)
  if (r() < 0.25 && s.kind === "stlb" && target !== "step") { const [h2, b2] = stlbMut(r, bytes.length >= 84 ? bytes : s.bytes); how += " + " + h2; bytes = b2; }
  return { seed: s, how, bytes };
}

// ---------------------------------------------------------------- the oracle: what counts as a problem
/** a refusal with a reason (a file that can't be read is said to be so), as opposed to the code falling over */
const clean = (e: any) => e instanceof MeshError || e instanceof StepUnsupported || (e instanceof Error && !(e instanceof TypeError) && !(e instanceof RangeError) && !(e instanceof ReferenceError) && !/RuntimeError|memory access|unreachable|is not a function|undefined|null/.test(`${e.constructor?.name} ${e.message}`) && e.message.length > 0);
const ext = (s: Seed) => (s.kind === "3mf" ? "3mf" : s.kind === "obj" ? "obj" : s.kind === "step" ? "step" : "stl");
const finite = (a: ArrayLike<number>) => { for (let k = 0; k < a.length; k++) if (!Number.isFinite(a[k])) return false; return true; };

async function runCase(i: number): Promise<{ outcome: string; detail?: string; ms: number; seed: string; how: string; bytes: Uint8Array; s: Seed }> {
  const kinds: Seed["kind"][] = target === "step" ? ["step"] : target === "convert" ? ["stlb", "stla", "3mf"] : ["stlb", "stla", "obj", "3mf"];
  appendFileSync(PROG, `${i} (making the case)\n`);
  const { seed: s, how, bytes } = mutate(i, kinds);
  appendFileSync(PROG, `${i} ${s.name} ${how}\n`);
  const t0 = Date.now();
  const done = (outcome: string, detail?: string) => ({ outcome, detail, ms: Date.now() - t0, seed: s.name, how, bytes, s });
  const name = s.name.replace(/\.3mf$/i, ".stl");
  try {
    if (target === "parse" || target === "prepare" || target === "convert") {
      const parts = s.kind === "3mf" ? read3MF(bytes).map((p) => p.stl) : [bytes];
      for (const p of parts) {
        const t = readTriangles(p, name);
        if (t.length % 9) return done("ragged", `${t.length} numbers`);
        if (!finite(t)) return done("nonfinite", "the reader passed on a coordinate that isn't a number");
        if (target === "prepare") {
          const pr = prepare(p, name);
          if (!finite(pr.topo.V)) return done("nonfinite-prepared");
          if (!(pr.meshVolume >= 0 || pr.meshVolume < 0)) return done("nan-volume");
        }
        if (target === "convert") {
          const r: any = await meshToSolid(p, name, { units: "mm" });
          if (r.kind === "solid") {
            let back: any;
            try { back = await K.importStep(r.step); } catch (e: any) { return done("unreadable", e?.message ?? String(e)); }
            const v = back.volume();
            back.delete?.();
            if (!(Math.abs(v) > 0)) return done("empty-solid", `volume ${v}`);
          } else if (r.kind !== "mesh") return done("bad-result", JSON.stringify(r).slice(0, 200));
        }
      }
      return done(Date.now() - t0 > (target === "parse" ? 2000 : target === "prepare" ? 30_000 : 90_000) ? "slow" : "ok");
    }
    // the STEP reader: the file's entities, then the solid made from them
    const text = new TextDecoder().decode(bytes);
    try { stepSolids(text); } catch (e: any) { if (!clean(e)) return done("parse-threw", `${e?.constructor?.name}: ${e?.message}`); return done("refused", `${e?.message}`.slice(0, 120)); }
    const shape = await K.importStep(bytes);
    const v = shape.volume();
    if (!Number.isFinite(v)) return done("nan-volume");
    return done(Date.now() - t0 > 20_000 ? "slow" : "ok");
  } catch (e: any) {
    return done(clean(e) ? "refused" : "threw", `${e?.constructor?.name}: ${String(e?.message ?? e).slice(0, 300)}`);
  }
}

const only = env.FUZZ_ONE ? [+env.FUZZ_ONE] : Array.from({ length: to - from }, (_, k) => from + k);
for (const i of only) {
  const r = await runCase(i);
  const bad = !["ok", "refused"].includes(r.outcome);
  appendFileSync(RES, JSON.stringify({ i, target, outcome: r.outcome, ms: r.ms, seed: r.seed, how: r.how, ...(r.detail ? { detail: r.detail } : {}) }) + "\n");
  if (bad || env.FUZZ_SAVEALL) writeFileSync(`${OUT}/${target}-${i}.${ext(r.s)}`, r.bytes);
  if (bad) console.log(`  ${target} #${i} ${r.outcome}: ${r.seed} ${r.how} — ${r.detail ?? ""}`);
}
