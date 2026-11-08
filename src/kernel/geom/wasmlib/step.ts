// Reading STEP (ISO 10303-21, AP203/AP214 B-reps) into the face lists WASMLib's brepFromFaces builds solids from.
// SMLib has no STEP reader. This reads the B-rep entities OpenCascade writes and most CAD exports use: planes,
// cylinders, cones, spheres, tori, B-spline, extruded and revolved surfaces; lines, circles, ellipses and B-spline
// curves; faces, loops and edges. Every surface becomes a NURBS surface reaching a little past its face, every edge
// the NURBS curve between its two vertices; WASMLib makes each face and stitches them (and finds the planes and
// cylinders again). Anything else is refused with the entity's name — never guessed at.
import type { V3 } from "../api";

// ---------------------------------------------------------------- the file's entities
type Arg = number | string | boolean | null | Ref | Arg[] | Typed;
class Ref { constructor(readonly id: number) {} }
class Typed { constructor(readonly type: string, readonly args: Arg[]) {} }
/** an entity: its type and arguments, or the parts of a complex entity (each a type with its arguments) */
interface Ent { type: string; args: Arg[]; parts?: Typed[] }

export class StepUnsupported extends Error {}
const refuse = (what: string): never => { throw new StepUnsupported(`STEP: ${what} isn't supported`); };

/** the entities of a STEP file's DATA section, by number */
export function parseStep(text: string): Map<number, Ent> {
  const out = new Map<number, Ent>();
  const data = text.indexOf("DATA;");
  if (data < 0) throw new Error("STEP: no DATA section");
  let i = data + 5;
  const n = text.length;
  const ws = () => { for (;;) { while (i < n && /\s/.test(text[i])) i++; if (text.startsWith("/*", i)) { const e = text.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; } else return; } };
  const word = () => { const s = i; while (i < n && /[A-Za-z0-9_]/.test(text[i])) i++; return text.slice(s, i).toUpperCase(); };
  const value = (): Arg => {
    ws();
    const c = text[i];
    if (c === "(") { i++; return list(); }
    if (c === "'") {
      let s = ""; i++;
      for (;;) { const j = text.indexOf("'", i); if (j < 0) { i = n; break; } s += text.slice(i, j); i = j + 1; if (text[i] === "'") { s += "'"; i++; } else break; }
      return s;
    }
    if (c === "#") { i++; const s = i; while (/[0-9]/.test(text[i])) i++; return new Ref(+text.slice(s, i)); }
    if (c === "$" || c === "*") { i++; return null; }
    if (c === ".") { const j = text.indexOf(".", i + 1); const e = text.slice(i + 1, j).toUpperCase(); i = j + 1; return e === "T" ? true : e === "F" ? false : e; }
    if (c === '"') { const j = text.indexOf('"', i + 1); i = j + 1; return null; }   // (binary)
    if (/[A-Za-z]/.test(c)) { const t = word(); ws(); if (text[i] === "(") { i++; return new Typed(t, list()); } return t; }
    const s = i;
    while (i < n && /[-+0-9.eE]/.test(text[i])) i++;
    return +text.slice(s, i);
  };
  const list = (): Arg[] => {
    const a: Arg[] = [];
    ws();
    if (text[i] === ")") { i++; return a; }
    for (;;) { a.push(value()); ws(); if (text[i] === ",") { i++; continue; } if (text[i] === ")") { i++; return a; } throw new Error(`STEP: unreadable near character ${i}`); }
  };
  for (;;) {
    ws();
    if (i >= n || text.startsWith("ENDSEC", i)) break;
    if (text[i] !== "#") { const j = text.indexOf(";", i); if (j < 0) break; i = j + 1; continue; }
    i++;
    const s = i; while (/[0-9]/.test(text[i])) i++;
    const id = +text.slice(s, i);
    ws(); if (text[i] !== "=") throw new Error(`STEP: #${id} has no '='`); i++;
    ws();
    if (text[i] === "(") {   // complex entity: (A(..) B(..) ...)
      i++;
      const parts: Typed[] = [];
      for (;;) { ws(); if (text[i] === ")") { i++; break; } const t = word(); ws(); i++; parts.push(new Typed(t, list())); }
      out.set(id, { type: parts.map((p) => p.type).join("+"), args: [], parts });
    } else {
      const t = word(); ws(); i++;
      out.set(id, { type: t, args: list() });
    }
    ws(); if (text[i] === ";") i++;
  }
  return out;
}

