// Bed grid and build volume test, on a desktop and a phone: the floor grid covers exactly the printer's bed (centred
// on the origin), the build-volume button under Home shows a box the size of the printer's whole printable space and
// lights up, a new bed size in Settings resizes both at once, the box hides with the grid (in a sketch) and the
// button with it, and the choice is remembered after a reload.
// Usage: node tests/buildvolume.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what) => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}`); } };
const near = (a, b) => Math.abs(a - b) < 1e-6;

for (const phone of [false, true]) {
  const label = phone ? "phone" : "desktop";
  console.log(label);
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const ready = async () => { await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.vp, null, { timeout: 180000 }); await page.waitForTimeout(300); };
  await page.goto(url);
  await ready();

  // the floor grid's extent and the build volume's box, read off the scene
  const scene = () => page.evaluate(() => {
    const vp = window.dadcad.vp;
    const ext = (o) => { o.updateMatrixWorld(true); const box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      o.traverse((c) => { const p = c.geometry?.attributes?.position; if (!p) return; for (let i = 0; i < p.count; i++) for (const [k, f] of [[0, "getX"], [1, "getY"], [2, "getZ"]]) { const v = p[f](i); box.min[k] = Math.min(box.min[k], v); box.max[k] = Math.max(box.max[k], v); } });
      return box; };
    return { grid: ext(vp.grid), vol: ext(vp.buildVol), volShown: vp.buildVol.visible, on: !!window.dadcad.settings.buildVolume, bed: window.dadcad.bedSize() };
  });
  const tap = async (sel) => { const el = page.locator(sel).first(); phone ? await el.tap() : await el.click(); await page.waitForTimeout(250); };
  const setBed = (b) => page.evaluate((b) => { const app = window.dadcad; app.settings.bed = b.join("x"); app.settings.printer = "custom"; app.saveSettings(); }, b);

  // start from a known printer and the box off
  await setBed([256, 256, 256]);
  await page.evaluate(() => window.dadcad.setBuildVolumeShown(false));
  let s = await scene();
  check(near(s.grid.min[0], -128) && near(s.grid.max[0], 128) && near(s.grid.min[1], -128) && near(s.grid.max[1], 128), `the grid covers the 256 × 256 bed, centred (x ${s.grid.min[0]}…${s.grid.max[0]}, y ${s.grid.min[1]}…${s.grid.max[1]})`);
  check(!s.volShown, "the build volume starts hidden");

  // the button shows it, lit
  await tap(".vol-btn");
  s = await scene();
  check(s.on && s.volShown, "the button under Home shows the build volume");
  check(await page.locator(".vol-btn").getAttribute("aria-pressed") === "true", "the button is lit while it's shown");
  check(near(s.vol.min[0], -128) && near(s.vol.max[0], 128) && near(s.vol.min[2], 0) && near(s.vol.max[2], 256), "the box is the printer's whole space, standing on the bed");

  // a different printer: both follow at once, not square, not cubic
  await setBed([250, 210, 220]);
  s = await scene();
  check(near(s.grid.min[0], -125) && near(s.grid.max[0], 125) && near(s.grid.min[1], -105) && near(s.grid.max[1], 105), "a new bed size resizes the grid (250 × 210)");
  check(near(s.vol.max[0], 125) && near(s.vol.max[1], 105) && near(s.vol.max[2], 220), "…and the build volume (250 × 210 × 220)");
  check((await page.locator(".vol-btn").getAttribute("title")).includes("250 × 210 × 220"), "the button's label gives the new size");

  // the grid's squares still follow the part's size; its edge stays the bed
  await page.evaluate(() => window.dadcad.vp.buildGrid(1));
  s = await scene();
  check(near(s.grid.max[0], 125) && near(s.grid.max[1], 105), "fine squares (1 mm) keep to the bed's edge");

  // hidden with the grid (sketches), and the button with it
  await page.evaluate(() => { window.dadcad.vp.setGridVisible(false); document.body.dataset.mode = "sketch"; });
  s = await scene();
  check(!s.volShown, "the box hides while the grid is hidden (in a sketch)");
  check(!(await page.locator(".vol-btn").isVisible()), "the button isn't shown in a sketch");
  await page.evaluate(() => { window.dadcad.vp.setGridVisible(true); document.body.dataset.mode = "model"; });
  s = await scene();
  check(s.volShown, "back to the model, the box comes back");

  // remembered on this device
  await page.reload();
  await ready();
  s = await scene();
  check(s.on && s.volShown && near(s.grid.max[0], 125), "after a reload the box is still on and the grid still the bed");

  // put things back for the next run
  await setBed([256, 256, 256]);
  await page.evaluate(() => window.dadcad.setBuildVolumeShown(false));
  check(errors.length === 0, `no page errors${errors.length ? ": " + errors.join(" | ") : ""}`);
  await ctx.close();
}
await browser.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
