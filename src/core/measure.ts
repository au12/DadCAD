// What Measure can say about two picked things beyond their shortest distance: how far apart their centres are (two
// holes, a hole and a rim), the angle between them, and which way the distance runs. Pure geometry on what the kernel
// reports for a face or an edge, so it can be tested without a view.
import type { Vec3 } from "./types";

/** the parts of the kernel's face and edge reports this uses */
export interface MeasFace { type: string; normal: Vec3 | null; origin: Vec3 | null; radius: number | null; axis: Vec3 | null }
export interface MeasEdge { type: string; start: Vec3; end: Vec3; radius: number | null; center: Vec3 | null }
export interface MeasItem { f?: MeasFace | null; e?: MeasEdge | null }

export interface Between {
  /** centre to centre: between two circular edges' middles, or between the centre lines of round faces */
  centers?: { distance: number; delta: Vec3 };
  /** the angle between two flat faces, two straight edges, or a straight edge and a flat face (0–90°) */
  angle?: { of: "faces" | "edges" | "edge and face"; deg: number };
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 | null => { const l = len(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null; };
/** no "-0", and nothing smaller than a nanometre */
const tidy = (v: Vec3): Vec3 => v.map((x) => (Math.abs(x) < 1e-9 ? 0 : x)) as Vec3;

/** something round: a point on its centre line, and the line's direction when it's known (a round face's axis) */
function round(it: MeasItem): { at: Vec3; axis: Vec3 | null } | null {
  const f = it.f, e = it.e;
  if (f && f.type === "CYLINDRE" && f.radius && f.origin) return { at: f.origin, axis: f.axis ? unit(f.axis) : null };
  if (e && e.type === "CIRCLE" && e.center) return { at: e.center, axis: null };
  return null;
}
/** a straight edge's direction */
const line = (it: MeasItem): Vec3 | null => (it.e && it.e.type === "LINE" ? unit(sub(it.e.end, it.e.start)) : null);
/** a flat face's normal */
const flat = (it: MeasItem): Vec3 | null => (it.f && it.f.type === "PLANE" && it.f.normal ? unit(it.f.normal) : null);
const deg = (c: number) => (Math.acos(Math.min(1, Math.abs(c))) * 180) / Math.PI;

export function between(a: MeasItem, b: MeasItem): Between {
  const out: Between = {};
  const ra = round(a), rb = round(b);
  if (ra && rb) {
    let d: Vec3 | null = sub(rb.at, ra.at);
    // measured square to the centre line: two holes drilled the same way are as far apart as their axes, wherever
    // along them the kernel put each one's origin
    const ax = ra.axis ?? rb.axis;
    if (ra.axis && rb.axis && Math.abs(dot(ra.axis, rb.axis)) < 0.99985) d = null; // (not parallel, within a degree: no one answer)
    else if (ax) { const k = dot(d, ax); d = [d[0] - ax[0] * k, d[1] - ax[1] * k, d[2] - ax[2] * k]; }
    if (d) out.centers = { distance: len(d) < 1e-9 ? 0 : len(d), delta: tidy(d) };
  }
  const na = flat(a), nb = flat(b), la = line(a), lb = line(b);
  if (na && nb) out.angle = { of: "faces", deg: deg(dot(na, nb)) };
  else if (la && lb) out.angle = { of: "edges", deg: deg(dot(la, lb)) };
  else if ((la && nb) || (na && lb)) out.angle = { of: "edge and face", deg: 90 - deg(dot((la ?? lb)!, (nb ?? na)!)) };
  return out;
}

/** which way a distance runs, along X, Y and Z (from the first thing to the second) */
export const deltaOf = (from: Vec3, to: Vec3): Vec3 => tidy(sub(to, from));
