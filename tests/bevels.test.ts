// Bevels in the inside corner round a rod, where the flat it stands on carries on into a rounded edge: the bevel's lines are
// its size from the edge, in a straight line, wherever that is — on the flat, over the line where the round starts, or on the
// plate's side. Held to the volume under a bevel worked out from that rule. Until v0.28 a ball's bevel was put there, up to 7%
// out, or none at all. And what a round or bevel must leave alone.
import { build, check, K, near, polySketch, STD_PLANES } from "./lib";

const prim = (id: string, shape: string, params: any, at: number[], o: any = {}) => ({ id, name: id, type: "primitive", shape, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), plane: STD_PLANES.XY, offset: at.map(String), rotate: "0", centered: false, op: "join", targets: ["b"], ...o });
const plate = prim("b", "box", { width: 50, depth: 30, height: 12 }, [0, 0, 0], { op: "new", targets: [] }), lying = { origin: [0, 0, 0], normal: [0, -1, 0], xDir: [1, 0, 0] };
const blend = (id: string, type: string, size: number, ...p: number[][]) => ({ id, name: id, type, edges: p.map((q) => ({ body: "b", p: q })), radius: String(size), distance: String(size) }), front = [[0, -15, 12], [0, -15, 0]];
const at = async (...f: any[]) => { const b = await build(f), s = b.shape("b")!; return { v: b.volume("b"), faces: s.faces.length, ok: s.isValid() && !b.problems.length, why: b.problems.join("; ") }; };

type P3 = [number, number, number];
/** what a bevel `d` adds round a rod of radius r whose middle is `in` from where a flat's edge starts to round over, R: summed over the bevel's own face */
function under(ins: number, r: number, R: number, d: number, n = 3000, m = 80): number {
  const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a: P3, b: P3, k = 1): P3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], len = (a: P3) => Math.hypot(...a), nrm = (a: P3): P3 => { const l = len(a); return [a[0] / l, a[1] / l, a[2] / l]; };
  const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // the flat is z = 0 for y > -ins; past that it rounds over
  const top = (y: number) => (y >= -ins ? 0 : Math.sqrt(Math.max(0, R * R - (y + ins) ** 2)) - R);
  const onTop = (p: P3): P3 => { if (p[1] >= -ins) return [p[0], p[1], 0]; if (p[2] < -R) return [p[0], -ins - R, p[2]]; const y = p[1] + ins, z = p[2] + R, l = Math.hypot(y, z); return [p[0], -ins + (y / l) * R, -R + (z / l) * R]; };
  const onRod = (p: P3): P3 => { const l = Math.hypot(p[0], p[1]); return [(p[0] / l) * r, (p[1] / l) * r, p[2]]; };
  const walk = (P: P3, u: P3, on: (p: P3) => P3) => { let y = on(add(P, u, d)); for (let k = 0; k < 60; k++) y = on(add(P, nrm(sub(y, P)), d)); return y; };
  const P = Array.from({ length: n }, (_, i): P3 => { const a = (2 * Math.PI * (i + 0.37)) / n, y = r * Math.sin(a); return [r * Math.cos(a), y, top(y)]; });
  const X = P.map((p, i) => {
    const t = nrm(sub(P[(i + 1) % n], P[(i + n - 1) % n])), n1: P3 = [p[0] / r, p[1] / r, 0], n2: P3 = p[1] >= -ins ? [0, 0, 1] : [0, (p[1] + ins) / R, (p[2] + R) / R];
    const way = (a: P3, b: P3) => { const u = nrm(cross(t, a)); return dot(u, b) < 0 ? (u.map((x) => -x) as P3) : u; }; return [walk(p, way(n1, n2), onRod), walk(p, way(n2, n1), onTop)] as const;
  });
  let v = 0;
  for (let j = 0; j < m; j++) { const l = (j + 0.5) / m, S = X.map(([a, b]) => add(a, sub(b, a), l)); for (let i = 0; i < n; i++) { const s = S[i], ds = sub(S[(i + 1) % n], S[(i + n - 1) % n]), w = sub(X[i][1], X[i][0]); v += (Math.abs(ds[0] * w[1] - ds[1] * w[0]) / 2 / m) * Math.max(0, s[2] - top(s[1])); } }
  return v;
}

