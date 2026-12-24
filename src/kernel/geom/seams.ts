// Faces that go right round something round — a rod's side, a dome, a ring, a tube — given a seam, the line where their
// surface meets itself. SMLib trims a face in its surface's own parameters (how far round, how far along), so a face
// that goes all the way round has to be cut along a seam, an edge it uses twice, as its own rods and balls are.
// SolidWorks, Onshape, NX and Creo leave it out of the STEP files they write: a rod's side is two circles and nothing
// between them. Read as it is, such a face came out with no surface at all, or the other side of it, in a part called
// sound (up to v0.27: a dome with no top, a camera mount 17% light).
//
// Kernel-free: faces as plain data in (nurbs.ts), the same faces with seams out. How it works, face by face:
// 1. Its outline is followed round the surface: how far round it each loop goes, and which side of it the face is.
// 2. A place for the seam is picked: where the face doesn't reach, if there is one (nothing to cut then: the surface is
//    just started there), else a line that crosses the outline as little as it can, at corners that are there already.
//    A ball, which may be turned any way, gets poles clear of the outline and off the face if it can.
// 3. Edges the line crosses get a corner there — in every face that has the edge (`ids`), or the faces wouldn't meet.
// 4. The loops are opened along the line and joined up along both sides of it, over a pole where it ends in one.
// A face that has a seam already is left alone, as long as that lies along its surface's own (its corners off by a rounded
// digit are enough for both sides of it to be taken for the same one, and the face for nothing): else it gets a new one.
import type { V3 } from "./api";
import {
  add, cross, curveAt, dot, frameOf, len, mul, sub, unit, closestOn, joined, rimOf, startingAt, stretch, surfaceAt, torusSurface, transposed, turnFrame, sphereSurface,
  type Curve, type FaceSpec, type Surface,
} from "./nurbs";

type UV = [number, number];
/** a face's edge as its loop runs along it: the curve, which way, points along it (their parameters), and those points
 *  on the surface, followed on from one to the next (u and v counted in turns where the surface goes round) */
interface Edge { curve: Curve | null; sense: number; id?: number | string; ts: number[]; pts: V3[]; uv: UV[]; pole?: boolean[]; seam?: { dir: 0 | 1; level: 0 | 1; a: End; b: End } }
/** where a seam's edge ends: at a point of the outline, or at the end of the surface that way (a pole, the other seam) */
interface End { at: number; p: V3 | null }
interface Loop { edges: Edge[]; wu: number; wv: number }
interface Chart { at(p: V3, near: UV | null): UV | null; closedU: boolean; closedV: boolean; poleLo: boolean; poleHi: boolean }

/** how near the seam's line a corner is as good as on it, in turns: a file's corners are rounded, and once the edges
 *  other faces share are cut (the second time round) the corners are where the first of those faces wanted them */
let ON = 1e-5;
const SNAP = 2e-3;   // (mm: two corners closer than this are one)

/**
 * Flat faces whose outline runs along a line and back along it, with nothing between: a spur (a wall in a mesh import that
 * only just reaches its neighbour), a neck of no width between two parts of a face (a slot cut exactly as deep as the
 * part is thick, its floor lying in the part's underside), or a crack. SMLib makes one edge of the two, which no solid can
 * have with a face on each side of it as well. Taken out, the two are one edge shared by the faces either side (`ids`), and
 * a face that hung together only there is two. `of`: which of the faces given each is.
 */
