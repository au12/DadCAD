// OpenSCAD import, part 2: the CSG tree the interpreter (core/scad.ts) worked out → real solids.
// Leaves are built in their own frame with any per-axis scale folded into their sizes (a scaled cylinder is an
// elliptic one, a scaled sphere an ellipsoid), then moved into place by what's left — a rotation, maybe a mirror,
// and a shift — so circles stay true circles and holes stay real cylinders (no facets).
import * as R from "replicad";
import type { Csg2, Csg3, M34, V2, V3 } from "../core/scadcsg";
import { capRatio, faceOf, textRegions } from "./text";
import ClipperLib from "clipper-lib";

type Shape = R.Shape3D;
const oc = () => R.getOC() as any;
const EPS = 1e-9;
/** a solid this many leaves, or bigger, is refused (it would take minutes) */
export const SCAD_MAX_LEAVES = 3000;

class BuildError extends Error {}

// ---------------------------------------------------------------- small linear algebra
type M3 = [V3, V3, V3]; // rows
const lin = (m: M34): M3 => [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
const tr = (m: M34): V3 => [m[3], m[7], m[11]];
const col = (a: M3, j: number): V3 => [a[0][j], a[1][j], a[2][j]];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const det3 = (a: M3) => dot3(a[0], cross3(a[1], a[2]));

/**
 * The linear part as a rotation times a per-axis scale (the columns must be square to each other — no shear).
 * A mirror shows up as a negative scale on x. null if it's sheared.
 */
function rotScale(a: M3): { q: M3; s: V3 } | null {
  const c = [col(a, 0), col(a, 1), col(a, 2)];
  const s = c.map(len3) as V3;
  if (s.some((v) => v < EPS)) return null;
  for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) if (Math.abs(dot3(c[i], c[j])) > 1e-6 * s[i] * s[j]) return null;
  const u = c.map((v, i) => v.map((x) => x / s[i]) as V3);
  if (det3([[u[0][0], u[1][0], u[2][0]], [u[0][1], u[1][1], u[2][1]], [u[0][2], u[1][2], u[2][2]]]) < 0) { s[0] = -s[0]; u[0] = u[0].map((x) => -x) as V3; }
  return { q: [[u[0][0], u[1][0], u[2][0]], [u[0][1], u[1][1], u[2][1]], [u[0][2], u[1][2], u[2][2]]], s };
}

/** symmetric 3 × 3 eigen-decomposition (Jacobi): for a sphere under any transform (an ellipsoid's axes) */
function eigSym(m: number[][]): { vals: number[]; vecs: V3[] } {
  const a = m.map((r) => [...r]); const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0; for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) off += a[i][j] ** 2;
    if (off < 1e-22) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-300) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
    }
  }
  return { vals: [a[0][0], a[1][1], a[2][2]], vecs: [0, 1, 2].map((j) => [v[0][j], v[1][j], v[2][j]] as V3) };
}

/** move a shape by a rotation (rows) and a shift */
function place(s: Shape, q: M3, t: V3): Shape {
  const ident = Math.abs(q[0][0] - 1) + Math.abs(q[1][1] - 1) + Math.abs(q[2][2] - 1) + Math.abs(q[0][1]) + Math.abs(q[0][2]) + Math.abs(q[1][0]) + Math.abs(q[1][2]) + Math.abs(q[2][0]) + Math.abs(q[2][1]) < 1e-12;
  if (ident) return Math.abs(t[0]) + Math.abs(t[1]) + Math.abs(t[2]) < 1e-12 ? s : (s.translate(t) as Shape);
  const O = oc();
  const T = new O.gp_Trsf();
  T.SetValues(q[0][0], q[0][1], q[0][2], t[0], q[1][0], q[1][1], q[1][2], t[1], q[2][0], q[2][1], q[2][2], t[2]);
  const op = new O.BRepBuilderAPI_Transform(s.wrapped, T, true, false);
  const out = R.cast(op.Shape()) as Shape;
  T.delete(); op.delete();
  return out;
}

// ---------------------------------------------------------------- 2D
/** 2 × 2 → rotation · diag(a, b) · rotation (for an ellipse under a transform) */
function svd2(m: [number, number, number, number]): { rot: number; rx: number; ry: number } {
  // M · Mᵀ's eigenvectors are the ellipse's axes; its eigenvalues their squared lengths
  const [a, b, c, d] = m;
  const e = a * a + b * b, f = a * c + b * d, g = c * c + d * d;
  const tr2 = (e + g) / 2, df = Math.sqrt(((e - g) / 2) ** 2 + f * f);
  const l1 = tr2 + df, l2 = Math.max(0, tr2 - df);
  const rot = 0.5 * Math.atan2(2 * f, e - g);
  return { rot: rot * 180 / Math.PI, rx: Math.sqrt(l1), ry: Math.sqrt(l2) };
}
/** a 2D shape under a 2 × 2 (row-major a b / c d) */
function affine2(s: Csg2, m: [number, number, number, number]): Csg2 {
  const [a, b, c, d] = m;
  if (s.k === "poly") return { k: "poly", paths: s.paths.map((p) => p.map(([x, y]) => [a * x + b * y, c * x + d * y] as V2)) };
  if (s.k === "ellipse") {
    const r = s.rot * Math.PI / 180, cs = Math.cos(r), sn = Math.sin(r);
    // the ellipse is E = Rot(r) · diag(rx, ry); under M it's M·E
    const e = [cs * s.rx, -sn * s.ry, sn * s.rx, cs * s.ry];
    const n: [number, number, number, number] = [a * e[0] + b * e[2], a * e[1] + b * e[3], c * e[0] + d * e[2], c * e[1] + d * e[3]];
    const k = svd2(n);
    return { k: "ellipse", c: [a * s.c[0] + b * s.c[1], c * s.c[0] + d * s.c[1]], rx: k.rx, ry: k.ry, rot: k.rot };
  }
  if (s.k === "offset") {
    // a uniform scale (maybe with a turn or a mirror) scales the distance; anything else can't be offset
    const k = Math.sqrt(Math.abs(a * d - b * c));
    if (Math.abs(a * a + c * c - k * k) > 1e-9 * k * k + 1e-12 || Math.abs(a * b + c * d) > 1e-9 * k * k + 1e-12) throw new BuildError("An offset() is scaled differently in x and y — DadCAD can't make that yet");
    return { ...s, r: s.r != null ? s.r * k : undefined, delta: s.delta != null ? s.delta * k : undefined, child: affine2(s.child, m) };
  }
  if (s.k === "text") {
    const t = s.m;   // [a b c d tx ty]: M · T
    return { ...s, m: [a * t[0] + b * t[2], a * t[1] + b * t[3], c * t[0] + d * t[2], c * t[1] + d * t[3], a * t[4] + b * t[5], c * t[4] + d * t[5]] };
  }
  return { k: s.k, children: s.children.map((x) => affine2(x, m)) } as Csg2;
}
const area2 = (p: V2[]) => { let s = 0; for (let i = 0; i < p.length; i++) { const u = p[i], v = p[(i + 1) % p.length]; s += u[0] * v[1] - v[0] * u[1]; } return s / 2; };
function inside2(pt: V2, poly: V2[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}
function pathDrawing(p0: V2[]): R.Drawing | null {
  const p: V2[] = [];
  for (const q of p0) { const last = p[p.length - 1]; if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) > 1e-7) p.push(q); }
  while (p.length > 2 && Math.hypot(p[0][0] - p[p.length - 1][0], p[0][1] - p[p.length - 1][1]) < 1e-7) p.pop();
  if (p.length < 3 || Math.abs(area2(p)) < 1e-9) return null;
  let pen: any = R.draw(p[0]);
  for (let i = 1; i < p.length; i++) pen = pen.lineTo(p[i]);
  return pen.close() as R.Drawing;
}
// ---------------------------------------------------------------- text
/** OpenSCAD's text(): DadCAD's font, sized as OpenSCAD sizes it (its em is size / 0.72), placed by its 2D affine */
function textDrawing(s: Extract<Csg2, { k: "text" }>): R.Drawing | null {
  if (!s.text.trim()) return null;
  return polyDrawing(polySet(s));
}
/** the letters' outlines where they end up: pieces with holes */
function textLayout(s: Extract<Csg2, { k: "text" }>): { outer: V2[]; holes: V2[][] }[] {
  const cap = (s.size / 0.72) * capRatio();
  const extra = (s.spacing - 1) * 0.55 * (s.size / 0.72);
  const align = s.halign === "center" ? "center" : s.halign === "right" ? "right" : "left";
  const t = textRegions({ text: s.text.replace(/\n/g, " "), size: cap, spacing: extra, lineHeight: 1, align });
  // textRegions centres the line on its capitals; OpenSCAD puts the baseline (or the box's top / middle / bottom) at y = 0
  let y0 = Infinity, y1 = -Infinity;
  for (const r of t.regions) for (const [, y] of r.outer) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const dy = s.valign === "baseline" ? cap / 2 : s.valign === "top" ? -y1 : s.valign === "bottom" ? -y0 : -(y0 + y1) / 2;
  const [a, b, c, d, tx, ty] = s.m;
  const tf = (p: V2): V2 => { const x = p[0], y = p[1] + dy; return [a * x + b * y + tx, c * x + d * y + ty]; };
  return t.regions.map((r) => ({ outer: r.outer.map(tf), holes: r.holes.map((hh) => hh.map(tf)) }));
}

