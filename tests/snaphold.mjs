// Touch test for the Snap button (a phone's Alt key): it shows while sketching on a phone, lights up while held and
// goes idle when let go; while it's held a point dragged onto a corner lands exactly under the finger instead of
// snapping. It never shows on a desktop.
// Usage: node tests/snaphold.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const SHOTS = process.env.SHOTS;
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what) => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}`); } };

async function open(phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
  await page.evaluate(() => window.dadcad.newProject());
  await page.waitForTimeout(500);
  // straight into a sketch on the ground, looking down on it
  await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }));
  await page.waitForFunction(() => window.dadcad.mode === "sketch", null, { timeout: 15000 });
  await page.waitForTimeout(900);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([0, 0, 1], [0, 1, 0], false); });
  await page.waitForTimeout(300);
  return { page, ctx, errors };
}
/** a CDP touch session: two fingers down at once, as Playwright's touchscreen only taps */
async function fingers(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id })) });
  return send;
}
const scr = (page, p) => page.evaluate((p) => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen(p); return [s[0] + r.left, s[1] + r.top]; }, p);
const placed = (page) => page.evaluate(() => { const s = window.dadcad.sketcher.sk; const pts = s.entities.filter((e) => e.kind === "point"); const e = pts.at(-1); const p = e && s.points.find((q) => q.id === e.p); return { n: pts.length, p: p ? [p.x, p.y] : null }; });
const local = (page, x, y) => page.evaluate(([x, y]) => { const a = window.dadcad; const w = a.vp.planePoint({ clientX: x, clientY: y }, a.sketcher.sk.plane); return w ? [w[0], w[1]] : null; }, [x, y]);

{
  console.log("phone");
  const { page, errors } = await open(true);
  const btn = page.locator(".snap-hold");
  check(await btn.isVisible(), "Snap button shows while sketching");
  // a point to snap to: the end of a line at (10, 10)
  await page.evaluate(() => window.dadcad.sketcher.setTool("line"));
  const send = await fingers(page);
  const a = await scr(page, [-10, -10, 0]), b = await scr(page, [10, 10, 0]);
  for (const p of [a, b]) { await send("touchStart", [[p[0], p[1], 1]]); await send("touchEnd", []); await page.waitForTimeout(120); }
  await page.evaluate(() => window.dadcad.sketcher.setTool("point", true)); // (held on: on a phone a tool goes back to Select after one shape)
  await page.waitForTimeout(150);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/snaphold-line.png` });
  // a few px off the line's end — without the button this snaps onto it
  const end = await page.evaluate(() => { const s = window.dadcad.sketcher.sk; const l = s.entities.find((e) => e.kind === "line" && !e.construction && !e.ref && e.id !== "axX" && e.id !== "axY"); const p = s.points.find((q) => q.id === l.p2); return [p.x, p.y]; });
  const es = await scr(page, [end[0], end[1], 0]);
  const near = [es[0] + 5, es[1] + 4];

  // 1) no button: the point snaps to the end
  await send("touchStart", [[near[0], near[1], 1]]); await page.waitForTimeout(80);
  await send("touchMove", [[near[0], near[1] + 0.5, 1]]); await page.waitForTimeout(80);
  await send("touchEnd", []); await page.waitForTimeout(200);
  const first = await placed(page), snapped = first.p;
  check(first.n === 1 && snapped && Math.hypot(snapped[0] - end[0], snapped[1] - end[1]) < 1e-6, `without the button the point snaps to the line's end (${snapped?.map((v) => v.toFixed(3))} vs ${end.map((v) => v.toFixed(3))})`);

  // 2) the button held by one thumb while the other finger places the point (measured now: the row moves as chips come and go)
  await page.waitForTimeout(400);
  const bb = await btn.boundingBox();
  const bc = [bb.x + bb.width / 2, bb.y + bb.height / 2];
  await send("touchStart", [[bc[0], bc[1], 7]]); await page.waitForTimeout(80);
  check(await btn.evaluate((el) => el.classList.contains("on") && el.getAttribute("aria-pressed") === "true"), "held: the button lights up");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/snaphold-held.png` });
  await send("touchStart", [[bc[0], bc[1], 7], [near[0], near[1], 1]]); await page.waitForTimeout(80);
  await send("touchMove", [[bc[0], bc[1], 7], [near[0], near[1] + 0.5, 1]]); await page.waitForTimeout(80);
  check(await page.evaluate(() => window.dadcad.mode === "sketch" && window.dadcad.vp.gesture !== "pinch"), "the thumb on the button isn't taken for a pinch");
  // (CDP: a touchEnd lists the fingers that come up — the drawing finger, the thumb stays on the button)
  await send("touchEnd", [[near[0], near[1] + 0.5, 1]]); await page.waitForTimeout(200);
  const second = await placed(page), free = second.p;
  const want = await local(page, near[0], near[1] + 0.5);
  check(second.n === 2 && free && want && Math.hypot(free[0] - want[0], free[1] - want[1]) < 0.05 && Math.hypot(free[0] - end[0], free[1] - end[1]) > 0.05,
    `held: the point lands under the finger (${free?.map((v) => v.toFixed(3))}), not on the end`);
  check(await btn.evaluate((el) => el.classList.contains("on")), "still lit while the thumb stays on it");
  await send("touchEnd", [[bc[0], bc[1], 7]]); await page.waitForTimeout(120);
  check(await btn.evaluate((el) => !el.classList.contains("on") && el.getAttribute("aria-pressed") === "false"), "let go: the button goes back to idle");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/snaphold-idle.png` });

  await page.evaluate(() => window.dadcad.sketcher.setTool("select"));
  await page.locator(".finish").first().tap(); await page.waitForTimeout(600);
  check(!(await btn.isVisible()), "hidden again once the sketch is finished");
  check(!errors.length, "no errors" + (errors.length ? `: ${errors[0]}` : ""));
}
{
  console.log("desktop");
  const { page, errors } = await open(false);
  check(!(await page.locator(".snap-hold").isVisible()), "no Snap button on a desktop (Alt does it)");
  check(!errors.length, "no errors" + (errors.length ? `: ${errors[0]}` : ""));
}
await browser.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
