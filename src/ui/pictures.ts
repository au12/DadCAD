// Pictures in Parameters: a tool's sizes drawn on a little drawing of what they change — a hole in section, a
// knurled knob, a gear's teeth, a hinge's knuckle, a snap hook — each size a dimension line with its value beside it
// (tap the value or the line to type it). One look for every tool: the part in grey, sizes in blue, the one being
// typed in marigold, the values in a column down the right, a thumb's height apart.
import type { App } from "../app";
import { evaluate, trimNum, type Units } from "../core/expr";
import { gearOutline } from "../kernel/generators";
import { THREADS } from "../core/threads";
import type { ThreadSpec } from "../core/types";
import { h } from "./dom";

/** a size shown in a picture: which field, and which line in the picture is its (`diagram`) */
export interface PicField {
  key: string; label: string; unit?: "len" | "angle" | "count"; diagram: string;
  /** shown after the caption when it isn't a length or an angle ("mm" for a module) */
  hint?: string;
  /** a value that can't be changed here (a standard thread's pitch): shown, not typed */
  ro?: string;
}
/** a dimension in a picture: its lines, what you tap, where its leader leaves it and how high its value wants to be */
export interface Dim { role: string; svg: string; hit: string; anchor: [number, number]; want: number; side?: "left" | "right" }
/** a drawing: the part (under the sizes), the sizes, and how far it reaches up and down */
export interface Drawn { body: string; dims: Dim[]; top: number; bottom: number; defs?: string }

export const W = 320;     // the picture's width (it scales to the panel)
export const BOX_X = 196; // where the values start
export const ROW = 58;    // one value's height, with its caption
let ids = 0;

const f1 = (v: number) => (Math.abs(v) < 1e-9 ? "0" : v.toFixed(1));
export const clamp = (lo: number, hi: number, v: number) => Math.min(hi, Math.max(lo, v));
export const pts = (ps: [number, number][]) => ps.map((p) => `${f1(p[0])},${f1(p[1])}`).join(" ");
export const pathOf = (ps: [number, number][], close = false) => ps.map((p, i) => `${i ? "L" : "M"}${f1(p[0])},${f1(p[1])}`).join("") + (close ? "Z" : "");

/** an arrowhead with its tip at (x, y), pointing along angle `a` */
function head(x: number, y: number, a: number) {
  const s = 6, w = 3.2, bx = x - Math.cos(a) * s, by = y - Math.sin(a) * s;
  return `M${f1(x)},${f1(y)}L${f1(bx - Math.sin(a) * w)},${f1(by + Math.cos(a) * w)}L${f1(bx + Math.sin(a) * w)},${f1(by - Math.cos(a) * w)}Z`;
}
/**
 * A dimension line from (x1, y1) to (x2, y2) with a head at each end. Too short for heads inside it (a gap, a thin
 * wall) — or asked — the heads go outside, pointing in, as a drawing shows a small size.
 */
export function dimLine(x1: number, y1: number, x2: number, y2: number, outside?: boolean) {
  const a = Math.atan2(y2 - y1, x2 - x1), len = Math.hypot(x2 - x1, y2 - y1);
  const out = outside ?? len < 22;
  if (!out) return `<path class="hd-line" d="M${f1(x1)},${f1(y1)}L${f1(x2)},${f1(y2)}"/><path class="hd-head" d="${head(x2, y2, a)}${head(x1, y1, a + Math.PI)}"/>`;
  const e = 15, ux = Math.cos(a), uy = Math.sin(a);
  return `<path class="hd-line" d="M${f1(x1 - ux * e)},${f1(y1 - uy * e)}L${f1(x2 + ux * e)},${f1(y2 + uy * e)}"/><path class="hd-head" d="${head(x1, y1, a)}${head(x2, y2, a + Math.PI)}"/>`;
}
/** where an outside dimension's line ends, past (x2, y2) */
export function dimEnd(x1: number, y1: number, x2: number, y2: number, outside?: boolean): [number, number] {
  const a = Math.atan2(y2 - y1, x2 - x1), len = Math.hypot(x2 - x1, y2 - y1);
  const e = (outside ?? len < 22) ? 15 : 0;
  return [x2 + Math.cos(a) * e, y2 + Math.sin(a) * e];
}
/** a thin extension line (from the part to a dimension line) */
export const ext = (x1: number, y1: number, x2: number, y2: number, dashed = false) => `<path class="hd-ext${dashed ? " dashed" : ""}" d="M${f1(x1)},${f1(y1)}L${f1(x2)},${f1(y2)}"/>`;
/** what you tap to type a size: a finger-wide band along its line */
export const hitLine = (x1: number, y1: number, x2: number, y2: number) => `M${f1(x1)},${f1(y1)}L${f1(x2)},${f1(y2)}`;
/** an arc round (cx, cy) from angle a0 to a1 (radians, screen angles: y down), the short way */
export function arc(cx: number, cy: number, r: number, a0: number, a1: number) {
  const p0 = [cx + r * Math.cos(a0), cy + r * Math.sin(a0)], p1 = [cx + r * Math.cos(a1), cy + r * Math.sin(a1)];
  let d = a1 - a0; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
  return `M${f1(p0[0])},${f1(p0[1])}A${f1(r)},${f1(r)} 0 0 ${d > 0 ? 1 : 0} ${f1(p1[0])},${f1(p1[1])}`;
}
/** an angle: an arc between two directions, with a dot at each end (as a drawing marks an angle) */
export function angleDim(cx: number, cy: number, r: number, a0: number, a1: number) {
  const P = (a: number): [number, number] => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const p0 = P(a0), p1 = P(a1), d = arc(cx, cy, r, a0, a1);
  return {
    svg: `<path class="hd-line halo" d="${d}"/><path class="hd-line" d="${d}"/><circle class="hd-head" cx="${f1(p0[0])}" cy="${f1(p0[1])}" r="2.6"/><circle class="hd-head" cx="${f1(p1[0])}" cy="${f1(p1[1])}" r="2.6"/>`,
    hit: d, p0, p1,
  };
}

/** a field's label without its explanation in brackets ("Module (tooth size)" → "Module") */
export const shortLabel = (s: string) => s.replace(/\s*\(.*\)\s*$/, "");
/** what a size is called beside its value: short enough for the column in a desktop's narrower panel (the keypad
 * still shows the full name) — the picture already says what it's the thickness or the clearance of */
