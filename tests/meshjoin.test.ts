// Mesh import, v0.24 — pieces stacked, not joined: a file of several closed pieces (a box with a pin pushed through it,
// two boxes overlapping or sitting one on the other) comes back as the one part they make, joined before any face is
// looked for; pieces apart come back side by side; a hollow inside stays hollow. Before v0.24 every one of these but the
// hollow came back as an empty solid (no faces, an import that wouldn't read). Also: a coarse turned part's profile is
// its round faces' (the mesh's corners), not its flat sides'; a crack the outline runs into and straight back out of is
// no part of it; a taper in a recovered sketch is drawn by its ends; and an STL a few millimetres across is millimetres.
import { check, near, withWasmlib } from "./lib";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { despike } from "../src/mesh2solid/turned";
import { defineSketch } from "../src/core/define";
import { meshUnitChoices } from "../src/io/meshunits";
import { Engine } from "../src/kernel/engine";
import { newDoc, type SketchFeature } from "../src/core/types";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
type T = number[][];
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, inward = false): T => {
  const v = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
  const out: T = [];
  for (const [a, b, c, d] of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) out.push([...v[a], ...v[b], ...v[c]], [...v[a], ...v[c], ...v[d]]);
  return inward ? out.map((t) => [...t.slice(0, 3), ...t.slice(6, 9), ...t.slice(3, 6)]) : out;
};
/** a round bar along z, cut into n flat sides (its corners on the circle), from z0 to z1 */
const bar = (r: number, z0: number, z1: number, n: number, cx = 0, cy = 0): T => {
  const out: T = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n, b = (2 * Math.PI * (i + 1)) / n;
    const p = [cx + r * Math.cos(a), cy + r * Math.sin(a)], q = [cx + r * Math.cos(b), cy + r * Math.sin(b)];
    out.push([cx, cy, z0, q[0], q[1], z0, p[0], p[1], z0], [cx, cy, z1, p[0], p[1], z1, q[0], q[1], z1]);
    out.push([p[0], p[1], z0, q[0], q[1], z0, q[0], q[1], z1], [p[0], p[1], z0, q[0], q[1], z1, p[0], p[1], z1]);
  }
  return out;
};
const stl = (tris: T) => {
  const b = new Uint8Array(84 + 50 * tris.length), dv = new DataView(b.buffer);
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((x, k) => dv.setFloat32(84 + 50 * i + 12 + 4 * k, x, true)));
  return b;
};
/** the import as the app puts it in the timeline, built: its volume, or what went wrong */
async function built(r: any): Promise<{ volume: number; problems: string[] }> {
  if (r.kind !== "solid") return { volume: NaN, problems: [`it's a ${r.kind} (${r.reason})`] };
  return withWasmlib(async () => {
    const eng = new Engine("preview"); eng.meshes = false;
    const doc = newDoc("t");
    const fix = (o: any): any => JSON.parse(JSON.stringify(o).replaceAll("__mesh_import__", "imp"));
    doc.features = r.tree ? fix([...r.tree, ...r.steps]) : [{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), ...(r.stepTol ? { tol: r.stepTol } : {}) }, ...fix(r.steps)];
    const res = await eng.evaluate(doc);
    const problems = res.status.filter((s: any) => s.error).map((s: any) => s.error);
    return { volume: problems.length ? NaN : eng.properties(["imp"], 1).volume, problems };
  });
}
const joinedNote = (r: any) => (r.report?.warnings ?? []).some((w: string) => /joined into one/.test(w));

