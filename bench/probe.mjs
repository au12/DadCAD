// dev aid: node bench/probe.mjs <solid.step> <steps.json> [each]  — see bench/probe.bench.ts
import { createServer } from "vite";
process.env.PROBE_STEP = process.argv[2]; process.env.PROBE_STEPS = process.argv[3]; if (process.argv[4] === "each") process.env.PROBE_EACH = "1"; if (process.argv[4] === "prefix") process.env.PROBE_PREFIX = "1";
const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
try { await server.ssrLoadModule("/bench/probe.bench.ts"); } catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
await server.close();
