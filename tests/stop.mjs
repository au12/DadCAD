// Something in the shape engine never comes to an end: after ten seconds DadCAD says which step it's on and offers to stop
// it, and once stopped the part is there again, without that step, and everything works. (Until v0.28 it said nothing, and
// nothing worked again until the page was reloaded.)
// Usage: node tests/stop.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what, detail = "") => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}${detail ? ` — ${detail}` : ""}`); } };
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage(), errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(url);
await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
const idle = async (ms = 300) => { await page.waitForTimeout(ms); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 120000 }); await page.waitForTimeout(200); };
const toasts = () => page.evaluate(() => [...document.querySelectorAll(".toast")].map((e) => e.innerText.replace(/\s+/g, " ")).join(" | "));
const volume = () => page.evaluate(async () => (await window.dadcad.kernel.properties(["b"], 1.24)).volume);
const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] };
await page.evaluate(() => window.dadcad.newProject()); await idle();
await page.evaluate((XY) => {
  const a = window.dadcad, p = (id, name, shape, params, at, op, targets) => ({ id, name, type: "primitive", shape, params, plane: XY, offset: at.map(String), rotate: "0", centered: false, op, targets });
  a.doc.features.push(p("b", "Block", "box", { width: "20", depth: "20", height: "10" }, [0, 0, 0], "new", []), p("h", "Bore", "cylinder", { diameter: "6", height: "20" }, [0, 0, -5], "cut", ["b"]));
  a.commit("part");
}, XY); await idle();
const whole = await volume();
check(Math.abs(whole - (4000 - Math.PI * 9 * 10)) < 0.01, "the part, to begin with", String(whole));

// a question that never gets an answer
await page.evaluate(() => { window.asked = window.dadcad.kernel.call("hang", {}).then(() => "answered", (e) => e.message); });
await page.waitForTimeout(8000);
check(!/Still working|taking a while/.test(await toasts()), "nothing's said in the first seconds");
await page.waitForFunction(() => /Still working on it/.test(document.querySelector(".toasts")?.innerText ?? ""), null, { timeout: 15000 }).catch(() => {});
check(/Still working on it Stop/.test(await toasts()), "after ten it's said, with a way to stop it", await toasts());
await page.evaluate(() => [...document.querySelectorAll(".toast-btn")].find((b) => b.textContent === "Stop").click()); await idle();
check((await page.evaluate(() => window.asked)) === "Stopped", "stopped: whoever asked is told");
check(Math.abs((await volume()) - whole) < 1e-6 && !/Still working/.test(await toasts()), "the part is there again, and answers");

// a step that never ends: something else changes while it's stuck on "Bore"
await page.evaluate(() => { const a = window.dadcad; void a.kernel.call("hang", { at: "h" }).catch(() => {}); a.doc.features[0].params.height = "12"; a.commit("taller"); });
await page.waitForFunction(() => /Bore is taking a while/.test(document.querySelector(".toasts")?.innerText ?? ""), null, { timeout: 20000 }).catch(() => {});
check(/Bore is taking a while Stop/.test(await toasts()), "it says which step", await toasts());
await page.evaluate(() => [...document.querySelectorAll(".toast-btn")].find((b) => b.textContent === "Stop").click()); await idle(800);
const st = await page.evaluate(() => Object.fromEntries([...window.dadcad.status].map(([k, s]) => [k, s.error ?? null])));
check(/taking too long/.test(st.h ?? "") && !st.b, "stopped: that step is left out, and says why", JSON.stringify(st));
check(Math.abs((await volume()) - 4800) < 0.01, "the rest is built", String(await volume()));
await page.evaluate(() => { const a = window.dadcad; a.doc.features[1].params.diameter = "6.5"; a.commit("another size"); }); await idle(800);
check(Math.abs((await volume()) - (4800 - Math.PI * 3.25 ** 2 * 12)) < 0.01, "changed, it's tried again", String(await volume()));
check(!errors.length, "no errors on the page", errors.join("; "));
await browser.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
