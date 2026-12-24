// Mesh → editable solid: the whole pipeline, with sensible choices made for you.
//   read & weld → orient → close small gaps → drop paper-thin leftovers → recognise faces → (features) → rebuild B-rep
import * as fit from "./fit";
import { type RawMesh, Topo, MeshError, compact, fixWinding, readTriangles, volume, weld } from "./mesh";
import { apart, bodies, closeGaps, dropMidpoints, crowdedEdges, dropFlaps, dropWalls, fixTJunctions, orientPieces } from "./repair";
import { hairOff } from "./square";
import { type Region, estimateSag, regionAdjacency, sagVolume, segment, triLabels } from "./segment";
import { findThreads } from "./threads";
import { joinPieces } from "./join";
import { mark } from "./prof";
import { decimate, thinTo } from "./thin";
import { type V3, add, addScaled, cross, dot, len, scale, sub } from "./la";

export { MeshError };

export interface Prepared {
  /** it sat a hair off square and was set square first: by this many degrees (`prepareTrued`) */
  trued?: number;
  topo: Topo;
  regions: Region[];
  tol: number;
  /** the tolerance the part's size would give (what `tol` is unless one was asked for) */
  autoTol: number;
  /** mesh piece → the solid it belongs to (cavities belong to the solid around them) */
  solidOfPiece: Int32Array;
  gapsFilled: number;
  sliversDropped: number;
  /** share of the surface (by area) recognised as true planes, cylinders, cones, balls, tori or threads */
  recognised: number;
  /** it was thinned from this many triangles first */
  thinnedFrom?: number;
  /** triangles the file had that were left out: a corner that isn't a number (see mesh.ts readTriangles) */
  skipped?: number;
  /** this many overlapping pieces were joined into one first (see join.ts) */
  joined?: number;
  /** what the part holds: the mesh's volume, with what its facets cut off its round faces made up for (`sagVolume`) */
  meshVolume: number;
}

export type Progress = (stage: string, f: number) => void;

/** a tolerance that suits this mesh: tight enough that a fillet's first facet row isn't mistaken for the flat face beside it */
export function autoTolerance(scale: number) { return Math.min(0.01, Math.max(0.001, scale * 5e-5)); }

/** `tolerance`: how closely faces must follow the mesh (mm); by default, from the part's size. (The file as it is: its
 *  overlapping pieces aren't joined — `prepareJoined` does that, as the import does) */
export function prepare(bytes: Uint8Array, name: string, progress?: Progress, tolerance?: number, square?: number[]): Prepared {
  const read = readMesh(bytes, name, progress);
  return square ? prepareMesh(turnMesh(read, square), progress, tolerance) : prepareTrued(read, progress, tolerance);
}
/**
 * `prepareMesh`, with a part that sits a hair off square (`hairOff`: under half a degree) set exactly square first —
 * turned about its own middle, so it stays where it is — and its faces found again on that. `trued` says by how much.
 */
export function prepareTrued(read: RawMesh & { thinnedFrom?: number; joined?: number; skipped?: number }, progress?: Progress, tolerance?: number, hooks: PrepareHooks = {}): Prepared {
  const p = prepareMesh(read, progress, tolerance, hooks);
  const h = hairOff(p);
  if (!h) return p;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < read.V.length; i++) { const k = i % 3; if (read.V[i] < lo[k]) lo[k] = read.V[i]; if (read.V[i] > hi[k]) hi[k] = read.V[i]; }
  const c = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  const q = prepareMesh(turnMesh(read, h.R, c), progress, tolerance, hooks);
  q.trued = h.degrees;
  return q;
}
/** `prepare`, its overlapping pieces joined into one first, as the import works on it */
export async function prepareJoined(bytes: Uint8Array, name: string, progress?: Progress, tolerance?: number, square?: number[]): Promise<Prepared> {
  const read = await readJoined(bytes, name, progress);
  return square ? prepareMesh(turnMesh(read, square), progress, tolerance) : prepareTrued(read, progress, tolerance);
}

