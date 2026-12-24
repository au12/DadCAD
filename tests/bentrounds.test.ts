// @wasmlib
// Rounds along a straight edge between a round side and a flat one, or two round ones: what the kernel makes, what the piece cut off or put in by itself
// comes to (kernel/blend.ts `bentOf`, for where the kernel can't), and the exact amount, worked out from the two sides' own shapes. And the same on parts
// read from a mesh whose corners are rounded to a thousandth of a millimetre: the faces are each a hair off, and what's made has to go by them.
import { box, build, check } from "./lib";
import { edgeSides } from "../src/kernel/meets";
import * as B from "../src/kernel/blend";
import { meshToSolid } from "../src/mesh2solid/pipeline";
await build([]);
type C = { c: [number, number] | null; r: number; hole?: boolean; n?: [number, number]; at?: [number, number] };
const H = 10, circ = (x: number, y: number, r: number, hole = false): C => ({ c: [x, y], r, hole }), lin = (nx: number, ny: number, d: number): C => ({ c: null, r: 0, n: [nx, ny], at: [nx * d, ny * d] });
/** where the two cross moved outward by d, nearest to o */
function cross2(a: C, b: C, d: number, o: [number, number], o2 = o): [number, number] | null {
  const f = (k: C) => (p: [number, number]) => (k.c ? Math.hypot(p[0] - k.c[0], p[1] - k.c[1]) - (k.r + (k.hole ? -d : d)) : (p[0] - k.at![0]) * k.n![0] + (p[1] - k.at![1]) * k.n![1] - d);
  let p: [number, number] = [...o2]; for (let i = 0; i < 60; i++) { const F = f(a)(p), G = f(b)(p), h = 1e-6, ax = (f(a)([p[0] + h, p[1]]) - F) / h, ay = (f(a)([p[0], p[1] + h]) - F) / h, bx = (f(b)([p[0] + h, p[1]]) - G) / h, by = (f(b)([p[0], p[1] + h]) - G) / h, D = ax * by - ay * bx; if (Math.abs(D) < 1e-12) return null; p = [p[0] - (F * by - G * ay) / D, p[1] - (G * ax - F * bx) / D]; } return Math.abs(f(a)(p)) + Math.abs(f(b)(p)) < 1e-9 ? p : null;
}
function exact(a: C, b: C, o: [number, number], r: number, inside: boolean, start: [number, number]): number | null {
  const O = cross2(a, b, 0, o), Q = O && cross2(a, b, inside ? r : -r, O, start); if (!O || !Q) return null;
  const foot = (k: C): [number, number] => { if (k.c) { const u = [Q[0] - k.c[0], Q[1] - k.c[1]], l = Math.hypot(u[0], u[1]); return [k.c[0] + (u[0] / l) * k.r, k.c[1] + (u[1] / l) * k.r]; } const d = (Q[0] - k.at![0]) * k.n![0] + (Q[1] - k.at![1]) * k.n![1]; return [Q[0] - d * k.n![0], Q[1] - d * k.n![1]]; };
  const A = foot(a), Bb = foot(b), arc = (c: [number, number], p: number[], q: number[]) => { const a0 = Math.atan2(p[1] - c[1], p[0] - c[0]); let w = Math.atan2(q[1] - c[1], q[0] - c[0]) - a0; while (w > Math.PI) w -= 2 * Math.PI; while (w < -Math.PI) w += 2 * Math.PI; const R = Math.hypot(p[0] - c[0], p[1] - c[1]), N = 4000; return Array.from({ length: N }, (_, i) => [c[0] + R * Math.cos(a0 + (w * i) / N), c[1] + R * Math.sin(a0 + (w * i) / N)]); };
  const P = [...(a.c ? arc(a.c, O, A) : [O]), ...arc(Q, A, Bb), ...(b.c ? arc(b.c, Bb, O) : [Bb])]; let s = 0; for (let i = 0; i < P.length; i++) { const p = P[i], q = P[(i + 1) % P.length]; s += p[0] * q[1] - p[1] * q[0]; } return Math.abs(s / 2) * H;
}
const X = { ...box("b", 60, 60, H) }, add = (id: string, x: number, y: number, d: number, op: string) => ({ id, name: id, type: "primitive", shape: "cylinder", params: { diameter: String(d), height: String(H) }, plane: (X as any).plane, offset: [String(x), String(y), "0"], rotate: "0", centered: false, op, targets: op === "new" ? [] : ["b"] });
const disc = (x: number, y: number, d: number) => ({ ...add("b", x, y, d, "new") }); const blk = (id: string, x: number, y: number, w: number, h: number, op: string) => ({ ...box(id, w, h, H), offset: [String(x), String(y), "0"], op, targets: ["b"] });
const s3 = Math.sqrt; const cases: { n: string; feats: any[]; at: [number, number]; a: C; b: C; inside: boolean; start: [number, number] }[] = [
  { n: "flat on a rod (outside)", feats: [disc(0, 0, 20), blk("k", 11, 0, 10, 40, "cut")], at: [6, 8], a: circ(0, 0, 10), b: lin(1, 0, 6), inside: false, start: [4.5, 7] },
  { n: "rib on a rod (inside)", feats: [disc(0, 0, 20), blk("k", 12, 0, 16, 6, "join")], at: [s3(91), 3], a: circ(0, 0, 10), b: lin(0, 1, 3), inside: true, start: [11, 4.5] },
  { n: "two discs overlapping (inside)", feats: [disc(0, 0, 20), add("k", 14, 0, 16, "join")], at: [(100 - 64 + 196) / 28, s3(100 - ((100 - 64 + 196) / 28) ** 2)], a: circ(0, 0, 10), b: circ(14, 0, 8), inside: true, start: [9, 7.5] },
  { n: "two holes overlapping (outside)", feats: [box("b", 60, 60, H), add("k", 0, 0, 20, "cut"), add("k2", 14, 0, 16, "cut")], at: [(100 - 64 + 196) / 28, s3(100 - ((100 - 64 + 196) / 28) ** 2)], a: circ(0, 0, 10, true), b: circ(14, 0, 8, true), inside: false, start: [9, 7.5] },
  { n: "a bite out of a disc (outside)", feats: [disc(0, 0, 20), add("k", 14, 0, 16, "cut")], at: [(100 - 64 + 196) / 28, s3(100 - ((100 - 64 + 196) / 28) ** 2)], a: circ(0, 0, 10), b: circ(14, 0, 8, true), inside: false, start: [7, 5.8] },
  { n: "a slot into a hole (outside)", feats: [box("b", 60, 60, H), add("k", 0, 0, 20, "cut"), blk("k2", 15, 0, 20, 6, "cut")], at: [s3(91), 3], a: circ(0, 0, 10, true), b: lin(0, -1, -3), inside: false, start: [11, 4.5] },
  { n: "a bar across a hole (inside)", feats: [box("b", 60, 60, H), add("k", 0, 0, 20, "cut"), blk("k2", 0, 0, 24, 6, "join")], at: [s3(91), 3], a: circ(0, 0, 10, true), b: lin(0, 1, 3), inside: true, start: [8, 4.5] },
];
console.log("along a round side");
for (const c of cases) for (const r of [0.3, 1, 2.5]) {
  const t = await build(c.feats as any), s: any = t.shape("b"); if (!s) { check(`${c.n}: made`, false, t.problems.join()); continue; }
  const sides = edgeSides(s), x = sides.filter((y) => y.e.geomType === "LINE").map((y) => ({ y, d: Math.hypot(y.e.pointAt(0.5)[0] - c.at[0], y.e.pointAt(0.5)[1] - c.at[1]) + (Math.abs(y.e.startPoint[2] - y.e.endPoint[2]) < 1 ? 100 : 0) })).sort((p, q) => p.d - q.d)[0]; if (x.d > 1e-3) { check(`${c.n}: its edge found`, false, String(x.d)); continue; }
  const want = exact(c.a, c.b, c.at, r, c.inside, [c.at[0] + (c.start[0] - c.at[0]) * r, c.at[1] + (c.start[1] - c.at[1]) * r]), V = s.volume(); let k: any = null, o: any = null, why = ""; try { k = s.fillet([x.y.e], r); } catch (e: any) { why = e.message.slice(0, 40); } try { o = (B as any).corners(s, [x.y], "fillet", r); } catch (e: any) { why += " own: " + e.message.slice(0, 60); }
  const d = (q: any) => (q ? Math.abs(q.volume() - V) : NaN), close = (v: number) => want != null && Math.abs(v - want) < 1e-5 + 1e-7 * V;
  check(`${c.n}, R${r}: by itself`, !!o && o.isValid() && close(d(o)), `${d(o).toFixed(6)} for ${want?.toFixed(6)} ${why}`); check(`${c.n}, R${r}: the kernel's`, close(d(k)), `${d(k).toFixed(6)} for ${want?.toFixed(6)}`);
}