const cases: [string, T, number, boolean][] = [
  ["two boxes overlapping", [...box(0, 0, 0, 20, 20, 10), ...box(10, 10, 5, 30, 30, 15)], 7500, true],
  ["a box with a pin pushed through it", [...box(0, 0, 0, 20, 20, 10), ...bar(3, -5, 15, 64, 10, 10)], 4000 + Math.PI * 9 * 10, true],
  ["a box sitting on another", [...box(0, 0, 0, 20, 20, 10), ...box(5, 5, 10, 15, 15, 20)], 5000, true],
  ["two boxes apart", [...box(0, 0, 0, 10, 10, 10), ...box(20, 0, 0, 30, 10, 10)], 2000, false],
  ["a box with a hollow inside", [...box(0, 0, 0, 20, 20, 20), ...box(5, 5, 5, 15, 15, 15, true)], 7000, false],
];
for (const [name, tris, want, joins] of cases) {
  const r: any = await meshToSolid(stl(tris), "x.stl", { units: "mm" });
  const b = await built(r);
  // (the pin's faces are true circles: a hair more than its 64 flat sides)
  check(`pieces: ${name} comes back as a solid of the right size${joins ? ", joined into one first" : ""}`, r.kind === "solid" && r.report.faces > 0 && !b.problems.length && near(b.volume, want, 2e-3) && joinedNote(r) === joins,
    `${r.kind} ${r.report?.faces} faces, ${b.problems.join("; ") || b.volume} vs ${want}, ${r.report?.warnings?.join(" | ")}`);
}
// the mesh's own join can't always be made (a piece that crosses itself, a crowd of pieces): the solids built from
// overlapping pieces are joined then instead, never left as an empty solid
{
  (globalThis as any).M2S_NOJOIN = 1;
  try {
    const r: any = await meshToSolid(stl(cases[0][1]), "x.stl", { units: "mm" });
    const b = await built(r);
    check("pieces: overlapping pieces the mesh join leaves alone are joined as solids", r.kind === "solid" && !b.problems.length && near(b.volume, 7500, 2e-3), `${r.kind} ${b.problems.join("; ") || b.volume}`);
  } finally { (globalThis as any).M2S_NOJOIN = 0; }
}

// brought in as the mesh itself (the Mesh choice, or what goes in when Confirm comes before the solid is ready): its
// stacked pieces are joined there too, into one closed solid of facets (before v0.24: "The STL isn't a closed solid")
{
  const data = Buffer.from(stl(cases[1][1])).toString("base64");
  const res = await built({ kind: "solid", tree: [{ id: "imp", name: "imp", type: "import", format: "stl", fileName: "x.stl", data }], steps: [] });
  // (the pin as its 64 flat sides, here: the mesh as it is)
  check("pieces: brought in as a mesh, a box with a pin through it is one closed solid", !res.problems.length && near(res.volume, 4000 + 32 * 9 * Math.sin(Math.PI / 32) * 10, 1e-3), `${res.problems.join("; ") || res.volume}`);
}

// a stepped shaft cut coarsely (24 sides): its profile's sizes are its round faces', the circle through the mesh's
// corners — not 0.85% short, along the middle of each flat side
{
  const tris = [...bar(5, 0, 10, 24), ...bar(3, 10, 25, 24)];
  // (two bars: the big one's top and the small one's bottom lie on each other — joined, they're one shaft)
  const r: any = await meshToSolid(stl(tris), "shaft.stl", { units: "mm" });
  const sk = (r.tree ?? []).find((s: any) => s.type === "sketch");
  const ys = (sk?.points ?? []).map((p: any) => +p.y.toFixed(4));
  check("turned: a coarsely cut shaft comes back spun round, at the size of its round faces (R5 and R3, not R4.96 and R2.97)", r.report.tree?.kind === "revolve" && ys.includes(5) && ys.includes(3), `${JSON.stringify(r.report?.tree)} ${JSON.stringify(ys)}`);
}

// a crack in an outline (it runs out and straight back the way it came, no width between) goes; a thin slot doesn't
{
  const crack = despike([[0, 0], [10, 0], [10, 5], [4, 5], [4, 2], [4, 5], [0, 5]], 1e-6);
  check("profile: a crack in the outline goes, its two sides one", JSON.stringify(crack) === JSON.stringify([[0, 0], [10, 0], [10, 5], [4, 5], [0, 5]]), JSON.stringify(crack));
  const slot = despike([[0, 0], [10, 0], [10, 5], [4.1, 5], [4.1, 2], [4, 2], [4, 5], [0, 5]], 1e-6);
  check("profile: …a thin slot (0.1 wide) stays", slot.length === 8, JSON.stringify(slot));
}

