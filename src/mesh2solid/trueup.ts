// Faces that all but meet, made to meet. Each face found on a mesh is fitted by itself, to corners a file rounds to three
// or four decimals, so four that share a corner in the part miss one another there by as much, and a round is a hair off
// the wall it runs into. The solid made of them had edges a few thousandths off the faces beside them, which a round or a
// shell put on it later stumbles over: the upright corners of a plate that sat a degree askew in its file couldn't be
// rounded, up to v0.27. Here every face moves and leans by as little as will do, the small ones more than the big ones,
// none further than the tolerance it was found with. What runs the same way goes on doing so (flat sides stay parallel,
// a rod upright on what it stands on), and what lies along x, y or z stays there.
import { type Model, distanceP, normalAt, projectMulti, smoothAt } from "./fit";
import { type V3, addScaled, cross, dot, len, perpBasis, scale, sub, unit } from "./la";

/** a corner of the part: where it is on the mesh, and the faces that meet there */
export interface Met { at: V3; faces: number[] }
/** a face as it was found: its middle, how big it is, and how far across */
export interface Extent { c: V3; area: number; across: number }
/** two faces side by side: places along where they meet, and how long that is */
export interface Beside { faces: [number, number]; at: V3[]; long: number }
interface Row { on: Map<number, number>; b: number; /** which of the things asked it belongs to */ of?: string }

const wayOf = (m: Model): V3 | null => (m.type === "plane" ? m.normal : m.type === "sphere" ? null : m.axis);
const placeOf = (m: Model): V3 => (m.type === "plane" || m.type === "cylinder" || m.type === "thread" ? m.origin : m.type === "cone" ? m.apex : m.center);
const offLine = (p: V3, o: V3, a: V3): V3 => { const w = sub(p, o); return sub(w, scale(a, dot(w, a))); };

/**
 * The faces, moved to meet (only those that changed). `met`: the part's corners; `pairs`: faces side by side; `sizes`: each
 * one as found; `tol`: how far one may go; `fits`: is it still the face it was?
 */
