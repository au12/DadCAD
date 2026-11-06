/**
 * The room each control on the model takes up — the move dot and its arrows, the size arrows, their value tags —
 * gathered once a frame, so they're laid out together instead of each on its own: one rule for every tool.
 *
 * - Every control keeps a thumb-sized footprint (a capsule along an arrow, a circle round a dot, a tag's box) and no
 *   two footprints overlap.
 * - The move dot stays where it is: it marks the thing itself.
 * - A size arrow that would land on another control slides further out along its own line — the very line it drags
 *   along, so a drag still follows the finger exactly — with a thin leader back to where it acts.
 * - The value tags keep clear of every arrow and dot, not just of each other.
 */
export type Pt = [number, number];
export type Foot =
  | { k: "cap"; a: Pt; b: Pt; r: number; owner: string }
  | { k: "circle"; c: Pt; r: number; owner: string }
  | { k: "rect"; l: number; t: number; r: number; b: number; owner: string };

/** half the width of a finger's target: what a touch control keeps clear round itself (and a mouse's, smaller) */
export const touchR = () => (matchMedia("(pointer: coarse)").matches ? 22 : 14);

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/** distance from point p to segment ab */
function segDist(p: Pt, a: Pt, b: Pt): number {
  const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
  const t = l2 ? clamp01(((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2) : 0;
  return Math.hypot(p[0] - a[0] - vx * t, p[1] - a[1] - vy * t);
}
/** distance between segments ab and cd (0 when they cross) */
function segSeg(a: Pt, b: Pt, c: Pt, d: Pt): number {
  const cross = (o: Pt, p: Pt, q: Pt) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(segDist(a, c, d), segDist(b, c, d), segDist(c, a, b), segDist(d, a, b));
}
/** distance from point p to a rectangle (0 inside) */
function rectDist(p: Pt, f: { l: number; t: number; r: number; b: number }): number {
  const dx = Math.max(f.l - p[0], 0, p[0] - f.r), dy = Math.max(f.t - p[1], 0, p[1] - f.b);
  return Math.hypot(dx, dy);
}
/** distance from segment ab to a rectangle */
function segRect(a: Pt, b: Pt, f: { l: number; t: number; r: number; b: number }): number {
  const inside = (p: Pt) => p[0] >= f.l && p[0] <= f.r && p[1] >= f.t && p[1] <= f.b;
  if (inside(a) || inside(b)) return 0;
  const c: Pt[] = [[f.l, f.t], [f.r, f.t], [f.r, f.b], [f.l, f.b]];
  let m = Infinity;
  for (let i = 0; i < 4; i++) m = Math.min(m, segSeg(a, b, c[i], c[(i + 1) % 4]));
  return m;
}
/** how far two footprints overlap (> 0: they do, by about that many pixels); `pad` adds air between them */
export function overlap(p: Foot, q: Foot, pad = 0): number {
  if (p.k === "rect" && q.k !== "rect") return overlap(q, p, pad);
  if (p.k === "circle" && q.k === "cap") return overlap(q, p, pad);
  if (p.k === "cap") {
    if (q.k === "cap") return p.r + q.r + pad - segSeg(p.a, p.b, q.a, q.b);
    if (q.k === "circle") return p.r + q.r + pad - segDist(q.c, p.a, p.b);
    return p.r + pad - segRect(p.a, p.b, q);
  }
  if (p.k === "circle") {
    if (q.k === "circle") return p.r + q.r + pad - Math.hypot(p.c[0] - q.c[0], p.c[1] - q.c[1]);
    return p.r + pad - rectDist(p.c, q as Extract<Foot, { k: "rect" }>);
  }
  const a = p as Extract<Foot, { k: "rect" }>, b = q as Extract<Foot, { k: "rect" }>;
  const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l), oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  if (ox > 0 && oy > 0) return Math.min(ox, oy) + pad;
  return pad - Math.hypot(Math.max(0, -ox), Math.max(0, -oy));
}
/** the worst overlap of `feet` with anything in `placed` (≤ 0: clear) */
export function worst(feet: Foot[], placed: Foot[], pad = 0): number {
  let w = -Infinity;
  for (const f of feet) for (const g of placed) if (g.owner !== f.owner) w = Math.max(w, overlap(f, g, pad));
  return w;
}
/** a rectangle round a box centred at (x, y) */
export const rectAt = (x: number, y: number, w: number, h: number, owner: string, grow = 0): Foot => ({ k: "rect", l: x - w / 2 - grow, t: y - h / 2 - grow, r: x + w / 2 + grow, b: y + h / 2 + grow, owner });

/** what floats over the view — buttons, panels, the docked keypad: a control under one can't be reached */
const CHROME = [".viewcube", ".view-btns", ".stage > .sel-btn", ".stage > .hist-btns", ".tut-mark > span", ".gz-axes",
  ".stage > .params-panel.open", ".stage > .panel.open", ".stage > .sheet.open", ".stage > .inspector.open", ".stage > .sel-pop.open", ".keypad",
  // (a phone's glass bars float over the view: its top bar and the banner hung under it, the tab bar and the scrubber)
  ".topbar", ".hint.banner.on", "#app > .dock", ".stage > .scrub.on", ".stage > .context-bar.on"];
/** those, as rectangles in the view's own pixels (a little bigger, for air) */
export function chromeFeet(root: HTMLElement): Foot[] {
  const rr = root.getBoundingClientRect(), out: Foot[] = [];
  for (const sel of CHROME) document.querySelectorAll<HTMLElement>(sel).forEach((o) => {
    if (!o.getClientRects().length || getComputedStyle(o).visibility === "hidden") return; // not showing
    const r = o.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return;
    out.push({ k: "rect", l: r.left - rr.left - 4, t: r.top - rr.top - 4, r: r.right - rr.left + 4, b: r.bottom - rr.top + 4, owner: "ui" });
  });
  return out;
}

/**
 * This frame's footprints, shared by the layers that draw controls on the model (the move control registers first,
 * then the size arrows place themselves round it, then the tags are laid out clear of all of them).
 */
export class ControlRoom {
  feet: Foot[] = [];
  /** the buttons and panels over the view this frame */
  chrome: Foot[] = [];
  reset(root?: HTMLElement) { this.feet = []; this.chrome = root ? chromeFeet(root) : []; }
  add(...f: Foot[]) { this.feet.push(...f); }
}
