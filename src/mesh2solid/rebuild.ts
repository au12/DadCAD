// The base solid, reverse-engineered into the steps a person would have used to make it: sketches pushed up into
// a solid (in layers where its outline changes, with pockets cut down into it), or a profile sketch spun round an
// axis. Only a base whose every face fits one of those is taken this way; anything else keeps the imported solid.
// The steps are checked by building them with DadCAD's own engine (see pipeline.ts) before they're used. Everything
// here goes through the kernel interface (K): mesh import runs on WASMLib, like the rest of the app.
import type { Feature, SketchFeature, SkEntity, SkPoint, Vec3 } from "../core/types";
import type { Units } from "../core/expr";
import { K, type Edge, type Face, type Shape, type Surface, type Wire } from "../kernel/geom";
import { stepBytes } from "../kernel/geom/wasmlib";
import { type V3, add, cross, dot, len, scale, sub, unit } from "./la";
import { lenExpr } from "./timeline";
import { measure } from "./measure";
import { defineSketch, originFor } from "../core/define";
import { isSystem } from "../core/solver";

let seq = 0;
const fid = (k: string) => `m2t${Date.now().toString(36)}${k}${(++seq).toString(36)}`;
const fmt = (mm: number, units: Units) => (units === "in" ? `${+(mm / 25.4).toFixed(3)} in` : `${+mm.toFixed(2)} mm`);

export interface Tree {
  /** the steps that make the base, in order: the first one makes the body (its id is `body`) */
  features: Feature[];
  /** what it is, for the report: "extrude" (one sketch pushed up), "layers" (several), "revolve" */
  kind: "extrude" | "layers" | "revolve";
  sketches: number;
  /** pockets cut down into it, and chamfers round its ends (also steps of the tree) */
  cuts?: number; chamfers?: number;
  /** pieces that aren't a sketch pushed or turned (a dome, a freeform grip), brought in as rebuilt solids and joined
   *  on (or cut away): part of a tree beats none */
  pieces?: number;
}

// ------------------------------------------------------------------ reading the faces
interface FaceInfo { type: "plane" | "cylinder" | "cone" | "sphere" | "torus" | "other"; n?: V3; p?: V3; axis?: V3; loc?: V3; center?: V3; /** across its box */ size?: number }

function faceInfo(f: Face): FaceInfo {
  const t = f.geomType;
  const size = (() => { try { const b = f.bbox(); return Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]); } catch { return Infinity; } })();
  try {
    if (t === "PLANE") {
      const s = f.surface() as Extract<Surface, { type: "PLANE" }>;
      // (a point on it in the face, not the plane's origin wherever that is: a cap's level is read from it)
      const n = unit(s.axis), c = f.center, p = sub(c, scale(n, dot(sub(c, s.origin), n)));
      return { type: "plane", n, p, size };
    }
    if (t === "CYLINDRE") { const s = f.surface() as Extract<Surface, { type: "CYLINDRE" }>; return { type: "cylinder", axis: unit(s.axis), loc: s.origin, size }; }
    if (t === "CONE") { const s = f.surface() as Extract<Surface, { type: "CONE" }>; return { type: "cone", axis: unit(s.axis), loc: s.origin, size }; }
    if (t === "SPHERE") { const s = f.surface() as Extract<Surface, { type: "SPHERE" }>; return { type: "sphere", center: s.center }; }
    if (t === "TORUS") {
      // (no torus in the kernel's surface description: its axis from circles on it — round the axis, circles at two
      // places along the other way share one axis line; round the tube they don't)
      const at = (u: number, v: number) => f.pointOnSurface(u, v);
      for (const alongU of [true, false]) {
        const c = (k: number) => alongU ? circleThrough(at(0.1, k), at(0.5, k), at(0.9, k)) : circleThrough(at(k, 0.1), at(k, 0.5), at(k, 0.9));
        const a = c(0.2), b = c(0.8);
        if (!a || !b || Math.abs(dot(a.n, b.n)) < PAR) continue;
        if (lineDist(b.c, a.c, a.n) > 1e-6 * (1 + len(sub(a.c, b.c)))) continue;
        return { type: "torus", axis: a.n, loc: a.c };
      }
    }
  } catch (e: any) { D("faceInfo", t, e?.message ?? e); }
  return { type: "other" };
}

/** the circle through three points: its centre and the normal of its plane */
function circleThrough(a: V3, b: V3, c: V3): { c: V3; n: V3 } | null {
  const ab = sub(b, a), ac = sub(c, a), n = cross(ab, ac), nn = dot(n, n);
  if (nn < 1e-20) return null;
  const t = add(scale(cross(n, ab), dot(ac, ac)), scale(cross(ac, n), dot(ab, ab)));
  return { c: add(a, scale(t, 1 / (2 * nn))), n: unit(n) };
}
const lineDist = (p: V3, o: V3, a: V3) => { const d = sub(p, o); return len(sub(d, scale(a, dot(d, a)))); };
const PAR = 1 - 1e-7, PERP = 1e-6;
/**
 * How far a face may lean off square to a direction and still count as a cap or a wall along it: what the lean moves
 * it across its own size (a fitted plane on a mesh written in float32 far from the origin, or scaled from inches, leans
 * a hundred-thousandth: square, for every purpose). Set from the import's tolerance for each tree; the tree is then
 * checked against the solid as ever.
 */
let SLACK = 0;
const isCap = (f: FaceInfo, d: V3) => { const c = Math.abs(dot(f.n!, d)); return c > PAR || Math.sqrt(Math.max(0, 1 - c * c)) * (f.size ?? Infinity) <= SLACK; };
const isWall = (f: FaceInfo, d: V3) => { const c = Math.abs(dot(f.n!, d)); return c < PERP || c * (f.size ?? Infinity) <= SLACK; };
const isAlong = (f: FaceInfo, d: V3) => { const c = Math.abs(dot(f.axis!, d)); return c > PAR || Math.sqrt(Math.max(0, 1 - c * c)) * (f.size ?? Infinity) <= SLACK; };
const boxOf = (s: { bbox(): [V3, V3] }) => s.bbox();
const sizeOf = (s: Shape) => { const b = boxOf(s); return Math.max(...[0, 1, 2].map((k) => b[1][k] - b[0][k])); };

// ------------------------------------------------------------------ cross-sections, and regions in a plane
/** a sketch plane: origin, axes, normal */
interface Frame { o: V3; x: V3; y: V3; n: V3 }
const loc2 = (fr: Frame, p: V3): [number, number] => { const d = sub(p, fr.o); return [dot(d, fr.x), dot(d, fr.y)]; };

/**
 * Where the plane (o, normal n, x along it) cuts the solid: the faces the cut leaves on it (the solid's part behind
 * the plane, its faces lying in the plane). `half`: only the half-plane on the +y side (y = n × x).
 */
function section(solid: Shape, o: V3, n: V3, x: V3, size: number, half = false): Face[] {
  const y = cross(n, x), s = size * 3 + 1;
  // (the cut is a box round the part, in the plane: from a point on the plane level with the part's middle — not from
  // the origin, which a part drawn away from it is nowhere near: no section, so no sketches, for any such part until
  // v0.26. Halved, the box keeps to its side of the line through o)
  const b = solid.bbox(), c: V3 = [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2, (b[0][2] + b[1][2]) / 2];
  o = add(o, scale(x, dot(sub(c, o), x)));
  if (!half) o = add(o, scale(y, dot(sub(c, o), y)));
  const box = K.boxBetween([-s, half ? 0 : -s, -s], [s, s, 0]).transform([[x[0], y[0], n[0]], [x[1], y[1], n[1]], [x[2], y[2], n[2]]], o);
  let part: Shape;
  try { part = solid.intersect(box); } catch (e: any) { D("section failed", e?.message ?? e); return []; }
  const eps = Math.max(1e-7, size * 1e-7);
  return part.faces.filter((f) => {
    if (f.geomType !== "PLANE") return false;
    const c = f.center;
    return Math.abs(dot(sub(c, o), n)) <= eps * 10 && dot(f.normalAt(c), n) > 0.999;
  });
}