const CAPS: Record<string, string> = { "Print clearance": "Clearance", "Beam thickness": "Thickness", "Hook overhang": "Overhang" };
const capOf = (label: string) => { const s = shortLabel(label); return CAPS[s] ?? s; };

/**
 * A picture with its values: `draw` makes the drawing (again whenever a value changes — typed, dragged on the model,
 * or stepped), and the values sit down the right, each near its line, a thumb's height apart, in the panel's own
 * number boxes. Tapping a line types its value; the line lights up while it's typed.
 */
export function picture(app: App, o: {
  cls: string; label: string; fields: PicField[];
  draw: (has: (role: string) => PicField | undefined, id: string) => Drawn;
  box: (fld: PicField) => HTMLElement;
  caption?: (fld: PicField) => string;
  units?: Units;
}): HTMLElement {
  const wrap = h("div", { class: "hd-pic " + o.cls });
  const id = `hd${++ids}`;
  const rows = new Map<string, HTMLElement>();
  let svgHost: HTMLElement | null = null;
  const has = (r: string) => o.fields.find((x) => x.diagram === r);
  const unitOf = (fld: PicField) => (fld.unit === "angle" ? "°" : fld.unit === "count" || !fld.unit ? fld.hint ?? "" : o.units ?? app.doc.units);
  const light = () => {
    for (const [role, row] of rows) {
      const on = !!row.querySelector(".editing");
      wrap.querySelectorAll(`[data-role="${role}"]`).forEach((e) => { if (e !== row) e.classList.toggle("lit", on); });
    }
  };
  const build = () => {
    const d0 = o.draw(has, id);
    const d = { ...d0, body: d0.body.replace(/@@ID@@/g, id), defs: d0.defs?.replace(/@@ID@@/g, id) };
    const dims = d.dims.filter((x) => has(x.role));
    // the values down the right, each near its line, a thumb's height apart
    const order = [...dims].sort((a, b) => a.want - b.want);
    const rowY = new Map<string, number>();
    let at = -Infinity;
    for (const r of order) { const yy = Math.max(r.want, at === -Infinity ? ROW / 2 - 6 : at + ROW); rowY.set(r.role, yy); at = yy; }
    const Hh = Math.max(d.bottom, (order.length ? at : 0) + ROW / 2 + 4);
    // (no empty band over the drawing: it starts at its first value or its own top)
    const Y0 = Math.round(Math.max(0, Math.min(d.top, ...order.map((r) => rowY.get(r.role)! - ROW / 2 - 2)))), VH = Math.round(Hh - Y0);
    const leaders = dims.map((dm) => {
      const ry = rowY.get(dm.role)!, [ax, ay] = dm.anchor;
      const path = dm.side === "left" ? `M${f1(ax)},${f1(ay)}V${f1(ry)}H${BOX_X - 4}` : `M${f1(ax)},${f1(ay)}H${f1(Math.max(ax + 6, BOX_X - 22))}L${BOX_X - 10},${f1(ry)}H${BOX_X - 4}`;
      return `<path class="hd-leader" data-role="${dm.role}" d="${path}"/>`;
    }).join("");
    const svg = `<svg class="hd-svg" viewBox="0 ${Y0} ${W} ${VH}" role="img" aria-label="${o.label}">
      <defs>
        <pattern id="${id}-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" class="hd-hatch"/></pattern>
        <pattern id="${id}-hatch2" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><line x1="0" y1="0" x2="0" y2="7" class="hd-hatch"/></pattern>
        ${d.defs ?? ""}
      </defs>
      ${d.body}
      ${leaders}
      ${dims.map((dm) => `<g class="hd-dim${has(dm.role)?.ro != null ? " ro" : ""}" data-role="${dm.role}">${dm.svg}<path class="hd-hit" d="${dm.hit}"/></g>`).join("")}
    </svg>`;
    if (!svgHost) { svgHost = h("div", { class: "hd-art" }); wrap.prepend(svgHost); }
    svgHost.innerHTML = svg;
    for (const r of rows.values()) r.style.display = "none";
    for (const dm of dims) {
      const fld = has(dm.role)!;
      let row = rows.get(dm.role);
      if (!row) {
        const b = fld.ro != null ? h("div", { class: "hd-box hd-ro", "aria-label": fld.label }, fld.ro) : o.box(fld);
        b.classList.add("hd-box");
        row = h("div", { class: "hd-row", "data-role": dm.role },
          h("div", { class: "hd-cap", title: fld.label }, o.caption?.(fld) ?? capOf(fld.label), unitOf(fld) ? h("span", { class: "unit" }, unitOf(fld)) : null), b);
        rows.set(dm.role, row);
        wrap.append(row);
      }
      row.style.display = "";
      Object.assign(row.style, { left: `${(BOX_X / W) * 100}%`, top: `${((rowY.get(dm.role)! - Y0) / VH) * 100}%`, width: `${((W - BOX_X - 4) / W) * 100}%` });
    }
    // tap a line in the picture: type its value
    svgHost.querySelectorAll<SVGGElement>(".hd-dim").forEach((g) => g.addEventListener("click", () => {
      rows.get(g.dataset.role!)?.querySelector<HTMLElement>(".numbox")?.click();
    }));
    light();
  };
  build();
  // drawn again as the values change (typed, dragged on the model, stepped) — the next frame, once
  let queued = false;
  const again = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; if (wrap.isConnected) build(); }); };
  // (the drawing's own redraw is a change inside it too: that one doesn't count)
  new MutationObserver((ms) => {
    const mine = (n: Node) => !!svgHost && svgHost.contains(n);
    if (ms.some((m) => m.type !== "attributes" && !mine(m.target))) again();
    else if (ms.some((m) => m.type === "attributes" && !mine(m.target))) light();
  }).observe(wrap, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class"] });
  return wrap;
}

/** a feature's value, worked out (NaN when it can't be) */
export function numOf(app: App, o: any, units?: Units) {
  const ctx = { ...app.evalCtx(), units: units ?? app.doc.units };
  return (k: string, angle = false) => { try { return evaluate(String(o?.[k] ?? "0"), { ...ctx, angle }); } catch { return NaN; } };
}
const ok = (v: number, d: number) => (isFinite(v) ? v : d);

