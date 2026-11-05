// Finding a sheet of paper in a photo, and the camera's lens bulge from its edges.
// The paper is the biggest bright (or dark) four-sided patch: a threshold, the largest blob, its outline cut down to
// four corners. Each side is then found exactly by edge detection (the strongest brightness step across it) — and
// since a sheet's edges are straight, how much they bow says how much the lens bends the picture (barrel
// distortion), which is taken out before the perspective is straightened.
// Pure functions on a grey image, so they run (and are tested) anywhere.
import type { V2 } from "../core/types";

export interface Gray { w: number; h: number; v: Float32Array }
/**
 * Lens bulge, as the division model: a pixel at distance r from the centre (as a fraction of the half-diagonal)
 * really belongs at r / (1 + k r²). Barrel distortion (straight lines bowing outwards) is k < 0.
 */
export interface Lens { k: number; c: V2; R: number }

export function toGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Gray {
  const v = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) v[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  return { w, h, v };
}
/** a smaller copy (box filter), for the coarse search */
export function shrink(g: Gray, maxSide: number): { g: Gray; s: number } {
  const s = Math.min(1, maxSide / Math.max(g.w, g.h));
  if (s === 1) return { g, s };
  const w = Math.max(1, Math.round(g.w * s)), h = Math.max(1, Math.round(g.h * s)), v = new Float32Array(w * h);
  const f = 1 / s;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.floor(x * f), x1 = Math.min(g.w, Math.floor((x + 1) * f)), y0 = Math.floor(y * f), y1 = Math.min(g.h, Math.floor((y + 1) * f));
    let t = 0, n = 0;
    for (let yy = y0; yy < Math.max(y0 + 1, y1); yy++) for (let xx = x0; xx < Math.max(x0 + 1, x1); xx++) { t += g.v[yy * g.w + xx]; n++; }
    v[y * w + x] = t / n;
  }
  return { g: { w, h, v }, s };
}

function otsu(g: Gray): number {
  const hist = new Float64Array(256);
  for (const x of g.v) hist[Math.max(0, Math.min(255, Math.round(x)))]++;
  const n = g.v.length; let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sb = 0, wb = 0, best = 0, th = 128;
  for (let t = 0; t < 256; t++) {
    wb += hist[t]; if (!wb) continue;
    const wf = n - wb; if (!wf) break;
    sb += t * hist[t];
    const mb = sb / wb, mf = (sum - sb) / wf, between = wb * wf * (mb - mf) ** 2;
    if (between > best) { best = between; th = t; }
  }
  return th + 0.5;
}

const cross = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function hull(pts: V2[]): V2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const lo: V2[] = [], up: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}
const area = (q: V2[]) => { let a = 0; for (let i = 0; i < q.length; i++) { const r = q[(i + 1) % q.length]; a += q[i][0] * r[1] - r[0] * q[i][1]; } return Math.abs(a) / 2; };
/** a convex outline cut down to its four corners: drop the point that loses the least area, again and again */
function toQuad(h: V2[]): V2[] | null {
  const q = [...h];
  while (q.length > 4) {
    let k = 0, best = Infinity;
    for (let i = 0; i < q.length; i++) { const a = Math.abs(cross(q[(i + q.length - 1) % q.length], q[i], q[(i + 1) % q.length])); if (a < best) { best = a; k = i; } }
    q.splice(k, 1);
  }
  return q.length === 4 ? q : null;
}

