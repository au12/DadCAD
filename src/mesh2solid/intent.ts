// What a recovered hole is for: an M3 clearance hole, a heat-set insert, a counterbore for a cap screw, a nut trap, a
// magnet pocket, a bearing seat, a pilot for a screw into plastic. Matched to the Hole tool's own presets, so the step
// opens on "Heat-set insert: M3" with its sizes, and changing M3 to M4 there does the right thing.
//
// Only what the measurements bear out is read: a size has to match the preset (and its fit) to within a few hundredths
// of a millimetre, and a depth has to suit it too. Anything else stays a plain hole of the size it measures.
import { BEARINGS, FITS, INSERTS, MAGNETS, NUTS, SELF_TAP, type Fit } from "../core/fasteners";
import { ISO } from "../core/library";
import { roundLen } from "../core/define";

/** a hole as measured (mm) */
export interface MeasuredHole {
  kind: "simple" | "counterbore" | "countersink" | "nutTrap";
  through: boolean; flat: boolean; tapped?: boolean;
  diameter: number; depth: number;
  cbDiameter?: number; cbDepth?: number; csDiameter?: number; csAngle?: number;
  nutAF?: number; nutDepth?: number;
}

/** what it's for: the Hole tool's kind and preset, and the sizes that give back what was measured (mm) */
export interface HoleIntent {
  kind: "simple" | "counterbore" | "countersink" | "nutTrap" | "insert" | "magnet" | "bearing" | "selfTap";
  /** the step's name, one hole and several */
  one: string; many: string;
  fit: Fit;
  diameter: number;
  depth?: number;
  insertSize?: string; nutSize?: string; magnetSize?: string; bearingSize?: string; screwSize?: string;
  nutAF?: number; nutDepth?: number; cbDiameter?: number; cbDepth?: number;
}

/** ISO 273 clearance holes for metric screws: fine, medium, coarse */
const CLEARANCE: { size: string; d: number; fine: number; coarse: number }[] = [
  { size: "M2", d: 2, fine: 2.2, coarse: 2.6 }, { size: "M2.5", d: 2.5, fine: 2.7, coarse: 3.1 }, { size: "M3", d: 3, fine: 3.2, coarse: 3.6 },
  { size: "M4", d: 4, fine: 4.3, coarse: 4.8 }, { size: "M5", d: 5, fine: 5.3, coarse: 5.8 }, { size: "M6", d: 6, fine: 6.4, coarse: 7 },
  { size: "M8", d: 8, fine: 8.4, coarse: 10 },
];

/**
 * The fit that turns `nominal` into `measured`, if one does (to within `slack`): a hole drawn Ø3 with a sliding fit
 * is Ø3.4. `fits` limits which (a magnet's pocket is never loose).
 */
function fitFor(measured: number, nominal: number, slack: number, fits: Fit[] = ["exact", "press", "snug", "sliding", "loose"]): Fit | null {
  let best: Fit | null = null, err = slack;
  for (const f of FITS) {
    if (!fits.includes(f.value)) continue;
    const e = Math.abs(measured - nominal - f.add);
    if (e <= err + 1e-9) { best = f.value; err = e; }
  }
  return best;
}

/** the screw a hole clears, by ISO 273 (fine to coarse, a little either side) */
function clears(d: number, slack: number) {
  return CLEARANCE.find((c) => d >= c.fine - slack && d <= c.coarse + slack) ?? null;
}

/** a clearance hole drawn the way the Hole tool would: the screw's size and the fit that gives the room, when one does */
function clearanceSize(d: number, c: (typeof CLEARANCE)[number], slack: number): { diameter: number; fit: Fit } {
  const f = fitFor(d, c.d, slack, ["snug", "sliding", "loose"]);
  return f ? { diameter: c.d, fit: f } : { diameter: d, fit: "exact" };
}

/**
 * What a measured hole is for, or null when nothing reads it better than its size. `slack`: how far a measurement may
 * be from a preset's size and still match (a few hundredths of a millimetre on a good mesh).
 */
