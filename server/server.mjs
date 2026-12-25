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
const DEVICES = path.join(DATA, "devices.json");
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

// The iPhone and Android apps that were connected: each has a token of its own (only its hash is kept here), so a lost phone
// can be signed out without changing the password for everything else.
let DEV = null, devSaved = 0;
const hashed = (t) => crypto.createHash("sha256").update(t).digest("hex");
async function devices() { if (!DEV) { try { DEV = JSON.parse(await fs.readFile(DEVICES, "utf8")); } catch { DEV = {}; } } return DEV; }
async function writeDevices() { devSaved = Date.now(); const tmp = `${DEVICES}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`; await fs.writeFile(tmp, JSON.stringify(DEV, null, 1), { mode: 0o600 }); await fs.rename(tmp, DEVICES); }
/** the device a request comes from, by its token */
async function deviceOf(req) {
  const h = req.headers.authorization || ""; if (!h.startsWith("Bearer ")) return null;
  const x = hashed(h.slice(7).trim()), id = Object.entries(await devices()).find(([, d]) => same(d.hash, x))?.[0]; if (!id) return null;
  DEV[id].seen = Date.now(); if (Date.now() - devSaved > 3600e3) await writeDevices();
  return id;
}
// (wrong passwords: ten in five minutes, then a pause for whoever is trying)
const WRONG = [];
const tooMany = () => { while (WRONG.length && Date.now() - WRONG[0] > 300e3) WRONG.shift(); return WRONG.length >= 10; };

// What the parts list needs from a project file (id, name, version, thumbnail), kept while the file is unchanged: a part
// with printed versions and imported files can be megabytes, and the list (and every save's version check) read them all.
const SUMMARY = new Map();
function remember(file, doc, st) {
  const s = { id: doc.id, name: doc.name, modified: doc.modified, thumbnail: doc.thumbnail };
  SUMMARY.set(file, { mtimeMs: st.mtimeMs, size: st.size, s });
  return s;
}
async function summary(file) {
  const st = await fs.stat(file);
  const hit = SUMMARY.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.s;
  return remember(file, JSON.parse(await fs.readFile(file, "utf8")), st);
}

function send(res, code, body, headers = {}) {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": typeof body === "object" && !Buffer.isBuffer(body) ? "application/json" : "text/plain; charset=utf-8", ...headers });
  res.end(data);
}

