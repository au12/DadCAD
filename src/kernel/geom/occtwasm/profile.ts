// 2D profiles for the occt-wasm backend. replicad (the OpenCascade backend) draws in 2D curves with its own booleans
// and offsets; occt-wasm has no 2D layer, so a profile here is its region as flat faces on z = 0 of the sketch's own
// coordinates, combined with OpenCascade's booleans on faces (and same-surface faces merged afterwards), and placed
// on a plane only when it's extruded, revolved or asked for its wire or faces.
//
// The standard shapes are drawn the way replicad draws them (a circle as two half arcs from (-r, 0), a rectangle from
// its bottom-left corner…) so the solids made from them have the same edges and faces, in the same order.
import type { Face, Frame, Pen, Profile, Shape, V2, V3, Wire } from "../api";
import { R, build, cross, f64Of, f64v, frameMatrix, i32v, idsOf, unit, v3Of, withF64, withU32 } from "./core";
import { Ow, boolean } from "./shape";

const RAD = Math.PI / 180;

/** a frame's axes as replicad's Plane makes them (y = normal × x) */
function axes(pl: Frame): { o: V3; X: V3; Y: V3; Z: V3 } {
  const Z = unit(pl.normal), x0 = unit(pl.xDir), d = x0[0] * Z[0] + x0[1] * Z[1] + x0[2] * Z[2];
  const X = unit([x0[0] - Z[0] * d, x0[1] - Z[1] * d, x0[2] - Z[2] * d]);
  return { o: pl.origin, X, Y: unit(cross(Z, X)), Z };
}
/** a shape drawn on z = 0 of the sketch, put on the plane (a new id sharing the shape, placed by its location) */
function place(id: number, pl: Frame): number {
  const { o, X, Y, Z } = axes(pl);
  return withF64(frameMatrix(o, X, Y, Z), (m) => R.located(id, m));
}
const line = (a: V2, b: V2) => R.makeLineEdge(a[0], a[1], 0, b[0], b[1], 0);
const arc3 = (a: V2, m: V2, b: V2) => R.makeArcEdge(a[0], a[1], 0, m[0], m[1], 0, b[0], b[1], 0);
/** an arc of the ellipse round `c` with radii rx along x and ry along y, CCW from angle a0 to a1 (as measured on a
 * circle: 0 is +x) */
function ellArc(c: V2, rx: number, ry: number, a0: number, a1: number): number {
  // occt-wasm's ellipse runs its parameter from the major axis: shift the angles when the major axis is y
  if (rx >= ry) return R.makeEllipseArcOriented(c[0], c[1], 0, 0, 0, 1, 1, 0, 0, rx, ry, a0, a1);
  return R.makeEllipseArcOriented(c[0], c[1], 0, 0, 0, 1, 0, 1, 0, ry, rx, a0 - Math.PI / 2, a1 - Math.PI / 2);
}
/** a closed outline (edge ids in order) as a profile: its face, and the wire as drawn */
function region(edges: number[]): Prof {
  return new Prof(new Ow(build(() => R.makeFace(withU32(edges, (v) => R.makeWire(v)))), "face"));
}

/**
 * Flat regions fused: the boolean splits them into pieces along each other's outlines; the pieces are sewn into
 * shells (they share their edges already) and the ones on the plane merged into one face per region — merging, with
 * them, curves that run on into one (where replicad's 2D fuse keeps each curve as drawn). OpenCascade only merges
 * faces that are in one shell, so a boolean's own simplify leaves loose pieces apart.
 */
function fuseFlat(args: number[], tools: number[]): number {
  const r = boolean(0, args, tools, 0, 0);
  const u = R.unifySameDomain(withU32([r], (v) => R.sew(v, 1e-6)));
  const fs = idsOf(R.getSubShapes(u, "face"));
  return fs.length === 1 ? fs[0] : withU32(fs, (v) => R.makeCompound(v));
}
/** a profile from a boolean of two (a cut or intersection leaves the curves as drawn); one face comes back as that face */
function combined(op: 0 | 1 | 2, a: Prof, b: Prof): Prof {
  return new Prof(new Ow(build(() => {
    if (op === 0) return fuseFlat([a.s.id], [b.s.id]);
    const r = boolean(op, [a.s.id], [b.s.id], 0, 0);
    const fs = idsOf(R.getSubShapes(r, "face"));
    return fs.length === 1 ? fs[0] : r;
  })));
}