// ================================================================== knurl
/**
 * A knurled knob side-on: its grooves wrapping round it (crossing for a diamond knurl, straight ribs otherwise), the
 * spacing between grooves (pitch) at the top, the grooves' angle to the shaft's axis, and a close-up of the teeth for
 * their depth.
 */
export function knurlPicture(app: App, f: any, fields: PicField[], box: (fld: PicField) => HTMLElement): HTMLElement {
  return picture(app, {
    cls: "pic-knurl", label: "The knurl's pattern and sizes", fields, box,
    draw: (has, id) => {
      const num = numOf(app, f);
      const pitch = ok(num("pitch"), 1.6), depth = ok(num("depth"), 0.5), diamond = f.pattern !== "straight";
      const alpha = (clamp(10, 60, ok(num("angle", true), 30)) * Math.PI) / 180; // (as the knurl is built)
      // the knob: x0..x1 across, top..bot up the page, its axis down the middle
      const x0 = 16, x1 = 150, cx = (x0 + x1) / 2, Rr = (x1 - x0) / 2, top = 40, bot = 124, zMid = (top + bot) / 2;
      const pp = clamp(18, 40, 12 + pitch * 12); // distance round the knob between grooves (px)
      const grooves: string[] = [];
      const kMax = Math.ceil((Math.PI * Rr + (bot - top) * Math.tan(alpha)) / pp) + 2;
      for (const hand of diamond ? [1, -1] : [0]) for (let k = -kMax; k <= kMax; k++) {
        let seg: [number, number][] = [];
        const flush = () => { if (seg.length > 1) grooves.push(pathOf(seg)); seg = []; };
        for (let i = 0; i <= 36; i++) {
          const y = top + ((bot - top) * i) / 36;
          const th = (k * pp + hand * (zMid - y) * Math.tan(alpha)) / Rr;
          if (Math.abs(th) < Math.PI / 2 - 0.02) seg.push([cx + Rr * Math.sin(th), y]); else flush();
        }
        flush();
      }
      const shade = (p: number) => `style="stop-color: color-mix(in srgb, var(--fg) ${p}%, var(--surface))"`;
      const defs = `<linearGradient id="${id}-cyl" x1="0" x2="1" y1="0" y2="0"><stop offset="0" ${shade(20)}/><stop offset="0.3" ${shade(8)}/><stop offset="0.55" ${shade(4)}/><stop offset="1" ${shade(22)}/></linearGradient>
        <clipPath id="${id}-knob"><rect x="${x0}" y="${top}" width="${x1 - x0}" height="${bot - top}"/></clipPath>
        <clipPath id="${id}-zoom"><circle cx="122" cy="170" r="32"/></clipPath>`;
      // the close-up (a magnifier under the knob's rim): the teeth round the knob, enlarged, with the material under them
      const zc: [number, number] = [122, 170], zr = 32, P2 = 26, dd = clamp(5, 20, (depth / Math.max(0.1, pitch)) * P2), cy0 = zc[1] - dd / 2 - 4;
      const teeth: [number, number][] = [];
      for (let x = zc[0] - zr - P2, i = 0; x <= zc[0] + zr + P2; x += P2 / 2, i++) teeth.push([x, i % 2 ? cy0 + dd : cy0]);
      const tooth = [...teeth, [zc[0] + zr + P2, zc[1] + zr + 6], [zc[0] - zr - P2, zc[1] + zr + 6]] as [number, number][];
      const body = `
        <rect x="${x0}" y="${top}" width="${x1 - x0}" height="${bot - top}" fill="url(#${id}-cyl)"/>
        <g clip-path="url(#${id}-knob)"><path class="hd-groove" d="${grooves.join("")}"/></g>
        <rect class="hd-outline" x="${x0}" y="${top}" width="${x1 - x0}" height="${bot - top}" rx="2"/>
        <path class="hd-axis" d="M${f1(cx)},${top - 8}V${bot + 8}"/>
        <circle class="hd-ext dashed" cx="${zc[0]}" cy="${bot}" r="7" fill="none"/>
        <path class="hd-ext" d="M${zc[0]},${bot + 7}V${zc[1] - zr}"/>
        <circle class="hd-zoom-bg" cx="${zc[0]}" cy="${zc[1]}" r="${zr}"/>
        <g clip-path="url(#${id}-zoom)">
          <polygon class="hd-part" points="${pts(tooth)}"/><polygon points="${pts(tooth)}" fill="url(#${id}-hatch)"/>
          <polyline class="hd-outline" points="${pts(teeth)}"/>
        </g>
        <circle class="hd-zoom" cx="${zc[0]}" cy="${zc[1]}" r="${zr}"/>`;
      const dims: Dim[] = [];
      if (has("pitch")) {
        // two neighbouring grooves where they meet the top, either side of the middle
        const off = diamond ? (zMid - top) * Math.tan(alpha) : 0;
        const sa = (((off % pp) + pp) % pp) - pp + (diamond ? 0 : pp / 2), sb = sa + pp;
        const xa = cx + Rr * Math.sin(sa / Rr), xb = cx + Rr * Math.sin(sb / Rr), yy = top - 16;
        dims.push({ role: "pitch", want: yy, anchor: [xb, yy],
          svg: ext(xa, top - 3, xa, yy - 7) + ext(xb, top - 3, xb, yy - 7) + dimLine(xa, yy, xb, yy), hit: hitLine(xa, yy, xb, yy) });
      }
      if (diamond && has("angle")) {
        // where a groove crosses the axis: the angle between them
        const P: [number, number] = [cx, zMid], a0 = Math.PI / 2, a1 = Math.PI / 2 + alpha, L = 44;
        const A = angleDim(P[0], P[1], 30, a0, a1);
        dims.push({ role: "angle", want: A.p0[1], anchor: A.p0,
          svg: `<path class="hd-ext strong" d="M${f1(P[0])},${f1(P[1])}L${f1(P[0] + Math.cos(a1) * L)},${f1(P[1] + Math.sin(a1) * L)}"/>` + A.svg, hit: A.hit });
      }
      if (has("depth")) {
        // across one tooth in the close-up: crest to the bottom of the groove beside it
        // (a crest sits every P2 from the first one at zc − zr − P2: the one just left of the middle)
        const first = zc[0] - zr - P2;
        const kc = Math.floor((zc[0] + 8 - first) / P2), xCrest = first + kc * P2, xVal = xCrest + P2 / 2;
        // (just outside the magnifier, on the right)
        const xd = zc[0] + zr + 12;
        dims.push({ role: "depth", want: cy0 + dd / 2, anchor: [xd, cy0 + dd / 2],
          svg: ext(xCrest + 2, cy0, xd + 6, cy0) + ext(xVal + 2, cy0 + dd, xd + 6, cy0 + dd) + dimLine(xd, cy0, xd, cy0 + dd) + `<path class="hd-line" d="M${f1(xd)},${f1(cy0 + dd / 2)}H${f1(xd + 4)}"/>`, hit: hitLine(xd, cy0 - 14, xd, cy0 + dd + 14) });
      }
      return { body, dims, defs, top: top - 26, bottom: zc[1] + zr + 4 };
    },
  });
}

