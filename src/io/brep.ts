// OpenCascade's binary BRep files (BinTools, "Open CASCADE Topology V1–V4"), read without OpenCascade.
//
// Before v0.17 a mesh rebuilt as a solid was saved in projects in this format, so opening such a part needed
// OpenCascade. This reads the file — locations, curves, surfaces and the shapes built on them — and writes the same
// solid out as STEP, which DadCAD reads itself (src/kernel/geom/wasmlib/step.ts): an older part is converted once
// when it's opened, and kept as STEP from then on. Planes, cylinders, cones, spheres, tori, surfaces of revolution
// and extrusion, offset, Bézier and B-spline surfaces; lines, circles, ellipses, Bézier and B-spline curves. What
// the STEP reader can't take (a periodic B-spline, an edge with no 3D curve) is refused by name.
//
// The layout follows OpenCascade's BinTools_ShapeSet, BinTools_LocationSet, BinTools_CurveSet,
// BinTools_Curve2dSet and BinTools_SurfaceSet (7.6–7.7), which wrote these files little-endian.

type V3 = [number, number, number];
/** an affine map: rows of the 3×3 part, then the shift */
interface Loc { m: number[]; t: V3 }
const IDENT: Loc = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

export class BrepUnsupported extends Error {}
const refuse = (what: string): never => { throw new BrepUnsupported(`OpenCascade BRep: ${what} isn't supported`); };

// ---------------------------------------------------------------- the stream
class In {
  i = 0;
  private dv: DataView;
  constructor(readonly b: Uint8Array) { this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength); }
  byte() { if (this.i >= this.b.length) throw new Error("OpenCascade BRep: the file ends early"); return this.b[this.i++]; }
  bool() { return this.byte() !== 0; }
  int() { const v = this.dv.getInt32(this.i, true); this.i += 4; return v; }
  ext() { const v = this.dv.getUint16(this.i, true); this.i += 2; return v; }
  real() { const v = this.dv.getFloat64(this.i, true); this.i += 8; return v; }
  short() { const v = this.dv.getFloat32(this.i, true); this.i += 4; return v; }
  pnt(): V3 { return [this.real(), this.real(), this.real()]; }
  pnt2(): [number, number] { return [this.real(), this.real()]; }
  /** C++ `>>` into a word: skips white space, reads up to the next */
  word(): string {
    while (this.i < this.b.length && isSpace(this.b[this.i])) this.i++;
    let s = "";
    while (this.i < this.b.length && !isSpace(this.b[this.i])) s += String.fromCharCode(this.b[this.i++]);
    return s;
  }
  /** C++ `>>` into an int, then the line feed after it */
  count(): number { const n = parseInt(this.word(), 10); this.i++; return n; }
  /** C++ `>>` into a char: skips white space */
  char(): number { while (isSpace(this.b[this.i])) this.i++; return this.byte(); }
  line(): string { let s = ""; while (this.i < this.b.length && this.b[this.i] !== 10) s += String.fromCharCode(this.b[this.i++]); this.i++; return s.replace(/\r$/, ""); }
  section(name: string) { const w = this.word(); if (!w.includes(name)) throw new Error(`OpenCascade BRep: expected the ${name} section, found “${w.slice(0, 20)}”`); return this.count(); }
}
const isSpace = (c: number) => c === 32 || (c >= 9 && c <= 13);

// ---------------------------------------------------------------- geometry as read
type Curve =
  | { k: "line"; p: V3; d: V3 }
  | { k: "circle"; p: V3; z: V3; x: V3; r: number }
  | { k: "ellipse"; p: V3; z: V3; x: V3; r1: number; r2: number }
  | { k: "other"; what: string }
  | { k: "bspline"; p: number; P: V3[]; W: number[] | null; knots: number[]; mults: number[]; periodic: boolean }
  | { k: "trimmed"; c: Curve; u0: number; u1: number }
  | { k: "offset"; c: Curve; d: number; dir: V3 };
type Surface =
  | { k: "plane" | "cylinder" | "cone" | "sphere" | "torus"; o: V3; z: V3; x: V3; left: boolean; r: number; r2: number }
  | { k: "extrusion"; c: Curve; d: V3 }
  | { k: "revolution"; c: Curve; o: V3; d: V3 }
  | { k: "bspline"; p: number; q: number; P: V3[][]; W: number[][] | null; uk: number[]; um: number[]; vk: number[]; vm: number[]; periodic: boolean }
  | { k: "trimmed"; s: Surface }
  | { k: "offset"; s: Surface; d: number };