// ---------------------------------------------------------------- polygon sets (2D with text in it)
// Letters are thousands of tiny straight edges: OpenCascade's 2D booleans and offsets crawl through them, so a 2D
// shape with text anywhere in it is worked out with Clipper as polygons instead (round things finely divided — text
// is polygons anyway), then each piece is made into one flat face.
const CS = 1e4;   // Clipper works in integers: 0.1 µm
const C = ClipperLib as any;
type CPaths = { X: number; Y: number }[][];
const hasText = (s: Csg2): boolean => s.k === "text" || ("children" in s && s.children.some(hasText)) || (s.k === "offset" && hasText(s.child));
const toC = (p: V2[]) => p.map(([x, y]) => ({ X: Math.round(x * CS), Y: Math.round(y * CS) }));
function clip(type: number, subj: CPaths, clipPaths: CPaths | null, fill = C.PolyFillType.pftNonZero): CPaths {
  const c = new C.Clipper();
  c.AddPaths(subj, C.PolyType.ptSubject, true);
  if (clipPaths) c.AddPaths(clipPaths, C.PolyType.ptClip, true);
  const out = new C.Paths();
  c.Execute(type, out, fill, C.PolyFillType.pftNonZero);
  return out;
}
function polySet(s: Csg2): CPaths {
  switch (s.k) {
    case "poly": return clip(C.ClipType.ctUnion, s.paths.filter((p) => p.length >= 3).map(toC), null, C.PolyFillType.pftEvenOdd);
    case "ellipse": {
      const n = Math.max(64, Math.min(720, Math.ceil(Math.max(s.rx, s.ry) * 24)));
      return s.rx > 1e-9 && s.ry > 1e-9 ? clip(C.ClipType.ctUnion, [toC(ellipsePts(s, n))], null) : [];
    }
    case "text": {
      if (!s.text.trim()) return [];
      const r = textLayout(s);
      return clip(C.ClipType.ctUnion, r.flatMap((g) => [toC(g.outer), ...g.holes.map(toC)]), null);
    }
    case "offset": {
      const inner = polySet(s.child);
      const dist = (s.r ?? s.delta ?? 0) * CS;
      if (!inner.length || Math.abs(dist) < 1e-9) return inner;
      const co = new C.ClipperOffset(2, 0.002 * CS);
      co.AddPaths(inner, s.r != null ? C.JoinType.jtRound : s.chamfer ? C.JoinType.jtSquare : C.JoinType.jtMiter, C.EndType.etClosedPolygon);
      const out = new C.Paths(); co.Execute(out, dist);
      return out;
    }
    case "hull": {
      const pr = hullPrims2(s.children);
      const pts = [...pr.pts];
      for (const c of pr.circles) pts.push(...ellipsePts({ c: c.c, rx: c.r, ry: c.r, rot: 0 }, 180));
      const h = hull2(pts.map((p) => ({ p, tag: -1 }))).map((q) => q.p);
      return h.length >= 3 ? [toC(h)] : [];
    }
    case "minkowski": {
      let acc = s.children[0] ? polySet(s.children[0]) : [];
      for (const ch of s.children.slice(1)) acc = minkowskiPaths(acc, polySet(ch));
      return acc;
    }
    case "union": return clip(C.ClipType.ctUnion, s.children.flatMap(polySet), null);
    case "difference": {
      const [first, ...rest] = s.children;
      const base = first ? polySet(first) : [];
      if (!base.length) return [];
      const cut = rest.flatMap(polySet);
      return cut.length ? clip(C.ClipType.ctDifference, base, clip(C.ClipType.ctUnion, cut, null)) : base;
    }
    case "intersection": {
      let out = s.children[0] ? polySet(s.children[0]) : [];
      for (const ch of s.children.slice(1)) { if (!out.length) break; out = clip(C.ClipType.ctIntersection, out, polySet(ch)); }
      return out;
    }
  }
}
/** a polygon set as pieces: each outline with the holes in it (islands in holes are pieces of their own) */
function pieces(paths: CPaths): { outer: V2[]; holes: V2[][] }[] {
  const c = new C.Clipper(); c.AddPaths(paths, C.PolyType.ptSubject, true);
  const tree = new C.PolyTree(); c.Execute(C.ClipType.ctUnion, tree, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  const back = (p: any[]) => p.map((q) => [q.X / CS, q.Y / CS] as V2);
  const out: { outer: V2[]; holes: V2[][] }[] = [];
  const walk = (node: any) => { for (const ch of node.Childs()) if (!ch.IsHole()) { out.push({ outer: back(ch.Contour()), holes: ch.Childs().map((h: any) => back(h.Contour())) }); for (const h of ch.Childs()) walk(h); } };
  walk(tree);
  return out.filter((p) => p.outer.length >= 3);
}
/** a polygon set, flat on z = 0, pushed up h: one prism per piece (pieces don't touch, so no 3D booleans) */
function polyPrism(paths: CPaths, h: number): Shape | null {
  const ps = pieces(paths);
  if (!ps.length) return null;
  const solids = ps.map((p) => R.basicFaceExtrusion(faceOf(p.outer, p.holes), new R.Vector([0, 0, h])) as Shape);
  return (solids.length === 1 ? solids[0] : R.makeCompound(solids)) as Shape;
}
/** a polygon set as a drawing (for a twisted or tapered extrusion, or a spin) */
function polyDrawing(paths: CPaths): R.Drawing | null {
  let out: R.Drawing | null = null;
  for (const p of pieces(paths)) {
    let d = pathDrawing(p.outer); if (!d) continue;
    for (const hh of p.holes) { const hd = pathDrawing(hh); if (hd) d = d.cut(hd); }
    out = out ? out.fuse(d) : d;
  }
  return out;
}

// ---------------------------------------------------------------- Minkowski sums
/** the sum of two polygon sets: each outline of B swept round A's, plus A (and B) carried along so the inside fills */
function minkowskiPaths(a: CPaths, b: CPaths): CPaths {
  if (!a.length || !b.length) return [];
  const parts: CPaths = [];
  for (const pb of pieces(b)) {
    const pat = toC(pb.outer);
    const sw = C.Clipper.MinkowskiSum(pat, a, true);
    parts.push(...sw);
    // A moved by a point of B (the sweep only covers the band round A's outline)
    const o = pat[0];
    for (const pa of a) parts.push(pa.map((q: any) => ({ X: q.X + o.X, Y: q.Y + o.Y })));
  }
  return clip(C.ClipType.ctUnion, parts, null);
}
const isCircle = (s: Csg2): s is Extract<Csg2, { k: "ellipse" }> => s.k === "ellipse" && Math.abs(s.rx - s.ry) < 1e-9 * Math.max(1, s.rx);
/** 2D Minkowski: with circles it's an exact round offset (true arcs); otherwise the polygon sum */
function minkowski2(children: Csg2[]): R.Drawing | null {
  const circles = children.filter(isCircle), rest = children.filter((c) => !isCircle(c));
  if (!rest.length) {
    // only circles: a circle of the summed radii at the summed centres
    const r = circles.reduce((s, c) => s + c.rx, 0), cx = circles.reduce((s, c) => s + c.c[0], 0), cy = circles.reduce((s, c) => s + c.c[1], 0);
    return drawing({ k: "ellipse", c: [cx, cy], rx: r, ry: r, rot: 0 });
  }
  const base: Csg2 = rest.length === 1 ? rest[0] : { k: "minkowski", children: rest };
  let d = rest.length === 1 ? drawing(base) : polyDrawing(polySet(base));
  if (!d || !circles.length) return d;
  const r = circles.reduce((s, c) => s + c.rx, 0), dx = circles.reduce((s, c) => s + c.c[0], 0), dy = circles.reduce((s, c) => s + c.c[1], 0);
  d = d.offset(r, { lineJoinType: "round" });
  return Math.abs(dx) + Math.abs(dy) > 0 ? d.translate(dx, dy) : d;
}

/** a solid grown by r all round (round edges and corners): its Minkowski sum with a ball */
function offset3(s: Shape, r: number): Shape {
  const O = oc();
  const v0 = R.measureVolume(s as any);
  for (const join of [O.GeomAbs_JoinType.GeomAbs_Arc]) {
    const off = new O.BRepOffsetAPI_MakeOffsetShape(), pr = new O.Message_ProgressRange();
    try {
      off.PerformByJoin(s.wrapped, r, 1e-4, O.BRepOffset_Mode.BRepOffset_Skin, false, false, join, false, pr);
      if (!off.IsDone()) continue;
      let out = R.cast(off.Shape()) as Shape;
      if ((out as any).wrapped.ShapeType() !== O.TopAbs_ShapeEnum.TopAbs_SOLID) {
        const mk = new O.BRepBuilderAPI_MakeSolid();
        const ex = new O.TopExp_Explorer(out.wrapped, O.TopAbs_ShapeEnum.TopAbs_SHELL, O.TopAbs_ShapeEnum.TopAbs_SHAPE);
        for (; ex.More(); ex.Next()) mk.Add(O.TopoDS.Shell(ex.Current()));
        ex.delete();
        out = R.cast(mk.Solid()) as Shape; mk.delete();
      }
      const v = R.measureVolume(out as any);
      if (v > v0) return out;
    } catch { /* below */ }
    finally { off.delete(); pr.delete(); }
  }
  throw new BuildError("A minkowski() with a sphere couldn't round that shape");
}
/** a ball (a sphere under a uniform scale): its radius and centre */
function asBall(n: Csg3): { r: number; c: V3 } | null {
  if (n.k !== "sphere") return null;
  const rs = rotScale(lin(n.m));
  if (!rs || Math.abs(Math.abs(rs.s[0]) - Math.abs(rs.s[1])) > 1e-9 || Math.abs(Math.abs(rs.s[1]) - Math.abs(rs.s[2])) > 1e-9) return null;
  return { r: n.r * Math.abs(rs.s[0]), c: tr(n.m) };
}
/** an upright round disc-cylinder (a straight cylinder along z): its radius, centre (x, y) and z range */
function asUprightDisc(n: Csg3): { r: number; c: V2; z: [number, number] } | null {
  if (n.k !== "cylinder" || n.sides || Math.abs(n.r1 - n.r2) > 1e-12) return null;
  const a = lin(n.m), ez = col(a, 2), ex = col(a, 0), ey = col(a, 1);
  if (Math.abs(ez[0]) + Math.abs(ez[1]) > 1e-9 || Math.abs(ex[2]) + Math.abs(ey[2]) > 1e-9) return null;
  const kx = Math.hypot(ex[0], ex[1]), ky = Math.hypot(ey[0], ey[1]);
  if (Math.abs(kx - ky) > 1e-9 || Math.abs(dot3(ex, ey)) > 1e-9) return null;
  const z0 = n.center ? -n.h / 2 : 0, za = n.m[11] + ez[2] * z0, zb = n.m[11] + ez[2] * (z0 + n.h);
  return { r: n.r1 * kx, c: [n.m[3], n.m[7]], z: [Math.min(za, zb), Math.max(za, zb)] };
}
/** a shape that's a straight prism along z: its section and z range (null if it isn't) */
function zPrism(n: Csg3): { sec: Csg2; z: [number, number] } | null {
  const up = (m: M34) => Math.abs(m[2]) + Math.abs(m[6]) < 1e-12 && Math.abs(m[8]) + Math.abs(m[9]) < 1e-12 && m[10] > 0;
  const range = (m: M34, z0: number, z1: number): [number, number] => [m[11] + m[10] * z0, m[11] + m[10] * z1];
  const m2 = (m: M34): [number, number, number, number] => [m[0], m[1], m[4], m[5]];
  const shift = (s: Csg2, m: M34): Csg2 => {
    const t = affine2(s, m2(m));
    return translate2(t, m[3], m[7]);
  };
  switch (n.k) {
    case "cube": {
      if (!up(n.m)) return null;
      const lo = n.center ? n.size.map((v) => -v / 2) : [0, 0, 0], hi = n.center ? n.size.map((v) => v / 2) : n.size;
      return { sec: shift({ k: "poly", paths: [[[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]]] }, n.m), z: range(n.m, lo[2], hi[2]) };
    }
    case "cylinder": {
      if (!up(n.m) || Math.abs(n.r1 - n.r2) > 1e-12) return null;
      const z0 = n.center ? -n.h / 2 : 0;
      const sec: Csg2 = n.sides ? { k: "poly", paths: [Array.from({ length: n.sides }, (_, i) => [n.r1 * Math.cos((2 * Math.PI * i) / n.sides!), n.r1 * Math.sin((2 * Math.PI * i) / n.sides!)] as V2)] } : { k: "ellipse", c: [0, 0], rx: n.r1, ry: n.r1, rot: 0 };
      return { sec: shift(sec, n.m), z: range(n.m, z0, z0 + n.h) };
    }
    case "linear": {
      if (!up(n.m) || Math.abs(n.twist) > 1e-12 || Math.abs(n.scale[0] - 1) + Math.abs(n.scale[1] - 1) > 1e-12) return null;
      const z0 = n.center ? -n.h / 2 : 0;
      return { sec: shift(n.shape, n.m), z: range(n.m, z0, z0 + n.h) };
    }
    case "union": case "hull": case "intersection": case "difference": {
      const ps = n.children.map(zPrism);
      if (!ps.length || ps.some((p) => !p)) return null;
      const z = ps[0]!.z;
      const same = (p: { z: [number, number] }) => Math.abs(p.z[0] - z[0]) < 1e-9 && Math.abs(p.z[1] - z[1]) < 1e-9;
      // a cut that goes right through is still a prism
      if (n.k === "difference") { if (ps.slice(1).some((p) => p!.z[0] > z[0] + 1e-9 || p!.z[1] < z[1] - 1e-9)) return null; }
      else if (!ps.every((p) => same(p!))) return null;
      return { sec: { k: n.k === "hull" ? "hull" : n.k, children: ps.map((p) => p!.sec) } as Csg2, z };
    }
    default: return null;
  }
}
function translate2(s: Csg2, dx: number, dy: number): Csg2 {
  if (Math.abs(dx) + Math.abs(dy) < 1e-15) return s;
  if (s.k === "poly") return { k: "poly", paths: s.paths.map((p) => p.map(([x, y]) => [x + dx, y + dy] as V2)) };
  if (s.k === "ellipse") return { ...s, c: [s.c[0] + dx, s.c[1] + dy] };
  if (s.k === "text") return { ...s, m: [s.m[0], s.m[1], s.m[2], s.m[3], s.m[4] + dx, s.m[5] + dy] };
  if (s.k === "offset") return { ...s, child: translate2(s.child, dx, dy) };
  // a sum moves once: by its first part
  if (s.k === "minkowski") return { ...s, children: s.children.map((c, i) => (i ? c : translate2(c, dx, dy))) };
  return { ...s, children: s.children.map((c) => translate2(c, dx, dy)) } as Csg2;
}
/** a shape that's convex (its hull is itself) */
function convex3(n: Csg3): boolean {
  if (n.k === "cube" || n.k === "sphere" || n.k === "hull" || n.k === "polyhedron") return true;
  if (n.k === "cylinder") return true;
  if (n.k === "minkowski") return n.children.every(convex3);
  if (n.k === "linear") { const s = n.shape; return Math.abs(n.twist) < 1e-12 && (s.k === "ellipse" || s.k === "hull" || (s.k === "poly" && s.paths.length === 1 && convexPoly(s.paths[0]))); }
  return false;
}
function convexPoly(p: V2[]) {
  let sign = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], c = p[(i + 2) % p.length];
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cr) < 1e-12) continue;
    if (sign && Math.sign(cr) !== sign) return false;
    sign = Math.sign(cr);
  }
  return true;
}
/**
 * 3D Minkowski sums DadCAD can make:
 * - with a ball: the rest grown by its radius — exact, with round edges and corners (the usual "round this box")
 * - with an upright cylinder, on a shape that's a prism along z: its section offset round, made taller — exact
 * - of convex shapes: the hull of their summed points (flat facets on round parts)
 */
