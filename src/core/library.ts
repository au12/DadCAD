// The hardware and board library: ready-made reference bodies for the parts printed things are built round. Sizes
// are from the standards and the makers' own mechanical drawings (sources beside each). Everything in millimetres.
import { BEARINGS, INSERTS, MAGNETS } from "./fasteners";

/** ISO metric hardware: ISO 4762 socket head cap screws, ISO 4032 hex nuts, ISO 7089 washers (fasteners.eu tables) */
export const ISO: Record<string, { d: number; headD: number; headH: number; key: number; nutAF: number; nutH: number; washerID: number; washerOD: number; washerT: number }> = {
  M2: { d: 2, headD: 3.8, headH: 2.0, key: 1.5, nutAF: 4.0, nutH: 1.6, washerID: 2.2, washerOD: 5, washerT: 0.3 },
  "M2.5": { d: 2.5, headD: 4.5, headH: 2.5, key: 2, nutAF: 5.0, nutH: 2.0, washerID: 2.7, washerOD: 6, washerT: 0.5 },
  M3: { d: 3, headD: 5.5, headH: 3.0, key: 2.5, nutAF: 5.5, nutH: 2.4, washerID: 3.2, washerOD: 7, washerT: 0.5 },
  M4: { d: 4, headD: 7.0, headH: 4.0, key: 3, nutAF: 7.0, nutH: 3.2, washerID: 4.3, washerOD: 9, washerT: 0.8 },
  M5: { d: 5, headD: 8.5, headH: 5.0, key: 4, nutAF: 8.0, nutH: 4.7, washerID: 5.3, washerOD: 10, washerT: 1.0 },
  M6: { d: 6, headD: 10.0, headH: 6.0, key: 5, nutAF: 10.0, nutH: 5.2, washerID: 6.4, washerOD: 12, washerT: 1.6 },
  M8: { d: 8, headD: 13.0, headH: 8.0, key: 6, nutAF: 13.0, nutH: 6.8, washerID: 8.4, washerOD: 16, washerT: 1.6 },
};
export const SCREW_LENGTHS = [4, 5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 50];

/**
 * Boards: outline, corner radius, thickness, mounting holes (from the bottom-left corner, long side along X) and the
 * tallest parts as blocks — only where the maker's drawing gives a height. `screw`: what the holes take.
 */
