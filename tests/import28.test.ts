// @wasmlib
// Mesh import, v0.28: a round face has to hold its own edges. Any smooth run of points and one more lie on some ball, so a
// fan of long thin triangles — how a nearly flat, slightly bent side comes out of a CAD program — was read as a ball
// metres across, its straight edges up to 0.16 mm off it: the part closed and looked right, and the kernel weighed it
// wrong (the corpus's DC-065, 1,300 mm³ of 258,000), so steps on it were refused or came out wrong.
import { box, build, check, near, polySketch, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { meshVolume } from "../src/kernel/verify";
import { niceSize, recognise } from "../src/mesh2solid/features";
import { prepareJoined } from "../src/mesh2solid/convert";
import { rebuilt } from "./rebuilt";

/** a closed mesh as an STL: corners and faces (each a run of corners, seen from outside) */
function stl(P: number[][], faces: number[][]): Uint8Array {
  const tris = faces.flatMap((f) => f.slice(2).map((_, i) => [f[0], f[i + 1], f[i + 2]])), dv = new DataView(new ArrayBuffer(84 + 50 * tris.length));
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((p, k) => P[p].forEach((x, q) => dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * q, x, true))));
  return new Uint8Array(dv.buffer);
}

{
  // four corners A, B, C, D of a tetrahedron, its side A-B-C a fan from A to a run of points from B to C that bows 0.07 mm
  // out of line in the plane of B, C and D: nearly flat, 48 mm along one straight edge
  const A = [40, 0, 60], B = [40, 48, 60], C = [38.95, 17.5, 64], D = [0, 30, 40], ts = [0, 0.15, 0.51, 0.87, 1];
  const mid = B.map((b, k) => (b + C[k]) / 2), away = mid.map((m, k) => m - D[k]), l = Math.hypot(...away);
  const run = ts.map((t) => B.map((b, k) => b + t * (C[k] - b) + (0.28 * t * (1 - t) * away[k]) / l)), P = [A, D, ...run];
  const mesh = stl(P, [[0, 2, 3], [0, 3, 4], [0, 4, 5], [0, 5, 6], [1, 6, 5, 4, 3, 2], [0, 1, 2], [0, 6, 1]]);
  // (a tetrahedron from D over each triangle of the fan)
  const det = (a: number[], b: number[], c: number[]) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const from = (p: number[]) => p.map((x, k) => x - D[k]), want = [0, 1, 2, 3].reduce((s, k) => s + Math.abs(det(from(A), from(run[k]), from(run[k + 1]))) / 6, 0);
  const r: any = await withWasmlib(() => convert(mesh, "fan.stl", { units: "mm" }));
  check("a bent side cut into a fan: comes back a solid, with no ball made up for it", r.kind === "solid" && !/SPHERICAL_SURFACE/.test(new TextDecoder().decode(r.step)), `${r.kind} ${r.report?.faces} faces`);
  if (r.kind === "solid") {
    const t = await build([{ id: "b", name: "b", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), ...(r.stepTol ? { tol: r.stepTol } : {}) }]);
    const s: any = t.eng.state.get("b")!.shape, tris = meshVolume(s.displayMesh({ tolerance: 0.005, angularTolerance: 0.2 }));
    check("…the kernel and its triangles weigh it the same, and as worked out by hand", near(s.volume(), want, 1e-4) && near(tris, want, 1e-4), `${s.volume().toFixed(2)} and ${tris.toFixed(2)} for ${want.toFixed(2)}`);
  }
}

