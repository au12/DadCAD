// Fillets and chamfers on a ball with a notch cut in it — every edge of the notch rounds. Before v0.16.4 three of its
// four arcs wouldn't take a fillet ("Fillet failed", even at 0.5 mm):
// - the arc running over the ball's top and along its seam (a ball made straight has its poles on Z and its seam in
//   the front plane, which the notch's back wall lies in): balls are now made turned (BALL_TURN), so the planes
//   people cut on miss the poles and the seam;
// - one of the two side arcs, the mirror image of the other: SMLib ran a fillet surface on past an edge's end but
//   not past its start (fixed in WASMLib's SMLib, `SmSurfaceIntersector.cpp`);
// - and, on a ball turned out of a sketch (its seam in the sketch's plane), an arc ending where a cut along that plane
//   meets it (WASMLib's SMLib, `SmFilletCorner.cpp`).
import { build, check, near, polySketch, STD_PLANES, XY, box, K } from "./lib";
import type { Shape } from "../src/kernel/geom";

// (WASMLib's usual volumes are good to a part in a thousand of the ball: far coarser than a fillet's few mm³)
const exact = async (s: Shape) => {
  if (K.name !== "wasmlib" || !(s as any).p) return s.volume();
  const W = (await import("../src/kernel/geom/wasmlib")).wasmlibModule();
  return W.SmApiBrepComputeVolume((s as any).p, 1e-7);
};

const ball = { id: "b", name: "b", type: "primitive", shape: "sphere", params: { diameter: "20" }, plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [] };
const sk = polySketch("s", [[-4.25, 12], [4.25, 12], [4.25, 20.5], [-4.25, 20.5]], STD_PLANES.XZ);
const cut = { id: "c", name: "c", type: "extrude", profile: { sketch: "s", seeds: [[0, 16]] }, mode: "one", distance: "20", distance2: "0", taper: "0", op: "cut", targets: ["b"] };
const fillet = (p: number[], r: string) => ({ id: "f", name: "f", type: "fillet", edges: [{ body: "b", p }], faces: [], bodies: [], radius: r });
const chamfer = (p: number[], d: string) => ({ id: "f", name: "f", type: "chamfer", edges: [{ body: "b", p }], faces: [], bodies: [], distance: d, distance2: d, mode: "equal" });
// a point on each of the notch's arcs: its side walls' (x = ±4.25), its back wall's top (y = 0, over the ball's top)
// and its floor's (z = 12)
const side = (x: number) => { const z = 15.5; return [x, -Math.sqrt(100 - x * x - (z - 10) ** 2), z]; };
const arcs: [string, number[]][] = [["left side", side(-4.25)], ["right side", side(4.25)], ["top", [1.27, 0, 10 + Math.sqrt(100 - 1.27 ** 2)]], ["floor", [0, -Math.sqrt(96), 12]]];

const t0 = await build([ball, sk, cut]);
check("a ball notched from the front plane builds", !t0.problems.length, t0.problems.join("; "));
check("a ball is still a ball (made turned)", near(t0.shape("b")!.faces.length, 5, 0) && near(t0.volume("b") + 0, 3722.96, 2e-3), `${t0.shape("b")!.faces.length} faces, ${t0.volume("b")}`);
{
  const whole = await build([ball]);
  check("the ball's volume is a ball's", near(whole.volume("b"), (4 / 3) * Math.PI * 1000, 1e-3), `${whole.volume("b")}`);
}
const v0 = await exact(t0.shape("b")!);
for (const [what, make, size] of [["fillet", fillet, "1"], ["fillet", fillet, "0.5"], ["chamfer", chamfer, "1"]] as const) {
  const off: Record<string, number> = {};
  for (const [name, p] of arcs) {
    const t = await build([ball, sk, cut, make(p, size)]);
    off[name] = t.problems.length ? 0 : v0 - await exact(t.shape("b")!);
    check(`a ${size} mm ${what} on the notch's ${name} arc`, !t.problems.length && off[name] > 0, t.problems.join("; ") || `${off[name]}`);
  }
  check(`…the ${what} takes as much off the left arc as off its mirror image`, near(off["left side"], off["right side"], 2e-3), `${off["left side"]} vs ${off["right side"]}`);
}

if (K.name === "wasmlib") {
  // a ball turned from a half circle drawn on the front plane (its seam in that plane), a quarter cut out along the
  // front plane: the arc on the cut's side wall ends where the cut meets the seam, and the arc on its back wall runs
  // along the seam. (WASMLib only: OpenCascade 7 fails these too — one comes out 3 000 mm³ wrong — and it's no
  // longer what DadCAD models with.)
  const half = { id: "h", name: "h", type: "sketch", plane: STD_PLANES.XZ, points: [{ id: "c", x: 0, y: 10 }, { id: "a", x: 0, y: 0 }, { id: "e", x: 0, y: 20 }],
    entities: [{ id: "arc", kind: "arc", c: "c", s: "a", e: "e", r: 10 }, { id: "ax", kind: "line", p1: "e", p2: "a" }], constraints: [] };
  const turned = { id: "b", name: "b", type: "revolve", profile: { sketch: "h", seeds: [[5, 10]] }, axis: "Y", angle: "360", op: "new", targets: [] };
  const quarter = box("k", 15, 18, 30, { at: [10.5, -9, -5], op: "cut", targets: ["b"] });
  const t1 = await build([half, turned, quarter]);
  check("a turned ball with a quarter cut out along its sketch's plane builds", !t1.problems.length && t1.volume("b") > 3000, `${t1.problems.join("; ")} ${t1.volume("b")}`);
  for (const [name, p] of [["side wall's", [3, -Math.sqrt(91), 10]], ["back wall's", [10, 0, 10]]] as [string, number[]][]) {
    const t = await build([half, turned, quarter, fillet(p, "1")]);
    check(`…a 1 mm fillet on the ${name} arc`, !t.problems.length && t1.volume("b") - t.volume("b") > 0, t.problems.join("; ") || `${t1.volume("b") - t.volume("b")}`);
  }
}
