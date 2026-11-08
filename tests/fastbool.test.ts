// Quick previews while dragging: a step that cuts or joins is combined on meshes (Manifold) for the view, and must look
// like the exact result — same volume within a little, same place — and never be kept, reused or built upon.
import { check, box, cylinder, near, XY } from "./lib";
import { Engine, type BodyMesh } from "../src/kernel/engine";
import { initFast } from "../src/kernel/fastbool";
import { newDoc } from "../src/core/types";
import { setTextFont } from "../src/kernel/text";
import opentype from "opentype.js";
import { readFileSync } from "fs";
{ const buf = readFileSync(new URL("../src/assets/fonts/Roboto-Bold.ttf", import.meta.url)); setTextFont(opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))); }

await initFast();

/** volume enclosed by a triangle mesh */
function meshVolume(m: BodyMesh) {
  const v = m.vertices, t = m.triangles;
  let s = 0;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
    s += v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) - v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c]) + v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c]);
  }
  return s / 6;
}
const top = (z: number) => ({ origin: [0, 0, z], xDir: [1, 0, 0], normal: [0, 0, 1] });
const grid: string[][] = [];
for (let i = 0; i < 16; i++) for (let j = 0; j < 12; j++) grid.push([String(-75 + 10 * i), String(-45 + 8 * j)]);
const holes = (dia: number) => ({ id: "h", name: "Hole", type: "hole", plane: top(6), points: grid, kind: "simple", fit: "exact", diameter: String(dia), depth: "10", through: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, targets: [] });

// 192 holes through a plate, the hole step open and its diameter being dragged
const eng = new Engine("preview");
const doc = newDoc("fast");
doc.features.push(box("b", 160, 100, 6), holes(3) as any);
doc.focus = "h";
await eng.evaluate(doc);
(doc.features[1] as any).diameter = "4";
let t = performance.now();
const quick = await eng.evaluate(doc, { fast: true });
const quickMs = performance.now() - t;
const qm = quick.bodies.find((b) => b.id === "b")!;
check("a dragged hole step comes back as a quick preview", quick.fast === true && !!qm);
t = performance.now();
const exact = await eng.evaluate(doc);
const exactMs = performance.now() - t;
const em = exact.bodies.find((b) => b.id === "b")!;
check("the exact build after it is exact (not a preview)", !exact.fast);
const exactVol = 160 * 100 * 6 - 192 * Math.PI * 4 * 6;
check("the preview's volume matches the exact part (within 1%)", near(meshVolume(qm), exactVol, 0.01), `${meshVolume(qm).toFixed(1)} vs ${exactVol.toFixed(1)}`);
check("…as does the exact mesh", near(meshVolume(em), exactVol, 0.01));
check("the preview sits where the part is", qm.bbox.every((p, i) => p.every((x, k) => Math.abs(x - em.bbox[i][k]) < 0.05)));
check("the preview draws edges (top and bottom rims of every hole, and the plate's)", qm.edges.length / 6 > 192 * 2 * 8);
check("the preview keeps the plate's faces numbered as before and adds the hole walls", qm.faceGroups.length / 2 >= 6 + 192 && qm.faceTypes.filter((x) => x === "CYLINDRE").length >= 192);
console.log(`    (192 holes: preview ${quickMs.toFixed(0)} ms, exact ${exactMs.toFixed(0)} ms)`);
check("the preview is much quicker than the exact build", quickMs * 2 < exactMs, `${quickMs.toFixed(0)} vs ${exactMs.toFixed(0)} ms`);
// the hole walls are the tool's faces seen from inside: their normals have to face into each hole, out of the material
{
  let wrong = 0, seen = 0;
  for (let g = 0; g < qm.faceGroups.length / 2; g++) {
    if (qm.faceTypes[g] !== "CYLINDRE") continue;
    for (let t = qm.faceGroups[g * 2]; t < qm.faceGroups[g * 2] + qm.faceGroups[g * 2 + 1]; t++) {
      const i = qm.triangles[t * 3], x = qm.vertices[i * 3], y = qm.vertices[i * 3 + 1];
      // the nearest hole centre on the grid
      const cx = Math.round((x + 75) / 10) * 10 - 75, cy = Math.round((y + 45) / 8) * 8 - 45;
      seen++;
      if ((x - cx) * qm.normals[i * 3] + (y - cy) * qm.normals[i * 3 + 1] > 0) wrong++;
    }
  }
  check("the cut walls face into the holes (lit from inside, as the exact mesh)", seen > 0 && wrong === 0, `${wrong} of ${seen}`);
}
// a preview is never kept: the same value again rebuilds exactly rather than handing the preview back
const again = await eng.evaluate(doc);
check("a preview is never reused as the result", !again.fast && again.bodies.find((b) => b.id === "b") === em);

