// Templates (starter parts): everyday printable things built from ordinary features, driven by named
// parameters so you pick one, change a few numbers, and the whole part follows. They're built only from
// shapes placed by expressions (no edge or face picks), so they never break when a number changes.
import type { Feature, PlaneDef, PrimitiveShape } from "../core/types";
import { STD_PLANES, uid } from "../core/types";
import { trimNum, type Units } from "../core/expr";

export interface TemplateParam { key: string; label: string; mm: number; min: number; step?: number }
export interface Template {
  id: string;
  name: string;
  blurb: string;
  icon: string;
  params: TemplateParam[];
  /** the features; `P(key)` is the parameter's name in this part, `x0` an offset (mm) to sit beside other parts */
  build: (P: (k: string) => string, x0: number) => Feature[];
}

const YZ: PlaneDef = { origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] };
const XZ: PlaneDef = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] }; // local x → X, local y → Z, up → −Y
const DOWN: PlaneDef = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, -1] }; // local x → X, local y → −Y, up → −Z
const SIDE_BACK: PlaneDef = { origin: [0, 0, 0], xDir: [0, -1, 0], normal: [0, 0, 1] }; // local x → −Y, local y → X, up → Z
const mm = (n: number) => `${trimNum(n, 3)}mm`;

/** a primitive feature; offsets / params are expressions */
function prim(name: string, shape: PrimitiveShape, params: Record<string, string>, o: { off?: [string, string, string]; plane?: PlaneDef; op?: "new" | "join" | "cut"; targets?: string[]; id?: string; rotate?: string } = {}): Feature {
  return { id: o.id ?? uid("f"), name, type: "primitive", shape, params, plane: o.plane ?? STD_PLANES.XY, offset: o.off ?? ["0", "0", "0"], rotate: o.rotate ?? "0", centered: false, op: o.op ?? "new", targets: o.targets ?? [] } as Feature;
}

