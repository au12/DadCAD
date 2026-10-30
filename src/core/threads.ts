// Thread standards. All dimensions in mm.
// ISO metric coarse + common fine pitches, UNC / UNF (ASME B1.1), plus pipe-ish
// and printing-friendly "custom" option.

export type ThreadStandard = "ISO" | "UNC" | "UNF" | "custom";

export interface ThreadSize {
  label: string;      // "M8x1.25" / "1/4-20 UNC"
  size: string;       // "M8" / "1/4"
  major: number;      // nominal major diameter (mm)
  pitch: number;      // mm
  tpi?: number;
}

const ISO_COARSE: [number, number][] = [
  [1.6, 0.35], [2, 0.4], [2.5, 0.45], [3, 0.5], [3.5, 0.6], [4, 0.7], [5, 0.8], [6, 1], [7, 1],
  [8, 1.25], [10, 1.5], [12, 1.75], [14, 2], [16, 2], [18, 2.5], [20, 2.5], [22, 2.5], [24, 3],
  [27, 3], [30, 3.5], [33, 3.5], [36, 4], [42, 4.5], [48, 5],
];
const ISO_FINE: [number, number][] = [
  [8, 1], [10, 1.25], [10, 1], [12, 1.5], [12, 1.25], [14, 1.5], [16, 1.5], [18, 1.5], [20, 1.5],
  [22, 1.5], [24, 2], [27, 2], [30, 2], [36, 3], [40, 1.5], [42, 3], [48, 3],
];

// [label, major inch, tpi]
const UNC: [string, number, number][] = [
  ["#2", 0.086, 56], ["#4", 0.112, 40], ["#5", 0.125, 40], ["#6", 0.138, 32], ["#8", 0.164, 32],
  ["#10", 0.19, 24], ["#12", 0.216, 24], ["1/4", 0.25, 20], ["5/16", 0.3125, 18], ["3/8", 0.375, 16],
  ["7/16", 0.4375, 14], ["1/2", 0.5, 13], ["9/16", 0.5625, 12], ["5/8", 0.625, 11], ["3/4", 0.75, 10],
  ["7/8", 0.875, 9], ["1", 1, 8], ["1-1/8", 1.125, 7], ["1-1/4", 1.25, 7], ["1-1/2", 1.5, 6],
];
const UNF: [string, number, number][] = [
  ["#2", 0.086, 64], ["#4", 0.112, 48], ["#6", 0.138, 40], ["#8", 0.164, 36], ["#10", 0.19, 32],
  ["1/4", 0.25, 28], ["5/16", 0.3125, 24], ["3/8", 0.375, 24], ["7/16", 0.4375, 20], ["1/2", 0.5, 20],
  ["9/16", 0.5625, 18], ["5/8", 0.625, 18], ["3/4", 0.75, 16], ["7/8", 0.875, 14], ["1", 1, 12],
];

const n = (x: number) => +x.toFixed(4);

export const THREADS: Record<Exclude<ThreadStandard, "custom">, ThreadSize[]> = {
  ISO: [
    ...ISO_COARSE.map(([d, p]) => ({ label: `M${d}x${p}`, size: `M${d}`, major: d, pitch: p })),
    ...ISO_FINE.map(([d, p]) => ({ label: `M${d}x${p} fine`, size: `M${d}`, major: d, pitch: p })),
  ].sort((a, b) => a.major - b.major || b.pitch - a.pitch),
  UNC: UNC.map(([s, d, tpi]) => ({ label: `${s}-${tpi} UNC`, size: s, major: n(d * 25.4), pitch: n(25.4 / tpi), tpi })),
  UNF: UNF.map(([s, d, tpi]) => ({ label: `${s}-${tpi} UNF`, size: s, major: n(d * 25.4), pitch: n(25.4 / tpi), tpi })),
};

/** Fundamental triangle height for a 60° thread. */
export const fundamentalH = (pitch: number) => (Math.sqrt(3) / 2) * pitch;

/** Basic minor diameter (external thread, ISO 68-1 / UTS basic profile). */
export const minorDiameter = (major: number, pitch: number) => major - 1.25 * fundamentalH(pitch);

/** Recommended tap-drill for a printed internal thread (≈ basic minor diameter). */
export const tapDrill = (major: number, pitch: number) => n(major - pitch);

/** Clearance hole sizes (normal fit) for screws. */
export function clearanceHole(major: number): number {
  if (major <= 3) return n(major + 0.4);
  if (major <= 6) return n(major + 0.5);
  if (major <= 12) return n(major + 1);
  return n(major + 2);
}

/** Find the closest standard thread to a measured diameter. */
export function closestThread(std: Exclude<ThreadStandard, "custom">, diameter: number): ThreadSize {
  const list = THREADS[std];
  let best = list[0];
  for (const t of list) if (Math.abs(t.major - diameter) < Math.abs(best.major - diameter)) best = t;
  // prefer coarse for ISO
  if (std === "ISO") {
    const coarse = list.find((t) => t.major === best.major && !t.label.includes("fine"));
    if (coarse) best = coarse;
  }
  return best;
}

export function findThread(label: string): ThreadSize | undefined {
  for (const k of ["ISO", "UNC", "UNF"] as const) {
    const t = THREADS[k].find((x) => x.label === label);
    if (t) return t;
  }
  return undefined;
}
