// OpenSCAD import: files run by DadCAD's interpreter and built as real solids by the kernel.
import { build, check, near } from "./lib";
import { readFileSync } from "node:fs";
import opentype from "opentype.js";
import { setTextFont } from "../src/kernel/text";

// the font the kernel worker loads (the tests run without the worker)
{ const buf = readFileSync(new URL("../src/assets/fonts/Roboto-Bold.ttf", import.meta.url)); setTextFont(opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))); }

const scad = (source: string, vars: Record<string, string> = {}, opts: Record<string, any> = {}) =>
  ({ id: "s", name: "S", type: "scad", fileName: "t.scad", source, vars, opts });
const vol = async (source: string, vars: Record<string, string> = {}, opts: Record<string, any> = {}) => {
  const t = await build([scad(source, vars, opts)]);
  return { v: t.r.bodies.length ? t.volume("s") : NaN, t };
};
const PI = Math.PI;

for (const [name, src, want, tol] of [
  ["cube", "cube([10, 20, 30]);", 6000, 1e-6],
  ["cube centred, translated, rotated", "translate([5, 0, 0]) rotate([30, 45, 60]) cube(10, center = true);", 1000, 1e-6],
  ["difference: a block with a bore", "difference() { cube(20, center = true); cylinder(r = 5, h = 30, center = true); }", 8000 - PI * 25 * 20, 1e-4],
  ["union of overlapping parts", "union() { cube([20, 10, 10]); translate([10, 0, 0]) cube([20, 10, 10]); }", 3000, 1e-6],
  ["intersection", "intersection() { cube(10); translate([5, 5, 5]) cube(10); }", 125, 1e-6],
  ["sphere", "sphere(r = 5);", (4 / 3) * PI * 125, 1e-3],
  ["sphere stretched into an ellipsoid", "scale([2, 1, 1]) sphere(5);", (4 / 3) * PI * 10 * 5 * 5, 1e-3],
  ["cone", "cylinder(h = 12, r1 = 6, r2 = 0);", (PI * 36 * 12) / 3, 1e-3],
  ["hex prism from $fn = 6", "cylinder(r = 5, h = 10, $fn = 6);", ((3 * Math.sqrt(3)) / 2) * 25 * 10, 1e-3],
  ["elliptic cylinder from a scale", "scale([1, 2, 1]) cylinder(r = 5, h = 10);", PI * 5 * 10 * 10, 1e-3],
  ["linear_extrude of a circle", "linear_extrude(height = 10) circle(r = 5);", PI * 25 * 10, 1e-3],
  ["linear_extrude tapered (scale)", "linear_extrude(height = 10, scale = 0.5) circle(r = 5);", (10 * PI * 25 * (1 + 0.5 + 0.25)) / 3, 2e-3],
  ["linear_extrude twisted keeps its volume", "linear_extrude(height = 10, twist = 90) square(10, center = true);", 1000, 2e-2],
  ["linear_extrude of a polygon with a hole", "linear_extrude(5) polygon(points = [[0,0],[20,0],[20,20],[0,20],[5,5],[15,5],[15,15],[5,15]], paths = [[0,1,2,3],[4,5,6,7]]);", (400 - 100) * 5, 1e-6],
  ["2D booleans before extruding", "linear_extrude(4) difference() { square(20); translate([10, 10]) circle(r = 4); }", (400 - PI * 16) * 4, 1e-3],
  ["rotate_extrude: a torus", "rotate_extrude() translate([10, 0]) circle(r = 2);", 2 * PI * PI * 10 * 4, 1e-3],
  ["rotate_extrude part of a turn", "rotate_extrude(angle = 90) translate([10, 0]) square([2, 5]);", (PI / 4) * (12 * 12 - 100) * 5, 1e-3],
  ["modules, for loops and mirror", "module peg(h) cylinder(r = 1, h = h); for (i = [0:3]) translate([i * 10, 0, 0]) cube(5); mirror([1, 0, 0]) translate([5, 0, 0]) peg(10);", 4 * 125 + PI * 10, 1e-3],
  ["polyhedron (a tetrahedron)", "polyhedron(points = [[0,0,0],[10,0,0],[0,10,0],[0,0,10]], faces = [[0,1,2],[0,3,1],[0,2,3],[1,3,2]]);", 1000 / 6, 1e-3],
] as [string, string, number, number][]) {
  const { v, t } = await vol(src);
  check(`OpenSCAD: ${name}`, !t.problems.length && near(v, want, tol), `${t.problems.join("; ")} volume ${v} want ${want}`);
}

