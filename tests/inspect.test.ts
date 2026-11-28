// The Inspect tools, held to answers worked out by hand: Mass & Size, Measure, Overlaps, Print-in-place gaps,
// Section, Thin walls & details, Print Check and Avoid supports.
import { build, check, box, cylinder, near, XY } from "./lib";
import { analyze } from "../src/view/print";
import { gapLimit, measureThin } from "../src/view/thin";
import { sliceMesh } from "../src/view/section";

const PI = Math.PI;
const prim = (id: string, shape: string, params: Record<string, string>, at = [0, 0, 0], op = "new", targets: string[] = []) =>
  ({ id, name: id, type: "primitive", shape, params, plane: XY, offset: at.map(String), rotate: "0", centered: false, op, targets });
const J = (x: any) => JSON.stringify(x, (_k, v) => (typeof v === "number" ? +v.toFixed(3) : v));
const mesh = (t: any, id: string) => t.r.bodies.find((b: any) => b.id === id)!;
const surface = (m: any) => analyze([m], [0, 0, -1], 45).totalArea;

// ---------------------------------------------------------------- Thin walls & details
{
  // flat plates: 0.3 is under a 0.4 mm line, 0.4 and 0.6 are one line, 0.8 is two lines (not "one line wide":
  // until v0.26.1 a wall of exactly two lines was shaded as fragile), 1.0 is fine
  const t = await build([0.3, 0.4, 0.6, 0.8, 1.0].map((w, i) => box(`p${i}`, 20, w, 20, { at: [0, i * 10, 0] })));
  const r = [0, 1, 2, 3, 4].map((i) => measureThin([mesh(t, `p${i}`)], 0.4).area);
  check("a 0.3 mm plate is too thin for a 0.4 mm nozzle", near(r[0].tooThin, 800, 0.01) && r[0].oneLine === 0, J(r[0]));
  check("a 0.4 mm plate is one line wide, not too thin", r[1].tooThin === 0 && near(r[1].oneLine, 800, 0.01), J(r[1]));
  check("a 0.6 mm plate is one line wide", r[2].tooThin === 0 && near(r[2].oneLine, 800, 0.01), J(r[2]));
  check("a 0.8 mm plate is two lines: nothing to report", r[3].tooThin === 0 && r[3].oneLine === 0, J(r[3]));
  check("a 1 mm plate is fine", r[4].tooThin + r[4].oneLine + r[4].narrowGap === 0, J(r[4]));
  check("a 0.8 mm plate on a 0.6 mm nozzle is one line wide", near(measureThin([mesh(t, "p3")], 0.6).area.oneLine, 800, 0.01));
}
{
  // round walls: the facets of a tube lie inside its outer face and outside its bore, so the wall measures thin by
  // the mesh's sag unless it's put back on the true surface — at any size
  for (const [d, w, want] of [[20, 0.8, "ok"], [20, 0.4, "one"], [20, 0.39, "thin"], [200, 0.8, "ok"], [200, 0.795, "ok"], [200, 0.78, "one"], [6, 0.8, "ok"], [20, 1.2, "ok"]] as [number, number, string][]) {
    const t = await build([prim("t", "tube", { diameter: String(d), inner: String(d - 2 * w), height: "20" })]);
    const m = mesh(t, "t"), a = measureThin([m], 0.4).area, wall = 2 * PI * (d - w) * 20;
    const got = a.tooThin > wall * 0.5 ? "thin" : a.oneLine > wall * 0.5 ? "one" : a.tooThin + a.oneLine < 0.05 ? "ok" : "mixed";
    check(`a Ø${d} tube with a ${w} mm wall: ${want === "ok" ? "nothing to report" : want === "one" ? "one line wide" : "too thin"}`, got === want, J(a));
  }
}
{
  // a shelled cup with 0.8 mm walls (two lines): clean
  const t = await build([box("b", 40, 40, 20), { id: "sh", name: "Shell", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, 20], n: [0, 0, 1] }], thickness: "0.8" }]);
  const a = measureThin([mesh(t, "b")], 0.4).area;
  check("a cup shelled to 0.8 mm is two lines everywhere", !t.problems.length && a.tooThin + a.oneLine + a.narrowGap < 0.05, J(a) + t.problems.join(";"));
}
{
  // sharp edges aren't thin walls: a thread's crests, and a 45° wedge
  const t = await build([cylinder("b", 8, 20), { id: "th", name: "th", type: "thread", face: { body: "b", p: [4, 0, 10] }, spec: { standard: "ISO", label: "M8x1.25", clearance: "0.15" }, full: true, length: "10", offset: "0", chamfer: false }]);
  const a = measureThin([mesh(t, "b")], 0.4).area;
  // (60 mm² too thin and 193 mm² "one line wide" until v0.26.1, on every threaded part; a few mm² allows for how a
  // comparison kernel meshes the run-out)
  check("an M8 thread's crests aren't walls too thin to print", !t.problems.length && a.tooThin < 3 && a.oneLine < 3, J(a) + t.problems.join(";"));
  const w = await build([box("w", 20, 20, 10), { id: "ch", name: "ch", type: "chamfer", edges: [{ body: "w", p: [10, 0, 10] }], faces: [], bodies: [], pickMode: "edges", distance: "9.99mm" }]);
  const aw = measureThin([mesh(w, "w")], 0.4).area;
  check("a wedge's sharp edge isn't a thin wall", !w.problems.length && aw.tooThin + aw.oneLine < 0.05, J(aw) + w.problems.join(";"));
}
{
  // gaps: a Ø9.5 pin in a Ø10 hole stands 0.25 mm off the wall — printable on a 0.4 mm nozzle (it fuses under about
  // half a line), too close on a 0.6. A Ø9.8 pin (0.1 mm) fuses on any nozzle.
  const plate = (pin: number) => [box("p", 30, 30, 10), cylinder("h", 10, 10, { op: "cut", targets: ["p"] }), cylinder("pin", pin, 10)];
  const t = await build(plate(9.5)), ms = [mesh(t, "p"), mesh(t, "pin")];
  const g4 = measureThin(ms, 0.4).area, g6 = measureThin(ms, 0.6).area;
  check("gap limit is half a line, and never under 0.2 mm", gapLimit(0.25) === 0.2 && gapLimit(0.4) === 0.2 && gapLimit(0.6) === 0.3 && gapLimit(0.8) === 0.4);
  check("a 0.25 mm gap round a pin prints on a 0.4 mm nozzle", g4.narrowGap < 0.05, J(g4));
  const both = PI * 10 * 10 + PI * 9.5 * 10;
  check("…and is too close for a 0.6 mm nozzle, on both faces", near(g6.narrowGap, both, 0.03), `${g6.narrowGap.toFixed(1)} vs ${both.toFixed(1)}`);
  const t2 = await build(plate(9.8)), g = measureThin([mesh(t2, "p"), mesh(t2, "pin")], 0.4).area;
  check("a 0.1 mm gap fuses on a 0.4 mm nozzle", g.narrowGap > 500 && g.tooThin + g.oneLine === 0, J(g));
  // a plain block and rod have nothing to report
  const s = await build([box("b", 20, 30, 10), cylinder("c", 10, 20, { at: [40, 0, 0] })]);
  const a = measureThin([mesh(s, "b"), mesh(s, "c")], 0.4).area;
  check("a solid block and a rod: nothing to report", a.tooThin + a.oneLine + a.narrowGap === 0, J(a));
  void surface;
}

