// Build step: write .br and .gz next to every compressible file in dist/ (the WASM kernel shrinks ~4x).
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
const br = promisify(zlib.brotliCompress), gz = promisify(zlib.gzip);
const dir = path.resolve(process.argv[2] || "dist");
const exts = new Set([".js", ".css", ".html", ".wasm", ".json", ".webmanifest", ".svg", ".ttf"]);
async function walk(d) {
  for (const e of await fs.readdir(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { await walk(p); continue; }
    if (!exts.has(path.extname(p))) continue;
    const buf = await fs.readFile(p);
    if (buf.length < 1024) continue;
    const q = buf.length > 4e6 ? 9 : 11;
    await fs.writeFile(p + ".br", await br(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: q, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }));
    await fs.writeFile(p + ".gz", await gz(buf, { level: 9 }));
  }
}
await walk(dir);
console.log("precompressed", dir);
