// The Hole tool's sizes as a picture: the hole cut through the part, drawn for the kind it is (plain, counterbore,
// countersink, nut trap, bearing seat, threaded…, through or blind, flat-bottomed or drilled), with a dimension
// line for each size and, beside it, its value to tap and type — so a hole's half-dozen sizes are clear at a glance
// and easy to reach with a thumb, instead of a crowd of arrows on a small hole on the model.
import type { App } from "../app";
import { evaluate, trimNum } from "../core/expr";
import { h } from "./dom";

/** which size of the hole a field is, in the picture */
export type DiagramRole = "bore" | "depth" | "headD" | "headDepth" | "headAngle";
export interface DiagramField { key: string; label: string; unit?: "len" | "angle" | "count"; diagram: DiagramRole }

const W = 320;          // the picture's width (it scales to the panel)
const CX = 96;          // the hole's axis
const BOX_X = 196;      // where the values start
const ROW = 58;         // one value's height, with its caption
let ids = 0;

/** a hole kind's head: a counterbore-like pocket, a cone, a hex pocket — or none */
function headOf(kind: string): "pocket" | "cone" | "hex" | null {
  return kind === "counterbore" || kind === "bearing" ? "pocket" : kind === "countersink" ? "cone" : kind === "nutTrap" ? "hex" : null;
}

