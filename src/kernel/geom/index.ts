// The geometry kernel in use. The worker (and the tests) pick a backend once, at start-up, with useKernel; everything
// else reads `K`. It's a live binding: code that imported K before start-up sees the backend once it's set.
import type { GeomKernel, Topo } from "./api";
export * from "./api";

export let K: GeomKernel = new Proxy({} as GeomKernel, {
  get(_, prop) { throw new Error(`No geometry kernel loaded yet (asked for ${String(prop)})`); },
});
export function useKernel(k: GeomKernel) { K = k; }
/**
 * `f` (which may be async), and every shape made on the way freed as soon as it's over, but those `kept` finds in its
 * answer. For anything that tries one way after another: a big import checked a few dozen of its steps' ways and came to
 * 4 GB of bodies nobody wanted, waiting for a garbage collector that sees each as a few bytes (v0.28).
 */
export const within = <T>(f: () => T, kept: (answer: Awaited<T>) => Iterable<Topo | null | undefined> = () => []): T => (K.within ? K.within(f, kept as (a: T) => Iterable<Topo | null | undefined>) : f());
