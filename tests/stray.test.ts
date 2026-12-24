// Faces whose edges lie off them, and faces that are a speck of their surface: what a part read from a mesh or another
// program's file is made of. SMLib's mesher divides a face's whole surface to the tolerance, and DadCAD's own remaking of a
// face laid that many points over the face alone, where the edges' own hair of room looked like a fault: a robot's
// leg from the corpus (DC-139) took 113,800 triangles where 15,400 do, weighed 0.7% too much in them, and at a finer
// setting used up the memory there was (until v0.28).
import { K, build, check, near, withWasmlib } from "./lib";
import type { V3 } from "../src/kernel/geom/api";
import { meshMass } from "../src/kernel/verify";
import { arc, coneSurface, frameOf, lineCurve, planeSurface, reverse } from "../src/kernel/geom/nurbs";
import { facesToBody } from "../src/kernel/geom/wasmlib";

const asked = [[0.05, 0.35], [0.02, 0.2], [0.01, 0.15], [0.005, 0.1], [0.002, 0.05]];
/** the triangles on each face, and their area */
const faces = (m: any, n: number) => Array.from({ length: n }, (_, i) => { const g = m.faceGroups[i], V = m.vertices, F = m.triangles; let area = 0; for (let k = g.start; k < g.start + g.count; k += 3) { const [a, b, c] = [F[k], F[k + 1], F[k + 2]].map((x) => [V[3 * x], V[3 * x + 1], V[3 * x + 2]]), u = b.map((x, j) => x - a[j]), w = c.map((x, j) => x - a[j]); area += Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]) / 2; } return { n: g.count / 3, area }; });

