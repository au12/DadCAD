// Edge tracing from the photo: a high-contrast outline (a part on paper, a drawing, a silhouette) turned straight into
// sketch geometry — straight runs as lines, curves as splines, every point an ordinary sketch point you can drag, trim
// or dimension afterwards.
//
//   1. the picture in grey, a little blurred (paper grain and JPEG noise go), split light / dark at Otsu's threshold
//   2. the boundary between them traced to sub-pixel lines (marching squares on the blurred grey), joined into loops
//   3. specks dropped; each loop thinned to the fewest points within a pixel or so (Douglas–Peucker)
//   4. split where it turns sharply: a run of two points is a line, a longer run a smooth curve through its points
// Pure (pixels in, pixel-space shapes out); the photo tool maps them onto the sketch plane.
import type { V2, VPrim } from "../io/vector";

export interface TraceOptions {
  /** how far the simplified outline may stray from the traced one, in pixels */
  tolerance?: number;
  /** loops shorter than this share of the picture's perimeter are specks */
  minLoop?: number;
  /** a turn sharper than this (degrees) is a corner */
  corner?: number;
  /** 0–1: where light turns dark, instead of Otsu's pick */
  threshold?: number;
}

/** greys (0–255) from RGBA pixels */
export function toGray(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2];
  return g;
}

function blur(g: Float32Array, w: number, h: number, r: number): Float32Array {
  if (r < 1) return g;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0, n = 0;
    for (let x = -r; x <= r; x++) if (x >= 0 && x < w) { s += g[y * w + x]; n++; }
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / n;
      const a = x - r, b = x + r + 1;
      if (a >= 0) { s -= g[y * w + a]; n--; }
      if (b < w) { s += g[y * w + b]; n++; }
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let y = -r; y <= r; y++) if (y >= 0 && y < h) { s += tmp[y * w + x]; n++; }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / n;
      const a = y - r, b = y + r + 1;
      if (a >= 0) { s -= tmp[a * w + x]; n--; }
      if (b < h) { s += tmp[b * w + x]; n++; }
    }
  }
  return out;
}

/** Otsu's threshold on 0–255 greys */
export function otsu(g: Float32Array): number {
  const hist = new Float64Array(256);
  for (const v of g) hist[Math.max(0, Math.min(255, v | 0))]++;
  const total = g.length;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, at = 127, to = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF, between = wB * wF * (mB - mF) ** 2;
    if (between > best * (1 + 1e-9)) { best = between; at = to = t; }
    else if (between >= best * (1 - 1e-9)) to = t;
  }
  // (a clean picture has an empty gap between its greys where every split scores the same: its middle)
  return (at + to) / 2 + 0.5;
}

/** the outline where the grey crosses `t`, as loops (and runs that reach the picture's edge), in pixel coordinates */
export function isolines(g: Float32Array, w: number, h: number, t: number): V2[][] {
  // each cell's segments, keyed by the edge they start and end on (edges numbered: horizontal y*w+x, vertical offset)
  const H = w * h;
  const hk = (x: number, y: number) => y * w + x, vk = (x: number, y: number) => H + y * w + x;
  const pt = new Map<number, V2>();
  const at = (k: number, x0: number, y0: number, x1: number, y1: number) => {
    let p = pt.get(k);
    if (!p) { const a = g[y0 * w + x0], b = g[y1 * w + x1], f = a === b ? 0.5 : (t - a) / (b - a); p = [x0 + (x1 - x0) * f, y0 + (y1 - y0) * f]; pt.set(k, p); }
    return k;
  };
  const next = new Map<number, number[]>();
  const link = (a: number, b: number) => { (next.get(a) ?? next.set(a, []).get(a)!).push(b); (next.get(b) ?? next.set(b, []).get(b)!).push(a); };
  for (let y = 0; y + 1 < h; y++) for (let x = 0; x + 1 < w; x++) {
    const a = g[y * w + x] > t ? 1 : 0, b = g[y * w + x + 1] > t ? 1 : 0, c = g[(y + 1) * w + x + 1] > t ? 1 : 0, d = g[(y + 1) * w + x] > t ? 1 : 0;
    const code = a | (b << 1) | (c << 2) | (d << 3);
    if (code === 0 || code === 15) continue;
    const top = () => at(hk(x, y), x, y, x + 1, y), right = () => at(vk(x + 1, y), x + 1, y, x + 1, y + 1);
    const bottom = () => at(hk(x, y + 1), x, y + 1, x + 1, y + 1), left = () => at(vk(x, y), x, y, x, y + 1);
    switch (code) {
      case 1: case 14: link(left(), top()); break;
      case 2: case 13: link(top(), right()); break;
      case 3: case 12: link(left(), right()); break;
      case 4: case 11: link(right(), bottom()); break;
      case 6: case 9: link(top(), bottom()); break;
      case 7: case 8: link(left(), bottom()); break;
      case 5: link(left(), top()); link(right(), bottom()); break;
      case 10: link(top(), right()); link(left(), bottom()); break;
    }
  }
  const used = new Set<string>();
  const ek = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  const out: V2[][] = [];
  // runs from ends first (they reach the picture's edge), then the loops
  const starts = [...next.keys()].sort((a, b) => (next.get(a)!.length === 1 ? 0 : 1) - (next.get(b)!.length === 1 ? 0 : 1));
  for (const s of starts) {
    for (const n0 of next.get(s)!) {
      if (used.has(ek(s, n0))) continue;
      const chain = [s];
      let prev = s, cur = n0;
      used.add(ek(s, n0));
      for (;;) {
        chain.push(cur);
        if (cur === s) break;
        const nn = (next.get(cur) ?? []).find((x) => x !== prev && !used.has(ek(cur, x)));
        if (nn === undefined) break;
        used.add(ek(cur, nn)); prev = cur; cur = nn;
      }
      out.push(chain.map((k) => pt.get(k)!));
    }
  }
  return out;
}

