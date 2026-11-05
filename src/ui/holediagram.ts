// The Hole tool's sizes as a picture: the hole cut through the part, drawn for the kind it is (plain, counterbore,
// countersink, nut trap, bearing seat, threaded…, through or blind, flat-bottomed or drilled), with a dimension
// line for each size and, beside it, its value to tap and type — so a hole's half-dozen sizes are clear at a glance
// and easy to reach with a thumb, instead of a crowd of arrows on a small hole on the model. (The picture's frame —
// the value column, leaders, tap-to-type, redrawing as values change — is shared: pictures.ts.)
import type { App } from "../app";
import { dimLine, ext, hitLine, numOf, picture, shortLabel, type Dim, type PicField } from "./pictures";

/** which size of the hole a field is, in the picture */
export type DiagramRole = "bore" | "depth" | "headD" | "headDepth" | "headAngle";
export interface DiagramField { key: string; label: string; unit?: "len" | "angle" | "count"; diagram: string }

const CX = 96; // the hole's axis

/** a hole kind's head: a counterbore-like pocket, a cone, a hex pocket — or none */
function headOf(kind: string): "pocket" | "cone" | "hex" | null {
  return kind === "counterbore" || kind === "bearing" ? "pocket" : kind === "countersink" ? "cone" : kind === "nutTrap" ? "hex" : null;
}

export function holeDiagram(app: App, f: any, dims: DiagramField[], box: (fld: DiagramField) => HTMLElement): HTMLElement {
  return picture(app, {
    cls: "hole-diagram", label: "The hole's shape and sizes", fields: dims as PicField[], box,
    caption: (fld) => caption(fld.diagram as DiagramRole, f.kind, fld.label),
    draw: (has, id) => {
      const num = numOf(app, f);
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

      // ---- the sizes: a dimension line each, and where its value goes
      const dimsOut: Dim[] = [];
      const maxHalf = Math.max(hh, hb);
      if (head && has("headD")) {
        const yy = top - 18;
        dimsOut.push({ role: "headD", side: "right", want: yy, anchor: [CX + hh, yy],
          svg: ext(CX - hh, top - 3, CX - hh, yy - 7) + ext(CX + hh, top - 3, CX + hh, yy - 7) + dimLine(CX - hh, yy, CX + hh, yy, false), hit: hitLine(CX - hh, yy, CX + hh, yy) });
      }
      if (has("bore")) {
        if (head || through) {
          // below the hole (a head takes the top)
          const yy = matBot + 18;
          dimsOut.push({ role: "bore", side: "right", want: yy, anchor: [CX + hb, yy],
            svg: ext(CX - hb, (through ? matBot : yB) + 3, CX - hb, yy + 7) + ext(CX + hb, (through ? matBot : yB) + 3, CX + hb, yy + 7) + dimLine(CX - hb, yy, CX + hb, yy, false), hit: hitLine(CX - hb, yy, CX + hb, yy) });
        } else {
          const yy = top - 18;
          dimsOut.push({ role: "bore", side: "right", want: yy, anchor: [CX + hb, yy],
            svg: ext(CX - hb, top - 3, CX - hb, yy - 7) + ext(CX + hb, top - 3, CX + hb, yy - 7) + dimLine(CX - hb, yy, CX + hb, yy, false), hit: hitLine(CX - hb, yy, CX + hb, yy) });
        }
      }
      if (!through && has("depth")) {
        const xx = Math.max(12, CX - maxHalf - 16);
        // (its value: up from its top, across above everything — like a drawing's depth callout)
        dimsOut.push({ role: "depth", side: "left", want: 24, anchor: [xx, top],
          svg: ext(CX - maxHalf - 3, top, xx - 6, top) + ext(CX - hb - 3, yB, xx - 6, yB) + dimLine(xx, top, xx, yB, false), hit: hitLine(xx, top, xx, yB) });
      }
      if ((head === "pocket" || head === "hex") && has("headDepth")) {
        const xx = CX + hh + 14;
        dimsOut.push({ role: "headDepth", side: "right", want: top + headV / 2, anchor: [xx, top + headV / 2],
          svg: ext(CX + hh + 3, top, xx + 6, top) + ext(CX + hh + 3, top + headV, xx + 6, top + headV) + dimLine(xx, top, xx, top + headV, false), hit: hitLine(xx, top, xx, top + headV) });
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

      // ---- drawn
      const zig = (side: -1 | 1) => {
        // a threaded bore: the thread's teeth down its walls
        const pts: string[] = []; const x0 = CX + side * hb;
        for (let yy = top + headV + 4, i = 0; yy < yB - 2; yy += 4, i++) pts.push(`${(x0 + side * (i % 2 ? 5 : 0)).toFixed(1)},${yy.toFixed(1)}`);
        return pts.length > 1 ? `<polyline class="hd-thread" points="${pts.join(" ")}"/>` : "";
      };
      const ribs = f.kind === "crushRibs" ? [0.3, 0.55, 0.8].map((t) => { const yy = top + (yB - top) * t; return `<path class="hd-outline" d="M${L(hb)},${(yy - 5).toFixed(1)}A5,5 0 0 1 ${L(hb)},${(yy + 5).toFixed(1)}M${R(hb)},${(yy - 5).toFixed(1)}A5,5 0 0 0 ${R(hb)},${(yy + 5).toFixed(1)}"/>`; }).join("") : "";
      const body = `
        <rect class="hd-part" x="8" y="${top}" width="${(CX - 8) * 2}" height="${(matBot - top).toFixed(1)}"/>
        <rect x="8" y="${top}" width="${(CX - 8) * 2}" height="${(matBot - top).toFixed(1)}" fill="url(#${id}-hatch)"/>
        <polygon class="hd-void" points="${voidPts.join(" ")}"/>
        ${through ? `<polyline class="hd-outline" points="${leftSide.join(" ")}"/><polyline class="hd-outline" points="${rightSide.join(" ")}"/>` : `<polyline class="hd-outline" points="${voidPts.join(" ")}"/>`}
        <path class="hd-face" d="M8,${top}H${L(hh)}M${R(hh)},${top}H${2 * CX - 8}"/>
        ${tapped ? zig(-1) + zig(1) : ""}${ribs}
        <path class="hd-axis" d="M${CX},${top - 6}V${(through ? matBot : yB + tipH) + 8}"/>`;
      // (no empty band over the face when nothing's up there)
      const above = dimsOut.some((dm) => dm.want < top);
      return { body, dims: dimsOut, top: top - (above ? 30 : 10), bottom: matBot + (has("bore") && (head || through) ? 40 : 18) };
    },
  });
}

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
  return shortLabel(label);
}
