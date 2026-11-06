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
    const vis = faces.map((x) => x.vis), tones = faces.map((x) => x.tone);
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
    this.path(TONES[Math.min(4, 3 + s)], disc(0, 0, 1));
    this.path(TONES[Math.min(4, 2 + s)], disc(-0.08, -0.09, 0.88));
    this.path(TONES[Math.min(4, 1 + s)], disc(-0.17, -0.2, 0.7));
    this.path(TONES[Math.min(4, 0 + s)], disc(-0.27, -0.31, 0.46));
    this.path("g", disc(-0.36, -0.42, 0.17), true, ' opacity=".5"');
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
    for (const seg of helix(r + 0.04, z, pitch, -45, 135, lo, hi, 20)) b.line("cs", seg, ' stroke-width="1.1"');
    for (const seg of helix(r + 0.04, z + pitch / 2, pitch, -45, 135, lo, hi, 20)) b.line("s w", seg, ' opacity=".6"');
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

// ================================================================ the icons
const I: Record<string, () => Ic> = {};

// ------------------------------------------------ shapes
I.box = () => new Ic().box(0, 0, 0, 10, 10, 10);
I.cylinder = () => new Ic().cyl(FZ(), 0, 0, 6, 0, 11);
I.sphere = () => new Ic().ball([0, 0, 0], 9);
I.cone = () => new Ic().frustum(FZ(), 0, 0, 7, 0, 0, 12.5);
I.torus = () => {
  const b = new Ic(), R = 6.4, r = 2.9;
  const ring = (rad: number, z: number) => circ(0, 0, rad, 40).map(([x, y]) => proj([x, y, z]));
  b.rings("r", [ring(R + r, -0.55 * r), ring(R - r * 0.92, 0.15 * r)]);
  b.rings("m", [ring(R + r * 0.9, -0.12 * r), ring(R - r * 0.78, 0.42 * r)]);
  b.rings("l", [ring(R + r * 0.72, 0.38 * r), ring(R - r * 0.6, 0.72 * r)]);
  b.rings("t", [ring(R + r * 0.45, 0.82 * r), ring(R - r * 0.38, 0.92 * r)]);
  b.path("e", ring(R + r, -0.55 * r));
  return b;
};
I.tube = () => new Ic().cyl(FZ(), 0, 0, 6.2, 0, 11, { holes: [{ c: [0, 0], r: 3.7 }] });
I.prism = () => new Ic().prism(FZ(), circ(0, 0, 7.2, 6, 15 * D2R), null, 0, 10);
I.wedge = () => new Ic().prism(FX(), [[0, 0], [11, 0], [0, 9]], null, 0, 10);

