// 2D drawings in and out: DXF and SVG files ↔ simple primitives in millimetres (lines, circles, arcs, Bézier runs and
// polylines), for importing laser / vinyl / drawing files into a sketch and exporting a sketch or a flat face.
import { parseXml } from "./export";
import { entityBeziers } from "../core/spline";
import type { SketchFeature } from "../core/types";

export type V2 = [number, number];
export type Bez = [V2, V2, V2, V2];
/** arcs run anticlockwise from a0 to a1 (radians); `bez`: a smooth run of cubic Béziers end to end */
export type VPrim =
  | { k: "line"; a: V2; b: V2 }
  | { k: "circle"; c: V2; r: number }
  | { k: "arc"; c: V2; r: number; a0: number; a1: number }
  | { k: "bez"; b: Bez[]; closed?: boolean }
  | { k: "poly"; pts: V2[]; closed?: boolean }
  | { k: "point"; p: V2 };

export interface Drawing {
  prims: VPrim[];
  /** did the file say what its units are? (if not, millimetres were assumed — DXF — or 96 px to the inch — SVG) */
  unitsKnown: boolean;
  /** what the units were, for telling the person */
  unitName: string;
}

const TAU = Math.PI * 2;
const norm = (a: number) => ((a % TAU) + TAU) % TAU;
const arcPt = (c: V2, r: number, a: number): V2 => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];

// ================================================================== DXF in
const DXF_UNITS: Record<number, [number, string]> = { 1: [25.4, "inches"], 2: [304.8, "feet"], 4: [1, "millimetres"], 5: [10, "centimetres"], 6: [1000, "metres"], 8: [0.0254, "mils"], 9: [0.001, "microns"] };

