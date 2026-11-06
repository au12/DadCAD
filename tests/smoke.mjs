// UI smoke test: sketch → extrude → fillet → export, on a desktop and a phone viewport.
// Usage: node tests/smoke.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const SHOTS = process.env.SMOKE_SHOTS; // folder for a picture after each step, when debugging
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;

async function run(label, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const idle = async () => { await page.waitForTimeout(250); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(250); };
  const scr = (p) => page.evaluate((p) => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen(p); return [s[0] + r.left, s[1] + r.top]; }, p);
  const tap = async (sel) => { const el = page.locator(sel).first(); await el.waitFor({ state: "visible", timeout: 15000 }); phone ? await el.tap() : await el.click(); await page.waitForTimeout(200); };
  const tapAt = async (x, y) => { phone ? await page.touchscreen.tap(x, y) : await page.mouse.click(x, y); await page.waitForTimeout(150); };
  let n = 0;
  const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-${++n}-${name}.png` }); };
  const step = async (name, fn) => {
    try { await fn(); await shot(name); console.log(`  ok   ${label}: ${name}`); }
    catch (e) { failed++; console.log(`  FAIL ${label}: ${name} — ${e.message.split("\n")[0]}`); await shot(name + "-FAIL"); throw e; }
  };
  try {
    await step("loads", async () => {
      await page.goto(url);
      await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
      await page.evaluate(() => window.dadcad.newProject()); await idle();
    });
    await step("sketch a rectangle on the ground", async () => {
      await tap(".dock-btn.sketch-btn");
      // the ground plane is offered first: tap the middle of it
      await page.evaluate(() => window.dadcad.vp.setView([0.4, -0.6, 1], [0, 0, 1], false));
      await page.waitForTimeout(300);
      if (!(await page.evaluate(() => window.dadcad.mode === "sketch"))) { const c = await scr([12, 12, 0]); await tapAt(c[0], c[1]); await page.waitForTimeout(600); }
      if (!(await page.evaluate(() => window.dadcad.mode === "sketch"))) throw new Error("no sketch started");
      await page.evaluate(() => { const a = window.dadcad; a.vp.setView([0, 0, 1], [0, 1, 0], false); a.sketcher.setTool("rect"); });
      await page.waitForTimeout(300);
      for (const q of [[-20, -12, 0], [20, 12, 0]]) { const s = await scr(q); await tapAt(s[0], s[1]); }
      // the size box stays open after the last click: confirm it
      await page.waitForTimeout(300);
      const ok = page.locator(".kp-ok:visible");
      if (await ok.count()) await ok.first().tap(); else await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      await page.evaluate(() => window.dadcad.sketcher.setTool("select"));
      const ents = await page.evaluate(() => window.dadcad.sketcher.sk.entities.length);
      if (ents < 4) throw new Error(`rectangle has ${ents} lines: ` + await page.evaluate(() => JSON.stringify(window.dadcad.sketcher.sk.entities.map((e) => e.kind + (e.construction ? "c" : "")))));
      await tap(".finish"); await idle();
    });
    await step("extrude it", async () => {
      await tap(".context-bar .chip.primary"); await idle();
      await tap(".btn.primary.confirm"); await idle();
      const bodies = await page.evaluate(() => window.dadcad.lastResult.bodies.length);
      if (bodies !== 1) throw new Error(`${bodies} bodies`);
    });
    await step("fillet a top edge", async () => {
      await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.3, 1], [0, 0, 1], false); a.vp.fit(false); });
      await page.waitForTimeout(400);
      const h = await page.evaluate(() => window.dadcad.lastResult.bodies[0].bbox[1][2]);
      const e = await scr([0, -12, h]); await tapAt(e[0], e[1]); await page.waitForTimeout(300);
      const sel = await page.evaluate(() => window.dadcad.selection.map((s) => s.kind));
      if (!sel.includes("edge")) throw new Error("no edge picked: " + JSON.stringify(sel));
      await tap(".context-bar .chip:has-text('Fillet')"); await idle();
      await tap(".btn.primary.confirm"); await idle();
      const f = await page.evaluate(() => { const a = window.dadcad, f = a.doc.features.find((x) => x.type === "fillet"); return f ? { err: a.status.get(f.id)?.error ?? null } : null; });
      if (!f) throw new Error("no fillet step"); if (f.err) throw new Error("fillet failed: " + f.err);
    });
    // ---- the Graphite shell: side panels, menus, the timeline, the inspector (desktop); sheets and the scrubber (phone)
    if (!phone) {
      await step("side panels fold away and come back", async () => {
        const w0 = await page.evaluate(() => window.dadcad.el.stage.getBoundingClientRect().width);
        await page.keyboard.press("["); await page.waitForTimeout(300);
        const w1 = await page.evaluate(() => window.dadcad.el.stage.getBoundingClientRect().width);
        if (!(w1 > w0 + 100)) throw new Error(`the view didn't take the left panel's room (${w0} → ${w1})`);
        await page.keyboard.press("["); await page.waitForTimeout(300);
        if (!(await page.locator(".leftpanel").isVisible())) throw new Error("left panel didn't come back");
        if (!(await page.locator(".inspector.open").count())) throw new Error("no inspector");
        await page.keyboard.press("]"); await page.waitForTimeout(200);
        if (await page.locator(".inspector.open").count()) throw new Error("inspector didn't fold away");
        await page.keyboard.press("]"); await page.waitForTimeout(200);
        if (!(await page.locator(".inspector.open").count())) throw new Error("inspector didn't come back");
      });
      await step("tool menus drop down, switch on hover, close on Esc", async () => {
        await tap(".dock .create-btn");
        if (!(await page.locator(".tray.open .tray-row:has-text('Extrude')").isVisible())) throw new Error("Create menu has no Extrude");
        await page.hover(".dock .modify-btn"); await page.waitForTimeout(200);
        if (!(await page.locator(".tray.open .tray-row:has-text('Fillet')").isVisible())) throw new Error("hovering Modify didn't switch menus");
        await page.keyboard.press("Escape"); await page.waitForTimeout(200);
        if (await page.locator(".tray.open").count()) throw new Error("Esc left the menu open");
      });
      await step("roll back by dragging the timeline's marker", async () => {
        const m = await page.locator(".tl-marker").boundingBox();
        const rows = await page.locator(".tl-item").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
        await page.mouse.move(m.x + 14, m.y + m.height / 2); await page.mouse.down();
        await page.mouse.move(m.x + 14, m.y + m.height / 2 - rows[0] * 0.6, { steps: 4 });
        await page.mouse.move(m.x + 14, m.y + m.height / 2 - rows[0] * 1.1, { steps: 4 });
        await page.mouse.up(); await idle();
        const rb = await page.evaluate(() => window.dadcad.doc.rollback);
        if (rb !== 2) throw new Error(`rolled back to ${rb}`);
        await tap(".end-btn"); await idle();
        if ((await page.evaluate(() => window.dadcad.doc.rollback)) != null) throw new Error("jump to end didn't");
      });
      await step("the inspector shows a picked face's step and sizes", async () => {
        const h = await page.evaluate(() => window.dadcad.lastResult.bodies[0].bbox[1][2]);
        const c = await scr([0, 0, h]); await tapAt(c[0], c[1]); await page.waitForTimeout(300);
        if (!(await page.locator(".inspector .ins-sizes .numbox").count())) throw new Error("no sizes in the inspector: " + await page.locator(".inspector").innerText());
        await page.keyboard.press("Escape"); await page.waitForTimeout(200);
      });
    } else {
      await step("the History sheet: steps, bodies, and away again", async () => {
        await tap(".dock .history-btn");
        if ((await page.locator(".leftpanel.open .tl-item").count()) !== 3) throw new Error("History sheet doesn't list the 3 steps");
        await tap(".lp-tab[data-tab=bodies]");
        if (!(await page.locator(".leftpanel.open .browser .tree-row").count())) throw new Error("no bodies listed");
        await tap(".lp-close"); await page.waitForTimeout(350);
        if (await page.locator(".leftpanel.open").count()) throw new Error("sheet didn't close");
      });
      await step("scrub back through the timeline", async () => {
        const s = await page.locator(".scrub.on .scrub-track").boundingBox();
        if (!s) throw new Error("no scrubber");
        await page.mouse.move(s.x + s.width - 1, s.y + 1); await page.mouse.down();
        await page.mouse.move(s.x + s.width * 0.55, s.y + 1, { steps: 6 });
        await page.mouse.move(s.x + s.width * 0.34, s.y + 1, { steps: 6 });
        await page.mouse.up(); await idle();
        const rb = await page.evaluate(() => window.dadcad.doc.rollback);
        if (rb !== 1) throw new Error(`scrubbed to ${rb}`);
        await tapAt(s.x + s.width - 2, s.y + 1); await idle();
        if ((await page.evaluate(() => window.dadcad.doc.rollback)) != null) throw new Error("tapping the end didn't bring every step back");
      });
      await step("the Create sheet's search finds a tool", async () => {
        await tap(".dock .create-btn");
        await page.locator(".tray-search-input").fill("cyl"); await page.waitForTimeout(150);
        const shown = await page.locator(".tray.open .tray-tile:visible, .tray.open .tray-row:visible").allInnerTexts();
        if (shown.length !== 1 || !/Cylinder/.test(shown[0])) throw new Error("search showed: " + JSON.stringify(shown));
        await page.keyboard.press("Enter"); await idle();
        if ((await page.evaluate(() => window.dadcad.mode)) !== "feature") throw new Error("Enter didn't start the tool");
        await tap(".tool-cancel"); await idle();
        if ((await page.evaluate(() => window.dadcad.doc.features.length)) !== 3) throw new Error("cancel kept the cylinder");
      });
    }
    await step("export a 3MF", async () => {
      await page.evaluate(() => window.dadcad.exportDialog()); await page.waitForTimeout(300);
      const dl = page.waitForEvent("download", { timeout: 120000 });
      await tap(".export-card:has-text('3MF')");
      // the preflight checklist may ask first
      const pre = page.locator(".preflight .btn.primary");
      if (await pre.count()) await pre.first().click();
      const d = await dl;
      if (!/\.3mf$/.test(d.suggestedFilename())) throw new Error("got " + d.suggestedFilename());
    });
    const real = errors.filter((e) => !/favicon|ServiceWorker|service worker/i.test(e));
    if (real.length) { failed++; console.log(`  FAIL ${label}: page errors\n    ${real.join("\n    ")}`); }
  } catch { /* reported */ }
  await ctx.close();
}

await run("desktop", false);
await run("phone", true);
await browser.close();
console.log(failed ? `\n${failed} smoke check(s) failed` : "\nsmoke test passed");
process.exit(failed ? 1 : 0);
