// The page going down while a part is being built. A phone takes a web page's memory back without a word once a part needs more than there is; and
// as every start opens the last part again, it went down each time, until nothing helped but taking the app off the phone. So while a build takes a
// while, the step it's on is written down, and crossed out once the part is there and drawn. Found at the next start, that's the step that did it: it's left
// out on this device for as long as it stays as it is (app.ts says so, with a way to try it again), and the part opens without it.
import type { CadDoc } from "../core/types";
import { host } from "../native/host";
import type { LeftOut } from "./engine";

/** what was being built when the page went down: the part, the step it was on, and how many times in a row that part has done it. `tool`: it was a step whose tool
 *  was open, with sizes that aren't in the part yet, so the one that's in the part isn't to blame */
export interface Down { part: string; at: string | null; times: number; tool?: boolean }

const BUILDING = "dadcad-building", HEAVY = "dadcad-left-out";
/** a build that's done sooner than this is never written down (ms; a size being dragged is built many times a second) */
const A_WHILE = 300;
/** this long after the last one it's been drawn as well */
const DRAWN = 1500;
/** steps remembered as too much for this device: the newest so many */
const MOST = 60;

// (a private window may have no storage at all: then it's as it was before)
const read = <T>(from: () => Storage, key: string): T | null => { try { return JSON.parse(from().getItem(key) ?? "null") as T | null; } catch { return null; } };
const write = (to: () => Storage, key: string, v: unknown) => { try { if (v == null) to().removeItem(key); else to().setItem(key, JSON.stringify(v)); } catch { /* */ } };
// (the app has one page, and what's still written down is its own. In a browser it's kept with the tab, which gets it back after a crash:
// another tab in the middle of a build hasn't gone down)
const own = () => (host ? localStorage : sessionStorage), device = () => localStorage;

export class Building {
  /** what the page was building when it last went down (looked up once, as it starts) */
  readonly down: Down | null = read<Down>(own, BUILDING);
  private part = ""; private at: string | null = null; private tool: string | undefined;
  private going = false; private written = false; private before = this.down?.times ?? 0; private wait: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.mark(false);
    // (put away or closed it may go for any reason at all, and that isn't the part's doing)
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") this.mark(false); else if (this.going) this.mark(true); });
    window.addEventListener("pagehide", () => this.mark(false));
  }
  /** a build begins (`tool`: the step whose tool is open) */
  begin(part: string, tool?: string) { this.tool = tool; if (part !== this.part && part !== this.down?.part) this.before = 0; this.part = part; this.at = null; this.going = true; clearTimeout(this.wait); if (this.written) this.mark(true); else this.wait = setTimeout(() => this.mark(true), A_WHILE); }
  /** it's on this step now (or drawing what it made) */
  step(id: string) { this.at = id; if (this.written) this.mark(true); }
  /** it's done; a moment later it's drawn too */
  done() { clearTimeout(this.wait); this.wait = setTimeout(() => { this.going = false; this.before = 0; if (this.written) this.mark(false); }, this.written ? DRAWN : 0); }
  private mark(on: boolean) { on &&= document.visibilityState !== "hidden"; write(own, BUILDING, on ? { part: this.part, at: this.at, times: this.before + 1, ...(this.at && this.at === this.tool ? { at: null, tool: true } : {}) } : null); this.written = on; }
}

/** a step and everything before it, as it stands: any change to that is another step */
export const upTo = (d: CadDoc, id: string) => JSON.stringify([d.units, d.params, d.features.slice(0, d.features.findIndex((f) => f.id === id) + 1)]);
const short = (s: string) => { let a = 5381, b = 52711; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = (Math.imul(a, 33) ^ c) >>> 0; b = (Math.imul(b, 31) + c) >>> 0; } return `${a.toString(36)}.${b.toString(36)}.${s.length}`; };

/** this step is too much for this device, as it is */
export function leave(d: CadDoc, id: string) {
  const all = Object.entries(read<Record<string, string>>(device, HEAVY) ?? {}).filter(([k]) => k !== id);
  write(device, HEAVY, Object.fromEntries([...all, [id, short(upTo(d, id))]].slice(-MOST)));
}
/** …or it's to be tried again */
export function forgive(id: string) { const all = read<Record<string, string>>(device, HEAVY); if (all && id in all) { delete all[id]; write(device, HEAVY, Object.keys(all).length ? all : null); } }
/** the steps of this part that are too much for this device and are still as they were */
export function leftOut(d: CadDoc): Record<string, LeftOut> | undefined {
  const all = read<Record<string, string>>(device, HEAVY); if (!all) return undefined;
  const ids = d.features.filter((f) => all[f.id] && all[f.id] === short(upTo(d, f.id))).map((f) => f.id);
  return ids.length ? Object.fromEntries(ids.map((id) => [id, "heavy" as const])) : undefined;
}
