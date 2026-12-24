// Regenerates the README screenshots against a running DadCAD (default http://localhost:3000/), with real parts.
// Usage: npx playwright install chromium && node scripts/screenshots.mjs [url] [only,these,shots]
import { chromium } from "playwright";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const url = process.argv[2] || "http://localhost:3000/";
const only = process.argv[3] ? new Set(process.argv[3].split(",")) : null;
const OUT = process.env.SHOTS_DIR || "docs/screenshots";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const DESK = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844, isMobile: true };

async function open(viewport, dark = false) {
  const ctx = await browser.newContext(viewport.isMobile
    ? { viewport, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: dark ? "dark" : "light" }
    : { viewport, deviceScaleFactor: 1.5, colorScheme: dark ? "dark" : "light" });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("pageerror", e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null, null, { timeout: 120000 });
  // (the timeline starts hidden; the README shows it, so each part's steps are in the pictures)
  await page.evaluate(() => window.dadcad.setTimelineShown(true, false));
  return page;
}
const idle = async (page) => { await page.waitForTimeout(300); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 240000 }); await page.waitForTimeout(500); };
const clean = (page) => page.evaluate(() => document.querySelectorAll(".toast, .toasts > *").forEach((t) => t.remove()));
const shot = async (page, name) => { await clean(page); await page.screenshot({ path: `${OUT}/${name}.png` }); console.log("  ", name); };
const want = (...names) => !only || names.some((n) => only.has(n));
/** look from a direction and frame everything, then move in (zoom < 1) and shift the target (model units) */
const view = async (page, dir, zoom = 1, shift = [0, 0, 0]) => {
  await page.evaluate(([d, z, sh]) => {
    const a = window.dadcad; a.vp.setView(d, [0, 0, 1], false); a.vp.fit(false);
    const t = a.vp.target; a.vp.setView(d, [0, 0, 1], false, [t.x + sh[0], t.y + sh[1], t.z + sh[2]], a.vp.distance * z);
  }, [dir, zoom, shift]);
  await page.waitForTimeout(500);
};
/** look from a direction at a model point, from `zoom` × the distance that frames everything */
const look = async (page, dir, target, zoom) => {
  await page.evaluate(([d, t, z]) => { const a = window.dadcad; a.vp.setView(d, [0, 0, 1], false); a.vp.fit(false); a.vp.setView(d, [0, 0, 1], false, t, a.vp.distance * z); }, [dir, target, zoom]);
  await page.waitForTimeout(500);
};
/** screen point of a model point */
const scr = (page, p) => page.evaluate((p) => { const a = window.dadcad, r = a.vp.el.getBoundingClientRect(), s = a.vp.worldToScreen(p); return [s[0] + r.left, s[1] + r.top]; }, p);

/** a fresh part from features (plain JSON, as saved) with its variables and body names / colours */
async function part(page, { name, params = [], features, bodies = {} }) {
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(({ name, params, features, bodies }) => {
    const a = window.dadcad;
    a.doc.name = name; a.doc.params = params; a.doc.features = features;
    for (const [id, m] of Object.entries(bodies)) a.doc.bodies[id] = { visible: true, component: "root", ...m };
    a.commit("build", true); a.renderTop?.();
  }, { name, params, features, bodies });
  await idle(page);
}

// ------------------------------------------------------------------ the parts
const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };      // local x → X, y → Z, up → −Y
const DOWN = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, -1] };
let n = 0;
const id = (s) => `${s}${++n}`;
const prim = (name, shape, params, o = {}) => ({ id: o.id ?? id("f"), name, type: "primitive", shape, params, plane: o.plane ?? XY, offset: o.off ?? ["0", "0", "0"], rotate: o.rotate ?? "0", centered: false, op: o.op ?? "new", targets: o.targets ?? [] });
const pattern = (name, body, o) => ({ id: id("f"), name, type: "pattern", bodies: [body], kind: "linear", dir: "X", count: "2", spacing: "10", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: true, ...o });
const combine = (name, target, tool, op) => ({ id: id("f"), name, type: "combine", target, tools: [tool], op, keepTools: false });

/** "Pi-hole case": an electronics enclosure with screw posts, ports, a vented lid with a label */
function enclosure() {
  const box = "box", post = "post", lid = "lid", screws = "screws", vent = "vent";
  const W = "w", D = "d", H = "h", T = "wall";
  const pd = "screw*2.6", sx = `${W} - 2*${T} - ${pd}`, sy = `${D} - 2*${T} - ${pd}`;
  const LX = `${W} + 18`;
  return {
    name: "Pi-hole case",
    params: [{ name: "w", expr: "96" }, { name: "d", expr: "66" }, { name: "h", expr: "30" }, { name: "wall", expr: "2.4" }, { name: "r", expr: "6" }, { name: "screw", expr: "3" }],
    features: [
      prim("Box", "box", { width: W, depth: D, height: H, radius: "r" }, { id: box }),
      prim("Hollow", "box", { width: `${W} - 2*${T}`, depth: `${D} - 2*${T}`, height: H, radius: `r - ${T}` }, { off: ["0", "0", T], op: "cut", targets: [box] }),
      prim("Screw post", "cylinder", { diameter: pd, height: `${H} - ${T}` }, { id: post, off: [`-(${sx})/2`, `-(${sy})/2`, T] }),
      prim("Pilot hole", "cylinder", { diameter: "screw*0.8", height: H }, { off: [`-(${sx})/2`, `-(${sy})/2`, `${T} + 2`], op: "cut", targets: [post] }),
      pattern("Four posts", post, { count: "2", spacing: sx, count2: "2", spacing2: sy, dir2: "Y" }),
      combine("Posts into box", box, post, "join"),
      prim("USB-C port", "box", { width: "11", depth: "5", height: "12", radius: "2.4" }, { plane: XZ, off: ["-22", "9", `${D}/2 - 6`], op: "cut", targets: [box] }),
      prim("HDMI port", "box", { width: "16", depth: "7", height: "12", radius: "1" }, { plane: XZ, off: ["2", "10", `${D}/2 - 6`], op: "cut", targets: [box] }),
      prim("Status LED", "cylinder", { diameter: "5", height: "12" }, { plane: XZ, off: ["-36", "12", `${D}/2 - 6`], op: "cut", targets: [box] }),
      prim("Lid", "box", { width: W, depth: D, height: T, radius: "r" }, { id: lid, off: [LX, "0", "0"] }),
      prim("Lid screw hole", "cylinder", { diameter: "screw + 0.4", height: `${T} + 2` }, { id: screws, off: [`${LX} - (${sx})/2`, `-(${sy})/2`, "-1"] }),
      prim("Countersink", "cone", { diameter: "screw*2", top: "screw + 0.4", height: "screw*0.5" }, { plane: DOWN, off: [`${LX} - (${sx})/2`, `(${sy})/2`, `-(${T} + 0.01)`], op: "join", targets: [screws] }),
      pattern("Four lid holes", screws, { count: "2", spacing: sx, count2: "2", spacing2: sy, dir2: "Y" }),
      combine("Holes into lid", lid, screws, "cut"),
      prim("Vent slot", "box", { width: "3.2", depth: "34", height: `${T} + 2`, radius: "1.4" }, { id: vent, off: [`${LX} - 30`, "0", "-1"] }),
      pattern("Vent slots", vent, { count: "8", spacing: "6.5" }),
      combine("Vents into lid", lid, vent, "cut"),
      { id: id("f"), name: "Label", type: "text", text: "PI-HOLE", plane: { origin: [0, 0, 2.4], xDir: [1, 0, 0], normal: [0, 0, 1] }, offset: [`${LX} + 28`, "0"], size: "6", depth: "0.6", rotate: "90", align: "center", spacing: "0.6", layout: 2, op: "cut", targets: [lid] },
    ],
    bodies: { [box]: { name: "Case", color: "#5b8db8" }, [lid]: { name: "Lid", color: "#e8a25c" } },
  };
}