/** the file read and welded (`readMesh`), and its overlapping pieces joined into one (join.ts) */
export async function readJoined(bytes: Uint8Array, name: string, progress?: Progress): Promise<RawMesh & { thinnedFrom?: number; joined?: number; skipped?: number }> {
  const raw = readMesh(bytes, name, progress, false);
  const j = await joinPieces(raw);
  mark("join");
  const whole = j ? { ...j.mesh, joined: j.pieces, skipped: raw.skipped } : raw, n = whole.F.length / 3;
  if (n <= MAX_TRIS) return whole;
  progress?.("Thinning the mesh", 0.02);
  const t = await thinTo(whole, THIN_TO);
  mark("thin");
  return { ...whole, ...(t?.mesh ?? decimate(whole, THIN_TO)), thinnedFrom: n };
}
/**
 * A file's mesh to keep as a mesh: one closed surface, mended as the import mends it, of `most` triangles at the most
 * (`from`: how many the file has; `off`: how far the surface moved at the most to get there, mm). null when it can't be
 * made whole.
 */
export async function wholeMesh(bytes: Uint8Array, name: string, most: number): Promise<{ V: Float64Array; F: Int32Array; from: number; off: number } | null> {
  const raw = readMesh(bytes, name, undefined, false), j = await joinPieces(raw), m = apart(mend(j?.mesh ?? raw).raw);
  const t = m && await thinTo(m, most);
  return t && { V: t.mesh.V, F: t.mesh.F, from: raw.F.length / 3, off: t.off };
}

/** the mesh turned (3×3 row-major: p' = R p, or about `about`: p' = c + R (p − c)) — Stand it square */
export function turnMesh<M extends RawMesh>(m: M, R: number[], about: number[] = [0, 0, 0]): M {
  const V = new Float64Array(m.V.length);
  for (let i = 0; i < V.length; i += 3) {
    const x = m.V[i] - about[0], y = m.V[i + 1] - about[1], z = m.V[i + 2] - about[2];
    V[i] = about[0] + R[0] * x + R[1] * y + R[2] * z; V[i + 1] = about[1] + R[3] * x + R[4] * y + R[5] * z; V[i + 2] = about[2] + R[6] * x + R[7] * y + R[8] * z;
  }
  return { ...m, V };
}

/** the file read and welded: the same whatever tolerance or choice comes later, so a session reads it once */
export function readMesh(bytes: Uint8Array, name: string, progress?: Progress, thin = true): RawMesh & { thinnedFrom?: number; skipped?: number } {
  progress?.("Reading the mesh", 0);
  mark("start");
  const soup = readTriangles(bytes, name);
  // (corners a billion units apart — a garbled file's numbers — are no part: every tolerance, the weld's too, would
  // follow its size)
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < soup.length; i++) { const x = soup[i]; if (x < lo) lo = x; if (x > hi) hi = x; }
  if (!(hi - lo < 1e9)) throw new MeshError("Its corners are absurdly far apart: the file looks damaged");
  let raw: RawMesh & { thinnedFrom?: number; skipped?: number } = weld(soup);
  // (stray facets hanging off the surface and walls left inside go before anything reads its pieces: the join, the gaps)
  if (crowdedEdges(raw.F).size) {
    const flaps = dropFlaps(raw);
    if (flaps && flaps.mesh.F.length >= 12) raw = { V: raw.V, F: flaps.mesh.F };
    const walls = dropWalls(raw);
    if (walls) raw = compact({ V: raw.V, F: walls.mesh.F });
  }
  if (soup.skipped) raw.skipped = soup.skipped;
  mark("read+weld");
  const n = raw.F.length / 3;
  if (n < 4) throw new MeshError("That file has too few triangles to make a solid");
  // too dense to rebuild as it is: thinned first (flat areas most, sharp edges and small rounds least); the mesh itself
  // still comes in whole if it stays a mesh
  if (thin && n > MAX_TRIS) {
    progress?.("Thinning the mesh", 0.02);
    raw = { ...decimate(raw, THIN_TO), ...(raw.skipped ? { skipped: raw.skipped } : {}) };
    raw.thinnedFrom = n;
    mark("thin");
  }
  return raw;
}
/** meshes denser than this are thinned to `THIN_TO` before they're rebuilt */
export let MAX_TRIS = 400_000, THIN_TO = 250_000;
/** (for tests: thin smaller meshes) */
export function setThinning(max: number, to: number) { MAX_TRIS = max; THIN_TO = to; }