export class Prof implements Profile {
  constructor(public s: Ow) {}
  fuse(o: Profile) { return combined(0, this, o as Prof); }
  cut(o: Profile) { return combined(1, this, o as Prof); }
  intersect(o: Profile) { return combined(2, this, o as Prof); }
  translate(x: number, y: number) { return new Prof(new Ow(R.translate(this.s.id, x, y, 0))); }
  rotate(deg: number, c: V2 = [0, 0]) { return new Prof(new Ow(R.rotate(this.s.id, c[0], c[1], 0, 0, 0, 1, deg * RAD))); }
  /**
   * Each loop of each region offset outward by `d` on its own (2D offsets of single loops), the grown holes then cut
   * from the grown outline. That's what replicad's offset does (a hole grows with the outline, rather than shrinking
   * as a true offset of the region would), and so what the engine expects. occt-wasm's 2D offset has no bevel join
   * (OpenCascade's 2D offset only rounds or mitres): a bevel is the mitred offset with each corner's tip cut off
   * straight from the end of one offset side to the start of the next.
   */
  offset(d: number, join: "round" | "miter" | "bevel"): Profile {
    const jt = join === "round" ? 0 : 1, bevel = join === "bevel";
    return new Prof(new Ow(build(() => {
      const parts: number[] = [];
      for (const f of idsOf(R.getSubShapes(this.s.id, "face"))) {
        const outer = R.outerWire(f);
        const holes = idsOf(R.getSubShapes(f, "wire")).filter((w) => !R.isSame(w, outer));
        const grown = loopRegion(outer, d, jt, bevel);
        if (!grown) continue;
        const cut = holes.map((h) => loopRegion(h, d, jt, bevel)).filter((x): x is number => !!x);
        parts.push(cut.length ? boolean(1, [grown], cut, 0, 0) : grown);
      }
      if (!parts.length) throw new Error("Nothing is left of the profile after that offset");
      return parts.length === 1 ? parts[0] : fuseFlat([parts[0]], parts.slice(1));
    })));
  }
  bounds(): [V2, V2] { const b = R.getBoundingBox(this.s.id, false); return [[b.xmin, b.ymin], [b.xmax, b.ymax]]; }
  extrude(pl: Frame, h: number, opts: { twist?: number; direction?: V3; taper?: number } = {}): Shape {
    const { o, Z } = axes(pl);
    const d = opts.direction ? unit(opts.direction) : Z, v: V3 = [d[0] * h, d[1] * h, d[2] * h];
    if (!opts.twist && opts.taper == null) return new Ow(build(() => R.extrude(place(this.s.id, pl), v[0], v[1], v[2])));
    // a twist or a taper: each region's loops swept along the straight path (as replicad does), holes cut out
    return new Ow(build(() => {
      const len = Math.abs(h), tw = opts.twist ?? 0;
      const spine = withU32([R.makeLineEdge(o[0], o[1], o[2], o[0] + v[0], o[1] + v[1], o[2] + v[2])], (e) => R.makeWire(e));
      // a twist turns the profile with a helix of radius 1 round the path as its guide
      const aux = tw ? R.makeHelixWireHanded(o[0], o[1], o[2], v[0], v[1], v[2], (360 / Math.abs(tw)) * len, len, 1, tw < 0) : 0;
      const law = opts.taper != null ? 1 : 0;
      const sweep = (w: number) => R.sweepFull(w, spine, tw ? 3 : 0, 0, 0, 1, aux, false, 0, 1, false, false, 0, 0, 0, 0, 0, 0, law, len, opts.taper ?? 1);
      const solids = idsOf(R.getSubShapes(place(this.s.id, pl), "face")).map((f) => {
        const outer = R.outerWire(f);
        const body = sweep(outer);
        const holes = idsOf(R.getSubShapes(f, "wire")).filter((w) => !R.isSame(w, outer)).map(sweep);
        return holes.length ? boolean(1, [body], holes, 0, 0) : body;
      });
      return solids.length === 1 ? solids[0] : withU32(solids, (x) => R.makeCompound(x));
    }));
  }
  revolve(pl: Frame, axis: V3, opts: { origin?: V3; angle?: number } = {}): Shape {
    const c = opts.origin ?? pl.origin, a = ((opts.angle ?? 360) * Math.PI) / 180;
    return new Ow(build(() => R.revolve(place(this.s.id, pl), c[0], c[1], c[2], axis[0], axis[1], axis[2], a)));
  }
  wire(pl: Frame): Wire {
    return new Ow(build(() => { const f = idsOf(R.getSubShapes(this.s.id, "face"))[0]; return place(R.outerWire(f), pl); }), "wire");
  }
  faces(pl: Frame): Face[] {
    if (this.s.kind === "face") return [new Ow(place(this.s.id, pl), "face")];
    const p = place(this.s.id, pl), fs = idsOf(R.getSubShapes(p, "face"));
    R.release(p);
    return fs.map((i) => new Ow(i, "face"));
  }
}

