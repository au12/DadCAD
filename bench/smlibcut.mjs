// Runs the SMLib-cut mesh import check (bench/smlibcut.bench.ts) in Node through Vite's loader.
// Usage: node bench/smlibcut.mjs
import { createServer } from "vite";
if (process.argv[2]) process.env.M2S_FILTER = process.argv[2];
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/bench/smlibcut.bench.ts"); }
catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close();
