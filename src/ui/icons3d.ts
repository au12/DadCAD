// Graphite tool icons: small grayscale solids in a true 30° isometric view, lit from the top left, shaded in flat
// tones. Each icon is built here from a few solids (prisms, cylinders, lofts…) projected and shaded by the direction
// each face points, then fitted to the 24 × 24 box. Colour comes only from classes (icons3d.css), so the same markup
// works in the dark and light themes:
//   t top · l lit side · m middle side · r shaded side · c cut / inside · g glint (always the lightest)
//   h / s the "what this tool does" highlight (fill / stroke) · e hairline edge
//   modifiers: j seals the seams between joined faces · w a thinner highlight stroke · d dashed
//   tone strokes ls / ms / rs / cs (a line in a face's own tone, e.g. a groove)
// No gradients, filters, masks or ids: many copies live in the page, some of them hidden, and referenced defs break.

type V3 = [number, number, number];
type V2 = [number, number];

const COS30 = Math.cos(Math.PI / 6);
const proj = (v: V3): V2 => [(v[0] - v[1]) * COS30, (v[0] + v[1]) * 0.5 - v[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const D2R = Math.PI / 180;

/** towards the viewer, and where the light comes from (above, from the left of the screen) */
const VIEW = norm([1, 1, 1]);
const LIGHT = norm([-0.3, 0.55, 0.85]);
const TONES = ["t", "l", "m", "r", "c"];
function tone(n: V3, shift = 0) {
  const b = dot(n, LIGHT);
  const i = b > 0.62 ? 0 : b > 0.3 ? 1 : b > -0.05 ? 2 : 3;
  return TONES[Math.min(4, i + shift)];
}

// ---------------------------------------------------------------- frames: a solid's own axes (a, b across, h along)
interface Frame { o: V3; u: V3; v: V3; w: V3 }
/** upright: a = x, b = y, h = z */
const FZ = (o: V3 = [0, 0, 0]): Frame => ({ o, u: [1, 0, 0], v: [0, 1, 0], w: [0, 0, 1] });
/** along y: a = z, b = x, h = y (use xz() for a profile given as [x, z]) */
const FY = (o: V3 = [0, 0, 0]): Frame => ({ o, u: [0, 0, 1], v: [1, 0, 0], w: [0, 1, 0] });
/** along x: a = y, b = z, h = x */
const FX = (o: V3 = [0, 0, 0]): Frame => ({ o, u: [0, 1, 0], v: [0, 0, 1], w: [1, 0, 0] });
/** along any direction */
function along(o: V3, dir: V3): Frame {
  const w = norm(dir);
  const up: V3 = Math.abs(w[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(up, w)), v = cross(w, u);
  return { o, u, v, w };
}
const at = (f: Frame, a: number, b: number, h: number): V3 => add(f.o, add(mul(f.u, a), add(mul(f.v, b), mul(f.w, h))));
const xz = (pts: V2[]): V2[] => pts.map(([x, z]) => [z, x]);

const circ = (cx: number, cy: number, r: number, n = 32, a0 = 0): V2[] =>
  Array.from({ length: n }, (_, i) => { const a = a0 + (i / n) * Math.PI * 2; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as V2; });
const rect = (x0: number, y0: number, x1: number, y1: number): V2[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const area = (p: V2[]) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };
/** a rounded rectangle, counter-clockwise; `seg` points per corner */
function rrect(x0: number, y0: number, x1: number, y1: number, r: number, seg = 5): V2[] {
  const out: V2[] = [];
  const c: [number, number, number][] = [[x1 - r, y0 + r, -90], [x1 - r, y1 - r, 0], [x0 + r, y1 - r, 90], [x0 + r, y0 + r, 180]];
  for (const [cx, cy, a0] of c) for (let k = 0; k <= seg; k++) { const a = (a0 + (90 * k) / seg) * D2R; out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); }
  return out;
}

// ---------------------------------------------------------------- the icon being drawn
type Item =
  | { k: "p"; cls: string; rings: V2[][]; closed: boolean; attrs: string }
  | { k: "dot"; cls: string; c: V2; r: number; attrs: string }
  | { k: "arrow"; pts: V2[]; head: number; attrs: string; both?: boolean };

class Ic {
  items: Item[] = [];
  path(cls: string, pts: V2[], closed = true, attrs = "") { this.items.push({ k: "p", cls, rings: [pts], closed, attrs }); return this; }
  rings(cls: string, rings: V2[][], attrs = "") { this.items.push({ k: "p", cls, rings, closed: true, attrs: attrs + ' fill-rule="evenodd"' }); return this; }
  face(cls: string, pts: V3[], attrs = "") { return this.path(cls, pts.map(proj), true, attrs); }
  line(cls: string, pts: V3[], attrs = "") { return this.path(cls, pts.map(proj), false, attrs); }
  /** a round dot `r` units across in the finished icon (it doesn't scale with the fit) */
  dot(cls: string, p: V3 | V2, r: number, attrs = "") { this.items.push({ k: "dot", cls, c: p.length === 3 ? proj(p as V3) : (p as V2), r, attrs }); return this; }
  /** a highlight arrow along these points; the head (a fixed size) at the last */
  arrow(pts: (V3 | V2)[], head = 3.3, attrs = "", both = false) {
    this.items.push({ k: "arrow", pts: pts.map((p) => (p.length === 3 ? proj(p as V3) : (p as V2))), head, attrs, both }); return this;
  }

  /**
   * A solid swept straight along the frame's h from the `bot` outline (at h0) to the `top` outline (at h1, the same
   * number of points; a single point gives a cone). Faces that face away are dropped; the rest are shaded by the way
   * they face. `smooth`: no creases between faces (a curve) — true, or which vertices are smooth.
   */
  prism(f: Frame, bot: V2[], top: V2[] | null, h0: number, h1: number, o: PrismOpts = {}) {
    let B = bot, T = top ?? bot;
    if (T.length === 1) T = B.map(() => T[0]);
    if (area(B) < 0 || (area(B) === 0 && area(T) < 0)) { B = [...B].reverse(); T = [...T].reverse(); }
    const n = B.length;
    const Bw = B.map((p) => at(f, p[0], p[1], h0)), Tw = T.map((p) => at(f, p[0], p[1], h1));
    const sm = (i: number) => (typeof o.smooth === "function" ? o.smooth(((i % n) + n) % n) : !!o.smooth);
    const op = o.opacity != null ? ` opacity="${o.opacity}"` : "";
    const shift = o.shift ?? 0;
    // the sides
    const faces = Bw.map((_, i) => {
      const j = (i + 1) % n;
      const e0 = sub(Bw[j], Bw[i]), e1 = sub(Tw[j], Tw[i]);
      const e = Math.hypot(...e0) > 1e-9 ? (Math.hypot(...e1) > 1e-9 ? add(e0, e1) : e0) : e1;
      const up = add(sub(Tw[i], Bw[i]), sub(Tw[j], Bw[j]));
      const nn = norm(cross(e, up));
      return { i, j, n: nn, vis: dot(nn, VIEW) > 1e-4, tone: o.sideCls ?? tone(nn, shift) };
    });
    // holes in the top: what's down inside them first (later drawing covers whatever spills past the rim)
    const capTop = (o.caps ?? "both") !== "none" && o.caps !== "bottom" && dot(f.w, VIEW) > 1e-4 && Math.abs(area(T)) > 1e-6;
    const holeRings: V2[][] = [];
    if (o.holes?.length && capTop) {
      for (const hl of o.holes) {
        let ring = hl.shape ?? circ(hl.c[0], hl.c[1], hl.r ?? 1, hl.n ?? 32);
        if (area(ring) < 0) ring = [...ring].reverse();
        const top3 = ring.map((p) => at(f, p[0], p[1], h1)), bot3 = ring.map((p) => at(f, p[0], p[1], h1 - (hl.depth ?? h1 - h0)));
        holeRings.push(top3.map(proj));
        this.face("c", top3, op);
        // the far walls of the hole, facing out of it at you
        const m = ring.length;
        const wall = ring.map((_, i) => {
          const j = (i + 1) % m;
          const nn = mul(norm(cross(sub(top3[j], top3[i]), sub(top3[i], bot3[i]))), -1);
          return { i, j, vis: dot(nn, VIEW) > 1e-4, tone: tone(nn, shift + 1) };
        });
        for (const run of runs(wall.map((x) => x.vis), wall.map((x) => x.tone), () => !hl.shape)) {
          const pts = [...run.idx.map((i) => top3[i]), top3[(run.idx[run.idx.length - 1] + 1) % m]];
          const down = [...run.idx.map((i) => bot3[i]), bot3[(run.idx[run.idx.length - 1] + 1) % m]].reverse();
          this.face(run.tone + " j", [...pts, ...down], op);
        }
      }
      o.inner?.();
    }
    // the sides that face you: smooth ones in runs of one tone (no seams); creased ones face by face, back to front
    const vis = faces.map((x) => x.vis);
    const curved = o.smooth === true && !o.sideCls;
    const tones = faces.map((x) => (curved ? (shift ? "cd" : "cv") : x.tone));
    const groups = runs(vis, tones, (i) => sm(i));
    groups.sort((a, b) => depth(a.idx, Bw, Tw) - depth(b.idx, Bw, Tw));
    for (const g of groups) {
      const last = (g.idx[g.idx.length - 1] + 1) % n;
      const pts = [...g.idx.map((i) => Bw[i]), Bw[last], Tw[last], ...[...g.idx].reverse().map((i) => Tw[i])];
      this.face(g.tone + (g.idx.length > 1 || o.smooth ? " j" : ""), pts, op);
    }
    // the ends
    const capBot = (o.caps ?? "both") !== "none" && o.caps !== "top" && dot(f.w, VIEW) < -1e-4 && Math.abs(area(B)) > 1e-6;
    const capCls = (nn: V3) => o.capCls ?? tone(nn, shift);
    if (capBot) this.face(capCls(mul(f.w, -1)), Bw, op);
    if (capTop) {
      if (holeRings.length) this.rings(capCls(f.w), [Tw.map(proj), ...holeRings], op);
      else this.face(capCls(f.w), Tw, op);
    }
    // hairline edges: the outline of each creased group of faces that face you, and of the end
    if (o.edges !== false) {
      for (const g of runs(vis, vis.map(() => "x"), (i) => sm(i))) {
        const last = (g.idx[g.idx.length - 1] + 1) % n;
        this.face("e", [...g.idx.map((i) => Bw[i]), Bw[last], Tw[last], ...[...g.idx].reverse().map((i) => Tw[i])], op);
      }
      if (capTop) this.face("e", Tw, op);
      if (capBot) this.face("e", Bw, op);
      for (const r of holeRings) this.path("e", r, true, op);
    }
    return this;
  }
  cyl(f: Frame, cx: number, cy: number, r: number, h0: number, h1: number, o: PrismOpts = {}) {
    return this.prism(f, circ(cx, cy, r, o.seg ?? 36), null, h0, h1, { smooth: true, ...o });
  }
  frustum(f: Frame, cx: number, cy: number, r0: number, r1: number, h0: number, h1: number, o: PrismOpts = {}) {
    const s = o.seg ?? 36;
    return this.prism(f, circ(cx, cy, r0, s), r1 > 0 ? circ(cx, cy, r1, s) : [[cx, cy]], h0, h1, { smooth: true, ...o });
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, o: PrismOpts = {}) {
    return this.prism(FZ(), rect(x0, y0, x1, y1), null, z0, z1, o);
  }
  /** a ball: stacked discs fake the shading */
  ball(c: V3, r: number, o: { shift?: number; edge?: boolean } = {}) {
    const p = proj(c), s = o.shift ?? 0;
    const disc = (dx: number, dy: number, k: number) => circ(p[0] + dx * r, p[1] + dy * r, k * r, 40);
    this.path(s ? "bd" : "bl", disc(0, 0, 1));
    if (o.edge !== false) this.path("e", disc(0, 0, 1));
    return this;
  }
  /** a flat square of a plane, see-through */
  plane(pts: V3[], o: { fill?: string; opacity?: number; line?: string } = {}) {
    this.face(o.fill ?? "g", pts, ` opacity="${o.opacity ?? 0.16}"`);
    this.face(o.line ?? "s w", pts);
    return this;
  }

  // ---------------------------------------------------------------- fit into the 24 × 24 box, and write it out
  svg(pad = 1.6): string {
    const pts: V2[] = [];
    for (const it of this.items) {
      if (it.k === "p") for (const r of it.rings) pts.push(...r);
      else if (it.k === "dot") pts.push(it.c);
      else pts.push(...it.pts);
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const room = 24 - 2 * pad;
    const s = Math.min(room / Math.max(1e-6, x1 - x0), room / Math.max(1e-6, y1 - y0));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const T = (p: V2): V2 => [12 + (p[0] - cx) * s, 12 + (p[1] - cy) * s];
    const num = (v: number) => String(Math.round(v * 100) / 100);
    const d = (r: V2[], closed: boolean) => "M" + r.map((p) => { const q = T(p); return `${num(q[0])} ${num(q[1])}`; }).join(" ") + (closed ? "Z" : "");
    const out: string[] = [];
    // a stroke width given on one mark must beat the class's own (CSS outranks the attribute; an inline style doesn't)
    for (const it of this.items) it.attrs = it.attrs.replace(/ stroke-width="([\d.]+)"/g, ' style="stroke-width:$1"');
    for (const it of this.items) {
      if (it.k === "p") out.push(`<path class="${it.cls}" d="${it.rings.map((r) => d(r, it.closed)).join("")}"${it.attrs}/>`);
      else if (it.k === "dot") { const q = T(it.c); out.push(`<circle class="${it.cls}" cx="${num(q[0])}" cy="${num(q[1])}" r="${num(it.r)}"${it.attrs}/>`); }
      else {
        const q = it.pts.map(T);
        const heads: string[] = [];
        const tip = (a: V2, b: V2) => {
          // a head at b, pointing from a; the shaft stops short of the point
          const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, ux = dx / l, uy = dy / l, hl = it.head, hw = it.head * 0.62;
          heads.push(`<path class="h" d="M${num(b[0])} ${num(b[1])} ${num(b[0] - ux * hl - uy * hw)} ${num(b[1] - uy * hl + ux * hw)} ${num(b[0] - ux * hl + uy * hw)} ${num(b[1] - uy * hl - ux * hw)}Z"${it.attrs}/>`);
          return [b[0] - ux * hl * 0.7, b[1] - uy * hl * 0.7] as V2;
        };
        const m = q.length;
        const shaft = [...q];
        shaft[m - 1] = tip(q[m - 2], q[m - 1]);
        if (it.both) shaft[0] = tip(q[1], q[0]);
        out.push(`<path class="s" d="M${shaft.map((p) => `${num(p[0])} ${num(p[1])}`).join(" ")}"${it.attrs}/>`, ...heads);
      }
    }
    return out.join("");
  }
}
interface PrismOpts {
  smooth?: boolean | ((i: number) => boolean);
  edges?: boolean;
  /** darker material: every tone this many steps down */
  shift?: number;
  caps?: "both" | "top" | "bottom" | "none";
  capCls?: string;
  sideCls?: string;
  opacity?: number;
  seg?: number;
  holes?: { c: V2; r?: number; depth?: number; n?: number; shape?: V2[] }[];
  /** drawn inside the holes, before the solid around them */
  inner?: () => void;
}
/** consecutive visible faces, split where the tone changes or at a crease (vertex i not smooth) — round the loop */
function runs(vis: boolean[], tones: string[], smooth: (i: number) => boolean) {
  const n = vis.length, out: { idx: number[]; tone: string }[] = [];
  const brk = (i: number) => !vis[i] || !vis[(i - 1 + n) % n] || tones[i] !== tones[(i - 1 + n) % n] || !smooth(i);
  let start = -1;
  for (let i = 0; i < n; i++) if (vis[i] && brk(i)) { start = i; break; }
  if (start < 0) { if (vis.every(Boolean)) out.push({ idx: [...Array(n).keys()], tone: tones[0] }); return out; }
  let cur: { idx: number[]; tone: string } | null = null;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (!vis[i]) { cur = null; continue; }
    if (!cur || brk(i)) { cur = { idx: [], tone: tones[i] }; out.push(cur); }
    cur.idx.push(i);
  }
  return out;
}
function depth(idx: number[], B: V3[], T: V3[]) {
  let s = 0; for (const i of idx) s += dot(add(B[i], T[i]), VIEW); return s / idx.length;
}
/** points round a circle in a frame at height h, from angle a0 to a1 (degrees) */
function arc3(f: Frame, cx: number, cy: number, r: number, h: number, a0: number, a1: number, n = 24): V3[] {
  return Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / n) * D2R; return at(f, cx + r * Math.cos(a), cy + r * Math.sin(a), h); });
}
/** a thread on an upright cylinder: dark roots with light crests between */
function threads(b: Ic, r: number, lo: number, hi: number, pitch: number) {
  for (let z = lo - pitch; z < hi; z += pitch) {
    for (const seg of helix(r + 0.04, z, pitch, -45, 135, lo, hi, 20)) b.line("e", seg);
  }
}
/** a helix on an upright cylinder, the side facing you only (z kept within lo..hi) */
function helix(r: number, z0: number, rise: number, a0 = -45, a1 = 135, lo = -Infinity, hi = Infinity, n = 28): V3[][] {
  const out: V3[][] = []; let cur: V3[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n, z = z0 + (rise * (a - a0)) / 360;
    if (z < lo || z > hi) { if (cur.length > 1) out.push(cur); cur = []; continue; }
    cur.push([r * Math.cos(a * D2R), r * Math.sin(a * D2R), z]);
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** the ink outline of an upright turned solid, profile [z, r] bottom to top: its two sides, the front of its foot, its top */
function lathe(b: Ic, prof: [number, number][]) {
  const k = 1.2247, side = (sg: number) => prof.map(([z, r]) => [sg * k * r, -z] as V2);
  const [z0, r0] = prof[0], [z1, r1] = prof[prof.length - 1];
  const foot = arc3(FZ(), 0, 0, r0, z0, 135, -45, 24).map(proj);
  b.path("e", [...side(-1).reverse(), ...foot, ...side(1)], false);
  b.path("e", circ(0, 0, r1, 36).map(([x, y]) => proj([x, y, z1])));
}

/** the convex hull of points on the screen (the outline of a convex solid) */
function hull(pts: V2[]): V2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o: V2, a: V2, b: V2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: V2[] = [], up: V2[] = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  for (const q of [...p].reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}

// ================================================================ the icons
const I: Record<string, () => Ic> = {};

// ------------------------------------------------ shapes
I.box = () => new Ic().box(0, 0, 0, 10, 10, 10);
I.cylinder = () => new Ic().cyl(FZ(), 0, 0, 6, 0, 11);
I.sphere = () => new Ic().ball([0, 0, 0], 9);
I.cone = () => new Ic().frustum(FZ(), 0, 0, 7, 0, 0, 12.5);
I.torus = () => {
  // drawn as an illustration: the ring in the ball shading, its hole cut through, the far inside wall in shadow
  const b = new Ic(), R = 6.2, r = 2.5, k = 1.2247;
  const ell = (cx: number, cy: number, rx: number, ry: number, a0 = 0, a1 = 360, n = 48): V2[] =>
    Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / n) * D2R; return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as V2; });
  const outer = ell(0, 0, k * (R + r), 0.707 * (R + r) + 0.62 * r, 0, 360, 64).slice(0, -1);
  const hx = k * (R - r) * 1.08, hy = 0.707 * (R - r) * 1.05, hc = -0.5 * r;
  const hole = ell(0, hc, hx, hy, 0, 360, 48).slice(0, -1);
  b.rings("bl", [outer, hole]);
  // the far inside wall: the top of the hole, down to where the near side of the ring hides it
  const d = 1.05 * r, t = Math.asin(Math.min(1, d / (2 * hy))) / D2R;
  b.path("cd", [...ell(0, hc, hx, hy, 180 - t, 360 + t, 36), ...ell(0, hc + d, hx, hy, 360 - t, 180 + t, 36)]);
  b.path("e", outer).path("e", hole);
  return b;
};
I.tube = () => new Ic().cyl(FZ(), 0, 0, 6.2, 0, 11, { holes: [{ c: [0, 0], r: 3.7 }] });
I.prism = () => new Ic().prism(FZ(), circ(0, 0, 7.2, 6, 15 * D2R), null, 0, 10);
I.wedge = () => new Ic().prism(FX(), [[0, 0], [11, 0], [0, 9]], null, 0, 10);

