// @wasmlib
// A part out as an STL and back in as a solid, held to the part itself: as many faces, and as much plastic to a few hundred-thousandths. Holes across
// rods and cones, hollows that end in a point, rounded ends (each came back in dozens of bits, filled in, or a little off until v0.28), and how much a
// coarse mesh's part holds, with what its flat triangles cut off its round faces made up for.
import { box, build, check, STD_PLANES } from "./lib";
import { meshToSolid } from "../src/mesh2solid/pipeline";
import { prepareJoined } from "../src/mesh2solid/convert";
await build([]);

const prim = (id: string, shape: string, params: Record<string, number>, at: number[], op = "cut", o: any = {}) => ({ id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), plane: STD_PLANES.XY, offset: at.map(String), rotate: "0", centered: false, op, targets: op === "new" ? [] : ["b"], ...o }) as any;
const across = { plane: { origin: [0, -40, 0], normal: [0, 1, 0], xDir: [1, 0, 0] } }, round = (id: string, ps: number[][], r: number) => ({ id, name: id, type: "fillet", edges: ps.map((p) => ({ body: "b", p })), faces: [], bodies: [], pickMode: "edges", radius: String(r) }) as any;
const stl = (s: any, tolerance: number, angularTolerance = 0.35): Uint8Array => {
  const m = s.mesh({ tolerance, angularTolerance }), n = m.triangles.length / 3, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf); dv.setUint32(80, n, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, m.vertices[3 * m.triangles[3 * i + k] + a], true); return new Uint8Array(buf);
};