{
  // A square hole that opens into a round one: the corners of the square and the points of the circle all lie on one cone, so
  // the bevel between them was made one — with a round rim, which the square's straight sides are nearly a millimetre inside.
  // Every face was there and the part stayed open (the corpus's DC-145). The bevel is what the mesh has: flat and slanting
  // triangles.
  const N = 16, R = 4, r = 3, H = 10, L = 8, B = 10, ring = Array.from({ length: N }, (_, i) => { const a = (2 * Math.PI * (i + 0.5)) / N; return [R * Math.cos(a), R * Math.sin(a), H]; });
  const sq = (z: number) => [0, 1, 2, 3].map((k) => { const a = Math.PI / 4 + (k * Math.PI) / 2; return [r * Math.cos(a), r * Math.sin(a), z]; }), out = (z: number) => [[B, B, z], [-B, B, z], [-B, -B, z], [B, -B, z]];
  const P = [...ring, ...sq(L), ...sq(0), ...out(H), ...out(0)], C = (k: number) => N + (k % 4), D = (k: number) => N + 4 + (k % 4), T = (k: number) => N + 8 + (k % 4), U = (k: number) => N + 12 + (k % 4), at = (i: number) => ((i % N) + N) % N;
  const faces: number[][] = [];
  for (let k = 0; k < 4; k++) {
    // (corner k of the square is at 45° + 90°k, between the ring's points 4k + 1 and 4k + 2)
    const mid = 4 * k + 1;
    for (let i = mid - 1; i < mid + 2; i++) faces.push([at(i), at(i + 1), C(k)]);                       // the bevel round a corner
    faces.push([at(mid + 2), C(k + 1), C(k)], [at(mid + 2), at(mid + 3), C(k + 1)]);                     // …and along a side
    faces.push([C(k), C(k + 1), D(k + 1), D(k)]);                                                       // the square hole's side
    for (let i = mid - 1; i < mid + 3; i++) faces.push([T(k), at(i + 1), at(i)]);                        // the top, round the hole
    faces.push([T(k), T(k + 1), at(mid + 3)]);
    faces.push([U(k), T(k + 1), T(k)], [U(k), U(k + 1), T(k + 1)]);                                      // the block's side
    faces.push([U(k + 1), U(k), D(k)], [U(k + 1), D(k), D(k + 1)]);                                      // the underside
  }
  const mesh = stl(P, faces), tris = faces.flatMap((f) => f.slice(2).map((_, i) => [f[0], f[i + 1], f[i + 2]])), det = (a: number[], b: number[], c: number[]) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  const want = tris.reduce((s, t) => s + det(P[t[0]], P[t[1]], P[t[2]]) / 6, 0), edges = new Map<string, number>();
  for (const t of tris) for (let i = 0; i < 3; i++) { const a = t[i], b = t[(i + 1) % 3]; edges.set(a < b ? `${a},${b}` : `${b},${a}`, (edges.get(a < b ? `${a},${b}` : `${b},${a}`) ?? 0) + (a < b ? 1 : -1)); }
  check("(the square hole's mesh is closed)", [...edges.values()].every((n) => n === 0) && want > 0, `${want}`);
  const res: any = await withWasmlib(() => convert(mesh, "square.stl", { units: "mm" }));
  const data = res.step ? Buffer.from(res.step).toString("base64") : "", t = res.kind === "solid" && !res.tree ? await build([{ id: "b", name: "b", type: "import", format: "step", fileName: "x", data, ...(res.stepTol ? { tol: res.stepTol } : {}) }]) : null;
  const v = t ? (t.eng.state.get("b")!.shape as any).volume() : NaN;
  check("a square hole opening into a round one: a solid, as heavy as its mesh", res.kind === "solid" && (!!res.tree || near(v, want, 5e-3)), `${res.kind} ${res.report?.faces} faces, ${v.toFixed?.(1)} for ${want.toFixed(1)}`);
}

