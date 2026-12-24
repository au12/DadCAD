// Edge cases a beta tester found by feeding odd values in: each should give a clear message, never a crash,
// a hang, or a silently wrong part
import { build, check, box, cylinder, K } from "./lib";
import { evaluate, paramCtx } from "../src/core/expr";
import { parsePath, parseSVG, parseDXF, toSVG, toDXF } from "../src/io/vector";

const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] };
const P = (shape: string, params: Record<string, string>, extra: any = {}) =>
  ({ id: "b", name: "b", type: "primitive", shape, params, plane: XY, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [], ...extra });
const valid = (s: any) => { try { return s.isValid() && s.volume() > 0; } catch { return false; } };
const errOf = (t: any, id: string) => t.r.status.find((s: any) => s.id === id)?.error ?? "";
const timed = async (f: () => Promise<any>) => { const t0 = Date.now(); const r = await f(); return { r, ms: Date.now() - t0 }; };

// ---- numbers
check("1e-6 is a millionth", Math.abs(evaluate("1e-6") - 1e-6) < 1e-12);
check("2.5E+3 reads as 2500", evaluate("2.5E+3") === 2500);
check("1.2.3 is refused", (() => { try { evaluate("1.2.3"); return false; } catch { return true; } })());
check("inch part: 2 + 1mm is 2 in + 1 mm", Math.abs(evaluate("2 + 1mm", { units: "in" }) - 51.8) < 1e-9);
check("1in*2 works like 2*1in", Math.abs(evaluate("1in*2") - 50.8) < 1e-9);
check("constructor isn't a name", (() => { try { evaluate("constructor"); return false; } catch (e: any) { return /Unknown name/.test(e.message); } })());
check("deep brackets give a message, not a stack overflow", (() => { try { evaluate("(".repeat(5000) + "1" + ")".repeat(5000)); return false; } catch (e: any) { return /brackets/.test(e.message); } })());
{
  const c = paramCtx([{ name: "p", expr: "q*2" }, { name: "q", expr: "5" }, { name: "w", expr: "2" }, { name: "pi", expr: "20" }], "in");
  check("a variable can use one defined below it", Math.abs(evaluate("p", c) - 254) < 1e-9);
  check("inch part: w + 1 with w = 2 is 3 in", Math.abs(evaluate("w + 1", c) - 76.2) < 1e-6);
  check("a variable called pi wins over the constant", Math.abs(evaluate("pi", c) - 508) < 1e-9);
  const loop = paramCtx([{ name: "a", expr: "b" }, { name: "b", expr: "a" }], "mm");
  check("variables going round in a circle say so", /circle/.test(loop.errors.a ?? ""));
}

// ---- parsers
{
  const { ms } = await timed(async () => parseSVG('<svg width="10mm" height="10mm" viewBox="0 0 10 10"><path d="M0 0 L10 0 L10 10 Z 5"/></svg>'));
  check("a number after Z doesn't hang the SVG reader", ms < 1000);
  check("Z Z Z 1 2 finishes", parsePath("M0 0 Z Z Z 1 2").length >= 0);
  let ok = true; try { parsePath("M0 0 A 10 10 0"); parsePath("M0 0 A 10 10 0 1"); } catch { ok = false; }
  check("an arc cut short is dropped, not a crash", ok);
  ok = true; try { parseSVG('<svg width="10mm" height="10mm">' + "<g>".repeat(20000) + '<path d="M0 0 L1 1"/>' + "</g>".repeat(20000) + "</svg>"); } catch { ok = false; }
  check("20 000 nested groups don't overflow the stack", ok);
  ok = true; try { toSVG([{ k: "bez", b: [] } as any]); toDXF([{ k: "bez", b: [] } as any]); } catch { ok = false; }
  check("an empty curve exports as nothing", ok);
  const dxf = (body: string) => `0\nSECTION\n2\nENTITIES\n${body}0\nENDSEC\n0\nEOF\n`;
  ok = true; try { parseDXF(dxf("0\nELLIPSE\n10\n0\n20\n0\n11\n5\n21\n0\n40\n0.5\n41\n0\n42\n1e9\n")); } catch { ok = false; }
  check("a DXF ellipse with a silly end angle is skipped", ok);
  ok = true; try { parseDXF(dxf("0\nSPLINE\n71\n-1\n10\n0\n20\n0\n10\n1\n20\n1\n40\n0\n40\n1\n")); } catch { ok = false; }
  check("a DXF spline with degree -1 is skipped", ok);
  const selfIns = "0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nB\n10\n0\n20\n0\n" + "0\nLINE\n10\n0\n20\n0\n11\n1\n21\n1\n" + "0\nINSERT\n2\nB\n10\n1\n20\n0\n".repeat(6) + "0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nB\n10\n0\n20\n0\n0\nENDSEC\n0\nEOF\n";
  const { r: d, ms: dms } = await timed(async () => { try { return parseDXF(selfIns); } catch (e) { return e; } });
  check("a DXF block that inserts itself stops quickly", dms < 2000 && !(d instanceof Error), `${dms} ms`);
}

