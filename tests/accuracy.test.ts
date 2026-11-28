// Do the tools make what they say? Each main modelling tool, over a spread of sizes, against the answer worked out by
// hand (the formula any CAD program must agree with): pushed and turned sketches, rounds and bevels, a shell, holes
// with counterbores, countersinks and drill points, repeats, mirrors, moves, combines, the ready-made shapes.
// Volumes on SMLib are integrated to about a part in a thousand; anything further off than that is a wrong part.
import { build, check, box, cylinder, polySketch, XY } from "./lib";

const PI = Math.PI;
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
/** a size people type: lo…hi in steps */
const size = (lo: number, hi: number, step = 0.5) => lo + Math.round((rnd() * (hi - lo)) / step) * step;
const ext = (id: string, sketch: string, d: number, o: any = {}) => ({ id, name: id, type: "extrude", profile: { sketch, seeds: "all" }, mode: "one", distance: String(d), distance2: "0", taper: "0", op: "new", targets: [], ...o });
const circleSk = (id: string, cx: number, cy: number, r: number, plane: any = XY) => ({ id, name: id, type: "sketch", plane, points: [{ id: id + "c", x: cx, y: cy }], entities: [{ id: id + "o", kind: "circle", c: id + "c", r }], constraints: [] });
const rectSk = (id: string, x0: number, y0: number, x1: number, y1: number, plane: any = XY) => polySketch(id, [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], plane);
const hole = (o: any) => ({ id: "h", name: "h", type: "hole", plane: { origin: [0, 0, 20], xDir: [1, 0, 0], normal: [0, 0, 1] }, points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "5", depth: "8", through: false, flat: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, targets: [], ...o });

const worst: Record<string, { err: number; note: string }> = {};
const fails: string[] = [];
/** one case: the volume of everything built against the exact one, to `tol` (relative) */
async function vol(group: string, note: string, features: any[], exact: number, tol = 2e-3, ids?: string[]) {
  const t = await build(features);
  if (t.problems.length) { fails.push(`${group} — ${note}: ${t.problems.join("; ")}`); return; }
  const got = (ids ?? t.r.bodies.map((b) => b.id)).reduce((a, id) => a + t.volume(id), 0);
  const err = Math.abs(got - exact) / Math.max(1e-9, Math.abs(exact));
  if (!worst[group] || err > worst[group].err) worst[group] = { err, note };
  if (!(err <= tol)) fails.push(`${group} — ${note}: ${got.toFixed(3)} mm³, should be ${exact.toFixed(3)} (${(err * 100).toFixed(2)}% off)`);
}
const N = 4;

for (let i = 0; i < N; i++) {
  const w = size(8, 60), d = size(8, 60), h = size(4, 40);
  await vol("a rectangle pushed up", `${w} × ${d} × ${h}`, [rectSk("s", 0, 0, w, d), ext("e", "s", h)], w * d * h);
  await vol("…both ways from the sketch", `${w} × ${d} × ${h}`, [rectSk("s", 0, 0, w, d), ext("e", "s", h, { mode: "symmetric" })], w * d * h);
  const h2 = size(1, 20);
  await vol("…two different ways", `${h} up, ${h2} down`, [rectSk("s", 0, 0, w, d), ext("e", "s", h, { mode: "two", distance2: String(h2) })], w * d * (h + h2));
  const r = size(2, 25);
  await vol("a circle pushed up", `Ø${2 * r} × ${h}`, [circleSk("s", 3, -2, r), ext("e", "s", h)], PI * r * r * h);
  // a ring (a circle inside a circle), the band between them picked: only the band
  const ri = size(1, r - 0.5);
  if (ri < r) await vol("a ring pushed up", `Ø${2 * r} / Ø${2 * ri} × ${h}`, [{ ...circleSk("s", 0, 0, r), points: [{ id: "sc", x: 0, y: 0 }], entities: [{ id: "so", kind: "circle", c: "sc", r }, { id: "si", kind: "circle", c: "sc", r: ri }] }, ext("e", "s", h, { profile: { sketch: "s", seeds: [[(r + ri) / 2, 0]] } })], PI * (r * r - ri * ri) * h);
}