export interface PrepareHooks {
  /** the mesh as it'll be worked on (repaired), before any face is found */
  onMesh?(V: Float64Array, F: Int32Array): void;
  /** faces as they're found: these triangles were found to be one face (`fitted`: a true plane, cylinder…) */
  onFace?(tris: number[], fitted: boolean): void;
}

/**
 * Faces known already (a solid's own mesh, for Make this a step): each triangle's face, and what kind of surface each
 * face is ("plane", "cylinder"… or null: work it out). They're taken as found instead of being looked for — as long as
 * the mesh needed no repair that changed its triangles.
 */
export interface KnownFaces { face: Int32Array; kinds: (fit.Analytic | null)[]; sag: number; /** the exact surface, when the kernel says what it is */ models?: (fit.Model | null)[] }

/** a read mesh, mended: turned outward, its cracks and small gaps closed, cavities known for what they are, scraps dropped */
function mend(read: RawMesh, tolerance?: number, /** its triangles are known one by one: none taken out or put in but to close it */ asIs = false) {
  // (a copy: the read mesh is kept for the next tolerance, and repairs turn its triangles round in place)
  let raw: RawMesh = { V: read.V, F: read.F.slice() };
  fixWinding(raw);
  let topo = new Topo(raw);
  mark("topo");
  const autoTol = autoTolerance(topo.scale), tol = tolerance && tolerance > 0 ? tolerance : autoTol;
  // close the cracks that are only T-junctions (one side's edge meeting several on the other), then small gaps
  const tj = fixTJunctions(raw, topo.scale);
  if (tj) { raw = tj.mesh; fixWinding(raw); topo = new Topo(raw); }
  let gapsFilled = 0;
  const closed = closeGaps(topo, tol);
  if (closed) { raw = closed.mesh; gapsFilled = closed.filled; fixWinding(raw); topo = new Topo(raw); }
  // corners in the middle of straight edges, which aren't on the round faces the rest are on
  const mid = asIs ? null : dropMidpoints(raw);
  if (mid) { if ((globalThis as any).PIPEDBG) console.log(`[m2s] ${mid.dropped} corners in the middle of straight edges dropped`); raw = compact(mid.mesh); topo = new Topo(raw); }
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
  return { raw, topo, info, autoTol, tol, gapsFilled, sliversDropped };
}
/** a read mesh, repaired and taken apart into faces, to `tolerance` (by default, from the part's size) */
export function prepareMesh(read: RawMesh & { thinnedFrom?: number; joined?: number; skipped?: number }, progress?: Progress, tolerance?: number, hooks: PrepareHooks = {}, known?: KnownFaces): Prepared {
  const { topo, info, autoTol, gapsFilled, sliversDropped, ...made } = mend(read, tolerance, !!known);
  let tol = made.tol;
  const solidOfPiece = new Int32Array(topo.nBodies);
  for (let b = 0; b < topo.nBodies; b++) {
    let x = b, depth = 0;
    // an island inside a cavity is a solid of its own; a cavity belongs to the solid around it
    while (info.cavityOf.has(x) && depth < 20) { depth++; if (depth % 2 === 1) { x = info.cavityOf.get(x)!; } else break; }
    solidOfPiece[b] = depth % 2 === 1 ? x : b;
  }
  mark("repair");
  hooks.onMesh?.(topo.V, topo.F);
  progress?.("Finding faces", 0.1);
  // screw threads first: their helical flanks aren't any primitive, and would otherwise shatter into thousands of bits
  const fixed: Region[] = (known ? [] : findThreads(topo, tol)).map((th, i) => ({ id: -1 - i, tris: th.tris, model: th.model, kind: "thread", groups: 1000 }));
  mark("threads");
  for (const th of fixed) hooks.onFace?.(th.tris, true);
  // (a gap closed adds triangles after the mesh's own, which keep their order: those go with the face beside them)
  const byKnown = !!known && !sliversDropped && topo.nf >= known.face.length && topo.nf - known.face.length < 0.02 * topo.nf;
  const faces = (t: number, from = 0.1, share = 0.6) => segment(topo, { tol: t, fixed, progress: (f) => progress?.("Finding faces", from + share * f), onFace: hooks.onFace });
  const fine = !byKnown && !(tolerance && tolerance > 0) ? finerTolerance(topo, tol, fixed) : null;
  let regions = byKnown ? knownRegions(topo, known!, tol) : faces(fine ?? tol);
  if (fine && recognisedShare(topo, regions) < 0.98) {
    const usual = faces(tol, 0.5, 0.2);
    if ((globalThis as any).PIPEDBG) console.log(`[m2s] cut finely: at ${fine.toFixed(5)} ${(100 * recognisedShare(topo, regions)).toFixed(1)}% recognised, at ${tol} ${(100 * recognisedShare(topo, usual)).toFixed(1)}%`);
    if (recognisedShare(topo, usual) >= recognisedShare(topo, regions)) regions = usual;
  }
  // the part's size asks for a tolerance its mesh can't keep (a small part cut coarsely, or drawn a hair off true): its
  // curves came back as rings of flat facets. Then the tolerance its own facets were cut to is tried, and kept if the
  // curves come back whole
  let autoUsed = autoTol;
  if (!(tolerance && tolerance > 0) && !known) {
    const loose = looserTolerance(topo, regions, tol, fixed);
    if (loose) {
      const again = faces(loose, 0.7, 0.05);
      const before = facetted(topo, regions), after = facetted(topo, again);
      if ((globalThis as any).PIPEDBG) console.log(`[m2s] tolerance ${tol} left ${before.count} facets (${(100 * before.share).toFixed(1)}% of it); at ${loose.toFixed(4)}: ${again.length} faces (was ${regions.length}), ${after.count} facets`);
      if (again.length <= 0.8 * regions.length && (after.share <= 0.5 * before.share || after.flat <= 0.5 * before.flat) && recognisedShare(topo, again) >= recognisedShare(topo, regions) - 0.01) {
        regions = again; tol = loose; autoUsed = loose;
      }
    }
  }
  settle(topo, regions, tol);
  alignAxes(topo, regions, tol);
  if (!(globalThis as any).SNAPOFF) snapCoaxial(topo, regions, tol);
  mark("segment");
  let rec = 0, tot = 0;
  for (const r of regions) { const a = topo.area(r.tris); tot += a; if (r.model) rec += a; }
  return { topo, regions, tol, autoTol: autoUsed, solidOfPiece, gapsFilled, sliversDropped, recognised: tot ? rec / tot : 0, meshVolume: Math.abs(volume(topo.V, topo.F)) + sagVolume(topo, regions), thinnedFrom: read.thinnedFrom, joined: read.joined, ...(read.skipped ? { skipped: read.skipped } : {}) };
}

