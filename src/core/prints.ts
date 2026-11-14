// Printed versions: every STL / 3MF export keeps a snapshot of the part as it was printed, with a note you can add
// later ("too tight", "perfect"). Any of them can be opened as a copy or put back. They live in the project file
// (plain JSON, synced like the rest); big strings a snapshot shares with the part or with other snapshots — an imported
// file's data — are kept once, by a hash, in `printBlobs`.
import type { CadDoc, Feature } from "./types";

export interface PrintVersion {
  id: string;
  /** when it was exported */
  at: number;
  format: "stl" | "3mf";
  note: string;
  /** a small picture of the part */
  thumbnail?: string;
  /** the bodies that went in the file (names, as they were) */
  bodies: string[];
  /** the version stamp's revision, when it has one */
  revision?: number;
  /** the part as it was: its steps, variables, bodies and components, big strings swapped for `@blob:<hash>` */
  snap: string;
}

/** how many are kept (oldest go first) */
export const KEEP_PRINTS = 30;
const BIG = 2048;

function hash(s: string): string {
  // FNV-1a over the string, twice with different seeds: a short, stable key
  let a = 0x811c9dc5, b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** the part's state as a snapshot string, its big strings put in `blobs` */
export function packSnapshot(doc: CadDoc, blobs: Record<string, string>): string {
  const state = { features: doc.features, params: doc.params, bodies: doc.bodies, components: doc.components, rollback: doc.rollback, units: doc.units, material: doc.material };
  return JSON.stringify(state, (_k, v) => {
    if (typeof v === "string" && v.length > BIG) { const k = hash(v); blobs[k] = v; return `@blob:${k}`; }
    return v;
  });
}
/** a snapshot back to the part state it was made from */
export function unpackSnapshot(snap: string, blobs: Record<string, string>): Pick<CadDoc, "features" | "params" | "bodies" | "components" | "rollback" | "units" | "material"> {
  return JSON.parse(snap, (_k, v) => (typeof v === "string" && v.startsWith("@blob:") ? blobs[v.slice(6)] ?? "" : v));
}

/** record an export on the part (newest first), dropping the oldest past the limit and blobs nothing uses */
export function recordPrint(doc: CadDoc, v: Omit<PrintVersion, "snap" | "id">): PrintVersion {
  const blobs = (doc.printBlobs ??= {});
  const p: PrintVersion = { ...v, id: `pv${v.at.toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`, snap: packSnapshot(doc, blobs) };
  // (the same part exported again without a change: the newest one is kept, the copy before it goes)
  const list = (doc.prints ??= []);
  if (list[0] && list[0].snap === p.snap && list[0].format === p.format && !list[0].note) list.shift();
  list.unshift(p);
  if (list.length > KEEP_PRINTS) list.length = KEEP_PRINTS;
  tidyBlobs(doc);
  return p;
}
export function tidyBlobs(doc: CadDoc) {
  const blobs = doc.printBlobs; if (!blobs) return;
  const used = new Set<string>();
  for (const p of doc.prints ?? []) for (const m of p.snap.matchAll(/@blob:([a-z0-9]+)/g)) used.add(m[1]);
  for (const k of Object.keys(blobs)) if (!used.has(k)) delete blobs[k];
  if (!Object.keys(blobs).length) delete doc.printBlobs;
}
/** the steps of a version, for a quick look (how many there were) */
export function stepsOf(p: PrintVersion, blobs: Record<string, string>): Feature[] { return unpackSnapshot(p.snap, blobs).features; }