/**
 * The region inside one closed loop, grown by d (shrunk if negative): a face, a compound of faces, or 0 if nothing is
 * left. `bevel`: mitred, then each corner's tip cut back to a straight line between the offset sides.
 */
function loopRegion(wire: number, d: number, jt: number, bevel = false): number {
  const r = loopOffset(wire, d, jt);
  if (!r || !bevel) return r;
  const tips = cornerTips(wire, d);
  if (!tips.length) return r;
  // growing, the tips stick out past the bevel: cut them off; shrinking, they're bitten out of the region: fill them
  return d > 0 ? boolean(1, [r], tips, 0, 0) : fuseFlat([r], tips);
}
type Pt = [number, number];
/** a loop's edges in order round it, each as (start, end, unit tangents there), going the way the loop goes */
function loopEdges(wire: number) {
  const es = idsOf(R.iterShapes(wire)).map((e) => {
    const r = f64Of(R.curveParameters(e)), rev = R.shapeOrientation(e) === "reversed";
    const [a, b] = rev ? [r[1], r[0]] : [r[0], r[1]], k = rev ? -1 : 1;
    const p = (t: number): Pt => { const q = v3Of(R.curvePointAtParam(e, t)); return [q[0], q[1]]; };
    const tg = (t: number): Pt => { const q = v3Of(R.curveTangent(e, t)); return [q[0] * k, q[1] * k]; };
    return { s: p(a), e: p(b), m: p((a + b) / 2), ts: tg(a), te: tg(b) };
  });
  // put them in order end to start (a loop made by a boolean needn't list them that way)
  const out = es.length ? [es.shift()!] : [];
  while (es.length) {
    const end = out[out.length - 1].e;
    let i = 0, best = Infinity;
    es.forEach((x, j) => { const g = Math.hypot(x.s[0] - end[0], x.s[1] - end[1]); if (g < best) { best = g; i = j; } });
    out.push(es.splice(i, 1)[0]);
  }
  return out;
}
/**
 * The tip of each corner a mitred offset by d makes beyond a bevel: the triangle between the ends of the two offset
 * sides and the point where they meet. (Corners where the offset sides overlap instead have no tip.)
 */
