// Double click / double tap in sketch Select opens the dimension of what's under it: a line with no dimension yet
// gets its length on the keypad (typing it makes the dimension), one that has a dimension opens that one, a circle
// its diameter. A single click still only selects. A double tap counts by when the taps happened, so it still works
// when the app is busy after the first tap (a slow phone). Desktop and phone.
//
// The taps go in through the browser's own input stamped with when they happened, so a busy machine can't stretch the
// gap between them (on a loaded CI runner it did, and quick double taps came in as two single ones). Each is aimed at a
// spot checked first to find what it's after and nothing else — not a dimension's label (a single tap opens that) or an
// end point — so a pass means the double tap worked. Panels are put away as the app does it, never by removing them.
// Usage: node tests/sketchdbl.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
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
  await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }));
  await page.waitForFunction(() => window.dadcad.mode === "sketch", null, { timeout: 15000 });
  await page.waitForTimeout(900);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([0, 0, 1], [0, 1, 0], false); });
  await page.waitForTimeout(300);
  // a line from (-10, 5) to (10, 5) and a 12 mm circle round (0, -12), straight into the sketch
  await page.evaluate(() => {
    const s = window.dadcad.sketcher.sk;
    s.points.push({ id: "tp1", x: -10, y: 5 }, { id: "tp2", x: 10, y: 5 }, { id: "tc", x: 0, y: -12 }, { id: "tq1", x: -8, y: 18 }, { id: "tq2", x: 8, y: 18 });
    s.entities.push({ id: "tl", kind: "line", p1: "tp1", p2: "tp2" }, { id: "tcirc", kind: "circle", c: "tc", r: 6 }, { id: "tw", kind: "line", p1: "tq1", p2: "tq2" });
    // (a rectangle's width: a horizontal distance between the ends of its side)
    s.constraints.push({ id: "tww", type: "hdistance", refs: ["tq1", "tq2"], value: 16, expr: "16" });
    window.dadcad.sketcher.render();
    window.dadcad.sketcher.setTool("select");
  });
  await page.waitForTimeout(300);
  return { page, ctx, errors };
}
const pill = (page) => page.evaluate(() => { const i = document.querySelector(".dim-pill .dim-input"); return i ? i.value : null; });
const keypad = (page) => page.evaluate(() => !!document.querySelector(".keypad"));
const dims = (page) => page.evaluate(() => window.dadcad.sketcher.sk.constraints.filter((c) => c.id !== "tww" && ["distance", "diameter", "radius"].includes(c.type)).map((c) => ({ type: c.type, refs: c.refs, value: c.value })));
const lineLen = (page) => page.evaluate(() => { const s = window.dadcad.sketcher.sk; const p = (id) => s.points.find((q) => q.id === id); return Math.hypot(p("tp2").x - p("tp1").x, p("tp2").y - p("tp1").y); });
/** until the view has stopped moving (a panel put away slides it back where it was) */
const settle = (page) => page.evaluate(async () => {
  const vp = window.dadcad.vp;
  for (let still = 0, i = 0; still < 3 && i < 900; i++) { await new Promise((r) => requestAnimationFrame(r)); still = vp.anim || vp.insetAnim ? 0 : still + 1; }
});
/** put the keypad away as Back does, and the size box */
async function shut(page) {
  await page.evaluate(() => { if (document.querySelector(".keypad")) window.dadcad.backStep(); window.dadcad.sketcher.closePill?.(); });
  await settle(page);
}
/** a spot on `id` (a line or a circle) where a tap finds it and nothing else: the view's own canvas on top there (not
 *  a dimension's label) and the sketch's hit test answering `id` (not one of its ends) */
async function spotOn(page, id, touch) {
  await settle(page);
  const p = await page.evaluate(({ id, touch }) => {
    const a = window.dadcad, sk = a.sketcher, s = sk.sk, r = a.vp.el.getBoundingClientRect();
    const pt = (pid) => s.points.find((q) => q.id === pid), en = s.entities.find((x) => x.id === id);
    const on = en.kind === "line"
      ? [0.5, 0.35, 0.65, 0.25, 0.75].map((f) => { const p = pt(en.p1), q = pt(en.p2); return [p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f]; })
      : [0, 45, 90, 135, 180, 225, 270, 315].map((d) => { const c = pt(en.c), t = (d * Math.PI) / 180; return [c.x + en.r * Math.cos(t), c.y + en.r * Math.sin(t)]; });
    for (const [x, y] of on) {
      const w = a.vp.worldToScreen([x, y, 0]), X = w[0] + r.left, Y = w[1] + r.top;
      if (document.elementFromPoint(X, Y) !== a.vp.canvas) continue;
      const raw = sk.local({ clientX: X, clientY: Y });
      if (raw && sk.hitTest(raw, touch) === id) return [X, Y];
    }
    return null;
  }, { id, touch });
  if (!p) throw new Error(`no spot on ${id} where a tap finds it alone (labels or ends in the way)`);
  return p;
}
/** press the keypad's keys for `s`, then ✓ */
async function typePad(page, s) {
  await page.evaluate((s) => {
    const pad = document.querySelector(".keypad");
    const key = (t) => pad.querySelector(`button.kp-key[aria-label="${t}"]`);
    for (let i = 0; i < 12; i++) key("Delete").click(); // (clear what's there first)
    for (const ch of s) key(ch).click();
    key("Done").click();
  }, s);
  await page.waitForTimeout(100);
}

