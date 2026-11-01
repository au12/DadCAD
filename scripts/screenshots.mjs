// Regenerates the README screenshots against a running DadCAD (default http://localhost:3000/).
// Usage: npx playwright install chromium && node scripts/screenshots.mjs [url]
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
const url = process.argv[2] || "http://localhost:3000/";
mkdirSync("docs/screenshots", { recursive: true });
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });

async function open(viewport) {
  const ctx = await browser.newContext(viewport.isMobile ? { viewport, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: viewport.dark ? "dark" : "light" } : { viewport, deviceScaleFactor: 1.5, colorScheme: viewport.dark ? "dark" : "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null, null, { timeout: 120000 });
  await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
  return page;
}
const idle = async (page) => { await page.waitForTimeout(300); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(400); };
const clean = (page) => page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));

/** Builds the demo part: a filleted, shelled storage box with an engraved name + an M16 bolt and nut. */
async function buildDemo(page) {
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad; a.doc.name = "Garage parts bin";
    a.doc.params.push({ name: "wall", expr: "2.4" });
    a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" });
    const s = a.sketcher; s.setTool("rect");
    s.pts = [[-35, -22.5]]; s.ptSnaps = [{ p: [-35, -22.5], kind: "free" }]; s.cursor = { p: [35, 22.5], kind: "free" };
    s.commitShape({ w: "70", h: "45" });
    a.finishSketch(true);
  });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("extrude"); a.draft.distance = "28"; a.okFeature(); });
  await idle(page);
  await page.evaluate(async () => {
    const a = window.dadcad; const b = a.bodyIds()[0]; const m = a.vp.getBodyMesh(b); const es = [];
    for (let i = 0; i < m.edgeGroups.length / 2; i++) { const e = await a.kernel.edgeInfo(b, i); if (e.type === "LINE" && Math.abs(e.start[2] - e.end[2]) > 1) es.push({ body: b, p: e.mid }); }
    a.startFeature("fillet"); a.draft.edges = es; a.draft.radius = "9"; a.okFeature();
  });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; const b = a.bodyIds()[0]; a.startFeature("shell"); a.draft.body = b; a.draft.faces = [{ body: b, p: [0, 0, 28] }]; a.draft.thickness = "wall"; a.okFeature(); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("text"); const f = a.draft; f.text = "SCREWS"; f.plane = { origin: [0, -22.5, 0], xDir: [1, 0, 0], normal: [0, -1, 0], label: "face" }; f.offset = ["0", "9"]; f.size = "10"; f.depth = "0.8"; f.op = "cut"; a.okFeature(); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("primitive", "cylinder"); const f = a.draft; f.params.diameter = "16"; f.params.height = "34"; f.plane = { origin: [62, 0, 10], xDir: [1, 0, 0], normal: [0, 0, 1] }; f.op = "new"; a.okFeature(); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("primitive", "prism"); const f = a.draft; f.params.diameter = "27.7"; f.params.sides = "6"; f.params.height = "10"; f.plane = { origin: [62, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }; f.op = "join"; f.targets = [a.bodyIds()[1]]; a.okFeature(); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; const bolt = a.bodyIds()[1]; a.startFeature("thread"); a.draft.face = { body: bolt, p: [70, 0, 30] }; a.draft.spec = { standard: "ISO", label: "M16x2", major: "16", pitch: "2", clearance: "0.15" }; a.draft.full = false; a.draft.length = "26"; a.okFeature(); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("primitive", "prism"); const f = a.draft; f.params.diameter = "27.7"; f.params.sides = "6"; f.params.height = "13"; f.plane = { origin: [62, 42, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }; f.op = "new"; a.okFeature(); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("hole"); const f = a.draft; f.plane = { origin: [0, 0, 13], xDir: [1, 0, 0], normal: [0, 0, 1], label: "face" }; f.points = [["62", "42"]]; f.tapped = true; f.through = true; f.thread = { standard: "ISO", label: "M16x2", major: "16", pitch: "2", clearance: "0.15" }; f.targets = [a.bodyIds()[2]]; a.okFeature(); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; const ids = a.bodyIds(); a.setBodyMeta(ids[0], { name: "Bin", color: "#7aa2c9" }); a.setBodyMeta(ids[1], { name: "Bolt", color: "#e8a25c" }); a.setBodyMeta(ids[2], { name: "Nut", color: "#8cc084" }); });
  await idle(page);
}