// ------------------------------------------------ from a sketch
I.sketch = () => {
  // a sheet of paper, a curvy line drawn on it, and the pencil drawing it (flat)
  const b = new Ic();
  const sheet: V2[] = [[0, 3], [16, 3], [16, 21], [0, 21]];
  b.path("t", sheet).path("e", sheet);
  const curve: V2[] = Array.from({ length: 41 }, (_, i) => { const t = i / 40; return [2.6 + 9.4 * t, 18 - 9.6 * t - 2.8 * Math.sin(t * Math.PI * 2)] as V2; });
  b.path("k", curve, false);
  // the pencil: its point at the end of the line, leaning up to the right
  const tip = curve[curve.length - 1], u: V2 = [0.6, -0.8], v: V2 = [0.8, 0.6];
  const P = (a: number, w: number): V2 => [tip[0] + u[0] * a + v[0] * w, tip[1] + u[1] * a + v[1] * w];
  const W = 1.45, L = 11;
  b.path("t", [P(0, 0), P(2.8, -W), P(2.8, W)]).path("e", [P(0, 0), P(2.8, -W), P(2.8, W)]);
  b.path("kf", [P(0, 0), P(1.05, -0.55), P(1.05, 0.55)]);
  b.path("l", [P(2.8, -W), P(L - 2, -W), P(L - 2, 0), P(2.8, 0)]);
  b.path("r", [P(2.8, 0), P(L - 2, 0), P(L - 2, W), P(2.8, W)]);
  b.path("m", [P(L - 2, -W), P(L - 1, -W), P(L - 1, W), P(L - 2, W)]);
  b.path("c", [P(L - 1, -W), P(L, -W), P(L, W), P(L - 1, W)]);
  b.path("e", [P(2.8, -W), P(L, -W), P(L, W), P(2.8, W)]);
  b.path("e", [P(L - 2, -W), P(L - 2, W)], false);
  return b;
};
I.extrude = () => {
  const b = new Ic();
  b.box(0, 0, 0, 12, 12, 6.5);
  b.arrow([[6, 6, 7.2], [6, 6, 16]], 3.6);
  return b;
};
I.revolve = () => {
  // a turned vase, its axis, and the turn round it
  const b = new Ic(), k = 1.2247;
  const prof: [number, number][] = [[0, 4.6], [0.8, 5.4], [2.2, 6], [4, 5.9], [6, 5], [8, 3.7], [9.6, 3.2], [10.8, 3.5], [11.6, 4.3]];
  const [zt, rt] = prof[prof.length - 1], [z0, r0] = prof[0];
  b.line("s w d", [[0, 0, -2.2], [0, 0, 0]]);
  const side = (sg: number) => prof.map(([z, r]) => [sg * k * r, -z] as V2);
  const foot = arc3(FZ(), 0, 0, r0, z0, 135, -45, 24).map(proj);
  const rim = arc3(FZ(), 0, 0, rt, zt, -45, 135, 24).map(proj);
  const body = [...side(-1).reverse(), ...foot, ...side(1), ...rim];
  b.path("cv", body);
  const lip = circ(0, 0, rt, 40).map(([x, y]) => proj([x, y, zt])), mouth = circ(0, 0, rt - 0.9, 40).map(([x, y]) => proj([x, y, zt]));
  b.rings("t", [lip, mouth]);
  b.path("c", mouth);
  b.path("e", body).path("e", lip).path("e", mouth);
  b.line("s w d", [[0, 0, zt - 1], [0, 0, zt + 3.4]]);
  b.arrow(arc3(FZ(), 0, 0, 8.2, 3.2, 160, -70, 32), 3.2);
  return b;
};
I.sweep = () => {
  const b = new Ic(), r = 2.4, R = r * 1.2247, N = 48;
  const P = (t: number): V3 => [-8 + 16 * t, 0, 4.2 * Math.sin(t * Math.PI * 2)];
  const c = Array.from({ length: N + 1 }, (_, i) => proj(P(i / N)));
  const nrm = c.map((_, i) => {
    const p0 = c[Math.max(0, i - 1)], p1 = c[Math.min(N, i + 1)], dx = p1[0] - p0[0], dy = p1[1] - p0[1], l = Math.hypot(dx, dy) || 1;
    return [dy / l, -dx / l] as V2;   // the side towards the top of the screen
  });
  const off = (k: number) => c.map((p, i) => [p[0] + nrm[i][0] * R * k, p[1] + nrm[i][1] * R * k] as V2);
  const band = (k0: number, k1: number) => [...off(k0), ...off(k1).reverse()];
  b.path("m", band(1, -1));
  b.path("t", band(0.92, 0.25));
  b.path("r", band(-0.45, -1));
  b.path("e", band(1, -1));
  const end = P(1), d = sub(P(1), P(1 - 1 / N));
  b.prism(along(end, d), circ(0, 0, r, 28), null, 0, 0.01, { caps: "top" });
  return b;
};
I.loft = () => {
  const b = new Ic(), n = 40, H = 12, S = 7;
  const sq = Array.from({ length: n }, (_, i) => { const a = (i / n) * Math.PI * 2 + Math.PI / 4; const k = S / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a))); return [k * Math.cos(a), k * Math.sin(a)] as V2; });
  b.prism(FZ(), sq, circ(0, 0, 3.8, n, Math.PI / 4), 0, H, { smooth: (i) => i % 10 !== 0 });
  // the two shapes it blends between
  b.line("s w", arc3(FZ(), 0, 0, 3.8, H, 0, 360, 40));
  b.line("s w", [[-S, S, 0], [S, S, 0], [S, -S, 0]]);
  return b;
};