/** a shelf bracket: two legs, a rounded inside corner, rounded ends and countersunk screw holes in each leg */
function bracket() {
  const base = "base";
  const FRONT = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };     // the upright's face, local y → Z
  return {
    name: "Shelf bracket",
    params: [{ name: "t", expr: "5" }],
    features: [
      prim("Shelf leg", "box", { width: "40", depth: "70", height: "t" }, { id: base, off: ["0", "35", "0"] }),
      prim("Wall leg", "box", { width: "40", depth: "t", height: "80" }, { off: ["0", "2.5", "0"], op: "join", targets: [base] }),
      prim("Brace", "wedge", { width: "36", depth: "8", height: "40" }, { off: ["0", "23", "t"], rotate: "90", op: "join", targets: [base] }),
      { id: id("f"), name: "Inside corner", type: "fillet", edges: [{ body: base, p: [-12, 5, 5] }, { body: base, p: [12, 5, 5] }], faces: [], bodies: [], pickMode: "edges", radius: "4" },
      { id: id("f"), name: "Rounded ends", type: "fillet", edges: [{ body: base, p: [-20, 70, 2.5] }, { body: base, p: [20, 70, 2.5] }, { body: base, p: [-20, 2.5, 80] }, { body: base, p: [20, 2.5, 80] }], faces: [], bodies: [], pickMode: "edges", radius: "8" },
      { id: id("f"), name: "Shelf screws", type: "hole", plane: { origin: [0, 0, 5], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["-12", "56"], ["12", "56"]], kind: "countersink", fit: "exact", diameter: "4.5", depth: "5", through: true, cbDiameter: "8", cbDepth: "3", csDiameter: "9", csAngle: "90", tapped: false, thread: { standard: "ISO", label: "M4x0.7", major: "4", pitch: "0.7", clearance: "0.15", leftHand: false }, targets: [base] },
      { id: id("f"), name: "Wall screws", type: "hole", plane: FRONT, points: [["-12", "60"], ["12", "60"]], kind: "countersink", fit: "exact", diameter: "4.5", depth: "5", through: true, cbDiameter: "8", cbDepth: "3", csDiameter: "9", csAngle: "90", tapped: false, thread: { standard: "ISO", label: "M4x0.7", major: "4", pitch: "0.7", clearance: "0.15", leftHand: false }, targets: [base] },
    ],
    bodies: { [base]: { name: "Bracket", color: "#5b8db8" } },
  };
}

