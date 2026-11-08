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

// the part as a Manifold, kept while the same mesh is being cut again and again (the whole drag). Manifold objects
// live in WebAssembly memory, so the few kept are freed as they drop out.
const kept = new Map<object, any>();
const KEEP = 6;
function solidOf(m: FaceMesh, faceBase: number, keep: boolean): any {
  if (keep) { const k = kept.get(m); if (k) { kept.delete(m); kept.set(m, k); return k; } }
  const nv = m.vertices.length / 3, nt = m.triangles.length / 3;
  const props = new Float32Array(nv * 6);
  for (let i = 0; i < nv; i++) {
    props[i * 6] = m.vertices[i * 3]; props[i * 6 + 1] = m.vertices[i * 3 + 1]; props[i * 6 + 2] = m.vertices[i * 3 + 2];
    props[i * 6 + 3] = m.normals[i * 3]; props[i * 6 + 4] = m.normals[i * 3 + 1]; props[i * 6 + 5] = m.normals[i * 3 + 2];
  }
  // each triangle remembers its face, so the result can be grouped by face again and keep its edges
  const faceID = new Uint32Array(nt);
  for (let g = 0; g < m.faceGroups.length / 2; g++) faceID.fill(faceBase + g, m.faceGroups[g * 2], m.faceGroups[g * 2] + m.faceGroups[g * 2 + 1]);
  const mesh = new M.Mesh({ numProp: 6, vertProperties: props, triVerts: new Uint32Array(m.triangles), faceID });
  mesh.merge(); // faces are meshed separately: join them up where their edges meet
  const s = new M.Manifold(mesh);
  const st = s.status();
  if (st !== "NoError" && st !== 0 && st?.value !== 0) { s.delete(); throw new Error(`mesh isn't closed (${String(st?.constructor?.name ?? st)})`); }
  if (keep) {
    kept.set(m, s);
    while (kept.size > KEEP) { const [k, v] = kept.entries().next().value!; kept.delete(k); v.delete(); }
  }
  return s;
}

const FACE_STEP = 1_000_000;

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
    const tl = tools.map((t, i) => solidOf(t, (targets.length + i) * FACE_STEP, false));
    temp.push(...tl);
    let res: any;
    if (op === "join") res = M.Manifold.union([...parts, ...tl]);
    else if (op === "cut") res = M.Manifold.difference([parts[0], ...tl]);
    else {
      const tool = tl.length > 1 ? M.Manifold.union(tl) : tl[0];
      if (tl.length > 1) temp.push(tool);
      res = M.Manifold.intersection(parts[0], tool);
    }
    temp.push(res);
    if (res.isEmpty()) return null;
    const types = new Map<number, string>();
    [...targets, ...tools].forEach((m, k) => m.faceTypes.forEach((t, g) => types.set(k * FACE_STEP + g, t)));
    return toBodyMesh(res.getMesh(3), targets[0].faceGroups.length / 2, types);
  } finally { for (const t of temp) t.delete(); }
}

/** Manifold's mesh back into the engine's shape: triangles grouped by face, normals, and the edges you'd see */
function toBodyMesh(out: any, keepFaces: number, types: Map<number, string>): Omit<BodyMesh, "id"> {
  const np: number = out.numProp, vp: Float32Array = out.vertProperties, tv: Uint32Array = out.triVerts, fid: Uint32Array = out.faceID;
  const nv = vp.length / np, nt = tv.length / 3;
  const vertices = new Float32Array(nv * 3), normals = new Float32Array(nv * 3);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nv; i++) {
    for (let k = 0; k < 3; k++) { const x = vp[i * np + k]; vertices[i * 3 + k] = x; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
    const nx = vp[i * np + 3], ny = vp[i * np + 4], nz = vp[i * np + 5], l = Math.hypot(nx, ny, nz) || 1;
    normals[i * 3] = nx / l; normals[i * 3 + 1] = ny / l; normals[i * 3 + 2] = nz / l;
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