// ------------------------------------------------ features
I.hole = () => {
  const b = new Ic();
  b.box(0, 0, 0, 14, 14, 5, { holes: [{ c: [7, 7], r: 4 }] });
  b.line("s w", arc3(FZ(), 7, 7, 4, 5, 0, 360, 40));
  return b;
};
I.thread = () => {
  const b = new Ic(), r = 4;
  b.cyl(FZ(), 0, 0, r, 0, 16);
  b.frustum(FZ(), 0, 0, r, r - 1, 16, 17);
  threads(b, r, 0.6, 15.6, 3);
  return b;
};
I.text = () => {
  // a capital A standing up, face on, with its depth showing down and to the right (flat, like extruded type)
  const b = new Ic(), D: V2 = [1.7, 1.2];
  const A: V2[] = [[0, 16], [3.2, 16], [4.3, 12.5], [9.7, 12.5], [10.8, 16], [14, 16], [8.7, 0], [5.3, 0]];
  const counter: V2[] = [[5.2, 9.6], [8.8, 9.6], [7, 3.9]];
  const back = (p: V2): V2 => [p[0] + D[0], p[1] + D[1]];
  // the sides: each edge swept back, lit by which way it faces
  const sides: { q: V2[]; cls: string; depth: number }[] = [];
  for (const ring of [A, counter]) for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const nx = q[1] - p[1], ny = -(q[0] - p[0]);
    sides.push({ q: [p, q, back(q), back(p)], cls: ny < -0.2 * Math.abs(nx) ? "t" : nx > 0 ? "r" : "l", depth: p[1] + q[1] });
  }
  sides.sort((x, y) => x.depth - y.depth);
  for (const sd of sides) b.path(sd.cls + " j", sd.q).path("e", sd.q);
  b.rings("t", [A, counter]);
  b.path("e", A).path("e", counter);
  return b;
};
I.stamp = () => {
  const b = new Ic();
  b.box(0, 0, 0, 12, 12, 3.2, { shift: 1 });
  b.cyl(FZ(), 6, 6, 1.9, 3.2, 8.4);
  b.ball([6, 6, 10.6], 3.7);
  return b;
};

// ------------------------------------------------ library parts
I.libScrew = () => {
  const b = new Ic();
  b.cyl(FZ(), 0, 0, 2.3, 0, 11.2);
  threads(b, 2.3, 0.4, 10.8, 2.4);
  b.cyl(FZ(), 0, 0, 4.9, 11, 15.6, { holes: [{ c: [0, 0], shape: circ(0, 0, 2.3, 6, 15 * D2R), depth: 2.4 }] });
  return b;
};
I.libNut = () => new Ic().prism(FZ(), circ(0, 0, 8, 6, 15 * D2R), null, 0, 5, { holes: [{ c: [0, 0], r: 3.6 }] });
I.libWasher = () => new Ic().cyl(FZ(), 0, 0, 9, 0, 2, { holes: [{ c: [0, 0], r: 4.2 }] });
I.libInsert = () => {
  const b = new Ic(), r = 4.6;
  b.frustum(FZ(), 0, 0, r - 0.8, r, 0, 2.2, { caps: "none" });
  b.cyl(FZ(), 0, 0, r, 2.2, 10.5, { holes: [{ c: [0, 0], r: 2.4 }] });
  for (const z of [4.6, 7.6]) b.line("e", arc3(FZ(), 0, 0, r + 0.02, z, -45, 135, 24), ' stroke-width="1.6"');
  for (let k = 0; k < 6; k++) { const a = -25 + k * 30; for (const [z0, z1] of [[2.7, 4], [5.4, 7], [8.4, 10]]) b.line("e", [[r * Math.cos(a * D2R), r * Math.sin(a * D2R), z0], [r * Math.cos((a + 10) * D2R), r * Math.sin((a + 10) * D2R), z1]]); }
  return b;
};
I.libMagnet = () => {
  const b = new Ic();
  b.cyl(FZ(), 0, 0, 8, 0, 3, { shift: 2 });
  b.cyl(FZ(), 0, 0, 8, 3, 6);
  return b;
};
I.libBearing = () => {
  const b = new Ic();
  b.cyl(FZ(), 0, 0, 9.5, 0, 4, {
    holes: [{ c: [0, 0], r: 7 }],
    inner: () => {
      b.cyl(FZ(), 0, 0, 4.6, 0, 4, { holes: [{ c: [0, 0], r: 2.4 }] });
      for (let k = 0; k < 9; k++) { const a = (k / 9) * Math.PI * 2 + 0.3; b.ball([5.8 * Math.cos(a), 5.8 * Math.sin(a), 3.5], 1.15, { edge: false }); }
    },
  });
  return b;
};
I.libBoard = () => {
  const b = new Ic();
  b.box(0, 0, 0, 18, 12, 1.3, { shift: 1 });
  for (const [x, y] of [[1.7, 1.7], [16.3, 1.7], [1.7, 10.3], [16.3, 10.3]] as V2[]) b.face("c", circ(x, y, 0.95, 16).map(([px, py]) => [px, py, 1.3] as V3));
  b.box(6, 3, 1.3, 11.5, 8.5, 2.8, { shift: 2 });
  for (let k = 0; k < 6; k++) b.box(3.6 + k * 1.9, 10.2, 1.3, 4.6 + k * 1.9, 11.2, 2.4, { edges: false });
  return b;
};