// ---------------------------------------------------------------- Mass & Size
{
  const t = await build([box("b", 20, 30, 10), cylinder("c", 10, 20, { at: [40, 0, 0] })]);
  const b = t.eng.properties(["b"], 1.24), c = t.eng.properties(["c"], 1.24), both = t.eng.properties(["b", "c"], 1.24);
  check("a 20 × 30 × 10 block: 6 cm³, 22 cm² of surface, 7.44 g of PLA, centred 5 mm up", near(b.volume, 6000) && near(b.area, 2200) && near(b.mass, 7.44) && Math.hypot(b.centerOfMass[0], b.centerOfMass[1], b.centerOfMass[2] - 5) < 1e-3, J(b));
  check("a Ø10 × 20 rod: π·5²·20 mm³ and 2π·5·20 + 2π·5² mm²", near(c.volume, PI * 25 * 20) && near(c.area, 2 * PI * 5 * 20 + 2 * PI * 25), J(c));
  const cx = (40 * PI * 500) / (6000 + PI * 500);
  check("both: volumes add, the centre of mass weighs each by its volume, the box takes in both", near(both.volume, 6000 + PI * 500) && Math.abs(both.centerOfMass[0] - cx) < 0.01 && J(both.bbox) === J([[-10, -15, 0], [45, 15, 20]]), J(both));
}

