// A phone on its side: nothing lies over anything else, a tool leaves room to see the part, the sketch's five buttons stand in the rail (and go
// back along the bottom when it's turned up again, with what's drawn kept), and the keypad fits.
// Usage: node tests/sideways.mjs [url]     (a running build)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0; const step = async (name, f) => { try { await f(); console.log("  ok   " + name); } catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message.split("\n")[0]}`); } };
const ok = (v, what) => { if (!v) throw new Error(what); };
/** what can be pressed and lies over something else that can, or off the screen (`menu`: an open menu is meant to lie over the rest) */
const over = (menu) => {
  const seen = (e) => { const s = getComputedStyle(e); return e.getClientRects().length && s.visibility !== "hidden" && +s.opacity > 0.05; };
  const q = [...document.querySelectorAll(".topbar button, .topbar input, .stage button, .stage .viewcube, .dock button")].filter(seen).filter((e) => !e.closest(".vp-labels, .panel, .params-panel, .sheet, .browser") && !e.matches(".vp-pill, .vp-handle"));
  const at = q.map((e) => { const r = e.getBoundingClientRect(); return { e, m: !!e.closest(".tray, .sk-tray"), n: (e.getAttribute("aria-label") || e.title || e.innerText).replace(/\s+/g, " ").slice(0, 40), x: r.x, y: r.y, r: r.right, b: r.bottom }; }), out = [];
  for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) {
    const a = at[i], b = at[j]; if (a.e.contains(b.e) || b.e.contains(a.e) || (menu && a.m !== b.m)) continue;
    const w = Math.min(a.r, b.r) - Math.max(a.x, b.x), h = Math.min(a.b, b.b) - Math.max(a.y, b.y); if (w > 2 && h > 2) out.push(`${a.n} over ${b.n} (${Math.round(w)} × ${Math.round(h)})`);
  }
  for (const a of at) if (!a.m && (a.x < -1 || a.y < -1 || a.r > innerWidth + 1 || a.b > innerHeight + 1)) out.push(`${a.n} off the screen`);
  return out;
};
const BOX = { id: "b", name: "Box", type: "primitive", shape: "box", params: { width: "40", depth: "30", height: "20" }, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] };

