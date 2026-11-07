// The geometry kernel boundary: the engine reaches the kernel only through src/kernel/geom (so a backend can be
// swapped), and the interface does what the engine counts on.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { K, check, near } from "./lib";

// ---------------------------------------------------------------- nothing outside a backend imports a kernel library
{
  const root = fileURLToPath(new URL("../src", import.meta.url));
  // the backend itself; the workers that load OpenCascade's WebAssembly and hand it to the backend; and mesh import's
  // B-rep reconstruction, which builds OpenCascade shapes from fitted surfaces directly (it ports with the backend)
  const allowed = [/^kernel\/geom\/occt\//, /^kernel\/worker\.ts$/, /^mesh2solid\/worker\.ts$/, /^mesh2solid\/rebuild\.ts$/];
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : []; });
  const bad = walk(root).map((p) => relative(root, p).replace(/\\/g, "/"))
    .filter((p) => !allowed.some((re) => re.test(p)))
    .filter((p) => /from\s+["'](replicad|replicad-opencascadejs)["'/]/.test(readFileSync(join(root, p), "utf8")));
  check("only the OpenCascade backend imports replicad", !bad.length, bad.join(", "));
}

// ---------------------------------------------------------------- what the engine counts on
{
  const b = K.box(20, 10, 5);
  check("kernel: a box is a solid of the right size", b.kind === "solid" && near(b.volume(), 1000) && b.faces.length === 6 && b.edges.length === 12);
  const bb = b.exactBbox();
  check("kernel: a box stands on z = 0, centred on Z", near(bb[0][0], -10) && near(bb[1][1], 5) && near(bb[0][2], 0) && near(bb[1][2], 5), JSON.stringify(bb));
  // transforms may use up the shape: a clone keeps it
  const moved = b.clone().translate([0, 0, 10]);
  check("kernel: a clone moves without the original", near(b.exactBbox()[0][2], 0) && near(moved.exactBbox()[0][2], 10));
  // booleans leave their inputs alone
  const hole = K.cylinder(2, 20, [0, 0, -5]);
  const cut = b.cut(hole);
  check("kernel: a cut leaves both inputs as they were", near(b.volume(), 1000) && near(hole.volume(), Math.PI * 4 * 20, 1e-3) && near(cut.volume(), 1000 - Math.PI * 4 * 5, 1e-3));
  // the round wall of the hole: a cylinder, internal, running the part's height
  const wall = cut.faces.find((f) => f.geomType === "CYLINDRE")!;
  const s = wall.surface();
  check("kernel: a hole's wall is an internal cylinder with its axial extent", s.type === "CYLINDRE" && s.internal && near(s.radius, 2) && near(Math.abs(s.axialMax - s.axialMin), 5), JSON.stringify(s));
  const shaft = K.cylinder(2, 5).faces.find((f) => f.geomType === "CYLINDRE")!.surface();
  check("kernel: a shaft's wall is not internal", shaft.type === "CYLINDRE" && !shaft.internal);
  // face order is stable: asking twice names the same faces
  const a1 = cut.faces.map((f) => f.center.map((x) => x.toFixed(6)).join()), a2 = cut.faces.map((f) => f.center.map((x) => x.toFixed(6)).join());
  check("kernel: face order is stable", a1.join("|") === a2.join("|"));
  // fillet only the edges given
  const top = b.edges.filter((e) => near(e.startPoint[2], 5) && near(e.endPoint[2], 5));
  const r = b.fillet(top, 1);
  check("kernel: fillet rounds just the given edges", r.faces.length === 6 + 4 && r.volume() < 1000 && r.isValid(), String(r.faces.length));
  // a profile on a plane, extruded, with a twist
  const sq = K.rect(4, 4).extrude({ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, 10, { twist: 90 });
  check("kernel: a twisted extrusion keeps its volume", near(sq.volume(), 160, 1e-3), String(sq.volume()));
  // distances, with points
  check("kernel: distance from a point", near(K.distance([0, 0, 8], b), 3));
  const cl = K.closest(b, K.box(2, 2, 2).translate([0, 0, 7]));
  check("kernel: closest points", !!cl && near(cl.d, 2) && near(cl.p1[2], 5) && near(cl.p2[2], 7));
  // round trip through the kernel's text form
  check("kernel: serialize / deserialize", near(K.deserialize(cut.serialize()).volume(), cut.volume()));
}