export const TEMPLATES: Template[] = [
  {
    id: "lidbox", name: "Box with lid", icon: "box", blurb: "Rounded storage box and a lid that presses on",
    params: [
      { key: "w", label: "Width", mm: 80, min: 10 }, { key: "d", label: "Depth", mm: 60, min: 10 }, { key: "h", label: "Height", mm: 40, min: 5 },
      { key: "wall", label: "Wall", mm: 2, min: 0.8, step: 0.2 }, { key: "r", label: "Corner radius", mm: 6, min: 0, step: 1 }, { key: "clr", label: "Lid fit clearance", mm: 0.3, min: 0, step: 0.05 },
    ],
    build: (P, x0) => {
      const box = uid("f"), lid = uid("f");
      const X = `${mm(x0)}`, LX = `${mm(x0)} + ${P("w")} + 15mm`;
      return [
        prim("Box", "box", { width: P("w"), depth: P("d"), height: P("h"), radius: P("r") }, { id: box, off: [X, "0", "0"] }),
        prim("Hollow", "box", { width: `${P("w")} - 2*${P("wall")}`, depth: `${P("d")} - 2*${P("wall")}`, height: P("h"), radius: `max(${P("r")} - ${P("wall")}, 0)` }, { off: [X, "0", P("wall")], op: "cut", targets: [box] }),
        prim("Lid", "box", { width: P("w"), depth: P("d"), height: P("wall"), radius: P("r") }, { id: lid, off: [LX, "0", "0"] }),
        prim("Lid lip", "box", { width: `${P("w")} - 2*${P("wall")} - 2*${P("clr")}`, depth: `${P("d")} - 2*${P("wall")} - 2*${P("clr")}`, height: "6mm", radius: `max(${P("r")} - ${P("wall")} - ${P("clr")}, 0)` }, { off: [LX, "0", P("wall")], op: "join", targets: [lid] }),
        prim("Lip hollow", "box", { width: `${P("w")} - 4*${P("wall")} - 2*${P("clr")}`, depth: `${P("d")} - 4*${P("wall")} - 2*${P("clr")}`, height: "6mm", radius: `max(${P("r")} - 2*${P("wall")} - ${P("clr")}, 0)` }, { off: [LX, "0", P("wall")], op: "cut", targets: [lid] }),
      ];
    },
  },
  {
    id: "enclosure", name: "Project enclosure", icon: "component", blurb: "Electronics box with screw posts and a screw-down lid",
    params: [
      { key: "w", label: "Width", mm: 90, min: 20 }, { key: "d", label: "Depth", mm: 60, min: 20 }, { key: "h", label: "Height", mm: 35, min: 10 },
      { key: "wall", label: "Wall", mm: 2.4, min: 1, step: 0.2 }, { key: "r", label: "Corner radius", mm: 5, min: 0, step: 1 }, { key: "screw", label: "Screw size", mm: 3, min: 2, step: 0.5 },
    ],
    build: (P, x0) => {
      const box = uid("f"), post = uid("f"), lid = uid("f"), cutter = uid("f");
      const X = mm(x0), LX = `${mm(x0)} + ${P("w")} + 15mm`;
      const pd = `${P("screw")} * 2.6`;                            // post diameter
      const sx = `${P("w")} - 2*${P("wall")} - ${pd}`, sy = `${P("d")} - 2*${P("wall")} - ${pd}`; // post spacing
      const px = `${X} - (${sx})/2`, py = `-(${sy})/2`;            // first post
      return [
        prim("Box", "box", { width: P("w"), depth: P("d"), height: P("h"), radius: P("r") }, { id: box, off: [X, "0", "0"] }),
        prim("Hollow", "box", { width: `${P("w")} - 2*${P("wall")}`, depth: `${P("d")} - 2*${P("wall")}`, height: P("h"), radius: `max(${P("r")} - ${P("wall")}, 0)` }, { off: [X, "0", P("wall")], op: "cut", targets: [box] }),
        prim("Screw post", "cylinder", { diameter: pd, height: `${P("h")} - ${P("wall")}` }, { id: post, off: [px, py, P("wall")] }),
        prim("Pilot hole", "cylinder", { diameter: `${P("screw")} * 0.8`, height: P("h") }, { off: [px, py, `${P("wall")} + 2mm`], op: "cut", targets: [post] }),
        { id: uid("f"), name: "Four posts", type: "pattern", bodies: [post], kind: "linear", dir: "X", count: "2", spacing: sx, count2: "2", spacing2: sy, dir2: "Y", axis: "Z", center: ["0", "0", "0"], angle: "360", join: true } as Feature,
        { id: uid("f"), name: "Posts into box", type: "combine", target: box, tools: [post], op: "join", keepTools: false } as Feature,
        prim("Lid", "box", { width: P("w"), depth: P("d"), height: P("wall"), radius: P("r") }, { id: lid, off: [LX, "0", "0"] }),
        prim("Lid screw hole", "cylinder", { diameter: `${P("screw")} + 0.4mm`, height: `${P("wall")} + 2mm` }, { id: cutter, off: [`${LX} - (${sx})/2`, py, "-1mm"] }),
        prim("Countersink", "cone", { diameter: `${P("screw")} * 2`, top: `${P("screw")} + 0.4mm`, height: `${P("screw")} * 0.5` }, { plane: DOWN, off: [`${LX} - (${sx})/2`, `-(${py})`, `-(${P("wall")} + 0.01mm)`], op: "join", targets: [cutter] }),
        { id: uid("f"), name: "Four lid holes", type: "pattern", bodies: [cutter], kind: "linear", dir: "X", count: "2", spacing: sx, count2: "2", spacing2: sy, dir2: "Y", axis: "Z", center: ["0", "0", "0"], angle: "360", join: true } as Feature,
        { id: uid("f"), name: "Holes into lid", type: "combine", target: lid, tools: [cutter], op: "cut", keepTools: false } as Feature,
      ];
    },
  },
  {
    id: "spacer", name: "Spacer / standoff", icon: "tube", blurb: "A tube to space parts apart on a screw",
    params: [{ key: "od", label: "Outside Ø", mm: 10, min: 2 }, { key: "id", label: "Hole Ø", mm: 5.3, min: 0.5, step: 0.1 }, { key: "h", label: "Height", mm: 12, min: 1 }],
    build: (P, x0) => [prim("Spacer", "tube", { diameter: P("od"), inner: P("id"), height: P("h") }, { off: [mm(x0), "0", "0"] })],
  },
  {
    id: "bracket", name: "L-bracket", icon: "wedge", blurb: "A strong corner bracket with a screw hole in each leg",
    params: [
      { key: "w", label: "Width", mm: 25, min: 5 }, { key: "a", label: "Leg length", mm: 40, min: 10 }, { key: "t", label: "Thickness", mm: 4, min: 1, step: 0.5 },
      { key: "hole", label: "Screw hole Ø", mm: 4.5, min: 1, step: 0.5 },
    ],
    build: (P, x0) => {
      const b = uid("f"), X = mm(x0);
      return [
        // the upright stands at the back so the gusset faces you
        prim("Base leg", "box", { width: P("w"), depth: P("a"), height: P("t") }, { id: b, off: [X, `${P("a")}/2`, "0"] }),
        prim("Upright leg", "box", { width: P("w"), depth: P("t"), height: P("a") }, { off: [X, `${P("a")} - ${P("t")}/2`, "0"], op: "join", targets: [b] }),
        // a triangular web in the inside corner: tall side against the upright, sloping down onto the base
        prim("Gusset", "wedge", { width: `${P("a")} * 0.36`, depth: P("t"), height: `${P("a")} * 0.36` }, { plane: SIDE_BACK, off: [`-(${P("a")} - ${P("t")} - ${P("a")} * 0.18) - 0.01mm`, `${mm(x0)} - ${P("t")}`, `${P("t")} - 0.01mm`], op: "join", targets: [b] }),
        prim("Base hole", "cylinder", { diameter: P("hole"), height: `${P("t")} + 2mm` }, { off: [X, `(${P("a")} - ${P("t")}) * 0.38`, "-1mm"], op: "cut", targets: [b] }),
        prim("Upright hole", "cylinder", { diameter: P("hole"), height: `${P("t")} + 2mm` }, { plane: XZ, off: [X, `${P("t")} + (${P("a")} - ${P("t")}) * 0.62`, `-(${P("a")} + 1mm)`], op: "cut", targets: [b] }),
      ];
    },
  },
  {
    id: "hook", name: "Wall hook", icon: "snapfit", blurb: "Screw-on hook for coats, cables and keys",
    params: [
      { key: "w", label: "Width", mm: 18, min: 5 }, { key: "h", label: "Back height", mm: 60, min: 20 }, { key: "reach", label: "Reach", mm: 30, min: 8 },
      { key: "t", label: "Thickness", mm: 5, min: 2, step: 0.5 }, { key: "screw", label: "Screw size", mm: 4, min: 2, step: 0.5 },
    ],
    build: (P, x0) => {
      const b = uid("f"), X = mm(x0);
      const hole = (name: string, z: string): Feature[] => [
        prim(name, "cylinder", { diameter: `${P("screw")} + 0.4mm`, height: `${P("t")} + 2mm` }, { plane: XZ, off: [X, z, `-(${P("t")} + 1mm)`], op: "cut", targets: [b] }),
        // widest at the front face, narrowing into the plate
        prim(name + " countersink", "cone", { diameter: `${P("screw")} * 2`, top: `${P("screw")} + 0.4mm`, height: `${P("screw")} * 0.8` }, { plane: XZ, off: [X, z, `-(${P("t")} + 0.01mm)`], op: "cut", targets: [b] }),
      ];
      return [
        prim("Back plate", "box", { width: P("w"), depth: P("t"), height: P("h") }, { id: b, off: [X, `${P("t")}/2`, "0"] }),
        prim("Arm", "box", { width: P("w"), depth: P("reach"), height: P("t") }, { off: [X, `${P("reach")}/2`, "0"], op: "join", targets: [b] }),
        prim("Tip", "box", { width: P("w"), depth: P("t"), height: `${P("t")} + 12mm` }, { off: [X, `${P("reach")} - ${P("t")}/2`, "0"], op: "join", targets: [b] }),
        ...hole("Top screw", `${P("h")} - ${P("screw")} * 2.5`),
        ...hole("Lower screw", `${P("h")} * 0.45`),
      ];
    },
  },
  {
    id: "knob", name: "Knob", icon: "knurl", blurb: "Fluted grip knob for a D-shaft (pots, encoders, valves)",
    params: [
      { key: "d", label: "Diameter", mm: 30, min: 8 }, { key: "h", label: "Height", mm: 16, min: 4 }, { key: "shaft", label: "Shaft Ø", mm: 6, min: 1, step: 0.1 },
      { key: "flat", label: "Flat depth", mm: 1.5, min: 0, step: 0.1 },
    ],
    build: (P, x0) => {
      const k = uid("f"), c = uid("f"), X = mm(x0);
      return [
        prim("Knob", "cylinder", { diameter: P("d"), height: P("h") }, { id: k, off: [X, "0", "0"] }),
        prim("Flute", "cylinder", { diameter: `${P("d")} * 0.16`, height: `${P("h")} + 2mm` }, { id: c, off: [`${X} + ${P("d")}/2 + ${P("d")} * 0.02`, "0", "-1mm"] }),
        { id: uid("f"), name: "Flutes all round", type: "pattern", bodies: [c], kind: "circular", dir: "X", count: "12", spacing: "0", count2: "1", spacing2: "0", dir2: "none", axis: "Z", center: [X, "0", "0"], angle: "360", join: true } as Feature,
        { id: uid("f"), name: "Cut the flutes", type: "combine", target: k, tools: [c], op: "cut", keepTools: false } as Feature,
        prim("Shaft hole", "cylinder", { diameter: `${P("shaft")} + 0.2mm`, height: `${P("h")} * 0.75` }, { off: [X, "0", "-0.01mm"], op: "cut", targets: [k] }),
        prim("D flat", "box", { width: `${P("shaft")} + 0.4mm`, depth: P("flat"), height: `${P("h")} * 0.75` }, { off: [X, `(${P("shaft")} + 0.2mm)/2 - ${P("flat")}/2`, "-0.01mm"], op: "join", targets: [k] }),
      ];
    },
  },
  {
    id: "clip", name: "Cable clip", icon: "tube", blurb: "Snap a cable in, screw the clip to a wall or desk",
    params: [{ key: "cable", label: "Cable Ø", mm: 6, min: 1, step: 0.5 }, { key: "w", label: "Width", mm: 10, min: 3 }, { key: "t", label: "Wall", mm: 2, min: 0.8, step: 0.2 }, { key: "screw", label: "Screw size", mm: 3.5, min: 2, step: 0.5 }],
    build: (P, x0) => {
      const c = uid("f"), X = mm(x0);
      const od = `(${P("cable")} + 0.4mm + 2*${P("t")})`;
      return [
        prim("Clip", "tube", { diameter: od, inner: `${P("cable")} + 0.4mm`, height: P("w") }, { id: c, plane: YZ, off: ["0", `${od}/2`, `${X} - ${P("w")}/2`] }),
        prim("Base", "box", { width: P("w"), depth: `${od} + ${P("screw")} * 3.2`, height: P("t") }, { off: [X, `${P("screw")} * 1.6`, "0"], op: "join", targets: [c] }),
        prim("Opening", "box", { width: `${P("w")} + 2mm`, depth: `${P("cable")} * 0.8`, height: od }, { off: [X, "0", `${od} * 0.65`], op: "cut", targets: [c] }),
        prim("Screw hole", "cylinder", { diameter: `${P("screw")} + 0.4mm`, height: `${P("t")} + 2mm` }, { off: [X, `${od}/2 + ${P("screw")} * 1.6`, "-1mm"], op: "cut", targets: [c] }),
      ];
    },
  },
];

/** parameter names for a new instance: box_w, or box2_w if that's taken */
export function paramNames(t: Template, taken: Set<string>): (k: string) => string {
  const base = t.id === "lidbox" ? "box" : t.id === "enclosure" ? "case" : t.id;
  let pre = base;
  for (let n = 2; t.params.some((p) => taken.has(`${pre}_${p.key}`)); n++) pre = `${base}${n}`;
  return (k: string) => `${pre}_${k}`;
}
export const paramValue = (p: TemplateParam, u: Units) => (u === "in" ? trimNum(p.mm / 25.4, 3) : trimNum(p.mm, 2));