/** the paper's four corners (in `g`'s pixels, going round), or null if there's no clear sheet */
export function findPaper(full: Gray): V2[] | null {
  const { g, s } = shrink(full, 420);
  const { w, h, v } = g;
  const th = otsu(g);
  let best: { q: V2[]; score: number } | null = null;
  for (const bright of [true, false]) {
    const lab = new Int32Array(w * h).fill(-1);
    const stack: number[] = [];
    for (let i0 = 0; i0 < w * h; i0++) {
      if (lab[i0] >= 0 || (v[i0] > th) !== bright) continue;
      // one blob: its size, how much of the picture's border it runs along, and its outline points
      lab[i0] = i0; stack.push(i0);
      let n = 0, border = 0; const edge: V2[] = [];
      while (stack.length) {
        const i = stack.pop()!; n++;
        const x = i % w, y = (i / w) | 0;
        let rim = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) { rim = true; border++; continue; }
          const j = yy * w + xx;
          if ((v[j] > th) !== bright) { rim = true; continue; }
          if (lab[j] < 0) { lab[j] = i0; stack.push(j); }
        }
        if (rim) edge.push([x + 0.5, y + 0.5]);
      }
      if (n < w * h * 0.05 || n > w * h * 0.97) continue;
      const q = toQuad(hull(edge)); if (!q) continue;
      const qa = area(q);
      // a sheet fills its four corners (a blob of table or shadow doesn't), and isn't the background round everything
      const fill = n / Math.max(1, qa), rimShare = border / (2 * (w + h));
      if (fill < 0.85 || fill > 1.12 || rimShare > 0.35) continue;
      const angles = q.map((p, i) => { const a = q[(i + 3) % 4], b = q[(i + 1) % 4]; const u: V2 = [a[0] - p[0], a[1] - p[1]], t: V2 = [b[0] - p[0], b[1] - p[1]]; return Math.acos(Math.max(-1, Math.min(1, (u[0] * t[0] + u[1] * t[1]) / (Math.hypot(...u) * Math.hypot(...t) || 1)))); });
      if (angles.some((a) => a < 0.6 || a > 2.55)) continue; // a sheet seen at an angle, not a sliver
      const score = qa * (1 - Math.abs(1 - fill)) * (1 - rimShare);
      if (!best || score > best.score) best = { q, score };
    }
  }
  if (!best) return null;
  const q = best.q.map((p) => [p[0] / s, p[1] / s] as V2);
  return refineQuad(full, q) ?? q;
}

/** brightness change across x and y (Sobel), sampled with bilinear interpolation */
function gradAt(g: Gray, x: number, y: number): V2 {
  const at = (xx: number, yy: number) => {
    xx = Math.max(0, Math.min(g.w - 1.001, xx)); yy = Math.max(0, Math.min(g.h - 1.001, yy));
    const x0 = xx | 0, y0 = yy | 0, fx = xx - x0, fy = yy - y0, i = y0 * g.w + x0;
    const a = g.v[i], b = g.v[i + 1], c = g.v[i + g.w], d = g.v[i + g.w + 1];
    return (a + (b - a) * fx) * (1 - fy) + (c + (d - c) * fx) * fy;
  };
  const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
  const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
  return [gx, gy];
}

/**
 * Points along each side of the sheet where the edge really is: for samples along the side between two corners,
 * the strongest brightness step across it within a short search (to sub-pixel accuracy).
 */
export function edgePoints(g: Gray, quad: V2[], per = 48): V2[][] {
  const diag = Math.hypot(g.w, g.h);
  const out: V2[][] = [];
  for (let s = 0; s < 4; s++) {
    const a = quad[s], b = quad[(s + 1) % 4];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]); if (L < 4) { out.push([]); continue; }
    const t: V2 = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n: V2 = [-t[1], t[0]];
    const reach = Math.max(4, diag * 0.025), step = 0.5;
    const pts: V2[] = [];
    for (let i = 0; i < per; i++) {
      const f = 0.06 + (0.88 * i) / (per - 1);
      const p: V2 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      let bestD = 0, bestG = 0; const mags: number[] = [];
      for (let d = -reach; d <= reach + 1e-9; d += step) {
        const gr = gradAt(g, p[0] + n[0] * d, p[1] + n[1] * d);
        const m = Math.abs(gr[0] * n[0] + gr[1] * n[1]); mags.push(m);
        if (m > bestG) { bestG = m; bestD = d; }
      }
      if (bestG < 40) continue; // no clear edge here (a shadow, a finger)
      // sub-pixel: a parabola through the peak and its neighbours
      const k = Math.round((bestD + reach) / step);
      if (k > 0 && k < mags.length - 1) { const l = mags[k - 1], c = mags[k], r = mags[k + 1], den = l - 2 * c + r; if (den < 0) bestD += (step * 0.5 * (l - r)) / den; }
      pts.push([p[0] + n[0] * bestD, p[1] + n[1] * bestD]);
    }
    out.push(pts);
  }
  return out;
}

export const undistort = (p: V2, L: Lens): V2 => {
  const dx = (p[0] - L.c[0]) / L.R, dy = (p[1] - L.c[1]) / L.R, f = 1 / (1 + L.k * (dx * dx + dy * dy));
  return [L.c[0] + dx * f * L.R, L.c[1] + dy * f * L.R];
};
export const distort = (p: V2, L: Lens): V2 => {
  const dx = (p[0] - L.c[0]) / L.R, dy = (p[1] - L.c[1]) / L.R, ru = Math.hypot(dx, dy);
  if (ru < 1e-12 || Math.abs(L.k) < 1e-12) return [p[0], p[1]];
  // r_u = r_d / (1 + k r_d²)  →  k r_u r_d² − r_d + r_u = 0, the root nearest r_u
  const disc = 1 - 4 * L.k * ru * ru;
  const rd = disc <= 0 ? 1 / (2 * L.k * ru) : (1 - Math.sqrt(disc)) / (2 * L.k * ru);
  const f = rd / ru;
  return [L.c[0] + dx * f * L.R, L.c[1] + dy * f * L.R];
};