// ---- primitives: odd sizes are refused with a plain message
for (const [shape, params, want] of [
  ["cylinder", { diameter: "0", height: "10" }, /diameter.*more than zero/],
  ["cylinder", { diameter: "10", height: "-10" }, /height can't be negative/],
  ["sphere", { diameter: "0" }, /diameter/],
  ["tube", { diameter: "10", inner: "5", height: "0" }, /height/],
  ["prism", { diameter: "20", sides: "6", height: "0" }, /height/],
  ["prism", { diameter: "20", sides: "100000", height: "10" }, /3 to 200 sides/],
  ["prism", { diameter: "20", sides: "0", height: "10" }, /sides/],
  ["torus", { diameter: "30", tube: "0" }, /tube diameter/],
  ["wedge", { width: "20", depth: "20", height: "0" }, /height/],
  ["cone", { diameter: "-10", top: "0", height: "10" }, /negative/],
  ["sphere", { diameter: "1e6" }, /10 m/],
  ["tube", { diameter: "10", inner: "9.9999999", height: "10" }, /smaller/],
] as const) {
  const { r: t, ms } = await timed(() => build([P(shape, params as any)]));
  check(`${shape} ${JSON.stringify(params)} → "${errOf(t, "b")}"`, want.test(errOf(t, "b")) && ms < 5000, `${ms} ms`);
}
{
  const t = await build([P("tube", { diameter: "10", inner: "0", height: "10" })]);
  check("a tube with no hole is a cylinder", !t.problems.length && Math.abs(t.volume("b") - Math.PI * 25 * 10) < 1);
}

// ---- shell: a rounded box (the everyday enclosure) really hollows, or says it can't
for (const [rad, th] of [["1", "2"], ["3", "2"], ["1", "1"]]) {
  const t = await build([box("b", 40, 40, 20), { id: "fl", name: "fl", type: "fillet", edges: [], faces: [], bodies: ["b"], radius: rad },
    { id: "sh", name: "sh", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, 20] }], thickness: th }]);
  const s = t.shape("b")!;
  const v = t.volume("b");
  // (OpenCascade, when the tests run on it, has none of its own right for the last one, and says so)
  const cant = K.name !== "wasmlib" && /Couldn't hollow/.test(errOf(t, "sh"));
  check(`shell a box rounded r${rad} with a ${th} mm wall: hollow and sound`, cant || (!errOf(t, "sh") && v < 20000 && valid(s)), `vol ${v} err ${errOf(t, "sh")}`);
}
{
  const all = [[0, 0, 10], [0, 0, 0], [20, 0, 5], [-20, 0, 5], [0, 10, 5], [0, -10, 5]].map((p) => ({ body: "b", p }));
  const t = await build([box("b", 40, 20, 10), { id: "sh", name: "sh", type: "shell", body: "b", faces: all, thickness: "2" }]);
  check("shell with every face open says so", /every face/.test(errOf(t, "sh")), errOf(t, "sh"));
  const t2 = await build([box("b", 40, 20, 10), { id: "sh", name: "sh", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, 10] }], thickness: "1e6" }]);
  check("shell thicker than the part says so", /thick/.test(errOf(t2, "sh")), errOf(t2, "sh"));
  const t3 = await build([box("b", 40, 20, 10), { id: "sh", name: "sh", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, 10] }], thickness: "-2" }]);
  check("negative shell thickness is refused", /more than zero/.test(errOf(t3, "sh")), errOf(t3, "sh"));
}

// ---- threading a hollow shaft keeps its bore
{
  const thr = { id: "th", name: "th", type: "thread", face: { body: "b", p: [3, 0, 10] }, spec: { standard: "ISO", label: "M6x1", clearance: "0.15" }, full: true, length: "10", offset: "0", chamfer: false };
  const t = await build([P("tube", { diameter: "6", inner: "3", height: "20" }), thr]);
  const s = t.shape("b")!;
  const bore = s.faces.some((f: any) => { if (f.geomType !== "CYLINDRE") return false; const bb = f.exactBbox(); return Math.abs(bb[1][0] - bb[0][0] - 3) < 0.05; });
  check("a threaded tube keeps its bore", !t.problems.length && bore, t.problems.join(";"));
}

// ---- whole bodies taken away: say so
{
  const t = await build([box("b", 10, 10, 10), P("box", { width: "20", depth: "20", height: "20" }, { id: "c", op: "cut", targets: ["b"], offset: ["0", "0", "-5"] })]);
  const st = t.r.status.find((s: any) => s.id === "c");
  check("a cut that takes the whole body away warns", !!st?.warning && /whole|gone|nothing/i.test(st.warning), JSON.stringify(st));
}

