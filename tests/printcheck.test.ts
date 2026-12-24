// The Print check, held to parts whose troubles are known: how far a shelf sticks out, how wide a bridge is, how thick a
// wall is — each as drawn — and to what slicer makers and print shops say about them (docs/printing.md). Every fix is
// then made, and the part looked at again.
import { build, box, check, cylinder, near, polySketch, XY } from "./lib";
import { finds, look, RULES } from "./printcheck";
import { isLeft, leaveIt, trouble, verdict, type Fix } from "../src/print/check";
import { stepsFor } from "../src/print/fixes";
import { cleared, listOf, stillOpen, wayName } from "../src/print/ways";
import { suggest } from "../src/view/print";

const J = (x: any) => JSON.stringify(x, (_k, v) => (typeof v === "number" ? +v.toFixed(3) : v));
const prim = (id: string, shape: string, params: Record<string, string>, at = [0, 0, 0], op = "new", targets: string[] = []) =>
  ({ id, name: id, type: "primitive", shape, params, plane: XY, offset: at.map(String), rotate: "0", centered: false, op, targets });
const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
/** a side view pushed `w` deep: corners as [x, z] */
const slab = (id: string, pts: number[][], w: number) => [polySketch(`${id}s`, pts, XZ), { id, name: id, type: "extrude", profile: { sketch: `${id}s`, seeds: "all" }, mode: "one", distance: String(w), distance2: "0", taper: "0", op: "new", targets: [] }];
const rod = (id: string, d: number, h: number, at: number[], axis: "x" | "y", op: string, targets: string[] = []) =>
  ({ id, name: id, type: "primitive", shape: "cylinder", params: { diameter: String(d), height: String(h) }, plane: axis === "y" ? { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 1, 0] } : { origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] }, offset: at.map(String), rotate: "0", centered: false, op, targets });
const made = async (f: any[]) => { const t = await build(f); if (t.problems.length) check(`(the part to check is built: ${f.map((x) => x.name).join(", ")})`, false, t.problems.join("; ")); return t; };
/** the fix made, as the panel makes it */
const mend = async (f: any[], fix: Fix) => {
  const s = stepsFor(fix, { features: f as any, bodyName: (id) => id, filletsOn: () => f.filter((x) => x.type === "fillet") as any, downAt: () => [0, 0, -1] });
  if (!s) return null;
  const by = new Map(s.change.map((c) => [c.id, c])), l = [...f.map((x) => by.get(x.id) ?? x), ...s.add], t = await build(l); return { t, s, l };
};

// ---------------------------------------------------------------- a part with nothing wrong with it
{
  const l = look(await made([box("b", 40, 30, 20)]));
  finds("a plain block: ready to print", l, []);
  check("…and says so, with what was looked at", verdict(l.found) === "Ready to print" && l.passed.map((p) => p.key).join() === "solid,bed,stands,hangs,details,walls,gaps", l.passed.map((p) => `${p.key} “${p.title}”`).join("; "));
}