const dist = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function segDist(p: V2, a: V2, b: V2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const s = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - s * dx, p[1] - a[1] - s * dy);
}
/** Douglas–Peucker */
export function simplify(P: V2[], eps: number): V2[] {
  if (P.length < 3) return P.slice();
  const keep = new Uint8Array(P.length); keep[0] = keep[P.length - 1] = 1;
  const stack: [number, number][] = [[0, P.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop()!;
    let far = -1, fd = eps;
    for (let k = i + 1; k < j; k++) { const d = segDist(P[k], P[i], P[j]); if (d > fd) { fd = d; far = k; } }
    if (far >= 0) { keep[far] = 1; stack.push([i, far], [far, j]); }
  }
  return P.filter((_, i) => keep[i]);
}

/**
 * Clean a simplified outline: points where it barely turns go, and a tiny cut across a corner between two long sides
 * (the blur rounds a sharp corner by a pixel or two) becomes the corner itself, where the sides meet.
 */
function tidy(P0: V2[], closed: boolean, tol: number): V2[] {
  let P = P0.slice();
  const turn = (a: V2, b: V2, c: V2) => { const u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]]; const l = Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]); return l ? Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / l))) : 0; };
  for (let pass = 0; pass < 4; pass++) {
    const n = P.length; if (n < (closed ? 4 : 3)) break;
    let changed = false;
    // nearly straight through
    const keep: V2[] = [];
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) { keep.push(P[i]); continue; }
      const a = P[(i - 1 + n) % n], c = P[(i + 1) % n];
      if (turn(a, P[i], c) < (6 * Math.PI) / 180 && segDist(P[i], a, c) < 2 * tol) { changed = true; continue; }
      keep.push(P[i]);
    }
    P = keep;
    // a short cut across a corner between two long sides
    const m = P.length;
    for (let i = 0; i < m && m >= 4; i++) {
      const j = (i + 1) % m;
      if (!closed && (i === 0 || j === m - 1 || j === 0)) continue;
      const a = P[(i - 1 + m) % m], b = P[i], c = P[j], d = P[(j + 1) % m];
      const sl = dist(b, c);
      if (sl > 5 * tol || dist(a, b) < 3 * sl || dist(c, d) < 3 * sl) continue;
      // where line a–b meets line c–d
      const r = [b[0] - a[0], b[1] - a[1]], q = [d[0] - c[0], d[1] - c[1]], den = r[0] * q[1] - r[1] * q[0];
      if (Math.abs(den) < 1e-9 * Math.hypot(r[0], r[1]) * Math.hypot(q[0], q[1])) continue;
      const t = ((c[0] - a[0]) * q[1] - (c[1] - a[1]) * q[0]) / den;
      const x: V2 = [a[0] + t * r[0], a[1] + t * r[1]];
      if (dist(x, b) > 3 * sl || dist(x, c) > 3 * sl) continue;
      P[i] = x; P.splice(j, 1); changed = true; break;
    }
    if (!changed) break;
  }
  return P;
}

