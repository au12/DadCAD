// A lug out of a plate's side, its bottom level with the plate's, the plate's own edges square, rounded or bevelled: the lug's edges rounded and
// bevelled a few together, as people do it, on DadCAD's kernel and on OpenCascade. Look at each difference: OpenCascade is wrong as often.
//   node bench/run-ts.mjs bench/lugs.ts        ONLY="name;name"  PART=0/6 every sixth  OURS=1 without OpenCascade
import { build, STD_PLANES, withOcct } from "../tests/lib";
const prim = (id: string, shape: string, params: any, at: number[], o: any = {}) => ({ id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), plane: STD_PLANES.XY, offset: at.map(String), rotate: "0", centered: false, op: "join", targets: ["b"], ...o });
const on = (p: number[]) => ({ body: "b", p }), plate = prim("b", "box", { width: 50, depth: 30, height: 12 }, [0, 0, 0], { op: "new", targets: [] }), edge = (id: string, type: string, size: number, ps: number[][]) => ({ id, name: id, type, edges: ps.map(on), [type === "fillet" ? "radius" : "distance"]: String(size) });
const bases: [string, any[]][] = ([["square", "", 0], ["round 1", "fillet", 1], ["round 3", "fillet", 3], ["bevel 1", "chamfer", 1], ["bevel 3", "chamfer", 3]] as const).map(([n, t, s]) => [n, s ? [edge("e", t, s, [[0, -15, 12], [0, -15, 0]])] : []]);
// 14 wide, 10 out, so high; its outer upright corners square or rounded
const lugs: [string, any[], number][] = ([["6 high", 6], ["as high as the plate", 12], ["higher", 20]] as const).flatMap(([n, h]): [string, any[], number][] => [[`lug ${n}`, [prim("c", "box", { width: 14, depth: 20, height: h }, [0, -15, 0])], h], [`lug ${n}, round corners`, [prim("c", "box", { width: 14, depth: 20, height: h }, [0, -15, 0]), edge("u", "fillet", 3, [[-7, -25, h / 2], [7, -25, h / 2]])], h]]);
const sets = (h: number): [string, number[][]][] => [["one side below", [[-7, -20, 0]]], ["the end below", [[0, -25, 0]]], ["all round below", [[-7, -20, 0], [0, -25, 0], [7, -20, 0]]], ["all round above", [[-7, -20, h], [0, -25, h], [7, -20, h]]], ["above and below", [[-7, -20, 0], [0, -25, 0], [7, -20, 0], [-7, -20, h], [0, -25, h], [7, -20, h]]]];
const [part, parts] = (process.env.PART ?? "0/1").split("/").map(Number); let i = 0;
const only = (process.env.ONLY ?? "").split(";").filter(Boolean), ours = !!process.env.OURS, n = { all: 0, both: 0, differ: 0, mine: 0, theirs: 0, neither: 0 };
const go = async (f: any[]) => { try { const b = await build(f), s = b.shape("b")!; return { v: b.volume("b"), ok: !b.problems.length && s.isValid(), why: b.problems.join("; "), faces: s.faces.length }; } catch (e: any) { return { v: 0, ok: false, why: String(e?.message ?? e), faces: 0 }; } };
for (const [base, fb] of bases) for (const [lug, fl, h] of lugs) {
  if (i++ % parts !== part) continue;
  const f = [plate, ...fb, ...fl], a = await go(f), b = ours ? null : await withOcct(() => go(f));
  for (const [set, ps] of sets(h)) for (const [type, size] of [["fillet", 1], ["fillet", 2], ["chamfer", 1], ["chamfer", 2]] as const) {
    const name = `${base}, ${lug}, ${set}`; if (only.length && !only.some((o) => name.includes(o))) continue;
    // (where the lug is as high as the plate or higher, its top edges are those of the part)
    n.all++; const g = [...f, edge("f", type, size, ps)], x = await go(g), y = ours ? null : await withOcct(() => go(g)), da = x.v - a.v, db = y && y.v - b!.v; let what = "";
    if (!y) { if (x.ok) n.both++; else what = `refused: ${x.why || "not sound"}`; }
    else if (x.ok && y.ok) { n.both++; if (Math.abs(da - db!) > Math.max(0.005 * Math.abs(db!), 0.01)) { n.differ++; what = `takes ${(-da).toFixed(4)}, theirs ${(-db!).toFixed(4)}, ${x.faces} faces and ${y.faces}`; } }
    else if (x.ok) n.mine++; else if (y.ok) { n.theirs++; what = `ours refused: ${x.why || "not sound"}; theirs takes ${(-db!).toFixed(4)}`; } else n.neither++;
    if (what) console.log(`${name} ${type} ${size}: ${what.slice(0, 200)}`);
  }
}
console.log(`${n.all}: made by both ${n.both} (${n.differ} not alike), only ours ${n.mine}, only theirs ${n.theirs}, neither ${n.neither}`);