/** two bits of one round side: rods or cones that have all but the same axis, and the same size, at `at` */
function onePiece(a: Region, b: Region, at: V3): boolean {
  const round = (m: any): { o: V3; d: V3; r: number } | null => {
    if (m?.type !== "cylinder" && m?.type !== "cone") return null;
    const from = m.type === "cone" ? m.apex : m.origin, h = dot(sub(at, from), m.axis);
    return { o: addScaled(from, m.axis, h), d: m.axis, r: m.type === "cone" ? Math.abs(h) * Math.tan(m.angle) : m.radius };
  };
  const x = round(a.model), y = round(b.model);
  return !!x && !!y && Math.abs(dot(x.d, y.d)) > 0.9994 && len(sub(x.o, y.o)) < 0.05 * x.r && Math.abs(x.r - y.r) < 0.05 * x.r;
}
/**
 * How much of the surface came back as facets of a curve: flat faces of a few triangles each, meeting others like them
 * at gentle creases (a degree to 25°) — what a round face the tolerance couldn't follow turns into. (A hexagon's sides
 * meet at 60°; a polygon whose corners all lie on a circle is a cylinder at any tolerance.) Or as the same side in a few bits, each
 * its own cone.
 */
export function facetted(topo: Topo, regions: Region[]): { share: number; count: number; /** the flat ones' share by themselves */ flat: number } {
  const small = new Set(regions.filter((r) => r.model?.type === "plane" && r.tris.length <= 4).map((r) => r.id));
  const round = regions.filter((r) => r.model?.type === "cylinder" || r.model?.type === "cone");
  if (small.size < 2 && round.length < 2) return { share: 0, count: 0, flat: 0 };
  const adj = regionAdjacency(topo, triLabels(topo, regions));
  const lo = Math.PI / 180, hi = (25 * Math.PI) / 180, byId = new Map(regions.map((r) => [r.id, r]));
  let area = 0, total = 0, count = 0, flat = 0;
  for (const r of regions) {
    const a = topo.area(r.tris);
    total += a;
    if (!small.has(r.id)) {
      if (r.model?.type !== "cylinder" && r.model?.type !== "cone") continue;
      const mine = topo.verts(r.tris);
      for (const [n, [ang]] of adj.get(r.id) ?? []) {
        const o = byId.get(n)!; if (ang > hi || (o.model?.type !== "cylinder" && o.model?.type !== "cone")) continue;
        const theirs = new Set(topo.verts(o.tris)), both = mine.filter((v) => theirs.has(v)); if (!both.length) continue;
        if (onePiece(r, o, both.reduce((c, v) => addScaled(c, topo.vertex(v), 1 / both.length), [0, 0, 0] as V3))) { area += a; count += Math.max(1, r.tris.length >> 2); break; }
      }
      continue;
    }
    for (const [n, [ang]] of adj.get(r.id) ?? []) if (small.has(n) && ang >= lo && ang <= hi) { area += a; flat += a; count++; break; }
  }
  return { share: total ? area / total : 0, count, flat: total ? flat / total : 0 };
}
const recognisedShare = (topo: Topo, regions: Region[]) => {
  let rec = 0, tot = 0;
  for (const r of regions) { const a = topo.area(r.tris); tot += a; if (r.model) rec += a; }
  return tot ? rec / tot : 0;
};
/**
 * The tolerance to look for faces with on a mesh cut far finer than the usual one can tell (its facets off their curves by under
 * an eighth of it), or null: four times what its facets are off. At the usual tolerance a patch of a hundred such triangles is
 * flat, or a bit of any cylinder there is, and a rounded box of 240,000 triangles was half freeform until v0.28.
 */
