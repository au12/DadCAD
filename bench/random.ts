// Random parts held to answers worked out without any CAD kernel: what DadCAD's booleans, meshes and STEP files give is
// compared with plain geometry. Seven ways to go about it, each a function the tests run a little of (tests/random.test.ts)
// and a script to run a lot of:
//   csgfuzz.ts   boxes, rods, cones, balls and rings, against what straight lines through the exact shape go in and out of
//   cubes.ts     boxes on a whole-number grid, against counting the cubes
//   copies.ts    parts against copies of themselves moved by a hair: joined it's the part, cut it's nothing
//   stepround.ts parts written as STEP, their seams taken out as other CAD programs write them, and read back
//   sketches.ts  closed outlines of lines, arcs and splines drawn as sketches and pushed, turned, swept and lofted, against the
//                outline's own area
//   shapes.ts    the closed shapes found in sketches of lines, circles, arcs, rectangles and splines dropped anywhere, against
//                filling the sheet in from the outside (no kernel in it at all)
//   meshround.ts parts out as an STL and back through the mesh import, against the part itself
// What's not right is said in one of a few words: "refused" (it says it can't), "invalid" (it says something's wrong with
// what came out), or how it's wrong without saying so, which is what none of them may ever be.
import { K, build } from "../tests/lib";
import { kernelFell } from "../src/kernel/geom/wasmlib/index";
import { noSeams, rounded } from "../tests/foreignstep";
import { meshMass, meshVolume } from "../src/kernel/verify";
import { splineBeziers, splinePoly } from "../src/core/spline";
import { findRegions, pointInRegion } from "../src/core/regions";
import { weld } from "../src/mesh2solid/mesh";
import { against, along, lines, make, mix, skinOff, total, words, type Prim } from "./csg";
import { meshToSolid } from "../src/mesh2solid/pipeline";
import { first, KINDS, pick, rnd, run, start, step } from "./steps";
import { rebuilt } from "../tests/rebuilt";

export interface Wrong { at: string; what: string; text: string; log?: unknown[] }
export interface Run { done: number; wrong: Wrong[]; ms: number; slowest: number; text: string }

/** the same numbers every time for one seed */
function dice(seed: number) {
  let s = seed * 7919 + 11;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  return { rnd, pick: <T>(l: readonly T[]): T => l[Math.floor(rnd() * l.length)], int: (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1)), half: (a: number, b: number) => Math.round((a + rnd() * (b - a)) * 2) / 2 };
}
/** a body as a mesh kept as a mesh */
export function asMesh(s: any): any {
  const m = s.mesh({ tolerance: 0.005, angularTolerance: 0.1 }), { V, F } = weld(Float64Array.from({ length: 3 * m.triangles.length }, (_, i) => m.vertices[3 * m.triangles[Math.floor(i / 3)] + (i % 3)]));
  const r = K.meshSolid(V, F);
  if (!r) throw new Error("its mesh isn't closed");
  return r;
}
/** a moment for the memory of shapes nobody holds any more to be given back: it's done between tasks */
const breathe = () => new Promise<void>((r) => setTimeout(r));
/** how the wrong ones add up, by what's wrong */
export const tally = (w: Wrong[]): string => JSON.stringify(w.reduce<Record<string, number>>((t, x) => ({ ...t, [x.what]: (t[x.what] ?? 0) + 1 }), {}));
/** wrong, and nothing said */
export const silent = (w: Wrong[]): Wrong[] => w.filter((x) => !/refused|invalid/.test(x.what));

/**
 * `parts` parts of `steps` operations each, on a half-millimetre grid, so that faces lie flush, touch along a line or run
 * round one axis all the time. `hair`: two in three of the pieces are put 0.000001 to 0.005 mm off it, as rounded files and
 * typed-in decimals leave them (walls that thin are real then, and too thin to look at both sides of: only what's inside
 * is compared). `mesh`: the part starts as a mesh kept as a mesh, and so stays one: everything is done on triangles.
 */
export async function csgRun(o: { mesh?: boolean;  parts: number; seed: number; from?: number; steps?: number; kinds?: Prim["k"][]; hair?: boolean; rays?: number; show?: (w: Wrong) => void }): Promise<Run & { volumes: number; worst: number }> {
  const { rnd, pick, half } = dice(o.seed), kinds = o.kinds ?? ["box", "cyl", "cyl", "cone", "ball", "ring"];
  const off = () => (rnd() < 0.5 ? -1 : 1) * 10 ** (-6 + 3.7 * rnd());
  const onGrid = (): Prim => {
    const k = pick(kinds), ax = pick([0, 1, 2, 2]) as 0 | 1 | 2, c = [half(-8, 8), half(-8, 8), half(-6, 8)];
    if (k === "box") return { k, ax: 2, c, p: [half(2, 12), half(2, 12), half(2, 12)] };
    if (k === "cyl") return { k, ax, c, p: [half(1, 6), half(2, 14)] };
    if (k === "ball") return { k, ax: 2, c, p: [half(1.5, 6)] };
    if (k === "cone") { const a = half(1, 6); let b = rnd() < 0.25 ? 0 : half(0.5, 5); if (b === a) b += 0.5; return { k, ax, c, p: [a, b, half(2, 10)] }; }
    const R = half(3, 7);
    return { k, ax, c, p: [R, half(1, Math.min(3, R - 1))] };
  };
  const piece = (): Prim => {
    const q = onGrid();
    if (!o.hair || rnd() < 1 / 3) return q;
    return { ...q, c: q.c.map((x) => (rnd() < 0.5 ? x + off() : x)), p: q.p.map((x) => (x > 0.4 && rnd() < 0.35 ? x + off() : x)) };
  };
  const wrong: Wrong[] = [], { xs, ys, cell } = lines(o.rays ?? 48);
  let done = 0, volumes = 0, ms = 0, slowest = 0, worst = 0;
  for (let n = 0; n < o.parts; n++) {
    await breathe();
    const base: Prim = { k: "box", ax: 2, c: [0, 0, 0], p: [half(10, 18), half(10, 18), half(6, 14)] }, log: [string, Prim][] = [["new", base]];
    // (to look at one part again: those before it are only drawn, not made)
    if (n < (o.from ?? 0)) { for (let j = 1; j <= (o.steps ?? 8); j++) { pick(["join", "join", "cut", "cut", "cut", "meet"]); piece(); } continue; }
    let want = xs.map((x, i) => along(base, x, ys[i])), s: any = o.mesh ? asMesh(make(base)) : make(base);
    for (let j = 1; j <= (o.steps ?? 8); j++) {
      const op = pick(["join", "join", "cut", "cut", "cut", "meet"]), q = piece();
      const next = want.map((w, i) => mix(w, along(q, xs[i], ys[i]), op)), V = next.reduce((a, l) => a + total(l), 0) * cell;
      if (V < (op === "meet" ? 150 : 30)) continue;
      log.push([op, q]); done++;
      const t0 = performance.now();
      let what = "", r: any = null, by = 0;
      try { const t = make(q); r = op === "join" ? s.fuse(t) : op === "cut" ? s.cut(t) : s.intersect(t); } catch { what = "refused"; }
      const took = performance.now() - t0;
      ms += took; slowest = Math.max(slowest, took);
      if (r) {
        const c = against(r, next, xs, ys, cell, log);
        by = c.off; what = r.isValid() && r.hasMaterial() ? c.why : "invalid";
        // (a thin sliver by a touching point is within a hair of both sides: a few mm²)
        if (!what && c.mesh && !o.hair) { const k = skinOff(c.mesh, [...log]); if (k.off > 0.01 * k.area + 8) { what = "skin wrong"; by = k.off; } }
        if (!what) { worst = Math.max(worst, by / V); if (Math.abs(r.volume() - c.held) > 0.015 * c.held + 1) volumes++; }
      }
      if (what) {
        const w = { at: `${n}.${j}`, what: `${op} ${what}`, text: `off by ${by.toFixed(1)} of ${V.toFixed(0)}: ${words(q)}`, log: [...log] };
        wrong.push(w); o.show?.(w); log.pop();
        continue;
      }
      s = r; want = next;
    }
  }
  return { done, wrong, ms, slowest, volumes, worst, text: `${done} operations, ${wrong.length} not right ${tally(wrong)}, ${silent(wrong).length} of them without a word; ${(ms / Math.max(1, done)).toFixed(1)} ms each, slowest ${slowest.toFixed(0)}; the kernel's own volume wrong ${volumes} times; the rest within ${(worst * 100).toFixed(2)}%` };
}

