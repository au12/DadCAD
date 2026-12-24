// Inspect by real taps, on a desktop and a phone: Measure, Section and Print check open, say the right thing about a part
// whose answers are known, fix what they offer to fix, and put themselves away — with nothing on the console.
// Usage: node tests/inspect.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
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
  const tags = () => page.evaluate(() => [...document.querySelectorAll(".measure-tag")].map((e) => e.innerText).join(","));
  /** the check has run (and said which way up is best) */
  const settled = async () => { await idle(500); await page.waitForFunction(() => { const c = window.dadcad.printCheck; return !!c.checked && !c.busy; }, null, { timeout: 120000 }); await idle(300); };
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

    await step("the menu: three tools, each with a line saying what it's for", async () => {
      const b = await page.evaluate(() => { const e = [...document.querySelectorAll(".dock button")].find((x) => /Inspect/.test(x.textContent + x.title)); const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
      await tapAt(b[0], b[1]); await idle(300);
      const rows = await page.evaluate(() => [...document.querySelectorAll(".tray button")].filter((e) => e.getClientRects().length).map((e) => e.innerText.replace(/\s+/g, " ").trim()));
      const at = (re) => rows.findIndex((r) => re.test(r));
      if (rows.length !== 3 || at(/^Measure.*Sizes, distances, wall thickness, weight/) !== 0 || at(/^Section.*Cut it open and look inside/) !== 1 || at(/^Print check.*What could go wrong, and how to fix it/) !== 2) throw new Error(JSON.stringify(rows));
      await page.keyboard.press("Escape"); await idle(300);
    });

    await step("Measure: the whole part, one face, then two faces 25 mm apart, drawn where it is", async () => {
      await page.evaluate(() => window.dadcad.measure.enter()); await idle(600);
      const all = await panel();
      // 24000 − 785.4 + 2000 + 1500 + 48 + 128 (the plate) + 708.8 (the pin) + 9000 (the block) = 36599 mm³, of 1.24 g/cm³
      want(all, /115 × 40 × 35 mm All 3 bodies together: across, front to back, tall/, "the size of it all");
      want(all, /45 g in/, "what it weighs in PLA");
      await press(".panel.open .pc-foot", "More"); await idle(200);
      want(await panel(), /Volume 36\.6 cm³ .*Center of mass -?[\d.]+, -?[\d.]+, -?[\d.]+ mm/, "under More");
      await press(".panel.open .pc-foot", "More"); await idle(600);
      const s = await topSpot("block", 10); await tapAt(s[0], s[1]); await idle();
      want(await panel(), /30 × 30 mm Flat face Thick here 10 mm/, "one face");
      if ((await tags()) !== "10 mm") throw new Error(`the thickness isn't drawn: "${await tags()}"`);
      const q = await topSpot("base", 10); await tapAt(q[0], q[1]); await idle();
      const t = await panel();
      want(t, /25 mm Between the two flat faces, the shortest way/, "the distance");
      want(t, /Angle Parallel/, "the angle");
      want(t, /Along X, Y, Z -25, 0, 0 mm/, "which way it runs (between the closest points, not the taps)");
      if ((await tags()) !== "25 mm") throw new Error(`tag "${await tags()}"`);
      if (!(await page.evaluate(() => !!window.dadcad.vp.spanObj))) throw new Error("no line drawn between the closest points");
      await page.evaluate(() => window.dadcad.backStep()); await idle();
      want(await panel(), /All 3 bodies together/, "Back lets the picks go first");
      await close();
      const left = await page.evaluate(() => ({ span: !!window.dadcad.vp.spanObj, tags: document.querySelectorAll(".measure-tag").length, open: !!document.querySelector(".panel.open") }));
      if (left.span || left.tags || left.open) throw new Error("left behind: " + JSON.stringify(left));
    });

    await step("Section: the cut's area through the middle, each way; the slider's ends cut nothing; a hole is cut through its middle", async () => {
      await page.evaluate(() => window.dadcad.sectionView.enter()); await idle(800);
      // front to back through y = 0: plate 600 − hole 100 + pin 95 + post 200 + cap 150 + block 300
      await press(".panel.open .seg", "Front"); await idle(600);
      want(await panel(), /Where to cut 0 mm .*Area of the cut 12\.45 cm²/, "from the front, at 0");
      await press(".panel.open .seg", "Top"); await idle(600);
      // level at z = 17.5: the post 100, the fin 6 and the wall 16
      want(await panel(), /Where to cut 17\.5 mm .*Area of the cut 122 mm²/, "from the top, at 17.5");
      for (const end of ["min", "max"]) {
        await page.evaluate((end) => { const s = document.querySelector(".panel.open input[type=range]"); s.value = s[end]; s.dispatchEvent(new Event("input", { bubbles: true })); }, end); await idle(300);
        want(await panel(), /Area of the cut 0 mm²/, `the slider at its ${end}`);
      }
      await press(".panel.open .seg", "Side"); await idle(500);
      await page.evaluate(async () => { const a = window.dadcad, m = a.lastResult.bodies.find((b) => b.id === "base"), i = m.faceTypes.indexOf("CYLINDRE"); await a.sectionView.pick({ kind: "face", body: "base", index: i, faceType: "CYLINDRE", point: [-11, 3, 5] }); }); await idle(400);
      want(await panel(), /Where to cut -15 mm/, "a tap on the hole's wall cuts through its middle");
      await press(".panel.open .btn", "Show the other half"); await idle(300);
      await close();
      if (await page.evaluate(() => !!window.dadcad.vp.section)) throw new Error("the part is still cut after closing");
    });

    await step("Print check: what's wrong, worst first, numbered on the part; what's fine is said too", async () => {
      await home();
      await page.evaluate(() => { const a = window.dadcad; a.settings.nozzle = "0.4"; a.settings.layer = "0.2"; a.settings.steep = "45"; a.settings.bridge = "10"; a.enterPrint(); }); await settled();
      const t = await panel();
      want(t, /2 things to fix first/, "how it stands");
      want(t, /1 Body 1: Shelf hangs in the air × 2 10 mm out, nothing below it/, "the T's two ledges, one row");
      want(t, /2 Body 1: Thin wall 0\.3 mm: thinner than the nozzle/, "the fin (the 0.8 mm wall is two lines: fine)");
      want(t, /3 Bodies will stick together Body 1 and Body 2, 0\.25 mm apart/, "the pin, a hair too close");
      if (/0\.8 mm/.test(t)) throw new Error("the 0.8 mm wall is in it: " + t);
      const pins = await page.evaluate(() => [...document.querySelectorAll(".pc-pin")].map((e) => e.textContent).join(","));
      if (pins !== "1,2,3") throw new Error(`numbers on the part: ${pins}`);
    });

    await step("…a row opens its card: why, a picture, what to do; Back goes to the list", async () => {
      await press(".panel.open .pc-row", "Shelf hangs"); await idle(900);
      const c = await panel();
      want(c, /Plastic can't be printed onto air\. This sticks out 10 mm with nothing below it, so it droops\./, "why");
      if (!(await page.evaluate(() => !!document.querySelector(".panel.open .pc-pic svg")))) throw new Error("no picture");
      // (what needs holding up faces down: it's looked at from underneath)
      const d = await page.evaluate(() => window.dadcad.vp.viewDir());
      if (!(d[2] < -0.1)) throw new Error(`looking from above: ${d.map((x) => x.toFixed(2))}`);
      await press(".panel.open .icon-btn[aria-label='The next one']"); await idle(700);
      want(await panel(), /thinner than one is left out|A wall thinner than one/, "the next one");
      await page.evaluate(() => window.dadcad.backStep()); await idle(400);
      want(await panel(), /2 things to fix first/, "back at the list");
    });

    await step("…fixed at once: the ledges are filled in, and off the list", async () => {
      await press(".panel.open .pc-row", "Shelf hangs"); await idle(600);
      await press(".panel.open .pc-opts .btn", "Fill underneath"); await settled();
      want(await panel(), /1 thing to fix first/, "one down");
      if (/Shelf/.test(await panel())) throw new Error("still there: " + (await panel()));
      await press(".panel.open .pc-row", "Thin wall"); await idle(600);
      await press(".panel.open .pc-opts .btn", "Thicken it to 0.8 mm"); await settled();
      want(await panel(), /Prints, with one thing to know/, "only the pin left");
      const errs = await page.evaluate(() => [...window.dadcad.status.entries()].filter(([, s]) => s.error).map(([k, s]) => `${k}: ${s.error}`));
      if (errs.length) throw new Error(errs.join("; "));
    });

    await step("…what's meant to be is left alone, and can be put back", async () => {
      await press(".panel.open .pc-row", "stick together"); await idle(600);
      await press(".panel.open .pc-opts .btn", "It's meant to be"); await idle(500);
      want(await panel(), /Ready to print/, "nothing left");
      want(await panel(), /1 left as it is/, "…and it says so");
      await press(".panel.open .pc-foot", "left as it is"); await idle(300);
      await press(".panel.open .chip", "Put back"); await settled();
      want(await panel(), /Bodies will stick together/, "back on the list");
    });

    await step("…ways up, strength, a finer nozzle", async () => {
      await press(".panel.open .pc-tile", "Which way up"); await idle(400);
      await page.waitForFunction(() => document.querySelectorAll(".panel.open .pc-list .pc-row").length > 2, null, { timeout: 60000 });
      want(await panel(), /As it is now/, "the way it stands is one of them");
      await page.evaluate(() => window.dadcad.backStep()); await idle(300);
      await press(".panel.open .pc-tile", "Strength"); await idle(400);
      want(await panel(), /A print splits most easily between its layers/, "what it's about");
      await page.evaluate(() => window.dadcad.backStep()); await idle(300);
      await press(".panel.open .pc-link", "Change"); await idle(400);
      await page.evaluate(() => { const s = [...document.querySelectorAll(".panel.open .field")].find((f) => /^Nozzle/.test(f.querySelector(".field-label")?.textContent ?? "")); [...s.querySelectorAll("button")].find((x) => x.textContent.trim() === "0.6").click(); }); await idle(500);
      await press(".panel.open .btn", "Done"); await settled();
      // (two lines of 0.6: both walls are one now, and the pin needs 0.45)
      want(await panel(), /0\.6 nozzle/, "the printer line"); want(await panel(), /Thin wall/, "a 0.8 mm wall is one line of 0.6");
      await page.evaluate(() => { window.dadcad.settings.nozzle = "0.4"; });
      await close();
      const left = await page.evaluate(() => ({ pins: document.querySelectorAll(".pc-pin").length, open: !!document.querySelector(".panel.open"), xray: window.dadcad.xray }));
      if (left.pins || left.open || left.xray) throw new Error("left behind: " + JSON.stringify(left));
    });

    await step("Test print: one hole on its own in four sizes; the one that fits goes into the part", async () => {
      await home();
      await page.evaluate(() => window.dadcad.enterPrint()); await settled();
      await press(".panel.open .pc-tile", "Test print"); await idle(500);
      want(await panel(), /Tap it on the part: a hole, a peg, a thread or a clip/, "it asks for a spot");
      await page.evaluate(() => { const a = window.dadcad, m = a.lastResult.bodies.find((b) => b.id === "base"); a.printCheck.trial.onPick({ kind: "face", body: "base", index: m.faceTypes.indexOf("CYLINDRE"), faceType: "CYLINDRE", point: [-10, 0, 5], normal: [-1, 0, 0] }); }); await idle(1500);
      const t = await panel();
      want(t, /Hole Ø10/, "what was tapped");
      const on = await page.evaluate(() => [...document.querySelectorAll(".panel.open .tp-sizes .chip.on")].map((e) => e.textContent.trim()).join(" "));
      if (on !== "10 10.1 10.2 10.3") throw new Error(`sizes: ${on}`);
      if (!(await page.evaluate(() => (document.querySelector(".panel.open .tp-pic img")?.naturalWidth ?? 0) > 100))) throw new Error("no picture of it");
      const [file] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), press(".panel.open .btn", "Save as 3MF")]);
      if (!/test .*10.*\.3mf$/i.test(file.suggestedFilename())) throw new Error(`saved as ${file.suggestedFilename()}`);
      await idle(400);
      want(await panel(), /Which one fits best\?/, "then it asks");
      await press(".panel.open .chip", "10.2"); await idle(300);
      want(await panel(), /10\.2 mm fits/, "the answer");
      await press(".panel.open .btn.primary"); await settled();
      const d = await page.evaluate(async () => { const a = window.dadcad, m = a.lastResult.bodies.find((b) => b.id === "base"), f = await a.kernel.faceInfo("base", m.faceTypes.indexOf("CYLINDRE")); return 2 * f.radius; });
      if (Math.abs(d - 10.2) > 1e-6) throw new Error(`the hole is Ø${d} now`);
      await close();
    });

    await step("Calibrate: the hole gauge is made, and the holes it says fit are what exports go by", async () => {
      await page.evaluate(() => window.dadcad.calibrate.open()); await idle(300);
      const modal = () => page.evaluate(() => document.querySelector(".modal .cal")?.innerText.replace(/\s+/g, " ") ?? "");
      want(await modal(), /Holes .*Threads .*Overhangs and bridges/, "the three of them");
      await press(".modal .pc-row", "Holes"); await page.waitForFunction(() => document.querySelector(".modal .tp-pic img"), null, { timeout: 60000 });
      const tapChip = (label, say) => page.evaluate(([l, t]) => { const f = [...document.querySelectorAll(".modal .field")].find((x) => x.querySelector(".field-label").textContent === l); [...f.querySelectorAll(".chip")].find((x) => x.textContent === t).click(); }, [label, say]);
      await tapChip("Holes lying flat", ".2"); await idle(200); await tapChip("Holes on their side", ".3"); await idle(200);
      want(await modal(), /Holes are made 0\.2 mm wider \(0\.3 mm on their side\)/, "what it does with it");
      const f = await page.evaluate(() => { const f = window.dadcad.settings.fit; return [f.on, +f.holes, +f.side].join(); });
      if (f !== "true,0.2,0.3") throw new Error(`kept: ${f}`);
      await page.evaluate(() => { const a = window.dadcad; a.closeModal?.(); document.querySelector(".modal")?.click?.(); a.settings.fit = { on: false, holes: "0.2", threads: "0" }; a.saveSettings(); }); await page.keyboard.press("Escape"); await idle(300);
    });

    await step("the old tools are found by their names in the search", async () => {
      for (const [say, is] of [["thin walls", "Print check"], ["avoid supports", "Print check"], ["mass", "Measure"], ["overlap", "Print check"], ["print in place", "Print check"]]) {
        await page.evaluate(() => window.dadcad.openSearch()); await idle(150);
        await page.locator(".pal-input").fill(say); await idle(150);
        const top = await page.evaluate(() => [...document.querySelectorAll(".pal-row")].slice(0, 3).map((e) => e.textContent));
        if (!top.some((t) => t.includes(is))) throw new Error(`"${say}" finds ${top.join(" / ") || "nothing"}`);
        await page.keyboard.press("Escape"); await idle(150);
      }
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
      await page.evaluate(() => window.dadcad.enterPrint()); await settled();
      await press(".panel.open .pc-row", "Bodies overlap"); await idle(500);
      // 1 × 1 × 0.25 in of the sunk block is inside the plate
      want(await panel(), /They share 0\.25 in³ of space/, "the overlap");
      await close();
      await page.evaluate(() => { const a = window.dadcad; a.setBodyMeta("sunk", { ...(a.doc.bodies.sunk ?? { name: "sunk" }), visible: false }); }); await idle(600);
      await page.evaluate(() => window.dadcad.measure.enter([])); await idle(600);
      const s = await topSpot("block", 12.7); await tapAt(s[0], s[1]); await idle();
      want(await panel(), /1 × 1 in Flat face Thick here 0\.5 in/, "the block's top");
      await press(".panel.open .pc-foot", "More"); await idle(200);
      want(await panel(), /Area 1 in²/, "its area: 1 in²");
      const q = await topSpot("base", 12.7); await tapAt(q[0], q[1]); await idle();
      const t = await panel(); await close();
      want(t, /1\.5 in Between the two flat faces/, "the distance");
      want(t, /Along X, Y, Z -1\.5, 0, 0 in/, "which way it runs");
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
