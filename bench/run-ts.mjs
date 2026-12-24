import { createServer } from "vite";
const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/" + process.argv[2]); } catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close(); process.exit(process.exitCode ?? 0);
