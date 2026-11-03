// Mesh → editable solid: the whole pipeline, with sensible choices made for you.
//   read & weld → orient → close small gaps → drop paper-thin leftovers → recognise faces → (features) → rebuild B-rep
import * as fit from "./fit";
import { type RawMesh, Topo, MeshError, compact, fixWinding, readTriangles, volume, weld } from "./mesh";
import { bodies, closeGaps, orientPieces } from "./repair";
import { type Region, segment, triLabels } from "./segment";
import { findThreads } from "./threads";
import { mark } from "./prof";
import { type V3, dot } from "./la";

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
  mark("start");
  let raw: RawMesh = weld(readTriangles(bytes, name));
  mark("read+weld");
  if (raw.F.length / 3 < 4) throw new MeshError("That file has too few triangles to make a solid");
  if (raw.F.length / 3 > 400_000) throw new MeshError("That mesh is too dense to rebuild here (over 400,000 triangles)");
  fixWinding(raw);
  let topo = new Topo(raw);
  mark("topo");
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
  mark("repair");
  progress?.("Finding faces", 0.1);
  // screw threads first: their helical flanks aren't any primitive, and would otherwise shatter into thousands of bits
  const fixed: Region[] = findThreads(topo, tol).map((th, i) => ({ id: -1 - i, tris: th.tris, model: th.model, kind: "thread", groups: 1000 }));
  mark("threads");
  const regions = segment(topo, { tol, fixed, progress: (f) => progress?.("Finding faces", 0.1 + 0.6 * f) });
  alignAxes(topo, regions, tol);
  mark("segment");
  let rec = 0, tot = 0;
  for (const r of regions) { const a = topo.area(r.tris); tot += a; if (r.model) rec += a; }
  return { topo, regions, tol, solidOfPiece, gapsFilled, sliversDropped, recognised: tot ? rec / tot : 0, meshVolume: Math.abs(volume(topo.V, topo.F)) };
}

/**
 * CAD parts are square to themselves: a hole runs square to the face it's drilled in, a shaft along X, Y or Z. Fitting
 * a few facets (or a thread's helix) leaves its axis a hair off that — harmless to look at, but enough for a later
 * boolean to fail where the feature's end meets that face. So an axis within a fraction of a degree of a flat face's
 * normal or of X / Y / Z is set exactly onto it, as long as the surface still fits.
 */
function alignAxes(topo: Topo, regions: Region[], tol: number) {
  const dirs: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const r of regions) if (r.model?.type === "plane") dirs.push(r.model.normal);
  const COS = Math.cos((0.2 * Math.PI) / 180);
  for (const r of regions) {
    const m = r.model as any;
    if (!m || !m.axis || r.model!.type === "plane") continue;
    let best: V3 | null = null, bc = COS;
    for (const d of dirs) { const c = Math.abs(dot(d, m.axis)); if (c > bc && c < 1 - 1e-15) { bc = c; best = d; } }
    if (!best) continue;
    const d = topo.regionData(r.tris);
    const m2 = fit.withAxis(m, best, d.V);
    if (m.type === "thread" || fit.check(m2, d.V, d.C, d.N, tol, Math.PI)) r.model = m2;
  }
}

export function describeRegions(regions: Region[]) {
  const counts: Record<string, number> = {};
  for (const r of regions) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
  return counts;
}

export { triLabels, fit };
