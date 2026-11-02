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
// --- desktop: a Templates starter part with its size panel
{
  const page = await open(desk);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => window.dadcad.makeDialog()); await page.waitForTimeout(300);
  await page.evaluate(() => [...document.querySelectorAll(".make-card")].find((c) => c.textContent.includes("enclosure")).click());
  await page.waitForTimeout(1500); await idle(page); await page.waitForTimeout(800);
  await clean(page); await page.screenshot({ path: "docs/screenshots/desktop-make-a.png" });
  await page.context().close();
}
// --- phone: tracing a photo — placing the paper's corners with the magnifier
{
  const page = await open(phone);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  // a stand-in phone photo: a bottle-opener shape lying on a sheet of Letter paper, shot at an angle
  const png = await page.evaluate(async () => {
    const W = 215.9, H = 279.4, iw = 1200, ih = 1600;
    const quad = [[150, 1430], [1090, 1380], [930, 330], [300, 360]];
    const hom = (src, dst) => { const A = [], b = []; for (let i = 0; i < 4; i++) { const [x, y] = src[i], [u, v] = dst[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v); }
      for (let c = 0; c < 8; c++) { let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]]; for (let r = 0; r < 8; r++) { if (r === c) continue; const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; } }
      return [...b.map((v, i) => v / A[i][i]), 1]; };
    const Hm = hom([[0, 0], [W, 0], [W, H], [0, H]], quad);
    const map = (x, y) => { const w = Hm[6] * x + Hm[7] * y + 1; return [(Hm[0] * x + Hm[1] * y + Hm[2]) / w, (Hm[3] * x + Hm[4] * y + Hm[5]) / w]; };
    const c = document.createElement("canvas"); c.width = iw; c.height = ih; const g = c.getContext("2d");
    const grd = g.createLinearGradient(0, 0, iw, ih); grd.addColorStop(0, "#8a6f55"); grd.addColorStop(1, "#6e5641"); g.fillStyle = grd; g.fillRect(0, 0, iw, ih);
    g.fillStyle = "#f7f6f1"; g.beginPath(); quad.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill();
    const path = (pts) => { g.beginPath(); pts.forEach(([x, y], i) => { const [u, v] = map(x, y); i ? g.lineTo(u, v) : g.moveTo(u, v); }); g.closePath(); };
    const shape = []; for (let i = 0; i <= 60; i++) { const a = Math.PI * (0.15 + 1.7 * i / 60); shape.push([108 + 34 * Math.cos(a), 190 + 34 * Math.sin(a)]); } shape.push([122, 70], [94, 70]);
    g.fillStyle = "#3b4a57"; path(shape); g.fill();
    g.fillStyle = "#f7f6f1"; const hole = []; for (let i = 0; i <= 40; i++) { const a = 2 * Math.PI * i / 40; hole.push([108 + 15 * Math.cos(a), 196 + 15 * Math.sin(a)]); } path(hole); g.fill();
    return c.toDataURL("image/jpeg", 0.9);
  });
  await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" })); await page.waitForTimeout(600);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.evaluate(() => window.dadcad.sketcher.setTool("photo"))]);
  await chooser.setFiles({ name: "opener.jpg", mimeType: "image/jpeg", buffer: Buffer.from(png.split(",")[1], "base64") });
  await page.waitForFunction(() => !!window.dadcad.sketcher.sk.underlay); await page.waitForTimeout(1200);
  await page.evaluate(() => { document.querySelectorAll(".toast, .toasts > *").forEach((t) => t.remove()); window.dadcad.sketcher.photo.startMode("corners"); window.dadcad["renderSketchUI"](); });
  const scr = (ix, iy) => page.evaluate(([ix, iy]) => {
    const a = window.dadcad, u = a.sketcher.sk.underlay, im = a.sketcher.photo["img"]();
    const s = u.w / im.naturalWidth, X = (ix - im.naturalWidth / 2) * s, Y = -(iy - im.naturalHeight / 2) * s;
    const q = a.vp.worldToScreen([u.cx + X, u.cy + Y, 0]), R = a.vp.el.getBoundingClientRect(); return [q[0] + R.left, q[1] + R.top];
  }, [ix, iy]);
  const cdp = await page.context().newCDPSession(page);
  const tp = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  for (const q of [[150, 1430], [1090, 1380], [930, 330]]) { const [x, y] = await scr(...q); await tp("touchStart", x, y); await tp("touchEnd", 0, 0); await page.waitForTimeout(200); }
  const [x, y] = await scr(300, 360);
  await tp("touchStart", x - 14, y + 10); for (let i = 1; i <= 5; i++) { await tp("touchMove", x - 14 + 14 * i / 5, y + 10 - 10 * i / 5); await page.waitForTimeout(40); }
  await page.waitForTimeout(300); await clean(page);
  await page.screenshot({ path: "docs/screenshots/mobile-photo-trace.png" });
  await tp("touchEnd", 0, 0);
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
