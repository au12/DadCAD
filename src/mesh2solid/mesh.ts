// Mesh loading, clean-up and topology for the mesh → solid engine.
import { TripleMap, UF, type V3, hyp } from "./la";

export class MeshError extends Error {}

/**
 * The most triangles a mesh kept as a mesh is worked on with, or thereabouts: each can be a face to the kernel, some 4 kB of
 * it in every step (a second to bring 20,000 in, half a second for a hole). A bigger mesh is thinned to as many. Until v0.28
 * one of more than 4,000 wasn't taken at all.
 */
export const MESH_MOST = 20_000;
/** triangle soup (9 floats per triangle) from STL (binary or ASCII) or OBJ. `skipped`: triangles left out because a
 *  corner wasn't a number (NaN, infinite, garbled) or, in an OBJ, named a vertex the file hasn't got */
export type Soup = Float64Array & { skipped?: number };
export function readTriangles(bytes: Uint8Array, name: string): Soup {
  const ext = (name.split(".").pop() || "stl").toLowerCase();
  if (ext === "obj") return readOBJ(new TextDecoder().decode(bytes));
  return readSTL(bytes);
}

/** the soup with its broken triangles left out (each a corner that isn't a finite number), and how many */
function finiteSoup(nums: ArrayLike<number>, n: number): Soup {
  const out = new Float64Array(9 * n);
  let k = 0, skipped = 0;
  for (let t = 0; t < n; t++) {
    let ok = true;
    for (let j = 0; j < 9; j++) if (!Number.isFinite(nums[9 * t + j])) { ok = false; break; }
    if (!ok) { skipped++; continue; }
    for (let j = 0; j < 9; j++) out[k++] = nums[9 * t + j];
  }
  const soup: Soup = k === out.length ? out : out.slice(0, k);
  if (skipped) soup.skipped = skipped;
  return soup;
}

/**
 * An STL, binary or text. Binary when its size is what its triangle count says — or when it isn't text at all (a NUL
 * byte, no "vertex"): a file whose count is wrong or that has bytes after its triangles is read by its size, as
 * slicers read it, instead of being refused. Text facet by facet: a corner that isn't three numbers drops its own
 * facet, never shifting the corners after it into the wrong triangles (until v0.26 one bad number did that).
 */
export function readSTL(b: Uint8Array): Soup {
  if (b.length >= 84) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const n = dv.getUint32(80, true), fits = Math.floor((b.length - 84) / 50);
    const exact = 84 + n * 50 === b.length;
    if (exact || (fits > 0 && !looksLikeText(b))) {
      const m = exact ? n : n > 0 && n <= fits ? n : fits;
      const nums = new Float64Array(m * 9);
      for (let i = 0; i < m; i++) {
        const o = 84 + i * 50 + 12;
        for (let k = 0; k < 9; k++) nums[i * 9 + k] = dv.getFloat32(o + 4 * k, true);
      }
      const soup = finiteSoup(nums, m);
      if (soup.length) return soup;
      if (exact) throw new MeshError("That file has no triangles");
    }
  }
  const text = new TextDecoder().decode(b);
  const nums: number[] = [];
  let skipped = 0, cur: number[] = [], bad = false, vc = 0, facets = false;
  const flush = () => { if (vc || bad) { if (!bad && vc === 3) nums.push(...cur); else skipped++; } cur = []; bad = false; vc = 0; };
  // (a vertex's three numbers are the three words after it on its line — a whole file on one line too)
  const re = /\b(endfacet|facet|vertex)\b((?:[ \t]+[^\s]+){0,3})/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[1].toLowerCase() !== "vertex") { facets = true; flush(); continue; }
    vc++;
    const t = m[2].trim().split(/[ \t]+/);
    const x = t.length === 3 ? t.map(Number) : [];
    if (x.length !== 3 || !x.every(Number.isFinite)) bad = true; else cur.push(...x);
    // (a file of bare vertices, no facets: every three corners a triangle)
    if (!facets && vc === 3) flush();
  }
  flush();
  if (!nums.length) throw new MeshError("That file has no triangles");
  const soup: Soup = Float64Array.from(nums);
  if (skipped) soup.skipped = skipped;
  return soup;
}
/** whether a file starts as text: no NUL byte in its first kilobyte, and the word "vertex" or "facet" in it */
function looksLikeText(b: Uint8Array): boolean {
  const head = b.subarray(0, Math.min(b.length, 1024));
  for (let i = 0; i < head.length; i++) if (head[i] === 0) return false;
  return /vertex|facet/i.test(new TextDecoder().decode(head));
}

