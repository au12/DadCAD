// What a printer has been found to do, and what's made of it: how much its holes close up (wider in what's exported), how
// much room its threads want, how far it can lean and bridge without support (what the Print check goes by). Found with the
// three small prints of Calibrate, or typed in; kept for each printer.
import { evaluate } from "./expr";

export type GaugeKind = "fit" | "thread" | "hang";
/** the peg (mm), and how much wider each hole for it is */
export const FIT_PEG = 8, FIT_STEPS = [0, 0.1, 0.2, 0.3, 0.4, 0.5];
/** the bolt, with the room threads are given anyway, per side; and how much more each nut has, across */
export const THREAD_SIZE = { major: 8, pitch: 1.25, clearance: 0.15 }, THREAD_STEPS = [0, 0.1, 0.2, 0.3];
/** arms leaning this far (degrees from upright), and bridges this long (mm) */
export const HANG_ARMS = [45, 50, 55, 60, 65, 70, 75], HANG_SPANS = [10, 20, 30, 40];

/** `on`: holes and threads are adjusted in what's exported. Sizes as typed, mm */
export interface Fit {
  on: boolean;
  /** upright round holes, added to the diameter */
  holes: string;
  /** holes on their side; left out: as the upright ones */
  side?: string;
  /** added to each thread's clearance, per side */
  threads?: string;
  /** when each print was tried (ms), to say so */
  at?: Partial<Record<GaugeKind, number>>;
}
/** the settings that belong to a printer and not to the person */
export interface PrinterSetup { nozzle: string; layer: string; steep: string; bridge: string; fit: Fit }
export const FRESH: Fit = { on: false, holes: "0.2", threads: "0" };

const mm = (s: string | undefined, most: number): number => { try { const v = evaluate(s || "0", { units: "mm" }); return v > 0 ? Math.min(v, most) : 0; } catch { return 0; } };
/** what an export adds: to upright holes, to holes on their side (both on the diameter), and to each thread per side */
export function adjusts(f: Fit | undefined): { holes: number; side: number; threads: number } {
  if (!f?.on) return { holes: 0, side: 0, threads: 0 };
  const holes = mm(f.holes, 2);
  return { holes, side: f.side === undefined || f.side === "" ? holes : mm(f.side, 2), threads: mm(f.threads, 1) };
}

/**
 * Another printer picked: what's set for the one before is put away under its name, and what was set for this one comes
 * back. One that was never set keeps the nozzle and layers as they are, but not what was measured on the other.
 */
export function switchPrinter(s: PrinterSetup & { printer: string; setups?: Record<string, PrinterSetup> }, to: string): void {
  const all = (s.setups ??= {}), { nozzle, layer, steep, bridge, fit } = s, was = s.printer || "";
  if (was === to) return;
  all[was] = { nozzle, layer, steep, bridge, fit: { ...fit } };
  const own = all[to], at = fit.at ?? {};
  Object.assign(s, own ? { ...own, fit: { ...own.fit } } : { nozzle, layer, steep: at.hang ? "45" : steep, bridge: at.hang ? "10" : bridge, fit: at.fit || at.thread ? { ...FRESH } : { ...fit } });
  s.printer = to;
}
