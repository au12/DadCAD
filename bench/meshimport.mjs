// Runs the mesh import benchmark (bench/meshimport.bench.ts) on tests/fixtures/mesh in Node through Vite's loader.
// Usage: node bench/meshimport.mjs [file-filter]   (PROF=1 adds stage timings)
import { createServer } from "vite";
if (process.argv[2]) process.env.M2S_FILTER = process.argv[2];
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/bench/meshimport.bench.ts"); }
catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close();
