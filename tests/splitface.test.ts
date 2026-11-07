import { build, check, box, polySketch } from "./lib";

// a box with a rectangle split into its top face, then copied by a pattern and a mirror; a later step on each copy
// must not merge the split away
const top = { origin: [0, 0, 20], xDir: [1, 0, 0], normal: [0, 0, 1], label: "face" };
const base = () => [box("b", 40, 40, 20), polySketch("s1", [[-10, -5], [10, -5], [10, 8], [-10, 8]], top),
  { id: "sf", name: "Split Face", type: "splitFace", faces: [{ body: "b", p: [15, 15, 20], n: [0, 0, 1] }], sketch: "s1" }];
const topFaces = (s: any, x0: number) => s.faces.filter((f: any) => f.geomType === "PLANE" && Math.abs(f.center[2] - 20) < 1e-6 && Math.abs(f.center[0] - x0) < 25).length;

{
  const t = await build([...base(),
    { id: "p", name: "Pattern", type: "pattern", bodies: ["b"], kind: "linear", dir: "X", count: "2", spacing: "60", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: false },
    { id: "fi", name: "Fillet copy", type: "fillet", edges: [{ body: "p:0:0", p: [80, 20, 10] }], radius: "2" }]);
  check("pattern copy keeps its split face through a later fillet", !t.problems.length && topFaces(t.shape("p:0:0"), 60) === 2, t.problems.join("; ") + " faces " + topFaces(t.shape("p:0:0")!, 60));
}
{
  const t = await build([...base(),
    { id: "m", name: "Mirror", type: "mirror", bodies: ["b"], plane: "YZ", offset: "40", join: false },
    { id: "fi", name: "Fillet copy", type: "fillet", edges: [{ body: "m:0", p: [100, 20, 10] }], radius: "2" }]);
  check("mirror copy keeps its split face through a later fillet", !t.problems.length && topFaces(t.shape("m:0"), 80) === 2, t.problems.join("; ") + " faces " + topFaces(t.shape("m:0")!, 80));
}
{
  const t = await build([...base(),
    { id: "p", name: "Pattern", type: "pattern", bodies: ["b"], kind: "linear", dir: "X", count: "2", spacing: "40", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: true },
    { id: "pp", name: "Push", type: "pressPull", faces: [{ body: "b", p: [40, 0, 20], n: [0, 0, 1] }], distance: "3" }]);
  const s = t.shape("b")!;
  const raised = s.faces.filter((f: any) => f.geomType === "PLANE" && Math.abs(f.center[2] - 23) < 1e-6).length;
  check("joined pattern: the copy's split area can be pushed up", !t.problems.length && raised === 1, t.problems.join("; ") + ` raised ${raised}`);
}