/** an M10 hex bolt with a washer and a nut threaded onto it */
function boltAndNut() {
  const bolt = "bolt", nut = "nut", washer = "washer";
  const M10 = { standard: "ISO", label: "M10x1.5", major: "10", pitch: "1.5", clearance: "0.15", leftHand: false };
  return {
    name: "M10 bolt and nut",
    params: [],
    features: [
      prim("Head", "prism", { diameter: "19.6", sides: "6", height: "6.4" }, { id: bolt }),
      prim("Shank", "cylinder", { diameter: "10", height: "45" }, { off: ["0", "0", "6.4"], op: "join", targets: [bolt] }),
      { id: id("f"), name: "Thread M10x1.5", type: "thread", face: { body: bolt, p: [5, 0, 40] }, spec: M10, full: false, length: "30", offset: "0", chamfer: false },
      prim("Washer", "tube", { diameter: "20", inner: "10.5", height: "2" }, { id: washer, off: ["0", "0", "24"] }),
      prim("Nut", "prism", { diameter: "19.6", sides: "6", height: "8" }, { id: nut, off: ["0", "0", "26"] }),
      { id: id("f"), name: "Tapped M10", type: "hole", plane: { origin: [0, 0, 34], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "8.5", depth: "8", through: true, cbDiameter: "14", cbDepth: "3", csDiameter: "16", csAngle: "90", tapped: true, thread: M10, targets: [nut] },
    ],
    bodies: { [bolt]: { name: "Bolt", color: "#8a9aab" }, [washer]: { name: "Washer", color: "#c9b37a" }, [nut]: { name: "Nut", color: "#e8a25c" } },
  };
}

/** a meshing gear pair, a print-in-place hinge and a knurled thumb wheel */
function mechanisms() {
  const g1 = "g1", g2 = "g2", wheel = "wheel";
  const gear = (gid, name, teeth, x, rot, bore) => ({ id: gid, name, type: "gear", module: "2", teeth, pressure: "20", thickness: "10", bore, backlash: "0.15", helix: "20", herringbone: true, plane: XY, offset: [x, "0", "0"], rotate: rot, op: "new", targets: [] });
  return {
    name: "Gearbox odds and ends",
    params: [],
    features: [
      gear(g1, "Drive gear", "24", "0", "0", "8"),
      gear(g2, "Pinion", "12", "36", "15", "5"),
      { id: "hinge", name: "Hinge", type: "hinge", length: "50", width: "18", thickness: "3", diameter: "8", knuckles: "5", clearance: "0.35", holes: true, holeD: "3.4", plane: XY, offset: ["8", "-58", "0"], rotate: "0" },
      prim("Thumb wheel", "cylinder", { diameter: "26", height: "10" }, { id: wheel, off: ["70", "-48", "0"] }),
      { id: id("f"), name: "Knurl", type: "knurl", face: { body: wheel, p: [83, -48, 5] }, pattern: "diamond", pitch: "1.6", depth: "0.5", angle: "30", full: true, length: "10", offset: "0" },
      { id: id("f"), name: "Bore", type: "hole", plane: { origin: [0, 0, 10], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["70", "-48"]], kind: "simple", fit: "exact", diameter: "6", depth: "10", through: true, cbDiameter: "9", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: true, thread: { standard: "ISO", label: "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false }, targets: [wheel] },
    ],
    bodies: { [g1]: { name: "Drive gear", color: "#5b8db8" }, [g2]: { name: "Pinion", color: "#e8a25c" }, hinge: { name: "Hinge", color: "#8cc084" }, [wheel]: { name: "Thumb wheel", color: "#d46a6a" } },
  };
}

// ------------------------------------------------------------------ shots
if (want("hero")) {
  const page = await open(DESK);
  await part(page, enclosure());
  await view(page, [0.5, -1.2, 0.9], 0.72, [0, 4, 0]);
  await shot(page, "hero-desktop");
  await page.context().close();
}


const SMALL = { width: 1280, height: 800 };
const edit = async (page, name) => { await page.evaluate((n) => { const a = window.dadcad; a.editFeature(a.doc.features.find((f) => f.name === n)); }, name); await idle(page); };
// (Parameters open with the tool now: open it only if it isn't)
const params = async (page) => { if (!(await page.evaluate(() => window.dadcad.paramsOpen))) await page.click(".topbar .params-btn"); await page.waitForTimeout(600); };
const tapAt = async (page, p) => { const q = await scr(page, p); await page.touchscreen.tap(q[0], q[1]); await page.waitForTimeout(400); };
/** a part exported as an STL through the app's own Export, saved to a temporary file */
/** a mounting plate: M3 clearance holes, two heat-set inserts and a nut trap, the Hole tool's presets */
function mountPlate() {
  const T = { standard: "ISO", label: "M3x0.5", major: "3", pitch: "0.5", clearance: "0.15", leftHand: false };
  const hole = (name, pts, o) => ({ id: id("f"), name, type: "hole", plane: { origin: [0, 0, 6], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: pts, kind: "simple", fit: "exact", diameter: "3", depth: "6", through: true, flat: false, cbDiameter: "6", cbDepth: "3", csDiameter: "6", csAngle: "90", tapped: false, thread: T, targets: ["plate"], ...o });
  return {
    name: "Mount plate", params: [],
    features: [
      prim("Plate", "box", { width: "80", depth: "50", height: "6" }, { id: "plate", off: ["0", "0", "0"] }),
      hole("Screws", [["-32", "-17"], ["32", "-17"], ["-32", "17"], ["32", "17"]], { fit: "sliding" }),
      hole("Inserts", [["-12", "0"], ["12", "0"]], { kind: "insert", insertSize: "M3", diameter: "4", depth: "5", through: false }),
      hole("Nut trap", [["0", "12"]], { kind: "nutTrap", nutSize: "M3", diameter: "3.4", nutAF: "5.5", nutDepth: "2.6", fit: "snug" }),
    ],
  };
}

async function exportSTL(page, def, name, quality = "Fine") {
  await part(page, def);
  await page.evaluate(() => window.dadcad.exportDialog());
  await page.waitForTimeout(500);
  await page.locator(".modal .segmented .seg", { hasText: quality }).click();
  const got = page.waitForEvent("download", { timeout: 400000 });
  await page.locator(".modal .export-grid button", { hasText: "STL" }).first().click();
  // (the check before export may stop to say something: carry on)
  const anyway = page.locator("button", { hasText: "Export anyway" });
  const dl = await Promise.race([got, anyway.waitFor({ timeout: 400000 }).then(async () => { await anyway.click(); return got; })]);
  const file = join(mkdtempSync(join(tmpdir(), "dadcad-shots-")), name);
  await dl.saveAs(file);
  await page.evaluate(() => window.dadcad.closeModal?.());
  return file;
}
/** pick a file through the app's own Import, wait for the import in the view to finish its review; then Confirm
 *  (unless `review`: the review stays open for its picture) */
async function importMesh(page, file, review = false) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.evaluate(() => window.dadcad.importFile())]);
  await chooser.setFiles(file);
  await page.waitForFunction(() => document.body.dataset.mode === "import" && document.querySelector(".imp-panel"), null, { timeout: 60000 });
  // (done: the progress bar gone)
  await page.waitForFunction(() => { const p = document.querySelector(".imp-progress"); return p && p.hidden; }, null, { timeout: 240000 });
  await page.waitForTimeout(800);
  if (review) return;
  await page.locator(".btn.primary.confirm").click();
  await idle(page); await page.waitForTimeout(800);
}

// ---- the phone, first thing in the README: model, sketch, extrude + keypad, dark
const FRONT_WALL = { origin: [0, -33, 0], xDir: [1, 0, 0], normal: [0, -1, 0], label: "face" }; // the case's front, local y → Z
const PHONE_VIEW = [1.35, -0.75, 0.95];
if (want("phone")) {
  for (const dark of [false, true]) {
    const page = await open(PHONE, dark);
    await part(page, enclosure());
    await look(page, PHONE_VIEW, [50, 0, 4], 0.62);
    if (dark) { await shot(page, "phone-dark"); await page.context().close(); continue; }
    await tapAt(page, [-14, -33, 21]); // the case's front wall: the action bar for a flat face
    await shot(page, "phone-model");
    // sketch an Ethernet port on the front wall
    await page.evaluate((pl) => { const a = window.dadcad; a.selection = []; a.createSketch(pl); }, FRONT_WALL);
    await page.waitForTimeout(800);
    await look(page, [0, -1, 0], [8, -33, 15], 0.32);
    await page.evaluate(() => {
      const s = window.dadcad.sketcher; s.setTool("rect");
      s.pts = [[18, 6]]; s.ptSnaps = [{ p: [18, 6], kind: "free" }]; s.cursor = { p: [34, 19], kind: "free" };
      s.renderPreview(true); s.openPill(true);
    });
    await page.waitForTimeout(600);
    await shot(page, "phone-sketch");
    await page.evaluate(() => { const a = window.dadcad; a.sketcher.commitShape({ w: "16", h: "13" }); a.finishSketch(true); }); await idle(page);
    await page.evaluate(() => { const a = window.dadcad; a.startFeature("extrude"); a.draft.op = "cut"; a.draft.flip = true; a.draft.distance = "5"; a.draftChanged(true, 0); }); await idle(page);
    await look(page, [0.55, -1.3, 0.55], [22, -33, 10], 0.5);
    await shot(page, "phone-extrude");
    await page.touchscreen.tap(...(await page.evaluate(() => { const e = document.querySelector(".vp-pill:not(.gz-pill)"); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }))); await page.waitForTimeout(700);
    for (const k of ["2", ".", "4"]) { const c = await page.evaluate((k) => { const e = [...document.querySelectorAll(".keypad .kp-grid .kp-key")].find((b) => b.textContent === k); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, k); await page.touchscreen.tap(...c); await page.waitForTimeout(60); }
    await idle(page);
    await look(page, [0.55, -1.3, 0.55], [22, -33, 2], 0.5);
    await shot(page, "phone-keypad");
    await page.context().close();
  }
}

// ---- sketching: a constrained profile, tracing a photo, sketch fillets
if (want("sketch")) {
  const page = await open(SMALL);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad; a.doc.name = "Shelf bracket";
    a.createSketch({ origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0], label: "Right (YZ)" });
    const s = a.sketcher; let k = 0;
    const P = (x, y) => { const id = "p" + ++k; s.sk.points.push({ id, x, y }); return id; };
    const L = (p, q) => { const id = "l" + ++k; s.sk.entities.push({ id, kind: "line", p1: p, p2: q }); return id; };
    const C = (type, refs, extra = {}) => s.sk.constraints.push({ id: "c" + ++k, type, refs, ...extra });
    // an L with a brace: shelf 70 long, wall leg 80 high, 5 thick, a 36 × 40 brace
    const o = "o", a1 = P(70, 0), a2 = P(70, 5), a3 = P(41, 5), a4 = P(5, 45), a5 = P(5, 80), a6 = P(0, 80);
    const l1 = L(o, a1), l2 = L(a1, a2), l3 = L(a2, a3), l4 = L(a3, a4), l5 = L(a4, a5), l6 = L(a5, a6), l7 = L(a6, o);
    C("horizontal", [l1]); C("vertical", [l2]); C("horizontal", [l3]); C("vertical", [l5]); C("horizontal", [l6]); C("vertical", [l7]);
    C("distance", [l1], { expr: "70", value: 70 }); C("distance", [l7], { expr: "80", value: 80 }); C("distance", [l2], { expr: "t", value: 5 }); C("distance", [l6], { expr: "t", value: 5 });
    s.sk.entities.push({ id: "h1", kind: "circle", c: P(56, 2.5), r: 2.25, construction: true });
    s.solve(); s.setTool("select"); s.selection.add(l4); s.render(); a.renderSketchUI();
  });
  await page.evaluate(() => { const a = window.dadcad; a.doc.params = [{ name: "t", expr: "5" }]; a.vp.fit(false); });
  await page.waitForTimeout(800);
  await look(page, [1, 0, 0], [0, 30, 30], 1.3);
  await shot(page, "desk-sketch");
  await page.context().close();
}
if (want("trace")) {
  const page = await open(PHONE);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  // a stand-in phone photo: a bottle opener lying on a sheet of Letter paper, shot at an angle
  const png = await page.evaluate(async () => {
    const W = 215.9, H = 279.4, iw = 1200, ih = 1600;
    const quad = [[150, 1430], [1090, 1380], [930, 330], [300, 360]];
    const hom = (src, dst) => { const A = [], b = []; for (let i = 0; i < 4; i++) { const [x, y] = src[i], [u, v] = dst[i]; A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u); A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v); }
      for (let c = 0; c < 8; c++) { let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]]; for (let r = 0; r < 8; r++) { if (r === c) continue; const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; } }
      return [...b.map((v, i) => v / A[i][i]), 1]; };
    const Hm = hom([[0, 0], [W, 0], [W, H], [0, H]], quad);
    const map = (x, y) => { const w = Hm[6] * x + Hm[7] * y + 1; return [(Hm[0] * x + Hm[1] * y + Hm[2]) / w, (Hm[3] * x + Hm[4] * y + Hm[5]) / w]; };
    const c = document.createElement("canvas"); c.width = iw; c.height = ih; const g = c.getContext("2d");
    const grd = g.createLinearGradient(0, 0, iw, ih); grd.addColorStop(0, "#8a6f55"); grd.addColorStop(1, "#6e5641"); g.fillStyle = grd; g.fillRect(0, 0, iw, ih);
    g.fillStyle = "#f7f6f1"; g.beginPath(); quad.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.closePath(); g.fill();
    const path = (pts) => { g.beginPath(); pts.forEach(([x, y], i) => { const [u, v] = map(x, y); i ? g.lineTo(u, v) : g.moveTo(u, v); }); g.closePath(); };
    const shape = []; for (let i = 0; i <= 60; i++) { const a = Math.PI * (0.15 + 1.7 * i / 60); shape.push([108 + 34 * Math.cos(a), 190 + 34 * Math.sin(a)]); } shape.push([122, 70], [94, 70]);
    g.fillStyle = "#3b4a57"; path(shape); g.fill();
    g.fillStyle = "#f7f6f1"; const hole = []; for (let i = 0; i <= 40; i++) { const a = 2 * Math.PI * i / 40; hole.push([108 + 15 * Math.cos(a), 196 + 15 * Math.sin(a)]); } path(hole); g.fill();
    return c.toDataURL("image/jpeg", 0.9);
  });
  await page.evaluate(() => window.dadcad.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" })); await page.waitForTimeout(600);
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.evaluate(() => window.dadcad.sketcher.setTool("photo"))]);
  await chooser.setFiles({ name: "opener.jpg", mimeType: "image/jpeg", buffer: Buffer.from(png.split(",")[1], "base64") });
  await page.waitForFunction(() => !!window.dadcad.sketcher.sk.underlay); await page.waitForTimeout(1200);
  await page.evaluate(() => { document.querySelectorAll(".toast, .toasts > *").forEach((t) => t.remove()); window.dadcad.sketcher.photo.startMode("corners"); window.dadcad["renderSketchUI"](); });
  // Straighten finds the paper by itself: fine-tune a corner with the magnifier
  await page.waitForFunction(() => window.dadcad.sketcher.photo["marks"].length === 4, null, { timeout: 15000 }); await page.waitForTimeout(400);
  const ip = (ix, iy) => page.evaluate(([ix, iy]) => {
    const a = window.dadcad, u = a.sketcher.sk.underlay, im = a.sketcher.photo["img"]();
    const s = u.w / im.naturalWidth, X = (ix - im.naturalWidth / 2) * s, Y = -(iy - im.naturalHeight / 2) * s;
    const q = a.vp.worldToScreen([u.cx + X, u.cy + Y, 0]), R = a.vp.el.getBoundingClientRect(); return [q[0] + R.left, q[1] + R.top];
  }, [ix, iy]);
  const cdp = await page.context().newCDPSession(page);
  const tp = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
  const [x, y] = await ip(300, 360);
  await tp("touchStart", x, y); for (let i = 1; i <= 5; i++) { await tp("touchMove", x + 2 * i / 5, y - 1 * i / 5); await page.waitForTimeout(40); }
  await page.waitForTimeout(300);
  await shot(page, "phone-photo-trace");
  await tp("touchEnd", 0, 0);
  await page.context().close();
}
if (want("sketchfillet")) {
  const page = await open(PHONE);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad; a.doc.name = "Battery door";
    a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" });
    const s = a.sketcher; s.setTool("rect");
    s.pts = [[-22, -14]]; s.ptSnaps = [{ p: [-22, -14], kind: "free" }]; s.cursor = { p: [22, 14], kind: "free" };
    s.commitShape({ w: "44", h: "28" });
  });
  await page.waitForTimeout(600); await page.evaluate(() => window.dadcad.vp.fit(false)); await page.waitForTimeout(600);
  await page.evaluate(() => { const s = window.dadcad.sketcher; s.setTool("fillet"); });
  const [x, y] = await scr(page, [22, 14, 0]);
  await page.touchscreen.tap(x, y); await page.waitForTimeout(300);
  await page.evaluate(() => { const i = document.querySelector(".dim-pill .dim-input"); i.value = "6"; i.dispatchEvent(new Event("input")); });
  await page.waitForTimeout(400);
  await shot(page, "phone-sketch-fillet");
  await page.context().close();
}

