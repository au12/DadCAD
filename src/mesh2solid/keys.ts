// How a set of import choices is remembered (in the worker's session and on the device): kept apart from the importer
// so the app can work out a key without loading any of it.
export interface StepKeyLike { blends?: number[]; holes?: number[]; threads?: number[]; pockets?: number[] }
export interface OptionsLike { units: string; features?: boolean; tolerance?: number; exclude?: StepKeyLike }

export function optionsKey(o: OptionsLike): string {
  const ex = (k: keyof StepKeyLike) => [...(o.exclude?.[k] ?? [])].sort((a, b) => a - b).join(",");
  return [o.units, o.features === false ? "solid" : "steps", o.tolerance ? o.tolerance.toPrecision(4) : "auto", ex("blends"), ex("holes"), ex("threads"), ex("pockets")].join("|");
}
