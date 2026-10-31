// DadCAD server: static files + a tiny project store. Zero dependencies.
import http from "node:http";
import crypto from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DIST = path.resolve(process.env.DIST_DIR || path.join(__dirname, "..", "dist"));
const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, "..", "data"));
const PROJECTS = path.join(DATA, "projects");
const TRASH = path.join(DATA, "trash");
const SHARES = path.join(DATA, "shares.json");
const MAX_BODY = Number(process.env.MAX_UPLOAD_MB || 64) * 1024 * 1024;
const USER = process.env.BASIC_AUTH_USER || "";
const PASS = process.env.BASIC_AUTH_PASS || "";
const VERSION = JSON.parse(await fs.readFile(path.join(__dirname, "..", "package.json"), "utf8")).version;

await fs.mkdir(PROJECTS, { recursive: true });
await fs.mkdir(TRASH, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".webmanifest": "application/manifest+json",
  ".wasm": "application/wasm", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".txt": "text/plain; charset=utf-8",
};
const ID = /^[\w-]{1,80}$/;
const TOKEN = /^[\w-]{16,64}$/;

// share links: token → project. The link always shows the latest saved version; revoking deletes the token.
async function readShares() { try { return JSON.parse(await fs.readFile(SHARES, "utf8")); } catch { return {}; } }
async function writeShares(all) { const tmp = `${SHARES}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`; await fs.writeFile(tmp, JSON.stringify(all, null, 1)); await fs.rename(tmp, SHARES); }

function send(res, code, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json" : "text/plain; charset=utf-8", ...headers });
  res.end(data);
}