/** least-squares line through points: a point on it and its direction, and how far the points stray (rms) */
function fitLine(pts: V2[]): { p: V2; d: V2; rms: number } {
  const n = pts.length; let mx = 0, my = 0;
  for (const q of pts) { mx += q[0]; my += q[1]; } mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0;
  for (const q of pts) { const x = q[0] - mx, y = q[1] - my; sxx += x * x; sxy += x * y; syy += y * y; }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy), d: V2 = [Math.cos(a), Math.sin(a)];
  let e = 0; for (const q of pts) { const r = (q[0] - mx) * -d[1] + (q[1] - my) * d[0]; e += r * r; }
  return { p: [mx, my], d, rms: Math.sqrt(e / Math.max(1, n)) };
}
/** drop the points furthest off their side's line (a crease, a thumb), keeping the best 80 % */
function trim(pts: V2[]): V2[] {
  if (pts.length < 8) return pts;
  const f = fitLine(pts);
  const off = pts.map((q) => Math.abs((q[0] - f.p[0]) * -f.d[1] + (q[1] - f.p[1]) * f.d[0]));
  const lim = [...off].sort((a, b) => a - b)[Math.floor(pts.length * 0.8)];
  return pts.filter((_, i) => off[i] <= lim + 1e-9);
}

/**
 * How much the lens bends the picture, from how much the sheet's edges bow: the k that makes all four sides
 * straightest. 0 when the sides are already straight, or there isn't enough edge to tell.
 */
export function fitLens(sides: V2[][], w: number, h: number): Lens {
  const c: V2 = [w / 2, h / 2], R = Math.hypot(w, h) / 2;
  const use = sides.map(trim).filter((s) => s.length >= 12);
  if (use.length < 3) return { k: 0, c, R };
  const cost = (k: number) => use.reduce((t, s) => { const f = fitLine(s.map((p) => undistort(p, { k, c, R }))); return t + f.rms * f.rms; }, 0);
  let best = 0, bc = cost(0);
  for (let k = -0.3; k <= 0.3001; k += 0.01) { const v = cost(k); if (v < bc) { bc = v; best = k; } }
  // then finer, round the best
  for (let step = 0.004; step > 0.0004; step /= 2.5) for (const k of [best - step, best + step]) { const v = cost(k); if (v < bc) { bc = v; best = k; } }
  // not worth bending the picture for (under ~¼ px of bow over the sheet)
  if (cost(0) - bc < Math.max(0.05, cost(0) * 0.15)) return { k: 0, c, R };
  return { k: best, c, R };
}

/** the sheet's corners where its (straightened) sides meet — in undistorted pixels */
export function cornersFromSides(sides: V2[][], lens: Lens, fallback: V2[]): V2[] {
  const lines = sides.map((s) => trim(s)).map((s) => (s.length >= 6 ? fitLine(s.map((p) => undistort(p, lens))) : null));
  return fallback.map((q, i) => {
    const A = lines[(i + 3) % 4], B = lines[i];
    if (!A || !B) return undistort(q, lens);
    const den = A.d[0] * B.d[1] - A.d[1] * B.d[0];
    if (Math.abs(den) < 1e-6) return undistort(q, lens);
    const t = ((B.p[0] - A.p[0]) * B.d[1] - (B.p[1] - A.p[1]) * B.d[0]) / den;
    return [A.p[0] + A.d[0] * t, A.p[1] + A.d[1] * t];
  });
}

/** corners nudged onto the edges the picture shows (no lens change): for the coarse search's corners */
function refineQuad(g: Gray, q: V2[]): V2[] | null {
  const sides = edgePoints(g, q);
  if (sides.filter((s) => s.length >= 12).length < 4) return null;
  const c = cornersFromSides(sides, { k: 0, c: [g.w / 2, g.h / 2], R: Math.hypot(g.w, g.h) / 2 }, q);
  // a big jump means an edge latched onto something else: keep the coarse corners
  const tol = Math.hypot(g.w, g.h) * 0.03;
  return c.every((p, i) => Math.hypot(p[0] - q[i][0], p[1] - q[i][1]) < tol) ? c : null;
}
