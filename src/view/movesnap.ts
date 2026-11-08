// Lining things up while they're moved: dragging Move's arrows (or the position arrows of a placed shape, a hole…),
// what's moving lines up with the other bodies — one of its corners, hole centres or edge middles level with one of
// theirs along the arrow being dragged, or (dragging the dot across a plane) right onto one. Pure: points in, values
// out; the gizmo draws the dashed guide and the app says what it lined up with.
import type { Vec3 } from "../core/types";

export interface KeyPt { p: Vec3; name: string; rank: number }
export interface MeshEdges { edges: Float32Array; edgeGroups: Int32Array; bbox: [Vec3, Vec3] }

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const dist = (a: Vec3, b: Vec3) => len(sub(a, b));
const unit = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** a circle through three points in space (its centre), or null if they're in a line */
export function circumcenter3(a: Vec3, b: Vec3, c: Vec3): Vec3 | null {
  // a + (|ac|² (n × ab) + |ab|² (ac × n)) / 2|n|², with n = ab × ac
  const ab = sub(b, a), ac = sub(c, a), n = cross(ab, ac), n2 = dot(n, n);
  if (n2 < 1e-18) return null;
  const v = add(add([0, 0, 0], cross(n, ab), dot(ac, ac) / (2 * n2)), cross(ac, n), dot(ab, ab) / (2 * n2));
  return add(a, v);
}

/**
 * The points of a body worth lining up: its corners, the middles of its edges, the centres of its round edges (holes,
 * bosses, rounded corners) and the middle of its bounding box. Highest rank first when two land together.
 */
export function bodyKeyPoints(m: MeshEdges, cap = 1500): KeyPt[] {
  const out: KeyPt[] = [], seen = new Set<string>();
  const put = (p: Vec3, name: string, rank: number) => {
    const k = `${p[0].toFixed(3)},${p[1].toFixed(3)},${p[2].toFixed(3)}`;
    if (seen.has(k) || out.length >= cap) return; seen.add(k); out.push({ p, name, rank });
  };
  const P = (k: number): Vec3 => [m.edges[k * 3], m.edges[k * 3 + 1], m.edges[k * 3 + 2]];
  const centres: KeyPt[] = [], corners: KeyPt[] = [], mids: KeyPt[] = [];
  for (let g = 0; g < m.edgeGroups.length; g += 2) {
    const s = m.edgeGroups[g], n = m.edgeGroups[g + 1]; if (n < 2) continue;
    const pts: Vec3[] = [];
    for (let k = s; k < s + n; k++) { const p = P(k); if (!pts.length || dist(pts[pts.length - 1], p) > 1e-7) pts.push(p); }
    if (pts.length < 2) continue;
    let total = 0; for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1], pts[i]);
    const closed = dist(pts[0], pts[pts.length - 1]) < Math.max(1e-4, total * 1e-4);
    if (closed) {
      if (pts.length < 8) continue;
      const ring = pts.slice(0, -1);
      const c: Vec3 = [0, 0, 0]; for (const p of ring) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2]; }
      c[0] /= ring.length; c[1] /= ring.length; c[2] /= ring.length;
      const rs = ring.map((p) => dist(p, c)), mr = rs.reduce((a, b) => a + b, 0) / rs.length;
      if (mr > 1e-6 && Math.max(...rs) - Math.min(...rs) < mr * 0.03) centres.push({ p: c, name: "Circle center", rank: 0 });
      continue;
    }
    const a = pts[0], b = pts[pts.length - 1];
    corners.push({ p: a, name: "Corner", rank: 1 }, { p: b, name: "Corner", rank: 1 });
    let acc = 0, mid: Vec3 = a;
    for (let i = 1; i < pts.length; i++) {
      const l = dist(pts[i - 1], pts[i]);
      if (acc + l >= total / 2) { mid = add(pts[i - 1], sub(pts[i], pts[i - 1]), (total / 2 - acc) / (l || 1)); break; }
      acc += l;
    }
    mids.push({ p: mid, name: "Edge midpoint", rank: 2 });
    // a curved edge: the centre it curves round (a rounded corner, part of a hole)
    if (pts.length > 3) {
      const chord = sub(b, a), cl = len(chord);
      const off = cl > 1e-9 ? len(cross(sub(mid, a), unit(chord))) : dist(mid, a);
      if (off > total * 0.02) { const c = circumcenter3(a, mid, b); if (c) centres.push({ p: c, name: "Arc center", rank: 0 }); }
    }
  }
  for (const k of [...centres, ...corners, ...mids]) put(k.p, k.name, k.rank);
  const [lo, hi] = m.bbox;
  put([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2], "Middle", 3);
  return out;
}

