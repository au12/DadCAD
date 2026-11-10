// Timeline dismiss test, on a desktop and a phone: with the slider at the end, a tap or click anywhere outside the
// timeline puts it away (a drag across the model doesn't); rolled back, it stays open until the timeline button
// hides it, and dragging the slider back to the end makes an outside tap put it away again.
// Usage: node tests/timeline.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const SHOTS = process.env.SHOTS;
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what) => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}`); } };

const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" };
const box = (id, x) => ({ id, name: `Box ${id}`, type: "primitive", shape: "box", params: { width: "20", depth: "20", height: "10" }, plane: XY, offset: [String(x), "0", "0"], rotate: "0", centered: false, op: "new", targets: [] });

for (const phone of [false, true]) {
  const label = phone ? "phone" : "desktop";
  console.log(label);
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
  await page.evaluate(() => window.dadcad.newProject());
  await page.evaluate(([a, b, c]) => { const app = window.dadcad; const d = structuredClone(app.doc); d.features = [a, b, c]; d.rollback = null; app.loadDoc(d); }, [box("a", 0), box("b", 30), box("c", 60)]);
  await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 });
  await page.waitForTimeout(400);

  const shown = () => page.evaluate(() => !document.body.classList.contains("tl-hidden") && !!window.dadcad.settings.timeline);
  const tapAt = async (x, y) => { phone ? await page.touchscreen.tap(x, y) : await page.mouse.click(x, y); await page.waitForTimeout(250); };
  const tap = async (sel) => { const el = page.locator(sel).first(); phone ? await el.tap() : await el.click(); await page.waitForTimeout(250); };
  // an empty corner of the view, clear of the model and every button
  const empty = await page.evaluate(() => { const r = window.dadcad.el.stage.getBoundingClientRect(); return [r.left + r.width * 0.5, r.top + r.height * 0.25]; });
  const open = async () => { if (!(await shown())) await tap(".tl-toggle"); };
  const shot = async (n) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/timeline-${label}-${n}.png` }); };

  // 1) at the end: an outside tap closes it
  await open();
  check(await shown(), "the timeline button shows the timeline");
  await shot("open");
  await tapAt(empty[0], empty[1]);
  check(!(await shown()), "at the end, a tap on the view puts the timeline away");

  // 2) at the end: a tap inside the timeline (on its bare strip) leaves it open
  await open();
  const strip = await page.evaluate(() => { const r = document.querySelector(".tl-head").getBoundingClientRect(); return [r.right - 6, r.top + r.height / 2]; });
  await tapAt(strip[0], strip[1]);
  check(await shown(), "a tap inside the timeline leaves it open");

  // 3) at the end: dragging across the model (orbiting) isn't a tap
  if (phone) {
    const cdp = await ctx.newCDPSession(page);
    const t = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
    await t("touchStart", [empty]);
    for (let k = 1; k <= 6; k++) { await t("touchMove", [[empty[0] + k * 12, empty[1] + k * 6]]); await page.waitForTimeout(16); }
    await t("touchEnd", []);
  } else {
    await page.mouse.move(empty[0], empty[1]); await page.mouse.down();
    for (let k = 1; k <= 6; k++) await page.mouse.move(empty[0] + k * 12, empty[1] + k * 6);
    await page.mouse.up();
  }
  await page.waitForTimeout(250);
  check(await shown(), "orbiting the model leaves it open");

  // 4) rolled back: outside taps leave it open (the view, the dock)
  await page.evaluate(() => window.dadcad.rollbackTo(1));
  await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  await tapAt(empty[0], empty[1]);
  check(await shown(), "rolled back, a tap on the view leaves it open");
  await shot("rolled-back");
  await tap(".view-btns .home-btn");
  check(await shown(), "rolled back, a tap on another button leaves it open");

  // 5) rolled back: the timeline button still hides it, and it's still rolled back
  await tap(".tl-toggle");
  check(!(await shown()), "rolled back, the timeline button hides it");
  check(await page.evaluate(() => window.dadcad.doc.rollback === 1), "hiding it doesn't move the slider");

  // 6) rolled back, then the slider dragged to the end: an outside tap closes it again
  await tap(".tl-toggle");
  const m = await page.evaluate(() => { const r = document.querySelector(".tl-marker").getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
  const endX = await page.evaluate(() => { const its = [...document.querySelectorAll(".tl-item")].map((e) => e.getBoundingClientRect()); return its.at(-1).right + 9; });
  if (phone) {
    const cdp = await ctx.newCDPSession(page);
    const t = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 2 })) });
    await t("touchStart", [m]);
    for (let k = 1; k <= 8; k++) { await t("touchMove", [[m[0] + (endX - m[0]) * k / 8, m[1]]]); await page.waitForTimeout(16); }
    await t("touchEnd", []);
  } else {
    await page.mouse.move(m[0], m[1]); await page.mouse.down();
    for (let k = 1; k <= 8; k++) await page.mouse.move(m[0] + (endX - m[0]) * k / 8, m[1]);
    await page.mouse.up();
  }
  await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 });
  await page.waitForTimeout(300);
  check(await page.evaluate(() => window.dadcad.doc.rollback == null), "the slider dragged to the end shows every step");
  check(await shown(), "letting go of the slider leaves the timeline open");
  await tapAt(empty[0], empty[1]);
  check(!(await shown()), "back at the end, a tap on the view puts it away");

  check(!errors.length, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
  await ctx.close();
}
await browser.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