export function holeDiagram(app: App, f: any, dims: DiagramField[], box: (fld: DiagramField) => HTMLElement): HTMLElement {
  const ctx = { ...app.evalCtx(), units: app.doc.units };
  const num = (k: string, angle = false) => { try { return evaluate(String(f[k] ?? "0"), { ...ctx, angle }); } catch { return NaN; } };
  const has = (r: DiagramRole) => dims.find((d) => d.diagram === r);
  const head = headOf(f.kind), through = !!f.through, tapped = !!f.tapped;
  const d = num("diameter");
  const hdV = head === "cone" ? num("csDiameter") : head === "hex" ? num("nutAF") : num("cbDiameter");
  const hdep = head === "hex" ? num("nutDepth") : num("cbDepth");
  const dep = num("depth"), ang = num("csAngle", true);
  // drilled to a point (118°) unless it's through, asked for a flat bottom, or a kind that sits on a flat bottom
  const point = !through && !f.flat && !["insert", "crushRibs", "square", "blockMagnet", "hexPress", "slot"].includes(f.kind);

  // ---- the shape, schematic: in proportion where that reads well, kept clear where it wouldn't
  const top = 74;                                   // the face
  const hb = head ? 22 : 30;                        // the bore's half-width
  const ratio = d > 0 && hdV > 0 ? hdV / d : 1.8;
  const hh = head ? Math.max(hb * 1.45, Math.min(66, hb * ratio)) : hb;
  const depthV = through ? 100 : 132;               // the bore's depth (a blind hole) or the part's thickness (through)
  const headV = head === "cone"
    ? Math.max(12, Math.min(56, (hh - hb) / Math.tan(((ang > 0 ? ang : 90) / 2) * Math.PI / 180)))
    : head ? (!through && dep > 0 && hdep > 0 ? Math.max(22, Math.min(70, depthV * hdep / dep)) : 40) : 0;
  const yB = top + (through ? depthV + 18 : depthV);      // where the bore's straight sides end
  const tipH = point ? hb * 0.6 : 0;
  const matBot = through ? yB : yB + tipH + 22;
  const L = (x: number) => (CX - x).toFixed(1), R = (x: number) => (CX + x).toFixed(1);
  const y = (v: number) => v.toFixed(1);
  // the hole's outline, down the left side, across the bottom, up the right
  const leftSide: string[] = [`${L(hh)},${y(top)}`];
  if (head === "pocket" || head === "hex") leftSide.push(`${L(hh)},${y(top + headV)}`, `${L(hb)},${y(top + headV)}`);
  else if (head === "cone") leftSide.push(`${L(hb)},${y(top + headV)}`);
  leftSide.push(`${L(hb)},${y(yB)}`);
  const rightSide = leftSide.map((p) => { const [px, py] = p.split(",").map(Number); return `${(2 * CX - px).toFixed(1)},${py.toFixed(1)}`; }).reverse();
  const bottom = point ? [`${CX},${y(yB + tipH)}`] : [];
  const voidPts = [...leftSide, ...bottom, ...rightSide];
  const id = `hd${++ids}`;

  // ---- the sizes: a dimension line each, and where its value goes
  type Dim = { role: DiagramRole; svg: string; hit: string; anchor: [number, number]; want: number; side: "left" | "right" };
  const dimsOut: Dim[] = [];
  const arrow = (x1: number, y1: number, x2: number, y2: number) => {
    // a dimension line with a small head at each end
    const a = Math.atan2(y2 - y1, x2 - x1), s = 6, w = 3.2;
    const hd = (x: number, yy: number, dir: number) => {
      const bx = x - Math.cos(a) * s * dir, by = yy - Math.sin(a) * s * dir;
      return `M${x.toFixed(1)},${yy.toFixed(1)}L${(bx - Math.sin(a) * w).toFixed(1)},${(by + Math.cos(a) * w).toFixed(1)}L${(bx + Math.sin(a) * w).toFixed(1)},${(by - Math.cos(a) * w).toFixed(1)}Z`;
    };
    return `<path class="hd-line" d="M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}"/><path class="hd-head" d="${hd(x2, y2, 1)}${hd(x1, y1, -1)}"/>`;
  };
  const ext = (x1: number, y1: number, x2: number, y2: number) => `<path class="hd-ext" d="M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}"/>`;
  const hitLine = (x1: number, y1: number, x2: number, y2: number) => `M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}`;
  const maxHalf = Math.max(hh, hb);
  if (head && has("headD")) {
    const yy = top - 18;
    dimsOut.push({ role: "headD", side: "right", want: yy, anchor: [CX + hh, yy],
      svg: ext(CX - hh, top - 3, CX - hh, yy - 7) + ext(CX + hh, top - 3, CX + hh, yy - 7) + arrow(CX - hh, yy, CX + hh, yy), hit: hitLine(CX - hh, yy, CX + hh, yy) });
  }
  if (has("bore")) {
    if (head || through) {
      // below the hole (a head takes the top)
      const yy = matBot + 18;
      dimsOut.push({ role: "bore", side: "right", want: yy, anchor: [CX + hb, yy],
        svg: ext(CX - hb, (through ? matBot : yB) + 3, CX - hb, yy + 7) + ext(CX + hb, (through ? matBot : yB) + 3, CX + hb, yy + 7) + arrow(CX - hb, yy, CX + hb, yy), hit: hitLine(CX - hb, yy, CX + hb, yy) });
    } else {
      const yy = top - 18;
      dimsOut.push({ role: "bore", side: "right", want: yy, anchor: [CX + hb, yy],
        svg: ext(CX - hb, top - 3, CX - hb, yy - 7) + ext(CX + hb, top - 3, CX + hb, yy - 7) + arrow(CX - hb, yy, CX + hb, yy), hit: hitLine(CX - hb, yy, CX + hb, yy) });
    }
  }
  if (!through && has("depth")) {
    const xx = Math.max(12, CX - maxHalf - 16);
    // (its value: up from its top, across above everything — like a drawing's depth callout)
    dimsOut.push({ role: "depth", side: "left", want: 24, anchor: [xx, top],
      svg: ext(CX - maxHalf - 3, top, xx - 6, top) + ext(CX - hb - 3, yB, xx - 6, yB) + arrow(xx, top, xx, yB), hit: hitLine(xx, top, xx, yB) });
  }
  if ((head === "pocket" || head === "hex") && has("headDepth")) {
    const xx = CX + hh + 14;
    dimsOut.push({ role: "headDepth", side: "right", want: top + headV / 2, anchor: [xx, top + headV / 2],
      svg: ext(CX + hh + 3, top, xx + 6, top) + ext(CX + hh + 3, top + headV, xx + 6, top + headV) + arrow(xx, top, xx, top + headV), hit: hitLine(xx, top, xx, top + headV) });
  }
  if (head === "cone" && has("headAngle")) {
    // an arc across the cone's mouth, between its two walls
    const half = ((ang > 0 ? ang : 90) / 2) * Math.PI / 180;
    // (centred where the walls would meet, with the walls carried on there, dashed — as a drawing shows it)
    const apexY = top + hh / Math.tan(half), r = Math.max(14, (0.5 * (apexY - top)) / Math.cos(half));
    const a0 = Math.PI / 2 + half, a1 = Math.PI / 2 - half; // (screen y down: the walls run up-left and up-right from the apex)
    const P = (a: number): [number, number] => [CX + r * Math.cos(a), apexY - r * Math.sin(a)];
    const p0 = P(a0), p1 = P(a1);
    dimsOut.push({ role: "headAngle", side: "right", want: p1[1], anchor: p1,
      svg: `<path class="hd-ext dashed" d="M${L(hb)},${y(top + headV)}L${CX},${y(apexY)}L${R(hb)},${y(top + headV)}"/>`
        + `<path class="hd-line" d="M${p0[0].toFixed(1)},${p0[1].toFixed(1)}A${r.toFixed(1)},${r.toFixed(1)} 0 0 1 ${p1[0].toFixed(1)},${p1[1].toFixed(1)}"/>`
        + `<circle class="hd-head" cx="${p0[0].toFixed(1)}" cy="${p0[1].toFixed(1)}" r="2.6"/><circle class="hd-head" cx="${p1[0].toFixed(1)}" cy="${p1[1].toFixed(1)}" r="2.6"/>`,
      hit: `M${p0[0].toFixed(1)},${p0[1].toFixed(1)}A${r.toFixed(1)},${r.toFixed(1)} 0 0 1 ${p1[0].toFixed(1)},${p1[1].toFixed(1)}` });
  }
  // the values down the right, each near its line, a thumb's height apart
  const rows = [...dimsOut].sort((a, b) => a.want - b.want);
  let at = 0;
  const rowY = new Map<DiagramRole, number>();
  for (const r of rows) { const yy = Math.max(r.want, at === 0 ? ROW / 2 - 6 : at + ROW); rowY.set(r.role, yy); at = yy; }
  const Hh = Math.max(matBot + (has("bore") && (head || through) ? 40 : 18), at + ROW / 2 + 4);
  // (no empty band over the face when nothing's up there: the picture starts at its first value or the face's sizes)
  const Y0 = Math.round(Math.max(0, Math.min(top - (rows.some((r) => r.want < top) ? 30 : 10), ...rows.map((r) => rowY.get(r.role)! - ROW / 2 - 2)))), VH = Math.round(Hh - Y0);

  // ---- drawn
  const zig = (side: -1 | 1) => {
    // a threaded bore: the thread's teeth down its walls
    const pts: string[] = []; const x0 = CX + side * hb;
    for (let yy = top + headV + 4, i = 0; yy < yB - 2; yy += 4, i++) pts.push(`${(x0 + side * (i % 2 ? 5 : 0)).toFixed(1)},${yy.toFixed(1)}`);
    return pts.length > 1 ? `<polyline class="hd-thread" points="${pts.join(" ")}"/>` : "";
  };
  const ribs = f.kind === "crushRibs" ? [0.3, 0.55, 0.8].map((t) => { const yy = top + (yB - top) * t; return `<path class="hd-outline" d="M${L(hb)},${(yy - 5).toFixed(1)}A5,5 0 0 1 ${L(hb)},${(yy + 5).toFixed(1)}M${R(hb)},${(yy - 5).toFixed(1)}A5,5 0 0 0 ${R(hb)},${(yy + 5).toFixed(1)}"/>`; }).join("") : "";
  const leaders = dimsOut.map((dm) => {
    const ry = rowY.get(dm.role)!, [ax, ay] = dm.anchor;
    const path = dm.side === "left" ? `M${ax.toFixed(1)},${ay.toFixed(1)}V${ry.toFixed(1)}H${BOX_X - 4}` : `M${ax.toFixed(1)},${ay.toFixed(1)}H${Math.max(ax + 6, BOX_X - 22)}L${BOX_X - 10},${ry.toFixed(1)}H${BOX_X - 4}`;
    return `<path class="hd-leader" data-role="${dm.role}" d="${path}"/>`;
  }).join("");
  const svg = `<svg class="hd-svg" viewBox="0 ${Y0} ${W} ${VH}" role="img" aria-label="The hole's shape and sizes">
    <defs><pattern id="${id}-hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="7" class="hd-hatch"/></pattern></defs>
    <rect class="hd-part" x="8" y="${top}" width="${(CX - 8) * 2 + 0}" height="${(matBot - top).toFixed(1)}"/>
    <rect x="8" y="${top}" width="${(CX - 8) * 2}" height="${(matBot - top).toFixed(1)}" fill="url(#${id}-hatch)"/>
    <polygon class="hd-void" points="${voidPts.join(" ")}"/>
    ${through ? `<polyline class="hd-outline" points="${leftSide.join(" ")}"/><polyline class="hd-outline" points="${rightSide.join(" ")}"/>` : `<polyline class="hd-outline" points="${voidPts.join(" ")}"/>`}
    <path class="hd-face" d="M8,${top}H${L(hh)}M${R(hh)},${top}H${2 * CX - 8}"/>
    ${tapped ? zig(-1) + zig(1) : ""}${ribs}
    <path class="hd-axis" d="M${CX},${top - 6}V${(through ? matBot : yB + tipH) + 8}"/>
    ${leaders}
    ${dimsOut.map((dm) => `<g class="hd-dim" data-role="${dm.role}">${dm.svg}<path class="hd-hit" d="${dm.hit}"/></g>`).join("")}
  </svg>`;
  const wrap = h("div", { class: "hole-diagram" });
  wrap.innerHTML = svg;
  // the values: the panel's own number boxes, each where its leader ends (tap to type, as anywhere)
  for (const dm of dimsOut) {
    const fld = dims.find((x) => x.diagram === dm.role)!;
    const unit = fld.unit === "angle" ? "°" : app.doc.units;
    const b = box(fld);
    b.classList.add("hd-box");
    const row = h("div", { class: "hd-row", "data-role": dm.role, style: { left: `${(BOX_X / W) * 100}%`, top: `${((rowY.get(dm.role)! - Y0) / VH) * 100}%`, width: `${((W - BOX_X - 4) / W) * 100}%` } },
      h("div", { class: "hd-cap", title: fld.label }, caption(dm.role, f.kind, fld.label), h("span", { class: "unit" }, unit)), b);
    wrap.append(row);
  }
  // tap a line in the picture: type its value
  wrap.querySelectorAll<SVGGElement>(".hd-dim").forEach((g) => g.addEventListener("click", () => {
    wrap.querySelector<HTMLElement>(`.hd-row[data-role="${g.dataset.role}"] .numbox`)?.click();
  }));
  return wrap;
}

/** a field's label without its explanation in brackets ("Hole through Ø (clears the inner race)" → "Hole through Ø") */
function shortLabel(s: string) { return s.replace(/\s*\(.*\)\s*$/, ""); }
/** what a size is called beside its value — short enough for the column (the keypad still shows the full name) */
function caption(role: DiagramRole, kind: string, label: string): string {
  const head = kind === "bearing" ? "Seat" : kind === "nutTrap" ? "Nut" : "Head";
  switch (role) {
    case "bore": return /^Diameter$/.test(label) ? "Hole Ø" : shortLabel(label).replace(/^Hole through Ø$/, "Through Ø");
    case "depth": return "Depth";
    case "headD": return kind === "nutTrap" ? "Nut flats" : `${head} Ø`;
    case "headDepth": return kind === "nutTrap" ? "Pocket depth" : `${head} depth`;
    case "headAngle": return "Head angle";
  }
}
void trimNum;
