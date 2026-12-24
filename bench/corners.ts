// The inside corners where one thing stands on or beside another, rounded and bevelled: a plate whose edges are square,
// rounded or bevelled, and a rod, a block or a rounded block out of its side or on top of it, level with it, lower or higher.
// Every inside corner is taken by itself at several sizes, on DadCAD's kernel and on OpenCascade. OpenCascade is loose where a
// round ends level with a face (up to 2% of what it adds): look at each difference. OUT=1 takes the outside edges of what was put on instead.
//   node bench/run-ts.mjs bench/corners.ts        PART=0/4 every fourth, from the first; ONLY="name;name"; OURS=1 without OpenCascade
import { build, K, STD_PLANES, withOcct } from "../tests/lib";
const prim = (id: string, shape: string, params: any, at: number[], o: any = {}) => ({ id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), plane: STD_PLANES.XY, offset: at.map(String), rotate: "0", centered: false, op: "join", targets: ["b"], ...o });
const rod = (d: number, h: number, at: number[], o: any = {}) => [prim("c", "cylinder", { diameter: d, height: h }, at, o)], block = (w: number, d: number, h: number, at: number[], o: any = {}) => [prim("c", "box", { width: w, depth: d, height: h }, at, o)];
const on = (p: number[]) => ({ body: "b", p }), plate = prim("b", "box", { width: 50, depth: 30, height: 12 }, [0, 0, 0], { op: "new", targets: [] });
const edge = (type: string, size: number) => (size ? [{ id: "e", name: "e", type, edges: [on([0, -15, 12]), on([0, -15, 0])], [type === "fillet" ? "radius" : "distance"]: String(size) }] : []);
const lying = { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] };
const bases: [string, any[]][] = [["square", []], ["round 1", edge("fillet", 1)], ["round 3", edge("fillet", 3)], ["bevel 1", edge("chamfer", 1)], ["bevel 3", edge("chamfer", 3)]];
const things: [string, any[]][] = [
  ...[-18, -15.5, -15, -14.5, -11].flatMap((y): [string, any[]][] => [[`rod ${y} level`, rod(18, 12, [0, y, 0])], [`rod ${y} lower`, rod(18, 8, [0, y, 0])], [`rod ${y} higher`, rod(18, 20, [0, y, 0])], [`rod ${y} between`, rod(18, 5, [0, y, 4])]]),
  ["block level", block(14, 16, 12, [0, -15, 0])], ["block lower", block(14, 16, 8, [0, -15, 0])], ["block higher", block(14, 16, 20, [0, -15, 0])], ["block between", block(14, 16, 4, [0, -15, 4])],
  ["rod on top, clear", rod(8, 22, [0, -8, 0])], ["rod on top, over the edge", rod(8, 22, [0, -12, 0])], ["rod on top, to the side", rod(8, 22, [0, -11, 0])], ["block on top, over the edge", block(14, 8, 22, [0, -12, 0])], ["block on top, to the side", block(14, 8, 22, [0, -11, 0])],
  ["lying rod on top", [prim("c", "cylinder", { diameter: 10, height: 40 }, [0, 13, -20], { plane: lying })]], ["lying rod out of the side", [prim("c", "cylinder", { diameter: 8, height: 25 }, [0, 6, 0], { plane: lying })]],
];
const only = (process.env.ONLY ?? "").split(";").filter(Boolean), [part, parts] = (process.env.PART ?? "0/1").split("/").map(Number), n = { all: 0, both: 0, ours: 0, theirs: 0, neither: 0, differ: 0 }, ours = !!process.env.OURS; let i = 0;
const go = async (f: any[]) => { try { const b = await build(f), s = b.shape("b")!; return { v: b.volume("b"), ok: !b.problems.length && s.isValid(), why: b.problems.join("; "), s, faces: s.faces.length }; } catch (e: any) { return { v: 0, ok: false, why: String(e?.message ?? e), s: null as any, faces: 0 }; } };
for (const [base, fb] of bases) for (const [thing, ft] of things) {
  const name = `${base}, ${thing}`; if (only.length ? !only.includes(name) : i++ % parts !== part) continue;
  const f = [plate, ...fb, ...ft], a = await go(f); if (!a.s) { console.log(name, "didn't build:", a.why); continue; }
  // the inside corners, one from each run of them
  const { edgeSides, meetAt } = await import("../src/kernel/meets");
  // (OUT=1: the outside edges of what was put on, each by itself)
  if (process.env.OUT) {
    const was = (await go([plate, ...fb])).s, mine = (e: any) => { const v = K.vertex(e.pointAt(0.43)); return !was.edges.some((x: any) => K.distance(v, x) < 1e-6); };
    const out = edgeSides(a.s).filter((x) => { if (x.e.degenerated || x.fs.length !== 2 || x.fs[0] === x.fs[1] || !mine(x.e)) return false; const w = meetAt(a.s, x.e, x.fs).angle; return w > 0.05 && w < Math.PI - 0.05; });
    await every(name, f, a, out.map((x) => x.e.pointAt(0.43)).filter((p) => p[0] < 1e-6 || Math.abs(p[0]) < 1e-3), [["fillet", 1], ["fillet", 3], ["chamfer", 1], ["chamfer", 2]]); continue;
  }
  const inside = edgeSides(a.s).filter((x) => { if (x.e.degenerated || x.fs.length !== 2 || x.fs[0] === x.fs[1]) return false; const w = meetAt(a.s, x.e, x.fs).angle; return w > Math.PI + 0.05 && w < 2 * Math.PI - 0.05; });
  const runs: any[][] = []; for (const x of inside) { const ends = [x.e.startPoint, x.e.endPoint], hit = runs.filter((r) => r.some((y) => ends.some((p) => [y.e.startPoint, y.e.endPoint].some((q: number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-4)))); for (const h of hit) runs.splice(runs.indexOf(h), 1); runs.push([...hit.flat(), x]); }
  const spots = runs.map((r) => r.map((x) => x.e).sort((p: any, q: any) => q.length - p.length)[0].pointAt(0.43));
  await every(name, f, a, spots, [["fillet", 0.5], ["fillet", 1], ["fillet", 2], ["fillet", 3], ["chamfer", 1], ["chamfer", 2]]);
}
async function every(name: string, f: any[], a: any, spots: number[][], sizes: [string, number][]): Promise<void> {
  const b0 = ours ? null : await withOcct(() => go(f));
  for (const p of spots) for (const [type, size] of sizes) {
    n.all++; const g = [...f, { id: "f", name: "f", type, edges: [on(p)], [type === "fillet" ? "radius" : "distance"]: String(size) }], x = await go(g), y = ours ? null : await withOcct(() => go(g)); let what = "";
    if (!y) { if (x.ok) n.both++; else { n.ours++; what = `ours refused: ${x.why || "not sound"}`; } }
    else if (x.ok && y.ok) { n.both++; const da = x.v - a.v, db = y.v - b0!.v; if (Math.abs(da - db) > Math.max(0.03 * Math.abs(db), 0.01)) { n.differ++; what = `adds ${da.toFixed(4)}, theirs ${db.toFixed(4)} (${(100 * (da / db - 1)).toFixed(1)}%), ${x.faces} faces and ${y.faces}`; } }
    else if (x.ok) n.theirs++; else if (y.ok) { n.ours++; what = `ours refused: ${x.why || "not sound"}; theirs adds ${(y.v - b0!.v).toFixed(4)}`; } else n.neither++;
    if (what) console.log(`${name} at ${p.map((q: number) => +q.toFixed(2)).join(" ")} ${type} ${size}: ${what.slice(0, 190)}`);
  }
}
console.log(`${n.all} corners: made by both ${n.both} (${n.differ} not alike), only ours ${n.theirs}, only theirs ${n.ours}, neither ${n.neither}`);