function readCurve(r: In): Curve {
  const t = r.byte();
  switch (t) {
    case 1: return { k: "line", p: r.pnt(), d: r.pnt() };
    case 2: { const p = r.pnt(), z = r.pnt(), x = r.pnt(); r.pnt(); return { k: "circle", p, z, x, r: r.real() }; }
    case 3: { const p = r.pnt(), z = r.pnt(), x = r.pnt(); r.pnt(); return { k: "ellipse", p, z, x, r1: r.real(), r2: r.real() }; }
    case 4: { r.pnt(); r.pnt(); r.pnt(); r.pnt(); r.real(); return { k: "other", what: "a parabola" }; }
    case 5: { r.pnt(); r.pnt(); r.pnt(); r.pnt(); r.real(); r.real(); return { k: "other", what: "a hyperbola" }; }
    case 6: {   // Bézier: one span of a clamped B-spline
      const rat = r.bool(), p = r.ext(), P: V3[] = [], W: number[] = [];
      for (let i = 0; i <= p; i++) { P.push(r.pnt()); if (rat) W.push(r.real()); }
      return { k: "bspline", p, P, W: rat ? W : null, knots: [0, 1], mults: [p + 1, p + 1], periodic: false };
    }
    case 7: {
      const rat = r.bool(), periodic = r.bool(), p = r.ext(), n = r.int(), m = r.int();
      const P: V3[] = [], W: number[] = [], knots: number[] = [], mults: number[] = [];
      for (let i = 0; i < n; i++) { P.push(r.pnt()); if (rat) W.push(r.real()); }
      for (let i = 0; i < m; i++) { knots.push(r.real()); mults.push(r.int()); }
      return { k: "bspline", p, P, W: rat ? W : null, knots, mults, periodic };
    }
    case 8: { const u0 = r.real(), u1 = r.real(); return { k: "trimmed", c: readCurve(r), u0, u1 }; }
    case 9: { const d = r.real(), dir = r.pnt(); return { k: "offset", c: readCurve(r), d, dir }; }
  }
  throw new Error(`OpenCascade BRep: unknown curve type ${t}`);
}
function skipCurve2d(r: In): void {
  const t = r.byte();
  switch (t) {
    case 1: r.pnt2(); r.pnt2(); return;
    case 2: r.pnt2(); r.pnt2(); r.pnt2(); r.real(); return;
    case 3: case 5: r.pnt2(); r.pnt2(); r.pnt2(); r.real(); r.real(); return;
    case 4: r.pnt2(); r.pnt2(); r.pnt2(); r.real(); return;
    case 6: { const rat = r.bool(), p = r.ext(); for (let i = 0; i <= p; i++) { r.pnt2(); if (rat) r.real(); } return; }
    case 7: { const rat = r.bool(); r.bool(); r.ext(); const n = r.int(), m = r.int(); for (let i = 0; i < n; i++) { r.pnt2(); if (rat) r.real(); } for (let i = 0; i < m; i++) { r.real(); r.int(); } return; }
    case 8: r.real(); r.real(); skipCurve2d(r); return;
    case 9: r.real(); skipCurve2d(r); return;
  }
  throw new Error(`OpenCascade BRep: unknown 2D curve type ${t}`);
}
function readSurface(r: In): Surface {
  const t = r.byte();
  const ax3 = () => {
    const o = r.pnt(), z = r.pnt(), x = r.pnt(), y = r.pnt();
    // a left-handed frame (its y the other way from z × x) turns the surface's normal round
    return { o, z, x, left: dot(cross(z, x), y) < 0 };
  };
  switch (t) {
    case 1: return { k: "plane", ...ax3(), r: 0, r2: 0 };
    case 2: { const a = ax3(); return { k: "cylinder", ...a, r: r.real(), r2: 0 }; }
    case 3: { const a = ax3(); const rad = r.real(), ang = r.real(); return { k: "cone", ...a, r: rad, r2: ang }; }
    case 4: { const a = ax3(); return { k: "sphere", ...a, r: r.real(), r2: 0 }; }
    case 5: { const a = ax3(); const R = r.real(), rr = r.real(); return { k: "torus", ...a, r: R, r2: rr }; }
    case 6: { const d = r.pnt(); return { k: "extrusion", d, c: readCurve(r) }; }
    case 7: { const o = r.pnt(), d = r.pnt(); return { k: "revolution", o, d, c: readCurve(r) }; }
    case 8: {
      const ur = r.bool(), vr = r.bool(), p = r.ext(), q = r.ext();
      const P: V3[][] = [], W: number[][] = [];
      for (let i = 0; i <= p; i++) { P.push([]); W.push([]); for (let j = 0; j <= q; j++) { P[i].push(r.pnt()); if (ur || vr) W[i].push(r.real()); } }
      return { k: "bspline", p, q, P, W: ur || vr ? W : null, uk: [0, 1], um: [p + 1, p + 1], vk: [0, 1], vm: [q + 1, q + 1], periodic: false };
    }
    case 9: {
      const ur = r.bool(), vr = r.bool(), up = r.bool(), vp = r.bool(), p = r.ext(), q = r.ext();
      const nu = r.int(), nv = r.int(), mu = r.int(), mv = r.int();
      const P: V3[][] = [], W: number[][] = [];
      for (let i = 0; i < nu; i++) { P.push([]); W.push([]); for (let j = 0; j < nv; j++) { P[i].push(r.pnt()); if (ur || vr) W[i].push(r.real()); } }
      const uk: number[] = [], um: number[] = [], vk: number[] = [], vm: number[] = [];
      for (let i = 0; i < mu; i++) { uk.push(r.real()); um.push(r.int()); }
      for (let i = 0; i < mv; i++) { vk.push(r.real()); vm.push(r.int()); }
      return { k: "bspline", p, q, P, W: ur || vr ? W : null, uk, um, vk, vm, periodic: up || vp };
    }
    case 10: { r.real(); r.real(); r.real(); r.real(); return { k: "trimmed", s: readSurface(r) }; }
    case 11: { const d = r.real(); return { k: "offset", d, s: readSurface(r) }; }
  }
  throw new Error(`OpenCascade BRep: unknown surface type ${t}`);
}

