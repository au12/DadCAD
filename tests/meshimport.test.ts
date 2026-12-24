import { build, check, near, box, withOcct, withWasmlib } from "./lib";
import { toSTL } from "../src/io/export";
import { meshToSolid as convert } from "../src/mesh2solid/pipeline";

// mesh import runs on WASMLib, in its own worker in the app (whatever kernel the tests run on)
const meshToSolid = (...a: Parameters<typeof convert>) => withWasmlib(() => convert(...a));

/** a part built with DadCAD, exported as a fine STL, then imported back */
async function roundTrip(features: any[], id: string) {
  const t = await build(features);
  const stl = new Uint8Array(toSTL(t.eng.exportMesh([id], "fine")));
  return { t, r: await meshToSolid(stl, "part.stl", { units: "mm" }) };
}
{
  const { r } = await roundTrip([box("b", 40, 20, 10),
    { id: "c", name: "Chamfer", type: "chamfer", edges: [{ body: "b", p: [0, 10, 10] }], distance: "1", unequal: true, distance2: "3", face: { body: "b", p: [0, 0, 10], n: [0, 0, 1] } }], "b");
  const steps = r.kind === "solid" ? r.steps as any[] : [];
  const uc = steps.find((s) => s.type === "chamfer" && s.unequal);
  check("mesh import: rebuilt as a solid", r.kind === "solid", r.kind === "mesh" ? r.reason : "");
  check("mesh import: two-distance chamfer found", !!uc && near(Math.min(+uc.distance, +uc.distance2), 1, 0.05) && near(Math.max(+uc.distance, +uc.distance2), 3, 0.05));
}
// a pocket and a slot cut into the top of a block
{
  const top = { origin: [0, 0, 20], xDir: [1, 0, 0], normal: [0, 0, -1] };
  const pts = [[-25, -10], [-5, -10], [-5, 10], [-25, 10]];
  const pocket = { id: "s1", name: "s1", type: "sketch", plane: top, points: pts.map(([x, y], i) => ({ id: "q" + i, x, y })), entities: pts.map((_, i) => ({ id: "l" + i, kind: "line", p1: "q" + i, p2: "q" + ((i + 1) % 4) })), constraints: [] };
  // a slot: two lines and two half circles, 24 long, 8 wide, centred at x = 15
  const slot = { id: "s2", name: "s2", type: "sketch", plane: top,
    points: [{ id: "a", x: 7, y: -4 }, { id: "b", x: 23, y: -4 }, { id: "c", x: 23, y: 4 }, { id: "d", x: 7, y: 4 }, { id: "c1", x: 23, y: 0 }, { id: "c2", x: 7, y: 0 }],
    entities: [{ id: "m1", kind: "line", p1: "a", p2: "b" }, { id: "m2", kind: "arc", c: "c1", s: "b", e: "c", r: 4 }, { id: "m3", kind: "line", p1: "c", p2: "d" }, { id: "m4", kind: "arc", c: "c2", s: "d", e: "a", r: 4 }], constraints: [] };
  const cut = (id: string, sk: string, seed: number[], d: string) => ({ id, name: id, type: "extrude", profile: { sketch: sk, seeds: [seed] }, mode: "one", distance: d, distance2: "0", taper: "0", op: "cut", targets: ["b"] });
  const { t, r } = await roundTrip([box("b", 70, 40, 20), pocket, cut("e1", "s1", [-15, 0], "6"), slot, cut("e2", "s2", [15, 0], "4")], "b");
  const steps = r.kind === "solid" ? r.steps as any[] : [];
  const cuts = steps.filter((s) => s.type === "extrude");
  check("original with a pocket and a slot builds", !t.problems.length && near(t.volume("b"), 70 * 40 * 20 - 2400 - 4 * (16 * 8 + Math.PI * 16), 1e-3), t.problems.join("; ") + " " + t.volume("b"));
  check("mesh import: pocket and slot come back as cut steps", r.kind === "solid" && cuts.length === 2 && r.report.steps.pockets === 2, r.kind + " " + (r as any).reason + " " + JSON.stringify(steps.map((s) => [s.type, s.name])));
  check("mesh import: their depths", cuts.map((c) => +c.distance).sort().join() === "4,6", cuts.map((c) => c.distance).join());
  // the rebuilt part with its steps matches the original
  if (r.kind === "solid") {
    const { build: b2 } = await import("./lib");
    const ids = new Map(r.steps.map((s: any, i: number) => [s.id, "x" + i]));
    const fix = (o: any): any => Array.isArray(o) ? o.map(fix) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : o === "__mesh_import__" ? "imp" : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
    const b64 = (u8: Uint8Array) => Buffer.from(u8).toString("base64");
    const t2 = await b2([{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: b64(r.step) }, ...r.steps.map((s: any) => ({ ...fix(s), id: ids.get(s.id) }))]);
    check("mesh import: rebuilt volume matches", !t2.problems.length && near(t2.volume("imp"), t.volume("b"), 3e-3), `${t2.problems.join("; ")} ${t2.volume("imp")} vs ${t.volume("b")}`);
  }
}

