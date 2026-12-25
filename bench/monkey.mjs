// The app used at random: taps, drags, keys and typed sizes anywhere on the page, by the thousand.
// What has to hold, whatever was pressed: nothing on the console, the shape engine comes to rest, nothing piles up in the page
// or on the graphics card, ten steps back and ten forward give the same part, and the part on the screen, built up change by change,
// is the one a fresh page builds from the same steps.
//   node bench/monkey.mjs [url]     (DadCAD served at the url, default http://localhost:3000/)
//   N=1500 actions, SEED=1, PHONE=1 for a phone (PHONE=side: on its side), SAY=1 to print each action, CHROME=path to a browser
import { chromium } from "playwright";
import { writeFileSync } from "node:fs";
import { execSync } from "node:child_process";
const url = process.argv[2] || "http://localhost:3000/", e = process.env, N = +(e.N ?? 1500), phone = !!e.PHONE;
let s = +(e.SEED ?? 1) * 7919 + 11;
const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }, pick = (l) => l[Math.floor(rnd() * l.length)], int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const browser = await chromium.launch({ ...(e.CHROME ? { executablePath: e.CHROME } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const ctx = await browser.newContext(phone ? { viewport: e.PHONE === "side" ? { width: 844, height: 390 } : { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage(), errors = [], log = [];
page.on("pageerror", (x) => errors.push(`${log.length}: ${x.message}\n${(x.stack ?? "").split("\n").slice(1, 5).join("\n")}`));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|WebGL|GPU stall/.test(m.text())) errors.push(`${log.length}: console: ${m.text().slice(0, 300)}`); if (/the kernel stopped/.test(m.text())) void keep("the kernel stopped"); });
page.on("dialog", (d) => d.dismiss().catch(() => {}));
page.on("filechooser", () => {});
page.on("popup", (p) => p.close().catch(() => {}));
const ready = () => page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
await page.goto(url); await ready();
await page.evaluate(() => window.dadcad.newProject()); await page.waitForTimeout(500);
// (what the engine was last asked for, to look at when it falls or never answers)
await page.evaluate(() => { const k = window.dadcad.kernel, f = k.call.bind(k); window.sent = []; k.call = (...a) => { try { window.sent.push(JSON.stringify(a)); } catch { /* not that one */ } if (window.sent.length > 8) window.sent.shift(); return f(...a); }; });
const keep = async (why) => { const f = `${e.OUT ?? "/tmp/monkey"}-asked-${log.length}.json`; try { writeFileSync(f, JSON.stringify(await page.evaluate(() => window.sent.map((x) => JSON.parse(x))))); errors.push(`${why}: what it was asked is in ${f}`); } catch { /* the page is gone */ } };
const { width: W, height: H } = page.viewportSize();
// (a part to begin with, so that there's something to press on)
const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] };
await page.evaluate((XY) => {
  const a = window.dadcad, p = (id, name, shape, params, at, op, targets) => ({ id, name, type: "primitive", shape, params, plane: XY, offset: at.map(String), rotate: "0", centered: false, op, targets });
  a.doc.features.push(p("b", "Block", "box", { width: "40", depth: "30", height: "12" }, [0, 0, 0], "new", []), p("h", "Bore", "cylinder", { diameter: "8", height: "30" }, [6, 0, -5], "cut", ["b"]));
  a.commit("part");
}, XY);
const settled = async (what) => {
  const ok = await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: +(e.WAIT ?? 90) * 1000 }).then(() => true, () => false);
  if (!ok) { errors.push(`${log.length}: the engine didn't come to rest after ${what}`); await keep("no answer"); }
  return ok;
};
await settled("the first part");
const bodies = () => page.evaluate(async () => { const a = window.dadcad, out = {}; for (const id of a.bodyIds().sort()) { try { const p = await a.kernel.properties([id], 1.24); out[id] = [p.volume, p.area ?? 0]; } catch (x) { out[id] = [String(x.message ?? x).slice(0, 60), 0]; } } return out; });
const weight = () => page.evaluate(() => ({ nodes: document.querySelectorAll("*").length, geometries: window.dadcad.vp?.renderer?.info?.memory?.geometries ?? 0, features: window.dadcad.doc.features.length }));
/** the buttons that show, but for those that leave the part (another project, a file, the web) */
const buttons = (within = "") => page.evaluate((within) => [...document.querySelectorAll(["button", "[role=button]", ".chip", ".row", "select", "input[type=checkbox]", "input[type=range]"].map((q) => within + " " + q).join(", "))].map((b) => { const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height, t: (b.getAttribute("aria-label") || b.title || b.textContent || "").trim().slice(0, 40) }; })
  .filter((b) => b.w > 4 && b.h > 4 && b.x > 0 && b.y > 0 && b.x < innerWidth && b.y < innerHeight && !/new project|open|delete (part|project)|import|reload|update|github|photo|picture|erase|reset|clear|sync|server|full ?screen|share|print|download|export|save/i.test(b.t)), within);
