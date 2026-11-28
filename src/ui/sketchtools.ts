// What's in the sketch tool menus, and which shape of each family was used last. The desktop's bar shows each
// family (Line, Rectangle, Circle…) as one button showing its last-used shape, the others in a list off it; the
// phone's Draw menu shows the families, a tap starting the last-used shape and offering the others. Both read this.
import type { SketchTool } from "../sketcher/sketcher";

export interface SkTool { id: SketchTool; label: string; /** its full name, where the label is short ("3-point" → "3-point circle") */ name?: string; icon: string; key?: string; hint: string }
export interface SkFamily { id: string; label: string; icon?: string; key?: string; tools: SkTool[] }

/** Draw: the shapes, each family's variants in order (the first is the one used until another is picked) */
export const DRAW: SkFamily[] = [
  { id: "line", label: "Line", key: "L", tools: [
    { id: "line", label: "Line", icon: "line", hint: "Press where the line starts · tap where it ends · keep tapping to chain lines" },
    { id: "centerline", label: "Centerline", icon: "centerline", hint: "Tap the start · tap the end. A dashed line to mirror or revolve around" },
    { id: "lineMid", label: "Midpoint", name: "Midpoint line", icon: "lineMid", hint: "Tap the middle · tap one end. The line grows both ways" },
    { id: "lineArc", label: "Line + arc", icon: "lineArc", hint: "Draw lines as usual · press on the last point and drag away for an arc that leaves it smoothly" } ] },
  { id: "rect", label: "Rectangle", key: "R", tools: [
    { id: "rect", label: "2-corner", name: "Rectangle", icon: "rect", hint: "Press a corner · tap the opposite corner · type the size" },
    { id: "rectCenter", label: "Center", name: "Center rectangle", icon: "rectCenter", hint: "Press the middle · tap a corner. It grows evenly both ways" },
    { id: "rect3", label: "3-point", name: "3-point rectangle", icon: "rect3", hint: "Tap a corner · tap the next corner (sets the angle) · tap the depth" },
    { id: "rect3Center", label: "3-point center", name: "3-point center rectangle", icon: "rect3Center", hint: "Tap the middle · tap the middle of one side (sets the angle) · tap a corner" },
    { id: "parallelogram", label: "Parallel\u00adogram", name: "Parallelogram", icon: "parallelogram", hint: "Tap three corners. The fourth follows" } ] },
  { id: "circle", label: "Circle", key: "C", tools: [
    { id: "circle", label: "Center", name: "Circle", icon: "circle", hint: "Press the centre · tap the edge · type the diameter" },
    { id: "circle2", label: "2-point", name: "2-point circle", icon: "circle2", hint: "Tap one side · tap the opposite side" },
    { id: "circle3", label: "3-point", name: "3-point circle", icon: "circle3", hint: "Tap three points the circle passes through" },
    { id: "circleTan2", label: "2-tangent", name: "2-tangent circle", icon: "circleTan2", hint: "Tap two lines or curves · tap about where the circle goes" },
    { id: "circleTan3", label: "3-tangent", name: "3-tangent circle", icon: "circleTan3", hint: "Tap three lines or curves. The circle touches all three" } ] },
  { id: "arc", label: "Arc", key: "A", tools: [
    { id: "arc", label: "3-point", name: "3-point arc", icon: "arc3", hint: "Tap the start · tap the end · tap a point it passes through" },
    { id: "arcTangent", label: "Tangent", name: "Tangent arc", icon: "arcTangent", hint: "Tap the end of a line or arc · tap where the arc ends" },
    { id: "arcCenter", label: "Center", name: "Center arc", icon: "arcCenter", hint: "Tap the centre · tap the start (sets the radius) · go round to the end and tap" } ] },
  { id: "polygon", label: "Polygon", key: "P", tools: [
    { id: "polygon", label: "Corners on circle", name: "Polygon", icon: "polyIn", hint: "Tap the centre · tap a corner · set how many sides" },
    { id: "polyOut", label: "Flats on circle", name: "Polygon across flats", icon: "polyOut", hint: "Tap the centre · tap the middle of a side · set the sides. Sized across the flats, like a nut" },
    { id: "polyEdge", label: "Edge", name: "Polygon from a side", icon: "polyEdge", hint: "Tap both ends of one side · set how many sides" } ] },
  { id: "slot", label: "Slot", key: "O", tools: [
    { id: "slot", label: "Center to center", name: "Slot", icon: "slotC2C", hint: "Tap one end's centre · tap the other's · tap the width" },
    { id: "slotOverall", label: "Overall", name: "Slot (overall)", icon: "slotOverall", hint: "Tap one outside end · tap the other · tap the width" },
    { id: "slotCenter", label: "Center point", name: "Slot from its middle", icon: "slotCenter", hint: "Tap the middle · tap one end's centre · tap the width" },
    { id: "slotArc3", label: "3-point arc", name: "Arc slot", icon: "slotArc3", hint: "Tap the start · tap the end · tap a point on the curve · tap the width" },
    { id: "slotArcCenter", label: "Center arc", name: "Center arc slot", icon: "slotArcCenter", hint: "Tap the arc's centre · tap the start · go round and tap the end · tap the width" } ] },
  { id: "ellipse", label: "Ellipse", key: "E", tools: [
    { id: "ellipse", label: "Center", name: "Ellipse", icon: "ellipse", hint: "Tap the centre · tap the end of one axis · tap how wide the other way" },
    { id: "ellipsePart", label: "Partial", name: "Part ellipse", icon: "ellipsePart", hint: "Draw an ellipse · then tap where it starts and go round to where it ends" } ] },
  { id: "spline", label: "Spline", key: "N", tools: [
    { id: "spline", label: "Through points", name: "Spline", icon: "spline", hint: "Tap the points the curve passes through · ✓ to finish" },
    { id: "splineCP", label: "Control points", name: "Control-point spline", icon: "splineCP", hint: "Tap points that pull the curve towards them · ✓ to finish" } ] },
  { id: "point", label: "Point", tools: [{ id: "point", label: "Point", icon: "point", hint: "Tap to place a point. Handy for hole centres" }] },
];