/** `parts` parts of ten boxes each, corners on whole numbers from 0 to 12: the volume and the number of pieces, counted */
export async function cubesRun(o: { parts: number; seed: number; show?: (w: Wrong) => void }): Promise<Run> {
  const G = 12, { rnd, int } = dice(o.seed), at = (x: number, y: number, z: number) => (x * G + y) * G + z;
  type B = { a: number[]; b: number[] };
  const put = (g: Uint8Array, q: B, f: (inside: boolean, was: boolean) => boolean) => {
    for (let x = 0; x < G; x++) for (let y = 0; y < G; y++) for (let z = 0; z < G; z++) {
      const i = at(x, y, z);
      g[i] = f(x >= q.a[0] && x < q.b[0] && y >= q.a[1] && y < q.b[1] && z >= q.a[2] && z < q.b[2], g[i] > 0) ? 1 : 0;
    }
    return g;
  };
  // cubes that share a side are one piece; an edge or a corner isn't enough
  const pieces = (g: Uint8Array) => {
    const seen = new Uint8Array(g.length);
    let n = 0;
    for (let i = 0; i < g.length; i++) {
      if (!g[i] || seen[i]) continue;
      n++; seen[i] = 1;
      for (const todo = [i]; todo.length;) {
        const k = todo.pop()!, p = [Math.floor(k / G / G), Math.floor(k / G) % G, k % G];
        for (let d = 0; d < 6; d++) {
          const q = p.slice(); q[d >> 1] += d & 1 ? 1 : -1;
          if (q.some((v) => v < 0 || v >= G)) continue;
          const j = at(q[0], q[1], q[2]);
          if (g[j] && !seen[j]) { seen[j] = 1; todo.push(j); }
        }
      }
    }
    return n;
  };
  const wrong: Wrong[] = [];
  let done = 0, ms = 0, slowest = 0;
  for (let k = 0; k < o.parts; k++) {
    await breathe();
    const b0: B = { a: [int(0, 3), int(0, 3), int(0, 3)], b: [int(8, G), int(8, G), int(8, G)] };
    let g = put(new Uint8Array(G ** 3), b0, (i) => i), s: any = K.boxBetween(b0.a as any, b0.b as any);
    const log: unknown[] = [["new", b0]];
    for (let j = 0; j < 10; j++) {
      const op = ["join", "cut", "cut", "cut", "meet"][int(0, rnd() < 0.85 ? 3 : 4)], a = [int(0, G - 1), int(0, G - 1), int(0, G - 1)], q: B = { a, b: a.map((v) => int(v + 1, Math.min(G, v + 1 + int(1, 8)))) };
      const h = put(g.slice(), q, (i, was) => (op === "join" ? i || was : op === "cut" ? was && !i : was && i)), want = h.reduce((x, y) => x + y, 0);
      if (!want) continue;
      done++; log.push([op, q]);
      const t0 = performance.now();
      let what = "", r: any = null, text = "";
      try {
        const t = K.boxBetween(q.a as any, q.b as any);
        r = op === "join" ? s.fuse(t) : op === "cut" ? s.cut(t) : s.intersect(t);
        const took = performance.now() - t0; ms += took; slowest = Math.max(slowest, took);
        const v = r.volume(), mv = meshVolume(r.mesh({ tolerance: 0.1, angularTolerance: 0.5 })), n = r.solids().length, p = pieces(h);
        text = `${v.toFixed(2)}, by its triangles ${mv.toFixed(2)}, should be ${want}; ${n} pieces, should be ${p}`;
        what = !r.isValid() ? "invalid" : Math.abs(v - want) > 0.01 ? "volume wrong" : Math.abs(mv - want) > 0.01 ? "triangles wrong" : n !== p ? "pieces wrong" : "";
      } catch (e: any) { what = "refused"; text = String(e.message).slice(0, 90); }
      if (what) { const w = { at: `${k}.${j}`, what: `${op} ${what}`, text, log: [...log] }; wrong.push(w); o.show?.(w); if (!r) { log.pop(); continue; } break; }
      s = r; g = h;
    }
  }
  return { done, wrong, ms, slowest, text: `${done} booleans, ${wrong.length} not right ${tally(wrong)}, ${silent(wrong).length} of them without a word; ${(ms / Math.max(1, done)).toFixed(1)} ms each` };
}

/**
 * `parts` parts of twelve pieces each on a grid of columns, every one flush with the last: blocks, rods and sleeves down the
 * middle of a column, and blocks with those taken out of them. A column's middle, the sleeve round it and what's round that
 * are counted apart, so the volume and the number of pieces are known exactly. What this is for is faces that lie on one
 * another, flat and round, looking the same way and opposite ways, with holes in them: a sleeve put back in half a hole had
 * the wrong volume until v0.28, and nothing else the random checks make has that.
 */
