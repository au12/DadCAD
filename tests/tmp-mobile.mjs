// Phone polish: what a phone (or an installed iPhone app) needs that a desktop doesn't — the start screen clear of the
// buttons down the side, menus laid out so their names fit, the action bar never running off the edge, sharing a file
// to the slicer app, file pickers iOS can pick from, a photo kept when nothing's drawn over it yet, work saved the
// moment the app is put away, the top bar below an iPhone's clock, a new version a tap away, and a deleted part
// staying deleted.
// Usage: node tests/mobile.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what) => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}`); } };
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

async function open(size = { width: 390, height: 844 }, extra = {}) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ...extra });
  // a phone that can hand files to the share sheet
  await ctx.addInitScript(() => { window.__shared = []; navigator.canShare = (d) => !!d?.files?.length; navigator.share = async (d) => { window.__shared.push(d.files.map((f) => f.name)); }; });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
  await page.evaluate(() => window.dadcad.newProject());
  await page.waitForTimeout(700);
  return { ctx, page, errors };
}
const idle = async (page, ms = 300) => { await page.waitForTimeout(200); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(ms); };
const scr = (page, p) => page.evaluate((p) => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen(p); return [s[0] + r.left, s[1] + r.top]; }, p);
/** the start screen's words and buttons, and whether any of the buttons down the side are under them */
const startScreen = (page) => page.evaluate(() => {
  const parts = [...document.querySelectorAll(".empty-title, .empty-actions > *")].map((x) => x.getBoundingClientRect());
  const box = { l: Math.min(...parts.map((r) => r.left)), r: Math.max(...parts.map((r) => r.right)), t: Math.min(...parts.map((r) => r.top)), b: Math.max(...parts.map((r) => r.bottom)) };
  const under = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return r.width > 1 && r.left < box.r && r.right > box.l && r.top < box.b && r.bottom > box.t; };
  return { side: under(".view-btns"), onScreen: box.b <= innerHeight && box.t >= 0 };
});

for (const size of [{ width: 390, height: 844 }, { width: 375, height: 667 }]) {
  console.log(`phone ${size.width} × ${size.height}`);
  const { ctx, page } = await open(size);
  const st = await startScreen(page);
  check(!st.side && st.onScreen, `the start screen is clear of Fit, Home and the build volume (${JSON.stringify(st)})`);
  await page.locator(".dock-btn.create-btn").tap(); await page.waitForTimeout(300);
  const tiles = await page.evaluate(() => [...document.querySelectorAll(".tray.open .tray-btn")].map((b) => { const r = b.getBoundingClientRect(), t = b.querySelector("span").getBoundingClientRect(); return { top: Math.round(r.top), lines: Math.round(t.height / 14) }; }));
  const rows = new Set(tiles.map((t) => t.top)).size;
  check(tiles.length === 6 && rows === 2 && tiles.every((t) => t.lines <= 2), `Create's six categories in two even rows, names whole (${tiles.length} in ${rows} rows)`);
  await ctx.close();
}

console.log("phone");
const { ctx, page, errors } = await open();
// the action bar: "Sketch closed — what next?" with both its buttons on the screen
await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }));
await page.waitForFunction(() => window.dadcad.mode === "sketch", null, { timeout: 15000 }); await page.waitForTimeout(600);
await page.evaluate(() => { const s = window.dadcad.sketcher.sk; s.points.push({ id: "c0", x: 0, y: 0 }); s.entities.push({ id: "ci", kind: "circle", c: "c0", r: 12 }); window.dadcad.sketcher.render(); });
await page.evaluate(() => window.dadcad.finishSketch(true)); await idle(page, 600);
const fits = () => page.evaluate(() => { const r = document.querySelector(".context-bar.on .ctx-acts"); if (!r) return null; const box = r.getBoundingClientRect(); return { fits: r.scrollWidth <= r.clientWidth + 1 && [...r.children].every((c) => { const b = c.getBoundingClientRect(); return b.right <= box.right + 1 && b.left >= box.left - 1; }), chips: [...r.querySelectorAll(".chip")].map((c) => c.textContent.trim()) }; });
let bar = await fits();
check(bar?.fits && bar.chips.includes("Extrude") && bar.chips.includes("Revolve"), `"Sketch closed — what next?" fits, Extrude and Revolve whole (${JSON.stringify(bar)})`);
// …and a flat face picked: every chip within the bar, ✕ included
await page.locator(".context-bar .chip.primary").tap(); await idle(page);
await page.evaluate(() => window.dadcad.okFeature()); await idle(page, 500);
await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.3, 1], [0, 0, 1], false); a.vp.fit(false); }); await page.waitForTimeout(500);
const top = await page.evaluate(() => window.dadcad.lastResult.bodies[0].bbox[1][2]);
const onTop = await scr(page, [0, 0, top]); await page.touchscreen.tap(onTop[0], onTop[1]); await page.waitForTimeout(500);
bar = await fits();
check(bar?.fits && bar.chips.includes("Sketch") && bar.chips.length >= 3, `a flat face picked: the action bar fits, ✕ included (${JSON.stringify(bar)})`);
await page.evaluate(() => { const a = window.dadcad; a.selection = []; a.renderContext(); });

