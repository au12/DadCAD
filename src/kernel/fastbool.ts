// Quick booleans on meshes (Manifold), for the view while a size is being dragged.
//
// OpenCascade's exact booleans take tenths of a second to seconds on a big part, which makes dragging an arrow
// stutter. While a drag is going on, the engine instead cuts or joins the meshes it already has (the part as drawn,
// and the tool meshed the same way) in Manifold, in a few milliseconds. When the drag ends the exact kernel builds the
// real part and it replaces this. Nothing made here is kept, exported, picked or measured: it is only drawn.
import Module from "manifold-3d";
import type { BodyMesh } from "./engine";

type Vec3 = [number, number, number];
/** a mesh grouped by face: what the engine draws (BodyMesh) or a tool meshed for this (no edges) */
export interface FaceMesh { vertices: Float32Array; normals: Float32Array; triangles: Uint32Array; faceGroups: Int32Array; faceTypes: string[] }
export type FastOp = "cut" | "join" | "intersect";

let M: any = null;
let loading: Promise<void> | null = null;
/** load Manifold (once); `wasm` is where its .wasm file is, when the bundler moved it */
export function initFast(wasm?: string): Promise<void> {
  loading ??= (async () => {
    M = await (Module as any)(wasm ? { locateFile: () => wasm } : undefined);
    M.setup();
  })();
  return loading;
}
export const fastReady = () => !!M;
/** Manifold itself, once loaded */
export const fastModule = (): unknown => M;

// the part as a Manifold, kept while the same mesh is being cut again and again (the whole drag). Manifold objects
// live in WebAssembly memory, so the few kept are freed as they drop out.
const kept = new Map<object, any>();
const KEEP = 6;
function solidOf(m: FaceMesh, faceBase: number, keep: boolean): any {
  if (keep) { const k = kept.get(m); if (k) { kept.delete(m); kept.set(m, k); return k; } }
  const s = solidOfMany([m], [faceBase]);
  if (keep) {
    kept.set(m, s);
    while (kept.size > KEEP) { const [k, v] = kept.entries().next().value!; kept.delete(k); v.delete(); }
  }
  return s;
}
/** meshes that don't touch, as one solid (in pieces); face g of mesh k is numbered faceBase[k] + g */
function solidOfMany(ms: FaceMesh[], faceBase: number[]): any {
  let nv = 0, nt = 0;
  for (const m of ms) { nv += m.vertices.length / 3; nt += m.triangles.length / 3; }
  const props = new Float32Array(nv * 6), tris = new Uint32Array(nt * 3), faceID = new Uint32Array(nt);
  let v0 = 0, t0 = 0;
  ms.forEach((m, k) => {
    const n = m.vertices.length / 3, tn = m.triangles.length / 3;
    for (let i = 0; i < n; i++) {
      const d = (v0 + i) * 6;
      props[d] = m.vertices[i * 3]; props[d + 1] = m.vertices[i * 3 + 1]; props[d + 2] = m.vertices[i * 3 + 2];
      props[d + 3] = m.normals[i * 3]; props[d + 4] = m.normals[i * 3 + 1]; props[d + 5] = m.normals[i * 3 + 2];
    }
    for (let i = 0; i < tn * 3; i++) tris[t0 * 3 + i] = m.triangles[i] + v0;
    // each triangle remembers its face, so the result can be grouped by face again and keep its edges
    for (let g = 0; g < m.faceGroups.length / 2; g++) faceID.fill(faceBase[k] + g, t0 + m.faceGroups[g * 2], t0 + m.faceGroups[g * 2] + m.faceGroups[g * 2 + 1]);
    v0 += n; t0 += tn;
  });
  const mesh = new M.Mesh({ numProp: 6, vertProperties: props, triVerts: tris, faceID });
  mesh.merge(); // faces are meshed separately: join them up where their edges meet
  const s = new M.Manifold(mesh);
  const st = s.status();
  if (st !== "NoError" && st !== 0 && st?.value !== 0) { s.delete(); throw new Error(`mesh isn't closed (${String(st?.constructor?.name ?? st)})`); }
  return s;
}
const boxOf = (m: FaceMesh): [Vec3, Vec3] => {
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.vertices.length; i += 3) for (let k = 0; k < 3; k++) { const x = m.vertices[i + k]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
  return [lo, hi];
};
/** no two of these boxes touch (sorted along X, each checked against those it overlaps there) */
function apart(boxes: [Vec3, Vec3][]): boolean {
  const o = boxes.map((_, i) => i).sort((a, b) => boxes[a][0][0] - boxes[b][0][0]);
  for (let i = 0; i < o.length; i++) {
    const a = boxes[o[i]];
    for (let j = i + 1; j < o.length; j++) {
      const b = boxes[o[j]];
      if (b[0][0] > a[1][0]) break;
      if (b[0][1] <= a[1][1] && a[0][1] <= b[1][1] && b[0][2] <= a[1][2] && a[0][2] <= b[1][2]) return false;
    }
  }
  return true;
}