// ---- a sketch turned round an axis (Pappus: area × the way its middle travels)
for (let i = 0; i < N; i++) {
  const x0 = size(0, 15), wd = size(2, 20), hh = size(2, 30), ang = [360, 180, 90, 45, 270, 30][i % 6];
  const XZ = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] };
  await vol("a rectangle turned round an axis", `${x0}…${x0 + wd} × ${hh} through ${ang}°`,
    [rectSk("s", x0, 0, x0 + wd, hh, XZ), { id: "r", name: "r", type: "revolve", profile: { sketch: "s", seeds: "all" }, axis: "Y", angle: String(ang), op: "new", targets: [] }],
    (ang * PI / 180) * (x0 + wd / 2) * wd * hh);
}

// ---- rounds and bevels: one upright edge of a block
for (let i = 0; i < N; i++) {
  const w = size(20, 60), d = size(20, 60), h = size(10, 40), r = size(1, 8);
  // (the box primitive stands on the plane, centred on Z: its corner edge is at x = w/2, y = d/2)
  const edge = [{ body: "b", p: [w / 2, d / 2, h / 2] }];
  await vol("a rounded edge", `r ${r} on a ${h} tall edge`, [box("b", w, d, h), { id: "f", name: "f", type: "fillet", edges: edge, radius: String(r) }], w * d * h - (1 - PI / 4) * r * r * h);
  await vol("a bevelled edge", `${r} on a ${h} tall edge`, [box("b", w, d, h), { id: "c", name: "c", type: "chamfer", edges: edge, distance: String(r) }], w * d * h - (r * r / 2) * h);
  const d2 = size(1, 6);
  // two distances: a right triangle r by d2, whichever face each lies along
  await vol("a bevel of two distances", `${r} and ${d2}`, [box("b", w, d, h), { id: "c", name: "c", type: "chamfer", edges: edge, distance: String(r), unequal: true, distance2: String(d2) }], w * d * h - (r * d2 / 2) * h);
}

// ---- a shell: the block less the hollow
for (let i = 0; i < N; i++) {
  const w = size(20, 60), d = size(20, 60), h = size(10, 40), t = size(0.8, 4, 0.4);
  await vol("a shell, top open", `${w} × ${d} × ${h}, wall ${t}`, [box("b", w, d, h), { id: "sh", name: "sh", type: "shell", body: "b", faces: [{ body: "b", p: [0, 0, h], n: [0, 0, 1] }], thickness: String(t) }], w * d * h - (w - 2 * t) * (d - 2 * t) * (h - t));
}

// ---- holes
for (let i = 0; i < N; i++) {
  const dia = size(2, 10), dep = size(3, 15), V0 = 40 * 40 * 20;
  const blk = box("b", 40, 40, 20);
  await vol("a hole right through", `Ø${dia}`, [blk, hole({ diameter: String(dia), through: true })], V0 - PI * dia * dia / 4 * 20);
  await vol("a flat-bottomed hole", `Ø${dia} × ${dep}`, [blk, hole({ diameter: String(dia), depth: String(dep) })], V0 - PI * dia * dia / 4 * dep);
  // a drill point: 118° included, below the full-diameter depth
  await vol("a drilled hole (118° point)", `Ø${dia} × ${dep}`, [blk, hole({ diameter: String(dia), depth: String(dep), flat: false })], V0 - PI * dia * dia / 4 * dep - (PI * dia * dia / 12) * (dia / 2 / Math.tan((59 * PI) / 180)), 3e-3);
  const cb = dia + size(2, 8), cbd = size(1, 5);
  await vol("a counterbore", `Ø${dia} through, Ø${cb} × ${cbd}`, [blk, hole({ kind: "counterbore", diameter: String(dia), through: true, cbDiameter: String(cb), cbDepth: String(cbd) })], V0 - PI * dia * dia / 4 * 20 - PI * (cb * cb - dia * dia) / 4 * cbd);
  const cs = dia + size(2, 8), ang = [90, 82, 100, 120][i % 4], csh = (cs - dia) / 2 / Math.tan((ang / 2) * PI / 180);
  // the cone from the countersink's diameter down to the hole's, less the hole's own share of that height
  await vol("a countersink", `Ø${dia} through, Ø${cs} at ${ang}°`, [blk, hole({ kind: "countersink", diameter: String(dia), through: true, csDiameter: String(cs), csAngle: String(ang) })], V0 - PI * dia * dia / 4 * 20 - ((PI * csh) / 12) * (cs * cs + cs * dia + dia * dia) + PI * dia * dia / 4 * csh);
}

