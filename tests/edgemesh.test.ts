// Curved edges as drawn (and exported): held to the chord height like the faces, not to a fixed turn per piece.
// SMLib splits an edge by angle alone, so before v0.16.2 a big arc was the coarsest line in the mesh: 32 straight
// pieces round any circle, half a millimetre off a 200 mm disc's rim, and a selected curved edge lit up as a polygon.
import { build, check, cylinder, box, XY } from "./lib";
import { meshBody } from "../src/kernel/engine";

/** how far the drawn rim's pieces fall inside a circle of radius r round the z axis, and how many there are */
function rim(m: { edges: Float32Array }, r: number, z: number) {
  let worst = 0, pieces = 0;
  for (let k = 0; k + 5 < m.edges.length; k += 6) {
    const a = [m.edges[k], m.edges[k + 1], m.edges[k + 2]], b = [m.edges[k + 3], m.edges[k + 4], m.edges[k + 5]];
    if (Math.abs(a[2] - z) > 1e-4 || Math.abs(b[2] - z) > 1e-4 || Math.abs(Math.hypot(a[0], a[1]) - r) > 1e-3) continue;
    worst = Math.max(worst, r - Math.hypot((a[0] + b[0]) / 2, (a[1] + b[1]) / 2));
    pieces++;
  }
  return { worst, pieces };
}

{
  // a 200 mm disc: drawn (draft, chord height 0.133 mm) and exported (fine, 0.033 mm)
  const t = await build([cylinder("b", 200, 10)]);
  const st: any = (t.eng as any).state.get("b");
  const draft = meshBody("b", st, "draft"), fine = meshBody("b", st, "fine");
  const d = rim(draft, 100, 10), f = rim(fine, 100, 10);
  // (both kernels hold edges to the chord height: 0.1335 drawn, 0.0334 exported; before, 0.48 and 0.12)
  check("a 200 mm disc's rim, as drawn, is within the chord height of the circle", d.worst <= 0.14, JSON.stringify(d));
  check("…and as exported", f.worst <= 0.035, JSON.stringify(f));
  // the top face's outline follows the same points, so the face and the edge drawn round it don't part
  const top = draft.faceTypes.findIndex((_, i) => {
    const s = draft.faceGroups[2 * i], n = draft.faceGroups[2 * i + 1];
    for (let j = s * 3; j < (s + n) * 3; j++) if (Math.abs(draft.vertices[3 * draft.triangles[j] + 2] - 10) > 1e-4) return false;
    return true;
  });
  const onRim = new Set<number>();
  const s = draft.faceGroups[2 * top], n = draft.faceGroups[2 * top + 1];
  for (let j = s * 3; j < (s + n) * 3; j++) { const v = draft.triangles[j]; if (Math.abs(Math.hypot(draft.vertices[3 * v], draft.vertices[3 * v + 1]) - 100) < 1e-3) onRim.add(v); }
  check("the disc's top face is outlined by the edge's own points", top >= 0 && onRim.size >= d.pieces, `${onRim.size} rim points on the face, ${d.pieces} pieces of edge`);
}

{
  // a ball with a wedge cut out: the two arcs where the cut meets the ball (the edges in the bug report)
  const ball = { id: "b", name: "b", type: "primitive", shape: "sphere", params: { diameter: "100" }, plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [] };
  const t = await build([ball, box("k", 100, 100, 100, { at: [50, -50, 0], op: "cut", targets: ["b"] })]);
  const m = meshBody("b", (t.eng as any).state.get("b"), "draft");
  let worst = 0, pieces = 0;
  for (let k = 0; k + 5 < m.edges.length; k += 6) {
    const a = [m.edges[k], m.edges[k + 1], m.edges[k + 2] - 50], b = [m.edges[k + 3], m.edges[k + 4], m.edges[k + 5] - 50];
    if (Math.abs(Math.hypot(...a) - 50) > 1e-3 || Math.abs(Math.hypot(...b) - 50) > 1e-3 || Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 25) continue;
    worst = Math.max(worst, 50 - Math.hypot((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2));
    pieces++;
  }
  check("a ball's cut rim is within the chord height (was 16 pieces to each half circle, 0.27 mm off)", pieces > 0 && worst <= 0.115, `${pieces} pieces, ${worst.toFixed(3)} mm off`);
}

if ((globalThis as any).process?.env?.DADCAD_KERNEL !== "occt") {
  // small holes in a big plate keep the coarse turn their size allows: no cost where nothing showed (WASMLib's
  // numbers before this change)
  const holes = Array.from({ length: 24 }, (_, i) => cylinder("h" + i, 3 + (i % 4), 10, { at: [-55 + (i % 6) * 22, -30 + Math.floor(i / 6) * 20, 0], op: "cut", targets: ["b"] }));
  const t = await build([box("b", 140, 80, 5), ...holes]);
  const m = meshBody("b", (t.eng as any).state.get("b"), "draft");
  check("a plate's small holes aren't drawn any finer than before", m.edges.length / 6 <= 1600 && m.triangles.length / 3 <= 3300, `${m.edges.length / 6} edge pieces, ${m.triangles.length / 3} triangles`);
}
