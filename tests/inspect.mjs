// The Inspect menu by real taps, on a desktop and a phone: every tool opens, says the right thing about a part whose
// answers are known, and puts itself away — with nothing on the console.
// Usage: node tests/inspect.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] };
const prim = (id, shape, params, at, op = "new", targets = []) => ({ id, name: id, type: "primitive", shape, params, plane: XY, offset: at.map(String), rotate: "0", centered: false, op, targets });
// A 60 × 40 × 10 plate with a Ø10 hole and a Ø9.5 pin standing in it (0.25 mm all round), a T on top (two 10 × 10
// ledges), a 0.3 mm fin and a 0.8 mm wall; and a 30 × 30 × 10 block standing 25 mm off the plate.
const PART = [
  prim("base", "box", { width: "60", depth: "40", height: "10" }, [0, 0, 0]),
  prim("hole", "cylinder", { diameter: "10", height: "10" }, [-15, 0, 0], "cut", ["base"]),
  prim("pin", "cylinder", { diameter: "9.5", height: "10" }, [-15, 0, 0]),
  prim("post", "box", { width: "10", depth: "10", height: "20" }, [15, 0, 10], "join", ["base"]),
  prim("cap", "box", { width: "30", depth: "10", height: "5" }, [15, 0, 30], "join", ["base"]),
  prim("fin", "box", { width: "20", depth: "0.3", height: "8" }, [-10, -18, 10], "join", ["base"]),
  prim("wall", "box", { width: "20", depth: "0.8", height: "8" }, [-10, 15, 10], "join", ["base"]),
  prim("block", "box", { width: "30", depth: "30", height: "10" }, [70, 0, 0]),
];