// sharing: a STEP sent with Share waits on "Ready to send" (it closed the moment it opened — v0.23.0), Share hands it over
for (const fmt of ["STEP", "DadCAD"]) {
  await page.evaluate(() => window.dadcad.exportDialog()); await page.waitForTimeout(300);
  await page.locator(".modal .seg:has-text('Share')").first().tap(); await page.waitForTimeout(200);
  await page.locator(`.export-card:has-text('${fmt}')`).first().tap();
  const title = await page.waitForFunction(() => document.querySelector(".modal")?.getAttribute("aria-label") === "Ready to send", null, { timeout: 60000 }).then(() => "Ready to send").catch(() => page.evaluate(() => document.querySelector(".modal")?.getAttribute("aria-label") ?? null));
  await page.waitForTimeout(300);
  const still = await page.evaluate(() => document.querySelector(".modal")?.getAttribute("aria-label") ?? null);
  check(title === "Ready to send" && still === "Ready to send", `a ${fmt} sent with Share waits on "Ready to send" (${still})`);
  if (still === "Ready to send") { await page.locator(".modal .btn.primary:has-text('Share')").tap(); await page.waitForTimeout(300); }
  const got = await page.evaluate(() => window.__shared.at(-1)?.[0] ?? null);
  check(!!got && got.toLowerCase().endsWith(fmt === "DadCAD" ? ".dadcad" : ".step"), `…and Share hands ${got} to the share sheet`);
  await page.evaluate(() => window.dadcad.closeModal());
}
// the file picker is in the page while it's open (iOS can drop one that isn't, and the file never arrives)
await page.evaluate(() => { const c = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { window.__pick = { inPage: this.isConnected, accept: this.accept }; HTMLInputElement.prototype.click = c; }; window.dadcad.importFile(); });
const pick = await page.evaluate(() => window.__pick);
check(pick?.inPage && pick.accept.includes(".stl"), `the import picker is in the page while it's open, its filter on (${JSON.stringify(pick)})`);
await page.evaluate(() => document.querySelectorAll("input.file-pick").forEach((x) => x.remove()));

// the app put away (another app, the lock button): the change is on the device at once, not after the save timer
const saved = await page.evaluate(async () => {
  const a = window.dadcad; a.doc.name = "Put away " + Date.now(); a.commit("Rename", false);
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange"));
  await new Promise((r) => setTimeout(r, 300));
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  const db = await new Promise((r) => { const q = indexedDB.open("dadcad"); q.onsuccess = () => r(q.result); });
  const d = await new Promise((r) => { const g = db.transaction("projects").objectStore("projects").get(a.doc.id); g.onsuccess = () => r(g.result); });
  return { stored: d?.name, now: a.doc.name };
});
check(saved.stored === saved.now, `put away, the change is saved at once (${JSON.stringify(saved)})`);

// a new version waiting: Reload in the toast and in the File menu (an installed app has no reload button)
await page.evaluate(() => { window.__reloaded = false; window.dadcad.updateReady(() => { window.__reloaded = true; }); });
const toastBtns = await page.evaluate(() => [...document.querySelectorAll(".toast .toast-btn")].map((b) => b.textContent));
await page.evaluate(() => window.dadcad.fileMenu()); await page.waitForTimeout(200);
const item = page.locator(".pop-menu .menu-item:has-text('Update DadCAD')");
check(toastBtns.includes("Reload") && (await item.count()) === 1, `a new version waiting: Reload in the toast, Update DadCAD in the File menu (${JSON.stringify(toastBtns)})`);
if (await item.count()) { await item.tap(); await page.waitForTimeout(500); }
check(await page.evaluate(() => window.__reloaded), "…which reloads into it");

