// Moving the view, in a real browser on a desktop and a phone screen: the turntable (the Top view turns like any other,
// straight overhead is reached and not passed, the world is never left tilted or upside down), a pan and a pinch that
// keep what was grabbed under the pointer, and fingers that come and go without the view jumping.
// Usage: node tests/nav.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const near = (a, b, tol) => Math.abs(a - b) <= tol;

// a 40 × 30 × 20 block standing on the bed
const BLOCK = [
  { id: "s1", name: "Sketch 1", type: "sketch", plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] },
    points: [{ id: "a", x: -20, y: -15 }, { id: "b", x: 20, y: -15 }, { id: "c", x: 20, y: 15 }, { id: "d", x: -20, y: 15 }],
    entities: [["l1", "a", "b"], ["l2", "b", "c"], ["l3", "c", "d"], ["l4", "d", "a"]].map(([id, p1, p2]) => ({ id, kind: "line", p1, p2 })), constraints: [] },
  { id: "e1", name: "Extrude 1", type: "extrude", profile: { sketch: "s1", seeds: "all" }, mode: "one", distance: "20", distance2: "0", taper: "0", op: "new", targets: [] },
];

async function run(label, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const idle = async () => { await page.waitForTimeout(250); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(250); };
  const scr = (p) => page.evaluate((p) => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen(p); return [s[0] + r.left, s[1] + r.top]; }, p);
  /** the view: the way back to the camera, what's up and right on screen, how far */
  const view = () => page.evaluate(() => {
    const v = window.dadcad.vp; v.persp.updateMatrixWorld(); const m = v.persp.matrixWorld.elements;
    const d = v.persp.position.clone().sub(v.target).normalize();
    return { dir: d.toArray(), right: [m[0], m[1], m[2]], up: [m[4], m[5], m[6]], dist: v.distance };
  });
  const home = () => page.evaluate(() => { const v = window.dadcad.vp; v.setView([1, -1, 1], [0, 0, 1], false); });
  /** pointer events straight onto the view's canvas, in order (no timing): fingers that come and go */
  const finger = (type, id, x, y) => page.evaluate(({ type, id, x, y }) => {
    window.dadcad.vp.canvas.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, pointerType: "touch", isPrimary: id === 1, bubbles: true, cancelable: true, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
  }, { type, id, x, y });
  const step = async (name, fn) => {
    try { const note = await fn(); console.log(`  ok   ${label}: ${name}${note ? ` (${note})` : ""}`); }
    catch (e) { failed++; console.log(`  FAIL ${label}: ${name} — ${e.message.split("\n")[0]}`); }
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
    await page.evaluate(() => window.dadcad.newProject()); await idle();
    await page.evaluate((features) => { const a = window.dadcad; a.loadDoc({ ...a.doc, features, bodies: {} }); }, BLOCK);
    await idle(); await page.waitForTimeout(500);
    if (!(await page.evaluate(() => window.dadcad.bodyIds().length))) throw new Error("the block didn't build");
    // a spot of empty view to drag from: bottom left, clear of the part and the buttons
    const box = await page.evaluate(() => { const r = window.dadcad.vp.el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
    const E = [box[0] + box[2] * 0.3, box[1] + box[3] * 0.82];
    const drag = async (from, dx, dy, steps = 20, opts = {}) => {
      if (phone) {
        await finger("pointerdown", 1, from[0], from[1]);
        for (let i = 1; i <= steps; i++) await finger("pointermove", 1, from[0] + (dx * i) / steps, from[1] + (dy * i) / steps);
        await finger("pointerup", 1, from[0] + dx, from[1] + dy);
      } else {
        await page.mouse.move(from[0], from[1]); await page.mouse.down(opts);
        for (let i = 1; i <= steps; i++) await page.mouse.move(from[0] + (dx * i) / steps, from[1] + (dy * i) / steps);
        await page.mouse.up(opts);
      }
      await page.waitForTimeout(40);
    };

    await step("from the Top view a drag across spins the view about Z, level and still straight down", async () => {
      await page.evaluate(() => window.dadcad.vp.setView([0, 0, 1], [0, 1, 0], false));
      await drag(E, 120, 0);
      const v = await view();
      if (!near(v.dir[2], 1, 1e-6)) throw new Error(`no longer straight down: ${v.dir.map((x) => x.toFixed(3))}`);
      if (!near(v.right[2], 0, 1e-6)) throw new Error(`the horizon tilted: right.z ${v.right[2].toFixed(3)}`);
      if (near(v.up[1], 1, 1e-3)) throw new Error("the view didn't turn");
    });
    await step("…and a drag up tips it towards you, the world the right way up", async () => {
      await page.evaluate(() => window.dadcad.vp.setView([0, 0, 1], [0, 1, 0], false));
      await drag(E, 0, -90);
      const v = await view();
      if (!(v.dir[2] < 0.95 && v.dir[1] < -0.2 && near(v.dir[0], 0, 1e-6))) throw new Error(`didn't tip towards the Front: ${v.dir.map((x) => x.toFixed(3))}`);
      if (!(v.up[2] > 0.2) || !near(v.right[2], 0, 1e-6)) throw new Error(`not upright: up ${v.up.map((x) => x.toFixed(3))}`);
    });
    await step("across then down from the Top view never leaves the part upside down", async () => {
      await page.evaluate(() => window.dadcad.vp.setView([0, 0, 1], [0, 1, 0], false));
      await drag(E, 120, 0); await drag(E, 0, 240, 40);
      const v = await view();
      if (v.up[2] < -1e-6 || !near(v.right[2], 0, 1e-6)) throw new Error(`upside down or tilted: up ${v.up.map((x) => x.toFixed(3))}, right.z ${v.right[2].toFixed(3)}`);
    });
    await step("straight overhead is reached and not passed, however fast the drag", async () => {
      await home(); await drag(E, 0, 400, 80);
      const slow = await view();
      await home(); await drag(E, 0, 400, 3);
      const fast = await view();
      if (!near(slow.dir[2], 1, 1e-6)) throw new Error(`a slow drag stopped short of overhead: ${slow.dir.map((x) => x.toFixed(3))}`);
      if (!near(fast.dir[2], 1, 1e-6) || Math.hypot(fast.up[0] - slow.up[0], fast.up[1] - slow.up[1]) > 1e-6) throw new Error(`a quick flick went somewhere else: dir ${fast.dir.map((x) => x.toFixed(3))} up ${fast.up.map((x) => x.toFixed(3))}`);
      await home(); await drag(E, 0, -520, 60);
      const under = await view();
      if (!near(under.dir[2], -1, 1e-6)) throw new Error(`underneath not reached: ${under.dir.map((x) => x.toFixed(3))}`);
    });
    await step("a view that isn't level comes level as it's turned, without a jump", async () => {
      // straight at a face leaning back 20°, as a sketch on it would be seen (its up is far from Z)
      await page.evaluate(() => { const n = [0, -Math.sin(1.2), Math.cos(1.2)], x = [Math.cos(0.5), Math.sin(0.5) * Math.cos(1.2), Math.sin(0.5) * Math.sin(1.2)]; const y = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]]; window.dadcad.vp.setView(n, y, false); });
      const v0 = await view();
      if (Math.abs(v0.right[2]) < 0.2) throw new Error("the test's own view isn't tilted");
      let last = v0.right[2], worst = 0;
      for (let i = 0; i < 12; i++) { await drag(E, 10, 0, 2); const v = await view(); worst = Math.max(worst, Math.abs(v.right[2] - last)); last = v.right[2]; }
      if (!near(last, 0, 1e-6)) throw new Error(`still tilted after 120 px: right.z ${last.toFixed(3)}`);
      if (worst > 0.2) throw new Error(`it jumped: right.z changed by ${worst.toFixed(3)} in one 10 px step`);
    });

    const corner = [20, -15, 20]; // the near top corner, in plain sight from home
    if (!phone) {
      await step("a pan keeps what was grabbed under the pointer (right-drag on a corner)", async () => {
        await home();
        const a = await scr(corner);
        await drag(a, 150, 90, 15, { button: "right" });
        const b = await scr(corner);
        if (!near(b[0] - a[0], 150, 1.5) || !near(b[1] - a[1], 90, 1.5)) throw new Error(`the corner moved ${(b[0] - a[0]).toFixed(1)}, ${(b[1] - a[1]).toFixed(1)} for a drag of 150, 90`);
      });
      await step("the wheel zooms towards what's under the pointer", async () => {
        await home();
        const a = await scr(corner), d0 = (await view()).dist;
        await page.mouse.move(a[0], a[1]);
        for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(20); }
        const b = await scr(corner), d1 = (await view()).dist;
        if (!(d1 < d0 * 0.6)) throw new Error(`didn't zoom in: ${d0.toFixed(1)} → ${d1.toFixed(1)}`);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1.5) throw new Error(`the corner slid ${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(1)} px from under the pointer`);
      });
      await step("Settings → Trackpad: two fingers slide the view, holding what's under the pointer; a pinch still zooms", async () => {
        await home();
        // switched on as a person would: Settings, Display, the Trackpad row
        await page.evaluate(() => { const a = window.dadcad; a.settings.settingsTab = "display"; a.settingsDialog(); });
        const row = page.locator(".toggle-row", { hasText: "Trackpad" });
        await row.waitFor({ state: "visible", timeout: 5000 });
        if ((await row.getAttribute("aria-checked")) !== "false") throw new Error("it starts on");
        await row.click();
        if ((await page.locator(".toggle-row", { hasText: "Trackpad" }).getAttribute("aria-checked")) !== "true") throw new Error("the switch didn't turn on");
        await page.evaluate(() => window.dadcad.closeModal());
        const a = await scr(corner), d0 = (await view()).dist;
        await page.mouse.move(a[0], a[1]);
        // fingers moving left and down: the page would scroll right and up, the part follows the fingers
        for (let i = 0; i < 10; i++) { await page.mouse.wheel(12, -6); await page.waitForTimeout(10); }
        const b = await scr(corner), d1 = (await view()).dist;
        if (Math.abs(d1 - d0) > 1e-6) throw new Error(`a two-finger scroll zoomed: ${d0} → ${d1}`);
        if (!near(b[0] - a[0], -120, 1.5) || !near(b[1] - a[1], 60, 1.5)) throw new Error(`the corner moved ${(b[0] - a[0]).toFixed(1)}, ${(b[1] - a[1]).toFixed(1)} for fingers moving -120, 60`);
        // a pinch arrives as a wheel with Ctrl held: still a zoom, towards the pointer
        await page.keyboard.down("Control"); for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -20); await page.waitForTimeout(10); } await page.keyboard.up("Control");
        if (!((await view()).dist < d1 * 0.6)) throw new Error("a pinch didn't zoom in");
        await page.evaluate(() => { const a = window.dadcad; a.settings.trackpad = false; a.vp.trackpad = false; });
      });
      await step("Shift + the middle button turns the view", async () => {
        await home(); const v0 = await view();
        await page.keyboard.down("Shift"); await drag(E, 100, 0, 10, { button: "middle" }); await page.keyboard.up("Shift");
        const v1 = await view();
        if (Math.abs(v1.dir[0] - v0.dir[0]) < 0.2) throw new Error("the view didn't turn");
        if (!near(v1.dir[2], v0.dir[2], 1e-6) || !near(v1.right[2], 0, 1e-6)) throw new Error("it turned some other way than round Z");
      });
    } else {
      await step("a pinch zooms about what the fingers hold, and it stays between them", async () => {
        await home();
        const a = await scr(corner), d0 = (await view()).dist;
        await finger("pointerdown", 1, a[0] - 40, a[1]); await finger("pointerdown", 2, a[0] + 40, a[1]);
        for (let i = 1; i <= 16; i++) { await finger("pointermove", 1, a[0] - 40 - 5 * i + 2 * i, a[1] + 3 * i); await finger("pointermove", 2, a[0] + 40 + 5 * i + 2 * i, a[1] + 3 * i); }
        const b = await scr(corner), d1 = (await view()).dist;
        await finger("pointerup", 1, 0, 0); await finger("pointerup", 2, 0, 0);
        if (!near(d1 / d0, 80 / 240, 0.02)) throw new Error(`fingers three times as far apart should bring it three times closer: ${d0.toFixed(1)} → ${d1.toFixed(1)}`);
        // the middle of the fingers moved by (32, 48): so did the corner
        if (!near(b[0] - a[0], 32, 1.5) || !near(b[1] - a[1], 48, 1.5)) throw new Error(`the corner is ${(b[0] - a[0]).toFixed(1)}, ${(b[1] - a[1]).toFixed(1)} from where it was grabbed, the fingers' middle 32, 48`);
      });
      await step("a third finger coming and the first one going doesn't make the view jump", async () => {
        await home();
        const d0 = (await view()).dist;
        await finger("pointerdown", 1, 100, 400); await finger("pointerdown", 2, 200, 400);
        await finger("pointermove", 2, 201, 400);
        await finger("pointerdown", 3, 300, 700);
        await finger("pointermove", 3, 300, 690);
        const d1 = (await view()).dist;
        await finger("pointerup", 1, 100, 400);              // fingers 2 and 3 are left, three times as far apart
        await finger("pointermove", 2, 202, 400);
        const d2 = (await view()).dist;
        await finger("pointerup", 2, 202, 400); await finger("pointermove", 3, 320, 600); // one finger left: nothing more
        const d3 = (await view()).dist;
        await finger("pointerup", 3, 320, 600);
        if (!near(d1 / d0, 100 / 101, 0.003)) throw new Error(`before the hand-over: ${d0.toFixed(1)} → ${d1.toFixed(1)}`);
        if (!near(d2 / d1, 1, 0.01)) throw new Error(`the view jumped when the first finger lifted: ${d1.toFixed(1)} → ${d2.toFixed(1)}`);
        if (!near(d3 / d2, 1, 1e-6)) throw new Error("the last finger left down moved the view");
        if (await page.evaluate(() => window.dadcad.vp.busy)) throw new Error("the view still thinks a finger is down");
      });
    }
    await step("turning round what you grab keeps it where it is on screen", async () => {
      // (the whole part in view: it turns round its middle, like turning it in your hand)
      await page.evaluate(() => window.dadcad.vp.home(false));
      const top = await scr([0, 0, 20]), middle = [0, 0, 10];
      const c0 = await scr(middle);
      await drag(top, 120, 40, 20);
      const c1 = await scr(middle);
      if (Math.hypot(c1[0] - c0[0], c1[1] - c0[1]) > 1.5) throw new Error(`the part's middle moved ${Math.hypot(c1[0] - c0[0], c1[1] - c0[1]).toFixed(1)} px while it turned`);
      const v = await view();
      if (!near(v.right[2], 0, 1e-6)) throw new Error("the horizon tilted");
    });
    if (errors.length) { failed++; console.log(`  FAIL ${label}: errors on the page — ${errors.slice(0, 3).join(" | ")}`); }
  } catch (e) { failed++; console.log(`  FAIL ${label}: ${e.message.split("\n")[0]}`); }
  await ctx.close();
}

await run("desktop", false);
await run("phone", true);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
