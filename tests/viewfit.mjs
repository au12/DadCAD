// Automatic framing: a tool's work is followed as it shrinks (not only as it grows), Confirm keeps what was just made in
// sight instead of fitting everything, and a panel opening makes room for a model that was all in view (and gives it
// back when it closes). Desktop and phone.
// Usage: node tests/viewfit.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;

async function run(label, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // (the camera glides: give it time to land)
  const idle = async (ms = 900) => { await page.waitForTimeout(250); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(ms); };
  /** a body's box on screen now: whether it's all in the uncovered view, and how much of it it spans */
  const seen = (body) => page.evaluate((body) => {
    const a = window.dadcad, b = a.lastResult.bodies.find((x) => x.id === body || x.id.startsWith(body)) ?? a.lastResult.bodies.at(-1);
    const T = window.dadcad.vp.persp.position.constructor;
    const pts = []; for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) pts.push(new T(b.bbox[x][0], b.bbox[y][1], b.bbox[z][2]));
    const on = a.vp.pointsOnScreen(pts, a.vp.shot(), 4);
    return { inView: on.inView, frac: +on.frac.toFixed(3), dist: +a.vp.shot().dist.toFixed(1) };
  }, body);
  const box = (s, offset = ["0", "0", "0"]) => page.evaluate(([s, offset]) => {
    const a = window.dadcad; a.startFeature("primitive", "box");
    const f = a.draft; f.params.width = f.params.depth = f.params.height = String(s); f.offset = offset; a.draftChanged(false, 0);
    return f.id;
  }, [s, offset]);
  const size = (s) => page.evaluate((s) => { const a = window.dadcad, f = a.draft; f.params.width = f.params.depth = f.params.height = String(s); a.draftChanged(false, 0); }, s);
  const confirm = () => page.evaluate(() => window.dadcad.okFeature());
  const step = async (name, fn) => {
    try { await fn(); console.log(`  ok   ${label}: ${name}`); }
    catch (e) { failed++; console.log(`  FAIL ${label}: ${name} — ${e.message.split("\n")[0]}`); }
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
    await page.evaluate(() => window.dadcad.newProject()); await idle();
    await box(20); await idle(); await confirm(); await idle();

    await step("made smaller in a tool, the view zooms back in on it before Confirm", async () => {
      const id = await box(20, ["60", "0", "0"]); await idle();
      await size(600); await idle();
      const big = await seen(id);
      if (!big.inView) throw new Error(`a big preview left the view: ${JSON.stringify(big)}`);
      await size(6); await idle();
      const small = await seen(id);
      if (!small.inView || small.frac < 0.12) throw new Error(`shrunk to ${JSON.stringify(small)} (was ${JSON.stringify(big)})`);
      await page.evaluate(() => window.dadcad.cancelFeature()); await idle();
    });

    await step("fine-tuning a size doesn't set the camera moving", async () => {
      const id = await box(20, ["60", "0", "0"]); await idle();
      const a = await seen(id);
      await size(23); await idle();
      const b = await seen(id);
      if (Math.abs(a.dist - b.dist) > 0.01) throw new Error(`moved: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
      await page.evaluate(() => window.dadcad.cancelFeature()); await idle();
    });

    await step("Confirm keeps a new shape made off to one side in view — no Fit all", async () => {
      await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.3, 1], [0, 0, 1], false); a.vp.fit(false); });
      await page.waitForTimeout(300);
      const id = await box(20, ["400", "0", "0"]); await idle();
      const during = await seen(id);
      await confirm(); await idle(1200);
      const after = await seen(id);
      if (!after.inView) throw new Error(`the new shape left the view: ${JSON.stringify(after)}`);
      if (after.frac < 0.5 * during.frac) throw new Error(`zoomed away from it: ${JSON.stringify(during)} → ${JSON.stringify(after)}`);
    });

    await step("a panel opening makes room for the model, and gives it back as it closes", async () => {
      await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.3, 1], [0, 0, 1], false); a.vp.fit(false); });
      await page.waitForTimeout(400);
      const sceneIn = () => page.evaluate(() => { const v = window.dadcad.vp; return { inView: v.pointsOnScreen(v.scenePoints(), v.shot(), 4).inView, dist: +v.shot().dist.toFixed(1) }; });
      const before = await sceneIn();
      await page.evaluate(() => window.dadcad.measure.enter()); await idle(1000);
      const open = await sceneIn();
      if (!open.inView) throw new Error(`covered by the panel: ${JSON.stringify(open)}`);
      await page.evaluate(() => window.dadcad.exitMode(true)); await idle(1000);
      const closed = await sceneIn();
      if (Math.abs(closed.dist - before.dist) > 0.5) throw new Error(`didn't go back: ${JSON.stringify(before)} → ${JSON.stringify(open)} → ${JSON.stringify(closed)}`);
    });

    await step("zoomed in on a detail, a panel opening doesn't zoom out", async () => {
      await page.evaluate(() => { const a = window.dadcad, s = a.vp.shot(); a.vp.goTo({ ...s, dist: s.dist / 6 }, false); });
      await page.waitForTimeout(300);
      const d0 = await page.evaluate(() => window.dadcad.vp.shot().dist);
      await page.evaluate(() => window.dadcad.measure.enter()); await idle(1000);
      const d1 = await page.evaluate(() => window.dadcad.vp.shot().dist);
      await page.evaluate(() => window.dadcad.exitMode(true)); await idle(600);
      if (Math.abs(d1 - d0) > 0.01) throw new Error(`zoom changed ${d0} → ${d1}`);
    });
    if (phone) await step("a tool's handles and tags stay clear of the view buttons down the right", async () => {
      // a 40 × 30 × 20 block from the Home view, and a fillet on its top right edge: the tool's tag landed under the
      // buttons, where a tap hits Fit or Home instead (v0.25.0)
      await page.evaluate(() => window.dadcad.newProject()); await idle();
      await page.evaluate(() => { const a = window.dadcad; a.startFeature("primitive", "box"); const f = a.draft; f.params.width = "40"; f.params.depth = "30"; f.params.height = "20"; a.draftChanged(false, 0); });
      await idle(); await confirm(); await idle();
      await page.evaluate(() => {
        const a = window.dadcad, b = a.lastResult.bodies.at(-1), [lo, hi] = b.bbox;
        a.vp.home(false);
        a.selection = [{ kind: "edge", body: b.id, index: -1, point: [hi[0], (lo[1] + hi[1]) / 2, hi[2]] }]; a.startFeature("fillet");
      });
      await idle(1200);
      const r = await page.evaluate(() => {
        const box = (el) => { const q = el.getBoundingClientRect(); return [q.left, q.top, q.right, q.bottom]; };
        const cols = [...document.querySelectorAll(".view-btns, .viewcube")].filter((e) => e.offsetParent).map(box);
        const ctl = [...document.querySelectorAll(".vp-handles .vp-handle-decos > *, .vp-pill, .vp-handle-val")].map(box).filter((b) => b[2] > b[0] && b[3] > b[1]);
        return { n: ctl.length, under: ctl.filter((c) => cols.some((k) => c[0] < k[2] && c[2] > k[0] && c[1] < k[3] && c[3] > k[1])).length, mode: window.dadcad.mode };
      });
      await page.evaluate(() => { for (let i = 0; i < 4; i++) window.dadcad.backStep(); }); await idle(600);
      if (r.mode !== "feature" || !r.n) throw new Error(`no fillet controls to look at (${JSON.stringify(r)})`);
      if (r.under) throw new Error(`${r.under} of ${r.n} controls under the buttons`);
    });
    if (errors.length) { failed++; console.log(`  FAIL ${label}: page errors — ${errors[0]}`); }
  } finally { await ctx.close(); }
}

await run("desktop", false);
await run("phone", true);
await browser.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
