// Mesh import, v0.27: what fifty more real downloads turned up, each kept fixed on a part made here.
// A small bevel beside round faces stays a bevel (it was read as a round of the same size); a round on a rim (a
// torus) is a face with triangles of its own, so the solid closes and its steps come back; a part saved a twentieth
// of a degree off square is trued before anything is fitted, and still comes back as sketches; a big tapped hole in a
// small part keeps its thread.
import { build, box, cylinder, check, near, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { prepare } from "../src/mesh2solid/convert";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));
const stlOf = (part: any, turn?: number[]) => {
  const tris = part.eng.exportMesh(["b"], "fine").map((m: any) => ({ ...m, vertices: Float32Array.from(m.vertices) }));
  if (turn) for (const m of tris) { const P = m.vertices; for (let i = 0; i < P.length; i += 3) { const [x, y, z] = [P[i], P[i + 1], P[i + 2]]; for (let r = 0; r < 3; r++) P[i + r] = turn[3 * r] * x + turn[3 * r + 1] * y + turn[3 * r + 2] * z; } }
  return new Uint8Array(toSTL(tris));
};
const count = (r: any) => r.report?.steps ?? {};

// ---- a 0.4 bevel on a block with a hole through it (the hole gives the mesh round faces to judge by)
{
  const part = await build([box("b", 30, 20, 10), cylinder("h", 6, 10, { op: "cut", targets: ["b"] }),
    { id: "c", name: "c", type: "chamfer", edges: [{ body: "b", p: [15, 10, 5] }, { body: "b", p: [-15, -10, 5] }], distance: "0.4" }]);
  check("bevel: the block builds", !part.problems.length, part.problems.join("; "));
  const r: any = await meshToSolid(stlOf(part), "bevel.stl", { units: "mm" });
  const s = count(r);
  check("bevel: a 0.4 bevel comes back a bevel, not a round", r.kind === "solid" && (s.chamfers ?? 0) === 2 && !(s.fillets ?? 0), `${r.kind} ${JSON.stringify(s)}`);
  // …and a real 0.4 round is still a round
  const round = await build([box("b", 30, 20, 10), cylinder("h", 6, 10, { op: "cut", targets: ["b"] }),
    { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [15, 10, 5] }, { body: "b", p: [-15, -10, 5] }], faces: [], bodies: [], radius: "0.4" }]);
  const r2: any = await meshToSolid(stlOf(round), "round.stl", { units: "mm" });
  const s2 = count(r2);
  check("bevel: …and a 0.4 round is still a round", r2.kind === "solid" && (s2.fillets ?? 0) === 2 && !(s2.chamfers ?? 0), `${r2.kind} ${JSON.stringify(s2)}`);
}

// ---- a boss with its top rim rounded: the round is part of a torus
{
  const part = await build([box("b", 30, 30, 4), cylinder("p", 12, 10, { op: "join", targets: ["b"], at: [0, 0, 4] }),
    { id: "f", name: "f", type: "fillet", edges: [{ body: "b", p: [6, 0, 14] }], faces: [], bodies: [], radius: "2" }]);
  check("rim: the boss builds", !part.problems.length, part.problems.join("; "));
  const stl = stlOf(part), vol = prepare(stl, "rim.stl").meshVolume;
  const r: any = await meshToSolid(stl, "rim.stl", { units: "mm", features: false });
  check("rim: a rounded rim comes back a closed solid, its round a face on the mesh", r.kind === "solid" && near(r.report.volume ?? vol, vol, 4e-3) && !(r.report.warnings ?? []).some((w: string) => /off the mesh/.test(w)), `${r.kind} ${r.report?.faces} faces ${JSON.stringify(r.report?.warnings)}`);
}

// ---- a stepped block saved 0.05° off square
{
  const part = await build([box("b", 40, 30, 6), box("s", 20, 30, 6, { op: "join", targets: ["b"], at: [-10, 0, 6] }), cylinder("h", 5, 12, { op: "cut", targets: ["b"], at: [-10, 0, 0] })]);
  check("hair off square: the block builds", !part.problems.length, part.problems.join("; "));
  const a = 0.05 * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  // (about x, then about z: off square every way)
  const Rx = [1, 0, 0, 0, c, -s, 0, s, c], Rz = [c, -s, 0, s, c, 0, 0, 0, 1];
  const R = [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => Rz[3 * i] * Rx[j] + Rz[3 * i + 1] * Rx[3 + j] + Rz[3 * i + 2] * Rx[6 + j]));
  const stl = stlOf(part, R);
  const p = prepare(stl, "hair.stl");
  check("hair off square: found and trued before fitting (about 0.07°)", !!p.trued && p.trued > 0.03 && p.trued < 0.12, String(p.trued));
  const planes = p.regions.filter((g: any) => g.model?.type === "plane");
  const flat = planes.length >= 6 && planes.every((g: any) => { const n = (g.model.normal ?? g.model.n) as number[]; return Math.max(Math.abs(n[0]), Math.abs(n[1]), Math.abs(n[2])) > 1 - 1e-7; });
  check("hair off square: …its flat faces now square to the axes", flat);
  const r: any = await meshToSolid(stl, "hair.stl", { units: "mm" });
  check("hair off square: …and it comes back as sketches", r.kind === "solid" && !!r.report.tree, `${r.kind} tree ${JSON.stringify(r.report?.tree ?? null)} ${JSON.stringify(r.report?.warnings)}`);
  // a part meant to lean (31°) is left alone: Stand it square is offered, not done
  const b = 31 * Math.PI / 180, R31 = [1, 0, 0, 0, Math.cos(b), -Math.sin(b), 0, Math.sin(b), Math.cos(b)];
  const q = prepare(stlOf(part, R31), "lean.stl");
  check("hair off square: a part leaning 31° is left as saved", !q.trued, String(q.trued));
}

// ---- a thin ring nut: an M42x3 tapped hole is most of the part (the real case is the corpus's jam nut, DC-135, whose
// crest as its facets give it is 0.03 mm off the thread's size: more than the whole part's 0.4%)
{
  const T = { standard: "ISO", label: "M42x3 fine", major: "42", pitch: "3", clearance: "0.15", leftHand: false };
  const part = await build([box("b", 56, 56, 6),
    { id: "t", name: "t", type: "hole", plane: { origin: [0, 0, 6], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "39", depth: "6", through: true, flat: false,
      cbDiameter: "50", cbDepth: "2", csDiameter: "50", csAngle: "90", tapped: true, thread: T, targets: ["b"] }]);
  check("ring nut: builds", !part.problems.length, part.problems.join("; "));
  const stl = stlOf(part), vol = prepare(stl, "nut.stl").meshVolume;
  const r: any = await meshToSolid(stl, "nut.stl", { units: "mm" });
  const tap = (r.steps ?? []).find((x: any) => (x.type === "hole" && x.tapped) || x.type === "thread");
  check("ring nut: its thread comes back as a step", r.kind === "solid" && !!tap, `${r.kind} ${JSON.stringify(count(r))} ${(r.steps ?? []).map((x: any) => x.name).join(", ")} ${JSON.stringify(r.report?.warnings)}`);
  check("ring nut: …an M42x3", /M42x3/.test(tap?.name ?? tap?.thread?.label ?? ""), tap?.name);
  void vol;
}
