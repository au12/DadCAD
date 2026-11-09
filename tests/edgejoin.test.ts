// One curve to the eye is one edge to pick. A kernel puts a vertex wherever a ball's seam (where its surface's angles
// wrap round) or pole touches a curve, cutting it in two, and picking it lit up only half (v0.16.2). The pieces are
// now joined for picking, lighting up and measuring; fillets already rounded both (a smooth chain is rounded whole).
// (v0.16.3 was found on a ball notched from the front plane, its back wall's top arc running over the pole. Since
// v0.16.4 balls are made turned, so that arc is one edge; a quarter cut out of a ball has an arc the seam crosses.)
import { build, check, near, polySketch, STD_PLANES, XY, box } from "./lib";
import { meshBody } from "../src/kernel/engine";

const ball = { id: "b", name: "b", type: "primitive", shape: "sphere", params: { diameter: "20" }, plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [] };
/** the drawn edges of a mesh all of whose points pass a test */
const drawnWhere = (m: any, on: (x: number, y: number, z: number) => boolean) => Array.from({ length: m.edgeGroups.length / 2 }, (_, i) => i).filter((i) => {
  const s = m.edgeGroups[2 * i], n = m.edgeGroups[2 * i + 1];
  if (!n) return false;
  for (let k = s; k < s + n; k++) if (!on(m.edges[3 * k], m.edges[3 * k + 1], m.edges[3 * k + 2])) return false;
  return true;
});

{
  // a quarter cut out of a ball (x > 3, y < 0): the arc where its wall x = 3 meets the ball is a half circle of
  // radius √91, and the ball's seam crosses it
  const t = await build([ball, box("k", 15, 18, 30, { at: [10.5, -9, -5], op: "cut", targets: ["b"] })]);
  check("a ball with a quarter cut out builds", !t.problems.length, t.problems.join("; "));
  const st: any = (t.eng as any).state.get("b"), m = meshBody("b", st, "draft"), edges = st.shape.edges;
  const arc = drawnWhere(m, (x, y, z) => Math.abs(x - 3) < 1e-4 && Math.abs(Math.hypot(y, z - 10) - Math.sqrt(91)) < 1e-3 && y < 1e-4)
    .filter((i) => m.edges[3 * (m.edgeGroups[2 * i] + 1) + 1] < -1e-3); // (not the cut's corner line, whose two ends are on the arc)
  const whole = Math.PI * Math.sqrt(91);
  const j = m.edgeJoin;
  check("the arc the seam crosses is drawn in pieces, joined into one", arc.length >= 2 && !!j && arc.every((i) => j[i] === j[arc[0]]), `${arc.length} pieces, join ${j ? arc.map((i) => j[i]) : "none"}`);
  const others = j ? Array.from(j).filter((r, i) => r !== i && !arc.includes(i)).length : 0;
  const rest = drawnWhere(m, () => true).filter((i) => !arc.includes(i));
  check("…and edges on other curves aren't joined to it", rest.every((i) => !j || j[i] !== j[arc[0]]), `${others} others joined`);
  const info: any = t.eng.edgeInfo("b", arc[arc.length - 1]);
  check("measuring any piece gives the whole arc's length", !!info && near(info.length, whole, 1e-3), `${info?.length} vs ${whole}`);
  check("each piece on its own is still a kernel edge (fillet references keep working)", near(arc.reduce((a, i) => a + edges[i].length, 0), whole, 1e-3));
}

{
  // the notch from v0.16.3: its back wall's top arc no longer runs over a pole, and is one edge
  const sk = polySketch("s", [[-4.25, 12], [4.25, 12], [4.25, 20.5], [-4.25, 20.5]], STD_PLANES.XZ);
  const cut = { id: "c", name: "c", type: "extrude", profile: { sketch: "s", seeds: [[0, 16]] }, mode: "one", distance: "20", distance2: "0", taper: "0", op: "cut", targets: ["b"] };
  const t = await build([ball, sk, cut]);
  const m = meshBody("b", (t.eng as any).state.get("b"), "draft");
  const top = drawnWhere(m, (x, y, z) => Math.abs(y) < 1e-4 && z > 19 && Math.abs(Math.hypot(x, z - 10) - 10) < 1e-3);
  check("a notched ball's top arc is one edge (the ball's pole is off it)", top.length === 1, `${top.length} edges`);
}

{
  // a plain box: nothing to join
  const t = await build([box("b", 20, 10, 5)]);
  const m = meshBody("b", (t.eng as any).state.get("b"), "draft");
  check("a box's edges aren't joined", !m.edgeJoin, m.edgeJoin ? Array.from(m.edgeJoin).join(",") : "");
}