/** read the 2D geometry of a DXF (ASCII): lines, circles, arcs, polylines with bulges, splines, ellipses, points, block inserts */
export function parseDXF(text: string): Drawing {
  const lines = text.split(/\r?\n/);
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i].trim(), 10), lines[i + 1].trim()]);
  let unit = 0;
  // header: $INSUNITS
  for (let i = 0; i < pairs.length; i++) if (pairs[i][0] === 9 && pairs[i][1] === "$INSUNITS") { const v = pairs[i + 1]; if (v && v[0] === 70) unit = +v[1]; break; }
  // split into entities: each starts at a 0 code
  type Ent = { type: string; g: [number, string][] };
  const sections = new Map<string, Ent[]>();
  const blocks = new Map<string, { base: V2; ents: Ent[] }>();
  let sec = "", cur: Ent | null = null, list: Ent[] = [];
  let block: { name: string; base: V2; ents: Ent[] } | null = null;
  const flush = () => { if (cur) { (block ? block.ents : list).push(cur); cur = null; } };
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 0) {
      flush();
      if (v === "SECTION") { const n = pairs[i + 1]; sec = n && n[0] === 2 ? n[1] : ""; list = []; sections.set(sec, list); i++; continue; }
      if (v === "ENDSEC") { sec = ""; continue; }
      if (sec === "BLOCKS" && v === "BLOCK") {
        const g: [number, string][] = []; let j = i + 1; for (; j < pairs.length && pairs[j][0] !== 0; j++) g.push(pairs[j]);
        const name = g.find((x) => x[0] === 2)?.[1] ?? ""; block = { name, base: [+(g.find((x) => x[0] === 10)?.[1] ?? 0), +(g.find((x) => x[0] === 20)?.[1] ?? 0)], ents: [] };
        i = j - 1; continue;
      }
      if (sec === "BLOCKS" && v === "ENDBLK") { if (block) blocks.set(block.name, { base: block.base, ents: block.ents }); block = null; continue; }
      cur = { type: v, g: [] };
      continue;
    }
    if (cur) cur.g.push([c, v]);
  }
  flush();
  const out: VPrim[] = [];
  // a 2D affine transform [a b c d e f]: x' = a x + c y + e, y' = b x + d y + f
  type M = [number, number, number, number, number, number];
  const I: M = [1, 0, 0, 1, 0, 0];
  const ap = (m: M, p: V2): V2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  const mm = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const MAX_PRIMS = 200_000, inBlocks: string[] = [];
  const emit = (ents: Ent[], m: M, depth: number) => {
    const det = m[0] * m[3] - m[1] * m[2], sc = Math.sqrt(Math.abs(det)), flip = det < 0;
    const similar = Math.abs(Math.hypot(m[0], m[1]) - Math.hypot(m[2], m[3])) < 1e-9 * Math.max(1, sc) && Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-9 * Math.max(1, sc * sc);
    const rot = Math.atan2(m[1], m[0]);
    const arc = (c: V2, r: number, a0: number, a1: number, ocsFlip: boolean) => {
      // an arc is anticlockwise from a0 to a1 in its own frame; a mirror on the way turns it round
      if (ocsFlip) { c = [-c[0], c[1]]; [a0, a1] = [Math.PI - a1, Math.PI - a0]; }
      if (similar) {
        const C = ap(m, c), R = r * sc;
        if (flip) out.push({ k: "arc", c: C, r: R, a0: norm(rot - a1), a1: norm(rot - a0) });
        else out.push({ k: "arc", c: C, r: R, a0: norm(a0 + rot), a1: norm(a1 + rot) });
      } else {
        let span = norm(a1 - a0); if (span < 1e-9) span = TAU;
        const n = Math.max(8, Math.ceil(span / (Math.PI / 18)));
        out.push({ k: "poly", pts: Array.from({ length: n + 1 }, (_, i) => ap(m, arcPt(c, r, a0 + (span * i) / n))) });
      }
    };
    for (const e of ents) {
      const g = e.g, num = (code: number, d = 0) => { const x = g.find((p) => p[0] === code); return x ? +x[1] : d; };
      const all = (code: number) => g.filter((p) => p[0] === code).map((p) => +p[1]);
      const ocsFlip = num(230, 1) < 0; // extrusion pointing down: the entity's own X runs the other way
      const ocs = (p: V2): V2 => (ocsFlip ? [-p[0], p[1]] : p);
      switch (e.type) {
        case "LINE": out.push({ k: "line", a: ap(m, [num(10), num(20)]), b: ap(m, [num(11), num(21)]) }); break;
        case "POINT": out.push({ k: "point", p: ap(m, [num(10), num(20)]) }); break;
        case "CIRCLE": {
          const c = ocs([num(10), num(20)]), r = num(40);
          if (similar) out.push({ k: "circle", c: ap(m, c), r: r * sc }); else arc([num(10), num(20)], r, 0, TAU, ocsFlip);
          break;
        }
        case "ARC": arc([num(10), num(20)], num(40), (num(50) * Math.PI) / 180, (num(51) * Math.PI) / 180, ocsFlip); break;
        case "LWPOLYLINE": {
          const closed = (num(70) & 1) === 1;
          const pts: { p: V2; b: number }[] = [];
          for (const [c, v] of g) { if (c === 10) pts.push({ p: [+v, 0], b: 0 }); else if (c === 20 && pts.length) pts[pts.length - 1].p[1] = +v; else if (c === 42 && pts.length) pts[pts.length - 1].b = +v; }
          polyWithBulges(pts.map((x) => ({ p: ocs(x.p), b: ocsFlip ? -x.b : x.b })), closed, m, out);
          break;
        }
        case "POLYLINE": break; // its VERTEX entities follow
        case "VERTEX": break;
        case "SPLINE": {
          const fx = all(11), fy = all(21), cx = all(10), cy = all(20), knots = all(40), deg = Math.round(num(71, 3)), closed = (num(70) & 1) === 1;
          if (!(deg >= 1 && deg <= 10)) break;
          let pts: V2[];
          if (cx.length >= 2 && knots.length >= cx.length + deg + 1) pts = sampleBSpline(cx.map((x, i) => [x, cy[i]] as V2), knots, deg, all(41));
          else if (fx.length >= 2) pts = fx.map((x, i) => [x, fy[i]] as V2);
          else break;
          out.push({ k: "poly", pts: pts.map((p) => ap(m, ocs(p))), closed });
          break;
        }
        case "ELLIPSE": {
          const c: V2 = [num(10), num(20)], maj: V2 = [num(11), num(21)], ratio = num(40, 1);
          let t0 = num(41, 0), t1 = num(42, TAU);
          if (!Number.isFinite(t0) || !Number.isFinite(t1) || Math.abs(t0) > 1e3 || Math.abs(t1) > 1e3) break;
          if (t1 <= t0) t1 += TAU;
          if (t1 - t0 > TAU) t1 = t0 + TAU;
          const minr: V2 = [-maj[1] * ratio, maj[0] * ratio];
          const n = Math.max(12, Math.ceil(((t1 - t0) / TAU) * 64));
          const full = Math.abs(t1 - t0 - TAU) < 1e-6;
          const pts = Array.from({ length: full ? n : n + 1 }, (_, i) => { const t = t0 + ((t1 - t0) * i) / n; return ap(m, ocs([c[0] + maj[0] * Math.cos(t) + minr[0] * Math.sin(t), c[1] + maj[1] * Math.cos(t) + minr[1] * Math.sin(t)])); });
          out.push({ k: "poly", pts, closed: full });
          break;
        }
        case "INSERT": {
          // (a block that inserts itself, directly or round a loop, is left out; so is anything past the limit)
          const bn = g.find((p) => p[0] === 2)?.[1] ?? "";
          const b = blocks.get(bn); if (!b || depth > 8 || inBlocks.includes(bn) || out.length > MAX_PRIMS) break;
          const sx = num(41, 1), sy = num(42, 1), r = (num(50) * Math.PI) / 180, at: V2 = [num(10), num(20)];
          const cs = Math.cos(r), sn = Math.sin(r);
          // block → base point off, scale, turn, move to the insert point
          const t: M = mm([cs, sn, -sn, cs, at[0], at[1]], mm([sx, 0, 0, sy, 0, 0], [1, 0, 0, 1, -b.base[0], -b.base[1]]));
          inBlocks.push(bn);
          try { emit(b.ents, mm(m, t), depth + 1); } finally { inBlocks.pop(); }
          break;
        }
      }
    }
    // old-style POLYLINE … VERTEX … SEQEND runs
    for (let i = 0; i < ents.length; i++) {
      if (ents[i].type !== "POLYLINE") continue;
      const closed = ((+(ents[i].g.find((p) => p[0] === 70)?.[1] ?? 0)) & 1) === 1;
      const pts: { p: V2; b: number }[] = [];
      for (let j = i + 1; j < ents.length && ents[j].type === "VERTEX"; j++) {
        const vg = ents[j].g, n = (c: number) => +(vg.find((p) => p[0] === c)?.[1] ?? 0);
        if ((n(70) & 16) === 16) continue; // spline frame points
        pts.push({ p: [n(10), n(20)], b: n(42) });
      }
      polyWithBulges(pts, closed, m, out);
    }
  };
  emit(sections.get("ENTITIES") ?? [], I, 0);
  const u = DXF_UNITS[unit];
  const s = u ? u[0] : 1;
  return { prims: s === 1 ? out : out.map((p) => scalePrim(p, s)), unitsKnown: !!u, unitName: u ? u[1] : "millimetres" };
}

