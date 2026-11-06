// Text → solid, built straight from the font outlines.
// Fonts like Roboto draw letters from overlapping and even self-overlapping outlines (filled by the nonzero
// rule), which the kernel can't turn into faces directly. So the outlines are flattened finely and merged with
// Clipper using the nonzero rule into clean polygons-with-holes; each becomes one planar face and one prism.
// Letters that don't touch stay separate solids (no 3D booleans at all); touching ones come out merged.
import * as R from "replicad";
import ClipperLib from "clipper-lib";
import { Earcut as EarcutNS } from "three/src/extras/Earcut.js";
import { polyhedron } from "./generators";
const earcut = (d: number[], h: number[]) => EarcutNS.triangulate(d, h, 2) as number[];

type Shape = R.Shape3D;
type P = [number, number];

/** the opentype.js font replicad loaded (set by the worker once the font is in) */
let FONT: any = null;
export function setTextFont(f: any) { FONT = f; }
export const textFontReady = () => !!FONT;
/** cap height as a fraction of the em — older parts stored the em size as the text height */
export const capRatio = () => (FONT ? (FONT.tables?.os2?.sCapHeight || FONT.unitsPerEm * 0.7) / FONT.unitsPerEm : 0.7);

export interface TextLayout { text: string; size: number; spacing: number; lineHeight: number; align: "left" | "center" | "right" }
export interface TextResult { solid: Shape; parts: Shape[]; missing: string[]; width: number; height: number }

