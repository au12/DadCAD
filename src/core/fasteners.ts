// Sizes for the hardware printed parts take most: heat-set inserts, hex nuts, and the fit between a hole and what
// goes into it. All millimetres.

/**
 * Brass heat-set inserts for plastic, "standard" length (CNC Kitchen / ruthex pattern). The hole is a little
 * smaller than the insert so the knurls melt into the wall; it's a flat-bottomed blind hole a millimetre deeper
 * than the insert, so the plastic it pushes down has somewhere to go.
 * Other makes differ slightly — the hole size stays editable.
 */
export const INSERTS: { label: string; hole: number; length: number; outer: number }[] = [
  { label: "M2", hole: 3.2, length: 4.0, outer: 3.6 },
  { label: "M2.5", hole: 3.6, length: 4.0, outer: 4.0 },
  { label: "M3", hole: 4.0, length: 5.7, outer: 4.6 },
  { label: "M4", hole: 5.6, length: 8.1, outer: 6.3 },
  { label: "M5", hole: 6.4, length: 9.5, outer: 7.1 },
  { label: "M6", hole: 8.0, length: 12.7, outer: 8.7 },
];

/** ISO 4032 hex nuts: width across the flats and height, and a bolt clearance hole (ISO 273 medium) */
export const NUTS: { label: string; af: number; height: number; clearance: number }[] = [
  { label: "M2", af: 4.0, height: 1.6, clearance: 2.4 },
  { label: "M2.5", af: 5.0, height: 2.0, clearance: 2.9 },
  { label: "M3", af: 5.5, height: 2.4, clearance: 3.4 },
  { label: "M4", af: 7.0, height: 3.2, clearance: 4.5 },
  { label: "M5", af: 8.0, height: 4.7, clearance: 5.5 },
  { label: "M6", af: 10.0, height: 5.2, clearance: 6.6 },
  { label: "M8", af: 13.0, height: 6.8, clearance: 9.0 },
];

/**
 * How a printed hole should fit what goes in it: added to the hole's diameter (and to a nut pocket's width).
 * FDM printers make holes come out a little small, so even a press fit needs a touch of room.
 */
export type Fit = "exact" | "press" | "snug" | "sliding" | "loose";
export const FITS: { value: Fit; label: string; add: number; about: string }[] = [
  { value: "exact", label: "Exact", add: 0, about: "the size as typed" },
  { value: "press", label: "Press", add: 0.1, about: "pushed in hard, stays put (pins, bearings)" },
  { value: "snug", label: "Snug", add: 0.2, about: "goes in by hand, no wobble" },
  { value: "sliding", label: "Sliding", add: 0.4, about: "slides or turns freely (shafts, hinges)" },
  { value: "loose", label: "Loose", add: 0.6, about: "drops in easily (bolts, rough alignment)" },
];
export const fitAdd = (f: Fit | undefined) => FITS.find((x) => x.value === f)?.add ?? 0;

/** round neodymium disc magnets makers use most: diameter × thickness (mm) */
export const MAGNETS: { label: string; d: number; t: number }[] = [
  { label: "5 × 2", d: 5, t: 2 }, { label: "6 × 2", d: 6, t: 2 }, { label: "6 × 3", d: 6, t: 3 }, { label: "8 × 2", d: 8, t: 2 },
  { label: "8 × 3", d: 8, t: 3 }, { label: "10 × 2", d: 10, t: 2 }, { label: "10 × 3", d: 10, t: 3 }, { label: "10 × 5", d: 10, t: 5 }, { label: "12 × 3", d: 12, t: 3 },
  { label: "15 × 3", d: 15, t: 3 }, { label: "20 × 3", d: 20, t: 3 },
];

/** rectangular (block) neodymium magnets: length × width × thickness (mm) */
export const BLOCK_MAGNETS: { label: string; l: number; w: number; t: number }[] = [
  { label: "10 × 5 × 2", l: 10, w: 5, t: 2 }, { label: "10 × 5 × 3", l: 10, w: 5, t: 3 }, { label: "15 × 5 × 3", l: 15, w: 5, t: 3 },
  { label: "20 × 10 × 2", l: 20, w: 10, t: 2 }, { label: "20 × 10 × 3", l: 20, w: 10, t: 3 }, { label: "20 × 10 × 5", l: 20, w: 10, t: 5 },
  { label: "25 × 10 × 3", l: 25, w: 10, t: 3 }, { label: "30 × 10 × 5", l: 30, w: 10, t: 5 }, { label: "40 × 10 × 4", l: 40, w: 10, t: 4 },
];

/** deep-groove ball bearings: bore d, outside D, width B (mm). 688 and MR105 are the shielded (ZZ / 2RS) widths, the
 * way hobby bearings are usually sold — open ones are 4 and 3 mm wide */
export const BEARINGS: { label: string; d: number; D: number; B: number }[] = [
  { label: "MR105", d: 5, D: 10, B: 4 }, { label: "623", d: 3, D: 10, B: 4 }, { label: "625", d: 5, D: 16, B: 5 },
  { label: "688", d: 8, D: 16, B: 5 }, { label: "608", d: 8, D: 22, B: 7 }, { label: "6800", d: 10, D: 19, B: 5 },
  { label: "6801", d: 12, D: 21, B: 5 }, { label: "6802", d: 15, D: 24, B: 5 }, { label: "6900", d: 10, D: 22, B: 6 },
  { label: "6001", d: 12, D: 28, B: 8 },
];

/** steel dowel pins (ISO 8734 / ISO 2338 diameters) */
export const DOWELS = [2, 3, 4, 5, 6, 8];

/**
 * Pilot holes for screws driven straight into printed plastic (no insert): 0.8 × the screw's size, EJOT's rule for
 * thread-forming screws in plastic (their PT table: M2.5 → 2.0, M3 → 2.4, M4 → 3.2 in ABS; up to 0.88 × for filled
 * plastics). Nobody publishes an FDM-specific figure, so it's a starting point — and Export's printer compensation
 * widens it like any other hole.
 */
export const SELF_TAP: { label: string; pilot: number; depth: number }[] = [
  { label: "M2", pilot: 1.6, depth: 8 }, { label: "M2.5", pilot: 2.0, depth: 8 }, { label: "M3", pilot: 2.4, depth: 10 },
  { label: "M4", pilot: 3.2, depth: 12 }, { label: "M5", pilot: 4.0, depth: 14 },
];