function finerTolerance(topo: Topo, tol: number, threads: Region[]): number | null {
  if (topo.nf < 20_000) return null;
  const skip = new Uint8Array(topo.nf); for (const th of threads) for (const t of th.tris) skip[t] = 1;
  const sag = estimateSag(topo, 40, threads.length ? skip : undefined);
  // (no finer than a file's own rounding: seven figures of the part's size)
  return sag < tol / 8 ? Math.max(4 * sag, 2e-6 * topo.scale) : null;
}
/**
 * A looser tolerance worth trying, or null: when a good part of the surface (six faces or more, and a fiftieth of its
 * area) came back as facets of curves. The tolerance the mesh's own facets were cut to (their sag), at least twice the
 * one used — and no looser than the loosest the part's size would ever get (a hundredth of a millimetre, a little more
 * on a big part).
 */
function looserTolerance(topo: Topo, regions: Region[], tol: number, threads: Region[]): number | null {
  const f = facetted(topo, regions);
  if (f.count < 6 || f.share < 0.02) return null;
  const cap = Math.max(0.01, 1e-4 * topo.scale);
  // (a thread's fine facets say nothing about how finely the rest was cut)
  const skip = new Uint8Array(topo.nf); for (const th of threads) for (const t of th.tris) skip[t] = 1;
  const t = Math.min(Math.max(estimateSag(topo, 40, threads.length ? skip : undefined), 2 * tol), cap);
  return t > 1.5 * tol ? t : null;
}