// joining: a boss on a plate, its height dragged
{
  const e2 = new Engine("preview");
  const d2 = newDoc("join");
  d2.features.push(box("p", 40, 40, 5), cylinder("c", 10, 8, { op: "join", targets: ["p"], at: [0, 0, 5] }) as any);
  d2.focus = "c";
  const r = await e2.evaluate(d2, { fast: true });
  const m = r.bodies.find((b) => b.id === "p")!;
  check("a join previews as one body", r.fast === true && r.bodies.length === 1 && near(meshVolume(m), 40 * 40 * 5 + Math.PI * 25 * 8, 0.01));
  // and a later step isn't previewed: only the last step, the one open
  d2.focus = "p";
  const r2 = await e2.evaluate(d2, { fast: true });
  check("only the open step, built last, is ever previewed", !r2.fast);
}

// a cut that takes a whole body away still says so
{
  const e3 = new Engine("preview");
  const d3 = newDoc("gone");
  d3.features.push(box("s", 10, 10, 10), box("k", 30, 30, 30, { op: "cut", targets: ["s"], at: [-10, -10, -10] }) as any);
  d3.focus = "k";
  const r = await e3.evaluate(d3, { fast: true });
  check("a preview that cuts a body away warns, as the exact build does", r.bodies.length === 0 && !!r.status.find((s) => s.id === "k")?.warning);
}

/**
 * The step being dragged is the last one: build it quickly and exactly, and compare every body (same bodies, volume
 * within 1%, same place)
 */
async function same(label: string, features: any[]) {
  const e = new Engine("preview"), d = newDoc(label);
  d.features.push(...features);
  d.focus = features[features.length - 1].id;
  const q = await e.evaluate(d, { fast: true });
  const x = await e.evaluate(d);
  const qs = new Map(q.bodies.map((b) => [b.id, b])), xs = new Map(x.bodies.map((b) => [b.id, b]));
  const sameIds = qs.size === xs.size && [...xs.keys()].every((k) => qs.has(k));
  const bad = [...xs].filter(([id, xb]) => { const qb = qs.get(id); return !qb || !near(meshVolume(qb), meshVolume(xb), 0.01) || !qb.bbox.every((p, i) => p.every((v, k) => Math.abs(v - xb.bbox[i][k]) < 0.05)); }).map(([id]) => id);
  const st = q.status[q.status.length - 1];
  check(`${label}: previewed, and it matches the exact build`, q.fast === true && !x.fast && sameIds && !bad.length && !st.error, `fast ${q.fast}, bodies ${[...qs.keys()]} vs ${[...xs.keys()]}, off: ${bad}${st.error ? ", " + st.error : ""}`);
}
const XYp = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const pat = (o: any) => ({ id: "p", name: "p", type: "pattern", bodies: ["k"], kind: "linear", dir: "X", count: "6", spacing: "12", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: false, ...o });
await same("a row of copies", [cylinder("k", 6, 10, { at: [0, 0, 0] }), pat({})]);
await same("a grid of copies, joined", [box("k", 8, 8, 4), pat({ dir2: "Y", count2: "4", spacing2: "6", join: true })]);
await same("copies round an axis", [cylinder("k", 6, 10, { at: [22, 0, 0] }), pat({ kind: "circular", count: "12" })]);
await same("copies round an axis, joined to overlap", [box("k", 30, 4, 4, { at: [0, -2, 0] }), pat({ kind: "circular", count: "8", join: true })]);
await same("combine: join", [box("a", 40, 40, 10), cylinder("c", 12, 20, { at: [10, 10, 5] }), { id: "cb", name: "cb", type: "combine", target: "a", tools: ["c"], op: "join", keepTools: false }]);
await same("combine: cut, keeping the tool", [box("a", 40, 40, 10), cylinder("c", 12, 20, { at: [10, 10, -5] }), { id: "cb", name: "cb", type: "combine", target: "a", tools: ["c"], op: "cut", keepTools: true }]);
await same("combine: intersect", [box("a", 40, 40, 10), cylinder("c", 30, 20, { at: [20, 20, -5] }), { id: "cb", name: "cb", type: "combine", target: "a", tools: ["c"], op: "intersect", keepTools: false }]);
const textOn = (op: string) => ({ id: "t", name: "t", type: "text", text: "DadCAD", plane: { origin: [0, 0, 5], xDir: [1, 0, 0], normal: [0, 0, 1] }, offset: ["0", "0"], size: "8", depth: "1", rotate: "0", align: "center", layout: 2, op, targets: ["b"] });
await same("text engraved", [box("b", 70, 20, 5, { at: [-35, -10, 0] }), textOn("cut")]);
await same("text embossed", [box("b", 70, 20, 5, { at: [-35, -10, 0] }), textOn("join")]);
void XYp; void XY;