function authorized(req) {
  if (!USER) return true;
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  const [u, p] = Buffer.from(h.slice(6), "base64").toString().split(":");
  return u === USER && p === PASS;
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error("Project too large"), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function api(req, res, url) {
  const parts = url.pathname.replace(/^.*?\/api\//, "").split("/").filter(Boolean);
  if (parts[0] === "health") return send(res, 200, { ok: true, version: VERSION });
  if (parts[0] === "shared") {
    // public, read-only: the viewer page fetches the shared part here
    if (req.method !== "GET") return send(res, 405, { error: "Method not allowed" });
    const token = parts[1];
    if (!token || !TOKEN.test(token)) return send(res, 404, { error: "Not found" });
    const share = (await readShares())[token];
    if (!share) return send(res, 404, { error: "This link was turned off" });
    try {
      const doc = JSON.parse(await fs.readFile(path.join(PROJECTS, `${share.project}.dadcad`), "utf8"));
      return send(res, 200, doc, { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" });
    } catch { return send(res, 404, { error: "The shared part no longer exists" }); }
  }
  if (!authorized(req)) return send(res, 401, { error: "Authentication required" }, { "WWW-Authenticate": 'Basic realm="DadCAD"' });
  if (parts[0] !== "projects") return send(res, 404, { error: "Not found" });
  const id = parts[1];
  if (!id) {
    if (req.method !== "GET") return send(res, 405, { error: "Method not allowed" });
    const out = [];
    for (const f of await fs.readdir(PROJECTS)) {
      if (!f.endsWith(".dadcad")) continue;
      try {
        const doc = JSON.parse(await fs.readFile(path.join(PROJECTS, f), "utf8"));
        out.push({ id: doc.id, name: doc.name, modified: doc.modified, thumbnail: doc.thumbnail });
      } catch { /* skip unreadable */ }
    }
    out.sort((a, b) => b.modified - a.modified);
    return send(res, 200, out);
  }
  if (!ID.test(id)) return send(res, 400, { error: "Bad id" });
  const file = path.join(PROJECTS, `${id}.dadcad`);
  if (parts[2] === "share") {
    const all = await readShares();
    const mine = Object.entries(all).filter(([, v]) => v.project === id).map(([k]) => k);
    if (req.method === "GET") return send(res, 200, { token: mine[0] ?? null });
    if (req.method === "POST") {
      try { await fs.access(file); } catch { return send(res, 404, { error: "Save the part to the server first" }); }
      if (mine.length) return send(res, 200, { token: mine[0] });
      const token = crypto.randomBytes(16).toString("base64url");
      all[token] = { project: id, created: Date.now() };
      await writeShares(all);
      return send(res, 200, { token });
    }
    if (req.method === "DELETE") {
      for (const k of mine) delete all[k];
      await writeShares(all);
      return send(res, 200, { ok: true, removed: mine.length });
    }
    return send(res, 405, { error: "Method not allowed" });
  }
  if (req.method === "GET") {
    try { return send(res, 200, await fs.readFile(file), { "Content-Type": "application/json", "Cache-Control": "no-store" }); }
    catch { return send(res, 404, { error: "Not found" }); }
  }
  if (req.method === "PUT") {
    let body;
    try { body = await readBody(req); } catch (e) { return send(res, e.code || 400, { error: e.message }); }
    let doc;
    try { doc = JSON.parse(body.toString("utf8")); } catch { return send(res, 400, { error: "Invalid JSON" }); }
    if (doc?.format !== "dadcad" || doc.id !== id) return send(res, 400, { error: "Not a DadCAD project" });
    // last write wins, but never let an older copy overwrite a newer one
    try {
      const cur = JSON.parse(await fs.readFile(file, "utf8"));
      if (cur.modified > doc.modified) return send(res, 409, { error: "Server copy is newer", modified: cur.modified });
    } catch { /* new project */ }
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`; // unique: two saves can race
    await fs.writeFile(tmp, body);
    await fs.rename(tmp, file);
    return send(res, 200, { ok: true });
  }
  if (req.method === "DELETE") {
    try { await fs.rename(file, path.join(TRASH, `${id}-${Date.now()}.dadcad`)); } catch { /* already gone */ }
    // a deleted part can't stay shared
    const all = await readShares(); let changed = false;
    for (const [k, v] of Object.entries(all)) if (v.project === id) { delete all[k]; changed = true; }
    if (changed) await writeShares(all);
    return send(res, 200, { ok: true });
  }
  return send(res, 405, { error: "Method not allowed" });
}

async function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith("/")) rel += "index.html";
  let file = path.join(DIST, path.normalize(rel).replace(/^(\.\.[/\\])+/, ""));
  if (!file.startsWith(DIST)) return send(res, 403, "Forbidden");
  let stat;
  try { stat = await fs.stat(file); if (stat.isDirectory()) { file = path.join(file, "index.html"); stat = await fs.stat(file); } }
  catch {
    // SPA fallback for unknown routes without an extension
    if (path.extname(rel)) return send(res, 404, "Not found");
    file = path.join(DIST, "index.html"); stat = await fs.stat(file);
  }
  const ext = path.extname(file);
  const headers = { "Content-Type": MIME[ext] || "application/octet-stream", "X-Content-Type-Options": "nosniff" };
  const base = path.basename(file);
  if (base === "index.html" || base === "sw.js" || base.startsWith("workbox-") || ext === ".webmanifest") headers["Cache-Control"] = "no-cache";
  else if (rel.includes("/assets/")) headers["Cache-Control"] = "public, max-age=31536000, immutable";
  else headers["Cache-Control"] = "public, max-age=3600";
  // pre-compressed variants produced at build time
  const ae = String(req.headers["accept-encoding"] || "");
  for (const [enc, suf] of [["br", ".br"], ["gzip", ".gz"]]) {
    if (!ae.includes(enc)) continue;
    try {
      const s2 = await fs.stat(file + suf);
      headers["Content-Encoding"] = enc; headers["Content-Length"] = s2.size; headers.Vary = "Accept-Encoding";
      res.writeHead(200, headers);
      if (req.method === "HEAD") return res.end();
      return createReadStream(file + suf).pipe(res);
    } catch { /* no variant */ }
  }
  headers["Content-Length"] = stat.size;
  res.writeHead(200, headers);
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    // the API checks auth itself (shared links are public); static app files are public so a shared link opens
    // without a password, but the app shell itself still asks for one unless it is opening a shared link
    if (url.pathname.includes("/api/")) return await api(req, res, url);
    const isAsset = !!path.extname(url.pathname) && !url.pathname.endsWith(".html");
    if (!isAsset && !url.searchParams.has("share") && !authorized(req)) return send(res, 401, "Authentication required", { "WWW-Authenticate": 'Basic realm="DadCAD"' });
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "Method not allowed");
    return await serveStatic(req, res, url);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: "Server error" });
  }
});
server.listen(PORT, () => console.log(`DadCAD ${VERSION} listening on :${PORT} (data: ${DATA})`));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