// ------------------------------------------------ generators
I.gear = () => {
  const b = new Ic(), n = 8, ro = 9, ri = 6.8, T = (Math.PI * 2) / n;
  const pts: V2[] = [];
  for (let k = 0; k < n; k++) {
    const a = k * T;
    for (const [rr, f] of [[ri, 0], [ro, 0.12], [ro, 0.4], [ri, 0.52]] as [number, number][]) pts.push([rr * Math.cos(a + f * T), rr * Math.sin(a + f * T)]);
  }
  b.prism(FZ(), pts, null, 0, 3.6, { holes: [{ c: [0, 0], r: 2.6 }], smooth: true });
  return b;
};
I.hinge = () => {
  const b = new Ic();
  b.box(-7.5, 0, 0, -0.4, 12, 1.3);
  b.box(0.4, 0, 0, 7.5, 12, 1.3);
  for (const [y0, y1] of [[0, 3.7], [4.15, 7.85], [8.3, 12]]) b.cyl(FY(), 1.9, 0, 2.5, y0, y1);
  return b;
};
I.snapfit = () => {
  // flat: a cantilever hook standing on its base
  const b = new Ic();
  const hook: V2[] = [[0, 16], [14, 16], [14, 13], [6.2, 13], [6.2, 3.6], [9.8, 2.6], [6.2, -1], [3.6, -1], [3.6, 13], [0, 13]];
  b.path("l", hook).path("e", hook);
  return b;
};

// ------------------------------------------------ edges
/** a bar along y whose top right edge is rounded (fillet) / bevelled (chamfer) — its end shows the profile */
I.fillet = () => {
  const b = new Ic(), p: V2[] = [[0, 0], [10, 0], [10, 4.5]];
  for (let k = 1; k < 10; k++) { const a = (k / 10) * 90 * D2R; p.push([4.5 + 5.5 * Math.cos(a), 4.5 + 5.5 * Math.sin(a)]); }
  p.push([4.5, 10], [0, 10]);
  b.prism(FY(), xz(p), null, 0, 12, { smooth: (i) => i >= 3 && i <= 11 });
  const a = 45 * D2R;
  b.line("s", [[4.5 + 5.5 * Math.cos(a), 0.6, 4.5 + 5.5 * Math.sin(a)], [4.5 + 5.5 * Math.cos(a), 12, 4.5 + 5.5 * Math.sin(a)]]);
  return b;
};
I.chamfer = () => {
  const b = new Ic();
  b.prism(FY(), xz([[0, 0], [10, 0], [10, 4.5], [4.5, 10], [0, 10]]), null, 0, 12);
  b.face("g", [[10, 0, 4.5], [10, 12, 4.5], [4.5, 12, 10], [4.5, 0, 10]], ' opacity=".3"');
  b.line("s w", [[10, 0.4, 4.5], [10, 12, 4.5]]);
  b.line("s w", [[4.5, 0.4, 10], [4.5, 12, 10]]);
  return b;
};
I.printRound = () => {
  // a block with every edge rounded: rounded corners up the sides, rounded top and bottom edges
  const b = new Ic(), S = 13, H = 10, f = 2.3, n = 5;
  const ring = (inset: number) => rrect(inset, inset, S - inset, S - inset, Math.max(0.01, f - inset), 6);
  const layers: [number, number][] = [];                                   // [z, inset]
  for (let i = 0; i <= n; i++) { const a = (i / n) * 90 * D2R; layers.push([f - f * Math.cos(a), f - f * Math.sin(a)]); }
  for (let i = 0; i <= n; i++) { const a = (i / n) * 90 * D2R; layers.push([H - f + f * Math.sin(a), f - f * Math.cos(a)]); }
  const all: V2[] = [];
  for (let i = 0; i < layers.length - 1; i++) {
    const [za, ia] = layers[i], [zb, ib] = layers[i + 1];
    if (zb - za < 1e-6 && Math.abs(ia - ib) < 1e-6) continue;
    const last = i === layers.length - 2;
    b.prism(FZ(), ring(ia), ring(ib), za, zb, { smooth: true, edges: false, caps: last ? "top" : "none" });
    for (const p of ring(ia)) all.push(proj([p[0], p[1], za]));
    for (const p of ring(ib)) all.push(proj([p[0], p[1], zb]));
  }
  b.path("e", hull(all));
  b.path("e", ring(f).map(([x, y]) => proj([x, y, H])));
  return b;
};
// ------------------------------------------------ faces
I.pressPull = () => {
  const b = new Ic();
  b.box(0, 0, 0, 11, 11, 6);
  b.face("g", [[0, 0, 6], [11, 0, 6], [11, 11, 6], [0, 11, 6]], ' opacity=".35"');
  b.plane([[0, 0, 12], [11, 0, 12], [11, 11, 12], [0, 11, 12]], { line: "s w d" });
  b.arrow([[5.5, 5.5, 6.6], [5.5, 5.5, 12.4]], 3.2);
  return b;
};
I.shell = () => {
  const b = new Ic(), a = 12, w = 1.6, z = 9;
  b.box(0, 0, 0, a, a, z, { holes: [{ c: [0, 0], shape: rect(w, w, a - w, a - w), depth: z - w }] });
  return b;
};
I.draft = () => {
  const b = new Ic();
  b.prism(FZ(), rect(-6.5, -6.5, 6.5, 6.5), rect(-4.2, -4.2, 4.2, 4.2), 0, 10);
  b.line("s w d", [[4.2, 4.2, 10], [4.2, 4.2, 0]]);
  b.line("s w", [[4.2, 4.2, 10], [6.5, 6.5, 0]]);
  return b;
};
I.knurl = () => {
  const b = new Ic(), r = 6, h = 10;
  b.cyl(FZ(), 0, 0, r, 0, h);
  for (let k = -3; k < 5; k++) {
    for (const seg of helix(r + 0.03, -h + k * 4.6, 40, -45, 135, 0.4, h - 0.4, 30)) b.line("e", seg);
    for (const seg of helix(r + 0.03, k * 4.6, -40, -45, 135, 0.4, h - 0.4, 30)) b.line("e", seg);
  }
  return b;
};
I.teardrop = () => {
  const b = new Ic(), cx = 7, cz = 5.2, r = 3.3;
  const drop: V2[] = [[cx, cz + r * Math.SQRT2]];
  for (let k = 0; k <= 24; k++) { const a = (45 - (270 * k) / 24) * D2R; drop.push([cx + r * Math.cos(a), cz + r * Math.sin(a)]); }
  b.prism(FY(), xz(rect(0, 0, 14, 12)), null, 0, 5, { holes: [{ c: [0, 0], shape: xz(drop), depth: 5 }] });
  b.line("s w", [...drop, drop[0]].map(([x, z]) => [x, 5, z] as V3));
  return b;
};
I.splitFace = () => {
  const b = new Ic();
  b.box(0, 0, 0, 12, 12, 8);
  b.face("g", [[0, 0, 8], [12, 0, 8], [12, 6.5, 8], [0, 3.5, 8]], ' opacity=".28"');
  b.line("s", [[0, 3.5, 8], [12, 6.5, 8]]);
  return b;
};
I.paint = () => {
  const b = new Ic();
  b.box(0, 0, 0, 11, 11, 8);
  b.face("g", [[0, 0, 8], [11, 0, 8], [11, 11, 8], [0, 11, 8]], ' opacity=".45"');
  // a brush, its bristles (in the highlight: the paint) on the top
  const f = along([7, 6.5, 8.3], [0.3, -0.62, 0.72]);
  b.frustum(f, 0, 0, 2.3, 1.7, 0, 3.2, { seg: 18, sideCls: "h", caps: "none", edges: false });
  b.cyl(f, 0, 0, 1.75, 3.2, 5.4, { seg: 18 });
  b.cyl(f, 0, 0, 1.15, 5.4, 12.5, { seg: 14, shift: 1 });
  return b;
};

