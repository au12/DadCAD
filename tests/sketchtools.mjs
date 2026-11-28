// Sketch tools in a real browser, by real taps, on a desktop and a phone screen: Trim leaves the rest of a circle or
// an arc (it used to remove the whole of it) still constrained and still a closed shape; a constraint between two
// things leaves the first one picked where it is and brings the other to it, its size unchanged; badges are placed
// again a frame after the view moves; and a tool opened over one whose size box is being typed in opens whole.
// Usage: node tests/sketchtools.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

async function run(label, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const idle = async () => { await page.waitForTimeout(200); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(200); };
  const step = async (name, fn) => {
    try { const note = await fn(); console.log(`  ok   ${label}: ${name}${note ? ` (${note})` : ""}`); }
    catch (e) { failed++; console.log(`  FAIL ${label}: ${name} — ${e.message.split("\n")[0]}`); }
  };
  /** a fresh sketch on the ground holding these shapes, framed, in Select */
  const sketch = async (shapes) => {
    if (await page.evaluate(() => window.dadcad.mode === "sketch")) { await page.evaluate(() => window.dadcad.cancelSketch(true)); await idle(); }
    await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }));
    await page.waitForTimeout(600); await idle();
    await page.evaluate((shapes) => {
      const k = window.dadcad.sketcher, sk = k.sk;
      let n = 0; const pt = (x, y) => { const id = "tp" + n++; sk.points.push({ id, x, y }); return id; };
      for (const s of shapes) {
        if (s.line) sk.entities.push({ id: s.id, kind: "line", p1: pt(s.line[0], s.line[1]), p2: pt(s.line[2], s.line[3]) });
        if (s.circle) sk.entities.push({ id: s.id, kind: "circle", c: pt(s.circle[0], s.circle[1]), r: s.circle[2] });
      }
      k.setTool("select"); k.render();
      // straight on, with everything well inside the view
      const a = window.dadcad; a.vp.setView([0, 0, 1], [0, 1, 0], false, [0, 0, 0], a.vp.distForUnitsPerPx(70 / Math.min(a.vp.el.clientWidth, a.vp.el.clientHeight)));
    }, shapes);
    await page.waitForTimeout(250);
  };
  const scr = (x, y) => page.evaluate((p) => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen(p); return [s[0] + r.left, s[1] + r.top]; }, [x, y, 0]);
  /** a tap at sketch coordinates — checked to land on the view itself, not on something over it */
  const tap = async (x, y) => {
    const p = await scr(x, y);
    const on = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.classList.contains("vp-canvas"), p);
    if (!on) throw new Error(`the tap at ${x}, ${y} would land on something over the view`);
    if (phone) await page.touchscreen.tap(p[0], p[1]); else await page.mouse.click(p[0], p[1]);
    await page.waitForTimeout(120);
  };
  const ent = (id) => page.evaluate((id) => { const sk = window.dadcad.sketcher.sk, e = sk.entities.find((x) => x.id === id); if (!e) return null; const P = (q) => { const p = sk.points.find((x) => x.id === q); return p ? [p.x, p.y] : null; }; return { kind: e.kind, r: e.r, c: P(e.c), s: P(e.s), e: P(e.e), p1: P(e.p1), p2: P(e.p2) }; }, id);
  const tool = (t) => page.evaluate((t) => window.dadcad.sketcher.setTool(t, true), t);
  const regions = () => page.evaluate(() => window.dadcad.sketcher.regions.map((r) => r.area));
  const cons = () => page.evaluate(() => window.dadcad.sketcher.sk.constraints.map((c) => c.type));
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
    await page.evaluate(() => window.dadcad.newProject()); await idle();

    await step("Trim cuts a circle back to the two lines across it, leaving an arc", async () => {
      await sketch([{ id: "c", circle: [0, 0, 20] }, { id: "top", line: [-30, 12, 30, 12] }, { id: "bot", line: [-30, -12, 30, -12] }]);
      await tool("trim");
      await tap(20, 0); // its right-hand side, between the lines
      const c = await ent("c");
      if (!c) throw new Error("the whole circle went");
      if (c.kind !== "arc" || !near(c.r, 20)) throw new Error(`left as ${JSON.stringify(c)}`);
      if (!near(c.s[0], 16) || !near(c.s[1], 12) || !near(c.e[0], 16) || !near(c.e[1], -12)) throw new Error(`the arc runs from ${c.s} to ${c.e}, not from (16, 12) round to (16, −12)`);
      if ((await cons()).filter((t) => t === "onEntity").length !== 2) throw new Error("its new ends aren't held on the lines");
    });
    await step("…and the arc again, then the top line's overhangs: a closed cap is left", async () => {
      await tap(-20, 0);          // the arc's left side goes too: a cap above the top line and one below the bottom
      const arcs = await page.evaluate(() => window.dadcad.sketcher.sk.entities.filter((e) => e.kind === "arc").length);
      if (arcs !== 2) throw new Error(`${arcs} arcs left, not the two caps`);
      await tap(25, 12); await tap(-25, 12); // the top line beyond the cap, each side
      const top = await ent("top");
      if (!top || !near(Math.min(top.p1[0], top.p2[0]), -16) || !near(Math.max(top.p1[0], top.p2[0]), 16)) throw new Error(`the top line is ${JSON.stringify(top)}`);
      // the cap: a slice of the circle above y = 12 (drawn arcs are counted as many short lines: within 1%)
      const want = 400 * Math.acos(12 / 20) - 12 * 16, got = await regions();
      if (!got.some((a) => Math.abs(a - want) < want * 0.01)) throw new Error(`no closed cap of ${want.toFixed(1)} mm²: ${got.map((a) => a.toFixed(1))}`);
      if (!(await page.evaluate(() => { const k = window.dadcad.sketcher; return window.dadcad.sketcher.sk.constraints.length > 0 && k.freedomStatus() != null; }))) throw new Error("no constraints left");
    });
    await step("a line trimmed between two others keeps its level and stays on what cut it", async () => {
      await sketch([{ id: "l", line: [-30, 0, 30, 0] }, { id: "a", line: [-10, -15, -10, 15] }, { id: "b", line: [10, -15, 10, 15] }]);
      await page.evaluate(() => { const k = window.dadcad.sketcher; k.sk.constraints.push({ id: "h", type: "horizontal", refs: ["l"] }); k.render(); });
      await tool("trim");
      await tap(0, 0);
      const l = await ent("l");
      if (!l || !near(l.p1[0], -30) || !near(l.p2[0], -10)) throw new Error(`the first piece is ${JSON.stringify(l)}`);
      const all = await page.evaluate(() => window.dadcad.sketcher.sk.entities.filter((e) => e.kind === "line" && !["axX", "axY", "a", "b"].includes(e.id)).length);
      if (all !== 2) throw new Error(`${all} pieces left, not 2`);
      const cs = await cons();
      if (!cs.includes("horizontal") || !cs.includes("collinear")) throw new Error(`the pieces aren't held level and in line: ${cs}`);
      if (cs.filter((t) => t === "onEntity").length !== 2) throw new Error("the cut ends aren't held on the lines that cut them");
    });
    await step("Tangent (the tool, by taps): the line picked first stays, the circle comes to it the size it was", async () => {
      await sketch([{ id: "l", line: [-25, -10, 25, -10] }, { id: "c", circle: [0, 12, 8] }]);
      await tool("con-tangent");
      await tap(-18, -10); await tap(8, 12);
      if (!(await cons()).includes("tangent")) throw new Error("no tangent was added");
      const l = await ent("l"), c = await ent("c");
      if (!near(l.p1[0], -25) || !near(l.p1[1], -10) || !near(l.p2[0], 25) || !near(l.p2[1], -10)) throw new Error(`the line moved: ${JSON.stringify(l)}`);
      if (!near(c.r, 8)) throw new Error(`the circle changed size: ${c.r}`);
      if (!near(Math.abs(c.c[1] + 10), 8, 1e-6)) throw new Error(`the circle doesn't touch the line: centre ${c.c}`);
    });
    await step("Parallel (picked in Select, then the chip): the first line stays, the second turns without stretching", async () => {
      await sketch([{ id: "a", line: [-25, -8, 25, -8] }, { id: "b", line: [-20, 6, 18, 16] }]);
      await tap(-10, -8);
      const mid = [-1, 11];
      await tap(mid[0], mid[1]);
      const picked = await page.evaluate(() => [...window.dadcad.sketcher.selection]);
      if (picked.join() !== "a,b") throw new Error(`picked ${picked}`);
      const chip = page.locator(".chip:visible, button:visible").filter({ hasText: /^Parallel$/ }).first();
      await chip.waitFor({ state: "visible", timeout: 5000 });
      if (phone) await chip.tap(); else await chip.click();
      await page.waitForTimeout(200);
      const a = await ent("a"), b = await ent("b");
      if (!near(a.p1[1], -8) || !near(a.p2[1], -8) || !near(a.p1[0], -25)) throw new Error(`the first line moved: ${JSON.stringify(a)}`);
      if (!near(b.p1[1], b.p2[1], 1e-6)) throw new Error(`the second isn't parallel: ${JSON.stringify(b)}`);
      const len = Math.hypot(b.p2[0] - b.p1[0], b.p2[1] - b.p1[1]);
      if (!near(len, Math.hypot(38, 10), 1e-6)) throw new Error(`the second line's length changed: ${len}`);
    });
    await step("Collinear (picked in Select, then the chip): the first line stays, the second comes onto its line, its length kept", async () => {
      await sketch([{ id: "a", line: [-28, -6, -6, -2] }, { id: "b", line: [4, 6, 24, 10] }]);
      await page.evaluate(() => window.dadcad.sketcher.setTool("select"));
      await tap(-17, -4); await tap(14, 8);
      const picked = await page.evaluate(() => [...window.dadcad.sketcher.selection]);
      if (picked.join() !== "a,b") throw new Error(`picked ${picked}`);
      const chip = page.locator(".chip:visible, button:visible").filter({ hasText: /^Collinear$/ }).first();
      await chip.waitFor({ state: "visible", timeout: 5000 });
      if (phone) await chip.tap(); else await chip.click();
      await page.waitForTimeout(200);
      const a = await ent("a"), b = await ent("b");
      if (!near(a.p1[0], -28) || !near(a.p1[1], -6) || !near(a.p2[0], -6) || !near(a.p2[1], -2)) throw new Error(`the first line moved: ${JSON.stringify(a)}`);
      const off = (p) => ((a.p2[0] - a.p1[0]) * (p[1] - a.p1[1]) - (a.p2[1] - a.p1[1]) * (p[0] - a.p1[0])) / Math.hypot(a.p2[0] - a.p1[0], a.p2[1] - a.p1[1]);
      if (Math.abs(off(b.p1)) > 1e-6 || Math.abs(off(b.p2)) > 1e-6) throw new Error(`the second isn't on the first's line: ${off(b.p1)}, ${off(b.p2)}`);
      const len = Math.hypot(b.p2[0] - b.p1[0], b.p2[1] - b.p1[1]);
      if (!near(len, Math.hypot(20, 4), 1e-6)) throw new Error(`the second line's length changed: ${len}`);
      if (!(await page.evaluate(() => document.querySelectorAll(".con-badge").length))) throw new Error("no badge for it");
    });
    await step("constraint badges find their places again when the view moves (once a frame, not on every move)", async () => {
      await sketch([{ id: "a", line: [-20, 0, 20, 0] }]);
      await page.evaluate(() => { const k = window.dadcad.sketcher; k.sk.constraints.push({ id: "hz", type: "horizontal", refs: ["a"] }); k.solve(); k.render(); });
      const badges = () => page.evaluate(() => document.querySelectorAll(".con-badge").length);
      if ((await badges()) !== 1) throw new Error(`${await badges()} badges on one level line`);
      // so far out that the line is a few pixels long: its badge would only be in the way
      await page.evaluate(() => { const v = window.dadcad.vp; for (let i = 0; i < 6; i++) v.zoomAt(3, v.el.clientWidth / 2, v.el.clientHeight / 2); });
      const during = await badges();
      await page.waitForTimeout(250);
      if ((await badges()) !== 0) throw new Error(`the badge stayed on a line ${await page.evaluate(() => { const a = window.dadcad, p = (x) => a.vp.worldToScreen([x, 0, 0]); return Math.round(p(20)[0] - p(-20)[0]); })} px long`);
      await page.evaluate(() => { const v = window.dadcad.vp; for (let i = 0; i < 6; i++) v.zoomAt(1 / 3, v.el.clientWidth / 2, v.el.clientHeight / 2); });
      await page.waitForTimeout(250);
      if ((await badges()) !== 1) throw new Error("the badge didn't come back zoomed in again");
      return `${during} still shown mid-move, 0 a frame later`;
    });
    if (await page.evaluate(() => window.dadcad.mode === "sketch")) { await page.evaluate(() => window.dadcad.cancelSketch(true)); await idle(); }
    await step("another tool opened while a size is being typed opens whole", async () => {
      await page.evaluate(() => {
        const a = window.dadcad, pts = [[-20, -15], [20, -15], [20, 15], [-20, 15]].map(([x, y], i) => ({ id: "bp" + i, x, y }));
        a.loadDoc({ ...a.doc, bodies: {}, features: [{ id: "bs", name: "Sketch 1", type: "sketch", plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, points: pts,
          entities: pts.map((p, i) => ({ id: "bl" + i, kind: "line", p1: p.id, p2: pts[(i + 1) % 4].id })), constraints: [] }] });
      });
      await idle();
      let tried = 0;
      for (const [first, second] of [["extrude", "extrude"], ["extrude", "hole"], ["extrude", "revolve"]]) {
        await page.evaluate((f) => window.dadcad.startFeature(f), first); await page.waitForTimeout(400);
        const typing = await page.evaluate(() => {
          const i = [...document.querySelectorAll("input")].find((x) => x.offsetParent && x.type === "text" && !x.classList.contains("doc-title"));
          if (!i) return false; i.focus(); return document.activeElement === i;
        });
        if (typing) { tried++; await page.keyboard.type("7"); }
        const r = await page.evaluate((f) => { try { window.dadcad.startFeature(f); return ""; } catch (e) { return String(e); } }, second);
        if (r) throw new Error(`${first} → ${second}: ${r.slice(0, 120)}`);
        await page.waitForTimeout(300);
        await page.evaluate(() => { for (let i = 0; i < 6; i++) window.dadcad.backStep(); }); await page.waitForTimeout(300);
      }
      return tried ? `${tried} with a box being typed in` : "no size box on this screen: the keypad types sizes";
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