// ---------------------------------------------------------------- Measure
{
  const { between, deltaOf } = await import("../src/core/measure");
  const { trimNum } = await import("../src/core/expr");
  // a plate with two Ø6 holes 30 apart in X and 20 in Y, and a block standing 25 mm off it
  const hole = (id: string, x: number, y: number) => cylinder(id, 6, 10, { at: [x, y, 0], op: "cut", targets: ["p"] });
  const t = await build([box("p", 80, 60, 10), hole("h1", -15, -10), hole("h2", 15, 10), box("q", 10, 10, 30, { at: [70, 0, 0] })]);
  const eng = t.eng, P = t.shape("p") as any;
  const faces = P.faces.map((_: any, i: number) => eng.faceInfo("p", i)), edges = P.edges.map((_: any, i: number) => eng.edgeInfo("p", i));
  const bores = faces.map((f: any, i: number) => ({ f, i })).filter((x: any) => x.f.type === "CYLINDRE");
  check("two bores found, each Ø6", bores.length === 2 && bores.every((x: any) => near(x.f.radius * 2, 6)), J(bores.map((x: any) => x.f.radius)));
  const bb = between({ f: bores[0].f }, { f: bores[1].f });
  check("two holes: center to center is 36.06 mm, 30 along X and 20 along Y", !!bb.centers && near(bb.centers.distance, Math.hypot(30, 20)) && near(Math.abs(bb.centers.delta[0]), 30) && near(Math.abs(bb.centers.delta[1]), 20) && bb.centers.delta[2] === 0, J(bb));
  const rims = edges.map((e: any, i: number) => ({ e, i })).filter((x: any) => x.e.type === "CIRCLE" && Math.abs(x.e.center[2] - 10) < 1e-6);
  const br = between({ e: rims[0].e }, { e: rims[1].e });
  check("their rims: the same center to center", rims.length === 2 && !!br.centers && near(br.centers.distance, Math.hypot(30, 20)), J(br));
  // a bore and the other hole's bottom rim: still measured square to the axis (not rim centre to wherever the bore's origin is)
  const low = edges.find((e: any) => e.type === "CIRCLE" && Math.abs(e.center[2]) < 1e-6 && Math.hypot(e.center[0] - bores[0].f.origin[0], e.center[1] - bores[0].f.origin[1]) > 1)!;
  const bm = between({ f: bores[0].f }, { e: low });
  check("a bore and the other hole's rim: 36.06 mm, whatever height the rim is at", !!bm.centers && near(bm.centers.distance, Math.hypot(30, 20)), J(bm));
  // shortest distance, and where it is
  const top = faces.findIndex((f: any) => f.type === "PLANE" && f.normal[2] > 0.99), side = faces.findIndex((f: any) => f.type === "PLANE" && f.normal[0] > 0.99);
  const m = eng.measure({ kind: "body", body: "p" }, { kind: "body", body: "q" })!;
  check("plate to block: 25 mm apart", near(m.distance, 25), J(m));
  check("…measured between a point on each, straight along X", !!m.pa && !!m.pb && near(Math.hypot(...deltaOf(m.pa!, m.pb!)), 25) && near(deltaOf(m.pa!, m.pb!)[0], 25) && deltaOf(m.pa!, m.pb!)[2] === 0, J(m));
  check("the bores are 30.06 mm apart wall to wall", near(eng.measure({ kind: "face", body: "p", index: bores[0].i }, { kind: "face", body: "p", index: bores[1].i })!.distance, Math.hypot(30, 20) - 6));
  // angles
  check("top and side faces: 90°", near(between({ f: faces[top] }, { f: faces[side] }).angle!.deg, 90) && between({ f: faces[top] }, { f: faces[side] }).angle!.of === "faces");
  const lines = edges.filter((e: any) => e.type === "LINE");
  const ex = lines.find((e: any) => Math.abs(e.end[0] - e.start[0]) > 1)!, ey = lines.find((e: any) => Math.abs(e.end[1] - e.start[1]) > 1)!, ez = lines.find((e: any) => Math.abs(e.end[2] - e.start[2]) > 1)!;
  check("two straight edges square to each other: 90°; an edge with itself: 0°", near(between({ e: ex }, { e: ey }).angle!.deg, 90) && between({ e: ex }, { e: ex }).angle!.deg < 1e-6);
  check("an upright edge and the top face: 90°; a level edge and the top face: 0°", near(between({ e: ez }, { f: faces[top] }).angle!.deg, 90) && Math.abs(between({ f: faces[top] }, { e: ex }).angle!.deg) < 1e-6);
  check("a flat face and a bore: no centers, no angle", !between({ f: faces[top] }, { f: bores[0].f }).centers && !between({ f: faces[top] }, { f: bores[0].f }).angle);
  check('a hair under zero reads "0", never "-0"', trimNum(-1e-9, 2) === "0" && trimNum(-0.004, 2) === "0" && trimNum(-0.006, 2) === "-0.01" && trimNum(12.5, 2) === "12.5");
}