/** polyline vertices with DXF bulges (tan of a quarter of the arc's angle; positive = anticlockwise) */
function polyWithBulges(pts: { p: V2; b: number }[], closed: boolean, m: number[], out: VPrim[]) {
  const ap = (p: V2): V2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  const det = m[0] * m[3] - m[1] * m[2], flip = det < 0;
  const n = pts.length; if (n < 2) return;
  let run: V2[] = [];
  const endRun = () => { if (run.length >= 2) out.push({ k: "poly", pts: run }); run = []; };
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const A = pts[i], B = pts[(i + 1) % n];
    if (Math.abs(A.b) < 1e-9) { if (!run.length) run.push(ap(A.p)); run.push(ap(B.p)); continue; }
    endRun();
    const p1 = ap(A.p), p2 = ap(B.p), bulge = flip ? -A.b : A.b;
    const th = 4 * Math.atan(bulge), d = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    if (d < 1e-12) continue;
    const r = d / (2 * Math.sin(Math.abs(th) / 2));
    const mid: V2 = [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2];
    const h = Math.sqrt(Math.max(0, r * r - (d / 2) ** 2)) * (Math.abs(th) > Math.PI ? -1 : 1);
    const ux = (p2[0] - p1[0]) / d, uy = (p2[1] - p1[1]) / d;
    const side = bulge > 0 ? 1 : -1;
    const c: V2 = [mid[0] - uy * h * side, mid[1] + ux * h * side];
    const a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0]), a2 = Math.atan2(p2[1] - c[1], p2[0] - c[0]);
    out.push(bulge > 0 ? { k: "arc", c, r, a0: norm(a1), a1: norm(a2) } : { k: "arc", c, r, a0: norm(a2), a1: norm(a1) });
  }
  endRun();
  // a closed run of straight segments only: one closed polyline
  const last = out[out.length - 1];
  if (closed && last?.k === "poly" && last.pts.length === n + 1 && pts.every((x) => Math.abs(x.b) < 1e-9)) { last.pts.pop(); last.closed = true; }
}

/** points along a B-spline (control points, knot vector, degree; weights for NURBS) */
function sampleBSpline(cp: V2[], knots: number[], deg: number, w: number[]): V2[] {
  const n = cp.length, wt = (i: number) => (w.length === n ? w[i] : 1);
  const t0 = knots[deg], t1 = knots[n];
  const steps = Math.max(16, n * 8);
  const out: V2[] = [];
  for (let s = 0; s <= steps; s++) {
    const t = Math.min(t1 - 1e-12, t0 + ((t1 - t0) * s) / steps);
    let k = deg; while (k < n - 1 && t >= knots[k + 1]) k++;
    // de Boor, homogeneous
    const d = Array.from({ length: deg + 1 }, (_, j) => { const i = j + k - deg; return [cp[i][0] * wt(i), cp[i][1] * wt(i), wt(i)]; });
    for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
      const i = j + k - deg, den = knots[i + deg - r + 1] - knots[i];
      const a = den === 0 ? 0 : (t - knots[i]) / den;
      for (let q = 0; q < 3; q++) d[j][q] = (1 - a) * d[j - 1][q] + a * d[j][q];
    }
    out.push([d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]]);
  }
  return out;
}

export function scalePrim(p: VPrim, s: number, t: V2 = [0, 0]): VPrim {
  const f = (q: V2): V2 => [q[0] * s + t[0], q[1] * s + t[1]];
  switch (p.k) {
    case "line": return { k: "line", a: f(p.a), b: f(p.b) };
    case "circle": return { k: "circle", c: f(p.c), r: p.r * s };
    case "arc": return { ...p, c: f(p.c), r: p.r * s };
    case "bez": return { ...p, b: p.b.map((b) => b.map(f) as Bez) };
    case "poly": return { ...p, pts: p.pts.map(f) };
    case "point": return { k: "point", p: f(p.p) };
  }
}

// ================================================================== SVG in
const PX = 25.4 / 96;
const LEN_UNITS: Record<string, number> = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: PX, "": PX };

