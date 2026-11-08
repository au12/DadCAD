// Runs the kernel benchmark (bench/kernels.bench.ts) in Node through Vite's loader, as the tests run.
// Usage: node bench/run.mjs [--runs N] [scenario-filter]   (writes bench/results.json and prints a table)
import { createServer } from "vite";
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/bench/kernels.bench.ts"); }
catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close();