function minkowski3(children: Csg3[]): Shape | null {
  const balls: { r: number; c: V3 }[] = [], discs: { r: number; c: V2; z: [number, number] }[] = [], rest: Csg3[] = [];
  for (const ch of children) { const b = asBall(ch); if (b) { balls.push(b); continue; } const d = asUprightDisc(ch); if (d) { discs.push(d); continue; } rest.push(ch); }
  const ballR = balls.reduce((s, b) => s + b.r, 0);
  const shift: V3 = [0, 1, 2].map((i) => balls.reduce((s, b) => s + b.c[i], 0)) as V3;
  let solid: Shape | null = null;
  if (rest.length === 0 && discs.length === 0) {
    solid = R.makeSphere(ballR) as Shape;
  } else if (discs.length && rest.length <= 1) {
    // base: the one other shape (or the first disc) as a prism along z, its section grown by the discs' radii
    const base = rest.length ? zPrism(rest[0]) : (() => { const d = discs.shift()!; return { sec: { k: "ellipse", c: d.c, rx: d.r, ry: d.r, rot: 0 } as Csg2, z: d.z }; })();
    if (!base) throw new BuildError("minkowski() with a cylinder works on shapes that stand straight up along z (boxes, cylinders, plain linear_extrudes) — this one doesn't");
    const r = discs.reduce((s, d) => s + d.r, 0), dx = discs.reduce((s, d) => s + d.c[0], 0), dy = discs.reduce((s, d) => s + d.c[1], 0);
    const z0 = base.z[0] + discs.reduce((s, d) => s + d.z[0], 0), z1 = base.z[1] + discs.reduce((s, d) => s + d.z[1], 0);
    let d = drawing(base.sec); if (!d) return null;
    if (r > 1e-12) d = d.offset(r, { lineJoinType: "round" });
    if (Math.abs(dx) + Math.abs(dy) > 0) d = d.translate(dx, dy);
    solid = d.sketchOnPlane("XY", z0).extrude(z1 - z0) as Shape;
  } else {
    const parts = [...rest, ...discs.map((d) => ({ k: "cylinder", h: d.z[1] - d.z[0], r1: d.r, r2: d.r, center: false, m: [1, 0, 0, d.c[0], 0, 1, 0, d.c[1], 0, 0, 1, d.z[0]] }) as Csg3)];
    if (parts.length === 1) solid = build(parts[0]);
    else {
      if (!parts.every(convex3)) throw new BuildError("minkowski() of these shapes isn't supported yet — DadCAD makes it with a sphere (rounding anything), with an upright cylinder on an upright shape, or of convex shapes");
      // the sum of convex shapes is the hull of every pair of points summed
      let pts: V3[] = leafPoints3(parts[0]);
      for (const p of parts.slice(1)) {
        const q = leafPoints3(p), next: V3[] = [];
        for (const a of pts) for (const b of q) next.push([a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
        pts = next.length > 200000 ? thin(next) : next;
      }
      solid = pointHull(pts);
    }
  }
  if (!solid) return null;
  if (ballR > 1e-12 && (rest.length || discs.length)) solid = offset3(solid, ballR);
  return Math.abs(shift[0]) + Math.abs(shift[1]) + Math.abs(shift[2]) > 0 ? (solid.translate(shift) as Shape) : solid;
}
/** points on any shape (its hull's) */
function leafPoints3(n: Csg3): V3[] { return hullLeaves([n]).flatMap(leafPoints); }
/** keep every other point until it's a workable number (the hull of a convex sum barely changes) */
function thin(p: V3[]): V3[] { const k = Math.ceil(p.length / 200000); return p.filter((_, i) => i % k === 0); }

// ---------------------------------------------------------------- hulls
/** what a hull is taken of: loose points, and whole circles (kept round, so the hull's ends are true arcs) */
interface Prims2 { pts: V2[]; circles: { c: V2; r: number }[] }
const ELL_N = 96;
function ellipsePts(e: { c: V2; rx: number; ry: number; rot: number }, n = ELL_N): V2[] {
  const r = (e.rot * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
  return Array.from({ length: n }, (_, i) => { const t = (2 * Math.PI * i) / n, x = e.rx * Math.cos(t), y = e.ry * Math.sin(t); return [e.c[0] + cs * x - sn * y, e.c[1] + sn * x + cs * y] as V2; });
}
/** points (and circles) whose hull is the hull of these shapes */
function hullPrims2(list: Csg2[], out: Prims2 = { pts: [], circles: [] }): Prims2 {
  for (const s of list) {
    if (s.k === "poly") for (const p of s.paths) out.pts.push(...p);
    else if (s.k === "ellipse") {
      if (Math.abs(s.rx - s.ry) < 1e-9 * Math.max(1, s.rx)) out.circles.push({ c: s.c, r: s.rx });
      else out.pts.push(...ellipsePts(s));
    } else if (s.k === "hull" || s.k === "union") hullPrims2(s.children, out);
    else if (s.k === "offset" && (s.r ?? 0) > 0) {
      // growing by r rounds every corner: the hull of the grown shape is the hull of circles of r round the shape's
      const inner = hullPrims2([s.child]);
      for (const p of inner.pts) out.circles.push({ c: p, r: s.r! });
      for (const q of inner.circles) out.circles.push({ c: q.c, r: q.r + s.r! });
    } else {
      // anything else: the outline of what it makes
      const d = drawing(s); if (d) out.pts.push(...outlinePts(d));
    }
  }
  return out;
}
/** points round a drawing's outline (its edges sampled) */
function outlinePts(d: R.Drawing): V2[] {
  const pts: V2[] = [];
  const face = (d.sketchOnPlane("XY") as any).face();
  for (const e of face.edges as any[]) {
    const n = e.geomType === "LINE" ? 1 : 48;
    for (let i = 0; i <= n; i++) { const p = e.pointAt(i / n); pts.push([p.x, p.y]); }
  }
  return pts;
}
/** convex hull (anticlockwise) of tagged points: tag ≥ 0 is the circle the point lies on */
function hull2(pts: { p: V2; tag: number }[]) {
  const ps = [...pts].sort((u, v) => u.p[0] - v.p[0] || u.p[1] - v.p[1]);
  const cr = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: typeof ps = [], up: typeof ps = [];
  for (const q of ps) { while (lo.length >= 2 && cr(lo[lo.length - 2].p, lo[lo.length - 1].p, q.p) <= 1e-12) lo.pop(); lo.push(q); }
  for (let i = ps.length - 1; i >= 0; i--) { const q = ps[i]; while (up.length >= 2 && cr(up[up.length - 2].p, up[up.length - 1].p, q.p) <= 1e-12) up.pop(); up.push(q); }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}
/** the hull as a drawing: straight between, and true arcs where it runs round a circle */
function hull2Drawing(pr: Prims2): R.Drawing | null {
  const N = 360;
  const tagged: { p: V2; tag: number }[] = pr.pts.map((p) => ({ p, tag: -1 }));
  pr.circles.forEach((c, k) => { if (c.r > 1e-9) for (let i = 0; i < N; i++) { const t = (2 * Math.PI * i) / N; tagged.push({ p: [c.c[0] + c.r * Math.cos(t), c.c[1] + c.r * Math.sin(t)], tag: k }); } else tagged.push({ p: c.c, tag: -1 }); });
  if (tagged.length < 3) return null;
  const h = hull2(tagged);
  if (h.length < 3) return null;
  // one circle all the way round: it's the circle
  if (h.every((q) => q.tag === h[0].tag && q.tag >= 0)) { const c = pr.circles[h[0].tag]; return R.drawCircle(c.r).translate(c.c[0], c.c[1]); }
  // start where the tag changes, so no arc is split at the seam
  let st = h.findIndex((q, i) => q.tag !== h[(i - 1 + h.length) % h.length].tag);
  if (st < 0) st = 0;
  const seq = [...h.slice(st), ...h.slice(0, st)];
  let pen: any = R.draw(seq[0].p);
  let i = 0;
  const m = seq.length;
  while (i < m) {
    const tag = seq[i].tag;
    let j = i;
    while (tag >= 0 && j + 1 < m && seq[j + 1].tag === tag) j++;
    if (j > i + 1) {
      const mid = seq[Math.floor((i + j) / 2)].p;
      pen = i === 0 ? pen.threePointsArcTo(seq[j].p, mid) : pen.threePointsArcTo(seq[j].p, mid);
    } else if (j === i + 1) pen = pen.lineTo(seq[j].p);
    // on to the next run (a straight line to its first point)
    if (j + 1 < m) pen = pen.lineTo(seq[j + 1].p);
    i = j + 1;
  }
  return pen.close() as R.Drawing;
}

/** a 2D shape as a replicad drawing (null: nothing there) */
function drawing(s: Csg2): R.Drawing | null {
  if (s.k === "ellipse") {
    if (!(s.rx > 1e-9) || !(s.ry > 1e-9)) return null;
    let d: R.Drawing;
    if (Math.abs(s.rx - s.ry) < 1e-9 * Math.max(1, s.rx)) d = R.drawCircle(s.rx);
    else if (s.rx >= s.ry) d = R.drawEllipse(s.rx, s.ry).rotate(s.rot);
    else d = R.drawEllipse(s.ry, s.rx).rotate(s.rot + 90);
    return d.translate(s.c[0], s.c[1]);
  }
  if (s.k === "poly") {
    // even-odd, as OpenSCAD fills polygon(paths): biggest first; inside an odd number of others → a hole
    const ps = s.paths.filter((p) => p.length >= 3).map((p) => ({ p, a: Math.abs(area2(p)) })).sort((x, y) => y.a - x.a);
    let out: R.Drawing | null = null;
    for (const { p } of ps) {
      const d = pathDrawing(p); if (!d) continue;
      const depth = ps.filter((o) => o.p !== p && inside2(p[0], o.p)).length;
      if (depth % 2 === 0) out = out ? out.fuse(d) : d;
      else if (out) out = out.cut(d);
    }
    return out;
  }
  if (s.k === "offset") {
    const d = drawing(s.child); if (!d) return null;
    const dist = s.r ?? s.delta ?? 0;
    if (Math.abs(dist) < 1e-12) return d;
    try { return d.offset(dist, { lineJoinType: s.r != null ? "round" : s.chamfer ? "bevel" : "miter" }); }
    catch { if (dist < 0) return null; throw new BuildError("An offset() couldn't be made of that shape"); }
  }
  if (s.k === "text") return textDrawing(s);
  if (s.k === "hull") return hull2Drawing(hullPrims2(s.children));
  if (s.k === "minkowski") return minkowski2(s.children);
  const parts = s.children.map(drawing);
  if (s.k === "union") { let out: R.Drawing | null = null; for (const d of parts) if (d) out = out ? out.fuse(d) : d; return out; }
  if (s.k === "difference") { let out = parts[0]; if (!out) return null; for (const d of parts.slice(1)) if (d) out = out.cut(d); return out; }
  let out = parts[0]; if (!out) return null;
  for (const d of parts.slice(1)) { if (!d) return null; out = out.intersect(d); }
  return out;
}

// ---------------------------------------------------------------- 3D leaves
function sheared(what: string): never {
  throw new BuildError(`A ${what} is skewed by its transforms (a scale after a rotation, or a multmatrix shear) — DadCAD can't make a skewed ${what} yet`);
}
function boxLeaf(n: Extract<Csg3, { k: "cube" }>): Shape {
  const rs = rotScale(lin(n.m)); if (!rs) sheared("cube");
  const lo = n.center ? n.size.map((v) => -v / 2) : [0, 0, 0], hi = n.center ? n.size.map((v) => v / 2) : n.size;
  const a = lo.map((v, i) => v * rs.s[i]), b = hi.map((v, i) => v * rs.s[i]);
  const p0: V3 = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])], p1: V3 = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  if (p1.some((v, i) => v - p0[i] < 1e-7)) throw new BuildError("A cube has a size of zero");
  return place(R.makeBox(p0, p1) as Shape, rs.q, tr(n.m));
}
function sphereLeaf(n: Extract<Csg3, { k: "sphere" }>): Shape {
  if (!(n.r > 1e-7)) throw new BuildError("A sphere has a radius of zero");
  const a = lin(n.m);
  const rs = rotScale(a);
  if (rs && Math.abs(Math.abs(rs.s[0]) - Math.abs(rs.s[1])) < 1e-9 && Math.abs(Math.abs(rs.s[1]) - Math.abs(rs.s[2])) < 1e-9)
    return place(R.makeSphere(n.r * Math.abs(rs.s[0])) as Shape, [[1, 0, 0], [0, 1, 0], [0, 0, 1]], tr(n.m));
  // any transform of a ball is an ellipsoid: its axes are A·Aᵀ's eigenvectors, its radii r·√eigenvalues
  const aat = [0, 1, 2].map((i) => [0, 1, 2].map((j) => dot3(a[i], a[j])));
  const { vals, vecs } = eigSym(aat);
  const q: M3 = [[vecs[0][0], vecs[1][0], vecs[2][0]], [vecs[0][1], vecs[1][1], vecs[2][1]], [vecs[0][2], vecs[1][2], vecs[2][2]]];
  if (det3(q) < 0) { for (const r of q) r[2] = -r[2]; }
  const radii = vals.map((v) => n.r * Math.sqrt(Math.max(v, 0)));
  if (radii.some((r) => !(r > 1e-7))) throw new BuildError("A sphere was flattened to nothing by its scale");
  return place(R.makeEllipsoid(radii[0], radii[1], radii[2]) as Shape, q, tr(n.m));
}
/** a round or few-sided cylinder / cone, sizes already scaled: x/y radii at the bottom, the top's size as a fraction */
function cylLeaf(n: Extract<Csg3, { k: "cylinder" }>): Shape {
  const rs = rotScale(lin(n.m)); if (!rs) sheared("cylinder");
  const [sx, sy, sz] = rs.s;
  const h = n.h * Math.abs(sz);
  if (!(h > 1e-7)) throw new BuildError("A cylinder has a height of zero");
  if (!(n.r1 > 1e-9) && !(n.r2 > 1e-9)) throw new BuildError("A cylinder has a radius of zero");
  // which way it runs after the scale: z0 → z0 + h (a negative z scale flips it)
  const z0 = n.center ? -h / 2 : sz < 0 ? -h : 0;
  const flip = sz < 0;
  const rb = flip ? n.r2 : n.r1, rt = flip ? n.r1 : n.r2;   // bottom / top radii, after the flip
  const round = !n.sides, circ = Math.abs(Math.abs(sx) - Math.abs(sy)) < 1e-9;
  let s: Shape;
  if (round && circ) {
    const k = Math.abs(sx), b = rb * k, t = rt * k;
    if (Math.abs(b - t) < 1e-9) s = R.makeCylinder(b, h, [0, 0, z0]) as Shape;
    else {
      let pen: any = R.draw([0, 0]);
      if (b > 1e-9) pen = pen.hLine(b);
      pen = pen.lineTo([t, h]);
      if (t > 1e-9) pen = pen.hLineTo(0);
      s = ((pen.close() as R.Drawing).sketchOnPlane("XZ").revolve([0, 0, 1]) as Shape).translate(0, 0, z0) as Shape;
    }
  } else {
    // an elliptic or few-sided one: its bottom outline, pushed up and scaled to the top's size
    const big = Math.max(rb, rt), small = Math.min(rb, rt);
    let base: Csg2;
    if (round) base = { k: "ellipse", c: [0, 0], rx: big, ry: big, rot: 0 };
    else base = { k: "poly", paths: [Array.from({ length: n.sides! }, (_, i) => { const a = (2 * Math.PI * i) / n.sides!; return [big * Math.cos(a), big * Math.sin(a)] as V2; })] };
    base = affine2(base, [sx, 0, 0, sy]);
    const d = drawing(base); if (!d) throw new BuildError("A cylinder came out with no area");
    const fac = big > 0 ? small / big : 1;
    const growing = rt >= rb;   // build from the big end towards the small one
    const sk = d.sketchOnPlane("XY", growing ? z0 + h : z0);
    const dir: V3 = growing ? [0, 0, -1] : [0, 0, 1];
    s = (Math.abs(fac - 1) < 1e-9
      ? sk.extrude(h, { extrusionDirection: dir })
      : sk.extrude(h, { extrusionDirection: dir, extrusionProfile: { profile: "linear", endFactor: Math.max(fac, 1e-3) } })) as Shape;
  }
  return place(s, rs.q, tr(n.m));
}
function polyLeaf(n: Extract<Csg3, { k: "polyhedron" }>): Shape {
  // the transform goes straight onto the points (any affine one is fine here)
  const m = n.m, a = lin(m), t = tr(m);
  const pts = n.points.map((p) => [dot3(a[0], p) + t[0], dot3(a[1], p) + t[1], dot3(a[2], p) + t[2]] as V3);
  const mirrored = det3(a) < 0;
  const faces: R.Face[] = [];
  for (const f of n.faces) {
    if (f.length < 3) continue;
    // OpenSCAD lists a face's points clockwise seen from outside; OpenCascade wants them anticlockwise
    const idx = mirrored ? f : [...f].reverse();
    const ring = idx.map((i) => { const p = pts[i]; if (!p) throw new BuildError("A polyhedron face points at a point that isn't in its list"); return p; });
    try { faces.push(R.makePolygon(ring)); } catch { throw new BuildError("A polyhedron has a face that isn't flat — split it into triangles"); }
  }
  if (faces.length < 4) throw new BuildError("A polyhedron needs at least 4 faces");
  let s: Shape;
  try { s = R.makeSolid(faces) as Shape; } catch { throw new BuildError("A polyhedron's faces don't close up into a solid"); }
  return s;
}
function extrudeLeaf(n: Extract<Csg3, { k: "linear" }>): Shape {
  const rs = rotScale(lin(n.m)); if (!rs) sheared("linear_extrude");
  const [sx, sy, sz] = rs.s;
  const shape = affine2(n.shape, [sx, 0, 0, sy]);
  const h = n.h * Math.abs(sz);
  const plain = Math.abs(n.twist) < 1e-9 && Math.abs(n.scale[0] - 1) + Math.abs(n.scale[1] - 1) < 1e-9;
  if (hasText(shape) && plain) {
    if (!(h > 1e-7)) throw new BuildError("A linear_extrude has a height of zero");
    const s = polyPrism(polySet(shape), h); if (!s) throw new BuildError("A linear_extrude has nothing (or no area) to extrude");
    const z0 = n.center ? -h / 2 : sz < 0 ? -h : 0;
    return place(Math.abs(z0) > 0 ? (s.translate(0, 0, z0) as Shape) : s, rs.q, tr(n.m));
  }
  const d = hasText(shape) ? polyDrawing(polySet(shape)) : drawing(shape);
  if (!d) throw new BuildError("A linear_extrude has nothing (or no area) to extrude");
  if (!(h > 1e-7)) throw new BuildError("A linear_extrude has a height of zero");
  if (Math.abs(n.scale[0] - n.scale[1]) > 1e-9) throw new BuildError("linear_extrude with a different scale in x and y isn't supported yet");
  const z0 = n.center ? -h / 2 : sz < 0 ? -h : 0;
  // OpenSCAD twists clockwise seen from above for a positive twist; a flipped part twists the other way
  const twist = -n.twist * (sz < 0 ? -1 : 1) * Math.sign(sx * sy || 1);
  const fac = n.scale[0];
  const opts: any = {};
  if (Math.abs(twist) > 1e-9) opts.twistAngle = twist;
  if (Math.abs(fac - 1) > 1e-9) opts.extrusionProfile = { profile: "linear", endFactor: Math.max(fac, 1e-3) };
  if (sz < 0 && !n.center) { opts.extrusionDirection = [0, 0, -1]; }
  const sk = d.sketchOnPlane("XY", sz < 0 && !n.center ? 0 : z0);
  const s = sk.extrude(h, opts) as Shape;
  return place(s, rs.q, tr(n.m));
}
function revolveLeaf(n: Extract<Csg3, { k: "rotate" }>): Shape {
  const rs = rotScale(lin(n.m)); if (!rs) sheared("rotate_extrude");
  const [sx, sy, sz] = rs.s;
  if (Math.abs(Math.abs(sx) - Math.abs(sy)) > 1e-9) throw new BuildError("A rotate_extrude scaled differently in x and y would be oval — DadCAD can't make that yet");
  // the profile's x is the radius (scaled with x/y), its y the height (scaled with z)
  const shape = affine2(n.shape, [Math.abs(sx), 0, 0, sz]);
  const d = hasText(shape) ? polyDrawing(polySet(shape)) : drawing(shape);
  if (!d) throw new BuildError("A rotate_extrude has nothing to spin");
  const ang = Math.max(-360, Math.min(360, n.angle));
  if (!(Math.abs(ang) > 1e-6)) throw new BuildError("A rotate_extrude has an angle of zero");
  let s = d.sketchOnPlane("XZ").revolve([0, 0, 1], { angle: Math.abs(ang) }) as Shape;
  if (ang < 0) s = s.rotate(ang, [0, 0, 0], [0, 0, 1]) as Shape;
  // a mirror in x/y (negative scale) on a part of a turn: mirror the result across the XZ plane
  if (sx * sy < 0 && Math.abs(ang) < 360) s = s.mirror("XZ") as Shape;
  return place(s, rs.q, tr(n.m));
}