// ================================================================== gear
/**
 * A few of the gear's teeth, true to its module, tooth count and pressure angle, with a tooth of the gear it meshes
 * with (dashed) in the gap: the tooth spacing (module), the flank's angle to the radius (pressure angle) and the gap
 * left between meshing teeth (print clearance).
 */
export function gearPicture(app: App, f: any, fields: PicField[], box: (fld: PicField) => HTMLElement): HTMLElement {
  return picture(app, {
    cls: "pic-gear", label: "The gear's teeth and sizes", fields, box,
    draw: (has, id) => {
      const num = numOf(app, f);
      const M = ok(num("module", true), 1.5) > 0 ? ok(num("module", true), 1.5) : 1.5;
      const Z = clamp(6, 400, Math.round(ok(num("teeth", true), 20)));
      const PA = clamp(10, 35, ok(num("pressure", true), 20));
      const b = Math.max(0, ok(num("backlash", true), 0.1));
      const rp = (M * Z) / 2, ra = rp + M, rf = rp - 1.25 * M;
      const s = 62 / (Math.PI * M); // px per mm: one tooth to the next ≈ 62 px
      const tipY = 50, cx = 86, cy = tipY + ra * s;
      const step = (2 * Math.PI) / Z;
      // screen point of polar (r, θ) with θ measured from straight up, positive to the left (counter-clockwise)
      const S = (r: number, th: number): [number, number] => [cx - r * s * Math.sin(th), cy - r * s * Math.cos(th)];
      const out = gearOutline({ module: M, teeth: Z, pressure: PA, thickness: 1, bore: 0, backlash: 0, helix: 0, herringbone: false });
      const win = Math.min(Math.PI * 0.94, 2.6 * step);
      const polar = out.map(([x, y]) => { let th = Math.atan2(y, x); if (th > Math.PI) th -= 2 * Math.PI; return { r: Math.hypot(x, y), th }; })
        .filter((p) => Math.abs(p.th) <= win).sort((a, b2) => a.th - b2.th);
      const rIn = Math.max(0, rf - 2.5 * M);
      const ring: [number, number][] = polar.map((p) => S(p.r, p.th));
      if (rIn > 0) for (let i = 0; i <= 24; i++) ring.push(S(rIn, win - (2 * win * i) / 24)); else ring.push([cx, cy]);
      // the meshing tooth (a rack's: straight flanks at the pressure angle, as gears are cut), in the space between this
      // tooth and the next one to the right — against that tooth's flank, the clearance left on this one's (exaggerated
      // so it shows)
      const gv = b > 0 ? clamp(3.5, 10, b * s * 3) : 0, gapA = gv / (s * rp), gmm = gv / s;
      const sp = S(rp, -step / 2), ur: [number, number] = [(sp[0] - cx) / (rp * s), (sp[1] - cy) / (rp * s)], ut: [number, number] = [ur[1], -ur[0]];
      // (ut: along the pitch line towards this tooth — to the left on screen)
      const tanA = Math.tan((PA * Math.PI) / 180);
      const R = (t: number, hh: number): [number, number] => [sp[0] + (ut[0] * t + ur[0] * hh) * s, sp[1] + (ut[1] * t + ur[1] * hh) * s];
      const half = (hh: number) => (Math.PI * M) / 4 + hh * tanA;
      const hR = 1.25 * M, hT = -M, sh = 0.5 * M;
      const mate: [number, number][] = [R(-half(hR) - sh, hR), R(-half(hR), hR), R(-half(hT), hT), R(half(hT) - gmm, hT), R(half(hR) - gmm, hR), R(half(hR) - gmm + sh, hR)];
      const pitchArc: [number, number][] = []; for (let i = 0; i <= 40; i++) pitchArc.push(S(rp, win - (2 * win * i) / 40));
      const bottom = Math.min(tipY + (ra - rIn) * s, tipY + 118);
      const defs = `<linearGradient id="${id}-fade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="${f1(clamp(0.3, 0.95, ((ra - rf + 0.6 * M) * s) / (bottom - tipY + 6)))}" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
        <mask id="${id}-mask" maskUnits="userSpaceOnUse" x="0" y="${tipY - 30}" width="${BOX_X - 6}" height="${f1(bottom - tipY + 36)}"><rect x="0" y="${tipY - 30}" width="${BOX_X - 6}" height="${f1(bottom - tipY + 36)}" fill="url(#${id}-fade)"/></mask>
        <clipPath id="${id}-clip"><rect x="6" y="${tipY - 30}" width="${BOX_X - 14}" height="${f1(bottom - tipY + 36)}"/></clipPath>`;
      const body = `<g clip-path="url(#${id}-clip)"><g mask="url(#${id}-mask)">
          <polygon class="hd-part" points="${pts(ring)}"/>
          <path class="hd-outline" d="${pathOf(polar.map((p) => S(p.r, p.th)))}"/>
          <path class="hd-axis" d="${pathOf(pitchArc)}"/>
        </g>
        <polygon class="hd-mate fill" points="${pts(mate)}"/></g>`;
      const dims: Dim[] = [];
      if (has("module")) {
        // this tooth to the next (to the left), tip to tip
        const A = S(ra, 0), B = S(ra, step), yy = tipY - 16;
        dims.push({ role: "module", want: yy, anchor: [A[0], yy],
          svg: ext(B[0], B[1] - 3, B[0], yy - 7) + ext(A[0], A[1] - 3, A[0], yy - 7) + dimLine(B[0], yy, A[0], yy), hit: hitLine(B[0], yy, A[0], yy) });
      }
      if (has("pressure")) {
        // on the meshing (rack) tooth, whose flank leans from the radius by exactly the pressure angle: at the foot of
        // its far flank, the radius there and the flank
        const P = R(-half(hT), hT);
        const up = Math.atan2(ur[1], ur[0]);       // straight out along the radius (screen angle)
        const fl = up + (PA * Math.PI) / 180;      // the flank, leaning out away from the tooth's middle
        const L = 2.25 * M * s + 6, A = angleDim(P[0], P[1], Math.min(30, 2.25 * M * s - 6), up, fl);
        dims.push({ role: "pressure", want: A.p0[1], anchor: A.p0,
          svg: `<path class="hd-ext dashed" d="M${f1(P[0] - Math.cos(up) * 10)},${f1(P[1] - Math.sin(up) * 10)}L${f1(P[0] + Math.cos(up) * L)},${f1(P[1] + Math.sin(up) * L)}"/>`
            + `<path class="hd-ext strong" d="M${f1(P[0])},${f1(P[1])}L${f1(P[0] + Math.cos(fl) * L)},${f1(P[1] + Math.sin(fl) * L)}"/>` + A.svg, hit: A.hit });
      }
      if (has("backlash")) {
        // the gap between this tooth's right flank and the meshing tooth, on the pitch circle
        const Q0 = S(rp, -step / 4), Q1 = S(rp, -step / 4 - gapA);
        const e = dimEnd(Q0[0], Q0[1], Q1[0], Q1[1], true);
        dims.push({ role: "backlash", want: Q1[1], anchor: e,
          svg: dimLine(Q0[0], Q0[1], Q1[0], Q1[1], true), hit: hitLine(Q0[0] - 10, Q0[1], e[0], e[1]) });
      }
      return { body, dims, defs, top: tipY - 26, bottom: bottom + 4 };
    },
  });
}

