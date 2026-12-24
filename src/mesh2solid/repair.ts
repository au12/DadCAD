// Mesh repair before recognition: close small open gaps, find enclosed cavities and paper-thin leftovers.
import * as fit from "./fit";
import { type RawMesh, Topo, boundaryLoops, volume } from "./mesh";
import { addScaled, sub, type V3, UF, hyp } from "./la";
import { pairRound } from "./join";

const ek = (a: number, b: number) => (a < b ? a * 0x200000 + b : b * 0x200000 + a);
/** the triangles on each edge that three or more of them share (none, in most files) */
export function crowdedEdges(F: Int32Array): Map<number, number[]> {
  const count = new Map<number, number>(), nf = F.length / 3;
  let any = false;
  for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) { const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]), n = (count.get(e) ?? 0) + 1; count.set(e, n); any ||= n > 2; }
  const out = new Map<number, number[]>();
  if (any) for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) { const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]); if (count.get(e)! > 2) (out.get(e) ?? out.set(e, []).get(e)!).push(t); }
  return out;
}

/**
 * Walls left inside, drawn once: the disc between a body and the lid on it, a sheet across the middle of a part. Three
 * triangles meet all along its rim, and what's left without it is a closed surface that goes right round it. (Walls two
 * bodies each draw are told apart by `pairRound`.) A slicer fills straight across such a sheet; kept, no edge of its rim
 * could be said to have an inside. Each patch between crowded edges is looked at in turn: one the rest goes round (its
 * winding number there is whole, and not none) goes first; then, smallest first, one that hangs outside the rest.
 */
export function dropWalls(m: RawMesh): { mesh: RawMesh; dropped: number } | null {
  let F = m.F, dropped = 0;
  for (let pass = 0; pass < 32; pass++) {
    const crowd = crowdedEdges(F), nf = F.length / 3;
    if (![...crowd.values()].some((ts) => ts.length % 2)) break;
    const uf = new UF(nf), first = new Map<number, number>();
    for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) { const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]); if (crowd.has(e)) continue; const o = first.get(e); if (o === undefined) first.set(e, t); else uf.union(o, t); }
    // the patches whose every crowded edge is one of three (or five…), and theirs alone
    const rim = new Map<number, number>(), no = new Set<number>();
    for (const ts of crowd.values()) for (const t of ts) { const r = uf.find(t); if (ts.length % 2 === 0 || ts.filter((x) => uf.find(x) === r).length > 1) no.add(r); else rim.set(r, (rim.get(r) ?? 0) + 1); }
    const patches = new Map<number, number[]>(); for (let t = 0; t < nf; t++) { const r = uf.find(t); if (rim.has(r) && !no.has(r)) (patches.get(r) ?? patches.set(r, []).get(r)!).push(t); }
    if (patches.size * nf > 5e7) break;   // (a garbled file: thousands of scraps, each looked at against all the rest)
    let best: { ts: number[]; inside: boolean; area: number } | null = null;
    for (const [r, ts] of patches) {
      let area = 0, big = 0, at: V3 = [0, 0, 0];
      for (const t of ts) {
        const [a, b, c] = [0, 1, 2].map((k): V3 => [m.V[3 * F[3 * t + k]], m.V[3 * F[3 * t + k] + 1], m.V[3 * F[3 * t + k] + 2]]), u = sub(b, a), v = sub(c, a);
        const w = hyp(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
        area += w; if (w > big) { big = w; at = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3]; }
      }
      const rest: number[] = []; for (let t = 0; t < nf; t++) if (uf.find(t) !== r) rest.push(t);
      const w = Math.abs(winding(at, m.V, F, rest));
      if (Math.abs(w - Math.round(w)) > 0.05) continue;
      const inside = Math.round(w) > 0;
      if (!best || (inside !== best.inside ? inside : area < best.area)) best = { ts, inside, area };
    }
    if (!best) break;
    const gone = new Set(best.ts), keep: number[] = []; for (let t = 0; t < nf; t++) if (!gone.has(t)) keep.push(F[3 * t], F[3 * t + 1], F[3 * t + 2]);
    if (keep.length < 12) break;
    F = Int32Array.from(keep); dropped += best.ts.length;
  }
  return dropped ? { mesh: { ...m, F }, dropped } : null;
}

