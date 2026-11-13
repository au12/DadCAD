// Double click / double tap in sketch Select opens the dimension of what's under it: a line with no dimension yet
// gets its length on the keypad (typing it makes the dimension), one that has a dimension opens that one, a circle
// its diameter. A single click still only selects. Desktop and phone.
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
const scr = (page, p) => page.evaluate((p) => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen(p); return [s[0] + r.left, s[1] + r.top]; }, p);
const pill = (page) => page.evaluate(() => { const i = document.querySelector(".dim-pill .dim-input"); return i ? i.value : null; });
const keypad = (page) => page.evaluate(() => !!document.querySelector(".keypad"));
const dims = (page) => page.evaluate(() => window.dadcad.sketcher.sk.constraints.filter((c) => c.id !== "tww" && ["distance", "diameter", "radius"].includes(c.type)).map((c) => ({ type: c.type, refs: c.refs, value: c.value })));
const lineLen = (page) => page.evaluate(() => { const s = window.dadcad.sketcher.sk; const p = (id) => s.points.find((q) => q.id === id); return Math.hypot(p("tp2").x - p("tp1").x, p("tp2").y - p("tp1").y); });
const shut = (page) => page.evaluate(() => { document.querySelector(".keypad")?.remove(); window.dadcad.sketcher.closePill?.(); });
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
  let send = null;
  if (phone) { const cdp = await ctx.newCDPSession(page); send = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) }); }
  const tap = async (p) => { if (phone) { await send("touchStart", [p]); await send("touchEnd", []); } else await page.mouse.click(p[0], p[1]); };
  const dbl = async (p) => { if (phone) { await tap(p); await page.waitForTimeout(90); await tap(p); } else await page.mouse.dblclick(p[0], p[1]); await page.waitForTimeout(250); };

  const onLine = await scr(page, [4, 5, 0]);
  // a single click only selects
  await tap(onLine); await page.waitForTimeout(500);
  check(await pill(page) === null, "one click on the line only selects it (no size box)");
  check(await page.evaluate(() => window.dadcad.sketcher.selection.has("tl")), "the line is selected");
  await tap(onLine); await page.waitForTimeout(500); // (unselect again)

  // double: the line's length, ready to type
  await dbl(onLine);
  const v = await pill(page);
  check(v != null && Math.abs(parseFloat(v) - 20) < 1e-6, `double ${phone ? "tap" : "click"} on a line with no dimension: its length (${v}) is up to type`);
  check(await keypad(page), "the keypad is open on it");
  check(await page.evaluate(() => [...window.dadcad.sketcher.selection].join()) === "tl", "the line is what's selected");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/sketchdbl-${phone ? "phone" : "desktop"}-line.png` });
  await typePad(page, "25");
  await page.waitForTimeout(300);
  let d = await dims(page);
  const len = await lineLen(page);
  check(d.length === 1 && d[0].type === "distance" && d[0].refs.join() === "tl" && Math.abs(d[0].value - 25) < 1e-6 && Math.abs(len - 25) < 1e-6, `typing 25 makes it a 25 mm dimension (${JSON.stringify(d)}, line ${len.toFixed(3)})`);
  await shut(page);
  await page.waitForTimeout(800); // (well past the double-click window)

  // double again: now it opens that dimension
  const onLine2 = await scr(page, await page.evaluate(() => { const s = window.dadcad.sketcher.sk; const p = (id) => s.points.find((q) => q.id === id); const a = p("tp1"), b = p("tp2"); return [a.x + (b.x - a.x) * 0.7, a.y + (b.y - a.y) * 0.7, 0]; }));
  await dbl(onLine2);
  const v2 = await pill(page);
  const selDim = await page.evaluate(() => { const sk = window.dadcad.sketcher; const c = sk.sk.constraints.find((x) => sk.selection.has(x.id)); return c?.type ?? null; });
  check(v2 != null && Math.abs(parseFloat(v2) - 25) < 1e-6 && selDim === "distance", `double ${phone ? "tap" : "click"} on a dimensioned line opens its dimension (${v2}, ${selDim} selected)`);
  await shut(page);
  await page.waitForTimeout(800);

  // a circle: its diameter
  const onCirc = await scr(page, [6, -12, 0]);
  await dbl(onCirc);
  const v3 = await pill(page);
  check(v3 != null && Math.abs(parseFloat(v3) - 12) < 1e-6, `double ${phone ? "tap" : "click"} on a circle: its diameter (${v3})`);
  await shut(page);
  await page.waitForTimeout(800);

  // a line sized by a distance between its ends (a rectangle's side): that one
  await dbl(await scr(page, [3, 18, 0]));
  const v4 = await pill(page);
  const sel4 = await page.evaluate(() => [...window.dadcad.sketcher.selection].join());
  check(v4 === "16" && sel4 === "tww", `double ${phone ? "tap" : "click"} on a rectangle-style side opens its width (${v4}, ${sel4} selected)`);
  await shut(page);
  check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
  await ctx.close();
}
await browser.close();
if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