/** read the shapes of an SVG: paths (all commands), rect, circle, ellipse, line, polyline, polygon — with transforms */
export function parseSVG(text: string): Drawing {
  const doc = parseXml(text);
  const svg = findTag(doc, "svg");
  if (!svg) throw new Error("No <svg> in that file");
  // user units → mm: from width / height in real units and the viewBox, else 96 px to the inch
  const len = (s: string | undefined) => { const m = /^\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*([a-z%]*)\s*$/i.exec(s ?? ""); return m ? { v: +m[1], u: m[2].toLowerCase() } : null; };
  const W = len(svg.attrs.width), H = len(svg.attrs.height);
  const vb = (svg.attrs.viewBox ?? svg.attrs.viewbox ?? "").trim().split(/[\s,]+/).map(Number);
  let s = PX, unitsKnown = false, unitName = "pixels (96 to the inch)";
  if (W && W.u !== "%" && LEN_UNITS[W.u] != null) {
    const wmm = W.v * LEN_UNITS[W.u];
    s = vb.length === 4 && vb[2] > 0 ? wmm / vb[2] : LEN_UNITS[W.u];
    if (W.u && W.u !== "px") { unitsKnown = true; unitName = { mm: "millimetres", cm: "centimetres", in: "inches", pt: "points", pc: "picas" }[W.u] ?? W.u; }
  } else if (H && H.u !== "%" && LEN_UNITS[H.u] != null && vb.length === 4 && vb[3] > 0) {
    s = (H.v * LEN_UNITS[H.u]) / vb[3];
    if (H.u && H.u !== "px") { unitsKnown = true; unitName = H.u; }
  }
  type M = [number, number, number, number, number, number];
  const ap = (m: M, p: V2): V2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  const mm = (m: M, n: M): M => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  // the top: to millimetres, with y turned up
  const vx = vb.length === 4 ? vb[0] : 0, vy = vb.length === 4 ? vb[1] : 0;
  const top: M = [s, 0, 0, -s, -vx * s, vy * s];
  const out: VPrim[] = [];
  const num = (v: string | undefined, d = 0) => { const x = parseFloat(v ?? ""); return Number.isFinite(x) ? x : d; };
  const walk = (n: typeof svg, m: M) => {
    if (["defs", "clipPath", "mask", "symbol", "marker", "pattern", "style", "title", "desc", "metadata", "text"].includes(n.tag)) return;
    if (n.attrs.display === "none" || /display\s*:\s*none/.test(n.attrs.style ?? "")) return;
    const t = n.attrs.transform ? mm(m, parseTransform(n.attrs.transform)) : m;
    const segs: Seg[][] = [];
    switch (n.tag) {
      case "path": segs.push(...parsePath(n.attrs.d ?? "")); break;
      case "line": segs.push([{ k: "L", p0: [num(n.attrs.x1), num(n.attrs.y1)], p1: [num(n.attrs.x2), num(n.attrs.y2)] }]); break;
      case "polyline": case "polygon": {
        const v = (n.attrs.points ?? "").trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
        const pts: V2[] = []; for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i], v[i + 1]]);
        if (n.tag === "polygon" && pts.length > 2) pts.push(pts[0]);
        const run: Seg[] = []; for (let i = 0; i + 1 < pts.length; i++) run.push({ k: "L", p0: pts[i], p1: pts[i + 1] });
        if (run.length) segs.push(run);
        break;
      }
      case "rect": {
        const x = num(n.attrs.x), y = num(n.attrs.y), w = num(n.attrs.width), h = num(n.attrs.height);
        if (!(w > 0 && h > 0)) break;
        let rx = num(n.attrs.rx, NaN), ry = num(n.attrs.ry, NaN);
        if (!Number.isFinite(rx)) rx = Number.isFinite(ry) ? ry : 0; if (!Number.isFinite(ry)) ry = rx;
        rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
        const d = rx > 0 ? `M${x + rx},${y}H${x + w - rx}A${rx},${ry} 0 0 1 ${x + w},${y + ry}V${y + h - ry}A${rx},${ry} 0 0 1 ${x + w - rx},${y + h}H${x + rx}A${rx},${ry} 0 0 1 ${x},${y + h - ry}V${y + ry}A${rx},${ry} 0 0 1 ${x + rx},${y}Z` : `M${x},${y}H${x + w}V${y + h}H${x}Z`;
        segs.push(...parsePath(d));
        break;
      }
      case "circle": case "ellipse": {
        const cx = num(n.attrs.cx), cy = num(n.attrs.cy);
        const rx = n.tag === "circle" ? num(n.attrs.r) : num(n.attrs.rx), ry = n.tag === "circle" ? rx : num(n.attrs.ry);
        if (!(rx > 0 && ry > 0)) break;
        segs.push([{ k: "E", c: [cx, cy], rx, ry, phi: 0, t0: 0, dt: TAU }]);
        break;
      }
    }
    for (const run of segs) emitRun(run, t, out);
    for (const k of n.kids) walk(k, t);
  };
  walk(svg, top);
  return { prims: out, unitsKnown, unitName };
}
function findTag(n: ReturnType<typeof parseXml>, tag: string): ReturnType<typeof parseXml> | null {
  if (n.tag === tag) return n;
  for (const k of n.kids) { const r = findTag(k, tag); if (r) return r; }
  return null;
}

type Seg =
  | { k: "L"; p0: V2; p1: V2 }
  | { k: "C"; p0: V2; c1: V2; c2: V2; p1: V2 }
  | { k: "E"; c: V2; rx: number; ry: number; phi: number; t0: number; dt: number }; // elliptical arc, centre form

