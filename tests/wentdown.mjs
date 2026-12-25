// The page goes down in the middle of building a step (a phone takes a page's memory back when a part needs too much of it). It starts again without that
// step, says so, and offers to try it once more; a part that does it whatever is left out isn't opened by itself any more. Until v0.30.1 every start opened the
// same part and went down again. The page is really brought down here (the browser's own "crash"), as an app's page and as a tab.
// Usage: node tests/wentdown.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chromium" }), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what, detail = "") => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}${detail ? ` — ${detail}` : ""}`); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BLOCK = 20 * 20 * 10, TALL = 20 * 20 * 12, bore = (h) => Math.PI * 9 * h, near = (a, b) => Math.abs(a - b) < 0.01;

for (const app of [true, false]) {
  const what = app ? "in the app" : "in a tab";
  const ctx = await browser.newContext(app ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript((app) => {
    if (location.protocol === "about:") return;
    // (what the last visit left written down, put there by the test)
    const m = localStorage.getItem("test-mark"); if (m) { localStorage.removeItem("test-mark"); (app ? localStorage : sessionStorage).setItem("dadcad-building", m); }
    if (!app) return;
    window.__DADCAD_HOST__ = { platform: "ios", version: "0.0.0", device: "Test", system: "iOS", server: null };
    // (the phone's side: it keeps no copies, so what comes back comes from the page's own storage)
    window.webkit = { messageHandlers: { dadcad: { postMessage: async (m) => (m.name === "kept" || m.name === "opened" ? [] : null) } } };
  }, app);
  // (by the browser's own protocol all along: Playwright gives a page up once it has crashed, and a tab has to be the same tab to have its storage back)
  let page, cdp;
  const attach = async () => { page = await ctx.newPage(); cdp = await ctx.newCDPSession(page); await cdp.send("Inspector.enable"); };
  // (a question to a page that's gone may never be answered)
  const run = async (f, ...a) => { const r = await Promise.race([cdp.send("Runtime.evaluate", { expression: `(${f})(...${JSON.stringify(a)})`, awaitPromise: true, returnByValue: true }), wait(60000).then(() => { throw new Error("no answer in a minute"); })]); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r.result.value; };
  const until = async (say, f, ms = 60000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(150)) { try { if (await f()) return true; } catch { /* the page isn't there yet */ } } console.log(`       (${say})`); return false; };
  const up = async () => { await until("it never came up", () => run(() => !!window.dadcad?.kernel && !document.querySelector(".splash")), 120000); await idle(); };
  const idle = async (ms = 400) => { await wait(ms); await until("it never came to rest", () => run(() => window.dadcad.kernel.busy === 0)); await wait(200); };
  const volume = () => run(async () => (await window.dadcad.kernel.properties(["b"], 1.24)).volume);
  const said = () => run(() => [...document.querySelectorAll(".toast")].map((e) => e.innerText.replace(/\s+/g, " ")).join(" | "));
  /** what's on the screen is what the next start would open */
  const saved = () => until("it wasn't saved", () => run(async () => { const a = window.dadcad, d = await a.store.here(a.doc.id); return (await a.store.lastOpen()) === a.doc.id && JSON.stringify(d?.features) === JSON.stringify(a.doc.features); }), 30000);
  const status = () => run(() => { const s = window.dadcad.status.get("h"); return `${s?.error ?? ""}|${!!s?.out}`; });
  const press = (words) => run((w) => { const b = [...document.querySelectorAll(".toast-btn, .modal button, .pop-menu button")].find((x) => x.textContent.trim().toLowerCase() === w.toLowerCase()); if (!b) throw new Error("no button " + w); b.click(); }, words);
  const again = async () => {
    if (app) { void page.close().catch(() => {}); await attach(); await cdp.send("Page.navigate", { url }); }
    else {
      // (the same tab, as its Reload button would. What's said to it too early is lost on a busy machine: said again until it's back)
      let back = false; cdp.once("Inspector.targetReloadedAfterCrash", () => { back = true; });
      for (let k = 0; k < 8 && !back; k++) { cdp.send("Page.reload").catch(() => {}); for (let n = 0; n < 50 && !back; n++) await wait(100); }
      if (!back) throw new Error("the tab didn't come back");
    }
    await wait(500); await up();
  };
  // (the browser says each time that the page has crashed, Playwright only the first)
  const crash = async () => { let gone = false; cdp.once("Inspector.targetCrashed", () => { gone = true; }); cdp.send("Page.crash").catch(() => {}); for (let n = 0; n < 300 && !gone; n++) await wait(100); if (!gone) throw new Error("it wouldn't crash"); await wait(300); };
  const reload = async () => { await cdp.send("Page.reload"); await wait(500); await up(); };
  const part = (name) => run(async (name) => {
    const a = window.dadcad, p = (id, name, shape, params, at, op, targets) => ({ id, name, type: "primitive", shape, params, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: at.map(String), rotate: "0", centered: false, op, targets });
    await a.newProject(); a.doc.name = name; a.doc.features.push(p("b", "Block", "box", { width: "20", depth: "20", height: "10" }, [0, 0, 0], "new", []), p("h", "Bore", "cylinder", { diameter: "6", height: "30" }, [0, 0, -5], "cut", ["b"])); a.commit("part"); return a.doc.id;
  }, name);
  /** the block made taller, and the page brought down while "Bore" is being cut again */
  const downOnBore = async () => {
    await run(() => { const a = window.dadcad; void a.kernel.call("hang", { at: "h" }).catch(() => {}); a.doc.features[0].params.height = "12"; a.commit("taller"); });
    await until("nothing was written down", () => run(() => /"at":"h"/.test((localStorage.getItem("dadcad-building") ?? "") + (sessionStorage.getItem("dadcad-building") ?? ""))), 15000); await saved(); await crash();
  };
  /** crossed out: that's a second and a half after the build, once it's drawn */
  const crossedOut = () => until("still written down", async () => !(await written()), 15000);
  const written = () => run(() => (localStorage.getItem("dadcad-building") ?? "") + (sessionStorage.getItem("dadcad-building") ?? ""));

  await attach(); await cdp.send("Page.navigate", { url }); await up();
  const id = await part("Bracket"); await idle(); const whole = await volume();
  check(near(whole, BLOCK - bore(10)) && await crossedOut(), `${what}: the part, and nothing written down once it's there`, `${whole} ${await written()}`);

  // a build that takes a while is written down, unless the page is put away meanwhile
  await run(() => { const a = window.dadcad; window.slow = a.kernel.call("hang", { at: "h" }).catch(() => {}); a.commit("the same"); }); await wait(700); const mark = await written();
  await run(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }); const away = await written();
  await run(() => { delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); }); const back = await written();
  check(JSON.parse(mark || "{}").at === "h" && JSON.parse(mark).part === id && away === "" && /"at":"h"/.test(back), `${what}: a build that takes a while is written down, but not while DadCAD is put away`, `${mark} / ${away} / ${back}`);
  await run(() => window.dadcad.kernel.stop()); await idle(); await run(() => { const a = window.dadcad; a.doc.features[1].params.height = "31"; a.commit("again"); }); await idle();
  check(near(await volume(), BLOCK - bore(10)) && await crossedOut(), `${what}: crossed out once it's done`, await written());

  await downOnBore(); await again();
  check(/“Bore” brought DadCAD down, so it's left out on this device.*Try again/.test(await said()), `${what}: it starts again and says which step did it`, await said());
  check(near(await volume(), TALL) && /went down while.*\|true/.test(await status()), `${what}: the part is there without that step, and the step says why`, `${await volume()} ${await status()}`);
  await reload();
  check(near(await volume(), TALL) && !/brought DadCAD down/.test(await said()), `${what}: it stays out the next time, with nothing more said`, `${await volume()} ${await said()}`);
  await run(() => { const a = window.dadcad; a.featureMenu(a.doc.features[1], 1); }); await wait(300); await press("Try again"); await idle();
  check(near(await volume(), TALL - bore(12)) && (await status()) === "|false", `${what}: Try again, from the step's menu`, `${await volume()} ${await status()}`);
  await saved(); await reload();
  check(near(await volume(), TALL - bore(12)), `${what}: and it's in from then on`, String(await volume()));

  // down again, on the same step: left out again, and in once it's changed
  await run(() => { const a = window.dadcad; a.doc.features[0].params.height = "10"; a.commit("lower"); }); await idle(1200); await downOnBore(); await again();
  check(near(await volume(), TALL), `${what}: the same step again: left out again`, String(await volume())); await press("Try again"); await idle();
  check(near(await volume(), TALL - bore(12)), `${what}: Try again, in what it said`, String(await volume())); await saved();

  // down with a step's tool open: what was being tried isn't in the part, and the step as it was stays
  await run(() => { const a = window.dadcad; a.editFeature(a.doc.features[1]); }); await idle(800);
  // (a tool builds a moment later: the call that never ends goes in just ahead of that)
  await run(() => { const a = window.dadcad, k = a.kernel, build = k.evaluate.bind(k); k.evaluate = (...x) => { void k.call("hang", { at: "h" }).catch(() => {}); return build(...x); }; a.draft.params.diameter = "15"; a.draftChanged(true); });
  await until("nothing was written down", async () => /"tool":true/.test(await written()), 15000); await crash(); await again();
  check(near(await volume(), TALL - bore(12)) && /went down with a tool open/.test(await said()) && (await status()) === "|false", `${what}: down with a step's tool open: the step as it was stays, and it says so`, `${await volume()} ${await status()} ${await said()}`);

  // a part that goes down whatever is left out, and one that isn't the last one opened
  await run((id) => localStorage.setItem("test-mark", JSON.stringify({ part: id, at: null, times: 1 })), id); await reload();
  check(await run((id) => window.dadcad.doc.id === id, id), `${what}: once, with no step to blame: it's simply opened again`, await said());
  await run((id) => localStorage.setItem("test-mark", JSON.stringify({ part: id, at: null, times: 2 })), id); await reload();
  check(/“Bracket” brought DadCAD down each time it opened.*Open it/.test(await said()) && await run(() => !window.dadcad.doc.features.length), `${what}: twice: an empty part instead, and it says so`, await said());
  await saved(); await reload(); check(await run(() => !window.dadcad.doc.features.length) && !/brought/.test(await said()), `${what}: not opened by itself the next time either`, await said());
  await run((id) => localStorage.setItem("test-mark", JSON.stringify({ part: id, at: "h", times: 1 })), id); await reload();
  check(/“Bracket” brought DadCAD down\. When you open it again, “Bore” is left out\. Open it/.test(await said()), `${what}: a part that isn't the last one: it says so`, await said());
  await press("Open it"); await idle(); check(near(await volume(), TALL), `${what}: opened without that step`, String(await volume()));
  const record = await run(() => localStorage.getItem("dadcad-record")); check(/went down building a part, 1 in a row, on a step of kind primitive: left out/.test(record) && !/Bracket|Bore/.test(record), `${what}: it's in the record for a report, with no names`, JSON.parse(record).filter((l) => /Bracket|Bore/.test(l)).join(" ; ").slice(0, 600));
  await ctx.close();
}
await browser.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("all passed");
