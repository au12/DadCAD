// Runs every tests/*.test.ts (engine and pure-logic tests) in Node through Vite's loader; exits 1 if any check fails.
// Usage: node tests/run.mjs [name-filter]
import { createServer } from "vite";
import { readdirSync } from "node:fs";
const filter = process.argv[2];
const files = readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".test.ts") && (!filter || f.includes(filter))).sort();
const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
let crashed = 0;
for (const f of files) {
  console.log(`\n${f}`);
  const t0 = Date.now();
  try { await server.ssrLoadModule(`/tests/${f}`); }
  catch (e) { crashed++; console.log(`  FAIL ${f} crashed — ${e?.stack ?? e}`); }
  console.log(`  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
}
await server.close();
const T = globalThis.__dadcadTests ?? { pass: 0, fail: 0, failures: [] };
console.log(`\n${T.pass} passed, ${T.fail + crashed} failed${T.failures.length ? ":\n  " + T.failures.join("\n  ") : ""}`);
process.exit(T.fail + crashed ? 1 : 0);
