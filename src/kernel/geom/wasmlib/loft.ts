// Loft sections matched up before SMLib skins them, as OpenCascade's ThruSections does.
//
// SMLib's skin joins each section's curves into one B-spline, every curve keeping its own parameter span, and skins
// through them from wherever each loop happens to start. So which point of one section meets which of the next is
// left to chance: a rectangle lofted to a circle comes out twisted. Here every section is cut into the same number of
// matched pieces and rebuilt as one closed curve, piece j spanning parameters [j, j + 1] in every section:
//
//   - the same number of corners everywhere (a square to a hexagon's not, a square to a smaller square's is): corner
//     meets corner, each section turned to the start that keeps them closest round its centre
//   - otherwise, each section is cut where rays from its centre through every section's corners cross it (OpenCascade's
//     "polar" method: a rectangle's corners land on the circle at their own angles), when every section is seen whole
//     from its centre; failing that, at the same fractions of the way round
//
// and each section winds the same way round the direction the loft runs. Lines and arcs (of circles or ellipses) stay
// exact; other curves are followed by cubic pieces through points and tangents along them.
import type { V3 } from "../api";

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scl = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const nrm = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const TAU = 2 * Math.PI;
const wrap = (a: number) => ((a % TAU) + TAU) % TAU;

/** one curve of a section, by a parameter s from 0 to 1 (lines by length, conics by angle, other curves by length) */
export type Seg =
  | { kind: "line"; a: V3; b: V3 }
  /** c + X cos t + Y sin t, t from t0 to t1 (X, Y the half-axes: equal and square for a circle) */
  | { kind: "conic"; c: V3; X: V3; Y: V3; t0: number; t1: number }
  /** any other curve: its point and its derivative (along s) */
  | { kind: "free"; at: (s: number) => V3; d: (s: number) => V3; length: number };

export const segAt = (g: Seg, s: number): V3 => {
  if (g.kind === "line") return add(g.a, scl(sub(g.b, g.a), s));
  if (g.kind === "conic") { const t = g.t0 + (g.t1 - g.t0) * s; return add(g.c, add(scl(g.X, Math.cos(t)), scl(g.Y, Math.sin(t)))); }
  return g.at(s);
};
export const reversed = (g: Seg): Seg =>
  g.kind === "line" ? { kind: "line", a: g.b, b: g.a }
  : g.kind === "conic" ? { ...g, t0: g.t1, t1: g.t0 }
  : { kind: "free", at: (s) => g.at(1 - s), d: (s) => scl(g.d(1 - s), -1), length: g.length };
const segLength = (g: Seg) => g.kind === "line" ? len(sub(g.b, g.a)) : g.kind === "free" ? g.length : polyLen(g);
function polyLen(g: Seg) { let l = 0, p = segAt(g, 0); for (let i = 1; i <= 64; i++) { const q = segAt(g, i / 64); l += len(sub(q, p)); p = q; } return l; }
/** how finely a curve is followed to find where rays cross it */
const steps = (g: Seg) => g.kind === "line" ? 1 : g.kind === "conic" ? Math.max(8, Math.ceil(Math.abs(g.t1 - g.t0) / TAU * 128)) : 64;

/** a stretch of one curve */
export interface Range { seg: Seg; s0: number; s1: number }
/** where on a section: curve k, at s */
interface Loc { k: number; s: number }

interface Sec {
  segs: Seg[];
  /** sample points round the loop and where they are (the loop's end, back at the start, last) */
  pts: V3[]; at: Loc[];
  c: V3; n: V3; u: V3; v: V3;
}

function sample(segs: Seg[]): { pts: V3[]; at: Loc[] } {
  const pts: V3[] = [], at: Loc[] = [];
  segs.forEach((g, k) => { const m = steps(g); for (let i = 0; i < m; i++) { pts.push(segAt(g, i / m)); at.push({ k, s: i / m }); } });
  pts.push(pts[0]); at.push({ k: segs.length - 1, s: 1 });
  return { pts, at };
}
/** the loop's normal (by its winding) and its centre of area */
function plane(pts: V3[]): { n: V3; c: V3 } {
  let N: V3 = [0, 0, 0];
  const o = pts[0];
  for (let i = 0; i + 1 < pts.length; i++) N = add(N, cross(sub(pts[i], o), sub(pts[i + 1], o)));
  const area = len(N) / 2;
  if (area < 1e-12) { const m = scl(pts.slice(0, -1).reduce(add, [0, 0, 0] as V3), 1 / (pts.length - 1)); return { n: [0, 0, 1], c: m }; }
  const n = nrm(N);
  // centroid of the fan of triangles from the first point, each weighted by its (signed) area along n
  let C: V3 = [0, 0, 0], A = 0;
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = dot(cross(sub(pts[i], o), sub(pts[i + 1], o)), n) / 2;
    C = add(C, scl(add(o, add(pts[i], pts[i + 1])), a / 3)); A += a;
  }
  return { n, c: scl(C, 1 / A) };
}
const angleOf = (S: Sec, p: V3) => { const q = sub(p, S.c); return Math.atan2(dot(q, S.v), dot(q, S.u)); };