function readOBJ(text: string): Soup {
  const v: number[] = [], out: number[] = [];
  let skipped = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const t = line.trim().split(/\s+/);
    if (t[0] === "v") v.push(Number(t[1]), Number(t[2]), Number(t[3]));
    else if (t[0] === "f") {
      const n = v.length / 3;
      const idx = t.slice(1).map((s) => { const i = parseInt(s.split("/")[0], 10); return i < 0 ? n + i : i - 1; });
      // (a corner that isn't a vertex of the file — 0, past the end, not a number — and a corner that isn't a point
      // leave out the triangles they're in)
      const ok = (j: number) => Number.isInteger(j) && j >= 0 && j < n && Number.isFinite(v[3 * j]) && Number.isFinite(v[3 * j + 1]) && Number.isFinite(v[3 * j + 2]);
      for (let k = 1; k + 1 < idx.length; k++) {
        const tri = [idx[0], idx[k], idx[k + 1]];
        if (!tri.every(ok)) { skipped++; continue; }
        for (const j of tri) out.push(v[3 * j], v[3 * j + 1], v[3 * j + 2]);
      }
    }
  }
  if (!out.length) throw new MeshError("That file has no triangles");
  const soup: Soup = Float64Array.from(out);
  if (skipped) soup.skipped = skipped;
  return soup;
}

export interface RawMesh { V: Float64Array; F: Int32Array }