// ---------------------------------------------------------------- shelves, slopes, bridges, ceilings
{
  // a post 20 wide with a shelf at its top sticking out, 5 thick, 20 deep
  const shelf = (out: number) => slab("b", [[0, 0], [20, 0], [20, 25], [20 + out, 25], [20 + out, 30], [0, 30]], 20);
  finds("a shelf 33 mm out droops", look(await made(shelf(33))), ["fix ledge 33"]);
  finds("one 10 mm out as well", look(await made(shelf(10))), ["fix ledge 10"]);
  finds("one 4 mm out prints with a rough underside", look(await made(shelf(4))), ["watch ledge 4"]);
  finds("one of two lines (0.9 mm) holds on by itself", look(await made(shelf(0.9))), []);
  const f = shelf(10), a = look(await made(f)), fix = a.of("ledge")[0]?.fixes[0], m = fix && await mend(f, fix);
  check("…filled underneath at 45°, it stands on something", !!m && !m.t.problems.length && !look(m.t).of("ledge").length, m ? `${m.t.problems.join("; ")} ${look(m.t).line}` : "no fix");
  check("…with 50 mm² × 20 mm of plastic added", !!m && near(m.t.volume("b") - (20 * 30 + 10 * 5) * 20, 10 * 10 / 2 * 20, 0.02), m ? String(m.t.volume("b")) : "");
}
{
  // a wall leaning out over its foot, by an angle from upright
  const lean = (deg: number) => { const d = 20 * Math.tan((deg * Math.PI) / 180); return slab("b", [[0, 0], [20, 0], [20 + d, 20], [0, 20]], 20); };
  finds("a side leaning out 40° prints", look(await made(lean(40))), []);
  finds("one leaning 45° still does", look(await made(lean(45))), []);
  const l = look(await made(lean(60)));
  check("one leaning 60° doesn't, and it says by how much", l.of("ledge").length === 1 && l.of("ledge")[0].line === "Leans 60°, your printer manages 45°", l.line);
  const up = (a: number, b: number) => { const d = 10 * Math.tan((a * Math.PI) / 180), e = 10 * Math.tan((b * Math.PI) / 180); return slab("b", [[0, 0], [20, 0], [20 + d, 10], [20 + d + e, 20], [0, 20]], 20); };
  const two = look(await made(up(44, 60))); check("…nor does one that leans 44° to begin with and 60° after", two.of("ledge").length === 1 && /^Leans 60°/.test(two.of("ledge")[0].line) && !two.of("ceiling").length, two.line);
  finds("an arm over another body hangs, however near below that is", look(await made([box("f", 10, 20, 30, { at: [-30, 0, 0] }), box("arm", 30, 20, 5, { op: "join", targets: ["f"], at: [-10, 0, 25] }), ...slab("b", [[40, 0], [60, 0], [60, 5], [40, 5]], 20)])), ["fix ledge 30"]);
  finds("…unless the printer's been tried and manages 60°", look(await made(lean(60)), { steep: 60 }), []);
}
{
  // a tunnel through a block, w wide and 10 high
  const tunnel = (w: number) => [box("b", w + 20, 20, 20), box("t", w, 30, 10, { op: "cut", targets: ["b"], at: [0, 0, 0] })];
  finds("a tunnel 8 mm wide bridges by itself", look(await made(tunnel(8))), []);
  finds("so does one of 10", look(await made(tunnel(10))), []);
  finds("one 20 mm wide sags", look(await made(tunnel(20))), ["watch bridge 20"]);
  finds("one 40 mm wide falls in", look(await made(tunnel(40))), ["fix bridge 40"]);
  finds("…but 20 is fine on a printer that's been seen to cross 30", look(await made(tunnel(20)), { bridge: 30 }), []);
  const f = tunnel(40), fix = look(await made(f)).of("bridge")[0]?.fixes[0], m = fix && await mend(f, fix);
  check("…thin walls to snap off hold it up", !!m && !m.t.problems.length && !look(m.t).of("bridge").length, m ? `${m.t.problems.join("; ")} ${look(m.t).line}` : "no fix");
}
{
  // a mushroom: a cap on a stem, its underside round the stem hanging from it
  const t = await made([cylinder("b", 10, 20), cylinder("cap", 30, 5, { op: "join", targets: ["b"], at: [0, 0, 20] })]);
  finds("a mushroom's cap hangs 10 mm out all round, on a small foot", look(t), ["fix ledge 10"]);
  // a plate held up at one end only by a post that doesn't reach it: nothing under it at all
  const two = await made([box("b", 20, 20, 10), box("air", 20, 20, 5, { at: [0, 0, 15] })]);
  const l = look(two); finds("a body 15 mm up with nothing under it", l, ["fix floating"]);
  const fix = l.of("floating")[0]?.fixes[0], m = fix && await mend([box("b", 20, 20, 10), box("air", 20, 20, 5, { at: [30, 0, 15] })], fix);
  check("…set down, it stands on the bed", !!m && !m.t.problems.length && !look(m.t).of("floating").length, m ? look(m.t).line : "no fix");
  finds("one standing on another isn't in mid-air, but they'll be one piece", look(await made([box("b", 20, 20, 10), box("on", 10, 10, 5, { at: [0, 0, 10] })])), ["watch fuse 0"]);
  // …and one that sticks out past what it stands on hangs by that much, whatever its own shape
  finds("a plate resting on a post hangs out from it as far as a plate joined to it would", look(await made([box("b", 20, 20, 10), box("on", 50, 20, 5, { at: [0, 0, 10] })])), ["fix ledge 15", "watch fuse 0"]);
  finds("…and one resting on two bridges between them", look(await made([box("a", 12, 20, 10, { at: [-19, 0, 0] }), box("b", 12, 20, 10, { at: [19, 0, 0] }), box("on", 50, 20, 5, { at: [0, 0, 10] })])), ["watch bridge 26", "watch fuse 0", "watch fuse 0"]);
  finds("a letter let into a block, flush, rests on the floor of its pocket", look(await made([box("b", 30, 30, 10), box("p", 10, 4, 2, { op: "cut", targets: ["b"], at: [0, 0, 8] }), box("ink", 10, 4, 2, { at: [0, 0, 8] })])), ["watch fuse 0"]);
}