// ---- modeling: fillet and hole tools on the bracket; the keypad and rotate on a phone
if (want("model")) {
  const page = await open(SMALL);
  await part(page, bracket());
  await edit(page, "Rounded ends");
  await params(page);
  await look(page, [-1.1, 1.4, 0.9], [0, 36, 44], 1.15);
  await shot(page, "desk-fillet");
  await page.evaluate(() => window.dadcad.cancelFeature()); await idle(page);
  await edit(page, "Wall screws");
  await params(page);
  await look(page, [-0.55, -1.4, 0.6], [0, 30, 34], 0.9);
  await shot(page, "desk-hole");
  await page.context().close();
  // the same holes on a phone: the picture of the hole in Parameters, its sizes beside their lines
  const ph = await open(PHONE);
  await part(ph, bracket());
  await edit(ph, "Wall screws");
  await params(ph);
  await look(ph, [-0.55, -1.4, 0.6], [0, 30, 34], 0.75);
  await ph.evaluate(() => { const b = document.querySelector(".params-body"), d = document.querySelector(".hole-diagram"); if (b && d) b.scrollTop += d.getBoundingClientRect().top - b.getBoundingClientRect().top - 6; });
  await ph.waitForTimeout(400);
  await shot(ph, "phone-hole");
  await ph.context().close();
}
if (want("phonemodel")) {
  const page = await open(PHONE);
  await part(page, bracket());
  await page.evaluate(() => { const a = window.dadcad, b = a.bodyIds()[0]; a.selection = [{ kind: "body", body: b, point: [0, 30, 3] }]; a.startFeature("move"); });
  await idle(page);
  await page.evaluate(() => { const a = window.dadcad; a.draft.translate = ["0", "20", "0"]; a.draftChanged(true, 0); }); await idle(page);
  await look(page, [-1.1, 1.4, 0.9], [0, 40, 28], 1.0);
  await shot(page, "phone-move");
  await page.context().close();
}