/**
 * Sections with their corners set true. The kernel finds where a plane cuts the solid to a few hundred-thousandths of a
 * millimetre, so two layers' outlines of one wall sit that far apart — and extruded and joined, walls that almost line
 * up are what the kernel's booleans fail on (they take walls exactly flush). Each corner's place along the frame's x
 * and y is set to the solid's own wall there when it has one square to that axis, else to the mean of the corners
 * within a few ten-thousandths of it, across all the layers; straight edges and arcs are drawn again between them. A
 * face with any other kind of edge, or one that doesn't come out the same size facing the same way, is left as it was.
 */
function trueSections(S: Face[][], fr: Frame, shape: Shape, d: V3): Face[][] {
  const TAU = 2e-4;
  try {
    // the solid's walls square to the frame's x or y: where they stand
    const wallU: number[] = [], wallV: number[] = [];
    for (const f of shape.faces) {
      if (f.geomType !== "PLANE") continue;
      const c = f.center, n = f.normalAt(c);
      if (Math.abs(dot(n, d)) > 1e-9) continue;
      if (Math.abs(dot(n, fr.x)) > 1 - 1e-12) wallU.push(dot(sub(c, fr.o), fr.x));
      else if (Math.abs(dot(n, fr.y)) > 1 - 1e-12) wallV.push(dot(sub(c, fr.o), fr.y));
    }
    const parts = S.map((fs) => fs.map((f) => ({ f, wires: f.wires.map((w) => w.edges.map((e) => ({ e, t: e.geomType, a: loc2(fr, e.startPoint), b: loc2(fr, e.endPoint), h: dot(sub(e.startPoint, fr.o), fr.n) }))) })));
    const us: number[] = [], vs: number[] = [];
    for (const l of parts) for (const p of l) for (const w of p.wires) for (const x of w) { us.push(x.a[0], x.b[0]); vs.push(x.a[1], x.b[1]); }
    const snapper = (vals: number[], walls: number[]) => {
      const sorted = [...vals].sort((a, b) => a - b), groups: { lo: number; hi: number; to: number }[] = [];
      for (let i = 0; i < sorted.length;) {
        let j = i, sum = 0;
        while (j < sorted.length && (j === i || sorted[j] - sorted[j - 1] <= TAU)) sum += sorted[j++];
        const mean = sum / (j - i);
        let to = mean, bd = TAU;
        for (const w of walls) { const dd = Math.abs(w - mean); if (dd <= bd) { bd = dd; to = w; } }
        groups.push({ lo: sorted[i], hi: sorted[j - 1], to });
        i = j;
      }
      return (x: number) => { let lo = 0, hi = groups.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (groups[m].hi < x) lo = m + 1; else hi = m; } return groups[lo] && x >= groups[lo].lo - 1e-12 ? groups[lo].to : x; };
    };
    const su = snapper(us, wallU), sv = snapper(vs, wallV);
    return parts.map((l) => l.map(({ f, wires }) => {
      // (drawn the way the wire runs, or the other way round: whichever gives a face that looks along the frame's normal)
      const build = (back: boolean): Face | null => {
        const made: Wire[] = [];
        for (const w0 of wires) {
          const w = back ? [...w0].reverse() : w0;
          const edges: Edge[] = [];
          for (const x of w) {
            const P = (q: [number, number]): V3 => add(add(fr.o, scale(fr.n, x.h)), add(scale(fr.x, su(q[0])), scale(fr.y, sv(q[1]))));
            const a = P(back ? x.b : x.a), b = P(back ? x.a : x.b), gone = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 1e-9;
            if (x.t === "LINE") { if (!gone) edges.push(K.line(a, b)); continue; }
            const ci = x.t === "CIRCLE" ? x.e.circle() : null;
            if (!ci) return null;
            if (Math.hypot(x.a[0] - x.b[0], x.a[1] - x.b[1]) < 1e-7) { edges.push(K.circle(ci.radius, ci.center, back ? scale(ci.axis, -1) : ci.axis)); continue; }
            if (gone) continue;
            edges.push(K.arc(a, x.e.pointAt(0.5), b));
          }
          if (!edges.length) return null;
          made.push(K.wire(edges));
        }
        // (the outer boundary first, as planarFace wants it)
        const o = outerOf(made, fr);
        return K.planarFace(o, made.filter((w) => w !== o));
      };
      try {
        const a0 = f.area();
        for (const back of [false, true]) {
          const g = build(back);
          if (!g) return f;
          const a1 = g.area();
          if (!(Math.abs(a1 - a0) <= 1e-4 * a0 + 1e-6)) { D("  trued: area", a1, "was", a0); return f; }
          if (dot(g.normalAt(g.center), fr.n) > 0.999) return g;
        }
        D("  trued: faces the other way both ways");
        return f;
      } catch (e: any) { D("  trued: threw", e?.message ?? e); return f; }
    }));
  } catch (e: any) { D("  trued: all threw", e?.message ?? e); return S; }
}

