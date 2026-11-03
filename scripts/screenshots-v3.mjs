// Screenshots for the 0.4 tool controls (tool bar, move/rotate gizmo, value tags, keypad).
// Usage: node scripts/screenshots-v3.mjs [url]   (server running, playwright chromium installed)
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
const url = process.argv[2] || "http://localhost:3000/";
mkdirSync("docs/screenshots", { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
async function open(viewport) {
  const ctx = await browser.newContext(viewport.isMobile ? { viewport, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport, deviceScaleFactor: 1.5 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null, null, { timeout: 120000 });
  return page;
}
const idle = async (page) => { await page.waitForTimeout(300); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(500); };
const clean = (page) => page.evaluate(() => document.querySelectorAll(".toast, .toasts > *").forEach((t) => t.remove()));
const center = (page, sel) => page.evaluate((sel) => { const e = document.querySelector(sel); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, sel);

/** a 60 × 40 × 6 plate with rounded corners */
async function plate(page) {
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(async () => {
    const a = window.dadcad, w = (ms) => new Promise((r) => setTimeout(r, ms));
    a.doc.name = "Bracket";
    a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" }); await w(400);
    const s = a.sketcher; s.setTool("rectCenter"); s.pts = [[0, 0], [30, 20]]; s.ptSnaps = []; s.commitShape({ w: "60", h: "40" }); a.finishSketch(true); await w(800);
    a.startFeature("extrude"); await w(300); a.draft.distance = "6"; a.okFeature(); await w(1200);
  });
  await idle(page);
}

// --- desktop: a cylinder being placed, with Parameters open
{
  const page = await open({ width: 1280, height: 800 });
  await plate(page);
  await page.evaluate(() => {
    const a = window.dadcad, b = a.bodyIds()[0];
    a.selection = [{ kind: "face", body: b, index: 0, point: [10, 5, 6], normal: [0, 0, 1], faceType: "PLANE" }];
    a.startFeature("primitive", "cylinder");
  });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.draft.params.diameter = "16"; a.draft.params.height = "18"; a.draftChanged(true, 0); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.4, 1.1], [0, 0, 1], false); a.vp.fit(false); });
  await page.click(".topbar .params-btn"); await page.waitForTimeout(500);
  await clean(page); await page.screenshot({ path: "docs/screenshots/desktop-tool.png" });
  await page.close();
}

// --- phone: the gizmo on a box, then the keypad on an extrude's distance
{
  const page = await open({ width: 390, height: 844, isMobile: true });
  await plate(page);
  await page.evaluate(() => {
    const a = window.dadcad, b = a.bodyIds()[0];
    a.selection = [{ kind: "body", body: b, point: [0, 0, 3] }];
    a.startFeature("move");
  });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.draft.translate = ["12", "0", "8"]; a.draftChanged(true, 0); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.5, 1.1], [0, 0, 1], false); a.vp.fit(false); });
  await page.waitForTimeout(500);
  await clean(page); await page.screenshot({ path: "docs/screenshots/mobile-move.png" });
  // the turn button: one curved arrow
  await page.touchscreen.tap(...(await center(page, ".gz-turn"))); await page.waitForTimeout(400);
  await clean(page); await page.screenshot({ path: "docs/screenshots/mobile-rotate.png" });
  await page.evaluate(() => window.dadcad.cancelFeature()); await idle(page);
  // a hole through the plate's top, sized with the keypad
  await page.evaluate(() => { const a = window.dadcad, b = a.bodyIds()[0]; a.selection = [{ kind: "face", body: b, index: 0, point: [0, 0, 6], normal: [0, 0, 1], faceType: "PLANE" }]; a.startFeature("pressPull"); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.5, 1.1], [0, 0, 1], false); a.vp.fit(false); });
  await page.waitForTimeout(400);
  await page.touchscreen.tap(...(await center(page, ".vp-pill:not(.gz-pill)"))); await page.waitForTimeout(700);
  for (const k of ["3", ".", "5"]) { const c = await page.evaluate((k) => { const e = [...document.querySelectorAll(".keypad .kp-grid .kp-key")].find((b) => b.textContent === k); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, k); await page.touchscreen.tap(...c); await page.waitForTimeout(60); }
  await idle(page);
  await clean(page); await page.screenshot({ path: "docs/screenshots/mobile-keypad.png" });
  await page.close();
}
await browser.close();
console.log("screenshots written to docs/screenshots/");