// ---------- desktop
{
  const page = await open({ width: 1440, height: 900 });
  await buildDemo(page);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([0.85, -1.3, 0.95], [0, 0, 1], false); a.vp.fit(false); });
  await page.waitForTimeout(500); await clean(page);
  await page.screenshot({ path: "docs/screenshots/desktop-model.png" });
  // thread editing sheet
  await page.evaluate(() => { const a = window.dadcad; const f = a.doc.features.find((x) => x.type === "thread"); a.editFeature(f); });
  await idle(page); await clean(page);
  await page.screenshot({ path: "docs/screenshots/desktop-thread.png" });
  await page.evaluate(() => window.dadcad.cancelFeature()); await idle(page);
  // section
  await page.evaluate(() => { const a = window.dadcad; a.sectionState.plane = "XZ"; a.enterSection(); a.sectionState.offset = 0; });
  await page.evaluate(() => { const a = window.dadcad; a.sectionState.offset = 0.01; a.renderSection(); a.vp.setView([0.6, -1.4, 0.7], [0, 0, 1], false); a.vp.fit(false); });
  await page.waitForTimeout(600); await clean(page);
  await page.screenshot({ path: "docs/screenshots/desktop-section.png" });
  await page.evaluate(() => window.dadcad.exitMode());
  // sketch mode with dimensions
  await page.evaluate(() => {
    const a = window.dadcad; a.newProject();
  });
  await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad; a.doc.name = "Shelf bracket";
    a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0], label: "Front (XZ)" });
    const s = a.sketcher;
    const P = (x, y) => { const id = "p" + Math.random().toString(36).slice(2, 8); s.sk.points.push({ id, x, y }); return id; };
    const L = (p, q) => { const id = "l" + Math.random().toString(36).slice(2, 8); s.sk.entities.push({ id, kind: "line", p1: p, p2: q }); return id; };
    const o = "o", b = P(60, 0), c = P(60, 6), d = P(6, 6), e = P(6, 50), f = P(0, 50);
    const l1 = L(o, b), l2 = L(b, c), l3 = L(c, d), l4 = L(d, e), l5 = L(e, f), l6 = L(f, o);
    const C = (type, refs, extra = {}) => s.sk.constraints.push({ id: "c" + Math.random().toString(36).slice(2, 8), type, refs, ...extra });
    C("horizontal", [l1]); C("vertical", [l2]); C("horizontal", [l3]); C("vertical", [l4]); C("horizontal", [l5]); C("vertical", [l6]);
    C("distance", [l1], { expr: "60", value: 60 }); C("distance", [l6], { expr: "50", value: 50 }); C("distance", [l2], { expr: "6", value: 6 }); C("distance", [l5], { expr: "6", value: 6 });
    const cc = P(35, 3); s.sk.entities.push({ id: "hc1", kind: "circle", c: P(38, 3), r: 2.2, construction: false });
    void cc;
    s.solve(); s.setTool("select"); s.selection.add(l3); s.render(); a.renderSketchUI();
    a.vp.fit(false);
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => window.dadcad.vp.fit(false));
  await page.waitForTimeout(300); await clean(page);
  await page.screenshot({ path: "docs/screenshots/desktop-sketch.png" });
  await page.evaluate(() => window.dadcad.finishSketch(true));
  await page.close();
}

// ---------- mobile
for (const dark of [false, true]) {
  const page = await open({ width: 390, height: 844, isMobile: true, dark });
  await buildDemo(page);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([0.85, -1.3, 0.95], [0, 0, 1], false); a.vp.fit(false); });
  await page.waitForTimeout(400);
  if (!dark) {
    // tap the bolt's round face to show the context bar
    const p = await page.evaluate(() => { const a = window.dadcad; const r = a.vp.el.getBoundingClientRect(); const s = a.vp.worldToScreen([70, 0, 22]); return [s[0] + r.left, s[1] + r.top]; });
    await page.touchscreen.tap(p[0], p[1]); await page.waitForTimeout(400);
  }
  await clean(page);
  await page.screenshot({ path: `docs/screenshots/mobile-model${dark ? "-dark" : ""}.png` });
  if (dark) { await page.close(); continue; }
  // sketch with the dimension pill on a phone
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" }); });
  await page.waitForTimeout(600);
  const scr = (q) => page.evaluate((q) => { const a = window.dadcad; const r = a.vp.el.getBoundingClientRect(); const s = a.vp.worldToScreen(q); return [s[0] + r.left, s[1] + r.top]; }, q);
  await page.evaluate(() => window.dadcad.sketcher.setTool("rect"));
  let p0 = await scr([-20, -12, 0]); await page.touchscreen.tap(p0[0], p0[1]); await page.waitForTimeout(150);
  let p1 = await scr([18, 14, 0]);
  await page.evaluate(([x, y]) => { const s = window.dadcad.sketcher; const raw = s.local({ clientX: x, clientY: y }); s.cursor = s.snap(raw, true); s.renderPreview(true); s.openPill(); }, p1);
  await page.waitForTimeout(400); await clean(page);
  await page.screenshot({ path: "docs/screenshots/mobile-sketch.png" });
  await page.evaluate(() => { const s = window.dadcad.sketcher; s.commitShape({ w: "40", h: "25" }); }); await page.waitForTimeout(200);
  await page.evaluate(() => window.dadcad.finishSketch(true)); await idle(page);
  await page.evaluate(() => window.dadcad.startFeature("extrude")); await idle(page); await clean(page);
  await page.screenshot({ path: "docs/screenshots/mobile-extrude.png" });
  await page.close();
}
await browser.close();
console.log("screenshots written to docs/screenshots/");
