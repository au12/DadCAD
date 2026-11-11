// Lists a STEP file's faces (bench/faces.bench.ts) through Vite's loader.
// Usage: node bench/faces.mjs <file.step>
import { createServer } from "vite";
if (process.argv[2]) process.env.M2S_FILTER = process.argv[2];
process.env.STEPF = process.argv[2];
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/bench/faces.bench.ts"); }
catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close();