// ---------------------------------------------------------------- vectors and maps
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const isIdent = (L: Loc) => L.m.every((v, i) => v === IDENT.m[i]) && L.t.every((v) => v === 0);
const mulLoc = (A: Loc, B: Loc): Loc => {
  const m = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) m[3 * i + j] += A.m[3 * i + k] * B.m[3 * k + j];
  return { m, t: add3(applyDir(A, B.t), A.t) };
};
const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const applyDir = (L: Loc, d: V3): V3 => [L.m[0] * d[0] + L.m[1] * d[1] + L.m[2] * d[2], L.m[3] * d[0] + L.m[4] * d[1] + L.m[5] * d[2], L.m[6] * d[0] + L.m[7] * d[1] + L.m[8] * d[2]];
const applyPt = (L: Loc, p: V3): V3 => add3(applyDir(L, p), L.t);
function invLoc(L: Loc): Loc {
  const [a, b, c, d, e, f, g, h, i] = L.m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g, det = a * A + b * B + c * C;
  const m = [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((x) => x / det);
  const inv = { m, t: [0, 0, 0] as V3 };
  const t = applyDir(inv, L.t);
  return { m, t: [-t[0], -t[1], -t[2]] };
}
function powLoc(L: Loc, p: number): Loc {
  let base = p < 0 ? invLoc(L) : L, out = IDENT;
  for (let k = Math.abs(p); k > 0; k--) out = mulLoc(out, base);
  return out;
}
/** a length scale the map applies (a rigid move with a uniform scale, as OpenCascade's locations are) */
const scaleOf = (L: Loc) => Math.cbrt(Math.abs(L.m[0] * (L.m[4] * L.m[8] - L.m[5] * L.m[7]) - L.m[1] * (L.m[3] * L.m[8] - L.m[5] * L.m[6]) + L.m[2] * (L.m[3] * L.m[7] - L.m[4] * L.m[6])));

// ---------------------------------------------------------------- shapes as read
const enum T { COMPOUND, COMPSOLID, SOLID, SHELL, FACE, WIRE, EDGE, VERTEX }
const enum O { FORWARD, REVERSED, INTERNAL, EXTERNAL }
interface Sub { s: number; o: O; l: number }
interface TShape {
  type: T; subs: Sub[];
  // vertex
  pt?: V3;
  // edge
  degenerated?: boolean; curve?: { c: number; l: number; first: number; last: number };
  /** how far the edge may be from its faces (OpenCascade keeps one per edge) */
  tol?: number;
  // face
  surf?: { s: number; l: number };
}

interface Parsed { locs: Loc[]; curves: Curve[]; surfaces: Surface[]; shapes: TShape[]; root: Sub }

export function parseBrep(bytes: Uint8Array): Parsed {
  const r = new In(bytes);
  let version = 0;
  for (let guard = 0; guard < 8 && r.i < bytes.length; guard++) {
    const m = /^Open CASCADE Topology V(\d)/.exec(r.line());
    if (m) { version = +m[1]; break; }
  }
  if (!version) throw new Error("Not an OpenCascade BRep file");
  // locations (only the ones that move anything are numbered)
  const locs: Loc[] = [IDENT];
  const nLoc = r.section("Locations");
  for (let i = 0; i < nLoc; i++) {
    const kind = r.byte();
    if (kind === 1) {
      const row = () => [r.real(), r.real(), r.real(), r.real()];
      const a = row(), b = row(), c = row();
      locs.push({ m: [a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]], t: [a[3], b[3], c[3]] });
    } else if (kind === 2) {
      let L = IDENT, any = false;
      for (let l1 = r.int(); l1 !== 0; l1 = r.int()) { const p = r.int(); L = mulLoc(powLoc(locs[l1], p), L); any = true; }
      if (any) locs.push(L);
    } else throw new Error(`OpenCascade BRep: unknown location type ${kind}`);
  }
  // geometry: 2D curves (not needed: every edge here has its 3D curve), 3D curves, polygons, surfaces, meshes
  const n2 = r.section("Curve2ds"); for (let i = 0; i < n2; i++) skipCurve2d(r);
  const curves: Curve[] = [null as any];
  const nc = r.section("Curves"); for (let i = 0; i < nc; i++) curves.push(readCurve(r));
  const np = r.section("Polygon3D");
  for (let i = 0; i < np; i++) { const n = r.int(), params = r.bool(); r.real(); r.i += 24 * n + (params ? 8 * n : 0); }
  const npt = r.section("PolygonOnTriangulations");
  for (let i = 0; i < npt; i++) { const n = r.int(); r.i += 4 * n; r.real(); if (r.bool()) r.i += 8 * n; }
  const surfaces: Surface[] = [null as any];
  const ns = r.section("Surfaces"); for (let i = 0; i < ns; i++) surfaces.push(readSurface(r));
  const nt = r.section("Triangulations");
  for (let i = 0; i < nt; i++) {
    const nn = r.int(), ntr = r.int(), uv = r.bool(), normals = version >= 4 ? r.bool() : false;
    r.real();
    r.i += 24 * nn + (uv ? 16 * nn : 0) + 12 * ntr + (normals ? 12 * nn : 0);
  }
  // the shapes, sub-shapes first
  const nShapes = r.section("TShapes");
  const shapes: TShape[] = [];
  /** one sub-shape (its index counts back from the last shape), or null for '*' */
  const sub = (): Sub | null => {
    const c = r.char();
    if (c === 42) return null;
    const idx = r.int(), l = r.int();
    return { s: nShapes - idx, o: c as O, l };
  };
  const subs = (): Sub[] => { const out: Sub[] = []; for (let x = sub(); x; x = sub()) out.push(x); return out; };
  for (let k = 0; k < nShapes; k++) {
    const type = r.byte() as T;
    const sh: TShape = { type, subs: [] };
    if (type === T.VERTEX) {
      r.real();
      sh.pt = r.pnt();
      for (;;) {
        let val: number;
        if (version === 3) { val = r.byte(); if (val > 0 && val <= 3) r.real(); }
        else {
          // (as OpenCascade reads it: an older layout put the parameter first)
          const at = r.i;
          r.real(); val = r.byte();
          if (val !== 1 && val !== 2 && val !== 3) { r.i = at; val = r.byte(); if (val > 0 && val <= 3) r.real(); }
        }
        if (val === 0) break;
        if (val === 1) r.int();
        else if (val === 2) { r.int(); r.int(); }
        else if (val === 3) { r.real(); r.int(); }
        r.int();
      }
    } else if (type === T.EDGE) {
      sh.tol = r.real(); r.bool(); r.bool(); sh.degenerated = r.bool();
      for (;;) {
        const val = r.byte();
        if (val === 0) break;
        if (val === 1) { const c = r.int(), l = r.int(); const first = r.real(), last = r.real(); sh.curve = { c, l, first, last }; }
        else if (val === 2 || val === 3) {
          r.int(); if (val === 3) { r.int(); r.byte(); }
          r.int(); r.int(); r.real(); r.real();
          if (version === 2 || version === 3) { r.real(); r.real(); r.real(); r.real(); }
        } else if (val === 4) { r.byte(); r.int(); r.int(); r.int(); r.int(); }
        else if (val === 5) { r.int(); r.int(); }
        else if (val === 6 || val === 7) { r.int(); if (val === 7) r.int(); r.int(); r.int(); }
        else throw new Error(`OpenCascade BRep: unknown edge data ${val}`);
      }
    } else if (type === T.FACE) {
      r.bool(); r.real();
      const s = r.int(), l = r.int();
      sh.surf = { s, l };
      if (r.byte() === 2) r.int();
    }
    for (let f = 0; f < 7; f++) r.bool();
    sh.subs = subs();
    shapes.push(sh);
  }
  const root = sub();
  if (!root) throw new Error("OpenCascade BRep: the file holds no shape");
  return { locs, curves, surfaces, shapes, root };
}