export function trueUp(faces: Map<number, Model>, met: Met[], pairs: Beside[], sizes: Map<number, Extent>, tol: number, fits: (r: number, m: Model) => boolean): Map<number, Model> {
  const ids = [...faces.keys()].filter((r) => sizes.has(r) && faces.get(r)!.type !== "thread"), has = new Set(ids), none = new Map<number, Model>(), beside = pairs.filter(({ faces: [a, b] }) => has.has(a) && has.has(b));
  // ---- what can move. Ways first, each once for all that go that way
  let n = 0; const heavy: number[] = [], put = (k: number, r: number) => { heavy[k] = (heavy[k] ?? 0) + sizes.get(r)!.area; };
  interface Way { d: V3; i: number; u: V3; v: V3; reach: number } const ways: Way[] = [], way = new Map<number, Way>(), nearby = new Map<number, number[]>();
  for (const { faces: [a, b] } of beside) { (nearby.get(a) ?? nearby.set(a, []).get(a)!).push(b); (nearby.get(b) ?? nearby.set(b, []).get(b)!).push(a); }
  const flats = (r: number) => (nearby.get(r) ?? []).filter((q) => faces.get(q)!.type === "plane");
  /** a round side that runs along where two flat ones beside it meet, or level with one, goes on doing so */
  const along = new Map<number, [number, number] | [number]>(), none3: V3 = [0, 0, 0], close = 0.25 * tol, turned = new Set<number>();
  // (what's all but level with a bigger face, or with x, y or z, is made level with it: over all of its size that is a quarter of what the tolerance is)
  for (const d of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]) ways.push({ d, i: -1, u: none3, v: none3, reach: 0 });
  for (const r of [...ids].sort((a, b) => Number(faces.get(b)!.type === "plane") - Number(faces.get(a)!.type === "plane") || sizes.get(b)!.area - sizes.get(a)!.area)) {
    const m = faces.get(r)!, d = wayOf(m); if (!d) continue; const far = Math.max(sizes.get(r)!.across, 0.1); let w: Way | undefined, least = Math.min(2e-3, close / far); for (const x of ways) { const a = len(cross(x.d, d)); if (a <= least) { least = a; w = x; } } if (w && least > 1e-13) turned.add(r);
    if (!w) {
      w = { d, i: -1, u: none3, v: none3, reach: 0 };
      { const level = m.type === "plane" ? [] : flats(r).filter((q) => Math.abs(dot(wayOf(faces.get(q)!)!, d)) < 1e-10); let best: [number, number] | null = null, most = 0.1; for (const a of level) for (const b of level) { const k = a < b ? len(cross(wayOf(faces.get(a)!)!, wayOf(faces.get(b)!)!)) : 0; if (k > most) { most = k; best = [a, b]; } } if (best) along.set(r, best); else { if (level.length) along.set(r, [level[0]]); [w.u, w.v] = perpBasis(d); w.i = n; n += 2; } }
      ways.push(w);
    }
    way.set(r, w); if (w.i >= 0) { w.reach = Math.max(w.reach, sizes.get(r)!.across, 1e-6); put(w.i, r); put(w.i + 1, r); }
  }
  // then places: a flat face out along its normal, an axis sideways with all that's on it, a ball any way, and a rod's size
  const same = <T>(list: Map<string, T[]>, k: string, is: (x: T) => boolean, make: () => T): T => { const l = list.get(k) ?? list.set(k, []).get(k)!; let x = l.find(is); if (!x) l.push((x = make())); return x; };
  interface Place { i: number; o: V3; dirs: V3[] } const place = new Map<number, Place>(), size = new Map<number, number>(), at0 = new Map<string, Place[]>(), sizesOf = new Map<string, { q: number[]; i: number }[]>();
  /** what else there is to a round face: how big, how steep, how far along its axis */
  const shape = (m: Model): number[] => (m.type === "cylinder" || m.type === "sphere" ? [m.radius] : m.type === "cone" ? [0, m.angle] : m.type === "torus" ? [0, m.major, m.minor] : []);
  /** the point a face turns about: its middle, or what's level with it on its axis */
  const pivots = new Map<number, V3>(), pivot = (r: number): V3 => { let p = pivots.get(r); if (!p) { const m = faces.get(r)!, o = placeOf(m), c = sizes.get(r)!.c, d = wayOf(m); pivots.set(r, (p = m.type === "plane" ? sub(c, scale(m.normal, dot(sub(c, o), m.normal))) : m.type === "cylinder" ? addScaled(o, d!, dot(sub(c, o), d!)) : o)); } return p; };
  for (const r of [...ids].sort((a, b) => sizes.get(b)!.area - sizes.get(a)!.area)) {
    const m = faces.get(r)!, o = pivot(r), d = wayOf(m), w = way.get(r), wi = w ? ways.indexOf(w) : -1;
    const p = m.type === "plane" ? same(at0, `f${wi}`, (x) => { const k = Math.abs(dot(sub(x.o, o), w!.d)); if (k < close && k > 1e-12) turned.add(r); return k < close; }, () => ({ i: (n += 1) - 1, o, dirs: [w!.d] })) : !d ? { i: (n += 3) - 3, o, dirs: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[] }
      : same(at0, `a${wi}`, (x) => { const k = len(offLine(o, x.o, w!.d)); if (k < close && k > 1e-12) turned.add(r); return k < close; }, () => ({ i: (n += 2) - 2, o, dirs: perpBasis(d) }));
    place.set(r, p); p.dirs.forEach((_, k) => put(p.i + k, r));
    // (two on one axis and as big as one another are one, all but cones and rings, which can sit anywhere along it)
    const q = shape(m); if (q.length) { const s = same(sizesOf, m.type === "cylinder" ? `${p.i}` : `${m.type} ${p.i} ${r}`, (x) => x.q.every((v, k) => Math.abs(v - q[k]) < 1e-9), () => ({ q, i: (n += q.length) - q.length })); size.set(r, s.i); q.forEach((_, k) => put(s.i + k, r)); }
  }
  if (!n) return none;
  // (a big face knows its place better than a small one)
  const give = Array.from({ length: n }, (_, i) => 1 / ((heavy[i] ?? 0) + 1e-3)), most = Math.max(...give), W = give.map((g) => g / most);
  /** which way a face goes with everything moved by `x`, and all of it */
  const wayAt = (r: number, x: ArrayLike<number>): V3 => {
    const w = way.get(r)!, m = faces.get(r)!, d = wayOf(m)!, a = along.get(r); if (a?.length === 2) { const c = cross(wayAt(a[0], x), wayAt(a[1], x)); return scale(c, (dot(c, d) < 0 ? -1 : 1) / len(c)); }
    const k = dot(w.d, d) < 0 ? -1 : 1, t = w.i < 0 ? w.d : addScaled(addScaled(w.d, w.u, x[w.i] / w.reach), w.v, x[w.i + 1] / w.reach); let out = w.i < 0 ? scale(t, k) : scale(unit(t), k);
    if (a?.length === 1) { const q = wayAt(a[0], x); out = unit(addScaled(out, q, -dot(out, q))); } return out;
  };
  const at = (r: number, x: ArrayLike<number>): Model => {
    const m = faces.get(r)!, p = place.get(r)!; let o = pivot(r); p.dirs.forEach((d, k) => { o = addScaled(o, d, x[p.i + k]); });
    // (what's on another's axis turns with it, about the other's place)
    const z = size.get(r)!; if (m.type === "sphere") return { ...m, center: o, radius: m.radius + x[z] }; const d = wayAt(r, x); if (m.type === "plane") { const q = p.o === pivot(r) ? o : addScaled(p.o, p.dirs[0], x[p.i]); return { ...m, origin: q, normal: d }; }
    const h = dot(sub(pivot(r), p.o), wayOf(m)!); if (Math.abs(h) > 1e-9) { let q = p.o; p.dirs.forEach((e, k) => { q = addScaled(q, e, x[p.i + k]); }); o = addScaled(q, d, h); }
    if (m.type === "cylinder") return { ...m, origin: o, axis: d, radius: m.radius + x[z] }; o = addScaled(o, d, x[z]);
    return m.type === "cone" ? { ...m, apex: o, axis: d, angle: m.angle + x[z + 1] / Math.max(sizes.get(r)!.across, 1e-6) } : { ...m, center: o, axis: d, major: (m as any).major + x[z + 1], minor: (m as any).minor + x[z + 2] } as Model;
  };
  const on = new Map<number, number[]>(), onOf = (r: number): number[] => { let l = on.get(r); if (l) return l; const s = new Set<number>(), p = place.get(r)!, w = way.get(r); p.dirs.forEach((_, k) => s.add(p.i + k)); if (w && w.i >= 0) { s.add(w.i); s.add(w.i + 1); } if (size.has(r)) shape(faces.get(r)!).forEach((_, k) => s.add(size.get(r)! + k)); for (const q of along.get(r) ?? []) { const v = way.get(q)!; if (v.i >= 0) { s.add(v.i); s.add(v.i + 1); } } l = [...s]; on.set(r, l); return l; };
  const barred = new Set<string>(), alone = (r: number) => faces.get(r)!.type === "cone" || faces.get(r)!.type === "torus";
  const one = (q: number, r: number) => q === r || (!alone(r) && !alone(q) && place.get(q) === place.get(r) && way.get(q) === way.get(r) && size.get(q) === size.get(r));
  /** pairs that run into one another smoothly, with how wide the narrower one is (what a lean of one to the other comes to in millimetres) */
  const smooth = new Map<string, number>(), id2 = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
  /**
   * What it takes for some faces to come out as `f` says at a place that's free to move: `f`'s ways of changing that don't
   * depend on where the place is, each as how it goes with what moves the faces, and what's wanted.
   */
  const asks = (rs: number[], x: Float64Array, f: (ms: Model[], p: V3) => number[], p: V3, most: number): Row[] | null => {
    const now = rs.map((r) => at(r, x)), f0 = f(now, p); if (f0.some((v) => !(Math.abs(v) <= most))) return null; if (Math.max(...f0.map(Math.abs)) < 1e-11 && f0.length <= 3) return [];
    const h = 1e-5, Q: number[][] = [], less = (v: number[]) => { for (let i = 0; i < 2; i++) for (const q of Q) { const d = v.reduce((s, y, j) => s + y * q[j], 0); v = v.map((y, j) => y - d * q[j]); } return v; };
    for (const k of [0, 1, 2]) { const a: V3 = [...p], b: V3 = [...p]; a[k] += h; b[k] -= h; const u = f(now, a), w = f(now, b), v = less(u.map((y, i) => (y - w[i]) / (2 * h))), l = Math.hypot(...v); if (l > 1e-3) Q.push(v.map((y) => y / l)); }
    const rank = Q.length; for (let i = 0; i < f0.length && Q.length < f0.length; i++) { const v = less(f0.map((_, j) => (i === j ? 1 : 0))), l = Math.hypot(...v); if (l > 0.05) Q.push(v.map((y) => y / l)); }
    const slope = new Map<number, number[]>(); for (const i of new Set(rs.flatMap(onOf))) { const was = x[i]; x[i] = was + h; const u = f(rs.map((r) => at(r, x)), p); x[i] = was - h; const w = f(rs.map((r) => at(r, x)), p); x[i] = was; slope.set(i, u.map((y, k) => (y - w[k]) / (2 * h))); }
    const rows: Row[] = []; for (const z of Q.slice(rank)) { const on = new Map<number, number>(); for (const [i, v] of slope) { const k = v.reduce((s, y, j) => s + y * z[j], 0); if (Math.abs(k) > 1e-9) on.set(i, k); } let much = 0; for (const k of on.values()) much += k * k; if (much > 0.0025) rows.push({ on, b: -z.reduce((s, y, j) => s + y * f0[j], 0) }); } return rows;
  };
  const lean = (a: Model, b: Model, p: V3, wide: number) => scale(cross(normalAt(a, p), normalAt(b, p)), wide);
  /** the place that's nearest to all of `f` being nothing */
  const best = (f: (p: V3) => number[], p0: V3): V3 => {
    let p = p0; for (let it = 0; it < 12; it++) {
      const h = 1e-6, f0 = f(p), J = [0, 1, 2].map((k) => { const a: V3 = [...p], b: V3 = [...p]; a[k] += h; b[k] -= h; const u = f(a), w = f(b); return u.map((y, i) => (y - w[i]) / (2 * h)); }), g = J.map((c) => c.reduce((s, v, i) => s + v * f0[i], 0)), M = J.map((c) => J.map((e) => c.reduce((s, v, i) => s + v * e[i], 0))), tr = M[0][0] + M[1][1] + M[2][2]; for (let i = 0; i < 3; i++) M[i][i] += 1e-9 * tr + 1e-30;
      const det = dot(M[0] as V3, cross(M[1], M[2])); if (!(Math.abs(det) > 1e-300)) break; const d: V3 = [dot(g, cross(M[1], M[2])) / det, dot(g, cross(M[2], M[0])) / det, dot(g, cross(M[0], M[1])) / det]; if (!d.every(Number.isFinite) || len(d) > 1) break; p = sub(p, d); if (len(d) < 1e-12) break;
    } return p;
  };
  const rowsOf = (x: Float64Array, /** only these */ live?: Set<string>): Row[] => {
    const rows: Row[] = [], now = new Map(ids.map((r) => [r, at(r, x)])); smooth.clear();
    // where one runs into the next smoothly, they touch
    beside.forEach(({ faces: [r, q], at: ps, long }, pi) => {
      if (barred.has(`t${pi}`) || (live && !live.has(`t${pi}`)) || one(r, q)) return; const a = now.get(r)!, b = now.get(q)!; if (a.type === "plane" && b.type === "plane") return; if (!ps.every((p) => smoothAt(a, b, p))) return;
      const wide = Math.min(sizes.get(r)!.area, sizes.get(q)!.area) / Math.max(long, 1e-6) / 2, f = (ms: Model[], p: V3) => [distanceP(ms[0], p), distanceP(ms[1], p), ...lean(ms[0], ms[1], p, wide)]; const mine: Row[] = [];
      for (const p0 of ps) { const l = asks([r, q], x, f, best((p) => f([a, b], p), p0), 2 * tol); if (!l) { barred.add(`t${pi}`); return; } mine.push(...l); }
      for (const w of mine) w.of = `t${pi}`; rows.push(...mine); smooth.set(id2(r, q), wide);
    });
    met.forEach((c, ci) => {
      if (barred.has(`c${ci}`) || (live && !live.has(`c${ci}`)) || c.faces.some((r) => !has.has(r))) return;
      // (each once: a flat face in two parts is one)
      const fs: number[] = []; for (const r of c.faces) if (!fs.some((q) => one(q, r))) fs.push(r); if (fs.length < 3) return;
      const ms = fs.map((r) => now.get(r)!), on: [number, number, number][] = []; let not = false;
      fs.forEach((r, i) => fs.slice(0, i).forEach((q, j) => { if (!smoothAt(ms[i], ms[j], c.at)) return; const w = smooth.get(id2(r, q)); if (w === undefined) not = true; else on.push([i, j, w]); })); if (not) return;
      const f = (l: Model[], p: V3) => [...l.map((m) => distanceP(m, p)), ...on.flatMap(([i, j, w]) => lean(l[i], l[j], p, w))], p = best((q) => f(ms, q), projectMulti(ms, c.at).every(Number.isFinite) ? projectMulti(ms, c.at) : c.at);
      const l = asks(fs, x, f, p, 3 * tol); if (!l) { barred.add(`c${ci}`); return; } if (fs.length === 3 && !on.length && l.every((r) => Math.abs(r.b) < 1e-9)) return; for (const w of l) w.of = `c${ci}`; rows.push(...l);
    });
    // a round side stands square on the flat one it ends at
    beside.forEach(({ faces: [r, q] }, pi) => {
      if (barred.has(`s${pi}`) || (live && !live.has(`s${pi}`))) return; const i = wayOf(now.get(r)!) && now.get(r)!.type !== "plane" ? r : q, j = i === r ? q : r, a = wayOf(now.get(i)!), p = now.get(j)!; if (!a || now.get(i)!.type === "plane" || p.type !== "plane" || way.get(i) === way.get(j)) return;
      const away = len(cross(a, p.normal)); if (!(away < 0.006) || away < 1e-13) return; const wide = Math.min(sizes.get(i)!.across, sizes.get(j)!.across); if (away * wide > 2 * tol) return;
      const l = asks([i, j], x, (ms) => scale(cross(wayOf(ms[0])!, (ms[1] as any).normal), wide), [0, 0, 0], 3 * tol); if (l) { for (const w of l) w.of = `s${pi}`; rows.push(...l); }
    });
    return rows;
  };
  const dbg = (globalThis as any).BREPDBG, T0 = performance.now(), first = rowsOf(new Float64Array(n)), was = first.reduce((m, r) => Math.max(m, Math.abs(r.b)), 0); const T1 = performance.now(); if (was < 1e-9 && !turned.size) return none;
  /** what's asked that pulls hardest gives way: one that can't be had (faces that only looked as if they were meant to touch) drags everything round it along */
  const giveWay = (rows: Row[], pull: Float64Array, only?: (r: Row) => boolean) => { let top = 0; rows.forEach((r, i) => { if (!only || only(r)) top = Math.max(top, pull[i]); }); if (!(top > 0)) return false; rows.forEach((r, i) => { if (pull[i] >= 0.2 * top && (!only || only(r))) barred.add(r.of!); }); return true; };
  const kindsOf = (r: Row) => { const k = +r.of!.slice(1); return (r.of![0] === "c" ? met[k].faces : beside[k].faces).map((q) => faces.get(q)!.type); };
  // all of it, or if too much of that can't be had (what was drawn as a free curve comes in as bits of rounds that nearly touch), what the flat and the plain
  // round sides ask of one another, or the flat ones by themselves
  for (const among of [["plane", "cylinder", "cone", "sphere", "torus"], ["plane", "cylinder"], ["plane"]]) {
    barred.clear(); const mine = first.filter((r) => kindsOf(r).every((k) => among.includes(k))); if (among.length < 5 && mine.length === first.length) continue;
    let tries = 0, ok = true;
    for (let round = 0; round < 6 && ok; round++) {
      let rows = mine.filter((r) => !barred.has(r.of!)), d = least(rows, W, n);
      while (d.x.some((v) => Math.abs(v) > tol)) { if (++tries > 14 || !giveWay(rows, d.pull)) { ok = false; break; } rows = rows.filter((r) => !barred.has(r.of!)); d = least(rows, W, n); }
      if (!ok) break; const x = d.x, live = new Set(rows.map((r) => r.of!)); let left = 0;
      for (let it = 0; it < 4; it++) { rows = rowsOf(x, live); left = rows.reduce((m, r) => Math.max(m, Math.abs(r.b)), 0); if (left < 1e-11 || it === 3) break; d = least(rows, W, n); for (let i = 0; i < n; i++) x[i] += d.x[i]; }
      // (none further than it may go: what asks it to, the most, gives way)
      const out = new Map<number, Model>(), far = new Set<number>(); let most = 0; for (const r of ids) if (turned.has(r) || onOf(r).some((i) => x[i])) { const m = at(r, x), k = Math.max(0, ...onOf(r).map((i) => Math.abs(x[i]))); most = Math.max(most, k); if (!(k <= 2 * tol) || !fits(r, m)) far.add(r); else out.set(r, m); }
      if (dbg) console.log(`   trued up (${among.length} kinds): ${met.length} corners, ${rows.length} asks of ${n} moves, ${barred.size} let go; off by up to ${was.toExponential(1)} before, ${left.toExponential(1)} after; furthest moved ${most.toExponential(1)}${far.size ? `, ${far.size} faces too far` : ""}; ${(T1 - T0).toFixed(0)} + ${(performance.now() - T1).toFixed(0)} ms`);
      // (one that nothing's asked of, and that wouldn't be the face it was if it were made level with another, stays as it was found)
      const asked = new Set(rows.flatMap((r) => (r.of![0] === "c" ? met[+r.of!.slice(1)].faces : beside[+r.of!.slice(1)].faces))); for (const r of far) if (!asked.has(r)) far.delete(r); if (!far.size) return out;
      // (or, when that doesn't help, everything asked of it)
      if (round > 1) { for (const r of rows) { const k = +r.of!.slice(1); if ((r.of![0] === "c" ? met[k].faces : beside[k].faces).some((q) => far.has(q))) barred.add(r.of!); } continue; }
      const theirs = new Set([...far].flatMap(onOf)); if (!giveWay(rows, d.pull, (r) => [...r.on.keys()].some((i) => theirs.has(i)))) ok = false;
    }
  }
  if (dbg) console.log(`   not trued up; ${(T1 - T0).toFixed(0)} + ${(performance.now() - T1).toFixed(0)} ms`);
  return none;
}