// ---------------------------------------------------------------- Overlaps and Print-in-place gaps
{
  // a overlaps b by 5 × 20 × 20; a and c touch on one face; d stands apart
  const t = await build([box("a", 20, 20, 20), box("b", 20, 20, 20, { at: [15, 0, 0] }), box("c", 20, 20, 20, { at: [-20, 0, 0] }), box("d", 10, 10, 10, { at: [0, 40, 0] })]);
  const o = t.eng.interference(["a", "b", "c", "d"]);
  check("overlaps: only a ∩ b, 2000 mm³ (touching isn't overlapping)", o.length === 1 && o[0].a === "a" && o[0].b === "b" && near(o[0].volume, 2000), J(o));
  const g = t.eng.clearance(["a", "b", "c", "d"], 0.3);
  const ab = g.find((r: any) => r.a === "a" && r.b === "b"), ac = g.find((r: any) => r.a === "a" && r.b === "c");
  check("gaps: a and b overlap, a and c touch, d is clear of all", g.length === 2 && !!ab?.overlap && !!ac && !ac.overlap && ac.distance < 1e-6, J(g.map((r: any) => [r.a, r.b, r.distance, r.overlap])));
  // (five faces of each were marked until v0.26.1: the four round the shared face meet the other body along its rim)
  check("touching boxes: one face of each is marked, the two that lie against each other", ac!.facesA.length === 1 && ac!.facesB.length === 1 && t.eng.faceInfo("a", ac!.facesA[0])!.normal![0] < -0.99 && t.eng.faceInfo("c", ac!.facesB[0])!.normal![0] > 0.99, J([ac!.facesA, ac!.facesB]));
}
{
  // a Ø9.5 pin in a Ø10 hole: 0.25 mm all round
  const t = await build([box("p", 30, 30, 10), cylinder("h", 10, 10, { op: "cut", targets: ["p"] }), cylinder("pin", 9.5, 10)]);
  const at = (gap: number) => t.eng.clearance(["p", "pin"], gap);
  check("a 0.25 mm gap passes at 0.2 mm", at(0.2).length === 0);
  const r = at(0.3);
  check("…and is found at 0.3 mm: 0.25 mm apart, the bore and the pin's side marked", r.length === 1 && near(r[0].distance, 0.25, 0.01) && !r[0].overlap && r[0].facesA.length === 1 && r[0].facesB.length === 1
    && t.eng.faceInfo("p", r[0].facesA[0])!.type === "CYLINDRE" && t.eng.faceInfo("pin", r[0].facesB[0])!.type === "CYLINDRE", J(r));
  check("no overlap between the pin and its hole", t.eng.interference(["p", "pin"]).length === 0);
}