/** the loop's sample angles round its centre, unwrapped; null if it isn't seen whole from there (doubles back) */
function polar(S: Sec): number[] | null {
  const a = [angleOf(S, S.pts[0])];
  for (let i = 1; i < S.pts.length; i++) {
    let d = angleOf(S, S.pts[i]) - angleOf(S, S.pts[i - 1]);
    if (d > Math.PI) d -= TAU; else if (d < -Math.PI) d += TAU;
    if (d <= 1e-12) return null;
    a.push(a[i - 1] + d);
  }
  return Math.abs(a[a.length - 1] - a[0] - TAU) < 1e-6 ? a : null;
}

/** where a ray from the centre at angle α crosses a section seen whole from there */
function rayCut(S: Sec, phi: number[], alpha: number): Loc {
  const target = phi[0] + wrap(alpha - phi[0]);
  let i = 0;
  while (i + 2 < phi.length && phi[i + 1] <= target) i++;
  const A = S.at[i], k = A.k, g = S.segs[k];
  let lo = A.s, hi = S.at[i + 1].k === k ? S.at[i + 1].s : 1;
  const ang = (s: number) => { let x = angleOf(S, segAt(g, s)); while (x < phi[i] - Math.PI) x += TAU; while (x > phi[i] + Math.PI) x -= TAU; return x; };
  for (let it = 0; it < 60; it++) { const m = (lo + hi) / 2; if (ang(m) < target) lo = m; else hi = m; }
  return snap(S, { k, s: (lo + hi) / 2 });
}
/** a cut at a curve's end is at the next one's start */
function snap(S: Sec, l: Loc): Loc {
  if (l.s > 1 - 1e-7) return { k: (l.k + 1) % S.segs.length, s: 0 };
  if (l.s < 1e-7) return { k: l.k, s: 0 };
  return l;
}

/** the stretches between consecutive cuts (each cut a curve start or inside a curve), in order round the loop */
function between(S: Sec, cuts: Loc[]): Range[][] {
  const n = S.segs.length;
  return cuts.map((a, j) => {
    const b = cuts[(j + 1) % cuts.length];
    const out: Range[] = [];
    // round the loop from a to b — a whole lap when there's just one cut
    let k = a.k, s = a.s, first = true;
    for (let guard = 0; guard <= n + 1; guard++) {
      if (k === b.k && b.s > s && !(first && cuts.length === 1)) { out.push({ seg: S.segs[k], s0: s, s1: b.s }); break; }
      out.push({ seg: S.segs[k], s0: s, s1: 1 });
      k = (k + 1) % n; s = 0; first = false;
      if (k === b.k && b.s === 0) break;
    }
    const rs = out.filter((r) => r.s1 - r.s0 > 1e-12);
    // across a closed conic's own start (a circle's seam): one arc, so it's paced as the pieces opposite it are
    if (rs.length === 2 && rs[0].seg === rs[1].seg && rs[0].s1 === 1 && rs[1].s0 === 0 && rs[0].seg.kind === "conic") {
      const g = rs[0].seg, T = g.t1 - g.t0;
      if (Math.abs(Math.abs(T) - TAU) < 1e-9) return [{ seg: { ...g, t0: g.t0 + T * rs[0].s0, t1: g.t0 + T * (1 + rs[1].s1) }, s0: 0, s1: 1 }];
    }
    return rs;
  });
}

/**
 * Each section's matched pieces (the same number in each), or null when the sections already match as they are
 * (copies of one outline turned, moved and scaled: the twisted extrusions and herringbone gears skin them as given).
 */
