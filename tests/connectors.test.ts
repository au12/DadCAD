import { build, check, near, box } from "./lib";

const split = (o: any) => ({ id: "sp", name: "Split", type: "split", body: "b", plane: "YZ", offset: "0", ...o });
// fit to bed: a 300 × 100 × 20 bar on a 256 bed → two pieces along X, pegs across the cut
{
  const t = await build([box("b", 300, 100, 20), split({ fitBed: true, bed: "256x256x256", connectors: "pegs", connSize: "5", connDepth: "6", connCount: "2", connClear: "0.2" })]);
  const ids = t.r.bodies.map((b) => b.id).sort();
  const fits = t.r.bodies.every((b) => b.bbox[1][0] - b.bbox[0][0] <= 254 + 7);
  check("Fit to bed: a 300 mm bar becomes two pieces that fit", !t.problems.length && ids.length === 2 && fits, JSON.stringify(ids) + t.problems.join("; "));
}
{
  const t = await build([box("b", 600, 300, 20), split({ fitBed: true, bed: "256x256x256", connectors: "none" })]);
  check("Fit to bed: 600 × 300 makes 3 × 2 pieces", !t.problems.length && t.r.bodies.length === 6, String(t.r.bodies.length));
}
// dovetail keys: recesses across the seam on the bottom, keys as their own bodies
{
  const t = await build([box("b", 80, 40, 20), split({ connectors: "keys", connSize: "16", connDepth: "4", connCount: "2", connClear: "0.2" })]);
  const keys = t.r.bodies.filter((b) => b.id.startsWith("sp:key"));
  const v = t.volume("b") + t.volume("sp");
  check("dovetail keys: two keys and their recesses", !t.problems.length && keys.length === 2 && v < 80 * 40 * 20 - 2 * 4 * 50, `${t.problems.join("; ")} keys ${keys.length} vol ${v}`);
  check("dovetail keys sit on the bottom face", keys.every((k) => near(k.bbox[0][2], 0, 1e-3)), JSON.stringify(keys.map((k) => k.bbox)));
}
// screws + inserts through solid wall
{
  const t = await build([box("b", 80, 40, 30), { ...split({ connectors: "screws", connScrew: "M3", connCount: "2" }), plane: "XY", offset: "15" }]);
  check("screws + inserts in a solid part", !t.problems.length && t.volume("b") < 80 * 40 * 15 - 1 && t.volume("sp") < 80 * 40 * 15 - 1, t.problems.join("; "));
}
// screws in a hollow box: bosses from the floor and the ceiling
{
  const t = await build([box("b", 80, 60, 40), box("c", 72, 52, 32, { op: "cut", targets: ["b"], at: [0, 0, 4] }),
    { ...split({ connectors: "screws", connScrew: "M3", connCount: "2" }), plane: "XY", offset: "20" }]);
  const shellVol = 80 * 60 * 40 - 72 * 52 * 32;
  check("screws in a hollow part: bosses added", !t.problems.length && t.volume("b") + t.volume("sp") > shellVol + 100, `${t.problems.join("; ")} ${t.volume("b") + t.volume("sp")} vs ${shellVol}`);
}
// new hole kinds
{
  const hole = (kind: string, extra: any = {}) => ({ id: "h", name: "Hole", type: "hole", plane: { origin: [0, 0, 20], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind, diameter: "3", depth: "8", through: false, flat: true, cbDiameter: "6", cbDepth: "2", csDiameter: "6", csAngle: "90", tapped: false, targets: [], ...extra });
  for (const [kind, extra, want] of [["lobes", { screwSize: "M3", diameter: "2.4" }, [35, Math.PI * 1.5 * 1.5 * 8 - 1]], ["square", { diameter: "5" }, [4.9 * 4.9 * 8 - 1, 4.9 * 4.9 * 8 + 1]], ["blockMagnet", { blockSize: "10 × 5 × 2", depth: "2.1", fit: "press" }, [10.1 * 5.1 * 2.1 - 1, 10.1 * 5.1 * 2.1 + 1]]] as const) {
    const t = await build([box("b", 40, 40, 20), hole(kind, extra)]);
    const removed = 40 * 40 * 20 - t.volume("b");
    check(`hole kind ${kind}`, !t.problems.length && removed > want[0] && removed < want[1], `${t.problems.join("; ")} removed ${removed.toFixed(2)}`);
  }
}
