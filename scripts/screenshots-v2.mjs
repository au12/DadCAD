// Screenshots for the 0.2 features (print check, generators, sketch tools, share viewer).
// Usage: node scripts/screenshots-v2.mjs [url]   (server running, playwright chromium installed)
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
const url = process.argv[2] || "http://localhost:3000/";
mkdirSync("docs/screenshots", { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
async function open(viewport, href = url) {
  const ctx = await browser.newContext(viewport.isMobile ? { viewport, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport, deviceScaleFactor: 1.5 });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  await page.goto(href);
  await page.waitForFunction(() => document.querySelector(".splash") == null, null, { timeout: 120000 });
  return page;
}
const idle = async (page) => { await page.waitForTimeout(300); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(500); };
const clean = (page) => page.evaluate(() => document.querySelectorAll(".toast, .toasts > *").forEach((t) => t.remove()));
const desk = { width: 1280, height: 800 }, phone = { width: 390, height: 844, isMobile: true };

// --- desktop: generators showcase
{
  const page = await open(desk);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.doc.name = "Workshop odds & ends"; a.startFeature("primitive", "cylinder"); Object.assign(a.draft.params, { diameter: "24", height: "14" }); a.okFeature(); }); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.selection = []; a.startFeature("knurl"); a.draft.face = { body: a.bodyIds()[0], p: [12, 0, 7] }; a.okFeature(); }); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("gear"); a.draft.offset = ["42", "6", "0"]; a.draft.helix = "20"; a.draft.herringbone = true; a.okFeature(); }); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("hinge"); a.draft.offset = ["-62", "0", "0"]; a.okFeature(); }); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("snapfit"); a.draft.offset = ["10", "36", "0"]; a.draft.width = "8"; a.okFeature(); }); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([0.9, -1.3, 0.95], [0, 0, 1], false); a.vp.fit(false); }); await page.waitForTimeout(600);
  await clean(page); await page.screenshot({ path: "docs/screenshots/desktop-generators.png" });
  // print check on a T bracket
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.doc.name = "Shelf bracket"; a.startFeature("primitive", "box"); Object.assign(a.draft.params, { width: "12", depth: "40", height: "45" }); a.okFeature(); }); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("primitive", "box"); Object.assign(a.draft.params, { width: "60", depth: "40", height: "8" }); a.draft.offset = ["0", "0", "45"]; a.draft.op = "join"; a.okFeature(); }); await idle(page);
  await page.evaluate(() => window.dadcad.enterPrint()); await page.waitForTimeout(1500); await idle(page);
  await page.click(".panel .chip.primary"); await page.waitForTimeout(500);
  await clean(page); await page.screenshot({ path: "docs/screenshots/desktop-print-check.png" });
  await page.evaluate(() => window.dadcad.exitMode()); await page.waitForTimeout(500);
  await page.context().close();
}
// --- desktop: drag arrows (mid-drag on an extrude cut)
{
  const page = await open(desk);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.doc.name = "Knob plate"; a.startFeature("primitive", "box"); Object.assign(a.draft.params, { width: "50", depth: "50", height: "14" }); a.okFeature(); }); await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad;
    a.createSketch({ origin: [0, 0, 14], xDir: [1, 0, 0], normal: [0, 0, 1], label: "face" });
    const s = a.sketcher; s.setTool("circle"); s.pts = [[0, 0]]; s.ptSnaps = [{ p: [0, 0], kind: "point", ref: "o" }]; s.cursor = { p: [9, 0], kind: "free" }; s.commitShape({ d: "18" });
    a.finishSketch(true);
  });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("extrude"); a.draft.op = "cut"; a.draft.flip = true; a.draft.distance = "4"; a.draftChanged(true); }); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1, 1.1], [0, 0, 1], false); a.vp.fit(false); }); await page.waitForTimeout(800);
  const [x, y] = await page.evaluate(() => { const r = document.querySelector(".vp-handle .arrow").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await page.mouse.move(x, y); await page.mouse.down();
  for (let i = 1; i <= 10; i++) { await page.mouse.move(x, y + i * 5); await page.waitForTimeout(40); }
  await idle(page); await page.waitForTimeout(400);
  await clean(page); await page.screenshot({ path: "docs/screenshots/desktop-drag-arrows.png" });
  await page.mouse.up(); await page.waitForTimeout(300);
  await page.context().close();
}
// --- phone: sketch editing tools (fillet preview)
{
  const page = await open(phone);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad; a.doc.name = "Cable clip";
    a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" });
    const s = a.sketcher; s.setTool("rect");
    s.pts = [[-20, -12]]; s.ptSnaps = [{ p: [-20, -12], kind: "free" }]; s.cursor = { p: [20, 12], kind: "free" };
    s.commitShape({ w: "40", h: "24" });
    s.setTool("circle"); s.pts = [[0, 0]]; s.ptSnaps = [{ p: [0, 0], kind: "point", ref: "o" }]; s.cursor = { p: [5, 0], kind: "free" }; s.commitShape({ d: "10" });
    a.vp.fit(false);
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => { const s = window.dadcad.sketcher; s.setTool("fillet"); s.startOp && 0; });
  const [x, y] = await page.evaluate(() => { const vp = window.dadcad.vp, r = vp.el.getBoundingClientRect(), q = vp.worldToScreen([20, 12, 0]); return [q[0] + r.left, q[1] + r.top]; });
  await page.touchscreen.tap(x, y); await page.waitForTimeout(300);
  await page.keyboard.press("Control+A"); await page.keyboard.type("6"); await page.waitForTimeout(400);
  await page.evaluate(() => document.activeElement?.blur()); await page.waitForTimeout(200);
  await clean(page); await page.screenshot({ path: "docs/screenshots/mobile-sketch-fillet.png" });
  await page.context().close();
}
await browser.close();
console.log("done");