/**
 * The same surface with corners of its own wherever it touches itself: bodies that meet along an edge or at a corner, a
 * part that comes back to one of its own edges. Each edge then has two triangles, one running each way, and each corner
 * one fan of them, which is what a solid is made from. null when an edge doesn't pair up so (open, or three triangles).
 */
export function apart(m: RawMesh): RawMesh | null {
  const F = m.F, nh = F.length, nv = m.V.length / 3, crowd = crowdedEdges(F);
  const next = (h: number) => (h % 3 === 2 ? h - 2 : h + 1);
  const uf = new UF(nh);   // (the corners, triangle by triangle: which are one)
  const join = (g: number, h: number) => { uf.union(g, next(h)); uf.union(next(g), h); };
  const half = new Map<number, number>();
  const key = (a: number, b: number) => a * 0x200000 + b;
  for (let h = 0; h < nh; h++) {
    const a = F[h], b = F[next(h)];
    if (crowd.size && crowd.has(ek(a, b))) continue;
    if (half.has(key(a, b))) return null;
    half.set(key(a, b), h);
  }
  for (const [, h] of half) { const g = half.get(key(F[next(h)], F[h])); if (g === undefined) return null; if (g > h) join(h, g); }
  for (const [e, ts] of crowd) {
    const pairs = ts.length % 2 ? [] : pairRound(m, ts); if (!pairs.length) return null;
    const at = (t: number) => [3 * t, 3 * t + 1, 3 * t + 2].find((h) => ek(F[h], F[next(h)]) === e)!;
    for (const [s, t] of pairs) { const g = at(s), h = at(t); if (F[g] !== F[next(h)]) return null; join(g, h); }
  }
  // one corner to each fan: the first round a corner keeps it
  const of = new Map<number, number>(), taken = new Uint8Array(nv), more: number[] = [], G = new Int32Array(nh);
  for (let h = 0; h < nh; h++) {
    const r = uf.find(h); let v = of.get(r);
    if (v === undefined) { v = F[h]; if (taken[v]) { more.push(v); v = nv + more.length - 1; } else taken[v] = 1; of.set(r, v); }
    G[h] = v;
  }
  if (!more.length) return m;
  const V = new Float64Array(3 * (nv + more.length)); V.set(m.V); more.forEach((v, i) => V.set(m.V.subarray(3 * v, 3 * v + 3), 3 * (nv + i)));
  return { V, F: G };
}

/**
 * Flaps: triangles hanging off the surface by edges three or more triangles share, with nothing else round them — a
 * quad written twice with its corners in another order, a stray facet left on a face. Every edge of such a triangle is
 * either open (no other triangle) or crowded; a triangle with any ordinary edge (shared with exactly one other) is part
 * of a surface and stays. Dropped a few rounds over (a flap of two triangles goes from the outside in). Returns the
 * mesh without them, or null when there were none.
 */
export function dropFlaps(m: RawMesh): { mesh: RawMesh; dropped: number } | null {
  let F = m.F, dropped = 0;
  for (let pass = 0; pass < 4; pass++) {
    const nf = F.length / 3, count = new Map<number, number>();
    for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) { const e = ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]); count.set(e, (count.get(e) ?? 0) + 1); }
    const keep: number[] = [];
    let gone = 0;
    for (let t = 0; t < nf; t++) {
      let open = 0, crowded = 0;
      for (let k = 0; k < 3; k++) { const n = count.get(ek(F[3 * t + k], F[3 * t + ((k + 1) % 3)]))!; if (n === 1) open++; else if (n >= 3) crowded++; }
      if (crowded >= 1 && open >= 1 && open + crowded === 3) gone++;
      else keep.push(t);
    }
    if (!gone) break;
    const G = new Int32Array(3 * keep.length);
    keep.forEach((t, i) => { G[3 * i] = F[3 * t]; G[3 * i + 1] = F[3 * t + 1]; G[3 * i + 2] = F[3 * t + 2]; });
    F = G; dropped += gone;
  }
  return dropped ? { mesh: { ...m, F }, dropped } : null;
}