/** Constrain: every constraint, as a tool */
export const CONSTRAIN: SkTool[] = [
  { id: "con-horizontal", label: "Horizontal", icon: "horizontal", hint: "Tap a line, or two points, to make it level" },
  { id: "con-vertical", label: "Vertical", icon: "vertical", hint: "Tap a line, or two points, to make it upright" },
  { id: "con-coincident", label: "Coincident", icon: "coincident", hint: "Tap two points to join them" },
  { id: "con-parallel", label: "Parallel", icon: "parallel", hint: "Tap two lines to make them parallel" },
  { id: "con-perpendicular", label: "Perpen­dicular", name: "Perpendicular", icon: "perpendicular", hint: "Tap two lines to set them square" },
  { id: "con-collinear", label: "Collinear", icon: "collinear", hint: "Tap two lines to put them on one straight line" },
  { id: "con-tangent", label: "Tangent", icon: "tangent", hint: "Tap a line and a curve so they meet smoothly" },
  { id: "con-equal", label: "Equal", icon: "equal", hint: "Tap two lines or circles to make them the same size" },
  { id: "con-concentric", label: "Concentric", icon: "concentric", hint: "Tap two circles or arcs to share a centre" },
  { id: "con-midpoint", label: "Midpoint", icon: "midpoint", hint: "Tap a point and a line to put the point in its middle" },
  { id: "con-symmetric", label: "Symmetric", icon: "symmetric", hint: "Tap two points, then the line they mirror across" },
  { id: "con-onEntity", label: "On curve", icon: "onEntity", hint: "Tap a point and the line or curve it should sit on" },
  { id: "con-fix", label: "Fix", icon: "fix", hint: "Tap a point or line to pin it where it is" },
];

