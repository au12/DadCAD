// What an OpenSCAD file works out to, as plain data: the CSG tree DadCAD builds solids from (kernel/scadbuild.ts).
// The interpreter (core/scad.ts) runs the file — variables, modules, functions, loops — and hands back only this.
// Everything is in millimetres (OpenSCAD has no units).
//
// Transforms are pushed down to the leaves: every 3D leaf carries the whole affine matrix that places it (`m`), and
// 2D shapes are already in their final 2D coordinates (in the plane of the extrusion that uses them).

export type V2 = [number, number];
export type V3 = [number, number, number];
/** an affine transform, row-major 3 × 4: [a11 a12 a13 tx, a21 a22 a23 ty, a31 a32 a33 tz] (x' = A·x + t) */
export type M34 = number[];

export const IDENTITY: M34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** 2D shapes, already placed (final coordinates) */
export type Csg2 =
  /** OpenSCAD's polygon(): the paths are filled even-odd (the first is usually the outline, the rest holes) */
  | { k: "poly"; paths: V2[][] }
  /** a circle (rx = ry, rot 0) or the ellipse an affine transform made of one; `rot` in degrees */
  | { k: "ellipse"; c: V2; rx: number; ry: number; rot: number }
  /**
   * offset(): grown (or shrunk, negative) by `r` with round corners, or by `delta` with sharp (or, `chamfer`, cut)
   * ones; the distance is already in final units (an offset is only allowed under a uniform scale)
   */
  | { k: "offset"; r?: number; delta?: number; chamfer?: boolean; child: Csg2 }
  /** the convex hull of its children */
  | { k: "hull"; children: Csg2[] }
  /**
   * the Minkowski sum of its children. Placement: the first child carries the whole transform, the others only its
   * linear part (no shift) — so the sum lands where OpenSCAD puts it, with the shift counted once
   */
  | { k: "minkowski"; children: Csg2[] }
  /**
   * text(): laid out by the kernel with DadCAD's font (OpenSCAD's `size`: the em is size / 0.72), then put in place by
   * `m` — the 2D affine [a, b, c, d, tx, ty] (x' = a·x + b·y + tx, y' = c·x + d·y + ty); `spacing` as OpenSCAD's
   * (1 = normal)
   */
  | { k: "text"; text: string; size: number; halign: "left" | "center" | "right"; valign: "top" | "center" | "baseline" | "bottom"; spacing: number; m: number[] }
  | { k: "union" | "difference" | "intersection"; children: Csg2[] };

/** 3D shapes; `m` places the leaf (its own frame → the world) */
export type Csg3 =
  /** from the origin to `size` (or centred on it) */
  | { k: "cube"; size: V3; center: boolean; m: M34 }
  | { k: "sphere"; r: number; m: M34 }
  /**
   * along +z from 0 to h (or centred on z); `sides`: a few-sided prism / pyramid instead of a round one
   * ($fn 3 … 16, as OpenSCAD makes hex nut traps), its first corner on +x
   */
  | { k: "cylinder"; h: number; r1: number; r2: number; center: boolean; sides?: number; m: M34 }
  /** faces list point indices, clockwise seen from outside (OpenSCAD's convention) */
  | { k: "polyhedron"; points: V3[]; faces: number[][]; m: M34 }
  /**
   * the 2D shape pushed up +z by h (from 0, or centred on z); `twist` in degrees (clockwise seen from above, as
   * OpenSCAD); `scale`: the top's size against the bottom's (x, y)
   */
  | { k: "linear"; h: number; center: boolean; twist: number; scale: V2; shape: Csg2; m: M34 }
  /** the 2D shape (x ≥ 0) stood up in the XZ plane (its y → z) and spun round z by `angle` degrees from +x */
  | { k: "rotate"; angle: number; shape: Csg2; m: M34 }
  /** the convex hull of its children */
  | { k: "hull"; children: Csg3[] }
  /** the Minkowski sum of its children (placed as the 2D one: the shift only on the first) */
  | { k: "minkowski"; children: Csg3[] }
  | { k: "union" | "difference" | "intersection"; children: Csg3[] };

/** one customizable value in the file (OpenSCAD Customizer comments) */
export interface ScadParam {
  name: string;
  /** as written in the file */
  value: number | boolean | string | number[];
  /** the comment line above it */
  description?: string;
  /** its /* [Tab] *\/ group */
  group?: string;
  /** a slider / spin box: `// [min:max]`, `// [min:step:max]`, `// [max]`, or `// step` */
  min?: number; max?: number; step?: number;
  /** a drop-down: `// [a, b, c]` or `// [10:Small, 20:Large]` */
  options?: { value: number | string; label: string }[];
  /** 1-based line in the file */
  line: number;
}

/** what running a file gives */
export interface ScadResult {
  /** the solid it makes (the top-level objects, joined) — null if it makes nothing */
  csg: Csg3 | null;
  /** echo() output and warnings, for the step's panel */
  log: string[];
}

/** a file uses things DadCAD can't make: what, and where */
export class ScadUnsupported extends Error {
  constructor(public items: { what: string; line: number }[]) {
    super(`This file uses ${[...new Set(items.map((i) => i.what))].join(", ")}, which DadCAD can't import yet`);
    this.name = "ScadUnsupported";
  }
}
/** the file has a mistake in it (a syntax error, an unknown module, a runaway loop…) */
export class ScadError extends Error {
  constructor(message: string, public line?: number) { super(line ? `Line ${line}: ${message}` : message); this.name = "ScadError"; }
}