/** a region in a plane: its boundary (the outer wire first, then holes) and its area */
interface Region { wires: Wire[]; area: number }
/** points along an edge, as plane coordinates */
const edgePts = (e: Edge, fr: Frame, n = 16): [number, number][] => { const out: [number, number][] = []; for (let k = 0; k <= n; k++) out.push(loc2(fr, e.pointAt(k / n))); return out; };
/** the wire reaching furthest in the plane (a face's outer boundary) */
function outerOf(ws: Wire[], fr: Frame): Wire {
  let best = ws[0], bd = -1;
  for (const w of ws) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const e of w.edges) for (const q of edgePts(e, fr, 4)) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
    const d = Math.hypot(x1 - x0, y1 - y0);
    if (d > bd) { bd = d; best = w; }
  }
  return best;
}
/** a face as a region: all its boundary, outer first */
function regionOf(f: Face, fr: Frame): Region { const ws = f.wires, o = outerOf(ws, fr); return { wires: [o, ...ws.filter((w) => w !== o)], area: f.area() }; }
/** the area inside one wire (on its own: holes not counted) */
const wireArea = (w: Wire) => { try { return K.planarFace(w).area(); } catch { return NaN; } };
/** each face filled in: its outer boundary only */
function filled(S: Face[], fr: Frame): Region[] { return S.map((f) => { const o = outerOf(f.wires, fr); return { wires: [o], area: wireArea(o) }; }); }
/** is the point inside the wires (even-odd: inside a hole is outside)? */
function insideOf(q: [number, number], segs: [number, number][][]): boolean {
  let n = 0;
  for (const pl of segs) for (let i = 0; i + 1 < pl.length; i++) {
    const a = pl[i], b = pl[i + 1];
    if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < a[0] + ((q[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) n++;
  }
  return n % 2 === 1;
}
const wirePolys = (ws: Wire[], fr: Frame) => ws.flatMap((w) => w.edges.map((e) => edgePts(e, fr, 32)));
/**
 * What's cut out of the faces (pockets, holes, the inside of a box): each hole, less any face standing inside it (an
 * island: the pocket round a boss)
 */
function holesIn(S: Face[], fr: Frame, aeps: number): Region[] {
  const out: Region[] = [];
  // (a face's wires are made afresh each time they're asked for: asked once)
  const wires = S.map((f) => f.wires);
  const outers = wires.map((ws) => outerOf(ws, fr));
  for (let i = 0; i < S.length; i++) for (const w of wires[i]) {
    if (w === outers[i]) continue;
    const poly = wirePolys([w], fr);
    const islands = outers.filter((o, k) => k !== i && insideOf(edgePts(o.edges[0], fr, 2)[1], poly));
    const area = wireArea(w) - islands.reduce((s, o) => s + wireArea(o), 0);
    if (area > aeps) out.push({ wires: [w, ...islands], area });
  }
  return out;
}

/** each edge as points along it (plane coordinates), for telling regions apart */
interface Sig { pts: [number, number][]; len: number; closed: boolean }
function sigsOf(rs: Region[], fr: Frame): Sig[] {
  const out: Sig[] = [];
  for (const r of rs) for (const w of r.wires) for (const e of w.edges) {
    const pts = edgePts(e, fr, 8);
    out.push({ pts, len: e.length, closed: Math.hypot(pts[0][0] - pts[8][0], pts[0][1] - pts[8][1]) < 1e-9 });
  }
  return out;
}
/**
 * Do two sets of regions (in parallel planes, seen in one sketch's coordinates) cover the same area? The same area,
 * and the same boundary curves: a region is what its boundary encloses. (A boundary split differently says "no", which
 * only costs a layer more.)
 */
function sameRegion(a: Region[], b: Region[], fr: Frame, aeps: number, tol: number): boolean {
  if (!a.length || !b.length) return a.length === b.length;
  const A = a.reduce((s, r) => s + r.area, 0), B = b.reduce((s, r) => s + r.area, 0);
  if (!(Math.abs(A - B) <= Math.max(aeps, 1e-6 * Math.max(A, B)))) return false;
  const sa = sigsOf(a, fr), sb = sigsOf(b, fr);
  if (sa.length !== sb.length) return false;
  const near = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol;
  const box = (s: Sig) => { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const q of s.pts) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); } return [x0, x1, y0, y1]; };
  const used = new Set<number>();
  for (const s of sa) {
    const k = sb.findIndex((t, i) => {
      if (used.has(i) || t.closed !== s.closed || Math.abs(t.len - s.len) > tol) return false;
      if (s.closed) { const p = box(s), q = box(t); return p.every((v, j) => Math.abs(v - q[j]) <= tol); }
      const fwd = s.pts.every((p, j) => near(p, t.pts[j])), back = s.pts.every((p, j) => near(p, t.pts[t.pts.length - 1 - j]));
      return fwd || back;
    });
    if (k < 0) return false;
    used.add(k);
  }
  return true;
}