/** a solid's own faces as regions: its triangles grouped by face, each fitted as the kind of surface it is */
function knownRegions(topo: Topo, known: KnownFaces, tol: number): Region[] {
  fit.setSagCap(Math.min(0.3, Math.max(2 * tol, 3 * known.sag)));
  const face = new Int32Array(topo.nf).fill(-1);
  face.set(known.face.subarray(0, Math.min(known.face.length, topo.nf)));
  // triangles closing a gap: the face of a neighbour, spreading in from the mesh's own
  for (let more = true, pass = 0; more && pass < 50; pass++) {
    more = false;
    for (let t = known.face.length; t < topo.nf; t++) {
      if (face[t] >= 0) continue;
      for (let j = topo.nbrStart[t]; j < topo.nbrStart[t + 1]; j++) { const u = topo.nbrList[j]; if (face[u] >= 0) { face[t] = face[u]; more = true; break; } }
    }
  }
  const byFace = new Map<number, number[]>();
  for (let t = 0; t < topo.nf; t++) { const f = face[t]; (byFace.get(f) ?? byFace.set(f, []).get(f)!).push(t); }
  const out: Region[] = [];
  let id = 0;
  for (const [f, tris] of byFace) {
    const d = topo.regionData(tris);
    const k = f >= 0 ? known.kinds[f] : null;
    // (its exact surface, when the kernel gave it and the triangles lie on it; else its own kind fitted; a face the
    // kernel calls freeform may still be flat or round)
    const exact = f >= 0 ? known.models?.[f] : null;
    const model = (exact && fit.maxDist(exact, d.V) <= Math.max(3 * tol, 0.03) ? exact : null) ?? (k ? fit.bestFit(d.V, d.C, d.N, tol, (35 * Math.PI) / 180, [k]) : null) ?? fit.bestFit(d.V, d.C, d.N, tol, (35 * Math.PI) / 180, fit.ORDER);
    if ((globalThis as any).PIPEDBG && !model) console.log(`[m2s]   face ${f} (${k ?? "freeform"}): ${tris.length} triangles, area ${topo.area(tris).toFixed(1)} — no surface fits`);
    out.push({ id: id++, tris, model, kind: model ? model.type : "freeform", groups: 1 });
  }
  return out;
}

/**
 * Each round face's surface, fitted once more to all of its corners, to the end. While faces grow a surface is only asked to come within the tolerance, and
 * one that did was left at that. The corners of a CAD program's mesh lie on its surfaces to the fifth or sixth decimal, all but the few of a triangle that
 * belongs to the face beside it: so where seven in ten of them agree on a surface ten times closer than all of them do, that's the one, and the
 * triangles that don't lie on it go to the neighbour they do lie on. (A 1.1 mm round came in as 1.05, three of its thirteen corners being a
 * neighbour's, and wouldn't go on with the twelve beside it that had come out right: a bracket's rib, until v0.28.)
 */