const area = (c: P[]) => { let a = 0; for (let i = 0; i < c.length; i++) { const p = c[i], q = c[(i + 1) % c.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; };
function inside(pt: P, poly: P[]) {
  let r = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) r = !r;
  }
  return r;
}
const bbox = (c: P[]) => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of c) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
function segsCross(a: P, b: P, c: P, d: P) {
  const o = (p: P, q: P, r: P) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
/** do the outlines of two polygons cross? */
function crosses(a: P[], b: P[]) {
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (segsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  return false;
}
function polysOverlap(a: P[], b: P[]) {
  const ba = bbox(a), bb = bbox(b);
  if (ba[2] < bb[0] || bb[2] < ba[0] || ba[3] < bb[1] || bb[3] < ba[1]) return false;
  if (inside(a[0], b) || inside(b[0], a)) return true;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) if (segsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  return false;
}

const SCALE = 1e4; // Clipper works in integers: 0.1 µm resolution

/** flatten a glyph path (opentype commands, y down) into closed polylines (y up) */
function flatten(cmds: any[], tol: number): P[][] {
  const out: P[][] = [];
  let cur: P[] = [];
  let pen: P = [0, 0];
  const flush = () => { if (cur.length >= 3) out.push(cur); cur = []; };
  const curve = (pts: P[]) => {
    const a = pts[0], b = pts[pts.length - 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    // how far the controls stray from the chord bounds the flattening error
    const dev = Math.max(...pts.slice(1, -1).map((c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / L));
    const n = Math.max(1, Math.min(48, Math.ceil(Math.sqrt(dev / tol))));
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      let q = pts;
      while (q.length > 1) q = q.slice(1).map((p, k) => [q[k][0] + (p[0] - q[k][0]) * t, q[k][1] + (p[1] - q[k][1]) * t] as P);
      cur.push(q[0]);
    }
  };
  for (const c of cmds) {
    if (c.type === "M") { flush(); pen = [c.x, -c.y]; cur.push(pen); }
    else if (c.type === "L") { pen = [c.x, -c.y]; cur.push(pen); }
    else if (c.type === "Q") { curve([pen, [c.x1, -c.y1], [c.x, -c.y]]); pen = [c.x, -c.y]; }
    else if (c.type === "C") { curve([pen, [c.x1, -c.y1], [c.x2, -c.y2], [c.x, -c.y]]); pen = [c.x, -c.y]; }
    else if (c.type === "Z") flush();
  }
  flush();
  return out;
}

/** planar face from a polygon and its holes (outline CCW, holes CW so the face points +Z) */
export function faceOf(outer: P[], holes: P[][]): R.Face {
  const wire = (pts: P[], ccw: boolean) => {
    const q = (area(pts) > 0) === ccw ? pts : [...pts].reverse();
    return R.assembleWire(q.map((p, i) => { const n = q[(i + 1) % q.length]; return R.makeLine([p[0], p[1], 0], [n[0], n[1], 0]); }));
  };
  return R.makeFace(wire(outer, true), holes.map((hh) => wire(hh, false)));
}

/**
 * Text solid in the local frame: Z from 0 to `depth`, the text block centred vertically on Y = 0 and aligned
 * on X = 0 (left edge, centre or right edge). `size` is the capital-letter height.
 */
export function textSolid(o: TextLayout, depth: number): TextResult {
  const t = textRegions(o);
  const parts: Shape[] = t.regions.map((r) => R.basicFaceExtrusion(faceOf(r.outer, r.holes), new R.Vector([0, 0, depth])) as Shape);
  const solid = (parts.length === 1 ? parts[0] : R.makeCompound(parts)) as Shape;
  return { solid, parts, missing: t.missing, width: t.width, height: t.height };
}

/** the text as clean polygons-with-holes (outline CCW, holes CW), laid out as textSolid describes */
export function textRegions(o: TextLayout, coarse = false): { regions: { outer: P[]; holes: P[][] }[]; missing: string[]; width: number; height: number; tol: number } {
  if (!FONT) throw new Error("The text font is still loading — try again in a moment");
  const lines = o.text.replace(/\r/g, "").split("\n");
  if (!lines.some((l) => l.trim())) throw new Error("Type some text");
  if (o.text.length > 400) throw new Error("That's a lot of text — 400 characters at most");
  if (lines.length > 12) throw new Error("12 lines at most");
  const capUnits = FONT.tables?.os2?.sCapHeight || FONT.unitsPerEm * 0.7;
  const fontSize = (o.size * FONT.unitsPerEm) / capUnits; // opentype sizes are em sizes; `size` is the cap height
  const scale = fontSize / FONT.unitsPerEm;
  // (wrapped text is built facet by facet: a coarser outline, still far finer than a printer draws, keeps it quick)
  const tol = Math.max(5e-4, o.size / (coarse ? 250 : 600));
  const lineStep = o.size * o.lineHeight * 1.45;
  const missing = new Set<string>();
  const glyphOf = (ch: string) => { const g = FONT.charToGlyph(ch); if (!g || (g.index === 0 && ch.trim())) { missing.add(ch); return null; } return g; };
  // pass 1: line widths (advances + kerning + extra spacing)
  const layout = lines.map((line) => {
    const items: { g: any; x: number }[] = [];
    let x = 0;
    const chars = [...line];
    chars.forEach((ch, i) => {
      const g = glyphOf(ch); if (!g) return;
      items.push({ g, x });
      const nextCh = chars.slice(i + 1).find((c) => FONT.charToGlyph(c));
      const kern = nextCh ? FONT.getKerningValue(g, FONT.charToGlyph(nextCh)) : 0;
      x += (g.advanceWidth + kern) * scale + o.spacing;
    });
    return { items, width: Math.max(0, x - o.spacing) };
  });
  const blockTop = o.size, blockBottom = -(lines.length - 1) * lineStep;
  const shiftY = -(blockTop + blockBottom) / 2;
  // pass 2: every outline at its final place, merged by the nonzero rule
  const C = ClipperLib as any;
  const clipper = new C.Clipper();
  let any = false;
  layout.forEach((ln, li) => {
    const x0 = o.align === "center" ? -ln.width / 2 : o.align === "right" ? -ln.width : 0;
    const base = -li * lineStep + shiftY;
    for (const it of ln.items) {
      // one glyph at a time keeps each glyph's own winding (a glyph's holes never punch a neighbour)
      const gc = new C.Clipper();
      const paths = flatten(it.g.getPath(x0 + it.x, -base, fontSize).commands, tol).map((c) => c.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) })));
      if (!paths.length) continue;
      gc.AddPaths(paths, C.PolyType.ptSubject, true);
      const merged = new C.Paths();
      gc.Execute(C.ClipType.ctUnion, merged, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
      if (merged.length) { clipper.AddPaths(merged, C.PolyType.ptSubject, true); any = true; }
    }
  });
  if (!any) throw new Error(missing.size ? `This font has none of those characters (${[...missing].join(" ")})` : "Type some text");
  // then all glyphs together (touching letters merge); a PolyTree keeps holes with their outline
  const tree = new C.PolyTree();
  clipper.Execute(C.ClipType.ctUnion, tree, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  const clean = (path: any[]): P[] => {
    const cp = C.Clipper.CleanPolygon(path, tol * SCALE * 0.25) as any[];
    return cp.map((q) => [q.X / SCALE, q.Y / SCALE] as P);
  };
  const regions: { outer: P[]; holes: P[][] }[] = [];
  const walk = (node: any) => {
    for (const ch of node.Childs()) {
      if (!ch.IsHole()) {
        const outer = clean(ch.Contour());
        const holes = ch.Childs().map((hh: any) => clean(hh.Contour())).filter((hh: P[]) => hh.length >= 3 && Math.abs(area(hh)) > tol * tol);
        if (outer.length >= 3 && Math.abs(area(outer)) > tol * tol) regions.push({ outer, holes });
        for (const hh of ch.Childs()) walk(hh); // islands inside holes
      }
    }
  };
  walk(tree);
  if (!regions.length) throw new Error("That text came out empty");
  const ccw = (c: P[], want: boolean) => ((area(c) > 0) === want ? c : [...c].reverse());
  return {
    regions: regions.map((r) => ({ outer: ccw(r.outer, true), holes: r.holes.map((hh) => ccw(hh, false)) })),
    missing: [...missing], width: Math.max(...layout.map((l) => l.width)), height: blockTop - blockBottom, tol,
  };
}

/** a cylinder to wrap text round: its axis (through `origin`), radius, and the direction (from the axis) of the
 * text's centre line; `inside` for text on the inside wall of a bore, read from inside it */
export interface Wrap { origin: [number, number, number]; axis: [number, number, number]; radius: number; ref: [number, number, number]; inside?: boolean }
type P3 = [number, number, number];

/**
 * Text wrapped round a cylinder: each letter bent onto it, standing from radius `rLo` to `rHi`. `off` moves the
 * text round the surface (as a distance measured on it) and along the axis. Built facet by facet: every letter is
 * cut into narrow strips across the way round (so its flat facets hug the curve), its two curved faces are
 * triangulated from those strips and its walls follow the outline — one closed polyhedron per letter.
 */
export function wrappedTextSolids(o: TextLayout, w: Wrap, off: [number, number], rLo: number, rHi: number): { parts: Shape[]; missing: string[]; width: number; height: number } {
  const t = textRegions(o, true);
  const R0 = w.radius;
  if (!(R0 > 0)) throw new Error("That round face has no radius");
  if (t.width + 2 * Math.abs(off[0]) > 2 * Math.PI * R0 * 0.98 && t.width > 2 * Math.PI * R0 * 0.98) throw new Error("The text is longer than the way round — make it smaller or shorter");
  const sgn = w.inside ? -1 : 1;
  // frame: Z along the axis, X towards the text's centre line, Y = Z × X
  const nz = unit(w.axis), x0 = unit(sub(w.ref, scale(nz, dot(w.ref, nz)))), ny = cross(nz, x0);
  const at = (u: number, v: number, r: number): P3 => {
    const th = (sgn * (u + off[0])) / R0, c = Math.cos(th) * r, s = Math.sin(th) * r, vv = v + off[1];
    return [w.origin[0] + x0[0] * c + ny[0] * s + nz[0] * vv, w.origin[1] + x0[1] * c + ny[1] * s + nz[1] * vv, w.origin[2] + x0[2] * c + ny[2] * s + nz[2] * vv];
  };
  // strip width: the flat facets stray from the true curve by at most ~0.01 mm
  const strip = Math.max(0.25, Math.min(3, Math.sqrt(8 * Math.max(R0, rHi) * 0.01)));
  const C = ClipperLib as any;
  const toC = (c: P[]) => c.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
  const parts: Shape[] = [];
  for (const reg of t.regions) {
    const [bx0, by0, bx1, by1] = bbox(reg.outer);
    // the letter cut into strips: pieces (outline + holes) in Clipper's integer coordinates
    type IP = { X: number; Y: number };
    const pieces: { outer: IP[]; holes: IP[][]; a: number; b: number }[] = [];
    const lines = new Set<number>();
    for (let k = Math.floor(bx0 / strip); k * strip < bx1; k++) {
      const a = Math.round(k * strip * SCALE), b = Math.round((k + 1) * strip * SCALE), y0 = Math.round((by0 - 1) * SCALE), y1 = Math.round((by1 + 1) * SCALE);
      lines.add(a); lines.add(b);
      const cl = new C.Clipper();
      cl.AddPaths([toC(reg.outer), ...reg.holes.map(toC)], C.PolyType.ptSubject, true);
      cl.AddPath([{ X: a, Y: y0 }, { X: b, Y: y0 }, { X: b, Y: y1 }, { X: a, Y: y1 }], C.PolyType.ptClip, true);
      const tree = new C.PolyTree();
      cl.Execute(C.ClipType.ctIntersection, tree, C.PolyFillType.pftEvenOdd, C.PolyFillType.pftNonZero);
      const add = (node: any) => {
        for (const ch of node.Childs()) {
          if (ch.IsHole()) continue;
          pieces.push({ outer: ch.Contour(), holes: ch.Childs().map((hh: any) => hh.Contour()), a, b });
          for (const hh of ch.Childs()) add(hh);
        }
      };
      add(tree);
    }
    // neighbouring strips meet along a cut line, but one side may have a corner there that the other doesn't
    // (where a hole touches the line): add every corner on a cut line to the edges along it on both sides, so the
    // two sides share exactly the same edges and the letter closes up without seams
    const onLine = new Map<number, number[]>();
    for (const pc of pieces) for (const c of [pc.outer, ...pc.holes]) for (const q of c) if (lines.has(q.X)) { let l = onLine.get(q.X); if (!l) onLine.set(q.X, (l = [])); l.push(q.Y); }
    const split = (c: IP[]): IP[] => {
      const out: IP[] = [];
      for (let i = 0; i < c.length; i++) {
        const p = c[i], q = c[(i + 1) % c.length];
        out.push(p);
        if (p.X !== q.X || !lines.has(p.X)) continue;
        const lo = Math.min(p.Y, q.Y), hi = Math.max(p.Y, q.Y);
        const mids = [...new Set(onLine.get(p.X) ?? [])].filter((y) => y > lo && y < hi).sort((m, n) => (q.Y > p.Y ? m - n : n - m));
        for (const y of mids) out.push({ X: p.X, Y: y });
      }
      return out;
    };
    const fl = (c: IP[]) => c.map((q) => [q.X / SCALE, q.Y / SCALE] as P);
    // the curved faces: a piece whose corners all lie on its strip's two cut lines is flat once bent (it spans two
    // lines along the axis), so it stays one face; anything else is triangulated
    const caps: P[][] = [];
    for (const pc of pieces) {
      if (pc.outer.length < 3) continue;
      const o = split(pc.outer);
      if (!pc.holes.length && o.every((q) => q.X === pc.a || q.X === pc.b)) { const f = fl(o); caps.push(area(f) > 0 ? f : [...f].reverse()); }
      else caps.push(...triangulate(fl(o), pc.holes.map((hh) => fl(split(hh)))));
    }
    if (!caps.length) continue;
    // the walls stand on the outline of all that: edges used by one face only (each kept in its face's CCW
    // direction, so the letter is on its left)
    const kq = (p: P) => `${Math.round(p[0] * SCALE)},${Math.round(p[1] * SCALE)}`;
    const ek = (p: P, q: P) => { const a = kq(p), b = kq(q); return a < b ? a + "|" + b : b + "|" + a; };
    const count = new Map<string, number>();
    for (const c of caps) for (let i = 0; i < c.length; i++) { const k = ek(c[i], c[(i + 1) % c.length]); count.set(k, (count.get(k) ?? 0) + 1); }
    const polys: P3[][] = [];
    const same = (x: number, y: number) => Math.abs(x - y) < 0.5 / SCALE;
    for (const c of caps) {
      polys.push(c.map((p) => at(p[0], p[1], rHi)));
      polys.push([...c].reverse().map((p) => at(p[0], p[1], rLo)));
      for (let i = 0; i < c.length; i++) {
        const p = c[i], q = c[(i + 1) % c.length];
        if (count.get(ek(p, q)) !== 1) continue;
        // along the axis or straight round it, a wall is flat: one face; otherwise two triangles
        if (same(p[0], q[0]) || same(p[1], q[1])) polys.push([at(p[0], p[1], rHi), at(p[0], p[1], rLo), at(q[0], q[1], rLo), at(q[0], q[1], rHi)]);
        else polys.push([at(p[0], p[1], rHi), at(p[0], p[1], rLo), at(q[0], q[1], rLo)], [at(p[0], p[1], rHi), at(q[0], q[1], rLo), at(q[0], q[1], rHi)]);
      }
    }
    // the windings above face out for text on the outside; the mirror image (inside a bore) turns them all in
    const own = (pp: P3[]): P3 => { const u = sub(pp[1], pp[0]), v = sub(pp[2], pp[0]); const n = cross(u, v); return sgn > 0 ? n : scale(n, -1); };
    parts.push(polyhedron(polys, own));
  }
  if (!parts.length) throw new Error("That text came out empty");
  return { parts, missing: t.missing, width: t.width, height: t.height };
}

/** ear-clipping triangulation of a polygon with holes (CCW triangles) */
function triangulate(outer: P[], holes: P[][]): [P, P, P][] {
  const flat: number[] = [], hi: number[] = [];
  const pts: P[] = [];
  const push = (c: P[]) => { for (const p of c) { flat.push(p[0], p[1]); pts.push(p); } };
  push(outer);
  for (const hh of holes) { if (hh.length < 3) continue; hi.push(pts.length); push(hh); }
  const idx = earcut(flat, hi);
  const out: [P, P, P][] = [];
  for (let i = 0; i < idx.length; i += 3) {
    const a = pts[idx[i]], b = pts[idx[i + 1]], c = pts[idx[i + 2]];
    const ar = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(ar) < 1e-12) continue;
    out.push(ar > 0 ? [a, b, c] : [a, c, b]);
  }
  return out;
}
const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const scale = (a: P3, k: number): P3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: P3): P3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
