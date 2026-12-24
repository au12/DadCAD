// Touch test for the controls on the model, in every tool that has them: rings, bands, rounding balls, tabs,
// calipers, arcs, corner grips, rows of copies, count chips and arrows — on a phone (with Parameters shut and open,
// upright and on its side) and a desktop. For each control it checks that
//  - a finger put down where it's drawn takes hold of it (nothing else is on top of it — no stolen taps),
//  - no two controls are so close a finger can't tell them apart,
//  - a touch drag along it moves its value the way it shows (a count's + and − change it by one),
//  - and nothing throws.
// Usage: node tests/controls.mjs [url] [only,these,scenarios]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const ONLY = process.argv[3] ? process.argv[3].split(",") : null;
const SHOTS = process.env.SHOTS; // a folder for a picture of each scenario, when looking into a failure
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0, checked = 0;

const PL = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const BOX = (id, w, d, h, off = ["0", "0", "0"]) => ({ id, name: id, type: "primitive", shape: "box", params: { width: String(w), depth: String(d), height: String(h) }, plane: PL, offset: off, rotate: "0", centered: false, op: "new", targets: [] });
const CYL = (id, dia, h, off = ["0", "0", "0"]) => ({ id, name: id, type: "primitive", shape: "cylinder", params: { diameter: String(dia), height: String(h) }, plane: PL, offset: off, rotate: "0", centered: false, op: "new", targets: [] });
const HOLE = (id, plane, pt, d) => ({ id, name: id, type: "hole", plane, points: [pt], kind: "simple", fit: "exact", diameter: String(d), depth: "10", through: true, cbDiameter: "9", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, thread: { standard: "ISO", label: "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false }, targets: [] });
const PAD = BOX("b0", 5, 5, 1, ["-60", "0", "0"]);
const top = (d, b, x, y) => `Object.assign(d,{plane:{origin:[0,0,B("${b}").max.z],xDir:[1,0,0],normal:[0,0,1]},points:[[String(${x}),String(${y})]]});`;

/** [the part, the tool, its option, the draft set up (a = app, d = draft, B(id) = a body's box), the view] */
const SCENARIOS = {
  "hole": [[BOX("b1", 60, 40, 15)], "hole", null, top("d", "b1", 'B("b1").min.x+10', 'B("b1").min.y+10') + `Object.assign(d,{kind:"simple",diameter:"3.4",through:false,depth:"8"});`],
  "hole-tiny": [[BOX("b1", 200, 120, 15)], "hole", null, top("d", "b1", 'B("b1").min.x+10', 'B("b1").min.y+10') + `Object.assign(d,{kind:"simple",diameter:"2",through:false,depth:"5"});`],
  "counterbore": [[BOX("b1", 60, 40, 15)], "hole", null, top("d", "b1", 0, 0) + `Object.assign(d,{kind:"counterbore",diameter:"6",cbDiameter:"11",cbDepth:"4",through:false,depth:"10"});`],
  "crush-ribs": [[BOX("b1", 60, 40, 15)], "hole", null, top("d", "b1", 0, 0) + `Object.assign(d,{kind:"crushRibs",diameter:"5",ribs:"4",through:true});`],
  "cylinder": [[PAD], "primitive", "cylinder", `Object.assign(d.params,{diameter:"30",height:"20"});`],
  "cylinder-above": [[PAD], "primitive", "cylinder", `Object.assign(d.params,{diameter:"30",height:"20"});`, [[0.01, 0.01, 1], [0, 1, 0]]],
  "cylinder-side": [[PAD], "primitive", "cylinder", `Object.assign(d.params,{diameter:"30",height:"20"});`, [[0, -1, 0.02], [0, 0, 1]]],
  "tube": [[PAD], "primitive", "tube", `Object.assign(d.params,{diameter:"30",inner:"20",height:"20"});`],
  "tube-thin": [[PAD], "primitive", "tube", `Object.assign(d.params,{diameter:"30",inner:"27",height:"20"});`],
  "cone": [[PAD], "primitive", "cone", ``],
  "sphere": [[PAD], "primitive", "sphere", ``],
  "torus": [[PAD], "primitive", "torus", ``],
  "prism": [[PAD], "primitive", "prism", ``],
  "box": [[PAD], "primitive", "box", ``],
  "fillet": [[BOX("b1", 40, 30, 20)], "fillet", null, `const b=B("b1"); d.edges=[{body:"b1",p:[(b.min.x+b.max.x)/2,b.min.y,b.max.z]}]; d.radius="3";`],
  "chamfer": [[BOX("b1", 40, 30, 20)], "chamfer", null, `const b=B("b1"); d.edges=[{body:"b1",p:[(b.min.x+b.max.x)/2,b.min.y,b.max.z]}]; d.distance="3";`],
  "round-for-printing": [[BOX("b1", 40, 30, 20)], "printRound", null, `d.bodies=["b1"];`],
  "shell": [[BOX("b1", 40, 30, 20)], "shell", null, `const b=B("b1"); d.body="b1"; d.faces=[{body:"b1",p:[(b.min.x+b.max.x)/2,(b.min.y+b.max.y)/2,b.max.z]}]; d.thickness="2";`],
  "knurl": [[CYL("b1", 24, 20)], "knurl", null, `const b=B("b1"); d.face={body:"b1",p:[b.max.x,(b.min.y+b.max.y)/2,10]}; d.full=false; d.length="8"; d.offset="3";`],
  "knurl-full": [[CYL("b1", 24, 20)], "knurl", null, `const b=B("b1"); d.face={body:"b1",p:[b.max.x,(b.min.y+b.max.y)/2,10]};`],
  "thread": [[CYL("b1", 10, 25)], "thread", null, `const b=B("b1"); d.face={body:"b1",p:[b.max.x,(b.min.y+b.max.y)/2,12]}; d.full=false; d.length="15"; d.offset="2";`],
  "pattern": [[BOX("b1", 10, 10, 10)], "pattern", null, `d.bodies=["b1"]; d.count="4"; d.spacing="15";`],
  "pattern-grid": [[BOX("b1", 8, 8, 8)], "pattern", null, `d.bodies=["b1"]; d.count="3"; d.spacing="14"; d.dir2="Y"; d.count2="2"; d.spacing2="14";`],
  "pattern-circle": [[BOX("b1", 6, 6, 6, ["20", "0", "0"])], "pattern", null, `d.bodies=["b1"]; d.kind="circular"; d.count="5"; d.angle="180";`],
  "mirror": [[BOX("b1", 20, 15, 10, ["10", "0", "0"])], "mirror", null, `d.bodies=["b1"]; d.plane="YZ"; d.offset="0";`],
  "split": [[BOX("b1", 40, 30, 20)], "split", null, `d.body="b1"; d.plane="XY"; d.offset="10";`],
  "offset-plane": [[BOX("b1", 40, 30, 20)], "construct", "offsetPlane", `const b=B("b1"); d.refs=[{kind:"face",body:"b1",p:[(b.min.x+b.max.x)/2,(b.min.y+b.max.y)/2,b.max.z],n:[0,0,1]}]; d.distance="10";`],
  "text": [[BOX("b1", 60, 30, 8)], "text", null, `const b=B("b1"); d.plane={origin:[0,0,b.max.z],xDir:[1,0,0],normal:[0,0,1]}; d.offset=[String((b.min.x+b.max.x)/2),String((b.min.y+b.max.y)/2)]; d.text="DadCAD"; d.size="8"; d.op="cut";`],
  "gear": [[PAD], "gear", null, ``],
  "hinge": [[BOX("b0", 5, 5, 1, ["-80", "0", "0"])], "hinge", null, ``],
  "snap-fit": [[PAD], "snapfit", null, `d.op="new";`],
  "draft": [[BOX("b1", 30, 30, 20)], "draft", null, `const b=B("b1"); d.faces=[{body:"b1",p:[(b.min.x+b.max.x)/2,b.min.y,10],n:[0,-1,0]}]; d.angle="8";`],
  "teardrop": [[BOX("b1", 40, 20, 30), HOLE("h1", { origin: [0, -10, 0], xDir: [1, 0, 0], normal: [0, -1, 0] }, ["0", "15"], 10)], "teardrop", null, `d.faces=[{body:"b1",p:[5,0,15]}]; d.up=[0,0,1];`],
  "scale": [[BOX("b1", 20, 15, 10)], "scale", null, `d.bodies=["b1"]; d.factor="1.5";`],
};
/** which run tries which scenarios (all of them upright on a phone; the rest a selection) */
const RUNS = [
  { label: "phone", ctx: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, params: false },
  { label: "phone+params", ctx: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, params: true, only: ["hole", "counterbore", "knurl", "knurl-full", "tube", "gear", "hinge", "pattern", "fillet", "text"] },
  { label: "landscape", ctx: { viewport: { width: 844, height: 390 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, params: false, only: ["hole", "knurl", "torus", "pattern-grid", "mirror", "round-for-printing", "scale"] },
  { label: "desktop", ctx: { viewport: { width: 1280, height: 800 } }, params: true, mouse: true, only: ["hole", "tube", "knurl", "fillet", "pattern", "split", "text", "teardrop", "draft"] },
];

async function run(R) {
  const ctx = await browser.newContext(R.ctx);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const cdp = R.mouse ? null : await ctx.newCDPSession(page);
  const idle = async () => { await page.waitForTimeout(250); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(350); };
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
  const fail = (what) => { failed++; console.log(`  FAIL ${R.label}: ${what}`); };
  /** a finger (or the mouse) pressed at a, moved to b in steps, let go */
  const drag = async (a, b) => {
    if (R.mouse) { await page.mouse.move(a[0], a[1]); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(a[0] + ((b[0] - a[0]) * i) / 8, a[1] + ((b[1] - a[1]) * i) / 8); await page.mouse.up(); return; }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: a[0], y: a[1] }] });
    for (let i = 1; i <= 8; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: a[0] + ((b[0] - a[0]) * i) / 8, y: a[1] + ((b[1] - a[1]) * i) / 8 }] }); await page.waitForTimeout(16); }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  const tap = async (p) => { if (R.mouse) await page.mouse.click(p[0], p[1]); else await page.touchscreen.tap(p[0], p[1]); };
  /** the controls once they've stopped moving (the view may still be gliding to frame the work) */
  const settled = async () => {
    let last = await probe();
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(200);
      const now = await probe();
      if (now.length === last.length && now.every((c, j) => Math.hypot(c.x - last[j].x, c.y - last[j].y) < 1)) return now;
      last = now;
    }
    return last;
  };
  const probe = () => page.evaluate(() => { const r = window.dadcad.vp.el.getBoundingClientRect(); return (window.dadcad.vp.handles?.probe() ?? []).map((p) => ({ ...p, x: p.x + r.left, y: p.y + r.top, minus: p.minus && [p.minus[0] + r.left, p.minus[1] + r.top], plus: p.plus && [p.plus[0] + r.left, p.plus[1] + r.top] })); });
  /** who's on top at a point on the page: a control's id, a tag's owner, or what else it is */
  const whoAt = (p) => page.evaluate(([x, y]) => {
    const e = document.elementFromPoint(x, y); if (!e) return "nothing";
    const own = e.closest("[data-owner]"); if (own && own.dataset.owner) return own.dataset.owner + (e.closest(".vp-pill") ? ":tag" : "");
    const g = e.closest(".vp-gizmo > g, .gz-pill, .gz-turn"); if (g) return "move-control";
    return (e.closest("button, .panel, .params-panel, .sheet, .keypad")?.className || e.tagName).toString().slice(0, 40);
  }, p);

  for (const [name, [base, tool, opt, set, view]] of Object.entries(SCENARIOS)) {
    if ((R.only && !R.only.includes(name)) || (ONLY && !ONLY.includes(name))) continue;
    try {
      await page.evaluate(() => { const a = window.dadcad; if (a.mode !== "model") a.exitMode(false); a.newProject(); });
      await idle();
      await page.evaluate((base) => { const a = window.dadcad; a.doc.features.push(...JSON.parse(JSON.stringify(base))); a.commit("setup"); }, base);
      await idle();
      await page.evaluate(([tool, opt, set, params]) => {
        const a = window.dadcad; a.selection = []; a.startFeature(tool, opt ?? undefined);
        const d = a.draft, B = (id) => a.vp.bodyBox(id);
        new Function("a", "d", "B", set)(a, d, B);
        a.paramsOpen = params; a.draftChanged(true, 0);
      }, [tool, opt, set, R.params]);
      await idle();
      if (view) { await page.evaluate((v) => window.dadcad.vp.setView(v[0], v[1], false), view); await page.waitForTimeout(500); }
      await page.waitForTimeout(400);
      await page.evaluate(() => document.querySelectorAll(".toast, .toasts > *").forEach((t) => t.remove()));
      const err0 = await page.evaluate(() => window.dadcad.lastResult?.status?.find((s) => s.id === window.dadcad.draft?.id)?.error ?? "");
      if (err0) fail(`${name}: the step failed — ${err0}`);
      const cs = await settled();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${R.label}-${name}.png` });
      if (!cs.length) { fail(`${name}: no controls on the model`); continue; }
      // 1 — each one is what's under a finger put down on it
      for (const c of cs) {
        checked++;
        const pts = c.kind === "chip" ? [[c.x, c.y], c.minus, c.plus] : [[c.x, c.y]];
        for (const p of pts) {
          const who = await whoAt(p);
          if (!who.startsWith(c.id)) fail(`${name}: ${c.key} (${c.look}) at ${p.map(Math.round)} — a finger there gets ${who}`);
        }
      }
      // 2 — no two so close a finger can't tell them apart
      for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
        const a = cs[i], b = cs[j], d = Math.hypot(a.x - b.x, a.y - b.y);
        if (a.kind !== "chip" && b.kind !== "chip" && d < (R.mouse ? 22 : 34)) fail(`${name}: ${a.key} (${a.look}) and ${b.key} (${b.look}) only ${Math.round(d)} px apart`);
      }
      // 3 — a drag along each moves its value the way it shows; a count's + and − change it by one
      const snapshot = await page.evaluate(() => JSON.stringify(window.dadcad.draft));
      for (const c0 of cs) {
        const now = (await settled()).find((x) => x.key === c0.key && x.look === c0.look);
        if (!now) continue;
        if (now.kind === "chip") {
          await tap(now.plus); await idle();
          const up = (await probe()).find((x) => x.key === c0.key && x.look === "count");
          if (!up || !(up.value > now.value)) fail(`${name}: + on ${c0.key} didn't add one (${now.value} → ${up?.value})`);
          else { await tap(up.minus); await idle(); const dn = (await probe()).find((x) => x.key === c0.key && x.look === "count"); if (!dn || dn.value !== now.value) fail(`${name}: − on ${c0.key} didn't take one off (${up.value} → ${dn?.value})`); }
        } else {
          if (!(Math.hypot(now.u[0], now.u[1]) > 0.5)) continue; // (seen end-on: nothing to check the direction against)
          // (at the top of its range: the other way, and it should come down)
          const sg = now.max != null && now.value >= now.max - 1e-6 ? -1 : 1, D = 36 * sg;
          await drag([now.x, now.y], [now.x + now.u[0] * D, now.y + now.u[1] * D]);
          await idle();
          const after = (await probe()).find((x) => x.key === c0.key && x.look === c0.look);
          if (!after) fail(`${name}: ${c0.key} (${c0.look}) gone after a drag`);
          else if (!((after.value - now.value) * sg > 1e-9)) fail(`${name}: dragging ${c0.key} (${c0.look}) the way it shows didn't ${sg > 0 ? "raise" : "lower"} it (${now.value} → ${after.value})`);
        }
        // (back as it was, for the next one)
        await page.evaluate((s) => { const a = window.dadcad, d = a.draft; for (const k of Object.keys(d)) delete d[k]; Object.assign(d, JSON.parse(s)); a.draftChanged(true, 0); }, snapshot);
        await idle();
      }
      console.log(`  ok   ${R.label}: ${name} — ${cs.map((c) => `${c.key}:${c.look}`).join(" ")}`);
    } catch (e) { fail(`${name}: ${e.message.split("\n")[0]}`); }
  }
  // the section view's plane, as a tab on the model
  if (!ONLY || ONLY.includes("section")) {
    try {
      await page.evaluate(() => { const a = window.dadcad; if (a.mode !== "model") a.exitMode(false); a.newProject(); });
      await idle();
      await page.evaluate((b) => { const a = window.dadcad; a.doc.features.push(b); a.commit("setup"); }, BOX("b1", 40, 30, 20)); await idle();
      await page.evaluate(() => window.dadcad.sectionView.enter()); await page.waitForTimeout(700);
      const t = (await probe()).find((c) => c.key === "section.offset");
      if (!t) fail("section: no plane tab");
      else {
        const who = await whoAt([t.x, t.y]);
        if (!who.startsWith(t.id)) fail(`section: a finger on the tab gets ${who}`);
        await drag([t.x, t.y], [t.x + t.u[0] * 36, t.y + t.u[1] * 36]); await page.waitForTimeout(400);
        const v = await page.evaluate(() => window.dadcad.sectionView.offset);
        if (!(v > t.value)) fail(`section: dragging the tab didn't move the plane (${t.value} → ${v})`);
        else console.log(`  ok   ${R.label}: section — tab moves the plane`);
      }
      await page.evaluate(() => window.dadcad.exitMode(false));
    } catch (e) { fail(`section: ${e.message.split("\n")[0]}`); }
  }
  // rounding a sketch corner: the ball on the rounding, dragged in, makes the radius bigger
  if (!ONLY || ONLY.includes("sketch-fillet")) {
    try {
      await page.evaluate(() => { const a = window.dadcad; if (a.mode !== "model") a.exitMode(false); a.newProject(); });
      await idle();
      await page.evaluate(() => {
        const a = window.dadcad;
        a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" });
        const s = a.sketcher; s.setTool("rect");
        s.pts = [[-22, -14]]; s.ptSnaps = [{ p: [-22, -14], kind: "free" }]; s.cursor = { p: [22, 14], kind: "free" };
        s.commitShape({ w: "44", h: "28" });
      });
      // (framed as the sketch tools frame it: clear of the banner and the drawing tools)
      await page.evaluate(() => window.dadcad.sketcher.setTool("fillet"));
      await page.waitForTimeout(400); await page.evaluate(() => { const a = window.dadcad; a.updateInsets(); a.frameSketch(a.editingSketch, false, false); }); await page.waitForTimeout(800);
      const c = await page.evaluate(() => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen([22, 14, 0]); return [s[0] + r.left, s[1] + r.top]; });
      await tap(c); await page.waitForTimeout(500);
      const r0 = await page.evaluate(() => document.querySelector(".dim-pill .dim-input")?.value);
      const ball = await page.evaluate(() => { const b = document.querySelector(".sk-ball"); if (!b) return null; const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; });
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${R.label}-sketch-fillet.png` });
      if (!ball) fail(`sketch fillet: no ball on the rounding (corner at ${c.map(Math.round)}, radius box ${r0 ?? "not open"})`);
      else {
        const on = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".sk-ball"), ball);
        if (!on) fail("sketch fillet: a finger on the ball doesn't get it");
        // (in, towards the inside of the corner: down and to the left from the top-right corner)
        const dir = [c[0] - ball[0], c[1] - ball[1]], l = Math.hypot(dir[0], dir[1]) || 1;
        await drag(ball, [ball[0] - (dir[0] / l) * 30, ball[1] - (dir[1] / l) * 30]); await page.waitForTimeout(400);
        const r1 = await page.evaluate(() => document.querySelector(".dim-pill .dim-input")?.value);
        if (!(parseFloat(r1) > parseFloat(r0))) fail(`sketch fillet: dragging the ball in didn't grow the radius (${r0} → ${r1})`);
        else console.log(`  ok   ${R.label}: sketch fillet — ball ${r0} → ${r1}`);
      }
      await page.evaluate(() => window.dadcad.exitMode(false));
    } catch (e) { fail(`sketch fillet: ${e.message.split("\n")[0]}`); }
  }
  if (errors.length) fail(`errors: ${[...new Set(errors)].join(" | ").slice(0, 400)}`);
  await ctx.close();
}

for (const R of RUNS) await run(R);
await browser.close();
console.log(failed ? `${failed} problem(s) in ${checked} controls` : `controls test passed (${checked} controls)`);
process.exit(failed ? 1 : 0);
