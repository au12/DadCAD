// Tool icons drawn here override the ones of the same name in icons3d.ts (see icons.ts).
// App, view and timeline icons: plain line drawings in one ink weight ("k"), with at most one light tone filling a
// shape. Drawn in screen coordinates (y down) on a 20 × 20 square; an invisible frame round it fixes the scale, so every
// icon here comes out the same size and the same line weight.
import { Ic, circ, rrect, D2R } from "./icons3d";
import type { V2 } from "./icons3d";

export const I: Record<string, () => Ic> = {};

// ---------------------------------------------------------------- drawing
const ic = () => new Ic().path("e", [[-1.2, -1.2], [21.2, -1.2], [21.2, 21.2], [-1.2, 21.2]], true, ' opacity="0"');
const line = (b: Ic, pts: V2[], attrs = "") => b.path("k", pts, false, attrs);
const thin = (b: Ic, pts: V2[], attrs = "") => b.path("k kw", pts, false, attrs);
/** a closed outline, filled with a light tone (or paper, or nothing) */
const shape = (b: Ic, pts: V2[], fill: "l" | "p" | "" = "", attrs = "") => { if (fill) b.path(fill, pts); return b.path("k", pts, true, attrs); };
const rr = (x0: number, y0: number, x1: number, y1: number, r = 1.6) => rrect(x0, y0, x1, y1, r, 5);
const ring = (cx: number, cy: number, r: number, n = 36) => circ(cx, cy, r, n);
/** a line arrow: its shaft through the points, an open head at the last one */
function arrow(b: Ic, pts: V2[], head = 3.4) {
  line(b, pts);
  const [a, c] = [pts[pts.length - 2], pts[pts.length - 1]];
  const l = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, ux = (c[0] - a[0]) / l, uy = (c[1] - a[1]) / l;
  line(b, [[c[0] - ux * head - uy * head, c[1] - uy * head + ux * head], c, [c[0] - ux * head + uy * head, c[1] - uy * head - ux * head]]);
  return b;
}
/** a polygon with its corners rounded */
function round(pts: V2[], r: number, seg = 4): V2[] {
  const out: V2[] = [], n = pts.length;
  for (let i = 0; i < n; i++) {
    const p = pts[i], a = pts[(i - 1 + n) % n], c = pts[(i + 1) % n];
    const la = Math.hypot(a[0] - p[0], a[1] - p[1]), lc = Math.hypot(c[0] - p[0], c[1] - p[1]);
    const k = Math.min(r, la / 2, lc / 2);
    const A: V2 = [p[0] + ((a[0] - p[0]) * k) / la, p[1] + ((a[1] - p[1]) * k) / la];
    const C: V2 = [p[0] + ((c[0] - p[0]) * k) / lc, p[1] + ((c[1] - p[1]) * k) / lc];
    for (let s = 0; s <= seg; s++) { const t = s / seg, u = 1 - t; out.push([u * u * A[0] + 2 * u * t * p[0] + t * t * C[0], u * u * A[1] + 2 * u * t * p[1] + t * t * C[1]]); }
  }
  return out;
}

// ---------------------------------------------------------------- playback and the timeline
I.play = () => { const b = ic(); shape(b, round([[5.5, 3], [17, 10], [5.5, 17]], 1.6), "l"); return b; };
I.stepFwd = () => { const b = ic(); shape(b, round([[3.5, 4], [13.5, 10], [3.5, 16]], 1.3), "l"); line(b, [[16.5, 4], [16.5, 16]], ' stroke-width="2.2"'); return b; };
I.stepBack = () => { const b = ic(); shape(b, round([[16.5, 4], [6.5, 10], [16.5, 16]], 1.3), "l"); line(b, [[3.5, 4], [3.5, 16]], ' stroke-width="2.2"'); return b; };

/** the steps of the timeline: chips on a line, the first `n` made (the rest only dashed) */
const nodes = (b: Ic, y: number, n: number) => {
  thin(b, [[3, y], [17, y]]);
  [0.5, 7.5, 14.5].forEach((x, k) => shape(b, rr(x, y - 2.5, x + 5, y + 2.5, 1.2), k < n ? "l" : "p", k < n ? "" : ' stroke-dasharray="1.6 1.4"'));
};
I.timeline = () => {
  // the steps in a row, and the marker at the one you're on
  const b = ic(); nodes(b, 12, 3);
  line(b, [[13.6, 6.5], [13.6, 17.5]], ' stroke-width="2"');
  b.path("kf", [[11.4, 3.6], [15.8, 3.6], [13.6, 6.4]]);
  return b;
};
I.rollback = () => {
  // the marker pulled back to the first step: the later ones aren't made
  const b = ic(); nodes(b, 13, 1);
  line(b, [[6.5, 8.4], [6.5, 17.6]], ' stroke-width="2"');
  arrow(b, [[17, 4], [8.5, 4]], 3);
  return b;
};
I.toEnd = () => {
  // to the end: an arrow up against the end bar, every step made
  const b = ic(); nodes(b, 13, 3);
  arrow(b, [[2, 4], [16, 4]], 3);
  line(b, [[19, 1], [19, 7]], ' stroke-width="2"');
  return b;
};

