// Pieces stacked, not joined. Primitive modellers and quick exports often write a part as the shapes it was built from —
// a stem pushed into a cup, letters sunk into a plate, a pin through a block — each a closed piece of its own, overlapping
// the others, never merged. Slicers join them when they print; mesh import has to as well before it looks for faces,
// or it finds the faces of each shape (a hole that would cut away the stem standing in it, a floor that runs on under
// the stem) instead of the part's. Closed pieces whose boxes meet are joined here, in Manifold (exact on meshes, the same
// library the quick previews use, loaded only when a file has such pieces); a piece wholly inside another stays the
// hollow it was (as `bodies` in repair.ts reads it). Nothing changes when no pieces overlap or touch.
import { type RawMesh, weld } from "./mesh";
import { UF } from "./la";

type M = any;
let manifold: Promise<M> | null = null;
/** where Manifold's .wasm is, when the bundler moved it (the worker says) */
let wasmUrl: string | undefined;
export function setJoinWasm(url: string) { wasmUrl = url; }
function loadManifold(): Promise<M> {
  return (manifold ??= (async () => {
    const Module = (await import("manifold-3d")).default as any;
    const w = await Module(wasmUrl ? { locateFile: () => wasmUrl } : undefined);
    w.setup();
    return w;
  })().catch((e) => { manifold = null; throw e; }));
}

/** a box, and whether two touch (`gap`: how far apart still counts) */
type Box = { lo: number[]; hi: number[] };
const meets = (a: Box, b: Box, gap: number) => [0, 1, 2].every((k) => a.lo[k] <= b.hi[k] + gap && b.lo[k] <= a.hi[k] + gap);
const inside = (a: Box, b: Box, gap: number) => [0, 1, 2].every((k) => b.lo[k] >= a.lo[k] - gap && b.hi[k] <= a.hi[k] + gap);

/** the mesh's pieces (joined by edges two triangles share), which are closed, and their boxes */
function pieces(m: RawMesh) {
  const F = m.F, V = m.V, nf = F.length / 3;
  const ek = (a: number, b: number) => (a < b ? a * 0x200000 + b : b * 0x200000 + a);
  const first = new Map<number, number>(), count = new Map<number, number>();
  for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) {
    const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]);
    count.set(e, (count.get(e) ?? 0) + 1);
    if (!first.has(e)) first.set(e, t);
  }
  const uf = new UF(nf);
  for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) {
    const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]);
    if (count.get(e) === 2) uf.union(t, first.get(e)!);
  }
  const byRoot = new Map<number, number[]>();
  for (let t = 0; t < nf; t++) { const r = uf.find(t); (byRoot.get(r) ?? byRoot.set(r, []).get(r)!).push(t); }
  return [...byRoot.values()].map((tris) => {
    // (closed: every edge of it shared by exactly two of its own triangles)
    const own = new Map<number, number>();
    for (const t of tris) for (let k = 0; k < 3; k++) { const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]); own.set(e, (own.get(e) ?? 0) + 1); }
    let closed = true; for (const n of own.values()) if (n !== 2) { closed = false; break; }
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let vol = 0;
    for (const t of tris) {
      const a = 3 * F[3 * t], b = 3 * F[3 * t + 1], c = 3 * F[3 * t + 2];
      for (const i of [a, b, c]) for (let k = 0; k < 3; k++) { const x = V[i + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
      vol += V[a] * (V[b + 1] * V[c + 2] - V[b + 2] * V[c + 1]) - V[a + 1] * (V[b] * V[c + 2] - V[b + 2] * V[c]) + V[a + 2] * (V[b] * V[c + 1] - V[b + 1] * V[c]);
    }
    return { tris, closed, box: { lo, hi } as Box, vol: vol / 6 };
  });
}

/** at most this many pieces are worked out together (each pair is checked for one inside the other) */
const MAX_GROUP = 48;

export interface Joined { mesh: RawMesh; /** pieces that went into joined ones */ pieces: number }

/**
 * The mesh with its overlapping (or touching) closed pieces joined into one, or null when there are none — then the
 * mesh is used as it came. Works on the welded mesh, before anything is repaired or found.
 */
