// Solids for the hardware and board library, built in the local frame (Z up from the face they're placed on).
import * as R from "replicad";
import { BEARINGS, INSERTS, MAGNETS } from "../core/fasteners";
import { BOARDS, ISO, type LibraryKind } from "../core/library";

type Shape = R.Shape3D;
const hex = (af: number, h: number) => R.drawPolysides(af / Math.sqrt(3), 6).rotate(30, [0, 0]).sketchOnPlane("XY").extrude(h) as Shape;
const cyl = (r: number, h: number, z = 0) => R.makeCylinder(r, h, [0, 0, z]) as Shape;

/**
 * The item itself (a reference body). Screws: the head sits on the face, the shank goes down into the part;
 * inserts go into the face; nuts, washers, magnets and bearings sit on it; boards sit `lift` above it.
 */
export function librarySolid(kind: LibraryKind, size: string, length: number, lift: number): { body: Shape; standoffs?: Shape; note?: string } {
  switch (kind) {
    case "screw": {
      const s = ISO[size] ?? ISO.M3;
      let head = cyl(s.headD / 2, s.headH);
      head = head.cut(hex(s.key, s.headH * 0.6 + 0.01).translate(0, 0, s.headH * 0.4)) as Shape;
      return { body: head.fuse(cyl(s.d / 2, length, -length)) as Shape };
    }
    case "nut": { const s = ISO[size] ?? ISO.M3; return { body: hex(s.nutAF, s.nutH).cut(cyl(s.d / 2, s.nutH + 0.02, -0.01)) as Shape }; }
    case "washer": { const s = ISO[size] ?? ISO.M3; return { body: cyl(s.washerOD / 2, s.washerT).cut(cyl(s.washerID / 2, s.washerT + 0.02, -0.01)) as Shape }; }
    case "insert": {
      const i = INSERTS.find((x) => x.label === size) ?? INSERTS[2];
      const thread = parseFloat(i.label.slice(1));
      return { body: cyl(i.outer / 2, i.length, -i.length).cut(cyl(thread / 2, i.length + 0.02, -i.length - 0.01)) as Shape };
    }
    case "magnet": { const m = MAGNETS.find((x) => x.label === size) ?? MAGNETS[2]; return { body: cyl(m.d / 2, m.t) }; }
    case "bearing": {
      const b = BEARINGS.find((x) => x.label === size) ?? BEARINGS[4];
      return { body: cyl(b.D / 2, b.B).cut(cyl(b.d / 2, b.B + 0.02, -0.01)) as Shape };
    }
    case "board": {
      const bd = BOARDS.find((x) => x.id === size) ?? BOARDS[0];
      const x0 = -bd.w / 2, y0 = -bd.d / 2;
      let pcb = (bd.r > 0 ? R.drawRoundedRectangle(bd.w, bd.d, bd.r) : R.drawRectangle(bd.w, bd.d)).sketchOnPlane("XY").extrude(bd.t).translate(0, 0, lift) as Shape;
      if (bd.holes.length) {
        const holes = bd.holes.map(([hx, hy]) => cyl(bd.holeD / 2, bd.t + 0.02, lift - 0.01).translate(x0 + hx, y0 + hy, 0) as Shape);
        pcb = pcb.cut(holes.length === 1 ? holes[0] : (R.makeCompound(holes as any) as unknown as Shape)) as Shape;
      }
      for (const p of bd.parts) pcb = pcb.fuse(R.makeBaseBox(p.w, p.d, p.h).translate(x0 + p.x + p.w / 2, y0 + p.y + p.d / 2, lift + bd.t) as Shape) as Shape;
      // standoffs under the holes, each with a pilot for the board's screw (0.8 × its size, to thread straight in)
      let standoffs: Shape | undefined;
      if (lift > 0 && bd.holes.length) {
        const screw = parseFloat(bd.screw.replace(/^M/, "")) || bd.holeD;
        const od = Math.max(bd.holeD * 2.2, bd.holeD + 3), pilot = +(screw * 0.8).toFixed(2);
        for (const [hx, hy] of bd.holes) {
          const so = cyl(od / 2, lift).cut(cyl(pilot / 2, lift + 0.02, -0.01)).translate(x0 + hx, y0 + hy, 0) as Shape;
          standoffs = standoffs ? (standoffs.fuse(so) as Shape) : so;
        }
      }
      return { body: pcb, standoffs, note: bd.note };
    }
  }
}