for (const phone of [false, true]) {
  console.log(phone ? "phone" : "desktop");
  const { page, ctx, errors } = await open(phone);
  const cdp = await ctx.newCDPSession(page);
  const word = phone ? "tap" : "click";
  /** `n` taps at `p` (a finger on the phone, the mouse's left button on the desktop), 120 ms apart by the events' own
   *  times; `busy` ms of work in the page after the first, as on a slow phone; `pace`: also that far apart in real
   *  time, as a person's are (what the first tap changes has time to show before the second) */
  const taps = async ([x, y], n, busy = 0, pace = 0) => {
    if (busy) await page.evaluate((ms) => addEventListener("pointerup", () => { const s = performance.now(); while (performance.now() - s < ms); }, { once: true }), busy);
    const t0 = Date.now() / 1000 - 0.3; // (stamped a moment ago, as input always is)
    for (let i = 0; i < n; i++) {
      const t = t0 + i * 0.12;
      if (i && pace) await page.waitForTimeout(pace);
      if (phone) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }], timestamp: t });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [], timestamp: t + 0.05 });
      } else {
        if (!i) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, timestamp: t }); // (none between clicks)
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: i + 1, timestamp: t });
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: i + 1, timestamp: t + 0.05 });
      }
    }
  };
  const tap = (p) => taps(p, 1);
  const dbl = async (p, busy, pace) => { await taps(p, 2, busy, pace); await page.waitForTimeout(250); };

  const onLine = await spotOn(page, "tl", phone);
  // a single click only selects
  await tap(onLine); await page.waitForTimeout(700);
  check(await pill(page) === null, "one click on the line only selects it (no size box)");
  check(await page.evaluate(() => window.dadcad.sketcher.selection.has("tl")), "the line is selected");
  await tap(onLine); await page.waitForTimeout(700); // (unselect again)

  // double: the line's length, ready to type
  await dbl(await spotOn(page, "tl", phone));
  const v = await pill(page);
  check(v != null && Math.abs(parseFloat(v) - 20) < 1e-6, `double ${word} on a line with no dimension: its length (${v}) is up to type`);
  check(await keypad(page), "the keypad is open on it");
  check(await page.evaluate(() => [...window.dadcad.sketcher.selection].join()) === "tl", "the line is what's selected");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/sketchdbl-${phone ? "phone" : "desktop"}-line.png` });
  await typePad(page, "25");
  await page.waitForTimeout(300);
  let d = await dims(page);
  const len = await lineLen(page);
  check(d.length === 1 && d[0].type === "distance" && d[0].refs.join() === "tl" && Math.abs(d[0].value - 25) < 1e-6 && Math.abs(len - 25) < 1e-6, `typing 25 makes it a 25 mm dimension (${JSON.stringify(d)}, line ${len.toFixed(3)})`);
  await shut(page);
  await page.waitForTimeout(500); // (well past the double-click window)

  // double again: now it opens that dimension
  await dbl(await spotOn(page, "tl", phone));
  const v2 = await pill(page);
  const selDim = await page.evaluate(() => { const sk = window.dadcad.sketcher; const c = sk.sk.constraints.find((x) => sk.selection.has(x.id)); return c?.type ?? null; });
  check(v2 != null && Math.abs(parseFloat(v2) - 25) < 1e-6 && selDim === "distance", `double ${word} on a dimensioned line opens its dimension (${v2}, ${selDim} selected)`);
  await shut(page);
  await page.waitForTimeout(500);

  // a circle: its diameter — with the page busy for 0.6 s after the first tap, as a slow phone can be: the taps
  // themselves were quick, so it's still a double (timed by when they were handled, it was two single taps)
  await dbl(await spotOn(page, "tcirc", phone), 600);
  const v3 = await pill(page);
  check(v3 != null && Math.abs(parseFloat(v3) - 12) < 1e-6, `double ${word} on a circle, the page busy for 0.6 s after the first: its diameter (${v3})`);
  await shut(page);
  await page.waitForTimeout(500);

  // a line sized by a distance between its ends (a rectangle's side): that one — at a person's pace, with the circle
  // still picked: the first tap picks a second thing, the panel showing what's picked grows, and the view must hold
  // still for the second tap (it glided ~20 px from under it, and the double tap missed, until v0.23.2)
  check(await page.evaluate(() => window.dadcad.sketcher.selection.has("tcirc")), "the circle is still picked");
  await dbl(await spotOn(page, "tw", phone), 0, 150);
  const v4 = await pill(page);
  const sel4 = await page.evaluate(() => [...window.dadcad.sketcher.selection].join());
  check(v4 === "16" && sel4 === "tww", `double ${word} 0.15 s apart on a rectangle-style side, something else picked: opens its width (${v4}, ${sel4} selected)`);
  await shut(page);
  check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
  await ctx.close();
}
await browser.close();
if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