function parseTransform(s: string): [number, number, number, number, number, number] {
  let m: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  const mul = (n: number[]) => { m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]; };
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  let x: RegExpExecArray | null;
  while ((x = re.exec(s))) {
    const a = x[2].trim().split(/[\s,]+/).map(Number);
    switch (x[1]) {
      case "matrix": if (a.length === 6) mul(a); break;
      case "translate": mul([1, 0, 0, 1, a[0] || 0, a[1] || 0]); break;
      case "scale": mul([a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]); break;
      case "rotate": {
        const r = ((a[0] || 0) * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
        if (a.length >= 3) { mul([1, 0, 0, 1, a[1], a[2]]); mul([c, sn, -sn, c, 0, 0]); mul([1, 0, 0, 1, -a[1], -a[2]]); } else mul([c, sn, -sn, c, 0, 0]);
        break;
      }
      case "skewX": mul([1, 0, Math.tan(((a[0] || 0) * Math.PI) / 180), 1, 0, 0]); break;
      case "skewY": mul([1, Math.tan(((a[0] || 0) * Math.PI) / 180), 0, 1, 0, 0]); break;
    }
  }
  return m;
}

/** an SVG path's d into runs (subpaths) of segments */
export function parsePath(d: string): Seg[][] {
  const runs: Seg[][] = [];
  const tok = d.match(/[a-df-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:e[-+]?\d+)?/gi) ?? [];
  let i = 0, cmd = "", cur: V2 = [0, 0], start: V2 = [0, 0], lastC: V2 | null = null, lastQ: V2 | null = null;
  let run: Seg[] = [];
  const end = () => { if (run.length) runs.push(run); run = []; };
  const isCmd = (t: string) => /^[a-z]$/i.test(t);
  const n = () => +tok[i++];
  // arc flags may be packed ("a10 10 0 01 5 5"): read one 0/1 digit
  const flag = () => { const t = tok[i]; if (t == null) return NaN; if (t.length > 1 && /^[01]/.test(t)) { tok[i] = t.slice(1); return +t[0]; } i++; return +t; };
  while (i < tok.length) {
    if (isCmd(tok[i])) cmd = tok[i++];
    else if (!cmd) { i++; continue; }
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    const P = (x: number, y: number): V2 => (rel ? [cur[0] + x, cur[1] + y] : [x, y]);
    // (numbers straight after a Z don't belong to anything: skipped)
    if (C === "Z") { if (Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 1e-9) run.push({ k: "L", p0: cur, p1: start }); cur = start; end(); lastC = lastQ = null; cmd = ""; continue; }
    if (i >= tok.length || isCmd(tok[i])) continue;
    switch (C) {
      case "M": { end(); cur = start = P(n(), n()); cmd = rel ? "l" : "L"; lastC = lastQ = null; break; }
      case "L": { const p = P(n(), n()); run.push({ k: "L", p0: cur, p1: p }); cur = p; lastC = lastQ = null; break; }
      case "H": { const x = n(); const p: V2 = [rel ? cur[0] + x : x, cur[1]]; run.push({ k: "L", p0: cur, p1: p }); cur = p; lastC = lastQ = null; break; }
      case "V": { const y = n(); const p: V2 = [cur[0], rel ? cur[1] + y : y]; run.push({ k: "L", p0: cur, p1: p }); cur = p; lastC = lastQ = null; break; }
      case "C": { const c1 = P(n(), n()), c2 = P(n(), n()), p = P(n(), n()); run.push({ k: "C", p0: cur, c1, c2, p1: p }); cur = p; lastC = c2; lastQ = null; break; }
      case "S": { const c1: V2 = lastC ? [2 * cur[0] - lastC[0], 2 * cur[1] - lastC[1]] : cur; const c2 = P(n(), n()), p = P(n(), n()); run.push({ k: "C", p0: cur, c1, c2, p1: p }); cur = p; lastC = c2; lastQ = null; break; }
      case "Q": { const q = P(n(), n()), p = P(n(), n()); run.push(quad(cur, q, p)); cur = p; lastQ = q; lastC = null; break; }
      case "T": { const q: V2 = lastQ ? [2 * cur[0] - lastQ[0], 2 * cur[1] - lastQ[1]] : cur; const p = P(n(), n()); run.push(quad(cur, q, p)); cur = p; lastQ = q; lastC = null; break; }
      case "A": {
        const rx = Math.abs(n()), ry = Math.abs(n()), phi = (n() * Math.PI) / 180, fa = flag(), fs = flag(), p = P(n(), n());
        const e = arcToCenter(cur, p, rx, ry, phi, !!fa, !!fs);
        run.push(e ?? { k: "L", p0: cur, p1: p });
        cur = p; lastC = lastQ = null; break;
      }
      default: i++;
    }
    // a command cut short (the file ends mid-way): stop there, dropping the half-read piece
    if (!Number.isFinite(cur[0]) || !Number.isFinite(cur[1])) { run.pop(); break; }
  }
  end();
  return runs;
}
const quad = (p0: V2, q: V2, p1: V2): Seg => ({ k: "C", p0, c1: [p0[0] + (2 / 3) * (q[0] - p0[0]), p0[1] + (2 / 3) * (q[1] - p0[1])], c2: [p1[0] + (2 / 3) * (q[0] - p1[0]), p1[1] + (2 / 3) * (q[1] - p1[1])], p1 });
/** SVG endpoint arc → centre form (SVG spec F.6.5) */
function arcToCenter(p0: V2, p1: V2, rx: number, ry: number, phi: number, fa: boolean, fs: boolean): Seg | null {
  if (rx < 1e-12 || ry < 1e-12 || Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 1e-12) return null;
  const c = Math.cos(phi), s = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2, dy = (p0[1] - p1[1]) / 2;
  const x1 = c * dx + s * dy, y1 = -s * dx + c * dy;
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lam > 1) { const k = Math.sqrt(lam); rx *= k; ry *= k; }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1, den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let co = Math.sqrt(Math.max(0, num / den)); if (fa === fs) co = -co;
  const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx;
  const cx = c * cx1 - s * cy1 + (p0[0] + p1[0]) / 2, cy = s * cx1 + c * cy1 + (p0[1] + p1[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t0 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!fs && dt > 0) dt -= TAU; else if (fs && dt < 0) dt += TAU;
  return { k: "E", c: [cx, cy], rx, ry, phi, t0, dt };
}

