// Keep the screen on while DadCAD is working or you're typing a size off the real thing: a long mesh import, a slow
// rebuild, the keypad open while you measure. Each reason holds the lock and lets it go; the screen may dim again once
// nothing holds it. Browsers drop the lock when the page is hidden, so it's asked for again when it comes back.
// Where the browser has no wake lock (older Safari, Firefox before 126) this quietly does nothing.

import { host } from "../native/host";

const reasons = new Set<string>();
let sentinel: { release(): Promise<void>; released?: boolean } | null = null;
let asking = false;

async function sync() {
  if (host) { host.awake(reasons.size > 0); return; }
  const wl = (navigator as any).wakeLock;
  if (!wl) return;
  const want = reasons.size > 0 && document.visibilityState === "visible";
  if (want && (!sentinel || sentinel.released) && !asking) {
    asking = true;
    try { sentinel = await wl.request("screen"); } catch { sentinel = null; } finally { asking = false; }
    // (let go while it was being asked for)
    if (!reasons.size && sentinel) { const s = sentinel; sentinel = null; void s.release().catch(() => {}); }
  } else if (!want && sentinel && document.visibilityState === "visible") {
    const s = sentinel; sentinel = null;
    void s.release().catch(() => {});
  }
}

if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => void sync());

/** keep the screen on for `why` until `release(why)` */
export function hold(why: string) { if (reasons.has(why)) return; reasons.add(why); void sync(); }
export function release(why: string) { if (!reasons.delete(why)) return; void sync(); }
/** what's holding it (for tests) */
export function holding(): string[] { return [...reasons]; }