export async function joinPieces(m: RawMesh): Promise<Joined | null> {
  if ((globalThis as any).M2S_NOJOIN) return null;
  const ps = pieces(m);
  const closed = ps.map((p, i) => (p.closed && Math.abs(p.vol) > 0 ? i : -1)).filter((i) => i >= 0);
  if (closed.length < 2) return null;
  let size = 0; for (const i of closed) for (let k = 0; k < 3; k++) size = Math.max(size, ps[i].box.hi[k] - ps[i].box.lo[k]);
  const gap = Math.max(size, 1e-9) * 1e-6;
  // groups of pieces whose boxes meet (one way or another): only those can join
  const uf = new UF(closed.length);
  for (let a = 0; a < closed.length; a++) for (let b = a + 1; b < closed.length; b++) if (meets(ps[closed[a]].box, ps[closed[b]].box, gap)) uf.union(a, b);
  const groups = new Map<number, number[]>();
  closed.forEach((p, i) => { const r = uf.find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(p); });
  const todo = [...groups.values()].filter((g) => g.length >= 2 && g.length <= MAX_GROUP);
  if (!todo.length) return null;
  let W: M;
  try { W = await loadManifold(); } catch { return null; }
  const replaced = new Set<number>(), out: { V: Float32Array; F: Uint32Array; np: number }[] = [];
  let joined = 0;
  for (const g of todo) {
    const r = joinGroup(W, m, ps, g, gap);
    if (!r) continue;
    for (const p of g) replaced.add(p);
    out.push(r);
    joined += g.length;
  }
  if (!out.length) return null;
  // the pieces left as they were, then the joined ones — welded again as the file was (a piece left alone may touch
  // the joined one corner to corner)
  let nt = 0;
  for (let i = 0; i < ps.length; i++) if (!replaced.has(i)) nt += ps[i].tris.length;
  for (const r of out) nt += r.F.length / 3;
  const soup = new Float64Array(9 * nt);
  let o = 0;
  for (let i = 0; i < ps.length; i++) if (!replaced.has(i)) for (const t of ps[i].tris) for (let c = 0; c < 3; c++) { const v = m.F[3 * t + c]; soup[o++] = m.V[3 * v]; soup[o++] = m.V[3 * v + 1]; soup[o++] = m.V[3 * v + 2]; }
  for (const r of out) for (let i = 0; i < r.F.length; i++) { const v = r.F[i]; soup[o++] = r.V[r.np * v]; soup[o++] = r.V[r.np * v + 1]; soup[o++] = r.V[r.np * v + 2]; }
  return { mesh: weld(soup), pieces: joined };
}

/** one group joined (the solids among them added, the hollows inside them taken out), or null if none joined */
function joinGroup(W: M, m: RawMesh, ps: ReturnType<typeof pieces>, g: number[], gap: number): { V: Float32Array; F: Uint32Array; np: number } | null {
  const made: M[] = [];
  const free = () => { for (const x of made) { try { x.delete(); } catch { /* */ } } };
  try {
    // each piece as a solid of its own, turned outward
    const solid = new Map<number, M>();
    for (const p of g) {
      const { tris, vol } = ps[p];
      const vid = new Map<number, number>(), vp: number[] = [], tv: number[] = [];
      for (const t of tris) {
        const c = [m.F[3 * t], m.F[3 * t + 1], m.F[3 * t + 2]];
        if (vol < 0) { const x = c[1]; c[1] = c[2]; c[2] = x; }
        for (const v of c) { let id = vid.get(v); if (id === undefined) { id = vp.length / 3; vid.set(v, id); vp.push(m.V[3 * v], m.V[3 * v + 1], m.V[3 * v + 2]); } tv.push(id); }
      }
      const mesh = new W.Mesh({ numProp: 3, vertProperties: Float32Array.from(vp), triVerts: Uint32Array.from(tv) });
      const s = new W.Manifold(mesh);
      made.push(s);
      const st = s.status();
      // (one Manifold won't take — a piece that crosses itself — and the group stays as it came)
      if (st !== "NoError" && st !== 0 && st?.value !== 0) { free(); return null; }
      solid.set(p, s);
    }
    // a piece wholly inside another is a hollow in it (or an island in a hollow, and so on down): how deep each is
    const depth = new Map<number, number>(g.map((p) => [p, 0]));
    for (const b of g) for (const a of g) {
      if (a === b || !inside(ps[a].box, ps[b].box, gap)) continue;
      const both = solid.get(a).intersect(solid.get(b)); made.push(both);
      const vb = Math.abs(ps[b].vol);
      if (both.volume() >= vb * (1 - 1e-4) - 1e-12) depth.set(b, depth.get(b)! + 1);
    }
    // level by level: the solids joined, the hollows in them taken out, the islands in those added back…
    const levels = Math.max(...depth.values());
    let acc: M | null = null, merged = false;
    for (let d = 0; d <= levels; d++) {
      const at = g.filter((p) => depth.get(p) === d);
      if (!at.length) continue;
      const u = at.length === 1 ? solid.get(at[0]) : W.Manifold.union(at.map((p) => solid.get(p)));
      if (u !== solid.get(at[0])) made.push(u);
      // (pieces that met — overlapping or touching — came out as fewer than went in)
      if (at.length > 1) { const parts = u.decompose(); made.push(...parts); if (parts.length < at.length) merged = true; }
      if (!acc) acc = u;
      else { const next = d % 2 ? acc.subtract(u) : acc.add(u); made.push(next); acc = next; }
    }
    if (!merged || !acc || acc.isEmpty()) { free(); return null; }
    const mesh = acc.getMesh();
    const out = { V: Float32Array.from(mesh.vertProperties as Float32Array), F: Uint32Array.from(mesh.triVerts as Uint32Array), np: mesh.numProp as number };
    free();
    return out;
  } catch { free(); return null; }
}
