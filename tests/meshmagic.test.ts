// Mesh import, v0.21: volumes from the check's own triangles; a plain solid checked and offered before the steps; a
// step left in the solid when asked; a session that reads a file once and finds its faces once per tolerance; flat
// faces cut into just two triangles (CAD exporters at fine settings) found as faces, so the rounds round them come back
// as steps; meshes too dense to rebuild thinned instead of refused; and nothing in how hard it tries timed by the clock.
import { readFileSync } from "node:fs";
import { build, box, check, near, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { measure } from "../src/mesh2solid/measure";
import { ImportSession } from "../src/mesh2solid/session";
import { optionsKey } from "../src/mesh2solid/keys";
import { fingerprint } from "../src/mesh2solid/client";
import { decimate } from "../src/mesh2solid/thin";
import { readMesh } from "../src/mesh2solid/convert";
import { volume } from "../src/mesh2solid/mesh";
import { Nearest } from "../src/mesh2solid/deviation";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
const stlOf = (V: ArrayLike<number>, F: ArrayLike<number>) => {
  const n = F.length / 3, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let i = 0; i < n; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) dv.setFloat32(84 + 50 * i + 12 + 12 * j + 4 * k, V[3 * F[3 * i + j] + k], true);
  return new Uint8Array(buf);
};

// ---- volumes from triangles
{
  const t = await build([box("b", 30, 20, 10), { id: "f", name: "F", type: "fillet", edges: [{ body: "b", p: [15, 0, 10] }, { body: "b", p: [0, 10, 10] }], faces: [], bodies: [], pickMode: "edges", radius: "3" }]);
  check("filleted box builds", !t.problems.length, t.problems.join("; "));
  const s = (t as any).eng.state.get("b").shape;
  const m = measure(s, 0.0167);
  check("measure: a filleted box's volume from its triangles is the kernel's, to a part in ten thousand", near(m.volume, s.volume(), 1e-4), `${m.volume} vs ${s.volume()}`);
  check("measure: …and its area too", near(m.area, s.area(), 1e-4), `${m.area} vs ${s.area()}`);
  check("measure: …worked out once per solid and tolerance", measure(s, 0.0167) === m);
}