export async function boresRun(o: { parts: number; seed: number; show?: (w: Wrong) => void }): Promise<Run> {
  const NX = 4, NY = 3, NZ = 5, W = 10, H = 4, R = [2.5, 3.5], { int, pick } = dice(o.seed), at = (x: number, y: number, z: number, c: number) => 3 * ((x * NY + y) * NZ + z) + c;
  // (0: the middle, 1: the sleeve, 2: what's round them)
  const size = [Math.PI * R[0] ** 2 * H, Math.PI * (R[1] ** 2 - R[0] ** 2) * H, (W * W - Math.PI * R[1] ** 2) * H];
  const KINDS = { block: [1, 1, 1], rod: [1, 0, 0], fat: [1, 1, 0], sleeve: [0, 1, 0], bored: [0, 1, 1], wide: [0, 0, 1] } as const;
  type Q = { kind: keyof typeof KINDS; a: number[]; b: number[] };
  const put = (g: Uint8Array, q: Q, f: (inside: boolean, was: boolean) => boolean) => {
    for (let x = 0; x < NX; x++) for (let y = 0; y < NY; y++) for (let z = 0; z < NZ; z++) for (let c = 0; c < 3; c++) {
      const i = at(x, y, z, c), box = x >= q.a[0] && x < q.b[0] && y >= q.a[1] && y < q.b[1] && z >= q.a[2] && z < q.b[2];
      g[i] = f(box && KINDS[q.kind][c] > 0, g[i] > 0) ? 1 : 0;
    }
    return g;
  };
  const make = (q: Q): any => {
    const rod = (r: number, x: number, y: number) => K.cylinder(r, (q.b[2] - q.a[2]) * H, [(x + 0.5) * W, (y + 0.5) * W, q.a[2] * H], [0, 0, 1]) as any;
    if (q.kind === "rod" || q.kind === "fat" || q.kind === "sleeve") { const s = rod(R[q.kind === "rod" ? 0 : 1], q.a[0], q.a[1]); return q.kind === "sleeve" ? s.cut(rod(R[0], q.a[0], q.a[1])) : s; }
    let s: any = K.boxBetween([q.a[0] * W, q.a[1] * W, q.a[2] * H], [q.b[0] * W, q.b[1] * W, q.b[2] * H]);
    if (q.kind !== "block") for (let x = q.a[0]; x < q.b[0]; x++) for (let y = q.a[1]; y < q.b[1]; y++) s = s.cut(rod(R[q.kind === "bored" ? 0 : 1], x, y));
    return s;
  };
  // joined through a side they share: each to the next one out, or to its own kind above; an edge isn't enough
  const pieces = (g: Uint8Array) => {
    const seen = new Uint8Array(g.length);
    let n = 0;
    for (let s = 0; s < g.length; s++) {
      if (!g[s] || seen[s]) continue;
      n++; seen[s] = 1;
      for (const todo = [s]; todo.length;) {
        const i = todo.pop()!, c = i % 3, z = Math.floor(i / 3) % NZ, y = Math.floor(i / 3 / NZ) % NY, x = Math.floor(i / 3 / NZ / NY);
        for (const [p, q, r, d] of [[x, y, z, c - 1], [x, y, z, c + 1], [x, y, z - 1, c], [x, y, z + 1, c], ...(c < 2 ? [] : [[x - 1, y, z, 2], [x + 1, y, z, 2], [x, y - 1, z, 2], [x, y + 1, z, 2]])]) {
          if (p < 0 || q < 0 || r < 0 || d < 0 || p >= NX || q >= NY || r >= NZ || d > 2) continue;
          const t = at(p, q, r, d);
          if (g[t] && !seen[t]) { seen[t] = 1; todo.push(t); }
        }
      }
    }
    return n;
  };
  const wrong: Wrong[] = [];
  let done = 0, ms = 0, slowest = 0;
  for (let k = 0; k < o.parts; k++) {
    await breathe();
    const piece = (): Q => {
      const kind = pick(["block", "rod", "fat", "sleeve", "sleeve", "bored", "wide"] as const), a = [int(0, NX - 1), int(0, NY - 1), int(0, NZ - 1)];
      return { kind, a, b: KINDS[kind][2] ? [int(a[0] + 1, NX), int(a[1] + 1, NY), int(a[2] + 1, NZ)] : [a[0] + 1, a[1] + 1, int(a[2] + 1, NZ)] };
    };
    const b0: Q = { kind: pick(["block", "bored", "wide"] as const), a: [0, 0, int(0, 1)], b: [int(2, NX), int(2, NY), int(3, NZ)] };
    let g = put(new Uint8Array(NX * NY * NZ * 3), b0, (i) => i), s: any = make(b0);
    const log: unknown[] = [["new", b0]];
    for (let j = 0; j < 12; j++) {
      const op = pick(["join", "join", "cut", "cut", "cut", "cut", "join", "meet"] as const), q = piece();
      const h = put(g.slice(), q, (i, was) => (op === "join" ? i || was : op === "cut" ? was && !i : was && i));
      let want = 0; h.forEach((v, i) => { if (v) want += size[i % 3]; });
      if (!want) continue;
      done++; log.push([op, q]);
      let what = "", r: any = null, text = "";
      try {
        const t = make(q), t0 = performance.now();
        r = op === "join" ? s.fuse(t) : op === "cut" ? s.cut(t) : s.intersect(t);
        const took = performance.now() - t0; ms += took; slowest = Math.max(slowest, took);
        const v = r.volume(), mv = meshVolume(r.mesh({ tolerance: 0.02, angularTolerance: 0.1 })), n = r.solids().length, p = pieces(h);
        text = `${v.toFixed(3)}, by its triangles ${mv.toFixed(1)}, should be ${want.toFixed(3)}; ${n} pieces, should be ${p}`;
        // (a circle of 63 sides is a sixth of a percent smaller)
        what = !r.isValid() ? "invalid" : Math.abs(v - want) > 1e-6 * want ? "volume wrong" : Math.abs(mv - want) > 0.004 * NX * NY * NZ * (size[0] + size[1]) ? "triangles wrong" : n !== p ? "pieces wrong" : "";
      } catch (e: any) { what = "refused"; text = String(e.message).slice(0, 90); }
      if (what) { const w = { at: `${k}.${j}`, what: `${op} ${what}`, text, log: [...log] }; wrong.push(w); o.show?.(w); if (!r) { log.pop(); continue; } break; }
      s = r; g = h;
    }
  }
  return { done, wrong, ms, slowest, text: `${done} booleans, ${wrong.length} not right ${tally(wrong)}, ${silent(wrong).length} of them without a word; ${(ms / Math.max(1, done)).toFixed(1)} ms each` };
}

/**
 * `parts` parts, each joined with, cut by and overlapped with a copy of itself: in the same place, or moved by 0.00000001 to
 * 0.01 mm and in two of five turned by as little. Every face lies on another or a hair off it, the worst there is for a kernel,
 * and the answer is known: the part, nothing, the part, give or take that hair all over its skin. A refusal is a fair answer; a
 * kernel that falls (`KernelFell`) isn't, and it's what this is for: the bugs that read freed memory showed here.
 */