// ------------------------------------------------------------------ sketches from regions
/** a sketch drawing these regions' edges (lines, arcs, circles, else splines), with a seed inside each region */
function sketchOf(regions: Region[], fr: Frame, name: string): { sk: SketchFeature; seeds: [number, number][] } | null {
  const id = fid("s");
  const points: SkPoint[] = [], entities: SkEntity[] = [];
  const at = new Map<string, string>();
  const P = (q: [number, number]) => {
    const k = `${q[0].toFixed(5)},${q[1].toFixed(5)}`;
    let p = at.get(k);
    if (!p) { p = `${id}p${points.length}`; at.set(k, p); points.push({ id: p, x: +q[0].toFixed(6), y: +q[1].toFixed(6) }); }
    return p;
  };
  const seenEdge = new Set<string>();
  for (const r of regions) for (const w of r.wires) for (const e of w.edges) {
    const t = e.geomType;
    const a = loc2(fr, e.startPoint), b = loc2(fr, e.endPoint);
    const m = loc2(fr, e.pointAt(0.5));
    const key = [a, b].map((q) => `${q[0].toFixed(4)},${q[1].toFixed(4)}`).sort().join("|") + `|${m[0].toFixed(4)},${m[1].toFixed(4)}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    const ci = t === "CIRCLE" ? e.circle() : null;
    if (t === "LINE") {
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-7) continue;
      entities.push({ id: `${id}e${entities.length}`, kind: "line", p1: P(a), p2: P(b) });
    } else if (ci) {
      const c = loc2(fr, ci.center), rr = ci.radius;
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-7) { entities.push({ id: `${id}e${entities.length}`, kind: "circle", c: P(c), r: rr }); continue; }
      // sketch arcs run anticlockwise from s to e: which way does this one go, by its middle?
      const ang = (q: [number, number]) => Math.atan2(q[1] - c[1], q[0] - c[0]);
      const sweep = (from: number, to: number) => { let d = to - from; while (d < 0) d += 2 * Math.PI; while (d >= 2 * Math.PI) d -= 2 * Math.PI; return d; };
      const ccw = sweep(ang(a), ang(m)) < sweep(ang(a), ang(b));
      entities.push({ id: `${id}e${entities.length}`, kind: "arc", c: P(c), s: ccw ? P(a) : P(b), e: ccw ? P(b) : P(a), r: rr });
    } else {
      // any other curve (an ellipse where a slanted round face is cut, the curve through a torus): a smooth
      // spline through points along it (the check that follows says whether it's close enough)
      const n = 24, closed = Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-7;
      const ids: string[] = [];
      for (let k = 0; k <= n; k++) {
        if (closed && k === n) break;
        if (k === 0) { ids.push(P(a)); continue; }
        if (k === n) { ids.push(P(b)); continue; }
        const l = loc2(fr, e.pointAt(k / n));
        const pid = `${id}p${points.length}`; points.push({ id: pid, x: +l[0].toFixed(6), y: +l[1].toFixed(6) }); ids.push(pid);
      }
      entities.push({ id: `${id}e${entities.length}`, kind: "spline", pts: ids, ...(closed ? { closed: true } : {}) } as SkEntity);
    }
  }
  // a point inside each region
  const seeds: [number, number][] = [];
  for (const r of regions) {
    const s = seedIn(r, fr);
    if (!s) return (D("no seed in a region"), null);
    seeds.push(s);
  }
  return { sk: { id, name, type: "sketch", plane: { origin: fr.o as Vec3, xDir: fr.x as Vec3, normal: fr.n as Vec3 }, points, entities, constraints: [] } as SketchFeature, seeds };
}
/** a point well inside a region: the middle of the widest run across it, along a few lines through it */
function seedIn(r: Region, fr: Frame): [number, number] | null {
  const polys = wirePolys(r.wires, fr);
  let y0 = Infinity, y1 = -Infinity;
  for (const pl of polys) for (const q of pl) { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  if (!(y1 > y0)) return null;
  let best: [number, number] | null = null, bw = 0;
  for (const k of [0.5, 0.381, 0.619, 0.236, 0.764, 0.118, 0.882, 0.05, 0.95]) {
    const y = y0 + (y1 - y0) * k;
    const xs: number[] = [];
    for (const pl of polys) for (let i = 0; i + 1 < pl.length; i++) {
      const a = pl[i], b = pl[i + 1];
      if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    }
    xs.sort((p, q) => p - q);
    for (let i = 0; i + 1 < xs.length; i += 2) { const w = xs[i + 1] - xs[i]; if (w > bw) { bw = w; best = [(xs[i] + xs[i + 1]) / 2, y]; } }
  }
  return best ? [+best[0].toFixed(6), +best[1].toFixed(6)] : null;
}

/** sketch axes for a plane square to n: x along a world axis where it can be (X, else Y) */
function frameFor(n: V3, o: V3): Frame {
  const ref: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const x = unit(sub(ref, scale(n, dot(ref, n))));
  return { o, x, y: cross(n, x), n };
}

// ------------------------------------------------------------------ the decompositions
/** an extrusion along d: every face is a cap square to d or a wall along it */
function extrudeOk(infos: FaceInfo[], d: V3): number[] | null {
  const caps: number[] = [];
  for (const f of infos) {
    if (f.type === "plane") {
      if (isCap(f, d)) caps.push(dot(f.p!, d));
      else if (!isWall(f, d)) return null;
    } else if (f.type === "cylinder" || f.type === "cone") { if (!isAlong(f, d)) return null; }
    else return null;
  }
  return caps;
}

/**
 * A cone along the extrusion is a chamfer round one of its caps: the rim it starts on lies on a cap, the other on a
 * wall. Its sizes along the cap and down the wall, and a point on the sharp edge it cut away; null if it isn't one.
 */
interface ConeChamfer { lo: number; hi: number; along: number; down: number; edge: V3; capN: V3; capP: V3 }
function coneChamfer(f: Face, d: V3, levels: number[], eps: number): ConeChamfer | null {
  const rims: { c: V3; r: number; h: number }[] = [];
  for (const e of f.edges) {
    if (e.geomType !== "CIRCLE") continue;
    const ci = e.circle();
    if (ci) rims.push({ c: ci.center, r: ci.radius, h: dot(ci.center, d) });
  }
  const hs = uniq(rims.map((x) => x.h), eps * 10);
  if (hs.length !== 2) return (D("null at coneChamfer: rims"), null);
  const at = (h: number) => rims.find((x) => Math.abs(x.h - h) <= eps * 10)!;
  const capH = hs.find((h) => levels.some((l) => Math.abs(l - h) <= eps * 10));
  if (capH == null) return (D("null at coneChamfer: no cap"), null);
  const wallH = hs.find((h) => h !== capH)!;
  const cap = at(capH), wall = at(wallH);
  const along = Math.abs(wall.r - cap.r), down = Math.abs(wallH - capH);
  if (!(along > eps * 100 && down > eps * 100)) return (D("null at coneChamfer: sizes"), null);
  // the edge: the wall's radius, on the cap
  const q = f.pointOnSurface(0.5, 0.5);
  const rad = unit(sub(sub(q, cap.c), scale(d, dot(sub(q, cap.c), d))));
  const edge = add(cap.c, scale(rad, wall.r));
  // the cap faces out of the part: away from the wall side
  const capN = scale(d, capH > wallH ? 1 : -1);
  return { lo: Math.min(capH, wallH), hi: Math.max(capH, wallH), along, down, edge, capN, capP: add(cap.c, scale(rad, (cap.r + wall.r) / 2)) };
}
/** a solid of revolution round the line (o, a) */
function revolveOk(infos: FaceInfo[], o: V3, a: V3, eps: number): boolean {
  for (const f of infos) {
    if (f.type === "plane") { if (Math.abs(dot(f.n!, a)) < PAR) return false; }
    else if (f.type === "cylinder" || f.type === "cone" || f.type === "torus") { if (Math.abs(dot(f.axis!, a)) < PAR || lineDist(f.loc!, o, a) > eps) return false; }
    else if (f.type === "sphere") { if (lineDist(f.center!, o, a) > eps) return false; }
    else return false;
  }
  return true;
}

const uniq = (xs: number[], eps: number) => { const s = [...xs].sort((a, b) => a - b), out: number[] = []; for (const x of s) if (!out.length || x - out[out.length - 1] > eps) out.push(x); return out; };

const D = (...m: any[]) => { if ((globalThis as any).DBG || (globalThis as any).TREEDBG) console.log("  tree:", ...m); };

export function rebuildTree(shape: Shape, units: Units, body: string, tol = 0): Tree | null {
  SLACK = 2 * tol;
  const faces = shape.faces;
  if (!faces.length || faces.length > 400) return null;
  const infos = faces.map((f) => faceInfo(f));
  D("faces", faces.map((f) => f.geomType).join(","));
  if ((globalThis as any).TREEDBG > 1) infos.forEach((f, i) => D("  face", i, f.type, JSON.stringify({ n: f.n, axis: f.axis, loc: f.loc, c: f.center }, (k, v) => typeof v === "number" ? +v.toFixed(3) : v), "area", faces[i].area().toFixed(1)));
  if (infos.some((f) => f.type === "other")) return null;
  const size = sizeOf(shape);
  const eps = Math.max(1e-6, size * 1e-7);
  // extrusions: along a world axis first (how parts are usually drawn), then along any face's normal or axis
  const dirs: V3[] = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  for (const f of infos) { const d = f.n ?? f.axis; if (d && !dirs.some((x) => Math.abs(dot(x, d)) > PAR)) dirs.push(unit(d)); }
  let bestX: { d: V3; levels: number[] } | null = null;
  for (const d0 of dirs) {
    const caps = extrudeOk(infos, d0);
    if (!caps && ((globalThis as any).TREEDBG)) {
      const why: Record<string, number> = {}, worst: [number, number, number, number][] = [];
      infos.forEach((f, i) => {
        const ok = f.type === "plane" ? (isCap(f, d0) || isWall(f, d0)) : (f.type === "cylinder" || f.type === "cone") ? isAlong(f, d0) : false;
        if (!ok) { const k = f.type; why[k] = (why[k] ?? 0) + faces[i].area(); worst.push([faces[i].area(), i, f.n ? Math.abs(dot(f.n, d0)) : f.axis ? Math.sqrt(Math.max(0, 1 - dot(f.axis, d0) ** 2)) : NaN, f.size ?? NaN]); }
      });
      if ((globalThis as any).TREEDBG > 1) D("  worst:", worst.sort((a, b) => b[0] - a[0]).slice(0, 6).map(([a, i, c, z]) => `#${i} ${infos[i].type} area ${a.toFixed(1)} lean ${c.toExponential(2)} size ${z.toFixed(1)}`).join("; "));
      D("dir", d0.map((x) => +x.toFixed(3)).join(","), "blocked by", JSON.stringify(why, (k, v) => typeof v === "number" ? +v.toFixed(1) : v));
    } else D("dir", d0.map((x) => +x.toFixed(3)).join(","), caps ? `${caps.length} caps` : "no");
    if (!caps) continue;
    const levels = uniq(caps, eps * 10);
    if (levels.length < 2) continue;
    // the fewest layers wins; on a tie, round walls along it (a cylinder is drawn as a circle pushed up)
    if (!bestX || levels.length < bestX.levels.length) bestX = { d: d0, levels };
  }
  if (bestX) {
    const t = extrudeTree(shape, bestX.d, bestX.levels, size, units, body, faces.filter((_, i) => infos[i].type === "cone"), eps);
    if (t) return t;
  }
  // a turned part: round one axis
  const axes: [V3, V3][] = [];
  for (const f of infos) if (f.axis && f.loc && !axes.some(([o, a]) => Math.abs(dot(a, f.axis!)) > PAR && lineDist(f.loc!, o, a) <= eps)) axes.push([f.loc, unit(f.axis)]);
  for (const [o, a] of axes) if (revolveOk(infos, o, a, eps * 10)) {
    const t = revolveTree(shape, o, a, size, units, body);
    if (t) return t;
  }
  return null;
}