// ---- threads and mechanical parts
if (want("threads")) {
  const page = await open(SMALL);
  await part(page, boltAndNut());
  await edit(page, "Thread M10x1.5");
  await params(page);
  await look(page, [1, -1.3, 0.55], [0, 0, 26], 0.95);
  await shot(page, "desk-thread");
  await page.evaluate(() => window.dadcad.cancelFeature()); await idle(page);
  await page.context().close();
}
if (want("section")) {
  // through the middle of the bolt, washer and nut: the threads engaged
  const page = await open(SMALL);
  await part(page, boltAndNut());
  await page.evaluate(() => { const s = window.dadcad.sectionView; s.enter("front"); s.moveTo(0); });
  await page.waitForTimeout(1000);
  await look(page, [0.3, -1.4, 0.35], [0, 0, 25], 0.72);
  await shot(page, "desk-section");
  await page.context().close();
}
if (want("mech")) {
  const page = await open(SMALL);
  await part(page, mechanisms());
  await look(page, [0.6, -1.2, 1.1], [30, -18, 0], 0.68);
  await shot(page, "desk-mechanisms");
  await page.context().close();
}
if (want("knurl")) {
  // the thumb wheel's knurl on a phone: the band round it on the model, its pattern as a picture in Parameters
  const ph = await open(PHONE);
  await part(ph, mechanisms());
  await edit(ph, "Knurl");
  await ph.evaluate(() => { const d = window.dadcad.draft; d.full = false; d.length = "6"; d.offset = "2"; window.dadcad.draftChanged(true, 0); });
  await idle(ph);
  await params(ph);
  await look(ph, [0.7, -1.4, 0.55], [66, -48, 4], 0.42);
  await ph.evaluate(() => { const b = document.querySelector(".params-body"), d = document.querySelector(".params-body svg"); if (b && d) b.scrollTop += d.getBoundingClientRect().top - b.getBoundingClientRect().top - 40; });
  await ph.waitForTimeout(600);
  await shot(ph, "phone-knurl");
  await ph.context().close();
}