/** a run of segments, transformed, into primitives: lines and circular arcs stay so; curves become Bézier runs */
function emitRun(run: Seg[], m: number[], out: VPrim[]) {
  const ap = (p: V2): V2 => [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
  const det = m[0] * m[3] - m[1] * m[2], sc = Math.sqrt(Math.abs(det));
  const similar = Math.abs(Math.hypot(m[0], m[1]) - Math.hypot(m[2], m[3])) < 1e-9 * Math.max(1, sc) && Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-9 * Math.max(1, sc * sc);
  let bez: Bez[] = [];
  const flushBez = () => {
    if (!bez.length) return;
    // smooth runs stay one curve; a sharp corner between two curves starts a new one
    let part: Bez[] = [bez[0]];
    const push = () => { const first = part[0][0], last = part[part.length - 1][3]; out.push({ k: "bez", b: part, closed: part.length > 1 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6 && smoothJoin(part[part.length - 1], part[0]) }); };
    for (let i = 1; i < bez.length; i++) { if (smoothJoin(bez[i - 1], bez[i])) part.push(bez[i]); else { push(); part = [bez[i]]; } }
    push();
    bez = [];
  };
  for (const sg of run) {
    if (sg.k === "L") { flushBez(); const a = ap(sg.p0), b = ap(sg.p1); if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) out.push({ k: "line", a, b }); continue; }
    if (sg.k === "C") { bez.push([ap(sg.p0), ap(sg.c1), ap(sg.c2), ap(sg.p1)]); continue; }
    // elliptical arc: a circle that stays a circle comes in as an arc / circle; anything else as Béziers
    if (Math.abs(sg.rx - sg.ry) < 1e-9 * Math.max(1, sg.rx) && similar) {
      flushBez();
      const c = ap(sg.c), r = sg.rx * sc;
      if (Math.abs(Math.abs(sg.dt) - TAU) < 1e-9) { out.push({ k: "circle", c, r }); continue; }
      const p0 = ap(ellPt(sg, sg.t0)), p1 = ap(ellPt(sg, sg.t0 + sg.dt)), pm = ap(ellPt(sg, sg.t0 + sg.dt / 2));
      out.push(arcThrough(c, r, p0, pm, p1));
      continue;
    }
    for (const b of ellipseBeziers(sg)) bez.push(b.map(ap) as Bez);
  }
  flushBez();
}
const ellPt = (e: Extract<Seg, { k: "E" }>, t: number): V2 => { const c = Math.cos(e.phi), s = Math.sin(e.phi), x = e.rx * Math.cos(t), y = e.ry * Math.sin(t); return [e.c[0] + c * x - s * y, e.c[1] + s * x + c * y]; };
function ellipseBeziers(e: Extract<Seg, { k: "E" }>): Bez[] {
  const n = Math.max(1, Math.ceil(Math.abs(e.dt) / (Math.PI / 2))), d = e.dt / n, k = (4 / 3) * Math.tan(d / 4);
  const c = Math.cos(e.phi), s = Math.sin(e.phi);
  const der = (t: number): V2 => { const x = -e.rx * Math.sin(t), y = e.ry * Math.cos(t); return [c * x - s * y, s * x + c * y]; };
  const out: Bez[] = [];
  for (let i = 0; i < n; i++) {
    const a = e.t0 + i * d, b = a + d, p0 = ellPt(e, a), p1 = ellPt(e, b), d0 = der(a), d1 = der(b);
    out.push([p0, [p0[0] + k * d0[0], p0[1] + k * d0[1]], [p1[0] - k * d1[0], p1[1] - k * d1[1]], p1]);
  }
  return out;
}
/** the arc through three points on a circle, anticlockwise from one end to the other (whichever way passes the middle) */
export function arcThrough(c: V2, r: number, p0: V2, pm: V2, p1: V2): VPrim {
  const a0 = norm(Math.atan2(p0[1] - c[1], p0[0] - c[0])), am = norm(Math.atan2(pm[1] - c[1], pm[0] - c[0])), a1 = norm(Math.atan2(p1[1] - c[1], p1[0] - c[0]));
  const ccw = norm(am - a0) < norm(a1 - a0);
  return ccw ? { k: "arc", c, r, a0, a1 } : { k: "arc", c, r, a0: a1, a1: a0 };
}
function smoothJoin(a: Bez, b: Bez): boolean {
  const t1: V2 = [a[3][0] - a[2][0], a[3][1] - a[2][1]], t2: V2 = [b[1][0] - b[0][0], b[1][1] - b[0][1]];
  const l1 = Math.hypot(...t1), l2 = Math.hypot(...t2);
  if (l1 < 1e-9 || l2 < 1e-9) return true;
  return (t1[0] * t2[0] + t1[1] * t2[1]) / (l1 * l2) > 0.985; // within about 10°
}

