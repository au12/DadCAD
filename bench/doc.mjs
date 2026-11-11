// Evaluates a saved .dadcad project in Node (bench/doc.bench.ts) through Vite's loader.
// Usage: node bench/doc.mjs <file.dadcad>
import { createServer } from "vite";
if (process.argv[2]) process.env.M2S_FILTER = process.argv[2];
process.env.DOCF = process.argv[2];
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/bench/doc.bench.ts"); }
catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close();