// ---- construction geometry on the bracket: a midplane between its sides, an axis down a screw hole, and a plane
// hinged on the shelf's far edge being set (its angle on the model); on a phone, the Construct menu
function bracketConstructed() {
  const b = bracket(), base = "base";
  b.features.push(
    { id: "con_mid", name: "Middle", type: "construct", kind: "midPlane", refs: [{ kind: "face", body: base, p: [-20, 35, 2.5], n: [-1, 0, 0] }, { kind: "face", body: base, p: [20, 35, 2.5], n: [1, 0, 0] }], visible: true },
    { id: "con_axis", name: "Screw axis", type: "construct", kind: "lineAxis", refs: [{ kind: "face", body: base, p: [-9.75, 56, 1.5] }], visible: true },
    { id: "con_tilt", name: "Shelf tilt", type: "construct", kind: "anglePlane", refs: [{ kind: "edge", body: base, p: [0, 70, 5] }], angle: "30", visible: true },
  );
  return b;
}
if (want("construct")) {
  const page = await open(SMALL);
  await part(page, bracketConstructed());
  await edit(page, "Shelf tilt");
  await look(page, [1.25, 1.1, 0.75], [0, 40, 22], 1.05);
  await shot(page, "desk-construct");
  await page.context().close();
  const ph = await open(PHONE);
  await part(ph, bracketConstructed());
  await look(ph, [1.25, 1.1, 0.75], [0, 40, 22], 1.25);
  await ph.click(".dock .construct-btn"); await ph.waitForTimeout(500);
  await shot(ph, "phone-construct");
  await ph.context().close();
}

// ---- printing: the Print check on the bracket (what could go wrong, one of them opened with its fixes, how strong it is),
// a hole printed on its own in several sizes, and finding out what the printer does
/** the bracket the way it hangs on the wall: its shelf up in the air, so there's something to say */
function bracketAsUsed() {
  const b = bracket();
  b.features.push({ id: id("f"), name: "As it hangs", type: "orient", bodies: ["base"], axis: [1, 0, 0], angle: "180", drop: true, center: false });
  return b;
}
const checked = async (page) => { await idle(page); await page.waitForFunction(() => { const c = window.dadcad.printCheck; return !!c.checked && !c.busy; }, null, { timeout: 120000 }); await page.waitForTimeout(900); };
const tapIn = (page, sel, text) => page.evaluate(([sel, text]) => { const b = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(text)); if (!b) throw new Error(`no ${sel} "${text}"`); b.click(); }, [sel, text]);
if (want("print")) {
  for (const [ctx, name] of [[SMALL, "desk"], [PHONE, "phone"]]) {
    const page = await open(ctx);
    await part(page, bracketAsUsed());
    await page.evaluate(() => window.dadcad.printCheck.enter()); await checked(page);
    if (name === "desk") await view(page, [0.9, 1.4, -0.35], 1.0, [0, 0, 0]);
    await page.waitForTimeout(600);
    await shot(page, `${name}-print-check`);
    await tapIn(page, ".pc-row", ""); await checked(page);
    await shot(page, `${name}-print-card`);
    if (name === "desk") {
      // loads: a shelf pushed down (bend) and the wall leg pulled from its top (across the layers), against the layer lines
      await page.evaluate(() => {
        const a = window.dadcad, m = a.lastResult.bodies[0];
        const face = (want) => { for (let g = 0; g < m.faceGroups.length / 2; g++) { const t = m.faceGroups[g * 2], i = m.triangles[t * 3] * 3; const n = [m.normals[i], m.normals[i + 1], m.normals[i + 2]], p = [m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]]; if (want(n, p)) return g; } return -1; };
        const shelf = face((n, p) => n[2] > 0.99 && p[2] > 4 && p[2] < 6 && p[1] > 30), wall = face((n, p) => n[2] > 0.99 && p[2] > 70);
        a.doc.loads = [{ id: "l1", body: m.id, face: shelf, tri: 0, kind: "bend" }, { id: "l2", body: m.id, face: wall, tri: 0, kind: "pull" }].filter((l) => l.face >= 0);
        a.exitMode(); a.printCheck.enter("strength");
      });
      await checked(page);
      await view(page, [-1.1, 1.4, 0.9], 1.45, [0, 0, 14]);
      await shot(page, "desk-strength");
      // one of its screw holes by itself, in four sizes
      await page.evaluate(() => { const a = window.dadcad, m = a.lastResult.bodies[0], i = m.faceTypes.findIndex((t, f) => { if (t !== "CYLINDRE") return false; let r = 0; const at = m.faceGroups[2 * f], n = m.faceGroups[2 * f + 1]; let lo = Infinity, hi = -Infinity; for (let k = 3 * at; k < 3 * (at + n); k++) { const x = m.vertices[3 * m.triangles[k]]; lo = Math.min(lo, x); hi = Math.max(hi, x); } r = hi - lo; return r > 3 && r < 7; });
        const v = m.triangles[3 * m.faceGroups[2 * i]]; a.printCheck.go("trial"); a.printCheck.trial.onPick({ kind: "face", body: m.id, index: i, faceType: "CYLINDRE", point: [m.vertices[3 * v], m.vertices[3 * v + 1], m.vertices[3 * v + 2]], normal: [0, 0, 1] }); });
      await page.waitForFunction(() => document.querySelector(".tp-pic img") && !document.querySelector(".tp-pic.wait"), null, { timeout: 120000 }); await page.waitForTimeout(600);
      await view(page, [-0.9, -1.4, 0.7], 1.15, [0, 0, 0]);
      await shot(page, "desk-test-print");
    }
    await page.context().close();
  }
}