// ---------------------------------------------------------------- round things
{
  const at = (d: number) => [box("b", d + 20, 20, d + 20), { ...rod("h", d, 40, [0, 0, 0], "y", "cut", ["b"]), plane: { origin: [0, -20, d / 2 + 10], xDir: [1, 0, 0], normal: [0, 1, 0] } }];
  finds("a hole on its side, Ø5: closes over by itself", look(await made(at(5))), []);
  finds("Ø8 sags a little", look(await made(at(8))), ["watch hole 8"]);
  finds("Ø25 caves in", look(await made(at(25))), ["fix hole 25"]);
  const f = at(8), fix = look(await made(f)).of("hole")[0]?.fixes[0], m = fix && await mend(f, fix);
  check("…with a pointed top it holds itself up", !!m && !m.t.problems.length && !look(m.t).of("hole").length && !look(m.t).found.some((x) => x.level !== "nice"), m ? `${m.t.problems.join("; ")} ${look(m.t).line}` : "no fix");
  // …while the round in an inside corner, 4 mm under a shelf, ends at the shelf: no top to come down, and no hole
  const under = [box("b", 10, 30, 40), box("shelf", 30, 30, 5, { op: "join", targets: ["b"], at: [20, 0, 35] }), { id: "r", name: "Inside corner", type: "fillet", edges: [{ body: "b", p: [5, 0, 35] }], faces: [], bodies: [], pickMode: "edges", radius: "4" }];
  finds("a rounded inside corner under a shelf isn't a hole", look(await made(under)), ["fix ledge 26"]);
  finds("…nor is the shelf in mid-air for a bevel there", look(await made([...under.slice(0, 2), { ...under[2], name: "Inside bevel", type: "chamfer", radius: undefined, distance: "4", unequal: false, distance2: "4" }])), ["fix ledge 26"]);
  // two half holes, each its own face (a rod cut in halves, then joined): a hole all the same
  const halves = [box("b", 14, 20, 28, { at: [-7, 0, 0] }), box("c", 14, 20, 28, { at: [7, 0, 0] }), { ...rod("h", 8, 40, [0, 0, 0], "y", "cut", ["b", "c"]), plane: { origin: [0, -20, 14], xDir: [1, 0, 0], normal: [0, 1, 0] } }];
  const two = look(await made([...halves, { id: "j", name: "Join", type: "combine", target: "b", tools: ["c"], op: "join", keepTools: false }]));
  check("a hole in two halves is a hole", two.of("hole").length === 1, two.line);
  const row = [box("b", 100, 20, 20), ...[-30, -10, 10, 30].map((x, i) => ({ ...rod(`h${i}`, 8, 40, [0, 0, 0], "y", "cut", ["b"]), plane: { origin: [x, -20, 10], xDir: [1, 0, 0], normal: [0, 1, 0] } }))];
  const l = look(await made(row));
  check("a row of four is one thing to put right, not four", l.of("hole").length === 1 && / × 4$/.test(l.of("hole")[0].title) && l.of("hole")[0].fixes[0]?.do === "spots", l.line);
  const all = l.of("hole")[0]?.fixes[0], q = all && await mend(row, all);
  check("…and one fix gives them all a pointed top, in one step", !!q && q.s.add.length === 1 && !q.t.problems.length && !look(q.t).of("hole").length, q ? `${q.s.add.length} steps, ${look(q.t).line}` : "");
}
{
  const ball = look(await made([{ ...prim("b", "sphere", { diameter: "30" }), offset: ["0", "0", "15"], centered: true } as any]));
  check("a ball has nothing to stand on, and curves away under itself", ball.of("roll").length === 1 && ball.of("roll")[0].level === "fix" && ball.of("curved").length === 1, ball.line);
  const f = [box("b", 30, 30, 20), { id: "r", name: "Round", type: "fillet", edges: [], faces: [{ body: "b", p: [0, 0, 0], n: [0, 0, -1] }], bodies: [], pickMode: "faces", radius: "3mm" }];
  const l = look(await made(f), {}, { rounds: () => true });
  check("rounds along the bottom flare out over nothing", l.of("roundEdge").length + l.of("curved").length === 1, l.line);
  const fix = [...l.of("roundEdge"), ...l.of("curved")][0]?.fixes[0], m = fix && await mend(f, fix);
  check("…made bevels underneath, they don't", !!m && !m.t.problems.length && !look(m.t).found.some((x) => x.level !== "nice"), m ? `${m.t.problems.join("; ")} ${look(m.t).line}` : `no fix: ${l.line}`);
}
{
  const pin = (d: number) => [box("b", 20, 20, 5), cylinder("p", d, 8, { op: "join", targets: ["b"], at: [0, 0, 5] })];
  finds("a Ø0.8 pin can't stand", look(await made(pin(0.8))), ["fix pin 0.8"]);
  finds("a Ø1.5 pin snaps easily", look(await made(pin(1.5))), ["watch pin 1.5"]);
  finds("a Ø2 pin is four lines", look(await made(pin(2))), []);
  const hole = (d: number) => [box("b", 20, 20, 5), cylinder("h", d, 9, { op: "cut", targets: ["b"], at: [0, 0, -2] })];
  finds("a Ø0.5 hole closes up", look(await made(hole(0.5))), ["fix tiny 0.5"]);
  finds("a Ø1.5 one may", look(await made(hole(1.5))), ["watch tiny 1.5"]);
  finds("a Ø2 one stays open", look(await made(hole(2))), []);
}