// ------------------------------------------------ bodies
I.move = () => {
  const b = new Ic();
  b.plane([[-9, 0, 8], [-1, 0, 8], [-1, 8, 8], [-9, 8, 8]], { opacity: 0.1, line: "s w d" });
  b.line("s w d", [[-1, 8, 8], [-1, 8, 0], [-9, 8, 0], [-9, 8, 8]]);
  b.line("s w d", [[-1, 0, 8], [-1, 0, 0], [-1, 8, 0]]);
  b.box(2, 0, 0, 10, 8, 8);
  b.arrow([[-5, 4, 8], [6.6, 4, 8]], 3.2);
  return b;
};
I.pattern = () => {
  const b = new Ic(), s = 5.6, g = 7.4;
  for (const [x, y] of [[0, 0], [g, 0], [0, g], [g, g]] as V2[]) b.box(x, y, 0, x + s, y + s, s);
  return b;
};
I.mirror = () => {
  // flat: the part, the mirror line, and its copy (dashed) the other side
  const b = new Ic();
  const L: V2[] = [[-11, 12], [-1.8, 12], [-1.8, 7.6], [-6.4, 7.6], [-6.4, 0], [-11, 0]];
  b.path("l", L);
  b.path("e", L);
  b.path("s w d", [[0, -2], [0, 14]], false);
  b.path("e d", L.map(([x, y]) => [-x, y] as V2));
  return b;
};
I.size = () => {
  const b = new Ic(), S = 12, s = 6.5;
  const C = (x: number, y: number, z: number): V3 => [x, y, z];
  b.line("s w d", [C(0, S, S), C(S, S, S), C(S, 0, S), C(0, 0, S), C(0, S, S), C(0, S, 0), C(S, S, 0), C(S, 0, 0), C(S, 0, S)]);
  b.line("s w d", [C(S, S, S), C(S, S, 0)]);
  b.box(0, 0, 0, s, s, s);
  b.arrow([C(s + 0.4, 0, s + 0.4), C(S - 0.6, 0, S - 0.6)], 3);
  return b;
};
I.combine = () => {
  const b = new Ic();
  b.box(0, 0, 0, 10, 10, 9);
  b.cyl(FZ(), 10, 5, 4.4, 0, 12);
  return b;
};
I.split = () => {
  const b = new Ic();
  b.box(0, 0, 0, 4.6, 11, 10);
  b.face("g", [[4.6, 0, 0], [4.6, 11, 0], [4.6, 11, 10], [4.6, 0, 10]], ' opacity=".25"');
  b.box(7.2, 0, 0, 11.8, 11, 10);
  b.line("s w d", [[5.9, -1.5, 11.5], [5.9, 12.5, 11.5]]);
  return b;
};
I.deleteBody = () => {
  // the body, and a big ✕ beside it on its own badge
  const b = new Ic();
  b.box(0, 0, 0, 8, 8, 8);
  const c = proj([8, 8, 0]), R = 5.2, k = 2.5;
  const at2 = (dx: number, dy: number): V2 => [c[0] + 2.4 + dx, c[1] + 0.6 + dy];
  b.path("p", circ(at2(0, 0)[0], at2(0, 0)[1], R, 32)).path("e", circ(at2(0, 0)[0], at2(0, 0)[1], R, 32));
  b.path("k", [at2(-k, -k), at2(k, k)], false, ' stroke-width="2.2"').path("k", [at2(k, -k), at2(-k, k)], false, ' stroke-width="2.2"');
  return b;
};
// ------------------------------------------------ printing
I.orient = () => {
  const b = new Ic();
  b.box(-3, -3, -1.2, 15, 13, 0, { shift: 2 });
  const sq: V2[] = [[0, 0], [8, 0], [8, 8], [0, 8]].map(([x, z]) => { const a = 28 * D2R, dx = x - 4, dz = z - 4; return [4 + 5.2 + dx * Math.cos(a) - dz * Math.sin(a), 6.2 + dx * Math.sin(a) + dz * Math.cos(a)] as V2; });
  b.prism(FY(), xz(sq), null, 1, 9);
  const c = proj([9, 5, 7]);
  const arc = Array.from({ length: 16 }, (_, i) => { const a = (-150 + (120 * i) / 15) * D2R; return [c[0] + 9.5 * Math.cos(a), c[1] + 9.5 * Math.sin(a)] as V2; });
  b.arrow(arc, 3.1);
  return b;
};
I.supports = () => {
  const b = new Ic();
  b.box(-1.5, -1.5, -1, 15, 7.5, 0, { shift: 2 });
  for (const x of [7.2, 10.4]) b.line("s w d", [[x, 3, 0], [x, 3, 8]]);
  b.prism(FY(), xz([[0, 0], [4.2, 0], [4.2, 8], [13.5, 8], [13.5, 11.5], [0, 11.5]]), null, 0, 6);
  return b;
};
I.printer = () => {
  const b = new Ic();
  b.box(-2.2, 6, 0, -0.6, 8, 16, { shift: 1 });
  b.box(0, 0, 0, 16, 14, 1.3, { shift: 2 });
  b.box(5, 4.5, 1.3, 10.5, 10, 5.4);
  b.box(-2.2, 6, 14.2, 18.2, 8, 16, { shift: 1 });
  b.frustum(FZ(), 7.75, 7.25, 0, 1.6, 7.2, 9.4, { seg: 18, edges: false });
  b.box(5.3, 4.8, 9.4, 10.2, 9.7, 14.2);
  b.box(16.6, 6, 0, 18.2, 8, 14.2, { shift: 1 });
  return b;
};

// ------------------------------------------------ construction geometry
const SQ = (z: number, s = 12, x0 = 0, y0 = 0): V3[] => [[x0, y0, z], [x0 + s, y0, z], [x0 + s, y0 + s, z], [x0, y0 + s, z]];
const solidPlane = (b: Ic, pts: V3[]) => { b.face("m", pts, ' opacity=".85"'); b.face("e", pts); };
I.construct = () => {
  const b = new Ic();
  b.line("s w d", [[6, 6, -6], [6, 6, 0]]);
  solidPlane(b, SQ(0));
  b.line("s w d", [[6, 6, 0], [6, 6, 11]]);
  b.dot("h", [6, 6, 8.5], 1.9);
  return b;
};
I.cPlaneOffset = () => {
  const b = new Ic();
  solidPlane(b, SQ(0));
  b.arrow([[6, 6, 0.6], [6, 6, 8.6]], 3);
  b.plane(SQ(9), { line: "s w d" });
  return b;
};
I.cPlaneAngle = () => {
  const b = new Ic();
  solidPlane(b, SQ(0));
  // hinged on the front right edge, leaning back over the flat one like an opening lid
  const a = 42, L = 10.5, c = Math.cos(a * D2R) * L, z = Math.sin(a * D2R) * L;
  b.plane([[12, 0, 0], [12, 12, 0], [12 - c, 12, z], [12 - c, 0, z]], { line: "s w d", opacity: 0.2 });
  b.line("s w", arc3(FY(), 0, 12, 6.5, 12, -90, a - 90, 10));
  return b;
};
I.cPlaneMid = () => {
  const b = new Ic();
  solidPlane(b, SQ(0));
  b.plane(SQ(5.5), { line: "s w d", opacity: 0.22 });
  b.face("m", SQ(11), ' opacity=".55"'); b.face("e", SQ(11));
  return b;
};
I.cPlane3 = () => {
  const b = new Ic();
  const P: V3[] = [[0, 12, 0], [12, 12, 4], [12, 0, 11], [0, 0, 7]];
  b.plane(P, { line: "s w d", opacity: 0.2 });
  for (const p of [P[0], P[1], P[2]]) b.dot("h", p, 1.9);
  return b;
};
I.cPlaneTangent = () => {
  const b = new Ic();
  b.cyl(FZ(), 0, 0, 5.4, 0, 11);
  b.plane([[5.4, -6.5, -0.5], [5.4, 6.5, -0.5], [5.4, 6.5, 11.5], [5.4, -6.5, 11.5]], { line: "s w d", opacity: 0.2 });
  b.line("s", [[5.4, 0, 0], [5.4, 0, 11]]);
  return b;
};
I.cAxis = () => {
  const b = new Ic();
  b.line("s w d", [[0, 0, -4.5], [0, 0, 0]]);
  b.cyl(FZ(), 0, 0, 5.6, 0, 8);
  b.line("s w d", [[0, 0, 8], [0, 0, 15]]);
  return b;
};
I.cAxis2 = () => {
  const b = new Ic();
  b.box(0, 0, 0, 12, 12, 3, { shift: 1 });
  const A: V3 = [0, 12, 3], B: V3 = [12, 0, 3], d = sub(B, A);
  b.line("s w d", [add(A, mul(d, -0.28)), add(B, mul(d, 0.28))]);
  b.dot("h", A, 2); b.dot("h", B, 2);
  return b;
};
I.cAxisNormal = () => {
  const b = new Ic();
  solidPlane(b, SQ(0));
  b.arrow([[6, 6, 0], [6, 6, 13]], 3.2);
  return b;
};
I.cAxisPlanes = () => {
  const b = new Ic();
  b.face("m", [[0, 6, 0], [6, 6, 0], [6, 6, 11], [0, 6, 11]], ' opacity=".7"');
  b.face("l", [[6, 0, 0], [6, 6, 0], [6, 6, 11], [6, 0, 11]], ' opacity=".7"');
  b.face("l", [[6, 6, 0], [6, 12, 0], [6, 12, 11], [6, 6, 11]], ' opacity=".7"');
  b.face("m", [[6, 6, 0], [12, 6, 0], [12, 6, 11], [6, 6, 11]], ' opacity=".7"');
  for (const p of [[[0, 6, 0], [12, 6, 0], [12, 6, 11], [0, 6, 11]], [[6, 0, 0], [6, 12, 0], [6, 12, 11], [6, 0, 11]]] as V3[][]) b.face("e", p);
  b.line("s", [[6, 6, -2], [6, 6, 13]]);
  return b;
};
I.cPoint = () => {
  const b = new Ic();
  solidPlane(b, SQ(0));
  b.line("s w", [[6, 1.5, 0], [6, 10.5, 0]]);
  b.line("s w", [[1.5, 6, 0], [10.5, 6, 0]]);
  b.dot("h", [6, 6, 0], 2.3);
  return b;
};
I.cPointMid = () => {
  const b = new Ic();
  b.box(0, 0, 0, 13, 7, 6);
  b.line("s", [[0, 7, 6], [13, 7, 6]]);
  b.dot("e", [0, 7, 6], 1.1); b.dot("e", [13, 7, 6], 1.1);
  b.dot("h", [6.5, 7, 6], 2.1);
  return b;
};

// ------------------------------------------------ inspect
I.measure = () => {
  const b = new Ic();
  b.box(0, 0, 0, 13, 7, 6);
  b.line("s w", [[0, 7, 6.6], [0, 7, 11]]);
  b.line("s w", [[13, 7, 6.6], [13, 7, 11]]);
  b.arrow([[0.2, 7, 9.6], [12.8, 7, 9.6]], 2.9, "", true);
  return b;
};
I.section = () => {
  const b = new Ic(), X = 6;
  b.box(0, 0, 0, X, 12, 11);
  b.face("g", [[X, 0, 0], [X, 12, 0], [X, 12, 11], [X, 0, 11]], ' opacity=".22"');
  for (let c = 2.5; c < 23; c += 3) {
    const pts: V3[] = [];
    const y0 = Math.max(0, c - 11), y1 = Math.min(12, c);
    if (y1 - y0 < 0.3) continue;
    pts.push([X, y0, c - y0], [X, y1, c - y1]);
    b.line("s w", pts, ' opacity=".55"');
  }
  b.line("s w d", [[X, 0, 11], [12, 0, 11], [12, 12, 11], [X, 12, 11]]);
  b.line("s w d", [[12, 0, 11], [12, 0, 0], [12, 12, 0], [12, 12, 11]]);
  b.line("s w d", [[12, 12, 0], [X, 12, 0]]);
  return b;
};
I.props = () => {
  // a part on a weighing scale
  const b = new Ic();
  b.box(-7, -7, 0, 7, 7, 2.4, { shift: 1 });
  b.cyl(FZ(), 0, 0, 1.5, 2.4, 4.4, { shift: 1 });
  b.box(-8.5, -8.5, 4.4, 8.5, 8.5, 5.6);
  b.box(-3.8, -3.8, 5.6, 3.8, 3.8, 13);
  return b;
};
I.interfere = () => {
  const b = new Ic();
  b.box(0, 0, 0, 9, 9, 9);
  b.box(5, 5, 3, 14, 14, 12);
  const o: V3[][] = [
    [[5, 5, 9], [9, 5, 9], [9, 9, 9], [5, 9, 9]],
    [[5, 9, 3], [9, 9, 3], [9, 9, 9], [5, 9, 9]],
    [[9, 5, 3], [9, 9, 3], [9, 9, 9], [9, 5, 9]],
  ];
  for (const f of o) b.face("h", f, ' opacity=".42"');
  b.line("s w", [[5, 9, 9], [9, 9, 9], [9, 5, 9]]);
  b.line("s w", [[9, 9, 9], [9, 9, 3]]);
  return b;
};
I.clearance = () => {
  const b = new Ic(), hz = 4.2;
  b.box(0, 0, 0, 14, 14, hz, { holes: [{ c: [7, 7], r: 4.5 }], inner: () => { b.cyl(FZ(), 7, 7, 3, 0, hz, { caps: "none", edges: false }); } });
  b.cyl(FZ(), 7, 7, 3, hz, 10.5);
  b.line("s w", arc3(FZ(), 7, 7, 4.5, hz, 0, 360, 40));
  return b;
};
I.thin = () => {
  const b = new Ic();
  b.box(-7, 0, -2.4, 9, 12, 0, { shift: 1 });
  b.arrow([[-7, 6, 7], [-0.5, 6, 7]], 3);
  b.box(0, 0, 0, 1.6, 12, 12);
  b.arrow([[9, 6, 7], [2.2, 6, 7]], 3);
  return b;
};