export function matchSections(input: Seg[][]): Range[][][] | null {
  // a lone closed curve's start is no corner; where curves meet is
  const secs: Sec[] = input.map((segs) => ({ segs, ...sample(segs), c: [0, 0, 0], n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] }));
  for (const S of secs) Object.assign(S, plane(S.pts));
  // each wound the same way round the direction the loft runs (anticlockwise looking back along it)
  let flipped = false;
  secs.forEach((S, i) => {
    const d = i + 1 < secs.length ? sub(secs[i + 1].c, S.c) : sub(S.c, secs[i - 1].c);
    const dir = len(d) > 1e-9 ? d : secs[0].n;
    if (dot(S.n, dir) < 0) {
      S.segs = S.segs.slice().reverse().map(reversed);
      Object.assign(S, sample(S.segs));
      S.n = scl(S.n, -1);
      flipped = true;
    }
  });
  // the same direction across, carried from section to section, to measure angles from
  secs.forEach((S, i) => {
    const prev = i ? secs[i - 1].u : (Math.abs(S.n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]) as V3;
    S.u = nrm(sub(prev, scl(S.n, dot(prev, S.n))));
    S.v = cross(S.n, S.u);
  });
  const corners = secs.map((S) => S.segs.length > 1 ? S.segs.map((_, k) => ({ k, s: 0 })) : []);
  const m = corners[0].length;

  if (m > 0 && corners.every((c) => c.length === m)) {
    // corner to corner: each section started at the corner that keeps them closest (round the centre) to the last's
    let shifted = false;
    for (let i = 1; i < secs.length; i++) {
      const S = secs[i], P = secs[i - 1];
      const a = S.segs.map((g) => angleOf(S, segAt(g, 0))), b = P.segs.map((g) => angleOf(P, segAt(g, 0)));
      let best = 0, bestCost = Infinity;
      for (let sh = 0; sh < m; sh++) {
        let cost = 0;
        for (let j = 0; j < m; j++) { const d = Math.abs(wrap(a[(j + sh) % m] - b[j] + Math.PI) - Math.PI); cost += d; }
        if (cost < bestCost - 1e-9) { bestCost = cost; best = sh; }
      }
      if (best) { S.segs = [...S.segs.slice(best), ...S.segs.slice(0, best)]; Object.assign(S, sample(S.segs)); shifted = true; }
    }
    // copies of one outline (the same kinds of curve, in proportion) need nothing done
    const L = secs.map((S) => S.segs.map(segLength)), tot = L.map((l) => l.reduce((x, y) => x + y, 0));
    const alike = secs.every((S, i) => S.segs.every((g, k) => g.kind === secs[0].segs[k].kind && Math.abs(L[i][k] / tot[i] - L[0][k] / tot[0]) < 1e-6));
    if (!shifted && !flipped && alike) return null;
    return secs.map((S) => S.segs.map((g) => [{ seg: g, s0: 0, s1: 1 }]));
  }

  const phis = secs.map(polar);
  if (phis.every((p) => p)) {
    // OpenCascade's polar method: every section cut on the rays through every section's corners
    const angles: number[] = [];
    secs.forEach((S, i) => { for (const l of corners[i]) angles.push(wrap(angleOf(S, segAt(S.segs[l.k], 0)))); });
    if (!angles.length) angles.push(0);
    angles.sort((x, y) => x - y);
    const A = angles.filter((a, i) => !i || a - angles[i - 1] > 1e-9);
    if (A.length > 1 && TAU - A[A.length - 1] + A[0] <= 1e-9) A.pop();
    return secs.map((S, i) => between(S, A.map((a) => rayCut(S, phis[i]!, a))));
  }

  // a section that doubles back on itself round its centre: cut at the same fractions of the way round instead,
  // each started at the corner (or point) nearest, round the centre, to where the first section starts
  const lens = secs.map((S) => { const c = [0]; for (let i = 1; i < S.pts.length; i++) c.push(c[i - 1] + len(sub(S.pts[i], S.pts[i - 1]))); return c; });
  const start = secs.map((S, i) => {
    if (!i) return 0;
    const want = angleOf(secs[0], secs[0].pts[0]);
    const cand = corners[i].length ? corners[i].map((l) => S.at.findIndex((x) => x.k === l.k && x.s === 0)) : S.pts.slice(0, -1).map((_, j) => j);
    let best = cand[0], bd = Infinity;
    for (const j of cand) { const d = Math.abs(wrap(angleOf(S, S.pts[j]) - want + Math.PI) - Math.PI); if (d < bd) { bd = d; best = j; } }
    return best;
  });
  const frac = (i: number, j: number) => { const c = lens[i], T = c[c.length - 1]; return wrap((c[j] - c[start[i]]) / T * TAU) / TAU; };
  const F: number[] = [0];
  secs.forEach((S, i) => { for (const l of corners[i]) F.push(frac(i, S.at.findIndex((x) => x.k === l.k && x.s === 0))); });
  F.sort((x, y) => x - y);
  const U = F.filter((f, i) => (!i || f - F[i - 1] > 1e-9) && f < 1 - 1e-9);
  return secs.map((S, i) => {
    const c = lens[i], T = c[c.length - 1];
    const cuts = U.map((f) => {
      const want = c[start[i]] + f * T, at = want > T ? want - T : want;
      let j = 0;
      while (j + 2 < c.length && c[j + 1] <= at) j++;
      const a = S.at[j], b = S.at[j + 1], t = (at - c[j]) / ((c[j + 1] - c[j]) || 1);
      const s1 = b.k === a.k ? b.s : 1;
      return snap(S, { k: a.k, s: a.s + (s1 - a.s) * t });
    });
    return between(S, cuts);
  });
}

