import { check, near } from "./lib";
import { parseDXF, parseSVG, toDXF, toSVG, primsBox, type VPrim } from "../src/io/vector";

const dxf = (rows: (string | number)[]) => rows.map(String).join("\n");
// a 40 × 20 rounded slot as an LWPOLYLINE with bulges, a circle, and a line — in inches
{
  const d = parseDXF(dxf([0, "SECTION", 2, "HEADER", 9, "$INSUNITS", 70, 1, 0, "ENDSEC", 0, "SECTION", 2, "ENTITIES",
    0, "LWPOLYLINE", 8, "0", 90, 4, 70, 1, 10, 0, 20, 0, 42, 0, 10, 1, 20, 0, 42, 1, 10, 1, 20, 1, 42, 0, 10, 0, 20, 1, 42, 1,
    0, "CIRCLE", 8, "0", 10, 0.5, 20, 0.5, 40, 0.25,
    0, "ARC", 8, "0", 10, 3, 20, 0, 40, 1, 50, 0, 51, 90,
    0, "ENDSEC", 0, "EOF"]));
  const arcs = d.prims.filter((p) => p.k === "arc") as Extract<VPrim, { k: "arc" }>[];
  const circle = d.prims.find((p) => p.k === "circle") as Extract<VPrim, { k: "circle" }>;
  check("DXF: units from $INSUNITS (inches)", d.unitsKnown && d.unitName === "inches" && near(circle.r, 6.35));
  check("DXF: bulges become arcs", arcs.length === 3 && arcs.slice(0, 2).every((a) => near(a.r, 12.7)), JSON.stringify(arcs.map((a) => a.r)));
  const b = primsBox(d.prims.slice(0, 4));
  check("DXF: true size, bulges bowing the right way", near(b[1][0], 38.1) && near(b[0][0], -12.7) && near(b[1][1], 25.4), JSON.stringify(b));
}
// SVG: mm document, a path with lines, a cubic and an arc, under a transform; a rect; a circle
{
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100">
    <g transform="translate(10,10)"><path d="M0 0 h40 a10 10 0 0 1 10 10 v20 c0 10 -20 10 -30 0 z"/></g>
    <rect x="100" y="10" width="40" height="20" rx="5"/><circle cx="170" cy="70" r="10"/>
    <defs><path d="M0 0 L999 999"/></defs></svg>`;
  const d = parseSVG(svg);
  check("SVG: units from width in mm", d.unitsKnown && d.unitName === "millimetres");
  const circle = d.prims.find((p) => p.k === "circle") as Extract<VPrim, { k: "circle" }>;
  check("SVG: circle at true size, y turned up", !!circle && near(circle.r, 5) && near(circle.c[0], 85) && near(circle.c[1], -35), JSON.stringify(circle));
  check("SVG: path arcs and rounded rect corners as arcs", d.prims.filter((p) => p.k === "arc").length === 5);
  check("SVG: cubic comes in as a curve", d.prims.some((p) => p.k === "bez"));
  check("SVG: defs skipped", primsBox(d.prims)[1][0] < 100);
}
// px document without real units
{
  const d = parseSVG(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><line x1="0" y1="0" x2="96" y2="0"/></svg>`);
  const l = d.prims[0] as Extract<VPrim, { k: "line" }>;
  check("SVG: pixels at 96 to the inch", !d.unitsKnown && near(Math.abs(l.b[0] - l.a[0]), 25.4));
}
// round trips
{
  const prims: VPrim[] = [{ k: "line", a: [0, 0], b: [30, 0] }, { k: "arc", c: [30, 10], r: 10, a0: -Math.PI / 2, a1: Math.PI / 2 }, { k: "line", a: [30, 20], b: [0, 20] }, { k: "line", a: [0, 20], b: [0, 0] }, { k: "circle", c: [15, 10], r: 4 }];
  const back = parseDXF(toDXF(prims));
  check("DXF out → in keeps the shapes", back.prims.length === 5 && back.unitsKnown && near(primsBox(back.prims)[1][0], 40));
  const svg = toSVG(prims);
  const sb = parseSVG(svg);
  const bb = primsBox(sb.prims);
  check("SVG out → in keeps size", sb.unitsKnown && near(bb[1][0] - bb[0][0], 40) && near(bb[1][1] - bb[0][1], 20), JSON.stringify(bb));
  check("SVG out joins the outline into one closed subpath", (svg.match(/Z/g) ?? []).length === 2);
}
// a flat face's outline, from the engine
{
  const { build, box, cylinder } = await import("./lib");
  const t = await build([box("b", 40, 20, 10), cylinder("c", 6, 30, { op: "cut", targets: ["b"], at: [5, 0, -5] })]);
  const s = t.shape("b")!;
  const top = s.faces.findIndex((f: any) => f.geomType === "PLANE" && Math.abs(f.center[2] - 10) < 1e-6);
  const o = t.eng.faceOutline("b", top)!;
  const lines = o.filter((p) => p.k === "line").length, circ = o.filter((p) => p.k === "circle" || p.k === "arc");
  const bb = primsBox(o);
  check("face outline: 4 sides and the hole", lines === 4 && circ.length >= 1 && near(bb[1][0] - bb[0][0], 40) && near(bb[1][1] - bb[0][1], 20), JSON.stringify({ lines, circ: circ.length, bb }));
}
