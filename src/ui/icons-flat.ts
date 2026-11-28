// Tool icons drawn here override the ones of the same name in icons3d.ts (see icons.ts).
// The sketch tools and constraints, drawn flat and front-on like a page of a sketchbook: the entity in ink (k),
// its closed profile lightly shaded (l / m), its points as paper dots ringed in ink, and the classic CAD mark for
// each constraint. All drawn in the same 0…20 square (fit()), so the ink weights match from icon to icon.
import { Ic, circ, rect, rrect, D2R } from "./icons3d";
import type { V2 } from "./icons3d";

export const I: Record<string, () => Ic> = {};

/** a fresh flat icon: an invisible 0…20 frame so every drawing is fitted to the same scale */
const fit = () => new Ic().path("", rect(0, 0, 20, 20), true, ' fill="none" stroke="none"');
/** a closed profile, lightly shaded and outlined in ink */
const shade = (b: Ic, pts: V2[], tone = "l", ink = "k") => b.path(tone, pts).path(ink, pts);
const ink = (b: Ic, pts: V2[], cls = "k") => b.path(cls, pts, false);
/** a point: a paper dot ringed in ink */
const pt = (b: Ic, p: V2, r = 1.55) => b.dot("k kw p", p, r);
const inkDot = (b: Ic, p: V2, r = 1.2) => b.dot("kf", p, r);
const arcPts = (cx: number, cy: number, r: number, a0: number, a1: number, n = 28): V2[] =>
  Array.from({ length: n + 1 }, (_, i) => { const a = (a0 + ((a1 - a0) * i) / n) * D2R; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as V2; });
