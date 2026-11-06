// Every tool icon, as the inside of a 24 × 24 svg: the solids of icons3d.ts, with the flat sketch / constraint
// drawings (icons-flat.ts) and the app / timeline / view ones (icons-app.ts) drawn over them by name.
import { ICONS3D as SOLIDS } from "./icons3d";
import { I as FLAT } from "./icons-flat";
import { I as APP } from "./icons-app";
import { I as MECH } from "./icons-mech";

const draw = (set: Record<string, () => { svg(): string }>) => Object.fromEntries(Object.entries(set).map(([k, f]) => [k, f().svg()]));
export const ICONS3D: Record<string, string> = { ...SOLIDS, ...draw(FLAT), ...draw(APP), ...draw(MECH) };

// The shading: one shared sheet of gradients, put in the page once (see ensureIconDefs in dom.ts). Each icon only
// refers to them by class (icons3d.css: fill: url(#dc-…)), so copies of an icon — and hidden ones — never clash over
// ids. Each gradient spans the face it fills; its colours are CSS variables, so the themes recolour every icon.
const lin = (id: string, x2: number, y2: number, stops: [number, string][]) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${stops.map(([o, v]) => `<stop offset="${o}" style="stop-color:var(${v})"/>`).join("")}</linearGradient>`;
const rad = (id: string, stops: [number, string][]) =>
  `<radialGradient id="${id}" cx=".38" cy=".34" r=".72" fx=".34" fy=".3">${stops.map(([o, v]) => `<stop offset="${o}" style="stop-color:var(${v})"/>`).join("")}</radialGradient>`;
export const ICON_DEFS =
  lin("dc-t", 1, 1, [[0, "--g-t0"], [1, "--g-t1"]]) +
  lin("dc-l", 0, 1, [[0, "--g-l0"], [1, "--g-l1"]]) +
  lin("dc-m", 0, 1, [[0, "--g-m0"], [1, "--g-m1"]]) +
  lin("dc-r", 0, 1, [[0, "--g-r0"], [1, "--g-r1"]]) +
  lin("dc-c", 0, 1, [[0, "--g-c0"], [1, "--g-c1"]]) +
  lin("dc-cv", 1, 0, [[0, "--g-v0"], [0.3, "--g-v1"], [0.68, "--g-v2"], [1, "--g-v3"]]) +
  lin("dc-cd", 1, 0, [[0, "--g-d0"], [0.3, "--g-d1"], [0.68, "--g-d2"], [1, "--g-d3"]]) +
  rad("dc-bl", [[0, "--g-b0"], [0.55, "--g-b1"], [1, "--g-b2"]]) +
  rad("dc-bd", [[0, "--g-d1"], [0.55, "--g-d2"], [1, "--g-d3"]]);
