// The geometry kernel in use. The worker (and the tests) pick a backend once, at start-up, with useKernel; everything
// else reads `K`. It's a live binding: code that imported K before start-up sees the backend once it's set.
import type { GeomKernel } from "./api";
export * from "./api";

export let K: GeomKernel = new Proxy({} as GeomKernel, {
  get(_, prop) { throw new Error(`No geometry kernel loaded yet (asked for ${String(prop)})`); },
});
export function useKernel(k: GeomKernel) { K = k; }