/** a smooth curve through the points (Catmull-Rom) */
function through(p: V2[], n = 10): V2[] {
  const out: V2[] = [p[0]];
  for (let i = 0; i < p.length - 1; i++) {
    const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(p.length - 1, i + 2)];
    for (let k = 1; k <= n; k++) {
      const t = k / n, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}
/** a short tick across the segment a→b at fraction t */
const tick = (b: Ic, a: V2, c: V2, t: number, len = 2.4, off = 0) => {
  const dx = c[0] - a[0], dy = c[1] - a[1], l = Math.hypot(dx, dy), ux = dx / l, uy = dy / l;
  const m: V2 = [a[0] + dx * t + ux * off, a[1] + dy * t + uy * off];
  const nx = -uy * len, ny = ux * len;
  ink(b, [[m[0] - nx, m[1] - ny], [m[0] + nx, m[1] + ny]], "k kw");
};

// ------------------------------------------------ sketch tools
I.line = () => { const b = fit(); ink(b, [[3, 16.5], [17, 3.5]]); pt(b, [3, 16.5]); pt(b, [17, 3.5]); return b; };
I.rect = () => { const b = fit(); shade(b, rect(2.5, 5, 17.5, 15)); return b; };
I.rectCenter = () => {
  const b = fit(); shade(b, rect(2.5, 5, 17.5, 15));
  inkDot(b, [10, 10], 1.5);
  return b;
};
I.circle = () => {
  const b = fit(); shade(b, circ(10, 10, 7.6, 48));
  inkDot(b, [10, 10], 1.4);
  return b;
};
I.arc = () => {
  const b = fit(); const c: V2 = [10, 14], r = 8.2;
  const a = arcPts(c[0], c[1], r, 192, 348);
  ink(b, a); pt(b, a[0]); pt(b, a[a.length - 1]);
  return b;
};
I.spline = () => {
  const b = fit(); const p: V2[] = [[2.5, 15.5], [7, 5], [13, 15], [17.5, 4.5]];
  ink(b, through(p, 12)); for (const q of p) pt(b, q, 1.35);
  return b;
};
I.polygon = () => {
  const b = fit(); const h = circ(10, 10, 8.2, 6, 30 * D2R);
  shade(b, h);
  return b;
};
const stadium = (x0: number, x1: number, cy: number, r: number): V2[] => [...arcPts(x1, cy, r, -90, 90, 14), ...arcPts(x0, cy, r, 90, 270, 14)];
I.slot = () => {
  const b = fit(); shade(b, stadium(5.5, 14.5, 10, 4.6));
  inkDot(b, [5.5, 10], 1.15); inkDot(b, [14.5, 10], 1.15);
  return b;
};
I.point = () => {
  const b = fit();
  for (const [a, c] of [[[10, 2.5], [10, 6.5]], [[10, 13.5], [10, 17.5]], [[2.5, 10], [6.5, 10]], [[13.5, 10], [17.5, 10]]] as V2[][]) ink(b, [a, c], "k kw");
  b.dot("k p", [10, 10], 2.9); inkDot(b, [10, 10], 1.2);
  return b;
};
I.dimension = () => {
  const b = fit();
  shade(b, rect(3, 12.5, 17, 17.5));
  ink(b, [[3, 11], [3, 2.5]], "k kw"); ink(b, [[17, 11], [17, 2.5]], "k kw");
  b.arrow([[3, 6], [17, 6]], 2.9, "", true);
  return b;
};
I.trim = () => {
  const b = fit();
  ink(b, [[11, 2.5], [11, 17.5]]);
  ink(b, [[2.5, 10], [11, 10]]); ink(b, [[11, 10], [17.5, 10]], "k kw d");
  // the piece that goes: crossed out
  ink(b, [[12.6, 8.2], [16.2, 11.8]]); ink(b, [[16.2, 8.2], [12.6, 11.8]]);
  return b;
};
I.offset = () => {
  const b = fit();
  ink(b, [...rrect(2.5, 2.5, 17.5, 17.5, 4.6, 6), rrect(2.5, 2.5, 17.5, 17.5, 4.6, 6)[0]], "k kw d");
  shade(b, rrect(6, 6, 14, 14, 1.4, 4));
  return b;
};
I.project = () => {
  // a face above the sketch, its edge dropped onto the sketch line
  const b = fit();
  shade(b, rect(6, 2.5, 14, 9.5));
  ink(b, [[6, 9.5], [6, 15.5]], "k kw d"); ink(b, [[14, 9.5], [14, 15.5]], "k kw d");
  ink(b, [[2, 16.5], [18, 16.5]], "k kw");
  ink(b, [[6, 16.5], [14, 16.5]], "s"); pt(b, [6, 16.5], 1.35); pt(b, [14, 16.5], 1.35);
  return b;
};
I.photo = () => {
  const b = fit();
  shade(b, rect(2, 3.5, 18, 16.5), "p");
  shade(b, [[3, 16.5], [7.6, 9], [10.6, 12.6], [13.2, 9.8], [17, 16.5]], "m", "k kw");
  inkDot(b, [13.8, 7], 1.7);
  for (const q of [[2, 3.5], [18, 3.5], [18, 16.5], [2, 16.5]] as V2[]) b.dot("kf", q, 1);
  return b;
};
I.construction = () => {
  const b = fit();
  ink(b, [[2.5, 17], [17.5, 3]], "k d"); pt(b, [6.6, 13.2], 1.6); pt(b, [13.4, 6.8], 1.6);
  return b;
};

// ------------------------------------------------ constraints
/** a spirit level's vial, with its bubble centred */
const vial = (b: Ic, cx: number, cy: number, vertical = false) => {
  const L = 5.2, W = 2.3;
  const box = vertical ? rrect(cx - W, cy - L, cx + W, cy + L, W, 6) : rrect(cx - L, cy - W, cx + L, cy + W, W, 6);
  shade(b, box, "p", "k kw");
  const t = 1.9;
  if (vertical) { ink(b, [[cx - W, cy - t], [cx + W, cy - t]], "k kw"); ink(b, [[cx - W, cy + t], [cx + W, cy + t]], "k kw"); }
  else { ink(b, [[cx - t, cy - W], [cx - t, cy + W]], "k kw"); ink(b, [[cx + t, cy - W], [cx + t, cy + W]], "k kw"); }
  b.dot("kf", [cx, cy], 1.15);
};
I.horizontal = () => { const b = fit(); vial(b, 10, 5.5); ink(b, [[2.5, 14], [17.5, 14]]); pt(b, [2.5, 14]); pt(b, [17.5, 14]); return b; };
I.vertical = () => { const b = fit(); vial(b, 5.5, 10, true); ink(b, [[14, 2.5], [14, 17.5]]); pt(b, [14, 2.5]); pt(b, [14, 17.5]); return b; };
I.coincident = () => {
  const b = fit(); const m: V2 = [10, 8.5];
  ink(b, [[2.5, 17], m]); ink(b, [[17.5, 16], m]);
  b.dot("k kw", m, 3.4); inkDot(b, m, 1.7);
  return b;
};
I.parallel = () => {
  const b = fit();
  ink(b, [[2.5, 12.5], [12.5, 2.5]]); ink(b, [[7.5, 17.5], [17.5, 7.5]]);
  for (const q of [[2.5, 12.5], [12.5, 2.5], [7.5, 17.5], [17.5, 7.5]] as V2[]) pt(b, q, 1.5);
  return b;
};
/** two lines on one straight line: a dashed gap between them, on the same slant */
I.collinear = () => {
  const b = fit();
  const A: V2 = [2.5, 16.5], B: V2 = [8, 12.1], C: V2 = [12, 8.9], D: V2 = [17.5, 4.5];
  ink(b, [B, C], "k kw d"); ink(b, [A, B]); ink(b, [C, D]);
  for (const q of [A, B, C, D]) pt(b, q, 1.5);
  return b;
};
I.perpendicular = () => {
  const b = fit();
  ink(b, [[2.5, 16.5], [17.5, 16.5]]); ink(b, [[6.5, 16.5], [6.5, 2.5]]);
  ink(b, [[6.5, 12.2], [10.8, 12.2], [10.8, 16.5]], "k kw");
  pt(b, [17.5, 16.5], 1.5); pt(b, [6.5, 2.5], 1.5);
  return b;
};
I.equal = () => {
  const b = fit();
  const a: [V2, V2][] = [[[2.5, 5.5], [15, 5.5]], [[5, 16.5], [17.5, 16.5]]];
  for (const [p, q] of a) { ink(b, [p, q]); tick(b, p, q, 0.5, 2, -0.75); tick(b, p, q, 0.5, 2, 0.75); pt(b, p); pt(b, q); }
  return b;
};
I.tangent = () => {
  const b = fit(); const c: V2 = [8, 12.2], r = 6.2, a = -58 * D2R;
  shade(b, circ(c[0], c[1], r, 44));
  const p: V2 = [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)], d: V2 = [-Math.sin(a), Math.cos(a)];
  ink(b, [[p[0] - d[0] * 8.5, p[1] - d[1] * 8.5], [p[0] + d[0] * 8.5, p[1] + d[1] * 8.5]]);
  inkDot(b, p, 1.35);
  return b;
};
I.fix = () => {
  // a point held by a fixed support: the triangle on hatched ground
  const b = fit();
  shade(b, [[10, 7.5], [4.8, 14], [15.2, 14]]);
  ink(b, [[2.5, 14], [17.5, 14]]);
  for (let x = 4; x <= 17.5; x += 3.2) ink(b, [[x, 14], [x - 2.6, 17.6]], "k kw");
  pt(b, [10, 6.2], 2.3);
  return b;
};
I.midpoint = () => {
  const b = fit(); const A: V2 = [2.5, 13], B: V2 = [17.5, 13];
  ink(b, [A, B]); tick(b, A, B, 0.25, 1.9); tick(b, A, B, 0.75, 1.9);
  pt(b, A, 1.5); pt(b, B, 1.5);
  b.dot("k p", [10, 13], 2.5); inkDot(b, [10, 13], 1);
  return b;
};
I.concentric = () => {
  const b = fit();
  shade(b, circ(10, 10, 8, 48)); shade(b, circ(10, 10, 4.2, 36), "p");
  ink(b, [[8.3, 10], [11.7, 10]], "k kw"); ink(b, [[10, 8.3], [10, 11.7]], "k kw");
  return b;
};
I.onEntity = () => {
  const b = fit(); const C: V2 = [10, 22], R = 15;
  const a = arcPts(C[0], C[1], R, 212, 328);
  ink(b, a);
  b.arrow(arcPts(C[0], C[1], R, 258, 238, 6), 2.3);
  b.arrow(arcPts(C[0], C[1], R, 282, 302, 6), 2.3);
  b.dot("k p", [10, 7], 2.5); inkDot(b, [10, 7], 1);
  return b;
};
I.symmetric = () => {
  const b = fit();
  ink(b, [[10, 1.5], [10, 18.5]], "k kw d");
  shade(b, [[8, 4], [2.5, 10], [8, 16]]); shade(b, [[12, 4], [17.5, 10], [12, 16]]);
  return b;
};
const padlock = (b: Ic) => {
  ink(b, [[6.4, 9.5], ...arcPts(10, 6.4, 3.6, 180, 360, 14), [13.6, 9.5]]);
  const body = rrect(3.8, 9.2, 16.2, 18, 2, 4);
  b.path("l", body); b.path("m", rect(12.6, 9.2, 16.2, 18).map(([x, y]) => [Math.min(x, 16.2 - (y < 11.2 || y > 16 ? 0.6 : 0)), y] as V2), true, "");
  b.path("k", body);
  return b;
};
I.lock = () => { const b = fit(); padlock(b); inkDot(b, [10, 12.6], 1.3); ink(b, [[10, 13], [10, 15.6]]); return b; };
I.dofDone = () => { const b = fit(); padlock(b); ink(b, [[7.2, 13.6], [9.3, 15.6], [13, 11.6]]); return b; };
I.dofFree = () => {
  const b = fit();
  b.arrow([[2, 10], [18, 10]], 2.8, "", true); b.arrow([[10, 2], [10, 18]], 2.8, "", true);
  b.dot("k p", [10, 10], 2.3);
  return b;
};
I.unjoin = () => {
  const b = fit();
  ink(b, [[2.5, 16.5], [8, 10]]); ink(b, [[17.5, 16.5], [12, 10]]);
  pt(b, [8, 10], 1.6); pt(b, [12, 10], 1.6);
  for (const [p, q] of [[[10, 7.4], [10, 3.6]], [[7.6, 6.8], [6.2, 4.4]], [[12.4, 6.8], [13.8, 4.4]]] as V2[][]) ink(b, [p, q], "k kw");
  return b;
};
I.cons = () => {
  // a sketch with its constraint badges showing
  const b = fit();
  const A: V2 = [2.5, 5], B: V2 = [17.5, 5], C: V2 = [17.5, 15], D: V2 = [2.5, 15];
  shade(b, [A, B, C, D]);
  ink(b, [[2.5, 11.4], [6.1, 11.4], [6.1, 15]], "k kw");
  tick(b, A, B, 0.5, 1.8); tick(b, D, C, 0.5, 1.8);
  tick(b, B, C, 0.5, 1.8, -0.6); tick(b, B, C, 0.5, 1.8, 0.6);
  return b;
};

