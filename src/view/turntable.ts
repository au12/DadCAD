// The view as a turntable: the part stands on the bed (Z up) and the camera goes round it and over it — never under
// the horizon of a rolled world, never over the top and down the far side. Plain numbers (no three.js), so the rules
// can be tested on their own.
//
//  - `az`: which way round the camera is (radians, anticlockwise seen from above; 0 = looking back along +X)
//  - `el`: how high it is, from straight underneath (−90°) to straight overhead (+90°), both reachable exactly
//  - `roll`: a turn about the line of sight. A turntable view has none; a view that was set some other way (looking
//    straight at a sketch drawn on a tilted face) can have, and an orbit takes it out again as the drag goes on
//    (`UNROLL` per pixel), so the world comes level without a jump.
//
// Looking straight down or up, "which way round" can't be read from where the camera is — it's read from what's up on
// screen instead, so the Top view (Y up) turns like any other: a drag across spins it about Z, a drag down tips it
// towards the Front.
import type { Vec3 } from "../core/types";

export interface Table { az: number; el: number; roll: number }

/** radians a drag turns the view per pixel */
export const ORBIT_SPEED = 0.0055;
/** radians of roll an orbit takes out per pixel dragged: a quarter turn is level again within about 120 px */
export const UNROLL = 0.013;
/** closer to straight down / up than this (the cosine of the elevation), the view counts as straight down / up */
const POLE = 1e-3;
const HALF = Math.PI / 2;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const wrap = (a: number) => { const t = Math.PI * 2; a = ((a % t) + t) % t; return a > Math.PI ? a - t : a; };

/** what's up on screen for a level turntable view at these angles */
function levelUp(az: number, el: number): Vec3 { return [-Math.sin(el) * Math.cos(az), -Math.sin(el) * Math.sin(az), Math.cos(el)]; }

/**
 * A view as turntable angles. `dir`: from what's looked at back to the camera; `up`: the camera's up (any vector not
 * along `dir` — only the part of it square to the line of sight counts).
 */
export function tableOf(dir: Vec3, up: Vec3): Table {
  const d = unit(dir);
  const k = dot(up, d);
  let u: Vec3 = [up[0] - d[0] * k, up[1] - d[1] * k, up[2] - d[2] * k];
  const flat = Math.hypot(d[0], d[1]);
  if (flat < POLE) {
    // straight down or up: which way round is what's up on screen (with no usable up: Y, the Top view's)
    if (Math.hypot(u[0], u[1]) < 1e-9) u = [0, 1, 0];
    const s = d[2] > 0 ? -1 : 1;
    return { az: Math.atan2(s * u[1], s * u[0]), el: d[2] > 0 ? HALF : -HALF, roll: 0 };
  }
  const az = Math.atan2(d[1], d[0]), el = Math.asin(Math.max(-1, Math.min(1, d[2])));
  const u0 = levelUp(az, el);
  if (Math.hypot(u[0], u[1], u[2]) < 1e-9) return { az, el, roll: 0 };
  u = unit(u);
  return { az, el, roll: Math.atan2(dot(cross(u0, u), d), dot(u0, u)) };
}

/** the view for turntable angles: the way back to the camera, and the camera's up (square to it) */
export function viewOf(t: Table): { dir: Vec3; up: Vec3 } {
  const ce = Math.cos(t.el);
  // (exactly overhead or underneath: no sideways part left over from rounding)
  const dir: Vec3 = Math.abs(ce) < 1e-12 ? [0, 0, Math.sign(t.el) || 1] : [ce * Math.cos(t.az), ce * Math.sin(t.az), Math.sin(t.el)];
  const u0 = levelUp(t.az, t.el);
  if (!t.roll) return { dir, up: u0 };
  const s = cross(dir, u0), c = Math.cos(t.roll), n = Math.sin(t.roll);
  return { dir, up: unit([u0[0] * c + s[0] * n, u0[1] * c + s[1] * n, u0[2] * c + s[2] * n]) };
}

/**
 * One step of an orbit drag: across turns the view about Z, up and down tips it — "grab and tilt": a drag up brings
 * the near edge up, so the camera comes down. It stops dead at straight overhead and straight underneath (however
 * big the step: a quick flick can't jump over the top and face the other way), and any roll comes out as it goes.
 */
export function orbitStep(t: Table, dxPx: number, dyPx: number, speed = ORBIT_SPEED): Table {
  const moved = Math.hypot(dxPx, dyPx);
  const roll = wrap(t.roll);
  return {
    az: wrap(t.az - dxPx * speed),
    el: Math.max(-HALF, Math.min(HALF, t.el + dyPx * speed)),
    roll: Math.sign(roll) * Math.max(0, Math.abs(roll) - moved * UNROLL),
  };
}