export interface Board { id: string; label: string; w: number; d: number; t: number; r: number; holes: [number, number][]; holeD: number; screw: string; parts: { name: string; x: number; y: number; w: number; d: number; h: number }[]; note?: string }
export const BOARDS: Board[] = [
  // datasheets.raspberrypi.com/rpi4/raspberry-pi-4-mechanical-drawing.pdf (heights from its side views)
  { id: "rpi4", label: "Raspberry Pi 4 Model B", w: 85, d: 56, t: 1.6, r: 3, holes: [[3.5, 3.5], [61.5, 3.5], [3.5, 52.5], [61.5, 52.5]], holeD: 2.7, screw: "M2.5",
    parts: [{ name: "Ethernet", x: 66.6, y: 37.9, w: 21.3, d: 15.6, h: 13.5 }, { name: "USB 3", x: 70.2, y: 20.35, w: 17.5, d: 13.3, h: 16 }, { name: "USB 2", x: 70.2, y: 2.35, w: 17.5, d: 13.3, h: 16 }, { name: "GPIO header", x: 7.1, y: 49.96, w: 50.8, d: 5.08, h: 8.5 }] },
  // …/rpi5/raspberry-pi-5-mechanical-drawing.pdf (it gives no heights: the Pi 4's are close, so the blocks use them)
  { id: "rpi5", label: "Raspberry Pi 5", w: 85, d: 56, t: 1.6, r: 3, holes: [[3.5, 3.5], [61.5, 3.5], [3.5, 52.5], [61.5, 52.5]], holeD: 2.7, screw: "M2.5",
    parts: [{ name: "USB (upper)", x: 70.9, y: 40, w: 17.2, d: 14, h: 16 }, { name: "USB (lower)", x: 70.9, y: 22.1, w: 17.2, d: 14, h: 16 }, { name: "Ethernet", x: 66.7, y: 2.1, w: 21.4, d: 16, h: 13.5 }, { name: "GPIO header", x: 7.1, y: 49.96, w: 50.8, d: 5.08, h: 8.5 }],
    note: "Port heights are the Pi 4's — the Pi 5 drawing doesn't give them." },
  // …/rpizero2/raspberry-pi-zero-2-w-mechanical-drawing.pdf (hole Ø from the original Zero's drawing)
  { id: "rpizero2w", label: "Raspberry Pi Zero 2 W", w: 65, d: 30, t: 1.6, r: 3, holes: [[3.5, 3.5], [61.5, 3.5], [3.5, 26.5], [61.5, 26.5]], holeD: 2.75, screw: "M2.5", parts: [] },
  // …/pico/pico-datasheet.pdf (the Pico W has the same outline and holes)
  { id: "pico", label: "Raspberry Pi Pico / Pico W", w: 51, d: 21, t: 1.0, r: 0, holes: [[2, 4.8], [49, 4.8], [2, 16.2], [49, 16.2]], holeD: 2.1, screw: "M2", parts: [] },
  // docs.arduino.cc A000066 datasheet (outline scaled from the drawing)
  { id: "uno", label: "Arduino Uno R3", w: 68.6, d: 53.3, t: 1.6, r: 0, holes: [[13.97, 2.54], [15.24, 50.8], [66.04, 7.62], [66.04, 35.56]], holeD: 3.2, screw: "M3", parts: [] },
  // docs.arduino.cc A000005 datasheet
  { id: "nano", label: "Arduino Nano", w: 43.2, d: 18, t: 1.6, r: 0, holes: [[1.28, 1.38], [41.92, 1.38], [1.28, 16.62], [41.92, 16.62]], holeD: 1.8, screw: "M1.6", parts: [] },
  // dl.espressif.com esp32_devkitc_v4_dimensions.pdf — it has no mounting holes; the module's antenna hangs 6 mm off the end
  { id: "esp32", label: "ESP32-DevKitC V4", w: 48.26, d: 27.94, t: 1.6, r: 0, holes: [], holeD: 0, screw: "",
    parts: [{ name: "WROOM-32 module", x: 28.8, y: 4.97, w: 25.5, d: 18, h: 3.1 }], note: "No mounting holes — hold it by its edges or pin headers." },
  // wemos.cc dim_d1_mini_v4.0.0.pdf (older ones and clones may have no holes)
  { id: "d1mini", label: "Wemos / LOLIN D1 mini", w: 34.3, d: 25.4, t: 1.6, r: 0, holes: [[31.04, 2.5], [31.04, 22.9]], holeD: 2.0, screw: "M2", parts: [] },
  // no maker's drawing exists: the outline and height are vendors' figures, and nobody publishes where its holes are
  { id: "lm2596", label: "LM2596 buck converter module", w: 43, d: 21, t: 1.6, r: 0, holes: [], holeD: 0, screw: "",
    parts: [{ name: "Parts (tallest: the capacitors)", x: 1, y: 1, w: 41, d: 19, h: 12.4 }], note: "Hole positions vary between makers — measure yours and add holes." },
];

export type LibraryKind = "screw" | "nut" | "washer" | "insert" | "magnet" | "bearing" | "board";
export const LIBRARY_KINDS: { kind: LibraryKind; label: string; icon: string; sizes: () => string[] }[] = [
  { kind: "screw", label: "Socket head screw", icon: "libScrew", sizes: () => Object.keys(ISO) },
  { kind: "nut", label: "Hex nut", icon: "libNut", sizes: () => Object.keys(ISO) },
  { kind: "washer", label: "Washer", icon: "libWasher", sizes: () => Object.keys(ISO) },
  { kind: "insert", label: "Heat-set insert", icon: "libInsert", sizes: () => INSERTS.map((i) => i.label) },
  { kind: "magnet", label: "Disc magnet", icon: "libMagnet", sizes: () => MAGNETS.map((m) => m.label) },
  { kind: "bearing", label: "Ball bearing", icon: "libBearing", sizes: () => BEARINGS.map((b) => b.label) },
  { kind: "board", label: "Board", icon: "libBoard", sizes: () => BOARDS.map((b) => b.id) },
];
export const defaultSize = (k: LibraryKind) => (k === "board" ? "rpi4" : k === "magnet" ? "6 × 3" : k === "bearing" ? "608" : "M3");
/** what a placed part is called: "M3 × 12 screw", "608 bearing (8×22×7)", "Raspberry Pi 4 Model B" */
export function partName(k: LibraryKind, size: string, length?: string): string {
  switch (k) {
    case "screw": return `${size} × ${length || "10"} screw`;
    case "nut": return `${size} nut`;
    case "washer": return `${size} washer`;
    case "insert": return `${size} insert`;
    case "magnet": return `${size} mm magnet`;
    case "bearing": return `${sizeLabel(k, size)} bearing`;
    default: return sizeLabel(k, size);
  }
}
export function sizeLabel(k: LibraryKind, size: string): string {
  if (k === "board") return BOARDS.find((b) => b.id === size)?.label ?? size;
  if (k === "magnet") return `${size} mm`;
  if (k === "bearing") { const b = BEARINGS.find((x) => x.label === size); return b ? `${b.label} (${b.d}×${b.D}×${b.B})` : size; }
  return size;
}