// ================================================================ the rest of the interface
// Sketch tools are drawn on a sheet lying flat (as the Sketch icon is); sketch constraints on a sheet standing up
// facing you, so "horizontal" and "vertical" read the way they do on the screen.
const PZ = 0.9;
const plate = (b: Ic, s = 14) => b.box(0, 0, 0, s, s, PZ, { shift: 1 });
const onP = (pts: V2[]): V3[] => pts.map(([u, v]) => [u, v, PZ]);
const pCirc = (cx: number, cy: number, r: number, a0 = 0, a1 = 360, n = 36) => arc3(FZ(), cx, cy, r, PZ, a0, a1, n);
const board = (b: Ic, s = 14) => b.box(0, -1, 0, s, 0, s, { shift: 1 });
const onB = (pts: V2[]): V3[] => pts.map(([u, v]) => [u, 0, v]);
const bCirc = (cx: number, cz: number, r: number, a0 = 0, a1 = 360, n = 36): V3[] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / n) * D2R; return [cx + r * Math.cos(a), 0, cz + r * Math.sin(a)] as V3; });

// ------------------------------------------------ the tool menus
I.create = () => new Ic().box(0, 0, 0, 10, 10, 10);
I.modify = () => {
  // a block with one edge rounded and one bevelled: what the Modify tools do to a part
  const b = new Ic(), p: V2[] = [[0, 0], [12, 0], [12, 5]];
  for (let k = 1; k < 8; k++) { const a = (k / 8) * 90 * D2R; p.push([7 + 5 * Math.cos(a), 5 + 5 * Math.sin(a)]); }
  p.push([7, 10], [3, 10], [0, 7]);
  b.prism(FY(), xz(p), null, 0, 10, { smooth: (i) => i >= 3 && i <= 9 });
  const a = 45 * D2R;
  b.line("s", [[7 + 5 * Math.cos(a), 0.5, 5 + 5 * Math.sin(a)], [7 + 5 * Math.cos(a), 10, 5 + 5 * Math.sin(a)]]);
  b.line("s w", [[1.5, 0.5, 8.5], [1.5, 10, 8.5]]);
  return b;
};
I.inspect = () => {
  // a ruler standing on its edge
  const b = new Ic();
  b.box(0, 0, 0, 18, 1.8, 5.5);
  for (let k = 1; k < 9; k++) { const x = k * 2; b.line("cs", [[x, 1.8, 5.5], [x, 1.8, 5.5 - (k % 2 ? 1.8 : 3.2)]], ' stroke-width="1"'); }
  return b;
};
I.file = () => {
  // a page standing up, its corner folded
  const b = new Ic(), f = 4;
  b.prism(FY(), xz([[0, 0], [11, 0], [11, 15 - f], [11 - f, 15], [0, 15]]), null, 0, 1.2);
  b.face("t", [[11, 1.2, 15 - f], [11 - f, 1.2, 15 - f], [11 - f, 1.2, 15]]);
  b.face("e", [[11, 1.2, 15 - f], [11 - f, 1.2, 15 - f], [11 - f, 1.2, 15]]);
  for (const z of [9, 6.5, 4]) b.line("s w", [[2, 1.2, z], [9, 1.2, z]], ' opacity=".7"');
  return b;
};
I.settings = () => {
  // a cog standing up (the Gear tool's gear lies flat, with finer teeth)
  const b = new Ic(), n = 8, ro = 8, ri = 6, T = (Math.PI * 2) / n, pts: V2[] = [];
  for (let k = 0; k < n; k++) {
    const a = k * T;
    for (const [rr, f] of [[ri, 0], [ro, 0.1], [ro, 0.4], [ri, 0.5]] as [number, number][]) pts.push([rr * Math.cos(a + f * T), rr * Math.sin(a + f * T)]);
  }
  b.prism(FY(), pts, null, 0, 3.4, { holes: [{ c: [0, 0], r: 2.8 }] });
  return b;
};

// ------------------------------------------------ sketch tools (on a sheet standing up, so the shape reads at a small size)
I.line = () => { const b = new Ic(); board(b); b.line("s", onB([[2.5, 11.5], [11.5, 2.5]])); b.dot("h", [2.5, 0, 11.5], 1.7); b.dot("h", [11.5, 0, 2.5], 1.7); return b; };
I.rect = () => { const b = new Ic(); board(b); b.path("s", onB(rect(2.5, 3.5, 11.5, 10.5)).map(proj)); return b; };
I.rectCenter = () => {
  const b = new Ic(); board(b);
  b.path("s", onB(rect(2.5, 3.5, 11.5, 10.5)).map(proj));
  b.dot("h", [7, 0, 7], 1.5);
  b.line("s w d", onB([[7, 7], [11.5, 10.5]]));
  return b;
};
I.circle = () => { const b = new Ic(); board(b); b.line("s", bCirc(7, 7, 4.8)); b.dot("h", [7, 0, 7], 1.4); return b; };
I.arc = () => {
  const b = new Ic(); board(b);
  const pts = bCirc(8.5, 8.5, 6, 180, 270, 20);
  b.line("s", pts); b.dot("h", pts[0], 1.6); b.dot("h", pts[pts.length - 1], 1.6);
  return b;
};
I.spline = () => {
  const b = new Ic(); board(b);
  const P = (t: number): V2 => [2 + 10 * t, 7 + 3.6 * Math.sin(t * Math.PI * 2)];
  b.line("s", onB(Array.from({ length: 25 }, (_, i) => P(i / 24))));
  for (const t of [0, 0.5, 1]) { const q = P(t); b.dot("h", [q[0], q[1], PZ], 1.5); }
  return b;
};
I.polygon = () => { const b = new Ic(); board(b); b.path("s", onB(circ(7, 7, 5.2, 5, -90 * D2R)).map(proj)); return b; };
I.slot = () => { const b = new Ic(); board(b); b.path("s", onB(rrect(1.8, 4.6, 12.2, 9.4, 2.4, 8)).map(proj)); return b; };
I.point = () => {
  const b = new Ic(); board(b);
  b.line("s w", onB([[7, 3], [7, 11]]), ' opacity=".45"'); b.line("s w", onB([[3, 7], [11, 7]]), ' opacity=".45"');
  b.dot("h", [7, 0, 7], 2.4);
  return b;
};
I.dimension = () => {
  const b = new Ic(); board(b);
  b.line("s w", onB([[2.5, 4], [2.5, 10]])); b.line("s w", onB([[11.5, 4], [11.5, 10]]));
  b.arrow(onB([[2.7, 7], [11.3, 7]]), 2.8, "", true);
  return b;
};
I.trim = () => {
  const b = new Ic(); board(b);
  b.line("s", onB([[1.5, 7], [5.2, 7]])); b.line("s", onB([[8.8, 7], [12.5, 7]]));
  b.line("s w d", onB([[5.2, 7], [8.8, 7]]), ' opacity=".55"');
  b.line("s w", onB([[4.5, 12], [9.5, 2]]));
  return b;
};
I.offset = () => {
  const b = new Ic(); board(b);
  b.path("s", onB(rect(4.5, 4.5, 9.5, 9.5)).map(proj));
  b.path("s w d", onB(rrect(1.8, 1.8, 12.2, 12.2, 2, 5)).map(proj));
  return b;
};
I.project = () => {
  // a block in front of the sheet, its outline dropped onto it
  const b = new Ic(); board(b);
  b.path("s", onB(rect(3.5, 3.5, 10.5, 10.5)).map(proj));
  for (const [x, z] of [[3.5, 10.5], [10.5, 10.5], [10.5, 3.5]] as V2[]) b.line("s w d", [[x, 5, z], [x, 0.2, z]], ' opacity=".6"');
  b.box(3.5, 5, 3.5, 10.5, 9, 10.5);
  return b;
};
I.photo = () => {
  // a photo pinned to the sheet: a hill and the sun
  const b = new Ic(); board(b);
  b.box(2, 0, 2.5, 12, 0.6, 11.5);
  const y = 0.6;
  b.line("s w", [[2.6, y, 3.2], [6.5, y, 7.5], [9, y, 5.5], [11.4, y, 9]]);
  b.dot("h", [9.4, y, 9.6], 1.4);
  return b;
};
I.construction = () => { const b = new Ic(); board(b); b.line("s d", onB([[2.5, 11.5], [11.5, 2.5]])); return b; };

