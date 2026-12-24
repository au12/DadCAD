// A mesh kept as a mesh: any closed one comes in, however many triangles it has, with its flat areas as faces; what's cut out
// of it and joined to it is done on its triangles (kernel/geom/wasmlib/facets.ts). All held to plain geometry.
import { build, check, cylinder, K, near } from "./lib";
import { loadManifold } from "../src/mesh2solid/join";
import { MESH_MOST } from "../src/mesh2solid/mesh";
import { apart, crowdedEdges } from "../src/mesh2solid/repair";
import { withoutNeedles } from "../src/kernel/geom/wasmlib/facets";
import { meshVolume } from "../src/kernel/verify";
import { watertight } from "../src/kernel/engine";
import { asMesh, csgRun, silent } from "../bench/random";

type P3 = number[];
/** triangles as an STL file, as a project keeps it */
function stl(tris: P3[][]): string {
  const dv = new DataView(new ArrayBuffer(84 + 50 * tris.length));
  dv.setUint32(80, tris.length, true);
  tris.forEach((t, i) => t.forEach((p, k) => p.forEach((x, q) => dv.setFloat32(84 + 50 * i + 12 + 12 * k + 4 * q, x, true))));
  return Buffer.from(dv.buffer).toString("base64");
}
/** a box's twelve triangles, seen from outside; `skip`: a side left out (0…5: x−, x+, y−, y+, z−, z+) */
function boxTris(lo: P3, hi: P3, skip = -1): P3[][] {
  const at = (i: number) => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  const sides = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return sides.flatMap((s, k) => (k === skip ? [] : [[at(s[0]), at(s[1]), at(s[2])], [at(s[0]), at(s[2]), at(s[3])]]));
}
/** a ball cut into `n` rings of `2n` */
function ballTris(r: number, n: number): P3[][] {
  const at = (i: number, j: number) => { const a = (Math.PI * i) / n, b = (Math.PI * j) / n; return i === 0 ? [0, 0, r] : i === n ? [0, 0, -r] : [r * Math.sin(a) * Math.cos(b), r * Math.sin(a) * Math.sin(b), r * Math.cos(a)]; };
  const out: P3[][] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < 2 * n; j++) {
    const a = at(i, j), b = at(i + 1, j), c = at(i + 1, (j + 1) % (2 * n)), d = at(i, (j + 1) % (2 * n));
    if (i < n - 1) out.push([a, b, c]);
    if (i > 0) out.push([a, c, d]);
  }
  return out;
}
const bring = (tris: P3[][], ...more: any[]) => build([{ id: "m", name: "m", type: "import", format: "stl", fileName: "m.stl", data: stl(tris) }, ...more]);
const said = (t: any) => t.r.status.map((s: any) => s.error ?? s.warning ?? "").join("");