/** a part's own mesh, turned about z and tipped about x, its corners rounded off to `step`, as an STL */
const stlOf = (s: any, turn: number, tip: number, step: number, fine = 0.01): { stl: Uint8Array; at: (p: number[]) => number[] } => {
  const m = s.mesh({ tolerance: fine, angularTolerance: 0.3 }), a = (turn * Math.PI) / 180, q = (tip * Math.PI) / 180, at = ([x, y, z]: number[]) => { const x1 = x * Math.cos(a) - y * Math.sin(a), y1 = x * Math.sin(a) + y * Math.cos(a); return [x1 + 100, y1 * Math.cos(q) - z * Math.sin(q) + 100, y1 * Math.sin(q) + z * Math.cos(q)]; };
  const n = m.triangles.length / 3, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf); dv.setUint32(80, n, true); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = m.triangles[3 * i + k]; at([m.vertices[3 * v], m.vertices[3 * v + 1], m.vertices[3 * v + 2]]).forEach((c, j) => dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * j, Math.round(c / step) * step, true)); }
  return { stl: new Uint8Array(buf), at };
};
const edges = (id: string, type: string, ps: number[][], size: string) => ({ id, name: id, type, edges: ps.map((p) => ({ body: "b", p })), faces: [], bodies: [], pickMode: "edges", ...(type === "fillet" ? { radius: size } : { distance: size, mode: "equal" }) }) as any;
const back = async (stl: Uint8Array) => { const r: any = await meshToSolid(stl, "x.stl", { units: "mm", features: false }); return { id: "b", name: "b", type: "import", format: "step", fileName: "x", data: Buffer.from(r.step).toString("base64"), tol: r.stepTol } as any; };
const askew: [number, number, number][] = [[1, 0.004, 1e-4], [7.3, 0.004, 1e-3], [31, 0.01, 1e-3], [17, 0.3, 1e-3], [7.3, 0.02, 5e-3]];
console.log("a plate with a bevelled foot, askew in its file");
{
  // (four corners rounded; 9 of 14 of these were refused until v0.28)
  const plate = [box("b", 60, 40, 5), edges("c", "chamfer", [[0, -20, 0], [0, 20, 0], [30, 0, 0], [-30, 0, 0]], "1")], up = [[30, 20, 3], [-30, 20, 3], [30, -20, 3], [-30, -20, 3]], own = await build(plate), V = own.volume("b");
  for (const R of ["1", "3"]) { const want = V - (await build([...plate, edges("f", "fillet", up, R)])).volume("b"); for (const [turn, tip, step] of askew) { const { stl, at } = stlOf(own.shape("b"), turn, tip, step), imp = await back(stl), a = await build([imp]), b = await build([imp, edges("f", "fillet", up.map(at), R)]); check(`turned ${turn}°, to ${step} mm: its corners rounded, R${R}`, !b.problems.length && Math.abs(a.volume("b") - b.volume("b") - want) < 2e-3 * want, `${(a.volume("b") - b.volume("b")).toFixed(4)} for ${want.toFixed(4)} ${b.problems.join("; ")}`); } }
}
console.log("a plate with rounded corners, askew in its file");
{
  // (hollowed, 7 of 9 of these were refused, one of them with the kernel stopped: the rounds were a hair off the sides they run into)
  const plate = [box("b", 60, 40, 5), edges("u", "fillet", [[30, 20, 2], [-30, 20, 2], [30, -20, 2], [-30, -20, 2]], "4")], own = await build(plate), V = own.volume("b");
  for (const [name, op] of [["hollowed", (at: (p: number[]) => number[]) => ({ id: "f", name: "f", type: "shell", body: "b", faces: [{ body: "b", p: at([0, 0, 5]) }], thickness: "1.2" })], ["its rim rounded", (at: (p: number[]) => number[]) => edges("f", "fillet", [at([30, 0, 5])], "1")], ["its foot bevelled", (at: (p: number[]) => number[]) => edges("f", "chamfer", [at([30, 0, 0])], "0.6")]] as [string, (at: (p: number[]) => number[]) => any][]) {
    const want = V - (await build([...plate, op((p) => p)])).volume("b"); for (const [turn, tip, step] of askew.slice(0, 4)) { const { stl, at } = stlOf(own.shape("b"), turn, tip, step), imp = await back(stl), a = await build([imp]), b = await build([imp, op(at)]); check(`turned ${turn}°, to ${step} mm: ${name}`, !b.problems.length && Math.abs(a.volume("b") - b.volume("b") - want) < 2e-3 * want, `${(a.volume("b") - b.volume("b")).toFixed(3)} for ${want.toFixed(3)} ${b.problems.join("; ")}`); }
  }
}