// a sketch with only a photo in it is kept on Finish (it was removed as empty, photo and all)
await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }));
await page.waitForFunction(() => window.dadcad.mode === "sketch", null, { timeout: 15000 }); await page.waitForTimeout(500);
const skId = await page.evaluate(() => {
  const a = window.dadcad, sk = a.sketcher.sk;
  const id = "img_test"; (a.doc.assets ??= {})[id] = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  sk.underlay = { asset: id, cx: 0, cy: 0, w: 60, aspect: 0.75, rot: 0, opacity: 0.6 };
  a.finishSketch(true);
  return sk.id;
});
await page.waitForTimeout(400);
const kept = await page.evaluate((id) => { const f = window.dadcad.doc.features.find((x) => x.id === id); return { kept: !!f, photo: !!f?.underlay }; }, skId);
check(kept.kept && kept.photo, `a sketch with only a photo in it is kept on Finish, photo and all (${JSON.stringify(kept)})`);

// Bodies & Sketches (most of a phone's screen) steps aside when a tool starts
await page.evaluate(() => { const a = window.dadcad; a.toggleBrowser(); a.startFeature("primitive", "box"); });
await page.waitForTimeout(500);
check(await page.evaluate(() => !document.querySelector(".browser.open")), "Bodies & Sketches steps aside when a tool starts");
await page.evaluate(() => window.dadcad.cancelFeature()); await idle(page);

// deleting the part that's open: it stays deleted (saving it on the way out brought it straight back)
const gone = await page.evaluate(async () => {
  const a = window.dadcad, id = a.doc.id;
  a.doc.name = "Delete me"; a.commit("Rename", false); await a.saveNow();
  await new Promise((r) => setTimeout(r, 1800)); // (on the server too)
  await a.projectsDialog();
  const card = [...document.querySelectorAll(".project")].find((c) => c.textContent.includes("Delete me"));
  card?.querySelector(".project-del")?.click();
  await new Promise((r) => setTimeout(r, 100));
  [...document.querySelectorAll(".modal .btn.danger")].find((b) => b.textContent === "Delete")?.click();
  await new Promise((r) => setTimeout(r, 2500));
  const list = await a.store.list();
  return { open: a.doc.id !== id, inList: list.some((p) => p.id === id), onServer: (await fetch(`api/projects/${id}?meta=1`)).status };
});
check(gone.open && !gone.inList && gone.onServer === 404, `the part that was open, deleted, stays deleted (${JSON.stringify(gone)})`);
await page.evaluate(() => window.dadcad.closeModal());
check(!errors.length, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
await ctx.close();

{
  console.log("iPhone");
  const { ctx, page } = await open({ width: 390, height: 844 }, { userAgent: IPHONE });
  // no list of extensions for iOS to grey out every .stl, .3mf and .step by; pictures still asked for as pictures
  const picks = await page.evaluate(async () => {
    const out = []; const c = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () { out.push({ inPage: this.isConnected, accept: this.accept }); };
    window.dadcad.importFile(); window.dadcad.tracePhoto();
    await new Promise((r) => setTimeout(r, 600));
    HTMLInputElement.prototype.click = c;
    return out;
  });
  check(picks[0]?.inPage && picks[0].accept === "", `the import picker has no extension filter on an iPhone (${JSON.stringify(picks[0])})`);
  check(picks[1]?.accept === "image/*", `…and the photo picker still asks for pictures (${JSON.stringify(picks[1])})`);
  // installed, the page runs up under the clock: the top bar grows by that much, its buttons below it
  await page.addStyleTag({ content: ":root { --safe-t: 47px !important; }" }); await page.waitForTimeout(300);
  const bar = await page.evaluate(() => { const t = document.querySelector(".topbar").getBoundingClientRect(), b = document.querySelector(".topbar .search-btn").getBoundingClientRect(), s = document.querySelector(".stage").getBoundingClientRect(); return { bar: Math.round(t.bottom), btn: [Math.round(b.top), Math.round(b.bottom)], stage: Math.round(s.top) }; });
  check(bar.btn[0] >= 47 && bar.btn[1] <= bar.bar && bar.stage >= bar.bar - 1, `under an iPhone's clock, the top bar grows and its buttons sit below it (${JSON.stringify(bar)})`);
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