// ================================================================== out
export function primsBox(prims: VPrim[]): [V2, V2] {
  const lo: V2 = [Infinity, Infinity], hi: V2 = [-Infinity, -Infinity];
  const add = (p: V2) => { lo[0] = Math.min(lo[0], p[0]); lo[1] = Math.min(lo[1], p[1]); hi[0] = Math.max(hi[0], p[0]); hi[1] = Math.max(hi[1], p[1]); };
  for (const p of prims) {
    if (p.k === "line") { add(p.a); add(p.b); }
    else if (p.k === "circle") { add([p.c[0] - p.r, p.c[1] - p.r]); add([p.c[0] + p.r, p.c[1] + p.r]); }
    else if (p.k === "arc") { let span = norm(p.a1 - p.a0); if (span < 1e-12) span = TAU; for (let i = 0; i <= 32; i++) add(arcPt(p.c, p.r, p.a0 + (span * i) / 32)); }
    else if (p.k === "bez") for (const b of p.b) for (let i = 0; i <= 8; i++) add(bezPt(b, i / 8));
    else if (p.k === "poly") p.pts.forEach(add);
    else add(p.p);
  }
  return [lo, hi];
}
export const bezPt = (b: Bez, u: number): V2 => { const v = 1 - u; return [v * v * v * b[0][0] + 3 * v * v * u * b[1][0] + 3 * v * u * u * b[2][0] + u * u * u * b[3][0], v * v * v * b[0][1] + 3 * v * v * u * b[1][1] + 3 * v * u * u * b[2][1] + u * u * u * b[3][1]]; };

/** an ASCII DXF (R12 entities, which every laser, CNC and CAD program reads), in millimetres */
/** pieces with nothing to draw (an empty curve, a one-point polyline) */
const drawable = (prims: VPrim[]) => prims.filter((p) => (p.k !== "bez" || p.b.length > 0) && (p.k !== "poly" || p.pts.length >= 2));
export function toDXF(prims: VPrim[]): string {
  prims = drawable(prims);
  const o: string[] = [];
  const g = (c: number, v: string | number) => { o.push(String(c), typeof v === "number" ? String(+v.toFixed(6)) : v); };
  g(0, "SECTION"); g(2, "HEADER"); g(9, "$ACADVER"); g(1, "AC1009"); g(9, "$INSUNITS"); g(70, 4); g(0, "ENDSEC");
  g(0, "SECTION"); g(2, "ENTITIES");
  const poly = (pts: V2[], closed: boolean) => {
    g(0, "POLYLINE"); g(8, "0"); g(66, 1); g(70, closed ? 1 : 0); g(10, 0); g(20, 0); g(30, 0);
    for (const p of pts) { g(0, "VERTEX"); g(8, "0"); g(10, p[0]); g(20, p[1]); g(30, 0); }
    g(0, "SEQEND"); g(8, "0");
  };
  for (const p of prims) {
    if (p.k === "line") { g(0, "LINE"); g(8, "0"); g(10, p.a[0]); g(20, p.a[1]); g(30, 0); g(11, p.b[0]); g(21, p.b[1]); g(31, 0); }
    else if (p.k === "circle") { g(0, "CIRCLE"); g(8, "0"); g(10, p.c[0]); g(20, p.c[1]); g(30, 0); g(40, p.r); }
    else if (p.k === "arc") { g(0, "ARC"); g(8, "0"); g(10, p.c[0]); g(20, p.c[1]); g(30, 0); g(40, p.r); g(50, (norm(p.a0) * 180) / Math.PI); g(51, (norm(p.a1) * 180) / Math.PI); }
    else if (p.k === "bez") { const pts: V2[] = [p.b[0][0]]; for (const b of p.b) for (let i = 1; i <= 12; i++) pts.push(bezPt(b, i / 12)); if (p.closed) pts.pop(); poly(pts, !!p.closed); }
    else if (p.k === "poly") poly(p.pts, !!p.closed);
    else { g(0, "POINT"); g(8, "0"); g(10, p.p[0]); g(20, p.p[1]); g(30, 0); }
  }
  g(0, "ENDSEC"); g(0, "EOF");
  return o.join("\n") + "\n";
}

/**
 * An SVG in millimetres (width / height in mm, so Cricut, Inkscape and laser software take it at true size). Pieces
 * that meet end to end are joined into one path, so closed outlines stay closed shapes.
 */