// ---------------------------------------------------------------- written out as STEP
const compose = (a: O, b: O): O => (a === O.REVERSED ? (b === O.FORWARD ? O.REVERSED : b === O.REVERSED ? O.FORWARD : b) : b);
const det3 = (L: Loc) => L.m[0] * (L.m[4] * L.m[8] - L.m[5] * L.m[7]) - L.m[1] * (L.m[3] * L.m[8] - L.m[5] * L.m[6]) + L.m[2] * (L.m[3] * L.m[7] - L.m[4] * L.m[6]);
const locKey = (L: Loc) => (isIdent(L) ? "" : [...L.m, ...L.t].map((x) => x.toPrecision(12)).join(","));
const unitV = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]); return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 1]; };
/** a STEP real: always with a decimal point */
function R(x: number): string {
  if (!Number.isFinite(x)) throw new Error("OpenCascade BRep: a number in it isn't finite");
  let s = String(x);
  if (s.includes("e")) { const [m, e] = s.split("e"); s = `${m.includes(".") ? m : m + "."}E${e}`; }
  else if (!s.includes(".")) s += ".";
  return s;
}

/**
 * The solid(s) in an OpenCascade BRep file, as an ISO 10303-21 (AP214) text. Every solid becomes a
 * MANIFOLD_SOLID_BREP (a BREP_WITH_VOIDS when it has hollows), shells outside a solid a SHELL_BASED_SURFACE_MODEL.
 */
