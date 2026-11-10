// dev aid: node bench/regions.mjs <file>  → the regions mesh import finds, as JSON (options: bench/regions.dump.ts)
import { createServer } from "vite";
process.env.M2S_FILE = process.argv[2];
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/bench/regions.dump.ts"); } catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close();