// ---------------------------------------------------------------- Section
{
  const t = await build([box("b", 20, 30, 10), prim("t", "tube", { diameter: "20", inner: "10", height: "20" }, [50, 0, 0]), prim("s", "sphere", { diameter: "20" }, [100, 0, 0])]);
  const b = mesh(t, "b"), tube = mesh(t, "t"), ball = mesh(t, "s");
  check("a block cut level: 20 × 30", near(sliceMesh(b, [0, 0, 1], 5)!.area, 600, 1e-4));
  check("…through its middle upright: 30 × 10, and 20 × 10 the other way", near(sliceMesh(b, [1, 0, 0], 0)!.area, 300, 1e-4) && near(sliceMesh(b, [0, 1, 0], 0)!.area, 200, 1e-4));
  check("…on a face of the block, as the slider starts on a part's edge: all or nothing, never half", [0, 600].some((a) => near(sliceMesh(b, [0, 0, 1], 0)?.area ?? 0, a, 1e-3)) && (sliceMesh(b, [0, 0, 1], 10.5)?.area ?? 0) === 0);
  // (the cut is of the drawn mesh, whose round faces are chords: a little under the true area)
  const ring = sliceMesh(tube, [0, 0, 1], 10)!.area, exact = PI * (100 - 25);
  check("a tube cut across: a ring with its hole taken out, within 1% of π(R² − r²)", ring < exact + 1e-6 && ring > exact * 0.99, `${ring} vs ${exact}`);
  check("…cut along its axis, through the bore: two walls of 5 × 20", near(sliceMesh(tube, [0, 1, 0], 0)!.area, 200, 5e-3));
  const disc = sliceMesh(ball, [0, 0, 1], 10)!.area;
  check("a ball cut through its middle: within 1% of πr²", disc < PI * 100 + 1e-6 && disc > PI * 100 * 0.99, `${disc}`);
}