// ---------------------------------------------------------------- sliders and values
I.tune = () => {
  // the Parameters panel: three faders
  const b = ic();
  for (const [x, y] of [[4, 13], [10, 6], [16, 11]] as V2[]) {
    line(b, [[x, 2], [x, y - 2]]); line(b, [[x, y + 2], [x, 18]]);
    shape(b, rr(x - 2.6, y - 2, x + 2.6, y + 2, 1.2), "l");
  }
  return b;
};
I.sliders = () => {
  const b = ic();
  for (const [y, x] of [[4, 13], [10, 6], [16, 11]] as V2[]) {
    line(b, [[2, y], [x - 2, y]]); line(b, [[x + 2, y], [18, y]]);
    shape(b, rr(x - 2, y - 2.6, x + 2, y + 2.6, 1.2), "l");
  }
  return b;
};
I.params = () => {
  // Variables: a name that stands for a size, "x ="
  const b = ic();
  shape(b, rr(1, 3.5, 19, 16.5, 2.4));
  line(b, [[4.6, 7], [9, 13]]); line(b, [[9, 7], [4.6, 13]]);
  line(b, [[11.6, 8.4], [15.6, 8.4]]); line(b, [[11.6, 11.6], [15.6, 11.6]]);
  return b;
};

// ---------------------------------------------------------------- pages and lists
const sheet = (b: Ic, x0: number, y0: number, x1: number, y1: number, fill: "l" | "p" | "" = "p", fold = 0) => {
  if (!fold) return shape(b, rr(x0, y0, x1, y1, 1.4), fill);
  shape(b, round([[x0, y0], [x1 - fold, y0], [x1, y0 + fold], [x1, y1], [x0, y1]], 1.2, 3), fill);
  thin(b, [[x1 - fold, y0 + 0.2], [x1 - fold, y0 + fold], [x1 - 0.2, y0 + fold]]);
  return b;
};
I.file = () => {
  const b = ic(); sheet(b, 4, 1.5, 16, 18.5, "p", 4.4);
  for (const y of [10, 13.5]) thin(b, [[7, y], [13, y]]);
  return b;
};
I.copy = () => {
  // two sheets, one over the other
  const b = ic();
  sheet(b, 7, 2, 18, 14, "");
  sheet(b, 2, 6, 13, 18, "l");
  return b;
};
I.picks = () => {
  // Selections: a list, the first two ticked
  const b = ic();
  for (const [y, on] of [[4, 1], [10, 1], [16, 0]] as [number, number][]) {
    if (on) line(b, [[1.5, y], [3.4, y + 1.9], [7, y - 1.9]]);
    else shape(b, ring(4.2, y, 1.6, 16));
    line(b, [[10, y], [18.5, y]], on ? "" : ' opacity=".5"');
  }
  return b;
};

// ---------------------------------------------------------------- in and out
const tray = (b: Ic) => line(b, round([[2, 12], [2, 17.5], [18, 17.5], [18, 12]], 1.4));
I.download = () => { const b = ic(); tray(b); arrow(b, [[10, 2], [10, 13]]); return b; };
I.upload = () => { const b = ic(); tray(b); arrow(b, [[10, 13.5], [10, 2.5]]); return b; };
I.import = () => {
  // into the app: an arrow going in through the open side of a box
  const b = ic();
  line(b, round([[9, 2.5], [18, 2.5], [18, 17.5], [9, 17.5]], 1.8));
  b.path("l", [[9.6, 3.2], [17.3, 3.2], [17.3, 16.8], [9.6, 16.8]]);
  arrow(b, [[1.5, 10], [13, 10]]);
  return b;
};
I.export = () => {
  // out of the app: an arrow leaving through the open side
  const b = ic();
  line(b, round([[11, 2.5], [2, 2.5], [2, 17.5], [11, 17.5]], 1.8));
  b.path("l", [[2.7, 3.2], [10.4, 3.2], [10.4, 16.8], [2.7, 16.8]]);
  arrow(b, [[7, 10], [18.5, 10]]);
  return b;
};