// Customizer values: the file's own, then the step's (a number or an expression), then an on/off one
{
  const src = `width = 20; // [10:100]\nhollow = false;\nmodule body() cube([width, 10, 10]);\ndifference() { body(); if (hollow) translate([1, 1, 1]) cube([width - 2, 8, 20]); }`;
  const a = await vol(src);
  check("OpenSCAD Customizer: the file's own value", near(a.v, 2000, 1e-6), String(a.v));
  const b = await vol(src, { width: "3 * 10" });
  check("OpenSCAD Customizer: an expression overrides it", near(b.v, 3000, 1e-6), String(b.v));
  const c = await vol(src, { width: "30" }, { hollow: true });
  check("OpenSCAD Customizer: an on/off value", near(c.v, 3000 - 28 * 8 * 9, 1e-6), String(c.v));
}

// what it can't make is refused with a reason
{
  const t = await build([scad("surface(file = \"map.dat\");")]);
  check("OpenSCAD: surface() is refused with a reason", t.problems.some((p) => /surface/.test(p)), t.problems.join("; "));
}
{
  const t = await build([scad("cube(10);\nsphere(3;")]);
  check("OpenSCAD: a syntax error says where", t.problems.some((p) => /line|Line/.test(p)), t.problems.join("; "));
}

// offset(), hull() and text(), made natively
for (const [name, src, want, tol] of [
  ["offset(r) rounds outward", "linear_extrude(1) offset(r = 2) square(10);", 100 + 80 + PI * 4, 1e-4],
  ["offset(delta) keeps corners sharp", "linear_extrude(1) offset(delta = 2) square(10);", 196, 1e-6],
  ["offset(delta, chamfer) cuts corners", "linear_extrude(1) offset(delta = 2, chamfer = true) square(10);", 196 - 4 * 2, 1e-4],
  ["offset(r) negative shrinks", "linear_extrude(1) offset(r = -1) square(10);", 64, 1e-4],
  ["offset scaled with its shape", "linear_extrude(1) scale(2) offset(delta = 1) square(5);", 14 * 14, 1e-6],
  ["2D hull of two circles is a slot", "linear_extrude(1) hull() { circle(5); translate([20, 0]) circle(5); }", 200 + PI * 25, 1e-5],
  ["2D hull of squares", "linear_extrude(1) hull() { square(2); translate([8, 8]) square(2); }", 100 - 2 * (8 * 8) / 2, 1e-6],
  ["3D hull of cylinders: an exact rounded plate", "hull() for (x = [0, 20], y = [0, 10]) translate([x, y, 0]) cylinder(r = 3, h = 5);", (26 * 16 - (4 - PI) * 9) * 5, 1e-5],
  ["3D hull of cubes", "hull() { cube(10); translate([20, 0, 0]) cube(10); }", 3000, 1e-6],
  ["3D hull of spheres: a capsule", "hull() { sphere(5); translate([20, 0, 0]) sphere(5); }", PI * 25 * 20 + (4 / 3) * PI * 125, 3e-2],
  ["3D hull of a cylinder and a sphere", "hull() { cylinder(r = 5, h = 2); translate([0, 0, 10]) sphere(2); }", 0, 0],
] as [string, string, number, number][]) {
  const { v, t } = await vol(src);
  const ok = want > 0 ? near(v, want, tol) : v > 0;
  check(`OpenSCAD: ${name}`, !t.problems.length && ok, `${t.problems.join("; ")} volume ${v} want ${want}`);
}
{
  const { t } = await vol("hull() for (x = [0, 20], y = [0, 10]) translate([x, y, 0]) cylinder(r = 3, h = 5);");
  const types = new Set((t.shape("s")?.faces ?? []).map((f: any) => f.geomType));
  check("OpenSCAD: a hull of cylinders keeps real round corners", types.has("CYLINDRE"), [...types].join(","));
}
{
  const { v, t } = await vol(`linear_extrude(2) text("HELLO", size = 10);`);
  const b = t.r.bodies[0]?.bbox;
  const hgt = b ? b[1][1] - b[0][1] : 0, wid = b ? b[1][0] - b[0][0] : 0;
  check("OpenSCAD: text() makes letters about as tall as OpenSCAD's", !t.problems.length && v > 0 && hgt > 8 && hgt < 11 && wid > 30 && b[0][1] > -0.5, `${t.problems.join("; ")} h ${hgt} w ${wid} y0 ${b?.[0][1]}`);
}
{
  const { t } = await vol(`linear_extrude(2) text("Hi", size = 6, halign = "center", valign = "center");`);
  const b = t.r.bodies[0]?.bbox;
  check("OpenSCAD: text() centred", !t.problems.length && b && Math.abs((b[0][0] + b[1][0]) / 2) < 0.3 && Math.abs((b[0][1] + b[1][1]) / 2) < 0.3, `${t.problems.join("; ")} ${JSON.stringify(b)}`);
}