export async function copiesRun(o: { parts: number; seed: number; show?: (w: Wrong) => void }): Promise<Run> {
  const { rnd, pick, half } = dice(o.seed), wrong: Wrong[] = [];
  const piece = (): Prim => {
    const k = pick(["box", "cyl", "cyl", "cone", "ball"] as const), ax = pick([0, 1, 2, 2]) as 0 | 1 | 2, c = [half(-8, 8), half(-8, 8), half(-6, 8)];
    if (k === "box") return { k, ax: 2, c, p: [half(2, 12), half(2, 12), half(2, 12)] };
    if (k === "cyl") return { k, ax, c, p: [half(1, 6), half(2, 14)] };
    if (k === "ball") return { k, ax: 2, c, p: [half(1.5, 6)] };
    const a = half(1, 6); let b = half(0.5, 5); if (a === b) b += 0.5;
    return { k, ax, c, p: [a, b, half(2, 10)] };
  };
  let done = 0, ms = 0, slowest = 0;
  for (let n = 0; n < o.parts; n++) {
    await breathe();
    const base: Prim = { k: "box", ax: 2, c: [0, 0, 0], p: [half(10, 18), half(10, 18), half(6, 14)] }, log: unknown[] = [["new", base]];
    let p: any = make(base);
    for (let j = pick([1, 2, 3, 4]); j > 0; j--) {
      const q = piece(), op = pick(["join", "cut"]);
      try { const r: any = op === "join" ? p.fuse(make(q)) : p.cut(make(q)); if (r.hasMaterial() && r.isValid()) { p = r; log.push([op, q]); } } catch { /* one piece less */ }
    }
    const V = p.volume(), A = p.area(), d = rnd() < 0.2 ? 0 : 10 ** (-8 + 6 * rnd()), turn = d && rnd() < 0.4 ? d / 10 : 0, dir = pick([[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.6, 0.8, 0], [0.48, 0.6, 0.64]]);
    let q: any = p.clone().translate(dir.map((x) => x * d));
    if (turn) q = q.rotate((turn * 180) / Math.PI, [0, 0, 0], pick([[1, 0, 0], [0, 1, 0], [0, 0, 1]]));
    for (const op of ["join", "cut", "meet"]) {
      done++;
      const t0 = performance.now(), want = op === "cut" ? 0 : V, room = 4 * A * (d + turn * 20) + 1e-6 * V + 1e-3;
      let what = "", text = "";
      try {
        const r = op === "join" ? p.fuse(q) : op === "cut" ? p.cut(q) : p.intersect(q), v = r.hasMaterial() ? r.volume() : 0;
        if (Math.abs(v - want) > room) { what = "wrong"; text = `${v.toFixed(4)} mm³, should be ${want.toFixed(4)} give or take ${room.toExponential(1)}`; }
      } catch (e: any) { what = kernelFell() ? "FELL" : "refused"; text = String(e.message).slice(0, 90); }
      const took = performance.now() - t0; ms += took; slowest = Math.max(slowest, took);
      if (what) { const w = { at: `${n}`, what: `${op} ${what}`, text: `moved ${d.toExponential(1)} mm, turned ${turn.toExponential(1)}: ${text}`, log: [...log] }; wrong.push(w); o.show?.(w); }
      if (what.endsWith("FELL")) return { done, wrong, ms, slowest, text: `the kernel fell at part ${n}` };
    }
  }
  return { done, wrong, ms, slowest, text: `${done} booleans of a part and a copy of it, ${wrong.length} not made ${tally(wrong)}, ${silent(wrong).length} of them without a word; ${(ms / Math.max(1, done)).toFixed(1)} ms each` };
}

/** `parts` round parts put together at random, written as STEP and read back: with their seams taken out (`seams: false`), as
 *  most other CAD programs write them, and every number rounded to `digits` */
export async function stepRun(o: { parts: number; seed: number; seams?: boolean; digits?: number; show?: (w: Wrong) => void; save?: (at: string, text: string) => void }): Promise<Run & { seams: number }> {
  const { rnd, pick } = dice(o.seed), R = (a: number, b: number) => Math.round((a + (b - a) * rnd()) * 10) / 10;
  const XZ: any = { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] }, fine = { tolerance: 0.01, angularTolerance: 0.12 }, size = (s: any) => meshMass(s.mesh(fine)).volume;
  const turned = (p: any) => p.close().revolve(XZ, [0, 0, 1], {});
  const piece = (): { k: string; s: any } => {
    const k = pick(["box", "rod", "rod", "cone", "tip", "ball", "ball", "ring", "knob"]);
    let s: any;
    if (k === "box") s = K.box(R(6, 20), R(6, 20), R(6, 20));
    else if (k === "rod") s = K.cylinder(R(2, 9), R(6, 24));
    else if (k === "cone") { const h = R(5, 18); s = turned((K.pen([0, 0]) as any).hLine(R(3, 9)).lineTo([R(1, 9), h]).lineTo([0, h])); }
    else if (k === "tip") s = turned((K.pen([0, 0]) as any).hLine(R(3, 9)).lineTo([0, R(6, 18)]));
    else if (k === "ball") s = K.sphere(R(4, 10));
    else if (k === "ring") { const a = R(6, 11), r = R(1, 4); s = turned((K.pen([a + r, 0]) as any).arcTo([a - r, 0], [a, r]).arcTo([a + r, 0], [a, -r])); }
    else { const h = R(6, 16); s = turned((K.pen([0, 0]) as any).hLine(R(4, 9)).bezierTo([0, h], [R(8, 14), h * 0.4], [R(3, 8), h])); }
    if (rnd() < 0.7) s = s.rotate(pick([90, 180, 37, 12, 64]), [0, 0, 0], pick([[1, 0, 0], [0, 1, 0], [0.6, 0.8, 0]]));
    return { k, s: s.translate([R(-7, 7), R(-7, 7), R(-7, 7)]) };
  };
  const wrong: Wrong[] = [];
  let done = 0, ms = 0, slowest = 0, seams = 0;
  for (let i = 0; i < o.parts; i++) {
    await breathe();
    let s: any, log = "";
    try {
      const p = piece(); s = p.s; log = p.k;
      for (let j = 0, m = 1 + Math.floor(rnd() * 3); j < m; j++) {
        const q = piece(), op = pick(["fuse", "cut", "cut", "intersect"]), r = s[op](q.s);
        if (r.isValid() && r.solids().length && size(r) > 20) { s = r; log += ` ${op} ${q.k}`; }
      }
    } catch { continue; }  // (csgfuzz's business)
    const want = size(s), held = s.volume();
    if (Math.abs(held - want) > 0.01 * want) continue;  // (and a part whose own volume SMLib can't add up)
    done++;
    const t0 = performance.now();
    let what = "", text = "", file = "";
    try {
      file = await K.exportStep([{ shape: s, name: "part" }]).text();
      if (!o.seams) { const n = noSeams(file); file = n.text; seams += n.cut; }
      if (o.digits) file = rounded(file, o.digits);
      const r: any = await K.importStep(new TextEncoder().encode(file)), v = size(r), n = r.solids().length;
      text = `${v.toFixed(1)} for ${want.toFixed(1)}, ${n} pieces for ${s.solids().length}`;
      what = !r.isValid() ? "invalid" : n !== s.solids().length ? "pieces wrong" : Math.abs(v - want) > 3e-3 * want + 0.05 ? "size wrong" : "";
    } catch (e: any) { what = "refused"; text = String(e.message).slice(0, 110); }
    const took = performance.now() - t0; ms += took; slowest = Math.max(slowest, took);
    if (what) { const w = { at: String(i), what, text: `${log}: ${text}` }; wrong.push(w); o.show?.(w); o.save?.(w.at, file); }
  }
  return { done, wrong, ms, slowest, seams, text: `${done} parts, ${seams} seams taken out, ${wrong.length} not right ${tally(wrong)}, ${silent(wrong).length} of them without a word; ${(ms / Math.max(1, done)).toFixed(0)} ms each` };
}

/** an outline: corners, and between each and the next a line (bend 0), an arc that turns this many degrees (bulging out when
 *  positive), or a spline through the points of `via` */