const FACE_STEP = 1 << 20;

/**
 * `op` of the targets and the tools, as a mesh to draw: cut takes every tool out of the one target, join puts the
 * targets and tools together, intersect keeps what's inside all the tools. Null when nothing is left. Throws when a
 * mesh isn't a closed solid (the caller then builds it exactly instead).
 */
export function fastCombine(op: FastOp, targets: FaceMesh[], tools: FaceMesh[]): Omit<BodyMesh, "id"> | null {
  if (!M) throw new Error("Manifold isn't loaded");
  const temp: any[] = [];
  try {
    // the first target's faces keep their numbers (its paint and face types line up); the rest come after
    const parts = [solidOf(targets[0], 0, true), ...targets.slice(1).map((t, i) => solidOf(t, (i + 1) * FACE_STEP, true))];
    const base = tools.map((_, i) => (targets.length + i) * FACE_STEP);
    let tl = tools.map((t, i) => solidOfMany([t], [base[i]]));
    temp.push(...tl);
    // tools that don't touch one another (a grid of holes) are put together as they are, with no boolean between them
    // (one at a time into a single mesh crashes Manifold on big grids; composing separate solids doesn't)
    if (tl.length > 1 && apart(tools.map(boxOf))) { const c = M.Manifold.compose(tl); temp.push(c); tl = [c]; }
    let res: any;
    const all = (xs: any[]) => { if (xs.length === 1) return xs[0]; const u = M.Manifold.union(xs); temp.push(u); return u; };
    if (op === "join") res = M.Manifold.union(all(parts), all(tl));
    else if (op === "cut") res = M.Manifold.difference(parts[0], all(tl));
    else {
      const tool = tl.length > 1 ? M.Manifold.union(tl) : tl[0];
      if (tl.length > 1) temp.push(tool);
      res = M.Manifold.intersection(parts[0], tool);
    }
    temp.push(res);
    if (res.isEmpty()) return null;
    const types = new Map<number, string>();
    [...targets, ...tools].forEach((m, k) => m.faceTypes.forEach((t, g) => types.set(k * FACE_STEP + g, t)));
    // (not getMesh(3), which would turn a cut's walls the right way round itself: it corrupts Manifold's memory on
    // big cuts — 100+ holes — and every call after that fails. They're turned round below instead.)
    const got = res.getMesh();
    return toBodyMesh(got, targets[0].faceGroups.length / 2, types, op === "cut" ? targets.length * FACE_STEP : Infinity);
  } finally { for (const t of temp) t.delete(); }
}