export function holeIntent(h0: MeasuredHole, slack = 0.04): HoleIntent | null {
  if (h0.tapped) return null;
  // (sizes carried over as measured, in round numbers where they're that close)
  const t = (x: number | undefined) => x == null ? x : roundLen(x, slack / 2, "mm");
  const h = { ...h0, diameter: t(h0.diameter)!, depth: t(h0.depth)!, cbDiameter: t(h0.cbDiameter), cbDepth: t(h0.cbDepth), csDiameter: t(h0.csDiameter), nutAF: t(h0.nutAF), nutDepth: t(h0.nutDepth) };
  const d = h.diameter;
  // ---- a hex pocket over a bolt's hole: a nut trap. The nut whose width the pocket is, and the fit that gives both
  // the pocket and the bolt hole their room
  if (h.kind === "nutTrap" && h.nutAF) {
    let best: { n: (typeof NUTS)[number]; fit: Fit; err: number } | null = null;
    for (const n of NUTS) {
      for (const f of FITS) {
        const err = Math.max(Math.abs(h.nutAF - n.af - f.add), Math.abs(d - n.clearance - f.add));
        if (err <= slack && (!best || err < best.err)) best = { n, fit: f.value, err };
      }
    }
    if (best) {
      return { kind: "nutTrap", one: `Nut trap ${best.n.label}`, many: `Nut traps ${best.n.label}`, fit: best.fit, nutSize: best.n.label,
        diameter: best.n.clearance, nutAF: best.n.af, nutDepth: h.nutDepth };
    }
    // the nut by the pocket alone (a bolt hole of its own size)
    const n = NUTS.find((x) => Math.abs(h.nutAF! - x.af) <= Math.max(slack, 0.3) && h.nutAF! >= x.af - slack);
    return { kind: "nutTrap", one: n ? `Nut trap ${n.label}` : "Nut trap", many: n ? `Nut traps ${n.label}` : "Nut traps", fit: "exact",
      nutSize: n?.label, diameter: d, nutAF: h.nutAF, nutDepth: h.nutDepth };
  }
  if (h.kind === "counterbore" && h.cbDiameter && h.cbDepth) {
    // ---- a seat a bearing's outside size and width, with a hole through that clears its inner race
    if (h.through) {
      for (const b of BEARINGS) {
        if (h.cbDiameter < b.D - slack || h.cbDiameter > b.D + 0.25 + slack) continue;
        if (Math.abs(h.cbDepth - b.B) > Math.max(slack, 0.25) || d <= b.d || d >= b.D) continue;
        // (the seat a press fit over the bearing, as the Hole tool makes it, when it's that)
        const seat = [b.D + 0.1, b.D, b.D + 0.2].find((x) => Math.abs(h0.cbDiameter! - x) <= slack / 2) ?? h.cbDiameter;
        return { kind: "bearing", one: `Bearing seat ${b.label}`, many: `Bearing seats ${b.label}`, fit: "exact", bearingSize: b.label,
          diameter: d, cbDiameter: +seat.toFixed(3), cbDepth: h.cbDepth };
      }
    }
    // ---- a cap screw's head sunk below the face: room round an ISO 4762 head, at least half its height deep
    const c = clears(d, slack);
    const head = c && ISO[c.size];
    if (c && head && h.cbDiameter >= head.headD + 0.1 - slack && h.cbDiameter <= head.headD + 2.6 && h.cbDepth >= head.headH * 0.5) {
      const s = clearanceSize(d, c, slack);
      return { kind: "counterbore", one: `Counterbore for ${c.size} cap screw`, many: `Counterbores for ${c.size} cap screws`, ...s };
    }
    return null;
  }
  if (h.kind === "countersink") {
    // ---- a flat-head screw's countersink: a clearance hole and a 90° cone at least half again as wide
    const c = clears(d, slack);
    if (c && h.csAngle != null && Math.abs(h.csAngle - 90) <= 2 && (h.csDiameter ?? 0) >= c.d * 1.5) {
      const s = clearanceSize(d, c, slack);
      return { kind: "countersink", one: `Countersunk hole ${c.size}`, many: `Countersunk holes ${c.size}`, ...s };
    }
    return null;
  }
  if (h.kind !== "simple") return null;
  if (!h.through) {
    // ---- a flat-bottomed hole a heat-set insert's size, as deep as a standard insert or a little more (or a short
    // one: they come down to about 0.6 of the standard length)
    if (h.flat) {
      // (an M2.5 insert takes the same hole as an M3, and the M3 is the likelier one)
      const i = [...INSERTS].reverse().find((x) => Math.abs(d - x.hole) <= Math.max(slack, 0.1) && h.depth >= 0.6 * x.length && h.depth <= x.length + 3);
      if (i) return { kind: "insert", one: `Heat-set insert ${i.label}`, many: `Heat-set inserts ${i.label}`, fit: "exact", insertSize: i.label, diameter: d, depth: h.depth };
      // ---- a shallow flat pocket a disc magnet's size (a press or snug fit), a hair deeper than it
      let mag: { m: (typeof MAGNETS)[number]; fit: Fit; err: number } | null = null;
      for (const m of MAGNETS) {
        if (h.depth < m.t - slack || h.depth > m.t + 0.3 + slack) continue;
        const f = fitFor(d, m.d, slack, ["exact", "press", "snug", "sliding"]);
        if (!f) continue;
        const err = Math.abs(h.depth - m.t - 0.1);
        if (!mag || err < mag.err) mag = { m, fit: f, err };
      }
      if (mag) return { kind: "magnet", one: `Magnet pocket ${mag.m.label}`, many: `Magnet pockets ${mag.m.label}`, fit: mag.fit, magnetSize: mag.m.label, diameter: mag.m.d, depth: h.depth };
    }
    // ---- a blind hole a little under a screw's size, deep enough to hold it: a pilot for a screw into the plastic
    const st = SELF_TAP.find((x) => Math.abs(d - x.pilot) <= Math.max(slack, 0.05) && h.depth >= 2 * x.pilot);
    if (st) return { kind: "selfTap", one: `Pilot hole ${st.label}`, many: `Pilot holes ${st.label}`, fit: "exact", screwSize: st.label, diameter: d, depth: h.depth };
    return null;
  }
  // ---- a hole right through a screw's clearance size
  const c = clears(d, slack);
  if (c) {
    const s = clearanceSize(d, c, slack);
    return { kind: "simple", one: `${c.size} clearance hole`, many: `${c.size} clearance holes`, ...s };
  }
  return null;
}
