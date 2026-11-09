// One curve to the eye is one edge to pick. A ball cut down through its top (a notch from the front plane) has the
// rim of the cut's back wall running over the ball's pole, and the kernel puts a vertex there: the arc came out as
// two edges, and picking it lit up only half (v0.16.2). The halves are now joined for picking, lighting up and
// measuring; fillets already rounded both (a smooth chain is rounded whole).
import { build, check, near, polySketch, STD_PLANES, XY, box } from "./lib";
import { meshBody } from "../src/kernel/engine";

const occt = (globalThis as any).process?.env?.DADCAD_KERNEL === "occt";
const ball = { id: "b", name: "b", type: "primitive", shape: "sphere", params: { diameter: "20" }, plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [] };
// an 8.5 mm square on the front plane, its top above the ball, pushed out the front through it
const sk = polySketch("s", [[-4.25, 12], [4.25, 12], [4.25, 20.5], [-4.25, 20.5]], STD_PLANES.XZ);
const cut = { id: "c", name: "c", type: "extrude", profile: { sketch: "s", seeds: [[0, 16]] }, mode: "one", distance: "20", distance2: "0", taper: "0", op: "cut", targets: ["b"] };

{
  const t = await build([ball, sk, cut]);
  check("a ball notched from the front plane builds", !t.problems.length, t.problems.join("; "));
  const st: any = (t.eng as any).state.get("b"), m = meshBody("b", st, "draft"), edges = st.shape.edges;
  // the back wall's top: the drawn edges on the circle of radius 10 in the front plane (y = 0) above z = 19
  const onTop = (i: number) => {
    const s = m.edgeGroups[2 * i], n = m.edgeGroups[2 * i + 1];
    if (!n) return false;
    for (let k = s; k < s + n; k++) {
      const x = m.edges[3 * k], y = m.edges[3 * k + 1], z = m.edges[3 * k + 2];
      if (Math.abs(y) > 1e-4 || z < 19 || Math.abs(Math.hypot(x, z - 10) - 10) > 1e-3) return false;
    }
    return true;
  };
  const top = Array.from({ length: m.edgeGroups.length / 2 }, (_, i) => i).filter(onTop);
  const whole = 20 * Math.asin(4.25 / 10); // the arc from x = −4.25 over the pole to 4.25
  if (occt) {
    // (OpenCascade marks the half that lies along the ball's seam as the seam, and doesn't draw it: one edge)
    check("occt: the notch's top arc is drawn as one edge", top.length === 1, `${top.length} edges`);
  } else {
    const j = m.edgeJoin;
    check("the notch's top arc, cut in two at the pole, is joined into one", top.length === 2 && !!j && j[top[0]] === j[top[1]], `${top.length} edges, join ${j ? top.map((i) => j[i]) : "none"}`);
    const others = j ? Array.from(j).filter((r, i) => r !== i && !top.includes(i)).length : 0;
    check("…and nothing else on the part is joined (its sides and floor stay their own edges)", others === 0, `${others} more`);
    const info: any = t.eng.edgeInfo("b", top[1]);
    check("measuring either half gives the whole arc's length", !!info && near(info.length, whole, 1e-3), `${info?.length} vs ${whole}`);
    check("each half on its own is still a kernel edge (fillet references keep working)", near(edges[top[0]].length + edges[top[1]].length, whole, 1e-3));
  }
}

{
  // a plain box: nothing to join
  const t = await build([box("b", 20, 10, 5)]);
  const m = meshBody("b", (t.eng as any).state.get("b"), "draft");
  check("a box's edges aren't joined", !m.edgeJoin, m.edgeJoin ? Array.from(m.edgeJoin).join(",") : "");
}