/**
 * Close the cracks that are T-junctions: an open edge with open-edge corners of the other side lying along it (one
 * long edge against several short ones — CAD exporters that mesh each face on its own write these, and a 3MF in
 * rounded numbers leaves its seams so). Each such edge's triangle is split at those corners, so the two sides share
 * edges and the crack is gone, with no triangle added over it. Filled as a gap instead, the crack round a whole face
 * got a second copy of the face laid over it (the feature block's top, v0.25: twice its area, and no face made).
 * Returns the mesh with the edges split, or null when nothing was split.
 */
export function fixTJunctions(m: RawMesh, scale: number): { mesh: RawMesh; splits: number } | null {
  let F = Array.from(m.F);
  const V = m.V;
  // (a corner on an edge is on it to rounding: a few millionths of the part, and never more than a ten-thousandth of
  // the edge — so a file of garbled numbers can't have every corner "on" every edge)
  const epsOf = (L: number) => Math.max(1e-9, Math.min(scale * 2e-6, 1e-4 * L));
  let splits = 0, budget = -1;
  for (let pass = 0; pass < 6; pass++) {
    const nt = F.length / 3;
    const uses = new Map<number, number>();
    const K = 0x200000;
    const ukey = (a: number, b: number) => (a < b ? a * K + b : b * K + a);
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) { const e = ukey(F[3 * t + k], F[3 * t + (k + 1) % 3]); uses.set(e, (uses.get(e) ?? 0) + 1); }
    const open: [number, number][] = [];   // (triangle, which edge)
    const bv = new Set<number>();
    for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
      const a = F[3 * t + k], b = F[3 * t + (k + 1) % 3];
      if (uses.get(ukey(a, b)) === 1) { open.push([t, k]); bv.add(a); bv.add(b); }
    }
    if (!open.length || open.length * bv.size > 4e7) break;
    // (each corner of the crack goes into an edge once: more splits than that is no T-junction — leave it to the gaps)
    if (budget < 0) budget = 2 * bv.size;
    const cand = [...bv];
    // (each triangle split along one of its edges a pass: the pieces are looked at again next pass)
    const done = new Set<number>();
    const add: number[] = [], drop = new Set<number>();
    for (const [t, k] of open) {
      if (done.has(t)) continue;
      const a = F[3 * t + k], b = F[3 * t + (k + 1) % 3], c = F[3 * t + (k + 2) % 3];
      const ax = V[3 * a], ay = V[3 * a + 1], az = V[3 * a + 2];
      const dx = V[3 * b] - ax, dy = V[3 * b + 1] - ay, dz = V[3 * b + 2] - az, L2 = dx * dx + dy * dy + dz * dz;
      if (!(L2 > 0)) continue;
      const eps = epsOf(Math.sqrt(L2));
      const on: [number, number][] = [];
      for (const v of cand) {
        if (v === a || v === b || v === c) continue;
        const px = V[3 * v] - ax, py = V[3 * v + 1] - ay, pz = V[3 * v + 2] - az;
        const s = (px * dx + py * dy + pz * dz) / L2;
        if (!(s > 1e-6 && s < 1 - 1e-6)) continue;
        const ex = px - s * dx, ey = py - s * dy, ez = pz - s * dz;
        if (ex * ex + ey * ey + ez * ez <= eps * eps) on.push([s, v]);
      }
      if (!on.length) continue;
      on.sort((x, y) => x[0] - y[0]);
      const chain = [a, ...on.map((x) => x[1]), b];
      for (let i = 0; i + 1 < chain.length; i++) add.push(chain[i], chain[i + 1], c);
      drop.add(t); done.add(t);
      splits += on.length;
      if (splits > budget) return null;
    }
    if (!drop.size) break;
    // (not pushed in one spread: a big mesh's triangles are more arguments than a call can take — found by fuzzing)
    const keep: number[] = [];
    for (let t = 0; t < nt; t++) if (!drop.has(t)) keep.push(F[3 * t], F[3 * t + 1], F[3 * t + 2]);
    for (const x of add) keep.push(x);
    F = keep;
  }
  return splits ? { mesh: { V, F: Int32Array.from(F) }, splits } : null;
}