// ================================================================== hinge
/**
 * A cut across the hinge through one of its knuckles: the two leaves lying flat, the knuckle round the pin with the
 * printing gap all round it — the knuckle's Ø, that gap, and the leaves' thickness.
 */
export function hingePicture(app: App, f: any, fields: PicField[], box: (fld: PicField) => HTMLElement): HTMLElement {
  return picture(app, {
    cls: "pic-hinge", label: "A cut through the hinge's knuckle", fields, box,
    draw: (has) => {
      const num = numOf(app, f);
      const D = Math.max(0.1, ok(num("diameter"), 8)), t = clamp(0.05 * D, 0.92 * D, ok(num("thickness"), 3));
      const c = Math.max(0, ok(num("clearance", true), 0.35));
      const s = 76 / D, R = D / 2 * s, rPin = Math.max(0.8, D * 0.27) * s;
      const cv = c > 0 ? clamp(3, 9, c * s * 2) : 0;           // the gap, exaggerated so it shows
      const cx = 92, ybed = 150, cyk = ybed - R, ytop = ybed - t * s;
      const xL = 14, xR = 172;
      // leaf B (right) and its knuckle round the pin, bored for the pin with the gap
      const dB = Math.sqrt(Math.max(0, R * R - (ytop - cyk) ** 2));
      const B = `M${f1(cx + dB)},${f1(ytop)}L${xR},${f1(ytop)}L${xR},${ybed}L${f1(cx)},${ybed}A${f1(R)},${f1(R)} 0 1 1 ${f1(cx + dB)},${f1(ytop)}Z`
        + `M${f1(cx + rPin + cv)},${f1(cyk)}A${f1(rPin + cv)},${f1(rPin + cv)} 0 1 0 ${f1(cx - rPin - cv)},${f1(cyk)}A${f1(rPin + cv)},${f1(rPin + cv)} 0 1 0 ${f1(cx + rPin + cv)},${f1(cyk)}Z`;
      // leaf A (left), cut back clear of B's knuckle by the gap
      const RA = R + cv, eT = Math.sqrt(Math.max(0, RA * RA - (ytop - cyk) ** 2)), eB = Math.sqrt(Math.max(0, RA * RA - (ybed - cyk) ** 2));
      const A = `M${xL},${f1(ytop)}L${f1(cx - eT)},${f1(ytop)}A${f1(RA)},${f1(RA)} 0 0 0 ${f1(cx - eB)},${ybed}L${xL},${ybed}Z`;
      const brk = (x: number) => `M${x},${f1(ytop - 4)}c4,${f1((ybed - ytop) * 0.3)} -4,${f1((ybed - ytop) * 0.6)} 0,${f1(ybed - ytop + 8)}`;
      const body = `
        <path class="hd-bed" d="M8,${ybed + 0.5}H${BOX_X - 8}"/>
        <path class="hd-part" d="${A}"/><path d="${A}" fill="url(#hdX-hatch)"/>
        <path class="hd-part" d="${B}" fill-rule="evenodd"/><path d="${B}" fill="url(#hdX-hatch2)" fill-rule="evenodd"/>
        <circle class="hd-part" cx="${f1(cx)}" cy="${f1(cyk)}" r="${f1(rPin)}"/><circle cx="${f1(cx)}" cy="${f1(cyk)}" r="${f1(rPin)}" fill="url(#hdX-hatch)"/>
        <path class="hd-outline" d="${A}"/><path class="hd-outline" d="${B}"/>
        <circle class="hd-outline" cx="${f1(cx)}" cy="${f1(cyk)}" r="${f1(rPin)}"/>
        <path class="hd-break" d="${brk(xL)}${brk(xR)}"/>
        <path class="hd-axis" d="M${f1(cx - R - 8)},${f1(cyk)}H${f1(cx + R + 8)}M${f1(cx)},${f1(cyk - R - 8)}V${f1(cyk + R + 6)}"/>`;
      const dims: Dim[] = [];
      if (has("diameter")) {
        const yy = cyk - R - 16;
        dims.push({ role: "diameter", want: yy, anchor: [cx + R, yy],
          svg: ext(cx - R, cyk - 2, cx - R, yy - 7) + ext(cx + R, cyk - 2, cx + R, yy - 7) + dimLine(cx - R, yy, cx + R, yy), hit: hitLine(cx - R, yy, cx + R, yy) });
      }
      if (has("clearance")) {
        // the gap round the pin, at the top of it
        // (what you tap stops short of the knuckle Ø's line above it)
        const y1 = cyk - rPin, y0 = cyk - rPin - cv, xx = cx;
        dims.push({ role: "clearance", want: y0 + cv / 2, anchor: [xx + 4, f1n(y0 + cv / 2)],
          svg: dimLine(xx, y1, xx, y0, true) + `<path class="hd-line" d="M${f1(xx)},${f1(y0 + cv / 2)}H${f1(xx + 4)}"/>`, hit: hitLine(xx, y0 - 2, xx, y1 + 14) });
      }
      if (has("thickness")) {
        const xx = xR + 12;
        dims.push({ role: "thickness", want: (ytop + ybed) / 2, anchor: [xx, (ytop + ybed) / 2],
          svg: ext(xR + 3, ytop, xx + 6, ytop) + ext(xR + 3, ybed, xx + 6, ybed) + dimLine(xx, ytop, xx, ybed), hit: hitLine(xx, ytop, xx, ybed) });
      }
      return { body: body.replace(/hdX/g, "@@ID@@"), dims, top: cyk - R - 42, bottom: ybed + 8 };
    },
  });
}
const f1n = (v: number) => +v.toFixed(1);