// ---------------------------------------------------------------- 3D hulls
type Leaf3 = Exclude<Csg3, { children: Csg3[] }>;
const apply = (m: M34, p: V3): V3 => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3], m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7], m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];
/** the leaves a hull is taken of (a difference contributes its first part — what it cuts can only shrink it) */
function hullLeaves(list: Csg3[], out: Leaf3[] = []): Leaf3[] {
  for (const n of list) {
    if (n.k === "union" || n.k === "hull" || n.k === "intersection") hullLeaves(n.children, out);
    else if (n.k === "minkowski") hullLeavesMink(n, out);
    else if (n.k === "difference") { if (n.children[0]) hullLeaves([n.children[0]], out); }
    else out.push(n as Leaf3);
  }
  return out;
}
/** a Minkowski sum inside a hull: its points are the sums of its parts' points (as a polyhedron leaf) */
function hullLeavesMink(n: Extract<Csg3, { k: "minkowski" }>, out: Leaf3[]) {
  let pts: V3[] = [[0, 0, 0]];
  for (const ch of n.children) { const q = leafPoints3(ch), next: V3[] = []; for (const a of pts) for (const b of q) next.push([a[0] + b[0], a[1] + b[1], a[2] + b[2]]); pts = next.length > 200000 ? thin(next) : next; }
  out.push({ k: "polyhedron", points: pts, faces: [], m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] });
}
/** points on a 2D shape's outline (circles sampled) */
function outline2(s: Csg2, n = 64): V2[] {
  const pr = hullPrims2([s]);
  const pts = [...pr.pts];
  for (const c of pr.circles) for (let i = 0; i < n; i++) { const t = (2 * Math.PI * i) / n; pts.push([c.c[0] + c.r * Math.cos(t), c.c[1] + c.r * Math.sin(t)]); }
  return pts;
}
/** points on a leaf's surface, in the world, whose hull is (close to) the leaf's hull */
function leafPoints(n: Leaf3): V3[] {
  const loc: V3[] = [];
  switch (n.k) {
    case "cube": {
      const lo = n.center ? n.size.map((v) => -v / 2) : [0, 0, 0], hi = n.center ? n.size.map((v) => v / 2) : n.size;
      for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) loc.push([x, y, z]);
      break;
    }
    case "sphere": {
      const L = 16;
      loc.push([0, 0, n.r], [0, 0, -n.r]);
      for (let i = 1; i < L; i++) { const ph = (Math.PI * i) / L; for (let j = 0; j < 2 * L; j++) { const th = (Math.PI * j) / L; loc.push([n.r * Math.sin(ph) * Math.cos(th), n.r * Math.sin(ph) * Math.sin(th), n.r * Math.cos(ph)]); } }
      break;
    }
    case "cylinder": {
      const k = n.sides ?? 64, z0 = n.center ? -n.h / 2 : 0;
      for (const [r, z] of [[n.r1, z0], [n.r2, z0 + n.h]]) {
        if (r < 1e-12) { loc.push([0, 0, z]); continue; }
        for (let i = 0; i < k; i++) { const t = (2 * Math.PI * i) / k; loc.push([r * Math.cos(t), r * Math.sin(t), z]); }
      }
      break;
    }
    case "polyhedron": loc.push(...n.points); break;
    case "linear": {
      const o = outline2(n.shape), z0 = n.center ? -n.h / 2 : 0;
      const layers = Math.abs(n.twist) > 1e-9 || Math.abs(n.scale[0] - 1) + Math.abs(n.scale[1] - 1) > 1e-9 ? 12 : 1;
      for (let i = 0; i <= layers; i++) {
        const t = i / layers, a = (-n.twist * t * Math.PI) / 180, sx = 1 + (n.scale[0] - 1) * t, sy = 1 + (n.scale[1] - 1) * t;
        const c = Math.cos(a), sn = Math.sin(a);
        for (const [x, y] of o) { const X = x * sx, Y = y * sy; loc.push([c * X - sn * Y, sn * X + c * Y, z0 + n.h * t]); }
      }
      break;
    }
    case "rotate": {
      const o = outline2(n.shape), k = 64, ang = n.angle;
      for (let i = 0; i <= k; i++) { const t = ((ang * i) / k) * Math.PI / 180; for (const [r, z] of o) loc.push([r * Math.cos(t), r * Math.sin(t), z]); }
      break;
    }
  }
  return loc.map((p) => apply(n.m, p));
}