/** Modify: every editing tool, flat */
export const MODIFY: SkTool[] = [
  { id: "trim", label: "Trim", icon: "trim", key: "T", hint: "Tap the piece of a line or curve to cut away" },
  { id: "extend", label: "Extend", icon: "extend", hint: "Tap near the end of a line to stretch it to the next thing it meets" },
  { id: "break", label: "Break", icon: "break", hint: "Tap a line or arc where it should split in two" },
  { id: "fillet", label: "Fillet", icon: "sketchFillet", key: "F", hint: "Tap a corner where two lines meet to round it off" },
  { id: "chamfer", label: "Chamfer", icon: "sketchChamfer", hint: "Tap a corner where two lines meet to cut it off at an angle" },
  { id: "offset", label: "Offset", icon: "offset", hint: "Tap a shape to copy its outline a set distance inside or outside" },
  { id: "mirror", label: "Mirror", icon: "mirror", key: "M", hint: "Tap what to mirror · then the line to mirror it across" },
  { id: "pattern", label: "Pattern", icon: "pattern", hint: "Tap what to repeat · set how many copies and how far apart" },
  { id: "project", label: "Project", icon: "project", hint: "Tap edges or faces of the model to bring their outline into the sketch" },
];

export const DIMENSION: SkTool = { id: "dimension", label: "Dimension", icon: "dimension", key: "D", hint: "Tap a line, circle or two points · tap where the size goes · key it in" };
export const PHOTO: SkTool = { id: "photo", label: "Photo", icon: "photo", hint: "Put a photo behind the sketch to trace over, and scale it to a known size" };
export const SELECT_HINT = "Tap lines, points and dimensions to select them · double-tap one to change its size · drag a point to move it";

/** the desktop bar's families of editing tools (the rest of Modify are buttons of their own) */
export const DESK_MODIFY: SkFamily[] = [
  { id: "trim", label: "Trim", tools: MODIFY.filter((t) => ["trim", "extend", "break"].includes(t.id)) },
  { id: "fillet", label: "Fillet", tools: MODIFY.filter((t) => ["fillet", "chamfer"].includes(t.id)) },
];
export const DESK_CONSTRAIN: SkFamily = { id: "constrain", label: "Constrain", icon: "cons", tools: CONSTRAIN };

const ALL: SkTool[] = [...DRAW.flatMap((f) => f.tools), ...CONSTRAIN, ...MODIFY, DIMENSION, PHOTO];
/** a tool's details, wherever it lives */
export const toolInfo = (id: string): SkTool | undefined => ALL.find((t) => t.id === id);
/** every family a tool is in (Draw's, or the desktop's Trim / Fillet / Constrain) */
const FAMILIES: SkFamily[] = [...DRAW, ...DESK_MODIFY, DESK_CONSTRAIN];
export const familyOf = (id: string): SkFamily | undefined => FAMILIES.find((f) => f.tools.some((t) => t.id === id));
/** what a tool is called on its own ("3-point circle"), and its family's name and its own within it */
export const toolName = (t: SkTool) => (t.name ?? t.label).replace(/­/g, "");

// ------------------------------------------------------------------ last used, per family (per device)
const KEY = "dadcad.sketchVariants";
let last: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {}; } catch { return {}; } })();
/** the family's last-used tool — or its first, if none has been used yet */
export function lastOf(f: SkFamily): SkTool {
  return f.tools.find((t) => t.id === last[f.id]) ?? f.tools[0];
}
/** a tool was picked: it's its family's last-used one from now on */
export function remember(id: string) {
  const f = familyOf(id); if (!f || f.tools.length < 2 || last[f.id] === id) return;
  last = { ...last, [f.id]: id };
  try { localStorage.setItem(KEY, JSON.stringify(last)); } catch { /* private window: just for this visit */ }
}
/** a family's own key (R for Rectangle…) → its last-used tool */
export function byKey(tool: SketchTool): SketchTool {
  const f = DRAW.find((x) => x.tools[0].id === tool);
  return f ? lastOf(f).id : tool;
}