/**
 * A part that doesn't all run one way (a hook's arm along one axis, its mount along another; a box with a clip on
 * its side): the main body as layers along the direction most of it runs, and what that leaves over — pieces to add,
 * pieces to cut away — each as its own sketch pushed along its own direction (or spun round its own axis). Ranked by
 * how few sketches it takes; each one is checked by building it (pipeline.ts) before it's used.
 */
export function mixedTrees(shape: Shape, units: Units, body: string, limit = 3, stepTol?: number, tol = 0): Tree[] {
  SLACK = 2 * tol;
  const faces = shape.faces;
  // (every part in the test set that came apart this way has forty faces or fewer; with a hundred and more the cuts between what the sketches hold and
  // the part, side against side, took half a minute and gave nothing)
  if (!faces.length || faces.length > 100) return [];
  const infos = faces.map((f) => faceInfo(f));
  // (faces of no kind the steps make — a ball, a smooth patch — can be in the pieces left over, never the main body)
  const size = sizeOf(shape);
  const eps = Math.max(1e-6, size * 1e-7);
  const areas = faces.map((f) => f.area()), total = areas.reduce((a, b) => a + b, 0);
  const vol = shape.volume();
  // the directions most of the part runs along: the axes and every flat face's normal, by how much of the surface is a
  // cap or a wall along each (the three biggest faces' normals alone missed the way a part runs when its caps are
  // small: a profile pushed sideways)
  const all: V3[] = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  [...infos.keys()].filter((i) => infos[i].type === "plane").sort((a, b) => areas[b] - areas[a]).slice(0, 40).forEach((i) => { const n = infos[i].n!; if (!all.some((x) => Math.abs(dot(x, n)) > PAR)) all.push(unit(n)); });
  const out: Tree[] = [];
  const share = (d: V3) => infos.reduce((s, f, i) => s + ((f.type === "plane" && (isCap(f, d) || isWall(f, d))) || (f.type === "cylinder" && isAlong(f, d)) ? areas[i] : 0), 0);
  // (with faces no sketch makes, the pieces that need them cost booleans and a STEP each: only the two directions
  // most of the part runs along are tried; otherwise the best four)
  const ranked = all.map((d, k) => ({ d, k, s: share(d) })).sort((a, b) => b.s - a.s || a.k - b.k);
  // (tried in the old order — up first, then the other axes, then the part's own directions — so trees that tie on
  // sketches come out as they did: a plate with ribs two ways is the plate from above, not from its end)
  const tryDirs = ranked.slice(0, infos.some((f) => f.type === "other") ? 2 : 4).sort((a, b) => a.k - b.k).map((x) => x.d);
  for (const d of tryDirs) {
    try {
      const t = mainAndPieces(shape, faces, infos, areas, total, vol, d, size, eps, units, body, stepTol);
      if (t) { D("mixed along", d.join(","), "→", t.sketches, "sketches"); out.push(t); }
    } catch (e: any) { D("mixed along", d.join(","), "threw", e?.message ?? e); }
  }
  // (fewest sketches first; a piece brought in as a solid counts for more than a sketch)
  return out.sort((a, b) => a.sketches + 3 * (a.pieces ?? 0) - (b.sketches + 3 * (b.pieces ?? 0))).slice(0, limit);
}

function mainAndPieces(shape: Shape, faces: Face[], infos: FaceInfo[], areas: number[], total: number, vol: number, d: V3, size: number, eps: number, units: Units, body: string, stepTol?: number): Tree | null {
  // the faces that run along d (caps square to it, walls along it), and how far along d the others reach
  const caps: number[] = [], avoid: [number, number][] = [];
  let along = 0;
  infos.forEach((f, i) => {
    let ok = false;
    if (f.type === "plane") { if (isCap(f, d)) { caps.push(dot(f.p!, d)); ok = true; } else if (isWall(f, d)) ok = true; }
    else if (f.type === "cylinder") ok = isAlong(f, d);
    if (ok) { along += areas[i]; return; }
    const b = faces[i].bbox();
    let lo = Infinity, hi = -Infinity;
    for (const x of [b[0][0], b[1][0]]) for (const y of [b[0][1], b[1][1]]) for (const z of [b[0][2], b[1][2]]) { const h = dot([x, y, z], d); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    avoid.push([lo, hi]);
  });
  if (!avoid.length || along < 0.4 * total) { D("  along", d.join(","), "runs", (along / total).toFixed(2)); return null; }
  const levels = uniq(caps, eps * 10);
  if (levels.length < 2) return null;
  const main = extrudeTree(shape, d, levels, size, units, body, [], eps, { op: "new", avoid });
  if (!main?.prism) { D("  along", d.join(","), "no main"); return null; }
  // what's left: material the layers miss (to add), and material they have that the part hasn't (to cut)
  const minV = Math.max(1e-4 * vol, size * size * size * 1e-7);
  const pieces = (x: Shape) => x.solids().filter((p) => p.volume() > minV);
  const addAll = shape.cut(main.prism), cutAll = main.prism.cut(shape);
  const adds = pieces(addAll), cuts = pieces(cutAll);
  D("  along", d.join(","), "adds", adds.length, "cuts", cuts.length);
  // (what the layers hold, less what the part holds, is what's to cut less what's to add: when it isn't, a boolean gave
  // back something else — SMLib's can, without saying so — and nothing built on it would be this part)
  { const vp = main.prism.volume(), va = adds.reduce((s, x) => s + x.volume(), 0), vc = cuts.reduce((s, x) => s + x.volume(), 0);
    if (Math.abs(vp - vol - (vc - va)) > Math.max(2e-3 * vol, 4 * minV)) { D("  along", d.join(","), "the pieces don't add up: layers", vp, "part", vol, "to add", va, "to cut", vc); return null; } }
  if (adds.length + cuts.length > 8) return null;
  const feats = [...main.features];
  let sketches = main.sketches, pieceCount = 0, pieceVol = 0;
  for (const [list, op] of [[adds, "join"], [cuts, "cut"]] as const) for (const p of list) {
    const t = pieceTree(p, units, body, op);
    if (t) { feats.push(...t.features); sketches += t.sketches; continue; }
    D("  a piece to", op, "isn't one sketch pushed along or turned:", p.faces.map((f) => { const i = faceInfo(f); return `${i.type}${i.n ? "n" + i.n.map((x) => +x.toFixed(2)).join(",") : ""}${i.axis ? "a" + i.axis.map((x) => +x.toFixed(2)).join(",") : ""}`; }).join(" "), "vol", p.volume().toFixed(2));
    // part of a tree beats none: the piece as a rebuilt solid, joined on (or cut away) — while the sketches still
    // make most of the part
    pieceVol += p.volume();
    if ((globalThis as any).M2S_NOPIECES || ++pieceCount > MAX_PIECES || pieceVol > 0.5 * vol) return null;
    feats.push(...solidPiece(p, op, body, pieceCount, stepTol));
  }
  // (no sketch at all for the pieces: not "part of a tree", just the solid in parts)
  if (pieceCount && !main.sketches) return null;
  return { features: feats, kind: "layers", sketches, cuts: feats.filter((f: any) => f.type === "extrude" && f.op === "cut").length, chamfers: 0, ...(pieceCount ? { pieces: pieceCount } : {}) };
}

/** at most this many pieces of a part come in as solids rather than sketches */
const MAX_PIECES = 3;

/** a leftover piece as a rebuilt solid (its own import step, as STEP) and a Combine that joins it on or cuts it away */
function solidPiece(p: Shape, op: "join" | "cut", body: string, n: number, tol?: number): Feature[] {
  const id = fid("p");
  const data = b64(stepBytes(p, "piece"));
  return [
    // (cut from the rebuilt solid: read back at the tolerance it was stitched to, as the import is)
    { id, name: `Piece ${n}`, type: "import", format: "step", fileName: `piece-${n}.step`, data, ...(tol ? { tol } : {}) } as Feature,
    { id: fid("j"), name: op === "join" ? `Join piece ${n}` : `Cut piece ${n}`, type: "combine", target: body, tools: [id], op, keepTools: false } as Feature,
  ];
}
function b64(u8: Uint8Array): string { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); }