if (K.name === "wasmlib") {
  {
    const t = await bring(boxTris([0, 0, 0], [30, 20, 10])), s: any = t.shape("m");
    check("a box as twelve triangles comes in as a box of six faces", !!s && s.faces.length === 6 && s.edges.length === 12 && near(s.volume(), 6000, 1e-9), `${s?.faces.length} faces, ${s?.volume()}`);
  }
  {
    // 39,600 triangles: thinned, and it says by how much
    const n = 100, R = 20, t = await bring(ballTris(R, n), cylinder("c", 8, 60, { op: "cut", targets: ["m"], at: [0, 0, -30] })), s: any = t.shape("m"), note = said(t);
    const whole = await bring(ballTris(R, n)), v = (whole.shape("m") as any).volume(), exact = (4 / 3) * Math.PI * (R * R - 16) ** 1.5;
    check(`a ball of 39,600 triangles comes in, thinned to ${MESH_MOST.toLocaleString("en-US")} or fewer`, !whole.problems.length && (whole.shape("m") as any).faces.length <= MESH_MOST && near(v, (4 / 3) * Math.PI * R ** 3, 2e-3), `${v}`);
    const off = +(/moved more than ([\d.]+) mm/.exec(note)?.[1] ?? NaN);
    check("…and says how far that moved its surface at the most, under a twentieth of a millimetre", off > 0 && off < 0.05, note);
    check("…a hole goes through it", !t.problems.length && !!s && near(s.volume(), exact, 3e-3), `${s?.volume()} for ${exact}`);
    const m = s.mesh({ tolerance: 0.05, angularTolerance: 0.3 });
    check("…it exports without a gap, and draws no line round every facet", watertight(m.vertices, m.triangles) && near(meshVolume(m), s.volume(), 1e-6));
    // (the hole's rims are drawn, 4 mm from its axis; anywhere else a facet or two may turn a little sharper than the rest)
    const e = s.displayEdges({ tolerance: 0.05, angularTolerance: 0.3 }), lines = e.edgeGroups.flatMap((g: any, i: number) => (e.quiet[i] ? [] : [Math.hypot(e.lines[3 * g.start], e.lines[3 * g.start + 1])]));
    const rim = lines.filter((r: number) => Math.abs(r - 4) < 0.02).length;
    check("…only round the hole's two rims", rim > 100 && lines.length - rim < 0.002 * e.edgeGroups.length, `${rim} there, ${lines.length - rim} elsewhere, of ${e.edgeGroups.length}`);
    // kept between sessions, it's still a mesh kept as a mesh
    const back: any = K.deserialize(s.serialize());
    check("…and put away and fetched again it's the same", back.facets === true && back.faces.length === s.faces.length && near(back.volume(), s.volume(), 1e-9));
  }
  {
    // a lid on a box, the wall between the two drawn once
    const t = await bring([...boxTris([0, 0, 0], [20, 20, 10], 5), ...boxTris([0, 0, 10], [20, 20, 13], 4), ...boxTris([0, 0, 0], [20, 20, 10]).slice(10)]), s: any = t.shape("m");
    check("a wall left inside, drawn once, is dropped: one solid", !!s && s.solids().length === 1 && s.faces.length === 6 && near(s.volume(), 5200, 1e-9), `${said(t)} ${s?.faces.length} faces, ${s?.volume()}`);
  }
  {
    const t = await bring([...boxTris([0, 0, 0], [10, 10, 10]), ...boxTris([10, 10, 0], [20, 20, 10])]), s: any = t.shape("m");
    check("two boxes that touch along an edge are two solids", !!s && s.solids().length === 2 && near(s.volume(), 2000, 1e-9), `${said(t)} ${s?.volume()}`);
  }
  {
    const t = await bring([...boxTris([0, 0, 0], [30, 30, 30]), ...boxTris([10, 10, 10], [20, 20, 20]).map((x) => [x[0], x[2], x[1]])]), s: any = t.shape("m");
    check("a hollow in a box stays one", !!s && near(s.volume(), 26000, 1e-9), `${s?.volume()}`);
    const u = await bring(boxTris([0, 0, 0], [30, 20, 10]).map((x) => [x[0], x[2], x[1]]));
    check("a mesh written inside out is turned the right way round", near((u.shape("m") as any)?.volume() ?? 0, 6000, 1e-9));
  }
  {
    // two triangles missing from a ball, touching at a corner: two gaps, not one
    const b = ballTris(10, 12), a = 200, at = b[a][0], other = b.findIndex((t, i) => i > a && t.filter((p) => b[a].includes(p) || b[a].some((q) => q.every((x, k) => x === p[k]))).length === 1);
    const t = await bring(b.filter((_, i) => i !== a && i !== other)), s: any = t.shape("m");
    check("gaps that touch at a corner are both closed", at.length === 3 && other > 0 && !!s && near(s.volume(), meshVolume({ vertices: b.flat(2), triangles: b.flat().map((_, i) => i) } as any), 1e-6), said(t));
  }
  {
    // four triangles on one edge
    const { weld } = await import("../src/mesh2solid/mesh"), m = weld(Float64Array.from([...boxTris([0, 0, 0], [10, 10, 10]), ...boxTris([10, 10, 0], [20, 20, 10])].flat(2))), p = apart(m);
    check("told apart, each has its own corners along the edge", crowdedEdges(m.F).size === 1 && !!p && p.V.length === m.V.length + 6 && !crowdedEdges(p.F).size);
    // a square whose side has a corner half way along it, taken in by a triangle of no width
    const V = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 5, 0, 0], F = withoutNeedles(V, Uint32Array.from([0, 4, 1, 0, 1, 2, 0, 2, 3]));
    const areas = [0, 1, 2].map((t) => { const [a, b, c] = [0, 1, 2].map((k) => V.slice(3 * F[3 * t + k], 3 * F[3 * t + k] + 3)); return ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2; });
    check("a triangle of no width gives its corner to the one beside it", areas.every((x) => x > 1) && near(areas.reduce((x, y) => x + y), 100, 1e-12), areas.join(", "));
  }
  {
    K.meshes?.(await loadManifold());
    // a flat ring: its two sides one face each, with a hole in them
    const ring: any = asMesh(K.cylinder(10, 4, [0, 0, 0], [0, 0, 1]).cut(K.cylinder(5, 10, [0, 0, -3], [0, 0, 1])));
    const flat = ring.faces.filter((f: any) => Math.abs(f.normalAt().at(-1)) > 0.99);
    check("a round plate with a hole, as a mesh: top and bottom are one face each", flat.length === 2 && near(ring.volume(), Math.PI * 75 * 4, 3e-3), `${flat.length}, ${ring.volume()}`);
    const { pos, neg } = ring.split({ origin: [0, 0, 1], normal: [0.3, 0, 1], xDir: [1, 0, 0] });
    check("…split, the two sides add up", near(pos.volume() + neg.volume(), ring.volume(), 1e-6) && pos.volume() > 100 && neg.volume() > 100);
    const r = await csgRun({ parts: 6, seed: 4, steps: 5, mesh: true });
    check(`cut, joined and overlapped at random, ${r.done} times: right every time`, r.done > 20 && !r.wrong.length && !silent(r.wrong).length && !r.volumes, r.text);
  }
}
