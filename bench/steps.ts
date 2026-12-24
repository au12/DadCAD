// Random everyday steps for the checks that build parts step by step (stepfuzz.ts against OpenCascade, sameness.ts against the
// same part turned and scaled): a generator started from a seed, and a step for the part as it stands.
import { box, build, cylinder, K, polySketch, XY } from "../tests/lib";
import { edgeSides } from "../src/kernel/meets";
let seed = 17;
export const start = (from: number) => { seed = from * 7919 + 17; };
export const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
export const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
export const size = (lo: number, hi: number, st = 0.5) => lo + Math.round((rnd() * (hi - lo)) / st) * st;
export const ALL = ["join box", "join box", "cut box", "cut box", "join cylinder", "cut cylinder", "hole", "fillet edge", "fillet edge", "fillet face", "chamfer edge", "chamfer edge", "shell", "draft", "revolve", "revolve", "loft", "sweep", "push", "push", "pull taper", "mirror", "repeat", "ring repeat", "split", "scale", "turn"];
/** (`SLANT=1`: blocks with sides at 45°, 30° and 60° among them too, so bevels and rounds lie beside and parallel to slanted sides) */
export const SLANTED = [...ALL, "join slanted", "join slanted", "join slanted", "cut slanted", "cut slanted", "fillet edge", "chamfer edge", "chamfer edge"];
export const KINDS = process.env.KINDS ? process.env.KINDS.split(",") : process.env.SLANT ? SLANTED : ALL;
const plane = (origin: number[], normal: number[], xDir: number[]) => ({ origin, normal, xDir });
const hole = (o: any) => ({ type: "hole", plane: XY, points: [["0", "0"]], kind: "simple", fit: "exact", diameter: "5", depth: "8", through: true, flat: true, cbDiameter: "10", cbDepth: "3", csDiameter: "10", csAngle: "90", tapped: false, targets: ["b"], ...o });
const profile = (sketch: string) => ({ sketch, seeds: "all" });
const circle = (id: string, x: number, y: number, r: number, pl: any) => ({ id, name: id, type: "sketch", plane: pl, points: [{ id: `${id}c`, x, y }], entities: [{ id: `${id}o`, kind: "circle", c: `${id}c`, r }], constraints: [], dimensions: [] });
export type Out = { err: string | null; vol: number; valid: boolean; ms: number; shape: any; t: any };
export async function run(feats: any[], last: string): Promise<Out> {
  const t0 = performance.now();
  try {
    const t = await build(feats), s: any = t.shape("b"), st = t.r.status.find((x: any) => x.id === last);
    let vol = 0, valid = false;
    try { vol = s ? t.r.bodies.reduce((a: number, b: any) => a + t.volume(b.id), 0) : 0; valid = !!s && s.isValid(); } catch (e: any) { return { err: `volume: ${e?.message ?? e}`, vol: 0, valid: false, ms: performance.now() - t0, shape: s, t }; }
    return { err: st?.error ?? null, vol, valid, ms: performance.now() - t0, shape: s, t };
  } catch (e: any) { return { err: `threw: ${e?.message ?? e}`, vol: 0, valid: false, ms: performance.now() - t0, shape: null, t: null }; }
}
/** a first block or rod */
export const first = () => { const W = size(20, 60, 1), D = size(20, 50, 1), H = size(5, 30, 1); return rnd() < 0.8 ? box("b", W, D, H) : cylinder("b", Math.min(W, D), H); };
/** a place well inside a face, as a tap is (a ring's middle isn't on it, and the nearest place that is lies on its edge): the middle of its biggest triangle */
function inIt(s: any, i: number): number[] | null {
  const m = s.displayMesh({ tolerance: 0.05, angularTolerance: 0.3 }), g = m.faceGroups[i]; if (!g?.count) return null; let best: number[] | null = null, most = 0;
  for (let t = g.start; t < g.start + g.count; t += 3) { const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((q) => m.vertices[3 * m.triangles[t + k] + q])), u = b.map((x, k) => x - a[k]), w = c.map((x, k) => x - a[k]), n = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]); if (n > most) { most = n; best = a.map((x, k) => (x + b[k] + c[k]) / 3); } }
  return best;
}
/** a random step for the part as it stands: the features to add (sketches first, the step last), or null */
export function step(kind: string, id: string, ref: Out, bb: number[][]): any[] | null {
  const [lo, hi] = bb, at = [size(lo[0] + 2, hi[0] - 2, 1), size(lo[1] + 2, hi[1] - 2, 1), pick([0, hi[2], size(0, Math.max(1, hi[2] - 1), 1)])], op = pick(["join", "cut"]);
  // (not the line where a round side starts: it isn't drawn, so nobody can pick it)
  const edges: any[] = ref.shape ? edgeSides(ref.shape).filter((x) => !x.e.degenerated && x.fs.length === 2 && x.fs[0] !== x.fs[1]).map((x) => x.e) : [], faces: any[] = ref.shape?.faces ?? [], named = (o: any) => ({ id, name: id, ...o });
  const flat = faces.filter((f) => { try { return f.geomType === "PLANE"; } catch { return false; } }), aFace = (l: any[]) => { const f = pick(l), v = K.vertex(inIt(ref.shape, faces.indexOf(f)) ?? f.center); return { body: "b", p: K.closest(v, f)?.p2 ?? f.center }; };
  switch (kind) {
    case "join box": return [box(id, size(4, 30, 1), size(4, 30, 1), size(2, 20, 1), { op: "join", targets: ["b"], at })];
    case "cut box": return [box(id, size(3, 30, 1), size(3, 30, 1), size(2, 20, 1), { op: "cut", targets: ["b"], at })];
    case "join slanted": case "cut slanted": { // a box with a corner cut off, a hexagon, a wedge or a trapezium, pushed up
      const w = size(6, 24, 1), d = size(6, 24, 1), c = size(2, Math.min(w, d) - 2, 1), r = size(4, 12, 1), t = pick([Math.tan(Math.PI / 6), 1, Math.tan(Math.PI / 3)]);
      const pts = pick([[[0, 0], [w, 0], [w, d - c], [w - c, d], [0, d]], Array.from({ length: 6 }, (_, i) => [r * Math.cos((i * Math.PI) / 3), r * Math.sin((i * Math.PI) / 3)]), [[0, 0], [w, 0], [0, w * t]], [[0, 0], [w + 6, 0], [w + 6 - Math.min(3, d * t), Math.min(3, d * t) / t], [Math.min(3, d * t), Math.min(3, d * t) / t]]]);
      return [polySketch(`${id}k`, pts, plane([at[0], at[1], at[2]], pick([[0, 0, 1], [0, 0, 1], [0, -1, 0]]), [1, 0, 0])), named({ type: "extrude", profile: profile(`${id}k`), mode: "one", distance: String(size(3, 15, 1)), distance2: "0", taper: "0", op: kind[0] === "j" ? "join" : "cut", targets: ["b"] })];
    }
    case "join cylinder": return [cylinder(id, size(3, 24, 1), size(2, 20, 1), { op: "join", targets: ["b"], at })];
    case "cut cylinder": return [cylinder(id, size(2, 20, 1), size(2, 25, 1), { op: "cut", targets: ["b"], at })];
    case "hole": return [named(hole({ plane: plane([0, 0, hi[2]], [0, 0, 1], [1, 0, 0]), points: [[String(at[0]), String(at[1])]], kind: pick(["simple", "counterbore", "countersink"]), diameter: pick(["3", "3.4", "4.5", "5", "6.6"]) }))];
    case "fillet edge": case "chamfer edge": {
      if (!edges.length) return null; const es = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => pick(edges)).map((e: any) => ({ body: "b", p: e.pointAt(0.5) }));
      return [kind[0] === "f" ? named({ type: "fillet", edges: es, radius: String(pick([0.5, 1, 1.5, 2, 3])) }) : named({ type: "chamfer", edges: es, distance: String(pick([0.5, 1, 1.5, 2])) })];
    }
    case "fillet face": return faces.length ? [named({ type: "fillet", edges: [], faces: [aFace(faces)], bodies: [], pickMode: "faces", radius: String(pick([0.5, 1, 2])) })] : null;
    case "shell": { const top = flat.filter((f) => Math.abs(f.center[2] - hi[2]) < 1e-6); return top.length ? [named({ type: "shell", body: "b", faces: [aFace([top[0]])], thickness: String(pick([1, 1.2, 2, 3])) })] : null; }
    case "draft": { const s = flat.filter((f) => Math.abs(f.normalAt(f.center)[2]) < 1e-6); return s.length ? [named({ type: "draft", faces: [aFace(s)], angle: String(pick([1, 2, 5, 10])), pull: "Z", flip: false, neutral: pick(["base", "top"]) })] : null; }
    case "revolve": { // a many-sided outline beside its axis, now and then touching it, all the way round or part of it
      const x0 = pick([0, 0, 2, 5]), w = size(3, 12, 1), h = size(4, 16, 1), pts = pick([[[x0, 0], [x0 + w, 0], [x0 + w, h], [x0, h]], [[x0, 0], [x0 + w, 0], [x0 + w / 2, h], [x0, h]], [[x0, 0], [x0 + w, h / 3], [x0 + w, h], [x0 + 1, h]]]);
      return [polySketch(`${id}k`, pts, plane([at[0], at[1], at[2]], [0, -1, 0], [1, 0, 0])), named({ type: "revolve", profile: profile(`${id}k`), axis: "Y", angle: String(pick([360, 360, 90, 180, 270, 57])), op, targets: ["b"] })];
    }
    case "loft": { // a rectangle or a circle to another, one above the other
      const z = at[2], H = size(5, 20, 1), one = (k: string, dz: number) => { const pl = plane([at[0], at[1], z + dz], [0, 0, 1], [1, 0, 0]); if (rnd() < 0.5) return circle(k, size(-2, 2, 1), size(-2, 2, 1), size(3, 8), pl); const a = size(3, 9), b = size(3, 9); return polySketch(k, [[-a, -b], [a, -b], [a, b], [-a, b]], pl); };
      return [one(`${id}a`, 0), one(`${id}c`, H), named({ type: "loft", sections: [`${id}a`, `${id}c`], ruled: rnd() < 0.5, op, targets: ["b"] })];
    }
    case "sweep": { // a small outline along a bent line
      const r = size(1, 3), L = size(8, 25, 1), K = size(6, 20, 1), a = pick([30, 45, 60, 90]) * Math.PI / 180, base = plane([at[0], at[1], at[2]], [0, 0, 1], [1, 0, 0]);
      const prof = rnd() < 0.5 ? circle(`${id}p`, 0, 0, r, base) : polySketch(`${id}p`, [[-r, -r], [r, -r], [r, r], [-r, r]], base);
      const path = { id: `${id}w`, name: `${id}w`, type: "sketch", plane: plane([at[0], at[1], at[2]], [0, -1, 0], [1, 0, 0]), points: [{ id: "q0", x: 0, y: 0 }, { id: "q1", x: 0, y: L }, { id: "q2", x: K * Math.sin(a), y: L + K * Math.cos(a) }], entities: [{ id: "l0", kind: "line", p1: "q0", p2: "q1" }, { id: "l1", kind: "line", p1: "q1", p2: "q2" }], constraints: [], dimensions: [] };
      return [prof, path, named({ type: "sweep", profile: profile(`${id}p`), path: `${id}w`, frenet: false, op, targets: ["b"] })];
    }
    case "push": return flat.length ? [named({ type: "pressPull", faces: [aFace(flat)], distance: String(pick([-3, -2, -1, 1, 2, 4])) })] : null;
    case "pull taper": { const a = size(3, 10), b = size(3, 10); return [polySketch(`${id}k`, [[-a, -b], [a, -b], [a, b], [-a, b]], plane([at[0], at[1], at[2]], [0, 0, 1], [1, 0, 0])), named({ type: "extrude", profile: profile(`${id}k`), mode: pick(["one", "one", "symmetric"]), distance: String(size(3, 15, 1)), distance2: "0", taper: String(pick([-10, -5, 5, 10])), op, targets: ["b"] })]; }
    case "mirror": return [named({ type: "mirror", bodies: ["b"], plane: pick(["XZ", "YZ"]), offset: String(pick([0, size(-5, 5, 1)])), join: true })];
    case "repeat": return [named({ type: "pattern", bodies: ["b"], kind: "linear", dir: pick(["X", "Y"]), count: String(pick([2, 3])), spacing: String(size((hi[0] - lo[0]) / 3, hi[0] - lo[0], 1)), count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: ["0", "0", "0"], angle: "360", join: true })];
    case "ring repeat": return [named({ type: "pattern", bodies: ["b"], kind: "circular", dir: "X", count: String(pick([2, 3, 4])), spacing: "0", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: [String(size(0, hi[0], 1)), "0", "0"], angle: "360", join: true })];
    case "split": return [named({ type: "split", body: "b", plane: pick(["XY", "XZ", "YZ"]), offset: String(size(1, 6, 0.5)) })];
    case "scale": return [named({ type: "scale", bodies: ["b"], factor: String(pick([0.5, 1.5, 2])), about: "origin" })];
    case "turn": return [named({ type: "move", bodies: ["b"], translate: ["1", "2", "0"], axis: pick(["X", "Y", "Z"]), angle: String(pick([15, 30, 90])), pivot: ["0", "0", "0"], copy: false })];
  }
  return null;
}
