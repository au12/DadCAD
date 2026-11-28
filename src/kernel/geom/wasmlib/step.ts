// Reading STEP (ISO 10303-21, AP203/AP214 B-reps) into the face lists WASMLib's brepFromFaces builds solids from.
// SMLib has no STEP reader. This reads the B-rep entities OpenCascade writes and most CAD exports use: planes,
// cylinders, cones, spheres, tori, B-spline, extruded, revolved and offset surfaces; lines, circles, ellipses and
// B-spline curves; faces, loops and edges; and assemblies, each part where its placement puts it. Every surface becomes
// a NURBS surface reaching a little past its face, every edge the NURBS curve between its two vertices; WASMLib makes
// each face and stitches them (and finds the planes and cylinders again). Anything else is refused with the entity's
// name — never guessed at.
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

import {
  type Curve, type Surface, type FaceSpec, type Frame, add, sub, mul, dot, cross, len, unit, anyPerp, arc, reverse, isClamped,
  homogeneous, cartesian, clamp, turned, revolve, seamAngle, turnFrame, tubeAngle, widestGap, room, surfaceAt, fitSurface,
} from "../nurbs";
export type { Curve, Surface, FaceSpec };
/** a point's angle round frame f's z axis, from f.x */
const ang = (f: Frame, q: V3) => { const d = sub(q, f.o); return Math.atan2(dot(d, f.y), dot(d, f.x)); };

// ---------------------------------------------------------------- placements
/** a rigid move: rotation (rows) then shift */
interface Xf { R: [V3, V3, V3]; t: V3 }
const ID: Xf = { R: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], t: [0, 0, 0] };
const rot = (m: Xf, v: V3): V3 => [dot(m.R[0], v), dot(m.R[1], v), dot(m.R[2], v)];
const move = (m: Xf, p: V3): V3 => add(rot(m, p), m.t);
/** a then b: p → a(b(p)) */
const then = (a: Xf, b: Xf): Xf => {
  const col = (j: number): V3 => rot(a, [b.R[0][j], b.R[1][j], b.R[2][j]]);
  const c = [col(0), col(1), col(2)];
  return { R: [[c[0][0], c[1][0], c[2][0]], [c[0][1], c[1][1], c[2][1]], [c[0][2], c[1][2], c[2][2]]], t: move(a, b.t) };
};
/** from a frame's own coordinates to the world's */
const ofFrame = (f: Frame): Xf => ({ R: [[f.x[0], f.y[0], f.z[0]], [f.x[1], f.y[1], f.z[1]], [f.x[2], f.y[2], f.z[2]]], t: f.o });
const inverse = (m: Xf): Xf => { const R: [V3, V3, V3] = [[m.R[0][0], m.R[1][0], m.R[2][0]], [m.R[0][1], m.R[1][1], m.R[2][1]], [m.R[0][2], m.R[1][2], m.R[2][2]]]; return { R, t: mul([dot(R[0], m.t), dot(R[1], m.t), dot(R[2], m.t)], -1) }; };