/**
 * Upright hulls — every part a straight prism (a cylinder, a box, a plain linear_extrude) along one axis and over the
 * same length — are exact: the 2D hull of their sections (true arcs round the round ones), extruded. A plate with
 * round corners made as hull() of four cylinders comes out with real round corners. null when it isn't one of these.
 */
function prismHull(leaves: Leaf3[]): Shape | null {
  let axis: V3 | null = null, u: V3 | null = null;
  let span: [number, number] | null = null;
  const prims: Prims2 = { pts: [], circles: [] };
  for (const n of leaves) {
    if (!(n.k === "cube" || (n.k === "cylinder" && Math.abs(n.r1 - n.r2) < 1e-12) || (n.k === "linear" && Math.abs(n.twist) < 1e-12 && Math.abs(n.scale[0] - 1) + Math.abs(n.scale[1] - 1) < 1e-12))) return null;
    const a = lin(n.m), ex = col(a, 0), ey = col(a, 1), ez = col(a, 2);
    const lz = len3(ez); if (lz < EPS) return null;
    let w = ez.map((v) => v / lz) as V3;
    if (!axis) { axis = w; const lx = len3(ex); if (lx < EPS) return null; u = ex.map((v) => v / lx) as V3; }
    if (len3(cross3(axis, w)) > 1e-9) return null;
    if (dot3(axis, w) < 0) w = w.map((v) => -v) as V3;
    if (Math.abs(dot3(ex, axis)) > 1e-9 * len3(ex) || Math.abs(dot3(ey, axis)) > 1e-9 * len3(ey)) return null;   // the section isn't square to the axis
    // its length along the axis
    const zr = n.k === "cube" ? (n.center ? [-n.size[2] / 2, n.size[2] / 2] : [0, n.size[2]]) : n.center ? [-n.h / 2, n.h / 2] : [0, n.h];
    const t0 = dot3(apply(n.m, [0, 0, zr[0]]), axis), t1 = dot3(apply(n.m, [0, 0, zr[1]]), axis);
    const sp: [number, number] = [Math.min(t0, t1), Math.max(t0, t1)];
    if (!span) span = sp; else if (Math.abs(span[0] - sp[0]) > 1e-7 || Math.abs(span[1] - sp[1]) > 1e-7) return null;
    // its section, in the plane's (u, v)
    const v = cross3(axis, u!);
    const to2 = (p: V3): V2 => [dot3(p, u!), dot3(p, v)];
    const o = to2(apply(n.m, [0, 0, 0]));
    const m2: [number, number, number, number] = [dot3(ex, u!), dot3(ey, u!), dot3(ex, v), dot3(ey, v)];
    const local: Csg2 = n.k === "cube"
      ? { k: "poly", paths: [[[0, 0], [n.size[0], 0], [n.size[0], n.size[1]], [0, n.size[1]]].map(([x, y]) => (n.center ? [x - n.size[0] / 2, y - n.size[1] / 2] : [x, y]) as V2)] }
      : n.k === "cylinder"
        ? (n.sides ? { k: "poly", paths: [Array.from({ length: n.sides }, (_, i) => [n.r1 * Math.cos((2 * Math.PI * i) / n.sides!), n.r1 * Math.sin((2 * Math.PI * i) / n.sides!)] as V2)] } : { k: "ellipse", c: [0, 0], rx: n.r1, ry: n.r1, rot: 0 })
        : n.shape;
    const pl = hullPrims2([affine2(local, m2)]);
    for (const p of pl.pts) prims.pts.push([p[0] + o[0], p[1] + o[1]]);
    for (const c of pl.circles) prims.circles.push({ c: [c.c[0] + o[0], c.c[1] + o[1]], r: c.r });
  }
  if (!axis || !span || !(span[1] - span[0] > 1e-7)) return null;
  const d = hull2Drawing(prims); if (!d) return null;
  const origin = axis.map((x) => x * span![0]) as V3;
  return d.sketchOnPlane(new R.Plane(origin, u!, axis)).extrude(span[1] - span[0]) as Shape;
}

