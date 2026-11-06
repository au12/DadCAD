// The OpenSCAD interpreter (src/core/scad.ts), in plain node: node tests/scad.mjs
// Bundles the interpreter with esbuild into a temp folder, runs it on small files and checks what comes out.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = mkdtempSync(join(tmpdir(), "scad-test-"));
const out = join(dir, "scad.mjs");
execFileSync("npx", ["--yes", "esbuild", join(root, "src/core/scad.ts"), "--bundle", "--platform=node", "--format=esm", `--outfile=${out}`, "--log-level=warning"], { cwd: root, stdio: "inherit" });
const { runScad, scadParams, ScadError, ScadUnsupported } = await import(pathToFileURL(out).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => { if (cond) pass++; else { fail++; console.log(`  FAIL ${name}${extra ? " — " + extra : ""}`); } };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
const nearArr = (a, b, e = 1e-9) => Array.isArray(a) && a.length === b.length && a.every((x, i) => near(x, b[i], e));
/** the values echo()ed by a file, as the log prints them */
const echoes = (src, o) => runScad(src, o).log.filter((l) => l.startsWith("ECHO: ")).map((l) => l.slice(6));
const echo1 = (expr) => echoes(`echo(${expr});`)[0];
/** every leaf of a CSG tree */
const leaves = (n) => (n == null ? [] : n.children ? n.children.flatMap(leaves) : [n]);
const throws = (fn, cls, test = () => true) => { try { fn(); return false; } catch (e) { return e instanceof cls && test(e); } };

// ------------------------------------------------ expressions
ok("arithmetic and precedence", echo1("1 + 2 * 3 - 4 / 2") === "5");
ok("power is right-associative and binds tighter than minus", echo1("-2 ^ 2") === "-4" && echo1("2 ^ 3 ^ 2") === "512");
ok("modulo", echo1("7 % 3") === "1");
ok("number formatting like OpenSCAD", echo1("1/3") === "0.333333" && echo1("1e6") === "1e+06" && echo1("0.00001") === "1e-05" && echo1("123456") === "123456");
ok("strings and str()", echo1('str("a", 1, [1, 2], true)') === '"a1[1, 2]true"');
ok("vector arithmetic", echo1("[1, 2, 3] + [10, 20, 30]") === "[11, 22, 33]" && echo1("[1, 2] * 3") === "[3, 6]");
ok("dot product and matrix · vector", echo1("[1, 2, 3] * [4, 5, 6]") === "32" && echo1("[[1, 0], [0, 2]] * [3, 4]") === "[3, 8]");
ok("matrix · matrix", echo1("[[1, 2], [3, 4]] * [[5, 6], [7, 8]]") === "[[19, 22], [43, 50]]");
ok("comparison, logic, ternary", echo1('3 > 2 && !(1 == 2) ? "y" : "n"') === '"y"');
ok("equality of vectors", echo1("[1, [2, 3]] == [1, [2, 3]]") === "true");
ok("undef arithmetic stays undef", echo1("undef + 1") === "undef" && echo1('"a" + 1') === "undef");
ok("indexing and .x .y .z", echo1("[5, 6, 7][1]") === "6" && echo1("[5, 6, 7].z") === "7" && echo1('"abc"[2]') === '"c"');
ok("trig in degrees, exact at the usual angles", echo1("sin(30)") === "0.5" && echo1("cos(90)") === "0" && echo1("atan2(1, 1)") === "45");
ok("min / max / norm / cross / len / concat", echo1("min(3, 1, 2)") === "1" && echo1("max([4, 9, 2])") === "9" && echo1("norm([3, 4])") === "5" && echo1("cross([1, 0, 0], [0, 1, 0])") === "[0, 0, 1]" && echo1('len("hello")') === "5" && echo1("concat([1], 2, [3, 4])") === "[1, 2, 3, 4]");
ok("round half away from zero", echo1("round(2.5)") === "3" && echo1("round(-2.5)") === "-3");
ok("lookup interpolates", echo1("lookup(1.5, [[1, 10], [2, 20]])") === "15" && echo1("lookup(9, [[1, 10], [2, 20]])") === "20");
ok("chr / ord / search", echo1("chr(65)") === '"A"' && echo1('ord("a")') === "97" && echo1('search("b", "abc")') === "[1]" && echo1("search(3, [1, 2, 3])") === "[2]");
ok("is_* and version", echo1("is_num(1)") === "true" && echo1("is_list([])") === "true" && echo1("is_undef(undef)") === "true" && echo1("version()") === "[2021, 1, 0]");
ok("rands is deterministic with a seed", echo1("rands(0, 1, 2, 42)") === echo1("rands(0, 1, 2, 42)"));
ok("let expression", echo1("let(a = 2, b = a * 3) a + b") === "8");
ok("ranges iterate", echo1("[for (i = [0:2:6]) i]") === "[0, 2, 4, 6]" && echo1("[for (i = [3:-1:1]) i]") === "[3, 2, 1]");
ok("counting down without a step is swapped", echo1("[for (i = [3:1]) i]") === "[1, 2, 3]");
ok("list comprehension: nested for, if, let, each", echo1("[for (i = [1:3], j = [1:2]) if (i != j) let(p = i * j) p]") === "[2, 2, 3, 6]" && echo1("[each [1, 2], each [3]]") === "[1, 2, 3]");
ok("list comprehension: if / else", echo1('[for (i = [0:3]) if (i % 2 == 0) "e" else "o"]') === '["e", "o", "e", "o"]');
ok("list comprehension: C-style for", echo1("[for (i = 0; i < 4; i = i + 1) i * i]") === "[0, 1, 4, 9]");

// ------------------------------------------------ functions, scoping
ok("recursive function", echoes("function fact(n) = n <= 1 ? 1 : n * fact(n - 1); echo(fact(6), fact(10));")[0] === "720, 3.6288e+06");
ok("function literal", echoes("f = function(x) x * 2; echo(f(21));")[0] === "42");
ok("default and named arguments", echoes("function f(a, b = 10, c = 100) = a + b + c; echo(f(1, c = 0));")[0] === "11");
ok("last assignment wins for the whole block", echoes("a = 1; echo(a); a = 2;")[0] === "2");
ok("…and it warns about it", runScad("a = 1; a = 2; cube(1);").log.some((l) => /overwritten/.test(l)));
ok("$-variables are dynamically scoped", echoes("function f() = $x; module m() echo(f()); m($x = 7);")[0] === "7");
ok("unknown variable is undef with a warning", (() => { const r = runScad("echo(nope); cube(1);"); return r.log.includes("ECHO: undef") && r.log.some((l) => /unknown variable "nope"/.test(l)); })());
ok("assert fails with its message and line", throws(() => runScad("x = 3;\nassert(x > 5, \"too small\");"), ScadError, (e) => e.line === 2 && /too small/.test(e.message)));

// ------------------------------------------------ modules and children
{
  const r = runScad("module two() { children(0); translate([10, 0, 0]) children(1); } two() { cube(1); sphere(2); }");
  const L = leaves(r.csg);
  ok("children(i) picks each child", L.length === 2 && L[0].k === "cube" && L[1].k === "sphere" && near(L[1].m[3], 10));
}
ok("$children counts children", echoes("module m() echo($children); m() { cube(1); cube(2); cube(3); }")[0] === "3");
ok("children([a:b]) takes a range", leaves(runScad("module m() children([1:2]); m() { cube(1); sphere(1); cylinder(h = 1, r = 1); }").csg).map((n) => n.k).join() === "sphere,cylinder");
ok("modules see their own params over the caller's", echoes("s = 1; module m(s = 5) echo(s); m();")[0] === "5");
ok("recursive module (a tree)", leaves(runScad("module t(n) { cube(1); if (n > 0) translate([0, 0, 1]) t(n - 1); } t(4);").csg).length === 5);
ok("for loop makes a union", (() => { const r = runScad("for (i = [0:3]) translate([i * 2, 0, 0]) cube(1);"); return r.csg.k === "union" && r.csg.children.length === 4; })());
ok("intersection_for", runScad("intersection_for (i = [0:2]) rotate([0, 0, i * 30]) cube(5, center = true);").csg.k === "intersection");

// ------------------------------------------------ transforms
{
  const c = runScad("translate([1, 2, 3]) rotate([0, 0, 90]) cube(1);").csg;
  ok("translate · rotate composes onto the leaf", c.k === "cube" && nearArr(c.m, [0, -1, 0, 1, 1, 0, 0, 2, 0, 0, 1, 3]), JSON.stringify(c.m));
}
{
  const c = runScad("rotate([90, 0, 0]) cube(1);").csg;
  ok("rotate about x", nearArr(c.m, [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0]), JSON.stringify(c.m));
}
{
  const c = runScad("rotate(a = 180, v = [1, 1, 0]) cube(1);").csg;
  ok("axis-angle rotate", nearArr(c.m, [0, 1, 0, 0, 1, 0, 0, 0, 0, 0, -1, 0], 1e-12), JSON.stringify(c.m));
}
ok("scale and mirror", nearArr(runScad("scale([2, 3, 4]) mirror([1, 0, 0]) sphere(1);").csg.m, [-2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0]));
ok("multmatrix", nearArr(runScad("multmatrix([[1, 0, 0, 5], [0, 1, 0, 6], [0, 0, 1, 7], [0, 0, 0, 1]]) cube(1);").csg.m, [1, 0, 0, 5, 0, 1, 0, 6, 0, 0, 1, 7]));
ok("color and render pass through", runScad('color("red") render() cube(2);').csg.k === "cube");

// ------------------------------------------------ shapes
{
  const c = runScad("cylinder(h = 4, d1 = 6, r2 = 1, center = true);").csg;
  ok("cylinder radii from d1 / r2", c.k === "cylinder" && c.r1 === 3 && c.r2 === 1 && c.h === 4 && c.center === true && c.sides === undefined);
}
ok("$fn = 6 makes a hex prism", runScad("cylinder(r = 5, h = 3, $fn = 6);").csg.sides === 6);
ok("$fn inherited from the file", runScad("$fn = 8; cylinder(r = 5, h = 3);").csg.sides === 8);
ok("big $fn stays round", runScad("cylinder(r = 5, h = 3, $fn = 100);").csg.sides === undefined);
ok("cube from a number, centred", (() => { const c = runScad("cube(5, center = true);").csg; return nearArr(c.size, [5, 5, 5]) && c.center; })());
{
  const e = runScad("linear_extrude(2) scale([2, 1]) circle(r = 1);").csg.shape;
  ok("circle under scale([2, 1]) is an ellipse rx 2 ry 1", e.k === "ellipse" && near(e.rx, 2) && near(e.ry, 1) && near(e.rot, 0), JSON.stringify(e));
}
{
  const e = runScad("linear_extrude(2) scale([1, 3]) circle(d = 2);").csg.shape;
  ok("…and scale([1, 3]) turns it 90°", near(e.rx, 3) && near(e.ry, 1) && near(Math.abs(e.rot), 90), JSON.stringify(e));
}
{
  const e = runScad("linear_extrude(2) translate([5, 0, 9]) rotate(45) circle(r = 2);").csg.shape;
  ok("circle moved in 2D (z ignored)", e.k === "ellipse" && nearArr(e.c, [5, 0]) && near(e.rx, 2) && near(e.ry, 2));
}
{
  const s = runScad("linear_extrude(1) circle(r = 1, $fn = 4);").csg.shape;
  ok("circle with $fn = 4: first corner on +x", s.k === "poly" && nearArr(s.paths[0][0], [1, 0]) && nearArr(s.paths[0][1], [0, 1]));
}
{
  const n = runScad("rotate([90, 0, 0]) linear_extrude(height = 5, center = true, twist = 30, scale = 0.5) square([4, 2], center = true);").csg;
  ok("linear_extrude: its options, the outer transform on the node", n.k === "linear" && n.h === 5 && n.center && n.twist === 30 && nearArr(n.scale, [0.5, 0.5]) && near(n.m[9], 1));
  ok("…and its square in its own frame", nearArr(n.shape.paths[0].flat(), [-2, -1, 2, -1, 2, 1, -2, 1]));
}
{
  const n = runScad("linear_extrude(3) polygon(points = [[0,0],[10,0],[10,10],[0,10],[2,2],[8,2],[8,8],[2,8]], paths = [[0,1,2,3],[4,5,6,7]]);").csg;
  ok("polygon with paths", n.shape.k === "poly" && n.shape.paths.length === 2 && n.shape.paths[1].length === 4);
}
ok("2D booleans under an extrusion", runScad("linear_extrude(2) difference() { square(10); circle(2); }").csg.shape.k === "difference");
{
  const n = runScad("rotate_extrude(angle = 90) translate([5, 0]) circle(1);").csg;
  ok("rotate_extrude", n.k === "rotate" && n.angle === 90 && nearArr(n.shape.c, [5, 0]));
}
ok("rotate_extrude of a shape all at x ≤ 0 is mirrored over", runScad("rotate_extrude() translate([-5, 0]) circle(1);").csg.shape.c[0] === 5);
ok("rotate_extrude across the axis is an error", throws(() => runScad("rotate_extrude() square(4, center = true);"), ScadError, (e) => /one side/.test(e.message)));
ok("polyhedron", (() => { const n = runScad("polyhedron(points = [[0,0,0],[1,0,0],[0,1,0],[0,0,1]], faces = [[0,1,2],[0,3,1],[0,2,3],[1,3,2]]);").csg; return n.k === "polyhedron" && n.points.length === 4 && n.faces.length === 4; })());
ok("difference keeps the first child first", (() => { const n = runScad("difference() { cube(10); sphere(3); cylinder(h = 20, r = 1); }").csg; return n.k === "difference" && n.children[0].k === "cube" && n.children.length === 3; })());
ok("difference with nothing to cut is the first child", runScad("difference() { cube(10); if (false) sphere(3); }").csg.k === "cube");
ok("difference with an empty first child is empty", runScad("difference() { if (false) cube(10); sphere(3); }").csg === null);
ok("echo inside difference isn't a child", runScad('difference() { echo("hi"); cube(10); sphere(3); }').csg.children[0].k === "cube");
ok("modifiers: * and % drop, # keeps", leaves(runScad("*cube(1); %sphere(1); #cylinder(h = 1, r = 1);").csg).map((n) => n.k).join() === "cylinder");
ok("! keeps only that", (() => { const n = runScad("cube(1); translate([5, 0, 0]) !sphere(2); cylinder(h = 1, r = 1);").csg; return n.k === "sphere" && n.m[3] === 0; })());
ok("2D on its own is an error", throws(() => runScad("square(5);"), ScadError, (e) => /linear_extrude/.test(e.message)));
ok("tilting a 2D shape is an error", throws(() => runScad("linear_extrude(1) rotate([90, 0, 0]) square(5);"), ScadError, (e) => /tilt/.test(e.message)));
ok("a solid in an extrusion is an error", throws(() => runScad("linear_extrude(1) cube(5);"), ScadError));
ok("empty file makes nothing", runScad("// nothing\n").csg === null);

// ------------------------------------------------ errors and limits
ok("syntax error has its line", throws(() => runScad("a = 1;\nb = (2 + ;\n"), ScadError, (e) => e.line === 2));
ok("unclosed block", throws(() => runScad("union() {\n cube(1);\n"), ScadError, (e) => /never closed/.test(e.message)));
ok("unknown module", throws(() => runScad("cube(1);\nfoo(2);"), ScadError, (e) => e.line === 2 && /foo\(\)/.test(e.message)));
ok("unknown function", throws(() => runScad("x = bar(1);"), ScadError, (e) => /bar\(\)/.test(e.message)));
ok("runaway recursion stops", throws(() => runScad("function f(n) = f(n + 1); x = f(0);"), ScadError, (e) => /deep/i.test(e.message)));
ok("runaway loop stops", throws(() => runScad("x = [for (i = [0:1e7]) i];"), ScadError, (e) => /too big/i.test(e.message)));
ok("too many shapes stops", throws(() => runScad("for (i = [0:6000]) translate([i, 0, 0]) cube(1);"), ScadError, (e) => /too big/i.test(e.message)));

// ------------------------------------------------ unsupported
{
  let err = null;
  try { runScad("include <BOSL2/std.scad>\nuse <lib.scad>\nhull() { cube(1); surface(file = \"x.png\"); }\ntext(\"hi\");\noffset(r = 1) square(5);\n"); } catch (e) { err = e; }
  ok("unsupported: every one collected", err instanceof ScadUnsupported, String(err));
  const w = err?.items?.map((i) => `${i.what}@${i.line}`) ?? [];
  ok("…with their names and lines", ["include <BOSL2/std.scad>@1", "use <lib.scad>@2", "surface()@3"].every((x) => w.includes(x)), w.join(" "));
  ok("…and hull / text / offset aren't among them", !w.some((x) => /^(hull|text|offset)\(/.test(x)), w.join(" "));
}
// ------------------------------------------------ offset, hull, text
{
  const n = runScad("linear_extrude(1) offset(r = 2) square(5);").csg.shape;
  ok("offset(r): node, round, child placed", n.k === "offset" && n.r === 2 && n.delta === undefined && n.child.k === "poly");
}
{
  const n = runScad("linear_extrude(1) scale(2) offset(delta = 1, chamfer = true) square(5);").csg.shape;
  ok("offset(delta) under scale(2): distance doubled, chamfer kept", n.k === "offset" && n.delta === 2 && n.chamfer === true && n.r === undefined && nearArr(n.child.paths[0][2], [10, 10]));
}
ok("offset under rotate + mirror + uniform scale is fine", near(runScad("linear_extrude(1) scale([-3, 3]) rotate(30) offset(r = 1) circle(3);").csg.shape.r, 3));
ok("offset: r wins over delta", (() => { const n = runScad("linear_extrude(1) offset(r = 1, delta = 3) square(5);").csg.shape; return n.r === 1 && n.delta === undefined; })());
ok("offset: positional is r, none is delta 1", runScad("linear_extrude(1) offset(4) square(5);").csg.shape.r === 4 && runScad("linear_extrude(1) offset() square(5);").csg.shape.delta === 1);
ok("offset under a non-uniform scale is unsupported", throws(() => runScad("linear_extrude(1) scale([2, 1]) offset(r = 1) square(5);"), ScadUnsupported, (e) => e.items.some((i) => i.what === "offset() under a non-uniform scale" && i.line === 1)));
ok("offset of nothing is nothing", runScad("linear_extrude(1) offset(1) if (false) square(1);").csg === null);
ok("offset of a solid is an error", throws(() => runScad("offset(1) cube(1);"), ScadError, (e) => /2D/.test(e.message)));
{
  const n = runScad("hull() { cube(1); translate([5, 0, 0]) sphere(1); }").csg;
  ok("hull (3D)", n.k === "hull" && n.children.length === 2 && n.children[1].k === "sphere");
}
ok("hull flattens its children (for loops, modules)", runScad("module m() { sphere(1); cube(2); } hull() { for (i = [0:2]) translate([i * 5, 0, 0]) cube(1); m(); }").csg.children.length === 5);
ok("hull of one shape is still a hull", (() => { const n = runScad("hull() cylinder(h = 2, r = 1);").csg; return n.k === "hull" && n.children.length === 1; })());
{
  const n = runScad("linear_extrude(1) hull() { circle(1); translate([5, 0]) circle(1); }").csg.shape;
  ok("hull (2D)", n.k === "hull" && n.children.length === 2 && n.children.every((c) => c.k === "ellipse") && n.children[1].c[0] === 5);
}
ok("empty hull is nothing", runScad("hull() { if (false) cube(1); }").csg === null);
ok("hull of 2D and 3D together is an error", throws(() => runScad("hull() { cube(1); square(1); }"), ScadError, (e) => /mix/i.test(e.message)));
{
  const n = runScad('linear_extrude(1) translate([3, 4]) rotate(90) text("Hi", size = 5, halign = "center");').csg.shape;
  ok("text: node with its options", n.k === "text" && n.text === "Hi" && n.size === 5 && n.halign === "center" && n.valign === "baseline" && n.spacing === 1);
  ok("text: m is the 2D affine it's under", nearArr(n.m, [0, -1, 1, 0, 3, 4]), JSON.stringify(n.m));
}
{
  const n = runScad('linear_extrude(1) scale([2, 1]) text(42, valign = "top", spacing = 1.2);').csg.shape;
  ok("text: numbers are made strings, default size 10, any affine", n.text === "42" && n.size === 10 && n.valign === "top" && n.spacing === 1.2 && nearArr(n.m, [2, 0, 0, 1, 0, 0]));
}
ok("text: a font is noted, not refused", runScad('linear_extrude(1) text("A", font = "Liberation Sans:style=Bold");').log.some((l) => /fonts aren't supported/.test(l)));
ok("text: right-to-left is unsupported", throws(() => runScad('linear_extrude(1) text("A", direction = "rtl");'), ScadUnsupported, (e) => e.items[0].what === "text(direction=rtl)"));
ok("text: empty is nothing", runScad('linear_extrude(1) text("");').csg === null);
ok("text on its own (not extruded) is an error", throws(() => runScad('text("A");'), ScadError, (e) => /linear_extrude/.test(e.message)));

ok("a module of your own called hull is fine", runScad("module hull() cube(2); hull();").csg.k === "cube");
ok("projection and import are unsupported", throws(() => runScad("import(\"a.stl\");\nlinear_extrude(1) projection() cube(2);"), ScadUnsupported, (e) => e.items.length === 2));

// ------------------------------------------------ minkowski
{
  const n = runScad("translate([10, 0, 0]) minkowski() { cube(2); sphere(1); }").csg;
  ok("minkowski: a shift outside goes on the first child only", n.k === "minkowski" && n.children[0].k === "cube" && n.children[0].m[3] === 10 && n.children[1].m[3] === 0);
}
{
  const n = runScad("minkowski() { cube(2); translate([0, 0, 5]) sphere(1); }").csg;
  ok("minkowski: a shift inside a later child stays", n.children[1].m[11] === 5 && n.children[0].m[11] === 0);
}
{
  const n = runScad("translate([1, 2, 3]) rotate([0, 0, 90]) scale(2) minkowski() { cube(1); translate([4, 0, 0]) sphere(1); }").csg;
  ok("minkowski: the turn and scale go on every child", nearArr(n.children[0].m, [0, -2, 0, 1, 2, 0, 0, 2, 0, 0, 2, 3]) && nearArr(n.children[1].m, [0, -2, 0, 0, 2, 0, 0, 8, 0, 0, 2, 0]), JSON.stringify(n.children.map((c) => c.m)));
}
{
  const n = runScad("linear_extrude(1) translate([3, 0]) minkowski() { square(2); circle(1); }").csg.shape;
  ok("minkowski (2D): square shifted, circle not", n.k === "minkowski" && nearArr(n.children[0].paths[0][0], [3, 0]) && nearArr(n.children[1].c, [0, 0]));
}
ok("minkowski: a for loop is one operand", (() => { const n = runScad("minkowski() { for (i = [0, 1]) translate([i * 5, 0, 0]) cube(1); sphere(1); }").csg; return n.children.length === 2 && n.children[0].k === "union"; })());
ok("minkowski: an echo first isn't the first operand", (() => { const n = runScad('translate([7, 0, 0]) minkowski() { echo("x"); cube(1); sphere(1); }').csg; return n.children[0].m[3] === 7 && n.children[1].m[3] === 0; })());
ok("minkowski of one shape is that shape", runScad("minkowski() cube(3);").csg.k === "cube");
ok("empty minkowski is nothing", runScad("minkowski() { if (false) cube(1); }").csg === null);
ok("minkowski of 2D and 3D is an error", throws(() => runScad("minkowski() { cube(1); square(1); }"), ScadError, (e) => /mix/i.test(e.message)));

// ------------------------------------------------ resize
ok("resize: one axis, the others kept", nearArr(runScad("resize([20, 0, 0]) cube([10, 5, 2]);").csg.m, [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]));
ok("resize: auto scales the rest by the same", nearArr(runScad("resize([20, 0, 0], auto = true) cube([10, 5, 2]);").csg.m, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0]));
ok("resize: auto per axis", nearArr(runScad("resize([20, 0, 0], auto = [true, false, true]) cube([10, 5, 2]);").csg.m, [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0]));
ok("resize: auto takes the largest factor asked for", nearArr(runScad("resize([20, 10, 0], auto = true) cube([10, 10, 3]);").csg.m.filter((_, i) => i % 5 === 0), [2, 1, 2]));
ok("resize: scaled about the origin (a shifted child moves)", nearArr(runScad("resize([20, 30, 40]) translate([5, 0, 0]) cube(10);").csg.m, [2, 0, 0, 10, 0, 3, 0, 0, 0, 0, 4, 0]));
ok("resize: placed by what's outside it", nearArr(runScad("translate([0, 0, 7]) resize([4, 4, 4]) cube(2);").csg.m, [2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 7]));
ok("resize: a sphere to an ellipsoid", nearArr(runScad("resize([10, 20, 30]) sphere(1);").csg.m, [5, 0, 0, 0, 0, 10, 0, 0, 0, 0, 15, 0]));
{
  const e = runScad("linear_extrude(1) resize([10, 4]) circle(1);").csg.shape;
  ok("resize (2D): a circle to an ellipse", e.k === "ellipse" && near(e.rx, 5) && near(e.ry, 2), JSON.stringify(e));
}
ok("resize (2D): newsize with 3 entries is fine", near(runScad("linear_extrude(1) resize([6, 0, 9], auto = true) square([3, 1]);").csg.shape.paths[0][2][1], 2));
{
  const c = runScad("resize([0, 0, 10]) rotate([90, 0, 0]) cylinder(h = 4, r = 2);").csg;
  ok("box of a cylinder on its side: its diameter is its height", nearArr(c.m.slice(8), [0, 2.5, 0, 0]), JSON.stringify(c.m));
}
{
  const c = runScad("resize([0, 0, 6]) rotate([45, 0, 0]) scale([1, 2, 3]) sphere(1);").csg;
  const k = 6 / (2 * Math.sqrt(2 + 4.5));
  ok("box of a turned ellipsoid", nearArr(c.m.slice(8), [0, k * 2 * Math.SQRT1_2, k * 3 * Math.SQRT1_2, 0], 1e-9), JSON.stringify(c.m));
}
ok("box of a hex prism uses its corners", near(runScad("resize([0, 10, 0]) cylinder(r = 5, h = 1, $fn = 6);").csg.m[5], 10 / (10 * Math.sin(Math.PI / 3))));
ok("box of an extrusion (a circle, with taper)", near(runScad("resize([20, 0, 0]) linear_extrude(5, scale = 2) circle(5);").csg.m[0], 1));
ok("box of a twisted extrusion is close", (() => { const f = runScad("resize([0, 0, 0]) linear_extrude(5, twist = 45) square(2);").csg; return f.k === "linear"; })());
ok("box of a rotate_extrude (a torus)", near(runScad("resize([30, 0, 0]) rotate_extrude() translate([5, 0]) circle(1);").csg.m[0], 30 / 12, 1e-3));
ok("box of a difference is its first child's", near(runScad("resize([20, 0, 0]) difference() { cube(10); translate([5, 0, 0]) cube(10); }").csg.children[0].m[0], 2));
ok("box of an intersection", near(runScad("resize([10, 0, 0]) intersection() { cube(10); translate([5, 0, 0]) cube(10); }").csg.children[0].m[0], 2));
ok("box of a minkowski is the sum", near(runScad("resize([24, 0, 0]) minkowski() { cube(10); sphere(1); }").csg.children[0].m[0], 2));
ok("box of a 2D offset", near(runScad("linear_extrude(1) resize([24, 0], auto = true) offset(r = 1) square(10);").csg.shape.child.paths[0][1][0], 20) && runScad("linear_extrude(1) resize([24, 0], auto = true) offset(r = 1) square(10);").csg.shape.r === 2);
ok("resize of nothing is nothing", runScad("resize([5, 5, 5]) if (false) cube(1);").csg === null);
ok("resize of a flat shape along its thickness is an error", throws(() => runScad("resize([0, 0, 5]) polyhedron(points = [[0,0,0],[1,0,0],[0,1,0]], faces = [[0,1,2]]);"), ScadError, (e) => /along z/.test(e.message)));
ok("resize of text is unsupported", throws(() => runScad('linear_extrude(1) resize([10, 0]) text("A");'), ScadUnsupported, (e) => e.items[0].what === "resize() of text"));

// ------------------------------------------------ a realistic file: a box with a lid and screw holes
const BOX = `
// Box size
width = 60;   // [20:200]
depth = 40;   // [20:200]
height = 25;  // [10:100]
wall = 2;     // [1:0.5:5]
screw_d = 3;  // [2, 2.5, 3, 4]
lid = true;

/* [Hidden] */
$fn = 64;
eps = 0.01;

module rounded_box(size, r) {
  hull_free_box(size);
}
module hull_free_box(s) cube(s);

module posts(h) {
  for (x = [wall + 3, width - wall - 3], y = [wall + 3, depth - wall - 3])
    translate([x, y, 0]) difference() {
      cylinder(d = screw_d + 4, h = h);
      translate([0, 0, wall]) cylinder(d = screw_d, h = h);
    }
}

difference() {
  rounded_box([width, depth, height], 3);
  translate([wall, wall, wall]) cube([width - 2 * wall, depth - 2 * wall, height]);
}
posts(height - wall);
if (lid) translate([0, depth + 10, 0]) difference() {
  cube([width, depth, wall]);
  for (x = [wall + 3, width - wall - 3], y = [wall + 3, depth - wall - 3]) translate([x, y, -eps]) cylinder(d = screw_d + 0.4, h = wall + 1);
}
`;
{
  const r = runScad(BOX);
  const L = leaves(r.csg);
  ok("box: runs", r.csg && r.csg.k === "union");
  ok("box: 2 shell cubes + 4 posts × 2 + lid + 4 holes", L.length === 2 + 8 + 1 + 4, String(L.length));
  ok("box: the lid's holes are where the posts are", (() => {
    const holes = L.filter((n) => n.k === "cylinder" && near(n.r1, 1.7));
    return holes.length === 4 && holes.every((h) => near(h.m[7] - 50, 5) || near(h.m[7] - 50, 35));
  })());
  ok("box: $fn = 64 keeps cylinders round", L.filter((n) => n.k === "cylinder").every((n) => n.sides === undefined));
  const big = leaves(runScad(BOX, { width: 100, lid: false }).csg);
  ok("box: overrides change it (no lid, wider)", big.length === 10 && near(big[0].size[0], 100));
  const ps = scadParams(BOX);
  ok("box: customizer params, Hidden left out", ps.map((p) => p.name).join() === "width,depth,height,wall,screw_d,lid", ps.map((p) => p.name).join());
  const w = ps.find((p) => p.name === "width"), wl = ps.find((p) => p.name === "wall"), sd = ps.find((p) => p.name === "screw_d");
  ok("box: slider ranges", w.min === 20 && w.max === 200 && w.step === undefined && wl.min === 1 && wl.step === 0.5 && wl.max === 5);
  ok("box: a drop-down of numbers", sd.options?.map((o) => o.value).join() === "2,2.5,3,4" && sd.options[0].label === "2");
  ok("box: description from the comment above", w.description === "Box size" && ps.find((p) => p.name === "depth").description === undefined);
  ok("box: booleans", ps.find((p) => p.name === "lid").value === true);
}

// ------------------------------------------------ a Thingiverse-style customizer header
const THING = `
/* [Basic] */
// The text on the tag
label = "HELLO";
// How thick it is
thickness = 3; // [1:10]
// Shape of the tag
shape = "round"; // [round:Round tag, square:Square tag]
// Hole size
hole = 4; // [3:Small, 4:Medium, 6:Large]

/* [Advanced] */
// Corner rounding (mm)
corner = 2; // 0.5
offset_xy = [1, -2];
neg = -5;
computed = thickness * 2;

module tag() cube([40, 20, thickness]);
after_module = 7;
tag();
`;
{
  const ps = scadParams(THING);
  const by = (n) => ps.find((p) => p.name === n);
  ok("thing: names (computed values and those after a module left out)", ps.map((p) => p.name).join() === "label,thickness,shape,hole,corner,offset_xy,neg", ps.map((p) => p.name).join());
  ok("thing: groups", by("label").group === "Basic" && by("corner").group === "Advanced");
  ok("thing: string drop-down with labels", by("shape").options?.length === 2 && by("shape").options[1].value === "square" && by("shape").options[1].label === "Square tag");
  ok("thing: number drop-down with labels", by("hole").options?.map((o) => `${o.value}=${o.label}`).join() === "3=Small,4=Medium,6=Large");
  ok("thing: a bare number is the step", by("corner").step === 0.5 && by("corner").min === undefined);
  ok("thing: vector and negative values", JSON.stringify(by("offset_xy").value) === "[1,-2]" && by("neg").value === -5);
  ok("thing: descriptions and lines", by("thickness").description === "How thick it is" && by("thickness").line === 6);
  ok("thing: [max] alone", scadParams("a = 3; // [10]")[0].max === 10 && scadParams("a = 3; // [10]")[0].min === 0);
  const r = runScad(THING, { thickness: 5 });
  ok("thing: override reaches the module", r.csg.k === "cube" && r.csg.size[2] === 5);
}

rmSync(dir, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
