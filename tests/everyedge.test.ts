// @wasmlib
// Everything on a part at once: every edge, every inside corner, every outside edge. Where a rib, a post or a boss meets a wall and a floor, several of them share each
// corner, and what comes out there must not hang on what else was picked. So each part is held to its edges and corners one by one (`bench/addup.ts` does all the parts
// there are), the corners to a ball rolled into them, and what's drawn and saved to the part itself. Most of what's here came out wrong without a word at some time: a
// shelf 0.7 of the bevel wide at each rib's foot, a corner that was another shape because of the order, a boss saved with an 850 mm³ piece missing.
import { build, check, K } from "./lib"; await build([]);
import { more } from "../bench/parts";
import { addUp } from "../bench/addup";
import { blend } from "../src/kernel/blend";
import { edgeSides, meetAt } from "../src/kernel/meets";
import { within } from "../src/kernel/geom";
const part = async (name: string): Promise<any> => (await build((more as any)[name])).shape("b");
const sharp = (s: any) => edgeSides(s).filter((x: any) => !x.e.degenerated && x.fs.length === 2 && x.fs[0] !== x.fs[1]).map((x: any) => ({ e: x.e, g: meetAt(s, x.e, x.fs).angle })).filter((q: any) => Math.abs(q.g - Math.PI) > 0.02);
const inside = (s: any) => sharp(s).filter((q: any) => q.g > Math.PI).map((q: any) => q.e), outside = (s: any) => sharp(s).filter((q: any) => q.g < Math.PI).map((q: any) => q.e);

for (const name of ["angle with a rib", "plus on a plate", "posts against the wall", "boss, straight ribs"]) {
  const s = await part(name), off: string[] = []; let n = 0;
  for (const kind of ["fillet", "chamfer"] as const) for (const pick of ["every edge", "inside corners", "outside edges"] as const) {
    if (name.startsWith("boss") && pick !== "every edge") continue; // (the longest of them, and the others are in this one)
    const r = addUp(s, kind, 0.8, pick); if (!r) continue; n++;
    if (r.got === null || !(Math.abs(r.got - r.want) <= r.room)) off.push(`${pick}, ${kind}: ${r.got?.toFixed(4) ?? "refused"} for ${r.want.toFixed(4)}`);
  }
  check(`${name}: ${n} lots of edges at once come to the same as one by one`, !off.length, off.join("; "));
}

// inside corners of bosses and posts, in cubes of the size (rounds and bevels; beside them OpenCascade's, where it makes them)
for (const [name, round, bevel] of [["boss with ribs that slope into it", 45.3, 139.455], ["boss, ribs with a flat top", 48.445, 143.28], ["boss, straight ribs", 46.167, 129.957], ["screw boss, ribs that slope into it", 36.41, 110.351], ["post in a box's corner", 63.227, 0], ["posts against the wall", 84.046, 161.792]] as [string, number, number][]) {
  const s = await part(name), off: string[] = [];
  for (const [kind, want] of [["fillet", round], ["chamfer", bevel]] as const) { if (!want) continue; const got = within(() => { const r = blend(s, inside(s), kind, 1); return r ? r.shape.volume() - s.volume() : NaN; }, () => []); if (!(Math.abs(got - want) < 0.02)) off.push(`${kind} ${got.toFixed(4)} for ${want}`); }
  check(`${name}: every inside corner at once, 1 mm`, !off.length, off.join("; "));
}

// A rib drawn from the boss's outline: the boss curves back from where it starts, so it has 0.16 mm of flat beside the boss, and then slopes. A round up the corner there
// ends partly on each, one along the top takes the flat bit in: held to the same worked out by adding up small bits of it (OpenCascade refuses all of these but the slope's
// edge, which it gives back unsound; SMLib left a fin up to 2.4 mm high standing over the slope behind a bevel, without a word)
{
  const s = await part("boss with four ribs"), off: string[] = [], E = (z0: number, z1: number, L: number, bent = false) => sharp(s).filter(({ e }: any) => (e.geomType === "CIRCLE") === bent && Math.abs(e.length - L) < 0.02 && Math.min(e.startPoint[2], e.endPoint[2]) > z0 && Math.max(e.startPoint[2], e.endPoint[2]) < z1).map((q: any) => q.e);
  const up = E(4, 23, 17), top = E(21.9, 22.1, 1.512, true), slope = E(4, 23, 22.67); if (up.length !== 8 || top.length !== 8 || slope.length !== 8) off.push(`${up.length}, ${top.length} and ${slope.length} edges`);
  const got = (es: any[], kind: "fillet" | "chamfer", R: number) => within(() => { const r = blend(s, es, kind, R); return r ? (r.shape.volume() - s.volume()) / R / R : NaN; }, () => []);
  for (const [what, es, kind, R, want] of [["round up the side", up, "fillet", 0.2, 2.0774], ["round up the side", up, "fillet", 0.4, 2.0014], ["round up the side", up, "fillet", 1.2, 1.7365], ["round up the side", up, "fillet", 2, 1.5269], ["bevel up the side", up, "chamfer", 0.4, 8.1538], ["bevel up the side", up, "chamfer", 1.2, 7.7648], ["bevel up the side", up, "chamfer", 2, 7.3472], ["round along the slope", slope, "fillet", 0.8, -4.8228], ["round along the top", top, "fillet", 0.8, 0.0667]] as any[]) { const v = got([es[0]], kind, R); if (!(Math.abs(v - want) < 4e-4 * Math.max(1, Math.abs(want)))) off.push(`${what} ${R}: ${v.toFixed(4)} for ${want}`); }
  const all = got(inside(s), "fillet", 0.8); if (!(Math.abs(all - 47.8) < 0.01)) off.push(`every inside corner: ${all.toFixed(4)} for 47.8`);
  const r = await build([...(more as any)["boss with four ribs"], { id: "f", type: "fillet", name: "f", edges: inside(s).map((e: any) => ({ body: "b", p: e.pointAt(0.5) })), faces: [], bodies: [], pickMode: "edges", radius: "0.4", distance: "0.4" } as any]); if (!r.problems.some((t: string) => t.includes("strip only 0.16 mm wide"))) off.push(`said: ${r.problems.join("; ") || "nothing"}`);
  check("ribs drawn from a boss's outline", !off.length, off.join("; "));
}

