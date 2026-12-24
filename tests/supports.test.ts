// Avoid supports: what's found, and that each fix takes it away
import { build, check, box, cylinder } from "./lib";

const issues = (t: any, ids: string[]) => t.eng.printIssues(ids, 45) as any[];
const kinds = (l: any[]) => l.map((i) => i.kind).sort().join(",");

{
  // a mushroom: a round stem under a flat cap — a ledge off a round wall, filled at 45°
  const base = [cylinder("s", 10, 20), box("cap", 30, 30, 5, { at: [0, 0, 20], op: "join", targets: ["s"] })];
  const t = await build(base);
  const l = issues(t, ["s"]).filter((i) => i.kind !== "foot");
  const ledge = l.find((i) => i.kind === "ledge");
  check("cap on a round stem is a ledge with a fill", !!ledge && ledge.fix?.kind === "fill" && ledge.fix.edges.length >= 1, kinds(l));
  if (ledge) {
    const fill = { id: "fx", name: "Fill", type: "chamfer", edges: ledge.fix.edges, faces: [], bodies: [], pickMode: "edges", distance: `${ledge.fix.distance}mm` };
    const t2 = await build([...base, fill]);
    // a square cap's corners reach past the fill: what's left gets a slope, and then nothing is left
    const l2 = issues(t2, ["s"]).filter((i) => i.kind === "ledge" || i.kind === "ceiling");
    check("filling under the cap leaves only the corners, with a fix", !t2.problems.length && l2.every((i) => i.fix && i.fix.kind !== "orient"), kinds(l2) + t2.problems.join(";"));
    const rest = l2.map((i, k) => i.fix.kind === "slope" ? { id: `sl${k}`, name: "Slope", type: "printAid", kind: "slope", face: i.fix.face, size: "4" }
      : { id: `fx${k}`, name: "Fill", type: "chamfer", edges: i.fix.edges, faces: [], bodies: [], pickMode: "edges", distance: `${i.fix.distance}mm` });
    const t3 = await build([...base, fill, ...rest]);
    const l3 = issues(t3, ["s"]).filter((i) => i.kind === "ledge" || i.kind === "ceiling");
    check("…and fixing those leaves no overhang", !t3.problems.length && !l3.length, kinds(l3) + t3.problems.join(";"));
  }
}
{
  // a 30 mm bridge between two posts: walls under it, then nothing left to bridge; and the pillars of v0.28 still build
  const base = [box("a", 10, 10, 20, { at: [-20, 0, 0] }), box("b", 10, 10, 20, { at: [20, 0, 0], op: "join", targets: ["a"] }), box("beam", 50, 10, 5, { at: [0, 0, 20], op: "join", targets: ["a"] })];
  const t = await build(base);
  const br = issues(t, ["a"]).find((i) => i.kind === "bridge");
  check("a long bridge is found with a fix", !!br && Math.abs(br.size - 30) < 0.1 && br.fix?.kind === "rib" && br.fix.at.length === 2, JSON.stringify(br?.fix));
  if (br) {
    const aid = { id: "pa", name: "Walls", type: "printAid", kind: "rib", face: br.fix.face, size: String(br.fix.size), at: br.fix.at, along: br.fix.along };
    const t2 = await build([...base, aid]);
    const left = issues(t2, ["a"]).filter((i) => i.kind === "bridge");
    check("walls break the bridge into short spans", !t2.problems.length && !left.length && t2.volume("a") > t.volume("a"), kinds(left) + t2.problems.join(";"));
    const old = await build([...base, { id: "pp", name: "Pillar", type: "printAid", kind: "pillar", face: br.fix.face, size: "4", at: br.fix.at }]);
    check("a part with pillars from before still builds", !old.problems.length && Math.abs(old.volume("a") - t.volume("a") - 2 * Math.PI * 4 * 20) < 0.01, `${old.volume("a") - t.volume("a")} ${old.problems.join(";")}`);
  }
}
{
  // a block hanging from a tall post by a thin neck (a flat underside with no wall): a 45° slope under it
  const base = [box("p", 6, 6, 30, { at: [-20, 0, 0] }), box("arm", 26, 6, 4, { at: [-10, 0, 26], op: "join", targets: ["p"] }), box("blk", 12, 12, 8, { at: [6, 0, 18], op: "join", targets: ["p"] })];
  const t = await build(base);
  const l = issues(t, ["p"]);
  const ceil = l.find((i) => i.kind === "ceiling");
  check("an overhang with no wall gets a slope", !!ceil && ceil.fix?.kind === "slope", kinds(l));
  if (ceil) {
    const aid = { id: "sl", name: "Slope", type: "printAid", kind: "slope", face: ceil.fix.face, size: "4" };
    const t2 = await build([...base, aid]);
    const left = issues(t2, ["p"]).filter((i) => i.kind === "ceiling");
    check("the slope takes the flat overhang away", !t2.problems.length && !left.length, kinds(issues(t2, ["p"])) + t2.problems.join(";"));
  }
}
{
  // rounded bottom edges from a fillet step: with chamferBelow, the edges facing down become chamfers
  const base = [box("b", 30, 30, 10)];
  const fil = (below?: number[]) => ({ id: "fl", name: "Fillet", type: "fillet", edges: [], faces: [], bodies: ["b"], pickMode: "bodies", radius: "2", ...(below ? { chamferBelow: below } : {}) });
  const t = await build([...base, fil()]);
  const round = issues(t, ["b"]).find((i) => i.kind === "roundEdge" || i.kind === "curved");
  check("rounded bottom edges are found", !!round && round.fix?.kind === "chamferRounds", kinds(issues(t, ["b"])));
  const t2 = await build([...base, fil([0, 0, -1])]);
  const left = issues(t2, ["b"]).filter((i) => i.kind === "roundEdge" || i.kind === "curved");
  // a chamfer cuts away more than a round of the same size
  check("chamfering the rounds underneath leaves none", !t2.problems.length && !left.length && t2.volume("b") < t.volume("b"), kinds(left) + t2.problems.join(";"));
}