// ================================================================== snap-fit
/**
 * The hook from the side: the beam standing up from the part (shortened with a break when it's long), the hook's
 * lead-in ramp and its catch (square for permanent, sloped for removable), the rounded root — with the lead-in's
 * angle to the beam, how far the hook sticks out, the beam's thickness and the root's radius.
 */
export function snapPicture(app: App, f: any, fields: PicField[], box: (fld: PicField) => HTMLElement): HTMLElement {
  return picture(app, {
    cls: "pic-snap", label: "The snap hook from the side", fields, box,
    draw: (has) => {
      const num = numOf(app, f);
      const T = ok(num("thickness"), 2) > 0 ? ok(num("thickness"), 2) : 2;
      const Y = clamp(0.25 * T, 1.5 * T, ok(num("overhang"), 1) > 0 ? ok(num("overhang"), 1) : 1);
      const L = Math.max(T, ok(num("length"), 15));
      const ins = (clamp(15, 75, ok(num("insertion", true), 30)) * Math.PI) / 180;
      const ret = (clamp(30, 90, ok(num("retention", true), 90)) * Math.PI) / 180;
      // (a long beam is drawn shortened, with a break across it: the hook is what there is to see)
      const Lv = Math.max(Math.min(L, 2.4 * (T + Y)), 0.6 * T), broken = L > Lv + 1e-6;
      const dRet = ret >= Math.PI / 2 - 1e-6 ? 0 : Y / Math.tan(ret), land = Math.max(0.3, Y * 0.25);
      const zr = Lv, zTop = zr + dRet + land + Y / Math.tan(ins);
      const s = Math.min(92 / (T + Y), 150 / zTop);
      const bx = 62, top = 44, baseY = top + zTop * s;
      const X = (x: number) => bx + x * s, Zs = (z: number) => baseY - z * s;
      const rr0 = Math.max(0, ok(num("rootR"), 0.8));
      const rr = rr0 > 0 ? clamp(3.5 / s, Lv / 3, rr0) : 0;
      const P: [number, number][] = [];
      const arcPts = (ccx: number, ccz: number, r: number, a0: number, a1: number) => { for (let i = 0; i <= 8; i++) { const a = a0 + ((a1 - a0) * i) / 8; P.push([X(ccx + r * Math.cos(a)), Zs(ccz + r * Math.sin(a))]); } };
      if (rr > 0) arcPts(-rr, rr, rr, -Math.PI / 2, 0); else P.push([X(0), Zs(0)]);
      P.push([X(0), Zs(zTop)], [X(T), Zs(zTop)], [X(T + Y), Zs(zr + dRet + land)], [X(T + Y), Zs(zr + dRet)], [X(T), Zs(zr)]);
      if (rr > 0) arcPts(T + rr, rr, rr, Math.PI, (3 * Math.PI) / 2); else P.push([X(T), Zs(0)]);
      const baseL = Math.max(10, X(-rr) - 34), baseR = Math.min(BOX_X - 12, X(T + Y) + 30);
      const zb = Lv * 0.5, gap = 7;
      const brk = broken ? `<path class="hd-gap" d="M${f1(X(0) - 6)},${f1(Zs(zb) - gap / 2)}l${f1((T * s + 12) / 3)},-3l${f1((T * s + 12) / 3)},6l${f1((T * s + 12) / 3)},-3v${gap}l${f1(-(T * s + 12) / 3)},3l${f1(-(T * s + 12) / 3)},-6l${f1(-(T * s + 12) / 3)},3Z"/>`
        + `<path class="hd-break" d="M${f1(X(0) - 6)},${f1(Zs(zb) - gap / 2)}l${f1((T * s + 12) / 3)},-3l${f1((T * s + 12) / 3)},6l${f1((T * s + 12) / 3)},-3M${f1(X(0) - 6)},${f1(Zs(zb) + gap / 2)}l${f1((T * s + 12) / 3)},-3l${f1((T * s + 12) / 3)},6l${f1((T * s + 12) / 3)},-3"/>` : "";
      const body = `
        <rect class="hd-part" x="${f1(baseL)}" y="${f1(baseY)}" width="${f1(baseR - baseL)}" height="16"/><rect x="${f1(baseL)}" y="${f1(baseY)}" width="${f1(baseR - baseL)}" height="16" fill="url(#@@ID@@-hatch)"/>
        <polygon class="hd-part" points="${pts(P)}"/>
        <path class="hd-outline" d="${pathOf(P)}"/>
        <path class="hd-face" d="M${f1(baseL)},${f1(baseY)}H${f1(P[0][0])}M${f1(P[P.length - 1][0])},${f1(baseY)}H${f1(baseR)}"/>
        ${brk}`;
      const dims: Dim[] = [];
      // the widths over the top, clear of everything: the beam's thickness, and above-right of it how far the hook
      // sticks out past the beam (its line carried up from the hook's tip, which is also where the lead-in is measured from)
      const yT = Zs(zTop) - 30, yO = Zs(zTop) - 13, foot: [number, number] = [X(T + Y), Zs(zr + dRet + land)];
      if (has("thickness")) {
        const xa = X(0), xb = X(T), e = dimEnd(xa, yT, xb, yT);
        dims.push({ role: "thickness", want: yT, anchor: e,
          svg: ext(xa, Zs(zTop) - 3, xa, yT - 7) + ext(xb, Zs(zTop) - 3, xb, yT - 7) + dimLine(xa, yT, xb, yT), hit: hitLine(xa - 8, yT, e[0], yT) });
      }
      if (has("overhang")) {
        const xa = X(T), xb = X(T + Y), e = dimEnd(xa, yO, xb, yO);
        dims.push({ role: "overhang", want: yO, anchor: e,
          svg: (has("thickness") ? "" : ext(xa, Zs(zTop) - 3, xa, yO - 7)) + ext(xb, foot[1] - 3, xb, yO - 7) + dimLine(xa, yO, xb, yO), hit: hitLine(xa + 4, yO, e[0], yO) });
      }
      if (has("insertion")) {
        // the lead-in: its angle to the beam (that upright line), at the foot of the ramp
        const up = -Math.PI / 2, ramp = Math.atan2(Zs(zTop) - foot[1], X(T) - foot[0]);
        const A = angleDim(foot[0], foot[1], clamp(14, 26, foot[1] - Zs(zTop) + 6), up, ramp);
        dims.push({ role: "insertion", want: A.p0[1], anchor: A.p0,
          svg: (has("overhang") ? "" : ext(foot[0], foot[1] - 3, foot[0], foot[1] - 30, true)) + A.svg, hit: A.hit });
      }
      if (has("rootR")) {
        // the front root's radius: from its centre to the curve, carried on out for its value
        const C: [number, number] = [X(T + rr), Zs(rr)], a = Math.PI / 4; // (centre to the curve: down and to the left)
        const M: [number, number] = [C[0] - rr * s * Math.cos(a), C[1] + rr * s * Math.sin(a)];
        const O: [number, number] = [C[0] + 16 * Math.cos(a), C[1] - 16 * Math.sin(a)];
        const ang = Math.atan2(M[1] - O[1], M[0] - O[0]);
        dims.push({ role: "rootR", want: O[1], anchor: O,
          svg: `<path class="hd-line" d="M${f1(O[0])},${f1(O[1])}L${f1(M[0])},${f1(M[1])}"/><path class="hd-head" d="${head(M[0], M[1], ang)}"/>`, hit: hitLine(O[0], O[1], M[0], M[1]) });
      }
      return { body, dims, top: top - 40, bottom: baseY + 20 };
    },
  });
}