/** a piece added to the part or cut out of it: one direction it runs along (fewest layers), or an axis it turns round */
function pieceTree(piece: Shape, units: Units, body: string, op: "join" | "cut"): Tree | null {
  const faces = piece.faces;
  const infos = faces.map((f) => faceInfo(f));
  if (infos.some((f) => f.type === "other")) return null;
  const size = sizeOf(piece);
  const eps = Math.max(1e-6, size * 1e-7);
  const dirs: V3[] = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  for (const f of infos) { const v = f.n ?? f.axis; if (v && !dirs.some((x) => Math.abs(dot(x, v)) > PAR)) dirs.push(unit(v)); }
  let best: { d: V3; levels: number[] } | null = null;
  for (const d of dirs) {
    const caps = extrudeOk(infos, d);
    if (!caps || infos.some((f) => f.type === "cone")) continue;
    const levels = uniq(caps, eps * 10);
    if (levels.length >= 2 && (!best || levels.length < best.levels.length)) best = { d, levels };
  }
  if (best) { const t = extrudeTree(piece, best.d, best.levels, size, units, body, [], eps, { op }); if (t) return t; }
  for (const f of infos) if (f.axis && f.loc && revolveOk(infos, f.loc, unit(f.axis), eps * 10)) {
    const t = revolveTree(piece, f.loc, unit(f.axis), size, units, body, op);
    if (t) return t;
  }
  // part of a turn (a hook's curled arm): its two ends are flat faces through the axis
  for (const f of infos) if (f.axis && f.loc) {
    const t = partRevolve(piece, faces, infos, f.loc, unit(f.axis), eps * 10, units, body, op);
    if (t) return t;
  }
  return null;
}

/** a piece turned part of the way round the line (o, a): the profile sketched on one end, spun to the other */
function partRevolve(piece: Shape, faces: Face[], infos: FaceInfo[], o: V3, a: V3, eps: number, units: Units, body: string, op: "join" | "cut"): Tree | null {
  const ends: number[] = [];
  for (let i = 0; i < infos.length; i++) {
    const f = infos[i];
    if (f.type === "plane") {
      if (Math.abs(dot(f.n!, a)) > PAR) continue;
      if (Math.abs(dot(f.n!, a)) < PERP && Math.abs(dot(sub(f.p!, o), f.n!)) <= eps) { ends.push(i); continue; }
      return null;
    }
    if (f.type === "cylinder" || f.type === "cone" || f.type === "torus") { if (Math.abs(dot(f.axis!, a)) < PAR || lineDist(f.loc!, o, a) > eps) return null; continue; }
    if (f.type === "sphere") { if (lineDist(f.center!, o, a) > eps) return null; continue; }
    return null;
  }
  if (ends.length !== 2) return null;
  // which way round, and how far: from one end, through the middle of the piece, to the other
  const radial = (p: V3) => { const d = sub(p, o); return unit(sub(d, scale(a, dot(d, a)))); };
  const u1 = radial(faces[ends[0]].center), u2 = radial(faces[ends[1]].center);
  const bb = piece.bbox();
  const uc = radial(scale(add(bb[0], bb[1]), 0.5));
  const ang = (u: V3) => { let t = Math.atan2(dot(cross(u1, u), a), dot(u1, u)); if (t < 0) t += 2 * Math.PI; return t; };
  const t2 = ang(u2), tc = ang(uc);
  const forward = tc < t2;
  const x = forward ? a : scale(a, -1), sweep = forward ? t2 : 2 * Math.PI - t2;
  if (!(sweep > 1e-3 && sweep < 2 * Math.PI - 1e-3)) return null;
  const fr: Frame = { o, x, y: u1, n: cross(x, u1) };
  const s = sketchOf([regionOf(faces[ends[0]], fr)], fr, op === "cut" ? "Turned cut sketch" : "Profile sketch");
  if (!s) return null;
  const deg = +((sweep * 180) / Math.PI).toFixed(4);
  void units;
  return {
    features: [s.sk, { id: fid("r"), name: `${op === "cut" ? "Turned cut" : "Revolve"} ${+deg.toFixed(1)}°`, type: "revolve", profile: { sketch: s.sk.id, seeds: s.seeds }, axis: "X", angle: `${deg}`, op, targets: [body] } as Feature],
    kind: "revolve", sketches: 1,
  };
}

/** the sketch-and-extrude steps for a solid that's layers along d */
interface PieceOpts {
  /** "new": the part's first body; "join" / "cut": a piece added to it or taken out of it */
  op: "new" | "join" | "cut";
  /** heights along d where faces that don't run along d are: the layers are cut away from them where they can be */
  avoid?: [number, number][];
}

/**
 * A layer whose outline every other layer's outline contains (checked on the solid: that outline pushed the whole
 * height lies inside the part), and what each other layer adds to it — the sections of the part with that prism taken
 * away, a run of layers adding the same thing as one. Null when no layer's outline is in all the others, or nothing's
 * gained (every layer the same).
 */
function coreLayers(shape: Shape, layers: { lo: number; hi: number; mid: number; S: Face[] }[], outline: Region[][], fr0: Frame, d: V3, h0: number, aeps: number, tol: number):
  { base: number; extras: { lo: number; hi: number; R: Region[] }[] } | null {
  const areaOf = (rs: Region[]) => rs.reduce((a, r) => a + r.area, 0);
  const order = layers.map((_, i) => i).sort((a, b) => areaOf(outline[a]) - areaOf(outline[b]));
  const base = order[0];
  if (layers.every((_, i) => sameRegion(outline[i], outline[base], fr0, aeps, tol))) return null;
  const lo0 = layers[0].lo, hi0 = layers[layers.length - 1].hi;
  let prism: Shape | null = null, piece: Shape | null = null;
  try {
    for (const f of layers[base].S) {
      const filledFace = K.planarFace(outerOf(f.wires, fr0));
      const pf = filledFace.translate(scale(d, lo0 - layers[base].mid)).extrude(scale(d, hi0 - lo0));
      prism = prism ? prism.fuse(pf) : pf;
    }
    if (!prism) return null;
    // (inside the part: taking it away leaves exactly the part less the prism)
    piece = shape.cut(prism);
    // (volumes from triangles: the kernel's integral is slow on a big imported solid)
    const mt = Math.max(1e-3, 1e-4 * Math.max(...[0, 1, 2].map((k) => { const b = shape.bbox(); return b[1][k] - b[0][k]; })));
    const ms = measure(shape, mt), vs = ms.volume, vp = measure(prism, mt).volume, vr = measure(piece, mt).volume;
    if (!(Math.abs(vs - vp - vr) <= Math.max(2e-4 * vs, 2 * mt * ms.area, 1e-3))) return null;
    const extras: { lo: number; hi: number; R: Region[] }[] = [];
    const size = Math.max(...[0, 1, 2].map((k) => { const b = shape.bbox(); return b[1][k] - b[0][k]; })) * 2;
    for (const l of layers) {
      const S = section(piece, scale(d, l.mid), d, fr0.x, size).filter((f) => f.area() > aeps);
      if (!S.length) continue;
      const R = filled(S, fr0);
      const prev = extras[extras.length - 1];
      if (prev && Math.abs(prev.hi - l.lo) < 1e-9 && sameRegion(prev.R, R, fr0, aeps, tol)) { prev.hi = l.hi; continue; }
      extras.push({ lo: l.lo, hi: l.hi, R });
    }
    void h0;
    return extras.length ? { base, extras } : null;
  } catch { return null; }
  finally { prism?.delete(); piece?.delete(); }
}

