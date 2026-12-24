// Every call into the kernel written down, to be made again natively under a memory checker (WASMLib's
// tools/native/player.cpp says how, and what the format is). In WebAssembly a call that reads freed memory usually gets
// away with it, and what comes of it shows somewhere else, or as a crash nothing can be told from.
//
//   TEST=dependable OUT=/tmp/calls.txt node bench/run-ts.mjs bench/record.ts     the calls of a test file
//   FILE=part.stl   OUT=/tmp/calls.txt node bench/run-ts.mjs bench/record.ts     …of bringing a mesh in, steps and all
//   then, in WASMLib: tools/native/build.sh player -fsanitize=address && build-asan/player /tmp/calls.txt
import { closeSync, openSync, readFileSync, writeSync } from "node:fs";
import { build, withWasmlib } from "../tests/lib";
import { wasmlibModule } from "../src/kernel/geom/wasmlib/index";
import { meshToSolid } from "../src/mesh2solid/pipeline";
import { meshAsRead } from "../src/io/meshunits";
import { read3MF } from "../src/io/export";

const { TEST, FILE, OUT = "/tmp/calls.txt" } = process.env;
if (!TEST === !FILE) throw new Error("TEST=<name of a test file> or FILE=<an STL, OBJ or 3MF>");
await build([]); // (starts the kernel)
const W: any = wasmlibModule(), fd = openSync(OUT, "w"), known = new Map<number, number>();
let next = 1, calls = 0, buf = "";
/** could it be a handle? They're addresses: whole, a multiple of four, past the first page */
const handle = (x: number) => Number.isInteger(x) && x >= 65536 && x % 4 === 0;
const plain = (a: any): any =>
  typeof a === "number" ? (handle(a) && known.has(a) ? { $: known.get(a) } : Number.isFinite(a) ? a : { x: String(a) })
  : typeof a === "string" || typeof a === "boolean" || a == null ? a ?? null
  : ArrayBuffer.isView(a) ? Array.from(a as any)
  : Array.isArray(a) ? a.map(plain)
  : Object.fromEntries(Object.entries(a).map(([k, v]) => [k, plain(v)]));
/** where in an answer handles are (every number that could be one: the player leaves out calls that name one that wasn't) */
function found(r: any, path: string, out: [string, number][], depth = 0) {
  if (typeof r === "number") { if (handle(r)) { known.set(r, next); out.push([path, next++]); } }
  else if (r && typeof r === "object" && depth < 3 && !ArrayBuffer.isView(r)) for (const [k, v] of Object.entries(r)) found(v, path ? `${path}.${k}` : k, out, depth + 1);
}
const RUNTIME = /^(ready|print|printErr|locateFile|inspect|init|addRunDependency|removeRunDependency)$/;
for (const name of Object.keys(W).filter((k) => typeof W[k] === "function" && /^(SmApi|[a-z][A-Za-z]+$)/.test(k) && !RUNTIME.test(k))) {
  const f = W[name];
  W[name] = (...a: any[]) => {
    const args = JSON.stringify(a.map(plain)), out: [string, number][] = [];
    let threw = 0;
    try { const r = f(...a); found(r, "", out); return r; }
    catch (e) { threw = 1; throw e; }
    finally {
      buf += `${name}\t${threw}\t${args}\t${JSON.stringify(out)}\n`; calls++;
      if (name === "destroy") known.delete(a[0]);
      if (buf.length > 1 << 20) { writeSync(fd, buf); buf = ""; }
    }
  };
}
try {
  if (TEST) await import(`../tests/${TEST}.test.ts`);
  else {
    const bytes = new Uint8Array(readFileSync(FILE!)), name = FILE!.split("/").pop()!;
    let stl = bytes;
    if (/\.3mf$/i.test(name)) stl = read3MF(bytes)[0].stl;
    else { const m = meshAsRead(bytes, name); stl = m.bytes(m.choices[m.pick].scale); }
    const r = await withWasmlib(() => meshToSolid(stl, name.replace(/\.(3mf|obj)$/i, ".stl"), { units: "mm" }));
    console.log(r.kind === "solid" ? `a solid, ${r.steps.length} steps${r.tree ? ", as sketches" : ""}` : `a mesh: ${r.reason}`);
  }
} catch (e: any) { console.log("ended early:", e.message); }
writeSync(fd, buf); closeSync(fd);
console.log(`${calls} calls recorded in ${OUT}`);
