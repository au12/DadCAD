// Runs every tests/*.test.ts (engine and pure-logic tests) in Node through Vite's loader; exits 1 if any check fails.
// Usage: node tests/run.mjs [name-filter]
import { createServer } from "vite";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const filter = process.argv[2];
const files = readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".test.ts") && (!filter || f.includes(filter))).sort();
const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
let crashed = 0;
// (the corpus brings in some fifty real meshes: in a process of its own when the whole suite runs, so the memory the
// kernel grew to for them is given back — with it in, the suite passed 6 GB and was killed, v0.27)
const OWN = /^corpus\.test\.ts$/;
const own = { pass: 0, fail: 0, failures: [] };
// (marked so: held to exact answers no other kernel gets right, or about WASMLib itself. Run on OpenCascade they'd test OpenCascade)
const OURS = /^\/\/ @wasmlib\b/m, other = process.env.DADCAD_KERNEL && process.env.DADCAD_KERNEL !== "wasmlib";
for (const f of files) {
  if (other && OURS.test(readFileSync(new URL(f, import.meta.url), "utf8"))) { console.log(`\n${f}: for DadCAD's own kernel only`); continue; }
  if (!filter && OWN.test(f)) {
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), f], { encoding: "utf8", maxBuffer: 1 << 28 });
    // (its Vite server finds the HMR port taken by this one's and says so on stderr: nothing to do with the tests)
    const out = r.stdout ?? "", err = (r.stderr ?? "").split("\n").filter((l) => l && !/WebSocket server error/.test(l)).join("\n");
    if (err) console.log(err);
    const m = /\n(\d+) passed, (\d+) failed(?::\n([\s\S]*))?\s*$/.exec(out);
    process.stdout.write(m ? out.slice(0, m.index + 1) : out);
    if (m) { own.pass += +m[1]; own.fail += +m[2]; if (m[3]) own.failures.push(...m[3].split("\n").map((x) => x.trim()).filter(Boolean)); }
    else { crashed++; console.log(`  FAIL ${f} crashed in its own process (${r.signal ?? r.status})`); }
    continue;
  }
  console.log(`\n${f}`);
  const t0 = Date.now();
  try { await server.ssrLoadModule(`/tests/${f}`); }
  catch (e) { crashed++; console.log(`  FAIL ${f} crashed — ${e?.stack ?? e}`); }
  console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
await server.close();
const T0 = globalThis.__dadcadTests ?? { pass: 0, fail: 0, failures: [] };
const T = { pass: T0.pass + own.pass, fail: T0.fail + own.fail, failures: [...own.failures, ...T0.failures] };
console.log(`\n${T.pass} passed, ${T.fail + crashed} failed${T.failures.length ? ":\n  " + T.failures.join("\n  ") : ""}`);
process.exit(T.fail + crashed ? 1 : 0);