function cornerTips(wire: number, d: number): number[] {
  const es = loopEdges(wire);
  // which way round: the outside is on the right going round an anticlockwise loop
  let area = 0;
  const pts = es.flatMap((x) => [x.s, x.m]);
  pts.forEach((p, i) => { const q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; });
  const ccw = area > 0 ? 1 : -1;
  const out: number[] = [];
  es.forEach((a, i) => {
    const b = es[(i + 1) % es.length], v = a.e;
    const turn = a.te[0] * b.ts[1] - a.te[1] * b.ts[0];
    if (turn * ccw * Math.sign(d) <= 1e-9) return;
    // outward normals of the two sides at the corner
    const n1: Pt = [a.te[1] * ccw, -a.te[0] * ccw], n2: Pt = [b.ts[1] * ccw, -b.ts[0] * ccw];
    const c = 1 + n1[0] * n2[0] + n1[1] * n2[1];
    if (c < 1e-9) return;
    const p1: Pt = [v[0] + n1[0] * d, v[1] + n1[1] * d], p2: Pt = [v[0] + n2[0] * d, v[1] + n2[1] * d];
    const t: Pt = [v[0] + ((n1[0] + n2[0]) * d) / c, v[1] + ((n1[1] + n2[1]) * d) / c];
    if (Math.hypot(t[0] - p1[0], t[1] - p1[1]) < 1e-9) return;
    out.push(R.makeFace(withU32([line(p1, t), line(t, p2), line(p2, p1)], (x) => R.makeWire(x))));
  });
  return out;
}
/** a single loop's offset region (several loops may come back: a hole left where an outline closed up on itself) */
function loopOffset(wire: number, d: number, jt: number): number {
  let res: number;
  try { res = R.offsetWire2D(wire, d, jt); } catch { return 0; }
  const ws = R.getShapeType(res) === "wire" ? [res] : idsOf(R.getSubShapes(res, "wire"));
  if (!ws.length) return 0;
  const fs = ws.map((w) => R.makeFace(w));
  if (fs.length === 1) return fs[0];
  // several loops: the biggest is the outline; one inside its box is a hole left where the outline closed up
  const area = fs.map((f) => R.getSurfaceArea(f)), i0 = area.indexOf(Math.max(...area));
  const b0 = R.getBoundingBox(fs[i0], false);
  const inside = (f: number) => { const b = R.getBoundingBox(f, false); return b.xmin >= b0.xmin && b.xmax <= b0.xmax && b.ymin >= b0.ymin && b.ymax <= b0.ymax; };
  const holes = fs.filter((f, i) => i !== i0 && inside(f)), others = fs.filter((f, i) => i !== i0 && !inside(f));
  let r = holes.length ? boolean(1, [fs[i0]], holes, 0, 0) : fs[i0];
  if (others.length) r = fuseFlat([r], others);
  return r;
}

// ---------------------------------------------------------------- drawing
export class WPen implements Pen {
  private edges: number[] = [];
  private at: V2;
  constructor(private start: V2) { this.at = start; }
  private add(e: number, to: V2) { this.edges.push(e); this.at = to; return this; }
  lineTo(p: V2) { return this.add(line(this.at, p), p); }
  hLine(dx: number) { return this.lineTo([this.at[0] + dx, this.at[1]]); }
  hLineTo(x: number) { return this.lineTo([x, this.at[1]]); }
  arcTo(end: V2, mid: V2) { return this.add(arc3(this.at, mid, end), end); }
  bezierTo(end: V2, c1: V2, c2: V2) {
    const a = this.at;
    return this.add(withF64([a[0], a[1], 0, c1[0], c1[1], 0, c2[0], c2[1], 0, end[0], end[1], 0], (v) => R.makeBezierEdge(v)), end);
  }
  close(): Profile {
    if (Math.hypot(this.at[0] - this.start[0], this.at[1] - this.start[1]) > 1e-6) this.lineTo(this.start);
    const edges = this.edges;
    this.edges = [];
    try { return region(edges); } finally { for (const e of edges) R.release(e); }
  }
}

/** circle: two half arcs from (-r, 0), clockwise, the upper one first (as replicad's drawCircle) */
export const circle2 = (r: number) => new WPen([-r, 0]).arcTo([r, 0], [0, r]).arcTo([-r, 0], [0, -r]).close();

/** a rectangle centred on the origin, corners rounded by r (replicad's roundedRectangleBlueprint) */
export function roundedRect(w: number, h: number, r = 0): Profile {
  let rx = Math.min(r, w / 2), ry = Math.min(r, h / 2);
  if (!(rx && ry)) rx = ry = 0;
  const edges: number[] = [];
  let at: V2 = [Math.min(0, -(w / 2 - rx)), -h / 2];
  const to = (p: V2) => { edges.push(line(at, p)); at = p; };
  // a corner from `at` turning by (dx, dy), its centre on the inside
  const corner = (dx: number, dy: number, a0: number) => {
    if (!rx) return;
    const end: V2 = [at[0] + dx, at[1] + dy];
    // centre: along the incoming direction's end, back by the radius on the other axis
    const c: V2 = a0 === -90 ? [at[0], at[1] + ry] : a0 === 0 ? [at[0] - rx, at[1]] : a0 === 90 ? [at[0], at[1] - ry] : [at[0] + rx, at[1]];
    if (rx === ry) { const m = (a0 + 45) * RAD; edges.push(arc3(at, [c[0] + rx * Math.cos(m), c[1] + ry * Math.sin(m)], end)); }
    else edges.push(ellArc(c, rx, ry, a0 * RAD, (a0 + 90) * RAD));
    at = end;
  };
  if (rx < w / 2) to([at[0] + w - 2 * rx, at[1]]);
  corner(rx, ry, -90);
  if (ry < h / 2) to([at[0], at[1] + h - 2 * ry]);
  corner(-rx, ry, 0);
  if (rx < w / 2) to([at[0] - (w - 2 * rx), at[1]]);
  corner(-rx, -ry, 90);
  if (ry < h / 2) to([at[0], at[1] - (h - 2 * ry)]);
  corner(rx, -ry, 180);
  const start: V2 = [Math.min(0, -(w / 2 - rx)), -h / 2];
  if (Math.hypot(at[0] - start[0], at[1] - start[1]) > 1e-6) to(start);
  try { return region(edges); } finally { for (const e of edges) R.release(e); }
}