// ---------------------------------------------------------------- walls, floors, gaps
{
  const wall = (w: number) => [box("b", 30, 20, 3), box("w", 30, w, 15, { op: "join", targets: ["b"], at: [0, 0, 3] })];
  finds("a wall of 0.3 mm is thinner than the nozzle", look(await made(wall(0.3))), ["fix wall 0.3"]);
  finds("one of 0.4 is a single line", look(await made(wall(0.4))), ["watch wall 0.4"]);
  finds("so is one of 0.7", look(await made(wall(0.7))), ["watch wall 0.7"]);
  finds("one of 0.8 is two lines", look(await made(wall(0.8))), []);
  finds("…which a 0.6 mm nozzle can't lay", look(await made(wall(0.8)), { nozzle: 0.6 }), ["watch wall 0.8"]);
  const f = wall(0.4), fix = look(await made(f)).of("wall")[0]?.fixes[0], m = fix && await mend(f, fix);
  check("…thickened to 0.8, it's two lines", !!m && !m.t.problems.length && !look(m.t).of("wall").length && near(m.t.volume("b"), 30 * 20 * 3 + 30 * 0.8 * 15, 1e-3), m ? `${m.t.problems.join("; ")} ${m.t.volume("b")} ${look(m.t).line}` : "no fix");
  finds("a sheet of 0.6 lying down is three layers: sound", look(await made([box("b", 30, 30, 0.6)])), []);
  finds("one of 0.4 is two", look(await made([box("b", 30, 30, 0.4)])), ["watch sheet 0.4"]);
  finds("one of 0.1 isn't one", look(await made([box("b", 30, 30, 0.1)])), ["fix sheet 0.1"]);
  finds("…and of 0.3 with 0.1 layers is three", look(await made([box("b", 30, 30, 0.3)]), { layer: 0.1 }), []);
}
{
  const slot = (w: number) => [box("b", 20, 20, 10), box("s", w, 30, 6, { op: "cut", targets: ["b"], at: [0, 0, 4] })];
  finds("a slot of 0.1 mm prints shut", look(await made(slot(0.1))), ["fix gap 0.1"]);
  finds("one of 0.25 stays open", look(await made(slot(0.25))), []);
  // a pin loose in its hole, both standing on the bed
  const loose = (g: number) => [box("b", 20, 20, 10), cylinder("h", 10, 14, { op: "cut", targets: ["b"], at: [0, 0, -2] }), cylinder("pin", 10 - 2 * g, 10)];
  finds("a pin 0.2 mm off its hole all round sticks to it", look(await made(loose(0.2))), ["watch fuse 0.2"]);
  finds("one 0.3 off comes free", look(await made(loose(0.3))), []);
  finds("on a 0.6 mm nozzle it needs 0.45", look(await made(loose(0.4)), { nozzle: 0.6, apart: 0.45 }), ["watch fuse 0.4"]);
  finds("two bodies in one place", look(await made([box("a", 20, 20, 10), box("b", 20, 20, 10, { at: [10, 0, 0] })])), ["watch overlap 2000"]);
  const f = [box("a", 20, 20, 10), box("b", 20, 20, 10, { at: [10, 0, 0] })], fix = look(await made(f)).of("overlap")[0]?.fixes[0], m = fix && await mend(f, fix);
  check("…joined, they're one of 6,000 mm³", !!m && !m.t.problems.length && m.t.r.bodies.length === 1 && near(m.t.volume("a"), 6000, 1e-6) && !look(m.t).of("overlap").length, m ? `${m.t.volume("a")} ${look(m.t).line}` : "no fix");
}

