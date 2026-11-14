// The phone's Back gesture (the browser's Back) steps back through what's open instead of leaving DadCAD: the keypad,
// the command search, a menu or a tool's Parameters, then the tool in hand, then the selection, then the sketch —
// asking first when the sketch has changes. Desktop and phone.
// Usage: node tests/back.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what) => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}`); } };

for (const phone of [false, true]) {
  console.log(phone ? "phone" : "desktop");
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
  const back = async () => { await page.goBack({ waitUntil: "commit" }).catch(() => {}); await page.waitForTimeout(400); };
  const state = () => page.evaluate(() => ({ mode: window.dadcad.mode, tool: window.dadcad.sketcher?.tool, modal: document.querySelector(".modal .modal-title, .modal h2")?.textContent ?? (document.querySelector(".modal") ? "modal" : null), keypad: !!document.querySelector(".keypad"), href: location.href }));

  await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }));
  await page.waitForFunction(() => window.dadcad.mode === "sketch", null, { timeout: 15000 });
  await page.waitForTimeout(600);
  // a tool in hand: Back puts it down, and the sketch stays open
  await page.evaluate(() => window.dadcad.sketcher.setTool("line"));
  await back();
  let s = await state();
  check(s.mode === "sketch" && s.tool === "select", `Back with the line tool in hand puts it down (${s.mode}, ${s.tool})`);
  // something drawn: Back asks before leaving the sketch, and Back again just closes the question
  await page.evaluate(() => {
    const sk = window.dadcad.sketcher.sk;
    sk.points.push({ id: "bp1", x: 0, y: 0 }, { id: "bp2", x: 20, y: 0 });
    sk.entities.push({ id: "bl", kind: "line", p1: "bp1", p2: "bp2" });
    window.dadcad.sketcher.render();
  });
  await back();
  s = await state();
  check(s.mode === "sketch" && !!s.modal, `Back in a sketch with changes asks first (${s.modal})`);
  await back();
  s = await state();
  check(s.mode === "sketch" && !s.modal, "Back again closes the question, still in the sketch");
  check(s.href.startsWith(url), `and DadCAD is still the page (${s.href})`);
  // the command search open: Back closes it (it left DadCAD before — v0.23.1), still in the sketch
  await page.evaluate(() => window.dadcad.openSearch());
  await page.waitForTimeout(200);
  await back();
  s = await state();
  const pal = await page.evaluate(() => !!document.querySelector(".pal"));
  check(!pal && s.mode === "sketch" && s.href.startsWith(url), `Back closes the command search (${pal ? "still open" : "closed"}, ${s.mode}, ${s.href})`);
  // a phone's Draw menu open: Back puts the menu away, the tool in hand stays
  if (phone) {
    await page.evaluate(() => window.dadcad.sketcher.setTool("circle"));
    await page.locator(".sk-dock .dock-btn").nth(2).tap(); await page.waitForTimeout(250);
    await back();
    const t = await page.evaluate(() => ({ tray: !!document.querySelector(".sk-tray"), tool: window.dadcad.sketcher.tool }));
    check(!t.tray && t.tool === "circle", `Back puts the Draw menu away, the circle tool still in hand (${JSON.stringify(t)})`);
  }
  // a tool's Parameters open: Back puts Parameters away and keeps the tool (its picks with it); Back again puts it down
  await page.evaluate(() => window.dadcad.cancelSketch(true)); await page.waitForTimeout(400);
  await page.evaluate(() => { const a = window.dadcad; a.startFeature("primitive", "box"); a.toggleParams(true); });
  await page.waitForTimeout(800);
  await back();
  let f = await page.evaluate(() => ({ mode: window.dadcad.mode, params: !!document.querySelector(".params-panel.open") }));
  check(f.mode === "feature" && !f.params, `Back puts a tool's Parameters away, the tool still open (${JSON.stringify(f)})`);
  await back();
  f = await page.evaluate(() => ({ mode: window.dadcad.mode, params: !!document.querySelector(".params-panel.open") }));
  check(f.mode === "model", `Back again puts the tool down (${f.mode})`);
  check((await state()).href.startsWith(url), "and DadCAD is still the page");
  check(!errors.length, `no page errors${errors.length ? ": " + errors.join("; ") : ""}`);
  await ctx.close();
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