// ------------------------------------------------ the sketch overhaul: shape variants and the new modify tools
// (the plain Line, 3-point Arc, Corners-on-circle Polygon and Centre-to-centre Slot are the icons above)
const rot = (pts: V2[], deg: number, c: V2 = [10, 10]): V2[] => {
  const a = deg * D2R, cs = Math.cos(a), sn = Math.sin(a);
  return pts.map(([x, y]) => [c[0] + (x - c[0]) * cs - (y - c[1]) * sn, c[1] + (x - c[0]) * sn + (y - c[1]) * cs] as V2);
};
const close = (p: V2[]) => [...p, p[0]];

// ---------------------------------------------------------------- line family
I.centerline = () => { const b = fit(); b.path("k", [[2.5, 16.5], [17.5, 3.5]], false, ' stroke-dasharray="4.2 1.6 0.8 1.6"'); return b; };
I.lineMid = () => { const b = fit(); ink(b, [[3, 16.5], [17, 3.5]]); pt(b, [17, 3.5]); b.dot("k p", [10, 10], 2.4); inkDot(b, [10, 10], 1.1); return b; };
I.lineArc = () => {
  const b = fit(); ink(b, [[2.5, 15], [10, 15]]);
  const a = arcPts(10, 9.5, 5.5, 90, -90, 20); ink(b, a);
  pt(b, [2.5, 15]); pt(b, [10, 15], 1.35); pt(b, a[a.length - 1]);
  return b;
};
// ---------------------------------------------------------------- rectangles
I.rect3 = () => {
  const b = fit(); const r = rot(rect(3.5, 6, 16.5, 14), -24);
  shade(b, r); pt(b, r[0], 1.4); pt(b, r[1], 1.4); pt(b, r[2], 1.4);
  return b;
};
I.rect3Center = () => {
  const b = fit(); const r = rot(rect(3.5, 6, 16.5, 14), -24);
  shade(b, r); inkDot(b, [10, 10], 1.4);
  const m = rot([[16.5, 10]], -24)[0]; pt(b, m, 1.35); pt(b, r[2], 1.35);
  return b;
};
I.parallelogram = () => {
  const b = fit(); const p: V2[] = [[2.5, 15], [13, 15], [17.5, 5], [7, 5]];
  shade(b, p); pt(b, p[0], 1.35); pt(b, p[1], 1.35); pt(b, p[2], 1.35);
  return b;
};
// ---------------------------------------------------------------- circles
I.circle2 = () => {
  const b = fit(); shade(b, circ(10, 10, 7.6, 48));
  ink(b, [[2.4, 10], [17.6, 10]], "k kw d"); pt(b, [2.4, 10]); pt(b, [17.6, 10]);
  return b;
};
I.circle3 = () => {
  const b = fit(); shade(b, circ(10, 10, 7.6, 48));
  for (const a of [200, 315, 85]) pt(b, [10 + 7.6 * Math.cos(a * D2R), 10 + 7.6 * Math.sin(a * D2R)]);
  return b;
};
I.circleTan2 = () => {
  const b = fit();
  ink(b, [[2, 18], [10, 2]]); ink(b, [[10, 2], [18, 18]]);
  // circle tangent to both sides of the wedge
  const c: V2 = [10, 12.4], r = 3.8; shade(b, circ(c[0], c[1], r, 40));
  inkDot(b, [6.6, 10.7], 1); inkDot(b, [13.4, 10.7], 1);
  return b;
};
I.circleTan3 = () => {
  const b = fit(); const t: V2[] = [[2, 17], [18, 17], [10, 3]];
  ink(b, close(t), "k kw");
  const c: V2 = [10, 12.2], r = 4.6; shade(b, circ(c[0], c[1], r, 40));
  inkDot(b, [10, 16.8], 0.95); inkDot(b, [6.1, 9.8], 0.95); inkDot(b, [13.9, 9.8], 0.95);
  return b;
};
// ---------------------------------------------------------------- arcs
I.arc3 = () => {
  const b = fit(); const a = arcPts(10, 14, 8.2, 192, 348);
  ink(b, a); pt(b, a[0]); pt(b, a[a.length - 1]); pt(b, a[Math.round(a.length / 2)], 1.35);
  return b;
};
I.arcCenter = () => {
  const b = fit(); const c: V2 = [7, 14]; const a = arcPts(c[0], c[1], 9.5, -80, 0, 22);
  ink(b, [c, a[0]], "k kw d"); ink(b, [c, a[a.length - 1]], "k kw d");
  ink(b, a); inkDot(b, c, 1.35); pt(b, a[0]); pt(b, a[a.length - 1]);
  return b;
};
I.arcTangent = () => {
  const b = fit(); ink(b, [[2.5, 15.5], [9, 15.5]]);
  const a = arcPts(9, 9, 6.5, 90, -40, 22); ink(b, a);
  pt(b, [2.5, 15.5], 1.35); pt(b, [9, 15.5]); pt(b, a[a.length - 1]);
  return b;
};
// ---------------------------------------------------------------- polygons
const hex = (r: number) => circ(10, 10, r, 6, 30 * D2R);
I.polyIn = () => { const b = fit(); b.path("k kw d", circ(10, 10, 8.2, 40)); shade(b, hex(8.2)); inkDot(b, [10, 10], 1.05); return b; };
I.polyOut = () => { const b = fit(); shade(b, hex(8.6)); b.path("k kw d", circ(10, 10, 8.6 * Math.cos(30 * D2R), 40)); inkDot(b, [10, 10], 1.05); return b; };
I.polyEdge = () => {
  const b = fit(); const h = hex(8.2); shade(b, h);
  ink(b, [h[1], h[2]], "s"); pt(b, h[1], 1.4); pt(b, h[2], 1.4);
  return b;
};
// ---------------------------------------------------------------- slots
I.slotC2C = () => { const b = fit(); shade(b, stadium(5.5, 14.5, 10, 4.6)); inkDot(b, [5.5, 10], 1.15); inkDot(b, [14.5, 10], 1.15); return b; };
I.slotOverall = () => { const b = fit(); shade(b, stadium(5.5, 14.5, 10, 4.6)); pt(b, [0.9, 10], 1.35); pt(b, [19.1, 10], 1.35); return b; };
I.slotCenter = () => { const b = fit(); shade(b, stadium(5.5, 14.5, 10, 4.6)); inkDot(b, [10, 10], 1.2); inkDot(b, [14.5, 10], 1); return b; };
const arcSlot = (b: Ic) => {
  const c: V2 = [10, 19], R = 11.5, w = 3.2;
  const end = (deg: number): V2 => [c[0] + R * Math.cos(deg * D2R), c[1] + R * Math.sin(deg * D2R)];
  const outer = arcPts(c[0], c[1], R + w, 220, 320, 24), inner = arcPts(c[0], c[1], R - w, 320, 220, 24);
  const capR = arcPts(...end(320), w, 320, 500, 12), capL = arcPts(...end(220), w, 40, 220, 12);
  shade(b, [...outer, ...capR, ...inner, ...capL]);
  return { c, R, end };
};
I.slotArc3 = () => {
  const b = fit(); const { end } = arcSlot(b);
  for (const a of [220, 270, 320]) pt(b, end(a), 1.2);
  return b;
};
I.slotArcCenter = () => {
  const b = fit(); const { c, end } = arcSlot(b);
  ink(b, [c, end(220)], "k kw d"); inkDot(b, c, 1.2);
  pt(b, end(220), 1.2); pt(b, end(320), 1.2);
  return b;
};
// ---------------------------------------------------------------- ellipse, spline
const ell = (a0 = 0, a1 = 360, n = 48): V2[] => Array.from({ length: n + 1 }, (_, i) => { const t = (a0 + (a1 - a0) * i / n) * D2R; return [10 + 8 * Math.cos(t), 10 + 5 * Math.sin(t)] as V2; });
I.ellipse = () => { const b = fit(); shade(b, ell(0, 360).slice(0, 48)); ink(b, [[2, 10], [18, 10]], "k kw d"); inkDot(b, [10, 10], 1.15); return b; };
I.ellipsePart = () => { const b = fit(); const e = ell(180, 360, 30); ink(b, e); ink(b, [[2, 10], [18, 10]], "k kw d"); pt(b, e[0]); pt(b, e[e.length - 1]); inkDot(b, [10, 10], 1.1); return b; };
I.splineCP = () => {
  const b = fit(); const p: V2[] = [[2.5, 15.5], [6, 3.5], [14, 16.5], [17.5, 4.5]];
  ink(b, p, "k kw d");
  // a cubic Bézier on those control points
  const q: V2[] = Array.from({ length: 25 }, (_, i) => { const t = i / 24, u = 1 - t;
    return [u * u * u * p[0][0] + 3 * u * u * t * p[1][0] + 3 * u * t * t * p[2][0] + t * t * t * p[3][0],
      u * u * u * p[0][1] + 3 * u * u * t * p[1][1] + 3 * u * t * t * p[2][1] + t * t * t * p[3][1]] as V2; });
  ink(b, q); for (const r of p) b.dot("kf", r, 1.05);
  return b;
};
// ---------------------------------------------------------------- new modify tools
I.extend = () => {
  const b = fit(); ink(b, [[16.5, 2.5], [16.5, 17.5]]);
  ink(b, [[2.5, 10], [9, 10]]); ink(b, [[9, 10], [16.5, 10]], "k kw d"); b.arrow([[11, 10], [15.6, 10]], 2.4, "", false);
  pt(b, [2.5, 10], 1.35);
  return b;
};
I.break = () => {
  const b = fit(); ink(b, [[2.5, 13], [8.6, 9.4]]); ink(b, [[11.4, 7.8], [17.5, 4.2]]);
  pt(b, [8.6, 9.4], 1.35); pt(b, [11.4, 7.8], 1.35);
  ink(b, [[6.5, 4.5], [8.4, 7.2]], "k kw"); ink(b, [[13.5, 12.5], [11.6, 10]], "k kw");
  return b;
};
I.sketchChamfer = () => {
  const b = fit(); const p: V2[] = [[3, 17], [3, 9], [9, 3], [17, 3]]; ink(b, p);
  ink(b, [[3, 9], [9, 3]], "s"); pt(b, [3, 9], 1.3); pt(b, [9, 3], 1.3);
  return b;
};
I.sketchFillet = () => {
  const b = fit(); ink(b, [[3, 17.5], [3, 10.5]]); ink(b, [[9.5, 4], [17.5, 4]]);
  ink(b, arcPts(9.5, 10.5, 6.5, 180, 270, 16), "s"); pt(b, [3, 10.5], 1.3); pt(b, [9.5, 4], 1.3);
  return b;
};