// ---- exporting on a phone: tolerances adjusted for the printer, holes and threads
if (want("exportfit")) {
  const page = await open(PHONE);
  await part(page, boltAndNut());
  await page.evaluate(() => { const a = window.dadcad; a.settings.fit = { on: true, holes: "0.2", threads: "0.1" }; a.exportDialog(); });
  await page.waitForTimeout(800);
  await page.evaluate(() => document.querySelector(".fit-field")?.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(300);
  await shot(page, "phone-export-fit");
  await page.context().close();
}

// ---- multi-colour: paint the lid's top on the Pi case
if (want("paint")) {
  const page = await open(SMALL);
  const pc = enclosure();
  const lid = "lid", lx = 96 + 18;
  pc.features.push({ id: id("f"), name: "Paint 1", type: "paint", faces: [{ body: lid, p: [lx - 40, 20, 2.4] }], bodies: [], color: "#f2f2ee", pickMode: "faces" });
  await part(page, pc);
  await view(page, [0.5, -1, 0.9], 0.8, [20, 0, 0]);
  const [x, y] = await scr(page, [30, -33, 15]);
  await page.mouse.click(x, y); await page.waitForTimeout(300);
  await page.evaluate(() => window.dadcad.startFeature("paint")); await idle(page);
  await page.locator(".paint-swatch[title=Black]").click(); await idle(page);
  await shot(page, "desk-paint");
  await page.context().close();
}

// ---- the library: a Raspberry Pi 4 on printed standoffs, a 608 bearing and an M4 screw — ghosted references, REF
// in the Bodies tab
if (want("library")) {
  const page = await open(SMALL);
  const TOP = { origin: [0, 0, 5], xDir: [1, 0, 0], normal: [0, 0, 1] };
  const lib = (id, name, item, size, off, extra = {}) => ({ id, name, type: "library", item, size, length: "10", standoffs: false, standoffH: "5", plane: TOP, offset: [...off, "0"], rotate: "0", ...extra });
  await part(page, { name: "Pi mount", features: [
    prim("Base", "box", { width: "130", depth: "84", height: "5", radius: "4" }, { id: "base" }),
    lib("pi", "Raspberry Pi 4", "board", "rpi4", ["-18", "0"], { standoffs: true, standoffH: "5" }),
    lib("brg", "608 bearing", "bearing", "608", ["46", "20"]),
    lib("scr", "M4 screw", "screw", "M4", ["46", "-20"], { length: "16" }),
  ], bodies: { base: { name: "Base", color: "#aeb5bf" } } });
  await page.evaluate(() => window.dadcad.toggleBrowser()); await page.waitForTimeout(400);
  await view(page, [0.55, -1.25, 1.1], 0.85);
  await shot(page, "desk-library");
  await page.context().close();
}
// ---- how fixed a sketch is: a rectangle from the origin with only its width set — the edge that can't move green,
// what still can lit up blue, the chip saying how many ways
if (want("dof")) {
  const page = await open(PHONE);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad; a.doc.name = "Battery door";
    a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" });
    const s = a.sketcher; s.setTool("rect");
    s.pts = [[0, 0]]; s.ptSnaps = [{ p: [0, 0], kind: "point", ref: "o" }]; s.cursor = { p: [44, 28], kind: "free" };
    s.commitShape({ w: "44" });
    s.setTool("select");
  });
  await page.waitForTimeout(600);
  await page.evaluate(() => { const a = window.dadcad; a.vp.fit(false); a.sketcher.toggleShowFree(); }); await page.waitForTimeout(800);
  await shot(page, "phone-sketch-dof");
  await page.context().close();
}

const sketchPlate = () => {
  const a = window.dadcad; a.doc.name = "Fan grille";
  a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" });
  const s = a.sketcher;
  s.setTool("rect3Center");
  s.pts = [[0, 0], [0, 25], [30, 10]]; s.ptSnaps = [{ p: [0, 0], kind: "point", ref: "o" }, { p: [0, 25], kind: "free" }, { p: [30, 10], kind: "free" }];
  s.commitShape({});
  s.setTool("ellipse");
  s.pts = [[0, 0], [16, 0], [0, 9]]; s.ptSnaps = [{ p: [0, 0], kind: "point", ref: "o" }, { p: [16, 0], kind: "free" }, { p: [0, 9], kind: "free" }];
  s.commitShape({});
  s.setTool("slotArc3");
  s.pts = [[-22, -16], [22, -16], [0, -21], [0, -19]]; s.ptSnaps = s.pts.map((p) => ({ p, kind: "free" }));
  s.commitShape({});
  s.setTool("select");
};
// ---- the sketch tools: the phone's Draw menu on a family, the desktop's list of a family's shapes
if (want("sketchmenus")) {
  {
    const page = await open(PHONE);
    await page.evaluate(() => window.dadcad.newProject()); await idle(page);
    await page.evaluate(sketchPlate); await page.waitForTimeout(500);
    await page.evaluate(() => { const a = window.dadcad; a.vp.fit(false); a["openSkTray"]("draw", "circle"); a.sketcher.setTool("circleTan2"); a["renderSketchUI"](); });
    await page.waitForTimeout(700);
    await shot(page, "phone-sketch-draw");
    await page.context().close();
  }
  {
    const page = await open(SMALL);
    await page.evaluate(() => window.dadcad.newProject()); await idle(page);
    await page.evaluate(sketchPlate); await page.waitForTimeout(500);
    await page.evaluate(() => { const a = window.dadcad; a.vp.fit(false); a.sketcher.setTool("slotArcCenter"); a["skFly"] = "slot"; a["renderSketchUI"](); });
    await page.waitForTimeout(700);
    await shot(page, "desk-sketch-tools");
    await page.context().close();
  }
}
// ---- the magnifier on a phone: a line's end dragged onto the top of a circle
if (want("loupe")) {
  const page = await open(PHONE);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => {
    const a = window.dadcad; a.doc.name = "Knob";
    a.createSketch({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1], label: "Top (XY)" });
    const s = a.sketcher; s.sk.points.push({ id: "c1", x: 12, y: 0 }); s.sk.entities.push({ id: "ci", kind: "circle", c: "c1", r: 10 });
    s.solve(); s.setTool("line", true); a.vp.setView([0, 0, 1], [0, 1, 0], false, [6, 0, 0], 110);
  });
  await page.waitForTimeout(600);
  const cdp = await page.context().newCDPSession(page);
  const send = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
  const a = await scr(page, [-6, -14, 0]), b = await scr(page, [12.2, 9.8, 0]);
  await send("touchStart", [a]); await send("touchEnd", []); await page.waitForTimeout(200);
  await send("touchStart", [[b[0] - 30, b[1] + 20]]); await page.waitForTimeout(60);
  for (let k = 1; k <= 6; k++) { await send("touchMove", [[b[0] - 30 + 5 * k, b[1] + 20 - (20 / 6) * k]]); await page.waitForTimeout(40); }
  await page.waitForTimeout(500);
  await shot(page, "phone-loupe");
  await send("touchEnd", []);
  await page.context().close();
}