// ---------------------------------------------------------------- vectors
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V3): V3 => { const l = len(a); return l > 0 ? mul(a, 1 / l) : [0, 0, 1]; };
const anyPerp = (z: V3): V3 => unit(cross(z, Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));

/** a place: origin and three axes (x, y in the plane; z its normal) */
interface Frame { o: V3; x: V3; y: V3; z: V3 }

// ---------------------------------------------------------------- NURBS (what brepFromFaces takes)
export interface Curve { p: number; U: number[]; P: number[]; W: number[] | null; from?: V3; to?: V3; along?: boolean }
export interface Surface { p: number; q: number; U: number[]; V: number[]; nu: number; nv: number; P: number[]; W: number[] | null }
export interface FaceSpec { surface: Surface; reversed: boolean; loops: { curves: Curve[]; senses: number[] }[] }

/** a circular (or elliptical) arc from angle a0 to a1 (a1 > a0) as a rational quadratic, in frame f, radii rx, ry */
function arc(f: Frame, rx: number, ry: number, a0: number, a1: number): Curve {
  const segs = Math.max(1, Math.ceil((a1 - a0) / (Math.PI / 2) - 1e-9));
  const d = (a1 - a0) / segs, w = Math.cos(d / 2);
  const at = (a: number, k = 1): V3 => add(f.o, add(mul(f.x, rx * Math.cos(a) * k), mul(f.y, ry * Math.sin(a) * k)));
  const P: number[] = [], W: number[] = [], U = [0, 0, 0];
  for (let s = 0; s < segs; s++) {
    const a = a0 + s * d;
    if (s === 0) { P.push(...at(a)); W.push(1); }
    P.push(...at(a + d / 2, 1 / w)); W.push(w);
    P.push(...at(a + d)); W.push(1);
    if (s < segs - 1) U.push((s + 1) / segs, (s + 1) / segs);
  }
  U.push(1, 1, 1);
  return { p: 2, U, P, W };
}
/** the unit circle's rational control net (9 points, weights) and knots, for surfaces turned about an axis */
const CIRCLE = (() => {
  const c = arc({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, 1, 1, 0, 2 * Math.PI);
  return { U: c.U, xy: Array.from({ length: c.W!.length }, (_, i) => [c.P[3 * i], c.P[3 * i + 1]]), W: c.W! };
})();

// ---------------------------------------------------------------- reading geometry
class Reader {
  scale = 1;   // file length unit → mm
  constructor(readonly ents: Map<number, Ent>) {}

  ent(a: Arg): Ent {
    if (!(a instanceof Ref)) throw new Error("STEP: expected a reference");
    const e = this.ents.get(a.id);
    if (!e) throw new Error(`STEP: #${a.id} is missing`);
    return e;
  }
  /** the arguments of a part of a complex entity, or of the entity itself */
  part(e: Ent, type: string): Arg[] | null {
    if (e.type === type) return e.args;
    return e.parts?.find((p) => p.type === type)?.args ?? null;
  }
  point(a: Arg): V3 {
    const e = this.ent(a);
    if (e.type !== "CARTESIAN_POINT") refuse(`a point given as ${e.type}`);
    const c = e.args[1] as number[];
    return [c[0] * this.scale, c[1] * this.scale, (c[2] ?? 0) * this.scale];
  }
  dir(a: Arg): V3 {
    const e = this.ent(a);
    if (e.type !== "DIRECTION") refuse(`a direction given as ${e.type}`);
    const c = e.args[1] as number[];
    return unit([c[0], c[1], c[2] ?? 0]);
  }
  frame(a: Arg): Frame {
    const e = this.ent(a);
    if (e.type !== "AXIS2_PLACEMENT_3D") refuse(`a placement given as ${e.type}`);
    const o = this.point(e.args[1]);
    const z = e.args[2] ? this.dir(e.args[2]) : [0, 0, 1] as V3;
    let x = e.args[3] ? this.dir(e.args[3]) : anyPerp(z);
    x = unit(sub(x, mul(z, dot(x, z))));
    return { o, x, y: cross(z, x), z };
  }
  vertex(a: Arg): V3 {
    const e = this.ent(a);
    if (e.type !== "VERTEX_POINT") refuse(`a vertex given as ${e.type}`);
    return this.point(e.args[1]);
  }

  /** the curve under an edge: SURFACE_CURVE / SEAM_CURVE carry it as their first item */
  baseCurve(a: Arg): Ent {
    let e = this.ent(a);
    while (e.type === "SURFACE_CURVE" || e.type === "SEAM_CURVE" || e.type === "INTERSECTION_CURVE") e = this.ent(e.args[1]);
    return e;
  }
  /** a B-spline curve's NURBS: control points, weights (rational), every knot */
  bsplineCurve(e: Ent): Curve {
    const main = this.part(e, "B_SPLINE_CURVE");
    const wk = this.part(e, "B_SPLINE_CURVE_WITH_KNOTS");
    let p: number, cps: Arg[], mults: number[], knots: number[];
    if (e.type === "B_SPLINE_CURVE_WITH_KNOTS") { p = e.args[1] as number; cps = e.args[2] as Arg[]; mults = e.args[6] as number[]; knots = e.args[7] as number[]; }
    else if (main && wk) { p = main[0] as number; cps = main[1] as Arg[]; mults = wk[0] as number[]; knots = wk[1] as number[]; }
    else return refuse(`the curve ${e.type}`);
    const P: number[] = [];
    for (const c of cps) P.push(...this.point(c));
    const U: number[] = [];
    knots.forEach((k, i) => { for (let m = 0; m < mults[i]; m++) U.push(k); });
    const rat = this.part(e, "RATIONAL_B_SPLINE_CURVE");
    const W = rat ? (rat[0] as number[]).slice() : null;
    if (isClamped(U, p)) return { p, U, P, W };
    const c = clamp(p, U, homogeneous(P, W));
    return { p, U: c.U, ...cartesian(c.pts, !!W) };
  }

  /** the NURBS of an edge's curve between its two vertices, running from `a` to `b` (which way round the curve
   *  goes: `along` its own direction or not) */
  edgeCurve(curve: Arg, a: V3, b: V3, along: boolean, closed: boolean): Curve {
    const e = this.baseCurve(curve);
    switch (e.type) {
      case "LINE": return { p: 1, U: [0, 0, 1, 1], P: [...a, ...b], W: null };
      case "CIRCLE": case "ELLIPSE": {
        const f = this.frame(e.args[1]);
        const rx = (e.args[2] as number) * this.scale, ry = e.type === "CIRCLE" ? rx : (e.args[3] as number) * this.scale;
        const ang = (q: V3) => { const d = sub(q, f.o); return Math.atan2(dot(d, f.y) / ry, dot(d, f.x) / rx); };
        // the arc from a to b along the circle's own direction, or against it
        let a0 = ang(along ? a : b), a1 = ang(along ? b : a);
        if (closed) a1 = a0 + 2 * Math.PI;
        else { while (a1 <= a0 + 1e-12) a1 += 2 * Math.PI; }
        const c = arc(f, rx, ry, a0, a1);
        return along ? c : reverse(c);
      }
      case "B_SPLINE_CURVE_WITH_KNOTS": default: {
        if (e.type !== "B_SPLINE_CURVE_WITH_KNOTS" && !e.parts?.some((x) => x.type === "B_SPLINE_CURVE")) return refuse(`the curve ${e.type}`);
        return { ...this.bsplineCurve(e), from: a, to: b, along };
      }
    }
  }

  /** a face's surface as a NURBS surface covering `pts` (points on the face's edges), with some room round them */
  surface(a: Arg, pts: V3[]): Surface {
    const e = this.ent(a);
    const room = (lo: number, hi: number) => { const m = 0.1 * (hi - lo) + 1; return [lo - m, hi + m]; };
    switch (e.type) {
      case "PLANE": {
        const f = this.frame(e.args[1]);
        let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
        for (const q of pts) { const d = sub(q, f.o); const u = dot(d, f.x), v = dot(d, f.y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
        [u0, u1] = room(u0, u1); [v0, v1] = room(v0, v1);
        const at = (u: number, v: number) => add(f.o, add(mul(f.x, u), mul(f.y, v)));
        return { p: 1, q: 1, U: [0, 0, 1, 1], V: [0, 0, 1, 1], nu: 2, nv: 2, P: [...at(u0, v0), ...at(u0, v1), ...at(u1, v0), ...at(u1, v1)], W: null };
      }
      case "CYLINDRICAL_SURFACE": case "CONICAL_SURFACE": {
        const f = this.frame(e.args[1]);
        const r = (e.args[2] as number) * this.scale, tan = e.type === "CONICAL_SURFACE" ? Math.tan(e.args[3] as number) : 0;
        let [v0, v1] = [Infinity, -Infinity];
        for (const q of pts) { const v = dot(sub(q, f.o), f.z); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
        [v0, v1] = room(v0, v1);
        if (tan) {   // not past the apex
          const apex = -r / tan;
          if (tan > 0 && v0 < apex) v0 = Math.min(apex, v1 - 1e-6);
          if (tan < 0 && v1 > apex) v1 = Math.max(apex, v0 + 1e-6);
        }
        return turned(f, [[r + v0 * tan, v0], [r + v1 * tan, v1]], [1, 1], 1, [0, 0, 1, 1]);
      }
      case "SPHERICAL_SURFACE": {
        const f = this.frame(e.args[1]);
        const r = (e.args[2] as number) * this.scale;
        const h = arc({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, r, r, -Math.PI / 2, Math.PI / 2);
        const prof: [number, number][] = [];
        for (let i = 0; i < h.W!.length; i++) prof.push([h.P[3 * i], h.P[3 * i + 1]]);
        return turned(f, prof, h.W!, 2, h.U);
      }
      case "TOROIDAL_SURFACE": {
        const f = this.frame(e.args[1]);
        const R = (e.args[2] as number) * this.scale, r = (e.args[3] as number) * this.scale;
        const c = arc({ o: [R, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, r, r, 0, 2 * Math.PI);
        const prof: [number, number][] = [];
        for (let i = 0; i < c.W!.length; i++) prof.push([c.P[3 * i], c.P[3 * i + 1]]);
        return turned(f, prof, c.W!, 2, c.U);
      }
      case "SURFACE_OF_REVOLUTION": {
        const c = this.fullCurve(e.args[1]);
        const ax = this.ent(e.args[2]);
        if (ax.type !== "AXIS1_PLACEMENT") refuse(`a revolution axis given as ${ax.type}`);
        const o = this.point(ax.args[1]), z = ax.args[2] ? this.dir(ax.args[2]) : [0, 0, 1] as V3;
        return revolve(c, o, z);
      }
      case "SURFACE_OF_LINEAR_EXTRUSION": {
        const c = this.fullCurve(e.args[1]);
        const ve = this.ent(e.args[2]);
        if (ve.type !== "VECTOR") refuse(`an extrusion given as ${ve.type}`);
        const d = this.dir(ve.args[1]);
        // how far along the extrusion the face reaches: its points' heights, give or take the curve's own spread
        let [v0, v1] = [Infinity, -Infinity], spread = 0;
        const c0: V3 = [c.P[0], c.P[1], c.P[2]];
        for (const q of pts) { const v = dot(sub(q, c0), d); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
        for (let i = 0; i < c.P.length / 3; i++) spread = Math.max(spread, Math.abs(dot(sub([c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]], c0), d)));
        v0 -= spread; v1 += spread;
        [v0, v1] = room(v0, v1);
        const n = c.P.length / 3, P: number[] = [];
        for (let i = 0; i < n; i++) { const q: V3 = [c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]]; P.push(...add(q, mul(d, v0)), ...add(q, mul(d, v1))); }
        return { p: c.p, q: 1, U: c.U, V: [0, 0, 1, 1], nu: n, nv: 2, P, W: c.W ? c.W.flatMap((w) => [w, w]) : null };
      }
      default: {
        if (e.type !== "B_SPLINE_SURFACE_WITH_KNOTS" && !e.parts?.some((x) => x.type === "B_SPLINE_SURFACE")) return refuse(`the surface ${e.type}`);
        return this.bsplineSurface(e);
      }
    }
  }
  /** a whole curve (for surfaces swept from one) as NURBS */
  fullCurve(a: Arg): Curve {
    const e = this.baseCurve(a);
    if (e.type === "CIRCLE" || e.type === "ELLIPSE") {
      const f = this.frame(e.args[1]);
      const rx = (e.args[2] as number) * this.scale;
      return arc(f, rx, e.type === "CIRCLE" ? rx : (e.args[3] as number) * this.scale, 0, 2 * Math.PI);
    }
    if (e.type === "LINE") return refuse("a surface swept from an unbounded line");
    return this.bsplineCurve(e);
  }
  bsplineSurface(e: Ent): Surface {
    const main = this.part(e, "B_SPLINE_SURFACE");
    const wk = this.part(e, "B_SPLINE_SURFACE_WITH_KNOTS");
    let p: number, q: number, rows: Arg[][], mu: number[], mv: number[], ku: number[], kv: number[];
    if (e.type === "B_SPLINE_SURFACE_WITH_KNOTS") {
      [p, q] = [e.args[1] as number, e.args[2] as number]; rows = e.args[3] as Arg[][];
      [mu, mv, ku, kv] = [e.args[8] as number[], e.args[9] as number[], e.args[10] as number[], e.args[11] as number[]];
    } else if (main && wk) {
      [p, q] = [main[0] as number, main[1] as number]; rows = main[2] as Arg[][];
      [mu, mv, ku, kv] = [wk[0] as number[], wk[1] as number[], wk[2] as number[], wk[3] as number[]];
    } else return refuse(`the surface ${e.type}`);
    const P: number[] = [];
    for (const row of rows) for (const c of row) P.push(...this.point(c));
    const U: number[] = [], V: number[] = [];
    ku.forEach((k, i) => { for (let m = 0; m < mu[i]; m++) U.push(k); });
    kv.forEach((k, i) => { for (let m = 0; m < mv[i]; m++) V.push(k); });
    const rat = this.part(e, "RATIONAL_B_SPLINE_SURFACE");
    const W = rat ? (rat[0] as number[][]).flat() : null;
    let nu = rows.length, nv = rows[0].length;
    if (isClamped(U, p) && isClamped(V, q)) return { p, q, U, V, nu, nv, P, W };
    // clamped each way in turn: every row along v, then every column along u
    let net = homogeneous(P, W), Uc = U, Vc = V;
    if (!isClamped(V, q)) {
      const rowsC = Array.from({ length: nu }, (_, i) => clamp(q, V, net.slice(i * nv, (i + 1) * nv)));
      Vc = rowsC[0].U; nv = rowsC[0].pts.length; net = rowsC.flatMap((r) => r.pts);
    }
    if (!isClamped(U, p)) {
      const cols = Array.from({ length: nv }, (_, j) => clamp(p, U, Array.from({ length: nu }, (_, i) => net[i * nv + j])));
      Uc = cols[0].U; nu = cols[0].pts.length;
      net = Array.from({ length: nu * nv }, (_, k) => cols[k % nv].pts[Math.floor(k / nv)]);
    }
    return { p, q, U: Uc, V: Vc, nu, nv, ...cartesian(net, !!W) };
  }
}

// ---------------------------------------------------------------- unclamped (periodic) B-splines
// OpenCascade writes a closed B-spline (an ellipsoid's surface, a periodic curve) with knots that don't start and end
// p + 1 times over. SMLib's NURBS are clamped, so the same shape is made clamped: the knots at the two ends of its
// domain inserted until they're there p times, and the control points beyond them dropped (The NURBS Book, A5.1).

/** knots that start and end p + 1 times over */
function isClamped(U: number[], p: number) {
  const m = U.length - 1;
  for (let i = 1; i <= p; i++) if (U[i] !== U[0] || U[m - i] !== U[m]) return false;
  return true;
}
const homogeneous = (P: number[], W: number[] | null) =>
  Array.from({ length: P.length / 3 }, (_, i) => { const w = W ? W[i] : 1; return W ? [P[3 * i] * w, P[3 * i + 1] * w, P[3 * i + 2] * w, w] : [P[3 * i], P[3 * i + 1], P[3 * i + 2]]; });
const cartesian = (pts: number[][], rational: boolean) => ({
  P: pts.flatMap((q) => rational ? [q[0] / q[3], q[1] / q[3], q[2] / q[3]] : [q[0], q[1], q[2]]),
  W: rational ? pts.map((q) => q[3]) : null,
});
/** knot u put in once more (Boehm) */
function insertKnot(p: number, U: number[], pts: number[][], u: number) {
  let k = p;
  while (k < U.length - p - 2 && U[k + 1] <= u) k++;
  const out: number[][] = [];
  for (let i = 0; i <= pts.length; i++) {
    if (i <= k - p) out.push(pts[i]);
    else if (i > k) out.push(pts[i - 1]);
    else {
      const a = (u - U[i]) / (U[i + p] - U[i]);
      out.push(pts[i].map((x, d) => a * x + (1 - a) * pts[i - 1][d]));
    }
  }
  return { U: [...U.slice(0, k + 1), u, ...U.slice(k + 1)], pts: out };
}
/** clamped at its start: the domain's first knot p times, then the curve starts at the control point before them */
function clampStart(p: number, U: number[], pts: number[][]) {
  const a = U[p];
  let c = { U, pts };
  while (c.U.filter((k) => k === a).length < p) c = insertKnot(p, c.U, c.pts, a);
  const j = c.U.indexOf(a), s = c.U.filter((k) => k === a).length;
  const from = j + s - p - 1;
  return { U: [a, ...c.U.slice(from + 1)], pts: c.pts.slice(from) };
}
const flipped = (U: number[], pts: number[][]) => { const a = U[0], b = U[U.length - 1]; return { U: U.map((k) => a + b - k).reverse(), pts: pts.slice().reverse() }; };
/** the same curve with clamped knots */
function clamp(p: number, U: number[], pts: number[][]) {
  let c = clampStart(p, U, pts);
  c = flipped(c.U, c.pts);
  c = clampStart(p, c.U, c.pts);
  return flipped(c.U, c.pts);
}

/** a curve run the other way */
function reverse(c: Curve): Curve {
  const n = c.P.length / 3, P: number[] = [];
  for (let i = n - 1; i >= 0; i--) P.push(c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]);
  const a = c.U[0], b = c.U[c.U.length - 1];
  return { ...c, P, W: c.W ? c.W.slice().reverse() : null, U: c.U.map((k) => a + b - k).reverse() };
}
/** a surface turned about frame f's z axis: profile points (distance from the axis, height) with weights, degree q
 *  and knots along the profile; u goes round the axis, v along the profile */
function turned(f: Frame, prof: [number, number][], wv: number[], q: number, V: number[]): Surface {
  const P: number[] = [], W: number[] = [];
  for (let i = 0; i < CIRCLE.xy.length; i++) {
    const [cx, cy] = CIRCLE.xy[i];
    for (let j = 0; j < prof.length; j++) {
      const [rho, h] = prof[j];
      P.push(...add(f.o, add(add(mul(f.x, rho * cx), mul(f.y, rho * cy)), mul(f.z, h))));
      W.push(CIRCLE.W[i] * wv[j]);
    }
  }
  const rational = W.some((w) => w !== 1);
  return { p: 2, q, U: CIRCLE.U, V, nu: CIRCLE.xy.length, nv: prof.length, P, W: rational ? W : null };
}
/** a curve turned a full turn about the axis through o along z (u round the axis, v along the curve) */
function revolve(c: Curve, o: V3, z: V3): Surface {
  const n = c.P.length / 3, P: number[] = [], W: number[] = [];
  for (let i = 0; i < CIRCLE.xy.length; i++) {
    const [cx, cy] = CIRCLE.xy[i];
    for (let j = 0; j < n; j++) {
      const q: V3 = [c.P[3 * j], c.P[3 * j + 1], c.P[3 * j + 2]];
      const h = dot(sub(q, o), z), d = sub(sub(q, o), mul(z, h));
      P.push(...add(add(o, mul(z, h)), add(mul(d, cx), mul(cross(z, d), cy))));
      W.push(CIRCLE.W[i] * (c.W ? c.W[j] : 1));
    }
  }
  return { p: 2, q: c.p, U: CIRCLE.U, V: c.U, nu: CIRCLE.xy.length, nv: n, P, W };
}

// ---------------------------------------------------------------- units
function lengthScale(ents: Map<number, Ent>): number {
  // the B-rep's context names its length unit: SI (with a prefix) or a converted one (inches)
  for (const e of ents.values()) {
    if (!e.parts) continue;
    const lu = e.parts.find((p) => p.type === "LENGTH_UNIT");
    if (!lu) continue;
    const si = e.parts.find((p) => p.type === "SI_UNIT");
    if (si) {
      const pre = si.args[0] as string | null;
      const k: Record<string, number> = { MILLI: 1, CENTI: 10, DECI: 100, KILO: 1e6, MICRO: 1e-3 };
      return pre ? k[pre] ?? 1 : 1000;
    }
    const conv = e.parts.find((p) => p.type === "CONVERSION_BASED_UNIT");
    if (conv) {
      const name = String(conv.args[0]).toUpperCase();
      if (name.startsWith("INCH")) return 25.4;
      if (name.startsWith("FOOT")) return 304.8;
    }
  }
  return 1;
}

// ---------------------------------------------------------------- the solids
/** each solid (and closed or open shell) in the file as faces for brepFromFaces — `solid`: they must close round it;
 *  `voids`: hollows inside it, each the faces of a solid to take away from it */
export function stepSolids(text: string): { faces: FaceSpec[]; solid: boolean; voids: FaceSpec[][] }[] {
  const ents = parseStep(text);
  // an assembly places its parts with transforms (or several representation contexts): left to OpenCascade, which
  // follows them
  const PLACED = new Set(["NEXT_ASSEMBLY_USAGE_OCCURRENCE", "ITEM_DEFINED_TRANSFORMATION", "MAPPED_ITEM", "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION"]);
  for (const e of ents.values()) if (PLACED.has(e.type) || e.parts?.some((x) => PLACED.has(x.type))) refuse("an assembly (parts placed by transforms)");
  const R = new Reader(ents);
  R.scale = lengthScale(ents);
  const shells: { group: Arg[]; solid: boolean }[] = [];
  for (const e of ents.values()) {
    if (e.type === "MANIFOLD_SOLID_BREP") shells.push({ group: [e.args[1]], solid: true });
    else if (e.type === "BREP_WITH_VOIDS") shells.push({ group: [e.args[1], ...(e.args[2] as Arg[])], solid: true });
    else if (e.type === "SHELL_BASED_SURFACE_MODEL") for (const s of e.args[1] as Arg[]) shells.push({ group: [s], solid: false });
  }
  if (!shells.length) {   // shells on their own
    for (const [id, e] of ents) if (e.type === "CLOSED_SHELL" || e.type === "OPEN_SHELL") shells.push({ group: [new Ref(id)], solid: e.type === "CLOSED_SHELL" });
  }
  if (!shells.length) throw new StepUnsupported("STEP: no solid or shell in the file");
  // shells that a solid already holds aren't solids of their own
  const used = new Set<number>();
  const out: { faces: FaceSpec[]; solid: boolean; voids: FaceSpec[][] }[] = [];
  const facesOf = (sh: Arg): FaceSpec[] => {
    if (!(sh instanceof Ref) || used.has(sh.id)) return [];
    used.add(sh.id);
    let se = R.ent(sh);
    // a void's shell is written round the hollow (outward from it) and then turned inside out (.F.): read as the shell
    // round the hollow, it's the solid to take away
    if (se.type === "ORIENTED_CLOSED_SHELL") se = R.ent(se.args[2]);
    return (se.args[1] as Arg[]).map((fa) => face(R, fa));
  };
  for (const { group, solid } of shells) {
    const faces = facesOf(group[0]);
    const voids = group.slice(1).map(facesOf).filter((v) => v.length);
    if (faces.length) out.push({ faces, solid, voids });
  }
  return out;
}

function face(R: Reader, a: Arg): FaceSpec {
  const e = R.ent(a);
  if (e.type !== "ADVANCED_FACE" && e.type !== "FACE_SURFACE") refuse(`the face ${e.type}`);
  const bounds = e.args[1] as Arg[];
  const same = e.args[3] !== false;
  const loops: { curves: Curve[]; senses: number[]; pts: V3[]; outer: boolean }[] = [];
  for (const b of bounds) {
    const be = R.ent(b);
    const outer = be.type === "FACE_OUTER_BOUND";
    const loop = R.ent(be.args[1]);
    const sense = be.args[2] !== false;
    if (loop.type === "VERTEX_LOOP") { loops.push({ curves: [], senses: [], pts: [R.vertex(loop.args[1])], outer }); continue; }
    if (loop.type !== "EDGE_LOOP") refuse(`the loop ${loop.type}`);
    let items = (loop.args[1] as Arg[]).map((oe) => {
      const o = R.ent(oe);
      if (o.type !== "ORIENTED_EDGE") refuse(`the edge ${o.type}`);
      const ec = R.ent(o.args[3]);
      if (ec.type !== "EDGE_CURVE") refuse(`the edge ${ec.type}`);
      const v0 = R.vertex(ec.args[1]), v1 = R.vertex(ec.args[2]);
      const fwd = o.args[4] !== false;              // this use runs start → end of the edge
      const sameSense = ec.args[4] !== false;       // the edge runs along its curve
      return { from: fwd ? v0 : v1, to: fwd ? v1 : v0, curve: ec.args[3], along: sameSense === fwd, closed: ec.args[1] instanceof Ref && ec.args[2] instanceof Ref && (ec.args[1] as Ref).id === (ec.args[2] as Ref).id };
    });
    if (!sense) items = items.reverse().map((it) => ({ ...it, from: it.to, to: it.from, along: !it.along }));
    const curves: Curve[] = [], pts: V3[] = [];
    for (const it of items) {
      // a point-sized edge (a cone's tip, a sphere's pole) adds nothing to the loop
      if (!it.closed && len(sub(it.from, it.to)) < 1e-9) { const be2 = R.baseCurve(it.curve); if (be2.type === "LINE" || be2.type === "CIRCLE") continue; }
      const c = R.edgeCurve(it.curve, it.from, it.to, it.along, it.closed);
      curves.push(c);
      for (let i = 0; i < c.P.length / 3; i++) pts.push([c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]]);
      pts.push(it.from, it.to);
    }
    loops.push({ curves, senses: curves.map(() => 1), pts, outer });
  }
  const allPts = loops.flatMap((l) => l.pts);
  const surface = R.surface(e.args[2], allPts);
  // the outer loop first (OpenCascade marks none: then the loop reaching furthest)
  let outerIdx = loops.findIndex((l) => l.outer);
  if (outerIdx < 0) {
    let best = -1;
    loops.forEach((l, i) => {
      if (!l.curves.length) return;
      let [lo, hi]: [V3, V3] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
      for (const q of l.pts) { lo = [Math.min(lo[0], q[0]), Math.min(lo[1], q[1]), Math.min(lo[2], q[2])]; hi = [Math.max(hi[0], q[0]), Math.max(hi[1], q[1]), Math.max(hi[2], q[2])]; }
      const d = len(sub(hi, lo));
      if (d > best) { best = d; outerIdx = i; }
    });
  }
  const ordered = outerIdx > 0 ? [loops[outerIdx], ...loops.filter((_, i) => i !== outerIdx)] : loops;
  return { surface, reversed: !same, loops: ordered.filter((l) => l.curves.length).map((l) => ({ curves: l.curves, senses: l.senses })) };
}