function unspurred(given: FaceSpec[]): { faces: FaceSpec[]; of: number[] } {
  const same = new Map<number | string, number | string>(), root = (id: number | string) => { while (same.has(id)) id = same.get(id)!; return id; };
  const near = (a: V3, b: V3) => len(sub(a, b)) < 1e-5;
  type E = { curve: Curve; sense: number; id: number | string | undefined; run: V3[] };
  const back = (a: E, b: E): boolean => {
    const p = a.run, q = b.run;
    if (!near(p[0], q[q.length - 1]) || !near(p[p.length - 1], q[0]) || near(p[0], q[0])) return false;
    const at = (c: Curve) => { const r = runOf(c, 1); return r[r.length >> 1].p; }, straight = (c: Curve) => c.p === 1 && c.P.length === 6;
    return (straight(a.curve) && straight(b.curve)) || (near(curveAt(b.curve, closestOn(b.curve, at(a.curve))), at(a.curve)) && near(curveAt(a.curve, closestOn(a.curve, at(b.curve))), at(b.curve)));
  };
  const faces: FaceSpec[] = [], of: number[] = [];
  let any = false;
  given.forEach((f, k) => {
    const s = f.surface, keep = () => { faces.push(f); of.push(k); };
    if (s.p !== 1 || s.q !== 1 || s.nu !== 2 || s.nv !== 2) return keep();
    const todo = f.loops.map((l) => l.curves.map((curve, i): E => ({ curve, sense: l.senses[i], id: l.ids?.[i], run: runOf(curve, l.senses[i]).map((x) => x.p) }))), done: E[][] = [];
    let split = false, changed = false;
    while (todo.length) {
      const es = todo.pop()!;
      let hit: [number, number] | null = null;
      for (let i = 0; i < es.length && !hit; i++) for (let j = i + 1; j < es.length && !hit; j++) if (back(es[i], es[j])) hit = [i, j];
      if (!hit) { done.push(es); continue; }
      const [i, j] = hit, a = es[i], b = es[j];
      if (a.id !== undefined && b.id !== undefined && root(a.id) !== root(b.id)) same.set(root(b.id), root(a.id));
      const bits = [es.slice(i + 1, j), [...es.slice(j + 1), ...es.slice(0, i)]].filter((x) => x.length);
      if (bits.length > 1) split = true;
      changed = true; todo.push(...bits);
    }
    if (!changed) return keep();
    any = true;
    if (!done.length) return;   // (nothing but edges there and back: no face at all)
    // which loops go round a part of the face and which are holes in it (anticlockwise seen from outside, and the other way)
    const p = (i: number): V3 => [s.P[3 * i], s.P[3 * i + 1], s.P[3 * i + 2]], n = mul(unit(cross(sub(p(2), p(0)), sub(p(1), p(0)))), f.reversed ? -1 : 1), x = unit(sub(p(2), p(0))), y = cross(n, x);
    const flat = (es: E[]) => es.flatMap((e) => e.run.slice(1)).map((q): UV => [dot(q, x), dot(q, y)]);
    const loops = done.map((es) => { const q = flat(es); return { es, q, a: q.reduce((t, c, i) => { const d = q[(i + 1) % q.length]; return t + (c[0] * d[1] - c[1] * d[0]) / 2; }, 0) }; });
    const has = (q: UV[], [u, v]: UV) => { let r = false; for (let i = 0, j = q.length - 1; i < q.length; j = i++) if (q[i][1] > v !== q[j][1] > v && u < ((q[j][0] - q[i][0]) * (v - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) r = !r; return r; };
    const outer = loops.filter((l) => l.a > 0), holes = loops.filter((l) => l.a <= 0), make = (ls: typeof loops) => { faces.push({ ...f, loops: ls.map(({ es }) => ({ curves: es.map((e) => e.curve), senses: es.map((e) => e.sense), ids: f.loops.some((l) => l.ids) ? es.map((e, i) => e.id ?? `-${i}`) : undefined })) }); of.push(k); };
    if (!split || !outer.length) return make([...outer, ...holes]);
    const under = outer.map((o) => [o]);
    for (const h of holes) {
      // (the smallest part it lies in, by the middle of one of its edges: its corners can be the part's own)
      const c = h.es[0].run, m = c[c.length >> 1], at: UV = [dot(m, x), dot(m, y)], in_ = outer.map((o, i) => ({ i, a: o.a, yes: has(o.q, at) })).filter((o) => o.yes).sort((a, b) => a.a - b.a);
      under[in_[0]?.i ?? 0].push(h);
    }
    under.forEach(make);
  });
  if (!any) return { faces: given, of: given.map((_, i) => i) };
  return { of, faces: same.size ? faces.map((f) => ({ ...f, loops: f.loops.map((l) => (l.ids?.some((id) => same.has(id)) ? { ...l, ids: l.ids.map(root) } : l)) })) : faces };
}

/**
 * Faces whose edges came without names (a mesh import's) with some: the edges that run in the same place are one. The
 * kernel joins what has one name, however thin the faces beside it. Left to find them by how close they come, first
 * within the tolerance and then ten times that, it folded faces thinner than its reach onto themselves, and parts whose
 * faces were all there stayed open (six of the corpus's 74 files, up to v0.28).
 */
function namedByPlace(faces: FaceSpec[]): FaceSpec[] {
  const NEAR = 1e-4, CELL = 1e-3, near = (p: V3, q: V3) => len(sub(p, q)) < NEAR;
  type At = { f: number; l: number; k: number; m: V3; a: V3; b: V3 };
  const all: At[] = [], cells = new Map<string, At[]>();
  faces.forEach((x, f) => x.loops.forEach((l, i) => l.curves.forEach((c, k) => {
    const r = c.from && c.to ? runOf(c, 1).map((q) => q.p) : [0, 0.5, 1].map((t) => curveAt(c, c.U[0] + t * (c.U[c.U.length - 1] - c.U[0])));
    all.push({ f, l: i, k, a: r[0], b: r[r.length - 1], m: r[r.length >> 1] });
  })));
  // (looked up by where their middles are: the cell, and those next door it's within reach of)
  const cell = (m: V3) => m.map((v) => Math.floor(v / CELL));
  const doors = (m: V3) => m.map((v, i) => { const c = Math.floor(v / CELL), at = v / CELL - c, e = NEAR / CELL; return at < e ? [c, c - 1] : at > 1 - e ? [c, c + 1] : [c]; });
  for (const e of all) { const k = cell(e.m).join(); (cells.get(k) ?? cells.set(k, []).get(k)!).push(e); }
  const ids = faces.map((x) => x.loops.map((l) => l.curves.map((): string => "")));
  let n = 0;
  for (const e of all) {
    if (ids[e.f][e.l][e.k]) continue;
    const id = (ids[e.f][e.l][e.k] = `at${n++}`), [X, Y, Z] = doors(e.m);
    for (const x of X) for (const y of Y) for (const z of Z) for (const o of cells.get(`${x},${y},${z}`) ?? [])
      if (!ids[o.f][o.l][o.k] && near(o.m, e.m) && ((near(o.a, e.a) && near(o.b, e.b)) || (near(o.a, e.b) && near(o.b, e.a)))) ids[o.f][o.l][o.k] = id;
  }
  return faces.map((x, f) => ({ ...x, loops: x.loops.map((l, i) => ({ ...l, ids: ids[f][i] })) }));
}

/** the faces with the seams they need, and which of `faces` each is (or is part of) */
export function seamed(input: FaceSpec[]): { faces: FaceSpec[]; of: number[] } {
  if (input.length && input.every((f) => f.loops.every((l) => !l.ids))) return sewnUp(namedByPlace(input));
  return sewnUp(input);
}
function sewnUp(input: FaceSpec[]): { faces: FaceSpec[]; of: number[] } {
  let given = input, from = input.map((_, i) => i);
  try { ({ faces: given, of: from } = unspurred(input)); } catch { /* as they are */ }
  const faces = given.map((f) => { try { return unsewn(f) ?? f; } catch { return f; } });
  // the corners the seams need, on edges other faces have too: each face's seam ends where the last one's did if it can. (A
  // rim that's one closed edge may start anywhere: its own corner stays only where something else ends at it, `held`)
  const need = new Map<number | string, V3[]>(), held = new Set<number | string>();
  faces.forEach((f) => f.loops.forEach((l) => { if (l.curves.length > 1) l.ids?.forEach((id) => held.add(id)); }));
  const first = faces.map((f) => {
    let r: Sewn | null = null;
    try { r = sew(f, null, need, held); } catch { return null; }
    for (const [id, p] of r?.changed ? r.corners : []) {
      const had = need.get(id) ?? [];
      if (!had.some((q) => len(sub(q, p)) < SNAP)) { had.push(p); need.set(id, had); }
    }
    return r;
  });
  if (first.every((r, i) => (!r || !r.changed) && faces[i] === given[i])) return { faces: given, of: from };
  const cut = faces.map((f): FaceSpec => {
    if (!f.loops.some((l) => l.ids?.some((id) => need.has(id)))) return f;
    return { ...f, loops: f.loops.map((l) => {
      const curves: Curve[] = [], senses: number[] = [], ids: (number | string)[] = [];
      l.curves.forEach((c, i) => {
        const id = l.ids?.[i], at = id === undefined ? undefined : need.get(id);
        const bits = at ? cutAt(c, at, l.senses[i] < 0, held.has(id!)) : [c];
        bits.forEach((b, k) => { curves.push(b); senses.push(l.senses[i]); ids.push(at ? `${id}/${k}` : id ?? `-${i}`); });  // ("-…": no other face's)
      });
      return { curves, senses, ids };
    }) };
  });
  const out: FaceSpec[] = [], of: number[] = [];
  cut.forEach((f, i) => {
    const r = first[i];
    let made: FaceSpec[] | undefined;
    for (const on of r?.changed ? [1e-5, 1e-4, 1e-6] : []) { try { ON = on; made = sew(f, r, need, held)?.faces; } catch { /* as it was */ } finally { ON = 1e-5; } if (made) break; }
    for (const g of made ?? [f]) { out.push(g); of.push(i); }
  });
  return { faces: out, of: of.map((i) => from[i]) };
}

/** an edge's curve cut at points on it, the pieces in the order the loop meets them; a closed one starts at the first
 *  of them instead of where it did, unless something ends there (`held`) */
function cutAt(c: Curve, at: V3[], against: boolean, held: boolean): Curve[] {
  const e = runOf(c, 1), a = e[0], b = e[e.length - 1];
  const closed = len(sub(a.p, b.p)) < 1e-7;
  // (a point as good as at one of its ends is that end: files give a corner to so many digits)
  let long = 0; for (let i = 1; i < e.length; i++) long += len(sub(e[i].p, e[i - 1].p));
  const snap = Math.min(SNAP, 0.02 * long), clear = (p: V3) => len(sub(p, a.p)) > snap && len(sub(p, b.p)) > snap;
  if (!closed || held) at = at.filter(clear);
  if (!at.length) return [c];
  if (c.from) {
    // (part of a longer curve: the parts of it between the points)
    const along = c.along !== false, full = { ...c, from: undefined, to: undefined, along: undefined } as Curve;
    const lo = c.U[0], T = c.U[c.U.length - 1] - lo, t0 = closestOn(full, c.from), way = (t: number) => { let d = along ? t - t0 : t0 - t; while (d < 1e-9 * T) d += T; return d; };
    let ps = at.slice().sort((p, q) => way(closestOn(full, p)) - way(closestOn(full, q)));
    if (!ps.length) return [c];
    if (closed && !held) { const s = ps[0]; ps = ps.slice(1); const all = [s, ...ps, s]; return order(all.slice(1).map((p, i) => ({ ...c, from: all[i], to: p })), against); }
    const all = [a.p, ...ps, b.p];
    return order(all.slice(1).map((p, i) => ({ ...c, from: all[i], to: p })), against);
  }
  const t0 = c.U[0], t1 = c.U[c.U.length - 1];
  const ts = [...new Set(at.map((p) => closestOn(c, p)))].filter((t) => t > t0 + 1e-9 * (t1 - t0) && t < t1 - 1e-9 * (t1 - t0)).sort((x, y) => x - y);
  if (!ts.length) return [c];
  if (closed && !held) {
    const round = joined(stretch(c, ts[0], t1), stretch(c, t0, ts[0]));
    const at2 = at.filter((p) => len(sub(p, curveAt(c, ts[0]))) > snap);
    if (!at2.length) return [round];
    const us = at2.map((p) => closestOn(round, p)).sort((x, y) => x - y), all = [round.U[0], ...us, round.U[round.U.length - 1]];
    return order(all.slice(1).map((t, i) => stretch(round, all[i], t)), against);
  }
  const all = [t0, ...ts, t1];
  return order(all.slice(1).map((t, i) => stretch(c, all[i], t)), against);
}
const order = (cs: Curve[], back: boolean) => (back ? cs.reverse() : cs);

/** a parameter of a closed curve brought back between its ends (one a rounding past the end is the end) */
const back = (t: number, lo: number, hi: number) => { const T = hi - lo, e = 1e-9 * T; while (t > hi + e) t -= T; while (t < lo - e) t += T; return Math.min(hi, Math.max(lo, t)); };
/** points along an edge's curve the way its loop runs, with their parameters */
function runOf(c: Curve, sense: number): { t: number; p: V3 }[] {
  const lo = c.U[0], hi = c.U[c.U.length - 1], T = hi - lo, n = Math.min(160, c.p === 1 && c.P.length === 6 ? 12 : Math.max(24, 6 * (c.P.length / 3)));
  let a = lo, b = hi;
  if (c.from && c.to) {
    const full = { ...c, from: undefined, to: undefined } as Curve;
    a = closestOn(full, c.from); b = closestOn(full, c.to);
    if (c.along !== false) { if (b <= a + 1e-9 * T) b += T; } else if (b >= a - 1e-9 * T) b -= T;
  }
  const out: { t: number; p: V3 }[] = [];
  for (let i = 0; i <= n; i++) { const t = back(a + ((b - a) * i) / n, lo, hi); out.push({ t, p: curveAt(c, t) }); }
  if (c.from && c.to) { out[0].p = c.from; out[n].p = c.to; }
  return sense < 0 ? out.reverse() : out;
}

/** where a point is on a surface: how far round, and how far along */
function chartOf(s: Surface): Chart | null {
  const size = Math.max(...s.P.map(Math.abs), 1e-9), same = (i: number, j: number) => Math.hypot(s.P[3 * i] - s.P[3 * j], s.P[3 * i + 1] - s.P[3 * j + 1], s.P[3 * i + 2] - s.P[3 * j + 2]) < Math.max(1e-8 * size, 2e-6);
  let closedU = true, closedV = true;
  for (let j = 0; j < s.nv && closedU; j++) closedU = same(j, (s.nu - 1) * s.nv + j);
  for (let i = 0; i < s.nu && closedV; i++) closedV = same(i * s.nv, i * s.nv + s.nv - 1);
  if (!closedU && !closedV) return null;
  if (closedU && !s.axis) { const a = turnedAbout(s); if (a) s.axis = a; }
  if (s.axis && closedU) {
    const { o, z } = s.axis, rim = rimOf(s);
    // where u starts, and the outline that was turned: how far from the axis, how far along it
    let x: V3 | null = null, far = 0;
    for (let j = 0; j < s.nv; j++) { const d = sub([s.P[3 * j], s.P[3 * j + 1], s.P[3 * j + 2]], o), r = sub(d, mul(z, dot(d, z))); if (len(r) > far) { far = len(r); x = unit(r); } }
    if (!x) return null;
    const y = cross(z, x), n = s.q === 1 && s.nv === 2 ? 1 : 24 * (new Set(s.V).size - 1), prof: [number, number][] = [], v0 = s.V[0], v1 = s.V[s.V.length - 1];
    for (let i = 0; i <= n; i++) { const d = sub(curveAt(rim, v0 + ((v1 - v0) * i) / n), o), h = dot(d, z); prof.push([dot(d, x), h]); }
    const tip = Math.max(1e-7 * far, 1e-5);
    return {
      closedU, closedV, poleLo: Math.abs(prof[0][0]) < tip, poleHi: Math.abs(prof[n][0]) < tip,
      at(p) {
        const d = sub(p, o), h = dot(d, z), a = dot(d, x!), b = dot(d, y), rho = Math.hypot(a, b);
        let best = Infinity, v = 0;
        for (let i = 0; i < n; i++) {
          const [r0, h0] = prof[i], [r1, h1] = prof[i + 1], dr = r1 - r0, dh = h1 - h0, k = Math.min(1, Math.max(0, ((rho - r0) * dr + (h - h0) * dh) / Math.max(dr * dr + dh * dh, 1e-300)));
          const e = (rho - r0 - k * dr) ** 2 + (h - h0 - k * dh) ** 2;
          if (e < best) { best = e; v = (i + k) / n; }
        }
        if (rho < tip) return null;   // (on the axis: any way round)
        let u = Math.atan2(b, a) / (2 * Math.PI); if (u < 0) u += 1;
        return [u, v];
      },
    };
  }
  // any other surface that closes on itself: the closest point on it, from the last one
  const tip = (j: number): V3 | null => { const q: V3 = [s.P[3 * j], s.P[3 * j + 1], s.P[3 * j + 2]]; for (let i = 1; i < s.nu; i++) if (!same(i * s.nv + j, j)) return null; return q; };
  const tipLo = closedU && !closedV ? tip(0) : null, tipHi = closedU && !closedV ? tip(s.nv - 1) : null;
  const U0 = s.U[0], U1 = s.U[s.U.length - 1], V0 = s.V[0], V1 = s.V[s.V.length - 1];
  const S = (u: number, v: number) => surfaceAt(s, U0 + (U1 - U0) * u, V0 + (V1 - V0) * v);
  const N = Math.min(40, Math.max(12, 4 * s.nu)), M = Math.min(40, Math.max(12, 4 * s.nv)), grid: V3[] = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) grid.push(S(i / N, j / M));
  const fix = (x: number, round: boolean) => (round ? x - Math.floor(x) : Math.min(1, Math.max(0, x)));
  const drop = (p: V3, from: UV): { uv: UV; d: number } => {
    let [u, v] = from, d = len(sub(S(u, v), p));
    for (let k = 0; k < 20; k++) {
      const h = 1e-5, ua = closedU ? u - h : Math.max(0, u - h), ub = closedU ? u + h : Math.min(1, u + h), va = closedV ? v - h : Math.max(0, v - h), vb = closedV ? v + h : Math.min(1, v + h);
      const su = mul(sub(S(fix(ub, closedU), v), S(fix(ua, closedU), v)), 1 / (ub - ua)), sv = mul(sub(S(u, fix(vb, closedV)), S(u, fix(va, closedV))), 1 / (vb - va)), r = sub(p, S(u, v));
      const uu = dot(su, su), vv = dot(sv, sv), uvd = dot(su, sv), det = uu * vv - uvd * uvd, bu = dot(r, su), bv = dot(r, sv);
      if (!(det > 1e-14 * uu * vv)) break;
      let k2 = 1, moved = false;
      for (let t = 0; t < 8; t++, k2 /= 2) {
        const nu = fix(u + (k2 * (bu * vv - bv * uvd)) / det, closedU), nv = fix(v + (k2 * (bv * uu - bu * uvd)) / det, closedV), nd = len(sub(S(nu, nv), p));
        if (nd < d) { const step = Math.abs(nu - u) + Math.abs(nv - v); u = nu; v = nv; d = nd; moved = step > 1e-13; break; }
      }
      if (!moved) break;
    }
    return { uv: [u, v], d };
  };
  return {
    closedU, closedV, poleLo: !!tipLo, poleHi: !!tipHi,
    at(p, near) {
      if ((tipLo && len(sub(p, tipLo)) < 1e-5) || (tipHi && len(sub(p, tipHi)) < 1e-5)) return null;
      let r = near ? drop(p, [fix(near[0], closedU), fix(near[1], closedV)]) : null;
      if (!r || r.d > 1e-3) {
        let b = Infinity, k = 0; for (let i = 0; i < grid.length; i++) { const d = len(sub(grid[i], p)); if (d < b) { b = d; k = i; } }
        const g = drop(p, [Math.floor(k / (M + 1)) / N, (k % (M + 1)) / M]);
        if (!r || g.d < r.d) r = g;
      }
      return r.uv;
    },
  };
}

/** the axis a surface is turned about, when it is (a spline can be: that's how many programs write one) */
function turnedAbout(s: Surface): { o: V3; z: V3 } | null {
  const U0 = s.U[0], U1 = s.U[s.U.length - 1], V0 = s.V[0], V1 = s.V[s.V.length - 1], size = Math.max(...s.P.map(Math.abs), 1), eps = Math.max(1e-7 * size, 2e-5);
  let z: V3 | null = null, o: V3 = [0, 0, 0], had = 0, wide = 0;
  for (let k = 0; k <= 8; k++) {
    const ps = Array.from({ length: 12 }, (_, i) => surfaceAt(s, U0 + ((U1 - U0) * (i + 0.13)) / 12, V0 + ((V1 - V0) * (k + 0.02)) / 8.04));
    const a = sub(ps[4], ps[0]), b = sub(ps[8], ps[0]), n = cross(a, b), nn = dot(n, n);
    if (Math.sqrt(nn) < 1e-4 * size) continue;   // (a pole, or next to one)
    const c = add(ps[0], mul(add(mul(cross(n, a), dot(b, b)), mul(cross(b, n), dot(a, a))), 1 / (2 * nn))), r = len(sub(ps[0], c)), un = unit(n);
    if (ps.some((p) => Math.abs(len(sub(p, c)) - r) > eps || Math.abs(dot(sub(p, c), un)) > eps)) return null;
    // (the widest circle says best which way the axis runs)
    if (z && (len(cross(un, z)) > 4 * eps * (1 / r + 1 / wide) || dot(un, z) < 0 || len(cross(sub(c, o), z)) > 4 * eps * (1 + len(sub(c, o)) / wide))) return null;
    if (r > wide) { z = un; o = c; wide = r; }
    had++;
  }
  return z && had >= 3 ? { o, z } : null;
}

/** the ball a surface turned about an axis is all of, when it is */
function ballOf(s: Surface, chart: Chart): Surface["ball"] {
  if (!chart.poleLo || !chart.poleHi) return undefined;
  const { o, z } = s.axis!, rim = rimOf(s), a = rim.U[0], b = rim.U[rim.U.length - 1], c = mul(add(curveAt(rim, a), curveAt(rim, b)), 0.5), r = len(sub(curveAt(rim, a), c));
  for (let i = 1; i < 16; i++) if (Math.abs(len(sub(curveAt(rim, a + ((b - a) * i) / 16), c)) - r) > Math.max(1e-7 * r, 2e-5)) return undefined;
  return { o: add(o, mul(z, dot(sub(c, o), z))), r };
}

interface Sewn { faces: FaceSpec[]; changed: boolean; surface: Surface; steps: Step[]; corners: [number | string, V3][]; turned: boolean }
interface Step { dir: 0 | 1; kind: "start" | "cut"; at: number }

/** one face's seams: worked out, or (given what was worked out before, its edges now cut where they're crossed) made */
function sew(given: FaceSpec, plan: Sewn | null, asked: Map<number | string, V3[]>, held: Set<number | string>): Sewn | null {
  if (!given.loops.length || (!plan && doubled(given).length)) return null;
  let face = given, s = plan?.surface ?? face.surface;
  let chart = chartOf(s);
  if (!chart) return null;
  // (round along v and not along u: the same with the two changed over, seen from the back)
  if (chart.closedV && !chart.closedU || plan?.turned) {
    face = { ...face, reversed: !face.reversed };
    if (!plan) { s = transposed(s); face.surface = s; chart = chartOf(s)!; }
  }
  const over = face !== given;
  if (s.axis && !s.ball) s.ball = ballOf(s, chart);
  // the loops with the face on their left (a face on a surface's back has it on their right: the loops run backwards)
  const loops0 = face.loops.map((l): Edge[] => {
    const es = l.curves.map((c, i): Edge => { const sense = l.senses[i] * (face.reversed ? -1 : 1), run = runOf(c, sense); return { curve: c, sense, id: l.ids?.[i], ts: run.map((r) => r.t), pts: run.map((r) => r.p), uv: [] }; });
    return face.reversed ? es.reverse() : es;
  });
  if (!plan && s.ball) { const b = aimed(s, loops0, chart); if (!b) return null; if (b !== s) { s = b; chart = chartOf(s)!; } }
  let loops = loops0.map((es) => followed(es, chart!));
  if (loops.some((l) => !l)) return null;
  // a face with a cone's tip in it: the surface has to reach it
  if (!plan && !chart.closedV && chart.closedU) {
    const w = (loops as Loop[]).reduce((a, l) => a + l.wu, 0);
    if (w && !(w > 0 ? chart.poleHi : chart.poleLo)) {
      const t = tipped(s, w > 0);
      if (!t) return null;
      s = t; chart = chartOf(s)!; loops = loops0.map((es) => followed(es, chart!));
      if (loops.some((l) => !l)) return null;
    }
  }
  const base = s;
  let ls = loops as Loop[];
  const steps: Step[] = [], corners: [number | string, V3][] = [];
  // round and along: whichever the outline goes round first (a band of a ring: cut across the band, then it's open)
  const dirs: (0 | 1)[] = ls.some((l) => l.wv) && !ls.some((l) => l.wu) ? [1, 0] : [0, 1];
  for (const [k, dir] of (plan ? plan.steps.map((t, i) => [i, t.dir] as const) : dirs.map((d, i) => [i, d] as const))) {
    if (!(dir ? chart.closedV : chart.closedU)) continue;
    let step: Step | null;
    if (plan) step = plan.steps[k];
    else {
      const w = ls.some((l) => (dir ? l.wv : l.wu)), other = ls.some((l) => (dir ? l.wu : l.wv));
      const inside = !w && (other || area(ls) > 0);
      const gap = inside ? gapIn(ls, dir) : null;
      let pinch: number | null = null;
      if (gap && gap.wide > 1e-5) {
        // (it may already start where the face doesn't reach)
        const from = gap.from - Math.floor(gap.from), room = Math.min(0.25 * gap.wide, 1e-3);
        if (from + gap.wide > 1 + room && from < 1 - room) { ls = shifted(ls, dir, 0); continue; }
        step = { dir, kind: "start", at: from + gap.wide / 2 };
      } else if (inside && (pinch = pinchIn(ls, dir)) !== null) {
        // (it may start there already)
        const from = pinch - Math.floor(pinch); if (from < 1e-7 || from > 1 - 1e-7) { ls = shifted(ls, dir, 0); continue; }
        step = { dir, kind: "start", at: from };
      } else {
        const at = bestCut(ls, dir, (e) => {
          // (where a rim's corner has to be: where other seams end at it, or anywhere)
          const id = e.id, ps = id === undefined ? undefined : asked.get(id);
          return ps ? ps.map((p) => chart!.at(p, null)?.[dir] ?? NaN) : id !== undefined && !held.has(id) ? [] : null;
        });
        if (at === null) return null;
        step = { dir, kind: "cut", at };
      }
    }
    steps.push(step);
    const at = step.at - Math.floor(step.at);
    if (step.kind === "cut") {
      const got = opened(ls, dir, at, chart, corners);
      if (!got) return null;
      ls = got;
    } else ls = shifted(ls, dir, at);
    s = started(s, dir, at);
  }
  if (!steps.length && base === face.surface) return { faces: [given], changed: false, surface: s, steps, corners: [], turned: over };
  // (a seam all the way round the other way, cut somewhere else than where it was started: one edge)
  for (const l of ls) for (let i = 0; i < l.edges.length && l.edges.length > 1;) {
    const e = l.edges[i], f = l.edges[(i + 1) % l.edges.length];
    if (e.seam && f.seam && e !== f && e.seam.dir === f.seam.dir && e.seam.level === f.seam.level && !e.seam.b.p && !f.seam.a.p && Math.abs(e.seam.b.at - Math.round(e.seam.b.at)) > 1e-6) {
      e.seam = { ...e.seam, b: { at: e.seam.b.at + (f.seam.b.at - f.seam.a.at), p: f.seam.b.p } }; e.uv = [...e.uv, ...f.uv.slice(1)];
      l.edges.splice((i + 1) % l.edges.length, 1);
    } else i++;
  }
  // the seams' edges, from the surface as it is now
  for (const l of ls) for (const e of l.edges) if (e.seam) {
    const { dir, a, b } = e.seam, rim = dir === 0 ? rimOf(s) : rimOf(s, true), up = b.at > a.at, [lo, hi] = up ? [a, b] : [b, a];
    const t0 = lo.p ? closestOn(rim, lo.p) : rim.U[0], t1 = hi.p ? closestOn(rim, hi.p) : rim.U[rim.U.length - 1];
    if (!(t1 > t0)) return null;
    const c = stretch(rim, t0, t1);
    // (onto its corners: they're on the outline, which can stray off the surface by as much as the file allows)
    const P = c.P.slice(), n = P.length;
    if (lo.p && len(sub(lo.p, [P[0], P[1], P[2]])) < 0.01) P.splice(0, 3, ...lo.p);
    if (hi.p && len(sub(hi.p, [P[n - 3], P[n - 2], P[n - 1]])) < 0.01) P.splice(n - 3, 3, ...hi.p);
    e.curve = { ...c, P }; e.sense = up ? 1 : -1;
  }
  // which loops go round a face, and which are holes in it
  const area1 = (l: Loop) => area([l]);
  const outer = ls.filter((l) => area1(l) > 0), holes = ls.filter((l) => area1(l) <= 0);
  if (!outer.length) return null;
  const groups = outer.map((o) => [o]);
  for (const h of holes) {
    let k = 0;
    if (outer.length > 1) { const q = h.edges[0].uv[Math.floor(h.edges[0].uv.length / 2)]; k = -1; let least = Infinity; outer.forEach((o, i) => { const a = area1(o); if (a < least && within(o, q)) { least = a; k = i; } }); if (k < 0) return null; }
    groups[k].push(h);
  }
  const out = groups.map((g): FaceSpec => ({
    surface: s, reversed: face.reversed,
    loops: g.map((l) => { const es = face.reversed ? [...l.edges].reverse() : l.edges; return { curves: es.map((e) => e.curve!), senses: es.map((e) => e.sense * (face.reversed ? -1 : 1)), ids: es.map((e, i) => e.id ?? `seam${i}`) }; }),
  }));
  return { faces: out, changed: true, surface: base, steps, corners, turned: over };
}

/** the edges a face uses twice, there and back — a seam's: [loop, edge, loop, edge] */
function doubled(f: FaceSpec): [number, number, number, number][] {
  const out: [number, number, number, number][] = [], had: { l: number; k: number; id?: number | string; m: V3; a: V3; b: V3 }[] = [];
  const near = (p: V3, q: V3) => len(sub(p, q)) < 1e-6;
  f.loops.forEach((l, i) => l.curves.forEach((c, k) => {
    const r = c.from && c.to ? runOf(c, 1) : [{ p: curveAt(c, c.U[0]) }, { p: curveAt(c, (c.U[0] + c.U[c.U.length - 1]) / 2) }, { p: curveAt(c, c.U[c.U.length - 1]) }];
    const m = r[r.length >> 1].p, a = r[0].p, b = r[r.length - 1].p, id = l.ids?.[k];
    const x = had.find((q) => (id !== undefined && q.id !== undefined ? q.id === id : near(q.m, m) && ((near(q.a, a) && near(q.b, b)) || (near(q.a, b) && near(q.b, a)))));
    if (x) out.push([x.l, x.k, i, k]); else had.push({ l: i, k, id, m, a, b });
  }));
  return out;
}
/** a face whose seam isn't its surface's own (or is an edge there and back across an open one), without it; null when
 *  there's nothing wrong with it */
function unsewn(f: FaceSpec): FaceSpec | null {
  const pairs = doubled(f);
  if (!pairs.length) return null;
  const s = f.surface, chart = chartOf(s);
  if (chart) {
    const start = [chart.closedU ? rimOf(s) : null, chart.closedV ? rimOf(s, true) : null];
    const fits = pairs.every(([l, k]) => start.some((rim) => rim && runOf(f.loops[l].curves[k], 1).filter((_, i, a) => i % 6 === 0 || i === a.length - 1).every(({ p }) => len(sub(curveAt(rim, closestOn(rim, p)), p)) < 5e-7)));
    if (fits) return null;
  }
  let lists = f.loops.map((l) => l.curves.map((curve, i) => ({ curve, sense: l.senses[i], id: l.ids?.[i], key: "" })));
  pairs.forEach(([l, k, m, n], i) => { lists[l][k].key = lists[m][n].key = `s${i}`; });
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < lists.length && !again; i++) for (let a = 0; a < lists[i].length && !again; a++) {
      const key = lists[i][a].key; if (!key) continue;
      const l = lists[i], c = l.findIndex((e, j) => j > a && e.key === key);
      if (c > 0) { lists.splice(i, 1, l.slice(a + 1, c), [...l.slice(c + 1), ...l.slice(0, a)]); again = true; continue; }
      // (its other side in another loop: the two were one, opened here)
      const m = lists.findIndex((x, j) => j !== i && x.some((e) => e.key === key));
      if (m < 0) continue;
      const o = lists[m], b = o.findIndex((e) => e.key === key), one = [...l.slice(0, a), ...o.slice(b + 1), ...o.slice(0, b), ...l.slice(a + 1)];
      lists = lists.filter((_, j) => j !== i && j !== m); lists.push(one); again = true;
    }
  }
  lists = lists.filter((l) => l.length);
  return { ...f, loops: lists.map((l) => ({ curves: l.map((e) => e.curve), senses: l.map((e) => e.sense), ids: l.every((e) => e.id !== undefined) ? l.map((e) => e.id!) : undefined })) };
}