type Outline = { p: [number, number][]; bend: number[]; via: ([number, number][] | null)[] };
const DEG = Math.PI / 180;
/** the middle and radius of the arc from a to b that turns `t` degrees, bulging to the right of the way from a to b */
function arcOf(a: number[], b: number[], t: number) {
  const dx = b[0] - a[0], dy = b[1] - a[1], half = (Math.abs(t) * DEG) / 2, r = Math.hypot(dx, dy) / 2 / Math.sin(half), up = r * Math.cos(half) * Math.sign(t);
  const L = Math.hypot(dx, dy), nx = dy / L, ny = -dx / L;
  return { c: [(a[0] + b[0]) / 2 - nx * up, (a[1] + b[1]) / 2 - ny * up], r };
}
/** the outline as points, `n` to an arc */
function drawn(o: Outline, n: number): [number, number][] {
  const out: [number, number][] = [];
  o.p.forEach((a, i) => {
    const b = o.p[(i + 1) % o.p.length], t = o.bend[i], via = o.via[i];
    if (via) { const q = splinePoly(splineBeziers([a, ...via, b]), Math.ceil(n / 2)) as [number, number][]; out.push(...q.slice(0, -1)); return; }
    out.push(a);
    if (!t) return;
    const { c } = arcOf(a, b, t), x = a[0] - c[0], y = a[1] - c[1];
    for (let k = 1; k < n; k++) { const w = (t * DEG * k) / n, C = Math.cos(w), S = Math.sin(w); out.push([c[0] + x * C - y * S, c[1] + x * S + y * C]); }
  });
  return out;
}
/** eight points of Gauss's rule on 0…1: exact for what a cubic's area and middle take */
const GAUSS = [[0.1834346424956498, 0.362683783378362], [0.525532409916329, 0.3137066458778873], [0.7966664774136267, 0.2223810344533745], [0.9602898564975363, 0.1012285362903763]].flatMap(([x, w]) => [[0.5 - x / 2, w / 2], [0.5 + x / 2, w / 2]]);
/** its area and its middle, exactly: the corners' polygon and, over each arc or spline, what lies between it and its chord */
function areaOf(o: Outline): { A: number; x: number; y: number } {
  let A = 0, X = 0, Y = 0;
  o.p.forEach((a, i) => {
    const b = o.p[(i + 1) % o.p.length], t = o.bend[i], w = a[0] * b[1] - b[0] * a[1];
    A += w / 2; X += (w * (a[0] + b[0])) / 6; Y += (w * (a[1] + b[1])) / 6;
    if (o.via[i]) {
      const along = (q: number[], d: number[], k: number) => { A += (k * (q[0] * d[1] - q[1] * d[0])) / 2; X += (k * q[0] * q[0] * d[1]) / 2; Y -= (k * q[1] * q[1] * d[0]) / 2; }, d = [b[0] - a[0], b[1] - a[1]];
      for (const [u, g] of GAUSS) along([a[0] + d[0] * u, a[1] + d[1] * u], d, -g);
      for (const c of splineBeziers([a, ...o.via[i]!, b])) for (const [u, g] of GAUSS) { const v = 1 - u, at = (k: number) => v * v * v * c[0][k] + 3 * v * v * u * c[1][k] + 3 * v * u * u * c[2][k] + u * u * u * c[3][k], to = (k: number) => 3 * (v * v * (c[1][k] - c[0][k]) + 2 * v * u * (c[2][k] - c[1][k]) + u * u * (c[3][k] - c[2][k])); along([at(0), at(1)], [to(0), to(1)], g); }
      return;
    }
    if (!t) return;
    const { c, r } = arcOf(a, b, t), th = Math.abs(t) * DEG, s = Math.sign(t), S = (s * r * r * (th - Math.sin(th))) / 2;
    // (the slice's own middle lies out from the arc's along the way it bulges)
    const d = (4 * r * Math.sin(th / 2) ** 3) / (3 * (th - Math.sin(th))), dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
    A += S; X += S * (c[0] + (s * d * dy) / L); Y += S * (c[1] - (s * d * dx) / L);
  });
  return { A, x: X / A, y: Y / A };
}
/** does it cross or nearly touch itself? */
function tangled(p: [number, number][], gap: number): boolean {
  const n = p.length, near = (q: number[], a: number[], b: number[]) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy))); return Math.hypot(q[0] - a[0] - t * dx, q[1] - a[1] - t * dy); };
  const at = [0]; for (let i = 0; i < n; i++) at.push(at[i] + Math.hypot(p[(i + 1) % n][0] - p[i][0], p[(i + 1) % n][1] - p[i][1]));
  for (let i = 0; i < n; i++) for (let j = i + 2; j < n; j++) {
    // (how far apart round the outline: what's near along it may be near)
    const d = Math.min(at[j] - at[i + 1], at[n] - at[j + 1] + at[i]);
    const a = p[i], b = p[(i + 1) % n], c = p[j], e = p[(j + 1) % n]; if (b === c || e === a) continue;
    if (Math.min(near(a, c, e), near(b, c, e), near(c, a, b), near(e, a, b)) < (d > 3 * gap ? gap : 1e-3)) return true;
    const side = (u: number[], v: number[], w: number[]) => Math.sign((v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]));
    if (side(a, b, c) !== side(a, b, e) && side(c, e, a) !== side(c, e, b)) return true;
  }
  return false;
}
/**
 * `outlines` closed outlines of three to eight lines, arcs and splines (arcs of 15° to 330°, starting anywhere), one in three with a
 * round hole, each drawn as a sketch on some plane and put through the steps a sketch feeds: pushed out one way, both ways
 * or two ways, turned round an axis beside it, swept along a line or a bend, lofted to a smaller copy of itself. What
 * each must weigh follows from the outline's area and its middle.
 */