function settle(topo: Topo, regions: Region[], tol: number) {
  const apart: Region[] = [];
  for (const r of regions) {
    const m = r.model; if (m?.type !== "cylinder") continue;
    const d = topo.regionData(r.tris), V = d.V, n = V.length / 3; if (n < 5) continue;
    const off = (x: fit.Model): Float64Array => Float64Array.from({ length: n }, (_, i) => fit.distance1(x, V[3 * i], V[3 * i + 1], V[3 * i + 2]));
    const rms = (q: Float64Array) => Math.sqrt(q.reduce((a, b) => a + b * b, 0) / q.length), was = off(m), before = rms(was);
    // (near enough as it is: a truer fit by a hair only takes its axis off the upright it was put on, and the faces beside it off one another)
    if (before < Math.max(1e-6, 0.1 * tol)) continue;
    // (a little nearer isn't worth it either: that's a surface that isn't one, letters cut into short arcs, and any other is as good)
    /** the same kind of surface through some of its corners (with too few to say which way its axis goes, round the one it has) */
    const through = (x: fit.Model, l: ArrayLike<number>): fit.Model | null => { const P = new Float64Array(3 * l.length); for (let i = 0; i < l.length; i++) for (let k = 0; k < 3; k++) P[3 * i + k] = V[3 * l[i] + k]; const q = l.length >= 12 || x.type !== "cylinder" ? fit.refine(x, P) : fit.withAxis(x, x.axis, P); return q.type === x.type ? q : null; };
    const holds = (x: fit.Model) => fit.check(x, V, d.C, d.N, tol, Math.PI), every = Array.from({ length: n }, (_, i) => i), all = through(m, every); let best: fit.Model = m, least = before, bits = false;
    // (three lines along a rod lie on some rod whatever they are: it takes five before their agreeing says anything)
    const lines = (x: fit.Model, l: number[]): number => { if (x.type !== "cylinder" && x.type !== "cone") return Infinity; const a = x.axis, seen: number[][] = []; for (const i of l) { const p = [V[3 * i], V[3 * i + 1], V[3 * i + 2]], o = x.type === "cylinder" ? x.origin : x.apex, w = p.map((c, k) => c - o[k]), h = w[0] * a[0] + w[1] * a[1] + w[2] * a[2], q = w.map((c, k) => c - h * a[k]), l = Math.hypot(...q) || 1, u = q.map((c) => c / l); if (!seen.some((y) => Math.hypot(y[0] - u[0], y[1] - u[1], y[2] - u[2]) * l < 2 * tol)) seen.push(u); } return seen.length; };
    if (all) { const q = rms(off(all)); if (q < 0.25 * least && lines(all, every) >= 5 && holds(all)) { best = all; least = q; } }
    if (n >= 8 && least > 0.02 * tol) {
      // the seven in ten that agree best, fitted again and again until they're the same ones
      const h = Math.ceil(0.7 * n), nearest = (q: Float64Array) => every.slice().sort((a, b) => q[a] - q[b]).slice(0, h), of = (q: Float64Array, l: number[]) => Math.sqrt(l.reduce((a, i) => a + q[i] * q[i], 0) / l.length);
      const first = off(best), start = of(first, nearest(first)); let core: { x: fit.Model; by: number } | null = null;
      for (const from of [best, ...(all ? [all] : [])]) { let x = from, by = Infinity; for (let k = 0; k < 15; k++) { const t = through(x, nearest(off(x))); if (!t) break; const q = off(t), e = of(q, nearest(q)); if (!(e < 0.999 * by)) break; x = t; by = e; } if (by < (core?.by ?? Infinity)) core = { x, by }; }
      if (core && core.by < 0.1 * start && core.by < 0.05 * tol && lines(core.x, nearest(off(core.x))) >= 5) { const q = off(core.x), far = Math.max(...q); if (far < 3 * tol && q.filter((a) => a > tol).length <= 0.3 * n) { best = core.x; bits = far > 0.2 * tol; } }
    }
    // (and only for a size that's really another: a face moved for less than a hundredth of its radius gains nothing, and may no longer meet the ones beside it)
    if (best.type !== "cylinder" || Math.abs(best.radius - m.radius) < 0.01 * m.radius) continue;
    r.model = fit.clean(best); if (bits) apart.push(r);
  }
  if (!apart.length) return;
  const L = triLabels(topo, regions), byId = new Map(regions.map((r) => [r.id, r])), gone = new Map<Region, Set<number>>(); let moved = 0;
  const lies = (r: Region | undefined, t: number, most: number) => { const m = r?.model; return !!m && m.type !== "thread" && [0, 1, 2].every((k) => { const v = 3 * topo.F[3 * t + k]; return fit.distance1(m, topo.V[v], topo.V[v + 1], topo.V[v + 2]) <= most; }); };
  for (const r of apart) for (let more = true; more;) {
    more = false;
    for (const t of r.tris) {
      if (L[t] !== r.id || lies(r, t, 0.2 * tol)) continue;
      const to = [...new Set(Array.from({ length: topo.nbrStart[t + 1] - topo.nbrStart[t] }, (_, i) => L[topo.nbrList[topo.nbrStart[t] + i]]))].find((id) => id !== r.id && lies(byId.get(id), t, 0.2 * tol));
      if (to === undefined) continue; L[t] = to; byId.get(to)!.tris.push(t); (gone.get(r) ?? gone.set(r, new Set()).get(r)!).add(t); more = true; moved++;
    }
  }
  for (const [r, l] of gone) r.tris = r.tris.filter((t) => !l.has(t));
  if ((globalThis as any).PIPEDBG) console.log(`[m2s] ${apart.length} round faces settled on most of their corners, ${moved} triangles to the faces beside them`);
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
  const COS = Math.cos((0.2 * Math.PI) / 180), FAR = Math.cos((1.5 * Math.PI) / 180);
  // (a low round face, or a narrow strip of one, says little about which way its axis goes: half a degree out over a millimetre is within the tolerance. So
  // there it goes the way what's beside it says, up to a degree and a half off: square to a flat side, along where two of them meet, or as the bigger
  // round side next to it does. The biggest first)
  const adj = regionAdjacency(topo, triLabels(topo, regions)), byId = new Map(regions.map((r) => [r.id, r])), area = new Map(regions.map((r) => [r, topo.area(r.tris)]));
  const beside = (r: Region): V3[] => {
    const near = [...(adj.get(r.id)?.keys() ?? [])].map((i) => byId.get(i)!), N = near.flatMap((q) => (q.model?.type === "plane" ? [q.model.normal] : [])).slice(0, 12), out: V3[] = [...dirs.slice(0, 3), ...N];
    for (let i = 0; i < N.length; i++) for (let j = 0; j < i; j++) { const c = cross(N[i], N[j]), l = len(c); if (l > 0.1) out.push(scale(c, 1 / l)); }
    for (const q of near) if ((q.model?.type === "cylinder" || q.model?.type === "cone") && area.get(q)! > area.get(r)!) out.push(q.model.axis); return out;
  };
  for (const r of [...regions].sort((x, y) => area.get(y)! - area.get(x)!)) {
    const m = r.model as any;
    if (!m || !m.axis || r.model!.type === "plane") continue;
    const nearest = (l: V3[], least: number): V3 | null => { let best: V3 | null = null, bc = least; for (const d of l) { const c = Math.abs(dot(d, m.axis)); if (c > bc && c < 1 - 1e-15) { bc = c; best = d; } } return best; };
    const best = nearest(dirs, COS) ?? (m.type === "cylinder" && !dirs.some((d) => Math.abs(dot(d, m.axis)) >= 1 - 1e-15) ? nearest(beside(r), FAR) : null);
    if (!best) continue;
    const d = topo.regionData(r.tris);
    const m2 = fit.withAxis(m, best, d.V);
    if (m.type === "thread" || fit.check(m2, d.V, d.C, d.N, tol, Math.PI)) r.model = m2;
  }
}