export function brepToStep(bytes: Uint8Array, name = "part"): string {
  const P = parseBrep(bytes);
  const lines: string[] = [];
  let n = 0;
  const E = (s: string) => { lines.push(`#${++n}=${s};`); return `#${n}`; };
  const memo = new Map<string, string>();
  const once = (k: string, make: () => string) => { let id = memo.get(k); if (!id) { id = make(); memo.set(k, id); } return id; };
  const pt = (p: V3) => E(`CARTESIAN_POINT('',(${R(p[0])},${R(p[1])},${R(p[2])}))`);
  const dir = (d: V3) => { const u = unitV(d); return E(`DIRECTION('',(${R(u[0])},${R(u[1])},${R(u[2])}))`); };
  const place = (o: V3, z: V3, x: V3, L: Loc) => E(`AXIS2_PLACEMENT_3D('',${pt(applyPt(L, o))},${dir(applyDir(L, z))},${dir(applyDir(L, x))})`);
  const list = (xs: (string | number)[]) => `(${xs.join(",")})`;

  // ---- curves (an edge is bounded by its vertices, so a trimmed curve is written as the curve under it)
  const curve = (c: Curve, L: Loc): string => {
    const k = scaleOf(L);
    switch (c.k) {
      case "line": return E(`LINE('',${pt(applyPt(L, c.p))},${E(`VECTOR('',${dir(applyDir(L, c.d))},1.)`)})`);
      case "circle": return E(`CIRCLE('',${place(c.p, c.z, c.x, L)},${R(c.r * k)})`);
      case "ellipse": return E(`ELLIPSE('',${place(c.p, c.z, c.x, L)},${R(c.r1 * k)},${R(c.r2 * k)})`);
      case "trimmed": return curve(c.c, L);
      case "bspline": {
        if (c.periodic) return refuse("a periodic B-spline curve");
        const pts = c.P.map((q) => pt(applyPt(L, q)));
        if (!c.W) return E(`B_SPLINE_CURVE_WITH_KNOTS('',${c.p},${list(pts)},.UNSPECIFIED.,.F.,.F.,${list(c.mults)},${list(c.knots.map(R))},.UNSPECIFIED.)`);
        return E(`(BOUNDED_CURVE() B_SPLINE_CURVE(${c.p},${list(pts)},.UNSPECIFIED.,.F.,.F.) B_SPLINE_CURVE_WITH_KNOTS(${list(c.mults)},${list(c.knots.map(R))},.UNSPECIFIED.) CURVE() GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_CURVE(${list(c.W.map(R))}) REPRESENTATION_ITEM(''))`);
      }
      case "offset": return refuse("an offset curve");
      case "other": return refuse(c.what);
    }
  };
  // ---- surfaces: the entity, and whether its normal runs the other way from OpenCascade's
  const surface = (s: Surface, L: Loc): { id: string; flip: boolean } => {
    const k = scaleOf(L);
    switch (s.k) {
      case "plane": return { id: E(`PLANE('',${place(s.o, s.z, s.x, L)})`), flip: s.left };
      case "cylinder": return { id: E(`CYLINDRICAL_SURFACE('',${place(s.o, s.z, s.x, L)},${R(s.r * k)})`), flip: s.left };
      case "cone": return { id: E(`CONICAL_SURFACE('',${place(s.o, s.z, s.x, L)},${R(s.r * k)},${R(s.r2)})`), flip: s.left };
      case "sphere": return { id: E(`SPHERICAL_SURFACE('',${place(s.o, s.z, s.x, L)},${R(s.r * k)})`), flip: s.left };
      case "torus": return { id: E(`TOROIDAL_SURFACE('',${place(s.o, s.z, s.x, L)},${R(s.r * k)},${R(s.r2 * k)})`), flip: s.left };
      case "extrusion": return { id: E(`SURFACE_OF_LINEAR_EXTRUSION('',${curve(s.c, L)},${E(`VECTOR('',${dir(applyDir(L, s.d))},1.)`)})`), flip: false };
      case "revolution": return { id: E(`SURFACE_OF_REVOLUTION('',${curve(s.c, L)},${E(`AXIS1_PLACEMENT('',${pt(applyPt(L, s.o))},${dir(applyDir(L, s.d))})`)})`), flip: false };
      case "trimmed": return surface(s.s, L);
      case "offset": { const b = surface(s.s, L); return { id: E(`OFFSET_SURFACE('',${b.id},${R(s.d * k)},.F.)`), flip: b.flip }; }
      case "bspline": {
        if (s.periodic) return refuse("a periodic B-spline surface");
        const rows = s.P.map((row) => list(row.map((q) => pt(applyPt(L, q)))));
        const tail = `${list(s.um)},${list(s.vm)},${list(s.uk.map(R))},${list(s.vk.map(R))},.UNSPECIFIED.`;
        if (!s.W) return { id: E(`B_SPLINE_SURFACE_WITH_KNOTS('',${s.p},${s.q},${list(rows)},.UNSPECIFIED.,.F.,.F.,.F.,${tail})`), flip: false };
        return { id: E(`(BOUNDED_SURFACE() B_SPLINE_SURFACE(${s.p},${s.q},${list(rows)},.UNSPECIFIED.,.F.,.F.,.F.) B_SPLINE_SURFACE_WITH_KNOTS(${tail}) GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_SURFACE(${list(s.W.map((w) => list(w.map(R))))}) REPRESENTATION_ITEM('') SURFACE())`), flip: false };
      }
    }
  };

  // ---- topology: a vertex or an edge in a given place is written once and shared
  const sh = (s: number) => P.shapes[s];
  const placed = (parent: Loc, sub: Sub) => (sub.l ? mulLoc(parent, P.locs[sub.l]) : parent);
  const vertex = (sub: Sub, L: Loc) => once(`v${sub.s}|${locKey(L)}`, () => E(`VERTEX_POINT('',${pt(applyPt(L, sh(sub.s).pt!))})`));
  /** an edge's two vertices (start, end) and where they are */
  const ends = (s: number, L: Loc) => {
    let a: { id: string; p: V3 } | null = null, b: { id: string; p: V3 } | null = null;
    for (const v of sh(s).subs) {
      const Lv = placed(L, v), x = { id: vertex(v, Lv), p: applyPt(Lv, sh(v.s).pt!) };
      if (v.o === O.FORWARD) a = x; else if (v.o === O.REVERSED) b = x;
    }
    if (!a || !b) refuse("an edge without both of its vertices");
    return { a: a!, b: b! };
  };
  const edge = (s: number, L: Loc) => once(`e${s}|${locKey(L)}`, () => {
    const e = sh(s);
    if (!e.curve) return refuse("an edge with no 3D curve");
    const { a, b } = ends(s, L);
    const c = curve(P.curves[e.curve.c], e.curve.l ? mulLoc(L, P.locs[e.curve.l]) : L);
    return E(`EDGE_CURVE('',${a.id},${b.id},${c},.T.)`);
  });
  const face = (sub: Sub, parentLoc: Loc, parentO: O): string => {
    const L = placed(parentLoc, sub), o = compose(parentO, sub.o), f = sh(sub.s);
    const bounds: string[] = [];
    for (const w of f.subs) {
      if (sh(w.s).type !== T.WIRE) continue;
      const Lw = placed(L, w), ow = compose(o, w.o);
      // the wire's edges run the other way round when it's turned over
      let items = sh(w.s).subs.filter((e) => e.o === O.FORWARD || e.o === O.REVERSED).map((e) => ({ e, o: compose(ow, e.o), L: placed(Lw, e) }));
      if (ow === O.REVERSED) items.reverse();
      items = items.filter((it) => !sh(it.e.s).degenerated);
      if (!items.length) continue;
      items = chain(items.map((it) => { const { a, b } = ends(it.e.s, it.L); return { ...it, from: it.o === O.FORWARD ? a.p : b.p, to: it.o === O.FORWARD ? b.p : a.p }; }));
      const oes = items.map((it) => E(`ORIENTED_EDGE('',*,*,${edge(it.e.s, it.L)},${it.o === O.FORWARD ? ".T." : ".F."})`));
      bounds.push(E(`FACE_BOUND('',${E(`EDGE_LOOP('',${list(oes)})`)},.T.)`));
    }
    if (!f.surf || !f.surf.s) return refuse("a face with no surface");
    const Ls = f.surf.l ? mulLoc(L, P.locs[f.surf.l]) : L;
    const s = surface(P.surfaces[f.surf.s], Ls);
    const same = (o === O.FORWARD) !== s.flip !== (det3(Ls) < 0);
    return E(`ADVANCED_FACE('',${list(bounds)},${s.id},${same ? ".T." : ".F."})`);
  };
  /** a shell's faces (found through any compounds and shells in between) */
  const facesIn = (sub: Sub, L: Loc, o: O, out: string[]) => {
    const s = sh(sub.s), Lx = placed(L, sub), ox = compose(o, sub.o);
    if (s.type === T.FACE) { out.push(face(sub, L, o)); return; }
    for (const c of s.subs) facesIn(c, Lx, ox, out);
  };
  const solids: string[] = [], loose: string[] = [];
  const walk = (sub: Sub, L: Loc, o: O) => {
    const s = sh(sub.s), Lx = placed(L, sub), ox = compose(o, sub.o);
    if (s.type === T.SOLID) {
      const shells = s.subs.filter((c) => sh(c.s).type === T.SHELL).map((c) => { const fs: string[] = []; facesIn(c, Lx, ox, fs); return { fs, size: boxSize(c, Lx) }; }).filter((x) => x.fs.length);
      if (!shells.length) return;
      shells.sort((a, b) => b.size - a.size);
      const outer = E(`CLOSED_SHELL('',${list(shells[0].fs)})`);
      if (shells.length === 1) solids.push(E(`MANIFOLD_SOLID_BREP('',${outer})`));
      else solids.push(E(`BREP_WITH_VOIDS('',${outer},${list(shells.slice(1).map((v) => E(`ORIENTED_CLOSED_SHELL('',*,${E(`CLOSED_SHELL('',${list(v.fs)})`)},.F.)`)))})`));
      return;
    }
    if (s.type === T.SHELL || s.type === T.FACE) { const fs: string[] = []; facesIn(sub, L, o, fs); if (fs.length) loose.push(E(`OPEN_SHELL('',${list(fs)})`)); return; }
    for (const c of s.subs) walk(c, Lx, ox);
  };
  /** how big a shell is (the diagonal of the box round its vertices): the outer shell of a solid is the biggest */
  const boxSize = (sub: Sub, L: Loc) => {
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    const go = (x: Sub, Lp: Loc) => {
      const s = sh(x.s), Lx = placed(Lp, x);
      if (s.type === T.VERTEX) { const p = applyPt(Lx, s.pt!); for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], p[i]); hi[i] = Math.max(hi[i], p[i]); } return; }
      for (const c of s.subs) go(c, Lx);
    };
    go(sub, L);
    return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  };
  walk(P.root, IDENT, O.FORWARD);
  if (!solids.length && !loose.length) throw new Error("OpenCascade BRep: no solid or shell in the file");
  const items = [...solids];
  if (loose.length) items.push(E(`SHELL_BASED_SURFACE_MODEL('',${list(loose)})`));
  // the length unit (millimetres) and the representation holding it all
  const lu = E(`(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))`);
  const au = E(`(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))`);
  const su = E(`(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())`);
  const unc = E(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),${lu},'distance_accuracy_value','confusion accuracy')`);
  const ctx = E(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${lu},${au},${su})) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'))`);
  const origin = E(`AXIS2_PLACEMENT_3D('',${pt([0, 0, 0])},${dir([0, 0, 1])},${dir([1, 0, 0])})`);
  const q = name.replace(/'/g, "''");
  const rep = E(`${solids.length && !loose.length ? "ADVANCED_BREP_SHAPE_REPRESENTATION" : "MANIFOLD_SURFACE_SHAPE_REPRESENTATION"}('${q}',${list([...items, origin])},${ctx})`);
  // the product it's the shape of (what other STEP readers start from)
  const app = E(`APPLICATION_CONTEXT('core data for automotive mechanical design processes')`);
  E(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`);
  const prod = E(`PRODUCT('${q}','${q}','',(${E(`PRODUCT_CONTEXT('',${app},'mechanical')`)}))`);
  E(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${prod}))`);
  const pd = E(`PRODUCT_DEFINITION('design','',${E(`PRODUCT_DEFINITION_FORMATION('','',${prod})`)},${E(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`)})`);
  E(`SHAPE_DEFINITION_REPRESENTATION(${E(`PRODUCT_DEFINITION_SHAPE('','',${pd})`)},${rep})`);
  return ["ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION(('DadCAD: converted from an OpenCascade BRep'),'2;1');",
    `FILE_NAME('${name.replace(/'/g, "''")}.step','',(''),(''),'DadCAD','DadCAD','');`, "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));", "ENDSEC;", "DATA;",
    ...lines, "ENDSEC;", "END-ISO-10303-21;", ""].join("\n");
}