/** one closed curve through matched pieces: rational cubic, piece j over parameters [j, j + 1], corners kept sharp */
export function sectionCurve(pieces: Range[][]): { pts: V3[]; weights: number[]; knots: number[]; mults: number[] } {
  const H: [number, number, number, number][] = [];   // homogeneous control points (x w, y w, z w, w)
  const knots = [0];
  const put = (q: [V3, number][]) => {
    for (let i = H.length ? 1 : 0; i < 4; i++) { const [p, w] = q[i]; H.push([p[0] * w, p[1] * w, p[2] * w, w]); }
  };
  pieces.forEach((piece, j) => {
    // a piece over several curves: each its share of [j, j + 1] by length
    const ls = piece.map((r) => segLength(r.seg) * (r.s1 - r.s0) || 1e-12), lt = ls.reduce((x, y) => x + y, 0);
    let acc = 0;
    piece.forEach((r, ri) => {
      const a = j + acc / lt, b = ri === piece.length - 1 ? j + 1 : j + (acc + ls[ri]) / lt, g = r.seg;
      acc += ls[ri];
      const n = g.kind === "line" ? 1
        : g.kind === "conic" ? Math.max(1, Math.ceil(Math.abs((g.t1 - g.t0) * (r.s1 - r.s0)) / (Math.PI / 2) - 1e-9))
        : Math.max(2, Math.ceil(24 * (r.s1 - r.s0)));
      for (let q = 0; q < n; q++) {
        const s0 = r.s0 + (r.s1 - r.s0) * q / n, s1 = r.s0 + (r.s1 - r.s0) * (q + 1) / n;
        if (g.kind === "line") {
          put([0, 1, 2, 3].map((k) => [segAt(g, s0 + (s1 - s0) * k / 3), 1]));
        } else if (g.kind === "conic") {
          // the exact rational quadratic arc, raised to cubic
          const t0 = g.t0 + (g.t1 - g.t0) * s0, t1 = g.t0 + (g.t1 - g.t0) * s1, h = (t1 - t0) / 2, w = Math.cos(h);
          const P0 = segAt(g, s0), P2 = segAt(g, s1), m = (t0 + t1) / 2;
          const P1 = add(g.c, scl(add(scl(g.X, Math.cos(m)), scl(g.Y, Math.sin(m))), 1 / w));
          const w1 = (1 + 2 * w) / 3;
          const Q1 = scl(add(P0, scl(P1, 2 * w)), 1 / 3 / w1), Q2 = scl(add(scl(P1, 2 * w), P2), 1 / 3 / w1);
          put([[P0, 1], [Q1, w1], [Q2, w1], [P2, 1]]);
        } else {
          // a cubic matching the curve's ends and tangents
          const P0 = g.at(s0), P3 = g.at(s1), d0 = scl(g.d(s0), (s1 - s0) / 3), d3 = scl(g.d(s1), (s1 - s0) / 3);
          put([[P0, 1], [add(P0, d0), 1], [sub(P3, d3), 1], [P3, 1]]);
        }
        knots.push(a + (b - a) * (q + 1) / n);
      }
    });
  });
  // closed exactly
  H[H.length - 1] = H[0].slice() as [number, number, number, number];
  const pts = H.map(([x, y, z, w]) => [x / w, y / w, z / w] as V3), weights = H.map((h) => h[3]);
  const mults = knots.map((_, i) => i === 0 || i === knots.length - 1 ? 4 : 3);
  return { pts, weights, knots, mults };
}