/** what's going on: the tool or sketch that's open, a tray to choose from, and where the part is on the screen */
const now = () => page.evaluate((die) => {
  const a = window.dadcad, V = a.vp, shown = (q) => [...document.querySelectorAll(q)].some((x) => x.getBoundingClientRect().height > 4 && getComputedStyle(x).visibility !== "hidden"), pts = [];
  try { const f = a.lastResult?.bodies ?? []; for (const b of f) { const q = b.vertices, at = V.el?.getBoundingClientRect?.() ?? { x: 0, y: 0 }; for (let i = 0; i < 12; i++) { const k = 3 * Math.floor(((die * (i + 1) * 7919) % 1) * (q.length / 3)), p = V.worldToScreen([q[k], q[k + 1], q[k + 2]]); pts.push([p[0] + at.x, p[1] + at.y]); } } } catch { /* nothing to aim at */ }
  return { mode: a.mode, tray: shown(".tray .tray-btn"), modal: shown(".modal"), pts };
}, rnd());
const press = async (b) => { await (phone ? page.touchscreen.tap(b.x, b.y) : page.mouse.click(b.x, b.y)); return `press "${b.t}"`; };
const tap = async (x, y) => { if (phone) await page.touchscreen.tap(x, y); else if (rnd() < 0.08) await page.mouse.dblclick(x, y); else await page.mouse.click(x, y, { button: rnd() < 0.05 ? "right" : "left" }); return `tap ${Math.round(x)},${Math.round(y)}`; };
const drag = async (x, y) => { const n = int(2, 6); await page.mouse.move(x, y); await page.mouse.down({ button: pick(["left", "left", "left", "left", "right", "middle"]) }); for (let i = 0; i < n; i++) await page.mouse.move(x + int(-90, 90), y + int(-90, 90)); for (const b of ["left", "right", "middle"]) await page.mouse.up({ button: b }); return `drag from ${Math.round(x)},${Math.round(y)}`; };
const type = async () => { const t = pick(["5", "12", "2.5", "1", "3", "0", "-3", "30", "0.2", "1/4in", "abc", "10+2"]); await page.keyboard.type(t); await page.keyboard.press(pick(["Enter", "Enter", "Enter", "Tab", "Escape"])); return `type ${t}`; };
const act = async () => {
  const n = await now();
  // nothing left to press on: another block or rod
  if (n.mode === "model" && !n.pts.length && rnd() < 0.3) { await page.evaluate(([XY, id, w, h, x, rod]) => { const a = window.dadcad; a.doc.features.push({ id, name: id, type: "primitive", shape: rod ? "cylinder" : "box", params: rod ? { diameter: String(w), height: String(h) } : { width: String(w), depth: String(w + 5), height: String(h) }, plane: XY, offset: [String(x), "0", "0"], rotate: "0", centered: false, op: "new", targets: [] }); a.commit(id); }, [XY, `r${log.length}`, int(10, 40), int(5, 25), int(-20, 20), rnd() < 0.4]); return "another block"; }
  const k = rnd(), spot = () => { if (n.pts.length && rnd() < 0.8) { const [x, y] = pick(n.pts); return [Math.min(W - 6, Math.max(6, x + int(-6, 6))), Math.min(H - 6, Math.max(56, y + int(-6, 6)))]; } return [int(8, W - 8), int(60, H - 8)]; };
  // a tray's open: most of the time something in it
  if (n.tray && k < 0.6) { const l = await buttons(".tray"); if (l.length) return press(pick(l)); }
  if (n.mode === "feature") {
    if (k < 0.3) return tap(...spot());
    if (k < 0.45) return type();
    if (k < 0.62) { await page.keyboard.press("Enter"); return "key Enter"; }
    if (k < 0.74 && !phone) return drag(...spot());
  } else if (n.mode === "sketch") {
    if (k < 0.5) return tap(int(W * 0.2, W * 0.8), int(H * 0.2, H * 0.75));
    if (k < 0.6) return type();
    if (k < 0.66 && !phone) return drag(int(W * 0.2, W * 0.8), int(H * 0.2, H * 0.75));
    if (k < 0.7) { const f = (await buttons()).find((b) => /finish|done|confirm/i.test(b.t)); if (f) return press(f); }
  } else if (n.pts.length && k < 0.2) {
    // the way it's meant to be used: something picked, a tool, a size, done
    const said = [await tap(...spot())]; await page.waitForTimeout(60);
    const key = pick(["f", "f", "e", "q", "q", "c", "h", "k", "t"]); await page.keyboard.press(key); await page.waitForTimeout(int(50, 400)); said.push(key);
    if (rnd() < 0.5) said.push(await tap(...spot()));
    if (rnd() < 0.7) said.push(await type());
    await page.keyboard.press("Enter"); return said.join(", ") + ", Enter";
  } else if (k < 0.35) return tap(...spot());
  const j = rnd();
  if (j < 0.6) { const l = await buttons(); return l.length ? press(pick(l)) : "no buttons"; }
  if (j < 0.7) return tap(...spot());
  if (j < 0.78 && !phone) return drag(...spot());
  if (j < 0.84) return type();
  if (j < 0.97) { const key = pick(["Enter", "Enter", "Escape", "Tab", "Delete", "Control+z", "Control+y", "e", "f", "s", "h", "m", "p", "x", "l", "r", "c", "q", "k", "t", "d", "0", "7", " ", "ArrowUp", "ArrowLeft", "Control+a", "Control+d", "?"]); await page.keyboard.press(key); return `key ${key}`; }
  await page.waitForTimeout(int(50, 700)); return "wait";
};
/** what the page takes, the kernel's memory with it (MB; Linux) */
const taken = () => { try { return Math.round(Math.max(...execSync("ps -eo rss,args", { encoding: "utf8" }).split("\n").filter((l) => l.includes("--type=renderer")).map((l) => parseInt(l))) / 1024); } catch { return 0; } };
const start = await weight(); let most = start.geometries;
for (let i = 0; i < N; i++) {
  let what; try { what = await act(); } catch (x) { what = `(${String(x.message).split("\n")[0].slice(0, 100)})`; }
  log.push(what); if (e.SAY) console.log(i, what);
  if (i % 40 === 39) {
    if (!(await settled(what))) break;
    const w = await weight(); most = Math.max(most, w.geometries);
    if (i % 200 === 199) console.log(`${i + 1} actions: ${w.features} steps, ${w.geometries} geometries, ${w.nodes} elements, ${taken()} MB, ${errors.length} errors`);
    // (a part that only ever grows gets slow, not wrong: back to a few steps now and then)
    if (w.features > 40) { await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); for (let j = 0; j < 30; j++) await page.keyboard.press("Control+z"); await settled("undoing"); }
  }
}
await settled("the last action");
// out of whatever's open, then: is what's on the screen what the steps say?
await page.evaluate(() => { const a = window.dadcad; for (let i = 0; i < 12 && a.backStep?.(); i++); }); await page.waitForTimeout(600); await settled("putting everything away");
if (await page.evaluate(() => window.dadcad.mode === "sketch")) { await page.keyboard.press("Escape"); await page.waitForTimeout(300); const l = await buttons(), b = l.find((q) => /discard|leave/i.test(q.t)); if (b) await page.mouse.click(b.x, b.y); await page.waitForTimeout(500); }
const asBuilt = await bodies(), steps = await page.evaluate(() => JSON.stringify(window.dadcad.doc));
if (e.OUT) writeFileSync(e.OUT, JSON.stringify({ log, doc: JSON.parse(steps) }));
const fresh = await ctx.newPage(); await fresh.goto(url); await fresh.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
await fresh.evaluate((d) => window.dadcad.loadDoc(JSON.parse(d)), steps); await fresh.waitForTimeout(500);
try { await fresh.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); } catch { console.log(`seed ${e.SEED ?? 1}${phone ? ", phone" : ""}: a fresh page is over three minutes at building it`); await browser.close(); process.exit(1); }
const again = await fresh.evaluate(async () => { const a = window.dadcad, out = {}; for (const id of a.bodyIds().sort()) { try { const p = await a.kernel.properties([id], 1.24); out[id] = [p.volume, p.area ?? 0]; } catch (x) { out[id] = [String(x.message ?? x).slice(0, 60), 0]; } } return out; });
await fresh.close();
const off = [...new Set([...Object.keys(asBuilt), ...Object.keys(again)])].filter((id) => !asBuilt[id] || !again[id] || asBuilt[id].some((v, k) => typeof v === "number" ? Math.abs(v - again[id][k]) > 1e-6 * Math.max(1, Math.abs(v)) : v !== again[id][k]));
if (off.length) errors.push(`on the screen it isn't what a fresh page builds: ${off.slice(0, 4).map((id) => `${id} ${JSON.stringify(asBuilt[id])} for ${JSON.stringify(again[id])}`).join("; ")}`);
// ten steps back and ten forward again: the same part
const before = await page.evaluate(() => JSON.stringify(window.dadcad.doc.features));
// (with the timeline's slider pulled back, Undo and Redo move the slider: only what's really undone is counted, and the slider
// put back at the end before it's done again)
await page.evaluate(() => { const a = window.dadcad; window.redoAt = a.redoStack.length; for (let n = 0; n < 10 && a.undoStack.length && a.mode === "model" && !a.stepping(); n++) a.undo(); }); await page.waitForTimeout(400); await settled("undoing");
await page.evaluate(() => { const a = window.dadcad; for (let n = 0; n < 10 && a.redoStack.length > window.redoAt; n++) { if (a.stepping()) a.rollbackTo(a.doc.features.length); a.redo(); } }); await page.waitForTimeout(400); await settled("redoing");
const after = await page.evaluate(() => JSON.stringify(window.dadcad.doc.features)), back = await bodies();
if (after !== before) errors.push("ten steps back and forward again don't give the same steps");
else if (JSON.stringify(back) !== JSON.stringify(asBuilt) && Object.keys(asBuilt).some((id) => !back[id] || Math.abs(back[id][0] - asBuilt[id][0]) > 1e-6 * Math.max(1, Math.abs(asBuilt[id][0])))) errors.push(`ten steps back and forward again: ${JSON.stringify(back).slice(0, 200)} for ${JSON.stringify(asBuilt).slice(0, 200)}`);
const end = await weight();
console.log(`seed ${e.SEED ?? 1}${phone ? ", phone" : ""}: ${log.length} actions, ${JSON.parse(steps).features.length} steps at the end in ${Object.keys(asBuilt).length} bodies; geometries ${start.geometries} → ${end.geometries} (most ${most}), elements ${start.nodes} → ${end.nodes}; ${taken()} MB; ${errors.length} errors`);
for (const x of errors.slice(0, 12)) console.log("  " + x);
await browser.close();
process.exit(errors.length ? 1 : 0);
