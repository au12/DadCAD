// A Hole step's repeats (roadmap B9): each placed hole copied in a row, a grid or a ring, the counts and steps values
// you can edit — and the arrangement found back from a list of positions (a mesh import's holes come back as one hole
// and a count, not six loose points).
import type { HoleFeature } from "./types";

type P = [number, number];

/** every hole's position (plane coordinates): the placed ones, each with its repeats (`N` reads counts and degrees, unitless) */
export function holePositions(f: Pick<HoleFeature, "points" | "pattern" | "patCount" | "patCount2" | "patDx" | "patDy" | "patCx" | "patCy" | "patAngle">, E: (x: string) => number, N: (x: string) => number = E): P[] {
  const base = f.points.map(([x, y]) => [E(x), E(y)] as P);
  if (!f.pattern) return base;
  const n = Math.max(1, Math.min(500, Math.round(N(f.patCount ?? "1"))));
  const out: P[] = [];
  if (f.pattern === "row" || f.pattern === "grid") {
    const m = f.pattern === "grid" ? Math.max(1, Math.min(500, Math.round(N(f.patCount2 ?? "1")))) : 1;
    const dx = E(f.patDx ?? "0"), dy = E(f.patDy ?? "0");
    if (n * m * base.length > 2000) throw new Error("That's over 2,000 holes — fewer, please");
    for (const [x, y] of base) for (let j = 0; j < m; j++) for (let i = 0; i < n; i++)
      out.push(f.pattern === "row" ? [x + i * dx, y + i * dy] : [x + i * dx, y + j * dy]);
  } else {
    const cx = E(f.patCx ?? "0"), cy = E(f.patCy ?? "0"), tot = N(f.patAngle ?? "360");
    // (all the way round: n equal steps; part of the way: n holes from the first to the last)
    const step = ((Math.abs(Math.abs(tot) - 360) < 1e-9 ? tot / n : n > 1 ? tot / (n - 1) : 0) * Math.PI) / 180;
    for (const [x, y] of base) for (let i = 0; i < n; i++) {
      const c = Math.cos(i * step), s = Math.sin(i * step), u = x - cx, v = y - cy;
      out.push([cx + u * c - v * s, cy + u * s + v * c]);
    }
  }
  // (a repeat that lands on another hole is one hole)
  const kept: P[] = [];
  for (const p of out) if (!kept.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-6)) kept.push(p);
  return kept;
}

export interface FoundPattern { pattern: "row" | "grid" | "ring"; first: P; count: number; count2?: number; dx?: number; dy?: number; cx?: number; cy?: number; angle?: number }

/**
 * Positions read as a row, a grid or a ring when they are one — equal steps within `tol` — so the import can hand back
 * one hole and its count. A grid is square to the plane's axes (as the Hole tool draws it); null when it's none.
 */
export function findPattern(pts: P[], tol: number): FoundPattern | null {
  const n = pts.length;
  if (n < 2) return null;
  const near = (a: number, b: number) => Math.abs(a - b) <= tol;
  // grid: the distinct x's and y's, each evenly spaced, every combination there
  const uniq = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b), o: number[] = []; for (const x of s) if (!o.length || !near(o[o.length - 1], x)) o.push(x); return o; };
  const even = (xs: number[]) => xs.length < 2 || xs.every((x, i) => i === 0 || near(x - xs[i - 1], xs[1] - xs[0]));
  const ux = uniq(pts.map((p) => p[0])), uy = uniq(pts.map((p) => p[1]));
  if (ux.length * uy.length === n && ux.length > 1 && uy.length > 1 && even(ux) && even(uy) && ux.every((x) => uy.every((y) => pts.some((p) => near(p[0], x) && near(p[1], y)))))
    return { pattern: "grid", first: [ux[0], uy[0]], count: ux.length, count2: uy.length, dx: ux[1] - ux[0], dy: uy[1] - uy[0] };
  // row: on one line, equal steps
  {
    const o = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const dx = o[1][0] - o[0][0], dy = o[1][1] - o[0][1];
    if (Math.hypot(dx, dy) > tol && o.every((p, i) => near(p[0], o[0][0] + i * dx) && near(p[1], o[0][1] + i * dy)))
      return { pattern: "row", first: o[0], count: n, dx, dy };
  }
  // ring: three or more, the same distance from their middle, at equal angles all the way round
  if (n >= 3) {
    const cx = pts.reduce((a, p) => a + p[0], 0) / n, cy = pts.reduce((a, p) => a + p[1], 0) / n;
    const r = Math.hypot(pts[0][0] - cx, pts[0][1] - cy);
    if (r > tol && pts.every((p) => near(Math.hypot(p[0] - cx, p[1] - cy), r))) {
      const ang = pts.map((p) => Math.atan2(p[1] - cy, p[0] - cx)).sort((a, b) => a - b);
      const step = (2 * Math.PI) / n;
      if (ang.every((a, i) => i === 0 || Math.abs(a - ang[i - 1] - step) * r <= tol)) {
        const first = pts.reduce((a, p) => (Math.atan2(p[1] - cy, p[0] - cx) < Math.atan2(a[1] - cy, a[0] - cx) ? p : a));
        return { pattern: "ring", first, count: n, cx, cy, angle: 360 };
      }
    }
  }
  return null;
}