/** a regular polygon, r to its corners, a corner on +Y, drawn from the last corner (replicad's polysidesBlueprint) */
export function regularPolygon(r: number, n: number): Profile {
  const pts: V2[] = Array.from({ length: n }, (_, i) => { const t = -((Math.PI * 2) / n) * i; return [r * Math.sin(t), r * Math.cos(t)]; });
  const pen = new WPen(pts[n - 1]);
  for (const p of pts) pen.lineTo(p);
  return pen.close();
}

/** an ellipse: two half ellipses from (-rx, 0), clockwise, the upper one first (as replicad's drawEllipse) */
export function ellipse2(rx: number, ry: number): Profile {
  if (rx === ry) return circle2(rx);
  // (the arcs run anticlockwise: each is turned round to go the way it's drawn)
  const arcs = [ellArc([0, 0], rx, ry, 0, Math.PI), ellArc([0, 0], rx, ry, Math.PI, 2 * Math.PI)];
  const edges = arcs.map((a) => R.reverseShape(a));
  try { return region(edges); } finally { for (const e of [...arcs, ...edges]) R.release(e); }
}

/**
 * A curve through the points, closed by a line if it doesn't end where it started. replicad's (OpenCascade's
 * approximation, degree 1 to 3) settles on degree 1: one B-spline edge, its corners near the points. Here it's the
 * degree-1 B-spline through the points themselves (points on their neighbours' line, within `tolerance`, left out):
 * as light a curve, and surfaces swept from it as light. (occt-wasm's approximatePoints always goes to degree 3,
 * with more poles: a thread swept from it meshes and cuts twice as slowly.)
 */
export function interpolated(pts: V2[], tolerance: number): Profile {
  const keep = simplify(pts, tolerance), flat: number[] = [], knots: number[] = [0];
  for (let i = 0; i < keep.length; i++) {
    flat.push(keep[i][0], keep[i][1], 0);
    if (i) knots.push(knots[i - 1] + Math.hypot(keep[i][0] - keep[i - 1][0], keep[i][1] - keep[i - 1][1]));
  }
  const mults = knots.map((_, i) => (i === 0 || i === knots.length - 1 ? 2 : 1));
  const v = [f64v(flat), f64v([]), f64v(knots), i32v(mults)];
  let e: number;
  try { e = R.makeBSplineEdge(v[0], v[1], v[2], v[3], 1, false); } finally { for (const x of v) x.delete(); }
  const edges = [e];
  const a = pts[0], b = pts[pts.length - 1];
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-6) edges.push(line(b, a));
  try { return region(edges); } finally { for (const x of edges) R.release(x); }
}
/** the points without those within `tol` of the line their kept neighbours make (Douglas–Peucker) */
function simplify(p: V2[], tol: number): V2[] {
  const keep = new Uint8Array(p.length);
  keep[0] = keep[p.length - 1] = 1;
  const stack: [number, number][] = [[0, p.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    const [ax, ay] = p[i], dx = p[j][0] - ax, dy = p[j][1] - ay, l = Math.hypot(dx, dy);
    let k = -1, far = tol;
    for (let m = i + 1; m < j; m++) {
      const d = l > 1e-15 ? Math.abs((p[m][0] - ax) * dy - (p[m][1] - ay) * dx) / l : Math.hypot(p[m][0] - ax, p[m][1] - ay);
      if (d > far) { far = d; k = m; }
    }
    if (k >= 0) { keep[k] = 1; stack.push([i, k], [k, j]); }
  }
  return p.filter((_, i) => keep[i]);
}