// ================================================================== thread
/**
 * A few turns of the thread side-on — a shaft (external) or a hole cut through the part (internal) — with what it
 * screws into drawn beside it, the printing gap between the two: the major Ø, the pitch, and that gap.
 */
export function threadPicture(app: App, spec: ThreadSpec, internal: boolean, box: (fld: PicField) => HTMLElement): HTMLElement {
  const std = spec.standard !== "custom" ? THREADS[spec.standard]?.find((t) => t.label === spec.label) : undefined;
  const fields: PicField[] = [
    { key: "major", label: "Major Ø", unit: "len", diagram: "major", ...(std ? { ro: trimNum(std.major, 3) } : {}) },
    { key: "pitch", label: "Pitch", unit: "len", diagram: "pitch", ...(std ? { ro: trimNum(std.pitch, 3) } : {}) },
    { key: "clearance", label: "Print clearance", unit: "len", diagram: "clearance" },
  ];
  return picture(app, {
    cls: "pic-thread", label: internal ? "The threaded hole and its sizes" : "The thread and its sizes", fields, box, units: "mm",
    draw: (has) => {
      const num = numOf(app, spec, "mm");
      const major = Math.max(0.5, std ? std.major : ok(num("major"), 6)), pitch = Math.max(0.1, std ? std.pitch : ok(num("pitch"), 1));
      const c = Math.max(0, ok(num("clearance"), 0.15));
      const cx = 86, Rp = 50, P = clamp(14, 30, (pitch / major) * 2 * Rp), hd = clamp(6, 15, ((0.6134 * pitch) / major) * 2 * Rp);
      const gv = c > 0 ? clamp(3, 8, c * ((2 * Rp) / major) * 3) : 0;
      const top = 46, bot = 168, y0 = top + hd + 2;
      const hand = spec.leftHand ? -1 : 1;
      /** a zigzag down one side at x = xc (crests) / xr (roots), starting with a crest at y = ys */
      const zig = (xc: number, xr: number, ys: number, yEnd: number): [number, number][] => {
        const out: [number, number][] = [];
        let y = ys; while (y - P / 2 > y0 - P) y -= P;
        for (let i = 0; y <= yEnd + P; i++, y += P / 2) out.push([i % 2 ? xr : xc, y]);
        return out.map(([x, yy]) => [x, clamp(y0 - 0.01, yEnd, yy)] as [number, number]).filter((p, i, a) => i === 0 || p[1] !== a[i - 1][1] || p[0] !== a[i - 1][0]);
      };
      const ysL = y0 + P / 2, ysR = ysL - (hand * P) / 2;
      const dims: Dim[] = [];
      let body = "";
      if (!internal) {
        // the shaft: crests at ±Rp, roots hd in; its end chamfered; the nut's wall beside its right side
        const L = zig(cx - Rp, cx - Rp + hd, ysL, bot), Rt = zig(cx + Rp, cx + Rp - hd, ysR, bot);
        const shaft: [number, number][] = [[cx - Rp + hd, top], [cx + Rp - hd, top], [cx + Rp - hd * 0.3, y0 - 0.5], ...Rt, [cx + Rp - hd, bot + 30], [cx - Rp + hd, bot + 30], ...[...L].reverse(), [cx - Rp + hd * 0.3, y0 - 0.5]];
        const lines: string[] = [];
        for (let y = ysL - 3 * P; y < bot + P; y += P) {
          const a: [number, number] = [cx - Rp + 1, y], b: [number, number] = [cx + Rp - 1, y - (hand * P) / 2];
          if (Math.min(a[1], b[1]) > y0 + 1 && Math.max(a[1], b[1]) < bot) lines.push(pathOf([a, b]));
        }
        const nutL = Rt.map(([x, y]) => [x + gv, y] as [number, number]).filter((p) => p[1] > top + 12);
        const nut: [number, number][] = [...nutL, [BOX_X - 14, nutL[nutL.length - 1][1]], [BOX_X - 14, nutL[0][1]]];
        body = `<g mask="url(#@@ID@@-fadem)">
            <polygon class="hd-part" points="${pts(shaft)}"/>
            <path class="hd-thread-line" d="${lines.join("")}"/>
            <path class="hd-outline" d="${pathOf([...[...L].reverse(), [cx - Rp + hd * 0.3, y0 - 0.5], [cx - Rp + hd, top], [cx + Rp - hd, top], [cx + Rp - hd * 0.3, y0 - 0.5], ...Rt])}"/>
            <polygon class="hd-part" points="${pts(nut)}"/><polygon points="${pts(nut)}" fill="url(#@@ID@@-hatch)"/>
            <path class="hd-outline" d="${pathOf(nutL)}"/>
          </g>
          <path class="hd-axis" d="M${cx},${top - 8}V${bot + 6}"/>`;
        if (has("major")) {
          const yy = top - 16, xa = cx - Rp, xb = cx + Rp, yc = Math.min(L.find((p) => p[0] === xa)?.[1] ?? y0 + 4, Rt.find((p) => p[0] === xb)?.[1] ?? y0 + 4);
          dims.push({ role: "major", want: yy, anchor: [xb, yy],
            svg: ext(xa, yc - 2, xa, yy - 7) + ext(xb, yc - 2, xb, yy - 7) + dimLine(xa, yy, xb, yy), hit: hitLine(xa, yy, xb, yy) });
        }
        if (has("pitch")) {
          const cr = L.filter((p) => p[0] === cx - Rp && p[1] > y0 + 2 && p[1] < bot - P);
          const ya = cr[1]?.[1] ?? y0 + P, yb = ya + P, xx = 16;
          dims.push({ role: "pitch", side: "left", want: bot + 26, anchor: [xx, yb + (yb - ya < 22 ? 15 : 0)],
            svg: ext(cx - Rp - 3, ya, xx - 6, ya) + ext(cx - Rp - 3, yb, xx - 6, yb) + dimLine(xx, ya, xx, yb), hit: hitLine(xx, ya - 12, xx, yb + 12) });
        }
        if (has("clearance")) {
          const cr = Rt.filter((p) => p[0] === cx + Rp && p[1] > y0 + P && p[1] < bot - P);
          const yy = cr[0]?.[1] ?? (top + bot) / 2, xa = cx + Rp, xb = cx + Rp + gv;
          const e = dimEnd(xa, yy, xb, yy, true);
          dims.push({ role: "clearance", want: yy, anchor: e, svg: dimLine(xa, yy, xb, yy, true), hit: hitLine(xa - 14, yy, e[0], yy) });
        }
      } else {
        // the part, cut through the hole: teeth pointing in (crests at ±(Rp − hd), roots at ±Rp), the screw in it dashed
        const L = zig(cx - Rp + hd, cx - Rp, ysL, bot), Rt = zig(cx + Rp - hd, cx + Rp, ysR, bot);
        const mouth = (sgn: number): [number, number][] => [[cx + sgn * (Rp + 3), top], [cx + sgn * (Rp - hd * 0.6), y0 - 0.5]];
        const left: [number, number][] = [[10, top], ...mouth(-1), ...L, [10, bot + 30]];
        const right: [number, number][] = [[BOX_X - 14, top], ...mouth(1), ...Rt, [BOX_X - 14, bot + 30]];
        const sL = L.map(([x, y]) => [x + gv, y] as [number, number]).filter((p) => p[1] > y0 + 6), sR = Rt.map(([x, y]) => [x - gv, y] as [number, number]).filter((p) => p[1] > y0 + 6);
        const screw: [number, number][] = [...sL, ...[...sR].reverse()];
        body = `<g mask="url(#@@ID@@-fadem)">
            <polygon class="hd-part" points="${pts(left)}"/><polygon points="${pts(left)}" fill="url(#@@ID@@-hatch)"/>
            <polygon class="hd-part" points="${pts(right)}"/><polygon points="${pts(right)}" fill="url(#@@ID@@-hatch)"/>
            <path class="hd-outline" d="${pathOf([...mouth(-1).reverse(), ...L].slice(0))}"/><path class="hd-outline" d="${pathOf([...mouth(1), ...Rt])}"/>
            <path class="hd-face" d="M10,${top}H${f1(cx - Rp - 3)}M${f1(cx + Rp + 3)},${top}H${BOX_X - 14}"/>
            <polygon class="hd-mate fill" points="${pts(screw)}"/>
          </g>
          <path class="hd-axis" d="M${cx},${top - 8}V${bot + 6}"/>`;
        if (has("major")) {
          const yy = top - 16, xa = cx - Rp, xb = cx + Rp, yr = L.find((p) => p[0] === xa)?.[1] ?? y0 + 6;
          dims.push({ role: "major", want: yy, anchor: [xb, yy],
            svg: ext(xa, yr, xa, yy - 7, true) + ext(xb, yr, xb, yy - 7, true) + dimLine(xa, yy, xb, yy), hit: hitLine(xa, yy, xb, yy) });
        }
        if (has("pitch")) {
          const cr = L.filter((p) => p[0] === cx - Rp && p[1] > y0 + 2 && p[1] < bot - P);
          const ya = cr[1]?.[1] ?? y0 + P, yb = ya + P, xx = 18;
          dims.push({ role: "pitch", side: "left", want: bot + 26, anchor: [xx, yb + (yb - ya < 22 ? 15 : 0)],
            svg: ext(cx - Rp - 2, ya, xx - 6, ya) + ext(cx - Rp - 2, yb, xx - 6, yb) + dimLine(xx, ya, xx, yb), hit: hitLine(xx, ya - 12, xx, yb + 12) });
        }
        if (has("clearance")) {
          const cr = Rt.filter((p) => p[0] === cx + Rp && p[1] > y0 + P && p[1] < bot - P);
          const yy = cr[0]?.[1] ?? (top + bot) / 2, xa = cx + Rp - gv, xb = cx + Rp;
          const e = dimEnd(xa, yy, xb, yy, true);
          dims.push({ role: "clearance", want: yy, anchor: e, svg: dimLine(xa, yy, xb, yy, true), hit: hitLine(xa - 14, yy, e[0], yy) });
        }
      }
      const defs = `<linearGradient id="@@ID@@-fade" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="0.8" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
        <mask id="@@ID@@-fadem" maskUnits="userSpaceOnUse" x="0" y="${top - 30}" width="${W}" height="${bot - top + 40}"><rect x="0" y="${top - 30}" width="${W}" height="${bot - top + 40}" fill="url(#@@ID@@-fade)"/></mask>`;
      return { body, dims, defs, top: top - 26, bottom: bot + 10 };
    },
  });
}