/** are these numbers cut to six digits, as OpenSCAD's text files have them (16.1234, 161.234)? They're off by up to half the last one then */
function sixDigits(V: ArrayLike<number>): boolean {
  let n = 0; for (let i = 0; i < V.length; i++) { const x = Math.abs(V[i]); if (!(x >= 10)) continue; const y = x * 10 ** (5 - Math.floor(Math.log10(x))), r = Math.round(y); if (Math.abs(y - r) > 1e-3) return false; if (r % 100) n++; }
  return n >= 12;
}
/**
 * The mesh without the corners that lie along a straight edge between two flat facets, or groups of them: a rim's chord with a corner in its middle,
 * where the exporter (or the repair of a crack) cut one side finer than the other. They aren't on the round face the rim is part of, as every
 * other corner is: a plain hole came back with three flat sides for them until v0.28. Nothing moves: what goes was on the line already, to the
 * rounding of the file's numbers. null when there were none.
 */
export function dropMidpoints(m: RawMesh): { mesh: RawMesh; dropped: number } | null {
  const V = m.V; let F = m.F, far = 0; for (let i = 0; i < V.length; i++) far = Math.max(far, Math.abs(V[i]));
  const eps = Math.max(1e-7 + 2e-7 * far, sixDigits(V) ? 10 ** (Math.floor(Math.log10(far)) - 5) : 0); let dropped = 0;
  for (let pass = 0; pass < 6; pass++) {
    const nv = V.length / 3, nf = F.length / 3, first = new Int32Array(nv + 1);
    for (let i = 0; i < F.length; i++) first[F[i] + 1]++;
    for (let v = 0; v < nv; v++) first[v + 1] += first[v];
    const list = new Int32Array(F.length), fill = first.slice(0, nv); for (let i = 0; i < F.length; i++) list[fill[F[i]]++] = (i / 3) | 0;
    const touched = new Uint8Array(nv), dead = new Uint8Array(nf); let now = 0; const G = F.slice();
    const normal = (a: number, b: number, c: number): [number, number, number] => {
      const ux = V[3 * b] - V[3 * a], uy = V[3 * b + 1] - V[3 * a + 1], uz = V[3 * b + 2] - V[3 * a + 2], wx = V[3 * c] - V[3 * a], wy = V[3 * c + 1] - V[3 * a + 1], wz = V[3 * c + 2] - V[3 * a + 2];
      return [uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx];
    };
    for (let v = 0; v < nv; v++) {
      const n = first[v + 1] - first[v]; if (n < 3 || n > 64 || touched[v]) continue;
      // the ring round it, in order: next.get(x) comes after x
      const star: [number, number, number][] = [], next = new Map<number, number>(); let ok = true;
      for (let i = first[v]; i < first[v + 1]; i++) { const t = list[i], k = F[3 * t] === v ? 0 : F[3 * t + 1] === v ? 1 : 2, a = F[3 * t + ((k + 1) % 3)], b = F[3 * t + ((k + 2) % 3)]; if (next.has(a) || touched[a]) ok = false; next.set(a, b); star.push([t, a, b]); }
      if (!ok || next.size !== n) continue;
      const ring: number[] = [star[0][1]]; for (let x = next.get(ring[0]); x !== undefined && x !== ring[0] && ring.length <= n; x = next.get(x)) ring.push(x);
      if (ring.length !== n || next.get(ring[n - 1]) !== ring[0]) continue;
      // two of its neighbours with it on the straight line between them…
      const P = (x: number): V3 => [V[3 * x], V[3 * x + 1], V[3 * x + 2]], o = P(v); let done = false;
      for (let i = 0; i < n && !done; i++) for (let j = i + 2; j < n && !done; j++) {
        if (i === 0 && j === n - 1) continue;
        const a = P(ring[i]), b = P(ring[j]), d = sub(b, a), e = sub(o, a), L2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], s = (e[0] * d[0] + e[1] * d[1] + e[2] * d[2]) / (L2 || 1); if (!(s > 1e-6 && s < 1 - 1e-6) || hyp(...addScaled(e, d, -s)) > eps) continue;
        // …everything round it either side of that line in one plane…
        const side = (from: number, to: number) => { const pts: number[] = []; for (let q = from; ; q = (q + 1) % n) { pts.push(ring[q]); if (q === to) break; } return pts; };
        const flat = (pts: number[]) => { let best: V3 = [0, 0, 0], l = 0; for (let q = 1; q + 1 < pts.length; q++) { const x = normal(pts[0], pts[q], pts[q + 1]), h = hyp(...x); if (h > l) { l = h; best = x; } } return l > 0 && pts.every((x) => Math.abs((V[3 * x] - o[0]) * best[0] + (V[3 * x + 1] - o[1]) * best[1] + (V[3 * x + 2] - o[2]) * best[2]) <= eps * l) ? best : null; };
        const A = side(i, j), B = side(j, i), nA = flat(A), nB = flat(B); if (!nA || !nB) continue;
        // …so either side is a fan again without it, from whichever end sees all of it
        const fan = (pts: number[], nn: V3): number[] | null => { for (const turn of [pts, [...pts.slice(1), pts[0]]]) { const out: number[] = []; let good = true; const c = turn === pts ? pts[0] : pts[pts.length - 1], rest = turn === pts ? pts.slice(1) : pts.slice(0, -1);
          for (let q = 0; q + 1 < rest.length; q++) { const x = normal(c, rest[q], rest[q + 1]); if (!(x[0] * nn[0] + x[1] * nn[1] + x[2] * nn[2] > 1e-9 * hyp(...nn) * hyp(...nn))) { good = false; break; } out.push(c, rest[q], rest[q + 1]); } if (good) return out; } return null; };
        const fa = fan(A, nA), fb = fan(B, nB); if (!fa || !fb) continue;
        // (no edge that's there already on the far side of its neighbours: a fold, not a face)
        const apart = (tris: number[], pts: number[]) => { for (let q = 0; q < tris.length; q += 3) for (let k = 0; k < 3; k++) { const x = tris[q + k], y = tris[q + ((k + 1) % 3)], ix = pts.indexOf(x), iy = pts.indexOf(y); if (Math.abs(ix - iy) === 1) continue; for (let z = first[x]; z < first[x + 1]; z++) { const t = list[z]; if (dead[t] || F[3 * t] === v || F[3 * t + 1] === v || F[3 * t + 2] === v) continue; if (F[3 * t] === y || F[3 * t + 1] === y || F[3 * t + 2] === y) return false; } } return true; };
        if (!apart(fa, A) || !apart(fb, B)) continue;
        const tris = [...fa, ...fb]; if (tris.length !== 3 * (n - 2)) continue;
        star.forEach(([t], q) => { if (3 * q < tris.length) { G[3 * t] = tris[3 * q]; G[3 * t + 1] = tris[3 * q + 1]; G[3 * t + 2] = tris[3 * q + 2]; } else dead[t] = 1; });
        touched[v] = 1; for (const x of ring) touched[x] = 1; now++; done = true;
      }
    }
    if (!now) break; dropped += now;
    const keep: number[] = []; for (let t = 0; t < nf; t++) if (!dead[t]) keep.push(G[3 * t], G[3 * t + 1], G[3 * t + 2]); F = Int32Array.from(keep);
  }
  return dropped ? { mesh: { V, F }, dropped } : null;
}