export async function sketchRun(o: { outlines: number; seed: number; steps?: string[]; splines?: boolean; show?: (w: Wrong) => void }): Promise<Run & { worst: number }> {
  const { rnd, pick, int, half } = dice(o.seed), wrong: Wrong[] = [];
  const planes: any[] = [{ origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, 0, 1] }, { origin: [0, 0, 0], xDir: [1, 0, 0], normal: [0, -1, 0] }, { origin: [0, 0, 0], xDir: [0, 1, 0], normal: [1, 0, 0] }, { origin: [3, -2, 5], xDir: [0.8, 0.6, 0], normal: [0, 0, -1] }, { origin: [1, 2, 3], xDir: [2 / 3, 2 / 3, 1 / 3], normal: [-2 / 3, 1 / 3, 2 / 3] }];
  const sketch = (id: string, l: Outline, hole: number, k: number, plane: any) => {
    const pts: any[] = l.p.map(([x, y], i) => ({ id: `p${i}`, x: x * k, y: y * k })), ents: any[] = [];
    l.p.forEach((a, i) => {
      const j = (i + 1) % l.p.length, t = l.bend[i];
      if (l.via[i]) { l.via[i]!.forEach(([x, y], q) => pts.push({ id: `v${i}-${q}`, x: x * k, y: y * k })); ents.push({ id: `e${i}`, kind: "spline", pts: [`p${i}`, ...l.via[i]!.map((_, q) => `v${i}-${q}`), `p${j}`] }); return; }
      if (!t) { ents.push({ id: `e${i}`, kind: "line", p1: `p${i}`, p2: `p${j}` }); return; }
      const { c, r } = arcOf(a, l.p[j], t); pts.push({ id: `c${i}`, x: c[0] * k, y: c[1] * k });
      ents.push(t > 0 ? { id: `e${i}`, kind: "arc", c: `c${i}`, s: `p${i}`, e: `p${j}`, r: r * k } : { id: `e${i}`, kind: "arc", c: `c${i}`, s: `p${j}`, e: `p${i}`, r: r * k });
    });
    if (hole) { pts.push({ id: "h", x: 0, y: 0 }); ents.push({ id: "hole", kind: "circle", c: "h", r: hole * k }); }
    return { id, name: id, type: "sketch", plane, points: pts, entities: ents, constraints: [] };
  };
  let done = 0, ms = 0, slowest = 0, worst = 0;
  for (let n = 0; n < o.outlines; n++) {
    await breathe();
    // corners round the middle, each its own distance out; then arcs where they don't tangle it
    const m = int(3, 8), turn = rnd() * 360, l: Outline = { p: [], bend: [], via: [] };
    for (let i = 0; i < m; i++) { const a = (turn + ((i + 0.6 * (rnd() - 0.5)) * 360) / m) * DEG, r = half(4, 12); l.p.push([r * Math.cos(a), r * Math.sin(a)]); l.bend.push(0); l.via.push(null); }
    if (rnd() < 0.4) l.p = l.p.map(([x, y]) => [Math.round(2 * x) / 2, Math.round(2 * y) / 2]);
    if (tangled(drawn(l, 24), 0.4) || areaOf(l).A < 10) continue;
    for (let i = 0; i < m; i++) if (rnd() < 0.6) {
      const was = l.bend[i];
      for (let go = 0; go < 4; go++) { l.bend[i] = (rnd() < 0.65 ? 1 : -1) * pick([15, 45, 90, 120, 180, 200, 240, 270, 300, 330]); if (!tangled(drawn(l, 24), 0.4)) break; l.bend[i] = was; }
    }
    if (o.splines !== false) for (let i = 0; i < m; i++) if (!l.bend[i] && rnd() < 0.4) {
      const a = l.p[i], b = l.p[(i + 1) % m], d = [b[0] - a[0], b[1] - a[1]], k = int(1, 3);
      l.via[i] = Array.from({ length: k }, (_, q) => { const f = (q + 1) / (k + 1), w = 0.35 * (rnd() - 0.5); return [a[0] + d[0] * f + d[1] * w, a[1] + d[1] * f - d[0] * w] as [number, number]; });
      if (tangled(drawn(l, 24), 0.4)) l.via[i] = null;
    }
    if (areaOf(l).A < 10 || tangled(drawn(l, 200), 0.02)) continue;  // (a deep arc turned it inside out, or two only just cross)
    const straightOn = l.p.filter((q, i) => { const a = l.p[(i + m - 1) % m], b = l.p[(i + 1) % m]; return !l.bend[i] && !l.bend[(i + m - 1) % m] && !l.via[i] && !l.via[(i + m - 1) % m] && Math.abs((q[0] - a[0]) * (b[1] - q[1]) - (q[1] - a[1]) * (b[0] - q[0])) < 1e-9; }).length;
    let hole = 0;
    if (rnd() < 0.33) { const line = drawn(l, 48), room = Math.min(...line.map((q, i) => { const b = line[(i + 1) % line.length], dx = b[0] - q[0], dy = b[1] - q[1], t = Math.max(0, Math.min(1, -(q[0] * dx + q[1] * dy) / (dx * dx + dy * dy))); return Math.hypot(q[0] + t * dx, q[1] + t * dy); })); let inside = false; line.forEach((a, i) => { const b = line[(i + 1) % line.length]; if (a[1] > 0 !== b[1] > 0 && (0 - a[1]) * (b[0] - a[0]) / (b[1] - a[1]) + a[0] > 0) inside = !inside; }); if (inside && room > 1.4) hole = Math.floor((room - 0.4) * 2) / 2; }
    const g = areaOf(l), A = g.A - Math.PI * hole * hole, x = (g.A * g.x) / A, reach = Math.max(...drawn(l, 48).map((q) => Math.hypot(q[0], q[1]))), plane = pick(planes);
    // (a point inside it that isn't in the hole: beside the first line of it)
    const line = drawn(l, 24), mid = line.map((q, i) => { const b = line[(i + 1) % line.length], L = Math.hypot(b[0] - q[0], b[1] - q[1]); return [(q[0] + b[0]) / 2 - (0.1 * (b[1] - q[1])) / L, (q[1] + b[1]) / 2 + (0.1 * (b[0] - q[0])) / L] as [number, number]; }), seed = mid[0];
    const profile = { sketch: "s", seeds: [seed] }, base = sketch("s", l, hole, 1, plane), h = half(1, 20);
    const at = (q: any, z: number) => { const nz = q.normal; return { ...q, origin: q.origin.map((v: number, i: number) => v + nz[i] * z) }; };
    const steps: Record<string, () => { features: any[]; want: number; faces?: number }> = {
      push: () => { const mode = pick(["one", "symmetric", "two"]), h2 = half(1, 9); return { features: [base, { id: "x", name: "x", type: "extrude", profile, mode, distance: String(h), distance2: String(h2), taper: "0", flip: rnd() < 0.3, op: "new", targets: [] }], want: A * (mode === "two" ? h + h2 : h), faces: m - straightOn + 2 + (hole ? 1 : 0) + l.via.reduce((q, v) => q + (v?.length ?? 0), 0) }; },
      turn: () => { const off = reach + half(0.5, 6), a = pick([360, 360, 90, 180, 200, 37]), over = ([u, v]: [number, number]) => [u + off, v] as [number, number], q = { ...l, p: l.p.map(over), via: l.via.map((w) => w && w.map(over)) }, k: any = sketch("s", q, 0, 1, plane); if (hole) { k.points.push({ id: "h", x: off, y: 0 }); k.entities.push({ id: "hole", kind: "circle", c: "h", r: hole }); } return { features: [k, { id: "x", name: "x", type: "revolve", profile: { sketch: "s", seeds: [[seed[0] + off, seed[1]]] }, axis: "Y", angle: String(a), op: "new", targets: [] }], want: a * DEG * A * (x + off) }; },
      sweep: () => {
        // (the path in the plane of the outline's own up and its x: straight up, or bending over towards −x round an axis along y)
        const y = [0, 1, 2].map((i) => plane.normal[(i + 1) % 3] * plane.xDir[(i + 2) % 3] - plane.normal[(i + 2) % 3] * plane.xDir[(i + 1) % 3]), side = { origin: plane.origin, xDir: plane.xDir, normal: y.map((v) => -v) }, R = reach + half(2, 20), t = pick([0, 60, 90]);
        const path = { id: "q", name: "q", type: "sketch", plane: side, points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: t ? -R + R * Math.cos(t * DEG) : 0, y: t ? R * Math.sin(t * DEG) : h }, { id: "c", x: -R, y: 0 }], entities: [t ? { id: "e", kind: "arc", c: "c", s: "a", e: "b", r: R } : { id: "e", kind: "line", p1: "a", p2: "b" }], constraints: [] };
        return { features: [base, path, { id: "x", name: "x", type: "sweep", profile, path: "q", frenet: false, op: "new", targets: [] }], want: t ? t * DEG * A * (x + R) : A * h };
      },
      loft: () => { const k = pick([0.5, 0.75, 1, 1.25]); return { features: [sketch("s", l, 0, 1, plane), sketch("u", l, 0, k, at(plane, h)), { id: "x", name: "x", type: "loft", sections: ["s", "u"], ruled: true, op: "new", targets: [] }], want: (g.A * h * (1 + k + k * k)) / 3 }; },
    };
    for (const step of o.steps ?? Object.keys(steps)) {
      const f = steps[step](), t0 = performance.now(); let what = "", text = "";
      try {
        const t = await build(f.features), s: any = t.shape("x"); done++;
        if (t.problems.length || !s) { what = "refused"; text = t.problems.join("; ") || "nothing made"; }
        else {
          const v = s.volume(), mv = meshVolume(s.mesh({ tolerance: 0.02, angularTolerance: 0.15 })), off = Math.abs(v / f.want - 1);
          text = `${v.toFixed(4)} mm³, by its triangles ${mv.toFixed(3)}, should be ${f.want.toFixed(4)}; ${s.faces.length} faces`;
          what = !s.isValid() ? "invalid" : off > 2e-5 ? "volume wrong" : Math.abs(mv / f.want - 1) > 0.01 ? "triangles wrong" : f.faces && s.faces.length !== f.faces ? "faces wrong" : "";
          if (!what) worst = Math.max(worst, off);
        }
      } catch (e: any) { what = "refused"; text = String(e.message).slice(0, 120); }
      const took = performance.now() - t0; ms += took; slowest = Math.max(slowest, took);
      if (what) { const w = { at: `${n} ${step}`, what, text: `${m} sides, bends ${l.bend.map((b, i) => (l.via[i] ? "~" : b)).join(" ")}${hole ? `, hole ${hole}` : ""}: ${text}`, log: f.features }; wrong.push(w); o.show?.(w); }
    }
  }
  return { done, wrong, ms, slowest, worst, text: `${done} steps from ${o.outlines} outlines, ${wrong.length} not right ${tally(wrong)}, ${silent(wrong).length} of them without a word; the rest within ${worst.toExponential(1)} of the exact volume; ${(ms / Math.max(1, done)).toFixed(1)} ms each` };
}

