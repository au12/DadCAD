// UI test of files coming in without a menu, desktop + phone: an STL dropped on the window opens the import in the main
// view (the mesh on screen at once), its steps come back, a step chip lights its faces, Confirm puts them in the
// timeline; the same file again is remembered. A picture dropped in the model opens a sketch with the photo tool; an
// SVG pasted into a sketch becomes lines; a picture pasted into a sketch goes to the photo tool. Brought in as a plain solid,
// a hole tapped is made a step; the file saved tilted is stood square.
// Usage: node tests/import.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const stl = readFileSync(new URL("./fixtures/mesh/usb-c-connector.stl", import.meta.url)).toString("base64");

async function run(label, phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
  // (the desktop as a four-core machine, as CI's is: the import then runs two workers and builds the plain solid on the
  // other one, which is the case that failed on CI for v0.25.0 and never on a two-core machine)
  if (!phone) await ctx.addInitScript(() => Object.defineProperty(navigator, "hardwareConcurrency", { get: () => 4 }));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const check = (name, ok, detail = "") => { if (ok) console.log(`  ok   ${label}: ${name}`); else { failed++; console.log(`  FAIL ${label}: ${name}${detail ? " — " + detail : ""}`); } };
  const tap = async (loc) => { phone ? await loc.tap() : await loc.click(); await page.waitForTimeout(250); };
  const drop = (b64, name, type) => page.evaluate(([b64, name, type]) => {
    const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const dt = new DataTransfer(); dt.items.add(new File([u8], name, { type }));
    window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true }));
    window.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [b64, name, type]);
  const png = () => page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 320; c.height = 240; const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, 320, 240); g.fillStyle = "#335"; g.fillRect(60, 50, 200, 140);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const s = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result.split(",")[1]); fr.readAsDataURL(blob); });
    return s;
  });
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
    await page.evaluate(() => window.dadcad.newProject()); await page.waitForTimeout(600);
    // ---- drop an STL
    const t0 = Date.now();
    await drop(stl, "usb-c-connector.stl", "");
    await page.waitForFunction(() => document.body.dataset.mode === "import" && document.querySelector(".imp-panel"), null, { timeout: 5000 });
    const shown = await page.evaluate(() => window.dadcad.vp.overlayGroup.children.some((g) => g.children.some((o) => o.isMesh)));
    check("dropped STL: the import opens in the main view, the mesh on screen", shown, `after ${Date.now() - t0} ms`);
    await page.waitForFunction(() => /sketch/.test(document.querySelector(".imp-line")?.textContent ?? ""), null, { timeout: 120000 });
    const line = await page.evaluate(() => document.querySelector(".imp-line").textContent);
    check("its steps come back: sketches and steps in one plain line", /\d+ sketches?, \d+ steps?/.test(line), line);
    const chip = page.locator("button.imp-chip-step").first();
    await tap(chip);
    const lit = await page.evaluate(() => document.querySelector("button.imp-chip-step.on") != null && document.querySelector(".imp-sel") != null);
    check("a step chip lights up and offers to leave it in the solid", lit);
    await tap(page.locator(".btn.primary.confirm"));
    await page.waitForTimeout(800);
    const feats = await page.evaluate(() => window.dadcad.doc.features.map((f) => f.type));
    check("Confirm puts the sketches and steps in the timeline", feats.includes("sketch") && feats.includes("fillet") && feats.includes("hole") && (await page.evaluate(() => document.body.dataset.mode)) === "model", JSON.stringify(feats));
    // (where its first hole is: Make this a step taps it, below)
    const holeAt = await page.evaluate(() => {
      const h = window.dadcad.doc.features.find((f) => f.type === "hole");
      const o = h.plane.origin, x = h.plane.xDir, n = h.plane.normal, d = +h.diameter + (h.fit === "sliding" ? 0.4 : h.fit === "snug" ? 0.2 : h.fit === "loose" ? 0.6 : 0), [px, py] = h.points[0].map(Number);
      const y = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
      return [0, 1, 2].map((k) => o[k] + x[k] * (px + d / 2) + y[k] * py - n[k] * 1);
    });
    // ---- the same file again: remembered
    await page.evaluate(() => window.dadcad.newProject()); await page.waitForTimeout(500);
    await drop(stl, "usb-c-connector.stl", "");
    await page.waitForFunction(() => /sketch/.test(document.querySelector(".imp-line")?.textContent ?? ""), null, { timeout: 20000 });
    const remembered = await page.evaluate(() => document.querySelector(".imp-tag")?.textContent ?? "");
    check("the same file again comes back at once, remembered", /Remembered/.test(remembered), remembered);
    // ---- brought in as a plain solid, then a hole tapped: Make this a step
    await tap(page.locator(".m2s-choice .seg", { hasText: "Solid" }));
    // (wait for the plain solid itself: Confirm never makes you wait, so pressed before it's ready it brings the mesh
    // in and offers the solid later — CI got that (four cores: the plain solid is built on a second worker, from
    // scratch), and then no chip. v0.25.0 failed on CI so; the review used to say "A solid of 29 faces" meanwhile.)
    await page.waitForFunction(() => /^A solid of/.test(document.querySelector(".imp-line")?.textContent ?? ""), null, { timeout: 120000 });
    await tap(page.locator(".btn.primary.confirm"));
    await page.waitForFunction(() => window.dadcad.mode === "model" && window.dadcad.lastResult?.bodies.length === 1 && window.dadcad.doc.features[0]?.format === "step", null, { timeout: 30000 });
    const imp = await page.evaluate(() => window.dadcad.doc.features.map((f) => f.type).join());
    await page.evaluate((at) => { const a = window.dadcad, id = a.doc.features[0].id; a.selection = [{ kind: "face", body: id, index: 0, point: at, normal: [0, 0, 1], faceType: "CYLINDRE" }]; a.updateSelectionHighlight(); a.renderContext(); }, holeAt);
    await page.waitForTimeout(300);
    const offer = page.locator(".context-bar .chip", { hasText: "Make this a step" });
    check("a hole in an imported solid: the action bar offers Make this a step", imp === "import" && (await offer.count()) > 0, imp);
    if (await offer.count()) {
      await tap(offer.first());
      await page.waitForFunction(() => window.dadcad.doc.features.length > 1, null, { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(600);
      const after = await page.evaluate(() => window.dadcad.doc.features.map((f) => `${f.type}${window.dadcad.status.get(f.id)?.error ? "!" : ""}`).join());
      check("…tapped, the hole is a step after the import, and it builds", after === "import,hole", after);
    }
    await page.evaluate(() => window.dadcad.newProject()); await page.waitForTimeout(500);
    // ---- the same file saved tilted: Stand it square
    await page.evaluate(() => { try { indexedDB.deleteDatabase("dadcad-mesh-import"); } catch {} });
    const tilted = await page.evaluate((b64) => {
      const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const dv = new DataView(u8.buffer), n = dv.getUint32(80, true), ax = 25 * Math.PI / 180, az = 15 * Math.PI / 180;
      const rot = ([x, y, z]) => { const y1 = y * Math.cos(ax) - z * Math.sin(ax), z1 = y * Math.sin(ax) + z * Math.cos(ax); return [x * Math.cos(az) - y1 * Math.sin(az), x * Math.sin(az) + y1 * Math.cos(az), z1]; };
      for (let t = 0; t < n; t++) for (let j = 0; j < 4; j++) { const o = 84 + 50 * t + 12 * j; const v = rot([dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]); v.forEach((c, k) => dv.setFloat32(o + 4 * k, c, true)); }
      let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s);
    }, stl);
    await drop(tilted, "usb-c-tilted.stl", "");
    await page.waitForSelector(".imp-square button", { timeout: 60000 }).catch(() => {});
    const sq = await page.evaluate(() => document.querySelector(".imp-square")?.textContent ?? "");
    check("saved tilted: the review offers to stand it square, and says how far off it is", /off square/.test(sq) && /Stand it square/.test(sq), sq);
    if (/Stand it square/.test(sq)) {
      await tap(page.locator(".imp-square button"));
      await page.waitForFunction(() => /Stood square/.test(document.querySelector(".imp-square")?.textContent ?? "") && /sketch/.test(document.querySelector(".imp-line")?.textContent ?? ""), null, { timeout: 60000 }).catch(() => {});
      await tap(page.locator(".btn.primary.confirm"));
      await page.waitForTimeout(800);
      const planes = await page.evaluate(() => window.dadcad.doc.features.filter((f) => f.type === "sketch").map((f) => f.plane.normal.map((x) => Math.round(Math.abs(x) * 1000) / 1000).join(",")));
      check("…stood square, its sketches lie on the axes", planes.length > 0 && planes.every((n) => /^(1,0,0|0,1,0|0,0,1)$/.test(n)), JSON.stringify(planes));
    }
    await page.evaluate(() => window.dadcad.newProject()); await page.waitForTimeout(500);
    await drop(stl, "usb-c-connector.stl", "");
    await page.waitForFunction(() => document.body.dataset.mode === "import", null, { timeout: 10000 });
    await tap(page.locator(".tool-cancel"));
    check("✕ leaves the import, nothing added", (await page.evaluate(() => [document.body.dataset.mode, window.dadcad.doc.features.length])).join() === "model,0");
    // ---- a picture dropped in the model: a sketch with the photo tool
    const pic = await png();
    await drop(pic, "photo.png", "image/png");
    await page.waitForTimeout(2000);
    let st = await page.evaluate(() => ({ mode: window.dadcad.mode, tool: window.dadcad.sketcher?.toolId, photo: !!window.dadcad.sketcher?.sk?.underlay }));
    check("a picture dropped on the model opens a sketch with the photo tool and the picture", st.mode === "sketch" && st.tool === "photo" && st.photo, JSON.stringify(st));
    // ---- an SVG pasted into the sketch: lines
    await page.evaluate(() => window.dadcad.sketcher.setTool("select"));
    const before = await page.evaluate(() => window.dadcad.sketcher.sk.entities.length);
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData("text/plain", '<svg xmlns="http://www.w3.org/2000/svg" width="40mm" height="20mm" viewBox="0 0 40 20"><rect x="1" y="1" width="38" height="18" fill="none" stroke="#000"/><circle cx="20" cy="10" r="5" fill="none" stroke="#000"/></svg>');
      document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(1200);
    const ok = page.locator(".modal .btn.primary");
    if (await ok.count()) { await tap(ok.first()); await page.waitForTimeout(600); }
    const after = await page.evaluate(() => window.dadcad.sketcher.sk.entities.length);
    check("an SVG pasted into a sketch becomes sketch lines", after >= before + 5, `${before} → ${after}`);
    // ---- a picture pasted into the sketch: the photo tool, with it
    const assets0 = await page.evaluate(() => Object.keys(window.dadcad.doc.assets ?? {}).length);
    await page.evaluate((b64) => {
      const bin = atob(b64), u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const dt = new DataTransfer(); dt.items.add(new File([u8], "image.png", { type: "image/png" }));
      document.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, pic);
    await page.waitForTimeout(1500);
    st = await page.evaluate(() => ({ tool: window.dadcad.sketcher?.toolId, assets: Object.keys(window.dadcad.doc.assets ?? {}).length }));
    check("a picture pasted into a sketch goes to the photo tool", st.tool === "photo" && st.assets > assets0, JSON.stringify(st));
    check("no errors on the page", !errors.length, errors.slice(0, 3).join(" | "));
  } catch (e) { failed++; console.log(`  FAIL ${label}: ${e.message.split("\n")[0]}`); }
  await ctx.close();
}
await run("desktop", false);
await run("phone", true);
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
