// Stage timings for profiling the mesh import (only when globalThis.M2S_PROF is an object; otherwise free).
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
let last = 0;
/** the time since the previous mark goes to `stage` */
export function mark(stage: string) {
  const P = (globalThis as any).M2S_PROF as Record<string, number> | undefined;
  const t = now();
  if (P) P[stage] = (P[stage] ?? 0) + (t - last);
  last = t;
}