// ---------------------------------------------------------------- reading geometry
class Reader {
  scale = 1;   // file length unit → mm
  /** where the part being read sits (an assembly places each part) */
  xf: Xf = ID;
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
    return move(this.xf, [c[0] * this.scale, c[1] * this.scale, (c[2] ?? 0) * this.scale]);
  }
  dir(a: Arg): V3 {
    const e = this.ent(a);
    if (e.type !== "DIRECTION") refuse(`a direction given as ${e.type}`);
    const c = e.args[1] as number[];
    return rot(this.xf, unit([c[0], c[1], c[2] ?? 0]));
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
        const c = this.bsplineCurve(e);
        // (a straight B-spline is a line, from vertex to vertex, as a LINE is: WASMLib writes every line this way)
        if (c.p === 1 && c.P.length === 6 && !closed) return { p: 1, U: [0, 0, 1, 1], P: [...a, ...b], W: null };
        return snapped(c, a, b, along, closed) ?? { ...c, from: a, to: b, along };
      }
    }
  }

  /**
   * A face's surface as a NURBS surface covering `pts` (points on the face's edges), with some room round them. A
   * closed surface (turned about an axis) has its seam where the face has its own (`seams`: points on the face's seam
   * edges), or else where the face doesn't reach: SMLib trims a face in its surface's parameters, and a face running
   * across the seam there can't be trimmed (a face that wraps all the way round comes out a sliver).
   */
  surface(a: Arg, pts: V3[], seams: V3[][] = []): Surface { return this.surfaceOf(this.ent(a), pts, seams, 0); }
  /** `off`: the surface moved that far along its normal (an offset surface) */
  surfaceOf(e: Ent, pts: V3[], seams: V3[][], off: number): Surface {
    if (e.type === "OFFSET_SURFACE") return this.surfaceOf(this.ent(e.args[1]), pts, seams, off + (e.args[2] as number) * this.scale);
    if (off && !["PLANE", "CYLINDRICAL_SURFACE", "CONICAL_SURFACE", "SPHERICAL_SURFACE", "TOROIDAL_SURFACE"].includes(e.type)) return offsetFit(this.surfaceOf(e, pts, seams, 0), off);
    // a seam running along the axis (a meridian: its points at one angle round it), or round it (at one height)
    const along = (f: Frame) => seams.find((q) => q.length > 1 && q.every((x) => Math.abs(ang(f, x) - ang(f, q[0])) < 1e-6 || Math.hypot(dot(sub(x, f.o), f.x), dot(sub(x, f.o), f.y)) < 1e-9))?.find((x) => Math.hypot(dot(sub(x, f.o), f.x), dot(sub(x, f.o), f.y)) > 1e-9);
    const roundAxis = (f: Frame) => turnFrame(f, seamAngle(f, pts, along(f)));
    switch (e.type) {
      case "PLANE": {
        const f0 = this.frame(e.args[1]), f = { ...f0, o: add(f0.o, mul(f0.z, off)) };
        let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
        for (const q of pts) { const d = sub(q, f.o); const u = dot(d, f.x), v = dot(d, f.y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
        [u0, u1] = room(u0, u1); [v0, v1] = room(v0, v1);
        const at = (u: number, v: number) => add(f.o, add(mul(f.x, u), mul(f.y, v)));
        return { p: 1, q: 1, U: [0, 0, 1, 1], V: [0, 0, 1, 1], nu: 2, nv: 2, P: [...at(u0, v0), ...at(u0, v1), ...at(u1, v0), ...at(u1, v1)], W: null };
      }
      case "CYLINDRICAL_SURFACE": case "CONICAL_SURFACE": {
        const f = roundAxis(this.frame(e.args[1]));
        // (moved along its normal, a cone keeps its angle: its radius grows by off / cos of it)
        const half = e.type === "CONICAL_SURFACE" ? (e.args[3] as number) : 0;
        const r = (e.args[2] as number) * this.scale + off / Math.cos(half), tan = Math.tan(half);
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
        // a ball keeps the file's own frame — its poles and its seam where the file put them, not turned to where the
        // face doesn't reach: SMLib's fillets on a ball depend on where its seam runs, and the file's is the one the
        // part was made with (WASMLib's own exports: a fillet round a ball-ended bump failed every size on the turned
        // frame, and goes on with the file's)
        const f = this.frame(e.args[1]);
        const r = (e.args[2] as number) * this.scale + off;
        const h = arc({ o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, r, r, -Math.PI / 2, Math.PI / 2);
        const prof: [number, number][] = [];
        for (let i = 0; i < h.W!.length; i++) prof.push([h.P[3 * i], h.P[3 * i + 1]]);
        return turned(f, prof, h.W!, 2, h.U);
      }
      case "TOROIDAL_SURFACE": {
        const f = roundAxis(this.frame(e.args[1]));
        const R = (e.args[2] as number) * this.scale, r = (e.args[3] as number) * this.scale + off;
        // and the seam round the tube: at the face's own (a circle round the axis), or where the face doesn't reach
        const round = seams.find((q) => q.length > 1 && q.every((x) => Math.abs(tubeAngle(f, R, x) - tubeAngle(f, R, q[0])) < 1e-6));
        const phi = round ? tubeAngle(f, R, round[0]) : widestGap(pts.map((q) => tubeAngle(f, R, q)));
        const c = arc({ o: [R, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, r, r, phi, phi + 2 * Math.PI);
        const prof: [number, number][] = [];
        for (let i = 0; i < c.W!.length; i++) prof.push([c.P[3 * i], c.P[3 * i + 1]]);
        return turned(f, prof, c.W!, 2, c.U);
      }
      case "SURFACE_OF_REVOLUTION": {
        const c = this.fullCurve(e.args[1]);
        const ax = this.ent(e.args[2]);
        if (ax.type !== "AXIS1_PLACEMENT") refuse(`a revolution axis given as ${ax.type}`);
        const o = this.point(ax.args[1]), z = ax.args[2] ? this.dir(ax.args[2]) : [0, 0, 1] as V3;
        // angles round the axis measured from where the curve is (its first point off the axis)
        let x: V3 | null = null;
        for (let i = 0; i < c.P.length / 3 && !x; i++) { const d = sub([c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]], o), rr = sub(d, mul(z, dot(d, z))); if (len(rr) > 1e-9) x = unit(rr); }
        const f: Frame = { o, z, x: x ?? anyPerp(z), y: cross(z, x ?? anyPerp(z)) };
        return revolve(c, o, z, seamAngle(f, pts, along(f)));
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

/**
 * An edge that is all of its B-spline, with the curve's ends moved onto the edge's vertices (running from `a` to `b`).
 * A modeller that stitches to a tolerance (SMLib, so DadCAD's own STEP; SolidWorks) leaves its vertices up to that far
 * off the curves: trimmed to the points nearest the vertices, the curves of a loop stop short of one another, and the
 * face won't make (a mesh import's solid read back as "1 of 185 faces couldn't be made" until v0.26). Null when the
 * edge is only part of its curve, or its vertices are farther off than a twentieth of a millimetre.
 */
function snapped(c: Curve, a: V3, b: V3, along: boolean, closed: boolean): Curve | null {
  const n = c.P.length / 3;
  const at = (i: number): V3 => [c.P[3 * i], c.P[3 * i + 1], c.P[3 * i + 2]];
  const [va, vb] = along ? [a, b] : [b, a];
  let span = 0;
  for (let i = 1; i < n; i++) span += len(sub(at(i), at(i - 1)));
  const gap = Math.max(len(sub(at(0), va)), len(sub(at(n - 1), closed ? va : vb)));
  if (!(gap <= Math.min(0.05, 0.2 * span))) return null;
  const P = c.P.slice();
  P.splice(0, 3, ...va);
  P.splice(3 * (n - 1), 3, ...(closed ? va : vb));
  const out: Curve = { p: c.p, U: c.U, P, W: c.W };
  return along ? out : reverse(out);
}

// ---------------------------------------------------------------- units
/** the length unit's size in millimetres: SI (with its prefix), or a converted one (an inch: 0.0254 of a metre) */
function unitScale(ents: Map<number, Ent>, e: Ent, depth = 0): number | null {
  const parts = e.parts ?? [{ type: e.type, args: e.args }];
  const si = parts.find((p) => p.type === "SI_UNIT");
  if (si) {
    const pre = si.args[0] as string | null;
    const k: Record<string, number> = { MILLI: 1, CENTI: 10, DECI: 100, KILO: 1e6, MICRO: 1e-3, NANO: 1e-6 };
    return pre ? k[pre] ?? null : 1000;
  }
  const conv = parts.find((p) => p.type === "CONVERSION_BASED_UNIT");
  if (!conv) return null;
  // (the conversion's own measure: how many of a base unit it is)
  const m = conv.args[1] instanceof Ref ? ents.get(conv.args[1].id) : undefined;
  const v = m?.args?.[0];
  const value = v instanceof Typed ? Number(v.args[0]) : typeof v === "number" ? v : NaN;
  const base = m?.args?.[1] instanceof Ref ? ents.get((m.args[1] as Ref).id) : undefined;
  const bs = base && depth < 4 ? unitScale(ents, base, depth + 1) : null;
  if (Number.isFinite(value) && value > 0 && bs) return value * bs;
  const name = String(conv.args[0]).toUpperCase();
  if (name.startsWith("INCH")) return 25.4;
  if (name.startsWith("FOOT")) return 304.8;
  return null;
}
function lengthScale(ents: Map<number, Ent>): number {
  // the unit the geometry's context names (GLOBAL_UNIT_ASSIGNED_CONTEXT): a file in inches also lists the metre its
  // inch is converted from, and taking the first length unit in the file read it 39 times too big until v0.26
  for (const e of ents.values()) {
    const g = e.parts?.find((p) => p.type === "GLOBAL_UNIT_ASSIGNED_CONTEXT");
    if (!g) continue;
    for (const u of (g.args[0] as Arg[]) ?? []) {
      const ue = u instanceof Ref ? ents.get(u.id) : undefined;
      if (!ue || !(ue.parts ?? []).some((p) => p.type === "LENGTH_UNIT")) continue;
      const s = unitScale(ents, ue);
      if (s) return s;
    }
  }
  return firstLengthUnit(ents);
}
/** (a file without a unit context: the first length unit in it) */
function firstLengthUnit(ents: Map<number, Ent>): number {
  for (const e of ents.values()) {
    if (!e.parts?.some((p) => p.type === "LENGTH_UNIT")) continue;
    const s = unitScale(ents, e);
    if (s) return s;
  }
  return 1;
}

// ---------------------------------------------------------------- offset surfaces
/**
 * A free-form surface moved `d` along its normal: points on it moved out, and a bicubic surface fitted through them,
 * checked against points between the ones it was fitted to (refused when it can't follow them within a micron or so)
 */
function offsetFit(S: Surface, d: number): Surface {
  const [u0, u1, v0, v1] = [S.U[0], S.U[S.U.length - 1], S.V[0], S.V[S.V.length - 1]];
  const at = (u: number, v: number): V3 | null => {
    const hu = 1e-6 * (u1 - u0), hv = 1e-6 * (v1 - v0);
    const ua = Math.max(u0, u - hu), ub = Math.min(u1, u + hu), va = Math.max(v0, v - hv), vb = Math.min(v1, v + hv);
    const n = cross(sub(surfaceAt(S, ub, v), surfaceAt(S, ua, v)), sub(surfaceAt(S, u, vb), surfaceAt(S, u, va)));
    if (len(n) < 1e-30) return null;
    return add(surfaceAt(S, u, v), mul(unit(n), d));
  };
  const N = 32, samples: { u: number; v: number; p: V3; w: number }[] = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
    const u = u0 + ((u1 - u0) * i) / N, v = v0 + ((v1 - v0) * j) / N, p = at(u, v);
    if (p) samples.push({ u, v, p, w: 1 });
  }
  const nc = Math.max(8, Math.min(20, Math.max(S.nu, S.nv) + 4));
  const fitted = fitSurface(samples, u0, u1, v0, v1, nc, 1e-9);
  let size = 0;
  for (const q of samples) size = Math.max(size, len(sub(q.p, samples[0].p)));
  let worst = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const u = u0 + ((u1 - u0) * (i + 0.5)) / N, v = v0 + ((v1 - v0) * (j + 0.5)) / N, p = at(u, v);
    if (p) worst = Math.max(worst, len(sub(surfaceAt(fitted, u, v), p)));
  }
  if (!(worst <= Math.max(1e-3, 1e-5 * size))) refuse(`an offset of a free-form surface this curved (followed to ${worst.toExponential(1)} mm)`);
  return fitted;
}

// ---------------------------------------------------------------- the solids
const SHAPES = new Set(["MANIFOLD_SOLID_BREP", "BREP_WITH_VOIDS", "SHELL_BASED_SURFACE_MODEL"]);
/**
 * Where each solid in the file goes: an assembly places its parts (and sub-assemblies) by transforms — a mapped item
 * (a representation placed in another), or a relationship with a transformation between a part's representation and
 * its assembly's — and a part used twice is two solids. Each B-rep item with the placement it's read at.
 */
function placedItems(ents: Map<number, Ent>, R: Reader): { item: Ent; xf: Xf }[] {
  const ref = (a: Arg) => (a instanceof Ref ? a.id : -1);
  // representations (their items), and which are one coordinate system (a relationship without a transformation)
  const items = new Map<number, number[]>();
  for (const [id, e] of ents) if (/(^|_)REPRESENTATION$/.test(e.type) && Array.isArray(e.args[1])) items.set(id, (e.args[1] as Arg[]).map(ref).filter((x) => x >= 0));
  const parent = new Map<number, number>();
  const group = (x: number): number => { let r = x; while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!; return r; };
  const join = (a: number, b: number) => { const ra = group(a), rb = group(b); if (ra !== rb) parent.set(rb, ra); };
  const rel = (e: Ent) => (e.type === "SHAPE_REPRESENTATION_RELATIONSHIP" ? e.args : R.part(e, "REPRESENTATION_RELATIONSHIP"));
  for (const e of ents.values()) {
    const rr = rel(e);
    if (!rr || R.part(e, "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION")) continue;
    if (e.type === "REPRESENTATION_RELATIONSHIP" || e.type === "SHAPE_REPRESENTATION_RELATIONSHIP" || e.parts) join(ref(rr[2]), ref(rr[3]));
  }
  const inGroup = (g: number, item: number) => [...items].some(([rid, its]) => group(rid) === g && its.includes(item));
  // a placement (an axis) as a move from its own coordinates
  const place = (a: Arg): Xf => {
    const keep = R.xf; R.xf = ID;
    try { return ofFrame(R.frame(a)); } finally { R.xf = keep; }
  };
  // which representation a product's shape is (product definition → its shape → the representation)
  const repOfPd = new Map<number, number>();
  for (const e of ents.values()) {
    if (e.type !== "SHAPE_DEFINITION_REPRESENTATION") continue;
    const pds = ents.get(ref(e.args[0]));
    if (pds && pds.type === "PRODUCT_DEFINITION_SHAPE") repOfPd.set(ref(pds.args[2]), ref(e.args[1]));
  }
  // links: parent group → child group, and the move from the child's coordinates into the parent's
  const links: { from: number; to: number; xf: Xf }[] = [];
  for (const [id, e] of ents) {
    for (const it of items.get(id) ?? []) {
      const mi = ents.get(it);
      if (!mi || mi.type !== "MAPPED_ITEM") continue;
      const map = R.ent(mi.args[1]), target = R.ent(mi.args[2]);
      if (target.type !== "AXIS2_PLACEMENT_3D") refuse(`a part placed by ${target.type}`);
      links.push({ from: group(id), to: group(ref(map.args[1])), xf: then(place(mi.args[2]), inverse(place(map.args[0]))) });
    }
    const rr = rel(e), wt = R.part(e, "REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION");
    if (!rr || !wt) continue;
    const idt = R.ent(wt[0]);
    if (idt.type !== "ITEM_DEFINED_TRANSFORMATION") refuse(`a part placed by ${idt.type}`);
    let child = ref(rr[2]), par = ref(rr[3]);
    // the assembly says which is the part: the relationship's context names the use of one product in another
    for (const c of ents.values()) {
      if (c.type !== "CONTEXT_DEPENDENT_SHAPE_REPRESENTATION" || ref(c.args[0]) !== id) continue;
      const pds = ents.get(ref(c.args[1])), use = pds && ents.get(ref(pds.args[2]));
      if (use?.type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") {
        const rc = repOfPd.get(ref(use.args[4]));
        if (rc !== undefined && group(rc) === group(par) && group(rc) !== group(child)) [child, par] = [par, child];
      }
    }
    // each placement belongs to one of the two representations (writers differ in which comes first)
    let ci = idt.args[2], pi = idt.args[3];
    if (inGroup(group(child), ref(pi)) && !inGroup(group(child), ref(ci))) [ci, pi] = [pi, ci];
    links.push({ from: group(par), to: group(child), xf: then(place(pi), inverse(place(ci))) });
  }
  // from each top-level representation down: every B-rep item, placed
  const out: { item: Ent; xf: Xf }[] = [];
  const reached = new Set<number>();
  const children = new Set(links.map((l) => l.to));
  const walk = (g: number, xf: Xf, depth: number) => {
    if (depth > 32) refuse("an assembly that contains itself");
    for (const [rid, its] of items) {
      if (group(rid) !== g) continue;
      for (const it of its) { const e = ents.get(it); if (e && SHAPES.has(e.type)) { out.push({ item: e, xf }); reached.add(it); } }
    }
    for (const l of links) if (l.from === g) walk(l.to, then(xf, l.xf), depth + 1);
  };
  const tops = new Set<number>();
  for (const rid of items.keys()) { const g = group(rid); if (!children.has(g)) tops.add(g); }
  for (const g of tops) walk(g, ID, 0);
  // (B-rep items no representation reaches: where they are)
  for (const [id, e] of ents) if (SHAPES.has(e.type) && !reached.has(id)) out.push({ item: e, xf: ID });
  return out;
}

/** each solid (and closed or open shell) in the file as faces for brepFromFaces — `solid`: they must close round it;
 *  `voids`: hollows inside it, each the faces of a solid to take away from it */
export function stepSolids(text: string): { faces: FaceSpec[]; solid: boolean; voids: FaceSpec[][] }[] {
  // (a damaged file — an entity whose arguments aren't what its type has, a reference to the wrong kind of thing — is
  // refused with what was wrong, not a TypeError from deep inside: found by fuzzing)
  try { return readSolids(text); }
  catch (e: any) {
    if (e instanceof StepUnsupported || !(e instanceof TypeError || e instanceof RangeError)) throw e;
    throw new StepUnsupported(`STEP: the file is damaged — its entities don't fit together (${e.message})`);
  }
}
function readSolids(text: string): { faces: FaceSpec[]; solid: boolean; voids: FaceSpec[][] }[] {
  const ents = parseStep(text);
  const R = new Reader(ents);
  R.scale = lengthScale(ents);
  const shells: { group: Arg[]; solid: boolean; xf: Xf }[] = [];
  for (const { item: e, xf } of placedItems(ents, R)) {
    if (e.type === "MANIFOLD_SOLID_BREP") shells.push({ group: [e.args[1]], solid: true, xf });
    else if (e.type === "BREP_WITH_VOIDS") shells.push({ group: [e.args[1], ...(e.args[2] as Arg[])], solid: true, xf });
    else if (e.type === "SHELL_BASED_SURFACE_MODEL") for (const sh of e.args[1] as Arg[]) shells.push({ group: [sh], solid: false, xf });
  }
  if (!shells.length) {   // shells on their own
    for (const [id, e] of ents) if (e.type === "CLOSED_SHELL" || e.type === "OPEN_SHELL") shells.push({ group: [new Ref(id)], solid: e.type === "CLOSED_SHELL", xf: ID });
  }
  if (!shells.length) throw new StepUnsupported("STEP: no solid or shell in the file");
  const out: { faces: FaceSpec[]; solid: boolean; voids: FaceSpec[][] }[] = [];
  // a shell is read once in each place it's put (one a solid already holds isn't a shell of its own too)
  const used = new Set<string>();
  for (const { group, solid, xf } of shells) {
    R.xf = xf;
    const at = [...xf.R.flat(), ...xf.t].map((x) => x.toFixed(6)).join();
    const facesOf = (sh: Arg): FaceSpec[] => {
      if (!(sh instanceof Ref) || used.has(`${sh.id}@${at}`)) return [];
      used.add(`${sh.id}@${at}`);
      let se = R.ent(sh);
      // a void's shell is written round the hollow (outward from it) and then turned inside out (.F.): read as the
      // shell round the hollow, it's the solid to take away
      if (se.type === "ORIENTED_CLOSED_SHELL") se = R.ent(se.args[2]);
      return (se.args[1] as Arg[]).map((fa) => face(R, fa));
    };
    const faces = facesOf(group[0]);
    const voids = group.slice(1).map(facesOf).filter((v) => v.length);
    if (faces.length) out.push({ faces, solid, voids });
  }
  R.xf = ID;
  return out;
}

function face(R: Reader, a: Arg): FaceSpec {
  const e = R.ent(a);
  if (e.type !== "ADVANCED_FACE" && e.type !== "FACE_SURFACE") refuse(`the face ${e.type}`);
  const bounds = e.args[1] as Arg[];
  const same = e.args[3] !== false;
  const loops: { curves: Curve[]; senses: number[]; pts: V3[]; outer: boolean }[] = [];
  // a closed surface's seam: an edge the face uses twice (once each way). Its points say where the seam goes.
  const uses = new Map<number, number>(), seamPts = new Map<number, V3[]>();
  for (const b of bounds) {
    const loop = R.ent(R.ent(b).args[1]);
    if (loop.type === "EDGE_LOOP") for (const oe of loop.args[1] as Arg[]) { const r = R.ent(oe).args[3]; if (r instanceof Ref) uses.set(r.id, (uses.get(r.id) ?? 0) + 1); }
  }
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
      if (o.args[3] instanceof Ref && (uses.get(o.args[3].id) ?? 0) > 1) seamPts.set(o.args[3].id, [v0, v1]);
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
  const surface = R.surface(e.args[2], allPts, [...seamPts.values()]);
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
