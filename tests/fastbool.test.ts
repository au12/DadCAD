// Quick previews while dragging: a step that cuts or joins is combined on meshes (Manifold) for the view, and must look
// like the exact result — same volume within a little, same place — and never be kept, reused or built upon.
import { check, box, cylinder, near, XY } from "./lib";
import { Engine, type BodyMesh } from "../src/kernel/engine";
import { initFast } from "../src/kernel/fastbool";
import { newDoc } from "../src/core/types";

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
void XY;