// ---------------------------------------------------------------- the bed, and standing on it
{
  finds("300 mm long on a 256 mm bed", look(await made([box("b", 300, 40, 20)])), ["fix bed 300"]);
  check("…it's told apart from one that's only too tall", look(await made([box("b", 40, 40, 300)])).of("bed")[0]?.title === "Taller than the printer");
  finds("one that fits only turned a quarter fits", look(await made([box("b", 40, 300, 20)]), { bed: [310, 210, 210] }), ["nice corner"]);
  finds("a post 5 × 5 and 100 tall wobbles", look(await made([box("b", 5, 5, 100)])), ["watch tall 100"]);
  finds("…50 tall, it doesn't", look(await made([box("b", 5, 5, 50)])), []);
  finds("a plate on a foot of 3% of it", look(await made([box("b", 10, 10, 10), box("top", 60, 60, 5, { op: "join", targets: ["b"], at: [0, 0, 10] })])), ["fix ledge 25", "watch foot 100"], 0.5);
  finds("400 mm long and flat may lift at its corners: worth knowing, nothing to fix", look(await made([box("b", 240, 40, 5)])), ["nice corner 240"], 0.05);
  finds("4 mm across: was it drawn in inches?", look(await made([box("b", 4, 3, 2)])), ["watch small 4"]);
  const f = [box("b", 4, 3, 2)], fix = look(await made(f)).of("small")[0]?.fixes[0], m = fix && await mend(f, fix);
  check("…made 25.4 times bigger", !!m && !m.t.problems.length && near(m.t.volume("b"), 24 * 25.4 ** 3, 1e-6), m ? String(m.t.volume("b")) : "no fix");
}

// ---------------------------------------------------------------- a solid that holds together
{
  const t = await made([box("a", 10, 10, 10), box("b", 10, 10, 10, { op: "join", targets: ["a"], at: [10, 10, 0] })]), l = look(t);
  check("two blocks joined along one edge only just touch", l.of("touching").length === 1 && l.of("touching")[0].level === "fix" && l.of("touching")[0].at?.every((x, k) => Math.abs(x - [5, 5, 5][k]) < 1e-6), l.line);
  const open = look(await made([box("b", 10, 10, 10)]), {}, { solid: [{ id: "b", open: true, invalid: false, touching: [] }] });
  check("one with a gap in it isn't a solid", open.of("solid").length === 1 && !open.passed.some((p) => p.key === "solid"), open.line);
  const blind = look(await made([box("b", 10, 10, 10)]), {}, { solid: null, thin: null, spots: null });
  check("what couldn't be looked at isn't said to be fine", !blind.passed.some((p) => ["solid", "walls", "gaps", "hangs", "details"].includes(p.key)), blind.passed.map((p) => p.key).join());
}