// ---------------------------------------------------------------- the menus
I.inspect = () => {
  // a magnifying glass
  const b = ic();
  line(b, [[12.6, 12.6], [18, 18]], ' stroke-width="2.8"');
  shape(b, ring(8, 8, 6, 40), "l");
  thin(b, Array.from({ length: 8 }, (_, i) => { const a = (195 + i * 10) * D2R; return [8 + 3.6 * Math.cos(a), 8 + 3.6 * Math.sin(a)] as V2; }));
  return b;
};
I.settings = () => {
  // a cog
  const b = ic(), n = 8, ro = 9, ri = 6.8, T = (Math.PI * 2) / n, pts: V2[] = [];
  for (let k = 0; k < n; k++) {
    const a = k * T - Math.PI / 2;
    for (const [r, f] of [[ri, -0.16], [ro, -0.04], [ro, 0.26], [ri, 0.38]] as [number, number][]) pts.push([10 + r * Math.cos(a + f * T), 10 + r * Math.sin(a + f * T)]);
  }
  shape(b, round(pts, 0.6, 2), "l");
  shape(b, ring(10, 10, 2.8, 28), "p");
  return b;
};
I.learn = () => {
  // a mortarboard: the cap, the board on it, the tassel
  const b = ic();
  shape(b, [[5, 9], [5, 13.5], [10, 15.5], [15, 13.5], [15, 9]], "p");
  shape(b, [[0.5, 7.5], [10, 3], [19.5, 7.5], [10, 12]], "l");
  line(b, [[10, 7.5], [17, 9.2], [17, 14]]);
  b.dot("kf", [17, 14.8], 1.4);
  return b;
};
I.grid = () => {
  const b = ic();
  shape(b, rr(2, 2, 18, 18, 1.8), "l");
  for (const k of [7.33, 12.67]) { thin(b, [[k, 2], [k, 18]]); thin(b, [[2, k], [18, k]]); }
  return b;
};
I.home = () => {
  const b = ic();
  b.path("l", [[4, 7.5], [10, 2.2], [16, 7.5], [16, 18], [4, 18]]);
  line(b, [[4, 8.2], [4, 18], [16, 18], [16, 8.2]]);
  line(b, [[1.5, 9.8], [10, 2.2], [18.5, 9.8]]);
  shape(b, rr(8, 12, 12, 18.4, 0.8), "p");
  return b;
};
I.buildVolume = () => {
  // the printer's build volume: a printer's frame (an arch, its knob top right) with a box standing in it, clear of
  // the legs, its top tinted
  const b = ic();
  shape(b, round([[1.4, 10.6], [1.4, 1], [18.6, 1], [18.6, 10.6], [15.4, 10.6], [15.4, 5.2], [4.6, 5.2], [4.6, 10.6]], 1.4, 3), "l");
  b.dot("kf", [15.9, 3.1], 0.95);
  const F: V2 = [10, 19.2], L: V2 = [5.8, 17.1], B: V2 = [10, 15], R: V2 = [14.2, 17.1], up = 6.4;
  const top = (p: V2): V2 => [p[0], p[1] - up];
  b.path("p", [top(L), top(B), top(R), R, F, L]);
  b.path("l", [top(F), top(L), top(B), top(R)]);
  shape(b, [top(L), top(B), top(R), R, F, L]);
  line(b, [top(L), top(F), top(R)]); line(b, [top(F), F]);
  return b;
};
I.folder = () => {
  const b = ic();
  shape(b, round([[1.5, 3.5], [7.5, 3.5], [9.5, 5.8], [18.5, 5.8], [18.5, 16.5], [1.5, 16.5]], 1.2, 3), "");
  shape(b, round([[1.5, 16.5], [3.6, 8.5], [19.3, 8.5], [17.2, 16.5]], 1, 3), "l");
  return b;
};
I.share = () => {
  const b = ic();
  line(b, [[5, 10], [15, 4]]); line(b, [[5, 10], [15, 16]]);
  for (const [x, y] of [[4.5, 10], [15.5, 3.8], [15.5, 16.2]] as V2[]) shape(b, ring(x, y, 2.8, 24), "l");
  return b;
};
I.link = () => {
  // two chain links
  const b = ic();
  const link = (cx: number, cy: number) => {
    const p = rrect(-6, -3.2, 6, 3.2, 3.2, 8).map(([x, y]) => { const a = -45 * D2R; return [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)] as V2; });
    shape(b, p);
  };
  link(6.6, 13.4); link(13.4, 6.6);
  return b;
};
I.magic = () => {
  // a wand and its sparkles
  const b = ic();
  line(b, [[2.5, 17.5], [12, 8]], ' stroke-width="2.4"');
  const star = (cx: number, cy: number, r: number) => shape(b, [[cx, cy - r], [cx + r * 0.28, cy - r * 0.28], [cx + r, cy], [cx + r * 0.28, cy + r * 0.28], [cx, cy + r], [cx - r * 0.28, cy + r * 0.28], [cx - r, cy], [cx - r * 0.28, cy - r * 0.28]], "l");
  star(15.5, 4.5, 3.6);
  b.dot("kf", [9, 3], 1.1); b.dot("kf", [17.5, 11.5], 1.1);
  return b;
};
I.sun = () => {
  const b = ic();
  shape(b, ring(10, 10, 4.2, 32), "l");
  for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2; line(b, [[10 + 6.6 * Math.cos(a), 10 + 6.6 * Math.sin(a)], [10 + 9 * Math.cos(a), 10 + 9 * Math.sin(a)]]); }
  return b;
};
I.look = () => {
  // an eye
  const b = ic();
  const lid = (s: number) => Array.from({ length: 17 }, (_, i) => { const t = i / 16, x = 1 + 18 * t; return [x, 10 + s * 7.2 * Math.sin(Math.PI * t)] as V2; });
  shape(b, [...lid(-1), ...lid(1).reverse().slice(1, -1)], "p");
  shape(b, ring(10, 10, 3.9, 28), "l");
  b.dot("kf", [10, 10], 1.6);
  return b;
};
I.layers = () => {
  const b = ic();
  const dia = (y: number): V2[] => [[10, y - 4.5], [19, y], [10, y + 4.5], [1, y]];
  line(b, [[1, 12], [10, 16.5], [19, 12]]);
  line(b, [[1, 15.5], [10, 20], [19, 15.5]]);
  shape(b, round(dia(8), 0.8, 2), "l");
  return b;
};
I.snap = () => {
  // a horseshoe magnet, its poles inked
  const b = ic(), R = 8, r = 3.6, cx = 10, cy = 10;
  const arc = (rad: number) => Array.from({ length: 17 }, (_, i) => { const a = Math.PI - (i / 16) * Math.PI; return [cx + rad * Math.cos(a), cy + rad * Math.sin(a)] as V2; });
  const U: V2[] = [[cx - R, 2], ...arc(R).map(([x, y]) => [x, y] as V2), [cx + R, 2], [cx + r, 2], ...arc(r).reverse(), [cx - r, 2]];
  shape(b, U, "l");
  for (const x of [cx - R, cx + r]) { b.path("kf", [[x, 2], [x + R - r, 2], [x + R - r, 5.4], [x, 5.4]]); }
  return b;
};
I.fit = () => {
  // zoom to fit: the part between four corner marks
  const b = ic();
  for (const [x, y, sx, sy] of [[2, 2, 1, 1], [18, 2, -1, 1], [18, 18, -1, -1], [2, 18, 1, -1]] as [number, number, number, number][]) line(b, [[x, y + sy * 4.5], [x, y], [x + sx * 4.5, y]]);
  shape(b, rr(6.5, 6.5, 13.5, 13.5, 1.4), "l");
  return b;
};

// ---------------------------------------------------------------- the Print check's test print
I.testPrint = () => {
  // one spot on its own, in three sizes side by side: the holes a little bigger each time
  const b = ic();
  [0.6, 7.2, 13.8].forEach((x, k) => { shape(b, rr(x, 6, x + 5.6, 15.4, 1.1), "l"); shape(b, ring(x + 2.8, 10.4, 1 + 0.42 * k, 20), "p"); });
  line(b, [[1, 18.4], [19, 18.4]]);
  return b;
};
I.tap = () => {
  // a fingertip on a surface, and the ring it leaves
  const b = ic();
  thin(b, circ(8, 6.6, 4.6, 30).slice(3, 28));
  shape(b, round([[6.4, 6.6], [6.4, 5.2], [9.4, 5.2], [9.4, 10], [15.8, 11.4], [16.4, 13.2], [14.8, 19], [8.4, 19], [3.6, 13.6], [4.6, 12.2], [6.4, 13.2]], 1.4), "l");
  return b;
};