/** run `fn` after whatever's already running for `key` (one save of a part at a time) */
const QUEUES = new Map();
function serial(key, fn) {
  const run = (QUEUES.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  QUEUES.set(key, tail);
  tail.then(() => { if (QUEUES.get(key) === tail) QUEUES.delete(key); });
  return run;
}

/** same text, compared in constant time */
function same(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function authorized(req) {
  if (!USER) return true;
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  // user:password — only the first colon splits them (a password may have colons of its own)
  const s = Buffer.from(h.slice(6), "base64").toString(), i = s.indexOf(":");
  return i >= 0 && same(s.slice(0, i), USER) && same(s.slice(i + 1), PASS);
}

/** by the password, or as a phone or tablet that was connected */
async function allowed(req) { return authorized(req) || !!(await deviceOf(req)); }

async function readBody(req, most = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > most) { reject(Object.assign(new Error("Project too large"), { code: 413 })); req.destroy(); } else chunks.push(c); });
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
  if (parts[0] === "devices") return deviceApi(req, res, parts);
  // (an app shows its own message, not the browser's password box)
  if (!(await allowed(req))) return send(res, 401, { error: "Authentication required" }, req.headers["x-dadcad-app"] || String(req.headers.authorization || "").startsWith("Bearer ") ? {} : { "WWW-Authenticate": 'Basic realm="DadCAD"' });
  if (parts[0] !== "projects") return send(res, 404, { error: "Not found" });
  const id = parts[1];
  if (!id) {
    if (req.method !== "GET") return send(res, 405, { error: "Method not allowed" });
    const out = [];
    for (const f of await fs.readdir(PROJECTS)) {
      if (!f.endsWith(".dadcad")) continue;
      try { out.push(await summary(path.join(PROJECTS, f))); } catch { /* skip unreadable */ }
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
    // ?meta=1: just which version the server has (a device back from the background asks before it carries on)
    if (url.searchParams.has("meta")) {
      try { const s = await summary(file); return send(res, 200, { id: s.id, name: s.name, modified: s.modified }, { "Cache-Control": "no-store" }); }
      catch { return send(res, 404, { error: "Not found" }); }
    }
    try { return send(res, 200, await fs.readFile(file), { "Content-Type": "application/json", "Cache-Control": "no-store" }); }
    catch { return send(res, 404, { error: "Not found" }); }
  }
  if (req.method === "PUT") {
    let body;
    try { body = await readBody(req); } catch (e) { return send(res, e.code || 400, { error: e.message }); }
    let doc;
    try { doc = JSON.parse(body.toString("utf8")); } catch { return send(res, 400, { error: "Invalid JSON" }); }
    if (doc?.format !== "dadcad" || doc.id !== id) return send(res, 400, { error: "Not a DadCAD project" });
    // X-DadCAD-Base: the version this copy was made from. Another device saved since then (and this isn't the same save
    // again): both changed it — say so rather than throw the other device's work away. Without it (an older app), last
    // write wins, but an older copy never overwrites a newer one. X-DadCAD-Force: the person chose to keep this copy.
    const baseH = req.headers["x-dadcad-base"], base = baseH === undefined ? NaN : Number(baseH), force = req.headers["x-dadcad-force"] === "1";
    // (one save of a part at a time: two devices saving at once both checked against the version from before either)
    return serial(id, async () => {
      if (!force) {
        let cur = null;
        try { cur = await summary(file); } catch { /* new project */ }
        if (cur && Number.isFinite(base)) {
          if (cur.modified !== base && cur.modified !== doc.modified) return send(res, 409, { error: "Changed on another device", conflict: true, modified: cur.modified });
        } else if (cur && cur.modified > doc.modified) return send(res, 409, { error: "Server copy is newer", modified: cur.modified });
      }
      const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`; // unique: two saves can race
      await fs.writeFile(tmp, body);
      await fs.rename(tmp, file);
      remember(file, doc, await fs.stat(file));
      return send(res, 200, { ok: true, modified: doc.modified });
    });
  }
  if (req.method === "DELETE") {
    try { await fs.rename(file, path.join(TRASH, `${id}-${Date.now()}.dadcad`)); } catch { /* already gone */ }
    SUMMARY.delete(file);
    // a deleted part can't stay shared
    const all = await readShares(); let changed = false;
    for (const [k, v] of Object.entries(all)) if (v.project === id) { delete all[k]; changed = true; }
    if (changed) await writeShares(all);
    return send(res, 200, { ok: true });
  }
  return send(res, 405, { error: "Method not allowed" });
}

/** connecting an app (POST, with the password if there is one), what's connected (GET), signing one out (DELETE; "me" is the one asking) */
async function deviceApi(req, res, parts) {
  if (req.method === "POST" && !parts[1]) {
    // (a web page from somewhere else can't send this header without being let: it could fill the list of a server with no password)
    if (!req.headers["x-dadcad-app"]) return send(res, 400, { error: "Only an app can be connected (X-DadCAD-App is missing)" });
    if (tooMany()) return send(res, 429, { error: "Too many wrong passwords. Try again in five minutes." });
    if (!authorized(req)) { if (req.headers.authorization) WRONG.push(Date.now()); return send(res, 401, { error: req.headers.authorization ? "Wrong user name or password" : "This server asks for a password", password: true }); }
    let name = ""; try { name = String(JSON.parse((await readBody(req, 4096)).toString("utf8")).name ?? ""); } catch { return send(res, 400, { error: "Invalid JSON" }); }
    const all = await devices(); if (Object.keys(all).length >= 200) return send(res, 409, { error: "Too many devices are connected. Sign some out first." });
    const id = crypto.randomBytes(6).toString("hex"), token = crypto.randomBytes(32).toString("base64url");
    all[id] = { name: name.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60) || "A phone or tablet", hash: hashed(token), created: Date.now(), seen: Date.now() };
    await writeDevices(); return send(res, 200, { id, token }, { "Cache-Control": "no-store" });
  }
  const me = await deviceOf(req); if (!me && !authorized(req)) return send(res, 401, { error: "Authentication required" });
  const all = await devices();
  if (req.method === "GET" && !parts[1]) return send(res, 200, Object.entries(all).map(([id, d]) => ({ id, name: d.name, created: d.created, seen: d.seen, me: id === me })).sort((a, b) => b.seen - a.seen), { "Cache-Control": "no-store" });
  if (req.method === "DELETE" && parts[1]) { const id = parts[1] === "me" ? me : parts[1]; if (!id || !Object.hasOwn(all, id)) return send(res, 404, { error: "Not found" }); delete all[id]; await writeDevices(); return send(res, 200, { ok: true }); }
  return send(res, 405, { error: "Method not allowed" });
}

async function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { return send(res, 400, "Bad request"); }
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
