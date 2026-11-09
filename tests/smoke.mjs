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
      // (a cold start can still be settling: give the plane pick a few tries before giving up)
      for (let k = 0; k < 4 && !(await page.evaluate(() => window.dadcad.mode === "sketch")); k++) {
        const c = await scr([12, 12, 0]); await tapAt(c[0], c[1]);
        await page.waitForFunction(() => window.dadcad.mode === "sketch", null, { timeout: 1500 }).catch(() => {});
      }
      if (!(await page.evaluate(() => window.dadcad.mode === "sketch"))) throw new Error("no sketch started");
      await page.waitForTimeout(900);   // (the view is still turning to face the sketch)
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
    // the body's menu: "Round all edges" / "Bevel all edges" open the tool with the body picked, and Confirm takes it
    // (it said "Tap edges first": the empty edges list counted as missing — v0.17.3)
    for (const [item, type] of [["Round All Edges", "fillet"], ["Bevel All Edges", "chamfer"]]) {
      await step(`${item.toLowerCase()} from the body's menu`, async () => {
        const before = await page.evaluate((t) => window.dadcad.doc.features.filter((x) => x.type === t).length, type);
        await page.evaluate(() => { const a = window.dadcad; a.bodyMenu(a.bodyIds()[0], new DOMRect(innerWidth / 2, innerHeight / 2, 0, 0)); });
        await tap(`.menu-item:has-text('${item}')`); await idle();
        await tap(".btn.primary.confirm"); await idle();
        const f = await page.evaluate(([t, n]) => { const a = window.dadcad, fs = a.doc.features.filter((x) => x.type === t); return fs.length > n ? { bodies: fs.at(-1).bodies, err: a.status.get(fs.at(-1).id)?.error ?? null, mode: a.mode } : { mode: a.mode, banner: document.querySelector(".banner")?.textContent }; }, [type, before]);
        if (!f.bodies) throw new Error(`no ${type} step went in (still ${f.mode}: ${f.banner ?? ""})`);
        if (!f.bodies.length || f.err) throw new Error(`${type}: ${f.err ?? "no body in it"}`);
        await page.evaluate(() => window.dadcad.undo()); await idle();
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