export function toSVG(prims: VPrim[], opts: { stroke?: string; fill?: boolean } = {}): string {
  prims = drawable(prims);
  const [lo, hi] = primsBox(prims.length ? prims : [{ k: "point", p: [0, 0] }]);
  const pad = 1, w = hi[0] - lo[0] + 2 * pad, h = hi[1] - lo[1] + 2 * pad;
  const X = (x: number) => +(x - lo[0] + pad).toFixed(4), Y = (y: number) => +(hi[1] - y + pad).toFixed(4);
  const P = (p: V2) => `${X(p[0])},${Y(p[1])}`;
  // pieces as chains: each knows its two ends and how to draw itself either way round
  type Piece = { a: V2; b: V2; draw: (fwd: boolean) => string };
  const pieces: Piece[] = [], extra: string[] = [];
  for (const p of prims) {
    if (p.k === "line") pieces.push({ a: p.a, b: p.b, draw: (f) => `L${P(f ? p.b : p.a)}` });
    else if (p.k === "circle") { const r = +p.r.toFixed(4); extra.push(`M${X(p.c[0] + p.r)},${Y(p.c[1])}A${r},${r} 0 1 0 ${X(p.c[0] - p.r)},${Y(p.c[1])}A${r},${r} 0 1 0 ${X(p.c[0] + p.r)},${Y(p.c[1])}Z`); }
    else if (p.k === "arc") {
      const s = arcPt(p.c, p.r, p.a0), e = arcPt(p.c, p.r, p.a1), span = norm(p.a1 - p.a0), large = span > Math.PI ? 1 : 0, r = +p.r.toFixed(4);
      // anticlockwise with y up is anticlockwise on screen too (the picture isn't mirrored): sweep 0; backwards, 1
      pieces.push({ a: s, b: e, draw: (f) => `A${r},${r} 0 ${large} ${f ? 0 : 1} ${P(f ? e : s)}` });
    } else if (p.k === "bez") {
      const bs = p.b;
      if (p.closed) extra.push(`M${P(bs[0][0])}${bs.map((b) => `C${P(b[1])} ${P(b[2])} ${P(b[3])}`).join("")}Z`);
      else pieces.push({ a: bs[0][0], b: bs[bs.length - 1][3], draw: (f) => (f ? bs.map((b) => `C${P(b[1])} ${P(b[2])} ${P(b[3])}`) : [...bs].reverse().map((b) => `C${P(b[2])} ${P(b[1])} ${P(b[0])}`)).join("") });
    } else if (p.k === "poly") {
      const pts = p.pts;
      if (p.closed) extra.push(`M${pts.map(P).join("L")}Z`);
      else pieces.push({ a: pts[0], b: pts[pts.length - 1], draw: (f) => (f ? pts.slice(1) : [...pts].reverse().slice(1)).map((q) => `L${P(q)}`).join("") });
    } else extra.push(`M${X(p.p[0]) + 0.2},${Y(p.p[1])}A0.2,0.2 0 1 0 ${X(p.p[0]) - 0.2},${Y(p.p[1])}A0.2,0.2 0 1 0 ${X(p.p[0]) + 0.2},${Y(p.p[1])}Z`);
  }
  const tol = 1e-4 * Math.max(1, w, h);
  const same = (u: V2, v: V2) => Math.hypot(u[0] - v[0], u[1] - v[1]) < tol;
  const used = new Array(pieces.length).fill(false);
  const paths: string[] = [];
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const start = pieces[i].a; let end = pieces[i].b; let d = `M${P(start)}${pieces[i].draw(true)}`;
    for (let grew = true; grew && !same(end, start);) {
      grew = false;
      for (let j = 0; j < pieces.length; j++) {
        if (used[j]) continue;
        if (same(pieces[j].a, end)) { d += pieces[j].draw(true); end = pieces[j].b; }
        else if (same(pieces[j].b, end)) { d += pieces[j].draw(false); end = pieces[j].a; }
        else continue;
        used[j] = true; grew = true; break;
      }
    }
    paths.push(`${d}${same(end, start) ? "Z" : ""}`);
  }
  // one path, so outlines and the holes in them stay together (a cutting machine fills it with holes cut out)
  const style = opts.fill ? `fill="#000" fill-rule="evenodd" stroke="none"` : `fill="none" stroke="${opts.stroke ?? "#000"}" stroke-width="0.1"`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${+w.toFixed(3)}mm" height="${+h.toFixed(3)}mm" viewBox="0 0 ${+w.toFixed(3)} ${+h.toFixed(3)}">
<path ${style} d="${[...paths, ...extra].join("\n")}"/>
</svg>
`;
}

/** a sketch's drawn geometry (not its construction lines) as primitives, in the sketch's own coordinates (mm) */
export function sketchToPrims(sk: SketchFeature): VPrim[] {
  const P = new Map(sk.points.map((p) => [p.id, [p.x, p.y] as V2]));
  const out: VPrim[] = [];
  for (const e of sk.entities) {
    if (e.construction) continue;
    if (e.kind === "line") { const a = P.get(e.p1), b = P.get(e.p2); if (a && b) out.push({ k: "line", a, b }); }
    else if (e.kind === "circle") { const c = P.get(e.c); if (c) out.push({ k: "circle", c, r: e.r }); }
    else if (e.kind === "arc") {
      const c = P.get(e.c), s = P.get(e.s), en = P.get(e.e); if (!c || !s || !en) continue;
      out.push({ k: "arc", c, r: Math.hypot(s[0] - c[0], s[1] - c[1]), a0: norm(Math.atan2(s[1] - c[1], s[0] - c[0])), a1: norm(Math.atan2(en[1] - c[1], en[0] - c[0])) });
    } else if (e.kind === "spline") {
      const pts = e.pts.map((id) => P.get(id)).filter(Boolean) as V2[]; if (pts.length < 2) continue;
      const bs = entityBeziers(pts, !!e.closed, e.range) as Bez[];
      if (bs.length) out.push({ k: "bez", b: bs, closed: !!e.closed && !e.range });
    } else if (e.kind === "point") { const p = P.get(e.p); if (p) out.push({ k: "point", p }); }
  }
  return out;
}