// ------------------------------------------------ from a sketch
I.sketch = () => {
  const b = new Ic();
  b.box(0, 0, 0, 15, 15, 0.9, { shift: 1 });
  // what's drawn on it
  b.line("s w", arc3(FZ(), 5, 5.5, 3.4, 0.9, 0, 360, 36));
  b.line("s w", [[3, 12, 0.9], [11.5, 12, 0.9], [11.5, 7, 0.9]]);
  // the pencil, still drawing
  const f = along([11.5, 7, 0.95], [0.5, -0.55, 0.68]);
  b.frustum(f, 0, 0, 0, 1.9, 0, 3.4, { seg: 6, edges: false, caps: "none" });
  b.prism(f, circ(0, 0, 1.9, 6), null, 3.4, 12.5);
  b.prism(f, circ(0, 0, 1.9, 6), null, 12.5, 14.6, { shift: 2 });
  return b;
};
I.extrude = () => {
  const b = new Ic();
  b.prism(FZ(), rrect(0, 0, 12, 12, 2.6, 4), null, 0, 5.5, { smooth: (i) => i % 5 !== 0 });
  b.arrow([[6, 6, 6.5], [6, 6, 15.5]], 3.6);
  return b;
};
I.revolve = () => {
  const b = new Ic();
  const prof: [number, number][] = [[0, 4.2], [1.5, 5.6], [3.5, 6.2], [5.5, 5.8], [7.5, 4.4], [9.2, 3.2], [10.6, 3.2]];
  for (let k = 0; k < prof.length - 1; k++) {
    const [z0, r0] = prof[k], [z1, r1] = prof[k + 1];
    b.frustum(FZ(), 0, 0, r0, r1, z0, z1, { caps: k === prof.length - 2 ? "top" : "none", holes: k === prof.length - 2 ? [{ c: [0, 0], r: 2.2, depth: 3 }] : undefined, edges: false });
  }
  b.arrow(arc3(FZ(), 0, 0, 8.8, 4.2, 168, -62, 30), 3.2);
  return b;
};
I.sweep = () => {
  const b = new Ic(), r = 2.3;
  const P = (t: number): V3 => [-9 + 18 * t, 3.4 * Math.sin(t * Math.PI * 2) - 0.6, r];
  const N = 14, segs: { a: V3; d: V3; len: number; k: number }[] = [];
  for (let k = 0; k < N; k++) { const a = P(k / N), c = P((k + 1) / N), d = sub(c, a); segs.push({ a, d, len: Math.hypot(...d), k }); }
  // the path it follows, on the floor where it starts
  b.line("s w d", [P(-0.18), P(-0.07), P(0)]);
  segs.sort((x, y) => dot(add(x.a, mul(x.d, 0.5)), VIEW) - dot(add(y.a, mul(y.d, 0.5)), VIEW));
  for (const sgm of segs) b.cyl(along(sgm.a, sgm.d), 0, 0, r, sgm.k ? -0.25 : 0, sgm.len + (sgm.k < N - 1 ? 0.25 : 0), { caps: sgm.k === N - 1 ? "top" : "none", edges: false, seg: 24 });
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
I.text = () => new Ic().prism(FY(), xz([[0, 13], [11, 13], [11, 10], [7, 10], [7, 0], [4, 0], [4, 10], [0, 10]]), null, 0, 4.2);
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
  for (const z of [4.6, 7.6]) b.line("cs", arc3(FZ(), 0, 0, r + 0.02, z, -45, 135, 24), ' stroke-width="1.5"');
  for (let k = 0; k < 7; k++) { const a = -30 + k * 25; for (const [z0, z1] of [[2.6, 4], [5.2, 7], [8.2, 10.1]]) b.line("s w", [[r * Math.cos(a * D2R), r * Math.sin(a * D2R), z0], [r * Math.cos((a + 9) * D2R), r * Math.sin((a + 9) * D2R), z1]], ' opacity=".4"'); }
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
  const b = new Ic(), n = 10, ro = 9, ri = 7.2, T = (Math.PI * 2) / n;
  const pts: V2[] = [];
  for (let k = 0; k < n; k++) {
    const a = k * T;
    for (const [rr, f] of [[ri, 0], [ro, 0.16], [ro, 0.36], [ri, 0.52]] as [number, number][]) pts.push([rr * Math.cos(a + f * T), rr * Math.sin(a + f * T)]);
  }
  b.prism(FZ(), pts, null, 0, 3.6, { holes: [{ c: [0, 0], r: 2.6 }] });
  return b;
};
I.hinge = () => {
  const b = new Ic();
  b.box(-7.5, 0, 0, -0.4, 12, 1.3);
  b.box(0.4, 0, 0, 7.5, 12, 1.3);
  for (const [y0, y1] of [[0, 3.7], [4.15, 7.85], [8.3, 12]]) b.cyl(FY(), 1.9, 0, 2.5, y0, y1);
  return b;
};
I.snapfit = () => new Ic().prism(FY(), xz([[0, 0], [12, 0], [12, 3], [5, 3], [5, 10.5], [8.2, 11.2], [5, 15], [2.8, 15], [2.8, 3], [0, 3]]), null, 0, 6);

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
  const b = new Ic();
  b.box(-2.5, -2.5, -1.2, 15.5, 15.5, 0, { shift: 2 });
  b.prism(FZ(), rrect(0, 0, 13, 13, 3.4, 5), null, 0, 8, { smooth: true });
  { const a = 45 * D2R; b.line("s", [[9.6 + 3.4 * Math.cos(a), 9.6 + 3.4 * Math.sin(a), 0.6], [9.6 + 3.4 * Math.cos(a), 9.6 + 3.4 * Math.sin(a), 7.4]]); }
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
  for (let k = -6; k < 10; k++) {
    for (const seg of helix(r + 0.03, -h + k * 2.4, 40, -45, 135, 0.4, h - 0.4, 30)) b.line("s w", seg, ' opacity=".5"');
    for (const seg of helix(r + 0.03, k * 2.4, -40, -45, 135, 0.4, h - 0.4, 30)) b.line("cs", seg, ' stroke-width="1"');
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
  const b = new Ic();
  b.prism(FY(), xz([[-10, 0], [-1.2, 0], [-1.2, 8]]), null, 0, 10, { shift: 0 });
  b.plane([[0, -1.5, 0], [0, 11.5, 0], [0, 11.5, 11.5], [0, -1.5, 11.5]], { opacity: 0.14, line: "s w d" });
  b.prism(FY(), xz([[1.2, 0], [10, 0], [1.2, 8]]), null, 0, 10);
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
  const b = new Ic();
  b.box(0, 0, 0, 10, 10, 10, { opacity: 0.55 });
  const c = proj([5, 5, 5]), k = 4.6;
  b.path("s", [[c[0] - k, c[1] - k], [c[0] + k, c[1] + k]], false, ' stroke-width="2.1"');
  b.path("s", [[c[0] + k, c[1] - k], [c[0] - k, c[1] + k]], false, ' stroke-width="2.1"');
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
  const b = new Ic();
  b.cyl(FZ(), 0, 0, 6.2, 0, 1.5, { shift: 1 });
  b.cyl(FZ(), 0, 0, 1.6, 1.5, 4.6, { shift: 1 });
  b.cyl(FZ(), 0, 0, 8.4, 4.6, 6.1, { shift: 1 });
  b.box(-3.6, -3.6, 6.1, 3.6, 3.6, 13.3);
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

/** every tool icon, as the inside of a 24 × 24 svg */
export const ICONS3D: Record<string, string> = Object.fromEntries(Object.entries(I).map(([k, f]) => [k, f().svg()]));