async function run(label, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const idle = async (ms = 250) => { await page.waitForTimeout(ms); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(250); };
  const tapAt = async (x, y) => { phone ? await page.touchscreen.tap(x, y) : await page.mouse.click(x, y); await page.waitForTimeout(250); };
  // a spot on a body's upward face at height z that a tap can only take for that face: the app's own hit test says so
  // there and 8 px either side, or 4 on a crowded face (on a phone a tap near an edge picks the edge)
  const topSpot = (id, z) => page.evaluate(([id, z, touch]) => {
    const a = window.dadcad, v = a.vp, r = v.el.getBoundingClientRect(), [lo, hi] = a.lastResult.bodies.find((b) => b.id === id).bbox;
    const face = (x, y) => { const p = v.pick(x, y, "any", touch); return !!p && p.kind === "face" && p.body === id && p.normal[2] > 0.99; };
    for (const ring of [8, 4]) for (let i = 1; i < 24; i++) for (let j = 1; j < 24; j++) {
      const s = v.worldToScreen([lo[0] + ((hi[0] - lo[0]) * i) / 24, lo[1] + ((hi[1] - lo[1]) * j) / 24, z]), x = s[0] + r.left, y = s[1] + r.top;
      if ([[0, 0], [ring, 0], [-ring, 0], [0, ring], [0, -ring]].every(([dx, dy]) => face(x + dx, y + dy))) return [x, y];
    }
    throw new Error(`no clear spot on top of ${id}`);
  }, [id, z, phone]);
  const pickTops = async () => { for (const [id, z] of [["base", 10], ["block", 10]]) { const s = await topSpot(id, z); await tapAt(s[0], s[1]); await idle(); } };
  const panel = () => page.evaluate(() => (document.querySelector(".panel.open")?.innerText ?? "").replace(/\s+/g, " "));
  const press = (sel, text) => page.evaluate(([sel, text]) => { const b = [...document.querySelectorAll(sel)].find((e) => !text || e.textContent.trim() === text || e.textContent.includes(text)); if (!b) throw new Error(`no ${sel} "${text ?? ""}"`); b.click(); }, [sel, text]);
  const close = async () => { await page.evaluate(() => window.dadcad.exitMode()); await idle(300); };
  const home = async () => { await page.evaluate(() => { const a = window.dadcad; a.vp.setView([1, -1.3, 1], [0, 0, 1], false); a.vp.fit(false); }); await page.waitForTimeout(400); };
  const want = (text, re, what) => { if (!re.test(text)) throw new Error(`${what}: "${text.slice(0, 300)}"`); };
  const step = async (name, fn) => {
    try { await fn(); console.log(`  ok   ${label}: ${name}`); }
    catch (e) { failed++; console.log(`  FAIL ${label}: ${name} — ${e.message.split("\n")[0]}`); await page.evaluate(() => { const a = window.dadcad; a.closeModal?.(); if (a.mode !== "model") a.exitMode(); }).catch(() => {}); }
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
    await page.evaluate(() => window.dadcad.newProject()); await idle();
    await page.evaluate((f) => { const a = window.dadcad; a.doc.features.push(...f); a.commit("part"); }, PART); await idle(800);
    const bad = await page.evaluate(() => [...window.dadcad.status.entries()].filter(([, s]) => s.error).map(([k, s]) => `${k}: ${s.error}`));
    if (bad.length) throw new Error("the part didn't build: " + bad.join("; "));
    await home();

    await step("Measure: two faces, 25 mm apart along X, drawn where it is", async () => {
      await page.evaluate(() => window.dadcad.enterMeasure()); await idle(600);
      want(await panel(), /Tap one or two/, "nothing picked yet");
      await pickTops();
      const kinds = await page.evaluate(() => window.dadcad.measurePicks.map((p) => p.kind).join(","));
      if (kinds !== "face,face") throw new Error(`picked ${kinds}`);
      const t = await panel();
      want(t, /Minimum distance 25 mm/, "the distance");
      want(t, /Angle between faces 0°/, "the angle");
      want(t, /ΔX 25 mm ΔY 0 mm ΔZ 0 mm/, "which way it runs (between the closest points, not the taps)");
      const tag = await page.evaluate(() => [...document.querySelectorAll(".measure-tag")].map((e) => e.innerText).join(","));
      if (tag !== "25 mm") throw new Error(`tag "${tag}"`);
      if (!(await page.evaluate(() => !!window.dadcad.vp.spanObj))) throw new Error("no line drawn between the closest points");
      await close();
      const left = await page.evaluate(() => ({ span: !!window.dadcad.vp.spanObj, tags: document.querySelectorAll(".measure-tag").length, open: !!document.querySelector(".panel.open") }));
      if (left.span || left.tags || left.open) throw new Error("left behind: " + JSON.stringify(left));
    });

    await step("Mass & Size: volume, weight, and a centre of mass with its unit", async () => {
      await page.evaluate(() => window.dadcad.showProperties()); await idle(500);
      const t = await page.evaluate(() => (document.querySelector(".modal")?.innerText ?? "").replace(/\s+/g, " "));
      await page.evaluate(() => window.dadcad.closeModal()); await idle(300);
      want(t, /Bounding box 115 × 40 × 35 mm/, "the size");
      // 24000 − 785.4 + 2000 + 1500 + 48 + 128 (the plate) + 708.8 (the pin) + 9000 (the block) = 36599 mm³
      want(t, /Volume 36\.6 cm³/, "the volume");
      want(t, /Weight if solid 45\.4 g/, "the weight in PLA");
      want(t, /Center of mass -?[\d.]+, -?[\d.]+, -?[\d.]+ mm/, "the centre of mass");
    });

    await step("Overlaps: none here", async () => {
      await page.evaluate(() => window.dadcad.checkInterference()); await idle(500);
      const t = await page.evaluate(() => [...document.querySelectorAll(".toast")].map((e) => e.innerText).join(" | "));
      want(t, /No overlaps/, "the toast");
    });

    await step("Section: the cut area through the middle, each way; the slider's ends cut nothing", async () => {
      await page.evaluate(() => window.dadcad.enterSection()); await idle(800);
      // front to back through y = 0: plate 600 − hole 100 + pin 95 + post 200 + cap 150 + block 300
      await press(".panel.open .seg", "XZ"); await idle(600);
      want(await panel(), /Position 0 mm .*Cut area 1245 mm²/, "XZ at 0");
      await press(".panel.open .seg", "XY"); await idle(600);
      // level at z = 17.5: the post 100, the fin 6 and the wall 16
      want(await panel(), /Position 17\.5 mm .*Cut area 122 mm²/, "XY at 17.5");
      for (const end of ["min", "max"]) {
        await page.evaluate((end) => { const s = document.querySelector(".panel.open input[type=range]"); s.value = s[end]; s.dispatchEvent(new Event("input", { bubbles: true })); }, end); await idle(300);
        want(await panel(), /Cut area 0 mm²/, `the slider at its ${end}`);
      }
      await press(".panel.open .toggle-row"); await idle(300);
      await close();
      if (await page.evaluate(() => !!window.dadcad.vp.section)) throw new Error("the part is still cut after closing");
    });

    await step("Print-in-place gaps: the pin's 0.25 mm found at 0.3, passed at 0.2; x-ray put back", async () => {
      const xray = await page.evaluate(() => window.dadcad.xray);
      await page.evaluate(() => window.dadcad.enterClearance()); await idle(1500);
      want(await panel(), /1 place closer than 0\.3 mm .*0\.25 mm apart — needs 0\.3 mm/, "at 0.3");
      await press(".panel.open .suggestion"); await idle(900);
      const tag = await page.evaluate(() => [...document.querySelectorAll(".measure-tag")].map((e) => e.innerText).join(","));
      if (tag !== "0.25 mm") throw new Error(`tag "${tag}"`);
      await press(".panel.open .seg", "0.2"); await idle(1500);
      want(await panel(), /Every body is at least 0\.2 mm from the others/, "at 0.2");
      await press(".panel.open .seg", "0.3"); await idle(1200);
      await close();
      if ((await page.evaluate(() => window.dadcad.xray)) !== xray) throw new Error("x-ray left on");
    });

    await step("Thin walls: the 0.3 mm fin is too thin, the 0.8 mm wall and the pin's gap are fine at 0.4", async () => {
      await home();
      await page.evaluate(() => { const a = window.dadcad; a.settings.nozzle = "0.4"; a.enterThin(); }); await idle(1500);
      const a = await page.evaluate(() => window.dadcad.thinState.result.area);
      // (both sides of the 20 × 8 fin; the 0.8 mm wall read "one line wide" and the gap "will close up" until v0.26.1)
      if (Math.abs(a.tooThin - 320) > 4 || a.oneLine > 0.05 || a.narrowGap > 0.05) throw new Error(JSON.stringify(a));
      want(await panel(), /Too thin to print as drawn \(under 0\.4 mm\) 320 mm²/, "the panel");
      await press(".panel.open .chip", "Show me"); await idle(900);
      await press(".panel.open .seg", "0.6"); await idle(1500);
      const b = await page.evaluate(() => window.dadcad.thinState.result.area);
      if (Math.abs(b.oneLine - 320) > 4 || b.narrowGap < 500) throw new Error("at 0.6: " + JSON.stringify(b));
      want(await panel(), /Gaps narrower than 0\.3 mm/, "the gap limit at 0.6");
      await press(".panel.open .seg", "0.4"); await idle(1200);
      await close();
    });

    await step("Print Check: 200 mm² of ledge, a footprint that reads X × Y, three orientations offered", async () => {
      await home();
      await page.evaluate(() => window.dadcad.enterPrint()); await idle(1500);
      const t = await panel();
      want(t, /Overhangs 200 mm²/, "the overhangs");
      want(t, /Height 35 mm Footprint 115 × 40 mm/, "height and footprint");
      want(t, /Measured from straight up/, "which way the angle is measured");
      await press(".panel.open .chip", "Find best orientation"); await idle(900);
      const n = await page.evaluate(() => document.querySelectorAll(".panel.open .suggestion").length);
      if (n !== 3) throw new Error(`${n} orientations`);
      await close();
    });

    await step("Avoid supports: a spot is shown from underneath, and Fix all leaves none", async () => {
      await home();
      await page.evaluate(() => window.dadcad.enterSupports()); await idle(1500);
      want(await panel(), /2 spots need support/, "the count");
      await press(".panel.open .sup-row"); await idle(1200);
      // (from above, the "spot" on screen was the top of the cap: what needs support faces down)
      const d = await page.evaluate(() => window.dadcad.vp.viewDir());
      if (!(d[2] < -0.1)) throw new Error(`looking from above: ${d.map((x) => x.toFixed(2))}`);
      await press(".panel.open .sup-all"); await idle(2500);
      want(await panel(), /Nothing needs support/, "after the fixes");
      const errs = await page.evaluate(() => [...window.dadcad.status.entries()].filter(([, s]) => s.error).map(([k, s]) => `${k}: ${s.error}`));
      if (errs.length) throw new Error(errs.join("; "));
      await close();
    });

    await step("a part in inches: lengths in inches, areas in square inches, volumes in cubic inches", async () => {
      // a 2 × 2 × 0.5 in plate and a 1 × 1 × 0.5 in block 1.5 in off it, with a 1 × 1 × 1 in block sunk half into the plate
      await page.evaluate(() => window.dadcad.newProject()); await idle();
      await page.evaluate((f) => { const a = window.dadcad; a.doc.units = "in"; a.doc.features.push(...f); a.commit("part"); }, [
        prim("base", "box", { width: "2", depth: "2", height: "0.5" }, [0, 0, 0]),
        prim("block", "box", { width: "1", depth: "1", height: "0.5" }, [3, 0, 0]),
        prim("sunk", "box", { width: "1", depth: "1", height: "1" }, [0, 0, 0.25]),
      ]); await idle(800);
      await home();
      await page.evaluate(() => window.dadcad.checkInterference()); await idle(500);
      // 1 × 1 × 0.25 in of the sunk block is inside the plate (it read 4096.77 mm³ in an inch part until v0.26.1)
      want(await page.evaluate(() => [...document.querySelectorAll(".toast")].map((e) => e.innerText).join(" | ")), /: 0\.25 in³/, "the overlap");
      await page.evaluate(() => { const a = window.dadcad; a.setBodyMeta("sunk", { ...(a.doc.bodies.sunk ?? { name: "sunk" }), visible: false }); }); await idle(600);
      await page.evaluate(() => window.dadcad.enterMeasure()); await idle(600);
      for (const [id, z] of [["base", 12.7], ["block", 12.7]]) { const s = await topSpot(id, z); await tapAt(s[0], s[1]); await idle(); }
      const t = await panel();
      await close();
      want(t, /Minimum distance 1\.5 in/, "the distance");
      // (areas were the mm² figure over 25.4 with "in²" after it until v0.26.1: this face read 25.4 in²)
      want(t, /Flat face area 1 in² Angle/, "the block's top: 1 in²");
      want(t, /ΔX 1\.5 in ΔY 0 in ΔZ 0 in/, "which way it runs");
    });

    if (errors.length) { failed++; console.log(`  FAIL ${label}: page errors — ${errors[0]}`); }
  } catch (e) { failed++; console.log(`  FAIL ${label}: ${e.message.split("\n")[0]}`); }
  finally { await ctx.close(); }
}

await run("desktop", false);
await run("phone", true);
await browser.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