const rod = prim("b", "cylinder", { diameter: 20, height: 40 }, [0, 0, 0], "new"), block = box("b", 40, 30, 20);
const parts: [string, any[]][] = [
  ["a rod with a hole across it", [rod, prim("h", "cylinder", { diameter: 8, height: 80 }, [0, -20, 0], "cut", across)]],
  ["a cone with a hole across it", [prim("b", "cone", { diameter: 30, top: 10, height: 40 }, [0, 0, 0], "new"), prim("h", "cylinder", { diameter: 6, height: 80 }, [0, -12, 0], "cut", across)]],
  ["a block with a hollow like a cone", [block, prim("h", "cone", { diameter: 12, top: 0, height: 10 }, [0, 0, 5])]],
  ["a hollow of two cones tip to tip", [block, prim("h", "cone", { diameter: 12, top: 0, height: 8 }, [0, 0, 2]), prim("k", "cone", { diameter: 0, top: 12, height: 8 }, [0, 0, 10])]],
  ["a ball hollow", [block, prim("h", "sphere", { diameter: 12 }, [0, 0, 4])]],
  ["a ball pocket", [block, prim("h", "sphere", { diameter: 12 }, [0, 0, 10])]],
  ["a ball on a rod", [rod, prim("h", "sphere", { diameter: 26 }, [0, 0, 44], "join")]],
  ["a boss as wide as the block it stands on, its rim touching two edges", [block, prim("h", "cylinder", { diameter: 30, height: 12 }, [0, 0, 20], "join")]],
  ["a rod's end, rounded", [rod, round("f", [[10, 0, 40]], 3)]],
  ["a block with three rounded edges", [block, round("f", [[0, 15, 20], [0, 15, 0], [0, -15, 20]], 1.5)]],
];
for (const [name, feats] of parts) {
  const t = await build(feats), V = t.volume("b"), faces = t.shape("b")!.faces.length;
  for (const tol of [0.1, 0.02]) {
    const bytes = stl(t.shape("b"), tol), p = await prepareJoined(bytes, "x.stl"), r: any = await meshToSolid(bytes, "x.stl", { units: "mm", features: false });
    const back = r.kind === "solid" ? await build([{ id: "b", name: "b", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), tol: r.stepTol } as any]) : null, v = back?.volume("b") ?? NaN;
    check(`${name}, cut to ${tol} mm: ${faces} faces, the same part`, r.kind === "solid" && r.report.faces === faces && Math.abs(v - V) < 5e-5 * V && !(r.report.steps?.threads), `${r.kind} ${r.report?.faces} faces, ${v.toFixed(4)} for ${V.toFixed(4)}`);
    check(`…and how much it holds, from its triangles`, Math.abs(p.meshVolume - V) < 1e-4 * V, `${p.meshVolume.toFixed(4)} for ${V.toFixed(4)}`);
  }
}
// a text file with six figures a number (as many programs write them): its corners are up to 0.05 mm out of place on a part 100 mm from the middle
for (const [name, feats] of [["a plate 100 mm off the middle, two holes in it", [box("b", 60, 40, 8, { at: [120, 100, 0] }), prim("h", "cylinder", { diameter: 8, height: 20 }, [105, 95, -4]), prim("k", "cylinder", { diameter: 12.5, height: 20 }, [135, 108, -4])]], ["a rod with a hole across it", parts[0][1]]] as [string, any[]][]) {
  const t = await build(feats), s: any = t.shape("b"), V = t.volume("b"), m = s.mesh({ tolerance: 0.05, angularTolerance: 0.35 }), at = (i: number) => [0, 1, 2].map((a) => Number(Number(m.vertices[3 * m.triangles[i] + a]).toPrecision(6))).join(" ");
  let text = "solid x\n"; for (let i = 0; i < m.triangles.length; i += 3) text += `facet normal 0 0 0\nouter loop\nvertex ${at(i)}\nvertex ${at(i + 1)}\nvertex ${at(i + 2)}\nendloop\nendfacet\n`;
  const r: any = await meshToSolid(new TextEncoder().encode(`${text}endsolid x\n`), "x.stl", { units: "mm", features: false }), back = r.kind === "solid" ? await build([{ id: "b", name: "b", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), tol: r.stepTol } as any]) : null, v = back?.volume("b") ?? NaN;
  check(`${name}, from a file with six figures a number: ${s.faces.length} faces, the same part`, r.report?.faces === s.faces.length && Math.abs(v - V) < 2e-5 * V, `${r.kind} ${r.report?.faces} faces, ${v.toFixed(4)} for ${V.toFixed(4)}`);
}
// a tube with a wall two lines thick: its sizes were rounded one by one, and the wall came out 1.5% thinner
{
  const t = await build([prim("b", "cylinder", { diameter: 9.93, height: 30 }, [0, 0, 0], "new"), prim("h", "cylinder", { diameter: 9.11, height: 40 }, [0, 0, -5])]), V = t.volume("b"), r: any = await meshToSolid(stl(t.shape("b"), 0.02), "x.stl", { units: "mm" }), again = r.tree ? await build([...r.tree, ...(r.steps ?? [])]) : null, v = again ? again.r.bodies.reduce((a: number, b: any) => a + again.volume(b.id), 0) : NaN;
  check("a thin tube comes in as a sketch that builds the same tube", r.kind === "solid" && !!again && !again.problems.length && Math.abs(v - V) < 2e-3 * V, `${r.kind} ${!!r.tree}, ${v.toFixed(3)} for ${V.toFixed(3)}`);
}
// what came in is worked on like a part made here: the rim of its hole rounded and bevelled, held to what that takes away
{
  const t = await build([block, prim("h", "cylinder", { diameter: 10, height: 40 }, [0, 0, -10])]), r: any = await meshToSolid(stl(t.shape("b"), 0.05), "x.stl", { units: "mm", features: false }), into = { id: "b", name: "b", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), tol: r.stepTol } as any, V = t.volume("b");
  // Pappus: the corner's own area times the way its middle goes round
  const q = 1.5, takes = 2 * Math.PI * ((q * q * (5 + q / 2)) - (Math.PI * q * q / 4) * (5 + q - (4 * q) / (3 * Math.PI))), bevel = 2 * Math.PI * (q * q / 2) * (5 + q / 3);
  for (const [what, step, want] of [["rounded", round("f", [[5, 0, 20]], q), takes], ["bevelled", { id: "f", name: "f", type: "chamfer", edges: [{ body: "b", p: [5, 0, 20] }], faces: [], bodies: [], pickMode: "edges", distance: String(q) }, bevel]] as [string, any, number][]) {
    const u = await build([into, step]), off = V - u.volume("b"); check(`the rim of a hole that came in as a mesh, ${what} ${q} mm`, !u.problems.length && Math.abs(off - want) < 2e-3 * want, `${off.toFixed(4)} for ${want.toFixed(4)} ${u.problems}`);
  }
}
