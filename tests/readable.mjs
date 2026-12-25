// Every word can be read, in the light theme and the dark one: each screen is opened, and the colour of all its text is held against
// what's behind it. Under 3 to 1 fails: lines on the import's page and on Settings → Server were as good as invisible in the dark.
// Usage: node tests/readable.mjs [url]     (a running build)
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
const url = process.argv[2] || "http://localhost:3000/", LEAST = 3;
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0, looked = 0;

/** in the page: every bit of text in sight whose contrast is under `least`, and how many were looked at */
const scan = (least) => {
  const g = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  // (through a canvas: a colour may be written as color-mix or oklab)
  const rgba = (s) => { g.clearRect(0, 0, 1, 1); g.fillStyle = "#000"; g.fillStyle = s; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a, b) => [0, 1, 2].map((k) => a[k] * a[3] + b[k] * (1 - a[3]));
  const light = (p) => { const f = p.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const base = rgba(getComputedStyle(document.body).backgroundColor), bad = new Set(); let n = 0;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const t = w.currentNode.textContent.trim(), e = w.currentNode.parentElement; if (!t || !e || e.closest("script, style, svg, .splash, .toasts, [disabled], .soon")) continue;
    const s = getComputedStyle(e), r = e.getBoundingClientRect(); if (!r.width || !r.height || s.visibility === "hidden" || r.bottom < 0 || r.top > innerHeight) continue;
    let opacity = 1; const behind = []; for (let q = e; q; q = q.parentElement) { const c = getComputedStyle(q); opacity *= +c.opacity; behind.push(rgba(c.backgroundColor)); }
    if (opacity < 0.35) continue; // (fading in or out)
    let bg = base[3] ? base.slice(0, 3) : [255, 255, 255]; for (const k of behind.reverse()) bg = over(k, bg);
    const c = rgba(s.color), a = light(over([c[0], c[1], c[2], c[3] * opacity], bg)), b = light(bg), ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); n++;
    if (ratio < least) bad.add(`“${t.slice(0, 40)}” ${ratio.toFixed(1)} to 1`);
  }
  return { n, bad: [...bad] };
};

const stl = readFileSync("tests/fixtures/mesh/moonswatch-pusher.stl").toString("base64");
for (const theme of ["light", "dark"]) {
  const ctx = await browser.newContext({ viewport: { width: 411, height: 860 }, isMobile: true, hasTouch: true, serviceWorkers: "block", colorScheme: theme }), p = await ctx.newPage();
  // (as in the phone apps, which have a page more in Settings)
  await p.addInitScript(() => {
    window.__DADCAD_HOST__ = { platform: "android", version: "0", device: "Test", system: "Android", server: null };
    window.DadCADHost = { onmessage: null, postMessage(m) { const { id, name } = JSON.parse(m); setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id, value: name === "kept" || name === "opened" ? [] : null }) }), 0); } };
  });
  await p.goto(url); await p.waitForFunction(() => window.dadcad?.kernel && !document.querySelector(".splash"), null, { timeout: 120000 });
  const idle = async (ms = 600) => { await p.waitForTimeout(ms); await p.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 120000 }); };
  const look = async (what) => { await idle(); const { n, bad } = await p.evaluate(scan, LEAST); looked += n; if (bad.length) failed++; if (bad.length || !n) console.log(`  FAIL ${theme}, ${what}: ${n ? bad.slice(0, 4).join("; ") : "nothing to read"}`); };
  const back = async () => { await p.evaluate(() => { for (let k = 0; k < 8 && window.dadcad.backStep(); k++); window.dadcad.closeModal(); }); await idle(300); };
  const press = (within, words) => p.evaluate(([w, t]) => { const b = [...document.querySelectorAll(w)].find((x) => (x.title || x.textContent.trim()) === t || x.textContent.trim().startsWith(t)); if (!b) throw new Error(`nothing says ${t}`); b.click(); }, [within, words]);

  await look("an empty part"); await p.evaluate(() => window.dadcad.makeDialog()); await look("the templates");
  await press(".make-card", "Box with lid"); await idle(1500); await look("a template"); await back(); await look("a part");
  for (const t of ["Printer", "Display", "Snapping", "This part", "Server", "About"]) { await p.evaluate(() => window.dadcad.settingsDialog()); await press(".set-tab", t); await look(`Settings → ${t}`); await back(); }
  await p.evaluate(() => void window.dadcad.exportDialog()); await look("Export"); await back(); await p.evaluate(() => window.dadcad.fileMenu()); await look("the File menu"); await back();
  for (const m of ["Create", "Modify", "Construct", "Inspect"]) { await press(".dock .dock-btn", m); await look(`the ${m} menu`); await back(); }
  await p.evaluate(() => window.dadcad.startFeature("hole")); await look("a tool"); await back();
  for (const m of ["Measure", "Print check"]) { await press(".dock .dock-btn", "Inspect"); await idle(300); await press(".tray .tray-btn", m); await idle(1500); await look(m); await back(); }
  await p.evaluate(() => window.dadcad.startSketch()); await look("picking a plane"); await press(".hint button", "Top"); await look("a sketch");
  for (const m of ["Constrain", "Draw", "Modify", "More"]) { await press(".sk-dock .dock-btn", m); await look(`a sketch's ${m} menu`); } await back();
  await p.evaluate(async (s) => { await window.dadcad.openFile(new File([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], "pusher.stl")); }, stl); await p.waitForFunction(() => window.dadcad.mode === "import"); await idle(4000); await look("an import");
  await p.evaluate(() => document.querySelectorAll("details").forEach((d) => { d.open = true; })); await look("an import's More"); await back();
  if (!failed) console.log(`  ok   every word can be read, ${theme}`);
  await ctx.close();
}
await browser.close(); console.log(failed ? `\n${failed} failed` : `\nall passed (${looked} bits of text)`); process.exit(failed ? 1 : 0);
