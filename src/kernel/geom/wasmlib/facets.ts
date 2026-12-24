// A mesh kept as a mesh — a figure, a scan, nothing that comes apart into faces — is cut and joined as the triangles it is.
//
// To SMLib each of its facets is a face like any other, and a tool's every crossing with one is worked out on its own: two
// seconds for a hole through 10,000 of them, and among hundreds of crossings sooner or later one goes astray and the lot is
// refused. The facets only ever stood in for some smoother shape, so nothing is given away by working on them directly:
// Manifold cuts closed meshes exactly, in milliseconds, and never fails. What the other body has that's round goes in as
// facets too, within 0.005 mm (a printer places its lines to a hundredth at best).
export type Op = "union" | "cut" | "intersect";
export interface Tris { V: Float64Array; F: Uint32Array }
/** a body going in: its triangles, and whether each face has corners of its own (as the kernel's meshes have them) */
export interface Side { V: ArrayLike<number>; F: ArrayLike<number>; loose?: boolean }

let M: any = null;
/** Manifold, once it's been loaded (bringing a mesh in does) */
export function useManifold(m: unknown) { M = m; }
export const hasManifold = () => !!M;

/** the two put together; no triangles when nothing's left; null when one isn't a closed mesh */
export function combine(op: Op, as: Side[], bs: Side[]): Tris | null {
  if (!M) return null;
  const made: any[] = [], keep = <T>(x: T): T => { made.push(x); return x; };
  try {
    let most = 0;
    const solid = (s: Side) => {
      for (let i = 0; i < s.V.length; i++) { const a = Math.abs(s.V[i]); if (a > most) most = a; }
      const mesh = new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(s.V), triVerts: Uint32Array.from(s.F) });
      if (s.loose) mesh.merge();
      const m = keep(new M.Manifold(mesh)), st = m.status();
      if ((st !== "NoError" && st !== 0 && st?.value !== 0) || m.isEmpty()) throw new Error("not a closed mesh");
      return m;
    };
    const one = (l: Side[]) => { const ms = l.map(solid); return ms.length === 1 ? ms[0] : keep(M.Manifold.union(ms)); };
    const a = one(as), b = one(bs);
    const r = keep(op === "union" ? M.Manifold.union(a, b) : op === "cut" ? M.Manifold.difference(a, b) : M.Manifold.intersection(a, b));
    if (r.isEmpty()) return { V: new Float64Array(0), F: new Uint32Array(0) };
    // (what the cut leaves that's thinner than single precision tells apart goes)
    const g = keep(r.simplify(Math.max(2e-5, 3e-7 * most))).getMesh(), n = g.vertProperties.length / g.numProp, V = new Float64Array(3 * n);
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) V[3 * i + k] = g.vertProperties[g.numProp * i + k];
    return { V, F: withoutNeedles(V, Uint32Array.from(g.triVerts)) };
  } catch { return null; } finally { for (const x of made) x.delete?.(); }
}

/**
 * A closed mesh's triangles with none that has no width: one whose third corner lies on its longest side (within `eps`) has
 * no plane of its own, and can't be a face. The longest side is turned: the corner goes to the triangle across it, which it
 * parts in two. The surface doesn't move. Only done where the thinner of the two comes out wider than the thinner one was,
 * and no side comes to lie where there's one already; left as it is otherwise.
 */
export function withoutNeedles(V: ArrayLike<number>, F0: Uint32Array, eps = 1e-6): Uint32Array {
  /** how wide a triangle is, and the side it's thinnest across */
  const width = (a: number, b: number, c: number): [number, number] => {
    const p = [a, b, c].map((i) => [V[3 * i], V[3 * i + 1], V[3 * i + 2]]), u = p[1].map((x, i) => x - p[0][i]), v = p[2].map((x, i) => x - p[0][i]);
    const l = [0, 1, 2].map((k) => Math.hypot(p[(k + 1) % 3][0] - p[k][0], p[(k + 1) % 3][1] - p[k][1], p[(k + 1) % 3][2] - p[k][2])), k = l[0] >= l[1] && l[0] >= l[2] ? 0 : l[1] >= l[2] ? 1 : 2;
    return [Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / (l[k] || 1), k];
  };
  const todo: number[] = [];
  for (let t = 0; t < F0.length; t += 3) if (width(F0[t], F0[t + 1], F0[t + 2])[0] <= eps) todo.push(t);
  if (!todo.length) return F0;
  const F = F0.slice(), half = new Map<number, number>(), key = (a: number, b: number) => a * 0x200000 + b;
  for (let h = 0; h < F.length; h++) half.set(key(F[h], F[h % 3 === 2 ? h - 2 : h + 1]), h - (h % 3));
  while (todo.length) {
    const t = todo.pop()!, [was, k] = width(F[t], F[t + 1], F[t + 2]); if (was > eps) continue;
    const a = F[t + k], b = F[t + ((k + 1) % 3)], c = F[t + ((k + 2) % 3)], s = half.get(key(b, a)); if (s === undefined) continue;
    const d = [0, 1, 2].map((j) => F[s + j]).find((v) => v !== a && v !== b)!;
    if (d === c || half.has(key(c, d)) || half.has(key(d, c))) continue;
    if (Math.min(width(a, d, c)[0], width(d, b, c)[0]) <= 1.5 * Math.min(was, width(F[s], F[s + 1], F[s + 2])[0]) + 1e-12) continue;
    // a → b → c and b → a → d become a → d → c and d → b → c
    F.set([a, d, c], t); F.set([d, b, c], s);
    half.delete(key(a, b)); half.delete(key(b, a));
    for (const [x, y, w] of [[a, d, t], [d, c, t], [c, a, t], [d, b, s], [b, c, s], [c, d, s]]) half.set(key(x, y), w);
    todo.push(t, s);
  }
  return F;
}