{
  // a calibration cube: letters sunk half a millimetre into its sides. Their walls face every way round the outline, some of
  // them away from the middle of the letter, and only an X was taken for a pocket: the cube came in as a solid of 48 faces
  const F: Record<string, number[][]> = {
    X: [[-3.6, -5], [-0.9, 0], [-3.6, 5], [-2, 5], [0, 1.4], [2, 5], [3.6, 5], [0.9, 0], [3.6, -5], [2, -5], [0, -1.4], [-2, -5]],
    Y: [[-0.7, -5], [-0.7, -0.5], [-3.6, 5], [-2, 5], [0, 1.2], [2, 5], [3.6, 5], [0.7, -0.5], [0.7, -5]],
    Z: [[-3.4, -5], [-3.4, -4], [1.7, 3.7], [-3.2, 3.7], [-3.2, 5], [3.4, 5], [3.4, 4], [-1.7, -3.7], [3.4, -3.7], [3.4, -5]],
  };
  const sides = [[[0, 0, 20], [0, 0, 1], [1, 0, 0], "Z"], [[0, 0, 0], [0, 0, -1], [1, 0, 0], "Z"], [[10, 0, 10], [1, 0, 0], [0, 1, 0], "X"], [[-10, 0, 10], [-1, 0, 0], [0, -1, 0], "X"], [[0, 10, 10], [0, 1, 0], [-1, 0, 0], "Y"], [[0, -10, 10], [0, -1, 0], [1, 0, 0], "Y"]] as const;
  // (cut from the side inwards: the sketch's plane faces in)
  const cuts = sides.flatMap(([origin, n, xDir, letter], i) => [polySketch(`s${i}`, F[letter], { origin, normal: n.map((v) => -v), xDir }), { id: `e${i}`, name: `e${i}`, type: "extrude", profile: { sketch: `s${i}`, seeds: [[0, 0.5 - (letter === "Y" ? 2 : 0.5)]] }, mode: "one", distance: "0.5", distance2: "0", taper: "0", op: "cut", targets: ["b"] }]);
  const t = await build([box("b", 20, 20, 20), ...cuts]), area = (P: number[][]) => Math.abs(P.reduce((s, [x, y], i) => { const [u, v] = P[(i + 1) % P.length]; return s + (x * v - u * y) / 2; }, 0));
  const want = 8000 - area(F.X) - area(F.Y) - area(F.Z);
  check("(a cube with a letter in each side builds)", !t.problems.length && near(t.volume("b"), want, 1e-6), `${t.problems} ${t.volume("b")} for ${want}`);
  const r: any = await withWasmlib(() => convert(new Uint8Array(toSTL(t.eng.exportMesh(["b"], "normal"))), "cube.stl", { units: "mm" })), pockets = (r.steps ?? []).filter((s: any) => s.type === "extrude");
  check("a calibration cube comes back as a box and six letters", r.kind === "solid" && r.tree?.length === 2 && pockets.length === 6 && r.report.steps.pockets === 6, `${r.kind} ${r.report?.faces} faces, tree ${r.tree?.map((s: any) => s.type)}, ${pockets.length} pockets`);
  if (r.tree) { const again = await build([...r.tree, ...r.steps]); check("…the same weight", !again.problems.length && near([...again.eng.state.values()].reduce((s, b: any) => s + b.shape.volume(), 0), want, 2e-4), `${again.problems}`); }
}
{
  // a rounded box cut finely: the first strips of a round lie flat enough to go with the face beside it, or on their own, and with
  // them there no round came off. Cut to 0.002 mm it was a solid of 7,581 faces, in ten times as long
  const E = [-1, 1].flatMap((x) => [[20 * x, 15, 10], [20 * x, -15, 10], [20 * x, 0, 0], [20 * x, 0, 20], [0, 15 * x, 0], [0, 15 * x, 20]]);
  const t = await build([box("b", 40, 30, 20), { id: "f", name: "f", type: "fillet", edges: E.map((p) => ({ body: "b", p })), radius: "3" }]), v = t.volume("b"), s: any = t.shape("b");
  for (const tolerance of [0.005, 0.002]) {
    const m = s.mesh({ tolerance, angularTolerance: 0.2 }), n = m.triangles.length / 3, dv = new DataView(new ArrayBuffer(84 + 50 * n));
    dv.setUint32(80, n, true);
    for (let i = 0; i < 3 * n; i++) for (let q = 0; q < 3; q++) dv.setFloat32(84 + 50 * Math.floor(i / 3) + 12 + 12 * (i % 3) + 4 * q, m.vertices[3 * m.triangles[i] + q], true);
    const r: any = await withWasmlib(() => convert(new Uint8Array(dv.buffer), "box.stl", { units: "mm" }));
    check(`a rounded box cut to ${tolerance} mm, ${n} triangles: a sketch and one round`, r.kind === "solid" && r.tree?.length === 2 && r.steps?.length === 1 && r.steps[0].type === "fillet" && r.steps[0].edges.length === 12, `${r.kind} ${r.report?.faces} faces, tree ${r.tree?.map((x: any) => x.type)}, steps ${r.steps?.map((x: any) => x.type)}`);
    if (r.tree) { const again = await build([...r.tree, ...r.steps]); check("…the same weight", !again.problems.length && near([...again.eng.state.values()].reduce((q, b: any) => q + b.shape.volume(), 0), v, 1e-4), `${again.problems}`); }
  }
}
{
  // sizes: as round as the measurement allows, and no rounder. A 1 inch round came in as 25.5 mm and a 1½ inch hole as 38, a tenth of a millimetre off all round
  const right: [number, number][] = [[25.4, 25.4], [38.1, 38.1], [3.175, 3.175], [22.1, 22.1], [0.806, 0.8], [8.004, 8], [12.4994, 12.5], [30.02, 30], [6.351, 6.35]];
  const wrong = right.filter(([x, want]) => Math.abs(niceSize(x, 0.002) - want) > 1e-9);
  check("measured sizes come out round, but not rounder than they were measured", !wrong.length, wrong.map(([x, want]) => `${x} → ${niceSize(x, 0.002)} for ${want}`).join("; "));
}
{
  // a tab whose sides meet at 30°, its end rounded: the edge that round stands for lies four times its size away from it, and the point on it came out at its
  // very end, where the edge beside it is as near. (A robot arm had the wrong edges rounded, and then every such round left in the solid)
  const a = Math.PI / 6, tab = [[-40, 0], [0, 0], [-40 * Math.cos(a), 40 * Math.sin(a)]], t = await build([polySketch("k", tab, { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }), { id: "b", name: "b", type: "extrude", profile: { sketch: "k", seeds: "all" }, distance: "2.4", distance2: "0", taper: "0", op: "new", targets: [] }, { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [0, 0, 1.2] }], faces: [], bodies: [], pickMode: "edges", radius: "1.2" }]);
  const p = await prepareJoined(new Uint8Array(toSTL(t.eng.exportMesh(["b"], "normal"))), "tab.stl"), found = recognise(p.topo, p.regions, p.tol).blends, at = found[0]?.edgePoint;
  check("a round at a sharp corner is put on the edge it came off, halfway along", !t.problems.length && found.length === 1 && near(found[0].size, 1.2, 1e-3) && Math.hypot(at[0], at[1]) < 5e-3 && Math.abs(at[2] - 1.2) < 1e-3, `${t.problems} ${found.map((x) => `${x.kind} ${x.size} at ${x.edgePoint}`)}`);
}
{
  // pockets with rounded corners on a plate that sits askew, its corners to three decimals: an outline's arcs are read off the mesh, a thousandth of a millimetre short of
  // the corners they run between, so it wasn't closed, there was nothing to cut, and the pocket stayed in the solid
  const w = 0.13, tilt = 0.09, turn = ([x, y, z]: number[]) => { const u = x * Math.cos(w) - y * Math.sin(w), v = x * Math.sin(w) + y * Math.cos(w); return [u * Math.cos(tilt) + z * Math.sin(tilt) + 31.7, v + 12.3, z * Math.cos(tilt) - u * Math.sin(tilt) + 5.1]; };
  const outline = (hw: number, hd: number, r: number): any => { const c = [[hw - r, hd - r], [r - hw, hd - r], [r - hw, r - hd], [hw - r, r - hd]], pts = c.flatMap(([x, y], i) => { const g = (i * Math.PI) / 2; return [[x + r * Math.cos(g), y + r * Math.sin(g)], [x + r * Math.cos(g + Math.PI / 2), y + r * Math.sin(g + Math.PI / 2)]]; });
    return { id: "k", name: "k", type: "sketch", plane: { origin: [0, 0, 8], normal: [0, 0, 1], xDir: [1, 0, 0] }, points: [...c.map(([x, y], i) => ({ id: `c${i}`, x, y })), ...pts.map(([x, y], i) => ({ id: `p${i}`, x, y }))], entities: c.flatMap((_, i) => [{ id: `a${i}`, kind: "arc", c: `c${i}`, s: `p${2 * i}`, e: `p${2 * i + 1}`, r }, { id: `l${i}`, kind: "line", p1: `p${2 * i + 1}`, p2: `p${(2 * i + 2) % 8}` }]), constraints: [] }; };
  const t = await build([box("b", 50, 34, 8), outline(14, 9, 2.3), { id: "e", name: "e", type: "extrude", profile: { sketch: "k", seeds: "all" }, distance: "-3", distance2: "0", taper: "0", op: "cut", targets: ["b"] }]), v = t.volume("b"), want = 50 * 34 * 8 - 3 * (28 * 18 - (4 - Math.PI) * 2.3 ** 2), m: any = t.shape("b")!.mesh({ tolerance: 0.02, angularTolerance: 0.3 }), n = m.triangles.length / 3, dv = new DataView(new ArrayBuffer(84 + 50 * n));
  dv.setUint32(80, n, true); for (let i = 0; i < 3 * n; i++) { const q = turn([0, 1, 2].map((k) => m.vertices[3 * m.triangles[i] + k])); for (let k = 0; k < 3; k++) dv.setFloat32(84 + 50 * Math.floor(i / 3) + 12 + 12 * (i % 3) + 4 * k, +q[k].toFixed(3), true); }
  const r: any = await withWasmlib(() => convert(new Uint8Array(dv.buffer), "plate.stl", { units: "mm" })), arcs = [...(r.tree ?? []), ...(r.steps ?? [])].filter((s: any) => s.type === "sketch").flatMap((s: any) => { const P = new Map<string, any>(s.points.map((q: any) => [q.id, q])), len = (a: any, b: any) => Math.hypot(a.x - b.x, a.y - b.y); return s.entities.filter((e: any) => e.kind === "arc").map((e: any) => Math.max(Math.abs(len(P.get(e.c), P.get(e.s)) - e.r), Math.abs(len(P.get(e.c), P.get(e.e)) - e.r))); });
  const again = r.kind === "solid" ? await rebuilt(r) : null, got = again ? again.r.bodies.reduce((s: number, b: any) => s + again.volume(b.id), 0) : NaN;
  check("a pocket with rounded corners on a plate that sits askew is a step, or part of a sketch, and its arcs meet its sides", near(v, want, 1e-6) && r.report.steps.pockets + (r.tree ? 1 : 0) >= 1 && arcs.length >= 4 && Math.max(...arcs) < 1e-6 && !again!.problems.length && near(got, want, 1e-3), `${r.kind} ${r.report?.faces} faces, tree ${r.tree?.length}, steps ${(r.steps ?? []).map((s: any) => s.name)}, arcs off ${Math.max(...arcs).toExponential(1)}, ${got} for ${want} ${again?.problems}`);
}