/**
 * Fill every boundary loop with a patch that follows the surrounding surface (a few rings shrinking to a centre,
 * projected onto the primitive that fits the faces around the gap). Returns the closed mesh, or null if it had no gaps.
 */
export function closeGaps(topo: Topo, tol: number): { mesh: RawMesh; filled: number } | null {
  const F = topo.F;
  const loops = boundaryLoops(F);
  if (!loops.length) return null;
  const V: number[] = Array.from(topo.V);
  const outF: number[] = Array.from(F);
  const vf = new Map<number, number[]>();
  for (let t = 0; t < topo.nf; t++) for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; const l = vf.get(v); if (l) l.push(t); else vf.set(v, [t]); }
  let filled = 0, sides: Set<number> | undefined;
  for (const loop of loops) {
    const n = loop.length;
    if (n > 2000) continue; // a whole missing side: not a gap we can guess
    // a missing triangle or two is put back as just that: rings round a three-corner hole made nine triangles of one,
    // and a file missing a few thousand came out five times its size (found by fuzzing)
    // (from a corner none of whose new sides is a side of the mesh already — four triangles would meet on it; from a new
    // point in the middle when there's none)
    if (n <= 5) {
      sides ??= new Set(Array.from(F, (a, h) => ek(a, F[h % 3 === 2 ? h - 2 : h + 1])));
      const from = [0, 1, 2, 3, 4].slice(0, n === 3 ? 1 : n).find((i) => { for (let k = 2; k + 1 < n; k++) if (sides!.has(ek(loop[i], loop[(i + k) % n]))) return false; return true; });
      if (from !== undefined) {
        for (let k = 1; k + 1 < n; k++) { const b = loop[(from + k + 1) % n], c = loop[(from + k) % n]; outF.push(loop[from], b, c); sides.add(ek(loop[from], b)); }
        filled++;
        continue;
      }
    }
    const ring = new Set<number>();
    for (const v of loop) for (const t of vf.get(v) ?? []) ring.add(t);
    const ring2 = new Set(ring);
    for (const t of ring) for (let k = 0; k < 3; k++) for (const u of vf.get(F[3 * t + k]) ?? []) ring2.add(u);
    let model: fit.Model | null = null;
    if (ring2.size >= 4) {
      const d = topo.regionData([...ring2]);
      model = fit.bestFit(d.V, d.C, d.N, Math.max(tol * 3, 0.05), (40 * Math.PI) / 180);
    }
    const P = loop.map((v) => topo.vertex(v));
    const c: V3 = [0, 0, 0];
    for (const p of P) { c[0] += p[0] / n; c[1] += p[1] / n; c[2] += p[2] / n; }
    // (rings to follow the surface round a big gap; a small one is a fan round its middle)
    const K = n < 12 ? 0 : Math.max(1, Math.min(8, Math.floor(n / 6)));
    const rings: number[][] = [loop];
    for (let k = 1; k <= K; k++) {
      const s = 1 - k / (K + 1);
      const idx: number[] = [];
      for (const p of P) {
        let q = addScaled(c, sub(p, c), s);
        if (model) q = fit.project(model, q);
        idx.push(V.length / 3); V.push(...q);
      }
      rings.push(idx);
    }
    const cen = model ? fit.project(model, c) : c;
    const ci = V.length / 3; V.push(...cen);
    for (let k = 0; k < rings.length - 1; k++) {
      const A = rings[k], B = rings[k + 1];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        // the loop runs along boundary half-edges a→b; the patch must hold b→a
        outF.push(A[j], A[i], B[i], A[j], B[i], B[j]);
      }
    }
    const last = rings[rings.length - 1];
    for (let i = 0; i < n; i++) outF.push(last[(i + 1) % n], last[i], ci);
    filled++;
  }
  if (!filled) return null;
  return { mesh: { V: Float64Array.from(V), F: Int32Array.from(outF) }, filled };
}