// a CAD part cut very finely (as FreeCAD exports at its finest): its rounded edges are thousands of near-flat
// triangles, but it's still CAD — rebuilt as a solid, not given up on as a sculpture. (Built and cut by OpenCascade,
// as FreeCAD's own exports are: SMLib's mesher cuts the same part into different triangles.)
{
  const t = await withOcct(() => build([box("b", 60, 40, 20), { id: "pr", name: "Round", type: "printRound", bodies: ["b"], vertical: "2", top: "2", bottom: "2", bed: "0" }]));
  const s = t.shape("b")!;
  const m: any = (s as any).mesh({ tolerance: 0.002, angularTolerance: 0.02 });
  const n = m.triangles.length / 3, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, m.vertices[3 * m.triangles[3 * i + k] + a], true);
  const t0 = Date.now();
  const r = await meshToSolid(new Uint8Array(buf), "fine.stl", { units: "mm" });
  check("mesh import: a very finely cut CAD part is rebuilt, not left as a mesh", r.kind === "solid" && r.report.recognised > 0.95,
    `${n} triangles → ${r.kind} ${(r as any).reason ?? ""} recognised ${r.report.recognised.toFixed(3)} in ${Date.now() - t0} ms`);
}

/** the import as the app puts it into the timeline (the base's own steps when it was worked out, else the solid), built */
async function rebuildOf(r: any) {
  const { build: b2 } = await import("./lib");
  const ids = new Map<string, string>([...(r.tree ?? []), ...r.steps].filter((s: any) => s.id !== "__mesh_import__").map((s: any, i: number) => [s.id, "x" + i]));
  const fix = (o: any): any => Array.isArray(o) ? o.map(fix) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fix(v)])) : o === "__mesh_import__" ? "imp" : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  const fresh = (s: any) => ({ ...fix(s), id: s.id === "__mesh_import__" ? "imp" : ids.get(s.id) });
  const base = r.tree ? r.tree.map(fresh) : [{ id: "imp", name: "imp", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), ...(r.stepTol ? { tol: r.stepTol } : {}) }];
  return b2([...base, ...r.steps.map(fresh)]);
}
/** a body meshed as finely as CAD programs export at their finest (long sliver facets round every curve) */
function fineSTL(s: any, tol = 0.002, ang = 0.02) {
  const m: any = s.mesh({ tolerance: tol, angularTolerance: ang });
  const n = m.triangles.length / 3, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * a, m.vertices[3 * m.triangles[3 * i + k] + a], true);
  return new Uint8Array(buf);
}

