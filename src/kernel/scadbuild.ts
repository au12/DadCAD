// OpenSCAD import, part 2: the CSG tree the interpreter (core/scad.ts) worked out → real solids.
// Leaves are built in their own frame with any per-axis scale folded into their sizes (a scaled cylinder is an
// elliptic one, a scaled sphere an ellipsoid), then moved into place by what's left — a rotation, maybe a mirror,
// and a shift — so circles stay true circles and holes stay real cylinders (no facets).
import * as R from "replicad";
import type { Csg2, Csg3, M34, V2, V3 } from "../core/scadcsg";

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
  return { k: s.k, children: s.children.map((x) => affine2(x, m)) };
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
  const d = drawing(shape); if (!d) throw new BuildError("A linear_extrude has nothing (or no area) to extrude");
  const h = n.h * Math.abs(sz);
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
  const d = drawing(shape); if (!d) throw new BuildError("A rotate_extrude has nothing to spin");
  const ang = Math.max(-360, Math.min(360, n.angle));
  if (!(Math.abs(ang) > 1e-6)) throw new BuildError("A rotate_extrude has an angle of zero");
  let s = d.sketchOnPlane("XZ").revolve([0, 0, 1], { angle: Math.abs(ang) }) as Shape;
  if (ang < 0) s = s.rotate(ang, [0, 0, 0], [0, 0, 1]) as Shape;
  // a mirror in x/y (negative scale) on a part of a turn: mirror the result across the XZ plane
  if (sx * sy < 0 && Math.abs(ang) < 360) s = s.mirror("XZ") as Shape;
  return place(s, rs.q, tr(n.m));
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