// ---- copies: a row, a grid, a ring, a mirror, a move — each copy the same size as the first
for (let i = 0; i < N; i++) {
  const n = 2 + (i % 4), m = 1 + (i % 3), v = 10 * 6 * 4;
  const pat = (o: any) => ({ id: "p", name: "p", type: "pattern", bodies: ["b"], kind: "linear", dir: "X", count: String(n), spacing: "15", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: false, ...o });
  await vol("a row of copies", `${n}`, [box("b", 10, 6, 4, { at: [30, 0, 0] }), pat({})], n * v);
  await vol("a grid of copies", `${n} × ${m}`, [box("b", 10, 6, 4, { at: [30, 0, 0] }), pat({ dir2: "Y", count2: String(m), spacing2: "12" })], n * m * v);
  await vol("a ring of copies", `${n + 1} round Z`, [box("b", 10, 6, 4, { at: [30, 0, 0] }), pat({ kind: "circular", count: String(n + 1) })], (n + 1) * v);
  // joined: copies that overlap count once (a row 15 apart of 10 wide boxes doesn't; 5 apart does: 10 + 5(n − 1) long)
  await vol("a row of overlapping copies, joined", `${n} at 5 apart`, [box("b", 10, 6, 4), pat({ spacing: "5", join: true })], (10 + 5 * (n - 1)) * 6 * 4);
  await vol("a mirror", "across a plane off to one side", [box("b", 10, 6, 4), { id: "m", name: "m", type: "mirror", bodies: ["b"], plane: "YZ", offset: "20", join: false }], 2 * v);
  await vol("a move and a turn", `${17 * (i + 1)}°`, [box("b", 10, 6, 4), { id: "mv", name: "mv", type: "move", bodies: ["b"], translate: ["7", "-3", "11"], axis: "Z", angle: String(17 * (i + 1)), pivot: ["2", "1", "0"], copy: false }], v);
}

// ---- joined, cut, kept in common: a block and a round bar through it
for (let i = 0; i < N; i++) {
  const dia = size(4, 16), over = PI * dia * dia / 4 * 10, A = 40 * 40 * 10, C = PI * dia * dia / 4 * 30;
  const parts = [box("a", 40, 40, 10), cylinder("c", dia, 30, { at: [3, -2, -10] })];
  const cb = (op: string) => ({ id: "cb", name: "cb", type: "combine", target: "a", tools: ["c"], op, keepTools: false });
  await vol("two bodies joined", `Ø${dia} bar`, [...parts, cb("join")], A + C - over);
  await vol("one body cut from another", `Ø${dia} bar`, [...parts, cb("cut")], A - over);
  await vol("what two bodies share", `Ø${dia} bar`, [...parts, cb("intersect")], over);
}

// ---- the ready-made shapes
{
  const prim = (shape: string, params: Record<string, string>) => ({ id: "b", name: "b", type: "primitive", shape, params, plane: XY, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] });
  for (let i = 0; i < N; i++) {
    const dia = size(4, 40), h = size(4, 40);
    await vol("a ball", `Ø${dia}`, [prim("sphere", { diameter: String(dia) })], (PI * dia ** 3) / 6);
    await vol("a cylinder", `Ø${dia} × ${h}`, [prim("cylinder", { diameter: String(dia), height: String(h) })], PI * dia * dia / 4 * h);
    const inner = size(1, dia - 1);
    await vol("a tube", `Ø${dia} / Ø${inner} × ${h}`, [prim("tube", { diameter: String(dia), inner: String(inner), height: String(h) })], PI * (dia * dia - inner * inner) / 4 * h);
    const sides = 3 + (i % 6);
    // a prism's diameter is across its corners: n sides, each a triangle of two radii
    await vol("a prism", `${sides} sides, Ø${dia} × ${h}`, [prim("prism", { diameter: String(dia), sides: String(sides), height: String(h) })], (sides / 2) * (dia / 2) ** 2 * Math.sin((2 * PI) / sides) * h);
  }
}

const groups = Object.keys(worst);
console.log(`  (${groups.length} kinds of part; worst each: ${groups.map((g) => `${g} ${(worst[g].err * 100).toFixed(3)}%`).join(" · ")})`);
for (const f of fails) console.log("    " + f);
check("every tool makes the volume worked out by hand, over a spread of sizes", fails.length === 0, `${fails.length} off: ${fails.slice(0, 3).join(" | ")}`);
