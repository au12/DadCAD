// Sketch snapping to the part, in a real browser on a desktop and a phone screen: a sketch snaps to the part as it's
// drawn behind it (not to what's made later in the timeline), to edges and round faces wherever they are on the part
// — in front of the sketch's plane or behind it — and a point on a round edge lands on the true circle.
// Usage: node tests/sketchsnap.mjs [url]   (expects DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;

const XY = { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, TOP = { origin: [0, 0, 20], normal: [0, 0, 1], xDir: [1, 0, 0] };
const rect = (id, plane, x0, y0, x1, y1) => ({ id, name: id, type: "sketch", plane,
  points: [{ id: id + "a", x: x0, y: y0 }, { id: id + "b", x: x1, y: y0 }, { id: id + "c", x: x1, y: y1 }, { id: id + "d", x: x0, y: y1 }],
  entities: [["1", "a", "b"], ["2", "b", "c"], ["3", "c", "d"], ["4", "d", "a"]].map(([k, p, q]) => ({ id: id + "l" + k, kind: "line", p1: id + p, p2: id + q })), constraints: [] });
const circle = (id, plane, cx, cy, r) => ({ id, name: id, type: "sketch", plane, points: [{ id: id + "c", x: cx, y: cy }], entities: [{ id: id + "o", kind: "circle", c: id + "c", r }], constraints: [] });
const extrude = (id, sketch, d, op = "new", extra = {}) => ({ id, name: id, type: "extrude", profile: { sketch, seeds: "all" }, mode: "one", distance: String(d), distance2: "0", taper: "0", op, targets: [], ...extra });
// a 40 × 30 × 20 block; then a Ø8 pocket at (10, 5) in its top and a Ø10 boss at (−10, −5) on it
const PART = [rect("s1", XY, -20, -15, 20, 15), extrude("e1", "s1", 20), circle("s2", TOP, 10, 5, 4), extrude("e2", "s2", 10, "cut", { flip: true }), circle("s3", TOP, -10, -5, 5), extrude("e3", "s3", 6, "join")];

async function run(label, phone) {
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  const idle = async () => { await page.waitForTimeout(250); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(250); };
  const step = async (name, fn) => {
    try { const note = await fn(); console.log(`  ok   ${label}: ${name}${note ? ` (${note})` : ""}`); }
    catch (e) { failed++; console.log(`  FAIL ${label}: ${name} — ${e.message.split("\n")[0]}`); }
  };
  /** where a point put at these sketch coordinates would land, and what it snaps to — asked of the sketcher itself,
   *  as a pointer there would (so it's the same on a phone, with no finger to hover) */
  const snapAt = (x, y) => page.evaluate(([x, y]) => { const k = window.dadcad.sketcher; k.forgetSnaps(); const s = k.snap([x, y], false); return { kind: s.kind, name: k.snapName(s), p: s.p }; }, [x, y]);
  const model = () => page.evaluate(() => { const m = window.dadcad.sketcher.modelSnaps(); return m ? { pts: m.pts, edges: m.edges.map((e) => ({ name: e.name, line: !!e.line, circle: e.circle ?? null, a: e.pts[0], b: e.pts[e.pts.length - 1] })) } : null; });
  const sketchOn = async (plane) => { await page.evaluate((pl) => window.dadcad.createSketch(pl), plane); await page.waitForTimeout(700); await idle(); await page.evaluate(() => window.dadcad.sketcher.setTool("line")); };
  const leave = async () => { await page.evaluate(() => window.dadcad.cancelSketch(true)); await idle(); };
  const at = (p, x, y, tol = 1e-4) => Math.abs(p[0] - x) <= tol && Math.abs(p[1] - y) <= tol;
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
    await page.evaluate(() => window.dadcad.newProject()); await idle();
    await page.evaluate((features) => { const a = window.dadcad; a.loadDoc({ ...a.doc, features, bodies: {} }); }, PART);
    await idle(); await page.waitForTimeout(400);
    if ((await page.evaluate(() => window.dadcad.bodyIds().length)) !== 1) throw new Error("the part didn't build");

    await step("an early sketch snaps to the part as it was then, not to what's made later", async () => {
      // the pocket's sketch comes before the boss: the boss isn't drawn behind it, and isn't there to snap to
      await page.evaluate(() => { const a = window.dadcad; a.editSketch(a.doc.features.find((f) => f.id === "s2")); });
      await page.waitForTimeout(700); await idle();
      const m = await model();
      if (!m) throw new Error("nothing of the part to snap to");
      if (m.pts.some((p) => at(p.p, -10, -5, 1e-3))) throw new Error("the boss's middle is offered, though the boss comes after this sketch");
      if (m.pts.some((p) => p.kind === "center" && at(p.p, 10, 5, 1e-3) && /Hole/.test(p.name))) throw new Error("the pocket's own hole is offered inside the sketch that makes it");
      if (!m.pts.some((p) => p.kind === "corner" && at(p.p, 20, 15))) throw new Error("the block's corner isn't offered");
      await page.evaluate(() => window.dadcad.finishSketch(true)); await idle();
    });
    await step("on a face: a hole's rim is the true circle all the way round, its middle a hole centre", async () => {
      await sketchOn(TOP);
      const c = await snapAt(10.1, 5.1);
      if (c.kind !== "model" || !/^Hole center/.test(c.name) || !at(c.p, 10, 5, 1e-9)) throw new Error(`the pocket's middle: ${JSON.stringify(c)}`);
      const b = await snapAt(-10.1, -5.1);
      if (!/^Circle center/.test(b.name)) throw new Error(`the boss's middle is called "${b.name}"`);
      let worst = 0, missed = 0;
      for (let i = 0; i < 90; i++) {
        const a = (i / 90) * Math.PI * 2 + 0.013, r = 4 + (i % 2 ? 0.05 : -0.05);
        const s = await snapAt(10 + r * Math.cos(a), 5 + r * Math.sin(a));
        if (s.kind !== "edge") { missed++; continue; }
        worst = Math.max(worst, Math.abs(Math.hypot(s.p[0] - 10, s.p[1] - 5) - 4));
      }
      if (missed) throw new Error(`${missed} of 90 spots round the rim didn't snap to it`);
      if (worst > 1e-9) throw new Error(`a point on the rim is ${worst} mm off the circle`);
      await leave();
      return `${worst.toExponential(1)} mm off at worst`;
    });
    await step("on a plane above the part: its edges and middles below are there to snap to", async () => {
      await sketchOn({ origin: [0, 0, 40], normal: [0, 0, 1], xDir: [1, 0, 0] });
      const e = await snapAt(20.03, 3.3);
      if (e.kind !== "edge" || !at(e.p, 20, 3.3, 1e-9) || !/projected/.test(e.name)) throw new Error(`the block's side below: ${JSON.stringify(e)}`);
      const c = await snapAt(10.05, 5.05);
      if (c.kind !== "model" || !at(c.p, 10, 5, 1e-9)) throw new Error(`the pocket's middle below: ${JSON.stringify(c)}`);
      await leave();
    });
    await step("in front of the part: a boss seen from the side has a centre line and sides to snap to", async () => {
      await sketchOn({ origin: [0, -30, 0], normal: [0, -1, 0], xDir: [1, 0, 0] });
      const m = await model();
      const names = [...new Set(m.edges.map((e) => e.name))];
      if (!names.includes("On centre line") || !names.includes("On outline")) throw new Error(`only ${names.join(", ")}`);
      const s = await snapAt(-10.04, 23);
      if (s.kind !== "edge" || !/centre line/.test(s.name) || Math.abs(s.p[0] + 10) > 1e-9) throw new Error(`by the boss's middle: ${JSON.stringify(s)}`);
      const o = await snapAt(-4.97, 22.5);
      if (o.kind !== "edge" || !/outline/.test(o.name) || Math.abs(o.p[0] + 5) > 1e-9) throw new Error(`by the boss's side: ${JSON.stringify(o)}`);
      await leave();
    });
    await step("a body hidden while sketching is no longer snapped to", async () => {
      await sketchOn(TOP);
      if (!(await model())?.pts.length) throw new Error("nothing to snap to before hiding");
      await page.evaluate(() => window.dadcad.setBodyMeta("e1", { visible: false }));
      await page.waitForTimeout(100);
      const m = await model();
      if (m && m.pts.length) throw new Error(`${m.pts.length} points of a hidden body still offered`);
      await page.evaluate(() => window.dadcad.setBodyMeta("e1", { visible: true }));
      await leave();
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