// ---------------------------------------------------------------- words, and loads
{
  const b = await made([box("b", 40, 30, 20)]), T = (o: object) => ({ texts: [{ id: "t", name: "Label", size: 8, depth: 0.6, op: "cut", ...o }] });
  finds("letters 8 mm tall and 0.6 deep read well", look(b, {}, T({})), []);
  finds("0.2 deep, they're one layer", look(b, {}, T({ depth: 0.2 })), ["watch textDepth"]);
  finds("2 mm tall, the strokes are thinner than a line", look(b, {}, T({ size: 2 })), ["watch textSize"]);
  const f = [{ id: "t", name: "Label", type: "text", depth: "0.2", op: "cut" }], s = stepsFor(look(b, {}, T({ depth: 0.2 })).of("textDepth")[0].fixes[0], { features: f as any, bodyName: (x) => x, filletsOn: () => [], downAt: () => [0, 0, -1] });
  check("…made 0.6 deep, by changing the step that's there", s?.add.length === 0 && (s.change[0] as any)?.depth === "0.6mm", J(s));
  const load = (fit: "along" | "angle" | "across") => ({ loads: [{ body: "b", name: "Pull on b", at: [0, 0, 20] as any, fit, why: "" }] });
  finds("a pull along the layers is fine", look(b, {}, load("along")), []);
  finds("across them it's weak", look(b, {}, load("across")), ["fix load"]);
}

// ---------------------------------------------------------------- the list itself
{
  const t = await made([...slab("b", [[0, 0], [20, 0], [20, 25], [40, 25], [40, 30], [0, 30]], 20), cylinder("h", 1.5, 40, { op: "cut", targets: ["b"], at: [10, -10, -2] })]), l = look(t);
  check("the worst comes first", l.found.length >= 2 && l.found[0].level === "fix" && l.found.findIndex((f) => f.level === "watch") > 0, l.line);
  check("what there is to do, in a few words", verdict(l.found) === "1 thing to fix first" && verdict(l.of("tiny")) === "Prints, with one thing to know" && verdict([]) === "Ready to print", verdict(l.found));
  const left = [leaveIt(l.of("ledge")[0])], open = l.found.filter((f) => !isLeft(f, left));
  check("one left as it is drops off the list", open.length === l.found.length - 1 && !open.some((f) => f.kind === "ledge"), J(left));
  const moved = look(await made([...slab("b", [[0, 0], [20, 0], [20, 25], [41, 25], [41, 30], [0, 30]], 20)]));
  check("…and stays off when the part changes a little", isLeft(moved.of("ledge")[0], left), J([moved.of("ledge")[0]?.at, left]));
  const much = look(await made([...slab("b", [[0, 0], [20, 0], [20, 25], [60, 25], [60, 30], [0, 30]], 20)]));
  check("…but not when it's twice as bad", !isLeft(much.of("ledge")[0], left));
}

// ---------------------------------------------------------------- which way up
{
  // the shelf on its back: nothing hangs
  const t = await made(slab("b", [[0, 0], [20, 0], [20, 25], [53, 25], [53, 30], [0, 30]], 20)), now = look(t), back = look(t, {}, {}, [0, 1, 0]);
  finds("turned onto its back, the shelf has the bed under it", back, []);
  check("…and that's what it clears", cleared(now.found, back.found).map((f) => f.kind).join() === "ledge" && trouble(back.found) < trouble(now.found));
  check("…it's among the ways suggested", suggest(t.r.bodies as any, 45, 5).slice(0, 5).some((s) => look(t, {}, {}, s.down).found.every((f) => f.level === "nice")));
  check("each way has a name anyone knows", wayName([0, 1, 0]).turn === "Lay it on its back" && wayName([0, 0, 1]).turn === "Turn it upside down" && wayName([1, 0, 0], true).turn === "Lay it all on its right side" && wayName([0, 0, -1]).now === "As it is now");
  check("a list reads as people say it", listOf([1]) === "1" && listOf([1, 3]) === "1 and 3" && listOf([1, 3, 4]) === "1, 3 and 4");
  const left = now.of("ledge"); check("what's been left alone stays so, whichever way up", stillOpen(now.found, left).every((f) => f.kind !== "ledge"));
}
check("(the rules it's all held to: a 0.4 mm nozzle, 0.2 mm layers, 45°, 10 mm bridges)", RULES.nozzle === 0.4 && RULES.apart === 0.3);