if (K.name === "wasmlib") {
  console.log("a rod standing near a rounded edge, bevelled round its foot");
  for (const y of [-7, -7.5, -7.9, -8, -8.5, -9, -10]) {
    const base = [plate, blend("e", "fillet", 3, ...front), prim("c", "cylinder", { diameter: 8, height: 22 }, [0, y, 0])], a = await at(...base);
    for (const d of [1, 2]) { const b = await at(...base, blend("f", "chamfer", d, [0, y + 4, 12])), want = under(12 + y, 4, 3, d); check(`${12 + y} from where it starts, ${d} mm`, b.ok && near((b.v - a.v) / want, 1, 0.006), `${(b.v - a.v).toFixed(3)} for ${want.toFixed(3)} ${b.why}`); }
  }
  {
    const base = [plate, blend("e", "fillet", 1, ...front), prim("c", "cylinder", { diameter: 8, height: 25 }, [0, 6, 0], { plane: lying })], a = await at(...base), b = await at(...base, blend("f", "chamfer", 2, [-3.62, -15, 7.7])), all = under(100, 4, 1, 2), want = all - 2 * (all - under(5, 4, 1, 2));
    check("out of the side between two rounded edges", b.ok && near((b.v - a.v) / want, 1, 0.006), `${(b.v - a.v).toFixed(3)} for ${want.toFixed(3)} ${b.why}`);
  }
  console.log("where an edge ends");
  // a rod whose top is level with where the round starts: the same section all along, the rod's side at each end (OpenCascade's volumes)
  for (const [d, want] of [[1, 8.3646], [2, 29.7469]]) { const base = [plate, blend("e", "fillet", 3, ...front), prim("c", "cylinder", { diameter: 18, height: 5 }, [0, -15.5, 4])], a = await at(...base), b = await at(...base, blend("f", "chamfer", d, [-1.26, -15, 9])); check(`on a rod's round side, ${d} mm`, b.ok && Math.abs(b.v - a.v - want) < 2e-3, `${(b.v - a.v).toFixed(4)} for ${want} ${b.why}`); }
  // a rod that just reaches the side: the corner between them runs out there (what's under the bevel, counted on a 0.02 mm grid)
  { const base = [plate, blend("e", "fillet", 3, ...front), prim("c", "cylinder", { diameter: 8, height: 22 }, [0, -11, 0])], a = await at(...base), b = await at(...base, blend("f", "chamfer", 1, [-2.56, -14.07, 0.83])); check("where the two faces come level", b.ok && near((b.v - a.v) / 1.2787, 1, 0.02), `${(b.v - a.v).toFixed(4)} for 1.2787 ${b.why}`); }
  console.log("round a window's corners");
  // the rim of an opening in a tube's wall, all of it: the bevels run on until they meet, one face each (OpenCascade's volumes)
  const tube = [prim("b", "cylinder", { diameter: 40, height: 30 }, [0, 0, 0], { op: "new", targets: [] }), prim("i", "cylinder", { diameter: 32, height: 40 }, [0, 0, -5], { op: "cut" })], y6 = -Math.sqrt(400 - 36), rod = tube.slice(0, 1);
  const rim = (z0: number, z1: number | null) => [[6, y6, (z0 + (z1 ?? 30)) / 2], [-6, y6, (z0 + (z1 ?? 30)) / 2], [0, -20, z0], ...(z1 == null ? [] : [[0, -20, z1]])];
  for (const [name, base, edges, d, want, faces] of [
    ["a square window, 1 mm", [...tube, prim("c", "box", { width: 12, depth: 60, height: 10 }, [0, -30, 10], { op: "cut" })], rim(10, 20), 1, -23.0418, 12],
    ["a square window, 2 mm", [...tube, prim("c", "box", { width: 12, depth: 60, height: 10 }, [0, -30, 10], { op: "cut" })], rim(10, 20), 2, -97.4114, 12],
    ["a notch in its end", [...tube, prim("c", "box", { width: 12, depth: 60, height: 20 }, [0, -30, 22], { op: "cut" })], rim(22, null), 1, -14.3843, 10],
    ["round the foot of a block on a rod", [...rod, prim("c", "box", { width: 12, depth: 20, height: 10 }, [0, -22, 10])], rim(10, 20), 1, 22.8429, 12],
  ] as [string, any[], number[][], number, number, number][]) {
    const a = await at(...base), b = await at(...base, blend("f", "chamfer", d, ...edges)); check(name, b.ok && Math.abs(b.v - a.v - want) < 2e-3 && b.faces === faces, `${(b.v - a.v).toFixed(4)} for ${want}, ${b.faces} faces ${b.why}`);
  }
}
console.log("round a corner tighter than the bevel");
{
  // what goes is the outline moved in by as much all the way round, less and less of it further down: the corner's round shrinks to nothing, then the
  // sides just meet. (SMLib put a cushion on each corner: 985.544 for 1011.490 with a 4 mm bevel round 3 mm corners, until v0.28; OpenCascade 683.160)
  const inset = (w: number, d: number, R: number, by: number) => { const r = Math.max(0, R - by); return (w - 2 * by) * (d - 2 * by) - (4 - Math.PI) * r * r; };
  const gone = (R: number, c: number, w = 40, d = 30) => { let v = 0; for (let i = 0, n = 4000; i < n; i++) v += ((inset(w, d, R, 0) - inset(w, d, R, c - (c * (i + 0.5)) / n)) * c) / n; return v; };
  const corners = (z: number) => [[20, 15, z], [-20, 15, z], [20, -15, z], [-20, -15, z]], big = prim("b", "box", { width: 60, depth: 50, height: 20 }, [0, 0, 0], { op: "new", targets: [] });
  for (const [name, base, z, top, grows] of [["a box's top", [prim("b", "box", { width: 40, depth: 30, height: 20 }, [0, 0, 0], { op: "new", targets: [] })], 10, 20, -1], ["a pocket's floor", [big, prim("p", "box", { width: 40, depth: 30, height: 10 }, [0, 0, 10], { op: "cut" })], 15, 10, 1]] as [string, any[], number, number, number][])
    for (const [R, c] of [[3, 3.1], [3, 4], [1, 2], [2, 5]]) { const f = [...base, blend("e", "fillet", R, ...corners(z))], a = await at(...f), b = await at(...f, blend("f", "chamfer", c, [0, 15, top])), want = gone(R, c); check(`${name}, ${c} mm round ${R} mm corners`, b.ok && b.faces === a.faces + 8 && near(((b.v - a.v) * grows) / want, 1, 1e-6), `${((b.v - a.v) * grows).toFixed(4)} for ${want.toFixed(4)}, ${b.faces} faces ${b.why}`); }
}
console.log("what's left alone");
// a rod lying over a bevelled plate, 5 mm of it past the far side: that end went with the round beside it, 386 mm³, and nothing said so
// (what's put in is 0.248138 mm² across, 27 mm long, and cut off on the slant of the plate's own bevel at the near end: 6.643426)
for (const [type, want] of [["fillet", 6.643426], ["chamfer", null]] as const) {
  const base = [plate, blend("e", "chamfer", 3, ...front), prim("c", "cylinder", { diameter: 10, height: 40 }, [0, 13, -20], { plane: lying })], a = await at(...base), b = await at(...base, blend("f", type, 1, [4.9, 3.39, 12]));
  check(`a rod's far end, ${type}`, b.ok && (want ? Math.abs(b.v - a.v - want) < 1e-4 : b.v > a.v + 3 && b.v < a.v + 40), `${(b.v - a.v).toFixed(4)} more ${b.why}`);
}
console.log("past a flat side in two pieces, their planes a hair apart");
{
  // a plate with a corner sliced off at 45°, and a block under it that ends partway along that side: the bevel under the slice stops at the block's end. Where the side was in
  // two faces, 0.000001 mm out of line, it ran on past that end and took a bite of the block (an import) or was refused (the timeline)
  const flat = { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, ext = (id: string, k: string, d: number, o: any = {}) => ({ id, name: id, type: "extrude", profile: { sketch: k, seeds: "all" }, distance: String(d), distance2: "0", taper: "0", op: "new", targets: [], ...o }) as any;
  for (const type of ["chamfer", "fillet"]) {
    const took: number[] = [], why: string[] = [];
    for (const by of [0, 1e-6, 1e-5]) {
      const base = [polySketch("p", [[0, 0], [12, 0], [16, 4], [16, 14], [0, 14]], flat), ext("b", "p", 5), polySketch("q", [[0, 0], [12 + by, 0], [13.4 + by, 1.4], [13.4 + by, 14], [0, 14]], flat), ext("e", "q", -3, { op: "join", targets: ["b"] })], a = await at(...base), b = await at(...base, blend("f", type, 0.4, [15, 3, 0]));
      took.push(a.v - b.v); why.push(b.why);
    }
    // (0.4 mm on the edge, 2.6√2 mm long, and what's beyond its ends: cut off at the block's end on the slant, and run on over the side at the other)
    check(`a 0.4 mm ${type === "chamfer" ? "bevel" : "round"}`, took.every((t) => Math.abs(t - took[0]) < 1e-4) && took[0] > (type === "chamfer" ? 0.29 : 0.12), `${took.map((t) => t.toFixed(6))} ${why.join(" ")}`);
  }
}