// a turned part (a cap: a disc, a stem, a domed top), cut finely: its round faces come back whole (a torus or a ball
// cut into a hundred slices is one face), and the part as the profile sketch spun round its axis that made it
{
  const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
  const pts = [[0, 0], [8.5, 0], [8.5, 2], [4.5, 2], [4.5, 8], [0, 12.5], [0, 8]];
  const sk = { id: "s", name: "s", type: "sketch", plane: XZ, points: pts.map(([x, y], i) => ({ id: "p" + i, x, y })),
    entities: [["p0", "p1"], ["p1", "p2"], ["p2", "p3"], ["p3", "p4"], ["p5", "p0"]].map(([a, b], i) => ({ id: "l" + i, kind: "line", p1: a, p2: b }))
      .concat([{ id: "a0", kind: "arc", c: "p6", s: "p4", e: "p5", r: 4.5 } as any]), constraints: [] };
  // (built and cut by OpenCascade, like a FreeCAD export)
  const t = await withOcct(() => build([sk, { id: "rv", name: "rv", type: "revolve", profile: { sketch: "s", seeds: [[2, 1]] }, axis: "Y", angle: "360", op: "new", targets: [] }]));
  check("turned part builds", !t.problems.length && t.volume("rv") > 0, t.problems.join("; "));
  const r: any = await meshToSolid(fineSTL(t.shape("rv"), 0.004, 0.04), "cap.stl", { units: "mm" });
  check("mesh import: a finely cut turned part keeps whole round faces", r.kind === "solid" && r.report.faces <= 8, `${r.kind} ${r.report.faces} faces ${JSON.stringify(r.report.kinds)}`);
  check("mesh import: …and comes back as a profile sketch, revolved", r.tree?.length === 2 && r.tree[1].type === "revolve" && r.report.tree?.kind === "revolve", JSON.stringify(r.tree?.map((f: any) => f.type)));
  if (r.kind === "solid") {
    const t2 = await rebuildOf(r);
    check("mesh import: the revolved part matches the original", !t2.problems.length && near(t2.volume("imp"), t.volume("rv"), 1e-3), `${t2.problems.join("; ")} ${t2.volume("imp")} vs ${t.volume("rv")}`);
  }
}

// an open box with rounded corners: the box drawn and pushed up, its inside cut down from the top, the corners
// filleted — as it would have been made
{
  const top = { origin: [0, 0, 20], xDir: [1, 0, 0], normal: [0, 0, 1] };
  const inner = [[-27, -17], [27, -17], [27, 17], [-27, 17]];
  const feats = [box("b", 60, 40, 20),
    { id: "si", name: "si", type: "sketch", plane: top, points: inner.map(([x, y], i) => ({ id: "q" + i, x, y })), entities: inner.map((_, i) => ({ id: "m" + i, kind: "line", p1: "q" + i, p2: "q" + ((i + 1) % 4) })), constraints: [] },
    { id: "cut", name: "cut", type: "extrude", profile: { sketch: "si", seeds: [[0, 0]] }, mode: "one", distance: "17", distance2: "0", taper: "0", flip: true, op: "cut", targets: ["b"] },
    { id: "f", name: "f", type: "fillet", edges: [[-30, -20, 10], [30, -20, 10], [30, 20, 10], [-30, 20, 10]].map((p) => ({ body: "b", p })), radius: "4" }];
  const { t, r } = await roundTrip(feats, "b") as any;
  check("open box builds", !t.problems.length && t.volume("b") > 0, t.problems.join("; "));
  const kinds = [...(r.tree ?? []), ...(r.steps ?? [])].map((f: any) => f.type + (f.op === "cut" ? "-cut" : ""));
  check("mesh import: an open box comes back as sketch, extrude and a pocket cut down into it", r.kind === "solid" && r.tree?.[1]?.type === "extrude" && kinds.filter((k: string) => k === "sketch").length === 2 && kinds.includes("extrude") && kinds.includes("extrude-cut"), `${r.kind} ${JSON.stringify(kinds)}`);
  check("mesh import: …with its rounded corners a fillet step", r.kind === "solid" && r.steps.some((s: any) => s.type === "fillet" && s.edges.length === 4), JSON.stringify(r.steps?.map((s: any) => [s.type, s.edges?.length])));
  if (r.kind === "solid") {
    const t2 = await rebuildOf(r);
    check("mesh import: the rebuilt box matches the original", !t2.problems.length && near(t2.volume("imp"), t.volume("b"), 2e-3), `${t2.problems.join("; ")} ${t2.volume("imp")} vs ${t.volume("b")}`);
  }
}