/**
 * Lines, circles, arcs, rectangles and splines dropped anywhere on a sheet, most on a half-millimetre grid so that they touch
 * and lie on one another: a point has to be in one closed shape, and one only, exactly when it can't get out to the edge of
 * the sheet without crossing a line. Getting out is tried on a grid of 0.05 mm, then, for a point that seems shut in when no
 * shape has it, on one eight times as fine. (A gap of some hundredths of a millimetre can still look shut: what's wrong is
 * worth a look before it's believed.)
 */
export function shapesRun(o: { sketches: number; seed: number; points?: number; show?: (w: Wrong) => void }): Run & { asked: number } {
  const { rnd, pick, int } = dice(o.seed), wrong: Wrong[] = [], q = (x: number) => (rnd() < 0.7 ? Math.round(2 * x) / 2 : x), H = 0.05, W = 900, FINE = 8;
  const at = (x: number, h: number) => Math.floor((x + 22.5) / h);
  let fine: Uint8Array | null = null, done = 0, asked = 0, ms = 0, slowest = 0;
  for (let n = 0; n < o.sketches; n++) {
    const points: any[] = [], entities: any[] = [], lines: [number, number][][] = [];
    const P = (x: number, y: number) => { points.push({ id: `p${points.length}`, x, y }); return `p${points.length - 1}`; }, put = (e: any, l: [number, number][]) => { entities.push({ id: `e${entities.length}`, ...e }); lines.push(l); };
    const round = (c: number[], r: number, a: number, w: number) => Array.from({ length: 361 }, (_, i) => [c[0] + r * Math.cos((a + (w * i) / 360) * DEG), c[1] + r * Math.sin((a + (w * i) / 360) * DEG)] as [number, number]);
    for (let i = 0, m = int(2, 7); i < m; i++) {
      const k = pick(["line", "line", "circle", "circle", "arc", "arc", "rect", "rect", "spline"]);
      if (k === "line") { const a: [number, number] = [q(20 * rnd() - 10), q(20 * rnd() - 10)], b: [number, number] = [q(20 * rnd() - 10), q(20 * rnd() - 10)]; if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 0.5) put({ kind: "line", p1: P(...a), p2: P(...b) }, [a, b]); }
      else if (k === "circle") { const c: [number, number] = [q(16 * rnd() - 8), q(16 * rnd() - 8)], r = q(0.5 + 6 * rnd()) || 1; put({ kind: "circle", c: P(...c), r }, round(c, r, 0, 360)); }
      else if (k === "arc") { const c: [number, number] = [q(16 * rnd() - 8), q(16 * rnd() - 8)], r = q(0.5 + 7 * rnd()) || 1, l = round(c, r, rnd() * 360, 20 + 320 * rnd()); put({ kind: "arc", c: P(...c), s: P(...l[0]), e: P(...l[360]), r }, l); }
      else if (k === "rect") { const x = q(16 * rnd() - 9), y = q(16 * rnd() - 9), w = q(1 + 8 * rnd()), h = q(1 + 8 * rnd()), c: [number, number][] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], ids = c.map((p) => P(...p)); c.forEach((p, j) => put({ kind: "line", p1: ids[j], p2: ids[(j + 1) % 4] }, [p, c[(j + 1) % 4]])); }
      else { const p = Array.from({ length: int(3, 5) }, () => [q(18 * rnd() - 9), q(18 * rnd() - 9)] as [number, number]), closed = rnd() < 0.5; if (new Set(p.map(String)).size === p.length) put({ kind: "spline", pts: p.map((x) => P(...x)), closed }, splinePoly(splineBeziers(p, closed), 48) as [number, number][]); }
    }
    if (!entities.length) continue;
    const t0 = performance.now(), shapes = findRegions({ id: "s", name: "s", type: "sketch", plane: null, points, entities, constraints: [] } as any), took = performance.now() - t0;
    ms += took; slowest = Math.max(slowest, took); done++;
    const walls = (h: number, w: number, into: Uint8Array, v: number) => { for (const l of lines) for (let i = 1; i < l.length; i++) { const [a, b] = [l[i - 1], l[i]], k = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (h / 4))); for (let j = 0; j <= k; j++) into[at(a[1] + ((b[1] - a[1]) * j) / k, h) * w + at(a[0] + ((b[0] - a[0]) * j) / k, h)] = v; } };
    const wall = new Uint8Array(W * W), out = new Uint8Array(W * W), todo = new Int32Array(W * W); walls(H, W, wall, 1); out[0] = 1;
    for (let m = 1; m; ) { const c = todo[--m], x = c % W; for (const d of [x + 1 < W ? c + 1 : -1, x ? c - 1 : -1, c + W, c - W]) if (d >= 0 && d < W * W && !out[d] && !wall[d]) { out[d] = 1; todo[m++] = d; } }
    for (let k = 0, m = o.points ?? 300; k < m; k++) {
      const x = 22 * rnd() - 11, y = 22 * rnd() - 11, cx = at(x, H), cy = at(y, H);
      let near = false; for (let d = 0; d < 25 && !near; d++) near = !!wall[(cy + Math.floor(d / 5) - 2) * W + cx + (d % 5) - 2];
      if (near) continue;
      asked++;
      const shut = !out[cy * W + cx], hits = shapes.filter((r) => pointInRegion([x, y], r)).length;
      if (hits === (shut ? 1 : 0)) continue;
      if (shut && !hits) {
        // out from the point on the finer grid, till it comes to what the other has outside
        const F = W * FINE, h = H / FINE; fine ??= new Uint8Array(F * F); walls(h, F, fine, 1);
        const seen = [at(y, h) * F + at(x, h)]; fine[seen[0]] = 2; let leaks = false;
        for (let i = 0; i < seen.length && !leaks; i++) { const c = seen[i], u = c % F; if (out[Math.floor((c - u) / F / FINE) * W + Math.floor(u / FINE)]) leaks = true; else for (const d of [c + 1, c - 1, c + F, c - F]) if (!fine[d]) { fine[d] = 2; seen.push(d); } }
        for (const c of seen) fine[c] = 0; walls(h, F, fine, 0);
        if (leaks) continue;
      }
      const w = { at: String(n), what: hits > 1 ? "in two shapes" : shut ? "in none" : "in one, outside", text: `${x.toFixed(2)}, ${y.toFixed(2)}: in ${hits} of ${shapes.length} shapes and ${shut ? "shut in" : "outside"}; ${entities.map((e) => e.kind).join(" ")}`, log: [points, entities] };
      wrong.push(w); o.show?.(w); break;
    }
  }
  return { done, wrong, ms, slowest, asked, text: `${done} sketches, ${asked} points asked about, ${wrong.length} not right ${tally(wrong)}; ${(ms / Math.max(1, done)).toFixed(2)} ms each` };
}