/** a loop's edges in the order they join end to end (as written when they already do) */
function chain<X extends { from: V3; to: V3 }>(items: X[]): X[] {
  const near = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) <= 1e-6 * Math.max(1, Math.hypot(...a));
  const joined = (xs: X[]) => xs.every((x, i) => near(x.to, xs[(i + 1) % xs.length].from));
  if (items.length < 2 || joined(items)) return items;
  const left = items.slice(1), out = [items[0]];
  while (left.length) {
    const end = out[out.length - 1].to;
    const k = left.findIndex((x) => near(x.from, end));
    if (k < 0) return items;   // (it doesn't join up either way: as written)
    out.push(left.splice(k, 1)[0]);
  }
  return out;
}

/**
 * A project's imported bodies saved in OpenCascade's BRep format (by versions before v0.17) turned into STEP, in
 * place: the number converted. A body the conversion refuses is left as it was (its step then says why it can't be
 * opened).
 */
export function brepImportsToStep(features: { type: string; format?: string; data?: string; fileName?: string }[]): number {
  let n = 0;
  for (const f of features) {
    if (f.type !== "import" || f.format !== "brep" || !f.data) continue;
    try {
      const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
      const text = brepToStep(bin, (f.fileName ?? "part").replace(/\.[^.]*$/, ""));
      const u8 = new TextEncoder().encode(text);
      let s = "";
      for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
      f.data = btoa(s); f.format = "step"; n++;
    } catch (e) { console.warn("couldn't convert an imported body to STEP", e); }
  }
  return n;
}
