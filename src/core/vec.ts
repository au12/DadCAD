import type { PlaneDef, V2, Vec3 } from "./types";

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const dist = (a: Vec3, b: Vec3) => len(sub(a, b));

/** a point or a direction turned about an axis through the origin (radians) */
export function turnAbout(p: Vec3, axis: Vec3, a: number): Vec3 {
  const k = norm(axis), c = Math.cos(a), s = Math.sin(a), x = cross(k, p), d = dot(k, p) * (1 - c);
  return [p[0] * c + x[0] * s + k[0] * d, p[1] * c + x[1] * s + k[1] * d, p[2] * c + x[2] * s + k[2] * d];
}

export const yDir = (pl: PlaneDef): Vec3 => norm(cross(pl.normal, pl.xDir));

export function toWorld(pl: PlaneDef, x: number, y: number, z = 0): Vec3 {
  const yd = yDir(pl);
  return [
    pl.origin[0] + pl.xDir[0] * x + yd[0] * y + pl.normal[0] * z,
    pl.origin[1] + pl.xDir[1] * x + yd[1] * y + pl.normal[1] * z,
    pl.origin[2] + pl.xDir[2] * x + yd[2] * y + pl.normal[2] * z,
  ];
}
export function toLocal(pl: PlaneDef, p: Vec3): V2 {
  const d = sub(p, pl.origin);
  return [dot(d, pl.xDir), dot(d, yDir(pl))];
}

/** Build a plane from a normal + origin choosing a sensible in-plane X direction. */
export function planeFromNormal(origin: Vec3, normal: Vec3, label?: string): PlaneDef {
  const n = norm(normal);
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  let x: Vec3;
  if (az >= ax && az >= ay) x = [1, 0, 0];          // top/bottom-ish
  else if (ay >= ax) x = n[1] < 0 ? [1, 0, 0] : [-1, 0, 0]; // front/back
  else x = n[0] > 0 ? [0, 1, 0] : [0, -1, 0];       // right/left
  // Gram-Schmidt
  x = norm(sub(x, scale(n, dot(x, n))));
  return { origin, xDir: x, normal: n, label };
}

export function offsetPlane(pl: PlaneDef, d: number): PlaneDef {
  return { ...pl, origin: add(pl.origin, scale(pl.normal, d)) };
}

export function flipPlane(pl: PlaneDef): PlaneDef {
  return { ...pl, normal: scale(pl.normal, -1), xDir: pl.xDir };
}

// 2D helpers
export const d2 = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const lerp2 = (a: V2, b: V2, t: number): V2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export function distToSeg(p: V2, a: V2, b: V2): { d: number; t: number } {
  const vx = b[0] - a[0], vy = b[1] - a[1];
  const l2 = vx * vx + vy * vy || 1e-12;
  let t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2;
  t = Math.max(0, Math.min(1, t));
  return { d: Math.hypot(a[0] + vx * t - p[0], a[1] + vy * t - p[1]), t };
}
export const normAngle = (a: number) => { const t = 2 * Math.PI; return ((a % t) + t) % t; };
/** Is angle a within CCW sweep from s to e? */
export function angleInArc(a: number, s: number, e: number): boolean {
  const sweep = normAngle(e - s) || 2 * Math.PI;
  return normAngle(a - s) <= sweep + 1e-9;
}