// ------------------------------------------------ sketch constraints (on a sheet standing up)
I.horizontal = () => { const b = new Ic(); board(b); b.line("s", onB([[2, 7], [12, 7]])); b.line("s w", onB([[4.5, 4], [9.5, 4]]), ' opacity=".45"'); return b; };
I.vertical = () => { const b = new Ic(); board(b); b.line("s", onB([[7, 2], [7, 12]])); b.line("s w", onB([[10, 4.5], [10, 9.5]]), ' opacity=".45"'); return b; };
I.coincident = () => {
  const b = new Ic(); board(b);
  b.line("s w", onB([[2, 2], [6, 6]])); b.line("s w", onB([[12, 12], [8, 8]]));
  b.line("s", bCirc(7, 7, 1.9, 0, 360, 20));
  return b;
};
I.parallel = () => { const b = new Ic(); board(b); b.line("s", onB([[2.5, 3], [8.5, 12]])); b.line("s", onB([[6, 2], [12, 11]])); return b; };
I.perpendicular = () => {
  const b = new Ic(); board(b);
  b.line("s", onB([[2, 2.5], [12, 2.5]])); b.line("s", onB([[7, 2.5], [7, 12]]));
  b.line("s w", onB([[7, 5], [9.5, 5], [9.5, 2.5]]), ' opacity=".6"');
  return b;
};
I.equal = () => { const b = new Ic(); board(b); b.line("s", onB([[2.5, 9], [11.5, 9]])); b.line("s", onB([[2.5, 5], [11.5, 5]])); return b; };
I.tangent = () => { const b = new Ic(); board(b); b.line("s", bCirc(7, 5.6, 3.8)); b.line("s", onB([[1.5, 9.4], [12.5, 9.4]])); return b; };
I.fix = () => {
  // a pin stuck in the sheet
  const b = new Ic(); plate(b);
  b.cyl(FZ(), 7, 7, 0.6, PZ, 6.5, { seg: 12, edges: false });
  b.frustum(FZ(), 7, 7, 3.4, 2.4, 6.5, 8.2);
  b.cyl(FZ(), 7, 7, 1.6, 8.2, 12);
  return b;
};
I.midpoint = () => {
  const b = new Ic(); board(b);
  b.line("s w", onB([[2, 3], [12, 11]]));
  b.line("s w", onB([[5.5, 9.5], [8.5, 4.5]]), ' opacity=".55"');
  b.dot("h", [7, 0, 7], 1.9);
  return b;
};
I.concentric = () => { const b = new Ic(); board(b); b.line("s", bCirc(7, 7, 5.2)); b.line("s", bCirc(7, 7, 2.2, 0, 360, 24)); return b; };
I.onEntity = () => {
  const b = new Ic(); board(b);
  b.line("s w", bCirc(11, 1.5, 9.5, 95, 175, 20));
  const a = 135 * D2R; b.dot("h", [11 + 9.5 * Math.cos(a), 0, 1.5 + 9.5 * Math.sin(a)], 2);
  return b;
};
I.symmetric = () => {
  const b = new Ic(); board(b);
  b.line("s w d", onB([[7, 1.5], [7, 12.5]]));
  b.dot("h", [3, 0, 7], 1.9); b.dot("h", [11, 0, 7], 1.9);
  return b;
};
/** a padlock: its body, the shackle over it */
const padlock = (b: Ic, open = false) => {
  const lift = open ? 2 : 0;
  const sh: V3[] = Array.from({ length: 17 }, (_, i) => { const a = (i / 16) * Math.PI; return [3 * Math.cos(a), 2, 11.5 + lift + 3 * Math.sin(a)] as V3; });
  b.line("ls", [[3, 2, 7.5], ...sh, [-3, 2, 7.5 + lift]], ' stroke-width="2.4"');
  b.line("e", [[3, 2, 7.5], ...sh, [-3, 2, 7.5 + lift]]);
  b.box(-5, 0, 0, 5, 4, 8.2);
  return b;
};
I.lock = () => { const b = new Ic(); padlock(b); b.dot("c", [0, 4, 4.4], 1.3); return b; };
I.dofDone = () => { const b = new Ic(); padlock(b); b.line("s", [[-2.6, 4, 4.2], [-0.6, 4, 2.4], [2.8, 4, 6]]); return b; };
I.dofFree = () => {
  const b = new Ic(); board(b);
  b.arrow(onB([[1.5, 7], [12.5, 7]]), 2.8, "", true);
  b.arrow(onB([[7, 1.5], [7, 12.5]]), 2.8, "", true);
  return b;
};
I.unjoin = () => {
  const b = new Ic(); board(b);
  b.line("s w", onB([[1.5, 3], [5, 7]])); b.line("s w", onB([[12.5, 3], [9, 7]]));
  b.dot("h", [5, 0, 7], 1.6); b.dot("h", [9, 0, 7], 1.6);
  return b;
};
I.cons = () => {
  const b = new Ic(); board(b);
  b.line("s", onB([[3.5, 3.5], [10.5, 3.5]])); b.line("s", onB([[7, 3.5], [7, 10.5]]));
  return b;
};