// (an iPhone 15, a Galaxy S under its status bar, an iPhone SE in Safari)
for (const [width, height] of [[844, 390], [780, 336], [667, 331]]) {
  console.log(`${width} × ${height}`);
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  const idle = async (ms = 700) => { await page.waitForTimeout(ms); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 120000 }); };
  const clear = async (what, menu = false) => { await idle(); let o = []; for (let k = 0; k < 6; k++) { o = await page.evaluate(over, menu); if (!o.length) return; await page.waitForTimeout(300); } throw new Error(`${what}: ${o.join("; ")}`); };
  const back = () => page.evaluate(() => { for (let k = 0; k < 8; k++) window.dadcad.backStep(); });
  /** true within a quarter of a minute (a busy machine takes its time over a turned phone) */
  const until = async (what, f) => { for (let k = 0; k < 60; k++) { if (await page.evaluate(f)) return; await page.waitForTimeout(250); } throw new Error(what); };
  /** a finger on a button by its name, where it is on the screen, once it's there with nothing over it */
  const tap = async (sel, name) => {
    let at = null; for (let k = 0; k < 40 && (!at || at === "covered"); k++) { if (k) await page.waitForTimeout(250); at = await page.evaluate(([sel, name]) => { const b = [...document.querySelectorAll(sel)].find((x) => x.getClientRects().length && ((x.title || "") === name || x.innerText.trim() === name || x.innerText.trim().startsWith(name + "\n"))); if (!b) return null; const r = b.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; return b.contains(document.elementFromPoint(x, y)) ? [x, y] : "covered"; }, [sel, name]); }
    ok(at && at !== "covered", at ? `${name} is covered` : `no ${name}`); await page.touchscreen.tap(...at); await page.waitForTimeout(350);
  };
  await page.goto(url); await page.waitForFunction(() => window.dadcad?.kernel && !document.querySelector(".splash"), null, { timeout: 120000 });
  await step("the start page", () => clear("start"));
  await page.evaluate((b) => { const a = window.dadcad; a.doc.features.push(b); a.commit("Box"); }, BOX); await idle(); await page.evaluate(() => window.dadcad.vp.fit(true));
  await step("a part, with the timeline and without", async () => { await clear("a part"); await page.evaluate(() => window.dadcad.setTimelineShown(true)); await clear("the timeline"); await page.evaluate(() => window.dadcad.setTimelineShown(false)); });
  await step("the menus: each opens beside the rail, whole", async () => {
    for (const m of ["Create", "Inspect"]) { await tap(".dock .dock-btn", m); await clear(m, true); const r = await page.evaluate(() => { const r = document.querySelector(".tray.open").getBoundingClientRect(); return [r.left, r.top, innerHeight - r.bottom]; }); ok(r[0] > 40 && r[1] >= 0 && r[2] >= 0, `${m} opens at ${r.map(Math.round)}`); await back(); }
  });
  await step("a tool: Parameters down the side, and most of the view left to see the part in", async () => {
    await page.evaluate(() => window.dadcad.editFeature(window.dadcad.feature("b"))); await clear("a tool");
    const v = await page.evaluate(() => { const s = document.querySelector(".stage").getBoundingClientRect(), p = document.querySelector(".params-panel").getBoundingClientRect(), b = document.querySelector(".hint.banner.on")?.getBoundingClientRect(); return { w: p.left - s.left, h: s.bottom - (b ? b.bottom : s.top), side: p.left > s.left + 100 }; });
    ok(v.side && v.w > 280 && v.h > 190, `it leaves ${Math.round(v.w)} × ${Math.round(v.h)}`);
  });
  await step("…and a size tapped on the part opens the keypad, all of it on the screen", async () => {
    const find = () => page.evaluate(() => { for (const x of document.querySelectorAll(".vp-pill")) { if (!x.getClientRects().length || !/mm/.test(x.textContent)) continue; const r = x.getBoundingClientRect(), p = [r.x + r.width / 2, r.y + r.height / 2]; if (x.contains(document.elementFromPoint(...p))) return p; } return null; });
    // (once the view has come to rest: on a busy machine it was still sliding, and the size 100 px further on when the finger came down)
    let at = null; for (let k = 0, still = 0; k < 60 && still < 3; k++) { const now = await find(); still = at && now && Math.hypot(at[0] - now[0], at[1] - now[1]) < 0.5 ? still + 1 : 0; at = now; await page.waitForTimeout(150); }
    ok(at, "no size to tap"); await page.touchscreen.tap(...at); await page.waitForSelector(".keypad", { timeout: 5000 }); await page.waitForTimeout(400);
    const k = await page.evaluate(() => { const r = document.querySelector(".keypad").getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom].map(Math.round); }); ok(k.every((v) => v >= 0), `it hangs out: ${k}`); await back();
  });
  await step("sketching: the five buttons stand in the rail and their menus open beside it", async () => {
    await page.evaluate(() => window.dadcad.startSketch()); await page.waitForTimeout(500); await clear("picking a plane"); await tap(".hint button", "Top (XY)"); await clear("a sketch");
    const names = await page.evaluate(() => [...document.querySelectorAll(".dock .dock-btn")].map((b) => b.title)); ok(names.join() === "Constrain,Dimension,Draw,Modify,More", `the rail has ${names}`); ok(!(await page.evaluate(() => document.querySelector(".sk-tools"))), "there's a bar along the bottom too");
    for (const m of ["Constrain", "Draw", "Modify", "More"]) { await tap(".dock .dock-btn", m); await clear(m, true); const r = await page.evaluate(() => { const r = document.querySelector(".sk-tray").getBoundingClientRect(); return [r.left, r.top, innerHeight - r.bottom].map(Math.round); }); ok(r[0] > 40 && r[1] >= 0 && r[2] >= 0, `${m} opens at ${r}`); }
  });
  await step("…turned upright and back in the middle of it: they move, and what's drawn stays", async () => {
    await tap(".dock .dock-btn", "Draw"); await tap(".sk-tray .tray-btn", "Circle"); await page.evaluate(() => { const a = window.dadcad; a.closeSkMenus(); a.renderSketchUI(); });
    const c = await page.evaluate(() => { const r = document.querySelector(".vp-canvas").getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2 + 20]; }); await page.touchscreen.tap(...c); await page.waitForTimeout(500); await page.touchscreen.tap(c[0] + 50, c[1]); await page.waitForTimeout(500);
    await page.evaluate(() => { const s = window.dadcad.sketcher; if (s.isPending) s.accept(); }); const count = () => page.evaluate(() => window.dadcad.sketcher.sk.entities.filter((e) => e.kind === "circle").length); ok((await count()) === 1, `${await count()} circles`);
    await page.setViewportSize({ width: height + 24, height: width - 24 }); await until("the five aren't along the bottom", () => document.querySelectorAll(".sk-dock .dock-btn").length === 5); await clear("upright"); ok((await count()) === 1, "the circle went");
    await page.setViewportSize({ width, height }); await until("the five aren't back in the rail", () => document.querySelectorAll(".dock .dock-btn").length === 5 && !document.querySelector(".sk-dock")); await clear("on its side again"); ok((await count()) === 1, "the circle went");
    await page.evaluate(() => window.dadcad.finishSketch(true)); await idle();
  });
  await step("the Print check, down the side", async () => { await tap(".dock .dock-btn", "Inspect"); await tap(".tray .tray-btn", "Print check"); await page.waitForSelector(".panel.pc", { timeout: 20000 }); await clear("the Print check"); const r = await page.evaluate(() => { const r = document.querySelector(".panel.pc").getBoundingClientRect(); return [r.left, innerWidth - r.right, innerHeight - r.bottom].map(Math.round); }); ok(r[0] > 280 && r[1] >= 0 && r[2] >= 0, `it's at ${r}`); await back(); });
  if (errors.length) { failed++; console.log("  FAIL nothing on the console: " + errors[0]); }
  await ctx.close();
}
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed"); process.exit(failed ? 1 : 0);
