// OpenSCAD import: files run by DadCAD's interpreter and built as real solids by the kernel.
import { build, check, near } from "./lib";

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
  const t = await build([scad("hull() { circle(5); translate([10, 0]) circle(5); }")]);
  check("OpenSCAD: hull() is refused with a reason", t.problems.some((p) => /hull/.test(p)), t.problems.join("; "));
}
{
  const t = await build([scad("cube(10);\nsphere(3;")]);
  check("OpenSCAD: a syntax error says where", t.problems.some((p) => /line|Line/.test(p)), t.problems.join("; "));
}