/** a mesh as a binary STL (numbers cut to 32 bits, as every STL's are) */
export function stl(V: ArrayLike<number>, F: ArrayLike<number>): Uint8Array {
  const dv = new DataView(new ArrayBuffer(84 + (50 * F.length) / 3)); dv.setUint32(80, F.length / 3, true);
  for (let t = 0; t < F.length; t += 3) for (let k = 0; k < 3; k++) for (let q = 0; q < 3; q++) dv.setFloat32(84 + (50 * t) / 3 + 12 + 12 * k + 4 * q, V[3 * F[t + k] + q], true);
  return new Uint8Array(dv.buffer);
}
/** what a mesh's own flat triangles shut in */
export const shutIn = (V: ArrayLike<number>, F: ArrayLike<number>): number => { let s = 0; for (let i = 0; i < F.length; i += 3) { const [p, u, w] = [0, 1, 2].map((k) => [0, 1, 2].map((z) => V[3 * F[i + k] + z])); s += (p[0] * (u[1] * w[2] - u[2] * w[1]) - p[1] * (u[0] * w[2] - u[2] * w[0]) + p[2] * (u[0] * w[1] - u[1] * w[0])) / 6; } return s; };
/** faces with a name: what's spline-shaped (a round that changes size, a skew loft) can only come back as facets or a patch */
const NAMED = /^(PLANE|CYLINDRE|CONE|SPHERE|TORUS)$/;
/**
 * `parts` random parts of a few everyday steps each, out as an STL at each fineness of `tols` (mm) and back in through the mesh import. The part
 * itself is a part in a million off at most (an STL's numbers have seven figures); "nearly" is within a twentieth of what the mesh was off by. What's
 * wrong: "not solid", "wrong by" (more than a thousandth of the part and not said), "off" (more than nearly, less than that), "faces" (more
 * faces than the part has). `steps`: with its steps found too. `splines`: parts with spline faces as well.
 */
export async function meshRun(o: { parts: number; seed: number; tols?: number[]; steps?: boolean; splines?: boolean; from?: number; show?: (w: Wrong) => void; save?: (at: string, bytes: Uint8Array) => void; look?: (at: string, ref: any) => void }): Promise<Run & { exact: number; nearly: number; left: number }> {
  const wrong: Wrong[] = [], t0 = performance.now(); let done = 0, exact = 0, nearly = 0, left = 0, slowest = 0;
  for (let k = 0; k < o.parts; k++) {
    // (each part from its own number, so one can be made again by itself)
    start(o.seed * 1000 + k); const feats: any[] = [first()]; let ref = await run(feats, "b");
    for (let j = 0, n = 1 + Math.floor(rnd() * 4); j < n; j++) {
      const kind = pick(KINDS), bb = ref.t?.r.bodies.find((x: any) => x.id === "b")?.bbox; if (!bb) break;
      let add: any[] | null; try { add = step(kind, `s${j}`, ref, bb); } catch { continue; } if (!add) continue;
      const a = await run([...feats, ...add], add[add.length - 1].id); if (a.err || !a.valid || !(a.vol > 1)) continue; feats.push(...add); ref = a;
    }
    if (k < (o.from ?? 0) || !ref.shape || ref.t.r.bodies.length !== 1) continue;
    const want = ref.vol, faces = ref.shape.faces.length, said = feats.map((f) => f.type + (f.kind && f.type === "primitive" ? ":" + f.kind : "")).filter((x) => x !== "sketch").join(" ");
    if (!o.splines && !ref.shape.faces.every((f: any) => NAMED.test(f.geomType))) { left++; continue; }
    o.look?.(`part ${k}`, ref);
    for (const tol of o.tols ?? [0.1, 0.02]) {
      const m = ref.shape.mesh({ tolerance: tol, angularTolerance: 0.5 }), bytes = stl(m.vertices, m.triangles), rough = shutIn(m.vertices, m.triangles) - want, at = `part ${k} at ${tol}`, t1 = performance.now();
      const say = (what: string, text: string) => { const w = { at, what, text: `${text}  [${said}] ${(performance.now() - t1).toFixed(0)} ms` }; wrong.push(w); o.show?.(w); o.save?.(at, bytes); };
      let r: any; try { r = await meshToSolid(bytes, "p.stl", { units: "mm", features: !!o.steps }); } catch (x: any) { r = { kind: "threw", reason: String(x?.message ?? x) }; }
      done++; slowest = Math.max(slowest, performance.now() - t1);
      if (r.kind !== "solid") { say("not solid", `${r.kind}: ${String(r.reason ?? "").slice(0, 90)}`); continue; }
      // (with its steps: the sketches and steps it came in as, built as the timeline builds them)
      const t = await rebuilt(r), all = t.r.bodies.map((b: any) => t.shape(b.id) as any), d = all.reduce((v: number, q: any) => v + q.volume(), 0) - want, n = all.reduce((v: number, q: any) => v + q.faces.length, 0), by = Math.abs(d);
      const text = `${d.toFixed(4)} mm³ off ${want.toFixed(2)} (the mesh ${rough.toFixed(3)}), ${n} faces for ${faces}${o.steps ? `, as ${[...(r.tree ?? []), ...r.steps].map((f: any) => f.type).join(" ") || "a solid"}` : ""}`;
      if (t.problems.length) { say("a step fails", `${t.problems.join("; ").slice(0, 120)}; ${text}`); continue; }
      if (by <= Math.max(1e-6 * want, 2e-3)) exact++; else if (by <= 0.05 * Math.abs(rough) + 2e-3) nearly++; else say(by > 1e-3 * want ? "wrong by" : "off", text);
      if (n > faces + 2) say("faces", text);
      await breathe();
    }
  }
  return { done, wrong, ms: performance.now() - t0, slowest, exact, nearly, left, text: `${done} meshes: ${exact} the part itself, ${nearly} nearly, ${wrong.length} not right` };
}