// ---- importing a mesh: STLs of the bracket and the Pi case, exported from DadCAD and brought back in
if (want("import")) {
  const page = await open(SMALL);
  const stl = await exportSTL(page, bracket(), "shelf-bracket.stl");
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await importMesh(page, stl, true);
  // (a step tapped: its faces light up)
  await page.locator("button.imp-chip-step").first().click(); await page.waitForTimeout(500);
  await shot(page, "desk-mesh-review");
  await page.locator(".btn.primary.confirm").click();
  await idle(page); await page.waitForTimeout(800);
  await shot(page, "desk-mesh-import");
  // a mounting plate drilled with the Hole tool's presets, as an STL, brought back in: its sketch fully defined, in
  // round numbers, and its holes named for what they're for
  const plateSTL = await exportSTL(page, mountPlate(), "mount-plate.stl");
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await importMesh(page, plateSTL);
  await page.evaluate(() => { const a = window.dadcad, sk = a.doc.features.find((f) => f.type === "sketch"); if (sk) a.editFeature(sk); });
  await page.waitForTimeout(1200);
  await page.evaluate(() => { const a = window.dadcad; a.vp.setView([0, 0, 1], [0, 1, 0], false); a.vp.fit(false); });
  await page.waitForTimeout(800);
  await shot(page, "desk-mesh-sketch");
  await page.context().close();
  const pcase = enclosure(); pcase.features = pcase.features.slice(0, pcase.features.findIndex((f) => f.name === "Lid")); pcase.name = "Pi-hole case";
  // (exported from a desktop page: the file is the same, and a phone page's download is slow to come)
  const dk = await open(SMALL);
  const stl2 = await exportSTL(dk, pcase, "pi-hole-case.stl");
  await dk.context().close();
  const ph = await open(PHONE);
  await ph.evaluate(() => window.dadcad.newProject()); await idle(ph);
  await importMesh(ph, stl2, true);
  await shot(ph, "phone-mesh-review");
  await ph.locator(".btn.primary.confirm").tap();
  await idle(ph); await ph.waitForTimeout(800);
  await shot(ph, "phone-mesh-import");
  await ph.context().close();
}

// ---- getting started: templates (the tutorials are paused: their shots only when asked for by name, "tutorial")
if (want("start")) {
  const page = await open(SMALL);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page);
  await page.evaluate(() => window.dadcad.makeDialog()); await page.waitForTimeout(600);
  await shot(page, "desk-templates");
  await page.context().close();
}
if (only?.has("tutorial")) {
  for (const phone of [false, true]) {
    const p = await open(phone ? { width: 390, height: 780, isMobile: true } : SMALL);
    await p.evaluate(() => window.dadcad.tutorial.start("intermediate")); await p.waitForTimeout(1500);
    const stop = phone ? 4 : 9; // phone: "Draw it from the middle"; desktop: "Pick the four corner edges"
    for (let i = 0; i < 14; i++) {
      if ((await p.evaluate(() => window.dadcad.tutorial.cur)) >= stop) break;
      await p.locator(".tut-card .tut-actions .btn.primary, .tut-auto").first().click(); await p.waitForTimeout(1800);
    }
    if (!phone) {
      await p.waitForTimeout(1200);
      const m = await p.evaluate(() => { const a = window.dadcad, t = a.tutorial, r = a.vp.el.getBoundingClientRect(); const [x, y] = a.vp.worldToScreen(t.pts[0]); return [r.left + x, r.top + y]; });
      await p.mouse.click(...m); await p.mouse.move(5, 400);
    }
    await p.waitForTimeout(2500);
    await shot(p, phone ? "phone-tutorial" : "desk-tutorial");
    await p.context().close();
  }
}

// ---- a phone on its side: a tool's sizes beside the part, and a sketch with its buttons down the left
if (want("sideways")) {
  const page = await open({ width: 844, height: 390, isMobile: true });
  await page.evaluate(() => window.dadcad.setTimelineShown(false, false));
  await part(page, bracket());
  await page.evaluate(() => { const a = window.dadcad, f = a.doc.features.filter((x) => x.type === "fillet").at(-1); a.editFeature(f); }); await idle(page); await page.waitForTimeout(900);
  await shot(page, "phone-sideways-tool");
  await page.evaluate(() => { for (let k = 0; k < 6; k++) window.dadcad.backStep(); }); await idle(page);
  await page.evaluate(() => window.dadcad.newProject()); await idle(page); await page.evaluate(sketchPlate); await page.waitForTimeout(600);
  await page.evaluate(() => { const a = window.dadcad; a.vp.fit(false); a.sketcher.setTool("circle"); a["openSkTray"]("draw"); }); await page.waitForTimeout(700);
  await shot(page, "phone-sideways-sketch");
  await page.context().close();
}
// ---- the apps: Settings → Server (the phone's side of the bridge played here, as in tests/apps.mjs)
if (want("apps")) {
  const ctx = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => {
    window.__DADCAD_HOST__ = { platform: "ios", version: "0", device: "iPhone", system: "iOS", server: null };
    window.DadCADHost = { onmessage: null, postMessage(m) { const { id, name } = JSON.parse(m); setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id, value: name === "kept" || name === "opened" ? [] : null }) }), 0); } };
  });
  const page = await ctx.newPage(); await page.goto(url); await page.waitForFunction(() => document.querySelector(".splash") == null, null, { timeout: 120000 });
  await part(page, bracket());
  await page.evaluate(() => { window.dadcad.settingsDialog(); [...document.querySelectorAll(".set-tab")].find((b) => b.textContent === "Server").click(); }); await page.waitForTimeout(600);
  await shot(page, "phone-app-server");
  await ctx.close();
}

await browser.close();
console.log("done");