/** the smallest moves (by `W`: how freely each goes) that make every row come out, all but */
function least(rows: Row[], W: number[], n: number, most = 400): { x: Float64Array; /** how hard each row pulls */ pull: Float64Array } {
  // (rows as they're given, one after another in plain arrays: this is where the time goes)
  const m = rows.length, at = new Int32Array(m + 1); rows.forEach((r, i) => { at[i + 1] = at[i] + r.on.size; }); const col = new Int32Array(at[m]), val = new Float64Array(at[m]); rows.forEach((r, i) => { let k = at[i]; for (const [j, v] of r.on) { col[k] = j; val[k++] = v * Math.sqrt(W[j]); } });
  // each row as big as any other
  const D = new Float64Array(m); for (let i = 0; i < m; i++) { let d = 0; for (let k = at[i]; k < at[i + 1]; k++) d += val[k] * val[k]; D[i] = Math.sqrt(d) || 1; for (let k = at[i]; k < at[i + 1]; k++) val[k] /= D[i]; }
  // conjugate gradients on (A Aᵀ + a little) y = b
  const y = new Float64Array(m), r = Float64Array.from(rows, (w, i) => w.b / D[i]), p = r.slice(), t = new Float64Array(n), q = new Float64Array(m); let rr = 0; for (let i = 0; i < m; i++) rr += r[i] * r[i]; const goal = rr * 1e-22;
  const back = (v: Float64Array) => { t.fill(0); for (let i = 0; i < m; i++) { const a = v[i]; if (a) for (let k = at[i]; k < at[i + 1]; k++) t[col[k]] += val[k] * a; } };
  for (let it = 0; it < most && rr > goal && rr > 0; it++) {
    back(p); let pq = 0; for (let i = 0; i < m; i++) { let s = 1e-9 * p[i]; for (let k = at[i]; k < at[i + 1]; k++) s += val[k] * t[col[k]]; q[i] = s; pq += s * p[i]; } if (!(pq > 0)) break; const a = rr / pq;
    let next = 0; for (let i = 0; i < m; i++) { y[i] += a * p[i]; r[i] -= a * q[i]; next += r[i] * r[i]; } const g = next / rr; rr = next; for (let i = 0; i < m; i++) p[i] = r[i] + g * p[i];
  }
  back(y); const x = new Float64Array(n); for (let j = 0; j < n; j++) x[j] = t[j] * Math.sqrt(W[j]); return { x, pull: y.map(Math.abs) };
}