/** the convex hull of 3D points, as a solid: flat faces (coplanar triangles merged), built from planar polygons */
function pointHull(pts0: V3[]): Shape {
  // drop repeats
  const seen = new Set<string>(), pts: V3[] = [];
  let ext = 0;
  for (const p of pts0) ext = Math.max(ext, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  const q = Math.max(ext, 1) * 1e-9;
  for (const p of pts0) { const k = p.map((v) => Math.round(v / q)).join(","); if (!seen.has(k)) { seen.add(k); pts.push(p); } }
  if (pts.length > 40000) throw new BuildError("That hull has too many points to work out");
  const eps = Math.max(ext, 1) * 1e-9;
  const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  // a first tetrahedron from extreme points
  let i0 = 0; for (let i = 1; i < pts.length; i++) if (pts[i][0] < pts[i0][0]) i0 = i;
  let i1 = -1, best = -1; for (let i = 0; i < pts.length; i++) { const d = len3(sub3(pts[i], pts[i0])); if (d > best) { best = d; i1 = i; } }
  let i2 = -1; best = -1; for (let i = 0; i < pts.length; i++) { const d = len3(cross3(sub3(pts[i1], pts[i0]), sub3(pts[i], pts[i0]))); if (d > best) { best = d; i2 = i; } }
  const n0 = cross3(sub3(pts[i1], pts[i0]), sub3(pts[i2], pts[i0]));
  let i3 = -1; best = -1; for (let i = 0; i < pts.length; i++) { const d = Math.abs(dot3(n0, sub3(pts[i], pts[i0]))); if (d > best) { best = d; i3 = i; } }
  if (len3(n0) < eps || best < eps * len3(n0)) throw new BuildError("That hull is flat — it has no thickness");
  type F = { a: number; b: number; c: number; n: V3; d: number; alive: boolean };
  const faces: F[] = [];
  const centre: V3 = [0, 1, 2].map((k) => (pts[i0][k] + pts[i1][k] + pts[i2][k] + pts[i3][k]) / 4) as V3;
  const mk = (a: number, b: number, c: number) => {
    let n = cross3(sub3(pts[b], pts[a]), sub3(pts[c], pts[a]));
    const l = len3(n); n = n.map((v) => v / l) as V3;
    let f: F = { a, b, c, n, d: dot3(n, pts[a]), alive: true };
    if (dot3(n, centre) - f.d > 0) { n = n.map((v) => -v) as V3; f = { a, b: c, c: b, n, d: dot3(n, pts[a]), alive: true }; }
    faces.push(f);
  };
  mk(i0, i1, i2); mk(i0, i1, i3); mk(i0, i2, i3); mk(i1, i2, i3);
  const used = new Set([i0, i1, i2, i3]);
  for (let pi = 0; pi < pts.length; pi++) {
    if (used.has(pi)) continue;
    const p = pts[pi];
    const vis = faces.filter((f) => f.alive && dot3(f.n, p) - f.d > eps);
    if (!vis.length) continue;
    const edges = new Set<string>();
    for (const f of vis) for (const [x, y] of [[f.a, f.b], [f.b, f.c], [f.c, f.a]]) edges.add(x + ">" + y);
    const horizon: [number, number][] = [];
    for (const f of vis) for (const [x, y] of [[f.a, f.b], [f.b, f.c], [f.c, f.a]]) if (!edges.has(y + ">" + x)) horizon.push([x, y]);
    for (const f of vis) f.alive = false;
    for (const [x, y] of horizon) {
      let n = cross3(sub3(pts[y], pts[x]), sub3(p, pts[x]));
      const l = len3(n); if (l < 1e-300) continue;
      n = n.map((v) => v / l) as V3;
      faces.push({ a: x, b: y, c: pi, n, d: dot3(n, pts[x]), alive: true });
    }
  }
  // merge the triangles of each plane into one convex polygon
  const live = faces.filter((f) => f.alive);
  const groups: { n: V3; d: number; idx: Set<number> }[] = [];
  for (const f of live) {
    let g = groups.find((g) => 1 - dot3(g.n, f.n) < 1e-9 && Math.abs(g.d - f.d) < eps * 10);
    if (!g) { g = { n: f.n, d: f.d, idx: new Set() }; groups.push(g); }
    g.idx.add(f.a); g.idx.add(f.b); g.idx.add(f.c);
  }
  const polys: R.Face[] = [];
  for (const g of groups) {
    const ref: V3 = Math.abs(g.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = cross3(g.n, ref); const ul = len3(u); const U = u.map((v) => v / ul) as V3; const V = cross3(g.n, U);
    const ring = hull2([...g.idx].map((i) => ({ p: [dot3(pts[i], U), dot3(pts[i], V)] as V2, tag: i }))).map((x) => pts[x.tag]);
    if (ring.length < 3) continue;
    polys.push(R.makePolygon(ring));
  }
  try { return R.makeSolid(polys) as Shape; } catch { throw new BuildError("Couldn't close that hull into a solid"); }
}
function hull3(children: Csg3[]): Shape | null {
  const leaves = hullLeaves(children);
  if (!leaves.length) return null;
  const exact = prismHull(leaves);
  if (exact) return exact;
  // otherwise: the hull of points on every part (round parts finely sampled: flat facets, smooth enough to print)
  const pts: V3[] = [];
  for (const n of leaves) pts.push(...leafPoints(n));
  return pointHull(pts);
}

// ---------------------------------------------------------------- the tree
const isEmpty = (s: Shape | null) => !s || (s as any).isNull || !s.faces?.length;
/** one boolean with every tool at once (far faster and steadier than one at a time) — one at a time if that fails */
function multi(kind: "cut" | "fuse", base: Shape, tools: Shape[]): Shape {
  const O = oc();
  const args = new O.NCollection_List_TopoDS_Shape(); args.Append(base.wrapped);
  const tl = new O.NCollection_List_TopoDS_Shape(); for (const t of tools) tl.Append(t.wrapped);
  const op = kind === "cut" ? new O.BRepAlgoAPI_Cut() : new O.BRepAlgoAPI_Fuse();
  const pr = new O.Message_ProgressRange();
  try {
    op.SetArguments(args); op.SetTools(tl);
    op.Build(pr);
    if (op.IsDone() && !op.HasErrors()) return R.cast(op.Shape()) as Shape;
  } finally { op.delete(); pr.delete(); args.delete(); tl.delete(); }
  let s = base;
  for (const t of tools) s = (kind === "cut" ? s.cut(t) : s.fuse(t)) as Shape;
  return s;
}
function fuseAll(parts: Shape[]): Shape | null {
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : multi("fuse", parts[0], parts.slice(1));
}
function countLeaves(n: Csg3): number { return "children" in n ? n.children.reduce((s, c) => s + countLeaves(c), 0) : 1; }

function build(n: Csg3): Shape | null {
  switch (n.k) {
    case "cube": return boxLeaf(n);
    case "sphere": return sphereLeaf(n);
    case "cylinder": return cylLeaf(n);
    case "polyhedron": return polyLeaf(n);
    case "linear": return extrudeLeaf(n);
    case "rotate": return revolveLeaf(n);
    case "hull": return hull3(n.children);
    case "minkowski": return minkowski3(n.children);
    case "union": return fuseAll(n.children.map(build).filter((s): s is Shape => !!s && !isEmpty(s)));
    case "difference": {
      const [first, ...rest] = n.children;
      const base = first ? build(first) : null;
      if (!base || isEmpty(base)) return null;
      const tools = rest.map(build).filter((s): s is Shape => !!s && !isEmpty(s));
      if (!tools.length) return base;
      const out = multi("cut", base, tools);
      return isEmpty(out) ? null : out;
    }
    case "intersection": {
      const parts = n.children.map(build);
      if (!parts.length || parts.some((p) => !p || isEmpty(p))) return null;
      let out = parts[0]!;
      for (const p of parts.slice(1)) out = out.intersect(p!) as Shape;
      return isEmpty(out) ? null : out;
    }
  }
}

/** the solid an OpenSCAD file's CSG makes (throws an Error that says what went wrong) */
export function scadSolid(csg: Csg3): Shape {
  const n = countLeaves(csg);
  if (n > SCAD_MAX_LEAVES) throw new Error(`This file makes ${n} separate shapes — more than DadCAD can join in a reasonable time (${SCAD_MAX_LEAVES})`);
  let s: Shape | null;
  try { s = build(csg); }
  catch (e: any) { throw new Error(e instanceof BuildError ? e.message : `Couldn't build the solid: ${e?.message ?? e}`); }
  if (!s || isEmpty(s)) throw new Error("The file runs, but makes nothing solid");
  return s;
}