// a plate with a countersunk hole and a chamfered edge, as a mesh (as in meshreview.test)
const plate = await build([box("b", 30, 30, 10),
  { id: "h", name: "Hole", type: "hole", plane: { origin: [0, 0, 10], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "countersink", fit: "exact", diameter: "4", depth: "10", through: true, flat: false, cbDiameter: "7", cbDepth: "3", csDiameter: "8", csAngle: "90", tapped: false, thread: { standard: "ISO", label: "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false }, targets: ["b"] },
  { id: "c", name: "Chamfer", type: "chamfer", edges: [{ body: "b", p: [2, 0, 0] }], faces: [], bodies: [], pickMode: "edges", distance: "0.5" }]);
check("plate builds", !plate.problems.length, plate.problems.join("; "));
const plateSTL = new Uint8Array(toSTL(plate.eng.exportMesh(["b"], "fine")));

// ---- the plain solid first, then the steps
{
  const events: string[] = [];
  let solid: any = null;
  const r: any = await meshToSolid(plateSTL, "plate.stl", { units: "mm" }, undefined, {
    onSolid: (s) => { events.push("solid"); solid = s; },
    onFound: () => events.push("found"),
    onSteps: () => events.push("steps"),
  });
  events.push("done");
  check("plain solid first: offered before the steps are done, checked (a solid, no steps)", events.indexOf("solid") >= 0 && events.indexOf("solid") < events.indexOf("done") && solid?.kind === "solid" && solid.steps.length === 0, events.join(","));
  check("plain solid first: …the steps' regions said before any is checked", events.indexOf("found") >= 0 && events.indexOf("found") < events.indexOf("solid"), events.join(","));
  check("plain solid first: …and the steps still come back", r.kind === "solid" && r.steps.some((s: any) => s.type === "chamfer") && r.steps.some((s: any) => s.type === "hole"), JSON.stringify(r.steps?.map((s: any) => s.type)));
  // each step's faces, for the review
  const v = r.report.view;
  const lit = r.steps.map((s: any, i: number) => s.type === "sketch" || !v?.step ? true : v.step.some((x: number) => x === (r.stepLight?.[i] ?? i)));
  check("review: every step lights up some of the mesh's triangles", !!v?.step && lit.every(Boolean), JSON.stringify(lit));
  check("review: each step says what leaves it in the solid", r.stepKeys?.length === r.steps.length && r.stepKeys.some((k: any) => (k?.blends?.length || k?.holes?.length)));
  // the chamfer on the hole's far edge goes with the hole: it lights up with it, and can't be left in on its own
  const ci = r.steps.findIndex((s: any) => s.type === "chamfer"), hi = r.steps.findIndex((s: any) => s.type === "hole");
  check("review: a hole's chamfer goes with the hole (lit with it, no switch of its own)", r.stepLight?.[ci] === hi && r.stepKeys[ci] === null && !!r.stepKeys[hi], JSON.stringify([r.stepLight, r.stepKeys]));
  // leave the hole in the solid
  const fi = hi;
  const r2: any = await meshToSolid(plateSTL, "plate.stl", { units: "mm", exclude: r.stepKeys[fi] });
  check("leave in the solid: the hole asked to stay in the solid isn't a step any more", r2.kind === "solid" && !r2.steps.some((s: any) => s.type === "hole"), JSON.stringify(r2.steps?.map((s: any) => s.type)) + ` kept ${r2.report?.kept}`);
}

// ---- a session: the file read once, its faces found once per tolerance, results remembered
await withWasmlib(async () => {
  const s = new ImportSession(fingerprint(plateSTL), plateSTL, "plate.stl");
  const ready = async () => {};
  const a = await s.run({ units: "mm" }, ready);
  const b = await s.run({ units: "mm", features: false }, ready);
  const c = await s.run({ units: "mm" }, ready);
  check("session: Steps then Solid then Steps — read once, faces found once", s.stats.reads === 1 && s.stats.prepares === 1, JSON.stringify(s.stats));
  check("session: …the same choice again is the same result, not worked out again", c === a && b.kind === "solid" && (b as any).steps.length === 0);
  await s.run({ units: "mm", tolerance: 0.02 }, ready);
  check("session: a new tolerance finds faces again, but doesn't read the file again", s.stats.reads === 1 && s.stats.prepares === 2, JSON.stringify(s.stats));
});
check("keys: a file's fingerprint is its bytes'", fingerprint(plateSTL) === fingerprint(plateSTL.slice()) && fingerprint(plateSTL) !== fingerprint(plateSTL.subarray(0, plateSTL.length - 50)));
check("keys: the steps left in the solid, in any order, are the same choice", optionsKey({ units: "mm", exclude: { blends: [3, 1] } }) === optionsKey({ units: "mm", exclude: { blends: [1, 3] } }) && optionsKey({ units: "mm" }) !== optionsKey({ units: "mm", features: false }));

// ---- flat faces of two triangles (SMLib's own fine export of a rounded box): found as faces, rounds as steps
{
  // (on WASMLib whichever kernel the tests run on: it's SMLib's export that cuts flats into two triangles)
  const stl = await withWasmlib(async () => {
    const t = await build([box("b", 60, 40, 20)]);
    const s = (t as any).eng.state.get("b").shape;
    const r = s.fillet(s.edges, 3);
    const m = r.mesh({ tolerance: 0.002, angularTolerance: 0.05 });
    return stlOf(m.vertices, m.triangles);
  });
  const n = (stl.length - 84) / 50;
  const t0 = Date.now();
  const r: any = await meshToSolid(stl, "roundbox.stl", { units: "mm" });
  const fillets = (r.steps ?? []).filter((x: any) => x.type === "fillet").reduce((k: number, x: any) => k + x.edges.length, 0);
  check(`fine CAD export (${n} triangles, each flat face two of them): a sketch pushed up and its 12 rounded edges as fillets`, r.kind === "solid" && r.report.tree?.sketches === 1 && fillets === 12,
    `${r.kind} ${JSON.stringify(r.report.tree)} fillets ${fillets} in ${Date.now() - t0} ms (was a mesh before v0.21)`);
}

// ---- too dense to rebuild: thinned, not refused
{
  const raw = readMesh(new Uint8Array(readFileSync(new URL("./fixtures/mesh/storage-base-unit.stl", import.meta.url))), "x.stl");
  const d = decimate(raw, 8000);
  const orig = new Set<string>(); for (let v = 0; v < raw.V.length / 3; v++) orig.add(`${raw.V[3 * v]},${raw.V[3 * v + 1]},${raw.V[3 * v + 2]}`);
  let own = true; for (let v = 0; v < d.V.length / 3 && own; v++) own = orig.has(`${d.V[3 * v]},${d.V[3 * v + 1]},${d.V[3 * v + 2]}`);
  const near2 = new Nearest({ V: d.V, F: d.F });
  let worst = 0; for (let v = 0; v < raw.V.length / 3; v += 3) worst = Math.max(worst, near2.distance([raw.V[3 * v], raw.V[3 * v + 1], raw.V[3 * v + 2]], 2));
  check("thinning: 23,052 triangles to 8,000, every corner one of the file's own", d.F.length / 3 <= 8000 && own, `${d.F.length / 3} triangles, own corners ${own}`);
  check("thinning: …the same volume, and the surface within a few tenths of a millimetre", near(Math.abs(volume(d.V, d.F)), Math.abs(volume(raw.V, raw.F)), 2e-3) && worst < 0.5, `volume ${volume(d.V, d.F)} vs ${volume(raw.V, raw.F)}, worst ${worst.toFixed(3)} mm`);
}

// ---- how hard it tries is counted, not timed (a phone gets the same part as a desktop)
{
  const src = ["pipeline", "segment", "brep"].map((f) => readFileSync(new URL(`../src/mesh2solid/${f}.ts`, import.meta.url), "utf8")).join("\n");
  const timed = src.split("\n").filter((l) => /(Date\.now|now)\(\)\s*-\s*\w+\s*[<>]|until\b.*Date\.now|Date\.now\(\)\s*>/.test(l) && !/console\.log|DBG/.test(l));
  check("no cut-off in the mesh import is a time", !timed.length, timed.join(" | "));
}