/** a loop followed round its surface: every point's place carried on from the last, over a pole the way that keeps the
 *  face on its left */
function followed(es: Edge[], chart: Chart): Loop | null {
  type P = { e: number; i: number };
  const seq: P[] = [];
  es.forEach((e, k) => { e.uv = Array(e.pts.length); e.pole = Array(e.pts.length).fill(false); for (let i = 0; i < e.pts.length; i++) seq.push({ e: k, i }); });
  const raw: (UV | null)[] = [];
  let near: UV | null = null;
  for (const q of seq) { const r = chart.at(es[q.e].pts[q.i], near); raw.push(r); if (r) near = r; }
  const first = raw.findIndex((r) => r);
  if (first < 0) return null;
  const n = seq.length;
  let cur: UV = [...raw[first]!] as UV, wasPole = 0;
  const start: UV = [...cur] as UV;
  es[seq[first].e].uv[seq[first].i] = [...cur] as UV;
  for (let k = 1; k <= n; k++) {
    const j = (first + k) % n, q = seq[j], r = raw[j];
    if (!r) {
      // at a pole: which of the two (the one the last point was nearer)
      const hi = chart.poleHi && (!chart.poleLo || cur[1] > 0.5);
      if (!hi && !chart.poleLo) return null;
      wasPole = hi ? 1 : -1;
      es[q.e].pole![q.i] = true; es[q.e].uv[q.i] = [cur[0], hi ? 1 : 0];
      cur = [cur[0], hi ? 1 : 0];
      continue;
    }
    let u = r[0], v = r[1];
    if (chart.closedU) {
      if (wasPole) { let d = u - cur[0]; d -= Math.floor(d); if (d > 1 - 1e-7) d = 0; u = cur[0] + (wasPole > 0 ? (d > 0 ? d - 1 : 0) : d); if (d < 1e-7) u = cur[0] + d; }
      else u += Math.round(cur[0] - u);
    }
    if (chart.closedV) v += Math.round(cur[1] - v);
    wasPole = 0;
    if (k === n) {
      const wu = Math.round(u - start[0]), wv = Math.round(v - start[1]);
      return { edges: es, wu: chart.closedU ? wu : 0, wv: chart.closedV ? wv : 0 };
    }
    cur = [u, v];
    es[q.e].uv[q.i] = [u, v];
  }
  return null;
}