// a part that doesn't run one way: a plate with a half-round rib along x and another along y. It comes back as the
// plate's sketch pushed up, then each rib its own sketch pushed along its own direction
{
  const circ = (id: string, plane: any, x: number, y: number) => ({ id, name: id, type: "sketch", plane, points: [{ id: id + "c", x, y }], entities: [{ id: id + "ci", kind: "circle", c: id + "c", r: 4 }], constraints: [] });
  const YZ = { origin: [-28, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] };
  const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
  const t = await build([box("b", 60, 40, 5),
    circ("s1", YZ, -12, 5), { id: "r1", name: "r1", type: "extrude", profile: { sketch: "s1", seeds: [[-12, 7]] }, mode: "one", distance: "28", distance2: "0", taper: "0", op: "join", targets: ["b"] },
    circ("s2", XZ, 15, 5), { id: "r2", name: "r2", type: "extrude", profile: { sketch: "s2", seeds: [[15, 7]] }, mode: "one", distance: "18", distance2: "0", taper: "0", flip: true, op: "join", targets: ["b"] }]);
  const r: any = await meshToSolid(fineSTL(t.shape("b"), 0.01, 0.1), "ribs.stl", { units: "mm" });
  const ex = (r.tree ?? []).filter((f: any) => f.type === "extrude");
  const dirs = new Set((r.tree ?? []).filter((f: any) => f.type === "sketch").map((f: any) => f.plane.normal.map((x: number) => Math.round(Math.abs(x))).join("")));
  check("mesh import: a plate with ribs two ways comes back as three sketches pushed three ways", r.kind === "solid" && ex.length === 3 && dirs.size === 3 && ex.every((f: any) => f.op === "new" || f.op === "join"), `${r.kind} ${JSON.stringify(r.tree?.map((f: any) => f.name))}`);
  if (r.kind === "solid") {
    const t2 = await rebuildOf(r);
    check("mesh import: the rebuilt ribbed plate matches the original", !t2.problems.length && near(t2.volume("imp"), t.volume("b"), 2e-3), `${t2.problems.join("; ")} ${t2.volume("imp")} vs ${t.volume("b")}`);
  }
}

// a fillet left in the solid the first time round (here made to stay, as one that wouldn't go back on with the rest
// there) is found again on the rebuilt solid itself, taken off it and put back as a step of its own — and the base
// left under it is the sketch pushed up that made it
{
  const feats = [box("b", 60, 40, 15),
    { id: "v", name: "v", type: "fillet", edges: [[-30, -20, 7], [30, -20, 7], [30, 20, 7], [-30, 20, 7]].map((p) => ({ body: "b", p })), radius: "5" },
    { id: "t", name: "t", type: "fillet", edges: [{ body: "b", p: [0, -20, 15] }], radius: "2" }];
  (globalThis as any).M2S_KEEP_FIRST = (b: any) => b.kind === "fillet" && Math.abs(b.size - 2) < 0.1;
  let t: any, r: any;
  try { ({ t, r } = await roundTrip(feats, "b")); } finally { delete (globalThis as any).M2S_KEEP_FIRST; }
  const top = (r.steps ?? []).find((s: any) => s.type === "fillet" && near(+s.radius, 2, 0.02));
  check("original rounded block builds", !t.problems.length && t.volume("b") > 0, t.problems.join("; "));
  check("mesh import: a fillet left in the solid comes off it on a second pass, back as a step", r.kind === "solid" && !!top && r.report.kept === 0, `${r.kind} ${JSON.stringify(r.steps?.map((s: any) => [s.type, s.radius, s.edges?.length]))} kept ${r.report?.kept}`);
  check("mesh import: …and the base under it is one sketch pushed up", r.kind === "solid" && r.report.tree?.kind === "extrude" && r.report.tree?.sketches === 1, JSON.stringify(r.report?.tree));
  if (r.kind === "solid") {
    const t2 = await rebuildOf(r);
    check("mesh import: the rebuilt block matches the original", !t2.problems.length && near(t2.volume("imp"), t.volume("b"), 2e-3), `${t2.problems.join("; ")} ${t2.volume("imp")} vs ${t.volume("b")}`);
  }
}