/** generalised winding number of a point w.r.t. a triangle set */
function winding(p: V3, V: Float64Array, F: Int32Array, tris: number[]): number {
  let s = 0;
  for (const t of tris) {
    const a = sub([V[3 * F[3 * t]], V[3 * F[3 * t] + 1], V[3 * F[3 * t] + 2]], p);
    const b = sub([V[3 * F[3 * t + 1]], V[3 * F[3 * t + 1] + 1], V[3 * F[3 * t + 1] + 2]], p);
    const c = sub([V[3 * F[3 * t + 2]], V[3 * F[3 * t + 2] + 1], V[3 * F[3 * t + 2] + 2]], p);
    const la = hyp(...a), lb = hyp(...b), lc = hyp(...c);
    const det = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    const den = la * lb * lc + (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) * lc + (b[0] * c[0] + b[1] * c[1] + b[2] * c[2]) * la + (c[0] * a[0] + c[1] * a[1] + c[2] * a[2]) * lb;
    s += 2 * Math.atan2(det, den);
  }
  return s / (4 * Math.PI);
}

export interface BodyInfo { tris: number[][]; volume: number[]; area: number[]; cavityOf: Map<number, number>; slivers: Set<number> }

/** mesh pieces: their volume and area, which ones are cavities inside another, and which are paper-thin leftovers */
export function bodies(topo: Topo, tol: number): BodyInfo {
  const n = topo.nBodies;
  const tris: number[][] = Array.from({ length: n }, () => []);
  for (let t = 0; t < topo.nf; t++) tris[topo.body[t]].push(t);
  const vol = tris.map((ts) => volume(topo.V, topo.F, ts));
  const area = tris.map((ts) => topo.area(ts));
  const slivers = new Set<number>();
  for (let b = 0; b < n; b++) if (area[b] > 0 && (2 * Math.abs(vol[b])) / area[b] < Math.max(tol, 0.01)) slivers.add(b);
  const cavityOf = new Map<number, number>();
  if (n >= 2) {
    const box = tris.map((ts) => {
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (const v of topo.verts(ts)) for (let k = 0; k < 3; k++) { const x = topo.V[3 * v + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
      return { lo, hi, size: (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]) };
    });
    const order = [...Array(n).keys()].sort((a, b) => box[b].size - box[a].size);
    for (let b = 0; b < n; b++) {
      if (slivers.has(b)) continue;
      let best = -1;
      for (const o of order) {
        if (o === b || slivers.has(o)) continue;
        const inside = [0, 1, 2].every((k) => box[o].lo[k] <= box[b].lo[k] + 1e-9 && box[o].hi[k] >= box[b].hi[k] - 1e-9);
        if (!inside) continue;
        const sample = tris[b].filter((_, i) => i % Math.max(1, Math.floor(tris[b].length / 5)) === 0).slice(0, 5);
        const ok = sample.every((t) => Math.abs(winding([topo.TC[3 * t], topo.TC[3 * t + 1], topo.TC[3 * t + 2]], topo.V, topo.F, tris[o])) > 0.5);
        if (ok && (best < 0 || box[o].size < box[best].size)) best = o;
      }
      if (best >= 0) cavityOf.set(b, best);
    }
  }
  return { tris, volume: vol, area, cavityOf, slivers };
}

/** orient every piece outward: solids positive, cavities (pieces inside another) negative */
export function orientPieces(m: RawMesh, topo: Topo, info: BodyInfo): boolean {
  let flipped = false;
  for (let b = 0; b < info.tris.length; b++) {
    // a cavity inside a solid is the solid's inner wall: its facets face into the hole (negative volume)
    let depth = 0; for (let x = b; info.cavityOf.has(x) && depth < 20; x = info.cavityOf.get(x)!) depth++;
    const wantPositive = depth % 2 === 0;
    if ((info.volume[b] > 0) !== wantPositive && Math.abs(info.volume[b]) > 0) {
      for (const t of info.tris[b]) { const x = m.F[3 * t + 1]; m.F[3 * t + 1] = m.F[3 * t + 2]; m.F[3 * t + 2] = x; }
      info.volume[b] = -info.volume[b];
      flipped = true;
    }
  }
  void topo;
  return flipped;
}