await build([]);
await withWasmlib(async () => {
  // a bar 35 × 5 × 4.5 with one long side a gentle curve of 250 mm radius: exact edges, the curved side turned about one end so
  // that at the other it's `off` further out than they are, and the top a hair above its own
  const R = 250, W = 35, D = 5, H = 4.5, cy = Math.sqrt(R * R - W * W / 4), half = Math.asin(W / 2 / R), segment = R * R * (half - Math.sin(half) * Math.cos(half));
  for (const [off, above] of [[0, 0], [0.02, 0.003], [0.05, 0.003], [0.2, 0.003]]) {
    const tilt = off / W, f = (z: number) => frameOf([W / 2, cy, z], [0, 0, 1], [1, 0, 0]), bow = (z: number) => arc(f(z), R, R, 1.5 * Math.PI - half, 1.5 * Math.PI + half);
    const p = (x: number, y: number, z: number): V3 => [x, y, z], line = (a: V3, b: V3) => lineCurve(a, b);
    const flat = (o: V3, z: V3, x: V3, curves: any[], ids: string[]) => ({ surface: planeSurface(frameOf(o, z, x), -60, 60, -60, 60), reversed: false, loops: [{ curves, senses: curves.map(() => 1), ids }] });
    const parts = [
      { surface: coneSurface(frameOf([(W / 2) * Math.cos(tilt) + cy * Math.sin(tilt), cy * Math.cos(tilt) - (W / 2) * Math.sin(tilt), 0], [0, 0, 1], [0, 1, 0]), R, 0, -1, H + 1), reversed: false, loops: [{ curves: [bow(0), line(p(W, 0, 0), p(W, 0, H)), reverse(bow(H)), line(p(0, 0, H), p(0, 0, 0))], senses: [1, 1, 1, 1], ids: ["a0", "q", "a1", "p"] }] },
      flat([0, 0, 0], [0, 0, -1], [1, 0, 0], [reverse(bow(0)), line(p(0, 0, 0), p(0, D, 0)), line(p(0, D, 0), p(W, D, 0)), line(p(W, D, 0), p(W, 0, 0))], ["a0", "s0", "b0", "r0"]),
      flat([0, 0, H + above], [0, 0, 1], [1, 0, 0], [bow(H), line(p(W, 0, H), p(W, D, H)), line(p(W, D, H), p(0, D, H)), line(p(0, D, H), p(0, 0, H))], ["a1", "r1", "b1", "s1"]),
      flat([W, 0, 0], [1, 0, 0], [0, 1, 0], [line(p(W, 0, 0), p(W, D, 0)), line(p(W, D, 0), p(W, D, H)), line(p(W, D, H), p(W, 0, H)), line(p(W, 0, H), p(W, 0, 0))], ["r0", "r", "r1", "q"]),
      flat([0, D, 0], [0, 1, 0], [1, 0, 0], [line(p(W, D, 0), p(0, D, 0)), line(p(0, D, 0), p(0, D, H)), line(p(0, D, H), p(W, D, H)), line(p(W, D, H), p(W, D, 0))], ["b0", "s", "b1", "r"]),
      flat([0, 0, 0], [-1, 0, 0], [0, 1, 0], [line(p(0, D, 0), p(0, 0, 0)), line(p(0, 0, 0), p(0, 0, H)), line(p(0, 0, H), p(0, D, H)), line(p(0, D, H), p(0, D, 0))], ["s0", "p", "s1", "s"]),
    ];
    const r = facesToBody(parts as any, Math.max(1e-3, 2 * off)), b: any = r.body, end = W * D + segment, want = end * H, side = 2 * half * R * H;
    check(`a bar whose curved side is ${off} mm out from its edges at one end: a solid`, r.solid && b.isValid() && b.faces.length === 6, `${r.solid} ${r.failed}`);
    if (!r.solid) continue;
    for (const [tolerance, angularTolerance] of asked) {
      const m = b.mesh({ tolerance, angularTolerance }), each = faces(m, b.faces.length), curved = b.faces.findIndex((x: any) => x.geomType !== "PLANE"), ends = each.filter((_, i) => i !== curved && Math.abs(b.faces[i].normalAt()?.[2] ?? 0) > 0.9);
      const v = meshMass(m).volume, room = side * off + end * tolerance + 1e-3;
      check(`…its mesh at ${tolerance}: no more triangles than the curve asks`, each[curved].n > 0 && each[curved].n <= 40 + 1.2 / Math.sqrt(tolerance) * 8, `${each[curved].n}`);
      check(`…at ${tolerance}: the right size`, Math.abs(v - want) <= room && Math.abs(each[curved].area - side) <= side * 0.01 && ends.every((e) => Math.abs(e.area - end) <= W * tolerance * 2 + 1e-3), `${v.toFixed(3)} for ${want.toFixed(3)} ± ${room.toFixed(3)}; the curve ${each[curved].area.toFixed(3)} for ${side.toFixed(3)}, the ends ${ends.map((e) => e.area.toFixed(3))} for ${end.toFixed(3)}`);
    }
  }

  // a strip 14 mm long and half a millimetre wide off a ball of 460 mm radius, over the ball's pole and well away from it
  const B = 460, z0 = 3 - B, top = (x: number, y: number) => z0 + Math.sqrt(B * B - (x - 7) ** 2 - (y - 0.25) ** 2);
  let exact = 0; for (let i = 0; i < 400; i++) for (let j = 0; j < 20; j++) exact += top((i + 0.5) * 14 / 400, (j + 0.5) * 0.5 / 20) * (14 / 400) * (0.5 / 20);
  for (const [name, turn] of [["over its pole", 0], ["on its side", 90]] as const) {
    const ball = K.sphere(B).rotate(turn, [0, 0, 0], [1, 0, 0]).translate([7, 0.25, z0]), s: any = K.boxBetween([0, 0, 0], [14, 0.5, 4]).intersect(ball);
    for (const [tolerance, angularTolerance] of [[0.01, 0.15], [0.002, 0.05], [0.0004, 0.03]]) {
      const m = s.mesh({ tolerance, angularTolerance }), n = m.triangles.length / 3, v = meshMass(m).volume;
      check(`a strip of a big ball, ${name}, at ${tolerance}`, s.faces.length === 6 && n <= 900 && near(v, exact, Math.max(1e-4, tolerance / 3)), `${s.faces.length} faces, ${n} triangles, ${v.toFixed(5)} for ${exact.toFixed(5)}`);
    }
  }
});
