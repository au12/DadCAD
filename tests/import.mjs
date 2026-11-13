// UI test of files coming in without a menu, desktop + phone: an STL dropped on the window opens the import in the main
// view (the mesh on screen at once), its steps come back, a step chip lights its faces, Confirm puts them in the
// timeline; the same file again is remembered. A picture dropped in the model opens a sketch with the photo tool; an
// SVG pasted into a sketch becomes lines; a picture pasted into a sketch goes to the photo tool.
// Usage: node tests/import.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const stl = readFileSync(new URL("./fixtures/mesh/usb-c-connector.stl", import.meta.url)).toString("base64");

async function run(label, phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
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
    // ---- the same file again: remembered
    await page.evaluate(() => window.dadcad.newProject()); await page.waitForTimeout(500);
    await drop(stl, "usb-c-connector.stl", "");
    await page.waitForFunction(() => /sketch/.test(document.querySelector(".imp-line")?.textContent ?? ""), null, { timeout: 20000 });
    const remembered = await page.evaluate(() => document.querySelector(".imp-tag")?.textContent ?? "");
    check("the same file again comes back at once, remembered", /Remembered/.test(remembered), remembered);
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