/** what the loops enclose, in turns (more than nothing when the face is inside them, less when it's all but) */
function area(ls: Loop[]) {
  let a = 0;
  for (const l of ls) {
    const q = l.edges.flatMap((e) => e.uv), n = q.length;
    let [px, py] = [0, 0], x = 0, y = 0;
    for (let i = 1; i <= n; i++) {
      let dx = q[i % n][0] - q[(i - 1) % n][0], dy = q[i % n][1] - q[(i - 1) % n][1];
      if (l.wu) dx -= Math.round(dx / Math.abs(l.wu)) * Math.abs(l.wu); if (l.wv) dy -= Math.round(dy / Math.abs(l.wv)) * Math.abs(l.wv);
      x = px + dx; y = py + dy; a += (px * y - x * py) / 2; px = x; py = y;
    }
  }
  return a;
}
function within(l: Loop, q: UV) {
  let c = false; const p = l.edges.flatMap((e) => e.uv);
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) if (p[i][1] > q[1] !== p[j][1] > q[1] && q[0] < ((p[j][0] - p[i][0]) * (q[1] - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  return c;
}

/** where a loop that goes once round and back only touches itself: a corner it passes at both ends of the turn (a hole's
 *  slanted end just reaching its rim). The surface can start right there: nothing's cut, and nothing lies across it */
function pinchIn(ls: Loop[], dir: 0 | 1): number | null {
  const span = (l: Loop) => { let lo = Infinity, hi = -Infinity; for (const e of l.edges) for (const q of e.uv) { lo = Math.min(lo, q[dir]); hi = Math.max(hi, q[dir]); } return [lo, hi]; };
  const all = ls.map(span), k = all.findIndex(([lo, hi]) => Math.abs(hi - lo - 1) < 1e-6);
  if (k < 0) return null;
  const at = all[k][0], on = (u: number) => Math.abs(u - at) < 1e-6 || Math.abs(u - at - 1) < 1e-6;
  // (at corners only, and the same one)
  const pts = ls[k].edges.flatMap((e) => e.uv.flatMap((q, i) => (on(q[dir]) ? [{ p: e.pts[i], end: i === 0 || i === e.uv.length - 1 }] : [])));
  if (!pts.every((x) => x.end && len(sub(x.p, pts[0].p)) < SNAP)) return null;
  return all.every(([lo, hi], i) => { if (i === k) return true; const by = Math.floor(lo - at + 1e-6); return hi - by <= at + 1 + 1e-6; }) ? at : null;
}
/** the widest stretch round the surface that no loop reaches */
function gapIn(ls: Loop[], dir: 0 | 1): { from: number; wide: number } | null {
  const spans: [number, number][] = [];
  for (const l of ls) {
    let lo = Infinity, hi = -Infinity;
    for (const e of l.edges) for (const q of e.uv) { lo = Math.min(lo, q[dir]); hi = Math.max(hi, q[dir]); }
    if (hi - lo >= 1) return null;
    const a = lo - Math.floor(lo), b = a + hi - lo;
    if (b > 1) spans.push([a, 1], [0, b - 1]); else spans.push([a, b]);   // (over the start: both ends of the turn)
  }
  spans.sort((a, b) => a[0] - b[0]);
  let best = { from: 0, wide: -1 }, end = spans[0][1];
  for (let i = 1; i < spans.length; i++) { if (spans[i][0] - end > best.wide) best = { from: end, wide: spans[i][0] - end }; end = Math.max(end, spans[i][1]); }
  if (spans[0][0] + 1 - end > best.wide) best = { from: end, wide: spans[0][0] + 1 - end };
  return best.wide > 0 ? best : null;
}
/** every loop moved by whole turns to lie after `at`, which becomes 0 */
function shifted(ls: Loop[], dir: 0 | 1, at: number): Loop[] {
  for (const l of ls) {
    let lo = Infinity, hi = -Infinity; for (const e of l.edges) for (const q of e.uv) { lo = Math.min(lo, q[dir]); hi = Math.max(hi, q[dir]); }
    const k = Math.floor((lo + hi) / 2 - at) + at;
    move(l.edges, dir, -k);
  }
  return ls;
}
function move(es: Edge[], dir: 0 | 1, by: number) {
  for (const e of es) { e.uv = e.uv.map((q): UV => (dir ? [q[0], q[1] + by] : [q[0] + by, q[1]])); if (e.seam && e.seam.dir !== dir) e.seam = { ...e.seam, a: { ...e.seam.a, at: e.seam.a.at + by }, b: { ...e.seam.b, at: e.seam.b.at + by } }; }
}

/** where the loops cross the line `at` (in turns, dir 0: u = at): the edge, between which of its points (or at the
 *  start of the edge), how far along the line, which way. Null when a loop runs along it, or only touches it */
interface Hit { l: number; e: number; i: number; corner: boolean; along: number; way: 1 | -1 }
function hits(ls: Loop[], dir: 0 | 1, at: number): Hit[] | null {
  const out: Hit[] = [];
  for (let l = 0; l < ls.length; l++) {
    const L = ls[l], pts: { e: number; i: number; f: number; along: number; pole: boolean }[] = [];
    // (one point per place: an edge's last is the next one's first, bar a pole's, left another way than it's reached)
    L.edges.forEach((e, k) => e.uv.forEach((q, i) => { if (i + 1 < e.uv.length || (e.pole?.[i] ?? false)) pts.push({ e: k, i, f: q[dir] - at, along: dir ? -q[0] : q[1], pole: e.pole?.[i] ?? false }); }));
    const n = pts.length, w = dir ? L.wv : L.wu;
    const on = (f: number) => Math.abs(f - Math.round(f)) < ON;
    // followed round: each step's change
    let at0 = pts.findIndex((p) => !on(p.f));
    if (at0 < 0) return null;
    let k = 1;
    while (k <= n) {
      const a = pts[(at0 + k - 1) % n]; let b = pts[(at0 + k) % n], d = b.f - a.f;
      if (w) d -= Math.round(d / Math.abs(w)) * Math.abs(w);
      if (on(a.f + d)) {
        // on the line at b: which side it comes from, and which it goes on to
        let run = 0; let c = pts[(at0 + k + 1) % n], d2 = c.f - b.f; if (w) d2 -= Math.round(d2 / Math.abs(w)) * Math.abs(w);
        while (on(b.f + d2) && run < n) { run++; k++; b = pts[(at0 + k) % n]; c = pts[(at0 + k + 1) % n]; d2 = c.f - b.f; if (w) d2 -= Math.round(d2 / Math.abs(w)) * Math.abs(w); }
        if (run) return null;
        if (d > 0 !== d2 > 0) return null;
        if (b.pole || a.pole) return null;
        out.push({ l, e: b.e, i: b.i, corner: b.i === 0, along: b.along, way: d > 0 ? 1 : -1 });
        k++; if (k > n) break;
        k++; continue;
      }
      const fa = Math.floor(a.f), fb = Math.floor(a.f + d);
      if (fa !== fb) {
        if (Math.abs(fb - fa) > 1 || a.pole || b.pole) return null;
        const line = Math.max(fa, fb), t = (line - a.f) / d;
        let da = b.along - a.along; const wo = dir ? L.wu : L.wv; if (wo) da -= Math.round(da / Math.abs(wo)) * Math.abs(wo);
        out.push({ l, e: a.e, i: a.i, corner: false, along: a.along + t * da, way: d > 0 ? 1 : -1 });
      }
      k++;
    }
  }
  return out;
}

/** the line to cut along: crossing the outline as seldom as it can, at corners it has, clear of the others */
function bestCut(ls: Loop[], dir: 0 | 1, fixed: (e: Edge) => number[] | null = () => null): number | null {
  const near = (a: number, b: number) => { const d = Math.abs(a - b) % 1; return Math.min(d, 1 - d); };
  const rims = new Map<Edge, number[] | null>();
  for (const l of ls) if (l.edges.length === 1) rims.set(l.edges[0], fixed(l.edges[0]));
  const cand = new Set<number>(), corners: number[] = [];
  for (const l of ls) for (const e of l.edges) { const f = e.uv[0][dir] - Math.floor(e.uv[0][dir]); if (!(e.pole?.[0])) { corners.push(f); cand.add(f); } }
  const s = [...corners].sort((a, b) => a - b);
  for (let i = 0; i < s.length; i++) cand.add((s[i] + (i + 1 < s.length ? s[i + 1] : s[0] + 1)) / 2 % 1);
  for (let i = 0; i < 24; i++) cand.add((i + 0.37) / 24);
  for (const r of rims.values()) for (const f of r ?? []) if (Number.isFinite(f)) cand.add(f - Math.floor(f));
  let best: number | null = null, least = Infinity;
  const around = ls.filter((l) => (dir ? l.wv : l.wu)).length;
  for (const at of cand) {
    const h = hits(ls, dir, at);
    if (!h) continue;
    let cost = 100 * (h.length - around);
    for (const x of h) {
      const e = ls[x.l].edges[x.e], r = rims.get(e);
      // (a rim's own corner moves to the seam, once; anywhere else it gets another)
      if (r?.length) cost += r.some((f) => near(f, at) < 1e-6) ? 0 : 8;
      else if (!x.corner) cost += r || ls[x.l].edges.length === 1 ? 1 : 10;
    }
    for (const c of corners) { const d = near(c, at); if (d > ON && d < 2e-3) cost += 40; else if (d > ON && d < 0.01) cost += 3; }
    if (cost < least - 1e-9) { least = cost; best = at; }
  }
  return best;
}

/** the loops opened along the line `at` and joined up along both sides of it */
function opened(ls: Loop[], dir: 0 | 1, at: number, chart: Chart, corners: [number | string, V3][]): Loop[] | null {
  let h = hits(ls, dir, at);
  if (!h) return null;
  // a corner on every edge the line crosses
  const between = (a: UV, b: UV) => Math.max(Math.floor(a[dir] - at + ON), Math.floor(b[dir] - at + ON)) + at;
  const place = (e: Edge, i: number) => {
    if (e.seam) return null;   // (a seam made along the other way: cut where the line is)
    // (a point of the edge's own nearly on the line: between the ones either side of it)
    const by = i > 0 && Math.abs(e.uv[i][dir] - between(e.uv[i], e.uv[i + 1])) < ON ? 1 : 0;
    let a = e.ts[i - by], b = e.ts[i + 1]; const T = e.curve!.U[e.curve!.U.length - 1] - e.curve!.U[0];
    if (Math.abs(b - a) > T / 2) b += b < a ? T : -T;
    const wrap = (t: number) => back(t, e.curve!.U[0], e.curve!.U[e.curve!.U.length - 1]);
    const line = between(e.uv[i], e.uv[i + 1]);
    const f = (t: number) => { const q = chart.at(curveAt(e.curve!, wrap(t)), e.uv[i]); if (!q) return 0; let u = q[dir]; u += Math.round(e.uv[i][dir] - u); return u - line; };
    let fa = f(a), fb = f(b); if (fa === 0) return wrap(a); if (fb === 0) return wrap(b);
    if (fa > 0 === fb > 0) return wrap((a + b) / 2);
    for (let k = 0; k < 80; k++) { const m = (a + b) / 2, fm = f(m); if (fm === 0) { a = b = m; break; } if (fm > 0 === fa > 0) { a = m; fa = fm; } else { b = m; fb = fm; } }
    return wrap((a + b) / 2);
  };
  const splits = new Map<Edge, { i: number; t: number | null }[]>();
  for (const x of h) if (!x.corner) { const e = ls[x.l].edges[x.e]; const had = splits.get(e) ?? []; had.push({ i: x.i, t: place(e, x.i) }); splits.set(e, had); }
  if (splits.size) {
    for (const l of ls) l.edges = l.edges.flatMap((e) => {
      const at2 = splits.get(e);
      if (!at2) return [e];
      at2.sort((a, b) => a.i - b.i);
      const out: Edge[] = [];
      let from = 0, rest = e;
      for (const { i, t } of at2) {
        const k = i - from;
        const uv = (() => { const f0 = rest.uv[k], f1 = rest.uv[k + 1], line = between(f0, f1), g = (line - f0[dir]) / (f1[dir] - f0[dir] || 1); const q: UV = [f0[0] + g * (f1[0] - f0[0]), f0[1] + g * (f1[1] - f0[1])]; q[dir] = line; return q; })();
        const p = rest.seam ? null : curveAt(rest.curve!, t!);
        const cutPt: V3 = p ?? [0, 0, 0], n = Math.abs(rest.uv[k][dir] - uv[dir]) < ON ? k : k + 1;   // (a point of the edge's own may be right there)
        if (e.id !== undefined && p) corners.push([e.id, p]);
        const one: Edge = { ...rest, ts: [...rest.ts.slice(0, n), t ?? 0], pts: [...rest.pts.slice(0, n), cutPt], uv: [...rest.uv.slice(0, n), uv], pole: undefined };
        const two: Edge = { ...rest, ts: [t ?? 0, ...rest.ts.slice(k + 1)], pts: [cutPt, ...rest.pts.slice(k + 1)], uv: [uv, ...rest.uv.slice(k + 1)], pole: undefined };
        if (rest.seam) { const m: End = { at: rest.seam.dir === 0 ? uv[1] : uv[0], p: null }; one.seam = { ...rest.seam, b: m }; two.seam = { ...rest.seam, a: m }; }
        out.push(one); rest = two; from = i;
      }
      out.push(rest);
      return out;
    });
    h = hits(ls, dir, at);
    if (!h || h.some((x) => !x.corner)) return null;
  }
  // (a corner that's there already is one a seam needs too)
  for (const x of h) { const es = ls[x.l].edges, a = es[x.e], b = es[(x.e + es.length - 1) % es.length]; for (const e of [a, b]) if (e.id !== undefined && !e.seam) corners.push([e.id, a.pts[0]]); }
  // the corners on the line, in order along it, and between which of them the face is
  interface C { x: Hit; piece: Edge[]; next: C | null }
  const cs: C[] = h.map((x) => ({ x, piece: [], next: null }));
  const keep = ls.filter((_, l) => !h!.some((x) => x.l === l));
  for (const c of cs) {
    // the outline from this corner to the next one on the line
    const es = ls[c.x.l].edges, n = es.length, mine = cs.filter((d) => d.x.l === c.x.l);
    for (let k = 0; k < n; k++) { const e = es[(c.x.e + k) % n]; if (k) { const d = mine.find((y) => y.x.e === (c.x.e + k) % n); if (d) { c.next = d; break; } } c.piece.push({ ...e, uv: e.uv.map((q): UV => [q[0], q[1]]), seam: e.seam ? { ...e.seam } : undefined }); }
    c.next ??= c;
    // carried on from edge to edge, and put on the side of the line it leaves by
    for (let k = 1; k < c.piece.length; k++) for (const g of [0, 1] as const) { const a = c.piece[k - 1].uv.at(-1)![g], b = c.piece[k].uv[0][g], by = Math.round(a - b); if (by && (g ? chart.closedV : chart.closedU)) move([c.piece[k]], g, by); }
    const from = c.piece[0].uv[0][dir];
    move(c.piece, dir, (c.x.way > 0 ? 0 : 1) - from);
    const end = c.piece.at(-1)!.uv.at(-1)![dir];
    if (Math.abs(end - (c.next.x.way > 0 ? 1 : 0)) > 1e-3) return null;
  }
  // how far along the line each corner is, all within one turn of each other when it closes that way too
  const round = dir ? chart.closedU : chart.closedV;
  const pos = (c: C) => { const q = c.piece[0].uv[0]; const a = dir ? -q[0] : q[1]; return round ? a - Math.floor(a + 1e-12) : a; };
  cs.sort((a, b) => pos(a) - pos(b));
  const m = cs.length, wall = (level: 0 | 1, a: number, b: number, pa: V3 | null, pb: V3 | null): Edge => {
    // (along the line, `a` to `b`: from the outline, or to the surface's end)
    const q = (x: number): UV => (dir ? [-x, level] : [level, x]);
    return { curve: null, sense: 1, ts: [0, 1], pts: [pa ?? [0, 0, 0], pb ?? [0, 0, 0]], uv: Array.from({ length: 9 }, (_, i) => q(a + ((b - a) * i) / 8)), seam: { dir, level, a: { at: dir ? -a : a, p: pa }, b: { at: dir ? -b : b, p: pb } } };
  };
  const out: Loop[] = [];
  if (!m) {
    // nothing crosses it: the whole line is in the face
    if (round) {
      if (dir) return null;
      out.push({ edges: [wall(1, 0, 1, null, null)], wu: 0, wv: 1 }, { edges: [wall(0, 1, 0, null, null)], wu: 0, wv: -1 });
    } else if (!dir && chart.poleLo && chart.poleHi) out.push({ edges: [wall(1, 0, 1, null, null), wall(0, 1, 0, null, null)], wu: 0, wv: 0 });
    else return null;
    for (const l of keep) shifted([l], dir, at);
    return [...out, ...keep];
  }
  const P = (c: C) => (c.piece[0].seam ? c.piece[0].seam.a.p : c.piece[0].pts[0]), seen = new Set<C>();
  for (const c0 of cs) {
    if (seen.has(c0)) continue;
    const edges: Edge[] = [];
    let c = c0, along0 = 0;
    for (let guard = 0; guard <= 2 * m; guard++) {
      seen.add(c);
      // (the piece, moved to carry on from where the last edge ended)
      const piece = c.piece;
      if (edges.length && round) { const a = edges.at(-1)!.uv.at(-1)!, b = piece[0].uv[0], g = dir ? 0 : 1, by = Math.round(a[g] - b[g]); if (by) move(piece, g as 0 | 1, by); }
      edges.push(...piece);
      const d = c.next!, k = cs.indexOf(d), here = (() => { const q = piece.at(-1)!.uv.at(-1)!; return dir ? -q[0] : q[1]; })();
      if (d.x.way > 0) {
        // reached the line going round: the face is beyond (above) it — on up to the next corner, or over the end
        const e = k + 1 < m ? cs[k + 1] : round ? cs[0] : null;
        if (e) { if (e.x.way > 0) return null; let to = pos(e); if (round) while (to < here - 1e-9) to += 1; edges.push(wall(1, here, to, P(d), P(e))); c = e; }
        else { if (dir || !chart.poleHi) return null; edges.push(wall(1, here, 1, P(d), null), wall(0, 1, here, null, P(d))); c = d; }
      } else {
        const e = k > 0 ? cs[k - 1] : round ? cs[m - 1] : null;
        if (e) { if (e.x.way < 0) return null; let to = pos(e); if (round) { while (to > here + 1e-9) to -= 1; while (here - to > 1 + 1e-9) to += 1; } edges.push(wall(0, here, to, P(d), P(e))); c = e; }
        else { if (dir || !chart.poleLo) return null; edges.push(wall(0, here, 0, P(d), null), wall(1, 0, here, null, P(d))); c = d; }
      }
      if (c === c0) { const a = edges.at(-1)!.uv.at(-1)!, b = edges[0].uv[0], g = dir ? 0 : 1; along0 = Math.round(a[g] - b[g]); break; }
      if (seen.has(c)) return null;
    }
    if (c !== c0) return null;
    out.push({ edges, wu: dir && round ? along0 : 0, wv: !dir && round ? along0 : 0 });
  }
  for (const l of keep) shifted([l], dir, at);
  return [...out, ...keep];
}

/** the surface started at `at` (in turns) round it, or round the other way */
function started(s: Surface, dir: 0 | 1, at: number): Surface {
  if (at < 1e-12 || at > 1 - 1e-12) return s;
  if (dir === 0) {
    if (s.axis) {
      const { o, z } = s.axis, a = 2 * Math.PI * at, c = Math.cos(a), n = Math.sin(a), P: number[] = [];
      for (let i = 0; i < s.P.length; i += 3) { const d = sub([s.P[i], s.P[i + 1], s.P[i + 2]], o), h = mul(z, dot(d, z)), r = sub(d, h); P.push(...add(add(o, h), add(mul(r, c), mul(cross(z, r), n)))); }
      return { ...s, P, ring: s.ring ? { ...s.ring, f: turnFrame(s.ring.f, a) } : undefined };
    }
    return startingAt(s, s.U[0] + (s.U[s.U.length - 1] - s.U[0]) * at);
  }
  if (s.ring) { const { f, R, r, phi } = s.ring, w = tubeAt(s, at) ?? phi + 2 * Math.PI * at; return torusSurface(f, R, r, w, w + 2 * Math.PI); }
  const t = startingAt(transposed(s), s.V[0] + (s.V[s.V.length - 1] - s.V[0]) * at);
  return { ...transposed(t), axis: s.axis };
}
/** the angle round a ring's tube of the point `at` along its parameter (which runs unevenly between quarter turns) */
function tubeAt(s: Surface, at: number): number | null {
  const { f, R, phi } = s.ring!, p = curveAt(rimOf(s), s.V[0] + (s.V[s.V.length - 1] - s.V[0]) * at), d = sub(p, f.o);
  const a = Math.atan2(dot(d, f.z), Math.hypot(dot(d, f.x), dot(d, f.y)) - R);
  const guess = phi + 2 * Math.PI * at;
  return a + 2 * Math.PI * Math.round((guess - a) / (2 * Math.PI));
}
/** a cone's surface carried on to its tip, at its far (`hi`) or near end */
function tipped(s: Surface, hi: boolean): Surface | null {
  if (!s.axis || s.q !== 1 || s.nv !== 2) return null;
  const { o, z } = s.axis, at = (i: number, j: number): V3 => { const k = 3 * (i * 2 + j); return [s.P[k], s.P[k + 1], s.P[k + 2]]; };
  const rho = (p: V3) => { const d = sub(p, o); return len(sub(d, mul(z, dot(d, z)))); };
  const a = rho(at(0, hi ? 0 : 1)), b = rho(at(0, hi ? 1 : 0));
  if (!(a > b + 1e-9)) return null;
  const P: number[] = [], k = a / (a - b);
  for (let i = 0; i < s.nu; i++) { const p = at(i, hi ? 0 : 1), q = at(i, hi ? 1 : 0), t = add(p, mul(sub(q, p), k)), d = sub(t, o), tip = add(o, mul(z, dot(d, z))); P.push(...(hi ? [...p, ...tip] : [...tip, ...p])); }
  return { ...s, P };
}

/** a ball turned so the face is easy on it: poles off the face, or at least clear of its outline. Itself when it's fine
 *  as it is; null when no way round will do */
function aimed(s: Surface, loops: Edge[][], chart: Chart): Surface | null {
  const { o, r } = s.ball!, z0 = s.axis!.z, pts = loops.flat().flatMap((e) => e.pts.map((p) => unit(sub(p, o))));
  const clear = (z: V3) => { let m = 0; for (const p of pts) m = Math.max(m, Math.abs(dot(p, z))); return 90 - (Math.asin(Math.min(1, m)) * 180) / Math.PI; };
  const how = (ch: Chart, c: number): number => {
    const ls = loops.map((es) => followed(es.map((e) => ({ ...e })), ch));
    if (ls.some((l) => !l)) return -Infinity;
    const L = ls as Loop[];
    if (!L.some((l) => l.wu) && area(L) > 0) { const g = gapIn(L, 0); if (g && g.wide > 0.01) return 1000 + Math.min(c, 40) + 40 * Math.min(g.wide, 0.25); }
    const at = bestCut(L, 0);
    if (at === null) return -Infinity;
    const h = hits(L, 0, at)!;
    return Math.min(c, 60) - 40 * (h.length - L.filter((l) => l.wu).length) - 5 * h.filter((x) => !x.corner && L[x.l].edges.length > 1).length;
  };
  const c0 = clear(z0), now = c0 > 3 ? how(chart, c0) : -Infinity;
  if (now > 1000) return s;
  const tries: V3[] = [z0];
  for (const es of loops) {
    let n: V3 = [0, 0, 0]; const q = es.flatMap((e) => e.pts);
    for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length]; n = add(n, cross(sub(a, o), sub(b, o))); }
    if (len(n) > 1e-9 * r * r) tries.push(unit(n));
  }
  let d: V3 = [0, 0, 0]; for (const p of pts) d = add(d, p);
  if (len(d) > 1e-6 * pts.length) { const f = frameOf(o, unit(d)); for (let i = 0; i < 6; i++) { const a = (Math.PI * i) / 6; tries.push(add(mul(f.x, Math.cos(a)), mul(f.y, Math.sin(a)))); } }
  tries.push([1, 0, 0], [0, 1, 0], [0, 0, 1]);
  for (let i = 0; i < 12; i++) { const h = (i + 0.5) / 12, a = i * 2.399963; const c = Math.sqrt(1 - h * h); tries.push([c * Math.cos(a), c * Math.sin(a), h]); }
  let best: Surface | null = now > -Infinity ? s : null, score = now;
  for (const z of tries) {
    const c = clear(z); if (c < 2) continue;
    const t = sphereSurface(frameOf(o, z), r), v = how(chartOf(t)!, c);
    if (v > score + 1e-6) { score = v; best = t; }
  }
  return best;
}
