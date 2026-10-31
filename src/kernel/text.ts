// Text → solid, built straight from the font outlines.
// Fonts like Roboto draw letters from overlapping and even self-overlapping outlines (filled by the nonzero
// rule), which the kernel can't turn into faces directly. So the outlines are flattened finely and merged with
// Clipper using the nonzero rule into clean polygons-with-holes; each becomes one planar face and one prism.
// Letters that don't touch stay separate solids (no 3D booleans at all); touching ones come out merged.
import * as R from "replicad";
import ClipperLib from "clipper-lib";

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
function faceOf(outer: P[], holes: P[][]): R.Face {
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
  if (!FONT) throw new Error("The text font is still loading — try again in a moment");
  const lines = o.text.replace(/\r/g, "").split("\n");
  if (!lines.some((l) => l.trim())) throw new Error("Type some text");
  if (o.text.length > 400) throw new Error("That's a lot of text — 400 characters at most");
  if (lines.length > 12) throw new Error("12 lines at most");
  const capUnits = FONT.tables?.os2?.sCapHeight || FONT.unitsPerEm * 0.7;
  const fontSize = (o.size * FONT.unitsPerEm) / capUnits; // opentype sizes are em sizes; `size` is the cap height
  const scale = fontSize / FONT.unitsPerEm;
  const tol = Math.max(5e-4, o.size / 600);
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
  const parts: Shape[] = regions.map((r) => R.basicFaceExtrusion(faceOf(r.outer, r.holes), new R.Vector([0, 0, depth])) as Shape);
  const solid = (parts.length === 1 ? parts[0] : R.makeCompound(parts)) as Shape;
  return { solid, parts, missing: [...missing], width: Math.max(...layout.map((l) => l.width)), height: blockTop - blockBottom };
}