/** weld vertices on a grid relative to the model size, drop degenerate and duplicate triangles */
/** `kept`: filled with the soup's triangle each of the mesh's triangles came from */
export function weld(soup: Float64Array, kept?: number[]): RawMesh {
  let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i += 3) for (let k = 0; k < 3; k++) { const x = soup[i + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
  const scl = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
  const q = scl * 1e-7;
  const nt = soup.length / 9;
  const map = new TripleMap(nt);
  const V: number[] = [];
  const F: number[] = [];
  const idx = [0, 0, 0];
  const seen = new TripleMap(nt);
  const minA2 = (scl * 1e-9) ** 2;
  for (let t = 0; t < nt; t++) {
    for (let c = 0; c < 3; c++) {
      const o = t * 9 + c * 3;
      // (+0 makes −0 the same key as 0, as it was in the string key)
      const nv = V.length / 3;
      const got = map.getOrSet(Math.round(soup[o] / q) + 0, Math.round(soup[o + 1] / q) + 0, Math.round(soup[o + 2] / q) + 0, nv);
      let id = got;
      if (got < 0) { id = nv; V.push(soup[o], soup[o + 1], soup[o + 2]); }
      idx[c] = id;
    }
    const [a, b, c] = idx;
    if (a === b || b === c || a === c) continue;
    const ux = V[3 * b] - V[3 * a], uy = V[3 * b + 1] - V[3 * a + 1], uz = V[3 * b + 2] - V[3 * a + 2];
    const vx = V[3 * c] - V[3 * a], vy = V[3 * c + 1] - V[3 * a + 1], vz = V[3 * c + 2] - V[3 * a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz <= minA2 * 4) continue;
    const lo3 = Math.min(a, b, c), hi3 = Math.max(a, b, c), mid = a + b + c - lo3 - hi3;
    if (seen.getOrSet(lo3, mid, hi3, 1) >= 0) continue;
    F.push(a, b, c);
    kept?.push(t);
  }
  return compact({ V: Float64Array.from(V), F: Int32Array.from(F) });
}

/** drop unreferenced vertices (keeps triangle order) */
export function compact(m: RawMesh): RawMesh {
  const used = new Int32Array(m.V.length / 3).fill(-1);
  let n = 0;
  for (let i = 0; i < m.F.length; i++) if (used[m.F[i]] < 0) used[m.F[i]] = n++;
  const V = new Float64Array(n * 3);
  for (let v = 0; v < used.length; v++) if (used[v] >= 0) { const j = used[v]; V[3 * j] = m.V[3 * v]; V[3 * j + 1] = m.V[3 * v + 1]; V[3 * j + 2] = m.V[3 * v + 2]; }
  return { V, F: m.F.map((v) => used[v]) as Int32Array };
}

const ekey = (a: number, b: number) => (a < b ? a * 0x200000 + b : b * 0x200000 + a);

/** make the winding consistent over every connected piece (flip triangles that disagree with their neighbours) */
export function fixWinding(m: RawMesh) {
  const F = m.F, nf = F.length / 3;
  // each edge's slot: how many triangles share it, and the first two
  const slotOf = new TripleMap(nf * 2);
  const eT0: number[] = [], eT1: number[] = [], eCnt: number[] = [];
  const heSlot = new Int32Array(3 * nf);
  for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) {
    const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)], key = ekey(a, b);
    const got = slotOf.getOrSet(key, 0, 0, eT0.length);
    if (got < 0) { heSlot[3 * t + k] = eT0.length; eT0.push(t); eT1.push(-1); eCnt.push(1); }
    else { heSlot[3 * t + k] = got; if (eCnt[got] === 1) eT1[got] = t; eCnt[got]++; }
  }
  const dirOf = (t: number, a: number, b: number) => {
    for (let k = 0; k < 3; k++) if (F[3 * t + k] === a && F[3 * t + ((k + 1) % 3)] === b) return 1;
    return -1;
  };
  const done = new Uint8Array(nf);
  for (let s = 0; s < nf; s++) {
    if (done[s]) continue;
    done[s] = 1;
    const stack = [s];
    while (stack.length) {
      const t = stack.pop()!;
      for (let k = 0; k < 3; k++) {
        const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)];
        const e = heSlot[3 * t + k];
        if (eCnt[e] !== 2) continue;
        const o = eT0[e] === t ? eT1[e] : eT0[e];
        if (done[o]) continue;
        // a consistent neighbour runs the shared edge the other way (b→a)
        if (dirOf(o, a, b) === 1) {
          const x = F[3 * o + 1]; F[3 * o + 1] = F[3 * o + 2]; F[3 * o + 2] = x;
          // (its edges move round with it: the first becomes the last)
          const y = heSlot[3 * o]; heSlot[3 * o] = heSlot[3 * o + 2]; heSlot[3 * o + 2] = y;
        }
        done[o] = 1; stack.push(o);
      }
    }
  }
}

