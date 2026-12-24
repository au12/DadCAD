// Printers people have, by maker, with the room each one prints in. Picking one fills in the bed; a size typed in by hand
// makes it a custom one.
export interface Printer { id: string; brand: string; name: string; bed: [number, number, number] }
export const PRINTERS: Printer[] = [
  { id: "bambu-a1mini", brand: "Bambu Lab", name: "A1 mini", bed: [180, 180, 180] },
  { id: "bambu-a1", brand: "Bambu Lab", name: "A1", bed: [256, 256, 256] },
  { id: "bambu-p1", brand: "Bambu Lab", name: "P1S / P1P", bed: [256, 256, 256] },
  { id: "bambu-x1", brand: "Bambu Lab", name: "X1 Carbon / X1E", bed: [256, 256, 256] },
  { id: "bambu-h2d", brand: "Bambu Lab", name: "H2D (one nozzle)", bed: [325, 320, 325] },
  { id: "prusa-mini", brand: "Prusa", name: "MINI+", bed: [180, 180, 180] },
  { id: "prusa-mk4", brand: "Prusa", name: "MK4 / MK4S", bed: [250, 210, 220] },
  { id: "prusa-core1", brand: "Prusa", name: "Core One", bed: [250, 220, 270] },
  { id: "prusa-xl", brand: "Prusa", name: "XL", bed: [360, 360, 360] },
  { id: "cr-ender3v3", brand: "Creality", name: "Ender-3 V3 / V3 SE", bed: [220, 220, 250] },
  { id: "cr-k1", brand: "Creality", name: "K1 / K1C", bed: [220, 220, 250] },
  { id: "cr-k1max", brand: "Creality", name: "K1 Max", bed: [300, 300, 300] },
  { id: "cr-k2plus", brand: "Creality", name: "K2 Plus", bed: [350, 350, 350] },
  { id: "el-neptune4pro", brand: "Elegoo", name: "Neptune 4 Pro", bed: [225, 225, 265] },
  { id: "el-centauri", brand: "Elegoo", name: "Centauri Carbon", bed: [256, 256, 256] },
  { id: "gen-180", brand: "Just a size", name: "Small", bed: [180, 180, 180] },
  { id: "gen-220", brand: "Just a size", name: "Ender-size", bed: [220, 220, 250] },
  { id: "gen-256", brand: "Just a size", name: "Bambu-size", bed: [256, 256, 256] },
  { id: "gen-300", brand: "Just a size", name: "Large", bed: [300, 300, 300] },
  { id: "gen-350", brand: "Just a size", name: "Extra large", bed: [350, 350, 350] },
];

const key = (b: number[]) => b.join("x");
/** the printer picked, if the bed is still its size; else a plain size that matches (never a guess at a printer) */
export function printerOf(id: string, bed: [number, number, number]): Printer | undefined {
  return PRINTERS.find((p) => p.id === id && key(p.bed) === key(bed)) ?? (id === "custom" ? undefined : PRINTERS.find((p) => p.brand === "Just a size" && key(p.bed) === key(bed)));
}
/** what to call it in a line of text: "Bambu A1", or the size of its bed */
export function printerName(id: string, bed: [number, number, number]): string {
  return knownPrinter(id, bed) ?? `${bed.slice(0, 2).map((x) => +x.toFixed(1)).join(" × ")} bed`;
}
/** its make and model, or null when all that's known is the size of its bed */
export function knownPrinter(id: string, bed: [number, number, number]): string | null {
  const p = printerOf(id, bed);
  return p && p.brand !== "Just a size" ? `${p.brand} ${p.name}`.replace("Bambu Lab", "Bambu").replace(/ \/ .*$/, "").replace(/ \(.*\)$/, "") : null;
}