function extrudeTree(shape: Shape, d: V3, levels: number[], size: number, units: Units, body: string, cones: Face[], eps: number, po: PieceOpts = { op: "new" }): (Tree & { prism?: Shape }) | null {
  // chamfers round the caps: the layers are cut where the walls run straight, below or above them
  const chamfers: ConeChamfer[] = [];
  for (const f of cones) { const c = coneChamfer(f, d, levels, eps); if (!c) return (D("null at extrudeTree: chamfer"), null); chamfers.push(c); }
  if (chamfers.length && po.op !== "new") return null;
  const avoid: [number, number][] = [...chamfers.map((c) => [c.lo, c.hi] as [number, number]), ...(po.avoid ?? [])];
  const inAvoid = (m: number) => avoid.some(([a, b]) => m > a + eps && m < b - eps);
  const sectionAt = (lo: number, hi: number) => {
    // the middle of the longest stretch of the layer that no chamfer (or other face across it) reaches into
    const cuts = [lo, hi, ...avoid.flat().filter((h) => h > lo && h < hi)].sort((a, b) => a - b);
    let best = [lo, hi];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i], b = cuts[i + 1], m = (a + b) / 2;
      if (inAvoid(m)) continue;
      if (b - a > best[1] - best[0] || inAvoid((best[0] + best[1]) / 2)) best = [a, b];
    }
    return (best[0] + best[1]) / 2;
  };
  const aeps = Math.max(1e-6, size * size * 1e-8);
  const tol = Math.max(1e-6, size * 1e-6);
  // each layer's cross-section (seen from the bottom plane's sketch axes, so layers compare)
  const base: V3 = scale(d, levels[0]);
  const fr0 = frameFor(d, base);
  const layers: { lo: number; hi: number; mid: number; S: Face[]; R: Region[] }[] = [];
  // every level's section first, then their corners set on the solid's own walls and on each other (`trueSections`)
  const cutAt: { mid: number; S: Face[] }[] = [];
  for (let i = 0; i + 1 < levels.length; i++) {
    const mid = sectionAt(levels[i], levels[i + 1]);
    const S = section(shape, scale(d, mid), d, fr0.x, size).filter((f) => f.area() > aeps);
    if (!S.length) return (D("null at extrudeTree: no section"), null);
    cutAt.push({ mid, S });
  }
  const trued = trueSections(cutAt.map((c) => c.S), fr0, shape, d);
  for (let i = 0; i + 1 < levels.length; i++) {
    const mid = cutAt[i].mid, S = trued[i];
    const R = S.map((f) => regionOf(f, fr0));
    // the same section as the layer below: one taller layer
    const prev = layers[layers.length - 1];
    if (prev && sameRegion(prev.R, R, fr0, aeps, tol)) { prev.hi = levels[i + 1]; continue; }
    layers.push({ lo: levels[i], hi: levels[i + 1], mid, S, R });
  }
  if (!layers.length) return (D("null at extrudeTree: no layers"), null);
  // outlines (each layer filled in) and what's cut out of them (pockets, holes, the inside of a box)
  const outline = layers.map((l) => filled(l.S, fr0));
  const voids = layers.map((l) => holesIn(l.S, fr0, aeps));
  const feats: Feature[] = [];
  let sketches = 0;
  const frameAt = (h: number): Frame => ({ ...fr0, o: add(fr0.o, scale(d, h - levels[0])) });
  // 1. the outline, layer on layer: one extrusion for each run of the same outline — or, when one layer's outline lies
  // inside every other's (a plate with a rib across its middle, a block with a boss on one end), that outline pushed the
  // whole way and only what the others add to it as bosses: how it was drawn, in fewer, simpler sketches
  let first = true;
  // (only when it's fewer sketches than layer on layer: a boss beside the core on the same level is a join SMLib can
  // fail once the core's outline is changed to overlap it, where layers stacked only touch)
  let runs = 0;
  for (let i = 0; i < layers.length; i++) if (i === 0 || !sameRegion(outline[i], outline[i - 1], fr0, aeps, tol)) runs++;
  const core0 = po.op === "new" && layers.length >= 2 ? coreLayers(shape, layers, outline, fr0, d, levels[0], aeps, tol) : null;
  const core = core0 && 1 + core0.extras.length < runs ? core0 : null;
  if (core) {
    const lo0 = layers[0].lo, hi0 = layers[layers.length - 1].hi;
    const s0 = sketchOf(outline[core.base], frameAt(lo0), "Base sketch");
    if (s0) {
      feats.push(s0.sk);
      feats.push({ id: body, name: `Extrude ${fmt(hi0 - lo0, units)}`, type: "extrude", profile: { sketch: s0.sk.id, seeds: s0.seeds }, mode: "one", distance: lenExpr(hi0 - lo0, units), distance2: "0", taper: "0", op: "new", targets: [] } as Feature);
      sketches++;
      let okAll = true;
      for (const x of core.extras) {
        const s1 = sketchOf(x.R, frameAt(x.lo), "Boss sketch");
        if (!s1) { okAll = false; break; }
        feats.push(s1.sk);
        feats.push({ id: fid("x"), name: `Boss ${fmt(x.hi - x.lo, units)}`, type: "extrude", profile: { sketch: s1.sk.id, seeds: s1.seeds }, mode: "one", distance: lenExpr(x.hi - x.lo, units), distance2: "0", taper: "0", op: "join", targets: [body] } as Feature);
        sketches++;
      }
      if (okAll) first = false; else { feats.length = 0; sketches = 0; }
    }
  }
  for (let i = 0, layered = !core || first; layered && i < layers.length;) {
    let j = i;
    while (j + 1 < layers.length && sameRegion(outline[j + 1], outline[i], fr0, aeps, tol)) j++;
    const lo = layers[i].lo, hi = layers[j].hi;
    const fr = frameAt(lo);
    const isNew = first && po.op === "new";
    const what = po.op === "cut" ? "Cut" : isNew ? "Extrude" : "Boss";
    const s = sketchOf(outline[i], fr, po.op === "cut" ? "Cut sketch" : isNew ? "Base sketch" : "Boss sketch");
    if (!s) return (D("null at extrudeTree: outline sketch"), null);
    sketches++;
    feats.push(s.sk);
    feats.push({
      id: isNew ? body : fid("x"), name: `${what} ${fmt(hi - lo, units)}`, type: "extrude", profile: { sketch: s.sk.id, seeds: s.seeds },
      mode: "one", distance: lenExpr(hi - lo, units), distance2: "0", taper: "0", op: isNew ? "new" : po.op === "cut" ? "cut" : "join", targets: isNew ? [] : [body],
    } as Feature);
    first = false;
    i = j + 1;
  }
  // 2. what's cut out: each void, as far up and down as it runs unchanged, cut from the face it opens onto
  if (po.op === "cut" && voids.some((v) => v.length)) return null;
  const done = voids.map((v) => v.map(() => false));
  const top = layers[layers.length - 1].hi, bottom = layers[0].lo;
  // (openings that run the same span from the same face are one sketch and one cut — a plate's 48 slots, a grid of
  // holes — as they'd be drawn)
  const spans = new Map<string, { lo: number; hi: number; fromTop: boolean; R: Region[] }>();
  for (let i = 0; i < layers.length; i++) for (let k = 0; k < voids[i].length; k++) {
    if (done[i][k]) continue;
    const v = voids[i][k];
    let j = i;
    done[i][k] = true;
    for (; j + 1 < layers.length; j++) {
      const nk = voids[j + 1].findIndex((w, q) => !done[j + 1][q] && sameRegion([w], [v], fr0, aeps, tol));
      if (nk < 0) break;
      done[j + 1][nk] = true;
    }
    const lo = layers[i].lo, hi = layers[j].hi;
    // a pocket opening at the top is sketched there and cut down; otherwise from its floor up
    const fromTop = hi >= top - 1e-9 || lo > bottom + 1e-9;
    const key = `${i}|${j}|${fromTop}`;
    const g = spans.get(key);
    if (g) g.R.push(v); else spans.set(key, { lo, hi, fromTop, R: [v] });
  }
  for (const { lo, hi, fromTop, R } of spans.values()) {
    const h0 = fromTop ? hi : lo;
    const s = sketchOf(R, frameAt(h0), "Pocket sketch");
    if (!s) return (D("null at extrudeTree: pocket sketch"), null);
    sketches++;
    feats.push(s.sk);
    const through = hi >= top - 1e-9 && lo <= bottom + 1e-9;
    feats.push({
      id: fid("c"), name: `${through ? "Cut through" : "Pocket"} ${fmt(hi - lo, units)}${through ? "" : " deep"}`,
      type: "extrude", profile: { sketch: s.sk.id, seeds: s.seeds }, mode: "one", distance: lenExpr(hi - lo, units), distance2: "0", taper: "0",
      ...(fromTop ? { flip: true } : {}), op: "cut", targets: [body],
    } as Feature);
  }
  // 3. the chamfers round the caps, one step per size
  const groups = new Map<string, ConeChamfer[]>();
  for (const c of chamfers) { const k = `${c.along.toFixed(3)}|${c.down.toFixed(3)}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(c); }
  for (const g of groups.values()) {
    const c0 = g[0], equal = Math.abs(c0.along - c0.down) <= Math.max(1e-3, 0.01 * c0.along);
    feats.push({
      id: fid("h"), name: `Chamfer ${fmt(c0.along, units)}${equal ? "" : ` – ${fmt(c0.down, units)}`}`, type: "chamfer", edges: g.map((c) => ({ body, p: c.edge as Vec3 })), faces: [], bodies: [], pickMode: "edges",
      distance: lenExpr(c0.along, units), ...(equal ? {} : { unequal: true, distance2: lenExpr(c0.down, units), face: { body, p: c0.capP as Vec3, n: c0.capN as Vec3 } }),
    } as unknown as Feature);
  }
  // (the solid these layers make, for what's left over when the part doesn't all run along d)
  let prism: Shape | undefined;
  if (po.avoid?.length) {
    for (const l of layers) for (const f of l.S) {
      const pf = f.translate(scale(d, l.lo - l.mid)).extrude(scale(d, l.hi - l.lo));
      prism = prism ? prism.fuse(pf) : pf;
    }
  }
  return { features: feats, kind: sketches > 1 ? "layers" : "extrude", sketches, cuts: feats.filter((f: any) => f.type === "extrude" && f.op === "cut").length, chamfers: chamfers.length, prism };
}

/** a profile sketch through the axis, spun round it */
function revolveTree(shape: Shape, o: V3, a: V3, size: number, units: Units, body: string, op: "new" | "join" | "cut" = "new"): Tree | null {
  // the sketch plane holds the axis (its x direction) and a direction square to it
  const ref: V3 = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const y = unit(sub(ref, scale(a, dot(ref, a))));
  const n = cross(a, y);
  const fr: Frame = { o, x: a, y, n };
  const S = section(shape, o, n, a, size, true).filter((f) => f.area() > size * size * 1e-8);
  if (!S.length) return (D("null at revolveTree: no section"), null);
  const s = sketchOf(S.map((f) => regionOf(f, fr)), fr, "Profile sketch");
  if (!s) return (D("null at revolveTree: sketch"), null);
  void units;
  return {
    features: [s.sk, { id: op === "new" ? body : fid("r"), name: op === "cut" ? "Turned cut" : "Revolve", type: "revolve", profile: { sketch: s.sk.id, seeds: s.seeds }, axis: "X", angle: "360", op, targets: op === "new" ? [] : [body] } as Feature],
    kind: "revolve", sketches: 1,
  };
}

// ------------------------------------------------------------------ defined sketches
/**
 * The tree's sketches fully defined (see core/define.ts): their constraints and round-number dimensions, the origin
 * moved somewhere meaningful (the profile seeds and the sketch's plane move with it; along its x axis only for a sketch
 * something is revolved round). A sketch that won't define cleanly stays as it was drawn. Returns the new features and
 * how far it got (sketches fully fixed, dimensions added).
 */
export function defineTree(features: Feature[], units: Units, tol: number): { features: Feature[]; defined: number; sketches: number; dimensions: number } {
  const out = JSON.parse(JSON.stringify(features)) as Feature[];
  let defined = 0, sketches = 0, dimensions = 0;
  // sketches drawn in one frame (a part's layers: the same axes and in-plane origin, at different heights) share one
  // origin and one rounding, so an edge two layers share is still shared once they're rounded
  const frameKey = (f: SketchFeature) => {
    const pl = f.plane, n = pl.normal as V3, o = pl.origin as V3, inPlane = sub(o, scale(n, dot(o, n)));
    return [...n, ...(pl.xDir as V3), ...inPlane].map((v) => (Math.abs(v) < 1e-9 ? 0 : v).toFixed(6)).join(",");
  };
  const groups = new Map<string, SketchFeature[]>();
  for (const f of out) if (f.type === "sketch") (groups.get(frameKey(f)) ?? groups.set(frameKey(f), []).get(frameKey(f))!).push(f);
  for (const group of groups.values()) {
    const revolved = group.some((f) => out.some((g) => g.type === "revolve" && (g as any).profile?.sketch === f.id));
    const free = revolved ? "x" : "xy";
    const shift = originFor(group[0], free, Math.max(tol, 1e-5));
    for (const f of group) {
      sketches++;
      const users = out.filter((g) => (g as any).profile?.sketch === f.id);
      const r = defineSketch(f, { units, tol, originFree: free, shift, snap: true });
      if (!r) { D("sketch", f.name, "wouldn't define"); continue; }
      const [sx, sy] = r.shift;
      if (sx || sy) {
        const pl = f.plane, x = pl.xDir as V3, n = pl.normal as V3, y = cross(n, x);
        r.sk.plane = { ...pl, origin: add(add(pl.origin as V3, scale(x, sx)), scale(y, sy)) as Vec3 };
        for (const g of users) { const p = (g as any).profile; p.seeds = p.seeds.map((s: [number, number]) => [+(s[0] - sx).toFixed(6), +(s[1] - sy).toFixed(6)]); }
      }
      // (system geometry is added by the sketcher itself: leave the stored sketch as plain as it came)
      r.sk.points = r.sk.points.filter((p) => !isSystem(p.id));
      r.sk.entities = r.sk.entities.filter((e) => !isSystem(e.id));
      Object.assign(f, r.sk);
      if (r.dof === 0) defined++;
      dimensions += r.dimensions;
    }
  }
  return { features: out, defined, sketches, dimensions };
}