/** cached topology */
export class Topo {
  V: Float64Array; F: Int32Array;
  nf: number;
  TN: Float64Array; TA: Float64Array; TC: Float64Array;
  /** face pairs sharing an edge (only edges with exactly two triangles), their dihedral angle and shared edge */
  adjA: Int32Array; adjB: Int32Array; adjAngle: Float64Array; adjE0: Int32Array; adjE1: Int32Array;
  scale: number;
  nBodies: number; body: Int32Array;
  /** neighbour lists: for triangle t, pairs (neighbour, adjacency index) */
  nbrStart: Int32Array; nbrList: Int32Array; nbrAdj: Int32Array;
  constructor(m: RawMesh) {
    this.V = m.V; this.F = m.F;
    const V = m.V, F = m.F, nf = (this.nf = F.length / 3);
    this.TN = new Float64Array(nf * 3); this.TA = new Float64Array(nf); this.TC = new Float64Array(nf * 3);
    for (let t = 0; t < nf; t++) {
      const a = 3 * F[3 * t], b = 3 * F[3 * t + 1], c = 3 * F[3 * t + 2];
      const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2];
      const vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = hyp(nx, ny, nz);
      this.TA[t] = l / 2;
      this.TN[3 * t] = l ? nx / l : 0; this.TN[3 * t + 1] = l ? ny / l : 0; this.TN[3 * t + 2] = l ? nz / l : 1;
      for (let k = 0; k < 3; k++) this.TC[3 * t + k] = (V[a + k] + V[b + k] + V[c + k]) / 3;
    }
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < V.length; i += 3) for (let k = 0; k < 3; k++) { if (V[i + k] < lo[k]) lo[k] = V[i + k]; if (V[i + k] > hi[k]) hi[k] = V[i + k]; }
    this.scale = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
    // undirected edges in order of first appearance, with the (first two) triangles on each and how many there are
    const slotOf = new TripleMap(nf * 2);
    const eKey: number[] = [], eT0: number[] = [], eT1: number[] = [], eCnt: number[] = [];
    for (let t = 0; t < nf; t++) for (let k = 0; k < 3; k++) {
      const key = ekey(F[3 * t + k], F[3 * t + ((k + 1) % 3)]);
      const got = slotOf.getOrSet(key, 0, 0, eKey.length);
      if (got < 0) { eKey.push(key); eT0.push(t); eT1.push(-1); eCnt.push(1); }
      else { if (eCnt[got] === 1) eT1[got] = t; eCnt[got]++; }
    }
    const A: number[] = [], B: number[] = [], E0: number[] = [], E1: number[] = [];
    for (let i = 0; i < eKey.length; i++) {
      if (eCnt[i] !== 2) continue;
      const key = eKey[i];
      A.push(eT0[i]); B.push(eT1[i]); E0.push(Math.floor(key / 0x200000)); E1.push(key % 0x200000);
    }
    this.adjA = Int32Array.from(A); this.adjB = Int32Array.from(B); this.adjE0 = Int32Array.from(E0); this.adjE1 = Int32Array.from(E1);
    const TN = this.TN;
    this.adjAngle = new Float64Array(A.length);
    for (let i = 0; i < A.length; i++) {
      const a = A[i], b = B[i];
      const d = TN[3 * a] * TN[3 * b] + TN[3 * a + 1] * TN[3 * b + 1] + TN[3 * a + 2] * TN[3 * b + 2];
      this.adjAngle[i] = Math.acos(Math.max(-1, Math.min(1, d)));
    }
    const uf = new UF(nf);
    for (let i = 0; i < A.length; i++) uf.union(A[i], B[i]);
    const root = new Map<number, number>();
    this.body = new Int32Array(nf);
    for (let t = 0; t < nf; t++) { const r = uf.find(t); let b = root.get(r); if (b === undefined) { b = root.size; root.set(r, b); } this.body[t] = b; }
    this.nBodies = root.size;
    const deg = new Int32Array(nf + 1);
    for (let i = 0; i < A.length; i++) { deg[A[i] + 1]++; deg[B[i] + 1]++; }
    for (let t = 0; t < nf; t++) deg[t + 1] += deg[t];
    this.nbrStart = deg;
    this.nbrList = new Int32Array(A.length * 2); this.nbrAdj = new Int32Array(A.length * 2);
    const fill = deg.slice(0, nf);
    for (let i = 0; i < A.length; i++) {
      this.nbrList[fill[A[i]]] = B[i]; this.nbrAdj[fill[A[i]]++] = i;
      this.nbrList[fill[B[i]]] = A[i]; this.nbrAdj[fill[B[i]]++] = i;
    }
  }
  /** points / centroids / normals of a triangle set */
  regionData(tris: ArrayLike<number>): { V: Float64Array; C: Float64Array; N: Float64Array } {
    const F = this.F, Vv = this.V;
    const [st, g] = this.stamp();
    const V: number[] = [];
    const C = new Float64Array(tris.length * 3), N = new Float64Array(tris.length * 3);
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      for (let k = 0; k < 3; k++) {
        const v = F[3 * t + k];
        if (st[v] !== g) { st[v] = g; V.push(Vv[3 * v], Vv[3 * v + 1], Vv[3 * v + 2]); }
        C[3 * i + k] = this.TC[3 * t + k]; N[3 * i + k] = this.TN[3 * t + k];
      }
    }
    return { V: Float64Array.from(V), C, N };
  }
  // (stamps instead of a Set for "seen this vertex yet": these run thousands of times)
  private vStamp: Int32Array | null = null; private vGen = 0;
  private stamp(): [Int32Array, number] {
    if (!this.vStamp || this.vGen > 2e9) { this.vStamp = new Int32Array(this.V.length / 3); this.vGen = 0; }
    return [this.vStamp, ++this.vGen];
  }
  /** distinct vertex ids of a triangle set */
  verts(tris: ArrayLike<number>): number[] {
    const [st, g] = this.stamp(), F = this.F, out: number[] = [];
    for (let i = 0; i < tris.length; i++) {
      const t = tris[i];
      for (let k = 0; k < 3; k++) { const v = F[3 * t + k]; if (st[v] !== g) { st[v] = g; out.push(v); } }
    }
    return out;
  }
  pts(vids: ArrayLike<number>): Float64Array {
    const out = new Float64Array(vids.length * 3);
    for (let i = 0; i < vids.length; i++) { const v = vids[i]; out[3 * i] = this.V[3 * v]; out[3 * i + 1] = this.V[3 * v + 1]; out[3 * i + 2] = this.V[3 * v + 2]; }
    return out;
  }
  vertex(v: number): V3 { return [this.V[3 * v], this.V[3 * v + 1], this.V[3 * v + 2]]; }
  area(tris: ArrayLike<number>) { let s = 0; for (let i = 0; i < tris.length; i++) s += this.TA[tris[i]]; return s; }
}