/** Manifold's mesh back into the engine's shape: triangles grouped by face, normals, and the edges you'd see */
/** `inside`: faces numbered from here on came from what was cut away — their normals are turned round */
function toBodyMesh(out: any, keepFaces: number, types: Map<number, string>, inside: number): Omit<BodyMesh, "id"> {
  const np: number = out.numProp, vp: Float32Array = out.vertProperties, tv: Uint32Array = out.triVerts, fid: Uint32Array = out.faceID;
  const nv = vp.length / np, nt = tv.length / 3;
  const vertices = new Float32Array(nv * 3), normals = new Float32Array(nv * 3);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) {
    for (let k = 0; k < 3; k++) { const x = vp[i * np + k]; vertices[i * 3 + k] = x; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
    const nx = vp[i * np + 3], ny = vp[i * np + 4], nz = vp[i * np + 5], l = Math.hypot(nx, ny, nz) || 1;
    normals[i * 3] = nx / l; normals[i * 3 + 1] = ny / l; normals[i * 3 + 2] = nz / l;
  }
  // a cut's walls are the tool's faces seen from inside: turn their normals round (each vertex once; a vertex is only
  // ever on one face's side, as it carries that face's normal)
  if (inside < Infinity) {
    const flip = new Uint8Array(nv);
    for (let t = 0; t < nt; t++) if (fid[t] >= inside) for (let k = 0; k < 3; k++) flip[tv[t * 3 + k]] = 1;
    for (let i = 0; i < nv; i++) if (flip[i]) { normals[i * 3] = -normals[i * 3]; normals[i * 3 + 1] = -normals[i * 3 + 1]; normals[i * 3 + 2] = -normals[i * 3 + 2]; }
  }
  // faces: the first target's keep their numbers (some may now be empty), new ones follow in order
  const index = new Map<number, number>();
  for (let g = 0; g < keepFaces; g++) index.set(g, g);
  const extra = [...new Set(fid)].filter((f) => f >= keepFaces).sort((a, b) => a - b);
  for (const f of extra) if (!index.has(f)) index.set(f, index.size);
  const nf = index.size;
  const counts = new Int32Array(nf);
  for (let t = 0; t < nt; t++) counts[index.get(fid[t])!]++;
  const faceGroups = new Int32Array(nf * 2);
  let at = 0;
  for (let g = 0; g < nf; g++) { faceGroups[g * 2] = at; faceGroups[g * 2 + 1] = counts[g]; at += counts[g]; }
  const fill = new Int32Array(nf);
  const triangles = new Uint32Array(nt * 3);
  for (let t = 0; t < nt; t++) {
    const g = index.get(fid[t])!, d = faceGroups[g * 2] + fill[g]++;
    triangles[d * 3] = tv[t * 3]; triangles[d * 3 + 1] = tv[t * 3 + 1]; triangles[d * 3 + 2] = tv[t * 3 + 2];
  }
  const faceTypes: string[] = new Array(nf).fill("PLANE");
  for (const [f, g] of index) faceTypes[g] = types.get(f) ?? "PLANE";
  return { vertices, normals, triangles, faceGroups, faceTypes, bbox: [lo, hi], ...edgesOf(out, vertices, normals, tv, fid) };
}

/**
 * The lines drawn on the part: where two faces meet at an angle. Where they meet smoothly (a fillet running into a
 * flat) the normals either side agree, and, as in the exact view, there's no line.
 */