// ---- revolve by 0, gears with silly values
{
  const sk = { id: "s", name: "s", type: "sketch", plane: { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] }, points: [{ id: "a", x: 5, y: 0 }, { id: "b2", x: 10, y: 0 }, { id: "c", x: 10, y: 10 }, { id: "d", x: 5, y: 10 }], entities: [{ id: "l1", kind: "line", p1: "a", p2: "b2" }, { id: "l2", kind: "line", p1: "b2", p2: "c" }, { id: "l3", kind: "line", p1: "c", p2: "d" }, { id: "l4", kind: "line", p1: "d", p2: "a" }], constraints: [] };
  const t = await build([sk, { id: "r", name: "r", type: "revolve", profile: { sketch: "s", seeds: "all" }, axis: "Y", angle: "0", op: "new", targets: [] }]);
  check("revolve by 0° says so", /angle/i.test(errOf(t, "r")), errOf(t, "r"));
}
for (const [k, v] of [["backlash", "5"], ["backlash", "2"], ["pressure", "50"], ["helix", "89"]] as const) {
  const g = { id: "g", name: "g", type: "gear", module: "1.5", teeth: "20", thickness: "6", bore: "5", helix: "0", herringbone: false, backlash: "0.1", pressure: "20", plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [], [k]: v };
  const t = await build([g]);
  check(`gear ${k} ${v} is refused with a message`, /clearance|pressure|helix/.test(errOf(t, "g")), errOf(t, "g"));
}
{
  const g = { id: "g", name: "g", type: "gear", module: "1.5", teeth: "20", thickness: "6", bore: "5", helix: "0", herringbone: false, backlash: "0.1", pressure: "20", plane: XY, offset: ["0", "0", "0"], rotate: "0", op: "new", targets: [] };
  const t = await build([g]);
  check("an ordinary gear is sound", !errOf(t, "g") && valid(t.shape("g")));
}

// ---- patterns and splits can't explode into thousands of bodies
{
  const pat = { id: "p", name: "p", type: "pattern", bodies: ["b"], kind: "linear", dir: "X", count: "50", spacing: "3", dir2: "Y", count2: "50", spacing2: "3", join: false, center: ["0", "0", "0"], axis: "Z", angle: "360" };
  const { r: t, ms } = await timed(() => build([box("b", 2, 2, 2), pat]));
  check("a 50 × 50 pattern is refused quickly", /200/.test(errOf(t, "p")) && ms < 3000, `${ms} ms ${errOf(t, "p")}`);
  const sp = { id: "sp", name: "sp", type: "split", body: "b", fitBed: true, bed: "1x1x1", plane: "XY", offset: "0", connectors: "none" };
  const { r: t2, ms: ms2 } = await timed(() => build([box("b", 10, 10, 10), sp]));
  check("fit to a tiny bed is refused quickly", !!errOf(t2, "sp") && ms2 < 3000, `${ms2} ms ${errOf(t2, "sp")}`);
}

// ---- queries survive a bad body
{
  const t = await build([box("b", 10, 10, 10)]);
  let ok = true; try { t.eng.measure({ kind: "point", p: [NaN, 0, 0] } as any, { kind: "point", p: [0, 0, 0] } as any); } catch { ok = false; }
  check("measuring from a point that isn't one doesn't throw", ok);
}

// ---- a damaged sketch is reported, the rest still builds
{
  const sk = { id: "s", name: "s", type: "sketch", plane: XY, points: [{ id: "c", x: 0, y: 0 }, { id: "a", x: 5, y: 0 }], entities: [{ id: "arc", kind: "arc", c: "c", s: "a", e: "MISSING", r: 5 }], constraints: [{ id: "k", type: "radius", refs: ["arc"], expr: "w" }] };
  let ok = true, t: any = null;
  try { t = await build([box("b", 10, 10, 10), sk], [{ name: "w", expr: "5" }]); } catch { ok = false; }
  check("a sketch pointing at a missing point doesn't stop the model", ok && t && t.volume("b") > 0);
}
{
  // the quick look (while editing) keeps the bore too
  const { Engine } = await import("../src/kernel/engine");
  const { newDoc } = await import("../src/core/types");
  const eng = new Engine("preview");
  const doc = newDoc("t");
  doc.features.push(P("tube", { diameter: "6", inner: "3", height: "20" }) as any, { id: "th", name: "th", type: "thread", face: { body: "b", p: [3, 0, 10] }, spec: { standard: "ISO", label: "M6x1", clearance: "0.15" }, full: true, length: "10", offset: "0", chamfer: false } as any);
  await eng.evaluate(doc);
  const s = (eng as any).state.get("b").shape;
  check("the quick look of a threaded tube keeps its bore", s.faces.some((f: any) => f.geomType === "CYLINDRE" && Math.abs(f.exactBbox()[1][0] - f.exactBbox()[0][0] - 3) < 0.05));
}
