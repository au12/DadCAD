// Print check: loads against layer lines, and best orientation weighing strength
import { build, check, box } from "./lib";
import { acrossLayers, layerFit, loadFrame, stressDir, suggest } from "../src/view/print";

{
  // a hook's upright: 10 × 10 × 60 standing on end
  const t = await build([box("b", 10, 10, 60)]);
  const m = t.r.bodies.find((b) => b.id === "b")!;
  // the top face: the one whose normal points up
  let top = -1;
  for (let f = 0; f < m.faceGroups.length / 2; f++) { const fr = loadFrame(m, { id: "x", body: "b", face: f, tri: 0, kind: "pull" }); if (fr && fr.n[2] > 0.99) top = f; }
  const fr = loadFrame(m, { id: "x", body: "b", face: top, tri: 0, kind: "pull" })!;
  check("load frame: top face points up", top >= 0 && fr.p[2] > 59.9);
  const pull = stressDir(m, "pull", fr.n);
  check("pull on the top of a standing bar runs across the layers", layerFit(acrossLayers(pull)) === "across");
  // a sideways push on a long side bends it along its length (Z), across the layers too
  let side = -1;
  for (let f = 0; f < m.faceGroups.length / 2; f++) { const s = loadFrame(m, { id: "x", body: "b", face: f, tri: 0, kind: "bend" }); if (s && s.n[0] > 0.99) side = f; }
  const bend = stressDir(m, "bend", loadFrame(m, { id: "x", body: "b", face: side, tri: 0, kind: "bend" })!.n);
  check("bend on a standing bar runs along its length (across the layers)", Math.abs(bend[2]) > 0.95, JSON.stringify(bend));
  // without loads, standing up is fine (no overhang); with the pull, the best lies it down
  const plain = suggest([m], 45, 1)[0];
  const strong = suggest([m], 45, 1, [pull])[0];
  check("best orientation keeps the pull along the layers", plain.strength == null && strong.strength! < 0.35 && Math.abs(strong.down[2]) < 0.1, JSON.stringify(strong.down));
}