// minkowski() and resize(), made natively
for (const [name, src, want, tol] of [
  ["minkowski with a sphere rounds a box exactly", "minkowski() { cube(10); sphere(1); }", 1000 + 600 + 3 * PI * 10 + (4 / 3) * PI, 1e-4],
  ["minkowski with an upright cylinder rounds the corners", "minkowski() { cube([20, 10, 5]); cylinder(r = 2, h = 1); }", (200 + 4 * 30 + PI * 4) * 6, 1e-5],
  ["minkowski of two cubes", "minkowski() { cube(10); cube(2); }", 1728, 1e-6],
  ["minkowski in 2D with a circle", "linear_extrude(1) minkowski() { square(10); circle(2); }", 100 + 80 + PI * 4, 1e-5],
  ["minkowski in 2D of two squares", "linear_extrude(1) minkowski() { square(10); square(2); }", 144, 1e-6],
  ["resize a cube", "resize([20, 10, 5]) cube(1);", 1000, 1e-6],
  ["resize with auto keeps proportions", "resize([20, 0, 0], auto = true) sphere(5);", (4 / 3) * PI * 1000, 1e-3],
  ["resize a circle into an ellipse", "linear_extrude(1) resize([20, 10]) circle(5);", PI * 10 * 5, 1e-4],
] as [string, string, number, number][]) {
  const { v, t } = await vol(src);
  check(`OpenSCAD: ${name}`, !t.problems.length && near(v, want, tol), `${t.problems.join("; ")} volume ${v} want ${want}`);
}
{
  const { t } = await vol("translate([5, 0, 0]) minkowski() { cube(10); translate([0, 0, 1]) sphere(1); }");
  const b = t.r.bodies[0]?.bbox;
  check("OpenSCAD: a minkowski sum lands where OpenSCAD puts it", !t.problems.length && b && near(b[0][0], 4, 1e-4) && near(b[1][0], 16, 1e-4) && near(b[0][2], 0, 1e-4) && near(b[1][2], 12, 1e-4), `${t.problems.join("; ")} ${JSON.stringify(b)}`);
}
{
  const { t } = await vol("minkowski() { cube(10); sphere(1); }");
  const types = new Set((t.shape("s")?.faces ?? []).map((f: any) => f.geomType));
  check("OpenSCAD: rounding by a sphere makes real round edges and corners", types.has("CYLINDRE") && types.has("SPHERE"), [...types].join(","));
}