export interface AlignAxis { key: string; dir: Vec3; v0: number; raw: number }
export interface AlignHit { key: string; m: Vec3; t: KeyPt }
export interface AlignResult { vals: Record<string, number>; hits: AlignHit[]; onto: boolean }

/**
 * The arrows' values, lined up: for each axis being dragged, the value (near where it was dragged to) at which one
 * of the moving points is level with one of the target points along that axis. Dragging two axes at once (the dot),
 * a moving point right onto a target point wins over lining up each way separately. `tol` is in mm.
 */
export function alignMove(axes: AlignAxis[], moving: KeyPt[], targets: KeyPt[], tol: number): AlignResult | null {
  if (!axes.length || !moving.length || !targets.length || !(tol > 0)) return null;
  const ds = axes.map((a) => unit(a.dir));
  const shift = (p: Vec3) => { let q = p; axes.forEach((a, i) => { q = add(q, ds[i], a.raw - a.v0); }); return q; };
  const moved = moving.map((m) => shift(m.p));
  // two at once: a moving point right onto a target, measured across the plane being dragged in
  if (axes.length >= 2) {
    let best: { i: number; t: KeyPt; score: number } | null = null;
    for (let i = 0; i < moving.length; i++) {
      const mp = moved[i];
      for (const t of targets) {
        const v = sub(t.p, mp);
        let d2 = 0; for (const d of ds) d2 += dot(v, d) ** 2;
        const d = Math.sqrt(d2); if (d > tol) continue;
        const score = d / tol + 0.06 * t.rank + 0.04 * moving[i].rank;
        if (!best || score < best.score) best = { i, t, score };
      }
    }
    if (best) {
      const vals: Record<string, number> = {};
      axes.forEach((a, k) => { vals[a.key] = a.raw + dot(sub(best!.t.p, moved[best!.i]), ds[k]); });
      return { vals, hits: [{ key: axes[0].key, m: moving[best.i].p, t: best.t }], onto: true };
    }
  }
  // each axis on its own: level with a target along it
  const vals: Record<string, number> = {}, hits: AlignHit[] = [];
  axes.forEach((a, k) => {
    const d = ds[k];
    const ts = targets.map((t, i) => ({ s: dot(t.p, d), i })).sort((x, y) => x.s - y.s);
    let best: { i: number; ti: number; score: number; err: number } | null = null;
    for (let i = 0; i < moving.length; i++) {
      const want = dot(moved[i], d);
      // (targets level with it, within reach: a window of the sorted list)
      let lo = 0, hi = ts.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (ts[mid].s < want - tol) lo = mid + 1; else hi = mid; }
      for (let j = lo, n = 0; j < ts.length && ts[j].s <= want + tol && n < 400; j++, n++) {
        const t = targets[ts[j].i], err = ts[j].s - want;
        // nearer points across (the guide is short) and corners / centres first, where several are level
        const v = sub(t.p, moved[i]), across = len(sub(v, add([0, 0, 0], d, dot(v, d))));
        const score = Math.abs(err) / tol + 0.15 * Math.min(1, across / (tol * 60)) + 0.05 * t.rank + 0.03 * moving[i].rank;
        if (!best || score < best.score) best = { i, ti: ts[j].i, score, err };
      }
    }
    if (best) { vals[a.key] = a.raw + best.err; hits.push({ key: a.key, m: moving[best.i].p, t: targets[best.ti] }); }
  });
  return hits.length ? { vals, hits, onto: false } : null;
}
