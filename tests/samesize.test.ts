// @wasmlib
// A rounded corner, then the edges round its top (or the foot of a pocket) by exactly as much: what people do more than anything else, and the hardest for a kernel, as
// the round's own corner shrinks to nothing: a ball there, or the tip of a cone. SMLib refuses most sizes of it outright (0.1, 0.3, 0.6, 0.7, 0.8…, whatever the last
// digit happens to be), and doing it here two corners in four came out as three creases that ran into a point. Held to the outline moved in by as much all the way up.
import { box, build, check } from "./lib"; await build([]);
import { blend, corners } from "../src/kernel/blend";
import { edgeSides } from "../src/kernel/meets";

const SIZES = [0.1, 0.3, 0.4, 0.6, 0.7, 0.8, 1.1, 1.25, 1.3, 1.6, 2.2, 2.5, 3, 3.3, 4.4], W = 30, D = 16, H = 12;
/** what's cut from round the top of a W × D outline whose corners are rounded `r`, or put in round the foot of a pocket that size */
const should = (r: number, R: number, kind: "fillet" | "chamfer") => { let v = 0; const n = 4000; for (let i = 0; i < n; i++) { const z = ((i + 0.5) / n) ** 2 * R, dz = ((2 * (i + 0.5)) / n / n) * R, k = kind === "chamfer" ? R - z : R - Math.sqrt(R * R - (R - z) ** 2), c = Math.max(0, r - k); v += (W * D - (4 - Math.PI) * r * r - ((W - 2 * k) * (D - 2 * k) - (4 - Math.PI) * c * c)) * dz; } return v; };
const block: any = (await build([box("b", W, D, H)])).shape("b"), pocket: any = (await build([box("b", W + 10, D + 10, H + 4), { ...box("p", W, D, H + 1, { at: [0, 0, 4] }), op: "cut", targets: ["b"] } as any])).shape("b");
const upright = (s: any) => s.edges.filter((e: any) => Math.abs(e.startPoint[2] - e.endPoint[2]) > 5 && Math.abs(e.startPoint[0]) < W / 2 + 1), level = (s: any, z: number) => s.edges.filter((e: any) => !e.degenerated && Math.abs(e.startPoint[2] - z) < 1e-6 && Math.abs(e.endPoint[2] - z) < 1e-6 && Math.abs(e.startPoint[0]) < W / 2 + 1 && Math.abs(e.startPoint[1]) < D / 2 + 1);

for (const [name, s, z, sign] of [["round the top of a block", block, H, -1], ["round the foot of a pocket", pocket, 4, 1]] as [string, any, number, number][]) for (const kind of ["fillet", "chamfer"] as const) {
  const off: string[] = []; let faces = 0; for (const r of SIZES) {
    const a = blend(s, upright(s), "fillet", r)!.shape, b = blend(a, level(a, z), kind, r), want = sign * should(r, r, kind), got = b ? b.shape.volume() - a.volume() : NaN; faces = b?.shape.faces.length ?? 0;
    if (!(Math.abs(got - want) < 2e-3 * r ** 3 + 1e-6 * a.volume()) || b!.size !== r) off.push(`${r}: ${got.toFixed(5)} for ${want.toFixed(5)}${b && b.size !== r ? ` (made at ${b.size})` : ""}`);
  }
  check(`${kind === "fillet" ? "rounded" : "bevelled"} ${name}, ${SIZES.length} sizes, each as big as the corners`, !off.length, off.join("; ") || `${faces} faces`);
}

// (and nearly as big: a bevel's own line, carried on up into the air, went past the middle of a corner hardly rounder than the bevel, and that cut too little off.
// A round bigger than the corner's has a smooth patch there, as other CAD programs put: only told to be near)
for (const kind of ["fillet", "chamfer"] as const) {
  const off: string[] = []; let n = 0; for (const [name, s, z, sign] of [["top", block, H, -1], ["foot", pocket, 4, 1]] as [string, any, number, number][]) for (const r of [0.3, 0.8, 1.3, 3.3]) for (const k of [0.9, 0.97, 1.03, 1.1, 1.4]) {
    const R = r * k, a = blend(s, upright(s), "fillet", r)!.shape, es = level(a, z), want = sign * should(r, R, kind), near = kind === "fillet" && k > 1 ? 0.06 : 2e-3;
    for (const [how, q] of [["", blend(a, es, kind, R)?.shape], [" (by itself)", kind === "fillet" && k > 1 ? null : corners(a, edgeSides(a).filter((x) => es.some((e: any) => e.isSame(x.e))), kind, R)]] as [string, any][]) {
      if (q === null) continue; n++; const got = q ? q.volume() - a.volume() : NaN; if (!(Math.abs(got - want) < near * R ** 3 + 1e-6 * a.volume())) off.push(`${name} ${R.toFixed(3)} on ${r}${how}: ${got.toFixed(5)} for ${want.toFixed(5)}`);
    }
  }
  check(`${kind === "fillet" ? "rounds" : "bevels"} a little smaller or bigger than the corners, ${n} of them`, !off.length, off.join("; "));
}
