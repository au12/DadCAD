// dev aid: mesh import on STLs cut by SMLib's own mesher (DadCAD's exports since v0.16.0) — the turned cap and the
// rounded box the ROADMAP names. Usage: node bench/smlibcut.mjs
import { build, check } from "../tests/lib";
import { toSTL } from "../src/io/export";
import { meshToSolid } from "../src/mesh2solid/pipeline";

const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
const pts = [[0, 0], [8.5, 0], [8.5, 2], [4.5, 2], [4.5, 8], [0, 12.5], [0, 8]];
const sk = { id: "s", name: "s", type: "sketch", plane: XZ, points: pts.map(([x, y], i) => ({ id: "p" + i, x, y })),
  entities: [["p0", "p1"], ["p1", "p2"], ["p2", "p3"], ["p3", "p4"], ["p5", "p0"]].map(([a, b], i) => ({ id: "l" + i, kind: "line", p1: a, p2: b }))
    .concat([{ id: "a0", kind: "arc", c: "p6", s: "p4", e: "p5", r: 4.5 } as any]), constraints: [] };
for (const q of ["normal", "fine"] as const) {
  const t = await build([sk, { id: "rv", name: "rv", type: "revolve", profile: { sketch: "s", seeds: [[2, 1]] }, axis: "Y", angle: "360", op: "new", targets: [] }]);
  const stl = new Uint8Array(toSTL(t.eng.exportMesh(["rv"], q)));
  const t0 = Date.now();
  const r: any = await meshToSolid(stl, "cap.stl", { units: "mm" });
  check(`SMLib-cut turned cap (${q}, ${stl.length / 50 | 0} triangles): a revolve`, r.kind === "solid" && r.report.tree?.kind === "revolve", `${r.kind} ${r.report.faces} faces ${JSON.stringify(r.report.kinds)} tree ${JSON.stringify(r.report.tree)} ${Date.now() - t0} ms`);
}
{
  const { K } = await import("../tests/lib");
  const t = await build([{ id: "b", name: "b", type: "primitive", shape: "box", params: { width: "60", depth: "40", height: "20" }, plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] },
    { id: "pr", name: "Round", type: "printRound", bodies: ["b"], vertical: "2", top: "2", bottom: "2", bed: "0" }]);
  for (const tol of [0.01, 0.002]) {
    const m: any = (t.shape("b") as any).mesh({ tolerance: tol, angularTolerance: 0.02 });
    const n = m.triangles.length / 3, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
    dv.setUint32(80, n, true);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, m.vertices[3 * m.triangles[3 * i + k] + a], true);
    const t0 = Date.now();
    const r: any = await meshToSolid(new Uint8Array(buf), "box.stl", { units: "mm" });
    check(`SMLib-cut rounded box (${tol} mm, ${n} triangles): a solid`, r.kind === "solid", `${r.kind} ${r.reason ?? ""} ${r.report.faces} faces recognised ${r.report.recognised.toFixed(3)} steps ${JSON.stringify(r.report.steps)} tree ${JSON.stringify(r.report.tree)} ${Date.now() - t0} ms`);
  }
  void K;
}