// a recovered sketch with a taper (a turned profile's cone, 2.9 tall from R2.25 to R2.5, a hair off as a mesh gives it):
// its height and ends come out round, not its slant (which, made 2.9, left it 2.889 tall)
{
  const P = (id: string, x: number, y: number) => ({ id, x, y });
  const pts = [P("a", 0, 0), P("b", 0, 2.2504), P("c", 2.8999, 2.5001), P("d", 2.8999, 0)];
  const sk: SketchFeature = {
    id: "s", name: "S", type: "sketch", plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, constraints: [], points: pts,
    entities: [{ id: "l1", kind: "line", p1: "a", p2: "b" }, { id: "l2", kind: "line", p1: "b", p2: "c" }, { id: "l3", kind: "line", p1: "c", p2: "d" }, { id: "l4", kind: "line", p1: "d", p2: "a" }],
  };
  const d = defineSketch(sk, { units: "mm", tol: 0.01, originFree: "x" });
  const c = d?.sk.points.find((p) => p.id === "c");
  check("define: a taper is drawn by its ends — 2.9 tall, R2.5 at the top", !!d && d.dof === 0 && !!c && Math.abs(c.x - 2.9) < 1e-6 && Math.abs(c.y - 2.5) < 1e-6,
    JSON.stringify(d && { dof: d.dof, c, dims: d.sk.constraints.filter((k) => k.expr != null).map((k) => `${k.type}=${k.expr}`) }));
}

// an STL's units, guessed as the slicers do (Bambu Studio, OrcaSlicer): inches only for something that holds less than a
// 2 mm cube as millimetres. A 5 mm watch pusher (26 mm³) is 5 mm — before v0.24 anything under 8 mm across was inches
{
  const label = (r: { choices: { label: string }[]; pick: number }) => r.choices[r.pick].label;
  const pusher = meshUnitChoices(5, 26.3), bracket = meshUnitChoices(2, 0.5), cube = meshUnitChoices(2, 8.5), scan = meshUnitChoices(0.4, 0.02);
  check("units: a 5 mm part holding 26 mm³ is millimetres; a 2 × 1 × 0.25 bracket inches; a 2 mm cube millimetres; under a millimetre across, metres",
    label(pusher) === "Millimetres" && label(bracket) === "Inches" && label(cube) === "Millimetres" && label(scan) === "Metres", [pusher, bracket, cube, scan].map(label).join(", "));
}

// v0.26.2 — bodies that share a wall, each written closed with the shared face drawn once for each, back to back (the
// Voron camera mount: three bodies, four edges where four triangles meet). The join only followed edges two triangles
// share, saw scraps on either side of the wall, joined nothing, and the import was built from the one clean piece — a
// fifth of the part, then a mesh. Round each crowded edge the triangles now pair as their solids go together
{
  const shared = [...box(0, 0, 0, 10, 10, 10), ...box(10, 0, 0, 20, 10, 10)];
  const { readMesh } = await import("../src/mesh2solid/convert");
  const { joinPieces } = await import("../src/mesh2solid/join");
  const j = await joinPieces(readMesh(stl(shared), "x.stl"));
  const { volume } = await import("../src/mesh2solid/mesh");
  check("join: two boxes sharing a wall, each written closed, are joined — one piece of 2,000 mm³", !!j && j.pieces === 2 && near(Math.abs(volume(j.mesh.V, j.mesh.F)), 2000, 1e-6), JSON.stringify(j && { pieces: j.pieces, v: volume(j.mesh.V, j.mesh.F) }));
  const r: any = await meshToSolid(stl(shared), "x.stl", { units: "mm" });
  const b = await built(r);
  check("join: …and come in as the one solid they make", r.kind === "solid" && near(b.volume, 2000, 1e-3), `${r.kind} ${b.volume} ${b.problems.join("; ")}`);
  // three in a row, the middle one sharing a wall with each
  const three = [...box(0, 0, 0, 10, 10, 10), ...box(10, 0, 0, 20, 10, 10), ...box(20, 0, 0, 30, 10, 10)];
  const j3 = await joinPieces(readMesh(stl(three), "x.stl"));
  check("join: …three in a row too (3,000 mm³)", !!j3 && j3.pieces === 3 && near(Math.abs(volume(j3.mesh.V, j3.mesh.F)), 3000, 1e-6), JSON.stringify(j3 && { pieces: j3.pieces, v: volume(j3.mesh.V, j3.mesh.F) }));
}