/** signed volume of a triangle set */
export function volume(V: Float64Array, F: Int32Array, tris?: ArrayLike<number>): number {
  let s = 0;
  const n = tris ? tris.length : F.length / 3;
  for (let i = 0; i < n; i++) {
    const t = tris ? tris[i] : i;
    const a = 3 * F[3 * t], b = 3 * F[3 * t + 1], c = 3 * F[3 * t + 2];
    s += V[a] * (V[b + 1] * V[c + 2] - V[b + 2] * V[c + 1]) - V[a + 1] * (V[b] * V[c + 2] - V[b + 2] * V[c]) + V[a + 2] * (V[b] * V[c + 1] - V[b + 1] * V[c]);
  }
  return s / 6;
}

/** ordered loops of boundary half-edges (a→b with no b→a), no corner twice in one: gaps that touch at a corner are two */
export function boundaryLoops(F: Int32Array): number[][] {
  const n = F.length / 3;
  const key = (a: number, b: number) => a * 0x200000 + b;
  const he = new TripleMap(3 * n);
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) he.getOrSet(F[3 * t + k], F[3 * t + ((k + 1) % 3)], 0, 1);
  const bnd: [number, number][] = [];
  for (let t = 0; t < n; t++) for (let k = 0; k < 3; k++) {
    const a = F[3 * t + k], b = F[3 * t + ((k + 1) % 3)];
    if (he.get(b, a, 0) < 0) bnd.push([a, b]);
  }
  if (!bnd.length) return [];
  const nxt = new Map<number, number[]>();
  for (const [a, b] of bnd) { const l = nxt.get(a); if (l) l.push(b); else nxt.set(a, [b]); }
  const used = new Set<number>();
  const loops: number[][] = [];
  for (const [a, b] of bnd) {
    if (used.has(key(a, b))) continue;
    const loop = [a], at = new Map([[a, 0]]);
    let cur: [number, number] = [a, b];
    while (!used.has(key(cur[0], cur[1]))) {
      const v = cur[1], back = at.get(v);
      used.add(key(cur[0], v));
      if (back === undefined) { at.set(v, loop.length); loop.push(v); }
      else {
        // (back at a corner of this loop: what came since is a loop of its own. Filled as one, a figure of eight's middle
        // was joined to the corner twice over)
        const own = loop.splice(back + 1); for (const x of own) at.delete(x);
        if (own.length >= 2) loops.push([v, ...own]);
      }
      const cand = (nxt.get(v) ?? []).filter((c) => !used.has(key(v, c)));
      if (!cand.length) break;
      cur = [v, cand[0]];
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}
