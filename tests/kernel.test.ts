// The geometry kernel boundary: the engine reaches the kernel only through src/kernel/geom (so a backend can be
// swapped), and the interface does what the engine counts on.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { check, near, oc } from "./lib";
import type { GeomKernel } from "../src/kernel/geom";
import { KERNEL_NAMES, loadKernel } from "./kernels";

// ---------------------------------------------------------------- nothing outside a backend imports a kernel library
{
  const root = fileURLToPath(new URL("../src", import.meta.url));
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : []; });
  const files = walk(root).map((p) => relative(root, p).replace(/\\/g, "/"));
  const src = (p: string) => readFileSync(join(root, p), "utf8");
  // the backends the tests and the benchmark compare against (OpenCascade 7 and 8, smlibwasm) import their libraries;
  // nothing else does — and nothing the app runs reaches those backends: OpenCascade left the app in v0.17
  const tests = /^kernel\/geom\/(occt|occtwasm|smlib)\//;
  const bad = files.filter((p) => !tests.test(p) && /from\s+["'](replicad|replicad-opencascadejs|occt-wasm|@classcad\/smlibwasm)["'/]/.test(src(p)));
  check("only the backends kept for comparison import OpenCascade or smlibwasm", !bad.length, bad.join(", "));
  const reach = files.filter((p) => !tests.test(p) && /(from\s+|import\(\s*)["'][./]*((kernel\/)?geom\/)?(occt|occtwasm|smlib)["'/]/.test(src(p)));
  check("nothing in the app reaches those backends", !reach.length, reach.join(", "));
}

// ---------------------------------------------------------------- what the engine counts on, from every backend
const kernels: GeomKernel[] = [];
for (const n of KERNEL_NAMES) {
  try { kernels.push(await loadKernel(n, oc)); } catch (e) { check(`${n}: loads`, false, String(e)); }
}
for (const K of kernels) {
  const ok = (name: string, pass: boolean, detail = "") => check(`${K.name}: ${name}`, pass, detail);
  const b = K.box(20, 10, 5);
  ok("a box is a solid of the right size", b.kind === "solid" && near(b.volume(), 1000) && b.faces.length === 6 && b.edges.length === 12);
  const bb = b.exactBbox();
  ok("a box stands on z = 0, centred on Z", near(bb[0][0], -10) && near(bb[1][1], 5) && near(bb[0][2], 0) && near(bb[1][2], 5), JSON.stringify(bb));
  // transforms may use up the shape: a clone keeps it
  const moved = b.clone().translate([0, 0, 10]);
  ok("a clone moves without the original", near(b.exactBbox()[0][2], 0) && near(moved.exactBbox()[0][2], 10));
  // booleans leave their inputs alone
  const hole = K.cylinder(2, 20, [0, 0, -5]);
  const cut = b.cut(hole);
  ok("a cut leaves both inputs as they were", near(b.volume(), 1000) && near(hole.volume(), Math.PI * 4 * 20, 1e-3) && near(cut.volume(), 1000 - Math.PI * 4 * 5, 1e-3));
  // cylinders of one size are made once and copied (WASMLib): each copy is its own, wherever it's put and moved
  {
    const c1 = K.cylinder(2, 20, [7, 0, -5]), c2 = K.cylinder(2, 20, [0, 7, -5], [0, 1, 0]);
    c1.translate([0, 0, 30]);
    const bb = c2.exactBbox(), again = K.cylinder(2, 20, [0, 0, -5]).exactBbox();
    ok("cylinders of one size come out where each is asked for", near(bb[0][1], 7, 1e-6) && near(bb[1][1], 27, 1e-6) && near(bb[0][2], -7, 1e-6) && near(again[0][2], -5, 1e-6) && near(again[1][0], 2, 1e-6), JSON.stringify([bb, again]));
  }
  // the round wall of the hole: a cylinder, internal, running the part's height
  const wall = cut.faces.find((f) => f.geomType === "CYLINDRE")!;
  const s = wall.surface();
  ok("a hole's wall is an internal cylinder with its axial extent", s.type === "CYLINDRE" && s.internal && near(s.radius, 2) && near(Math.abs(s.axialMax - s.axialMin), 5), JSON.stringify(s));
  const shaft = K.cylinder(2, 5).faces.find((f) => f.geomType === "CYLINDRE")!.surface();
  ok("a shaft's wall is not internal", shaft.type === "CYLINDRE" && !shaft.internal);
  // face order is stable: asking twice names the same faces
  const a1 = cut.faces.map((f) => f.center.map((x) => x.toFixed(6)).join()), a2 = cut.faces.map((f) => f.center.map((x) => x.toFixed(6)).join());
  ok("face order is stable", a1.join("|") === a2.join("|"));
  // fillet only the edges given
  const top = b.edges.filter((e) => near(e.startPoint[2], 5) && near(e.endPoint[2], 5));
  const r = b.fillet(top, 1);
  ok("fillet rounds just the given edges", r.faces.length === 6 + 4 && r.volume() < 1000 && r.isValid(), String(r.faces.length));
  // a profile on a plane, extruded, with a twist
  const sq = K.rect(4, 4).extrude({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, 10, { twist: 90 });
  ok("a twisted extrusion keeps its volume", near(sq.volume(), 160, 1e-3), String(sq.volume()));
  // a thread-like twist: a lobed ring (a hole in the profile) turned 3 turns and 30° over 6 mm. Its triangles, not
  // the volume the kernel reports, show the solid is closed, the right size, and turned the right way at the top
  const lobes: [number, number][] = [];
  for (let i = 0; i < 48; i++) { const a = (2 * Math.PI * i) / 48, r = 4 + 0.5 * Math.cos(3 * a); lobes.push([r * Math.cos(a), r * Math.sin(a)]); }
  lobes.push(lobes[0]);
  const ring = K.interpolated(lobes, 1e-4).cut(K.circle2(1.5));
  const XY = { origin: [0, 0, 0] as [number, number, number], xDir: [1, 0, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
  const area = ring.faces(XY).reduce((s, f) => s + f.area(), 0);
  const tw = ring.extrude(XY, 6, { twist: 1110 });
  const m = tw.mesh({ tolerance: 0.005, angularTolerance: 0.1 });
  const V = m.vertices, T = m.triangles;
  let mv = 0;
  for (let i = 0; i < T.length; i += 3) {
    const [a, b2, c] = [T[i] * 3, T[i + 1] * 3, T[i + 2] * 3];
    mv += (V[a] * (V[b2 + 1] * V[c + 2] - V[b2 + 2] * V[c + 1]) - V[a + 1] * (V[b2] * V[c + 2] - V[b2 + 2] * V[c]) + V[a + 2] * (V[b2] * V[c + 1] - V[b2 + 1] * V[c])) / 6;
  }
  // the top is the profile turned 30° anticlockwise (right-handed about the normal): the lobe tip that started at
  // (4.5, 0) is at 30° — turned the other way it would be at −30°, where there's no tip (they're 120° apart)
  const near2 = (x: number, y: number) => { let d = Infinity; for (let i = 0; i < V.length; i += 3) if (Math.abs(V[i + 2] - 6) < 1e-6) d = Math.min(d, Math.hypot(V[i] - x, V[i + 1] - y)); return d; };
  const c30 = Math.cos(Math.PI / 6), s30 = Math.sin(Math.PI / 6);
  const tip = near2(4.5 * c30, 4.5 * s30), wrongWay = near2(4.5 * c30, -4.5 * s30);
  ok("a twisted ring is one valid solid", tw.solids().length === 1 && tw.isValid(), `${tw.kind}, ${tw.solids().length} solids, valid ${tw.isValid()}`);
  ok("a twisted ring's triangles hold its area × height", near(mv, area * 6, 0.004), `${mv} vs ${area * 6}`);
  ok("a twisted ring's top is its profile, turned the right way", tip < 0.01 && wrongWay > 0.1, `${tip}, ${wrongWay}`);
  // distances, with points
  ok("distance from a point", near(K.distance([0, 0, 8], b), 3));
  const cl = K.closest(b, K.box(2, 2, 2).translate([0, 0, 7]));
  ok("closest points", !!cl && near(cl.d, 2) && near(cl.p1[2], 5) && near(cl.p2[2], 7));
  // round trip through the kernel's text form
  ok("serialize / deserialize", near(K.deserialize(cut.serialize()).volume(), cut.volume()));
}
