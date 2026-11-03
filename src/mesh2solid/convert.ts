// Mesh → editable solid: the whole pipeline, with sensible choices made for you.
//   read & weld → orient → close small gaps → drop paper-thin leftovers → recognise faces → (features) → rebuild B-rep
import * as fit from "./fit";
import { type RawMesh, Topo, MeshError, compact, fixWinding, readTriangles, volume, weld } from "./mesh";
import { bodies, closeGaps, orientPieces } from "./repair";
import { type Region, segment, triLabels } from "./segment";
import { findThreads } from "./threads";

export { MeshError };

export interface Prepared {
  topo: Topo;
  regions: Region[];
  tol: number;
  /** mesh piece → the solid it belongs to (cavities belong to the solid around them) */
  solidOfPiece: Int32Array;
  gapsFilled: number;
  sliversDropped: number;
  /** share of the surface (by area) recognised as true planes, cylinders, cones, balls, tori or threads */
  recognised: number;
  meshVolume: number;
}

export type Progress = (stage: string, f: number) => void;

/** a tolerance that suits this mesh: tight enough that a fillet's first facet row isn't mistaken for the flat face beside it */
export function autoTolerance(scale: number) { return Math.min(0.01, Math.max(0.001, scale * 5e-5)); }

export function prepare(bytes: Uint8Array, name: string, progress?: Progress): Prepared {
  progress?.("Reading the mesh", 0);
  let raw: RawMesh = weld(readTriangles(bytes, name));
  if (raw.F.length / 3 < 4) throw new MeshError("That file has too few triangles to make a solid");
  if (raw.F.length / 3 > 400_000) throw new MeshError("That mesh is too dense to rebuild here (over 400,000 triangles)");
  fixWinding(raw);
  let topo = new Topo(raw);
  const tol = autoTolerance(topo.scale);
  // close small gaps
  let gapsFilled = 0;
  const closed = closeGaps(topo, tol);
  if (closed) { raw = closed.mesh; gapsFilled = closed.filled; fixWinding(raw); topo = new Topo(raw); }
  // pieces: outward-facing, cavities inside, paper-thin leftovers dropped
  let info = bodies(topo, tol);
  if (info.slivers.size && info.slivers.size < topo.nBodies) {
    const keep: number[] = [];
    for (let t = 0; t < topo.nf; t++) if (!info.slivers.has(topo.body[t])) keep.push(t);
    const F = new Int32Array(keep.length * 3); keep.forEach((t, i) => F.set(raw.F.subarray(3 * t, 3 * t + 3), 3 * i));
    raw = compact({ V: raw.V, F }); topo = new Topo(raw); info = bodies(topo, tol);
  }
  const sliversDropped = Math.max(0, info.slivers.size);
  if (orientPieces(raw, topo, info)) { topo = new Topo(raw); info = bodies(topo, tol); }
  const solidOfPiece = new Int32Array(topo.nBodies);
  for (let b = 0; b < topo.nBodies; b++) {
    let x = b, depth = 0;
    // an island inside a cavity is a solid of its own; a cavity belongs to the solid around it
    while (info.cavityOf.has(x) && depth < 20) { depth++; if (depth % 2 === 1) { x = info.cavityOf.get(x)!; } else break; }
    solidOfPiece[b] = depth % 2 === 1 ? x : b;
  }
  progress?.("Finding faces", 0.1);
  // screw threads first: their helical flanks aren't any primitive, and would otherwise shatter into thousands of bits
  const fixed: Region[] = findThreads(topo, tol).map((th, i) => ({ id: -1 - i, tris: th.tris, model: th.model, kind: "thread", groups: 1000 }));
  const regions = segment(topo, { tol, fixed, progress: (f) => progress?.("Finding faces", 0.1 + 0.6 * f) });
  let rec = 0, tot = 0;
  for (const r of regions) { const a = topo.area(r.tris); tot += a; if (r.model) rec += a; }
  return { topo, regions, tol, solidOfPiece, gapsFilled, sliversDropped, recognised: tot ? rec / tot : 0, meshVolume: Math.abs(volume(topo.V, topo.F)) };
}

export function describeRegions(regions: Region[]) {
  const counts: Record<string, number> = {};
  for (const r of regions) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
  return counts;
}

export { triLabels, fit };