// ------------------------------------------------ commands and views
I.layers = () => {
  const b = new Ic();
  for (const [z, sh] of [[0, 2], [3.4, 1], [6.8, 0]] as [number, number][]) b.box(0, 0, z, 12, 12, z + 1.6, { shift: sh });
  return b;
};
I.timeline = () => {
  // a clock standing up, its hands
  const b = new Ic(), f = FY([0, 0, 0]);
  b.cyl(f, 0, 0, 7, 0, 2.2);
  b.line("s", [at(f, 0, 0, 2.3), at(f, 5, 0, 2.3)]);
  b.line("s", [at(f, 0, 0, 2.3), at(f, 0, 3.6, 2.3)]);
  b.dot("h", at(f, 0, 0, 2.3), 1.3);
  return b;
};
I.home = () => {
  const b = new Ic();
  b.box(0, 0, 0, 10, 10, 7);
  b.prism(FX([0, 0, 0]), [[0, 7], [10, 7], [5, 12]], null, -0.6, 10.6);
  b.box(4, 8.6, 0, 6.5, 10, 4, { shift: 2 });
  return b;
};
I.fit = () => {
  const b = new Ic(), S = 14, k = 3.2;
  b.box(4, 4, 4, 10, 10, 10);
  const C: V3[] = [[0, 0, S], [S, 0, S], [S, S, S], [0, S, S], [S, 0, 0], [S, S, 0], [0, S, 0]];
  for (const c of C) {
    for (const ax of [0, 1, 2]) { const d: V3 = [0, 0, 0]; d[ax] = c[ax] > 0 ? -k : k; b.line("s w", [c, add(c, d)]); }
  }
  return b;
};
I.ortho = () => {
  const b = new Ic();
  b.box(0, 0, 0, 10, 10, 10);
  for (const z of [3, 7]) b.line("s w", [[10, -0.5, z], [10, -0.5, z], [16, -0.5, z]], ' opacity=".7"');
  return b;
};
I.persp = () => {
  // a box seen up close: its far end smaller, its edges running to a point
  const b = new Ic();
  b.prism(FX(), rect(0, 0, 10, 10), rect(2.6, 2.6, 7.4, 7.4), 0, 10);
  b.line("s w d", [[10, 2.6, 7.4], [16, 5, 5]]); b.line("s w d", [[10, 7.4, 2.6], [16, 5, 5]]);
  b.dot("h", [16, 5, 5], 1.4);
  return b;
};
I.grid = () => {
  const b = new Ic(); plate(b, 14);
  for (const k of [3.5, 7, 10.5]) { b.line("s w", onP([[k, 0.6], [k, 13.4]]), ' opacity=".7"'); b.line("s w", onP([[0.6, k], [13.4, k]]), ' opacity=".7"'); }
  return b;
};
I.snap = () => {
  // a horseshoe magnet standing up, its poles lit
  const b = new Ic(), U: V2[] = [[-6, 13], [-6, 6]];
  for (let k = 0; k <= 16; k++) { const a = Math.PI + (k / 16) * Math.PI; U.push([6 * Math.cos(a), 6 + 6 * Math.sin(a)]); }
  U.push([6, 13], [2.6, 13], [2.6, 6]);
  for (let k = 16; k >= 0; k--) { const a = Math.PI + (k / 16) * Math.PI; U.push([2.6 * Math.cos(a), 6 + 2.6 * Math.sin(a)]); }
  U.push([-2.6, 13]);
  b.prism(FY(), xz(U.map(([x, z]) => [x, -z + 13] as V2)), null, 0, 3.4, { smooth: (i) => (i > 1 && i < 19) || (i > 21 && i < 39) });
  for (const x0 of [-6, 2.6]) b.prism(FY(), xz(rect(x0, 0, x0 + 3.4, 2.8)), null, 0, 3.5, { sideCls: "h", capCls: "h", edges: false });
  return b;
};
I.sun = () => {
  const b = new Ic();
  b.ball([0, 0, 0], 5.6);
  const c = proj([0, 0, 0]);
  for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2; b.path("s w", [[c[0] + 7.3 * Math.cos(a), c[1] + 7.3 * Math.sin(a)], [c[0] + 9.6 * Math.cos(a), c[1] + 9.6 * Math.sin(a)]], false); }
  return b;
};
I.look = () => {
  // an eye: a ball, its iris looking at you
  const b = new Ic();
  b.ball([0, 0, 0], 8);
  const c = proj([0, 0, 0]);
  b.path("c", circ(c[0] + 1.2, c[1] + 1.4, 3.4, 28)); b.path("h", circ(c[0] + 1.2, c[1] + 1.4, 1.5, 20));
  return b;
};
I.xray = () => {
  // a see-through block with a threaded hole inside it, the thread seen through the walls
  const b = new Ic(), r = 3.4, H = 12;
  b.box(-7, -7, 0, 7, 7, H, { opacity: 0.3 });
  b.cyl(FZ(), 0, 0, r, 0, H, { caps: "none" });
  threads(b, r, 0.5, H - 0.5, 2.8);
  b.path("c", circ(0, 0, r, 36).map(([x, y]) => proj([x, y, H])));
  b.path("e", circ(0, 0, r, 36).map(([x, y]) => proj([x, y, H])));
  // the block's own edges, in front
  b.line("e", [[-7, 7, H], [7, 7, H], [7, -7, H], [-7, -7, H], [-7, 7, H]]);
  b.line("e", [[-7, 7, 0], [7, 7, 0], [7, -7, 0]]);
  b.line("e", [[-7, 7, 0], [-7, 7, H]]); b.line("e", [[7, 7, 0], [7, 7, H]]); b.line("e", [[7, -7, 0], [7, -7, H]]);
  b.line("e d", [[-7, -7, 0], [-7, 7, 0]]); b.line("e d", [[-7, -7, 0], [7, -7, 0]]); b.line("e d", [[-7, -7, 0], [-7, -7, H]]);
  return b;
};
I.component = () => {
  const b = new Ic();
  b.box(0, 0, 0, 6, 6, 6);
  b.line("s w", [[6, 3, 3], [11, 3, 3], [11, 8, 3]]);
  b.box(8, 8, 0, 14, 14, 6);
  return b;
};
/** a slider track lying flat, its knob at t (0..1) */
const sliderTrack = (b: Ic, y: number, t: number, L = 12) => {
  b.box(0, y, 0, L, y + 1.4, 0.8, { shift: 1, edges: false });
  b.cyl(FZ(), L * t, y + 0.7, 1.9, 0.8, 2.6, { seg: 20 });
};
I.params = () => { const b = new Ic(); for (const [y, t] of [[0, 0.3], [4.2, 0.75], [8.4, 0.45]] as V2[]) sliderTrack(b, y, t); return b; };
I.sliders = () => {
  const b = new Ic(); board(b);
  for (const [z, t] of [[10.5, 0.7], [7, 0.3], [3.5, 0.55]] as V2[]) { b.line("s w", onB([[1.5, z], [12.5, z]]), ' opacity=".5"'); b.dot("h", [1.5 + 11 * t, 0, z], 1.9); }
  return b;
};
I.tune = () => {
  // three posts with a collar each at a different height
  const b = new Ic();
  for (const [x, z] of [[0, 3.5], [5, 8], [10, 5.5]] as V2[]) {
    b.cyl(FZ(), x, 0, 0.7, 0, 12, { seg: 12, edges: false });
    b.cyl(FZ(), x, 0, 2, z - 1.2, z + 1.2, { seg: 20 });
  }
  return b;
};
/** steps in a row (blocks), the first n of them in the model */
const steps = (b: Ic, n: number) => { for (let k = 0; k < 4; k++) b.box(k * 4.2, 0, 0, k * 4.2 + 3.2, 4, 3.2, { opacity: k < n ? 1 : 0.4 }); };
I.rollback = () => {
  const b = new Ic(); steps(b, 2);
  b.line("s", [[7.9, 2, 0], [7.9, 2, 8]]);
  b.arrow([[12, 2, 7.5], [3, 2, 7.5]], 2.8);
  return b;
};
I.toEnd = () => {
  const b = new Ic(); steps(b, 4);
  b.arrow([[0.5, 2, 7.5], [15.6, 2, 7.5]], 2.8);
  b.line("s", [[16.3, 2, 0], [16.3, 2, 9]]);
  return b;
};
I.suppress = () => {
  // the step's part, and a big ⊘ beside it on its own badge
  const b = new Ic();
  b.box(0, 0, 0, 8, 8, 8);
  const c = proj([8, 8, 0]), R = 5.2, q = 3.3;
  const o: V2 = [c[0] + 2.4, c[1] + 0.6];
  b.path("p", circ(o[0], o[1], R, 32)).path("e", circ(o[0], o[1], R, 32));
  b.path("k", circ(o[0], o[1], R - 1.8, 32), true, ' stroke-width="1.9"');
  b.path("k", [[o[0] - q * 0.72, o[1] + q * 0.72], [o[0] + q * 0.72, o[1] - q * 0.72]], false, ' stroke-width="1.9"');
  return b;
};
I.reference = () => {
  const b = new Ic();
  b.box(0, 0, 0, 10, 10, 10, { opacity: 0.35, edges: false });
  b.line("s w d", [[0, 10, 10], [10, 10, 10], [10, 0, 10], [0, 0, 10], [0, 10, 10], [0, 10, 0], [10, 10, 0], [10, 0, 0], [10, 0, 10]]);
  b.line("s w d", [[10, 10, 10], [10, 10, 0]]);
  return b;
};
I.overhang = () => {
  const b = new Ic();
  b.box(-1.5, -1.5, -1, 15, 7.5, 0, { shift: 2 });
  b.prism(FY(), xz([[0, 0], [4.2, 0], [4.2, 7], [13.5, 7], [13.5, 11], [0, 11]]), null, 0, 6);
  b.face("h", [[4.2, 0, 7], [13.5, 0, 7], [13.5, 6, 7], [4.2, 6, 7]], ' opacity=".35"');
  b.line("s w", [[4.2, 6, 7], [13.5, 6, 7]]);
  return b;
};
I.flip = () => {
  const b = new Ic();
  b.box(0, 0, 0, 12, 12, 1.6);
  const c = proj([6, 6, 1]);
  b.arrow(Array.from({ length: 14 }, (_, i) => { const a = (200 + (140 * i) / 13) * D2R; return [c[0] + 9 * Math.cos(a), c[1] - 1 + 6 * Math.sin(a)] as V2; }), 2.8);
  b.arrow(Array.from({ length: 14 }, (_, i) => { const a = (20 + (140 * i) / 13) * D2R; return [c[0] + 9 * Math.cos(a), c[1] + 2 + 6 * Math.sin(a)] as V2; }), 2.8);
  return b;
};
I.rotate3 = () => {
  const b = new Ic();
  b.box(-4, -4, 0, 4, 4, 8);
  b.arrow(arc3(FZ(), 0, 0, 8.5, 4, 150, -110, 30), 3);
  return b;
};
I.picks = () => {
  // a list on a sheet, the first two ticked
  const b = new Ic(); board(b);
  for (const [z, on] of [[10.5, 1], [7, 1], [3.5, 0]] as [number, number][]) {
    if (on) b.line("s", onB([[1.8, z], [2.9, z - 1.1], [4.8, z + 1]]));
    else b.dot("h", [3.2, 0, z], 1.1);
    b.line("s w", onB([[6.5, z], [12.2, z]]), on ? "" : ' opacity=".45"');
  }
  return b;
};
I.magic = () => {
  const b = new Ic();
  b.cyl(along([0, 0, 0], [1, -1, 1.1]), 0, 0, 0.9, 0, 13, { seg: 14 });
  b.cyl(along([0, 0, 0], [1, -1, 1.1]), 0, 0, 1, 10.5, 13, { seg: 14, shift: -1 });
  const tip = proj(add([0, 0, 0], mul(norm([1, -1, 1.1]), 13)));
  for (const [dx, dy, r] of [[0, -3.6, 1.6], [3.4, 0.6, 1.3], [-2.6, -6.5, 1], [5.8, -3.6, 1]] as [number, number, number][]) b.dot("h", [tip[0] + dx, tip[1] + dy], r);
  return b;
};
I.learn = () => {
  // a mortarboard
  const b = new Ic();
  b.cyl(FZ(), 0, 0, 4.2, 0, 3.4, { shift: 1 });
  b.prism(FZ(), circ(0, 0, 9, 4, 0), null, 3.4, 4.4);
  b.line("s w", [[0, 0, 4.5], [7.2, 0, 4.5], [7.2, 0, 0.5]]);
  b.dot("h", [7.2, 0, 0.3], 1.4);
  return b;
};
I.play = () => new Ic().prism(FY(), xz([[0, 0], [11, 6.5], [0, 13]]), null, 0, 3);
I.insert = I.libInsert;
I.nut = I.libNut;
/** a tray: a shallow open box */
const tray = (b: Ic) => b.box(0, 0, 0, 14, 14, 3.4, { holes: [{ c: [0, 0], shape: rect(1.4, 1.4, 12.6, 12.6), depth: 2.2 }] });
I.import = () => { const b = new Ic(); tray(b); b.arrow([[7, 7, 14], [7, 7, 2.2]], 3.3); return b; };
I.export = () => { const b = new Ic(); tray(b); b.arrow([[7, 7, 2.4], [7, 7, 14.5]], 3.3); return b; };
I.download = () => { const b = new Ic(); b.box(0, 0, 0, 13, 13, 1.4, { shift: 1 }); b.arrow([[6.5, 6.5, 13], [6.5, 6.5, 1.7]], 3.3); return b; };
I.upload = () => { const b = new Ic(); b.box(0, 0, 0, 13, 13, 1.4, { shift: 1 }); b.arrow([[6.5, 6.5, 1.8], [6.5, 6.5, 13.5]], 3.3); return b; };
I.folder = () => {
  const b = new Ic();
  b.prism(FY(), xz([[0, 0], [14, 0], [14, 9], [6, 9], [5, 10.5], [0, 10.5]]), null, 0, 2.4, { shift: 1 });
  b.prism(FY(), xz([[0, 0], [14, 0], [15, 7.5], [1, 7.5]]), null, 2.4, 3.6);
  return b;
};
I.share = () => {
  const b = new Ic();
  const A: V3 = [0, 0, 6], B: V3 = [9, -4, 11], C: V3 = [9, 4, 1];
  b.line("s w", [A, B]); b.line("s w", [A, C]);
  b.ball(A, 2.9); b.ball(B, 2.9); b.ball(C, 2.9);
  return b;
};
I.link = () => {
  // two chain links, one lying flat, one standing through it
  const b = new Ic(), out = rrect(-3.6, -6.5, 3.6, 6.5, 3.6, 8), inn = rrect(-1.6, -4.5, 1.6, 4.5, 1.6, 8);
  b.prism(FZ([0, -4, 0]), out, null, 0, 1.6, { smooth: true, holes: [{ c: [0, 0], shape: inn }] });
  b.prism(FX([-0.8, 3.5, 0.8]), out.map(([u, v]) => [v, u] as V2), null, 0, 1.6, { smooth: true, holes: [{ c: [0, 0], shape: inn.map(([u, v]) => [v, u] as V2) }] });
  return b;
};
I.copy = () => { const b = new Ic(); b.box(0, 0, 0, 8, 8, 8, { shift: 1 }); b.box(5, 5, 3, 13, 13, 11); return b; };
I.bolt = () => {
  const b = new Ic();
  b.cyl(FZ(), 0, 0, 2.3, 0, 11);
  threads(b, 2.3, 0.4, 10.6, 2.4);
  b.prism(FZ(), circ(0, 0, 4.8, 6, 15 * D2R), null, 11, 14.6);
  return b;
};
/** a flat wedge pointing left (or right) on the screen */
const pointer = (b: Ic, dir: 1 | -1) => {
  const L = 7, W = 6.5, r = (u: number, v: number): V2 => {
    // u: along the screen (left / right is −x +y / +x −y), v: across it (into the screen)
    return [dir * u * Math.SQRT1_2 + v * Math.SQRT1_2, -dir * u * Math.SQRT1_2 + v * Math.SQRT1_2];
  };
  b.prism(FZ(), [r(L, 0), r(-L * 0.6, -W), r(-L * 0.6, W)], null, 0, 3);
  return b;
};
I.stepBack = () => pointer(new Ic(), -1);
I.stepFwd = () => pointer(new Ic(), 1);

/** every tool icon, as the inside of a 24 × 24 svg */
export const ICONS3D: Record<string, string> = Object.fromEntries(Object.entries(I).map(([k, f]) => [k, f().svg()]));

// the builder, for the icon sets drawn in other files (icons-flat.ts, icons-app.ts)
export { Ic, FZ, FY, FX, along, at, xz, circ, rect, rrect, arc3, helix, threads, proj, add, sub, mul, dot, cross, norm, D2R };
export type { V2, V3, Frame, PrismOpts };
