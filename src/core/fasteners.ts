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
