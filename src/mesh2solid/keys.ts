// How a set of import choices is remembered (in the worker's session and on the device): kept apart from the importer
// so the app can work out a key without loading any of it.
export interface StepKeyLike { blends?: number[]; holes?: number[]; threads?: number[]; pockets?: number[] }
export interface OptionsLike { units: string; features?: boolean; tolerance?: number; exclude?: StepKeyLike; square?: number[] }

export function optionsKey(o: OptionsLike): string {
  const ex = (k: keyof StepKeyLike) => [...(o.exclude?.[k] ?? [])].sort((a, b) => a - b).join(",");
  return [o.units, o.features === false ? "solid" : "steps", o.tolerance ? o.tolerance.toPrecision(4) : "auto", ex("blends"), ex("holes"), ex("threads"), ex("pockets"), squareKey(o.square)].join("|");
}
/** a turn (Stand it square), as a key */
export function squareKey(R: number[] | undefined): string {
  return R ? R.map((x) => x.toFixed(6)).join(",") : "";
}

/** a quick fingerprint of a file's bytes (not cryptographic: it only has to tell files apart) */
export function fingerprint(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5 | 0, h2 = 0x9747b28c | 0;
  const n4 = bytes.length >>> 2;
  const words = bytes.byteOffset % 4 === 0 ? new Uint32Array(bytes.buffer, bytes.byteOffset, n4) : new Uint32Array(bytes.slice(0, n4 * 4).buffer);
  for (let i = 0; i < n4; i++) { const w = words[i]; h1 = Math.imul(h1 ^ w, 0x01000193); h2 = Math.imul(h2 + w, 0x5bd1e995) ^ (h2 >>> 15); }
  for (let i = n4 * 4; i < bytes.length; i++) { h1 = Math.imul(h1 ^ bytes[i], 0x01000193); h2 = Math.imul(h2 + bytes[i], 0x5bd1e995); }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${bytes.length.toString(36)}`;
}
