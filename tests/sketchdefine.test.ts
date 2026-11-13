// Recovered sketches worth having (v0.22): a sketch defined from how it's drawn — straight up and across, smooth
// joins, equal sizes, symmetry — with round-number dimensions that fix the rest; the origin at its centre of symmetry;
// the solver confirming it's fully fixed and still the same shape. Mesh import gives every recovered sketch this, and
// a dimension of an imported sketch changes the part.
import { readFileSync } from "node:fs";
import { build, check, near, withWasmlib } from "./lib";
import { defineSketch, roundLen } from "../src/core/define";
import { analyzeFreedom, solveSketch } from "../src/core/solver";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";
import { read3MF } from "../src/io/export";
import type { SketchFeature } from "../src/core/types";

const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));

// a 40 × 20 slot-ended plate drawn off-centre, a hair off round numbers (as a mesh gives it), with a Ø6 hole in the middle
{
  const ox = 13.00004, oy = 7.99997, r = 10.00002;
  const sk: SketchFeature = {
    id: "s", name: "S", type: "sketch", plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, constraints: [],
    points: [
      { id: "a", x: ox + 10, y: oy - 10 }, { id: "b", x: ox + 30.00003, y: oy - 10 }, { id: "c", x: ox + 30.00003, y: oy + 10 }, { id: "d", x: ox + 10, y: oy + 10 },
      { id: "c1", x: ox + 10, y: oy }, { id: "c2", x: ox + 30.00003, y: oy }, { id: "h", x: ox + 20, y: oy },
    ],
    entities: [
      { id: "l1", kind: "line", p1: "a", p2: "b" }, { id: "a1", kind: "arc", c: "c2", s: "b", e: "c", r },
      { id: "l2", kind: "line", p1: "c", p2: "d" }, { id: "a2", kind: "arc", c: "c1", s: "d", e: "a", r },
      { id: "ho", kind: "circle", c: "h", r: 3.00001 },
    ],
  };
  const d = defineSketch(sk, { units: "mm", tol: 0.005 });
  check("define: a drawn slot plate comes out fully defined", !!d && d.dof === 0, JSON.stringify(d && { dof: d.dof, c: d.sk.constraints.map((c) => c.type) }));
  if (d) {
    const types = d.sk.constraints.map((c) => c.type);
    check("define: …lines straight across, arcs joining them smoothly (what symmetry already says isn't repeated)", types.includes("horizontal") && types.filter((t) => t === "tangent").length === 4 && types.includes("symmetric"), types.join(" "));
    const dims = d.sk.constraints.filter((c) => c.expr != null).map((c) => `${c.type}=${c.expr}`);
    check("define: …its sizes as round numbers (Ø6, R10, 20 long)", dims.includes("diameter=6") && dims.includes("radius=10") && dims.includes("distance=20"), dims.join(" "));
    check("define: …the origin moved to its centre of symmetry (the hole)", near(d.shift[0], 33.00005, 1e-3) && near(d.shift[1], 7.99997, 1e-3), JSON.stringify(d.shift));
    const f = analyzeFreedom(d.sk, { units: "mm" });
    check("define: …and the solver agrees nothing's left to move, nothing repeats", f?.dof === 0 && !f?.redundant.length, JSON.stringify(f && { dof: f.dof, redundant: f.redundant }));
  }
}
check("round numbers: within the slack, the roundest; else as measured", roundLen(39.9987, 0.003, "mm") === 40 && roundLen(12.34567, 0.002, "mm") === 12.34567 && near(roundLen(25.4002, 0.003, "in"), 25.4, 1e-9));

// mesh import: every recovered sketch defined, and a dimension drives the part
for (const [f, name] of [["usb-c-connector.stl", "USB-C insert"], ["desk-clamp.3mf", "desk clamp"]] as const) {
  let bytes = new Uint8Array(readFileSync(new URL(`./fixtures/mesh/${f}`, import.meta.url)));
  if (f.endsWith(".3mf")) bytes = read3MF(bytes)[0].stl;
  const r: any = await meshToSolid(bytes, "x.stl", { units: "mm" });
  const t = r.report.tree;
  check(`imported ${name}: every sketch fully defined`, t?.sketches > 0 && t.defined === t.sketches, JSON.stringify(t));
  const base = r.tree.find((x: any) => x.type === "sketch");
  const dim = base?.constraints.find((c: any) => c.type === "distance");
  const fix = (feats: any[]) => feats.map((x: any) => JSON.parse(JSON.stringify(x).replaceAll("__mesh_import__", "imp")));
  if (dim) {
    const a = await withWasmlib(() => build(fix(r.tree)));
    const tree2 = JSON.parse(JSON.stringify(r.tree));
    const d2 = tree2.find((x: any) => x.id === base.id).constraints.find((c: any) => c.id === dim.id);
    d2.expr = String(+dim.expr + 2); d2.value = +d2.expr;
    // (as the sketcher does when a dimension is typed)
    solveSketch(tree2.find((x: any) => x.id === base.id), { units: "mm" });
    const b = await withWasmlib(() => build(fix(tree2)));
    check(`imported ${name}: change a dimension of its sketch (${dim.expr} → ${d2.expr}) and the part follows`, !a.problems.length && !b.problems.length && b.volume("imp") > a.volume("imp") * 1.001, `${a.volume("imp")} → ${b.volume("imp")} ${b.problems.join("; ")}`);
  } else check(`imported ${name}: its base sketch has a length to change`, false);
}