/** a smooth curve through points, as cubic Bézier pieces (Catmull-Rom, centripetal enough for traced outlines) */
function throughPoints(P: V2[], closed: boolean): [V2, V2, V2, V2][] {
  const n = P.length, out: [V2, V2, V2, V2][] = [];
  const get = (i: number) => (closed ? P[(i + n) % n] : P[Math.max(0, Math.min(n - 1, i))]);
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    out.push([p1, [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6], p2]);
  }
  return out;
}

/**
 * The outlines in a picture (grey, w × h) as shapes in pixel coordinates (x right, y down): lines where it runs
 * straight, curves through its points where it bends, split at corners.
 */
export function traceEdges(g0: Float32Array, w: number, h: number, o: TraceOptions = {}): { prims: VPrim[]; loops: number } {
  const g = blur(g0, w, h, Math.max(1, Math.round(Math.min(w, h) / 400)));
  const t = o.threshold != null ? o.threshold * 255 : otsu(g);
  const tol = o.tolerance ?? Math.max(1, Math.min(w, h) / 500);
  const minLen = (o.minLoop ?? 0.03) * 2 * (w + h);
  const cornerCos = Math.cos(((o.corner ?? 32) * Math.PI) / 180);
  const prims: VPrim[] = [];
  let loops = 0;
  for (const raw of isolines(g, w, h, t)) {
    let len = 0; for (let i = 1; i < raw.length; i++) len += dist(raw[i - 1], raw[i]);
    if (len < minLen) continue;
    // (a run along the picture's own border is the frame, not the part)
    const onBorder = (p: V2) => p[0] < 1.5 || p[1] < 1.5 || p[0] > w - 2.5 || p[1] > h - 2.5;
    if (raw.filter(onBorder).length > 0.5 * raw.length) continue;
    const closed = raw.length > 3 && dist(raw[0], raw[raw.length - 1]) < 1e-6;
    let P = simplify(closed ? raw.slice(0, -1) : raw, tol);
    // (a loop's first point is wherever tracing began: dropped when it's only partway along a straight side)
    while (closed && P.length > 3 && segDist(P[0], P[P.length - 1], P[1]) < tol) P = P.slice(1);
    P = tidy(P, closed, tol);
    if (P.length < 2) continue;
    loops++;
    // corners: where the outline turns sharply (and where a long straight stretch starts or ends)
    const n = P.length;
    const isCorner = (i: number) => {
      if (!closed && (i === 0 || i === n - 1)) return true;
      const a = P[(i - 1 + n) % n], b = P[i], c = P[(i + 1) % n];
      const u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]];
      const lu = Math.hypot(u[0], u[1]), lv = Math.hypot(v[0], v[1]);
      if (!lu || !lv) return false;
      const straight = Math.max(lu, lv) > 12 * tol && Math.min(lu, lv) < 0.5 * Math.max(lu, lv);
      return (u[0] * v[0] + u[1] * v[1]) / (lu * lv) < cornerCos || straight;
    };
    const corners = P.map((_, i) => i).filter(isCorner);
    // a long straight segment is a line however it's reached
    const longSeg = (i: number) => dist(P[i], P[(i + 1) % n]) > 12 * tol;
    if (!corners.length) { prims.push({ k: "bez", b: throughPoints(P, true), closed: true }); continue; }
    const runs: V2[][] = [];
    for (let c = 0; c < corners.length; c++) {
      const i0 = corners[c], i1 = c + 1 < corners.length ? corners[c + 1] : closed ? corners[0] + n : n - 1;
      if (!closed && c === corners.length - 1) break;
      const run: V2[] = [];
      for (let i = i0; i <= i1; i++) run.push(P[i % n]);
      runs.push(run);
    }
    for (const run of runs) {
      // straight pieces inside a run (between its points) stay lines; the bends between are curves
      if (run.length === 2) { prims.push({ k: "line", a: run[0], b: run[1] }); continue; }
      let cur: V2[] = [run[0]];
      for (let i = 0; i + 1 < run.length; i++) {
        const idx = P.indexOf(run[i]);
        if (idx >= 0 && longSeg(idx)) {
          if (cur.length >= 3) prims.push({ k: "bez", b: throughPoints(cur, false) });
          else if (cur.length === 2) prims.push({ k: "line", a: cur[0], b: cur[1] });
          prims.push({ k: "line", a: run[i], b: run[i + 1] });
          cur = [run[i + 1]];
        } else cur.push(run[i + 1]);
      }
      if (cur.length >= 3) prims.push({ k: "bez", b: throughPoints(cur, false) });
      else if (cur.length === 2) prims.push({ k: "line", a: cur[0], b: cur[1] });
    }
  }
  return { prims, loops };
}