function edgesOf(out: any, vertices: Float32Array, normals: Float32Array, tv: Uint32Array, fid: Uint32Array) {
  const nv = vertices.length / 3;
  // the same point can be several vertices (one per face, each with its own normal): find the one they stand for
  const same = new Uint32Array(nv); for (let i = 0; i < nv; i++) same[i] = i;
  const from: Uint32Array | undefined = out.mergeFromVert, to: Uint32Array | undefined = out.mergeToVert;
  if (from && to) for (let i = 0; i < from.length; i++) same[from[i]] = to[i];
  const open = new Map<number, number>(); // edge (by its two points) → the half-edge that saw it first
  const lines: number[] = [];
  const nt = tv.length / 3;
  const agree = (a: number, b: number) => normals[a * 3] * normals[b * 3] + normals[a * 3 + 1] * normals[b * 3 + 1] + normals[a * 3 + 2] * normals[b * 3 + 2] > 0.996;
  for (let t = 0; t < nt; t++) for (let k = 0; k < 3; k++) {
    const a = tv[t * 3 + k], b = tv[t * 3 + ((k + 1) % 3)];
    const pa = same[a], pb = same[b];
    const key = pa < pb ? pa * nv + pb : pb * nv + pa;
    const h = open.get(key);
    if (h == null) { open.set(key, t * 3 + k); continue; }
    open.delete(key);
    const t2 = (h / 3) | 0;
    if (fid[t2] === fid[t]) continue;
    // the other side's vertices at these two points
    const a2 = tv[h], b2 = tv[t2 * 3 + (((h % 3) + 1) % 3)];
    const [o1, o2] = same[a2] === pa ? [a2, b2] : [b2, a2];
    if (agree(a, o1) && agree(b, o2)) continue;
    lines.push(vertices[a * 3], vertices[a * 3 + 1], vertices[a * 3 + 2], vertices[b * 3], vertices[b * 3 + 1], vertices[b * 3 + 2]);
  }
  const edges = new Float32Array(lines);
  return { edges, edgeGroups: new Int32Array([0, edges.length / 3]) };
}

/** a 3×4 matrix, row by row: [r00 r01 r02 tx, r10 r11 r12 ty, r20 r21 r22 tz] */
export type Mat34 = number[];
export const shiftMat = (v: Vec3): Mat34 => [1, 0, 0, v[0], 0, 1, 0, v[1], 0, 0, 1, v[2]];
/** turned `deg` degrees about the line through `c` along `axis` (right-handed, as OpenCascade turns things) */
export function turnMat(deg: number, c: Vec3, axis: Vec3): Mat34 {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1, [x, y, z] = [axis[0] / l, axis[1] / l, axis[2] / l];
  const a = (deg * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a), t = 1 - co;
  const r = [
    t * x * x + co, t * x * y - si * z, t * x * z + si * y,
    t * x * y + si * z, t * y * y + co, t * y * z - si * x,
    t * x * z - si * y, t * y * z + si * x, t * z * z + co,
  ];
  // p' = R (p - c) + c
  const tr = [0, 1, 2].map((i) => c[i] - (r[i * 3] * c[0] + r[i * 3 + 1] * c[1] + r[i * 3 + 2] * c[2]));
  return [r[0], r[1], r[2], tr[0], r[3], r[4], r[5], tr[1], r[6], r[7], r[8], tr[2]];
}
/** a drawn mesh moved by `m` (a pattern's copy): the same triangles, faces and edges, in the new place */
export function moveMesh<T extends FaceMesh & { edges?: Float32Array; bbox?: [Vec3, Vec3] }>(src: T, m: Mat34): T {
  const pt = (a: ArrayLike<number>) => {
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i], y = a[i + 1], z = a[i + 2];
      for (let r = 0; r < 3; r++) out[i + r] = m[r * 4] * x + m[r * 4 + 1] * y + m[r * 4 + 2] * z + m[r * 4 + 3];
    }
    return out;
  };
  const dir = (a: ArrayLike<number>) => {
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i], y = a[i + 1], z = a[i + 2];
      for (let r = 0; r < 3; r++) out[i + r] = m[r * 4] * x + m[r * 4 + 1] * y + m[r * 4 + 2] * z;
    }
    return out;
  };
  const vertices = pt(src.vertices);
  const out: any = { ...src, vertices, normals: dir(src.normals) };
  if (src.edges) out.edges = pt(src.edges);
  if (src.bbox) {
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < vertices.length; i += 3) for (let k = 0; k < 3; k++) { const v = vertices[i + k]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; }
    out.bbox = [lo, hi];
  }
  return out;
}