/**
 * Faces turned on one lathe share one axis exactly: a shaft, the fillet at its shoulder and the ball on its end. Each
 * was fitted to its own facets, which leaves their axes a hair apart — enough that the part no longer reads as one
 * revolve, or one round boss pushed up. Axes within a few tolerances of a bigger face's axis (and balls whose centre
 * is that near it) are set exactly onto it, as long as the surface still fits.
 */
function snapCoaxial(topo: Topo, regions: Region[], tol: number) {
  const COS = Math.cos((0.2 * Math.PI) / 180), near = 3 * tol;
  const lines: { o: V3; a: V3 }[] = [];
  const onLine = (p: V3, L: { o: V3; a: V3 }): V3 => add(L.o, scale(L.a, dot(sub(p, L.o), L.a)));
  const off = (p: V3, L: { o: V3; a: V3 }) => { const q = onLine(p, L); return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
  const area = (r: Region) => topo.area(r.tris);
  const axial = regions.filter((r) => r.model && ["cylinder", "cone", "torus", "thread"].includes(r.model.type)).sort((x, y) => area(y) - area(x));
  for (const r of axial) {
    const m = r.model as any;
    const o: V3 = m.type === "cone" ? m.apex : m.type === "torus" ? m.center : m.origin;
    const L = lines.find((l) => Math.abs(dot(l.a, m.axis)) > COS && off(o, l) < near);
    if (!L) { lines.push({ o, a: m.axis }); continue; }
    if (m.type === "thread") continue;
    const a: V3 = dot(L.a, m.axis) < 0 ? scale(L.a, -1) : L.a;
    const d = topo.regionData(r.tris);
    let m2: any;
    if (m.type === "cylinder") {
      let rs = 0; const n = d.V.length / 3;
      for (let i = 0; i < d.V.length; i += 3) rs += off([d.V[i], d.V[i + 1], d.V[i + 2]], { o: L.o, a });
      m2 = { ...m, origin: onLine(m.origin, L), axis: a, radius: rs / n };
    } else if (m.type === "cone") m2 = { ...m, apex: onLine(m.apex, L), axis: a };
    else m2 = { ...m, center: onLine(m.center, L), axis: a };
    if (fit.check(m2, d.V, d.C, d.N, tol, Math.PI)) r.model = m2;
  }
  for (const r of regions) {
    if (r.model?.type !== "sphere") continue;
    const m = r.model;
    const L = lines.find((l) => off(m.center, l) < near);
    if (!L) continue;
    const d = topo.regionData(r.tris);
    const m2 = { ...m, center: onLine(m.center, L) };
    if (fit.check(m2, d.V, d.C, d.N, tol, Math.PI)) r.model = m2;
  }
}

export function describeRegions(regions: Region[]) {
  const counts: Record<string, number> = {};
  for (const r of regions) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
  return counts;
}

export { triLabels, fit };