// ---------------------------------------------------------------- Print Check and Avoid supports
{
  // a T: a 10 × 10 × 20 stem under a 30 × 10 × 5 cap — a 10 × 10 ledge each side
  const t = await build([box("s", 10, 10, 20), box("cap", 30, 10, 5, { at: [0, 0, 20], op: "join", targets: ["s"] })]);
  const m = mesh(t, "s"), p = analyze([m], [0, 0, -1], 45);
  check("a T as modelled: 200 mm² overhangs, 100 mm² on the bed, 25 mm tall", near(p.overhangArea, 200) && near(p.contactArea, 100) && near(p.height, 25), J(p));
  check("its footprint reads X × Y, as Mass & Size does (30 × 10)", near(p.footprint[0], 30) && near(p.footprint[1], 10), J(p.footprint));
  check("a flat ceiling overhangs whatever the printer manages", near(analyze([m], [0, 0, -1], 75).overhangArea, 200));
  const up = analyze([m], [0, 0, 1], 45);
  check("upside down: nothing overhangs, the cap's 300 mm² on the bed", up.overhangArea < 1e-6 && near(up.contactArea, 300), J(up));
  const ledges = t.eng.printIssues(["s"], 45).filter((i: any) => i.kind === "ledge");
  check("Avoid supports finds the same two ledges, 100 mm² each", ledges.length === 2 && ledges.every((i: any) => near(i.area, 100) && i.fix?.kind === "fill"), J(ledges.map((i: any) => [i.kind, i.area])));
}
{
  // the angle is measured from straight up: a 45° chamfer under an overhang is fine at 45°, flagged at 40°; a 60°
  // slope (30° off level) needs a printer that manages 60°
  const wedge = (dist2: string) => [box("w", 20, 20, 20), box("cap", 40, 20, 10, { at: [0, 0, 20], op: "join", targets: ["w"] })];
  const t = await build(wedge(""));
  const sides = t.eng.printIssues(["w"], 45).filter((i: any) => i.kind === "ledge");
  const fill = { id: "fx", name: "Fill", type: "chamfer", edges: sides.flatMap((i: any) => i.fix.edges), faces: [], bodies: [], pickMode: "edges", distance: "9.9mm" };
  const t2 = await build([...wedge(""), fill]);
  const m = mesh(t2, "w");
  const at = (a: number) => analyze([m], [0, 0, -1], a).overhangArea;
  const slope = 2 * 9.9 * Math.SQRT2 * 20, lip = 2 * 0.1 * 20;
  check("a 45° fill under a ledge: fine at 45° and 60° (only the 0.1 mm lip left)", !t2.problems.length && near(at(45), lip, 0.05) && near(at(60), lip, 0.05), `${at(45)} ${at(60)} ${t2.problems.join(";")}`);
  check("…and counted on a printer that only manages 40°", near(at(40), slope + lip, 0.01), `${at(40)} vs ${slope + lip}`);
}
{
  // a ball on the bed: its underside overhangs, up to where it stands at the printer's limit — 2πr²(1 − cos 45°)
  const t = await build([prim("s", "sphere", { diameter: "20" })]);
  const p = analyze([mesh(t, "s")], [0, 0, -1], 45), cap = 2 * PI * 100 * (1 - Math.SQRT1_2);
  check("a ball's underside overhangs: about 2πr²(1 − cos 45°), nothing on the bed", near(p.overhangArea, cap, 0.03) && p.contactArea < 1, `${p.overhangArea} vs ${cap}`);
  const c = t.eng.printIssues(["s"], 45).filter((i: any) => i.kind === "curved");
  // (Avoid supports said "Nothing needs support" of a ball until v0.26.1, while Print Check counted its underside)
  check("Avoid supports lists it too, as something to turn: about the same area", c.length === 1 && c[0].fix?.kind === "orient" && c[0].area > cap * 0.5 && c[0].area < cap * 1.6, J(c.map((i: any) => [i.kind, i.area])));
  // a cone standing on its base, and a dome: nothing underneath
  const d = await build([prim("s", "sphere", { diameter: "20" }), box("cut", 30, 30, 10, { op: "cut", targets: ["s"] })]);
  const dome = d.eng.printIssues(["s"], 45).filter((i: any) => i.kind === "curved");
  check("a dome sitting on its flat: no curved underside", !d.problems.length && dome.length === 0, J(dome) + d.problems.join(";"));
}
{
  // sideways holes get a teardrop; a hole drilled straight down doesn't
  const hole = (id: string, x: number, dia: number, plane: any) => ({ id, name: id, type: "hole", plane, points: [["0", "0"]], kind: "simple", fit: "exact", diameter: String(dia), depth: "8", through: true, flat: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, targets: [] });
  const t = await build([box("b", 60, 20, 20), hole("h1", -15, 8, { origin: [-15, -10, 10], xDir: [1, 0, 0], normal: [0, -1, 0] }), hole("h2", 15, 8, { origin: [15, 0, 20], xDir: [1, 0, 0], normal: [0, 0, 1] })]);
  const h = t.eng.printIssues(["b"], 45).filter((i: any) => i.kind === "hole");
  check("a sideways Ø8 hole is listed with a teardrop; the one drilled from the top isn't", !t.problems.length && h.length === 1 && near(h[0].size, 8) && h[0].fix?.kind === "teardrop" && Math.abs(h[0].point[0] + 15) < 0.01, J(h) + t.problems.join(";"));
}