// a free-form face beside flat ones (an egg standing on a block): the egg comes back as smooth patches fitted to the
// mesh and sewn to the block, a solid of the same volume (v0.16 gave 2,172 faces, mostly flat facets)
{
  const { K } = await import("./lib");
  const part = K.box(40, 30, 8).fuse(K.ellipsoid(10, 7, 12).translate([0, 0, 10]));
  const r: any = await meshToSolid(fineSTL(part, 0.02, 0.15), "egg.stl", { units: "mm" });
  const s = r.kind === "solid" ? await K.importStep(r.step) : null;
  const kinds: Record<string, number> = {};
  for (const f of s?.faces ?? []) kinds[f.geomType] = (kinds[f.geomType] ?? 0) + 1;
  check("mesh import: a free-form face comes back as smooth patches on a solid of the same volume", !!s && s.solids().length === 1 && (kinds.BSPLINE_SURFACE ?? 0) > 0 && (kinds.PLANE ?? 0) >= 5 && s.faces.length < 100 && near(s.volume(), part.volume(), 2e-3),
    `${r.kind} ${JSON.stringify(kinds)} ${s?.volume()} vs ${part.volume()}`);
}

// DadCAD's own exports, cut by SMLib's mesher (since v0.16.0): its triangles differ from OpenCascade's — fewer and
// coarser on a turned part, and fans of needle-thin facets where a rounded box's corner balls close in on a point
{
  const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
  const pts = [[0, 0], [8.5, 0], [8.5, 2], [4.5, 2], [4.5, 8], [0, 12.5], [0, 8]];
  const sk = { id: "s", name: "s", type: "sketch", plane: XZ, points: pts.map(([x, y], i) => ({ id: "p" + i, x, y })),
    entities: [["p0", "p1"], ["p1", "p2"], ["p2", "p3"], ["p3", "p4"], ["p5", "p0"]].map(([a, b], i) => ({ id: "l" + i, kind: "line", p1: a, p2: b }))
      .concat([{ id: "a0", kind: "arc", c: "p6", s: "p4", e: "p5", r: 4.5 } as any]), constraints: [] };
  const t = await withWasmlib(() => build([sk, { id: "rv", name: "rv", type: "revolve", profile: { sketch: "s", seeds: [[2, 1]] }, axis: "Y", angle: "360", op: "new", targets: [] }]));
  const r: any = await meshToSolid(new Uint8Array(toSTL(t.eng.exportMesh(["rv"], "fine"))), "cap.stl", { units: "mm" });
  check("mesh import: a turned part DadCAD exported comes back as its profile, revolved", r.kind === "solid" && r.report.tree?.kind === "revolve", `${r.kind} ${r.report.faces} faces ${JSON.stringify(r.report.tree)}`);
  const b = await withWasmlib(() => build([box("b", 60, 40, 20), { id: "pr", name: "Round", type: "printRound", bodies: ["b"], vertical: "2", top: "2", bottom: "0", bed: "0" }]));
  const r2: any = await meshToSolid(fineSTL(b.shape("b"), 0.002, 0.02), "box.stl", { units: "mm" });
  check("mesh import: a rounded box DadCAD cut very finely comes back as a solid, not a mesh", r2.kind === "solid" && r2.report.faces < 40, `${r2.kind} ${r2.reason ?? ""} ${r2.report.faces} faces`);
  // (its bottom edges bevelled as much as its corners are round: each corner's bevel comes to a point)
  const c = await withWasmlib(() => build([box("b", 60, 40, 20), { id: "pr", name: "Round", type: "printRound", bodies: ["b"], vertical: "2", top: "2", bottom: "2", bed: "0" }]));
  check("print rounds: bevels as big as the corners' rounds come to a point there", c.shape("b").faces.length === 26 && near(c.shape("b").volume(), 47380.32, 1e-5), `${c.shape("b").faces.length} faces, ${c.shape("b").volume()}`);
  const r3: any = await meshToSolid(new Uint8Array(toSTL(c.eng.exportMesh(["b"], "fine"))), "box.stl", { units: "mm" });
  check("mesh import: …and the part cut as finely as DadCAD exports comes back as a solid", r3.kind === "solid" && r3.report.faces < 40, `${r3.kind} ${r3.reason ?? ""} ${r3.report.faces} faces`);
}