// bevels leave nothing level and nothing upright of their own: all of it leans
for (const name of ["angle with a rib", "boss, straight ribs"]) {
  const s = await part(name), r = blend(s, sharp(s).map((q: any) => q.e), "chamfer", 0.8)?.shape, bad = !r ? ["refused"] : r.faces.filter((f: any) => f.geomType === "PLANE" && f.area() < 4 && (() => { const n = f.normalAt(f.center); return n.some((c: number) => Math.abs(Math.abs(c) - 1) < 1e-6); })()).map((f: any) => `${f.area().toFixed(3)} mm² at ${f.center.map((c: number) => c.toFixed(1)).join(",")}`);
  check(`${name}: every edge bevelled, no shelf left at a corner`, !bad.length, bad.slice(0, 3).join("; "));
}

// a ball that size, standing in the corner where a rib meets wall and floor and its own edge is rounded as well: its middle is as far from the part as it's big, wherever on the round it touches
{
  const s = await part("angle with a rib"), off: string[] = []; let n = 0;
  for (const R of [0.3, 0.5, 1.2]) {
    const all = sharp(s), out = blend(s, all.filter((q: any) => q.g < Math.PI).map((q: any) => q.e), "fillet", R)!.shape as any, r = blend(s, all.map((q: any) => q.e), "fillet", R)?.shape as any; if (!r) { off.push(`${R} refused`); continue; }
    let worst = 0; for (const f of r.faces) if (f.geomType === "BSPLINE_SURFACE") for (const [u, v] of [[0.2, 0.2], [0.5, 0.5], [0.8, 0.3], [0.3, 0.8], [0.7, 0.7]]) {
      const p = f.pointOnSurface(u, v); if (K.distance(K.vertex(p), f) > 1e-6) continue; const m = f.normalAt(p), c = p.map((q: number, i: number) => q + m[i] * R), d = K.distance(K.vertex(c), out); n++; worst = Math.max(worst, Math.abs(d - R)); }
    if (worst > 0.02 * R) off.push(`${R} mm: ${worst.toFixed(4)} mm off`);
  }
  check(`angle with a rib: a ball fits every rounded corner (${n} places)`, !off.length && n > 10, off.join("; "));
}

// small rounds in corners whose other edges are rounded already: the same shape as big ones, only smaller
{
  const s = await part("boss, straight ribs"), a = blend(s, outside(s), "fillet", 0.5)!.shape as any, es = inside(a), off: string[] = []; let n = 0;
  for (const e of es.slice(0, 12)) {
    const [big, ...small] = [0.4, 0.2, 0.1].map((R) => within(() => { const r = blend(a, [e], "fillet", R)?.shape as any; return r && r.solids().length === 1 && r.isValid() ? (r.volume() - a.volume()) / R / R : NaN; }, () => []));
    n++; if (!(big > 0.2) || small.some((v) => !(Math.abs(v / big - 1) < 0.05))) off.push(`${(e as any).geomType} ${(e as any).length.toFixed(1)}: ${[big, ...small].map((v) => v.toFixed(3)).join(", ")}`);
  }
  check(`small rounds in corners beside rounded edges, ${n} corners at 0.4, 0.2 and 0.1 mm`, !off.length, off.slice(0, 4).join("; "));
}

// what's drawn and what's saved holds as much as the part does
{
  const s = await part("boss with ribs that slope into it"), r = blend(s, inside(s).slice(0, 13), "fillet", 0.2)?.shape as any, off: string[] = [];
  const held = (m: any) => { const p = m.vertices, t = m.triangles; let v = 0; for (let i = 0; i < t.length; i += 3) { const [a, b, c] = [t[i], t[i + 1], t[i + 2]].map((q: number) => [p[3 * q], p[3 * q + 1], p[3 * q + 2]]); v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; } return v; };
  if (!r) off.push("refused"); else for (const o of [{ tolerance: 0.01, angularTolerance: 0.2 }, { tolerance: 0.05, angularTolerance: 0.3 }, { tolerance: 0.1, angularTolerance: 0.5 }]) for (const how of ["displayMesh", "mesh"] as const) { const m = r[how](o), v = held(m), V = r.volume(); if (Math.abs(v - V) > 3e-3 * V || m.wrong) off.push(`${how} at ${o.tolerance}: ${v.toFixed(1)} for ${V.toFixed(1)}`); }
  check("a boss with tiny edges round its side is drawn and saved whole", !off.length, off.join("; "));
}
